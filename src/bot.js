'use strict';

/**
 * Wires everything together: config, monitors, Discord client, status panels,
 * notifications, chat bridge, voice channel counter and presence.
 */

const path = require('node:path');
const { Client, GatewayIntentBits, Events, Options, ActivityType, PermissionFlagsBits, RESTJSONErrorCodes } = require('discord.js');
const { loadConfig, validate } = require('./config');
const { Store } = require('./store');
const { ServerMonitor } = require('./minecraft/monitor');
const { buildCommands, handleCommand } = require('./discord/commands');
const { statusEmbed, eventText, tellraw, chatLine } = require('./discord/format');
const { t } = require('./i18n');

const log = {
  info: (...a) => console.log(new Date().toISOString(), 'INFO ', ...a),
  warn: (...a) => console.warn(new Date().toISOString(), 'WARN ', ...a),
  error: (...a) => console.error(new Date().toISOString(), 'ERROR', ...a)
};

// Discord allows 2 channel renames per 10 minutes.
const COUNTER_MIN_MS = 5 * 60 * 1000 + 5000;

class Runtime {
  constructor(config, { store, client = null, monitors = null } = {}) {
    this.config = config;
    this.store = store;
    this.client = client;
    this.log = log;
    this.monitors = monitors || new Map(config.servers.map((s) => [s.id, new ServerMonitor(s)]));
    this.panelQueue = new Map();
    this.counterState = new Map(); // serverId -> { name, at, timer }
    this.chatIntent = false;
    this.lastPresence = '';
  }

  monitor(id) { return this.monitors.get(id); }

  rcon(id) { return this.monitors.get(id)?.rcon || null; }

  server(id) { return this.config.servers.find((s) => s.id === id); }

  /** Channel ID for a feature: /setup choice first, then the config; null = off. */
  channelId(server, kind) {
    const chosen = this.store.channel(server.id, kind);
    if (chosen !== undefined) return chosen;
    return server.channels[kind] || null;
  }

  lang(server) { return server.language || this.config.language; }

  chatIntentHint(lang) {
    return {
      en: 'To read Discord messages, enable **Message Content Intent** in the Discord Developer Portal (Bot tab), then restart the bot.',
      fr: 'Pour lire les messages Discord, active **Message Content Intent** dans le Discord Developer Portal (onglet Bot), puis redémarre le bot.',
      es: 'Para leer los mensajes de Discord, activa **Message Content Intent** en el Discord Developer Portal (pestaña Bot) y reinicia el bot.'
    }[lang] || '';
  }

  canPost(channel) {
    const me = channel.guild?.members?.me;
    if (!me || !channel.permissionsFor) return true;
    const perms = channel.permissionsFor(me);
    return Boolean(perms?.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks]));
  }

  async fetchChannel(id) {
    if (!id || !this.client) return null;
    try { return await this.client.channels.fetch(id); } catch (err) {
      log.warn(`channel ${id} is not reachable: ${err.message}`);
      return null;
    }
  }

  // ------------------------------------------------------------ setup

  async setChannel(server, kind, channel) {
    this.store.setChannel(server.id, kind, channel.id);
    if (kind === 'status') {
      const old = this.store.panel(server.id);
      if (old && old.channelId !== channel.id) {
        const oldChannel = await this.fetchChannel(old.channelId);
        await oldChannel?.messages?.delete(old.messageId).catch(() => {});
      }
      if (old?.channelId !== channel.id) this.store.setPanel(server.id, null);
      await this.updatePanel(server, { force: true });
    }
    if (kind === 'counter') {
      this.counterState.delete(server.id);
      await this.updateCounter(server);
    }
  }

  async disable(server, kind) {
    this.store.setChannel(server.id, kind, null);
    if (kind === 'status') {
      const old = this.store.panel(server.id);
      if (old) {
        const ch = await this.fetchChannel(old.channelId);
        await ch?.messages?.delete(old.messageId).catch(() => {});
        this.store.setPanel(server.id, null);
      }
    }
  }

  // ------------------------------------------------------------ status panel

  /** Edits the panel message (or posts it). Calls for one server never overlap. */
  updatePanel(server, opts = {}) {
    const prev = this.panelQueue.get(server.id) || Promise.resolve();
    const next = prev.then(() => this._updatePanel(server, opts)).catch((err) => log.warn(`panel ${server.id}: ${err.message}`));
    this.panelQueue.set(server.id, next);
    return next;
  }

  async _updatePanel(server) {
    const channelId = this.channelId(server, 'status');
    if (!channelId) return;
    const snap = this.monitor(server.id).snapshot;
    if (!snap) return;
    const payload = { embeds: [statusEmbed(server, snap, { lang: this.lang(server), intervalSec: this.config.intervalSec })], allowedMentions: { parse: [] } };
    const saved = this.store.panel(server.id);
    const channel = await this.fetchChannel(channelId);
    if (!channel?.isTextBased?.()) return;
    if (saved && saved.channelId === channelId) {
      try {
        await channel.messages.edit(saved.messageId, payload);
        return;
      } catch (err) {
        if (err.code !== RESTJSONErrorCodes.UnknownMessage) throw err;
        // Someone deleted the panel: post a new one below.
      }
    }
    const msg = await channel.send(payload);
    this.store.setPanel(server.id, { channelId, messageId: msg.id });
  }

  // ------------------------------------------------------------ voice counter

  async updateCounter(server) {
    const channelId = this.channelId(server, 'counter');
    if (!channelId) return;
    const snap = this.monitor(server.id).snapshot;
    if (!snap) return;
    const lang = this.lang(server);
    const name = (snap.online ? t(lang, 'counter.name', { online: snap.players.online, max: snap.players.max }) : t(lang, 'counter.offline')).slice(0, 100);
    const state = this.counterState.get(server.id) || { name: null, at: 0, timer: null };
    this.counterState.set(server.id, state);
    if (state.name === name) return;
    const wait = state.at + COUNTER_MIN_MS - Date.now();
    if (wait > 0) {
      // Too soon for Discord: rename later with the latest value.
      if (!state.timer) {
        state.timer = setTimeout(() => { state.timer = null; this.updateCounter(server); }, wait);
        state.timer.unref?.();
      }
      return;
    }
    const channel = await this.fetchChannel(channelId);
    if (!channel || channel.name === name) { state.name = name; return; }
    try {
      await channel.setName(name);
      state.name = name;
      state.at = Date.now();
    } catch (err) {
      log.warn(`counter ${server.id}: ${err.message}`);
      state.at = Date.now();
    }
  }

  // ------------------------------------------------------------ presence

  updatePresence() {
    if (!this.client?.user) return;
    const snaps = this.config.servers.map((s) => [s, this.monitor(s.id).snapshot]).filter(([, snap]) => snap);
    if (!snaps.length) return;
    const lang = this.config.language;
    let text;
    if (snaps.length === 1) {
      const [s, snap] = snaps[0];
      text = snap.online ? t(lang, 'presence.one', { online: snap.players.online, max: snap.players.max, server: s.address }) : t(lang, 'counter.offline');
    } else {
      const online = snaps.reduce((n, [, snap]) => n + (snap.online ? snap.players.online : 0), 0);
      text = t(lang, 'presence.many', { online, count: snaps.length });
    }
    if (text === this.lastPresence) return;
    this.lastPresence = text;
    this.client.user.setPresence({ activities: [{ name: text.slice(0, 128), type: ActivityType.Watching }], status: 'online' });
  }

  // ------------------------------------------------------------ notifications

  async notify(server, type, data) {
    const ev = server.events;
    if ((type === 'online' || type === 'offline' || type === 'started' || type === 'stopping') && !ev.status) return;
    if ((type === 'join' || type === 'leave') && !ev.joinLeave) return;
    if (type === 'advancement' && !ev.advancements) return;
    const channel = await this.fetchChannel(this.channelId(server, 'events'));
    if (!channel?.isTextBased?.()) return;
    await channel.send({ content: eventText(type, server, data, this.lang(server)), allowedMentions: { parse: [] } })
      .catch((err) => log.warn(`notify ${server.id}: ${err.message}`));
  }

  async chatToDiscord(server, ev) {
    if (!server.events.chatToDiscord) return;
    const channel = await this.fetchChannel(this.channelId(server, 'chat'));
    if (!channel?.isTextBased?.()) return;
    await channel.send({ content: chatLine(ev.player, ev.message), allowedMentions: { parse: [] } })
      .catch((err) => log.warn(`chat ${server.id}: ${err.message}`));
  }

  /** Discord message -> in-game chat, for every server bridged with that channel. */
  async chatToMinecraft(message) {
    if (message.author.bot || message.webhookId || !message.content) return;
    for (const server of this.config.servers) {
      if (!server.events.discordToMinecraft || this.channelId(server, 'chat') !== message.channelId) continue;
      const client = this.rcon(server.id);
      if (!client) continue;
      const name = message.member?.displayName || message.author.globalName || message.author.username;
      const cmd = tellraw(name, message.cleanContent || message.content);
      if (cmd) await client.send(cmd).catch((err) => log.warn(`chat -> ${server.id}: ${err.message}`));
    }
  }

  /** Hooks monitor events to Discord. */
  wire() {
    for (const server of this.config.servers) {
      const m = this.monitor(server.id);
      m.on('update', () => {
        this.updatePanel(server);
        this.updateCounter(server);
        this.updatePresence();
      });
      for (const type of ['online', 'offline', 'join', 'leave', 'advancement', 'started', 'stopping']) {
        m.on(type, (data) => this.notify(server, type, data));
      }
      m.on('chat', (ev) => this.chatToDiscord(server, ev));
      let lastWarn = '';
      m.on('warn', (msg) => { if (msg !== lastWarn) log.warn(`${server.id}: ${msg}`); lastWarn = msg; });
    }
  }
}

/** Without a token (or with DRY_RUN=1): check the config, ping every server once, print what the bot would post. */
async function dryRun(config, errors) {
  log.info(`dry run: ${config.servers.length} server(s) from ${config.source}, language ${config.language}`);
  for (const e of errors) log.warn(e);
  const commands = buildCommands(config);
  log.info(`slash commands: ${commands.map((c) => `/${c.name}`).join(' ')}`);
  for (const server of config.servers) {
    const monitor = new ServerMonitor(server);
    const snap = await monitor.poll();
    monitor.stop();
    log.info(`${server.id} (${server.edition} ${server.host}${server.port ? `:${server.port}` : ''}): ${snap.online ? `online ${snap.players.online}/${snap.players.max}, players from ${snap.players.source}` : `offline (${snap.error})`}`);
    console.log(JSON.stringify(statusEmbed(server, snap, { lang: server.language, intervalSec: config.intervalSec }), null, 2));
  }
  log.info('dry run finished. Set DISCORD_TOKEN in .env to start the bot for real.');
}

async function start(env = process.env) {
  const config = loadConfig(env);
  const errors = validate(config);
  if (config.dryRun || !config.token) {
    if (!config.token) log.warn('DISCORD_TOKEN is empty: running a dry run instead of connecting to Discord.');
    await dryRun(config, errors);
    return null;
  }
  if (errors.length) {
    for (const e of errors) log.error(e);
    process.exitCode = 1;
    return null;
  }

  const store = new Store(path.join(config.dataDir, 'state.json'));
  const chatWanted = env.CHAT_BRIDGE !== undefined
    ? /^(1|true|yes|on)$/i.test(env.CHAT_BRIDGE)
    : config.servers.some((s) => s.rcon && s.events.discordToMinecraft && (s.channels.chat || store.channel(s.id, 'chat')));
  const intents = [GatewayIntentBits.Guilds];
  if (chatWanted) intents.push(GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent);

  // The bot only needs channels and its own messages: keep every other cache empty.
  const client = new Client({
    intents,
    makeCache: Options.cacheWithLimits({
      ...Options.DefaultMakeCacheSettings,
      MessageManager: 0, GuildMemberManager: { maxSize: 1, keepOverLimit: (m) => m.id === m.client.user.id },
      UserManager: 0, PresenceManager: 0, ReactionManager: 0, GuildEmojiManager: 0, GuildStickerManager: 0,
      VoiceStateManager: 0, ThreadManager: 0, ThreadMemberManager: 0, GuildInviteManager: 0, GuildBanManager: 0,
      GuildScheduledEventManager: 0, StageInstanceManager: 0, AutoModerationRuleManager: 0, ApplicationCommandManager: 0,
      BaseGuildEmojiManager: 0, DMMessageManager: 0, GuildMessageManager: 0, GuildTextThreadManager: 0, GuildForumThreadManager: 0
    })
  });
  const rt = new Runtime(config, { store, client });
  rt.chatIntent = chatWanted;
  rt.wire();

  client.once(Events.ClientReady, async (c) => {
    log.info(`logged in as ${c.user.tag}, watching ${config.servers.map((s) => s.id).join(', ')}`);
    try {
      const commands = buildCommands(config);
      if (config.guildId) await c.application.commands.set(commands, config.guildId);
      else await c.application.commands.set(commands);
      log.info(`${commands.length} slash commands registered ${config.guildId ? `on guild ${config.guildId}` : 'globally (may take a few minutes to show)'}`);
    } catch (err) {
      log.error('could not register slash commands:', err.message);
    }
    for (const server of config.servers) rt.monitor(server.id).start(config.intervalSec);
  });
  client.on(Events.InteractionCreate, (interaction) => {
    if (interaction.isChatInputCommand()) handleCommand(interaction, rt).catch((err) => log.error('interaction', err));
  });
  if (chatWanted) client.on(Events.MessageCreate, (m) => rt.chatToMinecraft(m).catch((err) => log.warn('chat', err.message)));
  client.on(Events.Error, (err) => log.error('discord', err.message));

  const shutdown = async () => {
    log.info('stopping');
    for (const m of rt.monitors.values()) m.stop();
    store.flush();
    await client.destroy();
    process.exit(0);
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  try {
    await client.login(config.token);
  } catch (err) {
    if (/disallowed intents/i.test(err.message)) {
      log.error('Discord refused the Message Content intent. Enable it in the Developer Portal (Bot tab) or set CHAT_BRIDGE=false.');
    } else log.error('login failed:', err.message);
    process.exitCode = 1;
    for (const m of rt.monitors.values()) m.stop();
    return null;
  }
  return rt;
}

module.exports = { start, Runtime, dryRun };

'use strict';

/**
 * Slash command definitions and handlers.
 * Handlers only talk to a small "runtime" object (see src/bot.js), which makes
 * them testable with fake interactions.
 */

const { SlashCommandBuilder, PermissionFlagsBits, ChannelType, MessageFlags } = require('discord.js');
const { t, fromDiscordLocale, localizations } = require('../i18n');
const { isValidPlayerName, parseWhitelistOutput } = require('../minecraft/parsers');
const { statusEmbed, playerList, escapeMarkdown, hostingUrl, COLORS } = require('./format');

const FEATURES = ['status', 'events', 'chat', 'counter'];
const TEXT_CHANNELS = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

/** Adds name + translated description. */
function describe(builder, key) {
  return builder.setDescription(t('en', key)).setDescriptionLocalizations(localizations(key));
}

function serverOption(opt, servers) {
  describe(opt.setName('server'), 'opt.server').setRequired(false);
  if (servers.length > 1) opt.addChoices(...servers.slice(0, 25).map((s) => ({ name: s.name.slice(0, 100), value: s.id })));
  return opt;
}

function playerOption(opt) {
  return describe(opt.setName('player'), 'opt.player').setRequired(true).setMinLength(2).setMaxLength(17);
}

/** @param {{ servers: any[] }} config */
function buildCommands(config) {
  const servers = config.servers;
  const withServer = (b) => b.addStringOption((o) => serverOption(o, servers));
  const cmds = [
    withServer(describe(new SlashCommandBuilder().setName('status'), 'cmd.status')),
    withServer(describe(new SlashCommandBuilder().setName('players'), 'cmd.players')),
    describe(new SlashCommandBuilder().setName('whitelist'), 'cmd.whitelist')
      .addSubcommand((s) => withServer(describe(s.setName('add'), 'cmd.whitelist.add').addStringOption(playerOption)))
      .addSubcommand((s) => withServer(describe(s.setName('remove'), 'cmd.whitelist.remove').addStringOption(playerOption)))
      .addSubcommand((s) => withServer(describe(s.setName('list'), 'cmd.whitelist.list')))
      .addSubcommand((s) => withServer(describe(s.setName('on'), 'cmd.whitelist.on')))
      .addSubcommand((s) => withServer(describe(s.setName('off'), 'cmd.whitelist.off'))),
    withServer(describe(new SlashCommandBuilder().setName('link'), 'cmd.link').addStringOption(playerOption)),
    withServer(describe(new SlashCommandBuilder().setName('unlink'), 'cmd.unlink')),
    withServer(describe(new SlashCommandBuilder().setName('kick'), 'cmd.kick')
      .addStringOption(playerOption)
      .addStringOption((o) => describe(o.setName('reason'), 'opt.reason').setMaxLength(200))),
    withServer(describe(new SlashCommandBuilder().setName('say'), 'cmd.say')
      .addStringOption((o) => describe(o.setName('message'), 'opt.message').setRequired(true).setMaxLength(256))),
    withServer(describe(new SlashCommandBuilder().setName('rcon'), 'cmd.rcon')
      .addStringOption((o) => describe(o.setName('command'), 'opt.command').setRequired(true).setMaxLength(1000))),
    describe(new SlashCommandBuilder().setName('setup'), 'cmd.setup')
      .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
      .addSubcommand((s) => withServer(describe(s.setName('status'), 'cmd.setup.status')
        .addChannelOption((o) => describe(o.setName('channel'), 'opt.channel').setRequired(true).addChannelTypes(...TEXT_CHANNELS))))
      .addSubcommand((s) => withServer(describe(s.setName('events'), 'cmd.setup.events')
        .addChannelOption((o) => describe(o.setName('channel'), 'opt.channel').setRequired(true).addChannelTypes(...TEXT_CHANNELS))))
      .addSubcommand((s) => withServer(describe(s.setName('chat'), 'cmd.setup.chat')
        .addChannelOption((o) => describe(o.setName('channel'), 'opt.channel').setRequired(true).addChannelTypes(...TEXT_CHANNELS))))
      .addSubcommand((s) => withServer(describe(s.setName('counter'), 'cmd.setup.counter')
        .addChannelOption((o) => describe(o.setName('channel'), 'opt.channel').setRequired(true).addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice))))
      .addSubcommand((s) => withServer(describe(s.setName('disable'), 'cmd.setup.disable')
        .addStringOption((o) => describe(o.setName('feature'), 'opt.feature').setRequired(true)
          .addChoices(...FEATURES.map((f) => ({ name: t('en', `setup.feature.${f}`), name_localizations: localizations(`setup.feature.${f}`), value: f })))))),
    describe(new SlashCommandBuilder().setName('help'), 'cmd.help')
  ];
  for (const c of cmds) c.setDMPermission?.(false);
  return cmds.map((c) => c.toJSON());
}

// ---------------------------------------------------------------- helpers

/** Role IDs of the member, whether discord.js resolved the member or not. */
function memberRoles(interaction) {
  const roles = interaction.member?.roles;
  if (!roles) return [];
  if (Array.isArray(roles)) return roles;
  if (roles.cache) return [...roles.cache.keys()];
  return [];
}

function isAdmin(interaction) {
  return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.Administrator));
}

/**
 * Permission levels:
 *  - console (rcon, say): Administrator or a console role;
 *  - whitelist (whitelist, kick): Administrator, Manage Server, a whitelist role or a console role;
 *  - link: everyone, unless link roles are set.
 */
function allowed(interaction, server, level) {
  if (isAdmin(interaction)) return true;
  const roles = new Set(memberRoles(interaction));
  const any = (ids) => ids.some((id) => roles.has(id));
  if (level === 'console') return any(server.permissions.console);
  if (level === 'whitelist') {
    return Boolean(interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) || any(server.permissions.whitelist) || any(server.permissions.console);
  }
  if (level === 'link') return server.permissions.link.length === 0 || any(server.permissions.link) || any(server.permissions.whitelist);
  return false;
}

function langOf(interaction, rt) {
  return fromDiscordLocale(interaction.locale) || rt.config.language;
}

async function respond(interaction, payload) {
  const data = typeof payload === 'string' ? { content: payload } : payload;
  data.allowedMentions ??= { parse: [] };
  if (interaction.deferred || interaction.replied) return interaction.editReply(data);
  return interaction.reply(data);
}

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });

function pickServer(interaction, rt) {
  const id = interaction.options.getString('server');
  if (!id) return rt.config.servers[0] || null;
  return rt.config.servers.find((s) => s.id === id) || null;
}

/** Runs an RCON command, mapping "no RCON" to a friendly error. */
async function rcon(rt, server, command) {
  const client = rt.rcon(server.id);
  if (!client) throw Object.assign(new Error('no rcon'), { code: 'NO_RCON' });
  return client.send(command);
}

// ---------------------------------------------------------------- handlers

const handlers = {
  async status(interaction, rt, server, lang) {
    const monitor = rt.monitor(server.id);
    const snap = await monitor.poll();
    return respond(interaction, { embeds: [statusEmbed(server, snap, { lang, intervalSec: rt.config.intervalSec })] });
  },

  async players(interaction, rt, server, lang) {
    const snap = await rt.monitor(server.id).poll();
    if (!snap.online) return respond(interaction, t(lang, 'players.offline', { server: escapeMarkdown(server.name) }));
    if (snap.players.online === 0) return respond(interaction, t(lang, 'players.none', { server: escapeMarkdown(server.name) }));
    const list = snap.players.list || snap.players.partial || [];
    let description = playerList(list, lang, 200);
    if (!snap.players.list) description += `\n-# ${t(lang, 'status.sample', { count: list.length, online: snap.players.online })}`;
    return respond(interaction, {
      embeds: [{ title: `${t(lang, 'players.title', { server: server.name })} (${snap.players.online}/${snap.players.max})`, description, color: COLORS.online }]
    });
  },

  async whitelist(interaction, rt, server, lang) {
    const sub = interaction.options.getSubcommand();
    if (!allowed(interaction, server, 'whitelist')) return respond(interaction, ephemeral(t(lang, 'err.denied', { server: server.name })));
    const name = server.name;
    if (sub === 'add' || sub === 'remove') {
      const player = interaction.options.getString('player', true).trim();
      if (!isValidPlayerName(player)) return respond(interaction, ephemeral(t(lang, 'err.badName', { name: player })));
      await interaction.deferReply();
      await rcon(rt, server, `whitelist ${sub} ${player}`);
      return respond(interaction, t(lang, sub === 'add' ? 'whitelist.added' : 'whitelist.removed', { player: escapeMarkdown(player), server: name }));
    }
    await interaction.deferReply();
    if (sub === 'list') {
      const players = parseWhitelistOutput(await rcon(rt, server, 'whitelist list'));
      if (!players.length) return respond(interaction, t(lang, 'whitelist.empty', { server: name }));
      return respond(interaction, t(lang, 'whitelist.list', { server: name, count: players.length, players: playerList(players, lang, 150) }));
    }
    await rcon(rt, server, `whitelist ${sub}`);
    return respond(interaction, t(lang, sub === 'on' ? 'whitelist.on' : 'whitelist.off', { server: name }));
  },

  async link(interaction, rt, server, lang) {
    if (!allowed(interaction, server, 'link')) {
      const roles = server.permissions.link.map((id) => `<@&${id}>`).join(', ');
      return respond(interaction, ephemeral(t(lang, 'link.denied', { server: server.name, roles })));
    }
    const player = interaction.options.getString('player', true).trim();
    if (!isValidPlayerName(player)) return respond(interaction, ephemeral(t(lang, 'err.badName', { name: player })));
    const userId = interaction.user.id;
    const owner = rt.store.linkOwner(server.id, player);
    if (owner && owner !== userId) return respond(interaction, ephemeral(t(lang, 'link.taken', { player: escapeMarkdown(player) })));
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const old = rt.store.link(server.id, userId);
    const lines = [t(lang, 'link.done', { player: escapeMarkdown(player), server: server.name })];
    if (server.linkWhitelist && rt.rcon(server.id)) {
      await rcon(rt, server, `whitelist add ${player}`);
      lines.push(t(lang, 'link.whitelisted'));
      if (old && old.toLowerCase() !== player.toLowerCase()) {
        await rcon(rt, server, `whitelist remove ${old}`);
        lines.push(t(lang, 'link.replaced', { old: escapeMarkdown(old) }));
      }
    }
    rt.store.setLink(server.id, userId, player);
    return respond(interaction, lines.join('\n'));
  },

  async unlink(interaction, rt, server, lang) {
    const old = rt.store.link(server.id, interaction.user.id);
    if (!old) return respond(interaction, ephemeral(t(lang, 'link.none', { server: server.name })));
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    if (server.linkWhitelist && rt.rcon(server.id)) await rcon(rt, server, `whitelist remove ${old}`);
    rt.store.setLink(server.id, interaction.user.id, null);
    return respond(interaction, t(lang, 'link.unlinked', { player: escapeMarkdown(old), server: server.name }));
  },

  async kick(interaction, rt, server, lang) {
    if (!allowed(interaction, server, 'whitelist')) return respond(interaction, ephemeral(t(lang, 'err.denied', { server: server.name })));
    const player = interaction.options.getString('player', true).trim();
    if (!isValidPlayerName(player)) return respond(interaction, ephemeral(t(lang, 'err.badName', { name: player })));
    const reason = (interaction.options.getString('reason') || '').replace(/[\r\n]+/g, ' ').trim();
    await interaction.deferReply();
    await rcon(rt, server, reason ? `kick ${player} ${reason}` : `kick ${player}`);
    return respond(interaction, t(lang, 'kick.done', { player: escapeMarkdown(player), server: server.name }));
  },

  async say(interaction, rt, server, lang) {
    if (!allowed(interaction, server, 'console')) return respond(interaction, ephemeral(t(lang, 'err.denied', { server: server.name })));
    const message = interaction.options.getString('message', true).replace(/[\r\n]+/g, ' ').trim();
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await rcon(rt, server, `say ${message}`);
    return respond(interaction, t(lang, 'say.done', { server: server.name }));
  },

  async rcon(interaction, rt, server, lang) {
    if (!allowed(interaction, server, 'console')) return respond(interaction, ephemeral(t(lang, 'err.denied', { server: server.name })));
    const command = interaction.options.getString('command', true).trim().replace(/^\//, '');
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const output = (await rcon(rt, server, command)).replace(/§[0-9a-fk-orx]/gi, '').trim();
    const body = output ? `\`\`\`\n${output.replace(/```/g, "'''").slice(0, 1900)}\n\`\`\`` : t(lang, 'rcon.empty');
    return respond(interaction, `\`/${command.replace(/`/g, "'").slice(0, 80)}\`\n${body}`);
  },

  async setup(interaction, rt, server, lang) {
    if (!interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      return respond(interaction, ephemeral(t(lang, 'err.denied', { server: server.name })));
    }
    const sub = interaction.options.getSubcommand();
    if (sub === 'disable') {
      const feature = interaction.options.getString('feature', true);
      await rt.disable(server, feature);
      return respond(interaction, ephemeral(t(lang, 'setup.disabled', { feature: t(lang, `setup.feature.${feature}`), server: server.name })));
    }
    const channel = interaction.options.getChannel('channel', true);
    if (sub === 'counter' && ![ChannelType.GuildVoice, ChannelType.GuildStageVoice].includes(channel.type)) {
      return respond(interaction, ephemeral(t(lang, 'err.voiceChannel')));
    }
    if (sub !== 'counter' && !rt.canPost(channel)) return respond(interaction, ephemeral(t(lang, 'err.channelPerms', { channel: `<#${channel.id}>` })));
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await rt.setChannel(server, sub, channel);
    const key = sub === 'chat' && !server.logFile ? 'setup.chatNoLog' : `setup.${sub}`;
    let text = t(lang, key, { server: server.name, channel: `<#${channel.id}>` });
    if (sub === 'chat' && !rt.chatIntent) text += `\n${rt.chatIntentHint(lang)}`;
    return respond(interaction, text);
  },

  async help(interaction, rt, _server, lang) {
    const names = ['status', 'players', 'whitelist', 'link', 'unlink', 'kick', 'say', 'rcon', 'setup'];
    const lines = names.map((n) => `\`/${n}\` ${t(lang, `help.cmd.${n}`)}`);
    lines.push('', t(lang, 'help.servers', { servers: rt.config.servers.map((s) => `**${escapeMarkdown(s.name)}** (\`${s.address}\`)`).join(', ') }));
    if (rt.config.showHostingLink) lines.push('', `-# ${t(lang, 'help.hosting', { url: hostingUrl(lang) })}`);
    return respond(interaction, { embeds: [{ title: t(lang, 'help.title'), description: lines.join('\n'), color: COLORS.info }], flags: MessageFlags.Ephemeral });
  }
};

/**
 * Entry point for chat input interactions.
 * @param {import('discord.js').ChatInputCommandInteraction} interaction
 */
async function handleCommand(interaction, rt) {
  const handler = handlers[interaction.commandName];
  if (!handler) return;
  const lang = langOf(interaction, rt);
  if (!interaction.guildId) return respond(interaction, ephemeral(t(lang, 'err.guildOnly')));
  const server = pickServer(interaction, rt);
  if (!server) return respond(interaction, ephemeral(t(lang, 'err.unknownServer')));
  try {
    await handler(interaction, rt, server, lang);
  } catch (err) {
    let text;
    if (err.code === 'NO_RCON') text = t(lang, server.edition === 'bedrock' ? 'err.bedrockRcon' : 'err.noRcon', { server: server.name });
    else if (/RCON|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|timed out|closed/i.test(err.message)) text = t(lang, 'err.rcon', { error: err.message });
    else {
      rt.log?.error?.(`/${interaction.commandName} failed`, err);
      text = t(lang, 'err.unexpected');
    }
    await respond(interaction, interaction.deferred || interaction.replied ? { content: text } : ephemeral(text)).catch(() => {});
  }
}

module.exports = { buildCommands, handleCommand, handlers, allowed, memberRoles, FEATURES };

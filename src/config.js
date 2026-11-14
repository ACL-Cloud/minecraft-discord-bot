'use strict';

/**
 * Configuration loading. Two ways to describe servers:
 *  1. one server through environment variables (MC_HOST, RCON_PASSWORD...), or
 *  2. several servers in a JSON file (SERVERS_FILE, servers.json by default).
 * Strings in the JSON file may reference environment variables with ${NAME},
 * so passwords can stay in .env.
 */

const fs = require('node:fs');
const path = require('node:path');

const LANGUAGES = ['en', 'fr', 'es'];
// Language used when BOT_LANGUAGE is not set (each published repository sets its own).
const DEFAULT_LANGUAGE = 'en';
const SNOWFLAKE = /^\d{17,20}$/;

function list(value) {
  if (Array.isArray(value)) return value.map(String).map((s) => s.trim()).filter(Boolean);
  return String(value || '').split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
}

function bool(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return /^(1|true|yes|on|oui|si|sí)$/i.test(String(value).trim());
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

/** Replaces ${NAME} with process.env.NAME in every string of a JSON value. */
function expandEnv(value, env = process.env) {
  if (typeof value === 'string') return value.replace(/\$\{([A-Z0-9_]+)\}/gi, (_, name) => env[name] ?? '');
  if (Array.isArray(value)) return value.map((v) => expandEnv(v, env));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expandEnv(v, env)]));
  }
  return value;
}

function slug(text, fallback) {
  const s = String(text || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return s.slice(0, 32) || fallback;
}

/** Builds one normalised server entry from loose input (JSON or env). */
function normalizeServer(raw, index, defaults) {
  const edition = String(raw.edition || raw.type || 'java').toLowerCase() === 'bedrock' ? 'bedrock' : 'java';
  const host = String(raw.host || '').trim();
  const port = int(raw.port, 0) || null;
  const rconRaw = raw.rcon || {};
  const rconPassword = String(rconRaw.password ?? raw.rconPassword ?? '');
  const ch = raw.channels || {};
  const perms = raw.permissions || {};
  const ev = raw.events || {};
  const defaultPort = edition === 'bedrock' ? 19132 : 25565;
  return {
    id: slug(raw.id || raw.name || host, `server-${index + 1}`),
    name: String(raw.name || host || `Server ${index + 1}`).slice(0, 100),
    edition,
    host,
    port,
    address: String(raw.address || (port && port !== defaultPort ? `${host}:${port}` : host)),
    queryPort: int(raw.queryPort, 0) || null,
    rcon: rconPassword
      ? { host: String(rconRaw.host || raw.rconHost || host), port: int(rconRaw.port ?? raw.rconPort, 25575), password: rconPassword }
      : null,
    logFile: raw.logFile ? path.resolve(String(raw.logFile)) : null,
    chatPattern: raw.chatPattern ? new RegExp(String(raw.chatPattern)) : null,
    language: LANGUAGES.includes(raw.language) ? raw.language : defaults.language,
    iconUrl: raw.iconUrl ? String(raw.iconUrl) : null,
    channels: {
      status: String(ch.status || raw.statusChannelId || '') || null,
      events: String(ch.events || raw.eventsChannelId || '') || null,
      chat: String(ch.chat || raw.chatChannelId || '') || null,
      counter: String(ch.counter || raw.counterChannelId || '') || null
    },
    permissions: {
      whitelist: list(perms.whitelist ?? raw.whitelistRoleIds),
      console: list(perms.console ?? raw.consoleRoleIds),
      link: list(perms.link ?? raw.linkRoleIds)
    },
    linkWhitelist: bool(raw.linkWhitelist, true),
    events: {
      status: bool(ev.status, true),
      joinLeave: bool(ev.joinLeave, true),
      advancements: bool(ev.advancements, true),
      chatToDiscord: bool(ev.chatToDiscord, true),
      discordToMinecraft: bool(ev.discordToMinecraft, true)
    }
  };
}

/** Single server described by environment variables. */
function serverFromEnv(env) {
  if (!env.MC_HOST) return null;
  return {
    id: env.MC_ID, name: env.MC_NAME, edition: env.MC_EDITION, host: env.MC_HOST, port: env.MC_PORT,
    address: env.MC_ADDRESS, queryPort: env.MC_QUERY_PORT,
    rcon: { host: env.RCON_HOST, port: env.RCON_PORT, password: env.RCON_PASSWORD },
    logFile: env.MC_LOG_FILE, chatPattern: env.MC_CHAT_PATTERN, iconUrl: env.MC_ICON_URL,
    channels: { status: env.STATUS_CHANNEL_ID, events: env.EVENTS_CHANNEL_ID, chat: env.CHAT_CHANNEL_ID, counter: env.COUNTER_CHANNEL_ID },
    permissions: { whitelist: env.WHITELIST_ROLE_IDS, console: env.CONSOLE_ROLE_IDS, link: env.LINK_ROLE_IDS },
    linkWhitelist: env.LINK_WHITELIST,
    events: {
      status: env.NOTIFY_STATUS, joinLeave: env.NOTIFY_JOIN_LEAVE, advancements: env.NOTIFY_ADVANCEMENTS,
      chatToDiscord: env.CHAT_TO_DISCORD, discordToMinecraft: env.CHAT_TO_MINECRAFT
    }
  };
}

/**
 * Validates a config and returns the problems found (empty array = fine).
 * @param {ReturnType<typeof loadConfig>} config
 */
function validate(config) {
  const errors = [];
  if (!config.servers.length) errors.push('No Minecraft server configured: set MC_HOST in .env or create servers.json.');
  const ids = new Set();
  for (const s of config.servers) {
    if (!s.host) errors.push(`Server "${s.name}": host is missing.`);
    if (ids.has(s.id)) errors.push(`Server id "${s.id}" is used twice.`);
    ids.add(s.id);
    if (s.edition === 'bedrock' && s.rcon) errors.push(`Server "${s.name}": Bedrock Dedicated Server has no RCON; remove the RCON settings.`);
    for (const [k, v] of Object.entries(s.channels)) if (v && !SNOWFLAKE.test(v)) errors.push(`Server "${s.name}": channels.${k} is not a Discord ID.`);
    for (const [k, v] of Object.entries(s.permissions)) for (const id of v) if (!SNOWFLAKE.test(id)) errors.push(`Server "${s.name}": permissions.${k} contains "${id}", which is not a role ID.`);
  }
  if (config.guildId && !SNOWFLAKE.test(config.guildId)) errors.push('GUILD_ID is not a Discord ID.');
  return errors;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{ cwd?: string }} [opts]
 */
function loadConfig(env = process.env, { cwd = process.cwd() } = {}) {
  const language = LANGUAGES.includes(env.BOT_LANGUAGE) ? env.BOT_LANGUAGE : DEFAULT_LANGUAGE;
  const defaults = { language };
  const file = path.resolve(cwd, env.SERVERS_FILE || 'servers.json');
  let rawServers = [];
  let source = 'env';
  if (fs.existsSync(file)) {
    const json = JSON.parse(fs.readFileSync(file, 'utf8'));
    rawServers = expandEnv(Array.isArray(json) ? json : json.servers || [], env);
    source = file;
  } else {
    const one = serverFromEnv(env);
    if (one) rawServers = [one];
  }
  return {
    token: env.DISCORD_TOKEN || '',
    guildId: env.GUILD_ID || '',
    language,
    intervalSec: Math.max(15, int(env.UPDATE_INTERVAL, 60)),
    dataDir: path.resolve(cwd, env.DATA_DIR || 'data'),
    dryRun: bool(env.DRY_RUN, false),
    showHostingLink: bool(env.SHOW_HOSTING_LINK, true),
    source,
    servers: rawServers.map((s, i) => normalizeServer(s, i, defaults))
  };
}

module.exports = { LANGUAGES, DEFAULT_LANGUAGE, loadConfig, validate, expandEnv, normalizeServer, list, bool };

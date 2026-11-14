'use strict';

/**
 * Builds the messages the bot sends: status panel embed, player list,
 * notifications. Pure functions (no Discord client), so they are easy to test.
 */

const { t } = require('../i18n');

const COLORS = { online: 0x3a9d23, offline: 0xc0392b, info: 0x2f6fde };
const MAX_LIST = 60;
const HOSTING_URL = 'https://aclclouds.com/{lang}/games/minecraft?utm_source=discord&utm_medium=bot&utm_campaign=minecraft-discord-bot';

/** Escapes Discord markdown in player names and chat (underscores are common in names). */
function escapeMarkdown(text) {
  return String(text).replace(/([\\*_`~|>[\]])/g, '\\$1').replace(/@(everyone|here)/g, '@\u200b$1');
}

function hostingUrl(lang) {
  return HOSTING_URL.replace('{lang}', lang);
}

/** "Steve, Alex and 3 more" within Discord's 1024-character field limit. */
function playerList(names, lang, limit = MAX_LIST) {
  const shown = [];
  let length = 0;
  for (const name of names.slice(0, limit)) {
    const piece = escapeMarkdown(name);
    if (length + piece.length + 2 > 950) break;
    shown.push(piece);
    length += piece.length + 2;
  }
  const rest = names.length - shown.length;
  return shown.join(', ') + (rest > 0 ? ` ${t(lang, 'status.more', { count: rest })}` : '');
}

/**
 * Status panel embed (plain JSON accepted by discord.js).
 * @param {ReturnType<typeof import('../config').normalizeServer>} server
 * @param {any} snap monitor snapshot
 * @param {{ lang: string, intervalSec: number }} opts
 */
function statusEmbed(server, snap, { lang, intervalSec }) {
  const online = Boolean(snap?.online);
  const embed = {
    title: `${server.name} · ${t(lang, online ? 'status.online' : 'status.offline')}`,
    color: online ? COLORS.online : COLORS.offline,
    fields: [
      { name: t(lang, 'status.address'), value: `\`${server.address}\``, inline: true },
      { name: t(lang, 'status.players'), value: online ? `${snap.players.online}/${snap.players.max}` : '0', inline: true },
      { name: t(lang, 'status.version'), value: (online && snap.version) || t(lang, `status.edition.${server.edition}`), inline: true }
    ],
    footer: { text: t(lang, 'status.footer', { seconds: intervalSec }) }
  };
  if (server.iconUrl) embed.thumbnail = { url: server.iconUrl };
  if (!online) {
    embed.description = t(lang, 'status.offlineText');
  } else {
    if (snap.motd) embed.description = snap.motd.split('\n').map((l) => `> ${escapeMarkdown(l)}`).join('\n').slice(0, 1000);
    const list = snap.players.list;
    let value;
    if (snap.players.online === 0) value = t(lang, 'status.noPlayers');
    else if (list && list.length) value = playerList(list, lang);
    else if (snap.players.partial?.length) {
      value = `${playerList(snap.players.partial, lang)}\n-# ${t(lang, 'status.sample', { count: snap.players.partial.length, online: snap.players.online })}`;
    }
    if (value) embed.fields.push({ name: t(lang, 'status.list'), value, inline: false });
    if (snap.latency != null) embed.fields.push({ name: t(lang, 'status.latency'), value: `${snap.latency} ms`, inline: true });
  }
  if (snap?.changedAt) {
    embed.fields.push({ name: '\u200b', value: t(lang, 'status.since', { time: `<t:${Math.floor(snap.changedAt / 1000)}:R>` }), inline: false });
  }
  return embed;
}

/** Notification text for a monitor event. */
function eventText(type, server, data, lang) {
  const player = typeof data === 'string' ? data : data?.player ?? '';
  return t(lang, `event.${type}`, { server: escapeMarkdown(server.name), player: escapeMarkdown(player), advancement: escapeMarkdown(data?.advancement ?? '') });
}

/** Discord → Minecraft: tellraw component (valid JSON and SNBT for 1.21.5+). */
function tellraw(author, message) {
  const clean = (s) => String(s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  const text = clean(message).slice(0, 256);
  if (!text) return null;
  const component = { text: '[Discord] ', color: 'blue', extra: [{ text: `<${clean(author).slice(0, 32)}> `, color: 'white' }, { text, color: 'white' }] };
  return `tellraw @a ${JSON.stringify(component)}`;
}

/** Minecraft → Discord chat line. */
function chatLine(player, message) {
  return `**${escapeMarkdown(player)}**: ${escapeMarkdown(message)}`.slice(0, 2000);
}

module.exports = { COLORS, escapeMarkdown, hostingUrl, playerList, statusEmbed, eventText, tellraw, chatLine };

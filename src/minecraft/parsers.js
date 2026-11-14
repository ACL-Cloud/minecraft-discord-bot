'use strict';

/**
 * Parsers for console output: RCON answers and server log lines.
 * Covers vanilla, Paper/Spigot/Purpur, Fabric, Forge and Bedrock Dedicated Server formats.
 */

const { stripCodes } = require('../protocol/text');

const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;

/** Java player names: 3-16 letters, digits or underscore. Bedrock players behind Geyser/Floodgate get a prefix (usually "."). */
const PLAYER_NAME = /^[.*]?[A-Za-z0-9_]{2,16}$/;

function isValidPlayerName(name) {
  return typeof name === 'string' && PLAYER_NAME.test(name);
}

function splitNames(text) {
  return String(text)
    .split(',')
    .map((n) => stripCodes(n).trim())
    // Some plugins prefix names with ranks such as "[Admin] Steve" or add "(AFK)".
    .map((n) => n.replace(/^\[[^\]]*\]\s*/, '').replace(/\s*\([^)]*\)$/, '').trim())
    .filter(Boolean);
}

/**
 * Output of `list`:
 *  - 1.13+  "There are 2 of a max of 20 players online: Steve, Alex"
 *  - 1.12   "There are 2/20 players online:\nSteve, Alex"
 *  - EssentialsX "There are 2 out of maximum 20 players online.\ndefault: Steve, Alex"
 *  Colour codes are removed.
 * @param {string} output
 * @returns {{ online: number, max: number, players: string[] } | null}
 */
function parseListOutput(output) {
  const text = stripCodes(String(output)).replace(ANSI, '');
  const m = text.match(/There (?:are|is) (\d+)\s*(?:of a max of|out of maximum|\/)\s*(\d+) players? online[.:]?\s*([\s\S]*)$/i);
  if (!m) return null;
  const rest = m[3]
    .split('\n')
    // EssentialsX shows groups: "default: Steve, Alex" -> keep the names only
    .map((line) => line.replace(/^\s*[^,:]+:\s*/, ''))
    .join(',');
  return { online: Number(m[1]), max: Number(m[2]), players: splitNames(rest).filter(isValidPlayerName) };
}

/**
 * Output of `whitelist list`:
 *  - "There are 2 whitelisted player(s): Steve, Alex" (1.13-1.20)
 *  - "There are 2 whitelisted players: Steve, Alex" (1.21)
 *  - "There are no whitelisted players"
 * @param {string} output
 * @returns {string[]}
 */
function parseWhitelistOutput(output) {
  const text = stripCodes(String(output));
  if (/no whitelisted players/i.test(text)) return [];
  const idx = text.indexOf(':');
  if (idx === -1) return [];
  return splitNames(text.slice(idx + 1).replace(/\s+and\s+/g, ', ')).filter(isValidPlayerName);
}

/**
 * Removes the timestamp / thread prefix of a log line and returns the message,
 * or null for lines that are not INFO messages.
 *  - vanilla/Fabric: "[12:34:56] [Server thread/INFO]: message"
 *  - Forge:          "[14Nov2026 12:34:56.789] [Server thread/INFO] [minecraft/DedicatedServer]: message"
 *  - Paper:          "[12:34:56 INFO]: message"
 *  - Bedrock (BDS):  "[2026-11-14 12:34:56:789 INFO] message"
 */
function logMessage(line) {
  const clean = String(line).replace(ANSI, '').replace(/\r$/, '');
  const m = clean.match(/^(?:\[[^\]]*\]\s*)?\[[^\]]*\bINFO\](?:\s*\[[^\]]*\])?:?\s?(.*)$/);
  return m ? stripCodes(m[1]) : null;
}

/**
 * Turns a log line into an event, or null.
 * @param {string} line
 * @param {{ chatPattern?: RegExp }} [opts] custom chat regex with `name` and `message` groups (chat plugins)
 * @returns {{ type: 'chat', player: string, message: string }
 *   | { type: 'join' | 'leave', player: string }
 *   | { type: 'advancement', player: string, advancement: string }
 *   | { type: 'started' | 'stopping' } | null}
 */
function parseLogLine(line, opts = {}) {
  const msg = logMessage(line);
  if (msg == null) return null;
  let m;
  if (opts.chatPattern && (m = msg.match(opts.chatPattern)) && m.groups?.name) {
    return { type: 'chat', player: m.groups.name, message: m.groups.message ?? '' };
  }
  if ((m = msg.match(/^(?:\[Not Secure\] )?<([^>\s]{1,40})> (.*)$/))) return { type: 'chat', player: m[1], message: m[2] };
  if ((m = msg.match(/^([.*]?\w{2,16}) joined the game$/))) return { type: 'join', player: m[1] };
  if ((m = msg.match(/^([.*]?\w{2,16}) left the game$/))) return { type: 'leave', player: m[1] };
  if ((m = msg.match(/^([.*]?\w{2,16}) has (?:made the advancement|completed the challenge|reached the goal) \[(.+)\]$/))) {
    return { type: 'advancement', player: m[1], advancement: m[2] };
  }
  // Bedrock Dedicated Server
  if ((m = msg.match(/^Player connected: ([^,]+), xuid/))) return { type: 'join', player: m[1].trim() };
  if ((m = msg.match(/^Player disconnected: ([^,]+), xuid/))) return { type: 'leave', player: m[1].trim() };
  if (/^Done \([\d.,]+s\)! For help, type/.test(msg) || /^Server started\.$/.test(msg)) return { type: 'started' };
  if (/^Stopping (?:the )?server/i.test(msg) || /^Server stop requested\.$/.test(msg)) return { type: 'stopping' };
  return null;
}

/**
 * Compares two player lists.
 * @param {string[]} before
 * @param {string[]} after
 */
function diffPlayers(before, after) {
  const a = new Set(before);
  const b = new Set(after);
  return { joined: after.filter((p) => !a.has(p)), left: before.filter((p) => !b.has(p)) };
}

module.exports = { PLAYER_NAME, isValidPlayerName, parseListOutput, parseWhitelistOutput, logMessage, parseLogLine, diffPlayers };

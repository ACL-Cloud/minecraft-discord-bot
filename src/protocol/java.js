'use strict';

/**
 * Minecraft Java Edition "Server List Ping" (the request the multiplayer
 * screen sends). Works on every server since 1.7, no plugin or setting needed.
 * Spec: https://minecraft.wiki/w/Java_Edition_protocol/Server_List_Ping
 */

const net = require('node:net');
const dns = require('node:dns').promises;
const { encodeVarInt, decodeVarInt, encodeString } = require('./varint');
const { cleanMotd } = require('./text');

// Any recent protocol number works: servers answer the status request whatever the version.
const PROTOCOL_VERSION = 767;
const MAX_FRAME = 2 * 1024 * 1024; // the JSON with a favicon stays far below this

/** Prefixes a packet with its VarInt length. */
function frame(payload) {
  return Buffer.concat([encodeVarInt(payload.length), payload]);
}

/** Handshake packet (id 0x00) asking for the "status" state (1). */
function buildHandshake(host, port, protocol = PROTOCOL_VERSION) {
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(port);
  return frame(Buffer.concat([encodeVarInt(0x00), encodeVarInt(protocol), encodeString(host), portBuf, encodeVarInt(1)]));
}

function buildStatusRequest() {
  return frame(encodeVarInt(0x00));
}

/** Ping packet (id 0x01) with an 8-byte payload the server echoes back. */
function buildPing(payload = BigInt(Date.now())) {
  const buf = Buffer.alloc(8);
  buf.writeBigInt64BE(BigInt(payload));
  return frame(Buffer.concat([encodeVarInt(0x01), buf]));
}

/**
 * Pulls complete length-prefixed frames out of a growing buffer.
 * @param {Buffer} buf
 * @returns {{ frames: Buffer[], rest: Buffer }}
 */
function splitFrames(buf) {
  const frames = [];
  let offset = 0;
  while (offset < buf.length) {
    const len = decodeVarInt(buf, offset);
    if (!len) break;
    if (len.value < 0 || len.value > MAX_FRAME) throw new Error('Invalid packet length');
    const start = offset + len.size;
    if (start + len.value > buf.length) break;
    frames.push(buf.subarray(start, start + len.value));
    offset = start + len.value;
  }
  return { frames, rest: buf.subarray(offset) };
}

/**
 * Parses the body of a status response frame (packet id + JSON string).
 * @param {Buffer} body frame content, without the length prefix
 */
function parseStatusFrame(body) {
  const id = decodeVarInt(body, 0);
  if (!id || id.value !== 0x00) throw new Error('Unexpected packet id in status response');
  const len = decodeVarInt(body, id.size);
  if (!len) throw new Error('Truncated status response');
  const start = id.size + len.size;
  const json = body.subarray(start, start + len.value).toString('utf8');
  return normalizeStatus(JSON.parse(json));
}

/**
 * Normalises the status JSON into the shape the bot uses for both editions.
 * @param {any} raw
 */
function normalizeStatus(raw) {
  const players = raw.players || {};
  const sample = Array.isArray(players.sample)
    ? players.sample.map((p) => String(p.name || '')).filter((n) => n && !/§/.test(n) && n !== 'Anonymous Player')
    : [];
  return {
    edition: 'java',
    online: true,
    version: cleanMotd(raw.version?.name || ''),
    protocol: Number(raw.version?.protocol ?? -1),
    motd: cleanMotd(raw.description ?? ''),
    players: { online: Number(players.online) || 0, max: Number(players.max) || 0, sample },
    favicon: typeof raw.favicon === 'string' ? raw.favicon : null,
    enforcesSecureChat: Boolean(raw.enforcesSecureChat),
    modded: Boolean(raw.modinfo || raw.forgeData)
  };
}

/** Resolves `_minecraft._tcp.<host>` like the game does when no port is given. */
async function resolveSrv(host) {
  try {
    const records = await dns.resolveSrv(`_minecraft._tcp.${host}`);
    if (records.length) return { host: records[0].name, port: records[0].port };
  } catch { /* no SRV record: use the host as is */ }
  return null;
}

/**
 * Pings a Java server.
 * @param {string} host
 * @param {number} [port] 25565 by default; when omitted, the SRV record is tried first
 * @param {{ timeout?: number }} [opts]
 */
async function pingJava(host, port, { timeout = 5000 } = {}) {
  let target = { host, port: port || 25565 };
  if (!port && !net.isIP(host)) target = (await resolveSrv(host)) || target;

  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: target.host, port: target.port });
    let buf = Buffer.alloc(0);
    let status = null;
    let sentAt = 0;
    const done = (err, value) => {
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err); else resolve(value);
    };
    const timer = setTimeout(() => done(new Error('Timed out')), timeout);
    socket.once('error', (err) => done(err));
    socket.on('close', () => { if (status) done(null, status); else done(new Error('Connection closed')); });
    socket.once('connect', () => {
      // Use the address typed by the user, like the client: proxies route on it.
      socket.write(Buffer.concat([buildHandshake(host, target.port), buildStatusRequest()]));
    });
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      let parsed;
      try { parsed = splitFrames(buf); } catch (err) { done(err); return; }
      buf = parsed.rest;
      for (const f of parsed.frames) {
        try {
          if (!status) {
            status = parseStatusFrame(f);
            sentAt = Date.now();
            socket.write(buildPing(BigInt(sentAt)));
          } else {
            status.latency = Date.now() - sentAt;
            done(null, status);
          }
        } catch (err) { done(err); return; }
      }
    });
  });
}

module.exports = { buildHandshake, buildStatusRequest, buildPing, splitFrames, parseStatusFrame, normalizeStatus, pingJava, resolveSrv };

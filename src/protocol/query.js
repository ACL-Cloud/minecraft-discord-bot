'use strict';

/**
 * Minecraft Java "Query" protocol (GameSpy 4, UDP). Gives the full player list,
 * unlike the server list ping which only shows a sample of 12 names.
 * Needs `enable-query=true` (and `query.port`) in server.properties.
 * Spec: https://minecraft.wiki/w/Query
 */

const dgram = require('node:dgram');
const net = require('node:net');
const { stripCodes } = require('./text');

const TYPE_HANDSHAKE = 0x09;
const TYPE_STAT = 0x00;
const PLAYER_MARKER = Buffer.from('\x01player_\x00\x00', 'latin1');

/** Session IDs must only use the low 4 bits of each byte. */
function sessionId(n = Math.floor(Math.random() * 0xffffffff)) {
  return (n & 0x0f0f0f0f) >>> 0;
}

function buildHandshake(session) {
  const buf = Buffer.alloc(7);
  buf.writeUInt16BE(0xfefd, 0);
  buf.writeUInt8(TYPE_HANDSHAKE, 2);
  buf.writeInt32BE(session | 0, 3);
  return buf;
}

/** Full stat request: same header + challenge token + 4 bytes of padding. */
function buildFullStat(session, token) {
  const buf = Buffer.alloc(15);
  buf.writeUInt16BE(0xfefd, 0);
  buf.writeUInt8(TYPE_STAT, 2);
  buf.writeInt32BE(session | 0, 3);
  buf.writeInt32BE(token | 0, 7);
  return buf;
}

/** @param {Buffer} buf handshake response: type, session, token as a NUL-terminated decimal string */
function parseHandshake(buf) {
  if (buf.length < 6 || buf[0] !== TYPE_HANDSHAKE) throw new Error('Not a query handshake response');
  const end = buf.indexOf(0, 5);
  const token = Number.parseInt(buf.subarray(5, end === -1 ? buf.length : end).toString('ascii'), 10);
  if (!Number.isFinite(token)) throw new Error('Bad challenge token');
  return { session: buf.readInt32BE(1), token };
}

/** @param {Buffer} buf full stat response */
function parseFullStat(buf) {
  if (buf.length < 16 || buf[0] !== TYPE_STAT) throw new Error('Not a query stat response');
  // 1 byte type, 4 bytes session, 11 bytes "splitnum\0\x80\0" padding.
  let offset = 16;
  const kv = {};
  for (;;) {
    const kEnd = buf.indexOf(0, offset);
    if (kEnd === -1) throw new Error('Truncated key/value section');
    const key = buf.subarray(offset, kEnd).toString('utf8');
    offset = kEnd + 1;
    if (!key) break;
    const vEnd = buf.indexOf(0, offset);
    if (vEnd === -1) throw new Error('Truncated key/value section');
    kv[key] = buf.subarray(offset, vEnd).toString('utf8');
    offset = vEnd + 1;
  }
  const marker = buf.indexOf(PLAYER_MARKER, offset - 1);
  const players = [];
  if (marker !== -1) {
    offset = marker + PLAYER_MARKER.length;
    while (offset < buf.length) {
      const end = buf.indexOf(0, offset);
      if (end === -1 || end === offset) break;
      players.push(buf.subarray(offset, end).toString('utf8'));
      offset = end + 1;
    }
  }
  return {
    motd: stripCodes(kv.hostname || '').trim(),
    gametype: kv.gametype || '',
    version: kv.version || '',
    plugins: kv.plugins || '',
    map: kv.map || '',
    online: Number(kv.numplayers) || 0,
    max: Number(kv.maxplayers) || 0,
    players
  };
}

/**
 * Runs handshake + full stat over UDP.
 * @param {string} host
 * @param {number} [port] query.port, 25565 by default
 */
function queryFull(host, port = 25565, { timeout = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
    const session = sessionId();
    let step = 'handshake';
    const done = (err, value) => {
      clearTimeout(timer);
      try { socket.close(); } catch { /* already closed */ }
      if (err) reject(err); else resolve(value);
    };
    const timer = setTimeout(() => done(new Error('Query timed out (is enable-query=true?)')), timeout);
    socket.on('error', (err) => done(err));
    socket.on('message', (msg) => {
      try {
        if (step === 'handshake') {
          const { token } = parseHandshake(msg);
          step = 'stat';
          socket.send(buildFullStat(session, token), port, host);
        } else {
          done(null, parseFullStat(msg));
        }
      } catch (err) { done(err); }
    });
    socket.send(buildHandshake(session), port, host, (err) => { if (err) done(err); });
  });
}

module.exports = { sessionId, buildHandshake, buildFullStat, parseHandshake, parseFullStat, queryFull, PLAYER_MARKER };

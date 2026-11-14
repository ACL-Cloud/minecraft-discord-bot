'use strict';

/**
 * Minecraft Bedrock Edition status, through the RakNet "Unconnected Ping"
 * (UDP, port 19132 by default). Also answered by Geyser.
 * Spec: https://wiki.vg/Raknet_Protocol#Unconnected_Ping
 */

const dgram = require('node:dgram');
const net = require('node:net');
const { stripCodes } = require('./text');

const MAGIC = Buffer.from('00ffff00fefefefefdfdfdfd12345678', 'hex');
const UNCONNECTED_PING = 0x01;
const UNCONNECTED_PONG = 0x1c;

/**
 * @param {bigint} time
 * @param {bigint} clientGuid
 */
function buildUnconnectedPing(time = BigInt(Date.now()), clientGuid = 0n) {
  const buf = Buffer.alloc(1 + 8 + 16 + 8);
  buf.writeUInt8(UNCONNECTED_PING, 0);
  buf.writeBigInt64BE(BigInt(time), 1);
  MAGIC.copy(buf, 9);
  buf.writeBigInt64BE(BigInt(clientGuid), 25);
  return buf;
}

/**
 * Parses an Unconnected Pong. The server ID string looks like
 * `MCPE;MOTD line 1;protocol;version;online;max;serverId;MOTD line 2;gamemode;gamemode id;port v4;port v6;`
 * @param {Buffer} buf
 */
function parseUnconnectedPong(buf) {
  if (buf.length < 35 || buf[0] !== UNCONNECTED_PONG) throw new Error('Not an Unconnected Pong');
  if (!buf.subarray(17, 33).equals(MAGIC)) throw new Error('Bad RakNet magic');
  const len = buf.readUInt16BE(33);
  const text = buf.subarray(35, 35 + len).toString('utf8');
  const f = text.split(';');
  if (f.length < 6) throw new Error('Malformed Bedrock server ID string');
  const motd = [f[1], f[7]].filter(Boolean).map((s) => stripCodes(s).trim()).filter(Boolean).join('\n');
  return {
    edition: 'bedrock',
    online: true,
    kind: f[0], // MCPE or MCEE (Education)
    version: f[3] || '',
    protocol: Number(f[2]) || -1,
    motd,
    players: { online: Number(f[4]) || 0, max: Number(f[5]) || 0, sample: [] },
    gamemode: f[8] || null,
    serverGuid: buf.readBigInt64BE(9).toString(),
    favicon: null
  };
}

/**
 * @param {string} host
 * @param {number} [port] 19132 by default
 * @param {{ timeout?: number }} [opts]
 */
function pingBedrock(host, port = 19132, { timeout = 5000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket(net.isIPv6(host) ? 'udp6' : 'udp4');
    const sentAt = Date.now();
    const done = (err, value) => {
      clearTimeout(timer);
      try { socket.close(); } catch { /* already closed */ }
      if (err) reject(err); else resolve(value);
    };
    const timer = setTimeout(() => done(new Error('Timed out')), timeout);
    socket.on('error', (err) => done(err));
    socket.on('message', (msg) => {
      try {
        const status = parseUnconnectedPong(msg);
        status.latency = Date.now() - sentAt;
        done(null, status);
      } catch { /* ignore stray packets */ }
    });
    socket.send(buildUnconnectedPing(BigInt(sentAt), BigInt(Math.floor(Math.random() * 2 ** 31))), port, host, (err) => { if (err) done(err); });
  });
}

module.exports = { MAGIC, buildUnconnectedPing, parseUnconnectedPong, pingBedrock };

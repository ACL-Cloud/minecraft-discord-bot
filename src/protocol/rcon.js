'use strict';

/**
 * Source RCON protocol as implemented by Minecraft Java (TCP, port 25575).
 * Needs `enable-rcon=true`, `rcon.port` and `rcon.password` in server.properties.
 * Packet: int32 LE length | int32 LE request id | int32 LE type | body | 0x00 | 0x00
 * Spec: https://minecraft.wiki/w/RCON
 */

const net = require('node:net');
const { EventEmitter } = require('node:events');

const TYPE = Object.freeze({ RESPONSE: 0, COMMAND: 2, AUTH_RESPONSE: 2, AUTH: 3 });
// Minecraft rejects request bodies over 1446 bytes; responses come in chunks of up to 4096 bytes.
const MAX_COMMAND_BYTES = 1446;
const MAX_PACKET = 4096 + 14;

/**
 * @param {number} id
 * @param {number} type
 * @param {string} body
 */
function encodePacket(id, type, body = '') {
  const payload = Buffer.from(body, 'utf8');
  const buf = Buffer.alloc(14 + payload.length);
  buf.writeInt32LE(10 + payload.length, 0);
  buf.writeInt32LE(id, 4);
  buf.writeInt32LE(type, 8);
  payload.copy(buf, 12);
  // the two trailing bytes are already 0
  return buf;
}

/**
 * Stream decoder: feed it raw TCP chunks, get whole packets back.
 * Handles packets split across chunks and several packets in one chunk.
 */
class PacketDecoder {
  constructor() { this.buf = Buffer.alloc(0); }

  /** @param {Buffer} chunk @returns {{ id: number, type: number, body: string }[]} */
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const packets = [];
    while (this.buf.length >= 4) {
      const len = this.buf.readInt32LE(0);
      if (len < 10 || len > MAX_PACKET) throw new Error(`Invalid RCON packet length ${len}`);
      if (this.buf.length < 4 + len) break;
      const id = this.buf.readInt32LE(4);
      const type = this.buf.readInt32LE(8);
      const body = this.buf.subarray(12, 4 + len - 2).toString('utf8');
      packets.push({ id, type, body });
      this.buf = this.buf.subarray(4 + len);
    }
    return packets;
  }
}

/**
 * Persistent RCON connection with a command queue, lazy connect and
 * automatic reconnect. One connection per server avoids the
 * "RCON Client started" log line on every poll.
 */
class RconClient extends EventEmitter {
  /**
   * @param {{ host: string, port?: number, password: string, timeout?: number, idleMs?: number }} opts
   */
  constructor({ host, port = 25575, password, timeout = 5000, idleMs = 5 * 60 * 1000 }) {
    super();
    this.host = host;
    this.port = port;
    this.password = password;
    this.timeout = timeout;
    this.idleMs = idleMs;
    this.socket = null;
    this.connecting = null;
    this.nextId = 1;
    this.queue = Promise.resolve();
    this.pending = null; // { id, endId, chunks, resolve, reject, timer }
    this.idleTimer = null;
  }

  _id() {
    this.nextId = (this.nextId % 0x7ffffffe) + 1;
    return this.nextId;
  }

  /** Opens the socket and authenticates. */
  connect() {
    if (this.socket) return Promise.resolve();
    if (this.connecting) return this.connecting;
    this.connecting = new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      const decoder = new PacketDecoder();
      const authId = this._id();
      let authed = false;
      const fail = (err) => {
        clearTimeout(timer);
        socket.destroy();
        this.connecting = null;
        reject(err);
      };
      const timer = setTimeout(() => fail(new Error('RCON connection timed out')), this.timeout);
      socket.setNoDelay(true);
      socket.once('connect', () => socket.write(encodePacket(authId, TYPE.AUTH, this.password)));
      socket.on('data', (chunk) => {
        let packets;
        try { packets = decoder.push(chunk); } catch (err) { socket.destroy(err); return; }
        for (const p of packets) {
          if (!authed) {
            if (p.type !== TYPE.AUTH_RESPONSE) continue; // some servers send an empty RESPONSE first
            clearTimeout(timer);
            if (p.id === -1) { fail(new Error('RCON authentication failed: wrong password')); return; }
            authed = true;
            this.socket = socket;
            this.connecting = null;
            resolve();
          } else {
            this._onPacket(p);
          }
        }
      });
      socket.on('error', (err) => { if (!authed) fail(err); else this._drop(err); });
      socket.on('close', () => { if (authed) this._drop(new Error('RCON connection closed')); });
    });
    return this.connecting;
  }

  _onPacket(p) {
    const pending = this.pending;
    if (!pending) return;
    if (p.id === pending.id) {
      pending.chunks.push(p.body);
      if (!pending.markerSent && this.socket) {
        // Sent only now: vanilla reads one packet per socket read, so a marker
        // written together with the command would be lost.
        pending.markerSent = true;
        this.socket.write(encodePacket(pending.endId, TYPE.RESPONSE, ''));
      }
    } else if (p.id === pending.endId) {
      // The marker packet comes back after every chunk of the real answer.
      this._settle(null, pending.chunks.join(''));
    }
  }

  _settle(err, value) {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    clearTimeout(pending.timer);
    if (err) pending.reject(err); else pending.resolve(value);
  }

  _drop(err) {
    if (this.socket) {
      this.socket.removeAllListeners('data');
      this.socket.destroy();
    }
    this.socket = null;
    this._settle(err);
    this.emit('disconnect', err);
  }

  _armIdle() {
    clearTimeout(this.idleTimer);
    if (this.idleMs > 0) {
      this.idleTimer = setTimeout(() => { if (!this.pending) this.close(); }, this.idleMs);
      this.idleTimer.unref?.();
    }
  }

  /**
   * Runs a console command (without the leading slash) and returns its output.
   * Commands are sent one at a time.
   * @param {string} command
   */
  send(command) {
    const cmd = String(command).replace(/^\//, '').replace(/[\r\n]+/g, ' ').trim();
    if (!cmd) return Promise.reject(new Error('Empty command'));
    if (Buffer.byteLength(cmd, 'utf8') > MAX_COMMAND_BYTES) return Promise.reject(new Error('Command is too long for RCON'));
    const run = async () => {
      clearTimeout(this.idleTimer);
      await this.connect();
      return new Promise((resolve, reject) => {
        const id = this._id();
        const endId = this._id();
        const timer = setTimeout(() => {
          // Got part of the answer but no marker (old or modded server): return what we have.
          if (this.pending?.chunks.length) this._settle(null, this.pending.chunks.join(''));
          else this._drop(new Error('RCON command timed out'));
        }, this.timeout);
        // After the first chunk we send a RESPONSE-type packet (not a valid
        // request): the server answers it with "Unknown request" once the real
        // answer is fully sent, so we know long outputs are complete.
        this.pending = { id, endId, chunks: [], markerSent: false, resolve, reject, timer };
        this.socket.write(encodePacket(id, TYPE.COMMAND, cmd));
      });
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    result.finally(() => this._armIdle()).catch(() => {});
    return result;
  }

  close() {
    clearTimeout(this.idleTimer);
    if (this.socket) {
      const s = this.socket;
      this.socket = null;
      s.removeAllListeners();
      s.on('error', () => {});
      s.end();
      s.destroy();
    }
  }
}

module.exports = { TYPE, MAX_COMMAND_BYTES, encodePacket, PacketDecoder, RconClient };

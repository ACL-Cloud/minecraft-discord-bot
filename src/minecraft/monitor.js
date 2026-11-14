'use strict';

/**
 * Watches one Minecraft server: pings it every interval, works out the full
 * player list from the best source available (Query > RCON `list` > ping
 * sample) and turns changes into events.
 *
 * Events: 'update' (snapshot changed), 'online', 'offline', 'join', 'leave',
 * and from the log file: 'chat', 'advancement', 'started', 'stopping'.
 */

const { EventEmitter } = require('node:events');
const javaProto = require('../protocol/java');
const bedrockProto = require('../protocol/bedrock');
const queryProto = require('../protocol/query');
const { RconClient } = require('../protocol/rcon');
const { LogTail } = require('./logtail');
const { parseListOutput, parseLogLine, diffPlayers } = require('./parsers');

// A server is declared offline after this many failed pings in a row (avoids flapping alerts).
const OFFLINE_AFTER = 2;

class ServerMonitor extends EventEmitter {
  /**
   * @param {ReturnType<typeof import('../config').normalizeServer>} server
   * @param {{ ping?: Function, query?: Function, rcon?: { send(cmd: string): Promise<string>, close(): void } | null, timeout?: number }} [deps]
   */
  constructor(server, deps = {}) {
    super();
    this.server = server;
    this.timeout = deps.timeout ?? 5000;
    this.ping = deps.ping || (server.edition === 'bedrock'
      ? (h, p, o) => bedrockProto.pingBedrock(h, p || 19132, o)
      : (h, p, o) => javaProto.pingJava(h, p, o));
    this.query = deps.query || queryProto.queryFull;
    this.rcon = deps.rcon !== undefined ? deps.rcon : (server.rcon ? new RconClient({ ...server.rcon, timeout: this.timeout }) : null);
    this.snapshot = null;
    this.failures = 0;
    this.knownOnline = null; // null until the first answer, then true / false
    this.tail = null;
    this.timer = null;
    this.polling = null;
    this.soonTimer = null;
  }

  /** Whether join/leave events come from the log (more precise) rather than list diffs. */
  get usesLog() { return Boolean(this.tail); }

  start(intervalSec) {
    if (this.server.logFile && !this.tail) {
      this.tail = new LogTail(this.server.logFile);
      this.tail.on('line', (line) => this._onLogLine(line));
      this.tail.on('error', (err) => this.emit('warn', `log ${this.server.logFile}: ${err.message}`));
      this.tail.start();
    }
    this.poll();
    this.timer = setInterval(() => this.poll(), intervalSec * 1000);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
    clearTimeout(this.soonTimer);
    this.tail?.stop();
    this.rcon?.close();
  }

  _onLogLine(line) {
    const ev = parseLogLine(line, { chatPattern: this.server.chatPattern });
    if (!ev) return;
    if (ev.type === 'join' || ev.type === 'leave') {
      this.emit(ev.type, ev.player);
      this._pollSoon(); // refresh the panel without waiting for the next interval
    } else if (ev.type === 'started') {
      this.poll();
    } else {
      this.emit(ev.type, ev);
    }
  }

  _pollSoon() {
    if (this.soonTimer) return;
    this.soonTimer = setTimeout(() => { this.soonTimer = null; this.poll(); }, 3000);
    this.soonTimer.unref?.();
  }

  /** Full player list, or null when only a partial sample is known. */
  async _players(status) {
    const { host } = this.server;
    if (this.server.edition === 'java' && this.server.queryPort) {
      try {
        const q = await this.query(host, this.server.queryPort, { timeout: this.timeout });
        return { list: q.players, source: 'query', plugins: q.plugins, map: q.map };
      } catch (err) { this.emit('warn', `query: ${err.message}`); }
    }
    if (this.rcon) {
      try {
        const parsed = parseListOutput(await this.rcon.send('list'));
        if (parsed) return { list: parsed.players, source: 'rcon' };
      } catch (err) { this.emit('warn', `rcon: ${err.message}`); }
    }
    const sample = status.players.sample || [];
    // The sample is the full list when every connected player is in it.
    if (status.players.online === 0 || sample.length >= status.players.online) return { list: sample, source: 'ping' };
    return { list: null, source: 'ping', partial: sample };
  }

  /** Pings once and emits events. Concurrent calls share the same run. */
  poll() {
    if (!this.polling) this.polling = this._poll().finally(() => { this.polling = null; });
    return this.polling;
  }

  async _poll() {
    const { host, port } = this.server;
    let status = null;
    let error = null;
    try {
      status = await this.ping(host, port, { timeout: this.timeout });
    } catch (err) {
      error = err;
    }
    const prev = this.snapshot;
    let snap;
    if (status) {
      this.failures = 0;
      const players = await this._players(status);
      const list = players.list ? [...players.list].sort((a, b) => a.localeCompare(b)) : null;
      snap = {
        online: true,
        version: status.version,
        motd: status.motd,
        latency: status.latency ?? null,
        players: { online: status.players.online, max: status.players.max, list, partial: players.partial || null, source: players.source },
        gamemode: status.gamemode || null,
        error: null
      };
    } else {
      this.failures += 1;
      if (prev?.online && this.failures < OFFLINE_AFTER) return prev; // one missed ping: wait for the next one
      snap = { online: false, error: error?.message || 'unreachable', players: { online: 0, max: prev?.players?.max || 0, list: [], partial: null, source: null } };
    }

    // Join / leave from list changes, unless the log file already reports them.
    if (!this.usesLog && prev?.online && snap.online && prev.players.list && snap.players.list) {
      const { joined, left } = diffPlayers(prev.players.list, snap.players.list);
      for (const p of joined) this.emit('join', p);
      for (const p of left) this.emit('leave', p);
    }

    if (this.knownOnline !== null && this.knownOnline !== snap.online) this.emit(snap.online ? 'online' : 'offline', snap);
    this.knownOnline = snap.online;

    const changed = !prev || fingerprint(prev) !== fingerprint(snap);
    snap.checkedAt = Date.now();
    snap.changedAt = changed ? snap.checkedAt : prev.changedAt;
    this.snapshot = snap;
    if (changed) this.emit('update', snap);
    return snap;
  }
}

/** What counts as a visible change (latency is left out: it moves on every ping). */
function fingerprint(s) {
  return JSON.stringify([s.online, s.version, s.motd, s.players.online, s.players.max, s.players.list, s.players.partial]);
}

module.exports = { ServerMonitor, OFFLINE_AFTER, fingerprint };

'use strict';

/**
 * Small JSON store (data/state.json): status panel message IDs, channels set
 * with /setup, and Discord ↔ Minecraft account links. Writes are batched and
 * atomic (temporary file + rename), so a crash never leaves a half-written file.
 */

const fs = require('node:fs');
const path = require('node:path');

class Store {
  /** @param {string|null} file null keeps everything in memory (tests, dry run) */
  constructor(file) {
    this.file = file;
    this.data = { panels: {}, channels: {}, links: {} };
    this.timer = null;
    if (file && fs.existsSync(file)) {
      try {
        const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
        this.data = { ...this.data, ...loaded };
      } catch (err) {
        // Keep the broken file for inspection and start clean.
        fs.renameSync(file, `${file}.broken-${Date.now()}`);
        console.warn(`[store] ${file} was unreadable (${err.message}); a fresh one was created.`);
      }
    }
  }

  _bucket(name, serverId) {
    this.data[name][serverId] ??= {};
    return this.data[name][serverId];
  }

  /** Channel chosen with /setup, or null. kind: status | events | chat | counter */
  channel(serverId, kind) {
    const v = this.data.channels[serverId]?.[kind];
    return v === undefined ? undefined : v; // null = disabled on purpose
  }

  setChannel(serverId, kind, channelId) {
    this._bucket('channels', serverId)[kind] = channelId;
    this.save();
  }

  panel(serverId) { return this.data.panels[serverId] || null; }

  setPanel(serverId, value) {
    if (value) this.data.panels[serverId] = value; else delete this.data.panels[serverId];
    this.save();
  }

  /** Minecraft name linked to a Discord user on a server. */
  link(serverId, userId) { return this.data.links[serverId]?.[userId] || null; }

  /** Discord user linked to a Minecraft name (case-insensitive). */
  linkOwner(serverId, playerName) {
    const links = this.data.links[serverId] || {};
    const lower = playerName.toLowerCase();
    return Object.keys(links).find((uid) => links[uid].toLowerCase() === lower) || null;
  }

  setLink(serverId, userId, playerName) {
    const bucket = this._bucket('links', serverId);
    if (playerName) bucket[userId] = playerName; else delete bucket[userId];
    this.save();
  }

  save() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => this.flush(), 500);
    this.timer.unref?.();
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.file) return;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Store };

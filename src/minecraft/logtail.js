'use strict';

/**
 * Follows a log file (logs/latest.log) like `tail -F`: reads new lines every
 * second, and starts again from the top when the file is rotated or truncated.
 * Polling uses a few bytes of RAM and works on Docker volumes and network
 * file systems where fs.watch is unreliable.
 */

const fs = require('node:fs');
const { EventEmitter } = require('node:events');

const MAX_READ = 256 * 1024;

class LogTail extends EventEmitter {
  /** @param {string} file @param {{ intervalMs?: number, fromStart?: boolean }} [opts] */
  constructor(file, { intervalMs = 1000, fromStart = false } = {}) {
    super();
    this.file = file;
    this.intervalMs = intervalMs;
    this.position = null;
    this.ino = null;
    this.partial = '';
    this.fromStart = fromStart;
    this.timer = null;
    this.busy = false;
  }

  start() {
    if (this.timer) return this;
    this.timer = setInterval(() => this.poll(), this.intervalMs);
    this.timer.unref?.();
    this.poll();
    return this;
  }

  stop() {
    clearInterval(this.timer);
    this.timer = null;
  }

  async poll() {
    if (this.busy) return;
    this.busy = true;
    try {
      let stat;
      try { stat = await fs.promises.stat(this.file); } catch (err) {
        if (err.code !== 'ENOENT') this.emit('error', err);
        return;
      }
      if (this.position === null) {
        // First look at the file: skip the history unless asked otherwise.
        this.position = this.fromStart ? 0 : stat.size;
        this.ino = stat.ino;
      } else if (stat.ino !== this.ino || stat.size < this.position) {
        // Rotated (new latest.log) or truncated: read the new file from the top.
        this.position = 0;
        this.ino = stat.ino;
        this.partial = '';
      }
      if (stat.size <= this.position) return;
      const length = Math.min(stat.size - this.position, MAX_READ);
      const fh = await fs.promises.open(this.file, 'r');
      try {
        const buf = Buffer.alloc(length);
        const { bytesRead } = await fh.read(buf, 0, length, this.position);
        this.position += bytesRead;
        const text = this.partial + buf.subarray(0, bytesRead).toString('utf8');
        const lines = text.split('\n');
        this.partial = lines.pop() ?? '';
        for (const line of lines) if (line.trim()) this.emit('line', line);
      } finally {
        await fh.close();
      }
    } catch (err) {
      this.emit('error', err);
    } finally {
      this.busy = false;
    }
  }
}

module.exports = { LogTail };

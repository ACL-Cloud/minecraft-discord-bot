'use strict';

/**
 * End-to-end tests over real sockets on 127.0.0.1: small fake servers speak the
 * Java status, Bedrock RakNet, Query and RCON protocols the way vanilla does.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const dgram = require('node:dgram');
const fs = require('node:fs');
const path = require('node:path');
const java = require('../src/protocol/java');
const bedrock = require('../src/protocol/bedrock');
const query = require('../src/protocol/query');
const { RconClient, encodePacket } = require('../src/protocol/rcon');
const { ServerMonitor } = require('../src/minecraft/monitor');
const { normalizeServer } = require('../src/config');
const { decodeVarInt } = require('../src/protocol/varint');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name));
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
const bindUdp = (sock) => new Promise((r) => sock.bind(0, '127.0.0.1', () => r(sock.address().port)));

/** Java status server: checks the handshake, answers in small chunks, echoes the ping. */
function fakeJavaServer() {
  const seen = [];
  const server = net.createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on('data', async (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      const { frames, rest } = java.splitFrames(buf);
      buf = rest;
      for (const f of frames) {
        const id = decodeVarInt(f, 0).value;
        seen.push(id);
        if (id === 0 && f.length > 1) continue; // handshake
        if (id === 0) {
          // status request: send the answer in 3 pieces to exercise reassembly
          const status = fixture('java-status-vanilla.bin');
          const end = java.splitFrames(status).frames[0].length + 2;
          const answer = status.subarray(0, end);
          for (let i = 0; i < answer.length; i += 50) socket.write(answer.subarray(i, i + 50));
        } else if (id === 1) {
          socket.end(Buffer.concat([Buffer.from([f.length]), f]));
        }
      }
    });
  });
  return { server, seen };
}

/**
 * RCON server behaving like vanilla: one packet handled per socket read (the
 * rest of the read is dropped), answers split every 4096 bytes, "Unknown
 * request" for non-command packets.
 */
function fakeRconServer({ password = 'secret', commands = {} } = {}) {
  const log = [];
  const server = net.createServer((socket) => {
    let authed = false;
    socket.on('data', (chunk) => {
      if (chunk.length < 14) return;
      const id = chunk.readInt32LE(4);
      const type = chunk.readInt32LE(8);
      const body = chunk.subarray(12, 4 + chunk.readInt32LE(0) - 2).toString('utf8');
      if (type === 3) {
        authed = body === password;
        socket.write(encodePacket(authed ? id : -1, 2, ''));
        return;
      }
      if (!authed) { socket.destroy(); return; }
      if (type !== 2) { socket.write(encodePacket(id, 0, `Unknown request ${type.toString(16)}`)); return; }
      log.push(body);
      if (body === 'close-me') { socket.destroy(); return; }
      const answer = typeof commands[body] === 'function' ? commands[body]() : commands[body] ?? `ok: ${body}`;
      const parts = [];
      for (let i = 0; i < Math.max(answer.length, 1); i += 4096) parts.push(encodePacket(id, 0, answer.slice(i, i + 4096)));
      socket.write(Buffer.concat(parts));
    });
  });
  return { server, log };
}

test('pingJava against a local server: status, latency, chunked answer', async () => {
  const { server, seen } = fakeJavaServer();
  const port = await listen(server);
  try {
    const s = await java.pingJava('127.0.0.1', port, { timeout: 2000 });
    assert.equal(s.version, '1.21.4');
    assert.deepEqual(s.players.sample, ['Steve', 'Alex_02']);
    assert.equal(typeof s.latency, 'number');
    assert.deepEqual(seen, [0, 0, 1], 'handshake, status request, ping');
  } finally { server.close(); }
});

test('pingJava fails cleanly on a closed port and on timeout', async () => {
  const blackhole = net.createServer(() => {});
  const port = await listen(blackhole);
  try {
    await assert.rejects(java.pingJava('127.0.0.1', port, { timeout: 200 }), /Timed out/);
  } finally { blackhole.close(); }
  await assert.rejects(java.pingJava('127.0.0.1', 1, { timeout: 1000 }), /ECONNREFUSED/);
});

test('pingBedrock against a local RakNet responder', async () => {
  const sock = dgram.createSocket('udp4');
  sock.on('message', (msg, rinfo) => {
    assert.equal(msg[0], 0x01);
    sock.send(fixture('bedrock-pong-bds.bin'), rinfo.port, rinfo.address);
  });
  const port = await bindUdp(sock);
  try {
    const s = await bedrock.pingBedrock('127.0.0.1', port, { timeout: 2000 });
    assert.equal(s.version, '1.21.50');
    assert.equal(s.players.online, 2);
  } finally { sock.close(); }
});

test('queryFull: handshake then full stat, with the challenge token', async () => {
  const sock = dgram.createSocket('udp4');
  let tokenSeen = null;
  sock.on('message', (msg, rinfo) => {
    const session = msg.readInt32BE(3);
    if (msg[2] === 0x09) {
      const reply = Buffer.concat([Buffer.from([0x09]), msg.subarray(3, 7), Buffer.from('9513307\0')]);
      sock.send(reply, rinfo.port, rinfo.address);
    } else {
      tokenSeen = msg.readInt32BE(7);
      const answer = Buffer.from(fixture('query-fullstat.bin'));
      answer.writeInt32BE(session, 1);
      sock.send(answer, rinfo.port, rinfo.address);
    }
  });
  const port = await bindUdp(sock);
  try {
    const s = await query.queryFull('127.0.0.1', port, { timeout: 2000 });
    assert.equal(tokenSeen, 9513307);
    assert.deepEqual(s.players, ['Steve', 'Alex_02', '.BedrockGuy']);
  } finally { sock.close(); }
});

test('RCON client: auth, commands, long answers, queue and reconnect', async () => {
  const long = 'x'.repeat(10000);
  const { server, log } = fakeRconServer({ commands: { list: 'There are 1 of a max of 20 players online: Steve', long } });
  const port = await listen(server);
  const client = new RconClient({ host: '127.0.0.1', port, password: 'secret', timeout: 2000 });
  try {
    assert.equal(await client.send('list'), 'There are 1 of a max of 20 players online: Steve');
    assert.equal((await client.send('/long')).length, 10000, 'three 4096-byte packets joined back');
    const answers = await Promise.all(['a', 'b', 'c'].map((c) => client.send(`say ${c}`)));
    assert.deepEqual(answers, ['ok: say a', 'ok: say b', 'ok: say c'], 'concurrent commands are queued in order');
    await assert.rejects(client.send('close-me'), /closed/);
    assert.equal(await client.send('list'), 'There are 1 of a max of 20 players online: Steve', 'reconnects after the server dropped the link');
    assert.deepEqual(log, ['list', 'long', 'say a', 'say b', 'say c', 'close-me', 'list']);
    await assert.rejects(client.send('x'.repeat(2000)), /too long/);
    await assert.rejects(client.send('   '), /Empty/);
  } finally {
    client.close();
    server.close();
  }
});

test('RCON client: wrong password', async () => {
  const { server } = fakeRconServer();
  const port = await listen(server);
  const client = new RconClient({ host: '127.0.0.1', port, password: 'nope', timeout: 2000 });
  try {
    await assert.rejects(client.send('list'), /wrong password/);
  } finally { client.close(); server.close(); }
});

test('RCON client: newlines cannot smuggle a second command', async () => {
  const { server, log } = fakeRconServer();
  const port = await listen(server);
  const client = new RconClient({ host: '127.0.0.1', port, password: 'secret', timeout: 2000 });
  try {
    await client.send('say hi\nop Steve');
    assert.deepEqual(log, ['say hi op Steve']);
  } finally { client.close(); server.close(); }
});

test('ServerMonitor: full list from RCON, join/leave, offline after 2 misses, back online', async () => {
  let players = ['Steve'];
  let up = true;
  const { server: rconServer } = fakeRconServer({ commands: { list: () => `There are ${players.length} of a max of 20 players online: ${players.join(', ')}` } });
  const rconPort = await listen(rconServer);
  const server = normalizeServer({ name: 'Test', host: '127.0.0.1', port: 25565, rcon: { host: '127.0.0.1', port: rconPort, password: 'secret' } }, 0, { language: 'en' });
  const ping = async () => {
    if (!up) throw new Error('ECONNREFUSED');
    return { online: true, version: '1.21.4', motd: 'Hi', latency: 3, players: { online: players.length, max: 20, sample: players.slice(0, 1) } };
  };
  const m = new ServerMonitor(server, { ping, timeout: 2000 });
  const events = [];
  for (const type of ['join', 'leave', 'online', 'offline', 'update']) m.on(type, (d) => events.push(type === 'update' ? 'update' : `${type}:${typeof d === 'string' ? d : d.online}`));
  try {
    let snap = await m.poll();
    assert.deepEqual(snap.players.list, ['Steve']);
    assert.equal(snap.players.source, 'rcon');
    players = ['Steve', 'Alex_02'];
    await m.poll();
    players = ['Alex_02'];
    await m.poll();
    await m.poll(); // no change: no update event
    up = false;
    snap = await m.poll();
    assert.equal(snap.online, true, 'one missed ping is tolerated');
    snap = await m.poll();
    assert.equal(snap.online, false);
    up = true;
    await m.poll();
    assert.deepEqual(events, ['update', 'join:Alex_02', 'update', 'leave:Steve', 'update', 'offline:false', 'update', 'online:true', 'update']);
  } finally {
    m.stop();
    rconServer.close();
  }
});

test('ServerMonitor: partial ping sample is not used for join/leave', async () => {
  const server = normalizeServer({ name: 'Big', host: 'example.org' }, 0, { language: 'en' });
  let sample = ['A1', 'B2'];
  const m = new ServerMonitor(server, { ping: async () => ({ online: true, version: '', motd: '', players: { online: 50, max: 100, sample } }), rcon: null });
  const joins = [];
  m.on('join', (p) => joins.push(p));
  const snap = await m.poll();
  assert.equal(snap.players.list, null);
  assert.deepEqual(snap.players.partial, ['A1', 'B2']);
  sample = ['C3', 'D4'];
  await m.poll();
  assert.deepEqual(joins, []);
});

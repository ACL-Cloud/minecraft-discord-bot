'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { encodeVarInt, decodeVarInt, encodeString } = require('../src/protocol/varint');
const java = require('../src/protocol/java');
const bedrock = require('../src/protocol/bedrock');
const query = require('../src/protocol/query');
const rcon = require('../src/protocol/rcon');
const { cleanMotd, componentToText, stripCodes } = require('../src/protocol/text');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name));

test('VarInt: known encodings from the protocol spec', () => {
  const cases = [[0, '00'], [1, '01'], [127, '7f'], [128, '8001'], [255, 'ff01'], [25565, 'ddc701'], [2097151, 'ffff7f'], [2147483647, 'ffffffff07'], [-1, 'ffffffff0f']];
  for (const [value, hex] of cases) {
    assert.equal(encodeVarInt(value).toString('hex'), hex, `encode ${value}`);
    assert.deepEqual(decodeVarInt(Buffer.from(hex, 'hex')), { value, size: hex.length / 2 }, `decode ${hex}`);
  }
  assert.equal(decodeVarInt(Buffer.from('80', 'hex')), null, 'truncated VarInt returns null');
  assert.throws(() => decodeVarInt(Buffer.from('ffffffffff01', 'hex')), /too long/);
  assert.equal(encodeString('é').toString('hex'), '02c3a9');
});

test('Java: handshake and status request bytes', () => {
  const hs = java.buildHandshake('localhost', 25565, 767);
  // length 16 | id 0 | protocol 767 (ff05) | "localhost" | port 63dd | next state 1
  assert.equal(hs.toString('hex'), '1000ff05096c6f63616c686f737463dd01');
  assert.equal(java.buildStatusRequest().toString('hex'), '0100');
  const ping = java.buildPing(1n);
  assert.equal(ping.toString('hex'), '09010000000000000001');
});

test('Java: parses a vanilla status answer with players and the pong frame', () => {
  const { frames, rest } = java.splitFrames(fixture('java-status-vanilla.bin'));
  assert.equal(frames.length, 2);
  assert.equal(rest.length, 0);
  const s = java.parseStatusFrame(frames[0]);
  assert.equal(s.edition, 'java');
  assert.equal(s.version, '1.21.4');
  assert.equal(s.protocol, 769);
  assert.equal(s.motd, 'A Minecraft Server');
  assert.deepEqual(s.players, { online: 2, max: 20, sample: ['Steve', 'Alex_02'] });
  assert.equal(s.enforcesSecureChat, true);
});

test('Java: legacy § MOTD of a big network', () => {
  const s = java.parseStatusFrame(java.splitFrames(fixture('java-status-network.bin')).frames[0]);
  assert.equal(s.motd, 'Example Network [1.8/1.21]\nSKYBLOCK NEW EVENT');
  assert.equal(s.players.online, 26288);
  assert.equal(s.players.max, 200000);
  assert.ok(s.favicon.startsWith('data:image/png;base64,'));
});

test('Java: nested components, fake sample lines filtered, Forge detected', () => {
  const s = java.parseStatusFrame(java.splitFrames(fixture('java-status-components.bin')).frames[0]);
  assert.equal(s.motd, '⏴ Example Games [EU] ⏵\nBEDWARS + SKYBLOCK');
  assert.deepEqual(s.players.sample, [], 'sample lines with colour codes are adverts, not players');
  assert.equal(s.modded, true);
});

test('Java: frames split across TCP chunks are reassembled', () => {
  const buf = fixture('java-status-vanilla.bin');
  let pending = Buffer.alloc(0);
  const frames = [];
  for (let i = 0; i < buf.length; i += 7) {
    pending = Buffer.concat([pending, buf.subarray(i, i + 7)]);
    const out = java.splitFrames(pending);
    frames.push(...out.frames);
    pending = out.rest;
  }
  assert.equal(frames.length, 2);
  assert.equal(java.parseStatusFrame(frames[0]).players.online, 2);
});

test('Java: rejects wrong packet ids and absurd lengths', () => {
  assert.throws(() => java.parseStatusFrame(Buffer.from('0100', 'hex')), /Unexpected packet id/);
  assert.throws(() => java.splitFrames(Buffer.from('ffffffff07', 'hex')), /Invalid packet length/);
});

test('Bedrock: unconnected ping layout', () => {
  const p = bedrock.buildUnconnectedPing(1n, 2n);
  assert.equal(p.length, 33);
  assert.equal(p[0], 0x01);
  assert.equal(p.readBigInt64BE(1), 1n);
  assert.ok(p.subarray(9, 25).equals(bedrock.MAGIC));
  assert.equal(p.readBigInt64BE(25), 2n);
});

test('Bedrock: parses a Bedrock Dedicated Server pong', () => {
  const s = bedrock.parseUnconnectedPong(fixture('bedrock-pong-bds.bin'));
  assert.equal(s.edition, 'bedrock');
  assert.equal(s.kind, 'MCPE');
  assert.equal(s.motd, 'Dedicated Server\nBedrock level');
  assert.equal(s.version, '1.21.50');
  assert.equal(s.protocol, 766);
  assert.deepEqual(s.players, { online: 2, max: 10, sample: [] });
  assert.equal(s.gamemode, 'Survival');
});

test('Bedrock: network pong with colour codes', () => {
  const s = bedrock.parseUnconnectedPong(fixture('bedrock-pong-network.bin'));
  assert.equal(s.motd, 'BEDWARS & NEW GAME!\nC');
  assert.equal(s.players.online, 10316);
  assert.equal(s.players.max, 55000);
});

test('Bedrock: rejects other packets', () => {
  assert.throws(() => bedrock.parseUnconnectedPong(Buffer.alloc(40)), /Not an Unconnected Pong/);
  const bad = Buffer.from(fixture('bedrock-pong-bds.bin'));
  bad[20] ^= 0xff;
  assert.throws(() => bedrock.parseUnconnectedPong(bad), /magic/);
});

test('Query: handshake and full stat requests', () => {
  const session = query.sessionId(0xffffffff);
  assert.equal(session, 0x0f0f0f0f, 'session id keeps 4 bits per byte');
  assert.equal(query.buildHandshake(1).toString('hex'), 'fefd0900000001');
  assert.equal(query.buildFullStat(1, 9513307).toString('hex'), 'fefd00000000010091295b00000000');
});

test('Query: parses the handshake token and the full stat answer', () => {
  assert.deepEqual(query.parseHandshake(fixture('query-handshake.bin')), { session: 1, token: 9513307 });
  const s = query.parseFullStat(fixture('query-fullstat.bin'));
  assert.equal(s.motd, 'A Minecraft Server');
  assert.equal(s.version, '1.21.4');
  assert.equal(s.online, 3);
  assert.equal(s.max, 20);
  assert.equal(s.map, 'world');
  assert.match(s.plugins, /^Paper on 1\.21\.4/);
  assert.deepEqual(s.players, ['Steve', 'Alex_02', '.BedrockGuy']);
});

test('RCON: packet encoding matches the spec', () => {
  // length 14 (10 + "list") | id 5 | type 2 | "list" | 00 00
  assert.equal(rcon.encodePacket(5, rcon.TYPE.COMMAND, 'list').toString('hex'), '0e00000005000000020000006c6973740000');
  const auth = rcon.encodePacket(1, rcon.TYPE.AUTH, 'secret');
  assert.equal(auth.readInt32LE(0), 16);
  assert.equal(auth.readInt32LE(8), 3);
  assert.equal(auth.length, 20);
  assert.equal(rcon.encodePacket(1, 0, '').length, 14, 'empty body still has its two NUL bytes');
});

test('RCON: decoder handles split, merged and multi-packet answers', () => {
  const dec = new rcon.PacketDecoder();
  const buf = fixture('rcon-split-answer.bin');
  const got = [];
  for (const byte of buf) got.push(...dec.push(Buffer.from([byte])));
  assert.deepEqual(got.map((p) => p.id), [7, 7, 8]);
  assert.equal(got[0].body + got[1].body, 'There are 3 of a max of 20 players online: Steve, Alex_02, .BedrockGuy');

  const merged = new rcon.PacketDecoder().push(fixture('rcon-auth-ok.bin'));
  assert.deepEqual(merged, [{ id: 1, type: 0, body: '' }, { id: 1, type: 2, body: '' }]);
  assert.equal(new rcon.PacketDecoder().push(fixture('rcon-auth-fail.bin'))[0].id, -1);
  assert.throws(() => new rcon.PacketDecoder().push(Buffer.from('ffffff7f', 'hex')), /Invalid RCON packet length/);
});

test('Text components and colour codes', () => {
  assert.equal(stripCodes('§aGreen §lbold§r'), 'Green bold');
  assert.equal(componentToText(['a', { text: 'b', extra: [{ text: 'c' }, 'd'] }, 5]), 'abcd5');
  assert.equal(componentToText({ translate: 'menu.title' }), 'menu.title');
  assert.equal(cleanMotd({ text: '  Hello   \n\n  §cworld ' }), 'Hello\nworld');
});

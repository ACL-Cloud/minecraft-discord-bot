'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const p = require('../src/minecraft/parsers');
const { LogTail } = require('../src/minecraft/logtail');

const lines = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8').split('\n').filter(Boolean);

test('player names', () => {
  for (const ok of ['Steve', 'Alex_02', 'ab', 'A_very_long_nam3', '.BedrockGuy', '*Geyser_1']) assert.ok(p.isValidPlayerName(ok), ok);
  for (const bad of ['', 'a', 'name with space', 'Steve;op Alex', 'x'.repeat(17), 'Steve\nop me', '§aSteve', 'Ünïcode', '@everyone']) {
    assert.ok(!p.isValidPlayerName(bad), JSON.stringify(bad));
  }
});

test('list: 1.13+ format', () => {
  assert.deepEqual(p.parseListOutput('There are 2 of a max of 20 players online: Steve, Alex_02'), { online: 2, max: 20, players: ['Steve', 'Alex_02'] });
  assert.deepEqual(p.parseListOutput('There are 0 of a max of 20 players online: '), { online: 0, max: 20, players: [] });
  assert.deepEqual(p.parseListOutput('There are 1 of a max of 10 players online: .BedrockGuy'), { online: 1, max: 10, players: ['.BedrockGuy'] });
});

test('list: 1.12 and older', () => {
  assert.deepEqual(p.parseListOutput('There are 2/20 players online:\nSteve, Alex_02'), { online: 2, max: 20, players: ['Steve', 'Alex_02'] });
});

test('list: EssentialsX groups and colour codes', () => {
  const out = '§6There are §c3§6 out of maximum §c50§6 players online.\n§6admins§r: [Owner] Steve\n§6default§r: Alex_02, Notch (AFK)';
  assert.deepEqual(p.parseListOutput(out), { online: 3, max: 50, players: ['Steve', 'Alex_02', 'Notch'] });
});

test('list: unknown output gives null', () => {
  assert.equal(p.parseListOutput('Unknown command'), null);
});

test('whitelist list outputs across versions', () => {
  assert.deepEqual(p.parseWhitelistOutput('There are 2 whitelisted player(s): Steve, Alex_02'), ['Steve', 'Alex_02']);
  assert.deepEqual(p.parseWhitelistOutput('There are 3 whitelisted players: Steve, Alex_02 and Notch'), ['Steve', 'Alex_02', 'Notch']);
  assert.deepEqual(p.parseWhitelistOutput('There are no whitelisted players'), []);
});

test('log: vanilla latest.log', () => {
  const events = lines('latest-vanilla.log').map((l) => p.parseLogLine(l)).filter(Boolean);
  assert.deepEqual(events, [
    { type: 'started' },
    { type: 'join', player: 'Steve' },
    { type: 'chat', player: 'Steve', message: 'hello everyone' },
    { type: 'chat', player: 'Steve', message: 'this is a test with <brackets>' },
    { type: 'advancement', player: 'Steve', advancement: 'Stone Age' },
    { type: 'leave', player: 'Steve' },
    { type: 'stopping' }
  ]);
});

test('log: Paper with ANSI colours and Geyser players', () => {
  const events = lines('latest-paper.log').map((l) => p.parseLogLine(l)).filter(Boolean);
  assert.deepEqual(events.map((e) => e.type), ['started', 'join', 'chat', 'join', 'advancement']);
  assert.equal(events[2].player, 'Alex_02');
  assert.equal(events[2].message.trim(), 'salut tout le monde');
  assert.equal(events[3].player, '.BedrockGuy');
  assert.equal(events[4].advancement, 'How Did We Get Here?');
});

test('log: custom chat pattern for chat plugins', () => {
  const chatPattern = /^\[[^\]]+\] (?<name>\w+) » (?<message>.*)$/;
  const ev = p.parseLogLine('[15:03:20 INFO]: [Rank] Alex_02 » message from a chat plugin', { chatPattern });
  assert.deepEqual(ev, { type: 'chat', player: 'Alex_02', message: 'message from a chat plugin' });
});

test('log: Forge and Bedrock Dedicated Server', () => {
  const forge = lines('latest-forge.log').map((l) => p.parseLogLine(l)).filter(Boolean);
  assert.deepEqual(forge, [{ type: 'started' }, { type: 'join', player: 'Steve' }, { type: 'chat', player: 'Steve', message: 'modded hello' }]);
  const bds = lines('bedrock.log').map((l) => p.parseLogLine(l)).filter(Boolean);
  assert.deepEqual(bds, [{ type: 'started' }, { type: 'join', player: 'Bedrock Guy' }, { type: 'leave', player: 'Bedrock Guy' }]);
});

test('log: warnings and unrelated lines are ignored', () => {
  assert.equal(p.parseLogLine('[15:04:30] [Server thread/WARN]: <Steve> fake chat in a warning'), null);
  assert.equal(p.parseLogLine('random text'), null);
  assert.equal(p.logMessage('[15:03:10] [Server thread/INFO]: hello'), 'hello');
});

test('player list diff', () => {
  assert.deepEqual(p.diffPlayers(['Steve', 'Alex'], ['Alex', 'Notch']), { joined: ['Notch'], left: ['Steve'] });
});

test('LogTail follows appends, ignores history and survives rotation', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcbot-'));
  const file = path.join(dir, 'latest.log');
  fs.writeFileSync(file, '[10:00:00] [Server thread/INFO]: old line\n');
  const tail = new LogTail(file, { intervalMs: 20 });
  const seen = [];
  tail.on('line', (l) => seen.push(l));
  tail.start();
  await new Promise((r) => setTimeout(r, 60));
  fs.appendFileSync(file, 'first new line\nhalf ');
  await new Promise((r) => setTimeout(r, 60));
  fs.appendFileSync(file, 'line done\n');
  await new Promise((r) => setTimeout(r, 60));
  // Rotation: the server renames latest.log and starts a new file.
  fs.renameSync(file, path.join(dir, '2026-11-14-1.log'));
  fs.writeFileSync(file, 'after rotation\n');
  for (let i = 0; i < 50 && seen.length < 3; i++) await new Promise((r) => setTimeout(r, 20));
  tail.stop();
  assert.deepEqual(seen, ['first new line', 'half line done', 'after rotation']);
  fs.rmSync(dir, { recursive: true, force: true });
});

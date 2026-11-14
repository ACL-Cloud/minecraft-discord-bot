'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { RESTJSONErrorCodes } = require('discord.js');
const { loadConfig, validate, expandEnv } = require('../src/config');
const { statusEmbed, tellraw, chatLine, eventText, escapeMarkdown } = require('../src/discord/format');
const { Runtime } = require('../src/bot');
const { Store } = require('../src/store');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mcbot-'));

test('config: one server from environment variables', () => {
  const cfg = loadConfig({
    DISCORD_TOKEN: 'abc', MC_HOST: 'play.example.org', MC_PORT: '25570', MC_NAME: 'My Server', RCON_PASSWORD: 'pw',
    STATUS_CHANNEL_ID: '123456789012345678', WHITELIST_ROLE_IDS: '111111111111111111, 222222222222222222', BOT_LANGUAGE: 'fr', UPDATE_INTERVAL: '5'
  }, { cwd: tmp() });
  assert.equal(cfg.language, 'fr');
  assert.equal(cfg.intervalSec, 15, 'interval has a floor of 15 s');
  const s = cfg.servers[0];
  assert.equal(s.id, 'my-server');
  assert.equal(s.address, 'play.example.org:25570');
  assert.deepEqual(s.rcon, { host: 'play.example.org', port: 25575, password: 'pw' });
  assert.deepEqual(s.permissions.whitelist, ['111111111111111111', '222222222222222222']);
  assert.equal(s.channels.status, '123456789012345678');
  assert.deepEqual(validate(cfg), []);
});

test('config: servers.json with ${VAR} secrets and validation errors', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'servers.json'), JSON.stringify({
    servers: [
      { id: 'survival', name: 'Survie', host: 'mc.example.org', rcon: { password: '${RCON_SURVIVAL}', port: 25580 }, channels: { events: 'not-an-id' } },
      { id: 'survival', name: 'Bedrock', host: 'pe.example.org', edition: 'bedrock', rcon: { password: 'x' } },
      { name: 'No host' }
    ]
  }));
  const cfg = loadConfig({ RCON_SURVIVAL: 's3cret' }, { cwd: dir });
  assert.equal(cfg.servers[0].rcon.password, 's3cret');
  assert.equal(cfg.servers[0].rcon.port, 25580);
  assert.equal(cfg.servers[1].address, 'pe.example.org');
  const errors = validate(cfg);
  assert.ok(errors.some((e) => /channels.events is not a Discord ID/.test(e)));
  assert.ok(errors.some((e) => /used twice/.test(e)));
  assert.ok(errors.some((e) => /Bedrock Dedicated Server has no RCON/.test(e)));
  assert.ok(errors.some((e) => /host is missing/.test(e)));
  assert.deepEqual(validate(loadConfig({}, { cwd: tmp() })), ['No Minecraft server configured: set MC_HOST in .env or create servers.json.']);
  assert.deepEqual(expandEnv({ a: ['${X}', 1] }, { X: 'y' }), { a: ['y', 1] });
});

test('config: the shipped .env.example and servers.example.json load cleanly', () => {
  const { parseEnv } = require('node:util');
  const root = path.join(__dirname, '..');
  const env = parseEnv(fs.readFileSync(path.join(root, '.env.example'), 'utf8'));
  const fromEnv = loadConfig({ ...env, SERVERS_FILE: 'none.json' }, { cwd: root });
  assert.equal(fromEnv.servers.length, 1);
  assert.equal(fromEnv.servers[0].rcon, null, 'empty password = no RCON');
  assert.deepEqual(validate(fromEnv), []);
  const fromFile = loadConfig({ SERVERS_FILE: 'servers.example.json', RCON_PASSWORD_SURVIVAL: 'pw' }, { cwd: root });
  assert.deepEqual(fromFile.servers.map((s) => [s.id, s.edition, Boolean(s.rcon)]), [['survival', 'java', true], ['bedrock', 'bedrock', false]]);
  assert.deepEqual(validate(fromFile), []);
});

test('format: status embed online, partial sample and offline', () => {
  const server = loadConfig({ MC_HOST: 'play.example.org', MC_NAME: 'Survival' }, { cwd: tmp() }).servers[0];
  const online = statusEmbed(server, { online: true, version: 'Paper 1.21.4', motd: 'Hello *world*', latency: 9, players: { online: 3, max: 20, list: null, partial: ['Steve'] }, changedAt: 1700000000000 }, { lang: 'en', intervalSec: 60 });
  assert.equal(online.title, 'Survival · Online');
  assert.equal(online.description, '> Hello \\*world\\*');
  const list = online.fields.find((f) => f.name === 'Online now');
  assert.match(list.value, /^Steve\n-# 1 of 3 names shown/);
  assert.ok(online.fields.some((f) => f.value === 'Last change <t:1700000000:R>'));

  const offline = statusEmbed(server, { online: false, players: { online: 0, max: 20, list: [] } }, { lang: 'es', intervalSec: 30 });
  assert.equal(offline.title, 'Survival · Fuera de línea');
  assert.equal(offline.description, 'El servidor no responde al ping.');
  assert.equal(offline.footer.text, 'Comprobado cada 30 s');

  const many = Array.from({ length: 80 }, (_, i) => `Player${i}`);
  const big = statusEmbed(server, { online: true, version: '', motd: '', players: { online: 80, max: 100, list: many } }, { lang: 'fr', intervalSec: 60 });
  const field = big.fields.find((f) => f.name === 'Connectés');
  assert.ok(field.value.length <= 1024);
  assert.match(field.value, /et 20 de plus$/);
});

test('format: chat bridge escaping both ways', () => {
  const cmd = tellraw('Bob "the builder"', 'hi "all"\n\\ @a');
  assert.ok(cmd.startsWith('tellraw @a {'));
  const json = JSON.parse(cmd.slice('tellraw @a '.length));
  assert.equal(json.extra[0].text, '<Bob "the builder"> ');
  assert.equal(json.extra[1].text, 'hi "all" \\ @a', 'newline flattened, quotes kept inside valid JSON');
  assert.equal(tellraw('Bob', '   '), null);
  assert.equal(tellraw('Bob', 'x'.repeat(500)).length < 400, true);
  assert.equal(chatLine('Alex_02', '@everyone look **here**'), '**Alex\\_02**: @​everyone look \\*\\*here\\*\\*');
  assert.equal(escapeMarkdown('a_b'), 'a\\_b');
  assert.equal(eventText('join', { name: 'Survie' }, 'Steve', 'fr'), '**Steve** a rejoint Survie');
  assert.equal(eventText('advancement', { name: 'S' }, { player: 'Steve', advancement: 'Stone Age' }, 'en'), '**Steve** has made the advancement **Stone Age**');
});

test('store persists links and panels atomically', () => {
  const dir = tmp();
  const file = path.join(dir, 'data', 'state.json');
  const a = new Store(file);
  a.setLink('survival', 'u1', 'Steve');
  a.setPanel('survival', { channelId: 'c', messageId: 'm' });
  a.setChannel('survival', 'events', null);
  a.flush();
  const b = new Store(file);
  assert.equal(b.link('survival', 'u1'), 'Steve');
  assert.equal(b.linkOwner('survival', 'STEVE'), 'u1');
  assert.deepEqual(b.panel('survival'), { channelId: 'c', messageId: 'm' });
  assert.equal(b.channel('survival', 'events'), null, 'null = turned off on purpose');
  assert.equal(b.channel('survival', 'chat'), undefined);
  fs.writeFileSync(file, '{broken');
  const c = new Store(file);
  assert.deepEqual(c.data.links, {});
  assert.ok(fs.readdirSync(path.dirname(file)).some((f) => f.startsWith('state.json.broken-')));
});

// ------------------------------------------------------------ runtime with a fake Discord client

function fakeDiscord() {
  const channels = new Map();
  const make = (id, extra = {}) => {
    const ch = {
      id, name: 'voice', sent: [], edits: [], deleted: [], renames: [],
      isTextBased: () => true,
      send: async (payload) => { ch.sent.push(payload); return { id: `m${ch.sent.length}` }; },
      setName: async (name) => { ch.renames.push(name); ch.name = name; },
      messages: {
        edit: async (mid, payload) => {
          if (ch.missing?.has(mid)) throw Object.assign(new Error('Unknown Message'), { code: RESTJSONErrorCodes.UnknownMessage });
          ch.edits.push([mid, payload]);
        },
        delete: async (mid) => { ch.deleted.push(mid); }
      },
      ...extra
    };
    channels.set(id, ch);
    return ch;
  };
  const presences = [];
  const client = {
    channels: { fetch: async (id) => { if (!channels.has(id)) throw new Error('Unknown Channel'); return channels.get(id); } },
    user: { setPresence: (p) => presences.push(p.activities[0].name) }
  };
  return { client, make, presences };
}

function runtimeFor(serverInput, { store = new Store(null) } = {}) {
  const config = loadConfig({}, { cwd: tmp() });
  const { normalizeServer } = require('../src/config');
  config.servers = [normalizeServer(serverInput, 0, { language: 'en' })];
  config.intervalSec = 60;
  config.language = 'en';
  const monitor = new EventEmitter();
  const sent = [];
  monitor.rcon = { send: async (c) => { sent.push(c); return ''; }, close() {} };
  monitor.snapshot = { online: true, version: '1.21.4', motd: '', players: { online: 1, max: 20, list: ['Steve'] }, changedAt: 1 };
  const { client, make, presences } = fakeDiscord();
  const rt = new Runtime(config, { store, client, monitors: new Map([[config.servers[0].id, monitor]]) });
  rt.wire();
  return { rt, server: config.servers[0], monitor, make, presences, sent };
}

test('runtime: panel is posted once, then edited, and re-posted if deleted', async () => {
  const { rt, server, monitor, make } = runtimeFor({ id: 's', name: 'S', host: 'h', channels: { status: '100000000000000001' } });
  const ch = make('100000000000000001');
  monitor.emit('update');
  await rt.updatePanel(server);
  assert.equal(ch.sent.length, 1);
  assert.equal(ch.edits.length, 1, 'second update edits the same message');
  assert.deepEqual(rt.store.panel('s'), { channelId: '100000000000000001', messageId: 'm1' });
  ch.missing = new Set(['m1']);
  await rt.updatePanel(server);
  assert.equal(ch.sent.length, 2);
  assert.equal(rt.store.panel('s').messageId, 'm2');
});

test('runtime: /setup status moves the panel and /setup disable removes it', async () => {
  const { rt, server, make } = runtimeFor({ id: 's', name: 'S', host: 'h', channels: { status: '100000000000000001' } });
  const a = make('100000000000000001');
  const b = make('100000000000000002');
  await rt.updatePanel(server);
  await rt.setChannel(server, 'status', b);
  assert.deepEqual(a.deleted, ['m1']);
  assert.equal(b.sent.length, 1);
  await rt.disable(server, 'status');
  assert.deepEqual(b.deleted, ['m1']);
  assert.equal(rt.channelId(server, 'status'), null);
  await rt.updatePanel(server);
  assert.equal(b.sent.length, 1, 'nothing posted once disabled');
});

test('runtime: notifications follow the event switches', async () => {
  const { rt, server, make } = runtimeFor({ id: 's', name: 'Survie', host: 'h', language: 'fr', channels: { events: '100000000000000003' }, events: { advancements: false } });
  const ch = make('100000000000000003');
  await rt.notify(server, 'join', 'Steve');
  await rt.notify(server, 'advancement', { player: 'Steve', advancement: 'X' });
  await rt.notify(server, 'offline', {});
  assert.deepEqual(ch.sent.map((m) => m.content), ['**Steve** a rejoint Survie', '**Survie** est hors ligne.']);
  assert.deepEqual(ch.sent[0].allowedMentions, { parse: [] });
});

test('runtime: chat bridge sends tellraw for the bridged channel only', async () => {
  const { rt, sent, make, monitor } = runtimeFor({ id: 's', name: 'S', host: 'h', rcon: { password: 'x' }, channels: { chat: '100000000000000004' } });
  const ch = make('100000000000000004');
  const msg = (over) => ({ author: { bot: false, username: 'bob' }, member: { displayName: 'Bob' }, channelId: '100000000000000004', content: 'hello', cleanContent: 'hello', ...over });
  await rt.chatToMinecraft(msg());
  await rt.chatToMinecraft(msg({ channelId: '999' }));
  await rt.chatToMinecraft(msg({ author: { bot: true } }));
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^tellraw @a .*"<Bob> ".*"hello"/);
  monitor.emit('chat', { player: 'Steve', message: 'hi from game' });
  await new Promise((r) => setImmediate(r));
  assert.equal(ch.sent[0].content, '**Steve**: hi from game');
});

test('runtime: voice counter respects the Discord rename limit', async () => {
  const { rt, server, monitor, make } = runtimeFor({ id: 's', name: 'S', host: 'h', channels: { counter: '100000000000000005' } });
  const ch = make('100000000000000005');
  await rt.updateCounter(server);
  assert.deepEqual(ch.renames, ['1/20 players']);
  monitor.snapshot = { ...monitor.snapshot, players: { online: 2, max: 20, list: ['A1', 'B2'] } };
  await rt.updateCounter(server);
  assert.deepEqual(ch.renames, ['1/20 players'], 'second rename is delayed');
  assert.ok(rt.counterState.get('s').timer, 'a delayed rename is scheduled');
  clearTimeout(rt.counterState.get('s').timer);
});

test('runtime: presence shows the player count', () => {
  const { rt, presences } = runtimeFor({ id: 's', name: 'S', host: 'play.example.org' });
  rt.updatePresence();
  rt.updatePresence();
  assert.deepEqual(presences, ['1/20 players on play.example.org'], 'unchanged presence is not sent again');
});

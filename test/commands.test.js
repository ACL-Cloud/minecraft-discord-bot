'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PermissionsBitField, PermissionFlagsBits, ChannelType, MessageFlags } = require('discord.js');
const { buildCommands, handleCommand } = require('../src/discord/commands');
const { normalizeServer } = require('../src/config');
const { Store } = require('../src/store');

const ROLE_STAFF = '111111111111111111';
const ROLE_CONSOLE = '222222222222222222';
const ROLE_MEMBER = '333333333333333333';

function makeServers() {
  return [
    normalizeServer({ id: 'survival', name: 'Survival', host: 'play.example.org', rcon: { password: 'x' }, permissions: { whitelist: [ROLE_STAFF], console: [ROLE_CONSOLE] } }, 0, { language: 'en' }),
    normalizeServer({ id: 'creative', name: 'Creative', host: 'creative.example.org', port: 25566, permissions: { link: [ROLE_MEMBER] } }, 1, { language: 'en' }),
    normalizeServer({ id: 'pocket', name: 'Pocket', host: 'pe.example.org', edition: 'bedrock' }, 2, { language: 'en' })
  ];
}

/** Fake RCON: records commands, answers from a map. */
function fakeRcon(answers = {}) {
  const sent = [];
  return { sent, send: async (cmd) => { sent.push(cmd); if (answers[cmd] instanceof Error) throw answers[cmd]; return answers[cmd] ?? ''; }, close() {} };
}

function makeRuntime({ rconAnswers } = {}) {
  const servers = makeServers();
  const rcon = fakeRcon(rconAnswers);
  const snapshot = { online: true, version: '1.21.4', motd: 'Welcome', latency: 12, players: { online: 2, max: 20, list: ['Alex_02', 'Steve'], partial: null, source: 'rcon' }, changedAt: 1700000000000 };
  const monitors = new Map(servers.map((s) => [s.id, { snapshot, poll: async () => snapshot, rcon: s.id === 'survival' ? rcon : null }]));
  const calls = [];
  const rt = {
    config: { servers, language: 'en', intervalSec: 60, showHostingLink: true },
    store: new Store(null),
    rcon: (id) => monitors.get(id).rcon,
    monitor: (id) => monitors.get(id),
    canPost: () => true,
    chatIntent: false,
    chatIntentHint: () => 'enable the intent',
    setChannel: async (server, kind, channel) => calls.push(['setChannel', server.id, kind, channel.id]),
    disable: async (server, kind) => calls.push(['disable', server.id, kind]),
    log: { error() {} }
  };
  return { rt, rcon, calls, snapshot };
}

/** Minimal ChatInputCommandInteraction double. */
function interaction(commandName, { sub = null, options = {}, roles = [], perms = [], locale = 'en-US', userId = '999999999999999999' } = {}) {
  const replies = [];
  const i = {
    commandName, locale, guildId: '123456789012345678', user: { id: userId },
    member: { roles },
    memberPermissions: new PermissionsBitField(perms),
    deferred: false, replied: false, replies,
    options: {
      getSubcommand: () => sub,
      getString: (name, required) => { const v = options[name] ?? null; if (required && v == null) throw new Error(`missing ${name}`); return v; },
      getChannel: (name) => options[name] ?? null
    },
    reply: async (data) => { i.replied = true; replies.push(data); },
    deferReply: async (data) => { i.deferred = true; replies.push({ deferred: true, ...data }); },
    editReply: async (data) => { replies.push(data); }
  };
  return i;
}

const last = (i) => i.replies[i.replies.length - 1];
const text = (i) => last(i).content ?? '';

test('command definitions are valid for Discord', () => {
  const cmds = buildCommands({ servers: makeServers() });
  assert.deepEqual(cmds.map((c) => c.name), ['status', 'players', 'whitelist', 'link', 'unlink', 'kick', 'say', 'rcon', 'setup', 'help']);
  const walk = (opts = []) => opts.flatMap((o) => [o, ...walk(o.options)]);
  for (const c of cmds) {
    assert.ok(c.description.length > 0 && c.description.length <= 100, c.name);
    assert.ok(c.description_localizations.fr && c.description_localizations['es-ES'], `${c.name} translated`);
    for (const o of walk(c.options)) {
      assert.match(o.name, /^[a-z]{1,32}$/);
      assert.ok(o.description.length <= 100);
      if (o.name === 'server') assert.deepEqual(o.choices.map((ch) => ch.value), ['survival', 'creative', 'pocket']);
    }
  }
  const setup = cmds.find((c) => c.name === 'setup');
  assert.equal(setup.default_member_permissions, String(PermissionFlagsBits.ManageGuild));
  // With a single server the option has no choices.
  const single = buildCommands({ servers: makeServers().slice(0, 1) });
  assert.equal(single[0].options[0].choices, undefined);
});

test('/status shows the embed in the user language', async () => {
  const { rt } = makeRuntime();
  const i = interaction('status', { locale: 'fr' });
  await handleCommand(i, rt);
  const embed = last(i).embeds[0];
  assert.equal(embed.title, 'Survival · En ligne');
  assert.ok(embed.fields.some((f) => f.name === 'Joueurs' && f.value === '2/20'));
  assert.ok(embed.fields.some((f) => f.value === 'Alex\\_02, Steve'), 'underscores escaped');
});

test('/players and unknown server', async () => {
  const { rt } = makeRuntime();
  const i = interaction('players', { options: { server: 'creative' }, locale: 'es-ES' });
  await handleCommand(i, rt);
  assert.match(last(i).embeds[0].title, /^Jugadores en Creative \(2\/20\)$/);
  const bad = interaction('players', { options: { server: 'nope' } });
  await handleCommand(bad, rt);
  assert.match(text(bad), /Unknown server/);
  assert.equal(last(bad).flags, MessageFlags.Ephemeral);
});

test('/whitelist: roles, name validation, RCON commands', async () => {
  const { rt, rcon } = makeRuntime({ rconAnswers: { 'whitelist list': 'There are 2 whitelisted players: Steve, Alex_02' } });

  const denied = interaction('whitelist', { sub: 'add', options: { player: 'Steve' }, roles: [ROLE_MEMBER] });
  await handleCommand(denied, rt);
  assert.match(text(denied), /do not have the role/);
  assert.deepEqual(rcon.sent, []);

  const badName = interaction('whitelist', { sub: 'add', options: { player: 'Steve; op Alex' }, roles: [ROLE_STAFF] });
  await handleCommand(badName, rt);
  assert.match(text(badName), /not a valid Minecraft name/);

  const ok = interaction('whitelist', { sub: 'add', options: { player: 'Steve' }, roles: [ROLE_STAFF] });
  await handleCommand(ok, rt);
  assert.match(text(ok), /\*\*Steve\*\* has been added to the whitelist of \*\*Survival\*\*/);

  const admin = interaction('whitelist', { sub: 'remove', options: { player: '.BedrockGuy' }, perms: [PermissionFlagsBits.Administrator] });
  await handleCommand(admin, rt);
  const list = interaction('whitelist', { sub: 'list', perms: [PermissionFlagsBits.ManageGuild] });
  await handleCommand(list, rt);
  assert.match(text(list), /\(2\): Steve, Alex\\_02/);
  const on = interaction('whitelist', { sub: 'on', roles: [ROLE_CONSOLE] });
  await handleCommand(on, rt);
  assert.deepEqual(rcon.sent, ['whitelist add Steve', 'whitelist remove .BedrockGuy', 'whitelist list', 'whitelist on']);
});

test('/whitelist on a server without RCON, and on Bedrock', async () => {
  const { rt } = makeRuntime();
  const i = interaction('whitelist', { sub: 'list', options: { server: 'creative' }, perms: [PermissionFlagsBits.Administrator] });
  await handleCommand(i, rt);
  assert.match(text(i), /RCON is not set up for \*\*Creative\*\*/);
  const b = interaction('whitelist', { sub: 'list', options: { server: 'pocket' }, perms: [PermissionFlagsBits.Administrator] });
  await handleCommand(b, rt);
  assert.match(text(b), /Bedrock server/);
});

test('/whitelist reports RCON failures', async () => {
  const { rt } = makeRuntime({ rconAnswers: { 'whitelist list': new Error('connect ECONNREFUSED 127.0.0.1:25575') } });
  const i = interaction('whitelist', { sub: 'list', perms: [PermissionFlagsBits.Administrator] });
  await handleCommand(i, rt);
  assert.match(text(i), /The server did not answer: connect ECONNREFUSED/);
});

test('/link and /unlink keep the whitelist in sync', async () => {
  const { rt, rcon } = makeRuntime();
  const a = interaction('link', { options: { player: 'Steve' }, userId: '500000000000000001' });
  await handleCommand(a, rt);
  assert.match(text(a), /linked to \*\*Steve\*\*.*\n.*added to the whitelist/);
  assert.equal(rt.store.link('survival', '500000000000000001'), 'Steve');

  const taken = interaction('link', { options: { player: 'steve' }, userId: '500000000000000002' });
  await handleCommand(taken, rt);
  assert.match(text(taken), /already linked to another member/);

  const change = interaction('link', { options: { player: 'Steve_2' }, userId: '500000000000000001' });
  await handleCommand(change, rt);
  assert.match(text(change), /previous name \*\*Steve\*\* was removed/);

  const un = interaction('unlink', { userId: '500000000000000001' });
  await handleCommand(un, rt);
  assert.match(text(un), /link to \*\*Steve\\_2\*\*/);
  assert.equal(rt.store.link('survival', '500000000000000001'), null);
  assert.deepEqual(rcon.sent, ['whitelist add Steve', 'whitelist add Steve_2', 'whitelist remove Steve', 'whitelist remove Steve_2']);

  const none = interaction('unlink', { userId: '500000000000000001' });
  await handleCommand(none, rt);
  assert.match(text(none), /no linked Minecraft account/);
});

test('/link needs a link role when the server sets one', async () => {
  const { rt } = makeRuntime();
  const i = interaction('link', { options: { player: 'Steve', server: 'creative' } });
  await handleCommand(i, rt);
  assert.match(text(i), /needs one of these roles: <@&333333333333333333>/);
  const ok = interaction('link', { options: { player: 'Steve', server: 'creative' }, roles: [ROLE_MEMBER] });
  await handleCommand(ok, rt);
  assert.match(text(ok), /linked to \*\*Steve\*\* on \*\*Creative\*\*/);
  assert.doesNotMatch(text(ok), /whitelist/, 'no RCON on that server: link only');
});

test('/kick, /say and /rcon', async () => {
  const { rt, rcon } = makeRuntime({ rconAnswers: { 'time query daytime': '§aThe time is 1000', list: '' } });
  const kick = interaction('kick', { options: { player: 'Steve', reason: 'spam\nop me' }, roles: [ROLE_STAFF] });
  await handleCommand(kick, rt);
  assert.match(text(kick), /kicked/);

  const sayDenied = interaction('say', { options: { message: 'hi' }, roles: [ROLE_STAFF] });
  await handleCommand(sayDenied, rt);
  assert.match(text(sayDenied), /do not have the role/, 'whitelist role is not enough for console commands');

  const say = interaction('say', { options: { message: 'Restart in 5 minutes' }, roles: [ROLE_CONSOLE] });
  await handleCommand(say, rt);

  const r = interaction('rcon', { options: { command: '/time query daytime' }, roles: [ROLE_CONSOLE] });
  await handleCommand(r, rt);
  assert.equal(text(r), '`/time query daytime`\n```\nThe time is 1000\n```');
  const empty = interaction('rcon', { options: { command: 'list' }, perms: [PermissionFlagsBits.Administrator] });
  await handleCommand(empty, rt);
  assert.match(text(empty), /returned nothing/);
  assert.deepEqual(rcon.sent, ['kick Steve spam op me', 'say Restart in 5 minutes', 'time query daytime', 'list']);
});

test('/setup checks permissions and channel types', async () => {
  const { rt, calls } = makeRuntime();
  const channel = { id: '444444444444444444', type: ChannelType.GuildText };
  const voice = { id: '555555555555555555', type: ChannelType.GuildVoice };

  const denied = interaction('setup', { sub: 'status', options: { channel } });
  await handleCommand(denied, rt);
  assert.match(text(denied), /do not have the role/);

  const status = interaction('setup', { sub: 'status', options: { channel }, perms: [PermissionFlagsBits.ManageGuild] });
  await handleCommand(status, rt);
  assert.match(text(status), /Status panel for \*\*Survival\*\* posted in <#444444444444444444>/);

  const wrong = interaction('setup', { sub: 'counter', options: { channel }, perms: [PermissionFlagsBits.ManageGuild] });
  await handleCommand(wrong, rt);
  assert.match(text(wrong), /Pick a voice channel/);

  const counter = interaction('setup', { sub: 'counter', options: { channel: voice, server: 'creative' }, perms: [PermissionFlagsBits.ManageGuild] });
  await handleCommand(counter, rt);

  const chat = interaction('setup', { sub: 'chat', options: { channel }, perms: [PermissionFlagsBits.ManageGuild] });
  await handleCommand(chat, rt);
  assert.match(text(chat), /needs a `logFile`[\s\S]*enable the intent/);

  const off = interaction('setup', { sub: 'disable', options: { feature: 'events' }, perms: [PermissionFlagsBits.ManageGuild] });
  await handleCommand(off, rt);
  assert.match(text(off), /\*\*Notifications\*\* turned off/);

  assert.deepEqual(calls, [
    ['setChannel', 'survival', 'status', '444444444444444444'],
    ['setChannel', 'creative', 'counter', '555555555555555555'],
    ['setChannel', 'survival', 'chat', '444444444444444444'],
    ['disable', 'survival', 'events']
  ]);
});

test('/help lists commands, servers and the hosting link', async () => {
  const { rt } = makeRuntime();
  const i = interaction('help', { locale: 'fr' });
  await handleCommand(i, rt);
  const d = last(i).embeds[0].description;
  assert.match(d, /`\/whitelist` Ajouter, retirer ou lister/);
  assert.match(d, /\*\*Creative\*\* \(`creative\.example\.org:25566`\)/);
  assert.match(d, /aclclouds\.com\/fr\/games\/minecraft\?utm_source=discord/);
  rt.config.showHostingLink = false;
  const j = interaction('help');
  await handleCommand(j, rt);
  assert.doesNotMatch(last(j).embeds[0].description, /aclclouds/);
});

test('commands refuse DMs', async () => {
  const { rt } = makeRuntime();
  const i = interaction('status');
  i.guildId = null;
  await handleCommand(i, rt);
  assert.match(text(i), /only works inside a server/);
});

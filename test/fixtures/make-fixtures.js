'use strict';

/**
 * Rebuilds the binary fixtures in this folder: `node test/fixtures/make-fixtures.js`.
 * Their structure follows real answers captured from public Java and Bedrock
 * networks and from vanilla servers (nested text components, § colour codes,
 * fake "sample" lines, Forge modinfo, Bedrock MOTD with codes); names were
 * replaced by neutral examples.
 */

const fs = require('node:fs');
const path = require('node:path');
const { encodeVarInt, encodeString } = require('../../src/protocol/varint');
const { MAGIC } = require('../../src/protocol/bedrock');
const { PLAYER_MARKER } = require('../../src/protocol/query');
const { encodePacket } = require('../../src/protocol/rcon');

const dir = __dirname;
const write = (name, buf) => fs.writeFileSync(path.join(dir, name), buf);
// 1x1 transparent PNG, enough to test the favicon field
const FAVICON = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function statusFrame(json) {
  const body = Buffer.concat([encodeVarInt(0x00), encodeString(JSON.stringify(json))]);
  return Buffer.concat([encodeVarInt(body.length), body]);
}
function pongFrame(value) {
  const n = Buffer.alloc(8); n.writeBigInt64BE(value);
  const body = Buffer.concat([encodeVarInt(0x01), n]);
  return Buffer.concat([encodeVarInt(body.length), body]);
}

// Big network: legacy § string MOTD, empty sample.
write('java-status-network.bin', statusFrame({
  version: { name: 'Requires MC 1.8 / 1.21', protocol: 767 },
  players: { max: 200000, online: 26288, sample: [] },
  description: '§f                 §aExample Network §c[1.8/1.21]\n§f              §6§lSKYBLOCK §e§lNEW EVENT',
  favicon: FAVICON
}));

// Network with nested components, fake sample lines (ads) and Forge modinfo.
write('java-status-components.bin', statusFrame({
  version: { name: 'ExampleCraft', protocol: 767 },
  players: {
    max: 5000, online: 1271,
    sample: [
      { name: '§4§k||§9§lExampleCraft§4§k||', id: '00000000-0000-0000-0000-000000000000' },
      { name: '§6Discord §f> discord.gg/example', id: '00000000-0000-0000-0000-000000000000' }
    ]
  },
  description: { text: '', extra: [{ text: '', extra: [{ text: '   ', extra: [{ color: 'white', text: '⏴' }, { text: ' ' }, { color: '#3AA9FF', text: '', extra: [{ bold: true, text: 'Example Games' }, { text: ' [EU]' }] }, { text: ' ' }, { color: 'white', text: '⏵' }] }] }, { text: '\n' }, { text: ' ', extra: [{ text: '  ' }, { bold: true, color: 'gold', text: 'BEDWARS' }, { text: ' + ' }, { bold: true, color: 'green', text: 'SKYBLOCK' }] }] },
  favicon: FAVICON,
  modinfo: { type: 'FML', modList: [] }
}));

// Vanilla 1.21 server with two players, followed by the pong frame.
write('java-status-vanilla.bin', Buffer.concat([statusFrame({
  version: { name: '1.21.4', protocol: 769 },
  enforcesSecureChat: true,
  description: { text: 'A Minecraft Server' },
  players: { max: 20, online: 2, sample: [{ name: 'Steve', id: '8667ba71-b85a-4004-af54-457a9734eed7' }, { name: 'Alex_02', id: 'ec561538-f3fd-461d-aff5-086b22154bce' }] }
}), pongFrame(1700000000000n)]));

function pong(serverId) {
  const text = Buffer.from(serverId, 'utf8');
  const buf = Buffer.alloc(35 + text.length);
  buf.writeUInt8(0x1c, 0);
  buf.writeBigInt64BE(1700000000000n, 1);
  buf.writeBigInt64BE(1208858288862531053n, 9);
  MAGIC.copy(buf, 17);
  buf.writeUInt16BE(text.length, 33);
  text.copy(buf, 35);
  return buf;
}
// Bedrock Dedicated Server defaults.
write('bedrock-pong-bds.bin', pong('MCPE;Dedicated Server;766;1.21.50;2;10;13253860892328930865;Bedrock level;Survival;1;19132;19133;'));
// Network: colour codes, short field list.
write('bedrock-pong-network.bin', pong('MCPE;§f§f§fBEDWARS & NEW GAME!;2225;1.26.60;10316;55000;727511081652785690;C;Survival;1'));

// Query (GS4): handshake answer with token 9513307, then a full stat answer.
write('query-handshake.bin', Buffer.concat([Buffer.from([0x09, 0x00, 0x00, 0x00, 0x01]), Buffer.from('9513307\0', 'ascii')]));
const kv = ['hostname', 'A Minecraft Server', 'gametype', 'SMP', 'game_id', 'MINECRAFT', 'version', '1.21.4', 'plugins', 'Paper on 1.21.4: LuckPerms 5.4.141; EssentialsX 2.20.1', 'map', 'world', 'numplayers', '3', 'maxplayers', '20', 'hostport', '25565', 'hostip', '127.0.0.1'];
write('query-fullstat.bin', Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x00, 0x01]),
  Buffer.from('splitnum\0\x80\0', 'latin1'),
  Buffer.from(kv.join('\0') + '\0\0', 'utf8'),
  PLAYER_MARKER,
  Buffer.from('Steve\0Alex_02\0.BedrockGuy\0\0', 'utf8')
]));

// RCON: auth OK (id 1), auth failed (id -1), and a long answer split in two packets + the marker answer.
write('rcon-auth-ok.bin', Buffer.concat([encodePacket(1, 0, ''), encodePacket(1, 2, '')]));
write('rcon-auth-fail.bin', encodePacket(-1, 2, ''));
const long = 'There are 3 of a max of 20 players online: Steve, Alex_02, .BedrockGuy';
write('rcon-split-answer.bin', Buffer.concat([encodePacket(7, 0, long.slice(0, 40)), encodePacket(7, 0, long.slice(40)), encodePacket(8, 0, 'Unknown request 0')]));

console.log('fixtures written to', dir);

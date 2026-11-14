'use strict';

/**
 * VarInt helpers for the Minecraft Java protocol.
 * A VarInt stores a 32-bit integer in 1 to 5 bytes, 7 bits per byte,
 * least significant group first; the high bit means "another byte follows".
 */

/** @param {number} value */
function encodeVarInt(value) {
  const bytes = [];
  let v = value >>> 0; // negative numbers use their two's complement form
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v !== 0) byte |= 0x80;
    bytes.push(byte);
  } while (v !== 0);
  return Buffer.from(bytes);
}

/**
 * Reads a VarInt at `offset`.
 * @param {Buffer} buf
 * @param {number} [offset]
 * @returns {{ value: number, size: number } | null} null when the buffer ends too early
 */
function decodeVarInt(buf, offset = 0) {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (offset + i >= buf.length) return null;
    const byte = buf[offset + i];
    value |= (byte & 0x7f) << (7 * i);
    if ((byte & 0x80) === 0) return { value, size: i + 1 };
  }
  throw new Error('VarInt is too long');
}

/** Minecraft string: VarInt byte length, then UTF-8 bytes. */
function encodeString(text) {
  const data = Buffer.from(String(text), 'utf8');
  return Buffer.concat([encodeVarInt(data.length), data]);
}

module.exports = { encodeVarInt, decodeVarInt, encodeString };

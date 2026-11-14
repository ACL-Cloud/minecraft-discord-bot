'use strict';

/**
 * Turns a Minecraft text component (string, object or array, as found in the
 * server list "description") into plain text, and strips legacy § colour codes.
 */

const LEGACY_CODES = /§[0-9a-fk-orx]/gi;

/** @param {string} text */
function stripCodes(text) {
  return String(text).replace(LEGACY_CODES, '');
}

/** @param {unknown} component */
function componentToText(component) {
  if (component == null) return '';
  if (typeof component === 'string') return component;
  if (typeof component === 'number' || typeof component === 'boolean') return String(component);
  if (Array.isArray(component)) return component.map(componentToText).join('');
  if (typeof component === 'object') {
    const c = /** @type {Record<string, unknown>} */ (component);
    let out = '';
    if (typeof c.text === 'string' || typeof c.text === 'number') out += String(c.text);
    else if (typeof c.translate === 'string') out += c.translate;
    if (Array.isArray(c.extra)) out += c.extra.map(componentToText).join('');
    return out;
  }
  return '';
}

/** Plain, trimmed MOTD: components flattened, colour codes removed, spaces tidied per line. */
function cleanMotd(component) {
  return stripCodes(componentToText(component))
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

module.exports = { stripCodes, componentToText, cleanMotd };

'use strict';

/** Tiny translation helper: en, fr, es. Missing keys fall back to English, then to the key itself. */

const locales = {
  en: require('./locales/en.json'),
  fr: require('./locales/fr.json'),
  es: require('./locales/es.json')
};

const LANGUAGES = Object.keys(locales);

/** @param {string} lang @param {string} key @param {Record<string, unknown>} [vars] */
function t(lang, key, vars = {}) {
  const text = locales[lang]?.[key] ?? locales.en[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (m, name) => (vars[name] === undefined ? m : String(vars[name])));
}

/** Discord locale ("fr", "es-ES", "es-419", "en-US"...) -> one of our languages, or null. */
function fromDiscordLocale(locale) {
  if (!locale) return null;
  const base = String(locale).slice(0, 2).toLowerCase();
  return LANGUAGES.includes(base) ? base : null;
}

/** Description translations for slash command builders. */
function localizations(key) {
  return { fr: t('fr', key), 'es-ES': t('es', key), 'es-419': t('es', key) };
}

module.exports = { t, LANGUAGES, fromDiscordLocale, localizations, locales };

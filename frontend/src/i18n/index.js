import common from './common.js';
import menu from './menu.js';
import account from './account.js';
import trackerRecipe from './trackerRecipe.js';

export const LANGUAGE_KEY = 'terpdining_language';
export const LANGUAGES = [
  { code: 'en', locale: 'en-US', label: 'English', short: 'EN' },
  { code: 'es', locale: 'es', label: 'Español', short: 'ES' },
  { code: 'zh-CN', locale: 'zh-CN', label: '简体中文', short: '中文' },
];

export const catalogs = Object.fromEntries(['es', 'zh-CN'].map((language) => [
  language, Object.assign({}, ...[common, menu, account, trackerRecipe].map((catalog) => catalog[language])),
]));

export function normalizeLanguage(language) {
  return LANGUAGES.some(({ code }) => code === language) ? language : 'en';
}

export function getSavedLanguage() {
  try {
    return normalizeLanguage(localStorage.getItem(LANGUAGE_KEY));
  } catch {
    return 'en';
  }
}

export function saveLanguage(language) {
  try {
    localStorage.setItem(LANGUAGE_KEY, normalizeLanguage(language));
  } catch {
    // The current session still works when device storage is unavailable.
  }
}

export function localeFor(language) {
  return LANGUAGES.find(({ code }) => code === normalizeLanguage(language)).locale;
}

// English source strings are the fallback, including content supplied by UMD.
// Interpolation is text-only; React safely escapes the returned string.
export function translate(language, source, values = {}) {
  if (typeof source !== 'string') return source;
  const catalog = catalogs[normalizeLanguage(language)];
  const translated = catalog && Object.hasOwn(catalog, source) ? catalog[source] : source;
  return translated.replace(/\{(\w+)\}/g, (match, key) => (
    Object.hasOwn(values, key) ? String(values[key]) : match
  ));
}

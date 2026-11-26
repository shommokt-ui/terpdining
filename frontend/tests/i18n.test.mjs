import { afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  catalogs, getSavedLanguage, LANGUAGE_KEY, localeFor, normalizeLanguage, saveLanguage, translate,
} from '../src/i18n/index.js';
import common from '../src/i18n/common.js';
import menu from '../src/i18n/menu.js';
import account from '../src/i18n/account.js';
import trackerRecipe from '../src/i18n/trackerRecipe.js';

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
afterEach(() => {
  if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage);
  else delete globalThis.localStorage;
});
function storage(value) {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value });
}

test('language defaults safely to English and validates stored choices', () => {
  storage({ getItem: () => null });
  assert.equal(getSavedLanguage(), 'en');
  storage({ getItem: () => 'unexpected' });
  assert.equal(getSavedLanguage(), 'en');
  assert.equal(normalizeLanguage('zh-CN'), 'zh-CN');
  assert.equal(localeFor('es'), 'es');
  assert.equal(localeFor('en'), 'en-US');
});

test('language persists independently of account and restores after a new visit', () => {
  const saved = new Map([['token', 'account-token']]);
  storage({ getItem: (key) => saved.get(key), setItem: (key, value) => saved.set(key, value) });
  for (const language of ['es', 'zh-CN', 'en']) {
    saveLanguage(language);
    assert.equal(saved.get(LANGUAGE_KEY), language);
    assert.equal(getSavedLanguage(), language);
    assert.equal(saved.get('token'), 'account-token');
  }
});

test('unavailable device storage does not block language support', () => {
  storage({ getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } });
  assert.equal(getSavedLanguage(), 'en');
  assert.doesNotThrow(() => saveLanguage('es'));
});

test('English fallback and interpolation preserve UMD names and literal user content', () => {
  assert.equal(translate('en', 'Menu'), 'Menu');
  assert.equal(translate('es', 'Menu'), 'Menú');
  assert.equal(translate('zh-CN', 'Menu'), '菜单');
  assert.equal(translate('es', 'Scrambled Eggs'), 'Scrambled Eggs');
  assert.equal(translate('es', 'constructor'), 'constructor');
  assert.equal(translate('es', '{name} is now available at {halls}.', { name: 'Scrambled Eggs', halls: '251 North' }), 'Scrambled Eggs ya está disponible en 251 North.');
  assert.equal(translate('en', 'Hello {name}', { name: '{other} <script>' }), 'Hello {other} <script>');
});

test('all translation catalogs cover both languages and preserve interpolation fields', () => {
  const placeholders = (text) => [...new Set(text.match(/\{\w+\}/g) || [])].sort();
  for (const catalog of [common, menu, account, trackerRecipe]) {
    assert.deepEqual(Object.keys(catalog.es).sort(), Object.keys(catalog['zh-CN']).sort());
    for (const language of ['es', 'zh-CN']) {
      for (const [source, translation] of Object.entries(catalog[language])) {
        assert.ok(translation.trim(), `${language}: ${source}`);
        assert.deepEqual(placeholders(translation), placeholders(source), `${language}: ${source}`);
      }
    }
  }
  assert.ok(Object.keys(catalogs.es).length > 300);
});

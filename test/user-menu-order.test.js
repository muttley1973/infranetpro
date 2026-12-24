'use strict';
// L'ordine del menu utente e' una scelta di chi lo usa: prima cio' che riguarda l'account e l'installazione, per ultimo «Chi chiamare».
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const HTML = fs.readFileSync(path.join(__dirname, '..', 'netmapper.html'), 'utf8');

test('menu utente: Il mio account · Impostazioni · Utenti e accessi · Backup degli apparati · Chi chiamare', () => {
  const start = HTML.indexOf('id="user-dropdown"');
  assert.ok(start > 0, 'il menu utente c\'e\'');
  const end = HTML.indexOf('user-menu-lang', start);
  const acts = [...HTML.slice(start, end).matchAll(/class="user-menu-item[^"]*" data-act="([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(acts, ['account-open', 'settings-open', 'user-manager-open', 'backup-sheet-open', 'support-sheet-open']);
});

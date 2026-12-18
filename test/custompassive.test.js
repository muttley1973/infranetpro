'use strict';
// ============================================================
// Elemento passivo generico (rack): esiste, e sta in tutti i posti dove un tipo deve stare
// ============================================================
// Roberto (26/11): per i rack PASSIVI mancava un generico (c'erano patch panel, cassetto ottico, pannello vuoto, passacavo, ripiano ...).
// `src/` e' nel bundle del browser: la prova legge i sorgenti e guarda che il tipo sia nella libreria, nei nomi, nei colori e
// fuori dall'indirizzamento IP, in italiano E in inglese.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('custompassive: tipo passivo da rack, senza porte e senza marca', () => {
  const types = read('lib', 'type-catalog.js');   // i dati del catalogo
  const m = types.match(/custompassive:\s*\{([^}]*)\}/);
  assert.ok(m, 'il tipo non e\' in TYPES');
  assert.match(m[1], /isRack:true/);
  assert.match(m[1], /isPassive:true/);
  assert.match(m[1], /ports:0/);
  assert.match(m[1], /brand:''/);
  assert.match(read('src', 'app-types.js'), /custompassive: 'pas'/, 'prefisso degli id');
});

test('custompassive: nella libreria, nel nome del drop, nei colori e fuori dall\'IP', () => {
  assert.match(read('netmapper.html'), /data-type="custompassive"/);
  assert.match(read('src', 'app-pointer.js'), /n\.name='PAS-'\+String\(max\+1\)/);
  assert.match(read('styles', '10-modern.css'), /\.equip-item\[data-type="custompassive"\] i/);
  assert.match(read('server', 'ai', 'context.js'), /'custompassive'/);
  assert.match(read('src', 'app-popup.js'), /custompassive:\{ ab:'PAS'/);
});

test('custompassive: i nomi esistono in italiano e in inglese', () => {
  const i18n = read('lib', 'i18n.js');
  for (const key of ['dev.custompassive', 'type.custompassive']) {
    const n = (i18n.match(new RegExp("'" + key.replace('.', '\\.') + "':", 'g')) || []).length;
    assert.equal(n, 2, `${key}: ${n} traduzioni, ne servono 2 (it, en)`);
  }
});

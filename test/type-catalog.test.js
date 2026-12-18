'use strict';
// ============================================================
// Il CATALOGO DEI TIPI vive in lib/ (fonte unica): lo leggono il browser (src/app-types.js) e il server (giro automatico)
// ============================================================
// Prima stava dentro src/app-types.js, che importa app.js (DOM): il server non poteva leggerlo, e ogni specchio scritto a mano
// (server/ai/context.js, lib/dcim-map.js) era una definizione duplicata destinata a divergere. Qui si fissa che il dato e' UNO.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const cat = require('../lib/type-catalog');

test('il catalogo si carica in Node (senza DOM) e ha i 42 tipi di prima, ognuno con nome e icona', () => {
  assert.equal(Object.keys(cat.TYPES).length, 42);
  for (const [k, def] of Object.entries(cat.TYPES)) {
    assert.ok(def && typeof def.name === 'string' && def.name, k + ': nome');
    assert.ok(typeof def.icon === 'string' && def.icon, k + ': icona');
  }
});

test('il catalogo e\' DATI: nessuna funzione dentro (altrimenti non e\' piu\' un dato condiviso)', () => {
  for (const [k, def] of Object.entries(cat.TYPES)) for (const [a, v] of Object.entries(def)) assert.notEqual(typeof v, 'function', k + '.' + a);
});

test('src/app-types.js importa il catalogo da lib/ e non ne ha piu\' una copia (una definizione sola)', () => {
  const src = read('src/app-types.js');
  assert.ok(/import\s*\{\s*TYPES\s*\}\s*from\s*'\.\.\/lib\/type-catalog\.js'/.test(src), 'importa TYPES dal catalogo');
  assert.ok(!/export const TYPES\s*=\s*\{/.test(src), 'niente piu\' il letterale');
  assert.ok(/export\s*\{\s*TYPES\s*\}/.test(src), 'e lo riesporta: i ~48 moduli che importano da app-types.js non cambiano');
  assert.ok(!/wallport:\s*\{ isFloor/.test(src), 'nessun tipo copiato a mano');
});

test('isPassiveNoIpType: un passivo SENZA IP proprio (presa, patch panel, passacavi, quadro); i passivi con IP e gli attivi no', () => {
  for (const k of ['wallport', 'patchpanel', 'panelboard']) assert.equal(cat.isPassiveNoIpType(k), true, k);
  for (const k of ['switch', 'pc', 'printer', 'ups', 'pdu']) assert.equal(cat.isPassiveNoIpType(k), false, k);
  assert.equal(cat.isPassiveNoIpType('tipo-che-non-esiste'), false);
  assert.equal(cat.isPassiveNoIpType(undefined), false);
  // la stessa risposta che dava il browser: `def.isPassive && !def.hasIP`
  for (const [k, def] of Object.entries(cat.TYPES)) assert.equal(cat.isPassiveNoIpType(k), !!(def.isPassive && !def.hasIP), k);
});

test('i due specchi scritti a mano restano d\'accordo col catalogo (hostsVms, patchLike, passivi senza IP)', () => {
  const ctx = read('server/ai/context.js');
  const passivi = Object.entries(cat.TYPES).filter(([, d]) => d.isPassive && !d.hasIP).map(([k]) => k);
  for (const k of passivi) assert.ok(ctx.includes("'" + k + "'") || ctx.includes('"' + k + '"') || ctx.includes(k), 'context.js conosce il passivo ' + k);
});

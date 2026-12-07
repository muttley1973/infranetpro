'use strict';
// ============================================================
// COPPIA DI RACK — davanti e dietro, legati da UN campo (`rearOf` sul rack dietro). lib/rack-pair.js
// ============================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/rack-pair.js');

const rk = (id, extra) => Object.assign({ id, name: id, sizeU: 42 }, extra || {});

test('coppia: il legame sta sul rack dietro, e il lato opposto si ricava', () => {
  const racks = [rk('a'), rk('a-retro', { rearOf: 'a' }), rk('b')];
  assert.deepEqual(R.pairOf(racks, 'a'), { front: 'a', rear: 'a-retro', side: 'front' });
  assert.deepEqual(R.pairOf(racks, 'a-retro'), { front: 'a', rear: 'a-retro', side: 'rear' });
  assert.equal(R.pairOf(racks, 'b'), null, 'un rack da solo non ha coppia');
  assert.equal(R.pairOf(racks, 'inesistente'), null);
  assert.equal(R.frontOf(racks, 'a-retro'), 'a', 'il rack che rappresenta l\'armadio e\' il davanti');
  assert.equal(R.frontOf(racks, 'a'), 'a');
  assert.equal(R.frontOf(racks, 'b'), 'b');
  assert.equal(R.otherSide(racks, 'a'), 'a-retro');
  assert.equal(R.otherSide(racks, 'a-retro'), 'a');
  assert.equal(R.otherSide(racks, 'b'), null);
  assert.deepEqual(R.listed(racks).map((r) => r.id), ['a', 'b'], 'il selettore elenca la coppia UNA volta');
  assert.deepEqual(R.pairOf(null, 'a'), null);
  assert.deepEqual(R.listed(null), []);
});

test('un legame che non regge non conta, e nessun rack sparisce dall\'elenco', () => {
  // il davanti non c'e' piu'
  let racks = [rk('x', { rearOf: 'sparito' }), rk('y')];
  assert.equal(R.pairOf(racks, 'x'), null);
  assert.deepEqual(R.listed(racks).map((r) => r.id), ['x', 'y'], 'un dietro orfano si vede come un rack qualunque');
  // un rack dietro di se' stesso
  racks = [rk('s', { rearOf: 's' })];
  assert.equal(R.pairOf(racks, 's'), null);
  assert.deepEqual(R.listed(racks).map((r) => r.id), ['s']);
  // catena: il davanti e' a sua volta un dietro
  racks = [rk('a'), rk('b', { rearOf: 'a' }), rk('c', { rearOf: 'b' })];
  assert.equal(R.pairOf(racks, 'c'), null, 'una catena non e\' una coppia');
  assert.deepEqual(R.pairOf(racks, 'b'), { front: 'a', rear: 'b', side: 'rear' }, 'ma la coppia a-b regge');
  assert.deepEqual(R.listed(racks).map((r) => r.id), ['a', 'c']);
  // due dietro per lo stesso davanti: vale il primo, l'altro resta un rack da solo
  racks = [rk('a'), rk('r1', { rearOf: 'a' }), rk('r2', { rearOf: 'a' })];
  assert.deepEqual(R.pairOf(racks, 'a'), { front: 'a', rear: 'r1', side: 'front' });
  assert.equal(R.pairOf(racks, 'r2'), null);
  assert.deepEqual(R.listed(racks).map((r) => r.id), ['a', 'r2']);
});

test('dichiarare un retro: solo fra due rack diversi, e senza catene', () => {
  const racks = [rk('a'), rk('b'), rk('c', { rearOf: 'a' }), rk('d')];
  assert.deepEqual(R.canSetRearOf(racks, 'b', 'd'), { ok: true, reason: '' });
  assert.equal(R.canSetRearOf(racks, 'b', 'b').reason, 'self');
  assert.equal(R.canSetRearOf(racks, 'b', 'zz').reason, 'missing');
  assert.equal(R.canSetRearOf(racks, 'zz', 'b').reason, 'missing');
  assert.equal(R.canSetRearOf(racks, 'b', 'c').reason, 'frontIsRear', 'un rack dietro non puo\' avere un retro');
  assert.equal(R.canSetRearOf(racks, 'a', 'd').reason, 'rearIsFront', 'un rack che ha gia\' un suo retro non puo\' diventare un retro');
  assert.equal(R.canSetRearOf(racks, 'b', 'a').reason, 'frontHasRear', 'un davanti ha un solo dietro');
  assert.deepEqual(R.canSetRearOf(racks, 'c', 'a'), { ok: true, reason: '' }, 'rifare lo stesso legame va bene');
});

test('progetti importati prima: i rack «nb-rack-N» e «nb-rack-N-rear» sono gia\' una coppia, e si dichiara una volta sola', () => {
  const racks = [rk('nb-rack-1'), rk('nb-rack-1-rear'), rk('nb-rack-2'), rk('nb-rack-3-rear'), rk('nb-rack-4'), rk('nb-rack-4-rear', { rearOf: 'nb-rack-4' })];
  assert.deepEqual(R.legacyImportedPairs(racks), [{ rearId: 'nb-rack-1-rear', frontId: 'nb-rack-1' }], 'un retro senza il suo davanti non si lega; uno gia\' legato non si ripete');
  assert.equal(R.applyLegacyImportedPairs(racks), 1);
  assert.equal(racks[1].rearOf, 'nb-rack-1');
  assert.equal(R.applyLegacyImportedPairs(racks), 0, 'idempotente');
  assert.deepEqual(R.pairOf(racks, 'nb-rack-1-rear'), { front: 'nb-rack-1', rear: 'nb-rack-1-rear', side: 'rear' });
  assert.deepEqual(R.legacyImportedPairs([rk('manuale'), rk('manuale-rear')]), [], 'gli id di un progetto fatto a mano non si indovinano');
  assert.deepEqual(R.legacyImportedPairs(null), []);
});

test('etichette: sul tasto la parte che distingue (F/R, o A/B), nel selettore la parte in comune', () => {
  const L = (a, b) => R.pairLabels([rk('x', { name: a }), rk('y', { name: b, rearOf: 'x' })], 'x');
  const forma = (l) => l && [l.base, l.front.tag, l.rear.tag];
  assert.deepEqual(forma(L('Rack 1/F', 'Rack 1/R')), ['Rack 1', 'F', 'R'], 'i nomi dell\'etichetta fisica');
  assert.deepEqual(forma(L('Rack 1/A', 'Rack 1/B')), ['Rack 1', 'A', 'B'], 'o come li chiami tu');
  assert.deepEqual(forma(L('Rack 1', 'Rack 1 · retro')), ['Rack 1', 'F', 'R'], 'un retro aggiunto a mano: ancora F e R');
  assert.deepEqual(forma(L('Rack 1', 'Rack 1/R')), ['Rack 1', 'F', 'R']);
  assert.deepEqual(forma(L('Rack 3/F', 'Rack 3/B')), ['Rack 3', 'F', 'B']);
  assert.deepEqual(forma(L('Rack 3/A', 'Rack 3/retro')), ['Rack 3', 'A', 'R'], 'le parole note valgono R');
  assert.deepEqual(forma(L('MDF', 'Altro')), ['MDF', 'F', 'R'], 'nomi senza una parte in comune: F e R, e il nome del davanti');
  assert.deepEqual(forma(L('Rack 10', 'Rack 11')), ['Rack 10', 'F', 'R'], '«Rack 1» non e\' in comune: finisce a meta\' di un numero');
  assert.deepEqual(forma(L('Rack 1/Fronte', 'Rack 1/Retro')), ['Rack 1', 'F', 'R']);
  assert.deepEqual(forma(L('Rack 1/molto-lungo-davvero', 'Rack 1/R')), ['Rack 1', 'F', 'R'], 'un\'etichetta lunga non entra sul tasto');
  assert.deepEqual(forma(L('Rack 1/X', 'Rack 1/x')), ['Rack 1', 'F', 'R'], 'due etichette uguali non si distinguono: F e R');
  const l = L('Rack 1/F', 'Rack 1/R');
  assert.deepEqual([l.front.id, l.front.name, l.rear.id, l.rear.name], ['x', 'Rack 1/F', 'y', 'Rack 1/R'], 'con gli id e i nomi interi, per il suggerimento');
  assert.equal(R.pairLabels([rk('solo')], 'solo'), null, 'un rack da solo non ha etichette di coppia');
  const dal_dietro = R.pairLabels([rk('x', { name: 'Rack 1/F' }), rk('y', { name: 'Rack 1/R', rearOf: 'x' })], 'y');
  assert.equal(dal_dietro.base, 'Rack 1', 'lo stesso risultato da entrambi gli strati');
});

'use strict';
// Le VLAN di un trunk si leggono a intervalli: la riga di Verifica stampava «1,2,3,…,4094», e non si leggeva.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { vlanRanges, parseVlanList } = require('../lib/vlan-trunk.js');

test('intervalli per i numeri di fila, singoli gli altri', () => {
  assert.equal(vlanRanges([1, 10, 11, 12, 20, 100, 101]), '1,10-12,20,100-101');
  assert.equal(vlanRanges('30,10,20'), '10,20,30');
  assert.equal(vlanRanges(Array.from({ length: 4094 }, (_, i) => i + 1)), '1-4094');
  assert.equal(vlanRanges([]), '');
});

test('la forma scritta si rilegge: vale dentro un campo modificabile', () => {
  const v = [1, 2, 3, 7, 99, 100];
  assert.deepEqual(parseVlanList(vlanRanges(v)), v);
});

test('la riga di Verifica e la scheda della porta la usano', () => {
  const leggi = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(leggi('src/app-drift.js'), /f === 'trunkVlans' \? vlanRanges\(v\)/);
  assert.match(leggi('src/app-properties-port.js'), /vlanRanges\(pi\.trunkVlans\)/);
});

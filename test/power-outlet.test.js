'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { OUTLET_TYPES, outletType, powerOutletSvg, outletRange } = require('../lib/power-outlet.js');

test('outletType: what a person wrote wins over the import; nothing is guessed', () => {
  assert.equal(outletType({ type: 'iec-60320-c13' }), 'iec-60320-c13');
  assert.equal(outletType({ type: 'iec-60320-c13', typeOvr: 'ita-f' }), 'ita-f');
  assert.equal(outletType({ type: { value: 'nema-5-15r' } }), 'nema-5-15r');
  assert.equal(outletType({ name: 'P1' }), '');
  assert.equal(outletType(null), '');
});

test('powerOutletSvg: every listed type has a drawing, anything else has none', () => {
  for (const t of OUTLET_TYPES) assert.match(powerOutletSvg(t), /^<svg [^>]*viewBox/);
  assert.equal(powerOutletSvg(''), '');
  assert.equal(powerOutletSvg('toString'), '');
});

test('outletRange: 1-based, either order, clamped to the outlets that exist', () => {
  assert.deepEqual(outletRange('2', '4', 8), [1, 2, 3]);
  assert.deepEqual(outletRange(4, 2, 8), [1, 2, 3]);
  assert.deepEqual(outletRange(7, 99, 8), [6, 7]);
  assert.deepEqual(outletRange('', '', 8), []);
  // un estremo vuoto e' la presa dell'altro, non un intervallo che parte da 1 (applicava il tipo a 5 prese invece di una)
  assert.deepEqual(outletRange(5, '', 8), [4]);
  assert.deepEqual(outletRange('', 3, 8), [2]);
});

const { resizeGroup } = require('../lib/power-groups.js');

test('resizeGroup: takes free outlets after its last one, releases its last ones, never another group', () => {
  const node = { powerGroups: [{ id: 'g1' }, { id: 'g2' }] };
  const outlets = [{ groupOvr: 'g1' }, {}, { groupOvr: 'g2' }, { groupOvr: 'gone' }, {}];
  assert.deepEqual(resizeGroup(node, outlets, 'g1', 3), { take: [1, 3], release: [] });
  assert.deepEqual(resizeGroup(node, outlets, 'g2', 9), { take: [3, 4, 1], release: [] });
  assert.deepEqual(resizeGroup(node, outlets, 'g1', 0), { take: [], release: [0] });
  assert.deepEqual(resizeGroup(node, outlets, 'none', 2), { take: [], release: [] });
});

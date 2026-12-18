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

// Una tessera rilasciata DENTRO una casella prende quel posto; fra le caselle si aggiunge. Le tre regole pure.
test('setOutletType: il tipo va sulla presa, che resta la stessa; niente da fare se non cambia o non esiste', () => {
  const po = require('../lib/power-outlet.js');
  const a = { name: 'P1' }, b = { name: 'P2', typeOvr: 'eaton-c39' };
  const list = [a, b];
  const out = po.setOutletType(list, 0, 'eaton-c39');
  assert.equal(out.length, 2);
  assert.equal(out[0], a, 'lo stesso oggetto');
  assert.equal(a.typeOvr, 'eaton-c39');
  assert.equal(po.setOutletType(list, 1, 'eaton-c39'), null, 'gia\' di quel tipo');
  assert.equal(po.setOutletType(list, 5, 'eaton-c39'), null);
  assert.equal(po.setOutletType(list, 0, 'tipo-inventato'), null);
});

test('swapOutlets: due prese si scambiano, i nomi automatici seguono il posto, quelli scritti restano', () => {
  const po = require('../lib/power-outlet.js');
  const out = po.swapOutlets([{ name: 'P1' }, { name: 'Server A' }, { name: 'P3' }], 0, 2);
  assert.deepEqual(out.map((o) => o.name), ['P1', 'Server A', 'P3']);
  const out2 = po.swapOutlets([{ name: 'P1', x: 1 }, { name: 'Server A' }], 0, 1);
  assert.deepEqual(out2.map((o) => [o.name, o.x || 0]), [['Server A', 0], ['P2', 1]]);
  assert.equal(po.swapOutlets([{ name: 'P1' }], 0, 0), null);
  assert.equal(po.swapOutlets([{ name: 'P1' }], 0, 3), null);
});

test('outletIndexAt: la casella sotto il puntatore, -1 nello spazio fra le caselle', () => {
  const po = require('../lib/power-outlet.js');
  const rects = [{ left: 0, right: 20, top: 0, bottom: 20 }, { left: 30, right: 50, top: 0, bottom: 20 }];
  assert.equal(po.outletIndexAt(rects, 10, 10), 0);
  assert.equal(po.outletIndexAt(rects, 40, 10), 1);
  assert.equal(po.outletIndexAt(rects, 25, 10), -1, 'lo spazio fra le due');
  assert.equal(po.outletIndexAt(rects, 10, 40), -1);
  assert.equal(po.outletIndexAt([], 1, 1), -1);
});

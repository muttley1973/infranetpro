'use strict';
// Le prese di una PDU si trascinano: le regole sulla lista (lib/power-outlet.js). Si sposta l'OGGETTO — cavo, tipo e gruppo
// restano suoi — e cambiano nome solo le prese col nome automatico.
const test = require('node:test');
const assert = require('node:assert');
const O = require('../lib/power-outlet.js');

const lista = () => [{ name: 'P1' }, { name: 'P2', connectionOvr: { deviceId: 'sw' } }, { name: 'Group 1 - Output 3', group: 'g1' }, { name: 'P4' }];
const nomi = (l) => l.map((o) => o.name);

test('spostare: la presa si porta dietro il cavo; i nomi automatici seguono il posto, quelli scritti restano', () => {
  const l = lista(), cablata = l[1];
  const out = O.moveOutlet(l, 1, 4);
  assert.strictEqual(out[3], cablata, 'è lo stesso oggetto');
  assert.deepStrictEqual(out[3].connectionOvr, { deviceId: 'sw' });
  assert.deepStrictEqual(nomi(out), ['P1', 'Group 1 - Output 3', 'P3', 'P4']);
  assert.deepStrictEqual(nomi(O.moveOutlet(lista(), 2, 0)), ['Group 1 - Output 3', 'P2', 'P3', 'P4']);
});

test('rilasciare una presa dov’è già (prima o dopo se stessa) non fa niente', () => {
  assert.strictEqual(O.moveOutlet(lista(), 1, 1), null);
  assert.strictEqual(O.moveOutlet(lista(), 1, 2), null);
  assert.strictEqual(O.moveOutlet(lista(), 9, 0), null);
});

test('aggiungere: il tipo scelto è dichiarato, un tipo che non si conosce no', () => {
  const out = O.insertOutlet(lista(), 1, 'eaton-c39');
  assert.strictEqual(out.length, 5);
  assert.deepStrictEqual(out[1], { name: 'P2', typeOvr: 'eaton-c39' });
  assert.deepStrictEqual(nomi(out), ['P1', 'P2', 'P3', 'Group 1 - Output 3', 'P5']);
  assert.deepStrictEqual(O.insertOutlet([], 0, 'boh'), [{ name: 'P1' }]);
});

test('togliere rinumera le prese automatiche', () => {
  assert.deepStrictEqual(nomi(O.removeOutlet(lista(), 0)), ['P1', 'Group 1 - Output 3', 'P3']);
  assert.strictEqual(O.removeOutlet(lista(), 7), null);
});

test('la lista è lunga quanto le prese: quelle documentate restano, le altre nascono', () => {
  const doc = [{ name: 'Sala', connectionOvr: { deviceId: 'x' } }];
  const l = O.fullOutletList(doc, 3);
  assert.strictEqual(l[0], doc[0]);
  assert.deepStrictEqual(nomi(l), ['Sala', 'P2', 'P3']);
});

test('dove cade: prima o dopo la casella più vicina, scegliendo prima la riga', () => {
  const rect = (col, riga) => ({ left: col * 20, top: riga * 20, width: 14, height: 14 });
  const griglia = [rect(0, 0), rect(1, 0), rect(0, 1), rect(1, 1)];
  assert.strictEqual(O.insertionIndex(griglia, 2, 7), 0);
  assert.strictEqual(O.insertionIndex(griglia, 30, 7), 2);
  assert.strictEqual(O.insertionIndex(griglia, 2, 27), 2);
  assert.strictEqual(O.insertionIndex(griglia, 33, 27), 4);
  assert.strictEqual(O.insertionIndex([], 1, 1), 0);
});

test('le sei prese nuove hanno un disegno, un nome nelle due lingue e una tessera in libreria', () => {
  const nuove = ['eaton-c39', 'hdot-cx', 'nema-l5-20r', 'nema-l5-30r', 'nema-l6-20r', 'nema-l6-30r'];
  const i18n = require('fs').readFileSync(require('path').join(__dirname, '..', 'lib', 'i18n.js'), 'utf8');
  const gruppo = require('../lib/rear-library.js').REAR_LIBRARY_GROUPS.find((g) => g.kind === 'outlet');
  assert.deepStrictEqual(gruppo.types, O.OUTLET_TYPES);
  for (const t of nuove) {
    assert.ok(O.OUTLET_TYPES.includes(t), t);
    assert.ok(O.powerOutletSvg(t).includes('<svg'), t + ' disegno');
    assert.strictEqual(i18n.split(`'pdu.outlet.${t}':`).length - 1, 2, t + ' nelle due lingue');
  }
  assert.strictEqual(new Set(O.OUTLET_TYPES.map(O.powerOutletSvg)).size, O.OUTLET_TYPES.length, 'ogni tipo si distingue dagli altri');
});

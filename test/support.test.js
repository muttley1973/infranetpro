'use strict';
// «Chi chiamare»: i fornitori del progetto, il telefono che si compone, e la pagina da appendere.
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeSuppliers, supplierOf, dialHref, daysUntil, supportSheet, supportApplies } = require('../lib/support.js');

test('elenco: id sicuri e unici, nome obbligatorio, telefono pulito, tetti di lunghezza', () => {
  const out = normalizeSuppliers([
    { id: 's1', name: ' Rete Sicura Srl ', phone: '02 0000 0000<script>', hours: 'Lun–Ven 9–18' },
    { id: 's1', name: 'doppio' }, { id: 'a b', name: 'id con spazio' }, { id: 's2', name: '' }, null, 'x', { name: 'senza id' },
    { id: 's3', name: 'x'.repeat(200), phone: '+39 333 000 0000' },
  ]);
  assert.deepEqual(out.map((s) => s.id), ['s1', 's3']);
  assert.equal(out[0].name, 'Rete Sicura Srl');
  assert.equal(out[0].phone, '02 0000 0000script', 'niente < > nel telefono');
  assert.equal(out[1].name.length, 60);
  assert.deepEqual(normalizeSuppliers(undefined), []);
  assert.deepEqual(normalizeSuppliers('no'), []);
});

test('telefono: il link si compone solo con delle cifre', () => {
  assert.equal(dialHref('02 0000 0000'), 'tel:0200000000');
  assert.equal(dialHref('+39 333 000 0000'), 'tel:+393330000000');
  assert.equal(dialHref('800-000-000'), 'tel:800000000');
  assert.equal(dialHref('vedi portale'), '');
  assert.equal(dialHref('12'), '');
  assert.equal(dialHref(''), '');
  assert.ok(!dialHref('javascript:alert(1)').startsWith('javascript'));
});

test('scadenze: i giorni da oggi, e una data che non e\' una data non dice niente', () => {
  const now = new Date(2026, 11, 21);
  assert.equal(daysUntil('2026-12-21', now), 0);
  assert.equal(daysUntil('2027-01-20', now), 30);
  assert.equal(daysUntil('2026-12-01', now), -20);
  assert.equal(daysUntil('', now), null);
  assert.equal(daysUntil('domani', now), null);
});

const state = {
  racks: [{ id: 'r', name: 'Armadio ufficio' }],
  suppliers: [{ id: 'rs', name: 'Rete Sicura Srl', phone: '02 0000 0000', hours: 'Lun–Ven' }, { id: 'cs', name: 'Copia & Stampa', phone: '045 000 000' }, { id: 'vuoto', name: 'Senza apparati' }],
  nodes: [
    { id: 'fw', type: 'firewall', name: 'Firewall', rackId: 'r', rackU: 9, supplierId: 'rs', contractRef: 'AS-1', warrantyUntil: '2027-03-31' },
    { id: 'nas', type: 'nas', name: 'NAS', rackId: 'r', rackU: 4, supplierId: 'rs', warrantyUntil: '2027-01-14' },
    { id: 'prn', type: 'printer', name: 'Stampante', supplierId: 'cs' },
    { id: 'old', type: 'switch', name: 'Vecchio switch', supplierId: 'rs', warrantyUntil: '2026-10-01' },
    { id: 'ups', type: 'ups', name: 'UPS' },
    { id: 'pc', type: 'pc', name: 'PC Contabilita' },
    { id: 'pp', type: 'patchpanel', name: 'Patch panel' },
    { id: 'orfano', type: 'pc', name: 'Orfano', supplierId: 'cancellato' },
  ],
};

test('pagina: i fornitori con i loro apparati in ordine di nome, le scadenze dette, chi non ha nessuno', () => {
  const sheet = supportSheet(state, [{ provider: 'Operatore Fibra', circuitId: 'FB-1', supportRef: '800 000 000' }, { provider: null, supportRef: null }], new Date(2026, 11, 21));
  assert.deepEqual(sheet.groups.map((g) => g.supplier.name), ['Rete Sicura Srl', 'Copia & Stampa']);
  const rs = sheet.groups[0].devices;
  assert.deepEqual(rs.map((d) => d.name), ['Firewall', 'NAS', 'Vecchio switch']);
  assert.equal(rs[0].where, 'Armadio ufficio · U9');
  assert.equal(rs[0].contractRef, 'AS-1');
  assert.deepEqual([rs[1].soon, rs[1].daysLeft], [true, 24], 'il NAS scade tra 24 giorni');
  assert.deepEqual([rs[0].soon, rs[0].expired], [false, false]);
  assert.equal(rs[2].expired, true);
  assert.deepEqual(sheet.unused.map((s) => s.id), ['vuoto'], 'un fornitore senza apparati si dice');
  assert.equal(sheet.lines.length, 1);
  assert.equal(sheet.lines[0].supportRef, '800 000 000');
  assert.deepEqual(sheet.uncovered.shown, ['Orfano', 'PC Contabilita', 'UPS'], 'un fornitore cancellato vale come nessuno; il patch panel non conta');
});

test('pagina: tanti senza fornitore → i primi e quanti altri', () => {
  const many = { suppliers: [], nodes: Array.from({ length: 30 }, (_, i) => ({ id: 'n' + i, type: 'pc', name: 'PC ' + String(i).padStart(2, '0') })) };
  const s = supportSheet(many, [], new Date());
  assert.equal(s.uncovered.shown.length, 12);
  assert.equal(s.uncovered.more, 18);
  assert.equal(s.uncovered.total, 30);
});

test('quali tipi hanno qualcuno da chiamare', () => {
  for (const t of ['firewall', 'switch', 'pc', 'ups', 'pdu', 'nas', 'printer', 'ap']) assert.equal(supportApplies(t), true, t);
  for (const t of ['storey', 'room', 'wallport', 'patchpanel', 'fiberdrawer', 'blankpanel', 'cablemanager', 'custompassive', 'shelf', 'panelboard']) assert.equal(supportApplies(t), false, t);
  assert.equal(supplierOf(state.suppliers, { supplierId: 'rs' }).name, 'Rete Sicura Srl');
  assert.equal(supplierOf(state.suppliers, { supplierId: 'nope' }), null);
  assert.equal(supplierOf(state.suppliers, {}), null);
});

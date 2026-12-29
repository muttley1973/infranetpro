'use strict';
// I QR: l'indirizzo scritto dall'amministratore, i codici (fuori dal documento) e le etichette.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-qr-'));
process.env.INFRANET_PROJECTS_DIR = dir;
process.env.INFRANET_SETTINGS_FILE = path.join(dir, 'settings.json');
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const { checkQrAddress } = require('../lib/qr-address');
const settings = require('../server/settings-store');
const store = require('../server/qr-store');
const { cableQrRows } = require('../server/qr-cables');
const draw = require('../server/qr-draw');

const LINKS = [{ id: 'a', src: 'sw1-1', dst: 'pp1-1' }, { id: 'b', src: 'pp1-1', dst: 'w1-1' }];
const project = (id, state) => fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({ id, name: 'P' + id, updated_at: '2026-12-29 10:00:00', state }));

test('indirizzo per i QR: che cosa si accetta e che cosa si avvisa', () => {
  assert.deepEqual(checkQrAddress(''), { ok: true, value: '', warnings: [] });
  assert.deepEqual(checkQrAddress(' http://infranet.casa.lan:8421/ '), { ok: true, value: 'http://infranet.casa.lan:8421', warnings: [] });
  assert.deepEqual(checkQrAddress('https://rete.example.com').warnings, []);
  assert.deepEqual(checkQrAddress('http://192.168.1.50:8421').warnings, ['ip']);
  assert.deepEqual(checkQrAddress('http://[fd00::5]:8421').warnings, ['ip']);
  assert.deepEqual(checkQrAddress('http://server.local:8421').warnings, ['local']);
  for (const a of ['http://localhost:8421', 'http://127.0.0.1:8421', 'http://[::1]:8421', 'http://0.0.0.0:8421']) assert.deepEqual(checkQrAddress(a).warnings, ['loopback'], a);
  for (const a of ['infranet.casa.lan:8421', 'ftp://x', 'javascript:alert(1)', 'http://u:p@host', 'http://host/percorso', 'http://host?x=1', 'http://host#x', 'http://ho st', 'http://']) assert.equal(checkQrAddress(a).ok, false, a);
});

test('indirizzo per i QR: si salva, si toglie, e il resto delle impostazioni resta', () => {
  assert.equal(settings.getQrAddress(), '');
  assert.equal(settings.setQrAddress('niente', 'admin').error, 'address');
  assert.equal(settings.setQrAddress({ address: 'x' }, 'admin').error, 'address');
  assert.equal(settings.setQrAddress('http://infranet.casa.lan:8421/', 'admin').address, 'http://infranet.casa.lan:8421');
  settings.setRules({}, 'admin');
  assert.equal(settings.getQrAddress(), 'http://infranet.casa.lan:8421', 'un altro salvataggio non lo perde');
  assert.equal(settings.setQrAddress('', 'admin').address, '');
  assert.equal(settings.getQrAddress(), '');
});

test('codici: stesso rack e stessi capi, stesso adesivo; capi nuovi, codice nuovo; il progetto eliminato non si riapre', () => {
  project(7, { racks: [{ id: 'r1', name: 'CED' }], links: LINKS });
  const rack = store.rackCode(7, 'r1');
  assert.match(rack, store.CODE);
  assert.equal(store.rackCode(7, 'r1'), rack);
  const [one, two] = store.cableCodes(7, [{ linkId: 'a', a: 'sw1-1', b: 'pp1-1' }, { linkId: 'b', a: 'pp1-1', b: 'w1-1' }]);
  assert.notEqual(one, two);
  assert.deepEqual(store.cableCodes(7, [{ linkId: 'nuovo', a: 'pp1-1', b: 'sw1-1' }]), [one], 'ridisegnato uguale: l\'adesivo vale ancora');
  assert.notEqual(store.cableCodes(7, [{ linkId: 'a', a: 'sw1-2', b: 'pp1-1' }])[0], one, 'spostato di porta: un altro codice');
  assert.deepEqual(store.resolve(rack), { projectId: 7, kind: 'rack', rackId: 'r1' });
  assert.deepEqual(store.resolve(one), { projectId: 7, kind: 'cable', linkId: 'a', a: 'sw1-1', b: 'pp1-1' });
  for (const bad of ['', 'ZZZZZZZZ', 'test', '__proto__', 'constructor', rack.toLowerCase()]) assert.equal(store.resolve(bad), null, bad);
  store.dropProject(7);
  assert.equal(store.resolve(rack), null);
  assert.equal(fs.existsSync(store.fileOf(7)), false);
  store.dropProject(7);   // due volte non è un errore
});

test('QR sui cavi: indirizzo dal server, capi dal progetto salvato; una modifica non salvata si dice', () => {
  project(8, { links: LINKS });
  const rows = [{ id: 'a', label: 'C1' }, { id: 'b', label: 'C2' }];
  const ends = [['a', 'sw1-1', 'pp1-1'], ['b', 'pp1-1', 'w1-1']];
  settings.setQrAddress('', 'admin');
  assert.equal(cableQrRows(rows, { projectId: 8, ends }).error, 'no-address');
  settings.setQrAddress('http://infranet.casa.lan:8421', 'admin');
  assert.equal(cableQrRows(rows, { projectId: 999, ends }).error, 'project');
  assert.equal(cableQrRows(rows, { projectId: 8, ends: [['a', 'sw1-2', 'pp1-1'], ends[1]] }).error, 'unsaved');
  assert.equal(cableQrRows([{ id: 'mai-salvato' }], { projectId: 8, ends }).error, 'unsaved');
  const out = cableQrRows(rows, { projectId: 8, ends });
  assert.equal(out.rows.length, 2);
  for (const r of out.rows) assert.match(r.qr, /^http:\/\/infranet\.casa\.lan:8421\/q\/[2-9A-Z]{8}$/);
  assert.equal(rows[0].qr, undefined, 'le righe di partenza non si toccano');
});

test('disegno del QR e fogli di etichette', () => {
  const svg = draw.svg('http://infranet.casa.lan:8421/q/test');
  assert.match(svg, /^<svg [^>]*viewBox="0 0 (\d+) \1"/);
  let PDFDocument;
  try { PDFDocument = require('pdfkit'); } catch (_) { return; }   // dipendenza facoltativa del PDF
  const { addLabelPages, addRackLabelPages } = require('../server/label-sheet');
  const pages = (fill) => { const d = new PDFDocument({ autoFirstPage: false }); let n = 0; d.on('pageAdded', () => { n += 1; }); fill(d); d.end(); return n; };
  const nine = Array.from({ length: 9 }, (_, i) => ({ name: 'Rack ' + i, url: 'http://h/q/test' }));
  assert.equal(pages((d) => addRackLabelPages(d, nine, { hint: 'x' })), 2, 'otto per foglio');
  // il QR nelle etichette cavo non aggiunge pagine, nemmeno sulle più piccole
  const rows = Array.from({ length: 8 }, (_, i) => ({ id: 'c' + i, label: 'C-' + i, from: 'SW3 Gi1/0/24', to: 'PP1 12', qr: 'http://infranet.casa.lan:8421/q/ABCDEFGH' }));
  assert.equal(pages((d) => addLabelPages(d, rows, { template: 'dymo-11353', fields: ['label', 'da', 'a'] })), 8);
  assert.equal(pages((d) => addLabelPages(d, rows, { template: 'avery-l7651', fields: ['label', 'da', 'a'] })), 1);
});

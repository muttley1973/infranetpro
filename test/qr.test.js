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
const { cableQrRows, powerQrRows } = require('../server/qr-cables');
const { cableList, powerEnds, samePowerEnds } = require('../lib/power-cable');
const { powerAnswer } = require('../lib/phone-view');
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

// Un PDU con tre prese e un server a due ingressi: l'ingresso A dal PDU-A, il B dal PDU-B.
const outlet = (id, name, nodeId, inlet) => Object.assign({ name }, id ? { id } : {},
  nodeId ? { connectionOvr: { deviceId: nodeId, deviceName: nodeId, portName: inlet } } : {});
const powerState = (a, b) => ({
  racks: [{ id: 'r1', name: 'CED' }],
  nodes: [
    { id: 'pa', type: 'pdu', name: 'PDU-A', rackId: 'r1', powerOutlets: a },
    { id: 'pb', type: 'pdu', name: 'PDU-B', rackId: 'r1', powerOutlets: b },
    { id: 's1', type: 'server', name: 'SRV-01', rackId: 'r1', powerInlets: [{ label: 'A' }, { label: 'B' }] },
    { id: 's2', type: 'server', name: 'SRV-02', rackId: 'r1', powerInlets: [{ label: 'A' }] },
  ],
});
const WIRED = () => powerState([outlet('', 'P1', 's1', 'A'), outlet('', 'P2'), outlet('', 'P3')], [outlet('', 'P1', 's1', 'B')]);
const endsOf = (state) => powerEnds(cableList(state).find((c) => c.holderId === 'pa' && c.live));

test('alimentazione: il codice vale per presa e ingresso; il nome della presa di un id che nasce dopo non lo cambia', () => {
  project(9, WIRED());
  const printed = endsOf(WIRED());
  const [code] = store.powerCodes(9, [printed]);
  const adopted = WIRED();
  adopted.nodes[0].powerOutlets[0].id = 'po_nuovo';
  adopted.nodes[2].powerInlets[0].id = 'pi_nuovo';
  assert.equal(samePowerEnds(printed, endsOf(adopted)), true, 'gli id nati dopo la stampa non cambiano il cavo');
  assert.deepEqual(store.powerCodes(9, [endsOf(adopted), printed]), [code, code]);
  const moved = powerState([outlet('', 'P1'), outlet('', 'P2', 's1', 'A')], []);
  assert.notEqual(store.powerCodes(9, [endsOf(moved)])[0], code, 'altra presa: altro codice');
  assert.deepEqual(store.resolve(code), { projectId: 9, kind: 'power', ends: printed });
  // le prese riordinate con il loro id restano quelle
  const byId = powerEnds(cableList(powerState([outlet('po1', 'P1', 's1', 'A')], []))[0]);
  const swapped = powerState([outlet('po2', 'P2'), outlet('po1', 'P1', 's1', 'A')], []);
  assert.equal(samePowerEnds(byId, endsOf(swapped)), true);
  store.dropProject(9);
});

test('alimentazione: che cosa dice il telefono, giusta o cambiata, senza mai dire che si può staccare', () => {
  const printed = endsOf(WIRED());
  const ok = powerAnswer(WIRED(), printed);
  assert.equal(ok.same, true);
  assert.equal(ok.cable.holderName + ' ' + ok.cable.outletNo + ' ' + ok.cable.deviceName, 'PDU-A 1 SRV-01');
  assert.deepEqual(ok.others.map((r) => r.holderName), ['PDU-B']);
  // la presa 1 ora alimenta SRV-02, l'ingresso A di SRV-01 arriva dal PDU-B
  const changed = powerAnswer(powerState([outlet('', 'P1', 's2', 'A')], [outlet('', 'P1', 's1', 'B'), outlet('', 'P2', 's1', 'A')]), printed);
  assert.equal(changed.same, false);
  assert.equal(changed.cable, null);
  assert.equal(changed.atOutlet.deviceName, 'SRV-02');
  assert.equal(changed.atInlet.holderName + ' ' + changed.atInlet.outletNo, 'PDU-B 2');
  assert.equal(changed.printed.deviceName, 'SRV-01');
  const gone = powerState([outlet('', 'P1')], []);
  gone.nodes = gone.nodes.filter((n) => n.id !== 's1');
  const nothing = powerAnswer(gone, printed);
  assert.equal(nothing.same, false);
  assert.equal(nothing.printed.deviceName, '');
  assert.equal(nothing.atOutlet, null);
  assert.deepEqual(nothing.others, []);
});

test('QR sui cavi di alimentazione: capi dal progetto salvato; uno staccato esce senza QR', () => {
  settings.setQrAddress('http://infranet.casa.lan:8421', 'admin');
  const state = WIRED();
  // un cavo registrato la cui presa non è più collegata: resta nell'elenco, senza QR
  state.powerCables = [{ id: 'cab_x', a: { nodeId: 'pa', label: 'P3' }, b: { nodeId: 's2', label: 'A' } }];
  project(10, state);
  const live = cableList(state).filter((c) => c.live);
  const rows = live.map((c) => ({ id: c.id })).concat({ id: 'cab_x' });
  const power = live.map((c) => [c.id, c.holderId, c.outletIndex + 1, c.nodeId, c.inletIndex + 1]).concat([['cab_x', 'pa', 3, 's2', 1]]);
  const out = powerQrRows(rows, { projectId: 10, power });
  assert.equal(out.rows.length, 3);
  assert.match(out.rows[0].qr, /\/q\/[2-9A-Z]{8}$/);
  assert.notEqual(out.rows[0].qr, out.rows[1].qr);
  assert.equal(out.rows[2].qr, undefined);
  assert.equal(powerQrRows(rows, { projectId: 10, power: [[power[0][0], 'pa', 2, 's1', 1], power[1], power[2]] }).error, 'unsaved');
  assert.equal(powerQrRows([{ id: 'mai-salvato' }], { projectId: 10, power }).error, 'unsaved');
  store.dropProject(10);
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
  // alimentazione: col QR ogni riga «nome · posto» va su due, e il posto resta intero
  const feed = [{ id: 'p', label: 'PDU-A-CED · presa 12', from: '-> SRV-APPLICAZIONI-01 · ingresso 1', qr: 'http://infranet.casa.lan:8421/q/ABCDEFGH' }];
  const texts = [];
  assert.equal(pages((d) => { const draw1 = d.text.bind(d); d.text = (s, ...a) => { texts.push(String(s)); return draw1(s, ...a); }; addLabelPages(d, feed, { template: 'avery-l7651', fields: ['label', 'da'] }); }), 1);
  assert.ok(texts.includes('presa 12') && texts.includes('ingresso 1'), JSON.stringify(texts));
});

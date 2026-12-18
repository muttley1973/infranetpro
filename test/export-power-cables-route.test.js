'use strict';
// ============================================================
// IL CAPITOLO «ALIMENTAZIONE — CAVI» ATTRAVERSO LA ROTTA (`POST /api/export-pdf`).
//
// Il registro dei cavi e il report hanno le loro prove (`power-cable.test.js`, `power-cable-report.test.js`). Qui si prova
// il tubo: ciò che il client manda in `reportData.powerState` arriva sulla pagina, con i soli dati scritti dalla persona
// (niente lunghezze inventate), e il capitolo si comporta come gli altri — spento non esce, acceso e vuoto lo dice.
// ============================================================
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');

const express = require('express');
let server, base, deps;
try { deps = require('../server/pdf-report.js')._loadPdfDeps(); }
catch { /* pdfkit non installato: si salta sotto */ }

before(async () => {
  const app = express();
  app.use(express.json({ limit: '30mb' }));
  app.use((req, _res, next) => { req.session = { user: { id: 1, username: 'test', role: 'admin' } }; next(); });
  app.use(require('../server/routes/export'));
  await new Promise(r => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { try { server.close(); } catch (_) { /* già chiuso */ } });

// Il testo che è finito DAVVERO sulle pagine (stesso metodo di export-wan-route.test.js: niente `pdftotext` in CI).
function pdfText(buf) {
  let raw = '', i = 0;
  for (;;) {
    const s = buf.indexOf('stream', i);
    if (s < 0) break;
    let p = s + 6;
    if (buf[p] === 13) p++;
    if (buf[p] === 10) p++;
    const e = buf.indexOf('endstream', p);
    if (e < 0) break;
    try { raw += zlib.inflateSync(buf.slice(p, e)).toString('latin1'); } catch (_) { /* non compresso */ }
    i = e + 9;
  }
  let out = '';
  for (const m of raw.matchAll(/(?:\[([^\]]*)\]\s*TJ|(<[0-9a-fA-F]+>)\s*Tj)/g)) {
    for (const h of String(m[1] || m[2]).matchAll(/<([0-9a-fA-F]+)>/g)) {
      for (let k = 0; k + 1 < h[1].length; k += 2) out += String.fromCharCode(parseInt(h[1].substr(k, 2), 16));
    }
  }
  return out;
}

const esporta = (reportOptions, extra) => fetch(`${base}/api/export-pdf`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify(Object.assign({ projectName: 'Prova', lang: 'it', reportOptions }, extra || {})),
});

const SOLO_CAVI = {
  includePowerCables: true,
  includePlanimetria: false, includeBackground: false, includeInventory: false,
  includeAsBuilt: false, includeRacks: false, includePorts: false, includeVlans: false,
  includeTopology: false, includeVms: false, includePdu: false, includeSpare: false,
  includeAssets: false, includeRecovery: false, includeOverview: false, includeCover: false,
  includeChangelog: false,
};

const powerState = () => ({
  racks: [{ id: 'r1', name: 'Rack-Sala' }],
  nodes: [
    { id: 'pdu1', type: 'pdu', name: 'PDU-A', rackId: 'r1', pduOutletCount: 4,
      powerOutlets: [{ id: 'po_1', connectionOvr: { deviceId: 'srv1', deviceName: 'SRV-01', portName: 'PSU 1' } }, {}, {}, {}] },
    { id: 'srv1', type: 'server', name: 'SRV-01', rackId: 'r1', powerInlets: [{ id: 'pi_1', label: 'PSU 1', type: 'iec-60320-c14' }] },
  ],
  powerCables: [{ id: 'cab_1', a: { nodeId: 'pdu1', outletId: 'po_1', label: 'P1' }, b: { nodeId: 'srv1', inletId: 'pi_1', label: 'PSU 1' },
    type: 'C13-C14', lengthM: 1.5, color: 'red' }],
});

test('⭐ il cavo arriva sulla pagina con i soli dati scritti dalla persona', { skip: !deps }, async () => {
  const r = await esporta(SOLO_CAVI, { reportData: { powerState: powerState() } });
  assert.equal(r.status, 200, 'una casella spuntata e la fetta dei cavi bastano');
  const txt = pdfText(Buffer.from(await r.arrayBuffer()));
  assert.ok(txt.includes('PDU-A') && txt.includes('SRV-01'), 'i due apparati, per nome');
  assert.ok(txt.includes('presa 1') && txt.includes('PSU 1'), 'la presa e l\'ingresso');
  assert.ok(txt.includes('C13-C14') && txt.includes('1.5') && txt.includes('Rosso'), 'tipo, lunghezza e colore dichiarati');
  assert.ok(/Alimentazione . Cavi/.test(txt), 'il titolo del capitolo');
});

test('un cavo senza dati dichiarati: «-» e mai una lunghezza inventata', { skip: !deps }, async () => {
  const ps = powerState(); ps.powerCables = [];
  const r = await esporta(SOLO_CAVI, { reportData: { powerState: ps } });
  assert.equal(r.status, 200);
  const txt = pdfText(Buffer.from(await r.arrayBuffer()));
  assert.ok(txt.includes('SRV-01'), 'il collegamento sta scritto sulla presa: il cavo c\'è anche senza registro');
  assert.ok(!/ 0 m dichiarati|0 m declared/.test(txt), 'nessun totale di metri inventato');
});

test('capitolo chiesto e progetto senza cavi: la pagina lo dice, non sparisce', { skip: !deps }, async () => {
  const r = await esporta(SOLO_CAVI, { reportData: { powerState: { nodes: [], racks: [] } } });
  assert.equal(r.status, 200);
  assert.ok(pdfText(Buffer.from(await r.arrayBuffer())).includes('Nessun cavo di alimentazione documentato'));
});

test('in inglese titolo e parole cambiano lingua', { skip: !deps }, async () => {
  const r = await esporta(SOLO_CAVI, { lang: 'en', reportData: { powerState: powerState() } });
  const txt = pdfText(Buffer.from(await r.arrayBuffer()));
  assert.ok(/Power . Cables/.test(txt) && txt.includes('outlet 1') && txt.includes('Red'));
});

test('spenta la casella il capitolo non esce, e un client vecchio non la chiede', { skip: !deps }, async () => {
  const spento = await esporta(Object.assign({}, SOLO_CAVI, { includePowerCables: false }), { reportData: { powerState: powerState() } });
  assert.equal(spento.status, 400, 'nessuna sezione: non si stampa un PDF vuoto');
  // un client che non conosce l'opzione non manda `includePowerCables`: il capitolo non compare
  const senza = Object.assign({}, SOLO_CAVI); delete senza.includePowerCables;
  const vecchio = await esporta(Object.assign({}, senza, { includeInventory: true }), { reportData: { powerState: powerState() } });
  assert.equal(vecchio.status, 200);
  assert.ok(!/Alimentazione . Cavi/.test(pdfText(Buffer.from(await vecchio.arrayBuffer()))));
});

test('un payload storto non fa cadere il generatore', { skip: !deps }, async () => {
  for (const ps of ['x', { nodes: 'x', racks: 5, powerCables: 'x' }, { nodes: [null, 3, { id: 'a' }], powerCables: [null, 'x'] }]) {
    const r = await esporta(SOLO_CAVI, { reportData: { powerState: ps } });
    assert.equal(r.status, 200, JSON.stringify(ps));
  }
});

test('etichette dei cavi: le due righe arrivano sul foglio, con tipo e lunghezza solo se scelti, e le copie', { skip: !deps }, async () => {
  const { buildPowerCableLabelRows } = require('../lib/cable-labels.js');
  const riga = { id: 'cab_1', holderName: 'PDU-A', outletLabel: 'P3', outletNo: 3, deviceName: 'SRV-01', inletLabel: '', inletNo: 1,
    cableType: 'C13-C14', lengthM: 1.5, color: 'red', note: '', rack: '' };
  const rows = buildPowerCableLabelRows([riga], { outlet: (n) => 'presa ' + n, inlet: (n) => 'ingresso ' + n }, { copies: 3 });
  const manda = (fields, template) => fetch(`${base}/api/export-labels-pdf`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rows, template, fields }),
  });
  for (const template of ['avery-l7651', 'avery-22806', 'dymo-99010', 'dymo-11353', 'generic-grid']) {
    const r = await manda(['label', 'da'], template);
    assert.equal(r.status, 200, template);
    const txt = pdfText(Buffer.from(await r.arrayBuffer()));
    assert.equal((txt.match(/PDU-A/g) || []).length, 3, template + ': tre copie');
    // 25×13 mm e' un francobollo: li' il testo si accorcia con i puntini (e' il suo modo di non uscire dall'etichetta)
    if (template !== 'dymo-11353') assert.ok(txt.includes('presa 3') && txt.includes('SRV-01') && txt.includes('ingresso 1'), template + ': le due righe');
  }
  const con = pdfText(Buffer.from(await (await manda(['label', 'da', 'tipo_cavo', 'lunghezza'], 'avery-l7651')).arrayBuffer()));
  assert.ok(con.includes('C13-C14') && con.includes('1.5m'), 'tipo e lunghezza quando scelti');
  const senza = pdfText(Buffer.from(await (await manda(['label', 'da'], 'avery-l7651')).arrayBuffer()));
  assert.ok(!senza.includes('C13-C14'), 'e solo allora');
});

'use strict';
// ============================================================
// Scopri: «solo ping» garantito dal SERVER, flag letti come flag, e un ambito del crawl che non sparisce in silenzio
// ============================================================
// 3.1 · il dialogo spegne SNMP e le due opzioni che ne vivono, ma il server accettava `detectSnmp:false` con `ignorePing:true` (lo sweep intero con DNS inverso e
//       sonde web), e leggeva `detectSnmp` / `detectWeb` / `detectDns` per truthiness: la stringa 'false' era vera.
// 3.2 · `scanCidr` che non e' un testo dava un ambito VUOTO (ogni vicino scartato in silenzio); una voce sbagliata in una lista spegneva TUTTO il filtro.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-discflags-'));
const dir = (n) => { const p = path.join(TMP, n); fs.mkdirSync(p, { recursive: true }); return p; };
process.env.INFRANET_PROJECTS_DIR = dir('projects');
process.env.INFRANET_SKINS_DIR = dir('skins');
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_API_TOKENS_FILE = path.join(TMP, 'api-tokens.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.SESSION_SECRET = 'test';

const express = require('express');
const { DRIVERS } = require('../server/drivers');
const { bodyFlag, scanScope } = require('../server/scan-plan');

let server, base;
const probed = [];
const real = {};
before(async () => {
  for (const k of ['probe', 'deviceIps']) real[k] = DRIVERS['snmp-v2c'][k];
  DRIVERS['snmp-v2c'].probe = async (cfg) => { probed.push({ fn: 'probe', ...cfg }); return { reachable: true, driverUsed: 'snmp-v2c' }; };
  DRIVERS['snmp-v2c'].deviceIps = async (cfg) => { probed.push({ fn: 'deviceIps', ...cfg }); return { ips: [] }; };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { id: 0, username: 'test', role: 'admin' } }; next(); });
  app.use(require('../server/routes/discovery'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  for (const k of Object.keys(real)) DRIVERS['snmp-v2c'][k] = real[k];
  if (server) server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});
const log = console.log, warn = console.warn;
before(() => { console.log = () => {}; console.warn = () => {}; });
after(() => { console.log = log; console.warn = warn; });
const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, type: r.headers.get('content-type') || '', text: await r.text() }; };
const discover = async (body) => JSON.parse((await post('/api/discover', Object.assign({ subnet: '127.0.0.0/30', detectWeb: false, detectDns: false, mdns: false, deepScan: false, safeMode: false }, body))).text);

// ── bodyFlag: un flag e' un flag, comunque arrivi ───────────────────────────────────────────────
test('bodyFlag: true/false veri e scritti, 1/0, on/off; assente o strano = il predefinito', () => {
  for (const v of [true, 'true', 'TRUE', ' true ', 1, '1', 'yes', 'on']) assert.equal(bodyFlag(v, false), true, String(v));
  for (const v of [false, 'false', 'FALSE', 0, '0', 'no', 'off']) assert.equal(bodyFlag(v, true), false, String(v));
  for (const v of [undefined, null, '', 'forse', {}, []]) { assert.equal(bodyFlag(v, true), true); assert.equal(bodyFlag(v, false), false); }
});

// ── 3.1 sul server ───────────────────────────────────────────────────────────────────────────────
test('detectSnmp scritto come stringa «false» spegne la sonda (prima: la stringa era vera e la sonda partiva)', async () => {
  probed.length = 0;
  const j = await discover({ detectSnmp: 'false' });
  assert.equal(j.ok, true);
  assert.equal(probed.length, 0, 'nessuna chiamata al driver: ' + JSON.stringify(probed));
  assert.equal(j.detectSnmp, false);
});

test('«solo ping» sul server: detectSnmp:false esclude ignorePing, qualunque cosa dica il corpo', async () => {
  probed.length = 0;
  for (const ignorePing of [true, 'true', 1]) {
    const j = await discover({ detectSnmp: false, ignorePing });
    assert.equal(j.ok, true);
    assert.equal(j.ignorePing, false, 'ignorePing=' + String(ignorePing) + ' non vale senza SNMP');
    assert.equal(j.detectSnmp, false);
  }
  assert.equal(probed.length, 0);
});

test('controprova: con SNMP acceso ignorePing vale (e il flag in stringa «true» come il booleano)', async () => {
  for (const ignorePing of [true, 'true']) {
    const j = await discover({ detectSnmp: true, ignorePing });
    assert.equal(j.ignorePing, true, String(ignorePing));
  }
  assert.equal((await discover({ ignorePing: 'false' })).ignorePing, false);
});

test('la topologia non parte con la scansione «solo ping»: SNMP e\' il suo mestiere, e lo si dice con un 400', async () => {
  for (const detectSnmp of [false, 'false']) {
    const r = await post('/api/discover/topology', { seeds: ['127.0.0.1'], detectSnmp });
    assert.equal(r.status, 400, String(detectSnmp));
    assert.match(r.text, /solo ping/i);
  }
});

// ── 3.2 scanScope ───────────────────────────────────────────────────────────────────────────────
test('scanScope: niente da dire = nessun filtro, non un filtro vuoto', () => {
  for (const v of [undefined, null, '', '   ', ' , ; ']) assert.deepEqual(scanScope(v), { set: null, invalid: [] }, JSON.stringify(v));
});

test('scanScope: un valore che non e\' un testo e\' un errore, non un ambito vuoto', () => {
  for (const v of [['10.0.0.0/24'], { a: 1 }, 5, true]) assert.match(scanScope(v).error, /testo/, JSON.stringify(v));
});

test('scanScope: una voce sbagliata in una lista NON spegne il filtro: le buone restano, la cattiva si dice', () => {
  const s = scanScope('10.0.0.0/30, 999.1.1.1, 10.0.1.0/30');
  assert.equal(s.error, undefined);
  assert.equal(s.set.size, 4, 'le due /30 buone (2 host utili ciascuna)');
  assert.ok(s.set.has('10.0.0.1') && s.set.has('10.0.1.2'));
  assert.deepEqual(s.invalid.map((x) => x.text), ['999.1.1.1']);
  assert.ok(s.invalid[0].error);
});

test('scanScope: tutte le voci sbagliate = errore (un filtro che non esiste non si finge)', () => {
  assert.match(scanScope('999.1.1.1, foo').error, /Nessun intervallo valido/);
});

test('/api/discover/topology: scanCidr non valido e\' un 400 PRIMA di aprire il flusso, e un elenco con una voce buona parte', async () => {
  for (const scanCidr of [['10.0.0.0/24'], { x: 1 }, 'foo, bar']) {
    const r = await post('/api/discover/topology', { seeds: ['127.0.0.1'], scanCidr });
    assert.equal(r.status, 400, JSON.stringify(scanCidr));
    assert.match(r.type, /json/);
  }
});

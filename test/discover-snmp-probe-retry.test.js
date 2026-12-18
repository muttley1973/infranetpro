'use strict';
// ============================================================
// POST /api/discover: un pacchetto SNMP perso non declassa un apparato vivo
// ============================================================
// Smoke del 18/12/2026: lo switch Zyxel GS1900 (SNMP `public` valido, sonda diretta 20/20) usciva da Scopri
// come «router · SNMP no» in 3 giri su 7. La sonda di Scopri ha un solo tentativo e un tetto di 2 s: sotto il
// carico dello sweep (32 sonde in parallelo) un solo UDP perso bastava. Se l'host c'e' (risponde, o l'ARP lo
// conosce) e non ha detto «servono le credenziali», si riprova UNA volta. Un host che non risponde nemmeno la
// seconda volta resta senza SNMP, e chi chiede le credenziali non viene sondato di nuovo.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-disc-retry-'));
const dir = (n) => { const p = path.join(TMP, n); fs.mkdirSync(p, { recursive: true }); return p; };
process.env.INFRANET_PROJECTS_DIR = dir('projects');
process.env.INFRANET_SKINS_DIR = dir('skins');
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_API_TOKENS_FILE = path.join(TMP, 'api-tokens.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.SESSION_SECRET = 'test';

const express = require('express');
const { DRIVERS } = require('../server/drivers');

let server, base, behaviour = () => ({ reachable: false });
const calls = [];
const real = {};
before(async () => {
  for (const k of ['probe', 'deviceIps']) real[k] = DRIVERS['snmp-v2c'][k];
  DRIVERS['snmp-v2c'].probe = async (cfg) => { calls.push(cfg.host); return behaviour(calls.filter(h => h === cfg.host).length); };
  DRIVERS['snmp-v2c'].deviceIps = async () => ({ ips: [] });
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

async function scan() {
  calls.length = 0;
  const r = await fetch(base + '/api/discover', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subnet: '127.0.0.0/30', detectWeb: false, detectDns: false, detectSnmp: true, mdns: false, deepScan: false, safeMode: false, community: 'public' }),
  });
  return (await r.json());
}
const row = (j) => (j.results || []).find(x => x.ip === '127.0.0.1');

test('il primo pacchetto perso, il secondo risponde: l\'apparato resta con SNMP', async () => {
  behaviour = (n) => (n === 1 ? { reachable: false } : { reachable: true, driverUsed: 'snmp-v2c', hostname: 'SW-ZYXEL' });
  const j = await scan();
  assert.ok(row(j), 'la risposta contiene l\'host');
  assert.equal(row(j).snmpReachable, true);
  assert.equal(calls.filter(h => h === '127.0.0.1').length, 2, 'una seconda sonda, non di piu\'');
});

test('non risponde nemmeno la seconda volta: resta senza SNMP (due tentativi, non un ciclo)', async () => {
  behaviour = () => ({ reachable: false });
  const j = await scan();
  assert.equal(!!(row(j) && row(j).snmpReachable), false);
  assert.equal(calls.filter(h => h === '127.0.0.1').length, 2);
});

test('«servono le credenziali» non si riprova: l\'apparato c\'e\' e ha gia\' risposto', async () => {
  behaviour = () => ({ reachable: true, needsCredentials: true, driverUsed: 'snmp-v3' });
  const j = await scan();
  assert.equal(calls.filter(h => h === '127.0.0.1').length, 1);
  assert.equal(row(j).needsCredentials, true);
});

test('risponde al primo colpo: una sola sonda (nessun costo in piu\' per chi funziona)', async () => {
  behaviour = () => ({ reachable: true, driverUsed: 'snmp-v2c' });
  await scan();
  assert.equal(calls.filter(h => h === '127.0.0.1').length, 1);
});

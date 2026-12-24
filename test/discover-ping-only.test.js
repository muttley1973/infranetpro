'use strict';
// ============================================================
// POST /api/discover con `detectSnmp:false` («Solo ping»): nessuna sonda SNMP parte
// ============================================================
// Il dialogo Scopri ha la casella «Solo ping, senza SNMP»: la fase SNMP e' la piu' rumorosa per un IDS. La route sa gia' saltarla
// (`detectSnmp`); la prova e' che con il flag spento il driver non viene chiamato MAI, e con il flag acceso si'.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-dischost-'));
const dir = (n) => { const p = path.join(TMP, n); fs.mkdirSync(p, { recursive: true }); return p; };
process.env.INFRANET_PROJECTS_DIR = dir('projects');
process.env.INFRANET_SKINS_DIR = dir('skins');
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_API_TOKENS_FILE = path.join(TMP, 'api-tokens.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.SESSION_SECRET = 'test';

const express = require('express');
const { DRIVERS } = require('../server/drivers');

let server, base;
const probed = [];
const real = {};
before(async () => {
  // Un driver finto al posto della sonda vera: registra a che host e' stata chiamata e non tocca la rete.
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

test('«Solo ping»: con detectSnmp:false nessuna sonda SNMP parte, e lo sweep risponde ok', async () => {
  probed.length = 0;
  const j = await (await fetch(base + '/api/discover', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subnet: '127.0.0.0/30', detectWeb: false, detectDns: false, detectSnmp: false, mdns: false, deepScan: false, safeMode: false }),
  })).json();
  assert.equal(j.ok, true, JSON.stringify(j).slice(0, 300));
  assert.equal(probed.length, 0, 'nessuna chiamata al driver: ' + JSON.stringify(probed));
});

test('con detectSnmp acceso (il solito) la sonda parte: la prova di sopra non e\' vuota', async () => {
  probed.length = 0;
  await (await fetch(base + '/api/discover', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ subnet: '127.0.0.0/30', detectWeb: false, detectDns: false, detectSnmp: true, mdns: false, deepScan: false, safeMode: false }),
  })).json();
  assert.ok(probed.length > 0);
});

// ── Il dialogo: la casella arriva fino alla richiesta ─────────────────────────────────────────────────
// `src/app-discovery.js` vive nel bundle del browser: qui si legge il sorgente e si controlla che la casella
// spenga davvero SNMP e le due opzioni che ne dipendono (sondare i muti all'ICMP, seguire i vicini).
test('il dialogo manda detectSnmp:false e spegne le opzioni che vivono di SNMP', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-discovery.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'netmapper.html'), 'utf8');
  assert.equal(/<option value="pingonly"/.test(html), false, '«Solo ping» non e\' piu\' una voce della tendina');
  assert.match(html, /<\/select>[\s\S]*?<span class="disc-bar"[^>]*>\|<\/span>\s*<label class="disc-pingonly"[^>]*>\s*<input id="disc-ping-only" type="checkbox" data-change="disc-speed">/, '«Solo ping» e\' una spunta accanto alla Velocita\', divisa da una barra');
  assert.match(src, /const pingOnly = !!document\.getElementById\('disc-ping-only'\)\?\.checked;/);
  assert.match(src, /const ignorePing = !pingOnly && /);
  assert.match(src, /const expandTopology = !pingOnly && /);
  assert.match(src, /detectSnmp: !pingOnly/);
});

test('«Solo ping» non accusa la community: l\'avviso «nessuno ha risposto a SNMP» tace quando SNMP non e\' stato chiesto', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-discovery.js'), 'utf8');
  assert.match(src, /function _discSnmpZeroHint\(rows\)\{\s*if\(_discLastPingOnly\) return '';/);
  assert.match(src, /_discLastPingOnly = pingOnly;/);
});

test('«Solo ping» e le opzioni SNMP si escludono: la casella spuntata per ultima vince, nessuna resta grigia', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-discovery.js'), 'utf8');
  const html = fs.readFileSync(path.join(__dirname, '..', 'netmapper.html'), 'utf8');
  assert.match(html, /id="disc-ignore-ping" type="checkbox" data-change="disc-snmp-opt"/);
  assert.match(html, /id="disc-expand-topology" type="checkbox" data-change="disc-snmp-opt"/);
  assert.match(src, /'disc-speed': \(\) => _discPingOnlyChanged\(\)/);
  assert.match(src, /'disc-snmp-opt':\s+\(el\) => _discSnmpOptChanged\(el\)/);
  // spuntare «Solo ping» toglie le due; spuntare una delle due toglie «Solo ping»
  assert.match(src, /function _discPingOnlyChanged\(\)\{[\s\S]*?el\.checked = false;/);
  assert.match(src, /function _discSnmpOptChanged\(el\)\{[\s\S]*?po\.checked = false/);
  // e non c'e' piu' lo stato «grigio»
  assert.equal(/disc-opt-off|_discSyncPingOnly/.test(src), false);
});

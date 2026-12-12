'use strict';
// ============================================================
// POST /api/discover: il corpo della richiesta non puo' cambiare CHI viene sondato
// ============================================================
// Le credenziali v3 arrivano nel corpo come campi sciolti e la route li raccoglie in `...v3`.
// Quel `...v3` stava DOPO `host: row.ip`: un campo `host` nel corpo sostituiva l'indirizzo di
// OGNI candidato dello sweep, e la sonda andava dove la richiesta diceva, non dove il piano
// aveva deciso. La route e' da amministratore, quindi non e' un buco aperto a chiunque, ma il
// piano di scansione (`scan-plan`) e i limiti sui bersagli non servono a niente se l'ultima
// parola sull'indirizzo e' del corpo. L'indirizzo lo decide il server; il corpo porta le credenziali.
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

test('un `host` nel corpo non sposta la sonda SNMP: l\'indirizzo e\' quello del candidato', async () => {
  const r = await fetch(base + '/api/discover', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subnet: '127.0.0.0/30', detectWeb: false, detectDns: false, detectSnmp: true, mdns: false, deepScan: false,
      safeMode: false, community: 'public',
      host: '10.99.99.99',          // il campo che NON deve contare
    }),
  });
  const j = await r.json();
  assert.equal(j.ok, true, JSON.stringify(j).slice(0, 300));
  assert.ok(probed.length > 0, 'la sonda finta e\' stata chiamata (altrimenti la prova non prova niente)');
  for (const c of probed) assert.match(c.host, /^127\.0\.0\.[12]$/, `${c.fn} e' andata a ${c.host}`);
});

test('le credenziali v3 nel corpo arrivano ancora alla sonda (il rimedio non le butta)', async () => {
  probed.length = 0;
  await (await fetch(base + '/api/discover', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      subnet: '127.0.0.0/30', detectWeb: false, detectDns: false, detectSnmp: true, mdns: false, deepScan: false,
      safeMode: false, v3user: 'ro-user', v3authPass: 'x'.repeat(12),
    }),
  })).json();
  const p = probed.find((c) => c.fn === 'probe');
  assert.ok(p, 'probe chiamata');
  assert.equal(p.v3user, 'ro-user');
});

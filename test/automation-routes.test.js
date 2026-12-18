'use strict';
// ============================================================
// Giro automatico sul server: le ROTTE di stato, config e coda (server/routes/automation.js)
// ============================================================
// Cosa fissano (piano 18/12/2026, §1 e §3e):
//   V1  il documento `<id>.json` NON si muove: ne' il contenuto ne' l'ETag, qualunque cosa facciano queste rotte;
//   V5  ogni rotta passa dal registro dei permessi: di default solo l'amministratore (il resto: 403);
//   V6  nessun segreto del progetto in nessuna risposta;
//   la coda si risolve da `new` una volta sola; chi l'ha risolta lo decide la SESSIONE, non il corpo della richiesta.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-autoroutes-'));
const PROJECTS = path.join(TMP, 'projects');
fs.mkdirSync(PROJECTS, { recursive: true });
process.env.INFRANET_PROJECTS_DIR = PROJECTS;
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.SESSION_SECRET = 'test';

const express = require('express');
const { saveProject, projectEtag, HISTORY_DIR } = require('../server/projects-store');
const { createFsHistoryStore } = require('../server/history-store-fs');
const A = require('../lib/automation-state');
const automation = require('../server/automation');
const finto = { configChanged: [], runs: [], running: false };
automation._setInstance({
  status: () => ({ running: finto.running, scheduled: true, nextAt: 1234, due: false, envEnabled: true }),
  onConfigChanged: (id) => finto.configChanged.push(id),
  runNow: async (id, o) => { finto.runs.push([id, o]); return { outcome: 'ok', reason: '', runId: 'r1', counts: { targets: 2 }, report: { segreto: 'non uscire' } }; },
});

const CANARY = 'CANARINO-NON-USCIRE';
let server, base;
const store = createFsHistoryStore({ baseDir: HISTORY_DIR });
const file = (id) => path.join(PROJECTS, id + '.json');

before(async () => {
  await saveProject(1, 'Sede', { nodes: [{ id: 'sw1', type: 'switch', ip: '10.0.0.5', integration: { driver: 'snmp-v2c', host: '10.0.0.5', community: CANARY } }], links: [], ports: {} }, '2026-12-18 09:00:00', '2026-12-18 09:00:00');
  const app = express();
  app.use(express.json());
  // la sessione la decide l'intestazione di prova: cosi' si provano i ruoli senza il login vero
  app.use((req, _res, next) => {
    const role = req.get('x-test-role');
    if (role) req.session = { user: { id: 7, username: 'mario', role, editProjects: role === 'technician' ? [1] : undefined } };
    next();
  });
  app.use(require('../server/routes/automation'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { if (server) server.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

const call = async (method, url, { role = 'admin', body } = {}) => {
  const r = await fetch(base + url, { method, headers: Object.assign({ 'Content-Type': 'application/json' }, role ? { 'x-test-role': role } : {}), body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch (_) { /* non json */ }
  return { status: r.status, json, text };
};

const proposal = (n) => ({ kind: 'ipChanged', key: 'ip:aa:bb:cc:dd:ee:0' + n + ':10.0.0.9', nodeId: 'sw1', label: 'SW-1', summary: '10.0.0.5 → 10.0.0.9',
  patch: { oldIp: '10.0.0.5', newIp: '10.0.0.9', mac: 'aa:bb:cc:dd:ee:0' + n }, precondition: { nodeId: 'sw1', ip: '10.0.0.5' }, basis: {}, preauthorized: false });

test('V5: solo l\'amministratore; tecnico e visualizzatore (e nessuna sessione) ricevono 403 su TUTTE le rotte', async () => {
  const tutte = [['GET', '/api/projects/1/automation'], ['PUT', '/api/projects/1/automation/config', { enabled: true }],
    ['GET', '/api/projects/1/automation/queue'], ['POST', '/api/projects/1/automation/queue/x/resolve', { status: 'approved' }],
    ['POST', '/api/projects/1/automation/run']];
  for (const role of ['technician', 'viewer', null]) {
    for (const [m, u, b] of tutte) {
      const r = await call(m, u, { role, body: b });
      assert.equal(r.status, 403, `${role} ${m} ${u}`);
      assert.equal(r.json.code, 'forbidden');
    }
  }
});

test('un progetto che non c\'e\' e\' 404, e un id che non e\' un numero pure', async () => {
  assert.equal((await call('GET', '/api/projects/99/automation')).status, 404);
  assert.equal((await call('GET', '/api/projects/abc/automation')).status, 404);
  assert.equal((await call('PUT', '/api/projects/99/automation/config', { body: { enabled: true } })).status, 404);
});

test('stato iniziale: spento, mai girato, coda vuota, e dice l\'ora e il fuso del SERVER', async () => {
  const r = await call('GET', '/api/projects/1/automation');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.config, A.defaultConfig());
  assert.equal(r.json.state.lastRun, null);
  assert.equal(r.json.state.running, null);
  assert.deepEqual(r.json.queue, { rev: 0, open: 0, total: 0 });
  assert.equal(typeof r.json.server.now, 'number');
  assert.ok(typeof r.json.server.tz === 'string' && r.json.server.tz.length > 0);
});

test('config: valida, si salva fuori dal documento, e l\'ETag del progetto NON si muove (V1)', async () => {
  const etag0 = projectEtag(1), bytes0 = fs.readFileSync(file('1'));
  const bad = await call('PUT', '/api/projects/1/automation/config', { body: { intervalMin: 7, windows: [{ days: [9], from: '01:00', to: '02:00' }] } });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.code, 'bad-config');
  assert.ok(bad.json.problems.length >= 2);
  assert.equal(store.readAutomation(1, 'config'), null, 'una richiesta rifiutata non scrive niente');
  const ok = await call('PUT', '/api/projects/1/automation/config', { body: { enabled: true, intervalMin: 720, windows: [{ days: [1, 2, 3, 4, 5], from: '01:00', to: '05:00' }] } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.config.intervalMin, 720);
  assert.deepEqual(store.readAutomation(1, 'config'), ok.json.config);
  const again = await call('GET', '/api/projects/1/automation');
  assert.deepEqual(again.json.config, ok.json.config);
  assert.equal(projectEtag(1), etag0, 'ETag invariato');
  assert.ok(fs.readFileSync(file('1')).equals(bytes0), 'il file del progetto e\' identico, byte per byte');
});

test('config: un campo che manca tiene il valore di prima (non si resetta a quello di fabbrica)', async () => {
  const r = await call('PUT', '/api/projects/1/automation/config', { body: { enabled: false } });
  assert.equal(r.status, 200);
  assert.equal(r.json.config.enabled, false);
  assert.equal(r.json.config.intervalMin, 720);
  assert.equal(r.json.config.windows.length, 1);
});

test('coda: si legge, si risolve UNA volta, e chi l\'ha risolta lo dice la sessione (non il corpo)', async () => {
  const etag0 = projectEtag(1);
  const q = A.mergeProposals(A.emptyQueue(), [proposal(1), proposal(2)], { now: Date.now(), runId: 'r1', complete: true }).queue;
  store.saveAutomation(1, 'queue', q);
  const list = await call('GET', '/api/projects/1/automation/queue');
  assert.equal(list.json.queue.items.length, 2);
  assert.deepEqual((await call('GET', '/api/projects/1/automation')).json.queue, { rev: q.rev, open: 2, total: 2 });
  const id = list.json.queue.items[0].id;

  const ok = await call('POST', `/api/projects/1/automation/queue/${id}/resolve`, { body: { status: 'approved', by: 'ladro', resolvedBy: 'ladro' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.item.status, 'approved');
  assert.equal(ok.json.item.resolvedBy, 'mario', 'l\'autore e\' l\'utente di sessione');
  assert.equal(store.readAutomation(1, 'queue').items.find(i => i.id === id).status, 'approved');
  assert.equal((await call('POST', `/api/projects/1/automation/queue/${id}/resolve`, { body: { status: 'rejected' } })).status, 409, 'gia\' risolta');
  assert.equal((await call('POST', '/api/projects/1/automation/queue/nope/resolve', { body: { status: 'approved' } })).status, 404);
  assert.equal((await call('POST', `/api/projects/1/automation/queue/${list.json.queue.items[1].id}/resolve`, { body: { status: 'new' } })).status, 400);
  assert.equal((await call('POST', '/api/projects/1/automation/queue/..%2F..%2Fx/resolve', { body: { status: 'approved' } })).status, 404, 'un id fuori formato non arriva nemmeno alla coda');
  assert.equal(projectEtag(1), etag0, 'approvare dalla coda NON scrive il documento: lo scrive il browser, con il suo Salva');
});

test('V6: nessuna risposta contiene la community del progetto', async () => {
  const urls = ['/api/projects/1/automation', '/api/projects/1/automation/queue'];
  for (const u of urls) assert.ok(!(await call('GET', u)).text.includes(CANARY), u);
  assert.ok(!(await call('PUT', '/api/projects/1/automation/config', { body: { enabled: true } })).text.includes(CANARY));
  for (const f of fs.readdirSync(path.join(HISTORY_DIR, '1'))) assert.ok(!fs.readFileSync(path.join(HISTORY_DIR, '1', f), 'utf8').includes(CANARY), f);
});

test('config: dopo il salvataggio il runner lo sa (accende/spegne lo scheduler senza riavviare il server)', async () => {
  finto.configChanged.length = 0;
  assert.equal((await call('PUT', '/api/projects/1/automation/config', { body: { enabled: true } })).status, 200);
  assert.deepEqual(finto.configChanged, [1]);
  assert.equal((await call('PUT', '/api/projects/1/automation/config', { body: { intervalMin: 7 } })).status, 400);
  assert.deepEqual(finto.configChanged, [1], 'una richiesta rifiutata non lo scomoda');
});

test('stato: dice quando girera\' (prossime scadenze nelle fasce) e se sta girando; le scadenze non ci sono se e\' spento', async () => {
  await call('PUT', '/api/projects/1/automation/config', { body: { enabled: true, intervalMin: 60, windows: [] } });
  const on = await call('GET', '/api/projects/1/automation');
  assert.equal(on.json.server.running, false);
  assert.equal(on.json.server.nextAt, 1234);
  assert.equal(on.json.server.nextRuns.length, 5);
  assert.ok(on.json.server.nextRuns.every((t, i, a) => i === 0 || t - a[i - 1] >= 3600e3), 'fra due giri previsti passa un intervallo');
  await call('PUT', '/api/projects/1/automation/config', { body: { enabled: false } });
  assert.deepEqual((await call('GET', '/api/projects/1/automation')).json.server.nextRuns, []);
});

test('«Esegui ora»: 202 subito (il giro dura minuti), oppure ?wait=1 per aspettare l\'esito; mai il report (e\' un oggetto interno)', async () => {
  finto.runs.length = 0;
  const subito = await call('POST', '/api/projects/1/automation/run');
  assert.equal(subito.status, 202);
  assert.equal(subito.json.accepted, true);
  const atteso = await call('POST', '/api/projects/1/automation/run?wait=1');
  assert.equal(atteso.status, 200);
  assert.equal(atteso.json.result.outcome, 'ok');
  assert.equal(atteso.json.result.counts.targets, 2);
  assert.ok(!atteso.text.includes('non uscire'), 'il report interno non esce dalla rotta');
  assert.deepEqual(finto.runs.map(r => r[1].trigger), ['manual', 'manual']);
});

test('«Esegui ora» con un giro gia\' in corso su QUESTO progetto: 409, senza lanciarne un altro', async () => {
  finto.running = true; finto.runs.length = 0;
  const r = await call('POST', '/api/projects/1/automation/run');
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'already-running');
  assert.equal(finto.runs.length, 0);
  finto.running = false;
  assert.equal((await call('POST', '/api/projects/99/automation/run')).status, 404);
});

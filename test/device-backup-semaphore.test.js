'use strict';
// La fonte «Ansible (Semaphore)» contro un Semaphore FINTO su 127.0.0.1 (test/fixtures/fake-semaphore.js): nessuna rete vera.
//  ① «Prova»: progetti, modelli (solo Ansible), versione; il token va nell'intestazione e da nessun'altra parte;
//  ② gli errori sono CODICI (mai l'indirizzo, mai il token), e un reindirizzamento non porta il token altrove;
//  ③ gli stati: uno sconosciuto vale «in corso», mai «riuscito»; un esito senza ora non dice niente;
//  ④ la lettura attribuisce a ogni apparato il lavoro piu' recente del MODELLO giusto, e non inventa per i lavori senza `limit`;
//  ⑤ il lancio passa solo `limit` e rifiuta un nome non valido senza chiamare nessuno;
//  ⑥ «in corso» non cancella l'ultimo esito vero; chi guarda dopo un lancio si ferma quando l'esito e' definitivo.
const { test, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-sem-'));
process.env.INFRANET_BACKUP_RUNS_FILE = path.join(dir, 'runs.json');
process.env.INFRANET_PROJECTS_DIR = path.join(dir, 'projects');
process.env.INFRANET_SEMAPHORE_TIMEOUT_MS = '1500';
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR);
const S = require('../server/device-backup-semaphore');
const P = require('../server/device-backup-providers');
const sync = require('../server/device-backup-sync');
const store = require('../server/device-backup-store');
const B = require('../lib/device-backup');
const { startFakeSemaphore } = require('./fixtures/fake-semaphore');
after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* temp */ } });

const NOW = Date.parse('2026-12-22T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const SEGRETO = 'tok-molto-segreto-123';
beforeEach(() => { P._reset(); sync._reset(); try { fs.rmSync(store.FILE); fs.rmSync(store.FILE + '.bak'); } catch (_) { /* niente */ } });

test('«Prova»: versione, progetti, modelli Ansible; il token e\' solo nell\'intestazione', async () => {
  const f = await startFakeSemaphore({ token: SEGRETO });
  try {
    const r = await S.probe({ url: f.url, token: SEGRETO }, 1);
    assert.deepEqual(r, { ok: true, version: 'v2.18.29', projects: [{ id: 1, name: 'Rete' }, { id: 2, name: 'Altro' }], templates: [{ id: 4, name: 'Backup AOS-CX' }] }, 'Terraform non e\' un modello Ansible');
    assert.ok(f.requests.length >= 4);
    for (const q of f.requests.filter((x) => !x.url.endsWith('/ping'))) { assert.equal(q.auth, 'Bearer ' + SEGRETO); assert.ok(!q.url.includes(SEGRETO) && !q.body.includes(SEGRETO)); }
    assert.equal((await S.probe({ url: f.url, token: SEGRETO })).templates.length, 0, 'senza progetto, niente modelli');
    const noInfo = await startFakeSemaphore({ token: SEGRETO, version: null });
    try { assert.equal((await S.probe({ url: noInfo.url, token: SEGRETO })).version, '', 'la versione e\' facoltativa'); } finally { await noInfo.close(); }
  } finally { await f.close(); }
});

test('gli errori sono codici: token sbagliato, progetto che non c\'e\', porta chiusa, lento', async () => {
  const f = await startFakeSemaphore({ token: SEGRETO, delayMs: 0 });
  const code = async (cfg, pid) => { try { await S.probe(cfg, pid); return 'nessun errore'; } catch (e) { assert.ok(!String(e.message).includes(SEGRETO) && !String(e.message).includes('127.0.0.1'), 'il messaggio non porta il token ne\' l\'indirizzo'); return e.code; } };
  try {
    assert.equal(await code({ url: f.url, token: 'sbagliato' }), 'unauthorized');
    assert.equal(await code({ url: f.url, token: SEGRETO }, 99), 'not-found');
    assert.equal(await code({ url: 'ftp://x', token: SEGRETO }), 'bad-config');
    const srv = net.createServer(); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); const port = srv.address().port; await new Promise((r) => srv.close(r));
    assert.equal(await code({ url: 'http://127.0.0.1:' + port, token: SEGRETO }), 'refused');
    f.delayMs = 3000;
    assert.equal(await code({ url: f.url, token: SEGRETO }), 'timeout');
  } finally { await f.close(); }
});

test('un reindirizzamento non si segue: il token non va altrove', async () => {
  const altrove = await startFakeSemaphore({ token: SEGRETO });
  const f = await startFakeSemaphore({ token: SEGRETO, redirectTo: altrove.url + '/api/ping' });
  try {
    await assert.rejects(() => S.probe({ url: f.url, token: SEGRETO }), (e) => e.code === 'redirect');
    assert.equal(altrove.requests.length, 0, 'l\'altro server non ha ricevuto niente');
  } finally { await f.close(); await altrove.close(); }
});

test('gli stati: sconosciuto = in corso, mai riuscito', () => {
  assert.deepEqual(['success', 'SUCCESS'].map(S.mapStatus), ['success', 'success']);
  assert.deepEqual(['error', 'fail', 'failed'].map(S.mapStatus), ['failed', 'failed', 'failed']);
  assert.deepEqual(['waiting', 'starting', 'running', 'stopping', 'waiting_confirmation', 'qualcosa-di-nuovo', '', null, undefined].map(S.mapStatus), Array(9).fill('running'));
  assert.deepEqual(['stopped', 'canceled', 'rejected'].map(S.mapStatus), ['unknown', 'unknown', 'unknown'], 'fermato a mano: ne\' un fallimento ne\' un backup');
  assert.equal(S.taskTime({ end: '2026-12-22T09:00:00Z', start: '2026-12-22T08:00:00Z' }), Date.parse('2026-12-22T09:00:00Z'), 'vale la fine');
  assert.equal(S.taskTime({ start: '2026-12-22T08:00:00Z' }), Date.parse('2026-12-22T08:00:00Z'));
  assert.equal(S.taskTime({ created: 'non una data' }), null);
});

test('la lettura: il lavoro piu\' recente del modello giusto, per apparato', async () => {
  const f = await startFakeSemaphore({ token: SEGRETO, tasks: [
    { id: 10, template_id: 4, status: 'error', limit: 'sw-a', end: iso(NOW - 5 * 86400000) },
    { id: 11, template_id: 4, status: 'success', limit: 'SW-A', end: iso(NOW - 2 * 86400000) },     // piu' recente, maiuscole diverse
    { id: 12, template_id: 5, status: 'error', limit: 'sw-a', end: iso(NOW) },                          // altro modello: non conta
    { id: 13, template_id: 4, status: 'success', limit: 'sw-b, sw-c', end: iso(NOW - 86400000) },      // elenco
    { id: 14, template_id: 4, status: 'running', limit: 'sw-d', start: iso(NOW - 60000) },
    { id: 15, template_id: 4, status: 'success', limit: '', end: iso(NOW) },                            // tutto l'inventario: non si attribuisce a nessuno
    { id: 16, template_id: 4, status: 'success', limit: 'sw-e' },                                       // riuscito ma senza ora
    { id: 17, template_id: 4, status: 'strano', limit: 'sw-f', created: iso(NOW - 1000) },
  ] });
  try {
    const dev = ['sw-a', 'sw-b', 'sw-c', 'sw-d', 'sw-e', 'sw-f', 'sw-zzz'].map((key) => ({ key }));
    const out = await S.observe({ config: { url: f.url, token: SEGRETO, projectId: 1, templateId: 4 }, now: NOW }, dev);
    const by = Object.fromEntries(out.map((o) => [o.key, o]));
    assert.deepEqual([by['sw-a'].status, by['sw-a'].at], ['success', NOW - 2 * 86400000]);
    assert.deepEqual([by['sw-b'].status, by['sw-c'].status], ['success', 'success']);
    assert.equal(by['sw-d'].status, 'running');
    assert.equal(by['sw-e'].status, 'unknown', 'un riuscito senza ora non dice niente');
    assert.equal(by['sw-f'].status, 'running', 'uno stato mai visto vale in corso');
    assert.equal(by['sw-zzz'], undefined, 'senza lavori non c\'e\' osservazione');
    assert.ok(!f.requests.some((q) => /\/(output|events)/.test(q.url)), 'l\'output dei lavori non si legge mai');
  } finally { await f.close(); }
});

test('il lancio passa solo il nome nel posto; un nome non valido non chiama nessuno', async () => {
  const f = await startFakeSemaphore({ token: SEGRETO });
  const cfg = { url: f.url, token: SEGRETO, projectId: 1, templateId: 4 };
  try {
    const r = await S.run({ config: cfg, now: NOW }, { key: 'aruba-lab' });
    assert.equal(r.taskId, 100);
    assert.deepEqual(f.launched, [{ template_id: 4, environment: '{}', limit: 'aruba-lab', params: { limit: ['aruba-lab'] }, message: 'InfraNet Pro' }]);
    for (const bad of ['a b', 'x;y', '$(id)', '', '--extra-vars=x', 'a,b', 'x'.repeat(61)]) {
      const n = f.requests.length;
      await assert.rejects(() => S.run({ config: cfg, now: NOW }, { key: bad }), (e) => e.code === 'bad-device', JSON.stringify(bad));
      assert.equal(f.requests.length, n, 'nessuna chiamata');
    }
  } finally { await f.close(); }
});

test('dalla fonte all\'archivio: la lettura scrive le osservazioni e «in corso» non cancella l\'ultimo esito', async () => {
  const f = await startFakeSemaphore({ token: SEGRETO, tasks: [{ id: 1, template_id: 4, status: 'success', limit: 'sw-a', end: iso(NOW - 86400000) }] });
  fs.writeFileSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'), JSON.stringify({ id: 1, name: 'P', state: { nodes: [{ id: 'a', name: 'SW-A', type: 'switch', backup: { method: 'ansible' } }] } }));
  P.register(S.provider);
  P.setConfigReader(() => ({ url: f.url, token: SEGRETO, projectId: 1, templateId: 4 }));
  try {
    await sync.syncAll(NOW);
    assert.equal(store.readProject(1, NOW).a.semaphore.status, 'success');
    f.tasks.push({ id: 2, template_id: 4, status: 'running', limit: 'sw-a', start: iso(NOW - 1000) });
    await sync.syncAll(NOW + 1000);
    const o = store.readProject(1, NOW).a.semaphore;
    assert.equal(o.status, 'running');
    assert.equal(o.last.status, 'success', 'l\'ultimo esito vero resta');
    const st = B.backupState({ id: 'a', type: 'switch', backup: { method: 'ansible' } }, NOW, store.readProject(1, NOW).a);
    assert.deepEqual([st.state, st.measured, st.running, st.source, st.days], ['fresh', true, true, 'semaphore', 1], 'mentre parte un backup, quello di ieri vale ancora');
    f.tasks.push({ id: 3, template_id: 4, status: 'error', limit: 'sw-a', end: iso(NOW) });
    await sync.syncAll(NOW + 2000);
    const st2 = B.backupState({ id: 'a', type: 'switch', backup: { method: 'ansible' } }, NOW + 2000, store.readProject(1, NOW).a);
    assert.equal(st2.state, 'failed');
  } finally { await f.close(); }
});

test('dopo un lancio: si guarda finche\' l\'esito e\' definitivo, poi ci si ferma', async () => {
  const f = await startFakeSemaphore({ token: SEGRETO, tasks: [{ id: 7, template_id: 4, status: 'running', limit: 'sw-a', start: iso(Date.now()) }] });
  P.register(S.provider);
  P.setConfigReader(() => ({ url: f.url, token: SEGRETO, projectId: 1, templateId: 4 }));
  const dev = { key: 'sw-a', projectId: 1, nodeId: 'a', name: 'SW-A' };
  try {
    assert.equal(sync.watch(P.get('semaphore'), dev, { every: 30, max: 5000 }), true);
    assert.equal(sync.watch(P.get('semaphore'), dev, { every: 30, max: 5000 }), false, 'uno solo per apparato');
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(store.readProject(1).a.semaphore.status, 'running');
    f.tasks[0].status = 'success'; f.tasks[0].end = iso(Date.now());
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(store.readProject(1).a.semaphore.status, 'success');
    const n = f.requests.length;
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(f.requests.length, n, 'definitivo: non si guarda piu\'');
    assert.equal(sync.watchCount(), 0);
  } finally { await f.close(); }
});

// ── Misurato sul Semaphore 2.18.29 (fase D) ──
test('2.18: il limite sta in params.limit (lista), il testuale e\' vuoto: la lettura lo legge', async () => {
  const f = await startFakeSemaphore({ token: SEGRETO, tasks: [
    { id: 20, template_id: 4, status: 'success', limit: '', params: { limit: ['sw-a'] }, end: iso(NOW - 3600000) },
    { id: 21, template_id: 4, status: 'error', limit: '', params: { limit: ['SW-B', 'sw-c'] }, end: iso(NOW - 7200000) },
    { id: 22, template_id: 4, status: 'success', limit: '', end: iso(NOW) },                      // tutto l'inventario: a nessuno
  ] });
  try {
    const out = await S.observe({ config: { url: f.url, token: SEGRETO, projectId: 1, templateId: 4 }, now: NOW }, ['sw-a', 'sw-b', 'sw-c', 'sw-d'].map((key) => ({ key })));
    assert.deepEqual(out.map((o) => [o.key, o.status]), [['sw-a', 'success'], ['sw-b', 'failed'], ['sw-c', 'failed']]);
  } finally { await f.close(); }
});

test('il lancio verifica il limite: 2.18 (params) e versioni vecchie (limit testuale) vanno bene', async () => {
  const cfg = (f) => ({ url: f.url, token: SEGRETO, projectId: 1, templateId: 4 });
  const f = await startFakeSemaphore({ token: SEGRETO });
  const old = await startFakeSemaphore({ token: SEGRETO, legacy: true });
  try {
    const ok = await S.run({ config: cfg(f), now: NOW }, { key: 'sw-a' });
    assert.deepEqual(f.tasks.find((t) => t.id === ok.taskId).params, { limit: ['sw-a'] });
    const ok2 = await S.run({ config: cfg(old), now: NOW }, { key: 'sw-b' });
    assert.equal(old.tasks.find((t) => t.id === ok2.taskId).limit, 'sw-b');
  } finally { await f.close(); await old.close(); }
});

test('un server che NON applica il limite: il lavoro si ferma e il lancio dice «limit-not-applied»', async () => {
  const f = await startFakeSemaphore({ token: SEGRETO });
  const cfg = { url: f.url, token: SEGRETO, projectId: 1, templateId: 4 };
  f.onLaunch = (task) => { delete task.params; task.limit = ''; };                               // il server butta il limite
  try {
    await assert.rejects(() => S.run({ config: cfg, now: NOW }, { key: 'sw-a' }), (e) => e.code === 'limit-not-applied');
    assert.equal(f.tasks[0].status, 'stopped', 'fermato: non deve girare su tutto l\'inventario');
  } finally { await f.close(); }
});

test('un server che scarta dry_run: la prova a secco NON parte (si fermerebbe un ripristino vero)', async () => {
  const f = await startFakeSemaphore({ token: SEGRETO, dropDry: true, templates: { 1: [{ id: 4, name: 'B', app: 'ansible' }, { id: 6, name: 'R', app: 'ansible' }] } });
  const cfg = { url: f.url, token: SEGRETO, projectId: 1, templateId: 4, restoreTemplateId: 6 };
  try {
    await assert.rejects(() => S.restore({ config: cfg, now: NOW }, { key: 'sw-a' }, { name: 'sw-a_2026-12-20.cfg' }, { dryRun: true }), (e) => e.code === 'dry-run-not-applied');
    assert.equal(f.tasks[0].status, 'stopped');
    const real = await S.restore({ config: cfg, now: NOW }, { key: 'sw-a' }, { name: 'sw-a_2026-12-20.cfg' }, { dryRun: false });
    assert.ok(real.taskId, 'senza dry_run chiesto, il ripristino vero non ha bisogno di conferma');
  } finally { await f.close(); }
});

// ── Il modello vale per apparato: la sua scelta, poi la riga per sistema operativo, poi il predefinito ──
const TPLS = { 1: [{ id: 4, name: 'Backup Aruba', app: 'ansible' }, { id: 10, name: 'Backup Cisco', app: 'ansible' }, { id: 11, name: 'Backup speciale', app: 'ansible' }, { id: 6, name: 'Ripristino Aruba', app: 'ansible' }, { id: 12, name: 'Ripristino Cisco', app: 'ansible' }, { id: 5, name: 'Terraform', app: 'terraform' }] };
const CFG = (f) => ({ url: f.url, token: SEGRETO, projectId: 1, templateId: 4, restoreTemplateId: 6, byOs: { 'ios-xe': { templateId: 10, restoreTemplateId: 12 } } });

test('il lancio usa il modello giusto: apparato > sistema operativo > predefinito; senza nessuno non parte', async () => {
  const f = await startFakeSemaphore({ token: SEGRETO, templates: TPLS });
  S._resetCache();
  try {
    const cfg = CFG(f);
    await S.run({ config: cfg, now: NOW }, { key: 'aruba-lab', os: '', own: {} });
    await S.run({ config: cfg, now: NOW }, { key: 'core-cisco', os: 'ios-xe', own: {} });
    await S.run({ config: cfg, now: NOW }, { key: 'strano', os: 'ios-xe', own: { templateId: 11 } });
    await S.run({ config: cfg, now: NOW }, { key: 'senza-os', os: '', own: {} });
    assert.deepEqual(f.launched.map((x) => [x.limit, x.template_id]), [['aruba-lab', 4], ['core-cisco', 10], ['strano', 11], ['senza-os', 4]]);
    const n = f.launched.length;
    await assert.rejects(() => S.run({ config: { ...cfg, templateId: 0, byOs: {} }, now: NOW }, { key: 'x', os: '', own: {} }), (e) => e.code === 'no-template');
    await assert.rejects(() => S.run({ config: cfg, now: NOW }, { key: 'x', os: 'fortios', own: {} }), (e) => e.code === 'no-template', 'sistema operativo indicato ma senza riga: il modello di un\'altra marca non parte');
    await assert.rejects(() => S.run({ config: cfg, now: NOW }, { key: 'x', os: '', own: { templateId: 999 } }), (e) => e.code === 'template-gone', 'un modello che non c\'e\' piu\' non si sostituisce di nascosto');
    await assert.rejects(() => S.run({ config: cfg, now: NOW }, { key: 'x', os: '', own: { templateId: 5 } }), (e) => e.code === 'template-gone', 'Terraform non e\' un modello Ansible');
    assert.equal(f.launched.length, n, 'nessun lavoro partito per questi tre');
  } finally { await f.close(); }
});

test('il ripristino usa il modello di ripristino giusto (e senza modello non parte)', async () => {
  const f = await startFakeSemaphore({ token: SEGRETO, templates: TPLS });
  S._resetCache();
  try {
    const cfg = CFG(f);
    await S.restore({ config: cfg, now: NOW }, { key: 'core-cisco', os: 'ios-xe', own: {} }, { name: 'core-cisco_2026-12-20.cfg' }, { dryRun: true });
    await S.restore({ config: cfg, now: NOW }, { key: 'aruba-lab', os: '', own: {} }, { name: 'aruba-lab_2026-12-20.cfg' }, { dryRun: false });
    assert.deepEqual(f.launched.map((x) => x.template_id), [12, 6]);
    await assert.rejects(() => S.restore({ config: { ...cfg, restoreTemplateId: 0, byOs: {} }, now: NOW }, { key: 'x', os: '', own: {} }, { name: 'x_2026-12-20.cfg' }, {}), (e) => e.code === 'no-restore-template');
  } finally { await f.close(); }
});

test('la lettura guarda i lavori del modello di CIASCUN apparato', async () => {
  const f = await startFakeSemaphore({ token: SEGRETO, templates: TPLS, tasks: [
    { id: 30, template_id: 4, status: 'success', limit: '', params: { limit: ['aruba-lab'] }, end: iso(NOW - 86400000) },
    { id: 31, template_id: 10, status: 'success', limit: '', params: { limit: ['core-cisco'] }, end: iso(NOW - 2 * 86400000) },
    { id: 32, template_id: 4, status: 'error', limit: '', params: { limit: ['core-cisco'] }, end: iso(NOW) },       // modello sbagliato per il Cisco: non conta
    { id: 33, template_id: 10, status: 'error', limit: '', params: { limit: ['aruba-lab'] }, end: iso(NOW) },       // idem per l'Aruba
  ] });
  S._resetCache();
  try {
    const out = await S.observe({ config: CFG(f), now: NOW }, [{ key: 'aruba-lab', os: '', own: {} }, { key: 'core-cisco', os: 'ios-xe', own: {} }, { key: 'nessun-modello', os: 'fortios', own: {} }]);
    assert.deepEqual(out.map((o) => [o.key, o.status]), [['aruba-lab', 'success'], ['core-cisco', 'success']]);
    const none = await S.observe({ config: { ...CFG(f), templateId: 0, byOs: {} }, now: NOW }, [{ key: 'aruba-lab', os: '', own: {} }]);
    assert.deepEqual(none, [], 'senza modello non si sa cosa guardare');
  } finally { await f.close(); }
});

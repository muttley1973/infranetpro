'use strict';
// La lettura degli strumenti: una fonte che sbaglia non ferma le altre, l'errore è solo un codice, i dati entrano in un file a lato.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-dbs-'));
process.env.INFRANET_BACKUP_RUNS_FILE = path.join(dir, 'runs.json');
process.env.INFRANET_PROJECTS_DIR = path.join(dir, 'projects');
process.env.INFRANET_BACKUP_SYNC_TIMEOUT_MS = '1500';
process.env.INFRANET_BACKUP_SYNC_MIN = '10';
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR);
const P = require('../server/device-backup-providers');
const sync = require('../server/device-backup-sync');
const store = require('../server/device-backup-store');
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* temp */ } });

const NOW = Date.parse('2026-12-22T10:00:00Z');
const proj = (id, nodes) => fs.writeFileSync(path.join(process.env.INFRANET_PROJECTS_DIR, id + '.json'), JSON.stringify({ id, name: 'P' + id, state: { nodes } }));
const clean = () => { for (const f of fs.readdirSync(process.env.INFRANET_PROJECTS_DIR)) fs.rmSync(path.join(process.env.INFRANET_PROJECTS_DIR, f), { recursive: true, force: true }); try { fs.rmSync(store.FILE); fs.rmSync(store.FILE + '.bak'); } catch (_) { /* niente */ } };
const fake = (o) => Object.assign({ id: 'semaphore', label: 'S', tier: 'free', methods: ['ansible'], capabilities: { observe: true } }, o);

beforeEach(() => { P._reset(); sync._reset(); clean(); });

test('raccoglie solo gli apparati col metodo della fonte e con un nome valido nello strumento', () => {
  proj(1, [
    { id: 'a', name: 'SW-A', backup: { method: 'ansible' } },
    { id: 'b', name: 'SW B', hostname: 'sw-b.lan', backup: { method: 'ansible' } },
    { id: 'c', name: 'SW-C', backup: { method: 'manual' } },
    { id: 'd', name: 'Switch D', backup: { method: 'ansible' } },
    { id: 'e', name: 'SW-E', backup: { method: 'ansible', host: 'aruba-lab' } },
    { id: 'f', name: 'SW-F' },
  ]);
  const { devices } = sync.collect(['ansible']);
  assert.deepEqual(devices.map((d) => [d.nodeId, d.key]), [['a', 'SW-A'], ['b', 'sw-b.lan'], ['e', 'aruba-lab']]);
});

test('una fonte senza configurazione non viene interrogata', async () => {
  proj(1, [{ id: 'a', name: 'SW-A', backup: { method: 'ansible' } }]);
  let called = 0;
  P.register(fake({ observe: async () => { called++; return []; } }));
  const r = await sync.syncAll(NOW);
  assert.equal(called, 0);
  assert.deepEqual(r.results, [{ id: 'semaphore', skipped: 'no-config' }]);
});

test('l\'esito dello strumento entra nelle osservazioni, per apparato e per fonte', async () => {
  proj(1, [{ id: 'a', name: 'SW-A', backup: { method: 'ansible' } }, { id: 'b', name: 'SW-B', backup: { method: 'ansible' } }]);
  let seen = null;
  P.register(fake({ observe: async (ctx, devices) => { seen = { ctx, devices }; return [
    { key: 'SW-A', status: 'success', at: new Date(NOW - 3600000).toISOString(), size: 2048 },
    { key: 'SW-B', status: 'failed', at: new Date(NOW - 60000).toISOString() },
    { key: 'altro', status: 'success', at: new Date(NOW).toISOString() },
  ]; } }));
  P.setConfigReader((id) => (id === 'semaphore' ? { url: 'http://x', token: 'SEGRETO' } : null));
  const r = await sync.syncAll(NOW);
  assert.deepEqual(r.results, [{ id: 'semaphore', devices: 2, recorded: 2 }]);
  assert.deepEqual(seen.ctx, { config: { url: 'http://x', token: 'SEGRETO' }, now: NOW });
  assert.deepEqual(seen.devices.map((d) => d.key), ['SW-A', 'SW-B']);
  const o = store.readProject(1, NOW);
  assert.equal(o.a.semaphore.status, 'success');
  assert.equal(o.a.semaphore.size, 2048);
  assert.equal(o.b.semaphore.status, 'failed');
  assert.equal(fs.readFileSync(store.FILE, 'utf8').includes('SEGRETO'), false, 'la configurazione non finisce mai nel file delle osservazioni');
});

test('il progetto non si tocca: l\'ETag resta quello di prima', async () => {
  proj(1, [{ id: 'a', name: 'SW-A', backup: { method: 'ansible' } }]);
  const f = path.join(process.env.INFRANET_PROJECTS_DIR, '1.json');
  const before = fs.readFileSync(f, 'utf8'), m = fs.statSync(f).mtimeMs;
  P.register(fake({ observe: async () => [{ key: 'SW-A', status: 'success', at: new Date(NOW).toISOString() }] }));
  P.setConfigReader(() => ({}));
  await sync.syncAll(NOW);
  assert.equal(fs.readFileSync(f, 'utf8'), before);
  assert.equal(fs.statSync(f).mtimeMs, m);
});

test('una fonte che sbaglia non ferma le altre; l\'errore è un codice, mai il messaggio', async () => {
  proj(1, [{ id: 'a', name: 'SW-A', backup: { method: 'ansible' } }, { id: 'b', name: 'SW-B', backup: { method: 'git' } }]);
  P.register(fake({ observe: async () => { throw Object.assign(new Error('GET http://nas:3000 con token SEGRETO: ECONNREFUSED'), { code: 'ECONNREFUSED' }); } }));
  P.register(fake({ id: 'gitsrc', methods: ['git'], observe: async () => [{ key: 'SW-B', status: 'success', at: new Date(NOW).toISOString() }] }));
  P.setConfigReader(() => ({}));
  const r = await sync.syncAll(NOW);
  assert.deepEqual(r.results, [{ id: 'semaphore', devices: 1, recorded: 0, error: 'ECONNREFUSED' }, { id: 'gitsrc', devices: 1, recorded: 1 }]);
  assert.equal(JSON.stringify(r).includes('SEGRETO'), false);
  assert.equal(store.readProject(1, NOW).b.gitsrc.status, 'success');
});

test('una fonte lenta si interrompe', async () => {
  proj(1, [{ id: 'a', name: 'SW-A', backup: { method: 'ansible' } }]);
  P.register(fake({ observe: () => new Promise(() => { /* non risponde mai */ }) }));
  P.setConfigReader(() => ({}));
  const t = Date.now();
  const r = await sync.syncAll(NOW);
  assert.equal(r.results[0].error, 'timeout');
  assert.ok(Date.now() - t < 5000);
});

test('risposte strane dalla fonte: scartate, mai un «riuscito» inventato', async () => {
  proj(1, [{ id: 'a', name: 'SW-A', backup: { method: 'ansible' } }, { id: 'b', name: 'SW-B', backup: { method: 'ansible' } }]);
  P.register(fake({ observe: async () => [null, 'x', 5, { key: 5 }, { key: 'SW-A', status: 'riuscito', at: new Date(NOW).toISOString() }, { key: 'SW-B', status: 'success' }] }));
  P.setConfigReader(() => ({}));
  const r = await sync.syncAll(NOW);
  assert.equal(r.results[0].recorded, 0);
  assert.deepEqual(store.readProject(1, NOW), {});
  P._reset(); sync._reset();
  P.register(fake({ observe: async () => 'non una lista' }));
  P.setConfigReader(() => ({}));
  assert.equal((await sync.syncAll(NOW)).results[0].recorded, 0);
});

test('si potano gli apparati che non ci sono più', async () => {
  proj(1, [{ id: 'a', name: 'SW-A', backup: { method: 'ansible' } }, { id: 'b', name: 'SW-B', backup: { method: 'ansible' } }]);
  P.register(fake({ observe: async () => [{ key: 'SW-A', status: 'success', at: new Date(NOW).toISOString() }, { key: 'SW-B', status: 'success', at: new Date(NOW).toISOString() }] }));
  P.setConfigReader(() => ({}));
  await sync.syncAll(NOW);
  assert.deepEqual(Object.keys(store.readProject(1, NOW)).sort(), ['a', 'b']);
  proj(1, [{ id: 'a', name: 'SW-A', backup: { method: 'ansible' } }]);
  await sync.syncAll(NOW + 1);
  assert.deepEqual(Object.keys(store.readProject(1, NOW)), ['a']);
});

test('l\'orologio: niente da fare senza fonti configurate; poi una volta ogni dieci minuti; mai due giri insieme', async () => {
  proj(1, [{ id: 'a', name: 'SW-A', backup: { method: 'ansible' } }]);
  assert.equal(await sync.syncIfDue(NOW), null, 'nessuna fonte');
  let n = 0, release;
  P.register(fake({ observe: () => new Promise((res) => { n++; release = () => res([]); }) }));
  P.setConfigReader(() => ({}));
  const first = sync.syncIfDue(NOW);
  assert.equal(await sync.syncIfDue(NOW + 1000), null, 'un giro è in corso');
  release(); await first;
  assert.equal(await sync.syncIfDue(NOW + 5 * 60000), null, 'non sono passati dieci minuti');
  P._reset(); P.register(fake({ observe: async () => { n++; return []; } })); P.setConfigReader(() => ({}));
  assert.notEqual(await sync.syncIfDue(NOW + 11 * 60000), null);
  assert.equal(n, 2);
});

// ── Una fonte che guarda un POSTO (una cartella): riceve ogni apparato di rete, qualunque metodo, e dimentica quel che non vede piu' ──
test('allDevices: arrivano gli apparati di rete e quelli con un backup, anche senza metodo', () => {
  proj(1, [
    { id: 'a', name: 'SW-A', type: 'switch' },
    { id: 'b', name: 'SRV-B', type: 'server' },
    { id: 'c', name: 'SRV-C', type: 'server', backup: { ref: 'x' } },
    { id: 'd', name: 'Switch D', type: 'switch' },
    { id: 'e', name: 'SW-E', type: 'router', backup: { method: 'git', host: 'rt-lab' } },
  ]);
  assert.deepEqual(sync.collect(['ansible'], true).devices.map((d) => [d.nodeId, d.key]), [['a', 'SW-A'], ['c', 'SRV-C'], ['e', 'rt-lab']]);
  assert.deepEqual(sync.collect(['ansible'], false).devices, [], 'senza allDevices vale il metodo');
});

test('allDevices: chi non si vede piu\' nel posto perde l\'osservazione di quella fonte, non delle altre', async () => {
  proj(1, [{ id: 'a', name: 'SW-A', type: 'switch' }, { id: 'b', name: 'SW-B', type: 'switch' }]);
  let seen = ['SW-A', 'SW-B'];
  P.register(fake({ id: 'folder', allDevices: true, observe: async () => seen.map((key) => ({ key, status: 'success', at: NOW - 86400000 })) }));
  P.setConfigReader(() => ({ path: '/x' }));
  store.record([{ projectId: 1, nodeId: 'a', source: 'semaphore', status: 'success', at: NOW - 5 * 86400000 }], NOW);
  await sync.syncAll(NOW);
  assert.deepEqual(Object.keys(store.readProject(1, NOW)).sort(), ['a', 'b']);
  seen = ['SW-B'];
  await sync.syncAll(NOW);
  const o = store.readProject(1, NOW);
  assert.deepEqual(Object.keys(o.a), ['semaphore'], 'l\'osservazione di un\'altra fonte resta');
  assert.deepEqual(Object.keys(o.b), ['folder']);
});

test('markStale: dopo un cambio di configurazione si legge subito, senza aspettare l\'intervallo', async () => {
  proj(1, [{ id: 'a', name: 'SW-A', type: 'switch' }]);
  let calls = 0;
  P.register(fake({ id: 'folder', allDevices: true, observe: async () => { calls++; return []; } }));
  P.setConfigReader(() => ({ path: '/x' }));
  await sync.syncIfDue(NOW); await sync.syncIfDue(NOW + 60000);
  assert.equal(calls, 1, 'dentro l\'intervallo non si rilegge');
  sync.markStale();
  await sync.syncIfDue(NOW + 120000);
  assert.equal(calls, 2);
});

test('l\'archivio: dropSource toglie una fonte da tutti, forget da alcuni', () => {
  store.record([
    { projectId: 1, nodeId: 'a', source: 'folder', status: 'success', at: NOW }, { projectId: 1, nodeId: 'a', source: 'semaphore', status: 'success', at: NOW },
    { projectId: 2, nodeId: 'z', source: 'folder', status: 'success', at: NOW },
  ], NOW);
  assert.equal(store.forget([{ projectId: 1, nodeId: 'a', source: 'folder' }, { projectId: 9, nodeId: 'q', source: 'folder' }]), 1);
  assert.deepEqual(Object.keys(store.readProject(1, NOW).a), ['semaphore']);
  assert.equal(store.dropSource('folder'), 1);
  assert.deepEqual(store.readProject(2, NOW), {});
  assert.deepEqual(Object.keys(store.readProject(1, NOW).a), ['semaphore'], 'le altre fonti restano');
});

test('una lettura già partita non scrive DOPO che la fonte è stata spenta: quel che dice è dell\'altro strumento', async () => {
  proj(1, [{ id: 'a', name: 'SW-A', backup: { method: 'ansible' } }]);
  let rilascia;
  const aspetta = new Promise((r) => { rilascia = r; });
  P.register(fake({ observe: async (_ctx, devs) => { await aspetta; return devs.map((d) => ({ key: d.key, status: 'success', at: NOW })); } }));
  P.setConfigReader(() => ({ url: 'http://vecchio' }));
  const lettura = sync.syncAll(NOW);                 // la lettura parte con il Semaphore VECCHIO…
  await new Promise((r) => setTimeout(r, 20));
  store.dropSource('semaphore');                      // …l'indirizzo cambia e la fonte si butta…
  rilascia();                                         // …e solo ora il Semaphore vecchio risponde
  await lettura;
  assert.deepEqual(store.readProject(1, NOW), {}, 'la risposta di prima non rientra');
});

test('una lettura fatta DOPO lo spegnimento scrive normalmente (il contatore non blocca le fonti per sempre)', async () => {
  proj(1, [{ id: 'a', name: 'SW-A', backup: { method: 'ansible' } }]);
  P.register(fake({ observe: async (_ctx, devs) => devs.map((d) => ({ key: d.key, status: 'success', at: NOW })) }));
  P.setConfigReader(() => ({ url: 'http://nuovo' }));
  store.dropSource('semaphore');
  await sync.syncAll(NOW);
  assert.deepEqual(Object.keys(store.readProject(1, NOW).a), ['semaphore']);
});

test('il registro: allDevices dev\'essere un booleano', () => {
  const obs = async () => [];
  assert.throws(() => P.register(fake({ allDevices: 'si', observe: obs })), /allDevices/);
  assert.equal(P.register(fake({ allDevices: true, observe: obs })), true);
});

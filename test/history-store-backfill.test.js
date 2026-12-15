'use strict';
// ============================================================
// Le fotografie senza conteggi (nate prima) si completano a LOTTI, non tutte dentro la prima richiesta
// ============================================================
// `listSnapshots(id, { withCounts: true })` — la GET che apre la finestra Storia — decomprimeva IN MODO SINCRONO il blob di ogni fotografia senza conteggi (fino
// a 600) e riscriveva l'indice: il server restava fermo per secondi, con una GET che scrive. Ora la richiesta ne completa al piu' SNAP_BACKFILL_SYNC (le piu'
// recenti), e il resto si completa dopo, a lotti, cedendo il turno fra l'uno e l'altro; ogni lotto rilegge l'indice FRESCO prima di scrivere, cosi' una fotografia
// nata nel frattempo non si perde.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { createFsHistoryStore, SNAP_BACKFILL_SYNC } = require('../server/history-store-fs.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'inp-hist-backfill-'));
const state = (n) => ({ nodes: Array.from({ length: n }, (_, i) => ({ id: 'n' + i, type: 'pc' })), links: [] });
const tick = () => new Promise((r) => setImmediate(r));
const until = async (fn, ms = 4000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await tick(); } return true; };

// Un archivio con `n` fotografie VECCHIE: senza conteggi nell'indice (come quelle nate prima).
function seme(n) {
  const dir = tmp();
  const store = createFsHistoryStore({ baseDir: path.join(dir, 'history'), snapshotCap: 5000 });
  // Una ogni 10 minuti, finendo adesso: dentro le 48 ore tutte si tengono (lo schema di conservazione non ne dirada nessuna).
  const fine = Date.now();
  for (let i = 0; i < n; i++) store.putSnapshot(1, { at: new Date(fine - (n - i) * 600e3).toISOString().replace('T', ' ').substring(0, 19), by: 'a' }, state(i % 7 + 1));
  const idx = path.join(dir, 'history', '1', 'snapshots.jsonl');
  const righe = fs.readFileSync(idx, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  fs.writeFileSync(idx, righe.map((m) => { const resto = { ...m }; delete resto.nodes; delete resto.links; delete resto.idTop; return JSON.stringify(resto); }).join('\n') + '\n');
  return { dir, store, idx };
}
const completi = (store) => store.listSnapshots(1).filter((m) => Number.isFinite(m.nodes) && Number.isFinite(m.links) && typeof m.idTop === 'string').length;

test('la richiesta decomprime al piu\' SNAP_BACKFILL_SYNC blob (prima: tutti, in sincrono)', () => {
  assert.ok(Number.isInteger(SNAP_BACKFILL_SYNC) && SNAP_BACKFILL_SYNC > 0 && SNAP_BACKFILL_SYNC <= 60);
  const { dir, store } = seme(150);
  const real = zlib.gunzipSync; let letti = 0;
  zlib.gunzipSync = function () { letti++; return real.apply(this, arguments); };
  try { store.listSnapshots(1, { withCounts: true }); } finally { zlib.gunzipSync = real; }
  assert.ok(letti <= SNAP_BACKFILL_SYNC, 'blob letti dentro la richiesta: ' + letti);
  assert.ok(letti > 0, 'ne ha letti (la prova non e\' vuota)');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('il resto si completa dopo, a lotti, e alla fine tutte le fotografie hanno i conteggi giusti', async () => {
  const { dir, store } = seme(150);
  const prima = store.listSnapshots(1, { withCounts: true });
  assert.equal(prima.length, 150, 'la richiesta torna subito con TUTTE le fotografie (anche quelle ancora senza conteggi)');
  assert.ok(await until(() => completi(store) === 150), 'completate in background: ' + completi(store) + ' su 150');
  const m = store.listSnapshots(1);
  m.forEach((x, i) => assert.equal(x.nodes, i % 7 + 1, 'conteggio giusto per la fotografia ' + i));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('le piu\' recenti si completano per prime (la finestra del Time Machine guarda lì)', () => {
  const { dir, store } = seme(120);
  store.listSnapshots(1, { withCounts: true });
  const m = store.listSnapshots(1);
  const ultimi = m.slice(-SNAP_BACKFILL_SYNC);
  assert.ok(ultimi.every((x) => Number.isFinite(x.nodes)), 'le ultime ' + SNAP_BACKFILL_SYNC + ' sono complete subito');
  assert.equal(Number.isFinite(m[0].nodes), false, 'la piu\' vecchia aspetta il suo lotto');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('una fotografia che nasce MENTRE si completano le altre non si perde', async () => {
  const { dir, store } = seme(100);
  store.listSnapshots(1, { withCounts: true });
  const nuova = store.putSnapshot(1, { at: new Date().toISOString().replace('T', ' ').substring(0, 19), by: 'b', label: 'nuova' }, state(3));
  assert.ok(await until(() => completi(store) === 101), 'completate: ' + completi(store));
  const ids = store.listSnapshots(1).map((x) => x.id);
  assert.ok(ids.includes(nuova.id), 'la nuova c\'e\' ancora');
  assert.equal(ids.length, 101);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('un blob illeggibile non fa girare il completamento a vuoto per sempre, e resta senza conteggi (si riprova alla richiesta dopo)', async () => {
  const { dir, store } = seme(40);
  const rotta = store.listSnapshots(1)[3];
  fs.writeFileSync(path.join(dir, 'history', '1', 'snapshots', rotta.id + '.json.gz'), Buffer.from('non e\' gzip'));
  store.listSnapshots(1, { withCounts: true });
  assert.ok(await until(() => completi(store) === 39), 'le altre 39 si completano: ' + completi(store));
  await tick(); await tick();
  assert.equal(completi(store), 39);
  const m = store.listSnapshots(1).find((x) => x.id === rotta.id);
  assert.equal(Number.isFinite(m.nodes), false, 'resta senza');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('senza withCounts non si legge nessun blob', () => {
  const { dir, store } = seme(30);
  const real = zlib.gunzipSync; let letti = 0;
  zlib.gunzipSync = function () { letti++; return real.apply(this, arguments); };
  try { store.listSnapshots(1); } finally { zlib.gunzipSync = real; }
  assert.equal(letti, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

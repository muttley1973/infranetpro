'use strict';
// ============================================================
// SNAPSHOT RETENTION — la politica di conservazione (lib/snapshot-retention.js)
// ============================================================
// La regola e' PURA e uguale per ogni archivio (file oggi, SQLite domani): queste prove la guardano senza disco.
const { test } = require('node:test');
const assert = require('node:assert');
const R = require('../lib/snapshot-retention.js');

const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);
const DAY = 86400e3;
// Un timbro del server («YYYY-MM-DD HH:MM:SS», UTC) a `giorni` giorni da NOW.
const at = (giorni, extraMs = 0) => new Date(NOW - giorni * DAY - extraMs).toISOString().replace('T', ' ').substring(0, 19);
const snap = (id, giorni, o) => Object.assign({ id, at: at(giorni) }, o || {});
const ids = (r) => Array.from(r.keep).sort();

test('le fotografie degli ultimi due giorni si tengono tutte', () => {
  const m = [snap('a', 0.01), snap('b', 0.02), snap('c', 1.5), snap('d', 1.9)];
  assert.deepEqual(ids(R.snapThin(m, NOW)), ['a', 'b', 'c', 'd']);
});

test('fra 2 e 7 giorni una per ora, la più recente vince', () => {
  const m = [snap('vecchia', 4, {}), snap('nuova', 4, {})];
  m[0].at = '2026-11-28 10:05:00'; m[1].at = '2026-11-28 10:50:00';   // stessa ora
  m.push(Object.assign(snap('altra', 4), { at: '2026-11-28 11:10:00' }));
  assert.deepEqual(ids(R.snapThin(m, NOW)), ['altra', 'nuova']);
});

test('fra 7 e 90 giorni una per giorno; fra 90 e 365 una per settimana; oltre una per mese', () => {
  const g = [Object.assign(snap('g1', 30), { at: '2026-11-02 08:00:00' }), Object.assign(snap('g2', 30), { at: '2026-11-02 20:00:00' })];
  assert.deepEqual(ids(R.snapThin(g, NOW)), ['g2'], 'giorno');
  const s = [Object.assign(snap('s1', 150), { at: '2026-07-06 09:00:00' }), Object.assign(snap('s2', 150), { at: '2026-07-10 09:00:00' }), Object.assign(snap('s3', 150), { at: '2026-07-13 09:00:00' })];
  assert.deepEqual(ids(R.snapThin(s, NOW)), ['s2', 's3'], 'lunedì 6 e venerdì 10 sono la stessa settimana; lunedì 13 e\' la successiva');
  const m = [Object.assign(snap('m1', 500), { at: '2025-06-01 09:00:00' }), Object.assign(snap('m2', 500), { at: '2025-06-28 09:00:00' }), Object.assign(snap('m3', 500), { at: '2025-05-15 09:00:00' })];
  assert.deepEqual(ids(R.snapThin(m, NOW)), ['m2', 'm3'], 'un mese una fotografia, anche dopo anni: la storia si dirada, non finisce');
});

test('una fotografia di tre anni fa non si butta per l\'eta\'', () => {
  const r = R.snapThin([Object.assign(snap('antica', 1100), { at: '2023-12-01 09:00:00' })], NOW);
  assert.deepEqual(ids(r), ['antica']);
  assert.deepEqual(r.drop, []);
});

test('le fotografie con un nome sono ESENTI dal diradamento e dal taglio, ma occupano il tetto', () => {
  const m = [Object.assign(snap('nome', 800), { label: 'Prima della migrazione' }), Object.assign(snap('nome2', 800), { at: '2024-09-01 09:00:00', label: 'Dopo' })];
  for (let i = 0; i < 5; i++) m.push(Object.assign(snap('r' + i, 0.1 * (i + 1)), {}));
  const r = R.snapThin(m, NOW, 4);   // tetto 4: due con nome + le due piu' recenti senza nome
  assert.deepEqual(ids(r), ['nome', 'nome2', 'r0', 'r1']);
  assert.deepEqual(r.drop.sort(), ['r2', 'r3', 'r4']);
});

test('il tetto toglie le piu\' vecchie, mai le piu\' recenti', () => {
  const m = [];
  for (let i = 0; i < 10; i++) m.push(Object.assign(snap('p' + i, 0.01 * i), {}));
  const r = R.snapThin(m, NOW, 3);
  assert.deepEqual(ids(r), ['p0', 'p1', 'p2']);
});

test('non modifica l\'elenco e regge dati sporchi', () => {
  const m = [snap('a', 1), { id: 'senza-data' }, { id: 'rotta', at: 'ieri' }];
  const copia = JSON.stringify(m);
  const r = R.snapThin(m, NOW);
  assert.equal(JSON.stringify(m), copia, 'elenco intatto');
  assert.ok(r.keep.has('a'));
  assert.deepEqual(R.snapThin(null, NOW), { keep: new Set(), drop: [] });
  assert.deepEqual(R.snapThin([], NOW).drop, []);
});

test('un timbro vicino al confine fra due finestre non dipende dal fuso della macchina', () => {
  // 47h59m fa = ancora «tutte»; 48h01m fa = «una per ora». Il timbro e' UTC: se si leggesse come ora locale il confine si sposterebbe di 1-2 ore.
  const dentro = { id: 'dentro', at: new Date(NOW - 47.98 * 3600e3).toISOString().replace('T', ' ').substring(0, 19) };
  const dentro2 = { id: 'dentro2', at: new Date(NOW - 47.9 * 3600e3).toISOString().replace('T', ' ').substring(0, 19) };
  assert.deepEqual(ids(R.snapThin([dentro, dentro2], NOW)), ['dentro', 'dentro2'], 'entrambe nella finestra di quelle tenute tutte');
});

test('le costanti dicono la stessa cosa dei commenti e il caso peggiore sta nel tetto', () => {
  assert.equal(R.SNAP_KEEP_ALL_MS, 48 * 3600e3);
  assert.equal(R.SNAP_HOURLY_MS, 7 * DAY);
  assert.equal(R.SNAP_DAILY_MS, 90 * DAY);
  assert.equal(R.SNAP_WEEKLY_MS, 365 * DAY);
  assert.equal(R.SNAP_MIN_GAP_MS, 600e3);
  assert.ok(R.snapWorstCase() <= R.SNAPSHOT_CAP, `${R.snapWorstCase()} > ${R.SNAPSHOT_CAP}`);
  assert.ok(R.snapWorstCase() > 400, 'il calcolo conta davvero le finestre');
});

test('il freno su Salva e\' per progetto: il conto di uno non ferma l\'altro', () => {
  const b = R.createSaveBrake();
  assert.equal(b.wait(1, 0), 0, 'mai fotografato: subito');
  b.took(1, 1000);
  assert.equal(b.wait(1, 1000), R.SNAP_MIN_GAP_MS);
  assert.equal(b.wait(2, 1000), 0, 'un altro progetto parte da zero');
  assert.equal(b.wait('1', 1000 + 60e3), R.SNAP_MIN_GAP_MS - 60e3, 'numero o testo: lo stesso progetto');
  assert.equal(b.wait(1, 1000 + R.SNAP_MIN_GAP_MS), 0, 'finita la finestra si ricomincia');
  assert.equal(b.wait(1, 1000 + R.SNAP_MIN_GAP_MS * 3), 0, 'e non va sotto zero');
});

test('le fotografie con un NOME hanno un tetto loro: con tante, le automatiche nuove restano (prima: ogni automatica era scartata appena creata)', () => {
  const m = [];
  for (let i = 0; i < R.SNAPSHOT_CAP; i++) m.push(Object.assign(snap('n' + i, 2 + i * 0.01), { label: 'Import NetBox ' + i }));
  const fresca = snap('fresca', 0.01);
  const r = R.snapThin(m.concat([fresca]), NOW);
  assert.ok(r.keep.has('fresca'), 'l\'automatica di adesso si tiene');
  const conNome = m.filter((x) => r.keep.has(x.id));
  assert.equal(conNome.length, R.LABELED_CAP, 'con nome: non piu\' del loro tetto');
  assert.ok(conNome.every((x) => Number(x.id.slice(1)) < R.LABELED_CAP), 'e sono le piu\' recenti (le date piu\' vicine a NOW)');
  assert.ok(r.keep.size <= R.SNAPSHOT_CAP);
});

test('il tetto dei nomi lascia sempre posto al caso peggiore delle automatiche', () => {
  assert.ok(R.LABELED_CAP > 0, 'ci sono posti per i nomi');
  assert.ok(R.LABELED_CAP + R.snapWorstCase() <= R.SNAPSHOT_CAP);
});

test('sotto il tetto dei nomi niente cambia: restano tutte, anche le vecchie', () => {
  const m = [Object.assign(snap('a', 400), { label: 'x' }), Object.assign(snap('b', 900), { label: 'y' })];
  const r = R.snapThin(m, NOW);
  assert.deepEqual(r.drop, []);
});

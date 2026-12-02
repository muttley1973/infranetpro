'use strict';
// GLI ID DEGLI APPARATI NON SI RIDANNO (lib/node-ids.js, src/app.js, server/history-store-fs.js)
// ------------------------------------------------------------------------------------------------
// Il difetto (trovato il 02/12/2026 facendo le immagini della Time Machine): il prossimo id era «il più alto in uso + 1».
// Cancellata l'ULTIMA stampante (`prn8`), la stampante dopo riprendeva `prn8`; la Time Machine, che accoppia l'allora e l'adesso
// per id, mostrava la stampante tolta come «cambiata (Nome, Marca…)» invece che tolta, e la nuova non risultava aggiunta.
// Qui: la logica pura; l'app VERA (DOM finto) che crea, cancella, annulla e ricarica; l'indice delle fotografie che ricorda gli id
// più alti; e il caso intero, confrontato con lo stesso `tmChangeMarks` della barra.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const ids = require('../lib/node-ids.js');
const { tmChangeMarks } = require('../lib/time-machine.js');
const { classifyField } = require('../lib/project-schema.js');
const { createFsHistoryStore } = require('../server/history-store-fs.js');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');

// ── la logica pura ────────────────────────────────────────────────────────────
test('nodeIdParts: «lettere + numero», niente altro', () => {
  assert.deepEqual(ids.nodeIdParts('prn12'), { prefix: 'prn', n: 12 });
  assert.deepEqual(ids.nodeIdParts('nasd2'), { prefix: 'nasd', n: 2 });
  for (const x of ['nb-5', 'pc', '12', 'pc-3', 'pc3a', '', null, undefined, 'pc99999999999']) assert.equal(ids.nodeIdParts(x), null, String(x));
});

test('nodeIdMax e nodeIdTopText: il più alto per prefisso, da apparati o da id', () => {
  const nodes = [{ id: 'prn8' }, { id: 'prn3' }, { id: 'pc34' }, { id: 'nb-loc-1' }, null, { id: 'pc2' }];
  assert.deepEqual(ids.nodeIdMax(nodes), { prn: 8, pc: 34 });
  assert.deepEqual(ids.nodeIdMax(['ap9', 'ap10', 'sw1']), { ap: 10, sw: 1 });
  assert.equal(ids.nodeIdTopText(nodes), 'pc34 prn8');
  assert.equal(ids.nodeIdTopText([]), '');
  assert.deepEqual(ids.nodeIdMax(ids.nodeIdTopText(nodes).split(' ')), { prn: 8, pc: 34 }, 'il testo si rilegge');
});

test('mergeNodeIdSeq: vince il più alto, nessuno scende, le voci strane si scartano', () => {
  assert.deepEqual(ids.mergeNodeIdSeq({ prn: 9, pc: 2 }, { prn: 4, pc: 5, sw: 1 }), { prn: 9, pc: 5, sw: 1 });
  assert.deepEqual(ids.mergeNodeIdSeq({ 'a-b': 3, bad: -1, x: 1.5, y: '7', big: 1e12 }, null), {});
  assert.deepEqual(ids.mergeNodeIdSeq(undefined, undefined), {});
  assert.deepEqual(ids.mergeNodeIdSeq([1, 2], { ok: 0 }), { ok: 0 });
  const a = { prn: 1 };
  ids.mergeNodeIdSeq(a, { prn: 5 });
  assert.deepEqual(a, { prn: 1 }, 'non tocca l\'oggetto che riceve');
});

test('nextNodeIdFor: mai sotto il contatore, mai un id in uso', () => {
  const sette = new Set(['prn1', 'prn2', 'prn3', 'prn4', 'prn5', 'prn6', 'prn7']);
  assert.deepEqual(ids.nextNodeIdFor('prn', sette, null), { id: 'prn8', n: 8 }, 'senza contatore: il più alto + 1');
  assert.deepEqual(ids.nextNodeIdFor('prn', sette, { prn: 8 }), { id: 'prn9', n: 9 }, 'prn8 cancellata: non torna');
  assert.deepEqual(ids.nextNodeIdFor('prn', new Set(['prn11']), { prn: 8 }), { id: 'prn12', n: 12 }, 'un id più alto del contatore vince');
  assert.deepEqual(ids.nextNodeIdFor('pc', new Set(['pc3', 'pc4']), { pc: 2 }), { id: 'pc5', n: 5 });
  assert.deepEqual(ids.nextNodeIdFor('sw', [], { sw: 'x' }), { id: 'sw1', n: 1 }, 'un contatore illeggibile non conta');
  assert.deepEqual(ids.nextNodeIdFor('ap', new Set(['ap1', 'ap2']), { prn: 50 }), { id: 'ap3', n: 3 }, 'ogni prefisso ha il suo');
});

// ── l'app vera ────────────────────────────────────────────────────────────────
let APP;
test('carica l\'app nel DOM finto', () => {
  APP = loadApp(ROOT);
  assert.ok(APP.files.length > 10);
});

const inApp = (corpo) => JSON.parse(run(APP.ctx, '(() => { try {' + corpo + '} catch(e){ return JSON.stringify({ err: String(e && e.stack || e) }); } })()'));
const PROGETTO = 'state = _buildDefaultState(); state.nodes.length = 0; state.links.length = 0; state.ports = {};' +
  'for (let i = 1; i <= 8; i++) state.nodes.push({ id: "prn" + i, type: "printer", name: "PRN-0" + i, ports: 1, x: 10 * i, y: 10 });' +
  'state = _migrateState(state); if (typeof _invalidateIdx === "function") _invalidateIdx();';

test('app: cancellata l\'ultima stampante, la nuova NON ne riprende l\'id', () => {
  const r = inApp(PROGETTO +
    'const seq0 = Object.assign({}, state.idSeq);' +
    'state.nodes = state.nodes.filter((n) => n.id !== "prn8");' +
    'const nuovo = _nextNodeId("printer");' +
    'return JSON.stringify({ seq0, nuovo, seq1: state.idSeq });');
  assert.equal(r.err, undefined, r.err);
  assert.equal(r.seq0.prn, 8, 'il caricamento dà al progetto il suo contatore');
  assert.equal(r.nuovo, 'prn9');
  assert.equal(r.seq1.prn, 9);
});

// Annulla non è raggiungibile dal DOM finto (non è sulla finestra): il comportamento lo prova l'e2e con Ctrl+Z vero
// (test/e2e/time-machine-flows.test.js, «un numero dato non torna»); qui la regola nel sorgente, che un refactor non la perda.
test('Annulla: il ripristino tiene il contatore più alto fra prima e dopo (sorgente)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'app-history.js'), 'utf8');
  const corpo = src.slice(src.indexOf('function _restoreSnapshot('), src.indexOf('function _currentForCompare('));
  assert.match(corpo, /const seq = state && state\.idSeq;[\s\S]*state = rebuild\(/, 'il contatore si legge PRIMA di rimettere lo stato');
  assert.match(corpo, /state\.idSeq = mergeNodeIdSeq\(state\.idSeq, seq\)/, 'e si rimette il più alto dei due');
});

test('app: al caricamento un id fuori forma si rinumera DOPO il contatore, non su un numero già dato', () => {
  const r = inApp('state = _buildDefaultState(); state.nodes.length = 0; state.links.length = 0; state.ports = {};' +
    'state.idSeq = { prn: 12 };' +
    'state.nodes.push({ id: "prn1", type: "printer", name: "A", ports: 1 }, { id: "nb-77", type: "printer", name: "B", ports: 1 });' +
    'state = _migrateState(state);' +
    'return JSON.stringify({ ids: state.nodes.map((n) => n.id), seq: state.idSeq });');
  assert.equal(r.err, undefined, r.err);
  assert.deepEqual(r.ids, ['prn1', 'prn13']);
  assert.equal(r.seq.prn, 13);
});

test('app: la stessa fotografia, migrata due volte, dà gli stessi id (il passato resta accoppiato al presente)', () => {
  const doc = JSON.stringify({ nodes: [{ id: 'nb-3', type: 'switch', name: 'SW-A', ports: 8 }, { id: 'nb-9', type: 'switch', name: 'SW-B', ports: 8 }], links: [], ports: {} });
  const r = inApp('const a = _migrateState(Object.assign(_buildDefaultState(), ' + doc + '));' +
    'const b = _migrateState(Object.assign(_buildDefaultState(), ' + doc + '));' +
    'return JSON.stringify({ a: a.nodes.map((n) => n.id), b: b.nodes.map((n) => n.id) });');
  assert.equal(r.err, undefined, r.err);
  assert.deepEqual(r.a, r.b);
  assert.deepEqual(r.a, ['sw1', 'sw2']);
});

// ── il caso intero: il confronto della Time Machine ───────────────────────────
test('Time Machine: la stampante tolta è TOLTA e la nuova è AGGIUNTA, non una «cambiata»', () => {
  const r = inApp(PROGETTO +
    'const allora = JSON.parse(JSON.stringify(state));' +
    'state.nodes = state.nodes.filter((n) => n.id !== "prn8");' +
    'state.nodes.push({ id: _nextNodeId("printer"), type: "printer", name: "PRN-NUOVA", brand: "Brother", ports: 1, x: 1, y: 1 });' +
    'return JSON.stringify({ allora, adesso: state });');
  assert.equal(r.err, undefined, r.err);
  const m = tmChangeMarks(r.allora, r.adesso, classifyField);
  assert.equal(m.nodes.prn8, 'removed');
  assert.equal(m.counts.nodesRemoved, 1);
  assert.equal(m.counts.nodesAdded, 1);
  assert.equal(m.counts.nodesMod, 0, 'nessun apparato «cambiato»');
});

// ── l'indice delle fotografie ─────────────────────────────────────────────────
test('indice delle fotografie: ogni record porta gli id più alti, e le fotografie vecchie li ricevono una volta', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-ids-'));
  try {
    const store = createFsHistoryStore({ baseDir: dir });
    const at = new Date(Date.now() - 3600e3).toISOString().replace('T', ' ').substring(0, 19);
    const rec = store.putSnapshot(7, { at, by: 'admin' }, { nodes: [{ id: 'prn8' }, { id: 'prn2' }, { id: 'sw1' }, { id: 'nb-loc-4' }], links: [] });
    assert.equal(rec.idTop, 'prn8 sw1');
    // una fotografia nata PRIMA: il suo record non ha `idTop`
    const idx = path.join(dir, '7', 'snapshots.jsonl');
    const righe = fs.readFileSync(idx, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    delete righe[0].idTop;
    fs.writeFileSync(idx, righe.map((x) => JSON.stringify(x)).join('\n') + '\n');
    assert.equal(store.listSnapshots(7)[0].idTop, undefined, 'senza withCounts non si apre nessun blob');
    assert.equal(store.listSnapshots(7, { withCounts: true })[0].idTop, 'prn8 sw1', 'con withCounts lo riceve');
    const dopo = JSON.parse(fs.readFileSync(idx, 'utf8').trim().split('\n')[0]);
    assert.equal(dopo.idTop, 'prn8 sw1', 'e resta scritto nell\'indice');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('schema: il contatore è classificato (documento) e viaggia col progetto', () => {
  assert.equal(classifyField('state', 'idSeq'), 'document');
});

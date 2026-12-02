'use strict';
// ============================================================
// HISTORY STORE (fs) — contratto dell'interfaccia storico (Fase 3).
// Testa il BACKEND a file di historyStore: append/list/retention/filtri.
// È il "contratto" che un domani il backend SQLite (ADR D7) dovrà ripassare
// identico — per questo i test parlano all'interfaccia, non ai file.
// ============================================================
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createFsHistoryStore } = require('../server/history-store-fs.js');

function freshStore(opts = {}) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-hist-'));
  return { store: createFsHistoryStore(Object.assign({ baseDir }, opts)), baseDir };
}
// entry minimale, come la scrive la route (at server-stamped 'YYYY-MM-DD HH:MM:SS').
function entry(at, extra = {}) {
  return Object.assign({ at, by: 'tester', verify: 'manual', counts: { stateDrift: 1 }, totals: { nodes: 3, cables: 2 } }, extra);
}
// Semina un indice snapshot + blob (vuoti) "a mano", per testare l'assottigliamento
// con un `now` iniettato (deterministico). specs: [{id, at, label?}].
function seedSnaps(baseDir, pid, specs) {
  const dir = path.join(baseDir, String(pid), 'snapshots');
  fs.mkdirSync(dir, { recursive: true });
  const metas = specs.map(s => ({ id: String(s.id), at: s.at, by: 't', label: s.label || '', reason: '', sizeGz: 1 }));
  metas.forEach(m => fs.writeFileSync(path.join(dir, m.id + '.json.gz'), ''));
  fs.writeFileSync(path.join(baseDir, String(pid), 'snapshots.jsonl'), metas.map(m => JSON.stringify(m)).join('\n') + '\n');
  return metas;
}

test('baseDir è obbligatorio (interfaccia esplicita, niente default nascosto)', () => {
  assert.throws(() => createFsHistoryStore({}), /baseDir/);
});

test('append poi list ritorna la riga, e crea la cartella progetto on-demand', () => {
  const { store, baseDir } = freshStore();
  store.appendTimeline(7, entry('2999-01-01 10:00:00'));
  const rows = store.listTimeline(7);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].by, 'tester');
  assert.equal(rows[0].verify, 'manual');
  assert.ok(fs.existsSync(path.join(baseDir, '7', 'timeline.jsonl')), 'timeline.jsonl creato');
});

test('append multipli preservano l\'ordine cronologico (= ordine d\'append)', () => {
  const { store } = freshStore();
  store.appendTimeline(1, entry('2999-01-01 10:00:00', { by: 'a' }));
  store.appendTimeline(1, entry('2999-01-01 10:05:00', { by: 'b' }));
  store.appendTimeline(1, entry('2999-01-01 10:10:00', { by: 'c' }));
  assert.deepEqual(store.listTimeline(1).map(r => r.by), ['a', 'b', 'c']);
});

// ⚠️ Due regole di retention che si contraddicono = una promessa non mantenuta.
// La riga la scrive solo la Verifica COMPLETA, e il monitoraggio automatico può
// girare ogni ora: se il tetto sul NUMERO sta sotto le ore di un anno, è lui la
// regola vera e l'età dichiarata non si raggiunge mai. Con 2000 la storia si
// fermava a ~83 giorni mentre il codice prometteva 1 anno.
test('⚠️ il tetto sul numero non anticipa l\'età dichiarata', () => {
  const { TIMELINE_CAP, TIMELINE_MAX_AGE_MS } = require('../server/history-store-fs.js');
  const oreCoperte = TIMELINE_MAX_AGE_MS / 3600e3;   // 1 Verifica/ora = il caso peggiore
  assert.ok(TIMELINE_CAP >= oreCoperte,
    `tetto ${TIMELINE_CAP} < ${oreCoperte} Verifiche orarie: la storia si ferma a ` +
    `${Math.round(TIMELINE_CAP / 24)} giorni invece dei ${Math.round(oreCoperte / 24)} promessi`);
});

test('retention per NUMERO: cap tiene solo le ultime N', () => {
  const { store } = freshStore({ timelineCap: 3 });
  for (let i = 0; i < 6; i++) store.appendTimeline(2, entry('2999-01-01 10:0' + i + ':00', { by: 'e' + i }));
  const rows = store.listTimeline(2);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map(r => r.by), ['e3', 'e4', 'e5'], 'restano le ultime 3');
});

test('retention per ETÀ: una riga più vecchia della soglia viene potata all\'append', () => {
  const { store } = freshStore({ timelineMaxAgeMs: 24 * 3600 * 1000 }); // 1 giorno
  store.appendTimeline(3, entry('2000-01-01 00:00:00'));                 // vecchissima
  assert.equal(store.listTimeline(3).length, 0, 'la riga oltre soglia sparisce');
  store.appendTimeline(3, entry('2999-01-01 00:00:00'));                 // futura → resta
  assert.equal(store.listTimeline(3).length, 1);
});

test('filtri from/to/limit su listTimeline', () => {
  const { store } = freshStore();
  ['2999-01-01 10:00:00', '2999-01-02 10:00:00', '2999-01-03 10:00:00'].forEach((at, i) =>
    store.appendTimeline(4, entry(at, { by: 'd' + i })));
  assert.equal(store.listTimeline(4, { from: '2999-01-02 00:00:00' }).length, 2, 'from esclude la prima');
  assert.equal(store.listTimeline(4, { to: '2999-01-02 23:59:59' }).length, 2, 'to esclude l\'ultima');
  assert.deepEqual(store.listTimeline(4, { limit: 1 }).map(r => r.by), ['d2'], 'limit = ultime N');
});

test('list di un progetto senza storico ritorna [] (nessun file, nessun crash)', () => {
  const { store } = freshStore();
  assert.deepEqual(store.listTimeline(999), []);
});

test('removeProject elimina timeline, snapshot e indice del progetto', () => {
  const { store, baseDir } = freshStore();
  store.appendTimeline(998, entry('2999-01-01 10:00:00'));
  store.putSnapshot(998, { at: '2999-01-01 10:01:00', by: 'me' }, { nodes: [] });
  assert.equal(fs.existsSync(path.join(baseDir, '998')), true);
  assert.equal(store.removeProject(998), true);
  assert.equal(fs.existsSync(path.join(baseDir, '998')), false);
  assert.equal(store.listTimeline(998).length, 0);
  assert.deepEqual(store.listSnapshots(998), []);
});

test('removeProjectHistory rifiuta base vuota e identificativi non numerici', () => {
  const { removeProjectHistory } = require('../server/history-store-fs.js');
  assert.equal(removeProjectHistory('', 1), false);
  assert.equal(removeProjectHistory(path.join(os.tmpdir(), 'history-test'), '../1'), false);
});

test('una riga corrotta nel JSONL viene saltata, non rompe la lettura', () => {
  const { store, baseDir } = freshStore();
  const dir = path.join(baseDir, '5');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'timeline.jsonl'),
    JSON.stringify(entry('2999-01-01 10:00:00', { by: 'ok1' })) + '\n' +
    '{ questo non è json }\n' +
    JSON.stringify(entry('2999-01-01 10:01:00', { by: 'ok2' })) + '\n');
  assert.deepEqual(store.listTimeline(5).map(r => r.by), ['ok1', 'ok2']);
});

test('pruneTimeline on-demand applica la stessa politica dell\'append', () => {
  const { store, baseDir } = freshStore({ timelineCap: 2 });
  // scrive 4 righe "a mano" (bypassando l'append) poi pota
  const dir = path.join(baseDir, '6');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'timeline.jsonl'),
    [0, 1, 2, 3].map(i => JSON.stringify(entry('2999-01-01 10:0' + i + ':00', { by: 'p' + i }))).join('\n') + '\n');
  const left = store.pruneTimeline(6);
  assert.equal(left, 2);
  assert.deepEqual(store.listTimeline(6).map(r => r.by), ['p2', 'p3']);
});

// ── SNAPSHOT completi (Fase 4) ───────────────────────────────────────

test('putSnapshot gzip + getSnapshot round-trip dello stato INTERO', () => {
  const { store } = freshStore();
  const state = { nodes: [{ id: 'n1', name: 'sw', spec: { ports: 24 } }], links: [], filler: 'x'.repeat(6000) };
  const rec = store.putSnapshot(8, { at: '2999-01-01 10:00:00', by: 'me', reason: 'manual' }, state);
  assert.ok(rec.id, 'ritorna un id');
  assert.ok(rec.sizeGz > 0 && rec.sizeGz < 6000, 'il gzip è più piccolo dell\'originale (~6 KB filler)');
  assert.deepEqual(store.getSnapshot(8, rec.id), state, 'lo stato torna byte-identico dopo gunzip');
});

test('getSnapshot di un id inesistente → null (nessun crash)', () => {
  const { store } = freshStore();
  assert.equal(store.getSnapshot(8, 'nope'), null);
});

// Gruppo G (smoke 06/09): :sid arriva grezzo dall'URL. Gli id sono sempre
// numerici; un id con separatori o «..» non deve poter leggere fuori da snapshots/.
test('getSnapshot valida l\'id: solo numerico; traversal/formati strani → null', () => {
  const { store, baseDir } = freshStore();
  const rec = store.putSnapshot(8, { at: '2999-01-01 10:00:00', by: 'me' }, { nodes: [{ id: 'x' }] });
  assert.ok(rec.id && /^\d+$/.test(rec.id));
  // un file .json.gz fuori dalla cartella snapshots/ del progetto: NON deve essere raggiungibile via :sid
  const outside = path.join(baseDir, 'segreto.json.gz');
  fs.writeFileSync(outside, require('node:zlib').gzipSync(Buffer.from(JSON.stringify({ rubato: true }))));
  for (const bad of ['../segreto', '..\\segreto', '8/../../segreto', 'abc', '1.5', '-1', '', '../../etc/passwd']) {
    assert.equal(store.getSnapshot(8, bad), null, JSON.stringify(bad));
  }
  assert.deepEqual(store.getSnapshot(8, rec.id), { nodes: [{ id: 'x' }] }, 'l\'id numerico legittimo funziona ancora');
});

test('listSnapshots elenca i meta e ignora i record col blob mancante', () => {
  const { store, baseDir } = freshStore();
  const a = store.putSnapshot(9, { at: '2999-01-01 10:00:00', by: 'me' }, { nodes: [] });
  const b = store.putSnapshot(9, { at: '2999-01-01 10:01:00', by: 'me' }, { nodes: [] });
  fs.unlinkSync(path.join(baseDir, '9', 'snapshots', a.id + '.json.gz'));   // blob sparito → fuori lista
  assert.deepEqual(store.listSnapshots(9).map(m => m.id), [b.id]);
});

test('assottigliamento: <48h tutte · 7g una/ora · 90g una/giorno · 1 anno una/settimana · oltre una/mese', () => {
  const { store, baseDir } = freshStore();
  const now = Date.UTC(2026, 7, 10, 0, 0, 0);   // 2026-08-10 00:00 UTC: i timbri del server sono UTC
  seedSnaps(baseDir, 3, [
    { id: 'keepA',   at: '2026-08-09 12:00:00' },   // <48h → tenuta
    { id: 'keepB',   at: '2026-08-09 18:00:00' },   // <48h → tenuta
    { id: 'hourOld', at: '2026-08-06 10:00:00' },   // stessa ora di hourNew, più vecchia → via
    { id: 'hourNew', at: '2026-08-06 10:30:00' },   // vince il bucket ora → tenuta
    { id: 'hour2',   at: '2026-08-06 11:00:00' },   // altra ora → tenuta
    { id: 'dayOld',  at: '2026-07-25 09:00:00' },   // stesso giorno di dayNew → via
    { id: 'dayNew',  at: '2026-07-25 20:00:00' },   // vince il bucket giorno → tenuta
    { id: 'weekOld', at: '2026-04-06 08:00:00' },   // 126 giorni: stessa settimana (lun 6/4) di weekNew → via
    { id: 'weekNew', at: '2026-04-09 08:00:00' },   // vince il bucket settimana → tenuta
    { id: 'monthOld', at: '2025-03-02 08:00:00' },  // oltre un anno: stesso mese di monthNew → via
    { id: 'monthNew', at: '2025-03-20 08:00:00' },  // vince il bucket mese → tenuta
    { id: 'monthOth', at: '2025-02-10 08:00:00' },  // un altro mese, ancora più vecchio → TENUTA (la storia si dirada, non finisce)
  ]);
  store.pruneSnapshots(3, { now });
  assert.deepEqual(store.listSnapshots(3).map(m => m.id).sort(),
    ['dayNew', 'hour2', 'hourNew', 'keepA', 'keepB', 'monthNew', 'monthOth', 'weekNew'].sort());
  assert.ok(!fs.existsSync(path.join(baseDir, '3', 'snapshots', 'monthOld.json.gz')), 'blob perdente eliminato dal disco');
  assert.ok(!fs.existsSync(path.join(baseDir, '3', 'snapshots', 'hourOld.json.gz')), 'blob perdente eliminato dal disco');
  assert.ok(fs.existsSync(path.join(baseDir, '3', 'snapshots', 'monthOth.json.gz')), 'una fotografia di oltre un anno fa NON si butta');
});

test('⚠️ il tetto sulle fotografie non anticipa le finestre della conservazione', () => {
  const { SNAPSHOT_CAP } = require('../server/history-store-fs.js');
  const { snapWorstCase } = require('../lib/snapshot-retention.js');
  assert.ok(SNAPSHOT_CAP >= snapWorstCase(),
    `tetto ${SNAPSHOT_CAP} < ${snapWorstCase()} fotografie nel caso peggiore: il tetto diventerebbe la regola vera e le finestre una promessa`);
});

// ── i CONTEGGI nel record (la curva della Time Machine non apre ogni blob) ──────────────────────────
// Il record e' piatto e di scalari: e' la forma che un backend SQLite avrebbe come riga. Il test parla all'interfaccia.
test('putSnapshot scrive nodi e cavi nel record, e listSnapshots li restituisce', () => {
  const { store } = freshStore();
  const rec = store.putSnapshot(11, { at: '2999-01-01 10:00:00', by: 'me', reason: 'save' }, { nodes: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], links: [{ src: 'a-1', dst: 'b-1' }] });
  assert.equal(rec.nodes, 3);
  assert.equal(rec.links, 1);
  const [m] = store.listSnapshots(11);
  assert.deepEqual(Object.keys(m).sort(), ['at', 'by', 'id', 'idTop', 'label', 'links', 'nodes', 'reason', 'sizeGz'], 'riga piatta, solo scalari');
  for (const k of Object.keys(m)) assert.notEqual(typeof m[k], 'object', k + ' non e\' un oggetto');
  assert.equal(m.nodes, 3);
});

test('listSnapshots({ withCounts }) dà i conteggi alle fotografie nate prima, UNA volta, senza toccare le altre', () => {
  const { store, baseDir } = freshStore();
  const vecchia = store.putSnapshot(12, { at: '2999-01-01 10:00:00', by: 'me' }, { nodes: [{ id: 'a' }, { id: 'b' }], links: [] });
  const nuova = store.putSnapshot(12, { at: '2999-01-01 10:05:00', by: 'me' }, { nodes: [{ id: 'a' }], links: [{ src: 'x', dst: 'y' }, { src: 'z', dst: 'w' }] });
  // si riporta l'indice a com'era PRIMA dei conteggi (una fotografia dei tempi della 2.17)
  const idx = path.join(baseDir, '12', 'snapshots.jsonl');
  const righe = fs.readFileSync(idx, 'utf8').trim().split('\n').map(JSON.parse);
  righe[0] = Object.assign({}, righe[0]); delete righe[0].nodes; delete righe[0].links;
  fs.writeFileSync(idx, righe.map(r => JSON.stringify(r)).join('\n') + '\n');
  assert.equal(store.listSnapshots(12)[0].nodes, undefined, 'senza la richiesta, l\'elenco non lavora');
  const l = store.listSnapshots(12, { withCounts: true });
  assert.deepEqual([l[0].id, l[0].nodes, l[0].links], [vecchia.id, 2, 0], 'la vecchia riceve i suoi conteggi, letti dal blob');
  assert.deepEqual([l[1].id, l[1].nodes, l[1].links], [nuova.id, 1, 2], 'la nuova resta com\'era');
  const sulDisco = fs.readFileSync(idx, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(sulDisco[0].nodes, 2, 'e il numero e\' scritto nell\'indice: la prossima volta non si riapre il blob');
});

test('listSnapshots({ withCounts }) con un blob illeggibile non crolla e non inventa un numero', () => {
  const { store, baseDir } = freshStore();
  const r = store.putSnapshot(13, { at: '2999-01-01 10:00:00', by: 'me' }, { nodes: [{ id: 'a' }], links: [] });
  fs.writeFileSync(path.join(baseDir, '13', 'snapshots', r.id + '.json.gz'), 'non e\' gzip');
  const idx = path.join(baseDir, '13', 'snapshots.jsonl');
  const m = JSON.parse(fs.readFileSync(idx, 'utf8').trim()); delete m.nodes; delete m.links;
  fs.writeFileSync(idx, JSON.stringify(m) + '\n');
  const l = store.listSnapshots(13, { withCounts: true });
  assert.equal(l.length, 1);
  assert.equal(l[0].nodes, undefined, 'niente numero inventato');
});

test('cap: oltre il tetto restano le più recenti; le etichettate sono ESENTI', () => {
  const { store, baseDir } = freshStore({ snapshotCap: 3 });
  const now = Date.UTC(2026, 7, 10, 0, 0, 0);
  seedSnaps(baseDir, 4, [
    { id: 'lab', at: '2026-01-01 00:00:00', label: 'milestone' },   // vecchia + etichettata → SEMPRE tenuta
    { id: 'r1',  at: '2026-08-09 10:00:00' },
    { id: 'r2',  at: '2026-08-09 11:00:00' },
    { id: 'r3',  at: '2026-08-09 12:00:00' },
    { id: 'r4',  at: '2026-08-09 13:00:00' },
    { id: 'r5',  at: '2026-08-09 14:00:00' },
  ]);
  store.pruneSnapshots(4, { now });
  // cap 3, 'lab' esente occupa 1 del tetto → allow 2 non-etichettate più recenti = r4, r5
  assert.deepEqual(store.listSnapshots(4).map(m => m.id).sort(), ['lab', 'r4', 'r5'].sort());
});

// ── PRESENZA corrente (chi c'è / chi non c'è) ────────────────────────────────
// Sta nello storico perché è una MISURA, non una modifica al documento: si salva
// da sé, senza aspettare che l'utente prema Salva.
test('presenza: round-trip, sovrascrittura e assenza del file', () => {
  const { store, baseDir } = freshStore();
  assert.equal(store.readPresence(7), null, 'mai letta = nessuna presenza, non un errore');

  const rec = store.savePresence(7, { nodes: { pc7: { status: 'absent', absentEvidence: true } } });
  assert.ok(Date.parse(rec.at), 'l\'istante lo fissa il server');
  const back = store.readPresence(7);
  assert.equal(back.nodes.pc7.status, 'absent');
  assert.equal(back.at, rec.at);

  // Esiste UNA presenza corrente: la nuova sostituisce, non si accoda.
  store.savePresence(7, { nodes: { pc7: { status: 'proven' } } });
  const after = store.readPresence(7);
  assert.equal(after.nodes.pc7.status, 'proven');
  assert.equal(Object.keys(after.nodes).length, 1);

  assert.equal(fs.existsSync(path.join(baseDir, '7', 'presence.json')), true);
  assert.equal(store.readPresence(8), null, 'progetti diversi non si mescolano');
});

test('presenza: cancellare il progetto porta via anche la sua presenza', () => {
  const { store, baseDir } = freshStore();
  store.savePresence(3, { nodes: { a: { status: 'proven' } } });
  store.removeProject(3);
  assert.equal(store.readPresence(3), null);
  assert.equal(fs.existsSync(path.join(baseDir, '3')), false);
});

// ── il CESTINO della finestra Storia: azzerare una lista ────────────────────────────────────────────────────────────────────────────
// Ognuna elimina SOLO la sua lista, di QUEL progetto, e ritorna quante voci c'erano. Il contratto vale per ogni archivio (anche SQLite).
test('clearTimeline: elimina le righe di quel progetto, ritorna quante erano, tocca solo la timeline', () => {
  const { store, baseDir } = freshStore();
  store.appendTimeline(1, entry('2026-01-01 10:00:00')); store.appendTimeline(1, entry('2026-01-02 10:00:00')); store.appendTimeline(2, entry('2026-01-01 10:00:00'));
  store.savePresence(1, { nodes: { a: { status: 'proven' } } });
  assert.equal(store.clearTimeline(1), 2);
  assert.deepEqual(store.listTimeline(1), []);
  assert.equal(store.listTimeline(2).length, 1, 'un altro progetto non si tocca');
  assert.ok(store.readPresence(1), 'la presenza dello stesso progetto nemmeno');
  assert.equal(store.clearTimeline(1), 0, 'idempotente: su una timeline gia vuota ritorna 0');
  assert.equal(fs.existsSync(path.join(baseDir, '1', 'timeline.jsonl')), false);
});

test('clearSnapshots: elimina indice E blob, anche quelli con nome e gli orfani; ritorna quante erano; tocca solo le fotografie', () => {
  const { store, baseDir } = freshStore();
  seedSnaps(baseDir, 1, [{ id: 1700000000000, at: '2026-01-01 10:00:00' }, { id: 1700000001000, at: '2026-01-02 10:00:00', label: 'Prima del cambio' }]);
  seedSnaps(baseDir, 2, [{ id: 1700000002000, at: '2026-01-03 10:00:00' }]);
  fs.writeFileSync(path.join(baseDir, '1', 'snapshots', '1700000009999.json.gz'), '');     // un blob orfano (nessuna riga nell indice)
  fs.writeFileSync(path.join(baseDir, '1', 'snapshots', 'note.txt'), 'non e una fotografia');
  store.appendTimeline(1, entry('2026-01-01 10:00:00'));
  assert.equal(store.clearSnapshots(1), 2, 'due righe nell indice (con nome comprese)');
  assert.deepEqual(store.listSnapshots(1), []);
  assert.deepEqual(fs.readdirSync(path.join(baseDir, '1', 'snapshots')), ['note.txt'], 'via ogni <cifre>.json.gz, anche l orfano; un file che non e una fotografia resta');
  assert.equal(fs.existsSync(path.join(baseDir, '1', 'snapshots.jsonl')), false, 'e l indice');
  assert.equal(store.listSnapshots(2).length, 1, 'un altro progetto non si tocca');
  assert.equal(store.listTimeline(1).length, 1, 'la timeline dello stesso progetto nemmeno');
  assert.equal(store.clearSnapshots(1), 0, 'idempotente');
  assert.equal(store.clearSnapshots(99), 0, 'un progetto senza storico: niente da eliminare, nessun errore');
});

test('clearAudit: elimina il giornale, ritorna quante voci c era, tocca solo il giornale', () => {
  const { store, baseDir } = freshStore();
  store.saveAudit(1, { entries: [{ ts: 'a', user: 'u', action: 'device-add' }, { ts: 'b', user: 'u', action: 'device-remove' }] });
  store.saveAudit(2, { entries: [{ ts: 'a', user: 'u', action: 'device-add' }] });
  store.savePresence(1, { nodes: {} });
  assert.equal(store.clearAudit(1), 2);
  assert.equal(store.readAudit(1), null);
  assert.equal(store.readAudit(2).entries.length, 1, 'un altro progetto non si tocca');
  assert.ok(store.readPresence(1), 'la presenza dello stesso progetto nemmeno');
  assert.equal(store.clearAudit(1), 0, 'idempotente');
  // Un progetto senza cartella di storico: niente da eliminare, nessun errore, e la cartella non nasce. (Prima qui si scriveva un FILE
  // `3` al posto della cartella: su Windows `rmSync(..., { force: true })` lo legge come «non esiste», su Linux risponde ENOTDIR, che
  // `force` non copre — la CI della 2.18.0 era rossa su Node 22 solo per questo. Lo stato che il test voleva provare è l'assenza.)
  assert.equal(store.clearAudit(3), 0);
  assert.equal(fs.existsSync(path.join(baseDir, '3')), false, 'azzerare non crea la cartella di un progetto');
});

// ── Windows: rename sopra un file che un altro handle tiene aperto (EPERM/EBUSY/EACCES) e' un istante, non per sempre ─────────────────────────
function conRenameCheFallisce(codici, fn) {
  const reale = fs.renameSync;
  let chiamate = 0;
  fs.renameSync = (a, b) => { chiamate++; const c = codici[chiamate - 1]; if (c) { const e = new Error(c + ': simulato'); e.code = c; throw e; } return reale(a, b); };
  try { fn(); } finally { fs.renameSync = reale; }
  return chiamate;
}
test('scrittura atomica: un EPERM/EBUSY/EACCES transitorio si RIPROVA e la fotografia non si perde', () => {
  for (const codice of ['EPERM', 'EBUSY', 'EACCES']) {
    const { store } = freshStore();
    const n = conRenameCheFallisce([codice, codice], () => { store.saveHealth(1, { nodes: { a: 1 } }); });
    assert.equal(n, 3, codice + ': due fallimenti, poi il terzo tentativo riesce');
    assert.deepEqual(store.readHealth(1).nodes, { a: 1 }, codice + ': il dato e arrivato');
  }
});
test('scrittura atomica: i tentativi sono LIMITATI, e un errore vero (ENOENT, ENOSPC) esce subito senza riprovare', () => {
  const { store } = freshStore();
  let err = null;
  try { conRenameCheFallisce(Array(50).fill('EPERM'), () => { store.saveHealth(1, { nodes: {} }); }); } catch (e) { err = e; }
  assert.ok(err && err.code === 'EPERM', 'dopo i tentativi l errore esce, non si nasconde');
  const sorgente = fs.readFileSync(path.join(__dirname, '..', 'server', 'history-store-fs.js'), 'utf8');
  assert.match(sorgente, /const RENAME_RETRIES = 6;/);
  for (const codice of ['ENOENT', 'ENOSPC']) {
    const { store: s2 } = freshStore();
    let chiamate = 0, e2 = null;
    const reale = fs.renameSync;
    fs.renameSync = () => { chiamate++; const e = new Error(codice); e.code = codice; throw e; };
    try { s2.saveHealth(1, { nodes: {} }); } catch (e) { e2 = e; } finally { fs.renameSync = reale; }
    assert.ok(e2 && e2.code === codice && chiamate === 1, codice + ': un solo tentativo, nessuna attesa inutile (' + chiamate + ')');
  }
});

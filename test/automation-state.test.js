'use strict';
// ============================================================
// Giro automatico sul server: il MODELLO di config, stato e coda (lib/automation-state.js, puro)
// ============================================================
// Regole che questi test fissano (piano `_local/notes/PIANO_automazione-server_2026-12-18.md`, §1 e §6):
//   V4  un giro fallito, saltato o interrotto si dice SEMPRE: ogni uscita lascia una riga con un esito e un motivo;
//   V6  nessuna password/community/token in stato, coda o motivi;
//   manual-first: la coda tiene PROPOSTE, mai un documento; una proposta rifiutata non rispunta; una superata si dice.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const A = require('../lib/automation-state');

const T0 = Date.UTC(2026, 11, 18, 10, 0, 0);
const MIN = 60000;

// ── config ──────────────────────────────────────────────────
test('config: di default e\' SPENTA, sul server, ogni 6 ore, senza fasce', () => {
  assert.deepEqual(A.defaultConfig(), { enabled: false, where: 'server', intervalMin: 360, windows: [] });
});

test('config: si accettano solo gli intervalli noti (1, 6, 12, 24 ore) e i valori del giusto tipo', () => {
  assert.equal(A.validateConfig({ enabled: true, intervalMin: 720 }).ok, true);
  for (const bad of [{ intervalMin: 7 }, { intervalMin: '60' }, { intervalMin: 5 }, { enabled: 'yes' }, { where: 'cloud' }]) {
    const r = A.validateConfig(bad);
    assert.equal(r.ok, false, JSON.stringify(bad));
    assert.ok(r.problems.length >= 1);
  }
  const part = A.validateConfig({ enabled: true });
  assert.equal(part.config.intervalMin, 360, 'il campo che manca prende il valore di prima, non uno inventato');
});

test('config: le fasce hanno giorni 0-6 senza doppioni e ore HH:MM; una fascia puo\' attraversare la mezzanotte; al massimo 7', () => {
  const ok = A.validateConfig({ windows: [{ days: [1, 2, 3, 4, 5], from: '22:00', to: '06:00' }] });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.config.windows[0], { days: [1, 2, 3, 4, 5], from: '22:00', to: '06:00' });
  assert.deepEqual(A.validateConfig({ windows: [{ days: [3, 1, 1], from: '01:00', to: '05:00' }] }).config.windows[0].days, [1, 3]);
  const bads = [
    { days: [7], from: '01:00', to: '02:00' }, { days: [], from: '01:00', to: '02:00' }, { days: [1], from: '25:00', to: '02:00' },
    { days: [1], from: '1:00', to: '02:00' }, { days: [1], from: '01:00', to: '01:00' }, { days: ['1'], from: '01:00', to: '02:00' }, 'x',
  ];
  for (const w of bads) assert.equal(A.validateConfig({ windows: [w] }).ok, false, JSON.stringify(w));
  const eight = Array.from({ length: 8 }, () => ({ days: [1], from: '01:00', to: '02:00' }));
  assert.equal(A.validateConfig({ windows: eight }).ok, false);
});

test('config: le chiavi sconosciute si scartano (niente campi arbitrari nel file)', () => {
  const r = A.validateConfig({ enabled: true, integration: { community: 'x' }, extra: 1 });
  assert.deepEqual(Object.keys(r.config).sort(), ['enabled', 'intervalMin', 'where', 'windows']);
});

// ── stato: ogni uscita lascia una riga ──────────────────────
test('stato: un giro riuscito lascia una riga ok e azzera i fallimenti di fila', () => {
  let s = A.emptyState();
  s = A.skipRun(s, { id: 'r0', trigger: 'schedule', reason: 'outside-window', now: T0 - MIN });
  ({ state: s } = A.beginRun(s, { id: 'r1', trigger: 'manual', now: T0 }));
  assert.equal(s.running.id, 'r1');
  s = A.finishRun(s, { id: 'r1', outcome: 'ok', counts: { targets: 12, reached: 11 }, now: T0 + 5000 });
  assert.equal(s.running, null);
  assert.equal(s.lastRun.outcome, 'ok');
  assert.equal(s.lastRun.endedAt, T0 + 5000);
  assert.deepEqual(s.lastRun.counts, { targets: 12, reached: 11 });
  assert.equal(s.consecutiveFailures, 0);
  assert.equal(s.history.length, 2);
});

test('stato: ogni via d\'uscita lascia una riga con un motivo che il modello conosce', () => {
  for (const reason of ['busy-manual', 'outside-window', 'previous-running', 'no-targets', 'project-unreadable', 'project-deleted', 'server-was-off', 'disabled-by-env']) {
    const s = A.skipRun(A.emptyState(), { id: 'x', trigger: 'schedule', reason, now: T0 });
    assert.equal(s.lastRun.outcome, 'skipped');
    assert.equal(s.lastRun.reason, reason);
  }
  assert.throws(() => A.skipRun(A.emptyState(), { id: 'x', trigger: 'schedule', reason: 'boh', now: T0 }), /motivo/i);
  assert.throws(() => A.finishRun(A.beginRun(A.emptyState(), { id: 'x', trigger: 'manual', now: T0 }).state, { id: 'x', outcome: 'bene', now: T0 }), /esito/i);
});

test('stato: un secondo giro mentre uno e\' in corso NON parte, ma lascia la sua riga «saltato: previous-running»', () => {
  let s = A.beginRun(A.emptyState(), { id: 'a', trigger: 'schedule', now: T0 }).state;
  const r = A.beginRun(s, { id: 'b', trigger: 'schedule', now: T0 + MIN });
  assert.equal(r.started, false);
  assert.equal(r.state.running.id, 'a', 'quello in corso resta');
  assert.equal(r.state.lastRun.reason, 'previous-running');
  assert.equal(r.state.lastRun.outcome, 'skipped');
});

test('stato: i fallimenti di fila si contano (i «saltati» non li azzerano ne\' li aumentano)', () => {
  let s = A.emptyState();
  for (let i = 0; i < 3; i++) {
    s = A.beginRun(s, { id: 'f' + i, trigger: 'schedule', now: T0 + i * MIN }).state;
    s = A.finishRun(s, { id: 'f' + i, outcome: 'failed', reason: 'error', now: T0 + i * MIN + 1 });
  }
  assert.equal(s.consecutiveFailures, 3);
  s = A.skipRun(s, { id: 's', trigger: 'schedule', reason: 'outside-window', now: T0 + 9 * MIN });
  assert.equal(s.consecutiveFailures, 3);
  s = A.beginRun(s, { id: 'p', trigger: 'manual', now: T0 + 10 * MIN }).state;
  s = A.finishRun(s, { id: 'p', outcome: 'partial', reason: 'some-unreachable', now: T0 + 11 * MIN });
  assert.equal(s.consecutiveFailures, 0, 'un giro parziale e\' comunque un giro che ha lavorato');
});

test('stato: all\'avvio un giro rimasto «in corso» si chiude come INTERROTTO (mai «in corso» per sempre)', () => {
  let s = A.beginRun(A.emptyState(), { id: 'a', trigger: 'schedule', now: T0 }).state;
  const r = A.recoverInterrupted(s, { now: T0 + 90 * MIN, reason: 'interrupted' });
  assert.equal(r.running, null);
  assert.equal(r.lastRun.outcome, 'failed');
  assert.equal(r.lastRun.reason, 'interrupted');
  assert.equal(r.lastRun.startedAt, T0);
  assert.equal(r.lastRun.endedAt, T0 + 90 * MIN);
  assert.equal(r.consecutiveFailures, 1);
  assert.equal(A.recoverInterrupted(r, { now: T0 + 91 * MIN, reason: 'interrupted' }), r, 'senza giro in corso non cambia niente');
  assert.equal(A.recoverInterrupted(s, { now: T0, reason: 'stopped' }).lastRun.reason, 'stopped');
});

test('stato: la storia tiene gli ultimi 50 giri; i giri mancati si registrano (server spento)', () => {
  let s = A.emptyState();
  for (let i = 0; i < 60; i++) s = A.skipRun(s, { id: 'k' + i, trigger: 'schedule', reason: 'outside-window', now: T0 + i });
  assert.equal(s.history.length, 50);
  assert.equal(s.history[49].id, 'k59');
  s = A.noteMissed(s, { from: T0, to: T0 + 5 * 3600e3 });
  assert.deepEqual(s.missed[0], { from: T0, to: T0 + 5 * 3600e3 });
});

test('stato: le funzioni sono PURE (non mutano l\'ingresso) e `rev` sale a ogni cambio', () => {
  const s0 = A.emptyState();
  const snap = JSON.stringify(s0);
  const s1 = A.skipRun(s0, { id: 'a', trigger: 'schedule', reason: 'no-targets', now: T0 });
  assert.equal(JSON.stringify(s0), snap);
  assert.equal(s1.rev, s0.rev + 1);
});

test('V6: in stato e motivi non entra nessun segreto del progetto, ne\' nel dettaglio ne\' nei conteggi', () => {
  const secrets = ['CANARINO-NON-USCIRE', 'v3-PASS-CANARINO'];
  let s = A.beginRun(A.emptyState(), { id: 'a', trigger: 'manual', now: T0 }).state;
  s = A.finishRun(s, {
    id: 'a', outcome: 'failed', reason: 'error', now: T0 + 1, secrets,
    detail: 'timeout su 10.0.0.5 con community=CANARINO-NON-USCIRE e v3-PASS-CANARINO\nriga 2',
    counts: { targets: 3, 'community': 'CANARINO-NON-USCIRE', nested: { a: 1 } },
    steps: [{ step: 'reach', ok: false, ms: 12, note: 'usa CANARINO-NON-USCIRE' }, { step: 'hack', ok: true, ms: 1 }],
  });
  const dump = JSON.stringify(s);
  for (const x of secrets) assert.ok(!dump.includes(x), 'trapelato: ' + x);
  assert.ok(!dump.includes('\n'), 'niente a capo nel dettaglio');
  assert.deepEqual(s.lastRun.counts, { targets: 3 }, 'solo numeri');
  assert.deepEqual(s.lastRun.steps.map(x => x.step), ['reach'], 'solo i passi che il modello conosce');
});

// ── coda ────────────────────────────────────────────────────
const prop = (over) => Object.assign({
  kind: 'ipChanged', key: 'ip:aa:bb:cc:dd:ee:01:10.0.0.9', nodeId: 'sw1', label: 'SW-1', summary: '10.0.0.5 → 10.0.0.9',
  patch: { oldIp: '10.0.0.5', newIp: '10.0.0.9', mac: 'aa:bb:cc:dd:ee:01' }, precondition: { nodeId: 'sw1', ip: '10.0.0.5' },
  basis: { etag: 'W/"1-2"', readAt: T0 }, preauthorized: false,
}, over || {});

test('coda: una proposta nuova entra come «new», con id e date; rivista dal giro dopo non si duplica', () => {
  let q = A.emptyQueue();
  let r = A.mergeProposals(q, [prop()], { now: T0, runId: 'r1', complete: true });
  assert.equal(r.added, 1);
  assert.equal(r.queue.items.length, 1);
  const it = r.queue.items[0];
  assert.equal(it.status, 'new'); assert.equal(it.createdAt, T0); assert.equal(it.runId, 'r1'); assert.ok(it.id);
  r = A.mergeProposals(r.queue, [prop()], { now: T0 + 6 * 3600e3, runId: 'r2', complete: true });
  assert.equal(r.added, 0); assert.equal(r.queue.items.length, 1);
  assert.equal(r.queue.items[0].id, it.id, 'stessa proposta, stesso id');
  assert.equal(r.queue.items[0].lastSeenAt, T0 + 6 * 3600e3);
});

test('coda: una proposta che il giro completo non vede piu\' diventa «stale» (superata), e si dice perche\'', () => {
  let r = A.mergeProposals(A.emptyQueue(), [prop()], { now: T0, runId: 'r1', complete: true });
  r = A.mergeProposals(r.queue, [], { now: T0 + 3600e3, runId: 'r2', complete: true });
  assert.equal(r.queue.items[0].status, 'stale');
  assert.equal(r.queue.items[0].staleReason, 'gone');
  const parz = A.mergeProposals(A.mergeProposals(A.emptyQueue(), [prop()], { now: T0, runId: 'r1', complete: true }).queue, [], { now: T0 + 1, runId: 'r2', complete: false });
  assert.equal(parz.queue.items[0].status, 'new', 'un giro parziale non puo\' dire «sparita»');
});

test('coda: scade dopo 30 giorni; le risolte si tengono 30 giorni e poi se ne vanno', () => {
  let r = A.mergeProposals(A.emptyQueue(), [prop()], { now: T0, runId: 'r1', complete: false });
  r = A.mergeProposals(r.queue, [prop()], { now: T0 + 31 * 86400e3, runId: 'r9', complete: false });
  assert.equal(r.queue.items[0].status === 'stale' || r.queue.items.length === 2, true);
  const old = r.queue.items.find(i => i.status === 'stale');
  assert.equal(old.staleReason, 'expired');
  const later = A.mergeProposals(r.queue, [], { now: T0 + 70 * 86400e3, runId: 'r10', complete: false });
  assert.ok(!later.queue.items.some(i => i.id === old.id), 'le risolte vecchie si tolgono');
});

test('coda: approvare/rifiutare e\' una transizione sola da «new»; il resto si rifiuta e lo dice', () => {
  const q = A.mergeProposals(A.emptyQueue(), [prop()], { now: T0, runId: 'r1', complete: true }).queue;
  const id = q.items[0].id;
  const ok = A.resolveItem(q, id, { status: 'approved', by: 'mario', now: T0 + 1 });
  assert.equal(ok.ok, true);
  assert.equal(ok.queue.items[0].status, 'approved'); assert.equal(ok.queue.items[0].resolvedBy, 'mario');
  assert.equal(A.resolveItem(ok.queue, id, { status: 'rejected', by: 'x', now: T0 + 2 }).ok, false, 'gia\' risolta');
  assert.equal(A.resolveItem(q, 'nope', { status: 'approved', by: 'x', now: T0 }).error, 'not-found');
  assert.equal(A.resolveItem(q, id, { status: 'new', by: 'x', now: T0 }).error, 'bad-status');
});

test('coda: una proposta RIFIUTATA non rispunta (stessa chiave), e quella gia\' IGNORATA dall\'utente non entra', () => {
  let q = A.mergeProposals(A.emptyQueue(), [prop()], { now: T0, runId: 'r1', complete: true }).queue;
  q = A.resolveItem(q, q.items[0].id, { status: 'rejected', by: 'm', now: T0 + 1 }).queue;
  const r = A.mergeProposals(q, [prop()], { now: T0 + 2, runId: 'r2', complete: true });
  assert.equal(r.added, 0);
  const ign = A.mergeProposals(A.emptyQueue(), [prop()], { now: T0, runId: 'r1', complete: true, ignored: ['ip:aa:bb:cc:dd:ee:01:10.0.0.9'] });
  assert.equal(ign.added, 0);
});

test('coda: «pre-autorizzata» (segui il dispositivo) si tiene come dato della proposta, mai come azione del server', () => {
  const r = A.mergeProposals(A.emptyQueue(), [prop({ preauthorized: true })], { now: T0, runId: 'r1', complete: true });
  assert.equal(r.queue.items[0].preauthorized, true);
  assert.equal(r.queue.items[0].status, 'new', 'il server non approva niente: lo fa il browser');
});

test('V6: la coda scarta le chiavi pericolose a QUALUNQUE profondita\' e i generi di proposta che non conosce', () => {
  const evil = prop({ patch: { oldIp: '1.1.1.1', newIp: '2.2.2.2', community: 'CANARINO-NON-USCIRE', integration: { community: 'CANARINO-NON-USCIRE' } },
    precondition: { nodeId: 'a', ip: '1.1.1.1', v3authPass: 'v3-PASS-CANARINO' }, summary: 'x'.repeat(5000) });
  const r = A.mergeProposals(A.emptyQueue(), [evil, prop({ kind: 'deleteEverything', key: 'k2' })], { now: T0, runId: 'r', complete: true });
  const dump = JSON.stringify(r.queue);
  assert.ok(!dump.includes('CANARINO') && !dump.includes('v3-PASS'), 'segreto in coda');
  assert.equal(r.queue.items.length, 1, 'un genere sconosciuto non entra');
  assert.ok(r.queue.items[0].summary.length <= 200);
  assert.deepEqual(Object.keys(r.queue.items[0].patch).sort(), ['mac', 'newIp', 'oldIp'].filter(k => k in r.queue.items[0].patch).sort());
});

test('la coda ha un tetto (500): una coda che cresce senza fine e\' un guasto che nessuno vede', () => {
  const many = Array.from({ length: 700 }, (_, i) => prop({ key: 'ip:m' + i + ':10.0.0.9', nodeId: 'n' + i }));
  const r = A.mergeProposals(A.emptyQueue(), many, { now: T0, runId: 'r', complete: true });
  assert.equal(r.queue.items.length, 500);
  assert.equal(r.overflow, 200, 'quante non sono entrate: si dice, non si tace');
});

test('isAlarming: fallito e parziale sempre; saltato solo per un PROBLEMA; ok e saltato-per-scelta no', () => {
  assert.equal(A.isAlarming('failed', 'timeout'), true);
  assert.equal(A.isAlarming('partial', 'some-unread'), true);
  for (const r of ['no-targets', 'project-unreadable', 'project-deleted', 'disabled-by-env', 'server-was-off']) assert.equal(A.isAlarming('skipped', r), true, r);
  for (const r of A.CHOICE_SKIPS) assert.equal(A.isAlarming('skipped', r), false, r);
  assert.deepEqual([...A.CHOICE_SKIPS].sort(), ['busy-manual', 'outside-window', 'previous-running']);
  assert.equal(A.isAlarming('ok', ''), false);
});

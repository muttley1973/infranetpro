'use strict';
// ============================================================
// Giro automatico: COSA dice l'indicatore (lib/automation-view.js, puro)
// ============================================================
// La regola dell'onesta' (V4): un giro che non e' andato bene si VEDE, e non si confonde con uno che e' andato bene. Qui si fissa quale
// stato prende il posto dell'altro: in corso > ATTENZIONE (fallito, interrotto, parziale, spento dall'ambiente) > proposte da decidere >
// informazione (saltato per scelta: fuori fascia, lavoro manuale) > ok. Niente testo qui: solo CHIAVI, che la pagina traduce.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const V = require('../lib/automation-view');

const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const run = (outcome, reason, over) => Object.assign({ id: 'r', trigger: 'schedule', startedAt: NOW - 60000, endedAt: NOW - 30000, outcome, reason: reason || '', detail: '', counts: {}, steps: [], basis: {} }, over || {});
const data = (over) => {
  const d = { config: { enabled: true, intervalMin: 360, windows: [] }, state: { running: null, lastRun: null, consecutiveFailures: 0, history: [] },
    queue: { rev: 0, open: 0, total: 0 }, server: { now: NOW, tz: 'UTC', running: false, scheduled: true, nextAt: NOW + 3600e3, nextRuns: [], enabledByEnv: true } };
  for (const [k, v] of Object.entries(over || {})) d[k] = Object.assign({}, d[k], v);
  return d;
};

test('niente da dire: nessun dato, oppure spento e mai girato e senza proposte', () => {
  assert.equal(V.chipModel(null, NOW).kind, 'none');
  assert.equal(V.chipModel(data({ config: { enabled: false } }), NOW).kind, 'none');
});

test('in corso vince su tutto', () => {
  const m = V.chipModel(data({ server: { running: true }, state: { lastRun: run('failed', 'error') }, queue: { open: 3 } }), NOW);
  assert.equal(m.kind, 'running'); assert.equal(m.key, 'auto.chip.running');
});

test('un giro FALLITO, INTERROTTO o PARZIALE e\' ATTENZIONE, col motivo e con l\'ora; vince sulle proposte', () => {
  for (const [o, r] of [['failed', 'error'], ['failed', 'interrupted'], ['failed', 'timeout'], ['failed', 'stopped'], ['partial', 'some-unread']]) {
    const m = V.chipModel(data({ state: { lastRun: run(o, r) }, queue: { open: 2 } }), NOW);
    assert.equal(m.kind, 'attention', o + '/' + r);
    assert.equal(m.key, 'auto.chip.failed');
    assert.equal(m.vars.reasonKey, 'auto.reason.' + r);
    assert.equal(m.vars.at, NOW - 30000);
  }
});

test('un saltato che e\' un PROBLEMA e\' attenzione; uno che e\' una SCELTA (fuori fascia, lavoro manuale, un altro giro) e\' solo informazione', () => {
  for (const r of ['no-targets', 'project-unreadable', 'project-deleted', 'disabled-by-env', 'server-was-off']) {
    assert.equal(V.chipModel(data({ state: { lastRun: run('skipped', r) } }), NOW).kind, 'attention', r);
  }
  for (const r of ['outside-window', 'busy-manual', 'previous-running']) {
    const m = V.chipModel(data({ state: { lastRun: run('skipped', r) } }), NOW);
    assert.equal(m.kind, 'info', r); assert.equal(m.key, 'auto.chip.skipped'); assert.equal(m.vars.reasonKey, 'auto.reason.' + r);
  }
});

test('acceso nel progetto ma SPENTO dal server (INFRANET_AUTOMATION=0): e\' attenzione anche se non ha mai girato', () => {
  const m = V.chipModel(data({ server: { enabledByEnv: false } }), NOW);
  assert.equal(m.kind, 'attention'); assert.equal(m.key, 'auto.chip.envOff');
});

test('fallimenti di fila: il numero si vede', () => {
  const m = V.chipModel(data({ state: { lastRun: run('failed', 'error'), consecutiveFailures: 3 } }), NOW);
  assert.equal(m.vars.streak, 3);
});

test('proposte da decidere: contate; dopo un giro ok e prima di un\'informazione', () => {
  const m = V.chipModel(data({ state: { lastRun: run('ok') }, queue: { open: 2 } }), NOW);
  assert.equal(m.kind, 'proposals'); assert.equal(m.key, 'auto.chip.proposals'); assert.equal(m.vars.n, 2);
  const i = V.chipModel(data({ state: { lastRun: run('skipped', 'outside-window') }, queue: { open: 1 } }), NOW);
  assert.equal(i.kind, 'proposals');
});

test('ok: dice quando e\' girato e quando girera\' (se e\' pianificato)', () => {
  const m = V.chipModel(data({ state: { lastRun: run('ok') } }), NOW);
  assert.equal(m.kind, 'ok'); assert.equal(m.key, 'auto.chip.ok');
  assert.equal(m.vars.at, NOW - 30000); assert.equal(m.vars.nextAt, NOW + 3600e3);
});

test('un giro fatto a mano con la pianificazione spenta si vede lo stesso (senza «prossimo»)', () => {
  const m = V.chipModel(data({ config: { enabled: false }, state: { lastRun: run('ok', '', { trigger: 'manual' }) }, server: { scheduled: false, nextAt: null } }), NOW);
  assert.equal(m.kind, 'ok'); assert.equal(m.vars.nextAt, null);
});

test('ogni esito e ogni motivo che il modello conosce ha una chiave di testo (nessun motivo resta senza parole)', () => {
  const A = require('../lib/automation-state');
  const keys = V.reasonKeys();
  for (const r of [...A.SKIP_REASONS, ...A.FAIL_REASONS, ...A.PARTIAL_REASONS]) assert.ok(keys.includes('auto.reason.' + r), r);
});

// ── Il giro e' SPENTO: il chip non resta sull'ultimo esito per sempre (segnalato il 18/12/2026) ───────────────────────
// Prima, con il giro spento ma un ultimo giro nello stato, il chip diceva «Giro ok · 2 h» e il riquadro della Panoramica restava,
// per sempre: spegnere non faceva sparire niente. Restano le proposte da decidere e, per 15 minuti, l'esito di un giro fatto a mano.
test('spento, ultimo giro vecchio: nessun chip (non e\' una notizia)', () => {
  const old = run('ok', '', { trigger: 'scheduled' }); old.endedAt = NOW - 2 * 3600e3;
  assert.equal(V.chipModel(data({ config: { enabled: false }, state: { lastRun: old } }), NOW).kind, 'none');
});

test('spento, ultimo giro fallito ma vecchio: nemmeno l\'allarme resta (l\'hai spento tu)', () => {
  const old = run('failed', 'timeout', { trigger: 'scheduled' }); old.endedAt = NOW - 5 * 3600e3;
  assert.equal(V.chipModel(data({ config: { enabled: false }, state: { lastRun: old } }), NOW).kind, 'none');
});

test('spento, giro a mano di un attimo fa: si vede (e\' la risposta al clic), poi sparisce dopo un quarto d\'ora', () => {
  const man = run('ok', '', { trigger: 'manual' });
  man.endedAt = NOW - 60e3;
  assert.equal(V.chipModel(data({ config: { enabled: false }, state: { lastRun: man } }), NOW).kind, 'ok');
  man.endedAt = NOW - 16 * 60e3;
  assert.equal(V.chipModel(data({ config: { enabled: false }, state: { lastRun: man } }), NOW).kind, 'none');
});

test('spento ma con proposte ancora da decidere: restano in vista', () => {
  const old = run('ok', '', { trigger: 'scheduled' }); old.endedAt = NOW - 2 * 3600e3;
  const m = V.chipModel(data({ config: { enabled: false }, state: { lastRun: old }, queue: { open: 2, total: 2 } }), NOW);
  assert.equal(m.kind, 'proposals'); assert.equal(m.vars.n, 2);
});

test('un giro in corso si vede anche se la pianificazione e\' spenta', () => {
  assert.equal(V.chipModel(data({ config: { enabled: false }, server: { running: true } }), NOW).kind, 'running');
});

test('acceso: l\'ultimo giro resta sul chip come prima', () => {
  const old = run('ok', '', { trigger: 'scheduled' }); old.endedAt = NOW - 2 * 3600e3;
  assert.equal(V.chipModel(data({ state: { lastRun: old } }), NOW).kind, 'ok');
});

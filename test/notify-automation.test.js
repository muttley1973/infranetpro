'use strict';
// ============================================================
// Le notifiche del giro automatico sul server: cosa si dice, a chi, e SOLO quando serve
// ============================================================
//   • proposte nuove → un evento col numero; nessuna proposta nuova → niente;
//   • un giro andato male → un evento; un guasto che DURA non ne fa uno a ogni giro (solo il passaggio «a posto» → «non va»);
//   • niente indirizzi, nomi di apparati o testo libero del server nell'evento (solo numeri, il progetto e un motivo NOTO);
//   • senza `env.notify` (le prove, un server senza coda) il giro va avanti uguale; un avviso che lancia non lo rompe.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-notauto-'));
const PROJECTS = path.join(TMP, 'projects');
fs.mkdirSync(PROJECTS, { recursive: true });
process.env.INFRANET_PROJECTS_DIR = PROJECTS;
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.SESSION_SECRET = 'test';

const R = require('../lib/notify-rules.js');
const { saveProject, loadProject, projectEtag, withProject, HISTORY_DIR } = require('../server/projects-store');
const { createFsHistoryStore } = require('../server/history-store-fs');
const { runPresenceRound } = require('../server/automation/round');

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('automationEvent: proposte con il numero, giro andato male con un motivo noto, il resto niente', () => {
  const p1 = R.automationEvent('proposals', { project: 'Lab', added: 1, at: 5 }, 'it');
  assert.deepEqual([p1.type, p1.severity, p1.title, p1.project, p1.at], ['automation.proposals', 'warn', 'La verifica automatica ha preparato 1 proposta', 'Lab', 5]);
  assert.match(R.automationEvent('proposals', { added: 3 }, 'en').title, /prepared 3 proposals/);
  assert.equal(R.automationEvent('proposals', { added: 0 }, 'it'), null, 'nessuna proposta nuova: niente da dire');
  const f = R.automationEvent('run', { project: 'Lab', outcome: 'failed', reason: 'timeout' }, 'it');
  assert.deepEqual([f.type, f.severity, f.detail], ['automation.failed', 'err', 'la rete non ha risposto in tempo']);
  assert.equal(R.automationEvent('run', { outcome: 'partial', reason: 'some-unread' }, 'en').severity, 'warn');
  assert.equal(R.automationEvent('run', { outcome: 'ok' }, 'it'), null);
  // un motivo che non conosciamo (testo libero del server) NON entra nel messaggio
  assert.equal(R.automationEvent('run', { outcome: 'failed', reason: '10.0.0.5 community=segreto' }, 'it').detail, '');
  assert.equal(R.automationEvent('altro', {}, 'it'), null);
});

test('i due tipi nuovi sono accesi di default, si spengono, e passano dalla coda', () => {
  const r = R.normalizeRules(null);
  assert.equal(r.events['automation.proposals'], true);
  assert.equal(R.normalizeRules({ events: { 'automation.failed': false } }).events['automation.failed'], false);
  const e = R.automationEvent('run', { outcome: 'failed', reason: 'error', project: 'Lab' }, 'it');
  const { queue } = R.enqueue([], e, 9);
  assert.equal(queue.length, 1, 'il tipo esiste: entra in coda');
  assert.equal(R.planDelivery({ rules: { events: { 'automation.failed': false } }, queue, sentAt: [], now: 9, channelEnabled: true }).send, false, 'spento: non si manda');
  assert.equal(R.planDelivery({ rules: {}, queue, sentAt: [], now: 9, channelEnabled: true }).send, true);
});

const store = createFsHistoryStore({ baseDir: HISTORY_DIR });
let pid = 0;
const mk = async (name) => {
  const id = ++pid;
  await saveProject(id, name, { nodes: [{ id: 'pc1', type: 'pc', name: 'PC-1', ip: '10.0.0.50', mac: 'AA:BB:CC:00:00:50' }, { id: 'sw1', type: 'switch', name: 'SW-1', ip: '10.0.0.2', mac: 'AA:BB:CC:00:00:01' }], links: [], ports: {}, ipam: { prefixes: [{ cidr: '10.0.0.0/24' }] } }, '2026-12-18 09:00:00', '2026-12-18 09:00:00');
  return id;
};
let T = Date.UTC(2026, 11, 18, 10, 0, 0);
const mkEnv = (sweep, events, over) => Object.assign({ store, loadProject, projectEtag, withProject, sweep, now: () => (T += 1000), deadlineMs: 2000, notify: (e) => events.push(e), lang: () => 'it' }, over || {});
const alive = (...ips) => Object.fromEntries(ips.map((ip) => [ip, { alive: true, via: 'ping' }]));
const pcMoved = async () => ({ ok: true, results: alive('10.0.0.2'), arpTable: { '10.0.0.2': 'AA:BB:CC:00:00:01', '10.0.0.77': 'AA:BB:CC:00:00:50' } });
const boom = async () => { throw new Error('connessione a 10.0.0.2 con community=SEGRETO rifiutata'); };

test('giro con una proposta nuova: un evento col nome del progetto, senza indirizzi; il giro dopo (stessa proposta) tace', async () => {
  const id = await mk('Sede Roma');
  const ev = [];
  const r1 = await runPresenceRound(mkEnv(pcMoved, ev), { projectId: id, trigger: 'manual' });
  assert.equal(r1.counts.proposals, 1);
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].type, ev[0].project, ev[0].title], ['automation.proposals', 'Sede Roma', 'La verifica automatica ha preparato 1 proposta']);
  assert.ok(!/10\.0\.0|PC-1|SW-1|AA:BB/i.test(JSON.stringify(ev[0])), 'niente indirizzi né nomi di apparati nell\'avviso');
  await runPresenceRound(mkEnv(pcMoved, ev), { projectId: id, trigger: 'manual' });
  assert.equal(ev.length, 1, 'la proposta c\'era già: non è nuova, non si avvisa di nuovo');
});

test('un giro fallito avvisa UNA volta; finché dura non si ripete; dopo un giro buono torna ad avvisare', async () => {
  const id = await mk('Lab');
  const ev = [];
  await runPresenceRound(mkEnv(boom, ev), { projectId: id, trigger: 'schedule' });
  assert.equal(ev.length, 1);
  assert.deepEqual([ev[0].type, ev[0].severity, ev[0].project], ['automation.failed', 'err', 'Lab']);
  assert.ok(!/SEGRETO|10\.0\.0/.test(JSON.stringify(ev[0])), 'il testo dell\'errore (con indirizzi e segreti) non esce nell\'avviso');
  await runPresenceRound(mkEnv(boom, ev), { projectId: id, trigger: 'schedule' });
  await runPresenceRound(mkEnv(boom, ev), { projectId: id, trigger: 'schedule' });
  assert.equal(ev.length, 1, 'il guasto dura: un solo avviso');
  await runPresenceRound(mkEnv(async () => ({ ok: true, results: alive('10.0.0.2', '10.0.0.50'), arpTable: { '10.0.0.2': 'AA:BB:CC:00:00:01', '10.0.0.50': 'AA:BB:CC:00:00:50' } }), ev), { projectId: id, trigger: 'schedule' });
  assert.equal(ev.length, 1, 'un giro buono non avvisa');
  await runPresenceRound(mkEnv(boom, ev), { projectId: id, trigger: 'schedule' });
  assert.equal(ev.length, 2, 'dopo essere tornato a posto, un nuovo guasto avvisa');
});

test('senza env.notify il giro va avanti uguale; un avviso che lancia non lo rompe', async () => {
  const id = await mk('P');
  const e0 = mkEnv(boom, []); delete e0.notify;
  assert.equal((await runPresenceRound(e0, { projectId: id, trigger: 'manual' })).outcome, 'failed');
  const id2 = await mk('Q');
  const e1 = mkEnv(boom, [], { notify: () => { throw new Error('coda piena'); } });
  assert.equal((await runPresenceRound(e1, { projectId: id2, trigger: 'manual' })).outcome, 'failed');
  assert.equal(store.readAutomation(id2, 'state').running, null, 'il giro non resta «in corso»');
});

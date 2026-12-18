'use strict';
// ============================================================
// Il RUNNER del giro automatico (server/automation/index.js): avvio, scadenze, fasce, blocchi, riavvio, chiusura
// ============================================================
// Il giro vero lo prova test/automation-round.test.js; qui si prova CHI lo fa partire e quando, con un orologio finto:
//   V4  ogni giro che non parte lascia la sua riga (fuori fascia, lavoro manuale in corso, un altro giro, spento da INFRANET_AUTOMATION=0);
//   un giro rimasto «in corso» perche' il server si e' fermato si chiude come INTERROTTO all'avvio (e «stopped» alla chiusura ordinata);
//   un giro MANCATO (server spento piu' di un intervallo) si dice e si recupera UNA volta, con un ritardo casuale;
//   un solo giro per volta in tutto il processo (anti-IDS: mai due sweep insieme).
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-runner-'));
const PROJECTS = path.join(TMP, 'projects');
fs.mkdirSync(PROJECTS, { recursive: true });
process.env.INFRANET_PROJECTS_DIR = PROJECTS;
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.SESSION_SECRET = 'test';

const { saveProject, loadProject, projectEtag, withProject, HISTORY_DIR } = require('../server/projects-store');
const { createFsHistoryStore } = require('../server/history-store-fs');
const { createAutomation } = require('../server/automation');
const A = require('../lib/automation-state');

const store = createFsHistoryStore({ baseDir: HISTORY_DIR });
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const MIN = 60000, H = 3600e3;
const T0 = Date.UTC(2026, 11, 14, 10, 0, 0);   // lunedi' 14/12/2026 10:00 UTC

function fakeClock(start) {
  let t = start;
  const timers = new Set();
  const add = (fn, ms, once) => { const h = { fn, ms, at: t + ms, once }; timers.add(h); return h; };
  return {
    now: () => t,
    setInterval: (fn, ms) => add(fn, ms, false), clearInterval: (h) => timers.delete(h),
    setTimeout: (fn, ms) => add(fn, ms, true), clearTimeout: (h) => timers.delete(h),
    async advance(ms) {
      const end = t + ms;
      for (;;) {
        let nxt = null;
        for (const h of timers) if (h.at <= end && (!nxt || h.at < nxt.at)) nxt = h;
        if (!nxt) break;
        t = nxt.at;
        if (nxt.once) timers.delete(nxt); else nxt.at += nxt.ms;
        nxt.fn();
        for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
      }
      t = end;
      for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r));
    },
    pending: () => timers.size,
  };
}

let pid = 100;
const baseState = () => ({
  nodes: [{ id: 'pc1', type: 'pc', name: 'PC-1', ip: '10.0.0.50', mac: 'AA:BB:CC:00:00:50' }],
  links: [], ports: {}, ipam: { prefixes: [{ cidr: '10.0.0.0/24' }] },
});
const mkProject = async () => { const id = ++pid; await saveProject(id, 'P' + id, baseState(), '2026-12-14 09:00:00', '2026-12-14 09:00:00'); return id; };
const cfg = (id, over) => store.saveAutomation(id, 'config', Object.assign(A.defaultConfig(), { enabled: true, intervalMin: 60 }, over || {}));
const st = (id) => store.readAutomation(id, 'state');

function mk(clk, over) {
  const calls = [];
  const e = {
    store, loadProject, projectEtag, withProject, now: clk.now,
    setInterval: clk.setInterval, clearInterval: clk.clearInterval, setTimeout: clk.setTimeout, clearTimeout: clk.clearTimeout,
    sweep: async (ips) => { calls.push(ips.slice()); return { ok: true, results: Object.fromEntries(ips.map(ip => [ip, { alive: true, via: 'ping' }])), arpTable: {} }; },
    listProjectIds: () => [], manualActivity: () => 0, tz: () => 'UTC', enabled: () => true, catchupDelayMs: () => 5000, log: () => {},
  };
  Object.assign(e, over || {});
  return { auto: createAutomation(e), calls, env: e };
}

test('all\'avvio un giro rimasto «in corso» si chiude come INTERROTTO (anche se il progetto non e\' acceso)', async () => {
  const id = await mkProject();
  store.saveAutomation(id, 'state', A.beginRun(A.emptyState(), { id: 'vecchio', trigger: 'schedule', now: T0 - 5 * MIN }).state);
  const clk = fakeClock(T0);
  const { auto } = mk(clk, { listProjectIds: () => [id] });
  await auto.start();
  assert.equal(st(id).running, null);
  assert.equal(st(id).lastRun.outcome, 'failed');
  assert.equal(st(id).lastRun.reason, 'interrupted');
  assert.equal(st(id).consecutiveFailures, 1);
  auto.stop();
});

test('alla scadenza il giro parte, una volta, e dopo un intervallo il prossimo; lo stato dice «schedule»', async () => {
  const id = await mkProject(); cfg(id);
  const clk = fakeClock(T0);
  const { auto, calls } = mk(clk, { listProjectIds: () => [id] });
  await auto.start();
  await clk.advance(59 * MIN);
  assert.equal(calls.length, 0, 'prima della scadenza niente');
  await clk.advance(2 * MIN);
  assert.equal(calls.length, 1);
  assert.equal(st(id).lastRun.trigger, 'schedule');
  assert.equal(st(id).lastRun.outcome, 'ok');
  await clk.advance(60 * MIN);
  assert.equal(calls.length, 2);
  assert.equal(st(id).history.length, 2);
  auto.stop();
});

test('un progetto SPENTO non gira mai', async () => {
  const id = await mkProject(); cfg(id, { enabled: false });
  const clk = fakeClock(T0);
  const { auto, calls } = mk(clk, { listProjectIds: () => [id] });
  await auto.start();
  await clk.advance(5 * H);
  assert.equal(calls.length, 0);
  assert.equal(st(id), null, 'e non lascia nemmeno un file di stato');
  auto.stop();
});

test('FUORI FASCIA: il giro NON parte e lo dice («saltato: outside-window»), una riga per scadenza; in fascia riparte', async () => {
  const id = await mkProject();
  cfg(id, { windows: [{ days: [1, 2, 3, 4, 5], from: '01:00', to: '05:00' }] });   // lunedi' 10:00 e' fuori
  const clk = fakeClock(T0);
  const { auto, calls } = mk(clk, { listProjectIds: () => [id] });
  await auto.start();
  await clk.advance(61 * MIN);                       // 11:01
  assert.equal(calls.length, 0);
  assert.equal(st(id).lastRun.outcome, 'skipped');
  assert.equal(st(id).lastRun.reason, 'outside-window');
  await clk.advance(2 * H);                          // 13:01: un'altra scadenza, un'altra riga
  assert.equal(st(id).history.filter(r => r.reason === 'outside-window').length, 3);
  await clk.advance(12 * H + 5 * MIN);               // martedi' 01:06 — dentro la fascia
  assert.ok(calls.length >= 1, 'in fascia il giro parte');
  assert.equal(st(id).lastRun.outcome, 'ok');
  auto.stop();
});

test('lavoro MANUALE in corso alla scadenza: lo dice una volta («busy-manual») e parte appena si libera', async () => {
  const id = await mkProject(); cfg(id);
  const clk = fakeClock(T0);
  let manuale = 1;
  const { auto, calls } = mk(clk, { listProjectIds: () => [id], manualActivity: () => manuale });
  await auto.start();
  await clk.advance(61 * MIN);
  await clk.advance(5 * MIN);                         // dieci controlli da 30 secondi: sempre occupato
  assert.equal(calls.length, 0);
  assert.equal(st(id).history.filter(r => r.reason === 'busy-manual').length, 1, 'detto UNA volta, non a ogni controllo');
  manuale = 0;
  await clk.advance(MIN);
  assert.equal(calls.length, 1, 'libero: parte');
  assert.equal(st(id).lastRun.outcome, 'ok');
  auto.stop();
});

test('DUE progetti alla stessa scadenza: un giro per volta (mai due sweep insieme), e il secondo lo dice e poi parte', async () => {
  const a = await mkProject(), b = await mkProject(); cfg(a); cfg(b);
  const clk = fakeClock(T0);
  let inFlight = 0, maxInFlight = 0, release; let gate = new Promise(r => { release = r; });
  const sweep = async (ips) => { inFlight++; maxInFlight = Math.max(maxInFlight, inFlight); await gate; inFlight--; return { ok: true, results: Object.fromEntries(ips.map(ip => [ip, { alive: true, via: 'ping' }])), arpTable: {} }; };
  const { auto } = mk(clk, { listProjectIds: () => [a, b], sweep });
  await auto.start();
  await clk.advance(61 * MIN);
  assert.equal(inFlight, 1, 'uno solo sta girando');
  const aspetta = [a, b].find(i => !st(i) || !st(i).running);
  assert.equal(st(aspetta).history.filter(r => r.reason === 'previous-running').length, 1, 'l\'altro dice che aspetta');
  release();
  await clk.advance(MIN);
  assert.equal(maxInFlight, 1, 'mai due insieme');
  assert.equal(st(a).lastRun.outcome, 'ok'); assert.equal(st(b).lastRun.outcome, 'ok');
  auto.stop();
});

test('server spento a lungo (GIRO MANCATO): si scrive l\'intervallo perso e si recupera UNA volta, con un ritardo', async () => {
  const id = await mkProject(); cfg(id);
  let s = A.beginRun(A.emptyState(), { id: 'ultimo', trigger: 'schedule', now: T0 - 5 * H }).state;
  s = A.finishRun(s, { id: 'ultimo', outcome: 'ok', now: T0 - 5 * H + 1000 });
  store.saveAutomation(id, 'state', s);
  const clk = fakeClock(T0);
  const { auto, calls } = mk(clk, { listProjectIds: () => [id], catchupDelayMs: () => 8000 });
  await auto.start();
  assert.equal(st(id).missed.length, 1);
  assert.equal(st(id).missed[0].from, T0 - 5 * H + 1000 + H, 'dal giro che doveva esserci...');
  assert.equal(st(id).missed[0].to, T0, '...fino all\'avvio');
  assert.equal(calls.length, 0, 'non parte subito (niente raffica all\'avvio)');
  await clk.advance(9000);
  assert.equal(calls.length, 1);
  assert.equal(st(id).lastRun.trigger, 'catchup');
  assert.equal(st(id).history.filter(r => r.trigger === 'catchup').length, 1);
  auto.stop();
});

test('un progetto che non ha mai girato NON ha giri mancati (non c\'e\' un «prima»)', async () => {
  const id = await mkProject(); cfg(id);
  const clk = fakeClock(T0);
  const { auto } = mk(clk, { listProjectIds: () => [id] });
  await auto.start();
  assert.equal(st(id), null);
  auto.stop();
});

test('INFRANET_AUTOMATION=0: nessuno scheduler, ma ogni progetto acceso lo DICE («saltato: disabled-by-env»)', async () => {
  const id = await mkProject(); cfg(id);
  const clk = fakeClock(T0);
  const { auto, calls } = mk(clk, { listProjectIds: () => [id], enabled: () => false });
  await auto.start();
  await clk.advance(3 * H);
  assert.equal(calls.length, 0);
  assert.equal(st(id).lastRun.reason, 'disabled-by-env');
  assert.equal(clk.pending(), 0, 'nessun timer acceso');
  auto.stop();
});

test('chiusura ORDINATA con un giro in volo: lo stato lo chiude come «stopped», in modo sincrono (il processo sta uscendo)', async () => {
  const id = await mkProject(); cfg(id);
  const clk = fakeClock(T0);
  const gate = new Promise(() => {});
  const { auto } = mk(clk, { listProjectIds: () => [id], sweep: () => gate });
  await auto.start();
  await clk.advance(61 * MIN);
  assert.equal(st(id).running.trigger, 'schedule');
  auto.stop({ reason: 'stopped' });
  assert.equal(st(id).running, null);
  assert.equal(st(id).lastRun.outcome, 'failed');
  assert.equal(st(id).lastRun.reason, 'stopped');
  assert.equal(clk.pending(), 0, 'e spegne i timer');
});

test('onConfigChanged: accendere un progetto lo fa partire, spegnerlo lo ferma (senza riavviare il server)', async () => {
  const id = await mkProject();
  const clk = fakeClock(T0);
  const { auto, calls } = mk(clk, { listProjectIds: () => [id] });
  await auto.start();
  await clk.advance(2 * H);
  assert.equal(calls.length, 0);
  cfg(id); auto.onConfigChanged(id);
  await clk.advance(61 * MIN);
  assert.equal(calls.length, 1);
  cfg(id, { enabled: false }); auto.onConfigChanged(id);
  await clk.advance(5 * H);
  assert.equal(calls.length, 1, 'spento: niente altri giri');
  auto.stop();
});

test('runNow («Esegui ora»): ignora le fasce, e dice «saltato» se un altro giro e\' in corso o se l\'automazione e\' spenta per ambiente', async () => {
  const id = await mkProject();
  cfg(id, { windows: [{ days: [0], from: '01:00', to: '02:00' }] });   // oggi (lunedi' 10:00) sarebbe fuori fascia
  const clk = fakeClock(T0);
  const { auto, calls } = mk(clk, { listProjectIds: () => [id] });
  await auto.start();
  const r = await auto.runNow(id, { trigger: 'manual' });
  assert.equal(r.outcome, 'ok');
  assert.equal(st(id).lastRun.trigger, 'manual');
  assert.equal(calls.length, 1);
  auto.stop();
  const off = mk(fakeClock(T0), { listProjectIds: () => [id], enabled: () => false });
  const r2 = await off.auto.runNow(id, { trigger: 'manual' });
  assert.equal(r2.outcome, 'skipped'); assert.equal(r2.reason, 'disabled-by-env');
  assert.equal(off.calls.length, 0);
  off.auto.stop();
});

test('«Esegui ora» mentre un ALTRO progetto sta girando: non parte (un giro per volta in tutto il processo) e lo dice', async () => {
  const a = await mkProject(), b = await mkProject();
  const clk = fakeClock(T0);
  let release; const gate = new Promise(r => { release = r; });
  let chiamate = 0;
  const { auto } = mk(clk, { listProjectIds: () => [a, b], sweep: async (ips) => { chiamate++; await gate; return { ok: true, results: Object.fromEntries(ips.map(ip => [ip, { alive: true, via: 'ping' }])), arpTable: {} }; } });
  const primo = auto.runNow(a, { trigger: 'manual' });
  await new Promise(r => setImmediate(r));
  assert.equal(auto.status(a).running, true);
  assert.equal(auto.status(b).running, false);
  const secondo = await auto.runNow(b, { trigger: 'manual' });
  assert.equal(secondo.outcome, 'skipped'); assert.equal(secondo.reason, 'previous-running');
  assert.equal(st(b).lastRun.reason, 'previous-running');
  assert.equal(chiamate, 1, 'la rete la tocca un solo giro');
  release(); await primo;
  assert.equal(auto.status(a).running, false);
  const dopo = await auto.runNow(b, { trigger: 'manual' });
  assert.equal(dopo.outcome, 'ok', 'finito il primo, il secondo puo\' partire');
  auto.stop();
});

test('STORIA: il giro interrotto trovato all\'avvio e quello fermato alla chiusura lasciano la riga «auto-run»; «fuori fascia» no', async () => {
  const audit = (id) => (store.readAudit(id) || { entries: [] }).entries.filter(e => e.action === 'auto-run');
  const a = await mkProject();
  store.saveAutomation(a, 'state', A.beginRun(A.emptyState(), { id: 'v', trigger: 'schedule', now: T0 - MIN }).state);
  const clk = fakeClock(T0);
  const x = mk(clk, { listProjectIds: () => [a] });
  await x.auto.start();
  assert.equal(audit(a).length, 1);
  assert.match(audit(a)[0].summary, /^failed: interrupted/);
  x.auto.stop();
  const b = await mkProject(); cfg(b, { windows: [{ days: [0], from: '01:00', to: '02:00' }] });   // lunedi' 10:00: fuori fascia
  const clk2 = fakeClock(T0);
  const z = mk(clk2, { listProjectIds: () => [b] });
  await z.auto.start();
  await clk2.advance(61 * MIN);
  assert.equal(st(b).lastRun.reason, 'outside-window');
  assert.deepEqual(audit(b), [], 'fuori fascia e\' una scelta: niente nella Storia');
  z.auto.stop();
});

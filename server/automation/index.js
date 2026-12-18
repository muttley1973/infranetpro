'use strict';
// ============================================================
//  Il RUNNER del giro automatico sul server — chi lo fa partire, quando, e cosa dice quando non parte
// ============================================================
// Un solo punto d'ingresso (`instance()`), cosi' si puo' spostare in un modulo (`modules/automation-full/`) senza toccare chi lo usa.
// Regole (piano 18/12/2026):
//   · UN giro per volta in tutto il processo (anti-IDS): un secondo lo dice («previous-running») e aspetta;
//   · non si sovrappone a lavoro manuale (`busy-manual`) ne' a una fascia che non e' sua (`outside-window`: una scelta, non un ritardo);
//   · V4: un giro che non parte lascia la sua riga; un giro rimasto «in corso» perche' il server si e' fermato si chiude come INTERROTTO
//     all'avvio e «stopped» alla chiusura ordinata; un giro MANCATO (server spento piu' di 1,5 intervalli) si scrive e si recupera UNA volta,
//     con un ritardo casuale (niente raffica all'avvio);
//   · l'avvio e' SOLO da `server.js` quando e' il programma principale (mai a `require`), e `INFRANET_AUTOMATION=0` lo spegne: lo dice.
const fs = require('fs');
const A = require('../../lib/automation-state');
const S = require('../../lib/automation-schedule');
const { createMonitorScheduler } = require('../../lib/auto-monitor');
const { runPresenceRound } = require('./round');
const { noteRun } = require('./audit');
const { makeNotifier } = require('./notice');

const MIN = 60000;

function createAutomation(env) {
  const log = env.log || (() => {});
  const scheds = new Map();      // progetto → scheduler
  const catchups = new Map();    // progetto → timer del recupero
  let busyPid = null;            // il progetto che sta girando ADESSO (uno solo)
  let started = false;
  const notifier = makeNotifier(env, env.store);
  const uid = () => 'r' + env.now().toString(36) + Math.random().toString(36).slice(2, 6);

  const readConfig = (pid) => A.validateConfig(env.store.readAutomation(pid, 'config') || {}).config;
  const readState = (pid) => { const s = env.store.readAutomation(pid, 'state'); return (s && s.v === 1 && Array.isArray(s.history)) ? s : null; };
  // lettura-modifica-scrittura nel turno del progetto (la stessa coda di config e coda: un solo scrittore alla volta)
  const setState = (pid, fn) => env.withProject(`${pid}:automation`, async () => {
    const cur = readState(pid) || A.emptyState();
    const next = fn(cur);
    if (next !== cur) env.store.saveAutomation(pid, 'state', next);
    return next;
  });
  const recordSkip = (pid, reason, trigger) =>
    setState(pid, s => A.skipRun(s, { id: uid(), trigger, reason, now: env.now() }))
      .then(() => noteRun(env.store, pid, { outcome: 'skipped', reason, trigger, now: env.now() }, notifier))   // solo se e' un PROBLEMA (non fuori fascia / lavoro manuale)
      .catch(e => log(`[AUTOMAZIONE] progetto ${pid}: non riesco a scrivere lo stato: ${e && e.message}`));

  async function runGuarded(pid, trigger) {
    if (busyPid !== null) { await recordSkip(pid, 'previous-running', trigger); return { outcome: 'skipped', reason: 'previous-running' }; }
    busyPid = pid;
    try {
      const r = await runPresenceRound(env, { projectId: pid, trigger });
      log(`[AUTOMAZIONE] progetto ${pid}: giro ${r.outcome}${r.reason ? ' (' + r.reason + ')' : ''}${r.counts ? `, ${r.counts.targets} IP, ${r.counts.proposals} proposte` : ''}`);
      return r;
    } finally { busyPid = null; }
  }

  function stopScheduler(pid) { const s = scheds.get(pid); if (s) { s.stop(); scheds.delete(pid); } }
  function stopCatchup(pid) { const c = catchups.get(pid); if (c) { env.clearTimeout(c); catchups.delete(pid); } }

  function ensureScheduler(pid) {
    stopScheduler(pid);
    if (!env.enabled() || !readConfig(pid).enabled) return;
    const sched = createMonitorScheduler({
      getConfig: () => { const k = readConfig(pid); return { enabled: k.enabled, interval: k.intervalMin, depth: 'full' }; },
      // un altro giro, o un lavoro manuale (anche del monitoraggio del browser) in corso: il giro resta dovuto e riparte appena si libera
      isBlocked: () => busyPid !== null || env.manualActivity() > 0,
      onBlocked: () => recordSkip(pid, busyPid !== null ? 'previous-running' : 'busy-manual', 'schedule'),
      // fuori fascia: una scelta dell'utente, non un ritardo
      skipReason: () => (S.inWindow(readConfig(pid).windows, env.now(), env.tz()) ? '' : 'outside-window'),
      onSkip: (reason) => recordSkip(pid, reason, 'schedule'),
      run: () => runGuarded(pid, 'schedule'),
      onError: (e) => log(`[AUTOMAZIONE] progetto ${pid}: giro fallito: ${e && e.message}`),
      now: env.now, setInterval: env.setInterval, clearInterval: env.clearInterval,
    });
    sched.start();
    scheds.set(pid, sched);
  }

  async function start() {
    started = true;
    const t = env.now();
    for (const pid of env.listProjectIds()) {
      try {
        const before = readState(pid);
        if (before && before.running) {
          await setState(pid, s => A.recoverInterrupted(s, { now: t, reason: 'interrupted' }));
          noteRun(env.store, pid, { outcome: 'failed', reason: 'interrupted', trigger: before.running.trigger, now: t }, notifier);
        }
        const c = readConfig(pid);
        if (!c.enabled) continue;
        if (!env.enabled()) { await recordSkip(pid, 'disabled-by-env', 'schedule'); continue; }
        const last = (readState(pid) || {}).lastRun;
        const interval = c.intervalMin * MIN;
        if (last && last.endedAt && t - last.endedAt > 1.5 * interval) {
          await setState(pid, s => A.noteMissed(s, { from: last.endedAt + interval, to: t }));
          catchups.set(pid, env.setTimeout(() => {
            catchups.delete(pid);
            if (!readConfig(pid).enabled) return;
            if (!S.inWindow(readConfig(pid).windows, env.now(), env.tz())) { recordSkip(pid, 'outside-window', 'catchup'); return; }
            runGuarded(pid, 'catchup').catch(e => log(`[AUTOMAZIONE] progetto ${pid}: recupero fallito: ${e && e.message}`));
          }, env.catchupDelayMs()));
        }
        ensureScheduler(pid);
      } catch (e) { log(`[AUTOMAZIONE] progetto ${pid}: avvio non riuscito: ${e && e.message}`); }
    }
    log(`[AUTOMAZIONE] avviata: ${scheds.size} progetti con il giro acceso`);
  }

  // Chiusura ordinata (Ctrl+C, `docker stop`): spegne i timer e, se un giro e' in volo, lo chiude come «stopped» IN MODO SINCRONO — il
  // processo sta uscendo e non c'e' tempo per aspettare la coda dei turni.
  function stop(opts) {
    for (const pid of [...scheds.keys()]) stopScheduler(pid);
    for (const pid of [...catchups.keys()]) stopCatchup(pid);
    started = false;
    if (busyPid !== null) {
      try {
        const s = readState(busyPid);
        if (s && s.running) {
          env.store.saveAutomation(busyPid, 'state', A.recoverInterrupted(s, { now: env.now(), reason: (opts && opts.reason) || 'stopped' }));
          noteRun(env.store, busyPid, { outcome: 'failed', reason: (opts && opts.reason) || 'stopped', trigger: s.running.trigger, now: env.now() }, notifier);
        }
      } catch (e) { log(`[AUTOMAZIONE] chiusura: ${e && e.message}`); }
    }
  }

  // «Esegui ora»: ignora le fasce (lo ha chiesto una persona), ma non l'interruttore dell'ambiente ne' il «un giro per volta».
  async function runNow(pid, opts) {
    const trigger = (opts && opts.trigger) || 'manual';
    if (!env.enabled()) { await recordSkip(pid, 'disabled-by-env', trigger); return { outcome: 'skipped', reason: 'disabled-by-env' }; }
    return runGuarded(pid, trigger);
  }

  function onConfigChanged(pid) {
    if (!started) return;
    if (!readConfig(pid).enabled) stopCatchup(pid);   // spento: il recupero in attesa non serve piu'
    ensureScheduler(pid);
  }

  function status(pid) {
    const s = scheds.get(pid);
    return { running: busyPid === pid, scheduled: !!s, nextAt: s && s.nextAt() ? s.nextAt() : null, due: !!(s && s.isDue()), envEnabled: !!env.enabled() };
  }

  return { start, stop, runNow, onConfigChanged, status, isStarted: () => started };
}

// ── Il runner VERO (processo del server) ────────────────────────────────────────
let _instance = null;
function realEnv() {
  const projects = require('../projects-store');
  const { createFsHistoryStore } = require('../history-store-fs');
  const { reachabilitySweep } = require('../reachability-core');
  const activity = require('./activity');
  const unref = (h) => { if (h && h.unref) h.unref(); return h; };   // i timer non tengono vivo il processo
  return {
    store: createFsHistoryStore({ baseDir: projects.HISTORY_DIR }),
    loadProject: projects.loadProject, projectEtag: projects.projectEtag, withProject: projects.withProject,
    sweep: reachabilitySweep,
    listProjectIds: () => { try { return fs.readdirSync(projects.PROJECTS_DIR).filter(f => /^\d+\.json$/.test(f)).map(f => parseInt(f, 10)); } catch (_) { return []; } },
    now: Date.now,
    setInterval: (fn, ms) => unref(setInterval(fn, ms)), clearInterval: (h) => clearInterval(h),
    setTimeout: (fn, ms) => unref(setTimeout(fn, ms)), clearTimeout: (h) => clearTimeout(h),
    manualActivity: activity.count,
    tz: () => S.safeTz(process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone),
    enabled: () => process.env.INFRANET_AUTOMATION !== '0',
    catchupDelayMs: () => 2 * MIN + Math.random() * 8 * MIN,   // 2-10 minuti: niente raffica all'avvio
    log: (m) => console.log('  ' + m),
    // gli avvisi del giro entrano nella coda delle notifiche (partono quando le regole lo permettono); la lingua dei testi e' quella del server
    notify: (e) => require('../notify-queue').enqueueEvent(e),
    lang: () => (/^en/i.test(process.env.LANG || process.env.LANGUAGE || '') ? 'en' : 'it'),
  };
}
function instance() { if (!_instance) _instance = createAutomation(realEnv()); return _instance; }
function _setInstance(x) { _instance = x; }   // solo per le prove delle rotte

module.exports = { createAutomation, instance, _setInstance };

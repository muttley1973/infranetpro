'use strict';
// ============================================================
//  Il giro «PRESENZA» — un giro del server su UN progetto (piano 18/12/2026, §14)
// ============================================================
// Cosa fa: legge il progetto dal disco, fa lo sweep di raggiungibilita' sugli IP DOCUMENTATI (ping → ARP → TCP), confronta con il documento
// (`buildDriftReport`) e mette in CODA le proposte (oggi: cambio di IP). Cosa NON fa, di proposito:
//   · non scrive il documento (V1): lavora su un CLONE e scrive solo `history/<id>/automation*.json` — l'ETag non si muove;
//   · non legge niente con SNMP (e' il livello «Completo»): per questo cio' che il documento ricorda di una lettura vecchia
//     (`snmpStatus`, stato e misure delle porte) NON conta come prova di adesso e si toglie dal clone prima di confrontare;
//   · non decide: ogni cambio e' una proposta; «pre-autorizzata» solo se il progetto aveva acceso «segui il dispositivo» e l'IP non e' a mano,
//     e la applica comunque il browser (il server non approva niente);
//   · non lascia mai un giro «in corso»: qualunque uscita (anche un'eccezione, anche uno sweep che non torna) scrive la sua riga (V4).
// Tutto arriva da `env` (archivio, progetto, sweep, orologio): il giro si prova senza rete e senza server.
const A = require('../../lib/automation-state');
const di = require('../../lib/drift-input');
const { buildDocSnapshot, buildSnmpSnapshot } = require('../../lib/drift-snapshot');
const { buildDriftReport } = require('../../lib/drift-report');
const { prefixesOf } = require('../../lib/ipam-model');
const { isPassiveNoIpType } = require('../../lib/type-catalog');
const { vmSweepIps } = require('../../lib/vm-presence');
const { reachabilityBudgetMs } = require('../../lib/auto-monitor');
const { DOWN_STREAK_N } = require('../../lib/port-state');
const mac = require('../../lib/mac-class');
const { noteRun } = require('./audit');
const { makeNotifier } = require('./notice');

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;
const deps = { buildDocSnapshot, buildSnmpSnapshot, prefixesOf, isPassiveNoIpType };
// Le etichette sul server sono semplici (il nome tradotto del browser non c'e'): cambiano le scritte, non le chiavi.
const helpers = {
  portLabel: (pid) => pid, nodeLabel: (n) => n.name || n.hostname || n.id, cableLabel: (l) => l.label || l.id,
  normMac: (m) => String(m || '').toLowerCase(), isVirtualMac: mac.isVirtualMac, isRandomizedMac: mac.isRandomizedMac,
  isLeaseStale: () => false, countMacsPerPort: mac.countMacsPerPort,
  fdbSeenLabel: (sw, i) => `seen on ${sw}${i ? ' · ' + i : ''}`, leaseSeenLabel: (ip) => `lease ${ip}`,
};

// I segreti del progetto, per toglierli da ogni testo che finisce in un file o in una risposta (V6).
function _secretsOf(state) {
  const out = [];
  for (const n of (state.nodes || [])) {
    const g = n && n.integration;
    if (!g) continue;
    for (const k of ['community', 'v3authPass', 'v3privPass', 'v3user']) if (typeof g[k] === 'string' && g[k]) out.push(g[k]);
  }
  return out;
}

// Cio' che il documento ricorda di una lettura SNMP vecchia non e' una prova di adesso: nel clone non c'e'.
function _presenceView(state) {
  for (const n of (state.nodes || [])) { if (n) delete n.snmpStatus; }
  for (const p of Object.values(state.ports || {})) { if (p) { delete p.operUp; delete p.adminDown; delete p.operWait; } }
}

function _targets(state) {
  const set = new Set();
  for (const n of (state.nodes || [])) {
    const ip = String(((n && n.integration) || {}).host || (n && n.ip) || '').trim();
    if (IPV4.test(ip)) set.add(ip);
  }
  for (const ip of vmSweepIps(state.nodes)) set.add(ip);
  return [...set];
}

const _id = (now) => 'r' + now.toString(36) + Math.random().toString(36).slice(2, 6);

function _withDeadline(promise, ms) {
  let timer;
  const stop = new Promise((_, rej) => { timer = setTimeout(() => rej(Object.assign(new Error('sweep: nessuna risposta entro ' + Math.round(ms / 1000) + ' s'), { deadline: true })), ms); });
  return Promise.race([promise, stop]).finally(() => clearTimeout(timer));
}

async function runPresenceRound(env, a) {
  const pid = a.projectId, trigger = a.trigger;
  const now = env.now || Date.now;
  const runId = _id(now());
  const lock = `${pid}:automation`;
  const read = (what, empty) => { const v = env.store.readAutomation(pid, what); return (v && v.v === 1) ? v : empty(); };
  const update = (what, empty, fn) => env.withProject(lock, async () => {
    const next = fn(read(what, empty));
    env.store.saveAutomation(pid, what, next);
    return next;
  });
  const setState = (fn) => update('state', A.emptyState, fn);
  const steps = [];
  const step = (name, t0, ok, note) => steps.push({ step: name, ok, ms: now() - t0, note });

  // 1) il progetto (un progetto sparito non ha dove scrivere: niente file orfani, si ritorna e basta)
  let proj = null, unreadable = false;
  const tLoad = now();
  try { proj = env.loadProject(pid); } catch (e) { unreadable = true; }
  if (unreadable) {   // la lettura ha lanciato
    await setState(s => A.skipRun(s, { id: runId, trigger, reason: 'project-unreadable', now: now() }));
    return { outcome: 'skipped', reason: 'project-unreadable', runId };
  }
  if (!proj) return { outcome: 'skipped', reason: 'project-deleted', runId };

  // 2) il giro parte, o dice perche' no
  const began = { started: false };
  await setState(s => { const r = A.beginRun(s, { id: runId, trigger, now: now() }); began.started = r.started; return r.state; });
  if (!began.started) return { outcome: 'skipped', reason: 'previous-running', runId };

  const secrets = _secretsOf(proj.state || {});
  const notifier = makeNotifier(env, env.store);
  const finish = async (outcome, reason, extra) => {
    const r = await setState(s => A.finishRun(s, Object.assign({ id: runId, outcome, reason, now: now(), secrets, steps }, extra)));
    noteRun(env.store, pid, { outcome, reason, trigger, now: now(), detail: r.lastRun && r.lastRun.detail, secrets }, notifier);   // solo se non e' andato bene (la Storia ritrova cio' che conta)
    return r;
  };

  try {
    // il CLONE: senza la planimetria (megabyte di immagine) e senza niente che il giro possa riscrivere nel documento
    const { bgImage, ...rest } = proj.state || {};
    void bgImage;
    const state = structuredClone(rest);
    _presenceView(state);
    const etag = env.projectEtag(pid);
    step('load', tLoad, true);

    const ips = _targets(state);
    if (!ips.length) { await finish('skipped', 'no-targets', {}); return { outcome: 'skipped', reason: 'no-targets', runId }; }

    // 3) lo sweep, con la sua scadenza
    const tReach = now();
    let sweep;
    try { sweep = await _withDeadline(env.sweep(ips, { timeout: 1 }), env.deadlineMs || reachabilityBudgetMs(ips.length)); }
    catch (e) {
      step('reach', tReach, false);
      const reason = e && e.deadline ? 'timeout' : 'error';
      await finish('failed', reason, { detail: e && e.message });
      return { outcome: 'failed', reason, runId };
    }
    if (!sweep || sweep.ok === false) {
      step('reach', tReach, false);
      await finish('failed', 'error', { detail: (sweep && sweep.error) || 'sweep senza risposta' });
      return { outcome: 'failed', reason: 'error', runId };
    }
    step('reach', tReach, true);

    // 4) il confronto col documento
    const tVerify = now();
    const doc = di.docInput(state, deps, helpers);
    const snap = di.snmpInput(state, doc, { reachable: sweep.results || {}, arpTable: sweep.arpTable || {}, leases: [] }, deps, helpers);
    const ignores = Array.isArray(state.driftIgnores) ? state.driftIgnores : [];
    const report = buildDriftReport(snap, doc, ignores, di.reportOptions(state, DOWN_STREAK_N));
    step('verify', tVerify, true);

    // 5) le proposte
    const tProp = now();
    const complete = !(sweep.rejected && sweep.rejected.length);
    const proposals = (report.ipChanged || []).map(row => ({
      kind: 'ipChanged', key: row.key, nodeId: row.nodeId, label: row.label,
      summary: `${row.oldIp} → ${row.newIp}`,
      patch: { oldIp: row.oldIp, newIp: row.newIp, mac: row.mac },
      precondition: { nodeId: row.nodeId, ip: row.oldIp },
      basis: { etag: etag || undefined, readAt: now() },
      preauthorized: !!state.autoIpRenew && !row.manual,
    }));
    let merged;
    await update('queue', A.emptyQueue, q => { merged = A.mergeProposals(q, proposals, { now: now(), runId, complete, ignored: ignores }); return merged.queue; });
    step('propose', tProp, true);
    if (merged.added > 0) notifier.onProposals(pid, merged.added, now());   // avviso: proposte nuove da guardare

    const results = sweep.results || {};
    const aliveN = Object.values(results).filter(r => r && r.alive).length;
    const counts = { targets: ips.length, alive: aliveN, silent: ips.length - aliveN, absent: (report.counts || {}).macOrphan || 0,
      rejected: (sweep.rejected || []).length, proposals: proposals.length, added: merged.added, overflow: merged.overflow };
    const outcome = complete ? 'ok' : 'partial';
    await finish(outcome, complete ? '' : 'some-unread', { counts, basis: { etag: etag || undefined, readAt: now() } });
    return { outcome, reason: complete ? '' : 'some-unread', runId, counts, report };
  } catch (e) {
    // qualunque cosa imprevista: il giro si chiude, con un motivo, e il prossimo puo' partire
    try { await finish('failed', 'error', { detail: e && e.message }); } catch (_) { /* lo stato non si e' potuto scrivere: lo chiudera' `recoverInterrupted` all'avvio */ }
    return { outcome: 'failed', reason: 'error', runId };
  }
}

module.exports = { runPresenceRound, _targets, _presenceView };

'use strict';
// ============================================================
//  server/device-backup-sync.js — legge dagli strumenti l'ultimo esito dei backup e lo mette nelle osservazioni (server/device-backup-store.js).
//
//  Gira sul SERVER (mai nel browser): ogni INFRANET_BACKUP_SYNC_MIN minuti (10) nell'orologio delle notifiche, e a richiesta.
//  Per ogni fonte con la sua configurazione: prende gli apparati dei progetti il cui metodo e' uno dei suoi, chiede l'esito, scrive. Una fonte che sbaglia non ferma le altre:
//  l'errore e' solo un CODICE (mai il messaggio: potrebbe portare un indirizzo o un segreto). Una lettura alla volta.
// ============================================================
const providers = require('./device-backup-providers');
const store = require('./device-backup-store');
const B = require('../lib/device-backup');
const { listProjects, loadProject } = require('./projects-store');

const MAX_DEVICES = 5000;
const TIMEOUT_MS = Math.max(1000, parseInt(process.env.INFRANET_BACKUP_SYNC_TIMEOUT_MS, 10) || 20000);
const EVERY_MS = Math.max(1, parseInt(process.env.INFRANET_BACKUP_SYNC_MIN, 10) || 10) * 60000;

let _busy = false;
let _last = 0;
let _lastResult = null;

/**
 * Gli apparati di tutti i progetti, con i dati che servono a una fonte; e per ogni progetto gli id presenti (per potare).
 * Di norma sono quelli il cui metodo e' uno dei `methods`; con `allDevices` (una fonte che guarda un posto, come una cartella) anche ogni apparato
 * di rete e ogni apparato che ha un backup dichiarato, qualunque sia il metodo: la fonte li riconosce dal nome.
 */
function collect(methods, allDevices) {
  const devices = [], present = {};
  let projects;
  try { projects = listProjects() || []; } catch (_) { return { devices, present }; }
  for (const p of projects) {
    let pr;
    try { pr = loadProject(p.id); } catch (_) { continue; }
    const nodes = pr && pr.state && Array.isArray(pr.state.nodes) ? pr.state.nodes : null;
    if (!nodes) continue;
    present[p.id] = nodes.map((n) => String(n && n.id));
    for (const n of nodes) {
      if (!n) continue;
      const watched = allDevices ? (B.backupApplies(n.type) || (n.backup && typeof n.backup === 'object')) : (n.backup && methods.indexOf(String(n.backup.method || '')) >= 0);
      if (!watched) continue;
      const key = B.hostKey(n);
      if (!key || devices.length >= MAX_DEVICES) continue;
      devices.push({ key, projectId: p.id, nodeId: String(n.id), name: String(n.name || n.id) });
    }
  }
  return { devices, present };
}

function _withTimeout(promise, ms) {
  let t;
  const timeout = new Promise((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'timeout' })), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(t));
}

/** Una fonte. → { id, devices, recorded, skipped?, error? } */
async function syncProvider(p, now) {
  const t = Number.isFinite(now) ? now : Date.now();
  if (!p.capabilities.observe) return { id: p.id, skipped: 'no-observe' };
  const config = providers.configOf(p.id);
  if (!config) return { id: p.id, skipped: 'no-config' };
  const { devices, present } = collect(p.methods, p.allDevices === true);
  if (!devices.length) return { id: p.id, devices: 0, recorded: 0 };
  let found;
  try { found = await _withTimeout(Promise.resolve(p.observe({ config, now: t }, devices.map((d) => Object.assign({}, d)))), TIMEOUT_MS); }
  catch (e) { return { id: p.id, devices: devices.length, recorded: 0, error: String((e && e.code) || 'error').slice(0, 40) }; }
  const byKey = new Map();
  for (const r of (Array.isArray(found) ? found : [])) if (r && typeof r === 'object' && typeof r.key === 'string') byKey.set(r.key, r);
  const entries = [], gone = [];
  for (const d of devices) {
    const r = byKey.get(d.key);
    if (r) entries.push({ projectId: d.projectId, nodeId: d.nodeId, source: p.id, status: r.status, at: r.at, size: r.size });
    else if (p.allDevices === true) gone.push({ projectId: d.projectId, nodeId: d.nodeId, source: p.id });   // una fonte che guarda un posto: se non lo vede piu', non lo dice piu'
  }
  const recorded = store.record(entries, t);
  if (gone.length) store.forget(gone);
  for (const pid of Object.keys(present)) store.pruneProject(pid, present[pid]);
  return { id: p.id, devices: devices.length, recorded };
}

/** Tutte le fonti, una alla volta. Se un giro e' gia' in corso non ne parte un altro. */
async function syncAll(now) {
  if (_busy) return { busy: true, results: [] };
  _busy = true;
  try {
    const results = [];
    for (const p of providers.all()) {
      try { results.push(await syncProvider(p, now)); }
      catch (e) { results.push({ id: p.id, recorded: 0, error: String((e && e.code) || 'error').slice(0, 40) }); }
    }
    _last = Number.isFinite(now) ? now : Date.now();
    _lastResult = { at: _last, results };
    return { busy: false, results };
  } finally { _busy = false; }
}

/** L'orologio: parte solo se e' passato l'intervallo. Nessuna fonte registrata = niente da fare (e niente lettura dei progetti). */
async function syncIfDue(now) {
  const t = Number.isFinite(now) ? now : Date.now();
  if (_busy || t - _last < EVERY_MS) return null;
  if (!providers.all().some((p) => p.capabilities.observe && providers.configOf(p.id))) return null;
  return syncAll(t);
}

const lastResult = () => _lastResult;
/** Una configurazione e' cambiata: la prossima volta che l'orologio batte, si legge senza aspettare l'intervallo. */
function markStale() { _last = 0; }
function _reset() { _busy = false; _last = 0; _lastResult = null; }

module.exports = { collect, syncProvider, syncAll, syncIfDue, lastResult, markStale, _reset, EVERY_MS };

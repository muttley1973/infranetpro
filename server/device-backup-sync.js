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
const { nodeOsCode } = require('../lib/os-icon');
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
      devices.push({ key, projectId: p.id, nodeId: String(n.id), name: String(n.name || n.id), os: nodeOsCode(n) || '', own: { templateId: n.backup && n.backup.templateId, restoreTemplateId: n.backup && n.backup.restoreTemplateId } });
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
  const turn = store.sourceTurn(p.id);   // il turno della fonte PRIMA di chiedere: se la fonte viene spenta mentre si aspetta, la risposta e' dell'altro strumento
  let found;
  try { found = await _withTimeout(Promise.resolve(p.observe({ config, now: t }, devices.map((d) => Object.assign({}, d)))), TIMEOUT_MS); }
  catch (e) { return { id: p.id, devices: devices.length, recorded: 0, error: String((e && e.code) || 'error').slice(0, 40) }; }
  const byKey = new Map();
  for (const r of (Array.isArray(found) ? found : [])) if (r && typeof r === 'object' && typeof r.key === 'string') byKey.set(r.key, r);
  const entries = [], gone = [];
  for (const d of devices) {
    const r = byKey.get(d.key);
    if (r) entries.push({ projectId: d.projectId, nodeId: d.nodeId, source: p.id, status: r.status, at: r.at, size: r.size, turn });
    else if (p.allDevices === true) gone.push({ projectId: d.projectId, nodeId: d.nodeId, source: p.id });   // una fonte che guarda un posto: se non lo vede piu', non lo dice piu'
  }
  if (store.sourceTurn(p.id) !== turn) return { id: p.id, devices: devices.length, recorded: 0, skipped: 'source-changed' };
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

/**
 * Un solo apparato, una sola fonte (dopo aver lanciato un backup: si vuole sapere subito se e' in corso, riuscito o no).
 * → { status, at?, size? } dell'osservazione scritta, oppure null se la fonte non vede l'apparato (o non risponde).
 */
async function observeOne(p, device, now) {
  const t = Number.isFinite(now) ? now : Date.now();
  const config = providers.configOf(p.id);
  if (!config || !p.capabilities.observe) return null;
  const turn = store.sourceTurn(p.id);
  let found;
  try { found = await _withTimeout(Promise.resolve(p.observe({ config, now: t }, [Object.assign({}, device)])), TIMEOUT_MS); } catch (_) { return null; }
  const r = (Array.isArray(found) ? found : []).find((x) => x && x.key === device.key);
  if (!r) return null;
  if (store.record([{ projectId: device.projectId, nodeId: device.nodeId, source: p.id, status: r.status, at: r.at, size: r.size, turn }], t) === 0) return null;   // fonte spenta mentre si leggeva: niente
  return { status: r.status, at: r.at, size: r.size };
}

const WATCH_EVERY_MS = Math.max(50, parseInt(process.env.INFRANET_BACKUP_WATCH_MS, 10) || 5000);
const WATCH_MAX_MS = 5 * 60000;
const MAX_WATCHERS = 10;
const _watching = new Set();

/**
 * Dopo aver lanciato un backup: guarda l'apparato ogni pochi secondi finche' l'esito non e' definitivo (o per al massimo cinque minuti).
 * Uno per apparato e fonte; non piu' di dieci insieme. → false se non parte.
 */
function watch(p, device, opts) {
  const key = p.id + ':' + device.projectId + ':' + device.nodeId;
  if (_watching.has(key) || _watching.size >= MAX_WATCHERS) return false;
  _watching.add(key);
  const every = opts && opts.every ? opts.every : WATCH_EVERY_MS;
  const until = Date.now() + ((opts && opts.max) || WATCH_MAX_MS);
  const tick = async () => {
    const r = await observeOne(p, device, Date.now()).catch(() => null);
    if ((r && r.status !== 'running') || Date.now() >= until) { _watching.delete(key); return; }
    const h = setTimeout(tick, every); if (h.unref) h.unref();
  };
  const h = setTimeout(tick, every); if (h.unref) h.unref();
  return true;
}

const lastResult = () => _lastResult;
/** Una configurazione e' cambiata: la prossima volta che l'orologio batte, si legge senza aspettare l'intervallo. */
function markStale() { _last = 0; }
function _reset() { _busy = false; _last = 0; _lastResult = null; _watching.clear(); }

const watchCount = () => _watching.size;
const MAX_WATCH = MAX_WATCHERS;

module.exports = { watchCount, MAX_WATCH, collect, syncProvider, syncAll, syncIfDue, observeOne, watch, lastResult, markStale, _reset, EVERY_MS };

'use strict';
// ============================================================
//  server/device-backup-restore.js — il RIPRISTINO di un apparato: rimettere sull'apparato una configurazione salvata.
//
//  Scrive sull'apparato: puo' togliere la raggiungibilita' o rimettere una configurazione sbagliata. Per questo non e' un tasto, e' un PERCORSO con freni,
//  tutti fatti rispettare QUI (il browser mostra, il server decide):
//    1. la versione e' una di quelle ELENCATE (una fonte che sa elencare: la cartella dei backup); mai testo libero;
//    2. prima una PROVA A SECCO riuscita, sullo stesso apparato e sullo stesso file, negli ultimi 15 minuti;
//    3. la CONFERMA: il browser rimanda l'id dell'apparato scelto nel menu; se non e' quello che si ripristina, niente;
//    4. il BACKUP DI SICUREZZA: prima di scrivere si fa il backup di com'e' adesso; deve riuscire E il file nuovo deve comparire nella cartella;
//       se no, il ripristino NON parte;
//    5. il ripristino, con l'esito seguito (in corso / riuscito / non riuscito);
//    6. «era una prova»: se riesce, «Ultima prova di ripristino» si scrive da sola come dato MISURATO.
//  Lo esegue lo strumento (un modello di Semaphore dell'utente, con le sue credenziali): InfraNet comanda e controlla, mai la configurazione ne' l'output del lavoro.
//  Solo amministratore (le rotte). Un ripristino alla volta per apparato, al massimo tre insieme, uno ogni due minuti per apparato.
//  I lavori stanno in memoria: un riavvio del server li dimentica (il lavoro in Semaphore, se e' partito, prosegue per conto suo).
// ============================================================
const crypto = require('crypto');
const providers = require('./device-backup-providers');
const store = require('./device-backup-store');
const settings = require('./settings-store');
const B = require('../lib/device-backup');
const { nodeOsCode } = require('../lib/os-icon');
const { loadProject } = require('./projects-store');

const _num = (name, def, min) => Math.max(min, parseInt(process.env[name], 10) || def);
const POLL_MS = _num('INFRANET_BACKUP_RESTORE_POLL_MS', 3000, 20);
const STEP_TIMEOUT_MS = _num('INFRANET_BACKUP_RESTORE_STEP_MS', 15 * 60000, 100);
const FILE_WAIT_MS = _num('INFRANET_BACKUP_RESTORE_FILE_MS', 15000, 50);
const GAP_MS = _num('INFRANET_BACKUP_RESTORE_GAP_MS', 2 * 60000, 0);
const DRY_VALID_MS = 15 * 60000;
const MAX_ACTIVE = 3;
const MAX_JOBS = 30;
const MAX_STATUS_ERRORS = 5;

const _jobs = new Map();
const _dry = new Map();          // `${pid}:${nodeId}:${file}` → { at }
const _lastStart = new Map();    // `${pid}:${nodeId}` → ms dell'ultimo ripristino VERO partito
const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const _err = (code) => Object.assign(new Error(code), { code, infra: true });

/** Ricava dal progetto TUTTO cio' che serve (mai dal browser): l'apparato, il nome nello strumento, chi ripristina e chi elenca. */
function resolve(projectId, nodeId) {
  if (!settings.getDeviceBackupRestoreEnabled()) return { ok: false, code: 'restore-off' };   // spento di serie: lo accende l'amministratore nelle Impostazioni
  const node = (() => { try { const pr = loadProject(projectId); return ((pr && pr.state && pr.state.nodes) || []).find((n) => n && String(n.id) === String(nodeId)) || null; } catch (_) { return null; } })();
  if (!node) return { ok: false, code: 'no-node' };
  const method = String((node.backup && node.backup.method) || '');
  const key = B.hostKey(node);
  if (!key) return { ok: false, code: 'no-name' };
  const os = nodeOsCode(node) || '';
  const restorer = providers.all().find((p) => p.capabilities.restore && p.capabilities.run && typeof p.status === 'function' && p.methods.indexOf(method) >= 0 && providers.configOf(p.id) && B.templateFor(node, providers.configOf(p.id), 'restore', os).id);
  if (!restorer) return { ok: false, code: 'no-restore' };
  if (!B.templateFor(node, providers.configOf(restorer.id), 'backup', os).id) return { ok: false, code: 'no-template' };      // il backup di sicurezza ha bisogno del suo modello
  const lister = providers.all().find((p) => p.capabilities.list && p.methods.indexOf(method) >= 0 && providers.configOf(p.id));
  if (!lister) return { ok: false, code: 'no-list' };
  return { ok: true, node, device: { key, projectId, nodeId: String(node.id), name: String(node.name || node.id), os, own: { templateId: node.backup && node.backup.templateId, restoreTemplateId: node.backup && node.backup.restoreTemplateId } }, restorer, lister, rcfg: providers.configOf(restorer.id), lcfg: providers.configOf(lister.id) };
}

const _key = (pid, nid) => String(pid) + ':' + String(nid);

/** Le versioni disponibili per un apparato. → { ok, versions } o { ok:false, code } */
async function versions(projectId, nodeId, now) {
  const r = resolve(projectId, nodeId);
  if (!r.ok) return r;
  try { return { ok: true, versions: await r.lister.list({ config: r.lcfg, now: Number.isFinite(now) ? now : Date.now() }, Object.assign({}, r.device)) }; }
  catch (e) { return { ok: false, code: String((e && e.code) || 'error').slice(0, 40) }; }
}

function _view(j) {
  return { id: j.id, kind: j.kind, projectId: j.projectId, nodeId: j.nodeId, device: j.device, file: j.file, state: j.state, phase: j.phase, safety: j.safety, step: j.step, code: j.code || null, isTest: j.isTest, startedAt: j.startedAt, endedAt: j.endedAt || null, stepAt: j.stepAt || null };
}
function _prune() {
  const now = Date.now();
  for (const [id, j] of _jobs) if (j.endedAt && now - j.endedAt > 3600000) _jobs.delete(id);
  while (_jobs.size > MAX_JOBS) { const first = _jobs.keys().next().value; if (_jobs.get(first).state === 'running') break; _jobs.delete(first); }
}
const _active = () => [..._jobs.values()].filter((j) => j.state === 'running');

function _log(actor, what, j, ok) {
  try { settings.logEvent({ by: String(actor || '?'), what, channel: j.provider, target: (j.device + ' ← ' + j.file).slice(0, 80), ok }); } catch (_) { /* il registro non ferma il lavoro */ }
}

/** Aspetta la fine di UN lavoro dello strumento. → { result: 'success' | 'failed' | 'timeout' | 'error', at? } */
async function _wait(p, cfg, taskId, timeoutMs) {
  const until = Date.now() + timeoutMs;
  let errors = 0;
  for (;;) {
    let s = null;
    try { s = await p.status({ config: cfg, now: Date.now() }, taskId); errors = 0; } catch (_) { if (++errors >= MAX_STATUS_ERRORS) return { result: 'error' }; }
    if (s && s.status === 'success') return { result: 'success', at: s.at };
    if (s && (s.status === 'failed' || s.status === 'unknown')) return { result: 'failed', at: s.at };
    if (Date.now() >= until) return { result: 'timeout' };
    await _sleep(POLL_MS);
  }
}

/** Il lavoro nuovo; null se l'apparato ne ha gia' uno in corso o ce ne sono troppi (il controllo e' qui, SENZA attese in mezzo: due richieste insieme non passano entrambe). */
function _newJob(kind, r, file, isTest) {
  _prune();
  if (_active().some((x) => _key(x.projectId, x.nodeId) === _key(r.device.projectId, r.device.nodeId)) || _active().length >= MAX_ACTIVE) return null;
  const j = { id: crypto.randomBytes(8).toString('hex'), kind, projectId: r.device.projectId, nodeId: r.device.nodeId, device: r.device.name, file, provider: r.restorer.id, state: 'running', phase: kind === 'dry' ? 'dry' : 'safety', safety: null, step: null, code: null, isTest: !!isTest, startedAt: Date.now() };
  _jobs.set(j.id, j);
  return j;
}
function _fail(j, code) { j.state = 'failed'; j.phase = 'done'; j.code = code; j.endedAt = Date.now(); }

/** I controlli comuni a prova e ripristino. → { r } o { error } */
async function _precheck(projectId, nodeId, file, now) {
  const r = resolve(projectId, nodeId);
  if (!r.ok) return { error: r.code };
  if (typeof file !== 'string' || !/^[A-Za-z0-9._-]{1,120}$/.test(file)) return { error: 'no-version' };
  let list;
  try { list = await r.lister.list({ config: r.lcfg, now }, Object.assign({}, r.device)); } catch (e) { return { error: String((e && e.code) || 'error').slice(0, 40) }; }
  if (!list.some((v) => v.name === file)) return { error: 'no-version' };       // solo una di quelle elencate
  if (_active().some((j) => _key(j.projectId, j.nodeId) === _key(projectId, nodeId))) return { error: 'busy' };
  if (_active().length >= MAX_ACTIVE) return { error: 'busy-global' };
  return { r, list };
}

/** «Prova a secco»: lo strumento esegue il modello di ripristino in modalita' di controllo (non scrive). → { job } o { error } */
async function startDry(projectId, nodeId, file, actor, now) {
  const t = Number.isFinite(now) ? now : Date.now();
  const c = await _precheck(projectId, nodeId, file, t);
  if (c.error) return { error: c.error };
  const j = _newJob('dry', c.r, file, false);
  if (!j) return { error: 'busy' };
  _log(actor, 'deviceBackup.restore.dry', j, undefined);
  (async () => {
    try {
      const out = await c.r.restorer.restore({ config: c.r.rcfg, now: Date.now() }, Object.assign({}, c.r.device), { name: file }, { dryRun: true });
      j.step = 'running';
      const w = await _wait(c.r.restorer, c.r.rcfg, out.taskId, STEP_TIMEOUT_MS);
      if (w.result === 'success') { j.step = 'success'; j.state = 'success'; j.phase = 'done'; j.endedAt = Date.now(); _dry.set(_key(projectId, nodeId) + ':' + file, { at: Date.now() }); }
      else { j.step = 'failed'; _fail(j, w.result === 'failed' ? 'dry-failed' : w.result); }
    } catch (e) { j.step = 'failed'; _fail(j, String((e && e.code) || 'error').slice(0, 40)); }
    _log(actor, 'deviceBackup.restore.dry.end', j, j.state === 'success');
  })();
  return { job: _view(j) };
}

/**
 * Il ripristino VERO. `confirm` = l'id dell'apparato scelto nel menu (deve essere quello che si ripristina); `isTest` = «era una prova».
 * → { job } o { error: 'confirm-mismatch' | 'dry-required' | 'too-soon' | 'busy' | 'busy-global' | 'no-version' | … }
 */
async function startRestore(projectId, nodeId, opts, actor, now) {
  const t = Number.isFinite(now) ? now : Date.now();
  const o = opts && typeof opts === 'object' ? opts : {};
  const c = await _precheck(projectId, nodeId, o.file, t);
  if (c.error) return { error: c.error };
  if (String(o.confirm == null ? '' : o.confirm) !== String(c.r.node.id)) return { error: 'confirm-mismatch' };
  const dk = _key(projectId, nodeId) + ':' + o.file;
  const d = _dry.get(dk);
  if (!d || t - d.at > DRY_VALID_MS) return { error: 'dry-required' };
  const last = _lastStart.get(_key(projectId, nodeId));
  if (last && t - last < GAP_MS) return { error: 'too-soon' };
  const j = _newJob('restore', c.r, o.file, o.isTest === true);
  if (!j) return { error: 'busy' };
  _lastStart.set(_key(projectId, nodeId), t);
  _dry.delete(dk);                                                   // una prova a secco vale per UN ripristino
  _log(actor, 'deviceBackup.restore.start', j, undefined);
  const { r } = c;
  (async () => {
    try {
      // 4 · il backup di sicurezza: deve riuscire E il file nuovo deve comparire nella cartella
      j.safety = 'running';
      const before = new Set(c.list.map((v) => v.name));
      const newestBefore = c.list.length ? c.list[0].at : 0;
      const sb = await r.restorer.run({ config: r.rcfg, now: Date.now() }, Object.assign({}, r.device));
      const sw = await _wait(r.restorer, r.rcfg, sb.taskId, STEP_TIMEOUT_MS);
      if (sw.result !== 'success') { j.safety = 'failed'; return _fail(j, sw.result === 'failed' ? 'safety-failed' : 'safety-' + sw.result); }
      let seen = false;
      const until = Date.now() + FILE_WAIT_MS;
      for (;;) {
        let now2 = [];
        try { now2 = await r.lister.list({ config: r.lcfg, now: Date.now() }, Object.assign({}, r.device)); } catch (_) { now2 = []; }
        if (now2.some((v) => !before.has(v.name)) || (now2.length && now2[0].at > newestBefore)) { seen = true; break; }
        if (Date.now() >= until) break;
        await _sleep(Math.min(POLL_MS, 500));
      }
      if (!seen) { j.safety = 'failed'; return _fail(j, 'safety-no-file'); }
      j.safety = 'success'; j.stepAt = Date.now();
      // 5 · il ripristino
      j.phase = 'restore'; j.step = 'running';
      const rs = await r.restorer.restore({ config: r.rcfg, now: Date.now() }, Object.assign({}, r.device), { name: o.file }, { dryRun: false });
      const rw = await _wait(r.restorer, r.rcfg, rs.taskId, STEP_TIMEOUT_MS);
      if (rw.result !== 'success') { j.step = 'failed'; return _fail(j, rw.result === 'failed' ? 'restore-failed' : 'restore-' + rw.result); }
      j.step = 'success'; j.state = 'success'; j.phase = 'done'; j.endedAt = Date.now();
      // 6 · «era una prova»: la prova diventa un fatto misurato
      if (j.isTest) store.recordTest(projectId, nodeId, { file: o.file }, Date.now());
    } catch (e) {
      if (j.phase === 'restore') j.step = 'failed'; else if (j.safety === 'running') j.safety = 'failed';
      _fail(j, String((e && e.code) || 'error').slice(0, 40));
    } finally {
      if (!j.endedAt) j.endedAt = Date.now();
      _log(actor, 'deviceBackup.restore.end', j, j.state === 'success');
    }
  })();
  return { job: _view(j) };
}

/** Lo stato di un lavoro (per chi sta guardando). */
function getJob(id) { const j = _jobs.get(String(id)); return j ? _view(j) : null; }

/** Solo per i test. */
function _reset() { _jobs.clear(); _dry.clear(); _lastStart.clear(); }

module.exports = { versions, startDry, startRestore, getJob, resolve, DRY_VALID_MS, _reset };

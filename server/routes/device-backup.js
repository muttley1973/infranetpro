'use strict';
// ============================================================
//  Router dei backup degli apparati.
//    GET  /api/device-backup/observations?project=ID   cosa hanno visto gli strumenti (chi e' entrato) + le fonti registrate
//    POST /api/device-backup/sync                       (amministratore) legge adesso gli strumenti
//    POST /api/projects/:id/device-backup/run           (voce «devicebackup.run») lancia il backup di UN apparato con la fonte che lo sa fare
//    GET  /api/projects/:id/device-backup/restore/versions?node=ID · POST …/restore/dry · POST …/restore/start · GET …/restore/jobs/:job   (SOLO amministratore) il ripristino, con i suoi freni (server/device-backup-restore.js)
//  Le osservazioni stanno in un file a lato dei progetti (server/device-backup-store.js): leggerle non muove l'ETag di nessun progetto.
// ============================================================
const express = require('express');
const auth = require('../../auth');
const providers = require('../device-backup-providers');
const sync = require('../device-backup-sync');
const store = require('../device-backup-store');
const { safeProjectId, loadProject } = require('../projects-store');
const settings = require('../settings-store');
const B = require('../../lib/device-backup');
const restore = require('../device-backup-restore');
const { nodeOsCode } = require('../../lib/os-icon');

const router = express.Router();

/** I metodi per cui il ripristino e' pronto: c'e' chi ripristina (con il suo modello) E chi elenca le versioni. */
function _restoreMethods() {
  if (!settings.getDeviceBackupRestoreEnabled()) return [];   // spento: nessun apparato mostra «Ripristina…»
  const all = providers.all();
  const listers = new Set();
  for (const p of all) if (p.capabilities.list && providers.configOf(p.id)) for (const m of p.methods) listers.add(m);
  const out = new Set();
  for (const p of all) {
    if (!(p.capabilities.restore && p.capabilities.run && typeof p.status === 'function')) continue;
    const c = providers.configOf(p.id);
    if (c && (c.restoreTemplateId || Object.keys(c.byOs || {}).some((k) => c.byOs[k].restoreTemplateId))) for (const m of p.methods) if (listers.has(m)) out.add(m);
  }
  return [...out];
}

/** I modelli in uso e quelli che lo strumento offre (nessun segreto): per il menu della scheda dell'apparato e per sapere quale modello vale. */
async function _templateCfg() {
  for (const p of providers.all()) {
    if (typeof p.templates !== 'function') continue;
    const c = providers.configOf(p.id);
    if (!c) continue;
    const list = await Promise.resolve().then(() => p.templates(c)).catch(() => []);
    return { provider: p.id, methods: p.methods.slice(), defaults: { backup: c.templateId || 0, restore: c.restoreTemplateId || 0 }, byOs: c.byOs || {}, list };
  }
  return null;
}

router.get('/api/device-backup/observations', async (req, res) => {
  const id = safeProjectId(req.query.project);
  if (id === null) return res.status(400).json({ ok: false, code: 'bad-project', error: 'project non valido' });
  const last = sync.lastResult();
  res.json({ ok: true, observations: store.readProject(id), tests: store.readTests(id), restoreMethods: _restoreMethods(), templateCfg: await _templateCfg(), providers: providers.describe().map((p) => Object.assign(p, { configured: !!providers.configOf(p.id) })), lastSync: last ? last.at : null });
});

router.post('/api/device-backup/sync', auth.requireAdmin, async (req, res) => {
  try { const r = await sync.syncAll(Date.now()); res.json({ ok: true, busy: r.busy, results: r.results }); }
  catch (_) { res.status(500).json({ ok: false, code: 'sync-failed', error: 'lettura non riuscita' }); }
});

// ── «Esegui backup ora»: UN apparato, UNA fonte ────────────────────────────────────────────────────────────────────
// Il nome che va allo strumento si ricava QUI dal progetto (mai dal browser): hostKey, solo A-Za-z0-9._-. Un lancio al minuto per apparato.
const RUN_GAP_MS = 60000;
const _lastRun = new Map();

router.post('/api/projects/:id/device-backup/run', auth.requireCap('devicebackup.run'), express.json({ limit: '5kb' }), async (req, res) => {
  const pid = safeProjectId(req.params.id);
  if (pid === null) return res.status(400).json({ ok: false, code: 'bad-project' });
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const nodeId = typeof body.node === 'string' ? body.node : '', source = typeof body.source === 'string' ? body.source : '';
  const p = providers.get(source);
  if (!p || !p.capabilities.run) return res.status(400).json({ ok: false, code: 'no-run' });
  const config = providers.configOf(source);
  if (!config) return res.status(409).json({ ok: false, code: 'not-configured' });
  const node = (() => { try { const pr = loadProject(pid); return ((pr && pr.state && pr.state.nodes) || []).find((n) => n && String(n.id) === nodeId) || null; } catch (_) { return null; } })();
  if (!node) return res.status(404).json({ ok: false, code: 'no-node' });
  if (!node.backup || p.methods.indexOf(String(node.backup.method || '')) < 0) return res.status(400).json({ ok: false, code: 'bad-method' });
  const key = B.hostKey(node);
  if (!key) return res.status(400).json({ ok: false, code: 'no-name' });
  const os = nodeOsCode(node) || '';
  if (!B.templateFor(node, config, 'backup', os).id) return res.status(409).json({ ok: false, code: 'no-template' });   // ne' del dispositivo, ne' della tabella, ne' il predefinito: non si indovina
  const now = Date.now();
  for (const [k, t] of _lastRun) if (now - t > RUN_GAP_MS) _lastRun.delete(k);
  const gk = source + ':' + pid + ':' + nodeId;
  if (_lastRun.has(gk)) return res.status(429).json({ ok: false, code: 'too-soon' });
  if (sync.watchCount() >= sync.MAX_WATCH) return res.status(429).json({ ok: false, code: 'busy' });
  const device = { key, projectId: pid, nodeId: String(node.id), name: String(node.name || node.id), os, own: { templateId: node.backup.templateId, restoreTemplateId: node.backup.restoreTemplateId } };
  let out;
  try { out = await p.run({ config, now }, Object.assign({}, device)); }
  catch (e) { const code = String((e && e.code) || 'error').slice(0, 40); return res.status(code === 'template-gone' || code === 'no-template' ? 409 : 502).json({ ok: false, code }); }
  _lastRun.set(gk, now);
  store.record([{ projectId: pid, nodeId: device.nodeId, source, status: 'running' }], now);   // «in corso» subito: lo strumento lo confermera' o lo smentira'
  sync.watch(p, device);
  const who = (req.session && req.session.user && (req.session.user.username || req.session.user.id)) || '?';
  try { settings.logEvent({ by: String(who), what: 'deviceBackup.run', channel: source, target: device.name }); } catch (_) { /* il registro non ferma il lancio */ }
  res.json({ ok: true, taskId: out && out.taskId != null ? out.taskId : null });
});

// ── Il ripristino (solo amministratore) ───────────────────────────────────────────────────────────────────────────────
const _who = (req) => String((req.session && req.session.user && (req.session.user.username || req.session.user.id)) || '?');
const _HTTP = { 'no-template': 409, 'template-gone': 409, 'no-node': 404, 'no-name': 400, 'no-restore': 409, 'restore-off': 409, 'no-list': 409, 'no-version': 400, 'confirm-mismatch': 400, 'dry-required': 409, 'too-soon': 429, busy: 429, 'busy-global': 429 };
const _fail = (res, code) => res.status(_HTTP[code] || 502).json({ ok: false, code: String(code || 'error').slice(0, 40) });
const _pid = (req, res) => { const pid = safeProjectId(req.params.id); if (pid === null) { res.status(400).json({ ok: false, code: 'bad-project' }); return null; } return pid; };
const _str = (v) => (typeof v === 'string' ? v : '');

router.get('/api/projects/:id/device-backup/restore/versions', auth.requireAdmin, async (req, res) => {
  const pid = _pid(req, res); if (pid === null) return;
  const r = await restore.versions(pid, _str(req.query.node), Date.now());
  if (!r.ok) return _fail(res, r.code);
  res.json({ ok: true, versions: r.versions });
});

router.post('/api/projects/:id/device-backup/restore/dry', auth.requireAdmin, express.json({ limit: '5kb' }), async (req, res) => {
  const pid = _pid(req, res); if (pid === null) return;
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const r = await restore.startDry(pid, _str(b.node), _str(b.file), _who(req), Date.now());
  if (r.error) return _fail(res, r.error);
  res.json({ ok: true, job: r.job });
});

router.post('/api/projects/:id/device-backup/restore/start', auth.requireAdmin, express.json({ limit: '5kb' }), async (req, res) => {
  const pid = _pid(req, res); if (pid === null) return;
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const r = await restore.startRestore(pid, _str(b.node), { file: _str(b.file), confirm: _str(b.confirm), isTest: b.isTest === true }, _who(req), Date.now());
  if (r.error) return _fail(res, r.error);
  res.json({ ok: true, job: r.job });
});

router.get('/api/projects/:id/device-backup/restore/jobs/:job', auth.requireAdmin, (req, res) => {
  const pid = _pid(req, res); if (pid === null) return;
  const j = restore.getJob(req.params.job);
  if (!j || String(j.projectId) !== String(pid)) return res.status(404).json({ ok: false, code: 'no-job' });
  res.json({ ok: true, job: j });
});

module.exports = router;

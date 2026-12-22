'use strict';
// ============================================================
//  Router dei backup degli apparati.
//    GET  /api/device-backup/observations?project=ID   cosa hanno visto gli strumenti (chi e' entrato) + le fonti registrate
//    POST /api/device-backup/sync                       (amministratore) legge adesso gli strumenti
//    POST /api/projects/:id/device-backup/run           (voce «devicebackup.run») lancia il backup di UN apparato con la fonte che lo sa fare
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

const router = express.Router();

router.get('/api/device-backup/observations', (req, res) => {
  const id = safeProjectId(req.query.project);
  if (id === null) return res.status(400).json({ ok: false, code: 'bad-project', error: 'project non valido' });
  const last = sync.lastResult();
  res.json({ ok: true, observations: store.readProject(id), providers: providers.describe().map((p) => Object.assign(p, { configured: !!providers.configOf(p.id) })), lastSync: last ? last.at : null });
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
  const now = Date.now();
  for (const [k, t] of _lastRun) if (now - t > RUN_GAP_MS) _lastRun.delete(k);
  const gk = source + ':' + pid + ':' + nodeId;
  if (_lastRun.has(gk)) return res.status(429).json({ ok: false, code: 'too-soon' });
  if (sync.watchCount() >= sync.MAX_WATCH) return res.status(429).json({ ok: false, code: 'busy' });
  const device = { key, projectId: pid, nodeId: String(node.id), name: String(node.name || node.id) };
  let out;
  try { out = await p.run({ config, now }, Object.assign({}, device)); }
  catch (e) { return res.status(502).json({ ok: false, code: String((e && e.code) || 'error').slice(0, 40) }); }
  _lastRun.set(gk, now);
  store.record([{ projectId: pid, nodeId: device.nodeId, source, status: 'running' }], now);   // «in corso» subito: lo strumento lo confermera' o lo smentira'
  sync.watch(p, device);
  const who = (req.session && req.session.user && (req.session.user.username || req.session.user.id)) || '?';
  try { settings.logEvent({ by: String(who), what: 'deviceBackup.run', channel: source, target: device.name }); } catch (_) { /* il registro non ferma il lancio */ }
  res.json({ ok: true, taskId: out && out.taskId != null ? out.taskId : null });
});

module.exports = router;

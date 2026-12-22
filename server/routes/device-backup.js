'use strict';
// ============================================================
//  Router dei backup degli apparati.
//    GET  /api/device-backup/observations?project=ID   cosa hanno visto gli strumenti (chi e' entrato) + le fonti registrate
//    POST /api/device-backup/sync                       (amministratore) legge adesso gli strumenti
//  Le osservazioni stanno in un file a lato dei progetti (server/device-backup-store.js): leggerle non muove l'ETag di nessun progetto.
// ============================================================
const express = require('express');
const auth = require('../../auth');
const providers = require('../device-backup-providers');
const sync = require('../device-backup-sync');
const store = require('../device-backup-store');
const { safeProjectId } = require('../projects-store');

const router = express.Router();

router.get('/api/device-backup/observations', (req, res) => {
  const id = safeProjectId(req.query.project);
  if (id === null) return res.status(400).json({ ok: false, code: 'bad-project', error: 'project non valido' });
  const last = sync.lastResult();
  res.json({ ok: true, observations: store.readProject(id), providers: providers.describe(), lastSync: last ? last.at : null });
});

router.post('/api/device-backup/sync', auth.requireAdmin, async (req, res) => {
  try { const r = await sync.syncAll(Date.now()); res.json({ ok: true, busy: r.busy, results: r.results }); }
  catch (_) { res.status(500).json({ ok: false, code: 'sync-failed', error: 'lettura non riuscita' }); }
});

module.exports = router;

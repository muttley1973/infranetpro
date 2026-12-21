'use strict';
// ============================================================
//  Router del backup — solo amministratore, ogni rotta.
//    GET  /api/backup            cosa c'e' ora, parte per parte (mai il contenuto)
//    POST /api/backup/download   { parts, projects?, password?, noCredentials? } → il file
//    POST /api/backup/preview    il file (corpo grezzo) + intestazione X-Backup-Password → cosa contiene e cosa cambierebbe
//    POST /api/backup/restore    il file (corpo grezzo) + X-Backup-Password, X-Backup-Parts, X-Backup-Projects → riscrive
//  La password viaggia in un'intestazione (e' un corpo grezzo: non c'e' un JSON dove metterla) e non si registra da nessuna parte.
//  Il corpo grezzo si legge DOPO il controllo dell'amministratore, come l'esportazione PDF: una richiesta anonima non fa leggere nulla.
// ============================================================
const express = require('express');
const auth = require('../../auth');
const backup = require('../backup');
const settings = require('../settings-store');

const router = express.Router();
const MAX_MB = Math.max(1, parseInt(process.env.INFRANET_BACKUP_MAX_MB, 10) || 512);
const raw = express.raw({ type: () => true, limit: MAX_MB + 'mb' });

const _who = (req) => (req.session && req.session.user && (req.session.user.username || req.session.user.id)) || '?';
const _pass = (req) => { const h = req.get('X-Backup-Password'); if (!h) return ''; try { return decodeURIComponent(h); } catch (_) { return h; } };
const _list = (v) => String(v || '').split(',').map((s) => s.trim()).filter(Boolean);

const STATUS = { 'need-password': 400, 'weak-password': 400, 'no-parts': 400, 'credentials-part': 400, 'bad-password': 403, 'not-backup': 400,
  corrupt: 400, 'too-new': 409, nothing: 400, 'autocopy-failed': 500, 'bad-entry': 400, 'too-big': 413 };
function _fail(res, e) {
  if (e && e.name === 'BackupError') return res.status(STATUS[e.code] || 400).json({ ok: false, code: e.code, error: e.message });
  return res.status(500).json({ ok: false, code: 'backup-failed', error: String((e && e.message) || e) });
}
const _log = (req, what, fields) => { try { settings.logEvent({ by: _who(req), what, fields }); } catch (_) { /* il registro non blocca */ } };

router.use('/api/backup', auth.requireAdmin);

router.get('/api/backup', (req, res) => {
  try { res.json({ ok: true, ...backup.describe(), maxMb: MAX_MB }); } catch (e) { _fail(res, e); }
});

router.post('/api/backup/download', async (req, res) => {
  try {
    const b = req.body || {};
    const r = await backup.create({ parts: b.parts, projectIds: Array.isArray(b.projects) ? b.projects : null, password: b.password, noCredentials: !!b.noCredentials });
    _log(req, 'backup.download', Object.keys(r.meta.parts));
    res.set('Content-Type', 'application/octet-stream');
    res.set('Content-Disposition', `attachment; filename="${r.name}"`);
    res.set('Cache-Control', 'no-store');
    res.send(r.buffer);
  } catch (e) { _fail(res, e); }
});

router.post('/api/backup/preview', raw, async (req, res) => {
  try {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ ok: false, code: 'not-backup', error: 'nessun file' });
    res.json({ ok: true, ...(await backup.inspect(req.body, _pass(req))) });
  } catch (e) { _fail(res, e); }
});

router.post('/api/backup/restore', raw, async (req, res) => {
  try {
    if (req.get('X-Backup-Confirm') !== 'yes') return res.status(400).json({ ok: false, code: 'not-confirmed', error: 'ripristino non confermato' });
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ ok: false, code: 'not-backup', error: 'nessun file' });
    const ids = req.get('X-Backup-Projects');
    const r = await backup.restore(req.body, _pass(req), { parts: _list(req.get('X-Backup-Parts')), projectIds: ids == null ? null : _list(ids).map(Number) });
    _log(req, 'backup.restore', Object.keys(r.restored));
    res.json({ ok: true, ...r });
  } catch (e) { _fail(res, e); }
});

module.exports = router;

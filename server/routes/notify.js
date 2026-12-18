'use strict';
// ============================================================
//  server/routes/notify.js — dove nascono gli eventi delle notifiche che vengono dal BROWSER.
//    • POST /api/notify/verify — una Verifica è finita: `prev` e `next` sono il suo `lastVerify` di prima e di adesso ({ at, counts, banner }).
//      Il server decide se è una novità da raccontare (lib/notify-rules.js `verifyEvent`) e, se sì, la mette in coda: partirà quando
//      le regole lo permettono (frequenza, tetto, orari silenziosi). Solo amministratore (è chi lancia la Verifica).
//  I contenuti sono numeri e il nome del progetto: niente indirizzi, niente nomi di apparati, niente segreti.
// ============================================================
const express = require('express');
const auth = require('../../auth');
const rules = require('../../lib/notify-rules.js');
const queue = require('../notify-queue');

const router = express.Router();

// Solo numeri interi non negativi e un banner noto: qualsiasi altra cosa nel corpo si butta (il corpo arriva dal browser).
const _BANNERS = ['discrepancies', 'blind', 'aligned'];
function _lv(v) {
  if (!v || typeof v !== 'object') return null;
  const counts = {};
  const c = (v.counts && typeof v.counts === 'object') ? v.counts : {};
  for (const k of Object.keys(c).slice(0, 60)) if (/^[A-Za-z]{1,40}$/.test(k) && Number.isInteger(c[k]) && c[k] >= 0 && c[k] < 1e6) counts[k] = c[k];
  return { at: Number.isFinite(v.at) ? v.at : undefined, banner: _BANNERS.includes(v.banner) ? v.banner : null, counts };
}

router.post('/api/notify/verify', auth.requireAdmin, express.json({ limit: '20kb' }), (req, res) => {
  const b = (req.body && typeof req.body === 'object') ? req.body : {};
  const next = _lv(b.next);
  if (!next) return res.status(400).json({ ok: false, error: 'next' });
  const e = rules.verifyEvent(_lv(b.prev), next, String(b.project == null ? '' : b.project).slice(0, 80), b.lang === 'en' ? 'en' : 'it');
  if (!e) return res.json({ ok: true, queued: false });
  res.json({ ok: true, queued: queue.enqueueEvent(e).queued });
});

module.exports = router;

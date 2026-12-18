'use strict';
// ============================================================
//  Router GIRO AUTOMATICO sul server — config, stato e coda (lato lettura/gestione)
// ============================================================
// Tutto sta FUORI dal documento (`history/<id>/automation*.json`, server/history-store-fs.js): queste rotte non scrivono mai `<id>.json`,
// quindi l'ETag del progetto non si muove e chi ha il progetto aperto non riceve nessun conflitto (piano 18/12/2026, §3e). Le regole dei
// dati (validazione, tetti, niente segreti) stanno in lib/automation-state.js; qui si legge, si scrive e si risponde.
//
// Permessi: ogni rotta passa da `requireCap` (lib/permissions.js) con la sua capacita'. Di default solo l'amministratore. Un test legge
// questo file e fallisce se una rotta /automation arriva senza il cancello.
//
// Approvare una proposta NON la applica: dice al server «questa e' stata decisa». La modifica al documento la fa il browser (che tiene il
// documento vivo, con annulla e Salva con `If-Match`) PRIMA di chiamare la risoluzione, con la fotografia di «prima» gia' scattata.
const express = require('express');
const auth = require('../../auth');
const { HISTORY_DIR, loadProject, withProject, safeProjectId } = require('../projects-store');
const { createFsHistoryStore } = require('../history-store-fs');
const A = require('../../lib/automation-state');
const S = require('../../lib/automation-schedule');
const automation = require('../automation');   // il runner: chi fa partire il giro (instance() = quello vero, _setInstance() solo per le prove)

const router = express.Router();
const store = createFsHistoryStore({ baseDir: HISTORY_DIR });

const _lock = (id) => `${id}:automation`;   // una coda a parte: un giro non rallenta il Salva del documento
const _user = (req) => (req.session && req.session.user && (req.session.user.username || req.session.user.name)) || 'sistema';

function _project(req, res) {
  const id = safeProjectId(req.params.id);
  if (id === null || !loadProject(id)) { res.status(404).json({ ok: false, error: 'Project not found' }); return null; }
  return id;
}

function _readConfig(id) {
  const saved = store.readAutomation(id, 'config');
  return A.validateConfig(saved || {}).config;
}
function _readState(id) {
  const s = store.readAutomation(id, 'state');
  return (s && s.v === 1 && Array.isArray(s.history)) ? s : A.emptyState();
}
function _readQueue(id) {
  const q = store.readAutomation(id, 'queue');
  return (q && q.v === 1 && Array.isArray(q.items)) ? q : A.emptyQueue();
}

// Stato del giro + riassunto della coda + l'ORA e il FUSO del server (le fasce orarie sono del server, non del browser).
router.get('/api/projects/:id/automation', auth.requireCap('automation.view'), (req, res) => {
  const id = _project(req, res); if (id === null) return;
  const q = _readQueue(id);
  const config = _readConfig(id), state = _readState(id);
  const tz = S.safeTz(process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone);
  const now = Date.now();
  res.json({
    ok: true,
    config,
    state,
    queue: { rev: q.rev || 0, open: q.items.filter(i => i.status === 'new').length, total: q.items.length },
    // L'ora e il fuso sono del SERVER (le fasce valgono la'); `nextRuns` e' l'anteprima, calcolata con la STESSA funzione dello scheduler.
    server: Object.assign({ now, tz, enabledByEnv: process.env.INFRANET_AUTOMATION !== '0' },
      automation.instance().status(id),
      { nextRuns: config.enabled ? S.nextRunTimes(config, { lastRunAt: state.lastRun ? state.lastRun.endedAt : null, now, tz, count: 5 }) : [] }),
  });
});

// Accendere/spegnere, ogni quanto, le fasce. Un campo che manca tiene il valore di prima.
router.put('/api/projects/:id/automation/config', auth.requireCap('automation.configure'), async (req, res, next) => {
  const id = _project(req, res); if (id === null) return;
  try {
    await withProject(_lock(id), async () => {
      const v = A.validateConfig(req.body, _readConfig(id));
      if (!v.ok) return res.status(400).json({ ok: false, code: 'bad-config', problems: v.problems });
      store.saveAutomation(id, 'config', v.config);
      automation.instance().onConfigChanged(id);   // accende/spegne lo scheduler senza riavviare il server (no-op se il runner non e' partito)
      res.json({ ok: true, config: v.config });
    });
  } catch (e) { next(e); }
});

// «Esegui ora»: ignora le fasce (lo chiede una persona). Un giro dura minuti: di norma risponde 202 e lo stato dice come va; con `?wait=1`
// (script, prove) aspetta l'esito. Dell'esito esce solo il riassunto, mai il report interno.
router.post('/api/projects/:id/automation/run', auth.requireCap('automation.run'), async (req, res, next) => {
  const id = _project(req, res); if (id === null) return;
  try {
    if (automation.instance().status(id).running) return res.status(409).json({ ok: false, error: 'already-running' });
    const p = automation.instance().runNow(id, { trigger: 'manual' });
    if (req.query.wait === '1') {
      const r = await p;
      return res.json({ ok: true, result: { outcome: r.outcome, reason: r.reason || '', runId: r.runId, counts: r.counts || {} } });
    }
    p.catch((e) => console.warn('  [AUTOMAZIONE] giro manuale fallito: ' + (e && e.message)));
    res.status(202).json({ ok: true, accepted: true });
  } catch (e) { next(e); }
});

router.get('/api/projects/:id/automation/queue', auth.requireCap('automation.view'), (req, res) => {
  const id = _project(req, res); if (id === null) return;
  res.json({ ok: true, queue: _readQueue(id) });
});

// «Questa proposta e' stata decisa». Da `new` a `approved`/`rejected`, una volta sola; chi l'ha decisa lo dice la sessione.
router.post('/api/projects/:id/automation/queue/:itemId/resolve', auth.requireCap('automation.approve'), async (req, res, next) => {
  const id = _project(req, res); if (id === null) return;
  const itemId = String(req.params.itemId || '');
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(itemId)) return res.status(404).json({ ok: false, error: 'Not found' });
  try {
    await withProject(_lock(id), async () => {
      const r = A.resolveItem(_readQueue(id), itemId, { status: req.body && req.body.status, by: _user(req), now: Date.now() });
      if (!r.ok) {
        const code = { 'bad-status': 400, 'not-found': 404, 'not-open': 409 }[r.error] || 400;
        return res.status(code).json({ ok: false, error: r.error });
      }
      store.saveAutomation(id, 'queue', r.queue);
      res.json({ ok: true, item: r.item });
    });
  } catch (e) { next(e); }
});

module.exports = router;

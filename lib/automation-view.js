// ============================================================
// GIRO AUTOMATICO — cosa dice l'indicatore (UMD-lite, browser + Node · puro · vendor-neutral)
// ============================================================
// Dai dati che il server da' (`GET /api/projects/:id/automation`) alla DESCRIZIONE dell'indicatore nella sotto-header: che stato e' e quali
// chiavi di testo servono. Niente testo qui — la pagina traduce le chiavi (it/en) — e niente DOM. La regola e' quella dell'onesta' (V4): un giro
// che non e' andato bene si VEDE e non si confonde con uno riuscito. Ordine di precedenza:
//   in corso > ATTENZIONE > proposte da decidere > informazione > ok.
// «Attenzione» = fallito, interrotto, parziale, saltato per un PROBLEMA (nessun IP da verificare, progetto illeggibile…), o acceso nel progetto ma
// spento dal server. Un salto per SCELTA (fuori fascia, lavoro manuale in corso, un altro giro) e' solo informazione: il giro non e' perso.
(function (root, factory) {
  const api = factory(typeof module !== 'undefined' && module.exports ? require('./automation-state.js') : root.automationState || root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, { automationView: api });
})(typeof self !== 'undefined' ? self : this, function (A) {
  'use strict';

  function chipModel(data, _now) {
    if (!data || !data.config) return { kind: 'none' };
    const cfg = data.config, st = data.state || {}, q = data.queue || {}, srv = data.server || {};
    const last = st.lastRun || null;
    const open = q.open || 0;
    if (srv.running || st.running) return { kind: 'running', key: 'auto.chip.running', vars: {} };
    if (cfg.enabled && srv.enabledByEnv === false) return { kind: 'attention', key: 'auto.chip.envOff', vars: {} };
    if (last) {
      if (A.isAlarming(last.outcome, last.reason)) return { kind: 'attention', key: 'auto.chip.failed', vars: { at: last.endedAt, reasonKey: 'auto.reason.' + last.reason, streak: st.consecutiveFailures || 0, outcome: last.outcome } };
    }
    if (open > 0) return { kind: 'proposals', key: 'auto.chip.proposals', vars: { n: open } };
    if (last && last.outcome === 'skipped') return { kind: 'info', key: 'auto.chip.skipped', vars: { at: last.endedAt, reasonKey: 'auto.reason.' + last.reason } };
    if (last) return { kind: 'ok', key: 'auto.chip.ok', vars: { at: last.endedAt, nextAt: srv.scheduled && srv.nextAt ? srv.nextAt : null } };
    if (cfg.enabled) return { kind: 'info', key: 'auto.chip.waiting', vars: { nextAt: srv.nextAt || null } };   // acceso, non ancora girato
    return { kind: 'none' };
  }

  function reasonKeys() {
    return [].concat(A.SKIP_REASONS, A.FAIL_REASONS, A.PARTIAL_REASONS).map(r => 'auto.reason.' + r);
  }

  return { chipModel, reasonKeys };
});

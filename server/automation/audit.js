'use strict';
// ============================================================
//  Una riga nella STORIA (giornale delle modifiche) per un giro che NON e' andato bene
// ============================================================
// Il giornale tiene «chi/quando/cosa» del documento: un giro riuscito sarebbe rumore (uno ogni ora, per sempre), ma uno FALLITO, INTERROTTO,
// PARZIALE o saltato per un problema e' proprio la cosa che chi apre la Storia deve ritrovare (V4). Si scrive dal SERVER, direttamente nello
// store: non passa dalla rotta del client (`RUN_ACTIONS`), quindi un client non puo' falsificare una riga «auto-run».
// Il riepilogo e' fatto di CODICI («failed: timeout»), non di frasi: il server non ha la lingua della persona che aprira' la Storia.
const { foldAudit, buildAuditEntry } = require('../../lib/audit-log');
const A = require('../../lib/automation-state');

function noteRun(store, projectId, run) {
  if (!run || !A.isAlarming(run.outcome, run.reason)) return false;
  try {
    const entry = buildAuditEntry({
      ts: new Date(run.now).toISOString(), user: 'automazione', action: 'auto-run', target: run.trigger || '',
      summary: `${run.outcome}${run.reason ? ': ' + run.reason : ''}${run.detail ? ' · ' + A.safeText(run.detail, run.secrets, 120) : ''}`,
    });
    store.saveAudit(projectId, foldAudit(store.readAudit(projectId), [entry]));
    return true;
  } catch (_) { return false; }   // la storia e' un di piu': non deve mai far fallire il giro
}

module.exports = { noteRun };

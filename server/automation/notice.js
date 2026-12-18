'use strict';
// ============================================================
//  Dal giro automatico alle NOTIFICHE: un evento in coda quando c'e' qualcosa da dire (proposte nuove, un giro andato male)
// ============================================================
// Il giro nasce sul server, senza browser: gli eventi si mettono in coda da qui (server/notify-queue.js), e partono quando le regole lo
// permettono (frequenza, tetto, orari silenziosi). Cosa si dice: numeri, un codice di motivo noto e il nome del progetto (lib/notify-rules.js
// `automationEvent`) — mai indirizzi o nomi di apparati.
//
// ⚠️ Un guasto che dura NON deve far partire un avviso a ogni giro (uno all'ora, per sempre): si avvisa quando si PASSA da «a posto» a
// «non va», non a ogni giro che non va. Chi guarda se il giro precedente era gia' un problema e' `onRun`, sulla storia dello stato.
// Mai far fallire il giro per un avviso: ogni errore qui si inghiotte.
const rules = require('../../lib/notify-rules.js');
const A = require('../../lib/automation-state');

/** `env.notify(event)` e `env.lang()` sono opzionali: senza, non si avvisa niente (le prove del giro non toccano la coda vera). */
function makeNotifier(env, store) {
  const send = (kind, pid, p) => {
    try {
      if (!env || typeof env.notify !== 'function') return false;
      let name = '';
      try { const pr = env.loadProject && env.loadProject(pid); name = (pr && pr.name) || ''; } catch (_) { /* il nome e' un di piu' */ }
      const e = rules.automationEvent(kind, Object.assign({ project: name }, p), typeof env.lang === 'function' ? env.lang() : 'it');
      if (!e) return false;
      env.notify(e);
      return true;
    } catch (_) { return false; }
  };
  return {
    /** Un giro e' finito (o non e' partito): avvisa se e' un problema E il giro prima non lo era gia'. `run` = { outcome, reason, now }. */
    onRun(pid, run) {
      try {
        if (!run || !A.isAlarming(run.outcome, run.reason)) return false;
        const st = store && store.readAutomation(pid, 'state');
        const hist = (st && Array.isArray(st.history)) ? st.history : [];
        const prev = hist.length >= 2 ? hist[hist.length - 2] : null;   // l'ultima riga e' questo giro: quella di prima e' la penultima
        if (prev && A.isAlarming(prev.outcome, prev.reason)) return false;
        return send('run', pid, { outcome: run.outcome, reason: run.reason, at: run.now });
      } catch (_) { return false; }
    },
    /** Il giro ha messo in coda `added` proposte nuove. */
    onProposals(pid, added, at) { return send('proposals', pid, { added, at }); },
  };
}

module.exports = { makeNotifier };

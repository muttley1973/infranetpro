// ============================================================
// VIEWER-LOCK — cosa può fare un account «visualizzatore» nel pannello delle proprietà
// (UMD-lite, browser + Node · puro · vendor-neutral)
// ============================================================
// Il visualizzatore (ruolo `viewer`) guarda e basta: il server gli rifiuta ogni scrittura e il pulsante «Salva»
// è spento. Ma il pannello delle proprietà (a destra) era scrivibile: nei campi si poteva digitare, il documento
// si segnava «modificato» in memoria, e nessuno gli diceva che la modifica non sarebbe stata conservata. Il
// Multisito invece è tutto bloccato e lo dice. Qui sta la REGOLA, in un posto solo, perché la usano due strati:
//
//   · `src/app-viewer-lock.js` — il blocco VISIBILE: campi in sola lettura / disabilitati, bottoni spenti, la
//     scritta «Sola lettura» in cima al pannello;
//   · `src/app-delegation.js` — la GUARDIA: un evento che arriva da un controllo del pannello e non è sulla
//     lista qui sotto viene fermato PRIMA di raggiungere il gestore, anche se il blocco visibile l'avesse perso
//     (un frammento ridisegnato, un controllo nuovo di domani).
//
// ⚠️ La lista è delle azioni CONSENTITE, non di quelle vietate: una voce nuova nel pannello nasce BLOCCATA per il
// visualizzatore finché qualcuno non decide, leggendo cosa fa, che è solo navigazione o aspetto. Sbagliare in
// questo verso costa un bottone spento di troppo; sbagliare nell'altro, un visualizzatore che «scrive» di nuovo.

(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Azioni del pannello (`data-act`) che NON scrivono nel documento: aprono qualcosa, cambiano la selezione,
  // allargano o stringono le sezioni. Ognuna è stata letta nel suo gestore prima di entrare qui.
  const PANEL_READONLY_ACTS = Object.freeze([
    'props-expand-all', 'props-collapse-all', 'props-reset-sections',   // la fisarmonica: solo l'aspetto del pannello
    'pw-toggle',                                                       // l'occhio «mostra password»: solo il campo, a video
    'mgmt-open', 'vm-mgmt-open',                                       // apre l'indirizzo di gestione in un'altra scheda
    'vm-open', 'vm-back',                                              // dall'apparato alla VM e ritorno: cambia la selezione
    'ifh-open-port', 'wifi-assoc-open', 'link-seg-pick',               // sceglie una porta / un'associazione / un tratto di cavo
    'net-goto', 'prefix-expand',                                       // salta alla rete nell'elenco, apre/chiude una riga
  ]);
  const _consentite = new Set(PANEL_READONLY_ACTS);

  /**
   * La guardia della delegazione degli eventi: per un visualizzatore, un evento che nasce DENTRO il pannello va
   * fermato?
   *  · `toggle` (le sezioni a fisarmonica) passa sempre;
   *  · `click` passa solo se l'azione è sulla lista delle consentite;
   *  · ogni altro tipo (change / input / blur / focus / keydown / dragstart) è una modifica di un campo: si ferma.
   * @param {string} type  click | change | input | focus | blur | keydown | dragstart | toggle
   * @param {string} key   il valore dell'attributo (data-act, data-change…)
   */
  function viewerBlocksPanelEvent(type, key) {
    if (type === 'toggle') return false;
    if (type === 'click') return !_consentite.has(String(key));
    return true;
  }

  // Un campo di TESTO si mette in sola lettura (`readOnly`): resta selezionabile e copiabile — un IP o un MAC si
  // copiano anche senza il diritto di cambiarli. Tutto il resto (menu a tendina, spunte, colori, bottoni) si
  // disabilita, perché `readOnly` per loro non esiste.
  const _TESTUALI = new Set(['', 'text', 'number', 'date', 'password', 'search', 'email', 'url', 'tel', 'time', 'datetime-local', 'month', 'week']);

  /** @returns {'readonly'|'disabled'|null} come si blocca un controllo (null = non è un campo né un bottone) */
  function fieldLockKind(tag, type) {
    const tg = String(tag || '').toLowerCase();
    const ty = String(type || '').toLowerCase();
    if (tg === 'textarea') return 'readonly';
    if (tg === 'select' || tg === 'button') return 'disabled';
    if (tg === 'input') return _TESTUALI.has(ty) ? 'readonly' : 'disabled';
    return null;
  }

  return { PANEL_READONLY_ACTS, viewerBlocksPanelEvent, fieldLockKind };
});

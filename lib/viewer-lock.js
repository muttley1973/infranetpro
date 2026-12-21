// ============================================================
// VIEWER-LOCK — cosa può fare un account «visualizzatore» nel pannello delle proprietà
// (UMD-lite, browser + Node · puro · vendor-neutral)
// ============================================================
// Il visualizzatore (ruolo `viewer`) guarda e basta: il server gli rifiuta ogni scrittura e il pulsante «Salva»
// è spento. Ma il pannello delle proprietà (a destra) era scrivibile: nei campi si poteva digitare, il documento
// si segnava «modificato» in memoria, e nessuno gli diceva che la modifica non sarebbe stata conservata. Il
// Multisito invece è tutto bloccato e lo dice. Poi la stessa cosa è stata chiusa nella PLANIMETRIA e nel RACK (libreria,
// trascinamenti, Canc, Annulla, collegamenti, menu del rack e dei progetti). Qui sta la REGOLA, in un posto solo, perché
// la usano due strati:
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
    'support-sheet-open',                                              // apre la pagina «Chi chiamare» da stampare: sola lettura
    'backup-sheet-open',                                               // apre la pagina «Backup degli apparati» da stampare: sola lettura
    'net-goto', 'prefix-expand', 'vlan-expand',                        // salta alla rete nell'elenco, apre/chiude una riga (rete o VLAN)
    'power-goto',                                                      // dalla scheda Alimentazione al PDU che alimenta: cambia la selezione
    'power-cable-goto',                                                // dalla scheda del cavo di alimentazione a uno dei due apparati: cambia la selezione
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

  // I CONTENITORI dove OGNI controllo è bloccato tranne la lista delle consentite: il pannello delle proprietà e il
  // popover delle automazioni (impostazioni che finirebbero nel documento).
  const LOCKED_REGIONS_SELECTOR = '#props-panel, #automation-dropdown';

  // I comandi di SCRITTURA dell'ossatura dell'app (testata, menu, libreria, rack): fuori dai contenitori sopra non si può
  // elencare ciò che è consentito — sono centinaia, quasi tutti navigazione — e allora qui si elenca ciò che SCRIVE o apre
  // un flusso che scrive. Ogni voce è una `data-act` del file HTML; `test/viewer-lock.test.js` pretende che OGNUNA delle
  // azioni dell'ossatura sia classificata (scrive qui, oppure sta nella lista di quelle che non scrivono): una voce nuova
  // nell'HTML non può entrare senza che qualcuno decida da che parte sta.
  const VIEWER_OFF_ACTS = Object.freeze([
    'undo', 'redo',                                                                            // il giro della storia: cambia il documento
    'project-save', 'project-new', 'project-rename', 'project-duplicate', 'project-delete',    // i progetti: il server li rifiuta, qui non si offrono
    'rack-add', 'rack-rename', 'rack-on-floor', 'rack-unumber', 'rack-delete',                 // il menu del rack
    'rack-add-pair', 'rack-add-rear', 'rack-unlink-rear',                                      // il menu del rack: la coppia davanti + dietro
    'impexp-import-json', 'impexp-import-csv', 'csv-import', 'csv-file-pick',                  // importare dentro il progetto
    'disc-open', 'disc-run', 'disc-import', 'disc-new-search', 'disc-merge',                                 // «Scopri»: la scansione è dell'amministratore, e importa
    'run-drift-check',                                                                         // la Verifica scrive nel documento
    'dhcp-verify', 'dhcp-use', 'dhcp-file-pick', 'dhcp-fetch-live', 'dhcp-clear',              // i lease DHCP
    'dcim-open', 'dcim-test', 'dcim-save',                                                     // NetBox / DCIM
    'mgmt-proto-add', 'mgmt-proto-reset',                                                      // i protocolli di gestione
    'topo-crawl-run', 'topo-crawl-import',                                                     // la scoperta della topologia
    // Già nascosti a un visualizzatore dal markup (`admin-only`), o dentro finestre che si aprono solo da lì: qui per cintura e bretelle.
    'user-manager-open', 'um-create-user', 'tk-create', 'ai-settings-open', 'ai-cfg-save', 'ai-cfg-preview',
    'settings-open', 'settings-mail-save', 'settings-mail-test', 'settings-pw-replace', 'settings-pw-clear', 'settings-rules-save',   // «Impostazioni»: solo amministratore (la voce di menu è admin-only). Le schede Telegram/webhook sono disegnate dal modulo (non stanno nell'HTML): si aprono solo da lì, e le rotte sono da amministratore
  ]);
  const _spente = new Set(VIEWER_OFF_ACTS);

  /**
   * La guardia della delegazione degli eventi, per un visualizzatore.
   *  · un click su un comando della lista VIEWER_OFF_ACTS si ferma OVUNQUE;
   *  · dentro un contenitore bloccato vale la regola del pannello (viewerBlocksPanelEvent);
   *  · fuori da quelli, il resto passa: è navigazione.
   * @param {string} type  click | change | input | focus | blur | keydown | dragstart | toggle
   * @param {string} key   il valore dell'attributo (data-act, data-change…)
   * @param {boolean} inLockedRegion  l'elemento sta dentro LOCKED_REGIONS_SELECTOR
   */
  function viewerBlocksEvent(type, key, inLockedRegion) {
    if (type === 'click' && _spente.has(String(key))) return true;
    return inLockedRegion ? viewerBlocksPanelEvent(type, key) : false;
  }

  // ── il PASSATO (Time Machine) ──────────────────────────────────────────────────────────────────────────────────────────
  // Quando la pagina mostra una fotografia del progetto com'era (src/app-time-travel.js) vale TUTTO quello che vale per un
  // visualizzatore (le due liste qui sopra) e in piu' si fermano i comandi che, a un amministratore, farebbero una cosa sbagliata
  // SUL PASSATO: aprire l'assistente (le sue bozze si applicano al documento) e creare o ripristinare un punto dalla finestra Storia
  // (la fotografia «corrente» e' quella di allora: il ripristino salverebbe il passato come punto di sicurezza).
  // ⚠️ La TOPOLOGIA invece si vede, anche nel passato: aperta col clic normale legge solo il cablaggio documentato e i vicini salvati
  // NEL progetto (`topoCache`), cioe' quelli di allora; a non partire e' solo il suo AGGIORNAMENTO (tasto destro), che interroga la
  // rete di adesso: lo ferma la guardia in `discoverTopology(force)`.
  const PAST_OFF_ACTS = Object.freeze(['snap-create', 'snap-restore', 'storia-clear']);
  const _passato = new Set(PAST_OFF_ACTS);

  /** Come `viewerBlocksEvent`, per la pagina che mostra il passato: le stesse due liste, piu' PAST_OFF_ACTS (solo sul click). */
  function pastBlocksEvent(type, key, inLockedRegion) {
    if (type === 'click' && _passato.has(String(key))) return true;
    return viewerBlocksEvent(type, key, inLockedRegion);
  }

  // ── il TECNICO ─────────────────────────────────────────────────────────────────────
  // Un tecnico scrive l'inventario (rack, apparati, porte, cavi) dei progetti che un amministratore gli ha assegnato, e basta: i
  // comandi che chiamano una rotta da amministratore (progetti, scoperta, Verifica, DHCP, NetBox, topologia, utenti, token, assistente)
  // il server li rifiuta con 403. Qui si spengono anche nella pagina, cosi' non offrono un gesto che finisce in un errore. L'import
  // JSON e' fra questi: un progetto importato porta con se' la configurazione SNMP, e il salvataggio del tecnico la respingerebbe,
  // lasciando la pagina «modificata» senza modo di salvare. Per un tecnico su un progetto NON assegnato vale tutto VIEWER_OFF_ACTS.
  const TECHNICIAN_OFF_ACTS = Object.freeze([
    'project-new', 'project-rename', 'project-duplicate', 'project-delete',
    'impexp-import-json',
    'disc-open', 'disc-run', 'disc-import', 'disc-new-search', 'disc-merge',
    'run-drift-check',
    'dhcp-verify', 'dhcp-use', 'dhcp-file-pick', 'dhcp-fetch-live', 'dhcp-clear',
    'dcim-open', 'dcim-test', 'dcim-save',
    'topo-crawl-run', 'topo-crawl-import',
    'user-manager-open', 'um-create-user', 'tk-create', 'ai-settings-open', 'ai-cfg-save', 'ai-cfg-preview',
    'settings-open', 'settings-mail-save', 'settings-mail-test', 'settings-pw-replace', 'settings-pw-clear', 'settings-rules-save',   // «Impostazioni»: solo amministratore (la voce di menu è admin-only). Le schede Telegram/webhook sono disegnate dal modulo (non stanno nell'HTML): si aprono solo da lì, e le rotte sono da amministratore
  ]);
  // Un comando spento per il tecnico si ACCENDE se l'amministratore gli ha dato il permesso corrispondente (Impostazioni › Permessi).
  // Quelli che non stanno qui (utenti, impostazioni, token, assistente, configurazione NetBox) restano sempre spenti.
  const TECHNICIAN_ACT_CAPS = Object.freeze({
    'project-new': 'project.create', 'project-rename': 'project.save', 'project-duplicate': 'project.copy', 'project-delete': 'project.delete',
    'impexp-import-json': 'project.save',
    'disc-open': 'network.poll', 'disc-run': 'network.poll', 'disc-import': 'network.poll', 'disc-new-search': 'network.poll', 'disc-merge': 'network.poll',
    'run-drift-check': 'network.poll',
    'dhcp-verify': 'network.poll', 'dhcp-use': 'network.poll', 'dhcp-file-pick': 'network.poll', 'dhcp-fetch-live': 'network.poll', 'dhcp-clear': 'network.poll',
    'topo-crawl-run': 'network.poll', 'topo-crawl-import': 'network.poll',
    'dcim-open': 'network.netbox',
  });
  const _tecnico = new Set(TECHNICIAN_OFF_ACTS);

  /** La guardia per un tecnico che puo' scrivere: ferma il click su un comando che il server gli rifiuterebbe. */
  function technicianBlocksEvent(type, key) {
    return type === 'click' && _tecnico.has(String(key));
  }

  return { PANEL_READONLY_ACTS, VIEWER_OFF_ACTS, PAST_OFF_ACTS, TECHNICIAN_OFF_ACTS, TECHNICIAN_ACT_CAPS, LOCKED_REGIONS_SELECTOR, viewerBlocksPanelEvent, viewerBlocksEvent, pastBlocksEvent, technicianBlocksEvent, fieldLockKind };
});

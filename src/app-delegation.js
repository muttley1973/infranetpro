// ============================================================
// DELEGATION — harness di event delegation (ritiro onclick inline, ASSE B)
// ------------------------------------------------------------
// Rimpiazza gli handler inline (onclick/onchange/oninput — che risolvono la fn
// su window via expose()) con un attributo `data-*` + UN listener delegato sul
// document per tipo di evento. Il registro mappa key -> funzione IMPORTATA
// (nessun window). Man mano che le superfici migrano, le funzioni escono da
// expose() e il ponte `window.*` si assottiglia verso la cancellazione di
// _bridge.js (fine ASSE B). Vedi [[frontend-architettura-stato]] · [[migrazione-esm-esbuild]].
//
// UN attributo per TIPO di evento, cosi' lo stesso elemento puo' portare in modo
// indipendente piu' azioni (es. una search box: input + focus + keydown):
//     click   -> data-act      (bottoni, voci di menu)
//     change  -> data-change    (select, checkbox, input file, number "committato")
//     input   -> data-input     (typing live su text/number/textarea)
//     focus   -> data-focus     (ripristino/azione al focus; usa `focusin` che fa bubbling)
//     blur    -> data-blur      (commit del campo alla perdita di focus; usa `focusout` che fa bubbling)
//     keydown -> data-keydown    (navigazione da tastiera; la fn riceve l'evento)
//     toggle  -> data-toggle     (<details> fisarmonica; `toggle` NON fa bubbling →
//                                 si delega in FASE DI CATTURA sul document)
//
// USO:  registerClickActions({  undo: () => undo() });
//       registerChangeActions({ 'rack-size': (el) => updateRackSize(el.value) });
//       registerInputActions({  'palette-filter': (el) => filterPaletteItems(el.value) });
//       registerFocusActions({  'global-search': (el) => handleSearchInput(el.value) });
//       registerKeydownActions({ 'global-search': (el, ev) => handleSearchKey(ev) });
//       registerToggleActions({ 'props-section': (el) => setPropsSectionState(el.dataset.section, el.open) });
//       initDelegation();   // UNA volta (in bindEventsOnce)
//   HTML/template:  <button data-act="undo">…</button>
//                   <select data-change="rack-size">…</select>
//                   <input  data-input="palette-filter">
//                   <input  data-input="global-search" data-focus="global-search" data-keydown="global-search">
// Gli eventuali argomenti si leggono dall'elemento DENTRO la funzione: fn(el, ev)
// riceve l'elemento (per el.value / el.checked / el.dataset.*) e l'evento.
// NB: `focus` non fa bubbling -> per la delegazione si aggancia `focusin` (che bubbling lo fa),
// tenendo pero' la chiave-tipo interna "focus".
//
// NB: questo modulo NON tocca window/_bridge — è il primo pezzo di codice
// frontend nato SENZA ponte (obiettivo finale della migrazione).
// ============================================================

import { viewerBlocksEvent, pastBlocksEvent, technicianBlocksEvent, LOCKED_REGIONS_SELECTOR } from '../lib/viewer-lock.js';
import { techActAllowed } from './app-viewer-lock.js';   // la guardia del visualizzatore (regola in lib/, testata)

// Un registro per tipo di evento + l'attributo HTML che ne porta la chiave.
const _reg = {
    click:     new Map(),
    change:    new Map(),
    input:     new Map(),
    focus:     new Map(),
    blur:      new Map(),
    keydown:   new Map(),
    dragstart: new Map(),
    toggle:    new Map(),
};
const _attr = {
    click:     'data-act',
    change:    'data-change',
    input:     'data-input',
    focus:     'data-focus',
    blur:      'data-blur',
    keydown:   'data-keydown',
    dragstart: 'data-dragstart',
    toggle:    'data-toggle',
};
// Nome dell'evento DOM realmente agganciato per tipo (focus -> focusin, blur -> focusout,
// entrambi bubbling; dragstart fa bubbling nativamente -> delega sul document).
const _domEvent = {
    click:     'click',
    change:    'change',
    input:     'input',
    focus:     'focusin',
    blur:      'focusout',
    keydown:   'keydown',
    dragstart: 'dragstart',
    toggle:    'toggle',
};
// L'evento `toggle` dei <details> NON fa bubbling: per delegarlo dal document si
// aggancia il listener in FASE DI CATTURA (document -> target). Gli altri tipi
// bubbling-abili (o resi tali via focusin) si agganciano in bubbling normale.
const _capturePhase = {
    toggle: true,
};

function _add(type, map) {
    const reg = _reg[type];
    for (const key of Object.keys(map)) {
        if (reg.has(key)) throw new Error('delegation: azione ' + type + ' duplicata "' + key + '"');
        reg.set(key, map[key]);
    }
}

/** Registra azioni click. map = { key: (el, ev) => void }. Errore se key duplicata. */
export function registerClickActions(map)  { _add('click', map); }
/** Registra azioni change (select/checkbox/file/number committato). Attributo data-change. */
export function registerChangeActions(map) { _add('change', map); }
/** Registra azioni input (typing live su text/number/textarea). Attributo data-input. */
export function registerInputActions(map)  { _add('input', map); }
/** Registra azioni focus (agganciate via `focusin`, che fa bubbling). Attributo data-focus. */
export function registerFocusActions(map)  { _add('focus', map); }
/** Registra azioni blur (commit alla perdita di focus; via `focusout`, che fa bubbling). Attributo data-blur. */
export function registerBlurActions(map)   { _add('blur', map); }
/** Registra azioni keydown (navigazione tastiera; la fn riceve l'evento). Attributo data-keydown. */
export function registerKeydownActions(map){ _add('keydown', map); }
/** Registra azioni dragstart (item della palette; la fn riceve l'evento drag). Attributo data-dragstart. */
export function registerDragstartActions(map){ _add('dragstart', map); }
/** Registra azioni toggle (<details> fisarmonica; delega in cattura). Attributo data-toggle.
 *  La fn riceve l'elemento <details>: legge el.open (stato nuovo) e el.dataset.* per gli argomenti. */
export function registerToggleActions(map){ _add('toggle', map); }

// Dispatch PURO per tipo: risale da `target` al primo [attr] del tipo, guarda il
// registro, invoca fn(el, ev). Ritorna true se ha gestito.
function _dispatch(type, target, ev) {
    const attr = _attr[type];
    const el = (target && typeof target.closest === 'function') ? target.closest('[' + attr + ']') : null;
    if (!el) return false;
    const key = el.getAttribute(attr);
    const fn = _reg[type].get(key);
    if (!fn) return false;
    if (_viewerBlocks(type, key, el)) return true;   // un visualizzatore non scrive dal pannello: l'evento si ferma qui
    fn(el, ev);
    return true;
}

// GUARDIA del visualizzatore (v. lib/viewer-lock.js). Il blocco VISIBILE (app-viewer-lock.js) mette i campi in sola lettura e
// spegne i bottoni; questa e' la rete sotto: se un controllo sfuggisse al blocco (un frammento ridisegnato, un bottone aggiunto
// domani) il suo gestore NON parte, e il documento non si sporca. Vale solo con `body.viewer-mode`: un click su un comando che
// SCRIVE (Annulla, rack, progetti, importazioni…) si ferma ovunque; dentro il pannello delle proprieta' e il popover delle
// automazioni si ferma tutto tranne le azioni consentite. Il resto dell'app e' invariato.
function _viewerBlocks(type, key, el) {
    if (typeof document === 'undefined' || !document.body) return false;
    const cl = document.body.classList;
    const viewer = cl.contains('viewer-mode'), passato = cl.contains('time-travel');
    // Un tecnico che puo' scrivere non e' in sola lettura, ma i comandi da amministratore non partono (v. TECHNICIAN_OFF_ACTS).
    if (!viewer && !passato) return cl.contains('technician-mode') && technicianBlocksEvent(type, key) && !techActAllowed(key);
    const dentro = typeof el.closest === 'function' && !!el.closest(LOCKED_REGIONS_SELECTOR);
    // Lo stesso blocco per chi guarda e basta e per chi sta guardando il PASSATO (Time Machine): v. lib/viewer-lock.js.
    return passato ? pastBlocksEvent(type, key, dentro) : viewerBlocksEvent(type, key, dentro);
}

// Esposti per test/diagnostica (uno per tipo).
export function dispatchClick(target, ev)   { return _dispatch('click', target, ev); }
export function dispatchChange(target, ev)  { return _dispatch('change', target, ev); }
export function dispatchInput(target, ev)   { return _dispatch('input', target, ev); }
export function dispatchFocus(target, ev)   { return _dispatch('focus', target, ev); }
export function dispatchBlur(target, ev)    { return _dispatch('blur', target, ev); }
export function dispatchKeydown(target, ev) { return _dispatch('keydown', target, ev); }
export function dispatchDragstart(target, ev){ return _dispatch('dragstart', target, ev); }
export function dispatchToggle(target, ev)   { return _dispatch('toggle', target, ev); }

// LA FINESTRA NON SPARISCE SE SELEZIONI UN TESTO E LASCI FUORI. Un `click` nasce sull'antenato comune di dove premi e di dove rilasci:
// selezionando il contenuto di un campo e rilasciando sullo sfondo, il bersaglio del click e' lo SFONDO, e ogni finestra che si chiude
// «se il click e' sullo sfondo» si chiudeva (perdendo quello che si stava scrivendo). Era gia' successo, e corretto una finestra alla volta
// (la sincronizzazione DCIM, i report a `mousedown`): qui la regola e' UNA, per tutte — i modali statici (`data-act="…-backdrop"`, gli
// `onclick` dei dialoghi di esportazione), il modale generico di conferma/richiesta e quelli dinamici. Un clic chiude solo se la
// pressione E il rilascio sono avvenuti sullo sfondo stesso; altrimenti l'evento si ferma PRIMA di arrivare a chi chiude.
// Un clic senza gesto (`detail` 0: tastiera, `el.click()` da codice) non ha nulla da controllare e passa.
const BACKDROP_SELECTOR = '.tool-modal-overlay, .drift-overlay, #modal-overlay, [data-act$="-backdrop"]';
function _installBackdropGuard(r) {
    let down = null, up = null;
    r.addEventListener('mousedown', (ev) => { down = ev.target; up = null; }, true);
    r.addEventListener('mouseup', (ev) => { up = ev.target; }, true);
    r.addEventListener('click', (ev) => {
        const t = ev.target;
        if (!t || typeof t.matches !== 'function' || !t.matches(BACKDROP_SELECTOR)) return;
        if (!ev.detail) return;
        if (down === t && up === t) return;
        ev.stopImmediatePropagation();
        ev.preventDefault();
    }, true);
}

let _inited = false;
/** Aggancia UNA sola volta i listener delegati sul document (idempotente). */
export function initDelegation(root) {
    if (_inited) return;
    _inited = true;
    const r = root || (typeof document !== 'undefined' ? document : null);
    if (!r) return;
    // Un listener delegato per TIPO interno; il nome DOM viene da _domEvent (focus->focusin).
    // toggle non fa bubbling -> _capturePhase lo aggancia in fase di cattura.
    for (const type of Object.keys(_reg)) {
        r.addEventListener(_domEvent[type], (ev) => _dispatch(type, ev.target, ev), !!_capturePhase[type]);
    }
    _installBackdropGuard(r);
    // Una rotellina sopra un campo numerico CON IL FOCUS ne cambia il valore (Chrome, Edge): chi scorre il pannello col puntatore sul
    // campo lo cambia senza accorgersene, e il «change» parte quando il campo perde il focus — per esempio con un clic su «Verifica»,
    // che e' quando un «numero di porte» e' diventato 30 «da solo» (26 + 4 tacche) e si e' bloccato a mano. Il campo lo lascia PRIMA che
    // il browser applichi la rotellina: il pannello scorre, il valore resta. Le frecce della tastiera restano: quelle sono una scelta.
    r.addEventListener('wheel', (ev) => {
        const a = (typeof document !== 'undefined' ? document : r).activeElement;
        if (a && a.tagName === 'INPUT' && a.type === 'number' && ev.target === a) a.blur();
    }, { capture: true, passive: true });
}

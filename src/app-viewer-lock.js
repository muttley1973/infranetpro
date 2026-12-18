// ============================================================
// VIEWER-LOCK (frontend) — l'app in sola lettura per un account «visualizzatore»
// ------------------------------------------------------------
// La regola (cosa resta vivo, cosa si ferma) sta in lib/viewer-lock.js; qui c'è il DISEGNO e il predicato:
//  · `isViewer()` — la domanda che i punti d'ingresso di una modifica si fanno prima di partire (trascinamento,
//    rilascio dalla libreria, Canc, Annulla, collegamento di un cavo…);
//  · il pannello delle proprietà e il popover delle automazioni: i campi si mettono in sola lettura o si disabilitano, i
//    bottoni di scrittura si spengono, e in cima al pannello compare la stessa riga del Multisito: «Sola lettura: serve un
//    account amministratore per modificare.»;
//  · l'ossatura (testata, menu del rack, progetti, importazioni, libreria a sinistra): i comandi che scrivono si spengono e
//    gli elementi della libreria non si afferrano più.
//
// I contenitori si riscrivono spesso (a ogni selezione, a ogni Sync, a ogni apertura di un menu): invece di ricordarsi di
// bloccarli in ogni renderer, un MutationObserver ribussa il blocco dopo OGNI riscrittura, nello stesso microtask — prima
// che il browser dipinga, quindi senza lampi di campi liberi. Il blocco è idempotente.
// La guardia vera (quella che ferma un evento anche se un controllo sfuggisse) sta in app-delegation.js; i gesti del mouse e
// i tasti, che non passano dalla delegazione, hanno la loro guardia nel punto in cui il gesto parte (app-pointer.js, app.js).
// ============================================================
import { t } from './_bridge.js';
import { store } from './store.js';
import { PANEL_READONLY_ACTS, VIEWER_OFF_ACTS, TECHNICIAN_ACT_CAPS, fieldLockKind } from '../lib/viewer-lock.js';
import { can } from '../lib/permissions.js';

/** L'account corrente è un visualizzatore? Letto dal ruolo che dice il server (/api/auth/me), mai dalla pagina. */
export function isViewer() {
    const user = store._currentUser;
    return user?.role === 'viewer' || (user?.role === 'technician' && !user.editProjects?.includes(store.currentProjectId));
}

/**
 * L'account puo' fare questa azione del registro dei permessi (Impostazioni › Permessi)? I valori sono quelli che il server ha detto a
 * /api/auth/me (le scelte dell'amministratore). Il tecnico conta solo sui progetti assegnati: `store._assigned` (il progetto aperto) e
 * `store._assignedAll` (tutti i suoi). Senza login (app aperta senza utenti) si puo' tutto. La guardia vera e' sempre sul server.
 */
export function canDo(cap) {
    const user = store._currentUser;
    if (!user) return true;
    if (user.role !== 'technician') return can(user, cap, { projectId: store.currentProjectId });
    const list = new Set(store._assignedAll || []);
    if (store._assigned && store.currentProjectId != null) list.add(store.currentProjectId);
    return can({ ...user, editProjects: [...list] }, cap, { projectId: store.currentProjectId });
}

/** Un comando che al tecnico e' spento di base: gli e' acceso dal permesso che l'amministratore gli ha dato? */
export function techActAllowed(act) {
    const cap = TECHNICIAN_ACT_CAPS[act];
    return !!cap && canDo(cap);
}

/** L'account e' un amministratore (o l'app gira senza login)? Le rotte della storia (Time Machine, salute, vicini) rispondono 403 a chiunque altro: la pagina non le chiama. */
export function isAdminAccount() {
    const user = store._currentUser;
    return !user || user.role === 'admin';
}

/** La pagina sta mostrando il PASSATO (una fotografia, v. src/app-time-travel.js)? Il flag lo tiene l'oggetto che custodisce lo stato vivo. */
export function isTimeTravel() {
    return !!store._timeTravel;
}

/** Niente si scrive: un visualizzatore, oppure la pagina mostra il passato. I punti d'ingresso di una modifica si fanno QUESTA domanda. */
export function isReadOnly() {
    return isViewer() || isTimeTravel();
}

const NOTE_ATTR = 'data-viewer-note';
const _consentite = new Set(PANEL_READONLY_ACTS);
// Navigazione / aspetto: resta viva. `data-panel-nav` = i pulsanti dei riquadri (app-props-tiles): spostano la vista, non scrivono.
const _soloVista = (el) => el.hasAttribute('data-panel-nav') || _consentite.has(el.getAttribute('data-act'));
// Tutto ciò che può scrivere: campi, bottoni, e qualunque elemento che porti un'azione delegata.
const _SEL = 'input, select, textarea, button, [data-act], [data-change], [data-input], [data-blur], [data-keydown], [data-dragstart]';

function _blocca(el) {
    if (_soloVista(el)) return;
    const kind = fieldLockKind(el.tagName, el.type);
    if (kind === 'readonly') {
        el.readOnly = true;
        el.setAttribute('aria-readonly', 'true');
    } else if (kind === 'disabled') {
        el.disabled = true;
    } else {
        // un'azione portata da un elemento che non è un controllo (un div, un link): si spegne con la classe
        el.classList.add('viewer-locked');
        el.setAttribute('aria-disabled', 'true');
    }
}

function _nota() {
    const note = document.createElement('div');
    note.className = 'props-readonly-note';
    note.setAttribute(NOTE_ATTR, '');
    note.setAttribute('role', 'note');
    const ico = document.createElement('i');
    ico.className = 'fas fa-lock';
    ico.setAttribute('aria-hidden', 'true');
    const txt = document.createElement('span');
    txt.textContent = t('props.readOnly');
    note.appendChild(ico);
    note.appendChild(txt);
    return note;
}

/** Blocca TUTTO un contenitore e, se `conNota`, ci mette in cima la riga «Sola lettura». Idempotente. */
export function lockViewerRegion(region, conNota) {
    if (!region || typeof region.querySelectorAll !== 'function') return;
    if (conNota) {
        const first = region.firstElementChild;
        if (!first || !first.hasAttribute(NOTE_ATTR)) region.insertBefore(_nota(), region.firstChild);
    }
    region.querySelectorAll(_SEL).forEach(_blocca);
}
/** Il pannello delle proprietà (con la riga in cima). Tenuta col nome di prima: la usano i test e la sonda. */
export function lockViewerPanel(panel) { lockViewerRegion(panel, true); }

// L'ossatura: i comandi che scrivono si spengono, gli elementi della libreria non si afferrano. Gli elementi sono statici
// nell'HTML, quindi basta una passata; l'aspetto (opacità) lo dà la classe `viewer-off`.
function _spegniOssatura() {
    VIEWER_OFF_ACTS.forEach((act) => {
        document.querySelectorAll('[data-act="' + act + '"]').forEach((el) => {
            el.classList.add('viewer-off');
            el.setAttribute('aria-disabled', 'true');
            if (el.tagName === 'BUTTON') el.disabled = true;
        });
    });
    document.querySelectorAll('.equip-item').forEach((el) => {
        el.setAttribute('draggable', 'false');
        el.classList.add('viewer-off');
        el.setAttribute('aria-disabled', 'true');
    });
}

const _osservatori = [];
function _osserva(region, conNota) {
    if (!region) return;
    lockViewerRegion(region, conNota);
    if (typeof MutationObserver !== 'function') return;
    let inAttesa = false;
    const obs = new MutationObserver(() => {
        if (inAttesa) return;
        inAttesa = true;
        Promise.resolve().then(() => { inAttesa = false; lockViewerRegion(region, conNota); });
    });
    obs.observe(region, { childList: true, subtree: true });
    _osservatori.push(obs);
}

// ── il blocco del PASSATO ────────────────────────────────────────────────────────────────────────────────────────────────
// Stessa regola del visualizzatore (stessi elenchi in lib/viewer-lock.js), ma REVERSIBILE: finito il passato, ogni controllo torna
// com'era. Per questo non si tocca `disabled` dei bottoni dell'ossatura (si ricalcola da solo: Annulla, Salva…): basta la classe
// `past-off`, che spegne il clic, e la guardia nella delegazione fa il resto. Dei campi si ricorda com'erano prima.
const PAST_ATTR = 'data-past-lock', PAST_NOTE_ATTR = 'data-past-note';
const _prima = new WeakMap();   // elemento → { ro, aria } | { dis } | { drag }  (com'era prima del blocco)
let _passatoOn = false;
const _osservatoriPassato = [];

function _bloccaPassato(el) {
    if (_soloVista(el)) return;
    if (el.hasAttribute(PAST_ATTR)) return;
    const kind = fieldLockKind(el.tagName, el.type);
    if (kind === 'readonly') {
        _prima.set(el, { ro: el.readOnly, aria: el.getAttribute('aria-readonly') });
        el.readOnly = true; el.setAttribute('aria-readonly', 'true'); el.setAttribute(PAST_ATTR, 'ro');
    } else if (kind === 'disabled') {
        _prima.set(el, { dis: el.disabled });
        el.disabled = true; el.setAttribute(PAST_ATTR, 'dis');
    } else {
        el.classList.add('past-locked'); el.setAttribute('aria-disabled', 'true'); el.setAttribute(PAST_ATTR, 'cls');
    }
}
function _sbloccaPassato(el) {
    const kind = el.getAttribute(PAST_ATTR), p = _prima.get(el) || {};
    if (kind === 'ro') {
        el.readOnly = !!p.ro;
        if (p.aria == null) el.removeAttribute('aria-readonly'); else el.setAttribute('aria-readonly', p.aria);
    } else if (kind === 'dis') {
        el.disabled = !!p.dis;
    } else {
        el.classList.remove('past-locked'); el.removeAttribute('aria-disabled');
    }
    el.removeAttribute(PAST_ATTR); _prima.delete(el);
}
function _notaPassato() {
    const note = document.createElement('div');
    note.className = 'props-readonly-note';
    note.setAttribute(PAST_NOTE_ATTR, '');
    note.setAttribute('role', 'note');
    const ico = document.createElement('i'); ico.className = 'fas fa-lock'; ico.setAttribute('aria-hidden', 'true');
    const txt = document.createElement('span'); txt.textContent = t(isTimeTravel() ? 'tm.panelNote' : 'um.projectReadOnly');
    note.appendChild(ico); note.appendChild(txt);
    return note;
}
function _lockRegionePassato(region, conNota) {
    if (!region || typeof region.querySelectorAll !== 'function') return;
    if (conNota) {
        const first = region.firstElementChild;
        if (!first || !first.hasAttribute(PAST_NOTE_ATTR)) region.insertBefore(_notaPassato(), region.firstChild);
    }
    region.querySelectorAll(_SEL).forEach(_bloccaPassato);
}
function _osservaPassato(region, conNota) {
    if (!region) return;
    _lockRegionePassato(region, conNota);
    if (typeof MutationObserver !== 'function') return;
    let inAttesa = false;
    const obs = new MutationObserver(() => {
        if (inAttesa) return;
        inAttesa = true;
        Promise.resolve().then(() => { inAttesa = false; if (_passatoOn) _lockRegionePassato(region, conNota); });
    });
    obs.observe(region, { childList: true, subtree: true });
    _osservatoriPassato.push(obs);
}

/**
 * Gli elementi della libreria (ri)costruiti DOPO il blocco — la scheda «Retro» si ricostruisce a ogni cambio di lingua — nascono fermi, se l'app e' in
 * sola lettura (un visualizzatore) o mostra il passato. Idempotente. Il blocco di avvio (`_spegniOssatura`, `enterPastLock`) li prende una volta sola.
 */
export function lockNewLibraryItems() {
    const els = document.querySelectorAll('.equip-item');
    if (isViewer()) {
        els.forEach((el) => { el.setAttribute('draggable', 'false'); el.classList.add('viewer-off'); el.setAttribute('aria-disabled', 'true'); });
    }
    if (_passatoOn) {
        els.forEach((el) => {
            if (el.classList.contains('past-off')) return;
            _prima.set(el, { drag: el.getAttribute('draggable') });
            el.setAttribute('draggable', 'false'); el.classList.add('past-off'); el.setAttribute('aria-disabled', 'true');
        });
    }
}

/** Si entra nel passato: i comandi che scrivono si spengono, la libreria non si afferra, il pannello diventa di sola lettura. */
export function enterPastLock(projectReadOnly = false) {
    if (_passatoOn) return;
    _passatoOn = true;
    if (!projectReadOnly) document.body.classList.add('time-travel');
    VIEWER_OFF_ACTS.forEach((act) => document.querySelectorAll('[data-act="' + act + '"]').forEach((el) => { el.classList.add('past-off'); el.setAttribute('aria-disabled', 'true'); }));
    document.querySelectorAll('.equip-item').forEach((el) => {
        if (!_prima.has(el)) _prima.set(el, { drag: el.getAttribute('draggable') });
        el.setAttribute('draggable', 'false'); el.classList.add('past-off'); el.setAttribute('aria-disabled', 'true');
    });
    _osservaPassato(document.getElementById('props-panel'), true);
    _osservaPassato(document.getElementById('automation-dropdown'), false);
}

/** Si torna all'adesso: tutto com'era. Idempotente. */
export function leavePastLock() {
    if (!_passatoOn) return;
    _passatoOn = false;
    _osservatoriPassato.splice(0).forEach((o) => o.disconnect());
    document.body.classList.remove('time-travel');
    document.querySelectorAll('.past-off').forEach((el) => {
        el.classList.remove('past-off'); el.removeAttribute('aria-disabled');
        if (el.classList.contains('equip-item')) {
            if (store._currentUser?.role === 'technician') el.classList.remove('viewer-off');
            const p = _prima.get(el);
            if (p && p.drag != null) el.setAttribute('draggable', p.drag); else el.removeAttribute('draggable');
            _prima.delete(el);
        }
    });
    document.querySelectorAll('[' + PAST_ATTR + ']').forEach(_sbloccaPassato);
    document.querySelectorAll('[' + PAST_NOTE_ATTR + ']').forEach((n) => n.remove());
}

let _installato = false;
/** Chiamata da `_applyRoleUI` quando l'account è un visualizzatore: blocca ora e a ogni riscrittura. */
export function installViewerLock() {
    if (_installato) return;
    const panel = document.getElementById('props-panel');
    if (!panel) return;
    _installato = true;
    _spegniOssatura();
    _osserva(panel, true);                                        // il pannello, con la riga «Sola lettura» in cima
    _osserva(document.getElementById('automation-dropdown'), false);   // le impostazioni delle automazioni
}

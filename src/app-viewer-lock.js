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
import { PANEL_READONLY_ACTS, VIEWER_OFF_ACTS, fieldLockKind } from '../lib/viewer-lock.js';

/** L'account corrente è un visualizzatore? Letto dal ruolo che dice il server (/api/auth/me), mai dalla pagina. */
export function isViewer() {
    return !!(store._currentUser && store._currentUser.role === 'viewer');
}

const NOTE_ATTR = 'data-viewer-note';
const _consentite = new Set(PANEL_READONLY_ACTS);
// Tutto ciò che può scrivere: campi, bottoni, e qualunque elemento che porti un'azione delegata.
const _SEL = 'input, select, textarea, button, [data-act], [data-change], [data-input], [data-blur], [data-keydown], [data-dragstart]';

function _blocca(el) {
    const act = el.getAttribute('data-act');
    if (act && _consentite.has(act)) return;             // navigazione / aspetto: resta viva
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

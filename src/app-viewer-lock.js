// ============================================================
// VIEWER-LOCK (frontend) — il pannello delle proprietà in sola lettura per un account «visualizzatore»
// ------------------------------------------------------------
// La regola (cosa resta vivo, cosa si ferma) sta in lib/viewer-lock.js; qui c'è il DISEGNO: i campi del pannello si
// mettono in sola lettura o si disabilitano, i bottoni di scrittura si spengono, e in cima compare la stessa riga
// del Multisito: «Sola lettura: serve un account amministratore per modificare.»
//
// Il pannello si riscrive spesso (a ogni selezione, a ogni Sync, a ogni sezione che cambia): invece di ricordarsi
// di bloccarlo in ogni renderer, un MutationObserver sul contenitore ribussa il blocco dopo OGNI riscrittura, nello
// stesso microtask — prima che il browser dipinga, quindi senza lampi di campi liberi. Il blocco è idempotente.
// La guardia vera (quella che ferma un evento anche se un controllo sfuggisse) sta in app-delegation.js.
// ============================================================
import { t } from './_bridge.js';
import { PANEL_READONLY_ACTS, fieldLockKind } from '../lib/viewer-lock.js';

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

/** Blocca TUTTO il pannello e, se manca, ci mette in cima la riga «Sola lettura». Idempotente. */
export function lockViewerPanel(panel) {
    if (!panel || typeof panel.querySelectorAll !== 'function') return;
    const first = panel.firstElementChild;
    if (!first || !first.hasAttribute(NOTE_ATTR)) {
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
        panel.insertBefore(note, panel.firstChild);
    }
    panel.querySelectorAll(_SEL).forEach(_blocca);
}

let _obs = null;
let _inAttesa = false;

/** Chiamata da `_applyRoleUI` quando l'account è un visualizzatore: blocca il pannello com'è ora e a ogni riscrittura. */
export function installViewerPanelLock() {
    const panel = document.getElementById('props-panel');
    if (!panel || _obs) return;
    lockViewerPanel(panel);
    if (typeof MutationObserver !== 'function') return;
    _obs = new MutationObserver(() => {
        if (_inAttesa) return;
        _inAttesa = true;
        Promise.resolve().then(() => { _inAttesa = false; lockViewerPanel(panel); });
    });
    _obs.observe(panel, { childList: true, subtree: true });
}

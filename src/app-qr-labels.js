// ============================================================
// QR SULLE ETICHETTE — la parte «QR» della finestra «Esporta etichette»: la casella per i cavi (rete e alimentazione) e la scheda «Rack».
//
// La finestra è di export.js (rete) e di src/app-power-cable-labels.js (le schede). I codici e l'indirizzo li mette il SERVER
// (server/routes/qr.js, server/qr-cables.js) leggendo il progetto salvato: qui si sceglie che cosa stampare e si dice perché non si può.
// ============================================================
import { t, getLang, expose } from './_bridge.js';
import { store } from './store.js';
import { _showToast } from './app.js';
import { registerClickActions } from './app-delegation.js';
import { openSettings } from './app-settings.js';

let _address = null;          // null = non ancora letto; '' = nessuno scritto
const _skip = new Set();      // i rack tolti dalla stampa, in questa apertura

const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const $ = (id) => document.getElementById(id);
const _racks = () => (store.state.racks || []).filter((r) => r && r.id);

export const rackCount = () => _racks().length;

/** A ogni apertura della finestra: si rilegge l'indirizzo (l'amministratore può averlo appena scritto) e la scelta dei rack riparte. */
export async function openQr() {
    _skip.clear();
    const box = $('lblexp-rackqr'); if (box) box.textContent = '';
    const check = $('lblexp-qr'); if (check) check.checked = false;
    _address = null;
    try {
        const body = await (await fetch('/api/qr/address', { cache: 'no-store' })).json();
        _address = typeof body.address === 'string' ? body.address : '';
    } catch (_) { _address = ''; }
    if (typeof window.syncLabelExportUi === 'function') window.syncLabelExportUi();
}

export const qrErrorText = (code) => (code === 'no-address' ? t('lbl.qr.noAddress') : code === 'unsaved' || code === 'project' ? t('lbl.qr.unsaved') : code);

// «Manca l'indirizzo», con la strada per scriverlo (il bottone è solo dell'amministratore).
function _noAddress(box) {
    const p = _el('p', 'set-hint warn');
    p.appendChild(_el('i', 'fas fa-triangle-exclamation')); p.appendChild(_el('span', '', t('lbl.qr.noAddress')));
    box.appendChild(p);
    const b = _el('button', 'um-btn ghost admin-only', t('lbl.qr.openSettings')); b.type = 'button'; b.dataset.act = 'lblexp-qr-settings';
    box.appendChild(b);
}

/** La casella sui cavi: c'è per i PDF; spenta, con il perché, quando non si può. `power` = scheda alimentazione, `unplugged` = quanti cavi usciranno senza. */
export function syncQrRow({ visible, wrap, small, power, unplugged }) {
    const row = $('lblexp-qr-row'), check = $('lblexp-qr'), why = $('lblexp-qr-why');
    if (!row || !check || !why) return;
    row.style.display = visible ? 'flex' : 'none';
    why.textContent = '';
    const word = row.querySelector('span');
    if (word) { word.dataset.i18n = power ? 'lbl.qr.power' : 'lbl.qr'; word.textContent = t(word.dataset.i18n); }
    check.disabled = !_address || wrap;
    if (check.disabled) check.checked = false;
    if (!visible || _address === null) return;
    const hint = (cls, icon, text) => { const p = _el('p', 'set-hint ' + cls); p.appendChild(_el('i', 'fas ' + icon)); p.appendChild(_el('span', '', text)); why.appendChild(p); };
    if (!_address) _noAddress(why);
    else if (wrap) hint('', 'fa-circle-info', t('lbl.qr.noWrap'));
    else if (check.checked && small) hint('warn', 'fa-triangle-exclamation', t('lbl.qr.small'));
    if (check.checked && unplugged) hint('', 'fa-circle-info', t('lbl.qr.powerOff'));
}

export const qrCableOn = () => { const c = $('lblexp-qr'); return !!(c && c.checked && !c.disabled && c.closest('#lblexp-qr-row').style.display !== 'none'); };

const _picked = () => _racks().filter((r) => !_skip.has(r.id));

/** La scheda «Rack»: quali rack, e com'è l'etichetta. */
export function syncRackTab() {
    const box = $('lblexp-rackqr'), preview = $('lblexp-preview'), hint = $('lblexp-hint');
    if (!box || !preview) return;
    if (!box.childElementCount) {
        box.appendChild(_el('p', 'set-intro', t('lbl.rack.intro')));
        const list = _el('div', 'pcab-lbl-row');
        for (const r of _racks()) {
            const l = _el('label'); const c = _el('input'); c.type = 'checkbox'; c.checked = !_skip.has(r.id); c.dataset.rackqr = r.id; c.dataset.change = 'lblexp-update';
            l.appendChild(c); l.appendChild(_el('span', '', r.name || r.id)); list.appendChild(l);
        }
        box.appendChild(list);
        box.appendChild(_el('div', 'lbl-rack-why'));
    }
    for (const c of box.querySelectorAll('[data-rackqr]')) { if (c.checked) _skip.delete(c.dataset.rackqr); else _skip.add(c.dataset.rackqr); }
    const why = box.querySelector('.lbl-rack-why');
    why.textContent = '';
    if (_address === '') _noAddress(why);
    preview.textContent = '';
    if (hint) hint.textContent = t('lbl.rack.hint');
    const picked = _picked();
    preview.appendChild(_el('div', 'pcab-lbl-count', picked.length === 1 ? t('pcab.lbl.count1') : t('pcab.lbl.count', { n: picked.length })));
    if (!picked.length) return;
    const card = _el('div', 'lbl-rack-card');
    card.appendChild(_el('i', 'lbl-qr-glyph'));
    const words = _el('div');
    words.appendChild(_el('b', '', picked[0].name || picked[0].id));
    words.appendChild(_el('small', '', t('lbl.rack.scan')));
    card.appendChild(words);
    preview.appendChild(card);
    preview.appendChild(_el('div', 'pcab-lbl-count', '90×62 mm'));
}

async function _postRacks(ids) {
    return fetch('/api/qr/rack-labels', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ projectId: store.currentProjectId, racks: ids, lang: getLang() }),
    });
}

export async function goRack(stem) {
    const ids = _picked().map((r) => r.id);
    if (!ids.length) { _showToast(t('lbl.rack.none'), 'warn'); return; }
    if (!_address) { _showToast(t('lbl.qr.noAddress'), 'warn'); return; }
    if (typeof window.closeLabelExportOptions === 'function') window.closeLabelExportOptions();
    try {
        const resp = await _postRacks(ids);
        if (!resp.ok) {
            let code = t('impexp.serverError');
            try { code = (await resp.json()).error || code; } catch (_) { /* risposta senza corpo */ }
            throw new Error(qrErrorText(code));
        }
        const a = document.createElement('a');
        a.href = URL.createObjectURL(await resp.blob());
        a.download = stem + '_qr_rack.pdf';
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    } catch (err) {
        _showToast(t('impexp.labelExportFailed') + ' ' + err.message, 'err');
    }
}

// export.js (script classico) chiede se il QR è acceso e come dire un errore del server.
expose({ qrCableOn, qrErrorText });

registerClickActions({
    'lblexp-qr-settings': () => { if (typeof window.closeLabelExportOptions === 'function') window.closeLabelExportOptions(); openSettings('phone'); },
});

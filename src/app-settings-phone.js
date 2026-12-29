// ============================================================
// IMPOSTAZIONI — la scheda «Telefono»: l'indirizzo che finisce nei QR stampati, e il QR di prova (solo amministratore).
// Server: server/routes/qr.js; regola sugli indirizzi: lib/qr-address.js. Il DOM si costruisce con textContent/value.
// ============================================================
import { t } from './_bridge.js';
import { registerClickActions, registerInputActions } from './app-delegation.js';
import { checkQrAddress } from '../lib/qr-address.js';

let _saved = '';          // l'indirizzo salvato sul server
let _value = '';          // quello nella casella
let _localOnly = false;   // il server ascolta solo su questo computer: il telefono non lo raggiunge
let _msg = null;          // { text, ok }

const $ = (id) => document.getElementById(id);
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

async function _call(url, opts) {
    try {
        const r = await fetch(url, Object.assign({ cache: 'no-store' }, opts));
        return await r.json();
    } catch (_) { return null; }
}

export async function loadPhone() {
    const body = await _call('/api/qr/address');
    _msg = null;
    if (body && typeof body.address === 'string') {
        _saved = body.address;
        _localOnly = !!body.localOnly;
        // Mai salvato: si propone quello con cui si sta usando InfraNet adesso, detto chiaro che non è salvato.
        _value = _saved || location.origin;
    } else _msg = { text: t('set.loadErr'), ok: false };
    _render();
}

// Gli avvisi sotto la casella seguono ciò che si scrive: si ridisegnano solo loro, la casella tiene il cursore.
function _hints() {
    const box = $('set-qr-hints');
    if (!box) return;
    box.textContent = '';
    const check = checkQrAddress(_value);
    const add = (cls, icon, text) => { const p = _el('p', 'set-hint ' + cls); p.appendChild(_el('i', 'fas ' + icon)); p.appendChild(_el('span', '', text)); box.appendChild(p); };
    if (!check.ok) add('err', 'fa-circle-xmark', t('set.qr.invalid'));
    for (const w of check.warnings) add('warn', 'fa-triangle-exclamation', t('set.qr.warn.' + w));
    if (!_saved && check.value) add('warn', 'fa-circle-info', t('set.qr.proposed'));
    if (_saved && check.ok && check.value !== _saved) add('warn', 'fa-print', t('set.qr.reprint'));
}

function _render() {
    const box = $('set-phone-card');
    if (!box) return;
    box.textContent = '';
    box.appendChild(_el('p', 'set-intro', t('set.qr.intro')));
    const card = _el('div', 'set-card');
    const field = _el('label', 'set-f', t('set.qr.address'));
    const input = _el('input', 'ai-cfg-input');
    input.id = 'set-qr-address'; input.type = 'text'; input.maxLength = 200; input.autocomplete = 'off'; input.spellcheck = false;
    input.placeholder = 'http://infranet.casa.lan:8421'; input.value = _value; input.dataset.input = 'set-qr-input';
    field.appendChild(input); card.appendChild(field);
    const hints = _el('div'); hints.id = 'set-qr-hints'; card.appendChild(hints);
    if (_localOnly) { const p = _el('p', 'set-hint warn'); p.appendChild(_el('i', 'fas fa-triangle-exclamation')); p.appendChild(_el('span', '', t('set.qr.localOnly'))); card.appendChild(p); }
    const row = _el('div', 'dl-actions');
    const save = _el('button', 'um-btn primary'); save.type = 'button'; save.dataset.act = 'set-qr-save';
    save.appendChild(_el('i', 'fas fa-floppy-disk')); save.appendChild(document.createTextNode(' ' + t('common.save')));
    row.appendChild(save);
    const m = _el('span', 'um-msg' + (_msg ? (_msg.ok ? ' ok' : ' err') : ''), _msg ? _msg.text : ''); m.setAttribute('role', 'status'); row.appendChild(m);
    card.appendChild(row);
    box.appendChild(card);
    if (_saved) {
        const test = _el('div', 'set-card set-qr-test');
        const img = _el('img'); img.id = 'set-qr-img'; img.alt = t('set.qr.testAlt');
        img.src = '/api/settings/qr/test.svg?v=' + encodeURIComponent(_saved);   // cambia con l'indirizzo: mai il QR di prima
        test.appendChild(img);
        const words = _el('div');
        words.appendChild(_el('b', '', t('set.qr.testTitle')));
        words.appendChild(_el('p', 'set-intro', t('set.qr.testBody')));
        words.appendChild(_el('code', '', _saved + '/q/test'));
        test.appendChild(words);
        box.appendChild(test);
    }
    _hints();
}

async function _save() {
    const body = await _call('/api/settings/qr', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address: _value }) });
    if (body && body.ok) { _saved = body.address; _value = body.address; _msg = { text: t('set.qr.saved'), ok: true }; }
    else _msg = { text: t(body && body.error === 'address' ? 'set.qr.invalid' : 'set.qr.saveErr'), ok: false };
    _render();
}

registerClickActions({ 'set-qr-save': () => { _save(); } });
registerInputActions({ 'set-qr-input': (el) => { _value = el.value; _msg = null; const m = document.querySelector('#set-phone-card .um-msg'); if (m) { m.textContent = ''; m.className = 'um-msg'; } _hints(); } });

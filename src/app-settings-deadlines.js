// ============================================================
// IMPOSTAZIONI — la scheda «Scadenze»: certificati, licenze e garanzie dell'azienda (solo amministratore).
// Righe che si aprono; le più vicine in cima. Server: server/routes/settings.js + server/deadlines-store.js; regola: lib/deadlines.js.
// Tutto il DOM si costruisce con textContent/value: i testi sono di una persona.
// ============================================================
import { t } from './_bridge.js';
import { registerClickActions, registerChangeActions } from './app-delegation.js';
import { showConfirm } from './app-core.js';
import { DEADLINE_TYPES, daysLeft, deadlineStatus } from '../lib/deadlines.js';

let _items = [];
let _devices = [];     // garanzie ed EOL degli apparati: sola lettura
let _open = null;      // id aperto, 'new', o null
let _draft = null;     // i campi di «nuova» letti da un certificato
let _error = '';

const $ = (id) => document.getElementById(id);
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const _btn = (cls, icon, label, act, id) => {
    const b = _el('button', cls); b.type = 'button'; b.dataset.act = act; if (id) b.dataset.id = id;
    b.appendChild(_el('i', 'fas ' + icon)); b.appendChild(document.createTextNode(' ' + label));
    return b;
};
const _date = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString(); };

async function _call(url, opts) {
    try {
        const r = await fetch(url, opts);
        return await r.json();
    } catch (_) { return null; }
}
const _json = (method, data) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });

export async function loadDeadlines() {
    const body = await _call('/api/settings/deadlines');
    if (body && body.ok) { _items = body.items; _devices = body.devices || []; }
    _render();
}

function _chip(item) {
    const now = Date.now(), n = daysLeft(item.expires, now), st = deadlineStatus(item.expires, now, item.notice);
    const text = n < 0 ? t('dl.expired') : n === 0 ? t('dl.today') : st === 'ok' ? t('dl.ok') : n === 1 ? t('dl.day1') : t('dl.days', { n });
    return _el('span', 'dl-chip ' + st, text);
}

function _form(item, id) {
    const f = _el('div', 'dl-form'); f.id = 'dl-form';
    const field = (key, type, max) => {
        const l = _el('label', '', t('dl.' + key));
        const c = document.createElement(key === 'type' ? 'select' : 'input');
        c.className = 'ai-cfg-input'; c.dataset.f = key;
        if (key === 'type') for (const v of DEADLINE_TYPES) { const o = _el('option', '', t('dl.type.' + v)); o.value = v; c.appendChild(o); }
        else { c.type = type || 'text'; if (max) c.maxLength = max; c.autocomplete = 'off'; }
        c.value = key === 'notice' ? (item.notice || []).join(', ') : item[key] || (key === 'type' ? 'cert' : '');
        if (key === 'notice') c.placeholder = t('dl.noticePh');
        l.appendChild(c); f.appendChild(l);
    };
    field('name', 'text', 120); field('type'); field('usedBy', 'text', 160); field('expires', 'date'); field('notice', 'text', 40); field('owner', 'text', 80); field('note', 'text', 500);
    const a = _el('div', 'dl-actions');
    a.appendChild(_btn('um-btn primary', 'fa-floppy-disk', t('common.save'), 'dl-save', id));
    if (id) a.appendChild(_btn('um-btn ghost', 'fa-trash-alt', t('dl.delete'), 'dl-delete', id));
    const m = _el('span', 'um-msg' + (_error ? ' err' : ''), _error); m.setAttribute('role', 'status'); a.appendChild(m);
    f.appendChild(a);
    return f;
}

function _badge() {
    const b = $('set-deadlines-badge');
    if (!b) return;
    const n = _items.concat(_devices).filter((x) => deadlineStatus(x.expires, Date.now(), x.notice) !== 'ok').length;
    b.textContent = String(n); b.hidden = !n;
}

function _render() {
    _badge();
    const box = $('set-deadlines-card');
    if (!box) return;
    box.textContent = '';
    box.appendChild(_el('p', 'set-intro', t('dl.intro')));
    const bar = _el('div', 'dl-bar');
    bar.appendChild(_btn('um-btn primary', 'fa-plus', t('dl.new'), 'dl-new'));
    const file = _el('label', 'um-btn ghost'); file.appendChild(_el('i', 'fas fa-file-shield')); file.appendChild(document.createTextNode(' ' + t('dl.fromCert')));
    const inp = document.createElement('input'); inp.type = 'file'; inp.accept = '.pem,.crt,.cer,.der'; inp.hidden = true; inp.dataset.change = 'dl-cert';
    file.appendChild(inp); bar.appendChild(file);
    box.appendChild(bar);
    if (_open === 'new') { const row = _el('div', 'dl-row'); row.appendChild(_form(_draft || {}, '')); box.appendChild(row); }
    else if (_error && !_open) box.appendChild(_el('div', 'um-msg err', _error));
    if (!_items.length && _open !== 'new') box.appendChild(_el('p', 'set-intro', t('dl.empty')));
    for (const x of _items) {
        const row = _el('div', 'dl-row');
        const head = _el('button', 'dl-head'); head.type = 'button'; head.dataset.act = 'dl-toggle'; head.dataset.id = x.id;
        head.setAttribute('aria-expanded', _open === x.id ? 'true' : 'false');
        const tt = _el('span', 'dl-tt'); tt.appendChild(_el('b', '', x.name)); tt.appendChild(_el('span', 'dl-sub', t('dl.type.' + x.type) + ' · ' + _date(x.expires) + (x.usedBy ? ' · ' + x.usedBy : '')));
        head.appendChild(tt); head.appendChild(_chip(x)); head.appendChild(_el('i', 'fas ' + (_open === x.id ? 'fa-chevron-down' : 'fa-chevron-right')));
        row.appendChild(head);
        if (_open === x.id) row.appendChild(_form(x, x.id));
        box.appendChild(row);
    }
    if (_devices.length) _renderDevices(box);
}

// Le date scritte sugli apparati: si leggono qui, si cambiano nella scheda dell'apparato.
function _renderDevices(box) {
    box.appendChild(_el('p', 'set-intro dl-sec', t('dl.devices')));
    for (const x of _devices) {
        const row = _el('div', 'dl-row');
        const head = _el('div', 'dl-head dl-ro');
        const tt = _el('span', 'dl-tt'); tt.appendChild(_el('b', '', x.name)); tt.appendChild(_el('span', 'dl-sub', t('dl.type.' + x.type) + ' · ' + _date(x.expires) + (x.usedBy ? ' · ' + x.usedBy : '')));
        head.appendChild(tt); head.appendChild(_chip(x));
        row.appendChild(head); box.appendChild(row);
    }
}

async function _save(id) {
    const item = {};
    const f = $('dl-form');
    if (f) for (const c of f.querySelectorAll('[data-f]')) item[c.dataset.f] = c.value;
    if (id) item.id = id;
    // «-5» diventava 5: si dice invece di correggere in silenzio.
    if (item.notice && !/^[\s,;]*([1-9]\d*[\s,;]*)*$/.test(item.notice)) {
        const msg = f && f.querySelector('.um-msg');
        if (msg) { msg.textContent = t('dl.err.notice'); msg.className = 'um-msg err'; }
        return;
    }
    const body = await _call('/api/settings/deadlines', _json('PUT', item));
    if (body && body.ok) { _items = body.items; _open = null; _draft = null; _error = ''; _render(); return; }
    // Il modulo tiene ciò che si è scritto: si cambia solo il messaggio.
    const m = f && f.querySelector('.um-msg');
    if (m) { m.textContent = t(body && body.error === 'invalid' ? 'dl.err.invalid' : 'dl.err.save'); m.className = 'um-msg err'; }
}

// `showConfirm` è a RICHIAMO (non torna una promessa): la cancellazione sta nel richiamo di OK.
function _delete(id) {
    const x = _items.find((i) => i.id === id);
    if (x) showConfirm(t('dl.confirm', { name: x.name }), () => { _doDelete(id); });
}

async function _doDelete(id) {
    const body = await _call('/api/settings/deadlines/' + encodeURIComponent(id), { method: 'DELETE' });
    if (body && body.ok) { _items = body.items; _open = null; _error = ''; }
    else _error = t('dl.err.save');
    _render();
}

async function _readCert(input) {
    const file = input.files && input.files[0];
    if (!file) return;
    let out = null;
    if (file.size <= 100000) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        let bin = ''; for (const b of bytes) bin += String.fromCharCode(b);
        // Una chiave privata non lascia il browser.
        out = bin.includes('PRIVATE KEY') ? { error: 'private-key' } : await _call('/api/settings/deadlines/read-cert', _json('POST', { data: btoa(bin) }));
    }
    if (out && out.ok) { _open = 'new'; _draft = { name: out.name, expires: out.expires, type: 'cert' }; _error = ''; }
    else { _open = null; _error = t(out && out.error === 'private-key' ? 'dl.err.private' : 'dl.err.cert'); }
    _render();
}

registerClickActions({
    'dl-new': () => { _open = 'new'; _draft = null; _error = ''; _render(); },
    'dl-toggle': (el) => { _open = _open === el.dataset.id ? null : el.dataset.id; _error = ''; _render(); },
    'dl-save': (el) => { _save(el.dataset.id || ''); },
    'dl-delete': (el) => { _delete(el.dataset.id); },
});
registerChangeActions({ 'dl-cert': (el) => { _readCert(el); } });

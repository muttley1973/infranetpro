// ============================================================
// IL MIO ACCOUNT — il secondo fattore (codice a tempo, TOTP) del PROPRIO account, per ogni ruolo; e, in IMPOSTAZIONI › ACCESSO, il reset per gli altri (solo amministratore).
//
// Il flusso (server/mfa.js): password → il server dà il segreto (a gruppi di 4) e l'indirizzo otpauth:// → si scrive il segreto nell'app di
// autenticazione → un codice a 6 cifre conferma → 10 codici di recupero, mostrati UNA volta sola. Per spegnere: password + un codice
// (o un codice di recupero). Il segreto e le impronte dei codici non tornano mai: qui si vede solo «attivo / non attivo».
// L'amministratore vede gli altri account e può togliere il fattore a chi ha perso il telefono (le sue sessioni muoiono).
// Niente QR: il segreto in chiaro basta a ogni app, e un QR vorrebbe una libreria in più.
// ============================================================
import { t } from './_bridge.js';
import { registerClickActions } from './app-delegation.js';
import { showConfirm } from './app-core.js';

const $ = (id) => document.getElementById(id);
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
function _btn(cls, icon, key, act, extra) {
    const b = _el('button', cls); b.type = 'button'; b.dataset.act = act;
    if (extra) for (const k of Object.keys(extra)) b.dataset[k] = extra[k];
    b.appendChild(_el('i', 'fas ' + icon)); b.appendChild(document.createTextNode(' ')); b.appendChild(_el('span', '', t(key)));
    return b;
}
function _field(id, labelKey, type, ph) {
    const l = _el('label', 'set-f'); l.appendChild(_el('span', '', t(labelKey)));
    const i = document.createElement('input'); i.type = type; i.id = id; i.className = 'ai-cfg-input'; i.autocomplete = type === 'password' ? 'current-password' : 'one-time-code'; i.placeholder = ph || ''; i.spellcheck = false;
    l.appendChild(i); return l;
}
async function _json(url, body) {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    let b = null; try { b = await r.json(); } catch (_) { /* senza corpo */ }
    return { status: r.status, body: b };
}

let _me = null;          // { username, mfa } — come lo dice il server
let _users = [];         // gli altri account (solo amministratore)
let _flow = 'idle';      // idle | password | secret | codes | off
let _enroll = null;      // { secret, uri } — vive solo qui, finché la scheda è aperta
let _codes = null;       // i codici di recupero, mostrati una volta
let _msgText = '', _msgCls = '';
let _omsgText = '', _omsgCls = '';
let _busy = false;

function _say(text, cls) { _msgText = text || ''; _msgCls = cls || ''; const m = $('set-mfa-msg'); if (m) { m.textContent = _msgText; m.className = 'um-msg' + (_msgCls ? ' ' + _msgCls : ''); } }
function _osay(text, cls) { _omsgText = text || ''; _omsgCls = cls || ''; const m = $('set-mfa-omsg'); if (m) { m.textContent = _omsgText; m.className = 'um-msg' + (_omsgCls ? ' ' + _omsgCls : ''); } }
function _errText(body) {
    const c = body && body.code;
    if (c === 'bad-password') return t('set.mfa.errPw');
    if (c === 'mfa-bad') return t('set.mfa.errCode');
    if (c === 'no-pending') return t('set.mfa.errPending');
    return t('set.saveErr');
}

// Il riquadro del PROPRIO account (finestra «Il mio account», src/app-account.js): lo vede ogni ruolo.
export async function loadMfa() {
    const box = $('account-mfa');
    if (!box) return;
    const me = await fetch('/api/auth/me').then((r) => r.json()).catch(() => null);
    if (!me || !me.user) { box.textContent = ''; return; }
    _me = me.user;
    _flow = 'idle'; _enroll = null; _codes = null; _say('');
    render();
}

// L'elenco degli ALTRI account col tasto «Togli il fattore» (Impostazioni › Accesso: solo amministratore).
export async function loadMfaAdmin() {
    const box = $('set-mfa');
    if (!box) return;
    const me = await fetch('/api/auth/me').then((r) => r.json()).catch(() => null);
    if (!me || !me.user) { box.textContent = ''; return; }
    _me = me.user;
    const lst = await fetch('/api/auth/users').then((r) => (r.ok ? r.json() : [])).catch(() => []);
    _users = Array.isArray(lst) ? lst.filter((u) => u.username !== _me.username) : [];
    _osay('');
    renderOthers();
}

function render() {
    const box = $('account-mfa');
    if (!box || !_me) return;
    box.textContent = '';
    const card = _el('div', 'set-card');
    const head = _el('div', 'set-card-head');
    const title = _el('span', 'set-card-title'); title.appendChild(_el('i', 'fas fa-shield-halved')); title.appendChild(document.createTextNode(' ')); title.appendChild(_el('span', '', t('set.mfa.title')));
    const on = !!_me.mfa;
    head.appendChild(title); head.appendChild(_el('span', 'set-chip ' + (on ? 'ok' : 'off'), t(on ? 'set.mfa.on' : 'set.mfa.off')));
    card.appendChild(head);

    if (_flow === 'codes' && _codes) {
        card.appendChild(_el('p', 'set-intro', t('set.mfa.recWarn')));
        const grid = _el('div', 'set-mfa-codes');
        for (const c of _codes) grid.appendChild(_el('code', '', c));
        card.appendChild(grid);
        const row = _el('div', 'um-row'); row.style.marginTop = '10px';
        row.appendChild(_btn('um-btn primary', 'fa-check', 'set.mfa.done', 'settings-mfa-done'));
        card.appendChild(row);
    } else if (_flow === 'password') {
        card.appendChild(_el('p', 'set-intro', t('set.mfa.askPw')));
        const g = _el('div', 'set-grid'); const f = _field('set-mfa-pw', 'set.mfa.pw', 'password'); f.classList.add('set-f-wide'); g.appendChild(f); card.appendChild(g);
        const row = _el('div', 'um-row');
        row.appendChild(_btn('um-btn primary', 'fa-arrow-right', 'set.mfa.continue', 'settings-mfa-begin'));
        row.appendChild(_btn('um-btn ghost', 'fa-xmark', 'set.mfa.cancel', 'settings-mfa-cancel'));
        card.appendChild(row);
    } else if (_flow === 'secret' && _enroll) {
        card.appendChild(_el('p', 'set-intro', t('set.mfa.scan')));
        const s = _el('div', 'set-mfa-secret'); s.appendChild(_el('code', '', _enroll.secret)); card.appendChild(s);
        const u = _el('label', 'set-f'); u.appendChild(_el('span', '', t('set.mfa.uri')));
        const ui = document.createElement('input'); ui.type = 'text'; ui.readOnly = true; ui.value = _enroll.uri; ui.className = 'ai-cfg-input'; u.appendChild(ui); card.appendChild(u);
        const g = _el('div', 'set-grid'); const f = _field('set-mfa-code', 'set.mfa.code', 'text', '123456'); g.appendChild(f); card.appendChild(g);
        const row = _el('div', 'um-row');
        row.appendChild(_btn('um-btn primary', 'fa-check', 'set.mfa.confirm', 'settings-mfa-confirm'));
        row.appendChild(_btn('um-btn ghost', 'fa-xmark', 'set.mfa.cancel', 'settings-mfa-cancel'));
        card.appendChild(row);
    } else if (_flow === 'off') {
        card.appendChild(_el('p', 'set-intro', t('set.mfa.askOff')));
        const g = _el('div', 'set-grid'); g.appendChild(_field('set-mfa-pw', 'set.mfa.pw', 'password')); g.appendChild(_field('set-mfa-code', 'set.mfa.codeOrRec', 'text')); card.appendChild(g);
        const row = _el('div', 'um-row');
        row.appendChild(_btn('um-btn danger', 'fa-shield-halved', 'set.mfa.disable', 'settings-mfa-disable'));
        row.appendChild(_btn('um-btn ghost', 'fa-xmark', 'set.mfa.cancel', 'settings-mfa-cancel'));
        card.appendChild(row);
    } else {
        card.appendChild(_el('p', 'set-intro', t(on ? 'set.mfa.introOn' : 'set.mfa.introOff')));
        const row = _el('div', 'um-row');
        row.appendChild(on ? _btn('um-btn ghost', 'fa-shield-halved', 'set.mfa.disableAsk', 'settings-mfa-off') : _btn('um-btn primary', 'fa-shield-halved', 'set.mfa.enable', 'settings-mfa-start'));
        card.appendChild(row);
    }
    const msg = _el('div', 'um-msg' + (_msgCls ? ' ' + _msgCls : ''), _msgText); msg.id = 'set-mfa-msg'; msg.setAttribute('role', 'status'); card.appendChild(msg);
    box.appendChild(card);
}

// Gli altri account: chi ha il secondo fattore e il tasto per toglierlo (telefono perso).
function renderOthers() {
    const box = $('set-mfa');
    if (!box) return;
    box.textContent = '';
    const oc = _el('div', 'set-card');
    const oh = _el('div', 'set-card-head'); oh.appendChild(_el('span', 'set-card-title', t('set.mfa.others'))); oc.appendChild(oh);
    if (!_users.length) oc.appendChild(_el('p', 'set-intro', t('set.mfa.noOthers')));
    const list = _el('div', 'set-mfa-users');
    for (const u of _users) {
        const r = _el('div', 'set-mfa-user');
        r.appendChild(_el('span', 'set-mfa-name', u.username));
        r.appendChild(_el('span', 'set-chip ' + (u.mfa ? 'ok' : 'off'), t(u.mfa ? 'set.mfa.on' : 'set.mfa.off')));
        if (u.mfa) r.appendChild(_btn('um-btn ghost', 'fa-eraser', 'set.mfa.reset', 'settings-mfa-reset', { uid: String(u.id), uname: u.username }));
        list.appendChild(r);
    }
    oc.appendChild(list);
    const msg = _el('div', 'um-msg' + (_omsgCls ? ' ' + _omsgCls : ''), _omsgText); msg.id = 'set-mfa-omsg'; msg.setAttribute('role', 'status'); oc.appendChild(msg);
    box.appendChild(oc);
}

const _pwVal = () => { const e = $('set-mfa-pw'); return e ? e.value : ''; };
const _codeVal = () => { const e = $('set-mfa-code'); return e ? e.value.trim() : ''; };

async function begin() {
    if (_busy) return; _busy = true;
    try {
        const { status, body } = await _json('/api/auth/mfa/begin', { password: _pwVal() });
        if (status === 200 && body && body.ok) { _enroll = { secret: body.secret, uri: body.uri }; _flow = 'secret'; _say(''); render(); const c = $('set-mfa-code'); if (c) c.focus(); return; }
        _say(_errText(body), 'err'); const p = $('set-mfa-pw'); if (p) { p.value = ''; p.focus(); }
    } catch (_) { _say(t('set.saveErr'), 'err'); }
    finally { _busy = false; }
}
async function confirmEnroll() {
    if (_busy) return; _busy = true;
    try {
        const { status, body } = await _json('/api/auth/mfa/confirm', { code: _codeVal() });
        if (status === 200 && body && body.ok) { _codes = body.recovery; _enroll = null; _me.mfa = true; _flow = 'codes'; _say(''); render(); return; }
        if (body && body.code === 'no-pending') { _flow = 'idle'; _enroll = null; render(); }
        _say(_errText(body), 'err');
        const c = $('set-mfa-code'); if (c) { c.value = ''; c.focus(); }
    } catch (_) { _say(t('set.saveErr'), 'err'); }
    finally { _busy = false; }
}
async function disable() {
    if (_busy) return; _busy = true;
    try {
        const { status, body } = await _json('/api/auth/mfa/disable', { password: _pwVal(), code: _codeVal() });
        if (status === 200 && body && body.ok) { _me.mfa = false; _flow = 'idle'; _say(t('set.mfa.disabledOk'), 'ok'); render(); return; }
        _say(_errText(body), 'err');
    } catch (_) { _say(t('set.saveErr'), 'err'); }
    finally { _busy = false; }
}
function resetOther(el) {
    const id = el.dataset.uid, name = el.dataset.uname;
    showConfirm(t('set.mfa.resetAsk', { name }), async () => {
        try {
            const { status, body } = await _json('/api/auth/users/' + encodeURIComponent(id) + '/mfa/reset', {});
            if (status === 200 && body && body.ok) { const u = _users.find((x) => String(x.id) === String(id)); if (u) u.mfa = false; _osay(t('set.mfa.resetOk', { name }), 'ok'); renderOthers(); }
            else _osay(t('set.saveErr'), 'err');
        } catch (_) { _osay(t('set.saveErr'), 'err'); }
    });
}

function _go(flow) { _flow = flow; _say(''); render(); const f = $('set-mfa-pw') || $('set-mfa-code'); if (f) f.focus(); }
registerClickActions({
    'settings-mfa-start': () => _go('password'),
    'settings-mfa-off': () => _go('off'),
    'settings-mfa-cancel': () => { _enroll = null; _go('idle'); },
    'settings-mfa-begin': () => { begin(); },
    'settings-mfa-confirm': () => { confirmEnroll(); },
    'settings-mfa-disable': () => { disable(); },
    'settings-mfa-done': () => { _codes = null; _go('idle'); },
    'settings-mfa-reset': (el) => resetOther(el),
});

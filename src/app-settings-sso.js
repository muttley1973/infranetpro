// ============================================================
// IMPOSTAZIONI › ACCESSO — l'accesso con il provider aziendale (OpenID Connect). Solo amministratore.
//
// Qui si dice DOVE sta il provider (emittente), CHI è InfraNet per lui (client id + segreto), a quale indirizzo pubblico ritorna
// (da registrare presso il provider) e COME i gruppi diventano ruoli: per ogni ruolo, i valori del claim (nomi di gruppo) che lo danno.
// Chi non corrisponde a nessuno entra solo se c'è un «ruolo di ripiego»: di default non entra. L'accesso locale resta sempre.
// Il segreto del client non torna mai dal server: «già impostato» con Sostituisci / Togli, come la password della posta.
// «Prova» legge scoperta e chiavi del provider e dice l'indirizzo di ritorno, senza salvare. Server: server/oidc.js + settings-store.
// ============================================================
import { t } from './_bridge.js';
import { registerClickActions, registerChangeActions, registerInputActions } from './app-delegation.js';
import { accEnhance, accSummary } from './app-settings-acc.js';

const $ = (id) => document.getElementById(id);
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const _id = (k) => 'set-sso-' + k;
const val = (k) => { const e = $(_id(k)); return e ? e.value : ''; };
const RT = ['admin', 'technician', 'viewer'];

let _saved = null;       // come lo dice il server (senza segreto)
let _sec = 'keep';       // keep | replace | clear
let _dirty = false;
let _busy = false;

async function _json(url, opts) {
    const r = await fetch(url, opts);
    let body = null; try { body = await r.json(); } catch (_) { /* senza corpo */ }
    return { status: r.status, body };
}
function _btn(cls, icon, key, act) {
    const b = _el('button', cls); b.type = 'button'; b.dataset.act = act;
    b.appendChild(_el('i', 'fas ' + icon)); b.appendChild(document.createTextNode(' ')); b.appendChild(_el('span', '', t(key)));
    return b;
}
function _msg(text, cls) { const m = $(_id('msg')); if (m) { m.textContent = text || ''; m.className = 'um-msg' + (cls ? ' ' + cls : ''); } }

function _field(k, labelKey, kind, ph, wide) {
    const l = _el('label', 'set-f' + (wide ? ' set-f-wide' : '')); l.appendChild(_el('span', '', t(labelKey)));
    let c;
    if (kind === 'textarea') { c = document.createElement('textarea'); c.rows = 3; }
    else { c = document.createElement('input'); c.type = 'text'; }
    c.id = _id(k); c.className = 'ai-cfg-input'; c.placeholder = ph || ''; c.autocomplete = 'off'; c.spellcheck = false; c.dataset.input = 'settings-sso-dirty';
    l.appendChild(c); return l;
}

function _build() {
    const box = $('set-sso-card');
    if (!box) return;
    box.textContent = '';
    const card = _el('div', 'set-card');
    const head = _el('div', 'set-card-head');
    const title = _el('span', 'set-card-title'); title.appendChild(_el('i', 'fas fa-building-shield')); title.appendChild(document.createTextNode(' ')); title.appendChild(_el('span', '', t('set.sso.title')));
    const chip = _el('span', 'set-chip off'); chip.id = _id('chip');
    head.appendChild(title); head.appendChild(chip); card.appendChild(head);
    const tog = _el('label', 'ai-cfg-toggle'); const en = document.createElement('input'); en.type = 'checkbox'; en.id = _id('enabled'); en.dataset.change = 'settings-sso-dirty';
    tog.appendChild(en); tog.appendChild(_el('span', '', t('set.sso.enable'))); card.appendChild(tog);

    const grid = _el('div', 'set-grid');
    grid.appendChild(_field('issuer', 'set.sso.issuer', 'text', 'https://login.example.com/realms/azienda', true));
    grid.appendChild(_field('clientId', 'set.sso.clientId', 'text', ''));
    const sec = _el('div', 'set-f'); sec.appendChild(_el('span', '', t('set.sso.secret')));
    const setRow = _el('div', 'set-pw-set'); setRow.id = _id('secret-set'); setRow.style.display = 'none';
    const ok = _el('span', 'set-pw-ok'); ok.appendChild(_el('i', 'fas fa-lock')); ok.appendChild(document.createTextNode(' ')); ok.appendChild(_el('span', '')); setRow.appendChild(ok);
    setRow.appendChild(_btn('um-btn ghost', 'fa-rotate', 'set.pwReplace', 'settings-sso-replace'));
    setRow.appendChild(_btn('um-btn ghost', 'fa-eraser', 'set.pwClear', 'settings-sso-clear'));
    sec.appendChild(setRow);
    const inp = document.createElement('input'); inp.type = 'password'; inp.id = _id('secret'); inp.className = 'ai-cfg-input'; inp.autocomplete = 'new-password'; inp.dataset.input = 'settings-sso-dirty'; inp.placeholder = t('set.sso.secretPh');
    sec.appendChild(inp); grid.appendChild(sec);
    grid.appendChild(_field('publicUrl', 'set.sso.publicUrl', 'text', 'https://infranet.azienda.it', false));
    grid.appendChild(_field('label', 'set.sso.label', 'text', t('set.sso.labelPh'), false));
    const ret = _el('div', 'set-f set-f-wide'); ret.appendChild(_el('span', '', t('set.sso.redirect')));
    const rv = _el('code', 'set-sso-redirect'); rv.id = _id('redirect'); ret.appendChild(rv); grid.appendChild(ret);
    card.appendChild(grid);

    card.appendChild(_el('h4', 'set-sub', t('set.sso.rolesTitle')));
    card.appendChild(_el('p', 'set-intro', t('set.sso.rolesIntro')));
    const g2 = _el('div', 'set-grid');
    g2.appendChild(_field('roleClaim', 'set.sso.claim', 'text', 'groups', true));
    for (const r of RT) g2.appendChild(_field('role-' + r, 'set.sso.role.' + r, 'textarea', t('set.sso.rolePh'), false));
    const dl = _el('label', 'set-f'); dl.appendChild(_el('span', '', t('set.sso.default')));
    const sel = document.createElement('select'); sel.id = _id('defaultRole'); sel.className = 'ai-cfg-input'; sel.dataset.change = 'settings-sso-dirty';
    for (const [v, k] of [['', 'set.sso.defNone'], ['viewer', 'set.sso.role.viewer'], ['technician', 'set.sso.role.technician']]) { const o = document.createElement('option'); o.value = v; o.textContent = t(k); sel.appendChild(o); }
    dl.appendChild(sel); g2.appendChild(dl);
    card.appendChild(g2);

    const hint = _el('div', 'ai-cfg-hint'); hint.appendChild(_el('i', 'fas fa-lock')); hint.appendChild(document.createTextNode(' ')); hint.appendChild(_el('span', '', t('set.sso.hint'))); card.appendChild(hint);
    const row = _el('div', 'um-row'); row.style.marginTop = '10px';
    row.appendChild(_btn('um-btn primary', 'fa-floppy-disk', 'set.save', 'settings-sso-save'));
    row.appendChild(_btn('um-btn ghost', 'fa-plug', 'set.test', 'settings-sso-test'));
    card.appendChild(row);
    const msg = _el('div', 'um-msg'); msg.id = _id('msg'); msg.setAttribute('role', 'status'); card.appendChild(msg);
    box.appendChild(card);
    accEnhance(card, 'sso');
}

function _sumSso() {
    if (!_saved) return;
    let host = '';
    try { host = _saved.issuer ? new URL(_saved.issuer).host : ''; } catch (_) { /* indirizzo già validato dal server */ }
    const g = RT.reduce((a, r) => a + ((_saved.roleMap && _saved.roleMap[r]) || []).length, 0);
    accSummary('sso', host ? t('set.sum.sso', { host, n: g }) : t('set.sum.none'));
}

function _redirect() {
    const e = $(_id('redirect'));
    if (!e) return;
    const u = val('publicUrl').trim().replace(/\/+$/, '');
    e.textContent = u ? u + '/api/auth/oidc/callback' : t('set.sso.redirectNone');
}

function _secretRow() {
    const has = !!(_saved && _saved.clientSecretSet);
    const showInput = !has || _sec === 'replace';
    const row = $(_id('secret-set')), inp = $(_id('secret'));
    if (!row || !inp) return;
    row.style.display = has && !showInput ? 'flex' : 'none';
    inp.style.display = showInput ? '' : 'none';
    if (!showInput) inp.value = '';
    const l = row.querySelector('.set-pw-ok span'); if (l) l.textContent = t(_sec === 'clear' ? 'set.pwClearing' : 'set.pwSet');
}

function _chip() {
    const c = $(_id('chip'));
    if (!c || !_saved) return;
    let key = 'set.chipOff', cls = 'off';
    if (_dirty) { key = 'set.chipDirty'; cls = 'warn'; }
    else if (_saved.enabled) { const ready = !!(_saved.issuer && _saved.clientId && _saved.publicUrl); key = ready ? 'set.chipReady' : 'set.chipIncomplete'; cls = ready ? 'ok' : 'warn'; }
    c.textContent = t(key); c.className = 'set-chip ' + cls;
    _sumSso();
}

function _fill(s) {
    _saved = s; _sec = 'keep'; _dirty = false;
    $(_id('enabled')).checked = !!s.enabled;
    for (const k of ['issuer', 'clientId', 'publicUrl', 'label', 'roleClaim']) $(_id(k)).value = s[k] || '';
    for (const r of RT) $(_id('role-' + r)).value = ((s.roleMap && s.roleMap[r]) || []).join('\n');
    $(_id('defaultRole')).value = s.defaultRole || '';
    $(_id('secret')).value = '';
    _secretRow(); _chip(); _redirect();
}

function _fields() {
    const o = { enabled: !!($(_id('enabled')) && $(_id('enabled')).checked), issuer: val('issuer').trim(), clientId: val('clientId').trim(), publicUrl: val('publicUrl').trim(), label: val('label').trim(), roleClaim: val('roleClaim').trim(), defaultRole: val('defaultRole'), roleMap: {} };
    for (const r of RT) o.roleMap[r] = val('role-' + r);
    return o;
}
function _secret() {
    if (_sec === 'clear') return '';
    if (_sec === 'replace' || !(_saved && _saved.clientSecretSet)) { const v = val('secret'); return v === '' ? undefined : v; }
    return undefined;
}

export async function loadSso() {
    if (!$('set-sso-card')) return;
    _build();
    const { status, body } = await _json('/api/settings');
    if (status !== 200 || !body || !body.settings || !body.settings.sso) { _msg(t('set.loadErr'), 'err'); return; }
    _fill(body.settings.sso);
}

async function save() {
    if (_busy) return; _busy = true; _msg('');
    try {
        const payload = _fields(); const sv = _secret(); if (sv !== undefined) payload.clientSecret = sv;
        const { status, body } = await _json('/api/settings/sso', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (status === 200 && body && body.ok) { _fill(body.settings); _msg(t('set.saved'), 'ok'); return; }
        const e = body && body.error;
        _msg(e === 'issuer' || e === 'publicUrl' ? t('set.sso.err.' + e) : e === 'incomplete' ? t('set.sso.err.incomplete') : t('set.saveErr'), 'err');
    } catch (_) { _msg(t('set.saveErr'), 'err'); }
    finally { _busy = false; }
}

async function test() {
    if (_busy) return; _busy = true;
    const b = document.querySelector('[data-act="settings-sso-test"]'); if (b) b.disabled = true;
    _msg(t('set.testing'));
    try {
        const config = _fields(); const sv = _secret(); if (sv !== undefined && sv !== '') config.clientSecret = sv;
        const { body } = await _json('/api/settings/sso/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config }) });
        if (body && body.ok) _msg(t('set.sso.testOk', { host: body.host, n: body.keys }), 'ok');
        else if (body && body.error === 'busy') _msg(t('set.testBusy'), 'err');
        else _msg(t('set.sso.testErr.' + ((body && body.code) || 'network')), 'err');
    } catch (_) { _msg(t('set.sso.testErr.network'), 'err'); }
    finally { _busy = false; if (b) b.disabled = false; }
}

function _markDirty() { _dirty = true; _msg(''); _chip(); _redirect(); }

registerClickActions({
    'settings-sso-save': () => { save(); },
    'settings-sso-test': () => { test(); },
    'settings-sso-replace': () => { _sec = 'replace'; _secretRow(); const i = $(_id('secret')); if (i) i.focus(); _markDirty(); },
    'settings-sso-clear': () => { _sec = 'clear'; _secretRow(); _markDirty(); },
});
registerChangeActions({ 'settings-sso-dirty': () => _markDirty() });
registerInputActions({ 'settings-sso-dirty': () => _markDirty() });

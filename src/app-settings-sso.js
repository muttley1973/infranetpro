// ============================================================
// IMPOSTAZIONI › ACCESSO — l'accesso con i provider (OpenID Connect). Solo amministratore.
//
// Un indirizzo pubblico di InfraNet (uno solo, e con lui l'indirizzo di ritorno da registrare presso ogni provider) e poi UN provider PER RIGA:
// Microsoft, Google, AWS (Cognito) e gli OpenID (generico, Authentik, Keycloak, Okta). Ogni riga si apre per dire il client, il segreto,
// chi entra e con che ruolo: per ogni ruolo i valori del claim (nomi di gruppo), i domini e-mail ammessi, e un ruolo di ripiego (di default chi non
// corrisponde a niente NON entra). I campi che servono li dice il CATALOGO del server (settings.sso.catalog): una riga nuova compare da sola.
// Il segreto non torna mai dal server: «già impostato» con Sostituisci / Togli.
// «Prova» legge scoperta e chiavi del provider senza salvare. Server: server/oidc.js.
// ============================================================
import { t } from './_bridge.js';
import { registerClickActions, registerChangeActions, registerInputActions } from './app-delegation.js';
import { accEnhance, accSummary } from './app-settings-acc.js';

const $ = (id) => document.getElementById(id);
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const RT = ['admin', 'technician', 'viewer'];
const NAMES = { microsoft: 'Microsoft', google: 'Google', aws: 'AWS (Cognito)', oidc: 'OpenID Connect', authentik: 'Authentik', keycloak: 'Keycloak', okta: 'Okta' };
// Il marchio: un glifo del font dei marchi, oppure una sagoma SVG (vendor/loghi) colorata dalla pagina.
const MARKS = { microsoft: ['fab fa-microsoft'], google: ['fab fa-google'], aws: ['fab fa-aws'], oidc: ['fab fa-openid'], authentik: ['logo', 'authentik'], keycloak: ['logo', 'keycloak'], okta: ['logo', 'okta'] };
const PH = { issuer: { oidc: 'https://login.azienda.it', authentik: 'https://auth.azienda.it/application/o/infranet/', keycloak: 'https://sso.azienda.it/realms/azienda', okta: 'https://azienda.okta.com/oauth2/default' }, region: 'eu-west-1', poolId: 'eu-west-1_AbCdEfGhI', tenant: '11111111-2222-3333-4444-555555555555' };

let _sso = null;         // come lo dice il server (senza segreti)
const _st = {};          // per provider: { saved, sec: keep|replace|clear, dirty }
let _busy = false;

async function _json(url, opts) {
    const r = await fetch(url, opts);
    let body = null; try { body = await r.json(); } catch (_) { /* senza corpo */ }
    return { status: r.status, body };
}
const _id = (p, k) => 'set-sso-' + p + '-' + k;
const val = (p, k) => { const e = $(_id(p, k)); return e ? e.value : ''; };
const _icon = (id) => {
    const m = MARKS[id] || ['fas fa-key'];
    if (m[0] === 'logo') { const i = _el('i', 'set-logo'); i.style.setProperty('--logo', 'url(/vendor/loghi/' + m[1] + '.svg)'); return i; }
    return _el('i', m[0]);
};
function _btn(cls, icon, key, act, id) {
    const b = _el('button', cls); b.type = 'button'; b.dataset.act = act; if (id) b.dataset.prov = id;
    b.appendChild(_el('i', 'fas ' + icon)); b.appendChild(document.createTextNode(' ')); b.appendChild(_el('span', '', t(key)));
    return b;
}
function _msg(id, text, cls) { const m = $(_id(id, 'msg')); if (m) { m.textContent = text || ''; m.className = 'um-msg' + (cls ? ' ' + cls : ''); } }
function _gmsg(text, cls) { const m = $('set-sso-gmsg'); if (m) { m.textContent = text || ''; m.className = 'um-msg' + (cls ? ' ' + cls : ''); } }

function _field(p, k, labelKey, kind, ph, wide) {
    const l = _el('label', 'set-f' + (wide ? ' set-f-wide' : '')); l.appendChild(_el('span', '', t(labelKey)));
    const c = kind === 'textarea' ? Object.assign(document.createElement('textarea'), { rows: kind === 'textarea' && k === 'domains' ? 2 : 3 }) : Object.assign(document.createElement('input'), { type: 'text' });
    c.id = _id(p, k); c.className = 'ai-cfg-input'; c.placeholder = ph || ''; c.autocomplete = 'off'; c.spellcheck = false; c.dataset.input = 'settings-sso-dirty'; c.dataset.prov = p;
    l.appendChild(c); return l;
}

function _buildShared() {
    const box = $('set-sso-shared');
    if (!box) return;
    box.textContent = '';
    const g = _el('div', 'set-grid');
    const l = _field('shared', 'publicUrl', 'set.sso.publicUrl', 'text', 'https://infranet.azienda.it', true);
    l.querySelector('input').dataset.input = 'settings-sso-pub-dirty';
    g.appendChild(l);
    const ret = _el('div', 'set-f set-f-wide'); ret.appendChild(_el('span', '', t('set.sso.redirect')));
    const rv = _el('code', 'set-sso-redirect'); rv.id = 'set-sso-redirect'; ret.appendChild(rv); g.appendChild(ret);
    box.appendChild(g);
    const row = _el('div', 'um-row');
    row.appendChild(_btn('um-btn primary', 'fa-floppy-disk', 'set.save', 'settings-sso-pub-save'));
    box.appendChild(row);
    const m = _el('div', 'um-msg'); m.id = 'set-sso-gmsg'; m.setAttribute('role', 'status'); box.appendChild(m);
}

function _buildProvider(def, parent) {
    const id = def.id;
    const card = _el('div', 'set-card');
    const head = _el('div', 'set-card-head');
    const title = _el('span', 'set-card-title'); title.appendChild(_icon(id)); title.appendChild(document.createTextNode(' ')); title.appendChild(_el('span', '', NAMES[id]));
    const chip = _el('span', 'set-chip off'); chip.id = _id(id, 'chip');
    head.appendChild(title); head.appendChild(chip); card.appendChild(head);

    const tog = _el('label', 'ai-cfg-toggle'); const en = document.createElement('input'); en.type = 'checkbox'; en.id = _id(id, 'enabled'); en.dataset.change = 'settings-sso-dirty'; en.dataset.prov = id;
    tog.appendChild(en); tog.appendChild(_el('span', '', t('set.sso.enable', { name: NAMES[id] }))); card.appendChild(tog);

    const grid = _el('div', 'set-grid');
    for (const f of def.fields) grid.appendChild(_field(id, f, 'set.sso.f.' + f, 'text', (f === 'issuer' ? PH.issuer[id] : PH[f]) || '', f === 'issuer'));
    grid.appendChild(_field(id, 'clientId', 'set.sso.clientId', 'text', ''));
    const sec = _el('div', 'set-f'); sec.appendChild(_el('span', '', t('set.sso.secret')));
    const setRow = _el('div', 'set-pw-set'); setRow.id = _id(id, 'secret-set'); setRow.style.display = 'none';
    const ok = _el('span', 'set-pw-ok'); ok.appendChild(_el('i', 'fas fa-lock')); ok.appendChild(document.createTextNode(' ')); ok.appendChild(_el('span', '')); setRow.appendChild(ok);
    setRow.appendChild(_btn('um-btn ghost', 'fa-rotate', 'set.pwReplace', 'settings-sso-replace', id));
    setRow.appendChild(_btn('um-btn ghost', 'fa-eraser', 'set.pwClear', 'settings-sso-clear', id));
    sec.appendChild(setRow);
    const inp = document.createElement('input'); inp.type = 'password'; inp.placeholder = t('set.sso.secretPh');
    inp.id = _id(id, 'secret'); inp.className = 'ai-cfg-input'; inp.autocomplete = 'new-password'; inp.dataset.input = 'settings-sso-dirty'; inp.dataset.prov = id;
    sec.appendChild(inp); grid.appendChild(sec);
    grid.appendChild(_field(id, 'label', 'set.sso.label', 'text', t('set.sso.labelPh', { name: NAMES[id] })));
    card.appendChild(grid);

    card.appendChild(_el('h4', 'set-sub', t('set.sso.rolesTitle')));
    const g2 = _el('div', 'set-grid');
    g2.appendChild(_field(id, 'roleClaim', 'set.sso.claim', 'text', def.defaults.roleClaim));
    g2.appendChild(_field(id, 'domains', 'set.sso.domains', 'textarea', 'azienda.it'));
    for (const r of RT) g2.appendChild(_field(id, 'role-' + r, 'set.sso.role.' + r, 'textarea', t('set.sso.rolePh')));
    const dl = _el('label', 'set-f'); dl.appendChild(_el('span', '', t('set.sso.default')));
    const sel = document.createElement('select'); sel.id = _id(id, 'defaultRole'); sel.className = 'ai-cfg-input'; sel.dataset.change = 'settings-sso-dirty'; sel.dataset.prov = id;
    for (const [v, k] of [['', 'set.sso.defNone'], ['viewer', 'set.sso.role.viewer'], ['technician', 'set.sso.role.technician']]) { const o = document.createElement('option'); o.value = v; o.textContent = t(k); sel.appendChild(o); }
    dl.appendChild(sel); g2.appendChild(dl);
    card.appendChild(g2);
    const hint = _el('div', 'ai-cfg-hint'); hint.appendChild(_el('i', 'fas fa-lock')); hint.appendChild(document.createTextNode(' ')); hint.appendChild(_el('span', '', t('set.sso.hint'))); card.appendChild(hint);
    const row = _el('div', 'um-row'); row.style.marginTop = '10px';
    row.appendChild(_btn('um-btn primary', 'fa-floppy-disk', 'set.save', 'settings-sso-save', id));
    row.appendChild(_btn('um-btn ghost', 'fa-plug', 'set.test', 'settings-sso-test', id));
    card.appendChild(row);
    const msg = _el('div', 'um-msg'); msg.id = _id(id, 'msg'); msg.setAttribute('role', 'status'); card.appendChild(msg);
    parent.appendChild(card);
    accEnhance(card, 'sso-' + id);
    const ic = card.querySelector('.set-acc-ic'); if (ic) ic.classList.add('sso-' + id);
}

function _build() {
    const box = $('set-sso-card');
    if (!box || !_sso) return;
    box.textContent = '';
    const shared = _el('div'); shared.id = 'set-sso-shared'; box.appendChild(shared);
    _buildShared();
    for (const group of ['account', 'openid']) {
        box.appendChild(_el('h4', 'set-sub', t('set.sso.group.' + group)));
        const wrap = _el('div'); box.appendChild(wrap);
        for (const def of _sso.catalog.filter((d) => d.group === group)) _buildProvider(def, wrap);
    }
}

function _complete(def, s) {
    if (!s.clientId) return false;
    for (const f of def.fields) if (!s[f]) return false;
    return !!_sso.publicUrl;
}
function _sum(def) {
    const s = _st[def.id].saved; if (!s) return;
    const short = (v) => (String(v).length > 14 ? String(v).slice(0, 4) + '…' + String(v).slice(-4) : String(v));
    let host = '';
    try { host = s.issuer ? new URL(s.issuer).host : ''; } catch (_) { /* già validato dal server */ }
    const g = RT.reduce((a, r) => a + ((s.roleMap && s.roleMap[r]) || []).length, 0);
    let line = '';
    if (s.clientId) {
        if (def.id === 'microsoft') line = t('set.sso.sum.tenant', { tenant: short(s.tenant || '—') });
        else if (def.id === 'aws') line = (s.region || '—') + ' · ' + short(s.poolId || '—');
        else if (host) line = host;
        else line = t('set.sso.sum.client', { id: short(s.clientId) });
        if (g) line += ' · ' + (g === 1 ? t('set.sso.sum.group1') : t('set.sso.sum.groups', { n: g }));
        if ((s.allowedDomains || []).length) line += ' · ' + s.allowedDomains.join(', ');
    }
    accSummary('sso-' + def.id, line || t('set.sum.none'));
}
function _chip(def) {
    const id = def.id, st = _st[id], c = $(_id(id, 'chip'));
    if (!c || !st.saved) return;
    let key = 'set.chipOff', cls = 'off';
    if (st.dirty) { key = 'set.chipDirty'; cls = 'warn'; }
    else if (st.saved.enabled) { const ready = _complete(def, st.saved); key = ready ? 'set.chipReady' : 'set.chipIncomplete'; cls = ready ? 'ok' : 'warn'; }
    c.textContent = t(key); c.className = 'set-chip ' + cls;
    _sum(def);
}
function _secretRow(def) {
    const id = def.id, st = _st[id];
    const has = !!(st.saved && st.saved.clientSecretSet);
    const showInput = !has || st.sec === 'replace';
    const row = $(_id(id, 'secret-set')), inp = $(_id(id, 'secret'));
    if (!row || !inp) return;
    row.style.display = has && !showInput ? 'flex' : 'none';
    inp.style.display = showInput ? '' : 'none';
    if (!showInput) inp.value = '';
    const l = row.querySelector('.set-pw-ok span'); if (l) l.textContent = t(st.sec === 'clear' ? 'set.pwClearing' : 'set.pwSet');
}
function _redirect() {
    const e = $('set-sso-redirect');
    if (!e) return;
    const u = val('shared', 'publicUrl').trim().replace(/\/+$/, '');
    e.textContent = u ? u + '/api/auth/oidc/callback' : t('set.sso.redirectNone');
}
function _fill(def) {
    const id = def.id, s = _sso.providers[id];
    _st[id] = { saved: s, sec: 'keep', dirty: false };
    $(_id(id, 'enabled')).checked = !!s.enabled;
    for (const k of ['clientId', 'label', 'roleClaim', ...def.fields]) { const e = $(_id(id, k)); if (e) e.value = s[k] || ''; }
    $(_id(id, 'domains')).value = (s.allowedDomains || []).join('\n');
    for (const r of RT) $(_id(id, 'role-' + r)).value = ((s.roleMap && s.roleMap[r]) || []).join('\n');
    $(_id(id, 'defaultRole')).value = s.defaultRole || '';
    $(_id(id, 'secret')).value = '';
    _secretRow(def); _chip(def);
}
function _fillAll() {
    const e = $(_id('shared', 'publicUrl')); if (e) e.value = _sso.publicUrl || '';
    for (const def of _sso.catalog) _fill(def);
    _redirect();
}

export const ssoName = (id) => NAMES[id] || id;

export async function loadSso() {
    if (!$('set-sso-card')) return;
    const { status, body } = await _json('/api/settings');
    if (status !== 200 || !body || !body.settings || !body.settings.sso) { _gmsg(t('set.loadErr'), 'err'); return; }
    _sso = body.settings.sso;
    _build();
    _fillAll();
}

const _def = (id) => _sso && _sso.catalog.find((d) => d.id === id);
function _fields(def) {
    const id = def.id;
    const o = { enabled: !!($(_id(id, 'enabled')) && $(_id(id, 'enabled')).checked), clientId: val(id, 'clientId').trim(), label: val(id, 'label').trim(), roleClaim: val(id, 'roleClaim').trim(), defaultRole: val(id, 'defaultRole'), allowedDomains: val(id, 'domains'), roleMap: {} };
    for (const f of def.fields) o[f] = val(id, f).trim();
    for (const r of RT) o.roleMap[r] = val(id, 'role-' + r);
    return o;
}
function _secret(def) {
    const st = _st[def.id];
    if (st.sec === 'clear') return '';
    if (st.sec === 'replace' || !(st.saved && st.saved.clientSecretSet)) { const v = val(def.id, 'secret'); return v === '' ? undefined : v; }
    return undefined;
}
function _errText(body) {
    const e = body && body.error;
    if (e === 'issuer' || e === 'publicUrl') return t('set.sso.err.' + e);
    if (e === 'incomplete') return t('set.sso.err.incomplete', { field: t('set.sso.f.' + ((body && body.field) || 'clientId')) });
    return t('set.saveErr');
}

async function savePub() {
    if (_busy) return; _busy = true; _gmsg('');
    try {
        const { status, body } = await _json('/api/settings/sso', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ publicUrl: val('shared', 'publicUrl').trim() }) });
        if (status === 200 && body && body.ok) { _sso = body.settings; _fillAll(); _gmsg(t('set.saved'), 'ok'); return; }
        _gmsg(_errText(body), 'err');
    } catch (_) { _gmsg(t('set.saveErr'), 'err'); }
    finally { _busy = false; }
}

async function saveProvider(id) {
    const def = _def(id);
    if (!def || _busy) return; _busy = true; _msg(id, '');
    try {
        // l'indirizzo pubblico, se è stato toccato, si salva prima: senza, un provider non si può accendere
        const pub = val('shared', 'publicUrl').trim();
        if (pub !== (_sso.publicUrl || '')) {
            const r0 = await _json('/api/settings/sso', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ publicUrl: pub }) });
            if (!(r0.status === 200 && r0.body && r0.body.ok)) { _msg(id, _errText(r0.body), 'err'); return; }
            _sso = r0.body.settings;
        }
        const payload = _fields(def); const sv = _secret(def); if (sv !== undefined) payload.clientSecret = sv;
        const { status, body } = await _json('/api/settings/sso/providers/' + encodeURIComponent(id), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (status === 200 && body && body.ok) { _sso = body.settings; _fillAll(); _msg(id, t('set.saved'), 'ok'); return; }
        _msg(id, _errText(body), 'err');
    } catch (_) { _msg(id, t('set.saveErr'), 'err'); }
    finally { _busy = false; }
}

async function testProvider(id) {
    const def = _def(id);
    if (!def || _busy) return; _busy = true;
    const b = document.querySelector('[data-act="settings-sso-test"][data-prov="' + id + '"]'); if (b) b.disabled = true;
    _msg(id, t('set.testing'));
    try {
        const config = _fields(def); const sv = _secret(def); if (sv !== undefined && sv !== '') config.clientSecret = sv;
        const { body } = await _json('/api/settings/sso/providers/' + encodeURIComponent(id) + '/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ config, publicUrl: val('shared', 'publicUrl').trim() }) });
        if (body && body.ok) _msg(id, t('set.sso.testOk', { host: body.host, n: body.keys }), 'ok');
        else if (body && body.error === 'busy') _msg(id, t('set.testBusy'), 'err');
        else _msg(id, t('set.sso.testErr.' + ((body && body.code) || 'network')) + (body && body.part && body.code === 'config' ? ' (' + t('set.sso.f.' + body.part) + ')' : ''), 'err');
    } catch (_) { _msg(id, t('set.sso.testErr.network'), 'err'); }
    finally { _busy = false; if (b) b.disabled = false; }
}

function _markDirty(el) {
    const id = el && el.dataset && el.dataset.prov; const def = _def(id);
    if (!def) return;
    _st[id].dirty = true; _msg(id, ''); _chip(def);
}

registerClickActions({
    'settings-sso-pub-save': () => { savePub(); },
    'settings-sso-save': (el) => { saveProvider(el.dataset.prov); },
    'settings-sso-test': (el) => { testProvider(el.dataset.prov); },
    'settings-sso-replace': (el) => { const id = el.dataset.prov, def = _def(id); _st[id].sec = 'replace'; _secretRow(def); const i = $(_id(id, 'secret')); if (i) i.focus(); _markDirty(el); },
    'settings-sso-clear': (el) => { const id = el.dataset.prov, def = _def(id); _st[id].sec = 'clear'; _secretRow(def); _markDirty(el); },
});
registerChangeActions({ 'settings-sso-dirty': (el) => _markDirty(el) });
registerInputActions({ 'settings-sso-dirty': (el) => _markDirty(el), 'settings-sso-pub-dirty': () => { _gmsg(''); _redirect(); } });

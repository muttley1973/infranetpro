// ============================================================
// IMPOSTAZIONI — la finestra dei parametri dell'installazione (solo amministratore).
//
// Schede: Notifiche · Accesso (SSO) · Assistente AI · Permessi · Prova e registro. Per ora lavorano la posta (con «Prova»), l'Assistente
// AI (spostato qui dagli «Utenti e accessi»: le sue rotte e il suo modulo server non cambiano) e il registro; SSO e Permessi dicono
// onestamente che non ci sono ancora.
//
// I SEGRETI: la password della posta non torna mai dal server (`passwordSet`, sì/no). Nel modulo c'è «già impostata» con
// Sostituisci / Togli; il campo password si vede solo se la si sta cambiando, e non si rilegge mai.
// «Prova» manda UN messaggio con i campi del modulo (non ancora salvati) e non salva niente.
// Server: server/routes/settings.js + server/settings-store.js (parametri, registro) + server/mailer.js (SMTP).
// ============================================================
import { t, getLang } from './_bridge.js';
import { registerClickActions, registerChangeActions, registerInputActions } from './app-delegation.js';

const TABS = ['notif', 'sso', 'ai', 'perm', 'log'];
const OVERLAY = 'settings-overlay';

let _saved = null;            // la posta come l'ha detta il server (senza password)
let _pw = 'keep';             // 'keep' | 'replace' | 'clear' — cosa si farà della password al prossimo salvataggio
let _dirty = false;
let _busy = false;

const $ = (id) => document.getElementById(id);
const val = (id) => { const e = $(id); return e ? e.value : ''; };
const chk = (id) => { const e = $(id); return !!(e && e.checked); };

function _msg(text, cls) {
    const m = $('set-mail-msg');
    if (!m) return;
    m.textContent = text || '';
    m.className = 'um-msg' + (cls ? ' ' + cls : '');
}

// Lo stato del canale, in una parola: spento · da completare · pronto · non salvato.
function _chip() {
    const c = $('set-mail-chip');
    if (!c || !_saved) return;
    let key = 'set.chipOff', cls = 'off';
    if (_dirty) { key = 'set.chipDirty'; cls = 'warn'; }
    else if (_saved.enabled) {
        const ready = !!(_saved.host && _saved.from && _saved.to);
        key = ready ? 'set.chipReady' : 'set.chipIncomplete';
        cls = ready ? 'ok' : 'warn';
    }
    c.textContent = t(key);
    c.className = 'set-chip ' + cls;
}

function _renderPw() {
    const setRow = $('set-mail-pw-set'), input = $('set-mail-password');
    if (!setRow || !input) return;
    const has = !!(_saved && _saved.passwordSet);
    const showInput = !has || _pw === 'replace';
    setRow.style.display = has && !showInput ? 'flex' : 'none';
    input.style.display = showInput ? '' : 'none';
    input.placeholder = '';
    if (has && _pw === 'clear') {
        setRow.querySelector('.set-pw-ok span').textContent = t('set.pwClearing');
    } else if (setRow.querySelector('.set-pw-ok span')) {
        setRow.querySelector('.set-pw-ok span').textContent = t('set.pwSet');
    }
    if (!showInput) input.value = '';
}

function _fill(mail) {
    _saved = mail;
    $('set-mail-enabled').checked = !!mail.enabled;
    $('set-mail-host').value = mail.host || '';
    $('set-mail-port').value = mail.port || '';
    $('set-mail-security').value = mail.security || 'starttls';
    $('set-mail-user').value = mail.user || '';
    $('set-mail-from').value = mail.from || '';
    $('set-mail-to').value = mail.to || '';
    $('set-mail-verify').checked = mail.verifyTls !== false;
    $('set-mail-password').value = '';
    _pw = 'keep';
    _dirty = false;
    _renderPw();
    _chip();
}

function _fields() {
    return {
        enabled: chk('set-mail-enabled'),
        host: val('set-mail-host').trim(),
        port: val('set-mail-port').trim(),
        security: val('set-mail-security'),
        user: val('set-mail-user').trim(),
        from: val('set-mail-from').trim(),
        to: val('set-mail-to').trim(),
        verifyTls: chk('set-mail-verify'),
    };
}

// La password da mandare: scritta → quella; «Togli» → vuota (la cancella); altrimenti NON si manda (il server tiene la sua).
function _password() {
    if (_pw === 'clear') return '';
    if (_pw === 'replace' || !(_saved && _saved.passwordSet)) { const v = val('set-mail-password'); return v === '' ? undefined : v; }
    return undefined;
}

async function _json(url, opts) {
    const r = await fetch(url, opts);
    let body = null;
    try { body = await r.json(); } catch (_) { /* risposta senza corpo */ }
    return { status: r.status, body };
}

async function loadMail() {
    _msg('');
    const { status, body } = await _json('/api/settings');
    if (status !== 200 || !body || !body.settings) { _msg(t('set.loadErr'), 'err'); return; }
    _fill(body.settings.notifications.mail);
}

async function saveMail() {
    if (_busy) return;
    _busy = true;
    _msg('');
    try {
        const payload = _fields();
        const pw = _password();
        if (pw !== undefined) payload.password = pw;
        const { status, body } = await _json('/api/settings/notifications/mail', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (status === 200 && body && body.ok) { _fill(body.settings.notifications.mail); _msg(t('set.saved'), 'ok'); return; }
        if (body && body.error === 'recipients') _msg(t('set.errRecipients', { bad: (body.bad || []).join(', ') }), 'err');
        else if (body && body.error === 'from') _msg(t('set.errFrom'), 'err');
        else _msg(t('set.saveErr'), 'err');
    } catch (_) { _msg(t('set.saveErr'), 'err'); }
    finally { _busy = false; }
}

async function testMail() {
    if (_busy) return;
    _busy = true;
    const btn = $('set-mail-test');
    if (btn) btn.disabled = true;
    _msg(t('set.testing'));
    try {
        const config = _fields();
        const pw = _password();
        if (pw !== undefined && pw !== '') config.password = pw;
        const { body } = await _json('/api/settings/notifications/mail/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: getLang && getLang() === 'en' ? 'en' : 'it', config }) });
        if (body && body.ok) _msg(t('set.testOk', { n: body.recipients }), 'ok');
        else if (body && body.error === 'busy') _msg(t('set.testBusy'), 'err');
        else _msg(t('set.err.' + ((body && body.code) || 'protocol')), 'err');
    } catch (_) { _msg(t('set.err.protocol'), 'err'); }
    finally { _busy = false; if (btn) btn.disabled = false; }
}

// ── Il registro ─────────────────────────────────────────────────────────────
function _when(iso) {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso || '');
    return d.toLocaleString(getLang && getLang() === 'en' ? 'en-GB' : 'it-IT', { dateStyle: 'short', timeStyle: 'short' });
}

function _what(e) {
    if (e.what === 'notifications.mail.test') return e.ok ? t('set.log.testOk') : t('set.log.testFail', { code: t('set.err.' + (e.code || 'protocol')) });
    if (e.what === 'notifications.mail.save') {
        const bits = (e.fields || []).map((f) => t('set.field.' + f));
        for (const s of (e.secrets || [])) bits.push(t(s === 'password:removed' ? 'set.log.pwRemoved' : 'set.log.pwReplaced'));
        return t('set.log.mailSave') + (bits.length ? ': ' + bits.join(', ') : '');
    }
    return e.what || '';
}

async function loadLog() {
    const box = $('set-log-list');
    if (!box) return;
    const { status, body } = await _json('/api/settings/log');
    box.textContent = '';
    if (status !== 200 || !body || !Array.isArray(body.log)) { box.textContent = t('set.loadErr'); return; }
    if (!body.log.length) { const p = document.createElement('p'); p.className = 'set-empty'; p.textContent = t('set.log.empty'); box.appendChild(p); return; }
    const list = document.createElement('div');
    list.className = 'set-log';
    for (const e of body.log) {
        const row = document.createElement('div');
        row.className = 'set-log-row' + (e.ok === false ? ' fail' : '');
        const when = document.createElement('span'); when.className = 'set-log-when'; when.textContent = _when(e.at);
        const by = document.createElement('span'); by.className = 'set-log-by'; by.textContent = e.by || '?';
        const what = document.createElement('span'); what.className = 'set-log-what'; what.textContent = _what(e);
        row.appendChild(when); row.appendChild(by); row.appendChild(what);
        list.appendChild(row);
    }
    box.appendChild(list);
}

// ── Finestra e schede ───────────────────────────────────────────────────────
export function settingsSwitchTab(name) {
    if (!TABS.includes(name)) name = 'notif';
    for (const tn of TABS) {
        const tab = $('set-tab-' + tn), pane = $('set-pane-' + tn);
        if (tab) tab.classList.toggle('active', tn === name);
        if (pane) pane.classList.toggle('active', tn === name);
    }
    if (name === 'ai' && typeof _aiCfgLoad === 'function') _aiCfgLoad();   // glue di app-ai.js (bundle): rilegge la config a ogni apertura
    if (name === 'log') loadLog();
}

export function openSettings(tab) {
    const ov = $(OVERLAY);
    if (!ov) return;
    ov.classList.add('open');
    settingsSwitchTab(tab || 'notif');
    loadMail();
}

function closeSettings() {
    const ov = $(OVERLAY);
    if (ov) ov.classList.remove('open');
}

function _markDirty() {
    _dirty = true;
    _msg('');
    _chip();
}

registerClickActions({
    'settings-open': () => openSettings('notif'),
    'settings-close': () => closeSettings(),
    'settings-backdrop': (el, ev) => { if (ev.target === el) closeSettings(); },
    'settings-tab': (el) => settingsSwitchTab(el.dataset.tab),
    'settings-mail-save': () => { saveMail(); },
    'settings-mail-test': () => { testMail(); },
    'settings-pw-replace': () => { _pw = 'replace'; _renderPw(); const i = $('set-mail-password'); if (i) i.focus(); _markDirty(); },
    'settings-pw-clear': () => { _pw = 'clear'; _renderPw(); _markDirty(); },
});
registerInputActions({ 'settings-mail-dirty': () => _markDirty() });
registerChangeActions({ 'settings-mail-dirty': () => _markDirty() });

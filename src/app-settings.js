// ============================================================
// IMPOSTAZIONI — la finestra dei parametri dell'installazione (solo amministratore).
//
// Schede: Notifiche · Assistente AI · Prova e registro (l'Accesso (SSO) e i Permessi stanno in «Utenti e accessi»). Per ora lavorano la posta (con «Prova»), l'Assistente
// AI (spostato qui dagli «Utenti e accessi»: le sue rotte e il suo modulo server non cambiano) e il registro; SSO e Permessi dicono
// onestamente che non ci sono ancora (l'Accesso ha già il secondo fattore: src/app-settings-mfa.js).
//
// I SEGRETI: la password della posta non torna mai dal server (`passwordSet`, sì/no). Nel modulo c'è «già impostata» con
// Sostituisci / Togli; il campo password si vede solo se la si sta cambiando, e non si rilegge mai.
// «Prova» manda UN messaggio con i campi del modulo (non ancora salvati) e non salva niente.
// Server: server/routes/settings.js + server/settings-store.js (parametri, registro) + server/mailer.js (SMTP).
// ============================================================
import { renderTagsPane } from './app-tags.js';
import { t, getLang } from './_bridge.js';
import { registerClickActions, registerChangeActions, registerInputActions } from './app-delegation.js';
import { ssoName } from './app-settings-sso.js';
import { accEnhance, accSummary } from './app-settings-acc.js';
import { loadDeadlines } from './app-settings-deadlines.js';   // la scheda «Scadenze»
import { loadCatalog } from './app-settings-catalog.js';   // la scheda «Cataloghi»
import { loadBackup } from './app-settings-backup.js';   // la scheda «Backup»
import { loadPhone } from './app-settings-phone.js';   // la scheda «Telefono»: l'indirizzo dei QR
import { showConfirm } from './app-core.js';

const TABS = ['notif', 'deadlines', 'catalog', 'tags', 'backup', 'phone', 'ai', 'log'];   // Permessi e Accesso (SSO) stanno in «Utenti e accessi» (src/app-auth.js)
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
    _sumMail();
}

function _sumMail() {
    if (!_saved) return;
    const n = String(_saved.to || '').split(',').map((x) => x.trim()).filter(Boolean).length;
    accSummary('mail', _saved.host ? t(n === 1 ? 'set.sum.mail1' : 'set.sum.mailN', { host: _saved.host, n }) : t('set.sum.none'));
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

// ── Telegram e webhook: due schede con la stessa forma, disegnate da una definizione ─────────────────────────────────
// Il segreto (il token del bot · l'URL del webhook) non torna mai dal server: la scheda dice «già impostato» con Sostituisci / Togli.
const CHANNELS = {
    telegram: {
        icon: 'fa-paper-plane', title: 'set.tgTitle', enable: 'set.tgEnable', hint: 'set.tgHint',
        fields: [{ k: 'chatId', type: 'text', label: 'set.tgChat', ph: '-1001234567890  /  @canale' }],
        secret: { k: 'botToken', label: 'set.tgToken', ph: '123456789:AAH…', setText: 'set.pwSet' },
        complete: (s) => !!(s.botTokenSet && s.chatId),
    },
    webhook: {
        icon: 'fa-plug', title: 'set.whTitle', enable: 'set.whEnable', hint: 'set.whHint',
        fields: [
            { k: 'format', type: 'select', label: 'set.whFormat', options: [['json', 'set.fmtJson'], ['slack', 'set.fmtSlack'], ['discord', 'set.fmtDiscord'], ['teams', 'set.fmtTeams']] },
            { k: 'verifyTls', type: 'checkbox', label: 'set.whVerify' },
        ],
        secret: { k: 'url', label: 'set.whUrl', ph: 'https://…', setText: 'set.urlSet' },
        complete: (s) => !!s.urlSet,
    },
};
const _ch = { telegram: { saved: null, pw: 'keep', dirty: false }, webhook: { saved: null, pw: 'keep', dirty: false } };
const _cid = (ch, k) => 'set-' + ch + '-' + k;
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
function _btn(cls, icon, key, act, ch) {
    const b = _el('button', cls); b.type = 'button'; b.dataset.act = act; b.dataset.chan = ch;
    const i = _el('i', 'fas ' + icon); b.appendChild(i); b.appendChild(document.createTextNode(' ')); b.appendChild(_el('span', '', t(key)));
    return b;
}

function _buildChannel(ch) {
    const def = CHANNELS[ch];
    const box = $('set-chan-' + ch);
    if (!box) return;
    box.textContent = '';
    const card = _el('div', 'set-card');
    const head = _el('div', 'set-card-head');
    const title = _el('span', 'set-card-title'); title.appendChild(_el('i', 'fas ' + def.icon)); title.appendChild(document.createTextNode(' ')); title.appendChild(_el('span', '', t(def.title)));
    const chip = _el('span', 'set-chip off'); chip.id = _cid(ch, 'chip');
    head.appendChild(title); head.appendChild(chip); card.appendChild(head);
    const tog = _el('label', 'ai-cfg-toggle'); const en = document.createElement('input'); en.type = 'checkbox'; en.id = _cid(ch, 'enabled'); en.dataset.change = 'settings-chan-dirty'; en.dataset.chan = ch;
    tog.appendChild(en); tog.appendChild(_el('span', '', t(def.enable))); card.appendChild(tog);
    const grid = _el('div', 'set-grid');
    for (const f of def.fields) {
        if (f.type === 'checkbox') {
            const l = _el('label', 'ai-cfg-check set-f-wide'); const c = document.createElement('input'); c.type = 'checkbox'; c.id = _cid(ch, f.k); c.dataset.change = 'settings-chan-dirty'; c.dataset.chan = ch;
            l.appendChild(c); l.appendChild(_el('span', '', t(f.label))); grid.appendChild(l); continue;
        }
        const l = _el('label', 'set-f'); l.appendChild(_el('span', '', t(f.label)));
        let c;
        if (f.type === 'select') { c = document.createElement('select'); for (const [v, k] of f.options) { const o = document.createElement('option'); o.value = v; o.textContent = t(k); c.appendChild(o); } c.dataset.change = 'settings-chan-dirty'; }
        else { c = document.createElement('input'); c.type = 'text'; c.placeholder = f.ph || ''; c.autocomplete = 'off'; c.dataset.input = 'settings-chan-dirty'; }
        c.className = 'ai-cfg-input'; c.id = _cid(ch, f.k); c.dataset.chan = ch;
        l.appendChild(c); grid.appendChild(l);
    }
    const sec = _el('div', 'set-f set-f-wide'); sec.appendChild(_el('span', '', t(def.secret.label)));
    const setRow = _el('div', 'set-pw-set'); setRow.id = _cid(ch, 'secret-set'); setRow.style.display = 'none';
    const ok = _el('span', 'set-pw-ok'); ok.appendChild(_el('i', 'fas fa-lock')); ok.appendChild(document.createTextNode(' ')); ok.appendChild(_el('span', '')); setRow.appendChild(ok);
    setRow.appendChild(_btn('um-btn ghost', 'fa-rotate', 'set.pwReplace', 'settings-chan-replace', ch));
    setRow.appendChild(_btn('um-btn ghost', 'fa-eraser', 'set.pwClear', 'settings-chan-clear', ch));
    sec.appendChild(setRow);
    const inp = document.createElement('input'); inp.type = 'password'; inp.id = _cid(ch, 'secret'); inp.className = 'ai-cfg-input'; inp.placeholder = def.secret.ph || ''; inp.autocomplete = 'new-password'; inp.dataset.input = 'settings-chan-dirty'; inp.dataset.chan = ch;
    sec.appendChild(inp); grid.appendChild(sec); card.appendChild(grid);
    const hint = _el('div', 'ai-cfg-hint'); hint.appendChild(_el('i', 'fas fa-lock')); hint.appendChild(document.createTextNode(' ')); hint.appendChild(_el('span', '', t(def.hint))); card.appendChild(hint);
    const row = _el('div', 'um-row'); row.style.marginTop = '10px';
    row.appendChild(_btn('um-btn primary', 'fa-floppy-disk', 'set.save', 'settings-chan-save', ch));
    row.appendChild(_btn('um-btn ghost', 'fa-paper-plane', 'set.test', 'settings-chan-test', ch));
    card.appendChild(row);
    const msg = _el('div', 'um-msg'); msg.id = _cid(ch, 'msg'); msg.setAttribute('role', 'status'); card.appendChild(msg);
    box.appendChild(card);
    accEnhance(card, ch);
    _sumChan(ch);
}

function _sumChan(ch) {
    const sv = _ch[ch].saved;
    if (!sv) return;
    if (ch === 'telegram') accSummary(ch, sv.botTokenSet ? (sv.chatId ? t('set.sum.tgChat', { chat: sv.chatId }) : t('set.sum.tgBot')) : t('set.sum.none'));
    else accSummary(ch, sv.urlSet ? t('set.sum.whHost', { host: sv.urlHost || '', format: t('set.fmt' + String(sv.format || 'json').replace(/^./, (c) => c.toUpperCase())) }) : t('set.sum.none'));
}

function _cmsg(ch, text, cls) { const m = $(_cid(ch, 'msg')); if (m) { m.textContent = text || ''; m.className = 'um-msg' + (cls ? ' ' + cls : ''); } }

function _chanChip(ch) {
    const c = $(_cid(ch, 'chip')), st = _ch[ch];
    if (!c || !st.saved) return;
    let key = 'set.chipOff', cls = 'off';
    if (st.dirty) { key = 'set.chipDirty'; cls = 'warn'; }
    else if (st.saved.enabled) { const ready = CHANNELS[ch].complete(st.saved); key = ready ? 'set.chipReady' : 'set.chipIncomplete'; cls = ready ? 'ok' : 'warn'; }
    c.textContent = t(key); c.className = 'set-chip ' + cls;
    _sumChan(ch);
}

function _chanSecretRow(ch) {
    const st = _ch[ch], def = CHANNELS[ch];
    const has = !!(st.saved && (ch === 'telegram' ? st.saved.botTokenSet : st.saved.urlSet));
    const showInput = !has || st.pw === 'replace';
    const row = $(_cid(ch, 'secret-set')), inp = $(_cid(ch, 'secret'));
    if (!row || !inp) return;
    row.style.display = has && !showInput ? 'flex' : 'none';
    inp.style.display = showInput ? '' : 'none';
    if (!showInput) inp.value = '';
    const label = row.querySelector('.set-pw-ok span');
    if (label) label.textContent = st.pw === 'clear' ? t('set.pwClearing') : (t(def.secret.setText) + (ch === 'webhook' && st.saved.urlHost ? ' — ' + st.saved.urlHost : ''));
}

function _fillChannel(ch, saved) {
    const st = _ch[ch], def = CHANNELS[ch];
    st.saved = saved; st.pw = 'keep'; st.dirty = false;
    $(_cid(ch, 'enabled')).checked = !!saved.enabled;
    for (const f of def.fields) { const e = $(_cid(ch, f.k)); if (!e) continue; if (f.type === 'checkbox') e.checked = saved[f.k] !== false; else e.value = saved[f.k] || ''; }
    $(_cid(ch, 'secret')).value = '';
    _chanSecretRow(ch); _chanChip(ch);
}

function _chanFields(ch) {
    const out = { enabled: chk(_cid(ch, 'enabled')) };
    for (const f of CHANNELS[ch].fields) out[f.k] = f.type === 'checkbox' ? chk(_cid(ch, f.k)) : val(_cid(ch, f.k)).trim();
    return out;
}

// Il segreto da mandare: scritto → quello; «Togli» → vuoto (lo cancella); altrimenti NON si manda (il server tiene il suo).
function _chanSecret(ch) {
    const st = _ch[ch], k = CHANNELS[ch].secret.k;
    const has = !!(st.saved && (ch === 'telegram' ? st.saved.botTokenSet : st.saved.urlSet));
    if (st.pw === 'clear') return { [k]: '' };
    if (st.pw === 'replace' || !has) { const v = val(_cid(ch, 'secret')).trim(); return v ? { [k]: v } : {}; }
    return {};
}

async function saveChannel(ch) {
    if (_busy) return;
    _busy = true; _cmsg(ch, '');
    try {
        const { status, body } = await _json('/api/settings/notifications/' + ch, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign(_chanFields(ch), _chanSecret(ch))) });
        if (status === 200 && body && body.ok) { _fillChannel(ch, body.settings); _cmsg(ch, t('set.saved'), 'ok'); return; }
        const e = body && body.error;
        _cmsg(ch, e === 'token' ? t('set.errToken') : e === 'chat' ? t('set.errChat') : e === 'url' ? t('set.errUrl') : t('set.saveErr'), 'err');
    } catch (_) { _cmsg(ch, t('set.saveErr'), 'err'); }
    finally { _busy = false; }
}

async function testChannel(ch) {
    if (_busy) return;
    _busy = true; _cmsg(ch, t('set.testing'));
    try {
        const config = Object.assign(_chanFields(ch), _chanSecret(ch));
        if (config[CHANNELS[ch].secret.k] === '') delete config[CHANNELS[ch].secret.k];   // «Togli» + Prova: si prova col salvato, la rimozione è al salvataggio
        const { body } = await _json('/api/settings/notifications/' + ch + '/test', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ lang: getLang && getLang() === 'en' ? 'en' : 'it', config }) });
        if (body && body.ok) _cmsg(ch, t('set.testOk1'), 'ok');
        else if (body && body.error === 'busy') _cmsg(ch, t('set.testBusy'), 'err');
        else _cmsg(ch, _errText(ch, body), 'err');
    } catch (_) { _cmsg(ch, t('set.err.protocol'), 'err'); }
    finally { _busy = false; }
}

// Il perché in parole. Per Telegram «auth» è il token; per la posta sarebbero utente e password.
function _errText(ch, body) {
    const code = (body && body.code) || 'protocol';
    if (ch === 'telegram' && code === 'auth') return t('set.err.tgAuth');
    if (code === 'http') return t('set.err.http', { status: (body && body.status) || '?' });
    return t('set.err.' + code);
}

function _chanDirty(el) {
    const ch = el && el.dataset && el.dataset.chan;
    if (!ch || !_ch[ch]) return;
    _ch[ch].dirty = true; _cmsg(ch, ''); _chanChip(ch);
}

// ── Le regole: quando avvisare ───────────────────────────────────────────────
function _rmsg(text, cls) {
    const m = $('set-rules-msg');
    if (!m) return;
    m.textContent = text || '';
    m.className = 'um-msg' + (cls ? ' ' + cls : '');
}

function _rulesShape() {
    const daily = val('set-rule-mode') === 'daily';
    const dw = $('set-rule-daily-wrap'), qw = $('set-rule-quiet-wrap');
    if (dw) dw.style.display = daily ? '' : 'none';
    if (qw) qw.style.display = chk('set-rule-quiet') ? '' : 'none';
}

// ── Gli avvisi in attesa: «N in attesa» apre l'elenco (quando · gravita' · titolo · progetto · dettaglio) e «Svuota» li toglie ──
let _queueOpen = false;
let _queueN = 0;
const QUEUE_SHOWN = 20;

function _closeQueue() {
    _queueOpen = false;
    const box = $('set-queue');
    if (box) { box.hidden = true; box.textContent = ''; }
    const c = $('set-rules-state');
    if (c) c.setAttribute('aria-expanded', 'false');
}

function _rulesState(state) {
    const c = $('set-rules-state');
    if (!c) return;
    const n = state && Number.isInteger(state.queued) ? state.queued : 0;
    const last = state && state.lastSentAt ? _when(state.lastSentAt) : t('set.stateNever');
    _queueN = n;
    c.textContent = t('set.stateLine', { n, when: last });
    c.className = 'set-chip ' + (n > 0 ? 'warn' : 'off');
    c.disabled = n === 0;   // senza avvisi in attesa non c'e' nulla da aprire
    if (n === 0) _closeQueue();
    else {
        const i = document.createElement('i');
        i.className = 'fas fa-chevron-' + (_queueOpen ? 'up' : 'down');
        c.appendChild(document.createTextNode(' ')); c.appendChild(i);
        c.setAttribute('aria-expanded', _queueOpen ? 'true' : 'false');
    }
}

function _queueRow(e) {
    const row = document.createElement('div'); row.className = 'set-queue-row';
    const when = document.createElement('span'); when.className = 'set-queue-when'; when.textContent = _when(e.at);
    const what = document.createElement('span');
    const dot = document.createElement('span'); dot.className = 'set-queue-dot' + (e.severity === 'ok' ? ' ok' : e.severity === 'err' ? ' err' : '');
    what.appendChild(dot); what.appendChild(document.createTextNode(e.title || e.type));
    const sub = [e.project, e.detail].filter(Boolean).join(' · ');
    if (sub) { const s = document.createElement('span'); s.className = 'set-queue-sub'; s.textContent = sub; what.appendChild(s); }
    row.appendChild(when); row.appendChild(what);
    return row;
}

function _renderQueue(data) {
    const box = $('set-queue');
    if (!box) return;
    box.textContent = '';
    const head = document.createElement('div'); head.className = 'set-queue-head';
    const hint = document.createElement('span'); hint.textContent = t('set.queueHint'); head.appendChild(hint);
    const clr = document.createElement('button'); clr.type = 'button'; clr.className = 'um-btn'; clr.dataset.act = 'settings-queue-clear';
    const ic = document.createElement('i'); ic.className = 'fas fa-trash'; clr.appendChild(ic); clr.appendChild(document.createTextNode(' ' + t('set.queueClear')));
    head.appendChild(clr); box.appendChild(head);
    const events = Array.isArray(data && data.events) ? data.events : [];
    events.slice(0, QUEUE_SHOWN).forEach((e) => box.appendChild(_queueRow(e)));
    const more = Math.max(0, events.length - QUEUE_SHOWN) ;
    const dropped = Number.isInteger(data && data.dropped) ? data.dropped : 0;
    const tail = [more ? t('set.queueMore', { n: more }) : '', dropped ? t('set.queueDropped', { n: dropped }) : ''].filter(Boolean).join(' · ');
    if (tail) { const m = document.createElement('div'); m.className = 'set-queue-more'; m.textContent = tail; box.appendChild(m); }
    box.hidden = false;
}

async function _toggleQueue() {
    if (_queueOpen) { _closeQueue(); const i0 = $('set-rules-state') && $('set-rules-state').querySelector('i'); if (i0) i0.className = 'fas fa-chevron-down'; return; }
    try {
        const { status, body } = await _json('/api/settings/notifications/queue', { headers: { Accept: 'application/json' } });
        if (status !== 200 || !body || !body.ok) { _rmsg(t('set.queueErr'), 'err'); return; }
        _queueOpen = true;
        _renderQueue(body);
        const c = $('set-rules-state');
        if (c) { c.setAttribute('aria-expanded', 'true'); const i = c.querySelector('i'); if (i) i.className = 'fas fa-chevron-up'; }
    } catch (_) { _rmsg(t('set.queueErr'), 'err'); }
}

// showConfirm e' a RICHIAMO (non una promessa): la conferma chiama _doClearQueue.
function _clearQueue() { showConfirm(t('set.queueConfirm', { n: _queueN }), () => { _doClearQueue(); }); }

async function _doClearQueue() {
    try {
        const { status, body } = await _json('/api/settings/notifications/queue/clear', { method: 'POST', headers: { Accept: 'application/json' } });
        if (status === 409) { _rmsg(t('set.queueBusy'), 'err'); return; }
        if (status !== 200 || !body || !body.ok) { _rmsg(t('set.queueErr'), 'err'); return; }
        _closeQueue();
        _rulesState(body.state);
        _rmsg(t('set.queueCleared', { n: body.cleared }), 'ok');
    } catch (_) { _rmsg(t('set.queueErr'), 'err'); }
}

function _fillRules(rules, state) {
    $('set-rule-verify').checked = !!(rules.events && rules.events['verify.changes']);
    $('set-rule-auto-props').checked = !!(rules.events && rules.events['automation.proposals']);
    $('set-rule-auto-failed').checked = !!(rules.events && rules.events['automation.failed']);
    $('set-rule-deadlines').checked = !!(rules.events && rules.events['deadlines.due']);
    $('set-rule-mode').value = rules.mode || 'immediate';
    $('set-rule-dailyAt').value = rules.dailyAt || '08:00';
    $('set-rule-max').value = rules.maxPerDay || '';
    $('set-rule-quiet').checked = !!(rules.quiet && rules.quiet.enabled);
    $('set-rule-qfrom').value = (rules.quiet && rules.quiet.from) || '22:00';
    $('set-rule-qto').value = (rules.quiet && rules.quiet.to) || '07:00';
    _rulesShape();
    _rulesState(state);
}

async function saveRules() {
    if (_busy) return;
    _busy = true;
    _rmsg('');
    try {
        const payload = {
            events: { 'verify.changes': chk('set-rule-verify'), 'automation.proposals': chk('set-rule-auto-props'), 'automation.failed': chk('set-rule-auto-failed'), 'deadlines.due': chk('set-rule-deadlines') },
            mode: val('set-rule-mode'),
            dailyAt: val('set-rule-dailyAt'),
            maxPerDay: val('set-rule-max'),
            quiet: { enabled: chk('set-rule-quiet'), from: val('set-rule-qfrom'), to: val('set-rule-qto') },
        };
        const { status, body } = await _json('/api/settings/notifications/rules', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (status === 200 && body && body.ok) {
            _fillRules(body.rules, body.state);
            const kept = payload.maxPerDay !== '' && String(body.rules.maxPerDay) !== payload.maxPerDay.trim();
            _rmsg(kept ? t('set.maxKept', { n: body.rules.maxPerDay }) : t('set.rulesSaved'), kept ? 'err' : 'ok'); return;
        }
        _rmsg(t('set.saveErr'), 'err');
    } catch (_) { _rmsg(t('set.saveErr'), 'err'); }
    finally { _busy = false; }
}

async function loadMail() {
    _msg(''); _rmsg('');
    const { status, body } = await _json('/api/settings');
    if (status !== 200 || !body || !body.settings) { _msg(t('set.loadErr'), 'err'); return; }
    _fill(body.settings.notifications.mail);
    if (body.settings.notifications.rules) _fillRules(body.settings.notifications.rules, body.state);
    for (const ch of Object.keys(CHANNELS)) { _buildChannel(ch); if (body.settings.notifications[ch]) _fillChannel(ch, body.settings.notifications[ch]); }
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
        if (status === 200 && body && body.ok) {
            const saved = body.settings.notifications.mail;
            _fill(saved);
            const kept = String(saved.port) !== payload.port;
            _msg(kept ? t('set.portKept', { port: saved.port }) : t('set.saved'), kept ? 'err' : 'ok'); return;
        }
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
    if (e.what === 'notifications.send') return e.ok ? t('set.log.sendOk', { n: e.n || 0 }) + ((e.channels || []).length ? ' · ' + e.channels.map((c) => t('set.ch.' + c)).join(', ') : '') : t('set.log.sendFail', { code: t('set.err.' + (e.code || 'protocol'), { status: e.status || '?' }) }) + (e.channel ? ' · ' + t('set.ch.' + e.channel) : '');
    const m = /^notifications\.(telegram|webhook)\.(test|save)$/.exec(e.what || '');
    if (m && m[2] === 'test') return (e.ok ? t('set.log.chTestOk') : t('set.log.chTestFail', { code: t('set.err.' + (e.code || 'protocol'), { status: e.status || '?' }) })) + ' · ' + t('set.ch.' + m[1]);
    if (m && m[2] === 'save') {
        const bits = (e.fields || []).map((f) => t('set.field.' + f));
        for (const s of (e.secrets || [])) bits.push(t(/removed$/.test(s) ? 'set.log.secretRemoved' : 'set.log.secretReplaced'));
        return t('set.log.chSave') + ' · ' + t('set.ch.' + m[1]) + (bits.length ? ': ' + bits.join(', ') : '');
    }
    const am = /^access\.mfa\.(enabled|disabled|reset|recovery-used)$/.exec(e.what || '');
    if (am) return t('set.log.mfa.' + am[1]) + (am[1] === 'reset' && (e.fields || [])[0] ? ': ' + String(e.fields[0]).replace(/^user:/, '') : '');
    const as = /^access\.sso\.(save|test|created|role|login)$/.exec(e.what || '');
    if (as) {
        const via = e.channel ? ' · ' + ssoName(e.channel) : '';
        if (as[1] === 'test') return (e.ok ? t('set.log.sso.testOk') : t('set.log.sso.testFail', { code: t('set.sso.testErr.' + (e.code || 'network')) })) + via;
        if (as[1] === 'save') { const bits = (e.fields || []).map((f) => t('set.field.sso.' + String(f).split(':').pop())); for (const x of (e.secrets || [])) bits.push(t(/removed$/.test(x) ? 'set.log.secretRemoved' : 'set.log.secretReplaced')); return t('set.log.sso.save') + via + (bits.length ? ': ' + bits.join(', ') : ''); }
        if (as[1] === 'role') return t('set.log.sso.role') + via + ((e.fields || [])[0] ? ': ' + t('set.sso.role.' + e.fields[0]) : '');
        if (as[1] === 'login') return t('set.log.sso.denied') + via;
        return t('set.log.sso.created') + via;
    }
    const cd = /^catalog\.data\.(update|restore)$/.exec(e.what || '');
    if (cd) return t('set.log.catalog.data.' + cd[1], { name: String(e.channel || '').toUpperCase() }) + (cd[1] === 'update' && (e.fields || [])[0] ? ' ' + t('set.log.catalog.from.' + e.fields[0]) : '') + (e.n != null ? ' · ' + e.n : '');
    const cs = /^catalog\.source\.(save|reset)$/.exec(e.what || '');
    if (cs) return t('set.log.catalog.' + cs[1]) + (cs[1] === 'save' && (e.fields || []).length ? ': ' + e.fields.map((f) => t('set.field.catalog.' + f)).join(', ') : '');
    const bk = /^backup\.(download|restore)$/.exec(e.what || '');
    if (bk) return t('bk.log.' + bk[1]) + ((e.fields || []).length ? ': ' + e.fields.map((f) => t('bk.part.' + f)).join(', ') : '');
    if (e.what === 'access.permissions.save') return t('set.log.perm.save') + ((e.fields || []).length ? ': ' + e.fields.map((f) => { const m = /^(.+):(technician|viewer):(on|off)$/.exec(f); return m ? t('set.perm.cap.' + m[1]) + ' · ' + t(m[2] === 'viewer' ? 'set.sso.role.viewer' : 'set.sso.role.technician') + ' ' + t(m[3] === 'on' ? 'set.perm.on' : 'set.perm.off') : (f === 'reset' ? t('set.perm.reset') : f); }).join(', ') : '');
    if (e.what === 'notifications.queue.clear') return t('set.log.queueClear') + (e.n != null ? ': ' + e.n : '');
    if (e.what === 'notifications.rules.save') return t('set.log.rulesSave') + ((e.fields || []).length ? ': ' + e.fields.map((f) => t('set.field.' + f)).join(', ') : '');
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
    if (name === 'deadlines') loadDeadlines();
    if (name === 'catalog') loadCatalog();   // stato e sorgente del catalogo: si rileggono a ogni apertura
    if (name === 'tags') renderTagsPane();
    if (name === 'backup') loadBackup();   // cosa c'e' adesso: si rilegge a ogni apertura
    if (name === 'phone') loadPhone();
    if (name === 'log') loadLog();
}

export function openSettings(tab) {
    const ov = $(OVERLAY);
    if (!ov) return;
    ov.classList.add('open');
    accEnhance($('set-mail'), 'mail');
    settingsSwitchTab(tab || 'notif');
    loadMail();
    if (tab !== 'deadlines') loadDeadlines();   // il numero sulla linguetta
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
    // Il rimando al catalogo: dalla finestra NetBox e dal selettore dei modelli (che non hanno piu' i comandi). Chiude la finestra NetBox, se c'e'.
    'tags-manage': () => openSettings('tags'),   // dal tag di un apparato alla pagina che li gestisce
    'catalog-manage': () => { const d = document.getElementById('dcim-overlay'); if (d && d.classList.contains('open')) { const x = d.querySelector('[data-act="dcim-close"]'); if (x) x.click(); } openSettings('catalog'); },
    'settings-close': () => closeSettings(),
    'settings-backdrop': (el, ev) => { if (ev.target === el) closeSettings(); },
    'settings-tab': (el) => settingsSwitchTab(el.dataset.tab),
    'settings-mail-save': () => { saveMail(); },
    'settings-mail-test': () => { testMail(); },
    'settings-rules-save': () => { saveRules(); },
    'settings-queue-toggle': () => { _toggleQueue(); },
    'settings-queue-clear': () => { _clearQueue(); },
    'settings-chan-save': (el) => { saveChannel(el.dataset.chan); },
    'settings-chan-test': (el) => { testChannel(el.dataset.chan); },
    'settings-chan-replace': (el) => { const ch = el.dataset.chan; _ch[ch].pw = 'replace'; _chanSecretRow(ch); const i = $(_cid(ch, 'secret')); if (i) i.focus(); _chanDirty(el); },
    'settings-chan-clear': (el) => { const ch = el.dataset.chan; _ch[ch].pw = 'clear'; _chanSecretRow(ch); _chanDirty(el); },
    'settings-pw-replace': () => { _pw = 'replace'; _renderPw(); const i = $('set-mail-password'); if (i) i.focus(); _markDirty(); },
    'settings-pw-clear': () => { _pw = 'clear'; _renderPw(); _markDirty(); },
});
function _rulesMarkDirty() {
    _rmsg('');
    _rulesShape();
}

registerInputActions({ 'settings-mail-dirty': () => _markDirty(), 'settings-rules-dirty': () => _rulesMarkDirty(), 'settings-chan-dirty': (el) => _chanDirty(el) });
registerChangeActions({ 'settings-mail-dirty': () => _markDirty(), 'settings-rules-dirty': () => _rulesMarkDirty(), 'settings-chan-dirty': (el) => _chanDirty(el) });

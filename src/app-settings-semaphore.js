// ============================================================
// IMPOSTAZIONI › BACKUP › «Ansible (Semaphore)» — l'accesso a Semaphore, per «Esegui backup ora» e per leggere come sono andati i lavori  [modulo ESM]
// ============================================================
// Una scheda, una volta per installazione. Solo amministratore (le rotte sono /api/settings/device-backup/semaphore…).
//   · Indirizzo e token: il TOKEN resta sul server e non torna mai alla pagina («già impostato · Sostituisci · Togli»);
//   · Prova: usa i campi scritti SENZA salvarli, e riempie le due scelte (progetto, modello);
//   · Salva: l'indirizzo, il progetto e il modello; se l'indirizzo cambia il token salvato non lo segue (si riscrive).
// Il modello che salva la configurazione lo scrive e lo possiede l'utente in Semaphore, con le sue credenziali: InfraNet lo lancia solo sull'apparato
// scelto e legge l'esito. Server: server/device-backup-semaphore.js · server/routes/settings.js. L'elemento della scheda e' UNO, riusato a ogni ridisegno.
// ============================================================
import { t } from './_bridge.js';
import { registerClickActions, registerChangeActions } from './app-delegation.js';
import { refreshObservations } from './app-device-backup.js';

const $ = (id) => document.getElementById(id);
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let _card = null;
let _s = null;                   // lo stato salvato: { url, projectId, templateId, tokenSet } (null = non ancora letto)
let _projects = [], _templates = [];
let _replacing = false;          // «Sostituisci»: il campo del token e' aperto
let _busy = '';                  // 'save' | 'test'
let _msg = ['', ''];
let _typed = { url: null, project: null, template: null, restore: null, token: '' };   // quel che c'e' nei campi finche' la pagina e' ridisegnata; il token si svuota appena salvato

function _btn(cls, icon, label, act, disabled) {
    const b = _el('button', cls); b.type = 'button'; b.dataset.act = act; if (disabled) b.disabled = true;
    b.appendChild(_el('i', 'fas ' + icon)); b.appendChild(document.createTextNode(' ')); b.appendChild(_el('span', '', label));
    return b;
}
function _errText(code, status) {
    const k = code ? 'bkdsem.err.' + code : '';
    const txt = k ? t(k) : '';
    return (txt && txt !== k) ? txt : t('bkdsem.err.generic', { status: status || '?' });
}
function _field(labelText, forId) {
    const row = _el('div', 'um-row'); row.style.cssText = 'flex-direction:column;align-items:stretch;gap:4px;flex:1;min-width:200px';
    const lab = _el('label', '', labelText); if (forId) lab.htmlFor = forId;
    row.appendChild(lab);
    return row;
}
function _select(id, items, current, change, noneLabel) {
    const sel = document.createElement('select'); sel.id = id; sel.dataset.change = change;
    const none = document.createElement('option'); none.value = ''; none.textContent = noneLabel || t('bkdsem.pick'); sel.appendChild(none);
    for (const it of items) { const o = document.createElement('option'); o.value = String(it.id); o.textContent = it.name || ('#' + it.id); if (it.id === current) o.selected = true; sel.appendChild(o); }
    return sel;
}

function _read() {
    const u = $('bkdsem-url'), p = $('bkdsem-project'), m = $('bkdsem-template'), k = $('bkdsem-token'), q = $('bkdsem-restore');
    if (q) _typed.restore = q.value;
    if (k) _typed.token = k.value;
    if (u) _typed.url = u.value;
    if (p) _typed.project = p.value;
    if (m) _typed.template = m.value;
}
const _num = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : 0; };

function _draw() {
    if (!_card) return;
    const keepFocus = document.activeElement && document.activeElement.id;
    const url = _typed.url !== null ? _typed.url : (_s ? _s.url : '');
    const projectId = _typed.project !== null ? _num(_typed.project) : (_s ? _s.projectId : 0);
    const templateId = _typed.template !== null ? _num(_typed.template) : (_s ? _s.templateId : 0);
    const restoreId = _typed.restore !== null ? _num(_typed.restore) : (_s ? _s.restoreTemplateId || 0 : 0);
    const complete = !!(_s && _s.url && _s.tokenSet && _s.projectId && _s.templateId);

    const head = _el('div', 'set-card-head');
    const title = _el('span', 'set-card-title');
    title.appendChild(_el('i', 'fas fa-gears')); title.appendChild(document.createTextNode(' ')); title.appendChild(_el('span', '', t('bkdsem.title')));
    head.appendChild(title);
    if (_s) head.appendChild(_el('span', 'set-chip' + (complete ? ' ok' : ''), complete ? t('bkdsem.chipOn') : t('bkdsem.chipOff')));

    const fUrl = _field(t('bkdsem.url'), 'bkdsem-url');
    const inp = document.createElement('input'); inp.type = 'text'; inp.id = 'bkdsem-url'; inp.value = url; inp.placeholder = 'http://192.168.1.20:3000'; inp.autocomplete = 'off'; inp.spellcheck = false; inp.maxLength = 300;
    fUrl.appendChild(inp);

    const fTok = _field(t('bkdsem.token'));
    if (_s && _s.tokenSet && !_replacing) {
        const line = _el('div', 'um-row'); line.style.cssText = 'gap:8px;align-items:center';
        line.appendChild(_el('span', 'set-chip ok', t('bkdsem.tokenSet')));
        line.appendChild(_btn('um-btn', 'fa-pen', t('bkdsem.replace'), 'devbk-sem-replace', !!_busy));
        line.appendChild(_btn('um-btn', 'fa-trash', t('bkdsem.clear'), 'devbk-sem-clear', !!_busy));
        fTok.appendChild(line);
    } else {
        const tok = document.createElement('input'); tok.type = 'password'; tok.id = 'bkdsem-token'; tok.autocomplete = 'new-password'; tok.spellcheck = false; tok.maxLength = 500; tok.value = _typed.token;
        fTok.appendChild(tok);
    }

    const pair = _el('div', 'um-row'); pair.style.cssText = 'gap:12px;flex-wrap:wrap;align-items:flex-start';
    const fProj = _field(t('bkdsem.project'), 'bkdsem-project'); fProj.appendChild(_select('bkdsem-project', _projects.length || !projectId ? _projects : [{ id: projectId, name: '#' + projectId }], projectId, 'devbk-sem-project'));
    const fTpl = _field(t('bkdsem.template'), 'bkdsem-template'); fTpl.appendChild(_select('bkdsem-template', _templates.length || !templateId ? _templates : [{ id: templateId, name: '#' + templateId }], templateId, 'devbk-sem-template'));
    pair.append(fProj, fTpl);
    const fRes = _field(t('bkdsem.restoreTemplate'), 'bkdsem-restore'); fRes.style.flex = 'none';
    fRes.appendChild(_select('bkdsem-restore', _templates.length || !restoreId ? _templates : [{ id: restoreId, name: '#' + restoreId }], restoreId, 'devbk-sem-restore', t('bkdsem.restoreNone')));
    fRes.appendChild(_el('small', 'set-hint', t('bkdsem.restoreHint')));

    const buttons = _el('div', 'um-row'); buttons.style.cssText = 'gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px';
    buttons.append(
        _btn('um-btn', _busy === 'test' ? 'fa-spinner fa-spin' : 'fa-plug', t('bkdset.test'), 'devbk-sem-test', !!_busy),
        _btn('um-btn primary', _busy === 'save' ? 'fa-spinner fa-spin' : 'fa-floppy-disk', t('bkdset.save'), 'devbk-sem-save', !!_busy),
    );
    const msg = _el('div', 'um-msg' + (_msg[1] ? ' ' + _msg[1] : ''), _msg[0]); msg.setAttribute('role', 'status');
    _card.replaceChildren(head, _el('p', 'set-intro', t('bkdsem.intro')), fUrl, fTok, pair, fRes, buttons, msg, _el('small', 'set-hint', t('bkdsem.hint')));
    if (keepFocus) { const f = $(keepFocus); if (f && f.focus) f.focus(); }
}

async function _json(method, url, body) {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const b = await r.json().catch(() => null);
    return { status: r.status, ok: r.ok && !!b && b.ok !== false, body: b };
}

/** La scheda (un solo elemento, riusato): la mette la pagina Backup in fondo. */
export function semaphoreCard() {
    if (!_card) { _card = _el('div', 'set-card'); _card.id = 'bkdsem-card'; _draw(); }
    if (_s === null) _load();
    return _card;
}

async function _load() {
    try {
        const r = await _json('GET', '/api/settings');
        const m = r.ok && r.body.settings && r.body.settings.deviceBackup && r.body.settings.deviceBackup.semaphore;
        if (m) { _s = m; if (m.url && m.tokenSet) await _test(true); }
    } catch (_) { /* la scheda resta com'e' */ }
    _draw();
}

/** La «Prova»: con `silent` (all'apertura) non scrive messaggi se va bene, e riempie solo le due scelte. */
async function _test(silent) {
    _read();
    const body = {};
    if (_typed.url !== null && _typed.url !== (_s ? _s.url : '')) body.url = _typed.url.trim();
    if (_typed.token) body.token = _typed.token;
    const pid = _typed.project !== null ? _num(_typed.project) : (_s ? _s.projectId : 0);
    if (pid) body.projectId = pid;
    if (!silent) { _busy = 'test'; _msg = ['', '']; _draw(); }
    try {
        const r = await _json('POST', '/api/settings/device-backup/semaphore/test', body);
        const b = r.body || {};
        if (!r.ok || b.ok === false) { if (!silent || (b.code && b.code !== 'incomplete')) _msg = [_errText(b.code, r.status), 'err']; }
        else {
            _projects = b.projects || []; _templates = b.templates || [];
            if (!silent) {
                const ver = b.version || '';
                _msg = [pid ? t(ver ? 'bkdsem.found' : 'bkdsem.foundNoVer', { version: ver, n: _templates.length }) : t('bkdsem.foundProjects', { n: _projects.length }), 'ok'];
            }
        }
    } catch (_) { if (!silent) _msg = [_errText('', 0), 'err']; }
    _busy = ''; _draw();
}

async function _save() {
    _read();
    const body = { url: ($('bkdsem-url') || {}).value !== undefined ? $('bkdsem-url').value.trim() : undefined, projectId: _num(_typed.project !== null ? _typed.project : (_s ? _s.projectId : 0)), templateId: _num(_typed.template !== null ? _typed.template : (_s ? _s.templateId : 0)), restoreTemplateId: _num(_typed.restore !== null ? _typed.restore : (_s ? _s.restoreTemplateId || 0 : 0)) };
    if (_typed.token) body.token = _typed.token;
    _busy = 'save'; _msg = ['', '']; _draw();
    try {
        const r = await _json('PUT', '/api/settings/device-backup/semaphore', body);
        if (!r.ok) _msg = [_errText(r.body && r.body.error, r.status), 'err'];
        else { _s = r.body.settings; _replacing = false; _typed = { url: null, project: null, template: null, restore: null, token: '' }; _msg = [t('bkdsem.saved'), 'ok']; refreshObservations(true); }
    } catch (_) { _msg = [_errText('', 0), 'err']; }
    _busy = ''; _draw();
}

async function _clearToken() {
    _busy = 'save'; _msg = ['', '']; _draw();
    try {
        const r = await _json('PUT', '/api/settings/device-backup/semaphore', { token: '' });
        if (!r.ok) _msg = [_errText(r.body && r.body.error, r.status), 'err'];
        else { _s = r.body.settings; _msg = [t('bkdsem.cleared'), 'ok']; }
    } catch (_) { _msg = [_errText('', 0), 'err']; }
    _busy = ''; _draw();
}

registerClickActions({
    'devbk-sem-test': () => { _test(false); },
    'devbk-sem-save': () => { _save(); },
    'devbk-sem-replace': () => { _read(); _replacing = true; _draw(); const f = $('bkdsem-token'); if (f) f.focus(); },
    'devbk-sem-clear': () => { _read(); _clearToken(); },
});
registerChangeActions({
    // un altro progetto: i modelli sono quelli di quel progetto, e il modello scelto non vale piu'
    'devbk-sem-project': () => { _read(); _typed.template = ''; _typed.restore = ''; _test(true); },
    'devbk-sem-restore': () => { _read(); },
    'devbk-sem-template': () => { _read(); },
});

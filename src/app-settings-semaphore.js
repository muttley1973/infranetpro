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
import { osChoices } from '../lib/os-icon.js';

const $ = (id) => document.getElementById(id);
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let _card = null;
let _s = null;                   // lo stato salvato: { url, projectId, templateId, tokenSet } (null = non ancora letto)
let _projects = [], _templates = [];
let _restoreOn = false;          // il ripristino e' acceso? (spento di serie; si cambia subito, non con «Salva»)
let _replacing = false;          // «Sostituisci»: il campo del token e' aperto
let _busy = '';                  // 'save' | 'test'
let _msg = ['', ''];
let _inUse = null;               // i sistemi operativi in uso (col metodo Ansible): { unset, byOs } — per proporre le righe che mancano
let _rows = null;                // le righe della tabella «sistema operativo → modelli» mentre si scrivono: [{ os, templateId, restoreTemplateId }]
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
function _blockHint(text) { const e = _el('small', 'set-hint', text); e.style.display = 'block'; e.style.marginTop = '6px'; return e; }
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

function _readRows() {
    const box = $('bkdsem-rows');
    if (!box) return;
    _rows = [...box.querySelectorAll('.bkdsem-row')].map((r) => ({ os: r.querySelector('[data-f="os"]').value, templateId: _num(r.querySelector('[data-f="b"]').value), restoreTemplateId: _num(r.querySelector('[data-f="r"]').value) }));
}
function _read() {
    _readRows();
    const u = $('bkdsem-url'), p = $('bkdsem-project'), m = $('bkdsem-template'), k = $('bkdsem-token'), q = $('bkdsem-restore');
    if (q) _typed.restore = q.value;
    if (k) _typed.token = k.value;
    if (u) _typed.url = u.value;
    if (p) _typed.project = p.value;
    if (m) _typed.template = m.value;
}
const _num = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : 0; };
const _osOptions = () => osChoices('switch', '').filter((c) => c[0] && c[2] === 'net');   // i sistemi operativi di rete della lista dell'apparato
const _devs = (n) => (n === 1 ? t('bkdsem.device1') : t('bkdsem.devices', { n }));   // «un apparato» · «3 apparati»
const _osName = (code) => { const c = osChoices('switch', '').find((x) => x[0] === code); return c && c[1] ? c[1] : code; };
const _rowsFromSaved = () => Object.keys((_s && _s.byOs) || {}).map((os) => ({ os, templateId: _s.byOs[os].templateId || 0, restoreTemplateId: _s.byOs[os].restoreTemplateId || 0 }));

function _draw() {
    if (!_card) return;
    const keepFocus = document.activeElement && document.activeElement.id;
    const url = _typed.url !== null ? _typed.url : (_s ? _s.url : '');
    const projectId = _typed.project !== null ? _num(_typed.project) : (_s ? _s.projectId : 0);
    const templateId = _typed.template !== null ? _num(_typed.template) : (_s ? _s.templateId : 0);
    const restoreId = _typed.restore !== null ? _num(_typed.restore) : (_s ? _s.restoreTemplateId || 0 : 0);
    const complete = !!(_s && _s.url && _s.tokenSet && _s.projectId && (_s.templateId || Object.keys(_s.byOs || {}).some((k) => _s.byOs[k].templateId)));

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
    pair.append(fProj);

    // la tabella: un sistema operativo, il suo modello di backup e (facoltativo) quello di ripristino
    if (_rows === null) _rows = _rowsFromSaved();
    const fTab = _el('div', 'um-row'); fTab.style.cssText = 'flex-direction:column;align-items:stretch;gap:6px;margin-top:10px';
    fTab.appendChild(_el('label', '', t('bkdsem.table')));
    fTab.appendChild(_el('small', 'set-hint', t('bkdsem.tableHint')));
    const grid = _el('div'); grid.id = 'bkdsem-rows'; grid.style.cssText = 'display:grid;grid-template-columns:1.2fr 1fr 1fr auto;gap:6px 8px;align-items:center';
    for (const h of ['os', 'tb', 'tr', '']) { const c = _el('small', 'set-hint', h ? t('bkdsem.col.' + h) : ''); grid.appendChild(c); }
    // la riga fissa: gli apparati che NON hanno il sistema operativo indicato (vale anche per chi ha una sola marca e non vuole compilare altro)
    {
        const wrap0 = _el('div', 'bkdsem-fixed'); wrap0.style.display = 'contents';
        const lab0 = _el('span', '', t('bkdsem.rowNoOs') + (_inUse && _inUse.unset ? ' · ' + _devs(_inUse.unset) : '')); lab0.style.fontWeight = '600';
        const sb0 = _select('bkdsem-template', _templates.length || !templateId ? _templates : [{ id: templateId, name: '#' + templateId }], templateId, 'devbk-sem-template', t('bkdsem.rowNone'));
        const sr0 = _select('bkdsem-restore', _templates.length || !restoreId ? _templates : [{ id: restoreId, name: '#' + restoreId }], restoreId, 'devbk-sem-restore', t('bkdsem.rowNone'));
        wrap0.append(lab0, sb0, sr0, _el('span')); grid.appendChild(wrap0);
    }
    _rows.forEach((row, i) => {
        const wrap = _el('div', 'bkdsem-row'); wrap.style.display = 'contents';
        const so = document.createElement('select'); so.dataset.f = 'os'; so.dataset.change = 'devbk-sem-row';
        const o0 = document.createElement('option'); o0.value = ''; o0.textContent = t('bkdsem.osPick'); so.appendChild(o0);
        for (const [code, name] of _osOptions()) { const o = document.createElement('option'); o.value = code; o.textContent = name; if (code === row.os) o.selected = true; so.appendChild(o); }
        if (row.os && !_osOptions().some((c) => c[0] === row.os)) { const o = document.createElement('option'); o.value = row.os; o.textContent = row.os; o.selected = true; so.appendChild(o); }
        const tpls = (cur) => (_templates.length || !cur ? _templates : [{ id: cur, name: '#' + cur }]);
        const sb = _select('bkdsem-rb-' + i, tpls(row.templateId), row.templateId, 'devbk-sem-row', t('bkdsem.rowNone')); sb.dataset.f = 'b';
        const sr = _select('bkdsem-rr-' + i, tpls(row.restoreTemplateId), row.restoreTemplateId, 'devbk-sem-row', t('bkdsem.rowNone')); sr.dataset.f = 'r';
        const del = _btn('um-btn', 'fa-trash', '', 'devbk-sem-delrow', !!_busy); del.dataset.row = String(i); del.setAttribute('aria-label', t('bkdsem.rowDel'));
        wrap.append(so, sb, sr, del); grid.appendChild(wrap);
    });
    fTab.appendChild(grid);
    // i sistemi operativi che si usano davvero e non hanno ancora la riga
    const have = new Set((_rows || []).map((r) => r.os));
    const missing = Object.keys((_inUse && _inUse.byOs) || {}).filter((os) => !have.has(os));
    if (missing.length) {
        const box = _el('div'); box.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center';
        box.appendChild(_el('small', 'set-hint', t('bkdsem.inUse')));
        for (const os of missing) {
            const b = _btn('um-btn', 'fa-plus', _osName(os) + ' · ' + _devs(_inUse.byOs[os]), 'devbk-sem-use', !!_busy); b.dataset.os = os; box.appendChild(b);
        }
        fTab.appendChild(box);
    }
    const add = _btn('um-btn', 'fa-plus', t('bkdsem.rowAdd'), 'devbk-sem-addrow', !!_busy); add.style.alignSelf = 'flex-start';
    fTab.appendChild(add);

    const fRes = _el('div'); fRes.style.cssText = 'display:flex;flex-direction:column;align-items:flex-start;gap:4px;margin-top:12px';
    const lblRes = _el('label'); lblRes.style.cssText = 'display:flex;align-items:center;justify-content:flex-start;gap:8px;font-weight:600;cursor:pointer';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.id = 'bkdsem-restore-on'; cb.checked = !!_restoreOn; cb.dataset.change = 'devbk-restore-toggle'; cb.disabled = !!_busy;
    lblRes.append(cb, document.createTextNode(t('bkdsem.restoreOn')));
    const hintRes = _el('small', 'set-hint', t(_restoreOn ? 'bkdsem.restoreOnYes' : 'bkdsem.restoreOnNo')); hintRes.style.display = 'block';
    fRes.append(lblRes, hintRes);

    const buttons = _el('div', 'um-row'); buttons.style.cssText = 'gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px';
    buttons.append(
        _btn('um-btn', _busy === 'test' ? 'fa-spinner fa-spin' : 'fa-plug', t('bkdset.test'), 'devbk-sem-test', !!_busy),
        _btn('um-btn primary', _busy === 'save' ? 'fa-spinner fa-spin' : 'fa-floppy-disk', t('bkdset.save'), 'devbk-sem-save', !!_busy),
    );
    const msg = _el('div', 'um-msg' + (_msg[1] ? ' ' + _msg[1] : ''), _msg[0]); msg.setAttribute('role', 'status');
    _card.replaceChildren(head, _el('p', 'set-intro', t('bkdsem.intro')), fUrl, fTok, pair, fTab, fRes, buttons, msg, _blockHint(t('bkdsem.restoreHint')), _blockHint(t('bkdsem.hint')));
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

async function _loadInUse() {
    try { const r = await _json('GET', '/api/settings/device-backup/os-in-use'); if (r.ok) _inUse = { unset: r.body.unset || 0, byOs: r.body.byOs || {} }; } catch (_) { /* senza suggerimenti */ }
}

async function _load() {
    await _loadInUse();
    try {
        const r = await _json('GET', '/api/settings');
        const m = r.ok && r.body.settings && r.body.settings.deviceBackup && r.body.settings.deviceBackup.semaphore;
        _restoreOn = !!(r.ok && r.body.settings && r.body.settings.deviceBackup && r.body.settings.deviceBackup.restore && r.body.settings.deviceBackup.restore.enabled);
        if (m) { _s = m; _rows = null; if (m.url && m.tokenSet) await _test(true); }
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
    const seen = new Set(); body.byOs = {};
    for (const r of (_rows || [])) {
        if (!r.os || (!r.templateId && !r.restoreTemplateId)) continue;
        if (seen.has(r.os)) { _msg = [t('bkdsem.err.dupOs'), 'err']; return _draw(); }
        seen.add(r.os); body.byOs[r.os] = { templateId: r.templateId, restoreTemplateId: r.restoreTemplateId };
    }
    if (_typed.token) body.token = _typed.token;
    _busy = 'save'; _msg = ['', '']; _draw();
    try {
        const r = await _json('PUT', '/api/settings/device-backup/semaphore', body);
        if (!r.ok) _msg = [_errText(r.body && r.body.error, r.status), 'err'];
        else { _s = r.body.settings; _replacing = false; _rows = null; _typed = { url: null, project: null, template: null, restore: null, token: '' }; _msg = [t('bkdsem.saved'), 'ok']; refreshObservations(true); _loadInUse().then(_draw); }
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
    'devbk-sem-use': (el) => { _read(); _rows = (_rows || []).concat([{ os: el.dataset.os, templateId: 0, restoreTemplateId: 0 }]); _draw(); },
    'devbk-sem-addrow': () => { _read(); _rows = (_rows || []).concat([{ os: '', templateId: 0, restoreTemplateId: 0 }]); _draw(); },
    'devbk-sem-delrow': (el) => { _read(); _rows = (_rows || []).filter((_, i) => String(i) !== el.dataset.row); _draw(); },
});
async function _toggleRestore(on) {
    _busy = 'save'; _msg = ['', '']; _draw();
    try {
        const r = await _json('PUT', '/api/settings/device-backup/restore', { enabled: !!on });
        if (!r.ok) _msg = [_errText(r.body && r.body.error, r.status), 'err'];
        else { _restoreOn = !!(r.body.settings && r.body.settings.restore && r.body.settings.restore.enabled); _msg = [t(_restoreOn ? 'bkdsem.restoreOnDone' : 'bkdsem.restoreOffDone'), 'ok']; }
    } catch (_) { _msg = [_errText('', 0), 'err']; }
    _busy = ''; _draw();
}
registerChangeActions({
    'devbk-restore-toggle': (el) => { _toggleRestore(!!el.checked); },
    // un altro progetto: i modelli sono quelli di quel progetto, e il modello scelto non vale piu'
    'devbk-sem-project': () => { _read(); _typed.template = ''; _typed.restore = ''; _rows = (_rows || []).map((r) => ({ os: r.os, templateId: 0, restoreTemplateId: 0 })); _test(true); },
    'devbk-sem-row': () => { _read(); },
    'devbk-sem-restore': () => { _read(); },
    'devbk-sem-template': () => { _read(); },
});

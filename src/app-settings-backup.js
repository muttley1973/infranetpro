// ============================================================
// IMPOSTAZIONI › BACKUP — scaricare una copia di cio' che l'installazione conserva, e ripristinarla (solo amministratore).
//
// Quattro schede-carta (la terza, «Backup degli apparati», e' in app-settings-device-backup.js; la quarta, «Ansible (Semaphore)», in app-settings-semaphore.js):
//  · SCARICA: tre scelte pronte (Completo · Solo LAN = i progetti · Solo WAN = l'organizzazione), le caselle per parte, i progetti da
//    prendere, la password del file oppure «senza credenziali».
//  · RIPRISTINA: si sceglie il file, lo si LEGGE (anteprima: cosa c'e', cosa sostituirebbe, nulla viene scritto), si spuntano le parti e i progetti,
//    si conferma. Prima di scrivere il server mette da parte lo stato di adesso.
// Le password non restano nella pagina: si leggono al clic e si svuotano. Server: server/routes/backup.js · server/backup.js · server/backup-format.js.
// ============================================================
import { t } from './_bridge.js';
import { registerClickActions, registerChangeActions } from './app-delegation.js';
import { showConfirm } from './app-core.js';
import { deviceBackupCard } from './app-settings-device-backup.js';
import { semaphoreCard } from './app-settings-semaphore.js';

const API = '/api/backup';
const PARTS = ['projects', 'organization', 'settings', 'access', 'library'];
const CRED = ['settings', 'access'];                      // senza credenziali non possono entrare
const PRESETS = { full: PARTS, lan: ['projects'], wan: ['organization'] };
const $ = (id) => document.getElementById(id);
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let _info = null;            // GET /api/backup: cosa c'e' adesso
let _sel = new Set(PARTS);   // le parti spuntate per lo scarico
let _ids = null;             // i progetti spuntati per lo scarico (null = tutti)
let _noCreds = false;
let _pw = '', _pw2 = '';     // finche' la pagina e' ridisegnata; mai oltre il clic
let _busy = '';              // 'download' | 'read' | 'restore'
let _file = null;            // il file scelto per il ripristino
let _fileEl = null;          // il campo «scegli file»: uno solo, riusato a ogni ridisegno (un campo file non si puo' riempire da codice)
let _rpw = '';               // la password del file da ripristinare
let _prev = null;            // l'anteprima: la risposta di /preview
let _rsel = new Set();       // le parti spuntate per il ripristino
let _rids = null;            // i progetti spuntati per il ripristino (Set di id)
let _msgs = { dl: ['', ''], rs: ['', ''] };   // [testo, classe]

function _size(n) { return n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(0) + ' kB' : (n / 1048576).toFixed(1) + ' MB'; }
function _date(iso) { try { return new Date(iso).toLocaleString(); } catch (_) { return String(iso || ''); } }
function _btn(cls, icon, label, act, disabled) {
    const b = _el('button', cls); b.type = 'button'; b.dataset.act = act; if (disabled) b.disabled = true;
    b.appendChild(_el('i', 'fas ' + icon)); b.appendChild(document.createTextNode(' ')); b.appendChild(_el('span', '', label));
    return b;
}
function _err(body, status, file) {
    const code = file && body && body.code === 'need-password' ? 'need-password-file' : body && body.code;
    const k = code ? 'bk.err.' + code : '';
    const txt = k ? t(k) : '';
    return (txt && txt !== k) ? txt : ((body && body.error) || t('bk.err.generic', { status: status || '?' }));
}

// ── Lo stato ─────────────────────────────────────────────────────────────────
export async function loadBackup() {
    const host = $('set-backup-body');
    if (!host) return;
    if (!_info) host.replaceChildren(_el('i', 'fas fa-spinner fa-spin'));
    try {
        const r = await fetch(API);
        const b = await r.json();
        if (!r.ok || !b.ok) throw new Error('x');
        _info = b;
    } catch (_) { _info = null; host.replaceChildren(_el('p', 'um-msg err', t('bk.err.load'))); return; }
    if (_ids === null) _ids = new Set(_info.projects.map((p) => p.id));
    _render();
}

function _readInputs() {
    const a = $('bk-pw'), b = $('bk-pw2'), c = $('bk-rpw');
    if (a) _pw = a.value; if (b) _pw2 = b.value; if (c) _rpw = c.value;
}

function _partRow(part, checked, onAct, detail, disabled) {
    const row = _el('label', 'bk-part' + (disabled ? ' off' : ''));
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !!checked; cb.disabled = !!disabled;
    cb.dataset.change = onAct; cb.dataset.part = part;
    row.appendChild(cb);
    const txt = _el('span', 'bk-part-text');
    const name = _el('span', 'bk-part-name', t('bk.part.' + part));
    if (CRED.includes(part) || part === 'projects') name.appendChild(_el('span', 'bk-cred', t('bk.cred')));
    txt.appendChild(name);
    txt.appendChild(_el('span', 'bk-part-desc', t('bk.partDesc.' + part)));
    row.appendChild(txt);
    row.appendChild(_el('span', 'bk-part-n', detail));
    return row;
}

function _projectsBlock(list, chosen, act, all) {
    const d = document.createElement('details'); d.className = 'bk-projects';
    const s = document.createElement('summary');
    s.textContent = t('bk.projectsPick', { n: chosen.size, total: list.length });
    d.appendChild(s);
    for (const p of list) {
        const row = _el('label', 'bk-proj');
        const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = chosen.has(p.id); cb.dataset.change = act; cb.dataset.pid = String(p.id);
        row.appendChild(cb);
        row.appendChild(_el('span', 'bk-proj-name', p.name));
        if (all && all(p)) row.appendChild(_el('span', 'bk-proj-tag', all(p)));
        d.appendChild(row);
    }
    return d;
}

// ── Scarica ──────────────────────────────────────────────────────────────────
function _downloadCard() {
    const card = _el('div', 'set-card');
    const head = _el('div', 'set-card-head');
    const title = _el('span', 'set-card-title');
    title.appendChild(_el('i', 'fas fa-cloud-arrow-down')); title.appendChild(document.createTextNode(' ')); title.appendChild(_el('span', '', t('bk.dlTitle')));
    head.appendChild(title); card.appendChild(head);
    card.appendChild(_el('p', 'set-intro', t('bk.dlIntro')));

    const presets = _el('div', 'bk-presets');
    for (const k of ['full', 'lan', 'wan']) {
        const on = PRESETS[k].length === _sel.size && PRESETS[k].every((p) => _sel.has(p));
        const b = _el('button', 'bk-preset' + (on ? ' on' : '')); b.type = 'button'; b.dataset.act = 'backup-preset'; b.dataset.preset = k;
        b.appendChild(_el('span', 'bk-preset-name', t('bk.preset.' + k)));
        b.appendChild(_el('span', 'bk-preset-desc', t('bk.presetDesc.' + k)));
        presets.appendChild(b);
    }
    card.appendChild(presets);

    const list = _el('div', 'bk-parts');
    for (const p of PARTS) {
        const i = _info.parts[p] || { files: 0, bytes: 0 };
        const off = _noCreds && CRED.includes(p);
        list.appendChild(_partRow(p, _sel.has(p) && !off, 'backup-part', t('bk.files', { n: i.files, size: _size(i.bytes) }), off));
        if (p === 'projects' && _sel.has('projects') && _info.projects.length > 1) list.appendChild(_projectsBlock(_info.projects, _ids, 'backup-pid'));
    }
    card.appendChild(list);

    const nc = _el('label', 'bk-nocreds');
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = _noCreds; cb.dataset.change = 'backup-nocreds';
    nc.appendChild(cb);
    const tx = _el('span', 'bk-part-text');
    tx.appendChild(_el('span', 'bk-part-name', t('bk.noCreds')));
    tx.appendChild(_el('span', 'bk-part-desc', t('bk.noCredsHint')));
    nc.appendChild(tx);
    card.appendChild(nc);

    const pw = _el('div', 'bk-pw');
    for (const [id, label, val] of [['bk-pw', t('bk.password'), _pw], ['bk-pw2', t('bk.password2'), _pw2]]) {
        const w = _el('div', 'bk-field'); const l = _el('label', '', label); l.htmlFor = id;
        const i = document.createElement('input'); i.type = 'password'; i.id = id; i.value = val; i.autocomplete = 'new-password'; i.disabled = _noCreds;
        w.appendChild(l); w.appendChild(i); pw.appendChild(w);
    }
    card.appendChild(pw);
    card.appendChild(_el('p', 'set-hint', t('bk.passwordHint')));

    const row = _el('div', 'um-row'); row.style.cssText = 'gap:8px;flex-wrap:wrap';
    const none = !_parts().length;
    row.appendChild(_btn('um-btn primary', _busy === 'download' ? 'fa-spinner fa-spin' : 'fa-download', _busy === 'download' ? t('bk.downloading') : t('bk.download'), 'backup-download', none || !!_busy));
    card.appendChild(row);
    const m = _el('div', 'um-msg' + (_msgs.dl[1] ? ' ' + _msgs.dl[1] : ''), _msgs.dl[0]); m.id = 'bk-msg-dl'; m.setAttribute('role', 'status'); card.appendChild(m);
    return card;
}
const _parts = () => PARTS.filter((p) => _sel.has(p) && !(_noCreds && CRED.includes(p)));

// ── Ripristina ───────────────────────────────────────────────────────────────
function _restoreCard() {
    const card = _el('div', 'set-card');
    const head = _el('div', 'set-card-head');
    const title = _el('span', 'set-card-title');
    title.appendChild(_el('i', 'fas fa-clock-rotate-left')); title.appendChild(document.createTextNode(' ')); title.appendChild(_el('span', '', t('bk.rsTitle')));
    head.appendChild(title); card.appendChild(head);
    card.appendChild(_el('p', 'set-intro', t('bk.rsIntro')));

    const f = _el('div', 'bk-field');
    f.appendChild(_el('label', '', t('bk.file')));
    if (!_fileEl) { _fileEl = document.createElement('input'); _fileEl.type = 'file'; _fileEl.id = 'bk-file'; _fileEl.accept = '.infranetbak,application/octet-stream'; _fileEl.dataset.change = 'backup-file'; }
    const pick = _el('div', 'bk-pick');
    pick.appendChild(_btn('um-btn ghost', 'fa-folder-open', t('bk.pick'), 'backup-pick', !!_busy));
    pick.appendChild(_el('span', 'bk-pick-name' + (_file ? '' : ' none'), _file ? _file.name + ' · ' + _size(_file.size) : t('bk.noFile')));
    pick.appendChild(_fileEl);   // nascosto (come ogni campo file dell'app): lo apre il bottone
    f.appendChild(pick); card.appendChild(f);
    const w = _el('div', 'bk-field'); const lw = _el('label', '', t('bk.rpassword')); lw.htmlFor = 'bk-rpw';
    const ip = document.createElement('input'); ip.type = 'password'; ip.id = 'bk-rpw'; ip.value = _rpw; ip.autocomplete = 'off';
    w.appendChild(lw); w.appendChild(ip); card.appendChild(w);
    const row = _el('div', 'um-row'); row.style.cssText = 'gap:8px;flex-wrap:wrap';
    row.appendChild(_btn('um-btn', _busy === 'read' ? 'fa-spinner fa-spin' : 'fa-magnifying-glass', _busy === 'read' ? t('bk.reading') : t('bk.read'), 'backup-read', !_file || !!_busy));
    card.appendChild(row);

    if (_prev) card.appendChild(_previewBlock());
    const m = _el('div', 'um-msg' + (_msgs.rs[1] ? ' ' + _msgs.rs[1] : ''), _msgs.rs[0]); m.id = 'bk-msg-rs'; m.setAttribute('role', 'status'); card.appendChild(m);
    if (_msgs.rs[1] === 'ok') {
        const r = _btn('um-btn', 'fa-rotate', t('bk.reload'), 'backup-reload'); r.style.marginTop = '8px'; card.appendChild(r);
    }
    return card;
}

function _previewBlock() {
    const p = _prev;
    const box = _el('div', 'bk-preview');
    box.appendChild(_el('p', 'bk-preview-meta', t('bk.pvMeta', { date: _date(p.createdAt), app: p.app }) + (p.encrypted ? ' · ' + t('bk.pvEncrypted') : '')));
    if (p.credentialsRemoved) box.appendChild(_el('p', 'bk-warn', t('bk.pvCredsRemoved')));
    const list = _el('div', 'bk-parts');
    for (const part of PARTS) {
        const i = p.parts[part];
        if (!i) continue;
        const det = t('bk.files', { n: i.files, size: _size(i.bytes) }) + (i.overwrites ? ' · ' + t('bk.pvOverwrites', { n: i.overwrites }) : '');
        list.appendChild(_partRow(part, _rsel.has(part), 'backup-rpart', det, false));
        if (part === 'projects' && _rsel.has('projects') && p.projects.length > 1) {
            list.appendChild(_projectsBlock(p.projects, _rids, 'backup-rpid', (x) => (x.exists ? t('bk.pvExists') : t('bk.pvNew'))));
        }
    }
    box.appendChild(list);
    if (_rsel.has('projects') && p.projects.length > 1 && _rids.size < p.projects.length) box.appendChild(_el('p', 'set-hint', t('bk.pvTagsNote')));
    if (_rsel.has('access')) box.appendChild(_el('p', 'bk-warn', t('bk.pvAccessNote')));
    const row = _el('div', 'um-row'); row.style.cssText = 'gap:8px;flex-wrap:wrap';
    row.appendChild(_btn('um-btn danger', _busy === 'restore' ? 'fa-spinner fa-spin' : 'fa-clock-rotate-left', _busy === 'restore' ? t('bk.restoring') : t('bk.restore'), 'backup-restore', !_rsel.size || !!_busy));
    box.appendChild(row);
    return box;
}

function _render() {
    const host = $('set-backup-body');
    if (!host || !_info) return;
    host.replaceChildren(_downloadCard(), _restoreCard(), deviceBackupCard(), semaphoreCard());
}

// ── Azioni ───────────────────────────────────────────────────────────────────
async function _download() {
    _readInputs();
    const parts = _parts();
    if (!parts.length) return;
    if (!_noCreds && parts.some((p) => p === 'projects' || CRED.includes(p))) {
        if (!_pw) { _msgs.dl = [t('bk.err.need-password'), 'err']; return _render(); }
        if (_pw !== _pw2) { _msgs.dl = [t('bk.pwMismatch'), 'err']; return _render(); }
    }
    _busy = 'download'; _msgs.dl = ['', '']; _render();
    try {
        const body = { parts, noCredentials: _noCreds, password: _noCreds ? '' : _pw };
        if (parts.includes('projects') && _ids && _ids.size < _info.projects.length) body.projects = [..._ids];
        const r = await fetch(API + '/download', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (!r.ok) { let b = null; try { b = await r.json(); } catch (_) { /* senza corpo */ } throw new Error(_err(b, r.status)); }
        const blob = await r.blob();
        const cd = r.headers.get('Content-Disposition') || '';
        const name = (/filename="([^"]+)"/.exec(cd) || [])[1] || 'infranet-backup.infranetbak';
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        _pw = ''; _pw2 = '';
        _msgs.dl = [t('bk.downloaded', { name }), 'ok'];
    } catch (e) { _msgs.dl = [e.message || t('bk.err.generic', { status: '?' }), 'err']; }
    _busy = ''; _render();
}

async function _read() {
    _readInputs();
    if (!_file) return;
    _busy = 'read'; _msgs.rs = ['', '']; _prev = null; _render();
    try {
        const r = await fetch(API + '/preview', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Backup-Password': encodeURIComponent(_rpw) }, body: _file });
        const b = await r.json().catch(() => null);
        if (!r.ok || !b || !b.ok) throw new Error(_err(b, r.status, true));
        _prev = b;
        _rsel = new Set(PARTS.filter((p) => b.parts[p]));
        _rids = new Set(b.projects.map((p) => p.id));
    } catch (e) { _msgs.rs = [e.message, 'err']; }
    _busy = ''; _render();
}

function _restore() {
    _readInputs();
    if (!_prev || !_rsel.size) return;
    const names = PARTS.filter((p) => _rsel.has(p)).map((p) => t('bk.part.' + p)).join(', ');
    showConfirm(t('bk.restoreConfirm', { parts: names }), async () => {
        _busy = 'restore'; _msgs.rs = ['', '']; _render();
        try {
            const headers = { 'Content-Type': 'application/octet-stream', 'X-Backup-Password': encodeURIComponent(_rpw), 'X-Backup-Confirm': 'yes', 'X-Backup-Parts': [..._rsel].join(',') };
            if (_rsel.has('projects') && _rids.size < _prev.projects.length) headers['X-Backup-Projects'] = [..._rids].join(',');
            const r = await fetch(API + '/restore', { method: 'POST', headers, body: _file });
            const b = await r.json().catch(() => null);
            if (!r.ok || !b || !b.ok) throw new Error(_err(b, r.status, true));
            _rpw = ''; _prev = null; _file = null; if (_fileEl) _fileEl.value = '';
            _msgs.rs = [t('bk.restored', { parts: names, name: b.autoCopy || '—' }), 'ok'];
        } catch (e) { _msgs.rs = [e.message, 'err']; }
        _busy = ''; _info = null; await loadBackup();
    });
}

function _toggle(set, key, on) { if (on) set.add(key); else set.delete(key); }

registerClickActions({
    'backup-preset': (el) => { _readInputs(); _sel = new Set(PRESETS[el.dataset.preset] || PARTS); _render(); },
    'backup-download': () => { _download(); },
    'backup-read': () => { _read(); },
    'backup-restore': () => { _restore(); },
    'backup-reload': () => { location.reload(); },
    'backup-pick': () => { if (_fileEl) _fileEl.click(); },
});
registerChangeActions({
    'backup-part': (el) => { _readInputs(); _toggle(_sel, el.dataset.part, el.checked); _render(); },
    'backup-pid': (el) => { _readInputs(); _toggle(_ids, Number(el.dataset.pid), el.checked); _render(); const d = document.querySelector('#set-backup-body .bk-projects'); if (d) d.open = true; },
    'backup-nocreds': (el) => { _readInputs(); _noCreds = el.checked; _render(); },
    'backup-file': (el) => { _readInputs(); _file = (el.files && el.files[0]) || null; _prev = null; _msgs.rs = ['', '']; _render(); },
    'backup-rpart': (el) => { _readInputs(); _toggle(_rsel, el.dataset.part, el.checked); _render(); },
    'backup-rpid': (el) => { _readInputs(); _toggle(_rids, Number(el.dataset.pid), el.checked); _render(); const ds = document.querySelectorAll('#set-backup-body .bk-projects'); if (ds[ds.length - 1]) ds[ds.length - 1].open = true; },
});

// ============================================================
// IMPOSTAZIONI › BACKUP › «Backup degli apparati» — dove un programma salva i file dei backup (la fonte «Cartella»)  [modulo ESM]
// ============================================================
// Una scheda sola, sotto le due del backup dell'installazione. Solo amministratore (le rotte sono /api/settings/…).
//   · Salva: il percorso sul server (con Docker, la cartella del NAS montata in sola lettura);
//   · Prova: legge la cartella scritta nel campo SENZA salvarla e dice quanti file ci sono e quanti apparati riconosce;
//   · Aggiorna ora: fa leggere subito le fonti (altrimenti lo fa il server ogni 10 minuti).
// Il server legge solo nome, data e dimensione dei file: mai il contenuto. Server: server/device-backup-folder.js · server/routes/settings.js.
// L'elemento della scheda e' UNO, riusato a ogni ridisegno della pagina Backup: cosi' il testo scritto nel campo non si perde.
// ============================================================
import { t } from './_bridge.js';
import { registerClickActions } from './app-delegation.js';
import { refreshObservations } from './app-device-backup.js';

const $ = (id) => document.getElementById(id);
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let _card = null;
let _saved = null;               // il percorso salvato sul server (null = non ancora letto)
let _busy = '';                  // 'save' | 'test' | 'sync'
let _msg = ['', ''];             // [testo, classe]

function _btn(cls, icon, label, act, disabled) {
    const b = _el('button', cls); b.type = 'button'; b.dataset.act = act; if (disabled) b.disabled = true;
    b.appendChild(_el('i', 'fas ' + icon)); b.appendChild(document.createTextNode(' ')); b.appendChild(_el('span', '', label));
    return b;
}
function _errText(code, status) {
    const k = code ? 'bkdset.err.' + code : '';
    const txt = k ? t(k) : '';
    return (txt && txt !== k) ? txt : t('bkdset.err.generic', { status: status || '?' });
}
function _when(ms) {
    const h = Math.floor((Date.now() - ms) / 3600000);
    if (h < 1) return t('bkdset.lessHour');
    if (h < 24) return t('bkdset.hoursAgo', { n: h });
    const d = Math.floor(h / 24);
    return d === 1 ? t('bkd.yesterday') : t('bkd.daysAgo', { n: d });
}

function _draw() {
    if (!_card) return;
    const input = $('bkdset-path');
    const typed = input ? input.value : (_saved || '');
    const had = input && document.activeElement === input;
    const head = _el('div', 'set-card-head');
    const title = _el('span', 'set-card-title');
    title.appendChild(_el('i', 'fas fa-database')); title.appendChild(document.createTextNode(' ')); title.appendChild(_el('span', '', t('bkdset.title')));
    head.appendChild(title);
    if (_saved !== null) head.appendChild(_el('span', 'set-chip' + (_saved ? ' ok' : ''), _saved ? t('bkdset.chipOn') : t('bkdset.chipOff')));
    const row = _el('div', 'um-row'); row.style.cssText = 'flex-direction:column;align-items:stretch;gap:4px';
    const lab = _el('label', '', t('bkdset.folder')); lab.htmlFor = 'bkdset-path';
    const inp = document.createElement('input');
    inp.type = 'text'; inp.id = 'bkdset-path'; inp.value = typed; inp.autocomplete = 'off'; inp.spellcheck = false; inp.placeholder = '/backup-rete'; inp.maxLength = 400;
    row.append(lab, inp, _el('small', 'set-hint', t('bkdset.folderHint')));
    const buttons = _el('div', 'um-row'); buttons.style.cssText = 'gap:8px;flex-wrap:wrap;align-items:center;margin-top:8px';
    buttons.append(
        _btn('um-btn primary', _busy === 'save' ? 'fa-spinner fa-spin' : 'fa-floppy-disk', t('bkdset.save'), 'devbk-save', !!_busy),
        _btn('um-btn', _busy === 'test' ? 'fa-spinner fa-spin' : 'fa-plug', t('bkdset.test'), 'devbk-test', !!_busy),
        _btn('um-btn', _busy === 'sync' ? 'fa-spinner fa-spin' : 'fa-rotate', t('bkdset.refresh'), 'devbk-sync', !!_busy || !_saved),
    );
    const msg = _el('div', 'um-msg' + (_msg[1] ? ' ' + _msg[1] : ''), _msg[0]); msg.setAttribute('role', 'status');
    _card.replaceChildren(head, _el('p', 'set-intro', t('bkdset.intro')), row, buttons, msg);
    if (had) { const i = $('bkdset-path'); if (i) { i.focus(); i.setSelectionRange(i.value.length, i.value.length); } }
}

async function _json(method, url, body) {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const b = await r.json().catch(() => null);
    return { status: r.status, ok: r.ok && b && b.ok !== false, body: b };
}

/** La scheda (un solo elemento, riusato): la mette la pagina Backup in fondo. */
export function deviceBackupCard() {
    if (!_card) { _card = _el('div', 'set-card'); _card.id = 'bkdset-card'; _draw(); }
    if (_saved === null) _load();
    return _card;
}

async function _load() {
    try {
        const r = await _json('GET', '/api/settings');
        if (r.ok && r.body.settings && r.body.settings.deviceBackup) { _saved = r.body.settings.deviceBackup.folder.path || ''; const i = $('bkdset-path'); if (i && !i.value) i.value = _saved; }
    } catch (_) { /* la scheda resta com'e' */ }
    _draw();
}

async function _save() {
    const v = ($('bkdset-path') || {}).value || '';
    _busy = 'save'; _msg = ['', '']; _draw();
    try {
        const r = await _json('PUT', '/api/settings/device-backup/folder', { path: v.trim() });
        if (!r.ok) _msg = [_errText(r.body && r.body.error, r.status), 'err'];
        else { _saved = r.body.settings.folder.path || ''; _msg = [_saved ? t('bkdset.saved') : t('bkdset.cleared'), 'ok']; refreshObservations(true); }
    } catch (_) { _msg = [_errText('', 0), 'err']; }
    _busy = ''; _draw();
}

async function _test() {
    const v = (($('bkdset-path') || {}).value || '').trim();
    if (!v && !_saved) { _msg = [t('bkdset.noPath'), 'err']; return _draw(); }
    _busy = 'test'; _msg = ['', '']; _draw();
    try {
        const r = await _json('POST', '/api/settings/device-backup/folder/test', { path: v });
        const b = r.body || {};
        if (!r.ok || b.ok === false) _msg = [_errText(b.code, r.status), 'err'];
        else {
            const parts = [t('bkdset.found', { files: b.files, recognized: b.recognized, devices: b.devices })];
            if (b.newestAt) parts.push(t('bkdset.newest', { when: _when(b.newestAt) }));
            _msg = [parts.join(' '), 'ok'];
        }
    } catch (_) { _msg = [_errText('', 0), 'err']; }
    _busy = ''; _draw();
}

async function _sync() {
    _busy = 'sync'; _msg = ['', '']; _draw();
    try {
        const r = await _json('POST', '/api/device-backup/sync');
        const f = r.ok && r.body && Array.isArray(r.body.results) ? r.body.results.find((x) => x.id === 'folder') : null;
        if (!r.ok || !f) _msg = [_errText('', r.status), 'err'];
        else if (f.error) _msg = [_errText(f.error, r.status), 'err'];
        else { _msg = [t('bkdset.read', { time: new Date().toLocaleTimeString(), recorded: f.recorded || 0, devices: f.devices || 0 }), 'ok']; refreshObservations(true); }   // il pannello e la pagina vedono subito il nuovo
    } catch (_) { _msg = [_errText('', 0), 'err']; }
    _busy = ''; _draw();
}

registerClickActions({
    'devbk-save': () => { _save(); },
    'devbk-test': () => { _test(); },
    'devbk-sync': () => { _sync(); },
});

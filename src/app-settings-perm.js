// ============================================================
// IMPOSTAZIONI › PERMESSI — la tabella: per ogni capacità (una riga del registro, lib/permissions.js) e per ogni ruolo, un interruttore.
//
// La colonna dell'AMMINISTRATORE è fissa (sempre accesa, non si tocca: un amministratore non si chiude fuori). Tecnico e visualizzatore si
// accendono e spengono; una scelta diversa dal valore iniziale è segnata. Per il TECNICO l'interruttore vale comunque solo sui progetti
// che gli sono assegnati. «Ripristina» riporta tutto ai valori iniziali del registro. La guardia vera è sul server (`requireCap`).
// Le righe sono quelle del REGISTRO: una voce nuova compare qui da sola (e un test pretende il suo nome e la sua spiegazione).
// ============================================================
import { t } from './_bridge.js';
import { registerClickActions, registerChangeActions } from './app-delegation.js';

const $ = (id) => document.getElementById(id);
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const ROLE_KEY = { admin: 'set.sso.role.admin', technician: 'set.sso.role.technician', viewer: 'set.sso.role.viewer' };

let _view = null;      // { roles, editable, rows[{cap, defaults, effective}] } come lo dice il server
let _dirty = false;
let _busy = false;

async function _json(url, opts) {
    const r = await fetch(url, opts);
    let body = null; try { body = await r.json(); } catch (_) { /* senza corpo */ }
    return { status: r.status, body };
}
function _msg(text, cls) { const m = $('set-perm-msg'); if (m) { m.textContent = text || ''; m.className = 'um-msg' + (cls ? ' ' + cls : ''); } }
function _btn(cls, icon, key, act) {
    const b = _el('button', cls); b.type = 'button'; b.dataset.act = act;
    b.appendChild(_el('i', 'fas ' + icon)); b.appendChild(document.createTextNode(' ')); b.appendChild(_el('span', '', t(key)));
    return b;
}
const _label = (cap) => { const k = 'set.perm.cap.' + cap; const v = t(k); return v === k ? cap : v; };
const _desc = (cap) => { const k = 'set.perm.capDesc.' + cap; const v = t(k); return v === k ? '' : v; };

function render() {
    const box = $('set-perm-card');
    if (!box || !_view) return;
    box.textContent = '';
    const card = _el('div', 'set-card');
    const head = _el('div', 'set-card-head');
    const title = _el('span', 'set-card-title'); title.appendChild(_el('i', 'fas fa-user-shield')); title.appendChild(document.createTextNode(' ')); title.appendChild(_el('span', '', t('set.perm.title')));
    const chip = _el('span', 'set-chip off'); chip.id = 'set-perm-chip'; head.appendChild(title); head.appendChild(chip); card.appendChild(head);

    const table = _el('div', 'set-perm-table'); table.setAttribute('role', 'table');
    const hr = _el('div', 'set-perm-row set-perm-head'); hr.setAttribute('role', 'row');
    hr.appendChild(_el('span', 'set-perm-cap', t('set.perm.colCap')));
    for (const r of _view.roles) hr.appendChild(_el('span', 'set-perm-cell', t(ROLE_KEY[r] || r)));
    table.appendChild(hr);
    for (const row of _view.rows) {
        const tr = _el('div', 'set-perm-row'); tr.setAttribute('role', 'row');
        const cap = _el('span', 'set-perm-cap'); cap.appendChild(_el('strong', '', _label(row.cap)));
        const d = _desc(row.cap); if (d) cap.appendChild(_el('small', '', d));
        tr.appendChild(cap);
        for (const r of _view.roles) {
            const cell = _el('span', 'set-perm-cell');
            const fixed = !_view.editable.includes(r);                       // la colonna dell'amministratore
            const blocked = !!(row.locked && row.locked[r]);                 // una casella che non si accende mai (il visualizzatore non scrive)
            const locked = fixed || blocked;
            const sw = document.createElement('input'); sw.type = 'checkbox'; sw.className = 'set-perm-sw';
            sw.checked = !!row.effective[r]; sw.disabled = locked;
            sw.dataset.cap = row.cap; sw.dataset.role = r; if (!locked) sw.dataset.change = 'settings-perm-toggle';
            sw.setAttribute('aria-label', _label(row.cap) + ' — ' + t(ROLE_KEY[r] || r));
            cell.appendChild(sw);
            if (blocked) cell.title = t('set.perm.lockedTip');
            if (!locked && !!row.effective[r] !== !!row.defaults[r]) { cell.classList.add('changed'); cell.title = t('set.perm.changed'); }
            tr.appendChild(cell);
        }
        table.appendChild(tr);
    }
    card.appendChild(table);
    const hint = _el('div', 'ai-cfg-hint'); hint.appendChild(_el('i', 'fas fa-circle-info')); hint.appendChild(document.createTextNode(' ')); hint.appendChild(_el('span', '', t('set.perm.hint'))); card.appendChild(hint);
    const row = _el('div', 'um-row'); row.style.marginTop = '10px';
    row.appendChild(_btn('um-btn primary', 'fa-floppy-disk', 'set.save', 'settings-perm-save'));
    row.appendChild(_btn('um-btn ghost', 'fa-rotate-left', 'set.perm.reset', 'settings-perm-reset'));
    card.appendChild(row);
    const msg = _el('div', 'um-msg'); msg.id = 'set-perm-msg'; msg.setAttribute('role', 'status'); card.appendChild(msg);
    box.appendChild(card);
    _chip();
}

function _chip() {
    const c = $('set-perm-chip');
    if (!c || !_view) return;
    const n = _view.rows.reduce((a, r) => a + _view.editable.filter((x) => !!r.effective[x] !== !!r.defaults[x]).length, 0);
    let key, cls;
    if (_dirty) { key = 'set.chipDirty'; cls = 'warn'; } else if (n) { key = 'set.perm.chipCustom'; cls = 'ok'; } else { key = 'set.perm.chipDefault'; cls = 'off'; }
    c.textContent = t(key, { n }); c.className = 'set-chip ' + cls;
}

export async function loadPerm() {
    if (!$('set-perm-card')) return;
    const { status, body } = await _json('/api/settings');
    if (status !== 200 || !body || !body.settings || !body.settings.permissions) { const b = $('set-perm-card'); if (b) b.textContent = t('set.loadErr'); return; }
    _view = body.settings.permissions; _dirty = false;
    render();
}

async function save(payload) {
    if (_busy) return; _busy = true; _msg('');
    try {
        const { status, body } = await _json('/api/settings/permissions', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
        if (status === 200 && body && body.ok) { _view = body.settings; _dirty = false; render(); _msg(t('set.saved'), 'ok'); return; }
        _msg(t('set.saveErr'), 'err');
    } catch (_) { _msg(t('set.saveErr'), 'err'); }
    finally { _busy = false; }
}

function _matrix() {
    const m = {};
    document.querySelectorAll('#set-perm-card .set-perm-sw:not(:disabled)').forEach((sw) => { (m[sw.dataset.cap] || (m[sw.dataset.cap] = {}))[sw.dataset.role] = sw.checked; });
    return m;
}

registerChangeActions({ 'settings-perm-toggle': () => { _dirty = true; _msg(''); _chip(); } });
registerClickActions({
    'settings-perm-save': () => { save({ matrix: _matrix() }); },
    'settings-perm-reset': () => { save({ reset: true }); },
});

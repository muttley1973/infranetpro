// ============================================================
// TAG — catalogo, filtro sulla mappa, campo nella scheda, pagina delle Impostazioni  [modulo ESM]
// ============================================================
// Il calcolo sta in lib/tags.js. Qui: la copia in pagina del catalogo (/api/tags), il filtro `store._nodeFilter`
// (per tag o per tipo; uno solo alla volta, e spegne quello di VLAN), la barra a tendina della mappa e le due
// finestre dove i tag si scrivono. Tutto manuale: nessuna lettura di rete assegna un tag.
import { t } from './_bridge.js';
import { store } from './store.js';
import { escapeHTML, uid } from './app-util.js';
import { registerClickActions, registerChangeActions, registerKeydownActions } from './app-delegation.js';
import { markDirty, pushHistory, nodeById, _showToast, renderCables, _isLinearPassThroughPort, getPortNodeId } from './app.js';
import { renderAll } from './app-render-core.js';
import { renderProps } from './app-properties.js';
import { showConfirm } from './app-core.js';
import { canDo, isReadOnly } from './app-viewer-lock.js';
import { TYPES, typeName } from './app-types.js';
import { TAG_COLORS, MAX_NAME, normalizeTags, findTag, tagsOfNode, countByTag, nodeMatches } from '../lib/tags.js';
import { cableEndsIndex } from '../lib/cable-history.js';

// ── Catalogo ──────────────────────────────────────────────────────────
let _catalog = [];
let _etag = '';
let _loading = null;

export function tagCatalog() { return _catalog; }

/** Legge il catalogo (una volta; `force` rilegge). Un errore lascia quello che c'era e si riprova alla prossima. */
export function loadTags(force) {
    if (_loading && !force) return _loading;
    _loading = (async () => {
        try {
            const r = await fetch('/api/tags');
            if (!r.ok) { _loading = null; return; }
            _etag = r.headers.get('ETag') || '';
            const before = JSON.stringify(_catalog);
            _catalog = normalizeTags((await r.json()).tags);
            if (JSON.stringify(_catalog) !== before) renderAll();
        } catch (_) { _loading = null; }
    })();
    return _loading;
}

async function _saveTags(list) {
    try {
        const headers = { 'Content-Type': 'application/json' };
        if (_etag) headers['If-Match'] = _etag;
        const r = await fetch('/api/tags', { method: 'PUT', headers, body: JSON.stringify({ tags: list }) });
        if (r.status === 409) { await loadTags(true); _showToast(t('tags.stale'), 'warn'); return false; }
        if (!r.ok) { _showToast(t('tags.saveFailed'), 'err'); return false; }
        _etag = r.headers.get('ETag') || '';
        _catalog = normalizeTags((await r.json()).tags);
        return true;
    } catch (_) { _showToast(t('tags.saveFailed'), 'err'); return false; }
}

const _canEditCatalog = () => !isReadOnly() && canDo('organization.edit');
const _nextColor = () => TAG_COLORS[_catalog.length % TAG_COLORS.length];

// ── Filtro sulla mappa ────────────────────────────────────────────────
export function setNodeFilter(filter) {
    store._nodeFilter = filter || null;
    if (filter) store._filterVlan = null;   // un filtro alla volta: l'avviso in alto dice sempre quale
    renderAll(); renderCables();
}

export function nodeDimmedByFilter(n) { return !!store._nodeFilter && !nodeMatches(n, store._nodeFilter); }

/** Parole e colore del filtro acceso, per l'avviso in alto; `null` = nessuno. */
export function nodeFilterInfo() {
    const f = store._nodeFilter;
    if (!f) return null;
    if (f.kind === 'type') return { text: t('tags.noticeType', { name: _typeLabel(f.value) }), color: '' };
    const tag = _catalog.find((x) => x.id === f.value);
    return tag ? { text: t('tags.noticeTag', { name: tag.name }), color: tag.color } : null;
}

/** Il colore di cio' che il filtro accende: quello del tag, o l'accento per il tipo. */
export function nodeFilterColor() { return nodeFilterInfo()?.color || 'var(--accent)'; }

/** I cavi da disegnare col filtro acceso: quelli di un collegamento che tocca (a un capo) un apparato scelto. `null` = tutti. */
export function nodeFilterLinks() {
    if (!store._nodeFilter) return null;
    const links = store.state.links || [];
    const ends = cableEndsIndex(links, _isLinearPassThroughPort);
    const hit = (pid) => { const n = pid && nodeById(getPortNodeId(pid)); return !!n && nodeMatches(n, store._nodeFilter); };
    return new Set(links.filter((l) => {
        const [a, b] = String(ends.get(l.src) || '').split('|');
        return hit(a) || hit(b) || hit(l.src) || hit(l.dst);
    }));
}

/** L'icona di un rack col filtro acceso: spenta se dentro non c'e' niente di scelto, altrimenti dice cosa. */
export function rackFilterMark(devices) {
    if (!store._nodeFilter) return { cls: '', html: '' };
    const inside = devices.filter((n) => nodeMatches(n, store._nodeFilter));
    if (!inside.length) return { cls: ' vlan-dim-rack', html: '' };
    const names = inside.slice(0, 3).map((n) => n.name || n.id).join(', ') + (inside.length > 3 ? ' +' + (inside.length - 3) : '');
    return { cls: ' rack-hit', html: `<div class="floor-rack-hit">${escapeHTML(t('tags.insideRack', { names }))}</div>` };
}

// ── Barra della mappa: «Filtra VLAN / Tag / Tipo» ─────────────────────
const _MODES = ['vlan', 'tag', 'type'];
const _MODE_ICON = { vlan: 'fa-network-wired', tag: 'fa-tags', type: 'fa-shapes' };

export function legendMode() { return _MODES.includes(store._legendMode) ? store._legendMode : 'vlan'; }
const _typeLabel = (type) => (typeof typeName === 'function' ? typeName(type) : '') || TYPES[type]?.name || type;

/** La tendina (col suo menu, se aperto): sta al posto del titolo «Filtra VLAN». */
export function legendHeadHtml() {
    const mode = legendMode();
    const label = (m) => t('tags.mode.' + m);
    const menu = store._legendMenu === 'mode'
        ? `<div class="topo-leg-menu topo-leg-menu-mode">${_MODES.map((m) => `<button type="button" class="topo-leg-item${m === mode ? ' active' : ''}" data-leg="mode" data-value="${escapeHTML(m)}"><i class="fas ${escapeHTML(_MODE_ICON[m])}"></i>${escapeHTML(label(m))}</button>`).join('')}</div>`
        : '';
    return `<div class="topo-leg-drop"><button type="button" class="topo-leg-title topo-leg-mode" data-leg="mode-menu" aria-expanded="${store._legendMenu === 'mode' ? 'true' : 'false'}"><i class="fas fa-filter"></i>${escapeHTML(t('tags.filterBy', { what: label(mode) }))}<i class="fas fa-chevron-down"></i></button>${menu}</div>`;
}

/** Il secondo menu della barra: tutte le voci della modalita' in un elenco solo, con «tutti» in cima. */
export function legendDropdownHtml({ all, current, color, rows }) {
    const open = store._legendMenu === 'values';
    const dot = color ? `<span class="vlan-dot" style="background:${escapeHTML(color)}"></span>` : '';
    return `<div class="topo-leg-drop"><button type="button" class="topo-leg-value${current ? ' active' : ''}" data-leg="values-menu" aria-expanded="${open ? 'true' : 'false'}">${dot}<span>${escapeHTML(current || all)}</span><i class="fas fa-chevron-down"></i></button>
        <div class="topo-leg-menu topo-leg-menu-values"${open ? '' : ' hidden'}><button type="button" class="topo-leg-item${current ? '' : ' active'}" data-leg="clear"><i class="fas fa-border-all"></i><span class="topo-leg-name">${escapeHTML(all)}</span></button>${rows.join('')}</div></div>`;
}

function _item(value, text, mark, count, active) {
    return `<button type="button" class="topo-leg-item${active ? ' active' : ''}" data-leg="pick" data-value="${escapeHTML(value)}">${mark}<span class="topo-leg-name">${escapeHTML(text)}</span><b>${escapeHTML(count)}</b></button>`;
}

/** Il menu delle modalita' Tag e Tipo (quello delle VLAN lo compone app-topology-overlay.js). */
export function legendValuesHtml() {
    const mode = legendMode();
    const f = store._nodeFilter;
    const nodes = store.state.nodes || [];
    if (mode === 'tag') {
        loadTags();
        const counts = countByTag(nodes, _catalog);
        const used = _catalog.filter((x) => counts.get(x.id) || (f && f.value === x.id));
        if (!used.length) return `<span class="topo-leg-empty">${escapeHTML(t('tags.noneInProject'))}</span>`;
        const on = f && f.kind === 'tag' ? used.find((x) => x.id === f.value) : null;
        return legendDropdownHtml({ all: t('tags.all.tag'), current: on ? on.name : '', color: on ? on.color : '',
            rows: used.map((x) => _item(x.id, x.name, `<span class="vlan-dot" style="background:${escapeHTML(x.color)}"></span>`, counts.get(x.id), on === x)) });
    }
    const counts = new Map();
    for (const n of nodes) if (TYPES[n.type] && !TYPES[n.type].isStructural) counts.set(n.type, (counts.get(n.type) || 0) + 1);
    if (!counts.size) return `<span class="topo-leg-empty">${escapeHTML(t('tags.noDevices'))}</span>`;
    const on = f && f.kind === 'type' ? f.value : '';
    const rows = [...counts].sort((a, b) => b[1] - a[1] || _typeLabel(a[0]).localeCompare(_typeLabel(b[0])))
        .map(([type, n]) => _item(type, _typeLabel(type), `<i class="fas ${escapeHTML(TYPES[type].icon || 'fa-cube')}"></i>`, n, on === type));
    return legendDropdownHtml({ all: t('tags.all.type'), current: on ? _typeLabel(on) : '', color: '', rows });
}

/** Un clic nella barra: vero se era dei due menu (chi chiama ridisegna la barra). */
export function legendClick(e) {
    const el = e.target.closest('[data-leg]');
    if (!el) return false;
    const act = el.dataset.leg, value = el.dataset.value;
    if (act === 'mode-menu') store._legendMenu = store._legendMenu === 'mode' ? null : 'mode';
    else if (act === 'values-menu') store._legendMenu = store._legendMenu === 'values' ? null : 'values';
    else if (act === 'mode') { store._legendMode = value; store._legendMenu = null; }
    else if (act === 'clear') { store._legendMenu = null; store._filterVlan = null; setNodeFilter(null); }
    else if (act === 'pick') {
        const kind = legendMode() === 'type' ? 'type' : 'tag';
        const same = store._nodeFilter && store._nodeFilter.kind === kind && store._nodeFilter.value === value;
        store._legendMenu = null;
        setNodeFilter(same ? null : { kind, value });
    } else return false;   // «porte della VLAN»: lo gestisce chi disegna le VLAN
    return true;
}

// ── Scheda dell'apparato ──────────────────────────────────────────────
const _pill = (tag, extra) => `<span class="tag-pill" style="--chip:${escapeHTML(tag.color)}">${_canEditCatalog() ? `<button type="button" class="tag-pill-name" data-act="tags-manage" title="${escapeHTML(t('tags.manage'))}">${escapeHTML(tag.name)}</button>` : escapeHTML(tag.name)}${extra}</span>`;

export function tagHeaderHtml(n) {
    loadTags();
    return tagsOfNode(n, _catalog).map((x) => _pill(x, '')).join('');
}

export function tagFieldHtml(n) {
    loadTags();
    const own = tagsOfNode(n, _catalog);
    const edit = !isReadOnly();
    const pills = own.map((x) => _pill(x, edit ? `<button type="button" data-act="tag-remove" data-nid="${escapeHTML(n.id)}" data-tid="${escapeHTML(x.id)}" aria-label="${escapeHTML(t('tags.remove', { name: x.name }))}"><i class="fas fa-times"></i></button>` : '')).join('');
    const free = _catalog.filter((x) => !own.includes(x));
    const input = edit
        ? `<input type="text" list="tag-options" maxlength="${escapeHTML(MAX_NAME)}" placeholder="${escapeHTML(t(_canEditCatalog() ? 'tags.addOrPick' : 'tags.pick'))}" data-change="tag-add" data-nid="${escapeHTML(n.id)}" data-no-manual="1">
           <datalist id="tag-options">${free.map((x) => `<option value="${escapeHTML(x.name)}"></option>`).join('')}</datalist>`
        : '';
    if (!edit && !own.length) return '';
    return `<div class="prop-group prop-wide tag-field"><label>${escapeHTML(t('tags.label'))}</label><div class="tag-pills">${pills}</div>${input}</div>`;
}

function _setNodeTags(nid, ids) {
    const n = nodeById(nid);
    if (!n || isReadOnly()) return;
    pushHistory();
    if (ids.length) n.tags = ids; else delete n.tags;
    markDirty(); renderAll(); renderProps();
}

async function _addTag(el) {
    const name = String(el.value || '').trim();
    el.value = '';
    const nid = el.dataset.nid;
    if (!name || !nodeById(nid) || isReadOnly()) return;
    await loadTags();
    let tag = findTag(_catalog, name);
    if (!tag) {
        if (!_canEditCatalog()) { _showToast(t('tags.onlyAdmin'), 'warn'); return; }
        const id = uid('tg');
        if (!await _saveTags([..._catalog, { id, name, color: _nextColor() }])) return;
        tag = _catalog.find((x) => x.id === id) || findTag(_catalog, name);
        if (!tag) return;
    }
    const own = (nodeById(nid).tags || []).filter((id) => _catalog.some((x) => x.id === id));
    if (!own.includes(tag.id)) _setNodeTags(nid, [...own, tag.id]);
}

// ── Impostazioni › Tag ────────────────────────────────────────────────
let _newColor = '';
let _renaming = '';
let _coloring = '';

function _swatches(selected, act, tid) {
    return TAG_COLORS.map((c) => `<button type="button" class="tag-swatch${c === selected ? ' active' : ''}" style="--chip:${escapeHTML(c)}" data-act="${escapeHTML(act)}" data-color="${escapeHTML(c)}" data-tid="${escapeHTML(tid)}" aria-label="${escapeHTML(t('tags.color') + ' ' + c)}"></button>`).join('');
}

function _drawTagsPane() {
    const body = document.getElementById('set-tags-body');
    if (!body) return;
    const counts = countByTag(store.state.nodes || [], _catalog);
    const color = _newColor || _nextColor();
    const tool = (act, tid, icon, label, cls) => `<button type="button" class="um-btn ghost tag-tool${cls ? ' danger' : ''}" data-act="${escapeHTML(act)}" data-tid="${escapeHTML(tid)}" title="${escapeHTML(label)}" aria-label="${escapeHTML(label)}"><i class="fas ${escapeHTML(icon)}"></i></button>`;
    const rows = _catalog.map((x) => {
        const n = counts.get(x.id);
        const name = _renaming === x.id
            ? `<input type="text" class="tag-name-input" maxlength="${escapeHTML(MAX_NAME)}" value="${escapeHTML(x.name)}" data-change="tag-rename" data-tid="${escapeHTML(x.id)}">`
            : `<b class="tag-name">${escapeHTML(x.name)}</b>`;
        return `<div class="tag-row" data-tid="${escapeHTML(x.id)}">
            <i class="tag-dot" style="--chip:${escapeHTML(x.color)}"></i>${name}
            ${_coloring === x.id ? `<span class="tag-swatches">${_swatches(x.color, 'tag-recolor', x.id)}</span>` : ''}
            <span class="tag-count">${escapeHTML(n === 1 ? t('tags.used1') : t('tags.used', { n }))}</span>
            ${tool('tag-rename-start', x.id, 'fa-pen', t('tags.rename'))}${tool('tag-color-open', x.id, 'fa-palette', t('tags.color'))}${tool('tag-delete', x.id, 'fa-trash', t('tags.delete'), 'danger')}
        </div>`;
    }).join('');
    body.innerHTML = `<div class="tag-new">
            <input type="text" id="tag-new-name" maxlength="${escapeHTML(MAX_NAME)}" placeholder="${escapeHTML(t('tags.newName'))}" data-keydown="tag-new-key">
            <span class="tag-swatches">${_swatches(color, 'tag-new-color', '')}</span>
            <button type="button" class="um-btn primary" data-act="tag-create"><i class="fas fa-plus"></i> ${escapeHTML(t('tags.create'))}</button>
        </div>
        ${rows || `<p class="set-intro">${escapeHTML(t('tags.empty'))}</p>`}
        <p class="set-intro">${escapeHTML(t('tags.deleteNote'))}</p>`;
    const renaming = body.querySelector('.tag-name-input');
    if (renaming) { renaming.focus(); renaming.select(); }
}

export async function renderTagsPane() {
    _renaming = ''; _coloring = '';
    _drawTagsPane();
    await loadTags(true);
    _drawTagsPane();
}

async function _create() {
    const input = document.getElementById('tag-new-name');
    const name = input ? input.value.trim() : '';
    if (!name) return;
    if (findTag(_catalog, name)) { _showToast(t('tags.exists'), 'warn'); return; }
    if (!await _saveTags([..._catalog, { id: uid('tg'), name, color: _newColor || _nextColor() }])) return;
    _newColor = '';
    _drawTagsPane(); renderAll();
}

async function _update(tid, patch) {
    if (patch.name !== undefined) {
        const other = findTag(_catalog, patch.name);
        if (!patch.name.trim() || (other && other.id !== tid)) { if (other && other.id !== tid) _showToast(t('tags.exists'), 'warn'); _drawTagsPane(); return; }
    }
    await _saveTags(_catalog.map((x) => (x.id === tid ? { ...x, ...patch } : x)));
    _drawTagsPane(); renderAll(); renderProps();
}

function _delete(tid) {
    const tag = _catalog.find((x) => x.id === tid);
    if (!tag) return;
    const n = countByTag(store.state.nodes || [], _catalog).get(tid);
    showConfirm(t('tags.confirmDelete', { name: tag.name, n }), async () => {
        if (!await _saveTags(_catalog.filter((x) => x.id !== tid))) { _drawTagsPane(); return; }
        const holders = (store.state.nodes || []).filter((x) => Array.isArray(x.tags) && x.tags.includes(tid));
        if (holders.length && !isReadOnly()) {
            pushHistory();
            for (const x of holders) { x.tags = x.tags.filter((id) => id !== tid); if (!x.tags.length) delete x.tags; }
            markDirty();
        }
        if (store._nodeFilter && store._nodeFilter.kind === 'tag' && store._nodeFilter.value === tid) store._nodeFilter = null;
        _drawTagsPane(); renderAll(); renderCables(); renderProps();
    });
}

registerClickActions({
    'tag-remove': (el) => { const n = nodeById(el.dataset.nid); if (n) _setNodeTags(el.dataset.nid, (n.tags || []).filter((id) => id !== el.dataset.tid)); },
    'tag-create': () => _create(),
    'tag-new-color': (el) => { _newColor = el.dataset.color; const name = document.getElementById('tag-new-name')?.value || ''; _drawTagsPane(); const i = document.getElementById('tag-new-name'); if (i) i.value = name; },
    'tag-rename-start': (el) => { _renaming = el.dataset.tid; _coloring = ''; _drawTagsPane(); },
    'tag-color-open': (el) => { _coloring = _coloring === el.dataset.tid ? '' : el.dataset.tid; _renaming = ''; _drawTagsPane(); },
    'tag-recolor': (el) => { _coloring = ''; _update(el.dataset.tid, { color: el.dataset.color }); },
    'tag-delete': (el) => _delete(el.dataset.tid),
});
registerChangeActions({
    'tag-add': (el) => _addTag(el),
    'tag-rename': (el) => { const tid = el.dataset.tid; _renaming = ''; _update(tid, { name: el.value }); },
});
registerKeydownActions({
    'tag-new-key': (el, ev) => { if (ev.key === 'Enter') { ev.preventDefault(); _create(); } },
});

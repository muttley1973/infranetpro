// ============================================================
// TIME TRAVEL — la scheda «Cambiamenti» e la scheda «cambiato dopo questo punto»
// ------------------------------------------------------------
// Guardando il passato, l'evidenziazione sulla mappa dice DOVE e' cambiato qualcosa; qui si dice COSA, voce per voce:
//   · la QUARTA scheda del pannello destro (Rack · Proprieta' · Assistente · **Cambiamenti**, `#tab-changes`): c'e' solo mentre si guarda il
//     passato. Elenca nodi, cavi e parametri del progetto (VLAN, subnet, rack, LAG…); ogni riga si apre sui campi cambiati (prima → dopo).
//     Un clic su un campo porta al pannello Proprieta' dell'elemento, con quel campo in vista e un lampo;
//   · la scheda in cima al pannello Proprieta': selezionando un nodo, una porta o un cavo cambiati compaiono i SUOI campi (anche lei cliccabile).
//
// Tutto e' lettura: il confronto e' stato calcolato UNA volta all'ingresso (`tt.marks`, src/app-time-travel.js), qui lo si mostra.
// ⭐ Cio' che un nodo ha solo «imparato» dal Sync (campi vuoti riempiti da una lettura) non e' un cambiamento della rete: sta fuori
// dall'elenco finche' non si spunta «Mostra anche i nodi completati dal Sync» (la scelta si ricorda nel browser).
// ⚠️ Chi disegna il pannello Proprieta' (`_activatePropsTab`) porta da solo su «Proprieta'» quando si seleziona qualcosa: un ridisegno con una
// selezione (la spunta, «Solo cambiamenti») non deve buttare fuori da questa scheda → `keepChangesTab`.
// ============================================================
import { revealInTiles } from './app-props-tiles.js';
import { store } from './store.js';
import { t } from './_bridge.js';
import { escapeHTML } from './app-util.js';
import { renderAll } from './app-render-core.js';
import { selectAndFocusNode, focusNode, ensureNodeRackVisible } from './app-search-zoom-rack.js';
import { TYPES } from './app-types.js';
import { switchRightTab } from './app-props-tabs.js';
import { tmLinkKey } from '../lib/time-machine.js';
import { fieldsHtml, areaHtml, areaTitle, fieldsSummary } from './app-time-detail.js';

const KEY_LEARNED = 'inp-tt-learned';
const $ = (id) => document.getElementById(id);
const _expanded = new Set();     // le righe aperte (si perdono uscendo dal passato)
let _refsList = [];              // i riferimenti dei campi cliccabili nell'elenco ...
let _refsCard = [];              // ... e nella scheda del pannello Proprieta' (si rifanno a ogni disegno)
let _prevTab = 'rack';           // la scheda da cui si e' arrivati, per tornarci

/** La scelta «mostra anche i nodi completati dal Sync», ricordata nel browser (spenta all'inizio). */
export function readLearnedPref() { try { return localStorage.getItem(KEY_LEARNED) === '1'; } catch (_) { return false; } }
function _writeLearnedPref(v) { try { localStorage.setItem(KEY_LEARNED, v ? '1' : '0'); } catch (_) { /* vale fino alla chiusura della scheda */ } }

const _name = (n) => String((n && (n.name || n.id)) || '');
function _nodeOfPort(pid, nodes) {
    const id = String(pid == null ? '' : pid).replace(/-[^-]*$/, '');
    return (nodes || []).find((n) => n && n.id === id) || null;
}
function _cableName(l, nodes) {
    const a = _nodeOfPort(l.src, nodes), b = _nodeOfPort(l.dst, nodes);
    return t('tm.chg.cable', { a: a ? _name(a) : String(l.src || ''), b: b ? _name(b) : String(l.dst || '') });
}

// ── le righe ─────────────────────────────────────────────────────────────────────────────────────────────────────────────
const _KIND_ORDER = { mod: 0, removed: 1, added: 2, learned: 3 };
function _rows(tt) {
    const past = store.state, d = tt.marks.detail, withLearned = !!tt.marks.showLearned;
    const nodes = [], cables = [];
    (tt.nodes.added || []).forEach((n) => nodes.push({ key: 'n+' + n.id, type: 'node', kind: 'added', id: n.id, name: _name(n), fields: [] }));
    Object.keys(d.nodes).forEach((id) => {
        const e = d.nodes[id];
        if (e.kind === 'learned' && !withLearned) return;
        const n = (past.nodes || []).find((x) => x && x.id === id);
        nodes.push({ key: 'n:' + id, type: 'node', kind: e.kind, id, name: _name(n) || id, fields: e.fields });
    });
    ((tt.links && tt.links.added) || []).forEach((l) => cables.push({ key: 'l+' + tmLinkKey(l), type: 'link', kind: 'added', id: tmLinkKey(l), name: _cableName(l, tt.live.nodes), fields: [] }));
    Object.keys(d.links).forEach((k) => {
        const e = d.links[k];
        const l = (past.links || []).find((x) => tmLinkKey(x) === k);
        cables.push({ key: 'l:' + k, type: 'link', kind: e.kind, id: k, name: l ? _cableName(l, past.nodes) : k, fields: e.fields });
    });
    const byKind = (a, b) => (_KIND_ORDER[a.kind] - _KIND_ORDER[b.kind]) || a.name.localeCompare(b.name);
    nodes.sort(byKind); cables.sort(byKind);
    const other = (tt.marks.other || []).map((e, i) => ({ key: 'o:' + i, type: 'other', kind: 'mod', id: String(e.id), name: areaTitle(e), entry: e, fields: e.fields || [] }));
    return { nodes, cables, other };
}

function _rowHtml(r) {
    const open = _expanded.has(r.key), hasBody = r.kind === 'mod' || r.kind === 'learned';
    const sum = r.kind === 'added' ? t('tm.legendAdded') : r.kind === 'removed' ? t('tm.legendRemoved') : fieldsSummary(r.fields);
    const kindTip = r.kind === 'learned' ? t('tm.chg.kindLearned') : '';
    const body = hasBody && open
        ? '<div class="tt-c-body">' + (r.type === 'other' ? areaHtml(r.entry) : fieldsHtml(r.fields, 60, { key: 'l', list: _refsList, base: { type: r.type, id: r.id } })) + '</div>'
        : '';
    const head = '<button type="button" class="tt-c-head" data-tc="toggle" data-key="' + escapeHTML(r.key) + '" aria-expanded="' + (open ? 'true' : 'false') + '"' + (hasBody ? '' : ' tabindex="-1"') + '>' +
        '<i class="fas fa-chevron-right tt-c-chev' + (hasBody ? '' : ' none') + (open ? ' open' : '') + '" aria-hidden="true"></i>' +
        '<span class="tt-c-k ' + r.kind + '" aria-hidden="true"></span>' +
        '<span class="tt-c-name">' + escapeHTML(r.name) + '</span>' +
        '<span class="tt-c-sum"' + (kindTip ? ' title="' + escapeHTML(kindTip) + '"' : '') + '>' + escapeHTML(r.kind === 'learned' ? (kindTip + (sum ? ' · ' + sum : '')) : sum) + '</span></button>';
    const loc = (r.type !== 'other' && r.kind !== 'added')
        ? '<button type="button" class="tt-c-loc" data-tc="locate" data-type="' + r.type + '" data-id="' + escapeHTML(r.id) + '" title="' + escapeHTML(t('tm.chg.locate')) + '" aria-label="' + escapeHTML(t('tm.chg.locate')) + '"><i class="fas fa-crosshairs" aria-hidden="true"></i></button>'
        : '';
    return '<div class="tt-c-row' + (open ? ' open' : '') + '">' + head + loc + body + '</div>';
}
function _sectionHtml(titleKey, rows) {
    if (!rows.length) return '';
    return '<div class="tt-c-sec"><div class="tt-c-sec-h">' + escapeHTML(t(titleKey)) + ' <span class="tm-count">' + rows.length + '</span></div>' + rows.map(_rowHtml).join('') + '</div>';
}

// Quante voci ha l'elenco (il numero sulla scheda): aggiunti, tolti, modificati e parametri. I «completati dal Sync» no: sono fuori.
function _count(tt) {
    const c = tt.marks.counts;
    return (tt.nodes.added || []).length + c.nodesRemoved + c.nodesMod + ((tt.links && tt.links.added) || []).length + c.linksRemoved + c.linksMod + c.other;
}
function _badge(tt) {
    const b = $('changes-tab-badge');
    if (!b) return;
    const n = tt ? _count(tt) : 0;
    b.textContent = n ? String(n) : '';
    b.classList.toggle('show', n > 0);
}

function _draw(tt) {
    const root = $('tt-changes');
    if (!root || !tt || !tt.marks) return;
    _refsList = [];
    const R = _rows(tt), n = tt.marks.counts.nodesLearned || 0;
    const empty = !R.nodes.length && !R.cables.length && !R.other.length;
    root.innerHTML =
        '<div class="tt-c-h"><span class="tt-c-title">' + escapeHTML(t('tm.chg.title')) + '</span><span class="tt-c-when">' + escapeHTML(tt.whenMid || '') + '</span></div>' +
        (n ? '<label class="tt-c-opt" title="' + escapeHTML(t('tm.chg.learnedTip')) + '"><input type="checkbox" id="tt-learned" data-tc="learned"' + (tt.marks.showLearned ? ' checked' : '') + '> <span class="tt-c-k learned" aria-hidden="true"></span>' + escapeHTML(t('tm.chg.learned', { n })) + '</label>' : '') +
        '<div class="tt-c-list">' + (empty ? '<div class="tt-c-empty">' + escapeHTML(t('tm.chg.empty')) + '</div>' : _sectionHtml('tm.chg.nodes', R.nodes) + _sectionHtml('tm.chg.cables', R.cables) + _sectionHtml('tm.chg.other', R.other)) + '</div>';
}

// ── la scheda: c'e' solo nel passato ─────────────────────────────────────────────────────────────────────────────────────
export function isChangesOpen() { return store._rightTab === 'changes'; }
function _syncStripButton() {
    const b = $('tt-list'), on = isChangesOpen();
    if (b) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); }
}
/** Entrando nel passato: la scheda compare (col numero delle voci). Cambiando punto nel tempo si rinfresca. */
export function showChangesTab(tt) {
    const tab = $('tab-changes');
    if (tab) tab.hidden = false;
    _badge(tt);
    if (isChangesOpen()) _draw(tt);
}
/** Dalla frase «Da allora» della striscia: apre la scheda, o torna a quella da cui si era arrivati. */
export function toggleChangesTab() {
    if (isChangesOpen()) { switchRightTab(_prevTab && _prevTab !== 'changes' ? _prevTab : 'rack'); return; }
    _prevTab = store._rightTab || 'rack';
    switchRightTab('changes');
}
/** Uscendo dal passato (o cambiando progetto): la scheda sparisce, e se era in vista si torna a dove si era. */
export function resetChanges() {
    if (isChangesOpen()) switchRightTab(_prevTab && _prevTab !== 'changes' ? _prevTab : 'rack');
    const tab = $('tab-changes');
    if (tab) tab.hidden = true;
    _badge(null);
    const root = $('tt-changes');
    if (root) root.innerHTML = '';
    _expanded.clear(); _refsList = []; _refsCard = [];
    _syncStripButton();
}
/** Un ridisegno con una selezione porta da solo su «Proprieta'»: se si era qui, si torna qui. */
export function keepChangesTab(fn) {
    const was = isChangesOpen();
    fn();
    if (was && !isChangesOpen()) switchRightTab('changes');
}
// `switchRightTab` (src/app-props-tabs.js) avvisa a ogni cambio di scheda: qui si disegna l'elenco quando tocca a lui.
document.addEventListener('inp:right-tab', (ev) => {
    if (ev.detail && ev.detail.tab === 'changes' && store._timeTravel) _draw(store._timeTravel);
    _syncStripButton();
});

// ── mostrare sulla mappa, e andare al campo ──────────────────────────────────────────────────────────────────────────────
function _locate(type, id) {
    const S = store.state;
    if (type === 'node') {
        const n = (S.nodes || []).find((x) => x && x.id === id);
        if (n) keepChangesTab(() => selectAndFocusNode(n));
    } else if (type === 'link') {
        const l = (S.links || []).find((x) => tmLinkKey(x) === id);
        if (l) keepChangesTab(() => _selectLink(l));
    }
}
function _selectLink(l) {
    const S = store.state;
    const sn = _nodeOfPort(l.src, S.nodes), dn = _nodeOfPort(l.dst, S.nodes);
    const rn = (TYPES[sn && sn.type] && TYPES[sn.type].isRack) ? sn : ((TYPES[dn && dn.type] && TYPES[dn.type].isRack) ? dn : null);
    ensureNodeRackVisible(rn);
    store.selType = 'link'; store.selId = l.id;
    renderAll(); focusNode(rn || sn || dn);
}

// Come si chiama il campo nel pannello Proprieta': ogni famiglia di campi ha il suo attributo (nodo e spec: `data-nfield` / `data-field`; porta:
// `data-pfield`; cavo: `data-lprop`; VM: `data-vm-field`). Il campo di una porta o di un cavo che una persona forza ha il suo gemello `…Ovr`.
const _ATTRS = { node: ['data-nfield', 'data-field'], spec: ['data-nfield', 'data-field'], port: ['data-pfield'], link: ['data-lprop'], vm: ['data-vm-field'] };
// Il nome del device e' l'eccezione: l'input «Nome / ID» non porta data-nfield ma il suo gestore (`data-change="floor-id"`).
const _SPECIAL = { 'node.name': ['[data-change="floor-id"]'] };
function _findField(f) {
    const panel = $('props-panel');
    if (!panel || !/^[\w.-]+$/.test(String(f.key))) return null;
    for (const sel of (_SPECIAL[f.scope + '.' + f.key] || [])) { const e = panel.querySelector(sel); if (e) return e; }
    for (const k of [f.key, f.key + 'Ovr']) for (const a of (_ATTRS[f.scope] || [])) {
        const el = panel.querySelector('[' + a + '="' + k + '"]');
        if (el) return el;
    }
    return null;
}
function _reveal(f, tentativi) {
    const panel = $('props-panel');
    if (!panel) return;
    const el = _findField(f);
    if (!el) {
        if (tentativi > 0) { setTimeout(() => _reveal(f, tentativi - 1), 120); return; }
        const card = panel.querySelector('.tt-d-card');     // il campo non ha un controllo nel pannello: almeno si indica la scheda che lo racconta
        if (card) _flash(card);
        return;
    }
    revealInTiles(panel, el);   // la scheda che contiene il campo
    for (let e = el.parentElement; e && e !== panel; e = e.parentElement) if (e.tagName === 'DETAILS' && !e.open) e.open = true;
    if (el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    _flash(el.closest('.prop-group') || el);
}
function _flash(box) {
    box.classList.remove('tt-flash');
    void box.offsetWidth;            // riparte l'animazione anche sullo stesso elemento
    box.classList.add('tt-flash');
    setTimeout(() => box.classList.remove('tt-flash'), 2000);
}
function _goField(ref) {
    const S = store.state, f = ref.f;
    if (ref.type === 'link') {
        const l = (S.links || []).find((x) => tmLinkKey(x) === ref.id);
        if (!l) return;
        _selectLink(l);
    } else {
        const n = (S.nodes || []).find((x) => x && x.id === ref.id);
        if (!n) return;
        if (f.scope === 'port' && f.port) {
            ensureNodeRackVisible(n);
            store.selType = 'port'; store.selId = f.port;
            renderAll(); focusNode(n);
        } else if (f.scope === 'vm' && f.key !== 'vm') {
            const v = (n.vms || []).find((x) => x && (x.name === f.item || x.hostname === f.item || x.id === f.item));
            if (v) { store.selType = 'vm'; store.selId = n.id; store.selVmId = v.id; renderAll(); } else selectAndFocusNode(n);
        } else {
            selectAndFocusNode(n);
        }
    }
    switchRightTab('props');         // il pannello corrispondente: Proprieta' dell'elemento
    // Il pannello si ridisegna ancora un attimo dopo (la selezione fa ridisegnare la pagina, e il disegno e' in parte differito): il lampo
    // su un elemento che sparisce subito non si vedrebbe. Si cerca il campo a ridisegno concluso.
    setTimeout(() => _reveal(f, 2), 150);
}

// ── ascoltatori (un solo punto, su `document`: la scheda e il pannello Proprieta' si ridisegnano di continuo) ─────────────────────
function _refOf(el) {
    const g = el.getAttribute('data-go') || '';
    const i = Number(g.slice(1));
    return (g.charAt(0) === 'l' ? _refsList : _refsCard)[i] || null;
}
document.addEventListener('click', (ev) => {
    const el = ev.target && ev.target.closest ? ev.target : null;
    if (!el) return;
    const row = el.closest('.tt-d-row.go');
    if (row) { const r = _refOf(row); if (r) _goField(r); return; }
    const b = el.closest('#tt-changes [data-tc]');
    if (!b) return;
    const a = b.dataset.tc;
    if (a === 'toggle') { const k = b.dataset.key; if (_expanded.has(k)) _expanded.delete(k); else _expanded.add(k); _draw(store._timeTravel); }
    else if (a === 'locate') _locate(b.dataset.type, b.dataset.id);
});
document.addEventListener('change', (ev) => {
    const c = ev.target;
    if (!c || !c.dataset || c.dataset.tc !== 'learned' || !c.closest || !c.closest('#tt-changes')) return;
    const tt = store._timeTravel;
    if (!tt) return;
    tt.marks.showLearned = !!c.checked;
    _writeLearnedPref(c.checked);
    keepChangesTab(() => renderAll());
    _draw(tt);
});
document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    const row = ev.target && ev.target.closest ? ev.target.closest('.tt-d-row.go') : null;
    if (!row) return;
    ev.preventDefault();
    const r = _refOf(row);
    if (r) _goField(r);
});

// ── la scheda nel pannello proprieta' ────────────────────────────────────────────────────────────────────────────────────
// Cosa e' cambiato dell'elemento SELEZIONATO. Un nodo mostra anche i campi delle sue porte; una porta solo i suoi; un cavo i suoi.
function _selectionEntry(tt) {
    const d = tt.marks.detail, selType = store.selType, selId = store.selId;
    if (!selId) return null;
    if (selType === 'node') return d.nodes[selId] ? { e: d.nodes[selId], base: { type: 'node', id: selId } } : null;
    if (selType === 'port') {
        const nid = String(selId).replace(/-[^-]*$/, ''), e = d.nodes[nid];
        if (!e) return null;
        const fields = e.fields.filter((f) => f.port === selId);
        return fields.length ? { e: { kind: 'mod', fields }, base: { type: 'node', id: nid } } : null;
    }
    if (selType === 'link') {
        const l = (store.state.links || []).find((x) => x && x.id === selId), k = l && tmLinkKey(l);
        return k && d.links[k] ? { e: d.links[k], base: { type: 'link', id: k } } : null;
    }
    return null;
}
function _injectCard() {
    const tt = store._timeTravel, panel = $('props-panel');
    if (!panel) return;
    const old = panel.querySelector('.tt-d-card');
    if (old) old.remove();
    _refsCard = [];
    if (!tt || !tt.marks) return;
    const s = _selectionEntry(tt);
    if (!s) return;
    const body = s.e.kind === 'removed'
        ? '<div class="tt-d-plain">' + escapeHTML(t('tm.legendRemoved')) + '</div>'
        : fieldsHtml(s.e.fields, 40, { key: 'c', list: _refsCard, base: s.base });
    const html = '<div class="tt-d-card"><div class="tt-d-card-h"><i class="fas fa-clock-rotate-left" aria-hidden="true"></i> ' + escapeHTML(t('tm.chg.card')) + '</div>' + body + '</div>';
    const head = panel.querySelector('.props-selected-title');
    if (head) head.insertAdjacentHTML('afterend', html); else panel.insertAdjacentHTML('afterbegin', html);
}
// `renderProps` (src/app-properties.js) avvisa a fine disegno SOLO quando si guarda il passato: nessun costo nel resto del tempo.
document.addEventListener('inp:props-rendered', _injectCard);

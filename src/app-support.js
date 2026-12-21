// ============================================================
// CHI CHIAMARE — il riquadro nella scheda dell'apparato e la pagina da appendere vicino all'armadio  [modulo ESM]
// ============================================================
// Il calcolo sta in lib/support.js. Qui: i fornitori del progetto (`state.suppliers`: nome, telefono, orari — scritti UNA volta), la scelta sull'apparato
// (`supplierId`, `contractRef`: campi suoi, passano da `update-n`), e la pagina. Tutto dichiarato: niente si riempie da solo.
// ============================================================
import { t } from './_bridge.js';
import { store } from './store.js';
import { escapeHTML, uid } from './app-util.js';
import { registerClickActions, registerChangeActions, registerKeydownActions } from './app-delegation.js';
import { markDirty, pushHistory, nodeById } from './app.js';
import { renderProps } from './app-properties.js';
import { showConfirm } from './app-core.js';
import { isReadOnly } from './app-viewer-lock.js';
import { orgContextLoad, orgUplinksOfProject } from './app-org-context.js';
import { MAX_SUPPLIERS, MAX_NAME, MAX_PHONE, MAX_HOURS, MAX_CONTRACT, normalizeSuppliers, supplierOf, dialHref, daysUntil, supportSheet } from '../lib/support.js';

const _suppliers = () => normalizeSuppliers(store.state && store.state.suppliers);
const _fmtDate = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || '')); return m ? `${m[3]}/${m[2]}/${m[1]}` : ''; };

/** «scade tra 24 giorni» / «scaduta da 20 giorni» / «scade il 31/03/2027». */
function _untilWords(days, iso) {
    if (days == null) return '';
    if (days < 0) return t('support.expired', { n: -days });
    if (days <= 60) return t('support.soon', { n: days });
    return t('support.until', { date: _fmtDate(iso) });
}

// ── Il riquadro nella scheda ──────────────────────────────────────────
export function supportSectionHtml(n) {
    const all = _suppliers();
    const sup = supplierOf(all, n);
    const edit = !isReadOnly();
    const days = daysUntil(n.warrantyUntil);
    const opts = [`<option value="">${escapeHTML(t('support.none'))}</option>`]
        .concat(all.map((s) => `<option value="${escapeHTML(s.id)}"${sup && sup.id === s.id ? ' selected' : ''}>${escapeHTML(s.name)}</option>`)).join('');
    const field = (label, key, value, max) => `<div class="prop-group"><label>${escapeHTML(label)}</label><input value="${escapeHTML(value)}" maxlength="${escapeHTML(max)}" data-change="support-field" data-sid="${escapeHTML(sup ? sup.id : '')}" data-sfield="${escapeHTML(key)}"></div>`;
    const href = sup ? dialHref(sup.phone) : '';
    const body = `<div class="props-collapsible-body">
        <div class="prop-group"><label>${escapeHTML(t('support.supplier'))}</label><select data-change="update-n" data-nfield="supplierId" data-ncoerce="stropt" data-no-manual="1">${opts}</select></div>
        ${sup ? `<div class="prop-grid2">${field(t('support.name'), 'name', sup.name, MAX_NAME)}${field(t('support.phone'), 'phone', sup.phone, MAX_PHONE)}</div>
        ${field(t('support.hours'), 'hours', sup.hours, MAX_HOURS)}
        ${href ? `<a class="sup-call" href="${escapeHTML(href)}"><i class="fas fa-phone"></i> ${escapeHTML(t('support.call'))} ${escapeHTML(sup.phone)}</a>` : ''}
        <div class="prop-group"><label>${escapeHTML(t('support.contract'))}</label><input value="${escapeHTML(n.contractRef || '')}" maxlength="${escapeHTML(MAX_CONTRACT)}" data-change="update-n" data-nfield="contractRef" data-ncoerce="stropt"></div>
        <div class="prop-hint">${escapeHTML(days == null ? t('support.untilHint') : _untilWords(days, n.warrantyUntil))}</div>
        ${edit ? `<button type="button" class="toolbar-btn row-btn sup-del" data-act="support-delete" data-sid="${escapeHTML(sup.id)}"><i class="fas fa-trash"></i> ${escapeHTML(t('support.delete'))}</button>` : ''}` : ''}
        ${edit && all.length < MAX_SUPPLIERS ? `<div class="prop-group sup-new"><label>${escapeHTML(t('support.new'))}</label><div class="sup-new-row"><input id="support-new-name" maxlength="${escapeHTML(MAX_NAME)}" placeholder="${escapeHTML(t('support.newPh'))}" data-keydown="support-new-key"><button type="button" class="toolbar-btn" data-act="support-add"><i class="fas fa-plus"></i> ${escapeHTML(t('support.add'))}</button></div></div>` : ''}
        <button type="button" class="toolbar-btn row-btn" data-act="support-sheet-open"><i class="fas fa-print"></i> ${escapeHTML(t('support.open'))}</button>
    </div>`;
    const preview = sup ? `<span class="props-collapsible-preview clip">${escapeHTML(sup.name)}</span>` : `<span class="props-collapsible-preview muted">${escapeHTML(t('common.empty'))}</span>`;
    // I dati del riquadro chiuso stanno sulla sezione: li legge src/app-props-tiles.js (testo, mai HTML).
    return `<details class="props-collapsible props-secondary" data-toggle="props-section" data-section="support"`
        + ` data-sup-name="${escapeHTML(sup ? sup.name : '')}" data-sup-phone="${escapeHTML(sup ? sup.phone : '')}" data-sup-contract="${escapeHTML(n.contractRef || '')}"`
        + ` data-sup-until="${escapeHTML(days == null ? '' : _untilWords(days, n.warrantyUntil))}" data-sup-warn="${escapeHTML(days != null && days <= 60 ? '1' : '')}">`
        + `<summary class="props-collapsible-head"><span><i class="fas fa-phone-volume"></i> ${escapeHTML(t('support.title'))}</span>${preview}<i class="fas fa-chevron-down props-collapsible-chevron"></i></summary>${body}</details>`;
}

// ── Cosa si fa ────────────────────────────────────────────────────────
function _add() {
    if (isReadOnly()) return;
    const input = document.getElementById('support-new-name');
    const name = String((input && input.value) || '').trim();
    if (!name) { if (input) input.focus(); return; }
    const n = nodeById(store.selId);
    const list = _suppliers();
    const dup = list.find((s) => s.name.toLowerCase() === name.toLowerCase());
    pushHistory();
    let id;
    if (dup) id = dup.id;     // lo stesso nome e' lo stesso fornitore: non se ne fa un secondo
    else {
        id = uid('sup');
        const made = normalizeSuppliers([{ id, name }])[0];
        if (!made) return;
        store.state.suppliers = [...list, made];
    }
    if (n) n.supplierId = id;
    markDirty(); renderProps();
}

function _setField(el) {
    if (isReadOnly()) return;
    const list = _suppliers();
    const s = list.find((x) => x.id === el.dataset.sid);
    const key = el.dataset.sfield;
    if (!s || !['name', 'phone', 'hours'].includes(key)) return;
    const next = normalizeSuppliers([{ ...s, [key]: el.value }])[0];
    if (!next) { renderProps(); return; }       // il nome non si svuota: senza nome non c'e' nessuno da chiamare
    pushHistory();
    store.state.suppliers = list.map((x) => (x.id === s.id ? next : x));
    markDirty(); renderProps();
}

function _delete(sid) {
    const s = _suppliers().find((x) => x.id === sid);
    if (!s) return;
    const holders = (store.state.nodes || []).filter((x) => x.supplierId === sid);
    showConfirm(t('support.confirmDelete', { name: s.name, n: holders.length }), () => {
        pushHistory();
        store.state.suppliers = _suppliers().filter((x) => x.id !== sid);
        for (const x of holders) { delete x.supplierId; delete x.contractRef; }
        markDirty(); renderProps();
    });
}

// ── La pagina da stampare ─────────────────────────────────────────────
function _row(d) {
    const until = d.expired || d.soon || d.daysLeft != null ? _untilWords(d.daysLeft, d.warrantyUntil) : '';
    return `<div class="sup-dev"><b>${escapeHTML(d.name)}</b><span class="sup-where">${escapeHTML(d.where || t('support.floor'))}</span><span>${escapeHTML(d.contractRef)}</span>`
        + `<span class="sup-until${d.expired || d.soon ? ' warn' : ''}">${escapeHTML(until)}</span></div>`;
}

function _sheetHtml(sheet) {
    const groups = sheet.groups.map((g) => {
        const href = dialHref(g.supplier.phone);
        const phone = href ? `<a href="${escapeHTML(href)}">${escapeHTML(g.supplier.phone)}</a>` : escapeHTML(g.supplier.phone);
        return `<section class="sup-group"><header class="sup-gh"><div><div class="sup-gn">${escapeHTML(g.supplier.name)}</div><div class="sup-gs">${escapeHTML(g.supplier.hours)}</div></div>`
            + `<div class="sup-gp"><i class="fas fa-phone"></i> ${phone}</div></header>${g.devices.map(_row).join('')}</section>`;
    });
    const lines = sheet.lines.map((l) => `<section class="sup-group"><header class="sup-gh"><div><div class="sup-gn">${escapeHTML(l.provider || t('support.line'))} — ${escapeHTML(t('support.line'))}</div>`
        + `<div class="sup-gs">${escapeHTML(l.circuitId ? t('support.circuit', { id: l.circuitId }) : '')}</div></div><div class="sup-gp">${escapeHTML(l.supportRef)}</div></header></section>`);
    const unused = sheet.unused.length ? `<div class="sup-note">${escapeHTML(t('support.unused', { names: sheet.unused.map((s) => s.name).join(', ') }))}</div>` : '';
    const un = sheet.uncovered;
    const uncovered = un.total ? `<div class="sup-none"><i class="fas fa-triangle-exclamation"></i> <b>${escapeHTML(t('support.uncovered'))}</b> ${escapeHTML(un.shown.join(', '))}${un.more ? ' ' + escapeHTML(t('support.more', { n: un.more })) : ''}</div>` : '';
    const empty = !groups.length && !lines.length ? `<div class="drift-allok" style="background:none;border-color:var(--hairline);color:var(--text-muted)">${escapeHTML(t('support.empty'))}</div>` : '';
    return empty + lines.join('') + groups.join('') + unused + uncovered;
}

function _overlay() {
    let ov = document.getElementById('support-overlay');
    if (!ov) {
        ov = document.createElement('div');
        ov.id = 'support-overlay';
        ov.className = 'drift-overlay';
        ov.innerHTML = `<div class="drift-modal sup-modal"><div class="drift-head"><span><i class="fas fa-phone-volume"></i> ${escapeHTML(t('support.title'))}</span><span class="sup-actions no-print">`
            + `<button type="button" class="toolbar-btn" data-act="support-sheet-print"><i class="fas fa-print"></i> ${escapeHTML(t('support.print'))}</button>`
            + `<button type="button" class="toolbar-btn" data-act="support-sheet-close" aria-label="${escapeHTML(t('common.close'))}"><i class="fas fa-times"></i></button></span></div>`
            + `<div class="drift-body"><div class="drift-summary">${escapeHTML(t('support.sheetHint'))}</div><div id="support-body"></div></div></div>`;
        document.body.appendChild(ov);
        ov.addEventListener('mousedown', (e) => { if (e.target === ov) _close(); });
        window.addEventListener('afterprint', () => document.body.classList.remove('sup-printing'));
    }
    return ov;
}
function _close() { const ov = document.getElementById('support-overlay'); if (ov) ov.style.display = 'none'; }

export async function openSupportSheet() {
    const ov = _overlay();
    ov.style.display = 'flex';
    const body = document.getElementById('support-body');
    await orgContextLoad();
    body.innerHTML = _sheetHtml(supportSheet(store.state, orgUplinksOfProject(store.currentProjectId)));
}

registerClickActions({
    'support-add': () => _add(),
    'support-delete': (el) => _delete(el.dataset.sid),
    'support-sheet-open': () => openSupportSheet(),
    'support-sheet-close': () => _close(),
    'support-sheet-print': () => { document.body.classList.add('sup-printing'); window.print(); },
});
registerChangeActions({
    'support-field': (el) => _setField(el),
});
registerKeydownActions({
    'support-new-key': (el, ev) => { if (ev.key === 'Enter') { ev.preventDefault(); _add(); } },
});

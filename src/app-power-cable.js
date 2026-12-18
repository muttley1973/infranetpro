// ============================================================
// IL CAVO DI ALIMENTAZIONE — la scheda al clic, i dati del cavo e «Ripristina»
// ============================================================
// Il cavo che va da una presa di un PDU (o di un UPS) all'ingresso di un apparato è un oggetto, come un cavo di rete: un clic sul
// cavo disegnato sul retro apre questa scheda con i due capi, il tipo, la lunghezza, il colore e la nota.
// Le regole stanno in lib/power-cable.js (pure). Qui ci sono la scheda e la scrittura:
//   · il collegamento «vivo» sta SULLA PRESA (`connectionOvr`) e la scheda lo legge da lì: non c'è una seconda copia;
//   · i dati del cavo sono scritti dalla persona in `state.powerCables`, e il record nasce solo alla prima scrittura;
//   · «Ripristina» rimette SULLA PRESA la coppia registrata, e non tocca altro.
import { t } from './_bridge.js';
import { store } from './store.js';
import { nodeById, markDirty, getNodeDisplayName, _showToast } from './app.js';
import { pushHistory } from './app-history.js';
import { renderAll } from './app-render-core.js';
import { renderProps, _buildPropsHeader, _propsToggleButtonsHtml } from './app-properties.js';
import { isReadOnly } from './app-viewer-lock.js';
import { escapeHTML } from './app-util.js';
import { registerClickActions, registerChangeActions } from './app-delegation.js';
import { selectAndFocusNode } from './app-search-zoom-rack.js';
import { pduOutletSource } from '../lib/pdu-layout.js';
import { buildPowerCableReport, CSV_FIELDS, csvRow, labelLines } from '../lib/power-cable-report.js';
import { closeImpExpMenu } from './app-auth.js';
import { exportFileStem } from './app-power-cable-labels.js';
import { CABLE_COLORS, cableEntry, cableAtOutlet, setCableField, restorePatch } from '../lib/power-cable.js';

// Tipi di cavo che si leggono più spesso (IEC 60320): solo SUGGERIMENTI per il campo libero, mai un valore messo al posto della persona.
const TYPE_HINTS = ['C13–C14', 'C19–C20', 'C13–C20', 'C19–C14'];

const _outletText = (c) => (/^P\d+$/i.test(c.outletLabel || '') || !c.outletLabel) ? t('pcab.outletN', { n: c.outletNo }) : c.outletLabel;
const _inletText = (c) => c.inletLabel ? c.inletLabel : t('pcab.inletN', { n: c.inletNo });
// Un nome registrato («P3», «PSU1»): «P3» si legge «presa 3», gli altri restano come la persona li ha scritti.
const _labelText = (label) => { const m = /^P(\d+)$/i.exec(String(label || '')); return m ? t('pcab.outletN', { n: m[1] }) : (String(label || '') || '—'); };
// Il connettore come lo si legge («C14 (IEC 60320)»): la parola del vocabolario, o lo slug se non c'e'.
const _typeText = (prefix, slug) => { if(!slug) return ''; const k = prefix + slug; const x = t(k); return x === k ? slug : x; };
const _holder = (c) => c.holderName || c.holderId;
const _device = (c) => c.nodeName || c.nodeId;

/** «PDU-A · presa 3» a capo «→ SRV-01 · ingresso 1»: il testo che si legge dai due capi (la stessa riga dell'etichetta). */
export function cableLabelLines(c){
    // la stessa composizione di PDF, CSV ed etichette: una regola sola (lib/power-cable-report.js)
    return labelLines({ holderName: _holder(c), outletLabel: c.outletLabel, outletNo: c.outletNo, deviceName: _device(c), inletLabel: c.inletLabel, inletNo: c.inletNo }, _words());
}

/** Apre la scheda del cavo che parte da una presa. @returns {boolean} false se non c'è un cavo. */
export function openPowerCableAt(holderId, outletIndex){
    const c = cableAtOutlet(store.state, holderId, outletIndex);
    if(!c) return false;
    store.dragNode = null;
    store.selType = 'power-cable';
    store.selId = c.id;
    store._propsExplicit = true;
    if(typeof switchRightTab === 'function') switchRightTab('props');
    renderAll();
    renderProps();
    return true;
}

const _nodeLabel = (id) => { const n = nodeById(id); return n ? (getNodeDisplayName(n) || n.name || n.id) : String(id); };

function _endHtml(label, pillText, name, extra, nodeId, ok){
    const go = ok && nodeId != null ? `<button type="button" class="pcab-go" data-act="power-cable-goto" data-nid="${escapeHTML(nodeId)}">${escapeHTML(t('pcab.open'))}</button>` : '';
    return `<div class="prop-group"><label>${escapeHTML(label)}</label>
        <div class="pcab-end"><span class="pcab-pill">${escapeHTML(pillText)}</span><b>${escapeHTML(name)}</b>${extra ? `<small>${escapeHTML(extra)}</small>` : ''}${go}</div></div>`;
}

function _stateHtml(c, ro){
    if(c.status === 'ok') return '';
    const holder = _holder(c), outlet = _outletText(c);
    let msg;
    if(c.status === 'moved') msg = t('pcab.moved', { outlet, holder, device: _device(c) });
    else if(c.status === 'unplugged') msg = t('pcab.unplugged', { outlet, holder });
    else msg = t('pcab.gone');
    const registered = `${_nodeLabel(c.record.a.nodeId)} · ${_labelText(c.record.a.label)} → ${_nodeLabel(c.record.b.nodeId)} · ${_labelText(c.record.b.label)}`;
    return `<div class="pcab-warn"><i class="fas fa-triangle-exclamation"></i> ${escapeHTML(msg)}</div>
        <div class="prop-group"><label>${escapeHTML(t('pcab.registered'))}</label><div class="pcab-end"><span>${escapeHTML(registered)}</span></div></div>
        ${c.status === 'moved' ? `<div class="prop-group"><label>${escapeHTML(t('pcab.nowOnOutlet'))}</label><div class="pcab-end pcab-end-warn"><b>${escapeHTML(cableLabelLines(c).join(' '))}</b></div></div>` : ''}
        ${(c.status !== 'gone' && !ro) ? `<button type="button" class="toolbar-btn row-btn" data-act="power-cable-restore" data-cid="${escapeHTML(c.id)}"><i class="fas fa-rotate-left"></i> ${escapeHTML(t('pcab.restore'))}</button><div class="pcab-hint">${escapeHTML(t('pcab.restoreHint'))}</div>` : ''}`;
}

/** La scheda del cavo (selType === 'power-cable'). */
export function _renderPowerCableProps(panel){
    const c = cableEntry(store.state, store.selId);
    if(!c){
        panel.innerHTML = `<div class="pdu-port-model-note"><i class="fas fa-circle-exclamation"></i> ${escapeHTML(t('pcab.notFound'))}</div>`;
        return;
    }
    const ro = isReadOnly();
    const rec = c.record || {};
    const dis = ro ? ' disabled' : '';
    const lines = cableLabelLines(c);
    const colorOpts = ['<option value="">—</option>'].concat(CABLE_COLORS.map((k) => `<option value="${escapeHTML(k)}"${rec.color === k ? ' selected' : ''}>${escapeHTML(t('pcab.color.' + k))}</option>`)).join('');
    const live = c.live;
    panel.innerHTML = `
        ${_buildPropsHeader(t('pcab.title'), lines.join(' '), 'fa-plug', `<span class="props-toggles">${_propsToggleButtonsHtml({ reset: true })}</span>`)}
        ${_stateHtml(c, ro)}
        ${_endHtml(t('pcab.endA'), _outletText(c), _holder(c), _typeText('pdu.outlet.', c.outletType), c.holderId, c.outletIndex >= 0)}
        ${_endHtml(t('pcab.endB'), _inletText(c), _device(c), _typeText('pwi.type.', c.inletType), c.nodeId, c.inletIndex >= 0 || !live)}
        <div class="prop-group"><label>${escapeHTML(t('pcab.type'))}</label>
            <input type="text" list="pcab-types" maxlength="40" value="${escapeHTML(rec.type || '')}" placeholder="${escapeHTML(t('pcab.typePh'))}" data-change="power-cable-field" data-cid="${escapeHTML(c.id)}" data-pcfield="type"${dis}>
            <datalist id="pcab-types">${TYPE_HINTS.map((x) => `<option value="${escapeHTML(x)}"></option>`).join('')}</datalist></div>
        <div class="prop-row2">
            <div class="prop-group"><label>${escapeHTML(t('pcab.length'))}</label>
                <input type="text" inputmode="decimal" value="${rec.lengthM != null ? escapeHTML(String(rec.lengthM).replace('.', ',')) : ''}" placeholder="1,5" data-change="power-cable-field" data-cid="${escapeHTML(c.id)}" data-pcfield="lengthM"${dis}></div>
            <div class="prop-group"><label>${escapeHTML(t('pcab.color'))}</label>
                <select data-change="power-cable-field" data-cid="${escapeHTML(c.id)}" data-pcfield="color"${dis}>${colorOpts}</select></div>
        </div>
        <div class="prop-group"><label>${escapeHTML(t('pcab.note'))}</label>
            <input type="text" maxlength="200" value="${escapeHTML(rec.note || '')}" placeholder="${escapeHTML(t('pcab.notePh'))}" data-change="power-cable-field" data-cid="${escapeHTML(c.id)}" data-pcfield="note"${dis}></div>
        <div class="prop-group"><label>${escapeHTML(t('pcab.label'))}</label>
            <div class="pcab-label"><div>${escapeHTML(lines[0])}</div><div>${escapeHTML(lines[1])}</div></div></div>
        <button type="button" class="toolbar-btn row-btn" data-act="power-cable-labels" data-cid="${escapeHTML(c.id)}"><i class="fas fa-tags"></i> ${escapeHTML(t('pcab.printLabel'))}</button>
        ${c.record ? '' : `<div class="pcab-hint">${escapeHTML(t('pcab.noRecord'))}</div>`}`;
}

function _write(cid, fn){
    if(isReadOnly()) return;
    const c = cableEntry(store.state, cid);
    if(!c) return;
    pushHistory();
    const res = fn(c);
    if(res === false){ renderProps(); return; }
    markDirty();
    renderAll();
    renderProps();
}

function setField(cid, field, value){
    _write(cid, (c) => {
        const rec = setCableField(store.state, c, field, value);
        if(!rec){
            if(c.inletIndex < 0 && c.live) _showToast(t('pcab.noInlet'), 'warn'); else _showToast(t('pcab.badValue'), 'warn');
            return false;
        }
        store.selId = rec.id;   // il cavo ha ora il suo record: la selezione lo segue
        return true;
    });
}

function restore(cid){
    _write(cid, (c) => {
        const patch = restorePatch(store.state, c);
        if(!patch.ok){ _showToast(t('pcab.why.' + patch.reason), patch.reason === 'already' ? 'ok' : 'warn'); return false; }
        const holder = nodeById(patch.holderId);
        const outlet = holder ? pduOutletSource(holder)[patch.outletIndex] : null;
        if(!outlet) return false;
        outlet.connectionOvr = Object.assign({}, outlet.connectionOvr || {}, patch.connectionOvr);   // il collegamento sta SULLA PRESA
        _showToast(t('pcab.restored'), 'ok');
        return true;
    });
}

function goto(nodeId){
    const n = nodeById(nodeId);
    if(n) selectAndFocusNode(n);
}

// Le parole «presa 3» / «ingresso 1» come le dice il dizionario della lingua attiva (le stesse del PDF e della scheda).
function _words(){
    return { outlet: (n) => t('pcab.outletN', { n }), inlet: (n) => t('pcab.inletN', { n }) };
}

// Una cella del CSV: sempre fra virgolette, le virgolette raddoppiate (come l'export etichette).
function _csvCell(v){ return '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"'; }

/** Il CSV dei cavi di alimentazione: una riga per cavo, la stessa che vede il PDF (lib/power-cable-report.js). */
export function powerCablesCsv(state){
    const report = buildPowerCableReport(state);
    const w = _words();
    const head = CSV_FIELDS.map((f) => _csvCell(t('pcab.csv.' + f)));
    const lines = report.rows.map((r) => {
        const row = csvRow(r, w);
        row.status = t('pcab.csvStatus.' + r.status);
        row.color = r.color ? t('pcab.color.' + r.color) : '';
        return CSV_FIELDS.map((f) => _csvCell(row[f])).join(',');
    });
    return { csv: '\uFEFF' + [head.join(',')].concat(lines).join('\r\n'), count: report.rows.length };
}

function exportCsv(){
    closeImpExpMenu();
    const { csv, count } = powerCablesCsv(store.state);
    if(!count){ _showToast(t('pcab.csvEmpty'), 'warn'); return; }
    const stem = exportFileStem();
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = stem + '_power_cables.csv';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

registerClickActions({
    'export-power-cables-csv': () => exportCsv(),
    'power-cable-restore': (el) => restore(el.dataset.cid),
    'power-cable-goto': (el) => goto(el.dataset.nid),
});
registerChangeActions({
    'power-cable-field': (el) => setField(el.dataset.cid, el.dataset.pcfield, el.value),
});

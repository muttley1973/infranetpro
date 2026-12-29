// ============================================================
// ETICHETTE DEI CAVI DI ALIMENTAZIONE — la finestra che le prepara e le scarica (CSV, PDF Avery / Dymo / griglia).
//
// UNA etichetta per cavo, su due righe — «PDU-A · presa 3» e «→ SRV-01 · ingresso 1» — le stesse che legge la scheda del cavo.
// I DATI li compone `lib/cable-labels.js` (`buildPowerCableLabelRows`, `powerCableLabelCsv`): una sola regola per CSV e PDF; il PDF lo
// disegna lo stesso `server/label-sheet.js` delle etichette di rete (`POST /api/export-labels-pdf`). Qui c'è solo la finestra.
// NON ha una finestra sua: è la scheda «Cavi di alimentazione» della finestra «Esporta etichette» (export.js + netmapper.html), che
// condivide con la scheda «Cavi di rete» il formato, la griglia generica, l'anteprima e il suggerimento. Si apre su questa scheda dalla
// scheda del cavo («Stampa etichetta», quel cavo) o dalla scheda stessa (tutti i cavi); il «registro completo dei cavi» (la vecchia voce
// «Cavi di alimentazione (CSV)» del menu) è un formato in più, solo qui. Esportare non scrive nel progetto.
// ============================================================
import { csvSafe } from '../lib/csv-safe.js';   // una cella che il foglio di calcolo non esegue
import { t } from './_bridge.js';
import { store } from './store.js';
import { _showToast } from './app.js';
import { escapeHTML } from './app-util.js';
import { registerClickActions, registerChangeActions, registerInputActions } from './app-delegation.js';
import { expose } from './_bridge.js';
import { openQr, rackCount, syncQrRow, syncRackTab, goRack, qrCableOn, qrErrorText } from './app-qr-labels.js';   // il QR: casella sui cavi, scheda «Rack»
import { powerCablesCsv } from './app-power-cable.js';
import { buildPowerCableReport } from '../lib/power-cable-report.js';
import { buildPowerCableLabelRows, powerCableLabelCsv, MAX_COPIES } from '../lib/cable-labels.js';

const OVERLAY_ID = 'label-export-overlay';   // la finestra «Esporta etichette», una sola per rete e alimentazione

// Formati, con la dimensione nominale (mm) per l'anteprima: le stesse etichette dell'esportazione di rete.
const FORMATS = [
    { v: 'csv',          dim: null },
    { v: 'avery-l7651',  dim: [38.1, 21.2] },
    { v: 'avery-22806',  dim: [38.1, 38.1] },
    { v: 'dymo-99010',   dim: [89, 28] },
    { v: 'dymo-11353',   dim: [25, 13] },
    { v: 'generic-grid', dim: [48, 25] },
];
// I campi in più (solo se scritti dalla persona): chiave del foglio → parola.
const EXTRA = [['tipo_cavo', 'pcab.type'], ['lunghezza', 'pcab.length'], ['colore', 'pcab.color'], ['note', 'pcab.note']];

let _cid = null;      // null = tutti i cavi
let _target = 'net';  // la scheda aperta: 'net' (cavi di rete), 'power' (cavi di alimentazione) o 'rack' (i QR degli armadi)

/** Il nome del file: il progetto aperto, ripulito (le stesse regole dell'esportazione etichette di rete). */
export function exportFileStem(){
    const sel = document.getElementById('project-select');
    const nome = (sel && sel.selectedOptions && sel.selectedOptions[0] && String(sel.selectedOptions[0].textContent || '').trim()) || 'infranet';
    return nome.replace(/[^a-z0-9_-]/gi, '_').replace(/_{2,}/g, '_').replace(/^_+|_+$/g, '') || 'infranet';
}

const _words = () => ({ outlet: (n) => t('pcab.outletN', { n }), inlet: (n) => t('pcab.inletN', { n }) });

const _powerRows = () => buildPowerCableReport(store.state).rows;
// Il numero sulla scheda conta i cavi che si possono etichettare, Dedotti compresi: la scheda non si spegne se ci sono solo quelli.
const _netRows = () => (typeof window._cableLabelRows === 'function' ? window._cableLabelRows({ all: true }) : []);

function _rows(){
    const all = _powerRows();
    const one = _cid && document.querySelector('#' + OVERLAY_ID + ' [name="pcab-lbl-scope"]:checked');
    return one && one.value === 'one' ? all.filter((r) => r.id === _cid) : all;
}

function _el(sel){ return document.querySelector('#' + OVERLAY_ID + ' ' + sel); }
function _fields(){ return EXTRA.filter(([k]) => { const c = _el('[data-pcab-field="' + k + '"]'); return c && c.checked; }).map(([k]) => k); }
function _copies(){ const c = _el('[data-pcab-copies]'); const v = Math.floor(Number(c && c.value)); return Number.isFinite(v) ? Math.min(MAX_COPIES, Math.max(1, v)) : 1; }
function _format(){ const s = _el('#lblexp-format'); return s ? s.value : 'csv'; }
const _show = (el, on, display) => { if(el) el.style.display = on ? (display || '') : 'none'; };

// ── La scheda: contare, scegliere, disegnare ────────────────────────────────────────────────────────
function _counts(){
    const nNet = _netRows().length, nPow = _powerRows().length;
    const set = (id, n) => { const e = _el('#' + id); if(e) e.textContent = n ? String(n) : t('lbl.noCables'); };
    set('lblexp-n-net', nNet); set('lblexp-n-power', nPow);
    const nRack = rackCount();
    const r = _el('#lblexp-n-rack'); if(r) r.textContent = nRack ? String(nRack) : t('lbl.noRacks');
    return { nNet, nPow, nRack };
}

// La scelta «solo questo cavo / tutti» si offre solo dalla scheda di un cavo (e solo sulla scheda alimentazione).
function _buildScope(total){
    const box = _el('#lblexp-scope');
    if(!box) return;
    if(_target !== 'power' || !_cid){ box.innerHTML = ''; _show(box, false); return; }
    const keep = box.querySelector('[name="pcab-lbl-scope"]:checked');
    const val = keep ? keep.value : 'one';
    box.innerHTML = `<label><input type="radio" name="pcab-lbl-scope" value="one"${val === 'one' ? ' checked' : ''} data-change="lblexp-update"> ${escapeHTML(t('pcab.lbl.scopeOne'))}</label>
        <label><input type="radio" name="pcab-lbl-scope" value="all"${val === 'all' ? ' checked' : ''} data-change="lblexp-update"> ${escapeHTML(t('pcab.lbl.scopeAll', { n: total }))}</label>`;
    _show(box, true, 'flex');
}

// Una etichetta d'esempio, nel rapporto d'aspetto del formato: ciò che sta per uscire, non un disegno finto.
function _preview(){
    const box = _el('#lblexp-preview');
    const hint = _el('#lblexp-hint');
    if(!box) return;
    const rows = _rows();
    const fmt = FORMATS.find((f) => f.v === _format()) || FORMATS[0];
    if(_format() === 'registry'){
        box.textContent = '';
        if(hint) hint.textContent = t('pcab.lbl.hintRegistry', { n: _powerRows().length });
        return;
    }
    let dim = fmt.dim;
    if(_format() === 'generic-grid' && typeof window._genericGridFromUi === 'function'){ const g = window._genericGridFromUi(); if(g.labelW && g.labelH) dim = [g.labelW, g.labelH]; }
    const copies = _copies();
    const n = rows.length * copies;
    if(hint) hint.textContent = dim ? t('pcab.lbl.hintPdf') : t('pcab.lbl.hintCsv');
    if(!rows.length){ box.textContent = t('pcab.csvEmpty'); return; }
    const lab = buildPowerCableLabelRows(rows, _words(), { copies: 1 })[0];
    const f = new Set(_fields());
    const chips = [];
    if(f.has('tipo_cavo') && lab.cableType) chips.push(lab.cableType);
    if(f.has('lunghezza') && lab.lengthM != null) chips.push(lab.lengthM + ' m');
    if(f.has('colore') && lab.colorName) chips.push(t('pcab.color.' + lab.colorName));
    const dot = f.has('colore') && lab.color ? `<span class="pcab-lbl-dot" style="background:${escapeHTML(lab.color)}"></span>` : '';
    const W = 240, H0 = dim ? Math.max(46, Math.round(W * dim[1] / dim[0])) : 62, H = _wrap() ? Math.max(H0, 104) : H0;   // a bandierina: due meta' da due righe, con aria dal centro
    const second = lab.from.replace(/^->/, '→');
    const lines = [];
    // A bandierina: la prima riga ripetuta nelle due meta' (come il PDF, server/label-sheet.js).
    if(_wrap()){
        // Ogni meta' e' un riquadro che centra il suo testo (come il PDF): la scritta non si schiaccia contro la piega.
        const half = () => `<div class="pcab-lbl-half"><div class="pcab-lbl-l1">${escapeHTML(lab.label)}</div><div class="pcab-lbl-l2">${escapeHTML(second)}</div></div>`;
        lines.push(half(), `<div class="pcab-lbl-fold"></div>`, half());
    } else {
        // col QR, sull'etichetta stretta «nome · posto» va su due righe, come sul foglio (server/label-sheet.js)
        const cut = (s) => { const i = qrCableOn() && dim && dim[0] <= 48 ? s.lastIndexOf(' · ') : -1; return i < 0 ? [s] : [s.slice(0, i), s.slice(i + 3)]; };
        cut(lab.label).forEach((s, i) => lines.push('<div class="pcab-lbl-l1">' + (i ? '' : dot) + escapeHTML(s) + '</div>'));
        cut(second).forEach((s) => lines.push('<div class="pcab-lbl-l2">' + escapeHTML(s) + '</div>'));
        if(chips.length) lines.push(`<div class="pcab-lbl-l3">${escapeHTML(chips.join('  ·  '))}</div>`);
        if(f.has('note') && lab.notes) lines.push(`<div class="pcab-lbl-l3">${escapeHTML(lab.notes)}</div>`);
    }
    // col QR il testo lascia la destra al quadratino, come sul foglio (server/label-sheet.js)
    const mock = qrCableOn() && !_wrap();
    box.innerHTML = `<div class="pcab-lbl-count">${escapeHTML(n === 1 ? t('pcab.lbl.count1') : t('pcab.lbl.count', { n }))}</div>`
        + `<div class="pcab-lbl-sheet${_wrap() ? ' pcab-lbl-wrap' : ''}" style="width:${escapeHTML(String(W))}px;height:${escapeHTML(String(H))}px">${mock ? '<div class="lbl-qr-mock"><div>' : ''}${lines.join('')}${mock ? '</div><i class="lbl-qr-glyph" aria-hidden="true"></i></div>' : ''}</div>`
        + (dim ? `<div class="pcab-lbl-count">${escapeHTML(dim[0] + "×" + dim[1])} mm</div>` : '');
}

/**
 * Chiamata da export.js a ogni `syncLabelExportUi`. Sulla scheda ALIMENTAZIONE disegna tutto (campi, copie, formato in più, anteprima) e
 * ritorna true: export.js non aggiunge altro. Sulla scheda RETE rimette a posto i blocchi e ritorna false: il resto è di export.js.
 */
const _isPdf = () => _format() !== 'csv' && _format() !== 'registry';
const _wrap = () => _isPdf() && !!(_el('#lblexp-wrap') && _el('#lblexp-wrap').checked);

function sync(){
    const { nNet, nPow, nRack } = _counts();
    const power = _target === 'power', rack = _target === 'rack';
    for(const [key, n] of [['net', nNet], ['power', nPow], ['rack', nRack]]){
        const tab = _el('#lblexp-tab-' + key);
        if(tab){ tab.classList.toggle('active', _target === key); tab.setAttribute('aria-selected', String(_target === key)); tab.disabled = !n; }
    }
    // la scheda «Rack» ha un formato solo: di quelli dei cavi non resta niente
    _show(_el('#lblexp-rackqr'), rack, 'flex');
    _show(_el('#lblexp-format-row'), !rack, 'flex');
    _show(_el('#lblexp-preview'), true);
    if(rack){
        for(const id of ['#lblexp-scope', '#lblexp-netscope', '#lblexp-net', '#lblexp-power', '#lblexp-wrap-row', '#lblexp-grid']) _show(_el(id), false);
        syncQrRow({ visible: false });
        syncRackTab();
        return true;
    }
    _buildScope(nPow);
    if(power) _show(_el('#lblexp-netscope'), false);   // sulla scheda rete la disegna export.js
    _show(_el('#lblexp-net'), !power, 'flex');
    _show(_el('#lblexp-power'), power && _format() !== 'registry', 'flex');
    // «registro completo dei cavi»: la tabella intera (era la voce «Cavi di alimentazione (CSV)» del menu); solo sulla scheda alimentazione
    const reg = _el('#lblexp-opt-registry');
    if(reg){ reg.textContent = t('pcab.lbl.fmt.registry'); reg.hidden = !power; reg.disabled = !power; }
    const sel = _el('#lblexp-format');
    if(!power && sel && sel.value === 'registry') sel.value = 'csv';
    // il QR vale per i cavi di rete e di alimentazione, solo dove c'è un disegno (PDF)
    syncQrRow({ visible: _isPdf(), wrap: _wrap(), small: _format() === 'dymo-11353', power, unplugged: power && _rows().some((r) => r.status !== 'ok' && r.status !== 'moved') });
    if(!power) return false;
    // La bandierina vale anche qui, come per i cavi di rete: non per il CSV (il foglio non ha forma) ne' per il registro.
    _show(_el('#lblexp-wrap-row'), _isPdf(), 'flex');
    _show(_el('#lblexp-grid'), _format() === 'generic-grid', 'flex');
    _show(_el('#lblexp-preview'), _format() !== 'registry');
    _preview();
    return true;
}

/** Apre sulla scheda giusta: `power` (con `cid` = il cavo della scheda) o `net`; una scheda senza cavi cede all'altra. */
function open(opts){
    const o = opts || {};
    // Con la scheda di un cavo aperta, la finestra offre anche «Solo questo cavo».
    _cid = o.cid || (store.selType === 'power-cable' ? store.selId : null);
    _target = o.target === 'power' ? 'power' : 'net';
    const nNet = _netRows().length, nPow = _powerRows().length;
    if(_target === 'power' && !nPow && nNet) _target = 'net';
    if(_target === 'net' && !nNet && nPow) _target = 'power';
    if(!nNet && !nPow && rackCount()) _target = 'rack';   // senza cavi restano gli armadi
    openQr();
    // ogni apertura riparte da zero (come la finestra a parte, che si ricostruiva): una copia, nessun campo in piu', «solo questo cavo»
    const copies = _el('[data-pcab-copies]'); if(copies) copies.value = '1';
    EXTRA.forEach(([k]) => { const c = _el('[data-pcab-field="' + k + '"]'); if(c) c.checked = false; });
    const scope = _el('#lblexp-scope'); if(scope) scope.innerHTML = '';
}

function setTarget(target){
    if(target !== 'net' && target !== 'power' && target !== 'rack') return;
    _target = target;
    if(typeof window.syncLabelExportUi === 'function') window.syncLabelExportUi(); else sync();
}

function _download(blob, name){
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

const _cell = (v) => '"' + csvSafe(v).replace(/"/g, '""') + '"';

function _close(){ if(typeof window.closeLabelExportOptions === 'function') window.closeLabelExportOptions(); }

async function go(){
    if(_target === 'rack'){ await goRack(exportFileStem()); return; }
    if(_format() === 'registry'){
        const { csv, count } = powerCablesCsv(store.state);
        if(!count){ _showToast(t('pcab.csvEmpty'), 'warn'); return; }
        _close();
        _download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), exportFileStem() + '_power_cables.csv');
        return;
    }
    const rows = _rows();
    if(!rows.length){ _showToast(t('pcab.csvEmpty'), 'warn'); return; }
    const copies = _copies(), fmt = _format(), fields = _fields(), wrap = _wrap();
    const labelRows = buildPowerCableLabelRows(rows, _words(), { copies });
    // letto prima di chiudere la finestra: la casella vale finché è a schermo
    const qr = fmt !== 'csv' && !wrap && qrCableOn();
    _close();
    if(fmt === 'csv'){
        const table = powerCableLabelCsv(labelRows, fields, { color: (k) => t('pcab.color.' + k) });
        const csv = '﻿' + table.map((r) => r.map(_cell).join(',')).join('\r\n');
        _download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), exportFileStem() + '_power_labels.csv');
        return;
    }
    try{
        const payload = { rows: labelRows, template: fmt, fields: ['label', 'da'].concat(fields) };
        if(wrap) payload.wrap = true;
        if(qr) payload.qr = { projectId: store.currentProjectId, power: rows.map((r) => [r.id, r.holderId, r.outletNo, r.deviceId, r.inletNo]) };
        if(fmt === 'generic-grid' && typeof window._genericGridFromUi === 'function') payload.grid = window._genericGridFromUi();
        const resp = await fetch('/api/export-labels-pdf', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
        });
        if(!resp.ok){
            let msg = t('impexp.serverError');
            try{ const j = await resp.json(); msg = qrErrorText(j.error) || msg; }catch(_){ /* risposta senza corpo */ }
            throw new Error(msg);
        }
        _download(await resp.blob(), exportFileStem() + '_power_labels.pdf');
    }catch(err){
        _showToast(t('impexp.labelExportFailed') + ' ' + err.message, 'err');
    }
}

// export.js (script classico) chiama queste quattro: la finestra è sua, la scheda alimentazione è di questo modulo.
expose({ lblexpOpen: open, lblexpSync: sync, lblexpTarget: () => _target, lblexpPowerGo: go });

registerClickActions({
    // dalla scheda del cavo («Stampa etichetta»): la finestra unica, già sulla scheda alimentazione, `solo questo cavo`
    'lblexp-target': (el) => setTarget(el.dataset.target),
});
registerChangeActions({ 'lblexp-update': () => { if(typeof window.syncLabelExportUi === 'function') window.syncLabelExportUi(); } });
registerInputActions({ 'lblexp-update': () => { if(typeof window.syncLabelExportUi === 'function') window.syncLabelExportUi(); } });

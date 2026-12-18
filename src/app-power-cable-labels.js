// ============================================================
// ETICHETTE DEI CAVI DI ALIMENTAZIONE — la finestra che le prepara e le scarica (CSV, PDF Avery / Dymo / griglia).
//
// UNA etichetta per cavo, su due righe — «PDU-A · presa 3» e «→ SRV-01 · ingresso 1» — le stesse che legge la scheda del cavo.
// I DATI li compone `lib/cable-labels.js` (`buildPowerCableLabelRows`, `powerCableLabelCsv`): una sola regola per CSV e PDF; il PDF lo
// disegna lo stesso `server/label-sheet.js` delle etichette di rete (`POST /api/export-labels-pdf`). Qui c'è solo la finestra.
// Si apre dalla scheda del cavo («Stampa etichetta», quel cavo) o dal menu Esporta (tutti i cavi). Esportare non scrive nel progetto:
// vale anche per chi può solo guardare (il PDF lo genera il server, che lo concede all'amministratore come le etichette di rete).
// ============================================================
import { t } from './_bridge.js';
import { store } from './store.js';
import { _showToast } from './app.js';
import { escapeHTML } from './app-util.js';
import { closeImpExpMenu } from './app-auth.js';
import { registerClickActions, registerChangeActions, registerInputActions } from './app-delegation.js';
import { buildPowerCableReport } from '../lib/power-cable-report.js';
import { buildPowerCableLabelRows, powerCableLabelCsv, MAX_COPIES } from '../lib/cable-labels.js';

const OVERLAY_ID = 'pcab-labels-overlay';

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

let _cid = null;   // null = tutti i cavi

/** Il nome del file: il progetto aperto, ripulito (le stesse regole dell'esportazione etichette di rete). */
export function exportFileStem(){
    const sel = document.getElementById('project-select');
    const nome = (sel && sel.selectedOptions && sel.selectedOptions[0] && String(sel.selectedOptions[0].textContent || '').trim()) || 'infranet';
    return nome.replace(/[^a-z0-9_-]/gi, '_').replace(/_{2,}/g, '_').replace(/^_+|_+$/g, '') || 'infranet';
}

const _words = () => ({ outlet: (n) => t('pcab.outletN', { n }), inlet: (n) => t('pcab.inletN', { n }) });

function _rows(){
    const all = buildPowerCableReport(store.state).rows;
    const one = _cid && document.querySelector('#' + OVERLAY_ID + ' [name="pcab-lbl-scope"]:checked');
    return one && one.value === 'one' ? all.filter((r) => r.id === _cid) : all;
}

function _el(sel){ return document.querySelector('#' + OVERLAY_ID + ' ' + sel); }
function _fields(){ return EXTRA.filter(([k]) => { const c = _el('[data-pcab-field="' + k + '"]'); return c && c.checked; }).map(([k]) => k); }
function _copies(){ const v = Math.floor(Number(_el('[data-pcab-copies]').value)); return Number.isFinite(v) ? Math.min(MAX_COPIES, Math.max(1, v)) : 1; }
function _format(){ return _el('[data-pcab-format]').value; }

function _build(){
    const total = buildPowerCableReport(store.state).rows.length;
    const scope = _cid
        ? `<div class="pcab-lbl-row"><label><input type="radio" name="pcab-lbl-scope" value="one" checked data-change="pcab-lbl-update"> ${escapeHTML(t('pcab.lbl.scopeOne'))}</label>
           <label><input type="radio" name="pcab-lbl-scope" value="all" data-change="pcab-lbl-update"> ${escapeHTML(t('pcab.lbl.scopeAll', { n: total }))}</label></div>`
        : '';
    const formats = FORMATS.map((f) => `<option value="${escapeHTML(f.v)}">${escapeHTML(t('pcab.lbl.fmt.' + f.v))}</option>`).join('');
    const extras = EXTRA.map(([k, w]) => `<label><input type="checkbox" data-pcab-field="${escapeHTML(k)}" data-change="pcab-lbl-update"> ${escapeHTML(t(w))}</label>`).join('');
    return `<div class="tool-modal" style="width:520px;max-width:96vw" role="dialog" aria-modal="true" aria-labelledby="pcab-lbl-title">
        <div class="tool-modal-header">
            <h3 id="pcab-lbl-title"><i class="fas fa-tags"></i> <span>${escapeHTML(t('pcab.lbl.title'))}</span></h3>
            <button type="button" class="toolbar-btn" style="padding:4px 8px" data-act="pcab-lbl-close" aria-label="${escapeHTML(t('common.close'))}"><i class="fas fa-times"></i></button>
        </div>
        <div class="tool-modal-body"><div class="pcab-lbl-form">
            ${scope}
            <label class="pcab-lbl-col"><span>${escapeHTML(t('lbl.format'))}</span>
                <select data-pcab-format data-change="pcab-lbl-update">${formats}</select></label>
            <label class="pcab-lbl-col"><span>${escapeHTML(t('pcab.lbl.copies'))}</span>
                <input type="number" min="1" max="${escapeHTML(String(MAX_COPIES))}" value="1" data-pcab-copies data-input="pcab-lbl-update" data-change="pcab-lbl-update" style="width:90px"></label>
            <div class="pcab-lbl-col"><span>${escapeHTML(t('pcab.lbl.extra'))}</span><div class="pcab-lbl-row">${extras}</div></div>
            <div data-pcab-preview class="pcab-lbl-preview"></div>
            <div class="pcab-hint" data-pcab-hint></div>
        </div></div>
        <div class="tool-modal-footer">
            <button type="button" class="toolbar-btn" data-act="pcab-lbl-close">${escapeHTML(t('common.cancel'))}</button>
            <button type="button" class="toolbar-btn primary" data-act="pcab-lbl-go"><i class="fas fa-download"></i> ${escapeHTML(t('pcab.lbl.go'))}</button>
        </div>
    </div>`;
}

// Una etichetta d'esempio, nel rapporto d'aspetto del formato: ciò che sta per uscire, non un disegno finto.
function _preview(){
    const box = _el('[data-pcab-preview]');
    const hint = _el('[data-pcab-hint]');
    if(!box) return;
    const rows = _rows();
    const fmt = FORMATS.find((f) => f.v === _format()) || FORMATS[0];
    const copies = _copies();
    const n = rows.length * copies;
    hint.textContent = fmt.dim ? t('pcab.lbl.hintPdf') : t('pcab.lbl.hintCsv');
    if(!rows.length){ box.textContent = t('pcab.csvEmpty'); return; }
    const lab = buildPowerCableLabelRows(rows, _words(), { copies: 1 })[0];
    const f = new Set(_fields());
    const chips = [];
    if(f.has('tipo_cavo') && lab.cableType) chips.push(lab.cableType);
    if(f.has('lunghezza') && lab.lengthM != null) chips.push(lab.lengthM + ' m');
    if(f.has('colore') && lab.colorName) chips.push(t('pcab.color.' + lab.colorName));
    const dot = f.has('colore') && lab.color ? `<span class="pcab-lbl-dot" style="background:${escapeHTML(lab.color)}"></span>` : '';
    const W = 240, H = fmt.dim ? Math.max(46, Math.round(W * fmt.dim[1] / fmt.dim[0])) : 62;
    const second = lab.from.replace(/^->/, '→');
    const lines = [`<div class="pcab-lbl-l1">${dot}${escapeHTML(lab.label)}</div>`, `<div class="pcab-lbl-l2">${escapeHTML(second)}</div>`];
    if(chips.length) lines.push(`<div class="pcab-lbl-l3">${escapeHTML(chips.join('  ·  '))}</div>`);
    if(f.has('note') && lab.notes) lines.push(`<div class="pcab-lbl-l3">${escapeHTML(lab.notes)}</div>`);
    box.innerHTML = `<div class="pcab-lbl-count">${escapeHTML(n === 1 ? t('pcab.lbl.count1') : t('pcab.lbl.count', { n }))}</div>`
        + `<div class="pcab-lbl-sheet" style="width:${escapeHTML(String(W))}px;height:${escapeHTML(String(H))}px">${lines.join('')}</div>`
        + (fmt.dim ? `<div class="pcab-lbl-count">${escapeHTML(fmt.dim[0] + "×" + fmt.dim[1])} mm</div>` : '');
}

function _download(blob, name){
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

const _cell = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';

async function _go(){
    const rows = _rows();
    if(!rows.length){ _showToast(t('pcab.csvEmpty'), 'warn'); return; }
    const copies = _copies(), fmt = _format(), fields = _fields();
    const labelRows = buildPowerCableLabelRows(rows, _words(), { copies });
    close();
    if(fmt === 'csv'){
        const table = powerCableLabelCsv(labelRows, fields, { color: (k) => t('pcab.color.' + k) });
        const csv = '﻿' + table.map((r) => r.map(_cell).join(',')).join('\r\n');
        _download(new Blob([csv], { type: 'text/csv;charset=utf-8' }), exportFileStem() + '_power_labels.csv');
        return;
    }
    try{
        const resp = await fetch('/api/export-labels-pdf', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ rows: labelRows, template: fmt, fields: ['label', 'da'].concat(fields) }),
        });
        if(!resp.ok){
            let msg = t('impexp.serverError');
            try{ const j = await resp.json(); msg = j.error || msg; }catch(_){ /* risposta senza corpo */ }
            throw new Error(msg);
        }
        _download(await resp.blob(), exportFileStem() + '_power_labels.pdf');
    }catch(err){
        _showToast(t('impexp.labelExportFailed') + ' ' + err.message, 'err');
    }
}

function close(){
    const ov = document.getElementById(OVERLAY_ID);
    if(ov) ov.classList.remove('open');
}

/** Apre la finestra. `cid` = il cavo della scheda (si offre «solo questo»); senza, tutti i cavi del progetto. */
export function openPowerCableLabels(cid){
    _cid = cid || null;
    let ov = document.getElementById(OVERLAY_ID);
    if(!ov){
        ov = document.createElement('div');
        ov.id = OVERLAY_ID;
        ov.className = 'tool-modal-overlay';
        ov.setAttribute('data-act', 'pcab-lbl-backdrop');
        document.body.appendChild(ov);
    }
    // si ricostruisce a ogni apertura: la lingua e l'elenco dei cavi sono quelli di adesso
    ov.innerHTML = _build();
    ov.classList.add('open');
    _preview();
}

registerClickActions({
    'power-cable-labels': (el) => { closeImpExpMenu(); openPowerCableLabels(el.dataset.cid || null); },
    'pcab-lbl-close': () => close(),
    'pcab-lbl-backdrop': (el, ev) => { if(ev.target === el) close(); },
    'pcab-lbl-go': () => { _go(); },
});
registerChangeActions({ 'pcab-lbl-update': () => _preview() });
registerInputActions({ 'pcab-lbl-update': () => _preview() });

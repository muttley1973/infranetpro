// ============================================================
// LIBRERIA DEL RETRO — una SCHEDA a parte della libreria a sinistra («Dispositivi» | «Moduli»), non una sostituzione: chi vuole
// i dispositivi li ha lì, chi vuole gli elementi del retro (ingressi, console, USB, ventole, moduli) apre l'altra scheda.
//
// Le tessere sono gli elementi che un retro può avere, con i nomi dei tipi di NetBox (lib/power-connector.js e
// lib/rear-connector.js): ingressi di alimentazione, console, USB, ventole. Ogni tessera mostra il suo disegno e si TRASCINA sul retro
// di un apparato (vista Alimentazione del rack): nasce lì, già dichiarata, dentro i limiti (`addRearElement`, stessa scrittura della
// scheda «Retro» delle Proprietà). Niente di inventato: ciò che non passa da NetBox/CC0 (video, antenne, vite di terra…) non è in
// libreria finché non lo si decide.
//
// La libreria è una foglia: HTML generato da tavole congelate (i disegni) e da parole tradotte; nessun dato del progetto ci entra.
// ============================================================
import { t } from './_bridge.js';
import { store } from './store.js';
import { escapeHTML } from './app-util.js';
import { isReadOnly, lockNewLibraryItems } from './app-viewer-lock.js';
import { registerClickActions } from './app-delegation.js';
import { nodeById, _showToast } from './app.js';
import { rackUPx, renderAll } from './app-render-core.js';
import { rackFace } from './app-rear-view.js';
import { addRearElement } from './app-properties-node-devices.js';
import { outletTileOver, dropOutletTile, hideOutletMark } from './app-pdu-outlets.js';
import { pixelsPerMm } from '../lib/power-connector.js';
import { REAR_LIBRARY_GROUPS, parseRearToken, rearToken, rearTileSizePx } from '../lib/rear-library.js';

const TAB_KEY = 'inp.libTab';

export { REAR_LIBRARY_GROUPS, parseRearToken };

function _tileHtml(g, ty){
    const { w, h } = rearTileSizePx(g.mm(ty), g.tile);
    const key = g.name(ty);
    return `<div class="equip-item rear-tile" draggable="true" data-dragstart="equip" data-type="${escapeHTML(rearToken(g.kind, ty))}"><span class="rt-svg" style="--rt-w:${escapeHTML(String(g.tile[0] + 4))}px;--rt-h:${escapeHTML(String(g.tile[1]))}px;--pc-w:${escapeHTML(String(w))}px;--pc-h:${escapeHTML(String(h))}px">${g.svg(ty)}</span><span class="rt-name" data-i18n="${escapeHTML(key)}">${escapeHTML(t(key))}</span></div>`;
}

function _groupHtml(g){
    return `<button type="button" class="palette-group-head" data-act="palette-group" data-group="${escapeHTML(g.key)}" aria-expanded="true"><span><i class="fas ${escapeHTML(g.icon)}"></i> <span data-i18n="${escapeHTML(g.title)}">${escapeHTML(t(g.title))}</span></span><i class="fas fa-chevron-down palette-group-chevron"></i></button>`
        + `<div class="palette-group-body">${g.types.map(ty => _tileHtml(g, ty)).join('')}</div>`;
}

function _tabsHtml(){
    return `<div class="lib-tabs" role="tablist">`
        + `<button type="button" class="lib-tab" role="tab" data-act="lib-tab" data-tab="devices" data-i18n="lib.tab.devices">${escapeHTML(t('lib.tab.devices'))}</button>`
        + `<button type="button" class="lib-tab" role="tab" data-act="lib-tab" data-tab="rear" data-i18n="lib.tab.rear">${escapeHTML(t('lib.tab.rear'))}</button></div>`;
}

/** La scheda attiva della libreria: 'devices' (come sempre) o 'rear'. Si ricorda fra una sessione e l'altra. */
export function libraryTab(){ return document.body.classList.contains('lib-tab-rear') ? 'rear' : 'devices'; }

export function setLibraryTab(tab){
    const rear = tab === 'rear';
    document.body.classList.toggle('lib-tab-rear', rear);
    document.querySelectorAll('#sidebar-left .lib-tab').forEach(b => {
        const on = b.dataset.tab === (rear ? 'rear' : 'devices');
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    try{ localStorage.setItem(TAB_KEY, rear ? 'rear' : 'devices'); }catch(_){}
}

/** Costruisce le schede e i gruppi del retro dentro la libreria (una volta; richiamarla li ricostruisce nella lingua corrente). */
export function buildRearLibrary(){
    const first = document.querySelector('#sidebar-left .palette-group:not(.rear-lib)');
    const parent = first && first.parentNode;
    if(!parent) return;
    parent.querySelectorAll('.rear-lib, .lib-tabs').forEach(e => e.remove());
    const search = parent.querySelector('.sidebar-search-wrap');
    const tabs = document.createElement('div');
    tabs.innerHTML = _tabsHtml();
    parent.insertBefore(tabs.firstChild, search || first);
    const groups = [...parent.querySelectorAll('.palette-group:not(.rear-lib)')];
    const ref = groups.length ? groups[groups.length - 1].nextSibling : null;
    for(const g of REAR_LIBRARY_GROUPS){
        const sec = document.createElement('section');
        sec.className = 'palette-group rear-lib';
        sec.dataset.paletteGroup = g.key;
        sec.innerHTML = _groupHtml(g);
        parent.insertBefore(sec, ref);
    }
    lockNewLibraryItems();   // ricostruita (anche a ogni cambio di lingua): per un visualizzatore o nel passato le tessere nascono ferme
}

export function initRearLibrary(){
    buildRearLibrary();
    let saved = 'devices';
    try{ saved = localStorage.getItem(TAB_KEY) === 'rear' ? 'rear' : 'devices'; }catch(_){}
    setLibraryTab(saved);
    // Durante il trascinamento di una tessera si segna l'apparato sotto il puntatore (dove nascerebbe).
    if(typeof document.addEventListener === 'function'){
        const clear = () => document.querySelectorAll('.rack-device.rear-drop').forEach(d => d.classList.remove('rear-drop'));
        document.addEventListener('dragover', (e) => {
            if(!String(store._paletteDragType || '').startsWith('rear:')) return;
            if(String(store._paletteDragType).startsWith('rear:outlet:')) outletTileOver(e.clientX, e.clientY);
            const dev = e.target && e.target.closest ? e.target.closest('.rack-device') : null;
            if(dev && dev.classList.contains('rear-drop')) return;
            clear();
            if(dev) dev.classList.add('rear-drop');
        });
        document.addEventListener('drop', clear, true);
        document.addEventListener('dragend', () => { clear(); hideOutletMark(); }, true);
    }
}

registerClickActions({
    'lib-tab': (el) => setLibraryTab(el.dataset.tab),
});

/**
 * Una tessera rilasciata sul rack. Nasce sulla FACCIA che si guarda (fronte o retro di un apparato) e ci resta: la faccia si cambia dalla scheda «Retro».
 * @returns {boolean} true = il rilascio è stato di una tessera del retro (anche se rifiutato)
 */
export function rearLibraryDrop(e, token){
    const tk = parseRearToken(token);
    if(!tk) return false;
    store._paletteDragType = '';
    if(isReadOnly()) return true;
    if(tk.kind === 'outlet'){ dropOutletTile(e.clientX, e.clientY, tk.type); return true; }   // una presa d'uscita: s'infila fra quelle della PDU
    const over = document.elementFromPoint(e.clientX, e.clientY);
    const dev = over && over.closest ? over.closest('.rack-device') : null;
    const node = dev ? nodeById(dev.dataset.id) : null;
    if(!dev || !node) return true;
    // La frazione si misura sul riquadro INTERNO dell'apparato (quello rispetto a cui il CSS posiziona gli elementi), come nel trascinamento.
    const r = dev.getBoundingClientRect();
    const sx = r.width / (dev.offsetWidth || r.width), sy = r.height / (dev.offsetHeight || r.height);
    const left = r.left + dev.clientLeft * sx, top = r.top + dev.clientTop * sy;
    const w = dev.clientWidth * sx, h = dev.clientHeight * sy;
    if(!(w > 0 && h > 0)) return true;
    const g = REAR_LIBRARY_GROUPS.find(x => x.kind === tk.kind), mm = g.mm(tk.type), k = pixelsPerMm(rackUPx()) * sx;
    const res = addRearElement(node.id, tk.kind, tk.type, { fx: (e.clientX - left) / w, fy: (e.clientY - top) / h, wPx: mm.w * k, hPx: mm.h * k, boxW: w, boxH: h, face: rackFace() === 'rear' ? 'rear' : 'front' });
    if(!res.ok){
        if(res.reason === 'owner') _showToast(t('rit.lib.owner', { name: res.name || node.name || node.id }), 'warn');
        else if(res.reason === 'full') _showToast(t('rit.lib.full', { name: res.name || node.name || node.id, max: res.max }), 'warn');
        return true;
    }
    store.selType = 'node'; store.selId = node.id;
    store._rearSel = { kind: res.kind, nodeId: node.id, index: res.index };   // appena nato: selezionato, pronto da spostare o togliere
    store._rearCable = null;
    renderAll();
    return true;
}

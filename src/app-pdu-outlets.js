// ============================================================
// LE PRESE DI UNA PDU (o di un UPS) SI TRASCINANO
// ============================================================
// Tre gesti, sul disegno nel rack:
//   • una tessera «Prese (uscite)» della libreria rilasciata sull'apparato: la presa s'infila nel punto indicato;
//   • una presa trascinata: cambia posto, e si porta dietro cavo, tipo e gruppo (si sposta l'oggetto, non il numero);
//   • Canc sulla presa scelta: si toglie, se non alimenta niente.
// Le regole sulla lista stanno in lib/power-outlet.js (pure); qui ci sono puntatore, segno di inserimento e scrittura.
// Scrive come il pannello: `node.powerOutlets`, e il numero di prese dentro `spec`.
import { t } from './_bridge.js';
import { store } from './store.js';
import { nodeById, markDirty, getNodeDisplayName, _showToast } from './app.js';
import { pushHistory } from './app-history.js';
import { renderAll } from './app-render-core.js';
import { renderProps } from './app-properties.js';
import { isReadOnly } from './app-viewer-lock.js';
import { _ensureNodeSpec } from './app-types.js';
import { MAX_PDU_OUTLETS, DEFAULT_PDU_OUTLETS, hasPowerOutlets, rendersOutletGrid, nodeField, normalizePduOutletCount, pduOutletSource, pduOutletConnection } from '../lib/pdu-layout.js';
import { fullOutletList, moveOutlet, insertOutlet, setOutletType, swapOutlets, outletIndexAt, removeOutlet, insertionIndex } from '../lib/power-outlet.js';

const THRESHOLD_PX = 5;   // sotto, e' un clic sulla presa

function _count(node){
    if(!rendersOutletGrid(node)) return 0;   // un UPS senza prese dichiarate
    const declared = nodeField(node, 'pduOutletCount');
    return normalizePduOutletCount(declared != null && declared !== '' ? declared : (pduOutletSource(node).length || DEFAULT_PDU_OUTLETS));
}
const _outlets = (node) => fullOutletList(pduOutletSource(node), _count(node));
// La chiave della presa e' quella del DISEGNO (src/app-render-core.js: `outlet.id || outlet.name || indice+1` sulla presa come e' scritta nel nodo),
// non quella della lista completa: una presa mai modificata non ha nome nel nodo, e la lista completa le da' «P5» — la selezione («ups1::5»)
// non la trovava piu' e Canc non faceva niente (collaudo 2.20.0).
const _key = (node, outlet, i) => { const raw = pduOutletSource(node)[i]; return `${node.id}::${(raw && (raw.id || raw.name)) || i + 1}`; };

// La presa scelta resta scelta anche quando cambia posto (e nome, se era automatico).
function _selectedOutlet(node, list){
    if(store.selType !== 'pdu-outlet') return null;
    const i = list.findIndex((o, k) => _key(node, o, k) === store.selId);
    return i < 0 ? null : list[i];
}

function _write(node, next){
    const tail = pduOutletSource(node).slice(_count(node));   // quelle documentate oltre il numero dichiarato non si perdono
    node.powerOutlets = next.concat(tail);
    _ensureNodeSpec(node).pduOutletCount = next.length;
    delete node.pduOutletCount;
}

// `change` calcola la lista nuova (null = niente da fare). La foto per l'annulla si fa PRIMA: la lista rinomina le prese.
function _apply(node, change){
    const list = _outlets(node);
    const chosen = _selectedOutlet(node, list);
    pushHistory();
    const next = change(list);
    if(!next) return false;
    _write(node, next);
    if(chosen){
        const i = next.indexOf(chosen);
        if(i >= 0) store.selId = _key(node, chosen, i);
    }
    markDirty();
    renderAll();
    if(store.selType === 'pdu-outlet' || (store.selType === 'node' && store.selId === node.id)) renderProps();
    return true;
}

// ── Il segno di dove cadra' ─────────────────────────────────────────────────
const _cellsOf = (nodeId) => [...document.querySelectorAll('.pdu-power-outlet')].filter(c => c.dataset.pduNode === String(nodeId) && c.offsetParent !== null);

export function hideOutletMark(){
    document.querySelectorAll('.pdu-drop-mark').forEach(e => e.remove());
    document.querySelectorAll('.pdu-power-outlet.drop-into').forEach(c => c.classList.remove('drop-into'));
}

// Mostra il segno per un rilascio in (x, y) sull'apparato. Due casi, mai insieme:
//  · il puntatore e' DENTRO una casella (lo spazio neutro che indica una presa): quella casella si evidenzia, nessuna linea,
//    e il rilascio va SU quella presa (`into`);
//  · e' nello spazio fra le caselle: la linea azzurra dice dove si AGGIUNGE (`at`).
// Ritorna { at, into }; at = -1 e into = -1 se il puntatore non e' sull'apparato.
function _markAt(node, x, y, skipIndex){
    const cells = _cellsOf(node.id);
    const dev = cells.length ? cells[0].closest('.rack-device') : null;
    const box = dev && dev.getBoundingClientRect();
    if(!box || x < box.left || x > box.right || y < box.top - 4 || y > box.bottom + 4){ hideOutletMark(); return { at: -1, into: -1 }; }
    const rects = cells.map(c => c.getBoundingClientRect());
    const into = outletIndexAt(rects, x, y);
    if(into >= 0){
        document.querySelectorAll('.pdu-drop-mark').forEach(e => e.remove());
        cells.forEach((c, i) => c.classList.toggle('drop-into', i === into && i !== skipIndex));
        return { at: -1, into };
    }
    cells.forEach(c => c.classList.remove('drop-into'));
    const at = insertionIndex(rects, x, y);
    let mark = document.querySelector('.pdu-drop-mark');
    if(!mark){ mark = document.createElement('div'); mark.className = 'pdu-drop-mark'; document.body.appendChild(mark); }
    const r = at < rects.length ? rects[at] : rects[rects.length - 1];
    mark.style.left = ((at < rects.length ? r.left - 2 : r.right + 1) - 1) + 'px';
    mark.style.top = (r.top - 3) + 'px';
    mark.style.height = (r.height + 6) + 'px';
    return { at, into: -1 };
}

const _nodeUnder = (x, y) => {
    const over = document.elementFromPoint(x, y);
    const dev = over && over.closest ? over.closest('.rack-device') : null;
    return dev ? nodeById(dev.dataset.id) : null;
};

/** Durante il trascinamento di una tessera «presa» dalla libreria. */
export function outletTileOver(x, y){
    const node = _nodeUnder(x, y);
    if(node && hasPowerOutlets(node.type) && !isReadOnly()) _markAt(node, x, y); else hideOutletMark();
}

/** Una tessera «presa» rilasciata sul rack. */
export function dropOutletTile(x, y, type){
    hideOutletMark();
    if(isReadOnly()) return;
    const node = _nodeUnder(x, y);
    if(!node || !hasPowerOutlets(node.type)){ _showToast(t('pdu.drag.onlyPdu'), 'warn'); return; }
    const count = _count(node);
    const spot = count ? _markAt(node, x, y) : { at: 0, into: -1 };
    hideOutletMark();
    // Rilasciata DENTRO la casella di una presa: prende quel posto (cambia il tipo), non aggiunge niente.
    if(spot.into >= 0){ _apply(node, (list) => setOutletType(list, spot.into, type)); return; }
    if(count >= MAX_PDU_OUTLETS){ _showToast(t('pdu.drag.full', { n: count }), 'warn'); return; }
    _apply(node, (list) => insertOutlet(list, spot.at < 0 ? list.length : spot.at, type));
}

// ── Spostare una presa ──────────────────────────────────────────────────────
let _drag = null;

function _end(){
    window.removeEventListener('pointermove', _move);
    window.removeEventListener('pointerup', _up);
    window.removeEventListener('pointercancel', _end);
    document.body.classList.remove('pdu-dragging');
    document.querySelectorAll('.pdu-power-outlet.dragging').forEach(c => c.classList.remove('dragging'));
    hideOutletMark();
    _drag = null;
}

function _move(e){
    const d = _drag;
    if(!d) return;
    if(!d.moved){
        if(Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < THRESHOLD_PX) return;
        d.moved = true;
        document.body.classList.add('pdu-dragging');
        const cell = _cellsOf(d.nodeId)[d.from];
        if(cell) cell.classList.add('dragging');
    }
    const node = nodeById(d.nodeId);
    const spot = node ? _markAt(node, e.clientX, e.clientY, d.from) : { at: -1, into: -1 };
    d.at = spot.at; d.into = spot.into;
}

function _up(){
    const d = _drag;
    if(!d) return;
    _end();
    if(!d.moved){ d.onClick(); return; }
    const node = nodeById(d.nodeId);
    if(!node) return;
    // Rilasciata dentro la casella di un'altra presa: le due si scambiano il posto. Fra le caselle: si riordina dove dice la linea.
    if(d.into >= 0){ if(d.into !== d.from) _apply(node, (list) => swapOutlets(list, d.from, d.into)); return; }
    if(d.at >= 0 && d.at !== d.from && d.at !== d.from + 1) _apply(node, (list) => moveOutlet(list, d.from, d.at));
}

/** Il tasto giu' su una presa: se non si muove e' un clic (`onClick`), se si muove la presa si sposta. */
export function armOutletDrag(e, cell, onClick){
    if(isReadOnly()){ onClick(); return; }
    if(_drag) _end();
    _drag = { nodeId: cell.dataset.pduNode, from: _cellsOf(cell.dataset.pduNode).indexOf(cell), x0: e.clientX, y0: e.clientY, moved: false, at: -1, into: -1, onClick };
    window.addEventListener('pointermove', _move);
    window.addEventListener('pointerup', _up);
    window.addEventListener('pointercancel', _end);
}

/** Canc sulla presa scelta. */
export function removeSelectedOutlet(){
    if(isReadOnly() || store.selType !== 'pdu-outlet') return;
    const node = nodeById(String(store.selId || '').split('::')[0]);
    if(!node) return;
    const list = _outlets(node);
    const i = list.findIndex((o, k) => _key(node, o, k) === store.selId);
    if(i < 0) return;
    const c = pduOutletConnection(list[i]);
    if(c.connected){
        const fed = c.deviceId ? nodeById(c.deviceId) : null;
        _showToast(t('pdu.drag.connected', { outlet: list[i].name || ('P' + (i + 1)), who: (fed && getNodeDisplayName(fed)) || c.deviceName || '?' }), 'warn');
        return;
    }
    if(list.length <= 1){ _showToast(t('pdu.drag.last'), 'warn'); return; }
    store.selType = 'node'; store.selId = node.id;
    _apply(node, (l) => removeOutlet(l, i));
}

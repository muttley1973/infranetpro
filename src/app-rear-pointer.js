// ============================================================
// RETRO DEL RACK — i gesti. Il disegno sta in app-rear-view.js; qui si scrive.
//
//   · TASTO SINISTRO su un ingresso: lo si TRASCINA dentro la scatola dell'apparato e lo si lascia dove sta nella realtà. Si
//     scrive la posizione (frazione 0..1 del retro) in `node.powerInlets[i].x/.y`; un click senza trascinare seleziona
//     l'apparato.
//   · TASTO DESTRO su un ingresso: parte un cavo, come per le porte di rete (stesso gesto del resto dell'app). Lo si rilascia
//     su una presa del PDU e il collegamento si scrive SULLA PRESA (connectPowerInlet), non in un cavo a parte. Rilasciato
//     altrove, il cavo si annulla; Esc lo annulla in ogni momento.
//   · Lo STESSO cavo si tira anche nel verso opposto: TASTO DESTRO su una presa del PDU e rilascio sull'ingresso del device. Si scrive
//     la stessa cosa (connectPowerInlet), SULLA PRESA. Un device senza ingressi dichiarati non ha dove ricevere il cavo: lo si dice.
//
// Ogni gesto si ferma per un visualizzatore (o per chi guarda il passato): non scrive niente.
// ============================================================
import { store } from './store.js';
import { t } from './_bridge.js';
import { nodeById, markDirty, pushHistory, _showToast, renderCables, switchRightTab } from './app.js';
import { renderProps, setPropsSectionState } from './app-properties.js';
import { renderAll, getRackCablePath } from './app-render-core.js';
import { isReadOnly } from './app-viewer-lock.js';
import { rackDeviceEl } from './app-util.js';
import { connectPowerInlet, removePowerCable, deleteRearElement } from './app-properties-node-devices.js';
import { selectAndFocusNode } from './app-search-zoom-rack.js';
import { clampInletPos } from '../lib/power-connector.js';
import { showPropsSection } from './app-props-tiles.js';
import { clampItemPos } from '../lib/rear-items.js';
import { openPowerCableAt } from './app-power-cable.js';   // un clic sul cavo apre la sua scheda
import { isTextEditingTarget } from '../lib/undo-history.js';
import { rackFace, parseInletKey, inletEl, cableAnchorEl } from './app-rear-view.js';

const DOUBLE_CLICK_MS = 450;
let _lastClick = { key: '', at: 0 };  // il ridisegno dopo il primo clic cambia l'elemento: il doppio clic si riconosce qui
const DRAG_THRESHOLD_PX = 4;       // sotto questa distanza un click non è un trascinamento
let _drag = null;                  // { kind: 'inlet' | 'item', nodeId, index, el, x0, y0, moved, pos }

function _inletFromEvent(e){
    const el = e.target && e.target.closest ? e.target.closest('.rear-inlet') : null;
    if(!el) return null;
    const key = parseInletKey(el.dataset.pinlet);
    return key ? { el, nodeId: key.nodeId, index: key.index } : null;
}

// Console, USB e ventole (lib/rear-items.js): si trascinano come gli ingressi, ma non hanno cavi — il tasto destro non fa niente.
function _itemFromEvent(e){
    const el = e.target && e.target.closest ? e.target.closest('.rear-item') : null;
    if(!el) return null;
    const key = parseInletKey(el.dataset.pitem);
    return key ? { el, nodeId: key.nodeId, index: key.index } : null;
}

/** Il cavo in corso (o niente). `store._powerLink` = { nodeId, index, justStarted }. */
export function cancelPowerLink(){
    if(!store._powerLink) return false;
    const el = store._powerLink.el;
    if(el && el.classList) el.classList.remove('link-start');
    store._powerLink = null;
    document.body.classList.remove('power-link-mode');
    document.querySelectorAll('.pdu-power-outlet.power-target, .rear-inlet.power-target').forEach(o => o.classList.remove('power-target'));
    document.body.classList.remove('power-link-from-outlet');
    const tl = document.getElementById('temp-link-rack');
    if(tl) tl.setAttribute('d', '');
    return true;
}

// ── Selezionare e togliere un ELEMENTO del retro (ingresso, console, USB, ventola): un clic lo accende, Canc lo toglie (o il cestino della scheda «Retro»). ──
// `store._rearSel` = { kind: 'inlet' | 'item', nodeId, index }: come si guarda, non cosa c'è — non entra nel progetto.
export function clearRearSel(){
    if(!store._rearSel) return false;
    store._rearSel = null;
    renderAll();
    return true;
}

/** Toglie l'elemento selezionato. @returns {boolean} true se ha preso il gesto (anche per dire di no: un visualizzatore non toglie). */
export function deleteRearSelection(){
    const s = store._rearSel;
    if(!s) return false;
    if(isReadOnly()) return true;
    store._rearSel = null;
    deleteRearElement(s.nodeId, s.kind, s.index);
    return true;
}

// ── Selezionare e togliere un cavo, come sul fronte: un clic lo seleziona (si accende), Canc lo toglie. ──
// `store._rearCable` = { pduId, outlet }: è come si guarda, non cosa c'è — non entra nel progetto e non cambia il pannello.
export function clearRearCable(){
    if(!store._rearCable) return false;
    store._rearCable = null;
    renderCables();
    return true;
}

function _selectRearCable(el){
    store._rearSel = null;
    store._rearCable = { pduId: el.dataset.pdu, outlet: Number.parseInt(el.dataset.outlet, 10) };
    // Il cavo e' un oggetto: il clic lo accende sul disegno E ne apre la scheda (un visualizzatore la legge soltanto).
    if(!openPowerCableAt(store._rearCable.pduId, store._rearCable.outlet)) renderCables();
}

/** Toglie il cavo selezionato. @returns {boolean} true se ha preso il gesto (anche per dire di no). */
export function deleteRearCable(){
    const cable = store._rearCable;
    if(!cable) return false;
    if(isReadOnly()) return true;                // un visualizzatore non toglie niente
    const res = removePowerCable(cable.pduId, cable.outlet);
    store._rearCable = null;
    if(res.ok) _showToast(t(res.stillImported ? 'pwi.rear.cableBack' : 'pwi.rear.cableRemoved'), 'ok');
    else if(res.reason === 'imported') { _showToast(t('pwi.rear.cableImported'), 'warn'); renderCables(); }
    else renderCables();
    return true;
}

// Canc sul cavo selezionato, prima di ogni altro gestore del tasto (quello di app.js toglie nodi e cavi di rete: sul retro
// non devono sentirlo). In un campo di testo il tasto è del campo.
document.addEventListener('keydown', (e) => {
    if(e.key !== 'Delete' || (!store._rearCable && !store._rearSel)) return;   // la selezione si azzera cambiando faccia: vale sulla faccia che si guarda
    if(isTextEditingTarget(document.activeElement) || ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement && document.activeElement.tagName)) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if(store._rearSel) deleteRearSelection(); else deleteRearCable();
}, true);

/** @returns {boolean} true = il gesto è stato preso qui, il resto del pointerdown non deve girare */
export function rearPointerDown(e){
    // Sul retro tutto come sempre. Sul fronte i soli gesti sono quelli sugli elementi dichiarati LÌ (si spostano, si selezionano, e da un ingresso col tasto
    // destro parte il cavo verso una presa del PDU) e sui cavi di alimentazione che vi si vedono: il resto del clic non è nostro.
    if(rackFace() !== 'rear'){
        const tgt = e.target && e.target.closest ? e.target : null;
        const onFront = _itemFromEvent(e) || _inletFromEvent(e) || (tgt && tgt.closest('.power-cable-hit, .power-xl')) || (e.button === 2 && tgt && tgt.closest('.pdu-power-outlet'));
        if(!onFront) return false;
    }
    // L'area di clic del cavo lo seleziona. Un click sinistro altrove deseleziona.
    const onCable = e.target && e.target.closest ? e.target.closest('.power-cable-hit') : null;
    if(e.button === 0 && onCable){
        e.preventDefault(); e.stopPropagation();
        _selectRearCable(onCable);
        return true;
    }
    // Un rimando verso l'altro strato (freccia sul bordo o riga dell'elenco): un clic porta di la', sull'apparato dell'altro capo.
    const onAway = e.target && e.target.closest ? e.target.closest('.power-xl') : null;
    if(e.button === 0 && onAway){
        e.preventDefault(); e.stopPropagation();
        const target = nodeById(onAway.dataset.xlNode);
        if(target) selectAndFocusNode(target);   // si va sull'altro strato…
        openPowerCableAt(onAway.dataset.pdu, Number.parseInt(onAway.dataset.outlet, 10));   // …e si apre la scheda del cavo (prima non c'era modo)
        return true;
    }
    if(e.button === 0) clearRearCable();
    if(e.button === 0 && store._rearSel && !_itemFromEvent(e) && !_inletFromEvent(e)) clearRearSel();
    // Un cavo in corso e un click sinistro altrove: si annulla, e il click fa il suo lavoro di sempre.
    if(store._powerLink && e.button === 0 && !(e.target.closest && e.target.closest('.pdu-power-outlet'))) cancelPowerLink();
    // Il cavo partito da una PRESA e tenuto «in mano»: il tasto destro su un ingresso lo chiude al rilascio, non ne fa partire un altro.
    const pending = store._powerLink;
    if(pending && pending.fromOutlet && e.button === 2 && _inletFromEvent(e)){ e.preventDefault(); e.stopPropagation(); return true; }
    // Tasto destro su una presa del PDU: parte un cavo verso l'ingresso di un device (il verso opposto di quello dall'ingresso).
    // L'area di clic di un ALTRO cavo puo' passare sopra la presa: col tasto destro vale la presa che c'e' sotto.
    const under = e.button === 2 && onCable && document.elementsFromPoint
        ? document.elementsFromPoint(e.clientX, e.clientY).find(x => x.closest && x.closest('.pdu-power-outlet')) : null;
    const hitAt = under || e.target;
    const outletCell = e.button === 2 && hitAt && hitAt.closest ? hitAt.closest('.pdu-power-outlet') : null;
    if(outletCell && !isReadOnly()){
        const pduEl = outletCell.closest('.rack-device');
        const pduId = outletCell.dataset.pduNode || (pduEl && pduEl.dataset.id);
        const index = pduEl ? [...pduEl.querySelectorAll('.pdu-power-outlet')].indexOf(outletCell) : -1;
        if(pduId && index >= 0){
            e.preventDefault(); e.stopPropagation();
            cancelPowerLink();
            outletCell.classList.add('link-start');
            store._powerLink = { fromOutlet: { pduId: String(pduId), index }, el: outletCell, justStarted: true };
            document.body.classList.add('power-link-mode', 'power-link-from-outlet');
            return true;
        }
    }
    const item = _itemFromEvent(e);
    if(item){
        if(isReadOnly()){
            // un visualizzatore non sposta niente; se l'elemento è una porta vera, il click la apre come sul frontale
            if(e.button !== 0 || !item.el.dataset.rport) return false;
            e.preventDefault(); e.stopPropagation();
            store.selType = 'port'; store.selId = item.el.dataset.rport; renderAll();
            return true;
        }
        e.preventDefault(); e.stopPropagation();
        if(e.button !== 0) return true;
        _drag = { kind: 'item', nodeId: item.nodeId, index: item.index, el: item.el, x0: e.clientX, y0: e.clientY, moved: false, pos: null };
        return true;
    }
    const hit = _inletFromEvent(e);
    if(!hit) return false;
    if(isReadOnly()) return false;               // un visualizzatore non sposta e non collega: il gesto resta un normale click
    e.preventDefault(); e.stopPropagation();
    if(e.button === 2){
        cancelPowerLink();
        hit.el.classList.add('link-start');
        store._powerLink = { nodeId: hit.nodeId, index: hit.index, el: hit.el, justStarted: true };
        document.body.classList.add('power-link-mode');
        return true;
    }
    if(e.button !== 0) return true;
    _drag = { kind: 'inlet', nodeId: hit.nodeId, index: hit.index, el: hit.el, x0: e.clientX, y0: e.clientY, moved: false, pos: null };
    return true;
}

function _moveInlet(e){
    const d = _drag;
    if(!d.moved){
        const dx = e.clientX - d.x0, dy = e.clientY - d.y0;
        if(dx * dx + dy * dy < DRAG_THRESHOLD_PX * DRAG_THRESHOLD_PX) return;
        d.moved = true;
        d.el.classList.add('dragging');
    }
    const dev = rackDeviceEl(d.nodeId);
    if(!dev) return;
    const r = dev.getBoundingClientRect();
    if(!(r.width > 0 && r.height > 0)) return;
    // La frazione si misura sul riquadro INTERNO (senza il bordo): è quello rispetto a cui il CSS posiziona l'ingresso
    // (`left: x%` del contenitore posizionato). Misurata sul bordo esterno, l'ingresso saltava di un paio di pixel al rilascio.
    const sx = r.width / (dev.offsetWidth || r.width), sy = r.height / (dev.offsetHeight || r.height);
    const left = r.left + dev.clientLeft * sx, top = r.top + dev.clientTop * sy;
    const w = dev.clientWidth * sx, h = dev.clientHeight * sy;
    if(!(w > 0 && h > 0)) return;
    // Un ingresso resta nei limiti fissi di clampInletPos; console e ventole nell'INTERO disegno dentro il retro (la loro misura vera).
    const fx = (e.clientX - left) / w, fy = (e.clientY - top) / h;
    // Un alimentatore a modulo (la cornice attorno all'ingresso) è largo come gli altri elementi: ha anche lui l'INTERO disegno dentro.
    let pos;
    const er = d.el.getBoundingClientRect();
    if(d.kind === 'item' || d.el.classList.contains('module')) pos = clampItemPos(fx, fy, er.width, er.height, w, h);
    else pos = clampInletPos(fx, fy);
    if(!pos) return;
    d.pos = pos;
    d.el.style.left = (pos.x * 100) + '%';
    d.el.style.top = (pos.y * 100) + '%';
    renderCables();            // i cavi seguono l'ingresso mentre si sposta
}

function _moveCable(e){
    const link = store._powerLink;
    const vpEl = document.getElementById('rack-viewport');
    const tl = document.getElementById('temp-link-rack');
    if(!link || !vpEl || !tl) return;
    const from = link.fromOutlet ? link.el : (inletEl(link.nodeId, link.index) || link.el);
    if(!from || !from.isConnected) return;
    const vp = vpEl.getBoundingClientRect(), sr = cableAnchorEl(from).getBoundingClientRect();
    const x1 = sr.left - vp.left + sr.width / 2, y1 = sr.top - vp.top + sr.height / 2;
    tl.setAttribute('d', getRackCablePath(x1, y1, e.clientX - vp.left, e.clientY - vp.top));
    tl.setAttribute('stroke', 'var(--idle-color)');
    const over = document.elementFromPoint(e.clientX, e.clientY);
    const target = over && over.closest ? over.closest(link.fromOutlet ? '.rear-inlet' : '.pdu-power-outlet') : null;
    document.querySelectorAll('.pdu-power-outlet.power-target, .rear-inlet.power-target').forEach(o => { if(o !== target) o.classList.remove('power-target'); });
    if(target) target.classList.add('power-target');
}

/** @returns {boolean} true = il movimento è di un gesto del retro (un ingresso che si trascina, o un cavo che si tira) */
export function rearPointerMove(e){
    if(_drag){ _moveInlet(e); return true; }
    if(store._powerLink){ _moveCable(e); return true; }
    return false;
}

// Il cavo partito dalla PRESA: si chiude su un ingresso del device (stessa scrittura, stessa regola della presa occupata).
function _finishFromOutlet(e){
    const link = store._powerLink;
    const justStarted = link.justStarted;
    link.justStarted = false;
    const over = document.elementFromPoint(e.clientX, e.clientY);
    const inletCell = over && over.closest ? over.closest('.rear-inlet') : null;
    if(!inletCell){
        // Il primo rilascio sul punto di partenza lascia il cavo «in mano»; rilasciato su un device senza ingressi, si dice perché non parte.
        const back = over && over.closest ? over.closest('.pdu-power-outlet') : null;
        if(justStarted && back === link.el) return;
        const dev = over && over.closest ? over.closest('.rack-device') : null;
        cancelPowerLink();
        if(dev && dev.dataset.id && nodeById(dev.dataset.id) && String(dev.dataset.id) !== link.fromOutlet.pduId) _showToast(t('pwi.rear.noInlet', { name: nodeById(dev.dataset.id).name || dev.dataset.id }), 'warn');
        return;
    }
    const key = parseInletKey(inletCell.dataset.pinlet);
    const { pduId, index: outletIndex } = link.fromOutlet;
    const label = link.el && link.el.dataset ? link.el.dataset.pduLabel : '';
    cancelPowerLink();
    if(!key) return;
    const res = connectPowerInlet(key.nodeId, key.index, pduId, outletIndex);
    if(!res.ok && res.reason === 'taken') _showToast(t('pwi.rear.taken', { outlet: label || ('P' + (outletIndex + 1)), who: res.who }), 'warn');
}

function _finishCable(e){
    if(store._powerLink && store._powerLink.fromOutlet) return _finishFromOutlet(e);
    const link = store._powerLink;
    const justStarted = link.justStarted;
    link.justStarted = false;
    const over = document.elementFromPoint(e.clientX, e.clientY);
    const cell = over && over.closest ? over.closest('.pdu-power-outlet') : null;
    if(!cell){
        // Il primo rilascio sul punto di partenza lascia il cavo «in mano» (si può cliccare la presa dopo); altrove, si annulla.
        const back = over && over.closest ? over.closest('.rear-inlet') : null;
        if(!(justStarted && back === link.el)) cancelPowerLink();
        return;
    }
    const pduEl = cell.closest('.rack-device');
    const pduId = cell.dataset.pduNode || (pduEl && pduEl.dataset.id);
    const outlets = pduEl ? [...pduEl.querySelectorAll('.pdu-power-outlet')] : [];
    const outletIndex = outlets.indexOf(cell);
    const { nodeId, index } = link;
    cancelPowerLink();
    if(!pduId || outletIndex < 0) return;
    const res = connectPowerInlet(nodeId, index, pduId, outletIndex);
    if(!res.ok && res.reason === 'taken'){
        _showToast(t('pwi.rear.taken', { outlet: cell.dataset.pduLabel || ('P' + (outletIndex + 1)), who: res.who }), 'warn');
    }
}

// Doppio clic su un elemento del retro: la scheda «Retro» dell'apparato, aperta sulla sua riga.
function _openRearProps(d){
    store.selType = 'node'; store.selId = d.nodeId;   // il primo click di un doppio può aver scelto la porta: qui si apre la riga dell'apparato
    setPropsSectionState('power-inlets', true);
    showPropsSection(d.nodeId, 'power-inlets');
    store._propsExplicit = true;
    switchRightTab('props');
    renderProps();
    const row = document.querySelector(`#props-panel [data-rear-row="${d.kind}:${d.index}"]`);
    if(!row) return;
    row.scrollIntoView({ block: 'center' });
    row.classList.add('rear-row-focus');
}

/** @returns {boolean} true = il rilascio chiude un gesto del retro */
export function rearPointerUp(e){
    if(_drag){
        const d = _drag;
        _drag = null;
        d.el.classList.remove('dragging');
        if(d.moved && d.pos){
            const node = nodeById(d.nodeId);
            const list = node && (d.kind === 'item' ? node.rearItems : node.powerInlets);
            const inlet = Array.isArray(list) ? list[d.index] : null;
            if(inlet && typeof inlet === 'object'){
                pushHistory();
                inlet.x = d.pos.x; inlet.y = d.pos.y;
                markDirty();
            }
            store._rearSel = { kind: d.kind, nodeId: d.nodeId, index: d.index }; store._rearCable = null;
            renderAll();
        } else {
            // Un click senza trascinare: seleziona l'apparato (e ne mostra le proprietà), come un click sul suo telaio, e accende l'elemento.
            // Se l'elemento È una porta vera, mostra le proprietà della PORTA.
            const rport = d.el.dataset.rport;
            if(rport){ store.selType = 'port'; store.selId = rport; } else { store.selType = 'node'; store.selId = d.nodeId; }
            store._rearSel = { kind: d.kind, nodeId: d.nodeId, index: d.index }; store._rearCable = null;
            renderAll();
            const key = `${d.kind}:${d.nodeId}:${d.index}`, now = Date.now();
            const twice = _lastClick.key === key && now - _lastClick.at < DOUBLE_CLICK_MS;
            _lastClick = twice ? { key: '', at: 0 } : { key, at: now };
            if(twice) _openRearProps(d);
        }
        return true;
    }
    if(store._powerLink && e.button === 2){ _finishCable(e); return true; }
    return false;
}

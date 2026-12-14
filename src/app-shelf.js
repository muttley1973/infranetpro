// Ripiano del rack: tessere nel rack, riquadro in planimetria, collegamento degli apparati. Le regole sono in lib/shelf.js.
import { t } from './_bridge.js';
import { store } from './store.js';
import { escapeHTML, floorNodeEl, normalizePortStatus } from './app-util.js';
import { nodeById, getNodeDisplayName, markDirty, pushHistory, _showToast, renderCables, getPortNodeId, _removeNodeById, logAudit } from './app.js';   // cicli benigni: uso solo a runtime
import { renderProps } from './app-properties.js';
import { isReadOnly } from './app-viewer-lock.js';
import { renderAll } from './app-render-core.js';
import { TYPES, typeName } from './app-types.js';
import { registerClickActions, registerChangeActions } from './app-delegation.js';
import { frontOf } from '../lib/rack-pair.js';
import { canSitOnShelf, shelfOf, shelfGuests, rackGuests, guestSpot, frameRect } from '../lib/shelf.js';

const _front = (id) => frontOf(store.state.racks, id);
const _rackOfShelf = (shelf) => (shelf ? store.state.racks.find((r) => r.id === _front(shelf.rackId)) : null);
const _name = (n) => getNodeDisplayName(n) || n.name || n.id;
const _guestsOfRack = (rackId) => rackGuests(store.state.nodes, rackId, _front);

/** Un apparato di un armadio col riquadro chiuso non si disegna in planimetria. */
export function isShelfHidden(n) {
    const rack = _rackOfShelf(shelfOf(store.state.nodes, n));
    return !!(rack && rack.shelfClosed && rack.x !== undefined);
}

// Aggancia e posa a destra dell'armadio. Senza foto per l'annulla: la fa chi chiama.
export function placeOnShelf(shelf, n) {
    const rack = _rackOfShelf(shelf);
    const index = rack ? _guestsOfRack(rack.id).length : 0;
    n.shelfId = shelf.id;
    if (rack && rack.x !== undefined) {
        Object.assign(n, guestSpot(rack, index));
        rack.shelfClosed = false;
    }
}

export function addToShelf(shelfId, nodeId) {
    const shelf = nodeById(shelfId), n = nodeById(nodeId);
    if (!shelf || shelf.type !== 'shelf' || !canSitOnShelf(n) || n.shelfId === shelfId) return false;
    pushHistory();
    placeOnShelf(shelf, n);
    markDirty(); renderAll(); renderProps();
    return true;
}

function removeFromShelf(nodeId) {
    const n = nodeById(nodeId);
    if (!n || !n.shelfId) return;
    pushHistory();
    delete n.shelfId;
    markDirty(); renderAll(); renderProps();
}

// Elimina l'apparato (non solo lo toglie dal ripiano): lo stesso gesto del tasto Canc, con annulla e voce nel registro.
function deleteFromShelf(nodeId) {
    const n = nodeById(nodeId);
    if (!n || isReadOnly()) return;
    pushHistory();
    logAudit('device-remove', { target: _name(n) || n.id, summary: (TYPES[n.type] && TYPES[n.type].name) || n.type });
    _removeNodeById(n.id);
    if (store.selId === n.id) { store.selId = null; store.selType = null; }
    markDirty(); renderAll(); renderProps();
}

// Dove si puo' lasciare un tile della planimetria: il ripiano nel rack, la sua scheda nel pannello, o l'icona dell'armadio.
// `skip` e' il tile trascinato, che sta sotto il puntatore e non deve nascondere il bersaglio.
function _dropTarget(x, y, skip) {
    const el = document.elementsFromPoint(x, y)
        .filter((e) => e !== skip && !(skip && skip.contains(e)))
        .map((e) => e.closest && e.closest('.rack-device.type-shelf, [data-shelf-drop], .floor-rack'))
        .find(Boolean);
    if (!el) return null;
    if (el.classList.contains('floor-rack')) {
        const shelf = store.state.nodes.find((s) => s.type === 'shelf' && _front(s.rackId) === el.dataset.rackid);
        return { el, shelfId: shelf ? shelf.id : '' };
    }
    return { el, shelfId: el.dataset.shelfDrop || el.dataset.id };
}

/** Accende il bersaglio durante il trascinamento (come per le VM). Ritorna true se c'e'. */
export function updateShelfDrop(x, y, nodeId, el) {
    const hit = canSitOnShelf(nodeById(nodeId)) ? _dropTarget(x, y, el) : null;
    clearShelfDrop();
    if (hit && hit.shelfId) hit.el.classList.add('shelf-drop');
    return !!(hit && hit.shelfId);
}

export function clearShelfDrop() {
    for (const el of document.querySelectorAll('.shelf-drop')) el.classList.remove('shelf-drop');
}

/** Rilascio: mette l'apparato sul ripiano. `origin` e' dove stava il tile: l'annulla lo riporta li'. */
export function dropOnShelf(nodeId, x, y, origin, el) {
    clearShelfDrop();
    const n = nodeById(nodeId);
    if (!canSitOnShelf(n)) return false;
    const hit = _dropTarget(x, y, el);
    if (!hit) return false;
    if (!hit.shelfId) { _showToast(t('shelf.noShelf'), 'warn'); return false; }
    if (origin) { n.x = origin.x; n.y = origin.y; }
    return addToShelf(hit.shelfId, nodeId);
}

/** L'armadio si sposta: i suoi apparati lo seguono. */
export function moveShelfGuests(rackId, dx, dy) {
    if (!dx && !dy) return;
    for (const n of _guestsOfRack(rackId)) {
        n.x += dx; n.y += dy;
        const el = floorNodeEl(n.id);
        if (el) { el.style.left = `${n.x}px`; el.style.top = `${n.y}px`; }
    }
    const frame = document.querySelector(`.floor-shelf-frame[data-frame="${rackId}"]`);
    if (frame) { frame.style.left = `${parseFloat(frame.style.left) + dx}px`; frame.style.top = `${parseFloat(frame.style.top) + dy}px`; }
    renderCables();
}

// La scatola di un oggetto COM'E' DISEGNATO, in coordinate della planimetria: icone e tile hanno il punto d'ancoraggio al
// centro (trasformazione CSS), quindi x/y non sono l'angolo. Non ancora impaginato (vista nascosta): il punto e una misura tipica.
function _box(layer, el, x, y){
    const r = el && el.getBoundingClientRect(), o = layer.getBoundingClientRect(), z = (r && el.offsetWidth) ? r.width / el.offsetWidth : 1;   // la scala che si VEDE
    if(!r || !r.width) return { x: x - 45, y: y - 26, w: 90, h: 52 };
    return { x: (r.left - o.left) / z, y: (r.top - o.top) / z, w: r.width / z, h: r.height / z };
}

/** I riquadri in planimetria, dietro agli oggetti. Si chiama dopo che tile e icone dei rack sono nel DOM. */
export function buildShelfFrames(layer) {
    for (const old of Array.from(layer.querySelectorAll('.floor-shelf-frame'))) old.remove();
    for (const rack of store.state.racks) {
        if (rack.x === undefined || _front(rack.id) !== rack.id) continue;
        const guests = _guestsOfRack(rack.id);
        if (!guests.length) continue;
        const closed = !!rack.shelfClosed;
        const icon = document.querySelector(`.floor-rack[data-rackid="${rack.id}"]`);
        const boxes = [_box(layer, icon, rack.x, rack.y)];
        if (!closed) for (const n of guests) boxes.push(_box(layer, floorNodeEl(n.id), n.x, n.y));
        const r = frameRect(boxes);
        const el = document.createElement('div');
        el.className = 'floor-shelf-frame';
        el.dataset.frame = rack.id;
        el.style.cssText = `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;
        el.innerHTML = `<button type="button" class="floor-shelf-toggle" data-act="shelf-toggle" data-rack="${escapeHTML(rack.id)}" data-tip="${escapeHTML(t(closed ? 'shelf.open' : 'shelf.close'))}"><i class="fas ${closed ? 'fa-chevron-down' : 'fa-chevron-up'}"></i> ${closed ? `+${Number(guests.length)}` : ''}</button>`;
        layer.appendChild(el);
    }
}

// L'icona ha la classe e quindi il COLORE di quella in planimetria; un guasto o un link che manca si vedono anche qui.
// Nel rack la tessera non ha `data-act`: i suoi clic (uno seleziona, due aprono le proprietà) li legge app-pointer.
function _tileHtml(n) {
    const icon = (TYPES[n.type] && TYPES[n.type].icon) || 'fa-cube';
    const pi = store.state.ports[`${n.id}-1`] || {};
    const state = (n.ports === 1) ? normalizePortStatus(pi.statusOvr ?? pi.status) : '';
    return `<button type="button" class="shelf-tile" data-nid="${escapeHTML(n.id)}" data-tip="${escapeHTML(_name(n))}"><i class="fas ${escapeHTML(icon)} icon ${escapeHTML(state)}"></i><span>${escapeHTML(_name(n))}</span></button>`;
}

/** Il frontale del ripiano nel rack: una tessera per apparato. */
export function shelfFaceHtml(n) {
    let tiles = '';
    for (const g of shelfGuests(store.state.nodes, n.id)) tiles += _tileHtml(g);
    return `<div class="shelf-face">${tiles}</div>`;
}

/** Le tessere salgono nelle U del ripiano; quelle che non ci stanno più sono tagliate: lo dice un «+N» in alto a destra. Dopo il layout. */
export function markShelfOverflow(root) {
    for (const face of root.querySelectorAll('.shelf-face')) {
        const host = face.parentElement;   // fuori dalla faccia: con `wrap-reverse` la faccia scorre verso l'alto e porterebbe con sé il segno
        for (const old of host.querySelectorAll(':scope > .shelf-more')) old.remove();
        const top = face.getBoundingClientRect().top;
        let cut = 0;
        for (const tile of face.querySelectorAll('.shelf-tile')) if (tile.getBoundingClientRect().top < top - 1) cut++;
        if (!cut) continue;
        const more = document.createElement('span');
        more.className = 'shelf-more';
        more.textContent = `+${cut}`;
        more.dataset.tip = t('shelf.more');
        host.appendChild(more);
    }
}

// A cosa e' cablato l'apparato: «Switch · porta 6» (il primo cavo trovato sulle sue porte). '' se non ha cavi.
function _cabledTo(n) {
    const mine = (pid) => String(pid).startsWith(`${n.id}-`);
    const link = store.state.links.find((l) => mine(l.src) || mine(l.dst));
    if (!link) return '';
    const other = mine(link.src) ? link.dst : link.src;
    const peer = nodeById(getPortNodeId(other));
    return peer ? `${_name(peer)} · ${String(other).slice(peer.id.length + 1)}` : '';
}

// La riga del pannello: le informazioni principali, solo quelle che ci sono. Prende la classe `shelf-tile` per il colore dell'icona.
function _rowHtml(n) {
    const icon = (TYPES[n.type] && TYPES[n.type].icon) || 'fa-cube';
    const first = [typeName(n.type), n.ip, [n.brand, n.model].filter(Boolean).join(' ')].filter(Boolean).join(' · ');
    const cable = _cabledTo(n);
    const second = [n.mac, cable ? t('shelf.cabledTo', { port: cable }) : ''].filter(Boolean).join(' · ');
    return `<div class="shelf-row"><button type="button" class="shelf-tile shelf-card" data-act="shelf-select" data-nid="${escapeHTML(n.id)}"><i class="fas ${escapeHTML(icon)} icon"></i><span class="shelf-card-text"><strong>${escapeHTML(_name(n))}</strong><small>${escapeHTML(first)}</small><small>${escapeHTML(second)}</small></span></button><button type="button" class="toolbar-btn" data-act="shelf-remove" data-nid="${escapeHTML(n.id)}" data-tip="${escapeHTML(t('shelf.removeTip'))}" aria-label="${escapeHTML(t('shelf.remove'))}"><i class="fas fa-arrow-right-from-bracket"></i></button><button type="button" class="toolbar-btn" data-act="shelf-delete" data-nid="${escapeHTML(n.id)}" data-tip="${escapeHTML(t('common.delete'))}" aria-label="${escapeHTML(t('common.delete'))}" style="color:var(--fault-color)"><i class="fas fa-trash-alt"></i></button></div>`;
}

function _optionHtml(n) {
    return `<option value="${escapeHTML(n.id)}">${escapeHTML(_name(n))}${n.ip ? ` · ${escapeHTML(n.ip)}` : ''}</option>`;
}

/** La scheda del pannello Proprieta' del ripiano. */
export function shelfSectionHtml(n) {
    let rows = '', options = '';
    for (const g of shelfGuests(store.state.nodes, n.id)) rows += _rowHtml(g);
    for (const f of store.state.nodes) if (canSitOnShelf(f) && !shelfOf(store.state.nodes, f)) options += _optionHtml(f);
    const head = `<div class="prop-group shelf-section" data-shelf-drop="${escapeHTML(n.id)}"><label>${escapeHTML(t('shelf.title'))}</label>`;
    const pick = `<select data-change="shelf-add" data-nid="${escapeHTML(n.id)}"><option value="">${escapeHTML(t('shelf.add'))}</option>`;
    return head + rows + pick + options + '</select></div>';
}

/** Nel pannello di un apparato che sta su un ripiano: dove sta, e come toglierlo. */
export function shelfGuestHtml(n) {
    const shelf = shelfOf(store.state.nodes, n);
    if (!shelf) return '';
    const rack = _rackOfShelf(shelf);
    return `<div class="shelf-where"><span><i class="fas fa-server"></i> ${escapeHTML(t('shelf.onShelf', { shelf: _name(shelf), rack: (rack && rack.name) || '' }))}</span><button type="button" class="toolbar-btn" data-act="shelf-remove" data-nid="${escapeHTML(n.id)}">${escapeHTML(t('shelf.remove'))}</button></div>`;
}

registerClickActions({
    'shelf-select': (el) => { store.selType = 'node'; store.selId = el.dataset.nid; renderAll(); renderProps(); },
    'shelf-remove': (el) => removeFromShelf(el.dataset.nid),
    'shelf-delete': (el) => deleteFromShelf(el.dataset.nid),
    'shelf-toggle': (el) => {
        const rack = store.state.racks.find((r) => r.id === el.dataset.rack);
        if (!rack) return;
        pushHistory();
        rack.shelfClosed = !rack.shelfClosed;
        markDirty(); renderAll();
    },
});
registerChangeActions({
    'shelf-add': (el) => { if (el.value) addToShelf(el.dataset.nid, el.value); },
});

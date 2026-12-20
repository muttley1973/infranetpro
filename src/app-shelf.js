// Ripiano del rack: tessere nel rack, riquadro in planimetria, collegamento degli apparati. Le regole sono in lib/shelf.js.
import { t } from './_bridge.js';
import { store } from './store.js';
import { escapeHTML, floorNodeEl } from './app-util.js';
import { nodeById, getNodeDisplayName, markDirty, pushHistory, renderCables, getPortNodeId, _removeNodeById, logAudit } from './app.js';   // cicli benigni: uso solo a runtime
import { renderProps } from './app-properties.js';
import { isReadOnly } from './app-viewer-lock.js';
import { renderAll } from './app-render-core.js';
import { TYPES, typeName } from './app-types.js';
import { registerClickActions, registerChangeActions } from './app-delegation.js';
import { frontOf } from '../lib/rack-pair.js';
import { focusNode, renderRackTabs, toggleRackPanel } from './app-search-zoom-rack.js';
import { switchRightTab } from './app-props-tabs.js';
import { canSitOnShelf, shelfOf, shelfGuests, rackGuests, freeGuestSpot } from '../lib/shelf.js';

const _front = (id) => frontOf(store.state.racks, id);
const _rackOfShelf = (shelf) => (shelf ? store.state.racks.find((r) => r.id === _front(shelf.rackId)) : null);
const _name = (n) => getNodeDisplayName(n) || n.name || n.id;
const _guestsOfRack = (rackId) => rackGuests(store.state.nodes, rackId, _front);

/** L'armadio (posato in planimetria) sul cui ripiano sta l'apparato, o null. */
export function shelfRackOf(n) {
    const rack = _rackOfShelf(shelfOf(store.state.nodes, n));
    return rack && rack.x !== undefined ? rack : null;
}

/** Lo strato di rack (davanti o dietro) del ripiano su cui sta l'apparato, o null: è dove si vede la sua scheda. */
export function shelfLayerOf(n) {
    const shelf = shelfOf(store.state.nodes, n);
    return shelf ? shelf.rackId : null;
}

/** Ciò che sta su un ripiano sta dentro l'armadio: accanto non si disegna, né in planimetria né in Topologia; cavi e linee arrivano sull'armadio. */
export function isShelfHidden(n) {
    return !!shelfRackOf(n);
}

// Aggancia e posa a destra dell'armadio. Senza foto per l'annulla: la fa chi chiama.
export function placeOnShelf(shelf, n) {
    const rack = _rackOfShelf(shelf);
    n.shelfId = shelf.id;
    // Il posto accanto all'armadio è quello in cui ricomparirà quando lo si toglie dal ripiano.
    if (rack && rack.x !== undefined) Object.assign(n, freeGuestSpot(rack, store.state.nodes, n));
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

// Dove si puo' lasciare un tile della planimetria: il ripiano nel rack o il suo elenco nel pannello. L'icona dell'armadio NON lo e' (16/12):
// sul ripiano si mette entrando. `skip` e' il tile trascinato, che sta sotto il puntatore e non deve nascondere il bersaglio.
function _dropTarget(x, y, skip) {
    const el = document.elementsFromPoint(x, y)
        .filter((e) => e !== skip && !(skip && skip.contains(e)))
        .map((e) => e.closest && e.closest('.rack-device.type-shelf, [data-shelf-drop]'))
        .find(Boolean);
    return el ? { el, shelfId: el.dataset.shelfDrop || el.dataset.id } : null;
}

/** Accende il bersaglio durante il trascinamento (come per le VM). Ritorna true se c'e'. */
export function updateShelfDrop(x, y, nodeId, el) {
    const hit = canSitOnShelf(nodeById(nodeId)) ? _dropTarget(x, y, el) : null;
    clearShelfDrop();
    if (hit) hit.el.classList.add('shelf-drop');
    return !!hit;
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
    if (origin) { n.x = origin.x; n.y = origin.y; }
    const inPanel = hit.el.hasAttribute('data-shelf-drop');
    if (!addToShelf(hit.shelfId, nodeId)) return false;
    // Lasciato sul blocco del pannello: il trascinamento aveva scelto l'apparato e il pannello restava com'era; si torna sul ripiano, con l'elenco aggiornato.
    if (inPanel) { store.selType = 'node'; store.selId = hit.shelfId; store._propsExplicit = true; renderAll(); renderProps(); }
    return true;
}

/** L'armadio si sposta: i suoi apparati lo seguono. */
export function moveShelfGuests(rackId, dx, dy) {
    if (!dx && !dy) return;
    for (const n of _guestsOfRack(rackId)) {
        n.x += dx; n.y += dy;
        const el = floorNodeEl(n.id);
        if (el) { el.style.left = `${n.x}px`; el.style.top = `${n.y}px`; }
    }
    renderCables();
}

/** Quanti apparati stanno sui ripiani dell'armadio: un numero verde sotto il totale della sua icona; un clic apre l'armadio, dove si vedono. */
export function buildShelfCounts() {
    for (const old of document.querySelectorAll('.floor-shelf-count')) old.remove();
    for (const rack of store.state.racks) {
        if (rack.x === undefined || _front(rack.id) !== rack.id) continue;
        const guests = _guestsOfRack(rack.id);
        const icon = guests.length ? document.querySelector(`.floor-rack[data-rackid="${rack.id}"] .floor-rack-icon`) : null;
        if (!icon) continue;
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'floor-shelf-count';
        Object.assign(b.dataset, { act: 'shelf-open', rack: rack.id, tip: t('shelf.open') });
        b.textContent = `+${guests.length}`;
        icon.appendChild(b);
    }
}

/**
 * Porta a vedere un ripiano: apre il pannello di destra sul suo rack e ci sposta la vista (una vista rimasta altrove lo lascerebbe fuori).
 * `shelf` è quello cercato; senza, il primo dell'armadio con qualcosa sopra. La selezione non si tocca.
 */
export function openShelfRack(rackId, shelf = _fullShelf(rackId)) {
    if (store._rackCollapsed) toggleRackPanel();
    const id = shelf ? shelf.rackId : rackId;   // in una coppia il ripiano può essere sullo strato dietro
    if (store.state.currentRack !== id) { store.state.currentRack = id; renderRackTabs(); }
    switchRightTab('rack');
    renderAll();
    if (shelf) focusNode(shelf);
}
const _fullShelf = (rackId) => store.state.nodes.find((n) => n.type === 'shelf' && _front(n.rackId) === rackId && shelfGuests(store.state.nodes, n.id).length);

/** Il frontale del ripiano nel rack: una scheda per apparato, disegnata da chi disegna la planimetria (`card`): le stesse cose del suo riquadro. */
export function shelfFaceHtml(n, card) {
    let tiles = '';
    for (const g of shelfGuests(store.state.nodes, n.id)) tiles += card(g);
    return `<div class="shelf-face">${tiles}</div>`;
}

/** Le tessere salgono nelle U del ripiano; quelle che non ci stanno più sono tagliate: lo dice un «+N» in alto a destra. Dopo il layout. */
export function markShelfOverflow(root) {
    for (const face of root.querySelectorAll('.shelf-face')) {
        const host = face.parentElement;   // fuori dalla faccia: con `wrap-reverse` la faccia scorre verso l'alto e porterebbe con sé il segno
        for (const old of host.querySelectorAll(':scope > .shelf-more')) old.remove();
        const top = face.getBoundingClientRect().top;
        let cut = 0;
        // Tagliata = fuori dalla faccia per piu' di META' della sua altezza: una tessera che sporge di un paio di pixel (ripiano da 1U) si vede
        // tutta, e non e' un apparato nascosto.
        for (const tile of face.querySelectorAll('.shelf-tile')) { const r = tile.getBoundingClientRect(); if (r.top < top - r.height / 2) cut++; }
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
    const pick = `<select data-change="shelf-add" data-no-manual="1" data-nid="${escapeHTML(n.id)}"><option value="">${escapeHTML(t('shelf.add'))}</option>`;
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
    'shelf-open': (el) => openShelfRack(el.dataset.rack),
});
registerChangeActions({
    'shelf-add': (el) => { if (el.value) addToShelf(el.dataset.nid, el.value); },
});

// ============================================================
// INPUT — DRAG & DROP + POINTER EVENTS              [modulo ESM, ex lib/app-pointer.js]
// onDragStart/handleDrop (palette → floor/rack), handlePointerDown/Move/Up
// (selezione, drag threshold 5px, pan, link RMB), dblclick manuali via timestamp,
// handleDoubleClick/handleFloorDoubleClick, _cancelLink/_tryFinishLink, trace() BFS.
// Tutto lo stato input (dragNode, linkStart, isPanning*, _spaceDown, ...) vive su
// window (var in app.js): scritto qui via win.*, bare-letto dai classic e da app.js.
// ============================================================
import { win, expose, t } from './_bridge.js';
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { nodeById, markDirty, getNodeByPortId, getPortNodeId, getNodeDisplayName, pushHistory, takeSnapshot, recordSnapshot, renderCables, _invalidateIdx, switchRightTab, _showToast, _linksForPort, _nextNodeId, _isRadioPid, logAudit, _renderModeIndicator, _promoteLinkToManual, canAddConnection, _createLinkRecord, getPortMaxConnections, getNodeRackSize, getRackSize, _validateWallPortConnection, _cableAutoLabel } from './app.js';   // ritiro ponte: funzioni del nucleo (ex win.*)
import { propagateVlans, setVlanFilter } from './app-vlan-autopoll.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderTopoOverlay } from './app-topology-overlay.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { seedPortActive } from '../lib/port-state.js';   // il cavo semina «attiva», mai sopra a una misura
import { showAlert } from './app-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { armOutletDrag } from './app-pdu-outlets.js';   // le prese di una PDU si trascinano
import { renderProps } from './app-properties.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { registerDragstartActions } from './app-delegation.js';   // ASSE B: palette drag via event delegation
import { renderAll, rackUPx, isRackPort, getRackCablePath, getCablePath, renderScope } from './app-render-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { TYPES, _ensureNodeSpec } from './app-types.js';   // ritiro ponte fase 1: catalogo tipi (ex TYPES)
import { absorbNodeAsVm } from './app-hypervisor.js';   // import di un tile come VM (drop sulla zona nel pannello host)
import { focusNode, renderRackTabs, switchRack, toggleRackPanel, updateTransforms } from './app-search-zoom-rack.js';   // ritiro ponte: funzioni rack/zoom/search (ex win.*)
import { moveShelfGuests, dropOnShelf, updateShelfDrop, clearShelfDrop, placeOnShelf } from './app-shelf.js';
import { canSitOnShelf, dropBackKey } from '../lib/shelf.js';
import { closePop, _hideTopoTip, clearTraceHint } from './app-popup.js';   // ritiro ponte: funzioni foglia UI/vlan/popup (ex win.*)
import { _isLeafEndpoint, _autoLinkEndpoint } from './app-autolink.js';   // ritiro ponte: funzioni nucleo/tipi/autolink (ex win.*)
import { _routingPickPort } from './app-cabling-editor.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { _focusLagForPort, _toggleLagPort } from './app-ports.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { _clearTopoHighlight, _highlightTopoLinks } from './app-topology-discover.js';   // ritiro ponte: coda funzioni A (batch 2/2) (ex win.*)
import { _assignWirelessBss } from './app-wifi.js';   // ritiro ponte: coda funzioni A (batch 2/2) (ex win.*)
import { _resolveRackOverlap } from './app-topology-crawl.js';   // ritiro ponte: coda funzioni A (batch 2/2) (ex win.*)
import { rearPointerDown, rearPointerMove, rearPointerUp, cancelPowerLink } from './app-rear-pointer.js';   // il retro del rack: sposta un ingresso (sinistro), tira un cavo fino al PDU (destro)
import { rearLibraryDrop } from './app-rear-library.js';   // la scheda «Moduli» della libreria: una tessera rilasciata sul rack
import { isReadOnly } from './app-viewer-lock.js';   // si puo' scrivere? Non con un account visualizzatore, e non mentre la pagina mostra il PASSATO (Time Machine): i gesti che modificano il progetto non partono
import { snapFloor } from '../lib/floor-snap.js';   // aggancio alla griglia: regola unica condivisa con piazza-rack/segmento/sotto-barra
import { portAnchorEl, floorNodeEl, rackDeviceEl, isDrawable, FLOOR_NODE_SEL } from './app-util.js';   // ancore visuali: data-pid/data-id sono dual-use, il primo del documento è spesso un controllo del pannello

// soglia drag/click (px): unico lettore era questo modulo → module-local
// Un dito trema: appoggiato "fermo" si muove di qualche pixel, e con 5px un tap
// sarebbe un trascinamento (l'apparato si sposta, il doppio tap non scatta). Col
// mouse resta 5, la soglia di sempre.
const _DRAG_THRESHOLD_PX = 5;
const _DRAG_THRESHOLD_TOUCH_PX = 10;
const _dragThresholdPx = e => (e && e.pointerType === 'touch') ? _DRAG_THRESHOLD_TOUCH_PX : _DRAG_THRESHOLD_PX;
// Col dito "tocco sul vuoto = deseleziona" si decide al RILASCIO, non all'appoggio:
// il primo dito di un pinch (o di una panoramica) atterra sempre sul vuoto, e
// deselezionare gia' li' toglierebbe selezione e filtro VLAN a chi sta solo zoomando.
// Col mouse resta all'appoggio, come sempre. Stato di MODULO (lo leggono solo
// down=set e up=commit).
let _deselectOnTap = false;
// Ultimo punto noto del puntatore: un pointercancel non porta coordinate affidabili.
let _lastPt = null;

// ── PRESSIONE LUNGA per afferrare (solo dito) ───────────────────────────────────────────────
// Col mouse un apparato si afferra al primo contatto. Col dito NO: i due dita di un pinch non
// atterrano mai nello stesso istante, e il primo — spesso proprio sopra un apparato, perche' nel
// rack gli apparati coprono quasi tutta la vista — bastava che si spostasse di 10px prima
// dell'arrivo del secondo per trascinare l'apparato di unita', cioe' per modificare il documento
// mentre si voleva solo ingrandire. Per questo l'apparato (e una stanza, e l'icona di un rack)
// si afferra tenendolo premuto _TOUCH_HOLD_MS, e si vede che e' "sollevato"; un dito che si muove
// PRIMA di allora vuole far scorrere la vista, e la fa scorrere. E' il modello delle mappe e
// delle bacheche sul telefono. La maniglia di ridimensionamento resta immediata: e' un gesto
// esplicito su un bersaglio che esiste solo per quello.
// _holdReady vale true quando non c'e' niente da aspettare (mouse, penna, nessun gesto).
const _TOUCH_HOLD_MS = 300;
let _holdTimer = 0;
let _holdReady = true;
export function cancelTouchHold(){
    clearTimeout(_holdTimer); _holdTimer = 0; _holdReady = true;
    document.querySelectorAll('.touch-lifted').forEach(el => el.classList.remove('touch-lifted'));
}
function _startTouchHold(e){
    if(e.pointerType !== 'touch') return;   // mouse/penna: si afferra subito, come sempre
    if(isReadOnly()) return;                  // un visualizzatore non solleva niente: il dito scorre la vista
    _holdReady = false;
    _holdTimer = setTimeout(() => {
        _holdTimer = 0;
        if(!(store.dragNode || store.dragRack)) return;   // il gesto non c'e' piu' (pinch, panoramica, rilascio)
        _holdReady = true;
        let el;
        if(store.dragRack) el = document.querySelector(`.floor-rack[data-rackid="${store.dragRack}"]`);
        else {
            const n = nodeById(store.dragNode);
            el = (n && TYPES[n.type] && TYPES[n.type].isRack) ? rackDeviceEl(store.dragNode) : floorNodeEl(store.dragNode);
        }
        if(el) el.classList.add('touch-lifted');
    }, _TOUCH_HOLD_MS);
}
// Il dito si e' mosso oltre la soglia PRIMA della pressione lunga: non voleva afferrare, voleva
// scorrere. L'apparato resta dov'e' e il gesto diventa la panoramica del suo canvas (rack o
// mappa), partendo dal punto del tocco cosi' la vista non perde i primi pixel.
function _dragBecomesPan(){
    const p = store._dragDownPt;
    const n = store.dragNode ? nodeById(store.dragNode) : null;
    const inRack = !!(n && TYPES[n.type] && TYPES[n.type].isRack);
    store.dragNode = null; store.dragRack = null;
    cancelTouchHold();
    if(inRack){
        store.isPanningRack = true;
        store.rackPanStart = { x:p.x, y:p.y, x0:store.state.rackView.x||0, y0:store.state.rackView.y||0 };
        document.body.classList.add('rack-panning');
        const rv = document.getElementById('rack-viewport'); if(rv) rv.style.cursor = 'grabbing';
    } else {
        store.isPanningFloor = true;
        store.panStart = { x:p.x - store.state.floorView.x, y:p.y - store.state.floorView.y };
        const fp = document.getElementById('floorplan'); if(fp) fp.style.cursor = 'grabbing';
    }
}

// Doppio click su un nodo floor: rilevamento MANUALE via timestamp. Il dblclick
// nativo NON scatta sui nodi floor — il single click chiama renderAll→renderFloor
// che fa `innerHTML=''` e ricrea l'elemento del nodo TRA i due click, quindi il
// browser vede due click su elementi DIVERSI e non emette dblclick. Stesso schema
// gia' usato per il device rack (handlePointerDown) e le porte floor/rack.
let _floorDblId = null, _floorDblTime = 0;
const _FLOOR_DBL_MS = 350;
// Posizione del nodo floor PRIMA del drag: se il drag finisce in un'area "sbagliata"
// (pannello/sidebar/fuori, NON la zona import né la planimetria) il device ci torna,
// invece di restare "perso" sotto il pannello.
let _floorDragOrigin = null;
// La foto del progetto presa quando il trascinamento si ARMA (> soglia), cioe' PRIMA del primo movimento. Non si
// registra subito: un trascinamento puo' finire dov'era, fuori dalla planimetria (il tile torna a casa) o rifiutato
// (e' gia' una VM, non e' idoneo), e un punto registrato in partenza restava li' — «Annulla» acceso a vuoto, e il
// ripeti buttato — per un gesto che non ha cambiato niente. Si registra a fine gesto, e solo se il progetto e'
// cambiato (v. _commitDragHistory). Stato di MODULO: lo scrivono l'arma e il rilascio, nessun altro.
let _dragSnap = null;
// Fine di un trascinamento ARMATO: se il progetto e' cambiato, la foto di partenza diventa il punto di annulla e il
// documento e' sporco; se no, niente — ne' punto ne' «Salva». Ritorna true se qualcosa e' cambiato.
function _commitDragHistory(){
    const before = _dragSnap; _dragSnap = null;
    if(before === null || takeSnapshot() === before) return false;
    recordSnapshot(before);
    markDirty();
    return true;
}
// Apre le Proprieta' di un nodo floor (doppio click): seleziona, evidenzia il run,
// intent esplicito (uniforme col rack) → switcha al pannello Proprieta'. Condiviso
// dal doppio click manuale (pointerdown) e da handleFloorDoubleClick (fallback) →
// l'unico `store._propsExplicit=true` del floor vive qui (niente +1 sul ponte).
function _openFloorNodeProps(id){
    store.dragNode = null;
    store.selType = 'node'; store.selId = id;
    store.highPath.clear(); _traceNodeFloor(id);   // evidenzia il run alla selezione nodo
    _renderModeIndicator();
    store._propsExplicit = true;
    switchRightTab('props');
    renderProps();
}

let _tileDblId = null, _tileDblTime = 0;
function _shelfTileDown(id){
    const now = Date.now();
    if(_tileDblId === id && now - _tileDblTime < 350){ _tileDblId = null; _tileDblTime = 0; _openFloorNodeProps(id); return; }
    _tileDblId = id; _tileDblTime = now;
    store.dragNode = null; store.selType = 'node'; store.selId = id;
    store._propsExplicit = false;
    renderScope('selection');
}

function _openPduOutletProps(selection){
    store.dragNode = null;
    store.selType = 'pdu-outlet';
    store.selId = selection;
    store._propsExplicit = true;
    switchRightTab('props');
    renderAll();
    renderProps();
}


// ── Import VM: trascina un tile sulla drop-zone del pannello host ─────
// Il bersaglio NON è un tile sul floor ma una "zona di rilascio" nel pannello
// Proprietà dell'host (sezione Macchine virtuali) → vale per host su floor E in
// rack, senza drag cross-vista. _vmDropHost = id host della zona sotto il cursore.
// Stato di MODULO (lo leggono solo move=set e up=commit) → niente ponte. Funziona
// perché afferrare un tile del floor NON ri-renderizza il pannello (selId cambia
// ma renderProps non parte durante un drag armato): la zona resta sotto il cursore.
// Manual-first: assorbe solo su gesto esplicito dell'utente.
let _vmDropHost = null;
// Le zone di un host possono essere due (il riquadro sul riepilogo e la sezione nell'area): se ne vede una, si accendono entrambe.
function _vmDropZoneEls(hostId){ return [...document.querySelectorAll(`[data-vm-dropzone][data-host-id="${hostId}"]`)]; }
function _setVmDropTarget(hostId){
    if(_vmDropHost === hostId) return;
    if(_vmDropHost){ for(const p of _vmDropZoneEls(_vmDropHost)) p.classList.remove('active'); }
    _vmDropHost = hostId || null;
    if(_vmDropHost){ for(const el of _vmDropZoneEls(_vmDropHost)) el.classList.add('active'); }
}
// "Fantasma" di trascinamento: il tile floor è clippato da #floorplan (overflow
// hidden) e #floor-canvas ha un transform → non può comparire SOPRA il pannello
// Proprietà (z-index più alto). Quando il cursore entra nel pannello mostriamo un
// piccolo chip fixed col nome del device, così si vede cosa stai trascinando sulla
// drop-zone (prima il device "spariva sotto" il pannello).
let _vmDragGhost = null;
function _vmShowGhost(e, n){
    if(!_vmDragGhost){
        _vmDragGhost = document.createElement('div');
        _vmDragGhost.className = 'vm-drag-ghost';
        _vmDragGhost.innerHTML = '<i class="fas fa-arrow-right-to-bracket"></i> <span></span>';
        document.body.appendChild(_vmDragGhost);
    }
    _vmDragGhost.querySelector('span').textContent = getNodeDisplayName(n) || (n && n.name) || 'VM';
    _vmDragGhost.style.left = e.clientX + 'px';
    _vmDragGhost.style.top = e.clientY + 'px';
    _vmDragGhost.style.display = 'flex';
}
function _vmHideGhost(){ if(_vmDragGhost) _vmDragGhost.style.display = 'none'; }
function _clearVmDropTarget(){ _setVmDropTarget(null); _vmHideGhost(); }
// Durante il drag di un tile floor assorbibile (non-host, con MAC): se il cursore
// è sopra una drop-zone VM, evidenziala come bersaglio; e se è sopra il pannello
// (dove il tile clippa via) mostra il fantasma col nome. Altrimenti pulisci.
function _updateVmDropTarget(e, n, el){
    if(!_vmAbsorbEligible(n) || !el){ _clearVmDropTarget(); return; }
    const pe = el.style.pointerEvents; el.style.pointerEvents = 'none';   // elementFromPoint deve vedere ciò che sta SOTTO il tile
    const under = document.elementFromPoint(e.clientX, e.clientY);
    el.style.pointerEvents = pe;
    const dz = under && under.closest ? under.closest('[data-vm-dropzone]') : null;
    const overPanel = under && under.closest ? under.closest('#rack-view') : null;
    _setVmDropTarget(dz ? dz.getAttribute('data-host-id') : null);
    if(overPanel) _vmShowGhost(e, n); else _vmHideGhost();
}
// Una sorgente è "assorbibile" come VM solo se è un tile FLOOR con un'IDENTITÀ di
// rete — MAC oppure IP/host SNMP: i device importati cross-subnet via SNMP non hanno
// MAC (l'ARP non attraversa il router) ma sono device reali e documentati; il MAC
// nella VM resta facoltativo come nell'editor. E NON dev'essere essa stessa un host
// né un passivo senza IP (no host-in-host, no patch panel/passacavo). Il vincolo
// isFloor preserva la semantica originaria (il rilevamento girava solo nel ramo
// floor del move) ora che il check di rilascio vale per qualunque drag.
// ⚠️ `hostsVms` qui vuol dire «è un tipo che ospita VM» (quindi non è esso stesso
// una VM). Dal 2026-08-20 lo sono anche storage, server e NAS da tavolo: sul
// pavimento questo esclude il solo `nasdesktop`, e di proposito.
function _vmAbsorbEligible(n){
    const def = n && TYPES[n.type];
    const identity = !!(n && (n.mac || n.ip || (n.integration && n.integration.host)));
    return !!(identity && def && def.isFloor && !def.hostsVms && !(def.isPassive && !def.hasIP));
}
// Hit-test AUTORITATIVO al pointerup. Nasconde un attimo il tile trascinato e il fantasma
// (entrambi sotto/vicino al cursore) e ispeziona il PUNTO DI RILASCIO. Ritorna:
//   • host    = id host se sotto c'è la sua drop-zone VM e la sorgente è idonea → assorbi;
//   • onFloor = true se sotto c'è la planimetria (#floorplan) → riposizionamento valido.
// Tutto il resto (pannello, sidebar, fuori finestra) = area "sbagliata" → il device torna
// a casa. È la verità sul "dove ho rilasciato", non lo stato dei move (su un drag veloce
// può restare "dentro la zona" anche se rilasci fuori).
function _vmDropTargetAtPoint(x, y, dragId){
    const restore = [];
    const tile = floorNodeEl(dragId);
    if(tile){ restore.push([tile, tile.style.pointerEvents]); tile.style.pointerEvents = 'none'; }
    if(_vmDragGhost){ restore.push([_vmDragGhost, _vmDragGhost.style.pointerEvents]); _vmDragGhost.style.pointerEvents = 'none'; }
    const under = document.elementFromPoint(x, y);
    for(const [node, prev] of restore) node.style.pointerEvents = prev;
    const dz = under && under.closest ? under.closest('[data-vm-dropzone]') : null;
    const onFloor = !!(under && under.closest && under.closest('#floorplan'));
    const host = (dz && _vmAbsorbEligible(nodeById(dragId))) ? dz.getAttribute('data-host-id') : null;
    // onDz = rilasciato sulla zona ma sorgente NON idonea → il chiamante spiega il
    // perché con un toast (prima il rifiuto era silenzioso: tile a casa e basta).
    return { host, onFloor, onDz: !!dz };
}

// Snap-to-grid planimetria: aggancia alla griglia SOLO se la griglia è visibile.
// Con la griglia disattivata (state.gridHidden) il posizionamento è libero al
// pixel — coerente col fatto che non c'è più nessuna griglia a cui agganciarsi.
// Usato da drop/drag/resize dei device floor e dei rack su mappa. La regola vive
// in lib/floor-snap.js perché la condividono anche i punti che APPOGGIANO roba
// sulla mappa senza trascinarla (piazza-rack, segmento condiviso, sotto-barra).
function _snapFloor(v){ return snapFloor(v, store.state.gridHidden); }

// ============================================================
// DRAG & DROP
// ============================================================
function onDragStart(e){
    if(isReadOnly()){ e.preventDefault(); return; }   // la libreria non si afferra: un visualizzatore non aggiunge apparati
    store._paletteDragType=e.target.dataset.type||'';
    _renderModeIndicator();
    e.dataTransfer.setData('text/plain',e.target.dataset.type);
    e.dataTransfer.effectAllowed='copy';
}

function _nextName(base){
    const prefix = base + ' ';
    const max = store.state.nodes.reduce((m, x) => {
        const n = String(x.name || '');
        return n.startsWith(prefix) && /^\d+$/.test(n.slice(prefix.length)) ? Math.max(m, Number(n.slice(prefix.length))) : m;
    }, 0);
    return prefix + (max + 1);
}

function handleDrop(e,zone){
    if(isReadOnly()) return;   // rete sotto il blocco della libreria: niente rilascio che aggiunga un apparato
    const t=e.dataTransfer.getData('text/plain');
    // Una tessera della libreria del RETRO (console, USB, ventola, ingresso): la gestisce il retro del rack, non è un apparato.
    if(t && String(t).startsWith('rear:')){ if(zone==='rack') rearLibraryDrop(e,t); else store._paletteDragType=''; return; }
    if(!t||!TYPES[t]) return;
    store._paletteDragType='';
    const d=TYPES[t];
    const n={id:_nextNodeId(t),type:t,typeManual:true,name:_nextName(d.name),ports:d.ports};
    const spec=_ensureNodeSpec(n);

    // Una tessera della planimetria lasciata SUL RIPIANO nel rack: nasce in planimetria e ci sta sopra.
    const _shelfEl = zone==='rack' && d.isFloor && !d.isStructural ? e.target.closest?.('.rack-device.type-shelf') : null;
    const _shelf = _shelfEl ? nodeById(_shelfEl.dataset.id) : null;

    if((zone==='floor'&&d.isFloor) || _shelf){
        const r=document.getElementById('floorplan').getBoundingClientRect();
        let rx=(e.clientX-r.left-store.state.floorView.x)/store.state.floorView.zoom;
        let ry=(e.clientY-r.top -store.state.floorView.y)/store.state.floorView.zoom;
        if(d.isStructural){n.w=200;n.h=200;rx-=100;ry-=100;n.color=d.defaultColor;}
        if(t==='wallport'){
            // Prefisso WA-, come tutte le altre: nasceva 'A-', quindi ogni presa
            // aggiunta a mano riapriva l'incoerenza di nomenclatura invece di
            // seguirla. Il numero segue il PIU' ALTO gia' assegnato e non il
            // CONTEGGIO: cancellandone una il conteggio scende e la presa
            // successiva rinasceva con un nome gia' in uso. (Il conteggio fragile
            // vale anche per AP-/EP-/CAM- qui sotto: stesso rimedio, una riga.)
            const max=store.state.nodes.reduce((m,x)=>x.type==='wallport'
                ? Math.max(m, parseInt(String(x.name||'').replace(/^WA?-/,''),10)||0) : m, 0);
            n.name='WA-'+String(max+1).padStart(2,'0'); n.portId=n.name;
        }
        if(t==='ap'){const c=store.state.nodes.filter(x=>x.type==='ap').length+1;n.name='AP-'+c.toString().padStart(2,'0');n.radios=[{}];}  // AP = sempre wireless
        if(t==='customfloor'){const c=store.state.nodes.filter(x=>x.type==='customfloor').length+1;n.name='EP-'+c.toString().padStart(2,'0');spec.customCategory='';}
        if(t==='webcam'){
            const c=store.state.nodes.filter(x=>x.type==='webcam').length+1;
            n.name='CAM-'+c.toString().padStart(2,'0');
            // Paletto (2): si posa una telecamera, non la si specifica. L'unica cosa vera
            // di una CAM appena trascinata e' che e' PIANIFICATA — l'atto dell'utente.
            // Ottica, risoluzione, altezza e alimentazione erano invenzioni che poi
            // finivano nel dossier come se qualcuno le avesse rilevate.
            spec.installStatus='planned';
        }
        n.x=_snapFloor(rx); n.y=_snapFloor(ry);
        pushHistory(); if(_shelf) placeOnShelf(_shelf, n); store.state.nodes.push(n);
        // Endpoint trascinato: tenta l'auto-link (di norma vuoto → nessun link finché
        // non si compila il MAC; scatta poi da updateN). Innocuo se la cache è vuota.
        if(_isLeafEndpoint(t, n)) _autoLinkEndpoint(n.id);
    } else if(zone==='rack'&&d.isRack){
        if(!store.state.currentRack||!store.state.racks.length) return; // nessun rack presente
        const ch=document.getElementById('rack-chassis');
        const r=ch?ch.getBoundingClientRect():{top:0};
        // Subtract border-top (8px, scaled) so ry=0 is exactly the first inner grid row
        const ry=(e.clientY-r.top)/store.state.rackView.zoom - 8, rs=getRackSize();
        const u=rs-Math.floor(ry/rackUPx());
        // Il brand di catalogo del TIPO resta un placeholder nel pannello: non si
        // materializza nel dato (vendor-neutral — nessuna marca inventata al drop).
        n.sizeU=d.sizeU; n.rackU=Math.max(1,Math.min(rs-n.sizeU+1,u)); n.rackId=store.state.currentRack;
        if(t==='blankpanel'){
            n.name='Pannello vuoto';
            n.brand='';
            n.ports=0;
        }
        if(t==='cablemanager'){
            n.name='Passacavo';
            n.brand='';
            n.ports=0;
        }
        if(t==='shelf'){
            n.name='Ripiano';
            n.brand='';
            n.ports=0;
        }
        if(t==='custompassive'){
            // Il numero segue il PIU' ALTO gia' assegnato, non il conteggio: cancellandone uno il conteggio scende e il successivo rinasceva col nome di un altro.
            const max=store.state.nodes.reduce((m,x)=>x.type==='custompassive' ? Math.max(m, parseInt(String(x.name||'').replace(/^PAS-/,''),10)||0) : m, 0);
            n.name='PAS-'+String(max+1).padStart(2,'0');
            n.brand='';
            n.ports=0;
            spec.customCategory='';
        }
        if(t==='customrack'){
            const c=store.state.nodes.filter(x=>x.type==='customrack').length+1;
            n.name='DEV-'+c.toString().padStart(2,'0');
            spec.customCategory='';
        }
        // Lasciato su un'unita' gia' occupata il modello va nell'unita' libera piu' vicina (verso il basso per prima): senza, due apparati si
        // sovrapponevano in silenzio e uno restava nascosto (smoke 2.20.0, UI-1). Lo spostamento di un apparato gia' nel rack lo fa gia' il suo gesto.
        _resolveRackOverlap(n);
        pushHistory(); store.state.nodes.push(n);
        // UPS/PDU managed sono endpoint foglia: tenta l'auto-link (vuoto al drop,
        // scatta quando si compila il MAC). Innocuo se la cache FDB è vuota.
        if(_isLeafEndpoint(t, n)) _autoLinkEndpoint(n.id);
    }
    // Evidenzia e inquadra il nodo appena inserito, così non sembra "sparito"
    // (specie se finisce in una zona del floor fuori dalla vista corrente).
    if(store.state.nodes.indexOf(n) !== -1 && typeof logAudit === 'function'){
        logAudit('device-add', { target:getNodeDisplayName(n)||n.name||n.id, summary:d.name });
    }
    store.selId=n.id; store.selType='node';
    renderAll(); markDirty();
    if(TYPES[n.type]?.isFloor && !TYPES[n.type]?.isStructural) focusNode(n);
}

// ============================================================
// POINTER EVENTS
// ============================================================
function handlePointerDown(e){
    if(e.target.closest('header')||e.target.closest('#sidebar-left')||e.target.closest('#sidebar-divider')||e.target.closest('#props-panel-wrap')||e.target.closest('#right-tab-bar')||e.target.closest('.zoom-controls')||e.target.closest('#map-view-bar')||e.target.closest('#overview')||e.target.closest('#modal-overlay')||e.target.closest('.tool-modal-overlay')||e.target.closest('#user-manager-overlay')||e.target.closest('#chpwd-overlay')||e.target.closest('#vlan-members-overlay')||e.target.closest('.rack-header')||e.target.closest('#popup')||e.target.closest('#lag-sel-banner')||e.target.closest('#topo-tip')||e.target.closest('#topo-legend')||e.target.closest('#ms-stage')||e.target.closest('#ms-dock')||e.target.closest('.floor-shelf-count')) return;
    // P1.5 — Modalita' instradamento cavo (editor segmenti, Opzione A):
    // SOLO il click su una porta agisce (spezza il cavo se la porta e'
    // evidenziata, avvisa altrimenti). Ogni altro click — area vuota mappa,
    // collasso pannello rack, pan, navigazione — passa al normale handling
    // SENZA uscire dalla modalita': l'utente deve poter sistemare la vista
    // (chiudere il rack per vedere la mappa, pannare) mentre cabla.
    // L'uscita esplicita avviene solo con Esc o il bottone Annulla del banner.
    if(typeof store._routingLinkId !== 'undefined' && store._routingLinkId && e.button === 0){
        const _rp = e.target.closest('[data-pid]');
        if(_rp){
            e.preventDefault(); e.stopPropagation();
            _routingPickPort(_rp.dataset.pid);
            return;
        }
        // click non su porta → lascia passare (pan/navigazione), modalita' resta
    }
    // Scrollbar del rack viewport: trascinarla NON e' un gesto di selezione.
    // Quando si clicca la scrollbar, e.target e' #rack-viewport stesso e le
    // coordinate cadono OLTRE il client box (la scrollbar vive tra clientWidth
    // e il bordo). Senza questo guard il pointerdown cadeva nel branch
    // "click su area vuota → deseleziona": il cavo selezionato spariva
    // appena l'utente scrollava con lo slider. (Bug storico, pre-refactor.)
    if(e.target && e.target.id === 'rack-viewport'){
        const _r = e.target.getBoundingClientRect();
        if((e.clientX - _r.left) >= e.target.clientLeft + e.target.clientWidth ||
           (e.clientY - _r.top)  >= e.target.clientTop  + e.target.clientHeight) return;
    }
    // Threshold drag/click: memorizziamo la posizione del pointerdown e
    // marchiamo il drag come "non ancora armato". Sara' handlePointerMove
    // a sganciare il drag solo dopo > 5px di movimento.
    store._dragDownPt = { x: e.clientX, y: e.clientY };
    store._dragArmed = false; _dragSnap = null;
    _deselectOnTap = false;
    _lastPt = { x: e.clientX, y: e.clientY };
    cancelTouchHold();   // un tocco nuovo: nessuna pressione lunga del gesto di prima resta in attesa
    if(rearPointerDown(e)) return;   // retro del rack: un ingresso di alimentazione (trascina / cavo), prima di ogni altro gesto

    // Space + click sinistro → pan ovunque sulla mappa
    if(e.target.closest('#floorplan') && store._spaceDown && e.button===0){
        e.preventDefault();
        store.isPanningFloor=true;
        store.panStart={x:e.clientX-store.state.floorView.x, y:e.clientY-store.state.floorView.y};
        const fp=document.getElementById('floorplan');
        if(fp) fp.style.cursor='grabbing';
        return;
    }

    // Space + click sinistro sul rack → pan come il floor, ma via SCROLL nativo
    // del #rack-viewport (il rack non usa un transform translate). Lo Space ha la
    // precedenza sul pickup device, coerente col floor.
    if(e.target.closest('#rack-viewport') && store._spaceDown && e.button===0){
        e.preventDefault();
        store.isPanningRack=true;
        store.rackPanStart={x:e.clientX, y:e.clientY, x0:store.state.rackView.x||0, y0:store.state.rackView.y||0};
        document.body.classList.add('rack-panning');   // disattiva la transition durante il pan
        const rv=document.getElementById('rack-viewport'); if(rv) rv.style.cursor='grabbing';
        return;
    }

    const RMB=e.button===2;
    const LMB=e.button===0;

    // Tasto destro fuori da una porta → ignora (contextmenu già soppressa)
    if(RMB&&!e.target.closest('[data-pid]')) return;

    // I cavi gestiscono il proprio onclick (hit area) — non interferire con store.highPath/popup.
    // MA nel rack i cavi (soprattutto i cross-rack) attraversano il viewport: un DRAG che
    // parte su una banda-cavo deve comunque poter PANNARE (il click PURO resta gestito
    // dall'onclick del cavo → seleziona). Senza questo, con cavi visibili il pan senza-Space
    // sembrava bloccato perche' non si trovava area "pulita" da cui partire.
    if(e.target.closest('.cable-hit')){
        if(LMB && !store._spaceDown && !store.linkStart && e.target.closest('#rack-viewport')
           && !e.target.closest('[data-pid]') && !e.target.closest('.rack-device') && !e.target.closest('.rack-header')){
            e.preventDefault();
            store.isPanningRack=true;
            store.rackPanStart={x:e.clientX, y:e.clientY, x0:store.state.rackView.x||0, y0:store.state.rackView.y||0};
            document.body.classList.add('rack-panning');
            const rv=document.getElementById('rack-viewport'); if(rv) rv.style.cursor='grabbing';
        }
        return;   // in ogni caso non azzerare store.highPath/popup: il cavo ha il suo onclick
    }

    closePop(); store.highPath.clear(); store._physicalTraceActive=false; clearTraceHint();

    const port=e.target.closest('[data-pid]');
    const pduOutlet=e.target.closest('[data-pdu-outlet]');
    const rackFloorEl=e.target.closest('.floor-rack');
    const floorEl=!rackFloorEl&&e.target.closest(FLOOR_NODE_SEL);
    const rackEl=e.target.closest('.rack-device');
    const resize=e.target.closest('.resize-handle');

    if(pduOutlet){
        // Le prese power sono endpoint di alimentazione, non porte di rete:
        // nessun cablaggio, LAG o selezione cavo deve intercettarle.
        if(!LMB) return;
        e.stopPropagation(); e.preventDefault();
        const selection=pduOutlet.dataset.pduSelection;
        // Il clic apre la scheda della presa al RILASCIO: aprirla subito cambierebbe linguetta e toglierebbe il rack da sotto il dito.
        armOutletDrag(e, pduOutlet, () => { if(selection) _openPduOutletProps(selection); else renderAll(); });
        return;
    }

    if(port){
        e.stopPropagation(); e.preventDefault();
        if(RMB){
            // ── TASTO DESTRO: crea collegamento ──
            if(isReadOnly()) return;   // un visualizzatore non collega porte
            if(store.linkStart){
                if(port.dataset.pid===store.linkStart){ _cancelLink(); renderAll(); }
                // Porta diversa → handlePointerUp chiuderà il link
            } else {
                store.linkStart=port.dataset.pid; store._linkJustStarted=true;
                document.body.classList.add('link-mode');
                store.selType='port'; store.selId=store.linkStart;
                trace(store.linkStart); renderAll();
            }
        } else if(LMB){
            // ── TASTO SINISTRO: LAG mode o seleziona e mostra popup ──
            if(store.lagSelMode){
                _toggleLagPort(port.dataset.pid);
            } else {
                if(store.linkStart){ _cancelLink(); }
                const _pid=port.dataset.pid;
                const _pNode=getNodeByPortId(_pid);
                const _isFloor=_pNode&&TYPES[_pNode.type]?.isFloor&&!port.closest('.shelf-dev');   // nel ripiano si comporta come una porta del rack
                store.selType='port'; store.selId=_pid;
                trace(_pid);
                // Evidenzia in violetto (come il badge "Membro LAG") le porte
                // sorelle dello stesso LAG (locale + remoto). Prima era
                // agganciato solo a showPop (popup di porta);
                // rimosso il popup sulle porte rack, il focus va attivato qui sul
                // click, prima dei renderAll dei rami sotto. Su porta non-LAG la
                // funzione azzera il set e non evidenzia nulla.
                _focusLagForPort(_pid);
                if(_isFloor){
                    // Le porte floor hanno DUE comportamenti distinti:
                    //   single click  → tab Proprieta porta (immediato)
                    //   doppio click  → override: switch al rack + tab Rack
                    // Il dblclick nativo del browser non funziona perche'
                    // renderAll() ricostruisce il DOM tra i due click.
                    // Detection manuale via timestamp: se un secondo click
                    // sulla stessa porta arriva entro 350ms, scatta il
                    // comportamento "rack" che sovrascrive il pannello props
                    // appena aperto dal single click. Tradeoff accettato:
                    // durante un vero doppio click vedi un breve "flash"
                    // del pannello Proprieta prima che subentri il Rack.
                    const _now = Date.now();
                    if(store._floorPortClick && store._floorPortClick.pid === _pid &&
                       (_now - store._floorPortClick.t) < 350){
                        // === DOPPIO CLICK === — override del single click
                        store._floorPortClick = null;
                        // Trova rack del cavo collegato dalla store.highPath
                        let _tgtRack=null;
                        for(const _lid of store.highPath){
                            const _lk=store.state.links.find(x=>x.id===_lid);
                            if(!_lk) continue;
                            const _a=getNodeByPortId(_lk.src), _b=getNodeByPortId(_lk.dst);
                            if(TYPES[_a?.type]?.isRack&&_a.rackId){_tgtRack=_a.rackId;break;}
                            if(TYPES[_b?.type]?.isRack&&_b.rackId){_tgtRack=_b.rackId;break;}
                        }
                        if(_tgtRack){
                            if(typeof store._rackCollapsed !== 'undefined' && store._rackCollapsed &&
                               typeof toggleRackPanel === 'function') toggleRackPanel();
                            if(_tgtRack !== store.state.currentRack){
                                store.state.currentRack = _tgtRack;
                                renderRackTabs();
                            }
                        }
                        switchRightTab('rack');
                        renderAll();
                    } else {
                        // === SINGLE CLICK === — esecuzione immediata
                        store._floorPortClick = { pid: _pid, t: _now };
                        switchRightTab('props');
                        renderAll();
                        renderProps();
                    }
                } else {
                    // Porta di un device rack: design pulito specularmente
                    // alla porta floor.
                    //  - SINGLE click in tab RACK: solo highlight del cavo
                    //    collegato (trace gia' fatto sopra). NIENTE popup:
                    //    le info di porta sono gia' nella tab Proprieta',
                    //    duplicarle in un popup volante era ridondante.
                    //  - SINGLE click in tab PROPS: switch al pannello
                    //    Proprieta' porta (uniforme con porta floor).
                    //  - DOUBLE click (qualunque tab): switch a tab Props
                    //    per editing — gestito in handleDoubleClick.
                    // Specularita' UX:
                    //   floor : single=props · doppio=switch al rack
                    //   rack  : single=highlight · doppio=switch a props
                    if (store._rightTab === 'rack') {
                        // Rilevamento manuale doppio click via timestamp (il
                        // dblclick nativo non scatta dopo preventDefault del
                        // pointerdown). Soglia 350ms come gia' fatto per le
                        // porte floor.
                        const _now = Date.now();
                        if (store._rackPortDblPid === _pid && (_now - store._rackPortDblTime) < 350) {
                            // === DOPPIO CLICK === → switch a tab Proprieta'
                            store._rackPortDblPid = null; store._rackPortDblTime = 0;
                            switchRightTab('props');
                            renderAll(); renderProps();
                        } else {
                            // === SINGLE CLICK === → solo highlight cavo
                            store._rackPortDblPid = _pid; store._rackPortDblTime = _now;
                            renderAll();
                        }
                    } else {
                        switchRightTab('props');
                        renderAll(); renderProps();
                    }
                    _highlightTopoLinks(getPortNodeId(_pid));
                }
            }
        }
    } else if(LMB){
        // Tutto il resto solo con tasto sinistro
        if(resize){
            e.stopPropagation(); e.preventDefault();
            if(isReadOnly()) return;   // la maniglia di una stanza non si afferra
            const _rn=nodeById(e.target.parentElement.dataset.id);
            if(_rn?.locked) return; // stanza bloccata: ignora resize
            store.resizeNode=e.target.parentElement.dataset.id;
        } else if(rackFloorEl){
            e.preventDefault();
            const rackId=rackFloorEl.dataset.rackid;
            const rack=store.state.racks.find(r=>r.id===rackId);
            if(!rack||rack.x===undefined) return;
            if(store._viewMode==='topology'){
                // Topologia: DOPPIO click = apri la rack window; SINGLE press =
                // arma il drag (sposta il rack). Rilevamento dblclick manuale via
                // timestamp (il dblclick nativo non scatta dopo preventDefault).
                const _now=Date.now();
                if(store._rackFloorDblId===rackId && (_now-store._rackFloorDblTime)<350){
                    store._rackFloorDblId=null; store._rackFloorDblTime=0;
                    if(store._rackCollapsed) toggleRackPanel();
                    store._hoverRackId=null;
                    switchRack(rackId);
                    switchRightTab('rack');
                    renderTopoOverlay();
                    return;
                }
                store._rackFloorDblId=rackId; store._rackFloorDblTime=_now;
                // (nessun ritorno: prosegue ad armare il drag come in map mode)
            }
            // Arma il potenziale drag senza switchare subito al rack.
            // Lo switchRack + apertura tab Rack sara' fatta in pointerup SOLO
            // se non c'e' stato trascinamento (threshold 5px). Cosi' il click
            // puro e' uniforme a Topology, e il drag continua a funzionare.
            store.dragRack=rackId;
            const fp=document.getElementById('floorplan').getBoundingClientRect();
            store.dragOffset={
                x:(e.clientX-fp.left-store.state.floorView.x)/store.state.floorView.zoom-rack.x,
                y:(e.clientY-fp.top -store.state.floorView.y)/store.state.floorView.zoom-rack.y
            };
            _startTouchHold(e);
        } else if(floorEl){
            e.preventDefault();
            const _fid=floorEl.dataset.id;
            const dn=nodeById(_fid);
            if(!dn||!TYPES[dn.type]) return;
            // Doppio click manuale (il dblclick nativo non scatta: renderFloor
            // ricostruisce il DOM del nodo tra i due click) → apre le Proprieta',
            // uniforme col device rack. Primo click = solo selezione (sotto).
            const _nowF=Date.now();
            if(_floorDblId===_fid && (_nowF-_floorDblTime)<_FLOOR_DBL_MS){
                _floorDblId=null; _floorDblTime=0;
                _openFloorNodeProps(_fid);
                return;
            }
            _floorDblId=_fid; _floorDblTime=_nowF;
            store._propsExplicit=false;   // single-click/drag = SOLO selezione; le proprietà si aprono col doppio click (uniforme col rack)
            // Stanza bloccata: seleziona ma non avvia drag
            if(TYPES[dn.type].isStructural && dn.locked){
                // È cambiata SOLO la selezione → render mirato (fase ① cura render).
                store.selType='node'; store.selId=_fid; renderScope('selection'); return;
            }
            store.dragNode=_fid; store.selType='node'; store.selId=store.dragNode;
            _floorDragOrigin={x:dn.x,y:dn.y};   // per il "ritorno a casa" se rilasciato in area sbagliata
            _traceNodeFloor(_fid);   // evidenzia il run anche per prese/pass-through
            const r=floorEl.getBoundingClientRect();
            if(TYPES[dn.type].isStructural) store.dragOffset={x:(e.clientX-r.left)/store.state.floorView.zoom,y:(e.clientY-r.top)/store.state.floorView.zoom};
            else store.dragOffset={x:(e.clientX-(r.left+r.width/2))/store.state.floorView.zoom,y:(e.clientY-(r.top+r.height/2))/store.state.floorView.zoom};
            _startTouchHold(e);
            // Qui è cambiata solo la selezione (drag/offset sono stato, non DOM) e
            // il trace: renderSelection ridipinge classi, props e cavi senza il
            // rebuild da 122 ms che il banco ha misurato su 500 nodi (fase ①).
            renderScope('selection');
        } else if(rackEl){
            if(store.lagSelMode) return; // in selezione LAG: ignora click sul device body
            e.preventDefault();
            // Tessera di un apparato sul ripiano: un clic lo seleziona, due aprono le sue proprietà.
            const _tile=e.target.closest('.shelf-tile');
            if(_tile){ _shelfTileDown(_tile.dataset.nid); return; }
            const _nid=rackEl.dataset.id;
            const _now=Date.now();
            // Rilevazione manuale doppio click (dblclick non arriva dopo preventDefault su pointerdown)
            if(_nid===store._rackDblId && _now-store._rackDblTime<350){
                store._rackDblTime=0; store._rackDblId=null;   // reset per il prossimo ciclo
                store.dragNode=null;
                store.selId=_nid; store.selType='node';
                store._propsExplicit=true;
                renderProps();
                return;
            }
            store._rackDblTime=_now; store._rackDblId=_nid;
            store._propsExplicit=false;
            store.dragNode=_nid; store.selType='node'; store.selId=store.dragNode;
            const r=rackEl.getBoundingClientRect();
            store.dragOffset={x:(e.clientX-r.left)/store.state.rackView.zoom,y:(e.clientY-r.top)/store.state.rackView.zoom};
            _startTouchHold(e);
            // Le props del device rack restano chiuse al click singolo grazie al
            // guard !store._propsExplicit in renderProps() (si aprono solo con intent
            // esplicito: doppio click, tasto P, oppure switchRightTab('props')).
            // Solo la selezione è cambiata → render mirato (fase ① cura render).
            renderScope('selection');
        } else if(e.target.closest('#rack-viewport') && !e.target.closest('.rack-header') && e.button===0 && !store.linkStart){
            // Area VUOTA del rack (no device, no controlli header, non in cabling)
            // → pan come il floor, senza Space (il rack non ha piu' scrollbar: il
            // drag E' la navigazione). Scroll programmatico anche con overflow:hidden.
            e.preventDefault();
            store.isPanningRack=true;
            store.rackPanStart={x:e.clientX, y:e.clientY, x0:store.state.rackView.x||0, y0:store.state.rackView.y||0};
            document.body.classList.add('rack-panning');
            const rv=document.getElementById('rack-viewport'); if(rv) rv.style.cursor='grabbing';
        } else if(e.target.closest('#floorplan')){
            store.isPanningFloor=true; store.panStart={x:e.clientX-store.state.floorView.x,y:e.clientY-store.state.floorView.y};
            // Col dito si deseleziona al RILASCIO, se e' stato un tap (v. _deselectOnTap). Non se il dito
            // e' sopra un cavo della Topologia: il tap su un cavo apre il suo tooltip, come col mouse, e
            // non deve togliere la selezione di chi sta guardando altro.
            if(e.pointerType==='touch') _deselectOnTap = !e.target.closest('#topo-floor-overlay');
            else _deselectOnEmptyMap();
        } else if(e.target.closest('#workspace')&&!e.target.closest('.cable-hit')){
            if(store.linkStart){ _cancelLink(); }
            store.selType=null; store.selId=null; _clearTopoHighlight(); _hideTopoTip();
            if(store._filterVlan != null && typeof setVlanFilter === 'function') setVlanFilter(null);
            else renderScope('selection');   // solo deselezione → niente rebuild (fase ①)
        }
    }
}

// Click sul vuoto della mappa: deseleziona e, se c'e' un filtro VLAN attivo, lo
// toglie (UX coerente: click "fuori" = reset filtro/selezione).
function _deselectOnEmptyMap(){
    store.selType=null; store.selId=null; _clearTopoHighlight(); _hideTopoTip();
    if(store._filterVlan != null && typeof setVlanFilter === 'function') setVlanFilter(null);
    else renderScope('selection');   // solo deselezione → niente rebuild (fase ①)
}

function handlePointerMove(e){
    _lastPt = { x: e.clientX, y: e.clientY };
    if(rearPointerMove(e)) return;   // retro del rack: l'ingresso che si trascina o il cavo che si tira
    // Threshold drag/click: finche' il puntatore non si e' mosso > 5px (10 col dito)
    // dal pointerdown, blocchiamo l'avanzamento dei drag attivi (rack
    // device, floor node, rack icon, resize). Pan e link-trace non sono
    // soggetti al threshold (richiedono tracking immediato).
    if(!store._dragArmed && store._dragDownPt && (store.dragNode || store.dragRack || store.resizeNode)){
        const _dx = e.clientX - store._dragDownPt.x;
        const _dy = e.clientY - store._dragDownPt.y;
        const _th = _dragThresholdPx(e);
        if((_dx*_dx + _dy*_dy) < (_th * _th)) return;
        _floorDblId = null; _floorDblTime = 0;   // un drag NON è la 1ª metà di un doppio click → invalida il timer del doppio click floor
        // Un visualizzatore NON sposta niente: il gesto che partirebbe da un apparato o da un'icona rack diventa la panoramica
        // della vista, come quello di un dito mosso prima della pressione lunga. Il click puro (selezionare, aprire) resta.
        if((!_holdReady || isReadOnly()) && (store.dragNode || store.dragRack)) _dragBecomesPan();   // dito mosso PRIMA della pressione lunga: scorre la vista (v. sopra)
        else {
            store._dragArmed = true;
            // La foto PRIMA di muovere (convenzione di pushHistory): fotografare a fine drag, come si faceva,
            // salvava lo stato NUOVO e il Ctrl+Z non riportava il pezzo dov'era. La si TIENE in mano e la si registra
            // a fine gesto, solo se qualcosa e' cambiato (v. _dragSnap).
            if(store.dragNode || store.dragRack || store.resizeNode) _dragSnap = takeSnapshot();
        }
    }
    if(store.isPanningFloor){
        store.state.floorView.x=e.clientX-store.panStart.x; store.state.floorView.y=e.clientY-store.panStart.y;
        updateTransforms();
    } else if(store.isPanningRack){
        // Pan via TRANSFORM translate sul wrap, come il floor: lo zoom del rack e'
        // un transform:scale, quindi lo SCROLL non potrebbe muovere il contenuto
        // zoomato (ne' lateralmente ne' fino in fondo). Il contenuto segue il cursore.
        store.state.rackView.x=(store.rackPanStart.x0||0)+(e.clientX-store.rackPanStart.x);
        store.state.rackView.y=(store.rackPanStart.y0||0)+(e.clientY-store.rackPanStart.y);
        const wrap=document.getElementById('rack-chassis-wrap');
        if(wrap) wrap.style.transform=`translate(${store.state.rackView.x}px,${store.state.rackView.y}px) scale(${store.state.rackView.zoom})`;
        renderCables();
    } else if(store.dragNode){
        const n=nodeById(store.dragNode); if(!n) return;
        if(TYPES[n.type]?.isFloor){
            const fp=document.getElementById('floorplan').getBoundingClientRect();
            const rx=(e.clientX-fp.left-store.state.floorView.x)/store.state.floorView.zoom-store.dragOffset.x;
            const ry=(e.clientY-fp.top -store.state.floorView.y)/store.state.floorView.zoom-store.dragOffset.y;
            n.x=_snapFloor(rx); n.y=_snapFloor(ry);
            const el=floorNodeEl(n.id);
            if(el){el.style.left=n.x+'px';el.style.top=n.y+'px';}
            _updateVmDropTarget(e, n, el);   // tile sopra un host? evidenzia il bersaglio di rilascio
            if(updateShelfDrop(e.clientX, e.clientY, store.dragNode, el)) _vmShowGhost(e, n);   // sopra un ripiano: si accende, e il fantasma segue anche nel pannello
            renderCables();
            // In topologia le linee dell'overlay sono ancorate al DOM del node:
            // vanno ridisegnate durante il drag, altrimenti il cavo non segue.
            if(store._viewMode==='topology') renderTopoOverlay();
        } else if(TYPES[n.type]?.isRack){
            const ch=document.getElementById('rack-chassis').getBoundingClientRect();
            // Subtract border-top (8px) so ry is relative to the inner grid, not the chassis outer box
            const ry=(e.clientY-ch.top)/store.state.rackView.zoom - 8 - store.dragOffset.y;
            const rs=getNodeRackSize(n),sU=n.sizeU!==undefined?n.sizeU:TYPES[n.type].sizeU;
            n.rackU=Math.max(1,Math.min(rs-sU+1,rs-sU+1-Math.round(ry/rackUPx())));
            const el=rackDeviceEl(n.id);
            if(el)el.style.gridRow=`${rs-n.rackU-sU+2}/span ${sU}`;
            renderCables();
        }
    } else if(store.dragRack){
        const rack=store.state.racks.find(r=>r.id===store.dragRack); if(!rack) return;
        const fp=document.getElementById('floorplan').getBoundingClientRect();
        const rx=(e.clientX-fp.left-store.state.floorView.x)/store.state.floorView.zoom-store.dragOffset.x;
        const ry=(e.clientY-fp.top -store.state.floorView.y)/store.state.floorView.zoom-store.dragOffset.y;
        const _ox=rack.x, _oy=rack.y;
        rack.x=_snapFloor(rx); rack.y=_snapFloor(ry);
        moveShelfGuests(rack.id, rack.x-_ox, rack.y-_oy);
        const el=document.querySelector(`.floor-rack[data-rackid="${store.dragRack}"]`);
        if(el){el.style.left=rack.x+'px';el.style.top=rack.y+'px';}
        renderTopoOverlay();
    } else if(store.resizeNode){
        const n=nodeById(store.resizeNode); if(!n) return;
        const fp=document.getElementById('floorplan').getBoundingClientRect();
        const rx=(e.clientX-fp.left-store.state.floorView.x)/store.state.floorView.zoom;
        const ry=(e.clientY-fp.top -store.state.floorView.y)/store.state.floorView.zoom;
        n.w=Math.max(40,_snapFloor(rx-n.x)); n.h=Math.max(40,_snapFloor(ry-n.y));
        const el=floorNodeEl(n.id);
        if(el){
            el.style.width=n.w+'px'; el.style.height=n.h+'px';
            const sp=el.querySelector('span');
            if(sp) sp.style.fontSize=(n.fontSize!==undefined ? n.fontSize : Math.max(10,Math.min(Math.min(n.w,n.h)*0.1,36)))+'px';
        }
    } else if(store.linkStart){
        // L'ANCORA della porta, non il primo `data-pid` del documento: appena parte
        // il collegamento la porta viene selezionata e il pannello Proprietà si
        // ridisegna, spargendo lo STESSO data-pid su una decina di input/select/button.
        // Con la scheda Rack davanti quei controlli sono nascosti (rect 0×0 a 0,0) e
        // l'anteprima partiva dall'angolo in alto a sinistra — «il cavo arriva dal
        // pavimento». Stesso ancoraggio della pidMap che disegna i cavi definitivi.
        const st=portAnchorEl(store.linkStart);
        const _lsp=store.state.ports[store.linkStart]||{};
        const color=store.state.vlanColors[_lsp.vlanOvr??_lsp.vlan??_lsp.vlanProp??1]||'#aaa';
        // Porta non disegnabile qui e ora (rack diverso, pannello chiuso): meglio
        // nessuna anteprima che una che parte da un punto inventato.
        if(st && isDrawable(st)){
            const sr=st.getBoundingClientRect();
            if(isRackPort(store.linkStart)){
                const vp=document.getElementById('rack-viewport').getBoundingClientRect();
                const x1=sr.left-vp.left+sr.width/2, y1=sr.top-vp.top+sr.height/2;
                const tl=document.getElementById('temp-link-rack');
                tl.setAttribute('d',getRackCablePath(x1,y1,e.clientX-vp.left,e.clientY-vp.top));
                tl.setAttribute('stroke',color);
                document.getElementById('temp-link').setAttribute('d','');
            } else {
                const ea=document.getElementById('export-area').getBoundingClientRect();
                const x1=sr.left-ea.left+sr.width/2, y1=sr.top-ea.top+sr.height/2;
                const tl=document.getElementById('temp-link');
                tl.setAttribute('d',getCablePath(x1,y1,e.clientX-ea.left,e.clientY-ea.top));
                tl.setAttribute('stroke',color);
                document.getElementById('temp-link-rack').setAttribute('d','');
            }
        }
    }
}

export function _cancelLink(){
    cancelPowerLink();   // il cavo di alimentazione tirato dal retro del rack, se c'e'
    document.getElementById('temp-link').setAttribute('d','');
    document.getElementById('temp-link-rack').setAttribute('d','');
    store.linkStart=null; store._linkJustStarted=false;
    document.body.classList.remove('link-mode');
    _renderModeIndicator();
}

function _tryFinishLink(tgt){
    if(isReadOnly()){ _cancelLink(); return true; }   // rete sotto il blocco: un visualizzatore non crea cavi
    if(!tgt||tgt===store.linkStart) return false;
    const ext=store.state.links.find(l=>_linkHasPair(l, store.linkStart, tgt));
    if(ext){
        // Stesso collegamento già presente: se era automatico, la conferma manuale
        // lo "promuove" a manuale (così non verrà più toccato dall'auto-discovery).
        if(ext.autoLinked){ pushHistory(); _promoteLinkToManual(ext); markDirty(); }
        _cancelLink(); renderAll(); return true;
    }
    // Priorità al collegamento MANUALE: un cavo manuale sostituisce gli auto-link concorrenti sulle stesse porte
    // (quello dedotto automaticamente). Le regole (presa a muro, porta piena, radio) si valutano come se non ci
    // fossero — canAddConnection conta anche l'auto-link che sta sulla porta e rifiuterebbe il cavo proprio dove lo
    // sostituisce — ma si TOGLIERANNO davvero solo se il cavo viene accettato, e DOPO pushHistory(): un rifiuto non
    // tocca niente, e Ctrl+Z li ridà. (Prima sparivano comunque, anche a cavo rifiutato, senza punto di annulla.)
    const _isConcurrentAuto = l => l.autoLinked && (_linkTouchesPort(l, store.linkStart) || _linkTouchesPort(l, tgt));
    const _allLinks = store.state.links;
    const _hasConcurrent = _allLinks.some(_isConcurrentAuto);
    if(_hasConcurrent){
        store.state.links = _allLinks.filter(l => !_isConcurrentAuto(l));
        _invalidateIdx();
    }
    let _rejection = null, _connKind = null;
    try{
        const wpCheck = _validateWallPortConnection(store.linkStart, tgt);
        if(!wpCheck.ok){
            _rejection = wpCheck.message;
        } else if(!canAddConnection(store.linkStart)||!canAddConnection(tgt)){
            const bp=!canAddConnection(store.linkStart)?store.linkStart:tgt;
            _rejection = t('msg.rack.portMaxConnections',{port:bp,max:getPortMaxConnections(bp)});
        } else {
            // Tipo di connessione dagli estremi (lib/radio.js): una porta radio si
            // collega SOLO a un'altra porta radio (associazione wireless = tipologia a
            // sé). Mix radio↔porta-di-rete = non ammesso → blocca con messaggio.
            const _srcRadio = typeof _isRadioPid==='function' && _isRadioPid(store.linkStart);
            const _dstRadio = typeof _isRadioPid==='function' && _isRadioPid(tgt);
            _connKind = (typeof win.linkKind==='function')
                ? win.linkKind(_srcRadio, _dstRadio)
                : (_srcRadio && _dstRadio ? 'wireless' : (!_srcRadio && !_dstRadio ? 'cable' : 'invalid'));
            if(_connKind==='invalid') _rejection = t('radio.onlyRadio');
        }
    } finally {
        if(_hasConcurrent){ store.state.links = _allLinks; _invalidateIdx(); }   // l'elenco vero, com'era
    }
    if(_rejection){
        showAlert(_rejection);
        _cancelLink(); renderAll(); return true;
    }
    pushHistory();   // con gli auto-link ancora al loro posto: e' lo stato a cui Ctrl+Z deve tornare
    if(_hasConcurrent){
        store.state.links = store.state.links.filter(l => !_isConcurrentAuto(l));
        _invalidateIdx();
    }
    const _newLink=_createLinkRecord(store.linkStart,tgt);
    // Wireless = connessione radio↔radio (tipologia distinta dal cavo fisico).
    if(_connKind==='wireless') _newLink.wireless=true;
    store.state.links.push(_newLink);
    if(typeof logAudit==='function') logAudit('cable-add', { target:_newLink.label||_cableAutoLabel(_newLink) });
    if(!store.state.ports[store.linkStart]) store.state.ports[store.linkStart]={};
    if(!store.state.ports[tgt])      store.state.ports[tgt]={};
    seedPortActive(store.state.ports[store.linkStart]);   // un seme, non una lettura: NON scavalca uno stato misurato
    seedPortActive(store.state.ports[tgt]);
    // Associazione wireless: scegli il BSS (SSID) servito (auto se 1, menu se >1).
    if(_connKind==='wireless' && typeof _assignWirelessBss==='function'){
        _assignWirelessBss(_newLink);
        if(typeof _invalidateIdx==='function') _invalidateIdx();
        if(typeof propagateVlans==='function') propagateVlans();
    }
    markDirty();
    _cancelLink(); renderAll(); return true;
}

// Il puntatore si e' MOSSO davvero fra pointerdown e pointerup? Stessa soglia del
// drag (5px). Serve ai pan: un pan che non ha spostato nulla NON e' una modifica
// del documento — senza questo un semplice click sulla mappa accendeva il segnale
// "non salvato", e l'indicatore di modifica diventa rumore che si impara a ignorare.
function _pointerMoved(e){
    const p = store._dragDownPt;
    if(!p) return true;   // origine sconosciuta → non azzardare, tratta come movimento
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    const th = _dragThresholdPx(e);
    return (dx*dx + dy*dy) >= (th * th);
}

function handlePointerUp(e){
    cancelTouchHold();   // rilascio: niente pressione lunga in sospeso, niente apparato "sollevato"
    if(rearPointerUp(e)){ store._dragArmed=false; store._dragDownPt=null; return; }   // retro del rack
    // Drag/resize: solo tasto sinistro
    if(e.button===0){
        if(store.isPanningFloor){
            store.isPanningFloor=false;
            const _moved = _pointerMoved(e);
            if(_moved) markDirty();
            // Dito: un TAP sul vuoto deseleziona (e toglie il filtro VLAN), una panoramica no.
            if(_deselectOnTap && !_moved) _deselectOnEmptyMap();
            _deselectOnTap = false;
            const fp=document.getElementById('floorplan');
            if(fp) fp.style.cursor=store._spaceDown?'grab':'';
            _renderModeIndicator();
        }
        // Pan rack: la posizione della vista (state.rackView) VIAGGIA col progetto
        // → un pan vero e' una modifica; un click fermo no (stessa regola del floor).
        if(store.isPanningRack){
            store.isPanningRack=false;
            if(_pointerMoved(e)) markDirty();
            document.body.classList.remove('rack-panning');
            const rv=document.getElementById('rack-viewport');
            if(rv) rv.style.cursor=store._spaceDown?'grab':'';
        }
        // Drag rack icon:
        //  - se il drag e' stato armato (movimento > threshold) → commit
        //    (markDirty) e basta, la posizione e' stata aggiornata in
        //    handlePointerMove.
        //  - se NON armato (click puro senza trascinamento) → apri la rack
        //    window a destra. Comportamento uniforme con Topology, dove il
        //    single click sull'icona rack apre subito il pannello.
        if(store.dragRack){
            if(store._dragArmed){
                _commitDragHistory();   // punto di annulla + «Salva» solo se l'icona si e' mossa davvero
            } else if(store._viewMode!=='topology'){
                // Map: single click puro apre la rack window.
                const _rid = store.dragRack;
                if(typeof store._rackCollapsed !== 'undefined' && store._rackCollapsed &&
                   typeof toggleRackPanel === 'function') toggleRackPanel();
                if(_rid !== store.state.currentRack && typeof switchRack === 'function'){
                    switchRack(_rid);
                }
                switchRightTab('rack');
                renderAll();
            } else {
                // Topologia: single click NON apre (apre il doppio click), ma
                // SELEZIONA il rack → diventa attivo e fa glow (come gli altri
                // device selezionati). Il single press resta libero per il drag.
                if(store.dragRack !== store.state.currentRack && typeof switchRack === 'function') switchRack(store.dragRack);
            }
            store.dragRack=null; _renderModeIndicator();
        }
        if(store.dragNode||store.resizeNode){
            const _dn=store.dragNode?nodeById(store.dragNode):null;
            // Esito del drag deciso dal PUNTO DI RILASCIO (non dallo stato dei move, che su
            // un drag veloce può restare "dentro la zona" anche se rilasci fuori):
            //  • dentro la drop-zone di un host  → assorbi come VM;
            //  • sulla planimetria               → riposiziona (commit normale, sotto);
            //  • altrove (pannello/sidebar/fuori)→ AREA SBAGLIATA: il device torna a casa.
            const _drop = _vmDropTargetAtPoint(e.clientX, e.clientY, store.dragNode);
            _clearVmDropTarget();
            clearShelfDrop();
            const _isFloorDrag = !!(_dn && TYPES[_dn.type]?.isFloor);
            // Rilasciato su un ripiano (nel rack, nella sua scheda, o sull'icona dell'armadio): ci va sopra.
            if(!_drop.host && _isFloorDrag && _floorDragOrigin && store._dragArmed && dropOnShelf(store.dragNode, e.clientX, e.clientY, _floorDragOrigin, floorNodeEl(store.dragNode))){
                _dragSnap=null; store.dragNode=null;
            } else if(_drop.host){
                // Rilascio DENTRO la drop-zone → assorbi (reversibile: pushHistory in
                // absorbNodeAsVm + toast con hint Ctrl+Z). NIENTE riposizionamento.
                const _src=store.dragNode;
                store.dragNode=null;
                // Il tile torna alla posizione di PARTENZA prima di assorbirlo: annullare l'assorbimento rimette il
                // tile dov'era e non dove l'hai lasciato sotto il pannello. Il punto di annulla e' la foto di PARTENZA
                // del gesto (_dragSnap), registrata da absorbNodeAsVm SOLO se l'assorbimento riesce: un rifiuto (e' gia'
                // una VM, non e' idoneo) non lascia un punto, e trascinamento + assorbimento sono UN passo.
                if(_dn && _floorDragOrigin){ _dn.x=_floorDragOrigin.x; _dn.y=_floorDragOrigin.y; }
                const _before=_dragSnap; _dragSnap=null;
                // Rifiutato: il tile resta dov'era. Il toast del perche' lo da' absorbNodeAsVm; qui si ridisegna soltanto.
                if(!absorbNodeAsVm(_src, _drop.host, _before) && nodeById(_src)) renderAll();
            } else if(_isFloorDrag && !_drop.onFloor && _floorDragOrigin){
                // Device floor rilasciato FUORI dalla planimetria e NON sulla zona import
                // → torna alla posizione di partenza + avviso (niente tile "perso" sotto
                // il pannello, niente riposizionamento accidentale fuori scena).
                // Se il rilascio ERA sulla zona ma il device non è idoneo (host, passivo,
                // o senza identità di rete) → spiega il PERCHÉ invece del rifiuto muto.
                const _n=nodeById(store.dragNode);
                if(_n){ _n.x=_floorDragOrigin.x; _n.y=_floorDragOrigin.y; }
                _dragSnap=null;        // tornato a casa: il progetto e' quello di prima, niente da registrare
                store.dragNode=null;   // (resizeNode è già null in un node-drag)
                renderAll();
                // Il messaggio dice SOLO dove quel device può davvero andare: sulla planimetria sempre; su un ripiano se è un apparato che ci sta;
                // sull'area «Importa VM» se può diventare una VM (non un host, non un passivo senza IP). Prima li diceva tutti, sempre.
                _showToast(t(_drop.onDz ? 'hv.vmNotEligible' : dropBackKey(TYPES[_n && _n.type], !!(_n && canSitOnShelf(_n)))), _drop.onDz ? 'warn' : 'info');
            } else {
                const _wasRackDrag=!!(_dn&&TYPES[_dn.type]?.isRack);
                // Commit del drag (resolveOverlap, punto di annulla, markDirty, rerender)
                // solo se davvero ci si e' mossi oltre il threshold. Su un click
                // breve evitiamo history entries vuoti e renderAll() inutili — e lo stesso
                // se il trascinamento e' finito dov'era partito (v. _commitDragHistory).
                if(store._dragArmed){
                    if(_wasRackDrag) _resolveRackOverlap(_dn);
                    _commitDragHistory();   // la foto «prima» l'ha presa il drag quando e' partito
                }
                const wasResize=!!store.resizeNode;
                store.dragNode=null; store.resizeNode=null;
                // F4-P3: resize stanza → refresh planimetria; _wasRackDrag → renderAll.
                if(store._dragArmed && _wasRackDrag) renderAll();
                else if(store._dragArmed && wasResize) renderScope('floor');
                else { _renderModeIndicator(); renderCables(); }
            }
        }
        // Reset stato threshold per il prossimo ciclo
        store._dragArmed=false; store._dragDownPt=null;
    }
    // Completamento link: solo tasto destro
    if(e.button===2&&store.linkStart){
        const pel=document.elementFromPoint(e.clientX,e.clientY)?.closest('[data-pid]');
        const justStarted=store._linkJustStarted;
        store._linkJustStarted=false;
        if(pel&&pel.dataset.pid!==store.linkStart){
            _tryFinishLink(pel.dataset.pid);
        } else if(justStarted){
            // Primo click destro su porta: rimane in modalità collegamento
            renderCables();
        }
    }
}

// Il browser si e' ripreso il gesto (tocco interrotto: bordo dello schermo, palmo,
// notifica di sistema). Senza questo restavano armati pan, trascinamento e
// anteprima del cavo, perche' nessun pointerup sarebbe mai arrivato. Si chiude
// come un rilascio nell'ULTIMO punto noto: un pointercancel non porta coordinate
// su cui contare. Il drag gia' avviato resta dov'e' (e' dove l'utente l'ha portato).
function handlePointerCancel(e){
    const p = _lastPt || { x: e.clientX, y: e.clientY };
    handlePointerUp({ button:0, clientX:p.x, clientY:p.y, pointerType:e.pointerType });
}
// Registrato qui e non in app.js: un riferimento bare in piu' in app.js alzerebbe
// il tetto del ponte (test/bridge-ratchet.test.js) per un gesto che e' di questo modulo.
// Su `document`: il DOM finto dei test smoke non ha `window.addEventListener` (v. app-touch.js).
document.addEventListener('pointercancel', handlePointerCancel);

function handleDoubleClick(e){
    // Priorita 1: porta. Differenziazione per contesto:
    //  - Porta di device FLOOR (wallport, AP, webcam, ecc.) → la scorciatoia
    //    naturale e' "portami al rack collegato per vedere il cavo": switch
    //    al rack corretto, apri il pannello rack (tab Rack), evidenzia trace.
    //  - Porta di device RACK → apri il pannello Proprieta porta (scorciatoia
    //    per evitare il popup e arrivare direttamente all'editor).
    const pduOutlet = e.target.closest('[data-pdu-outlet]');
    if(pduOutlet){
        e.stopPropagation(); e.preventDefault();
        closePop();
        _openPduOutletProps(pduOutlet.dataset.pduSelection);
        return;
    }
    const port = e.target.closest('[data-pid]');
    if(port){
        e.stopPropagation();
        closePop();
        const _pid = port.dataset.pid;
        const _pNode = getNodeByPortId(_pid);
        const _isFloor = _pNode && TYPES[_pNode.type]?.isFloor && !port.closest('.shelf-dev');
        store.selType='port'; store.selId=_pid;
        trace(_pid);
        _renderModeIndicator();
        if(_isFloor){
            // Trova il rack collegato dalla store.highPath e ci salta sopra
            let _tgtRack=null;
            for(const _lid of store.highPath){
                const _lk=store.state.links.find(x=>x.id===_lid);
                if(!_lk) continue;
                const _a=getNodeByPortId(_lk.src), _b=getNodeByPortId(_lk.dst);
                if(TYPES[_a?.type]?.isRack&&_a.rackId){_tgtRack=_a.rackId;break;}
                if(TYPES[_b?.type]?.isRack&&_b.rackId){_tgtRack=_b.rackId;break;}
            }
            if(_tgtRack){
                if(typeof store._rackCollapsed !== 'undefined' && store._rackCollapsed &&
                   typeof toggleRackPanel === 'function') toggleRackPanel();
                if(_tgtRack !== store.state.currentRack){
                    store.state.currentRack = _tgtRack;
                    renderRackTabs();
                }
            }
            switchRightTab('rack');
            renderAll();
            return;
        }
        // Porta rack: pannello Proprieta porta come scorciatoia diretta
        switchRightTab('props');
        renderAll(); renderProps();
        return;
    }
    // Priorita 2: device rack — apre le sue proprieta nel pannello a destra
    const el = e.target.closest('.shelf-dev, .rack-device');
    if(el){
        store.selId = el.dataset.nid || el.dataset.id; store.selType = 'node';
        store._propsExplicit = true;
        _renderModeIndicator();
        switchRightTab('props');
        renderProps();
    }
}

// Doppio click su planimetria:
//  - su un nodo floor (device/room/rack) → apre il pannello proprieta del nodo
//  - su area vuota o sfondo immagine    → apre il pannello "Contesto progetto"
// NOTA: le porte device floor sono gestite manualmente in handlePointerDown
// con rilevamento dblclick via timestamp (il dblclick nativo non scatta
// perche' il single click ridisegna il DOM tra i due click).
function handleFloorDoubleClick(e){
    // Stessi guard di handlePointerDown per non interferire con UI overlays
    if(e.target.closest('.zoom-controls')||e.target.closest('#floorplan-toolbar-wrap')||
       e.target.closest('#floor-menu-dropdown')||e.target.closest('#topo-legend')||
       e.target.closest('#ui-mode-indicator')) return;
    // Se il target e' una porta floor, lascia gestire al pointerdown handler
    // (rilevamento manuale via timestamp): qui ignoriamo per evitare doppia logica.
    const port = e.target.closest('[data-pid]');
    if(port){
        const _pNode = getNodeByPortId(port.dataset.pid);
        if(_pNode && TYPES[_pNode.type]?.isFloor) return;
    }
    // NOTA: il rack icon e' uniformato tra Map e Topology: il SINGLE click
    // (gestito in handlePointerUp se non armato dal threshold drag) apre la
    // rack window. Qui niente da fare.
    const nodeEl = e.target.closest(FLOOR_NODE_SEL);
    if(nodeEl && nodeEl.dataset.id){
        e.stopPropagation();
        // Fallback: di norma il doppio click sul nodo floor lo intercetta gia' il
        // rilevamento manuale in handlePointerDown (il dblclick nativo non scatta
        // perche' renderFloor ricostruisce il DOM tra i click). Stessa azione.
        _openFloorNodeProps(nodeEl.dataset.id);
        return;
    }
    // Area vuota della planimetria (sfondo o canvas vuoto): apre il pannello
    // "Contesto progetto" a destra (Mappa + VLAN + IPAM + colori workspace
    // + polling SNMP). Equivale a deselezionare e attivare la tab Proprieta.
    // Il menu dropdown "Planimetria" nell'header resta accessibile come prima.
    if(e.target.closest('#floorplan')){
        e.stopPropagation();
        closePop();
        store.selType = null; store.selId = null;
        _renderModeIndicator();
        switchRightTab('props');
        renderProps();
    }
}

// Evidenzia il percorso fisico di TUTTE le interfacce (porte + radio) di un nodo
// floor. Usato alla selezione del NODO, così anche una presa a muro / device
// pass-through mostra il run completo come fanno gli endpoint (che colpiscono il
// LED-porta). Strutture (stanze) escluse.
function _traceNodeFloor(nodeId){
    const n = (typeof nodeById==='function') ? nodeById(nodeId) : null;
    const def = n ? TYPES[n.type] : null;
    if(!def || def.isStructural) return;
    const pc = n.ports!==undefined ? n.ports : (def.ports||0);
    for(let i=1;i<=pc;i++) trace(`${nodeId}-${i}`);
    if(Array.isArray(n.radios) && typeof win.radioPid==='function')
        n.radios.forEach((r, idx) => trace(win.radioPid(nodeId, idx)));
}

export function trace(start){
    const q=[start],vis=new Set();
    while(q.length){
        const curr=q.shift(); if(vis.has(curr))continue; vis.add(curr);
        // La radio Wi-Fi è un TERMINALE (l'AP): il percorso fisico di un client
        // finisce lì e NON prosegue verso gli altri client che condividono la
        // stessa radio. Eccezione: se parto PROPRIO dalla radio, mostro tutti i
        // suoi client (selezione della radio = tutte le associazioni).
        if(curr!==start && typeof _isRadioPid==='function' && _isRadioPid(curr)) continue;
        for(const l of _linksForPort(curr)){
            const nextPorts = _linkAdjacentPorts(l, curr);
            if(!nextPorts.length) continue;
            store.highPath.add(l.id);
            nextPorts.forEach(nxt=>{ if(!vis.has(nxt)) q.push(nxt); });
        }
    }
}

expose({
    onDragStart, handleDrop, handlePointerDown, handlePointerMove, handlePointerUp,
    handleDoubleClick, handleFloorDoubleClick, _cancelLink, _tryFinishLink, trace,
    _traceNodeFloor,
});

// ASSE B — drag della palette (ex ondragstart="onDragStart(event)" inline): ogni
// .equip-item porta data-dragstart="equip" e il listener delegato chiama onDragStart(ev).
// L'attributo draggable="true" resta sull'elemento (necessario per il drag HTML5).
registerDragstartActions({ equip: (el, ev) => onDragStart(ev) });

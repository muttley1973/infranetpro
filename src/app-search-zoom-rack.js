// ============================================================
// SEARCH, ZOOM & RACK UI FRONTEND
// Ricerca globale, zoom/pan, divider ridimensionabili,
// palette sidebar, menu rack/floor, gestione rack e import mappa.
// Estratto da app.js — migrato a modulo ESM (src/).
// I globali legacy si leggono via win.*; t (i18n) dal ponte.
// ============================================================
import { isShelfHidden, shelfRackOf, openShelfRack } from './app-shelf.js';   // cicli benigni: uso solo a runtime
import { shelfOf } from '../lib/shelf.js';
import { expose, t } from './_bridge.js';
import { registerClickActions, registerChangeActions, registerInputActions, registerFocusActions, registerKeydownActions } from './app-delegation.js';   // ASSE B: event delegation (data-act/change/input/focus/keydown) — toolbar rack/zoom/palette + search box
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { escapeHTML, uid, hexToRgba, normalizePortStatus, normalizeNumber, floorStructEl } from './app-util.js';
import { nodeById, markDirty, getNodeByPortId, getNodeDisplayName, pushHistory, renderCables, _showToast, getRackById, getRackName, getNodeRackSize, getPortConnectionCount, getNodePortCount, getRackSize, _repairRackPlacements, _removeNodeById, _resetSelection } from './app.js';   // ritiro ponte: funzioni del nucleo (ex win.*)
import { showAlert, showPrompt, showConfirm } from './app-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderProps } from './app-properties.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderAll, rackUPx } from './app-render-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { TYPES, typeName, _nodeSpecView } from './app-types.js';   // ritiro ponte fase 1: catalogo tipi (ex TYPES) + nome localizzato
import { trace } from './app-pointer.js';   // ritiro ponte: funzioni topo/discovery/vlan/snmp (ex win.*)
import { macMatchesQuery } from '../lib/mac-class.js';   // la ricerca per MAC confronta chiavi, non testo
import { pairOf, frontOf, otherSide, listed, pairLabels } from '../lib/rack-pair.js';   // un armadio con due strati (davanti / dietro): UN campo sul rack dietro
import { floorFit, isFactoryView, cutOffAtFactory } from '../lib/floor-fit.js';   // «vedi tutto» e l'apertura inquadrata
import { isReadOnly } from './app-viewer-lock.js';   // il doppio clic sul tasto di uno strato rinomina: non per un visualizzatore
import { snapFloor, FLOOR_SNAP_STEP } from '../lib/floor-snap.js';   // aggancio alla griglia: stessa regola del drag (rispetta gridHidden) + il passo che la griglia DISEGNA

// Stato ricerca: module-local (prima era `let` in app.js, usato SOLO qui).
let searchResults = [], activeSearchIndex = -1;

// ---- Helper search ----------------------------------------------------------

function getSearchIcon(kind,type='') {
    if(kind==='port') return 'fa-ethernet';
    if(kind==='link') return 'fa-link';
    return TYPES[type]?.icon||(TYPES[type]?.isRack?'fa-server':'fa-cube');
}
// Il testo su cui si cerca una porta. Oltre a «apparato · id · stato · numero VLAN · velocità» ci va ciò che la
// PERSONA ha scritto o l'apparato ha detto di lei: la descrizione (per convenzione la PRESA: «PP1-14 | 203»),
// il nome dell'interfaccia (`Gi1/0/5`), l'alias letto, l'IP della porta e il NOME della sua VLAN. Prima si
// poteva cercare `vlan:20` ma non «Ospiti», e la presa scritta nel documento non si trovava.
function getPortSummary(pid) {
    const p=store.state.ports[pid]||{}, n=getNodeByPortId(pid);
    const vlan=p.vlan||1, vlanName=(store.state.vlanNames||{})[vlan];
    const parts=[getNodeDisplayName(n),pid,`status:${normalizePortStatus(p.status)}`,
                 `vlan:${vlan}`,`speed:${p.speed||'1G'}`,`connections:${getPortConnectionCount(pid)}`];
    if(n?.rackId) parts.push(`rack:${getRackName(n.rackId)}`);
    for(const extra of [p.desc,p.ifName,p.alias,p.ip,vlanName]) if(extra) parts.push(String(extra));
    return parts.join(' ');
}

// ============================================================
// SEARCH
// ============================================================
function buildSearchResults(query) {
    const q=query.trim().toLowerCase();
    if(q.length<2) return [];
    // Tre liste, poi in coda: prima gli APPARATI, poi le porte, poi i cavi. Con il tetto a 40, le porte di un
    // apparato (ora anche per descrizione, VLAN e IP) riempivano la lista e chi stava dopo non si vedeva più.
    const devices=[], ports=[], links=[];

    store.state.nodes.forEach(node=>{
        const view = typeof _nodeSpecView==='function' ? _nodeSpecView(node) : node;
        const def=TYPES[node.type]; if(!def) return;
        const measured = (node.integration && node.integration.inventory) || {};   // la matricola LETTA via SNMP
        const hay=[view.id,view.name,def.name,typeName(node.type),view.type,view.hostname,view.brand,view.model,view.ip,view.ip6,view.mac,
                   view.serialNumber,measured.serialNumber,
                   view.assignedUser,
                   view.rackId,getRackName(view.rackId),view.notes]
                  .filter(Boolean).join(' ').toLowerCase();
        // Il MAC si cerca per CHIAVE, non per testo: `aa-bb-cc…` e `aabb.ccdd.eeff` trovano `AA:BB:CC:…` (lib/mac-class.js).
        if(hay.includes(q) || macMatchesQuery(view.mac, q)){
            const loc=def.isRack?`${getRackName(node.rackId)} - U${node.rackU||'?'}`
                                 :`Floor ${Math.round(node.x||0)}, ${Math.round(node.y||0)}`;
            const userTag = view.assignedUser ? ` - 👤 ${view.assignedUser}` : '';
            devices.push({kind:'device',id:node.id,icon:getSearchIcon('device',node.type),
                title:`${getNodeDisplayName(node)} (${typeName(node.type)})`,
                meta:`${loc} - ${getNodePortCount(node)} porte${userTag}`});
        }
        const pCount=getNodePortCount(node);
        for(let i=1;i<=pCount;i++){
            const pid=`${node.id}-${i}`;
            if(getPortSummary(pid).toLowerCase().includes(q)){
                const pi=store.state.ports[pid]||{};
                // la presa scritta (o il nome dell'interfaccia) in coda: è ciò che si cercava, e dice PERCHÉ la porta è qui
                const trovato=[pi.ifName,pi.desc].filter(Boolean).join(' · ');
                ports.push({kind:'port',id:pid,icon:getSearchIcon('port'),
                    title:`${getNodeDisplayName(node)} - Porta ${i}`,
                    meta:`ID ${pid} - VLAN ${pi.vlan||1} - ${getPortConnectionCount(pid)} conn.${trovato?` - ${trovato}`:''}`});
            }
        }
    });

    store.state.links.forEach(link=>{
        const sn=getNodeByPortId(link.src), dn=getNodeByPortId(link.dst);
        const hay=[link.id,link.src,link.dst,getNodeDisplayName(sn),getNodeDisplayName(dn),
                   getRackName(sn?.rackId),getRackName(dn?.rackId),
                   `vlan:${(store.state.ports[link.src]||{}).vlan||1}`].filter(Boolean).join(' ').toLowerCase();
        if(hay.includes(q))
            links.push({kind:'link',id:link.id,icon:getSearchIcon('link'),
                title:`${link.src} → ${link.dst}`,
                meta:`${getNodeDisplayName(sn)} → ${getNodeDisplayName(dn)} - VLAN ${(store.state.ports[link.src]||{}).vlan||1}`});
    });
    return devices.concat(ports,links).slice(0,40);
}

function handleSearchInput(v) {
    searchResults=buildSearchResults(v); activeSearchIndex=searchResults.length?0:-1;
    renderSearchResults(v);
}
function handleSearchKey(e) {
    if(e.key==='Escape'){clearSearch();return;}
    if(!searchResults.length) return;
    if(e.key==='ArrowDown'){e.preventDefault();activeSearchIndex=(activeSearchIndex+1)%searchResults.length;renderSearchResults(document.getElementById('global-search').value);}
    if(e.key==='ArrowUp')  {e.preventDefault();activeSearchIndex=(activeSearchIndex-1+searchResults.length)%searchResults.length;renderSearchResults(document.getElementById('global-search').value);}
    if(e.key==='Enter'&&activeSearchIndex>=0){e.preventDefault();selectSearchResult(activeSearchIndex);}
}
function renderSearchResults(query) {
    const panel=document.getElementById('search-results'), clearBtn=document.getElementById('global-search-clear');
    clearBtn.style.display=query?'block':'none';
    if(!query||query.trim().length<2){panel.style.display='none';panel.innerHTML='';return;}
    panel.style.display='block';
    if(!searchResults.length){panel.innerHTML=`<div class="search-empty">${t('pnl.sys.noResults')}</div>`;return;}
    panel.innerHTML=searchResults.map((r,i)=>`
        <button class="search-result ${i===activeSearchIndex?'active':''}" data-act="search-pick" data-idx="${i}">
            <i class="fas ${escapeHTML(r.icon)}"></i>
            <span><span class="search-title">${escapeHTML(r.title)}</span><br><span class="search-meta">${escapeHTML(r.meta)}</span></span>
            <span class="search-kind">${escapeHTML(r.kind)}</span>
        </button>`).join('');
}
// Esportata: il ramo Escape in app.js la chiama. Era module-local e la chiamata
// bare lanciava ReferenceError, uccidendo TUTTO il ramo Escape (vedi app.js).
export function clearSearch() {
    document.getElementById('global-search').value=''; searchResults=[]; activeSearchIndex=-1;
    document.getElementById('global-search-clear').style.display='none';
    document.getElementById('search-results').style.display='none';
    document.getElementById('search-results').innerHTML='';
}
function selectSearchResult(index) {
    const r=searchResults[index]; if(!r) return;
    clearSearch(); store.highPath.clear();
    if(r.kind==='device'){
        const n=nodeById(r.id); if(!n) return;
        selectAndFocusNode(n);
    } else if(r.kind==='port'){
        const n=getNodeByPortId(r.id); if(!n) return;
        ensureNodeRackVisible(n); store.selType='port'; store.selId=r.id;
        trace(r.id); renderAll(); focusNode(n);
    } else if(r.kind==='link'){
        const link=store.state.links.find(l=>l.id===r.id); if(!link) return;
        const sn=getNodeByPortId(link.src), dn=getNodeByPortId(link.dst);
        const rn=TYPES[sn?.type]?.isRack?sn:(TYPES[dn?.type]?.isRack?dn:null);
        ensureNodeRackVisible(rn); store.highPath.add(link.id); store.selType=null; store.selId=null;
        renderAll(); focusNode(rn||sn||dn);
    }
}
export function ensureNodeRackVisible(n){
    if(n&&TYPES[n.type]?.isRack&&n.rackId&&n.rackId!==store.state.currentRack){
        store.state.currentRack=n.rackId; renderRackTabs();
    }
}
export function selectAndFocusNode(n){ensureNodeRackVisible(n);store.selType='node';store.selId=n.id;renderAll();focusNode(n);}
export function focusNode(n){
    if(!n) return;
    const def=TYPES[n.type];
    // Sta su un ripiano e in planimetria non si disegna: si va al suo armadio.
    if(def?.isFloor && isShelfHidden(n)){ openShelfRack(shelfRackOf(n).id, shelfOf(store.state.nodes, n)); return; }
    if(def?.isFloor){
        const fp=document.getElementById('floorplan').getBoundingClientRect();
        const tx=n.x+(def.isStructural?(n.w||200)/2:0), ty=n.y+(def.isStructural?(n.h||200)/2:0);
        store.state.floorView.x=fp.width/2-tx*store.state.floorView.zoom;
        store.state.floorView.y=fp.height/2-ty*store.state.floorView.zoom;
        updateTransforms();
    } else if(def?.isRack){
        const sU=n.sizeU!==undefined?n.sizeU:def.sizeU||1, rs=getNodeRackSize(n);
        const _U=(typeof rackUPx==='function')?rackUPx():24;
        // Pan via translate (lo zoom è transform:scale): porta il device a ~120px
        // dall'alto del viewport. Vedi updateTransforms / handlePointerMove.
        store.state.rackView.x=0;
        store.state.rackView.y=120-(rs-(n.rackU||1)-sU+1)*_U*store.state.rackView.zoom;
        updateTransforms();
    }
}

// ============================================================
// ZOOM & PAN
// ============================================================
// Sotto questa dimensione le righe si toccano e la griglia diventa una tinta
// piatta invece di un reticolo. Col passo di 20px ci si arriva sotto il 40% di zoom.
const GRID_MIN_CELL_PX = 8;

/**
 * Disegna la griglia della planimetria. È la GEMELLA del transform della tela e
 * vive accanto a lui apposta: dicono la stessa cosa (dove sto guardando) a due
 * elementi diversi, e separarle è il modo in cui divergerebbero.
 *
 * Perché non ha un bordo: la griglia è figlia della VISTA, non della tela, e a
 * muoversi è il suo `background-position`. Un motivo ripetuto non ha estremi —
 * mentre un background dentro un rettangolo di 5000×5000px finisce dove finisce il
 * rettangolo, che è com'era prima del 30/08.
 *
 * L'invariante che conta: **ogni riga disegnata è una posizione di aggancio.** Un
 * oggetto a coordinata modello X sta sullo schermo a `floorView.x + X·zoom`; le
 * righe cadono a `floorView.x + k·cella`. Con cella = FLOOR_SNAP_STEP·zoom le due
 * famiglie coincidono a qualunque ingrandimento.
 */
export function paintFloorGrid(){
    const g = document.getElementById('floorplan-grid');
    if(!g) return;
    // La visibilità la dichiara una CLASSE sul body e la applica il CSS, invece di
    // uno `style.display` scritto qui: così il disegno non esiste finché lo stato
    // non è noto, e una griglia salvata spenta non compare per poi sparire (il
    // lampo al caricamento). Chi ACCENDE resta uno solo, questa funzione.
    document.body.classList.toggle('grid-on', !store.state.gridHidden);
    if(store.state.gridHidden) return;
    const zoom = store.state.floorView.zoom || 1;
    let cella = FLOOR_SNAP_STEP * zoom;
    // ⚠️ Si RADDOPPIA, mai si dimezza. Raddoppiando si disegna un SOTTOINSIEME dei
    // punti di aggancio (una riga ogni 2, poi ogni 4…): ciò che si vede resta vero,
    // se ne vede solo meno. Dimezzando si disegnerebbero righe dove non si aggancia
    // niente — una griglia che mente su dove ti fermerai.
    while(cella < GRID_MIN_CELL_PX) cella *= 2;
    g.style.backgroundSize = cella+'px '+cella+'px';
    g.style.backgroundPosition = store.state.floorView.x+'px '+store.state.floorView.y+'px';
}

export function updateTransforms(){
    document.getElementById('floor-canvas').style.transform=`translate(${store.state.floorView.x}px,${store.state.floorView.y}px) scale(${store.state.floorView.zoom})`;
    paintFloorGrid();
    document.getElementById('floor-zoom-lbl').innerText=Math.round(store.state.floorView.zoom*100)+'%';
    document.getElementById('rack-chassis-wrap').style.transform=`translate(${store.state.rackView.x||0}px,${store.state.rackView.y||0}px) scale(${store.state.rackView.zoom})`;
    const _zl = document.getElementById('rack-zoom-lbl');
    _zl.innerText=Math.round(store.state.rackView.zoom*100)+'%';
    // Segnala che stai guardando una PARTE del rack: senza, l'unico indizio che i
    // fianchi sono fuori e' che mancano, e cio' che manca non si vede.
    const _fz = rackFitZoom();
    _zl.classList.toggle('over-fit', _fz !== null && store.state.rackView.zoom > _fz + 0.001);
    applyUiColors(); renderCables();
    // #rack-chassis-wrap ha transition:transform .1s in CSS (animazione zoom),
    // quindi le coordinate dei LED rack restano in movimento per ~100ms.
    // Il primo renderCables() ha disegnato i cavi alle coordinate iniziali
    // (sbagliate); rifa il render a transizione conclusa per riallineare i
    // cavi alle nuove posizioni dei LED. Coalescing in renderCables: se nel
    // frattempo c'e' gia' un rAF schedulato, questo non duplica.
    setTimeout(renderCables, 140);
}
export function applyUiColors(){
    const c=store.state.uiColors||{};
    document.getElementById('floorplan').style.backgroundColor   = c.floorBg||'#0d1117';
    document.getElementById('rack-viewport').style.backgroundColor = c.rackBg||'#ffffff';
}
function zoomFloor(delta,ex=null,ey=null){
    const old=store.state.floorView.zoom;
    store.state.floorView.zoom=Math.max(0.05,Math.min(5,old+delta));
    const fp=document.getElementById('floorplan').getBoundingClientRect();
    if(ex!==null){
        const mx=ex-fp.left,my=ey-fp.top;
        store.state.floorView.x=mx-(mx-store.state.floorView.x)/old*store.state.floorView.zoom;
        store.state.floorView.y=my-(my-store.state.floorView.y)/old*store.state.floorView.zoom;
    } else {
        const cx=fp.width/2,cy=fp.height/2;
        store.state.floorView.x=cx-(cx-store.state.floorView.x)/old*store.state.floorView.zoom;
        store.state.floorView.y=cy-(cy-store.state.floorView.y)/old*store.state.floorView.zoom;
    }
    updateTransforms(); markDirty();
}
// Come in planimetria: lo zoom si ANCORA al punto che guardi (il cursore con la rotellina, il centro della finestra con i bottoni) e non
// c'e' animazione — la risposta e' immediata. Il rack ha l'origine in alto al centro: il punto fermo si calcola dal riquadro del wrap
// (con la transizione tolta il riquadro e' sempre quello vero), e lo scarto si somma alla traslazione.
function zoomRack(delta, ex=null, ey=null){
    const rv=store.state.rackView;
    const old=rv.zoom||1;
    const z=Math.max(0.3,Math.min(5,old+delta));
    const wrap=document.getElementById('rack-chassis-wrap'), vp=document.getElementById('rack-viewport');
    if(wrap && vp && z!==old){
        const r=wrap.getBoundingClientRect(), v=vp.getBoundingClientRect();
        const px=ex!==null?ex:v.left+v.width/2, py=ey!==null?ey:v.top+v.height/2;
        const k=1-z/old, cx=r.left+r.width/2, cy=r.top;   // C = dove sta ora l'origine (alto, centro)
        rv.x=(rv.x||0)+(px-cx)*k; rv.y=(rv.y||0)+(py-cy)*k;
    }
    rv.zoom=z;
    updateTransforms(); markDirty();
}
// Lo zoom al quale il rack ENTRA tutto nella sua finestra. Il chassis ha una
// larghezza fissa (356px + i montanti) mentre il viewport dipende dal pannello,
// quindi il punto di pareggio non e' una costante: si misura. Torna null se gli
// elementi non ci sono ancora (primo render) — chi chiama non deve inventare.
export function rackFitZoom(){
    const vp = document.getElementById('rack-viewport');
    const ch = document.getElementById('rack-chassis');
    if(!vp || !ch) return null;
    // ⚠️ offsetWidth, NON getBoundingClientRect: il rect è già scalato dal transform
    // E #rack-chassis-wrap ha transition .1s, quindi durante l'animazione dello zoom
    // il rect misura una via di mezzo e il pareggio verrebbe calcolato su un numero
    // che non esiste. La larghezza di LAYOUT il transform non la tocca mai.
    const nat = ch.offsetWidth;                          // larghezza a zoom 1, stabile
    if(!(nat > 0)) return null;
    const cs = getComputedStyle(vp);
    const utile = vp.clientWidth - parseFloat(cs.paddingLeft||0) - parseFloat(cs.paddingRight||0);
    if(!(utile > 0)) return null;
    // Gli stessi estremi di zoomRack: adattare non deve poter uscire dalla scala.
    return Math.max(0.3, Math.min(5, utile / nat));
}
// ⭐ La via di RITORNO. Zoomare il rack e' il gesto normale per leggere le porte, ma
// sopra il punto di pareggio i fianchi finiscono oltre l'overflow:hidden del viewport
// e con loro l'ANELLO di stato (assente/non risponde/…): resta una riga rossa
// orizzontale, che si legge come un artefatto invece che come un allarme. Prima si
// tornava indietro a passi del 10% leggendo la percentuale; ora la percentuale E' il
// comando. Il pan orizzontale si azzera (il viewport centra da se'), quello verticale
// segue lo zoom cosi' resti sulla stessa unita' invece di essere sbalzato in cima.
export function fitRack(){
    const z = rackFitZoom(); if(z === null) return;
    const old = store.state.rackView.zoom || 1;
    store.state.rackView.zoom = z;
    store.state.rackView.x = 0;
    store.state.rackView.y = (store.state.rackView.y || 0) * (z / old);
    updateTransforms(); markDirty();
}
// ── «VEDI TUTTO» in planimetria ─────────────────────────────────────────────
// I riquadri di ciò che è disegnato, in coordinate di tela. Si misurano a schermo (i nodi si centrano con un transform,
// che offsetLeft non vede) e si riportano indietro con la vista corrente.
function _floorBoxes(fp){
    const r0 = fp.getBoundingClientRect(), v = store.state.floorView, z = v.zoom || 1;
    const els = [...document.querySelectorAll('#floor-structures > *, #floor-items > *')];
    const bg = document.getElementById('floor-bg-img');
    if(bg && store.state.bgImage) els.push(bg);
    return els.map(el => el.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0)
        .map(r => ({ x: (r.left - r0.left - (v.x || 0)) / z, y: (r.top - r0.top - (v.y || 0)) / z, w: r.width / z, h: r.height / z }));
}
// Porta la vista a mostrare tutto, lasciando liberi la barra della mappa (in alto) e i comandi (in basso).
export function fitFloor(){
    const fp = document.getElementById('floorplan');
    if(!fp) return false;
    const r = fp.getBoundingClientRect(), bar = document.getElementById('map-view-bar');
    const b = bar && bar.getBoundingClientRect();
    const top = b && b.height ? Math.round(b.bottom - r.top) + 12 : 16;
    const view = floorFit(_floorBoxes(fp), { w: r.width, h: r.height }, { top, right: 24, bottom: 60, left: 24 });
    if(!view) return false;
    Object.assign(store.state.floorView, view);
    updateTransforms();
    return true;
}
// All'apertura: se nessuno ha mai scelto la vista e qualcosa resta fuori, si mostra tutto. Non si marca il progetto come
// modificato: aprire non è modificare (la vista entra nel documento solo se poi si salva per altro).
export function frameFloorOnOpen(){
    const fp = document.getElementById('floorplan');
    if(!fp || !isFactoryView(store.state.floorView)) return;
    const r = fp.getBoundingClientRect();
    if(!(r.width > 0 && r.height > 0)) return;
    const bg = document.getElementById('floor-bg-img');
    if(bg && store.state.bgImage && !bg.complete){ bg.addEventListener('load', frameFloorOnOpen, { once: true }); return; }
    if(cutOffAtFactory(_floorBoxes(fp), { w: r.width, h: r.height })) fitFloor();
}
function handleFloorZoom(e){e.preventDefault();zoomFloor(e.deltaY>0?-0.1:0.1,e.clientX,e.clientY);}
function handleRackZoom(e){e.preventDefault();zoomRack(e.deltaY>0?-0.1:0.1,e.clientX,e.clientY);}

// ---- Pinch a due dita (touch) ----------------------------------------------
// La geometria del gesto sta qui, dove vivono zoom e pan; chi LEGGE le dita e
// decide quando il gesto comincia e finisce e' src/app-touch.js.
// Tutto e' calcolato dallo stato INIZIALE del gesto, mai a passi: cosi' il clamp
// dello zoom non fa derivare il punto sotto le dita (a passi, uno zoom fermo al
// limite si porterebbe dietro il resto del rapporto e il contenuto "scapperebbe").
// Il principio e' uno solo: il punto della tela che stava sotto il centro delle
// due dita all'inizio resta sotto il centro delle due dita adesso. Vale per il
// pavimento (origine della tela = angolo della finestra) e per il rack (origine =
// centro-alto dello chassis, cioe' il transform-origin di #rack-chassis-wrap):
// schermo = origine + traslazione + zoom * punto. Cambia solo l'origine.
// Torna null se gli elementi non ci sono: chi chiama non deve inventare.
export function pinchBegin(pane){
    const v = pane === 'rack' ? store.state.rackView : store.state.floorView;
    let box;
    if(pane === 'rack'){
        const wrap = document.getElementById('rack-chassis-wrap');
        if(!wrap) return null;
        // L'origine e' il centro-alto del riquadro SCALATO: lo scale non lo muove (e'
        // il transform-origin), lo sposta solo la traslazione, che si toglie.
        // ⚠️ Il chiamante spegne la transition (body.rack-panning) PRIMA di chiamare:
        // a meta' animazione il rect misurerebbe una via di mezzo che non esiste.
        const r = wrap.getBoundingClientRect();
        box = { ox: r.left + r.width / 2 - (v.x || 0), oy: r.top - (v.y || 0) };
    } else {
        const fp = document.getElementById('floorplan');
        if(!fp) return null;
        const r = fp.getBoundingClientRect();
        box = { ox: r.left, oy: r.top };
    }
    return { pane, v, ox: box.ox, oy: box.oy, z0: v.zoom || 1, x0: v.x || 0, y0: v.y || 0 };
}
export function pinchApply(s, scale, m0x, m0y, mx, my){
    // Gli stessi estremi di zoomFloor / zoomRack: il pinch non puo' uscire dalla scala.
    const lo = s.pane === 'rack' ? 0.3 : 0.05, hi = 5;
    const z = Math.max(lo, Math.min(hi, s.z0 * scale));
    const px = (m0x - s.ox - s.x0) / s.z0, py = (m0y - s.oy - s.y0) / s.z0;
    s.v.zoom = z;
    s.v.x = mx - s.ox - px * z;
    s.v.y = my - s.oy - py * z;
    updateTransforms();
}
// Mentre due dita pizzicano, il percorso Safari gesture* (sotto) deve tacere: su
// iPad il pinch del tocco arriva SIA come pointer events SIA come gesture*, e
// applicarli tutti e due raddoppierebbe lo zoom. Il trackpad di un iPad non passa
// da qui (non ci sono dita), quindi per lui gesture* continua a valere.
let _touchPinch = false;
export function setTouchPinchActive(on){ _touchPinch = !!on; }

// ---- Pinch-to-zoom su trackpad --------------------------------------------
// Chrome/Firefox mandano il pinch del trackpad gia' come wheel+ctrlKey, quindi
// handleFloorZoom/handleRackZoom lo prendono. Su SAFARI no: il pinch e' una
// serie di gesturestart/gesturechange/gestureend con e.scale CUMULATIVO (1
// all'inizio). Convertiamo il RAPPORTO fra due change in un delta additivo, per
// riusare le stesse zoomFloor/zoomRack tenendo il fuoco sotto le dita
// (e.clientX/Y). preventDefault ferma lo zoom-pagina; i gesture* sono non-passivi
// di default, quindi vale. Vendor-neutral: e' una capacita' del browser, non del lab.
(function(){
    function wirePinch(el, apply){
        if(!el || el._pinchWired) return;
        el._pinchWired = true;
        let last = 1;
        el.addEventListener('gesturestart',  e=>{ e.preventDefault(); last = e.scale || 1; });
        el.addEventListener('gesturechange', e=>{
            e.preventDefault();
            if(_touchPinch){ last = e.scale || last; return; }   // lo zoom lo sta gia' facendo il pinch a due dita (app-touch.js); si tiene il passo per non saltare dopo
            const s = e.scale || last;
            const ratio = s / (last || 1);
            last = s;
            if(ratio && ratio !== 1) apply(ratio, e.clientX, e.clientY);
        });
        el.addEventListener('gestureend',    e=>{ e.preventDefault(); last = 1; });
    }
    function wireAll(){
        wirePinch(document.getElementById('floorplan'),
            (ratio, x, y)=> zoomFloor(store.state.floorView.zoom * (ratio - 1), x, y));
        wirePinch(document.getElementById('rack-viewport'),
            (ratio)=> zoomRack(store.state.rackView.zoom * (ratio - 1)));
    }
    if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', wireAll);
    else wireAll();
}());

// ---- Resize/collapse divider floor ↔ rack (orizzontale) --------------------
// _rackCollapsed deve stare su window: lo leggono BARE (anche senza typeof-guard,
// es. app-render-core renderFloor dblclick) file ancora-legacy + app.js. Tenerlo
// module-local `let` lo nasconderebbe nell'IIFE del bundle → ReferenceError.
store._rackCollapsed = store._rackCollapsed || false;

export function toggleRackPanel(){
    const rv = document.getElementById('rack-view');
    const ic = document.getElementById('rack-collapse-icon');
    const dv = document.getElementById('floor-rack-divider');
    store._rackCollapsed = !store._rackCollapsed;
    rv.classList.toggle('collapsed', store._rackCollapsed);
    if(ic) ic.className = store._rackCollapsed ? 'fas fa-chevron-left' : 'fas fa-chevron-right';
    if(dv) dv.title = store._rackCollapsed ? 'Clic per mostrare rack' : 'Trascina per ridimensionare · Clic per nascondere rack';
    setTimeout(renderCables, 280); // dopo la transizione CSS
}

// Divisore trascinabile fra due colonne. UNA sola implementazione per i due
// divisori (palette e rack), scritta con i Pointer Events: mouse, dito e penna
// fanno lo stesso gesto. Prima erano due copie di mousedown/mousemove/mouseup, e
// col dito non si muovevano affatto. `grow` e' il verso: +1 se trascinare a destra
// allarga il pannello (palette), -1 se lo restringe (rack, che sta a destra).
// Il pannello sta fra `min` px e `maxFrac` della finestra.
function wireDividerDrag({ dividerId, collapseBtnId, panelId, grow, min, maxFrac }){
    let dragging=false, pid=null, startX=0, startW=0;
    document.addEventListener('pointerdown', e=>{
        if(e.button>0) return;   // solo tasto principale (o contatto): il destro non ridimensiona
        const d=document.getElementById(dividerId);
        if(!d) return;
        const onDivider = e.target===d || (d.contains(e.target) && !e.target.closest('#'+collapseBtnId));
        if(!onDivider) return;
        dragging=true; pid=e.pointerId;
        startX=e.clientX;
        startW=document.getElementById(panelId).getBoundingClientRect().width;
        d.classList.add('dragging');
        document.body.style.cursor='ew-resize';
        document.body.style.userSelect='none';
    });
    document.addEventListener('pointermove', e=>{
        if(!dragging || e.pointerId!==pid) return;
        const newW=Math.min(Math.max(startW+(e.clientX-startX)*grow, min), window.innerWidth*maxFrac);
        const p=document.getElementById(panelId);
        p.style.width=newW+'px';
        p.style.minWidth=newW+'px';
        renderCables();
    });
    const end = e=>{
        if(!dragging || e.pointerId!==pid) return;
        dragging=false; pid=null;
        const d=document.getElementById(dividerId);
        if(d) d.classList.remove('dragging');
        document.body.style.cursor='';
        document.body.style.userSelect='';
    };
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
}
wireDividerDrag({ dividerId:'floor-rack-divider', collapseBtnId:'rack-collapse-btn', panelId:'rack-view',    grow:-1, min:260, maxFrac:0.65 });

// ---- Resize/collapse divider sidebar sx ↔ floor (orizzontale) ---------------
let _sidebarCollapsed = false;

function toggleSidebarPanel(){
    const sb = document.getElementById('sidebar-left');
    const ic = document.getElementById('sidebar-collapse-icon');
    const dv = document.getElementById('sidebar-divider');
    _sidebarCollapsed = !_sidebarCollapsed;
    sb.classList.toggle('collapsed', _sidebarCollapsed);
    if(ic) ic.className = _sidebarCollapsed ? 'fas fa-chevron-right' : 'fas fa-chevron-left';
    if(dv) dv.title = _sidebarCollapsed ? 'Clic per mostrare palette' : 'Trascina per ridimensionare · Clic per nascondere palette';
    setTimeout(renderCables, 280);
}

wireDividerDrag({ dividerId:'sidebar-divider',    collapseBtnId:'sidebar-collapse-btn', panelId:'sidebar-left', grow:+1, min:180, maxFrac:0.45 });

// ============================================================
// PALETTE UI
// ============================================================
const _PALETTE_GROUPS_PREF_KEY='infranet.palette.groups.v1';
const _PALETTE_GROUPS_DEFAULT={
    ambienti:true,
    floor_net:true,
    floor_endpoints:true,
    rack_passive:true,
    rack_active:true
};
let _paletteGroups={..._PALETTE_GROUPS_DEFAULT};

function _loadPaletteGroupPrefs(){
    try{
        const raw=localStorage.getItem(_PALETTE_GROUPS_PREF_KEY);
        if(!raw) return;
        const parsed=JSON.parse(raw);
        if(parsed && typeof parsed==='object'){
            _paletteGroups={..._PALETTE_GROUPS_DEFAULT,...parsed};
        }
    }catch(_){}
}

function _savePaletteGroupPrefs(){
    try{ localStorage.setItem(_PALETTE_GROUPS_PREF_KEY, JSON.stringify(_paletteGroups)); }catch(_){}
}

function _syncPaletteGroupUi(){
    document.querySelectorAll('#sidebar-left .palette-group').forEach(group=>{
        const key=group.dataset.paletteGroup;
        const open=_paletteGroups[key]!==false;
        group.classList.toggle('collapsed', !open);
        const head=group.querySelector('.palette-group-head');
        if(head) head.setAttribute('aria-expanded', open ? 'true' : 'false');
    });
}

function togglePaletteGroup(groupKey){
    _paletteGroups[groupKey]=!(_paletteGroups[groupKey]!==false);
    _savePaletteGroupPrefs();
    _syncPaletteGroupUi();
}

function setPaletteGroupsExpanded(expanded){
    document.querySelectorAll('#sidebar-left .palette-group').forEach(group=>{
        _paletteGroups[group.dataset.paletteGroup]=!!expanded;
    });
    _savePaletteGroupPrefs();
    _syncPaletteGroupUi();
}

function filterPaletteItems(raw){
    const q=String(raw||'').trim().toLowerCase();
    document.querySelectorAll('#sidebar-left .equip-item').forEach(item=>{
        const txt=(item.textContent||'').trim().toLowerCase();
        const show=!q || txt.includes(q);
        item.style.display=show ? '' : 'none';
    });
    document.querySelectorAll('#sidebar-left .palette-group').forEach(group=>{
        const hasVisible=[...group.querySelectorAll('.equip-item')]
            .some(item=>item.style.display!=='none');
        group.classList.toggle('empty', !hasVisible);
        if(!q) return;
        group.classList.toggle('collapsed', !hasVisible);
        const head=group.querySelector('.palette-group-head');
        if(head) head.setAttribute('aria-expanded', hasVisible ? 'true' : 'false');
    });
    if(!q) _syncPaletteGroupUi();
    const clearBtn=document.getElementById('palette-search-clear');
    if(clearBtn) clearBtn.style.visibility=q ? 'visible' : 'hidden';
}

function clearPaletteFilter(){
    const input=document.getElementById('palette-search');
    if(input){ input.value=''; input.focus(); }
    filterPaletteItems('');
}

export function initPaletteUi(){
    _loadPaletteGroupPrefs();
    _syncPaletteGroupUi();
    filterPaletteItems('');
}

// ============================================================
// MENU RACK / FLOOR
// ============================================================
function toggleRackMenu(){
    const d=document.getElementById('rack-menu-dropdown');
    if(!d) return;
    d.style.display=d.style.display==='none'?'block':'none';
    if(d.style.display==='block' && typeof _updateRackUNumLabel==='function') _updateRackUNumLabel();
}
export function closeRackMenu(){
    const d=document.getElementById('rack-menu-dropdown');
    if(d) d.style.display='none';
}
export function closeFloorMenu(){
    const d=document.getElementById('floor-menu-dropdown');
    if(d) d.style.display='none';
}
function _setMenuItemDisabled(id, disabled){
    const el=document.getElementById(id);
    if(!el) return;
    if(disabled) el.setAttribute('disabled','disabled');
    else el.removeAttribute('disabled');
}
function _updateFloorMenuState(){
    const hasMap=!!store.state.bgImage;
    const up=document.getElementById('floor-menu-upload-label');
    const li=document.getElementById('floor-menu-lock-icon');
    const ll=document.getElementById('floor-menu-lock-label');
    const cta=document.getElementById('floor-menu-cta');
    const hint=document.getElementById('floorplan-toolbar-hint');
    if(up) up.textContent=hasMap?'Sostituisci mappa':'Importa mappa';
    if(li) li.className=`fas ${store.state.bgImageLocked?'fa-lock-open':'fa-lock'}`;
    if(ll) ll.textContent=store.state.bgImageLocked?'Sblocca scala mappa':'Blocca scala mappa';
    if(cta) cta.textContent=hasMap?'Azioni':'Importa mappa';
    if(hint) hint.style.display=hasMap?'none':'block';
    _setMenuItemDisabled('floor-menu-lock-btn', !hasMap);
    _setMenuItemDisabled('floor-menu-fit-btn', !hasMap || !!store.state.bgImageLocked);
    _setMenuItemDisabled('floor-menu-reset-btn', !hasMap || !!store.state.bgImageLocked);
    _setMenuItemDisabled('floor-menu-clear-btn', !hasMap);
}
export function _updateFloorToolbarVisibility(){
    const wrap=document.getElementById('floorplan-toolbar-wrap');
    if(!wrap) return;
    const show=store._viewMode==='map';
    wrap.style.display=show?'block':'none';
    if(!show) closeFloorMenu();
    _updateFloorMenuState();
}

// ============================================================
// RACK MANAGEMENT
// ============================================================
export function _updateRackFloorBtn(){
    const btn=document.getElementById('btn-rack-floor'); if(!btn) return;
    // In una coppia il segnaposto sulla planimetria e' UNO, quello del rack davanti.
    const rack=store.state.racks.find(r=>r.id===frontOf(store.state.racks, store.state.currentRack));
    const onFloor=rack&&rack.x!==undefined;
    const _t=(typeof t==='function')?t:(k=>k);
    btn.setAttribute('data-tip', onFloor?_t('rack.titleRemove'):_t('rack.titlePlace'));
    btn.innerHTML=`<i class="fas ${onFloor?'fa-map-marker-alt':'fa-map-pin'}"></i> ${onFloor?_t('rack.offFloor'):_t('rack.onFloor')}`;
    btn.className=`rack-menu-item${onFloor?' primary':''}`;
    btn.style.cssText='';
}

function toggleRackOnFloor(){
    const rack=store.state.racks.find(r=>r.id===frontOf(store.state.racks, store.state.currentRack)); if(!rack) return;   // coppia: il segnaposto e' del rack davanti
    pushHistory();
    if(rack.x!==undefined){
        delete rack.x; delete rack.y;
    } else {
        // Centra nella viewport corrente della planimetria
        const fp=document.getElementById('floorplan');
        const cx=(fp.clientWidth/2-store.state.floorView.x)/store.state.floorView.zoom;
        const cy=(fp.clientHeight/2-store.state.floorView.y)/store.state.floorView.zoom;
        // Aggancio alla griglia solo se la griglia c'è: con l'interruttore spento
        // il segnaposto si appoggia dove sta il centro, come il drag a mano.
        rack.x=snapFloor(cx, store.state.gridHidden);
        rack.y=snapFloor(cy, store.state.gridHidden);
    }
    renderAll(); markDirty();
}

export function renderRackTabs(){
    const sel=document.getElementById('rack-select'); sel.innerHTML='';
    // Una coppia (davanti + dietro) e' UN armadio: nel selettore compare una volta, col rack davanti, e l'interruttore
    // «Davanti | Dietro» passa da uno strato all'altro. Il segno ⇄ dice che ha due strati.
    const current = frontOf(store.state.racks, store.state.currentRack);
    listed(store.state.racks).forEach(r=>{
        // Un render NON scrive nel documento: l'altezza non dichiarata resta tale
        // (il ripiego 42U lo mette getRackSize sotto, solo per disegnare).
        const opt=document.createElement('option');
        // un armadio a due strati si chiama con la parte in comune dei due nomi («Rack 1» per «Rack 1/F» e «Rack 1/R»)
        const lab=pairLabels(store.state.racks, r.id);
        opt.value=r.id; opt.innerText=lab ? lab.base+' ⇄' : r.name;
        if(r.id===current)opt.selected=true;
        sel.appendChild(opt);
    });
    document.getElementById('rack-size-input').value=getRackSize();
    _updateRackFloorBtn();
    _updateRackSideUi();
}
// L'interruttore «Davanti | Dietro» (solo in una coppia) e le voci del menu che dipendono dalla coppia.
export function _updateRackSideUi(){
    const pair = pairOf(store.state.racks, store.state.currentRack);
    const lab = pairLabels(store.state.racks, store.state.currentRack);
    const tg = document.getElementById('rack-side-toggle');
    if(tg){
        tg.hidden = !pair;
        if(!tg.dataset.bound){ tg.dataset.bound = '1'; tg.addEventListener('dblclick', _renameLayerFromButton); }
        tg.querySelectorAll('[data-side]').forEach(b => {
            const on = !!pair && b.dataset.side === pair.side;
            b.classList.toggle('active', on);
            b.setAttribute('aria-pressed', on ? 'true' : 'false');
            // Sul tasto, la parte dell'etichetta che distingue lo strato (F, R, o A, B…); il nome intero e' nel suggerimento.
            if(lab){
                const L = b.dataset.side === 'rear' ? lab.rear : lab.front;
                b.textContent = L.tag;
                b.setAttribute('data-tip', t(b.dataset.side === 'rear' ? 'rack.side.tipRear' : 'rack.side.tipFront', { name: L.name }));
                b.setAttribute('aria-label', L.name);
            }
        });
    }
    const addRear = document.getElementById('btn-rack-add-rear');
    if(addRear) addRear.hidden = !!pair;
    const unlink = document.getElementById('btn-rack-unlink-rear');
    if(unlink) unlink.hidden = !pair;
}
// Doppio clic sul tasto di uno strato: ne rinomina l'etichetta («Rack 1/F», «Rack 1/A»…), li' dove si legge.
function _renameLayerFromButton(e){
    const b = e.target && e.target.closest ? e.target.closest('[data-side]') : null;
    if(!b || isReadOnly()) return;
    const p = pairOf(store.state.racks, store.state.currentRack); if(!p) return;
    const rack = getRackById(b.dataset.side === 'rear' ? p.rear : p.front); if(!rack) return;
    showPrompt(t('rack.side.renamePrompt'), rack.name, name => {
        if(!name || !name.trim()) return;
        pushHistory();
        rack.name = name.trim();
        renderRackTabs(); renderAll(); markDirty();
    });
}
// Passa all'altro strato dell'armadio (davanti ↔ dietro). Ogni strato e' un rack vero: cambia il rack mostrato, e con lui
// gli apparati che si aggiungono (finiscono nello strato che stai guardando).
export function setRackSide(side){
    const p = pairOf(store.state.racks, store.state.currentRack);
    if(!p) return;
    const target = side === 'rear' ? p.rear : p.front;
    if(target === store.state.currentRack) return;
    store._rearCable = null;
    switchRack(target);
}
// Fronte o retro del rack. Non si salva nel progetto: è come si guarda, non cosa c'è. I pulsanti dicono quale è accesa.
export function setRackFace(face){
    store._rackFace = face === 'rear' ? 'rear' : 'front';
    // Cambiando faccia si lascia ciò che era scelto sull'altra: un cavo di rete o una porta selezionati sul fronte non si vedono
    // sul retro, e un Canc li toglierebbe senza che se ne veda il motivo; il cavo di alimentazione scelto sul retro, viceversa.
    store._rearCable = null;
    store._rearSel = null;
    if(store.selType === 'link' || store.selType === 'port'){ store.selType = null; store.selId = null; }
    document.querySelectorAll('#rack-face-toggle [data-face]').forEach(b => {
        const on = b.dataset.face === store._rackFace;
        b.classList.toggle('active', on);
        b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    // Cambiare faccia è guardare il rack: il ridisegno, con un apparato scelto, riaprirebbe «Proprietà» se la si era chiesta prima.
    store._propsExplicit = false;
    renderAll();
}
export function switchRack(id){
    store.state.currentRack=id;
    // Non azzeriamo store.linkStart: consente di completare un collegamento cross-rack
    // cambiando rack e cliccando la porta destinazione
    if(!store.linkStart) store.selId=null;
    renderRackTabs(); renderAll(); markDirty();
}
function addRack(withRear){
    showPrompt('Nome del rack:','Rack '+(listed(store.state.racks).length+1),name=>{
        if(!name||!name.trim()) return;
        pushHistory();
        // «Fronte + retro»: due strati della stessa altezza, legati da UN campo sul rack dietro (lib/rack-pair.js), con i nomi
        // dell'etichetta fisica: «Rack 1/F» davanti, «Rack 1/R» dietro.
        const front={id:uid('rack'),name:name.trim()+(withRear ? '/F' : ''),sizeU:42};
        store.state.racks.push(front);
        if(withRear) store.state.racks.push({id:uid('rack'),name:name.trim()+'/R',sizeU:42,rearOf:front.id});
        store.state.currentRack=front.id;
        renderRackTabs();renderAll();markDirty();
    });
}
// «Aggiungi il retro»: al rack mostrato, che e' da solo, si affianca il suo strato dietro, della stessa altezza.
function addRearToCurrent(){
    const rack=getRackById(store.state.currentRack);
    if(!rack || rack.rearOf || pairOf(store.state.racks, rack.id)) return;
    pushHistory();
    const rear={id:uid('rack'),name:rack.name+'/R',sizeU:rack.sizeU||42,rearOf:rack.id};
    if(rack.uNumberFromTop) rear.uNumberFromTop=true;
    store.state.racks.push(rear);
    renderRackTabs();renderAll();markDirty();
}
// «Scollega il retro»: i due strati tornano due rack indipendenti (niente si perde: i loro apparati restano dove sono).
function unlinkRear(){
    const p=pairOf(store.state.racks, store.state.currentRack); if(!p) return;
    const rear=getRackById(p.rear); if(!rear) return;
    pushHistory();
    delete rear.rearOf;
    renderRackTabs();renderAll();markDirty();
}
function renameRack(){
    const rack=getRackById(store.state.currentRack); if(!rack) return;
    showPrompt('Rinomina rack:',rack.name,name=>{
        if(!name||!name.trim()) return;
        pushHistory();
        rack.name=name.trim();
        renderRackTabs();markDirty();
    });
}
// Sposta un device rack da un rack all'altro. Trova lo spazio libero nel
// rack destinazione; se non c'e' spazio sufficiente, mostra alert e non
// esegue lo spostamento. Restituisce true se lo spostamento e' avvenuto.
function moveNodeToRack(nodeId, newRackId){
    const n = nodeById(nodeId);
    if(!n || !TYPES[n.type]?.isRack) return false;
    if(n.rackId === newRackId) return false;            // nessun cambio
    const destRack = getRackById(newRackId);
    if(!destRack){ showAlert(t('msg.rack.destNotFound')); return false; }

    const sU = normalizeNumber(n.sizeU, TYPES[n.type]?.sizeU || 1, 1, 60);
    const destSize = normalizeNumber(destRack.sizeU, 42, 6, 60);

    // L'apparato deve fisicamente entrare nel rack destinazione
    if(sU > destSize){
        showAlert(t('msg.rack.tooTall',{sU:sU,name:destRack.name,destSize:destSize}));
        return false;
    }

    // Cerca uno slot libero nel rack destinazione
    const occupied = new Set();
    store.state.nodes.filter(x => x.rackId === newRackId).forEach(x => {
        const s = normalizeNumber(x.sizeU, TYPES[x.type]?.sizeU || 1, 1, destSize);
        for(let u = x.rackU; u < x.rackU + s; u++) occupied.add(u);
    });
    let freeU = null;
    for(let u = destSize - sU + 1; u >= 1; u--){
        let fits = true;
        for(let i = 0; i < sU; i++) if(occupied.has(u + i)){ fits = false; break; }
        if(fits){ freeU = u; break; }
    }
    if(freeU === null){
        showAlert(t('msg.rack.noSpace',{name:destRack.name,sU:sU}));
        return false;
    }

    pushHistory();
    n.rackId = newRackId;
    n.rackU  = freeU;
    markDirty();
    renderAll();
    if(typeof _showToast === 'function'){
        _showToast(t('msg.rack.movedTo',{name:destRack.name,u:freeU}), 'ok');
    }
    return true;
}

function updateRackSize(value){
    const rack=getRackById(store.state.currentRack); if(!rack) return;
    const newSize = normalizeNumber(value, 42, 6, 60);
    const oldSize = rack.sizeU || 42;

    // I due strati di una coppia sono lo STESSO armadio: hanno sempre la stessa altezza.
    const pair = pairOf(store.state.racks, rack.id);
    const members = (pair ? [pair.front, pair.rear] : [rack.id]).map(getRackById).filter(Boolean);
    // Validazione riduzione: verifica che gli apparati esistenti ci stiano, in ciascuno strato.
    if(newSize < oldSize){
        for(const member of members){
            const memberOld = member.sizeU || 42;
            const devices = store.state.nodes.filter(n => TYPES[n.type]?.isRack && n.rackId === member.id);
            let totalU = 0, maxU = 0;
            for(const n of devices){
                const su = normalizeNumber(n.sizeU, TYPES[n.type]?.sizeU || 1, 1, memberOld);
                totalU += su;
                if(su > maxU) maxU = su;
            }
            const _restoreInput = () => {
                const inp = document.getElementById('rack-size-input');
                if(inp) inp.value = oldSize;
            };
            if(maxU > newSize){
                showAlert(t('msg.rack.shrinkMaxU',{newSize:newSize,maxU:maxU}));
                _restoreInput();
                return;
            }
            if(totalU > newSize){
                showAlert(t('msg.rack.shrinkTotalU',{newSize:newSize,totalU:totalU}));
                _restoreInput();
                return;
            }
        }
    }

    pushHistory();
    members.forEach(m => { m.sizeU = newSize; });
    // _repairRackPlacements ridistribuisce con algoritmo no-overlap:
    // sostituisce il vecchio clampRackDevice che causava sovrapposizioni.
    _repairRackPlacements(store.state);
    renderRackTabs(); renderAll(); markDirty();
}
function toggleRackUNumbering(){
    const rack = getRackById(store.state.currentRack); if(!rack) return;
    pushHistory();
    rack.uNumberFromTop = !rack.uNumberFromTop;
    // lo stesso armadio, la stessa numerazione: l'altro strato di una coppia la segue
    const otherId = otherSide(store.state.racks, rack.id), other = otherId ? getRackById(otherId) : null;
    if(other) other.uNumberFromTop = rack.uNumberFromTop;
    renderAll(); markDirty();
    _updateRackUNumLabel();
}
function _updateRackUNumLabel(){
    const lbl = document.getElementById('btn-rack-unum-label');
    if(!lbl) return;
    const r = getRackById(store.state.currentRack);
    const _t = (typeof t==='function') ? t : (k=>k);
    lbl.textContent = r?.uNumberFromTop ? _t('rack.uNumFromBottom') : _t('rack.uNumFromTop');
}
function deleteCurrentRack(){
    // Una coppia e' un armadio solo: si toglie intera (davanti e dietro, con gli apparati di entrambi). Per toglierne uno
    // strato si scollega prima il retro.
    const pair=pairOf(store.state.racks, store.state.currentRack);
    const gone=new Set(pair ? [pair.front, pair.rear] : [store.state.currentRack]);
    if(store.state.racks.length<=gone.size){showAlert(t('msg.rack.cannotDeleteOnly'));return;}
    showConfirm(t(pair ? 'msg.rack.confirmDeletePair' : 'msg.rack.confirmDelete'),()=>{
        pushHistory();
        const ids=[...new Set(store.state.nodes.filter(n=>TYPES[n.type]?.isRack&&gone.has(n.rackId)).map(n=>n.id))];
        // Delego a _removeNodeById (una via sola): rimuove nodo + cavi + porte E
        // ripulisce topoCache, avvistamenti di scoperta e il partner HA sopravvissuto.
        // La vecchia rimozione inline del rack saltava le ultime tre (gruppo G, smoke 06/09).
        ids.forEach(id => _removeNodeById(id));
        store.state.racks=store.state.racks.filter(r=>!gone.has(r.id));
        store.state.currentRack=listed(store.state.racks)[0].id;
        _resetSelection(); renderRackTabs();renderAll();markDirty();
    });
}

// ============================================================
// MAP IMPORT
// ============================================================
function handleMapUpload(input){
    const file=input.files[0]; if(!file) return;
    if(file.name.toLowerCase().endsWith('.pdf')){
        showAlert(t('msg.rack.pdfNotSupported'));
        input.value=''; return;
    }
    const reader=new FileReader();
    reader.onload=ev=>{pushHistory();store.state.bgImage=ev.target.result;renderAll();_updateFloorMenuState();markDirty();input.value='';};
    reader.readAsDataURL(file);
}
function clearMap(){pushHistory();store.state.bgImage=null;store.state.bgImageScale=1;renderAll();_updateFloorMenuState();markDirty();}

function scaleBgImageTo(val){
    if(store.state.bgImageLocked) return;
    store.state.bgImageScale=Math.max(0.1,Math.min(5,+val||1));
    const bg=document.getElementById('floor-bg-img');
    if(bg) bg.style.transform=`scale(${store.state.bgImageScale})`;
    markDirty();
    // Aggiorna slider e label senza re-render completo
    const slider=document.getElementById('bg-scale-slider');
    const lbl=document.getElementById('bg-scale-lbl');
    if(slider) slider.value=store.state.bgImageScale.toFixed(2);
    if(lbl) lbl.textContent=Math.round(store.state.bgImageScale*100)+'%';
}
function scaleBgImage(delta){ scaleBgImageTo(store.state.bgImageScale+delta); }

/** Mostra/nasconde la griglia della planimetria (per-progetto) */
function toggleFloorGrid(show){
    store.state.gridHidden = !show;
    paintFloorGrid();   // una sola funzione disegna la griglia: accenderla e spegnerla non è un caso a parte
    markDirty();
}

/** Regola l'opacità della mappa di sfondo (per-progetto, default 0.4) */
function setBgImageOpacity(val){
    store.state.bgImageOpacity=Math.max(0.05,Math.min(1,+val||0.4));
    const bg=document.getElementById('floor-bg-img');
    if(bg) bg.style.opacity=store.state.bgImageOpacity;
    markDirty();
    const lbl=document.getElementById('bg-opacity-lbl');
    if(lbl) lbl.textContent=Math.round(store.state.bgImageOpacity*100)+'%';
}

/** Blocca / sblocca la scala dell'immagine di sfondo */
function toggleBgImageLock(){
    store.state.bgImageLocked=!store.state.bgImageLocked;
    _updateFloorMenuState();
    markDirty(); renderProps();
}

/** Blocca / sblocca posizione e dimensioni di una stanza */
function toggleRoomLock(nodeId){
    const n=nodeById(nodeId); if(!n) return;
    n.locked=!n.locked;
    markDirty(); renderAll();
}

/** Aggiorna live il colore sfondo di un contenitore (senza re-render) */
function _liveStructColor(nodeId, col){
    const n=nodeById(nodeId); if(!n) return;
    const alpha=n.opacity !== undefined ? n.opacity : 1;
    const el=floorStructEl(nodeId);
    if(el) el.style.backgroundColor = alpha<1 ? hexToRgba(col,alpha) : col;
}
/** Aggiorna live l'opacità sfondo di un contenitore (senza re-render) */
function _liveStructOpacity(nodeId, val){
    const lbl=document.getElementById('struct-opacity-lbl');
    if(lbl) lbl.textContent=Math.round(val*100)+'%';
    const n=nodeById(nodeId); if(!n) return;
    const col=n.color||TYPES[n.type]?.defaultColor||'#16212b';
    const el=floorStructEl(nodeId);
    if(el) el.style.backgroundColor = val<1 ? hexToRgba(col,val) : col;
}

function fitBgImageToCanvas(){
    /* Calcola la scala che fa coincidere l'immagine con la viewport floor visibile */
    const bg=document.getElementById('floor-bg-img');
    if(!bg||!bg.naturalWidth) return;
    const fp=document.getElementById('floorplan');
    if(store.state.bgImageLocked) return;
    const sx=fp.clientWidth  / (bg.naturalWidth  * store.state.floorView.zoom);
    const sy=fp.clientHeight / (bg.naturalHeight * store.state.floorView.zoom);
    scaleBgImageTo(Math.min(sx,sy));
    _updateFloorMenuState();
    renderProps(); // aggiorna slider
}

// ASSE B (ritiro ponte): il pannello FLOOR importa le funzioni immagine-di-sfondo /
// griglia per registrarle come azioni delegate (ex onclick/oninput/onchange inline).
// Restano anche in expose() finche' i chiamanti non migrati le usano.
export {
    toggleBgImageLock, scaleBgImage, scaleBgImageTo, fitBgImageToCanvas,
    clearMap, toggleFloorGrid, setBgImageOpacity,
    // Blocco 4 (pannello NODE): lock stanza · colore/opacita' live struttura · sposta rack.
    toggleRoomLock, _liveStructColor, _liveStructOpacity, moveNodeToRack,
};

expose({
    // search
    getSearchIcon, getPortSummary, buildSearchResults,
    renderSearchResults,
    ensureNodeRackVisible, selectAndFocusNode, focusNode,
    // zoom & pan
    updateTransforms, applyUiColors,
    handleFloorZoom, handleRackZoom,
    // palette
    initPaletteUi,
    // menu rack/floor
    closeFloorMenu,
    _updateFloorMenuState, _updateFloorToolbarVisibility,
    // rack management
    _updateRackFloorBtn, renderRackTabs,
    moveNodeToRack, _updateRackUNumLabel,
    // map import
    clearMap, scaleBgImageTo, scaleBgImage, setBgImageOpacity, toggleFloorGrid,
    toggleBgImageLock, toggleRoomLock, _liveStructColor, _liveStructOpacity,
    fitBgImageToCanvas,
});

// ── ASSE B (ritiro onclick inline): superficie TOOLBAR rack/zoom/palette ──────
// Queste 15 funzioni NON sono più su window/expose: i bottoni della toolbar le
// chiamano via `data-act` (event delegation). Gli argomenti stanno in data-*.
// Registrate qui (module-load) — sono in scope; initDelegation() è in bindEventsOnce.
registerClickActions({
    'search-clear':        () => clearSearch(),
    'search-pick':         (el) => selectSearchResult(parseInt(el.dataset.idx, 10)),   // riga dinamica dei risultati

    'palette-expand':      (el) => setPaletteGroupsExpanded(el.dataset.val === '1'),
    'palette-filter-clear': () => clearPaletteFilter(),
    'palette-group':       (el) => togglePaletteGroup(el.dataset.group),
    'sidebar-toggle':      () => toggleSidebarPanel(),
    'zoom-floor':          (el) => zoomFloor(parseFloat(el.dataset.delta)),
    'floor-fit':           () => { if(fitFloor()) markDirty(); },
    'zoom-rack':           (el) => zoomRack(parseFloat(el.dataset.delta)),
    'rack-fit':            () => fitRack(),
    'rack-face':           (el) => setRackFace(el.dataset.face),
    'rack-side':           (el) => setRackSide(el.dataset.side),
    'rack-add-pair':       () => { addRack(true); closeRackMenu(); },
    'rack-add-rear':       () => { addRearToCurrent(); closeRackMenu(); },
    'rack-unlink-rear':    () => { unlinkRear(); closeRackMenu(); },
    'rack-panel-toggle':   () => toggleRackPanel(),
    'rack-menu-toggle':    () => toggleRackMenu(),
    'rack-add':            () => { addRack(); closeRackMenu(); },
    'rack-rename':         () => { renameRack(); closeRackMenu(); },
    'rack-on-floor':       () => { toggleRackOnFloor(); closeRackMenu(); },
    'rack-unumber':        () => { toggleRackUNumbering(); closeRackMenu(); },
    'rack-delete':         () => { deleteCurrentRack(); closeRackMenu(); },
});

// ASSE B — prime superfici NON-click (harness esteso a change/input). Le due fn
// escono da expose(): l'elemento porta data-change/data-input, la fn legge el.value.
registerChangeActions({
    'rack-size':   (el) => updateRackSize(el.value),
    'rack-select': (el) => switchRack(el.value),   // switchRack resta export (import ESM), esce da expose
    'map-upload':  (el) => handleMapUpload(el),     // file-input immagine planimetria (riceve l'elemento)
});
registerInputActions({
    'palette-filter': (el) => filterPaletteItems(el.value),
    'global-search':  (el) => handleSearchInput(el.value),   // ricerca globale (typing live)
});
// ASSE B — la search box porta 3 eventi: input (sopra) + focus (ri-mostra i risultati)
// + keydown (navigazione frecce/Invio/Esc). focus e keydown ora coperti dall'harness.
registerFocusActions({
    'global-search': (el) => handleSearchInput(el.value),
});
registerKeydownActions({
    'global-search': (el, ev) => handleSearchKey(ev),
    // Invio conferma l'altezza e il campo cede il fuoco: <input type=number> e' un campo di testo per
    // isTextEditingTarget, e dopo Invio lo teneva — il Ctrl+Z successivo andava al campo (che non ha piu' niente da
    // annullare) e non al progetto. Solo Invio: le frecce della rotella emettono un `change` a ogni scatto, e togliere
    // il fuoco al primo ne impedirebbe i successivi. blur() fa scattare il `change` (rack-size) se il valore e' nuovo.
    'rack-size-key': (el, ev) => { if(ev && ev.key === 'Enter' && el && el.blur) el.blur(); },
});

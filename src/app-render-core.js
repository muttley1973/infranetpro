// ============================================================
// RENDER CORE — renderAll/renderNow coalescing, renderScope dispatcher,
// renderFloor mirato, getPortHTML, cable path bezier, shouldRenderLink.
//                                              [modulo ESM, ex lib/app-render-core.js]
// _renderPending/_floorPending restano module-local (solo questo modulo li usa).
// Tutto lo stato condiviso (selId, _topo*, _filterVlan, _propsTabHold, _rightTab,
// _rackCollapsed, _spareActive, ...) vive su window → win.*.
// ============================================================
import { nodeDimmedByFilter, rackFilterMark, nodeFilterColor } from './app-tags.js';
import { win, expose, t } from './_bridge.js';
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { escapeHTML, hexToRgba, normalizePortStatus, floorNodeEl, rackDeviceEl } from './app-util.js';
import { DOWN_STREAK_N, portShade, stpBlockedState } from '../lib/port-state.js';   // lib pura importata ESM (come lib/node-label.js): NON un globale su window
import { nodeById, getNodeByPortId, getPortNodeId, renderCables, _linksForPort, _nodeRadios, _renderModeIndicator, getWallPortLabel, isRackTopNumbered, getRackSize, _dispName, clampRackDevice, _rackDeviceBg, isPortOnNode, getNodeDisplayName } from './app.js';   // ritiro ponte: funzioni del nucleo (ex win.*)
import { propagateVlans, _linkIsTrunk, _effPortVlan } from './app-vlan-autopoll.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderTopoOverlay, _renderTopoLegend } from './app-topology-overlay.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderProps } from './app-properties.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { TYPES, typeShort, _frontPanelPortLabel, _fixedRackLabel, _frontPanelState, _frontPanelRows, _fiberSlotRows, _frontPanelIsUplink, _frontPanelSfpPorts, _frontPanelSfpGroups, _frontPanelSharedSlots } from './app-types.js';   // ritiro ponte fase 1: catalogo tipi (ex TYPES)
import { tmMarkClass } from '../lib/time-machine.js';
import { fieldsText } from './app-time-detail.js';   // «solo i cambiamenti» nel passato: la classe che evidenzia o attenua
import { nodeLabelParts } from '../lib/node-label.js';   // lib pura importata ESM (come lib/ipv6.js): NON un globale su window
import { radioPid } from '../lib/radio.js';   // pid porta radio (ESM, no win.*): filtro VLAN wireless in _nodeDim
import { normalizePduOutletCount, outletStatusText, pduOutletStatusState, pduOutletConnection, pduOutletGrid, pduOutletCellSize, pduManagementPortCount, pduSerialPortCount, pduAuxiliaryPortCount, rendersOutletGrid } from '../lib/pdu-layout.js';
import { outletType, powerOutletSvg } from '../lib/power-outlet.js';   // la forma della presa, quando il tipo è noto
import { groupOfOutlet, outletGroupIndex } from '../lib/power-groups.js';   // la fascia di gruppo sulla presa: dichiarata, non misurata
import { switchRack, toggleRackPanel, applyUiColors, _updateRackFloorBtn, paintFloorGrid } from './app-search-zoom-rack.js';   // ritiro ponte: funzioni rack/zoom/search (ex win.*)
import { portTip, portNumLabel, _portLagGid, _isLagFocusedPort, _updateLagBanner } from './app-ports.js';   // ritiro ponte: funzioni foglia UI/vlan/popup (ex win.*)
import { _l3GatewayNodeIds } from './app-l3.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { _getRackFloorLinks, _linkMatchesVlanFilter } from './app-popup.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { _panelSkinRackHtml, _resolveNodeSkin } from './app-panel-skin.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { _paintRoutingTargets } from './app-cabling-editor.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { _hasSnmpIntegration, _renderV3PendingChip, _v3NeedsCreds, _snmpIsStale } from './app-snmp.js';   // ritiro ponte: coda funzioni A (batch 2/2) (ex win.*)
import { _applySpareHighlight } from './app-spare.js';   // ritiro ponte: coda funzioni A (batch 2/2) (ex win.*)
import { nodePresenceClass } from '../lib/presence.js';
import { frontPortFit } from '../lib/front-port-fit.js';   // lib pura: quanto puo' essere grande la porta in questo apparato (il CSS fa il calcolo, questa gli dice i numeri)
import { fiberCellSvg } from '../lib/fiber-slot.js';   // lib pura (come lib/port-state.js): la geometria dello slot del cassetto ottico
import { rearPortKeys } from '../lib/rear-items.js';
import { rackFace, rearInletsHtml, rearItemsHtml, pduInputHtml, rearChassisBand } from './app-rear-view.js';
import { chassisHtml } from './app-chassis-view.js';   // gli slot di un telaio modulare (schede con porte vere)
import { normalizeChassis } from '../lib/chassis.js';
import { shelfFaceHtml, buildShelfCounts, isShelfHidden, markShelfOverflow } from './app-shelf.js';
import { frontOf } from '../lib/rack-pair.js';   // la coppia davanti + dietro ha UN segnaposto sulla planimetria   // il retro del rack: gli ingressi di alimentazione dove stanno davvero

// «Solo i cambiamenti» nel passato (Time Machine): i segni calcolati all'ingresso nel viaggio, o null (opzione spenta, o si guarda il presente).
function _ttMarks() { const tt = store._timeTravel; return tt && tt.only ? tt.marks : null; }
// Il suggerimento sul nodo, guardando il passato: cosa e' cambiato dopo (campo: prima → dopo). Vale anche con «Solo cambiamenti» spento.
function _ttHint(id) {
    const tt = store._timeTravel, e = tt && tt.marks && tt.marks.detail && tt.marks.detail.nodes[id];
    if (!e || (e.kind === 'learned' && !tt.marks.showLearned)) return '';
    return e.kind === 'removed' ? t('tm.legendRemoved') : fieldsText(e.fields, 6);
}

// Altezza in px di una unità rack (1U). UNICO punto di verità: la CSS var
// `--ru-h` (style.css :root), letta qui dal render JS che dimensiona chassis,
// griglia e righello. Scelta in scala reale (19" : 1.75" ≈ 10.86:1) così le skin
// del pannello entrano con proporzioni corrette. Fallback 24 se la var non c'è
// (es. ambiente di test senza CSS).
// ⚠️ MEMOIZZATA (fase ③ cura render): il profiler contava ~5 ms/render in
// QUESTA lettura — una sola chiamata, ma piazzata dopo applyUiColors() che
// scrive variabili su :root, quindi il getComputedStyle forzava il ricalcolo
// stili dell'intero documento a ogni render (classico write-then-read).
// `--ru-h` la scrive SOLO il foglio di stile, dentro una media query: può
// cambiare unicamente al resize della finestra — ed è lì che il memo si svuota.
let _ruHCache = 0;
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function'){
    window.addEventListener('resize', () => { _ruHCache = 0; });
}
export function rackUPx(){
    if (_ruHCache > 0) return _ruHCache;
    try {
        const v = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--ru-h'), 10);
        _ruHCache = v > 0 ? v : 24;
    } catch(_){ _ruHCache = 24; }
    return _ruHCache;
}

// La misura di porta -> classe del LED, CONCATENATA allo stato invece che
// interpolata a parte: il LED porta un token solo di «come si disegna questa
// porta», non due adiacenti (e il cricchetto anti-XSS conta le interpolazioni).
// Nessun interruttore: si vedono sempre. Sono due soli stati, rari, e su una
// scala monocroma — chiedere all'utente di accendere una lente per sapere che
// una porta e' spenta significherebbe non dirglielo mai.
function _portStateCls(pi){
    const shade = portShade(pi, DOWN_STREAK_N);
    // Lo spanning-tree la tiene in blocco: c'e' link, il traffico non passa — per scelta, non per
    // guasto. Non e' un colore (verde/rosso/ambra dicono gia' altro, e un'ambra qui direbbe «vai a
    // guardare» su una ridondanza che sta funzionando): e' una linea DIAGONALE sul LED, in CSS, e la parola
    // sta nel suggerimento (`portTip`) e nel chip del pannello porta. Si somma alla tinta, non la
    // sostituisce: la porta resta verde perche' il link c'e'. Sul rack il Port-channel logico non ha un
    // LED, i membri si': li' lo stato arriva dal poll (drivers/snmp.js), qui basta leggere il campo.
    const stp = stpBlockedState(pi) ? ' stp-blocked' : '';
    return (shade ? ` ${shade === 'shut' ? 'admin-down' : 'no-link'}` : '') + stp;
}

// Un elemento di RETE del retro può essere una porta VERA dell'apparato (`rearItems[i].port`): stato, numero, suggerimento e «dove va» sono quelli
// della porta, non un dato nuovo. null = l'apparato non ha quella porta (o è nascosta): l'elemento resta un disegno.
export function rearPortInfo(n, key){
    const pc = n.ports !== undefined ? n.ports : ((TYPES[n.type] || {}).ports || 0);
    const fp = _frontPanelState(n, pc);
    if(!rearPortKeys(pc, fp && fp.mgmtPort ? fp.mgmtCount : 0).includes(key)) return null;
    const pid = `${n.id}-${key}`, pi = store.state.ports[pid] || {};
    if(pi.hidden) return null;
    const mgmt = key.startsWith('mgmt');
    let portText;
    if(mgmt){ const base = fp.mgmtLabel || 'MGMT'; portText = fp.mgmtCount === 1 ? base : base + key.slice(4); }
    else portText = String(_frontPanelPortLabel(n, Number(key), pc));
    const portCls = normalizePortStatus(pi.statusOvr ?? pi.status) + _portStateCls(pi) + (_portLagGid(pid) ? ' lag-member' : '') + (mgmt ? ' linked-mgmt' : '');
    const peers = _linksForPort(pid).map(l => l.src === pid ? l.dst : l.src).map(other => {
        const o = getNodeByPortId(other);
        return o ? getNodeDisplayName(o) + ' ' + t('pnl.dev.portN', { n: portNumLabel(other) }) : '';
    }).filter(Boolean);
    const tip = String(portTip(pid) || '') + (peers.length ? ' → ' + peers.join(', ') : '');
    return { pid, cls: portCls, label: portText, mgmt, tip, peer: peers.join(', '), name: String(pi.ifName || '') };   // `name` = il nome dell'interfaccia (NetBox o SNMP)
}

function _pduPowerOutlets(n){
    const spec = n && n.spec && typeof n.spec === 'object' ? n.spec : {};
    const source = Array.isArray(n.powerOutlets) ? n.powerOutlets
        : (Array.isArray(spec.powerOutlets) ? spec.powerOutlets
            : (Array.isArray(n.pduOutlets) ? n.pduOutlets : (Array.isArray(spec.pduOutlets) ? spec.pduOutlets : [])));
    const configuredCount = n.pduOutletCount ?? spec.pduOutletCount;
    const count = normalizePduOutletCount(configuredCount ?? (source.length || 8));
    const items = Array.from({length:count}, (_, index) => source[index] || {});
    return { count, items };
}

function _pduPowerGridHtml(n, sizeU=1){
    const { count, items } = _pduPowerOutlets(n);
    const grid = pduOutletGrid(count);
    const cell = pduOutletCellSize(count, sizeU);
    const cells = items.map((outlet, index) => {
        const label = String(outlet.label || outlet.name || outlet.display || `P${index + 1}`);
        const number = String(index + 1);
        const rawStatus = outlet.rawStatus || outletStatusText(outlet);
        const status = pduOutletStatusState(outlet);
        const connection = pduOutletConnection(outlet);
        const targetText = [connection.deviceName, connection.portName].filter(Boolean).join(' · ')
            || outlet.powerPort || outlet.power_port || '';
        // Il GRUPPO della presa: fascia di colore e parola nel tooltip. Dice chi
        // resta acceso al buio, che sul rack e' la domanda vera — e resta separato
        // dallo stato, che colora il fondo ed e' una misura.
        const group = groupOfOutlet(n, outlet);
        const groupCls = outletGroupIndex(n, outlet) ? ('pg-' + outletGroupIndex(n, outlet)) : '';
        const type = outletType(outlet);
        const shape = powerOutletSvg(type);   // disegni fissi di lib/power-outlet.js: nessun dato dell'utente ci entra
        const title = [`PDU ${label}`, shape ? t('pdu.outlet.' + type) : type, rawStatus || status, group ? group.name : '', targetText].filter(Boolean).join(' · ');
        const key = outlet.id || outlet.name || index + 1;
        const selection = `${n.id}::${key}`;
        const selected = store.selType === 'pdu-outlet' && store.selId === selection ? ' selected' : '';
        return `<div class="pdu-power-outlet ${status}${selected}${escapeHTML(groupCls ? " " + groupCls : "")}${shape ? ' shaped' : ''}" data-pdu-outlet="${escapeHTML(`${n.id}:${key}`)}" data-pdu-selection="${escapeHTML(selection)}" data-pdu-node="${escapeHTML(n.id)}" data-pdu-key="${escapeHTML(String(key))}" data-pdu-label="${escapeHTML(label)}" data-pdu-number="${escapeHTML(number)}" title="${escapeHTML(title)}" aria-label="${escapeHTML(title)}">${powerOutletSvg(type)}</div>`;
    }).join('');
    return `<div class="rack-ports pdu-power-ports" aria-label="PDU power outlets"><div class="pdu-power-grid" style="--pdu-cols:${grid.columns};--pdu-rows:${grid.rows};--pdu-cell-w:${cell.width}px;--pdu-cell-h:${cell.height}px;--pdu-font:${cell.fontSize}px">${cells}</div></div>`;
}

// Una porta di un TELAIO MODULARE (lib/chassis.js): la stessa unità dei switch di sempre (LED col suo stato, numero sotto, stesso pid e quindi stessi cavi),
// ma il numero stampato è quello DENTRO la scheda (come sulla scheda vera) e il suggerimento dice slot, porta e numero progressivo.
// La stessa porta sul RETRO del telaio: stessa grafica del frontale (LED, numero, gabbia argento per SFP/QSFP) ma solo da vedere, senza stato né cavo
// (le porte e i cavi stanno sul frontale: qui non si ripetono).
function _chassisRearPortUnit(n, i, slotNo, portNo, media){
    const pi = store.state.ports[`${n.id}-${i}`] || {};
    if(pi.hidden) return '';
    const tip = t('chs.portTip', { slot: slotNo, port: portNo, n: i });
    const cage = media === 'sfp' || media === 'qsfp' ? ' uplink' : '';
    return `<div class="rack-port-unit${cage}"><div class="port-led" title="${escapeHTML(tip)}"></div><span class="port-num">${escapeHTML(String(portNo))}</span></div>`;
}

function _chassisPortUnit(n, i, slotNo, portNo, media){
    const pid = `${n.id}-${i}`;
    const pi = store.state.ports[pid] || {};
    if(pi.hidden) return '';   // interfaccia nascosta (virtuale)
    const st = normalizePortStatus(pi.statusOvr ?? pi.status) + _portStateCls(pi);
    const lagSelCls = store.lagSelMode && store.lagSelPorts.has(pid) ? ' lag-sel' : '';
    const lagGid = _portLagGid(pid);
    const lagMemCls = lagGid ? ' lag-member' : '';
    const lagFocCls = _isLagFocusedPort(pid) ? ' lag-focus' : '';
    const lagDataAttr = lagGid ? ` data-lag="${escapeHTML(lagGid)}"` : '';
    const base = String(portTip(pid) || '');
    const cut = base.indexOf(' · ');   // «Porta 36 · VLAN 10» → il resto (VLAN, stato…) si tiene, il numero lo dice la riga nuova
    const tip = t('chs.portTip', { slot: slotNo, port: portNo, n: i }) + (cut >= 0 ? base.slice(cut) : '');
    const cage = media === 'sfp' || media === 'qsfp' ? ' uplink' : '';   // gabbia argento delle porte SFP/uplink di sempre
    return `<div class="rack-port-unit${cage}"><div class="port-led ${escapeHTML(st)}${lagSelCls}${lagMemCls}${lagFocCls}" data-pid="${pid}"${lagDataAttr} title="${escapeHTML(tip)}"></div><span class="port-num" title="${escapeHTML(String(portNo))}">${escapeHTML(String(portNo))}</span></div>`;
}

function _pduManagementHtml(n){
    const count = pduManagementPortCount(n);
    if(count <= 0) return '';
    const base = (n.frontPanel && typeof n.frontPanel.mgmtLabel === 'string' && n.frontPanel.mgmtLabel.trim())
        ? n.frontPanel.mgmtLabel.trim() : 'MGMT';
    let cells = '';
    for(let i=1;i<=count;i++){
        const pid=`${n.id}-${i}`;
        const pi=store.state.ports[pid]||{};
        const st=normalizePortStatus(pi.statusOvr??pi.status)+_portStateCls(pi);
        const label=count===1 ? base : `${base}${i}`;
        const tip=portTip(pid) || label;
        cells += `<div class="rack-port-unit mgmt-slot"><div class="port-led mgmt-slot ${st}" data-pid="${pid}" title="${escapeHTML(tip)}"></div><span class="port-num mgmt-num" title="${escapeHTML(label)}">${i}</span></div>`;
    }
    return `<div class="rack-ports rack-ports-sfp-layout pdu-management-ports mgmt-only compact-1u"><div class="rack-mgmt-side"><div class="rack-mgmt-grid">${cells}</div><span class="rack-mgmt-title" title="${escapeHTML(base)}">${escapeHTML(base)}</span></div></div>`;
}

function _pduAuxiliaryHtml(n){
    const groups = [
        { key:'serial', label:'CON', title:'Console / serial', count:pduSerialPortCount(n) },
        { key:'sensor', label:'SNS', title:'Sensor', count:pduAuxiliaryPortCount(n, 'pduSensorPorts', 2) },
        { key:'usb', label:'USB', title:'USB', count:pduAuxiliaryPortCount(n, 'pduUsbPorts', 3) },
        { key:'expansion', label:'AUX', title:'Expansion / feature', count:pduAuxiliaryPortCount(n, 'pduExpansionPorts', 2) },
    ].filter(group => group.count > 0);
    if(!groups.length) return '';
    const cells = groups.flatMap(group => Array.from({length:group.count}, (_, index) =>
        `<div class="pdu-aux-port ${group.key}" data-pdu-aux="${group.key}:${index + 1}" data-pdu-label="${group.title} ${index + 1}" title="${group.title} ${index + 1}" aria-label="${group.title} ${index + 1}">${group.label}</div>`
    )).join('');
    // Loose auxiliary ports (no bordered box, no fixed column grid): they flow as
    // small cells sized to their own content, so they take only the width they need
    // and don't steal space from — or resize — the power-outlet grid next to them.
    return `<div class="rack-ports pdu-auxiliary-ports compact-1u" aria-label="PDU auxiliary ports">${cells}</div>`;
}

// ============================================================
// RENDER
// ============================================================
// Coalescing: i ~70 call-site continuano a chiamare renderAll(), ma N chiamate
// ravvicinate (stesso frame) collassano in UN solo rebuild del DOM. Sicuro perché
// renderAll non viene mai letto in modo sincrono subito dopo (focusNode usa solo
// il container, e i renderCables ridondanti vengono comunque ricorretti dal flush).
// renderNow() forza il render immediato per i rari casi che lo richiedono.
let _renderPending = false;
export function renderAll(){
    if(_renderPending) return;
    _renderPending = true;
    // Guard sul flag: se nel frattempo e' passato un renderNow() (che azzera
    // _renderPending e renderizza subito), questo callback in coda e' stantio
    // e NON deve ri-renderizzare — un re-render postumo rieseguirebbe anche
    // renderProps→_activatePropsTab, annullando es. uno switch a tab Rack.
    requestAnimationFrame(()=>{ if(!_renderPending) return; _renderPending = false; _renderAllNow(); });
}
export function renderNow(){ _renderPending = false; _renderAllNow(); }

// ─────────────────────────────────────────────────────────────────
// renderScope(scope) — dispatcher di render incrementale (Fase 4 UX)
// ─────────────────────────────────────────────────────────────────
// L'idea: ridurre l'uso di renderAll() (rebuild totale) sostituendolo
// con render mirati quando una mutazione impatta una sola vista.
// Beneficio: niente DOM rebuild non necessari → eventi nativi (es. dblclick)
// non vengono persi, scroll/focus stabili, performance.
//
// Scope supportati:
//   'props'    → renderProps(pannello Proprieta')
//   'cables'   → renderCables (cavi SVG)
//   'topology' → renderTopoOverlay(overlay topologia, con coalescing)
//   'floor'    → renderFloor (planimetria: structures + items + icone rack)
//   'selection'→ renderSelection (SOLO cambio selezione nodo/deselezione:
//                classi + props + cavi, senza rebuild — fase ① cura render)
//   'rack'     → fallback renderAll() — estrazione rack chassis NON fatta
//                (P4 valutato 8-12h con rischio alto, decisione: skip).
//                Convertibile in futuro se ROI cambia.
//   'all'      → renderAll() esplicito (per compat)
//
// REGOLA D'ORO: se in dubbio sull'impatto della mutazione, usa renderAll()
// o 'all'. Sostituire renderAll() con uno scope mirato e' un'ottimizzazione
// chirurgica: vale la pena solo dove sei sicuro al 100% dell'impatto.
export function renderScope(scope){
    switch(scope){
        case 'props':
            if(typeof renderProps === 'function') renderProps();
            return;
        case 'cables':
            if(typeof renderCables === 'function') renderCables();
            return;
        case 'topology':
            if(typeof renderTopoOverlay === 'function') renderTopoOverlay();
            return;
        case 'floor':
            if(typeof renderFloor === 'function') renderFloor();
            return;
        case 'selection':
            renderSelection();
            return;
        case 'rack':
        case 'all':
        default:
            renderAll();
            return;
    }
}

// ─────────────────────────────────────────────────────────────────
// _keyedSync — riuso keyed del DOM (fase ② cura render)
// ─────────────────────────────────────────────────────────────────
// Il banco (PRE su dc9bde2) dice che il rebuild costa 118 ms a 500 nodi e che
// metà è JS (creare elementi, riparsare innerHTML), metà è layout/paint di
// nodi IDENTICI a prima. Qui i tre popoli grossi — stanze, tile floor, device
// rack — vengono RICONCILIATI per chiave (`data-id`) invece che distrutti:
//   • la FIRMA di un elemento è l'OUTPUT del builder (className+cssText+
//     title+html), mai un elenco dei suoi input: un elenco sarebbe la 17ª
//     definizione duplicata e si bucherebbe in silenzio quando il builder
//     impara un campo nuovo. Cambia l'output → si patcha; identico → si salta.
//   • un elemento esistente non viene MAI sostituito: o riusato o patchato in
//     place. (È anche la cura della race e2e sui boundingBox nulli: il nodo
//     sotto il puntatore non sparisce più a ogni render.)
//   • le classi applicate DOPO il render da altri passi (routing targets,
//     spare highlight, renderSelection) sopravvivono sui nodi non patchati —
//     ed è il comportamento giusto: quei passi ri-girano quando serve a loro.
//   • ordine: nel caso comune (stesso ordine di comparsa) ZERO mosse; se
//     cambia, si riappende in ordine (appendChild su un nodo già nel
//     contenitore lo SPOSTA — lo stub dei test lo imita, vedi smoke-dom-stub).
//   • chiavi duplicate nello stato: l'ultima vince (oggi renderebbe due tile
//     gemelle; uno stato così è già corrotto altrove).
// Le ICONE rack restano fuori dal riuso: attaccano listener condizionali
// (hover solo se topologia attiva e rack non corrente) e sono ≤ una decina —
// si ricostruiscono come sempre, via _buildRackIconEl condiviso.
const _sigDi = new WeakMap();   // Element → firma dell'ultima materializzazione
function _applicaDesc(el, d, sig){
    el.className = d.className;
    el.style.cssText = d.cssText;
    el.title = d.title || '';
    el.innerHTML = d.html;
    _sigDi.set(el, sig);
}
function _keyedSync(container, voci){
    const vecchi = new Map();
    for(const c of Array.prototype.slice.call(container.children)){
        if(c.dataset && c.dataset.id !== undefined) vecchi.set(String(c.dataset.id), c);
    }
    const nuovi = [];
    for(const d of voci){
        const sig = d.className + '\u0000' + d.cssText + '\u0000' + (d.title||'') + '\u0000' + d.html;
        let el = vecchi.get(d.key);
        if(el){
            vecchi.delete(d.key);
            if(_sigDi.get(el) !== sig) _applicaDesc(el, d, sig);
        } else {
            el = document.createElement('div');
            el.dataset.id = d.key;
            _applicaDesc(el, d, sig);
        }
        nuovi.push(el);
    }
    for(const el of vecchi.values()) container.removeChild(el);
    // Ordine: se i sopravvissuti stanno già nell'ordine nuovo (caso comune),
    // niente mosse; altrimenti si riappende tutto in ordine.
    const attuali = Array.prototype.slice.call(container.children)
        .filter(c => c.dataset && c.dataset.id !== undefined);
    const allineati = attuali.length === nuovi.length && attuali.every((c, i) => c === nuovi[i]);
    if(!allineati) for(const el of nuovi) container.appendChild(el);
}

// ─────────────────────────────────────────────────────────────────
// _buildRackIconEl — UNICA sorgente dell'icona rack in planimetria.
// ─────────────────────────────────────────────────────────────────
// Prima viveva DUE volte (in _renderAllNow e in _renderFloorNow, identica riga
// per riga): la classe twin-renderer che questo file ha già pagato una volta
// coi nodi floor. Estratta nella fase ② mentre i due chiamanti cambiavano.
function _buildRackIconEl(rack, fI){
    const el = document.createElement('div');
    el.dataset.rackid = rack.id;
    const isActive = rack.id === store.state.currentRack;
    el.className = `floor-rack${isActive?' rack-active':''}`;
    el.style.cssText = `left:${rack.x}px;top:${rack.y}px`;
    const devs = store.state.nodes.filter(n => TYPES[n.type]?.isRack && n.rackId===rack.id);
    const devCount = devs.length;
    const _mark = rackFilterMark(devs);
    el.className += _mark.cls;
    const devNames = devs.slice(0,3).map(n => escapeHTML(n.name||n.hostname||n.type)).join(' · ') + (devs.length>3?' …':'');
    // Badge connessioni verso floor node (visibile solo con overlay topologia attivo)
    const floorLinkCount = store._topoVisible ? _getRackFloorLinks(rack.id).length : 0;
    const floorBadge = floorLinkCount>0
        ? `<span class="floor-rack-floor-badge" title="" data-tip="${t('pnl.gen.floorLinksTip',{n:floorLinkCount})}">${floorLinkCount}</span>` : '';
    // La riga dei nomi e' tagliata (tre nomi, una riga): l'elenco intero sta nel suggerimento del riquadro. `title=""` sul bollo qui sopra lo tiene
    // fuori dal suo (altrimenti i due suggerimenti si sovrapporrebbero).
    if (devCount > 1) el.title = devs.map(n => n.name||n.hostname||n.type).join(' · ');
    el.innerHTML = `<div class="floor-rack-icon"><i class="fas fa-server"></i>${devCount>0?`<span class="floor-rack-badge">${devCount}</span>`:''}</div>`
        + `<div class="floor-rack-name">${escapeHTML(rack.name)}${floorBadge}</div>`
        + (devNames ? `<div class="floor-rack-devs">${devNames}</div>` : '')
        + _mark.html;
    // Hover per rack non corrente: mostra anteprima connessioni (Proposta C)
    if(!isActive && store._topoVisible){
        el.addEventListener('mouseenter', ()=>{ store._hoverRackId=rack.id; renderTopoOverlay(); });
        el.addEventListener('mouseleave', ()=>{ store._hoverRackId=null; renderTopoOverlay(); });
    }
    // Doppio click: apre la vista del rack corrispondente (espande il pannello se nascosto)
    el.addEventListener('dblclick', e => {
        e.stopPropagation();
        if (e.target.closest('.floor-shelf-count')) return;   // due clic sul «+N» non aprono il rack
        if(store._rackCollapsed) toggleRackPanel();
        switchRack(rack.id);
    });
    fI.appendChild(el);
}
// Le icone si tolgono PRIMA di _keyedSync (così il passo d'ordine vede solo
// nodi keyed) e si riappendono DOPO: l'ordine finale resta [nodi…, icone…],
// identico a prima.
function _rimuoviRackIcons(fI){
    for(const c of Array.prototype.slice.call(fI.children)){
        if(c.dataset && c.dataset.rackid !== undefined) fI.removeChild(c);
    }
}

// ─────────────────────────────────────────────────────────────────
// _buildFloorNodeEl — UNICA sorgente di verità del nodo-floor (strutturale o
// device). Condivisa da _renderAllNow e _renderFloorNow: prima erano DUE copie
// che DERIVAVANO (bug twin-renderer: topo-endpoint su un renderer, node-absent +
// badge v3 sull'altro). `absentCls` è pre-calcolato dal chiamante (come la riga di
// _renderAllNow, PRIMA della pulizia snmpStatus, per non alterarne l'ordine).
// Ritorna un DESCRITTORE { key, structural, className, cssText, title, html }
// oppure null se il nodo è nascosto in topologia. (Fase ② cura render: il
// descrittore è ciò che _keyedSync confronta e materializza — la FIRMA del
// riuso è l'output di questa funzione, mai un elenco dei suoi input.)
// ─────────────────────────────────────────────────────────────────
/** @typedef {{key:string, structural:boolean, className:string, cssText:string, title:string, html:string}} FloorNodeDesc */
/** Col filtro VLAN acceso: questo apparato della planimetria NON sta su quella VLAN (né una porta, né un cavo, né una radio). */
function _dimmedByVlan(n, def){
    if(store._nodeFilter) return nodeDimmedByFilter(n);   // filtro per tag o per tipo (stessa resa)
    if(!store._filterVlan) return false;
    const pc2 = n.ports!==undefined?n.ports:def.ports;
    for(let i=1;i<=pc2;i++){
        const pid = `${n.id}-${i}`;
        const eff = _effPortVlan(pid);
        if(eff === store._filterVlan) return false;
        if(_linksForPort(pid).some(lk=>_linkMatchesVlanFilter(lk))) return false;
    }
    // Porte RADIO (wireless): il device è "sulla" VLAN dell'SSID a cui è associato,
    // non solo su quella del suo IP → un client wireless è filtrabile per la sua VLAN
    // reale (BSS). Le porte numeriche sopra sono solo cablate. `radioPid` ESM.
    for(let ri=0; ri<((n.radios && n.radios.length) || 0); ri++){
        const rpid = (typeof radioPid==='function') ? radioPid(n.id, ri) : `${n.id}-radio${ri?ri+1:''}`;
        if(_effPortVlan(rpid) === store._filterVlan) return false;
        if(_linksForPort(rpid).some(lk=>_linkMatchesVlanFilter(lk))) return false;
    }
    return true;
}
function _buildFloorNodeEl(n, def, absentCls){
    if(def.isStructural){
        // `floor-struct` PRIMA della classe di tipo: è la classe con cui il resto
        // dell'app riconosce «questo è un contenitore disegnato». La classe di tipo
        // resta per l'aspetto che DIFFERISCE (impilamento, etichetta) e per i banchi
        // che puntano una stanza precisa. Chi cerca un contenitore cerchi
        // FLOOR_NODE_SEL, mai un elenco di tipi scritto a mano → app-util.js.
        const _sCol = n.color || def.defaultColor;
        const _sAlpha = n.opacity !== undefined ? n.opacity : 1;
        const _sBg = _sAlpha < 1 ? hexToRgba(_sCol, _sAlpha) : _sCol;
        const _w = n.w || 200, _h = n.h || 200;
        const _autoFs = Math.max(10, Math.min(Math.min(_w, _h) * 0.1, 36));
        const _fontSize = n.fontSize !== undefined ? n.fontSize : _autoFs;
        const _lockIcon = `<i class="fas ${n.locked?'fa-lock':'fa-lock-open'} room-lock-icon"></i>`;
        const _resizeHandle = n.locked ? '' : `<div class="resize-handle"></div>`;
        return { key: String(n.id), structural: true,
            className: `floor-struct floor-${n.type}${store.selId===n.id?' selected':''}${n.locked?' locked':''}`,
            cssText: `left:${n.x}px;top:${n.y}px;width:${_w}px;height:${_h}px;background-color:${_sBg}`,
            title: '',
            html: `<span style="font-size:${_fontSize}px">${escapeHTML(n.name)}</span>${_lockIcon}${_resizeHandle}` };
    }
    const _selectedPortOnNode = store.selType==='port' && store.selId && getPortNodeId(store.selId)===n.id;
    const _nodeDim = _dimmedByVlan(n, def);
    if(_nodeDim && store._topoVisible) return null;   // nascosto in topologia → salta
    // Chi e' "endpoint" lo decide lib/topo-lines.js, la stessa funzione che filtra
    // le LINEE: qui c'era una seconda regola («endpoint = senza pass-through») che
    // non coincideva, e il telefono VoIP — pass-through perche' ha il PC in cascata
    // — restava a schermo mentre i suoi cavi sparivano. Fallback prudente: senza la
    // lib nessun tile viene nascosto, meglio di nasconderne di sbagliati.
    const _isEp = win.isTopoEndpointType;
    const _epCls = (typeof _isEp === 'function' && _isEp(def)) ? ' topo-endpoint' : '';
    let _cls = `floor-node ${store.selId===n.id?'selected':''}${_selectedPortOnNode?' port-selected':''}${_nodeDim?' vlan-dim':''}${(store._nodeFilter && !_nodeDim)?' tag-hit':''}${_epCls}${absentCls}${tmMarkClass(_ttMarks(), 'nodes', n.id)}${isShelfHidden(n) ? ' shelf-hidden' : ''}`;
    // ⭐ IL COLORE DELLA PRESENZA PRENDE UNA PAROLA. Alone rosso, grigio
    // desaturato e anello grigio erano l'unico posto dell'app in cui uno stato si
    // diceva SOLO col colore — e il commento qui sotto, scritto per l'anello SNMP,
    // dichiarava già la regola giusta senza applicarla a questi tre.
    // ⚠️ Le due sorgenti di titolo si escludono: l'anello SNMP si disegna solo
    // `!absentCls`, quindi non si sovrascrivono mai a vicenda.
    let _titolo = '';
    if (absentCls && typeof certaintyForPresence === 'function') {
        const _pc = certaintyForPresence(absentCls);
        if (_pc.grade) _titolo = t(_pc.labelKey) + ' — ' + t(_pc.reasonKey);
    }
    const pc = n.ports!==undefined?n.ports:def.ports;
    let icon = `<i class="fas ${def.icon} icon"></i>`;
    if(pc===1){
        // `_portStateCls` come nel rack: su un nodo a UNA porta l'icona fa da spia, e
        // finora diceva meno di quanto l'app sapesse — la porta risultava senza link da
        // tre verifiche e in planimetria non si vedeva niente.
        const pid = `${n.id}-1`, pi = store.state.ports[pid]||{}, st = normalizePortStatus(pi.statusOvr??pi.status)+_portStateCls(pi);
        const selectedPortCls = (store.selType==='port' && store.selId===pid) ? ' selected' : '';
        icon = `<i class="fas ${def.icon} icon port ${st}${selectedPortCls}" data-pid="${pid}" title="${escapeHTML(portTip(pid))}"></i>`;
    }
    let pts = '';
    if(pc>1){ pts='<div class="floor-ports">'; for(let i=1;i<=pc;i++) pts += getPortHTML(`${n.id}-${i}`); pts += '</div>'; }
    const _snmpOn = _hasSnmpIntegration(n);
    // Il segnale di stato sta SEMPRE sul contenitore, mai su un pezzo interno. Qui
    // l'errore SNMP disegnava un contorno rosso inline sull'etichetta: stesso colore
    // dell'«assente», ma su un elemento diverso — a schermo due apparati in rosso
    // sembravano avere due bordi diversi senza motivo (uno intorno al nome, uno
    // intorno alla tile). Ora è una classe sulla tile, come sul rack.
    // ⚠️ Resta distinto dall'assenza per COLORE (arancione contro rosso), a parità
    // di forma: un driver che fallisce non è un apparato sparito, e il rack fa già la
    // stessa scelta col bordo sinistro. Confonderli sarebbe un verdetto che mente.
    // ⚠️ E il segnale si SPIEGA da sé: un anello colorato senza testo obbliga a
    // chiedere cosa vuol dire (è successo). Il `title` dice la notizia e le cause
    // tipiche, così la tile non ha bisogno di una legenda a parte.
    // ⚠️ E NON si disegna quando la presenza ha già un verdetto (`absentCls`): su un
    // apparato che la sonda non riesce a raggiungere — subnet fuori portata, grigio
    // «non verificabile» — l'SNMP fallisce PER QUELLO, e un anello d'allarme
    // spaccerebbe per guasto ciò che è solo fuori vista. Su uno provato assente
    // sarebbe un secondo anello che ripete la stessa notizia. L'errore SNMP è una
    // notizia solo quando l'apparato c'è ma non risponde: community sbagliata, ACL,
    // agent fermo. Stessa regola dei verdetti: niente allarme senza misura che lo regga.
    if(_snmpOn && n.snmpStatus==='err' && !absentCls){
        _cls += ' snmp-fault';
        _titolo = t('floor.snmpFaultTip');
    }
    const _v3BadgeF = (typeof _v3NeedsCreds === 'function' && _v3NeedsCreds(n))
        ? `<span class="floor-v3-badge" title="${t('pnl.gen.v3MissingCreds')}"><i class="fas fa-key"></i></span>` : '';
    return { key: String(n.id), structural: false, className: _cls,
        cssText: `left:${n.x}px;top:${n.y}px`, title: _titolo || _ttHint(n.id),
        html: `${icon}${_v3BadgeF}<div class="label">${_floorLabelHtml(n)}</div>${pts}${_radioPortHtml(n)}` };
}
// _floorLabelHtml — etichetta del nodo in planimetria: PRIMA la parte leggibile,
// POI l'indirizzo (piu' tenue). Vedi lib/node-label.js per il perche': quando lo
// Scopri non trova un hostname, `node.name` FINISCE PER ESSERE L'IP, e una mappa
// di soli numeri non e' documentazione. La riga leggibile derivata (tipo+vendor,
// entrambi MISURATI) e' solo display: `node.name` non viene mai riscritto.
function _floorLabelHtml(n){
    // La presa a muro ha un'etichetta sua (codice della presa) e non ha indirizzi.
    if(n.type === 'wallport') return `<span class="nl-name">${escapeHTML(getWallPortLabel(n))}</span>`;
    // Etichetta BREVE del tipo (typeShort): "Dispositivo IoT" non dice nulla —
    // sono tutti dispositivi. Resta il token che distingue, piu' la marca:
    // "IoT-AzureWave".
    const p = nodeLabelParts(n, { typeName: typeShort(n.type) });
    // Il toggle "Nomi abbreviati" (lib/name-abbrev.js) vale su TUTTE le righe
    // leggibili, derivate incluse: abbrevia la prima parola solo se e' un tipo
    // noto, quindi sui nomi liberi e' un no-op — escluderle sarebbe arbitrario.
    const primary = (typeof _dispName === 'function') ? _dispName(p.primary) : p.primary;
    const nameCls = p.derived ? 'nl-name nl-derived' : 'nl-name';
    const addr = p.secondary ? `<span class="nl-addr">${escapeHTML(p.secondary)}</span>` : '';
    return `<span class="${nameCls}">${escapeHTML(primary)}</span>${addr}`;
}
// La scheda di un apparato sul ripiano, dentro il rack: le stesse cose del suo riquadro in planimetria (icona, nome, indirizzo, porte, allarmi).
function _shelfCardHtml(g){
    const def = TYPES[g.type] || {};
    const pc = g.ports !== undefined ? g.ports : def.ports;
    const absent = nodePresenceClass(g, store._driftReport);
    const fault = _hasSnmpIntegration(g) && g.snmpStatus === 'err' && !absent ? ' snmp-fault' : '';
    let icon = `<i class="fas ${escapeHTML(def.icon || 'fa-cube')} icon"></i>`;
    if(pc === 1){
        const pid = `${g.id}-1`, pi = store.state.ports[pid] || {}, st = normalizePortStatus(pi.statusOvr ?? pi.status) + _portStateCls(pi);
        icon = `<i class="fas ${escapeHTML(def.icon || 'fa-cube')} icon port ${escapeHTML(st)}${store.selType === 'port' && store.selId === pid ? ' selected' : ''}" data-pid="${escapeHTML(pid)}" title="${escapeHTML(portTip(pid))}"></i>`;
    }
    let ports = '';
    if(pc > 1){ for(let i = 1; i <= pc; i++) ports += getPortHTML(`${g.id}-${i}`); ports = `<span class="shelf-dev-ports">${ports}</span>`; }
    const state = `${absent}${fault}${_dimmedByVlan(g, def) ? ' vlan-dim' : ''}${tmMarkClass(_ttMarks(), 'nodes', g.id)}${store.selId === g.id ? ' selected' : ''}`;
    return `<div class="shelf-tile shelf-dev${escapeHTML(state)}" data-nid="${escapeHTML(g.id)}" role="button" tabindex="0">${icon}<span class="shelf-dev-label">${_floorLabelHtml(g)}</span>${ports}${_radioPortHtml(g)}</div>`;
}
function _renderAllNow(){
    // Hold tab-Rack (selectPathSegment): decade appena il segmento non e' piu'
    // la selezione corrente. Centralizzato qui perche' i punti di DESELEZIONE
    // sono sparsi (Esc, click su vuoto, delete, undo/redo) ma passano tutti da
    // un render — senza questo, dopo una deselezione l'hold resterebbe stantio
    // e ri-selezionare lo STESSO cavo dalla mappa non aprirebbe le Proprieta'.
    if(typeof store._propsTabHold !== 'undefined' && store._propsTabHold &&
       !(store.selType === 'link' && store.selId === store._propsTabHold)) store._propsTabHold = null;
    propagateVlans();   // propaga VLAN sui link prima di renderizzare
    _renderModeIndicator();
    if(typeof _renderV3PendingChip === 'function') _renderV3PendingChip();
    const fS=document.getElementById('floor-structures'), fI=document.getElementById('floor-items');
    const ch=document.getElementById('rack-chassis'), bg=document.getElementById('floor-bg-img');
    const _rear = rackFace() === 'rear';   // quale faccia del rack si guarda
    if(ch) ch.classList.toggle('rack-rear', _rear);
    const rs=getRackSize();
    applyUiColors();
    // Altezza U in scala (var --ru-h via rackUPx). border-top:8 + border-bottom:19 = 27px
    const _U = rackUPx();
    ch.style.height=`${rs*_U+27}px`; ch.style.gridTemplateRows=`repeat(${rs},${_U}px)`;
    // La griglia si disegna al passo a cui gli oggetti si AGGANCIANO: un solo
    // numero, quello di lib/floor-snap.js. Prima il CSS ne aveva uno suo (40) e si
    // finiva a mezza cella. Ora il numero non passa nemmeno di qui: il disegno sta
    // tutto in paintFloorGrid(), perché dipende anche dallo ZOOM ed è quindi la
    // stessa informazione del transform della tela. Due punti che scrivono la
    // stessa proprietà si contraddicono al primo dei due che cambia.
    paintFloorGrid();
    if(typeof fI?.style?.setProperty === 'function') fI.style.setProperty('--hit', nodeFilterColor());   // il colore di cio' che il filtro accende
    if(store.state.bgImage){ bg.src=store.state.bgImage; bg.style.display='block'; bg.style.transform=`scale(${store.state.bgImageScale||1})`; bg.style.opacity=(store.state.bgImageOpacity ?? 0.4); }
    else { bg.style.display='none'; }

    // ---- Numerazione rack — ogni U ha il suo numero nel profilo sinistro ----
    // Convenzione: rackU interno 1=basso sempre. Se il rack ha uNumberFromTop=true
    // il ruler stampa 1 in alto (etichetta tipo telco/ETSI) ma il dato resta intatto.
    const ruler=document.getElementById('rack-ruler');
    ruler.style.height=`${rs*_U}px`;
    let ruHtml='';
    const fromTop=isRackTopNumbered(store.state.currentRack);
    for(let row=rs;row>=1;row--){
        // row: posizione fisica nel ruler (rs in cima, 1 in fondo)
        // u: numero da stampare. Default: u=row (1 in fondo). Da-top: u=rs-row+1.
        const u = fromTop ? (rs - row + 1) : row;
        const cls=u===1?'ru ru1':u%10===0?'ru ru10':u%5===0?'ru ru5':'ru';
        ruHtml+=`<div class="${cls}">${u}</div>`;
    }
    ruler.innerHTML=ruHtml;

    // Fase ② cura render: NIENTE svuotamento. I tre popoli keyed (stanze, tile
    // floor, device rack) si raccolgono come descrittori e si riconciliano in
    // fondo (_keyedSync): un elemento identico a prima non si tocca.
    const vociFS=[], vociFI=[], vociCH=[];

    // L3-lite: insieme dei device che fanno da gateway L3 (badge "L3" sulla
    // rack-label). Calcolato UNA volta per render, non per device.
    const _l3ids = (typeof _l3GatewayNodeIds === 'function') ? _l3GatewayNodeIds() : null;

    // Presenza dopo la Verifica: i device ASSENTI confermati (bucket macOrphan:
    // subnet sondata, nessun segnale) sono evidenziati in ROSSO. Calcolato UNA
    // volta per render. Guardia: chi ha poi risposto allo SNMP (snmpStatus 'ok')
    // torna a colori pieni — un device riacceso+sincronizzato è di nuovo vivo.

    // Presenza NON verificabile (subnet non raggiunta dalla Verifica): grigio "incerto",
    // distinto dal rosso "assente confermato" (macOrphan). Bucket unverified del Drift.


    store.state.nodes.forEach(n=>{
        const def=TYPES[n.type]; if(!def) return;
        // Overlay presenza SOLO per i floor node (i rack device hanno già il LED SNMP):
        // rosso = assente CONFERMATO (macOrphan, subnet sondata); grigio = NON
        // verificabile (unverified, subnet non raggiunta). Chi ha poi risposto al
        // Sync (snmpStatus 'ok') torna a colori pieni.
        const _absentCls = nodePresenceClass(n, store._driftReport);
        // Se SNMP non è attivo per questo nodo, elimina eventuale stato errore
        // residuo per evitare bordi rossi "bloccati" dopo disattivazione driver.
        if(!_hasSnmpIntegration(n)){
            delete n.snmpStatus;
            delete n.snmpError;
            delete n.snmpLastOk;
            if(n.integration) delete n.integration.lastPoll;
        }
        const fixedRackLabel = _fixedRackLabel(n.type);
        if(fixedRackLabel && n.name!==fixedRackLabel) n.name=fixedRackLabel;
        if(n.type==='wallport') n.ports=1;

        if(def.isFloor){
            // Costruzione via helper CONDIVISO (_buildFloorNodeEl): unica sorgente per
            // _renderAllNow e _renderFloorNow → niente più deriva. `if(!built) return` =
            // identico all'originale (nodo nascosto in topologia → salta il resto). Passo
            // `_absentCls` (calcolato sopra, PRIMA della pulizia snmpStatus).
            const built = _buildFloorNodeEl(n, def, _absentCls);
            if(!built) return;
            (built.structural ? vociFS : vociFI).push(built);
        } else if(def.isRack&&n.rackId===store.state.currentRack){
            clampRackDevice(n);
            const _lldpDisc=store._topoVisible&&store._topoData&&store._topoData.nodes.some(tn=>tn.nodeId===n.id);
            const _snmpOn=_hasSnmpIntegration(n);
            // Il LED verde diceva «risponde» leggendo solo `snmpStatus`, che il
            // progetto si porta dietro nel salvataggio: riaperto dopo mesi, un rack
            // di apparati spenti restava tutto verde. Ora il verde vuole anche una
            // risposta RECENTE (soglia unica SNMP_STALE_HOURS); quella vecchia resta
            // verde spento — «ha risposto, ma non adesso» — invece di promettere.
            const _snmpStale = n.snmpStatus==='ok' && _snmpIsStale(n.snmpLastOk);
            const _snmpStateCls = !_snmpOn ? ' snmp-na'
                : (n.snmpStatus==='ok' ? (_snmpStale ? ' snmp-stale' : ' snmp-ok')
                : (n.snmpStatus==='err' ? ' snmp-err snmp-fault' : ' snmp-pending'));
            // Overlay presenza (P3): il rack device ora mostra ANCHE l'esito della Verifica
            // — node-absent = assente CONFERMATO (macOrphan), node-unverified = non
            // verificabile (unverified) — DISTINTO dallo stato SNMP (bordo sinistro/LED),
            // che è l'esito del poll. `_absentCls` porta già l'onestà (calcolato sopra per
            // ogni nodo): rosso solo con IP + subnet sondata + assenza affidabile, grigio se
            // non raggiunta, niente overlay senza IP, e snmpStatus 'ok' lo azzera (device
            // riacceso+risponde = di nuovo pieno). Il dato c'era nel Drift; ora si vede sul telaio.
            const _filtDim = nodeDimmedByFilter(n) && !store.state.nodes.some(x => x.shelfId === n.id && !nodeDimmedByFilter(x)) ? ' filter-dim' : '';
            let _clsDev=`rack-device type-${n.type} ${store.selId===n.id?'selected':''}${_lldpDisc?' lldp-discovered':''}${_snmpStateCls}${_absentCls}${_filtDim}${tmMarkClass(_ttMarks(), 'nodes', n.id)}`;
            const sU=n.sizeU!==undefined?n.sizeU:def.sizeU;
            const rackBg = _rackDeviceBg(n.color);
            const _cssDev=`grid-row:${rs-n.rackU-sU+2}/span ${sU}`+(rackBg?(n.type==='shelf'?`;border-bottom-color:${rackBg}`:`;background:${rackBg}`):'');   // sul ripiano il colore e' quello della linea
            const pc=n.ports!==undefined?n.ports:def.ports;
            let pts='';
            // La griglia di prese al posto del frontale. Vale per la barra sempre, e
            // per un UPS solo quando le prese ci sono davvero (`rendersOutletGrid`):
            // un UPS documentato a mano prima di questa versione tiene il frontale
            // che aveva, invece di vederselo sostituire da otto prese inventate.
            if(rendersOutletGrid(n)){
                pts=_pduPowerGridHtml(n,sU)+_pduManagementHtml(n)+_pduAuxiliaryHtml(n)+pduInputHtml(n,rackUPx(),sU);
            } else if(_rear){
                // Il RETRO: niente porte di rete (stanno sul fronte), solo ciò che la persona dichiara — ingressi di alimentazione, console/USB, ventole.
                const _band = rearChassisBand(n, 'rear');
                const _rearCards = _band ? '<div class="chassis-rear" style="height:' + Number(_band.cardsPct) + '%">' + chassisHtml(normalizeChassis(n), (i, slotNo, portNo, media)=>_chassisRearPortUnit(n, i, slotNo, portNo, media)) + '</div>' : '';
                pts=_rearCards+rearInletsHtml(n,rackUPx(),_band,'rear')+rearItemsHtml(n,rackUPx(),sU,_band,'rear', key => rearPortInfo(n, key));
            } else if(normalizeChassis(n)){
                // Un TELAIO MODULARE: il frontale sono i suoi slot (schede con porte, supervisor, lastre); le porte sono numerate di seguito.
                const _frontCards = chassisHtml(normalizeChassis(n), (i, slotNo, portNo, media)=>_chassisPortUnit(n, i, slotNo, portNo, media));
                const _fBand = rearChassisBand(n, 'front');   // elementi dichiarati SUL FRONTE: le schede lasciano una fascia in basso
                pts = _fBand ? '<div class="chassis-rear" style="height:' + Number(_fBand.cardsPct) + '%">' + _frontCards + '</div>' : _frontCards;
            } else if(pc>0 || _fiberSlotRows(n, pc)){   // (un cassetto composto di sole lastre ha 0 porte ma ha slot da disegnare)
                const _fpState=_frontPanelState(n, pc);
                const sharedMediaSlots=new Set(_frontPanelSharedSlots(n, pc));
                // Gap unico per numeriche e logiche: stessa distribuzione delle porte
                // in tutti i casi (le etichette logiche piu' lunghe vengono troncate
                // via CSS senza modificare lo spazio fra le porte).
                const breathGap=(count)=> count>16 ? 1 : 2;
                // Densita': switch con >16 porte per riga (es. 48 porte = 24/riga)
                // usano classe dense-xl per font/spaziatura adattati.
                const _fpRows = _frontPanelRows(n, pc);
                const perRow = Math.max(..._fpRows.map(r=>r.length)) || pc;
                // Cassetto ottico: la porta e' uno SLOT verticale con i fori del connettore dichiarato
                // (lib/fiber-slot.js, dal disegno dell'utente). Le FILE di slot le decide _fiberSlotRows: una per U,
                // 24 slot a fila; se non entrano, o se l'utente ha chiesto due piani di LED, e' il frontale di sempre.
                // Il modulo LC puo' avere piu' PORTE (quad = 2 duplex o 4 singoli): ogni porta e' una CELLA
                // cliccabile dello slot, col suo pid e il suo stato. Non dichiarato = slot senza fori.
                // Ogni slot ha il SUO piano (il compositore: un modulo diverso per slot) e la lastra cieca non ha porte.
                const _slotLay = _fiberSlotRows(n, pc);
                const _slotClsOf = (plan)=> plan ? (plan.cells===1 ? ' fo-slot' : ' fo-cell')+' fo-'+escapeHTML(plan.kind)+(plan.cells===1 && plan.tall ? ' fo-tall' : '') : '';
                const _slotSvgOf = (plan)=> plan ? fiberCellSvg(plan) : '';
                // Il LED di UNA porta (vuoto se e' nascosta): e' l'elemento che porta il pid e prende il colore di stato.
                const mkLed=(i, plan)=>{
                    const _slotCls=_slotClsOf(plan);
                    const _cellSvg=_slotSvgOf(plan);
                    const pid=`${n.id}-${i}`;
                    const pi=store.state.ports[pid]||{};
                    if(pi.hidden) return ''; // interfaccia nascosta (virtuale)
                    const st=normalizePortStatus(pi.statusOvr??pi.status)+_portStateCls(pi);
                    const lagSelCls=store.lagSelMode&&store.lagSelPorts.has(pid)?' lag-sel':'';
                    const lagGid=_portLagGid(pid);
                    const lagMemCls=lagGid?' lag-member':'';
                    const lagFocCls=_isLagFocusedPort(pid)?' lag-focus':'';
                    const lagDataAttr=lagGid?` data-lag="${escapeHTML(lagGid)}"`:'';
                    const isUplink=_frontPanelIsUplink(n, i, pc);
                    const isSharedMedia=sharedMediaSlots.has(i);
                    const sharedMediaCls=isSharedMedia?' shared-media-slot':'';
                    const ledCls=(isUplink?' port-led sfp-slot':'port-led')+_slotCls;
                    // title HTML nativo browser: appare sempre, anche dentro container
                    // con overflow:hidden (a differenza del tooltip CSS [data-tip]).
                    const portTipText = portTip(pid);
                    return `<div class="${ledCls} ${st}${lagSelCls}${lagMemCls}${lagFocCls}${sharedMediaCls}" data-pid="${pid}"${lagDataAttr} title="${escapeHTML(portTipText)}">${_cellSvg}</div>`;
                };
                const mkPort=(i, plan)=>{
                    const led=mkLed(i, plan);
                    if(!led) return '';
                    const isUplink=_frontPanelIsUplink(n, i, pc);
                    const isSharedMedia=sharedMediaSlots.has(i);
                    const uplinkCls=isUplink?' uplink sfp-slot':'';
                    const sharedMediaCls=isSharedMedia?' shared-media-slot':'';
                    const label=_frontPanelPortLabel(n, i, pc);
                    const numHtml=`<span class="port-num" title="${escapeHTML(label)}">${escapeHTML(label)}</span>`;
                    return `<div class="rack-port-unit${uplinkCls}${sharedMediaCls}">${led}${numHtml}</div>`;
                };
                // Un modulo con piu' porte: le celle impilate dall'alto (la prima e' la porta di numero piu' basso) e,
                // sotto lo slot, il numero della prima; il tooltip del numero dice il tratto. Una cella senza porta
                // (ultimo modulo mezzo vuoto, o porta nascosta) e' una vetrina vuota, non cliccabile.
                const mkModule=(ports, plan)=>{
                    let cells='';
                    for(let c=0;c<plan.cells;c++) cells += (ports[c]!==undefined ? mkLed(ports[c], plan) : '') || '<div class="fo-cell-empty"></div>';
                    const first=_frontPanelPortLabel(n, ports[0], pc);
                    const last=_frontPanelPortLabel(n, ports[ports.length-1], pc);
                    const tall=plan.tall ? ' fo-tall' : '';
                    return `<div class="rack-port-unit fo-module fo-k${Number(plan.cells)}${tall}"><div class="fo-cells">${cells}</div><span class="port-num" title="${escapeHTML(first+'-'+last)}">${escapeHTML(first)}</span></div>`;
                };
                // La lastra cieca (modulo «vuoto»): uno slot senza porte, della stessa altezza degli altri.
                const mkBlank=(plan)=>`<div class="rack-port-unit fo-module fo-k0 fo-plate${plan.tall ? ' fo-tall' : ''}"><div class="fo-cells"><div class="fo-cell-empty"></div></div></div>`;
                const mkSlot=(s)=>{
                    if(s.plan.empty || !s.ports.length) return mkBlank(s.plan);
                    return s.plan.cells<=1 ? mkPort(s.ports[0], s.plan) : mkModule(s.ports, s.plan);
                };
                // Le unita' di una fila: una per SLOT nel cassetto ottico (porta o modulo con piu' celle o lastra), una per porta altrove.
                const mkUnits=(row, ri)=>_slotLay ? _slotLay[ri].map(mkSlot).join('') : row.map(i=>mkPort(i)).join('');
                // MGMT slot dedicato (1..4 celle, bordo ciano stile cavo console
                // Cisco). Pid `${n.id}-mgmt${i}`. Etichetta base editabile (default
                // 'MGMT'); con count>1 viene suffissato l'indice (MGMT1, MGMT2).
                // Mirror del layout SFP (grid 2 righe), fuori dal range 1..N dati.
                // Struttura cella MGMT mirror esatto di SFP: ogni unit ha
                // [LED + numero sotto] cosi' l'altezza del blocco corrisponde
                // a quella del blocco SFP a parita' di celle. Il numero (1..N)
                // identifica la porta; il colore ciano del numero + del bordo
                // LED rende esplicito che si tratta di MGMT (no ambiguita' con
                // le porte dati main 1..N che sono in un altro blocco).
                const mkMgmt=()=>{
                    const mc = _fpState.mgmtCount || 0;
                    if(mc <= 0) return '';
                    const base = _fpState.mgmtLabel || 'MGMT';
                    let cells='';
                    for(let i=1;i<=mc;i++){
                        const pid=`${n.id}-mgmt${i}`;
                        const pi=store.state.ports[pid]||{};
                        const st=normalizePortStatus(pi.statusOvr??pi.status)+_portStateCls(pi);
                        const selectedCls=(store.selType==='port' && store.selId===pid)?' selected':'';
                        const cellName = mc===1 ? base : `${base}${i}`;
                        const tip=portTip(pid) || cellName;
                        cells += `<div class="rack-port-unit mgmt-slot"><div class="port-led mgmt-slot ${st}${selectedCls}" data-pid="${pid}" title="${escapeHTML(tip)}"></div><span class="port-num mgmt-num" title="${escapeHTML(cellName)}">${i}</span></div>`;
                    }
                    return `<div class="rack-mgmt-side"><div class="rack-mgmt-grid">${cells}</div><span class="rack-mgmt-title" title="${escapeHTML(base)}">${escapeHTML(base)}</span></div>`;
                };
                const rows=_frontPanelRows(n, pc);
                const sideRows=_frontPanelSfpPorts(n, pc);
                const sfpPortCount = sideRows.length;
                const ultraDense = sfpPortCount > 0 && (
                    perRow >= 20 ||
                    sfpPortCount >= 8 ||
                    perRow + sfpPortCount >= 28
                );
                const densityCls = `${perRow > 16 ? ' dense-xl' : ''}${ultraDense ? ' dense-xxl' : ''}`;
                // La DIMENSIONE della porta: la piu' grande che ci sta (v. lib/front-port-fit.js e `.fit-ports` in 04-floor-rack.css). Il cassetto ottico ha i suoi slot: niente.
                const _fit = _slotLay ? null : frontPortFit({ rowLen: perRow, sizeU: sU, sfpGroups: _frontPanelSfpGroups(n, pc).map(g => g.ports.length), mgmtCount: _fpState.mgmtCount, ultraDense });
                const fitCls = _fit ? ' fit-ports' : '';
                const fitVars = _fit ? `--per:${_fit.per};--side:${_fit.side}px;--cap:${_fit.cap}px;--fgap:${_fit.gap}px;` : '';
                if(sideRows.length || _fpState.mgmtPort){
                    const compactCls=sU===1?' compact-1u':'';
                    const maxRow=Math.max(...rows.map(r=>r.length)) || pc;
                    const g=breathGap(maxRow);
                    let html='';
                    rows.forEach((row, ri)=>{
                        if(!row?.length) return;
                        html+=`<div class="rack-ports-row" style="--port-gap:${g}px">`;
                        html+=mkUnits(row, ri);
                        html+='</div>';
                    });
                    // SFP rendering: 1 o 2 .rack-sfp-side affiancati. Il
                    // 2o blocco (se presente) e' posizionato dopo il primo
                    // sullo stesso lato. Ordine sfp1 -> sfp2 (naturale: il
                    // primo blocco e' piu' vicino ai dati).
                    let sideHtml='';
                    if(sideRows.length){
                        const sfpGroups = _frontPanelSfpGroups(n, pc);
                        sfpGroups.forEach(grp => {
                            sideHtml += '<div class="rack-sfp-side">';
                            grp.ports.forEach(i => { sideHtml += mkPort(i); });
                            sideHtml += '</div>';
                        });
                    }
                    const mgmtHtml=mkMgmt();
                    const sfpRight = _fpState.sfpRight !== false;
                    const mainBlock = `<div class="rack-ports-main">${html}</div>`;
                    // Ordine left-to-right:
                    //   [MGMT-left?] [SFP-left?] [MAIN] [SFP-right?] [MGMT-right?]
                    const leftMgmt  = _fpState.mgmtPort && _fpState.mgmtPosition==='left'  ? mgmtHtml : '';
                    const rightMgmt = _fpState.mgmtPort && _fpState.mgmtPosition==='right' ? mgmtHtml : '';
                    const leftSfp   = sideRows.length && !sfpRight ? sideHtml : '';
                    const rightSfp  = sideRows.length &&  sfpRight ? sideHtml : '';
                    const layoutCls = sideRows.length ? (sfpRight?'sfp-right':'sfp-left') : 'mgmt-only';
                    // Quando MGMT e' sul lato opposto a SFP, il transform su
                    // .rack-ports-main avvicinerebbe il main al blocco MGMT
                    // creando sovrapposizioni: neutralizziamo via has-mgmt-opposite.
                    const mgmtPos = _fpState.mgmtCount > 0 ? _fpState.mgmtPosition : null;
                    const sfpPos  = sideRows.length ? (sfpRight ? 'right' : 'left') : null;
                    const oppositeCls = (mgmtPos && sfpPos && mgmtPos !== sfpPos) ? ' has-mgmt-opposite' : '';
                    pts=`<div class="rack-ports rack-ports-sfp-layout ${layoutCls}${compactCls}${densityCls}${oppositeCls}${fitCls}" style="${fitVars}">${leftMgmt}${leftSfp}${mainBlock}${rightSfp}${rightMgmt}</div>`;
                } else if(rows.length===1){
                    pts=`<div class="rack-ports${densityCls}${fitCls}" style="--port-gap:${breathGap(pc)}px;${fitVars}">`;
                    pts+=mkUnits(rows[0], 0);
                    pts+='</div>';
                } else {
                    const compactCls=sU===1?' compact-1u':'';
                    const maxRow=Math.max(...rows.map(r=>r.length));
                    const g=breathGap(maxRow);
                    const mainRows=rows;
                    let html='';
                    mainRows.forEach((row, ri)=>{
                        html+=`<div class="rack-ports-row" style="--port-gap:${g}px">`;
                        html+=mkUnits(row, ri);
                        html+='</div>';
                    });
                    pts=`<div class="rack-ports rack-ports-2row${compactCls}${densityCls}${fitCls}" style="${fitVars}">${html}</div>`;
                }
            }
            // Hostname mostrato come tooltip nativo del browser al hover sul device.
            // L'hostname/brand non occupa piu' spazio fisso a sinistra -> piu'
            // spazio disponibile per le porte (utile su switch ad alta densita').
            // rack-label: targhetta nera fissa con nome/ID a destra del device.
            const _hoverInfo = [n.hostname, n.name, n.ip].filter(Boolean).join(' · ') || (n.brand||'');
            // Stacking visual hint (P7.1): la rack-label cambia colore da
            // nero a ciano accent (stesso colore del highlight LAG) quando il
            // device e' membro di uno stack. Testo nero per contrasto. La
            // distinzione master/membro vive nel pannello Proprieta'.
            const _isStacked = win.isInStack(n);
            // HA visual hint (P8.1): la rack-label cambia colore da nero a
            // arancione (ambra) quando il device e' in HA pair o cluster.
            // Stesso pattern di stacking ma color diverso per non confondere
            // i due concetti. Mutuamente esclusivi nella pratica.
            const _isInHa = typeof win.isInHaGroup === 'function' && win.isInHaGroup(n);
            // Priorita: stack vince se entrambi presenti (raro caso teorico)
            const _stackCls = _isStacked ? ' is-stacked' : (_isInHa ? ' is-ha' : '');
            // Tooltip arricchito: aggiunge sintesi stack o HA.
            const _stackInfo = _isStacked ? win.getStackSummary(store.state.nodes, n) : null;
            const _haInfo = _isInHa && !_isStacked ? win.getHaSummary(store.state.nodes, n) : null;
            const _stackId = _isStacked ? (n.spec?.stackId || n.stackId || '') : '';
            let _fullHoverInfo = _hoverInfo;
            if(_stackInfo){
                _fullHoverInfo = `${_hoverInfo ? _hoverInfo + ' · ' : ''}${_stackInfo}${_stackId ? t('pnl.gen.ofStack',{id:_stackId}) : ''}`;
            } else if(_haInfo){
                _fullHoverInfo = `${_hoverInfo ? _hoverInfo + ' · ' : ''}${_haInfo}`;
            }
            // (_fullHoverInfo finisce nel descrittore come title, in coda al blocco)
            // Badge "L3": il device fa da gateway per >=1 VLAN (L3-lite).
            const _l3Badge = (_l3ids && _l3ids.has(String(n.id)))
                ? `<span class="rack-l3-badge" title="${t('pnl.gen.l3GatewayBadge')}">L3</span>` : '';
            // Pill "v3 da configurare" (come il badge L3): device SNMPv3 rilevato
            // dalla discovery senza credenziali. Stato derivato (vedi app-snmp).
            const _v3Badge = (typeof _v3NeedsCreds === 'function' && _v3NeedsCreds(n))
                ? `<span class="rack-v3-badge" title="${t('pnl.gen.v3MissingCreds')}"><i class="fas fa-key"></i></span>` : '';
            // Skin pannello custom: se presente e valida, sostituisce il layout
            // porte generato. Fallback TOTALE al generato se assente.
            let _hasSkin = false;
            if(!_rear && typeof _panelSkinRackHtml==='function'){ const _skin=_panelSkinRackHtml(n); if(_skin){ pts=_skin; _hasSkin=true; } }   // la skin è un frontale: sul retro non c'è
            // Gli elementi che la persona ha dichiarato SUL FRONTE (alimentatori, ventole, console… di certi telai): si disegnano sopra il frontale, come sul retro.
            if(!_rear && !_hasSkin && !rendersOutletGrid(n)){
                const _fb = rearChassisBand(n, 'front');
                pts += rearInletsHtml(n,rackUPx(),_fb,'front')+rearItemsHtml(n,rackUPx(),sU,_fb,'front', key => rearPortInfo(n, key));
            }
            if(_rear) _clsDev += ' rear-face';
            // Con la skin: niente padding/bordo del device → l'artwork riempie tutto
            // il box (in scala 1U) e la cornice la disegna l'SVG stesso.
            if(_hasSkin) _clsDev += ' has-skin';
            let _htmlDev;
            if(n.type==='cablemanager'){
                const cmFingers='<div class="cm-fingers"><span class="cm-finger"></span><span class="cm-finger"></span><span class="cm-finger"></span><span class="cm-finger"></span><span class="cm-finger"></span><span class="cm-finger"></span></div>';
                _htmlDev=`<div class="cm-face"></div>${cmFingers}`;
            } else if(n.type==='shelf'){
                _htmlDev=shelfFaceHtml(n, _shelfCardHtml);
            } else {
                // Con la skin la targhetta nera (nome/ID) viene OMESSA per liberare
                // tutto il campo all'artwork; il nome resta nell'hover del device
                // (el.title, gia' valorizzato con hostname/nome/IP). Senza skin
                // resta com'era.
                const _labelHtml = _hasSkin ? '' : `<div class="rack-label${_stackCls}">${escapeHTML(n.name)}${_l3Badge}${_v3Badge}</div>`;
                _htmlDev=`${pts}${_labelHtml}${_rear ? '' : _radioPortHtml(n)}`;
            }
            vociCH.push({ key:String(n.id), className:_clsDev, cssText:_cssDev, title:(_ttHint(n.id) ? (_fullHoverInfo ? _fullHoverInfo + '\n\n' : '') + _ttHint(n.id) : (_fullHoverInfo||'')), html:_htmlDev });
        }
    });
    // Riconciliazione keyed (fase ②): le icone rack via PRIMA (non sono keyed
    // per data-id e attaccano listener → si ricostruiscono, vedi _buildRackIconEl).
    _rimuoviRackIcons(fI);
    _keyedSync(fS, vociFS);
    _keyedSync(fI, vociFI);
    _keyedSync(ch, vociCH);
    markShelfOverflow(ch);
    // ---- Icone rack sulla planimetria ----------------------------------------
    store.state.racks.forEach(rack=>{
        if(rack.x===undefined||rack.y===undefined) return;
        if(frontOf(store.state.racks, rack.id) !== rack.id) return;   // il dietro di una coppia non ha un segnaposto suo
        _buildRackIconEl(rack, fI);
    });
    buildShelfCounts();

    // F6: la resa Proprieta' e' costosa SOLO nel ramo planimetria (nessuna selezione):
    // _renderFloorProps calcola l'occupazione di ogni rete dichiarata con
    // _ipamUsageForPrefix, e ognuna ri-scansiona TUTTI i nodi. Inutile quando il pannello e' NASCOSTO (tab
    // Rack/Assistente) e non c'e' selezione. Con una selezione attiva la resa e'
    // leggera (un solo nodo/porta/cavo) e va tenuta — _activatePropsTab (nei renderer
    // di selezione) garantisce lo switch a 'props' anche dagli entry-point che non lo
    // forzano gia'; il re-render al cambio tab c'e' comunque (renderScope('props')).
    // _rightTab letto bare (var globale su window, vedi app.js) → 0 nuove letture win.*.
    if(_rightTab === 'props' || (store.selType && store.selId)) renderProps();
    _updateLagBanner();
    _updateRackFloorBtn();
    // Legenda VLAN: visibile in entrambe le viste (Map=passiva, Topology=interattiva)
    if(typeof _renderTopoLegend === 'function') _renderTopoLegend();
    // renderTopoOverlay usa offsetWidth/offsetHeight delle icone rack:
    // deve girare dopo che il browser ha fatto il layout dei nuovi div.
    requestAnimationFrame(renderTopoOverlay);
    renderCables();
    // Modalita' instradamento cavo (P1.5): ri-applica highlight/dim sulle
    // porte pass-through valide dopo ogni rebuild del DOM (sopravvive al
    // cambio rack durante il picking). No-op se la modalita' e' off.
    if(typeof _paintRoutingTargets === 'function') _paintRoutingTargets();
    // Highlight "porte libere" (decoupled): ri-applica le classi spare-free/
    // spare-suspect dopo ogni rebuild del DOM. No-op se il toggle e' off.
    if(typeof _applySpareHighlight === 'function' && typeof store._spareActive !== 'undefined' && store._spareActive) _applySpareHighlight();
    // Sotto-header (breadcrumb + suggerimento + statistiche): sempre coerente col
    // progetto/stato correnti. Global bare (typeof-guard) -> nessun win.* nuovo.
    if(typeof renderSubbar === 'function') renderSubbar();
    // Panoramica: si ridisegna SOLO se la vista e' attiva (la funzione esce
    // subito altrimenti). Il suo modello gira su tutti i nodi e tutte le porte:
    // spenderlo mentre si guarda la planimetria sarebbe lavoro buttato.
    if(typeof renderOverview === 'function') renderOverview();
}

// ─────────────────────────────────────────────────────────────────
// renderSelection() — la selezione smette di ricostruire il mondo (fase ① cura render)
// ─────────────────────────────────────────────────────────────────
// Il banco (PIANO_bench-render.md, PRE su dc9bde2) ha misurato il click a
// 122 ms su 500 nodi: era il prezzo di un rebuild INTERO per togliere e
// mettere una classe. Qui si riproduce il SOTTOINSIEME di _renderAllNow che
// dipende davvero da selType/selId, lasciando in piedi tutto il resto del DOM:
//   • classi `selected`/`port-selected` (tile floor, stanze, device rack,
//     LED porta, prese PDU) — nel rebuild nascono dentro i template;
//   • pulizia _propsTabHold (riga gemella in _renderAllNow, poco sotto);
//   • renderProps, STESSA condizione del rebuild — è lui che apre la tab
//     props (via _activatePropsTab) quando c'è una selezione;
//   • renderCables: shouldRenderLink LEGGE selType/selId (in tab props i cavi
//     si filtrano al nodo selezionato) e il trace (highPath) va ridipinto;
//   • renderTopoOverlay: in topologia il percorso del nodo si mostra lì.
//     Chiamata DIRETTA (non nel rAF di _renderAllNow): quel rinvio serve al
//     layout dei div NUOVI, e qui di nuovo non c'è niente.
// NON si chiamano — ed è correttezza, non risparmio: _paintRoutingTargets e
// _applySpareHighlight esistono per RI-applicare classi dopo che il rebuild ha
// distrutto il DOM (qui sopravvive, le classi restano da sole);
// _updateLagBanner/_updateRackFloorBtn/_renderTopoLegend/renderSubbar/
// renderOverview non leggono la selezione.
// CONTRATTO: solo per un cambio selezione-nodo/deselezione in cui non è
// cambiato NIENT'ALTRO (i cinque call-site di app-pointer.js). Una selezione
// di porta/cavo resta sul suo percorso di sempre.
export function renderSelection(){
    if(store._propsTabHold &&
       !(store.selType === 'link' && store.selId === store._propsTabHold)) store._propsTabHold = null;
    document.querySelectorAll(
        '#floor-structures .selected, #floor-items .selected, #rack-chassis .selected, ' +
        '#floor-items .port-selected')
        .forEach(el => {
            el.classList.remove('selected'); el.classList.remove('port-selected');
            // Una scheda del ripiano sta DENTRO l'html del ripiano: si scorda la firma, così il prossimo render la riscrive.
            if(el.classList.contains('shelf-dev')) _sigDi.delete(el.closest('.rack-device'));
        });
    if(store.selType === 'node' && store.selId){
        const el = floorNodeEl(store.selId) || rackDeviceEl(store.selId);
        if(el) el.classList.add('selected');
        for(const card of document.querySelectorAll('#rack-chassis .shelf-dev')){
            if(card.dataset.nid !== store.selId) continue;
            card.classList.add('selected'); _sigDi.delete(card.closest('.rack-device'));
        }
    }
    // `_rightTab` letto bare (var globale su window, come alla riga gemella di
    // _renderAllNow) → 0 nuove letture win.*.
    if(_rightTab === 'props' || (store.selType && store.selId)) renderProps();
    renderCables();
    renderTopoOverlay();
}

// ─────────────────────────────────────────────────────────────────
// F4-P3: renderFloor() — render mirato di sola planimetria
// ─────────────────────────────────────────────────────────────────
// Ridisegna SOLO le parti floor: floor-structures (stanze), floor-items
// (device floor) e le icone rack sulla planimetria. NON tocca il rack
// chassis interno, il pannello props, i cavi.
//
// UNIFICATO: il nodo-floor lo costruisce l'helper condiviso `_buildFloorNodeEl`,
// usato ANCHE da _renderAllNow → una sola sorgente di verità, i due render non
// possono più derivare (prima erano due copie divergenti: bug twin-renderer).
//
// Coalescing: come renderAll e renderTopoOverlay.
let _floorPending = false;
function renderFloor(){
    if(_floorPending) return;
    _floorPending = true;
    requestAnimationFrame(()=>{ _floorPending = false; _renderFloorNow(); });
}
function _renderFloorNow(){
    const fS = document.getElementById('floor-structures');
    const fI = document.getElementById('floor-items');
    if(!fS || !fI) return;
    // Fase ② cura render: niente svuotamento — riconciliazione keyed come in
    // _renderAllNow (stesso _keyedSync, stessi descrittori: il twin non rinasce).
    const vociFS = [], vociFI = [];
    // Stessa guardia presenza di _renderAllNow: i device assenti (macOrphan → rosso)
    // e non verificabili (unverified → grigio) restano evidenziati ANCHE su un render
    // mirato del solo floor (es. resize struttura) — senza questo, un
    // renderScope('floor') tornava a colorarli.

    // Presenza NON verificabile (subnet non raggiunta dalla Verifica): grigio "incerto",
    // distinto dal rosso "assente confermato" (macOrphan). Bucket unverified del Drift.

    store.state.nodes.forEach(n => {
        const def = TYPES[n.type]; if(!def) return;
        if(!def.isFloor) return;
        // Stesse normalizzazioni di _renderAllNow per coerenza
        const fixedRackLabel = _fixedRackLabel(n.type);
        if(fixedRackLabel && n.name !== fixedRackLabel) n.name = fixedRackLabel;
        if(n.type === 'wallport') n.ports = 1;
        // Costruzione via helper CONDIVISO (_buildFloorNodeEl): stessa sorgente di
        // _renderAllNow → i due render non possono più derivare. `_absentCls` calcolato
        // qui (come in _renderAllNow); `if(!built) return` salta il nodo nascosto in
        // topologia (identico all'originale).
        // Overlay presenza SOLO per i floor node (i rack device hanno già il LED SNMP):
        // rosso = assente CONFERMATO (macOrphan, subnet sondata); grigio = NON
        // verificabile (unverified, subnet non raggiunta). Chi ha poi risposto al
        // Sync (snmpStatus 'ok') torna a colori pieni.
        const _absentCls = nodePresenceClass(n, store._driftReport);
        const built = _buildFloorNodeEl(n, def, _absentCls);
        if(!built) return;
        (built.structural ? vociFS : vociFI).push(built);
    });
    _rimuoviRackIcons(fI);
    _keyedSync(fS, vociFS);
    _keyedSync(fI, vociFI);
    // Icone rack sulla planimetria (helper CONDIVISO con _renderAllNow: prima
    // era una copia riga per riga — la classe twin-renderer, di nuovo)
    store.state.racks.forEach(rack => {
        if(rack.x===undefined || rack.y===undefined) return;
        if(frontOf(store.state.racks, rack.id) !== rack.id) return;   // il dietro di una coppia non ha un segnaposto suo
        _buildRackIconEl(rack, fI);
    });
    buildShelfCounts();
    // Topology overlay deve girare DOPO layout (usa offsetWidth/Height)
    requestAnimationFrame(renderTopoOverlay);
    // Modalita' instradamento: ridipingi i target anche dopo un render
    // mirato della sola planimetria (prese a muro evidenziate).
    if(typeof _paintRoutingTargets === 'function') _paintRoutingTargets();
    // Highlight "porte libere" (decoupled): ri-applica le classi spare-free/
    // spare-suspect dopo ogni rebuild del DOM. No-op se il toggle e' off.
    if(typeof _applySpareHighlight === 'function' && typeof store._spareActive !== 'undefined' && store._spareActive) _applySpareHighlight();
}

function getPortHTML(pid){
    const pi=store.state.ports[pid]||{};
    // Le spie di un nodo a piu' porte: stessa misura del rack, stessa classe.
    const st=normalizePortStatus(pi.statusOvr??pi.status)+_portStateCls(pi);
    const isSelected = store.selType==='port' && store.selId===pid;
    // Tooltip HTML nativo (title) per uniformita' con i LED del rack:
    // stesso formato portTip e stesso comportamento browser nativo.
    return `<i class="fas fa-ethernet port ${st}${isSelected?' selected':''}" data-pid="${pid}" title="${escapeHTML(portTip(pid))}"></i>`;
}

// Porta radio Wi-Fi: target draggabile (data-pid → il pointer la tratta come
// porta) sui device Wi-Fi. Ospita molti client wireless senza porta fisica.
function _radioPortHtml(n){
    const radios = (typeof _nodeRadios === 'function') ? _nodeRadios(n) : [];
    if(!radios.length) return '';
    const _t = (typeof t==='function') ? t : (k=>k);
    const isRack = !!(typeof TYPES!=='undefined' && TYPES[n.type] && TYPES[n.type].isRack);
    const _badge = (i, posCls) => {
        const pid = (typeof win.radioPid === 'function') ? win.radioPid(n.id, i) : `${n.id}-radio${i?i+1:''}`;
        const cnt = (typeof _linksForPort === 'function') ? _linksForPort(pid).length : 0;
        const isSel = store.selType==='port' && store.selId===pid;
        const r = radios[i] || {};
        const lbl = r.label || (radios.length>1 ? `${_t('radio.iface')} ${i+1}` : _t('radio.single'));
        const _ss = (typeof win.radioSsids==='function'?win.radioSsids(r):(r.ssids||[])).filter(s=>s&&s.ssid);
        const _ssTip = _ss.length ? ` · ${_ss.length} SSID (${_ss.map(s=>s.ssid).join(', ')})` : '';
        const tip = `${escapeHTML(lbl)}${escapeHTML(_ssTip)} — ${_t('radio.tipAssoc')}${cnt?` · ${cnt} ${_t('radio.assocN')}`:''}`;
        return `<div class="radio-port ${posCls}${isSel?' selected':''}" data-pid="${pid}" title="${tip}"><i class="fas fa-wifi"></i></div>`;
    };
    // Device in rack (barra orizzontale): badge in FILA sul lato destro, la
    // nuova radio si aggiunge a destra (il perimetro è solo per i tile floor).
    if(isRack){
        // Solo con SKIN: i badge radio diventano riposizionabili (drag) sul box del
        // device, così l'utente li mette dove gli è comodo sull'artwork. La posizione
        // si salva su radio.bx/by (frazioni 0..1). Senza skin → fila fissa invariata.
        const skinned = (typeof _resolveNodeSkin === 'function') && !!_resolveNodeSkin(n);
        if(skinned){
            let out='';
            for(let i=0;i<radios.length;i++){
                const pid = (typeof win.radioPid === 'function') ? win.radioPid(n.id, i) : `${n.id}-radio${i?i+1:''}`;
                const r = radios[i] || {};
                const isSel = store.selType==='port' && store.selId===pid;
                const lbl = r.label || (radios.length>1 ? `${_t('radio.iface')} ${i+1}` : _t('radio.single'));
                const _ss = (typeof win.radioSsids==='function'?win.radioSsids(r):(r.ssids||[])).filter(s=>s&&s.ssid);
                const tip = `${escapeHTML(lbl)}${_ss.length?escapeHTML(` · ${_ss.length} SSID`):''} — ${_t('radio.tipAssoc')} · ${_t('pnl.gen.dragToMove')}`;
                const fx = (r.bx!=null) ? r.bx : 0.9;
                const fy = (r.by!=null) ? r.by : (radios.length>1 ? (i+1)/(radios.length+1) : 0.5);
                out += `<div class="radio-port radio-skin-pos${isSel?' selected':''}" data-pid="${pid}" title="${tip}" style="left:${(fx*100).toFixed(2)}%;top:${(fy*100).toFixed(2)}%;right:auto;bottom:auto" onpointerdown="_onSkinRadioPointerDown(event,'${n.id}',${i},'${pid}')"><i class="fas fa-wifi"></i></div>`;
            }
            return out;
        }
        let inner='';
        for(let i=0;i<radios.length;i++) inner += _badge(i, 'pos-rack');
        return `<div class="rack-radios">${inner}</div>`;
    }
    // Floor: 8 ancore sul perimetro (4 angoli + 4 centri-lato).
    const slots = (typeof win.radioAnchorSlots === 'function')
        ? win.radioAnchorSlots(radios.length)
        : ['tr','tl','br','bl','tc','bc','lc','rc'].slice(0, radios.length);
    let out='';
    for(let i=0;i<radios.length;i++) out += _badge(i, `pos-${slots[i]}`);
    return out;
}

export function getCablePath(x1,y1,x2,y2){
    // Innesto COERENTE con la PROVENIENZA: il control point esce SEMPRE verso l'altro
    // capo (segno di dx/dy), non in base alla posizione sullo schermo. Così una
    // connessione che arriva da sinistra si attacca a sinistra, da destra a destra
    // (idem sopra/sotto) → niente cavo che gira intorno al tile. La tangente segue
    // l'asse DOMINANTE (orizzontale se |dx|≥|dy|, verticale altrimenti) per non fare la
    // "virgola" sul nome. Offset = metà del delta dominante → i control point non si
    // scavalcano mai (niente nodo/cappio), anche sui cavi corti.
    const dx=x2-x1, dy=y2-y1;
    if(Math.abs(dx)>=Math.abs(dy)){
        const o=Math.abs(dx)/2, s=dx>=0?1:-1;
        return `M ${x1} ${y1} C ${x1+s*o} ${y1},${x2-s*o} ${y2},${x2} ${y2}`;
    }
    const o=Math.abs(dy)/2, s=dy>=0?1:-1;
    return `M ${x1} ${y1} C ${x1} ${y1+s*o},${x2} ${y2-s*o},${x2} ${y2}`;
}
// Quadratic bezier "cavo che penzola per gravità" per connessioni rack-to-rack.
// Il punto di controllo è sotto il porto più basso: il cavo scende, raggiunge il
// punto più basso e risale verso la porta di destinazione.
// Rimane sempre dentro la larghezza del rack (x vincolato tra x1 e x2).
export function getRackCablePath(x1,y1,x2,y2){
    const dist=Math.hypot(x2-x1, y2-y1);
    const sag=Math.min(Math.max(dist*0.38, 16), 52); // sag proporzionale, max 52px
    const botY=Math.max(y1,y2)+sag;                   // sotto il porto più in basso
    const midX=(x1+x2)/2;                              // centro orizzontale
    return `M ${x1} ${y1} Q ${midX} ${botY} ${x2} ${y2}`;
}

function shouldRenderLink(l){
    // Toggle TRUNK (pillola legenda topologia): SOLO in vista topologia i cavi
    // trunk sono SEMPRE visibili — anche nel rack, dove di norma compaiono solo
    // su selezione. Agganciato a _viewMode==='topology': tornando alla mappa la
    // regola decade da sola (niente carryover, che era il bug per cui fu tolta —
    // sulla mappa non c'è la pillola per spegnerlo). Vedi 3eda193.
    // Simmetrico fra i due versi: se la pillola chiede «solo access», le access
    // devono comparire nel rack come ci comparivano i trunk — un filtro che vale
    // solo in una direzione si legge come un bug.
    if(store._viewMode === 'topology'){
        const _tm = store._topoTrunkMode || 'all';
        // «trunk + access» (stato di default della pillola): mostra TUTTI i cavi.
        // L'etichetta promette entrambi, e l'overlay del pavimento in 'all' disegna
        // gia' ogni coppia — lasciarlo come "solo su selezione" li nascondeva tutti
        // (un rack importato senza trunk sembrava senza cavi finche' non si passava
        // a «solo access»). I due stati esclusivi restano il filtro fine.
        if(_tm === 'all') return true;
        if(_tm === 'trunk'  &&  _linkIsTrunk(l)) return true;
        if(_tm === 'access' && !_linkIsTrunk(l)) return true;
    }
    // Wireless: la selezione comanda in modo esatto, scavalcando il declutter
    // generale delle porte floor. Radio selezionata → TUTTI i suoi client;
    // interfaccia di un client selezionata → SOLO la sua. (Il percorso fisico
    // store.highPath, se attivo, ha comunque precedenza ed e' gestito sotto.)
    if(l.wireless && !(store.highPath && store.highPath.size>0)){
        if(store.selType==='port' && store.selId) return _linkTouchesPort(l, store.selId);
        // Solo se a essere selezionato e' un NODO FLOOR (il client): mostra la sua
        // onda. Se invece e' selezionato un DEVICE IN RACK (con radio), NON mostrare
        // le onde sul floor — vale la regola standard "rack node → niente cavi"
        // (altrimenti si vedrebbero tutte bunchate sull'icona del rack).
        if(store.selType==='node' && store.selId){
            const _sn = nodeById(store.selId);
            if(_sn && TYPES[_sn.type]?.isFloor) return isPortOnNode(l.src,store.selId)||isPortOnNode(l.dst,store.selId);
        }
    }
    if(store._rightTab==='props' && store.selType==='port' && store.selId && !isInRackPort(store.selId)) return false;
    if(store._rightTab==='props' && store.selType==='node' && store.selId){
        const n=nodeById(store.selId);
        if(n && TYPES[n.type]?.isFloor) return false;
    }
    if(store.highPath.size>0) return store.highPath.has(l.id);
    if(store.selType==='link'&&store.selId===l.id) return true;  // link selezionato: sempre visibile
    if(store.selType==='port'&&store.selId) return _linkTouchesPort(l, store.selId);
    // Nodi rack: cavi visibili solo selezionando la singola porta (non il device)
    if(store.selType==='node'&&store.selId){
        const n=nodeById(store.selId);
        if(TYPES[n?.type]?.isRack) return false;
        return isPortOnNode(l.src,store.selId)||isPortOnNode(l.dst,store.selId);
    }
    return false;
}

export function isRackPort(pid){ return !!TYPES[getNodeByPortId(pid)?.type]?.isRack; }
// Per il disegno dei cavi: una porta che in planimetria sta DENTRO un armadio (un apparato del rack, o uno sul suo ripiano).
export function isInRackPort(pid){ return isRackPort(pid) || isShelfHidden(getNodeByPortId(pid)); }

expose({
    rackUPx, renderAll, renderNow, renderScope, _renderAllNow, renderFloor, _renderFloorNow,
    getCablePath, getRackCablePath, shouldRenderLink, isRackPort,
    getPortHTML, _radioPortHtml,
});

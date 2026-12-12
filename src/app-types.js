// ============================================================
// CATALOGO TIPI DISPOSITIVI + NODE SPEC + FRONT-PANEL WRAPPERS
//                                          [modulo ESM, ex lib/app-types.js]
// FOUNDATION: TYPES è una COSTANTE esportata (import { TYPES }). I moduli ESM la
// importano; resta anche su window.TYPES via expose() per i classic ancora-script
// (export.js, lib pure a runtime). Importato per PRIMO in main.js.
// NODE_ID_PREFIX esposto (lo legge _nextNodeId in app.js); il resto è module-local.
// ============================================================
import { win, expose, t } from './_bridge.js';
import { fiberDrawerRows } from '../lib/fiber-slot.js';   // lib pura: layout e file degli slot del cassetto ottico
import { normalizeChassis, portMedia } from '../lib/chassis.js';   // un telaio dichiarato: la famiglia delle porte la dice la scheda
import { isCagePort } from '../lib/port-transceiver.js';   // la regola «ha un alloggiamento?» sta in un posto solo
import { _patchPanelOffset } from './app.js';   // ritiro ponte: funzioni getter/label/props/disc (ex win.*)

// Catalogo immutabile dei tipi di dispositivo. Costante: definita una volta,
// mai riassegnata → esportata come `const` (RITIRO PONTE fase 1, 2026-06-21).
// Resta pubblicata su window.TYPES (expose, in fondo) per i classic script.
export const TYPES = {
    // ── Floor passivi (senza IP) ──────────────────────────────────────────────
    wallport:    { isFloor:true, isPassive:true,  passThrough:'port', name:'Presa a muro',       icon:'fa-ethernet',    ports:1 },
    // ── Floor con interfaccia IP (hasIP:true → appaiono nella discovery) ─────
    printer:     { isFloor:true, isPassive:false, hasIP:true, name:'Stampante di rete',  icon:'fa-print',      ports:1 },
    ap:          { isFloor:true, isPassive:false, hasIP:true, wifiServe:true, name:'Access Point',        icon:'fa-wifi',       ports:1 },
    webcam:      { isFloor:true, isPassive:false, hasIP:true, name:'Webcam/CCTV',         icon:'fa-video',      ports:1 },
    voip:        { isFloor:true, isPassive:false, hasIP:true, passThrough:'port', name:'Telefono VoIP',       icon:'fa-phone',      ports:1 },
    pc:          { isFloor:true, isPassive:false, hasIP:true, name:'PC / Workstation',    icon:'fa-desktop',    ports:1 },
    mobile:      { isFloor:true, isPassive:false, hasIP:true, name:'Smartphone / Tablet', icon:'fa-mobile-screen-button', ports:1, brand:'Apple' },
    iot:         { isFloor:true, isPassive:false, hasIP:true, name:'Dispositivo IoT',     icon:'fa-microchip',  ports:1 },
    tv:          { isFloor:true, isPassive:false, hasIP:true, name:'Smart TV / Media Player', icon:'fa-tv',     ports:1 },
    customfloor: { isFloor:true, isPassive:false, hasIP:true, name:'Endpoint personalizzato', icon:'fa-cube',   ports:1 },
    homelab:     { isFloor:true, isPassive:false, hasIP:true, hostsVms:true, name:'Homelab', icon:'fa-cubes', ports:1 },
    nasdesktop:  { isFloor:true, isPassive:false, hasIP:true, hostsVms:true, name:'NAS (desktop)', icon:'fa-hard-drive', ports:1, brand:'Synology' },
    projector:   { isFloor:true, isPassive:false, hasIP:true, name:'Proiettore',          icon:'fa-chalkboard', ports:1 },
    badgereader: { isFloor:true, isPassive:false, hasIP:true, name:'Lettore badge',       icon:'fa-id-card',    ports:1 },
    doorctrl:    { isFloor:true, isPassive:false, hasIP:true, name:'Door Controller',     icon:'fa-door-open',  ports:1 },
    // ── Floor passivi strutturali (catena elettrica) ─────────────────────────
    panelboard:  { isFloor:true, isPassive:true,  name:'Quadro elettrico',    icon:'fa-bolt',       ports:0 },
    // ── Rack passivi senza IP ─────────────────────────────────────────────────
    patchpanel:  { isRack:true,  isPassive:true,  passThrough:'port', name:'Patch Panel',        icon:'fa-grip',          sizeU:2, ports:24, brand:'CommScope', patchLike:true },
    // Cassetto ottico: pannello di terminazione in FIBRA, estraibile, da 19" a 1U. Ogni porta e' un
    // adattatore (un LC duplex porta due fibre), quindi 24 porte = 48 fibre. Passivo e senza marca di default.
    fiberdrawer: { isRack:true,  isPassive:true,  passThrough:'port', name:'Cassetto ottico',    icon:'fa-inbox',         sizeU:1, ports:24, brand:'', patchLike:true },
    blankpanel:  { isRack:true,  isPassive:true,  name:'Pannello vuoto',     icon:'fa-table-cells-large', sizeU:1, ports:0,  brand:''          },
    cablemanager:{ isRack:true,  isPassive:true,  name:'Passacavo',          icon:'fa-grip-lines',    sizeU:1, ports:0,  brand:''          },
    // Ripiano: passivo; sopra ci stanno apparati che restano nodi della planimetria (lib/shelf.js).
    // Elemento passivo generico: tutto cio' che sta in un rack senza corrente ne' indirizzo e non ha un tipo suo (una griglia di ventilazione, uno splitter,
    // un organizzatore, un pannello su misura). Nome, altezza in U e categoria li dichiara chi lo mette; porte 0 (si possono aggiungere dal pannello).
    custompassive:{ isRack:true, isPassive:true,  name:'Elemento passivo generico', icon:'fa-box',      sizeU:1, ports:0,  brand:''          },
    shelf:       { isRack:true,  isPassive:true,  name:'Ripiano',            icon:'fa-minus',         sizeU:1, ports:0,  brand:''          },
    // ── Rack attivi ───────────────────────────────────────────────────────────
    // ⚠️ Su questi l'indirizzo IP e' IMPLICITO e il flag `hasIP` NON c'e': marca
    // solo i tipi NON attivi che possono comunque avere un IP (UPS/PDU/ATS/media
    // converter + endpoint di pavimento). Chi deve sapere "puo' avere un IP?"
    // scrive quindi `def.isActive || def.hasIP` — il solo `hasIP` esclude tutta
    // l'infrastruttura (bug trovato il 2026-07-23 in lib/subbar-stats.js).
    //
    // ⚠️ `hostsVms` NON vuol dire «questo è un hypervisor»: vuol dire «questo SA
    // ospitare macchine virtuali». È una cosa che un apparato FA, non una cosa
    // che È — uno storage Synology/QNAP le ospita con un pacchetto (Virtual
    // Machine Manager, Virtualization Station) e resta uno storage; un server con
    // Proxmox resta un server. Per questo il flag sta anche su server/nas/
    // nasdesktop, e il TIPO di un apparato non va MAI riscritto per fare posto
    // alle sue VM (l'import lo faceva: vedi lib/dcim-map.js).
    // ⚠️ Chi deve sapere «questo nodo ospita VM davvero?» guarda il DATO
    // (`node.vms`), non questo flag: il flag dice solo a chi il pannello lo offre.
    switch:      { isRack:true,  isActive:true,   mgmtEligible:true, stackEligible:true, name:'Switch',             icon:'fa-network-wired',   sizeU:1, ports:24, brand:'Cisco'     },
    router:      { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, wifiServe:true, name:'Router',             icon:'fa-route',           sizeU:1, ports:8,  brand:'Juniper'   },
    firewall:    { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, wifiServe:true, name:'Firewall',           icon:'fa-shield-halved',   sizeU:1, ports:4,  brand:'Fortinet'  },
    server:      { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, hostsVms:true, name:'Server',             icon:'fa-server',          sizeU:2, ports:4,  brand:'Dell EMC'  },
    hypervisor:  { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, hostsVms:true, name:'Hypervisor', icon:'fa-layer-group', sizeU:2, ports:4, brand:'VMware' },
    nas:         { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, hostsVms:true, name:'Storage (SAN / RAID)', icon:'fa-database',       sizeU:2, ports:4,  brand:'Synology'  },
    kvm:         { isRack:true,  isActive:true,   mgmtEligible:true, name:'KVM Switch',         icon:'fa-keyboard',        sizeU:1, ports:8,  brand:'ATEN'      },
    pbx:         { isRack:true,  isActive:true,   mgmtEligible:true, name:'Centralino VoIP',    icon:'fa-phone-volume',    sizeU:1, ports:4,  brand:'Sangoma'   },
    consolesvr:  { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, name:'Console Server',     icon:'fa-terminal',        sizeU:1, ports:8,  brand:'Opengear'  },
    wlanctrl:    { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true,                 name:'WLAN Controller',    icon:'fa-tower-broadcast', sizeU:1, ports:4,  brand:'Cisco'     },
    nvr:         { isRack:true,  isActive:true,   mgmtEligible:true, name:'NVR / Videosorveglianza', icon:'fa-record-vinyl', sizeU:2, ports:16, brand:'Hikvision' },
    sdwan:       { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, wifiServe:true, name:'SD-WAN Edge',        icon:'fa-cloud-bolt',      sizeU:1, ports:8,  brand:'Meraki'    },
    vpncon:      { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, name:'VPN Concentrator',   icon:'fa-user-shield',     sizeU:1, ports:4,  brand:'Cisco'     },
    customrack:  { isRack:true,  isActive:true,   mgmtEligible:true, name:'Dispositivo rack generico', icon:'fa-cube',     sizeU:1, ports:1, brand:''     },
    // ── Rack passivi MA con possibile interfaccia IP ──────────────────────────
    ups:         { isRack:true,  isPassive:true,  hasIP:true, name:'UPS',            icon:'fa-car-battery', sizeU:2, ports:1, brand:'APC'  },
    pdu:         { isRack:true,  isPassive:true,  hasIP:true, mgmtEligible:true, name:'PDU',            icon:'fa-plug',        sizeU:1, ports:1, brand:'APC'  },
    ats:         { isRack:true,  isPassive:true,  hasIP:true, name:'ATS — Transfer Switch', icon:'fa-shuffle', sizeU:1, ports:1, brand:'APC' },
    mediaconv:   { isRack:true,  isPassive:true,  hasIP:true, passThrough:'device', name:'Media Converter', icon:'fa-right-left', sizeU:1, ports:2, brand:'Moxa' },
    // ── Strutturale ───────────────────────────────────────────────────────────
    // Due contenitori disegnati, uno dentro l'altro: PIANO ⊃ STANZA ⊃ apparati.
    //
    // ⚠️ **L'id è `storey`, non `floor`, e non è pedanteria.** In questo catalogo
    // `isFloor` vuol già dire «sta sulla planimetria invece che in un rack»
    // (`placement:'floor'`), e un tipo che si chiamasse `floor` avrebbe reso
    // `TYPES.floor.isFloor` una frase che non si può leggere. È la famiglia di
    // difetti di «uplink», che qui è già costata una giornata: una parola per due
    // concetti non la vede nessun cancello.
    // ⚠️ E resta separato dal MULTIPIANO disegnato il 28/08, che è un'altra cosa:
    // là un piano è una TELA con la sua piantina (`state.floors[]`), qui è un
    // rettangolo sul foglio. Coesistono, ma la parola sarà la stessa: quando il
    // multipiano arriverà, quello si chiamerà «piantina» o «livello».
    //
    // Le proprietà sono ESATTAMENTE quelle della stanza — stesso comportamento di
    // trascinamento, ridimensionamento, blocco, colore, opacità — perché è la
    // stessa cosa a una scala più grande, e due definizioni divergerebbero.
    storey:      { isFloor:true, isPassive:false, name:'Piano', icon:'fa-layer-group',   isStructural:true, defaultColor:'#111a22' },
    room:        { isFloor:true, isPassive:false, name:'Stanza', icon:'fa-vector-square', isStructural:true, defaultColor:'#16212b' }
};

const NODE_ID_PREFIX = {
    storey: 'pi',
    room: 'r',
    wallport: 'wp',
    ap: 'ap',
    webcam: 'cam',
    printer: 'prn',
    voip: 'tel',
    badgereader: 'br',
    doorctrl: 'door',
    panelboard: 'qel',
    pc: 'pc',
    mobile: 'mob',
    iot: 'iot',
    projector: 'prj',
    tv: 'tv',
    customfloor: 'ep',
    homelab: 'lab',
    nasdesktop: 'nasd',
    patchpanel: 'pp',
    fiberdrawer: 'fd',
    blankpanel: 'bp',
    cablemanager: 'cm',
    custompassive: 'pas',
    shelf: 'shf',
    switch: 'sw',
    router: 'rt',
    firewall: 'fw',
    server: 'srv',
    hypervisor: 'hv',
    nas: 'nas',
    kvm: 'kvm',
    ups: 'ups',
    pdu: 'pdu',
    ats: 'ats',
    pbx: 'pbx',
    consolesvr: 'con',
    wlanctrl: 'wlc',
    nvr: 'nvr',
    sdwan: 'sdw',
    vpncon: 'vpn',
    customrack: 'dev',
    mediaconv: 'mc',
};

const FIXED_RACK_LABELS = {
    blankpanel: 'Pannello vuoto',
    cablemanager: 'Passacavo',
    shelf: 'Ripiano',
};

export function _fixedRackLabel(type){
    return FIXED_RACK_LABELS[type] || '';
}

const NODE_SPEC_FIELDS = new Set([
    'ppMedia','ppCopperCat','ppCopperShield','ppFiberConnector','ppFiberMode','ppFiberPortUnit','fdSlots',
    'ssid','band','wifiStd','channel24','channel5','apController','powerType','mgmtVlan','mountType','installHeight','coverageRadius',
    'lens','coverageZone','recorder','installStatus','irEnabled','audioEnabled',
    'printProto','vlanPrint','colorPrint','duplexPrint',
    'extension','voipProto','pbxHost','audioCodec','voiceVlan',
    'zone','readerType','readerProto','accessController','vlanAccess',
    'assignedUser','osType','vlanPc',
    'iotType','iotProto','iotBroker','vlanIot',
    'lumens','projCtrl','vlanProj',
    'pbxTrunk','pstnGateway','pbxExtensions','pbxTrunkLines','pbxSoftware',
    'oobIp','serialPorts','serialBaud','accessSsh','accessHttps','accessTelnet',
    'apManaged','apCapacity','wlcLicenses','wlcPlatform',
    'fiberType','fiberConnector','linkSpeed','wavelength','fiberMaxKm',
    'nvrPlatform','nvrChannels','nvrChannelsUsed','nvrStorageTb','nvrRetentionDays','nvrCodec','vlanCctv',
    'sdwanPlatform','sdwanUplinks','sdwanThroughputMbps','sdwanMode','sdwanController',
    'vpnPlatform','vpnMode','vpnProtoIpsec','vpnProtoSsl','vpnProtoWg','vpnProtoL2tp','vpnMaxSessions','vpnLicenses',
    'doorPlatform','doorCount','doorReader','poe','vlanAcl',
    'panelPhase','panelCurrent','panelModules','panelUpstream','panelHasRcd','panelHasSpd','panelFeedsUps','panelNotes',
    'tvUsage','screenSize','tvOs','vlanTv',
    'customCategory','vlanCustom',
    'swMgmt','swLayer','swRole','swPoeBudgetW',
    'rtRole','rtWanType','rtRoutingProtos','rtAsn',
    'fwDeployMode','fwHa','fwThroughputMbps','fwServices',
    'srvRole','srvCpu','srvRamGb','srvOs','srvStorageTb',
    'hvPlatform','hvCluster','hvManager','hvCpuSockets','hvCores','hvRamGb','hvStorageTb',
    'nasType','nasCapacityTb','nasRaid','nasProtocols','nasPlatform',
    'kvmType','kvmMaxRes','kvmConnectedServers','kvmRemoteAccess',
    'upsTopology','upsVa','upsW','upsAutonomyMin','upsHotSwap',
    'pduType','pduPhase','pduCurrentA','pduOutletCount','pduMgmtMode','pduEthernetPorts','pduSerialPorts','pduSensorPorts','pduUsbPorts','pduExpansionPorts',
    'atsSourcePref','atsInputV','atsCurrentA','atsOutletCount',
    'stackId','stackMemberId','stackRole',
    'haPeer','haGroupId','haRole','haMode','haSync',
]);

function _isNodeSpecField(key){
    return NODE_SPEC_FIELDS.has(String(key || ''));
}

export function _ensureNodeSpec(node){
    if(!node || typeof node !== 'object') return {};
    if(!node.spec || typeof node.spec !== 'object' || Array.isArray(node.spec)) node.spec = {};
    return node.spec;
}

function _compactNodeSpec(node){
    if(!node || typeof node !== 'object') return;
    const spec = _ensureNodeSpec(node);
    for(const key of NODE_SPEC_FIELDS){
        if(node[key] === undefined) continue;
        if(spec[key] === undefined) spec[key] = node[key];
        delete node[key];
    }
    if(!Object.keys(spec).length) delete node.spec;
}

export function _nodeSpecView(node){
    if(!node || typeof node !== 'object') return node;
    return new Proxy(node, {
        get(target, prop, receiver){
            if(prop === '__raw') return target;
            if(typeof prop === 'string' && prop !== 'spec' && target.spec && Object.prototype.hasOwnProperty.call(target.spec, prop)){
                return target.spec[prop];
            }
            return Reflect.get(target, prop, receiver);
        },
        has(target, prop){
            if(typeof prop === 'string' && prop !== 'spec' && target.spec && Object.prototype.hasOwnProperty.call(target.spec, prop)) return true;
            return Reflect.has(target, prop);
        }
    });
}

// Wrapper underscore-prefixed: la logica vive in lib/frontpanel.js
// (caricato come UMD-lite, espone `win.frontPanelState` come globale su window).
// Qui aggiungiamo solo il lookup TYPES-specifico per `mgmtEligible` perche' la
// lib resta pura e non conosce il catalogo TYPES.
export function _frontPanelState(node, portCount){
    const mgmtEligible = !!(node && TYPES[node.type] && TYPES[node.type].mgmtEligible);
    return win.frontPanelState(node, portCount, mgmtEligible);
}

export function _frontPanelSfpPorts(node, portCount){
    // Include porte di ENTRAMBI i blocchi SFP (sfp1 + sfp2) come array piatto.
    // Usato dal data-port row filter per escluderle dal grid principale.
    const mgmtEligible = !!(node && TYPES[node.type] && TYPES[node.type].mgmtEligible);
    const groups = win.frontPanelSfpGroups(node, portCount, mgmtEligible);
    const out = [];
    for(const g of groups) out.push(...g.ports);
    return out;
}
export function _frontPanelSfpGroups(node, portCount){
    const mgmtEligible = !!(node && TYPES[node.type] && TYPES[node.type].mgmtEligible);
    return win.frontPanelSfpGroups(node, portCount, mgmtEligible);
}

export function _frontPanelSharedSlots(node, portCount){
    return (_frontPanelState(node, portCount).sharedMediaSlots || []).map(item => item.slot);
}

// La porta ha un ALLOGGIAMENTO per un modulo (SFP, SFP+, QSFP…) o e' una combo, e quindi puo' dichiarare cosa c'e' dentro?
// Telaio modulare: lo dice la scheda; apparato fisso: la porta SFP/uplink del frontale o la combo. Un apparato PASSIVO (patch panel, presa,
// cassetto ottico, UPS, PDU) non ha moduli: li' non si chiede — salvo il media converter (`passThrough:'device'`), che un alloggiamento SFP ce l'ha davvero.
export function _portIsCage(node, portNum, portCount){
    const T = node && TYPES[node.type];
    if(!node || (T && T.isPassive && T.passThrough !== 'device')) return false;
    const n = Number(portNum);
    if(!Number.isInteger(n) || n < 1) return false;
    const ch = normalizeChassis(node);
    return isCagePort(ch ? portMedia(ch, n) : null, _frontPanelIsUplink(node, n, portCount), _frontPanelSharedSlots(node, portCount).includes(n));
}

// Le file di SLOT di un cassetto ottico (una per U, 24 slot a fila, dall'alto; ogni slot = { key, plan, ports }), o
// `null` se non si disegnano slot e vale il frontale generico. Un solo posto che lo decide: lo chiamano sia le righe
// del frontale sia il render. Il cassetto e' uniforme o composto (un modulo per slot): lo dice la lib.
export function _fiberSlotRows(node, portCount){
    if(!node || node.type !== 'fiberdrawer') return null;
    const fp = _frontPanelState(node, portCount);
    const sU = node.sizeU !== undefined ? node.sizeU : (TYPES.fiberdrawer && TYPES.fiberdrawer.sizeU);
    return fiberDrawerRows(node, fp.portCount, fp.baseLayout, sU);
}

export function _frontPanelRows(node, portCount){
    const fp = _frontPanelState(node, portCount);
    const pc = fp.portCount;
    // Il cassetto ottico: i numeri di porta di ogni fila di slot (le lastre cieche non ne hanno). Prima del
    // controllo sulle porte: un cassetto composto di sole lastre ha 0 porte ma ha slot.
    const slotRows = _fiberSlotRows(node, portCount);
    if(slotRows) return slotRows.map(row => row.flatMap(s => s.ports));
    if(pc <= 0) return [];
    const sfpPorts = new Set(_frontPanelSfpPorts(node, portCount));
    const list = Array.from({ length:pc }, (_, idx) => idx + 1).filter(i => !sfpPorts.has(i));
    if(fp.baseLayout === 'linear') return [list];
    if(fp.baseLayout === 'sequential'){
        const split = Math.ceil(list.length / 2);
        const top = list.slice(0, split);
        const bottom = list.slice(split);
        return fp.numberTop ? [top, bottom] : [bottom, top];
    }
    if(fp.baseLayout === 'alternating'){
        const odd = list.filter(i => i % 2 === 1);
        const even = list.filter(i => i % 2 === 0);
        return fp.oddTop ? [odd, even] : [even, odd];
    }
    // auto: switch con >8 porte usano 2 righe alternate dispari-sopra
    // (comportamento storico standard pannello switch). <=8 porte: 1 riga.
    if(list.length > 8){
        return [
            list.filter(i => i % 2 === 1),
            list.filter(i => i % 2 === 0),
        ];
    }
    return [list];
}

export function _frontPanelIsUplink(node, portNum, portCount){
    return _frontPanelSfpPorts(node, portCount).includes(portNum);
}

export function _frontPanelPortLabel(node, portNum, portCount){
    // Delega a win.frontPanelPortLabel (lib/frontpanel.js) che gestisce la
    // numerazione SFP custom (sfpStartNum + sfpPrefix). Aggiungiamo il
    // lookup mgmtEligible da TYPES come per _frontPanelState.
    const mgmtEligible = !!(node && TYPES[node.type] && TYPES[node.type].mgmtEligible);
    // Patch panel: applica l'offset di numerazione progressiva (catena
    // ppContinueFrom / startNum manuale). _patchPanelOffset vive in app.js e
    // conosce lo state globale; la logica di calcolo e' pura (panelNumberOffset).
    if(isPatchLike(node) && typeof _patchPanelOffset==='function'){
        const off = _patchPanelOffset(node);
        const num = parseInt(portNum, 10);
        if(off && Number.isFinite(num) && String(num)===String(portNum)) return String(num + off);
    }
    return win.frontPanelPortLabel(node, portNum, portCount, mgmtEligible);
}

// Nome localizzato di un tipo device. Chiave i18n `type.<k>`; se manca (o senza
// bridge in Node) ripiega sul nome del catalogo (TYPES[k].name, italiano).
// Usa `t` dal bridge (NON win.t) → non fa crescere il ratchet del ponte.
// Punto unico: ogni resa UI del nome-tipo deve passare di qui (no TYPES[x].name nudo).
/**
 * Questo apparato CLASSIFICA le VLAN?
 *
 * È la domanda che fanno gli apparati veri quando si passano i frame: un frame
 * viaggia con la sua identità finché una porta VLAN-aware non lo RICLASSIFICA
 * (ingresso 802.1Q: senza tag ⇒ prende il PVID della porta). Chi classifica
 * decide la VLAN del proprio cavo; chi non classifica lascia passare.
 *
 * Due condizioni, e servono entrambe:
 *   • il tipo è ATTIVO — un patch panel o una presa non hanno mai classificato;
 *   • non è uno switch dichiarato NON GESTITO — un bridge 802.1D puro commuta
 *     sul MAC, non ha tabella VLAN, non aggiunge né toglie tag. La VLAN di tutto
 *     ciò che gli sta appeso la decide la porta VLAN-aware al suo bordo.
 *
 * ⚠️ Solo `unmanaged`: uno **smart-managed** le VLAN ce l'ha (interfaccia web,
 * 802.1Q), quindi classifica come un managed.
 * ⚠️ E si DICHIARA, non si deduce: uno switch gestito che non abbiamo mai
 * interrogato è indistinguibile da uno non gestito, e dedurlo vorrebbe dire far
 * passare una VLAN attraverso un apparato che invece le separa. Il campo
 * (`swMgmt`, pannello Switch) esisteva già e non lo leggeva nessuno.
 *
 * Una definizione sola: la leggono il colore del cavo, la propagazione e la
 * VLAN efficace della porta — che se la componevano ciascuno per conto proprio.
 * @param {any} node
 * @returns {boolean}
 */
export function isVlanAware(node){
    if(!node) return false;
    if(!TYPES[node.type]?.isActive) return false;
    return node.swMgmt !== 'unmanaged';
}

/**
 * I frame passano da una porta all'altra DENTRO questo apparato?
 * Vale per i trasparenti dichiarati tali dal catalogo (`passThrough:'device'`,
 * il media converter) e per uno switch non gestito, il cui interno è un dominio
 * di broadcast solo: quello che entra da una presa esce da tutte le altre.
 * @param {any} node
 * @returns {boolean}
 */
export function bridgesOwnPorts(node){
    if(!node) return false;
    return TYPES[node.type]?.passThrough === 'device' || node.swMgmt === 'unmanaged';
}

// La famiglia dei PANNELLI PASSIVI pass-through (patch panel, cassetto ottico): ogni porta e' una tappa del cavo, niente IP/MAC/SNMP/SFP,
// numerazione in serie fra pannelli, nome delle prese nelle descrizioni di porta. Una definizione sola, nel catalogo (`patchLike`): i confronti
// col nome del tipo sparsi nel codice erano il modo in cui un tipo nuovo restava fuori da tutto. Accetta un tipo o un nodo.
export function isPatchLike(x){
    const k = x && typeof x === 'object' ? x.type : x;
    return !!(typeof k === 'string' && TYPES[k] && TYPES[k].patchLike);
}

export function typeName(k){
    const key = 'type.' + k;
    const s = t(key);
    return (s === key) ? ((TYPES[k] && TYPES[k].name) || k) : s;
}
// Etichetta BREVE del tipo, per gli spazi stretti (nodo di planimetria ~60px).
// Esiste solo per i tipi il cui nome di catalogo e' prosa senza separatore
// ("Dispositivo IoT" → "IoT"): dove manca si ricade sul nome lungo, che il
// chiamante accorcia comunque al primo separatore (lib/node-label.js).
export function typeShort(k){
    const key = 'type.short.' + k;
    const s = t(key);
    return (s === key) ? typeName(k) : s;
}

expose({
    TYPES, typeName, typeShort,
    isVlanAware, bridgesOwnPorts,
    NODE_ID_PREFIX,
    _fixedRackLabel, _isNodeSpecField, _ensureNodeSpec, _compactNodeSpec, _nodeSpecView,
    _frontPanelState, _frontPanelSfpPorts, _frontPanelSfpGroups,
    _frontPanelRows, _frontPanelIsUplink, _frontPanelSharedSlots, _frontPanelPortLabel, isPatchLike, _portIsCage,
});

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
import { TYPES } from '../lib/type-catalog.js';   // i DATI del catalogo stanno in lib/ (il server li legge per il giro automatico); qui restano le funzioni con t() e il pannello frontale

// Il catalogo dei tipi (dati) sta in lib/type-catalog.js: lo riesportiamo, cosi' chi importa `TYPES` da questo modulo non cambia.
// Resta pubblicato su window.TYPES (expose, in fondo) per i classic script.
export { TYPES };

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

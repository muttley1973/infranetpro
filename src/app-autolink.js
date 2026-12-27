// ============================================================
// AUTO-LINK + DISCOVERY ENGINE FRONTEND
// Discovery multi-layer trasparente: LLDP/CDP/FDB/ARP, shared segment,
// refresh FDB/inventario, auto-link endpoint, Direct Connection Theorem.
// Migrato a modulo ESM (src/) — globali legacy via win.*.
// Le funzioni del segmento condiviso vivono in app-shared-segment.js (lette via win).
// ============================================================
import { win, expose, t } from './_bridge.js';
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { uid } from './app-util.js';
import { fillFromRead } from '../lib/field-provenance.js';   // la regola: chi scrive per conto di una lettura ne registra la provenienza
import { answeredByHaPartner } from '../lib/ha-failover.js';   // la lettura fatta a un indirizzo di cluster e' di un'ALTRA unita'? Allora non e' di questo nodo
import { dropMaterialized } from '../lib/neighbor-type.js';   // i vicini da cui il Sync ha appena creato il nodo non restano «non agganciati» nel riepilogo
import { nodeById, markDirty, getNodeByPortId, getPortNodeId, renderCables, _showToast, _invalidateIdx, _createLinkRecord, pushHistory, logAudit, getNodeDisplayName, getWallPortLabel } from './app.js';   // ritiro ponte: funzioni del nucleo (ex win.*)
import { renderAll } from './app-render-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { TYPES, isPatchLike } from './app-types.js';   // ritiro ponte fase 1: catalogo tipi (ex TYPES)
import { _findPortByIfName } from './app-topology-discover.js';
import { portNumLabel } from './app-ports.js';   // ritiro ponte: funzioni topo/discovery/vlan/snmp (ex win.*)
import { applyPollResult, postSnmpRead } from './app-snmp.js';   // ritiro ponte: coda funzioni A (batch 2/2) (ex win.*)
import { _vlansToRangeStr } from './app-vlan-autopoll.js';   // ritiro ponte: coda funzioni A (batch 2/2) (ex win.*)
import { materializeTopologyNodes } from './app-topology-rebuild.js';   // materializza i nodi mancanti (gateway annunciato + switch inferito) col poll già raccolto
import { pickBestIp6, canonicalizeIpv6 } from '../lib/ipv6.js';   // ND discovery: scelta ip6 rappresentativo (bundlato ESM, come app.js — NON un globale su window)
import { collectWirelessClients, resolveClientAssoc } from '../lib/wifi-assoc.js';   // Layer 4c: associazioni wireless da FDB (L2) + vicini ARP/ND su radio (L3)
import { radioPid, setRadioCount, apSsidList } from '../lib/radio.js';   // Layer 4c: pid/gestione radio + BSS serviti (import ESM → niente crescita del ponte win.*)
import { pairSig, supersededNeighborLinks } from '../lib/correlate.js';   // Layer 4c: firma-coppia canonica (stesso formato di _pairSig usato per rejectedAutoLinks)
import { farEnds } from '../lib/floor-tip.js';   // l'altro capo dei cavi, attraverso patch panel e prese (pura)
import { _normMacKey } from '../lib/netnames.js';   // Layer 4c: normalizzazione MAC (stessa del resto del motore)
import { pduManagementPortCount } from '../lib/pdu-layout.js';
import { directConnectionPairs } from '../lib/direct-connection.js';   // Layer 5: Direct Connection Theorem (pura, bundle-only)
import { endpointAttachDecision, walkRun, outletBehind, outletVerdict, outletFinding } from '../lib/endpoint-attach.js';
import { portDescription, parsePortDescription, documentJacks, matchJacks, jackKey } from '../lib/port-descriptions.js';
import { roomAtPoint } from '../lib/declaration-writeback.js';
import { persistAuditEntries } from './app-history.js';
import { _linkTouchesPort, _linkAdjacentPorts } from '../lib/link-model.js';
import { candidateOnEndpoint, settleEndpointCables, isInferredEndpointLink } from '../lib/endpoint-cable.js';   // un endpoint a UNA porta ha UN cavo (pura)   // Layer 4: cosa fare di un endpoint foglia (pura, bundle-only)
import { hasSnmpTarget, snmpTargetHost } from '../lib/snmp-target.js';   // «si interroga con SNMP?» e «a quale indirizzo?»: la definizione sta in un posto solo
// ============================================================
// AUTO-LINK DISCOVERY — algoritmo multi-layer trasparente
//
// Livelli di confidenza (GAP scoring multi-source):
//   Layer 1 — LLDP (802.1AB)          0.97  → auto-crea
//   Layer 2 — CDP (Cisco)             0.90  → auto-crea
//   Layer 3 — MAC FDB cross-switch    graduata per MAC sulla porta:
//             1 MAC → 0.85 (auto-crea) · 2 MAC → 0.80 (auto-crea)
//             3-4 MAC → 0.68 (solo log) · >4 MAC → NESSUN candidato
//             (porta shared-segment: workflow "Segmento L2" dedicato)
//   GAP 1 — fusione: stessa coppia da LLDP/CDP + FDB indipendente →
//           conf +0.02, protocol 'LLDP+MAC'/'CDP+MAC' (resta "Scoperto")
//   GAP 2 — cross-check: FDB + ifPhysAddress remota + ARP concordi →
//           conf +0.05 (cap 0.93), protocol 'MAC+ARP' (resta "Inferito")
//
// Soglia auto-creazione: 0.80
// I cavi creati automaticamente vengono marcati {autoLinked, confidence, protocol}
// e possono essere modificati o eliminati manualmente come qualsiasi altro cavo.
// ============================================================

/**
 * Cerca nel progetto un nodo che corrisponda all'hostname/IP fornito.
 * Strategia a cascata (case-insensitive):
 *  1. Exact match su n.hostname
 *  2. Exact match su n.name
 *  3. Short-name match — ignora dominio ("router.example.lan" → "router")
 *  4. IP match su n.ip o n.integration.host
 */
function _matchNodeByIdent(hostname, ip){
    if(!hostname && !ip) return null;
    const h  = (hostname||'').toLowerCase().trim();
    const sH = h.split('.')[0];
    const ip4= (ip||'').trim();

    // Singolo passo su store.state.nodes (era 4 find() sequenziali).
    // Priorità: exact hostname > exact name > short-name > IP.
    // I match a priorità bassa vengono salvati e restituiti solo se non si trova niente di meglio.
    let byShortName = null, shortAmbiguous = false, byIp = null;
    for(const x of store.state.nodes){
        const nh = (x.hostname||'').toLowerCase();
        const nn = (x.name||'').toLowerCase();
        if(h && nh === h) return x;                          // P1 exact hostname
        if(h && nn === h) return x;                          // P2 exact name
        if(sH && (nh.split('.')[0]===sH || nn.split('.')[0]===sH)){
            if(!byShortName) byShortName = x;                // P3 short name
            else if(x !== byShortName) shortAmbiguous = true; // ≥2 nodi stesso short-name
        }
        if(ip4 && !byIp &&
           ((x.ip||'').trim()===ip4 || (x.integration?.host||'').trim()===ip4))
            byIp = x;                                        // P4 IP match
    }
    // Short-name ambiguo (es. "gw" con gw.siteA E gw.siteB): nessun aggancio è
    // meglio del primo dell'array a confidenza LLDP (gemello di lib/correlate.js).
    return (shortAmbiguous ? null : byShortName) || byIp || null;
}

// Miscablaggio per-porta (spec Proof-State §4.3): confronta il VICINO OSSERVATO
// (LLDP/CDP dal neighbor cache) col capo DICHIARATO di ogni cavo e scrive
// `l.miscabled` sui cavi contraddetti (lo PULISCE sugli altri). La decisione onesta
// — silenzio ≠ contraddizione, vicino ignoto/ambiguo → skip, capo PASSIVO → skip
// (l'LLDP transita i patch panel) — vive nella lib pura `detectMiscabling`; qui solo
// la risoluzione vicino→nodeId (glue, riusa i resolver già in scope). Chiamata dalla
// Verifica (dopo pollAllSNMP che riempie la cache). Ritorna quanti ne ha marcati.
export function reconcileMiscabling(){
    const links = store.state.links || [];
    if(typeof detectMiscabling !== 'function') return 0;
    const cache = store._topoNeighborsCache || {};
    // observedByPort: pid locale → id del nodo NOTO visto come vicino; una porta con
    // ≥2 vicini DISTINTI (LAG/hub) è ambigua ed esclusa.
    const observedByPort = {}, ambiguous = new Set();
    for(const localNodeId in cache){
        const entry = cache[localNodeId];
        for(const nb of ((entry && entry.neighbors) || [])){
            if(!nb || !nb.localPort) continue;
            const lp = _findPortByIfName(localNodeId, nb.localPort);
            if(!lp || ambiguous.has(lp)) continue;
            const rem = _matchNodeByIdent(nb.remoteDevice, nb.remoteIP);
            if(!rem || !rem.id) continue;                       // vicino non risolto a nodo noto → skip
            if(observedByPort[lp] && observedByPort[lp] !== rem.id){
                delete observedByPort[lp]; ambiguous.add(lp); continue;   // 2 vicini distinti → ambiguo
            }
            observedByPort[lp] = rem.id;
        }
    }
    const ownerByPort = {};
    for(const l of links){
        if(l && l.src) ownerByPort[l.src] = getPortNodeId(l.src);
        if(l && l.dst) ownerByPort[l.dst] = getPortNodeId(l.dst);
    }
    const activeNodes = new Set((store.state.nodes || [])
        .filter(n => n && TYPES[n.type] && TYPES[n.type].isActive).map(n => n.id));
    const mism = detectMiscabling(links, observedByPort, ownerByPort, activeNodes);
    let n = 0;
    for(const l of links){
        if(!l || l.id == null) continue;
        if(mism[l.id]){ l.miscabled = mism[l.id]; n++; }
        else if(l.miscabled) delete l.miscabled;
    }
    return n;
}

// Endpoint foglia auto-collegabile via MAC table:
//  - ha un indirizzo IP/MAC (hasIP)
//  - NON è infrastruttura di switching/instradamento (!isActive)
//  - ha porta SINGOLA (ports===1) → collegabile a `${id}-1`
// Include: printer/AP/PC/webcam/voip/iot/tv/projector/badgereader (floor)
//          + UPS/PDU managed (rack, porta di management).
// Esclude: switch/router/server/nas… (isActive), media converter (2 porte,
//          dispositivo di passaggio), patch panel/prese (no IP).
export function _isLeafEndpoint(type, node){
    const d = TYPES[type];
    if(type === 'pdu' && node && pduManagementPortCount(node) <= 0) return false;
    return !!(d && d.hasIP && !d.isActive && (d.ports === 1));
}

// La porta di un apparato a UNA porta che non fa da passante (telecamera, TV, stampante, PC, AP…): su quella porta c'e' UN cavo solo. Un telefono con
// il PC dietro ne ha due per costruzione (`passThrough`) e non e' "a una porta". '' se non lo e'.
function _singleCablePid(pid){
    const n = nodeById(getPortNodeId(pid));
    if(!n || !_isLeafEndpoint(n.type, n) || TYPES[n.type].passThrough) return '';
    const pc = n.ports !== undefined ? n.ports : TYPES[n.type].ports;
    return pc === 1 && pid === `${n.id}-1` ? pid : '';
}
// Su quale porta-endpoint sta questo cavo? Solo se UN capo e' un endpoint a una porta e l'altro no (un cavo fra due endpoint non e' una deduzione da una FDB).
function _endpointPidOf(l){
    const a = _singleCablePid(l && l.src), b = _singleCablePid(l && l.dst);
    return a && !b ? a : (b && !a ? b : '');
}

/**
 * Sistema i cavi in piu' sugli endpoint a una porta (v. lib/endpoint-cable.js): muta `store.state.links`, ritorna i cavi tolti. `fresh` = i cavi che il
 * Sync in corso ha scritto o riletto (a pari grado battono gli altri). Usata dal Sync e, per i progetti che il difetto l'hanno gia', all'apertura.
 */
export function settleEndpointCablesNow(fresh){
    const r = settleEndpointCables(store.state.links, _endpointPidOf, { fresh });
    if(r.removed.length){ store.state.links = r.links; _invalidateIdx(); }
    return r.removed;
}

// Da `fromPid`, passando SOLO per elementi passivi che fanno proseguire il filo (patch panel, presa, cassetto), si arriva al nodo `nodeId`?
// Il giro e' quello della scheda in planimetria (lib/floor-tip.js); si parte dai passivi accanto, cosi' un cavo DIRETTO non conta come tracciato.
function _reachesThroughPassives(fromPid, nodeId){
    const passes = n => !!(n && TYPES[n.type]?.isPassive && TYPES[n.type]?.passThrough === 'port');
    const linksForPort = p => store.state.links.filter(l => _linkTouchesPort(l, p));
    const firstHops = linksForPort(fromPid).flatMap(l => _linkAdjacentPorts(l, fromPid)).filter(p => passes(getNodeByPortId(p)));
    return farEnds(firstHops, { linksForPort, adjacent: _linkAdjacentPorts, nodeOfPort: getNodeByPortId, isPassive: passes }, getPortNodeId(fromPid))
        .some(e => e.node.id === nodeId);
}

// Le due porte di un candidato sono gia' unite da un tracciato disegnato? L'affermazione e' «questa porta di apparato arriva a quel dispositivo»,
// quindi si parte dal capo di RETE (non dall'endpoint foglia): una porta switch senza tracciato resta libera di ricevere il suo cavo.
function _joinedByPassiveRun(a, b){
    const isLeaf = pid => { const n = getNodeByPortId(pid); return !!n && _isLeafEndpoint(n.type, n); };
    const fromNetwork = [[a, b], [b, a]].filter(([from]) => !isLeaf(from));
    return (fromNetwork.length ? fromNetwork : [[a, b]]).some(([from, to]) => _reachesThroughPassives(from, getPortNodeId(to)));
}

// Cronologia discovery: il cuore PURO (sfoltimento aging+cap e normalizzazione
// VLAN-per-MAC, con le costanti DISCOVERY_HISTORY_MAX/MAX_AGE_DAYS) vive in
// lib/discovery-history.js → letto dal ponte (win.pruneDiscoveryHistory /
// win.normalizeFdbVlan / win.DISCOVERY_HISTORY_MAX). Qui restano solo i wrapper
// che toccano lo stato (state.discoveryHistory).
export function _ensureDiscoveryHistory(){
    if(!store.state.discoveryHistory) store.state.discoveryHistory = { observations:[] };
    if(!Array.isArray(store.state.discoveryHistory.observations)) store.state.discoveryHistory.observations = [];
    return store.state.discoveryHistory.observations;
}

export function _recordDiscoveryObservation(obs){
    const mac = win._normMacKey(obs?.mac);
    const ip  = String(obs?.ip || '').trim();
    if(!mac && !ip) return false;
    const list = _ensureDiscoveryHistory();
    const now = new Date().toISOString();
    const rec = {
        ts: now,
        lastSeen: now,
        count: 1,
        mac,
        ip,
        switchId: obs.switchId || '',
        switchName: obs.switchName || '',
        portId: obs.portId || '',
        ifName: obs.ifName || '',
        source: obs.source || 'discovery',
        confidence: obs.confidence || 0
    };
    const key = [rec.mac, rec.ip, rec.switchId, rec.portId, rec.ifName, rec.source].join('|');
    const prev = [...list].reverse().find(x => [x.mac, x.ip, x.switchId, x.portId, x.ifName, x.source].join('|') === key);
    if(prev){
        prev.lastSeen = now;
        prev.count = (prev.count || 1) + 1;
        if(rec.confidence > (prev.confidence || 0)) prev.confidence = rec.confidence;
        return true;
    }
    list.push(rec);
    if(list.length > win.DISCOVERY_HISTORY_MAX) list.splice(0, list.length - win.DISCOVERY_HISTORY_MAX);
    return true;
}

// Le osservazioni appena raccolte vanno salvate SUBITO, fuori dal JSON di progetto:
// non sono una modifica al documento (quella la fa l'utente e aspetta Salva), sono
// una MISURA. Senza questa riga una scansione non salvata spariva al reload — e
// sparivano con lei il «visto N volte» e l'arco temporale su cui
// lib/temporal-confidence.js costruisce il punteggio, che una scansione sola non
// ricostruisce. Best-effort come la timeline: se fallisce, la scoperta prosegue e i
// dati restano buoni in questa sessione. Il server FONDE (vedi routes/history.js),
// quindi una lista parziale non può azzerare l'accumulo.
export function _persistObservations(){
    try {
        if(!store.currentProjectId) return;
        const observations = _ensureDiscoveryHistory();
        if(!observations.length) return;
        fetch(`/api/projects/${store.currentProjectId}/history/observations`, {
            method:'PUT', headers:{'Content-Type':'application/json'},
            body: JSON.stringify({ observations }),
        }).catch(()=>{});
    } catch(_){ /* best-effort */ }
}

export function _nodeByMacMap(){
    const out = new Map();
    for(const n of store.state.nodes || []){
        const mac = win._normMacKey(n.mac);
        if(mac) out.set(mac, n);
    }
    return out;
}

// Shared segment (porta multi-MAC: _macRowsForPort/_sharedSegment*/_createSharedSegmentNode): lib/app-shared-segment.js (R9)

// Le VLAN la cui tabella MAC questo switch non ha dato (Cisco, lettura VLAN per VLAN): «non letto» non e' «vuoto», e un cavo
// verso una porta di quelle VLAN non va declassato (lib/proof.js). Una lettura che le da' tutte le toglie.
function _noteUnreadVlans(n, data){
    const u = Array.isArray(data && data.fdbVlansUnread) ? data.fdbVlansUnread.map(Number).filter(v => v > 0) : [];
    if(u.length) n.fdbVlansUnread = u; else delete n.fdbVlansUnread;
}

// Raccoglie/aggiorna la cache FDB interrogando gli switch SNMP del progetto.
// Serve per l'auto-link endpoint quando la cache non è ancora stata popolata.
async function _refreshTopoFdbCache(force=false){
    const hasCache = Object.keys(store._topoFdbCache || {}).some(k => Object.keys(store._topoFdbCache[k] || {}).length > 0);
    if(hasCache && !force){
        return { ok:true, refreshed:0, withFdb:0, cached:true };
    }

    // Non limitare solo ai type="switch": durante discovery alcuni switch
    // possono essere classificati come router/firewall.
    const targets = store.state.nodes.filter(n=>hasSnmpTarget(n));
    if(!targets.length) return { ok:false, reason:'no-switch-targets', refreshed:0, withFdb:0 };

    let refreshed = 0, withFdb = 0;
    const _fetchFdb = async (n) => {
        const cfg = n.integration || {};
        const host = snmpTargetHost(n);
        try{
            const body = {
                driver: cfg.driver,
                host,
                port: cfg.port || 161,
                timeout: cfg.timeout || 5,
                community: cfg.community || 'public',
                v3user: cfg.v3user,
                v3authProto: cfg.v3authProto,
                v3authPass: cfg.v3authPass,
                v3privProto: cfg.v3privProto,
                v3privPass: cfg.v3privPass,
                v3secLevel: cfg.v3secLevel,
            };
            const r = await fetch('/api/topology', {
                method:'POST',
                headers:{'Content-Type':'application/json'},
                body: JSON.stringify(body),
            });
            const data = await r.json();
            if(!data.ok) return;
            refreshed++;
            const norm = win._normalizeFdbTable(data.fdbTable || {});
            store._topoFdbCache[n.id] = norm;
            _noteUnreadVlans(n, data);
            store._topoFdbVlanCache[n.id] = win.normalizeFdbVlan(data.fdbVlan || {}, win._normMacKey);
            if(Object.keys(norm).length) withFdb++;
        }catch(_){}
    };
    // Query SNMP parallele a blocchi di 5: O(n×timeout) → O(ceil(n/5)×timeout)
    const BATCH = 5;
    for(let b=0;b<targets.length;b+=BATCH){
        await Promise.all(targets.slice(b, b+BATCH).map(_fetchFdb));
    }
    return { ok:true, refreshed, withFdb, cached:false };
}

// Aggiorna inventario porte SNMP (ifName/alias/lag/trunk) per migliorare il
// match ifName→porta durante auto-link endpoint (riduce i "port-not-found").
async function _refreshSnmpPortInventory(force=false){
    const targets = store.state.nodes.filter(n=>hasSnmpTarget(n));
    if(!targets.length) return { ok:false, refreshed:0, skipped:0 };

    let refreshed=0, skipped=0;
    const _fetchInv = async (n) => {
        const hasPorts = Object.keys(store.state.ports || {}).some(pid => getPortNodeId(pid)===n.id);
        if(hasPorts && !force){ skipped++; return; }
        const cfg = n.integration || {};
        const host = snmpTargetHost(n);
        try{
            const body = JSON.stringify({
                driver: cfg.driver || 'snmp-v2c',
                host, port: cfg.port || 161, timeout: cfg.timeout || 3,
                community: cfg.community || 'public',
                v3user: cfg.v3user || '',
                v3authProto: cfg.v3authProto || 'SHA',
                v3authPass: cfg.v3authPass || '',
                v3privProto: cfg.v3privProto || 'AES',
                v3privPass: cfg.v3privPass || '',
                v3secLevel: cfg.v3secLevel || 'authPriv'
            });
            // Con scadenza lato client (postSnmpRead): un apparato che non risponde non tiene il giro appeso.
            const data = await postSnmpRead('/api/poll', body);
            if(!data.ok) return;
            applyPollResult(n.id, data, { noHistory:true, noRender:true });
            refreshed++;
        }catch(_){}
    };
    // Query SNMP parallele a blocchi di 5: O(n×timeout) → O(ceil(n/5)×timeout)
    const BATCH = 5;
    for(let b=0;b<targets.length;b+=BATCH){
        await Promise.all(targets.slice(b, b+BATCH).map(_fetchInv));
    }
    return { ok:true, refreshed, skipped };
}

/**
 * Risolve a quale porta-switch è collegato un endpoint, usando la cache FDB
 * (store._topoFdbCache) raccolta durante poll/topology — SENZA ri-pollare.
 *
 * Anti-ambiguità (collega solo quando il match è quasi certo):
 *  - il MAC dell'endpoint deve comparire nella FDB di UN SOLO switch
 *  - la porta-switch non deve essere un trunk
 *  - la porta-switch non deve essere un uplink (pochi MAC appresi su quella porta)
 *
 * @returns {ok:true, swId, ifName, swPid, confidence} | {ok:false, reason}
 */
// Porta di TRANSITO (trunk / LAG / uplink verso un altro apparato attivo):
// un MAC appreso qui e' appreso ATTRAVERSO il collegamento — l'endpoint sta
// dietro l'altro apparato, MAI direttamente su questa porta (es. la VM su una
// VLAN del trunk: il trunk ne trasporta il MAC, ma la VM non e' attaccata li').
// Usata dall'auto-link per ESCLUDERE i candidati, non solo penalizzarli.
function _isTransitPort(swPid, swId){
    const p = store.state.ports[swPid] || {};
    if(p.isTrunk) return true;
    // Porta classificata manualmente come uplink/hypervisor = transito:
    // l'auto-link non vi attacca endpoint (effetto derivato, reversibile).
    if(p.sharedSegmentRole === 'rackuplink' || p.sharedSegmentRole === 'hypervisor') return true;
    const lg = String(p.lagGroup || '');
    if(lg.startsWith('snmp-lag-') || lg.startsWith('lldp-lag-')) return true;
    for(const l of (store.state.links || [])){
        if(l.src !== swPid && l.dst !== swPid) continue;
        // Link documentato in modalita' TRUNK sulla porta → transito per definizione.
        if(l.mode === 'trunk') return true;
        const otherPid = (l.src === swPid) ? l.dst : l.src;
        const otherNid = getPortNodeId(otherPid);
        if(!otherNid || otherNid === swId) continue;
        const otherNode = nodeById(otherNid);
        // A run of passive elements down to a wall outlet is the outlet's own wiring, not transit. A run that stops
        // at the panel still is, unless the port description names the outlet.
        if(otherNode && !_isLeafEndpoint(otherNode.type, otherNode)){
            const run = walkRun(swPid, _runGraph());
            return run.blocked || !(run.outlets.length === 1 || _describedOutlet(swPid));
        }
    }
    return false;
}

// The cabling as a graph for `walkRun`. A cable this Sync drew from a port description (`PORT-DESC`) is left out
// unless asked for: it repeats the description, and must not pass for the person's drawing.
function _runGraph({ described = false } = {}){
    return {
        linksOf: p => store.state.links.filter(l => _linkTouchesPort(l, p) && (described || !_isDescribedRun(l))),
        adjacent: _linkAdjacentPorts,
        nodeOf: getNodeByPortId,
        isOutlet: n => n.type === 'wallport',
        isPassThrough: n => !!TYPES[n.type]?.isPassive && TYPES[n.type]?.passThrough === 'port',
        isLeaf: n => _isLeafEndpoint(n.type, n),
    };
}
function _isDescribedRun(l){ return !!l.autoLinked && l.protocol === 'PORT-DESC'; }

function _documentedJacks(withRooms = false){
    const nodes = store.state.nodes;
    const rooms = withRooms ? nodes.filter(n => n.type === 'room') : [];
    return documentJacks(nodes, {
        outletLabel: getWallPortLabel,
        outletRoom: n => roomAtPoint(n, rooms),
        nodeName: getNodeDisplayName,
        isPanel: isPatchLike,
        portCount: n => (n.ports !== undefined) ? n.ports : (TYPES[n.type]?.ports || 0),
        isHidden: pid => !!(store.state.ports[pid] || {}).hidden,
        portLabel: portNumLabel,
    });
}

// What the DESCRIPTION of a switch port NAMES, as ports of the drawing: the panel port its patch cord goes to and the
// wall outlet (`p=PP-A-2; w=WA-02; s=Office 2`, or `WA-02 | text`). Exactly one match per name, or that name says nothing
// and is listed in `missing`: the program compares names, it does not guess.
function _describedNames(text, jacks){
    const out = { panel:'', outlet:'', keyed:false, missing:[] };
    if(!text) return out;
    const parsed = parsePortDescription(text, { separator: store.state.portDescSeparator });
    if(!parsed.inFormat) return out;
    out.keyed = parsed.panel !== undefined;
    out.room = parsed.room || '';
    out.outletLabel = parsed.outlet || '';
    for(const m of matchJacks(parsed, jacks || _documentedJacks(!!parsed.room))){
        if(m.hits.length === 1) out[m.hits[0].kind] = m.hits[0].pid;
        else out.missing.push({ name:m.name, found:m.hits.length });
    }
    return out;
}

// The passive ports a drawn run reaches from `pid`, nearest first.
function _passivesFrom(pid, g){
    const seen = new Set([pid]), queue = [pid], found = [];
    while(queue.length){
        const curr = queue.shift();
        for(const l of g.linksOf(curr)){
            for(const o of g.adjacent(l, curr)){
                const n = o && !seen.has(o) ? g.nodeOf(o) : null;
                if(!n || !g.isPassThrough(n)) continue;
                seen.add(o); queue.push(o); found.push(o);
            }
        }
    }
    return found;
}

// The panel port at the far end of an outlet's wall run, where the switch's patch cord goes; '' when none or several.
function _runEnd(wp, g){
    const run = _passivesFrom(wp, g).filter(p => !g.isOutlet(g.nodeOf(p)));
    const ends = run.filter((p, i) => !g.linksOf(p).some(l => g.adjacent(l, p).some(o => run.indexOf(o) > i)));
    return ends.length === 1 ? ends[0] : '';
}

// The outlet behind a panel port. Only the WALL side counts: the patch cord on it goes to a switch.
function _outletBehindPanel(pid){
    const g = _runGraph();
    const passes = p => { const n = getNodeByPortId(p); return !!n && g.isPassThrough(n); };
    return outletBehind(pid, { ...g, adjacent: (l, p) => _linkAdjacentPorts(l, p).filter(o => p !== pid || passes(o)) });
}

// Where the hand-drawn cabling contradicts a keyed description: the path it has instead, as [from, to] ports.
function _chainClash(swPid, panel, outlet){
    const g = _runGraph();
    if(panel){
        const wall = _outletBehindPanel(panel);
        if(wall && outlet && wall !== outlet) return [panel, wall];
        const run = (outlet ? _passivesFrom(outlet, g) : []).filter(p => !g.isOutlet(g.nodeOf(p)));
        if(run.length && !run.includes(panel)) return [_runEnd(outlet, g) || run[0], outlet];
        const cord = _passivesFrom(swPid, g);
        if(cord.length && !cord.includes(panel)) return [swPid, cord[0]];
    }
    if(outlet){
        const behind = outletBehind(swPid, g);
        if(behind && behind !== outlet) return [swPid, behind];
        const others = walkRun(outlet, g).ends;
        if(others.length && !others.includes(swPid)) return [others[0], outlet];
    }
    return null;
}

// The chain a port description declares. A panel port named alone is followed down the drawn wall run to its outlet.
function _describedRun(swPid, text = portDescription(store.state.ports[swPid]).text, jacks){
    const named = _describedNames(text, jacks);
    const unresolvedOutlet = !!(named.room && named.outletLabel && !named.outlet);
    const panelOutlet = named.panel && (named.room || !named.outlet) ? _outletBehindPanel(named.panel) : '';
    const outlet = unresolvedOutlet ? '' : named.outlet || panelOutlet;
    const clash = named.keyed ? _chainClash(swPid, named.panel, outlet) : null;
    const drawnOutlet = named.room ? outletBehind(swPid, _runGraph()) : '';
    const checkedOutlet = drawnOutlet || panelOutlet || outlet;
    const drawnRoom = named.room && checkedOutlet
        ? roomAtPoint(getNodeByPortId(checkedOutlet), store.state.nodes) : '';
    const roomMismatch = !!(drawnRoom && jackKey(drawnRoom) !== jackKey(named.room));
    return { ...named, outlet, clash, checkedOutlet, drawnRoom, roomMismatch, blocked: !!clash || roomMismatch || unresolvedOutlet };
}
function _describedOutlet(swPid){ return _describedRun(swPid).outlet; }

export function portOutletLocation(pid){
    const port = store.state.ports[pid];
    if(!port) return null;
    const description = portDescription(port);
    if(!description.text) return null;
    const run = _describedRun(pid, description.text);
    if(run.blocked || !run.outlet) return null;
    const room = run.drawnRoom || roomAtPoint(getNodeByPortId(run.outlet), store.state.nodes);
    return {
        panel: run.panel ? _documentedJacks().find(j => j.pid === run.panel)?.label : '',
        outlet: _outletName(run.outlet),
        room: room || run.room,
        source: room ? 'plan' : description.source === 'measured' ? 'snmp' : 'description',
    };
}

// Which outlet a switch port serves: description first, checked against the drawing.
function _outletForPort(swPid){
    const d = _describedRun(swPid);
    if(d.blocked) return { outlet:'', conflict:{ described:d.outlet, drawn:'', feeding:[], chain:true } };
    const feeding = d.outlet ? walkRun(d.outlet, _runGraph()).ends : [];
    return outletVerdict(swPid, outletBehind(swPid, _runGraph()), d.outlet, feeding);
}

/**
 * Where the cable of an endpoint learned on `swPid` goes: the outlet that port serves, or the port itself.
 * An outlet takes one device. The one already there gives way only if its cable was inferred from a MAC and
 * the tables now show it on another port (`displaced`); otherwise the outlet is taken (`blocked`). It is
 * also `blocked` when the port learns a second documented device, unless this one is the phone that carries it:
 * the tables do not say which of the two is in the outlet — an LLDP/CDP `announced` device does: it is the one on
 * that port. `conflict`: description and drawing disagree.
 * @returns {{pid: string, outlet: boolean, blocked: boolean, conflict: boolean, displaced: object[]}}
 */
function _outletAttachment(swPid, epPid, announced = false){
    const verdict = _outletForPort(swPid);
    const no = { pid:'', outlet:true, blocked:true, conflict:false, displaced:[] };
    if(verdict.conflict) return { ...no, conflict:true };
    const wp = verdict.outlet;
    if(!wp) return { pid:swPid, outlet:false, blocked:false, conflict:false, displaced:[] };
    const ep = getNodeByPortId(epPid);
    const rivals = _endpointsOnPort(swPid).filter(n => n.id !== ep?.id);
    if(!announced && rivals.length && !(TYPES[ep?.type]?.passThrough && !rivals.some(n => TYPES[n.type]?.passThrough))) return no;
    const swId = getPortNodeId(swPid);
    const displaced = [];
    for(const l of store.state.links){
        if(!_linkTouchesPort(l, wp)) continue;
        for(const other of _linkAdjacentPorts(l, wp)){
            if(other === epPid) continue;
            const n = getNodeByPortId(other);
            if(!n || _runGraph().isPassThrough(n) || n.id === swId) continue;
            if(!_isLeafEndpoint(n.type, n)) return no;   // another active device sits on that outlet
            const inferred = isInferredEndpointLink(l) && l.protocol !== 'FDB-SEGMENT';
            const seen = inferred ? _resolveEndpointSwitchPort(n) : null;
            if(!(seen && seen.ok && seen.swPid !== swPid)) return no;
            displaced.push(l);
        }
    }
    return { pid:wp, outlet:true, blocked:false, conflict:false, displaced };
}

// Has the person taken out the cable that this very text names? Then the text does not draw it again; a new text does.
function _removedByHand(swPid){
    const port = store.state.ports[swPid];
    return !!port?.descDismissed && port.descDismissed === portDescription(port).text;
}

// Called when a person deletes a cable, before it goes: the switch ports whose description names it remember that text.
export function noteRemovedCable(link){
    const g = _runGraph({ described:true });
    for(const pid of Object.keys(store.state.ports)){
        const text = portDescription(store.state.ports[pid]).text;
        if(!text) continue;
        const d = _describedRun(pid, text);
        if(!d.panel && !d.outlet) continue;
        const end = d.outlet ? _runEnd(d.outlet, g) : '';
        const joins = (a, b) => !!a && !!b && _linkTouchesPort(link, a) && _linkTouchesPort(link, b);
        if([d.panel, end, d.outlet].some(x => joins(pid, x)) || joins(d.panel, d.outlet)) store.state.ports[pid].descDismissed = text;
    }
}

// The description names an outlet nobody cabled to this port: the missing pieces are drawn from it, as inferred
// (`_dropStaleDescribedRuns` takes them away again). They are the patch cord to the panel port (the end of the drawn
// wall run, else the one `p=` names) and, when `p=` names a port with no run, the wall run. No panel: port → outlet.
function _addDescribedRun(swPid, wp, confidence){
    const made = [];
    const d = wp && !_removedByHand(swPid) ? _describedRun(swPid) : null;
    if(!d || d.outlet !== wp || d.blocked) return made;
    const g = _runGraph({ described:true });
    if(walkRun(wp, g).ends.length) return made;
    const end = _runEnd(wp, g);
    const panel = end || d.panel;
    const draw = (a, b) => {
        const rec = _createLinkRecord(a, b, { autoLinked:true, confidence, protocol:'PORT-DESC' });
        store.state.links.push(rec);
        _invalidateIdx();
        made.push(rec);
    };
    // A cord already on the port stays the cord: only a wall run `p=` names can be missing behind it.
    if(store.state.links.some(l => _linkTouchesPort(l, swPid) && !isInferredEndpointLink(l))){
        if(d.panel && !end && _passivesFrom(swPid, g).includes(d.panel)) draw(d.panel, wp);
        return made;
    }
    if(!panel){ draw(swPid, wp); return made; }
    if(!end && walkRun(panel, g).ends.length) return made;   // that panel port is already patched elsewhere
    draw(swPid, panel);
    if(!end) draw(panel, wp);
    return made;
}

// A piece drawn from a description lives as long as some description names it and nobody cabled its ends by hand.
function _dropStaleDescribedRuns(){
    if(!store.state.links.some(_isDescribedRun)) return 0;
    const g = _runGraph();
    const passive = p => { const n = getNodeByPortId(p); return !!n && g.isPassThrough(n); };
    const handTo = (pid, test) => g.linksOf(pid).some(l => _linkAdjacentPorts(l, pid).some(x => {
        const n = getNodeByPortId(x);
        return !!n && !_isLeafEndpoint(n.type, n) && test(n);
    }));
    const declared = Object.keys(store.state.ports).map(pid => _describedRun(pid)).filter(d => d.panel && d.outlet && !d.clash);
    const stale = store.state.links.filter(l => {
        if(!_isDescribedRun(l)) return false;
        if(passive(l.src) && passive(l.dst)){   // a wall run
            const [panel, wp] = getNodeByPortId(l.src)?.type === 'wallport' ? [l.dst, l.src] : [l.src, l.dst];
            if(handTo(wp, n => g.isPassThrough(n)) || handTo(panel, n => g.isOutlet(n))) return true;
            return !declared.some(d => d.panel === panel && d.outlet === wp);
        }
        const [sw, x] = passive(l.src) ? [l.dst, l.src] : [l.src, l.dst];   // a patch cord, or port → outlet
        const d = _describedRun(sw);
        if(!d.outlet || d.clash || x !== (_runEnd(d.outlet, g) || d.panel || d.outlet)) return true;
        return handTo(sw, () => true) || handTo(x, n => !g.isPassThrough(n));
    });
    if(stale.length){
        store.state.links = store.state.links.filter(l => !stale.includes(l));
        _invalidateIdx();
    }
    return stale.length;
}

// The other half of the same rule: a piece drawn from a description lives as long as a description names it. `_dropStaleDescribedRuns`
// takes it away the moment the description stops naming it; this gives it back when the description names it again. Until now a
// piece was only ever drawn when a device was learned on the port, so a description changed for a minute and put back left the
// wall run and the patch cord gone for good (smoke 18/12: nothing came back after the port was set back to p=PP1-2; w=WA-02, on a
// switch that does not publish its MAC table). `_addDescribedRun` keeps all its own guards: it draws nothing when the outlet already
// has an active end, when the panel port is patched elsewhere, or when the line clashes with the drawing.
function _redrawDescribedRuns(){
    let made = 0;
    for(const swPid of Object.keys(store.state.ports)){
        const n = getNodeByPortId(swPid);
        if(!n || _isLeafEndpoint(n.type, n) || TYPES[n.type]?.isPassive) continue;
        const d = _describedRun(swPid);
        if(!d.keyed || !d.outlet || d.blocked) continue;
        made += _addDescribedRun(swPid, d.outlet, 0.85).length;
    }
    if(made) _invalidateIdx();
    return made;
}

// The cable of an endpoint that ends on a wall outlet.
function _outletCableOf(epPid){
    for(const l of store.state.links){
        if(!_linkTouchesPort(l, epPid)) continue;
        const wp = _linkAdjacentPorts(l, epPid).find(o => getNodeByPortId(o)?.type === 'wallport');
        if(wp) return { link:l, wp };
    }
    return null;
}

function _outletName(pid){ const n = getNodeByPortId(pid); return n ? (getWallPortLabel(n) || getNodeDisplayName(n)) : ''; }
function _switchPortName(swPid){
    const n = getNodeByPortId(swPid);
    const ifName = (store.state.ports[swPid] || {}).ifName || `P${portNumLabel(swPid)}`;
    return `${n ? (getNodeDisplayName(n) || n.id) : ''} · ${ifName}`;
}

/**
 * Every documented endpoint the tables place on a port without doubt, and what that says about its outlet:
 * `finding` null = it is where the drawing has it. Reads only the session FDB cache.
 */
export function _outletFindings(){
    const out = [];
    for(const node of store.state.nodes){
        if(!_isLeafEndpoint(node.type, node) || !_normMacKey(node.mac)) continue;
        const res = _resolveEndpointSwitchPort(node);
        if(!res.ok || res.confidence < 0.8) continue;
        const epPid = `${node.id}-1`;
        const cable = _outletCableOf(epPid);
        const verdict = _outletForPort(res.swPid);
        let fed = [];
        if(cable){
            fed = walkRun(cable.wp, _runGraph({ described:true })).ends;
            for(const [pid, pi] of Object.entries(store.state.ports)){
                if((pi.desc || pi.alias) && _describedOutlet(pid) === cable.wp) fed.push(pid);
            }
        }
        const finding = outletFinding({ current: cable ? cable.wp : '', fed, swPid: res.swPid, verdict });
        out.push({ node, res, cable, verdict, finding });
    }
    return out;
}

// Who holds an outlet, other than `epPid`: the first device (not a panel, not another outlet) cabled to it.
function _outletOccupant(wp, epPid){
    for(const l of store.state.links){
        if(!_linkTouchesPort(l, wp)) continue;
        for(const other of _linkAdjacentPorts(l, wp)){
            if(other === epPid) continue;
            const n = getNodeByPortId(other);
            if(n && _isLeafEndpoint(n.type, n) && !_runGraph().isPassThrough(n)) return { node:n, link:l };
        }
    }
    return null;
}

// A device seen behind an outlet that another one holds gets no cable — and until now not a word either (seen on the
// bench, 17/12/2026). It becomes a row: nothing is moved, the person decides.
function _takenOutletRows(findings){
    const rows = [];
    for(const { node, res, cable, verdict } of findings){
        const epPid = `${node.id}-1`;
        if(cable || verdict.conflict || !verdict.outlet) continue;
        if(store.state.links.some(l => _linkTouchesPort(l, epPid))) continue;   // cabled somewhere else already
        if(!_outletAttachment(res.swPid, epPid).blocked) continue;
        const held = _outletOccupant(verdict.outlet, epPid);
        // The other device on the same switch port is not «a wrong cable»: the tables just cannot say which of the
        // two is in the outlet (a PC behind a phone).
        if(!held || _resolveEndpointSwitchPort(held.node)?.swPid === res.swPid) continue;
        rows.push({
            kind:'taken', nodeId:node.id, label:getNodeDisplayName(node) || node.id, nodeMac:node.mac,
            swPid:res.swPid, swName:_switchPortName(res.swPid), toPid:verdict.outlet, toName:_outletName(verdict.outlet),
            occupantName:getNodeDisplayName(held.node) || held.node.id, hand:!isInferredEndpointLink(held.link),
        });
    }
    return rows;
}

// The findings as rows of the Verify report (lib/drift-report.js, `outletMoved`).
export function _outletDriftRows(){
    const findings = _outletFindings();
    // A contradicted `p=/w=` line is told once, on the port (`_chainRows`), not again for each device on it.
    return findings.filter(f => f.finding && !f.verdict.conflict?.chain).map(({ node, res, cable, verdict, finding }) => {
        const conflict = finding.kind === 'conflict';
        const to = conflict ? '' : finding.to;
        return {
            kind: finding.kind, nodeId: node.id, label: getNodeDisplayName(node) || node.id, nodeMac: node.mac,
            linkId: cable ? cable.link.id : '', fromPid: cable ? cable.wp : '', fromName: cable ? _outletName(cable.wp) : '',
            toPid: to, toName: to ? _outletName(to) : '', swPid: res.swPid, swName: _switchPortName(res.swPid),
            describedName: conflict ? _outletName(verdict.conflict.described) : '',
            drawnName: conflict ? (verdict.conflict.drawn ? _outletName(verdict.conflict.drawn) : verdict.conflict.feeding.map(_switchPortName).join(', ')) : '',
            // La presa nominata arriva già, nel disegno, a un'altra porta (`drawnName` è quella porta, non una presa): la frase lo deve dire.
            fed: conflict && !verdict.conflict.drawn,
        };
    }).concat(_takenOutletRows(findings), _chainRows());
}

// Does the device's description (`theirs`) name another jack than the document's (`mine`)? A document text that names
// no jack at all (a free note) hides the device's line: then it is said only if the drawing does not already go there.
function _deviceSaysOtherwise(swPid, mine, theirs){
    const jacksOf = r => [r.panel, r.outlet].filter(Boolean);
    const unknown = theirs.keyed && theirs.missing.length > 0;
    if(!jacksOf(theirs).length && !unknown) return false;   // the device names no jack: nothing to compare
    if(!jacksOf(mine).length && !mine.missing.length){
        if(theirs.outlet) return outletBehind(swPid, _runGraph()) !== theirs.outlet;
        return !store.state.links.some(l => _linkTouchesPort(l, swPid) && _linkTouchesPort(l, theirs.panel));
    }
    if(unknown || mine.missing.length) return true;
    return ['panel', 'outlet'].some(k => mine[k] && theirs[k] && mine[k] !== theirs[k]);
}

// What a `p=/w=` line says that the project does not: a name it does not have, or a piece drawn another way. Needs no
// device on the port: the line is checked against the drawing.
function _chainRows(){
    const jacks = _documentedJacks(true);
    const name = pid => {
        if(getNodeByPortId(pid)?.type === 'wallport') return _outletName(pid);
        return jacks.find(j => j.pid === pid)?.label || _switchPortName(pid);
    };
    const rows = [], claims = new Map();
    for(const swPid of Object.keys(store.state.ports)){
        const n = getNodeByPortId(swPid);
        if(!n || _isLeafEndpoint(n.type, n) || TYPES[n.type]?.isPassive) continue;
        const port = store.state.ports[swPid];
        const description = portDescription(port);
        const d = _describedRun(swPid, description.text, jacks);
        const base = { kind:'chain', nodeId:n.id, label:_switchPortName(swPid), swPid };
        // Check the measured alias even when a manual description is used for cabling.
        const alias = portDescription({ alias:port?.alias, ifName:port?.ifName }).text;
        const aliasRun = alias && alias !== description.text ? _describedRun(swPid, alias, jacks) : null;
        const roomRun = aliasRun?.room ? aliasRun : d;
        if(roomRun.room && roomRun.checkedOutlet && (roomRun.roomMismatch || !roomRun.drawnRoom)){
            rows.push({ ...base, reason:roomRun.roomMismatch ? 'room' : 'roomUnmapped',
                said:roomRun.room, drawn:roomRun.drawnRoom, outletName:name(roomRun.checkedOutlet),
                source:roomRun === aliasRun || description.source === 'measured' ? 'snmp' : 'description' });
        }
        // Removed by hand and still not drawn: the device keeps naming it, so say it, and do not let it claim the jack.
        const gone = _removedByHand(swPid) && !store.state.links.some(l => _linkTouchesPort(l, swPid)
            && [d.panel, d.outlet].some(x => x && _linkTouchesPort(l, x)));
        if(gone && alias === description.text) rows.push({ ...base, reason:'removed', said:alias, drawn:'' });
        // The document's description is the one followed: say it when the device names another jack.
        if(aliasRun && _deviceSaysOtherwise(swPid, d, aliasRun)) rows.push({ ...base, reason:'device', said:alias, drawn:description.text });
        if(!d.keyed) continue;
        for(const m of d.missing) rows.push({ ...base, reason: m.found ? 'ambiguous' : 'unknown', said:m.name, drawn:'' });
        if(d.clash) rows.push({ ...base, reason:'drawn', said:[d.panel, d.outlet].filter(Boolean).map(name).join(' → '), drawn:d.clash.map(name).join(' → ') });
        // Two switch ports whose descriptions name the SAME panel port or outlet: a jack takes one cable, so at least one line is wrong
        // (smoke 18/12: a description changed to p=PP1-3; w=WA-03 while SW-ACC3 port 3 already said so, and the Verify said nothing).
        for(const pid of gone ? [] : [d.panel, d.outlet]){
            if(!pid) continue;
            const claimants = claims.get(pid) || [];
            if(!claimants.includes(swPid)) claimants.push(swPid);
            claims.set(pid, claimants);
        }
    }
    for(const [pid, ports] of claims){
        if(ports.length < 2) continue;
        for(const swPid of ports){
            const n = getNodeByPortId(swPid);
            rows.push({ kind:'chain', nodeId:n.id, label:_switchPortName(swPid), swPid, reason:'claimed', said:name(pid), drawn:ports.filter(p => p !== swPid).map(_switchPortName).join(', ') });
        }
    }
    return rows;
}

// Move one end of a cable, keeping everything else the person wrote on it.
function _repointLink(l, fromPid, toPid){
    if(l.src === fromPid) l.src = toPid;
    if(l.dst === fromPid) l.dst = toPid;
    for(const s of (Array.isArray(l.segments) ? l.segments : [])){
        if(s.from === fromPid) s.from = toPid;
        if(s.to === fromPid) s.to = toPid;
    }
}

/**
 * «Apply» on a moved row: the drawn cable goes where the endpoint is now. Changes nothing when the place is
 * taken, unless the device there has a row the other way round — then the two swap.
 * `beforeChange` is called once, before the first write (the undo point).
 * @returns {{ok: true, moved: object[]} | {ok: false, reason: 'stale'|'occupied'}}
 */
export function _applyOutletMove(row, rows, beforeChange){
    const target = row.toPid || row.swPid;
    const cableOf = r => store.state.links.find(l => l.id === r.linkId && _linkTouchesPort(l, r.fromPid));
    const link = cableOf(row);
    if(!link || !target) return { ok:false, reason:'stale' };
    const epPid = `${row.nodeId}-1`;
    const g = _runGraph();
    const inTheWay = store.state.links.filter(l => l !== link && _linkTouchesPort(l, target) && !_isDescribedRun(l)
        && _linkAdjacentPorts(l, target).some(o => {
            const n = getNodeByPortId(o);
            if(!n || o === epPid) return false;
            return row.toPid ? (!g.isPassThrough(n) && o !== row.swPid) : true;
        }));
    let swap = null;
    if(inTheWay.length){
        swap = inTheWay.length === 1 && (rows || []).find(r => r !== row && r.kind === 'moved' && r.linkId === inTheWay[0].id && r.toPid === row.fromPid);
        if(!swap || !cableOf(swap)) return { ok:false, reason:'occupied' };
    }
    beforeChange();
    const other = swap ? cableOf(swap) : null;
    _repointLink(link, row.fromPid, target);
    if(other) _repointLink(other, swap.fromPid, row.fromPid);
    _invalidateIdx();
    for(const r of [row, swap]){
        if(r && r.toPid) _addDescribedRun(r.swPid, r.toPid, 0.85);
    }
    return { ok:true, moved: swap ? [row, swap] : [row] };
}

// The History lines of a Sync: what moved by itself, what was seen somewhere else than drawn, what came back.
// A line is written once: the journal itself remembers the last thing said about each device.
function _recordOutletHistory(outletBefore){
    const written = [];
    const lastOf = target => [...(store.state.auditLog || [])].reverse().find(e => e.target === target && String(e.action).startsWith('outlet-'));
    const say = (action, target, summary) => {
        const last = lastOf(target);
        if(last && last.action === action && last.summary === summary) return;
        written.push(logAudit(action, { target, summary }));
    };
    for(const { node, res, cable, finding } of _outletFindings()){
        const target = getNodeDisplayName(node) || node.id;
        const before = outletBefore.get(node.id);
        const where = _switchPortName(res.swPid);
        if(finding){
            const conflict = finding.kind === 'conflict';
            const seen = !conflict && finding.to ? _outletName(finding.to) : where;
            say('outlet-seen', target, conflict ? t('audit.outletConflict', { sw: where })
                : t('audit.outletSeen', { seen, drawn: _outletName(cable.wp) }));
        } else if(before && cable && before !== cable.wp){
            say('outlet-move', target, `${_outletName(before)} → ${_outletName(cable.wp)} (${where})`);
        } else if(before && !cable){
            const now = store.state.links.find(l => _linkTouchesPort(l, `${node.id}-1`));
            if(now && now.autoLinked) say('outlet-move', target, `${_outletName(before)} → ${where}`);
        } else if(cable && lastOf(target)?.action === 'outlet-seen'){
            say('outlet-back', target, t('audit.outletBack', { outlet: _outletName(cable.wp) }));
        }
    }
    persistAuditEntries(written);
}

// The documented endpoints whose MAC the switch learns on this port.
function _endpointsOnPort(swPid){
    const swId = getPortNodeId(swPid);
    const onPort = new Map();   // ifName → is it this port?
    const macs = new Set();
    for(const [mm, ifName] of Object.entries(store._topoFdbCache[swId] || {})){
        if(!onPort.has(ifName)) onPort.set(ifName, _findPortByIfName(swId, ifName) === swPid);
        if(onPort.get(ifName)) macs.add(_normMacKey(mm));
    }
    return store.state.nodes.filter(n => _isLeafEndpoint(n.type, n) && macs.has(_normMacKey(n.mac)));
}

// L2L3-M3 (audit 2026-07-21): risolve le trunkVlans dell'aggregatore GIUSTO per la
// porta LAG di un link. Uno switch puo' avere PIU' Port-channel (Po1, Po2…): un link
// su Po2 NON deve ereditare le VLAN di Po1. La porta dichiara il suo aggregatore in
// `lagId` (= ifIndex dell'aggregatore, cfr. drivers/snmp.js: port.lagId === agg.index).
// Se la porta conosce il suo Po ci si fida SOLO di quello (trunk→sue VLAN, access→[]);
// altrimenti fallback storico = primo trunk-agg, poi le VLAN del nodo. Puro: niente
// DOM/store/globali → (integration, portLagId) → number[].
function _lagTrunkVlansForPortLag(integration, portLagId){
    const lags = (integration && Array.isArray(integration.lags)) ? integration.lags : [];
    const lid = parseInt(portLagId || 0, 10);
    if(lid){
        const own = lags.find(a => a && (a.index === lid || a.lagId === lid));
        if(own){
            return (own.isTrunk && Array.isArray(own.trunkVlans) && own.trunkVlans.length)
                ? own.trunkVlans : [];
        }
        // lagId senza match in lags[] → cade al fallback storico sotto.
    }
    const agg = lags.find(a => a && a.isTrunk && Array.isArray(a.trunkVlans) && a.trunkVlans.length);
    if(agg) return agg.trunkVlans;
    return (integration && Array.isArray(integration.vlans)) ? integration.vlans : [];
}

// L2L3-M4 (audit 2026-07-21): protocolli di adiacenza DEDOTTI (non dichiarati da
// LLDP/CDP) che NON devono promuovere un cavo a LAG "confermato" — resta "Inferito ·
// da verificare" (linkState 'ambiguous') finche' l'utente non conferma. Coerente con
// lib/linkstate.js (solo LLDP/CDP sono fidati; ogni correlazione FDB/MAC, anche a
// score alto, e' un'inferenza dell'app, non una conferma di vicinato):
//  • MAC-UPLINK — FDB verso switch cieco, porta remota indovinata (task #114);
//  • FDB-DCT    — correlazione FDB diretta switch↔switch (adiacenza inferita);
//  • INFERRED   — intermediario/porta remota materializzata per inferenza.
// Vendor-neutral: chiave sul protocollo, non sul vendor.
const _INFERRED_UPLINK_PROTOS = new Set(['MAC-UPLINK', 'FDB-DCT', 'INFERRED']);
function _isInferredUplinkProto(p){ return _INFERRED_UPLINK_PROTOS.has(String(p || '').toUpperCase()); }

function _resolveEndpointSwitchPort(node){
    const mac = win._normMacKey(node?.mac);
    if(!mac) return { ok:false, reason:'no-mac' };
    const hits = [];
    for(const [swId, fdb] of Object.entries(store._topoFdbCache)){
        if(swId===node.id || !fdb) continue;
        if(fdb[mac]) hits.push({ swId, ifName: fdb[mac] });
    }
    if(!hits.length)  return { ok:false, reason:'mac-not-in-fdb' };

    const cands = [];
    let transit = null;   // primo hit scartato perche' su porta di transito
    for(const h of hits){
        let macsOnPort = 0;
        const macsHere = [];   // i MAC appresi su QUESTA porta (servono a sapere chi c'e' all'altro capo del cavo)
        for(const [mm, v] of Object.entries(store._topoFdbCache[h.swId] || {})) if(v===h.ifName){ macsOnPort++; macsHere.push(mm); }
        // ESCLUSIONE DURA #0: un MAC appreso su un'interfaccia AGGREGATA
        // (LAG/Po/ae/Eth-Trunk/bond…) arriva DA un uplink — è dietro il
        // collegamento, MAI attaccato direttamente qui, a prescindere dal
        // conteggio MAC e ANCHE se il LAG non è modellato (swPid null). Cattura
        // il caso reale "Zyxel impara i MAC su LAG1": senza questo, con ≤4 MAC il
        // candidato passava. Vendor-neutral via _ifNameMeta.lagToken.
        const isLagUplink = (typeof _ifNameMeta === 'function') && !!_ifNameMeta(h.ifName).lagToken;
        const swPid = _findPortByIfName(h.swId, h.ifName);
        if(isLagUplink){
            if(!transit) transit = { swId:h.swId, ifName:h.ifName, swPid:swPid||null, macsOnPort };
            continue;
        }
        if(!swPid) continue;
        // ESCLUSIONE DURA: porta di transito (trunk/LAG/uplink) → il MAC e'
        // trasportato dal collegamento, l'endpoint non e' qui. Prima era solo
        // una penalita' di score: con pochi MAC dietro il trunk il candidato
        // vinceva comunque e l'endpoint (es. VM) veniva attaccato al trunk.
        if(_isTransitPort(swPid, h.swId)){
            if(!transit) transit = { swId:h.swId, ifName:h.ifName, swPid, macsOnPort };
            continue;
        }
        // Sulla stessa porta si impara anche il MAC di un apparato di rete DOCUMENTATO (anche se l'uplink non e' ancora un link): e' lui
        // l'altro capo del cavo (un cavo ha due capi) e l'endpoint sta DIETRO di lui — con 2 MAC soltanto, dove la soglia dei 4 non scatta.
        // Stessa prova di lib/correlate.js (neighborBehindSegment / buildFdbCandidates). Conta come porta di transito.
        if(typeof isForwardingInfraNode === 'function' && macsHere.some(mm => {
            if(mm === mac) return false;
            const k = _normMacKey(mm);
            const nd = k && store.state.nodes.find(x => x.id !== h.swId && x.id !== node.id && _normMacKey(x.mac) === k);
            return !!nd && isForwardingInfraNode(nd);
        })){
            if(!transit) transit = { swId:h.swId, ifName:h.ifName, swPid, macsOnPort };
            continue;
        }
        // Score: porta edge (per costruzione non trunk/non transito) + bonus MAC.
        let score = 6;
        if(macsOnPort <= 2) score += 2;
        else if(macsOnPort <= 8) score += 1;
        else if(macsOnPort > 24) score -= 1;
        cands.push({ ...h, swPid, macsOnPort, score });
    }
    if(!cands.length){
        // Tutte le porte che vedono il MAC sono di transito → l'endpoint e'
        // dietro un trunk/uplink: nessun attacco automatico, collega a mano.
        if(transit) return { ok:false, reason:'port-trunk', swId:transit.swId, ifName:transit.ifName, swPid:transit.swPid, macsOnPort:transit.macsOnPort };
        return { ok:false, reason:'port-not-found' };
    }

    cands.sort((a,b)=> b.score - a.score || a.macsOnPort - b.macsOnPort);
    const best = cands[0];
    const second = cands[1];
    // Ambiguo solo se due candidati hanno punteggio praticamente uguale.
    if(second && (best.score - second.score) <= 1) return { ok:false, reason:'mac-multi-switch' };
    // Se una porta vede molti MAC non è una connessione endpoint diretta:
    // dietro può esserci uno switch unmanaged, un gateway/router o un segmento condiviso.
    if(best.macsOnPort > 4){
        return { ok:false, reason:'port-uplink', swId:best.swId, ifName:best.ifName, swPid:best.swPid, macsOnPort:best.macsOnPort };
    }

    // Confidence GRADUATA per MAC sulla porta, allineata a correlate.js e a
    // _buildFdbCandidates (1→0.85, 2→0.80 daisy-chain, 3-4→0.68 "sospetto mini-switch",
    // sotto la soglia auto-crea 0.80). Prima era 0.92 piatto: una porta con 3-4 MAC
    // (possibile mini-switch/hub/segmento condiviso) veniva auto-collegata ad alta
    // confidenza e — nel candidate-set a max-confidence — scavalcava il ramo server più
    // prudente, vincendo la dedup. L2L3-A2, audit 2026-07-21. Lo `score` resta per il
    // ranking/ambiguità fra candidati (sopra); qui esce solo la confidenza onesta.
    const conf = best.macsOnPort <= 1 ? 0.85 : best.macsOnPort === 2 ? 0.80 : 0.68;
    return { ok:true, swId:best.swId, ifName:best.ifName, swPid:best.swPid, confidence:conf };
}

/**
 * Tenta di collegare automaticamente un endpoint alla porta-switch corretta.
 * - Rispetta i link MANUALI: se l'endpoint ne ha già uno, non fa nulla.
 * - Può creare o aggiornare solo i propri auto-link.
 * Usa esclusivamente la cache FDB (nessun fetch). Non renderizza né marca dirty:
 * è il chiamante a decidere (così è componibile in batch all'import).
 * @returns {ok:bool, reason?, swId?, ifName?, created?:bool}
 */
export function _autoLinkEndpoint(nodeId){
    const node = nodeById(nodeId);
    if(!node) return { ok:false, reason:'no-node' };
    // Solo endpoint foglia a porta singola (printer/AP/PC/webcam/voip/…/UPS/PDU).
    // Switch/router/server si collegano via LLDP/CDP/FDB nel motore principale.
    if(!_isLeafEndpoint(node.type, node)) return { ok:false, reason:'tipo-non-endpoint' };
    const epPid = `${nodeId}-1`;
    const existing = store.state.links.find(l => _linkTouchesPort(l, epPid));
    if(existing && !existing.autoLinked) return { ok:false, reason:'manual-link' };
    const res = _resolveEndpointSwitchPort(node);
    if(!res.ok) return res;
    const at = _outletAttachment(res.swPid, epPid);
    if(at.blocked) return { ok:false, reason: at.conflict ? 'outlet-conflict' : 'outlet-occupied', swId:res.swId, ifName:res.ifName };
    if(at.displaced.length){
        store.state.links = store.state.links.filter(l => !at.displaced.includes(l));
        _invalidateIdx();
    }
    const wallPid = at.outlet ? at.pid : '';
    const attachPid = at.pid;
    const stood = _outletCableOf(epPid);
    if(stood && stood.wp !== attachPid){
        const target = getNodeDisplayName(node) || node.id;
        persistAuditEntries([logAudit('outlet-move', { target, summary: `${_outletName(stood.wp)} → ${wallPid ? _outletName(wallPid) : _switchPortName(res.swPid)}` })]);
    }
    if(wallPid) _addDescribedRun(res.swPid, wallPid, res.confidence);
    if(existing){
        existing.src = attachPid; existing.dst = epPid;
        existing.autoLinked = true; existing.confidence = res.confidence; existing.protocol = wallPid ? 'MAC-WALLPORT' : 'MAC';
        _invalidateIdx();
        return { ok:true, swId:res.swId, ifName:res.ifName, wallPort:wallPid, created:false };
    }
    store.state.links.push(typeof _createLinkRecord === 'function'
        ? _createLinkRecord(attachPid, epPid, { autoLinked:true, confidence:res.confidence, protocol:wallPid ? 'MAC-WALLPORT' : 'MAC' })
        : { id:uid('l'), src:attachPid, dst:epPid, autoLinked:true, confidence:res.confidence, protocol:wallPid ? 'MAC-WALLPORT' : 'MAC' });
    _invalidateIdx();
    if(!store.state.ports[attachPid]) store.state.ports[attachPid] = {};
    if(!store.state.ports[epPid])     store.state.ports[epPid]     = {};
    return { ok:true, swId:res.swId, ifName:res.ifName, wallPort:wallPid, created:true };
}

// Layer 4c dell'auto-link — ASSOCIAZIONI WIRELESS dalla FDB. Un MAC endpoint appreso
// nella FDB di un apparato su una sua interfaccia WIRELESS (ieee80211/nome-radio) =
// client ASSOCIATO via onda a quell'apparato. Vendor-neutral, e valido soprattutto per
// l'apparato TUTT'UNO (router+AP+switch): la sua FDB contiene già i client wireless,
// appresi sulle radio invece che sulle porte ethernet. Crea l'onda radio↔radio (scelta
// utente A): il client scoperto riceve una radio-stazione e si aggancia alla radio
// dell'AP; il BSS si sceglie per MATCH VLAN (no-invenzioni: se non disambigua, nessun BSS
// → l'utente lo sceglie dal pannello). Manual-first: non tocca i link manuali, gestisce
// SOLO i propri (protocol 'WIFI-FDB'). Legge le cache di sessione popolate dal Sync
// (store._topoWifiIfsCache / _topoFdbCache / _topoFdbVlanCache). Muta store.state.links.
// @returns {{created:number, updated:number, pruned:number}}
export function _autoLinkWirelessAssoc(){
    const CONF_WIFI_FDB = 0.85;   // MAC appreso su radio nella FDB bridge (L2, diretto)
    const CONF_WIFI_STA = 0.90;   // l'AP o il controller elencano il client
    const CONF_WIFI_NBR = 0.80;   // vicino ARP/ND su radio (L3, un filo meno diretto)
    const WIFI_PROTOS = new Set(['WIFI-FDB', 'WIFI-NBR', 'WIFI-STA']);
    // ⚠️ `reasons` e `apsSeen`: il PERCHÉ, non solo l'esito. Prima questa funzione
    // rendeva tre zeri muti quando non trovava niente, e un utente vero (SOHO Zyxel,
    // SNMP muto) ha concluso «è rotto» e ha smesso di provare. Ogni `continue` qui
    // sotto è un cancello che si chiude in silenzio: ora si conta quale, e il Sync
    // lo racconta — la stessa regola che l'audit multi-sede applica già («ogni
    // controllo che non gira lascia il suo nome e il suo motivo»).
    const out = { created:0, updated:0, pruned:0, protocols:new Set(),
        apsSeen:0, clientsSeen:0,
        reasons: { noSignal:0, noSsid:0, clientNotInDoc:0, notLeaf:0, rejected:0, manualLink:0, apNotInDoc:0 } };
    if(typeof radioPid !== 'function') return out;   // libreria radio non caricata → no-op
    const _radiosLen = nd => (nd && Array.isArray(nd.radios)) ? nd.radios.length : 0;
    const _rejectedW = Array.isArray(store.state.rejectedAutoLinks) ? store.state.rejectedAutoLinks : [];
    const macToNode = _nodeByMacMap();
    const wifiAffirmed = new Set();   // client-radio-pid (ri)confermati questo giro
    const wifiApsSeen  = new Set();    // AP con evidenza fresca → pruning consentito solo lì
    // Le tabelle client dicono anche QUALE AP: con un controller non e' l'apparato interrogato. Ogni client va
    // sull'AP del documento col MAC (ethernet o radio) o col nome annunciato; senza AP annunciato, su chi parla.
    const staByAp = new Map();
    for(const dev of store.state.nodes){
        for(const s of (store._topoWifiStaCache && store._topoWifiStaCache[dev.id]) || []){
            let ap = dev;
            if(s.apMac || s.apIp){
                ap = macToNode.get(_normMacKey(s.apEthMac)) || macToNode.get(_normMacKey(s.apMac))
                    || (s.apName && store.state.nodes.find(x => x.name === s.apName || x.hostname === s.apName))
                    || (s.apIp && store.state.nodes.find(x => x.ip === s.apIp));
            }
            if(!ap || _radiosLen(ap) < 1){ out.reasons.apNotInDoc++; continue; }
            if(!staByAp.has(ap.id)) staByAp.set(ap.id, []);
            staByAp.get(ap.id).push(s.mac);
        }
    }
    for(const dev of store.state.nodes){
        if(_radiosLen(dev) < 1) continue;                                    // non trasmette onda: NON è un AP, non è un motivo
        out.apsSeen++;                                                       // da qui in giù è un apparato che DOVREBBE avere client
        const wifiIfs = (store._topoWifiIfsCache && store._topoWifiIfsCache[dev.id]) || [];
        const wifiNbr = (store._topoWifiNbrCache && store._topoWifiNbrCache[dev.id]) || [];
        const fdb     = (store._topoFdbCache && store._topoFdbCache[dev.id]) || {};
        const apList  = apSsidList(dev);
        // Segnale L3 (vicino su radio) SOLO se il device TRASMETTE un SSID: distingue un AP
        // da una stazione (che vedrebbe l'AP fra i propri vicini su wlan → direzione invertita).
        // Chiude anche il loop di feedback: la radio-stazione che aggiungiamo al client NON ha
        // SSID → al Sync successivo il client non viene mai scambiato per un AP.
        const nbrMacs = apList.length ? wifiNbr : [];
        const staMacs = staByAp.get(dev.id) || [];
        const hasSignal = (wifiIfs.length && Object.keys(fdb).length) || nbrMacs.length || staMacs.length;
        if(!hasSignal){
            // Due motivi DIVERSI, e la differenza è azionabile: se c'erano vicini su
            // radio ma nessun SSID dichiarato, il path L3 è stato spento e basta
            // dichiarare l'SSID; altrimenti l'AP non ha dato NIENTE (SNMP muto o
            // nessun client visto). Sommarli nasconderebbe la cura.
            if(!apList.length && wifiNbr.length) out.reasons.noSsid++;
            else out.reasons.noSignal++;
            continue;
        }
        wifiApsSeen.add(dev.id);
        const fdbVlan = (store._topoFdbVlanCache && store._topoFdbVlanCache[dev.id]) || {};
        const inTable = new Set(staMacs.map(m => _normMacKey(m)));
        const clients = [
            ...staMacs.map(m => ({ mac: m, vlan: null, source: 'station' })),
            ...collectWirelessClients({ fdb, wifiIfs, wifiNeighborMacs: nbrMacs, fdbVlan }).filter(c => !inTable.has(_normMacKey(c.mac))),
        ];
        for(const w of clients){
            out.clientsSeen++;
            const client = macToNode.get(_normMacKey(w.mac));
            if(!client){ out.reasons.clientNotInDoc++; continue; }           // MAC visto ma nessun nodo: manca «Scopri»
            if(client.id === dev.id) continue;                              // l'AP vede se stesso: non è un motivo
            if(!_isLeafEndpoint(client.type, client)){ out.reasons.notLeaf++; continue; }   // solo endpoint foglia (PC/telefono/…)
            // Assicura una radio-stazione sul client (idx 0), come nel modello manuale.
            if(_radiosLen(client) < 1) setRadioCount(client, 1);
            if(_radiosLen(client) < 1) continue;                             // radio non creabile → salta
            const clientPid = radioPid(client.id, 0);
            const { radioIdx, bssId } = resolveClientAssoc({ apSsidList: apList, vlan: w.vlan });
            const apPid = radioPid(dev.id, radioIdx);
            const pairKey = pairSig(apPid, clientPid);
            if(_rejectedW.includes(pairKey)){ out.reasons.rejected++; continue; }   // coppia rifiutata dall'utente
            const existing = store.state.links.find(l => _linkTouchesPort(l, clientPid));
            if(existing && !existing.autoLinked){ out.reasons.manualLink++; continue; }   // link manuale sul client → non toccare
            const proto = (w.source === 'neighbor') ? 'WIFI-NBR' : (w.source === 'station') ? 'WIFI-STA' : 'WIFI-FDB';
            const conf  = (w.source === 'neighbor') ? CONF_WIFI_NBR : (w.source === 'station') ? CONF_WIFI_STA : CONF_WIFI_FDB;
            wifiAffirmed.add(clientPid);
            out.protocols.add(proto);
            if(existing){
                existing.src = apPid; existing.dst = clientPid;
                existing.wireless = true; existing.autoLinked = true;
                existing.confidence = conf; existing.protocol = proto;
                if(bssId) existing.bss = bssId; else delete existing.bss;
                out.updated++;
            } else {
                const rec = (typeof _createLinkRecord === 'function')
                    ? _createLinkRecord(apPid, clientPid, { wireless:true, autoLinked:true, confidence:conf, protocol:proto })
                    : { id:uid('l'), src:apPid, dst:clientPid, wireless:true, autoLinked:true, confidence:conf, protocol:proto };
                if(bssId) rec.bss = bssId;
                store.state.links.push(rec);
                out.created++;
            }
        }
    }
    // Prune manual-first: un'onda WIFI-FDB AUTO il cui AP è stato ri-scansionato ORA ma il
    // client non è più fra gli associati (spostato su ethernet o sparito) va rimossa. Solo
    // i nostri auto-link, solo dove c'è evidenza fresca sull'AP (niente falso-prune se
    // l'AP non è stato interrogato questo giro).
    if(wifiApsSeen.size){
        const before = store.state.links.length;
        store.state.links = store.state.links.filter(l => {
            if(!l || !WIFI_PROTOS.has(l.protocol) || !l.autoLinked) return true;
            const nA = getPortNodeId(l.src), nB = getPortNodeId(l.dst);
            const apId = (nA && wifiApsSeen.has(nA)) ? nA : ((nB && wifiApsSeen.has(nB)) ? nB : null);
            if(!apId) return true;                                           // nessuna evidenza fresca sull'AP → non toccare
            const clientPid = (apId === nA) ? l.dst : l.src;
            return wifiAffirmed.has(clientPid);                             // confermato ORA? tieni : scarta
        });
        out.pruned = before - store.state.links.length;
    }
    if(out.created || out.updated || out.pruned){
        _invalidateIdx();
        console.log(`[AutoLink] associazioni wireless (FDB su radio): +${out.created} · agg ${out.updated} · rimosse ${out.pruned}`);
    }
    return out;
}

// Handler del pulsante "Tenta collegamento automatico" (pannello proprietà endpoint).
// Esito esplicito via toast; aggiorna la vista solo se ha creato/modificato un link.
async function _autoLinkEndpointUI(){
    if(!store.selId){ return; }
    // Prima assicura inventario porte SNMP (ifName/alias) per il matching.
    await _refreshSnmpPortInventory(false);
    let r = _autoLinkEndpoint(store.selId);
    // Se la cache FDB è assente/stantia, aggiorna on-demand e ritenta una volta.
    if(!r.ok && (r.reason==='mac-not-in-fdb' || r.reason==='port-not-found')){
        const info = await _refreshTopoFdbCache(true);
        if(info.refreshed > 0){
            await _refreshSnmpPortInventory(false);
            r = _autoLinkEndpoint(store.selId);
        }
    }
    if(r.ok){
        const sw = nodeById(r.swId);
        markDirty(); renderAll(); renderCables();
        _showToast(t('msg.net.linkedTo',{sw:sw?.name||sw?.hostname||r.swId,ifName:r.ifName}), 'ok');
        return;
    }
    const msg = {
        'no-mac':            t('msg.net.alNoMac'),
        'mac-not-in-fdb':    t('msg.net.alMacNotInFdb'),
        'mac-multi-switch':  t('msg.net.alMacMultiSwitch'),
        'port-trunk':        t('msg.net.alPortTrunk'),
        'port-uplink':       t('msg.net.alPortUplink'),
        'port-not-found':    t('msg.net.alPortNotFound'),
        'manual-link':       t('msg.net.alManualLink'),
        'outlet-occupied':   t('msg.net.alOutletOccupied'),
        'outlet-conflict':   t('msg.net.alOutletConflict'),
        'tipo-non-endpoint': t('msg.net.alNotEndpoint'),
    }[r.reason] || t('msg.net.alFailed');
    _showToast(msg, r.reason==='manual-link' ? 'ok' : 'warn');
}

export function _autoLinkDiagText(diag){
    if(!diag) return '';
    const parts = [];
    if(diag.candidatesTotal != null) parts.push(`${diag.candidatesOverThr||0}/${diag.candidatesTotal} candidati sopra soglia`);
    if(diag.endpointReasons){
        const labels = {
            'no-mac':'senza MAC',
            'mac-not-in-fdb':'MAC non in FDB',
            'mac-multi-switch':'MAC su piu switch',
            'port-uplink':'porta con molti MAC',
            'port-trunk':'MAC dietro trunk/uplink',
            'port-not-found':'porta non risolta',
            'manual-link':'link manuale',
            'outlet-occupied':'presa con piu dispositivi',
            'outlet-conflict':'descrizione e disegno in disaccordo',
            'tipo-non-endpoint':'non endpoint'
        };
        const top = Object.entries(diag.endpointReasons)
            .sort((a,b)=>b[1]-a[1])
            .slice(0,3)
            .map(([k,v])=>`${labels[k]||k}: ${v}`);
        if(top.length) parts.push(top.join(' · '));
    }
    // Vicini annunciati che non sono diventati un cavo: si dicono, e si dicono
    // DISTINTI. «Non lo conosco» si chiude scansionando, «non ho saputo leggerlo»
    // si chiude scrivendo codice: sommarli li nasconde tutti e due.
    if(diag.neighborReasons){
        const nr = Object.entries(diag.neighborReasons).filter(([,v]) => v > 0);
        if(nr.length){
            const tot = nr.reduce((s,[,v]) => s+v, 0);
            // ⚠️ `t()` su chiave assente restituisce LA CHIAVE, non stringa vuota: un
            // `||` non basterebbe e in pagina finirebbe «msg.net.alNb_qualcosa». Per un
            // motivo che non conosciamo ancora si mostra il suo nome, che è leggibile.
            const _lbl = k => { const key = 'msg.net.alNb_' + k; const s = t(key); return s === key ? k : s; };
            const det = nr.sort((a,b)=>b[1]-a[1])
                .map(([k,v]) => `${_lbl(k)}: ${v}`).join(' · ');
            parts.push(`${tot} ${t('msg.net.alNbUnresolved')} (${det})`);
        }
    }
    // Wireless: se c'erano AP da cui aspettarsi client (`apsSeen`) ma sono uscite
    // zero onde, si dice PERCHÉ invece dei tre zeri muti di prima. Stessa forma dei
    // vicini L3 qui sopra: `t()` con fallback al nome della chiave, così un motivo
    // nuovo resta leggibile anche prima di avere la sua traduzione.
    if(diag.wifiAssoc && diag.wifiAssoc.apsSeen > 0){
        const w = diag.wifiAssoc;
        if(w.created || w.updated){
            parts.push(`${t('msg.net.alWifiMade')}: +${w.created||0}${w.updated?(' / '+w.updated):''}`);
        } else {
            const _lbl = k => { const key = 'msg.net.alWifi_' + k; const s = t(key); return s === key ? k : s; };
            const det = Object.entries(w.reasons || {})
                .filter(([,v]) => v > 0)
                .sort((a,b) => b[1] - a[1])
                .map(([k,v]) => `${_lbl(k)}: ${v}`);
            const lead = t('msg.net.alWifiNone');   // «nessuna associazione wireless (N AP)»
            parts.push(det.length
                ? `${lead} (${w.apsSeen}): ${det.join(' · ')}`
                : `${lead} (${w.apsSeen})`);
        }
    }
    // Due cavi fra gli stessi apparati senza aggregato misurato: NON è un LAG, e non
    // si scrive niente sulle porte — ma la coincidenza si dice, perché può essere un
    // bundle che l'apparato non dichiara o una ridondanza con spanning-tree, e a
    // deciderlo è chi conosce la rete.
    if(diag.parallelNoLag > 0) parts.push(`${diag.parallelNoLag} ${t('msg.net.alParallelNoLag')}`);
    if(Array.isArray(diag.reasons) && diag.reasons.length) parts.push(diag.reasons.slice(0,2).join(' · '));
    return parts.join(' · ');
}

/**
 * Scoperta automatica e trasparente dei collegamenti fisici.
 *
 * Algoritmo multi-layer:
 *  1. Costruisce indice MAC globale da dati SNMP già importati (ifPhysAddress)
 *  2. Per ogni nodo SNMP: interroga /api/topology (LLDP + CDP + MAC FDB + ARP)
 *  3. Layer LLDP/CDP: trova nodo remoto + porte → confidence 0.97/0.90
 *  4. Layer MAC FDB : MAC appreso → interfaccia remota nota → confidence 0.72
 *  5. Layer ARP-MAC : MAC da FDB + ARP IP→MAC (router/L3) → endpoint a 1 porta
 *  6. Deduplica candidati (A↔B == B↔A, tiene la confidence più alta)
 *  7. Applica candidati ≥ 0.80: crea cavi {autoLinked, confidence, protocol}
 *     senza toccare i cavi creati manualmente
 *
 * @param {string[]|null} nodeIds — null = tutti i nodi SNMP del progetto
 * @returns {{ created: number, updated: number, lagGroups: number, protocols: Set<string>, pruned: number }}
 */
async function _autoDiscoverLinks(nodeIds, opts){
    const CONF_LLDP = 0.97;
    const CONF_CDP  = 0.90;
    const CONF_MAC  = 0.72;   // sotto soglia: non auto-crea
    const THRESHOLD = 0.80;
    console.log(`[AutoLink] avviato - nodeIds=${nodeIds?nodeIds.join(','):'tutti'}`);
    const _findNodeByIp = ip => store.state.nodes.find(x => ((x.ip||'').trim()===ip) || ((x.integration?.host||'').trim()===ip)) || null;
    const _isIPv4 = ip => /^\d{1,3}(\.\d{1,3}){3}$/.test(String(ip||'').trim());
    const diag = {
        targets:0, topoOk:0, neighborsSeen:0, fdbEntries:0, arpEntries:0,
        candidatesTotal:0, candidatesOverThr:0, byProto:{}, endpointReasons:{}, reasons:[]
    };
    // Adiacenze senza porta viste in QUESTO giro. Si sostituiscono in blocco a fine
    // corsa: un Sync è una fotografia, e una fotografia non si somma alla precedente.
    const _adjSeen = [];
    // Vicini annunciati in QUESTO giro ma arrivati ATTRAVERSO un segmento (lib/correlate.js,
    // neighborBehindSegment): non sono all'altro capo del cavo, e i cavi che li agganciavano a
    // quella porta (scritti da un giro che non lo sapeva) vanno tolti — v. «dietro un segmento».
    const _behindSeen = [];

    const _portNodeId = pid => getPortNodeId(pid);
    const _pairSig = win.pairSig; // lib/correlate.js (logica invariata)
    const _hasLagPrefix = g => g.startsWith('snmp-lag-') || g.startsWith('lldp-lag-');
    const _lagRefByPort = pid => {
        const p = store.state.ports[pid] || {};
        const nid = _portNodeId(pid);
        const g = String(p.lagGroup || '').trim();
        if(g && _hasLagPrefix(g)) return { key: `${nid}::${g}`, gid: g };
        const lid = parseInt(p.lagId || 0, 10);
        if(lid > 0){
            const sg = `snmp-lag-${nid}-${lid}`;
            return { key: `${nid}::${sg}`, gid: sg };
        }
        return null;
    };
    const _logicalRefByPort = pid => {
        const lag = _lagRefByPort(pid);
        return lag ? { ref:`L:${lag.key}`, isLag:true } : { ref:`P:${pid}`, isLag:false };
    };
    const _candLogicalMeta = cand => {
        const s = _logicalRefByPort(cand.src);
        const d = _logicalRefByPort(cand.dst);
        const sn = _portNodeId(cand.src);
        const dn = _portNodeId(cand.dst);
        // Un LAG (LACP/EtherChannel) aggrega su DUE apparati ATTIVI. Se un capo e'
        // passivo o pass-through (patch panel, presa, VoIP, media converter) il link
        // NON e' un membro LAG: al piu' trasporta un cavo-membro tra gli switch.
        const _lagEnds = (typeof isLagEligibleType==='function')
            ? (isLagEligibleType(TYPES[nodeById(sn)?.type]) && isLagEligibleType(TYPES[nodeById(dn)?.type]))
            : true;
        let key;
        if(s.isLag && d.isLag) key = _pairSig(s.ref, d.ref);
        else if(s.isLag)       key = _pairSig(s.ref, `N:${dn}`);
        else if(d.isLag)       key = _pairSig(`N:${sn}`, d.ref);
        else                   key = _pairSig(s.ref, d.ref);
        return {
            key,
            lagLogical: !!(s.isLag || d.isLag) && _lagEnds,
        };
    };
    // L2L3-M3: risolve le trunkVlans per la PORTA specifica del link (il suo Po),
    // non il primo trunk qualsiasi (multi-Po). La parte impura (lookup porta) sta qui;
    // la scelta dell'aggregatore e' nel puro _lagTrunkVlansForPortLag.
    const _getNodeTrunkVlans = (nodeId, pid) => {
        const n = nodeById(nodeId);
        if(!n || !n.integration) return [];
        const pp = pid ? store.state.ports[pid] : null;
        return _lagTrunkVlansForPortLag(n.integration, pp && pp.lagId);
    };
    const _applyLinkTrunkMeta = (linkObj, srcPid, dstPid) => {
        const srcPi = store.state.ports[srcPid] || {};
        const dstPi = store.state.ports[dstPid] || {};
        let autoTrunk = !!(srcPi.isTrunk || dstPi.isTrunk);
        let fromLag = [];

        const srcLag = _lagRefByPort(srcPid);
        const dstLag = _lagRefByPort(dstPid);
        if(srcLag || dstLag){
            const vSrc = _getNodeTrunkVlans(_portNodeId(srcPid), srcPid);
            const vDst = _getNodeTrunkVlans(_portNodeId(dstPid), dstPid);
            if(vSrc.length || vDst.length){
                autoTrunk = true;
                fromLag = [...new Set([ ...vSrc, ...vDst ])].sort((a,b)=>a-b);
            }
        }

        if(!autoTrunk) return;
        linkObj.mode = 'trunk';
        const allV = [...new Set([
            ...(srcPi.trunkVlans || []),
            ...(dstPi.trunkVlans || []),
            ...fromLag,
        ])].sort((a,b)=>a-b);
        if(allV.length) linkObj.trunkVlans = _vlansToRangeStr(allV);
    };

    let _skippedDown = 0;
    const targets = store.state.nodes.filter(n => {
        if(nodeIds && !nodeIds.includes(n.id)) return false;
        if(!hasSnmpTarget(n)) return false;
        // Salta i device già risultati irraggiungibili al Sync precedente: una walk
        // topologia su un host morto costa ~10s di timeout a vuoto. snmpStatus è
        // aggiornato dal poll che precede sempre l'auto-discovery.
        if(n.snmpStatus === 'err'){ _skippedDown++; return false; }
        return true;
    });
    diag.targets = targets.length;
    diag.skippedDown = _skippedDown;
    if(_skippedDown) console.log(`[AutoLink] saltati ${_skippedDown} device irraggiungibili (snmpStatus=err)`);
    if(!targets.length){
        diag.reasons.push(t('pnl.sys.diagNoSnmpHost'));
        return { created:0, updated:0, lagGroups:0, protocols:new Set(), pruned:0, diag };
    }

    // ---- Layer 0: indice MAC globale da porte SNMP gia importate ------------
    // macMap: { "aa:bb:cc:dd:ee:ff" -> { nodeId, portId } }
    const macMap = {};
    for(const [pid, pi] of Object.entries(store.state.ports)){
        const mac = String(pi?.mac || '').toLowerCase();
        if(!mac || mac === '00:00:00:00:00:00') continue;
        macMap[mac] = { nodeId:_portNodeId(pid), portId:pid };
    }
    const arpByMac = {};

    // ---- Contesto progetto minimale per correlazione lato server ---------------
    // Inviato a ogni chiamata /api/topology: il server esegue buildNeighborCandidates
    // e restituisce suggestedLinks già pronti. Solo i campi necessari per il match.
    const _projCtxNodes = store.state.nodes.map(n => ({
        id:       n.id,
        type:     n.type || '',
        hostname: n.hostname || '',
        name:     n.name     || '',
        ip:       n.ip       || '',
        ports:    n.ports,
        mac:      n.mac      || '',
        isLeafEndpoint: _isLeafEndpoint(n.type, n),
        isPassive: !!TYPES[n.type]?.isPassive,
        isActive: !!TYPES[n.type]?.isActive,
        integration: { host: (n.integration?.host || '') },
    }));
    const _projCtxPorts = {};
    for(const [pid, pi] of Object.entries(store.state.ports)){
        _projCtxPorts[pid] = {
            ifName:   pi.ifName   || '',
            alias:    pi.alias    || '',
            lagId:    pi.lagId    || 0,
            lagGroup: pi.lagGroup || '',
            mac:      pi.mac      || '',
            isTrunk:  !!pi.isTrunk,
            sharedSegmentRole: pi.sharedSegmentRole || '',
        };
    }
    const _projCtxLagGroups = store.state.lagGroups || {};

    // ---- Candidati fisici deduplicati per coppia porta-porta -----------------
    // Accumulatore puro in lib/correlate.js (dedup per coppia, miglior confidenza).
    const _cset = win.createCandidateSet();
    let historyAdded = 0;
    // Runs drawn from a description that no longer holds go first; then where every outlet cable stands before the Sync.
    const droppedRuns = _dropStaleDescribedRuns();
    const redrawnRuns = _redrawDescribedRuns();
    const outletBefore = new Map();
    for(const n of store.state.nodes){
        const c = _isLeafEndpoint(n.type, n) ? _outletCableOf(`${n.id}-1`) : null;
        if(c) outletBefore.set(n.id, c.wp);
    }
    // A monitoring round takes no undo point of its own: it gets one before it moves a cable off an outlet.
    let undoTaken = !(opts && opts.silent);

    // A cable «switch port ↔ endpoint» deduced from a MAC or announced over LLDP/CDP, on a port that serves a wall
    // outlet, goes to the outlet. `_viaPort` keeps the switch port each rewritten pair was learned on, for the apply step.
    // An announcement is left as it is when the drawn run already ends on that device (`_joinedByPassiveRun`, below).
    const _viaPort = new Map();
    const addCandidate = (srcPort, dstPort, conf, proto) => {
        const announced = /^(LLDP|CDP)/.test(String(proto || ''));
        if(announced || proto === 'MAC' || proto === 'ARP-MAC' || proto === 'MAC+ARP'){
            for(const [swPid, epPid] of [[srcPort, dstPort], [dstPort, srcPort]]){
                const ep = getNodeByPortId(epPid), sw = getNodeByPortId(swPid);
                if(!ep || !sw || _isLeafEndpoint(sw.type, sw)) continue;
                // A switch or a router that announces itself keeps its direct cable.
                if(announced && (!_isLeafEndpoint(ep.type, ep) || _joinedByPassiveRun(swPid, epPid))) continue;
                const verdict = _outletForPort(swPid);
                const wp = verdict.outlet;
                if(verdict.conflict && _isLeafEndpoint(ep.type, ep)){ diag.endpointReasons['outlet-conflict'] = (diag.endpointReasons['outlet-conflict'] || 0) + 1; return false; }
                if(!wp && !verdict.conflict) continue;
                // Only an ENDPOINT can be what is plugged into the outlet. A server or another switch seen there gets no
                // cable from its MAC: the switch port already has one, to the run.
                if(!_isLeafEndpoint(ep.type, ep)){ diag.endpointReasons['port-trunk'] = (diag.endpointReasons['port-trunk'] || 0) + 1; return false; }
                const key = _pairSig(wp, epPid);
                _viaPort.set(key, { swPid, epPid, announced: announced || !!_viaPort.get(key)?.announced });
                return _cset.add(wp, epPid, conf, 'MAC-WALLPORT');
            }
        }
        return _cset.add(srcPort, dstPort, conf, proto);
    };

    // ---- Layer 1+2: LLDP/CDP + Layer 3: MAC FDB ------------------------------
    // Le /api/topology sono I/O di RETE: girano in PARALLELO a blocchi (come la
    // fase di poll) → un device SNMP lento non sequenzializza piu' l'intero Sync.
    // Root cause storica: un firewall che risponde a sysName ma va in timeout su
    // OGNI tabella costava da solo ~70s (ora cappato lato server a ~15-18s); in
    // sequenza su N device bloccava la ricostruzione della topologia. L'ELABORAZIONE
    // dei risultati resta SEQUENZIALE, in ordine di `targets`, cosi' le accumulazioni
    // (candidati, backfill ifName, cache FDB) restano DETERMINISTICHE (golden invariato).
    // AbortController: un endpoint appeso non puo' incollare il Sync all'infinito
    // (il server ha il proprio deadline; qui c'e' la cintura lato client).
    const _TOPO_BATCH = 5;
    const _TOPO_FETCH_TIMEOUT_MS = 60000;
    const _fetchTopoFor = async n => {
        const cfg  = n.integration || {};
        const host = snmpTargetHost(n);
        const ctrl  = (typeof AbortController === 'function') ? new AbortController() : null;
        const timer = ctrl ? setTimeout(() => { try{ ctrl.abort(); }catch(_){} }, _TOPO_FETCH_TIMEOUT_MS) : null;
        try{
            const r = await fetch('/api/topology', {
                method:'POST',
                headers:{'Content-Type':'application/json'},
                signal: ctrl ? ctrl.signal : undefined,
                body: JSON.stringify({
                    driver:  cfg.driver  || 'snmp-v2c',
                    host,
                    port:    cfg.port    || 161,
                    timeout: cfg.timeout || 5,
                    community:  cfg.community  || 'public',
                    v3user:     cfg.v3user     || '',
                    v3authProto:cfg.v3authProto|| 'SHA',
                    v3authPass: cfg.v3authPass || '',
                    v3privProto:cfg.v3privProto|| 'AES',
                    v3privPass: cfg.v3privPass || '',
                    v3secLevel: cfg.v3secLevel || 'authPriv',
                    // Contesto progetto per correlazione lato server
                    srcNodeId:        n.id,
                    projectNodes:     _projCtxNodes,
                    projectPorts:     _projCtxPorts,
                    projectLagGroups: _projCtxLagGroups,
                })
            });
            return { n, host, data: await r.json() };
        } catch(e) {
            console.warn(`[AutoLink] fetch ${n.name||host}: ${e.message}`);
            return { n, host, data: null };
        } finally {
            if(timer) clearTimeout(timer);
        }
    };
    const _topoResults = [];
    for(let _b=0; _b<targets.length; _b+=_TOPO_BATCH){
        const _chunk = await Promise.all(targets.slice(_b, _b+_TOPO_BATCH).map(_fetchTopoFor));
        for(const _res of _chunk) _topoResults.push(_res);
    }

    for(const { n, host, data } of _topoResults){
        if(!data || !data.ok) continue;
        // Dopo un failover l'indirizzo del CLUSTER risponde con l'altra unita': i suoi vicini, la sua FDB e la
        // sua ARP sono dell'altra unita', non del nodo che il documento tiene su quell'indirizzo. Crederci per
        // quel nodo disegnava un SECONDO cavo sulla stessa porta (il firewall B verso la porta dello switch
        // dove e' attaccato il firewall A). Solo se e' DIMOSTRATO (lib/ha-failover.js: serie riconfermata,
        // non bloccata, e di un membro dello stesso cluster): un apparato sostituito resta del suo nodo.
        // L'altra unita' ha il suo cavo, che si vede dallo switch.
        const _otherUnit = answeredByHaPartner(n, store.state.nodes, x => (x && (x.name || x.hostname || x.id)) || '');
        if(_otherUnit){
            diag.answeredByPartner = (diag.answeredByPartner || 0) + 1;
            console.log(`[AutoLink] ${n.name||host}: risponde un'altra unita' dello stesso cluster${_otherUnit.realName ? ` (${_otherUnit.realName})` : ''} — i suoi vicini non sono di questo nodo, non si usano`);
            continue;
        }
        diag.topoOk++;
        diag.neighborsSeen += (data.neighbors || []).length;
        const arpTableRaw = win._normalizeFdbTable(data.arpTable || {});
        // Fase 2 (presenza onesta cross-subnet): l'ARP di questo router/switch L3
        // (ipNetToMedia/ipNetToPhysicalTable) prova che gli host sulle SUE VLAN sono
        // VIVI (adiacenza L3) → li rende verdi anche cross-subnet SENZA pingarli. Lo
        // persistiamo per-device in store._topoArpCache (come _topoFdbCache) così la
        // passata di presenza (buildSnmpSnapshot) può consumarlo senza ri-pollare.
        const arpDev = {};
        for(const [mac, ip] of Object.entries(arpTableRaw)){
            const ip4 = String(ip || '').trim();
            if(!_isIPv4(ip4)) continue;
            if(!arpByMac[mac]) arpByMac[mac] = ip4;
            arpDev[mac] = ip4;
        }
        store._topoArpCache[n.id] = arpDev;
        diag.arpEntries += Object.keys(arpTableRaw).length;

        // ND discovery (presenza onesta cross-subnet, gemella dell'ARP sopra ma IPv6):
        // i vicini ND di questo router/switch L3 (ipNetToPhysicalTable, data.ndTable
        // = { mac -> [ip6…] }) provano che quei MAC sono VIVI dietro di lui → verdi
        // cross-subnet SENZA pingarli, anche IPv6-only. Riduco a MAC→ip6 rappresentativo
        // (pickBestIp6 = preferisci global/ULA; fallback al 1° canonico così un vicino
        // solo link-local conta comunque come "MAC vivo") e normalizzo le chiavi MAC
        // con lo STESSO _normalizeFdbTable del ramo ARP, così combaciano coi MAC
        // documentati. La passata di presenza consuma questo SOLO come observedMacs.
        const ndDev = {};
        for(const [mac, list] of Object.entries((data.ndTable && typeof data.ndTable === 'object') ? data.ndTable : {})){
            if(!Array.isArray(list) || !list.length) continue;
            ndDev[mac] = pickBestIp6(list) || canonicalizeIpv6(list[0]) || '';
        }
        store._topoNdCache[n.id] = win._normalizeFdbTable(ndDev);
        diag.ndEntries = (diag.ndEntries || 0) + Object.keys(ndDev).length;

        // Backfill ifName VENDOR-NEUTRAL (manual-first): allinea la porta DOCUMENTATA
        // all'interfaccia reale usando il vicino LLDP/CDP come segnale AUTOREVOLE, non
        // posizionale. Se con il nodo remoto esiste un UNICO cavo MANUALE su una porta di
        // n SENZA ifName, quella porta E' <nb.localPort> → le assegna l'ifName reale e
        // libera la porta che l'aveva preso per POSIZIONE (applyPollResult arricchisce le
        // porte libere per indice; l'ifName vero puo' finire su quella sbagliata). Cosi' i
        // Sync successivi combaciano per ifName → stato/porta autorevoli su QUALSIASI
        // vendor (nessuna assunzione di lab/vendor: usa la normalizzazione nomi cross-
        // vendor _ifNameMeta + LLDP/CDP standard). NON tocca la topologia (il cavo resta)
        // ne' i campi manuali (vlan/status). Ambiguo (LAG/multi-cavo verso lo stesso nodo)
        // o gia' allineato o senza prova → non tocca. Bare-global + typeof (ratchet).
        if(typeof _ifNameMeta === 'function' && typeof _findPortByIfName === 'function'){
            for(const nb of (data.neighbors || [])){
                const rem = _matchNodeByIdent(nb.remoteDevice, nb.remoteIP);
                if(!rem || !nb.localPort) continue;
                const meta = _ifNameMeta(nb.localPort);
                if(!meta || meta.isMac) continue;               // port-id MAC → non abbinabile
                let pManual = null, manualCount = 0;
                for(const l of (store.state.links || [])){
                    if(!l || l.autoLinked || !l.src || !l.dst) continue;
                    const sN = _portNodeId(l.src), dN = _portNodeId(l.dst);
                    let myPort = null;
                    if(sN === n.id && dN === rem.id) myPort = l.src;
                    else if(dN === n.id && sN === rem.id) myPort = l.dst;
                    if(!myPort) continue;
                    const pi = store.state.ports[myPort];
                    if(!pi || !String(pi.ifName || '').trim()){ pManual = myPort; manualCount++; }
                }
                if(manualCount !== 1) continue;                 // 0 o >1 → ambiguo, non toccare
                const posPid = _findPortByIfName(n.id, nb.localPort);
                if(posPid === pManual) continue;                // gia' allineato
                // Usa l'ifName in FORMA SNMP: applyPollResult confronta gli ifName per
                // match ESATTO (lowercase), non con la normalizzazione vendor-neutral, quindi
                // il nome BREVE LLDP ("Gi1/1") non combacerebbe con quello SNMP
                // ("GigabitEthernet1/1"). La porta posizionale (posPid) ha gia' la forma
                // SNMP giusta → la si sposta; senza posPid si ripiega sul nome LLDP.
                const realIfName = (posPid && store.state.ports[posPid] && store.state.ports[posPid].ifName) || nb.localPort;
                if(posPid && store.state.ports[posPid]){        // libera la porta posizionale
                    const pp = store.state.ports[posPid];
                    for(const k of ['ifName','mac','isTrunk','trunkVlans','lagId','lagIfIndex','speed']) delete pp[k];
                }
                if(!store.state.ports[pManual]) store.state.ports[pManual] = {};
                store.state.ports[pManual].ifName = realIfName;   // backfill autorevole (forma SNMP)
                diag.ifNameBackfills = (diag.ifNameBackfills || 0) + 1;
            }
        }

        // Cosa dice la tabella MAC di QUESTO switch su ciascuna porta (lib/correlate.js, <script> globali: niente `win.`, il cricchetto del
        // ponte non cresce). Serve al fallback LLDP qui sotto e al ramo FDB piu' avanti: un annuncio o un MAC che arriva su una porta
        // dove si impara anche un apparato di rete documentato (o piu' di 4 MAC) sta DIETRO quel segmento, non alla fine di un cavo.
        const _segEv = (typeof buildSegmentEvidence === 'function' && typeof buildPortIndex === 'function' && data.fdbTable)
            ? buildSegmentEvidence(n.id, data.fdbTable, _projCtxNodes, buildPortIndex(_projCtxPorts, _projCtxLagGroups)) : null;

        // Layer 1+2: LLDP/CDP — usa i candidati già calcolati dal server se disponibili,
        // altrimenti esegue il matching client-side (fallback, comportamento precedente).
        if(Array.isArray(data.suggestedLinks) && data.suggestedLinks.length > 0){
            // L2L3-A1: i candidati ENDPOINT via FDB/ARP calcolati dal server non conoscono
            // le porte di transito (il server non riceve isTrunk/sharedSegmentRole/lagGroup
            // né i link documentati). Applica QUI la stessa esclusione del resolver client
            // (_isTransitPort): un endpoint/VM non sta MAI su una porta trunk/uplink/LAG.
            // I link INFRASTRUTTURALI (LLDP/CDP/MAC-UPLINK) restano intatti: un uplink STA
            // sul trunk. Senza questo filtro un endpoint finiva cablato su un trunk
            // "tranquillo" e generava churn prune/ricrea nello stesso Sync. Audit 2026-07-21.
            const _epProto = p => (p === 'MAC' || p === 'ARP-MAC' || p === 'MAC+ARP');
            const _slHitsTransit = sl => {
                if(!_epProto(String(sl.protocol || ''))) return false;
                for(const pid of [sl.src, sl.dst]){
                    if(!pid) continue;
                    const nid = _portNodeId(pid);
                    const nd = nid ? nodeById(nid) : null;
                    if(nd && !_isLeafEndpoint(nd.type, nd) && _isTransitPort(pid, nid)) return true;
                }
                return false;
            };
            for(const sl of data.suggestedLinks){
                if(_slHitsTransit(sl)){
                    diag.endpointReasons['port-trunk'] = (diag.endpointReasons['port-trunk'] || 0) + 1;
                    continue;
                }
                addCandidate(sl.src, sl.dst, sl.confidence, sl.protocol);
            }
        } else {
            // Fallback: matching LLDP/CDP lato browser
            // Stessa prova del server: l'annuncio che arriva attraverso un segmento non e' un cavo.
            for(const nb of (data.neighbors || [])){
                let remNode = _matchNodeByIdent(nb.remoteDevice, nb.remoteIP);
                // Fallback match-by-MAC: alcuni device (es. Zyxel) annunciano i vicini
                // solo col chassis-id MAC, senza sysName/IP.
                if(!remNode){
                    const cand = [nb.remoteMac, nb.remoteDevice].map(win._normMacKey).find(Boolean);
                    if(cand){
                        const hit = macMap[cand];
                        remNode = hit ? nodeById(hit.nodeId) : store.state.nodes.find(x=>win._normMacKey(x.mac)===cand);
                    }
                }
                if(!remNode){
                    console.log(`[AutoLink] remoto non trovato "${nb.remoteDevice}" / "${nb.remoteIP}" / mac:"${nb.remoteMac||''}"`);
                    continue;
                }
                const lp = _findPortByIfName(n.id, nb.localPort);
                const _behind = _segEv && lp ? neighborBehindSegment(remNode, lp, _segEv) : '';
                if(_behind){
                    diag.neighborReasons = diag.neighborReasons || {};
                    diag.neighborReasons['behind-segment'] = (diag.neighborReasons['behind-segment'] || 0) + 1;
                    _behindSeen.push({ localPortId: lp, remoteNodeId: remNode.id, segment: _behind });
                    continue;
                }
                let rp = _findPortByIfName(remNode.id, nb.remotePort);
                if(!rp){
                    const remPorts = remNode.ports !== undefined ? remNode.ports : (TYPES[remNode.type]?.ports || 0);
                    if(remPorts === 1 || _isLeafEndpoint(remNode.type, remNode)) rp = `${remNode.id}-1`;
                }
                const conf = nb.protocol === 'LLDP' ? CONF_LLDP : nb.protocol === 'CDP' ? CONF_CDP : 0.70;
                addCandidate(lp, rp, conf, nb.protocol);
            }
        }

        const fdbTable = win._normalizeFdbTable(data.fdbTable || {});
        store._topoFdbCache[n.id] = fdbTable; // cache per auto-link endpoint on-demand (senza ri-poll)
        _noteUnreadVlans(n, data);
        store._topoFdbVlanCache[n.id] = win.normalizeFdbVlan(data.fdbVlan || {}, win._normMacKey); // VLAN-per-MAC (Drift guest)
        store._topoWifiIfsCache[n.id] = Array.isArray(data.wifiIfs) ? data.wifiIfs.slice() : []; // ifName wireless (Layer 4c: assoc. da FDB su radio)
        store._topoWifiNbrCache[n.id] = Array.isArray(data.wifiNeighborMacs) ? data.wifiNeighborMacs.map(m => _normMacKey(m)).filter(Boolean) : []; // MAC-vicini su radio (Layer 4c L3)
        store._topoWifiStaCache[n.id] = Array.isArray(data.wifiStations) ? data.wifiStations : []; // client dalle tabelle del produttore (anche per conto di altri AP)
        // Cache neighbors LLDP/CDP: il pulsante Topologia la riuserà senza rifare le chiamate
        store._topoNeighborsCache[n.id] = {
            ts: Date.now(),
            deviceHostname: data.hostname || host,
            deviceIP: host,
            neighbors: data.neighbors || [],
        };
        // Persistenza manual-first: la cache viaggia col progetto (store.state.topoCache,
        // stesso oggetto della variabile di sessione) → alla riapertura la
        // topologia e' subito disponibile senza rifare il Sync.
        if(store.state.topoCache !== store._topoNeighborsCache) store.state.topoCache = store._topoNeighborsCache;
        diag.fdbEntries += Object.keys(fdbTable).length;
        // Quanti MAC sono appresi su ciascuna porta dello switch: una porta con
        // pochi MAC è "access" (connessione diretta probabile), una con molti è
        // un uplink/trunk (ambiguo) → usata per la confidence adattiva.
        const macsPerIf = {};
        for(const ifn of Object.values(fdbTable)) macsPerIf[ifn] = (macsPerIf[ifn]||0)+1;
        for(const [mac, ifNameOnSwitch] of Object.entries(fdbTable)){
            const remEntry = macMap[String(mac || '').toLowerCase()];
            const lp = _findPortByIfName(n.id, ifNameOnSwitch);
            if(!lp) continue;
            const learnedOnPort = macsPerIf[ifNameOnSwitch] || 0;
            const ipFromArp = arpByMac[String(mac || '').toLowerCase()] || '';
            if(_recordDiscoveryObservation({
                mac,
                ip: ipFromArp,
                switchId: n.id,
                switchName: n.name || n.hostname || host,
                portId: lp,
                ifName: ifNameOnSwitch,
                source: ipFromArp ? 'FDB+ARP' : 'FDB',
                confidence: learnedOnPort <= 2 ? 0.83 : CONF_MAC
            })) historyAdded++;
            // GAP 3 — porta shared-segment (>4 MAC): dietro c'è quasi certamente
            // uno switch non gestito/AP. Nessuna inferenza punto-punto da qui:
            // i device NON sono collegati direttamente, sono DIETRO il segmento.
            // (L'osservazione discovery sopra resta registrata per la history;
            // il workflow dedicato è "Segmento L2 condiviso".)
            // NOTA: stesso comportamento del pure layer buildFdbCandidates —
            // questo mirror è necessario perché il cset tiene la confidence
            // MASSIMA per coppia: senza mirror il client riallargherebbe le
            // soglie strette applicate dal server.
            if(learnedOnPort > 4) continue;

            // Porta di TRANSITO (trunk/LAG/uplink verso altro apparato): il MAC
            // e' trasportato dal collegamento (es. VM su una VLAN del trunk) —
            // nessun candidato punto-punto da qui, anche con pochi MAC appresi.
            // (L'osservazione discovery sopra resta registrata per la history.)
            if(_isTransitPort(lp, n.id)) continue;

            // Il MAC e' appreso su una porta dove si impara anche un apparato di rete DOCUMENTATO (quello e' l'altro capo del cavo,
            // anche se l'uplink non e' ancora un link): l'endpoint sta dietro di lui. Stessa regola di buildFdbCandidates.
            const _epNode = remEntry ? nodeById(remEntry.nodeId) : (ipFromArp ? _findNodeByIp(ipFromArp) : null);
            if(_segEv && _epNode && neighborBehindSegment(_epNode, lp, _segEv)) continue;

            // GAP 3 — soglie graduate (specchio di lib/correlate.js):
            //   1 MAC → 0.85 · 2 MAC → 0.80 · 3-4 MAC → 0.68 (sotto soglia 0.80)
            const confByCount = learnedOnPort <= 1 ? 0.85
                              : learnedOnPort === 2 ? 0.80
                              : 0.68;

            if(remEntry){
                if(remEntry.nodeId === n.id) continue;
                if(!remEntry.portId) continue;
                let conf = confByCount;
                let proto = 'MAC';
                // GAP 2 — cross-check bidirezionale: FDB + ifPhysAddress remota
                // + ARP che risolve allo stesso nodo → tre sorgenti concordi.
                if(ipFromArp){
                    const ipNode = _findNodeByIp(ipFromArp);
                    if(ipNode && ipNode.id === remEntry.nodeId){
                        conf = Math.min(0.93, conf + 0.05);
                        proto = 'MAC+ARP';
                    }
                }
                addCandidate(lp, remEntry.portId, conf, proto);
                continue;
            }
            // Fallback ARP (L3): MAC appreso in FDB, IP appreso da ARP su router/L3.
            if(!ipFromArp) continue;
            const remNode = _findNodeByIp(ipFromArp);
            if(!remNode || remNode.id === n.id) continue;
            let rp = null;
            const remPorts = remNode.ports !== undefined ? remNode.ports : (TYPES[remNode.type]?.ports || 0);
                    if(remPorts === 1 || _isLeafEndpoint(remNode.type, remNode)) rp = `${remNode.id}-1`;
            if(!rp) continue;
            addCandidate(lp, rp, Math.max(0.5, confByCount - 0.01), 'ARP-MAC');
        }

        // ---- Server shared-segment hints -----------------------------------
        // Porta con >4 MAC rilevata lato server: marca la porta in store.state.ports
        // così _sharedSegmentInfoForPort e l'UI la mostrano subito, anche senza
        // discoveryHistory locale. Non sovrascrive classificazioni manuali.
        if(Array.isArray(data.suggestedSharedSegments)){
            for(const seg of data.suggestedSharedSegments){
                if(!seg.portId) continue;
                if(!store.state.ports[seg.portId]) store.state.ports[seg.portId] = {};
                const p = store.state.ports[seg.portId];
                if(!p.sharedSegmentRole && !p.sharedSegmentIgnored){
                    p.sharedSegmentHint = true;
                    p.sharedSegmentMacCount = Math.max(p.sharedSegmentMacCount || 0, seg.macCount || 0);
                    if(!p.ifName && seg.ifName) p.ifName = seg.ifName;
                }
            }
            diag.sharedSegmentHints = (diag.sharedSegmentHints || 0) + data.suggestedSharedSegments.length;
        }

        // ---- Vicini annunciati che NON sono diventati un cavo ---------------
        // Il motore li restituisce col MOTIVO invece di scartarli in silenzio, e i
        // motivi chiedono cose opposte: «apparato sconosciuto» si chiude
        // scansionandolo, «porta locale non risolta» è un buco nostro nella lettura
        // del protocollo. Contarli insieme li rimetterebbe nella stessa nebbia da
        // cui questo lavoro li tira fuori.
        if(Array.isArray(data.unresolvedNeighbors)){
            diag.neighborReasons = diag.neighborReasons || {};
            for(const u of data.unresolvedNeighbors){
                const r = String(u && u.reason || 'unknown');
                diag.neighborReasons[r] = (diag.neighborReasons[r] || 0) + 1;
                // «Dietro un segmento»: i due apparati NON sono adiacenti (c'e' uno switch non gestito in mezzo), quindi niente adiacenza
                // da disegnare — e i cavi che li univano, scritti da un giro che non lo sapeva, si tolgono piu' sotto.
                if(u && u.reason === 'behind-segment'){
                    if(u.localPortId && u.remoteNodeId) _behindSeen.push({ localPortId: u.localPortId, remoteNodeId: u.remoteNodeId, segment: u.segment || '' });
                    continue;
                }
                // Quando ENTRAMBI gli apparati sono noti e a mancare è solo la porta,
                // l'adiacenza è un fatto: va sulla mappa con `?` al posto della porta,
                // invece di far sembrare estranei due apparati che si annunciano.
                if(u && u.remoteNodeId && u.srcNodeId && u.remoteNodeId !== u.srcNodeId){
                    _adjSeen.push({ srcNodeId: u.srcNodeId, dstNodeId: u.remoteNodeId,
                                    protocol: u.protocol || 'LLDP', srcPort: u.localPort || '', dstPort: '' });
                }
            }
            diag.unresolvedNeighbors = (diag.unresolvedNeighbors || []).concat(data.unresolvedNeighbors);
        }
    }

    // ---- Layer 4: endpoint passivi via FDB (printer/AP/PC/webcam con MAC noto) ----
    // Ora che store._topoFdbCache contiene la MAC-table di TUTTI gli switch interrogati,
    // collega gli endpoint il cui MAC compare in modo non ambiguo (vedi
    // _resolveEndpointSwitchPort: un solo switch, porta access, non uplink).
    let prunedEndpointLinks = droppedRuns;
    for(const node of store.state.nodes){
        if(!_isLeafEndpoint(node.type, node)) continue; // endpoint foglia a porta singola (incl. UPS/PDU)
        if(!win._normMacKey(node.mac)) continue;
        const epPid = `${node.id}-1`;
        // non sovrascrivere un link manuale già presente sull'endpoint
        const ex = store.state.links.find(l => _linkTouchesPort(l, epPid));
        // La DECISIONE (manuale? porta giusta? cavo da potare?) è pura, in lib/endpoint-attach.js;
        // qui restano gli EFFETTI. ⚠️ Il risolutore si passa come funzione e la potatura si applica
        // QUI, prima del nodo dopo: `_resolveEndpointSwitchPort` rilegge `store.state.links`, quindi
        // la potatura di un endpoint cambia ciò che vede il successivo (l'ordine dei nodi conta).
        const dec = endpointAttachDecision(ex, () => _resolveEndpointSwitchPort(node));   // (la persona che ha detto «dietro lo switch X» — FDB-SEGMENT — vale come un cavo suo: v. endpoint-attach)
        if(dec.action === 'keep-manual'){
            diag.endpointReasons['manual-link'] = (diag.endpointReasons['manual-link']||0) + 1;
            continue;
        }
        if(dec.action === 'propose'){
            addCandidate(dec.swPid, epPid, dec.confidence, dec.protocol);
            continue;
        }
        if(dec.reason) diag.endpointReasons[dec.reason] = (diag.endpointReasons[dec.reason]||0) + 1;
        // Pruning degli auto-link MAC ora riconosciuti errati: porta con
        // troppi MAC (port-uplink) O porta di transito trunk/LAG/uplink
        // (port-trunk, es. VM attaccata a torto alla porta del trunk).
        if(dec.prune){
            store.state.links = store.state.links.filter(l => l !== ex);
            prunedEndpointLinks++;
        }
    }

    // ---- Layer 5: Direct Connection Theorem — link switch<->switch via FDB ----
    // Inferisce i collegamenti tra switch confrontando le MAC table, anche SENZA
    // LLDP/CDP (caso tipico dei lab tipo PNETLab). L'algoritmo (Lowekamp et al., SIGCOMM
    // 2001: due porte sono collegate se i MAC dietro l'una e dietro l'altra sono
    // complementari) vive in lib/direct-connection.js, pura e provata da sola; qui si
    // risolvono le porte del progetto e si propongono i candidati, nello STESSO punto della
    // funzione di prima (l'ordine dei livelli decide chi vince a parità di confidenza).
    let dctLinks = 0;
    try{
        for(const { a, b, ifA, ifB } of directConnectionPairs(macMap, store._topoFdbCache)){
            const pa=_findPortByIfName(a,ifA), pb=_findPortByIfName(b,ifB);
            if(pa && pb){ addCandidate(pa, pb, 0.85, 'FDB-DCT'); dctLinks++; }
        }
    }catch(e){ console.warn('[AutoLink] DCT:', e.message); }

    // ---- Diagnostica: conteggio candidati per metodo (per capire i "0 link") --
    {
        const byProto = {};
        for(const c of _cset.values()) byProto[c.protocol]=(byProto[c.protocol]||0)+1;
        const overThr = _cset.values().filter(c=>c.confidence>=THRESHOLD).length;
        diag.byProto = byProto;
        diag.candidatesTotal = _cset.size();
        diag.candidatesOverThr = overThr;
        console.log(`[AutoLink] candidati: ${_cset.size()} totali, ${overThr} sopra soglia ${THRESHOLD} · per metodo ${JSON.stringify(byProto)} · DCT switch↔switch: ${dctLinks}`);
    }

    // ---- Inferenza LAG + trunk dalle adiacenze ad alta confidenza ------------
    // ⚠️ Il PARALLELISMO non è un'aggregazione, e LLDP/CDP non parlano di LAG: due
    // adiacenze fra gli stessi due apparati possono essere un bundle LACP, una
    // RIDONDANZA con spanning-tree (uno inoltra, l'altro è bloccato — e il link è su
    // lo stesso) o due link su servizi diversi. Prima bastava contarle: nasceva un
    // gruppo `lldp-lag-…` scritto sulle porte, con `isTrunk` forzato e le VLAN
    // trasportate prese dall'inventario del device. Tre campi DOCUMENTALI da una
    // coincidenza — la famiglia della VLAN 1 inventata.
    // L'aggregazione però si MISURA, e il driver la legge già (ifStackTable · 802.3ad ·
    // AttachedAggID → `p.lagId`, `snmp-lag-…`): quindi si dichiara solo dove un capo lo
    // dice, o dove l'ha dichiarato una persona. Altrove restano due cavi, e la
    // coincidenza esce nella diagnosi invece di diventare un fatto.
    let lagGroups = 0;
    try{
        const byPair = {};
        const candList = _cset.values();
        for(const cand of candList){
            if(cand.confidence < CONF_CDP) continue; // LLDP + CDP
            const a = _portNodeId(cand.src), b = _portNodeId(cand.dst);
            if(!a || !b || a === b) continue;
            const key = a < b ? `${a}||${b}` : `${b}||${a}`;
            (byPair[key] ??= []).push(cand);
        }

        // Un capo che DICHIARA l'aggregazione: `lagId` > 0 (misura del poll) o un gruppo
        // che non sia il nostro (`snmp-lag-…` misurato, `lg…` scritto a mano). Un
        // `lldp-lag-…` NON conta: è quello che scrive questa stessa inferenza, e
        // prenderlo per prova vorrebbe dire confermarsi da soli al giro dopo.
        const _aggDichiarata = pid => {
            const p = store.state.ports[pid] || {};
            if(parseInt(p.lagId || 0, 10) > 0) return true;
            const g = String(p.lagGroup || '').trim();
            return !!g && !g.startsWith('lldp-lag-');
        };

        for(const [key, pairs] of Object.entries(byPair)){
            if(pairs.length < 2) continue;
            const groupId = `lldp-lag-${key}`;
            if(!pairs.some(p => _aggDichiarata(p.src) || _aggDichiarata(p.dst))){
                // Nessuno dei due capi dichiara un aggregato: restano cavi paralleli.
                diag.parallelNoLag = (diag.parallelNoLag || 0) + 1;
                // E si disfa quello che i giri precedenti avevano scritto: solo i gruppi
                // `lldp-lag-…` (li scrive soltanto questo blocco), mai un gruppo misurato
                // o dichiarato. `isTrunk`/`trunkVlans` restano: dopo un poll non si
                // distinguono più da una misura, e toglierli sarebbe l'errore gemello.
                for(const p of pairs){
                    for(const pid of [p.src, p.dst]){
                        const pp = store.state.ports[pid];
                        if(pp && String(pp.lagGroup || '').startsWith('lldp-lag-')) delete pp.lagGroup;
                    }
                }
                if(store.state.lagGroups) delete store.state.lagGroups[groupId];
                continue;
            }
            // Il gruppo corroborato serve a PORTARE il bundle sul capo che l'SNMP non
            // dichiara — è la ragione per cui questo livello esiste. Se tutt'e due i capi
            // hanno già il proprio gruppo misurato non c'è niente da portare: nessuna
            // porta lo adotta e nell'elenco dei LAG resta un guscio senza membri. E
            // siccome ogni Verifica lo rifaceva, cancellarlo a mano non serviva a niente.
            // ⚠️ Si vede da quando il driver riconosce anche gli aggregatori Cisco
            // (ifType 53): prima il capo muto era la norma, ora è l'eccezione.
            const _qualcunoLoAdotta = pairs.some(p => [p.src, p.dst].some(pid => {
                const g = String(store.state.ports[pid]?.lagGroup || '');
                return !g || g.startsWith('lldp-lag-');
            }));
            if(!_qualcunoLoAdotta){
                // Via anche il guscio dei giri precedenti: un `lldp-lag-…` lo scrive
                // soltanto questo blocco, quindi toglierlo non cancella niente di
                // misurato né di dichiarato a mano.
                if(store.state.lagGroups) delete store.state.lagGroups[groupId];
                continue;
            }
            if(!store.state.lagGroups) store.state.lagGroups = {};
            if(!store.state.lagGroups[groupId]){
                const [na, nb] = key.split('||');
                const nA = nodeById(na), nB = nodeById(nb);
                // Porte di QUESTA coppia su un dato nodo (per scegliere l'aggregatore GIUSTO,
                // non il primo qualsiasi: uno switch puo' avere piu' Port-channel).
                const portsOfNode = nid => pairs.map(p =>
                    _portNodeId(p.src) === nid ? p.src : (_portNodeId(p.dst) === nid ? p.dst : null)
                ).filter(Boolean);
                const pickAggNameFor = (node, pids) => {
                    const lags = (node && node.integration && node.integration.lags) || [];
                    if(!lags.length) return null;
                    const vlans = new Set(); let lagId = 0;
                    for(const pid of pids){
                        const pp = store.state.ports[pid]; if(!pp) continue;
                        if(pp.lagId) lagId = pp.lagId;
                        (pp.trunkVlans || []).forEach(v => vlans.add(v));
                    }
                    // 1) match preciso per lagId del bundle
                    if(lagId){
                        const byId = lags.find(l => l.name && (l.lagId === lagId || l.index === lagId));
                        if(byId) return byId.name;
                    }
                    // 2) match per set esatto di VLAN trunk trasportate
                    if(vlans.size){
                        const byVlan = lags.find(l => l.name && Array.isArray(l.trunkVlans)
                            && l.trunkVlans.length === vlans.size && l.trunkVlans.every(v => vlans.has(v)));
                        if(byVlan) return byVlan.name;
                    }
                    // 3) fallback storico: primo aggregatore con nome
                    const any = lags.find(l => l.name);
                    return any ? any.name : null;
                };
                const autoName = pickAggNameFor(nA, portsOfNode(na)) || pickAggNameFor(nB, portsOfNode(nb));
                if(autoName) store.state.lagGroups[groupId] = autoName;
            }

            let changed = 0;
            for(const p of pairs){
                if(!store.state.ports[p.src]) store.state.ports[p.src] = {};
                if(!store.state.ports[p.dst]) store.state.ports[p.dst] = {};
                const sLag = String(store.state.ports[p.src].lagGroup || '');
                const dLag = String(store.state.ports[p.dst].lagGroup || '');
                // L'inferenza scrive solo dove non c'è un gid o dove c'è un suo
                // pari (lldp-lag-*): un LAG SNMP (misura diretta) e un LAG creato
                // a mano (gid `lg…`, dichiarato = legge) non si toccano.
                const sFree = !sLag || sLag.startsWith('lldp-lag-');
                const dFree = !dLag || dLag.startsWith('lldp-lag-');
                if(sFree && sLag !== groupId){ store.state.ports[p.src].lagGroup = groupId; changed++; }
                if(dFree && dLag !== groupId){ store.state.ports[p.dst].lagGroup = groupId; changed++; }
                if(!store.state.ports[p.src].isTrunk){ store.state.ports[p.src].isTrunk = true; changed++; }
                if(!store.state.ports[p.dst].isTrunk){ store.state.ports[p.dst].isTrunk = true; changed++; }
            }

            const nodesInLag = new Set();
            for(const p of pairs){
                nodesInLag.add(_portNodeId(p.src));
                nodesInLag.add(_portNodeId(p.dst));
            }
            for(const nid of nodesInLag){
                const node = nodeById(nid);
                const aggs = (node && node.integration && node.integration.lags) || [];
                const trunkAgg = aggs.find(a => a.isTrunk && a.trunkVlans && a.trunkVlans.length > 0);
                let dedupVlans = [];
                if(trunkAgg){
                    dedupVlans = Array.from(new Set(trunkAgg.trunkVlans)).sort((a,b)=>a-b);
                } else {
                    const vlSet = [];
                    for(const [pid, pp] of Object.entries(store.state.ports)){
                        if(_portNodeId(pid) !== nid) continue;
                        if(pp.isTrunk && pp.trunkVlans && pp.trunkVlans.length){
                            pp.trunkVlans.forEach(v => vlSet.push(v));
                        }
                    }
                    if(vlSet.length){
                        dedupVlans = Array.from(new Set(vlSet)).sort((a,b)=>a-b);
                    } else {
                        const nodeVlans = (node && node.integration && node.integration.vlans) || [];
                        dedupVlans = Array.from(new Set(nodeVlans)).sort((a,b)=>a-b);
                    }
                }

                if(!dedupVlans.length) continue;
                for(const p of pairs){
                    // solo dove non c'e' gia' un elenco (manual-first); fillFromRead registra che l'ha scritto un'inferenza
                    if(_portNodeId(p.src) === nid && fillFromRead(store.state.ports[p.src], 'trunkVlans', dedupVlans)) changed++;
                    if(_portNodeId(p.dst) === nid && fillFromRead(store.state.ports[p.dst], 'trunkVlans', dedupVlans)) changed++;
                }
            }

            if(changed > 0) lagGroups++;
        }
    } catch(lagErr){
        console.error('[AutoLink] LAG inference errore:', lagErr);
    }

    // Un uplink/adiacenza DEDOTTO (MAC-UPLINK/FDB-DCT/INFERRED) non promuove il cavo a
    // LAG "confermato": senza lagLogicalKey linkState() lo lascia "Inferito · da
    // verificare", che l'utente conferma e completa. Predicato + rationale (L2L3-M4) in
    // _isInferredUplinkProto (module-scoped, sopra).

    // ---- Candidati fisici: ogni membro LAG resta un cavo porta-porta ----------
    const physicalCandidates = {};
    for(const cand of _cset.values()){
        if(!cand?.src || !cand?.dst) continue;
        const meta = _candLogicalMeta(cand);
        const pair = _pairSig(cand.src, cand.dst);
        const key = pair;
        const proto = cand.protocol || 'AUTO';
        const lagLogical = meta.lagLogical && !_isInferredUplinkProto(proto);
        const ex = physicalCandidates[key];
        if(!ex){
            physicalCandidates[key] = {
                src: cand.src,
                dst: cand.dst,
                confidence: cand.confidence,
                protocol: proto,
                logicalKey: lagLogical ? meta.key : '',
                lagLogical: lagLogical,
                memberPairs: new Set([pair]),
                protocols: new Set([proto]),
                _repPair: pair,
            };
            continue;
        }
        ex.memberPairs.add(pair);
        ex.protocols.add(proto);
        const better = cand.confidence > ex.confidence ||
            (cand.confidence === ex.confidence && pair < ex._repPair);
        if(better){
            ex.src = cand.src;
            ex.dst = cand.dst;
            ex.confidence = cand.confidence;
            ex.protocol = proto;
            ex._repPair = pair;
        }
    }
    console.log(`[AutoLink] candidati fisici=${_cset.size()}, applicabili=${Object.keys(physicalCandidates).length}`);

    // ---- Un vicino che la tabella MAC dice «dietro un segmento»: via i cavi dedotti che lo agganciavano a quella porta ----
    // Un giro che non sapeva dello switch non gestito in mezzo ha scritto «il PC sta sulla porta 9» (LLDP+MAC 0.99): l'LLDP e' attraversato
    // il segmento e la tabella MAC di quella porta (8 MAC, o il MAC dello switch a valle) lo smentisce. Si toglie SOLO ciò che il Sync ha dedotto:
    //   · un cavo scritto o confermato dalla persona (niente `autoLinked`) o scelto da lei in «Segmento L2 condiviso» (FDB-SEGMENT) non si tocca;
    //   · l'endpoint e' VIVO (lo si e' appena letto), quindi un suo altro cavo dedotto verso una porta GIU' e' quello vecchio, di prima dello
    //     spostamento: va via anch'esso, altrimenti il PC resterebbe «collegato» allo switch che ha lasciato.
    if(_behindSeen.length){
        const _isDown = pid => { const pi = store.state.ports[pid] || {}; return pi.operUp === false || pi.status === 'inactive'; };
        const _deduced = l => !!l.autoLinked && l.protocol !== 'FDB-SEGMENT';
        const _gone = new Set();
        for(const b of _behindSeen){
            for(const w of store.state.links){
                if(!_deduced(w)) continue;
                const onThatPort = (w.src === b.localPortId && _portNodeId(w.dst) === b.remoteNodeId) ||
                                   (w.dst === b.localPortId && _portNodeId(w.src) === b.remoteNodeId);
                if(!onThatPort) continue;
                _gone.add(w);
                // la porta dell'endpoint su cui stava il cavo sbagliato: un altro cavo DEDOTTO su di essa, con l'altro capo GIU', e' la posizione di prima
                const epPid = _portNodeId(w.src) === b.remoteNodeId ? w.src : w.dst;
                for(const l of store.state.links){
                    if(l === w || !_deduced(l) || (l.src !== epPid && l.dst !== epPid)) continue;
                    if(_isDown(l.src === epPid ? l.dst : l.src)) _gone.add(l);
                }
            }
        }
        if(_gone.size){
            store.state.links = store.state.links.filter(l => !_gone.has(l));
            for(const l of _gone){
                prunedEndpointLinks++;
                console.log(`[AutoLink] vicino dietro un segmento: tolto ${l.src} <-> ${l.dst} (${l.protocol})`);
            }
        }
    }

    // ---- Applica candidati fisici con confidence >= THRESHOLD ----------------
    let created = redrawnRuns, updated = 0;
    const protocols = new Set();
    const existingByPair = Object.create(null);
    const freshLinks = new Set(), createdLinks = new Set();   // i cavi scritti o riletti in QUESTO giro (per la regola «un endpoint, un cavo»)

    for(const l of store.state.links){
        const pKey = _pairSig(l.src, l.dst);
        if(!existingByPair[pKey]) existingByPair[pKey] = l;
    }

    // Lista nera utente: coppie di porte rifiutate con "Elimina" su cavi
    // ambigui (vedi deleteLink in app.js). Le saltiamo prima di crearne uno.
    // Un Ctrl+Z dopo l'eliminazione svuota anche la blacklist (pushHistory).
    // Coerente col pattern industriale (SolarWinds Ignore List, Broadcom NFA).
    const _rejected = Array.isArray(store.state.rejectedAutoLinks) ? store.state.rejectedAutoLinks : [];

    for(const cand of Object.values(physicalCandidates)){
        if(cand.confidence < THRESHOLD){
            console.log(`[AutoLink] skip conf ${(cand.confidence*100).toFixed(0)}% ${cand.src} <-> ${cand.dst}`);
            continue;
        }

        const pairKey = _pairSig(cand.src, cand.dst);

        if(_rejected.includes(pairKey)){
            console.log(`[AutoLink] skip rejected by user: ${cand.src} <-> ${cand.dst}`);
            continue;
        }

        const existing = existingByPair[pairKey] || null;

        // La porta arriva gia' a quel dispositivo attraverso soli passivi (switch → patch panel → presa → AP): il tracciato E' il collegamento, e un
        // cavo diretto accanto lo contraddirebbe. Quello diretto DEDOTTO lasciato da un giro prima si toglie; uno scritto a mano resta.
        if(_joinedByPassiveRun(cand.src, cand.dst)){
            if(existing && existing.autoLinked && existing.protocol !== 'FDB-SEGMENT' && _linkHasPair(existing, cand.src, cand.dst)){
                store.state.links = store.state.links.filter(l => l !== existing);
                _invalidateIdx();
                delete existingByPair[pairKey];
                prunedEndpointLinks++;
                console.log(`[AutoLink] gia' collegati da un tracciato passivo: tolto il cavo diretto ${existing.src} <-> ${existing.dst} (${existing.protocol})`);
            }
            continue;
        }

        // Un endpoint a una porta ha UN cavo: se la sua porta ne ha gia' uno che la FDB non puo' scalzare (scritto a mano, LLDP/CDP, o una deduzione
        // piu' specifica) questo cavo dedotto non nasce — era il «collegato a due porte» (lib/endpoint-cable.js).
        const _epPid = isInferredEndpointLink({ autoLinked:true, protocol:cand.protocol }) ? _endpointPidOf(cand) : '';
        const via = _viaPort.get(pairKey);
        const direct = via ? store.state.links.filter(l => l.autoLinked && l.protocol !== 'FDB-SEGMENT' && _linkHasPair(l, via.swPid, via.epPid)) : [];
        if(_epPid && candidateOnEndpoint(cand.protocol, store.state.links.filter(l => l !== existing && !direct.includes(l) && _linkTouchesPort(l, _epPid))) === 'skip'){
            diag.endpointReasons['already-cabled'] = (diag.endpointReasons['already-cabled'] || 0) + 1;
            continue;
        }

        if(via){
            const at = _outletAttachment(via.swPid, via.epPid, via.announced);
            const stood = _outletCableOf(via.epPid);
            if(!undoTaken && !at.blocked && stood && stood.wp !== at.pid){ pushHistory(); undoTaken = true; }
            if(at.blocked){
                diag.endpointReasons['outlet-occupied'] = (diag.endpointReasons['outlet-occupied'] || 0) + 1;
                continue;
            }
            // The endpoint's own previous position goes too. «One endpoint, one cable» below leaves phones alone (they have
            // two by construction), so a phone that moved would keep its old outlet: its cable to the PC behind stays.
            const wp = cand.src === via.epPid ? cand.dst : cand.src;
            const before = store.state.links.filter(l => isInferredEndpointLink(l) && l.protocol !== 'FDB-SEGMENT' && _linkTouchesPort(l, via.epPid)
                && _linkAdjacentPorts(l, via.epPid).some(o => { const n = getNodeByPortId(o); return o !== wp && !!n && !_isLeafEndpoint(n.type, n); }));
            const gone = [...new Set([...at.displaced, ...before, ...direct])];
            if(gone.length){
                store.state.links = store.state.links.filter(l => !gone.includes(l));
                _invalidateIdx();
                for(const l of gone){ delete existingByPair[_pairSig(l.src, l.dst)]; prunedEndpointLinks++; }
            }
            for(const run of _addDescribedRun(via.swPid, wp, cand.confidence)){ existingByPair[_pairSig(run.src, run.dst)] = run; created++; }
        }

        if(existing){
            if(existing.autoLinked){
                existing.src = cand.src;
                existing.dst = cand.dst;
                existing.confidence = cand.confidence;
                existing.protocol = cand.protocol;
                if(cand.lagLogical){
                    existing.lagLogicalKey = cand.logicalKey;
                    existing.lagMembers = Array.from(cand.memberPairs);
                    existing.lagMemberPair = pairKey;
                } else {
                    delete existing.lagLogicalKey;
                    delete existing.lagMembers;
                    delete existing.lagMemberPair;
                }
                _applyLinkTrunkMeta(existing, cand.src, cand.dst);
                for(const p of cand.protocols) protocols.add(p);
                freshLinks.add(existing);
                updated++;
            }
            continue; // manual link: non toccare
        }

        const linkObj = {
            id: uid('l'),
            src: cand.src,
            dst: cand.dst,
            autoLinked: true,
            confidence: cand.confidence,
            protocol: cand.protocol,
        };
        if(cand.lagLogical){
            linkObj.lagLogicalKey = cand.logicalKey;
            linkObj.lagMembers = Array.from(cand.memberPairs);
            linkObj.lagMemberPair = _pairSig(cand.src, cand.dst);
        }
        _applyLinkTrunkMeta(linkObj, cand.src, cand.dst);

        const _pushed = typeof _normalizeLinkMetadata === 'function' ? _normalizeLinkMetadata(linkObj) : linkObj;
        store.state.links.push(_pushed);
        existingByPair[_pairSig(linkObj.src, linkObj.dst)] = linkObj;
        for(const p of cand.protocols) protocols.add(p);
        freshLinks.add(_pushed); createdLinks.add(_pushed);
        created++;
    }

    // Un cavo dichiarato da un vicino in un giro PRIMA, smentito in questo: sulla stessa porta il vicino ne dichiara ora uno verso un ALTRO apparato
    // e il vecchio non l'ha riletto nessuno (lib/correlate.js, `supersededNeighborLinks`). Una porta, un cavo: resta quello di adesso.
    {
        const _sup = supersededNeighborLinks(store.state.links, freshLinks, _portNodeId);
        if(_sup.removed.length){
            store.state.links = _sup.links;
            for(const rl of _sup.removed){
                delete existingByPair[_pairSig(rl.src, rl.dst)];
                prunedEndpointLinks++;
                console.log(`[AutoLink] cavo smentito da un vicino piu' recente sulla stessa porta: tolto ${rl.src} <-> ${rl.dst} (${rl.protocol})`);
            }
        }
    }

    // Un endpoint a una porta e' passato da una porta all'altra (il cavo vecchio, dedotto, e' ormai falso), o due letture diverse lo hanno
    // cablato due volte: resta UN cavo (lib/endpoint-cable.js). Cio' che questo giro aveva appena creato e viene tolto non conta come creato.
    for(const rl of settleEndpointCablesNow(freshLinks)){
        delete existingByPair[_pairSig(rl.src, rl.dst)];
        if(createdLinks.has(rl)) created--;
        prunedEndpointLinks++;
        console.log(`[AutoLink] un endpoint, un cavo: tolto ${rl.src} <-> ${rl.dst} (${rl.protocol})`);
    }

    // ---- A2 (audit 2026-07-20): un'adiacenza = un solo cavo ------------------
    // Sopprime i link AUTO non-trusted (INFERRED/MAC/…) la cui porta fisica ha
    // GIÀ un link trusted (manuale o LLDP/CDP) verso lo stesso nodo remoto: era
    // il "doppio cavo + porta fantasma" col port-id annunciato come MAC. Pure
    // (lib/correlate.js), consumata come global bare con typeof-guard.
    if(typeof suppressInferredDuplicates === 'function'){
        const supp = suppressInferredDuplicates(store.state.links, _portNodeId);
        if(supp.removed.length){
            store.state.links = supp.links;
            for(const rl of supp.removed){
                delete existingByPair[_pairSig(rl.src, rl.dst)];
                console.log(`[AutoLink] soppresso duplicato inferito ${rl.src} <-> ${rl.dst} (adiacenza già coperta da un link trusted)`);
            }
        }
    }

    // Pulizia duplicati residui: conserva un solo link per coppia porta-porta.
    let pruned = prunedEndpointLinks, expanded = 0;
    const keepIdxByPair = Object.create(null);
    const cleanedLinks = [];
    const _logicalMetaFromLink = l => {
        return _candLogicalMeta({ src:l.src, dst:l.dst });
    };
    const _scoreKeepLink = l => {
        // Preferisci link manuali, poi maggiore confidence, poi metadata LAG.
        return (l?.autoLinked ? 0 : 2)
            + (l?.confidence || 0)
            + (l?.lagLogicalKey ? 0.25 : 0)
            + (Array.isArray(l?.lagMembers) && l.lagMembers.length ? 0.1 : 0)
            + (l?.mode === 'trunk' ? 0.05 : 0)
            + (l?.label ? 0.01 : 0);
    };
    const _mergeLagMembers = (target, sourceArr) => {
        if(!Array.isArray(target.lagMembers)) target.lagMembers = [];
        if(!Array.isArray(sourceArr)) return;
        for(const p of sourceArr){
            if(!target.lagMembers.includes(p)) target.lagMembers.push(p);
        }
    };
    const _pairsForLink = l => {
        const out = [];
        const add = (a,b) => {
            if(!a||!b||a===b) return;
            const p = _pairSig(a,b);
            if(!out.includes(p)) out.push(p);
        };
        if(l.lagMemberPair){
            const parts = String(l.lagMemberPair||'').split('||');
            if(parts.length===2) add(parts[0],parts[1]);
            if(out.length) return out;
        }
        add(l.src,l.dst);
        if(Array.isArray(l.lagMembers)){
            for(const raw of l.lagMembers){
                const parts = String(raw||'').split('||');
                if(parts.length===2) add(parts[0],parts[1]);
            }
        }
        return out;
    };
    const _refreshLagMeta = l => {
        const meta = _logicalMetaFromLink(l);
        // Stessa regola della creazione: un uplink FDB inferito (MAC-UPLINK) non viene
        // ri-promosso a LAG durante il dedup, altrimenti linkState() lo mostrerebbe "LAG".
        if(meta.lagLogical && !_isInferredUplinkProto(l.protocol)){
            l.lagLogicalKey = meta.key;
            l.lagMemberPair = _pairSig(l.src,l.dst);
        } else {
            delete l.lagLogicalKey;
            delete l.lagMemberPair;
            delete l.lagMembers;
        }
        return meta;
    };
    const _addCleanLink = l => {
        const pair = _pairSig(l.src,l.dst);
        _refreshLagMeta(l);
        const prevIdx = keepIdxByPair[pair];
        if(prevIdx === undefined){
            keepIdxByPair[pair] = cleanedLinks.length;
            cleanedLinks.push(l);
            return;
        }
        const prev = cleanedLinks[prevIdx];
        const prevScore = _scoreKeepLink(prev);
        const currScore = _scoreKeepLink(l);
        _mergeLagMembers(prev, l.lagMembers);
        if(currScore > prevScore){
            _mergeLagMembers(l, prev.lagMembers);
            cleanedLinks[prevIdx] = l;
        }
        pruned++;
    };

    for(const l of store.state.links){
        const pairs = _pairsForLink(l);
        if(l.lagLogicalKey && pairs.length>1) expanded += pairs.length-1;
        for(let i=0;i<pairs.length;i++){
            const parts = pairs[i].split('||');
            const next = i===0 ? l : { ...l, id:uid('l') };
            next.src = parts[0];
            next.dst = parts[1];
            _addCleanLink(next);
        }
    }

    const membersByLagKey = Object.create(null);
    for(const l of cleanedLinks){
        if(!l.lagLogicalKey) continue;
        const pair = _pairSig(l.src,l.dst);
        (membersByLagKey[l.lagLogicalKey] ??= new Set()).add(pair);
    }
    for(const l of cleanedLinks){
        if(!l.lagLogicalKey) continue;
        l.lagMembers = Array.from(membersByLagKey[l.lagLogicalKey] || []);
        if(!l.lagMemberPair) l.lagMemberPair = _pairSig(l.src,l.dst);
    }

    // Una porta ATTIVA termina UN solo membro LAG: se piu' cavi-membro AUTO se la
    // contendono (tipico dell'inferenza FDB, il MAC del LAG appare su piu' porte),
    // tieni il piu' affidabile (manuale > LLDP/CDP > MAC/FDB). Non tocca segmenti
    // condivisi non-LAG ne' pass-through (lib/lag-reconcile.js, condivisa col load).
    if(typeof reconcileLagMemberConflicts === 'function'){
        const _lagType = pid => (TYPES[nodeById(getPortNodeId(pid))?.type] || null);
        const _rec = reconcileLagMemberConflicts(cleanedLinks, { typeOfPort: _lagType });
        if(_rec.dropped.length){
            cleanedLinks.length = 0;
            cleanedLinks.push(..._rec.keep);
            pruned += _rec.dropped.length;
        }
    }

    if(pruned > 0 || expanded > 0){
        store.state.links = cleanedLinks;
        if(expanded > 0){
            created += expanded;
            console.log(`[AutoLink] link fisici LAG espansi: ${expanded}`);
        }
        if(pruned > 0) console.log(`[AutoLink] duplicati porta-porta rimossi: ${pruned}`);
    }

    // ---- Materializzazione nodi mancanti (gateway annunciato + switch inferito) ----
    // Unico gap che il Sync non copriva: creare i NODI che prima nessuno creava.
    // Riusa i pollResults GIÀ raccolti (_topoResults) → nessun doppio poll. Le hint
    // di segmento condiviso e il self-heal sono già fatti sopra: qui NON si ripetono.
    try {
        if(typeof materializeTopologyNodes === 'function'){
            const _pollForMat = _topoResults
                .filter(r => r && r.data && r.data.ok)
                .map(r => ({ nodeId: r.n.id, srcIp: (r.n && r.n.ip) || '', fdbTable: r.data.fdbTable || {},
                             neighbors: r.data.neighbors || [], suggestedSharedSegments: r.data.suggestedSharedSegments || [] }));
            const _mat = materializeTopologyNodes(_pollForMat);
            if(_mat.nodes || _mat.links){
                created += _mat.links;
                pruned  += _mat.pruned;
                diag.materializedNodes = (diag.materializedNodes || 0) + _mat.nodes;
                // I vicini «non nel documento» da cui è appena nato un nodo non sono più non agganciati.
                if(diag.unresolvedNeighbors && _mat.made && _mat.made.length){
                    const _rest = dropMaterialized(diag.unresolvedNeighbors, _mat.made);
                    diag.unresolvedNeighbors = _rest.unresolved;
                    if(Object.keys(_rest.reasons).length) diag.neighborReasons = _rest.reasons; else delete diag.neighborReasons;
                }
                console.log(`[AutoLink] materializzati ${_mat.nodes} nodi (gateway/switch inferiti) + ${_mat.links} cavi`);
            }
        }
    } catch(e){ console.warn(`[AutoLink] materializzazione: ${e.message}`); }

    // ---- Layer 4c: associazioni WIRELESS via FDB (client su interfaccia radio) --------
    // Delegato a _autoLinkWirelessAssoc (testabile in isolamento): legge le cache di
    // sessione popolate sopra (wifiIfs/FDB/VLAN) e crea le onde radio↔radio. Muta
    // store.state.links; qui si folda solo il conteggio nel risultato del Sync.
    try {
        const _w = _autoLinkWirelessAssoc();
        if(_w.created || _w.updated || _w.pruned){
            created += _w.created; updated += _w.updated; pruned += _w.pruned;
            for(const p of (_w.protocols || [])) protocols.add(p);
        }
        // ⚠️ Si registra SEMPRE il risultato wireless grezzo — anche a zero onde e
        // anche su rete cablata. La REGOLA «mostralo solo se c'era un AP da cui
        // aspettarsi client» (`apsSeen > 0`) vive in UN posto solo, `_autoLinkDiagText`:
        // metterla anche qui la duplicherebbe, ed è già successo. `diag` è interno, lo
        // rende solo quella funzione: un wifiAssoc con `apsSeen:0` è dato inerte.
        diag.wifiAssoc = { created:_w.created, updated:_w.updated, pruned:_w.pruned,
            apsSeen:_w.apsSeen, clientsSeen:_w.clientsSeen, reasons:_w.reasons };
    } catch(e){ console.warn(`[AutoLink] wireless-assoc: ${e.message}`); }

    // Le adiacenze senza porta di QUESTO giro sostituiscono quelle di prima: sono
    // una misura, e una misura vecchia non vale la pena tenerla accanto alla nuova.
    // Non toccano il documento (niente markDirty): vivono quanto la sessione.
    store._topoAdjacencies = _adjSeen;

    if(created > 0 || updated > 0 || lagGroups > 0 || pruned > 0 || historyAdded > 0) markDirty();
    // Fine giro: le osservazioni raccolte durante la scansione non aspettano il Salva.
    _recordOutletHistory(outletBefore);
    if(historyAdded > 0){ win.pruneDiscoveryHistory(_ensureDiscoveryHistory()); _persistObservations(); }
    if(created===0 && updated===0){
        if(diag.topoOk===0) diag.reasons.push(t('pnl.sys.diagNoTopoResp'));
        if(diag.neighborsSeen===0) diag.reasons.push(t('pnl.sys.diagNoNeighbors'));
        if(diag.fdbEntries===0) diag.reasons.push(t('pnl.sys.diagNoFdb'));
        if(diag.arpEntries===0) diag.reasons.push(t('pnl.sys.diagNoArp'));
        if(diag.candidatesTotal===0) diag.reasons.push(t('pnl.sys.diagNoCandidates'));
        else if(diag.candidatesOverThr===0) diag.reasons.push(`Candidati presenti ma sotto soglia ${THRESHOLD}.`);
    }
    return { created, updated, lagGroups, protocols, pruned, diag };
}

// ASSE B (coda, builder condivisi): il bottone «Tenta collegamento automatico» di
// «Rete & Accesso» (app-properties.js) importa questa per l'azione delegata (ex
// onclick="_autoLinkEndpointUI()"). Resta anche in expose() per i non migrati.
export { _autoLinkEndpointUI };

expose({
    _matchNodeByIdent, _isLeafEndpoint, _ensureDiscoveryHistory,
    _recordDiscoveryObservation, _persistObservations, _nodeByMacMap,
    _refreshTopoFdbCache, _refreshSnmpPortInventory, _isTransitPort, _lagTrunkVlansForPortLag,
    _isInferredUplinkProto,
    _resolveEndpointSwitchPort, _autoLinkEndpoint, _outletDriftRows, _applyOutletMove,
    _autoLinkWirelessAssoc,
    _autoLinkEndpointUI, _autoLinkDiagText, _autoDiscoverLinks, reconcileMiscabling,
    // pruneDiscoveryHistory / normalizeFdbVlan / DISCOVERY_HISTORY_MAX* → lib/discovery-history.js
});

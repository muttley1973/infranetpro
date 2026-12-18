// ============================================================
// DRIFT REPORT — orchestratore + UI (migrato a ESM, esbuild)
// ============================================================
// Collega lo state dell'app al diff engine puro (lib/drift-report.js):
//   1) snapshot DOC catturato PRIMA del sync (il sync sovrascrive i campi base)
//   2) pollAllSNMP() riusato AS-IS (nessuna modifica al sync)
//   3) snapshot REALTA' da state.ports + _topoFdbCache dopo il sync
//   4) aggiorna downStreak per porta (regola "cavo fantasma")
//   5) buildDriftReport → render pannello
// Azioni 1-click: aggiorna doc (preview) / ignora (persistente) / investiga.
// Persistenza ADDITIVA: state.driftIgnores[] + state.ports[pid].downStreak.
//
// Tutte le dipendenze passano dal ponte: lib <script> (buildDriftReport da
// drift-report.js; isVirtualMac/isRandomizedMac da mac-class.js) e globali/glue
// legacy (state, pollAllSNMP, renderAll, …) via win.*; `t` dal ponte. Lo stato
// condiviso `_driftReport` vive su window (store._driftReport): è letto E scritto
// anche da src/app-drift-adopt.js, quindi NON è una variabile di modulo.
import { win, expose, t } from './_bridge.js';
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { healthDriftInput, healthSensorDriftInput } from './app-health.js';
import { neighborDriftInput } from './app-neighbors.js';   // vicini non piu' riferiti (foglia)   // salute delle interfacce: contatori saliti fra le due ultime letture (foglia)
import { DOWN_STREAK_N, forgetPortMeasure, nextDownStreak, clearPortOverrides } from '../lib/port-state.js';   // lib pura importata ESM: soglia anti-flap + avanzamento e scadenza delle misure di porta
import { TYPES, _frontPanelPortLabel } from './app-types.js';   // catalogo tipi: distingue gli elementi passivi dall'audit di presenza
import { escapeHTML, normalizeMacAddress, postJsonWithDeadline } from './app-util.js';
import { notifyVerifyDone } from './app-notify.js';   // «una Verifica è finita»: l'avviso per posta lo decide il server
import { vlanPillHtml } from './app-vlan-pill.js';   // la VLAN e' una pillola, ovunque
import { nodeById, markDirty, getNodeByPortId, getNodeDisplayName, pushHistory, logAudit, _cableAutoLabel, _showToast } from './app.js';   // ritiro ponte: funzioni del nucleo (ex win.*)
import { showAlert } from './app-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderAll } from './app-render-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderAutomationMenu, _updateAutoPollBadge } from './app-vlan-autopoll.js';   // popover Automazioni + badge del monitoraggio (ciclo benigno: solo a runtime)
import { effAutoConfig, clampMonitorInterval, createMonitorScheduler, reachabilityBudgetMs } from '../lib/auto-monitor.js';   // config PURA del monitoraggio unificato (schema nuovo + migrazione legacy) + la macchina dello scheduler
import { prefixesOf } from '../lib/ipam-model.js';   // l'autorità sulle reti dichiarate (prefix-first)
import { adoptIdentityFromRead, acceptDeviceMacs } from '../lib/identity-reconcile.js';
import { unreadVlanOfLink } from '../lib/proof.js';   // il cavo verso una VLAN di cui lo switch non ha dato la tabella MAC   // «Adotta» l'identità misurata: copia + provenienza
import { radioLabelForPid } from '../lib/radio.js';   // il nome di una radio sta sul modello, non nel pid
import { ensureNodeRackVisible, focusNode, selectAndFocusNode } from './app-search-zoom-rack.js';   // ritiro ponte: funzioni rack/zoom/search (ex win.*)
import { trace } from './app-pointer.js';   // ritiro ponte: funzioni topo/discovery/vlan/snmp (ex win.*)
import { reconcileMiscabling, _outletDriftRows, _applyOutletMove } from './app-autolink.js';   // Proof-State: miscablaggio per-porta (l.miscabled) dai neighbor cache
import { registerClickActions, registerChangeActions } from './app-delegation.js';   // ASSE B: pannello Drift (template dinamico) via event delegation
import { aiExplainDrift } from './app-ai.js';   // ASSE B: bottone «Spiega» del Drift (delegato qui, definito in app-ai)
import { hasSnmpTarget } from '../lib/snmp-target.js';   // «si interroga con SNMP?»: la definizione sta in un posto solo
import { vlanRanges } from '../lib/vlan-trunk.js';
import { macKey } from '../lib/mac-class.js';   // la chiave MAC del progetto: una definizione sola
import { vmSweepIps, applyPresence, methodOfVia } from '../lib/vm-presence.js';   // «la VM si vede in rete?»: prova accanto al dichiarato, e «via» → metodo

// _driftReport è stato condiviso cross-boundary (scritto anche da
// app-drift-adopt.js) → vive su window, mai come binding di modulo.
if(typeof store._driftReport === 'undefined') store._driftReport = null;
let _driftRunning = false;
// La soglia vive in lib/port-state.js: la leggono la regola del «cavo fantasma» e
// il LED del rack, e un numero uguale scritto in due posti prima o poi diverge.
const DRIFT_DOWN_STREAK_N = DOWN_STREAK_N;

function _driftNorm(mac){
    const s = (typeof normalizeMacAddress === 'function') ? normalizeMacAddress(mac) : String(mac || '');
    return String(s).toLowerCase();
}
// Classificazione MAC delegata a lib/mac-class.js (pura, testata): NIC virtuali
// (container/hypervisor) e MAC randomizzati/locally-administered (telefoni/BYOD).
function _driftPortLabel(pid){
    const n = getNodeByPortId(pid);   // importato da app.js (guardia win.* ridondante rimossa)
    const nm = n ? (getNodeDisplayName(n) || n.name || n.id) : pid;
    // Radio: nome dal modello (lib/radio.js), senza la "P" delle porte fisiche.
    const rl = radioLabelForPid(n, pid);
    if(rl) return `${nm} / ${rl}`;
    // Il nome che dice l'apparato («Ethernet0/2») si ritrova sull'apparato; «P3» no.
    const ifName = String((store.state.ports[pid] || {}).ifName || '').trim();
    if(ifName) return `${nm} / ${ifName}`;
    const num = String(pid).slice(String(pid).lastIndexOf('-') + 1);
    const pn = (n && typeof _frontPanelPortLabel === 'function') ? _frontPanelPortLabel(n, num, n.ports || 0) : num;
    return `${nm} / P${pn}`;
}

// ── 1) Snapshot DOC (PRIMA del sync) ─────────────────────────────────
export function _driftBuildDocSnapshot(){
    const state = store.state;
    // Trasformazione PURA in lib/drift-snapshot.js (buildDocSnapshot); qui solo
    // raccolta-dati da stato + iniezione degli helper UI (etichette) e del catalogo.
    return buildDocSnapshot({
        nodes: state.nodes, links: state.links, ports: state.ports,
        // Le reti DICHIARATE: da qui escono i gateway, cioè gli indirizzi che il
        // documento conosce senza averne il MAC (le altre interfacce degli apparati).
        prefixes: prefixesOf(state),
        portLabel: _driftPortLabel,
        nodeLabel: n => getNodeDisplayName(n) || n.name || n.id,
        cableLabel: l => l.label || _cableAutoLabel(l),
        normMac: _driftNorm,
        // Passivo SENZA IP proprio (presa a muro / patch panel / passacavi / quadro):
        // il MAC eventualmente stampato su di loro è del device a VALLE → fuori
        // dall'audit di presenza (altrimenti finirebbe sempre tra gli "assenti").
        // I passivi CON IP (PDU/ATS/media-converter) restano verificabili.
        isPassiveNoIp: n => { const def = TYPES[n.type]; return !!(def && def.isPassive && !def.hasIP); },
    });
}

// ── 4) Aggiorna lo streak "porta down" per le porte documentate ──────
// Qui vive anche la SCADENZA di `adminDown` (la porta «spenta a mano», quasi nera
// nel rack). Serve perché quel campo lo scrive SOLO un poll riuscito
// (_applySnmpBasePortFields): se lo switch smette di rispondere nessuno lo tocca
// più, e la porta continuerebbe a dirsi spenta sulla fede di una misura vecchia di
// settimane. Un'affermazione forte non può sopravvivere alla prova che la reggeva —
// è lo stesso principio per cui lo streak si azzera invece di congelarsi.
// Vale anche per la porta che ha perso l'`ifName`: senza mappatura SNMP quel valore
// non è più attribuibile a questa presa.
// La regola sta in lib/port-state.js (`forgetPortMeasure`), accanto a quella che
// DISEGNA le stesse due misure: chi decide quando una cosa si vede e chi decide
// quando si smette di saperla non possono stare in due file diversi.
function _driftUpdateStreaks(docSnap){
    const state = store.state;
    // Lo «senza link» ambra dice «c'e' un cavo e non passa niente»: ha senso SOLO su una porta con un cavo. L'istantanea del
    // documento e' presa PRIMA del Sync (che puo' aver tolto un cavo sbagliato) e `downStreak` si salva col progetto: senza
    // questo, la porta da cui il cavo e' sparito restava ambra per sempre — una porta vuota che «chiede» di essere guardata,
    // che sull'interfaccia si legge come un difetto. Senza cavo non c'e' niente da perdere: si azzera, e la porta torna neutra.
    const cabled = new Set();
    for(const l of (state.links || [])){ if(l && l.src) cabled.add(l.src); if(l && l.dst) cabled.add(l.dst); }
    for(const [pid, pi] of Object.entries(state.ports || {})){
        if(pi && pi.downStreak && !cabled.has(pid)) pi.downStreak = 0;
    }
    for(const pid of Object.keys(docSnap.ports)){
        if(!cabled.has(pid)) continue;     // il cavo e' sparito dopo l'istantanea: lo streak e' gia' a zero qui sopra
        const nodeId = getPortNodeId(pid);
        const n = nodeById(nodeId);   // importato da app.js (guardia win.* ridondante rimossa)
        // DRIFT-M7 (audit 2026-07-21): switch MUTO → non verificabile in QUESTO ciclo.
        // Prima si faceva `continue` lasciando lo streak CONGELATO: una porta arrivata a
        // ≥N restava "assente" (rosso via trustAbsent) per sempre, anche senza più prova.
        // Coerente con la presenza onesta ("mai rosso senza prova affidabile"): azzera lo
        // streak finché il device tace, così il rosso-da-porta-down non si eterna.
        if(!n || n.snmpStatus !== 'ok'){
            forgetPortMeasure(state.ports[pid]);
            continue;
        }
        const pi = state.ports[pid]; if(!pi) continue;
        // Solo le porte SNMP-mappate (con ifName) hanno uno stato affidabile per-porta.
        // Una porta cablata A MANO senza ifName NON e' verificabile per-porta (stesso
        // principio dello skip manual-first in applyPollResult): il suo `status` puo'
        // essere stantio o mis-mappato da un vecchio sync posizionale → NON deve
        // alimentare il "cavo fantasma" (falsi allarmi). Streak azzerato e saltato.
        if(!pi.ifName){ forgetPortMeasure(pi); continue; }
        // La regola sta in lib/port-state.js: una porta in `shutdown` NON accumula
        // (il suo «senza link» e' la conseguenza di una decisione, non una prova sul
        // cavo), una porta con link riparte da zero, il resto avanza di uno.
        pi.downStreak = nextDownStreak(pi);
    }
}

// ── 2/3) Snapshot REALTA' (DOPO il sync) ─────────────────────────────
// Trasformazione PURA in lib/drift-snapshot.js (buildSnmpSnapshot): tutte le
// regole (presenza multi-segnale, macAtIp da ARP, subnet osservate, classifica
// non-documentati, merge lease G1/G2) vivono lì e sono testate a tavolino. Qui:
// solo raccolta-dati da stato/cache + iniezione di etichette i18n e predicati MAC.
export function _driftBuildSnmpSnapshot(docSnap, reachable, arpTable){
    const state = store.state;
    const fdb = (typeof store._topoFdbCache === 'object' && store._topoFdbCache) ? store._topoFdbCache : {};
    const vlanCache = (typeof store._topoFdbVlanCache === 'object' && store._topoFdbVlanCache) ? store._topoFdbVlanCache : {};
    // Fase 2 — ARP dei router/switch L3 raccolto al Sync (store._topoArpCache, per-device):
    // appiattito in MAC→IP (first-wins) come fonte di presenza VIVA cross-subnet. Prova
    // che gli host sulle VLAN dietro il router sono vivi (adiacenza L3) → verde senza
    // pingarli. Sync-derivato → disponibile ANCHE nel Sync (non solo alla Verifica).
    const arpCache = (typeof store._topoArpCache === 'object' && store._topoArpCache) ? store._topoArpCache : {};
    const snmpArp = {};
    for(const dev of Object.values(arpCache)){
        if(!dev) continue;
        for(const [mac, ip] of Object.entries(dev)){ if(!snmpArp[mac]) snmpArp[mac] = ip; }
    }
    // ND discovery — Neighbor Discovery IPv6 dei router/switch L3 raccolta al Sync
    // (store._topoNdCache, per-device): appiattita in MAC→IPv6 (first-wins). Gemella di
    // snmpArp ma consumata SOLO come presenza VIVA cross-subnet (verde per-MAC): coglie
    // gli host IPv6-only/ARP-invecchiato che l'ARP IPv4 non vede. Sync-derivato.
    const ndCache = (typeof store._topoNdCache === 'object' && store._topoNdCache) ? store._topoNdCache : {};
    const snmpNd = {};
    for(const dev of Object.values(ndCache)){
        if(!dev) continue;
        for(const [mac, ip] of Object.entries(dev)){ if(!snmpNd[mac]) snmpNd[mac] = ip; }
    }
    return buildSnmpSnapshot({
        nodes: state.nodes,
        docPorts: docSnap.ports,
        ports: state.ports,
        // Reti DICHIARATE: danno la maschera VERA al confine di segmento, da cui
        // dipende «assenza provata» (rosso) vs «non verificabile» (grigio).
        // La stessa lista va a deriveProjectNetworks/annotateNetworksVerification,
        // che confrontano le loro righe con queste chiavi.
        prefixes: prefixesOf(state),
        nodeLabel: n => getNodeDisplayName(n) || n.name || n.id,
        fdb, vlanCache,
        reachable, arpTable, snmpArp, snmpNd,
        // Lease DHCP: fonte MAC→IP cross-VLAN (transitorio, store._dhcpLeases).
        leases: Array.isArray(store._dhcpLeases) ? store._dhcpLeases : [],
        // Opt-in: un lease RILASCIATO annota la voce unverified "probabilmente scollegato" (mai rosso).
        leaseReleasedHint: !!store.state.leaseReleasedHint,
        knownSigs: docSnap.deviceSigs,
        rejectedAutoLinks: state.rejectedAutoLinks || [],
        normMac: _driftNorm,
        isVirtualMac: mac => (typeof win.isVirtualMac === 'function') && win.isVirtualMac(mac),
        isRandomizedMac: mac => (typeof win.isRandomizedMac === 'function') && win.isRandomizedMac(mac),
        isLeaseStale: isLeaseStale,   // G2: predicato condiviso (lib/dhcp-lease.js)
        countMacsPerPort: (typeof win.countMacsPerPort === 'function') ? win.countMacsPerPort : undefined,
        fdbSeenLabel: (sw, ifName) => { const swNode = nodeById(sw); return `${t('pnl.seg.seenOn',{sw:(swNode && (swNode.name||swNode.id)) || sw})}${ifName ? ' · ' + ifName : ''}`; },
        leaseSeenLabel: (ip, hostname) => `${t('dhcp.seenLease',{ip})}${hostname ? ' · ' + hostname : ''}`,
    });
}

// L'ultimo snapshot della realtà calcolato da _driftComputeFromDoc: serve a _driftWriteVmPresence, che gira subito dopo
// nello stesso giro di Verifica. Variabile di modulo e non `store`: lo scrive e lo legge questo file soltanto.
let _lastSnmpSnap = null;

// ── Calcolo Drift dallo stato CORRENTE (SENZA ri-pollare) ────────────
// Usa il docSnap catturato PRIMA del refresh (i campi base sono già stati
// sovrascritti dal poll). Riusato da: runDriftCheck (dopo pollAllSNMP) e dal
// chip "cosa è cambiato" del Sync (che ha già fatto il poll, FDB incluso).
// Scrive store._driftReport e lo ritorna. NON apre l'overlay.
export function _driftComputeFromDoc(docSnap, opts){
    const state = store.state;
    _driftUpdateStreaks(docSnap);
    const snmpSnap = _driftBuildSnmpSnapshot(docSnap, opts && opts.reachable, opts && opts.arpTable);
    // Salute delle interfacce: i contatori saliti fra le due ultime letture (v. lib/health-store.js). Non e' misura di
    // vicinato ne' di presenza: e' un ingresso a parte, che il Sync ha letto e il sidecar ha tenuto. Mai fatale.
    try{ snmpSnap.ifHealth = healthDriftInput(state.nodes); }catch(_){ snmpSnap.ifHealth = []; }
    try{ snmpSnap.sensorHealth = healthSensorDriftInput(state.nodes); }catch(_){ snmpSnap.sensorHealth = []; }
    try{ snmpSnap.neighborLost = neighborDriftInput(state.nodes); }catch(_){ snmpSnap.neighborLost = []; }
    try{ snmpSnap.outletMoved = _outletDriftRows(); }catch(e){ console.warn('[verify] outlet rows:', e && e.message); snmpSnap.outletMoved = []; }
    _lastSnmpSnap = snmpSnap;   // la presenza delle VM legge gli stessi segnali di vicinato, senza ricostruirli
    if(!Array.isArray(state.driftIgnores)) state.driftIgnores = [];
    store._driftReport = win.buildDriftReport(snmpSnap, docSnap, state.driftIgnores, {
        downStreakN: DRIFT_DOWN_STREAK_N,
        guestVlans: state.guestVlans || [],   // VLAN marcate guest sulla barra VLAN
        mgmtVlans: state.mgmtVlans || [],     // VLAN di management: non-doc lì = infra + segnale sicurezza
        endpointPortThreshold: 5,             // ≥5 MAC su una porta = uplink AP/hub/guest
    });
    return store._driftReport;
}

// ── B1: la Verifica diventa STATO (Panoramica «Vero», Fase 2) ────────
// Persiste un'ISTANTANEA COMPATTA dell'ultima Verifica nel documento: solo i
// conteggi (chiavi fisse, piccolo), l'esito del banner e il timestamp — MAI il
// dump completo delle righe (endpoint inclusi: può essere grande). La Panoramica
// «Vero» la legge come stato persistente; la governance NIS2 vuole la stessa
// traccia nel tempo. Chiamata SOLO da runDriftCheck (l'evento Verifica reale):
// il ricalcolo dopo il Sync veloce (app-snmp.js) NON persiste — non ha fatto lo
// sweep di presenza multi-segnale, quindi non è una Verifica completa.
function _driftPersistSnapshot(){
    const rep = store._driftReport;
    if(!rep || !rep.counts) return;
    // driftBannerKind è un bare-global (lib/drift-report.js via <script>), come già
    // usato in _renderDriftReport: nessuna nuova lettura dal ponte win.*.
    const kind = (typeof driftBannerKind === 'function') ? driftBannerKind(rep.counts, rep) : null;
    const prevVerify = store.state.lastVerify || null;   // per l'avviso: «cosa è cambiato rispetto a prima»
    store.state.lastVerify = {
        at: Date.now(),
        counts: Object.assign({}, rep.counts),   // conteggi a chiavi note (dimensione fissa)
        banner: kind,                            // 'discrepancies' | 'blind' | 'aligned'
        docCount: rep.docCount || 0,             // per il caso "cieco" (nulla verificabile)
    };
    // Marchia QUESTO report come «esito di una Verifica»: solo un report così alimenta
    // le righe-categoria navigabili della Panoramica «Vero» e lo specchio dei conteggi.
    // Un Sync (app-snmp.js:421) ricalcola store._driftReport per l'ingrigimento presenza
    // creando un NUOVO oggetto SENZA questo flag → non si spaccia per Verifica (evita la
    // desync «mai eseguita» + differenze vive, e la contaminazione di lastVerify.counts).
    rep._fromVerify = true;
    notifyVerifyDone(prevVerify, store.state.lastVerify);
}

// ── Proof-state persistente (spec Proof-State unificato §3.1, §6) ────
// Dopo la Verifica (poll SNMP + sweep presenza + drift buckets) fissa `n.proof` su
// OGNI nodo, dagli STESSI segnali che il Drift ha già classificato — nessuna nuova
// interrogazione. `deriveNodeProof` (lib/proof.js, bare-global come `driftBannerKind`)
// applica le regole d'onestà: "assente" solo con evidenza dura (macOrphan = trustAbsent
// = ARP-miss on-segment), un remoto muto è 'unverified' (grigio, mai absent), un IP/
// identità che contraddice il documento vince come 'diverged'. Persistito come i dati
// SNMP: il `markDirty` del chiamante lo salva, ma NON è un passo di undo (§3.1). La
// vista NON lo tocca — si scrive solo qui, in un'azione che interroga la realtà.
function _driftWriteProofState(sweep, snmpPolled){
    const rep = store._driftReport;
    if(!rep || typeof deriveNodeProof !== 'function') return;
    const now = Date.now();
    const reachable = (sweep && sweep.reachable) || {};
    const _ids = rows => new Set((rows || []).map(r => r && r.nodeId).filter(Boolean));
    const absentIds = _ids(rep.macOrphan);      // trustAbsent = evidenza dura di assenza
    const unverIds  = _ids(rep.unverified);     // subnet fuori portata sweep = grigio
    const divergedIds = new Set([               // la realtà contraddice il documento
        ...(rep.ipChanged || []).map(r => r && r.nodeId).filter(Boolean),
        ...(rep.identityDrift || []).filter(r => r && r.identity).map(r => r.nodeId).filter(Boolean),
    ]);
    for(const n of (store.state.nodes || [])){
        if(!n) continue;
        const ip = ((n.integration || {}).host || n.ip || '').trim();
        const reach = ip ? reachable[ip] : null;   // {alive, via} | undefined
        const snmpOk = !!(snmpPolled && n.snmpStatus === 'ok');
        n.proof = deriveNodeProof({
            prev: n.proof,
            snmpOk,
            reachable: (reach == null) ? null : (reach.alive === true),
            diverged: divergedIds.has(n.id),
            absentEvidence: absentIds.has(n.id),
            attempted: snmpOk || reach != null || absentIds.has(n.id) || unverIds.has(n.id) || divergedIds.has(n.id),
            method: snmpOk ? 'snmp' : (reach ? methodOfVia(reach.via) : null),
        }, now);
    }
    // Alimenta l.portDown dal bucket ghostCable (dedotti con porta d'accesso down da
    // ≥N sync): UNA fonte sola per «cavo dedotto senza evidenza». cableProof lo ghosta
    // anche quando il device risponde per altra via (multi-homed). Il manuale non entra
    // qui (ghostCable è dedotti-only) → resta Dichiarato: cablaggio ≠ liveness.
    const ghostIds = new Set((rep.ghostCable || []).map(r => r && r.id).filter(Boolean));
    const shutIds  = new Set((rep.shutCable  || []).map(r => r && r.id).filter(Boolean));
    for(const l of (store.state.links || [])){
        if(!l || l.id == null) continue;
        if(ghostIds.has(l.id)) l.portDown = true; else if(l.portDown) delete l.portDown;
        // …e la VLAN non letta: il cavo dedotto verso quella porta d'accesso non si giudica (lib/proof.js).
        const blind = l.autoLinked ? unreadVlanOfLink(l, store.state.ports, pid => nodeById(getPortNodeId(pid))) : null;
        if(blind) l.unreadVlan = blind; else if(l.unreadVlan) delete l.unreadVlan;
        // …e l.portShut dal bucket shutCable (cavi DICHIARATI con un estremo in
        // `shutdown`): UNA fonte sola anche qui, così «ignora» su quella riga vale
        // pure per il badge del cavo, invece di farlo riapparire da un'altra strada.
        if(shutIds.has(l.id)) l.portShut = true; else if(l.portShut) delete l.portShut;
    }
}

// ── Presenza delle VM: cosa dice la rete, ACCANTO a ciò che hai dichiarato ──────────
// Lo stato di una VM (acceso/spento) lo commuti tu; qui si scrive `vm.proof` con gli STESSI segnali che la
// Verifica ha appena raccolto per i nodi (sweep sugli IP delle vNIC, ARP vivo, MAC-table e ARP/ND dei router) e
// lo stesso vocabolario di prova. «Risponde» è una prova; il silenzio no (lib/vm-presence.js).
// Non passa dai bucket rossi del Drift: una VM spenta non è un'anomalia.
// Con `state.autoVmState` (opt-in, spento di default) la rete scrive anche `vm.state`, ma solo dove è vuoto o
// l'aveva scritto lei: uno stato commutato da una persona non si tocca, la discrepanza resta da vedere.
// Il Sync non passa di qui: non ha la sweep. Ritorna il resoconto di `applyPresence`.
function _driftWriteVmPresence(sweep){
    const keys = list => new Set((list || []).map(m => macKey(m)).filter(Boolean));
    const ctx = {
        reach: (sweep && sweep.reachable) || null,
        liveMacs: keys(Object.values((sweep && sweep.arpTable) || {})),               // l'ARP della sweep: misura di adesso
        neighborMacs: keys(_lastSnmpSnap && _lastSnmpSnap.observedMacs),               // FDB, ARP/ND dei router, lease: ricordi
    };
    const r = applyPresence(store.state.nodes, ctx, {
        follow: !!store.state.autoVmState,
        beforeStateWrite: () => pushHistory(),   // un solo punto di annulla per il lotto, PRIMA di scrivere
    });
    if(r.changes.length){
        const to = k => r.changes.filter(c => c.to === k).length;
        logAudit('vm-state-auto', { target: r.changes.length === 1 ? (r.changes[0].vm.name || r.changes[0].vm.id) : `${r.changes.length} VM`,
            summary: `${to('running')} → ${t('hv.running')} · ${to('stopped')} → ${t('hv.stopped')}` });
    }
    return r;
}

// ── Sweep di raggiungibilità (audit presenza multi-segnale) ──────────
// Interroga il server (ping ICMP / ARP / TCP) sugli IP documentati: stabilisce
// la PRESENZA dei device che NON parlano SNMP. Ritorna { ip: { alive, via } } o
// null se non c'è nulla da verificare / errore. Usata SOLO da "Verifica
// documentazione" (non dal Sync veloce, per non rallentarlo).
async function _driftReachabilitySweep(){
    const state = store.state;
    // Gli IP dei nodi E quelli delle VM che ospitano: una VM non era mai contattata, e il suo stato
    // restava solo quello che una persona aveva scritto (v. _driftWriteVmPresence).
    const ips = [...new Set([
        ...(state.nodes || [])
            .map(n => ((n.integration || {}).host || n.ip || '').trim())
            .filter(ip => /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)),
        ...vmSweepIps(state.nodes),
    ])];
    if(!ips.length) return null;
    // Con scadenza lato client, scalata sul numero di IP (ondate da REACHABILITY_BATCH): il suo
    // `await` sta DENTRO runDriftCheck, e una risposta che non torna terrebbe acceso
    // `_driftRunning` — la Verifica, e con lei il monitoraggio «Completo», non partirebbero più.
    // Alla scadenza (o a un errore) si torna `null`, come sempre: la Verifica prosegue SENZA
    // la presenza multi-segnale, e non dichiara assente nessuno (manca l'osservabilità).
    const ms = reachabilityBudgetMs(ips.length);
    try{
        const d = await postJsonWithDeadline('/api/reachability', JSON.stringify({ ips }), ms);
        return (d && d.ok) ? { reachable: d.results || {}, arpTable: d.arpTable || {} } : null;
    }catch(e){
        if(e && e.deadline) console.warn(`[verifica] sweep di raggiungibilità abbandonato: nessuna risposta entro ${Math.round(ms / 1000)} s`);
        return null;
    }
}

// ── Entry point: bottone "Verifica documentazione" ───────────────────
// opts.silent: Verifica PROGRAMMATA (timer) — calcola e persiste come la manuale,
// ma NON ruba lo schermo: niente alert, niente spinner sul bottone, non forza la
// Panoramica. Aggiorna comunque proof-state/freschezza (feedback discreto). Resta
// "rileva, non adotta": nessuna adozione automatica, come la Verifica a mano.
async function runDriftCheck(opts = {}){
    const silent = !!opts.silent;
    const state = store.state;
    if(_driftRunning || store._snmpSyncing){
        // Un clic su «Verifica» mentre una lettura è in corso tornava SENZA dire niente:
        // col giro del monitoraggio (~2,5 min sul lab) sembrava un bottone rotto. La
        // programmata invece tace (è lo scheduler a ripresentarsi, v. isBlocked).
        if(!silent) _showToast(t(store._autoMonitorRunning ? 'msg.net.busyMonitor' : 'msg.net.busySync'), 'warn');
        return;
    }
    const hasSnmp = state.nodes.some(n => hasSnmpTarget(n));
    // I lease DHCP sono una fonte valida anche senza SNMP (rete dietro firewall):
    // se ce ne sono, la Verifica gira lo stesso (il poll SNMP viene saltato).
    const hasLeases = Array.isArray(store._dhcpLeases) && store._dhcpLeases.length > 0;
    if(!hasSnmp && !hasLeases){ if(!silent) showAlert(t('msg.net.noSnmpDevicesDoc')); return; }
    _driftRunning = true;
    // Segnale cross-modulo: pollAllSNMP (app-snmp.js) lo legge per sapere che è la
    // Verifica a possedere il bottone #btn-drift (scrive il progresso ma NON fa flash
    // né ripristino: lo fa runDriftCheck a fine controllo).
    store._driftRunning = true;
    // ...ma solo la Verifica VISIBILE possiede il bottone. La programmata (silent) non
    // lo tocca — e quindi non lo ripristina. Senza distinguere i due casi, pollAllSNMP
    // vedeva _driftRunning, ci scriveva comunque il progresso e delegava il ripristino
    // a una Verifica che il bottone non l'aveva nemmeno preso: risultato, lo spinner
    // restava acceso per sempre (monitoraggio automatico a profondità 'full').
    // Invariante ora esplicito: CHI SCRIVE SUL BOTTONE È CHI LO RIPRISTINA.
    store._driftOwnsActivityBtn = !silent;
    const btn = silent ? null : document.getElementById('btn-drift');  // silent: non toccare il bottone
    // Salvataggio idempotente: se un flash di Sync standalone ha già messo qui
    // l'etichetta originale, NON sovrascriverla col testo del flash.
    if(btn){ btn.disabled = true; if(btn.dataset._lbl == null) btn.dataset._lbl = btn.innerHTML; btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>'; }
    try {
        const docSnap = _driftBuildDocSnapshot();      // PRIMA del sync (i campi base verranno sovrascritti)
        // silent propagato: il poll di una Verifica programmata non deve scrivere NULLA
        // sul bottone attività (secondo lucchetto sull'invariante qui sopra).
        if(hasSnmp) await win.pollAllSNMP({ deferPresence:false, silent, byVerify:true }); // no ricalcolo presenza differito: la Verifica fa già il compute completo con sweep (evita doppio streak — DRIFT-A1)
        const sweep = await _driftReachabilitySweep();  // presenza multi-segnale (ping/ARP/TCP) + tabella ARP
        _driftComputeFromDoc(docSnap, sweep || {});     // streaks + snapshot realtà + buildDriftReport
        _driftAutoRenewIps();                           // opt-in: rinnova IP dei MAC noti (DHCP)
        _driftPersistSnapshot();                        // B1: la Verifica resta come stato (Panoramica «Vero»)
        _driftWriteProofState(sweep || {}, hasSnmp);    // Proof-State: fissa n.proof su ogni nodo (persistito, non-undo)
        _driftWriteVmPresence(sweep);                   // le VM: vm.proof accanto allo stato dichiarato (e vm.state, se «segui» è acceso)
        reconcileMiscabling();                          // Proof-State: marca i cavi col vicino osservato ≠ dichiarato (l.miscabled)
        markDirty();
        // Storico: registra la riga di timeline SUBITO dopo calcolo/persistenza, PRIMA
        // del rendering — così un eventuale errore nella UI a valle non impedisce mai il
        // salvataggio della Verifica (Fase 3, best-effort).
        _appendVerifyTimeline(silent);
        _persistPresence();   // la misura di presenza non aspetta un Salva (vedi sotto)
        // B4 — il risultato ATTERRA nella Panoramica «Vero» (overlay ritirato): se non
        // sei già lì, ti ci porta, così la Verifica "resta" invece di lampeggiare in un
        // overlay. setOverview è bare-global (expose di app-overview), typeof-guard.
        // silent: NON forzare la vista (la Verifica programmata non deve rubare lo schermo).
        if(!silent && typeof setOverview === 'function' && store._viewMode !== 'overview') setOverview(true);
        // renderAll SEMPRE (rAF-coalescato): subbar/nextStep e ingrigimento assenti
        // devono riflettere l'esito appena calcolato, non solo i rinnovi IP. Anche in
        // silent: aggiorna il chip di freschezza («ultima prova: N fa») = feedback discreto.
        renderAll();
        _renderDriftReport();   // overlay dormiente: rispecchia solo nella Panoramica «Vero»
    } catch(e){
        // silent: la Verifica programmata non apre alert; logga e riproverà al prossimo tick.
        if(silent) console.warn('[auto-verify] verifica programmata fallita:', e && e.message || e);
        else showAlert(t('msg.net.docCheckFailed') + (e && e.message || e));
    } finally {
        _driftRunning = false;
        store._driftRunning = false;
        store._driftOwnsActivityBtn = false;
        if(btn){ btn.disabled = false; if(btn.dataset._lbl){ btn.innerHTML = btn.dataset._lbl; delete btn.dataset._lbl; } }
    }
}

// ── Monitoraggio automatico UNIFICATO (un solo scheduler, due profondità) ──
// Un solo timer: a ogni tick esegue la profondità scelta —
//   'light' → win.pollAllSNMP({dataOnly:true})  (solo valori SNMP, nessuno storico)
//   'full'  → runDriftCheck({silent:true})       (Verifica completa + timeline/snapshot)
// La Verifica INGLOBA già il polling SNMP: le due profondità NON girano insieme, si
// sceglie quella eseguita a ogni tick (config/migrazione in lib/auto-monitor.js).
// "Rileva, non adotta": nessuna adozione automatica. Limite onesto: vive nel browser
// (serve la scheda APERTA, non per forza in primo piano). Il prossimo giro è in
// store._autoMonitorNextAt (badge).
// La macchina (cadenza, giro DOVUTO e recupero) vive in lib/auto-monitor.js
// (createMonitorScheduler): qui si attacca solo il giro vero e lo stato visibile.
// ⚠️ NON si ferma a scheda nascosta: un monitoraggio che si spegne appena si passa a un'altra
// finestra non monitora niente. In background rete e timer girano (Chrome rallenta i timer,
// non le fetch); a restare sospeso è solo il disegno (rAF), che si rinfresca al ritorno.
// Un giro che non può partire perché un Sync/Verifica tiene il campo NON si perde e non
// lascia il badge a «0s»: resta dovuto e parte appena il campo è libero.
const _monitor = createMonitorScheduler({
    getConfig: () => effAutoConfig(store.state.autoPoll),
    isBlocked: () => _driftRunning || !!store._snmpSyncing || !!store._timeTravel,   // non sovrapporre a Sync/Verifica (mai due sweep SNMP insieme); e non mentre si guarda il PASSATO: scriverebbe misure di adesso su nodi di allora
    run: async (cfg) => {
        if(cfg.depth === 'full') await runDriftCheck({ silent: true });   // include SNMP + storico
        else await win.pollAllSNMP({ dataOnly: true });                   // 'light': solo dati SNMP (come runDriftCheck, non guardato)
    },
    onChange: () => {
        store._autoMonitorNextAt = _monitor.nextAt();                     // il badge legge da qui
        store._autoMonitorRunning = _monitor.isRunning();                 // ...e da qui: un giro in corso si VEDE (il programmato è silenzioso: Salva spento, nessuna scritta)
        if(typeof _updateAutoPollBadge === 'function') _updateAutoPollBadge();
    },
    onError: (e) => console.warn('[auto-monitor] giro fallito:', e && e.message || e),   // riproverà alla prossima scadenza
});

// Rearm idempotente: ferma i timer e li riavvia se il monitoraggio è ATTIVO con un
// intervallo. Chiamata da setAutoMonitor e al caricamento progetto (app-core.loadProject).
export function _startAutoMonitor(){ if (store._currentUser?.role === 'technician') return; _monitor.start(); }
export function _stopAutoMonitor(){ _monitor.stop(); }

// Setter unico dal popover Automazioni: setAutoMonitor(enabled, interval, depth),
// passa null al campo che non cambi. Persiste lo schema NUOVO (enabled/interval/depth)
// e ritira i legacy (autoVerify/verifyEvery): da qui la fonte è enabled/interval/depth.
// Al cambio profondità l'intervallo viene clampato al set della nuova (auto-monitor.js).
function setAutoMonitor(enabled, interval, depth){
    if(!store.state.autoPoll) store.state.autoPoll = {};
    const ap = store.state.autoPoll;
    const cur = effAutoConfig(ap);
    const newDepth = (depth !== null) ? (depth === 'light' ? 'light' : 'full') : cur.depth;
    ap.enabled  = (enabled !== null) ? !!enabled : cur.enabled;
    ap.depth    = newDepth;
    ap.interval = clampMonitorInterval(newDepth, (interval !== null) ? interval : cur.interval);
    delete ap.autoVerify; delete ap.verifyEvery;   // ritira i legacy: da ora la fonte è enabled/interval/depth
    markDirty();
    _startAutoMonitor();
    if(typeof renderAutomationMenu === 'function') renderAutomationMenu();   // aggiorna toggle + profondità + intervalli
}

// ── Storico: riga di timeline leggera per ogni Verifica (Fase 3) ─────
// A ogni Verifica (auto o manuale) registra una "fotografia leggera" (~1 KB) FUORI
// dal JSON di progetto: /api/projects/:id/history/timeline. È la linea del tempo
// (divergenze/dimensione nel tempo). Opt-out con autoPoll.snapshotOnVerify=false.
// Best-effort: fire-and-forget, non blocca né alza mai alert; at/by li fissa il
// server (autorevoli). Solo admin persiste (route requireAdmin): un viewer riceve
// 403 e la Verifica prosegue comunque.
function _appendVerifyTimeline(silent){
    try {
        if(store.state.autoPoll && store.state.autoPoll.snapshotOnVerify === false) return;   // opt-out esplicito
        if(!store.currentProjectId) return;
        const rep = store._driftReport || {};
        const body = {
            verify: silent ? 'auto' : 'manual',
            counts: rep.counts || {},
            totals: { nodes: (store.state.nodes||[]).length, cables: (store.state.links||[]).length },
        };
        fetch(`/api/projects/${store.currentProjectId}/history/timeline`, {
            method:'POST', headers:{'Content-Type':'application/json'},
            body: JSON.stringify(body),
        }).then(() => { document.dispatchEvent(new CustomEvent('inp:timeline-appended')); })   // la Time Machine rilegge le Verifiche
          .catch(()=>{});   // lo storico è un di più: mai disturbare la Verifica
    } catch(_){ /* best-effort */ }
}

// La PRESENZA appena misurata va salvata SUBITO, fuori dal JSON di progetto: non è
// una modifica al documento (quella la fa l'utente e aspetta Salva), è una misura —
// e il monitoraggio automatico ne produce una ogni ora. Senza questa riga il
// risultato viveva solo in memoria: al primo ricaricamento il pavimento tornava a
// dipingere dall'ultimo salvataggio, e un apparato spento tornava verde.
// Best-effort come la timeline: se fallisce, la Verifica prosegue e il colore resta
// giusto in questa sessione. Il merge alla riapertura sta in lib/presence-store.js.
function _persistPresence(){
    try {
        if(!store.currentProjectId || typeof collectPresence !== 'function') return;
        const body = collectPresence(store.state);
        if(!Object.keys(body.nodes).length) return;   // niente da dire = niente scrittura
        fetch(`/api/projects/${store.currentProjectId}/history/presence`, {
            method:'PUT', headers:{'Content-Type':'application/json'},
            body: JSON.stringify(body),
        }).catch(()=>{});
    } catch(_){ /* best-effort */ }
}

// ── Azioni 1-click ───────────────────────────────────────────────────
function _driftAllRows(){
    const rep = store._driftReport;
    if(!rep) return [];
    return [].concat(rep.stateDrift, rep.macOrphan, rep.undocumented, rep.ghostCable, rep.shutCable || [], rep.ipChanged || [], rep.unverified || [], rep.identityDrift || [], rep.ifHealth || [], rep.sensorHealth || [], rep.sensorWarn || [], rep.neighborLost || [], rep.outletMoved || []);
}
function _driftFindRow(key){ return _driftAllRows().find(r => r.key === key) || null; }
function _driftDropRow(key){
    const rep = store._driftReport;
    if(!rep) return;
    for(const cat of ['stateDrift','macOrphan','undocumented','ghostCable','shutCable','ipChanged','unverified','identityDrift','ifHealth','sensorHealth','sensorWarn','neighborLost','outletMoved']){
        if(!Array.isArray(rep[cat])) continue;
        rep[cat] = rep[cat].filter(r => r.key !== key);
        if(cat === 'undocumented'){
            // counts.undocumented resta "solo infra"; gli endpoint hanno il loro conteggio.
            rep.counts.undocumented = rep.undocumented.filter(r => r.cls !== 'endpoint').length;
            rep.counts.undocumentedEndpoint = rep.undocumented.filter(r => r.cls === 'endpoint').length;
        } else if(cat === 'identityDrift'){
            // counts.identityDrift = solo serial/model (azionabile); il solo-firmware
            // (informativo) è contato a parte, come infra/endpoint per i non-documentati.
            rep.counts.identityDrift = rep.identityDrift.filter(r => r.identity).length;
            rep.counts.identityFirmware = rep.identityDrift.filter(r => !r.identity && !r.failover).length;
        } else {
            rep.counts[cat] = rep[cat].length;
        }
    }
    // Tieni l'istantanea persistita coerente con le righe risolte a mano: dopo una
    // decisione 1-click i conteggi del report calano, e la Panoramica «Vero» non
    // deve mostrare un numero più alto del reale. Il chiamante (driftIgnore /
    // driftApply*) fa già markDirty → lo specchio viene salvato con l'azione. `at`
    // e `banner` restano quelli della Verifica: cambia solo il residuo da decidere.
    // GATE su `_fromVerify`: rispecchia SOLO se `rep` è l'esito di una Verifica — se
    // un Sync ha sostituito store._driftReport nel frattempo, i suoi conteggi NON
    // devono contaminare la snapshot della Verifica (che tiene `at`/`banner` propri).
    const _lv = store.state && store.state.lastVerify;
    if(_lv && rep && rep._fromVerify && rep.counts) _lv.counts = Object.assign({}, rep.counts);
}
function driftIgnore(key){
    const state = store.state;
    if(!key) return;
    if(!Array.isArray(state.driftIgnores)) state.driftIgnores = [];
    if(!state.driftIgnores.includes(key)){ state.driftIgnores.push(key); markDirty(); }
    _driftDropRow(key);
    _renderDriftReport();
}
function driftApplyDoc(key){
    const state = store.state;
    const row = (store._driftReport && store._driftReport.stateDrift || []).find(r => r.key === key);
    if(!row || !row.patch) return;
    const { pid, status, speed, duplex, vlan, trunkVlans, linkId } = row.patch;
    pushHistory();
    if(!state.ports[pid]) state.ports[pid] = {};
    // allinea la DOC alla realta': scrivo i valori reali come nuovi valori base
    // e rimuovo gli override divergenti (cosi' al re-check doc == realta').
    if(status != null) state.ports[pid].status = status;
    if(speed  != null) state.ports[pid].speed  = speed;
    if(duplex != null) state.ports[pid].duplex = duplex;
    if(vlan   != null) state.ports[pid].vlan   = vlan;
    clearPortOverrides(state.ports[pid]);
    // Le VLAN trasportate si adottano sul CAVO: è lì che vive la dichiarazione
    // («VLAN trasportate» del pannello Proprietà cavo). Scriverle sulla porta
    // sarebbe scrivere una misura, e il poll dopo la riscriverebbe da sé.
    if(linkId && trunkVlans){
        const lk = state.links.find(x => x.id === linkId);
        if(lk){ lk.trunkVlans = trunkVlans; lk.mode = 'trunk'; }
    }
    if(typeof logAudit === 'function') logAudit('drift-apply', { target: row.label, summary: (row.diffs || []).map(d => `${d.field}→${d.real}`).join(', ') });
    markDirty(); renderAll();
    _driftDropRow(key);
    _renderDriftReport();
}
// Applica il cambio IP rilevato (stesso MAC, IP diverso in rete): aggiorna l'IP
// principale del nodo (e l'host SNMP se era l'IP vecchio), registra in audit.
function driftApplyIpChange(key){
    const row = (store._driftReport && store._driftReport.ipChanged || []).find(r => r.key === key);
    if(!row || !row.newIp) return;
    const n = row.nodeId ? nodeById(row.nodeId) : null;
    if(!n){ showAlert(t('msg.net.nodeNotFoundIp')); return; }
    // G3 manual-first: un IP fissato a mano non si sovrascrive in silenzio →
    // conferma esplicita prima di sbloccare il pin manuale.
    if(n.ipManual && !window.confirm(t('drift.ipManualConfirm',{ip:row.newIp}))) return;
    pushHistory();
    const oldIp = row.oldIp || '';
    n.ip = row.newIp;
    n.ipManual = false;                       // ora deriva dalla rete (verificata)
    if(!n.integration) n.integration = {};
    const ih = String(n.integration.host || '').trim();
    if(!n.integration.hostManual && (!ih || ih === oldIp)) n.integration.host = row.newIp;
    if(typeof logAudit === 'function') logAudit('drift-ipchange', { target: row.label || n.name || n.id, summary: `${oldIp || '?'} → ${row.newIp}` });
    markDirty(); renderAll();
    _driftDropRow(key);
    _renderDriftReport();
}
// «Apply» on a moved endpoint: the drawn cable goes where the device is now. It stays the person's cable.
function driftApplyOutlet(key){
    const rows = (store._driftReport && store._driftReport.outletMoved) || [];
    const row = rows.find(r => r.key === key);
    if(!row || row.kind !== 'moved') return;
    const done = _applyOutletMove(row, rows, () => pushHistory());
    if(!done.ok){ showAlert(t(done.reason === 'occupied' ? 'drift.outletOccupied' : 'drift.outletStale')); return; }
    for(const r of done.moved){
        if(typeof logAudit === 'function') logAudit('outlet-move', { target: r.label, summary: `${r.fromName} → ${r.toName || r.swName}` });
    }
    markDirty(); renderAll();
    for(const r of done.moved) _driftDropRow(r.key);
    _renderDriftReport();
}
// Adotta l'identità hardware rilevata: allinea i campi DICHIARATI (serial/model/
// firmware) del nodo a quelli MISURATI via ENTITY-MIB. È la conferma esplicita
// "sì, l'apparato è stato sostituito (o aggiornato): aggiorna la mia doc".
function driftApplyIdentity(key){
    const row = (store._driftReport && store._driftReport.identityDrift || []).find(r => r.key === key);
    if(!row || !row.patch) return;
    const n = row.nodeId ? nodeById(row.nodeId) : null;
    if(!n) return;
    pushHistory();
    adoptIdentityFromRead(n, row.patch);   // copia dalla misura E registra la provenienza (il segno dice «Misurato»)
    if(row.patch.portMacs) acceptDeviceMacs(n);   // gli indirizzi nuovi diventano quelli dell'apparato
    if(typeof logAudit === 'function') logAudit('drift-identity', { target: row.label || n.name || n.id, summary: (row.diffs || []).map(d => `${d.field}→${d.real}`).join(', ') });
    markDirty(); renderAll();
    _driftDropRow(key);
    _renderDriftReport();
}
// ── Auto-rinnovo IP (DHCP) per MAC noto — opt-in, default OFF ─────────
// Quando `state.autoIpRenew` è attivo, i cambi IP rilevati da "Verifica
// documentazione" (MAC documentato visto VIVO a un IP diverso) sui nodi con
// IP NON fissato a mano (`ipManual` falsy) vengono applicati da soli: l'identità
// è il MAC, l'IP è un attributo effimero del DHCP. Gli IP pinnati a mano restano
// in tabella per revisione umana → manual-first preservato dove conta davvero.
// Ritorna quanti ne ha rinnovati. Agisce SOLO da runDriftCheck (il Sync non ha
// la mappa MAC→IP-vivo, quindi `ipChanged` lì è vuoto).
function _driftAutoRenewIps(){
    if(!store.state.autoIpRenew) return 0;
    const rep = store._driftReport;
    const rows = (rep && rep.ipChanged) || [];
    if(!rows.length) return 0;
    let applied = 0;
    for(const row of rows.slice()){
        if(!row.newIp || !row.nodeId) continue;
        const n = nodeById(row.nodeId);
        if(!n || n.ipManual) continue;            // IP statico/manuale: non si tocca
        if(applied === 0) pushHistory();          // un solo punto di undo per il lotto
        const oldIp = row.oldIp || '';
        n.ip = row.newIp;
        n.ipManual = false;                       // deriva dalla rete (verificata)
        if(!n.integration) n.integration = {};
        const ih = String(n.integration.host || '').trim();
        if(!n.integration.hostManual && (!ih || ih === oldIp)) n.integration.host = row.newIp;
        logAudit('drift-ipchange-auto', { target: row.label || n.name || n.id, summary: `${oldIp || '?'} → ${row.newIp}` });
        _driftDropRow(row.key);
        applied++;
    }
    return applied;
}
// Toggle per-progetto del rinnovo automatico IP (UI in proprietà floor).
function setAutoIpRenew(on){
    store.state.autoIpRenew = !!on;
    markDirty();
    renderAutomationMenu();
}
// Toggle per-progetto «segui lo stato osservato» delle VM (UI nel popover Automazioni). Default OFF: le VM mostrano
// cosa dice la rete accanto allo stato dichiarato, ma non lo riscrivono. Da ON, la Verifica scrive `vm.state` solo
// dove è vuoto o l'aveva scritto lei (lib/vm-presence.js `followedState`).
function setAutoVmState(on){
    store.state.autoVmState = !!on;
    markDirty();
    renderAutomationMenu();
}
// Toggle per-progetto: mostra i dispositivi utente/BYOD in chiaro invece di
// collassarli nel gruppo grigio (controllo manuale puro). Default OFF = storico.
function setDriftShowEndpoints(on){
    store.state.driftShowEndpoints = !!on;
    markDirty();
    _renderDriftReport();
}
function driftInvestigate(key){
    const state = store.state;
    const row = _driftFindRow(key);
    if(!row) return;
    _closeDriftReport();
    // B3/B4: «Investiga» è riusato nel drill-down «Vero». Se siamo nella Panoramica
    // bisogna USCIRE alla mappa (come _gotoNode), altrimenti il nodo si focalizza
    // dietro la vista overview e il clic sembra morto (nessun feedback).
    if(store._viewMode === 'overview' && typeof setOverview === 'function') setOverview(false);
    if(row.pid){
        const n = getNodeByPortId(row.pid);
        if(n){ if(typeof ensureNodeRackVisible==='function') ensureNodeRackVisible(n); store.selType='port'; store.selId=row.pid; if(typeof trace==='function') trace(row.pid); renderAll(); if(typeof focusNode==='function') focusNode(n); }
    } else if(row.id){
        const l = state.links.find(x => x.id === row.id);
        if(l){ const n = getNodeByPortId(l.src) || getNodeByPortId(l.dst); if(typeof store.highPath!=='undefined' && store.highPath.add) store.highPath.add(row.id); store.selType=null; store.selId=null; if(n && typeof ensureNodeRackVisible==='function') ensureNodeRackVisible(n); renderAll(); if(n && typeof focusNode==='function') focusNode(n); }
    } else if(row.sig || row.mac){
        const sig = row.sig || _driftNorm(row.mac);
        const n = state.nodes.find(x => x.mac && _driftNorm(x.mac) === sig);
        if(n && typeof selectAndFocusNode==='function') selectAndFocusNode(n);
        else showAlert(t('msg.net.macSeenUnassociated',{mac:row.mac || sig}));
    } else if(row.nodeId){
        // Righe identità hardware: solo nodeId → apri il device nella mappa.
        const n = nodeById(row.nodeId);
        if(n && typeof selectAndFocusNode==='function') selectAndFocusNode(n);
    }
}

// ── Rendering del pannello (overlay) ─────────────────────────────────
// tk = chiave i18n risolta a render-time (t(c.tk)), così il cambio lingua si
// riflette riaprendo l'overlay.
const _DRIFT_CATS = [
    { k:'consistent',   tk:'drift.catConsistent',   i:'fa-circle-check',         c:'#39d353', collapsed:true },
    // Porte di un apparato che HA risposto e che l'SNMP non ha mai letto: non coerenti, non
    // divergenti. Copertura, non lavoro: sezione chiusa, fuori dal «da verificare».
    { k:'portUnverified', tk:'drift.catPortUnverified', i:'fa-circle-minus',     c:'#6e7681', collapsed:true },
    { k:'stateDrift',   tk:'drift.catStateDrift',   i:'fa-triangle-exclamation', c:'#d29922' },
    { k:'identityDrift',tk:'drift.catIdentity',     i:'fa-fingerprint',          c:'#db61a2' },
    { k:'ipChanged',    tk:'drift.catIpChanged',    i:'fa-right-left',           c:'#39c5ff' },
    { k:'outletMoved',  tk:'drift.catOutletMoved',  i:'fa-plug-circle-exclamation', c:'#d29922' },
    { k:'macOrphan',    tk:'drift.catMacOrphan',    i:'fa-ghost',                c:'#8b949e' },
    { k:'unverified',   tk:'drift.catUnverified',   i:'fa-plug-circle-xmark',    c:'#6e7681' },
    { k:'undocumented', tk:'drift.catUndocumented', i:'fa-circle-question',      c:'#58a6ff' },
    { k:'ghostCable',   tk:'drift.catGhost',        i:'fa-link-slash',           c:'#f85149' },
    { k:'shutCable',    tk:'drift.catShut',         i:'fa-ban',                  c:'#cf222e' },
    // Salute delle interfacce: un fatto MISURATO (contatori in salita fra due letture), non una divergenza dal documento.
    // Informativo: fuori dal «da verificare» e dal banner, ma visibile (v. lib/drift-report.js).
    { k:'ifHealth',     tk:'drift.catIfHealth',     i:'fa-heart-pulse',          c:'#d29922', info:true },
    // Sensori ambientali con una gravita' (dell'apparato, o una soglia scritta dall'utente — la riga dice quale). I CRITICI sono
    // lavoro (ventola ferma, alimentatore in guasto) e contano nel «da verificare»; gli avvisi sono solo informazione.
    { k:'sensorHealth', tk:'drift.catSensorCrit',   i:'fa-temperature-full',     c:'#f85149' },
    { k:'sensorWarn',   tk:'drift.catSensorWarn',   i:'fa-temperature-half',     c:'#d29922', info:true },
    // Vicini LLDP/CDP che non si sentono piu': informazione (silenzio ≠ contraddizione), non una divergenza dal documento.
    { k:'neighborLost',  tk:'drift.catNeighborLost', i:'fa-link-slash',           c:'#8b949e', info:true },
];
function _driftEnsureOverlay(){
    let ov = document.getElementById('drift-overlay');
    if(!ov){
        ov = document.createElement('div');
        ov.id = 'drift-overlay';
        ov.className = 'drift-overlay';
        const _ttl = t('report.drift');
        const _cls = t('common.close');
        ov.innerHTML = `<div class="drift-modal"><div class="drift-head"><span><i class="fas fa-clipboard-check"></i> <span id="drift-title">${_ttl}</span></span><button class="toolbar-btn" data-act="drift-close" data-tip="${_cls}"><i class="fas fa-times"></i></button></div><div class="drift-body" id="drift-body"></div></div>`;
        document.body.appendChild(ov);
        ov.addEventListener('mousedown', e => { if(e.target === ov) _closeDriftReport(); });
    }
    return ov;
}
function _closeDriftReport(){ const ov = document.getElementById('drift-overlay'); if(ov) ov.style.display = 'none'; }
// Esportata (B3): la Panoramica «Vero» riusa QUESTA stessa riga+azioni nel suo
// drill-down inline — nessuna logica d'azione duplicata, i data-act restano quelli
// delegati globalmente (funzionano da qualunque punto del documento).
// «Port-channel1: 1 membro su 2 giù (Ethernet0/2)» per la porta di un LAG con un membro senza link; '' altrimenti.
function _driftLagNote(pid){
    const ports = store.state.ports || {};
    const gid = (ports[pid] || {}).lagGroup;
    if(!gid || typeof lagDownMembers !== 'function') return '';
    const nodeId = getPortNodeId(pid);
    const d = lagDownMembers(Object.keys(ports)
        .filter(k => ports[k] && ports[k].lagGroup === gid && getPortNodeId(k) === nodeId)
        .map(k => ({ nodeId, name: ports[k].ifName || k, operUp: ports[k].operUp, adminDown: ports[k].adminDown })));
    if(!d) return '';
    const name = (store.state.lagGroups && store.state.lagGroups[gid]) || 'LAG';
    return `${typeof name === 'string' ? name : (name.name || 'LAG')}: ${t(d.down.length === 1 ? 'lag.warnDownOne' : 'lag.warnDown', { d: d.down.length, t: d.total, list: d.down.join(', ') })}`;
}
export function _driftRowHtml(cat, r){
    const esc = s => escapeHTML(String(s == null ? '' : s));
    let main, actions = '';   // main lo scrive OGNI ramo (l'ultimo è un else); actions resta vuota per le righe consistenti
    const invBtn = `<button class="drift-act" data-act="drift-investigate" data-key="${esc(r.key)}" data-tip="${t('drift.tipOpen')}"><i class="fas fa-magnifying-glass"></i></button>`;
    const ignBtn = `<button class="drift-act" data-act="drift-ignore" data-key="${esc(r.key)}" data-tip="${t('drift.tipIgnore')}"><i class="fas fa-eye-slash"></i></button>`;
    // L4: «Spiega» con l'Assistente AI (semina la domanda sul caso → loop Verifica→capisci→agisci).
    const explBtn = `<button class="drift-act" data-act="drift-explain" data-cat="${esc(cat)}" data-key="${esc(r.key)}" data-tip="${t('assistant.explain')}"><i class="fas fa-robot"></i></button>`;
    if(cat === 'stateDrift'){
        const _val = (f, v) => f === 'trunkVlans' ? vlanRanges(v) : v;   // le VLAN di un trunk a intervalli, non una per una
        const diffs = (r.diffs || []).map(d => `${esc(d.field)}: <s>${esc(_val(d.field, d.doc))}</s> → <b>${esc(_val(d.field, d.real))}</b>`).join(' · ');
        const _lagNote = _driftLagNote(r.pid);
        main = `<span class="drift-row-main">${esc(r.label)}</span><span class="drift-row-sub">${diffs}${_lagNote ? ` · ${esc(_lagNote)}` : ''}</span>`;
        actions = `<button class="drift-act apply" data-act="drift-apply-doc" data-key="${esc(r.key)}" data-tip="${t('drift.tipApply')}"><i class="fas fa-arrows-rotate"></i></button>${ignBtn}${invBtn}`;
    } else if(cat === 'identityDrift'){
        const FLD = { serialNumber: t('drift.idSerial'), model: t('drift.idModel'), firmwareVer: t('drift.idFirmware'), portMacs: t('drift.idMacs'), sysName: t('drift.idName') };
        // serial/model in evidenza; firmware attenuato (versione, non identità).
        const diffs = (r.diffs || []).map(d => {
            const cls = d.kind === 'firmware' ? ' drift-id-fw' : '';
            return `<span class="drift-id-diff${cls}">${esc(FLD[d.field] || d.field)}: <s>${esc(d.doc)}</s> → <b>${esc(d.real)}</b></span>`;
        }).join(' · ');
        // Un failover (il cluster letto elenca sia la serie documentata sia quella che risponde) non e' un
        // apparato sostituito: tag neutro, e niente «adotta» (riscriverebbe la serie con quella dell'altra unita').
        const _sd = (r.diffs || []).find(d => d.field === 'serialNumber') || {};
        const _fo = r.failover || null;
        const badge = r.identity
            ? `<span class="drift-why"><span class="drift-why-tag drift-id-swap" title="${esc(t('drift.idSwapTip'))}"><i class="fas fa-triangle-exclamation"></i> ${esc(t('drift.idSwap'))}</span></span>`
            : _fo
                ? `<span class="drift-why"><span class="drift-why-tag" title="${esc(t(_fo.source === 'declared' ? 'drift.idFailoverDeclaredTip' : 'drift.idFailoverTip', { from: _fo.docName || _sd.doc || '?', to: _fo.realName || _sd.real || '?' }))}"><i class="fas fa-right-left"></i> ${esc(t('drift.idFailover'))}</span></span>`
                : `<span class="drift-why"><span class="drift-why-tag" title="${esc(t('drift.idFwTip'))}">${esc(t('drift.idFwOnly'))}</span></span>`;
        main = `<span class="drift-row-main">${esc(r.label)}</span><span class="drift-row-sub">${diffs}</span>${badge}`;
        const applyBtn = r.patch
            ? `<button class="drift-act apply" data-act="drift-apply-identity" data-key="${esc(r.key)}" data-tip="${t('drift.tipApplyIdentity')}"><i class="fas fa-arrows-rotate"></i></button>`
            : '';
        actions = `${applyBtn}${ignBtn}${invBtn}`;
    } else if(cat === 'macOrphan'){
        main = `<span class="drift-row-main">${esc(r.label || r.mac)}</span><span class="drift-row-sub">${esc(r.mac)} — ${t('drift.notSeen')}</span>`;
        actions = `${ignBtn}${invBtn}`;
    } else if(cat === 'undocumented' || cat === 'undocumentedEndpoint'){
        const vlanStr = r.vlan != null ? ` · ${vlanPillHtml(r.vlan,{size:'xs'})}` : '';
        // Trasparenza: un tag per ogni segnale BYOD scattato → "perché è nascosto".
        // Etichetta in linguaggio comune (capibile dai non-tecnici); il dettaglio
        // tecnico preciso sta nel tooltip nativo (title=). Infra → reasons vuoto.
        const whyMap = {
            guestVlan:   [t('drift.whyGuestVlan'),   t('drift.whyGuestVlanTip')],
            crowdedPort: [t('drift.whyCrowdedPort'), t('drift.whyCrowdedPortTip', { n: r.portMacCount })],
            randomMac:   [t('drift.whyRandomMac'),   t('drift.whyRandomMacTip')],
        };
        const why = (Array.isArray(r.reasons) ? r.reasons : []).map(rs => whyMap[rs] || [rs, '']);
        const whyStr = why.length
            ? `<span class="drift-why">${why.map(([l, tip]) => `<span class="drift-why-tag" title="${esc(tip)}">${esc(l)}</span>`).join('')}</span>`
            : '';
        // Segnale sicurezza: device sconosciuto su VLAN di management (anti-guest).
        const mgmtStr = r.onMgmt
            ? `<span class="drift-why"><span class="drift-why-tag drift-mgmt" title="${esc(t('drift.onMgmtVlanTip'))}"><i class="fas fa-shield-halved"></i> ${esc(t('drift.onMgmtVlan'))}</span></span>`
            : '';
        main = `<span class="drift-row-main">${esc(r.mac)}</span><span class="drift-row-sub">${esc(r.label)}${vlanStr}</span>${whyStr}${mgmtStr}`;
        const addBtn = `<button class="drift-act add" data-act="adopt-open" data-key="${esc(r.key)}" data-tip="${t('drift.tipAddMap')}"><i class="fas fa-plus"></i></button>`;
        actions = `${addBtn}${ignBtn}${invBtn}`;
    } else if(cat === 'ghostCable'){
        main = `<span class="drift-row-main">${esc(r.label)}</span><span class="drift-row-sub">${t('drift.portDown',{n:esc(r.downStreak)})}</span>`;
        actions = `${ignBtn}${invBtn}`;
    } else if(cat === 'shutCable'){
        main = `<span class="drift-row-main">${esc(r.label)}</span><span class="drift-row-sub">${t('drift.portShut')}</span>`;
        actions = `${ignBtn}${invBtn}`;
    } else if(cat === 'ipChanged'){
        // G3: segnala se l'IP era fissato a mano → applicarlo sblocca il pin.
        const manualTag = r.manual ? `<span class="drift-why"><span class="drift-why-tag" title="${t('drift.ipManualTip')}">${t('drift.ipManualBadge')}</span></span>` : '';
        main = `<span class="drift-row-main">${esc(r.label || r.mac)}</span><span class="drift-row-sub">${esc(r.mac)} · <s>${esc(r.oldIp)}</s> → <b>${esc(r.newIp)}</b></span>${manualTag}`;
        const upBtn = `<button class="drift-act apply" data-act="drift-apply-ip" data-key="${esc(r.key)}" data-tip="${t('drift.tipUpdateIp')}"><i class="fas fa-arrows-rotate"></i></button>`;
        actions = `${upBtn}${ignBtn}${invBtn}`;
    } else if(cat === 'outletMoved' && r.kind === 'chain'){
        const sub = t({ drawn:'drift.chainSub', unknown:'drift.chainUnknownSub', ambiguous:'drift.chainAmbiguousSub' }[r.reason] || 'drift.chainSub', { said: `<b>${esc(r.said)}</b>`, drawn: `<b>${esc(r.drawn)}</b>` });
        main = `<span class="drift-row-main">${esc(r.label)}</span><span class="drift-row-sub">${sub}</span>`;
        actions = `${ignBtn}${invBtn}`;
    } else if(cat === 'outletMoved' && r.kind === 'taken'){
        const sub = t(r.hand ? 'drift.outletTakenHandSub' : 'drift.outletTakenSub', { outlet: `<b>${esc(r.toName)}</b>`, sw: esc(r.swName), other: `<b>${esc(r.occupantName)}</b>` });
        main = `<span class="drift-row-main">${esc(r.label)}</span><span class="drift-row-sub">${esc(r.nodeMac)} · ${sub}</span>`;
        actions = `${ignBtn}${invBtn}`;
    } else if(cat === 'outletMoved'){
        const who = `<span class="drift-row-main">${esc(r.label)}</span><span class="drift-row-sub">${esc(r.nodeMac)} · `;
        if(r.kind === 'conflict') main = `${who}${t(r.fed ? 'drift.outletFedSub' : 'drift.outletConflictSub', { sw: esc(r.swName), described: `<b>${esc(r.describedName)}</b>`, drawn: `<b>${esc(r.drawnName)}</b>` })}</span>`;
        else if(r.toPid) main = `${who}${t('drift.outletMovedSub', { to: `<b>${esc(r.toName)}</b>`, sw: esc(r.swName), from: `<b>${esc(r.fromName)}</b>` })}</span>`;
        else main = `${who}${t('drift.outletPortSub', { sw: `<b>${esc(r.swName)}</b>`, from: `<b>${esc(r.fromName)}</b>` })}</span>`;
        const moveBtn = r.kind === 'moved'
            ? `<button class="drift-act apply" data-act="drift-apply-outlet" data-key="${esc(r.key)}" data-tip="${t('drift.tipApplyOutlet')}"><i class="fas fa-arrows-rotate"></i></button>`
            : '';
        actions = `${moveBtn}${ignBtn}${invBtn}`;
    } else if(cat === 'unverified'){
        const ipStr = r.ip ? ` · ${esc(r.ip)}` : '';
        // Sfumatura debole (opt-in): lease rilasciato → sotto-testo "probabilmente scollegato".
        const subTxt = r.reason === 'leaseReleased' ? t('drift.unverifiedReleased') : t('drift.unverifiedSub');
        main = `<span class="drift-row-main">${esc(r.label || r.mac)}</span><span class="drift-row-sub">${esc(r.mac)}${ipStr} — ${subTxt}</span>`;
        actions = `${ignBtn}${invBtn}`;
    } else if(cat === 'portUnverified'){
        main = `<span class="drift-row-main">${esc(r.label)}</span><span class="drift-row-sub">${esc(t('drift.portUnverifiedSub'))}</span>`;
    } else if(cat === 'ifHealth'){
        // Contatori saliti fra le due ultime letture: «+3 errori in · +12 scarti in». Il segno dice COME si sa: sono
        // dedotti da due misure (non un tasso, non una soglia); il suggerimento porta OID e istante della lettura.
        const what = (r.grew || []).map(k => `+${Number((r.deltas && r.deltas[k]) || 0).toLocaleString()} ${t('ifh.short.' + k)}`).join(' · ');
        const oids = Object.keys(r.oids || {}).map(k => r.oids[k]).join(', ');
        const tip = t('ifh.drift.tip', { oids, when: r.at ? new Date(r.at).toLocaleString() : '?' });
        main = `<span class="drift-row-main">${esc(r.label)} · ${esc(r.ifName)}</span><span class="drift-row-sub">${esc(what)}</span><span class="drift-why"><span class="drift-why-tag" title="${esc(tip)}"><span class="cty-mark cty-derived"></span> ${esc(t('ifh.drift.tag'))}</span></span>`;
        actions = `${ignBtn}${invBtn}`;
    } else if(cat === 'neighborLost'){
        // «Il vicino X sulla porta Y non e' riferito da N letture»: la riga dice cosa SA (quando l'ha sentito l'ultima volta, da quale
        // protocollo, con quale OID) e NON dice cosa e' successo al cavo. L'apparato muto e' UN fatto, non una riga per vicino.
        const when = r.lastAt ? new Date(r.lastAt).toLocaleString() : '?';
        const sub = r.kind === 'device'
            ? `${t('nb.drift.device', { n: Number(r.silentCount || 0).toLocaleString() })} — ${t('nb.lastHeard', { when, n: '≥' })}`
            : `${r.localIf} ← ${r.remoteName || r.remoteId}${r.ports && r.ports.length ? ' (' + r.ports.join(', ') + ')' : ''} — ${t('nb.lastHeard', { when, n: Number(r.misses || 0).toLocaleString() })}`;
        const tip = t('nb.drift.tip', { proto: r.source || 'LLDP/CDP', oid: r.oid || '?', when, n: Number(r.misses || 0).toLocaleString(), port: r.portState === 'up' ? t('nb.port.up') : t('nb.port.unknown') });
        main = `<span class="drift-row-main">${esc(r.label)}</span><span class="drift-row-sub">${esc(sub)}</span><span class="drift-why"><span class="drift-why-tag" title="${esc(tip)}"><span class="cty-mark cty-derived"></span> ${esc(t('nb.drift.tag'))}</span></span>`;
        actions = `${ignBtn}${invBtn}`;
    } else if(cat === 'sensorHealth' || cat === 'sensorWarn'){
        // Il valore, la gravita' E DA CHI VIENE (apparato o soglia dell'utente), e da quale OID: «dedotto» non c'entra, e' una misura.
        const val = r.value === null ? t('ifh.sen.nd') : `${Number(r.value).toLocaleString()}${r.unit ? ' ' + r.unit : ''}`;
        const why = r.why === 'state' && r.state && r.state !== 'warning' && r.state !== 'critical' ? ` · ${t('ifh.sen.state.' + r.state)}` : '';
        const sub = `${val} — ${t('ifh.sen.sev.' + r.severity)} (${t('ifh.sen.src.' + r.severitySource)})${why}`;
        const tip = t('ifh.sen.drift.tip', { mib: r.mib || '?', oid: r.oid || '?', when: r.at ? new Date(r.at).toLocaleString() : '?', src: t('ifh.sen.src.' + r.severitySource) });
        main = `<span class="drift-row-main">${esc(r.label)} · ${esc(r.sensor)}</span><span class="drift-row-sub">${esc(sub)}</span><span class="drift-why"><span class="drift-why-tag" title="${esc(tip)}"><span class="cty-mark cty-measured"></span> ${esc(t('cty.measured'))}</span></span>`;
        actions = `${ignBtn}${invBtn}`;
    } else { // consistent
        main = `<span class="drift-row-main">${esc(r.label)}</span>`;
    }
    // «Spiega» su tutte le righe azionabili (non sulle consistenti né sulle non verificate = nessuna azione).
    const acts = (cat === 'consistent' || cat === 'portUnverified' || cat === 'ifHealth' || cat === 'sensorHealth' || cat === 'sensorWarn' || cat === 'neighborLost') ? actions : actions + explBtn;
    return `<div class="drift-row">${main}<span class="drift-row-acts">${acts}</span></div>`;
}

// ── Sezione "Reti del progetto" (estratte da device + lease DHCP) ────────────
// Risponde al workflow multi-subnet: "se ci sono device di subnet diverse, estrai
// le network dai device presenti e dì cosa fare". Puramente INFORMATIVA + un'azione
// esplicita per rete ("Scopri rete", che apre il modale Scopri pre-compilato con la
// cadenza anti-IDS): manual-first, nessuno scan automatico. La classificazione
// (covered/blocked/open) vive nella lib pura lib/project-networks.js.
// Esportata (B4/B5): la Panoramica «Vero» riusa QUESTA sezione «Reti del progetto»
// nel suo drill-down, così il workflow multi-subnet (copertura + «Scopri rete») non
// si perde col ritiro dell'overlay.
export function _driftNetworksSection(rep){
    // deriveProjectNetworks + annotateNetworksVerification: lib UMD-lite
    // (lib/project-networks.js), lette come bare-global (esposte su window dallo
    // <script>), come gli altri motori puri — NON via win.* (cricchetto fermo).
    if(typeof deriveProjectNetworks !== 'function') return '';
    const esc = s => escapeHTML(String(s == null ? '' : s));
    const leases = Array.isArray(store._dhcpLeases) ? store._dhcpLeases : [];
    const { networks } = deriveProjectNetworks({ nodes: store.state.nodes, leases, prefixes: prefixesOf(store.state) });
    if(!networks.length) return '';
    // Accorpamento: il join annota ogni /24 con la PRESENZA (la sweep ha osservato la
    // subnet?) e vi ANNIDA i device "non verificabili" → la sezione "Reti del progetto"
    // assorbe il vecchio bucket "Non verificabili" (stesso fatto, una sola vista).
    const joined = (rep && typeof annotateNetworksVerification === 'function')
        ? annotateNetworksVerification(networks, { sweepRan: rep.sweepRan, observedSubnets: rep.observedSubnets, unverified: rep.unverified, prefixes: prefixesOf(store.state) })
        : { networks: networks.map(n => Object.assign({}, n, { observed:null, unverifiedDevices:[], unverifiedCount:0 })), orphanUnverified: [] };
    const nets = joined.networks;
    // ① "sempre sul dichiarato": marca ogni rete come DENTRO una subnet IPAM
    // DICHIARATA (badge "dichiarata /N", messe PRIMA) oppure assunta di DEFAULT
    // (badge "default /24"). Qui solo etichetta + ordine.
    //
    // L'aritmetica CIDR la fa `lib/cidr.js`, letto come GLOBALE BARE (lo <script>
    // è caricato prima del bundle) con la guardia typeof — stesso idioma degli
    // altri motori puri, e nessun `win.*` nuovo. Qui vivevano DUE copie a mano
    // (`_ipInt` e un regex CIDR completo), entrambe IPv4-only mentre il modello è
    // dual-stack: la stessa divergenza che aveva già prodotto un bug (audit D1).
    const _cidrParse = (c) => (typeof _parseCidrInfo === 'function' ? _parseCidrInfo(c) : null);
    const _cidrHas = (ip, info) => (typeof _ipInCidr === 'function' ? _ipInCidr(ip, info) : false);
    // Reti dichiarate: `prefixes[]` è l'autorità — include quelle SENZA VLAN e il
    // secondo prefisso di una dual-stack, che la vista per-VLAN non nominava.
    const _declSubs = []; const _seenSub = new Set();
    for (const p of prefixesOf(store.state)) {
        const info = _cidrParse(p && p.cidr);
        if (!info) continue;
        const key = String(p.cidr).trim().toLowerCase();
        if (_seenSub.has(key)) continue;
        _seenSub.add(key); _declSubs.push(info);
    }
    _declSubs.sort((a, b) => b.prefix - a.prefix);   // più specifica prima
    // Una rete è "dichiarata" se il suo indirizzo cade in una subnet dichiarata che
    // la CONTIENE per intero (prefisso non più stretto del suo). La vecchia soglia
    // fissa `<= 24` valeva solo finché ogni riga era una /24: ora una riga può
    // essere essa stessa il prefisso dichiarato (es. /22 o /25) e va confrontata
    // col proprio prefisso, non con 24.
    // ⚠️ L'indirizzo si legge da `n.cidr`, che la riga porta SEMPRE completo:
    // ricomporlo da `n.net + '.0'` funzionava solo finché la chiave era «a.b.c».
    const _declOf = n => {
        const row = _cidrParse(n && n.cidr);
        if (!row) return null;
        const base = String(n.cidr).split('/')[0];
        for (const d of _declSubs) if (d.prefix <= row.prefix && d.family === row.family && _cidrHas(base, d)) return d;
        return null;
    };
    // dichiarate PRIMA, poi default; dentro ciascun gruppo si conserva l'ordine esistente (stabile).
    const _rowInfo = nets.map((n, i) => ({ n, decl: _declOf(n), i }));
    _rowInfo.sort((a, b) => ((b.decl ? 1 : 0) - (a.decl ? 1 : 0)) || (a.i - b.i));
    const META = {
        covered: { c:'#3fb950', i:'fa-circle-check',       hint:()=>t('net.hintCovered') },
        // "blocked" copre DUE realtà: switch vivo ma SNMP non autenticato vs switch
        // proprio non raggiunto. `snmpReachable` è lo stato dell'ULTIMO Sync (stantio):
        // affermare "raggiungibile" è onesto solo se la sweep ha osservato la subnet
        // (n.observed === true); altrimenti la copy dice che non è stato raggiunto.
        blocked: { c:'#d29922', i:'fa-triangle-exclamation', hint:(n)=>{ const sw=n.snmpSources.find(s=>s.type==='switch'&&!s.reachable); const ip = sw?sw.ip:'?'; return n.observed === true ? t('net.hintBlocked',{ip}) : t('net.hintBlockedUnreached',{ip}); } },
        open:    { c:'#6e7681', i:'fa-circle-question',     hint:()=>t('net.hintOpen') },
    };
    // Badge PRESENZA: solo dopo una sweep (observed !== null). Verde = subnet osservata;
    // grigio = non raggiunta (i suoi device stanno nel drill-down qui sotto).
    const presenceHtml = n =>
        n.observed === true  ? `<span class="drift-net-presence ok"><i class="fas fa-circle-check"></i> ${t('net.presenceOk')}</span>` :
        n.observed === false ? `<span class="drift-net-presence blind"><i class="fas fa-plug-circle-xmark"></i> ${t('net.presenceBlind')}</span>` : '';
    // Drill-down: i device non verificabili RIUSANO la riga drift (azioni ignora/
    // investiga/spiega intatte), ora sotto la loro rete invece che in una sezione a sé.
    // «N non verificati» sta NELLA riga della rete (un tasto accanto a «N device»); l'elenco si apre sotto, nascosto finche' non si clicca.
    const unverHtml = n => n.unverifiedCount > 0
        ? `<div class="drift-net-unver-body" hidden>${n.unverifiedDevices.map(r => _driftRowHtml('unverified', r)).join('')}</div>`
        : '';
    const rowsHtml = _rowInfo.map(({ n, decl }) => {
        const m = META[n.status] || META.open;
        const meta = t('net.devices',{n:n.deviceCount}) + (n.leaseCount ? ' · ' + t('net.leases',{n:n.leaseCount}) : '');
        const scanBtn = `<button class="toolbar-btn drift-net-scan" data-act="drift-scan-net" data-cidr="${esc(n.cidr)}" data-tip="${t('net.scanTip')}"><i class="fas fa-satellite-dish"></i> ${t('net.scan')}</button>`;
        // Badge provenienza subnet: dichiarata (col prefisso reale) o /24 di default.
        const tag = decl
            ? `<span class="drift-net-tag is-decl" data-tip="${esc(t('net.tagDeclaredTip',{p:decl.prefix}))}">${esc(t('net.tagDeclared',{p:decl.prefix}))}</span>`
            : `<span class="drift-net-tag is-default" data-tip="${esc(t('net.tagDefaultTip'))}">${esc(t('net.tagDefault'))}</span>`;
        return `<div class="drift-net-item"><div class="drift-net-row">
            <span class="drift-net-cidr"><i class="fas ${m.i}" style="color:${m.c}"></i> ${esc(n.cidr)}</span>
            ${tag}
            <span class="drift-net-meta">${esc(meta)}</span>
            ${n.unverifiedCount > 0 ? `<button type="button" class="drift-net-unver-head" data-act="drift-net-unver" aria-expanded="false"><i class="fas fa-plug-circle-xmark"></i> ${t('net.unverifiedGroup',{n:n.unverifiedCount})}</button>` : '<span class="drift-net-unver-slot"></span>'}
            <span class="drift-net-hint">${esc(m.hint(n))}</span>
            ${presenceHtml(n)}
            ${scanBtn}
        </div>${unverHtml(n)}</div>`;
    }).join('');
    // Coda anti-perdita: eventuali non-verificabili su /24 senza riga rete (raro).
    const orphan = joined.orphanUnverified || [];
    const orphanHtml = orphan.length
        ? `<div class="drift-net-orphan"><div class="drift-net-orphan-head"><i class="fas fa-plug-circle-xmark"></i> ${t('drift.catUnverified')}</div>${orphan.map(r => _driftRowHtml('unverified', r)).join('')}</div>`
        : '';
    // Aperta di default se c'è una rete che richiede azione (blocked/open o non verificati).
    const needsAction = nets.some(n => n.status !== 'covered' || n.unverifiedCount > 0) || orphan.length > 0;
    return `<details class="props-collapsible drift-sec"${needsAction ? ' open' : ''}>
        <summary class="props-collapsible-head"><span><i class="fas fa-sitemap"></i> ${t('net.sectionTitle')}</span><span class="drift-count">${nets.length}</span></summary>
        <div class="props-collapsible-body drift-sec-body">${rowsHtml}${orphanHtml}</div></details>`;
}

// Apre "Scopri" pre-compilato con la subnet scelta (chiude prima il report Verifica).
// _closeDriftReport è locale a questo modulo; openDiscovery è bare-global (esposta
// da src/app-discovery.js) — nessuna lettura via win.* (cricchetto invariato).
function _driftScanNetwork(cidr){
    _closeDriftReport();
    if(typeof openDiscovery === 'function') openDiscovery(cidr);
}

export function _renderDriftReport(){
    const rep = store._driftReport;
    const ov = _driftEnsureOverlay();
    // B4 — overlay RITIRATO: non si apre più da solo. Il risultato della Verifica (e le
    // sue azioni 1-clic) vivono nella Panoramica «Vero»; l'overlay resta come corpo
    // dormiente per compatibilità dei flussi legacy che lo avessero già aperto.
    const _wasOpen = ov.style.display && ov.style.display !== 'none';
    if(_wasOpen) ov.style.display = 'flex';
    const body = document.getElementById('drift-body');
    if(!rep){ body.innerHTML = `<div class="drift-empty">${t('common.noData')}</div>`; _driftMirrorOverview(); return; }
    // Header overlay reattivo al cambio lingua (l'overlay è creato una volta).
    const _ttl = document.getElementById('drift-title'); if(_ttl) _ttl.textContent = t('report.drift');
    // Non sono lavoro da fare: coerenti (a posto), non verificabili e porte non lette (copertura).
    const _noLavoro = c => c.k === 'consistent' || c.k === 'unverified' || c.k === 'portUnverified' || c.k === 'ifHealth' || c.k === 'sensorWarn' || c.k === 'neighborLost';
    // `|| 0`: un report costruito prima di una categoria (o persistito da una versione precedente) non ne ha la chiave, e
    // `undefined` sommato dava NaN («NaN discrepanze da verificare»): una categoria che non c'e' non pesa, non rompe il totale.
    const total = _DRIFT_CATS.reduce((a, c) => a + (_noLavoro(c) ? 0 : (rep.counts[c.k] || 0)), 0);
    // Banner a 3 vie: anomalie · "cieca" (niente verificato) · allineata. Niente
    // falso "tutto a posto" quando in realtà non si è potuto verificare nulla.
    const kind = (typeof driftBannerKind === 'function') ? driftBannerKind(rep.counts, rep) : (total > 0 ? 'discrepancies' : 'aligned');
    const unver = rep.counts.unverified || 0;
    let header;
    if(kind === 'discrepancies'){
        header = `<div class="drift-summary">${t('drift.toVerify',{n:total})}</div>`;
    } else if(kind === 'blind'){
        // Caso (b) — audit cieco/mai girato: i device documentati non finiscono in
        // unverified (blocco presenza saltato), quindi `unver` sarebbe 0; il numero
        // onesto e' quanti NON si sono potuti valutare (docCount).
        const blindN = unver || rep.docCount || 0;
        header = `<div class="drift-blind"><i class="fas fa-plug-circle-xmark"></i> ${t('drift.allUnverified',{n:blindN})}</div>`;
    } else {
        // Copertura detta, non nascosta: «allineata» riguarda cio' che e' stato guardato.
        const portUn = rep.counts.portUnverified || 0;
        const note = (unver > 0 ? ` <span class="drift-allok-note">${t('drift.someUnverified',{n:unver})}</span>` : '')
            + (portUn > 0 ? ` <span class="drift-allok-note">${t('drift.somePortsUnverified',{n:Number(portUn)})}</span>` : '');
        header = `<div class="drift-allok"><i class="fas fa-circle-check"></i> ${t('drift.allOk')}${note}</div>`;
    }
    // "unverified" NON è più una sezione a sé: è accorpato in "Reti del progetto"
    // (annidato sotto la /24 non raggiunta). Il conteggio resta nel banner in alto.
    const sections = _DRIFT_CATS.filter(c => c.k !== 'unverified').map(c => {
        const allRows = rep[c.k] || [];
        const n = rep.counts[c.k] || 0;   // `|| 0`: un report persistito prima di portUnverified non ha la chiave
        let rows = allRows, extra = '', topBar = '', openWhen = (!_noLavoro(c) && n > 0);
        if(c.k === 'undocumented'){
            // I candidati infrastruttura in chiaro; il rumore endpoint/guest
            // (telefoni/BYOD su VLAN guest, dietro uplink affollati, MAC random)
            // collassato in un gruppo grigio espandibile — a meno che l'utente
            // non scelga di mostrarli in chiaro (toggle driftShowEndpoints).
            const epRows = allRows.filter(r => r.cls === 'endpoint');
            const epN = epRows.length;
            const showEp = !!(store.state && store.state.driftShowEndpoints);
            if(showEp){
                rows = allRows;   // tutto in chiaro (ogni endpoint mostra comunque il "perché")
            } else {
                rows = allRows.filter(r => r.cls !== 'endpoint');
                if(epN){
                    const epBody = epRows.map(r => _driftRowHtml('undocumentedEndpoint', r)).join('');
                    extra = `<details class="drift-endpoint-group">
                        <summary class="drift-endpoint-head"><i class="fas fa-user-group"></i> ${t('drift.hiddenUsers',{n:epN})}<span class="drift-endpoint-hint"></span></summary>
                        <div class="drift-endpoint-body">${epBody}</div></details>`;
                }
            }
            openWhen = (rows.length + (showEp ? 0 : epN)) > 0;   // apri anche se ci sono solo endpoint
            if(allRows.length){
                // Toggle trasparenza (mostra utente/BYOD in chiaro) + scorciatoia
                // "Chiudi il cerchio": dal gap all'azione (schermata Adotta).
                const epToggle = epN
                    ? `<label class="drift-ep-toggle" data-tip="${t('drift.showEndpointsTip')}"><input type="checkbox" data-change="drift-show-endpoints"${showEp ? ' checked' : ''}> ${t('drift.showEndpoints')}</label>`
                    : '';
                topBar = `<div class="drift-adopt-bar">${epToggle}<button class="toolbar-btn" data-act="adopt-open" data-tip="${t('drift.addMapTip')}"><i class="fas fa-plus-circle"></i> ${t('drift.addMap')}</button></div>`;
            }
        }
        if(c.k === 'identityDrift'){
            // Righe azionabili (serial/model = apparato sostituito) in chiaro; le
            // solo-firmware (informative) collassate in un sotto-gruppo, come gli
            // endpoint. Il badge mostra counts.identityDrift (le sole azionabili).
            const idRows = allRows.filter(r => r.identity);
            const foRows = allRows.filter(r => !r.identity && r.failover);     // un altro membro dello stesso cluster risponde
            const fwRows = allRows.filter(r => !r.identity && !r.failover);
            rows = idRows;
            if(foRows.length){
                const foBody = foRows.map(r => _driftRowHtml('identityDrift', r)).join('');
                extra += `<details class="drift-endpoint-group">
                    <summary class="drift-endpoint-head"><i class="fas fa-right-left"></i> ${t('drift.clusterFailover',{n:foRows.length})}</summary>
                    <div class="drift-endpoint-body">${foBody}</div></details>`;
            }
            if(fwRows.length){
                const fwBody = fwRows.map(r => _driftRowHtml('identityDrift', r)).join('');
                extra += `<details class="drift-endpoint-group">
                    <summary class="drift-endpoint-head"><i class="fas fa-microchip"></i> ${t('drift.firmwareChanged',{n:fwRows.length})}</summary>
                    <div class="drift-endpoint-body">${fwBody}</div></details>`;
            }
            openWhen = (idRows.length + foRows.length + fwRows.length) > 0;
        }
        if(c.k === 'ifHealth' || c.k === 'sensorWarn' || c.k === 'neighborLost') openWhen = n > 0;   // informativa, ma se c'e' qualcosa e' proprio quello da vedere
        const open = openWhen ? ' open' : '';
        const rowsHtml = rows.length ? rows.map(r => _driftRowHtml(c.k, r)).join('') : '';
        const secBody = (rowsHtml || extra) ? (topBar + rowsHtml + extra) : '<div class="drift-empty">—</div>';
        return `<details class="props-collapsible drift-sec"${open}>
            <summary class="props-collapsible-head"><span><i class="fas ${c.i}" style="color:${c.c}"></i> ${t(c.tk)}</span><span class="drift-count" style="background:${c.c}22;color:${c.c}">${n}</span></summary>
            <div class="props-collapsible-body drift-sec-body">${secBody}</div></details>`;
    }).join('');
    body.innerHTML = header + _driftNetworksSection(rep) + sections;
    _driftMirrorOverview();
}

// B3 — rispecchia il risultato del Drift nella Panoramica «Vero» se è la vista
// attiva (renderOverview esce subito altrimenti: costo nullo fuori dalla vista).
// Così le righe-categoria e il loro drill-down inline restano allineati dopo ogni
// azione 1-clic. Bare-global con typeof-guard (come app-render-core), niente win.*.
function _driftMirrorOverview(){
    if(typeof renderOverview === 'function') renderOverview();
}

// Superficie pubblica:
//   • ASSE B: le 7 azioni 1-click del pannello Drift (close/investigate/ignore/
//     apply-doc/apply-ip/scan-net/show-endpoints) sono DELEGATE (data-act/data-change,
//     vedi registerClick/ChangeActions sopra) → non più su window. runDriftCheck
//     resta esposta (bottone Verifica statico);
//   • lette da src/app-drift-adopt.js via win.*: _driftBuildDocSnapshot,
//     _driftBuildSnmpSnapshot, _renderDriftReport, DRIFT_DOWN_STREAK_N;
//   • esercitate dall'E2E (copertura spostata dallo smoke).
// Lo stato `_driftReport` NON è qui: vive direttamente su window (store._driftReport).
expose({
    runDriftCheck,
    setAutoIpRenew, _driftAutoRenewIps,
    _renderDriftReport,
    _driftBuildDocSnapshot, _driftBuildSnmpSnapshot, _driftComputeFromDoc,
    DRIFT_DOWN_STREAK_N,
});

// ASSE B — superficie DINAMICA del pannello Drift (righe/bottoni resi da
// _renderDriftReport a runtime). onclick/onchange inline -> data-act/data-change:
// le 7 fn locali escono da expose(); gli argomenti (chiave riga, CIDR) viaggiano in
// data-key/data-cidr. Le fn cross-module sono delegate coi loro cluster ma
// registrate nel modulo che le POSSIEDE: aiExplainDrift → data-act="drift-explain"
// (registrata qui, import da app-ai); openAdoptModal → data-act="adopt-open"
// (registrata in app-drift-adopt.js, che gia' possiede il modale Adotta).
registerClickActions({
    // Coda ASSE B (netmapper.html static): bottone header «Verifica».
    'run-drift-check':   () => runDriftCheck(),
    // Popover Automazioni: intervallo del monitoraggio (adattivo alla profondità) + scelta profondità.
    'automonitor-interval': (el) => setAutoMonitor(null, +el.dataset.interval, null),
    'automonitor-depth':    (el) => setAutoMonitor(null, null, el.dataset.depth),
    'drift-close':       () => _closeDriftReport(),
    'drift-investigate': (el) => driftInvestigate(el.dataset.key),
    'drift-ignore':      (el) => driftIgnore(el.dataset.key),
    'drift-apply-doc':   (el) => driftApplyDoc(el.dataset.key),
    'drift-apply-ip':    (el) => driftApplyIpChange(el.dataset.key),
    'drift-apply-outlet': (el) => driftApplyOutlet(el.dataset.key),
    'drift-apply-identity': (el) => driftApplyIdentity(el.dataset.key),
    'drift-scan-net':    (el) => _driftScanNetwork(el.dataset.cidr),
    'drift-net-unver':   (el) => { const body = el.closest('.drift-net-item')?.querySelector('.drift-net-unver-body'); if(!body) return; body.hidden = !body.hidden; el.setAttribute('aria-expanded', body.hidden ? 'false' : 'true'); },
    'drift-explain':     (el) => aiExplainDrift(el.dataset.cat, el.dataset.key),   // «Spiega» con l'assistente AI
});
registerChangeActions({
    'drift-show-endpoints': (el) => setDriftShowEndpoints(el.checked),
    // Popover Automazioni: interruttore master del monitoraggio automatico unificato.
    'automonitor-toggle': (el) => setAutoMonitor(el.checked, null, null),
    // Coda ASSE B: toggle «Rinnovo IP» del popover Automazioni (reso da
    // app-vlan-autopoll). setAutoIpRenew e' locale QUI (owner) → registrato qui per
    // evitare che app-vlan-autopoll importi app-drift (sarebbe un ciclo: app-drift
    // gia' importa renderAutomationMenu da app-vlan-autopoll).
    'autopoll-ip-renew': (el) => setAutoIpRenew(el.checked),
    'autopoll-vm-state': (el) => setAutoVmState(el.checked),   // idem per «segui lo stato delle VM»
});

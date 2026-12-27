// ============================================================
// SNMP / INTEGRAZIONE — poll singolo/collettivo + applyPollResult
// ============================================================
// Poll singolo (pollSNMP) e collettivo (pollAllSNMP), mapping campi SNMP->UI e
// applicazione risultati al progetto (applyPollResult). Migrato a modulo ESM
// (src/) — globali legacy via win.*, t (i18n) dal ponte.
// Manual-first: applyPollResult NON tocca mai gli override manuali
// (statusOvr, speedOvr, vlanOvr, hostnameManual, lagGroup manuali).
// ⚠️ `desc` (la Descrizione della porta) fa eccezione CONTROLLATA: il testo che l'apparato
// dice (ifAlias) diventa la descrizione quando questa è VUOTA, o quando è ancora la COPIA di
// ciò che il dispositivo diceva prima — e MAI sopra a un testo che una persona ha scritto o
// cambiato (lib/port-descriptions.js, `adoptedDescription`: è lì che si prova la regola).
// ============================================================
import { win, expose, t } from './_bridge.js';
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { nodeById, getPortNodeId, markDirty, pushHistory, renderCables, _showToast, switchRightTab, logAudit, _propagateStackMasterIntegration } from './app.js';   // ritiro ponte: funzioni del nucleo (ex win.*)
import { showAlert, showOutcome } from './app-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderProps } from './app-properties.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderAll } from './app-render-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { TYPES } from './app-types.js';   // ritiro ponte fase 1: catalogo tipi (ex TYPES)
import { reconcilePortCount } from '../lib/ports-reconcile.js';   // P5: conteggio porte dichiarato vs misura (manual-first, lib pura)
import { persistAuditEntries } from './app-history.js';   // la riga del giro va subito su disco (non aspetta il Salva)
import { describeSnmpSync } from '../lib/snmp-sync-audit.js';   // la riga di Storia dopo un Sync: cosa e' stato LETTO e cosa no (lib pura)
import { markFromRead, fillFromRead, writeFromRead, confirmFromRead, forgetFromRead } from '../lib/field-provenance.js';   // la regola: chi scrive per conto di una lettura ne registra la provenienza
import { macKey } from '../lib/mac-class.js';   // la chiave MAC del progetto: una definizione sola
import { answeredByHaPartner, partnerResidue } from '../lib/ha-failover.js'; // la lettura fatta a un indirizzo di cluster e' di un'ALTRA unita'? Allora il suo nome e il suo IPv6 non sono di questo nodo
import { reconcileInventory, fillIdentityFromRead, noteDeviceMacs } from '../lib/identity-reconcile.js'; // identità hardware misurata: riconferma o «ultimo noto», e la copia nei campi vuoti con la sua provenienza (lib pura)
import { adoptedDescription, copiedDescription } from '../lib/port-descriptions.js';   // l'ifAlias letto diventa la Descrizione della porta (adozione AUTOMATICA, mai sopra a una persona)
import { forgetPortMeasure } from '../lib/port-state.js';   // scadenza delle misure di porta (lib pura): una lettura che questo giro non c'è stata non vale più
import { _driftBuildDocSnapshot, _driftComputeFromDoc } from './app-drift.js';   // presenza→grigio: ricalcolo Drift dopo il Sync
import { _ensureVlanColor, toggleAutomationMenu } from './app-vlan-autopoll.js';   // ritiro ponte: funzioni foglia UI/vlan/popup (ex win.*) + ASSE B: chiude il popover Automazioni dopo il sync
import { _autoLinkDiagText, _isLeafEndpoint } from './app-autolink.js';   // ritiro ponte: funzioni topo/discovery/vlan/snmp (ex win.*)
import { quietEndpointIps } from '../lib/endpoint-attach.js';   // chi aspetta il cavo e va chiamato mentre si legge
import { selectAndFocusNode } from './app-search-zoom-rack.js';   // ritiro ponte: funzioni disc/props/vlan/hv (ex win.*)
import { _refreshTopoBtnState } from './app-topology-discover.js';   // ritiro ponte: coda funzioni A (batch 2/2) (ex win.*)
import { registerClickActions } from './app-delegation.js';   // ASSE B: azione «Sincronizza ora» del popover Automazioni (owner di pollAllSNMP)
import { snmpReadBudgetMs } from '../lib/auto-monitor.js';   // quanto aspettare UNA lettura prima di abbandonarla (lib pura)
import { postJsonWithDeadline } from './app-util.js';   // POST con scadenza lato client (foglia: nessun ciclo)
import { pollHealthForNodes, setHealthRepaint } from './app-health.js';
import { recordNeighbors } from './app-neighbors.js';   // vicini LLDP/CDP: la memoria del giro prima (foglia)   // salute delle interfacce: un passo a parte dopo la lettura principale (foglia)
import { hasSnmpDriver, hasSnmpTarget, snmpTargetHost } from '../lib/snmp-target.js';   // «si interroga con SNMP?» e «a quale indirizzo?»: la definizione sta in un posto solo

// POST di UNA lettura SNMP (`/api/poll`, `/api/poll-power`) con scadenza lato CLIENT.
// Prima `fetch` non aveva né segnale né tetto: una sola risposta che non tornava mai
// teneva `store._snmpSyncing` acceso per sempre — Salva spento, Verifica muta, e ogni
// giro del monitoraggio dopo usciva in silenzio. Il server ha il suo tetto (il driver
// si ferma da solo), ma non è una garanzia che il client possa darsi per scontata: qui
// c'è la cintura, come per `/api/topology`. Alla scadenza la lettura FALLISCE con un
// messaggio leggibile (il nodo diventa «err», il giro prosegue con gli altri).
// `body` è la stringa JSON già pronta: ne ricava il timeout del driver e i passaggi
// (base + stampante + HOST-RESOURCES), come li fa il server. Il meccanismo (segnale,
// timer, corpo letto dentro il tetto) è `postJsonWithDeadline`, condiviso con lo sweep.
export async function postSnmpRead(url, body){
    const ms = snmpReadBudgetMs(JSON.parse(body));
    try{
        return await postJsonWithDeadline(url, body, ms, true);
    }catch(e){
        if(e && e.deadline) throw new Error(t('msg.net.pollDeadline', { s: Math.round(ms / 1000) }), { cause: e });
        if(e && e.server){
            // Non e' l'apparato a non rispondere: e' il nostro server. Chi chiama NON deve scrivere l'esito sull'apparato
            // (collaudo 2.20.0: con il server spento la Verifica cancellava VLAN lette e stato delle porte).
            const err = new Error(t(e.status === 401 ? 'msg.net.sessionGone' : (e.status ? 'msg.net.serverRefused' : 'msg.net.serverGone'), { s: e.status }), { cause: e });
            err.server = true;
            throw err;
        }
        throw e;
    }
}

// La scheda «Salute interfacce» legge il suo file dal server una volta e, arrivato, chiede al pannello di ridisegnarsi.
// La funzione si registra da qui (e non dentro app-health.js) perche' quel modulo e' una foglia: non importa il pannello.
setHealthRepaint(() => { try { renderProps(); } catch(_) { /* pannello non ancora pronto */ } });

// Tipi per cui richiedere HOST-RESOURCES-MIB standard (CPU/RAM/dischi). Oltre agli
// host generici, includiamo gli apparati di rete spesso Linux-based (MikroTik,
// FortiGate, Aruba CX, OPNsense…): chi espone il MIB standard dà CPU/RAM/disco
// gratis, chi no resta semplicemente vuoto (innocuo). CPU-vendor e temperatura
// restano ai MIB del produttore (ENTITY-SENSOR/vendor → backlog).
const _HOST_RES_TYPES = ['server', 'pc', 'nas', 'homelab', 'switch', 'router', 'firewall', 'sdwan'];

export function _hasSnmpIntegration(n){
    return hasSnmpDriver(n);
}

// ---- Freschezza dati SNMP (chip toolbar + hint bottone Topologia) -----------
// Soglie comuni a chip e bottone, cosi' i due indicatori "raccontano" la stessa
// storia. fresh < 15m · aging < 6h · old oltre.
const _SNMP_FRESH_COLOR = { fresh:'#3fb950', aging:'#d29922', old:'#f85149', none:'#8b949e' };
export function _snmpFreshness(ts){
    if(!ts) return { txt:t('snmp.fresh.never'), level:'none', color:_SNMP_FRESH_COLOR.none };
    const ms = Date.now() - ts;
    const m = Math.round(ms/60000);
    const txt = m < 1 ? t('snmp.fresh.now')
        : m < 60  ? t('snmp.fresh.min', {n:m})
        : m < 1440 ? t('snmp.fresh.h', {n:Math.round(m/60)})
        : t('snmp.fresh.d', {n:Math.round(m/1440)});
    const level = ms < 15*60000 ? 'fresh' : ms < 6*3600000 ? 'aging' : 'old';
    return { txt, level, color:_SNMP_FRESH_COLOR[level] };
}
// Una risposta SNMP senza data, o piu' vecchia della soglia, non e' lo stato di
// ADESSO: e' il ricordo di una risposta. `n.snmpStatus` sopravvive al salvataggio,
// quindi senza questo controllo un progetto riaperto dopo mesi mostrava LED verdi
// su apparati magari spenti da settimane. Soglia UNICA con lib/subbar-stats.js
// (`SNMP_STALE_HOURS`, = il livello 'old' di _snmpFreshness qui sopra).
export function _snmpIsStale(lastOkIso){
    const hrs = (typeof SNMP_STALE_HOURS === 'number') ? SNMP_STALE_HOURS : 6;
    const at = Date.parse(String(lastOkIso || ''));
    return !Number.isFinite(at) || (Date.now() - at) > hrs * 3600000;
}

// Timestamp dell'ultimo sync riuscito. Fallback per progetti pre-feature:
// deriva dal neighbors cache (il dato che alimenta la topologia).
export function _lastSnmpSyncTs(){
    if(store.state.lastSnmpSyncAt) return store.state.lastSnmpSyncAt;
    const cache = (typeof store._topoNeighborsCache === 'object' && store._topoNeighborsCache) ? store._topoNeighborsCache : {};
    const tss = Object.values(cache).map(c => c && c.ts).filter(Boolean);
    return tss.length ? Math.max(...tss) : 0;
}
function _hasSnmpTargets(){
    return (store.state.nodes || []).some(n => hasSnmpTarget(n));
}
// FRESCHEZZA dei dati SNMP: l'ETÀ dell'ultima lettura vive nella sotto-barra, accanto al
// conteggio che descrive («4/18 SNMP · 1 min», src/app-subbar.js). Prima era un chip a parte
// nella barra in alto (ritirato: una cosa sola, due posti), e quel posto serve alla toolbar.
// La funzione resta con lo stesso nome perché la chiamano il Sync, l'apertura del progetto e
// la Topologia: ora ridisegna la sotto-barra (stesso schema di `renderSubbar` altrove: niente
// import, il modulo della barra importa questo).
let _syncFlashUntil = 0;   // finestra del risultato fresco sul bottone Verifica (la scrive il Sync più sotto)
export function _renderSyncFreshness(){
    if(typeof renderSubbar === 'function') renderSubbar();
}

// Esito PERSISTITO dell'ultimo auto-link (Sync o import singolo): alimenta la
// riga informativa della subbar (che non evapora come il toast). La diagnostica
// «perché niente link» è testo già reso da _autoLinkDiagText → tooltip.
function _recordAutoLink(ld){
    const protoSet = ld && ld.protocols && ld.protocols.size > 0 ? [...ld.protocols].join('/') : 'auto';
    const dx = (typeof _autoLinkDiagText === 'function') ? _autoLinkDiagText(ld && ld.diag) : '';
    store.state.lastAutoLinkResult = {
        created: (ld && ld.created) || 0,
        updated: (ld && ld.updated) || 0,
        pruned:  (ld && ld.pruned)  || 0,
        protocols: protoSet,
        reasons: dx || null,
        at: Date.now(),
    };
}

// ---- Finder "v3 da configurare" -------------------------------------------
// Stato DERIVATO (niente flag da mantenere): device con driver snmp-v3 e utente
// USM ancora vuoto = rilevato dalla discovery senza credenziali. Si azzera da sé
// appena l'utente compila l'utente nel pannello Integrazione.
export function _v3NeedsCreds(n){
    const intg = n && n.integration;
    return !!intg && intg.driver === 'snmp-v3' && !String(intg.v3user || '').trim();
}
export function _v3PendingNodes(){
    return (store.state.nodes || []).filter(_v3NeedsCreds);
}
// Il contatore «da configurare» (chiave + numero) vive nella SOTTO-BARRA, accanto a «SNMP» (src/app-subbar.js).
// Un tempo era un chip della barra in alto; la funzione resta col suo nome perche' la chiamano i ridisegni.
export function _renderV3PendingChip(){
    if(typeof renderSubbar === 'function') renderSubbar();
}
// Salta al prossimo device da configurare (ciclo relativo alla selezione):
// lo seleziona, lo centra e apre il pannello Proprietà sull'Integrazione.
function _v3JumpNext(){
    const pend = _v3PendingNodes();
    if(!pend.length) return;
    const cur = pend.findIndex(n => n.id === store.selId);
    const next = pend[(cur + 1) % pend.length];
    if(typeof selectAndFocusNode === 'function') selectAndFocusNode(next);
    else { store.selType = 'node'; store.selId = next.id; renderAll(); }
    if(typeof switchRightTab === 'function') switchRightTab('props');
    if(typeof renderProps === 'function') renderProps();
}

function updateIntegration(nid, key, val){
    const n=nodeById(nid); if(!n) return;
    if(!n.integration) n.integration={};
    n.integration[key]=val;
    if(key==='driver'){
        const snmpOn=_hasSnmpIntegration(n);
        if(!snmpOn){
            // Rimuove immediatamente lo stato SNMP visuale quando il driver è disattivato
            delete n.snmpStatus;
            delete n.snmpError;
            delete n.snmpLastOk;
            if(n.integration) delete n.integration.lastPoll;
        }
        renderAll();
        renderProps();
    }
    // Stacking (P7.2): se il nodo e' master di uno stack, propaga
    // l'integrazione SNMP ai membri (UN solo IP/community per stack).
    _propagateStackMasterIntegration(n);
    markDirty();
}

// Esito di UNA lettura UPS/ATS sul nodo, uguale per il bottone del pannello e per il Sync. `unreadable` = l'apparato
// ha risposto ma non a quegli OID: non e' un errore di rete e non e' una lettura, e lo si dice invece di lasciare
// la scheda vuota. Lo stato SNMP resta 'ok': e' la lettura che non lo copre.
function _applyPowerRead(n, data){
    const now=new Date().toISOString();
    if(data.unreadable){
        n.powerLive=null; delete n.powerLiveAt;
        n.powerUnreadable = data.unreadableReason || 'profile';
    } else {
        delete n.powerUnreadable;
        n.powerLive=data.live; n.powerLiveAt=now;
    }
    n.snmpStatus='ok'; n.snmpLastOk=now;
}

// Poll dedicato UPS/ATS: legge i valori live (UPS-MIB / ATS) e li salva in
// n.powerLive (sola lettura, separati dai campi di documentazione manuali).
async function _pollPowerNode(nodeId){
    const n=nodeById(nodeId); if(!n) return;
    const cfg=n.integration||{};
    const host=snmpTargetHost(n);
    if(!host){ showAlert(t('msg.net.needHost')); return; }
    const btn=document.getElementById('snmp-poll-btn');
    if(btn){ btn.disabled=true; btn.className='toolbar-btn'; btn.innerHTML=`<i class="fas fa-spinner fa-spin"></i> ${t('sync.btn.polling')}`; }
    const body=JSON.stringify({
        driver: cfg.driver||'snmp-v2c', host, port: cfg.port||161, timeout: cfg.timeout||3,
        community: cfg.community||'public',
        v3user: cfg.v3user||'', v3authProto: cfg.v3authProto||'SHA', v3authPass: cfg.v3authPass||'',
        v3privProto: cfg.v3privProto||'AES', v3privPass: cfg.v3privPass||'', v3secLevel: cfg.v3secLevel||'authPriv',
        v3context: cfg.v3context||'',
        kind: n.type==='ats'?'ats':'ups'
    });
    const _reset=()=>{ if(btn){ btn.className='toolbar-btn primary'; btn.innerHTML=`<i class="fas fa-network-wired"></i> ${(typeof t==='function'?t('snmp.import'):'Importa SNMP')}`; } };
    try{
        const data=await postSnmpRead('/api/poll-power', body);
        // ATS che non parla il profilo APC PowerNet (Eaton, Vertiv, Socomec…): la
        // sessione SNMP è riuscita, gli OID no. NON è un errore di rete e non è una
        // lettura: prima usciva un pannello di trattini indistinguibile da un
        // apparato che non sa dirti niente. Ora lo si dice — e lo stato SNMP resta
        // 'ok', perché l'apparato ha risposto: è il PROFILO che non lo copre.
        if(data.ok && data.unreadable){
            _applyPowerRead(n, data);
            markDirty(); renderAll(); renderProps();
            showOutcome(t(n.type==='ats' ? 'msg.power.atsProfile' : 'msg.power.upsMib'), 'warn');
            if(btn){ btn.disabled=false; _reset(); }
            return;
        }
        if(data.ok && data.live){
            _applyPowerRead(n, data);
            markDirty(); renderAll(); renderProps();
            if(btn){ btn.disabled=false; btn.className='toolbar-btn poll-btn-ok'; btn.innerHTML=`<i class="fas fa-check"></i> ${(typeof t==='function'?t('snmp.imported'):'Importato')}`; }
            setTimeout(()=>{ if(btn&&!btn.disabled) _reset(); },3000);
        } else {
            n.snmpStatus='err'; markDirty(); renderProps();
            showOutcome(t('msg.net.errSnmp')+(data.error||t('msg.net.errUnknown')), 'err');
            if(btn){ btn.disabled=false; btn.className='toolbar-btn poll-btn-err'; btn.innerHTML=`<i class="fas fa-exclamation-triangle"></i> ${t('sync.btn.err')}`; }
            setTimeout(_reset,3000);
        }
    }catch(e){
        if(e.server){ showOutcome(e.message, 'err'); if(btn){ btn.disabled=false; _reset(); } return; }   // il nostro server: l'apparato resta com'era
        n.snmpStatus='err'; markDirty(); renderProps();
        showOutcome(t('msg.net.errConn')+e.message, 'err');
        if(btn){ btn.disabled=false; _reset(); }
    }
}

async function pollSNMP(nodeId){
    const n=nodeById(nodeId); if(!n) return;
    // UPS/ATS: percorso power dedicato (valori live UPS-MIB / ATS).
    if(n.type==='ups' || n.type==='ats'){ return _pollPowerNode(nodeId); }
    const cfg=n.integration||{};
    const host=snmpTargetHost(n);
    if(!host){ showAlert(t('msg.net.needHost')); return; }
    const btn=document.getElementById('snmp-poll-btn');
    if(btn){ btn.disabled=true; btn.className='toolbar-btn'; btn.innerHTML=`<i class="fas fa-spinner fa-spin"></i> ${t('sync.btn.polling')}`; }
    const body=JSON.stringify({
        driver:   cfg.driver   ||'snmp-v2c',
        host, port: cfg.port||161, timeout: cfg.timeout||3,
        community:  cfg.community ||'public',
        v3user:     cfg.v3user    ||'',
        v3authProto:cfg.v3authProto||'SHA',
        v3authPass: cfg.v3authPass ||'',
        v3privProto:cfg.v3privProto||'AES',
        v3privPass: cfg.v3privPass ||'',
        v3secLevel: cfg.v3secLevel ||'authPriv',
        v3context:  cfg.v3context  ||'',
        // Stampante: il driver legge il Printer-MIB in isolamento (vedi poll()).
        printer:    n.type==='printer',
        // Compute: HOST-RESOURCES (CPU/RAM/dischi) in passaggio supplementare.
        hostResources: _HOST_RES_TYPES.includes(n.type)
    });
    try{
        const data=await postSnmpRead('/api/poll', body);
        applyPollResult(nodeId, data); // aggiorna snmpStatus sempre (ok o err)
        if(data.ok){
            if(btn){ btn.disabled=false; btn.className='toolbar-btn poll-btn-ok';
                     btn.innerHTML=`<i class="fas fa-check"></i> ${(typeof t==='function'?t('snmp.imported'):'Importato')}`; }
            setTimeout(()=>{ if(btn&&!btn.disabled){ btn.className='toolbar-btn primary';
                btn.innerHTML=`<i class="fas fa-network-wired"></i> ${(typeof t==='function'?t('snmp.import'):'Importa SNMP')}`; } },3000);
            // Auto-link discovery dopo import singolo
            const _ld=await win._autoDiscoverLinks([nodeId]);
            _recordAutoLink(_ld);
            if(_ld.created>0 || _ld.updated>0 || _ld.lagGroups>0 || _ld.pruned>0){
                renderAll(); renderCables();
                if(_ld.created>0){
                    const ps=_ld.protocols?.size>0?[..._ld.protocols].join('/'):'auto';
                    const dx = _autoLinkDiagText(_ld.diag);
                    _showToast(t('msg.net.autoLinkCreated',{n:_ld.created,proto:ps})+(dx?' - '+dx:''),'ok');
                } else if(_ld.pruned>0){
                    _showToast(t('msg.net.linkPruned',{n:_ld.pruned}),'ok');
                }
            } else if(Array.isArray(_ld.diag?.reasons) && _ld.diag.reasons.length){
                _showToast(t('msg.net.noAutoLink')+_autoLinkDiagText(_ld.diag),'warn');
            } else {
                const dx = _autoLinkDiagText(_ld.diag);
                if(dx) _showToast(t('msg.net.autoLinkPrefix')+dx,'warn');
            }
        } else {
            showOutcome(t('msg.net.errSnmp')+(data.error||t('msg.net.errUnknown')), 'err');
            if(btn){ btn.disabled=false; btn.className='toolbar-btn poll-btn-err';
                     btn.innerHTML=`<i class="fas fa-exclamation-triangle"></i> ${t('sync.btn.err')}`; }
            setTimeout(()=>{ if(btn){ btn.className='toolbar-btn primary';
                btn.innerHTML=`<i class="fas fa-network-wired"></i> ${(typeof t==='function'?t('snmp.import'):'Importa SNMP')}`; } },3000);
        }
    }catch(e){
        // Il nostro server (spento, sessione scaduta): niente sull'apparato. Altrimenti è l'apparato (scadenza): aggiorna lo stato.
        if(e.server) showOutcome(e.message, 'err');
        else { applyPollResult(nodeId, {ok:false, error:e.message}, {noHistory:true}); showOutcome(t('msg.net.errConn')+e.message, 'err'); }
        if(btn){ btn.disabled=false; btn.className='toolbar-btn primary';
                 btn.innerHTML=`<i class="fas fa-network-wired"></i> ${(typeof t==='function'?t('snmp.import'):'Importa SNMP')}`; }
    }
}

// Mentre si leggono gli apparati, chiama quelli senza cavo (a giro, ogni 2 s) perche' il loro MAC sia nella
// tabella dello switch quando la si legge. Gira DI FIANCO alla lettura e nessuno lo aspetta: la scansione non
// si allunga. Ritorna la funzione che lo ferma; il tetto di 3 minuti vale se nessuno la chiama.
function _wakeQuietEndpoints(){
    // La modalita' FURTIVA scelta in Scopri («discreta», anti-IDS) vale anche qui: questo giro e' una raffica di ping verso ogni endpoint muto,
    // e proprio la firma che quella modalita' evita. Senza sveglia la lettura prosegue come sempre (qualche MAC puo' mancare dalla tabella).
    if(document.getElementById('disc-scan-mode')?.value === 'stealth') return () => {};
    const ips = quietEndpointIps(store.state.nodes, store.state.links, n => _isLeafEndpoint(n.type, n));
    if(!ips.length) return () => {};
    const body = JSON.stringify({ ips }), end = Date.now() + 180000;
    let on = true, timer = null;
    const turn = async () => {
        try{ await postJsonWithDeadline('/api/wake', body, 30000); }catch(_){ /* senza sveglia la lettura prosegue come sempre */ }
        if(on && Date.now() < end) timer = setTimeout(turn, 2000);
    };
    turn();
    return () => { on = false; clearTimeout(timer); };
}

// opts.dataOnly: poll dei SOLI dati SNMP (porte/VLAN/stato/toner/CPU/UPS) SENZA
// auto-link topologia. Lo usa il polling automatico (proprietà floor): refresh
// leggero in background, niente scoperta cavi (quella resta sul bottone Sync /
// Topologia, che fanno l'auto-link "al volo").
async function pollAllSNMP(opts){
    const dataOnly = !!(opts && opts.dataOnly);
    // La Verifica (runDriftCheck) tiene `store._driftRunning` per TUTTO il suo giro — la lettura SNMP e, dopo, lo sweep di
    // raggiungibilita' (10-45 s) — e chiama questa funzione da dentro: lei passa `byVerify`. Chiunque altro (il tasto
    // «Sincronizza ora», il tasto destro su Topologia) durante lo sweep trovava `_snmpSyncing` spento e partiva in
    // PARALLELO: due letture insieme sugli stessi apparati, contro la regola «mai due sweep SNMP insieme» che lo scheduler
    // rispetta con `isBlocked`. Senza `byVerify` un controllo su `_driftRunning` bloccherebbe la Verifica con se' stessa.
    const byVerify = !!(opts && opts.byVerify);
    if(store._snmpSyncing || (store._driftRunning && !byVerify)){
        // «Sincronizza ora» durante un giro in corso tornava muto. Lo scheduler e la
        // Verifica (silent/dataOnly) non passano di qui da occupati: controllano prima.
        if(!(opts && (opts.silent || dataOnly))) _showToast(t(store._autoMonitorRunning ? 'msg.net.busyMonitor' : 'msg.net.busySync'), 'warn');
        return;
    }
    // deferPresence: schedula il ricalcolo presenza differito (grigio device assenti)
    // dopo il Sync standalone. La Verifica (runDriftCheck) lo DISATTIVA perché fa già
    // un compute completo CON sweep subito dopo: senza questa guardia i due compute
    // girano entrambi e _driftUpdateStreaks incrementa downStreak di +2 per Verifica
    // (soglia rosso di fatto dimezzata) — DRIFT-A1, audit 2026-07-21.
    const deferPresence = !(opts && opts.deferPresence === false);
    // Raccoglie SOLO i nodi con driver SNMP (snmp-v1/v2c/v3) e host/IP configurato:
    // niente poll su device senza integrazione SNMP.
    const targets=store.state.nodes.filter(n=>hasSnmpTarget(n));
    if(!targets.length){
        showAlert(t('msg.net.noSnmpDevicesPanel'));
        return;
    }

    store._snmpSyncing=true;
    // "Bottone attività" = Verifica (#btn-drift): il progresso del poll vive lì (il
    // bottone Sync è stato ritirato, Verifica ⊇ Sync). Quando pollAllSNMP gira DENTRO
    // runDriftCheck la Verifica possiede già il bottone (store._driftRunning) e ne
    // ripristinerà l'etichetta a fine controllo: in quel caso qui si scrive SOLO il
    // progresso (più informativo dello spinner nudo), niente flash/restore. Standalone
    // (Automazioni / Topologia force) invece salviamo l'etichetta, mostriamo il flash
    // del risultato e la ripristiniamo dopo 4s.
    // opts.silent: poll di una Verifica PROGRAMMATA — il bottone non si tocca affatto,
    // né progresso né flash. actBtn a null spegne in un colpo solo ogni scrittura qui
    // sotto (sono tutte guardate da `if(actBtn ...)`, incluso setActLbl).
    const actBtn=(opts && opts.silent) ? null : document.getElementById('btn-drift');
    // Possediamo il bottone (salva etichetta → flash → ripristino) a meno che una
    // Verifica VISIBILE non lo possieda già: in quel caso è lei a ripristinarlo.
    // La guardia legge il flag di POSSESSO, non _driftRunning: una Verifica programmata
    // è "running" ma NON possiede il bottone, e confondere i due lasciava lo spinner
    // acceso per sempre (nessuno lo ripristinava).
    const ownsBtn=!store._driftOwnsActivityBtn;
    if(actBtn && ownsBtn && actBtn.dataset._lbl==null) actBtn.dataset._lbl=actBtn.innerHTML;
    const setActLbl=(html)=>{ if(actBtn) actBtn.innerHTML=html; };
    const saveBtn=document.getElementById('btn-save');
    if(saveBtn){ saveBtn.disabled=true; }

    let stopWake = () => {};
    // try/finally: qualunque errore imprevisto nella raccolta o nell'auto-link NON
    // deve lasciare il Sync "appeso". Prima, un throw dopo store._snmpSyncing=true
    // lasciava il flag a true (ogni Sync successivo usciva subito) e il bottone
    // bloccato su "Topology...". Il ripristino stato vive ora nel finally.
    try{
    // Un solo punto di undo per tutto il sync — ma NON per un giro che l'utente non ha chiesto: il monitoraggio
    // automatico (dataOnly, o la Verifica programmata, silent) aggiorna i dati in silenzio. Un punto per ogni giro
    // renderebbe il primo Ctrl+Z un annulla di un aggiornamento invisibile, e un giro dopo un annulla butterebbe il ripeti.
    // (Come applyPollResult piu' sotto: noHistory.)
    if(!(opts && (opts.silent || opts.dataOnly))) pushHistory();
    const _syncStartedAt = Date.now();   // le cache dei vicini riscritte da qui in poi sono di QUESTO giro
    const _cablePairs = () => new Set((store.state.links || []).map(l => [l.src, l.dst].sort().join('|')));
    const _cablesBefore = _cablePairs();

    // Snapshot del DOCUMENTATO prima del poll (i campi base verranno sovrascritti):
    // serve a ricalcolare la PRESENZA dopo il Sync → i device assenti si ingrigiscono
    // (.node-absent) anche dal Sync, non solo da Verifica doc. Solo su Sync pieno.
    const _presenceDoc = !dataOnly ? _driftBuildDocSnapshot() : null;

    let ok=0, err=0;
    const total=targets.length;
    if(!dataOnly) stopWake = _wakeQuietEndpoints();

    let serverDown=null;   // il nostro server non risponde (o sessione scaduta): non e' un apparato muto

    // Helper: interroga un singolo nodo SNMP e applica il risultato
    const _pollOne = async n => {
        const cfg=n.integration||{};
        const host=snmpTargetHost(n);
        const body=JSON.stringify({
            driver:      cfg.driver      ||'snmp-v2c',
            host, port:  cfg.port        ||161,
            timeout:     cfg.timeout     ||3,
            community:   cfg.community   ||'public',
            v3user:      cfg.v3user      ||'',
            v3authProto: cfg.v3authProto ||'SHA',
            v3authPass:  cfg.v3authPass  ||'',
            v3privProto: cfg.v3privProto ||'AES',
            v3privPass:  cfg.v3privPass  ||'',
            v3secLevel:  cfg.v3secLevel  ||'authPriv',
            v3context:   cfg.v3context   ||'',
            printer:     n.type==='printer',
            hostResources: _HOST_RES_TYPES.includes(n.type)
        });
        // UPS/ATS: niente walk interfacce, ma valori live via UPS-MIB / ATS.
        if(n.type==='ups' || n.type==='ats'){
            try{
                const pd=await postSnmpRead('/api/poll-power', JSON.stringify({...JSON.parse(body), kind:n.type==='ats'?'ats':'ups'}));
                if(pd.ok && (pd.live || pd.unreadable)){ _applyPowerRead(n, pd); ok++; }
                else{ err++; n.snmpStatus='err'; console.warn(`[SNMP Sync] ${n.name||n.id}: ${pd.error||'no live'}`); }
            }catch(e){ if(e.server){ serverDown=e; return; } err++; n.snmpStatus='err'; console.warn(`[SNMP Sync] ${n.name||n.id}: ${e.message}`); }
            return;
        }
        try{
            const data=await postSnmpRead('/api/poll', body);
            applyPollResult(n.id, data, {noHistory:true, noRender:true});
            if(data.ok){ ok++; } else{ err++; console.warn(`[SNMP Sync] ${n.name||n.id}: ${data.error}`); }
        }catch(e){
            if(e.server){ serverDown=e; return; }
            err++;
            applyPollResult(n.id, {ok:false, error:e.message}, {noHistory:true, noRender:true});
            console.warn(`[SNMP Sync] ${n.name||n.id}: ${e.message}`);
        }
    };

    // Polling parallelo a blocchi di 5: riduce i tempi da O(n×timeout) a O(ceil(n/5)×timeout)
    const BATCH=5;
    for(let b=0;b<total;b+=BATCH){
        const slice=targets.slice(b, b+BATCH);
        const bEnd=Math.min(b+BATCH, total);
        setActLbl(`<i class="fas fa-spinner fa-spin"></i> ${t('sync.progress.reading',{a:b+1,b:bEnd,n:total})}`);
        await Promise.all(slice.map(_pollOne));
        if(serverDown) break;
    }
    // Il server non risponde (o la sessione e' scaduta): il giro si ferma QUI, senza scrivere altro — ne' topologia, ne' presenza, ne' Storia,
    // ne' l'esito dell'ultimo Sync. Quello che il documento sapeva resta com'era; si dice perche'.
    if(serverDown){
        renderAll(); renderCables(); renderProps();
        if(actBtn && ownsBtn){ actBtn.className='toolbar-btn primary'; if(actBtn.dataset._lbl != null){ actBtn.innerHTML = actBtn.dataset._lbl; delete actBtn.dataset._lbl; } }
        if(!byVerify && !(opts && (opts.silent || dataOnly))) showOutcome(serverDown.message, 'err');
        else console.warn('[SNMP Sync] ' + serverDown.message);
        return { serverDown };
    }

    // Salute delle interfacce (stato, errori, scarti): un passo A PARTE, solo sugli apparati di rete che hanno appena
    // risposto (uno che non ha risposto alla lettura principale non risponderebbe nemmeno qui, e costerebbe una scadenza
    // a vuoto). La lettura va nel sidecar dello storico, mai nel documento. Mai fatale: il Sync prosegue comunque.
    try{
        setActLbl(`<i class="fas fa-spinner fa-spin"></i> ${t('sync.progress.health')}`);
        await pollHealthForNodes(targets.filter(n=>n.snmpStatus==='ok'));
    }catch(e){ console.warn('[SNMP Sync] salute interfacce:', e && e.message); }

    // Render unico al termine del polling
    renderAll(); renderCables(); renderProps();

    // ---- Auto-link discovery: LLDP / CDP / MAC FDB -------------------------
    // Saltato in dataOnly (polling automatico): solo refresh dati, niente topologia.
    if(ok > 0 && !dataOnly){
        setActLbl(`<i class="fas fa-spinner fa-spin"></i> ${t('sync.progress.topology')}`);
        const _ld = await win._autoDiscoverLinks(null, { silent: !!(opts && opts.silent) });
        _recordAutoLink(_ld);
        // I vicini LLDP/CDP appena letti dalla fase topologia → la memoria dei vicini (sidecar). Entrano solo gli apparati riletti in
        // QUESTO giro: una lettura non riuscita non e' un silenzio. Mai fatale.
        try{ await recordNeighbors(_syncStartedAt); }catch(e){ console.warn('[SNMP Sync] vicini:', e && e.message); }
        if(_ld.created>0 || _ld.updated>0 || _ld.lagGroups>0 || _ld.pruned>0){
            renderAll(); renderCables();
            if(_ld.created>0){
                const protoSet=_ld.protocols?.size>0?[..._ld.protocols].join('/'):'auto';
                const dx = _autoLinkDiagText(_ld.diag);
                _showToast(t('msg.net.autoLinkCreated',{n:_ld.created,proto:protoSet})+(dx?' - '+dx:''),'ok');
            } else if(_ld.pruned>0){
                _showToast(t('msg.net.linkPruned',{n:_ld.pruned}),'ok');
            }
        } else if(Array.isArray(_ld.diag?.reasons) && _ld.diag.reasons.length){
            _showToast(t('msg.net.noAutoLink')+_autoLinkDiagText(_ld.diag),'warn');
        } else {
            const dx = _autoLinkDiagText(_ld.diag);
            if(dx) _showToast(t('msg.net.autoLinkPrefix')+dx,'warn');
        }
    }

    // Presenza → grigio: ricalcola il Drift (SENZA sweep di raggiungibilità) coi dati
    // appena raccolti (SNMP risposto + FDB/ARP dall'auto-link). NON apre report né chip:
    // serve solo a far ingrigire i device assenti (.node-absent) anche dopo un Sync.
    // Deferito (off critical-path) + render per applicare il grigio. La guardia
    // observability in buildDriftReport evita falsi "assenti" se manca l'FDB.
    if(_presenceDoc && deferPresence){
        setTimeout(()=>{ try{ _driftComputeFromDoc(_presenceDoc); renderAll(); }catch(_){} }, 0);
    }

    // La riga di Storia dice cosa il Sync ha LETTO (gli apparati con integrazione SNMP) e quanti
    // apparati NON legge: la sua frase di prima, «tutti raggiungibili», parlava del progetto intero.
    // Testo e conteggio sono puri (lib/snmp-sync-audit.js); `computeSubbarStats` e' la definizione
    // di «apparato» che usa tutta l'app (stanze e passivi di cablaggio non contano).
    const _auditStats = (typeof computeSubbarStats === 'function') ? computeSubbarStats(store.state.nodes, TYPES) : null;
    const _cablesAfter = _cablePairs();
    const cablesAdded = [..._cablesAfter].filter(k => !_cablesBefore.has(k)).length;
    const cablesRemoved = [..._cablesBefore].filter(k => !_cablesAfter.has(k)).length;
    const _syncLine = logAudit('snmp-sync', describeSnmpSync({ ok, err, total, cablesAdded, cablesRemoved }, _auditStats, t));
    // Il giro del monitoraggio automatico non lo salva nessuno: la sua riga va sul disco da sola
    // (v. persistAuditEntries), altrimenti la scheda Modifiche si ferma all'ultimo Salva.
    persistAuditEntries([_syncLine]);

    // Esito PERSISTITO dell'ultimo tentativo di Sync (anche 0 ok): alimenta il
    // chip "| ok/tot · età" e la regola snmpDown del «prossimo passo». Nello
    // state → si salva col progetto e resta veritiero alla riapertura.
    store.state.lastSnmpSyncResult = { ok, err, total, at: Date.now() };

    // Flash del risultato SOLO se possediamo il bottone (Sync standalone). Dentro la
    // Verifica il poll è la fase 1: NON lampeggiamo "OK" mentre la Verifica prosegue
    // con la sweep — sarà runDriftCheck a ripristinare l'etichetta a fine controllo.
    if(actBtn && ownsBtn){
        if(err===0){
            actBtn.className='toolbar-btn primary poll-btn-ok';
            setActLbl(`<i class="fas fa-check"></i> ${t('sync.progress.ok',{ok,total})}`);
        } else {
            actBtn.className='toolbar-btn primary poll-btn-err';
            setActLbl(`<i class="fas fa-exclamation-triangle"></i> ${t('sync.progress.partial',{ok,total,err})}`);
        }
        // Finestra flash: finché il risultato è sul bottone, il chip freschezza resta
        // nascosto (il ripristino via _refreshTopoBtnState nel finally non deve
        // rimostrarlo in anticipo). L'etichetta originale ("Verifica") è in dataset._lbl.
        const _flashEnd = _syncFlashUntil = Date.now() + 4000;
        const _lbl = actBtn.dataset._lbl;
        setTimeout(()=>{
            // Un giro successivo ha riarmato il flash (un valore piu' nuovo): questo timer e' di un risultato che non e' piu' sul bottone, e non spegne quello di adesso.
            if(_syncFlashUntil !== _flashEnd) return;
            _syncFlashUntil = 0;
            // Se nel frattempo è partita una Verifica VISIBILE, il bottone è suo: la
            // ripristina lei (il suo salvataggio dataset._lbl è idempotente) — non
            // interferiamo. Una Verifica PROGRAMMATA invece non lo ripristina (non lo
            // possiede): lì il ripristino resta nostro, altrimenti il flash resterebbe
            // congelato sul bottone.
            if(store._driftOwnsActivityBtn) return;
            actBtn.className='toolbar-btn primary';
            if(_lbl != null) actBtn.innerHTML = _lbl;
            delete actBtn.dataset._lbl;
            if(typeof _renderSyncFreshness === 'function') _renderSyncFreshness();
        }, 4000);
    }
    } finally {
        stopWake();
        // Ripristino stato SEMPRE eseguito (successo o errore): sblocca il flag di
        // sync, riabilita il salvataggio e riallinea il bottone Topologia.
        store._snmpSyncing=false;
        if(saveBtn){ saveBtn.disabled=false; }
        // Aggiorna stato pulsante Topologia: la cache neighbors e' ora fresca
        // (se almeno un device ha risposto), quindi il bottone diventa cliccabile.
        if(typeof _refreshTopoBtnState === 'function') _refreshTopoBtnState();
    }
}

// VLAN, auto-poll e link mode estratti in lib/app-vlan-autopoll.js

// Discovery classification (OUI vendor, _disc*, _guessType): lib/app-discovery-classify.js (R2)

// VLAN propagateVlans/_effPortVlan estratti in lib/app-vlan-autopoll.js

function _snmpOperToUiStatus(v, prev){
    const n = Number(v);
    if(n === 1) return 'active';
    // 2 down · 3 testing · 5 dormant: nessuna delle tre passa pacchetti, e il LED non
    // ha una tinta che le distingua senza mentire. `idle` ci provava, e diceva quattro
    // cose diverse a seconda di chi la leggeva — l'etichetta prometteva «su ma senza
    // traffico», la RFC 2863 dice l'opposto (dormant e testing NON sono su), il
    // generatore della demo la usava per «spenta a mano». Peggio: la stessa lettura
    // scriveva `operUp=false`, quindi la porta accumulava `downStreak` e dopo tre
    // Verifiche passava da un'ambra all'altra da sola. Una tinta che dura tre poll e
    // poi cambia non e' uno stato, e' un rumore.
    // La lettura vera non si perde: la PAROLA dell'apparato va in `operWait` qui
    // sotto, che e' una misura e come tale scade.
    if(n === 2 || n === 3 || n === 5) return 'inactive';
    if(n === 6 || n === 7) return 'fault';
    // 4 = unknown. Nella RFC 2863 vuol dire «l'agente non riesce a determinare lo
    // stato»: è un «non risulta», non uno stato. Stava con testing/dormant e usciva
    // AMBRA — una porta su cui il device dichiara di non sapere niente si accendeva
    // come se fosse in test. Cade nel ramo che conserva, come 0 = colonna mai letta
    // (guardia SNMP-M2): quella guardava i buchi, e il 4 le era sfuggito perché è un
    // valore PRESENTE che significa assente.
    return prev ?? 'inactive';
}
// ifOperStatus → p.operWait, la PAROLA dell'agente quando la porta non e' ne' su ne'
// giu'. Sono i due valori che il LED non sa dire (3 testing, 5 dormant) e che pero'
// l'apparato ha DICHIARATO: un dialer Cisco in spoofing, una NIC Linux che aspetta
// l'802.1X. Non si traduce — «dormant» e' la parola della RFC 2863 e della CLI, ed e'
// quella che si cerca su Google (stessa scelta di `port.shut`).
// E' una misura a tutti gli effetti: la scrive solo un poll riuscito e scade con le
// altre tre in forgetPortMeasure(). Assente per 0 (colonna mai letta) e per 4
// (unknown: l'agente dichiara di non sapere), esattamente come `operUp`.
function _snmpOperToWait(v){
    const n = Number(v);
    if(n === 3) return 'testing';
    if(n === 5) return 'dormant';
    return undefined;
}
// ifOperStatus → p.operUp, campo di MISURA gemello di `adminDown`: stessa fonte (solo
// un poll riuscito), stessa scadenza (forgetPortMeasure). Tre valori e non due:
//   true = 1 (up) · false = giù per qualunque motivo (2 down · 3 testing · 5 dormant ·
//   6 notPresent · 7 lowerLayerDown) · assente = NON misurata (0 colonna mancante,
//   4 unknown dichiarato dall'agente).
// Vive accanto a `status` invece che dentro perché `status` non è una misura: lo
// scrivono anche l'utente e l'import DCIM, e su una lettura mancante conserva il
// valore vecchio. Chi conta le prove sul cavo (lib/port-state.js) legge questo.
function _snmpOperToUi(v){
    const n = Number(v);
    if(n === 1) return true;
    if(n === 2 || n === 3 || n === 5 || n === 6 || n === 7) return false;
    return undefined;
}
function _snmpSpeedToUi(v, prev){
    const n = Number(v);
    if(Number.isFinite(n) && n >= 0) return n;
    return prev ?? 0;
}
function _snmpVlanToUi(v, prev){
    const n = Number(v);
    // Manual-first: una lettura SNMP di VLAN 1 (default/native, o VLAN access NON
    // leggibile via SNMP su certe immagini — es. Cisco vIOS senza dot1qPvid ne' vmVlan)
    // NON deve sovrascrivere una VLAN documentata a mano non-default. Una VLAN reale >1
    // letta da SNMP vince invece sempre (aggiorna il documento). Vale su QUALSIASI vendor.
    if(n === 1 && Number.isFinite(prev) && prev > 1) return prev;
    if(Number.isFinite(n) && n > 0) return n;
    // Misura ASSENTE: NON si scrive «VLAN 1» come se fosse stata misurata
    // (② no-invenzioni) — e non si tiene nemmeno la misura di PRIMA. Questa porta
    // la walk l'ha coperta (siamo dentro il ciclo delle interfacce tornate) e il
    // device sulla sua VLAN non ha detto niente: un'affermazione non sopravvive
    // alla prova che la reggeva, come già per adminDown/operUp (forgetPortMeasure).
    // ⚠️ Teneva il precedente, e così l'«1» che il driver INVENTAVA prima della
    // 2.10.1 era immortale: il ri-poll non lo cancellava più e continuava a
    // scavalcare la VLAN dichiarata. Misurato sul banco il 21/08 — le porte del
    // vIOS verso WLC e SRV-LINUX restavano a 1 anche interrogando dal vivo.
    // `p.vlan` È la misura: per fissare un valore che il device non dice esiste
    // `vlanOvr` (manuale), che di qui non passa.
    return undefined;
}
function _snmpNameToUi(v, prev){
    const s = String(v || '').trim();
    return s || prev || '';
}
// ifAlias → p.alias, campo di MISURA (lo scrive l'apparato, project-schema.js).
// Niente ripiego sul valore precedente: con `|| prev` una descrizione cancellata
// sullo switch restava per sempre nel pannello, nel report e nell'incrocio dei
// vicini per alias. Letta vuota e non letta finiscono entrambe in `undefined`
// (= la misura non è riconfermata, la stessa regola di p.vlan), e chi applica cancella.
function _snmpAliasToUi(v){
    const s = String(v ?? '').trim();
    return s || undefined;
}
function _snmpLagToUi(v, prev){
    const n = Number(v);
    if(Number.isFinite(n) && n >= 0) return n;
    return prev ?? 0;
}
function _snmpMacToUi(v, prev){
    const s = String(v || '').trim();
    return s || prev || '';
}
// ifAdminStatus → p.adminDown, campo di MISURA (mai scritto a mano, mai dichiarato).
// Vive accanto a `status` e non dentro, perché è un fatto diverso: `status` dice se
// c'è link, questo dice se qualcuno l'ha spenta apposta. Tre valori e non due:
//   true = 2 (down/`shutdown`) · false = 1|3 (up/testing) · assente = mai letto.
// L'assenza NON diventa false: un agente che non espone la colonna non sta dicendo
// «è accesa», non sta dicendo niente — e va cancellato il valore vecchio, che
// altrimenti sopravviverebbe alla misura che non c'è più.
function _snmpAdminToUi(v){
    const n = Number(v);
    if(n === 2) return true;
    if(n === 1 || n === 3) return false;
    return undefined;
}
function _applySnmpBasePortFields(pid, iface){
    const p = store.state.ports[pid] || (store.state.ports[pid] = {});
    const wasShut = p.adminDown === true;
    const adminDown = _snmpAdminToUi(iface.adminStatus);
    if(adminDown === undefined) delete p.adminDown; else p.adminDown = adminDown;
    // RIAPERTA a mano: le verifiche passate mentre era chiusa non dicevano niente sul
    // cavo (lib/port-state.js, `nextDownStreak`), quindi non possono decidere adesso.
    // Senza questo la porta riaccesa tornava SUBITO grigio scuro «senza link» sulla
    // fede di uno streak maturato mentre era spenta: si riparte da zero e il
    // «no-link» va ri-guadagnato con N verifiche vere.
    if(wasShut && adminDown === false) p.downStreak = 0;
    const operUp = _snmpOperToUi(iface.operStatus);
    if(operUp === undefined) delete p.operUp; else p.operUp = operUp;
    const operWait = _snmpOperToWait(iface.operStatus);
    if(operWait === undefined) delete p.operWait; else p.operWait = operWait;
    // Lo spanning-tree la tiene in blocco: c'e' link, il traffico non passa. NON e' un
    // guasto (e' la ridondanza che lavora) e non e' uno stato dichiarabile: e' una MISURA, con
    // la scadenza di operUp/adminDown (lib/port-state.js `forgetPortMeasure`). Un poll senza una
    // lettura STP valida la CANCELLA: il segno sul LED non sopravvive alla prova che la reggeva.
    // L'ambito (albero predefinito, VLAN 1, istanza 0, le VLAN dove e' bloccata) lo dice il suggerimento: lib/stp-mode.js.
    if(iface.stpState === 'blocking' || iface.stpState === 'broken') p.stpBlocked = iface.stpState; else delete p.stpBlocked;
    // Dove lo spanning-tree e' per VLAN e lo si legge VLAN per VLAN (Aruba CX in RPVST), in QUALI VLAN e' bloccata: viaggia
    // col segno (stessa fonte, stessa scadenza) perche' il suggerimento del LED lo dica.
    if(p.stpBlocked && Array.isArray(iface.stpVlans) && iface.stpVlans.length) p.stpBlockedVlans = iface.stpVlans.slice(); else delete p.stpBlockedVlans;
    p.status = _snmpOperToUiStatus(iface.operStatus, p.status);
    p.vlan   = _snmpVlanToUi(iface.vlan, p.vlan);
    p.speed  = _snmpSpeedToUi(iface.speed, p.speed);
    p.ifName = _snmpNameToUi(iface.name, p.ifName);
    const alias = _snmpAliasToUi(iface.alias);
    const prevAlias = p.alias;   // PRIMA di sovrascriverlo: serve a capire se la descrizione e' una copia di quello che il dispositivo diceva
    if(alias === undefined) delete p.alias; else p.alias = alias;
    // ADOZIONE AUTOMATICA: il testo che l'apparato dice diventa la Descrizione della porta (v. in testa).
    // `ifName` e' gia' aggiornato qui sopra: un alias uguale al NOME dell'interfaccia non e' una descrizione.
    const adopted = adoptedDescription(p, prevAlias, alias);
    if(adopted !== undefined){ p.desc = adopted; markFromRead(p, 'desc'); }   // copia del dispositivo: registra da dove viene
    else confirmFromRead(p, 'desc', alias);   // gia' uguale a quello che dice l'apparato: confermata, quindi misurata
    const copied = copiedDescription(p, prevAlias, alias);   // ricorda il testo copiato: se lo switch lo toglie e poi ne scrive un altro, lo segue
    if(copied) p.descCopied = copied; else delete p.descCopied;
    // Cavo tolto a mano e lo switch non lo nomina piu': la copia che lo descriveva va via (un testo scritto a mano resta).
    if(!alias && p.descDismissed && p.desc === p.descDismissed && p.descCopied === p.desc){
        delete p.desc; delete p.descCopied; forgetFromRead(p, 'desc');
    }
    p.lagId  = _snmpLagToUi(iface.lagId, p.lagId);
    p.lagIfIndex = _snmpLagToUi(iface.lagIfIndex, p.lagIfIndex);
    const mac = _snmpMacToUi(iface.mac, p.mac);
    if(mac) p.mac = mac;
    if(iface.isTrunk !== undefined){
        p.isTrunk = iface.isTrunk;
        writeFromRead(p, 'trunkVlans', iface.trunkVlans || []);   // la lettura riscrive; il segno solo se c'e' qualcosa
    }
    // Due MISURE, ognuna col nome di ciò che misura — e nessuna delle due è la
    // conclusione. `ownsIp`: l'interfaccia possiede un indirizzo IP proprio.
    // `bridges`: l'apparato la dichiara porta del bridge, quindi COMMUTA (veto su
    // «instrada»); assente = l'agente non pubblica la tabella, che è un silenzio e
    // non un «no». A comporre le due c'è `isRoutedPort` in lib/vlan-authority.js,
    // in un posto solo. Come ogni misura, se il poll non la riporta si dimentica.
    if(iface.ownsIp) p.ownsIp = true; else delete p.ownsIp;
    if(iface.bridges === undefined) delete p.bridges; else p.bridges = !!iface.bridges;
    // L'indirizzo che l'interfaccia POSSIEDE (ipAddrTable -> ifIndex, la fonte
    // AUTOREVOLE: chi possiede l'IP lo dichiara l'apparato). Riempie il campo IP
    // della porta SOLO se vuoto — manual-first, come i campi inventory in
    // applyPollResult: non sovrascrive un IP scritto a mano. Un IP misurato che
    // CAMBIA e' un affinamento futuro (shadow, come ip6Real), non questo giro.
    fillFromRead(p, 'ip', iface.ip);   // riempie solo un vuoto e ne registra la provenienza
    confirmFromRead(p, 'ip', iface.ip);   // gia' presente e uguale a quello che dice l'apparato: confermato
}

export function applyPollResult(nodeId, data, opts={}){
    const n=nodeById(nodeId); if(!n) return;
    if(!opts.noHistory) pushHistory();
    // Interfacce «di SERVIZIO»: elencate dall'apparato ma NON numerate come porte (non sono porte del bridge e portano il MAC di una che lo e': la CPU,
    // il bridge, una porta di gestione — da fuori identiche). Si tengono sul nodo come lettura (`serviceInterfaces`) e il pannello le mostra; la
    // persona decide per nome (`ifaceRoles`): 'port' → entra fra le porte, in coda; 'ignore' → resta in elenco, spenta. Senza la chiave (un
    // server piu' vecchio) non si tocca niente.
    // LETTURA INCOMPLETA (`interfacesIncomplete`: il lettore ha trovato TAGLIATA la tabella da cui si decide quali righe sono porte): non e' una
    // prova ne' di «queste sono porte» ne' di «queste non lo sono». Su un apparato che le porte le ha gia', non si aggiunge niente e non si alza il
    // conteggio — se no la CPU (o un bridge) rientra fra le porte e li' resta, anche dopo la lettura completa —, e l'elenco di servizio non si tocca.
    // Al primo giro (nessuna porta ancora) si applica com'e': senza, un apparato nuovo non avrebbe porte.
    const _incompleta = data.interfacesIncomplete === true && Object.keys(store.state.ports || {}).some(pid => getPortNodeId(pid) === nodeId && store.state.ports[pid] && store.state.ports[pid].ifName);
    if(!_incompleta && Array.isArray(data.serviceInterfaces) && Array.isArray(data.interfaces)){
        const _roles = n.ifaceRoles || {};
        const _rk = s => String((s && s.name) || '').trim().toLowerCase();
        const _promoted = data.serviceInterfaces.filter(s => _roles[_rk(s)] === 'port');
        const _rest = data.serviceInterfaces.filter(s => _roles[_rk(s)] !== 'port')
            .map(s => ({ name: String(s.name || ''), mac: s.mac || '', up: s.operStatus === 1 ? true : (s.operStatus === 2 ? false : undefined),
                         role: _roles[_rk(s)] === 'ignore' ? 'ignore' : 'service' }));
        if(_rest.length) n.serviceInterfaces = _rest; else delete n.serviceInterfaces;
        if(_promoted.length) data = Object.assign({}, data, { interfaces: data.interfaces.concat(_promoted) });
    }
    // Dopo un failover l'indirizzo del CLUSTER risponde con l'altra unita': il suo nome e il suo IPv6 sono
    // dell'altra unita', non del nodo che il documento tiene su quell'indirizzo. Scriverli qui faceva avere a
    // DUE nodi lo stesso hostname (visto sul banco: il firewall B con hostname «FGT-A») — e un vicino che si
    // annuncia «FGT-A» si agganciava al nodo sbagliato, con un secondo cavo sulla stessa porta. Solo se e'
    // DIMOSTRATO (lib/ha-failover.js, sulla lettura di QUESTO poll): l'inventario e il cluster restano, sono
    // la prova; il resto del risultato non cambia.
    const _otherUnit = answeredByHaPartner(n, store.state.nodes, x => (x && (x.name || x.hostname || x.id)) || '',
        { inventory: data.inventory, cluster: data.cluster });
    // I MAC delle porte: «e' ancora lui?» (lib/identity-reconcile.js). PRIMA di scrivere nome e porte: confronta con cio' che il
    // documento aveva. Un compagno HA che risponde al suo posto non conta, ne' una lettura a meta'.
    if(!_otherUnit && !_incompleta){
        const _macsOfNode = id => Object.keys(store.state.ports || {})
            .filter(pid => getPortNodeId(pid) === id && store.state.ports[pid] && store.state.ports[pid].ifName)
            .map(pid => store.state.ports[pid].mac);
        const _peerId = (n.spec && n.spec.haPeer) || n.haPeer || null;
        const _peer = _peerId ? nodeById(_peerId) : null;
        noteDeviceMacs(n, {
            before: _macsOfNode(nodeId),
            read: (data.interfaces || []).map(i => i && i.mac),
            name: data.hostname && data.hostname.trim(), wasName: n.hostname,
            partner: _peer ? [...(_peer.ifMacs || []), ..._macsOfNode(_peerId)] : [],
        });
    }
    // Hostname: aggiorna solo se l'utente non ha impostato un valore manuale.
    if(!_otherUnit && data.hostname && data.hostname.trim() && !n.hostnameManual) n.hostname=data.hostname.trim();
    // …e cio' che dell'altra unita' era GIA' scritto su questo nodo si corregge (lib/ha-failover.js, `partnerResidue`): il nome qui, i MAC delle
    // porte piu' sotto, dopo che la lettura e' stata applicata.
    const _residue = _otherUnit ? partnerResidue(n, _otherUnit, data.hostname, data.interfaces) : null;
    if(_residue && _residue.hostname !== undefined) n.hostname = _residue.hostname;
    // IPv6 PROPRIO del device (ipAddressTable) → node.ip6, come l'hostname (manual-first):
    //  • lucchetto APERTO → auto-allinea alla realtà (e nessun avviso);
    //  • lucchetto CHIUSO (ip6Manual) e realtà DIVERSA → non tocca, ma segna n.ip6Real
    //    = l'IPv6 reale, così la Verifica lo mostra come avviso nel pannello Proprietà;
    //  • coincide o device senza ip6 → pulisce l'eventuale avviso.
    // Gli indirizzi dell'apparato (SVI comprese), come li salva Scopri: con UNO solo e' gia' l'IP del nodo, e il silenzio non cancella.
    if(!_otherUnit && Array.isArray(data.ownIps) && data.ownIps.length > 1) n.ownIps = data.ownIps.slice(0, 64);
    if(data.ip6 && !_otherUnit){
        if(!n.ip6Manual){ if(n.ip6 !== data.ip6) n.ip6 = data.ip6; if(n.ip6Real) delete n.ip6Real; }
        else if(n.ip6 && n.ip6 !== data.ip6){ n.ip6Real = data.ip6; }
        else if(n.ip6Real){ delete n.ip6Real; }
    }
    const inv = data.inventory || null;
    if(inv && typeof inv === 'object'){
        // Manual-first (campo gia' pieno = non si tocca; marca: v. `brandManual`) e la COPIA registra
        // da dove viene (`node.copiedFromRead`): senza, il segno del pannello la direbbe scritta da una persona.
        fillIdentityFromRead(n, inv, TYPES[n.type]?.brand || '');
    }
    // --- Mappatura interfaccia SNMP -> porta del nodo (MANUAL-FIRST) -----------
    // Storicamente POSIZIONALE (idx -> `${nodeId}-${idx+1}`). Se il layout delle
    // porte e' stato documentato A MANO con un ordine != ifIndex reale del device,
    // la sync riscriveva gli attributi sulle porte sbagliate: un cavo verso un
    // endpoint (PC/server) finiva su una porta trunk/LAG. Ora:
    //   1) match per ifName quando la porta esiste gia' con quel nome -> ri-sync
    //      stabile e corretto (richiede ifIndex stabili: `snmp-server ifindex persist`);
    //   2) una porta cablata A MANO e SENZA ifName pregresso NON viene riscritta
    //      posizionalmente -> si preserva la topologia manuale (l'SNMP arricchisce
    //      solo le porte libere). Il flusso discovery-first (porte con ifName + cavi
    //      auto) resta invariato: match per ifName, nessuna porta "protetta".
    const _normIf = s => String(s || '').trim().toLowerCase();
    const _ifPidMap = {};
    const _manualPids = new Set();
    // Un nome appaia UNA porta solo se e' di una porta sola. Se lo stesso nome sta su piu' interfacce della lettura, o su piu' porte del documento,
    // non identifica niente: appaiare per nome le schiacciava tutte sulla prima porta (un Linux con cinque schede dallo stesso ifDescr: la porta 1
    // si prendeva MAC, stato e indirizzo dell'ultima letta, le altre restavano ferme alla lettura di prima). Li' si torna alla posizione.
    const _ifNameAmbiguous = new Set();
    {
        const seen = new Set();
        for(const iface of (data.interfaces || [])){ const k = _normIf(iface && iface.name); if(!k) continue; if(seen.has(k)) _ifNameAmbiguous.add(k); seen.add(k); }
    }
    for(const pid of Object.keys(store.state.ports)){
        if(getPortNodeId(pid) !== nodeId) continue;
        if(store.state.ports[pid].logical) continue;          // le logiche hanno la loro mappa per nome, piu' sotto
        const k = _normIf(store.state.ports[pid].ifName);
        if(!k) continue;
        if(_ifPidMap[k]) _ifNameAmbiguous.add(k); else _ifPidMap[k] = pid;
    }
    for(const l of (store.state.links || [])){
        if(!l || l.autoLinked) continue;
        if(l.src && getPortNodeId(l.src) === nodeId) _manualPids.add(l.src);
        if(l.dst && getPortNodeId(l.dst) === nodeId) _manualPids.add(l.dst);
    }
    const _pidByIdx = [], _skipByIdx = [], _portConflicts = [];
    (data.interfaces || []).forEach((iface, idx) => {
        const k = _normIf(iface.name);
        const byIf = k && !_ifNameAmbiguous.has(k) && _ifPidMap[k];
        const pid = byIf || `${nodeId}-${idx+1}`;
        _pidByIdx[idx] = pid;
        // Salta SOLO una porta posizionale cablata a mano e senza ifName pregresso.
        const skip = (!byIf && _incompleta) || (!byIf && _manualPids.has(pid) && !(store.state.ports[pid] && store.state.ports[pid].ifName));
        _skipByIdx[idx] = skip;
        // Conflitto REALE da segnalare (non silenziare!): la porta cablata a mano viene
        // preservata, ma l'interfaccia SNMP che le corrisponderebbe risulta membro
        // trunk/LAG -> "realta' != documento" (cavo spostato? porta riconfigurata?).
        // MA solo se il DOCUMENTO dice access: se la porta manuale e' GIA' trunk/LAG e
        // l'SNMP conferma trunk/LAG, documento e realta' concordano -> nessun conflitto
        // (niente falsi allarmi sui membri LAG manuali che collidono posizionalmente con
        // un'interfaccia trunk). Scatta solo sul vero mismatch endpoint-access-vs-trunk.
        const _mp = store.state.ports[pid] || {};
        const _docTrunkLag = !!_mp.isTrunk || !!_mp.lagGroup || (parseInt(_mp.lagId || 0, 10) > 0);
        if(skip && (iface.isTrunk || (iface.lagId || 0) > 0) && !_docTrunkLag){
            _portConflicts.push({ pid, ifName: String(iface.name || ''), trunk: !!iface.isTrunk, lagId: iface.lagId || 0 });
        }
    });

    // Conteggio porte DICHIARATO vs misura SNMP (manual-first, lib pura). Senza pin
    // `portsManual` la misura piu' alta alza `ports` e il dichiarato va in ombra in
    // `portsReal` (comportamento storico: una sostituzione hardware vera resta
    // rappresentabile). CON `portsManual` il conteggio dichiarato e' legge: `ports`
    // non si alza, la misura piu' alta diventa una PROPOSTA in `portsMeasured` (come
    // `ip6Real`) e il pannello offre «Adotta porte rilevate». Mai ridurre su walk
    // parziale. Semantica single-source in lib/ports-reconcile.js (+ test unit).
    if(!_incompleta && data.interfaces && data.interfaces.length > 0){
        const _pr = reconcilePortCount({ declared: n.ports || 0, measured: data.interfaces.length, pinned: !!n.portsManual });
        if(_pr){
            n.ports = _pr.ports;
            if(_pr.portsReal == null) delete n.portsReal; else n.portsReal = _pr.portsReal;
            if(_pr.portsMeasured == null) delete n.portsMeasured; else n.portsMeasured = _pr.portsMeasured;
        }
    }
    const _measuredPids = new Set();
    (data.interfaces||[]).forEach((iface,idx)=>{
        if(_skipByIdx[idx]) return; // porta manuale preservata (manual-first)
        const pid = _pidByIdx[idx];
        if(!store.state.ports[pid]) store.state.ports[pid]={};
        // Aggiorna i campi SNMP senza azzerare valori validi precedenti
        // quando una risposta parziale non include tutti gli OID.
        _applySnmpBasePortFields(pid, iface);
        _measuredPids.add(pid);
        if(iface.snmpMedium) store.state.ports[pid].snmpMedium = iface.snmpMedium;
        if(iface.snmpPoe != null) store.state.ports[pid].snmpPoe = iface.snmpPoe;
        // NON toccare: desc, statusOvr, speedOvr, vlanOvr, hidden (override manuali)
    });
    // La lettura e' di un'ALTRA unita' del cluster: i MAC delle sue schede non sono di questo nodo (v. `partnerResidue`). Si tolgono da TUTTE le
    // sue porte — quelle appena scritte e quelle rimaste dai giri prima.
    if(_residue && _residue.dropMacs.size){
        for(const pid of Object.keys(store.state.ports)){
            if(getPortNodeId(pid) !== nodeId) continue;
            const pp = store.state.ports[pid];
            const mk = macKey(pp && pp.mac);
            if(mk && _residue.dropMacs.has(mk)) delete pp.mac;
        }
    }
    // ── Sottointerfacce dot1Q → porte LOGICHE ────────────────────────────────
    // Una `Gi1.99` non si cabla: non occupa uno slot fisico, non entra nel conteggio
    // porte (che conta `data.interfaces`) e resta fuori dalla risoluzione dei cavi —
    // per questo porta `logical: true`, la STESSA forma che l'import NetBox usa già
    // per le sue interfacce logiche. Un modello solo, non due che divergono.
    // Porta però due cose che prima si perdevano insieme a lei: la VLAN che
    // l'apparato DICHIARA, e l'indirizzo con cui lo stiamo interrogando.
    const _pidByIfIndex = {};
    (data.interfaces||[]).forEach((iface, idx) => {
        if(_skipByIdx[idx]) return;
        if(iface.index > 0) _pidByIfIndex[iface.index] = _pidByIdx[idx];
    });
    const _logicalByIfName = {};
    for(const pid of Object.keys(store.state.ports)){
        if(getPortNodeId(pid) !== nodeId) continue;
        const pp = store.state.ports[pid];
        if(pp && pp.logical && pp.ifName) _logicalByIfName[_normIf(pp.ifName)] = pid;
    }
    (data.subInterfaces||[]).forEach(sub => {
        if(!sub || !sub.name) return;
        // L'identità stabile è il NOME, non l'ifIndex: senza `snmp-server ifindex
        // persist` gli indici si rimescolano al riavvio, e la porta logica si
        // sdoppierebbe a ogni Verifica.
        const pid = _logicalByIfName[_normIf(sub.name)] || `${nodeId}-logical-${sub.index}`;
        const p = store.state.ports[pid] || (store.state.ports[pid] = {});
        p.logical = true;
        p.ifName  = _snmpNameToUi(sub.name, p.ifName);
        p.vlan    = _snmpVlanToUi(sub.vlan, p.vlan);   // assente resta assente
        p.status  = _snmpOperToUiStatus(sub.operStatus, p.status);
        const operUp = _snmpOperToUi(sub.operStatus);
        if(operUp === undefined) delete p.operUp; else p.operUp = operUp;
        const operWait = _snmpOperToWait(sub.operStatus);
        if(operWait === undefined) delete p.operWait; else p.operWait = operWait;
        const adminDown = _snmpAdminToUi(sub.adminStatus);
        if(adminDown === undefined) delete p.adminDown; else p.adminDown = adminDown;
        const mac = _snmpMacToUi(sub.mac, p.mac);
        if(mac) p.mac = mac;
        _measuredPids.add(pid);
        if(sub.vlan >= 1) _ensureVlanColor(sub.vlan);
        // La porta FISICA su cui vive, dichiarata dall'apparato (ifStackTable).
        const parentPid = _pidByIfIndex[sub.parentIndex];
        if(parentPid) p.parentPid = parentPid; else delete p.parentPid;
        // …e quella porta TRASPORTA quella VLAN. Non è una deduzione nostra: sono
        // due fatti dichiarati messi in fila — «questa interfaccia è la VLAN 99» e
        // «vive su Gi1». È ciò che permette al cavo su Gi1 di dire finalmente 99
        // invece di restare sulla nativa.
        if(parentPid && sub.vlan >= 1){
            const pp = store.state.ports[parentPid] || (store.state.ports[parentPid] = {});
            writeFromRead(pp, 'trunkVlans', [...new Set([...(pp.trunkVlans||[]), sub.vlan])].sort((a,b)=>a-b));
            pp.isTrunk = true;
        }
    });
    // Le porte SNMP-mappate che QUESTA walk non ha coperto. Capita per davvero: una
    // tabella lunga che si tronca, un modulo sfilato che porta via le sue interfacce.
    // Il ciclo qui sopra tocca solo ciò che è arrivato, quindi le altre resterebbero
    // con `adminDown`/`operUp` della lettura precedente — e la Verifica continuerebbe
    // a contarci sopra le sue prove sul cavo. Un'affermazione non sopravvive alla
    // prova che la reggeva: si dimenticano (lib/port-state.js), come già si fa quando
    // il device tace del tutto. Solo se almeno un'interfaccia è tornata: a mani vuote
    // non sappiamo distinguere «device senza interfacce» da «walk fallita», e quel
    // caso lo copre già la guardia sul device muto.
    if(data.interfaces && data.interfaces.length > 0){
        for(const pid of Object.keys(store.state.ports)){
            if(_measuredPids.has(pid)) continue;
            if(getPortNodeId(pid) !== nodeId) continue;
            const p = store.state.ports[pid];
            if(p && p.ifName) forgetPortMeasure(p);
        }
    }
    // Auto-deriva lagGroup da lagId SNMP — tutte le porte dello stesso aggregatore
    // ricevono lo stesso identificatore di gruppo → LED blu + visualizzazione LAG in props.
    // Non sovrascrive lagGroup impostati manualmente su porte che l'SNMP NON ha marcato come LAG.
    const _snmpLagMap = {};
    const _leftLag = [];   // porte che non si dicono piu' in un LAG
    const _lagNameById = {};
    for(const lag of (data.lags||[])){
        const logical = _snmpLagToUi(lag.lagId || lag.index, 0);
        if(logical > 0 && lag.name) _lagNameById[logical] = lag.name;
        if(lag.index > 0 && lag.name) _lagNameById[lag.index] = lag.name;
    }
    (data.interfaces||[]).forEach((iface,idx)=>{
        if(_skipByIdx[idx]) return; // porta manuale preservata: mai in snmp-lag
        const pid = _pidByIdx[idx];
        const lid = iface.lagId||0;
        if(lid > 0){
            if(!_snmpLagMap[lid]) _snmpLagMap[lid] = `snmp-lag-${nodeId}-${lid}`;
            if(!store.state.ports[pid]) store.state.ports[pid]={};
            store.state.ports[pid].lagGroup = _snmpLagMap[lid];
            if(_lagNameById[lid]){
                if(!store.state.lagGroups) store.state.lagGroups={};
                // Fill-if-empty: un nome già presente (es. rinominato a mano
                // dall'utente) non si riscrive — stessa guardia dell'auto-nome
                // dall'aggregatore più sotto (manual-first).
                if(!store.state.lagGroups[_snmpLagMap[lid]])
                    store.state.lagGroups[_snmpLagMap[lid]] = _lagNameById[lid];
            }
        } else if(store.state.ports[pid]?.lagGroup?.startsWith('snmp-lag-')){
            // SNMP dice che questa porta non è più in LAG → rimuovi il gruppo auto (dopo il giro, v. sotto)
            _leftLag.push({ pid, up: iface.operStatus === 1 });
        }
    });
    // Un membro SENZA LINK non puo' stare aggregato, e certi apparati (appartenenza letta da LACP) smettono di dichiararlo: non e'
    // uscito dal bundle, e' giu'. Resta nel gruppo finche' il gruppo esiste ancora, cosi' il LAG zoppo si vede (lib/lag-audit.js).
    for(const { pid, up } of _leftLag){
        const gid = store.state.ports[pid].lagGroup;
        if(!up && Object.values(_snmpLagMap).includes(gid)) continue;
        delete store.state.ports[pid].lagGroup;
    }
    // Auto-registra le VLAN SNMP nella palette colori:
    // 1) PVID di ogni interfaccia (access VLAN)
    (data.interfaces||[]).forEach(iface=>_ensureVlanColor(parseInt(iface.vlan)||1));
    // 2) Tutte le VLAN definite nello switch (trunk-only, appena create, bitmap anche vuota)
    (data.vlans||[]).forEach(vid=>_ensureVlanColor(vid));
    if(!n.integration) n.integration={};
    n.integration.lags     = data.lags||[];
    n.integration.vlans    = data.vlans||[];   // VLAN reali (PVID+egress+trunk)
    // Nomi VLAN MISURATI (dot1qVlanStaticName/vtpVlanName, solo VLAN reali). Sola
    // lettura: NON toccano state.vlanNames (dichiarato = legge, manual-first). La
    // Panoramica li confronta col dichiarato e segnala lacune colmabili e conflitti.
    n.integration.vlanNames = (data.vlanNames && typeof data.vlanNames === 'object') ? data.vlanNames : {};
    // Identità hardware MISURATA: tre stati, non due (lib/identity-reconcile.js).
    // Prima qui c'era `inv || null`, e una lettura senza identità — walk ENTITY-MIB
    // troncata, agente che quella MIB non ce l'ha — CANCELLAVA una misura buona.
    // Ora la misura precedente resta, marcata `stale`: chi accusa («apparato
    // sostituito») chiede `isConfirmedMeasure` e tace, chi informa (modello da
    // ricomprare, firmware da riflashare) continua a leggerla dicendo che è
    // l'ultima nota. Su poll FALLITO non si tocca: non si è misurato né smentito.
    const _pollAt = new Date().toISOString();
    if(data.ok !== false){
        n.integration.inventory = reconcileInventory(n.integration.inventory, inv, _pollAt);
    }
    // Info di sistema live (sysLocation/sysContact/sysUpTime/sysDescr): SOLA
    // LETTURA, mostrate nel pannello Integrazione. Non toccano alcun campo
    // manuale (manual-first, D5) — sono dati "vivi" come powerLive/snmpStatus.
    n.integration.system   = (data.system && typeof data.system === 'object') ? data.system : null;
    // Stato stampante live (Printer-MIB: toner/inchiostro %, contapagine, stato):
    // stessa logica sola-lettura del system. Popolato solo per le stampanti.
    n.integration.printer  = (data.printer && typeof data.printer === 'object') ? data.printer : null;
    // Risorse host live (HOST-RESOURCES: CPU/RAM/dischi) per server/pc/nas/homelab.
    n.integration.hostResources = (data.hostResources && typeof data.hostResources === 'object') ? data.hostResources : null;
    // Spanning-tree: una lettura VALIDA dell'albero predefinito, o null («non letto»: puo' non
    // essere un bridge, avere lo STP spento o pubblicarlo in un'altra MIB — non lo sappiamo e
    // non lo diciamo). SOLA LETTURA e nessun verdetto: i campi dichiarati non si toccano.
    // Su poll FALLITO non si tocca: non si e' misurato ne' smentito (come l'inventario).
    if(data.ok !== false){
        n.integration.stp = (data.stp && typeof data.stp === 'object') ? { ...data.stp, at: _pollAt } : null;
        // La VERSIONE dello spanning-tree (STP/RSTP/MSTP o la modalita' Cisco): stessa regola — scritta da un poll
        // riuscito, anche null («non letta»: un poll che non la dice cancella quella vecchia, mai una versione di ieri
        // su uno switch riconfigurato oggi). Puo' esserci senza `stp` (core Cisco con l'albero della VLAN 1 vuoto).
        n.integration.stpMode = (data.stpMode && typeof data.stpMode === 'object') ? { ...data.stpMode, at: _pollAt } : null;
        // Cluster HA letto dal dispositivo (il lettore del suo fornitore, solo dove esiste): una EVIDENZA —
        // chi sono i membri e chi e' primario — da cui PROPORRE la coppia, mai la dichiarazione dell'utente
        // (haPeer/haRole/haGroupId non si toccano). Chi non ne ha una lettura valida non porta la chiave:
        // «non letto» non e' «non e' in un cluster», ma una chiave a null su ogni nodo sarebbe solo rumore.
        if(data.cluster && typeof data.cluster === 'object') n.integration.cluster = { ...data.cluster, at: _pollAt };
        else delete n.integration.cluster;
    }
    n.integration.lastPoll = _pollAt;
    // Auto-nome gruppi snmp-lag dall'aggregatore (es. "Port-channel1", "bond0", "LAG1")
    if(!store.state.lagGroups) store.state.lagGroups={};
    if(!store.state.lagModes) store.state.lagModes={};
    for(const lag of (data.lags||[])){
        const logical = _snmpLagToUi(lag.lagId || lag.index, lag.index);
        const gid = _snmpLagMap[logical] || _snmpLagMap[lag.index];
        if(gid && lag.name && !store.state.lagGroups[gid]){
            store.state.lagGroups[gid] = lag.name;
        }
        // Modalita LACP auto-derivata dall'SNMP (active/passive dall'ActorState).
        // MANUAL-FIRST: riempie SOLO se l'utente non l'ha gia impostata a mano
        // (come il nome del gruppo qui sopra). Lo statico non arriva mai dall'SNMP
        // (derivazione conservativa nel driver) → resta scelta manuale.
        if(gid && (lag.mode==='active'||lag.mode==='passive') && !store.state.lagModes[gid]){
            store.state.lagModes[gid] = lag.mode;
        }
    }
    n.snmpStatus = data.ok === false ? 'err' : 'ok';
    if(n.snmpStatus === 'ok'){
        n.snmpLastOk = n.integration.lastPoll;
        // Freschezza globale dei dati SNMP: timestamp dell'ultimo poll riuscito
        // (qualsiasi device/via — singolo, sync, drift). Persistito col progetto
        // → il chip toolbar resta veritiero anche dopo riapertura.
        store.state.lastSnmpSyncAt = Date.now();
    }
    if(n.snmpStatus === 'err') n.snmpError  = data.error || t('pnl.sys.unknownError');
    else delete n.snmpError;
    // Riconciliazione porte (manual-first): porte cablate a mano che l'SNMP vede
    // come trunk/LAG -> avviso sul nodo (banner pannello). Aggiorna solo su poll
    // riuscito, cosi' un fail non alza/abbassa il segnale a sproposito.
    if(data.ok !== false){
        if(_portConflicts.length) n.portReconcileConflicts = _portConflicts;
        else delete n.portReconcileConflicts;
    }
    // Stacking auto-detection (P7.3): se il device e' stackEligible (switch) e
    // non gia' in stack, analizza i pattern ifDescr/ifName cercando il pattern
    // `<M>/<S>/<P>` con M>=1 su >=2 valori distinti — indicatore tipico di
    // Cisco StackWise / Aruba VSF / Juniper VC / Arista 7300+. Se rilevato,
    // imposta n.stackDetectionHint (consumato dal banner UI in proprieta).
    if(TYPES[n.type]?.stackEligible && !win.isInStack(n) && data.ok !== false){
        const names = (data.interfaces || [])
            .map(i => i?.ifDescr || i?.ifName)
            .filter(s => typeof s === 'string' && s.trim());
        const hint = win.detectStackFromInterfaces(names);
        if(hint.stackDetected){
            n.stackDetectionHint = {
                memberIds: hint.memberIds,
                sampleNames: hint.sampleNames,
                suggestedFormat: hint.suggestedFormat,
                suggestedSlot: hint.suggestedSlot,
                detectedAt: new Date().toISOString(),
            };
        } else if(n.stackDetectionHint){
            // Detection precedente non piu' valida (es. utente ha rimosso device)
            delete n.stackDetectionHint;
        }
    }
    markDirty();
    if(!opts.noRender){ renderAll(); renderCables(); renderProps(); }
}

// ASSE B (ritiro ponte): il pannello NODE (app-properties-node.js) importa queste
// per registrarle come azioni delegate (ex onchange/onclick inline). Restano anche
// in expose() finche' le superfici non migrate le usano.
export { updateIntegration, pollSNMP };
expose({
    _hasSnmpIntegration, _snmpFreshness, _snmpIsStale, _lastSnmpSyncTs, _hasSnmpTargets,
    _renderSyncFreshness, _renderV3PendingChip, _v3JumpNext, _v3NeedsCreds, _v3PendingNodes,
    updateIntegration, _pollPowerNode, pollSNMP, pollAllSNMP,
    _snmpOperToUiStatus, _snmpOperToWait, _snmpOperToUi, _snmpSpeedToUi, _snmpVlanToUi, _snmpNameToUi, _snmpAliasToUi,
    _snmpLagToUi, _snmpMacToUi, _applySnmpBasePortFields, applyPollResult,
});

// ASSE B (coda) — bottone «Sincronizza ora» del popover Automazioni (reso da
// app-vlan-autopoll): avvia il poll SNMP completo e chiude il popover. Registrato
// QUI perche' app-snmp possiede pollAllSNMP e importa gia' app-vlan-autopoll (per
// _ensureVlanColor) → nessun nuovo ciclo di import ne' lettura win.* aggiunta.
registerClickActions({
    'automation-sync-now': () => { pollAllSNMP(); toggleAutomationMenu(); },
    // Coda ASSE B (netmapper.html static): chip «V3 da configurare» → salta al prossimo.
    'v3-jump-next': () => _v3JumpNext(),
});

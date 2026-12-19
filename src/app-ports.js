// ============================================================
// PORTS FRONTEND (migrato a ESM, esbuild)
// Tabella porte, tooltip, override manuali e LAG UI.
// ============================================================
// Tutte le dipendenze passano dal ponte (win.*): stato/glue legacy (state,
// renderAll, renderProps, propagateVlans, trace, showPop, …), TYPES, e gli
// helper LAG/stack/patch-panel letti con guardia `typeof win.X`.
//
// STATO CONDIVISO CROSS-BOUNDARY (vive su window, NON come binding di modulo):
//   • lagSelMode / lagSelPorts / linkStart / selId / selType / highPath →
//     dichiarati `var` in app.js (su window); qui letti/scritti via win.*.
//   • _lastPopPid/_lastPopX/_lastPopY e _focusedLagGroup/_focusedLagPorts erano
//     `let` di questo file ma sono SCRITTI anche dai classic non-strict
//     (app-popup.js, app-shared-segment.js → window.<g>) e LETTI da
//     app-render-core.js (_isLagFocusedPort). Devono quindi vivere su window:
//     il modulo li inizializza al load e li usa via win.*; i classic, essendo
//     non-strict, scrivono la stessa proprietà di window.
import { win, expose, t } from './_bridge.js';
import { normalizeTransceiver } from '../lib/port-transceiver.js';   // il modulo dichiarato in un alloggiamento: un vocabolario chiuso
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { escapeHTML, uid, normalizePortStatus, hasPortStatus, hasPortVlan, portAnchorEl, isValidVlanId } from './app-util.js';   // portAnchorEl: il LED della porta, non il primo controllo del pannello con lo stesso data-pid
import { nodeById, markDirty, getNodeByPortId, getPortNodeId, pushHistory, renderCables, _patchPanelOffset, _showToast } from './app.js';   // ritiro ponte: funzioni del nucleo (ex win.*)
import { isPatchLike } from './app-types.js';   // la famiglia dei pannelli passivi: numerazione in serie
import { radioLabelForPid } from '../lib/radio.js';   // il nome di una radio sta sul modello, non nel pid
import { forgetFromRead } from '../lib/field-provenance.js';   // la regola: scrivere/ripristinare a mano toglie la provenienza «copiato dalla lettura»
import { stpBlockedState, hasPortOverride, clearPortOverrides } from '../lib/port-state.js';   // «questa porta è bloccata da STP?»: una definizione sola
import { stpScope } from '../lib/stp-mode.js';   // «quale albero si legge?»: la stessa regola della scheda dello switch
import { propagateVlans, _effPortVlan, _ensureVlanColor } from './app-vlan-autopoll.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderProps } from './app-properties.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderAll } from './app-render-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { TYPES } from './app-types.js';   // ritiro ponte fase 1: catalogo tipi (ex TYPES)
import { closePop, showPop, _vlanLabel } from './app-popup.js';   // ritiro ponte: funzioni foglia UI/vlan/popup (ex win.*)
import { trace, _cancelLink } from './app-pointer.js';   // ritiro ponte: funzioni topo/discovery/vlan/snmp (ex win.*)
import { registerClickActions } from './app-delegation.js';   // ASSE B: azioni delegate della tabella porte del nodo + banner LAG (ex onclick inline)

// ── ASSE B (Blocco 4): azioni delegate LOCALI di questo modulo ──────────────
// La tabella porte del pannello NODE (renderPortsTable) e il banner LAG
// (_updateLagBanner) sono generati QUI. I loro campi desc/status/speed/vlan usano
// le azioni CONDIVISE `port-field`/`port-speed` (registrate in app-popup.js, che
// leggono data-ovr-pid/-field come fallback → le righe le portano gia'). Restano
// locali le azioni col tail specifico o senza gemello nel popup: reset TUTTI gli
// override della porta, nascondi/mostra interfaccia, conferma/annulla creazione LAG.
// Le 4 fn vivono in questo modulo (hoisted) → nessun import.
registerClickActions({
    'port-clear-all':     (el) => clearAllPortOverrides(el.dataset.pid),
    'port-hidden-toggle': (el) => togglePortHidden(el.dataset.pid),
    'lag-confirm':        () => confirmLag(),
    'lag-cancel':         () => cancelLag(),
    // dalla scheda «Salute interfacce» di un apparato: un clic su una riga apre la PORTA (stessa selezione di un clic sul LED)
    'ifh-open-port':      (el) => { if (el.dataset.pid) { store.selType = 'port'; store.selId = el.dataset.pid; renderAll(); } },
});

// Init dello stato condiviso su window (il bundle gira ULTIMO; i classic li
// scrivono solo dentro handler, quindi qui sono ancora undefined → li seminiamo).
if(store._lastPopPid === undefined) store._lastPopPid = null;
if(store._lastPopX  === undefined) store._lastPopX  = 0;
if(store._lastPopY  === undefined) store._lastPopY  = 0;
if(store._focusedLagGroup === undefined) store._focusedLagGroup = null;
if(store._focusedLagPorts === undefined) store._focusedLagPorts = new Set();

// La porta ha QUALCOSA di dichiarato a mano (o dall'import) che il pulsante «ripristina» toglie? Una definizione sola.
function _hasPortOvr(pi){
    return hasPortOverride(pi) || !!(pi.desc && pi.desc!=='');
}

function renderPortsTable(n){
    const state = store.state;
    const pc = n.ports !== undefined ? n.ports : 0;
    if(!pc) return '';
    const fmtSpd = s=>s>=1000 ? `${(s/1000).toFixed(s%1000?1:0)}G` : `${s}M`;
    let rows = '';
    let visibleCount = 0;
    for(let i=1;i<=pc;i++){
        const pid = `${n.id}-${i}`;
        const pi = state.ports[pid] || {};
        const hidden = !!pi.hidden;
        if(!hidden) visibleCount++;
        // Stato NON determinato (mai dichiarato né misurato): il menu resta su «—»
        // invece di mostrare OFF, che si leggerebbe come «l'ho dichiarata spenta».
        const stKnown = hasPortStatus(pi);
        const effStatus = stKnown ? (pi.statusOvr ?? normalizePortStatus(pi.status)) : '';
        // Stessa regola della VLAN, e per lo stesso motivo dello stato qui sopra:
        // `_effPortVlan` risponde SEMPRE — senza fonti scende sulla nativa di sito,
        // che è la risposta giusta per il CAVO e non per la PORTA. Scriverla dentro
        // l'input la trasformava in una dichiarazione: il numero va nel placeholder,
        // dove propone, e il campo resta vuoto finché qualcuno non lo compila.
        // ⚠️ Il pannello Proprietà lo faceva già; questa riga diceva il contrario.
        const vlKnown = hasPortVlan(pi);
        const effVlan = _effPortVlan(pid);
        const effSpeed = pi.speedOvr ?? pi.speed ?? null;
        const spdVal = effSpeed != null ? fmtSpd(effSpeed) : '';
        const spdPh = pi.speed ? fmtSpd(pi.speed) : '—';
        const descPh = pi.alias || pi.ifName || '';
        const macTip = pi.mac ? ` · MAC: ${pi.mac}` : '';
        const ifTip = pi.ifName ? `${pi.ifName}${macTip}` : (macTip || '');
        const hasOvr = _hasPortOvr(pi);
        rows += `<div class="pt-row${hidden?' pt-row-hidden':''}" data-tip="${escapeHTML(ifTip)}">
  <span class="pt-num">${i}</span>
  <input value="${escapeHTML(pi.desc||'')}" placeholder="${escapeHTML(descPh)}"
         data-ovr-pid="${pid}" data-ovr-field="desc" ${hidden?'disabled':''}
         data-change="port-field">
  <select class="${pi.statusOvr?'ovr':''}"
          data-ovr-pid="${pid}" data-ovr-field="statusOvr" ${hidden?'disabled':''}
          data-change="port-field">
    <option value=""         ${effStatus===''        ?'selected':''}>—</option>
    <option value="active"   ${effStatus==='active'  ?'selected':''}>▲ ACT</option>
    <option value="inactive" ${effStatus==='inactive'?'selected':''}>OFF</option>
    <option value="fault"    ${effStatus==='fault'   ?'selected':''}>✕ ERR</option>
  </select>
  <input value="${escapeHTML(spdVal)}" placeholder="${escapeHTML(spdPh)}"
         class="${pi.speedOvr!=null?'ovr':''}"
         data-ovr-pid="${pid}" data-ovr-field="speedOvr" ${hidden?'disabled':''}
         data-change="port-speed" data-tip="${t('pnl.dev.speedTip')}">
  ${pi.mode==='routed'
    ? `<span class="pt-l3" data-tip="${escapeHTML(t('port.routedModeTip'))}" data-tip-wrap>${escapeHTML(t('legend.routedLink'))}</span>`
    : `<input type="number" min="1" max="4094" value="${vlKnown ? effVlan : ''}" placeholder="${effVlan}"
         class="${pi.vlanOvr!=null?'ovr':''}"
         data-ovr-pid="${pid}" data-ovr-field="vlanOvr" ${hidden?'disabled':''}
         data-change="port-field">`}
  <button class="pt-rst${hasOvr?' has-ovr':''}" data-tip="${t('pnl.dev.resetPortOvr',{n:i})}"
          data-act="port-clear-all" data-pid="${pid}" data-ovr-rst="${pid}">↺</button>
  <button class="pt-hide${hidden?' pt-hide-on':''}" data-tip="${hidden?t('pnl.dev.showIface'):t('pnl.dev.hideIface')}"
          data-act="port-hidden-toggle" data-pid="${pid}">Hide</button>
</div>`;
    }
    const hiddenCount = pc - visibleCount;
    const hiddenNote = hiddenCount ? `<span style="color:var(--text-muted);font-size:var(--fs-2xs)">${t('pnl.dev.hiddenCount',{n:hiddenCount})}</span>` : '';
    return `<div class="ports-section">
<h5>${t('pnl.dev.ports')} <span>${t('pnl.dev.physicalCount',{n:visibleCount})}${hiddenNote?'  '+hiddenNote:''}</span></h5>
<div class="pt-head"><span></span><span>${t('common.description')}</span><span>${t('common.status')}</span><span>${t('pnl.dev.speedAbbr')}</span><span>VLAN</span><span></span><span></span></div>
<div class="pt-body">${rows}</div>
</div>`;
}

export function getLagGroupsForNode(nodeId){
    const state = store.state;
    const n = nodeById(nodeId);
    const pc = n ? n.ports || 0 : 0;
    const groups = {};
    for(let i=1;i<=pc;i++){
        const pid = `${nodeId}-${i}`;
        const g = (state.ports[pid] || {}).lagGroup;
        if(g){
            if(!groups[g]) groups[g] = [];
            groups[g].push({ pid, num:i });
        }
    }
    return groups;
}

function startLagMode(pid){
    closePop();
    if(store.linkStart) _cancelLink();
    store.lagSelMode = true;
    store.lagSelPorts = new Set([pid]);
    store.selType = 'port';
    store.selId = pid;
    renderAll();
}

export function _toggleLagPort(pid){
    if(!store.lagSelMode) return;
    const anchor = [...store.lagSelPorts][0];
    if(pid === anchor) return;
    if(store.lagSelPorts.has(pid)) store.lagSelPorts.delete(pid);
    else store.lagSelPorts.add(pid);
    renderAll();
}

function confirmLag(){
    const state = store.state;
    if(store.lagSelPorts.size < 2){
        cancelLag();
        return;
    }
    pushHistory();
    if(!state.lagGroups) state.lagGroups = {};
    const anchor = [...store.lagSelPorts][0];
    const existingGid = (state.ports[anchor] || {}).lagGroup;
    const gid = existingGid || uid('lg');
    if(!state.lagGroups[gid]){
        const n = Object.keys(state.lagGroups).length + 1;
        state.lagGroups[gid] = `LAG ${n}`;
    }
    // Manual-first: se un membro selezionato veniva da un ALTRO LAG, "rubarlo" senza
    // staccarlo lascerebbe il vecchio gruppo orfano (1 solo membro + voce lagGroups
    // stantia). Annota i gid derubati PRIMA della riassegnazione.
    const _stolenFrom = new Set();
    for(const pid of store.lagSelPorts){
        const old = (state.ports[pid] || {}).lagGroup;
        if(old && old !== gid) _stolenFrom.add(old);
    }
    for(const pid of store.lagSelPorts){
        if(!state.ports[pid]) state.ports[pid] = {};
        state.ports[pid].lagGroup = gid;
    }
    // Sciogli i vecchi gruppi scesi sotto 2 membri (un LAG < 2 non esiste) — stessa
    // logica di dissoluzione di removePortFromLag.
    for(const g of _stolenFrom){
        const members = Object.entries(state.ports).filter(([,f]) => f.lagGroup === g);
        if(members.length < 2){
            const rest = new Set(members.map(([p]) => p));
            for(const p of rest) _clearPortLagMarks(p);
            _stripLinkLagFor(rest);
            delete state.lagGroups[g];
            if(state.lagModes) delete state.lagModes[g];
        }
    }
    store.lagSelMode = false;
    store.lagSelPorts = new Set();
    markDirty();
    renderAll();
    renderProps();
}

function cancelLag(){
    store.lagSelMode = false;
    store.lagSelPorts = new Set();
    renderAll();
}

// Rimuove OGNI marcatore LAG da una porta. Non basta cancellare lagGroup: quando
// il LAG arriva dall'SNMP la porta ha ANCHE lagId (l'aggregatore) e _portLagGid()
// ricava il gruppo da lagId>0 → la porta resterebbe "LAG" a video pur avendo tolto
// il gruppo. Puliamo quindi lagGroup + lagId + lagIfIndex. L'evidenza SNMP grezza
// resta su node.integration.lags: un Sync futuro ri-deriva il LAG se esiste ancora.
function _clearPortLagMarks(pid){
    const pi = store.state.ports[pid];
    if(!pi) return;
    delete pi.lagGroup;
    delete pi.lagId;
    delete pi.lagIfIndex;
}

// Riporta a "cavo normale" i collegamenti che toccano una delle porte indicate,
// togliendo i marcatori di bundle (lib/linkstate.js: un link è LAG se ha
// lagLogicalKey o lagMemberPair). Non tocca gli altri cavi. Non si rigenerano dai
// campi porta: la ricostruzione link in app.js parte solo da lagLogicalKey/lagMembers.
function _stripLinkLagFor(pids){
    for(const l of store.state.links || []){
        if(pids.has(l.src) || pids.has(l.dst)){
            delete l.lagLogicalKey;
            delete l.lagMembers;
            delete l.lagMemberPair;
        }
    }
}

function removePortFromLag(pid){
    const state = store.state;
    const pi = state.ports[pid] || {};
    const gid = pi.lagGroup;
    if(!gid) return;
    pushHistory();
    _clearPortLagMarks(pid);
    _stripLinkLagFor(new Set([pid]));
    const remaining = Object.entries(state.ports).filter(([,f])=>f.lagGroup===gid);
    if(remaining.length < 2){
        const rest = new Set(remaining.map(([p])=>p));
        for(const p of rest) _clearPortLagMarks(p);
        _stripLinkLagFor(rest);
        if(state.lagGroups) delete state.lagGroups[gid];
        if(state.lagModes) delete state.lagModes[gid];
    }
    markDirty();
    renderAll();
    renderProps();
}

/** VLAN DICHIARATA di un LAG: si scrive una volta, e finisce su tutti i membri.
 *
 *  Su un apparato vero un Port-channel si configura una volta sola
 *  (`interface Po1 / switchport access vlan 20`) e i membri ereditano; membri
 *  discordi non aggregano nemmeno — LACP li scarta, ed e' proprio cio' che
 *  `checkLagMembers` avvisa. Finora l'unico modo di dirlo qui era ripeterlo su
 *  ogni porta, e chi ne dimenticava una si prendeva l'avviso di incoerenza per un
 *  lavoro che il ferro fa da se'.
 *
 *  La dichiarazione appartiene al BUNDLE, ma viene scritta come `vlanOvr` su OGNI
 *  porta membro: cosi' ogni consumatore continua a leggere la porta — nessun altro
 *  strato deve imparare che cos'e' un LAG — e l'avviso di coerenza resta
 *  RAGGIUNGIBILE se piu' tardi qualcuno ne cambia una a mano.
 *
 *  ⛔ La strada scartata era farla EREDITARE dentro `propagateVlans` a un membro
 *  «vuoto» da un fratello che ce l'ha. Sarebbe un numero scritto su una porta che
 *  nessuno ha dichiarato — la classe di difetto chiusa in questa stessa versione —
 *  e in piu' zittirebbe l'unico avviso che scopre una configurazione sbagliata sul
 *  ferro vero.
 *
 *  Valore vuoto o fuori da 1..4094 = TOGLIE la dichiarazione da tutti i membri
 *  (non scrive 1: «nessuna dichiarazione» e «dichiarata 1» sono due cose diverse).
 *  @param {string} gid @param {string|number} val */
export function setLagVlan(gid, val){
    const state = store.state;
    if(!gid) return;
    const membri = Object.entries(state.ports || {}).filter(([, pi]) => pi && pi.lagGroup === gid);
    if(!membri.length) return;
    const v = parseInt(val, 10);
    const dichiara = Number.isFinite(v) && v >= 1 && v <= 4094;
    pushHistory();
    for(const [, pi] of membri){
        if(dichiara) pi.vlanOvr = v; else delete pi.vlanOvr;
    }
    if(dichiara && typeof _ensureVlanColor === 'function') _ensureVlanColor(v);
    if(typeof propagateVlans === 'function') propagateVlans();
    markDirty();
    renderAll();
    renderProps();
}

function dissolveLag(gid){
    const state = store.state;
    pushHistory();
    const affected = new Set();
    for(const [pid, pi] of Object.entries(state.ports)){
        if(pi.lagGroup === gid){ affected.add(pid); _clearPortLagMarks(pid); }
    }
    _stripLinkLagFor(affected);
    if(state.lagGroups) delete state.lagGroups[gid];
    if(state.lagModes) delete state.lagModes[gid];
    markDirty();
    renderAll();
    renderProps();
}

/** Rinomina un gruppo LAG. Chiamato dal pannello proprieta. */
function renameLag(gid, name){
    const state = store.state;
    if(!gid) return;
    if(!state.lagGroups) state.lagGroups = {};
    state.lagGroups[gid] = (name||'').trim() || 'LAG';
    markDirty();
    renderAll();
}

/** Imposta la modalita LACP di un gruppo LAG (manual-first, additiva).
 *  Valori ammessi: 'active' | 'passive' | 'static'; '' (o altro) = non impostata
 *  -> rimuove la voce. Storage in state.lagModes[gid], separato da lagGroups
 *  (che resta il nome) per non toccare i suoi tanti lettori. */
function setLagMode(gid, mode){
    const state = store.state;
    if(!gid) return;
    if(!state.lagModes) state.lagModes = {};
    const m = (mode==='active'||mode==='passive'||mode==='static') ? mode : '';
    if(m) state.lagModes[gid] = m; else delete state.lagModes[gid];
    markDirty();
    renderAll();
    renderProps();
}

export function _updateLagBanner(){
    const b = document.getElementById('lag-sel-banner');
    if(!store.lagSelMode){
        b.classList.remove('show');
        return;
    }
    const n = store.lagSelPorts.size;
    b.innerHTML = `<i class="fas fa-layer-group" style="color:#00d4ff"></i>`
        + ` <strong>${t('pnl.dev.portsSelected',{n:n})}</strong>`
        + ` &nbsp;·&nbsp; ${t('pnl.dev.lagClickMore')}`
        + ` &nbsp;<button class="lag-confirm" data-act="lag-confirm">${t('pnl.dev.createLag')}</button>`
        + ` <button class="lag-cancel"  data-act="lag-cancel">${t('pnl.dev.cancel')}</button>`
        + ` <kbd>Esc</kbd>`;
    b.classList.add('show');
}

export function getPassivePortLagInfo(pid){
    const state = store.state;
    const visited = new Set([pid]);
    const queue = [pid];
    while(queue.length){
        const curr = queue.shift();
        for(const l of state.links){
            for(const other of _linkAdjacentPorts(l, curr)){
                if(!other || visited.has(other)) continue;
                visited.add(other);
                const on = getNodeByPortId(other);
                if(!on) continue;
                if(TYPES[on.type]?.isActive){
                    const gid = (state.ports[other] || {}).lagGroup;
                    if(gid){
                        const gname = (state.lagGroups && state.lagGroups[gid]) || 'LAG';
                        return { gid, gname, nodeName:on.hostname || on.name || on.id };
                    }
                } else if(TYPES[on.type]?.isPassive){
                    queue.push(other);
                }
            }
        }
    }
    return null;
}

function togglePortHidden(pid){
    const state = store.state;
    if(!state.ports[pid]) state.ports[pid] = {};
    state.ports[pid].hidden = !state.ports[pid].hidden;
    markDirty();
    renderAll();
    renderProps();
}

function clearAllPortOverrides(pid){
    const state = store.state;
    if(!state.ports[pid]) return;
    clearPortOverrides(state.ports[pid]);
    delete state.ports[pid].desc;
    forgetFromRead(state.ports[pid], 'desc');   // la descrizione ripristinata non e' piu' «copiata dalla lettura»
    const el = portAnchorEl(pid);
    if(el){
        const pi = state.ports[pid] || {};
        const st = normalizePortStatus(pi.statusOvr ?? pi.status);
        el.className = el.className.replace(/\b(active|inactive|fault)\b/g,'').replace(/\s+/,' ').trim() + ' ' + st;
        el.title = portTip(pid);
    }
    propagateVlans();
    store.highPath.clear();
    trace(pid);
    store.selType = null;
    store.selId = null;
    renderCables();
    markDirty();
    _refreshPortRow(pid);
    if(store._lastPopPid===pid && document.getElementById('popup').style.display!=='none'){
        showPop({ clientX:store._lastPopX, clientY:store._lastPopY }, pid);
    }
}

function _refreshPortRow(pid){
    const state = store.state;
    const pi = state.ports[pid] || {};
    const hasOvr = _hasPortOvr(pi);
    document.querySelectorAll(`[data-ovr-pid="${pid}"]`).forEach(el=>{
        const f = el.dataset.ovrField;
        if(f==='statusOvr') el.classList.toggle('ovr', pi.statusOvr!=null);
        else if(f==='speedOvr') el.classList.toggle('ovr', pi.speedOvr!=null);
        else if(f==='vlanOvr') el.classList.toggle('ovr', pi.vlanOvr!=null);
    });
    const rst = document.querySelector(`[data-ovr-rst="${pid}"]`);
    if(rst) rst.className = `pt-rst${hasOvr?' has-ovr':''}`;
}

/**
 * Il NUMERO con cui questa porta si chiama sul frontale — qualificato dallo stack
 * e dallo sfalsamento del patch panel, che sono le due ragioni per cui il numero
 * nel pid e quello scritto sul rame possono non coincidere.
 *
 * ⚠️ Sta qui, da solo ed esportato, perché è la definizione UNICA: la usa il
 * tooltip della porta e la usa la sezione «Gateway L3 / SVI» del device. Una
 * seconda copia altrove divergerebbe il giorno che qualcuno tocca lo stacking —
 * è il difetto che in questo progetto si ripete da solo.
 */
export function portNumLabel(pid){
    const portNum = String(pid).split('-').slice(1).join('-');
    // Stacking (P7.2): per porte numeriche su switch in stack mostro la
    // numerazione qualificata `<member>/0/<port>` (convenzione Cisco IOS-XE
    // / Aruba CX / Juniper VC). Le porte MGMT (`mgmt1`...) e altre non
    // numeriche non vengono qualificate.
    const _nid = (typeof getPortNodeId === 'function') ? getPortNodeId(pid) : null;
    const _node = _nid && typeof nodeById === 'function' ? nodeById(_nid) : null;
    if(_node && typeof win.isInStack === 'function' && win.isInStack(_node)){
        const numeric = parseInt(portNum, 10);
        if(Number.isFinite(numeric) && String(numeric) === portNum){
            return win.getQualifiedPortName(_node, numeric);
        }
    }
    // Patch panel con numerazione progressiva (catena ppContinueFrom / startNum):
    // il tooltip mostra lo stesso numero del frontale e dell'etichetta cavo.
    if(isPatchLike(_node) && typeof _patchPanelOffset==='function'){
        const numeric = parseInt(portNum, 10);
        if(Number.isFinite(numeric) && String(numeric) === portNum){
            return String(numeric + _patchPanelOffset(_node));
        }
    }
    return portNum;
}

export function portTip(pid){
    const state = store.state;
    const pi = state.ports[pid] || {};
    const parts = [t('pnl.dev.portN',{n:portNumLabel(pid)})];
    const desc = pi.desc || (pi.alias && pi.alias!==pi.ifName ? pi.alias : '') || pi.ifName || '';
    if(desc) parts.push(desc);
    const tx = normalizeTransceiver(pi.transceiver);
    if(tx) parts.push(t('port.tx.tip.' + tx));   // il modulo dichiarato, anche sul LED: dice cosa c'e' nel foro senza aprire il pannello
    const spd = pi.speedOvr ?? pi.speed;
    if(spd){
        const s = spd>=1000 ? `${(spd/1000).toFixed(spd%1000?1:0)}G` : `${spd}M`;
        parts.push(s);
    }
    const vlan = _effPortVlan(pid);
    if(vlan && vlan>1) parts.push(`VLAN ${_vlanLabel(vlan)}`);
    // Indirizzo DELL'INTERFACCIA (non del nodo): un router ha un indirizzo per
    // presa, ed è quello che permette di riconoscere «l'altra interfaccia dello
    // stesso apparato» invece di duplicarlo. Nel tooltip perché si legga dalla
    // mappa e dal rack senza aprire il pannello.
    if(pi.ip) parts.push(pi.ip);
    // LAG con hint cross-stack quando la LAG attraversa piu' membri dello
    // stesso stack (caso reale: Port-channel1 con Gi1/0/24 + Gi2/0/24).
    const _hasLag = (pi.lagId && pi.lagId>0) || !!_portLagGid(pid);
    if(_hasLag){
        let lagStr = pi.lagId>0 ? `LAG ${pi.lagId}` : 'LAG';
        if(typeof win.getLagCrossMemberInfo === 'function'){
            const members = _getLagMembersOf(pid);
            if(members.size > 1){
                const info = win.getLagCrossMemberInfo(state.nodes, Array.from(members), getPortNodeId);
                if(info.isCross) lagStr += ' · cross-stack';
            }
        }
        parts.push(lagStr);
    }
    // Lo spanning-tree la tiene in blocco: la PAROLA (e l'ambito) sul LED, perche' il segno da solo
    // obbliga a chiedere cosa vuol dire. La stessa lettura del chip nel pannello porta. L'ambito e' quello
    // della scheda dello switch (lib/stp-mode.js): «VLAN 1» / «istanza 0 (CIST)» solo dove la modalita'
    // letta lo dimostra, altrimenti «albero predefinito».
    const _stpBlk = stpBlockedState(pi);
    if(_stpBlk){
        // Letta VLAN per VLAN (Aruba CX in RPVST): l'ambito sono le VLAN in cui QUESTA porta e' bloccata.
        const _vl = Array.isArray(pi.stpBlockedVlans) ? pi.stpBlockedVlans.filter(v => Number.isInteger(v)) : [];
        let _scopeTxt;
        if(_vl.length) _scopeTxt = t('port.stpVlans', { vlans: _vl.join(', ') });
        else {
            const _stpNode = (typeof getNodeByPortId === 'function') ? getNodeByPortId(pid) : null;
            _scopeTxt = t(stpScope(_stpNode && _stpNode.integration && _stpNode.integration.stpMode).label);
        }
        parts.push(t('port.stpTitle', { state: _stpBlk, scope: _scopeTxt }));
    }
    return parts.join(' · ');
}

export function _portDisplayName(pid){
    const pi = store.state.ports[pid] || {};
    // Radio: il nome vive sul modello (`node.radios[i].label`, dichiarato o
    // importato dal DCIM) e batte tutto il resto — manual-first. Unica
    // definizione in lib/radio.js: qui non si indovina dal pid.
    const rl = radioLabelForPid(getNodeByPortId(pid), pid);
    if(rl) return rl;
    const raw = pid.split('-').slice(1).join('/');
    return pi.ifName || pi.alias || pi.desc || raw || '?';
}

function setPortField(pid, field, val){
    const state = store.state;
    if(!state.ports[pid]) state.ports[pid] = {};
    // L'indirizzo dell'interfaccia è un dato DICHIARATO, come `node.ip`: si
    // ripulisce dagli spazi e si scrive com'è. NON si rifiuta un valore che non
    // sembra un IP — manual-first: quello che l'utente dichiara entra, e a dire
    // che non torna ci pensa l'avviso nel pannello (e domani l'audit IPAM), non
    // un campo che si rifiuta di ricordare quello che gli hai scritto.
    if(field === 'ip') val = String(val == null ? '' : val).trim();
    // Una VLAN va da 1 a 4094: «4095», «-3», «0» entravano nella barra filtro e nell'elenco VLAN del progetto e ci restavano.
    if(field === 'vlanOvr' && !(val === null || val === undefined || val === '') && !isValidVlanId(val)){
        _showToast(t('msg.ui.vlanRange'), 'warn');
        _refreshPortRow(pid);
        renderProps();
        return;
    }
    // L'MTU è un intero positivo o niente (campo svuotato o valore che non è un MTU).
    if(field === 'mtu'){ const n = Number(val); val = (Number.isInteger(n) && n > 0 && n <= 65536) ? n : ''; }
    // Il modulo dichiarato e' uno dei quattro del vocabolario chiuso (lib/port-transceiver.js) o niente: mai un valore inventato.
    if(field === 'transceiver') val = normalizeTransceiver(val);
    if(val===null || val===undefined || val==='') delete state.ports[pid][field];
    else state.ports[pid][field] = val;
    forgetFromRead(state.ports[pid], field);   // scritto (o svuotato) da una persona: non e' piu' «copiato dalla lettura»
    if(field==='vlanOvr'){
        const vid = parseInt(val, 10) || 1;
        if(vid>1) _ensureVlanColor(vid);
        propagateVlans();
        store.highPath.clear();
        trace(pid);
        requestAnimationFrame(function(){
            renderCables();
            if(store._lastPopPid===pid && document.getElementById('popup').style.display!=='none'){
                showPop({ clientX:store._lastPopX, clientY:store._lastPopY }, pid);
            }
        });
        _refreshPortRow(pid);
        markDirty();
        return;
    }
    const el = portAnchorEl(pid);
    if(el){
        const pi = state.ports[pid] || {};
        const st = normalizePortStatus(pi.statusOvr ?? pi.status);
        el.className = el.className.replace(/\b(active|inactive|fault)\b/g,'').replace(/\s+/,' ').trim() + ' ' + st;
        el.title = portTip(pid);
    }
    _refreshPortRow(pid);
    renderCables();
    markDirty();
}

function clearPortField(pid, field){
    const state = store.state;
    if(state.ports[pid]) delete state.ports[pid][field];
    forgetFromRead(state.ports[pid], field);   // ripristinato da una persona: nessuna provenienza residua
    if(field==='vlanOvr'){
        propagateVlans();
        store.highPath.clear();
        trace(pid);
        renderCables();
        _refreshPortRow(pid);
        if(store._lastPopPid===pid && document.getElementById('popup').style.display!=='none'){
            showPop({ clientX:store._lastPopX, clientY:store._lastPopY }, pid);
        }
        markDirty();
        return;
    }
    const el = portAnchorEl(pid);
    if(el){
        const pi = state.ports[pid] || {};
        const st = normalizePortStatus(pi.statusOvr ?? pi.status);
        el.className = el.className.replace(/\b(active|inactive|fault)\b/g,'').replace(/\s+/,' ').trim() + ' ' + st;
        el.title = portTip(pid);
    }
    _refreshPortRow(pid);
    renderCables();
    markDirty();
    if(store._lastPopPid===pid && document.getElementById('popup').style.display!=='none'){
        showPop({ clientX:store._lastPopX, clientY:store._lastPopY }, pid);
    }
}

function setPortSpeed(pid, valStr){
    const s = valStr.trim().toUpperCase();
    if(!s){
        clearPortField(pid, 'speedOvr');
        return;
    }
    // «pippo» o «-5G» non cancellano la velocita' di prima: si dice e il campo torna com'era
    if(!/^\d+([.,]\d+)?\s*[GM]?B?(PS|\/S)?$/.test(s) || !(parseFloat(s) > 0)){
        _showToast(t('msg.ui.speedFormat'), 'warn');
        _refreshPortRow(pid);
        renderProps();
        return;
    }
    let mbps;
    if(s.endsWith('G')) mbps = parseFloat(s) * 1000;
    else if(s.endsWith('M')) mbps = parseFloat(s);
    else mbps = parseFloat(s) * 1000;
    setPortField(pid, 'speedOvr', (!isNaN(mbps) && mbps>0) ? Math.round(mbps) : null);
}

export function _portLagGid(pid){
    const pi = store.state.ports[pid] || {};
    const gid = String(pi.lagGroup || '').trim();
    if(gid) return gid;
    const lid = parseInt(pi.lagId || 0, 10);
    return lid>0 ? `snmp-lag-${getPortNodeId(pid)}-${lid}` : '';
}

function _samePortLag(a,b){
    const ga = _portLagGid(a), gb = _portLagGid(b);
    if(ga && gb) return ga===gb;
    const state = store.state;
    const pa = state.ports[a] || {}, pb = state.ports[b] || {};
    const la = parseInt(pa.lagId || 0, 10), lb = parseInt(pb.lagId || 0, 10);
    return la>0 && lb>0 && la===lb && getPortNodeId(a)===getPortNodeId(b);
}

// Restituisce tutti i pid appartenenti allo stesso LAG di `pid` (incluso `pid`).
// Combina ports locali + porte cross-device via state.links (lagLogicalKey).
// Usato per il rilevamento LAG cross-member nel tooltip (P7.2).
function _getLagMembersOf(pid){
    const state = store.state;
    const out = new Set();
    const gid = _portLagGid(pid);
    if(!gid) return out;
    out.add(pid);
    const nodeId = getPortNodeId(pid);
    // Membri sullo stesso device
    for(const p of Object.keys(state.ports || {})){
        if(getPortNodeId(p)===nodeId && _samePortLag(p,pid)) out.add(p);
    }
    // Membri cross-device via lagLogicalKey sui link
    const keys = new Set();
    for(const l of state.links || []){
        if(l.src!==pid && l.dst!==pid) continue;
        if(l.lagLogicalKey) keys.add(l.lagLogicalKey);
        _collectLagMemberPortsFromLink(l, out);
    }
    if(keys.size){
        for(const l of state.links || []){
            if(l.lagLogicalKey && keys.has(l.lagLogicalKey)){
                _collectLagMemberPortsFromLink(l, out);
                out.add(l.src);
                out.add(l.dst);
            }
        }
    }
    return out;
}

function _collectLagMemberPortsFromLink(l, out){
    if(!l) return;
    const pairs = Array.isArray(l.lagMembers) && l.lagMembers.length
        ? l.lagMembers
        : [`${l.src}||${l.dst}`];
    for(const pair of pairs){
        const parts = String(pair || '').split('||');
        if(parts.length===2){
            out.add(parts[0]);
            out.add(parts[1]);
        }
    }
}

export function _focusLagForPort(pid){
    const state = store.state;
    store._focusedLagPorts = new Set();
    const gid = _portLagGid(pid);
    store._focusedLagGroup = gid || null;
    if(!gid) return;

    const nodeId = getPortNodeId(pid);
    for(const p of Object.keys(state.ports || {})){
        if(getPortNodeId(p)===nodeId && _samePortLag(p,pid)) store._focusedLagPorts.add(p);
    }

    const keys = new Set();
    for(const l of state.links || []){
        if(l.src!==pid && l.dst!==pid) continue;
        if(l.lagLogicalKey) keys.add(l.lagLogicalKey);
        _collectLagMemberPortsFromLink(l, store._focusedLagPorts);
    }
    if(keys.size){
        for(const l of state.links || []){
            if(l.lagLogicalKey && keys.has(l.lagLogicalKey)){
                _collectLagMemberPortsFromLink(l, store._focusedLagPorts);
                store._focusedLagPorts.add(l.src);
                store._focusedLagPorts.add(l.dst);
            }
        }
    }
}

export function _isLagFocusedPort(pid){
    return store._focusedLagPorts.has(pid) || (!!store._focusedLagGroup && _samePortLag(pid,store._lastPopPid));
}

// Lock manual-first VISIBILE sulla VLAN della porta. NON è un meccanismo nuovo:
// usa l'override `vlanOvr` già esistente che il Sync NON tocca (app-snmp.js
// "NON toccare … vlanOvr") e che il Drift confronta con la realtà. Bloccare =
// congela la VLAN attuale in vlanOvr; sbloccare = rimuove l'override → la porta
// torna a seguire la VLAN live. NON deseleziona (a differenza di set/clearPortField
// sul percorso vlanOvr): tiene aperto il pannello con lo stato lock aggiornato.
function togglePortVlanLock(pid){
    const state = store.state;
    const pi = state.ports[pid] || (state.ports[pid] = {});
    if(pi.vlanOvr != null) delete pi.vlanOvr;                 // sblocca → segue la VLAN live
    else pi.vlanOvr = (pi.vlan != null ? pi.vlan : 1);        // blocca → congela il valore attuale
    propagateVlans();
    markDirty();
    renderAll();
    renderProps();
}

// Superficie pubblica: tutta l'API del modulo (handler inline onclick generati:
// setPortField/setPortSpeed/clearAllPortOverrides/togglePortHidden/confirmLag/
// cancelLag + funzioni chiamate dai file classic: renderPortsTable [props],
// portTip/_isLagFocusedPort/_focusLagForPort [render/popup], LAG UI, ecc).
// ASSE B (ritiro ponte): pannello PORTA (app-properties-port.js) e popup porta
// (app-popup.js) importano queste fn per registrarle come azioni delegate (ex on*
// inline). Restano anche in expose() finche' altre superfici non migrate le usano.
export {
    setPortField, clearPortField, setPortSpeed,
    removePortFromLag, startLagMode, togglePortVlanLock,
    // Blocco 4 (pannello NODE): sezione LAG manuali del pannello proprieta'.
    setLagMode, renameLag, dissolveLag,
};
expose({
    togglePortVlanLock,
    renderPortsTable, getLagGroupsForNode, startLagMode, _toggleLagPort,
    confirmLag, cancelLag, removePortFromLag, dissolveLag, renameLag, setLagMode, setLagVlan,
    _updateLagBanner, getPassivePortLagInfo,
    togglePortHidden, clearAllPortOverrides, _refreshPortRow, portTip,
    _portDisplayName, setPortField, clearPortField, setPortSpeed,
    _portLagGid, _samePortLag, _getLagMembersOf, _collectLagMemberPortsFromLink,
    _focusLagForPort, _isLagFocusedPort,
});

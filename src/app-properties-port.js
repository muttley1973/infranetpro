// ============================================================
// PROPERTIES PANEL — renderer PORTA (selType===port)
// ============================================================
// MODULO ESM (migrato da lib/app-properties-port.js): foglia del dispatcher
// renderProps() (classic in app-properties.js, che lo chiama via window). Porta
// fisica o, se pid radio, delega a _renderRadioProps (app-wifi, già nel bundle).
// Builder condivisi del core (_buildPropsHeader) e i global legacy (state/TYPES/
// selId/porte/VLAN/LAG/segmento) via win.*; `t` dal ponte.
// ASSE B (ritiro ponte): gli handler inline del pannello passano a data-act/
// data-change/data-blur + event delegation. Le azioni CONDIVISE del dominio porta
// (port-field/port-speed) sono registrate in app-popup.js; qui si registrano solo
// quelle SPECIFICHE del pannello (col tail renderProps() o proprie: mode, trunk,
// lock, voce). NESSUN cambiamento di logica rispetto all'originale.

import { expose, t } from './_bridge.js';
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { vlanRanges } from '../lib/vlan-trunk.js';
import { escapeHTML, normalizePortStatus, hasPortStatus, hasPortVlan } from './app-util.js';
import { vlanPillHtml, vlanPillsHtml } from './app-vlan-pill.js';   // la VLAN e' una pillola, ovunque
import { DOWN_STREAK_N, portShade, portStatusSource, stpBlockedState } from '../lib/port-state.js';   // lib pura importata ESM: la stessa misura che colora il LED
import { nodeById, getNodeByPortId, getPortNodeId, _isRadioPid, _enableManualValueInProps } from './app.js';   // ritiro ponte: funzioni del nucleo (ex win.*)
import { TYPES, _portIsCage } from './app-types.js';   // ritiro ponte fase 1: catalogo tipi (ex TYPES)
import { _effPortVlan, _getLinkTrunk, _parseTrunkVlans, _runActiveAnchor, _voipVoiceVlan, _portEffTrunk,
         setPortMode, setPortTrunkVlans, setPortRoutedNet, setNodeVoiceVlan } from './app-vlan-autopoll.js';   // ritiro ponte + ASSE B: funzioni foglia UI/vlan + azioni porta (ex win.*)
import { prefixesOf, prefixesWithoutVlan } from '../lib/ipam-model.js';   // l'autorità sui prefissi, e su che cosa vuol dire «senza VLAN»
import { CABLE_NEUTRAL } from './app-link-color.js';   // il colore del cavo che non sta in nessuna VLAN: una definizione sola, non una copia dell'hex
import { fieldSource } from '../lib/field-provenance.js';   // descrizione e indirizzo copiati da una lettura: il segno li dice «Misurato»
import { renderProps, _buildPropsHeader, _propsToggleButtonsHtml, _propsSectionIsOpen, _ctyMark, _ctyLegendHtml } from './app-properties.js';   // ritiro ponte + ASSE B: dispatcher + builder header (ex win.*)
import { _vlanLabel } from './app-popup.js';   // ritiro ponte: funzioni disc/props/vlan/hv (ex win.*) — carica anche le azioni CONDIVISE port-field/port-speed
import { _floorAccessVlanRow, _outletTypeSelectHtml, _pduOutletGroupFieldHtml } from './app-properties-node-devices.js';
import { outletType } from '../lib/power-outlet.js';
import { cableAtOutlet } from '../lib/power-cable.js';
import { powerGroups } from '../lib/power-groups.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { getPassivePortLagInfo, clearPortField, setPortField, removePortFromLag, togglePortVlanLock } from './app-ports.js';   // ritiro ponte + ASSE B: fn del dominio porta (ex win.*)
import { registerClickActions, registerChangeActions, registerBlurActions } from './app-delegation.js';   // ASSE B: handler del pannello PORTA via event delegation (ex on* inline)
import { _renderRadioProps } from './app-wifi.js';   // ritiro ponte: coda funzioni A (batch 2/2) (ex win.*)
import { _sharedSegmentHtml } from './app-shared-segment.js';   // ritiro ponte: coda funzioni A (batch 2/2) (ex win.*)
import { normalizePduOutletCount, outletStatusText, pduOutletStatusState, pduOutletConnection, hasPowerOutlets, pduOutletSource } from '../lib/pdu-layout.js';
import { pduConnectionDeviceSelect } from './app-pdu-connection.js';
import { TRANSCEIVERS, normalizeTransceiver, linkMedium, transceiverVsCable } from '../lib/port-transceiver.js';   // cosa c'e' dentro un alloggiamento: dichiarato, e confrontato col cavo
import { portLiveHtml, bindPortLive } from './app-port-live.js';   // la card «Lettura dal vivo» (traffico, errori, stato): foglia, non importa app.js
import { portOutletLocation } from './app-autolink.js';

// ASSE B (ritiro ponte): azioni delegate SPECIFICHE del pannello Proprieta' PORTA.
// I campi stato/descrizione/velocita'/VLAN usano le azioni CONDIVISE port-field/
// port-speed (registrate in app-popup.js, che questo modulo importa → registrazione
// gia' eseguita). Qui solo quelle col tail renderProps() dopo la mutazione (il
// bottone/pannello va ri-reso) o proprie del pannello. pid in data-pid, campo in
// data-pfield, modo in data-mode, nodo VoIP in data-nid.
registerClickActions({
    'port-clear-render':      (el) => { clearPortField(el.dataset.pid, el.dataset.pfield); renderProps(); },
    'port-lag-remove-render': (el) => { removePortFromLag(el.dataset.pid); renderProps(); },
    'port-vlan-lock':         (el) => togglePortVlanLock(el.dataset.pid),
    'port-mode':              (el) => setPortMode(el.dataset.pid, el.dataset.mode),
});
registerChangeActions({
    // Il modulo cambia anche il SUGGERIMENTO sotto il campo (avviso o «dal cavo»): il pannello si rifa.
    'port-transceiver': (el) => { setPortField(el.dataset.pid, 'transceiver', el.value); renderProps(); },
    'port-trunk-vlans': (el) => setPortTrunkVlans(el.dataset.pid, el.value),
    'port-routed-net':  (el) => setPortRoutedNet(el.dataset.pid, el.value),
    'node-voice-vlan':  (el) => setNodeVoiceVlan(el.dataset.nid, el.value),
});
registerBlurActions({
    'port-trunk-vlans': (el) => setPortTrunkVlans(el.dataset.pid, el.value),
});

// Stato/velocità sono proprietà del LINK: uguali ai due capi (negoziati end-to-end).
// Una porta senza dati propri (endpoint floor, passivo) li EREDITA dalla porta
// ATTIVA a monte (lo switch) della tratta, attraversando gli eventuali passanti.
function _pduOutletSelectionParts(selection){
    const raw = String(selection || '');
    const cut = raw.indexOf('::');
    if(cut <= 0) return null;
    const nodeId = raw.slice(0, cut);
    const key = raw.slice(cut + 2);
    return nodeId && key ? { nodeId, key } : null;
}

function _pduOutletSource(node){ return pduOutletSource(node); }   // la definizione sta in lib/pdu-layout.js

function _portOutletLocationHtml(pid){
    const location = portOutletLocation(pid);
    if(!location?.room) return '';
    const route = [location.panel, location.outlet].filter(Boolean).join(' → ');
    const source = t({ plan:'port.outletRoomPlan', snmp:'port.outletRoomAlias', description:'port.outletRoomDescription' }[location.source]);
    return `<div class="prop-hint">${escapeHTML(route)} · ${escapeHTML(location.room)} (${escapeHTML(source)})</div>`;
}

function _pduOutletEntry(selection, create=false){
    const parts = _pduOutletSelectionParts(selection);
    if(!parts) return null;
    const node = nodeById(parts.nodeId);
    if(!node || !hasPowerOutlets(node.type)) return null;
    const source = _pduOutletSource(node);
    let index = source.findIndex((outlet, i) => String(outlet?.id ?? outlet?.name ?? i + 1) === parts.key);
    if(index < 0 && /^\d+$/.test(parts.key)) index = Number(parts.key) - 1;
    const count = normalizePduOutletCount(node.pduOutletCount ?? node.spec?.pduOutletCount ?? (source.length || 8));
    if(index < 0 || index >= count) return null;
    if(!create) return { node, outlet: source[index] || {}, index };

    if(!Array.isArray(node.powerOutlets)){
        node.powerOutlets = source.map(outlet => ({ ...(outlet || {}) }));
    }
    while(node.powerOutlets.length <= index){
        node.powerOutlets.push({ name:`P${node.powerOutlets.length + 1}` });
    }
    if(!node.powerOutlets[index] || typeof node.powerOutlets[index] !== 'object'){
        node.powerOutlets[index] = { name:`P${index + 1}` };
    }
    return { node, outlet: node.powerOutlets[index], index };
}

function _pduOutletLabel(outlet, index){
    return String(outlet?.label || outlet?.name || outlet?.display || `P${index + 1}`);
}

// Il cavo che la persona aveva registrato su questa presa e che ora non c'e' piu': da qui si riapre la sua scheda (e «Ripristina»).
function _lostCableHtml(node, index){
    const c = cableAtOutlet(store.state, node.id, index);
    if(!c || c.status === 'ok') return '';
    return `<button type="button" class="toolbar-btn row-btn" data-act="power-cable-open" data-nid="${escapeHTML(node.id)}" data-pindex="${Number(index)}"><i class="fas fa-plug-circle-exclamation"></i> ${escapeHTML(t('pcab.openRegistered'))}</button>`;
}

export function _renderPduOutletProps(panel){
    const entry = _pduOutletEntry(store.selId, false);
    if(!entry){
        panel.innerHTML = `<div class="pdu-port-model-note"><i class="fas fa-circle-exclamation"></i> ${t('pduOutlet.notFound')}</div>`;
        return;
    }
    const { node, outlet, index } = entry;
    const label = _pduOutletLabel(outlet, index);
    const status = pduOutletStatusState(outlet);
    const importedStatus = outletStatusText(outlet);
    const manualStatus = outlet.statusOvr != null && String(outlet.statusOvr).trim() !== '';
    const statusSourceClass = manualStatus ? 'manual' : (importedStatus ? 'netbox' : 'empty');
    const statusSourceLabel = manualStatus ? t('pdu.manual') : (importedStatus ? t('pdu.netbox') : t('pdu.notSet'));
    const statusReset = manualStatus
        ? `<button class="pdu-outlet-status-reset" type="button" data-act="pdu-outlet-status-reset" data-nid="${escapeHTML(node.id)}" data-pindex="${index}" title="${escapeHTML(t('pduOutlet.reset'))}" aria-label="${escapeHTML(t('pduOutlet.reset'))}"><i class="fas fa-rotate-left"></i></button>`
        : '';
    const connection = pduOutletConnection(outlet);
    const connectionSourceClass = connection.manual ? 'manual' : (connection.imported ? 'netbox' : 'empty');
    const connectionSourceLabel = connection.manual ? t('pdu.manual') : (connection.imported ? t('pdu.netbox') : t('pdu.notSet'));
    const connectionReset = connection.manual
        ? `<button class="pdu-connection-reset" type="button" data-act="pdu-connection-reset" data-nid="${escapeHTML(node.id)}" data-pindex="${index}" title="${escapeHTML(t('pdu.resetConnection'))}" aria-label="${escapeHTML(t('pdu.resetConnection'))}"><i class="fas fa-rotate-left"></i></button>`
        : '';
    const technical = [
        outlet.type ? `Tipo: ${outlet.type}` : '',
        outlet.feedLeg ? `Feed: ${outlet.feedLeg}` : '',
        outlet.powerPort ? `Power port: ${outlet.powerPort}` : '',
    ].filter(Boolean).join(' · ');
    const connectionHtml = `<details class="props-collapsible props-secondary pdu-outlet-connection-section" ${_propsSectionIsOpen('pdu-outlet-connection')?'open':''} data-toggle="props-section" data-section="pdu-outlet-connection">
        <summary class="props-collapsible-head"><span><i class="fas fa-bolt"></i> ${escapeHTML(t('pduOutlet.connection'))}</span><span class="pdu-connection-source ${connectionSourceClass}">${escapeHTML(connectionSourceLabel)}</span><i class="fas fa-chevron-down props-collapsible-chevron"></i></summary>
        <div class="props-collapsible-body"><div>
            <div class="prop-row2 pdu-outlet-connection-fields">
                <div class="prop-group pdu-outlet-connection-field"><label>${escapeHTML(t('pduOutlet.connectedDevice'))}</label>${pduConnectionDeviceSelect({ nodeId:node.id, index, connection })}</div>
                <div class="prop-group pdu-outlet-connection-field"><label>${escapeHTML(t('pdu.connectionPort'))}</label><input class="${connection.manualPort ? 'ovr' : ''}" value="${escapeHTML(connection.portName)}" placeholder="${escapeHTML(t('pdu.notSet'))}" data-change="pdu-connection-field" data-nid="${escapeHTML(node.id)}" data-pindex="${index}" data-pfield="portName"></div>
            </div>
            ${connectionReset ? `<div class="pdu-outlet-connection-footer">${connectionReset}<span>${escapeHTML(t('pdu.resetConnection'))}</span></div>` : ''}
        </div></div>
    </details>`;
    // Il sottotitolo dice CHE COS'E' l'apparato, non «PDU» per abitudine: la presa
    // di un UPS e' la presa di un UPS, e chiamarla PDU e' la stessa svista che
    // faceva sparire quelle prese dall'import.
    const _outletKindLabel = node.type === 'ups' ? t('dev.ups') : t('dev.pdu');
    panel.innerHTML = `
        ${_buildPropsHeader(
            `${node.name || node.hostname || node.id} — ${label}`,
            `${_outletKindLabel} · ${t('pduOutlet.title')}`,
            'fa-plug',
            `<span class="props-toggles">${_propsToggleButtonsHtml({ reset: true })}</span>`
        ).replace('<div class="props-selected-title">', () => '<div class="props-selected-title"><button type="button" class="parent-back" data-act="pdu-outlet-back" data-nid="' + escapeHTML(node.id) + '" title="' + escapeHTML(t('pduOutlet.back', { name: node.name || node.hostname || node.id })) + '" aria-label="' + escapeHTML(t('pduOutlet.back', { name: node.name || node.hostname || node.id })) + '"><i class="fas fa-arrow-left"></i></button>')}
        <div class="prop-group"><label>${t('pduOutlet.identifier')}</label><input disabled value="${escapeHTML(label)}"></div>
        <div class="prop-group"><label>${escapeHTML(t('pdu.outletType'))}</label>${_outletTypeSelectHtml(outletType(outlet), node.id, index)}</div>
        ${_pduOutletGroupFieldHtml(node, index, outlet, powerGroups(node))}
        ${connectionHtml}
        ${_lostCableHtml(node, index)}
        ${technical ? `<div class="snmp-bar" style="margin:0 0 10px"><span class="sb">NetBox</span>${escapeHTML(technical)}</div>` : ''}
        <div class="prop-group"><label>${t('common.status')}</label>
            <div class="pdu-outlet-status-editor">
                <select class="${manualStatus ? 'ovr' : ''}" data-change="pdu-outlet-field" data-nid="${escapeHTML(node.id)}" data-pindex="${index}" data-pfield="statusOvr">
                    <option value="inactive" ${status === 'inactive' ? 'selected' : ''}>${escapeHTML(t('port.statusInactive'))}</option>
                    <option value="active" ${status === 'active' ? 'selected' : ''}>${escapeHTML(t('port.statusActive'))}</option>
                    <option value="fault" ${status === 'fault' ? 'selected' : ''}>Fault</option>
                </select>
                ${statusReset}
            </div>
            <div class="pdu-outlet-status-meta"><span class="pdu-connection-source ${statusSourceClass}">${escapeHTML(statusSourceLabel)}</span> · ${t('pduOutlet.importedStatus')}: <strong>${escapeHTML(importedStatus || t('pduOutlet.statusNotDocumented'))}</strong></div>
        </div>
        <div class="pdu-port-model-note" data-tip="${escapeHTML(t('pduOutlet.manualHintTip'))}" data-tip-wrap><i class="fas fa-shield-halved"></i> ${t('pduOutlet.manualHint')}</div>
        <div class="pdu-port-model-note" data-tip="${escapeHTML(t('pduOutlet.noNetworkCableTip'))}" data-tip-wrap><i class="fas fa-link-slash"></i> ${t('pduOutlet.noNetworkCable')}</div>`;
}

function _portInheritedLinkData(pid){
    if(typeof _runActiveAnchor !== 'function') return {};
    const state = store.state;
    const links = (state.links || []).filter(l => l && (l.src === pid || l.dst === pid));
    for(const l of links){
        const anchor = _runActiveAnchor(l);
        if(anchor && anchor !== pid){
            const ap = state.ports[anchor] || {};
            return { status: ap.statusOvr != null ? ap.statusOvr : ap.status,
                     speed:  ap.speedOvr  != null ? ap.speedOvr  : ap.speed };
        }
    }
    return {};
}

// «Aggiungi a LAG»: ingresso per creare un bundle o aggiungersi a uno (ex pulsante del popup porta, ora orfano).
// Sta in CIMA al pannello, subito dopo la riga SNMP. Solo per un switchport ATTIVO non ancora in un LAG: se e'
// gia' membro, la membership e «Rimuovi» sono nell'intestazione (`_lagHead`).
function _lagAddButtonHtml(pid, portNode){
    if(!portNode || !TYPES[portNode.type]?.isActive || (store.state.ports[pid]||{}).lagGroup) return '';
    return `<div style="margin:0 0 10px"><button class="toolbar-btn row-btn" data-act="port-lag-add" data-pid="${escapeHTML(pid)}"><i class="fas fa-link"></i> ${t('pnl.misc.addToLag')}</button></div>`;
}

// La sezione VLAN del pannello porta e' una fisarmonica come quella del pannello cavo (`link-vlan`): titolo, un
// riassunto a sezione chiusa, e il corpo. Due pezzi (apre/chiude) perche' il corpo cambia secondo il tipo di porta
// e va scritto dove nasce. `.props-collapsible-body` vuole UN figlio solo: da qui il `<div>` interno.
function _vlanSectionOpen(preview){
    return `<details class="props-collapsible props-primary" ${_propsSectionIsOpen('port-vlan')?'open':''} data-toggle="props-section" data-section="port-vlan"><summary class="props-collapsible-head"><span><i class="fas fa-network-wired"></i> VLAN</span><span class="props-collapsible-preview">${escapeHTML(preview)}</span><i class="fas fa-chevron-down props-collapsible-chevron"></i></summary><div class="props-collapsible-body"><div>`;
}
function _vlanSectionClose(){
    return `</div></div></details>`;
}

// Proprieta' di una PORTA selezionata (selType==='port').
export function _renderPortProps(panel){
        const state = store.state;
        const pid=store.selId;
        // Interfaccia radio selezionata → pannello dedicato (config per-radio).
        if(typeof _isRadioPid==='function' && _isRadioPid(pid) && typeof _renderRadioProps==='function'){
            return _renderRadioProps(panel, pid);
        }
        const pi=state.ports[pid]||{};
        const portNode=getNodeByPortId(pid);
        // Coupler L1 PASSIVO (presa a muro, patch panel, media converter): velocità
        // e VLAN non sono suoi — li determina lo switch a monte e si propagano, quindi
        // quei campi restano fuori.
        // Lo STATO invece SI', ed è editabile: su una tappa passiva «attiva» non vuol
        // dire link-up, vuol dire OCCUPATA DA UN CAVO, che è un fatto del pannello e
        // non dello switch. Lo scrive già da sé chi collega (app-pointer.js,
        // app-cabling-editor.js `_markPortActive`) e lo cancella chi scollega; il campo
        // serve per i casi che l'app non può vedere — una bretella posata ma non
        // documentata, una porta rotta. Nasconderlo lasciava una porta col cavo dentro
        // indistinguibile da una libera, senza modo di correggerla (paletto ①).
        const _passiveConduit = !!(portNode && TYPES[portNode.type] && TYPES[portNode.type].isPassive && TYPES[portNode.type].passThrough);
        // Device FLOOR con IP non-attivo (PC, stampante, IoT, AP, webcam, TV, VoIP…):
        // consumer/tagger di rete. La VLAN la determina lo SWITCH a monte (access
        // propagata) o gli SSID/voce (trunk sull'uplink); stato/velocità arrivano dal
        // lato switch. Quindi qui sono in SOLA LETTURA. Include il VoIP (passThrough
        // tagger: uplink trunk voce+dati) — la sua porta mostra il trunk, non una
        // VLAN singola editabile.
        const _floorLeaf = !!(portNode && TYPES[portNode.type] && TYPES[portNode.type].isFloor
            && TYPES[portNode.type].hasIP && !TYPES[portNode.type].isActive);
        const _roBox = inner => `<div style="padding:5px 7px;background:var(--bg-color);border:1px solid var(--panel-border);border-radius:4px;font-size:var(--fs-lg);color:var(--text-main)">${inner}</div>`;
        const _statusLabel = s => ({active:t('port.statusActive'),inactive:t('port.statusInactive'),fault:'Fault'}[s] || s);
        // Endpoint floor: stato/velocità EREDITATI dalla porta switch a monte (sono
        // proprietà del link). Così un device collegato replica i dati della porta.
        const _inh = _floorLeaf ? _portInheritedLinkData(pid) : {};
        // normalizePortStatus(undefined) ritorna 'inactive': quindi NON si può usare ?? a
        // valle. Scegliamo prima il valore GREZZO (proprio se presente, altrimenti
        // ereditato dallo switch), poi normalizziamo.
        const _rawStatus = (pi.statusOvr != null) ? pi.statusOvr
                         : (pi.status != null && pi.status !== '') ? pi.status
                         : _inh.status;
        // Endpoint: se nessuno dei tre (proprio dichiarato · proprio misurato ·
        // ereditato dallo switch) dice qualcosa, lo stato è IGNOTO — e un riquadro
        // in sola lettura che dice «Inattiva» sarebbe un'affermazione inventata.
        const _leafKnown = _rawStatus != null && _rawStatus !== '';
        const _leafStatus = normalizePortStatus(_rawStatus);
        const _leafSpeedVal = pi.speedOvr ?? pi.speed ?? _inh.speed ?? null;
        const _leafSpd = _leafSpeedVal!=null ? (_leafSpeedVal>=1000?`${(_leafSpeedVal/1000).toFixed(_leafSpeedVal%1000?1:0)}G`:`${_leafSpeedVal}M`) : '';
        const portNum=pid.split('-').slice(1).join('-');
        const _stKnown=hasPortStatus(pi);
        const effStatus=_stKnown?(pi.statusOvr??normalizePortStatus(pi.status)):'';
        const effVlan=_effPortVlan(pid);
        const effSpeed=pi.speedOvr??pi.speed??null;
        const effDuplex=pi.duplexOvr||pi.duplex||'';
        const spdDisplay=effSpeed!=null?(effSpeed>=1000?`${(effSpeed/1000).toFixed(effSpeed%1000?1:0)}G`:`${effSpeed}M`):'';
        const spdPh=pi.speed!=null?(pi.speed>=1000?`${(pi.speed/1000).toFixed(pi.speed%1000?1:0)}G`:`${pi.speed}M`):t('pnl.dev.phSpeedEg');
        const snmpParts=[];
        // Le parti sono HTML (la VLAN e' una pillola): ogni valore si escapa qui, dove nasce.
        if(pi.ifName) snmpParts.push(escapeHTML(pi.ifName));
        if(pi.alias&&pi.alias!==pi.ifName) snmpParts.push(escapeHTML(pi.alias));
        if(pi.speed) snmpParts.push(escapeHTML(pi.speed>=1000?`${(pi.speed/1000).toFixed(pi.speed%1000?1:0)}G`:`${pi.speed}M`));
        if(pi.vlan&&pi.vlan>1) snmpParts.push(vlanPillHtml(pi.vlan,{size:'xs'}));
        if(pi.lagId&&pi.lagId>0) snmpParts.push(escapeHTML(`LAG ${pi.lagId}`));
        // Lo STATO MISURATO, a parole. Va qui e non nella tendina sotto perché quella
        // è la DICHIARAZIONE dell'utente e non gliela riscrive nessuno (manual-first):
        // questa riga dice «SNMP», cioè cosa risponde l'apparato, ed è il posto dove
        // una porta spenta a mano deve poter contraddire il documento senza cancellarlo.
        // Il colore è lo stesso del LED nel rack — un'altra tinta sarebbe un terzo
        // dialetto per lo stesso fatto.
        // Funzione e non espressione in linea: lo scanner dell'escaping (che tiene il
        // cricchetto anti-XSS) sa dimostrare sicuro un BUILDER del corpus, mentre di
        // una variabile che porta HTML non sa dire niente e la conta fra le non provate.
        const _shadeChip = () => {
            const s = portShade(pi, DOWN_STREAK_N);
            if(!s) return '';
            const sep = snmpParts.length ? ' &middot; ' : '';
            const bg = s === 'shut' ? 'var(--shut-color)' : 'var(--inactive-color)';
            const txt = s === 'shut' ? t('port.shut') : t('port.noLink', { n: Number(pi.downStreak) || DOWN_STREAK_N });
            return `${sep}<span style="background:${bg};color:var(--text-main);border-radius:3px;padding:1px 6px">${escapeHTML(txt)}</span>`;
        };
        // La PAROLA dell'apparato quando la porta non e' ne' su ne' giu' — `dormant`
        // (aspetta un evento esterno: una chiamata, un'autenticazione 802.1X) o
        // `testing`. Il LED resta grigio, perche' nessuno dei due passa pacchetti e
        // una quarta tinta era proprio il difetto da cui veniamo; il fatto pero' e'
        // stato DETTO dall'apparato e non si butta via, va dove stanno gli altri fatti
        // misurati. Neutra e non ambra: qui si CITA, non si dipinge — l'ambra in
        // questa barra ha gia' un solo significato («qualcuno vada a guardare») e non
        // se ne aggiunge un secondo. La parola non si traduce, come `admin shutdown`.
        const _operWaitChip = () => {
            const w = pi.operWait;
            if(w !== 'testing' && w !== 'dormant') return '';
            const sep = (snmpParts.length || portShade(pi, DOWN_STREAK_N)) ? ' &middot; ' : '';
            return `${sep}<span data-tip="${escapeHTML(t('port.operWaitTip'))}" style="background:rgba(110,118,129,.12);border:1px solid var(--panel-border);color:var(--text-muted);border-radius:3px;padding:1px 6px">${escapeHTML(w)}</span>`;
        };
        // Lo spanning-tree la tiene in blocco (`stpBlocked`: blocking | broken): c'e' link, il traffico non
        // passa. Neutro come `operWait`, per la stessa ragione — qui si CITA, non si dipinge: l'ambra della
        // barra SNMP vuol dire «vai a guardare», e un blocco ordinario e' la ridondanza che lavora. La parola
        // dell'apparato non si traduce; il suggerimento dice anche l'ambito (albero predefinito).
        // Un membro di un Port-channel bloccato porta lo stato dell'aggregato dal poll (drivers/snmp.js).
        const _stpBlk = stpBlockedState(pi);
        const _stpChip = () => {
            const w = _stpBlk;
            if(w !== 'blocking' && w !== 'broken') return '';
            const sep = (snmpParts.length || portShade(pi, DOWN_STREAK_N) || pi.operWait) ? ' &middot; ' : '';
            return `${sep}<span data-tip="${escapeHTML(t(w === 'broken' ? 'port.stpBrokenTip' : 'port.stpBlockedTip'))}" style="background:rgba(110,118,129,.12);border:1px solid var(--panel-border);color:var(--text-muted);border-radius:3px;padding:1px 6px">STP ${escapeHTML(w)}</span>`;
        };
        const snmpBar=(snmpParts.length||portShade(pi,DOWN_STREAK_N)||pi.operWait||_stpBlk)?`<div class="snmp-bar" style="margin:0 0 10px"><span class="sb">SNMP</span>${snmpParts.join(' · ')}${_shadeChip()}${_operWaitChip()}${_stpChip()}</div>`:'';
        const rst=(f,lbl)=>pi[f]!=null?`<button class="toolbar-btn" style="padding:2px 6px;margin:0;font-size:var(--fs-2xs)" data-tip="${escapeHTML(t('pnl.dev.restoreField',{field:lbl}))}" data-act="port-clear-render" data-pid="${escapeHTML(pid)}" data-pfield="${escapeHTML(f)}">↺</button>`:'';
        // Select dello STATO dichiarabile. Una sola definizione, usata sia dallo
        // switchport sia dalla tappa passiva: due copie delle stesse cinque voci
        // divergono al primo che ne aggiunge una.
        const _statusSelect = ()=>`<div style="display:flex;gap:5px">
                  <select class="${pi.statusOvr?'ovr':''} " style="flex:1" data-change="port-field" data-pid="${pid}" data-pfield="statusOvr">
                    <option value=""         ${effStatus===''        ?'selected':''}>${t('port.statusUnknown')}</option>
                    <option value="active"   ${effStatus==='active'  ?'selected':''}>${t('port.statusActive')}</option>
                    <option value="inactive" ${effStatus==='inactive'?'selected':''}>${t('port.statusInactive')}</option>
                    <option value="fault"    ${effStatus==='fault'   ?'selected':''}>Fault</option>
                  </select>${rst('statusOvr',t('pnl.dev.fieldStatus'))}
                </div>`;
        // ── Indirizzo dell'INTERFACCIA ──────────────────────────────────
        // L'indirizzo non è dell'apparato, è della presa: un router ha un
        // indirizzo per interfaccia, e finché il modello ne teneva uno solo la
        // seconda interfaccia poteva esistere solo come un SECONDO apparato
        // (caso reale: un vicino LLDP che era l'altra porta di un MikroTik già
        // in mappa). `node.ip` resta l'indirizzo di amministrazione.
        //
        // NON si mostra sulle tappe passive: un patch panel o una presa a muro
        // sono rame che passa, non interfacce che terminano traffico — offrire
        // lì un campo indirizzo inviterebbe a scriverci un dato falso.
        //
        // Il valore si scrive com'è dichiarato (manual-first). Se non ha la
        // forma di un IPv4 si AVVISA, non si rifiuta: rifiutare vorrebbe dire
        // che il campo dimentica quello che l'utente ha scritto.
        const _ifaceAddrGroup = _passiveConduit ? '' : (()=>{
            const val = String(pi.ip || '');
            // `_parseIpv4Int` arriva da lib/cidr.js, che è uno <script>: si legge
            // come GLOBALE NUDO (come fa app-ipam.js), non via `win.` — il ponte
            // ha un tetto a cricchetto sulle letture `win.*` e una validazione non
            // vale una deroga. Nessuna copia locale del parse: un secondo «cos'è
            // un IPv4» in giro è il difetto che si ripete da solo.
            const looksIp = !val || (typeof _parseIpv4Int === 'function' ? _parseIpv4Int(val) !== null : true);
            const warn = looksIp ? '' :
                `<div class="prop-hint warn">${t('port.ipNotAnAddress')}</div>`;
            return `<div class="prop-group"><label>${t('port.ifaceIp')}${_ctyMark(val, val, fieldSource(pi, 'ip') === 'measured')}</label>
              <input value="${escapeHTML(val)}" placeholder="${escapeHTML(t('port.ifaceIpPh'))}" inputmode="numeric"
                     data-change="port-field" data-pid="${pid}" data-pfield="ip">
              <div class="prop-hint" data-tip="${escapeHTML(t('port.ifaceIpHintTip'))}" data-tip-wrap>${t('port.ifaceIpHint')}</div>
              ${warn}
            </div>`;
        })();
        // ── Modulo inserito ─────────────────────────────────────────────
        // Solo dove c'e' un ALLOGGIAMENTO (SFP/QSFP, combo, o la scheda SFP/QSFP di un telaio: `_portIsCage`), e dove un valore e' gia' scritto (un dato
        // dichiarato non sparisce da solo). E' un FORO, non un mezzo: la persona dice cosa c'e' dentro; il cavo lo SUGGERISCE («Dal cavo: fibra») e lo
        // CONFRONTA (avviso se i due dichiarati si contraddicono), ma non lo scrive mai.
        const _txGroup = (()=>{
            if(_floorLeaf) return '';   // un endpoint non ha moduli; la tappa passiva nemmeno (_portIsCage), salvo il media converter
            const declared = normalizeTransceiver(pi.transceiver);
            if(!declared && !_portIsCage(portNode, portNum, portNode && portNode.ports)) return '';
            const link = (state.links || []).find(l => l && (l.src === pid || l.dst === pid));
            const medium = linkMedium(link);
            const verdict = link ? transceiverVsCable(declared, medium) : null;
            let hint = '', warn = false;
            if(verdict === 'module-empty'){ hint = t('port.tx.hintEmptyCabled'); warn = true; }
            else if(verdict === 'module-medium'){ hint = t('port.tx.hintMismatch', { module: t('port.tx.word.' + declared), medium: t('port.tx.med.' + medium) }); warn = true; }
            else if(!declared && medium) hint = t('port.tx.hintFromCable', { medium: t('port.tx.med.' + medium) });
            else if(declared === 'empty') hint = t('port.tx.hintEmptyFree');
            const opts = [''].concat(TRANSCEIVERS).map(v => `<option value="${escapeHTML(v)}" ${declared === v ? 'selected' : ''}>${escapeHTML(t(v ? 'port.tx.o.' + v : 'port.tx.o.none'))}</option>`).join('');
            return `<div class="prop-group"><label>${t('port.transceiver')}</label>
              <select class="${declared ? 'ovr' : ''}" data-change="port-transceiver" data-pid="${escapeHTML(pid)}">${opts}</select>
              ${hint ? `<div class="prop-hint${warn ? ' warn' : ''}">${escapeHTML(hint)}</div>` : ''}
            </div>`;
        })();
        // Chip "Membro LAG" (viola, identico al badge del cavo) + chip delle porte
        // del bonding (porta corrente evidenziata), quando la porta e' in LAG.
        const _lagHead = (()=>{
            const gid = pi.lagGroup; if(!gid) return '';
            const gname = escapeHTML(state.lagGroups && state.lagGroups[gid] ? state.lagGroups[gid] : 'LAG');
            const nodeId = getPortNodeId(pid);
            const nn = nodeById(nodeId);
            const pc = nn ? nn.ports || 0 : 0;
            const chips = [];
            for(let i=1;i<=pc;i++){
                const mpid = `${nodeId}-${i}`;
                if((state.ports[mpid]||{}).lagGroup===gid)
                    chips.push(`<span class="lag-chip${mpid===pid?' self':''}">P${i}</span>`);
            }
            // Chip "Membro LAG" + porte del bonding + azione Rimuovi. L'ingresso
            // LAG (aggiungi/rimuovi) vive QUI nel pannello Proprieta': il vecchio
            // popup porta che lo ospitava non viene piu' aperto (click porta ->
            // Proprieta), quindi era rimasto orfano.
            return `<div class="props-lag-head">
                <span style="background:#a371f7;color:#fff;padding:2px 9px;border-radius:4px;font-weight:700;font-size:var(--fs-xs)" data-tip="${gname}">${t('pnl.dev.lagMember')}</span>
                <span class="lag-chips">${chips.join('')}</span>
                <button class="toolbar-btn danger" style="padding:3px 9px;font-size:var(--fs-2xs)" data-act="port-lag-remove-render" data-pid="${pid}">${t('pnl.misc.remove')}</button>
            </div>`;
        })();
        panel.innerHTML=`
            ${_buildPropsHeader(
                (portNode?.name || portNode?.hostname || portNode?.ip || pid),
                t('pnl.dev.portN',{n:portNum}),
                'fa-ethernet',
                // Gli chevron servono dove ci sono fisarmoniche: una tappa passiva (presa, patch panel) non ne ha, e due bottoni
                // che non muovono niente sarebbero rumore.
                _passiveConduit ? '' : `<span class="props-toggles">${_propsToggleButtonsHtml({ reset: true })}</span>`
            )}
            ${_lagHead}
            <div class="prop-group"><label>Port ID</label><input disabled value="${escapeHTML(pid)}"></div>
            ${snmpBar}${_lagAddButtonHtml(pid, portNode)}
            ${_ctyLegendHtml([[pi.desc, ''], [pi.ip, ''], [effStatus, '']])}
            <div class="prop-group"><label>${t('common.description')}${_ctyMark(pi.desc||'', pi.desc||'', fieldSource(pi, 'desc', pi.alias) === 'measured')}</label>
              <input value="${escapeHTML(pi.desc||'')}" placeholder="${escapeHTML(pi.alias||pi.ifName||t('pnl.dev.phDescEg'))}"
                     data-change="port-field" data-pid="${pid}" data-pfield="desc">
              ${_passiveConduit || _floorLeaf ? '' : _portOutletLocationHtml(pid)}
            </div>
            ${_ifaceAddrGroup}
            ${_passiveConduit ? `<div class="prop-group"><label>${t('common.status')}${_ctyMark(effStatus, effStatus, portStatusSource(pi) === 'measured')}</label>
              ${_statusSelect()}
              <div class="prop-hint">${t('port.passiveStatusHint')}</div>
            </div>${_txGroup}` : (_floorLeaf ? `<div class="prop-group"><label>${t('common.status')}</label>
              ${_roBox(_leafKnown ? escapeHTML(_statusLabel(_leafStatus)) : `<span style="color:var(--text-muted)">${t('port.statusUnknown')}</span>`)}
            </div>
            <div class="prop-group"><label>${t('port.speed')}</label>
              ${_roBox(_leafSpd ? escapeHTML(_leafSpd) : '—')}
            </div>` : `<div class="prop-group"><label>${t('common.status')}${_ctyMark(effStatus, effStatus, portStatusSource(pi) === 'measured')}</label>
              ${_statusSelect()}
            </div>${_txGroup}
            <div class="prop-group"><label>${t('port.speed')}</label>
              <div style="display:flex;gap:5px">
                <input value="${escapeHTML(spdDisplay)}" placeholder="${escapeHTML(spdPh)}"
                       class="${pi.speedOvr!=null?'ovr':''}" style="flex:1"
                       data-change="port-speed" data-pid="${pid}" data-tip="${t('pnl.dev.speedTip')}">
                ${rst('speedOvr',t('pnl.dev.fieldSpeed'))}
              </div>
            </div>
            <div class="prop-group"><label>${t('port.duplex')}</label>
              <div style="display:flex;gap:5px">
                <select class="${pi.duplexOvr?'ovr':''}" style="flex:1" data-change="port-field" data-pid="${escapeHTML(pid)}" data-pfield="duplexOvr">
                  <option value=""     ${effDuplex===''    ?'selected':''}>—</option>
                  <option value="full" ${effDuplex==='full'?'selected':''}>${t('port.duplexFull')}</option>
                  <option value="half" ${effDuplex==='half'?'selected':''}>${t('port.duplexHalf')}</option>
                  <option value="auto" ${effDuplex==='auto'?'selected':''}>${t('port.duplexAuto')}</option>
                </select>
                ${rst('duplexOvr',t('port.duplex'))}
              </div>
            </div>
            <div class="prop-group"><label>${t('port.mtu')}</label>
              <input type="number" min="1" max="65536" value="${escapeHTML(pi.mtu ?? '')}" placeholder="—" data-change="port-field" data-pid="${escapeHTML(pid)}" data-pfield="mtu">
            </div>`)}
            ${_passiveConduit ? '' : (()=>{
                // Endpoint floor: VLAN access in SOLA LETTURA (derivata da _effPortVlan,
                // assegnata dallo switch a monte) — coerente col pannello nodo.
                if(_floorLeaf){
                    // Se la porta è l'uplink di un TAGGER (AP multi-SSID, ecc.) il suo
                    // link è un TRUNK: mostralo (nativa + trasportate) in sola lettura,
                    // invece di una singola VLAN access. La VLAN degli SSID si imposta
                    // sulle radio; la nativa sullo switch a monte.
                    // La porta può avere più link (es. VoIP passThrough: switch trunk
                    // + PC access). Preferisci il link in TRUNK per il display.
                    const _portLinks = (state.links||[]).filter(l => l && (l.src===pid || l.dst===pid));
                    const _lk = (typeof _getLinkTrunk==='function')
                        ? (_portLinks.find(l => _getLinkTrunk(l).mode==='trunk') || _portLinks[0])
                        : _portLinks[0];
                    const _tk = (_lk && typeof _getLinkTrunk==='function') ? _getLinkTrunk(_lk) : null;
                    if(_tk && _tk.mode==='trunk'){
                        const _tg = _tk.vlans.filter(v => v !== _tk.native);
                        const _inner = `<span style="background:#0e2233;border:1px solid #2d6a9f;border-radius:4px;padding:1px 8px;font-weight:700;color:#5ba3f5">TRUNK</span>`
                          + ` <span style="color:var(--text-muted)">${t('cable.trunkNative')}</span> ${vlanPillHtml(_tk.native,{size:'sm'})}`
                          + (_tg.length ? ` <span style="color:var(--text-muted)">· ${t('cable.trunkCarried')}</span> ${vlanPillsHtml(_tg,{size:'sm',max:6})}` : '');
                        // VoIP: la VLAN VOCE (taggata) è una proprietà dell'interfaccia → editabile QUI;
                        // la nativa/dati arriva dallo switch a monte (resta nel badge read-only sopra).
                        const _voiceRow = (portNode && portNode.type==='voip') ? (()=>{
                            // Lettura CANONICA (stessa fonte di carriedVlans/propagazione): node.spec.voiceVlan
                            const _vv = (typeof _voipVoiceVlan==='function') ? (_voipVoiceVlan(portNode) || 1)
                                      : ((portNode.voiceVlan!=null) ? portNode.voiceVlan : ((portNode.spec&&portNode.spec.voiceVlan)||1));
                            return `<div class="prop-group" style="margin-top:6px"><label>${t('f.vlanVoice')}</label>
                                <input type="number" min="1" max="4094" value="${_vv}" class="${_vv>1?'ovr':''}" style="flex:1"
                                       data-change="node-voice-vlan" data-nid="${portNode.id}" data-tip="${t('f.vlanVoiceTip')}"></div>`;
                        })() : '';
                        return `${_vlanSectionOpen('TRUNK · ' + t('cable.trunkNative') + ' ' + _tk.native)}<div class="prop-group">${_roBox(_inner)}</div>${_voiceRow}${_vlanSectionClose()}`;
                    }
                    return `${_vlanSectionOpen('VLAN ' + effVlan)}<div class="prop-group">${(typeof _floorAccessVlanRow==='function')?_floorAccessVlanRow(portNode,pid):_roBox(vlanPillHtml(effVlan,{size:'sm'}))}</div>${_vlanSectionClose()}`;
                }
                // Campo VLAN/nativa editabile (scrive il PVID = vlanOvr). Riutilizzato
                // sia dalle porte passive sia dallo switchport (con label diversa).
                // Onesto: mostra un VALORE solo se la VLAN è DETERMINATA (override
                // manuale, misurata via SNMP, o propagata da monte); altrimenti il
                // campo è vuoto con la nativa di sito come placeholder — non afferma
                // "VLAN 1" su una porta il cui PVID non è mai stato osservato (schema ①).
                const _vlanDet = hasPortVlan(pi);
                const _vlanField = (label) => `<div class="prop-group"><label>${label}</label>
                    <div style="display:flex;gap:5px">
                      <input type="number" min="1" max="4094" value="${escapeHTML(_vlanDet ? effVlan : '')}" placeholder="${escapeHTML(effVlan)}" class="${pi.vlanOvr!=null?'ovr':''}" style="flex:1"
                             data-change="port-field" data-pid="${pid}" data-pfield="vlanOvr">
                      <button type="button" class="toolbar-btn" style="padding:2px 7px;margin:0;font-size:var(--fs-sm);line-height:1${pi.vlanOvr!=null?';color:var(--accent);border-color:var(--accent)':''}" data-tip="${t(pi.vlanOvr!=null?'lock.locked':'lock.unlocked')}" aria-label="${t(pi.vlanOvr!=null?'lock.locked':'lock.unlocked')}" aria-pressed="${pi.vlanOvr!=null?'true':'false'}" data-act="port-vlan-lock" data-pid="${pid}"><i class="fas fa-lock${pi.vlanOvr!=null?'':'-open'}"></i></button>
                    </div>
                    ${state.vlanNames?.[effVlan]?`<div style="font-size:var(--fs-md);color:var(--text-muted);margin-top:3px;padding-left:2px"><i class="fas fa-tag" style="font-size:var(--fs-2xs);margin-right:4px"></i>${escapeHTML(state.vlanNames[effVlan])}</div>`:''}
                  </div>`;

                // Porta passiva (patch/presa/…): solo il campo VLAN semplice.
                if(!portNode || !TYPES[portNode.type]?.isActive) return `${_vlanSectionOpen(_vlanDet ? 'VLAN ' + effVlan : '—')}${_vlanField('VLAN')}${_vlanSectionClose()}`;

                // Switchport (interfaccia ATTIVA): GUI UNIFORME al pannello cavo —
                // badge TRUNK/access · nativa · trasportate → Modalità porta →
                // VLAN nativa (untagged/PVID) → VLAN trasportate. La nativa È il PVID.
                // ⭐ Terza modalità, accanto ad access e trunk: la porta DICHIARATA L3.
                // Non è un flag a parte — è il terzo valore di `pi.mode`, l'unico campo
                // che già significa «che tipo di porta ho detto che è». Due controlli
                // indipendenti per una domanda sola prima o poi si contraddicono; un
                // campo con tre valori non può.
                const _isRouted = pi.mode === 'routed';
                const _isTrunk = _isRouted ? false
                    : ((typeof _portEffTrunk==='function') ? _portEffTrunk(pi) : (pi.mode==='trunk'));
                const _tvArr   = _parseTrunkVlans(pi.trunkVlans||[]);
                const _tagged  = _tvArr.filter(v=>v!==effVlan);
                const _tvStr   = Array.isArray(pi.trunkVlans) ? vlanRanges(pi.trunkVlans) : (pi.trunkVlans || '');
                const _fromSnmp= _isTrunk && pi.mode!=='trunk' && pi.isTrunk;
                const _color   = state.vlanColors[effVlan] || '#6e7681';
                const _vlanName= state.vlanNames?.[effVlan] ? escapeHTML(state.vlanNames[effVlan]) : '';
                // TUTTE le reti dichiarate, non solo quelle senza VLAN.
                // ⚠️ Il primo taglio offriva le sole VLAN-less — il transito /30, il caso
                // da manuale — e sul banco il difetto è uscito subito: un progetto vero ne
                // dichiara cinque e hanno tutte la loro VLAN, quindi il campo non offriva
                // niente e la modalità sembrava rotta. Ed era anche incoerente col percorso
                // MISURATO, che una porta la dichiara instradata anche quando il suo
                // indirizzo cade in una rete CON VLAN: un'interfaccia L3 che guarda una
                // VLAN è normale, ed è il caso del router del banco. Le senza-VLAN restano
                // in cima perché sono il caso tipico; le altre portano scritta la loro
                // VLAN, così si sceglie vedendo invece di scegliere alla cieca.
                // `prefixesWithoutVlan`/`prefixesOf` (lib/ipam-model.js) sono l'autorità:
                // qui non si ridefinisce che cosa vuol dire «senza VLAN».
                const _l3Nets = _isRouted
                    ? prefixesWithoutVlan(state).filter(p => p && p.cidr)
                        .concat(prefixesOf(state).filter(p => p && p.cidr && p.vlan != null))
                    : [];
                const _routedNetField = () => {
                    const cur = String(pi.routedNet || '');
                    const opts = [`<option value="">${escapeHTML(t('port.routedNetNone'))}</option>`].concat(
                        _l3Nets.map(p => {
                            const c = String(p.cidr);
                            const nm = String(p.name || '').trim();
                            // La VLAN si SCRIVE nell'etichetta invece di escludere la rete:
                            // scegliere una rete che una VLAN ce l'ha è legittimo, sceglierla
                            // senza saperlo no.
                            const vl = p.vlan != null ? ' · VLAN ' + Number(p.vlan) : '';
                            return `<option value="${escapeHTML(c)}"${c===cur?' selected':''}>${escapeHTML(c)}${nm?' · '+escapeHTML(nm):''}${vl}</option>`;
                        })).join('');
                    // Il veto misurato non spegne la dichiarazione: la contraddizione si
                    // DICE. Chi decide è l'utente, chi avvisa è l'app (grammatica del Drift).
                    const warn = pi.bridges === true
                        ? `<div class="prop-hint warn">${escapeHTML(t('port.routedBridgeWarn'))}</div>` : '';
                    return `<div class="prop-group" style="margin-top:6px">
                    <label>${t('port.routedNet')}</label>
                    <select class="${cur?'ovr':''}" data-change="port-routed-net" data-pid="${pid}" data-no-manual="1">${opts}</select>
                    <div class="prop-hint">${escapeHTML(t(_l3Nets.length ? 'port.routedNetHint' : 'port.routedNetEmpty'))}</div>
                    ${warn}
                  </div>`;
                };
                const _badge = _isRouted
                  ? `<span style="display:inline-flex;align-items:center;gap:6px">
                       <span style="display:inline-block;width:12px;height:12px;border-radius:50%;background:${CABLE_NEUTRAL};flex-shrink:0;border:1px solid rgba(255,255,255,.18)"></span>
                       <b>${escapeHTML(t('legend.routedLink'))}</b><span style="color:var(--text-muted)">— ${escapeHTML(t('cable.paintRouted'))}</span>
                     </span>`
                  : _isTrunk
                  ? `<span style="background:#0e2233;border:1px solid #2d6a9f;border-radius:4px;padding:2px 10px;font-size:var(--fs-sm);font-weight:700;color:#5ba3f5">TRUNK</span>
                     <span style="margin-left:6px;font-size:var(--fs-md);color:var(--text-muted)">${t('cable.trunkNative')}&nbsp;${vlanPillHtml(effVlan,{size:'sm'})}</span>
                     ${_tagged.length?`<span style="margin-left:6px;font-size:var(--fs-md);color:var(--text-muted)">· ${t('cable.trunkCarried')}&nbsp;${vlanPillsHtml(_tagged,{size:'sm',max:6})}</span>`:''}
                     ${_fromSnmp?`<span style="margin-left:6px;font-size:var(--fs-2xs);color:#5ba3f5"><i class="fas fa-satellite-dish"></i> SNMP</span>`:''}`
                  : vlanPillHtml(effVlan,{size:'md',name:true});
                // Il riassunto che resta a fisarmonica chiusa: la stessa cosa che dice il badge, in una riga.
                const _vlanPreview = _isRouted ? t('legend.routedLink')
                    : _isTrunk ? 'Trunk · ' + t('cable.trunkNative') + ' ' + effVlan
                    : 'VLAN ' + effVlan + (state.vlanNames?.[effVlan] ? ' · ' + state.vlanNames[effVlan] : '');
                return `${_vlanSectionOpen(_vlanPreview)}
                  <div class="prop-group" style="margin-top:2px">
                    <div style="padding:4px 0;font-size:var(--fs-md);color:var(--text-main)">${_badge}</div>
                  </div>
                  <div class="prop-group" style="margin-top:8px;border-top:1px solid var(--panel-border);padding-top:8px">
                    <label>${t('cable.portMode')}</label>
                    <div style="display:flex;gap:6px;margin-top:4px">
                      <button class="toolbar-btn${(!_isTrunk&&!_isRouted)?' soft':''}" style="flex:1;padding:5px" data-act="port-mode" data-pid="${pid}" data-mode="access"><i class="fas fa-circle" style="font-size:var(--fs-2xs)"></i> Access</button>
                      <button class="toolbar-btn${_isTrunk?' soft':''}" style="flex:1;padding:5px" data-act="port-mode" data-pid="${pid}" data-mode="trunk"><i class="fas fa-layer-group" style="font-size:var(--fs-2xs)"></i> Trunk</button>
                      <button class="toolbar-btn${_isRouted?' soft':''}" style="flex:1;padding:5px" data-tip="${escapeHTML(t('port.routedModeTip'))}" data-tip-wrap data-act="port-mode" data-pid="${pid}" data-mode="routed"><i class="fas fa-route" style="font-size:var(--fs-2xs)"></i> ${escapeHTML(t('legend.routedLink'))}</button>
                    </div>
                  </div>
                  ${_isRouted ? _routedNetField() : _vlanField(_isTrunk ? t('cable.trunkNativeLabel') : 'VLAN')}
                  ${_isTrunk?`<div class="prop-group">
                    <label style="display:flex;align-items:center;gap:5px">${t('cable.trunkVlans')}
                      <span style="font-size:var(--fs-md);color:var(--text-muted)">${t('pnl.dev.egVlanRange')}</span></label>
                    <input type="text" value="${escapeHTML(_tvStr)}" placeholder="1,10,20,100"
                           style="width:100%"
                           data-change="port-trunk-vlans" data-pid="${pid}" data-blur="port-trunk-vlans">
                    <div style="font-size:var(--fs-md);color:var(--text-muted);margin-top:3px">
                      ${_fromSnmp?`<span style="color:#5ba3f5"><i class="fas fa-satellite-dish" style="font-size:var(--fs-2xs);margin-right:3px"></i>SNMP</span> · `:''}${t('cable.vlansConfigured',{n:_tvArr.length})} · ${t('port.trunkPropNote')}
                    </div>
                  </div>`:''}${_vlanSectionClose()}`;
            })()}
            ${(()=>{
                // Il pulsante «Aggiungi a LAG» di un switchport attivo sta in CIMA (v. _lagAddButtonHtml);
                // qui resta solo il passivo.
                const portNode2=getNodeByPortId(pid);
                if(portNode2&&TYPES[portNode2.type]?.isActive) return '';
                // Dispositivo passivo: info LAG traversal se presente.
                const info=getPassivePortLagInfo(pid);
                if(!info) return '';
                return `<div style="border-top:1px solid var(--panel-border);margin-top:8px;padding-top:7px;font-size:var(--fs-2xs);color:var(--text-muted)">
                  <span style="color:var(--accent);margin-right:5px">🔗</span>
                  ${t('pnl.dev.path')} <strong style="color:var(--accent)">${escapeHTML(info.gname)}</strong> · ${escapeHTML(info.nodeName)}
                </div>`;
            })()}`;
        // I MAC visti sulla porta vengono ora elencati interamente dentro il
        // blocco "Segmento L2 condiviso" (non piu' duplicati in due box adiacenti).
        // In fondo, dopo tutto il resto: «Lettura dal vivo» (traffico, errori, stato) e' una misura, non una proprieta'.
        panel.innerHTML += _sharedSegmentHtml(pid,'props') + (_passiveConduit ? '' : portLiveHtml(pid, portNode, pi, _propsSectionIsOpen('port-live')));
        _enableManualValueInProps(panel);
        bindPortLive(panel);   // la card dal vivo (se c'e'): lettura automatica quando e' aperta
}

// Chiamato dal dispatcher renderProps() (app-properties.js, classic);
// _portInheritedLinkData è esercitato direttamente dallo smoke.
expose({ _renderPortProps, _portInheritedLinkData });

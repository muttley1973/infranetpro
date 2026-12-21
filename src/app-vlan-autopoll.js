// ============================================================
// VLAN, AUTO-POLL e LINK MODE FRONTEND
// Palette colori VLAN, propagazione a grafo, auto-poll SNMP, gestione VLAN/IPAM,
// link color, mode access/trunk, VLAN voce/guest. Migrato a modulo ESM (src/) —
// globali legacy via win.*, t (i18n) dal ponte.
// I typeof-guard per funzioni di QUESTO modulo restano bare (module-local).
// ============================================================
import { win, expose, t } from './_bridge.js';
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { escapeHTML, isValidVlanId } from './app-util.js';
import { nodeById, markDirty, getNodeByPortId, getPortNodeId, pushHistory, renderCables, _showToast, _promoteLinkToManual, _vlanRecord, _ensureIpamState } from './app.js';   // ritiro ponte: funzioni del nucleo (ex win.*)
import { primaryPrefixForVlan, upsertPrefix, removePrefix, prefixKey, migrateIpam, prefixesForVlan, prefixesOf, findPrefix, parseNetworkList } from '../lib/ipam-model.js';   // la subnet è un prefisso, non un campo della VLAN
import { renderProps } from './app-properties.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderAll } from './app-render-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { forgetFromRead } from '../lib/field-provenance.js';   // la regola: scrivere a mano toglie la provenienza «copiato dalla lettura»
import { automationSummary } from './app-automation.js';   // lo stato del giro sul server, per il controllo unico della barra
import { showConfirm } from './app-core.js';   // modale di conferma dell'app (non il confirm() nativo)
import { TYPES, isVlanAware, bridgesOwnPorts, _ensureNodeSpec } from './app-types.js';   // ritiro ponte fase 1: catalogo tipi (ex TYPES)
import { _isLeafEndpoint } from './app-autolink.js';   // ritiro ponte: funzioni nucleo/tipi/autolink (ex win.*)
import { _renderTopoLegend } from './app-topology-overlay.js';   // ritiro ponte: funzioni topo/discovery/vlan/snmp (ex win.*)
import { _getLinkVlan, _vlanLabel } from './app-popup.js';   // ritiro ponte: funzioni disc/props/vlan/hv (ex win.*)
import { _invalidateLinkColor } from './app-link-color.js';   // le cache del colore-cavo si rifanno a ogni propagazione
import { vlanPaletteColor } from '../lib/link-vlan-color.js';   // la tavolozza delle VLAN, la stessa dell'import DCIM
import { authoritativeVlan } from '../lib/vlan-authority.js';   // chi ha TITOLO per dire la VLAN: unica definizione, condivisa col colore del cavo
import { containerDeclarationFor } from '../lib/ipam-audit.js';   // che cosa salvare quando dichiari un contenitore: la regola sta con l'audit che la legge
import { effLinkVlans, carriedVlans, parseVlanList, vlanRanges } from '../lib/vlan-trunk.js';   // il motore PURO del trunk, per import invece che da window: un modulo importato o c'è o il bundle non parte, e sparisce il ripiego «se il motore non c'è rispondo io»
import { _deviceAccessVlanPid } from './app-properties-node-devices.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { applyUiColors } from './app-search-zoom-rack.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { registerClickActions, registerChangeActions } from './app-delegation.js';   // ASSE B: modale «Membership VLAN» + popover Automazioni + modale VLAN voce via event delegation
import { automationMenuHtml, automationMenuModel, automationRunHtml, automationAlertHtml } from './app-automation.js';   // la sezione «Giro sul server» del popover (ciclo benigno: solo a runtime)
import { effAutoConfig, MONITOR_INTERVALS, fmtMonitorInterval } from '../lib/auto-monitor.js';   // config PURA del monitoraggio automatico unificato (schema nuovo + migrazione legacy + etichette)

// Lo scheduler del monitoraggio automatico (poll leggero + Verifica completa, unificati)
// vive in app-drift.js (_startAutoMonitor/_autoMonitorTick); qui restano solo la UI del
// popover e il badge, che legge il prossimo giro da store._autoMonitorNextAt.

/** Aggiunge la VLAN alla palette colori se non già presente. */
export function _ensureVlanColor(vid){
    if(vid>1&&!store.state.vlanColors[vid])
        store.state.vlanColors[vid]=vlanPaletteColor(vid);
}

// ============================================================
// AUTO-POLL SNMP
// ============================================================

// Autosave (debounce-on-dirty): il motore vive in app-history.js (_scheduleAutosave,
// chiamato da markDirty). Qui solo il toggle del popover Automazioni. Default OFF.
function setAutosave(enabled){
    if(!store.state.autoPoll) store.state.autoPoll={enabled:false,interval:5};
    store.state.autoPoll.autosave = !!enabled;
    markDirty();
    refreshProjectRules();
}

// Fotografia (riga di timeline) a ogni Verifica — default ON. Controlla se
// runDriftCheck registra lo storico leggero (app-drift._appendVerifyTimeline).
function setSnapshotOnVerify(enabled){
    if(!store.state.autoPoll) store.state.autoPoll={enabled:false,interval:5};
    store.state.autoPoll.snapshotOnVerify = !!enabled;
    markDirty();
    refreshProjectRules();
}

// Le REGOLE DEL PROGETTO (rinnovo IP, salvataggio automatico, fotografia a ogni Verifica): scrivono nel documento senza chiedere,
// quindi stanno fra le PROPRIETA' del progetto — sono del progetto, non di un giro. Il menu delle automazioni dice QUANDO parte un giro.
// Le righe restano quelle di prima: stesse azioni (`data-change`) registrate qui sotto e in app-drift.js.
function _projectRules(){
    const st=store.state||{}, ap=st.autoPoll||{};
    return [
        {on:!!st.autoIpRenew,                 act:'autopoll-ip-renew',  label:t('autom.ipRenew'),      chip:t('autom.chipIp'),   desc:t('autom.ipRenewDesc')},
        {on:!!ap.autosave,                    act:'autosave-toggle',    label:t('autom.autosave'),     chip:t('autom.chipSave'), desc:t('autom.autosaveDesc')},   // autosave: default OFF
        {on:!(ap.snapshotOnVerify===false),   act:'snapshot-on-verify', label:t('autom.snapOnVerify'), chip:t('autom.chipSnap'), desc:t('autom.snapOnVerifyDesc')}   // fotografia: default ON
    ];
}
export function projectRulesHtml(open){
    const rules=_projectRules();
    const on=rules.filter(r=>r.on).map(r=>r.chip);
    const dl=Array.isArray(store._dhcpLeases)?store._dhcpLeases:[];   // lease DHCP transitori in memoria
    return `<details class="props-collapsible props-primary" ${open?'open':''} data-toggle="props-section" data-section="floor-rules">
        <summary class="props-collapsible-head"><span><i class="fas fa-list-check"></i> ${escapeHTML(t('autom.rulesTitle'))}</span><span class="props-collapsible-preview">${escapeHTML(on.length?on.join(' · '):t('autom.rulesNone'))}</span><i class="fas fa-chevron-down props-collapsible-chevron"></i></summary>
        <div class="props-collapsible-body">
          <div class="rules-hint">${escapeHTML(t('autom.rulesHint'))}</div>
          ${rules.map(r=>`<div class="rules-row">
            <span class="rules-lb"><b>${escapeHTML(r.label)}</b><small>${escapeHTML(r.desc)}</small></span>
            <label class="toggle-sw"><input type="checkbox" ${r.on?'checked':''} data-change="${escapeHTML(r.act)}" aria-label="${escapeHTML(r.label)}"><span class="toggle-track"></span></label>
          </div>`).join('')}
          <div class="rules-row">
            <span class="rules-lb"><b>${escapeHTML(t('dhcp.title'))}</b><small>${escapeHTML(dl.length ? t('dhcp.inMemory',{n:dl.length}) : t('dhcp.none'))}</small></span>
            <button class="toolbar-btn" data-act="dhcp-open" data-tip="${escapeHTML(t('dhcp.loadDesc'))}"><i class="fas fa-folder-open"></i> ${escapeHTML(t('dhcp.load'))}</button>
          </div>
        </div>
      </details>`;
}
/** Dopo un cambio di regola: il pannello del progetto e il popover dicono la stessa cosa. */
export function refreshProjectRules(){
    renderAutomationMenu();
    if(typeof renderProps === 'function') renderProps();
}

// ── Popover "Automazioni rete" ───────────────────────────────────────
// Raccoglie i due interruttori di automazione (auto-poll SNMP + rinnovo IP
// DHCP), prima sepolti nei collassabili di Proprietà planimetria, in un unico
// menu in header accanto all'area di stato. Il badge auto-poll lo apre.
// ASSE B: export per registrare l'azione «Sincronizza ora» in app-snmp.js (owner di
// pollAllSNMP; app-snmp gia' importa questo modulo → nessun nuovo ciclo di import).
export function toggleAutomationMenu(){
    const d=document.getElementById('automation-dropdown');
    if(!d) return;
    if(d.style.display==='none' || !d.style.display){ renderAutomationMenu(); d.style.display='block'; }
    else d.style.display='none';
}
/** Ricostruisce il contenuto del popover dallo stato corrente. */
export function renderAutomationMenu(){
    const d=document.getElementById('automation-dropdown');
    if(!d) return;
    const st=store.state;
    const ap=st.autoPoll||{};
    const cfg=effAutoConfig(ap);   // {enabled, interval, depth} — schema nuovo o migrato dai legacy
    const ivls=(cfg.depth==='full')?MONITOR_INTERVALS.full:MONITOR_INTERVALS.light;   // intervalli adattivi alla profondità
    const srv=automationMenuModel();   // null se la parte «server» non c'è (nessun permesso, dati non ancora arrivati)
    const nOn=(cfg.enabled?1:0)+((srv&&srv.enabled)?1:0);
    const stOn=nOn>0||!!(srv&&srv.running);
    const stTxt=(srv&&srv.running)?t('autom.st.running'):nOn===0?t('autom.st.none'):nOn===1?t('autom.st.one'):t('autom.st.many',{n:nOn});
    d.innerHTML = `
      <div class="autom-wrap">
        <div class="autom-top">
          <span class="autom-top-t"><i class="fas fa-clock" aria-hidden="true"></i>${escapeHTML(t('autom.popTitle'))}</span>
          <span class="autom-st${stOn?' is-on':''}">${escapeHTML(stTxt)}</span>
        </div>
        ${automationAlertHtml()}
        <div class="autom-actions">
          <button class="toolbar-btn autom-act" data-act="automation-sync-now" data-tip="${escapeHTML(t('autom.syncNowTip'))}"><i class="fas fa-rotate"></i><span>${escapeHTML(t('autom.syncNowBtn'))}</span></button>
          ${automationRunHtml()}
        </div>
        <div class="autom-lbl">${escapeHTML(t('autom.progHd'))}</div>
        <div class="autom-card${cfg.enabled?' is-on':''}">
          <div class="autom-card-hd">
            <span class="autom-ico"><i class="fas fa-satellite-dish" aria-hidden="true"></i></span>
            <span class="autom-card-tx" data-tip="${escapeHTML(t('autom.syncNowTip'))}"><b>${escapeHTML(t('autom.monitor'))}</b><span>${escapeHTML(t('autom.monitorWhere'))}</span></span>
            <label class="toggle-sw" data-tip="${escapeHTML(t('autom.monitorTip'))}">
              <input type="checkbox" ${cfg.enabled?'checked':''} data-change="automonitor-toggle" aria-label="${escapeHTML(t('autom.monitor'))}">
              <span class="toggle-track"></span>
            </label>
          </div>
          <div class="autom-more">
            <div class="autom-seg">
              <button class="toolbar-btn autom-pill${cfg.depth==='light'?' primary':''}" data-act="automonitor-depth" data-depth="light">${escapeHTML(t('autom.depthLight'))}</button>
              <button class="toolbar-btn autom-pill${cfg.depth==='full'?' primary':''}" data-act="automonitor-depth" data-depth="full">${escapeHTML(t('autom.depthFull'))}</button>
            </div>
            <div class="autom-pills">
              <span class="autom-every">${escapeHTML(t('autom.every'))}</span>
              ${ivls.map(m=>`<button class="toolbar-btn autom-pill${cfg.interval===m?' primary':''}" data-act="automonitor-interval" data-interval="${m}">${fmtMonitorInterval(m)}</button>`).join('')}
            </div>
            <div class="autom-desc">${escapeHTML(cfg.depth==='full'?t('autom.depthFullDesc'):t('autom.depthLightDesc'))}</div>
          </div>
        </div>
        ${automationMenuHtml()}
      </div>`;
}

// IL controllo delle automazioni nella zona di stato (#autopoll-badge): uno solo, al posto del chip «Auto 29s» e del bottone «Automazioni».
// Dice COSA sta girando con l'icona del tipo di giro e QUANDO con il tempo al prossimo:
//   leggero ⟶ onda · completo ⟶ torre radio · server ⟶ server · niente ⟶ solo ⟳ (grigio).
//   in corso ⟶ l'icona del tipo gira, senza numero · proposte da approvare / giro fallito ⟶ ambra, col numero.
// Piu' tipi accesi: le icone (al piu' due) e il tempo del giro piu' vicino; il dettaglio sta nel suggerimento e nel menu.
// ⚠️ L'header ha un budget di larghezza tarato al pixel: niente parola «Auto», e un giro in corso non e' mai piu' largo di uno a riposo.
const _AUTOCTL_ICON = { light: 'fa-wave-square', full: 'fa-tower-broadcast', server: 'fa-server' };
const _autoClock = (ms) => { try { return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); } catch (_) { return ''; } };
const _autoIn = (ms) => { const d = Math.max(0, ms - Date.now()); const m = Math.floor(d / 60000), s = Math.floor((d % 60000) / 1000); return m > 0 ? m + 'm' : s + 's'; };

export function _updateAutoPollBadge(){
    const badge=document.getElementById('autopoll-badge'); if(!badge) return;
    const tt = (k, v) => (typeof t === 'function' ? t(k, v) : k);
    const cfg=effAutoConfig(store.state.autoPoll);
    const nextAt=store._autoMonitorNextAt||0;
    const bKind = cfg.depth === 'light' ? 'light' : 'full';
    const bOn = !!(cfg.enabled && nextAt);
    const srv = automationSummary();
    const sOn = !!(srv && srv.on);
    badge.style.display = 'inline-flex';
    const set = (cls, iconHtml, text, tip) => {
        badge.className = 'status-chip ' + cls;
        badge.innerHTML = iconHtml + (text ? ' <span class="autoctl-t">' + escapeHTML(text) + '</span>' : '');
        badge.setAttribute('data-tip', tip);
        badge.setAttribute('aria-label', tip);
    };
    const lines = [];
    if(bOn) lines.push(tt(bKind === 'light' ? 'autoctl.light' : 'autoctl.full') + ' · ' + (store._autoMonitorRunning ? tt('autopoll.titleRunning') : tt('autoctl.nextIn', { when: _autoIn(nextAt) })));
    if(sOn) lines.push(tt('autoctl.server') + ' · ' + (srv.running ? tt('autoctl.running') : (srv.nextAt ? tt('autoctl.nextAt', { when: _autoClock(srv.nextAt) }) : tt('autoctl.waiting'))));
    const open = tt('autoctl.open');
    // 1) qualcosa chiede una decisione: ambra, col numero (le proposte) o col punto esclamativo (un giro non riuscito)
    if(srv && (srv.proposals > 0 || srv.attention)){
        const n = srv.proposals > 0 ? String(srv.proposals) : '!';
        const why = srv.proposals > 0 ? tt('autoctl.proposals', { n: srv.proposals }) : tt('autoctl.failed');
        set('s-warn', '<i class="fas ' + _AUTOCTL_ICON.server + '"></i>', n, [why].concat(lines, [open]).join('\n'));
        return;
    }
    // 2) un giro in corso: l'icona del suo tipo gira, senza numero
    if(store._autoMonitorRunning && bOn){
        set('s-ok', '<i class="fas ' + _AUTOCTL_ICON[bKind] + ' fa-spin"></i>', '', lines.concat([open]).join('\n'));
        return;
    }
    if(srv && srv.running){
        set('s-ok', '<i class="fas ' + _AUTOCTL_ICON.server + ' fa-spin"></i>', '', lines.concat([open]).join('\n'));
        return;
    }
    // 3) niente acceso: la sola icona ⟳, grigia
    if(!bOn && !sOn){
        set('s-off', '<i class="fas fa-clock"></i>', '', tt('autoctl.idle') + '\n' + open);
        return;
    }
    // 4) uno o due tipi accesi: le icone e il tempo del giro piu' vicino
    const times = [];
    if(bOn) times.push({ at: nextAt, text: _autoIn(nextAt) });
    if(sOn && srv.nextAt) times.push({ at: srv.nextAt, text: _autoClock(srv.nextAt) });
    times.sort((x, y) => x.at - y.at);
    const icons = (bOn ? '<i class="fas ' + _AUTOCTL_ICON[bKind] + '"></i>' : '') + (sOn ? '<i class="fas ' + _AUTOCTL_ICON.server + '"></i>' : '');
    set('s-ok', icons, times.length ? times[0].text : '', lines.concat([open]).join('\n'));
}
document.addEventListener('inp:automation-changed', () => { try { _updateAutoPollBadge(); } catch (_) { /* pagina non pronta */ } });

/**
 * BFS sui link: propaga la VLAN dai port "autorevoli" (SNMP o override manuale)
 * verso tutti i port fisicamente collegati in catena.
 * Salva il risultato in pi.vlanProp (non sovrascrive vlanOvr né vlan SNMP).
 * Replica il comportamento reale: access-port switch → patch panel → wall port → AP.
 */
// Grafo di adiacenza porta→[porte connesse]. Oltre ai link, aggiunge il PONTE
// INTERNO dei passanti "a device" (media converter: fibra↔rame): le 2 porte
// IN/OUT sono trasparenti a L1 → VLAN nativa e trunk le attraversano. Usato sia
// dal motore (propagateVlans) sia dall'ancora-run (_runActiveAnchor) → identici.
function _buildPortAdjacency(){
    const adj={};
    const edge=(a,b)=>{ (adj[a]||(adj[a]=[])).push(b); };
    store.state.links.forEach(l=>{ edge(l.src,l.dst); edge(l.dst,l.src); });
    store.state.nodes.forEach(n=>{
        const d=TYPES[n.type]; if(!d) return;
        // Il media converter (`passThrough:'device'`) e lo switch dichiarato NON
        // GESTITO: dentro sono un dominio solo, quindi il frame passa da una presa
        // a tutte le altre. Senza questo la VLAN moriva sulla porta di uplink e le
        // prese dall'altro lato non sapevano in che VLAN fossero.
        if(!bridgesOwnPorts(n)) return;
        const pc = n.ports!==undefined ? n.ports : d.ports;
        const first=`${n.id}-1`;
        for(let i=2;i<=pc;i++){ const p=`${n.id}-${i}`; edge(first,p); edge(p,first); }
    });
    return adj;
}

export function propagateVlans(){
    // Gli indici del colore-cavo (sotto-interfacce, cavi per nodo, VLAN dell'IP)
    // dipendono dalle stesse cose che qui cambiano: si rifanno insieme, cosi' non
    // esiste un secondo contratto di invalidazione da tenere allineato a mano.
    if(typeof _invalidateLinkColor==='function') _invalidateLinkColor();

    // 1. Grafo di adiacenza porta→[porte connesse] (+ ponte interno media conv.)
    const adj=_buildPortAdjacency();

    // 2. Azzera propagazioni precedenti (nativa + trunk-membership di run)
    Object.values(store.state.ports).forEach(p=>{ delete p.vlanProp; delete p.trunkProp; delete p.isTrunkProp; });

    const _active = pid => !!TYPES[getNodeByPortId(pid)?.type]?.isActive;

    // ⭐ La VLAN che una porta dichiara CON TITOLO. Una definizione sola, la
    // stessa che usa il colore del cavo (`lib/vlan-authority.js`): essere un
    // apparato ATTIVO non basta, bisogna COMMUTARE VLAN. Un apparato il cui
    // mondo VLAN e' `[1]` sta dicendo «sono untagged» — se quel «1» entrasse
    // qui come seme attraverserebbe il cavo come `vlanProp` e tornerebbe a
    // vincere un gradino piu' in basso: la stessa affermazione, riciclata.
    const _titolo = (n, pi) => authoritativeVlan({
        active: isVlanAware(n),
        deviceVlans: n?.integration?.vlans || [],
        vlanOvr: pi?.vlanOvr,
        vlan: pi?.vlan,
    });

    // BFS riutilizzabile. Regola: un dispositivo ATTIVO (switch/router) è
    // AUTOREVOLE per la VLAN e blocca la sovrascrittura; una porta PASSIVA
    // (patch panel, presa a muro, AP) non ha VLAN propria → riceve SEMPRE la
    // VLAN propagata dallo switch a monte, anche se ha un override manuale.
    function bfs(queue){
        const visited=new Set(queue.map(s=>s.pid));
        let head=0;
        while(head<queue.length){
            const {pid,vlan,titolato}=queue[head++];
            (adj[pid]||[]).forEach(npid=>{
                if(visited.has(npid)) return;
                visited.add(npid);
                if(!store.state.ports[npid]) store.state.ports[npid]={};
                const npi=store.state.ports[npid];
                // Autorevole = dichiara una VLAN CON TITOLO: blocca la
                // sovrascrittura e comanda da li' in poi.
                const nAuth = _titolo(getNodeByPortId(npid), npi);
                // ⭐ Chi RICEVE conta quanto ciò che si propaga. Una porta PASSIVA
                // (patch panel, presa, AP) non ha VLAN propria: eredita sempre,
                // anche un «untagged» — su una rete piatta è l'unica VLAN che c'è.
                // Una porta ATTIVA eredita solo un valore CON TITOLO: altrimenti
                // l'affermazione di chi non commuta attraversa il cavo, si
                // deposita come «propagata» sullo switch di fronte e torna a
                // vincere un gradino più in basso — la stessa cosa, riciclata.
                const nActive=_active(npid);
                if(nAuth==null && (!nActive || titolato)) npi.vlanProp=vlan;
                queue.push({pid:npid, vlan: nAuth!=null ? nAuth : vlan, titolato: nAuth!=null ? true : titolato});
            });
        }
    }

    // 3a. Pass 1 — seed FORTI: porte di dispositivi ATTIVI (override > vlan SNMP).
    //     Lo switch comanda l'intera catena a valle: patch panel → presa → AP.
    const strong=[];
    store.state.nodes.forEach(n=>{
        // Semina solo chi CLASSIFICA le VLAN. Uno switch non gestito non ha una
        // VLAN propria da seminare: se il documento gliene ha lasciata una addosso
        // (un import, una lettura vecchia), quella non deve comandare la catena —
        // la VLAN gliela porta il cavo che lo alimenta.
        const def=TYPES[n.type]; if(!def||!isVlanAware(n)) return;
        const pc=n.ports!==undefined?n.ports:def.ports;
        for(let i=1;i<=pc;i++){
            const pid=`${n.id}-${i}`;
            const pi=store.state.ports[pid]||{};
            const auth = _titolo(n, pi);
            if(auth!=null){ strong.push({pid, vlan:auth, titolato:true}); continue; }
            // Senza titolo il valore non sparisce: viaggia come «untagged», e lo
            // riceveranno solo le porte passive a valle (vedi bfs). È la rete
            // piatta — un apparato che conosce solo la VLAN 1 — dove quel numero
            // resta l'unica VLAN esistente, ma non ha titolo per contraddire una
            // rete DICHIARATA sull'apparato di fronte.
            const untagged = parseInt(pi.vlan, 10);
            if(untagged>=1 && untagged<=4094) strong.push({pid, vlan:untagged, titolato:false});
        }
    });
    // Seed FORTI dalle ASSOCIAZIONI wireless, BSS-aware. Una radio AP trasmette
    // PIÙ SSID (è un trunk di BSS), quindi non si semina la radio: per ogni link
    // wireless si risolve il BSS scelto (`link.bss`) sul lato SERVENTE (la radio che
    // ha SSID) e si semina la sua VLAN sul lato CLIENT (la stazione). Il client
    // eredita così la VLAN del suo SSID, come un endpoint access via cavo.
    if(typeof win.ssidById==='function' && typeof win.parseRadioPid==='function' && typeof win.apSsidList==='function'){
        for(const l of (store.state.links||[])){
            if(!l || !l.wireless) continue;
            const ends=[l.src, l.dst];
            // Lato SERVENTE = il NODO che distribuisce SSID (win.apSsidList non vuota, su una
            // QUALSIASI sua radio), non solo la radio fisicamente linkata: un client
            // agganciato a una radio "nuda" dell'AP eredita comunque la VLAN dell'SSID.
            let sn=null, servingPid=null;
            for(const pid of ends){
                const rp=win.parseRadioPid(pid); if(!rp) continue;
                const n=nodeById(rp.nodeId); if(!n) continue;
                if(win.apSsidList(n).length){ sn=n; servingPid=pid; break; }
            }
            if(!sn) continue;
            const clientPid=(ends[0]===servingPid)?ends[1]:ends[0];
            // BSS scelto sul link; fallback al primo SSID del NODO servente (qualsiasi radio).
            let bss = (l.bss!=null) ? win.ssidById(sn, l.bss) : null;
            if(!bss){ const pool=win.apSsidList(sn); if(pool.length) bss=win.ssidById(sn, pool[0].id); }
            const v=bss?parseInt(bss.vlan,10):NaN;
            if(v>=1 && v<=4094){
                // Il client È l'endpoint dell'associazione: la VLAN del BSS si applica
                // direttamente a lui (bfs imposta solo i vicini, non il seme). Un client
                // ATTIVO con VLAN propria non viene sovrascritto. Poi entra nel BFS come
                // seme, così propaga a valle se fa da bridge.
                if(!(typeof _active==='function' && _active(clientPid))){
                    store.state.ports[clientPid]=store.state.ports[clientPid]||{};
                    store.state.ports[clientPid].vlanProp=v;
                }
                // La VLAN di un SSID è DICHIARATA sull'AP: ha titolo quanto la
                // misura di chi commuta, e può governare porte attive a valle.
                strong.push({ pid: clientPid, vlan: v, titolato: true });
            }
        }
    }
    bfs(strong);

    // 3b. Pass 2 — seed DEBOLI: override manuale su porte PASSIVE, valido SOLO
    //     per catene non già governate da un dispositivo attivo (vlanProp assente).
    const weak=[];
    for(const [pid,pi] of Object.entries(store.state.ports)){
        if(_active(pid)) continue;
        if(pi.vlanOvr!=null && pi.vlanProp==null) weak.push({pid,vlan:pi.vlanOvr,titolato:true});
    }
    bfs(weak);

    // 4. Trunk-membership di RUN: un trunk è una proprietà dell'INTERFACCIA
    //    attiva (switchport), non del singolo cavo. I passanti L1 (patch panel,
    //    presa a muro, media converter) trasportano la membership in modo
    //    trasparente → l'intera tratta switch→patch→presa→device riflette il
    //    trunk dell'interfaccia, esattamente come una rete reale.
    _propagateTrunkMembership(adj);

    // 5. Auto-registra tutte le VLAN risultanti nella palette colori
    Object.values(store.state.ports).forEach(p=>{
        const vid=p.vlanProp??p.vlanOvr??p.vlan;
        if(vid) _ensureVlanColor(vid);
        if(Array.isArray(p.trunkProp)) p.trunkProp.forEach(v=>{ if(v>1) _ensureVlanColor(v); });
    });
}

// Un PASSANTE L1 (conduit): patch panel, presa a muro, media converter. È
// passivo e attraversabile (passThrough) → non termina un trunk, lo trasporta.
// NB: il VoIP è passThrough ma NON passivo (tagga la voce e passa i dati al PC)
// → è un endpoint che ORIGINA membership, non un conduit trasparente.
function _isVlanConduit(pid){
    const d = TYPES[getNodeByPortId(pid)?.type];
    return !!(d && d.isPassive && d.passThrough);
}

// Trunk EFFETTIVO di un'interfaccia (manual-first): il `mode` manuale VINCE
// (access/trunk), altrimenti vale il trunk rilevato da SNMP (`isTrunk`). Unico
// punto di verità usato da UI (pannello porta), toggle e motore: così una porta
// vista trunk dallo SNMP appare e si comporta da trunk anche senza mode manuale.
export function _portEffTrunk(pi){
    pi = pi || {};
    if(pi.mode==='trunk') return true;
    if(pi.mode==='access') return false;   // override manuale ad access vince sullo SNMP
    // Dichiarata L3: non commuta, quindi non è un trunk — e la misura SNMP non può
    // riaprire la questione. Senza questa riga una porta messa in L3 su cui il poll
    // aveva visto un trunk (`isTrunk`) sarebbe uscita trunk lo stesso, cioè la
    // dichiarazione sarebbe valsa per il colore del cavo e non per la modalità.
    if(pi.mode==='routed') return false;
    return !!pi.isTrunk;
}

// "Seme" di trunk di una porta ATTIVA: l'interfaccia è effettivamente in trunk
// (mode manuale o isTrunk da SNMP). Ritorna { vlans:[…] } anche con lista vuota
// (un trunk senza VLAN elencate resta un trunk: trasporta almeno la nativa).
function _portTrunkSeed(pid){
    const pi = store.state.ports[pid] || {};
    return _portEffTrunk(pi) ? { vlans: _parseTrunkVlans(pi.trunkVlans||[]) } : null;
}

// Propaga la trunk-membership lungo i SOLI passanti L1, seminata dalle
// interfacce attive in trunk e dalle VLAN trasportate dai device (SSID radio,
// voce VoIP). Scrive su ogni porta-passante: trunkProp (set VLAN) e, per i trunk
// veri d'interfaccia, isTrunkProp (flag che forza il trunk anche con sola nativa).
function _propagateTrunkMembership(adj){
    const seeds = []; // { pid, vlans:[…], flag:bool }
    // a) interfacce attive in trunk (manuale o SNMP) — flag = trunk forzato
    for(const pid of Object.keys(store.state.ports)){
        const s = _portTrunkSeed(pid);
        if(s) seeds.push({ pid, vlans:s.vlans, flag:true });
    }
    // b) VLAN trasportate dai device (radio/voce) sulle loro porte dati: la
    //    membership sale lungo il run verso lo switch (no flag: è trunk solo se
    //    l'unione supera la nativa, deciso da effLinkVlans a valle).
    store.state.nodes.forEach(n=>{
        const cv = carriedVlans(n);
        if(!cv.length) return;
        const def = TYPES[n.type]; if(!def) return;
        const pc = n.ports!==undefined ? n.ports : def.ports;
        for(let i=1;i<=pc;i++) seeds.push({ pid:`${n.id}-${i}`, vlans:cv, flag:false });
    });
    if(!seeds.length) return;

    const _add = (pid, vlans, flag) => {
        if(!store.state.ports[pid]) store.state.ports[pid] = {};
        const cur = store.state.ports[pid].trunkProp || [];
        store.state.ports[pid].trunkProp = Array.from(new Set(cur.concat(vlans))).sort((a,b)=>a-b);
        if(flag) store.state.ports[pid].isTrunkProp = true;
    };
    // BFS dai vicini PASSANTI di ogni seme; si ferma al primo device non-passante
    // (attivo o foglia): quel segmento è trunk, ma oltre il device non si propaga.
    for(const seed of seeds){
        const visited = new Set([seed.pid]);
        const queue = [];
        (adj[seed.pid]||[]).forEach(npid=>{
            if(visited.has(npid) || !_isVlanConduit(npid)) return;
            visited.add(npid); _add(npid, seed.vlans, seed.flag); queue.push(npid);
        });
        let head=0;
        while(head<queue.length){
            const cur = queue[head++];
            (adj[cur]||[]).forEach(npid=>{
                if(visited.has(npid)) return;
                visited.add(npid);
                if(_isVlanConduit(npid)){ _add(npid, seed.vlans, seed.flag); queue.push(npid); }
            });
        }
    }
}

// Porta ATTIVA (switchport) a monte/valle del RUN che contiene questo link,
// attraversata la catena di passanti L1. È l'ancora del trunk: la modalità
// access/trunk vive lì (come una rete reale), non sul singolo cavo. null se il
// run non tocca alcuna interfaccia attiva (catena di soli passivi/foglie).
export function _runActiveAnchor(link){
    if(!link) return null;
    const _isActive = pid => !!TYPES[getNodeByPortId(pid)?.type]?.isActive;
    if(_isActive(link.src)) return link.src;
    if(_isActive(link.dst)) return link.dst;
    const adj=_buildPortAdjacency();
    const visited = new Set([link.src, link.dst]);
    const queue = [link.src, link.dst].filter(_isVlanConduit);
    let head=0;
    while(head<queue.length){
        const cur = queue[head++];
        for(const npid of (adj[cur]||[])){
            if(visited.has(npid)) continue;
            visited.add(npid);
            if(_isActive(npid)) return npid;
            if(_isVlanConduit(npid)) queue.push(npid);
        }
    }
    return null;
}

/** VLAN effettiva di una porta per la VISUALIZZAZIONE (LED, popup, tabella).
 *  Porta ATTIVA (switch/router): override manuale > vlan SNMP > propagata.
 *  Porta PASSIVA (patch panel, presa, AP): la VLAN propagata dallo switch a
 *  monte ha priorità sull'override locale — un patch panel non ha VLAN propria. */
export function _effPortVlan(pid){
    const pi=store.state.ports[pid]||{};
    // Stessa domanda del colore del cavo e della propagazione, stessa risposta:
    // «questo apparato classifica le VLAN?». Se se la componesse per conto suo,
    // il pannello della porta e il cavo direbbero due VLAN diverse.
    const active=isVlanAware(getNodeByPortId(pid));
    // Una VLAN è un NUMERO. Il valore che esce di qui finisce in pannelli, tooltip, colori
    // e cavi: un campo che nel documento fosse una stringa qualunque (un file importato,
    // le API) ci arriverebbe tale e quale — anche come HTML. Chi non è un numero finito
    // non conta come risposta e si passa alla fonte successiva, come per un campo assente.
    const ovr=_vlanNum(pi.vlanOvr), vl=_vlanNum(pi.vlan), prop=_vlanNum(pi.vlanProp);
    if(active) return ovr ?? (vl>=1?vl:undefined) ?? prop ?? _siteNativeVlan();
    return prop ?? ovr ?? (vl>=1?vl:undefined) ?? _siteNativeVlan();
}
function _vlanNum(x){
    const v = (typeof x==='string' && /^\d{1,4}$/.test(x)) ? +x : x;
    return (typeof v==='number' && Number.isFinite(v)) ? v : undefined;
}

// Trunk EFFETTIVO di un link, derivato dalle "VLAN trasportate" dei device agli
// estremi (voce per il VoIP, VLAN-per-SSID per l'AP). Nativa = VLAN access già
// propagata (_getLinkVlan). Le VLAN trasportate da un capo valgono solo se
// l'ALTRO capo NON è un leaf endpoint (salgono verso lo switch, non scendono
// verso il PC). Manual-first: un trunkVlans impostato a mano vince. Logica pura
// in lib/vlan-trunk.js. Ritorna { mode, native, vlans[], carried[], derived }.
export function _getLinkTrunk(l){
    // ⚠️ NIENTE cavo = niente da dire. Il ripiego di prima rispondeva «access,
    // VLAN 1» — un'affermazione precisa su un collegamento CHE NON ESISTE — e a
    // valle nessuno poteva distinguerla da una lettura: il filtro VLAN se la
    // beveva (`[1].includes(1)` → un cavo inesistente entrava nella VLAN 1).
    // Ciò che il cavo porta è ORA vuoto, che è l'unica cosa vera qui; la nativa
    // resta quella di SITO perché è una proprietà del sito, non di questo cavo,
    // e non è un ripiego scritto a mano: la VLAN 1 letterale era una SECONDA
    // definizione del pavimento, che su una sede con nativa 99 diceva 1.
    if(!l) return { mode:'access', native:_siteNativeVlan(), vlans:[], carried:[], derived:true };
    const native = _getLinkVlan(l);
    const srcNode = getNodeByPortId(l.src), dstNode = getNodeByPortId(l.dst);
    const _isLeaf = n => !!(n && typeof _isLeafEndpoint==='function' && _isLeafEndpoint(n.type, n));
    let carried = [];
    if(srcNode && !_isLeaf(dstNode)) carried = carried.concat(carriedVlans(srcNode));
    if(dstNode && !_isLeaf(srcNode)) carried = carried.concat(carriedVlans(dstNode));
    // SNMP: il trunk REALE polled sulla porta (pi.trunkVlans/isTrunk) alimenta il
    // derivato — vale su ENTRAMBI i capi del link fisico (non leaf-gated: è la
    // membership di quel cavo). Manual-first resta: un l.trunkVlans/access a mano
    // vince comunque in effLinkVlans (questo entra solo nel ramo derivato).
    const _sp = store.state.ports[l.src] || {}, _dp = store.state.ports[l.dst] || {};
    // VLAN taggate "viste" su un capo del cavo: interfaccia attiva in trunk
    // (mode manuale o isTrunk SNMP) + trunkProp propagata lungo il run passivo.
    const _portTagged = pi => {
        const arr = [];
        if(_portEffTrunk(pi)) for(const v of _parseTrunkVlans(pi.trunkVlans||[])) arr.push(v);
        if(Array.isArray(pi.trunkProp)) for(const v of pi.trunkProp) arr.push(v);
        return arr;
    };
    carried = carried.concat(_portTagged(_sp), _portTagged(_dp));
    // Trunk forzato (anche con sola nativa): interfaccia in trunk (mode manuale o
    // isTrunk SNMP) o membership trunk propagata lungo il run (isTrunkProp).
    const snmpTrunk = !!(_portEffTrunk(_sp) || _portEffTrunk(_dp) || _sp.isTrunkProp || _dp.isTrunkProp);
    return effLinkVlans({ manualMode:l.mode, manualTrunkVlans:l.trunkVlans, native, carried, snmpTrunk });
}
export function _linkIsTrunk(l){ return _getLinkTrunk(l).mode === 'trunk'; }


// Imposta la VLAN NATIVA (untagged/PVID) di un trunk scrivendo il `vlanOvr` del
// capo ATTIVO del link (switch/router) — la nativa È il PVID di quella porta,
// nessun modello nuovo. Su switch↔switch scrive il capo attivo trovato. Tiene il
// link selezionato (a differenza di setPortField, che deseleziona).
export function setLinkNativeVlan(linkId, val){
    const l = store.state.links.find(x=>x.id===linkId); if(!l) return;
    const _act = pid => !!TYPES[getNodeByPortId(pid)?.type]?.isActive;
    const pid = _act(l.src) ? l.src : (_act(l.dst) ? l.dst : null);
    if(!pid) return;   // nessun capo attivo: la nativa arriva da monte (non editabile qui)
    if(!store.state.ports[pid]) store.state.ports[pid] = {};
    const v = parseInt(val, 10);
    if(v>=1 && v<=4094){ store.state.ports[pid].vlanOvr = v; if(v>1 && typeof _ensureVlanColor==='function') _ensureVlanColor(v); }
    else delete store.state.ports[pid].vlanOvr;
    if(typeof propagateVlans==='function') propagateVlans();
    markDirty(); renderAll(); renderProps();
}

// Imposta la VLAN access di un ENDPOINT floor (pc/iot/printer/webcam/…) dal suo
// pannello, scrivendo il `vlanOvr` della sua interfaccia access — l'unica VLAN
// che il motore rispetta — e MANTENENDO il nodo selezionato (a differenza di
// setPortField, che deseleziona). Vuoto/1/invalido = nessun override (torna alla
// nativa di sito). Manual-first resta: se lo switch a monte propaga una VLAN su
// questo run passivo, _effPortVlan la fa comunque prevalere sull'override locale
// (per questo l'editor compare solo quando NESSUNO a monte la detta).
function setEndpointVlan(nodeId, pid, val){
    const n = (typeof nodeById==='function') ? nodeById(nodeId) : null; if(!n) return;
    if(!pid) pid = (typeof _deviceAccessVlanPid==='function') ? _deviceAccessVlanPid(n) : `${nodeId}-1`;
    if(!store.state.ports[pid]) store.state.ports[pid] = {};
    const v = parseInt(val, 10);
    if(v>=2 && v<=4094){ store.state.ports[pid].vlanOvr = v; if(typeof _ensureVlanColor==='function') _ensureVlanColor(v); }
    else delete store.state.ports[pid].vlanOvr;   // 1/vuoto/invalido = nessuna VLAN dedicata
    if(typeof propagateVlans==='function') propagateVlans();
    markDirty(); renderAll(); renderProps();
}

// VLAN VOCE di un telefono IP, impostata dal pannello PORTA/interfaccia (la voce è
// una proprietà dell'interfaccia: il telefono la tagga sull'uplink). Scrive
// node.voiceVlan e tiene selezionata la porta (renderProps ridisegna il pannello).
function setNodeVoiceVlan(nodeId, val){
    const n = (typeof nodeById==='function') ? nodeById(nodeId) : null; if(!n) return;
    const v = parseInt(val, 10);
    if(v>1 && v<=4094){
        // Fonte CANONICA: node.spec.voiceVlan (come updateN / assegnazione in blocco).
        if(typeof _setVoipVoiceVlan==='function') _setVoipVoiceVlan(n, v);
        else { (n.spec || (n.spec = {})).voiceVlan = v; delete n.voiceVlan; }
        if(typeof _ensureVlanColor==='function') _ensureVlanColor(v);
    } else {
        // 1/vuoto/invalido = nessuna voce dedicata → pulisci entrambe le sedi
        if(n.spec) delete n.spec.voiceVlan;
        delete n.voiceVlan;
    }
    if(typeof propagateVlans==='function') propagateVlans();
    markDirty(); renderAll(); renderProps();
}

// VLAN nativa PREDEFINITA di sito (default 1): sostituisce il magico "1" come
// nativa/untagged quando nessuna porta la specifica. Cambiarla (es. 1→99) sposta
// l'untagged di default ovunque non sia documentato esplicitamente (come il
// "native vlan" di sito su un device reale). Override per-porta/-trunk vincono.
export function _siteNativeVlan(){
    const v = parseInt(store.state && store.state.nativeVlan, 10);
    return (v>=1 && v<=4094) ? v : 1;
}
function setSiteNativeVlan(val){
    const v = parseInt(val, 10);
    if(v>1 && v<=4094){ store.state.nativeVlan = v; if(typeof _ensureVlanColor==='function') _ensureVlanColor(v); }
    else delete store.state.nativeVlan;   // 1 o invalido = default → niente chiave salvata
    if(typeof propagateVlans==='function') propagateVlans();
    markDirty(); renderAll(); renderProps();
}
// Toggle dalla riga VLAN (stile guest/voce): clic su una VLAN la rende nativa di
// sito; ri-clic sulla stessa torna al default (1). Riusa setSiteNativeVlan, quindi
// resta solo un fallback per le porte NON documentate — non tocca PVID SNMP/override.
function toggleSiteNativeVlan(vid){
    const cur = (typeof _siteNativeVlan==='function') ? _siteNativeVlan() : 1;
    setSiteNativeVlan(cur === vid ? 1 : vid);
}

function updateVlanColor(v,c){store.state.vlanColors[v]=c;renderAll();markDirty();}
function updateVlanName(v,name){
    if(!store.state.vlanNames) store.state.vlanNames={};
    const n=name.trim();
    if(n) store.state.vlanNames[v]=n; else delete store.state.vlanNames[v];
    markDirty();
}
// Scrive un campo IPAM di una VLAN. `subnet`/`gateway`/`dns` sono del PREFISSO e
// finiscono in ipam.prefixes[]; `gatewayNodeId` e i metadati DCIM sono della VLAN e
// restano nel suo record. Con una sola subnet per VLAN — ogni progetto scritto fino
// alla 2.8.x — quello che si vede dopo la scrittura è identico a prima.
export function updateVlanIpam(v, field, value){
    const vid = +v;
    const val = String(value||'').trim();
    const st = store.state;
    if(field === 'subnet'){
        const prev = primaryPrefixForVlan(st, vid);
        if(!val){
            if(prev) removePrefix(st, prev.cidr);
        } else if(prev && prefixKey(prev.cidr) !== prefixKey(val)){
            // Rinomina: la riga porta con sé gateway, DNS e quel che è arrivato dal
            // DCIM. Cambiare il CIDR non è cancellare la rete e rifarla.
            const moved = Object.assign({}, prev, { cidr: val });
            removePrefix(st, prev.cidr);
            upsertPrefix(st, moved);
        } else {
            upsertPrefix(st, { cidr: val, vlan: vid, source: (prev && prev.source) || 'manual' });
        }
        // Un gateway o un DNS dichiarati quando la subnet non c'era ancora sono
        // rimasti sul record della VLAN: ora hanno un prefisso a cui attaccarsi.
        // Li sposta la migrazione, che è idempotente — una definizione sola.
        migrateIpam(st);
    } else if(field === 'gateway' || field === 'dns'){
        const row = primaryPrefixForVlan(st, vid);
        if(row){
            upsertPrefix(st, { cidr: row.cidr, [field]: val });
        } else {
            // Nessuna subnet dichiarata: non esiste un prefisso a cui appartenere.
            // Il valore resta sul record della VLAN finché la subnet non arriva.
            const entry = _vlanRecord(vid, true);
            if(val) entry[field] = val; else delete entry[field];
            if(!Object.keys(entry).length) delete _ensureIpamState()[String(vid)];
        }
    } else {
        const entry = _vlanRecord(vid, true);
        if(val) entry[field] = val;
        else delete entry[field];
        if(!Object.keys(entry).length) delete _ensureIpamState()[String(vid)];
    }
    markDirty();
    renderProps();
}
// ── Reti dichiarate (ipam.prefixes[]) ───────────────────────────────────────
// `addDeclaredPrefix` (una rete alla volta) non c'e' piu': `addDeclaredNetworks`
// fa la stessa cosa con una lista di uno, e due funzioni per «dichiara una rete»
// sarebbero due posti dove decidere cosa fare di un doppione, della normalizzazione
// e del passo di storia — destinati a divergere.
//
// Il campo di «Reti»: una lista separata da virgole. Le reti valide entrano in UN
// SOLO passo di storia — un gesto dell'utente, un annulla — e quello che non si
// parsa resta nel campo, in rosso (`store._netsBad`), invece di sparire senza
// dirlo. Un doppione non è un errore: si segnala e basta.
// Una rete NASCE senza VLAN e basta: l'appartenenza si scrive dalla tendina del
// dettaglio, che è l'unico posto dove quel campo si tocca. Un parametro `vid` qui
// sarebbe una seconda strada per la stessa assegnazione.
export function addDeclaredNetworks(raw){
    const { ok, bad } = parseNetworkList(raw);
    const dup = ok.filter(c => findPrefix(store.state, c));
    const fresh = ok.filter(c => !findPrefix(store.state, c));
    if(fresh.length){
        pushHistory();
        for(const cidr of fresh) upsertPrefix(store.state, { cidr, vlan: null, source: 'manual' });
        migrateIpam(store.state);   // un gateway rimasto orfano entra nel prefisso appena nato
        // Una sola rete dichiarata nasce aperta: c'è da compilare gateway e DNS.
        // Dichiarandone parecchie in un colpo, aprirle tutte è rumore.
        if(fresh.length === 1) store._prefixOpen.add(prefixKey(fresh[0]));
        markDirty();
    }
    if(dup.length) _showToast(t('floor.netDup', { cidr: dup.join(', ') }), 'warn');
    store._netsBad = bad.join(', ');
    renderProps();
}

export function removeDeclaredPrefix(key){
    const row = prefixesOf(store.state).find(p => prefixKey(p.cidr) === key);
    if(!row) return;
    pushHistory();
    removePrefix(store.state, row.cidr);
    store._prefixOpen.delete(key);
    markDirty();
    renderProps();
}

// «Questa rete è un CONTENITORE»: esiste per essere suddivisa, non per ospitare
// apparati, e le sue sottoreti non le si sovrappongono — la contengono.
//
// ⚠️ Che cosa si SALVI non si decide qui: l'interruttore mostra la risposta
// (dichiarata o detta dal DCIM), quindi si conserva la differenza rispetto alla
// sorgente — e quella regola vive accanto all'audit che la legge, non in due
// posti che un giorno rispondono diverso (`containerDeclarationFor`).
export function setPrefixContainer(key, checked){
    const row = prefixesOf(store.state).find(p => prefixKey(p.cidr) === key);
    if(!row) return;
    pushHistory();
    upsertPrefix(store.state, { cidr: row.cidr, container: containerDeclarationFor(row, checked) });
    markDirty();
    renderProps();
}

// Un campo di una rete già dichiarata. Cambiare il CIDR è una RINOMINA: la riga
// si porta dietro gateway, DNS e quello che è arrivato dal DCIM.
export function updatePrefixField(key, field, value){
    const row = prefixesOf(store.state).find(p => prefixKey(p.cidr) === key);
    if(!row) return;
    const val = String(value||'').trim();
    if(field === 'cidr'){
        const cidr = (typeof subnetInputToCidr === 'function') ? subnetInputToCidr(val) : val;
        if(!cidr || prefixKey(cidr) === key){ renderProps(); return; }   // vuoto o invariato: nulla da fare
        if(findPrefix(store.state, cidr)){ _showToast(t('floor.netDup', { cidr }), 'warn'); renderProps(); return; }
        pushHistory();
        const moved = Object.assign({}, row, { cidr });
        removePrefix(store.state, row.cidr);
        upsertPrefix(store.state, moved);
        if(store._prefixOpen.delete(key)) store._prefixOpen.add(prefixKey(cidr));
    } else if(field === 'vlan'){
        // Il selettore manda una STRINGA: '' = nessuna VLAN → `null`, mai `0`
        // (`+null === 0`, e «VLAN 0» non esiste). Il resto diventa un numero, così
        // il campo ha la stessa forma di quello scritto dall'import DCIM.
        const vid = val === '' ? null : (Number.isFinite(+val) ? +val : null);
        pushHistory();
        upsertPrefix(store.state, { cidr: row.cidr, vlan: vid });
        if(vid != null && typeof _ensureVlanColor === 'function') _ensureVlanColor(vid);
    } else {
        pushHistory();
        upsertPrefix(store.state, { cidr: row.cidr, [field]: val });
    }
    markDirty();
    renderProps();
}

export function togglePrefixOpen(key){
    if(store._prefixOpen.has(key)) store._prefixOpen.delete(key);
    else store._prefixOpen.add(key);
    renderProps();
}

function deleteVlanColor(v){
    pushHistory();
    delete store.state.vlanColors[v];
    if(store.state.vlanNames) delete store.state.vlanNames[v];
    if(store.state.ipam?.vlans) delete store.state.ipam.vlans[String(v)];
    // Una rete e' un oggetto a parte e la VLAN un suo campo facoltativo: cancellare la VLAN NON cancella le sue reti, restano senza VLAN
    // (cancellare una rete, a sua volta, non tocca la VLAN). Prima le reti se ne andavano con la VLAN.
    for(const p of prefixesForVlan(store.state, +v)) upsertPrefix(store.state, { cidr: p.cidr, vlan: null });
    _forgetVlanRoles(x => x === +v);
    if(store._filterVlan===+v) setVlanFilter(null);
    renderAll(); markDirty();
}

// I ruoli (endpoint, gestione, voce, nativa) stanno in elenchi a parte: vanno via con la VLAN.
function _forgetVlanRoles(gone){
    for(const k of ['guestVlans', 'mgmtVlans', 'voiceVlans']) if(Array.isArray(store.state[k])) store.state[k] = store.state[k].filter(x => !gone(+x));
    if(store.state.nativeVlan != null && gone(+store.state.nativeVlan)) delete store.state.nativeVlan;
}

/** Rimuove tutte le VLAN dalla palette lasciando solo VLAN 1 (default implicito). */
function clearAllVlans(){
    // Avviso prima di cancellare, col modale dell'app (non il confirm() nativo, che
    // era l'unico posto qui a usarlo). La cancellazione vera vive nel callback.
    showConfirm(t('msg.ui.clearVlans'), () => {
        pushHistory();
        store.state.vlanColors = {};
        store.state.vlanNames  = {};
        _forgetVlanRoles(x => x !== 1);
        // Le reti sopravvivono TUTTE: «togli tutte le VLAN» non è «togli tutte le reti». Quelle che avevano una VLAN restano, senza VLAN
        // (come cancellando una VLAN sola); una /30 punto-punto non ne ha mai avuta una.
        store.state.ipam = { vlans:{}, prefixes: prefixesOf(store.state).map(p => Object.assign({}, p, { vlan: null })) };
        if(store._filterVlan && store._filterVlan !== 1) setVlanFilter(null);
        renderAll(); markDirty();
    });
}

// Speculare a clearAllVlans: toglie tutte le RETI (i prefissi) e lascia le VLAN,
// che sono etichette. Con avviso, come «Cancella tutte le VLAN».
export function clearAllNetworks(){
    showConfirm(t('msg.ui.clearNets'), () => {
        pushHistory();
        _ensureIpamState();
        store.state.ipam.prefixes = [];
        if(store._prefixOpen && typeof store._prefixOpen.clear === 'function') store._prefixOpen.clear();
        renderAll(); markDirty();
    });
}

// ---- Filtro VLAN sulla planimetria -----------------------------------------

export function setVlanFilter(vid){
    store._filterVlan = vid;
    if(vid != null) store._nodeFilter = null;   // un filtro alla volta
    // Il chip del filtro e' reso dalla sotto-header (src/app-subbar.js: _vlanFilterEl)
    // a partire da store._filterVlan: renderAll -> renderSubbar lo aggiorna. Niente
    // piu' badge nell'header da sincronizzare a mano.
    renderAll(); renderCables();
}

// Marca/smarca una VLAN come "guest". Classificazione PERSISTENTE (dato di
// progetto, non un filtro di vista): i device visti solo su VLAN guest escono
// dalla categoria "device non documentati" del Drift Report (rumore tipico:
// telefoni/BYOD sulla guest WiFi). Toggle con markDirty come driftIgnore —
// non genera una voce di undo, ma viaggia negli snapshot successivi.
function toggleGuestVlan(vid){
    vid = parseInt(vid, 10);
    if(isNaN(vid)) return;
    if(!Array.isArray(store.state.guestVlans)) store.state.guestVlans = [];
    const i = store.state.guestVlans.indexOf(vid);
    if(i >= 0) store.state.guestVlans.splice(i, 1);
    else store.state.guestVlans.push(vid);
    markDirty();
    if(typeof renderProps === 'function') renderProps();       // pannello VLAN: aggiorna il pulsante
    if(typeof _renderTopoLegend === 'function') _renderTopoLegend(); // barra: aggiorna il tratteggio
}

// ---- VLAN di management (classificazione PERSISTENTE, come guestVlans) -------
// L'OPPOSTO della guest: i non-documentati su questa VLAN NON sono BYOD da
// nascondere ma infrastruttura (o intrusi) → restano 'infra', visibili nel Drift
// con un segnale di sicurezza, e l'Adozione li propone come device di rete. Più
// VLAN di management sono ammesse (array). Non cambia il modello L2/L3.
function toggleMgmtVlan(vid){
    vid = parseInt(vid, 10);
    if(isNaN(vid)) return;
    if(!Array.isArray(store.state.mgmtVlans)) store.state.mgmtVlans = [];
    const i = store.state.mgmtVlans.indexOf(vid);
    if(i >= 0) store.state.mgmtVlans.splice(i, 1);
    else store.state.mgmtVlans.push(vid);
    markDirty();
    if(typeof renderProps === 'function') renderProps();   // pannello VLAN: aggiorna il pulsante
}

// ---- VLAN voce (classificazione + assegnazione in blocco ai telefoni) -------
// Classificazione PERSISTENTE (come guestVlans): segna una VLAN come "voce" dal
// pannello VLAN. NON cambia il modello (la voce resta per-device su node.spec.
// voiceVlan): è metadato/intento + abilita l'assegnazione in blocco ai telefoni.
// Più VLAN voce sono supportate (array).
export function _isVoiceVlan(vid){ return Array.isArray(store.state.voiceVlans) && store.state.voiceVlans.map(Number).includes(+vid); }

function toggleVoiceVlan(vid){
    vid = parseInt(vid, 10);
    if(isNaN(vid)) return;
    if(!Array.isArray(store.state.voiceVlans)) store.state.voiceVlans = [];
    const i = store.state.voiceVlans.indexOf(vid);
    if(i >= 0) store.state.voiceVlans.splice(i, 1);
    else store.state.voiceVlans.push(vid);
    markDirty();
    if(typeof renderProps === 'function') renderProps();
}

// Tutti i telefoni VoIP del progetto.
function _voipNodes(){ return (store.state.nodes || []).filter(n => n.type === 'voip'); }
// Voce EFFETTIVA di un telefono: top-level o spec (updateN scrive in spec).
export function _voipVoiceVlan(n){
    const v = (n && n.voiceVlan != null) ? n.voiceVlan : (n && n.spec ? n.spec.voiceVlan : undefined);
    const x = parseInt(v, 10);
    return (x >= 1 && x <= 4094) ? x : null;
}
// Scrive la voce sul telefono come fa updateN (spec field, top-level rimosso).
function _setVoipVoiceVlan(n, vid){
    const spec = (typeof _ensureNodeSpec === 'function') ? _ensureNodeSpec(n) : (n.spec || (n.spec = {}));
    spec.voiceVlan = vid;
    delete n.voiceVlan;
}

// Conteggio telefoni che VERREBBERO modificati per dato ambito+politica (per il
// preview live del dialogo). policy: 'empty' = solo senza voce valida; 'all' = tutti.
function _voiceAssignTargets(vid, scope, policy){
    vid = parseInt(vid, 10);
    let list = _voipNodes();
    if(scope === 'selected'){
        const sel = (store.selType === 'node' && typeof nodeById === 'function') ? nodeById(store.selId) : null;
        list = (sel && sel.type === 'voip') ? [sel] : [];
    }
    return list.filter(n => {
        const cur = _voipVoiceVlan(n);
        if(policy === 'empty' && cur != null && cur > 1) return false;   // ha già una voce valida
        return cur !== vid;                                              // già su questa VLAN → no-op
    });
}

// Applica la VLAN voce ai telefoni dell'ambito secondo la politica. Manual-first:
// con policy 'empty' non tocca mai una voce impostata a mano.
function applyVoiceVlanBulk(vid, scope, policy){
    vid = parseInt(vid, 10);
    if(!(vid >= 1 && vid <= 4094)) return;
    const targets = _voiceAssignTargets(vid, scope, policy);
    if(!targets.length){
        if(typeof _showToast === 'function') _showToast(_tV('voice.noPhones','Nessun telefono da modificare in questo ambito.'), 'warn');
        return;
    }
    if(typeof pushHistory === 'function') pushHistory();
    targets.forEach(n => _setVoipVoiceVlan(n, vid));
    if(!_isVoiceVlan(vid)) toggleVoiceVlan(vid);   // assegnare implica classificarla voce
    if(typeof propagateVlans === 'function') propagateVlans();
    if(typeof _ensureVlanColor === 'function' && vid > 1) _ensureVlanColor(vid);
    markDirty();
    if(typeof renderAll === 'function') renderAll();
    if(typeof renderProps === 'function') renderProps();
    if(typeof _showToast === 'function') _showToast(_tV('voice.done','VLAN voce {vid} assegnata a {n} telefoni.', {vid, n:targets.length}), 'ok');
}

// i18n con fallback letterale (no shadowing in questo scope).
function _tV(key, fallback, vars){ return (typeof t === 'function') ? t(key, vars) : fallback; }

// ---- Dialogo "Assegna VLAN voce ai telefoni" (chiedi ogni volta) ------------
let _voiceAssignVid = null;

function _openVoiceAssignDialog(vid){
    _voiceAssignVid = parseInt(vid, 10);
    if(!(_voiceAssignVid >= 1)) return;
    let ov = document.getElementById('voice-assign-overlay');
    if(!ov){
        ov = document.createElement('div');
        ov.id = 'voice-assign-overlay';
        ov.className = 'drift-overlay';
        document.body.appendChild(ov);
        ov.addEventListener('mousedown', e => { if(e.target === ov) _closeVoiceAssign(); });
    }
    ov.innerHTML = _voiceAssignHtml();
    ov.style.display = 'flex';
    _voiceAssignPreview();
}
function _closeVoiceAssign(){ const ov = document.getElementById('voice-assign-overlay'); if(ov) ov.style.display = 'none'; }

function _voiceAssignHtml(){
    const vid = _voiceAssignVid;
    const selVoip = (store.selType === 'node' && typeof nodeById === 'function' && nodeById(store.selId) && nodeById(store.selId).type === 'voip') ? nodeById(store.selId) : null;
    const total = _voipNodes().length;
    return `<div class="drift-modal" style="max-width:440px">
      <div class="drift-head"><span><i class="fas fa-phone"></i> ${_tV('voice.assignTitle','Assegna VLAN voce {vid} ai telefoni',{vid})}</span>
        <button class="toolbar-btn" data-act="voice-close" data-tip="${_tV('common.close','Chiudi')}"><i class="fas fa-times"></i></button></div>
      <div class="drift-body" style="padding:14px">
        <div class="prop-group"><label>${_tV('voice.scope','Ambito')}</label>
          <label class="prop-check"><input type="radio" name="va-scope" value="all" checked data-change="voice-preview"> ${_tV('voice.scopeAll','Tutti i telefoni')} (${total})</label>
          <label class="prop-check"${selVoip?'':' style="opacity:.45"'}><input type="radio" name="va-scope" value="selected" ${selVoip?'':'disabled'} data-change="voice-preview"> ${_tV('voice.scopeSelected','Solo il telefono selezionato')}</label>
        </div>
        <div class="prop-group" style="margin-top:8px"><label>${_tV('voice.policy','Telefoni già configurati')}</label>
          <label class="prop-check"><input type="radio" name="va-policy" value="empty" checked data-change="voice-preview"> ${_tV('voice.policyEmpty','Solo telefoni senza voce')}</label>
          <label class="prop-check"><input type="radio" name="va-policy" value="all" data-change="voice-preview"> ${_tV('voice.policyAll','Sovrascrivi tutti')}</label>
        </div>
        <div id="voice-assign-count" style="margin-top:10px;font-size:var(--fs-sm);color:var(--text-muted)"></div>
        <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px">
          <button class="toolbar-btn" data-act="voice-close">${_tV('common.cancel','Annulla')}</button>
          <button class="toolbar-btn primary" data-act="voice-confirm"><i class="fas fa-phone"></i> ${_tV('voice.apply','Assegna')}</button>
        </div>
      </div>
    </div>`;
}
function _voiceAssignRead(){
    const ov = document.getElementById('voice-assign-overlay');
    const get = name => { const el = ov && ov.querySelector(`input[name="${name}"]:checked`); return el ? el.value : null; };
    return { scope: get('va-scope') || 'all', policy: get('va-policy') || 'empty' };
}
function _voiceAssignPreview(){
    const el = document.getElementById('voice-assign-count'); if(!el) return;
    const { scope, policy } = _voiceAssignRead();
    const n = _voiceAssignTargets(_voiceAssignVid, scope, policy).length;
    el.textContent = _tV('voice.affected','{n} telefoni interessati',{n});
}
function _voiceAssignConfirm(){
    const { scope, policy } = _voiceAssignRead();
    applyVoiceVlanBulk(_voiceAssignVid, scope, policy);
    _closeVoiceAssign();
}

// ---- Membership VLAN --------------------------------------------------------

// Capacita' di ORIGINARE/taggare una VLAN 802.1Q per tipo device. I tag
// nascono sui trunk dei device VLAN-aware; gli access port verso gli endpoint
// sono untagged (la VLAN gliela assegna lo switch, non la generano).
//   'source'  = apparato VLAN-aware: tagga/instrada/definisce la VLAN
//               (switch, router, firewall, controller wireless, SD-WAN, VPN,
//               AP multi-SSID, telefono IP con voice VLAN)
//   'capable' = puo' taggare SOLO se NIC/OS/hypervisor lo supporta
//               (server, NAS, PBX, PC con driver 802.1Q / ESXi-VST / Proxmox)
//   (tutto il resto) = endpoint access puro: riceve la VLAN, non la origina
const _VLAN_TAG_ROLE = {
    switch:'source', router:'source', firewall:'source', wlanctrl:'source',
    sdwan:'source', vpncon:'source', ap:'source', voip:'source',
    server:'capable', nas:'capable', pbx:'capable', pc:'capable',
};
function _vlanTagRole(type){ return _VLAN_TAG_ROLE[type] || 'access'; }

export function showVlanMembers(vid){
    // Raccoglie porte con questo VLAN ID (access) — letta dall'interfaccia
    const accessPorts=[];
    for(const pid of Object.keys(store.state.ports)){
        const eff=_effPortVlan(pid);
        if(eff===vid){
            const nid=getPortNodeId(pid);
            const n=nodeById(nid);
            if(n) accessPorts.push({pid, nid, nodeType:n.type, nodeName:n.name||n.type, portNum:pid.split('-').slice(1).join('/')});
        }
    }
    // Raggruppa per device, poi tieni SOLO i device che possono originare la
    // VLAN (sorgenti Tier 1 + capaci Tier 2): gli endpoint access puri
    // (stampanti, camere, IoT, UPS…) ricevono la VLAN dallo switch e sono solo
    // rumore qui → contati ma nascosti.
    const allByDevice=new Map(); // nid → { name, type, ports:[portNum…] }
    accessPorts.forEach(p=>{
        if(!allByDevice.has(p.nid)) allByDevice.set(p.nid, { name:p.nodeName, type:p.nodeType, ports:[] });
        allByDevice.get(p.nid).ports.push(p.portNum);
    });
    const srcDevices=[]; let hiddenAccess=0;
    for(const [nid, d] of allByDevice){
        const role=_vlanTagRole(d.type);
        if(role==='access'){ hiddenAccess++; continue; }
        srcDevices.push({ nid, name:d.name, type:d.type, ports:d.ports, role });
    }
    // Sorgenti (source) prima, poi capaci (capable), poi per nome.
    srcDevices.sort((a,b)=>{
        if(a.role!==b.role) return a.role==='source' ? -1 : 1;
        return String(a.name).localeCompare(String(b.name), undefined, {numeric:true});
    });
    // Raccoglie trunk link che trasportano questo VLAN ID
    const trunkLinks=[];
    for(const l of store.state.links){
        if(l.mode==='trunk'){
            const vlans=_parseTrunkVlans(l.trunkVlans||'');
            if(vlans.includes(vid)){
                const sNid=getPortNodeId(l.src), dNid=getPortNodeId(l.dst);
                const sn=nodeById(sNid);
                const dn=nodeById(dNid);
                trunkLinks.push({
                    linkId:l.id,
                    srcName:(sn?.name||sNid)+' p'+(l.src.split('-').slice(1).join('/')),
                    dstName:(dn?.name||dNid)+' p'+(l.dst.split('-').slice(1).join('/'))
                });
            }
        }
    }

    const color=store.state.vlanColors[vid]||'#8b949e';
    const label=_vlanLabel(vid);
    const isFiltered=store._filterVlan===vid;

    const _devCount=srcDevices.length;
    let body=`<div class="vm-section"><h4><i class="fas fa-tag" style="color:${color};margin-right:6px"></i>${escapeHTML(t('pnl.feat.vlanSources',{n:_devCount}))}</h4>`;
    if(srcDevices.length){
        // Una fisarmonica per device sorgente: header con icona/nome/ruolo/porte,
        // corpo con l'elenco delle porte. Aperta se un solo device.
        body+=`<div class="vm-dev-groups">`;
        srcDevices.forEach(d=>{
            const ic=TYPES[d.type]?.icon || (TYPES[d.type]?.isRack ? 'fa-server' : 'fa-microchip');
            const ports=d.ports.slice().sort((a,b)=>String(a).localeCompare(String(b), undefined, {numeric:true}));
            const portsHtml=ports.map(pn=>`<li><i class="fas fa-circle-dot" style="color:${color};font-size:var(--fs-2xs);margin-right:6px"></i><span class="vm-port">${escapeHTML(t('pnl.feat.portN',{n:pn}))}</span></li>`).join('');
            const roleBadge = d.role==='source'
                ? `<span class="vm-dev-role src" data-tip="${escapeHTML(t('pnl.feat.roleSourceTip'))}">${escapeHTML(t('pnl.feat.roleSource'))}</span>`
                : `<span class="vm-dev-role cap" data-tip="${escapeHTML(t('pnl.feat.roleCapableTip'))}">${escapeHTML(t('pnl.feat.roleCapable'))}</span>`;
            const _portsLbl = ports.length===1 ? t('pnl.feat.portCountSing',{n:ports.length}) : t('pnl.feat.portCountPlur',{n:ports.length});
            body+=`<details class="vm-dev-group"${_devCount===1?' open':''}>
                    <summary><i class="fas ${ic}" style="color:${color};margin-right:7px"></i><span class="vm-dev-name">${escapeHTML(d.name)}</span>${roleBadge}<span class="vm-dev-count">${escapeHTML(_portsLbl)}</span></summary>
                    <ul class="vm-list">${portsHtml}</ul>
                  </details>`;
        });
        body+=`</div>`;
        if(hiddenAccess) body+=`<p class="vm-empty" style="margin-top:7px">${escapeHTML(t('pnl.feat.hiddenAccess',{n:hiddenAccess}))}</p>`;
    } else {
        body+=`<p class="vm-empty">${escapeHTML(hiddenAccess?t('pnl.feat.noSourceWithAccess',{n:hiddenAccess}):t('pnl.feat.noSource'))}</p>`;
    }
    body+=`</div>`;

    body+=`<div class="vm-section"><h4><i class="fas fa-code-branch" style="color:${color};margin-right:6px"></i>${escapeHTML(t('pnl.feat.trunkLinks',{n:trunkLinks.length}))}</h4>`;
    if(trunkLinks.length){
        body+=`<ul class="vm-list">`;
        trunkLinks.forEach(l=>{ body+=`<li><i class="fas fa-arrows-left-right" style="color:${color};font-size:var(--fs-2xs);margin-right:6px"></i>${escapeHTML(l.srcName)} ↔ ${escapeHTML(l.dstName)}</li>`; });
        body+=`</ul>`;
    } else { body+=`<p class="vm-empty">${escapeHTML(t('pnl.feat.noTrunkLink'))}</p>`; }
    body+=`</div>`;

    document.getElementById('vm-title').textContent='VLAN '+label;
    document.getElementById('vm-body').innerHTML=body;
    const btnFilter=document.getElementById('vm-btn-filter');
    btnFilter.textContent=isFiltered?t('pnl.feat.removeFilter'):t('pnl.feat.highlightOnMap');
    btnFilter.onclick=()=>{ setVlanFilter(isFiltered?null:vid); closeVlanMembers(); };
    document.getElementById('vlan-members-overlay').style.display='flex';
}

function closeVlanMembers(){
    document.getElementById('vlan-members-overlay').style.display='none';
}
// Backdrop e bottoni «chiudi» del modale Membership VLAN via event delegation
// (data-act), come tutti gli overlay in #modal-root — niente più onclick inline.
// Coda ASSE B: popover Automazioni + modale VLAN voce (chiudi/conferma).
// _closeVoiceAssign/_voiceAssignConfirm sono locali; il monitoraggio automatico
// (toggle/profondità/intervallo → setAutoMonitor) è registrato in app-drift.js.
// «Sincronizza ora» (pollAllSNMP) è in app-snmp.js, rinnovo IP in app-drift.js,
// «Carica lease» in app-dhcp-import.js (registrate nei rispettivi owner).
registerClickActions({
    'vm-backdrop': (el, ev) => { if (ev.target === el) closeVlanMembers(); },
    'vm-close':    () => closeVlanMembers(),
    'voice-close':   () => _closeVoiceAssign(),
    'voice-confirm': () => _voiceAssignConfirm(),
    // Coda ASSE B (netmapper.html static): il badge/bottone che APRE il popover Automazioni.
    'automation-menu-toggle': () => toggleAutomationMenu(),
});
registerChangeActions({
    'autosave-toggle': (el) => setAutosave(el.checked),
    'snapshot-on-verify': (el) => setSnapshotOnVerify(el.checked),
    'voice-preview':   () => _voiceAssignPreview(),
});
export function setLinkColor(id,color){
    const l=store.state.links.find(x=>x.id===id); if(!l) return;
    const same = color===null ? !('colorOvr' in l) && !l.autoLinked : l.colorOvr===color && !l.autoLinked;
    if(same) return;
    pushHistory();
    if(typeof _promoteLinkToManual==='function') _promoteLinkToManual(l);
    // Solo `colorOvr`: `color` è il colore del cavo (un dato, per esempio quello di NetBox) e
    // scegliere o azzerare il colore della LINEA non lo riscrive né lo cancella.
    if(color===null){ delete l.colorOvr; }
    else { l.colorOvr=color; }
    if(typeof _normalizeLinkMetadata==='function') _normalizeLinkMetadata(l);
    renderCables(); renderProps(); markDirty();
}

// ---- Modalità Access / Trunk ------------------------------------------------

// Modello reale: la modalità access/trunk è una proprietà dell'INTERFACCIA
// attiva (switchport), non del cavo. Impostare il trunk su un qualunque segmento
// del run scrive sulla porta attiva a monte (come setLinkNativeVlan fa per la
// nativa/PVID); il motore la propaga a tutti i segmenti passivi della tratta.
// Solo se il run non tocca alcuna interfaccia attiva si ricade sull'override del
// cavo (catena di soli passivi: nessun switchport che possa "possedere" il trunk).
export function setLinkMode(id, mode){
    const l=store.state.links.find(x=>x.id===id); if(!l) return;
    const anchor = (typeof _runActiveAnchor==='function') ? _runActiveAnchor(l) : null;
    if(anchor){
        const cur = _portEffTrunk(store.state.ports[anchor]) ? 'trunk' : 'access';
        if(cur===mode && store.state.ports[anchor] && store.state.ports[anchor].mode) return;
        pushHistory();
        if(!store.state.ports[anchor]) store.state.ports[anchor] = {};
        if(mode==='trunk'){ store.state.ports[anchor].mode='trunk'; }
        else if(store.state.ports[anchor].isTrunk){ store.state.ports[anchor].mode='access'; }  // override vs SNMP
        else { delete store.state.ports[anchor].mode; delete store.state.ports[anchor].trunkVlans; }
        if(l.mode) delete l.mode;                 // l'override legacy sul cavo non serve più
        if(mode==='access') delete l.trunkVlans;
        if(typeof propagateVlans==='function') propagateVlans();
        markDirty(); renderAll(); renderProps();
        return;
    }
    // Fallback legacy: run di soli passivi → override sul cavo.
    if(l.mode===mode && !l.autoLinked) return;
    pushHistory();
    if(typeof _promoteLinkToManual==='function') _promoteLinkToManual(l);
    l.mode = mode;
    if(mode==='access') delete l.trunkVlans;
    renderProps(); markDirty();
}

export function setLinkTrunkVlans(id, raw){
    const l=store.state.links.find(x=>x.id===id); if(!l) return;
    const next = raw.trim();
    const anchor = (typeof _runActiveAnchor==='function') ? _runActiveAnchor(l) : null;
    if(anchor){
        pushHistory();
        if(!store.state.ports[anchor]) store.state.ports[anchor] = {};
        store.state.ports[anchor].mode = 'trunk';
        if(next) store.state.ports[anchor].trunkVlans = next; else delete store.state.ports[anchor].trunkVlans;
        forgetFromRead(store.state.ports[anchor], 'trunkVlans');   // lo ha scritto una persona
        if(l.trunkVlans) delete l.trunkVlans;     // pulizia override legacy
        if(typeof propagateVlans==='function') propagateVlans();
        markDirty(); renderAll(); renderProps();
        return;
    }
    if((l.trunkVlans||'')===next && !l.autoLinked) return;
    pushHistory();
    if(typeof _promoteLinkToManual==='function') _promoteLinkToManual(l);
    l.trunkVlans = next;
    renderProps(); markDirty();
}

// Switchport diretto: imposta la modalità access/trunk di un'INTERFACCIA ATTIVA
// dal pannello Porta. La nativa resta il PVID (vlanOvr). Il motore propaga il
// trunk lungo il run. Usato dal blocco Access/Trunk del pannello porta.
function setPortMode(pid, mode){
    const node = getNodeByPortId(pid);
    if(!node || !TYPES[node.type]?.isActive) return;
    if(!store.state.ports[pid]) store.state.ports[pid] = {};
    const pi0 = store.state.ports[pid];
    const cur = pi0.mode==='routed' ? 'routed' : (_portEffTrunk(pi0) ? 'trunk' : 'access');
    // No-op solo se la scelta coincide ED è già fissata a mano: se il trunk è
    // solo da SNMP, cliccarlo lo "fissa" come manuale (intento esplicito).
    if(cur===mode && pi0.mode) return;
    pushHistory();
    if(mode==='routed'){
        // «Questa porta instrada»: una DICHIARAZIONE, e le dichiarazioni che la
        // contraddicono se ne vanno con lei. Una porta L3 non ha un PVID (`vlanOvr`)
        // né una lista di VLAN trasportate: lasciarli scritti significherebbe tenere
        // in stato due affermazioni incompatibili e affidare a chi legge il compito
        // di scegliere quale credere — cioè il difetto che si ripete da solo.
        pi0.mode='routed';
        delete pi0.vlanOvr;
        delete pi0.trunkVlans;
    }
    else if(mode==='trunk'){ pi0.mode='trunk'; delete pi0.routedNet; }
    else if(pi0.isTrunk){ pi0.mode='access'; delete pi0.routedNet; }  // override esplicito vs SNMP
    else { delete pi0.mode; delete pi0.trunkVlans; delete pi0.routedNet; }
    if(typeof propagateVlans==='function') propagateVlans();
    markDirty(); renderAll(); renderProps();
}

/**
 * QUALE rete instrada una porta dichiarata L3. Riferimento FACOLTATIVO a un prefisso
 * già dichiarato (`ipam.prefixes[]`), non un secondo posto dove la rete vive: qui si
 * scrive solo il `cidr`, che ne è la chiave logica.
 *
 * ⚠️ Facoltativo davvero. Sapere che una porta instrada e non aver ancora dichiarato
 * il transito è normale a metà disegno: pretendere la rete per accettare la modalità
 * bloccherebbe il caso semplice per difendere quello completo. Il colore del cavo non
 * dipende da questo campo — dipende solo da `mode === 'routed'`.
 */
function setPortRoutedNet(pid, cidr){
    const node = getNodeByPortId(pid);
    if(!node || !TYPES[node.type]?.isActive) return;
    if(!store.state.ports[pid]) store.state.ports[pid] = {};
    const pi = store.state.ports[pid];
    if(pi.mode !== 'routed') return;   // il campo esiste solo dentro la modalità che lo giustifica
    const next = String(cidr||'').trim();
    if(next) pi.routedNet = next; else delete pi.routedNet;
    markDirty(); renderAll(); renderProps();
}

function setPortTrunkVlans(pid, raw){
    const node = getNodeByPortId(pid);
    if(!node || !TYPES[node.type]?.isActive) return;
    if(!store.state.ports[pid]) store.state.ports[pid] = {};
    const next = String(raw||'').trim();
    store.state.ports[pid].mode = 'trunk';
    if(next) store.state.ports[pid].trunkVlans = next; else delete store.state.ports[pid].trunkVlans;
    forgetFromRead(store.state.ports[pid], 'trunkVlans');   // lo ha scritto una persona
    if(typeof propagateVlans==='function') propagateVlans();
    markDirty(); renderAll(); renderProps();
}


/**
 * Parsa una stringa VLAN tipo "1,10,20,100-200,300" → array di numeri unici ordinati.
 * Supporta singoli ID e range (es. 100-200).
 */
export function _parseTrunkVlans(raw){
    // Parser canonico unico: lib/vlan-trunk.js (puro, testato). Niente duplicato.
    return parseVlanList(raw);
}

/**
 * Converte un array ordinato di VLAN ID in stringa compatta con range.
 * Es. [1,10,11,12,20,100,101] → "1,10-12,20,100-101"
 */
export function _vlansToRangeStr(sorted){
    return vlanRanges(sorted);   // lib/vlan-trunk.js: una definizione sola
}

function updateUiColor(k,c){if(!store.state.uiColors)store.state.uiColors={};store.state.uiColors[k]=c;applyUiColors();markDirty();}
function addVlanColor(){
    const raw=document.getElementById('new-vlan-id').value;
    // RIFIUTA 0/4095/fuori range invece di CLAMPARLI: normalizeNumber portava «4095»
    // a 4094 in silenzio, creando una seconda card «VLAN 4094» (gruppo G, smoke 06/09).
    const v=isValidVlanId(raw)?parseInt(String(raw).trim(),10):NaN;
    const c=document.getElementById('new-vlan-color').value;
    if(Number.isNaN(v)){ _showToast(t('floor.vlanBadId'), 'warn'); return; }
    if(store.state.vlanColors[v]){ _showToast(t('floor.vlanExists', { n: v }), 'warn'); return; }   // il colore di una VLAN esistente si cambia sulla sua riga
    if(c){pushHistory();store.state.vlanColors[v]=c;renderAll();markDirty();}
}

// ASSE B (ritiro ponte): il pannello FLOOR (app-properties-floor.js) importa queste
// funzioni per registrarle come azioni delegate (ex handler inline della card VLAN e
// dei colori UI). Restano anche in expose() finche' altri pannelli non migrati le usano.
// updateVlanIpam e' gia' `export function` sopra → esclusa qui per non duplicarla.
export {
    clearAllVlans, toggleGuestVlan, toggleMgmtVlan,
    toggleSiteNativeVlan, toggleVoiceVlan, _openVoiceAssignDialog,
    deleteVlanColor, addVlanColor, updateVlanName, updateVlanColor, updateUiColor,
};
// ASSE B: pannello PORTA / popup porta importano queste per la registrazione delegata
// (ex onchange/onclick inline). Restano anche in expose() per le superfici non migrate.
export { setPortMode, setPortTrunkVlans, setPortRoutedNet, setNodeVoiceVlan };
// ASSE B (Blocco 5): la catena device-spec floor importa setEndpointVlan per la riga VLAN
// endpoint editabile (ex onchange="setEndpointVlan(...)"). Resta anche in expose().
export { setEndpointVlan };

expose({
    _ensureVlanColor, _updateAutoPollBadge,
    toggleAutomationMenu, renderAutomationMenu,
    _buildPortAdjacency, propagateVlans, _isVlanConduit, _portEffTrunk, _portTrunkSeed,
    _propagateTrunkMembership, _runActiveAnchor, _effPortVlan, _getLinkTrunk, _linkIsTrunk,
    setLinkNativeVlan, setEndpointVlan, setNodeVoiceVlan, _siteNativeVlan, setSiteNativeVlan,
    toggleSiteNativeVlan, updateVlanColor, updateVlanName, updateVlanIpam,
    addDeclaredNetworks, removeDeclaredPrefix, updatePrefixField, togglePrefixOpen,
    deleteVlanColor, clearAllVlans, setVlanFilter, toggleGuestVlan, toggleMgmtVlan, _isVoiceVlan,
    toggleVoiceVlan, _voipNodes, _voipVoiceVlan, _setVoipVoiceVlan, _voiceAssignTargets,
    applyVoiceVlanBulk, _tV, _openVoiceAssignDialog, _closeVoiceAssign, _voiceAssignHtml,
    _voiceAssignRead, _voiceAssignPreview, _voiceAssignConfirm, _vlanTagRole, showVlanMembers,
    closeVlanMembers, setLinkColor, setLinkMode, setLinkTrunkVlans, setPortMode,
    setPortTrunkVlans, _parseTrunkVlans, _vlansToRangeStr, updateUiColor, addVlanColor,
});

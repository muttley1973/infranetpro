// ============================================================
// PROPERTIES PANEL — renderer CONTESTO PLANIMETRIA (ramo else, nessuna selezione)
// ============================================================
// MODULO ESM (migrato da lib/app-properties-floor.js): foglia del dispatcher
// renderProps() (ancora classic in app-properties.js, che lo chiama via window).
// Legge i builder condivisi del core (_buildPropsHeader/_propsSectionIsOpen) e i
// global legacy (state/IPAM/VLAN/voce) via win.*; `t` dal ponte.
// ASSE B (ritiro ponte): TUTTI gli handler inline del pannello (onclick/onchange/
// oninput) sono passati a data-act/data-change/data-input + azioni delegate
// registrate QUI (le fn sono importate dai moduli che le possiedono; restano anche
// in expose() per i pannelli non ancora migrati). Le fisarmoniche usano gia'
// data-toggle="props-section"; i 3 bottoni header espandi/comprimi/ripristina sono
// azioni CONDIVISE registrate in app-properties.js.
// `store._prefixOpen` (chiave = CIDR normalizzato) è il Set condiviso var-ificato in
// app.js: dice quale rete ha il dettaglio aperto in «Reti». I writer classic lo
// mutano, qui si legge.

import { expose, t } from './_bridge.js';
import { applyFloorTiles, showFloorSection } from './app-props-tiles.js';   // le sezioni diventano riquadri e aree
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { escapeHTML } from './app-util.js';
import { registerClickActions, registerChangeActions, registerInputActions } from './app-delegation.js';   // ASSE B: handler del pannello floor via event delegation (ex on* inline)
import { _propsSectionIsOpen, _buildPropsHeader, _propsToggleButtonsHtml, setPropsSectionState, renderProps } from './app-properties.js';   // ritiro ponte: lettura/scrittura stato sezioni + resa (ex win.*)
import { _isVoiceVlan, _siteNativeVlan,
         clearAllVlans, clearAllNetworks, toggleGuestVlan, toggleMgmtVlan, toggleSiteNativeVlan,
         toggleVoiceVlan, _openVoiceAssignDialog, deleteVlanColor, addVlanColor,
         updateVlanName, updateVlanColor, updateVlanIpam, updateUiColor } from './app-vlan-autopoll.js';   // ritiro ponte: funzioni vlan/snmp + azioni card VLAN (ex win.*)
import { _enableManualValueInProps, _vlanIpam, _clearPropsTab, toggleAbbrevNames } from './app.js';   // ritiro ponte: funzioni disc/props/vlan/hv (ex win.*)
import { toggleBgImageLock, scaleBgImage, scaleBgImageTo, fitBgImageToCanvas, clearMap, toggleFloorGrid, setBgImageOpacity } from './app-search-zoom-rack.js';   // ASSE B: azioni immagine di sfondo / griglia (ex on* inline)
import { healthThresholdsSectionHtml } from './app-health.js';   // soglie di salute dell'utente (una dichiarazione del progetto)
import { openAdoptFromPrefix } from './app-drift-adopt.js';   // ASSE B: adotta lease non documentati (ex onclick inline)
import { _l3Compute, _l3GatewayBindingHtml, _l3DeviceForIp } from './app-l3.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*) + «chi risponde a questo IP»
import { _ipamUsageForPrefix } from './app-ipam.js';   // occupazione di UN prefisso (non piu' di una VLAN)
import { addDeclaredNetworks, removeDeclaredPrefix, updatePrefixField, setPrefixContainer, togglePrefixOpen, projectRulesHtml } from './app-vlan-autopoll.js';   // scritture sulle reti dichiarate
import { prefixesOf, prefixesForVlan, prefixForIp, prefixKey } from '../lib/ipam-model.js';   // l'autorita' sui prefissi
import { isContainerPrefix } from '../lib/ipam-audit.js';   // la spunta mostra la RISPOSTA (dichiarata o dal DCIM), non il campo grezzo
// Bare globals dei <script> puri: `_parseCidrInfo` (lib/cidr.js), `compareCidr` e
// `findSubnetOverlaps` (lib/ipam-audit.js). SENZA typeof-guard: se una lib non c'e'
// la sezione «Reti» deve rompersi a voce alta, non ordinare a caso o dichiarare
// zero conflitti — un verdetto verde per un motore assente e' peggio di un errore.

// ASSE B (ritiro ponte): azioni delegate del pannello FLOOR. Gli argomenti (VLAN id,
// nome campo, delta, chiave colore UI) viaggiano in data-*; le fn sono importate dai
// moduli proprietari. I 3 bottoni espandi/comprimi/ripristina dell'header e le
// fisarmoniche (data-toggle) sono azioni CONDIVISE registrate in app-properties.js.
const _vid = (el) => +el.dataset.vid;   // il vid nel template e' numerico → ripristina il tipo
// Le VLAN col dettaglio aperto (stato di sola vista, come le righe di «Reti»).
const _vlanOpen = new Set();
// Il filtro dell'elenco «Reti e VLAN»: solo vista, mai nel progetto. `mode`: all | vlanOnly (VLAN senza rete) | noVlan (reti senza VLAN).
const _netFilter = { q: '', mode: 'all' };
document.addEventListener('inp:project-loaded', () => { _netFilter.q = ''; _netFilter.mode = 'all'; });   // e' del progetto che si stava guardando
registerClickActions({
    // Adotta i «solo DHCP» di UNA rete: la chiave e' il prefisso, non la VLAN —
    // l'occupazione e' del prefisso, e una rete senza VLAN non aveva candidati.
    'adopt-from-leases':  (el) => openAdoptFromPrefix(el.dataset.key),
    'vlan-clear-all':     () => clearAllVlans(),
    'nets-filter':        (el) => { _netFilter.mode = el.dataset.mode || 'all'; renderProps(); },
    'vlan-expand':        (el) => { const v = _vid(el); if(!_vlanOpen.delete(v)) _vlanOpen.add(v); renderProps(); },
    'nets-clear-all':     () => clearAllNetworks(),
    'net-goto':           (el) => openNetInNets(el.dataset.key),
    'vlan-guest-toggle':  (el) => toggleGuestVlan(_vid(el)),
    'vlan-mgmt-toggle':   (el) => toggleMgmtVlan(_vid(el)),
    'vlan-native-toggle': (el) => toggleSiteNativeVlan(_vid(el)),
    'vlan-voice-toggle':  (el) => toggleVoiceVlan(_vid(el)),
    'vlan-voice-assign':  (el) => _openVoiceAssignDialog(_vid(el)),
    'vlan-delete':        (el) => deleteVlanColor(_vid(el)),
    // La VLAN appena aggiunta nasce aperta: la prima cosa che si fa e' darle un nome.
    'vlan-add':           () => { const v = parseInt(document.getElementById('new-vlan-id')?.value, 10); if(v) _vlanOpen.add(v); addVlanColor(); },
    // Le reti: le stesse tre azioni valgono dentro una VLAN e nella sezione senza
    // VLAN — cambia solo `data-vid`, assente = nessuna VLAN. Due nomi per la stessa
    // operazione sarebbero due definizioni destinate a divergere.
    'prefix-expand':      (el) => togglePrefixOpen(el.dataset.key),
    'prefix-del':         (el) => removeDeclaredPrefix(el.dataset.key),
    // Svuota un campo della rete (oggi il gateway, che si mostra a chip): stessa
    // scrittura di un campo lasciato vuoto, non una cancellazione della rete.
    'prefix-clear':       (el) => updatePrefixField(el.dataset.key, el.dataset.field, ''),
    // Il campo a chip di «Reti»: una lista separata da virgole in un colpo solo.
    'nets-add':           (el) => {
        const row = el.closest('.net-addrow');
        const input = row && row.querySelector('input');   // scoped alla riga, mai una query nuda
        if(!input) return;
        addDeclaredNetworks(input.value);
    },
    'map-upload':         () => document.getElementById('map-upload')?.click(),
    'bg-lock-toggle':     () => toggleBgImageLock(),
    'bg-scale-step':      (el) => scaleBgImage(+el.dataset.delta),
    'bg-scale-reset':     () => scaleBgImageTo(1),
    'bg-fit':             () => fitBgImageToCanvas(),
    'bg-clear':           () => clearMap(),
});
registerChangeActions({
    'vlan-name':       (el) => updateVlanName(_vid(el), el.value),
    'vlan-color':      (el) => updateVlanColor(_vid(el), el.value),
    'vlan-ipam-field': (el) => updateVlanIpam(_vid(el), el.dataset.field, el.value),
    'prefix-field':    (el) => updatePrefixField(el.dataset.key, el.dataset.field, el.value),
    'prefix-container':(el) => setPrefixContainer(el.dataset.key, el.checked),
    'floor-grid':      (el) => toggleFloorGrid(el.checked),
    'ui-color':        (el) => updateUiColor(el.dataset.uikey, el.value),
    'abbrev-names':    (el) => toggleAbbrevNames(el.checked),
});
registerInputActions({
    // La ricerca ridisegna il pannello: il campo si rifa' da capo, quindi si rimette il fuoco e il cursore dove stavano.
    'nets-search': (el) => {
        _netFilter.q = el.value;
        const at = el.selectionStart;
        renderProps();
        const inp = document.querySelector('[data-input="nets-search"]');
        if(inp){ inp.focus(); try { inp.setSelectionRange(at, at); } catch(_){} }
    },
    'bg-scale':   (el) => scaleBgImageTo(+el.value),
    'bg-opacity': (el) => setBgImageOpacity(+el.value),
});

// Blocco "Occupazione" del dettaglio di una rete: barra di capacità + ripartizione
// documentati / solo-DHCP / liberi (dati da _ipamUsageForPrefix → lib/ipam.js,
// opzione A = realtà sul filo). La fonte "DHCP" appare solo se ci sono lease nel
// CIDR (manual-first: senza lease il blocco resta utile coi soli documentati).
// Solo numeri + stringhe t() fidate → nessun escape necessario.
//
// Su IPv6 la capacità NON esiste: 2^64 indirizzi non sono una barra di riempimento,
// e `lib/ipam.js` restituisce apposta 0 invece di un numero plausibile. Senza questa
// uscita anticipata il blocco stampava «0 / 0 · null%» sotto una barra vuota — una
// cifra inventata al posto di un «non si conta».
function _ipamOccHtml(u, vid, key){
    const cap = u.capacity || 0;
    if(!cap) return `<div class="vlan-ipam-occ" style="grid-column:1/-1">
                        <div class="vlan-ipam-occ-hd"><span>${t('floor.occupancy')}</span>${u.leaseInCidr?`<span class="vlan-ipam-occ-src">DHCP</span>`:''}</div>
                        <div class="vlan-ipam-occ-meta">${t('floor.ipDetected',{n:u.usedCount})}</div>
                        ${!u.gatewayOk?`<div class="vlan-ipam-occ-warn">${t('floor.gwOutSubnet')}</div>`:''}
                      </div>`;
    const near = u.pct >= 90;                                  // subnet quasi piena → ambra
    const docColor = near ? '#f5a623' : '#00d4ff';
    // Terzo segmento: gli indirizzi che il piano IMPEGNA senza un apparato sopra.
    // Grigio ardesia di proposito — non è una misura, è una scrittura: le altre
    // due bande dicono che cosa si è VISTO, questa che cosa è stato PROMESSO.
    // Senza una banda propria «31 di 254» sotto un solo apparato non si spiega.
    const resCount = Number(u.reservedCount) || 0;
    const docW = Math.min(100, (u.documentedCount / cap) * 100);
    const dhcpW = Math.min(Math.max(100 - docW, 0), (u.dhcpOnlyCount / cap) * 100);
    const resW = Math.min(Math.max(100 - docW - dhcpW, 0), (resCount / cap) * 100);
    const legend = [`<span><i class="dot" style="background:${docColor}"></i>${t('floor.occDocumented',{n:u.documentedCount})}</span>`];
    if(u.dhcpOnlyCount) legend.push(`<span><i class="dot" style="background:#f5a623"></i>${t('floor.occDhcpOnly',{n:u.dhcpOnlyCount})}</span>`);
    if(resCount) legend.push(`<span><i class="dot" style="background:#8892a4"></i>${t('floor.occReserved',{n:resCount})}</span>`);
    legend.push(`<span><i class="dot dot-free"></i>${t('floor.occFree',{n:u.freeCount})}</span>`);
    return `<div class="vlan-ipam-occ${near?' near':''}" style="grid-column:1/-1">
                        <div class="vlan-ipam-occ-hd"><span>${t('floor.occupancy')}</span>${u.leaseInCidr?`<span class="vlan-ipam-occ-src">DHCP</span>`:''}</div>
                        <div class="vlan-ipam-occ-bar"><i style="width:${docW.toFixed(1)}%;background:${docColor}"></i><i style="width:${dhcpW.toFixed(1)}%;background:#f5a623"></i><i style="width:${resW.toFixed(1)}%;background:#8892a4"></i></div>
                        <div class="vlan-ipam-occ-meta">${Number(u.usedCount)} / ${Number(cap)} · ${Number(u.pct)}%</div>
                        <div class="vlan-ipam-occ-leg">${legend.join('')}</div>
                        ${!u.gatewayOk?`<div class="vlan-ipam-occ-warn">${t('floor.gwOutSubnet')}</div>`:''}
                        ${u.dhcpOnlyCount?`<div class="vlan-ipam-occ-adopt"><span><i class="fas fa-triangle-exclamation"></i> ${t('floor.occUndoc',{n:u.dhcpOnlyCount})}</span><button type="button" class="vlan-ipam-adopt-btn" data-act="adopt-from-leases" data-key="${escapeHTML(key)}">${t('floor.occAdopt')}</button></div>`:''}
                      </div>`;
}

// Dal chip della card VLAN alla rete: apre «Reti», apre il dettaglio di QUELLA rete
// e ci porta sopra. Sola NAVIGAZIONE — non scrive niente nel documento:
// l'appartenenza si cambia dalla tendina del dettaglio, che è il posto dove il
// campo vive.
export function openNetInNets(key){
    if(!key) return;
    setPropsSectionState('floor-nets', true);
    showFloorSection('floor-nets');
    store._prefixOpen.add(key);
    renderProps();
    // Query SCOPED al pannello appena riscritto (mai una nuda sul documento).
    // Lo scorrimento è cosmetico: se non trova la riga, la rete è comunque aperta.
    const panel = document.getElementById('props-panel');
    const row = (panel && typeof panel.querySelector === 'function')
        ? panel.querySelector(`.net-prow[data-key="${key.replace(/"/g, '\\"')}"]`) : null;
    if(row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'center' });
}

// Dalla dashboard a una VLAN: apre «Reti» e ci porta sopra. Una VLAN che ha reti si apre sulla sua PRIMA rete (la scheda della rete ha
// sotto la scheda della VLAN); una VLAN senza reti si apre da sola, in fondo. Sola NAVIGAZIONE — la modifica (nome, colore, tipi,
// gateway SVI) si fa nella scheda, dove i campi vivono. Gemella di openNetInNets.
export function openVlanInFloor(vid){
    const v = parseInt(vid, 10);
    if(!(v >= 1 && v <= 4094)) return;
    setPropsSectionState('floor-nets', true);
    showFloorSection('floor-nets');
    const nets = prefixesForVlan(store.state, v);
    if(nets.length) store._prefixOpen.add(prefixKey(nets[0].cidr)); else _vlanOpen.add(v);
    renderProps();
    const panel = document.getElementById('props-panel');
    const card = (panel && typeof panel.querySelector === 'function')
        ? panel.querySelector(`.vlan-block[data-vid="${v}"]`) : null;
    if(card && typeof card.scrollIntoView === 'function') card.scrollIntoView({ block: 'center' });
}

// ── VLAN: ruoli, riga di una VLAN senza rete, scheda della VLAN ─────────────────────────────────
// Il pannello e' UNO solo, per RETE: una riga per rete (in ordine d'indirizzo) con la sua VLAN accanto; sotto, in fondo, le VLAN che
// non hanno nessuna rete (solo L2). La scheda di una rete mostra prima la rete e sotto la sua VLAN. L'appartenenza resta UN campo,
// sulla rete (`prefix.vlan`): qui non si duplica niente, si cambia solo come si legge e si tocca.
const _ROLE_DEFS = [['guest', 'fa-user-group', 'floor.roleGuest'], ['mgmt', 'fa-screwdriver-wrench', 'floor.roleMgmt'],
    ['native', 'fa-house', 'floor.roleNative'], ['voice', 'fa-phone', 'floor.roleVoice']];
const _inList = (list, vid) => Array.isArray(list) && list.map(Number).includes(vid);
function _vlanRoles(state, vid){
    return { guest: _inList(state.guestVlans, vid), mgmt: _inList(state.mgmtVlans, vid),
             native: ((typeof _siteNativeVlan === 'function') ? _siteNativeVlan() : 1) === vid,
             voice: (typeof _isVoiceVlan === 'function' && _isVoiceVlan(vid)) };
}
// Le icone dei SOLI tipi attivi della VLAN (stesse icone e stesse parole di prima).
function _roleIconsHtml(roles){
    let icons = '';
    for(const [key, icon, tip] of _ROLE_DEFS){
        if(roles[key]) icons += `<i class="fas ${escapeHTML(icon)}" data-tip="${escapeHTML(t(tip))}" role="img" aria-label="${escapeHTML(t(tip))}"></i>`;
    }
    return icons ? `<span class="vlan-prow-roles">${icons}</span>` : '';
}

// La riga di una VLAN che NON ha nessuna rete (solo L2): sta in fondo all'elenco, col suo cestino.
function _vlanOnlyRowHtml({ vid, color, name, open, orphan, roles }){
    // Un gateway rimasto sul record della VLAN (scritto quando la rete non c'era) non sparisce: la riga lo dice, col suo indirizzo.
    const note = orphan ? `<i class="fas fa-triangle-exclamation"></i> ${escapeHTML(orphan)}` : escapeHTML(t('floor.vlanNoNet'));
    return `<div class="net-pline">
                    <button type="button" class="net-prow vlan-prow${open?' sel':''}" data-act="vlan-expand" data-vid="${Number(vid)}" aria-expanded="${open?'true':'false'}">
                      <span class="net-chip-vlan"><i class="vlan-dot" style="background:${escapeHTML(color)}"></i>VLAN ${Number(vid)}</span>
                      <span class="vlan-prow-main">${name ? `<span class="vlan-prow-name">${name}</span>` : ''}<span class="vlan-prow-net">${note}</span></span>
                      <span class="vlan-prow-roles-cell">${_roleIconsHtml(roles)}</span>
                    </button>
                    <button type="button" class="net-prow-del toolbar-btn" data-act="vlan-delete" data-vid="${Number(vid)}" data-tip="${escapeHTML(t('floor.vlanDelete'))}" aria-label="${escapeHTML(t('floor.vlanDelete'))}"><i class="fas fa-trash-alt"></i></button>
                  </div>`;
}

// La scheda della VLAN: nome, colore, tipi (endpoint · management · nativa · voce), assegnazione ai telefoni e interfaccia SVI.
// Sta SOTTO la rete (o da sola, per una VLAN senza rete) e dice quante reti riguarda: cambiarla le cambia tutte.
// Il cestino toglie la VLAN, non le sue reti: restano, senza VLAN.
function _vlanBlockHtml(state, vid, nNets, l3rows){
    const key = String(vid);
    const color = state.vlanColors[key] || state.vlanColors[vid] || '#8b949e';
    const name = escapeHTML(state.vlanNames?.[vid] || '');
    const ipam = _vlanIpam(vid);
    const roles = _vlanRoles(state, vid);
    const orphanGw = (!nNets && (ipam?.gateway || ipam?.dns)) ? [ipam.gateway, ipam.dns].filter(Boolean).join(' · ') : '';
    const btn = (on, icon, act, tipOn, tipOff) => `<button class="toolbar-btn${on?' primary':''}" style="padding:3px 6px;margin:0" data-tip="${escapeHTML(on ? tipOn : tipOff)}" data-act="${act}" data-vid="${Number(vid)}"><i class="fas ${icon}"></i></button>`;
    const voice = roles.voice;
    return `<div class="vlan-detail vlan-block" data-vid="${Number(vid)}">
                  <div class="net-detail-hd">
                    <span>${t(nNets === 1 ? 'floor.vlanBlockOf1' : 'floor.vlanBlockOf', { vid: `<b>${Number(vid)}</b>`, n: Number(nNets) })}</span>
                    <button type="button" class="net-detail-x" data-act="vlan-delete" data-vid="${Number(vid)}" data-tip="${escapeHTML(t('floor.vlanDelete'))}" aria-label="${escapeHTML(t('floor.vlanDelete'))}"><i class="fas fa-trash-alt"></i></button>
                  </div>
                  <div class="vlan-ipam-row">
                    <input type="text" value="${name}" placeholder="${t('vlan.namePlaceholder')}"
                           style="flex:1;min-width:0;max-width:400px;padding:5px 7px;font-size:var(--fs-lg);background:var(--bg-color);border:1px solid var(--panel-border);border-radius:4px;color:var(--text-main)"
                           data-change="vlan-name" data-vid="${Number(vid)}">
                    <input type="color" value="${escapeHTML(color)}" data-change="vlan-color" data-vid="${Number(vid)}" style="width:32px;flex-shrink:0;padding:2px">
                    ${btn(roles.guest, 'fa-user-group', 'vlan-guest-toggle', t('floor.guestOn'), t('floor.guestOff'))}
                    ${btn(roles.mgmt, 'fa-screwdriver-wrench', 'vlan-mgmt-toggle', t('floor.mgmtOn'), t('floor.mgmtOff'))}
                    ${btn(roles.native, 'fa-house', 'vlan-native-toggle', t('vlan.nativeUnmark'), t('vlan.nativeMark'))}
                    ${btn(voice, 'fa-phone', 'vlan-voice-toggle', t('voice.unmark'), t('voice.mark'))}
                    ${voice ? `<button class="toolbar-btn" style="padding:3px 6px;margin:0" data-tip="${escapeHTML(t('voice.assignTip'))}" data-act="vlan-voice-assign" data-vid="${Number(vid)}"><i class="fas fa-arrow-right-to-bracket"></i></button>` : ''}
                  </div>
                  ${ipam?.group ? `<div class="vlan-ipam-hint">${t('floor.vlanGroup')}: <span>${escapeHTML(ipam.group)}</span></div>` : ''}
                  ${orphanGw ? `<div class="vlan-ipam-hint warn">${t('floor.gwNoNet')} <span>${escapeHTML(orphanGw)}</span></div>` : ''}
                  <div class="vlan-ipam-fields">
                    ${(typeof _l3GatewayBindingHtml === 'function') ? _l3GatewayBindingHtml(vid, l3rows[vid]) : ''}
                  </div>
                </div>`;
}

// ── Sezione «Reti» ──────────────────────────────────────────────────────────
// TUTTE le reti dichiarate, non solo quelle che una VLAN non ce l'hanno: il
// prefisso e' di primo livello e la VLAN e' un suo attributo FACOLTATIVO. Una
// sezione che contenesse solo le orfane le nominerebbe per cio' che NON hanno —
// e su un IPAM vero sono la maggioranza del piano.
// Qui la × cancella davvero: e' la porta dove una rete esiste o non esiste.
//
// L'ordine e' quello dello SPAZIO DEGLI INDIRIZZI (`compareCidr`, la stessa
// funzione che ordina le coppie in conflitto): due reti che si sovrappongono
// finiscono vicine, ed e' l'unico modo per vederle. Per VLAN sarebbero lontane.
// Quello che non si parsa va in fondo, non sparisce.
function _sortedPrefixes(state){
    return prefixesOf(state).slice().sort((a, b) => {
        const ia = _parseCidrInfo(a.cidr), ib = _parseCidrInfo(b.cidr);
        if(!ia || !ib) return ia ? -1 : (ib ? 1 : 0);
        return compareCidr(ia, ib) || String(a.cidr).localeCompare(String(b.cidr));
    });
}

// La VLAN di una rete, o null. `+null === 0`: il null va escluso PRIMA della
// conversione, o una rete senza VLAN diventa «VLAN 0».
function _netVid(p){ return (p.vlan == null || !Number.isFinite(+p.vlan)) ? null : +p.vlan; }

// Il badge della VLAN col colore della palette. Una definizione sola: lo usano il
// chip e la riga del piano, e due badge per la stessa cosa divergono al primo
// ritocco. `Number(vid)` non e' ridondante — e' la prova, visibile al guard di
// escaping, che a schermo finisce un numero.
//
// Il colore sta nella PASTIGLIA, non nel testo. Scritto in colore, «VLAN 99»
// (rossa nella palette) e' indistinguibile da un errore, in un elenco che i
// conflitti li segna davvero in rosso: la tinta della palette e' arbitraria
// (`vlanPaletteColor`) e non dice niente sulla salute della rete. La
// pastiglia e' la stessa forma che la VLAN ha gia' nella legenda della topologia
// e nei popup — stesso concetto, stesso segno.
function _vlanBadgeHtml(vid){
    if(vid == null) return '';
    const col = store.state.vlanColors[String(vid)] || '#8b949e';
    return `<span class="net-chip-vlan"><i class="vlan-dot" style="background:${escapeHTML(col)}"></i>VLAN ${Number(vid)}</span>`;
}

// L'occupazione della riga: una barra in miniatura piu' la frazione. E' la
// STESSA misura del blocco «Occupazione» del dettaglio, con gli stessi colori e
// la stessa soglia d'ambra — piccola e grande devono restare la stessa cosa, o
// il colpo d'occhio dell'elenco e il numero del dettaglio finiscono per
// smentirsi (→ definizioni duplicate motore/renderer).
//
// Perche' una barra: sei frazioni con denominatori diversi (2/254, 7/254,
// 21/254, 0/126) non si confrontano a occhio, e la domanda dell'elenco e'
// «dove sto stretto». La barra risponde senza leggere una cifra.
//
// Su IPv6 la capacita' NON esiste (lib/ipam.js torna 0 apposta): niente barra.
// Una traccia vuota sotto un denominatore che non c'e' e' la stessa bugia di
// «0 / 0 · null%» — resta il conteggio, che e' l'unica cosa misurata.
// Il tooltip della riga. Sta sulla RIGA e non sulla cella perche' il tooltip di
// quest'app e' puro CSS (`[data-tip]:hover::after`): annidarne uno dentro un
// bottone che ne ha gia' uno li accende tutti e due insieme. Una riga, un
// tooltip — e visto che il gesto ormai si vede (la riga e' un bottone), quel
// tooltip lo si spende per il dato, non per istruzioni sull'uso.
function _netRowTip(u, p){
    const occ = (!u || !u.cidr) ? t('floor.hintBadCidr')
        : u.capacity ? t('floor.netsOccTip',{used:Number(u.usedCount), cap:Number(u.capacity), pct:Number(u.pct)})
        : t('floor.netsOccTipV6',{n:Number(u.usedCount)});
    // «Usati» ora comprende le prenotazioni: se ce ne sono va detto QUI, o la riga
    // fa un numero alto sotto una rete con due apparati e non si spiega da sola.
    const res = (u && Number(u.reservedCount)) ? ` · ${t('floor.netsOccTipReserved',{n:Number(u.reservedCount)})}` : '';
    const occAll = occ + res;
    return p && p.source === 'dcim' ? `${occAll} · ${t('floor.netFromDcim')}` : occAll;
}

function _netOccCellHtml(u){
    if(!u || !u.cidr) return `<span class="net-prow-bar empty"></span><span class="net-prow-occ bad"><i class="fas fa-triangle-exclamation"></i></span>`;
    const cap = u.capacity || 0;
    if(!cap) return `<span class="net-prow-bar empty"></span><span class="net-prow-occ">${Number(u.usedCount)} IP</span>`;
    const near = u.pct >= 90;
    const docColor = near ? '#f5a623' : '#00d4ff';
    // Minimo visibile: sotto l'1% (una /24 con due host) il riempimento sarebbe
    // sub-pixel, e «quasi vuota» diventerebbe indistinguibile da «vuota». 2px e'
    // la convenzione del segno minimo, non un arrotondamento del dato: la cifra
    // accanto resta quella vera, e il tooltip pure.
    const pxDoc = u.documentedCount ? Math.max(2, Math.round((u.documentedCount / cap) * 52)) : 0;
    const pxDhcp = u.dhcpOnlyCount ? Math.max(2, Math.round((u.dhcpOnlyCount / cap) * 52)) : 0;
    return `<span class="net-prow-bar${near?' near':''}"><i style="width:${Number(pxDoc)}px;background:${docColor}"></i><i style="width:${Number(pxDhcp)}px;background:#f5a623"></i></span>
                    <span class="net-prow-occ">${Number(u.usedCount)}/${Number(cap)}</span>`;
}

// Quello che il DCIM dichiara di una rete importata: stato e descrizione, se ci
// sono. Condivisa fra la riga compatta della card VLAN e il dettaglio di «Reti».
function _netDcimHintHtml(p){
    if(p.source !== 'dcim' || (!p.status && !p.description && !p.scope)) return '';
    const st = p.status ? `${t('floor.netStatus')}: <span>${escapeHTML(p.status)}</span>` : '';
    const de = p.description ? `${t('floor.netDesc')}: <span>${escapeHTML(p.description)}</span>` : '';
    const am = p.scope ? `${t('floor.netScope')}: <span>${escapeHTML(p.scope)}</span>` : '';
    return `<div class="vlan-ipam-hint">${[st, am, de].filter(Boolean).join(' · ')}</div>`;
}

// Le opzioni della tendina VLAN: `—` piu' la palette. Una VLAN dichiarata ma fuori
// palette resta in elenco — nasconderla farebbe sparire il valore alla prima resa.
function _netVlanOptionsHtml(vid){
    const vids = Object.keys(store.state.vlanColors).map(Number).filter(Number.isFinite);
    if(vid != null && !vids.includes(vid)) vids.push(vid);
    vids.sort((a,b)=>a-b);
    return [`<option value=""${vid==null?' selected':''}>${t('floor.netNoVlanOpt')}</option>`]
        .concat(vids.map(v => `<option value="${Number(v)}"${v===vid?' selected':''}>VLAN ${Number(v)}${store.state.vlanNames?.[v]?` · ${escapeHTML(store.state.vlanNames[v])}`:''}</option>`))
        .join('');
}

// Chi risponde all'INDIRIZZO del gateway. Sta qui e non nella card VLAN perché è
// qui che l'indirizzo si scrive: dire «non risponde nessuno» in una sezione dove
// quel valore non si vede è un avviso che non si può eseguire.
// L'apparato è un'altra cosa dall'indirizzo — il primo lo si va ad aprire, il
// secondo lo si scrive nei client — e la card VLAN lo dichiara col suo selettore.
function _netGwDeviceHtml(gw){
    if(!gw) return '';
    const dev = _l3DeviceForIp(gw);
    return dev
        ? `<div class="vlan-ipam-hint"><i class="fas fa-server"></i> ${t('floor.gwDeviceIs',{name:`<span>${escapeHTML(dev.name || dev.id || '')}</span>`})}</div>`
        : `<div class="vlan-ipam-hint warn" data-tip="${t('floor.gwDeviceNoneTip')}"><i class="fas fa-triangle-exclamation"></i> ${t('floor.gwDeviceNone')}</div>`;
}

// Il dettaglio della rete aperta: com'e' fatta. La VLAN e' una tendina (— = nessuna),
// il gateway un chip, il DNS un campo — perche' un gateway la sua rete la trova per
// CONTENIMENTO, e 1.1.1.1 non cade dentro la rete che serve.
function _netDetailHtml(p, usage){
    const key = prefixKey(p.cidr);
    const vid = _netVid(p);
    const gw = String(p.gateway||'').trim();
    // Dove cade DAVVERO il gateway: `prefixForIp` vince col piu' specifico, come una
    // tabella di routing. Se non e' questa rete, si dice quale — e' una
    // misconfigurazione vera, non un capriccio dell'interfaccia.
    const gwHome = (gw && !usage.gatewayOk) ? prefixForIp(store.state, gw) : null;
    return `<div class="net-detail">
                  <div class="net-detail-hd">
                    <span>${t('floor.netDetailOf',{cidr:`<b>${escapeHTML(p.cidr||'')}</b>`})}</span>
                    <button type="button" class="net-detail-x" data-act="prefix-expand" data-key="${escapeHTML(key)}" data-tip="${t('floor.netDetailClose')}"><i class="fas fa-chevron-up"></i></button>
                  </div>
                  <div class="vlan-ipam-fields" style="margin-left:0">
                    <div class="prop-group" style="grid-column:1/-1">
                      <label data-tip="${t('floor.netCidrTip')}" data-tip-wrap>${t('floor.netCidr')}</label>
                      <input value="${escapeHTML(p.cidr||'')}" placeholder="192.168.20.0/24" inputmode="text"
                             data-change="prefix-field" data-key="${escapeHTML(key)}" data-field="cidr">
                    </div>
                    <div class="prop-group">
                      <label>VLAN</label>
                      <select data-change="prefix-field" data-key="${escapeHTML(key)}" data-field="vlan">${_netVlanOptionsHtml(vid)}</select>
                    </div>
                    <div class="prop-group">
                      <label>${t('floor.netName')}</label>
                      <input value="${escapeHTML(p.name||'')}" placeholder="${t('floor.netPhName')}" data-change="prefix-field" data-key="${escapeHTML(key)}" data-field="name">
                    </div>
                    <div class="prop-group" style="grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:10px">
                      <label style="margin:0" data-tip="${t('floor.netContainerTip')}" data-tip-wrap>${t('floor.netContainer')}</label>
                      <label class="toggle-sw">
                        <input type="checkbox" ${isContainerPrefix(p)?'checked':''} data-change="prefix-container" data-key="${escapeHTML(key)}">
                        <span class="toggle-track"></span>
                      </label>
                    </div>
                    <div class="prop-group" style="grid-column:1/-1">
                      <label>${t('f.gatewayIp')}</label>
                      ${gw ? `<div class="net-chipfield">
                          <span class="net-chip${usage.gatewayOk?'':' bad'}">
                            <span class="net-chip-cidr">${escapeHTML(gw)}</span>
                            <button type="button" class="net-chip-x" data-act="prefix-clear" data-key="${escapeHTML(key)}" data-field="gateway" data-tip="${t('floor.netGwClear')}"><i class="fas fa-trash-alt"></i></button>
                          </span>
                        </div>
                        ${usage.gatewayOk?'':`<div class="vlan-ipam-hint warn">${gwHome ? t('floor.gwInOther',{ip:`<b>${escapeHTML(gw)}</b>`,cidr:`<b>${escapeHTML(gwHome.cidr)}</b>`}) : t('floor.gwInNone',{ip:`<b>${escapeHTML(gw)}</b>`})}</div>`}
                        ${_netGwDeviceHtml(gw)}`
                        : `<input value="" placeholder="${t('floor.phGateway',{vid:vid==null?'':vid})}" data-change="prefix-field" data-key="${escapeHTML(key)}" data-field="gateway">`}
                    </div>
                    <div class="prop-group" style="grid-column:1/-1">
                      <label>DNS</label>
                      <input value="${escapeHTML(p.dns||'')}" placeholder="${t('floor.phDns')}" data-change="prefix-field" data-key="${escapeHTML(key)}" data-field="dns">
                    </div>
                    ${_netDcimHintHtml(p)}
                    ${usage.cidr ? _ipamOccHtml(usage, vid, key) : ''}
                  </div>
                </div>`;
}

// L'elenco del piano: una riga per rete, ordinata per indirizzo, con la nota di
// conflitto sotto la SECONDA delle due che si sovrappongono. Le stringhe sono
// quelle del report L3 (`l3.overlapRow*`): stesso fatto, stesse parole — due
// formulazioni dello stesso conflitto divergerebbero alla prima modifica.
// Ogni riga e' CLICCABILE e apre il dettaglio della sua rete, che si espande
// subito sotto: l'elenco e' l'unico posto dove le reti si vedono, e una seconda
// lista degli stessi prefissi (i chip che stavano sopra) diceva due volte la
// stessa cosa senza aggiungerci niente.
// Ordine dentro una riga aperta: la riga, l'eventuale conflitto (una sola frase),
// poi il dettaglio — cosi` l'avviso resta attaccato alla coppia che descrive.
function _netPlanHtml(rows, usageByKey, overlaps, ctx){
    const state = store.state;
    const clash = new Set();
    const noteAfter = new Map();   // chiave della SECONDA rete → conflitti da stampare sotto
    for(const o of overlaps){
        const ka = prefixKey(o.a.cidr), kb = prefixKey(o.b.cidr);
        clash.add(ka); clash.add(kb);
        if(!noteAfter.has(kb)) noteAfter.set(kb, []);
        noteAfter.get(kb).push(o);
    }
    // L'intestazione: nominare le colonne e' cio' che rende leggibile «2/254» senza spenderci una frase sotto. La regola d'ordinamento
    // vive sul titolo della colonna che ordina. Header e righe condividono la stessa griglia `1fr auto`: nell'header, al posto del
    // cestino, un pulsante-fantasma INVISIBILE riserva la stessa larghezza → le colonne restano allineate senza numeri magici.
    const _ghostDel = `<button type="button" class="net-prow-del toolbar-btn" style="visibility:hidden" tabindex="-1" aria-hidden="true"><i class="fas fa-trash-alt"></i></button>`;
    const out = [`<div class="net-pline net-phead-line">
                    <div class="net-phead">
                      <span data-tip="${t('floor.netsPlanHint')}" data-tip-wrap>${t('floor.netsColNet')}</span>
                      <span>VLAN</span>
                      <span class="net-phead-occ">${t('floor.netsColOcc')}</span>
                    </div>${_ghostDel}
                  </div>`];
    // Due reti della STESSA VLAN una dopo l'altra stanno nello stesso blocco: la VLAN si scrive sulla prima, e tra le righe non c'e' linea.
    const vids = rows.map(_netVid);
    rows.forEach((p, i) => {
        const key = prefixKey(p.cidr);
        const vid = vids[i];
        const u = usageByKey.get(key) || {};
        const sel = store._prefixOpen.has(key);
        const cont = vid != null && i > 0 && vids[i - 1] === vid;          // continua il blocco della riga di sopra
        const joins = vid != null && i < rows.length - 1 && vids[i + 1] === vid && !sel;   // e la riga di sotto continua il suo
        // La provenienza sta DENTRO la cella dell'indirizzo, non accanto: da fratello sarebbe un SECONDO figlio della griglia e le
        // righe importate dal DCIM avrebbero VLAN, barra e frazione slittate di una colonna.
        const label = escapeHTML(String(p.name || (cont ? '' : (vid != null ? (state.vlanNames?.[vid] || '') : '')) || ''));
        // le icone dei tipi della VLAN stanno PRIMA della pillola, sulla stessa riga (in uno spazio fisso: le pillole restano incolonnate);
        // il nome, sotto l'indirizzo
        const roles = (vid != null && !cont) ? _roleIconsHtml(_vlanRoles(state, vid)) : '';
        const sub = label ? `<span class="net-prow-sub"><span class="net-prow-name">${label}</span></span>` : '';
        const slot = (html) => `<span class="net-prow-roles-slot">${html}</span>`;
        const vlanCell = vid == null ? `<span class="net-prow-vlancell">${slot('')}<span class="net-prow-novlan">${escapeHTML(t('floor.netNoVlanPill'))}</span></span>`
            : (cont ? '<span class="net-prow-cont"></span>' : `<span class="net-prow-vlancell">${slot(roles)}${_vlanBadgeHtml(vid)}</span>`);
        out.push(`<div class="net-pline${joins?' joined':''}">
                    <button type="button" class="net-prow${clash.has(key)?' clash':''}${sel?' sel':''}${u.cidr?'':' bad'}${cont?' cont':''}" data-act="prefix-expand" data-key="${escapeHTML(key)}" data-vid="${vid==null?'':Number(vid)}" data-tip="${escapeHTML(_netRowTip(u, p))}" data-tip-wrap>
                      <span class="net-prow-cidr">${escapeHTML(p.cidr||'')}${p.source==='dcim'?`<span class="drift-net-tag is-decl"><i class="fas fa-database"></i></span>`:''}</span>
                      ${vlanCell}
                      ${_netOccCellHtml(u)}
                      ${sub}
                    </button>
                    <button type="button" class="net-prow-del toolbar-btn" data-act="prefix-del" data-key="${escapeHTML(key)}" data-tip="${t('floor.netDelete')}"><i class="fas fa-trash-alt"></i></button>
                  </div>`);
        for(const o of (noteAfter.get(key) || [])){
            out.push(`<div class="net-clashnote">⚠ ${t(o.identical?'l3.overlapRowSame':'l3.overlapRow',{sa:`<b>${escapeHTML(o.a.cidr)}</b>`, sb:`<b>${escapeHTML(o.b.cidr)}</b>`})}</div>`);
        }
        if(sel){
            out.push(_netDetailHtml(p, u));
            if(vid != null) out.push(_vlanBlockHtml(state, vid, ctx.netsOfVlan.get(vid) || 0, ctx.l3rows));
        }
    });
    // In fondo, le VLAN senza nessuna rete (solo L2)
    for(const vid of ctx.vlanOnly){
        const ipam = _vlanIpam(vid);
        const open = _vlanOpen.has(vid);
        out.push(_vlanOnlyRowHtml({ vid, color: state.vlanColors[vid] || '#8b949e', name: escapeHTML(state.vlanNames?.[vid] || ''), open,
                                    orphan: [ipam?.gateway, ipam?.dns].filter(Boolean).join(' · '), roles: _vlanRoles(state, vid) }));
        if(open) out.push(_vlanBlockHtml(state, vid, 0, ctx.l3rows));
    }
    return out.join('');
}

// Il filtro dell'elenco: una rete si trova per indirizzo, nome, numero o nome della sua VLAN; una VLAN senza rete per numero o nome.
// `mode` toglie dall'elenco il tipo di riga che non c'entra. Funzione pura: la provano i test senza il pannello.
export function filterNetsAndVlans(state, rows, vlanOnly, filter){
    const q = String(filter?.q || '').trim().toLowerCase();
    const mode = filter?.mode || 'all';
    const vlanText = (v) => v == null ? '' : `vlan ${v} ${state.vlanNames?.[v] || ''}`;
    const hit = (txt) => !q || txt.toLowerCase().includes(q);
    return {
        rows: mode === 'vlanOnly' ? [] : rows.filter(p => {
            const v = _netVid(p);
            if(mode === 'noVlan' && v != null) return false;
            return hit(`${p.cidr || ''} ${p.name || ''} ${vlanText(v)}`);
        }),
        vlanOnly: mode === 'noVlan' ? [] : vlanOnly.filter(v => hit(vlanText(v))),
    };
}

function _netsFilterHtml(total, nNoNet, nNoVlan){
    const pill = (mode, label, n) => `<button type="button" class="nets-fpill${_netFilter.mode === mode ? ' on' : ''}" data-act="nets-filter" data-mode="${mode}" aria-pressed="${_netFilter.mode === mode}">${escapeHTML(label)} <b>${Number(n)}</b></button>`;
    const pills = (nNoNet || nNoVlan) ? `<div class="nets-fpills">${pill('all', t('floor.netsFilterAll'), total)}${nNoNet ? pill('vlanOnly', t('floor.netsFilterNoNet'), nNoNet) : ''}${nNoVlan ? pill('noVlan', t('floor.netsFilterNoVlan'), nNoVlan) : ''}</div>` : '';
    return `<div class="nets-filter">
              <div class="nets-search"><i class="fas fa-search" aria-hidden="true"></i><input type="search" data-input="nets-search" value="${escapeHTML(_netFilter.q)}" placeholder="${escapeHTML(t('floor.netsSearchPh'))}" aria-label="${escapeHTML(t('floor.netsSearchPh'))}" autocomplete="off"></div>
              ${pills}
            </div>`;
}

// La fisarmonica intera: «Reti» e «VLAN» in UNA sola. Va costruita DENTRO il memo IPAM per-frame: calcola l'occupazione per ogni rete,
// e senza memo ognuna ri-scandirebbe nodi e lease.
function _netsSectionHtml(state){
    const rows = _sortedPrefixes(state);
    const usageByKey = new Map();
    for(const p of rows) usageByKey.set(prefixKey(p.cidr), _ipamUsageForPrefix(p.cidr, p.gateway || ''));
    const overlaps = findSubnetOverlaps(rows, _parseCidrInfo);
    const bad = String(store._netsBad || '');
    // quante reti ha ogni VLAN, e quali VLAN non ne hanno nessuna
    const netsOfVlan = new Map();
    for(const p of rows){ const v = _netVid(p); if(v != null) netsOfVlan.set(v, (netsOfVlan.get(v) || 0) + 1); }
    const vlanOnly = Object.keys(state.vlanColors).map(Number).filter(Number.isFinite).filter(v => !netsOfVlan.has(v)).sort((a, b) => a - b);
    // L3-lite: il report calcolato UNA volta (non per scheda) per la riga «Instradata da». Si legge `byVlan`: la scheda chiede «chi
    // instrada questa VLAN», e l'SVI e' uno solo anche quando la VLAN porta un IPv4 e un IPv6.
    let l3rows = {};
    try { if(typeof _l3Compute === 'function') l3rows = _l3Compute(false).byVlan || {}; } catch(_){}
    const nVlans = new Set([...netsOfVlan.keys(), ...vlanOnly]).size;
    // la colonna della VLAN ha uno spazio PRIMA della pillola per le icone dei suoi tipi (20px l'una, quante ne ha la VLAN che ne ha di
    // piu'): cosi' le pillole e le colonne a destra restano incolonnate su tutte le righe
    const maxIcons = Math.max(0, ...[...netsOfVlan.keys()].map(v => Object.values(_vlanRoles(state, v)).filter(Boolean).length));
    const preview = `${t('floor.netsVlansCount',{n:rows.length,v:nVlans})}${overlaps.length?` · ${t('floor.netsConflicts',{n:overlaps.length})}`:''}`;
    const empty = !rows.length && !vlanOnly.length;
    // il filtro: un modo il cui conteggio e' sceso a zero (rete cancellata) torna a «Tutte»
    const nNoVlan = rows.filter(p => _netVid(p) == null).length;
    if((_netFilter.mode === 'vlanOnly' && !vlanOnly.length) || (_netFilter.mode === 'noVlan' && !nNoVlan)) _netFilter.mode = 'all';
    const shown = filterNetsAndVlans(state, rows, vlanOnly, _netFilter);
    const nothing = !empty && !shown.rows.length && !shown.vlanOnly.length;
    return `<details class="props-collapsible props-primary" ${_propsSectionIsOpen('floor-nets')?'open':''} data-toggle="props-section" data-section="floor-nets" data-nets="${Number(rows.length)}" data-vlans="${Number(nVlans)}">
              <summary class="props-collapsible-head"><span><i class="fas fa-diagram-project"></i> ${t('floor.netsSection')}</span><span class="props-collapsible-preview${overlaps.length?' warn':''}">${preview}</span><i class="fas fa-chevron-down props-collapsible-chevron"></i></summary>
              <div class="props-collapsible-body">
                ${empty ? '' : `<div style="display:flex;justify-content:flex-end;gap:6px;margin-bottom:6px;flex-wrap:wrap">
                  ${rows.length ? `<button class="toolbar-btn" style="margin:0" data-tip="${t('floor.clearAllNetsTip')}" data-act="nets-clear-all"><i class="fas fa-trash-alt" style="margin-right:6px"></i>${t('floor.clearAllNets')}</button>` : ''}
                  ${Object.keys(state.vlanColors).length ? `<button class="toolbar-btn" style="margin:0" data-tip="${t('floor.clearAllVlansTip')}" data-act="vlan-clear-all"><i class="fas fa-trash-alt" style="margin-right:6px"></i>${t('floor.clearAllVlans')}</button>` : ''}
                </div>`}
                ${empty ? '' : _netsFilterHtml(rows.length + vlanOnly.length, vlanOnly.length, nNoVlan)}
                <div class="net-plan" style="--net-roles:${Number(maxIcons) * 20}px">
                  ${nothing ? `<div class="nets-fnone">${escapeHTML(t('floor.netsFilterNone'))}</div>` : _netPlanHtml(shown.rows, usageByKey, overlaps, { netsOfVlan, vlanOnly: shown.vlanOnly, l3rows })}
                </div>
                <div class="net-addrow${bad?' bad':''}">
                  <input type="text" value="${escapeHTML(bad)}" placeholder="${t('floor.netsPh')}">
                  <button class="toolbar-btn primary" data-act="nets-add"><i class="fas fa-plus"></i> ${t('floor.addNet')}</button>
                </div>
                ${bad?`<div class="vlan-ipam-hint warn">${t('floor.netsBad')}</div>`:''}
                <div class="vlan-addrow">
                  <input type="number" id="new-vlan-id" placeholder="ID" aria-label="${escapeHTML(t('floor.addVlan'))}">
                  <input type="color" id="new-vlan-color" value="#00d4ff">
                  <button class="toolbar-btn primary" style="margin:0" data-act="vlan-add"><i class="fas fa-plus"></i> ${t('floor.addVlan')}</button>
                </div>
              </div>
            </details>`;
}

// Contesto progetto / nessuna selezione (ramo else).
export function _renderFloorProps(panel){
        const state = store.state;
        // ─────────────────────────────────────────────────────────────
        // Contesto progetto — pannello a fisarmoniche.
        // Pattern uniforme con gli altri pannelli proprieta'.
        // Default open: Immagine, VLAN. Default closed: Colori, Etichette.
        // NB: auto-poll SNMP e rinnovo IP (DHCP) vivono ora nel popover
        // "Automazioni rete" in header (renderAutomationMenu), non qui.
        // Stato persistito in localStorage via setPropsSectionState.
        // ─────────────────────────────────────────────────────────────
        const _bgPreview = state.bgImage
            ? `<span class="props-collapsible-preview" style="color:var(--active-color)">${t('floor.mapLoaded')}${state.bgImageLocked?' · 🔒':''}</span>`
            : `<span class="props-collapsible-preview" style="color:var(--text-muted)">${t('floor.noMap')}</span>`;
        const _panelHeader = _buildPropsHeader(
            t('floor.title'),
            t('floor.subtitle'),
            'fa-map',
            `<span class="props-toggles">${_propsToggleButtonsHtml({ reset: true })}</span>`,
            'props-title-upper'
        );
        let h = _panelHeader;
        // «Reti» e «VLAN» sono UNA sezione. Il calcolo sta dentro il memo IPAM per-frame (F6): l'occupazione di OGNI rete, e il report L3
        // per la scheda della VLAN, si fanno con una sola scansione di nodi e lease per resa. Bare + typeof guard: se assente, resa piu'
        // lenta ma corretta.
        if(typeof _ipamMemoBegin === 'function') _ipamMemoBegin();
        try {
            h += _netsSectionHtml(state);
        } finally {
            if(typeof _ipamMemoEnd === 'function') _ipamMemoEnd();
        }
        h+=projectRulesHtml(_propsSectionIsOpen('floor-rules'));   // rinnovo IP, salvataggio, fotografia: le regole di QUESTO progetto
        h+=healthThresholdsSectionHtml(_propsSectionIsOpen('floor-health'));
        h+=`<details class="props-collapsible props-primary" ${_propsSectionIsOpen('floor-bgimage')?'open':''} data-toggle="props-section" data-section="floor-bgimage">
              <summary class="props-collapsible-head"><span><i class="fas fa-map"></i> ${t('floor.imgSection')}</span>${_bgPreview}<i class="fas fa-chevron-down props-collapsible-chevron"></i></summary>
              <div class="props-collapsible-body">
                <div class="prop-group" style="margin-bottom:10px">
                  <button class="panel-skin-btn primary row-btn"
                          data-act="map-upload">
                    <i class="fas fa-upload"></i>
                    ${state.bgImage?t('floor.replaceMap'):t('floor.importMap')}
                  </button>
                </div>
                ${state.bgImage?`
                <div class="prop-group" style="${state.bgImageLocked?'opacity:0.38;pointer-events:none':''}">
                  <label>${t('f.bgScale')}</label>
                  <div style="display:flex;align-items:center;gap:6px;margin-top:4px">
                    <button class="zoom-btn" style="background:var(--panel-bg);border:1px solid var(--panel-border);border-radius:4px;padding:4px 9px" data-act="bg-scale-step" data-delta="-0.05"><i class="fas fa-minus"></i></button>
                    <input id="bg-scale-slider" type="range" min="0.1" max="5" step="0.05"
                           value="${(state.bgImageScale||1).toFixed(2)}"
                           style="flex:1;accent-color:var(--accent)"
                           data-input="bg-scale">
                    <button class="zoom-btn" style="background:var(--panel-bg);border:1px solid var(--panel-border);border-radius:4px;padding:4px 9px" data-act="bg-scale-step" data-delta="0.05"><i class="fas fa-plus"></i></button>
                    <span id="bg-scale-lbl" style="font-size:var(--fs-sm);min-width:42px;text-align:right">${Math.round((state.bgImageScale||1)*100)}%</span>
                  </div>
                  <button class="toolbar-btn row-btn" style="margin-top:6px" data-act="bg-scale-reset"><i class="fas fa-undo"></i> ${t('floor.reset100')}</button>
                </div>
                <div class="prop-group" style="margin-bottom:10px">
                  <button class="panel-skin-btn row-btn${state.bgImageLocked?' primary':''}"
                          data-act="bg-lock-toggle">
                    <i class="fas ${state.bgImageLocked?'fa-lock':'fa-lock-open'}"></i>
                    ${state.bgImageLocked?t('floor.mapLocked'):t('floor.lockScale')}
                  </button>
                </div>
                <div class="prop-group" style="margin-bottom:10px">
                  <label>${t('floor.mapOpacity')}</label>
                  <div style="display:flex;align-items:center;gap:6px;margin-top:4px">
                    <i class="fas fa-circle-half-stroke" style="color:var(--text-muted);font-size:var(--fs-sm)"></i>
                    <input id="bg-opacity-slider" type="range" min="0.05" max="1" step="0.05"
                           value="${(state.bgImageOpacity ?? 0.4).toFixed(2)}"
                           style="flex:1;accent-color:var(--accent)"
                           data-input="bg-opacity">
                    <span id="bg-opacity-lbl" style="font-size:var(--fs-sm);min-width:42px;text-align:right">${Math.round((state.bgImageOpacity ?? 0.4) * 100)}%</span>
                  </div>
                </div>
                <div class="row-pair">
                  <button class="toolbar-btn row-btn" ${state.bgImageLocked?'disabled':''} data-act="bg-fit"><i class="fas fa-expand-arrows-alt"></i> ${t('floor.fitCanvas')}</button>
                  <button class="toolbar-btn danger row-btn" data-act="bg-clear"><i class="fas fa-trash"></i> ${t('floor.removeMap')}</button>
                </div>`:''}
                <div class="prop-group" style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:10px;border-top:1px solid var(--panel-border);padding-top:10px">
                  <label style="margin:0">${t('floor.grid')}</label>
                  <label class="toggle-sw">
                    <input type="checkbox" ${state.gridHidden?'':'checked'} data-change="floor-grid">
                    <span class="toggle-track"></span>
                  </label>
                </div>
                <div class="prop-notes-header"><i class="fas fa-palette"></i> ${t('floor.colorsSection')}</div>
                <div class="prop-group"><label>${t('f.floorBg')}</label><input type="color" value="${escapeHTML(state.uiColors?.floorBg||'#0d1117')}" data-change="ui-color" data-uikey="floorBg"></div>
                <div class="prop-group"><label>${t('f.rackBg')}</label><input type="color" value="${escapeHTML(state.uiColors?.rackBg||'#ffffff')}" data-change="ui-color" data-uikey="rackBg"></div>
                <div class="prop-notes-header"><i class="fas fa-tag"></i> ${t('floor.labelsSection')}</div>
                <div class="prop-group" style="display:flex;align-items:center;justify-content:space-between;gap:10px">
                  <label style="margin:0">${t('f.abbrevNames')}</label>
                  <label class="toggle-sw" data-tip="${t('f.abbrevNamesTip')}">
                    <input type="checkbox" ${state.abbrevNames?'checked':''} data-change="abbrev-names">
                    <span class="toggle-track"></span>
                  </label>
                </div>
              </div>
            </details>`;
        panel.innerHTML=h;
        _enableManualValueInProps(panel);
        applyFloorTiles(panel);
        _clearPropsTab();
}

// Chiamato dal dispatcher renderProps() (app-properties.js, ancora classic).
expose({ _renderFloorProps, openNetInNets, openVlanInFloor });

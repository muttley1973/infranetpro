import { win, expose } from './_bridge.js';
import { showConfirm } from './app-core.js';
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { escapeHTML, uid, normalizeMacAddress } from './app-util.js';
import { recognizeModel } from './app-device-types.js';   // riconoscimento modello a scansione (proposta)
import { markDirty, pushHistory, takeSnapshot, recordSnapshot, renderCables, _showToast, _nextNodeId, _vlanIpam, logAudit, getNodeDisplayName } from './app.js';   // ritiro ponte: funzioni del nucleo (ex win.*)
import { _ensureVlanColor, updateVlanIpam } from './app-vlan-autopoll.js';   // associazione VLAN↔subnet dallo scan (declare-first)
import { prefixesOf } from '../lib/ipam-model.js';   // le VLAN note includono quelle citate da un prefisso
import { segmentKey, _parseCidrInfo, _ipInCidr } from '../lib/cidr.js';   // la rete di un indirizzo: una definizione sola
import { markFromRead, fillFromRead, confirmFromRead, markFilledFromRead } from '../lib/field-provenance.js';   // la regola: chi scrive per conto di una lettura ne registra la provenienza
import { renderAll } from './app-render-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { TYPES, typeName, typeShort } from './app-types.js';   // ritiro ponte fase 1: catalogo tipi (ex TYPES) + nome localizzato
import { nodeLabelParts } from '../lib/node-label.js';   // etichetta leggibile quando il nome sarebbe l'IP (che ha già la sua colonna)
import { focusNode, switchRack } from './app-search-zoom-rack.js';   // ritiro ponte: funzioni rack/zoom/search (ex win.*)
import { _isLeafEndpoint, _autoLinkEndpoint, _recordDiscoveryObservation, _persistObservations } from './app-autolink.js';   // ritiro ponte: funzioni nucleo/tipi/autolink (ex win.*)
import { _discIndexNode, _discVendorFromMac, _discRememberVendor, _discIdentitySource, _discIdentityServices, _discFindExistingDevice, _discBuildExistingIndexes, _discTouchNodeIdentity, _discRememberAddresses, _discImportedName, _discMacIsNextHop, _loadDeepScanPref, _saveDeepScanPref, _discSanitizeDeviceClass, _discRememberClassHint, _discHasStrongIdentity, _discCanAutoRetype, _discInvalidateExistingIndexes, _discMarkIpMacConflict, _discConfidenceScore } from './app-discovery-classify.js';   // ritiro ponte: funzioni topo/discovery/vlan/snmp (ex win.*)
import { _findFreeU } from './app-topology-crawl.js';   // ritiro ponte: funzioni getter/label/props/disc (ex win.*)
import { registerChangeActions, registerClickActions, registerInputActions } from './app-delegation.js';   // ASSE B: checkbox "seleziona tutti" Scopri via data-change; bottone "Nuova ricerca" via data-act; il campo delle reti via data-input
import { splitScanTargets, hasScanTarget, toggleScanTarget } from '../lib/scan-ranges.js';   // la lista di intervalli: la STESSA lettura che il server usa per il piano
import { communityHints, communityFor, groupRangesByCommunity } from '../lib/scan-community-hints.js';   // la community per rete e quella suggerita dagli apparati gia' documentati
import { enhancePwFields } from './app-pw-reveal.js';   // l'occhio «mostra» anche sulle community per rete
import { enableColumnResize } from './app-col-resize.js';   // colonne della tabella Scopri trascinabili + scorrimento orizzontale
import { macKey } from '../lib/mac-class.js';   // la chiave di un MAC: una definizione sola, la stessa del server
import { isJunkHostName } from '../lib/host-name.js';   // «dc-01» e' un nome, un UUID/MAC no: la regola sta in un posto solo, testata

// Nome DISPLAY per la tabella Scopri e per il nome del nodo importato. L'utente legge la
// RIGA (Nome -> Vendor -> Tipo, gia' in colonne separate) e fa l'abbinamento da solo:
// quindi il Nome deve essere l'IDENTIFICATIVO piu' specifico del device, e MAI il tipo
// (ridondante) ne' il vendor (colonna Vendor). Il MODELLO ha PRIORITA' sull'hostname (tranne per un
// apparato SNMP con un nome leggibile: li' il nome e' una scelta e il modello no, v. _discDisplayName):
// e' l'identita' di PRODOTTO (SHIELD, RLC-810A, Mediapad M5) mentre l'hostname e' spesso
// un default generico (SRV mDNS "Android.local", name ONVIF "IPC-BO") che lo mascherava.
//   1. MODELLO annunciato, ripulito (mDNS `md`/`ty`, UPnP modelName, ONVIF hardware):
//      "SHIELD Android TV"->"Shield", "HUAWEI Mediapad M5"->"Mediapad M5", "RLC-810A".
//   2. hostname REALE se leggibile (Sinology.local, GS1900) — non UUID/blob/auto-ID/generico
//   3. l'IP come riferimento stabile e univoco quando non c'e' ne' modello ne' hostname.
function _discIsJunkHost(h){ return isJunkHostName(h); }
// Descrittori di CLASSE/SERVIZIO generici (UPnP/DLNA) — "WPS Access Point", "Internet Gateway
// Device", "MediaRenderer": la funzione del device, NON la sua identita' -> non usarli come nome.
// Vendor-neutral (termini standard). Tieni in sync con lib/discovery-mdns.js isGenericDeviceName.
const _DISC_GENERIC_NAMES = new Set([
    'accesspoint','wpsaccesspoint','ap','wirelessap','wirelessaccesspoint',
    'gateway','gatewaydevice','internetgatewaydevice','residentialgateway','homegateway',
    'broadbandgateway','router','wirelessrouter','broadbandrouter','wandevice','landevice',
    'mediarenderer','mediaserver','digitalmediarenderer','digitalmediaserver','dmr','dms',
    'dlna','dlnarenderer','dlnaserver','upnpdevice','upnprootdevice','rootdevice',
    'basicdevice','wfadevice','device','unknown','generic','network','localhost',
    'smarttv','tv','printer','scanner','camera','ipcamera',
    'android','androidtv','raspberrypi','localdomain','esp','esp32','esp8266',
    // valori-icona Bonjour `_device-info` (NON modelli reali; i Mac veri hanno il suffisso versione)
    'xserve','rackmac','macpro','powermac','macmini','imac','macbook','appletv',
]);
function _discIsGenericName(s){
    const x = String(s||'').toLowerCase().replace(/\.local\.?$/,'').replace(/[^a-z0-9]/g,'');
    return !x || _DISC_GENERIC_NAMES.has(x);
}
// Ripulisce il modello per usarlo come NOME: toglie il vendor iniziale (gia' in colonna,
// es. "NVIDIA SHIELD"->"SHIELD", "HUAWEI Mediapad M5"->"Mediapad M5") e i descrittori di
// TIPO in coda (ridondanti con la colonna Tipo, es. "SHIELD Android TV"->"SHIELD").
function _discCleanModel(model, vendor){
    let m = String(model||'').trim();
    if(!m) return '';
    // Prefissi-vendor da togliere (il vendor e' gia' in colonna): la PRIMA parola del vendor
    // ("Hewlett Packard"->"Hewlett") E l'ACRONIMO se multi-parola ("Hewlett Packard"->"HP").
    // Derivati dalla stringa vendor -> vendor-neutral, nessun marchio hardcoded.
    const _esc = s => s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const vWords = String(vendor||'').trim().split(/\s+/).filter(Boolean);
    const prefixes = [];
    if(vWords[0]) prefixes.push(vWords[0]);
    if(vWords.length >= 2) prefixes.push(vWords.map(w=>w[0]).join(''));
    for(const p of prefixes){
        if(p.length >= 2) m = m.replace(new RegExp('^\\s*'+_esc(p)+'\\b[\\s-]*', 'i'), '');
    }
    m = m.replace(/\s+(android\s*tv|google\s*tv|smart\s*tv|media\s*player|streaming\s*(?:stick|player|box)|network\s*camera|ip\s*camera|webcam|printer|scanner)\s*$/i, '');
    return m.trim();
}
// Etichetta della colonna NOME. ⚠️ NON è `_discDisplayName`: quella ricade
// sull'IP quando non trova né modello né hostname, e nella tabella l'IP ha già
// una colonna sua — ripeterlo due volte per riga non aggiunge niente e toglie
// spazio proprio dove servirebbe. Qui si riusa `lib/node-label.js`, la stessa
// lib che la planimetria usa per lo stesso identico problema: quando il nome
// mancherebbe compone dal MISURATO (tipo + marca, «IoT-AzureWave») e lascia
// l'indirizzo a chi lo mostra — cioè la colonna IP.
// `derived` dice se la riga è composta da noi: la si stampa più tenue, con le
// stesse classi della mappa, perché non è un nome dichiarato da nessuno.
function _discRowLabel(d, type){
    const p = nodeLabelParts(
        { name: _discDisplayName(d), ip: d && d.ip, ip6: d && d.ip6, brand: d && d.vendor },
        { typeName: typeShort(type), vendor: d && d.vendor }
    );
    return p;
}

function _discDisplayName(d){
    if(!d) return '';
    // Modello ESATTO: SNMP ENTITY-MIB (switch/router/NAS che lo espongono) o mDNS/UPnP/ONVIF.
    const model = _discCleanModel(d.snmpModel || (d.mdns && d.mdns.model) || '', d.vendor);
    const host = String(d.hostname || d.netbiosName || '').trim();
    const hostOk = !!host && !_discIsJunkHost(host) && !_discIsGenericName(host);
    // Un apparato che ha risposto a SNMP e' gestito da qualcuno: il suo nome e' una SCELTA (sysName,
    // o il DNS che l'amministratore gli ha dato), mentre il modello e' uguale per tutti quelli dello
    // stesso tipo. Dodici «Catalyst 2960» in colonna non dicono quale sia quale: il nome si'.
    // Il modello resta il primo dove l'hostname e' un default generico (mDNS «Android.local», ONVIF).
    if(d.snmpReachable && hostOk) return host;
    if(model && !_discIsGenericName(model)) return model;
    if(hostOk) return host;
    return String(d.ip || '').trim();
}

// ============================================================
// DISCOVERY FRONTEND
// UI discovery, rendering risultati, crawl topology e import.
// Estratto da app.js lasciando in app.js gli helper condivisi
// con altre aree, come win._guessType.
// ============================================================

// i18n con fallback letterale. Legge win.t dal ponte (NON importa `t`: c'è un
// `const t` LOCALE in _discRenderTable che lo shadowa — vedi LEZIONE app-topology-crawl).
// _dt() resta chiamabile ovunque, anche nelle funzioni con shadowing.
function _dt(key, fallback, vars){ return (typeof win.t === 'function') ? win.t(key, vars) : fallback; }

// Nome localizzato del tipo device: punto unico in app-types.js (`typeName`).

// Pre-selezione: NON spuntare di default le righe a confidenza bassissima — i
// "fantasmi" solo-ping (~10%) prodotti dall'artefatto ping-sweep quando il gateway
// risponde "host unreachable" con exit-code 0 (task_977d2930). Restano VISIBILI (in
// grigio) e selezionabili a mano, ma fuori dall'import di default. Verificato sul lab
// con lo scorer reale: i device reali stanno >=20% (endpoint on-segment ~40%, SNMP
// >=57%, off-segment ARP-SNMP ~20%), i fantasmi ping-only ESATTAMENTE a 10% → 15
// separa senza falsi negativi. Un host con anche solo un MAC (ARP) parte da ~22%.
const DISC_PRESELECT_MIN_CONF = 15;

// ── Associazione VLAN ↔ subnet dal dialogo «Scopri» (declare-first, bidirezionale) ──
// «Scopri» e il pannello VLAN condividono LO STESSO dato: la subnet. Il campo VLAN
// del dialogo evita di digitarla due volte.
//  · all'INDIETRO: scegli una VLAN GIÀ dichiarata → il suo subnet riempie l'intervallo;
//  · in AVANTI: indichi una VLAN (anche nuova) → alla scansione la subnet finisce in
//    ipam.vlans[vid].subnet (la VLAN si crea nella palette se non c'è).
// Manual-first: opzionale (vuoto = solo scan); la subnet dichiarata NON si sovrascrive
// mai in silenzio (fill-if-empty; se differisce, solo un avviso). La community NON
// entra mai nel pannello (è una credenziale per-device, regole anti-leak).

// VLAN note al progetto (palette ∪ nomi ∪ IPAM), con nome ed eventuale subnet dichiarata.
function _discKnownVlans(){
    const st = store.state || {};
    const ids = new Set();
    for(const k of Object.keys(st.vlanColors || {})) ids.add(+k);
    for(const k of Object.keys(st.vlanNames || {})) ids.add(+k);
    for(const k of Object.keys((st.ipam && st.ipam.vlans) || {})) ids.add(+k);
    for(const p of prefixesOf(st)) if(p.vlan != null) ids.add(+p.vlan);   // una VLAN esiste anche se ha solo un prefisso
    return [...ids].filter(v => v >= 1 && v <= 4094).sort((a,b)=>a-b).map(vid => ({
        vid,
        name: (st.vlanNames && st.vlanNames[vid]) || '',
        subnet: (typeof _vlanIpam === 'function' && (_vlanIpam(vid) || {}).subnet) || '',
    }));
}

// VID VLAN effettivo scelto: dal <select>, o dal campo "Nuova VLAN" quando è
// selezionata l'opzione __new__. null se nessuno / fuori range 1..4094.
function _discEffectiveVlanId(){
    const sel = document.getElementById('disc-vlan');
    const v = sel ? sel.value : '';
    if(v === '__new__'){
        const ni = document.getElementById('disc-vlan-new');
        const n = parseInt(ni && ni.value, 10);
        return (n >= 1 && n <= 4094) ? n : null;
    }
    const n = parseInt(v, 10);
    return (n >= 1 && n <= 4094) ? n : null;
}

// (Ri)popola il <select> VLAN: «— nessuna —», le VLAN note (nome + subnet dichiarata),
// «Nuova VLAN…» in coda. Azzera anche il campo id-nuova e l'hint.
function _discPopulateVlanList(){
    const sel = document.getElementById('disc-vlan');
    const wrap = document.getElementById('disc-vlan-new-wrap');
    const ni = document.getElementById('disc-vlan-new');
    if(ni) ni.value = '';
    if(wrap) wrap.style.display = 'none';
    if(sel){
        sel.innerHTML = '';
        const none = document.createElement('option');
        none.value = ''; none.textContent = _dt('disc.vlanNone', '— nessuna —');
        sel.appendChild(none);
        for(const v of _discKnownVlans()){
            const o = document.createElement('option');
            o.value = String(v.vid);
            o.textContent = 'VLAN ' + v.vid + (v.name ? ' — ' + v.name : '') + (v.subnet ? ' · ' + v.subnet : '');
            sel.appendChild(o);
        }
        const nw = document.createElement('option');
        nw.value = '__new__'; nw.textContent = _dt('disc.vlanNewOpt', 'Nuova VLAN…');
        sel.appendChild(nw);
        sel.value = '';
    }
    _discRenderVlanHint();
}

// Cambio del <select> (o del campo "Nuova VLAN"): mostra/nasconde il campo id per la
// VLAN nuova e, ALL'INDIETRO, riempie l'intervallo col subnet dichiarato (se vuoto).
function _onDiscVlanChange(el){
    const sel = document.getElementById('disc-vlan');
    const isNew = !!sel && sel.value === '__new__';
    const wrap = document.getElementById('disc-vlan-new-wrap');
    if(wrap) wrap.style.display = isNew ? '' : 'none';
    if(isNew && el === sel){ const ni = document.getElementById('disc-vlan-new'); if(ni){ ni.value = ''; ni.focus(); } }
    const vid = _discEffectiveVlanId();
    if(vid && !isNew){
        const known = _discKnownVlans().find(v => v.vid === vid);
        const sub = document.getElementById('disc-subnet');
        if(known && known.subnet && sub && !sub.value.trim()){ sub.value = known.subnet; _discAfterRangesChange(); }   // il testo e' cambiato da fuori: caselle e altezza lo seguono
    }
    _discRenderVlanHint();
}

function _discRenderVlanHint(){
    const el = document.getElementById('disc-vlan-hint'); if(!el) return;
    // Con piu' reti nell'elenco l'associazione a UNA VLAN non ha un senso (a quale rete?): il campo e' spento e il suggerimento lo dice.
    if(splitScanTargets((document.getElementById('disc-subnet') || {}).value || '').length > 1){ el.textContent = _dt('disc.vlanOneOnly','Vale per una rete sola: disattivata con più reti.'); return; }
    const vid = _discEffectiveVlanId();
    if(!vid){ el.textContent = ''; return; }
    const known = _discKnownVlans().find(v => v.vid === vid);
    if(!known){ el.textContent = _dt('disc.vlanNew', 'nuova VLAN ' + vid, { vid }); return; }
    let txt = 'VLAN ' + vid + (known.name ? ' — ' + known.name : '');
    if(known.subnet) txt += ' · ' + known.subnet;
    el.textContent = txt;
}

// Alla SCANSIONE: se una VLAN è indicata, dichiara la subnet scansionata nel pannello.
// Fill-if-empty: se la VLAN ha già una subnet DIVERSA non la tocca (e lo segnala).
function _declareScanSubnetToVlan(rangeText){
    const vid = _discEffectiveVlanId();
    if(!vid) return;
    // `rangeText` = LA rete scansionata (con piu' reti l'associazione non vale e arriva vuota); senza argomento, il campo com'e'.
    const raw = rangeText !== undefined ? rangeText : ((document.getElementById('disc-subnet') || {}).value || '');
    const cidr = (typeof subnetInputToCidr === 'function') ? subnetInputToCidr(raw) : '';
    if(!cidr) return;   // niente subnet parsabile da dichiarare
    const existing = (typeof _vlanIpam === 'function' && (_vlanIpam(vid) || {}).subnet) || '';
    if(existing === cidr) return;   // già dichiarata identica → nulla da fare
    if(existing && existing !== cidr){
        _showToast(_dt('disc.vlanKept', `VLAN ${vid}: subnet ${existing} già dichiarata (non modificata)`, { vid, subnet: existing }), 'warn');
        return;
    }
    if(typeof pushHistory === 'function') pushHistory();
    if(typeof _ensureVlanColor === 'function') _ensureVlanColor(vid);
    if(typeof updateVlanIpam === 'function') updateVlanIpam(vid, 'subnet', cidr);   // markDirty + renderProps
    _showToast(_dt('disc.vlanDeclared', `VLAN ${vid}: subnet ${cidr} dichiarata nel pannello`, { vid, subnet: cidr }), 'ok');
}

function openDiscovery(prefillCidr){
    // Il driver resta su 'auto' (rilevamento unificato v2c + v3): NON lo
    // sovrascriviamo col driver di un device esistente, altrimenti un solo
    // device v2c già in mappa disabiliterebbe il rilevamento v3.
    // ⚠️ La community NON si precompila piu' dal PRIMO apparato del progetto che ne ha una: con piu' community era un caso, e mandava
    // a una rete nuova la credenziale di un'altra. Ora la propone, per rete e da confermare, chi sa dove sono gli apparati (v. «Community
    // per rete» qui sotto): quelli gia' documentati NELLA rete che si scansiona.
    // prefillCidr (opzionale): quando l'utente lancia "Scopri rete" dalla sezione
    // "Reti del progetto" del report Verifica, la subnet arriva già compilata — resta
    // comunque una scansione ESPLICITA (l'utente preme Scansiona, con la sua cadenza
    // anti-IDS). Manual-first: nessuno scan parte da solo.
    if(prefillCidr){
        const sub = document.getElementById('disc-subnet');
        if(sub) sub.value = String(prefillCidr).trim();
    }
    const rack = store.state.racks.find(r=>r.id===store.state.currentRack);
    document.getElementById('disc-rack-name').textContent = rack?.name || _dt('pnl.disc.noRackSelected','(nessun rack selezionato)');
    document.getElementById('disc-progress').innerHTML='';
    _discShowSetupPhase();   // apre sempre in fase SETUP (form visibile, tabella nascosta)
    const deepOpt = document.getElementById('disc-deep-scan');
    if(deepOpt) deepOpt.checked = _loadDeepScanPref();
    const pingOnlyBox = document.getElementById('disc-ping-only');
    if(pingOnlyBox) pingOnlyBox.checked = false;   // non si ricorda: una scansione senza SNMP e' una scelta di QUESTA volta
    const ibtn = document.getElementById('disc-import-btn');
    if(ibtn) ibtn.disabled = true;
    _discPopulateVlanList();   // campo VLAN: datalist delle VLAN note + reset campo/hint
    store._discResults=[];
    store._discSelMap={};
    store._discTypeMap={};
    // La tabella e' il quarto posto dove vive la scansione precedente: se non la si
    // svuota, «si riparte puliti» e' vero per tre cose su quattro e le righe di
    // prima restano a schermo (nascoste) fino al primo render della prossima.
    _discClearTable();
    store._discRunning=false;
    store._discImporting=false;
    document.getElementById('disc-overlay').classList.add('open');
    _discAfterRangesChange();   // il campo puo' arrivare gia' pieno (prefill, o la lista di prima): altezza, caselle, campo VLAN
    _discRenderNets();          // le reti conosciute: quelle della macchina e le dichiarate nel progetto
    _discEnableColResize();
}

// Colonne trascinabili: si prepara all'APERTURA (idempotente) e non al boot,
// così l'etichetta della maniglia esce nella lingua corrente anche se l'utente
// l'ha cambiata dopo il caricamento. I default combaciano con 07-modals.css:
// se cambiano lì vanno cambiati anche qui, altrimenti lo scorrimento orizzontale
// parte alla larghezza sbagliata. La colonna 3 (Nome) è l'elastica, la 1 (spunta)
// è troppo stretta perché valga la pena.
function _discEnableColResize(){
    enableColumnResize(document.querySelector('#disc-results-table-wrap .disc-scan-table'), {
        varPrefix: 'disc-col',
        defaults: { 1:34, 2:92, 4:124, 5:132, 6:154, 7:206 },
        elastic: 3,
        elasticFloor: 200,   // sotto i 200px la colonna Nome coi badge non si legge
        skip: [1],
        storageKey: 'infranet.discCols.v1',
        label: _dt('disc.colResize','Trascina per allargare · doppio clic per rimettere la larghezza iniziale'),
    });
}

function closeDiscovery(){
    document.getElementById('disc-overlay').classList.remove('open');
    if(window._discScanAbort){ window._discScanAbort.abort(); window._discScanAbort=null; }
    if(window._discCrawlAbort){ window._discCrawlAbort.abort(); window._discCrawlAbort=null; }
    store._discRunning = false;
    store._discImporting = false;
    _discPopHide();
    _discClearCommunityState();   // la community per rete non sopravvive alla chiusura
}

// DUE FASI nello stesso modale (decisione utente: scan e risultati SEPARATI, non
// accorpati): SETUP = form + opzioni (modale stretto, bottone "Scansiona");
// RISULTATI = solo la tabella (modale largo, bottoni "Nuova ricerca" + "Aggiungi").
// Il form sparisce quando arrivano i risultati; "Nuova ricerca" ci riporta.
function _discShowSetupPhase(){
    _discGrpOff.clear(); _discPopHide();
    const ov = document.getElementById('disc-overlay');
    const setup = document.getElementById('disc-setup');   if(setup) setup.style.display='';
    document.getElementById('disc-results').style.display='none';
    ov.classList.remove('disc-has-results');   // modale compatta
    document.getElementById('disc-scan-btn').style.display='';
    const fs0=document.getElementById('disc-foot-sum'); if(fs0) fs0.style.display='';
    _discRenderFootSummary();
    const nb=document.getElementById('disc-new-search'); if(nb) nb.style.display='none';
    const ib=document.getElementById('disc-import-btn'); if(ib) ib.style.display='none';
    const mb=document.getElementById('disc-merge-btn'); if(mb) mb.style.display='none';
}
function _discShowResultsPhase(){
    const ov = document.getElementById('disc-overlay');
    const setup = document.getElementById('disc-setup');   if(setup) setup.style.display='none';
    document.getElementById('disc-results').style.display='';
    ov.classList.add('disc-has-results');       // modale larga per la tabella
    document.getElementById('disc-scan-btn').style.display='none';
    const fs0=document.getElementById('disc-foot-sum'); if(fs0) fs0.style.display='none';
    const nb=document.getElementById('disc-new-search'); if(nb) nb.style.display='';
    const ib=document.getElementById('disc-import-btn'); if(ib) ib.style.display='';
}

// Wrapper chiamato dal click sull'overlay scuro (sfondo del modal).
// Se c'e' una scansione/import in corso, NON chiude e non aborta nulla:
// l'utente puo' aver cliccato fuori per sbaglio. Per interrompere
// esplicitamente serve usare il bottone "Annulla" o la X.
function _closeDiscoveryOverlayClick(){
    if(store._discRunning || store._discImporting){
        if(typeof _showToast === 'function'){
            _showToast(_dt('msg.ui.scanInProgress','Scansione in corso. Usa "Annulla" per interrompere.'), 'warn');
        }
        return;
    }
    closeDiscovery();
}

// ── Piu' reti per scansione: il piano, le sue note, le reti conosciute ─────────────────────────────
// Il piano lo calcola il server (expandSubnet = UNA definizione di «intervallo valido»; lib/scan-ranges.js = UNA di «come si spezza la
// lista»): la pagina non rilegge niente, mostra. Le reti si scansionano una dopo l'altra (anti-IDS: mai in parallelo).
// Una richiesta del dialogo CON UNA SCADENZA: senza, un server che non risponde lascerebbe il campo «in corso» per sempre.
async function _discFetchJson(url, opts, ms){
    const ctl = new AbortController();
    const to = setTimeout(() => ctl.abort(), ms);
    try{
        const r = await fetch(url, { ...(opts || {}), signal: ctl.signal });
        return await r.json();
    }finally{ clearTimeout(to); }
}
async function _discFetchPlan(raw){
    return _discFetchJson('/api/discover/plan', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ ranges: raw }) }, 15000);
}

// '' se si puo' partire; altrimenti il motivo, gia' in HTML. Una voce sbagliata ferma TUTTO: non si scansiona «il resto» lasciando un
// refuso alle spalle. Una voce sola e sbagliata dice il messaggio di sempre.
function _discPlanProblemHtml(plan){
    const err = (s) => `<span class="tm-err">${s}</span>`;
    if(!plan || !plan.ok) return err(`${_dt('disc.error','Errore')}: ${escapeHTML((plan && plan.error) || '')}`);
    const lim = plan.limits || {};
    if(plan.tooManyRanges) return err(escapeHTML(_dt('disc.tooManyRanges','Troppe reti nell\'elenco: il massimo è {max}.',{ max: lim.ranges })));
    if(plan.invalid.length){
        if(plan.invalid.length === 1 && !plan.ranges.length && !plan.skipped.length) return err(`${_dt('disc.error','Errore')}: ${escapeHTML(plan.invalid[0].error)}`);
        return plan.invalid.map(i => err(escapeHTML(_dt('disc.rangeFailed','{range}: {error}',{ range: i.text, error: i.error })))).join('<br>');
    }
    if(!plan.ranges.length) return err(_dt('disc.enterRange','Inserisci un range di rete.'));
    if(plan.tooMany) return err(escapeHTML(_dt('disc.tooManyHosts','{total} indirizzi in tutto: il massimo per una scansione è {max}. Togli qualche rete.',{ total: plan.total, max: lim.hosts })));
    return '';
}

// Doppioni, voci contenute in altre e sovrapposizioni: si DICE cosa non si e' rifatto, non si tace.
function _discPlanNotesHtml(plan){
    const lines = [];
    for(const s of (plan.skipped || [])){
        lines.push(s.reason === 'duplicate'
            ? _dt('disc.planDuplicate','{range} è già nell\'elenco: scansionata una volta sola.',{ range: s.text })
            : _dt('disc.planContained','{range} è già compresa in {in}: non rifatta.',{ range: s.text, in: s.in }));
    }
    for(const o of (plan.overlaps || [])) lines.push(_dt('disc.planOverlap','{a} e {b} hanno {n} indirizzi in comune: nei risultati compaiono una volta sola.',{ a: o.a, b: o.b, n: o.hosts }));
    if(!lines.length) return '';
    return `<div style="color:var(--text-muted);font-size:var(--fs-xs);margin-top:6px">${lines.map(l => escapeHTML(l)).join('<br>')}</div>`;
}

// Le reti che non si sono potute scansionare, col perche' (le altre sono andate avanti).
function _discFailedRangesHtml(failed){
    if(!failed.length) return '';
    const list = failed.map(f => f.range + (f.error ? ' (' + f.error + ')' : '')).join('; ');
    return `<div class="tm-err" style="margin-top:6px">${escapeHTML(_dt('disc.rangesFailed','{n} reti non scansionate — {list}',{ n: failed.length, list }))}</div>`;
}

// «Reti conosciute»: una casella per rete. Righe = { cidr, scannable, reason, meta }; una rete non scansionabile si vede ma non si spunta,
// e il suggerimento dice perche'.
function _discNetsHtml(rows){
    const head = `<div class="disc-net-h"><span></span><span>${escapeHTML(_dt('disc.colNet','Rete'))}</span><span>${escapeHTML(_dt('disc.colFrom','Da dove'))}</span><span class="disc-net-hosts">${escapeHTML(_dt('disc.colAddr','Indirizzi'))}</span></div>`;
    return head + rows.map(r => `<label class="disc-net${r.scannable ? '' : ' off'}"${r.scannable ? '' : ` data-tip="${escapeHTML(r.reason || '')}"`}><input type="checkbox" data-change="disc-net" data-cidr="${escapeHTML(r.cidr)}"${r.scannable ? '' : ' disabled'}><span class="disc-net-cidr">${escapeHTML(r.cidr)}</span><span class="disc-net-meta">${escapeHTML(r.meta)}</span><span class="disc-net-hosts">${escapeHTML(r.hosts != null ? String(r.hosts) : '—')}</span></label>`).join('');
}

// Le righe: le reti a cui il server e' collegato (netmask vera) + le subnet DICHIARATE nel progetto (prefissi, quindi anche le VLAN che ne
// hanno uno; solo IPv4, la scansione e' IPv4). La stessa rete in due posti e' UNA riga con tutte e due le provenienze.
async function _discNetRows(){
    const byCidr = new Map();
    const add = (cidr, part, extra) => {
        let e = byCidr.get(cidr);
        if(!e){ e = { cidr, parts: [], hosts: null, scannable: true, reason: '' }; byCidr.set(cidr, e); }
        if(part && !e.parts.includes(part)) e.parts.push(part);
        if(extra) Object.assign(e, extra);
    };
    // Le reti della macchina e il piano delle dichiarate si chiedono INSIEME (e con una scadenza): una risposta lenta dell'una non deve far
    // aspettare l'altra, e un server che non risponde lascia comunque le dichiarate.
    const machineP = _discFetchJson('/api/discover/networks', null, 5000)
        .then(j => (j && j.ok && Array.isArray(j.networks)) ? j.networks : [])
        .catch(() => []);   // server piu' vecchio o rete giu': restano le dichiarate
    const vlanNames = (store.state && store.state.vlanNames) || {};
    const declared = [];
    for(const p of prefixesOf(store.state || {})){
        const c = (typeof subnetInputToCidr === 'function') ? subnetInputToCidr(p && p.cidr) : '';
        if(!c || c.indexOf(':') >= 0) continue;
        const vid = (p.vlan != null && Number.isFinite(+p.vlan)) ? +p.vlan : null;
        declared.push([c, vid != null ? _dt('disc.netDeclaredVlan','VLAN {vid}{name}',{ vid, name: vlanNames[vid] ? ' — ' + vlanNames[vid] : '' }) : _dt('disc.netDeclared','dichiarata nel progetto')]);
    }
    // Quali dichiarate si possono scansionare e quanti host sono: lo dice il PIANO (una definizione sola), a gruppi di 30 voci.
    const toAsk = [...new Set(declared.map(d => d[0]))];
    const info = new Map();
    const infoP = (async () => {
        for(let i = 0; i < toAsk.length; i += 30){
            try{
                const pl = await _discFetchPlan(toAsk.slice(i, i + 30).join(', '));
                if(!pl || !pl.ok || pl.tooManyRanges) continue;
                for(const rg of pl.ranges) info.set(rg.text, { hosts: rg.hosts, scannable: true, reason: '' });
                for(const iv of pl.invalid) info.set(iv.text, { hosts: null, scannable: false, reason: iv.error });
            }catch(_){ /* senza piano si propone comunque: il piano vero lo dira' al via */ }
        }
    })();
    const [machine] = await Promise.all([machineP, infoP]);
    for(const n of machine) add(n.cidr, _dt('disc.netHere','questa macchina · {iface}',{ iface: n.iface }), { hosts: n.hosts, scannable: !!n.scannable, reason: n.reason || '' });
    const fromMachine = new Set(machine.map(n => n.cidr));
    for(const [c, label] of declared) add(c, label, fromMachine.has(c) ? null : (info.get(c) || null));   // se la rete e' anche della macchina, vale cio' che ne ha detto il server
    return [...byCidr.values()].map(e => ({
        cidr: e.cidr, scannable: e.scannable, reason: e.reason,
        meta: [e.parts.join(' · '), e.scannable ? '' : _dt('disc.netTooBig','troppo grande per una scansione')].filter(Boolean).join(' · '),
        hosts: e.scannable ? e.hosts : null,
    }));
}

// Le righe del risultato si aprono e i gruppi si chiudono: lo stato sta qui (per CHIAVE di apparato), non nel DOM, cosi' un nuovo disegno non lo perde.
const _discGrpOff = new Set();    // gruppi chiusi
let _discRecCounts = { same: 0, new: 0, update: 0, check: 0 };   // quanti risultati sono gia' nel progetto, nuovi, da aggiornare, da verificare

let _discNetsSeq = 0;   // una risposta piu' vecchia dell'ultima richiesta (dialogo riaperto) non si disegna
async function _discRenderNets(){
    const seq = ++_discNetsSeq;
    const box = document.getElementById('disc-nets'), list = document.getElementById('disc-nets-list');
    if(!box || !list) return;
    let rows;
    try{ rows = await _discNetRows(); }catch(_){ rows = []; }
    if(seq !== _discNetsSeq) return;
    list.innerHTML = _discNetsHtml(rows);
    box.hidden = rows.length === 0;
    _discSyncNetChecks();
}

// Le caselle seguono il testo (non il contrario): una voce scritta a mano che coincide con una rete conosciuta la spunta da sola.
function _discSyncNetChecks(){
    const f = document.getElementById('disc-subnet'); if(!f) return;
    document.querySelectorAll('#disc-nets-list input[data-cidr]').forEach(cb => { cb.checked = hasScanTarget(f.value, cb.dataset.cidr); });
}

// Dopo OGNI cambio del testo (digitato, spuntato, riempito da una VLAN): altezza del campo, caselle, e campo VLAN (spento con piu' reti).
function _discAfterRangesChange(){
    const f = document.getElementById('disc-subnet'); if(!f) return;
    if(f.scrollHeight > 0){ f.style.height = 'auto'; f.style.height = Math.min(f.scrollHeight + 2, 92) + 'px'; }   // 0 = dialogo ancora chiuso: niente da misurare
    _discSyncNetChecks();
    const multi = splitScanTargets(f.value).length > 1;
    const sel = document.getElementById('disc-vlan');
    if(sel){
        if(multi && sel.value){
            sel.value = '';
            const w = document.getElementById('disc-vlan-new-wrap'); if(w) w.style.display = 'none';
            const ni = document.getElementById('disc-vlan-new'); if(ni) ni.value = '';
        }
        sel.disabled = multi;
    }
    _discRenderVlanHint();
    _discSchedulePlan();   // le righe «Community per rete» seguono le reti del piano
}

// ── Community per rete ─────────────────────────────────────────────────────────────────────────────
// La community e' una credenziale: ogni rete della scansione puo' avere la sua (campo mascherato) e, dove gli apparati GIA' documentati
// in quella rete ne usano una, il dialogo la PROPONE (mai da sola: si usa con un clic). Il valore sta SOLO in memoria — si svuota alla
// chiusura del dialogo, non va nel progetto, in un attributo o in un suggerimento. Vuota = quella del campo «Community SNMP».
let _discRangeCommunity = Object.create(null);   // rete (testo della voce) → community scritta per quella rete
let _discPlanView = null;                        // l'ultimo piano calcolato per il testo del campo: le righe seguono le sue reti
let _discPlanTimer = null, _discPlanSeqV = 0, _discCommSig = '';
// La community con cui ogni indirizzo e' stato SCANSIONATO (indirizzo → community): l'import la usa per gli apparati che aggiunge, invece di
// quella del campo comune (che con le community per rete non e' quella a cui l'apparato ha risposto). Solo in memoria, come le righe per rete.
let _discCommByIp = new Map();

function _discSchedulePlan(){
    clearTimeout(_discPlanTimer);
    _discPlanTimer = setTimeout(_discRefreshPlanView, 300);
}
// Il riepilogo accanto a «Scansiona»: cosa partira' se si preme adesso. Lo stesso piano della scansione (quante reti, quanti indirizzi), il modo
// (SNMP o solo ping) e il ritmo scelti nel dialogo. Si ridisegna a ogni cambio del testo, della velocita' e della spunta «Solo ping».
function _discRenderFootSummary(){
    const el = document.getElementById('disc-foot-sum'); if(!el) return;
    const plan = _discPlanView;
    if(!plan || !plan.ranges.length){ el.textContent = _dt('disc.sumNone','Nessuna rete scelta'); return; }
    if(plan.invalid && plan.invalid.length){ el.textContent = _dt('disc.sumCheck','Controlla le reti scritte'); return; }
    const n = plan.ranges.length, total = plan.total != null ? plan.total : plan.ranges.reduce((s, r) => s + (r.hosts || 0), 0);
    const pace = { normal:'disc.paceFast', stealth:'disc.paceStealth' }[document.getElementById('disc-scan-mode')?.value] || 'disc.paceSafe';
    const paceTxt = _dt(pace, { 'disc.paceFast':'veloce', 'disc.paceStealth':'prudente', 'disc.paceSafe':'bilanciato' }[pace]);
    const pingOnly = !!document.getElementById('disc-ping-only')?.checked;
    el.textContent = [
        n === 1 ? _dt('disc.sumNet1','1 rete') : _dt('disc.sumNetN','{n} reti',{ n }),
        total === 1 ? _dt('disc.sumAddr1','1 indirizzo') : _dt('disc.sumAddrN','{n} indirizzi',{ n: total }),
        pingOnly ? _dt('disc.sumPing','solo ping') : 'SNMP',
        _dt('disc.sumPace','ritmo {pace}',{ pace: paceTxt }),
    ].join(' · ');
}
async function _discRefreshPlanView(){
    const f = document.getElementById('disc-subnet'); if(!f) return;
    const seq = ++_discPlanSeqV;
    if(!splitScanTargets(f.value).length){ _discPlanView = null; _discRenderCommunityRows(); _discRenderFootSummary(); return; }
    let plan;
    try{ plan = await _discFetchPlan(f.value); }catch(_){ plan = null; }
    if(seq !== _discPlanSeqV) return;
    _discPlanView = (plan && plan.ok && Array.isArray(plan.ranges)) ? plan : null;
    _discRenderCommunityRows();
    _discRenderFootSummary();
}

// Una riga per rete del piano. `canUse` = gli apparati documentati ne usano UNA sola e non e' gia' quella del campo (o quella scritta).
function _discCommunityRowsData(){
    const plan = _discPlanView;
    if(!plan) return [];
    const def = (document.getElementById('disc-community') || {}).value || '';
    const hints = communityHints(store.state && store.state.nodes, plan.ranges);
    return plan.ranges.map((r, i) => {
        const h = hints[i];
        const scritta = _discRangeCommunity[r.text] || '';
        return { text: r.text, count: h.count, distinct: h.distinct, canUse: h.distinct === 1 && h.value !== def && h.value !== scritta };
    });
}

// Il suggerimento dei campi «per rete»: dice COSA useranno. «public» non e' un segreto (e' il valore di fabbrica di SNMP): si mostra; qualunque altra
// community del campo comune resta dietro «come sopra», perche' quel campo e' mascherato e il suggerimento no.
function _discCommPh(){
    const v = String((document.getElementById('disc-community') || {}).value || '').trim();
    return v === 'public' ? 'public' : _dt('disc.commSame','come sopra');
}
function _discSyncCommPh(){
    const ph = _discCommPh();
    document.querySelectorAll('#disc-comm-list .disc-comm-in').forEach(i => { i.placeholder = ph; });
}

function _discCommunityRowsHtml(rows){
    return rows.map(r => {
        const note = r.distinct > 1
            ? `<span class="disc-comm-note">${escapeHTML(_dt('disc.commMixed','Documentati qui: {n}, con {k} community diverse',{ n: r.count, k: r.distinct }))}</span>`
            : (r.canUse
                ? `<span class="disc-comm-note">${escapeHTML(_dt('disc.commDocumented','Documentati qui: {n}',{ n: r.count }))}</span><button type="button" class="um-btn disc-comm-use" data-act="disc-comm-use" data-range="${escapeHTML(r.text)}">${escapeHTML(_dt('disc.commUse','Usa la loro community'))}</button>`
                : '');
        return `<div class="disc-comm-row"><span class="disc-comm-range">${escapeHTML(r.text)}</span><input type="password" class="disc-comm-in" autocomplete="new-password" data-input="disc-comm" data-range="${escapeHTML(r.text)}" placeholder="${escapeHTML(_discCommPh())}" aria-label="${escapeHTML(_dt('disc.commAria','Community per {range}',{ range: r.text }))}">${note}</div>`;
    }).join('');
}

// Il blocco compare con piu' reti, o con UNA rete quando c'e' qualcosa da dire sugli apparati documentati. Si ridisegna solo se cambia
// qualcosa (chi sta scrivendo in un campo non ne perde il fuoco). Il valore scritto NON passa dal markup: si rimette a mano, dopo.
function _discRenderCommunityRows(){
    const box = document.getElementById('disc-comm'), list = document.getElementById('disc-comm-list');
    if(!box || !list) return;
    const rows = _discCommunityRowsData();
    const show = rows.length >= 2 || rows.some(r => (r.count > 0 && (r.distinct > 1 || r.canUse)) || _discRangeCommunity[r.text]);   // con UNA rete il blocco resta finche' c'e' una community scritta: sparendo, la scelta veniva scartata in silenzio
    const sig = show ? rows.map(r => `${r.text}|${r.count}|${r.distinct}|${r.canUse ? 1 : 0}`).join(';') : '';
    if(sig === _discCommSig){ box.hidden = !show; return; }
    _discCommSig = sig;
    if(!show){ box.hidden = true; list.innerHTML = ''; return; }
    list.innerHTML = _discCommunityRowsHtml(rows);
    enhancePwFields(list);   // occhio per vedere la community scritta (utile quando non e' «public»)
    list.querySelectorAll('input[data-range]').forEach(i => { i.value = _discRangeCommunity[i.dataset.range] || ''; });
    box.hidden = false;
}

// Alla chiusura del dialogo la community scritta per rete se ne va: una credenziale non resta in una pagina piu' del bisogno.
function _discClearCommunityState(){
    _discRangeCommunity = Object.create(null);
    _discCommByIp = new Map();
    _discPlanView = null;
    _discCommSig = '';
    clearTimeout(_discPlanTimer);
    _discPlanSeqV++;
    const box = document.getElementById('disc-comm'), list = document.getElementById('disc-comm-list');
    if(list) list.innerHTML = '';
    if(box) box.hidden = true;
}

async function runDiscovery(){
    if(store._discRunning) return;
    const subnet  = document.getElementById('disc-subnet').value.trim();
    // Scan universale: il motore prova v1/v2c/v3 e tiene chi risponde (i v3 senza
    // credenziali vengono rilevati e marcati "da configurare"). Niente selettore
    // versione nel dialogo: solo community (per v1/v2c) e timeout.
    const driver  = 'auto';
    const community = document.getElementById('disc-community').value.trim();
    const timeout = parseInt(document.getElementById('disc-timeout').value)||2;
    // Cadenza scansione a 3 livelli: normal (veloce) · safe (throttle leggero, default) ·
    // stealth (serializzata + jitter = anti-IDS vero, ma lenta). Mappa ai flag del backend:
    // safe copre normal+stealth per i timeout gentili; stealth forza la serializzazione.
    const scanMode = document.getElementById('disc-scan-mode')?.value || 'safe';
    const safeMode = scanMode !== 'normal';
    const stealth  = scanMode === 'stealth';
    const deepScan = !!document.getElementById('disc-deep-scan')?.checked;
    _saveDeepScanPref(deepScan);
    // mDNS/SSDP: ascolto multicast del segmento locale per i device a porte chiuse. Opt-in.
    const mdns = !!document.getElementById('disc-mdns')?.checked;
    // «Ignora ping»: sonda SNMP anche gli host muti all'ICMP (firewall/CoPP che filtrano
    // il ping ma rispondono a SNMP). Opt-in, default OFF = comportamento invariato.
    // «Solo ping»: lo sweep senza la fase SNMP (la piu' rumorosa per un IDS). Le due opzioni che DIPENDONO da SNMP — sondare i muti
    // all'ICMP e seguire i vicini LLDP/CDP — non hanno senso senza: restano spente, e dal dialogo sono grigie.
    // «Solo ping» e' una spunta accanto alla Velocita' (il ritmo lo sceglie la tendina): lo sweep senza SNMP.
    const pingOnly = !!document.getElementById('disc-ping-only')?.checked;
    _discLastPingOnly = pingOnly;
    const ignorePing = !pingOnly && !!document.getElementById('disc-ignore-ping')?.checked;
    const expandTopology = !pingOnly && !!document.getElementById('disc-expand-topology')?.checked;
    if(!subnet){ document.getElementById('disc-progress').innerHTML=`<span class="tm-err">${_dt('disc.enterRange','Inserisci un range di rete.')}</span>`; return; }
    // Il PIANO della lista, chiesto al server prima di mandare un solo pacchetto: quali reti si scansionano, quali sono sbagliate (e
    // perche': col motivo di sempre), quali sono doppioni o stanno dentro un'altra, e quanti indirizzi sono in tutto. Una definizione
    // sola di «intervallo valido» (expandSubnet) e una sola di «come si spezza la lista» (lib/scan-ranges.js).
    store._discRunning = true;   // gia' qui: un secondo clic mentre il piano arriva non deve far partire due scansioni
    let plan;
    try{ plan = await _discFetchPlan(subnet); }
    catch(e){ plan = { ok:false, error: e.name==='AbortError' ? _dt('disc.planTimeout','Il server non ha risposto al piano di scansione entro 15 secondi.') : (e instanceof TypeError ? t('msg.net.serverDown') : e.message) }; }
    if(!store._discRunning) return;   // il dialogo si e' chiuso mentre il piano arrivava
    const planProblem = _discPlanProblemHtml(plan);
    if(planProblem){ document.getElementById('disc-progress').innerHTML = planProblem; store._discRunning = false; return; }
    const ranges = plan.ranges.map(r => r.text);
    const planNotes = _discPlanNotesHtml(plan);
    // La community vale PER RETE: la sua, se la persona ne ha scritta una per quella rete (e il blocco si vede: un valore rimasto in
    // memoria per una rete che non compare non si usa di nascosto), altrimenti quella del campo «Community SNMP».
    const overrides = (document.getElementById('disc-comm') || {}).hidden ? {} : _discRangeCommunity;
    const communities = ranges.map(r => communityFor(r, overrides, community));
    _declareScanSubnetToVlan(ranges.length === 1 ? ranges[0] : '');   // declare-first: se una VLAN è indicata, dichiara la subnet nel pannello (solo con UNA rete)

    const btn = document.getElementById('disc-scan-btn');
    btn.disabled=true; btn.innerHTML=`<i class="fas fa-spinner fa-spin"></i> ${_dt('disc.scanning','Scansione…')}`;
    document.getElementById('disc-progress').innerHTML=_dt('pnl.disc.scanInProgress','Scansione in corso...');
    document.getElementById('disc-results').style.display='none';
    document.getElementById('disc-overlay').classList.remove('disc-has-results');   // modale compatta in setup
    const ibtn = document.getElementById('disc-import-btn');
    if(ibtn) ibtn.disabled = true;
    store._discRunning = true;
    store._discSelMap = {};
    store._discTypeMap = {};
    _discClearTable();   // idem qui: una seconda scansione senza chiudere il dialogo

    let scanTimeout=null;
    try{
        // Le reti si scansionano UNA DOPO L'ALTRA, mai in parallelo: la base sweep e' la fase con la firma di scansione (anti-IDS), e un
        // timeout per rete (non uno per tutte) tiene vero il tetto di prima. Una richiesta a /api/discover per rete; i risultati si
        // fondono (un indirizzo una volta sola) e una rete che fallisce si DICE, senza fermare le altre.
        const merged = [];
        const seenIps = new Set();
        const warnings = [];
        const failed = [];
        let totalIps = 0;
        _discCommByIp = new Map();
        const rangeOf = new Map();   // indirizzo → indice della rete che lo ha trovato (per dare al crawl la community giusta)
        const body0 = { driver, timeout, safeMode, stealth, deepScan, mdns, ignorePing, detectSnmp: !pingOnly,
            dhcpLeases: Array.isArray(store._dhcpLeases) ? store._dhcpLeases : [] };
        for(let i = 0; i < ranges.length; i++){
            if(!store._discRunning) break;   // dialogo chiuso: le altre reti non partono
            if(ranges.length > 1){
                // Il «quale di quante» sta nel pulsante con la rotella; sulla riga resta l'indirizzo della rete in corso.
                btn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> ${_dt('disc.netOf','Rete {i} di {n}',{ i:i+1, n:ranges.length })}`;
                document.getElementById('disc-progress').innerHTML = escapeHTML(ranges[i]);
            }
            const scanAbort = new AbortController();
            window._discScanAbort = scanAbort;
            // Furtiva = serializzata + pause: molto piu' lenta → timeout client generoso (10 min)
            // altrimenti abortirebbe su subnet non piccole.
            // Il server sonda anche le porte TCP di chi tace al ping: una /22 vuota costa quasi 80 s, il tetto sta largo.
            scanTimeout = setTimeout(()=>scanAbort.abort(), stealth ? 600000 : (deepScan ? 240000 : 150000));
            let data;
            try{
                const r = await fetch('/api/discover',{method:'POST',headers:{'Content-Type':'application/json'},
                    body:JSON.stringify({ ...body0, community: communities[i], subnet: ranges[i] }),
                    signal:scanAbort.signal});
                data = await r.json();
            }catch(e){
                if(ranges.length === 1 || !store._discRunning) throw e;   // una rete sola (o dialogo chiuso): come sempre, il messaggio sta nel catch qui sotto
                failed.push({ range: ranges[i], error: e.name==='AbortError' ? _dt('disc.aborted','Scansione interrotta: il server non ha risposto in tempo.') : (e instanceof TypeError ? t('msg.net.serverDown') : e.message) });
                continue;
            }finally{
                clearTimeout(scanTimeout);
                window._discScanAbort = null;
            }
            if(!data.ok){
                if(ranges.length === 1){ document.getElementById('disc-progress').innerHTML=`<span class="tm-err">${_dt('disc.error','Errore')}: ${escapeHTML(data.error)}</span>`; return; }
                failed.push({ range: ranges[i], error: data.error || '' });
                continue;
            }
            totalIps += data.total || 0;
            for(const row of (data.results || [])){
                if(row && row.ip){ if(seenIps.has(row.ip)) continue; seenIps.add(row.ip); rangeOf.set(row.ip, i); }
                merged.push(row);
            }
            for(const w of (data.warnings || [])) if(!warnings.some(x => x.code === w.code && x.tool === w.tool)) warnings.push(w);
        }
        for(const [ip, i] of rangeOf) _discCommByIp.set(ip, communities[i]);
        const failNote = _discFailedRangesHtml(failed);
        if(!merged.length && failed.length && failed.length === ranges.length){
            document.getElementById('disc-progress').innerHTML = `<span class="tm-err">${_dt('disc.rangesAllFailed','Nessuna rete scansionata.')}</span>${failNote}`;
            return;
        }

        store._discResults = _discApplySameChassisFold(merged.map(_discEnsureMeta));
        const found1 = store._discResults.filter(d=>d.alive).length;

        _discRenderTable();
        const toolWarn = _discToolWarningsHtml(warnings);
        const baseSummary = _discSummaryHtml(store._discResults) + toolWarn + planNotes + failNote;
        if(found1===0){
            document.getElementById('disc-progress').innerHTML =
                `<span class="tm-err">${_dt('disc.noHostsOn','Nessun host marcato On. Controlla firewall/ICMP o abilita SNMP/HTTP sui dispositivi.')}</span>` + baseSummary;
            return;
        }
        if(!expandTopology){
            document.getElementById('disc-progress').innerHTML =
                `<span class="tm-ok">${_dt('disc.doneBase','Completato - {n} dispositivi trovati (solo discovery base)',{n:`<strong>${found1}</strong>`})}</span>${baseSummary}`
                + _discSnmpZeroHint(store._discResults);
        } else {
            document.getElementById('disc-progress').innerHTML =
                `<span class="tm-ok">${_dt('disc.phase1','Fase 1 - Scansionati {total} IP · {n} trovati',{total:totalIps,n:`<strong>${found1}</strong>`})}</span>` +
                `<span style="color:var(--text-muted);margin-left:10px">${_dt('disc.phase2','Fase 2: espansione topologia LLDP/CDP…')}</span>${baseSummary}`;

            // Il crawl LLDP/CDP puo' durare decine di secondi (poll SNMP per switch +
            // macsuck a fine giro): il pulsante resta in "Espansione…" con la rotella e
            // il progress fa da battito-cardiaco, cosi' NON sembra finito (l'utente stava
            // per chiudere la finestra). La label distinta dalla "Scansione…" della fase 1.
            btn.innerHTML=`<i class="fas fa-spinner fa-spin"></i> ${_dt('disc.expanding','Espansione…')}`;
            // Il crawl parte UNA volta per gruppo di reti con la stessa community (senza community per rete: un gruppo solo, come prima),
            // coi semi di quelle reti. Il filtro dei vicini vale per TUTTE le reti scansionate.
            const groups = groupRangesByCommunity(ranges, communities);
            for(const g of groups){
                const seedRows = store._discResults.filter(d => d.snmpReachable && (groups.length === 1 || g.indexes.includes(rangeOf.has(d.ip) ? rangeOf.get(d.ip) : 0)));
                await _runCrawlPhase(seedRows.map(d => d.ip), driver, g.community, timeout, ranges.join(', '));
                for(const d of store._discResults) if(d.ip && !_discCommByIp.has(d.ip)) _discCommByIp.set(d.ip, g.community);   // i trovati dal crawl: la community del suo gruppo
            }

            const total = store._discResults.length;
            const newViaLldp = total - found1;
            document.getElementById('disc-progress').innerHTML =
                `<span class="tm-ok">${_dt('disc.doneTotal','Completato - {n} dispositivi',{n:`<strong>${total}</strong>`})}` +
                (newViaLldp > 0 ? ` ${_dt('disc.viaSplit','({scan} scan + {lldp} via LLDP/CDP)',{scan:found1,lldp:`<strong>${newViaLldp}</strong>`})}` : '') + `</span>${_discSummaryHtml(store._discResults)}${toolWarn}${planNotes}${failNote}`
                + _discSnmpZeroHint(store._discResults);
        }

    }catch(e){
        if(e.name==='AbortError'){
            document.getElementById('disc-progress').innerHTML=`<span class="tm-err">${_dt('disc.aborted','Scansione interrotta: il server non ha risposto in tempo.')}</span>`;
        } else {
            document.getElementById('disc-progress').innerHTML=`<span class="tm-err">${_dt('disc.error','Errore')}: ${escapeHTML(e instanceof TypeError ? t('msg.net.serverDown') : e.message)}</span>`;
        }
    }finally{
        if(scanTimeout) clearTimeout(scanTimeout);
        window._discScanAbort = null;
        store._discRunning = false;
        btn.disabled=false; btn.innerHTML=`<i class="fas fa-search"></i> ${_dt('disc.scan','Scansiona')}`;
        _discUpdateImportBtn();
    }
}

function _discKey(d){
    return String(d?.ip || d?.hostname || '').trim().toLowerCase();
}

// Etichetta Vendor per la tabella. Se il server ha risolto un vendor (incluso il
// "Private" degli OUI IEEE riservati) lo mostra invariato. Se e' VUOTO ma il MAC e'
// randomizzato (bit locally-administered 0x02, tipico dei BYOD/telefoni con privacy
// MAC) mostra un'etichetta ONESTA invece di "—": non esiste un OUI reale, ma diciamo
// perche'. isRandomizedMac = lib mac-class (window global, caricato prima del bundle).
function _discVendorLabel(d){
    if(d && d.vendor) return d.vendor;
    // Segnale "device personale/BYOD" quando non c'è un OUI reale: MAC randomizzato
    // (bit 0x02) OPPURE IID IPv6 privacy (RFC 4941/7217, da lib/ipv6.js). Etichetta
    // ONESTA invece di "—". Entrambe le fn sono pubblicate su window dal bundle.
    const randMac = d && d.mac && typeof isRandomizedMac === 'function' && isRandomizedMac(d.mac);
    const privIp6 = d && d.ip6 && typeof isPrivacyIid === 'function' && isPrivacyIid(d.ip6);
    if(randMac || privIp6)
        return _dt('disc.vendor.random','Privato · MAC casuale');
    return '—';
}

function _discEnsureMeta(d){
    const row = { ...(d || {}) };
    // MAC in forma canonica (MAIUSCOLO con ':') per TUTTE le sorgenti: lo sweep lo
    // dava gia' maiuscolo, l'ARP-SNMP/crawl minuscolo → in tabella si vedevano case
    // miste e (peggio) lo stesso device sfuggiva a un eventuale dedup per-MAC.
    if(row.mac) row.mac = normalizeMacAddress(row.mac) || row.mac;
    // Sorgente DHCP (lease importato): il server marca dhcpLease/viaProtocol=DHCP.
    // La marchiamo _via:'dhcp' per badge sorgente + stato "Osservato" coerenti.
    if(!row._via && (row.dhcpLease === true || String(row.viaProtocol||'').toUpperCase()==='DHCP')) row._via = 'dhcp';
    // Il vendor autorevole lo manda il SERVER (registro IEEE + plugin per-vendor):
    // lo si impara qui, così resta disponibile anche dove non c'è una riga di
    // scansione — il modale «Adotta» lavora su MAC presi dall'FDB.
    if(row.vendor) _discRememberVendor(row.mac, row.vendor);
    const ouiVendor = _discVendorFromMac(row.mac);
    if(!row.vendor) row.vendor = ouiVendor;
    row.vendorHint = row.vendorHint || ouiVendor || '';
    if(!row.hostname && row.netbiosName) row.hostname = row.netbiosName;
    if(!row.displayName) row.displayName = row.hostname || row.ip || '';
    // CONSOLIDAZIONE — un solo classificatore autorevole. Il SERVER (FusionScorer +
    // engine sysObjectID/OUI + guardrail vendor≠tipo) è ora il motore di riferimento:
    // ci si fida della sua classe ogni volta che ha trovato un segnale REALE — SNMP/
    // objectId, score meta alto, O una confidenza fusion SOPRA il floor dei fallback
    // baseline (15/20/25 = "non so"). Il `_guessType` client resta SOLO come rete di
    // sicurezza quando il server è a livello baseline (device muto/sconosciuto); la
    // `_discSanitizeDeviceClass` resta un raffinamento manual-first (ramo AP, declass).
    // B3 — un SOLO classificatore autorevole: il SERVER. Il FusionScorer restituisce
    // SEMPRE una classe (anche il fallback a bassa confidenza) usando TUTTI i segnali
    // misurati + il guardrail vendor≠tipo; è per costruzione >= dell'euristica sottile
    // del client. Quindi ci si fida della classe server ogni volta che c'è, e il client
    // NON ri-classifica piu' con le sue tabelle regex (era la fonte della divergenza:
    // es. una TV a bassa confidenza riscritta a "switch"). `_guessType` resta SOLO per
    // il caso-limite in cui il server non produce alcuna classe. Gli override
    // MANUAL-FIRST (nodo già nel progetto / hint salvato) vincono sempre, sopra tutto.
    const serverClass = row.deviceClass || row.discovery?.deviceClass || '';
    if(serverClass){
        row.deviceClass = serverClass;
    } else if(!row.deviceClass){
        row.deviceClass = win._guessType(row.descr, row.objectId, row.vendor, row.httpTitle||row.httpsTitle, row.hostname);
    }
    // Override manual-first (tipo di un nodo già esistente / hint utente) — sempre,
    // anche sopra la classe server. Se il server non era autorevole, applica anche il
    // raffinamento regex (ramo AP/declass) come rete di sicurezza sui device muti.
    const _srvSure = !!(row.snmpReachable || row.objectId || (parseInt(row?.classification?.confidence ?? 0,10)||0) > 25);
    const _refined = _discSanitizeDeviceClass(row, { manualOnly: _srvSure });
    if(_refined) row.deviceClass = _refined;
    if(row.discovery) row.discovery.deviceClass = row.deviceClass;
    if(!row.manageability){
        row.manageability = row.snmpReachable ? 'snmp-managed'
            : (row.httpTitle || row.httpsTitle) ? 'web-managed'
            : row.pingReachable ? 'reachable'
            : (Array.isArray(row.smbShares) && row.smbShares.length) || row.netbiosName || row.netbiosGroup || (Array.isArray(row.services) && row.services.length) ? 'service-observed'
            : row.alive ? 'observed'
            : 'observed';
    }
    if(!Array.isArray(row.sources) || !row.sources.length){
        const sources = [];
        if(String(row?.viaProtocol || row?.protocol || '').toUpperCase()==='LLDP') sources.push({id:'lldp',label:'LLDP'});
        else if(String(row?.viaProtocol || row?.protocol || '').toUpperCase()==='CDP') sources.push({id:'cdp',label:'CDP'});
        else if(row.snmpReachable) sources.push({id:'snmp',label:'SNMP'});
        else if(Array.isArray(row.smbShares) && row.smbShares.length) sources.push({id:'smb',label:'SMB'});
        else if(row.netbiosName || row.netbiosGroup) sources.push({id:'netbios',label:'NBT'});
        else if(row.httpTitle || row.httpsTitle) sources.push({id:'http',label:'WEB'});
        else if(row.mac) sources.push({id:'arp',label:'ARP'});
        else if(row.pingReachable) sources.push({id:'ping',label:'PING'});
        row.sources = sources;
    }
    if(!Array.isArray(row.evidences)) row.evidences = [];
    if(!Array.isArray(row.reasonCodes)) row.reasonCodes = [];
    if(!row.confidence || !Number.isFinite(row.confidence.score)){
        const ci = _discConfidenceInfo({ ...row, confidence:null, discovery:null });
        row.confidence = { score: ci.score, level: ci.cls === 'high' ? 'high' : ci.cls === 'mid' ? 'mid' : 'low' };
    }
    row.identityConfidence = row.identityConfidence || row.confidence?.level || 'low';
    row.identitySource = row.identitySource || _discIdentitySource(row);
    if(typeof row.possibleReplacement !== 'boolean') row.possibleReplacement = false;
    if(!Array.isArray(row.notes)) row.notes = [];
    if(!row.discovery) row.discovery = {
        displayName: row.displayName,
        deviceClass: row.deviceClass,
        manageability: row.manageability,
        sources: row.sources,
        evidences: row.evidences,
        confidence: row.confidence,
        identitySource: row.identitySource,
        identityConfidence: row.identityConfidence,
        vendorHint: row.vendorHint,
        possibleReplacement: row.possibleReplacement,
        notes: row.notes,
        reasonCodes: row.reasonCodes,
    };
    // RICONOSCIMENTO modello (proposta, non scrive): entPhysicalModelName ->
    // sysDescr -> mDNS, risolto sul catalogo. Serve alla riga (chip) e, se
    // adottato, all'import. `null` quando nulla aggancia.
    row._modelMatch = recognizeModel(row);
    return row;
}

// Prima di ri-rendere, si tiene da conto cosa aveva scelto l'utente su ogni riga.
// ⚠️ LA RIGA PARLA SOLO PER SE' STESSA, e la sua identita' e' la CHIAVE che porta
// scritta addosso (`data-key`), non la posizione. Leggeva invece il `data-idx` del
// DOM e ci indicizzava `store._discResults`, cioe' l'array di ADESSO: bastava che
// l'array cambiasse fra un render e l'altro perche' la scelta fatta sulla riga N
// finisse sulla chiave di un ALTRO apparato. Succedeva in due modi veri:
//  · alla SECONDA scansione (l'array viene sostituito e le righe di prima sono
//    ancora nel DOM: `runDiscovery` azzera le mappe e rende, non svuota la tabella);
//  · premendo «Dividi» su una riga fusa — `_discFoldSplit` fa uno splice IN MEZZO
//    all'array e ri-rende subito: tutte le righe sotto slittano di posto.
// Con la chiave, una riga vecchia parla al massimo per l'apparato che era lei; se
// quell'apparato nella scansione nuova non c'e', non parla per nessuno.
function _discClearTable(){
    const tbody = document.getElementById('disc-tbody');
    if(tbody) tbody.innerHTML = '';
}

function _discCaptureUiState(){
    document.querySelectorAll('#disc-tbody tr').forEach(tr=>{
        const chk = tr.querySelector('.disc-chk');
        if(!chk) return;
        const key = String(tr.dataset.key || '');
        if(!key) return;
        store._discSelMap[key] = !!chk.checked;
        const sel = tr.querySelector('.disc-type');
        if(sel) store._discTypeMap[key] = sel.value;
    });
}

// «Sono lo stesso apparato»: le righe spuntate diventano una. Per i casi che nessuna lettura puo' decidere
// (un apparato senza matricola ne' SNMP su piu' indirizzi). Si divide col solito segno «+N NIC».
function _discCheckedRows(){
    return [...document.querySelectorAll('.disc-chk:checked')]
        .map(c => store._discResults[parseInt(c.dataset.idx, 10)]).filter(Boolean);
}
// Chi resta: la riga di un apparato gia' documentato, poi una che risponde SNMP, poi la prima.
function _discMergePrimary(rows){
    return rows.find(d => _discFindExistingDevice(d).node) || rows.find(d => d.snmpReachable) || rows[0];
}
export function _discMergeRows(rows, primary){
    const others = rows.filter(d => d !== primary);
    if(!primary || !others.length) return;
    const own = Array.isArray(primary._foldedRows) ? primary._foldedRows : [];
    const added = [];
    for(const d of others){
        added.push(d, ...(Array.isArray(d._foldedRows) ? d._foldedRows : []));
        delete d._foldedRows; delete d._mergeKey;
    }
    for(const r of added){ r._manual = true; delete r._apart; }
    delete primary._apart;
    primary._foldedRows = [...own, ...added];
    primary._mergeKey = 'manual';
    store._discResults = store._discResults.filter(d => !others.includes(d));
    const key = _discKey(primary);
    if(key) store._discSelMap[key] = true;
}
function _discAskMerge(){
    const rows = _discCheckedRows();
    if(rows.length < 2 || store._discRunning || store._discImporting) return;
    const primary = _discMergePrimary(rows);
    const list = rows.map(d => d.ip).join(', ');
    let msg = _dt('disc.merge.ask','Questi {n} indirizzi sono un solo apparato? {ips}. Resta una riga sola ({primary}).',
        { n: rows.length, ips: list, primary: primary.ip });
    const serials = new Set(rows.map(d => String(d.serialNumber || '').trim().toLowerCase()).filter(Boolean));
    if(serials.size > 1) msg += ' ' + _dt('disc.merge.serials','Attenzione: hanno matricole diverse.');
    const nodes = new Set(rows.map(d => _discFindExistingDevice(d).node).filter(Boolean));
    if(nodes.size > 1) msg += ' ' + _dt('disc.merge.twoNodes','Attenzione: nel progetto sono già {n} apparati diversi; si aggiorna solo uno, gli altri restano come sono.', { n: nodes.size });
    showConfirm(msg, () => { _discMergeRows(rows, primary); _discRenderTable(); });
}

// Le caselle: ognuna dice la verita' delle sue righe. «Tutti» e quelle dei gruppi sono DERIVATE (spuntate se lo sono tutte le righe, a meta' se solo alcune);
// il contatore sopra la tabella e il bottone «Aggiungi N selezionati» contano le stesse righe.
function _discSyncChecks(){
    const all = [...document.querySelectorAll('.disc-chk')];
    const on = all.filter(c => c.checked).length;
    const selAll = document.getElementById('disc-selall');
    if(selAll){ selAll.checked = all.length > 0 && on === all.length; selAll.indeterminate = on > 0 && on < all.length; }
    try{
        document.querySelectorAll('.disc-grp-chk').forEach(g => {
            const mine = all.filter(c => { const tr = c.closest ? c.closest('tr') : null; return tr && tr.dataset && tr.dataset.grp === g.dataset.grp; });
            const n = mine.filter(c => c.checked).length;
            g.checked = mine.length > 0 && n === mine.length;
            g.indeterminate = n > 0 && n < mine.length;
        });
    }catch(_){ /* senza gruppi (o senza closest) restano le altre */ }
    const sum = document.getElementById('disc-summary');
    if(sum) sum.textContent = _dt('disc.selCount','{n} selezionati su {m}',{ n: on, m: all.length });
}

function _discUpdateImportBtn(){
    const ibtn = document.getElementById('disc-import-btn');
    if(!ibtn) return;
    const selected = document.querySelectorAll('.disc-chk:checked').length;
    _discSyncChecks();
    if(!store._discImporting) ibtn.innerHTML = '<i class="fas fa-file-import"></i> ' + escapeHTML(selected > 0 ? _dt('disc.addN','Aggiungi {n} selezionati',{ n: selected }) : _dt('pnl.disc.addSelected','Aggiungi selezionati'));
    ibtn.disabled = selected===0 || store._discRunning || store._discImporting;
    const mbtn = document.getElementById('disc-merge-btn');
    if(mbtn) mbtn.style.display = (selected >= 2 && !store._discRunning && !store._discImporting) ? '' : 'none';
}

function _discOnRowToggle(chk){
    const idx = parseInt(chk?.dataset?.idx,10);
    const row = store._discResults[idx];
    const key = _discKey(row);
    if(key) store._discSelMap[key] = !!chk.checked;
    _discUpdateImportBtn();
}

function _discOnTypeChange(sel){
    _discUpdateDest(sel);
    const idx = parseInt(sel?.dataset?.idx,10);
    const row = store._discResults[idx];
    const key = _discKey(row);
    if(key) store._discTypeMap[key] = sel.value;
    _discRememberClassHint(row, sel.value);
}

function _discDestIcon(type){
    return TYPES[type]?.isFloor
        ? `<i class="fas fa-map-location-dot" data-tip="${_dt('disc.tip.toFloor','Verrà inserito in PLANIMETRIA')}" style="color:#3fb950"></i>`
        : `<i class="fas fa-server" data-tip="${_dt('disc.tip.toRack','Verrà inserito nel RACK')}" style="color:#58a6ff"></i>`;
}

function _discUpdateDest(sel){
    const span = sel.parentElement.querySelector('.disc-dest');
    if(span) span.innerHTML = _discDestIcon(sel.value);
}

function _discSourceInfo(d){
    // Candidato ARP-SNMP: badge dedicato (host visto nell'ARP di uno switch, non locale).
    if(d?._via === 'arp') return { label:'ARP', cls:'arp', title:_dt('disc.tip.arpSnmp','Visto nell\'ARP SNMP di uno switch/router — host off-segment, non confermato via ping/SNMP diretto') };
    // Candidato da lease DHCP importato: binding IP/MAC (+ hostname) su tutte le VLAN.
    if(d?._via === 'dhcp') return { label:'DHCP', cls:'dhcp', title:_dt('disc.tip.dhcpSrc','Da un lease DHCP importato — binding IP/MAC autorevole su tutte le VLAN; host non confermato attivo ora (mobile/IoT che puo\' essere in standby)') };
    const srcList = Array.isArray(d?.sources) ? d.sources : Array.isArray(d?.discovery?.sources) ? d.discovery.sources : [];
    const first = srcList[0] || null;
    const reasonCodes = Array.isArray(d?.reasonCodes) ? d.reasonCodes : Array.isArray(d?.discovery?.reasonCodes) ? d.discovery.reasonCodes : [];
    if(first){
        const map = {
            'lldp': { label:'LLDP', cls:'lldp', title:_dt('disc.tip.lldp','Scoperto tramite LLDP da un apparato vicino') },
            'cdp': { label:'CDP', cls:'cdp', title:_dt('disc.tip.cdp','Scoperto tramite CDP da un apparato Cisco/vicino') },
            'xdp': { label:'xDP', cls:'xd', title:_dt('disc.tip.xdp','Scoperto tramite LLDP/CDP da un apparato vicino') },
            'snmp': { label:'SNMP', cls:'snmp', title:_dt('disc.tip.snmp','Risponde a SNMP: dati più affidabili') },
            'http': { label:'WEB', cls:'web', title:_dt('disc.tip.http','Rilevato tramite risposta web / titolo HTTP') },
            'https': { label:'WEB', cls:'web', title:_dt('disc.tip.https','Rilevato tramite risposta web / titolo HTTPS') },
            'deep': { label:'DEEP', cls:'deep', title:_dt('disc.tip.deep','Rilevato tramite scansione TCP profonda') },
            'netbios': { label:'NBT', cls:'deep', title:_dt('disc.tip.netbios','Nome NetBIOS rilevato') },
            'smb': { label:'SMB', cls:'deep', title:_dt('disc.tip.smb','Condivisioni SMB leggibili') },
            'dns': { label:'DNS', cls:'ping', title:_dt('disc.tip.dns','Hostname risolto o confermato') },
            'arp': { label:'ARP', cls:'arp', title:_dt('disc.tip.arp','Rilevato tramite ARP/MAC locale') },
            'ping': { label:'PING', cls:'ping', title:_dt('disc.tip.ping','Host raggiungibile ma senza dettagli di gestione') },
        };
        if(map[first.id]){
            const base = map[first.id];
            return {
                ...base,
                title: reasonCodes.length ? `${base.title} · ${reasonCodes.join(' · ')}` : base.title,
            };
        }
    }
    const proto = String(d?.viaProtocol || d?.protocol || '').toUpperCase();
    if(proto === 'LLDP') return { label:'LLDP', cls:'lldp', title:_dt('disc.tip.lldp','Scoperto tramite LLDP da un apparato vicino') };
    if(proto === 'CDP')  return { label:'CDP',  cls:'cdp',  title:_dt('disc.tip.cdp','Scoperto tramite CDP da un apparato Cisco/vicino') };
    if(d?._via === 'lldp') return { label:'xDP', cls:'xd', title:_dt('disc.tip.xdp','Scoperto tramite LLDP/CDP da un apparato vicino') };
    if(d?.snmpReachable){
        // Badge con la VERSIONE rilevata (v1/v2c/v3), così in fase di selezione
        // si vede subito se e come il device risponde a SNMP.
        const _ver = d.snmpDriver==='snmp-v3' ? 'SNMPv3' : d.snmpDriver==='snmp-v1' ? 'SNMPv1' : 'SNMPv2c';
        return { label:_ver, cls:'snmp', title:`${_dt('disc.tip.snmp','Risponde a SNMP: dati più affidabili')} (${_ver})` };
    }
    if(d?.httpTitle || d?.httpsTitle) return { label:'WEB', cls:'web', title:_dt('disc.tip.http','Rilevato tramite risposta web / titolo HTTP') };
    if(Array.isArray(d?.smbShares) && d.smbShares.length) return { label:'SMB', cls:'deep', title:`${_dt('disc.tip.smb','Condivisioni SMB leggibili')}: ${d.smbShares.map(s=>s.name||s).join(', ')}` };
    if(d?.netbiosName || d?.netbiosGroup) return { label:'NBT', cls:'deep', title:`NetBIOS: ${[d.netbiosName,d.netbiosGroup].filter(Boolean).join(' / ')}` };
    if(Array.isArray(d?.services) && d.services.length) return { label:'DEEP', cls:'deep', title:_dt('disc.tip.deepPorts','Porte TCP aperte rilevate') };
    if(d?.mac) return { label:'ARP', cls:'arp', title:_dt('disc.tip.arp','Rilevato tramite ARP/MAC locale') };
    if(d?.pingReachable) return { label:'PING', cls:'ping', title:_dt('disc.tip.pingIcmp','Host raggiungibile via ICMP/ping') };
    return { label:_dt('disc.reach.seen','VISTO'), cls:'seen', title:_dt('disc.tip.seen','Indizio presente ma host non confermato attivo') };
}

function _discReachabilityInfo(d){
    if(d?.snmpReachable || d?.pingReachable){
        return { label:'On', cls:'on', title:d?.snmpReachable ? _dt('disc.tip.onSnmp','Online confermato da SNMP') : _dt('disc.tip.onPing','Online confermato da ping') };
    }
    if(d?._via === 'arp'){
        return { label:_dt('disc.reach.observed','Osservato'), cls:'seen', title:_dt('disc.tip.arpObserved','Host presente nell\'ARP di uno switch/router SNMP; ping/SNMP diretti non confermati') };
    }
    if(d?._via === 'dhcp'){
        return { label:_dt('disc.reach.observed','Osservato'), cls:'seen', title:_dt('disc.tip.dhcpObserved','Presente in un lease DHCP; ping/SNMP diretti non confermati (host mobile/IoT che puo\' essere in standby)') };
    }
    // ⚠️ Un vicino ANNUNCIATO da LLDP/CDP che non ha risposto non è «Inattivo»:
    // chi lo annuncia lo sta vedendo su una sua porta adesso. Chiamarlo inattivo
    // sarebbe un verdetto sulla PRESENZA ricavato dal silenzio a una CHIAVE.
    if(d?._via === 'lldp' && !d?.snmpReachable){
        return { label:_dt('disc.reach.announced','Annunciato'), cls:'seen', title:_dt('disc.tip.announced','Un apparato vicino lo ha dichiarato via LLDP/CDP — quindi esiste ed è gestito — ma non ha risposto alla nostra interrogazione SNMP. Presenza certa, identità non misurata.') };
    }
    if(d?.alive){
        return { label:_dt('disc.reach.observed','Osservato'), cls:'seen', title:_dt('disc.tip.observed','Rilevato tramite servizio, web, NetBIOS/SMB o altra evidenza; ping/SNMP non confermati') };
    }
    return { label:_dt('disc.reach.inactive','Inattivo'), cls:'off', title:d?.mac ? _dt('disc.tip.inactiveArp','Visto passivamente via ARP/MAC, ma non confermato raggiungibile') : _dt('disc.tip.inactiveNone','Nessun segnale attivo confermato') };
}

/** Qualcosa di AUTOREVOLE ha parlato di questo host?
 *  Cioe': ha risposto lui a SNMP, oppure un vicino l'ha DICHIARATO via LLDP/CDP.
 *  ⚠️ Tutto il resto che alza il punteggio — NetBIOS, SMB, servizi TCP, hostname,
 *  MAC, vendor, ping — sono osservazioni SU di lui, non affermazioni DI lui.
 *  Sommate bene fanno un numero alto, non una lettura: e' la stessa distinzione
 *  qualitativa che lib/linkstate.js applica ai cavi.
 *  ⚠️ Si legge dal RECORD, non dal punteggio, cosi' vale identica sui due rami di
 *  _discConfidenceInfo (quello col livello dal server e quello calcolato qui). */
function _discAuthoritative(d){
    const proto = String(d?.viaProtocol || d?.protocol || '').toUpperCase();
    return !!(d?.snmpReachable || proto === 'LLDP' || proto === 'CDP' || d?._via === 'lldp');
}

function _discConfidenceInfo(d){
    const confObj = d?.confidence || d?.discovery?.confidence;
    if(confObj && Number.isFinite(confObj.score)){
        const cls = confObj.level === 'high' ? 'high' : confObj.level === 'mid' ? 'mid' : 'low';
        const evidences = Array.isArray(d?.evidences) ? d.evidences : Array.isArray(d?.discovery?.evidences) ? d.discovery.evidences : [];
        const reasonCodes = Array.isArray(d?.reasonCodes) ? d.reasonCodes : Array.isArray(d?.discovery?.reasonCodes) ? d.discovery.reasonCodes : [];
        const title = evidences.slice(0, 4).map(e => e.note || e.type || '').filter(Boolean).join(' · ') || reasonCodes.join(' · ') || _dt('disc.tip.estimated','confidenza stimata');
        return {
            label: cls === 'high' ? _dt('disc.conf.high','Alta') : cls === 'mid' ? _dt('disc.conf.mid','Media') : _dt('disc.conf.low','Bassa'),
            cls,
            score: Math.max(0, Math.min(100, parseInt(confObj.score, 10) || 0)),
            title,
        };
    }
    let score = 0;
    const reasons = [];
    const proto = String(d?.viaProtocol || d?.protocol || '').toUpperCase();
    if(proto === 'LLDP' || proto === 'CDP'){ score += 45; reasons.push(`neighbor ${proto}`); }
    else if(d?._via === 'lldp'){ score += 45; reasons.push('neighbor LLDP/CDP'); }
    if(d?.snmpReachable){ score += 35; reasons.push('SNMP ok'); }
    if(d?.hostname){ score += 12; reasons.push('hostname'); }
    if(d?.mac){ score += 12; reasons.push('MAC'); }
    if(d?.vendor){ score += 8; reasons.push('vendor'); }
    if(d?.netbiosName || d?.netbiosGroup){ score += 14; reasons.push('NetBIOS'); }
    if(Array.isArray(d?.smbShares) && d.smbShares.length){ score += Math.min(20, 10 + d.smbShares.length * 3); reasons.push('SMB'); }
    if(d?.httpTitle || d?.httpsTitle){ score += 8; reasons.push('web'); }
    if(Array.isArray(d?.services) && d.services.length){ score += Math.min(18, 6 + d.services.length * 2); reasons.push(_dt('disc.ev.tcpServices','servizi TCP')); }
    if(d?.pingReachable){ score += 10; reasons.push('ping ok'); }
    else if(d?.alive){ score += 4; reasons.push(_dt('disc.ev.serviceSeen','servizio osservato')); }
    score = Math.min(100, score);
    if(score >= 70) return { label:_dt('disc.conf.high','Alta'), cls:'high', score, title: reasons.join(' · ') };
    if(score >= 40) return { label:_dt('disc.conf.mid','Media'), cls:'mid', score, title: reasons.join(' · ') };
    return { label:_dt('disc.conf.low','Bassa'), cls:'low', score, title: reasons.join(' · ') || _dt('disc.tip.fewSignals','pochi segnali raccolti') };
}

/** Il badge di confidenza della riga. Il SEGNO dice da dove viene (notazione
 *  unica, lib/certainty.js), il NUMERO quanto forte e' il voto — sono due
 *  domande e ora hanno due posti.
 *  ⚠️ Prima il livello viveva nel COLORE del badge, e la scala era verde/ambra/
 *  ROSSA: un apparato che la scansione aveva riconosciuto poco veniva dipinto
 *  come un guasto. Non lo e'. Ora il badge e' neutro e il grado sta nel punto.
 *  ⚠️ Punto e non pastiglia: questa e' una LISTA, e la ripetizione fitta vuole il
 *  segno piu' leggero — la stessa scelta del pannello proprieta'. */
function _discConfBadge(d, conf, noTip){
    if (typeof certaintyForDiscovery !== 'function')
        return ` <span class="disc-badge disc-conf"${noTip ? '' : ` data-tip="${escapeHTML(conf.label + ' · ' + conf.title)}"`}>${conf.score}%</span>`;
    const c = certaintyForDiscovery(_discAuthoritative(d));
    const tip = t('cty.' + c.grade) + ' — ' + t('cty.tip.' + c.grade) + ' · ' + conf.title;
    return ` <span class="disc-badge disc-conf"${noTip ? '' : ` data-tip="${escapeHTML(tip)}"`}><span class="cty-mark cty-${escapeHTML(c.grade)}"></span>${conf.score}%</span>`;
}

// Le evidenze che hanno fatto quella certezza, come PILLOLE con la loro icona: stanno nella scheda che si apre dalla certezza, non in riga.
const _DISC_EV_ICON = { mac:'fa-ethernet', vendor:'fa-industry', 'http-title':'fa-globe', 'https-title':'fa-lock', reachability:'fa-signal', dhcp:'fa-id-card',
    hostname:'fa-tag', neighbor:'fa-diagram-project', netbios:'fa-desktop', 'smb-shares':'fa-folder-open', os:'fa-computer', snmp:'fa-network-wired',
    'tcp-services':'fa-plug', 'virtual-nic':'fa-clone' };
function _discEvidencePills(d){
    const ev = Array.isArray(d?.evidences) ? d.evidences : Array.isArray(d?.discovery?.evidences) ? d.discovery.evidences : [];
    return ev.slice(0, 10).map(e => `<span class="disc-pill"><i class="fas ${escapeHTML(_DISC_EV_ICON[e.type] || 'fa-circle-info')}" aria-hidden="true"></i> ${escapeHTML(e.note || e.type || '')}</span>`).join('');
}

function _discSummaryHtml(results, extra={}){
    const rows = results || [];
    const total = rows.length;
    const on = rows.filter(d=>_discReachabilityInfo(d).cls === 'on').length;
    const observed = rows.filter(d=>_discReachabilityInfo(d).cls === 'seen').length;
    const off = total - on - observed;
    const snmp = rows.filter(d=>d.snmpReachable).length;
    const v3cred = rows.filter(d=>d.needsCredentials).length;
    // ⚠️ Il conteggio conta più del badge: una riga sola si nota poco, «8 apparati
    // non hanno risposto a questa chiave» fa rifare la scansione con l'altra
    // community invece di archiviare un parco come non gestito.
    const silent = (typeof countSnmpSilent === 'function')
        ? countSnmpSilent(rows, d => _discDocumentedDriver(d))
        : 0;
    const mac = rows.filter(d=>d.mac).length;
    const web = rows.filter(d=>d.httpTitle || d.httpsTitle).length;
    const deep = rows.filter(d=>Array.isArray(d.services) && d.services.length).length;
    const nbt = rows.filter(d=>d.netbiosName || d.netbiosGroup).length;
    const smb = rows.filter(d=>Array.isArray(d.smbShares) && d.smbShares.length).length;
    const lldp = rows.filter(d=>String(d.viaProtocol || d.protocol || '').toUpperCase()==='LLDP').length;
    const cdp = rows.filter(d=>String(d.viaProtocol || d.protocol || '').toUpperCase()==='CDP').length;
    const xdp = rows.filter(d=>d._via === 'lldp' && !String(d.viaProtocol || d.protocol || '').trim()).length;
    const hi = rows.filter(d=>_discConfidenceInfo(d).cls === 'high').length;
    const mid = rows.filter(d=>_discConfidenceInfo(d).cls === 'mid').length;
    // [key, label, value]: la `key` è stabile (filtro/always-show), la `label` è
    // tradotta. I termini tecnici (On/SNMP/MAC-ARP/WEB/TCP/NetBIOS/SMB/LLDP/CDP/xDP)
    // restano invariati (glossario).
    const chips = [
        ['total', _dt('disc.chip.total','Totale'), total], ['on', 'On', on],
        ['observed', _dt('disc.chip.observed','Osservati'), observed], ['inactive', _dt('disc.chip.inactive','Inattivi'), off],
        ['snmp', 'SNMP', snmp], ['v3cred', _dt('disc.v3cred','v3 da configurare'), v3cred], ['silent', _dt('disc.chip.silent','Muti a questa chiave'), silent], ['mac', 'MAC/ARP', mac], ['web', 'WEB', web],
        ['deep', 'TCP deep', deep], ['nbt', 'NetBIOS', nbt], ['smb', 'SMB', smb], ['lldp', 'LLDP', lldp], ['cdp', 'CDP', cdp], ['xdp', 'xDP', xdp],
        ['hi', _dt('disc.chip.confHigh','Conf. alta'), hi], ['mid', _dt('disc.chip.confMid','Conf. media'), mid],
    ];
    // Il confronto con il progetto (gia' presenti · nuovi · da aggiornare · da verificare): dice cosa succede aggiungendo.
    chips.push(['same', _dt('disc.chip.same','Già nel progetto'), _discRecCounts.same], ['new', _dt('disc.chip.new','Nuovi'), _discRecCounts.new],
        ['update', _dt('disc.chip.update','Da aggiornare'), _discRecCounts.update], ['check', _dt('disc.chip.check','Da verificare'), _discRecCounts.check]);
    if(extra.imported != null) chips.push(['imported', _dt('disc.chip.imported','Importati'), extra.imported]);
    if(extra.updated != null) chips.push(['updated', _dt('disc.chip.updated','Aggiornati'), extra.updated]);
    if(extra.autoLinked != null) chips.push(['autolink', _dt('disc.chip.autoLink','Link auto'), extra.autoLinked]);
    // In vista: stato, SNMP, gli avvisi (v3 da configurare, muti a questa chiave), il confronto col progetto e i risultati dell'import. Il resto — da dove
    // viene ogni dato — e' un riquadro chiuso: serve a chi vuole capire, non a chi deve decidere.
    const DETAILS = ['mac','web','deep','nbt','smb','lldp','cdp','xdp','hi','mid'];
    // ⚠️ `snmp` sta con `total` e `on` fra i chip SEMPRE visibili, e non e' un dettaglio: gli altri chip a zero si nascondono perche' un'assenza
    // non e' notizia (nessun NetBIOS, nessun LLDP), ma «0 SNMP» E' la notizia — e', spesso, l'unica ragione per cui una scansione sembra non
    // aver dato niente. Nascosto, rendeva l'assenza INVISIBILE: si leggeva «40 dispositivi trovati» e nessun segno che nessuno aveva parlato.
    const keep = ([key,_label,value]) => Number(value) > 0 || key === 'total' || key === 'on' || key === 'snmp';
    const pill = ([_key,label,value]) => `<span><b>${escapeHTML(value)}</b>${escapeHTML(label)}</span>`;
    const more = chips.filter(c => DETAILS.includes(c[0]) && Number(c[2]) > 0);
    const howFound = more.length ? `<details class="disc-how"><summary>${escapeHTML(_dt('disc.howFound','Come li ho trovati'))}</summary><div class="disc-summary-grid">${more.map(pill).join('')}</div></details>` : '';
    return `<div class="disc-summary-grid">${chips.filter(c => !DETAILS.includes(c[0])).filter(keep).map(pill).join('')}</div>${howFound}`;
}
// Quando NESSUNO ha risposto a SNMP ma degli host sono vivi, la tabella dice il vero
// e non si capisce niente: «40 dispositivi trovati», e tutto il resto della scansione
// (tipi, porte, topologia) manca senza che nulla lo spieghi.
// ⚠️ Questa frase NON marca nessun apparato: `lib/snmp-silence.js` lo vieta con una
// ragione scritta — senza un'autorita' (un vicino LLDP/CDP, o il documento) dire
// «muto a questa chiave» su un host qualunque e' rumore, e il rumore cancella il
// segnale. Qui si LEGGONO due numeri gia' misurati e gia' mostrati, e si dicono le
// due possibilita' senza scegliere: la community non e' quella, o SNMP non e' attivo.
// ⚠️ Solo il caso NETTO (zero risposte). Il parziale ha gia' il suo conteggio quando
// un'autorita' esiste, e una frase «pochi hanno risposto» sarebbe un giudizio su una
// soglia che nessuno ha misurato.
// ⚠️ Con SNMPv3 rilevato la discovery sa gia' dire di meglio (needsCredentials, 🔑):
// li' questa frase tace, se no manda a cercare una community a chi serve un utente.
// Gli strumenti di sistema che sono mancati durante la scansione (`ping`, tabella ARP): il server
// li dice nella risposta (`warnings`, codici stabili) e qui diventano una riga ben visibile. Prima
// «0 trovati» senza `ping` era identico a una rete vuota — e l'utente cercava il guasto nella rete.
function _discToolWarningsHtml(warnings){
    const list = Array.isArray(warnings) ? warnings : [];
    return list.map(w => {
        const code = String((w && w.code) || '');
        if(!/^[a-z-]{1,30}$/.test(code)) return '';
        const key = 'disc.warn.' + code;
        const txt = _dt(key, '');
        return (txt && txt !== key) ? `<div class="tm-err" style="margin-top:6px">${escapeHTML(txt)}</div>` : '';
    }).join('');
}

// «Solo ping» non ha chiesto niente a SNMP: «nessuno ha risposto» sarebbe un'accusa falsa alla community (si ricorda per la scansione in corso).
let _discLastPingOnly = false;

function _discSnmpZeroHint(rows){
    if(_discLastPingOnly) return '';
    const list = Array.isArray(rows) ? rows : [];
    const vivi = list.filter(d => d.alive === true || d.pingReachable === true).length;
    if(!vivi) return '';                                       // ha gia' il suo messaggio
    if(list.some(d => d.snmpReachable)) return '';             // qualcuno ha parlato
    if(list.some(d => d.needsCredentials)) return '';          // v3: lo dice meglio il badge
    return `<div class="tm-warn" style="margin-top:6px">${_dt('disc.snmpNoneAnswered',
        '{n} host vivi, nessuno ha risposto a SNMP con questa community. Due possibilità: la community non è quella giusta, oppure SNMP non è attivo su questi apparati.',
        { n: `<strong>${escapeHTML(vivi)}</strong>` })}</div>`;
}

export function _discExistingNode(d){
    return _discFindExistingDevice(d).node || null;
}

// Il driver SNMP che il documento dichiara per questa riga: quello del nodo, o quello della VM (vm.integration, o il
// vecchio vm.snmp). Una macchina documentata come VM e' un apparato SNMP come un altro: senza questo il badge «muto a
// questa chiave» non compariva per lei, perche' _discExistingNode scarta le VM.
export function _discDocumentedDriver(d){
    const found = _discFindExistingDevice(d);
    if(found.node) return found.node.integration?.driver || '';
    const vm = found.vm && found.vm.vm;
    return vm ? ((vm.integration || vm.snmp || {}).driver || '') : '';
}

function _discReconcileInfo(d, type){
    const found = _discFindExistingDevice(d);
    const existing = found.node || null;
    // Gia' documentato come VM di un host: non e' «Nuovo» (l'import non crea niente) e non si «aggiorna»
    // (la VM non e' un nodo). Si dice DOVE sta, cosi' chi legge sa dove cercarlo.
    if(!existing && found.vm){
        const host = found.vm.host, vm = found.vm.vm;
        // Trovata per il solo NOME (nessun MAC o indirizzo la conferma, nessuno la smentisce): si dice, perche' potrebbe
        // essere un'altra macchina con lo stesso nome — e chi legge sa che cosa controllare.
        const byName = !!found.vm.weak;
        return { label:_dt('disc.rec.same','Già presente'), cls:'same', title:byName
            ? _dt('disc.tip.existsAsVmByName',
                'Esiste una VM «{vm}» sull\'host «{host}» con lo stesso nome, ma nessun MAC o indirizzo lo conferma: non verrà creato un nuovo dispositivo. Se è un\'altra macchina, dai un indirizzo alla VM o cambiale nome.',
                { vm: vm.name || vm.hostname || vm.id || '', host: getNodeDisplayName(host) })
            : _dt('disc.tip.existsAsVm',
                'Esiste già come VM «{vm}» sull\'host «{host}»: non verrà creato un nuovo dispositivo.',
                { vm: vm.name || vm.hostname || vm.id || '', host: getNodeDisplayName(host) }) };
    }
    if(!existing) return { label:_dt('disc.rec.new','Nuovo'), cls:'new', title:_dt('disc.tip.willCreate','Verrà creato un nuovo dispositivo') };
    const changes = [];
    const strongIdentity = _discHasStrongIdentity(d);
    const typeNote = existing.type !== type ? _dt('disc.tip.typeDiff','Tipo selezionato diverso ({type}): non viene cambiato automaticamente',{type:typeName(type)}) : '';
    const autoRetypeNote = strongIdentity && _discCanAutoRetype(existing.type, type)
        ? _dt('disc.tip.strongSignal','Segnale forte: tipo e identità possono essere aggiornati automaticamente')
        : '';
    if(!existing.ip && d.ip) changes.push(`IP: ${d.ip}`);
    if(!existing.hostname && d.hostname) changes.push(`hostname: ${d.hostname}`);
    if(!existing.mac && d.mac) changes.push(`MAC: ${normalizeMacAddress(d.mac)}`);
    if(!existing.integration?.host && d.ip) changes.push('SNMP host');
    const _ex = _dt('disc.tip.exists','Esiste già: {name}.',{name:existing.name || existing.hostname || existing.id});
    if(changes.length){
        return { label:_dt('disc.rec.update','Aggiorna'), cls:'update', title:`${_ex} ${_dt('disc.tip.proposedFields','Campi proposti: {list}',{list:changes.join(' - ')})}${autoRetypeNote ? ' - ' + autoRetypeNote : ''}${typeNote&&!autoRetypeNote?' - '+typeNote:''}` };
    }
    if(typeNote || autoRetypeNote) return { label:_dt('disc.rec.verify','Verifica'), cls:'check', title:`${_ex} ${autoRetypeNote || typeNote}` };
    return { label:_dt('disc.rec.same','Già presente'), cls:'same', title:`${_ex} ${_dt('disc.tip.noCritical','Nessun campo critico da aggiornare')}` };
}

// Same-chassis fold: le N righe di uno stesso apparato fisico (piu' NIC) collassano
// in UNA, con le NIC in piu' su _foldedRows (reversibile). Chiave AUTOREVOLE via
// lib/host-merge.js (own-ip / serial / engineID / mDNS-UUID); MAI nome o MAC.
// Vendor-neutral (campi MIB standard). Se la lib non e' caricata: no-op.
// Quale indirizzo preferire per un apparato che ne risponde con piu' d'uno (lib/host-merge.js `_pickPrimary`):
// le reti DICHIARATE dicono dove sta la gestione e quali sono i punto-punto.
function _discAddressPreference(){
    const prefixes = prefixesOf(store.state || {});
    const mgmt = new Set((store.state.mgmtVlans || []).map(Number));
    const inside = (ip, p) => { const info = p && p.cidr && _parseCidrInfo(p.cidr); return !!(info && _ipInCidr(ip, info)); };
    return {
        segmentOf: ip => segmentKey(ip, prefixes),
        isMgmt: ip => prefixes.some(p => p.vlan != null && mgmt.has(Number(p.vlan)) && inside(ip, p)),
        isPointToPoint: ip => prefixes.some(p => { const info = p.cidr && _parseCidrInfo(p.cidr); return !!(info && info.family === 4 && info.prefix >= 30 && _ipInCidr(ip, info)); }),
    };
}
function _discApplySameChassisFold(rows){
    if(typeof foldScanRows !== 'function') return rows;
    try { return foldScanRows(rows, _discAddressPreference()).rows; } catch(_) { return rows; }
}
function _discFoldKeyLabel(k){
    switch(k){
        case 'own-ip':    return _dt('disc.foldKey.ownip','tabella IP propri');
        case 'serial':    return _dt('disc.foldKey.serial','matricola');
        case 'engine-id': return _dt('disc.foldKey.engine','SNMP engine-ID');
        case 'mdns-uuid': return _dt('disc.foldKey.mdns','UUID mDNS');
        case 'manual':    return _dt('disc.foldKey.manual','scelto da te');
        default:          return k || '';
    }
}
function _discFoldBadge(d, i){
    const folded = Array.isArray(d && d._foldedRows) ? d._foldedRows : [];
    if(!folded.length) return '';
    const ips = folded.map(r => r && r.ip).filter(Boolean).join(', ');
    const tip = _dt('disc.tip.fold','Stesso apparato fisico: {n} NIC extra fuse qui (chiave: {key}). IP fusi: {ips}. Clic per dividere.',
        { n: folded.length, key: _discFoldKeyLabel(d._mergeKey), ips });
    return ` <span class="disc-badge fold" data-idx="${escapeHTML(i)}" data-act="disc-fold-split" role="button" tabindex="0" data-tip="${escapeHTML(tip)}"><i class="fas fa-object-group"></i> ${escapeHTML(_dt('disc.fold.badge','+{n} NIC',{n:folded.length}))}</span>`;
}
// «Dividi»: rimette le NIC fuse come righe separate subito dopo il primario (reversibile).
function _discFoldSplit(el){
    const idx = parseInt(el && el.dataset ? el.dataset.idx : '', 10);
    if(!Number.isInteger(idx)) return;
    const d = store._discResults[idx];
    const folded = d && Array.isArray(d._foldedRows) ? d._foldedRows.slice() : null;
    if(!folded || !folded.length) return;
    delete d._foldedRows; delete d._mergeKey;
    // Divise a mano: l'import non le ricongiunge per indirizzi ricordati o motore.
    d._apart = true;
    for(const r of folded){ r._apart = true; delete r._manual; }
    store._discResults.splice(idx + 1, 0, ...folded);
    _discRenderTable();
}

// Chip «modello riconosciuto» nella colonna Nome. PROPOSTA misurata (manual-first):
// exact = un modello di catalogo; family = piu' varianti (porte diverse), da
// scegliere. Non applica niente: e' un'etichetta. Il vendor e' gia' in colonna
// sua -> il nome del modello si mostra pulito del prefisso-vendor.
function _discModelBadge(d){
    const m = d && d._modelMatch;
    if(!m) return '';
    if(m.confidence === 'exact'){
        const label = _discCleanModel(m.model, m.brand) || m.model;
        const tip = _dt('disc.tip.modelExact','Modello riconosciuto dal catalogo (misurato: {src}). All\'import viene proposto il modello; le porte NON si applicano da sole.', { src: m.source });
        return ` <span class="disc-badge model-exact" data-tip="${escapeHTML(tip)}"><i class="fas fa-microchip"></i> ${escapeHTML(label)}</span>`;
    }
    const n = (m.candidates || []).length;
    const tip = _dt('disc.tip.modelFamily','Famiglia riconosciuta ({n} varianti, porte diverse): scegli la variante nel pannello. Nessun modello applicato in automatico.', { n });
    return ` <span class="disc-badge model-family" data-tip="${escapeHTML(tip)}"><i class="fas fa-layer-group"></i> ${escapeHTML(_dt('disc.modelFamily','famiglia'))}</span>`;
}

function _discRenderTable(){
    _discCaptureUiState();
    // Indice identita' fresco ma costruito UNA volta per render: senza questo,
    // win._guessType + _discReconcileInfo lo ricostruivano per OGNI riga (O(righe×porte),
    // secondi di UI bloccata su progetti grandi — regressione del fix sess.25).
    if(typeof _discInvalidateExistingIndexes === 'function') _discInvalidateExistingIndexes();
    const tbody = document.getElementById('disc-tbody');
    const _rows = store._discResults.map((d,i)=>{
        const key = _discKey(d);
        const guessed = d.deviceClass || win._guessType(d.descr, d.objectId, d.vendor, d.httpTitle||d.httpsTitle, d.hostname);
        const t = store._discTypeMap[key] || guessed;
        const opts = Object.entries(TYPES)
            .filter(([,v])=>v.isActive || v.hasIP)
            .map(([k])=>[k, typeName(k)])
            .sort((a,b)=>a[1].localeCompare(b[1],undefined,{sensitivity:'base'}))
            .map(([k,label])=>`<option value="${k}"${k===t?' selected':''}>${escapeHTML(label)}</option>`)
            .join('');
        const src = _discSourceInfo(d);
        const conf = _discConfidenceInfo(d);
        const rec = _discReconcileInfo(d, t);
        // Flag SNMP-versione (🔑 v3 da configurare / +v3): breve e SUBITO dopo la
        // sorgente SNMP (sono attributi della sorgente) → niente badge lungo che va a
        // capo. Il testo esteso resta nel tooltip.
        const _v3cred = d.needsCredentials
            ? ` <span class="disc-badge v3-cred" data-tip="${escapeHTML(_dt('disc.tip.v3cred','SNMPv3 rilevato senza credenziali — dopo l\'import configura utente/password nel pannello Integrazione, poi fai Sync'))}"><i class="fas fa-key"></i> ${escapeHTML(_dt('disc.v3cred','v3'))}</span>`
            : '';
        // Dual-config: risponde a v2c (con dati) MA supporta anche v3 → lo segnalo
        // (e implicitamente che v2c è esposto). Niente 🔑: via v2c funziona.
        const _v3alsoHtml = () => ((d.snmpVersions||[]).includes('snmp-v3') && d.snmpDriver!=='snmp-v3' && !d.needsCredentials)
            ? ` <span class="disc-badge v3-also" data-tip="${escapeHTML(_dt('disc.tip.alsoV3','Supporta anche SNMPv3; interrogato via la versione con i dati. Attenzione: v2c è attivo/esposto — valuta di disattivarlo e passare a v3.'))}"><i class="fas fa-key"></i> ${escapeHTML(_dt('disc.alsoV3','+v3'))}</span>`
            : '';
        // 🔇 «muto a questa chiave»: un FATTO, mai un verdetto. Con SNMPv2c una
        // community sbagliata non dà errore — l'agente scarta in silenzio — quindi
        // «non ha risposto» e «non parla SNMP» hanno la stessa faccia. Il motore
        // (lib/snmp-silence) lo dice SOLO dove qualcosa di autorevole ci
        // autorizzava ad aspettarci una risposta: un vicino che l'ha dichiarato,
        // o il documento che lo registra come apparato SNMP.
        const _sil = (typeof snmpSilence === 'function')
            ? snmpSilence(d, { documentedDriver: _discDocumentedDriver(d) })
            : null;
        const _silent = _sil
            ? ` <span class="disc-badge snmp-silent" role="img" aria-label="${escapeHTML(_dt('disc.silentLabel','SNMP: nessuna risposta'))}" data-tip="${escapeHTML(_sil.why === 'neighbor'
                ? _dt('disc.tip.silentNeighbor','Annunciato da {from} via {proto}, ma non ha risposto SNMP con la community usata. Riprova con l\'altra community prima di concludere che non è gestito.', { from: d.viaFrom || '?', proto: (d.viaProtocol || 'LLDP/CDP') })
                : _dt('disc.tip.silentDeclared','Il progetto lo documenta come apparato SNMP e l\'host è vivo, ma non ha risposto con la community usata. Riprova con la credenziale giusta.'))}"><i class="fas fa-volume-xmark"></i> ${escapeHTML(_dt('disc.silent','SNMP'))}</span>`
            : '';
        // Una riga porta le icone che servono a decidere (chiave v3 da configurare, muto a questa chiave, NIC fuse, il confronto col progetto,
        // un host non «On»). Il resto — fonte, +v3, modello, il perche' della certezza — sta nel DETTAGLIO, che si apre con la freccia.
        const reach = _discReachabilityInfo(d);
        const _recBadge = (full) => ` <span class="disc-badge rec-${rec.cls}" data-tip="${escapeHTML(rec.label + ' · ' + rec.title)}"><i class="fas ${_discRecIcon(rec.cls)}"></i>${full ? ' ' + escapeHTML(rec.label) : ''}</span>`;
        const badges = _v3cred + _silent + _discFoldBadge(d, i)
            + _recBadge(false)   // il confronto col progetto (nuovo · aggiorna · verifica · gia' presente) sta SEMPRE in riga, come icona
            + (reach.cls !== 'on' ? ` <span class="disc-st ${reach.cls}" data-tip="${escapeHTML(reach.title)}">${escapeHTML(reach.label)}</span>` : '');
        const rowLabel = _discRowLabel(d, t);   // NOME senza l'IP: quello ha la sua colonna
        // Pre-selezione = vivo E confidenza sopra la soglia fantasmi (i solo-ping a
        // ~10% NON si spuntano di default). L'utente puo' sempre spuntarli a mano.
        const _lowConf = !!d.alive && (conf.score || 0) < DISC_PRESELECT_MIN_CONF;
        const canImport = !!d.alive && (conf.score || 0) >= DISC_PRESELECT_MIN_CONF;
        const checked = Object.prototype.hasOwnProperty.call(store._discSelMap,key) ? !!store._discSelMap[key] : canImport;
        const _rowCls = ['disc-r', d.alive ? '' : 'disc-off', _lowConf ? 'disc-lowconf' : ''].filter(Boolean).join(' ');
        // Due gruppi: «Sicuri» (certezza alta) e «Da controllare» (tutto il resto). Ogni riga e' UNA riga: il perche' della certezza si apre dalla
        // certezza stessa (passando il mouse o toccando), in una scheda di pillole.
        const grp = conf.cls === 'high' ? 'ok' : 'check';
        const hide = _discGrpOff.has(grp) ? ' hidden' : '';
        const nameTip = rowLabel.derived ? ` title="${escapeHTML(_dt('disc.derivedName','Nome composto da tipo e marca misurati: questo apparato non dichiara né un modello né un hostname.'))}"` : '';
        const popHtml = () => `<div class="disc-pop-h">${escapeHTML(conf.label)} · ${escapeHTML(String(conf.score))}%</div>
          <div class="disc-pop-k">${escapeHTML(_dt('disc.popSource','Da dove viene'))}</div><div class="disc-pop-p"><span class="disc-badge src-${escapeHTML(src.cls)}" data-tip="${escapeHTML(src.title)}">${escapeHTML(src.label)}</span>${_v3alsoHtml()}${_discModelBadge(d)}</div>
          <div class="disc-pop-k">${escapeHTML(_dt('disc.popSeen','Cosa ha visto'))}</div><div class="disc-pop-p">${_discEvidencePills(d) || `<span class="disc-pill">${escapeHTML(conf.title || conf.label)}</span>`}</div>
          <div class="disc-pop-k">${escapeHTML(_dt('disc.popProject','Nel progetto'))}</div><div class="disc-pop-p">${_recBadge(true)}${rowLabel.derived ? `<span class="disc-pill">${escapeHTML(_dt('disc.detDerived','nome composto da tipo e marca'))}</span>` : ''}</div>`;
        const main = `<tr class="${_rowCls}" data-key="${escapeHTML(key)}" data-grp="${grp}"${hide}>
          <td><input type="checkbox" class="disc-chk" data-idx="${i}" data-change="disc-row" ${checked?'checked':''}></td>
          <td class="disc-confcell"><button type="button" class="disc-cf" data-act="disc-pop" aria-haspopup="true" aria-expanded="false" aria-label="${escapeHTML(_dt('disc.popOpen','Perché questa certezza'))}">${_discConfBadge(d, conf, true)}</button><span class="disc-pop-src" hidden>${popHtml()}</span></td>
          <td class="disc-host"><div class="disc-hostin"><span class="disc-name${rowLabel.derived ? ' nl-derived' : ''}"${nameTip}>${escapeHTML(rowLabel.primary)}</span><span class="disc-badges">${badges}</span></div></td>
          <td class="disc-ip">${escapeHTML(d.ip)}</td>
          <td class="disc-vendor" title="${escapeHTML(_discVendorLabel(d))}">${escapeHTML(_discVendorLabel(d))}</td>
          <td class="disc-mac">${escapeHTML(d.mac||'—')}</td>
          <td><select class="disc-type" data-idx="${i}" data-change="disc-type">${opts}</select> <span class="disc-dest" data-idx="${i}">${_discDestIcon(t)}</span></td>
        </tr>`;
        return { grp, main, rec: rec.cls };
    });
    _discRecCounts = { same: 0, new: 0, update: 0, check: 0 };
    for(const r of _rows) if(r.rec in _discRecCounts) _discRecCounts[r.rec]++;
    const _grpDefs = [
        { id: 'ok',    title: _dt('disc.grpSure','Sicuri'),          hint: _dt('disc.grpSureHint','certezza alta: pronti da aggiungere') },
        { id: 'check', title: _dt('disc.grpCheck','Da controllare'), hint: _dt('disc.grpCheckHint','certezza media o bassa: guarda prima di aggiungere') },
    ];
    tbody.innerHTML = _grpDefs.map(g => {
        const rows = _rows.filter(r => r.grp === g.id);
        if(!rows.length) return '';
        const off = _discGrpOff.has(g.id);
        const head = `<tr class="disc-grp-row"><td colspan="7"><div class="disc-grp disc-grp-${escapeHTML(g.id)}"><input type="checkbox" class="disc-grp-chk" data-change="disc-grp" data-grp="${escapeHTML(g.id)}" aria-label="${escapeHTML(g.title)}"><button type="button" class="disc-grp-xp" data-act="disc-grp-xp" data-grp="${escapeHTML(g.id)}" aria-expanded="${escapeHTML(String(!off))}"><i class="fas fa-chevron-down" aria-hidden="true"></i><b>${escapeHTML(g.title)}</b></button><span class="disc-grp-n">${rows.length}</span><span class="disc-grp-hint">${escapeHTML(g.hint)}</span></div></td></tr>`;
        return head + rows.map(r => r.main).join('');
    }).join('');
    _discSyncChecks();
    _discPopHide();
    _discBindPop();
    _discShowResultsPhase();   // fase RISULTATI: form via, resta la tabella (modale largo)
    _discUpdateImportBtn();
}

// Riga-risultato per un device scoperto via CRAWL LLDP/CDP. Preserva i campi GIA'
// risolti dal backend (vendor da sysObjectID, hostname, deviceClass, objectId...) e
// mette a default SOLO i campi realmente assenti. Il BUG storico era `vendor:''`
// (e `mac:''`) messi DOPO lo spread `...device`: azzeravano il vendor gia' dedotto
// dal backend (es. Cisco da PEN 9) su OGNI vicino LLDP/CDP → colonna Vendor "—".
// Puro e testabile (nessun IO/DOM); il chiamante lo passa a _discEnsureMeta.
function _discCrawlRow(device, protocol){
    const d = device || {};
    return {
        ...d, _via:'lldp',
        viaProtocol: d.viaProtocol || protocol || '',
        alive:true, status:'On', snmpReachable:true,
        mac: d.mac || '', vendor: d.vendor || '',
        httpTitle: d.httpTitle || '', httpsTitle: d.httpsTitle || '',
    };
}

// Riga-risultato per un vicino che LLDP/CDP ha ANNUNCIATO e che non ha risposto
// alla nostra interrogazione SNMP. Fino al 12/09 una riga così non esisteva: il
// crawl emetteva 'miss' e il client lo ignorava, quindi l'apparato più
// certamente gestito del parco — annunciato da uno switch che lo vede su una
// porta — spariva senza lasciare traccia. Non era un verdetto sbagliato: era
// un'ASSENZA, che si legge come «non c'è» ed è peggio.
// Presenza CERTA (l'annuncio), identità NON misurata (non ha parlato): quindi
// alive:false — non si pre-seleziona da solo (canImport vuole alive) e non si
// importa un apparato di cui sappiamo solo l'IP senza che qualcuno lo spunti.
// Il nome che porta è quello che gli dà il VICINO, e resta marcato come tale.
// Puro e testabile (nessun IO/DOM).
function _discSilentRow(evt){
    const e = evt || {};
    return {
        ip: String(e.ip || ''),
        _via: 'lldp',
        viaProtocol: String(e.protocol || ''),
        viaFrom: String(e.from || ''),
        viaPort: String(e.port || ''),
        // Il nome dell'ANNUNCIO: lo dice il vicino, non l'apparato. Tenuto
        // separato da "hostname" (che è misurato) per non spacciare l'uno per
        // l'altro — paletto ② no-invenzioni.
        announcedName: String(e.name || ''),
        hostname: '', mac: '', vendor: '',
        snmpReachable: false, alive: false, snmpSilent: true,
        // il vicino parla SOLO SNMPv3: non e' «muto», aspetta le credenziali (badge «v3 da configurare»)
        ...(e.needsCredentials ? { needsCredentials: true } : {}),
    };
}

// Riga-risultato per un candidato "solo ARP": host visto nella ipNetToMediaTable
// di uno switch/router SNMP ma muto a ping/SNMP/LLDP (VPCS, off-segment). Il
// backend l'ha gia' decorato (vendor OUI, tipo, sorgenti); qui lo marchiamo
// _via:'arp', teniamo snmpReachable/alive a false (osservato, NON pre-selezionato)
// e lo RIFINIAMO con i lease DHCP gia' importati (store._dhcpLeases): se il MAC/IP
// e' in un lease -> hostname reale + un filo di confidenza in piu' (visto in ARP E
// in DHCP = host vero, non voce ARP stantia). Puro, testabile.
function _discArpRow(device){
    const d = device || {};
    const row = { ...d, _via:'arp', snmpReachable:false, alive:false };
    const leases = Array.isArray(store._dhcpLeases) ? store._dhcpLeases : [];
    if(leases.length){
        const mac = String(row.mac||'').toLowerCase();
        const ip  = String(row.ip||'');
        // DISC-M1 (audit 2026-07-21): il match forte è per MAC. Il match per solo-IP vale
        // SOLO se i MAC non si CONTRADDICONO (uno assente o uguali): stesso IP ma MAC
        // diverso = il lease è di un ALTRO device che aveva quell'IP → non adottarne
        // l'hostname (② no-invenzioni: niente hostname altrui su una voce ARP).
        const hit = leases.find(l => {
            const lmac = String(l.mac||'').toLowerCase();
            if(mac && lmac === mac) return true;
            if(ip && String(l.ip||'')===ip && (!mac || !lmac || lmac === mac)) return true;
            return false;
        });
        if(hit){
            if(!row.hostname && hit.hostname) row.hostname = hit.hostname;
            row._dhcpMatched = true;
            if(row.confidence && Number.isFinite(row.confidence.score)){
                const score = Math.min(100, row.confidence.score + 15);
                row.confidence = { score, level: score>=70?'high':score>=35?'mid':'low' };
            }
            row.reasonCodes = [...(Array.isArray(row.reasonCodes)?row.reasonCodes:[]), 'dhcp-lease'];
        }
    }
    return _discEnsureMeta(row);
}

// macsuck: applica gli edge (MAC -> porta di accesso switch) alle righe scoperte,
// match per MAC normalizzato lowercase. Indizio MANUAL-FIRST (reso come badge; su
// import diventera' il suggerimento di cavo). Ritorna quante righe localizzate.
function _discApplyEdges(edges){
    if(!edges || typeof edges !== 'object') return 0;
    let n = 0;
    for(const d of (store._discResults || [])){
        const m = String((d && d.mac) || '').trim().toLowerCase();
        if(m && edges[m]){ d.edge = edges[m]; n++; }
    }
    return n;
}

// ND-SNMP: il server manda { macKey -> ip6 } (ipNetToPhysicalTable, chiave di lib/mac-class
// `macKey` su entrambi i lati). Attacca l'IPv6 PROPOSTO alle righe per MAC.
// Manual-first: riempi solo se la riga non ha già un ip6. L'utente conferma in import.
// Una riga senza un MAC leggibile non ha una chiave: non prende l'ip6 di nessuno.
function _discApplyNd6(nd6){
    if(!nd6 || typeof nd6 !== 'object') return 0;
    let n = 0;
    for(const d of (store._discResults || [])){
        const k = macKey(d.mac);
        const ip6 = k ? nd6[k] : '';
        if(ip6 && !d.ip6){ d.ip6 = ip6; n++; }
    }
    return n;
}

// Badge "porta di accesso" dal macsuck (es. SW-CORE · Gi0/5). ambiguous → tinta
// d'avviso. Il MAC compare su piu' porte allo stesso peso = da verificare.
// Icona (sola) per il badge reconcile: la parola resta nel tooltip. Simbologia:
// Nuovo=＋ · Aggiorna=↻ · Verifica=? · Già presente=✓. Il colore (rec-*) conferma.
function _discRecIcon(cls){
    return cls === 'new'    ? 'fa-plus'
         : cls === 'update' ? 'fa-rotate'
         : cls === 'check'  ? 'fa-question'
         : 'fa-check';   // same (Già presente)
}
// ⚠️ QUI STAVA `_discEdgeBadge`: il badge 📍 «switch · porta» che diceva su quale
// porta di accesso l'apparato risultava agganciato (dedotta dalla MAC-table). Tolto
// su richiesta il 04/09 — la riga era diventata affollata. Il DATO resta: la
// correlazione FDB (`_discApplyEdges`) continua a riempire `d.edge`, e oggi non lo
// legge più nessuno. Se un giorno serve di nuovo, si riparte da lì.

async function _runCrawlPhase(seeds, driver, community, timeout, scanCidr){
    if(!seeds.length) return;
    // Dedup: parti dagli IP GIA' presenti (semi + tutto lo sweep principale in
    // store._discResults). Senza gli IP dello sweep, un host gia' trovato e poi
    // ripescato dalla ARP-SNMP di uno switch (o annunciato via LLDP/CDP) veniva
    // RI-proposto come riga duplicata (es. .178 sweep "HP" + .178 ARP-SNMP "Canon").
    const knownIps = new Set(seeds);
    // macsuck: passo al server i MAC gia' scoperti (sweep) come targetMacs → li
    // localizza sulla porta switch e rimanda un evento 'located'. Lowercase per
    // combaciare con le chiavi normalizzate del server.
    const targetMacs = [];
    for(const d of (store._discResults || [])){
        if(d && d.ip) knownIps.add(String(d.ip).trim());
        // anche quelli fusi in lei o letti dalla sua tabella IP: sono lo stesso apparato
        if(d && typeof rowAddresses === 'function') for(const a of rowAddresses(d)) knownIps.add(a);
        const m = String((d && d.mac) || '').trim().toLowerCase();
        if(m) targetMacs.push(m);
    }
    // Battito-cardiaco fase 2: aggiorna il progress a ogni evento del crawl (device
    // interrogato + quanti localizzati su porta) → attivita' VISIBILE per i ~30s del
    // crawl, cosi' non sembra bloccato/finito.
    let _foundN = 0, _locatedN = 0, _lastIp = '';
    const _prog = document.getElementById('disc-progress');
    const _hb = ip => {
        if(ip) _lastIp = String(ip);
        if(!_prog) return;
        _prog.innerHTML = `<span class="tm-ok"><i class="fas fa-spinner fa-spin"></i> ` +
            _dt('disc.expandingLive','Espansione LLDP/CDP… {ip} · {n} via LLDP/CDP · {m} localizzati su porta',{ip:escapeHTML(_lastIp),n:_foundN,m:_locatedN}) + `</span>`;
    };
    let crawlAbort;

    try{
        crawlAbort = new AbortController();
        window._discCrawlAbort = crawlAbort;

        const resp = await fetch('/api/discover/topology',{
            method:'POST', headers:{'Content-Type':'application/json'},
            body: JSON.stringify({ seeds, driver, community, timeout, maxDepth:5, scanCidr,
                targetMacs, dhcpLeases: Array.isArray(store._dhcpLeases) ? store._dhcpLeases : [] }),
            signal: crawlAbort.signal,
        });
        if(!resp.ok || !resp.headers.get('content-type')?.includes('text/event-stream')) return;

        const reader = resp.body.getReader();
        const dec    = new TextDecoder();
        let buf = '';

        while(true){
            const {done, value} = await reader.read();
            if(done) break;
            buf += dec.decode(value,{stream:true});
            const lines = buf.split('\n'); buf = lines.pop();
            for(const line of lines){
                if(!line.startsWith('data: ')) continue;
                let evt; try{ evt=JSON.parse(line.slice(6)); }catch(_){ continue; }
                if(evt.type==='found' && !knownIps.has(evt.device.ip)){
                    knownIps.add(evt.device.ip);
                    store._discResults.push(_discEnsureMeta(_discCrawlRow(evt.device, evt.protocol)));
                    _foundN++; _discRenderTable(); _hb(evt.device.ip);
                } else if(evt.type==='arp' && evt.device && !knownIps.has(evt.device.ip)){
                    // Candidato off-segment dalla ARP-SNMP di uno switch (no ping/SNMP diretto).
                    knownIps.add(evt.device.ip);
                    store._discResults.push(_discArpRow(evt.device));
                    _foundN++; _discRenderTable(); _hb(evt.device.ip);
                } else if(evt.type==='located' && evt.edges){
                    // macsuck: il server ha localizzato i MAC scoperti su porta switch.
                    _discApplyEdges(evt.edges);
                    _locatedN = Object.keys(evt.edges).length;
                    _discRenderTable(); _hb();
                } else if(evt.type==='arpmac' && evt.macs){
                    _discApplyArpMacs(evt.macs);
                    _discRenderTable(); _hb();
                } else if(evt.type==='nd' && evt.nd6){
                    // ND-SNMP: il server ha trovato l'IPv6 (ipNetToPhysicalTable) dei MAC.
                    _discApplyNd6(evt.nd6);
                    _discRenderTable(); _hb();
                } else if(evt.type==='miss' && evt.ip && (evt.protocol || evt.from) && !knownIps.has(evt.ip)){
                    // Un vicino DICHIARATO che non risponde alla nostra chiave: prima
                    // finiva nel nulla. Si mostra, non pre-selezionato, con scritto chi
                    // l'ha annunciato — la scansione può sbagliare credenziale, il
                    // documento non deve sbagliare esistenza.
                    // ⚠️ Si richiede protocol|from: senza un annuncio alle spalle un
                    // 'miss' è solo un seme che non ha più risposto, e su quello non
                    // abbiamo niente da dire.
                    knownIps.add(evt.ip);
                    store._discResults.push(_discEnsureMeta(_discSilentRow(evt)));
                    _foundN++; _discRenderTable(); _hb(evt.ip);
                } else if(evt.type==='probing'){
                    // Battito: mostra il device che sto interrogando (poll SNMP lento).
                    _hb(evt.ip);
                }
            }
        }
    }catch(e){
        if(e.name !== 'AbortError') console.warn('[CRAWL]', e.message);
    }finally{
        window._discCrawlAbort = null;
    }
}

// Il MAC di chi sta dietro un router, dall'ARP SNMP (lib/correlate `arpMacByIp`): solo sulle righe che non l'hanno.
function _discApplyArpMacs(macs){
    if(!macs || typeof macs !== 'object') return 0;
    let n = 0;
    for(const d of (store._discResults || [])){
        const mac = d && !d.mac ? macs[String(d.ip || '').trim()] : '';
        if(mac){ d.mac = mac; d.macFrom = 'arp'; n++; }
    }
    return n;
}

// La scheda di pillole della certezza: una sola, condivisa, `fixed` (le celle della tabella tagliano quello che esce). Si apre passando il mouse
// o toccando (clic = resta aperta), si chiude con Esc, un clic fuori, o scorrendo la tabella. Chiudere un gruppo nasconde le sue righe (restano
// nel DOM: spuntate o no, contano per l'import).
let _discPopBtn = null, _discPopPinned = false, _discPopBound = false;
function _discPopHide(){
    const pop = document.getElementById('disc-pop'); if(pop) pop.hidden = true;
    if(_discPopBtn) _discPopBtn.setAttribute('aria-expanded', 'false');
    _discPopBtn = null; _discPopPinned = false;
}
function _discPopShow(btn, pin){
    const pop = document.getElementById('disc-pop');
    const src = btn && btn.parentElement ? btn.parentElement.querySelector('.disc-pop-src') : null;
    if(!pop || !src) return;
    if(_discPopBtn && _discPopBtn !== btn) _discPopBtn.setAttribute('aria-expanded', 'false');
    pop.innerHTML = src.innerHTML;
    pop.hidden = false;
    const r = btn.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
    const left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - w - 8));
    const below = r.bottom + 6;
    pop.style.left = left + 'px';
    pop.style.top = (below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 6) : below) + 'px';
    _discPopBtn = btn; _discPopPinned = !!pin;
    btn.setAttribute('aria-expanded', 'true');
}
function _discBindPop(){
    if(_discPopBound) return;
    const tb = document.getElementById('disc-tbody');
    if(!tb || typeof tb.addEventListener !== 'function') return;
    _discPopBound = true;
    tb.addEventListener('mouseover', (e) => { const b = e.target.closest && e.target.closest('.disc-cf'); if(b && !_discPopPinned) _discPopShow(b, false); });
    tb.addEventListener('mouseout', (e) => { const b = e.target.closest && e.target.closest('.disc-cf'); if(b && !_discPopPinned && !(e.relatedTarget && b.contains(e.relatedTarget))) _discPopHide(); });
    document.addEventListener('keydown', (e) => { if(e.key === 'Escape' && _discPopBtn){ e.stopImmediatePropagation(); _discPopHide(); } }, true);
    document.addEventListener('pointerdown', (e) => { if(_discPopPinned && !(e.target.closest && (e.target.closest('#disc-pop') || e.target.closest('.disc-cf')))) _discPopHide(); }, true);
    const wrap = document.getElementById('disc-results-table-wrap'); if(wrap) wrap.addEventListener('scroll', _discPopHide, { passive: true });
}
function _discGroupToggleOpen(grp){
    if(_discGrpOff.has(grp)) _discGrpOff.delete(grp); else _discGrpOff.add(grp);
    const off = _discGrpOff.has(grp);
    document.querySelectorAll('#disc-tbody tr[data-grp="' + grp + '"]').forEach(tr => { tr.hidden = off; });
    const b = document.querySelector('.disc-grp-xp[data-grp="' + grp + '"]'); if(b) b.setAttribute('aria-expanded', String(!off));
}
function _discGroupToggle(grp, val){
    document.querySelectorAll('#disc-tbody tr.disc-r[data-grp="' + grp + '"] .disc-chk').forEach(cb => {
        cb.checked = !!val;
        const key = _discKey(store._discResults[parseInt(cb.dataset.idx,10)]);
        if(key) store._discSelMap[key] = !!val;
    });
    _discUpdateImportBtn();
}

function discSelectAll(val){
    document.querySelectorAll('.disc-chk').forEach(cb=>{
        cb.checked = val;
        const idx = parseInt(cb.dataset.idx,10);
        const key = _discKey(store._discResults[idx]);
        if(key) store._discSelMap[key] = !!val;
    });
    _discUpdateImportBtn();
}

async function importDiscovered(){
    if(store._discRunning || store._discImporting) return;
    store._discImporting = true;
    _discUpdateImportBtn();
    const ibtn = document.getElementById('disc-import-btn');
    const sbtn = document.getElementById('disc-scan-btn');
    if(ibtn) ibtn.innerHTML = `<i class="fas fa-spinner fa-spin"></i> ${_dt('pnl.disc.adding','Aggiungo...')}`;
    if(sbtn) sbtn.disabled = true;
    const rows = document.querySelectorAll('#disc-tbody tr');
    if(!rows.length){
        store._discImporting=false;
        if(ibtn) ibtn.innerHTML = `<i class="fas fa-file-import"></i> ${_dt('pnl.disc.addSelected','Aggiungi selezionati')}`;
        if(sbtn) sbtn.disabled = false;
        _discUpdateImportBtn();
        return;
    }
    const toImport=[];
    rows.forEach(tr=>{
        const chk=tr.querySelector('.disc-chk'); if(!chk?.checked) return;
        const idx=parseInt(chk.dataset.idx);
        const type=tr.querySelector('.disc-type')?.value||'switch';
        const base = store._discResults[idx]||{};
        // Tipo scelto a mano = dropdown diverso dal tipo indovinato per quella riga
        // (stesso calcolo del render, ~riga 438). Serve a pinnare node.typeManual
        // (manual-first): le Verifiche/import futuri non lo ricambieranno da soli.
        const guessed = base.deviceClass || (typeof _guessType==='function'
            ? _guessType(base.descr, base.objectId, base.vendor, base.httpTitle||base.httpsTitle, base.hostname) : '');
        _discRememberClassHint(base, type);
        toImport.push({ ...base, type, _typeManual: !!guessed && type !== guessed });
    });
    if(!toImport.length){
        store._discImporting=false;
        if(ibtn) ibtn.innerHTML = `<i class="fas fa-file-import"></i> ${_dt('pnl.disc.addSelected','Aggiungi selezionati')}`;
        if(sbtn) sbtn.disabled = false;
        _discUpdateImportBtn();
        _showToast(_dt('msg.ui.noDeviceSelected','Nessun dispositivo selezionato'),'warn');
        return;
    }

    try{
        // La foto PRIMA di toccare, tenuta in mano: se tutte le righe erano «gia' VM» o già presenti, non cambia niente e
        // non si registra un punto di annulla ne' si sporca il documento (v. A3: stessa regola del trascinamento).
        const _before = takeSnapshot();
        // Driver di FALLBACK per i device importati che NON hanno risposto a SNMP
        // (quelli che rispondono usano d.snmpDriver concreto, v1/v2c/v3). Il dialogo
        // non ha più un selettore versione (scan universale): default v2c.
        const driver = 'snmp-v2c';
        const communityDefault = document.getElementById('disc-community')?.value || 'public';
        const usedNodeIds = new Set((store.state.nodes || []).map(n => String(n.id || '')));
        let rackId = store.state.currentRack;
        if(!rackId || !store.state.racks.find(r=>r.id===rackId)){
            rackId = uid('rack');
            store.state.racks.push({ id:rackId, name:'Rack Discovery', sizeU:42 });
            store.state.currentRack = rackId;
        }

        const existingIdx = _discBuildExistingIndexes();
        // Guardie di merge (F5): un MAC "next-hop" — gateway L3-lite documentato, oppure
        // stesso MAC su piu' IP nel batch di Scopri (cross-subnet) — NON e' una chiave di
        // identita' affidabile → non fondere per-MAC su di esso, ripiega su hostname/IP
        // (il gateway stesso matcha per il suo IP). Sono le STESSE guardie del percorso di
        // preview/render (_discAttachMergeGuards): sharedMacs e' calcolato sull'INTERO
        // batch (store._discResults), cosi' un singolo host remoto non perde la
        // condivisione del MAC-gateway e badge preview ↔ esito import coincidono.
        if(typeof _discAttachMergeGuards === 'function') _discAttachMergeGuards(existingIdx);

        let imported=0, updated=0, floorCount=0, conflicts=0, vmKnown=0;
        const _importedEndpoints=[];
        const fvp = store.state.floorView || {x:0,y:0,zoom:1};
        const fpEl = document.getElementById('floorplan');
        const fpW  = fpEl ? fpEl.clientWidth  : 800;
        const fpH  = fpEl ? fpEl.clientHeight : 600;
        const baseX = Math.round((-fvp.x + fpW/2) / (fvp.zoom||1));
        const baseY = Math.round((-fvp.y + fpH/2) / (fvp.zoom||1));

        toImport.forEach(d=>{
            const def=TYPES[d.type]; if(!def) return;
            // SNMP attivo SOLO sui device che hanno risposto a SNMP durante lo Scopri
            // (d.snmpReachable). Chi non risponde viene importato SENZA driver SNMP: il
            // Sync non lo interroga (niente fail su chi non parla SNMP) e resta comunque
            // abilitabile a mano dal pannello Proprieta'. Chi risponde usa il driver
            // concreto rilevato (v1/v2c/v3); v2c solo come ripiego se la versione manca.
            const importDriver = d.snmpReachable ? (d.snmpDriver || driver) : '';
            const match = _discFindExistingDevice(d, existingIdx);
            // Gia' documentato come VM di un host: nessun tile accanto alla VM (era cosi' che lo stesso IP finiva su
            // due apparati). Non si aggiorna niente: la VM non e' un nodo, e una VM non entra nell'audit di presenza.
            if(!match.node && match.vm){ vmKnown++; return; }
            // MAC da SCRIVERE come identità del nodo: '' se è un MAC di next-hop
            // (gateway/proxy-ARP/VRRP) — non è l'identità dell'host (DISC-A1). Stesso
            // predicato del match (F4/F5): coerenza fra chi trova e chi scrive.
            const safeMac = _discMacIsNextHop(d.mac, existingIdx) ? '' : normalizeMacAddress(d.mac||'');
            if(match.conflict?.existing){
                _discMarkIpMacConflict(match.conflict.existing, d);
                conflicts++;
            }
            const foundExisting = match.node;
            if(foundExisting){
                const strongIdentity = _discHasStrongIdentity(d);
                const score = _discConfidenceScore(d);
                // com'era PRIMA di questa lettura: e' su questo che si decide se il nome e' automatico
                const before = { name: foundExisting.name, hostname: foundExisting.hostname, nameManual: foundExisting.nameManual,
                    ip: foundExisting.ip || foundExisting.currentIp || foundExisting.integration?.host || '' };
                const shouldRefreshIdentity = strongIdentity && (match.matchedBy === 'ip' || match.matchedBy === 'hostname');
                // UN TIPO SCELTO A MANO NON E' UN INDIZIO DI SOSTITUZIONE.
                // `typeManual` dice che il tipo di questo nodo l'ha DECISO una persona: e' una
                // decisione SULL'apparato, non una misura DELL'apparato, e una decisione non
                // puo' valere come prova che dietro quell'IP c'e' un'altra macchina.
                // Senza questa guardia bastava che il classificatore proponesse un tipo diverso
                // della stessa famiglia (`_discCanAutoRetype`: documentato `firewall`, proposto
                // `switch`) perche' la bandierina si rialzasse a OGNI scansione — e il rumore
                // cresceva con la CURA del documento: chi mappa meglio veniva punito di piu'.
                // E' la stessa lettura che `_applyRetype` (~50 righe sotto) faceva gia' quando
                // decide se SOVRASCRIVERE: l'app non ti cambiava la scelta ma continuava a
                // sospettare dell'apparato per averla fatta.
                // ⚠️ Vendor e hostname diversi restano com'erano: quelle sono MISURE lette
                // sull'apparato, e un loro cambio e' davvero il segno che e' stato sostituito.
                const typePinned = !!foundExisting.typeManual;
                const incomingReplacement = shouldRefreshIdentity && (
                    (!!d.vendor && !!foundExisting.brand && d.vendor !== foundExisting.brand) ||
                    (!!d.hostname && !!foundExisting.hostname && d.hostname !== foundExisting.hostname) ||
                    (!typePinned && _discCanAutoRetype(foundExisting.type, d.type))
                );

                const otherAddress = _discTouchNodeIdentity(foundExisting, d, match.matchedBy, existingIdx);
                _discRememberAddresses(foundExisting, d, match.matchedBy);
                foundExisting.vendorHint = d.vendorHint || _discVendorFromMac(d.mac) || foundExisting.vendorHint || '';
                foundExisting.identitySource = _discIdentitySource(d);
                const _svc = _discIdentityServices(d);   // dice quello che si è visto ORA: se non c'è niente, la voce se ne va
                if(_svc.length) foundExisting.identityServices = _svc; else delete foundExisting.identityServices;
                foundExisting.identityConfidence = d.identityConfidence || d.confidence?.level || foundExisting.identityConfidence || 'low';
                if(incomingReplacement){
                    foundExisting.possibleReplacement = true;
                    if(!Array.isArray(foundExisting.discoveryConflicts)) foundExisting.discoveryConflicts = [];
                    foundExisting.discoveryConflicts.push({
                        type:'identity-shift',
                        ip:d.ip || '',
                        oldType:foundExisting.type || '',
                        // Niente proposta di ri-tipizzazione su un tipo pinnato: il pannello
                        // legge `newType` per offrire «Adotta/Ignora» (app-properties-node.js),
                        // e proporre di cambiare un tipo gia' deciso e' lo stesso rumore della
                        // bandierina, scritto in un'altra riga. Se il reperto nasce da vendor o
                        // hostname (misure vere) resta — senza il pezzo sul tipo.
                        newType:typePinned ? '' : (d.type || ''),
                        oldBrand:foundExisting.brand || '',
                        newBrand:d.vendor || '',
                        source:foundExisting.identitySource || '',
                        confidence:score,
                        ts:new Date().toISOString(),
                    });
                    if(foundExisting.discoveryConflicts.length > 20) foundExisting.discoveryConflicts.splice(0, foundExisting.discoveryConflicts.length - 20);
                }
                // Hostname manual-first come il Sync (app-snmp.js:453): mai sovrascrivere
                // un hostname pinnato a mano (hostnameManual). Riempi se vuoto, o aggiorna
                // su identita' forte solo quando NON e' bloccato.
                if(!foundExisting.hostnameManual && (!foundExisting.hostname || shouldRefreshIdentity)){
                    foundExisting.hostname = d.hostname || foundExisting.hostname || '';
                }
                // IPv6 proposto dall'ND: riempi se vuoto (manual-first, non sovrascrive).
                if(!foundExisting.ip6 && d.ip6) foundExisting.ip6 = d.ip6;
                fillFromRead(foundExisting, 'mac', safeMac);   // riempie solo un MAC vuoto, e registra che l'ha visto la rete
                confirmFromRead(foundExisting, 'mac', safeMac);   // gia' presente e visto uguale dalla rete: confermato
                // Brand fill-if-empty (o se e' ancora il brand di default del tipo) come il
                // Sync (app-snmp.js:457-458): il vendor OUI/SNMP non clobbera mai un brand
                // scritto a mano. L'eventuale cambio vendor su identita' forte resta
                // tracciato in discoveryConflicts/possibleReplacement (sopra), non applicato.
                if(d.vendor){
                    const _defBrand = TYPES[foundExisting.type]?.brand || '';
                    const _brandNow = String(foundExisting.brand || '').trim();
                    if(!foundExisting.brandManual && (!_brandNow || _brandNow === _defBrand)){ foundExisting.brand = d.vendor; markFromRead(foundExisting, 'brand'); }
                    else confirmFromRead(foundExisting, 'brand', d.vendor);   // gia' quella marca, e la scansione dice la stessa: confermata
                }
                foundExisting.netbiosName = foundExisting.netbiosName || d.netbiosName || '';
                foundExisting.netbiosGroup = foundExisting.netbiosGroup || d.netbiosGroup || '';
                if(!Array.isArray(foundExisting.smbShares) || !foundExisting.smbShares.length) foundExisting.smbShares = Array.isArray(d.smbShares) ? d.smbShares : [];
                // Tipo: manual-first + P4 «proponi, non applicare». `foundExisting` e' un nodo
                // GIA' DOCUMENTATO (viene dall'indice del progetto): l'auto-retype EURISTICO non
                // si applica piu' da solo su di esso. La proposta e' gia' registrata sopra
                // (possibleReplacement + discoveryConflicts: tipo suggerito, sorgente, confidenza)
                // e si adotta con un'azione ESPLICITA dal pannello (adopt-retype) o si ignora.
                // Viene applicato SUBITO solo se l'utente ha ri-scelto il tipo a mano nel dialogo
                // Discovery (_typeManual = manuale-su-manuale). Cosi' anche i legacy pre-typeManual
                // sono protetti: un tipo gia' documentato = proposta, mai sovrascrittura silenziosa.
                // L'auto-apply del tipo dal classificatore resta solo per i nodi NUOVI di questa
                // sessione (ramo di creazione sotto, dove il tipo e' la prima documentazione).
                const _applyRetype = !!d._typeManual && (foundExisting.type !== d.type);
                if(_applyRetype){
                    const prevType = foundExisting.type;
                    foundExisting.type = d.type;
                    const prevDefaultPorts = TYPES[prevType]?.ports || 0;
                    const nextDefaultPorts = TYPES[d.type]?.ports || 0;
                    if(!foundExisting.ports || foundExisting.ports === prevDefaultPorts){
                        foundExisting.ports = nextDefaultPorts || foundExisting.ports;
                    }
                }
                if(d._typeManual) foundExisting.typeManual = true;
                // Nome manual-first come hostname/tipo: un nome pinnato a mano (nameManual)
                // non viene mai rinominato dall'import, nemmeno se coincide con host/IP/tipo.
                // Senza pin: sostituisci solo un nome vuoto o auto-generato (= host/IP/tipo), e solo con qualcosa di meglio.
                foundExisting.name = _discImportedName(before, d, { otherAddress, typeName: TYPES[foundExisting.type]?.name });
                if(!foundExisting.integration) foundExisting.integration = {};
                const hasDriverChoice = Object.prototype.hasOwnProperty.call(foundExisting.integration,'driver');
                // Solo se il device ha risposto a SNMP (importDriver valorizzato) e il nodo
                // non ha gia' una scelta driver: non sovrascriviamo mai una config manuale
                // ne' scriviamo un driver SNMP vuoto su un nodo gia' esistente.
                if(importDriver && (!hasDriverChoice || foundExisting.integration.driver==null)){
                    foundExisting.integration.driver = importDriver;
                    foundExisting.integration.community = foundExisting.integration.community || _discCommByIp.get(d.ip) || communityDefault;
                }
                foundExisting.integration.host   = foundExisting.integration.host   || d.ip || '';
                _discIndexNode(existingIdx, foundExisting);
                _recordDiscoveryObservation({
                    mac:d.mac, ip:d.ip, switchId:'', portId:'', ifName:'',
                    source:_discSourceInfo(d).label, confidence:_discConfidenceInfo(d).score/100
                });
                updated++; return;
            }
            // Responder SNMP -> driver + community; non-responder -> solo host, cosi'
            // il Sync lo salta finche' l'utente non abilita SNMP a mano dal pannello.
            const integration = importDriver
                ? { driver: importDriver, host: d.ip||'', community: _discCommByIp.get(d.ip) || communityDefault }
                : { host: d.ip||'' };
            let n;
            if(def.isFloor){
                const col = floorCount % 5, row = Math.floor(floorCount / 5);
                n = {
                    id: _nextNodeId(d.type, usedNodeIds), type: d.type,
                    name: _discDisplayName(d), hostname: d.hostname||'', ip: d.ip||'', ip6: d.ip6||'',
                    mac: safeMac,
                    brand: d.vendor || '',   // solo il vendor MISURATO: mai il default di catalogo del tipo
                    vendorHint: d.vendorHint || _discVendorFromMac(d.mac) || '',
                    identitySource: _discIdentitySource(d),
                    identityServices: _discIdentityServices(d),
                    identityConfidence: d.identityConfidence || d.confidence?.level || 'low',
                    possibleReplacement: !!d.possibleReplacement,
                    netbiosName: d.netbiosName || '',
                    netbiosGroup: d.netbiosGroup || '',
                    smbShares: Array.isArray(d.smbShares) ? d.smbShares : [],
                    x: baseX - 200 + col * 120,
                    y: baseY - 100 + row * 120,
                    ports: def.ports||1, integration,
                };
                floorCount++;
            } else {
                const sU   = def.sizeU||1;
                const rackU = _findFreeU(rackId, sU);
                n = {
                    id: _nextNodeId(d.type, usedNodeIds), type: d.type,
                    name: _discDisplayName(d), hostname: d.hostname||'', ip: d.ip||'', ip6: d.ip6||'',
                    mac: safeMac,
                    brand: d.vendor || '',   // solo il vendor MISURATO: mai il default di catalogo del tipo
                    vendorHint: d.vendorHint || _discVendorFromMac(d.mac) || '',
                    identitySource: _discIdentitySource(d),
                    identityServices: _discIdentityServices(d),
                    identityConfidence: d.identityConfidence || d.confidence?.level || 'low',
                    possibleReplacement: !!d.possibleReplacement,
                    netbiosName: d.netbiosName || '',
                    netbiosGroup: d.netbiosGroup || '',
                    smbShares: Array.isArray(d.smbShares) ? d.smbShares : [],
                    rackId, rackU, sizeU: sU, ports: def.ports||0, integration,
                };
            }
            markFilledFromRead(n, ['mac', 'brand']);   // nato da una scansione: MAC e marca li ha scritti la lettura, non una persona
            if(d._typeManual) n.typeManual = true;   // tipo scelto a mano nel dialogo = pinnato
            // MODELLO RICONOSCIUTO (misurato, exact): PROPOSTA sul nodo, NON scrive
            // il campo `model` (resta dichiarazione) e NON applica porte. Il pannello
            // offre «Adotta modello»; family -> niente (la variante la scegli tu).
            // Manual-first, come osTypeMeasured.
            if(d._modelMatch && d._modelMatch.confidence === 'exact'){
                n.modelMatch = { model: d._modelMatch.model || '', brand: d._modelMatch.brand || '',
                    sourceSlug: d._modelMatch.sourceSlug || null, source: d._modelMatch.source || '',
                    catalogVersion: d._modelMatch.catalogVersion || null };
            }
            // NB: le NIC fuse (d._foldedRows) NON diventano porte: l'apparato le dichiara da se'
            // (ifTable/ipAddrTable) e al primo Sync ogni NIC torna come PORTA col suo IP, agganciata
            // per ifIndex (app-snmp.js). Sul nodo restano solo gli INDIRIZZI (`ownIps`), per
            // riconoscerlo alla prossima scansione da uno qualunque di essi.
            _discTouchNodeIdentity(n, d, match.matchedBy || 'new', existingIdx);
            _discRememberAddresses(n, d);
            if(match.conflict?.existing){
                n.discoveryConflicts = [{
                    type:'ip-mac',
                    ip:d.ip || '',
                    existingNodeId:match.conflict.existing.id || '',
                    existingMac:match.conflict.oldMac || '',
                    seenMac:normalizeMacAddress(d.mac || ''),
                    ts:new Date().toISOString(),
                }];
            }
            store.state.nodes.push(n);
            _recordDiscoveryObservation({
                mac:d.mac, ip:d.ip, switchId:'', portId:'', ifName:'',
                source:_discSourceInfo(d).label, confidence:_discConfidenceInfo(d).score/100
            });
            _discIndexNode(existingIdx, n);
            if(_isLeafEndpoint(d.type, n)) _importedEndpoints.push(n);
            imported++;
        });

        let autoLinked=0;
        const hasFdbCache = Object.values(store._topoFdbCache || {}).some(fdb => Object.keys(fdb || {}).length > 0);
        if(hasFdbCache){
            for(const ep of _importedEndpoints){
                if(_autoLinkEndpoint(ep.id).ok) autoLinked++;
            }
        }

        if(takeSnapshot() !== _before){ recordSnapshot(_before); markDirty(); }
        renderAll(); renderCables();
        // Fine import: gli avvistamenti appena registrati vanno nel loro archivio
        // subito, senza aspettare che qualcuno prema Salva (sono una misura).
        if(imported > 0 || updated > 0) _persistObservations();
        closeDiscovery();
        if(_importedEndpoints.length){
            const first=_importedEndpoints[0];
            selId=first.id; selType='node';
            renderAll();
            focusNode(first);
        } else if(imported - floorCount > 0){
            switchRack(rackId);
        }
        const parts = [];
        if(imported - floorCount > 0) parts.push(_dt('disc.imp.inRack','{n} in rack',{n:imported - floorCount}));
        if(floorCount > 0)            parts.push(_dt('disc.imp.inFloor','{n} in planimetria',{n:floorCount}));
        if(updated > 0)               parts.push(_dt('disc.imp.updated','{n} aggiornati',{n:updated}));
        if(autoLinked > 0)            parts.push(_dt('disc.imp.autoLinked','{n} collegati auto',{n:autoLinked}));
        if(conflicts > 0)             parts.push(_dt('disc.imp.conflicts','{n} conflitti IP/MAC',{n:conflicts}));
        if(vmKnown > 0)               parts.push(_dt('disc.imp.vmKnown','{n} già documentati come VM',{n:vmKnown}));
        // Storia del documento: l'import da discovery è un evento strutturale come
        // aggiungere un device o un Sync. pushHistory() lo rende annullabile, ma il
        // GIORNALE «chi/quando/cosa» non lo registrava — un buco nella provenienza (gruppo G).
        if(imported || updated || autoLinked){
            logAudit('discovery-import', {
                target: _dt('disc.imp.auditTarget','Scoperta di rete'),
                summary: parts.join(' · '),
            });
        }
        const progress = document.getElementById('disc-progress');
        if(progress){
            progress.innerHTML = `<span class="tm-ok">${escapeHTML(_dt('disc.imp.done','Import completato - {parts}',{parts:parts.join(' · ') || _dt('disc.imp.nothing','nessuna novità')}))}</span>`
                + _discSummaryHtml(store._discResults, { imported, updated, autoLinked });
        }
        _showToast(parts.join(' · ') || _dt('msg.ui.nothingNew','Nessuna novità'), imported||updated ? 'ok' : 'warn');
    } finally {
        store._discImporting=false;
        if(ibtn) ibtn.innerHTML = `<i class="fas fa-file-import"></i> ${_dt('pnl.disc.addSelected','Aggiungi selezionati')}`;
        if(sbtn) sbtn.disabled = false;
        _discUpdateImportBtn();
    }
}

expose({
    openDiscovery, closeDiscovery, _closeDiscoveryOverlayClick, runDiscovery,
    importDiscovered,
    _discExistingNode, _discDocumentedDriver, _discRenderTable, _discCrawlRow, _discArpRow, _discVendorLabel,
    _discApplyEdges, _discDisplayName, _discMergeRows,
});

// ASSE B — superficie DINAMICA tabella Scopri (righe rese da _discRenderTable):
// checkbox "seleziona tutti" (statico) + per-riga toggle/tipo (dinamici) via
// data-change. Le fn escono da expose(); ricevono l'elemento (che porta data-idx).
// L'event delegation funziona anche sugli elementi creati dopo il load: il listener
// vive sul document, non sul singolo <tr>.
// «Solo ping» e le due opzioni che vivono di SNMP (sondare i muti all'ICMP, seguire i vicini LLDP/CDP) si escludono a vicenda, e la
// casella che si spunta per ULTIMA vince: nessuna voce resta grigia e inutilizzabile, e quella che si accende spegne chi la contraddice.
const _DISC_SNMP_OPTS = ['disc-ignore-ping','disc-expand-topology'];
function _discPingOnlyChanged(){
    if(!document.getElementById('disc-ping-only')?.checked){ _discRenderFootSummary(); return; }
    for(const id of _DISC_SNMP_OPTS){ const el = document.getElementById(id); if(el) el.checked = false; }
    _discRenderFootSummary();
}
function _discSnmpOptChanged(el){
    if(!el?.checked) return;
    const po = document.getElementById('disc-ping-only'); if(po) po.checked = false;   // la voce spuntata per ultima vince
    _discRenderFootSummary();
}

registerChangeActions({
    'disc-grp': (el) => _discGroupToggle(el.dataset.grp, el.checked),
    'disc-speed': () => _discPingOnlyChanged(),
    'disc-snmp-opt':  (el) => _discSnmpOptChanged(el),
    'disc-selall': (el) => discSelectAll(el.checked),
    'disc-row':    (el) => _discOnRowToggle(el),
    'disc-type':   (el) => _discOnTypeChange(el),
    'disc-vlan':   (el) => _onDiscVlanChange(el),
    // «Reti conosciute»: la casella aggiunge o toglie la voce DAL TESTO del campo (lib/scan-ranges.js), che resta l'unica fonte.
    'disc-net':    (el) => {
        const f = document.getElementById('disc-subnet'); if(!f) return;
        f.value = toggleScanTarget(f.value, el.dataset.cidr, !!el.checked);
        _discAfterRangesChange();
    },
});
// Il testo del campo cambia mentre si digita: caselle, altezza e campo VLAN lo seguono.
registerInputActions({
    'disc-subnet-edit': () => _discAfterRangesChange(),
    // La community scritta per UNA rete: solo in memoria (si svuota alla chiusura del dialogo).
    'disc-comm': (el) => { const r = el.dataset.range; if(el.value) _discRangeCommunity[r] = el.value; else delete _discRangeCommunity[r]; },
    // La community del campo comune cambia: i suggerimenti uguali a lei non servono piu' (e quelli diversi tornano).
    'disc-community-edit': () => { _discRenderCommunityRows(); _discSyncCommPh(); },
});
// ASSE B: bottone "Nuova ricerca" (fase RISULTATI → torna al SETUP) via data-act,
// non onclick inline (tetto a cricchetto handler inline).
registerClickActions({
    'disc-pop': (el) => { if(_discPopBtn === el && _discPopPinned) _discPopHide(); else _discPopShow(el, true); },
    'disc-grp-xp': (el) => _discGroupToggleOpen(el.dataset.grp),
    'disc-new-search': () => _discShowSetupPhase(),
    // Coda ASSE B (netmapper.html static): bottone «Scopri» + modale discovery.
    'disc-open':      () => openDiscovery(),
    'disc-backdrop':  (el, ev) => { if (ev.target === el) _closeDiscoveryOverlayClick(); },
    'disc-close':     () => closeDiscovery(),
    'disc-run':       () => runDiscovery(),
    'disc-import':    () => importDiscovered(),
    'disc-fold-split':(el) => _discFoldSplit(el),
    'disc-merge':     () => _discAskMerge(),
    // «Usa la loro community»: la propone un dato che il progetto ha gia'; si usa SOLO con questo clic, e il valore va nel campo mascherato
    // della rete (mai in un attributo o in un testo).
    'disc-comm-use': (el) => {
        const r = el.dataset.range;
        const h = _discPlanView ? communityHints(store.state && store.state.nodes, _discPlanView.ranges).find(x => x.text === r) : null;
        if(!h || h.distinct !== 1 || h.value == null) return;
        _discRangeCommunity[r] = h.value;
        _discCommSig = '';   // la riga si ridisegna: il suggerimento usato scompare e il campo si riempie
        _discRenderCommunityRows();
    },
});

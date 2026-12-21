// ============================================================
// PROPERTIES PANEL — CORE (dispatcher renderProps + builder condivisi)
// ============================================================
// MODULO ESM (migrato da lib/app-properties.js): il cuore del pannello proprietà.
// Dispatcher renderProps() → delega ai 4 renderer (_renderNodeProps ancora classic;
// port/link/floor già nel bundle) via win.*. I builder condivisi (_buildPropsHeader,
// _buildNetAccessHtml, _propsSectionIsOpen, setPropsSectionState, _props*) sono usati
// da MOLTI file classic + dalle foglie + dagli onclick/ontoggle inline → expose().
// Stato sezioni (_propsSectionsState) è module-private (nessuno lo legge da fuori).
// Simboli legacy via win.*; t dal ponte.
// ── ASSE B (coda): gli handler inline dei builder condivisi (inventory + «Rete &
//    Accesso») sono passati a event delegation — vedi i blocchi registerClickActions/
//    ToggleActions + node-field/node-field-manual/device-wifi (registrate in app.js).
// ============================================================
import { win, expose, t } from './_bridge.js';
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { escapeHTML } from './app-util.js';
import { sourceRows } from '../lib/dcim-source-view.js';   // cosa DICHIARA il DCIM importato: sola lettura, `node.source` non è roba dell'utente
import { fieldSource } from '../lib/field-provenance.js';   // da dove viene il valore che il campo mostra: marcato da una lettura, o confermato da quella di adesso
import { STATUSES, normalizeStatus, statusFinding } from '../lib/device-status.js';   // stato operativo dichiarato: cambia la LETTURA del silenzio, mai la misura
import { TYPES } from './app-types.js';   // ritiro ponte fase 1: catalogo tipi (ex TYPES)
import { nodeOsCode, nodeOsField, osChoices } from '../lib/os-icon.js';   // il menu «Sistema operativo»: voci e campo
import { _isLeafEndpoint, _autoLinkEndpointUI } from './app-autolink.js';   // ritiro ponte: funzioni nucleo/tipi/autolink (ex win.*) + (ASSE B coda) bottone auto-link

import { _mgmtRow } from './app-management.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { _updateFloorToolbarVisibility } from './app-search-zoom-rack.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { _renderNodeProps } from './app-properties-node.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { _renderPowerCableProps } from './app-power-cable.js';   // la scheda del cavo di alimentazione
import { _renderPortProps, _renderPduOutletProps } from './app-properties-port.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { _renderLinkProps } from './app-properties-link.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { applyPanelTiles } from './app-props-tiles.js';
import { _renderFloorProps } from './app-properties-floor.js';   // ritiro ponte: coda funzioni A (batch 1/2) (ex win.*)
import { _renderVmProps } from './app-properties-vm.js';   // 5o scope: scheda macchina virtuale (selType==='vm')
import { _deviceHasWifi, _isWifiCapable, toggleNodeLock } from './app.js';   // ritiro ponte: coda funzioni A (batch 2/2) (ex win.*) + (ASSE B coda) lucchetto manual-first
import { _radioIfacesHtml } from './app-wifi.js';   // ritiro ponte: coda funzioni A (batch 2/2) (ex win.*)
import { registerToggleActions, registerClickActions } from './app-delegation.js';   // ASSE B: fisarmoniche + header via event delegation (ex ontoggle/onclick inline)
import { pingButtonHtml, pingResultHtml } from './app-ping.js';
import { nettoolButtonHtml, nettoolResultHtml } from './app-nettools.js';   // DNS accanto all'Hostname, «Chi risponde» accanto al MAC   // «Ping» a mano accanto all'IP

// MAC da mostrare per un device: il MAC di device se c'e', altrimenti fallback
// alla PORTA col suffisso numerico piu' basso (gli apparati SNMP — switch/router/
// firewall — non hanno un MAC di device, i MAC stanno sulle porte). Stessa logica
// del registro asset PDF (cf09509 / lib/api-shape applyPortMacFallback), qui per
// il pannello Proprieta'. Solo DISPLAY: non scrive node.mac (resta il manuale).
function _deviceMacOrPort(n) {
    if (n && n.mac) return n.mac;
    const ports = (store.state && store.state.ports) || {};
    const prefix = String(n && n.id) + '-';
    let best = null, bestN = Infinity;
    for (const pid in ports) {
        if (pid.slice(0, prefix.length) !== prefix) continue;
        const m = ports[pid] && ports[pid].mac;
        if (!m) continue;
        const suf = parseInt(pid.slice(prefix.length), 10);
        const nn = Number.isFinite(suf) ? suf : Infinity;
        if (nn < bestN) { bestN = nn; best = String(m).toUpperCase(); }
    }
    return best || '';
}

// ---- Preferenze apertura sezioni (fisarmoniche) — estratte da app.js (R1) ----
const _PROPS_SECTIONS_PREF_KEY = 'infranet.props.sections.v1';
let _propsSectionsState = { integration:true };

try{
    const saved = JSON.parse(localStorage.getItem(_PROPS_SECTIONS_PREF_KEY) || '{}');
    if(saved && typeof saved === 'object') _propsSectionsState = { ..._propsSectionsState, ...saved };
}catch(_){}

/** Default d'apertura per ID sezione del pannello proprieta.
 *  Le sezioni "ad alta frequenza" (Rete&Accesso, Layout porte, blocco
 *  specifico device) sono aperte; quelle "rare" (LAG, Integrazione)
 *  sono chiuse. L'utente puo' sempre cambiare e la scelta viene
 *  persistita in localStorage. */
const _PROPS_DEFAULT_CLOSED = new Set([
    'if-health',   // salute delle interfacce: una rete sana e' quasi tutta a zero, la scheda non deve occupare il pannello da sola
    'sensors-health',   // sensori ambientali: idem, e su una VM c'e' solo «non pubblicati»
    'floor-health',     // soglie di salute dell'utente: si scrivono una volta
    'floor-rules',      // regole del progetto (rinnovo IP, salvataggio, fotografia): si scelgono una volta
    'lag-groups',
    'integration',
    'notes',
    // Contesto progetto: tieni aperte solo le 2 sezioni piu' usate
    // (Immagine, VLAN). Colori si apre on-demand. (Auto-poll e rinnovo IP
    // erano usciti nel popover "Automazioni"; le REGOLE del progetto sono tornate qui, il popover dice solo QUANDO parte un giro.)
    'floor-colors',
]);
export function _propsSectionIsOpen(key){
    if(key in _propsSectionsState) return _propsSectionsState[key] !== false;
    return !_PROPS_DEFAULT_CLOSED.has(key);
}

export function setPropsSectionState(key, open){
    // Esce se il valore non cambia. Un <details> che nasce GIA' aperto emette un evento 'toggle' al disegno, e il
    // pannello VM ne ha sei: ogni disegno (ogni campo scritto) faceva sei scritture in localStorage per ricordare
    // quello che era gia' ricordato. «Non cambia» = il valore effettivo (il default conta come ricordato).
    if(_propsSectionIsOpen(key) === !!open) return;
    _propsSectionsState[key] = !!open;
    try{ localStorage.setItem(_PROPS_SECTIONS_PREF_KEY, JSON.stringify(_propsSectionsState)); }catch(_){}
}

// ASSE B (ritiro ponte): OGNI fisarmonica del pannello proprieta ora porta
// data-toggle="props-section" data-section="<id>" invece dell'ontoggle inline
// che chiamava setPropsSectionState. UN'unica azione delegata (in cattura,
// perche `toggle` non fa bubbling) legge la sezione da data-section e il nuovo
// stato da el.open. setPropsSectionState resta in expose() (la chiamano gli
// helper e2e come globale + app-shared-segment via import).
registerToggleActions({ 'props-section': (el) => setPropsSectionState(el.dataset.section, el.open) });

/** Espande/comprime tutte le fisarmoniche del pannello proprieta correnti.
 *  Imposta l'attributo open e dispatcha 'toggle' cosi setPropsSectionState
 *  viene chiamato dall'ontoggle inline e lo stato persiste. */
function _propsExpandAll(){
    document.querySelectorAll('#props-panel details.props-collapsible:not([open])').forEach(d => {
        d.open = true; d.dispatchEvent(new Event('toggle'));
    });
}
function _propsCollapseAll(){
    document.querySelectorAll('#props-panel details.props-collapsible[open]').forEach(d => {
        d.open = false; d.dispatchEvent(new Event('toggle'));
    });
}
/** Ripristina lo stato d'apertura predefinito: cancella le preferenze
 *  utente e applica i default intelligenti (chiusi: LAG, Integrazione, Note;
 *  aperti: gli altri). */
function _propsResetSections(){
    _propsSectionsState = {};
    try{ localStorage.removeItem(_PROPS_SECTIONS_PREF_KEY); }catch(_){}
    renderProps();
}

// ASSE B (ritiro ponte): i 3 bottoni "espandi tutto / comprimi tutto / ripristina
// sezioni" dell'header del pannello proprieta sono IDENTICI in ogni renderer
// (link/node/floor/port), che ora usano data-act invece di onclick. Le fn restano
// module-private (in scope qui, hoisted) + in expose() finche' i pannelli non
// ancora migrati le chiamano ancora inline.
registerClickActions({
    'props-expand-all':     () => _propsExpandAll(),
    'props-collapse-all':   () => _propsCollapseAll(),
    'props-reset-sections': () => _propsResetSections(),
    // Builder condivisi «Rete & Accesso» (ASSE B coda): lucchetto manual-first del
    // campo (ex onclick="toggleNodeLock(field);renderProps()") e bottone auto-link
    // dell'endpoint (ex onclick="_autoLinkEndpointUI()"). renderProps e' locale a questo modulo.
    'node-lock':         (el) => { toggleNodeLock(el.dataset.field); renderProps(); },
    'autolink-endpoint': () => _autoLinkEndpointUI(),
});

// ============================================================
// PROPERTIES PANEL FRONTEND
// Rendering pannello propriet? per nodi, porte, cavi e contesto floor.
// ============================================================

/** Costruisce la fisarmonica "Rete & Accesso" (Hostname/IP/Mgmt/MAC)
 *  usata uniformemente da rack e floor.
 *  Opzioni:
 *    - ipPlaceholder   (string, default '192.168...')
 *    - showMac         (bool, default true)
 *    - macLabel        (string, default 'MAC address')
 *    - macPlaceholder  (string, default '00:11:22:33:44:55')
 *  Ritorna stringa HTML, o '' se il device non ha senso di esporlo. */
/** Genera i campi inventario standard (Marca, Modello, Seriale, Firmware/OS +
 *  Garanzia / Fine vita) da inserire come PRIMI campi dentro la fisarmonica
 *  device-specifica. Sostituisce la vecchia fisarmonica "Inventario" separata:
 *  cosi' tutte le informazioni del device stanno in un unico posto coerente.
 *  Il placeholder degli input usa quello che ENTITY-MIB ha popolato in
 *  `n.integration.inventory` (se presente) cosi' l'utente vede il valore
 *  rilevato dall'SNMP anche quando non ha ancora confermato manualmente.
 *  Garanzia e fine vita NON hanno un gemello misurato: nessun apparato dice via
 *  SNMP quando scade il contratto o quando il vendor smette di venderlo — sono
 *  DICHIARATE e basta (`n.warrantyUntil` / `n.eolDate`, data ISO). Restano vuote
 *  finche' qualcuno non le scrive: assenza, mai uno zero o una data inventata. */
// Lucchetto manual-first VISIBILE: riflette e commuta il flag `<campo>Manual`.
// UN significato solo per tutti i campi che lo portano — «questo valore è MIO,
// non riscrivetelo» — ma cambia CHI lo riscriverebbe, e quindi cambia il testo:
//   · hostname / IP / IPv6 → li aggiorna la RETE (Sync, Verifica) → `lock.locked`
//   · stato operativo      → non lo misura nessuno, lo DICHIARA un DCIM → `lock.decl*`
// ⚠️ Il testo del lucchetto dello stato non promette una protezione che non c'è
// ancora: dice che cosa il segno REGISTRA, non che cosa impedisce. Vive in due
// builder (inventario e Rete & Accesso), quindi sta qui e non dentro uno dei due.
//   · modello / matricola / firmware (`kind === 'id'`) → li legge l'apparato e la Verifica li confronta:
//     chiuso, la Verifica non li contesta (si chiude da solo quando li scrivi tu)
// «Sistema operativo»: un menu solo per ogni apparato (le voci da lib/os-icon.js). Un hypervisor o un homelab ha gia' la «Piattaforma», che e' il suo.
export function _osFieldHtml(n){
    if(n.type === 'hypervisor' || n.type === 'homelab') return '';
    const current = nodeOsCode(n);
    const choices = osChoices(n.type, current);
    const opt = ([code, name]) => `<option value="${escapeHTML(code)}"${code === current ? ' selected' : ''}>${escapeHTML(name || t(code ? 'o.other' : 'o.notDeclared'))}</option>`;
    // Due gruppi: gli apparati di rete e le distribuzioni Linux.
    const group = (key, label) => `<optgroup label="${escapeHTML(label)}">${choices.filter((c) => c[2] === key).map(opt).join('')}</optgroup>`;
    const opts = choices.filter((c) => !c[2] && c[0] !== 'altro').map(opt).join('')
        + group('net', t('os.groupNet')) + group('linux', 'Linux')
        + choices.filter((c) => c[0] === 'altro').map(opt).join('');
    return `<div class="prop-group" data-os-field><label>${t('f.os')}</label><div style="display:flex;gap:5px;align-items:center"><select style="flex:1;min-width:0" data-change="update-n" data-nfield="${escapeHTML(nodeOsField(n.type))}" data-ncoerce="stropt">${opts}</select>${_lockBtn('os',!!n.osManual,'os')}</div></div>`;
}

function _lockBtn(field, locked, kind){
    const _k = kind === 'os' ? (locked?'lock.osLocked':'lock.osUnlocked') : kind === 'id' ? (locked?'lock.idLocked':'lock.idUnlocked')
        : kind ? (locked?'lock.declLocked':'lock.declUnlocked') : (locked?'lock.locked':'lock.unlocked');
    return `<button type="button" class="toolbar-btn" style="padding:2px 7px;margin:0;font-size:var(--fs-sm);line-height:1${locked?';color:var(--accent);border-color:var(--accent)':''}" data-tip="${t(_k)}" aria-label="${t(_k)}" aria-pressed="${locked?'true':'false'}" data-act="node-lock" data-field="${field}"><i class="fas fa-lock${locked?'':'-open'}"></i></button>`;
}

/** Il segno di provenienza di un campo in cui il DICHIARATO e il LETTO vivono in
 *  due posti diversi: `n.<campo>` e' quello che ha scritto una persona,
 *  `integration.inventory.<campo>` quello che ha letto la scansione. Finora la
 *  differenza la raccontava un paragrafo per campo; ora la dice il segno.
 *  ⚠️ Il valore letto si prende da `inventory`, MAI dal placeholder: per
 *  `brand` il placeholder puo' venire dal CATALOGO (`d.brand`), che e' un
 *  suggerimento e non una misura — segnarlo «Misurato» sarebbe una bugia.
 *  ⚠️ Nessun segno se la libreria non c'e': meglio niente che un grigio che
 *  afferma «non risulta» su una cosa che non abbiamo guardato. */
export function _ctyMark(declared, read, copied){
    if (typeof certaintyForField !== 'function') return '';
    // `copied`: il valore l'ha scritto o confermato una LETTURA (fieldSource) e non una persona — il Sync
    // riempie i campi vuoti, e senza questo il punto direbbe «Dichiarato».
    const c = certaintyForField(declared, read, { copiedFromRead: !!copied });
    // ⭐ NESSUN SEGNO SU UN CAMPO VUOTO (deciso il 04/09, guardando il risultato).
    //    La regola che ne esce è più pulita di quella che avevo scritto: il segno
    //    dice DA DOVE VIENE un valore — se il valore non c'è, la domanda non si
    //    pone, e il campo vuoto lo dice già da sé. Quattro anelli grigi in fila
    //    aggiungevano un segno senza aggiungere un'informazione, e a colpo d'occhio
    //    somigliavano a quattro avvisi.
    // ⚠️ NON è in contraddizione con la Panoramica, che il dato mancante lo disegna
    //    tratteggiato: là la domanda la pone la RIGA, che esiste comunque; qui a
    //    porla sarebbe stato il segno stesso. `certaintyForField` continua a
    //    rispondere `absent` — è il renderer a non disegnarlo, ed è giusto così:
    //    la logica resta onesta, la presentazione decide cosa vale la pena mostrare.
    if (c.grade === 'undeclared' || c.grade === 'unread') return '';
    const tip = t('cty.' + c.grade) + ' — ' + t('cty.tip.' + c.grade);
    return ` <span class="cty-mark cty-${escapeHTML(c.grade)}" data-tip="${escapeHTML(tip)}" aria-label="${escapeHTML(tip)}"></span>`;
}

/** Una voce della legenda. È una funzione del file, non una lambda dentro il
 *  builder, perché lo scanner dell'escaping riconosce i builder HTML dello
 *  stesso file (regola compositiva) e non le arrow assegnate a una const: così
 *  il cricchetto delle interpolazioni non provate resta dov'era invece di
 *  salire di tre. ⚠️ Il grado passa da escapeHTML come ovunque — viene da un
 *  insieme chiuso, ma il cricchetto non lo sa e ha ragione a non fidarsi. */
function _ctyLegendItemHtml(g){
    return `<span class="cty-leg-i"><span class="cty-mark cty-${escapeHTML(g)}"></span>${escapeHTML(t('cty.' + g))}</span>`;
}

/** La legenda, UNA volta in cima al blocco: l'alfabeto si impara qui e vale per
 *  tutti i campi che portano il segno. ⚠️ Mostra i tre gradi che in questo blocco
 *  possono davvero capitare — elencarne cinque prometterebbe distinzioni che qui
 *  non si fanno (una contraddizione la dichiara chi ha la misura confermata). */
export function _ctyLegendHtml(coppie){
    if (typeof certaintyForField !== 'function') return '';
    // ⚠️ La legenda si mostra solo se sotto c'e' almeno un segno da spiegare. Su un
    // apparato ancora vuoto spiegherebbe simboli che non compaiono — la stessa
    // forma di rumore degli anelli grigi, un piano piu' su. E per lo stesso motivo
    // elenca i due gradi che qui possono CAPITARE: `absent` non si disegna piu',
    // quindi non va promesso. Una legenda che nomina un segno che non arriva mai e'
    // una frase che nessun cancello verifica.
    if (!(coppie || []).some(([d, r]) => certaintyForField(d, r).grade !== 'undeclared' && certaintyForField(d, r).grade !== 'unread')) return '';
    // ⚠️ Il grado sta sul PUNTO, non sulla voce: se stesse sulla voce colorerebbe
    // anche l'etichetta, e una legenda con tre parole colorate grida piu' dei campi
    // che deve spiegare. Il colore lo porta il segno; la parola resta neutra.
    const voci = ['declared', 'measured'].map(_ctyLegendItemHtml).join('');
    return `<div class="cty-legend" data-tip="${escapeHTML(t('cty.legendTip'))}"><span class="cty-leg-t">${escapeHTML(t('cty.legend'))}</span>${voci}</div>`;
}

export function _buildInventoryFieldsHtml(n, d){
    const inventory = (n.integration && n.integration.inventory) || {};
    const placeholders = {
        brand:        escapeHTML(inventory.brand || (d && d.brand) || ''),
        model:        escapeHTML(inventory.model || ''),
        serialNumber: escapeHTML(inventory.serialNumber || ''),
        firmwareVer:  escapeHTML(inventory.firmwareVer || ''),
    };
    // Stato operativo DICHIARATO. Vuoto = non dichiarato, ed è il default: i progetti
    // che esistono si comportano esattamente come prima. `node-field-manual` scrive
    // anche `statusManual`, e il lucchetto accanto lo mostra e lo commuta.
    // ⚠️ Il flag REGISTRA che lo stato è una tua dichiarazione; oggi non IMPEDISCE
    // niente, perché l'unico altro scrittore di `node.status` è l'import DCIM, che
    // crea un progetto NUOVO e non ha nessuna tua scelta da sovrascrivere. Sarà la
    // metà che RISCRIVE del Sync a doverlo leggere, e non lo scoprirà per gentilezza:
    // `test/stato-dichiarato-manual-first.test.js` fa fallire ogni nuovo scrittore di
    // `node.status` che non consulti il flag o non si dichiari fra le eccezioni.
    const curStatus = normalizeStatus(n.status);
    const statusOpts = [''].concat(STATUSES).map(s =>
        `<option value="${escapeHTML(s)}"${s === curStatus ? ' selected' : ''}>${escapeHTML(t(s ? 'status.' + s : 'status.undeclared'))}</option>`
    ).join('');
    // Il pieno e' una COPIA della lettura corrente (scritta dal Sync, non toccata da allora)? Allora e' misurato.
    // Misurato se il campo e' marcato O se l'apparato lo conferma adesso (fieldSource). Per la marca, che puo' venire
    // dall'OUI e non dall'ENTITY-MIB, una lettura che scrive il nome in un altro modo non la smentisce (lenient).
    const _copiato = (f) => fieldSource(n, f, inventory[f], { lenient: f === 'brand' }) === 'measured';
    const _ctyCoppie = [[n.brand, inventory.brand], [n.model, inventory.model],
        [n.serialNumber, inventory.serialNumber], [n.firmwareVer, inventory.firmwareVer]];
    return _ctyLegendHtml(_ctyCoppie) + `
        <div class="prop-group"><label>${t('field.brand')}${_ctyMark(n.brand, inventory.brand, _copiato('brand'))}</label><input value="${escapeHTML(n.brand||'')}" placeholder="${placeholders.brand}" data-change="node-field" data-field="brand"></div>
        <div class="prop-group"><label>${t('field.model')}${_ctyMark(n.model, inventory.model, _copiato('model'))}</label><div style="display:flex;gap:5px;align-items:center"><input style="flex:1;min-width:0" value="${escapeHTML(n.model||'')}" placeholder="${placeholders.model}" data-change="node-field" data-field="model">${_lockBtn('model',!!n.modelManual,'id')}</div></div>
        <div class="prop-group"><label>${t('field.serial')}${_ctyMark(n.serialNumber, inventory.serialNumber, _copiato('serialNumber'))}</label><div style="display:flex;gap:5px;align-items:center"><input style="flex:1;min-width:0" value="${escapeHTML(n.serialNumber||'')}" placeholder="${placeholders.serialNumber}" data-change="node-field" data-field="serialNumber">${_lockBtn('serialNumber',!!n.serialNumberManual,'id')}</div></div>
        <div class="prop-group"><label>${t('field.firmwareVersion')}${_ctyMark(n.firmwareVer, inventory.firmwareVer, _copiato('firmwareVer'))}</label><div style="display:flex;gap:5px;align-items:center"><input style="flex:1;min-width:0" value="${escapeHTML(n.firmwareVer||'')}" placeholder="${placeholders.firmwareVer}" data-change="node-field" data-field="firmwareVer">${_lockBtn('firmwareVer',!!n.firmwareVerManual,'id')}</div></div>${_osFieldHtml(n)}
    <div class="prop-group"><label>${t('field.status')}</label><div style="display:flex;gap:5px;align-items:center"><select style="flex:1" data-tip="${t('field.statusTip')}" data-change="node-field-manual" data-field="status">${statusOpts}</select>${_lockBtn('status',!!n.statusManual,true)}</div></div>
        <div class="prop-group"><label>${t('field.warranty')}</label><input type="date" value="${escapeHTML(n.warrantyUntil||'')}" data-tip="${t('field.warrantyTip')}" data-change="node-field" data-field="warrantyUntil"></div>
        <div class="prop-group"><label>${t('field.eol')}</label><input type="date" value="${escapeHTML(n.eolDate||'')}" data-tip="${t('field.eolTip')}" data-change="node-field" data-field="eolDate"></div>
    ` + _buildDcimSourceHtml(n) + _buildIdentityStaleHtml(n) + _buildStatusFindingHtml(n);
    // ⚠️ CONCATENAZIONE, non interpolazione dentro il template: `${...}` che torna
    // stringa vuota lascia comunque il newline e l'indentazione della riga, e il
    // golden render — che confronta l'output byte a byte — segnalerebbe 20 diff di
    // puro spazio bianco. Così un device SENZA dichiarazione DCIM rende identico a
    // prima, e il golden resta un oracolo invece di diventare rumore da rigenerare.
}

/** L'incontro fra lo stato che hai DICHIARATO e quello che la rete ha RISPOSTO.
 *  Due esiti soltanto, e sono asimmetrici di proposito (lib/device-status.js):
 *  «assente, come dichiarato» è una nota muta — spiega un silenzio che avevi
 *  previsto; «risponde, ma è dichiarato fuori servizio» è ambra, perché è la
 *  contraddizione, ed è la ragione per cui il campo esiste. Senza questa seconda
 *  riga lo stato sarebbe solo un modo per far sparire i rossi.
 *  Riga assente quando non c'è niente da dire: nessuno stato dichiarato, oppure
 *  nessuna misura con cui confrontarlo. */
function _buildStatusFindingHtml(n){
    const f = statusFinding(n && n.status, n && n.proof && n.proof.status);
    if(!f) return '';
    const conflict = f.code === 'status.aliveNotInService';
    const icon = conflict ? 'fa-triangle-exclamation' : 'fa-circle-minus';
    const txt = t(f.code, { s: t('status.' + f.status) });
    return `<div class="prop-status-note${conflict ? ' is-conflict' : ''}"><i class="fas ${icon}"></i> <span>${escapeHTML(txt)}</span></div>`;
}

/** L'età della misura d'identità. Il segnaposto grigio dei quattro campi qui sopra
 *  è quello che l'ENTITY-MIB ha letto — ma una lettura che non porta identità
 *  (walk troncata, apparato senza quella MIB) non cancella piu' la misura buona di
 *  prima: resta, marcata «ultimo noto» (lib/identity-reconcile.js). Se non lo si
 *  dicesse, un modello di mesi fa si leggerebbe come appena misurato.
 *  Riga assente quando la misura è riconfermata o non c'è: un avviso che compare
 *  sempre non è piu' un avviso. */
function _buildIdentityStaleHtml(n){
    const inv = (n && n.integration && n.integration.inventory) || null;
    if(!inv || inv.stale !== true) return '';
    const at = Date.parse(inv.measuredAt || '');
    const when = isNaN(at) ? '' : ' · ' + t('inv.measuredOn', { d: new Date(at).toLocaleDateString() });
    return `<div class="prop-inv-stale"><i class="fas fa-clock-rotate-left"></i> <span>${escapeHTML(t('inv.lastKnown') + when)}</span></div>`;
}

/** Quello che il DCIM importato DICHIARA di questo apparato: di chi è (tenant),
 *  com'è dichiarato (stato), che mestiere fa (ruolo), che NOS monta (platform).
 *  Sola lettura, e per due motivi che vale la pena ricordare:
 *    - `node.source` appartiene all'IMPORT, i campi sopra e le note appartengono a
 *      TE. Travasare il tenant nelle note lo farebbe passare per prosa tua, da
 *      rileggere con una regex al giro dopo — e riscrivendo verso NetBox se lo
 *      ritroverebbe nella `description`.
 *    - Non serviva un campo nuovo: il dato c'era già, strutturato. Mancava solo
 *      qualcuno che lo disegnasse (audit 2026-08-12: 13 nodi su 14 con un tenant
 *      che nessuna schermata mostrava).
 *  Niente riga per i campi che il DCIM non dichiara: un vuoto stampato si legge
 *  come un dato. Se il blocco non ha righe, non esiste. */
export function _buildDcimSourceHtml(n){
    const rows = (typeof sourceRows === 'function') ? sourceRows(n) : [];
    if(!rows.length) return '';
    const items = rows.map(r =>
        `<div class="dcim-src-row"><span class="dcim-src-k">${escapeHTML(t(r.label))}</span><span class="dcim-src-v">${escapeHTML(r.value)}</span></div>`
    ).join('');
    return `
    <p class="prop-notes-header"><i class="fas fa-file-import"></i> ${t('src.header')}</p>
    <div class="dcim-src" data-tip="${t('src.tip')}">${items}</div>`;
}

/** Genera lo `<span class="props-collapsible-preview">` con Marca + Modello
 *  da inserire nell'header delle fisarmoniche device-specifiche, cosi' a
 *  fisarmonica chiusa l'utente vede subito "Cisco · Catalyst 2960" senza
 *  doverla espandere. Ritorna '' quando ne' brand ne' model sono impostati,
 *  cosi' i device passivi/senza inventario (wallport, panelboard...) non
 *  mostrano rumore visivo. */
export function _buildDeviceBrandModelPreview(n){
    const brand = String((n && n.brand) || '').trim();
    const model = String((n && n.model) || '').trim();
    const parts = [brand, model].filter(Boolean);
    if(!parts.length) return '';
    return `<span class="props-collapsible-preview">${escapeHTML(parts.join(' · '))}</span>`;
}

// Mapping dei valori interni del patchpanel → etichette stampabili con
// abbreviazioni ISO/IEC 11801 (rame: U/UTP/F/UTP/S/FTP) e IEC 61754 (connettori).
const _PP_COPPER_CAT_LABEL = {
    'cat5e':'Cat 5e','cat6':'Cat 6','cat6a':'Cat 6A','cat7':'Cat 7','cat8':'Cat 8',
};
const _PP_COPPER_SHIELD_ISO = {
    'utp':'U/UTP','ftp':'F/UTP','stp':'S/FTP',
};
const _PP_FIBER_MODE_LABEL = {
    'sm-os1':'OS1','sm-os2':'OS2',
    'mm-om1':'OM1','mm-om2':'OM2','mm-om3':'OM3','mm-om4':'OM4','mm-om5':'OM5',
};
const _PP_FIBER_CONN_LABEL = {
    'lc-simplex':'LC simplex','lc-duplex':'LC duplex','lc-quad':'LC quad','sc-duplex':'SC duplex',
    'sc':'SC','st':'ST','fc':'FC',
    'mpo-12':'MTP-12','mpo-24':'MTP-24',
};

/** Genera la preview per la fisarmonica device-patchpanel: tipologia fisica
 *  + numero porte. La tipologia usa le sigle ISO/IEC standard (Cat 6A,
 *  U/UTP, OS2, OM4, MTP-12, ecc.) cosi' chi cabla riconosce il prodotto
 *  reale. Es: "Cat 6A · F/UTP · 24p", "OM4 LC duplex · 12p".
 *  SOLO IL DICHIARATO: nessun `|| 'cat6'`. Un pannello mai compilato non ha
 *  preview (come il gemello brand/modello sopra) invece di annunciare
 *  "Cat 6 · U/UTP · 24p" — indistinguibile, per chi legge, da una tipologia
 *  scelta davvero. Stessa correzione gia' fatta sui 42U dei rack. */
export function _buildPatchPanelPreview(n){
    if(!n) return '';
    const media = n.ppMedia || '';
    const parts = [];
    if(media === 'copper'){
        const cat = _PP_COPPER_CAT_LABEL[n.ppCopperCat];
        const shield = _PP_COPPER_SHIELD_ISO[n.ppCopperShield];
        if(cat) parts.push(cat);
        if(shield) parts.push(shield);
    } else if(media === 'fiber'){
        const mode = _PP_FIBER_MODE_LABEL[n.ppFiberMode];
        const conn = _PP_FIBER_CONN_LABEL[n.ppFiberConnector];
        const fiber = [mode, conn].filter(Boolean).join(' ');
        if(fiber) parts.push(fiber);
    } else if(media === 'mixed'){
        parts.push(t('pnl.gen.copperFiber'));
    }
    if(n.ports) parts.push(`${n.ports}p`);
    if(!parts.length) return '';
    return `<span class="props-collapsible-preview">${escapeHTML(parts.join(' · '))}</span>`;
}

export function _buildNetAccessHtml(n, d, opts){
    opts = opts || {};
    const ipPlaceholder    = opts.ipPlaceholder || '192.168...';
    const showMac          = opts.showMac !== false && (d.isActive || d.hasIP);
    const macLabel         = opts.macLabel || 'MAC address';
    const macPlaceholder   = opts.macPlaceholder || '00:11:22:33:44:55';
    // MAC mostrato: device se c'e', altrimenti fallback alla porta base (infra SNMP).
    const macVal           = showMac ? _deviceMacOrPort(n) : (n.mac || '');
    const macDerived       = showMac && !n.mac && !!macVal;   // valore da porta, non da node.mac
    // Preview inline su summary chiuso: IP · MAC (o hostname se mancano)
    const _previewBits = [];
    if(n.ip)  _previewBits.push(escapeHTML(n.ip));
    if(n.mac) _previewBits.push(escapeHTML(String(n.mac).toLowerCase()));
    if(!n.ip && !n.mac && n.hostname) _previewBits.push(escapeHTML(n.hostname));
    const _previewHtml = _previewBits.length
        ? `<span class="props-collapsible-preview">${_previewBits.join(' · ')}</span>`
        : '';
    // Stacking (P7.2): se il nodo e' un MEMBRO di uno stack (non master),
    // i campi hostname/ip/mac sono read-only — vengono ereditati dal master
    // (UN solo identita logica di management per stack). Mostriamo un hint.
    const _isStackMember = typeof win.isInStack === 'function' && win.isInStack(n)
        && typeof win.getEffectiveRole === 'function'
        && win.getEffectiveRole(store.state.nodes, n) === 'member';
    const _stackMaster = _isStackMember && typeof win.getStackMaster === 'function'
        ? win.getStackMaster(store.state.nodes, n.spec?.stackId || n.stackId)
        : null;
    const _stackHint = _isStackMember && _stackMaster
        ? `<div style="margin:4px 0 6px;padding:6px 8px;border-radius:3px;background:rgba(0,212,255,0.08);border:1px solid rgba(0,212,255,0.4);font-size:var(--fs-xs);color:var(--text-main);line-height:1.3"><i class="fas fa-info-circle" style="color:var(--accent);margin-right:4px"></i>${t('pnl.gen.stackInheritHint',{master:`<strong>${escapeHTML(_stackMaster.name || _stackMaster.hostname || _stackMaster.id)}</strong>`})}</div>`
        : '';
    const _ro = _isStackMember ? 'readonly disabled' : '';
    // Endpoint foglia: il bottone "Tenta collegamento automatico" sta DENTRO
    // l'accordion perche' dipende direttamente dal MAC (co-locality).
    // Nascosto per stack member (campi readonly: il link e' gestito dal master).
    const _showAutoLink = showMac
        && !_isStackMember
        && typeof _isLeafEndpoint === 'function'
        && _isLeafEndpoint(n.type, n);
    const _autoLinkBtn = _showAutoLink
        ? `<div class="prop-group" style="margin-top:8px"><button class="toolbar-btn row-btn" data-act="autolink-endpoint" data-tip="${t('autolink.tip')}"><i class="fas fa-wand-magic-sparkles"></i> ${t('autolink.btn')}</button></div>`
        : '';
    // Wi-Fi: sui device capaci (AP/router/firewall) la spunta + la config Wi-Fi
    // vivono QUI, in fondo a "Rete & Accesso" (un solo punto per tutti i tipi:
    // il Wi-Fi è accesso di rete). Nessuna fisarmonica separata.
    // In Rete & Accesso resta SOLO il toggle "Dotato di connessione wireless".
    // Le interfacce radio vivono nella fisarmonica dedicata WIRELESS (sotto),
    // visibile solo quando il toggle è attivo.
    const _wifiCapable = (typeof _isWifiCapable === 'function' && _isWifiCapable(n.type));
    // L'AP è wireless PER DEFINIZIONE: niente toggle (non è un'opzione attivabile),
    // la fisarmonica WIRELESS è sempre presente. Per gli altri capaci resta il toggle.
    const _wifiMandatory = (n.type === 'ap');
    const _wifiOn = _wifiCapable && (_wifiMandatory || (typeof _deviceHasWifi==='function' && _deviceHasWifi(n)));
    // Modalità AP (opt-in): un device wifi-capable NON nativamente AP (pc/server/…) che fa
    // da hotspot può trasmettere SSID senza cambiare tipo. Off di default; sblocca l'editor SSID.
    const _nativeServe = !!(TYPES[n.type] && TYPES[n.type].wifiServe);
    const _apModeToggle = (_wifiCapable && !_nativeServe && _wifiOn)
        ? `<label class="link-wireless-toggle" data-tip="${t('wifi.apMode')}"><input type="checkbox" ${n.apMode?'checked':''} data-change="device-ap-mode" data-nid="${n.id}"> <i class="fas fa-tower-broadcast"></i> <span class="lwt-txt">${t('wifi.apModeShort')}</span></label>`
        : '';
    const _wifiToggle = (_wifiCapable && !_wifiMandatory)
        ? `<div class="netaccess-wifi">
             <label class="link-wireless-toggle" data-tip="${t('wifi.capable')}"><input type="checkbox" ${_wifiOn?'checked':''} data-change="device-wifi" data-nid="${n.id}"> <i class="fas fa-wifi"></i> <span class="lwt-txt">${t('wifi.capableShort')}</span></label>${_apModeToggle}
           </div>`
        : '';
    // Fisarmonica WIRELESS separata (fuori da Rete & Accesso): sempre per l'AP,
    // altrimenti solo col toggle attivo.
    const _wirelessAccordion = _wifiOn
        ? `<details class="props-collapsible props-primary" ${_propsSectionIsOpen('wireless')?'open':''} data-toggle="props-section" data-section="wireless"><summary class="props-collapsible-head"><span><i class="fas fa-wifi"></i> ${t('sec.wireless')}</span><i class="fas fa-chevron-down props-collapsible-chevron"></i></summary><div class="props-collapsible-body">
             ${(typeof _radioIfacesHtml==='function') ? _radioIfacesHtml(n) : ''}
           </div></details>`
        : '';
    return `<details class="props-collapsible" ${_propsSectionIsOpen('network-access')?'open':''} data-toggle="props-section" data-section="network-access"><summary class="props-collapsible-head"><span><i class="fas fa-link"></i> ${t('sec.netAccess')}</span>${_previewHtml}<i class="fas fa-chevron-down props-collapsible-chevron"></i></summary><div class="props-collapsible-body">
        ${_stackHint}
        <div class="prop-group"><label>Hostname</label><div style="display:flex;gap:5px;align-items:center"><input style="flex:1" value="${escapeHTML(n.hostname||'')}" ${_ro} data-change="node-field-manual" data-field="hostname">${_ro?'':_lockBtn('hostname',!!n.hostnameManual)}${_ro?'':nettoolButtonHtml(n,'dns')}</div>${_ro?'':nettoolResultHtml(n,'dns')}</div>
        <div class="prop-group"><label>${t('net.ip')}</label><div style="display:flex;gap:5px;align-items:center"><input style="flex:1" value="${escapeHTML(n.ip||'')}" placeholder="${escapeHTML(ipPlaceholder)}" ${_ro} data-change="node-field-manual" data-field="ip">${_ro?'':_lockBtn('ip',!!n.ipManual)}${pingButtonHtml(n)}</div>${pingResultHtml(n)}</div>
        <div class="prop-group"><label>${t('net.ip6')}</label><div style="display:flex;gap:5px;align-items:center"><input style="flex:1" value="${escapeHTML(n.ip6||'')}" placeholder="2001:db8::1" ${_ro} data-change="node-ip6">${_ro?'':_lockBtn('ip6',!!n.ip6Manual)}</div>${n.ip6Real?`<div style="font-size:var(--fs-sm);color:#e3b341;margin-top:3px" data-tip="${escapeHTML(t('net.ip6.driftTip'))}"><i class="fas fa-triangle-exclamation"></i> ${escapeHTML(t('net.ip6.drift'))}: <span style="font-family:monospace">${escapeHTML(n.ip6Real)}</span></div>`:''}</div>
        ${_mgmtRow(n.mgmtUrl||'', n.ip||'', n.id)}
        ${showMac ? `<div class="prop-group"><label>${escapeHTML(macLabel)}${_ctyMark(n.mac||'', n.mac||'', fieldSource(n, 'mac') === 'measured')}</label><div style="display:flex;gap:5px;align-items:center"><input style="flex:1" value="${escapeHTML(macVal)}"${macDerived?` title="${escapeHTML(t('mac.fromPort'))}"`:''} placeholder="${escapeHTML(macPlaceholder)}" ${_ro} data-change="node-field" data-field="mac">${_ro?'':nettoolButtonHtml(n,'who')}</div>${_ro?'':nettoolResultHtml(n,'who')}</div>` : ''}
        ${_autoLinkBtn}
        ${_wifiToggle}
    </div></details>${_wirelessAccordion}`;
}

// Blocco read-only "Stato live (SNMP)" per UPS/ATS. Popolato da n.powerLive
// (dal poll /api/poll-power). Vuoto finché non c'è un poll: i campi di
// documentazione manuali restano indipendenti (manual-first).
export function _powerLiveHtml(n){
    // ATS senza il profilo APC PowerNet, o UPS senza i valori della RFC 1628: la
    // lettura c'è stata, questi OID no. Lo si DICE, invece di lasciare la scheda vuota come se non avessi mai
    // interrogato — un silenzio non spiegato somiglia a un guasto.
    if(n && n.powerUnreadable && !(n.powerLive))
        return `<div class="power-live"><div class="power-live-head" style="color:#e3b341"><i class="fas fa-circle-info"></i> ${escapeHTML(t('pwr.unreadable'))}</div>`
            + `<div class="power-live-row vm-snmp-descr"><span>${escapeHTML(t(n.type === 'ats' ? 'pwr.unreadableWhy' : 'pwr.unreadableWhyUps'))}</span></div></div>`;
    const live = n && n.powerLive;
    if(!live) return '';
    const esc = s => escapeHTML(String(s == null ? '' : s));
    const when = n.powerLiveAt ? new Date(n.powerLiveAt).toLocaleString() : '';
    const rows = [];
    if(n.type === 'ats'){
        if(live.selectedSource != null) rows.push([t('pwr.activeSource'), `<b>${t('pwr.sourceX',{x:esc(live.selectedSource)})}</b>`]);
        if(live.redundant != null) rows.push([t('pwr.redundancy'), live.redundant
            ? `<span style="color:var(--active-color)">${t('pwr.redundant')}</span>`
            : `<span style="color:#e3b341">${t('pwr.lost')}</span>`]);
        if(live.overCurrent) rows.push([t('pwr.overCurrent'), `<span style="color:#f85149">${t('pwr.yes')}</span>`]);
    } else {
        if(live.outputSource != null) rows.push([t('field.power'), live.onBattery
            ? `<span style="color:#e3b341;font-weight:700">${t('pwr.onBattery')} ⚠</span>`
            : (live.outputSource === 'bypass' ? 'bypass' : `<span style="color:var(--active-color)">${t('pwr.mains')}</span>`)]);
        if(live.batteryPct != null) rows.push([t('pwr.battery'), `${esc(live.batteryPct)} %`]);
        if(live.runtimeMin != null){
            const crit = (typeof win.upsRuntimeCritical === 'function') && win.upsRuntimeCritical(live);
            rows.push([t('pwr.runtime'), `<span style="${crit?'color:#f85149;font-weight:700':''}">${esc(live.runtimeMin)} min${crit?' ⚠':''}</span>`]);
        }
        if(live.batteryStatus && live.batteryStatus !== 'normal') rows.push([t('pwr.batteryStatus'), `<span style="color:#e3b341">${esc(live.batteryStatus)}</span>`]);
        if(live.loadPct != null) rows.push([t('pwr.outputLoad'), `${esc(live.loadPct)} %`]);
        if(live.inputV) rows.push([t('pwr.inputV'), `${esc(live.inputV)} V`]);
        if(live.outputV) rows.push([t('pwr.outputV'), `${esc(live.outputV)} V`]);
        if(live.batteryTempC != null) rows.push([t('pwr.batteryTemp'), `${esc(live.batteryTempC)} °C`]);
    }
    if(!rows.length) return '';
    const body = rows.map(([k, v]) => `<div class="power-live-row"><span>${esc(k)}</span><span>${v}</span></div>`).join('');
    return `<div class="power-live"><div class="power-live-head"><i class="fas fa-bolt"></i> ${t('pwr.liveStatus')}${when ? `<span class="power-live-ts">${esc(when)}</span>` : ''}</div>${body}</div>`;
}

export function _propsIconForType(type){
    // Fonte UNICA del glifo per-tipo: TYPES[type].icon (in app-types.js).
    // La vecchia mappa locale è stata rimossa per evitare divergenze (es. il
    // passacavo che mostrava grip-lines nell'export e ellipsis-h nel pannello).
    return TYPES[type]?.icon || 'fa-cube';
}

// I bottoni «espandi tutto / comprimi tutto» (e, con reset, «ripristina apertura predefinita») dell'intestazione di un
// pannello: le azioni sono quelle delegate piu' sopra (props-expand-all/-collapse-all/-reset-sections). Erano QUATTRO copie
// della stessa stringa — pannello progetto, cavo, apparato, scheda VM — e solo l'ultima aveva type="button" e aria-label.
// I suggerimenti si possono passare (il pannello dell'apparato usa le sue chiavi pnl.node.*, con la stessa lingua).
export function _propsToggleButtonsHtml(opts){
    const o = opts || {};
    const ex = o.expandTip || t('props.expandAll'), co = o.collapseTip || t('props.collapseAll'), re = o.resetTip || t('props.resetSections');
    // Tre bottoni scritti per esteso, non una freccia che li compone: cosi' ogni suggerimento passa da escapeHTML dove
    // viene stampato e il cricchetto dell'escaping (test/html-escaping.test.js) riconosce questa funzione come builder.
    return `<button type="button" class="props-toggle-btn" data-act="props-expand-all" data-tip="${escapeHTML(ex)}" aria-label="${escapeHTML(ex)}"><i class="fas fa-angles-down"></i></button>`
        + `<button type="button" class="props-toggle-btn" data-act="props-collapse-all" data-tip="${escapeHTML(co)}" aria-label="${escapeHTML(co)}"><i class="fas fa-angles-up"></i></button>`
        + (o.reset ? `<button type="button" class="props-toggle-btn" data-act="props-reset-sections" data-tip="${escapeHTML(re)}" aria-label="${escapeHTML(re)}"><i class="fas fa-rotate"></i></button>` : '');
}

export function _buildPropsHeader(title, subtitle, iconClass, actionsHtml='', titleClass='', osIconHtml=''){
    // titleClass (opzionale) = modificatore sul titolo. Applicato SOLO se passato, cosi'
    // gli altri pannelli (nome device, porta, cavo) restano byte-identici. Il Contesto
    // progetto passa 'props-title-upper' per il maiuscolo via CSS (il testo nel DOM resta
    // in caso normale: a11y + i test che cercano la stringa esatta restano verdi).
    // osIconHtml (opzionale) = markup <svg><use> dell'icona OS (già HTML-safe, da
    // lib/os-icon.js), accanto all'icona-tipo come accento colorato. '' = nessuna.
    const _tc = titleClass ? ' '+escapeHTML(titleClass) : '';
    return `<div class="props-selected-title"><span class="props-selected-main"><i class="fas ${escapeHTML(iconClass||'fa-cube')} props-selected-icon"></i>${osIconHtml||''}<span class="props-selected-text${_tc}">${escapeHTML(title||t('pnl.gen.element'))}<small class="props-selected-subtitle">${escapeHTML(subtitle||'')}</small></span></span>${actionsHtml}</div>`;
}

export function renderProps(){
    _updateFloorToolbarVisibility();
    const panel=document.getElementById('props-panel');
    // R10: dispatcher. Ogni ramo (scope di selezione) e\u0027 un renderer dedicato,
    // move VERBATIM qui sotto; usano solo panel + globali (selId/selType/state/TYPES).
    if(selType==='node'&&selId){ _renderNodeProps(panel); }
    else if(selType==='port'&&selId){ _renderPortProps(panel); }
    else if(selType==='pdu-outlet'&&selId){ _renderPduOutletProps(panel); }
    else if(selType==='power-cable'&&selId){ _renderPowerCableProps(panel); }
    else if(selType==='link'&&selId){ _renderLinkProps(panel); }
    // 5o scope: la scheda di una VM (host in selId, VM in selVmId). Il renderer
    // ripiega da solo se la selezione e' stantia (host o VM cancellati).
    else if(selType==='vm'&&selId){ _renderVmProps(panel); }
    else { _renderFloorProps(panel); }
    // Campi mascherati del pannello (es. credenziali SNMPv3): occhio "mostra password".
    if(typeof enhancePwFields === 'function') enhancePwFields(panel);
    // Gli altri pannelli (cavo, porta, VM, presa PDU, stanza e piano) a schede come apparati e progetto (src/app-props-tiles.js).
    const _scope = store.selType;
    if(_scope==='port' || _scope==='link' || _scope==='pdu-outlet' || _scope==='vm' || (_scope==='node' && TYPES[(store.state.nodes || []).find((n) => n.id === store.selId)?.type]?.isStructural)){
        applyPanelTiles(panel, _scope, _scope==='vm' ? store.selId+':'+store.selVmId : String(store.selId));
    }
    // Guardando il PASSATO (Time Machine) il pannello mostra anche cosa e' cambiato dell'elemento scelto: src/app-time-changes.js ascolta.
    if(store._timeTravel) document.dispatchEvent(new CustomEvent('inp:props-rendered'));
}

// ─────────────────────────────────────────────────────────────
// I 4 renderer di dettaglio sono in file dedicati (stesso scope globale),
// caricati subito dopo questo in netmapper.html:
//   app-properties-node.js   → _renderNodeProps   (dispositivo/struttura)
//   app-properties-port.js   → _renderPortProps   (porta / radio)
//   app-properties-link.js   → _renderLinkProps   (cavo / associazione)
//   app-properties-floor.js  → _renderFloorProps  (contesto progetto)
// I builder condivisi (_buildNetAccessHtml, _buildInventoryFieldsHtml,
// _powerLiveHtml, _propsIconForType, _buildPropsHeader…) restano QUI.
// ─────────────────────────────────────────────────────────────

// ─────────────────────────────────────────────────────────────
// Pubblicazione sul ponte: dispatcher + tutti i builder condivisi + i comandi
// fisarmonica (chiamati da onclick/ontoggle inline, dai file node classic e dalle
// foglie già migrate via win.*).
// ─────────────────────────────────────────────────────────────
expose({
    renderProps, _propsSectionIsOpen, setPropsSectionState,
    _propsExpandAll, _propsCollapseAll, _propsResetSections,
    _buildInventoryFieldsHtml, _buildDeviceBrandModelPreview, _buildPatchPanelPreview,
    _buildNetAccessHtml, _powerLiveHtml, _propsIconForType, _buildPropsHeader,
});

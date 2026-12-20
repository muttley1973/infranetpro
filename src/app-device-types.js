// ============================================================
// DEVICE-TYPE CATALOG — "Applica modello" (look ESATTO via renderer di default)
// ============================================================
// Catalogo di template NATIVI (ports + frontPanel) generati da dati device-type
// pubblici (CC0) e serviti da GET /api/device-types. Applicare un
// modello setta i campi nativi del nodo -> il renderer di default disegna
// porte/SFP/MGMT ESATTE (numeri + gabbie), niente skin/approssimazioni.
// NB ratchet ponte: niente win.* (fetch diretto sul route pubblico) e niente
// on*= inline (event delegation via data-change) -> non fa crescere l'ASSE B.
import { t } from './_bridge.js';
import { store } from './store.js';
import { escapeHTML } from './app-util.js';
import { nodeById, markDirty, pushHistory, getNodeRackSize, tettoPorteNumeriche, messaggioCaviOrfani } from './app.js';
import { showAlert, showOutcome } from './app-core.js';
import { renderAll } from './app-render-core.js';
import { renderProps } from './app-properties.js';
import { registerClickActions, registerChangeActions } from './app-delegation.js';
import { hasPowerOutlets } from '../lib/pdu-layout.js';   // «ha prese», non «è un PDU»: unica definizione
import { powerGroups } from '../lib/power-groups.js';     // i gruppi dichiarati dall'utente non si toccano
import { _ensureNodeSpec, typeName, _frontPanelState } from './app-types.js';   // i campi `spec` si scrivono in `spec`, come fa il pannello
import { buildIndexes, resolveCatalogEntry, appliedRecord, changedSinceApplied, detachApplied } from '../lib/device-catalog.js';
import { normalizeChassis } from '../lib/chassis.js';   // un telaio dichiarato tiene le sue porte quando si applica un modello
import { modelListFor, modelInList } from '../lib/device-model-kind.js';   // quali modelli propone «Applica modello» per un tipo

let _catalog = [];
let _byKey = {};   // "brand model" (lower) -> template
let _bySourceSlug = {};
let _catalogVersion = '';
let _catalogDate = '';   // la data (aaaa-mm-gg) dell'ultimo aggiornamento del catalogo, per la riga sotto «Mostra tutti»
let _catIndexes = null;   // indici model-core + partNumber, costruiti una volta dal catalogo
let _listCount = {};      // quanti modelli ha ogni elenco per tipo (switch, firewall…), costruito alla prima richiesta
let _showAllModels = false;   // «Mostra tutti i modelli»: solo della sessione, non si salva

/** Carica il catalogo device-type dal server nella cache (chiamata al boot). */
export async function loadDeviceTypes() {
    try {
        const r = await fetch('/api/device-types');   // route pubblica, sola lettura
        const list = r.ok ? await r.json() : [];
        _catalog = Array.isArray(list) ? list : [];
    } catch (_) {
        _catalog = [];   // catalogo assente -> il control non compare
    }
    try {
        const r = await fetch('/api/integrations/dcim/catalog', { headers: { Accept: 'application/json' } });
        const status = r.ok ? await r.json() : {};
        _catalogVersion = String(status.sourceRef || status.generatedAt || '');
        _catalogDate = (String(status.generatedAt || '').match(/^\d{4}-\d{2}-\d{2}/) || [''])[0];
    } catch (_) { _catalogVersion = ''; _catalogDate = ''; }
    _byKey = {};
    _bySourceSlug = {};
    _catalog.forEach(function (c) {
        _byKey[(c.brand + ' ' + c.model).toLowerCase()] = c;
        if (c.sourceSlug || c.slug) _bySourceSlug[String(c.sourceSlug || c.slug).toLowerCase()] = c;
    });
    // Indici per il RICONOSCIMENTO a scansione (partNumber + model-core, fuzzy
    // opt-in). Costruiti una volta: stesso resolver dell'import DCIM
    // (lib/device-catalog.js), nessun drift.
    _catIndexes = buildIndexes(_catalog);
    // Gli elenchi per tipo si costruiscono alla prima richiesta: un catalogo nuovo li invalida tutti.
    if (typeof document !== 'undefined') document.querySelectorAll('datalist[id^="devtype-options-"]').forEach(function (dl) { dl.remove(); });
    _listCount = {};
    _ensureDeviceTypeDatalist();
}

/** Costruisce UNA SOLA VOLTA (al boot) il <datalist> con le ~4000 opzioni del
 *  catalogo, come elemento condiviso in document.body. Prima veniva rigenerato
 *  (map di 4071 <option> + escapeHTML, ~200 KB di HTML) a OGNI renderProps del
 *  device selezionato — latenza a ogni tasto nel pannello Proprietà. Ora l'input
 *  "Applica modello" punta a questo datalist statico via `list=`. */
function _ensureDeviceTypeDatalist() {
    if (typeof document === 'undefined' || !document.body) return;
    let dl = document.getElementById('devtype-options');
    if (!dl) {
        dl = document.createElement('datalist');
        dl.id = 'devtype-options';
        document.body.appendChild(dl);
    }
    dl.innerHTML = _catalog.map(function (c) {
        return `<option value="${escapeHTML(c.brand + ' ' + c.model)}"></option>`;
    }).join('');
}

/** L'elenco dei modelli di UN tipo (switch, router, firewall, alimentazione…): un <datalist> a parte, costruito alla
 *  prima richiesta e tenuto in document.body come quello completo. Ci sono i modelli di quel tipo e quelli che il
 *  catalogo non sa classificare (non si nasconde ciò che non si sa). Ritorna quanti sono. */
function _ensureModelList(list) {
    if (typeof document === 'undefined' || !document.body) return 0;
    const id = 'devtype-options-' + list;
    let dl = document.getElementById(id);
    if (!dl) {
        dl = document.createElement('datalist');
        dl.id = id;
        document.body.appendChild(dl);
        const items = _catalog.filter(function (c) { return modelInList(c, list); });
        dl.innerHTML = items.map(function (c) {
            return `<option value="${escapeHTML(c.brand + ' ' + c.model)}"></option>`;
        }).join('');
        _listCount[list] = items.length;
    }
    return _listCount[list] || 0;
}

/** PURA: applica un template ai campi NATIVI del nodo. Ritorna true se applicato.
 *  Sostituisce ports + frontPanel (reset al layout del modello) e aggiorna
 *  brand/model/altezza-U. Non tocca porte/VLAN gia' configurate a valle. */
// Le PRESE del modello, sul nodo. Manual-first su due livelli:
//  · quello che hai scritto SULLA PRESA — a chi è collegata, lo stato dichiarato,
//    il gruppo che le hai dato — sopravvive: il modello porta l'HARDWARE (quante
//    sono, come si chiamano, che spina hanno), non il lavoro che ci hai fatto sopra;
//  · i GRUPPI dichiarati da te restano intatti. Quelli letti dal catalogo entrano
//    solo se non ne hai ancora nessuno — applicare un modello non è il momento
//    per ribattezzarti i gruppi.
// Le prese in più già documentate NON si cancellano: un modello che ne dichiara
// meno di quante ne hai scritte non è una prova che le tue non esistano.
const _OUTLET_KEEP = ['id', 'groupOvr', 'statusOvr', 'connectionOvr', 'connectedTo',
    'connectedDeviceId', 'connectedDeviceName', 'connectedPortName', 'connected', 'rawStatus', 'status'];

function _applyTemplateOutlets(node, tmpl) {
    if (!hasPowerOutlets(node.type)) return;
    const from = Array.isArray(tmpl.powerOutlets) ? tmpl.powerOutlets : [];
    if (!from.length) return;
    const existing = Array.isArray(node.powerOutlets) ? node.powerOutlets : [];
    const merged = from.map((tpl, i) => {
        const prev = existing[i] && typeof existing[i] === 'object' ? existing[i] : null;
        const next = { name: String((tpl && tpl.name) || `P${i + 1}`) };
        if (tpl && tpl.type) next.type = tpl.type;
        if (tpl && tpl.group) next.group = tpl.group;
        if (prev) for (const key of _OUTLET_KEEP) if (prev[key] !== undefined) next[key] = prev[key];
        return next;
    });
    for (let i = from.length; i < existing.length; i++) merged.push(existing[i]);
    node.powerOutlets = merged;
    // Il conteggio prese è un campo `spec` (NODE_SPEC_FIELDS): si scrive dove lo
    // scrive il pannello — dentro `spec`, cancellando la copia sul nodo — perché
    // due copie divergenti nello stesso documento significano due numeri diversi
    // a schermo, e un terzo dopo il ricaricamento (audit 2026-08-20, C2).
    _ensureNodeSpec(node).pduOutletCount = merged.length;
    delete node.pduOutletCount;
    const groups = Array.isArray(tmpl.powerGroups) ? tmpl.powerGroups : [];
    if (groups.length && !powerGroups(node).length) node.powerGroups = groups.map(g => Object.assign({}, g));
}

export function applyTemplateToNode(node, tmpl, rackTotalU) {
    if (!node || !tmpl || !templateFits(node, tmpl)) return false;
    // Un apparato con un TELAIO dichiarato (lib/chassis.js) tiene le porte dei suoi slot: un modello ne cambia marca, modello e altezza, non le porte.
    if (!normalizeChassis(node)) {
      node.ports = tmpl.ports;
      node.frontPanel = Object.assign({}, tmpl.frontPanel || {});
    }
    if (tmpl.brand) node.brand = tmpl.brand;
    if (tmpl.model) node.model = tmpl.model;
    // ALTEZZA del device = node.sizeU. NON node.rackU (che e' la POSIZIONE nel rack:
    // sovrascriverla lo faceva sparire). Dopo un cambio altezza ri-clampo la posizione
    // perche' il device resti dentro il rack (mirror di updateN('sizeU') in app.js).
    if (tmpl.rackU) {
        // Clampa l'ALTEZZA al rack, come il percorso canonico updateN('sizeU'): un
        // modello 50U applicato a un rack 42U non deve traboccare (senza clamp la
        // posizione rackU crollava a 1 e il device usciva dal telaio).
        node.sizeU = rackTotalU ? Math.max(1, Math.min(tmpl.rackU, rackTotalU)) : Math.max(1, tmpl.rackU);
        if (rackTotalU) node.rackU = Math.max(1, Math.min(node.rackU || 1, rackTotalU - node.sizeU + 1));
    }
    _applyTemplateOutlets(node, tmpl);
    return true;
}

/** HTML del control "Applica modello" per la sezione Layout porte. Vuoto se il
 *  catalogo non e' caricato (es. ambiente test/golden senza fetch). */
/** Banner «modello rilevato allo scan» nel pannello Proprieta'. PROPOSTA misurata
 *  (node.modelMatch, come osTypeMeasured): il campo `model` resta una dichiarazione
 *  finche' l'utente non clicca «Adotta». Sparisce se un modello e' gia' stato
 *  applicato a mano. */
function _recognizedModelBanner(node){
    const rec = node && node.modelMatch;
    if(!rec || !rec.model) return '';
    if(node.catalogMatch && node.catalogMatch.manual) return '';
    const label = (rec.brand ? rec.brand + ' ' : '') + rec.model;
    return `<div style="display:flex;align-items:center;gap:7px;margin-top:6px;padding:6px 8px;border:0.5px solid var(--accent,#58a6ff);border-radius:var(--radius);color:var(--accent,#58a6ff);font-size:var(--fs-2xs)">
        <i class="fas fa-microchip"></i><span style="flex:1">${escapeHTML(t('devtype.detected'))}: ${escapeHTML(label)}</span>
        <button type="button" class="um-btn" data-act="adopt-recognized-model" style="padding:2px 7px;font-size:var(--fs-2xs)">${escapeHTML(t('devtype.adopt'))}</button>
      </div>`;
}

/** La riga «Dal catalogo: …» sotto «Applica modello»: quale modello hai applicato TU, e se dopo hai cambiato porte o
 *  frontale. Solo per un modello applicato a mano (l'import DCIM ha il suo blocco di provenienza). Un nodo applicato
 *  prima che la traccia si salvasse si confronta con la scheda di oggi, e solo se il catalogo e' ancora quello: se e'
 *  cambiato non si sa chi ha cambiato cosa, quindi si dice il modello e basta. */
function _appliedTraceHtml(node, currentTemplate, stale) {
    const match = node && node.catalogMatch;
    if (!match || !match.manual) return '';
    let record = match.applied || null;
    if (!record && currentTemplate) {
        record = appliedRecord(currentTemplate, currentTemplate.brand + ' ' + currentTemplate.model);
        if (stale) record.ports = undefined;   // solo il nome
    }
    if (!record || !record.name) return '';
    const drawn = (frontPanel, ports) => _frontPanelState({ type: node.type, frontPanel }, ports);
    const changed = record.ports !== undefined && changedSinceApplied(node, record, drawn);
    return `<div class="devtype-trace"><i class="fas fa-book"></i><span>${escapeHTML(t('devtype.fromCatalog', { model: record.name }))}${changed
        ? ` · <span class="devtype-trace-changed" data-tip="${escapeHTML(t('devtype.changedSinceTip'))}">${escapeHTML(t('devtype.changedSince'))}</span>` : ''}</span><button type="button" class="devtype-detach" data-act="detach-device-type" data-name="${escapeHTML(record.name)}" title="${escapeHTML(t('devtype.detach'))}" aria-label="${escapeHTML(t('devtype.detach'))}"><i class="fas fa-trash-alt"></i></button></div>`;
}

export function _deviceTypeApplyHtml(node) {
    if (!_catalog.length) return '';
    // Il <datalist id="devtype-options"> e' costruito UNA volta al boot in
    // document.body (vedi _ensureDeviceTypeDatalist): qui solo l'input che lo
    // referenzia via `list=`, cosi' il pannello non ri-emette 4071 <option> a
    // ogni render.
    const sourceSlug = node && node.catalogMatch && node.catalogMatch.sourceSlug;
    const currentTemplate = sourceSlug && _bySourceSlug[String(sourceSlug).toLowerCase()];
    const stale = !!(node && node.catalogMatch && node.catalogMatch.catalogVersion && _catalogVersion
        && node.catalogMatch.catalogVersion !== _catalogVersion);
    const update = stale && currentTemplate ? `<div style="display:flex;align-items:center;gap:7px;margin-top:6px;padding:6px 8px;border:0.5px solid var(--warning-color,#e3b341);border-radius:var(--radius);color:var(--warning-color,#e3b341);font-size:var(--fs-2xs)">
        <i class="fas fa-arrows-rotate"></i><span style="flex:1">${escapeHTML(t('devtype.updated'))}</span>
        <button type="button" class="um-btn" data-act="apply-current-device-type" style="padding:2px 7px;font-size:var(--fs-2xs)">${escapeHTML(t('devtype.applyCurrent'))}</button>
      </div>` : '';
    // L'elenco segue il TIPO del dispositivo: a uno switch si propongono gli switch, a un firewall i firewall, a un UPS
    // gli UPS. Un tipo per cui il catalogo non ha una classe (un server, un hypervisor…) vede tutti i modelli; e per gli
    // altri «Mostra tutti i modelli» li ridà tutti — il catalogo non sa classificare ogni modello, e quello giusto non
    // deve mai essere irraggiungibile (si può anche scrivere «Marca Modello» a mano: l'elenco è un suggerimento).
    const list = modelListFor(node && node.type);
    let listId = 'devtype-options';
    let scope = '';
    if (list) {
        if (!_showAllModels) {
            const shown = _ensureModelList(list);
            listId = 'devtype-options-' + list;
            scope = `<div class="devtype-scope" style="font-size:var(--fs-sm);color:var(--text-muted);margin-top:4px">${escapeHTML(t('devtype.listOf', { kind: typeName(node.type), n: Number(shown) }))}</div>`;
        }
        scope += `<label class="devtype-all" style="display:flex;align-items:center;gap:6px;font-size:var(--fs-sm);color:var(--text-muted);margin-top:4px"><input type="checkbox" data-change="devtype-show-all"${_showAllModels ? ' checked' : ''}> ${escapeHTML(t('devtype.showAll', { n: Number(_catalog.length) }))}</label>`;
    }
    // Da dove viene l'elenco, e dove si aggiorna: il catalogo si gestisce nelle Impostazioni (solo l'amministratore); gli altri ne vedono la data.
    if (_catalogDate) {
        const admin = !!(store._currentUser && store._currentUser.role === 'admin');
        scope += `<div class="devtype-cat" style="display:flex;align-items:center;gap:6px;font-size:var(--fs-sm);color:var(--text-muted);margin-top:4px"><i class="fas fa-database" aria-hidden="true"></i><span>${escapeHTML(t('devtype.catalogLine', { date: _catalogDate }))}</span>${admin ? `<button type="button" class="um-btn ghost" data-act="catalog-manage" style="padding:1px 7px;font-size:var(--fs-2xs)">${escapeHTML(t('devtype.catalogManage'))}</button>` : `<span>· ${escapeHTML(t('devtype.catalogAdmin'))}</span>`}</div>`;
    }
    return `${_recognizedModelBanner(node)}<div class="prop-group" style="margin-top:6px"><label>${t('devtype.apply')}</label>
      <input type="text" list="${escapeHTML(listId)}" placeholder="${escapeHTML(t('devtype.placeholder'))}" data-change="apply-device-type" data-tip="${escapeHTML(t('devtype.tip'))}">${_appliedTraceHtml(node, currentTemplate, stale)}${scope}
    </div>${update}`;
}

function _catalogTemplateForNode(node) {
    if (!node) return null;
    const sourceSlug = node.catalogMatch && node.catalogMatch.sourceSlug;
    return (sourceSlug && _bySourceSlug[String(sourceSlug).toLowerCase()])
        || _byKey[(String(node.brand || '') + ' ' + String(node.model || '')).trim().toLowerCase()]
        || null;
}

export function appliedModelName(node) {
    const match = node.catalogMatch;
    if (!match) return '';
    if (match.applied?.name) return match.applied.name;
    const entry = match.sourceSlug && _bySourceSlug[String(match.sourceSlug).toLowerCase()];
    if (entry) return [entry.brand, entry.model].filter(Boolean).join(' ');
    return match.sourceSlug || (node.model && [node.brand, node.model].filter(Boolean).join(' ')) || '';
}

function templateFits(node, tmpl) {
    const list = modelListFor(node.type);
    return !list || modelInList(tmpl, list);
}

function confirmCompatibleType(node, tmpl) {
    if (templateFits(node, tmpl)) return true;
    showAlert(t('devtype.incompatible', { model: tmpl.brand + ' ' + tmpl.model, kind: typeName(node.type) }));
    return false;
}

function _markCatalogApplied(node, tmpl, strategy) {
    if (!node || !tmpl) return;
    node.catalogMatch = {
        strategy: strategy || 'manual',
        sourceSlug: tmpl.sourceSlug || tmpl.slug || null,
        catalogVersion: _catalogVersion || null,
        manual: true,
        // Il nodo ha appena preso porte e frontale dalla scheda: si ricorda cosi' com'e' (v. _appliedTraceHtml).
        applied: appliedRecord(node, tmpl.brand + ' ' + tmpl.model),
    };
    if (node.source && typeof node.source === 'object') {
        node.source.catalogMatch = 'manual-override';
        if (_catalogVersion) node.source.catalogVersion = _catalogVersion;
    }
}

/** Risolve "Brand Model" -> template -> applica al device selezionato. */
function applyDeviceType(value) {
    const tmpl = _byKey[String(value || '').trim().toLowerCase()];
    const n = nodeById(store.selId);
    if (!tmpl && String(value || '').trim()) { showOutcome(t('devtype.unknown', { model: String(value).trim().slice(0, 80) }), 'warn'); renderProps(); return; }
    if (!tmpl || !n || !confirmCompatibleType(n, tmpl)) return;
    // ⚠️ Un modello del catalogo RISCRIVE il conteggio porte, e può abbassarlo: i
    // cavi sulle porte tolte restano nel documento senza che nessuno li disegni.
    // Stessa classe del campo «Numero porte» (regola cardine ③: il fix è della
    // classe, non del caso), e stessa risposta — si dice, non si pota.
    const _tetto = tettoPorteNumeriche(n);
    // Un modello riscrive porte, frontale, altezza e prese in un colpo: e' un'OPERAZIONE, non un campo, e si annulla.
    pushHistory();
    applyTemplateToNode(n, tmpl, getNodeRackSize(n));
    const _orfani = messaggioCaviOrfani(n, _tetto);
    _markCatalogApplied(n, tmpl, 'manual');
    renderAll(); markDirty(); renderProps();
    // Modelli DC ad altissima densità: le porte in fibra oltre il cap 48/blocco
    // vengono troncate dal generatore (counts.fiberDropped). Prima sparivano in
    // silenzio: ora l'utente sa che quelle porte non sono cablabili sul pannello.
    const dropped = (tmpl.counts && tmpl.counts.fiberDropped > 0) ? tmpl.counts.fiberDropped : 0;
    showOutcome(t('devtype.applied', { model: tmpl.brand + ' ' + tmpl.model })
        + (dropped ? ' ' + t('devtype.fiberDropped', { n: dropped }) : '')
        + (_orfani ? ' ' + _orfani : ''), 'ok');
}

function applyCurrentDeviceType() {
    const n = nodeById(store.selId);
    const tmpl = _catalogTemplateForNode(n);
    if (!tmpl || !n || !confirmCompatibleType(n, tmpl)) return;
    const _tetto = tettoPorteNumeriche(n);
    pushHistory();
    applyTemplateToNode(n, tmpl, getNodeRackSize(n));
    const _orfani = messaggioCaviOrfani(n, _tetto);
    _markCatalogApplied(n, tmpl, 'manual-update');
    renderAll(); markDirty(); renderProps();
    showOutcome(t('devtype.updatedApplied', { model: tmpl.brand + ' ' + tmpl.model })
        + (_orfani ? ' ' + _orfani : ''), 'ok');
}

/** Toglie il modello del catalogo (la × accanto a «Dal catalogo»): il disegno resta, e si annulla. */
function detachDeviceType(name) {
    const n = nodeById(store.selId);
    if (!n) return;
    pushHistory();
    detachApplied(n, name);
    renderAll(); markDirty(); renderProps();
}

/** RICONOSCIMENTO modello a scansione (manual-first: PROPONE, non scrive nulla).
 *  Fonte-modello in PRIORITA' misurata: entPhysicalModelName (ENTITY-MIB) ->
 *  sysDescr -> mDNS/UPnP. Il resolver auto-filtra i banner OS/versione a «non
 *  riconosciuto», quindi passare sysDescr e' sicuro (misurato sul campo). La
 *  `family` NON porta un modello (varianti con porte diverse) -> niente si
 *  applica in automatico. Ritorna null se il catalogo non e' caricato o se
 *  nulla aggancia. Vendor-neutral: nessuna regola per marca. */
export function recognizeModel(row){
    if(!row || !_catIndexes) return null;
    const virtual = !!(row.virtual || row.isVirtual || row.deviceClass === 'vm' || row.deviceClass === 'hypervisor-vm');
    const sources = [['entity', row.snmpModel], ['sysdescr', row.descr], ['mdns', row.mdns && row.mdns.model]];
    for(const pair of sources){
        const raw = String(pair[1] || '').trim();
        if(!raw) continue;
        const r = resolveCatalogEntry({ model: raw, virtual }, _catIndexes, null, { fuzzy: true });
        if(r.strategy === 'virtual') return null;   // verdetto del classificatore: una VM, si declina
        if(r.entry && r.confidence === 'exact'){
            return { confidence: 'exact', strategy: r.strategy, source: pair[0],
                sourceSlug: r.entry.sourceSlug || r.entry.slug || null,
                brand: r.entry.brand || '', model: r.entry.model || '', catalogVersion: _catalogVersion };
        }
        if(r.confidence === 'family'){
            return { confidence: 'family', strategy: r.strategy, source: pair[0], candidates: r.candidates || [] };
        }
    }
    return null;
}

/** «Adotta modello»: applica il modello RICONOSCIUTO allo scan come farebbe la
 *  scelta manuale (stesso applyTemplateToNode: brand/model/porte/frontPanel). E'
 *  un'azione ESPLICITA dell'utente -> qui applicare le porte e' voluto. Poi la
 *  proposta (node.modelMatch) ha esaurito il suo scopo e si toglie. */
function adoptRecognizedModel(){
    const n = nodeById(store.selId);
    const rec = n && n.modelMatch;
    if(!n || !rec) return;
    const tmpl = (rec.sourceSlug && _bySourceSlug[String(rec.sourceSlug).toLowerCase()])
        || _byKey[((rec.brand || '') + ' ' + (rec.model || '')).trim().toLowerCase()];
    if(!tmpl || !confirmCompatibleType(n, tmpl)) return;
    const _tetto = tettoPorteNumeriche(n);
    pushHistory();
    applyTemplateToNode(n, tmpl, getNodeRackSize(n));
    const _orfani = messaggioCaviOrfani(n, _tetto);
    _markCatalogApplied(n, tmpl, 'recognized-adopt');
    delete n.modelMatch;
    renderAll(); markDirty(); renderProps();
    showOutcome(t('devtype.applied', { model: tmpl.brand + ' ' + tmpl.model })
        + (_orfani ? ' ' + _orfani : ''), 'ok');
}

// Delega: il change sull'input "Applica modello" (data-change) chiama l'handler.
registerChangeActions({ 'apply-device-type': (el) => applyDeviceType(el.value) });
registerChangeActions({ 'devtype-show-all': (el) => { _showAllModels = !!el.checked; renderProps(); } });
registerClickActions({ 'apply-current-device-type': () => applyCurrentDeviceType() });
registerClickActions({ 'adopt-recognized-model': () => adoptRecognizedModel() });
registerClickActions({ 'detach-device-type': (el) => detachDeviceType(el.dataset.name) });

if (typeof window !== 'undefined' && window.addEventListener) {
    window.addEventListener('infranet:catalog-updated', () => {
        loadDeviceTypes().then(() => renderProps()).catch(() => {});
    });
}

// Panel-skin — GLUE (migrato a ESM, esbuild): libreria skin (skin store
// per-modello) + render sul rack.
//
// La skin e' un asset CONDIVISO per-modello, salvato nello skin store lato server
// (skins/<id>.svg + index.json) e referenziato dal nodo con `node.skinId`. La
// cache client _skinStore viene popolata all'avvio (loadPanelSkinStore) cosi' il
// render e' sincrono. Retro-compat: i nodi del prototipo con `node.panelSkin`
// inline continuano a funzionare (risolti come fallback).
//
// Al render del rack, _panelSkinRackHtml clona l'SVG e inietta `data-pid` +
// classe di stato sulle forme-porta: il motore di cablaggio esistente
// (`closest('[data-pid]')`) le tratta come i LED generati. Niente skin → fallback
// TOTALE al layout porte generato.
//
// Dipendenze: t dal ponte (i18n <script>); parsePanelSkin, skinPortPid
// (panel-skin.js <script>) via win.; globali legacy app.js via win. (apiFetch,
// nodeById, renderAll, markDirty, renderProps, showAlert, state, selId, selType,
// normalizePortStatus, portTip, escapeHTML, _propsSectionIsOpen, setPropsSectionState).
import { win, expose, t } from './_bridge.js';
import { store } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { escapeHTML, normalizePortStatus } from './app-util.js';
import { DOWN_STREAK_N, portShade, stpBlockedState } from '../lib/port-state.js';   // lib pura importata ESM
import { nodeById, markDirty } from './app.js';   // ritiro ponte: funzioni del nucleo (ex win.*)
import { showOutcome } from './app-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderProps, _propsSectionIsOpen } from './app-properties.js';   // ritiro ponte fase 2+: funzioni/builder (ex win.*)
import { renderAll } from './app-render-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { portTip } from './app-ports.js';   // ritiro ponte: funzioni foglia UI/vlan/popup (ex win.*)
import { registerClickActions, registerChangeActions } from './app-delegation.js';   // ASSE B (coda): sezione «Skin pannello» del pannello NODE (golden) via event delegation

// ---- Cache client dello skin store -----------------------------------------
let _skinStore = [];   // [{id,name,brand,model,face,viewBox,ports,svg}]
let _skinById  = {};

/** Carica la libreria skin dal server nella cache (chiamata all'avvio). */
async function loadPanelSkinStore(){
    try {
        const list = await win.apiFetch('/api/skins');
        _skinStore = Array.isArray(list) ? list : [];
        _skinById = {};
        _skinStore.forEach(function(s){ _skinById[s.id] = s; });
    } catch(_){
        _skinStore = []; _skinById = {};   // store assente → fallback al layout generato
    }
}

/** Risolve la skin di un nodo: store (skinId) → inline legacy (panelSkin) → null. */
export function _resolveNodeSkin(n){
    if(!n) return null;
    if(n.skinId && _skinById[n.skinId]) return _skinById[n.skinId];
    if(n.panelSkin && n.panelSkin.svg) return n.panelSkin;   // retro-compat prototipo
    return null;
}

// ---- Sanitizzazione DOM (barriera autorevole lato render) -------------------
// lib/panel-skin.js sanitizza su STRINGA (difesa in profondita', gira anche in
// Node). Qui, dove il DOM c'e', ripuliamo l'SVG parsandolo DAVVERO prima di
// inserirlo: via elementi eseguibili e attributi handler/ref esterni. Cosi'
// nessun on*/script sopravvive al render, a prescindere da quoting/formattazione
// o da una skin gia' salvata prima dell'hardening del sanitizzatore.
const _SVG_BANNED_EL = { script: 1, foreignobject: 1, iframe: 1 };

function _svgSanitizeInPlace(el){
    if(!el || el.nodeType !== 1) return;
    const attrs = el.attributes;
    if(attrs){
        for(let i = attrs.length - 1; i >= 0; i--){
            const name = (attrs[i].name || '').toLowerCase();
            const val  = attrs[i].value || '';
            if(name.indexOf('on') === 0){ el.removeAttribute(attrs[i].name); continue; }   // handler evento
            if(name === 'href' || name === 'src' || name === 'xlink:href' || /(^|:)href$/.test(name)){
                if(!/^\s*#/.test(val)){ el.removeAttribute(attrs[i].name); continue; }      // solo ref locali #…
            }
            if(/javascript:/i.test(val)) el.removeAttribute(attrs[i].name);
        }
    }
    Array.prototype.slice.call(el.childNodes || []).forEach(function(k){
        if(k.nodeType !== 1) return;
        if(_SVG_BANNED_EL[String(k.localName || k.nodeName || '').toLowerCase()]){
            if(k.parentNode) k.parentNode.removeChild(k);
            return;
        }
        _svgSanitizeInPlace(k);
    });
}

/** Ripulisce un SVG (stringa) via DOM → markup sicuro, o '' se non parsabile /
 *  DOM assente (il chiamante fa fallback). */
function _sanitizeSvgMarkup(svgText){
    if(typeof DOMParser === 'undefined') return '';
    try {
        const doc = new DOMParser().parseFromString(String(svgText || ''), 'image/svg+xml');
        if(doc.getElementsByTagName('parsererror').length) return '';
        const svg = doc.documentElement;
        if(!svg || String(svg.localName).toLowerCase() !== 'svg') return '';
        _svgSanitizeInPlace(svg);
        return new XMLSerializer().serializeToString(svg);
    } catch(_){ return ''; }
}

// ---- Sezione "Skin pannello" nel pannello Proprieta -------------------------
export function _panelSkinSectionHtml(n){
    const cur = _resolveNodeSkin(n);
    const curId = (n && n.skinId) || '';
    const brand = ((n && n.brand) || '').toString().toLowerCase();
    const model = ((n && n.model) || '').toString().toLowerCase();
    const isMatch = function(s){
        return (brand || model) && (s.brand||'').toLowerCase()===brand && (s.model||'').toLowerCase()===model;
    };
    const opts = [`<option value="">${t('skin.none')}</option>`]
        .concat(_skinStore.map(function(s){
            return `<option value="${escapeHTML(s.id)}" ${s.id===curId?'selected':''}>`
                 + `${escapeHTML(s.name||s.id)}${s.face==='rear'?t('skin.rear'):''}${isMatch(s)?' ✓':''}</option>`;
        }));
    // Anteprima: MAI l'svg grezzo in innerHTML. Passa dalla sanitizzazione DOM
    // (rimuove handler/script anche da skin salvate prima dell'hardening) → era
    // il sink della XSS stored (skin importata → pannello Proprieta di chiunque).
    const safePreview = (cur && cur.svg) ? _sanitizeSvgMarkup(cur.svg) : '';
    const preview = safePreview ? `<div class="panel-skin-preview">${safePreview}</div>` : '';
    const legacyNote = (cur && n && cur===n.panelSkin)
        ? `<p class="panel-skin-meta">${t('skin.legacyNote')}</p>` : '';
    const body = `${preview}${legacyNote}
        <div class="prop-group"><label>${t('skin.fromLib')}</label>
          <select data-change="skin-assign">${opts.join('')}</select>
        </div>
        <div class="prop-row2">
          <label class="panel-skin-btn primary row-btn" data-tip="${t('skin.uploadTip')}"><i class="fas fa-upload"></i> ${t('skin.uploadBtn')}<input type="file" accept=".svg,image/svg+xml" style="display:none" data-change="skin-upload"></label>
          ${curId?`<button type="button" class="panel-skin-btn row-btn" data-act="skin-detach" data-tip="${t('skin.detachTip')}"><i class="fas fa-link-slash"></i> ${t('skin.detachBtn')}</button>`:''}
        </div>
        ${curId?`<button type="button" class="panel-skin-btn danger row-btn" style="margin-top:6px" data-act="skin-delete" data-skin-id="${escapeHTML(curId)}" data-tip="${t('skin.deleteTip')}"><i class="fas fa-trash"></i> ${t('skin.deleteBtn')}</button>`:''}`;
    const prev = cur ? `<span class="props-collapsible-preview">${escapeHTML(cur.name||t('skin.active'))}</span>`
                     : `<span class="props-collapsible-preview muted">${t('skin.noSkin')}</span>`;
    return `<details class="props-collapsible props-secondary" ${_propsSectionIsOpen('panel-skin')?'open':''} data-toggle="props-section" data-section="panel-skin"><summary class="props-collapsible-head"><span><i class="fas fa-vector-square"></i> ${t('skin.section')}</span>${prev}<i class="fas fa-chevron-down props-collapsible-chevron"></i></summary><div class="props-collapsible-body">${body}</div></details>`;
}

/** Upload: valida lato client (feedback) → POST allo store → cache → assegna. */
function uploadPanelSkin(inputEl){
    const f = inputEl && inputEl.files && inputEl.files[0];
    if(!f) return;
    const rd = new FileReader();
    rd.onload = async function(){
        const raw = String(rd.result || '');
        let d;
        try { d = win.parsePanelSkin(raw, { name: f.name.replace(/\.svg$/i,'') }); }
        catch(e){ showOutcome(t('skin.errRead', {msg: e && e.message || e}), 'err'); return; }
        if(!d.ok){ showOutcome(t('skin.errInvalid', {msg: d.error}), 'err'); return; }
        const n = nodeById(store.selId);
        try {
            const rec = await win.apiFetch('/api/skins', { method:'POST', body: JSON.stringify({
                name: d.name, brand: (n && n.brand) || '', model: (n && n.model) || '', face: d.face, svg: raw
            })});
            _skinStore.push(rec); _skinById[rec.id] = rec;
            if(n){ n.skinId = rec.id; delete n.panelSkin; }
            renderAll(); markDirty(); renderProps();
            if(rec.warnings && rec.warnings.length){
                showOutcome(t('skin.warnLoaded', {list: rec.warnings.join('\n• ')}), 'warn');
            }
        } catch(e){ showOutcome(t('skin.errUpload', {msg: e.message}), 'err'); }
    };
    rd.onerror = function(){ showOutcome(t('skin.errFile'), 'err'); };
    rd.readAsText(f);
}

/** Assegna (o stacca, con id vuoto) una skin della libreria al device corrente. */
function assignNodeSkin(skinId){
    const n = nodeById(store.selId); if(!n) return;
    if(skinId){ n.skinId = skinId; delete n.panelSkin; }
    else { delete n.skinId; delete n.panelSkin; }
    renderAll(); markDirty(); renderProps();
}

/** Elimina una skin dalla libreria (server) e la stacca da tutti i device. */
async function deleteLibrarySkin(skinId){
    if(!skinId) return;
    try {
        await win.apiFetch('/api/skins/' + encodeURIComponent(skinId), { method:'DELETE' });
        _skinStore = _skinStore.filter(function(s){ return s.id !== skinId; });
        delete _skinById[skinId];
        (store.state.nodes||[]).forEach(function(nd){ if(nd.skinId === skinId) delete nd.skinId; });
        renderAll(); markDirty(); renderProps();
    } catch(e){ showOutcome(t('skin.errDelete', {msg: e.message}), 'err'); }
}

/** SVG del pannello con data-pid + stato iniettati, pronto per il render del
 *  device rack. Ritorna '' se nessuna skin o SVG non parsabile (→ fallback). */
export function _panelSkinRackHtml(n){
    const sk = _resolveNodeSkin(n);
    if(!sk || !sk.svg) return '';
    if(typeof DOMParser === 'undefined') return '';
    try {
        const doc = new DOMParser().parseFromString(sk.svg, 'image/svg+xml');
        if(doc.getElementsByTagName('parsererror').length) return '';
        const svg = doc.documentElement;
        if(!svg || String(svg.tagName).toLowerCase() !== 'svg') return '';
        // Difesa in profondita': via handler/script/ref-esterni dal DOM parsato
        // PRIMA di ri-serializzarlo nel rack (un handler ben formato sopravvivrebbe
        // al parse XML e verrebbe reinserito via innerHTML del render).
        _svgSanitizeInPlace(svg);
        svg.setAttribute('class', ((svg.getAttribute('class')||'') + ' panel-skin-svg').trim());
        // meet = mantieni le proporzioni reali senza mai ritagliare l'artwork. Il
        // rack ora e' in scala reale (var --ru-h), quindi una skin disegnata a 1U
        // (≈10.86:1) riempie lo slot con margine ~0; se la proporzione e' un filo
        // diversa resta un bordo minimo (mai distorsione, mai taglio).
        svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
        svg.removeAttribute('width'); svg.removeAttribute('height');
        (sk.ports||[]).forEach(function(p){
            const pid = win.skinPortPid(n.id, p);
            let el = doc.getElementById(p.id);
            if(!el){ el = svg.querySelector('[data-' + (p.kind==='mgmt'?'mgmt':'port') + '="' + p.num + '"]'); }
            if(!el) return;
            el.setAttribute('data-pid', pid);
            const pi = (store.state.ports && store.state.ports[pid]) || {};
            const stt = normalizePortStatus(pi.statusOvr != null ? pi.statusOvr : pi.status);
            const selCls = (store.selType==='port' && store.selId===pid) ? ' selected' : '';
            // Stessa misura del LED del rack: una skin vettoriale non puo' raccontare
            // una verita' diversa dal frontale disegnato (twin-renderer).
            const _shade = portShade(pi, DOWN_STREAK_N);
            // Come sul frontale: la stessa lettura del campo della porta (i membri di un Port-channel bloccato
            // lo portano dal poll, v. drivers/snmp.js).
            const _stpBlocked = stpBlockedState(pi);
            const stateCls = (_shade ? (_shade === 'shut' ? ' admin-down' : ' no-link') : '') + (_stpBlocked ? ' stp-blocked' : '');
            el.setAttribute('class', ((el.getAttribute('class')||'') + ' skin-port ' + stt + stateCls + selCls).trim());
            // togli il fill proprio della forma E delle forme annidate (Illustrator
            // spesso mette <g id="port-N"><rect fill="..."/></g>) → il colore di
            // stato lo da la CSS su .skin-port e .skin-port *
            const paintable = [el].concat(Array.prototype.slice.call(el.querySelectorAll('*')));
            paintable.forEach(function(g){ g.removeAttribute('fill'); if(g.style) g.style.removeProperty('fill'); });
            const tip = (typeof portTip==='function') ? portTip(pid) : pid;
            if(tip){
                const tEl = doc.createElementNS('http://www.w3.org/2000/svg','title');
                tEl.textContent = tip;
                el.insertBefore(tEl, el.firstChild);
            }
            // La barra e' un di piu': un guasto qui non deve mai portarsi via l'intera skin (il try/catch
            // che racchiude tutto restituirebbe '' e il frontale sparirebbe).
            if(_stpBlocked){ try{ _skinStpBar(doc, el); }catch(_){ /* senza barra: resta la classe e la parola nel suggerimento */ } }
        });
        return '<div class="rack-skin-wrap">' + new XMLSerializer().serializeToString(svg) + '</div>';
    } catch(e){ return ''; }
}

/** Il segno dello spanning-tree sul LED di una skin vettoriale: una linea sottile in diagonale da vertice
 *  a vertice (alto-sinistra → basso-destra), come sul frontale generato (`.port-led.stp-blocked::after`).
 *  Un elemento SVG non ha pseudo-elementi: qui e' un <line> in piu', messo subito dopo la forma della
 *  porta. Solo se la porta e' (o contiene) un <rect> senza `transform`: su una forma qualsiasi non si
 *  indovinano i vertici, e la skin resta con la classe e con la parola nel suggerimento — la stessa
 *  verita' detta con meno inchiostro, mai un segno fuori posto. */
function _skinStpBar(doc, el){
    const r = (el.tagName && el.tagName.toLowerCase() === 'rect') ? el : el.querySelector('rect');
    if(!r || !r.parentNode || r.hasAttribute('transform') || (r !== el && el.hasAttribute('transform'))) return;
    const x = parseFloat(r.getAttribute('x') || '0'), y = parseFloat(r.getAttribute('y') || '0');
    const w = parseFloat(r.getAttribute('width')), h = parseFloat(r.getAttribute('height'));
    if(![x, y, w, h].every(Number.isFinite) || w <= 0 || h <= 0) return;
    const bar = doc.createElementNS('http://www.w3.org/2000/svg', 'line');
    bar.setAttribute('class', 'skin-stp-bar');
    // sottile: ~1/5 del lato corto (sul LED da 7 px del frontale generato sono ~1,4 px)
    const sw = Math.min(w, h) * 0.2;
    // ⚠️ Gli estremi NON stanno sugli angoli: la linea ha uno spessore, e il suo taglio d'estremita'
    // e' perpendicolare alla diagonale, quindi un estremo SULL'ANGOLO sporge fuori dal LED di meta'
    // spessore (si vedeva: due punte nere oltre il quadrato). Rientrando di mezzo spessore su OGNI asse
    // gli angoli del taglio restano dentro il LED per qualsiasi proporzione (il seno e il coseno
    // dell'inclinazione non superano 1). Un cliprect lo risolverebbe uguale, ma per un segno cosi'
    // piccolo costa piu' di quanto vale.
    const i = sw / 2;
    bar.setAttribute('x1', String(+(x + i).toFixed(3)));
    bar.setAttribute('y1', String(+(y + i).toFixed(3)));
    bar.setAttribute('x2', String(+(x + w - i).toFixed(3)));
    bar.setAttribute('y2', String(+(y + h - i).toFixed(3)));
    bar.setAttribute('stroke-width', String(+sw.toFixed(3)));
    r.parentNode.insertBefore(bar, r.nextSibling);
}

/** Drag del badge radio su un device con skin: lo sposta sul box (frazioni 0..1
 *  salvate su radio.bx/by). Click senza movimento = seleziona la radio. Solo per
 *  device con skin (il render aggancia questo handler solo lì). */
function _onSkinRadioPointerDown(ev, nodeId, ridx, pid){
    ev.preventDefault();        // sopprime il mousedown di drag del device/cablaggio
    ev.stopPropagation();
    const badge = ev.currentTarget;
    const dev = badge.closest('.rack-device');
    const n = nodeById(nodeId);
    const r = n && n.radios && n.radios[ridx];
    if(!dev || !r) return;
    const sx = ev.clientX, sy = ev.clientY;
    let moved = false, fx = null, fy = null;
    const onMove = function(e){
        if(!moved && (Math.abs(e.clientX - sx) + Math.abs(e.clientY - sy)) < 4) return;
        moved = true;
        const rect = dev.getBoundingClientRect();           // box scalato dallo zoom
        fx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        fy = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
        badge.style.left = (fx * 100).toFixed(2) + '%';
        badge.style.top  = (fy * 100).toFixed(2) + '%';
        badge.style.right = 'auto'; badge.style.bottom = 'auto';
    };
    // Un gesto ANNULLATO (pointercancel) non e' un rilascio: la posizione provata non si salva, il badge torna dov'era.
    const onCancel = function(){
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        if(moved) renderAll();
    };
    const onUp = function(){
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onCancel);
        if(moved && fx != null){
            r.bx = +fx.toFixed(4); r.by = +fy.toFixed(4);
            markDirty(); renderAll();
        } else {
            store.selType = 'port'; store.selId = pid; renderProps(); renderAll();   // click = seleziona la radio
        }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
}

// Superficie pubblica: boot (loadPanelSkinStore), render (_resolveNodeSkin,
// _panelSkinRackHtml, _onSkinRadioPointerDown da app-render-core.js), pannello
// (_panelSkinSectionHtml da app-properties-node.js). ASSE B (coda): i 4 handler
// della sezione sono DELEGATI (register sotto); le fn restano in expose() per
// l'E2E come globali e i chiamanti non migrati.
expose({
    loadPanelSkinStore, _resolveNodeSkin, _panelSkinSectionHtml, _panelSkinRackHtml,
    _onSkinRadioPointerDown, uploadPanelSkin, assignNodeSkin,
    deleteLibrarySkin,
});

// ASSE B (coda) — sezione «Skin pannello» del pannello NODE (golden): assegna dalla
// libreria (select→value), carica SVG (file input→elemento), stacca (assign ''),
// elimina dalla libreria (id in data-skin-id). Le fn sono locali a questo modulo.
registerChangeActions({
    'skin-assign': (el) => assignNodeSkin(el.value),
    'skin-upload': (el) => uploadPanelSkin(el),
});
registerClickActions({
    'skin-detach': () => assignNodeSkin(''),
    'skin-delete': (el) => deleteLibrarySkin(el.dataset.skinId),
});

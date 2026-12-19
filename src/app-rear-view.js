// ============================================================
// RETRO DEL RACK — gli ingressi di alimentazione disegnati dove stanno davvero, e i cavi che li uniscono alle prese del PDU.
//
// Il rack ha due facce. Il FRONTE è quello di sempre (porte, LED, skin). Il RETRO mostra, per ogni apparato, i suoi ingressi
// di alimentazione dichiarati (`node.powerInlets`, v. lib/power-inlets.js) come sagome di connettore (lib/power-connector.js),
// ognuno nel punto in cui la persona l'ha messo; il PDU mostra le sue prese. Sul retro non ci sono cavi di rete: le porte
// dati sono sul fronte, e ricalcarle qui sarebbe inventarne la posizione.
//
// ⭐ Il cavo non è un dato nuovo: è il collegamento che sta SULLA PRESA (`connectionOvr`/`connectedTo`), letto dall'altro lato.
// Quindi la stessa informazione la vedono la scheda «Alimentazione», il pannello del PDU e questo disegno, e non possono
// divergere. Questo file disegna soltanto; chi scrive (trascino un ingresso, tiro un cavo) sta in app-rear-pointer.js.
//
// Foglia: legge `store` e lib pure, niente `app.js` — così il disegno del rack lo importa senza chiudere un giro.
// ============================================================
import { store } from './store.js';
import { t } from './_bridge.js';
import { escapeHTML, rackDeviceEl } from './app-util.js';
import { normalizeInlets, powerCables, outletsAway } from '../lib/power-inlets.js';
import { pduOutletSource } from '../lib/pdu-layout.js';
import { inletPos, powerConnectorSvg, powerConnectorMm, pixelsPerMm } from '../lib/power-connector.js';
import { rearModuleSvg, rearModuleInletAnchor } from '../lib/rear-modules.js';
import { rearItemsIndexed, rearPortOwners, rearItemPositions, rearItemMm, rearItemSvg, rearInletMm } from '../lib/rear-items.js';
import { normalizeChassis } from '../lib/chassis.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** La faccia che si guarda: 'front' (quella di sempre) o 'rear'. Non si salva nel progetto: è come si guarda, non cosa c'è. */
export function rackFace(){ return store._rackFace === 'rear' ? 'rear' : 'front'; }

/** Larghezza e altezza di un connettore in px, nella STESSA scala del rack (1U = 44,45 mm = `ruPx` pixel): misura vera, non ritoccata. */
export function rearConnectorPx(type, ruPx){
    const mm = powerConnectorMm(type), k = pixelsPerMm(ruPx);
    return { w: Math.round(mm.w * k * 10) / 10, h: Math.round(mm.h * k * 10) / 10 };
}

/** L'elemento selezionato sul retro (click): `store._rearSel` = { kind: 'inlet' | 'item', nodeId, index }. Si accende; lo toglie Canc (o il cestino della scheda «Retro»). */
function _isRearSel(kind, nodeId, index){
    const s = store._rearSel;
    return !!s && s.kind === kind && String(s.nodeId) === String(nodeId) && s.index === index;
}

/** Il cavo d'ingresso di una PDU, disegnato a un capo della barra (la PDU ha una faccia sola, le prese: non ha un retro). Vuoto se non è dichiarato.
 *  Stessa scala del rack; se il connettore è più alto della barra (una 60309 trifase in 1U) si riduce per starci, il disegno resta in proporzione. */
export function pduInputHtml(n, ruPx, sizeU){
    if(!n || n.type !== 'pdu') return '';
    const inlet = normalizeInlets(n)[0];
    if(!inlet) return '';
    const mm = powerConnectorMm(inlet.type), k = pixelsPerMm(ruPx);
    const room = Math.max(1, (Number(sizeU) > 0 ? Number(sizeU) : 1) * ruPx * 0.82);
    const f = Math.min(1, room / (mm.h * k));
    const px = { w: Math.round(mm.w * k * f * 10) / 10, h: Math.round(mm.h * k * f * 10) / 10 };
    const typeName = inlet.type ? t('pwi.type.' + inlet.type) : t('pwi.typeNone');
    const title = [t('pwi.input.title'), typeName, inlet.maxA ? inlet.maxA + ' A' : '', inlet.maxW ? inlet.maxW + ' W' : ''].filter(Boolean).join(' · ');
    // Il disegno è una costante di lib/power-connector.js (tavola congelata): nessun dato del progetto ci entra.
    return `<div class="pdu-input" style="--pc-w:${escapeHTML(String(px.w))}px;--pc-h:${escapeHTML(String(px.h))}px" title="${escapeHTML(title)}" aria-label="${escapeHTML(title)}">${powerConnectorSvg(inlet.type)}</div>`;
}

// Le schede di un telaio modulare (linea, supervisor, lastra) sono gli SLOT dichiarati sul frontale: il retro le disegna da lì, con la stessa grafica,
// e non da una seconda dichiarazione. Sul retro restano a mano ciò che sta solo dietro (alimentatori, ventole, altre porte).
const _CARD_MODULES = ['line-card', 'supervisor', 'blank-card'];
const _isCardModule = (item) => !!item && item.kind === 'module' && _CARD_MODULES.includes(item.type);
const _isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// La faccia di un elemento: «front» solo se dichiarata, altrimenti il retro.
export const faceOf = (o) => (o && o.face === 'front' ? 'front' : 'rear');

/** Per un apparato con gli slot dichiarati: la fascia dove stanno le schede e quella in basso, dove vanno ingressi e ventole di QUELLA faccia. Altrimenti null.
 *  Sul fronte la fascia c'è solo se ci sono elementi dichiarati lì (altrimenti le schede riempiono tutto, come sempre). */
export function rearChassisBand(n, face){
    const f = face === 'front' ? 'front' : 'rear';
    if(!normalizeChassis(n)) return null;
    const hasRest = normalizeInlets(n).some(i => faceOf(i) === f) || rearItemsIndexed(n).some(r => !_isCardModule(r.item) && faceOf(r.item) === f);
    if(f === 'front') return hasRest ? { cardsPct: 62, y: 0.81 } : null;
    return hasRest ? { cardsPct: 62, y: 0.81 } : { cardsPct: 100, y: 0.5 };
}

/** Il nome mostrato di un ingresso: quello scritto, o «Ingresso N». */
function _inletName(inlet, index){
    return inlet.label || t('pwi.inlet', { n: index + 1 });
}

/** L'interno di un apparato visto da dietro: i suoi ingressi, ciascuno al suo posto. Vuoto se non ne ha dichiarati. */
export function rearInletsHtml(n, ruPx, band, face){
    const f = face === 'front' ? 'front' : 'rear';
    return normalizeInlets(n).map((inlet, i) => ({ inlet, i })).filter(o => faceOf(o.inlet) === f).map(({ inlet, i }, j) => {
        const p = inletPos(inlet, j);
        if(band && !(_isNum(inlet.x) && _isNum(inlet.y))) p.y = band.y;   // telaio: di partenza stanno nella fascia in basso, sotto le schede
        const mod = inlet.module === true;
        const mm = rearInletMm(inlet), k = pixelsPerMm(ruPx);
        const px = mod ? { w: Math.round(mm.w * k * 10) / 10, h: Math.round(mm.h * k * 10) / 10 } : rearConnectorPx(inlet.type, ruPx);
        const typeName = inlet.type ? t('pwi.type.' + inlet.type) : t('pwi.typeNone');
        const title = [_inletName(inlet, i), typeName, inlet.maxW ? inlet.maxW + ' W' : '', mod ? t('pwi.moduleBadge') : '', inlet.external ? t('pwi.externalBadge') : ''].filter(Boolean).join(' · ');
        // Il disegno è una costante di lib/power-connector.js (tavola congelata): nessun dato del progetto ci entra.
        const sel = _isRearSel('inlet', n.id, i);
        // Un alimentatore a MODULO: la cornice del modulo attorno all'ingresso (lib/rear-modules.js). Il cavo si attacca all'INGRESSO dentro la
        // cornice (`.rear-anchor`, al punto in cui sta nel disegno), non al centro del modulo.
        const anchor = mod ? rearModuleInletAnchor(inlet.type) : null;
        const body = mod ? rearModuleSvg('psu-1u', inlet.type) + `<span class="rear-anchor" style="left:${escapeHTML(String(anchor.x * 100))}%;top:${escapeHTML(String(anchor.y * 100))}%"></span>` : powerConnectorSvg(inlet.type);
        return `<div class="rear-inlet${mod ? ' module' : ''}${inlet.external ? ' external' : ''}${sel ? ' selected' : ''}" data-pinlet="${escapeHTML(n.id + ':' + i)}" style="left:${escapeHTML(String(p.x * 100))}%;top:${escapeHTML(String(p.y * 100))}%;--pc-w:${escapeHTML(String(px.w))}px;--pc-h:${escapeHTML(String(px.h))}px" title="${escapeHTML(title)}" aria-label="${escapeHTML(title)}">${body}</div>`;
    }).join('');
}

/** Il nome mostrato di un elemento del retro: quello scritto, o «Console N» / «Ventola N» contando quelli della sua famiglia. */
function _itemName(item, nth){
    return item.label || t(item.kind === 'fan' ? 'rit.defaultFan' : (item.kind === 'usb' ? 'rit.defaultUsb' : (item.kind === 'net' ? 'rit.defaultNet' : (item.kind === 'module' ? 'rit.defaultModule' : (item.kind === 'other' ? 'rit.defaultOther' : 'rit.defaultConsole')))), { n: nth });
}

/**
 * Console, USB e ventole di un apparato visti da dietro, ciascuno al suo posto (quello trascinato, o quello di partenza calcolato
 * in millimetri fra gli ingressi: lib/rear-items.js). Stessa scala degli ingressi. Vuoto se non ne ha dichiarati.
 * `data-pitem="id:i"`: `i` è il posto nell'elenco SCRITTO (`node.rearItems`), perché chi trascina scrive lì.
 * `portInfo(chiave)` (lo dà il renderer, v. `rearPortInfo`): un elemento di rete che È una porta vera ne prende stato, numero e suggerimento.
 * Non porta `data-pid`: i cavi e i gesti di cablaggio restano sul LED del frontale.
 */
export function rearItemsHtml(n, ruPx, sizeU, band, face, portInfo){
    const f = face === 'front' ? 'front' : 'rear';
    const list = rearItemsIndexed(n).filter(r => faceOf(r.item) === f && !(band && _isCardModule(r.item)));   // con gli slot dichiarati le schede non si ripetono qui
    if(!list.length) return '';
    const pos = rearItemPositions(list.map(r => r.item), normalizeInlets(n).filter(i => faceOf(i) === f), sizeU);
    if(band) list.forEach((r, i) => { if(!(_isNum(r.item.x) && _isNum(r.item.y))) pos[i] = { x: pos[i].x, y: band.y }; });
    const k = pixelsPerMm(ruPx);
    const nth = { console: 0, usb: 0, net: 0, fan: 0, module: 0, other: 0 };
    const owners = rearPortOwners(n);
    return list.map((r, i) => {
        const item = r.item;
        nth[item.kind]++;
        const mm = rearItemMm(item);
        const px = { w: Math.round(mm.w * k * 10) / 10, h: Math.round(mm.h * k * 10) / 10 };
        const typeName = item.type ? t('rit.type.' + item.type) : t('rit.typeNone');
        const sel = _isRearSel('item', n.id, r.index);
        const port = item.port && portInfo && owners.get(item.port) === r.index ? portInfo(item.port) : null;
        const base = item.kind === 'other' ? _itemName(item, nth[item.kind]) : [_itemName(item, nth[item.kind]), typeName].concat(item.mgmt ? [t('rit.mgmtTag')] : []).join(' · ');   // «altra porta»: la descrizione basta, il tipo è sempre «non indicato»
        const title = port ? base + ' · ' + port.tip : base;
        const linked = port ? ' linked ' + port.cls : '';
        const pidAttr = port ? ` data-rport="${escapeHTML(port.pid)}"` : '';
        const num = port ? `<span class="rear-port-num">${escapeHTML(port.label)}</span>` : '';
        // Il disegno è una costante di lib/rear-connector.js o rear-modules.js (tavole congelate): nessun dato del progetto ci entra.
        return `<div class="rear-item rear-item-${item.kind === 'fan' ? 'fan' : (item.kind === 'usb' ? 'usb' : (item.kind === 'module' ? 'module' : 'console'))}${item.mgmt ? ' rear-item-mgmt' : ''}${sel ? ' selected' : ''}${escapeHTML(linked)}" data-pitem="${escapeHTML(n.id + ':' + r.index)}"${pidAttr} style="left:${escapeHTML(String(pos[i].x * 100))}%;top:${escapeHTML(String(pos[i].y * 100))}%;--pc-w:${escapeHTML(String(px.w))}px;--pc-h:${escapeHTML(String(px.h))}px" title="${escapeHTML(title)}" aria-label="${escapeHTML(title)}">${rearItemSvg(item)}${num}</div>`;
    }).join('');
}

/** `data-pinlet="srv1:0"` → { nodeId, index } (l'indice è dopo l'ULTIMO due punti: un id potrebbe contenerne). */
export function parseInletKey(key){
    const s = String(key == null ? '' : key);
    const cut = s.lastIndexOf(':');
    if(cut < 0) return null;
    const index = Number.parseInt(s.slice(cut + 1), 10);
    return Number.isInteger(index) && index >= 0 ? { nodeId: s.slice(0, cut), index } : null;
}

/** L'elemento di un ingresso, nel telaio. */
export function inletEl(nodeId, index){
    const dev = rackDeviceEl(nodeId);
    if(!dev) return null;
    return dev.querySelector('.rear-inlet[data-pinlet="' + String(nodeId).replace(/["\\]/g, '\\$&') + ':' + index + '"]');
}

/** L'elemento a cui si attacca il cavo: l'ingresso dentro la cornice di un alimentatore a modulo (`.rear-anchor`), altrimenti l'elemento stesso. */
export function cableAnchorEl(el){ return (el && el.querySelector && el.querySelector('.rear-anchor')) || el; }

/** Il centro di un elemento nel sistema di coordinate dell'overlay (relativo al viewport del rack). */
function _center(el, vp){
    const r = cableAnchorEl(el).getBoundingClientRect();
    return { x: r.left - vp.left + r.width / 2, y: r.top - vp.top + r.height / 2, w: r.width, h: r.height };
}

// La parte CENTRALE di una curva «M x y Q cx cy x y» (quella di getRackCablePath), come curva a sé: serve all'area di clic del
// cavo, che non deve coprire gli estremi — lì stanno l'ingresso (si trascina) e la presa (si seleziona). Una curva di altra
// forma non ha area di clic (null).
function _middlePart(d, t0, t1){
    const nums = String(d).match(/-?\d+(?:\.\d+)?(?:e-?\d+)?/g);
    if(!nums || nums.length !== 6 || !/^\s*M[^Q]*Q[^A-Za-z]*$/.test(String(d))) return null;
    const [x0, y0, cx, cy, x1, y1] = nums.map(Number);
    const at = (t) => [(1 - t) * (1 - t) * x0 + 2 * (1 - t) * t * cx + t * t * x1, (1 - t) * (1 - t) * y0 + 2 * (1 - t) * t * cy + t * t * y1];
    const [ax, ay] = at(t0), [bx, by] = at(t1);
    const k = t1 - t0;   // il punto di controllo del tratto: A + (t1 - t0) · (B'(t0) / 2)
    const tx = (1 - t0) * (cx - x0) + t0 * (x1 - cx), ty = (1 - t0) * (cy - y0) + t0 * (y1 - cy);
    return { d: 'M ' + ax + ' ' + ay + ' Q ' + (ax + k * tx) + ' ' + (ay + k * ty) + ' ' + bx + ' ' + by };
}

/**
 * Disegna sull'overlay i cavi di alimentazione del rack mostrato: dall'ingresso dell'apparato alla presa del PDU.
 * `pathFn` è il disegno della curva (lo stesso dei cavi di rete). Un cavo con un capo non disegnabile (PDU fuori vista, nessun
 * ingresso libero) non si disegna: meglio nessun cavo che uno che parte da un punto inventato.
 * @returns {number} quanti cavi sono stati disegnati
 */
export function drawPowerCables(rov, vp, pathFn){
    const allRows = powerCables(store.state, store.state.currentRack);
    const rows = allRows.filter(r => r.inletIndex >= 0 && r.sameRack);
    // Un colore per PDU, nell'ordine in cui compaiono: due PDU (A e B) si distinguono a colpo d'occhio.
    const feeds = [];
    let drawn = 0;
    for(const r of rows){
        const a = inletEl(r.nodeId, r.inletIndex);
        const pduEl = rackDeviceEl(r.pduId);
        const cell = pduEl ? pduEl.querySelectorAll('.pdu-power-outlet')[r.outlet] : null;
        if(!a || !cell) continue;
        const A = _center(a, vp), B = _center(cell, vp);
        if(!(A.w > 0 && B.w > 0)) continue;
        if(!feeds.includes(r.pduId)) feeds.push(r.pduId);
        const path = document.createElementNS(SVG_NS, 'path');
        const sel = store._rearCable, isSel = !!sel && sel.pduId === r.pduId && sel.outlet === r.outlet;
        const d = pathFn(A.x, A.y, B.x, B.y);
        path.setAttribute('class', 'power-cable pf-' + (feeds.indexOf(r.pduId) % 3) + (r.manual ? '' : ' imported') + (isSel ? ' selected' : ''));
        path.setAttribute('d', d);
        rov.appendChild(path);
        // L'area di clic: il cavo disegnato non prende il mouse (coprirebbe l'ingresso e la presa), questa si' — ma solo nel tratto
        // di mezzo. Il clic seleziona il cavo, il tasto Canc lo toglie (o la presa, dal pannello del PDU).
        const mid = _middlePart(d, 0.18, 0.82);
        if(mid){
            const hit = document.createElementNS(SVG_NS, 'path');
            hit.setAttribute('class', 'power-cable-hit');
            hit.setAttribute('d', mid.d);
            hit.dataset.pdu = String(r.pduId); hit.dataset.outlet = String(r.outlet);
            const tip = document.createElementNS(SVG_NS, 'title');
            tip.textContent = t('pwi.rear.cableTip');
            hit.appendChild(tip);
            rov.appendChild(hit);
        }
        drawn++;
    }
    _drawAway(rov, vp, allRows);
    return drawn;
}

// ── I rimandi: un cavo il cui altro capo sta in un ALTRO rack (l'altro strato dell'armadio, o un altro armadio) non si puo'
// disegnare su questo foglio. Il capo che si vede si segna (contorno tratteggiato), un tratto lo porta fuori dal telaio con una
// freccia; il suggerimento della freccia dice a chi va, e un clic porta di la'.
function _nodeById(id){ return store.state.nodes.find(n => n && String(n.id) === String(id)) || null; }
function _rackName(id){ const r = store.state.racks.find(x => x && String(x.id) === String(id)); return r ? String(r.name || r.id) : ''; }
function _outletLabel(holder, index){ const o = holder ? pduOutletSource(holder)[index] : null; return (o && String(o.label || o.name || '')) || ('P' + (index + 1)); }

function _drawAway(rov, vp, allRows){
    const items = [];
    for(const r of allRows){
        if(r.sameRack || r.inletIndex < 0 || !r.holderRack) continue;
        const el = inletEl(r.nodeId, r.inletIndex);
        const holder = _nodeById(r.pduId);
        if(el && holder) items.push({ el, dir: 'out', goto: String(r.pduId), pdu: String(r.pduId), outlet: r.outlet, name: String(holder.name || holder.id) + ' · ' + _outletLabel(holder, r.outlet), rack: _rackName(r.holderRack) });
    }
    for(const r of outletsAway(store.state, store.state.currentRack)){
        const pduEl = rackDeviceEl(r.pduId);
        const cell = pduEl ? pduEl.querySelectorAll('.pdu-power-outlet')[r.outlet] : null;
        if(cell) items.push({ el: cell, dir: 'in', goto: String(r.nodeId), pdu: String(r.pduId), outlet: r.outlet, name: r.nodeName + (r.portName ? ' · ' + r.portName : ''), rack: _rackName(r.nodeRack) });
    }
    const chassis = document.getElementById('rack-chassis');
    const edge = chassis ? chassis.getBoundingClientRect().right - vp.left + 12 : null;
    for(const it of items){
        const C = _center(it.el, vp);
        if(!(C.w > 0) || edge == null) continue;
        it.el.classList.add('xlayer');
        const tip = t('pwi.rear.away', { name: it.name, rack: it.rack });
        // Dall'ingresso il tratto esce in orizzontale; da una presa scende fino al bordo del PDU e corre lungo quello, cosi' non
        // attraversa le altre prese.
        const dev = it.dir === 'in' ? it.el.closest('.rack-device') : null;
        const yEnd = dev ? dev.getBoundingClientRect().bottom - vp.top - 1 : C.y;
        const line = document.createElementNS(SVG_NS, 'path');
        line.setAttribute('class', 'power-cable xlayer');
        line.setAttribute('d', dev ? 'M ' + C.x + ' ' + C.y + ' V ' + yEnd + ' H ' + edge : 'M ' + (C.x + C.w / 2) + ' ' + C.y + ' L ' + edge + ' ' + C.y);
        rov.appendChild(line);
        const g = document.createElementNS(SVG_NS, 'g');
        g.setAttribute('class', 'power-xl');
        g.setAttribute('transform', 'translate(' + edge + ' ' + yEnd + ')');
        g.dataset.xlNode = it.goto;
        g.dataset.pdu = it.pdu; g.dataset.outlet = String(it.outlet);   // quale cavo e': il clic ne apre anche la scheda
        g.innerHTML = '<circle r="8"/><path d="' + (it.dir === 'out' ? 'M-3 0H3M0 -3L3 0L0 3' : 'M3 0H-3M0 -3L-3 0L0 3') + '"/>';
        const gt = document.createElementNS(SVG_NS, 'title');
        gt.textContent = tip;
        g.appendChild(gt);
        rov.appendChild(g);
    }
}

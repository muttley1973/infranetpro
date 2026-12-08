// ============================================================
// PROPERTIES — «Slot del telaio»: la sezione per dichiarare cosa c'è in ogni slot di un apparato modulare (lib/chassis.js).
//
// Compare per gli apparati di rete dai 2U in su (e sempre se il telaio c'è già). La persona dichiara, slot per slot, una scheda con porte (nome libero,
// quante, di che famiglia), un supervisor o niente (lastra). Le porte nascono VERE, numerate di seguito: `node.ports` è la somma e lo scrive questo
// file, così cavi, stato, Sync ed esportazioni vedono un apparato con N porte come sempre.
//
// ⚠️ Cambiare il numero di porte di una scheda, o togliere uno slot, fa scorrere le porte degli slot dopo. Se fra quelle ce ne sono con un cavo o con
// dati scritti, NON si fa (si dice quali): spostare un cavo su un'altra porta è peggio di un rifiuto. Stesso criterio per passare da un apparato
// con porte già cablate agli slot.
// ============================================================
import { t } from './_bridge.js';
import { store } from './store.js';
import { escapeHTML } from './app-util.js';
import { _propsSectionIsOpen, renderProps } from './app-properties.js';
import { nodeById, markDirty, pushHistory, _showToast } from './app.js';
import { TYPES } from './app-types.js';
import { renderAll } from './app-render-core.js';
import { _deviceTypeApplyHtml } from './app-device-types.js';
import { registerClickActions, registerChangeActions } from './app-delegation.js';
import { MAX_SLOTS, MAX_SLOT_PORTS, SLOT_KINDS, MEDIA, normalizeChassis, chassisPortTotal, slotRanges, chassisSectionVisible, affectedRange, portsInUse } from '../lib/chassis.js';

registerClickActions({
    'chassis-add': (el) => addSlot(el.dataset.nid),
    'chassis-del': (el) => removeSlot(el.dataset.nid, +el.dataset.sindex),
});
registerChangeActions({
    'chassis-field': (el) => setSlotField(el.dataset.nid, +el.dataset.sindex, el.dataset.sfield, el.value),
    'chassis-axis': (el) => setAxis(el.dataset.nid, el.value),
});

// ── Scrivere ────────────────────────────────────────────────

/** Si fa solo se le porte `range` (che si muoverebbero o sparirebbero) non hanno cavi né dati; altrimenti si dice perché e si rinuncia. */
function _blocked(n, range, key){
    const used = portsInUse(n.id, range, store.state.links, store.state.ports);
    if(!used.length) return false;
    _showToast(t(key || 'chs.blocked', { n: used.length, first: used[0] }), 'warn');
    renderProps();   // il campo torna al valore di prima
    return true;
}

/** Il telaio scritto, ripulito e pronto da modificare (null se non c'è). Dopo ogni modifica `node.ports` è la somma delle porte degli slot. */
function _prepare(n){
    const ch = normalizeChassis(n);
    if(ch) n.chassis = { axis: ch.axis, slots: ch.slots.map((s) => Object.assign({}, s)) };
    return ch ? n.chassis : null;
}

function _commit(n){
    const ch = normalizeChassis(n);
    if(ch) n.ports = chassisPortTotal(ch); else { delete n.chassis; n.ports = 0; }
    markDirty();
    renderProps();
    renderAll();
}

function addSlot(nodeId){
    const n = nodeById(nodeId);
    if(!n) return;
    const had = _prepare(n);
    if(had && had.slots.length >= MAX_SLOTS) return;
    // Il primo slot di un apparato che ha già porte: quelle porte spariscono dal frontale (le sostituiscono gli slot). Con cavi o dati sopra, no.
    if(!had){
        const current = Number.isFinite(n.ports) ? n.ports : 0;
        if(current > 0 && _blocked(n, { from: 1, to: current }, 'chs.blockedFirst')) return;
    }
    pushHistory();
    if(!had) n.chassis = { axis: 'h', slots: [] };
    n.chassis.slots.push({ kind: 'card', label: '', ports: 0, media: '' });
    _commit(n);
}

function removeSlot(nodeId, index){
    const n = nodeById(nodeId);
    const ch = n && _prepare(n);
    if(!ch || !ch.slots[index]) return;
    if(_blocked(n, affectedRange(ch, { type: 'remove', index }))) return;
    pushHistory();
    ch.slots.splice(index, 1);
    if(!ch.slots.length) delete n.chassis;
    _commit(n);
}

function setSlotField(nodeId, index, field, value){
    const n = nodeById(nodeId);
    const ch = n && _prepare(n);
    const slot = ch && ch.slots[index];
    if(!slot || !['kind', 'label', 'ports', 'media'].includes(field)) return;
    let nextPorts = slot.ports;
    if(field === 'kind'){
        if(!SLOT_KINDS.includes(value)) return;
        if(value === 'blank') nextPorts = 0;
    } else if(field === 'ports'){
        const p = Number.parseInt(value, 10);
        nextPorts = Number.isFinite(p) ? Math.min(MAX_SLOT_PORTS, Math.max(0, p)) : 0;
    }
    if(nextPorts !== slot.ports && _blocked(n, affectedRange(ch, { type: 'ports', index, ports: nextPorts }))) return;
    pushHistory();
    if(field === 'kind'){ slot.kind = value; if(value === 'blank'){ slot.ports = 0; slot.media = ''; slot.label = ''; } }
    else if(field === 'ports') slot.ports = nextPorts;
    else if(field === 'label') slot.label = String(value == null ? '' : value).trim().slice(0, 24);
    else slot.media = MEDIA.includes(value) ? value : '';
    _commit(n);
}

function setAxis(nodeId, value){
    const n = nodeById(nodeId);
    const ch = n && _prepare(n);
    if(!ch || !['h', 'v'].includes(value) || ch.axis === value) return;
    pushHistory();
    ch.axis = value;
    _commit(n);
}

// ── Disegnare ───────────────────────────────────────────────

function _optionsHtml(list, current, key){
    return list.map((v) => `<option value="${escapeHTML(v)}"${v === current ? ' selected' : ''}>${escapeHTML(t(key + v))}</option>`).join('');
}

function _slotRowHtml(n, slot, index, range){
    const blank = slot.kind === 'blank';
    const nid = escapeHTML(n.id);
    const ix = escapeHTML(String(index));
    const badge = blank ? t('chs.range.blank') : (range.count === 0 ? t('chs.range.none') : (range.count === 1 ? t('chs.range.one', { a: range.first }) : t('chs.range', { a: range.first, b: range.last })));
    const attrs = `data-change="chassis-field" data-nid="${nid}" data-sindex="${ix}"`;
    const mediaOpts = `<option value=""${slot.media === '' ? ' selected' : ''}>${escapeHTML(t('chs.media.none'))}</option>${_optionsHtml(MEDIA, slot.media, 'chs.media.')}`;
    return `<div class="pdu-connection-row">
        <div class="pdu-connection-head"><span class="pdu-connection-outlet"><i class="fas fa-server"></i>${escapeHTML(t('chs.slot', { n: index + 1 }))}</span><span class="pdu-connection-source pwi-ext-badge">${escapeHTML(badge)}</span>
            <button class="pwg-del" type="button" title="${escapeHTML(t('chs.remove'))}" aria-label="${escapeHTML(t('chs.remove'))}" data-act="chassis-del" data-nid="${nid}" data-sindex="${ix}"><i class="fas fa-trash"></i></button></div>
        <div class="pdu-connection-fields">
            <label class="pdu-connection-field"><span>${escapeHTML(t('chs.what'))}</span><select ${attrs} data-sfield="kind">${_optionsHtml(SLOT_KINDS, slot.kind, 'chs.kind.')}</select></label>
            ${blank ? '' : `<label class="pdu-connection-field"><span>${escapeHTML(t('chs.label'))}</span><input value="${escapeHTML(slot.label)}" maxlength="24" ${attrs} data-sfield="label"></label>
            <label class="pdu-connection-field"><span>${escapeHTML(t('chs.ports'))}</span><input type="number" min="0" max="${escapeHTML(String(MAX_SLOT_PORTS))}" value="${escapeHTML(String(slot.ports))}" ${attrs} data-sfield="ports"></label>
            <label class="pdu-connection-field"><span>${escapeHTML(t('chs.media'))}</span><select ${attrs} data-sfield="media">${mediaOpts}</select></label>`}
        </div>
    </div>`;
}

/** La sezione «Slot del telaio» di un apparato; vuota se non va mostrata (v. `chassisSectionVisible`). */
export function chassisSectionHtml(n){
    const ch = normalizeChassis(n);
    // L'ALTEZZA del device (`sizeU`), non quella del rack: `getNodeRackSize` dice quante U ha l'armadio.
    const sizeU = n ? (n.sizeU !== undefined ? n.sizeU : (TYPES[n.type] || {}).sizeU) : undefined;
    if(!n || !chassisSectionVisible(n, sizeU, !!ch)) return '';
    const ranges = ch ? slotRanges(ch) : [];
    const preview = ch ? t('chs.prev', { slots: ch.slots.length, ports: chassisPortTotal(ch) }) : t('chs.prev.none');
    const nid = escapeHTML(n.id);
    let html = `<details class="props-collapsible props-secondary chs-section" ${escapeHTML(_propsSectionIsOpen('chassis') ? 'open' : '')} data-toggle="props-section" data-section="chassis">
        <summary class="props-collapsible-head"><span><i class="fas fa-layer-group"></i> ${escapeHTML(t('chs.title'))}</span><span class="props-collapsible-preview">${escapeHTML(preview)}</span><i class="fas fa-chevron-down props-collapsible-chevron"></i></summary>
        <div class="props-collapsible-body"><div>
            <div class="pdu-connection-hint"><i class="fas fa-circle-info"></i> ${escapeHTML(t('chs.hint'))}</div>`;
    if(ch){
        html += `<label class="pdu-connection-field chs-axis"><span>${escapeHTML(t('chs.axis'))}</span><select data-change="chassis-axis" data-nid="${nid}">${_optionsHtml(['h', 'v'], ch.axis, 'chs.axis.')}</select></label>`;
        ch.slots.forEach((slot, i) => { html += _slotRowHtml(n, slot, i, ranges[i]); });
    } else html += `<div class="pwg-empty">${escapeHTML(t('chs.empty'))}</div>`;
    const full = ch && ch.slots.length >= MAX_SLOTS ? 'disabled' : '';
    return html + `<button class="pwg-add" type="button" ${escapeHTML(full)} data-act="chassis-add" data-nid="${nid}"><i class="fas fa-plus"></i> ${escapeHTML(t('chs.add'))}</button>
        </div></div></details>`;
}

/**
 * La sezione «Layout porte» di un apparato CON telaio: le porte vengono dagli slot, quindi niente numero di porte né disposizioni da scegliere;
 * resta «Applica modello» (marca, modello, altezza) e una frase che dice dove si cambiano le porte.
 */
export function chassisLayoutHtml(n){
    return `<details class="props-collapsible" ${escapeHTML(_propsSectionIsOpen('layout-ports') ? 'open' : '')} data-toggle="props-section" data-section="layout-ports"><summary class="props-collapsible-head"><span><i class="fas fa-grip-vertical"></i> ${escapeHTML(t('sec.portLayout'))}</span><i class="fas fa-chevron-down props-collapsible-chevron"></i></summary><div class="props-collapsible-body">${typeof _deviceTypeApplyHtml === 'function' ? _deviceTypeApplyHtml(n) : ''}<div class="pdu-connection-hint"><i class="fas fa-circle-info"></i> ${escapeHTML(t('chs.portsFromSlots'))}</div></div></details>`;
}

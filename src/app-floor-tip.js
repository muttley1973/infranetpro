// ============================================================
// FLOOR TIP — la scheda che compare fermando il puntatore su un apparato
// della planimetria.                              [modulo ESM, foglia della UI]
//
// Solo LETTURA: non cambia la selezione, non scrive nel progetto, non apre niente.
// Il perche' e i paletti (nessun dato inventato, nessun «online» senza misura)
// stanno in lib/floor-tip.js, che e' pura e ha i suoi test; qui c'e' il collante:
// raccogliere i dati dallo stato, disegnare la scheda, posizionarla.
//
// Aspetto: la stessa famiglia di `#topo-tip` (la scheda dei cavi) — vetro scuro,
// bordo sottile, raggio e ombra dei token — ma piu' compatta, perche' compare e
// sparisce da sola: titolo, righe attenuate e una riga di stato con la sua PAROLA
// (mai solo un colore). Niente suggerimento d'uso in fondo: chi passa sopra un
// apparato sa gia' che il doppio clic lo apre, e la riga ripetuta a ogni scheda
// e' rumore.
//
// ⚠️ Non c'e' un «tooltip nativo + il mio»: mentre la scheda e' (o sta per essere)
// in vista i `title` dell'apparato si tolgono e al ritiro si rimettono, cosi' il
// browser non ne sovrappone uno suo. Su un apparato a PIU' porte il puntatore sopra
// una porta lascia il suggerimento nativo di QUELLA porta (velocita', VLAN, LAG:
// e' un'altra notizia) e la scheda dell'apparato si ritira.
// ============================================================
import { t } from './_bridge.js';
import { store } from './store.js';
import { escapeHTML } from './app-util.js';
import { TYPES, typeName, _nodeSpecView } from './app-types.js';
import { nodeById, _linksForPort, getPortNodeId } from './app-index.js';
import { _portDisplayName } from './app-ports.js';
import { _effPortVlan } from './app-vlan-autopoll.js';
import { _vlanLabel } from './app-popup.js';
import { _hasSnmpIntegration, _snmpIsStale } from './app-snmp.js';
import { nodeLabelParts, displayVendor } from '../lib/node-label.js';
import { osIconHtmlFor } from '../lib/os-icon.js';
import { _linkAdjacentPorts } from '../lib/link-model.js';
import { nodePresenceClass } from '../lib/presence.js';
import { certaintyForPresence } from '../lib/certainty.js';
import { farEnds, floorTipModel } from '../lib/floor-tip.js';

const SHOW_DELAY_MS = 280;      // il puntatore che attraversa la mappa non deve accendere una scheda a ogni tile
const CHAINED_WINDOW_MS = 450;  // passando da un apparato al vicino la scheda segue subito, senza attesa
const GAP = 10;                 // spazio fra l'apparato e la scheda (c'e' dentro la freccia)
const MARGIN = 8;               // distanza minima dai bordi della finestra

let _card = null;               // l'unico elemento della scheda (creato alla prima volta)
let _timer = 0;
let _cur = null;                // la tile a cui la scheda appartiene (in attesa o in vista)
let _saved = [];                // [elemento, title] tolti alla tile mentre la scheda e' sua
let _lastHideAt = 0;

// ── Dati ─────────────────────────────────────────────────────────────────────
function _nodeOfPort(pid) { return nodeById(getPortNodeId(pid)); }

// L'altro capo dei cavi di questo apparato, dopo i passivi: «a quale porta di
// quale switch e' attaccato». Per un apparato a piu' porte (uno switch, un
// router) sarebbe un elenco di tutti i suoi vicini: la scheda non e' il posto,
// per quello c'e' il pannello. Si cerca solo per gli apparati a UNA porta e per
// quelli con pochi cavi.
function _peersOf(n, pc) {
    if (!(pc >= 1) || pc > 4) return [];
    const pids = [];
    for (let i = 1; i <= pc; i++) pids.push(`${n.id}-${i}`);
    const ends = farEnds(pids, {
        linksForPort: _linksForPort,
        adjacent: _linkAdjacentPorts,
        nodeOfPort: _nodeOfPort,
        isPassive: (x) => !!(TYPES[x.type] && TYPES[x.type].isPassive),
    }, n.id);
    return ends.map(e => {
        // Un nome di interfaccia («Gi1/0/12») si dice com'e'; un numero nudo («1») si
        // scriverebbe accanto al nome dello switch e si leggerebbe come parte del nome.
        const pl = _portDisplayName(e.pid);
        return {
            name: e.node.name || e.node.hostname || typeName(e.node.type),
            port: /^\d+$/.test(pl) ? t('pnl.dev.portN', { n: pl }) : pl,
        };
    });
}

// Lo stato si dice SOLO se qualcosa l'ha misurato — la Verifica (presenza) o il
// poll SNMP. Senza misura la riga non c'e': «non risulta online» non e' una notizia.
function _stateOf(n) {
    const cls = nodePresenceClass(n, store._driftReport);
    if (cls) {
        const c = certaintyForPresence(cls);
        if (c && c.grade && c.labelKey) {
            const kind = (cls.trim() === 'node-absent' || cls.trim() === 'node-status-conflict') ? 'bad' : 'muted';
            return { kind, word: t(c.labelKey), why: t(c.reasonKey) };
        }
    }
    if (_hasSnmpIntegration(n) && !cls) {
        if (n.snmpStatus === 'err') return { kind: 'warn', word: t('floor.tip.snmpErr'), why: t('floor.snmpFaultTip') };
        if (n.snmpStatus === 'ok' && !_snmpIsStale(n.snmpLastOk)) return { kind: 'ok', word: t('floor.tip.snmpOk'), why: '' };
    }
    return null;
}

function _infoOf(n) {
    // ⚠️ I campi del PANNELLO del dispositivo (utente assegnato, sistema operativo, piattaforma…) stanno
    // in `node.spec`, non sul nodo: li legge `_nodeSpecView`, come il pannello proprieta'. Leggerli da `n`
    // funziona solo su un nodo di prova costruito a mano — su un progetto vero non trova niente.
    const v = _nodeSpecView(n);
    const def = TYPES[n.type] || {};
    const pc = n.ports !== undefined ? n.ports : (def.ports || 0);
    const tn = typeName(n.type);
    // Il nome: dichiarato se c'e'; se il nome e' solo l'indirizzo, la parte leggibile
    // derivata (tipo + marca MISURATI), come sulla tile.
    const p = nodeLabelParts(n, { typeName: tn });
    let vlan = '';
    if (pc === 1) {
        const v = _effPortVlan(`${n.id}-1`);
        if (v && v > 1) vlan = _vlanLabel(v);
    }
    return {
        name: p.primary,
        typeName: tn,
        brand: displayVendor(n.brand),
        model: n.model,
        user: v.assignedUser,
        ip: n.ip, ip6: n.ip6, mac: n.mac,
        vlan,
        peers: _peersOf(n, pc),
        state: _stateOf(n),
    };
}

// ── Disegno ──────────────────────────────────────────────────────────────────
// IP, MAC e VLAN sono sigle uguali in ogni lingua; l'utente no.
function _rowLabel(key) {
    if (key === 'user') return t('floor.tip.user');
    return { ip: 'IP', mac: 'MAC', vlan: 'VLAN' }[key] || key;
}

// Il logo del sistema operativo: LO STESSO input dell'intestazione del pannello proprieta'
// (src/app-properties-node.js) — il campo DICHIARATO (server/pc/telefono/tv) o la piattaforma
// di un hypervisor/homelab — cosi' una sola regola decide quale logo si mostra. Niente campo,
// niente logo: nessun OS inventato per un apparato che non lo dichiara.
function _osLogoHtml(v) {
    return osIconHtmlFor({ nodeOs: v.srvOs || v.osType || v.tvOs, hvPlatform: v.hvPlatform }, { accent: true, size: 18 });
}

// `withOs`: il titolo ha un segnaposto per il logo, riempito DOPO da `_show`. Il markup del
// logo lo emette lib/os-icon.js (un <svg><use> da un elenco chiuso di chiavi) e non passa da
// un'interpolazione qui: cosi' lo scanner dell'escaping non ha nulla di non dimostrato da
// perdonare in questo file.
function floorTipHtml(m, withOs) {
    const sub = m.sub.length ? `<div class="ftip-sub">${escapeHTML(m.sub.join(' · '))}</div>` : '';
    let rows = m.rows.map(r =>
        `<div class="ftip-row"><span class="ftip-k">${escapeHTML(_rowLabel(r.key))}</span><span class="ftip-v">${escapeHTML(r.value)}</span></div>`
    ).join('');
    if (m.peers.length) {
        const list = m.peers.map(p =>
            `<div class="ftip-v"><b>${escapeHTML(p.name)}</b>${p.port ? ` <span class="ftip-port">${escapeHTML(p.port)}</span>` : ''}</div>`
        ).join('');
        const more = m.more ? `<div class="ftip-more">${escapeHTML(t('floor.tip.more', { n: m.more }))}</div>` : '';
        rows += `<div class="ftip-row"><span class="ftip-k">${escapeHTML(t('floor.tip.linkedTo'))}</span><div class="ftip-peers">${list}${more}</div></div>`;
    }
    return `<div class="ftip-title">${withOs ? '<span class="ftip-os"></span>' : ''}<span class="ftip-name">${escapeHTML(m.title)}</span></div>${sub}${rows ? `<div class="ftip-rows">${rows}</div>` : ''}${_stateHtml(m.state)}`;
}

// La riga di stato: il pallino e la PAROLA (mai il solo colore) e, sotto, il perche'.
function _stateHtml(s) {
    if (!s) return '';
    return `<div class="ftip-state ftip-${escapeHTML(s.kind)}"><span class="ftip-dot"></span><span class="ftip-word">${escapeHTML(s.word)}</span>${s.why ? `<div class="ftip-why">${escapeHTML(s.why)}</div>` : ''}</div>`;
}

function _ensureCard() {
    if (_card && _card.isConnected) return _card;
    _card = document.createElement('div');
    _card.id = 'floor-tip';
    _card.setAttribute('role', 'tooltip');
    document.body.appendChild(_card);
    return _card;
}

// Sopra l'apparato, centrata, con la freccia che punta al suo centro anche
// quando la scheda e' spinta dal bordo della finestra; sotto se sopra non c'e'
// posto.
function _place(card, anchor) {
    const r = anchor.getBoundingClientRect();
    const cw = card.offsetWidth, ch = card.offsetHeight;
    const cx = r.left + r.width / 2;
    const left = Math.max(MARGIN, Math.min(cx - cw / 2, window.innerWidth - cw - MARGIN));
    let top = r.top - ch - GAP;
    const below = top < MARGIN;
    if (below) top = r.bottom + GAP;
    top = Math.max(MARGIN, Math.min(top, window.innerHeight - ch - MARGIN));
    card.style.left = Math.round(left) + 'px';
    card.style.top = Math.round(top) + 'px';
    card.style.setProperty('--ftip-ax', Math.round(Math.max(14, Math.min(cw - 14, cx - left))) + 'px');
    card.classList.toggle('ftip-below', below);
}

// ── Titoli nativi ────────────────────────────────────────────────────────────
function _stripTitles(tile) {
    for (const el of [tile, ...tile.querySelectorAll('[title]')]) {
        const v = el.getAttribute('title');
        if (v) { _saved.push([el, v]); el.removeAttribute('title'); }
    }
}
function _restoreTitles() {
    for (const [el, v] of _saved) { if (el.isConnected && !el.hasAttribute('title')) el.setAttribute('title', v); }
    _saved = [];
}

// ── Ciclo di vita ────────────────────────────────────────────────────────────
function _hide() {
    clearTimeout(_timer); _timer = 0;
    if (_card && _card.classList.contains('ftip-on')) _lastHideAt = Date.now();
    if (_card) _card.classList.remove('ftip-on');
    _restoreTitles();
    _cur = null;
}

function _show(tile) {
    _timer = 0;
    if (_cur !== tile || !tile.isConnected) return;
    const n = nodeById(tile.dataset.id);
    if (!n) { _hide(); return; }
    const card = _ensureCard();
    const osHtml = _osLogoHtml(_nodeSpecView(n));
    card.innerHTML = floorTipHtml(floorTipModel(_infoOf(n)), !!osHtml);
    if (osHtml) { const slot = card.querySelector('.ftip-os'); if (slot) slot.innerHTML = osHtml; }
    _place(card, tile);
    card.classList.add('ftip-on');
}

// Una tile e' «da raccontare» se e' un apparato (non una stanza) e il puntatore
// non e' sulla porta di un apparato a piu' porte.
function _eligible(tile, target) {
    if (!tile || !tile.dataset || !tile.dataset.id) return false;
    const n = nodeById(tile.dataset.id);
    if (!n) return false;
    const def = TYPES[n.type];
    if (!def || def.isStructural) return false;
    const pc = n.ports !== undefined ? n.ports : (def.ports || 0);
    if (pc > 1 && target.closest('[data-pid]')) return false;
    return true;
}

function _onOver(e) {
    if (e.pointerType === 'touch') return;
    const target = e.target;
    if (!target || !target.closest) return;
    // Trascinando (tasto premuto) o disegnando un cavo la scheda non serve e dà fastidio.
    if (e.buttons || store.linkStart) { if (_cur) _hide(); return; }
    const tile = target.closest('.floor-node');
    const want = _eligible(tile, target) ? tile : null;
    if (want === _cur) return;
    if (_cur) _hide();
    if (!want) return;
    _cur = want;
    _stripTitles(want);
    const chained = Date.now() - _lastHideAt < CHAINED_WINDOW_MS;
    _timer = setTimeout(() => _show(want), chained ? 0 : SHOW_DELAY_MS);
}

// I gestori si agganciano SOLO dove il bersaglio sa riceverli: l'ambiente simulato dei test
// (tools/smoke-dom-stub.js) carica l'app senza finestra vera, e un modulo che alla prima riga
// presume `window.addEventListener` la farebbe cadere intera.
function _on(target, type, fn, opts) {
    if (target && typeof target.addEventListener === 'function') target.addEventListener(type, fn, opts);
}

export function initFloorTip() {
    if (typeof document === 'undefined') return;
    _on(document, 'pointerover', _onOver, true);
    // Qualunque gesto vero la ritira: clic (anche l'inizio di un trascinamento),
    // rotella (la mappa si muove sotto la scheda), tasto, uscita dalla finestra.
    _on(document, 'pointerdown', _hide, true);
    _on(document, 'wheel', _hide, { capture: true, passive: true });
    _on(document, 'keydown', _hide, true);
    _on(typeof window !== 'undefined' ? window : null, 'blur', _hide);
    _on(document.documentElement, 'pointerleave', _hide);
}
initFloorTip();

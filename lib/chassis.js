// ============================================================
// CHASSIS — un telaio MODULARE dichiarato a slot: ogni slot ha una scheda con porte, un supervisor o una lastra cieca. Logica PURA, senza DOM.
// (UMD-lite, browser + Node · puro · vendor-neutral)
//
// Perché esiste: su uno switch modulare (Catalyst 9400, Nexus 9500, Arista 7500R, Juniper QFX10000, Aruba 5400R, Dell C9000…) il telaio NON ha porte
// proprie: le porte stanno sulle schede. Il catalogo dei modelli lo conferma (il Nexus 9508 ha 0 interfacce e 29 vani), e «Applica modello» non
// poteva disegnare niente. Qui la persona DICHIARA cosa c'è in ogni slot (quante porte, di che famiglia) e le porte nascono VERE: stesso id, stessi
// cavi, stesso stato di quelle di un qualunque switch. Niente catalogo di schede: nessun costruttore è nominato in questo file.
//
// IL DATO: `node.chassis = { axis: 'h' | 'v', slots: [ { kind, label, ports, media } ] }`
//   · axis   — come stanno gli slot: 'h' = uno sopra l'altro (le schede sono orizzontali: Catalyst 9400, QFX10016), 'v' = affiancati (schede
//              verticali). Lo dichiara la persona: il catalogo non lo dice, e i costruttori fanno in tutti e due i modi.
//   · kind   — 'card' (porte) · 'supervisor' (può avere porte di uplink) · 'blank' (lastra cieca: niente porte).
//   · label  — il nome libero della scheda («X9400-LC-24XY»), al più 24 caratteri: solo documentazione.
//   · ports  — quante porte ha (0..96); una lastra ne ha sempre 0.
//   · media  — la famiglia delle porte: 'rj45' | 'sfp' | 'qsfp' | '' (documentazione e un segno sul frontale: le porte 'sfp' e 'qsfp' hanno il bordo argento
//              delle porte SFP/uplink di sempre; il resto è LED di sempre).
//
// ⭐ LE PORTE SI NUMERANO DI SEGUITO, nell'ordine degli slot (slot 1 = 1…24, slot 2 = 25…72): `node.ports` è la SOMMA, scritta da chi modifica gli slot,
// così ogni altro punto del prodotto (cavi, stato, Sync, esportazioni) vede un apparato con N porte numerate 1…N, come sempre. Il prezzo: cambiare
// il numero di porte di una scheda fa scorrere le porte degli slot dopo. `affectedRange` dice QUALI porte si muovono o spariscono e `portsInUse`
// quali di esse hanno cavi o dati: chi modifica RIFIUTA se ce ne sono (si scollega prima), invece di spostare un cavo su una porta sbagliata.
//
// ⚠️ Questo file decide solo il dato. Cosa c'è in uno slot è sempre dichiarato (paletto ② no-invenzioni).
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_SLOTS = 16;            // i telai veri arrivano a 16 slot (QFX10016, Nexus 9516)
  const MAX_SLOT_PORTS = 96;       // lo stesso tetto del «Numero porte» di un apparato
  const MIN_CHASSIS_U = 2;         // una scheda è alta 40,6 mm: in un 1U (39,85 mm utili) non ci sta
  const SLOT_KINDS = Object.freeze(['card', 'supervisor', 'blank']);
  const MEDIA = Object.freeze(['rj45', 'sfp', 'qsfp']);
  const AXES = Object.freeze(['h', 'v']);
  const CHASSIS_TYPES = Object.freeze(['switch', 'router', 'firewall']);   // gli apparati di rete: gli altri non hanno schede con porte di rete

  const _s = (v) => String(v == null ? '' : v).trim();
  const _int = (v, lo, hi) => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : lo; };

  /** Gli slot dichiarati, puliti: `null` se non c'è un telaio (nessuno slot). Un tipo ignoto di slot diventa lastra (non si inventano porte). */
  function normalizeChassis(node) {
    const raw = node && typeof node === 'object' ? node.chassis : null;
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.slots)) return null;
    const slots = [];
    for (const s of raw.slots.slice(0, MAX_SLOTS)) {
      if (!s || typeof s !== 'object') continue;
      const kind = SLOT_KINDS.indexOf(s.kind) >= 0 ? s.kind : 'blank';
      slots.push({
        kind,
        label: _s(s.label).slice(0, 24),
        ports: kind === 'blank' ? 0 : _int(s.ports, 0, MAX_SLOT_PORTS),
        media: kind === 'blank' ? '' : (MEDIA.indexOf(s.media) >= 0 ? s.media : ''),
      });
    }
    if (!slots.length) return null;
    return { axis: AXES.indexOf(raw.axis) >= 0 ? raw.axis : 'h', slots };
  }

  /** Quante porte ha il telaio in tutto (la somma di quelle degli slot). */
  function chassisPortTotal(ch) {
    return ch && Array.isArray(ch.slots) ? ch.slots.reduce((t, s) => t + (s.ports || 0), 0) : 0;
  }

  /** Dove cadono le porte di ogni slot: `first`/`last` (numeri di porta, da 1), `count`, `offset` (porte negli slot prima). Slot senza porte: first = last + 1. */
  function slotRanges(ch) {
    const out = [];
    let offset = 0;
    for (const s of (ch && ch.slots) || []) {
      const count = s.ports || 0;
      out.push({ offset, count, first: offset + 1, last: offset + count });
      offset += count;
    }
    return out;
  }

  /** A quale slot appartiene la porta numero `n` (da 1) e quale è, dentro lo slot: { slot (da 1), port (da 1) }; null se non esiste. */
  function locatePort(ch, n) {
    const num = Number(n);
    if (!Number.isInteger(num) || num < 1) return null;
    const ranges = slotRanges(ch);
    for (let i = 0; i < ranges.length; i++) if (num >= ranges[i].first && num <= ranges[i].last) return { slot: i + 1, port: num - ranges[i].offset };
    return null;
  }

  /**
   * Come stanno le porte DENTRO la scheda sul frontale.
   *   · 'h' (schede orizzontali, larghe): una sola griglia a 2 righe, dispari sopra e pari sotto (come un qualunque switch del rack): 1 sopra 2, 3 sopra 4…
   *   · 'v' (schede verticali, alte): a COPPIE per riga (dispari a sinistra, pari a destra, dall'alto), cioè la stessa griglia ruotata; se non basta
   *     l'altezza le coppie si dividono in blocchi (banchi) affiancati e BILANCIATI (48 → 24 + 24), mai colonne a righe intere di 3 o 4 porte.
   * I numeri sotto i LED si leggono fino a 48 porte per scheda (24 colonne a due righe · 3 banchi); oltre non ci stanno più (`dense`): restano nel suggerimento.
   * @returns {{dense:boolean, banks:number[]}} `banks` = quante porte in ogni banco, nell'ordine; la loro somma è `count`
   */
  function portLayout(axis, count) {
    const n = _int(count, 0, MAX_SLOT_PORTS);
    const dense = n > 48;
    if (axis !== 'v') return { dense, banks: n ? [n] : [] };
    const rows = dense ? 16 : 10;                                  // quante coppie in un banco (con i numeri · senza)
    const nBanks = Math.max(1, Math.ceil(n / (2 * rows)));
    const per = Math.ceil(Math.ceil(n / nBanks) / 2) * 2;          // pari: la coppia dispari/pari non si spezza fra due banchi
    const banks = [];
    for (let left = n; left > 0; left -= per) banks.push(Math.min(per, left));
    return { dense, banks };
  }

  /** La famiglia delle porte dello slot che contiene la porta `n` ('rj45' | 'sfp' | 'qsfp' | ''); '' se la porta non esiste. */
  function portMedia(ch, n) {
    const at = locatePort(ch, n);
    return at && ch.slots[at.slot - 1] ? ch.slots[at.slot - 1].media || '' : '';
  }

  /** Compare la sezione degli slot? Sì se il telaio c'è già (i dati dichiarati non spariscono mai), o se è un apparato di rete alto almeno 2U. */
  function chassisSectionVisible(node, sizeU, hasChassis) {
    if (hasChassis) return true;
    if (!node || CHASSIS_TYPES.indexOf(node.type) < 0 || !node.rackId) return false;
    return Number.isFinite(sizeU) && sizeU >= MIN_CHASSIS_U;
  }

  /**
   * Le porte (numeri di prima della modifica) che si MUOVONO o SPARISCONO con una modifica agli slot; null se non cambia niente per nessuna.
   *   · { type: 'ports', index, ports } — lo slot `index` passa a `ports` porte: le sue prime min(vecchie, nuove) restano, le altre e tutte quelle degli slot dopo cambiano;
   *   · { type: 'remove', index }      — lo slot sparisce con le sue porte e quelle dopo scorrono.
   * @returns {{from:number,to:number}|null}  tratto inclusivo, in numeri di porta
   */
  function affectedRange(ch, op) {
    const slots = (ch && ch.slots) || [];
    if (!op || !slots[op.index]) return null;
    const ranges = slotRanges(ch), total = chassisPortTotal(ch), r = ranges[op.index];
    let from;
    if (op.type === 'ports') {
      const next = _int(op.ports, 0, MAX_SLOT_PORTS);
      if (next === r.count) return null;
      from = r.offset + Math.min(r.count, next) + 1;
    } else if (op.type === 'remove') {
      if (r.count === 0) return null;
      from = r.offset + 1;
    } else return null;
    return from <= total ? { from, to: total } : null;
  }

  /**
   * Fra le porte `range` di `nodeId`, quelle IN USO: con un cavo (`links[].src|dst`) o con dati scritti (`ports[pid]`).
   * @returns {number[]} i numeri di porta, in ordine
   */
  function portsInUse(nodeId, range, links, ports) {
    if (!range) return [];
    const wanted = new Set();
    for (let n = range.from; n <= range.to; n++) wanted.add(nodeId + '-' + n);
    const used = new Set();
    for (const l of Array.isArray(links) ? links : []) {
      if (!l) continue;
      for (const end of ['src', 'dst']) if (l[end] && wanted.has(String(l[end]))) used.add(String(l[end]));
    }
    const map = ports && typeof ports === 'object' ? ports : {};
    for (const pid of wanted) if (map[pid] && typeof map[pid] === 'object' && Object.keys(map[pid]).length) used.add(pid);
    return [...used].map((pid) => Number(pid.slice(String(nodeId).length + 1))).sort((a, b) => a - b);
  }

  return {
    MAX_SLOTS, MAX_SLOT_PORTS, MIN_CHASSIS_U, SLOT_KINDS, MEDIA, AXES, CHASSIS_TYPES,
    normalizeChassis, chassisPortTotal, slotRanges, locatePort, portMedia, portLayout, chassisSectionVisible, affectedRange, portsInUse,
  };
});

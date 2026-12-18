// ============================================================
// POWER-OUTLET — il TIPO di una presa (di un PDU o di un UPS) e il suo disegno. Logica PURA, senza DOM.
//
// Il fratello di `power-connector.js` (che disegna gli INGRESSI, cioè le spine nel retro degli apparati): qui le
// PRESE, cioè i fori. Stesso stile e stesse classi (`pc-body` involucro · `pc-hole` cavità e fori). Disegni nostri.
// Le chiavi sono quelle di NetBox, così un tipo importato si riconosce senza traduzioni; `iec-60320-c13-c19`
// (la presa combinata) è nostra: NetBox non l'ha.
//
// ⚠️ Il tipo è sempre DICHIARATO (o importato): senza, la presa resta anonima. Non si indovina.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const dot = (cx, cy, r) => '<circle class="pc-hole" cx="' + cx + '" cy="' + cy + '" r="' + r + '"/>';
  const slit = (x, y, w, h) => '<rect class="pc-hole" x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx=".5"/>';
  const box = (w, h) => '<rect class="pc-body" x=".5" y=".5" width="' + (w - 1) + '" height="' + (h - 1) + '" rx="2"/>';
  const round = '<circle class="pc-body" cx="12" cy="12" r="11.5"/>';
  const iec = (w, h, cut) => '<path class="pc-body" d="M.5 ' + cut + 'L' + cut + ' .5H' + (w - cut) + 'L' + (w - .5) + ' ' + cut + 'V' + (h - .5) + 'H.5Z"/>';

  // Le feritoie curve delle prese a baionetta: un settore di corona intorno al centro, fra due angoli (0 = destra, 90 = sotto).
  const arc = (a0, a1) => {
    const p = (a, r) => (12 + r * Math.cos(a * Math.PI / 180)).toFixed(1) + ' ' + (12 + r * Math.sin(a * Math.PI / 180)).toFixed(1);
    return '<path class="pc-hole" d="M' + p(a0, 8.6) + 'A8.6 8.6 0 0 1 ' + p(a1, 8.6) + 'L' + p(a1, 5.4) + 'A5.4 5.4 0 0 0 ' + p(a0, 5.4) + 'Z"/>';
  };
  // 125 V (L5): terra in alto. 250 V (L6): terra in basso. 20 A col dentino, 30 A col perno al centro.
  const l5 = arc(20, 70) + arc(110, 160) + arc(245, 295);
  const l6 = arc(335, 25) + arc(155, 205) + arc(65, 115);

  const DRAWINGS = {
    'iec-60320-c13': [28, 20, iec(28, 20, 7) + slit(6, 8, 2.4, 7) + slit(12.8, 5, 2.4, 7) + slit(19.6, 8, 2.4, 7)],
    'iec-60320-c19': [32, 24, box(32, 24) + slit(5, 11, 7, 2.8) + slit(20, 11, 7, 2.8) + slit(12.5, 5, 7, 2.8)],
    'iec-60320-c13-c19': [32, 24, iec(32, 24, 7) + slit(6, 10, 2.6, 8) + slit(14.7, 6, 2.6, 8) + slit(23.4, 10, 2.6, 8) + slit(12, 18, 8, 2)],
    'eaton-c39': [32, 24, iec(32, 24, 7) + slit(6, 8, 2.6, 9) + slit(23.4, 8, 2.6, 9) + slit(11, 5, 10, 2.6) + slit(14.7, 11, 2.6, 9)],
    'hdot-cx': [32, 24, box(32, 24) + slit(5, 7, 2.6, 10) + slit(24.4, 7, 2.6, 10) + slit(12, 5, 8, 2.6) + slit(12, 16.4, 8, 2.6)],
    'ita-f': [24, 24, round + dot(7, 12, 2.2) + dot(17, 12, 2.2) + slit(10, 1.5, 4, 2.5) + slit(10, 20, 4, 2.5)],
    'ita-l': [24, 24, round + dot(5.5, 12, 1.9) + dot(12, 12, 1.9) + dot(18.5, 12, 1.9)],
    'ita-multistandard': [24, 24, round + slit(4, 10, 4, 4) + slit(10, 10, 4, 4) + slit(16, 10, 4, 4) + slit(10, 1.5, 4, 2.5) + slit(10, 20, 4, 2.5)],
    'ita-e': [24, 24, round + dot(7, 13, 2.2) + dot(17, 13, 2.2) + '<circle class="pc-pin" cx="12" cy="5" r="2.2"/>'],
    'ita-j': [24, 24, round + dot(6.5, 12, 1.9) + dot(17.5, 12, 1.9) + dot(12, 15.5, 1.9)],
    'ita-g': [24, 24, box(24, 24) + slit(10.4, 3.5, 3.2, 6.5) + slit(3.5, 15, 6.5, 3.2) + slit(14, 15, 6.5, 3.2)],
    'nema-5-15r': [24, 24, round + slit(6, 7, 2, 7) + slit(16, 7, 2, 7) + dot(12, 17.5, 2.2)],
    'nema-5-20r': [24, 24, round + slit(6, 7, 2, 7) + slit(16, 7, 2, 7) + slit(14, 9.5, 6, 2) + dot(12, 17.5, 2.2)],
    'nema-l5-20r': [24, 24, round + l5 + slit(11, 6.2, 2, 3.4)],
    'nema-l5-30r': [24, 24, round + l5 + dot(12, 12, 2.2)],
    'nema-l6-20r': [24, 24, round + l6 + slit(11, 14.4, 2, 3.4)],
    'nema-l6-30r': [24, 24, round + l6 + dot(12, 12, 2.2)],
  };
  const OUTLET_TYPES = Object.freeze(Object.keys(DRAWINGS));

  /** Il tipo che vale per una presa: quello scritto dalla persona, o quello importato. Può essere fuori elenco. */
  function outletType(outlet) {
    const o = outlet && typeof outlet === 'object' ? outlet : {};
    const raw = o.typeOvr || o.type || '';
    const s = typeof raw === 'object' ? String(raw.value || '') : String(raw);
    return s.trim().toLowerCase();
  }

  /** Il disegno di una presa; stringa vuota per un tipo non indicato o che non si sa disegnare. */
  function powerOutletSvg(type) {
    const d = Object.prototype.hasOwnProperty.call(DRAWINGS, type) ? DRAWINGS[type] : null;
    return d ? '<svg class="pc-svg po-svg" viewBox="0 0 ' + d[0] + ' ' + d[1] + '" aria-hidden="true" focusable="false">' + d[2] + '</svg>' : '';
  }

  /** Le prese da `from` a `to` (numeri come li legge la persona, da 1), dentro 1..count; vuoto se l'intervallo non ha senso. */
  function outletRange(from, to, count) {
    // Un estremo lasciato vuoto (Number('') = 0) NON apre l'intervallo fino a 1: «da 5» senza «a» e' la presa 5, non le prese 1-5.
    let f = Number(from) || 0, t = Number(to) || 0;
    if (!f && !t) return [];
    if (!f) f = t;
    if (!t) t = f;
    const a = Math.max(1, Math.min(f, t));
    const b = Math.min(count, Math.max(f, t));
    const out = [];
    for (let i = a; i <= b; i++) out.push(i - 1);
    return out;
  }

  /** Quanto e' grande il disegno di un tipo: le proporzioni per la tessera della libreria. */
  function outletDrawingSize(type) {
    const d = Object.prototype.hasOwnProperty.call(DRAWINGS, type) ? DRAWINGS[type] : null;
    return d ? { w: d[0], h: d[1] } : { w: 24, h: 24 };
  }

  // ── SPOSTARE, AGGIUNGERE, TOGLIERE ──────────────────────────────────────────
  // Una presa porta con se' il suo cavo, il suo tipo e il suo gruppo: si sposta l'OGGETTO. Il numero e' il posto che occupa;
  // cambiano nome solo le prese col nome automatico (`P3`), quelle col nome scritto lo tengono.
  const AUTO_NAME = /^P\d+$/;
  const _renumber = (list) => { list.forEach((o, i) => { if (AUTO_NAME.test(String(o.name || ''))) o.name = 'P' + (i + 1); }); return list; };
  const _clamp = (n, max) => Math.max(0, Math.min(max, Math.floor(Number(n) || 0)));

  /** La lista lunga quanto le prese: quelle documentate sono GLI STESSI oggetti, le altre nascono col nome automatico. */
  function fullOutletList(source, count) {
    const s = Array.isArray(source) ? source : [];
    return Array.from({ length: Math.max(0, count) }, (_, i) => (s[i] && typeof s[i] === 'object' ? s[i] : { name: 'P' + (i + 1) }));
  }

  /** La presa `from` va nel punto `at` (fra 0 e lunghezza, «prima della presa at»). `null` = resta dov'e'. */
  function moveOutlet(list, from, at) {
    if (!(from >= 0 && from < list.length)) return null;
    const dest = _clamp(at, list.length);
    const to = dest > from ? dest - 1 : dest;
    if (to === from) return null;
    const out = list.slice();
    const [o] = out.splice(from, 1);
    out.splice(to, 0, o);
    return _renumber(out);
  }

  function insertOutlet(list, at, type) {
    const o = { name: 'P0' };
    if (OUTLET_TYPES.includes(type)) o.typeOvr = type;   // scelto a mano dalla persona
    const out = list.slice();
    out.splice(_clamp(at, list.length), 0, o);
    return _renumber(out);
  }

  /** Il tipo `type` va SULLA presa `index` (una tessera rilasciata dentro una casella): la presa resta, col suo nome, il suo cavo e il suo gruppo. `null` = niente da fare. */
  function setOutletType(list, index, type) {
    if (!(index >= 0 && index < list.length) || !OUTLET_TYPES.includes(type)) return null;
    if (list[index].typeOvr === type) return null;
    const out = list.slice();
    out[index].typeOvr = type;   // lo STESSO oggetto: la presa scelta resta scelta
    return out;
  }

  /** Due prese si scambiano il posto (una presa rilasciata dentro la casella di un'altra). `null` = niente da fare. */
  function swapOutlets(list, a, b) {
    if (a === b || !(a >= 0 && a < list.length) || !(b >= 0 && b < list.length)) return null;
    const out = list.slice();
    [out[a], out[b]] = [out[b], out[a]];
    return _renumber(out);
  }

  /** La casella sotto il puntatore (indice), o -1 se e' nello spazio fra le caselle o fuori. `pad` = tolleranza in px. */
  function outletIndexAt(rects, x, y, pad) {
    const p = pad == null ? 1 : pad;
    const list = rects || [];
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (x >= r.left - p && x <= r.right + p && y >= r.top - p && y <= r.bottom + p) return i;
    }
    return -1;
  }

  function removeOutlet(list, index) {
    if (!(index >= 0 && index < list.length)) return null;
    const out = list.slice();
    out.splice(index, 1);
    return _renumber(out);
  }

  /** Dove cadrebbe una presa rilasciata in (x, y): il posto prima o dopo la casella piu' vicina. `rects` = le caselle nell'ordine. */
  function insertionIndex(rects, x, y) {
    let best = -1, bestD = Infinity, after = false;
    (rects || []).forEach((r, i) => {
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const d = Math.abs(x - cx) + 4 * Math.abs(y - cy);   // prima la riga, poi la colonna
      if (d < bestD) { best = i; bestD = d; after = x > cx; }
    });
    return best < 0 ? 0 : best + (after ? 1 : 0);
  }

  return { OUTLET_TYPES, outletType, powerOutletSvg, outletRange, outletDrawingSize, fullOutletList, moveOutlet, insertOutlet, setOutletType, swapOutlets, outletIndexAt, removeOutlet, insertionIndex };
});

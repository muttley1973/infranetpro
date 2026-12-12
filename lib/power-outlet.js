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

  const DRAWINGS = {
    'iec-60320-c13': [28, 20, iec(28, 20, 7) + slit(6, 8, 2.4, 7) + slit(12.8, 5, 2.4, 7) + slit(19.6, 8, 2.4, 7)],
    'iec-60320-c19': [32, 24, box(32, 24) + slit(5, 11, 7, 2.8) + slit(20, 11, 7, 2.8) + slit(12.5, 5, 7, 2.8)],
    'iec-60320-c13-c19': [32, 24, iec(32, 24, 7) + slit(6, 10, 2.6, 8) + slit(14.7, 6, 2.6, 8) + slit(23.4, 10, 2.6, 8) + slit(12, 18, 8, 2)],
    'ita-f': [24, 24, round + dot(7, 12, 2.2) + dot(17, 12, 2.2) + slit(10, 1.5, 4, 2.5) + slit(10, 20, 4, 2.5)],
    'ita-l': [24, 24, round + dot(5.5, 12, 1.9) + dot(12, 12, 1.9) + dot(18.5, 12, 1.9)],
    'ita-multistandard': [24, 24, round + slit(4, 10, 4, 4) + slit(10, 10, 4, 4) + slit(16, 10, 4, 4) + slit(10, 1.5, 4, 2.5) + slit(10, 20, 4, 2.5)],
    'ita-e': [24, 24, round + dot(7, 13, 2.2) + dot(17, 13, 2.2) + '<circle class="pc-pin" cx="12" cy="5" r="2.2"/>'],
    'ita-j': [24, 24, round + dot(6.5, 12, 1.9) + dot(17.5, 12, 1.9) + dot(12, 15.5, 1.9)],
    'ita-g': [24, 24, box(24, 24) + slit(10.4, 3.5, 3.2, 6.5) + slit(3.5, 15, 6.5, 3.2) + slit(14, 15, 6.5, 3.2)],
    'nema-5-15r': [24, 24, round + slit(6, 7, 2, 7) + slit(16, 7, 2, 7) + dot(12, 17.5, 2.2)],
    'nema-5-20r': [24, 24, round + slit(6, 7, 2, 7) + slit(16, 7, 2, 7) + slit(14, 9.5, 6, 2) + dot(12, 17.5, 2.2)],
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

  return { OUTLET_TYPES, outletType, powerOutletSvg, outletRange };
});

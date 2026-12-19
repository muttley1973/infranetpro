// ============================================================
// CSV-SAFE — una cella che il foglio di calcolo non esegue
// ============================================================
// Excel e LibreOffice leggono come FORMULA un testo che comincia per = + - @ (o tab/a capo): un nome di apparato «=cmd|…» in un CSV
// aperto col foglio di calcolo diventa codice. Si premette un apice. I numeri veri («-5», «+3.2») restano numeri.
// Vale per i CSV da LEGGERE (inventario, cavi, giornale): quelli che alimentano un playbook restano byte per byte.
// UMD-lite come le altre lib pure.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function csvSafe(v) {
    const s = String(v == null ? '' : v);
    // «-> SRV-01» (le etichette dei cavi) resta com'e': «->» non e' l'inizio di una formula, e l'apice si stamperebbe sull'etichetta
    return (/^[=+\-@\t\r]/.test(s) && !/^->/.test(s) && !/^[+-]?\d+([.,]\d+)?$/.test(s)) ? "'" + s : s;
  }
  return { csvSafe };
});

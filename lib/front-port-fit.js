// ============================================================
// FRONT-PORT-FIT — quanto grande puo' essere la porta del frontale in un apparato senza uscirne. Logica PURA, senza DOM.
// (UMD-lite, browser + Node · vendor-neutral)
//
// La porta non ha piu' una dimensione per classe di apparato (7 px nei 2U, 5 nei 1U): prende la PIU' GRANDE che ci sta, dato il numero di
// porte per fila e lo spazio che i blocchi SFP e MGMT portano via. Il calcolo vero lo fa il CSS (`.fit-ports`, in 04-floor-rack.css, con le
// container query: cella = (larghezza del frontale − blocchi laterali − margine − spazi) / porte per fila, tenuta fra un minimo e un massimo),
// cosi' regge anche se la larghezza del rack cambia. Questa lib dice al CSS i TRE numeri che da solo non puo' sapere:
//   · per   — porte per fila (la fila piu' lunga: le SFP e la MGMT stanno nei loro blocchi, non qui);
//   · side  — la larghezza (px) dei blocchi laterali: gli SFP (una colonna ogni due porte; i gruppi si distanziano; l'«ultra denso» ha celle
//             piu' strette) e la MGMT. E' un MAGGIORANTE, tarato su una griglia di 312 configurazioni misurate nel browser (test/e2e/port-size-fit):
//             un blocco laterale piu' largo del vero toglie al piu' un pixel alla porta; uno piu' stretto la farebbe uscire;
//   · cap   — la cella massima, LA STESSA per ogni apparato: la porta non cambia misura fra un 1U e un 2U (un apparato con poche porte non ha
//             la porta piu' piccola di uno con molte). La fissa l'altezza del 1U (LED + numero a 3 px + spazi, su due file): 8 px di LED.
//             Solo gli apparati DENSI la scalano, e solo finche' non ci stanno.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MIN_CELL = 5;          // la cella piu' piccola (LED 4 px): sotto non si va, se non ci sta si dice (sfora)
  const CAP_CELL = 9;          // LED 8 px: quanto ne sta in un 1U (numero di porta a 3 px); lo stesso in ogni apparato
  const PAD = 14;              // margine di sicurezza in larghezza, px (lo scarto dei blocchi spostati e dei bordi)

  /** La larghezza dei blocchi laterali (SFP + MGMT), in px: un maggiorante. `groups` = le porte di ogni blocco SFP, es. [4] o [4, 2]. */
  function frontPortSideWidth(groups, mgmtCount, ultraDense) {
    const g = (Array.isArray(groups) ? groups : []).map(function (n) { return Math.max(0, Math.floor(Number(n) || 0)); }).filter(function (n) { return n > 0; });
    let w = 0;
    if (g.length) {
      const cols = g.reduce(function (a, n) { return a + Math.ceil(n / 2); }, 0);   // due righe di SFP: una colonna ogni due porte
      w += ultraDense ? 11 + 6 * cols + 5 * (g.length - 1) : 11 + 10 * cols + 5 * (g.length - 1);
    }
    const mg = Math.max(0, Math.floor(Number(mgmtCount) || 0));
    if (mg > 0) w += 14 + 9 * (Math.ceil(mg / 2) - 1);   // una colonna ogni due porte MGMT, larghe quanto una RJ-45
    return w;
  }

  /** Cosa dire al CSS: { per, side, cap, gap, minCell, pad }. `rowLen` = porte della fila piu' lunga (`sizeU` si accetta ma non conta: la misura e' la stessa ovunque). */
  function frontPortFit(opts) {
    const o = opts || {};
    const per = Math.max(1, Math.floor(Number(o.rowLen) || 1));
    return {
      per: per,
      side: frontPortSideWidth(o.sfpGroups, o.mgmtCount, !!o.ultraDense),
      cap: CAP_CELL,
      gap: per > 16 ? 1 : 2,        // lo stesso `breathGap` del renderer
      minCell: MIN_CELL,
      pad: PAD,
    };
  }

  /** La cella (px) che il CSS calcolera' con questi numeri, data la larghezza utile `availW` del frontale: per i test e per chi vuole prevedere. */
  function frontPortCell(fit, availW) {
    const raw = (availW - fit.side - fit.pad - (fit.per - 1) * fit.gap) / fit.per;
    return Math.max(fit.minCell, Math.min(fit.cap, Math.floor(raw)));
  }

  return { frontPortSideWidth, frontPortFit, frontPortCell, FRONT_PORT_MIN_CELL: MIN_CELL };
});

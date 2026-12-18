// ============================================================
// POWER-CONNECTOR — il DISEGNO di un ingresso di alimentazione (vista dal retro dell'apparato) e dove sta. Logica PURA.
//
// Due cose, tutte senza DOM:
//   · `powerConnectorSvg(tipo)` — la sagoma del connettore in SVG, uno per voce del vocabolario di `power-inlets.js`
//     (C14, C20, C6, C8, spine NEMA, morsetti DC…). Sono disegni nostri, stilizzati ma riconoscibili, NON foto né file di
//     terzi (una ricerca, il 07/12/2026, non ha trovato un set vettoriale libero e coerente: solo foto raster con licenza
//     CC BY-SA e disegni dei costruttori); il colore lo mette il CSS (`.pc-body`, `.pc-pin`, …), così lo stato e la selezione
//     si cambiano senza toccare il disegno. Un tipo non indicato o sconosciuto ha una sagoma NEUTRA tratteggiata: non si
//     indovina che cosa c'è montato.
//   · la POSIZIONE: dove la persona ha messo l'ingresso sul retro dell'apparato, come frazione (0..1) della scatola, misurata
//     sul CENTRO del connettore. Non indicata = disposizione di partenza (da destra, a mezz'altezza: dove stanno gli
//     alimentatori di un server). Una frazione e non dei pixel perché il retro si ridisegna a ogni scala del rack.
//
// ⭐ LA SCALA È QUELLA VERA. Ogni disegno è in MILLIMETRI (il `viewBox` è la misura reale dell'ingombro: 28 × 20 mm per un C14),
// e chi disegna lo porta a pixel con la stessa scala del rack (1U = 44,45 mm = l'altezza di una U in pixel). Cosi' un C14 sta in
// un 1U come nella realtà: meno di metà dell'altezza. Le misure vengono dalle tavole di montaggio dei costruttori (le dime di
// foratura dei connettori a scatto: C14 ~27,4–28,8 × 19,4–19,8 mm, C20 ~31,9–33 × 23,9–25 mm, C6 ~27,5 × 20 mm, C8 ~19–20 ×
// 11 mm); per le spine NEMA, i morsetti e il pressacavo sono ordini di grandezza (un pressacavo M20 ha il dado da 24 mm).
// Le lame sono disegnate un po' più spesse del vero (1,6 mm invece di 0,8) altrimenti a questa scala non si vedrebbero.
//
// Condivisa browser + test (UMD-lite). Chi disegna e chi trascina sta in src/app-rear-view.js.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Il centro di un connettore non esce da qui: resta tutto dentro la scatola anche a 1U (29 px) col connettore più alto.
  const INLET_X_RANGE = Object.freeze([0.06, 0.94]);
  const INLET_Y_RANGE = Object.freeze([0.22, 0.78]);
  const DEFAULT_INLET_STEP = 0.15;      // distanza fra due ingressi di partenza, in frazione di larghezza
  // Un alimentatore a MODULO (73,5 mm) è molto più largo di un connettore: limiti larghi (il disegno intero lo tiene dentro `clampItemPos`
  // di rear-items.js, che conosce la misura) e partenza più spaziata, così due moduli non si sovrappongono (0,17 × 480 mm = 82 mm).
  const LOOSE_RANGE = Object.freeze([0.02, 0.98]);
  const DEFAULT_MODULE_X = 0.86, DEFAULT_MODULE_STEP = 0.17;
  const RACK_UNIT_MM = 44.45;           // 1U: da qui la scala (pixel per millimetro) = altezza di una U in pixel / 44,45

  const _isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  /** @param {number} v @param {readonly number[]} range */
  const _clamp = (v, [lo, hi]) => Math.min(hi, Math.max(lo, v));
  const _round3 = (v) => Math.round(v * 1000) / 1000;

  /** Una posizione tenuta nei limiti e a tre decimali; null se non sono due numeri. */
  function clampInletPos(x, y) {
    if (!_isNum(x) || !_isNum(y)) return null;
    return { x: _round3(_clamp(x, INLET_X_RANGE)), y: _round3(_clamp(y, INLET_Y_RANGE)) };
  }

  /** Come `clampInletPos`, ma con i limiti larghi dei MODULI: il disegno intero lo tiene dentro chi conosce la misura. */
  function clampLoosePos(x, y) {
    if (!_isNum(x) || !_isNum(y)) return null;
    return { x: _round3(_clamp(x, LOOSE_RANGE)), y: _round3(_clamp(y, LOOSE_RANGE)) };
  }

  /** Dove sta un alimentatore a modulo `index` finché la persona non lo sposta: da destra, spaziato per la sua larghezza. */
  function defaultModuleInletPos(index) {
    const i = Number.isInteger(index) && index > 0 ? index : 0;
    return clampLoosePos(DEFAULT_MODULE_X - i * DEFAULT_MODULE_STEP, 0.5);
  }

  /** Dove sta l'ingresso `index` finché la persona non lo sposta: da destra, uno accanto all'altro, a mezz'altezza. */
  function defaultInletPos(index) {
    const i = Number.isInteger(index) && index > 0 ? index : 0;
    return clampInletPos(0.9 - i * DEFAULT_INLET_STEP, 0.5);
  }

  /** La posizione di un ingresso: quella scritta (rimessa nei limiti) o quella di partenza. */
  function inletPos(inlet, index) {
    const mod = !!inlet && typeof inlet === 'object' && inlet.module === true;   // un alimentatore a modulo ha limiti e partenza suoi
    const own = inlet && typeof inlet === 'object' ? (mod ? clampLoosePos(inlet.x, inlet.y) : clampInletPos(inlet.x, inlet.y)) : null;
    return own || (mod ? defaultModuleInletPos(index) : defaultInletPos(index));
  }

  /** Pixel per millimetro, data l'altezza di una U in pixel: la scala del rack. */
  function pixelsPerMm(rackUnitPx) {
    return _isNum(rackUnitPx) && rackUnitPx > 0 ? rackUnitPx / RACK_UNIT_MM : 0;
  }

  // ── I disegni ──────────────────────────────────────────────
  // Ogni sagoma è una stringa fissa (nessun dato dell'utente ci entra), in millimetri: corpo, lame/fori, e basta. Le classi:
  //   pc-body  l'involucro (riempimento scuro, contorno chiaro) · pc-fill  lo stesso riempimento SENZA contorno, per
  //   nascondere le cuciture fra forme sovrapposte · pc-hole  la cavità (più scura) · pc-pin  lame e fori · pc-hot  la tacca
  //   dei connettori «caldi» (C16, C22) · pc-pos / pc-neg  i morsetti DC · pc-slot  la fessura di un morsetto.
  const DRAWINGS = [];
  const wrap = (key, cls, w, h, inner) => {
    DRAWINGS.push([key, { w, h, svg: '<svg class="pc-svg pc-' + cls + '" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true" focusable="false">' + inner + '</svg>' }]);
  };
  const blade = (x, y, w, h) => '<rect class="pc-pin" x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx=".4"/>';
  const dot = (cx, cy, r, cls) => '<circle class="' + (cls || 'pc-pin') + '" cx="' + cx + '" cy="' + cy + '" r="' + r + '"/>';
  const path = (cls, d) => '<path class="' + cls + '" d="' + d + '"/>';

  // IEC 60320 a tre lame: lato piatto in alto, spigoli in basso smussati (la chiave che impedisce di inserirlo al contrario).
  // C14 / C16: 28 × 20 mm. C20 / C22: 32,5 × 24,5 mm. I «caldi» (C16, C22) hanno in più le tacche laterali.
  const _c14 = (hot) => path('pc-body', 'M.5 .5H27.5V12L22.5 19.5H5.5L.5 12Z')
    + blade(6.2, 5, 1.6, 7) + blade(13.2, 3.5, 1.6, 8.5) + blade(20.2, 5, 1.6, 7)
    + (hot ? '<rect class="pc-hot" x=".5" y="6.5" width="2.4" height="3"/><rect class="pc-hot" x="25.1" y="6.5" width="2.4" height="3"/>' : '');
  wrap('iec-60320-c14', 'c14', 28, 20, _c14(false));
  wrap('iec-60320-c16', 'c16', 28, 20, _c14(true));
  const _c20 = (hot) => path('pc-body', 'M.5 .5H32V15L26.5 24H6L.5 15Z')
    + blade(7.4, 6, 2.2, 9.5) + blade(15.1, 4, 2.2, 10.5) + blade(22.8, 6, 2.2, 9.5)
    + (hot ? '<rect class="pc-hot" x=".5" y="8" width="2.8" height="3.4"/><rect class="pc-hot" x="29.2" y="8" width="2.8" height="3.4"/>' : '');
  wrap('iec-60320-c20', 'c20', 32.5, 24.5, _c20(false));
  wrap('iec-60320-c22', 'c22', 32.5, 24.5, _c20(true));
  // C6: il modulo a scatto 27,5 × 20 mm con la cavità a «testa di topolino» (due orecchie e il viso), una lama in ognuna.
  wrap('iec-60320-c6', 'c6', 27.5, 20,
    '<rect class="pc-body" x=".5" y=".5" width="26.5" height="19" rx="2"/>'
    + dot(8.6, 7.4, 4.3, 'pc-hole') + dot(18.9, 7.4, 4.3, 'pc-hole') + dot(13.75, 12, 5.4, 'pc-hole')
    + blade(7.8, 5, 1.6, 4.6) + blade(18.1, 5, 1.6, 4.6) + blade(12.95, 9.6, 1.6, 5));
  // C8: l'«otto», 20 × 11 mm, due fori tondi.
  wrap('iec-60320-c8', 'c8', 20, 11,
    dot(5.7, 5.5, 5.2, 'pc-body') + dot(14.3, 5.5, 5.2, 'pc-body') + '<rect class="pc-fill" x="5.7" y=".9" width="8.6" height="9.2"/>'
    + dot(5.7, 5.5, 1.3) + dot(14.3, 5.5, 1.3));
  // Spine NEMA (corpo ~36 × 28 mm): due lame a 12,7 mm l'una dall'altra e il polo di terra tondo; la 5-20P ha una lama a T
  // (quella del neutro, orizzontale).
  const _nema = (twenty) => '<ellipse class="pc-body" cx="18" cy="14" rx="17.5" ry="13.5"/>'
    + blade(10.85, 5.5, 1.6, 8) + (twenty ? blade(21.5, 9, 8, 1.6) : blade(23.55, 5.5, 1.6, 8)) + dot(18, 20.5, 2.4);
  wrap('nema-5-15p', 'nema-5-15p', 36, 28, _nema(false));
  wrap('nema-5-20p', 'nema-5-20p', 36, 28, _nema(true));
  // Spine a BLOCCAGGIO NEMA L6 (208/230 V): corpo tondo, due lame ricurve inclinate (nella L6-30P sono più grandi e a uncino) e il polo di terra.
  const _l6 = (big) => '<ellipse class="pc-body" cx="' + (big ? 20 : 18) + '" cy="' + (big ? 15.5 : 14) + '" rx="' + (big ? 19.5 : 17.5) + '" ry="' + (big ? 14.5 : 13.5) + '"/>'
    + '<rect class="pc-pin" x="' + (big ? 8 : 8.4) + '" y="' + (big ? 9 : 8) + '" width="' + (big ? 10 : 8.6) + '" height="1.8" rx=".4" transform="rotate(-24 ' + (big ? 13 : 12.7) + ' ' + (big ? 10 : 9) + ')"/>'
    + '<rect class="pc-pin" x="' + (big ? 22 : 19) + '" y="' + (big ? 9 : 8) + '" width="' + (big ? 10 : 8.6) + '" height="1.8" rx=".4" transform="rotate(24 ' + (big ? 27 : 23.3) + ' ' + (big ? 10 : 9) + ')"/>'
    + dot(big ? 20 : 18, big ? 23 : 20.5, 2.4);
  wrap('nema-l6-20p', 'nema-l6-20p', 36, 28, _l6(false));
  wrap('nema-l6-30p', 'nema-l6-30p', 40, 31, _l6(true));
  // Spine industriali IEC 60309 (CEE): tondo, la chiave in alto e i poli in cerchio. 16 A monofase (blu, 230 V, 3 poli: ~Ø 48 mm) e
  // 16/32 A trifase con neutro (rosso, 400 V, 5 poli: ~Ø 58 mm). Il colore è quello della norma, dato dal CSS (.pc-ind-blue / .pc-ind-red).
  const _cee = (d, poles, cls) => {
    const c = d / 2; let pins = '';
    poles.forEach(([a, r]) => { const ang = (a - 90) * Math.PI / 180; pins += dot(Math.round((c + Math.cos(ang) * r) * 10) / 10, Math.round((c + Math.sin(ang) * r) * 10) / 10, 2.1); });
    return '<circle class="pc-body ' + cls + '" cx="' + c + '" cy="' + c + '" r="' + (c - 0.5) + '"/>' + '<rect class="pc-pin" x="' + (c - 1.6) + '" y="1.5" width="3.2" height="4" rx=".6"/>' + pins;
  };
  wrap('iec-60309-p-n-e-6h', 'cee-1p', 48, 48, _cee(48, [[300, 14], [60, 14], [180, 14]], 'pc-ind-blue'));
  wrap('iec-60309-3p-n-e-6h', 'cee-3p', 58, 58, _cee(58, [[0, 0], [270, 17], [330, 17], [30, 17], [90, 17], [150, 17]].slice(1, 6), 'pc-ind-red'));
  // Morsetti a vite per la corrente continua (~24 × 14 mm): due teste con la fessura, il positivo colorato.
  wrap('dc-terminal', 'dc-terminal', 24, 14,
    '<rect class="pc-body" x=".5" y=".5" width="23" height="13" rx="2"/>'
    + dot(6.8, 7, 4.2, 'pc-pos') + dot(17.2, 7, 4.2, 'pc-neg')
    + path('pc-slot', 'M4 7H9.6M14.4 7H20'));
  // Cablato: il pressacavo, un dado esagonale da 24 mm con il cavo che esce.
  wrap('hardwired', 'hardwired', 24, 27.7,
    path('pc-body', 'M12 .5L23.5 7.2V20.5L12 27.2L.5 20.5V7.2Z') + dot(12, 13.85, 5.6) + dot(12, 13.85, 3.3, 'pc-body'));
  const _generic = (key, cls) => wrap(key, cls, 25, 18,
    '<rect class="pc-body" x=".5" y=".5" width="24" height="17" rx="3.5"/>' + dot(8.7, 9, 1.8) + dot(16.3, 9, 1.8));
  _generic('other', 'other');
  _generic('', 'unknown');

  const TABLE = Object.freeze(Object.fromEntries(DRAWINGS.map(([k, v]) => [k, Object.freeze(v)])));
  const NEUTRAL = TABLE[''];
  const _known = (type) => Object.prototype.hasOwnProperty.call(TABLE, type) && type !== '' ? TABLE[type] : NEUTRAL;

  /** Il disegno di un connettore; per un tipo non indicato o fuori elenco, la sagoma neutra. */
  function powerConnectorSvg(type) { return _known(type).svg; }

  /** L'ingombro REALE del connettore in millimetri ({ w, h }); per un tipo non indicato, quello della sagoma neutra. */
  function powerConnectorMm(type) { const d = _known(type); return { w: d.w, h: d.h }; }

  return {
    INLET_X_RANGE, INLET_Y_RANGE, RACK_UNIT_MM, clampInletPos, clampLoosePos, defaultInletPos, defaultModuleInletPos, inletPos, pixelsPerMm,
    powerConnectorSvg, powerConnectorMm,
    POWER_CONNECTOR_TYPES: Object.freeze(Object.keys(TABLE).filter((k) => k !== '')),
  };
});

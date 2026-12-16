// ============================================================
// REAR-CONNECTOR — il DISEGNO degli altri elementi del retro di un apparato (console, USB, porte di rete, ventole). Logica PURA.
//
// Il fratello di `power-connector.js` (gli ingressi di alimentazione) con le stesse regole, perché sul retro stanno insieme:
//   · `rearConnectorSvg(tipo)` — la sagoma in SVG, una per voce del vocabolario; sono disegni NOSTRI, stilizzati ma riconoscibili,
//     NON foto né file di terzi (una ricerca, l'08/12/2026, non ha trovato un set libero con SFP, fibra e console coerenti con
//     le prese; i set liberi hanno al più RJ-45 e USB). Il colore lo mette il CSS con le STESSE classi delle prese (`pc-body`
//     involucro · `pc-fill` stesso riempimento senza contorno · `pc-hole` cavità · `pc-pin` contatti · `pc-hot` grigio medio:
//     qui le pale della ventola): lo stato e la selezione si cambiano senza toccare il disegno. Un tipo non indicato o fuori
//     elenco ha la sagoma NEUTRA tratteggiata: non si indovina che cosa c'è montato.
//   · `rearConnectorMm(tipo)` — l'ingombro REALE in millimetri ({ w, h }).
//
// ⭐ LA SCALA È QUELLA VERA, come per le prese: ogni disegno è in MILLIMETRI (il `viewBox` è la misura dell'ingombro) e chi
// disegna lo porta a pixel con `pixelsPerMm` di power-connector.js (1U = 44,45 mm). Le misure sono ORDINI DI GRANDEZZA presi
// dalle norme di prodotto (RJ-45: IEC 60603-7, bocca 11,7 × 8,4 mm; SFP/QSFP/OSFP: i moduli MSA, 13,4 × 8,5 · 18,4 × 8,5 ·
// 22,6 × 13 mm; D-sub DE-9: flangia 30,8 × 12,5 con fori a 25 mm; USB: le tavole USB-IF dei ricettacoli; ventole: 40/60/80 mm
// con interasse dei fori 32/50/71,5 mm), con i contatti disegnati un po' più spessi del vero perché a 0,65 px/mm non si vedrebbero.
//
// ⚠️ Questo file decide SOLO come si disegna: il tipo è un dato dichiarato (mai dedotto). I nomi dei tipi sono quelli di NetBox
// (`ConsolePortTypeChoices` e `InterfaceTypeChoices` per le gabbie), così un import non ha nulla da tradurre.
//
// Condivisa browser + test (UMD-lite). Chi disegna e chi trascina sta in src/app-rear-view.js.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DRAWINGS = [];
  const f2 = (n) => Math.round(n * 100) / 100;
  const wrap = (key, cls, w, h, inner) => {
    DRAWINGS.push([key, { w, h, svg: '<svg class="pc-svg pc-' + cls + '" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true" focusable="false">' + inner + '</svg>' }]);
  };
  const rect = (cls, x, y, w, h, rx) => '<rect class="' + cls + '" x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '"' + (rx ? ' rx="' + rx + '"' : '') + '/>';
  const dot = (cx, cy, r, cls) => '<circle class="' + (cls || 'pc-pin') + '" cx="' + cx + '" cy="' + cy + '" r="' + r + '"/>';
  const path = (cls, d) => '<path class="' + cls + '" d="' + d + '"/>';
  // Una fila di `n` contatti larghi `w`, alti `h`, a passo `pitch`, centrata su `cx`, con il bordo alto a `y`.
  const pins = (n, cx, y, w, h, pitch, solid) => {
    let s = '';
    const x0 = cx - ((n - 1) * pitch + w) / 2;
    for (let i = 0; i < n; i++) s += rect(solid ? 'pc-pin pc-solid' : 'pc-pin', f2(x0 + i * pitch), y, w, h, '.2');
    return s;
  };

  // Un'INTERFACCIA (rete, console, USB: cio' in cui si infila un cavo dati) sta in un gruppo `pc-port`: il CSS la dipinge come le porte del
  // frontale (cornice grigio chiaro, bocca grigio scuro). Il gruppo resta anche quando il disegno e' dentro un modulo (scheda di linea, supervisor).
  const port = (key, w, h, inner) => wrap(key, key, w, h, '<g class="pc-port">' + inner + '</g>');

  // ── Rame ─────────────────────────────────────────────────
  // RJ-45 (8P8C, IEC 60603-7): la bocca 11,7 × 8,4 mm con la tacca del gancio SOTTO (6,6 mm) e gli otto contatti in alto, a passo 1,02 mm.
  // Vale per la console RJ-45 e per la porta di rete: è lo stesso connettore. Schermo esterno 16 × 13,5 mm.
  port('rj-45', 16, 13.5,
    rect('pc-body', .5, .5, 15, 12.5, 1.2) + path('pc-hole', 'M2.1 2H13.9V10.2H11.3V11.9H4.7V10.2H2.1Z') + pins(8, 8, 2.4, .7, 3.4, 1.02));
  // RJ-12 (6P6C) e RJ-11 (6P4C): la bocca da 9,7 mm; stessa forma, sei o quattro contatti.
  const _rj6 = (n) => rect('pc-body', .5, .5, 13.5, 12.5, 1.2) + path('pc-hole', 'M2 1.8H12.4V9.8H10.2V11.3H4.2V9.8H2Z') + pins(n, 7.2, 2.2, .7, 3.2, 1.02);
  port('rj-12', 14.5, 13.5, _rj6(6));
  port('rj-11', 14.5, 13.5, _rj6(4));
  // DE-9 (RS-232), 30,8 × 12,5 mm: la flangia con i due fori a 25 mm, il guscio «a D» (largo in alto), cinque piedini sopra e quattro sotto a passo 2,77 mm.
  (function () {
    let p = '';
    for (let i = 0; i < 5; i++) p += dot(f2(15.4 + (i - 2) * 2.77), 5.1, .75);
    for (let i = 0; i < 4; i++) p += dot(f2(15.4 + (i - 1.5) * 2.77), 7.7, .75);
    port('de-9', 30.8, 12.5,
      rect('pc-body', .5, .5, 29.8, 11.5, 1.6) + dot(2.9, 6.25, 1.6, 'pc-hole') + dot(27.9, 6.25, 1.6, 'pc-hole')
      + path('pc-hole', 'M6.9 2.8H23.9L22.3 9.9H8.5Z') + p);
  }());
  // Mini-DIN-8: tondo, ~10 mm, con il piedino centrale e sette sull'arco.
  (function () {
    let p = dot(5.2, 5.4, .55);
    for (let i = 0; i < 7; i++) { const a = Math.PI * (1.5 + (i - 3) * 0.135); p += dot(f2(5.2 + 2.9 * Math.cos(a)), f2(5.4 + 2.9 * Math.sin(a)), .5); }
    port('mini-din-8', 10.4, 10.4, dot(5.2, 5.2, 4.7, 'pc-body') + dot(5.2, 5.2, 3.9, 'pc-hole') + p);
  }());

  // ── USB (ricettacoli) ────────────────────────────────────
  // Tipo A: bocca 12 × 5 mm con la linguetta e i quattro contatti.
  port('usb-a', 14.5, 7,
    rect('pc-body', .5, .5, 13.5, 6, .9) + rect('pc-hole', 1.4, 1.4, 11.7, 4.2, .3)
    + rect('pc-fill', 2.1, 3.1, 10.3, 2.2) + pins(4, 7.25, 3.5, 1.3, 1.1, 2.4, true));   // sulla linguetta chiara: contatti scuri
  // Tipo B: quadrato con i due spigoli alti smussati (la chiave), 12 × 11 mm.
  port('usb-b', 12, 11,
    rect('pc-body', .5, .5, 11, 10, .9) + path('pc-hole', 'M1.9 3.9L3.4 2H8.6L10.1 3.9V9.5H1.9Z') + pins(4, 6, 4.3, 1.1, 1.8, 1.7));
  // Mini-B: 8,4 × 4,6 mm, bocca a trapezio (gli spigoli bassi smussati).
  port('usb-mini-b', 8.4, 4.6,
    rect('pc-body', .5, .5, 7.4, 3.6, .7) + path('pc-hole', 'M1.3 1.3H7.1V2.7L6.2 3.5H2.2L1.3 2.7Z') + pins(5, 4.2, 1.9, .6, .8, 1.1));
  // Micro-B: 8,2 × 3,4 mm, la bocca più larga che alta con gli spigoli bassi smussati.
  port('usb-micro-b', 8.2, 3.4,
    rect('pc-body', .5, .5, 7.2, 2.4, .6) + path('pc-hole', 'M1.2 1.2H7V1.9L6.3 2.4H1.9L1.2 1.9Z') + pins(5, 4.1, 1.5, .5, .7, 1.0));
  // Tipo C: la «pillola» 9 × 3,4 mm con la linguetta al centro.
  port('usb-c', 9, 3.4,
    rect('pc-body', .5, .5, 8, 2.4, 1.2) + rect('pc-hole', 1.2, 1.1, 6.6, 1.2, .6) + rect('pc-pin', 2.2, 1.5, 4.6, .4, .2));

  // ── Gabbie ottiche (modulo MSA ⟶ gabbia: l'apertura è il modulo) ───
  // Una gabbia: involucro, apertura dell'altezza del modulo, la scheda con i contatti. `rows` file di contatti (QSFP-DD e OSFP ne hanno due).
  const _cage = (key, w, h, mw, mh, rows, n, pitch) => {
    const ox = f2((w - mw) / 2), oy = f2((h - mh) / 2);
    let p = rect('pc-body', .5, .5, f2(w - 1), f2(h - 1), 1) + rect('pc-hole', ox, oy, mw, mh);
    p += rect('pc-fill', f2(ox + 1.4), f2(oy + mh * 0.42), f2(mw - 2.8), f2(mh * 0.42));
    for (let r = 0; r < rows; r++) p += pins(n, w / 2, f2(oy + mh * 0.5 + r * 1.6), .9, 1.0, pitch);
    port(key, w, h, p);
  };
  _cage('sfp', 15.6, 10.5, 13.4, 8.5, 1, 6, 1.8);                 // SFP / SFP+ / SFP28: modulo 13,4 × 8,5 mm
  _cage('qsfp', 20.5, 10.5, 18.4, 8.5, 1, 8, 1.8);                // QSFP+ / QSFP28 / QSFP56: 18,4 × 8,5 mm
  _cage('qsfp-dd', 20.5, 10.5, 18.4, 8.5, 2, 8, 1.8);             // QSFP-DD (due file di contatti): stesso ingombro del QSFP
  _cage('osfp', 24.8, 14.8, 22.6, 12.8, 2, 10, 1.9);              // OSFP: 22,6 × 13 mm

  // ── Ventole (viste dal retro: telaio quadrato, bocca tonda, sette pale) ─
  // 40 × 40 (le ventoline dei server 1U), 60 × 60 e 80 × 80 (2U e oltre); `span` = interasse dei quattro fori di fissaggio.
  const _fan = (key, s, span) => {
    const c = s / 2, rHub = f2(s * 0.19), rTip = f2(s * 0.44);
    const pt = (r, a) => f2(c + r * Math.cos(a)) + ' ' + f2(c + r * Math.sin(a));
    let blades = '';
    for (let i = 0; i < 7; i++) {
      const a = (i * 2 * Math.PI) / 7;
      blades += path('pc-hot', 'M' + pt(rHub, a) + 'L' + pt(rTip, a + 0.42) + 'L' + pt(rTip, a + 0.98) + 'L' + pt(rHub, a + 0.62) + 'Z');
    }
    let holes = '';
    for (const sx of [-1, 1]) for (const sy of [-1, 1]) holes += dot(f2(c + sx * span / 2), f2(c + sy * span / 2), 2.15, 'pc-hole');
    wrap(key, key, s, s, rect('pc-body', .5, .5, s - 1, s - 1, 3) + holes + dot(c, c, f2(s * 0.46), 'pc-hole') + blades + dot(c, c, rHub, 'pc-body') + dot(c, c, f2(rHub * 0.4), 'pc-pin'));
  };
  _fan('fan-40', 40, 32);
  _fan('fan-60', 60, 50);
  _fan('fan-80', 80, 71.5);

  // ── Neutri: «altro» e «non indicato» ────────────────────────
  const _generic = (key, cls) => wrap(key, cls, 25, 18, rect('pc-body', .5, .5, 24, 17, 3.5) + dot(8.7, 9, 1.8) + dot(16.3, 9, 1.8));
  _generic('other', 'other');
  _generic('', 'unknown');

  const TABLE = Object.freeze(Object.fromEntries(DRAWINGS.map(([k, v]) => [k, Object.freeze(v)])));
  const NEUTRAL = TABLE[''];
  const _known = (type) => Object.prototype.hasOwnProperty.call(TABLE, type) && type !== '' ? TABLE[type] : NEUTRAL;

  // Le famiglie (vocabolari CHIUSI, i nomi di NetBox). Una famiglia sceglie quali tipi si offrono in un menu; il disegno è uno solo.
  const REAR_CONSOLE_TYPES = Object.freeze(['rj-45', 'rj-12', 'rj-11', 'de-9', 'mini-din-8', 'other']);
  const REAR_USB_TYPES = Object.freeze(['usb-a', 'usb-b', 'usb-mini-b', 'usb-micro-b', 'usb-c', 'other']);   // in NetBox sono `console-port` usb-*: qui una famiglia a parte, come sul pannello di un apparato
  const REAR_NETWORK_TYPES = Object.freeze(['rj-45', 'sfp', 'qsfp', 'qsfp-dd', 'osfp', 'other']);
  const REAR_FAN_TYPES = Object.freeze(['fan-40', 'fan-60', 'fan-80', 'other']);

  /** Il disegno di un connettore del retro; per un tipo non indicato o fuori elenco, la sagoma neutra. */
  function rearConnectorSvg(type) { return _known(type).svg; }

  /** L'ingombro REALE in millimetri ({ w, h }); per un tipo non indicato, quello della sagoma neutra. */
  function rearConnectorMm(type) { const d = _known(type); return { w: d.w, h: d.h }; }

  return {
    rearConnectorSvg, rearConnectorMm,
    REAR_CONSOLE_TYPES, REAR_USB_TYPES, REAR_NETWORK_TYPES, REAR_FAN_TYPES,
    REAR_CONNECTOR_TYPES: Object.freeze(Object.keys(TABLE).filter((k) => k !== '')),
  };
});

// ============================================================
// REAR-MODULES — il DISEGNO dei MODULI che si innestano nel retro di un apparato: alimentatore a modulo (PSU), vassoio ventole,
// schede di linea e supervisor, lastre cieche. Logica PURA, senza DOM.
//
// ⭐ SOLO CIÒ CHE SI MONTA E SI VEDE DALL'ESTERNO del device (regola dell'utente, 08/12): un modulo si infila dal retro e lo si estrae dal
// retro. Niente moduli INTERNI: le schede PCI Express stanno dentro il telaio (sulla scheda madre o su un riser) e si cambiano aprendo
// il coperchio, quindi non ci sono; né i dischi, la RAM, le CPU. Se un giorno serviranno le porte di una scheda PCIe viste dal retro,
// saranno porte dell'apparato (un altro passo), non un «modulo».
//
// Il fratello di `power-connector.js` e `rear-connector.js`, con le stesse regole:
//   · `rearModuleSvg(tipo, ingresso?)` — la sagoma in SVG, una per tipo; disegni NOSTRI, stilizzati ma riconoscibili, non foto né file di
//     terzi. Il colore lo mette il CSS con le STESSE classi delle prese (`pc-body` involucro · `pc-fill` riempimento senza contorno ·
//     `pc-hole` cavità · `pc-pin` contatti e spie · `pc-hot` grigio medio: qui le pale). Un tipo non indicato o fuori elenco ha la
//     sagoma NEUTRA tratteggiata: non si indovina che cosa c'è montato.
//   · `rearModuleMm(tipo)` — l'ingombro REALE in millimetri ({ w, h }).
//
// ⭐ UN MODULO È UNA CORNICE CON DENTRO QUELLO CHE GIÀ ESISTE: l'alimentatore porta dentro il SUO ingresso (lo stesso disegno di
// `power-connector.js`: C14, C20, morsetto DC…), il vassoio ha le sue pale, la scheda ha le sue gabbie e porte (le sagome di
// `rear-connector.js`). Così un alimentatore a modulo è un ingresso con la cornice attorno: il cavo si attacca all'ingresso e non cambia
// niente di ciò che c'è già (cavi, prese del PDU, giudizio sull'alimentazione). Le porte di una scheda qui sono SOLO disegno (un
// segnaposto dello stesso tipo di una scheda di rete comune): le porte vere, con i cavi, sono un altro passo.
//
// ⭐ LA SCALA È QUELLA VERA: ogni disegno è in MILLIMETRI (il `viewBox` è l'ingombro). Misure = ORDINI DI GRANDEZZA da standard di
// settore: alimentatore CRPS 73,5 × 39 mm (Open Compute / Intel, 1U); moduli ottici SFP come in `rear-connector.js`. Schede di
// linea e supervisor 379 × 40,6 mm (Cisco Catalyst 9400, data sheet); vassoi ventole e lastre variano da costruttore a costruttore: qui un ingombro tipico, da correggere se serve.
//
// ⚠️ Questo file decide SOLO come si disegna: il tipo è un dato dichiarato (mai dedotto). Gli identificativi sono NOSTRI (i vani modulo
// di NetBox non hanno un tipo: dicono «PSU 1», «Fan 2», «Slot 3»), quindi nessun import ha nulla da tradurre né da inventare.
//
// Condivisa browser + test (UMD-lite). Chi disegna e chi trascina sta in src/app-rear-view.js.
// ============================================================
(function (root, factory) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const api = factory(isNode ? require('./rear-connector.js') : root, isNode ? require('./power-connector.js') : root);
  if (isNode) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function (conn, power) {
  'use strict';

  const f2 = (n) => Math.round(n * 100) / 100;
  const rect = (cls, x, y, w, h, rx) => '<rect class="' + cls + '" x="' + f2(x) + '" y="' + f2(y) + '" width="' + f2(w) + '" height="' + f2(h) + '"' + (rx ? ' rx="' + rx + '"' : '') + '/>';
  const dot = (cx, cy, r, cls) => '<circle class="' + (cls || 'pc-pin') + '" cx="' + f2(cx) + '" cy="' + f2(cy) + '" r="' + f2(r) + '"/>';
  const path = (cls, d) => '<path class="' + cls + '" d="' + d + '"/>';
  const svgOf = (key, w, h, inner) => '<svg class="pc-svg pc-' + key + '" viewBox="0 0 ' + w + ' ' + h + '" aria-hidden="true" focusable="false">' + inner + '</svg>';
  // Il contenuto di un altro disegno (senza il suo <svg>), spostato in (x, y): un disegno dentro l'altro, nella stessa scala.
  // Se il disegno è la sagoma NEUTRA (`pc-unknown`, tratteggiata dal CSS), il gruppo ne porta la classe: dentro una cornice nota resta
  // tratteggiato ciò che non si conosce.
  const inside = (svg, x, y) => '<g' + (/^<svg class="pc-svg pc-unknown"/.test(svg) ? ' class="pc-unknown"' : '') + ' transform="translate(' + f2(x) + ' ' + f2(y) + ')">' + String(svg).replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '') + '</g>';

  // Sette pale come nelle ventole di `rear-connector.js`: `rHub` il mozzo, `rTip` la punta.
  const blades = (cx, cy, rHub, rTip) => {
    const pt = (r, a) => f2(cx + r * Math.cos(a)) + ' ' + f2(cy + r * Math.sin(a));
    let s = '';
    for (let i = 0; i < 7; i++) {
      const a = (i * 2 * Math.PI) / 7;
      s += path('pc-hot', 'M' + pt(rHub, a) + 'L' + pt(rTip, a + 0.42) + 'L' + pt(rTip, a + 0.98) + 'L' + pt(rHub, a + 0.62) + 'Z');
    }
    return s;
  };

  // Le leve di estrazione (due, una per lato) di una scheda lunga: cavità con la leva dentro.
  const levers = (w, h) => {
    let s = '';
    for (const x of [2.2, w - 11.2]) s += rect('pc-hole', x, 4, 9, h - 8, 2) + rect('pc-body', x + 2, 7, 5, h - 14, 1.5);
    return s;
  };

  const TABLE = {};
  const add = (key, w, h, inner) => { TABLE[key] = Object.freeze({ w, h, svg: svgOf(key, w, h, inner) }); };

  // ── Alimentatore a modulo (CRPS, 1U): 73,5 × 39 mm ──────────
  // La maniglia a sinistra, la spia, la grata d'aria e, A DESTRA, l'ingresso che il modulo porta con sé (disegnato a parte: vedi `_psu`).
  const PSU_W = 73.5, PSU_H = 39;
  // Un alimentatore a modulo porta dentro un connettore che ci STA (non una spina industriale da 48 mm): un connettore più grande si disegna con la sagoma generica.
  const _psuInlet = (ty) => { const m = power.powerConnectorMm(ty); return m.w <= 40 && m.h <= 36 ? ty : 'other'; };
  function _psu(inletType0) {
    const inletType = _psuInlet(inletType0);
    const im = power.powerConnectorMm(inletType);
    const ix = PSU_W - 2.5 - im.w, iy = (PSU_H - im.h) / 2;
    let s = rect('pc-body', .5, .5, PSU_W - 1, PSU_H - 1, 1.5);
    s += rect('pc-hole', 3, 12, 12, 15, 3.5) + rect('pc-body', 6, 15, 6, 9, 2);      // la maniglia di estrazione
    s += dot(19.2, 7.5, 1.1);                                                         // la spia
    const n = Math.max(0, Math.floor((ix - 3 - 22) / 3));
    for (let i = 0; i < n; i++) s += rect('pc-hole', 22 + i * 3, 12, 1.4, 15, .7);       // la grata d'aria
    s += inside(power.powerConnectorSvg(inletType), ix, iy);
    return svgOf('psu-1u', PSU_W, PSU_H, s);
  }

  // ── Vassoi ventole ────────────────────────────────────────
  // 1U: 58 × 39 con una ventola da 40 mm dietro la grata; 2U: 96 × 80 con una da 80 mm. A sinistra la presa di estrazione e le due viti.
  const _tray = (key, w, h, fanR, hubR) => {
    const cx = w - 4 - fanR - 1.5, cy = h / 2;
    let s = rect('pc-body', .5, .5, w - 1, h - 1, 1.5);
    s += rect('pc-hole', 3, h / 2 - h * 0.18, 7, h * 0.36, 2.5);                      // la presa per estrarre
    s += dot(6.5, 5.5, 1.7, 'pc-hole') + dot(6.5, h - 5.5, 1.7, 'pc-hole');         // le viti
    s += dot(cx, cy, fanR + 1.5, 'pc-hole') + blades(cx, cy, hubR, fanR - 1.2) + dot(cx, cy, hubR, 'pc-body') + dot(cx, cy, hubR * 0.4);
    s += rect('pc-pin', f2(cx - fanR), f2(cy - 0.25), f2(fanR * 2), .5) + rect('pc-pin', f2(cx - 0.25), f2(cy - fanR), .5, f2(fanR * 2));   // la grata
    add(key, w, h, s);
  };
  _tray('fan-tray-1u', 58, 39, 17, 6.5);
  _tray('fan-tray-2u', 96, 80, 36, 14);

  // ── Schede di linea e supervisor di un telaio modulare a slot ORIZZONTALI: 379 × 40,6 mm ──
  // La faccia di una scheda del Cisco Catalyst 9400 (linecard e supervisor): 1,6 × 14,92 in (H × L) = 40,6 × 379 mm (data sheet Cisco); nel
  // Catalyst 6807-XL / 6500-E una scheda è alta 30 e larga 356 mm. È quasi tutta la larghezza di un telaio da 19" e alta una U: ogni scheda
  // ha una fila tutta per sé. Le gabbie, le porte e le leve sono stilizzate.
  const CARD_W = 379, CARD_H = 40.6;
  (function () {
    const sfp = conn.rearConnectorSvg('sfp'), sm = conn.rearConnectorMm('sfp');
    let s = rect('pc-body', .5, .5, CARD_W - 1, CARD_H - 1, 1.5) + levers(CARD_W, CARD_H);
    for (let r = 0; r < 2; r++) for (let i = 0; i < 12; i++) s += inside(sfp, 18 + i * 28.4, 7 + r * (sm.h + 5.5));   // 24 gabbie in due file
    for (let i = 0; i < 4; i++) s += dot(357, 8 + i * 7, 1);                           // la colonna delle spie
    add('line-card', CARD_W, CARD_H, s);
  }());
  (function () {
    const rj = conn.rearConnectorSvg('rj-45'), rm = conn.rearConnectorMm('rj-45');
    const usb = conn.rearConnectorSvg('usb-a'), um = conn.rearConnectorMm('usb-a');
    const sfp = conn.rearConnectorSvg('sfp'), sm = conn.rearConnectorMm('sfp');
    let s = rect('pc-body', .5, .5, CARD_W - 1, CARD_H - 1, 1.5) + levers(CARD_W, CARD_H);
    for (let i = 0; i < 4; i++) s += dot(22, 9 + i * 7, 1);                           // la colonna delle spie
    s += inside(rj, 32, (CARD_H - rm.h) / 2) + inside(rj, 54, (CARD_H - rm.h) / 2);   // console e gestione
    s += inside(usb, 78, (CARD_H - um.h) / 2);
    for (let i = 0; i < 4; i++) s += inside(sfp, 102 + i * 24, (CARD_H - sm.h) / 2);   // quattro porte ottiche
    s += dot(200, CARD_H / 2, 1.1, 'pc-hole');                                        // il foro del reset
    for (let i = 0; i < 43; i++) s += rect('pc-hole', 214 + i * 3.2, 9.3, 1.4, 22, .7);   // la grata d'aria
    add('supervisor', CARD_W, CARD_H, s);
  }());

  // ── Lastre cieche: chiudono un vano vuoto (le stesse misure di ciò che coprono) ──
  const _blank = (key, w, h) => add(key, w, h, rect('pc-body', .5, .5, w - 1, h - 1, 1.5) + dot(6, h / 2, 2.2, 'pc-hole') + dot(w - 6, h / 2, 2.2, 'pc-hole') + rect('pc-pin', 4.9, h / 2 - .3, 2.2, .6) + rect('pc-pin', w - 7.1, h / 2 - .3, 2.2, .6));
  _blank('blank-psu', PSU_W, PSU_H);      // copre il vano di un alimentatore
  _blank('blank-card', CARD_W, CARD_H);   // copre il vano di una scheda di linea o di un supervisor

  // ── Neutro: «altro» e «non indicato» ─────────────────────────
  // `other` si disegna con la sua classe e il non indicato con `pc-unknown` (tratteggiato): come nei connettori.
  const _generic = (cls) => svgOf(cls, 40, 39, rect('pc-body', .5, .5, 39, 38, 3.5) + dot(14, 19.5, 2) + dot(26, 19.5, 2));
  TABLE.other = Object.freeze({ w: 40, h: 39, svg: _generic('other') });
  TABLE[''] = Object.freeze({ w: 40, h: 39, svg: _generic('unknown') });
  const NEUTRAL = TABLE[''];
  const _known = (type) => Object.prototype.hasOwnProperty.call(TABLE, type) && type !== '' ? TABLE[type] : NEUTRAL;

  // I tipi (vocabolario CHIUSO, identificativi nostri). L'alimentatore è uno solo: il suo ingresso lo sceglie chi lo dichiara.
  const REAR_MODULE_TYPES = Object.freeze(['psu-1u', 'fan-tray-1u', 'fan-tray-2u', 'line-card', 'supervisor', 'blank-psu', 'blank-card', 'other']);

  // I tipi che si dichiarano come elementi del retro: i vassoi sono ventole (stessa famiglia delle ventole singole), il resto è «modulo».
  // L'alimentatore a modulo NON è qui: è un ingresso con la cornice (`powerInlets[i].module`), perché al cavo serve l'ingresso.
  const REAR_FAN_TRAY_TYPES = Object.freeze(['fan-tray-1u', 'fan-tray-2u']);
  const REAR_MODULE_ITEM_TYPES = Object.freeze(['line-card', 'supervisor', 'blank-psu', 'blank-card', 'other']);

  /** Dove sta, dentro la cornice di un alimentatore, il centro del SUO ingresso (frazioni 0..1): è lì che si attacca il cavo. */
  function rearModuleInletAnchor(inletType) {
    const im = power.powerConnectorMm(_psuInlet(inletType || 'iec-60320-c14'));
    return { x: f2((PSU_W - 2.5 - im.w / 2) / PSU_W), y: 0.5 };
  }

  /** Il disegno di un modulo; per l'alimentatore, `inletType` è l'ingresso che porta (default C14). Tipo non indicato o fuori elenco: sagoma neutra. */
  function rearModuleSvg(type, inletType) {
    if (type === 'psu-1u') return _psu(inletType || 'iec-60320-c14');
    return _known(type).svg;
  }

  /** L'ingombro REALE in millimetri ({ w, h }); per un tipo non indicato, quello della sagoma neutra. */
  function rearModuleMm(type) {
    const d = type === 'psu-1u' ? { w: PSU_W, h: PSU_H } : _known(type);
    return { w: d.w, h: d.h };
  }

  return { rearModuleSvg, rearModuleMm, rearModuleInletAnchor, REAR_MODULE_TYPES, REAR_FAN_TRAY_TYPES, REAR_MODULE_ITEM_TYPES };
});

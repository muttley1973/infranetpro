// ============================================================
// INQUADRARE LA PLANIMETRIA — «vedi tutto», e l'apertura di un progetto che nessuno ha mai inquadrato
// ============================================================
// Pura. Riceve i riquadri degli oggetti in coordinate di TELA ({x,y,w,h}: prima di zoom e spostamento) e la finestra
// ({w,h} in pixel di schermo), e rende la vista {x,y,zoom} da mettere in `state.floorView`.
//
// Due regole:
//   · «vedi tutto» non INGRANDISCE oltre il 100%: poche cose restano grandi come sono, al centro;
//   · all'apertura si interviene solo se la vista è ancora quella di fabbrica ({0,0,1}, nessuno l'ha scelta) E qualcosa
//     resta fuori dalla finestra. Una vista scelta da qualcuno non si tocca.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const FIT_MIN_ZOOM = 0.05;   // lo stesso pavimento dello zoom a mano

  // Il riquadro che contiene tutti gli altri, o null se non c'è niente di misurabile.
  function floorBounds(boxes) {
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const b of boxes || []) {
      if (!b || ![b.x, b.y, b.w, b.h].every(Number.isFinite) || !(b.w > 0 || b.h > 0)) continue;
      x1 = Math.min(x1, b.x); y1 = Math.min(y1, b.y);
      x2 = Math.max(x2, b.x + b.w); y2 = Math.max(y2, b.y + b.h);
    }
    return x2 >= x1 && y2 >= y1 ? { x: x1, y: y1, w: x2 - x1, h: y2 - y1 } : null;
  }

  // La vista che mostra tutto dentro la finestra, tolti i margini `inset` (la barra in alto, i comandi in basso).
  function floorFit(boxes, view, inset) {
    const b = floorBounds(boxes);
    if (!b || !view) return null;
    const m = Object.assign({ top: 0, right: 0, bottom: 0, left: 0 }, inset);
    const w = view.w - m.left - m.right, h = view.h - m.top - m.bottom;
    if (!(w > 0 && h > 0)) return null;
    const grezzo = Math.min(1, w / (b.w || 1), h / (b.h || 1));
    const zoom = Math.max(FIT_MIN_ZOOM, Math.floor(grezzo * 100) / 100);   // al centesimo, per difetto: così ci sta
    return {
      x: Math.round(m.left + (w - b.w * zoom) / 2 - b.x * zoom),
      y: Math.round(m.top + (h - b.h * zoom) / 2 - b.y * zoom),
      zoom,
    };
  }

  // La vista «di fabbrica»: assente, oppure origine e 100%.
  function isFactoryView(v) {
    return !v || ((v.x || 0) === 0 && (v.y || 0) === 0 && (v.zoom == null || v.zoom === 1));
  }

  // Con la vista di fabbrica, qualcosa resta fuori dalla finestra?
  function cutOffAtFactory(boxes, view) {
    const b = floorBounds(boxes);
    return !!b && !!view && (b.x < 0 || b.y < 0 || b.x + b.w > view.w || b.y + b.h > view.h);
  }

  return { floorBounds, floorFit, isFactoryView, cutOffAtFactory, FIT_MIN_ZOOM };
});

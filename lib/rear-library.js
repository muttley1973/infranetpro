// ============================================================
// REAR-LIBRARY — cosa offre la scheda «Retro» della libreria a sinistra, e come si riconosce una tessera trascinata. Logica PURA, senza DOM.
//
// Le tessere sono SOLO ciò che passa dai vocabolari chiusi (nomi di NetBox, CC0): ingressi di alimentazione (lib/power-inlets.js), console,
// USB e ventole (lib/rear-connector.js). La regola della libreria è questa: se non sta in un vocabolario, non è una tessera. Video, antenne,
// viti di terra… entrano solo quando si decide di dar loro un vocabolario (e un disegno), non prima.
//
// Il «gettone» di una tessera è `rear:<famiglia>:<tipo>` (es. `rear:console:rj-45`): è ciò che il trascinamento porta dalla libreria al rack.
// `parseRearToken` lo accetta SOLO se la famiglia e il tipo esistono davvero: un gettone inventato (o un tipo di un'altra famiglia, o il
// «non indicato» delle ventole) non crea niente.
//
// Condivisa browser + test (UMD-lite). Chi costruisce le tessere e riceve il rilascio sta in src/app-rear-library.js.
// ============================================================
(function (root, factory) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const api = factory(isNode ? require('./power-inlets.js') : root, isNode ? require('./power-connector.js') : root, isNode ? require('./rear-connector.js') : root);
  if (isNode) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function (inlets, power, conn) {
  'use strict';

  const TILE_MAX_PX = 32;   // l'ingombro massimo del disegno nella tessera
  const TILE_MAX_K = 1.2;   // …e quanto si può ingrandire un disegno piccolo (i disegni restano nella STESSA proporzione fra loro, fin dove entrano)

  // I gruppi, nell'ordine in cui si vedono. `title`/`name` = chiavi di traduzione (il nome del gruppo e quello di ogni tipo).
  const REAR_LIBRARY_GROUPS = Object.freeze([
    Object.freeze({ key: 'rear_power', icon: 'fa-bolt', title: 'pwi.title', kind: 'power', types: Object.freeze(inlets.POWER_INLET_TYPES.slice()), svg: power.powerConnectorSvg, mm: power.powerConnectorMm, name: (ty) => 'pwi.type.' + ty }),
    Object.freeze({ key: 'rear_console', icon: 'fa-terminal', title: 'rit.consoleTitle', kind: 'console', types: Object.freeze(conn.REAR_CONSOLE_TYPES.slice()), svg: conn.rearConnectorSvg, mm: conn.rearConnectorMm, name: (ty) => 'rit.type.' + ty }),
    Object.freeze({ key: 'rear_usb', icon: 'fa-plug', title: 'rit.usbTitle', kind: 'usb', types: Object.freeze(conn.REAR_USB_TYPES.slice()), svg: conn.rearConnectorSvg, mm: conn.rearConnectorMm, name: (ty) => 'rit.type.' + ty }),
    // Le ventole: NetBox dice solo che il vano c'è («Fan #»); la misura (40/60/80 mm) è un disegno nostro, dichiarato dalla persona.
    // «other» (non indicato) non è una tessera: una tessera è un tipo preciso.
    Object.freeze({ key: 'rear_fan', icon: 'fa-fan', title: 'rit.fanTitle', kind: 'fan', types: Object.freeze(conn.REAR_FAN_TYPES.filter((ty) => ty !== 'other')), svg: conn.rearConnectorSvg, mm: conn.rearConnectorMm, name: (ty) => 'rit.type.' + ty }),
  ]);

  const TOKEN_RE = /^rear:([a-z]+):([a-z0-9-]+)$/;

  /** `rear:console:rj-45` → { kind, type } se è una tessera VERA della libreria del retro, altrimenti null (un gettone inventato non crea niente). */
  function parseRearToken(token) {
    const m = TOKEN_RE.exec(String(token == null ? '' : token));
    if (!m) return null;
    const g = REAR_LIBRARY_GROUPS.find((x) => x.kind === m[1]);
    return g && g.types.indexOf(m[2]) >= 0 ? { kind: m[1], type: m[2] } : null;
  }

  /** Il gettone di una tessera (l'inverso di `parseRearToken`). */
  function rearToken(kind, type) { return 'rear:' + kind + ':' + type; }

  /** Quanto è grande, in px, il disegno di un tipo dentro la sua tessera: i mm veri per un fattore comune, tenuto sotto l'ingombro massimo. */
  function rearTileSizePx(mm) {
    const k = Math.min(TILE_MAX_K, TILE_MAX_PX / Math.max(mm.w, mm.h));
    return { w: Math.round(mm.w * k * 10) / 10, h: Math.round(mm.h * k * 10) / 10 };
  }

  return { REAR_LIBRARY_GROUPS, TILE_MAX_PX, parseRearToken, rearToken, rearTileSizePx };
});

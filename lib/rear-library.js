// ============================================================
// REAR-LIBRARY — cosa offre la scheda «Retro» della libreria a sinistra, e come si riconosce una tessera trascinata. Logica PURA, senza DOM.
//
// Le tessere sono SOLO ciò che passa dai vocabolari chiusi (nomi di NetBox, CC0, o i nostri per i moduli): ingressi di alimentazione
// (lib/power-inlets.js), alimentatori a modulo (lo stesso ingresso con la cornice del modulo), console, USB, porte di rete (RJ-45 e gabbie ottiche), ventole e vassoi ventole
// (lib/rear-connector.js, lib/rear-modules.js), schede di linea, supervisor e lastre cieche (lib/rear-modules.js: solo i moduli che si montano dall'esterno, mai quelli interni). La regola
// della libreria è questa: se non sta in un vocabolario, non è una tessera. Video, antenne, viti di terra… entrano solo quando si decide
// di dar loro un vocabolario (e un disegno), non prima.
//
// Il «gettone» di una tessera è `rear:<famiglia>:<tipo>` (es. `rear:console:rj-45`): è ciò che il trascinamento porta dalla libreria al rack.
// `parseRearToken` lo accetta SOLO se la famiglia e il tipo esistono davvero: un gettone inventato (o un tipo di un'altra famiglia, o il
// «non indicato») non crea niente.
//
// Condivisa browser + test (UMD-lite). Chi costruisce le tessere e riceve il rilascio sta in src/app-rear-library.js.
// ============================================================
(function (root, factory) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const api = factory(isNode ? require('./power-inlets.js') : root, isNode ? require('./power-connector.js') : root, isNode ? require('./rear-connector.js') : root, isNode ? require('./rear-modules.js') : root, isNode ? require('./power-outlet.js') : root);
  if (isNode) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function (inlets, power, conn, modules, outlets) {
  'use strict';

  const TILE_BOX = Object.freeze([32, 32]);          // l'ingombro massimo del disegno nella tessera, [larghezza, altezza] in px
  const TILE_BOX_WIDE = Object.freeze([72, 36]);     // per i MODULI, larghi o alti (una scheda di linea è 215 mm): più spazio, stessa regola
  const TILE_MAX_K = 1.2;                            // …e quanto si può ingrandire un disegno piccolo (i disegni restano nella STESSA proporzione fra loro, fin dove entrano)

  const _isTray = (ty) => modules.REAR_FAN_TRAY_TYPES.indexOf(ty) >= 0;
  // I tipi dei moduli nei menu hanno anche «altro»; una tessera è un tipo preciso.
  const _precise = (list) => Object.freeze(list.filter((ty) => ty !== 'other'));
  // L'alimentatore a modulo: l'ingresso che porta dentro lo scegli tra quelli disegnati nel foglio dei moduli (gli altri, dalla scheda).
  const PSU_INLETS = Object.freeze(['iec-60320-c14', 'iec-60320-c20', 'dc-terminal'].filter((ty) => inlets.POWER_INLET_TYPES.indexOf(ty) >= 0));

  // I gruppi, nell'ordine in cui si vedono. `title`/`name` = chiavi di traduzione (il nome del gruppo e quello di ogni tipo).
  // `tile` = l'ingombro massimo del disegno nella tessera.
  const REAR_LIBRARY_GROUPS = Object.freeze([
    Object.freeze({ key: 'rear_power', icon: 'fa-bolt', title: 'pwi.title', kind: 'power', types: Object.freeze(inlets.POWER_INLET_TYPES.slice()), svg: power.powerConnectorSvg, mm: power.powerConnectorMm, name: (ty) => 'pwi.type.' + ty, tile: TILE_BOX }),
    // Le prese d'USCITA di una PDU o di un UPS: si trascinano sulle sue prese e si infilano nel punto indicato.
    Object.freeze({ key: 'rear_outlet', icon: 'fa-plug-circle-check', title: 'rit.outletTitle', kind: 'outlet', types: Object.freeze(outlets.OUTLET_TYPES.slice()), svg: outlets.powerOutletSvg, mm: outlets.outletDrawingSize, name: (ty) => 'pdu.outlet.' + ty, tile: TILE_BOX }),
    Object.freeze({ key: 'rear_psu', icon: 'fa-plug-circle-bolt', title: 'rit.psuTitle', kind: 'psu', types: PSU_INLETS, svg: (ty) => modules.rearModuleSvg('psu-1u', ty), mm: () => modules.rearModuleMm('psu-1u'), name: (ty) => 'pwi.type.' + ty, tile: TILE_BOX_WIDE }),
    Object.freeze({ key: 'rear_console', icon: 'fa-terminal', title: 'rit.consoleTitle', kind: 'console', types: Object.freeze(conn.REAR_CONSOLE_TYPES.slice()), svg: conn.rearConnectorSvg, mm: conn.rearConnectorMm, name: (ty) => 'rit.type.' + ty, tile: TILE_BOX }),
    Object.freeze({ key: 'rear_usb', icon: 'fa-plug', title: 'rit.usbTitle', kind: 'usb', types: Object.freeze(conn.REAR_USB_TYPES.slice()), svg: conn.rearConnectorSvg, mm: conn.rearConnectorMm, name: (ty) => 'rit.type.' + ty, tile: TILE_BOX }),
    // La rete: la presa RJ-45 e le gabbie dei moduli ottici (SFP/SFP+/SFP28, QSFP, QSFP-DD, OSFP). Il disegno e' lo STESSO di lib/rear-connector.js che il frontale usa per le sue porte: uno solo.
    Object.freeze({ key: 'rear_net', icon: 'fa-network-wired', title: 'rit.netTitle', kind: 'net', types: _precise(conn.REAR_NETWORK_TYPES), svg: conn.rearConnectorSvg, mm: conn.rearConnectorMm, name: (ty) => 'rit.type.' + ty, tile: TILE_BOX }),
    // Le ventole: NetBox dice solo che il vano c'è («Fan #»); la misura (40/60/80 mm) è un disegno nostro, dichiarato dalla persona.
    // Ci sono anche i vassoi estraibili (1U e 2U). «other» (non indicato) non è una tessera: una tessera è un tipo preciso.
    Object.freeze({ key: 'rear_fan', icon: 'fa-fan', title: 'rit.fanTitle', kind: 'fan', types: _precise(conn.REAR_FAN_TYPES.filter((ty) => ty !== 'other').concat(modules.REAR_FAN_TRAY_TYPES)), svg: (ty) => (_isTray(ty) ? modules.rearModuleSvg(ty) : conn.rearConnectorSvg(ty)), mm: (ty) => (_isTray(ty) ? modules.rearModuleMm(ty) : conn.rearConnectorMm(ty)), name: (ty) => 'rit.type.' + ty, tile: TILE_BOX }),
    Object.freeze({ key: 'rear_module', icon: 'fa-server', title: 'rit.moduleTitle', kind: 'module', types: _precise(modules.REAR_MODULE_ITEM_TYPES), svg: modules.rearModuleSvg, mm: modules.rearModuleMm, name: (ty) => 'rit.type.' + ty, tile: TILE_BOX_WIDE }),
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

  /** Quanto è grande, in px, il disegno di un tipo dentro la sua tessera: i mm veri per un fattore comune, tenuto dentro l'ingombro `box` ([larghezza, altezza]). */
  function rearTileSizePx(mm, box) {
    const b = Array.isArray(box) && box.length === 2 ? box : TILE_BOX;
    const k = Math.min(TILE_MAX_K, b[0] / mm.w, b[1] / mm.h);
    return { w: Math.round(mm.w * k * 10) / 10, h: Math.round(mm.h * k * 10) / 10 };
  }

  return { REAR_LIBRARY_GROUPS, TILE_BOX, TILE_BOX_WIDE, parseRearToken, rearToken, rearTileSizePx };
});

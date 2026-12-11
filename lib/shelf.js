// ============================================================
// SHELF — il ripiano del rack: quali apparati della planimetria ci stanno sopra
// ============================================================
// Un ripiano e' un elemento PASSIVO del rack (`type: 'shelf'`). Non contiene copie: l'apparato resta il
// nodo della planimetria, con i suoi indirizzi, porte e cavi, e dice solo su quale ripiano sta
// (`node.shelfId`). Un apparato sta su UN ripiano. Un `shelfId` che non porta a un ripiano esistente
// (cancellato) non vale niente: si legge come «non sta su nessun ripiano».
//
// Pura, browser + test (UMD-lite).
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Su un ripiano ci va qualunque cosa decida la persona. Restano fuori solo cio' che non e' un oggetto
  // (stanze, piani, un altro ripiano) e cio' che e' gia' montato nel rack con le sue U.
  const NOT_A_GUEST = Object.freeze(['room', 'storey', 'shelf']);
  const canSitOnShelf = (node) => !!node && !node.rackId && !NOT_A_GUEST.includes(node.type);

  const shelfOf = (nodes, node) => (node && node.shelfId
    ? (nodes || []).find((n) => n && n.id === node.shelfId && n.type === 'shelf') || null
    : null);

  const shelfGuests = (nodes, shelfId) => (nodes || []).filter((n) => n && n.shelfId === shelfId && canSitOnShelf(n));

  /** Gli apparati sui ripiani di un armadio. `frontId(rackId)` riporta il dietro di una coppia al davanti. */
  function rackGuests(nodes, rackId, frontId) {
    const front = typeof frontId === 'function' ? frontId : (id) => id;
    const shelves = new Set((nodes || []).filter((n) => n && n.type === 'shelf' && front(n.rackId) === rackId).map((n) => n.id));
    return (nodes || []).filter((n) => n && shelves.has(n.shelfId) && canSitOnShelf(n));
  }

  /** Dove si posa l'apparato appena messo sul ripiano: a destra dell'armadio, tre per fila. Poi lo si sposta. */
  function guestSpot(rack, index) {
    const i = Math.max(0, Math.floor(index) || 0);
    return { x: rack.x + 120 + (i % 3) * 110, y: rack.y + Math.floor(i / 3) * 90 };
  }

  /** Il riquadro che racchiude le scatole date, con margine e fascia del titolo. */
  function frameRect(boxes, pad = 12, head = 22) {
    const list = (boxes || []).filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.y));
    if (!list.length) return null;
    const x = Math.min(...list.map((b) => b.x)), y = Math.min(...list.map((b) => b.y));
    const r = Math.max(...list.map((b) => b.x + (b.w || 0))), q = Math.max(...list.map((b) => b.y + (b.h || 0)));
    return { x: x - pad, y: y - pad - head, w: r - x + pad * 2, h: q - y + pad * 2 + head };
  }

  return { canSitOnShelf, shelfOf, shelfGuests, rackGuests, guestSpot, frameRect };
});

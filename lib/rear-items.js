// ============================================================
// REAR-ITEMS — gli altri elementi che la persona dichiara sul RETRO di un apparato: le porte CONSOLE (RJ-45, DE-9…), le porte USB e le
// le porte di RETE (RJ-45 e le gabbie dei moduli ottici SFP, QSFP, QSFP-DD, OSFP) e le VENTOLE. Logica PURA, senza DOM.
//
// Il fratello di `power-inlets.js` (gli ingressi di alimentazione), con la stessa regola: niente è presunto. La lista
// `node.rearItems` esiste solo dopo che qualcuno la scrive nella scheda «Retro» (o conferma una proposta del catalogo); un
// apparato senza lista non mostra niente sul retro. Ogni voce:
//   { kind: 'console' | 'usb' | 'net' | 'fan' | 'module' | 'other', type, label, x?, y? }
//   · kind   — la famiglia; decide quale vocabolario vale per `type`.
//   · type   — uno slug di lib/rear-connector.js (i nomi di NetBox per le console, `fan-40/60/80` per le ventole) o '' = «non
//              indicato» (sagoma neutra tratteggiata). Mai una parola inventata: fuori elenco diventa «non indicato».
//   · mgmt   — SOLO per le porte di rete (`net`): `true` se è la porta di GESTIONE (out-of-band): non e' un connettore diverso, e' una porta
//              Ethernet usata solo per la gestione (come `mgmt_only` di NetBox). Il campo c'è solo se è vero.
//   · label  — il nome che la persona le dà («Console», «Ventola 3»), al più 24 caratteri.
//   · port   — SOLO per le porte di rete: QUALE porta vera dell'apparato e' ('1', '2', … o 'mgmt1'). Non e' una porta nuova: stato e cavi restano
//              quelli della porta. Senza il campo (o con una porta che l'apparato non ha) l'elemento e' solo un disegno.
//   · x, y   — dove l'ha trascinata sul retro, frazione (0..1) della scatola, misurata sul CENTRO. Il campo c'è SOLO se è stata
//              spostata; senza, vale la disposizione di partenza.
//
// ⭐ LA DISPOSIZIONE DI PARTENZA è fatta in MILLIMETRI, non a passo fisso: gli elementi si mettono da sinistra uno dopo l'altro,
// ognuno con la sua larghezza vera, dopo la targhetta del nome (che sta a sinistra anche sul retro), saltando gli ingressi di alimentazione (che stanno da destra) e quelli già spostati a mano.
// Così sei ventole da 40 mm e due alimentatori non si sovrappongono. Se lo spazio finisce, l'ultimo si sovrappone invece di
// uscire dal retro: meglio un disegno scomodo che uno tagliato.
//
// Condivisa browser + test (UMD-lite). Chi disegna e chi trascina sta in src/app-rear-view.js e src/app-rear-pointer.js.
// ============================================================
(function (root, factory) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const api = factory(isNode ? require('./rear-connector.js') : root, isNode ? require('./power-connector.js') : root, isNode ? require('./rear-modules.js') : root);
  if (isNode) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function (conn, power, modules) {
  'use strict';

  const MAX_REAR_ITEMS = 16;
  // «other» = un'altra porta che nessuna famiglia copre (VGA, HDMI, audio, seriale…): la persona la DESCRIVE a parole, nel `label` (più lungo), e il retro la disegna con la sagoma neutra.
  const REAR_ITEM_KINDS = Object.freeze(['console', 'usb', 'net', 'fan', 'module', 'other']);
  const OTHER_LABEL_MAX = 60;
  // Le ventole: le tre misure singole, i vassoi estraibili e «non indicato»; i moduli (solo quelli che si montano dall'esterno): schede di linea, supervisor, lastre cieche.
  const FAN_TYPES = Object.freeze(conn.REAR_FAN_TYPES.filter((ty) => ty !== 'other').concat(modules.REAR_FAN_TRAY_TYPES, ['other']));
  const TYPES_OF = Object.freeze({ console: conn.REAR_CONSOLE_TYPES, usb: conn.REAR_USB_TYPES, net: conn.REAR_NETWORK_TYPES, fan: FAN_TYPES, module: modules.REAR_MODULE_ITEM_TYPES, other: Object.freeze(['other']) });
  const REAR_BOX_W_MM = 480;         // la larghezza utile del retro: l'apertura di un armadio da 19" (la scala del rack la rende in pixel)
  const GAP_MM = 8;                  // fra due elementi accanto
  const LABEL_MM = 100;              // la targhetta col NOME dell'apparato sta a sinistra anche sul retro: 56 px + il bordo ≈ 100 mm; i primi elementi partono dopo
  const U_MM = power.RACK_UNIT_MM;   // 44,45

  const PORT_KEY_RE = /^(?:[1-9]\d{0,3}|mgmt[1-9])$/;
  const _isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const _s = (v) => String(v == null ? '' : v).trim();
  const _r3 = (v) => Math.round(v * 1000) / 1000;
  const _clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  /** Gli elementi dichiarati, puliti. Una voce che non è un oggetto o di una famiglia ignota si scarta; un tipo fuori elenco
   *  diventa «non indicato» (stringa vuota); la posizione, se c'è, si rimette nei limiti. */
  function normalizeRearItems(node) { return rearItemsIndexed(node).map((r) => r.item); }

  /** Come `normalizeRearItems`, ma ogni voce porta il SUO posto nell'elenco scritto (`index`): una voce scartata non fa
   *  scorrere le altre, così chi disegna, trascina o cancella scrive sempre nella voce giusta di `node.rearItems`. */
  function rearItemsIndexed(node) {
    const raw = node && typeof node === 'object' && Array.isArray(node.rearItems) ? node.rearItems : [];
    const out = [];
    raw.slice(0, MAX_REAR_ITEMS).forEach((r, index) => {
      if (!r || typeof r !== 'object' || !REAR_ITEM_KINDS.includes(r.kind)) return;
      const item = { kind: r.kind, type: TYPES_OF[r.kind].includes(_s(r.type)) ? _s(r.type) : '', label: _s(r.label).slice(0, r.kind === 'other' ? OTHER_LABEL_MAX : 24) };
      // I moduli sono larghi (fino a 215 mm): limiti larghi qui, e chi disegna tiene il disegno INTERO dentro (`clampItemPos`).
      const pos = r.kind === 'module' ? power.clampLoosePos(r.x, r.y) : power.clampInletPos(r.x, r.y);
      if (pos) { item.x = pos.x; item.y = pos.y; }
      if (r.kind === 'net' && r.mgmt === true) item.mgmt = true;   // solo «vero» si scrive; l'assenza è una porta di rete normale
      if (r.kind === 'net' && PORT_KEY_RE.test(_s(r.port))) item.port = _s(r.port);
      if (r.face === 'front') item.face = 'front';   // solo «fronte» si scrive; l'assenza è il retro
      out.push({ index, item });
    });
    return out;
  }

  /** Le porte di un apparato a cui un elemento di rete del retro può corrispondere: '1'…'N' e poi 'mgmt1'… */
  function rearPortKeys(dataCount, mgmtCount) {
    const n = (v) => (Number.isInteger(v) && v > 0 ? Math.min(v, 9999) : 0);
    const out = [];
    for (let i = 1; i <= n(dataCount); i++) out.push(String(i));
    for (let i = 1; i <= Math.min(9, n(mgmtCount)); i++) out.push('mgmt' + i);
    return out;
  }

  /** Quale porta occupa ogni voce: { porta: indice NELL'ELENCO SCRITTO }. Una porta sta su un elemento solo: vince il primo. */
  function rearPortOwners(node) {
    const owners = new Map();
    for (const { index, item } of rearItemsIndexed(node)) if (item.port && !owners.has(item.port)) owners.set(item.port, index);
    return owners;
  }

  /** Quante voci per famiglia (per l'anteprima della scheda). */
  function rearItemsSummary(items) {
    const list = Array.isArray(items) ? items : [];
    return { console: list.filter((i) => i && i.kind === 'console').length, usb: list.filter((i) => i && i.kind === 'usb').length, net: list.filter((i) => i && i.kind === 'net').length, fan: list.filter((i) => i && i.kind === 'fan').length, module: list.filter((i) => i && i.kind === 'module').length, other: list.filter((i) => i && i.kind === 'other').length, total: list.length };
  }

  // Un vassoio ventole e ogni modulo si disegnano con lib/rear-modules.js; il resto (console, USB, ventole singole) con rear-connector.js.
  const _isModule = (item) => !!item && (item.kind === 'module' || modules.REAR_FAN_TRAY_TYPES.includes(item.type));

  /** L'ingombro reale di una voce in millimetri; un tipo non indicato ha quello della sagoma neutra. */
  function rearItemMm(item) { return _isModule(item) ? modules.rearModuleMm(item.type) : conn.rearConnectorMm(item && item.type); }

  /** Il disegno di una voce (una costante delle tavole congelate: nessun dato del progetto ci entra). */
  function rearItemSvg(item) { return _isModule(item) ? modules.rearModuleSvg(item.type) : conn.rearConnectorSvg(item && item.type); }

  /** L'ingombro reale di un ingresso: quello del connettore, o quello dell'alimentatore a modulo che lo porta. */
  function rearInletMm(inlet) { return inlet && inlet.module === true ? modules.rearModuleMm('psu-1u') : power.powerConnectorMm(inlet && inlet.type); }

  /** Altezza utile del retro di un apparato di `sizeU` unità, in mm: il telaio ha 3 px di bordo su 29 per ogni U. */
  function rearBoxHeightMm(sizeU) {
    const u = _isNum(sizeU) && sizeU >= 1 ? Math.floor(sizeU) : 1;
    return _r3(u * U_MM - 4.6);
  }

  /** Il centro di una voce tenuto DENTRO il retro, dato il suo ingombro: l'intero disegno deve restare visibile. Se è più alto del
   *  retro (una ventola da 60 mm in 1U) si centra: non c'è un posto giusto, e tagliarla uguale da su e da giù è il meno peggio. */
  function clampItemPos(x, y, wMm, hMm, boxWmm, boxHmm) {
    if (!_isNum(x) || !_isNum(y)) return null;
    const bw = _isNum(boxWmm) && boxWmm > 0 ? boxWmm : REAR_BOX_W_MM, bh = _isNum(boxHmm) && boxHmm > 0 ? boxHmm : rearBoxHeightMm(1);
    const hx = Math.min(0.5, (wMm / 2) / bw), hy = Math.min(0.5, (hMm / 2) / bh);
    return { x: _r3(_clamp(x, hx, 1 - hx)), y: _r3(_clamp(y, hy, 1 - hy)) };
  }

  /**
   * Dove sta ogni voce: quella scritta (rimessa dentro il retro) o quella di partenza, calcolata in mm.
   * @param {Array} items  gli elementi già normalizzati (`normalizeRearItems`)
   * @param {Array} inletList  gli ingressi già normalizzati (`normalizeInlets`): occupano il retro da destra
   * @param {number} sizeU  altezza dell'apparato in U
   * @returns {Array<{x:number,y:number}>}  una posizione per voce, nello stesso ordine
   */
  function rearItemPositions(items, inletList, sizeU) {
    const list = Array.isArray(items) ? items : [], ins = Array.isArray(inletList) ? inletList : [];
    const W = REAR_BOX_W_MM, H = rearBoxHeightMm(sizeU);
    const taken = [];   // intervalli occupati sull'asse x, in mm
    ins.forEach((inlet, i) => {
      const c = power.inletPos(inlet, i), m = rearInletMm(inlet);
      taken.push([c.x * W - m.w / 2 - GAP_MM / 2, c.x * W + m.w / 2 + GAP_MM / 2]);
    });
    const out = new Array(list.length);
    list.forEach((it, i) => {
      if (_isNum(it.x) && _isNum(it.y)) {
        const m = rearItemMm(it), p = clampItemPos(it.x, it.y, m.w, m.h, W, H);
        out[i] = p;
        taken.push([p.x * W - m.w / 2 - GAP_MM / 2, p.x * W + m.w / 2 + GAP_MM / 2]);
      }
    });
    taken.push([-1, LABEL_MM]);        // la zona della targhetta non si occupa di partenza (chi trascina può metterci quello che vuole)
    let cursor = LABEL_MM + GAP_MM / 2;
    list.forEach((it, i) => {
      if (out[i]) return;
      const m = rearItemMm(it);
      let left = cursor, moved = true;
      for (let guard = 0; moved && guard < 64; guard++) {
        moved = false;
        for (const [a, b] of taken) if (left < b && left + m.w > a) { left = b + GAP_MM / 2; moved = true; }
      }
      const p = clampItemPos((left + m.w / 2) / W, 0.5, m.w, m.h, W, H);
      out[i] = p;
      taken.push([p.x * W - m.w / 2 - GAP_MM / 2, p.x * W + m.w / 2 + GAP_MM / 2]);
      cursor = Math.max(cursor, left + m.w + GAP_MM);
    });
    return out;
  }

  return {
    MAX_REAR_ITEMS, REAR_ITEM_KINDS, REAR_BOX_W_MM,
    REAR_ITEM_TYPES: TYPES_OF,
    normalizeRearItems, rearItemsIndexed, rearItemsSummary, rearPortKeys, rearPortOwners, rearItemMm, rearItemSvg, rearInletMm, rearBoxHeightMm, clampItemPos, rearItemPositions,
  };
});

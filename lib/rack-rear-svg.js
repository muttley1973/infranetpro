// ============================================================
// RACK-REAR-SVG — il RETRO di un rack (e gli elementi dichiarati sul FRONTE) disegnati come SVG per il PDF. Logica PURA, senza DOM.
//
// Il PDF «Vista rack» disegnava solo il frontale (porte e LED). Qui si disegna ciò che l'app mostra col pulsante «Alimentazione»: gli ingressi di
// alimentazione, le console/USB/ventole/moduli/altre porte, le schede di un telaio modulare, le prese e il cavo d'ingresso dei PDU e i CAVI di
// alimentazione dall'ingresso alla presa. Nessuna regola nuova: si leggono le stesse lib che legge lo schermo (power-inlets, rear-items,
// rear-modules, power-connector, rear-connector, chassis, pdu-layout); qui si dipinge soltanto.
//
// ⭐ LA SCALA È QUELLA VERA, come sullo schermo: i disegni dei connettori sono in MILLIMETRI e si portano a pixel con k = (pixel di una U) / 44,45;
// la POSIZIONE è una frazione della scatola del retro (quella scritta, o quella di partenza di `rearItemPositions` / `inletPos`).
//
// ⚠️ svg-to-pdfkit NON applica il CSS dell'app: i disegni dei connettori portano solo CLASSI (`pc-body`, `pc-pin`…), quindi qui si convertono in
// ATTRIBUTI (`CLASS_PAINT`). Chi cambia i colori di styles/04-floor-rack.css (`.pc-*`) li cambia anche qui: un test li tiene allineati.
//
// Condivisa browser + test (UMD-lite): nel browser le lib sorelle sono globali (gli <script> di netmapper.html, prima di export.js).
// ============================================================
(function (root, factory) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const deps = isNode
    ? Object.assign({}, require('./power-connector.js'), require('./rear-connector.js'), require('./rear-modules.js'), require('./rear-items.js'),
      require('./power-inlets.js'), require('./chassis.js'), require('./pdu-layout.js'), require('./power-outlet.js'), require('./xml-escape.js'))
    : root;
  const api = factory(deps);
  if (isNode) module.exports = api;
  else root.RackRearSvg = api;   // un solo nome globale: i suoi export (FRAME, faceOf, deviceBox…) sono generici e non si spargono sullo scope della pagina
})(typeof self !== 'undefined' ? self : this, function (D) {
  'use strict';

  // ── La cornice del rack (la stessa del frontale) ───────────────────────────────────────────
  const FRAME = Object.freeze({ top: 46, left: 42, railW: 14, chassisW: 340 });
  const U_PDF = 18, U_SCREEN = 20;   // pixel di una U: l'esportazione PDF è compatta, l'altra no

  const _isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  // L'escape XML è quello CONDIVISO (lib/xml-escape.js, uno solo nel repo): ogni testo che viene dal progetto (nome del rack, degli apparati, dei PDU) passa da qui.
  const _esc = D.escapeXML;
  const _n = (v) => String(Math.round(v * 100) / 100);
  const _color = (v, fb) => (/^#[0-9a-fA-F]{3,8}$/.test(String(v)) ? String(v) : fb);
  const _int = (v, fb, lo, hi) => { let n = parseInt(v, 10); if (Number.isNaN(n)) n = fb; return Math.max(lo, Math.min(hi, n)); };

  /** Le misure del foglio di un rack di `rackSize` U. */
  function rackGeometry(rackSize, pdfMode) {
    const U = pdfMode ? U_PDF : U_SCREEN;
    const { top, left, railW, chassisW } = FRAME;
    const rackH = rackSize * U;
    return { U, top, left, railW, chassisW, innerX: left + railW, innerW: chassisW - railW * 2, rackH, W: left + chassisW + 24, H: top + rackH + 30, rackSize };
  }

  /** Dove sta un apparato (la scatola in pixel): lo stesso calcolo del frontale. */
  function deviceBox(geo, rackU, sizeU) {
    return { x: geo.innerX, y: geo.top + (geo.rackSize - rackU - sizeU + 1) * geo.U + 1, w: geo.innerW, h: Math.max(8, sizeU * geo.U - 2) };
  }

  /** Gli apparati in rack di `rackId`, dall'alto in basso: { node, rackU, sizeU, box }. `types` = la tavola dei tipi (`isRack`, `sizeU`). */
  function rackDevices(nodes, rackId, types, geo) {
    const list = (Array.isArray(nodes) ? nodes : []).filter((n) => n && n.rackId === rackId && types && types[n.type] && types[n.type].isRack)
      .sort((a, b) => (b.rackU || 0) - (a.rackU || 0));
    return list.map((node) => {
      const def = types[node.type] || {};
      const sizeU = _int(node.sizeU != null ? node.sizeU : (def.sizeU != null ? def.sizeU : 1), 1, 1, geo.rackSize);
      const rackU = _int(node.rackU, 1, 1, Math.max(1, geo.rackSize - sizeU + 1));
      return { node, rackU, sizeU, box: deviceBox(geo, rackU, sizeU) };
    });
  }

  /**
   * L'intestazione, la cornice, le guide e la riga delle U: tutto quello che sta sotto gli apparati. Il frontale e il retro lo condividono, così
   * le due pagine hanno le stesse misure. Restituisce la stringa SVG aperta (`<svg …>` fino alla riga delle U): chi chiama aggiunge i corpi e chiude.
   */
  function rackFrameSvg(o) {
    const g = o.geo, left = g.left, top = g.top;
    let s = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${g.W} ${g.H}" width="${g.W}" height="${g.H}">`
      + '<defs>'
      + '<linearGradient id="rack-metal" x1="0" y1="0" x2="0" y2="1">'
      + '<stop offset="0" stop-color="#4a4a4a"/><stop offset="0.54" stop-color="#303030"/><stop offset="1" stop-color="#202020"/>'
      + '</linearGradient>'
      + '<linearGradient id="rack-label-bg" x1="0" y1="0" x2="0" y2="1">'
      + '<stop offset="0" stop-color="#111827"/><stop offset="1" stop-color="#05070a"/>'
      + '</linearGradient>'
      + '</defs>'
      + `<rect x="0" y="0" width="${g.W}" height="${g.H}" fill="#ffffff"/>`
      + `<text x="${left}" y="24" font-family="Helvetica,Arial,sans-serif" font-size="15" font-weight="700" fill="#0f172a">${_esc(o.title)}</text>`
      + `<text x="${left}" y="38" font-family="Helvetica,Arial,sans-serif" font-size="8" fill="#64748b">${_esc(o.subtitle)}</text>`
      + `<rect x="${left}" y="${top}" width="${g.chassisW}" height="${g.rackH}" rx="4" fill="#969696" stroke="#333333" stroke-width="2"/>`
      + `<rect x="${left}" y="${top}" width="${g.railW}" height="${g.rackH}" fill="#2a2a2a"/>`
      + `<rect x="${left + g.chassisW - g.railW}" y="${top}" width="${g.railW}" height="${g.rackH}" fill="#2a2a2a"/>`;
    // Numerazione coerente con la vista: con uNumberFromTop il numero stampato è invertito (1 in alto) ma la posizione fisica non cambia.
    for (let u = 1; u <= g.rackSize; u++) {
      const y = top + (g.rackSize - u) * g.U;
      s += `<line x1="${g.innerX}" y1="${y}" x2="${g.innerX + g.innerW}" y2="${y}" stroke="#d1d5db" stroke-width="0.45"/>`;
      const uLabel = o.uNumberFromTop ? (g.rackSize - u + 1) : u;
      s += `<text x="${left - 6}" y="${y + g.U * 0.68}" text-anchor="end" font-family="Helvetica,Arial,sans-serif" font-size="6" fill="#64748b">${uLabel}</text>`;
    }
    s += `<line x1="${g.innerX}" y1="${top + g.rackH}" x2="${g.innerX + g.innerW}" y2="${top + g.rackH}" stroke="#d1d5db" stroke-width="0.45"/>`;
    return s;
  }

  // ── Classi → attributi ─────────────────────────────────────────────────────────────────────
  // I colori di `.pc-*` in styles/04-floor-rack.css, come attributi: il PDF non ha il CSS.
  const CLASS_PAINT = Object.freeze({
    'pc-body': { fill: '#1c2128', stroke: '#8b949e' },
    'pc-fill': { fill: '#1c2128', stroke: 'none' },
    'pc-hole': { fill: '#0b0e12' },
    'pc-pin': { fill: '#d0d7de' },
    'pc-hot': { fill: '#8b949e' },
    'pc-pos': { fill: '#f85149', stroke: '#8b949e' },
    'pc-neg': { fill: '#30363d', stroke: '#8b949e' },
    'pc-slot': { fill: 'none', stroke: '#0b0e12', strokeMul: 1.5, round: true },
    'pc-ind-blue': { fill: '#1f4f8f', stroke: '#6ea8f0' },
    'pc-ind-red': { fill: '#8f1f1f', stroke: '#f07a7a' },
  });
  // Le INTERFACCE (gruppo `.pc-port`): i colori delle porte del frontale, sopra quelli di sopra.
  const PORT_PAINT = Object.freeze({
    'pc-body': { fill: '#8b949e' },
    'pc-hole': { fill: '#2b2b2b' },
    'pc-pin': { fill: '#8b949e' },
    'pc-fill': { fill: '#8b949e' },
    'pc-solid': { fill: '#2b2b2b' },
  });
  const STROKE_PX = 0.55;   // il contorno resta sottile a ogni scala (sullo schermo è `vector-effect: non-scaling-stroke`)

  /** Gli attributi di un elemento con le classi `classes`; `k` = pixel per mm del disegno, `unknown` = dentro una sagoma «non indicato» (tratteggiata),
   *  `port` = dentro un'interfaccia. */
  function paintAttrs(classes, k, unknown, port) {
    const list = String(classes || '').split(/\s+/).filter(Boolean);
    const p = {};
    for (const c of list) if (CLASS_PAINT[c]) Object.assign(p, CLASS_PAINT[c]);   // l'ordine conta: pc-ind-* dopo pc-body lo ridipinge
    if (port) for (const c of list) if (PORT_PAINT[c]) Object.assign(p, PORT_PAINT[c]);
    if (!Object.keys(p).length) return '';
    const sw = STROKE_PX / (k > 0 ? k : 1);
    let a = '';
    if (p.fill) a += ' fill="' + p.fill + '"';
    if (p.stroke && p.stroke !== 'none') {
      a += ' stroke="' + p.stroke + '" stroke-width="' + _n(sw * (p.strokeMul || 1)) + '"';
      if (p.round) a += ' stroke-linecap="round"';
      if (unknown && list.includes('pc-body')) a += ' stroke-dasharray="' + _n(2 / (k > 0 ? k : 1)) + ' ' + _n(2 / (k > 0 ? k : 1)) + '"';
    } else if (p.stroke === 'none') a += ' stroke="none"';
    return a;
  }

  /** Il disegno di un connettore (con le classi del CSS) come SVG con gli ATTRIBUTI al posto delle classi, senza il suo `<svg>` esterno. */
  function inlineClasses(svg, k) {
    const src = String(svg == null ? '' : svg);
    const rootUnknown = /^<svg[^>]*class="[^"]*\bpc-unknown\b/.test(src);
    const body = src.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
    const stack = [{ unknown: rootUnknown, port: false }];
    return body.replace(/<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g, (all, close, tag, attrs, selfClose) => {
      const { unknown, port } = stack[stack.length - 1];
      if (close) { if (tag === 'g') stack.pop(); return all; }
      const m = /\sclass="([^"]*)"/.exec(attrs);
      const classes = m ? m[1] : '';
      const rest = attrs.replace(/\sclass="[^"]*"/, '');
      if (tag === 'g') {
        if (!selfClose) stack.push({ unknown: unknown || /\bpc-unknown\b/.test(classes), port: port || /\bpc-port\b/.test(classes) });
        return '<g' + rest + '>';
      }
      return '<' + tag + paintAttrs(classes, k, unknown, port) + rest + (selfClose ? '/>' : '>');
    });
  }

  const _viewBox = (svg) => { const m = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(String(svg)); return m ? { w: parseFloat(m[1]), h: parseFloat(m[2]) } : { w: 1, h: 1 }; };

  /** Un disegno in millimetri, centrato in (cx, cy) pixel, alla scala `k` (pixel per mm). */
  function placeDrawing(svg, cx, cy, wMm, hMm, k) {
    return '<g transform="translate(' + _n(cx - (wMm * k) / 2) + ' ' + _n(cy - (hMm * k) / 2) + ') scale(' + (Math.round(k * 10000) / 10000) + ')">' + inlineClasses(svg, k) + '</g>';
  }
  /** Un disegno di cui si dà la scatola in pixel: lo adatta (senza deformarlo) e lo centra. */
  function fitDrawing(svg, box) {
    const v = _viewBox(svg), s = Math.min(box.w / v.w, box.h / v.h);
    return placeDrawing(svg, box.x + box.w / 2, box.y + box.h / 2, v.w, v.h, s);
  }

  // ── Facce, fascia del telaio ───────────────────────────────────────────────────────────────
  /** La faccia di un elemento: «front» solo se dichiarata, altrimenti il retro. */
  const faceOf = (o) => (o && o.face === 'front' ? 'front' : 'rear');
  const _CARD_MODULES = Object.freeze(['line-card', 'supervisor', 'blank-card']);
  /** Una scheda di linea, un supervisor o una lastra: con gli slot dichiarati si disegna da lì, non dalla voce del retro. */
  const isCardModule = (item) => !!item && item.kind === 'module' && _CARD_MODULES.includes(item.type);

  /** Per un apparato con gli slot dichiarati: la fascia delle schede (`cardsPct`, % dell'altezza) e la quota (`y`, frazione) dove stanno ingressi e ventole di
   *  QUELLA faccia. Altrimenti null. Sul fronte la fascia c'è solo se ci sono elementi dichiarati lì (altrimenti le schede riempiono tutto). */
  function rearChassisBand(node, face) {
    const f = face === 'front' ? 'front' : 'rear';
    if (!D.normalizeChassis(node)) return null;
    const hasRest = D.normalizeInlets(node).some((i) => faceOf(i) === f) || D.rearItemsIndexed(node).some((r) => !isCardModule(r.item) && faceOf(r.item) === f);
    if (f === 'front') return hasRest ? { cardsPct: 62, y: 0.81 } : null;
    return hasRest ? { cardsPct: 62, y: 0.81 } : { cardsPct: 100, y: 0.5 };
  }

  // ── Ingressi, console, USB, ventole, moduli ────────────────────────────────────────────────
  /**
   * Gli elementi di `node` dichiarati su `face`, nella scatola `box` (pixel). Posizione = quella scritta o quella di partenza (come sullo schermo);
   * dimensioni = millimetri × `k`. Restituisce { svg, anchors } con `anchors[indice nell'elenco scritto] = {x, y}` del punto dove si attacca il cavo.
   * `band` = la fascia di un telaio (`rearChassisBand`): gli elementi non spostati partono nella fascia in basso, sotto le schede.
   */
  function faceElements(node, face, box, o) {
    o = o || {};
    const f = face === 'front' ? 'front' : 'rear';
    const k = o.k > 0 ? o.k : D.pixelsPerMm(U_PDF);
    const band = o.band || null;
    const sizeU = o.sizeU || 1;
    const anchors = {};
    let svg = '';
    const inlets = D.normalizeInlets(node).map((inlet, i) => ({ inlet, i })).filter((e) => faceOf(e.inlet) === f);
    inlets.forEach(({ inlet, i }, j) => {
      const p = D.inletPos(inlet, j);
      if (band && !(_isNum(inlet.x) && _isNum(inlet.y))) p.y = band.y;
      const mod = inlet.module === true;
      const mm = mod ? D.rearInletMm(inlet) : D.powerConnectorMm(inlet.type);
      const cx = box.x + p.x * box.w, cy = box.y + p.y * box.h;
      svg += placeDrawing(mod ? D.rearModuleSvg('psu-1u', inlet.type) : D.powerConnectorSvg(inlet.type), cx, cy, mm.w, mm.h, k);
      if (mod) {
        const a = D.rearModuleInletAnchor(inlet.type);
        anchors[i] = { x: cx - (mm.w * k) / 2 + a.x * mm.w * k, y: cy - (mm.h * k) / 2 + a.y * mm.h * k };
      } else anchors[i] = { x: cx, y: cy };
    });
    const items = D.rearItemsIndexed(node).filter((r) => faceOf(r.item) === f && !(band && isCardModule(r.item)));
    if (items.length) {
      const pos = D.rearItemPositions(items.map((r) => r.item), inlets.map((e) => e.inlet), sizeU);
      if (band) items.forEach((r, i) => { if (!(_isNum(r.item.x) && _isNum(r.item.y))) pos[i] = { x: pos[i].x, y: band.y }; });
      items.forEach((r, i) => {
        const mm = D.rearItemMm(r.item);
        svg += placeDrawing(D.rearItemSvg(r.item), box.x + pos[i].x * box.w, box.y + pos[i].y * box.h, mm.w, mm.h, k);
      });
    }
    return { svg, anchors, inletCount: inlets.length, itemCount: items.length };
  }

  // ── Le schede di un telaio modulare ────────────────────────────────────────────────────────
  const CARD_FILL = '#1c2128', CARD_STROKE = '#6b7280', PORT_FILL = '#6e7681', PORT_STROKE = '#334155', CAGE_STROKE = '#c9d1d9';

  /** Le schede (slot dichiarati) in `box`: rettangoli impilati ('h') o affiancati ('v') con il numero dello slot, le grate del supervisor, le viti delle lastre
   *  e le porte come quadratini (con il bordo argento per SFP/QSFP). `hidden(pid)` = porta nascosta. */
  function chassisCardsSvg(node, box, o) {
    o = o || {};
    const ch = D.normalizeChassis(node);
    if (!ch) return '';
    const ranges = D.slotRanges(ch), n = ch.slots.length;
    const mx = 3, my = 1.5, gap = 2;
    const area = { x: box.x + mx, y: box.y + my, w: box.w - mx * 2, h: box.h - my * 2 };
    const horiz = ch.axis !== 'v';
    const slotW = horiz ? area.w : (area.w - gap * (n - 1)) / n;
    const slotH = horiz ? (area.h - gap * (n - 1)) / n : area.h;
    let s = '';
    ch.slots.forEach((slot, i) => {
      const r = ranges[i];
      const x = horiz ? area.x : area.x + i * (slotW + gap), y = horiz ? area.y + i * (slotH + gap) : area.y;
      s += `<rect x="${_n(x)}" y="${_n(y)}" width="${_n(slotW)}" height="${_n(slotH)}" rx="1.5" fill="${CARD_FILL}" stroke="${CARD_STROKE}" stroke-width="0.5"/>`;
      if (slotH >= 7) s += `<text x="${_n(x + 3)}" y="${_n(y + Math.min(6, slotH * 0.5 + 1.5))}" font-family="Helvetica,Arial,sans-serif" font-size="${slotH >= 12 ? 5.5 : 4.2}" font-weight="700" fill="#d0d7de">${i + 1}</text>`;
      if (slot.kind === 'blank') {
        const cy = y + slotH / 2;
        s += `<circle cx="${_n(x + 9)}" cy="${_n(cy)}" r="1.4" fill="#0b0e12" stroke="#6b7280" stroke-width="0.3"/><circle cx="${_n(x + slotW - 9)}" cy="${_n(cy)}" r="1.4" fill="#0b0e12" stroke="#6b7280" stroke-width="0.3"/>`;
        return;
      }
      if (slot.kind === 'supervisor') {
        const vx = horiz ? x + 12 : x + 3, vw = horiz ? Math.min(slotW * 0.28, 60) : slotW - 6;
        const lines = Math.max(3, Math.floor(vw / 3));
        for (let v = 0; v < lines; v++) s += `<line x1="${_n(vx + v * 3)}" y1="${_n(y + slotH * 0.2)}" x2="${_n(vx + v * 3)}" y2="${_n(y + slotH * 0.8)}" stroke="#0b0e12" stroke-width="0.9"/>`;
      }
      if (!r.count) return;
      const lay = D.portLayout(ch.axis, r.count);
      const cage = slot.media === 'sfp' || slot.media === 'qsfp';
      const drawPort = (px, py, sz, portNo, pid) => {
        if (o.hidden && o.hidden(pid)) return '';
        const fill = cage ? '#11161c' : PORT_FILL, stroke = cage ? CAGE_STROKE : PORT_STROKE;
        let t = `<rect x="${_n(px)}" y="${_n(py)}" width="${_n(sz)}" height="${_n(sz)}" rx="0.6" fill="${fill}" stroke="${stroke}" stroke-width="${cage ? 0.7 : 0.35}"/>`;
        if (sz >= 4.6) t += `<text x="${_n(px + sz / 2)}" y="${_n(py + sz * 0.72)}" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="${_n(sz * 0.55)}" fill="${cage ? '#c9d1d9' : '#0d1117'}">${portNo}</text>`;
        return t;
      };
      const idOf = (p) => `${node.id}-${r.offset + p}`;
      if (horiz) {
        // Una griglia a due righe (dispari sopra, pari sotto), centrata fra il numero dello slot e il bordo.
        const cols = Math.ceil(r.count / 2);
        const gx0 = x + 16, availW = slotW - 16 - 8;
        let sz = Math.max(1.8, Math.min(6, (slotH - 3) / 2.25, (availW - (cols - 1) * 0.8) / cols));
        const gxGap = cols > 1 ? Math.min(3.2, Math.max(0.6, (availW - cols * sz) / (cols - 1))) : 0;
        const total = cols * sz + (cols - 1) * gxGap, sx = gx0 + Math.max(0, (availW - total) / 2);
        const rowGap = Math.min(2.2, Math.max(0.6, (slotH - 2 * sz) / 3));
        const sy = y + (slotH - (2 * sz + rowGap)) / 2;
        for (let p = 1; p <= r.count; p++) {
          const col = Math.floor((p - 1) / 2), row = (p - 1) % 2;
          s += drawPort(sx + col * (sz + gxGap), sy + row * (sz + rowGap), sz, p, idOf(p));
        }
      } else {
        // Affiancate: coppie (dispari a sinistra, pari a destra) per riga, in banchi uno accanto all'altro.
        const banks = lay.banks;
        const maxRows = Math.ceil(banks[0] / 2);
        const sz = Math.max(1.8, Math.min(5.4, (slotH - 12) / (maxRows * 1.3), (slotW - 6) / (banks.length * 2.5)));
        const bw = 2 * sz + 0.9, bGap = Math.max(1, Math.min(3, (slotW - 4 - banks.length * bw) / Math.max(1, banks.length)));
        const total = banks.length * bw + (banks.length - 1) * bGap, bx0 = x + Math.max(2, (slotW - total) / 2);
        let p = 0;
        banks.forEach((count, b) => {
          for (let q = 0; q < count; q++) {
            p++;
            const row = Math.floor(q / 2), side = q % 2;
            s += drawPort(bx0 + b * (bw + bGap) + side * (sz + 0.9), y + 9 + row * (sz * 1.3), sz, p, idOf(p));
          }
        });
      }
    });
    return s;
  }

  // ── PDU: la barra di prese e il cavo d'ingresso ────────────────────────────────────────────
  const OUTLET_COLOR = Object.freeze({ active: '#39d353', fault: '#f85149', inactive: '#6e7681' });

  /** Quante prese ha un apparato con prese, e le sue voci (vuote se non scritte): lo stesso conto del pannello del PDU. */
  function pduOutletList(node) {
    const source = D.pduOutletSource(node);
    const declared = D.nodeField(node, 'pduOutletCount');
    const count = D.normalizePduOutletCount(declared != null && declared !== '' ? declared : (source.length || D.DEFAULT_PDU_OUTLETS));
    return { count, items: Array.from({ length: count }, (_, i) => source[i] || {}) };
  }

  /** Il cavo d'ingresso di una PDU (la sua spina), alla scala `k`; ridotto se è più alto della barra. Null se non è dichiarato. { svg-pronto, w, h } */
  function pduInputDrawing(node, sizeU, U, k) {
    if (!node || node.type !== 'pdu') return null;
    const inlet = D.normalizeInlets(node)[0];
    if (!inlet) return null;
    const mm = D.powerConnectorMm(inlet.type);
    const room = Math.max(1, (sizeU > 0 ? sizeU : 1) * U * 0.82);
    const f = Math.min(1, room / (mm.h * k));
    return { svg: D.powerConnectorSvg(inlet.type), mm, f, w: mm.w * k * f, h: mm.h * k * f };
  }

  /**
   * La barra di prese di `node` in `region` (pixel), con il cavo d'ingresso a destra se c'è.
   * @returns {{svg:string, outlets:Array<{x:number,y:number}>}} `outlets[i]` = centro della presa i (da 0)
   */
  function pduFaceSvg(node, region, o) {
    o = o || {};
    const U = o.U || U_PDF, k = o.k > 0 ? o.k : D.pixelsPerMm(U);
    const sizeU = o.sizeU || 1;
    let s = '', stripW = region.w;
    const cord = pduInputDrawing(node, sizeU, U, k);
    if (cord) {
      const cx = region.x + region.w - cord.w / 2, cy = region.y + region.h / 2;
      s += placeDrawing(cord.svg, cx, cy, cord.mm.w, cord.mm.h, k * cord.f);
      stripW = Math.max(20, region.w - cord.w - 4);
    }
    const { count, items } = pduOutletList(node);
    const grid = D.pduOutletGrid(count);
    const pad = 2;
    s += `<rect x="${_n(region.x)}" y="${_n(region.y)}" width="${_n(stripW)}" height="${_n(region.h)}" rx="2" fill="#000000" fill-opacity="0.2" stroke="#9aa5b1" stroke-opacity="0.45" stroke-width="0.5"/>`;
    const iw = stripW - pad * 2, ih = region.h - pad * 2;
    const rows = grid.rows, cols = grid.columns;
    const rowGap = 1.2;
    let nb = 3.4;                                  // la fascia del numero sotto la presa
    let cellH = (ih - rows * nb - (rows - 1) * rowGap) / rows;
    if (cellH < 3) { nb = 0; cellH = (ih - (rows - 1) * rowGap) / rows; }
    cellH = Math.max(1.5, Math.min(11, cellH));
    const colGap = 1.2;
    const cellW = Math.max(2, Math.min((iw - (cols - 1) * colGap) / cols, cellH * 1.45, 14));
    const gw = cols * cellW + (cols - 1) * colGap, gh = rows * (cellH + nb) + (rows - 1) * rowGap;
    const gx = region.x + pad + (iw - gw) / 2, gy = region.y + pad + (ih - gh) / 2;
    const outlets = [];
    items.forEach((outlet, i) => {
      const col = i % cols, row = Math.floor(i / cols);
      const x = gx + col * (cellW + colGap), y = gy + row * (cellH + nb + rowGap);
      const status = D.pduOutletStatusState(outlet);
      s += `<rect x="${_n(x)}" y="${_n(y)}" width="${_n(cellW)}" height="${_n(cellH)}" rx="0.9" fill="${OUTLET_COLOR[status] || OUTLET_COLOR.inactive}" stroke="#4b5563" stroke-width="0.4"/>`;
      const shape = D.powerOutletSvg(D.outletType(outlet));
      if (shape && cellW >= 4 && cellH >= 3.5) s += fitDrawing(shape, { x: x + 0.5, y: y + 0.5, w: cellW - 1, h: cellH - 1 });
      if (nb) s += `<text x="${_n(x + cellW / 2)}" y="${_n(y + cellH + 2.8)}" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="3" fill="#b6bfca">${i + 1}</text>`;
      outlets.push({ x: x + cellW / 2, y: y + cellH / 2 });
    });
    return { svg: s, outlets };
  }

  // ── I cavi di alimentazione ─────────────────────────────────────────────────────────────────
  const FEED_COLORS = Object.freeze(['#f5a623', '#00d4ff', '#d946ef']);   // un colore per PDU, nell'ordine in cui compaiono

  /** La curva di un cavo: una cubica a «S» che esce dall'ingresso e arriva alla presa dalla parte da cui viene (dall'alto se la presa sta sotto), così
   *  non passa sotto la barra di prese. `minY`/`maxY` tengono la curva dentro il rack. */
  function cablePath(x1, y1, x2, y2, minY, maxY) {
    const dir = y2 >= y1 ? 1 : -1;
    const dy = Math.max(8, Math.min(60, Math.abs(y2 - y1) * 0.4));
    let c1 = y1 + dir * dy, c2 = y2 - dir * dy;
    if (_isNum(minY)) { c1 = Math.max(minY, c1); c2 = Math.max(minY, c2); }
    if (_isNum(maxY)) { c1 = Math.min(maxY, c1); c2 = Math.min(maxY, c2); }
    return 'M' + _n(x1) + ' ' + _n(y1) + ' C' + _n(x1) + ' ' + _n(c1) + ' ' + _n(x2) + ' ' + _n(c2) + ' ' + _n(x2) + ' ' + _n(y2);
  }

  /**
   * Una faccia del rack in costruzione: raccoglie dove stanno gli ingressi e le prese dei PDU, e alla fine disegna i cavi.
   * `state` = { nodes, racks }; `face` = 'front' | 'rear'.
   */
  function createFaceLayer(state, rackId, face) {
    const f = face === 'front' ? 'front' : 'rear';
    const anchors = new Map();   // `${nodeId}:${indice}` → {x, y}
    const outlets = new Map();   // `${pduId}:${indice}` → {x, y}
    const pduNames = new Map();
    return {
      face: f,
      /** Gli elementi di un apparato su questa faccia; ricorda dove stanno gli ingressi. */
      addDevice(node, box, ob) {
        const r = faceElements(node, f, box, ob);
        for (const i of Object.keys(r.anchors)) anchors.set(node.id + ':' + i, r.anchors[i]);
        return r.svg;
      },
      /** La barra di prese (e la spina d'ingresso) di un PDU; ricorda dove stanno le prese. */
      addPdu(node, region, ob) {
        const r = pduFaceSvg(node, region, ob);
        r.outlets.forEach((c, i) => outlets.set(node.id + ':' + i, c));
        pduNames.set(String(node.id), String(node.name || node.hostname || node.id));
        return r.svg;
      },
      /** I cavi (cappi cubici da ogni ingresso alla presa) e la legenda dei colori; { svg, count, feeds:[{pduId, name, color}] }. */
      cables(ob) {
        const rows = D.powerCables(state, rackId).filter((r) => r.inletIndex >= 0 && r.sameRack);
        const nodes = (state && state.nodes) || [];
        const feeds = [];
        let svg = '', count = 0;
        for (const r of rows) {
          const node = nodes.find((n) => n && String(n.id) === String(r.nodeId));
          const inlet = node ? D.normalizeInlets(node)[r.inletIndex] : null;
          if (!inlet || faceOf(inlet) !== f) continue;
          const a = anchors.get(r.nodeId + ':' + r.inletIndex), b = outlets.get(r.pduId + ':' + r.outlet);
          if (!a || !b) continue;
          if (!feeds.some((x) => x.pduId === String(r.pduId))) feeds.push({ pduId: String(r.pduId), name: pduNames.get(String(r.pduId)) || String(r.pduId), color: FEED_COLORS[feeds.length % FEED_COLORS.length] });
          const color = feeds.find((x) => x.pduId === String(r.pduId)).color;
          const d = cablePath(a.x, a.y, b.x, b.y, ob && ob.minY, ob && ob.maxY);
          svg += `<path d="${d}" fill="none" stroke="#0b0e12" stroke-width="2.6" stroke-opacity="0.35" stroke-linecap="round"/>`
            + `<path d="${d}" fill="none" stroke="${color}" stroke-width="1.4" stroke-linecap="round"${r.manual ? '' : ' stroke-dasharray="4 2"'}/>`;
          svg += `<circle cx="${_n(a.x)}" cy="${_n(a.y)}" r="1.5" fill="${color}"/><circle cx="${_n(b.x)}" cy="${_n(b.y)}" r="1.5" fill="${color}"/>`;
          count++;
        }
        return { svg, count, feeds };
      },
    };
  }

  /** La legenda dei cavi (un tratto colorato e il nome del PDU), sotto il rack, da `x` a `y`. */
  function feedsLegendSvg(feeds, x, y, label) {
    if (!feeds || !feeds.length) return '';
    let s = `<text x="${x}" y="${y + 3}" font-family="Helvetica,Arial,sans-serif" font-size="6" fill="#64748b">${_esc(label)}</text>`;
    let cx = x + 6 + String(label).length * 2.9;
    for (const fd of feeds) {
      s += `<line x1="${_n(cx)}" y1="${y}" x2="${_n(cx + 14)}" y2="${y}" stroke="${fd.color}" stroke-width="1.6" stroke-linecap="round"/>`
        + `<text x="${_n(cx + 18)}" y="${y + 3}" font-family="Helvetica,Arial,sans-serif" font-size="6" fill="#334155">${_esc(String(fd.name).slice(0, 18))}</text>`;
      cx += 24 + Math.min(18, String(fd.name).length) * 3.3;
    }
    return s;
  }

  // ── Il retro ───────────────────────────────────────────────────────────────────────────────
  const LABELS = Object.freeze({
    it: { rear: 'retro', devices: 'apparati', cables: 'Cavi di alimentazione:' },
    en: { rear: 'rear', devices: 'devices', cables: 'Power cables:' },
  });
  const _labels = (lang) => LABELS[lang === 'en' ? 'en' : 'it'];

  const _fit = (text, max) => { const s = String(text || ''); return s.length > max ? s.substring(0, Math.max(1, max - 3)) + '...' : s; };

  /** Un apparato ha qualcosa da mostrare sul retro (un elemento del retro, un telaio, le prese di un PDU)? */
  function _deviceHasRear(node) {
    if (D.rendersOutletGrid(node)) return true;
    if (D.normalizeChassis(node)) return true;
    return D.normalizeInlets(node).some((i) => faceOf(i) === 'rear') || D.rearItemsIndexed(node).some((r) => faceOf(r.item) === 'rear');
  }

  /** Il rack ha qualcosa da mostrare sul retro? Un elemento dichiarato sul retro, un telaio, un PDU, o un cavo di alimentazione (sul fronte o sul retro). */
  function rackHasRear(state, rackId, types) {
    const nodes = (state && state.nodes) || [];
    const inRack = nodes.filter((n) => n && n.rackId === rackId && types && types[n.type] && types[n.type].isRack);
    if (inRack.some(_deviceHasRear)) return true;
    return D.powerCables(state, rackId).some((r) => r.inletIndex >= 0 && r.sameRack);
  }

  /**
   * Il retro di un rack come SVG (la stessa cornice del frontale, `viewBox` incluso).
   * @param {object} o  { state:{nodes,racks}, rackId, rack, rackSize, types, lang, pdfMode, stripe(node), hidden(pid) }
   * @returns {{svg:string, cables:number, devices:number}|null}
   */
  function buildRackRearSvg(o) {
    const rack = o.rack || ((o.state && o.state.racks) || []).find((r) => r && r.id === o.rackId);
    if (!rack) return null;
    const rackSize = o.rackSize || _int(rack.sizeU, 42, 6, 60);
    const geo = rackGeometry(rackSize, o.pdfMode !== false);
    const L = _labels(o.lang);
    const devs = rackDevices(o.state.nodes, rack.id, o.types, geo);
    const k = D.pixelsPerMm(geo.U);
    const name = rack.name || rack.id;
    let s = rackFrameSvg({ geo, title: name + ' — ' + L.rear, subtitle: rackSize + 'U - ' + devs.length + ' ' + L.devices, uNumberFromTop: !!rack.uNumberFromTop });
    const layer = createFaceLayer(o.state, rack.id, 'rear');
    const labelW = 62;
    devs.forEach(({ node, sizeU, rackU, box }) => {
      const { x, y, w, h } = box;
      const stripe = _color(o.stripe ? o.stripe(node) : '', '#6e7681');   // un colore esadecimale o il grigio: la tacca non porta altro dentro l'SVG
      const label = _esc(_fit(node.name || node.hostname || node.id, 13));
      const labelX = x + 6, labelH = Math.min(16, Math.max(10, h * 0.5)), labelY = y + (h - labelH) / 2;
      s += '<g>' + `<title>${label} - U${rackU}${sizeU > 1 ? '-' + (rackU + sizeU - 1) : ''}</title>`
        + `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="2" fill="url(#rack-metal)" stroke="#111827" stroke-width="0.8"/>`
        + `<rect x="${x}" y="${y}" width="4" height="${h}" rx="1" fill="${stripe}"/>`;
      const plate = `<rect x="${labelX}" y="${_n(labelY)}" width="${labelW}" height="${_n(labelH)}" rx="2" fill="url(#rack-label-bg)" stroke="#333333" stroke-width="0.7"/>`
        + `<text x="${labelX + labelW / 2}" y="${_n(y + h / 2)}" text-anchor="middle" dominant-baseline="middle" font-family="Helvetica,Arial,sans-serif" font-size="7" font-weight="700" fill="#f8fafc">${label}</text>`;
      if (D.rendersOutletGrid(node)) {
        // Un PDU: la barra di prese e la sua spina, le stesse del frontale (ha una faccia sola).
        const rx0 = labelX + labelW + 8;
        s += layer.addPdu(node, { x: rx0, y: y + 1.5, w: x + w - 8 - rx0, h: h - 3 }, { U: geo.U, k, sizeU });
        s += plate + '</g>';
        return;
      }
      const band = rearChassisBand(node, 'rear');
      if (band) s += chassisCardsSvg(node, { x: labelX + labelW + 4, y: y + 0.5, w: x + w - 8 - (labelX + labelW + 4), h: h * band.cardsPct / 100 - 1 }, { hidden: o.hidden });
      s += plate;
      s += layer.addDevice(node, box, { k, band, sizeU });
      s += '</g>';
    });
    const cab = layer.cables({ minY: geo.top + 2, maxY: geo.top + geo.rackH - 2 });
    s += cab.svg;
    s += feedsLegendSvg(cab.feeds, geo.left, geo.top + geo.rackH + 16, L.cables);
    s += '</svg>';
    return { svg: s, cables: cab.count, devices: devs.length };
  }

  return {
    FRAME, FEED_COLORS, CLASS_PAINT, PORT_PAINT, LABELS,
    rackGeometry, deviceBox, rackDevices, rackFrameSvg,
    inlineClasses, paintAttrs, placeDrawing, fitDrawing,
    faceOf, isCardModule, rearChassisBand,
    faceElements, chassisCardsSvg, pduOutletList, pduInputDrawing, pduFaceSvg,
    cablePath, createFaceLayer, feedsLegendSvg,
    rackHasRear, buildRackRearSvg,
  };
});

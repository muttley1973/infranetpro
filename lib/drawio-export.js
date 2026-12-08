// ============================================================
// DRAWIO-EXPORT - costruzione PURA dell'XML mxGraph (draw.io / diagrams.net)
// per l'elevazione dei rack.
//
// Separa il "QUALE XML" (questa lib, pura+testabile) dal "COME scaricarlo"
// (export.js exportDrawio: raccoglie lo stato, inietta i global, fa il Blob).
// Ricalca la geometria di export.js _buildRackSVG (matematica U, porte, SFP/
// MGMT) ma emette VERI mxCell nativi -> il file .drawio e'
// pulito, editabile, ZERO artefatti (niente immagine/SVG incollato).
// NB: la tacca di stato SNMP a sinistra NON viene esportata: e' un indicatore
// LIVE e un .drawio e' una rappresentazione STATICA (sarebbe fuorviante).
//
// buildDrawioXml(model) -> stringa <mxfile> (una <diagram> per rack).
//
// model: SOLO plain-data + helper iniettati (niente DOM, niente globali):
//   racks[]   : [{ id, name, sizeU, uNumberFromTop }]
//   nodes[]   : [{ id, type, rackId, rackU, sizeU, ports, name, color,
//                  frontPanel, snmpStatus }]
//   ports     : { [pid]: { status, statusOvr, hidden, lagGroup, lagId } }
//   skins     : { [nodeId]: { image (data URI), aspect, ports:[{pid,xf,yf,wf,hf}] } }
//               (opz.) device con skin custom: faccia = immagine, porte = celle
//               native sovrapposte alle frazioni-viewBox (calcolate via getBBox
//               dal glue export.js, che ha il DOM). Con skin il grid generato e'
//               saltato (fallback totale al layout generato SOLO senza skin).
//   links[]   : [{ id, src, dst, colorOvr? }] (opz.) — src/dst = pid porta
//               (`${nodeId}-${n}`). I cavi INTRA-RACK (entrambi i capi sulla stessa
//               pagina) escono come ARCHI nativi su un LAYER separato attivabile,
//               inizialmente nascosto. I link con un capo su un altro rack/porta
//               nascosta sono saltati (niente archi penzolanti).
//   opts      : { rackUnitSize?, host?, cablesLayerName? }
//   helpers   : {
//     types,                            catalogo TYPES (isRack, sizeU, ports, mgmtEligible)
//     getRackSize(rackId) -> number,    (clamp 6..60; fallback su rack.sizeU)
//     normalizePortStatus(s) -> 'active'|'fault'|'inactive',
//     normalizeNumber(v,def,min,max),
//     hasSnmpIntegration(node) -> bool,
//     typeName(type) -> string,
//   }
//
// Costanti geometriche CALIBRATE su app.diagrams.net (round-trip reale, F0):
//   - childLayout=rack + allowGaps=1 rispetta la Y dei figli al pixel e
//     conserva gli U vuoti; la formula Y e' quella di _buildRackSVG.
//   - ricetta zero-artefatti: collapsible=0 su ogni container (niente icona-
//     fold resa come <image>) + html=0 e NIENTE whiteSpace=wrap sulle
//     etichette (testo <text> puro, niente <foreignObject>).
//
// Condivisa browser + test (UMD-lite). NON muta il model.
// ============================================================
(function (root, factory) {
  const isNode = typeof module !== 'undefined' && !!module.exports;
  const api = factory(isNode ? require('./xml-escape.js') : root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function (X) {
  'use strict';

  // --- Costanti geometriche (F0) -------------------------------------------
  const DEFAULT_U     = 20;    // px per unita' rack (draw.io default 14.8; 20 = porte leggibili)
  const MARGIN_LEFT   = 33;    // strip numeri a sinistra (rackCabinet3)
  const MARGIN_RIGHT  = 9;
  const MARGIN_TOP    = 21;
  const MARGIN_BOTTOM = 22;
  const DEVICE_W      = 260;   // larghezza faccia device (interno rack)
  const CABINET_X     = 40;
  const CABINET_Y     = 40;
  const LABEL_GAP     = 10;    // stacco etichetta-nome dal bordo destro del cabinet
  const LABEL_W       = 170;   // larghezza etichetta-nome (FUORI dal rack)
  const NAME_COLOR    = '#f8fafc';  // testo nome BIANCO (come la vista rack live, dark-only)
  const NAME_BG       = '#0d1117';  // sfondo scuro dietro al SOLO testo: leggibile su canvas scuro (si fonde) E chiaro (chip)

  // --- Colori (identici alla vista rack / _buildRackSVG) -------------------
  const STATUS_COLOR = {
    active: '#39d353', fault: '#f85149', inactive: '#6e7681',
  };
  // Le due porte «off» MISURATE dallo switch (lib/port-state.js). Vincono su
  // qualunque stato dichiarato: e' la sola parte del disegno dove parla l'apparato.
  // ⚠️ Gemelli in 01-tokens.css e export.js — guardia in test/porta-senza-link-colore.
  const SHUT_COLOR   = '#0a0d11';   // spenta a mano (`shutdown`) — una DECISIONE, quieta
  const NOLINK_COLOR = '#6e7681';   // nessun link da >=N verifiche — grigio come ogni porta vuota (STATUS_COLOR.inactive)
  const LAG_COLOR   = '#00d4ff';
  const CABLE_COLOR = '#9aa5b1';   // cavo di default (argento) SOLO quando manca colore VLAN/manuale
  const LANE_GAP    = 16;          // stacco 1a corsia cavi dal bordo SINISTRO del cabinet
  const LANE_STEP   = 7;           // passo fra corsie cavi adiacenti
  const LANE_MIN_GAP = 4;          // gap Y minimo per riusare una corsia (cavi che non si sovrappongono)
  const H_STAGGER_MIN = 4;         // passo MIN garantito fra cavi di uno stesso device (puo' sforare l'altezza del device sui device molto densi: meglio che collassarli in un blocco)
  const H_STAGGER_MAX = 14;        // passo MAX di sfalsamento verticale (i device con pochi cavi non ventagliano troppo)
  // Tabella cavi per VLAN (a destra del rack, sul layer della VLAN): click su una riga
  // -> highlight+scroll del cavo (custom action link draw.io, attivo in modalita' Vista).
  const TABLE_W      = 240;        // larghezza tabella
  const TABLE_HDR_H  = 20;         // altezza intestazione (nome VLAN)
  const TABLE_ROW_H  = 16;         // altezza riga cavo
  const TABLE_GAP_X  = 40;         // stacco della tabella dai nomi device
  const TABLE_HDR_BG = '#161b22';  // sfondo intestazione
  const TABLE_ROW_BG = '#0d1117';  // sfondo riga
  const TABLE_STROKE = '#30363d';  // bordo celle tabella
  const HL_COLOR     = '#ffd000';  // colore del lampeggio al click (ambra, alto contrasto)
  const CABLE_W      = 1.5;        // spessore base cavo (= stato "non evidenziato")
  const HL_W         = 5;          // spessore cavo EVIDENZIATO (persistente via Set Style)
  // Formato pagina: A4 verticale di default; se il contenuto non entra -> A3 verticale.
  const A4_W = 827, A4_H = 1169;
  const A3_W = 1169, A3_H = 1654;
  const DEV_FILL    = '#3a3a3a';
  const DEV_GRAD    = '#2b2b2b';
  const DEV_STROKE  = '#111827';
  const PORT_STROKE = '#334155';
  const SFP_BORDER  = '#9aa5b1';   // argento
  const MGMT_BORDER = '#00d4ff';   // ciano

  // --- Utility -------------------------------------------------------------
  // L'escape XML sta in `lib/xml-escape.js`: da quando l'SVG della mappa
  // inter-sede ne ha bisogno pure lui, tenerne una copia qui sarebbe la solita
  // definizione doppia — due funzioni identiche che divergono al primo ritocco.
  const _escXml = X.escapeXML;
  // Numero pulito per le coordinate (niente code di decimali, niente ".0").
  function _n(v) {
    const r = Math.round(v * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
  }
  function _clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }
  function _validHex(c) { return typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c); }
  // Ombreggia un hex per fattore (come _shadeHex dell'app): usato per rendere il
  // gradiente-metallo di un device colorato (node.color) coerente con _rackDeviceBg.
  function _shade(hex, f) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (!m) return hex;
    const ch = i => _clamp(Math.round(parseInt(m[i], 16) * f), 0, 255).toString(16).padStart(2, '0');
    return `#${ch(1)}${ch(2)}${ch(3)}`;
  }
  function _fit(text, max) {
    const s = String(text || '');
    return s.length > max ? s.slice(0, Math.max(1, max - 1)) + '…' : s;
  }

  // Un mxCell vertex con geometria. value viene escapato; style e' controllato
  // (nessun input utente); id viene escapato per sicurezza (i pid sono ascii).
  function _cell(id, value, style, parent, x, y, w, h) {
    return `<mxCell id="${_escXml(id)}" value="${_escXml(value)}" style="${style}" vertex="1" parent="${_escXml(parent)}">`
      + `<mxGeometry x="${_n(x)}" y="${_n(y)}" width="${_n(w)}" height="${_n(h)}" as="geometry"/>`
      + `</mxCell>`;
  }

  // --- Helper con fallback (per test senza l'app) --------------------------
  function _mkHelpers(h) {
    h = h || {};
    return {
      types: h.types || {},
      getRackSize: h.getRackSize || null,
      normalizePortStatus: h.normalizePortStatus || function (s) {
        s = String(s == null ? '' : s).toLowerCase();
        return STATUS_COLOR[s] ? s : 'inactive';
      },
      normalizeNumber: h.normalizeNumber || function (v, def, min, max) {
        let n = Number(v);
        if (!Number.isFinite(n)) n = def;
        return _clamp(Math.round(n), min, max);
      },
      hasSnmpIntegration: h.hasSnmpIntegration || function () { return false; },
      typeName: h.typeName || function (t) { return String(t || 'device'); },
      // (pi)->'shut'|'no-link'|null — lib/port-state.js, la STESSA regola del rack a
      // schermo. Iniettata e non ri-scritta qui: un disegno esportato che colora le
      // porte con criteri suoi e' la classe di bug piu' cara del progetto. Se manca,
      // il diagramma perde i due grigi ma non ne inventa altri.
      portShade: h.portShade || null,
      // (pid)->bool: lo spanning-tree tiene la porta in blocco, direttamente o come membro di un
      // Port-channel bloccato — la STESSA regola del rack (lib/port-state.js), per la diagonale.
      stpBlocked: h.stpBlocked || null,
      // (node, sizeU, box, hidden)->geometria del frontale a SLOT del cassetto ottico, o null — la STESSA di PDF e rack
      // dal vivo (lib/fiber-slot.js, iniettata: questa lib non conosce ne le file ne i connettori). Senza, il cassetto
      // si disegna come ogni pannello con LED quadrati.
      fiberFront: h.fiberFront || null,
      isAbsent: h.isAbsent || null,   // device assente all'ultima Verifica -> attenuato
      linkColor: h.linkColor || null, // (l)->hex colore VLAN/override del cavo (dalla glue, come la vista live)
      linkVlan: h.linkVlan || null,   // (l)->numero VLAN del cavo (per il layer per-VLAN)
      vlanName: h.vlanName || null,   // (vid)->nome VLAN (per nominare il layer)
    };
  }

  // Colore di una porta. Ordine: la MISURA dello switch batte tutto (una porta in
  // `shutdown` non e' verde solo perche' il documento la dice attiva), poi il LAG
  // col ciano, poi lo stato dichiarato.
  function _portColor(pi, H) {
    const shade = H.portShade ? H.portShade(pi) : null;
    if (shade === 'shut') return SHUT_COLOR;
    if (shade === 'no-link') return NOLINK_COLOR;
    const lag = !!(pi.lagGroup) || (parseInt(pi.lagId || 0, 10) > 0);
    if (lag) return LAG_COLOR;
    return STATUS_COLOR[H.normalizePortStatus(pi.statusOvr != null ? pi.statusOvr : pi.status)] || STATUS_COLOR.inactive;
  }

  // Larghezza di un blocco laterale SFP/MGMT (grid 2 righe, cella 8, gap 2, pad 6).
  function _sideW(cells) {
    if (cells <= 0) return 0;
    const cols = Math.ceil(cells / 2);
    return cols * 8 + (cols - 1) * 2 + 6;
  }

  // Blocco laterale (SFP o MGMT): grid 2 righe di celle-porta. parent = device.
  function _sideBlock(node, ports, pidList, bx, by, bw, bh, borderColor, H) {
    if (!pidList || !pidList.length) return '';
    const cols = Math.ceil(pidList.length / 2);
    const cw = 8, ch = 5, gap = 2;
    const gridW = cols * cw + (cols - 1) * gap;
    const gridH = 2 * ch + gap;
    const gx = bx + (bw - gridW) / 2;
    const gy = by + (bh - gridH) / 2;
    let out = '';
    pidList.forEach(function (pid, idx) {
      const col = Math.floor(idx / 2), row = idx % 2;
      const cx = gx + col * (cw + gap), cy = gy + row * (ch + gap);
      const pi = ports[pid] || {};
      const has = (pi.statusOvr != null || pi.status != null);
      const fill = has ? _portColor(pi, H) : 'none';
      out += _cell(pid, '', `rounded=1;fillColor=${fill};strokeColor=${borderColor};`, node.id, cx, cy, cw, ch);
      if (_stpBlocked(H, pid)) out += _stpDiag(pid, node.id, cx, cy, cw, ch);
    });
    return out;
  }

  // Porte dati principali (1..pc): 1 riga se <=8, 2 righe (dispari sopra / pari
  // sotto) se >8 — come la vista rack LIVE (front-panel `auto`: app-types.js
  // _frontPanelRows, list.length>8 -> 2 righe alternate). LED impacchettati con
  // gap LIMITATO (gapBreath, geometria di _buildRackSVG) e blocco CENTRATO — NON
  // spalmati sull'intera larghezza. Numero DENTRO il LED (font per-cifra) solo se
  // abbastanza grande (pSize>=3.6). NB: baseLayout esplicito (linear/sequential)
  // non e' ancora replicato: il caso comune (auto) e' coperto.
  // Lo spanning-tree tiene la porta in blocco (anche come membro di un Port-channel bloccato,
  // via H.stpBlocked): una diagonale da vertice a vertice del riquadro — in draw.io una porta e'
  // una scatola, non un SVG libero, quindi il segno e' un mxCell «linea» a parte. Stesso segno del
  // rack dal vivo e del PDF; la regola e' una sola (lib/port-state.js, iniettata come H.stpBlocked).
  function _stpDiag(pid, parent, x, y, w, h) {
    // Coordinate in variabili semplici: lo scanner dell'escaping prova `_n(var)` inline, non
    // `_n(aritmetica)` (cieco un livello). Sono numeri comunque, `_n` li blinda.
    const sw = Math.max(0.4, Math.min(w, h) * 0.12), d = sw / 2;
    const sx = x + d, sy = y + d, tx = x + w - d, ty = y + h - d;
    return `<mxCell id="${_escXml(pid)}__stp" style="endArrow=none;html=0;strokeColor=#11161c;strokeWidth=${_n(sw)};" edge="1" parent="${_escXml(parent)}">`
      + `<mxGeometry relative="1" as="geometry"><mxPoint x="${_n(sx)}" y="${_n(sy)}" as="sourcePoint"/>`
      + `<mxPoint x="${_n(tx)}" y="${_n(ty)}" as="targetPoint"/></mxGeometry></mxCell>`;
  }
  function _stpBlocked(H, pid) { return !!(H && typeof H.stpBlocked === 'function' && H.stpBlocked(pid)); }

  function _mainPorts(node, ports, pc, x0, w, y0, h, H) {
    if (pc <= 0 || w <= 2) return '';
    const isVisible = function (i) { return !((ports[`${node.id}-${i}`] || {}).hidden); };
    // port riceve il CENTRO (cx,cy); _cell vuole l'angolo → converto.
    const port = function (i, cx, cy, size) {
      const pid = `${node.id}-${i}`;
      const pi = ports[pid] || {};
      const digits = String(i).length;
      const val = size >= 3.6 ? String(i) : '';   // numero dentro solo se leggibile
      const fs = Math.max(3, size * (digits >= 2 ? 0.52 : 0.64));
      const style = `rounded=1;fillColor=${_portColor(pi, H)};strokeColor=${PORT_STROKE};fontSize=${_n(fs)};fontColor=#0d1117;`;
      let cell = _cell(pid, val, style, node.id, cx - size / 2, cy - size / 2, size, size);
      if (_stpBlocked(H, pid)) cell += _stpDiag(pid, node.id, cx - size / 2, cy - size / 2, size, size);
      return cell;
    };
    let out = '';
    if (pc > 8) {
      const nCols = Math.ceil(pc / 2);
      let pSize = Math.min(5.4, h * 0.42);
      const gapMin = 0.8, gapBreath = Math.min(3.5, pSize * 0.6);
      if (nCols * pSize + (nCols - 1) * gapMin > w) pSize = Math.max(2.8, (w - (nCols - 1) * gapMin) / nCols);
      const slack = nCols > 1 ? (w - nCols * pSize) / (nCols - 1) : 0;
      const gap = Math.max(gapMin, Math.min(gapBreath, slack));
      const colStep = pSize + gap;
      const total = nCols * pSize + (nCols - 1) * gap;
      const startX = x0 + Math.max(0, (w - total) / 2) + pSize / 2;
      const topY = y0 + h * 0.30, botY = y0 + h * 0.70;
      for (let j = 0; j < nCols; j++) {
        const cx = startX + j * colStep;
        const odd = 2 * j + 1, even = 2 * j + 2;
        if (isVisible(odd)) out += port(odd, cx, topY, pSize);
        if (even <= pc && isVisible(even)) out += port(even, cx, botY, pSize);
      }
    } else {
      const visible = [];
      for (let i = 1; i <= pc; i++) if (isVisible(i)) visible.push(i);
      const n = visible.length;
      if (!n) return '';
      let pSize = Math.min(7.2, h * 0.74);
      const gapMin = 1.4, gapBreath = Math.min(5.5, pSize * 0.7);
      if (n * pSize + (n - 1) * gapMin > w) pSize = Math.max(3.4, (w - (n - 1) * gapMin) / n);
      const slack = n > 1 ? (w - n * pSize) / (n - 1) : 0;
      const gap = Math.max(gapMin, Math.min(gapBreath, slack));
      const colStep = pSize + gap;
      const total = n * pSize + (n - 1) * gap;
      const startX = x0 + Math.max(0, (w - total) / 2) + pSize / 2;
      const ledY = y0 + h * 0.50;
      visible.forEach(function (i, k) { out += port(i, startX + k * colStep, ledY, pSize); });
    }
    return out;
  }

  // Il frontale a SLOT di un cassetto ottico: ogni porta e' una scatola verticale (id = pid, quindi il cavo ci si
  // aggancia come a ogni porta) con i fori del connettore dentro. Dove sta ogni cosa lo ha deciso la lib
  // (`front`: file di slot, celle, fori, numeri, gia' scalati nel riquadro); qui si emettono SOLO celle native.
  // Come sul rack dal vivo: la lastra cieca e la cella senza porta sono scatole scure senza id di porta; i fori
  // sono ellissi (o un rettangolo arrotondato, per l'MPO) SOPRA la porta e non agganciabili dai cavi. I colori
  // scuri sono gia' mescolati (il metallo del device sotto una velatura nera del 35 % e del 55 %): niente
  // trasparenze, che draw.io applica a tutta la forma.
  const FIBER_HOLE = '#0b0f14', FIBER_FERRULE = '#4b5563';   // gemelli di .fo-svg in 04-floor-rack.css
  const FIBER_EMPTY_CELL = '#262626';                         // DEV_FILL con il 35 % di nero
  const FIBER_PLATE = '#1a1a1a', FIBER_PLATE_EDGE = '#353535';
  function _fiberSlots(node, ports, front, H) {
    let out = '';
    const nid = node.id;
    let n = 0;
    front.rows.forEach(function (row) {
      row.forEach(function (s) {
        n++;
        if (s.plate) {
          out += _cell(`${nid}__plate${n}`, '', `rounded=1;arcSize=8;fillColor=${FIBER_PLATE};strokeColor=${FIBER_PLATE_EDGE};strokeWidth=0.5;`, nid, s.x, s.y, s.w, s.h);
          return;
        }
        s.cells.forEach(function (c, ci) {
          if (c.port === null) {
            out += _cell(`${nid}__empty${n}_${ci}`, '', `rounded=1;arcSize=8;fillColor=${FIBER_EMPTY_CELL};strokeColor=none;`, nid, c.x, c.y, c.w, c.h);
            return;
          }
          const pid = `${nid}-${c.port}`;
          const pi = ports[pid] || {};
          out += _cell(pid, '', `rounded=1;arcSize=8;fillColor=${_portColor(pi, H)};strokeColor=${PORT_STROKE};strokeWidth=0.5;`, nid, c.x, c.y, c.w, c.h);
          c.holes.forEach(function (hl, hi) {
            if (hl.t === 'c') {
              out += _cell(`${pid}__h${hi}`, '', `ellipse;fillColor=${FIBER_HOLE};strokeColor=none;connectable=0;`, nid, hl.cx - hl.r, hl.cy - hl.r, 2 * hl.r, 2 * hl.r);
            } else {
              const arc = Math.min(50, Math.round((hl.rx / Math.max(0.01, Math.min(hl.w, hl.h))) * 100));
              out += _cell(`${pid}__h${hi}`, '', `rounded=1;arcSize=${arc};fillColor=${hl.fer ? FIBER_FERRULE : FIBER_HOLE};strokeColor=none;connectable=0;`, nid, hl.x, hl.y, hl.w, hl.h);
            }
          });
          if (_stpBlocked(H, pid)) out += _stpDiag(pid, nid, c.x, c.y, c.w, c.h);
        });
        if (s.num) {
          const fs = Math.max(2.5, front.numFs);
          out += _cell(`${nid}__num${n}`, String(s.num.port),
            `text;html=0;strokeColor=none;fillColor=none;align=center;verticalAlign=middle;fontSize=${_n(fs)};fontColor=#d0d0d0;`,
            nid, s.x - 1, s.num.y, s.w + 2, s.num.h);
        }
      });
    });
    return out;
  }

  // Faccia skin custom: l'artwork del pannello come immagine (letterbox, aspetto
  // mantenuto = imageAspect=1, come il render live in xMidYMid meet) + celle-porta
  // NATIVE sovrapposte, posizionate dalle frazioni-viewBox (calcolate via getBBox
  // dal chiamante) e colorate per stato. parent = device.
  function _skinCells(node, ports, skin, h, H) {
    let out = _cell(`${node.id}__skin`, '',
      `shape=image;image=${skin.image};imageAspect=1;imageAlign=center;imageVerticalAlign=middle;`,
      node.id, 0, 0, DEVICE_W, h);
    const boxW = DEVICE_W, boxH = h;
    const asp = skin.aspect > 0 ? skin.aspect : (boxW / boxH);
    // Fit "meet" centrato: l'immagine riempie il box mantenendo l'aspetto.
    let rW, rH, offX, offY;
    if (boxW / boxH > asp) { rH = boxH; rW = boxH * asp; offX = (boxW - rW) / 2; offY = 0; }
    else { rW = boxW; rH = boxW / asp; offX = 0; offY = (boxH - rH) / 2; }
    (skin.ports || []).forEach(function (sp) {
      const w = sp.wf * rW, hh = sp.hf * rH;
      if (!(w > 0 && hh > 0)) return;
      const x = offX + sp.xf * rW, y = offY + sp.yf * rH;
      const pi = ports[sp.pid] || {};
      out += _cell(sp.pid, '', `rounded=1;fillColor=${_portColor(pi, H)};strokeColor=#0d1117;opacity=85;`, node.id, x, y, w, hh);
      if (_stpBlocked(H, sp.pid)) out += _stpDiag(sp.pid, node.id, x, y, w, hh);
    });
    return out;
  }

  // Geometria di un device nel cabinet: { y (relativa al cabinet), h }. Formula U
  // di _buildRackSVG. Condivisa da _deviceCells (posizione faccia) e dal routing
  // cavi (centro Y assoluto di ogni device) -> restano SEMPRE allineati.
  function _nodeGeom(node, rs, U, H) {
    const def = H.types[node.type] || {};
    const sU = H.normalizeNumber(node.sizeU != null ? node.sizeU : (def.sizeU != null ? def.sizeU : 1), 1, 1, rs);
    const rackU = H.normalizeNumber(node.rackU, 1, 1, Math.max(1, rs - sU + 1));
    return { y: MARGIN_TOP + (rs - rackU - sU + 1) * U, h: sU * U };
  }

  // Tutte le celle di un device: faccia + porte (SFP/MGMT/main) + nome esterno.
  function _deviceCells(node, ports, cabinetId, rs, U, H, skins) {
    const def = H.types[node.type] || {};
    const geom = _nodeGeom(node, rs, U, H);
    const y = geom.y, h = geom.h;
    const skin = (skins && skins[node.id] && skins[node.id].image) ? skins[node.id] : null;
    // Colore device: se node.color e' un hex valido usa il gradiente-metallo
    // ombreggiato (come _rackDeviceBg), altrimenti il metallo di default.
    let fill = DEV_FILL, grad = DEV_GRAD;
    if (_validHex(node.color)) { fill = _shade(node.color, 1.08); grad = _shade(node.color, 0.68); }
    // Il nome NON e' piu' dentro il device: la faccia interna resta libera per le
    // interfacce. `name` sopravvive SOLO come riserva-larghezza delle porte
    // (namePad piu' sotto) -> la disposizione delle porte resta INVARIATA.
    const name = skin ? '' : _fit(node.name || H.typeName(node.type), 22);
    // Presenza: device assente all'ultima Verifica -> attenuato (opacity 50, come
    // .node-absent). Guardia gia' applicata dal chiamante (macOrphan && snmp!='ok').
    const absent = H.isAbsent ? !!H.isAbsent(node) : false;

    const devStyle = `rounded=0;html=0;fillColor=${fill};gradientColor=${grad};strokeColor=${DEV_STROKE};`
      + `container=1;collapsible=0;`
      + (absent ? 'opacity=50;' : '');
    let cells = _cell(node.id, '', devStyle, cabinetId, MARGIN_LEFT, y, DEVICE_W, h);

    // Etichetta-nome ESTERNA: figlia del layer root ('1', NON del cabinet -> il
    // childLayout=rack non la tocca), a destra del cabinet, allineata al device.
    // Testo BIANCO (come la vista rack live) su sfondo-testo scuro
    // (labelBackgroundColor): leggibile sia su canvas draw.io scuro (lo sfondo si
    // fonde) sia chiaro (chip scuro). <text> + <rect> nativi (html=0, niente wrap)
    // -> ZERO artefatti. Emessa per TUTTI i device (anche con skin: comoda a lato).
    const labelName = _fit(node.name || H.typeName(node.type), 30);
    const cabRight = CABINET_X + MARGIN_LEFT + DEVICE_W + MARGIN_RIGHT;
    const lblStyle = `text;html=0;strokeColor=none;fillColor=none;align=left;verticalAlign=middle;`
      + `fontColor=${NAME_COLOR};labelBackgroundColor=${NAME_BG};fontSize=11;` + (absent ? 'opacity=50;' : '');
    cells += _cell(`${node.id}__name`, labelName, lblStyle, '1', cabRight + LABEL_GAP, CABINET_Y + y, LABEL_W, h);

    // NB: nessuna tacca di stato SNMP a sinistra. E' un indicatore LIVE (colore da
    // snmpStatus), mentre un .drawio e' una rappresentazione STATICA: congelarci uno
    // stato momentaneo sarebbe fuorviante. La barretta resta solo nella vista live.

    // Con skin: artwork + porte dallo skin; NIENTE grid generato (fallback totale
    // al layout generato SOLO senza skin, come nel render live).
    if (skin) { cells += _skinCells(node, ports, skin, h, H); return cells; }

    // Il cassetto ottico: slot verticali coi fori del connettore, non LED quadrati. La geometria arriva dalla lib
    // (H.fiberFront) per lo stesso riquadro delle porte generate (12 a sinistra, il nome a destra); chi sia un
    // cassetto lo decide lei: `null` = non e' un cassetto, o non si disegnano slot (troppi per le U, o due piani di
    // LED chiesti) e vale il disegno di sempre qui sotto.
    if (H.fiberFront) {
      const front = H.fiberFront(node, Math.round(h / U), { x: 12, y: 1, w: DEVICE_W - (name ? 56 : 8) - 12, h: h - 2 },
        function (p) { return !!((ports[`${node.id}-${p}`] || {}).hidden); });
      if (front) { cells += _fiberSlots(node, ports, front, H); return cells; }
    }

    // Porte (relative all'origine del device).
    const pcTotal = node.ports != null ? node.ports : (def.ports || 0);
    if (pcTotal > 0 && node.type !== 'cablemanager') {
      const fp = node.frontPanel || {};
      const sfpCount = fp.separateSfp ? _clamp(parseInt(fp.sfpCount, 10) || 0, 0, pcTotal) : 0;
      const mgmtCount = def.mgmtEligible ? _clamp(parseInt(fp.mgmtCount, 10) || 0, 0, 4) : 0;
      const pc = pcTotal - sfpCount;
      const sfpRight = fp.sfpRight !== false;
      const mgmtRight = fp.mgmtPosition === 'right';

      // pid dei blocchi laterali.
      const mgmtPids = [];
      for (let k = 1; k <= mgmtCount; k++) mgmtPids.push(`${node.id}-mgmt${k}`);
      const sfpPids = [];
      for (let k = 0; k < sfpCount; k++) sfpPids.push(`${node.id}-${pcTotal - sfpCount + k + 1}`);

      const namePad = name ? 56 : 8;
      const sfpW = _sideW(sfpCount), mgmtW = _sideW(mgmtCount);
      const py = 1, ph = h - 2;
      let lc = 12;                    // cursore sinistro
      let rc = DEVICE_W - namePad;    // cursore destro (verso l'interno)

      // Ordine: [MGMT-left][SFP-left][data][SFP-right][MGMT-right][nome].
      if (mgmtCount > 0 && !mgmtRight) { cells += _sideBlock(node, ports, mgmtPids, lc, py, mgmtW, ph, MGMT_BORDER, H); lc += mgmtW + 2; }
      if (sfpCount  > 0 && !sfpRight)  { cells += _sideBlock(node, ports, sfpPids,  lc, py, sfpW,  ph, SFP_BORDER,  H); lc += sfpW + 2; }
      if (mgmtCount > 0 && mgmtRight)  { rc -= mgmtW; cells += _sideBlock(node, ports, mgmtPids, rc, py, mgmtW, ph, MGMT_BORDER, H); rc -= 2; }
      if (sfpCount  > 0 && sfpRight)   { rc -= sfpW;  cells += _sideBlock(node, ports, sfpPids,  rc, py, sfpW,  ph, SFP_BORDER,  H); rc -= 2; }
      cells += _mainPorts(node, ports, pc, lc, rc - lc, py, ph, H);
    }
    return cells;
  }

  // Colore di un cavo, STESSA convenzione della vista live/topologia (export.js:
  // `colorOvr || vlanColors[vlan] || grigio`): la glue inietta H.linkColor(l) che
  // risolve override manuale + colore VLAN (dato reale, no invenzione). Fallback:
  // l'override esplicito sul record, poi argento di default. `l.color` NON dipinge:
  // è il colore del cavo (un dato, per esempio quello di NetBox), non una scelta di
  // chi disegna — la mappa non lo usa e l'export deve dire la stessa cosa.
  function _cableColor(l, H) {
    const vc = (H && typeof H.linkColor === 'function') ? H.linkColor(l) : null;
    if (_validHex(vc)) return vc;
    if (_validHex(l && l.colorOvr)) return l.colorOvr;
    return CABLE_COLOR;
  }

  // Un layer mxGraph (figlio della root '0'), inizialmente NASCOSTO (visible=0):
  // draw.io lo mostra come casella ATTIVABILE nel pannello Livelli.
  function _layerCell(id, name) {
    return `<mxCell id="${_escXml(id)}" value="${_escXml(name)}" parent="0" visible="0"/>`;
  }

  // Id STABILE di un cavo (cbl_<idlink>, fallback indice): la riga-tabella lo richiama
  // nel custom action link per evidenziarlo. Sanifico i caratteri non-parola.
  function _cblId(l, idx) {
    const raw = (l && l.id != null && l.id !== '') ? l.id : idx;
    return 'cbl_' + String(raw).replace(/[^\w.-]/g, '_');
  }

  // Un cavo come ARCO nativo: source/target = le celle-porta (id = pid). Nessuna freccia
  // (un cavo non ha verso). ANTI-SOVRAPPOSIZIONE: ogni cavo scende in una CORSIA
  // verticale dedicata a sinistra del cabinet (2 waypoint a `laneX`, tratto verticale
  // unico per corsia); esce/entra dal lato SINISTRO delle porte (exitX/entryX=0).
  // Colore = VLAN/override -> distinguibile. id STABILE -> bersaglio dell'highlight.
  function _cableEdge(l, idx, layerId, esc, color, laneX, ySrc, yDst, exitDy, entryDy) {
    const style = `endArrow=none;startArrow=none;html=0;edgeStyle=orthogonalEdgeStyle;rounded=0;`
      + `exitX=0;exitY=0.5;exitDx=0;exitDy=${_n(exitDy || 0)};entryX=0;entryY=0.5;entryDx=0;entryDy=${_n(entryDy || 0)};`
      + `strokeColor=${color};strokeWidth=${CABLE_W};`;
    const pts = `<Array as="points"><mxPoint x="${_n(laneX)}" y="${_n(ySrc)}"/><mxPoint x="${_n(laneX)}" y="${_n(yDst)}"/></Array>`;
    return `<mxCell id="${_cblId(l, idx)}" style="${style}" edge="1" parent="${_escXml(layerId)}" `
      + `source="${esc(l.src)}" target="${esc(l.dst)}"><mxGeometry relative="1" as="geometry">${pts}</mxGeometry></mxCell>`;
  }

  // Tabella cavi di UNA VLAN, sul LAYER della VLAN (compare/scompare con essa). Header =
  // nome VLAN; una riga per cavo "DevA/portA -> DevB/portB". Ogni riga porta un CUSTOM
  // ACTION LINK draw.io (`data:action/json`): al click (in modalita' Vista/lightbox) il
  // cavo diventa SPESSO e RESTA tale (Set Style su strokeWidth = una delle poche azioni
  // PERSISTENTI di draw.io; l'`highlight` invece e' solo un lampeggio transiente). E'
  // "a radio": prima azzera lo spessore di TUTTI i cavi di questa VLAN, poi ingrossa
  // SOLO quello scelto -> ne resta evidenziato uno alla volta. Click sull'INTESTAZIONE
  // = azzera (deseleziona). NB: draw.io non ha un auto-spegnimento nativo "quando
  // modifichi il cavo" (l'azione `select`, che lo farebbe, non scatta dai link); la
  // deselezione e' manuale (altra riga o header). html=0 -> ZERO artefatti.
  function _vlanTable(layerId, title, rows, x) {
    const y0 = CABINET_Y;
    const idsJson = rows.map(function (r) { return `"${r.edgeId}"`; }).join(',');
    const reset = `{"style":{"cells":[${idsJson}],"key":"strokeWidth","value":"${CABLE_W}"}}`;  // tutti i cavi -> spessore base
    const hdrStyle = `rounded=0;html=0;fillColor=${TABLE_HDR_BG};strokeColor=${TABLE_STROKE};`
      + `fontColor=${NAME_COLOR};fontSize=11;fontStyle=1;align=left;verticalAlign=middle;spacingLeft=6;`;
    // Header = azzera evidenziazioni (click sull'intestazione).
    const hdrAction = `data:action/json,{"actions":[${reset}]}`;
    const hdrCell = `<mxCell style="${hdrStyle}" vertex="1" parent="${_escXml(layerId)}">`
      + `<mxGeometry x="${_n(x)}" y="${_n(y0)}" width="${_n(TABLE_W)}" height="${_n(TABLE_HDR_H)}" as="geometry"/></mxCell>`;
    let out = `<UserObject label="${_escXml(_fit(title, 34))}" link="${_escXml(hdrAction)}" id="cbltbl_${layerId}">${hdrCell}</UserObject>`;
    const rowStyle = `rounded=0;html=0;fillColor=${TABLE_ROW_BG};strokeColor=${TABLE_STROKE};`
      + `fontColor=${NAME_COLOR};fontSize=10;align=left;verticalAlign=middle;spacingLeft=6;`;
    rows.forEach(function (r, k) {
      const y = y0 + TABLE_HDR_H + k * TABLE_ROW_H;
      const action = `data:action/json,{"actions":[`
        + reset + `,`                                                                          // 1) azzera tutti
        + `{"style":{"cells":["${r.edgeId}"],"key":"strokeWidth","value":"${HL_W}"}},`          // 2) ingrossa QUESTO (persistente)
        + `{"highlight":{"cells":["${r.edgeId}"],"color":"${HL_COLOR}","opacity":100}},`        // 3) lampeggio di conferma
        + `{"scroll":{"cells":["${r.edgeId}"],"smooth":true}}]}`;                               // 4) porta in vista
      const cell = `<mxCell style="${rowStyle}" vertex="1" parent="${_escXml(layerId)}">`
        + `<mxGeometry x="${_n(x)}" y="${_n(y)}" width="${_n(TABLE_W)}" height="${_n(TABLE_ROW_H)}" as="geometry"/></mxCell>`;
      out += `<UserObject label="${_escXml(_fit(r.label, 40))}" link="${_escXml(action)}" id="cblrow_${r.edgeId}">${cell}</UserObject>`;
    });
    return out;
  }

  // Una <diagram> (pagina): cabinet + device (layer di default) e, su un LAYER
  // separato attivabile, i cavi intra-rack come archi nativi.
  function _rackDiagram(rack, nodes, ports, U, H, skins, links, cablesName) {
    const rs = H.getRackSize ? H.getRackSize(rack.id) : _clamp(Math.round(Number(rack.sizeU) || 42), 6, 60);
    const cabinetId = `rk_${rack.id}`;
    const cabH = MARGIN_TOP + rs * U + MARGIN_BOTTOM;
    const cabW = MARGIN_LEFT + DEVICE_W + MARGIN_RIGHT;
    const numDisp = rack.uNumberFromTop ? 'descend' : 'ascend';

    const cabStyle = `shape=mxgraph.rackGeneral.rackCabinet3;rackUnitSize=${U};fillColor2=#f4f4f4;`
      + `container=1;collapsible=0;childLayout=rack;allowGaps=1;`
      + `marginLeft=${MARGIN_LEFT};marginRight=${MARGIN_RIGHT};marginTop=${MARGIN_TOP};marginBottom=${MARGIN_BOTTOM};`
      + `textColor=#666666;numDisp=${numDisp};`;

    // Corpo device (layer di default '1'): costruito PRIMA per raccogliere gli id
    // delle celle-porta realmente emesse (le porte nascoste sono gia' escluse).
    let devBody = _cell(cabinetId, `${rack.name || rack.id} (${rs}U)`, cabStyle, '1', CABINET_X, CABINET_Y, cabW, cabH);
    (nodes || [])
      .filter(function (n) { return n.rackId === rack.id && H.types[n.type] && H.types[n.type].isRack; })
      .forEach(function (n) { devBody += _deviceCells(n, ports, cabinetId, rs, U, H, skins); });

    // Cavi INTRA-RACK su layer separato attivabile: solo i link con ENTRAMBI i capi
    // fra le celle-porta emesse in QUESTA pagina. Cosi' niente archi penzolanti: i
    // link rack<->rack (capo remoto su un'altra pagina) e verso porte nascoste
    // vengono saltati. Il livello parte NASCOSTO (l'utente lo attiva quando serve).
    const emitted = new Set();
    const reId = /<mxCell id="([^"]+)"/g;
    let mm; while ((mm = reId.exec(devBody))) emitted.add(mm[1]);
    const esc = function (s) { return _escXml(String(s == null ? '' : s).trim()); };
    const rackLinks = (links || []).filter(function (l) {
      return l && emitted.has(esc(l.src)) && emitted.has(esc(l.dst));
    });

    let layerDecl = '', edges = '', tables = '', tblRows = 0;
    if (rackLinks.length) {
      // Centro Y assoluto e geometria di ogni device (routing corsie + sfalsamento).
      const nodeById = new Map();
      (nodes || []).forEach(function (n) { if (n && !nodeById.has(n.id)) nodeById.set(n.id, n); });
      const nodeOf = function (pid) { return nodeById.get(String(pid || '').split('-')[0]) || null; };
      const yCenter = function (n) { if (!n) return CABINET_Y; const g = _nodeGeom(n, rs, U, H); return CABINET_Y + g.y + g.h / 2; };
      const hasVlan = typeof H.linkVlan === 'function';
      const vlanKeyOf = function (l) {
        let vid = hasVlan ? H.linkVlan(l) : null;
        if (vid == null || vid === '') vid = hasVlan ? 1 : null;   // default/untagged -> VLAN 1
        return (vid == null) ? '_all' : String(vid);
      };
      const portLabel = function (pid, devId) {
        const s = String(pid == null ? '' : pid);
        return (devId && s.indexOf(devId + '-') === 0) ? s.slice(devId.length + 1) : s;
      };


      const devName = function (n) { return (n && n.name) || (n && n.id) || '?'; };

      // UN ARCO PER CAVO (niente bundle): la lettura "quale cavo" vive nella TABELLA per
      // VLAN (sotto); la linea mostra il percorso quando la evidenzi dalla tabella.
      const cab = rackLinks.map(function (l, i) {
        const sn = nodeOf(l.src), dn = nodeOf(l.dst);
        const yA = yCenter(sn), yB = yCenter(dn);
        const label = devName(sn) + '/' + portLabel(l.src, sn && sn.id) + ' -> ' + devName(dn) + '/' + portLabel(l.dst, dn && dn.id);
        return { l: l, i: i, sn: sn, dn: dn, yA: yA, yB: yB, top: Math.min(yA, yB), bot: Math.max(yA, yB),
          color: _cableColor(l, H), layerKey: vlanKeyOf(l), edgeId: _cblId(l, i), label: label,
          lane: 0, exitDy: 0, entryDy: 0, ySrc: yA, yDst: yB };
      });

      // SFALSAMENTO verticale: i cavi che toccano lo STESSO device escono a Y distinte
      // (passo fra H_STAGGER_MIN e H_STAGGER_MAX; sui device molto connessi il ventaglio
      // sfora l'altezza invece di collassare). exitDy/entryDy spostano uscita/entrata.
      const perDev = new Map();
      const _push = function (id, e) { let a = perDev.get(id); if (!a) { a = []; perDev.set(id, a); } a.push(e); };
      cab.forEach(function (c) { if (c.sn) _push(c.sn.id, { c: c, side: 's' }); if (c.dn) _push(c.dn.id, { c: c, side: 'd' }); });
      perDev.forEach(function (list, id) {
        const n = list.length;
        const g = _nodeGeom(nodeById.get(id), rs, U, H);
        const band = Math.max(0, g.h - 4);
        const fit  = n > 1 ? band / (n - 1) : 0;                              // passo che sta DENTRO l'altezza del device
        const step = n > 1 ? Math.min(H_STAGGER_MAX, Math.max(H_STAGGER_MIN, fit)) : 0;
        list.forEach(function (e, s) {
          const dy = (s - (n - 1) / 2) * step;
          if (e.side === 's') { e.c.exitDy = dy; e.c.ySrc = e.c.yA + dy; }
          else { e.c.entryDy = dy; e.c.yDst = e.c.yB + dy; }
        });
      });

      // Dopo lo sfalsamento il tratto verticale va da ySrc a yDst: uso QUESTI estremi
      // (non i centri) per il partizionamento in corsie -> resta fedele anche con lo sforo.
      cab.forEach(function (c) { c.top = Math.min(c.ySrc, c.yDst); c.bot = Math.max(c.ySrc, c.yDst); });

      // Corsie verticali: partizionamento a intervalli sull'asse Y -> corsie minime;
      // cavi che non si sovrappongono in Y condividono corsia (laneEnd = ultima bot).
      const laneEnd = [];
      cab.slice().sort(function (a, b) { return a.top - b.top || a.bot - b.bot; }).forEach(function (c) {
        let lane = -1;
        for (let k = 0; k < laneEnd.length; k++) { if (laneEnd[k] <= c.top - LANE_MIN_GAP) { lane = k; break; } }
        if (lane === -1) { lane = laneEnd.length; laneEnd.push(c.bot); } else { laneEnd[lane] = c.bot; }
        c.lane = lane;
      });

      // UN LAYER PER VLAN, nominato col nome VLAN (la glue inietta linkVlan/vlanName).
      // Ogni cavo va sul layer della sua VLAN -> in draw.io ogni VLAN si attiva/disattiva
      // da sola. Senza VLAN iniettata (uso base/test) resta un unico 'Cavi'.
      const layerKeys = Array.from(new Set(cab.map(function (c) { return c.layerKey; })))
        .sort(function (a, b) { return (Number(a) || 0) - (Number(b) || 0); });
      const layerById = new Map(), layerName = new Map();
      layerKeys.forEach(function (k) {
        let id, name;
        if (k === '_all') { id = `cbl_layer_${rack.id}`; name = cablesName || 'Cavi'; }
        else {
          const nm = (typeof H.vlanName === 'function' ? H.vlanName(k) : '') || '';
          id = `cbl_v${k}_${rack.id}`; name = nm || ('VLAN ' + k);
        }
        layerById.set(k, id); layerName.set(k, name);
        layerDecl += _layerCell(id, name);
      });

      // Emissione cavi: un arco per cavo. laneX = a SINISTRA del cabinet.
      cab.forEach(function (c) {
        const laneX = CABINET_X - LANE_GAP - c.lane * LANE_STEP;
        edges += _cableEdge(c.l, c.i, layerById.get(c.layerKey), esc, c.color, laneX, c.ySrc, c.yDst, c.exitDy, c.entryDy);
      });

      // TABELLE per VLAN (una per layer), TUTTE allo STESSO ancoraggio a destra dei nomi
      // device: cosi' il contenuto resta entro la larghezza A4 (tableX0+TABLE_W < 827).
      // I layer VLAN sono visibili UNO ALLA VOLTA -> le tabelle non si sovrappongono nel
      // flusso normale (se ne mostri piu' d'una si sovrappongono: e' il prezzo dell'A4).
      // Sul layer della VLAN -> compaiono con essa. Righe nell'ordine originale dei link.
      const tableX0 = CABINET_X + MARGIN_LEFT + DEVICE_W + MARGIN_RIGHT + LABEL_GAP + LABEL_W + TABLE_GAP_X;
      layerKeys.forEach(function (k) {
        const rows = cab.filter(function (c) { return c.layerKey === k; })
          .map(function (c) { return { edgeId: c.edgeId, label: c.label }; });
        if (rows.length > tblRows) tblRows = rows.length;   // tabella VLAN piu' lunga (per l'altezza pagina)
        tables += _vlanTable(layerById.get(k), layerName.get(k), rows, tableX0);
      });
    }

    // Ordine: base(0,1) + [layer cavi] + cabinet/device + archi cavi + tabelle.
    const body = `<mxCell id="0"/><mxCell id="1" parent="0"/>` + layerDecl + devBody + edges + tables;

    // Formato pagina PER RACK: A4 verticale; se il contenuto (rack alto o tabella VLAN
    // lunga) non entra in A4, passa ad A3 verticale. Ingombri: destra = nomi/tabella,
    // basso = max(cabinet, tabella VLAN piu' lunga).
    const nameRight = CABINET_X + MARGIN_LEFT + DEVICE_W + MARGIN_RIGHT + LABEL_GAP + LABEL_W;
    const contentRight = Math.max(CABINET_X + cabW, nameRight, tables ? nameRight + TABLE_GAP_X + TABLE_W : 0);
    const tableBottom = tblRows ? CABINET_Y + TABLE_HDR_H + tblRows * TABLE_ROW_H : 0;
    const contentBottom = Math.max(CABINET_Y + cabH, tableBottom);
    const fitsA4 = contentRight <= A4_W && contentBottom <= A4_H;
    const pageW = fitsA4 ? A4_W : A3_W;
    const pageH = fitsA4 ? A4_H : A3_H;
    const model = `<mxGraphModel dx="800" dy="600" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="${pageW}" pageHeight="${pageH}" math="0" shadow="0"><root>${body}</root></mxGraphModel>`;
    return `<diagram name="${_escXml(rack.name || rack.id)}" id="pg_${_escXml(rack.id)}">${model}</diagram>`;
  }

  // API pubblica.
  function buildDrawioXml(model) {
    const m = model || {};
    const racks = m.racks || [];
    const nodes = m.nodes || [];
    const ports = m.ports || {};
    const opts = m.opts || {};
    const U = Number(opts.rackUnitSize) > 0 ? Number(opts.rackUnitSize) : DEFAULT_U;
    const host = opts.host || 'InfraNetPro';
    const H = _mkHelpers(m.helpers);
    const skins = m.skins || {};   // { nodeId: { image, aspect, ports:[{pid,xf,yf,wf,hf}] } }
    const links = m.links || [];   // [{ id, src, dst, colorOvr? }] — src/dst = pid porta
    const cablesName = opts.cablesLayerName || 'Cavi';

    const diagrams = racks.map(function (r) { return _rackDiagram(r, nodes, ports, U, H, skins, links, cablesName); }).join('');
    return `<mxfile host="${_escXml(host)}">${diagrams}</mxfile>`;
  }

  return { buildDrawioXml, _escXml };
});

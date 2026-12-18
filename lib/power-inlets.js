// ============================================================
// POWER-INLETS — gli INGRESSI di alimentazione di un apparato, e CHI lo alimenta. Logica PURA.
//
// Due cose diverse, e tenute separate apposta:
//   · gli INGRESSI (`node.powerInlets`) sono ciò che la persona dichiara dell'apparato: quanti, di che connettore, quanti
//     watt al massimo, e se passano da un alimentatore ESTERNO (adattatore, RPS). Vuoto finché non li scrive: MAI «due alimentatori» presunti perché il modello è di un certo tipo;
//   · il COLLEGAMENTO «questo apparato sta sulla presa 3 del PDU A» è scritto SULLA PRESA (`connectionOvr` della presa, o
//     `connectedTo` se viene da NetBox): è il posto che c'era già, e lo legge anche il pannello del PDU. Qui lo si legge
//     dall'ALTRO lato (`connectionsTo`) invece di scriverlo una seconda volta: due copie dello stesso fatto divergono.
//
// Il giudizio (`powerSummary`) è DERIVATO da quei due fatti, e dice una cosa sola: se più collegamenti stanno sullo stesso
// PDU. Non misura i watt, non inventa soglie, non sa niente dell'UPS a monte (viene dopo: la catena).
//
// Condivisa browser + test (UMD-lite). Niente DOM: chi disegna e chi scrive sta nella UI.
// ============================================================
(function (root, factory) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const api = factory(isNode ? require('./pdu-layout.js') : root, isNode ? require('./power-connector.js') : root);
  if (isNode) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function (pdu, connector) {
  'use strict';

  const MAX_POWER_INLETS = 8;
  // Vocabolario CHIUSO: i nomi dei connettori di alimentazione di NetBox (`PowerPortTypeChoices`), per poter importare
  // senza tradurre. Quello che qui non c'è è «altro», non una parola inventata.
  const POWER_INLET_TYPES = Object.freeze([
    'iec-60320-c14', 'iec-60320-c20', 'iec-60320-c6', 'iec-60320-c8', 'iec-60320-c16', 'iec-60320-c22',
    'nema-5-15p', 'nema-5-20p', 'dc-terminal', 'hardwired', 'other',
    // I cavi d'ingresso di una PDU: le spine a bloccaggio NEMA L6 (208/230 V) e le industriali IEC 60309 blu (230 V) e rosse (400 V trifase), con i nomi di NetBox.
    'nema-l6-20p', 'nema-l6-30p', 'iec-60309-p-n-e-6h', 'iec-60309-3p-n-e-6h',
  ]);

  function _s(v) { return String(v == null ? '' : v).trim(); }
  function _norm(v) { return _s(v).toLowerCase(); }

  // Gli ingressi dichiarati, puliti. Una voce che non è un oggetto si scarta; un connettore fuori elenco diventa «non
  // indicato» (stringa vuota), mai un valore che nessun menu sa mostrare; i watt sono un intero positivo o niente.
  function normalizeInlets(node) {
    const raw = node && typeof node === 'object' && Array.isArray(node.powerInlets) ? node.powerInlets : [];
    const out = [];
    for (const r of raw.slice(0, MAX_POWER_INLETS)) {
      if (!r || typeof r !== 'object') continue;
      const w = Number.parseInt(r.maxW, 10);
      const item = {
        label: _s(r.label).slice(0, 24),
        type: POWER_INLET_TYPES.indexOf(_s(r.type)) >= 0 ? _s(r.type) : '',
        maxW: Number.isFinite(w) && w > 0 && w <= 100000 ? w : null,
        // Dichiarato, mai dedotto: l'ingresso passa da un'unità SEPARATA (adattatore da muro, RPS esterno), non dal connettore
        // dell'apparato. Solo `true` conta: ogni altro valore è «no».
        external: r.external === true,
      };
      // Dove la persona l'ha messo sul retro (frazione della scatola, centro del connettore). Il campo c'è SOLO se è stato
      // spostato: senza, vale la disposizione di partenza — e un valore fuori misura si riporta dentro i limiti.
      // Un alimentatore a MODULO (la cornice del modulo attorno all'ingresso): dichiarato, mai dedotto; solo `true` conta e «no» è l'assenza
      // del campo. Ha limiti di posizione più larghi (è largo 73,5 mm): il disegno intero lo tiene dentro il retro chi lo disegna.
      // La portata in AMPERE (quella che si legge sulla targa di una PDU): un intero positivo o niente; il campo c'è SOLO se è scritto.
      const amps = Number.parseInt(r.maxA, 10);
      if (Number.isFinite(amps) && amps > 0 && amps <= 1000) item.maxA = amps;
      if (r.module === true) item.module = true;
      // L'identita' stabile dell'ingresso (il cavo di alimentazione lo ritrova anche se cambiano nome e posto): assegnata dal cavo, mai dedotta.
      if (_s(r.id)) item.id = _s(r.id).slice(0, 40);
      // La faccia: solo «fronte» si scrive; l'assenza del campo è il retro (com'è sempre stato). Dichiarata, mai dedotta.
      if (r.face === 'front') item.face = 'front';
      const pos = r.module === true ? connector.clampLoosePos(r.x, r.y) : connector.clampInletPos(r.x, r.y);
      if (pos) { item.x = pos.x; item.y = pos.y; }
      out.push(item);
    }
    return out;
  }

  // Chi alimenta `node`: ogni presa, di ogni apparato con prese, il cui collegamento punta a lui. Si riconosce per id
  // (anche l'id NetBox dell'apparato, per i progetti importati) o per nome — gli stessi due modi con cui il pannello
  // del PDU riconosce l'apparato che sceglie. `extraNames` porta il nome mostrato, che sta nella UI e non nel documento.
  function connectionsTo(state, node, extraNames) {
    if (!state || !node || node.id == null) return [];
    const nodes = Array.isArray(state.nodes) ? state.nodes : [];
    const names = new Set([node.id, node.name, node.hostname].concat(extraNames || []).map(_norm).filter(Boolean));
    const nbId = node.source && node.source.deviceId != null ? _s(node.source.deviceId) : '';
    const rows = [];
    for (const holder of nodes) {
      if (!holder || holder.id == null || holder.id === node.id || !pdu.hasPowerOutlets(holder.type)) continue;
      pdu.pduOutletSource(holder).forEach((outlet, index) => {
        const c = pdu.pduOutletConnection(outlet);
        if (!c.connected) return;
        const porId = c.deviceId && (_s(c.deviceId) === _s(node.id) || (nbId && _s(c.deviceId) === nbId));
        const perNome = c.deviceName && names.has(_norm(c.deviceName));
        if (!porId && !perNome) return;
        rows.push({
          pduId: holder.id,
          pduName: _s(holder.name || holder.hostname || holder.id),
          outlet: index,
          label: _s(outlet && (outlet.label || outlet.name)) || ('P' + (index + 1)),
          portName: c.portName,
          manual: !!c.manual,
          imported: !!c.imported,
        });
      });
    }
    return rows.sort((a, b) => a.pduName.localeCompare(b.pduName, undefined, { sensitivity: 'base', numeric: true }) || a.outlet - b.outlet);
  }

  // I cavi di alimentazione di un rack, per DISEGNARLI dal retro. Niente di nuovo da salvare: il collegamento sta sulla presa e
  // qui si legge dall'altro lato (`connectionsTo`); si decide solo a quale INGRESSO dell'apparato arriva.
  //   · il nome scritto sulla presa (`portName`) vince, senza badare alle maiuscole: «PSU 2» va all'ingresso che si chiama così;
  //   · le prese senza nome, o con un nome che nessun ingresso porta, prendono gli ingressi rimasti liberi, nell'ordine;
  //   · se gli ingressi non bastano `inletIndex` è -1: il collegamento c'è, ma non ha un ingresso su cui appoggiarsi.
  // Il PDU deve stare nello STESSO rack dell'apparato (`sameRack`): l'altro rack non è su questo foglio.
  function powerCables(state, rackId) {
    const nodes = state && Array.isArray(state.nodes) ? state.nodes : [];
    const byId = new Map(nodes.filter(n => n && n.id != null).map(n => [_s(n.id), n]));
    const rows = [];
    for (const node of nodes) {
      if (!node || node.id == null || (rackId != null && _s(node.rackId) !== _s(rackId)) || pdu.hasPowerOutlets(node.type)) continue;
      const inlets = normalizeInlets(node);
      if (!inlets.length) continue;
      const taken = new Set();
      const mine = connectionsTo(state, node);
      const pending = [];
      const placed = [];
      for (const c of mine) {
        const key = _norm(c.portName);
        const ix = key ? inlets.findIndex((i, k) => !taken.has(k) && _norm(i.label) === key) : -1;
        if (ix >= 0) { taken.add(ix); placed.push({ c, ix }); } else pending.push(c);
      }
      for (const c of pending) {
        let ix = -1;
        for (let k = 0; k < inlets.length; k++) if (!taken.has(k)) { ix = k; break; }
        if (ix >= 0) taken.add(ix);
        placed.push({ c, ix });
      }
      for (const { c, ix } of placed) {
        const holder = byId.get(_s(c.pduId));
        rows.push({
          nodeId: node.id, inletIndex: ix, pduId: c.pduId, outlet: c.outlet, manual: c.manual,
          sameRack: !!holder && _s(holder.rackId) === _s(rackId == null ? node.rackId : rackId),
          holderRack: holder ? _s(holder.rackId) : '',   // dov'e' il PDU: un altro rack (un altro strato dell'armadio) non e' su questo foglio
        });
      }
    }
    return rows;
  }

  // I collegamenti che dalle prese dei PDU di `rackId` vanno a un apparato di un ALTRO rack (l'altro strato dell'armadio, o un
  // altro armadio): su questo foglio non ci sono, e si mostrano come un rimando. Stesso modo di riconoscere l'apparato di
  // `connectionsTo` (id, id NetBox, nome senza maiuscole).
  function outletsAway(state, rackId) {
    const nodes = state && Array.isArray(state.nodes) ? state.nodes : [];
    const byId = new Map(), byName = new Map(), byNb = new Map();
    for (const n of nodes) {
      if (!n || n.id == null) continue;
      byId.set(_s(n.id), n);
      for (const nm of [n.name, n.hostname]) { const k = _norm(nm); if (k && !byName.has(k)) byName.set(k, n); }
      if (n.source && n.source.deviceId != null) byNb.set(_s(n.source.deviceId), n);
    }
    const rows = [];
    for (const holder of nodes) {
      if (!holder || holder.id == null || _s(holder.rackId) !== _s(rackId) || !pdu.hasPowerOutlets(holder.type)) continue;
      pdu.pduOutletSource(holder).forEach((outlet, index) => {
        const c = pdu.pduOutletConnection(outlet);
        if (!c.connected) return;
        const node = (c.deviceId && (byId.get(_s(c.deviceId)) || byNb.get(_s(c.deviceId)))) || (c.deviceName && byName.get(_norm(c.deviceName))) || null;
        if (!node || node.id === holder.id || _s(node.rackId) === _s(rackId) || !_s(node.rackId)) return;
        rows.push({ pduId: holder.id, outlet: index, nodeId: node.id, nodeName: _s(node.name || node.hostname || node.id), nodeRack: _s(node.rackId), portName: c.portName, manual: !!c.manual });
      });
    }
    return rows;
  }

  // Le prese libere o no, per il menu «collega a una presa»: per ogni apparato con prese, le sue righe con chi le tiene.
  // `holderOf(pduId, index)` dice chi sta già su una presa (o '' se è libera): la UI lo ricava da `connectionsTo`.
  function outletChoices(state, types, takenBy) {
    const nodes = state && Array.isArray(state.nodes) ? state.nodes : [];
    const racks = new Map((state && Array.isArray(state.racks) ? state.racks : []).filter(r => r && r.id != null).map(r => [_s(r.id), r]));
    const out = [];
    for (const holder of nodes) {
      if (!holder || holder.id == null || !pdu.hasPowerOutlets(holder.type)) continue;
      const source = pdu.pduOutletSource(holder);
      // `spec` prima del nodo (pdu.nodeField): dopo la compattazione il numero di prese sta lì, e non sul nodo. Letto dal nodo,
      // un PDU con una sola presa già scritta (`powerOutlets` ha UNA voce) sembrava avere una presa sola.
      const declared = pdu.nodeField(holder, 'pduOutletCount');
      const count = pdu.normalizePduOutletCount(declared != null && declared !== '' ? declared : (source.length || pdu.DEFAULT_PDU_OUTLETS));
      const rack = holder.rackId != null && racks.get(_s(holder.rackId));
      const list = [];
      for (let i = 0; i < count; i++) {
        const o = source[i] || {};
        list.push({ index: i, label: _s(o.label || o.name) || ('P' + (i + 1)), takenBy: takenBy ? _s(takenBy(holder.id, i)) : '' });
      }
      out.push({ pduId: holder.id, pduName: _s(holder.name || holder.hostname || holder.id), rackName: rack ? _s(rack.name || rack.id) : '', outlets: list });
    }
    return out.sort((a, b) => a.rackName.localeCompare(b.rackName, undefined, { sensitivity: 'base', numeric: true })
      || a.pduName.localeCompare(b.pduName, undefined, { sensitivity: 'base', numeric: true }));
  }

  // Il giudizio: DERIVATO da ingressi dichiarati e collegamenti letti. `redundancy`:
  //   'unknown'  niente da dire (nessun collegamento)
  //   'single'   un collegamento e un solo ingresso (o nessun ingresso dichiarato)
  //   'partial'  un collegamento ma gli ingressi dichiarati sono di più
  //   'samePdu'  due o più collegamenti, tutti sullo stesso PDU: se si spegne, si spegne l'apparato
  //   'multiPdu' collegamenti su due o più PDU diversi
  function powerSummary(inlets, conns) {
    const declared = Array.isArray(inlets) ? inlets.length : 0;
    const list = Array.isArray(conns) ? conns : [];
    const connected = list.length;
    const pdus = new Set(list.map(c => _s(c.pduId))).size;
    let redundancy = 'unknown';
    if (connected >= 2) redundancy = pdus >= 2 ? 'multiPdu' : 'samePdu';
    else if (connected === 1) redundancy = declared >= 2 ? 'partial' : 'single';
    const external = Array.isArray(inlets) ? inlets.filter(i => i && i.external === true).length : 0;
    return { declared, external, connected, pdus, missing: Math.max(0, declared - connected), redundancy };
  }

  // I collegamenti PoE: una cavo con classe PoE (802.3af/at/bt) fra una porta di `node` e quella di un apparato che può
  // alimentare (`canSource`: la UI decide, qui non si sa che cosa sia un tipo). `nodeOfPid` risolve una porta nel suo nodo.
  function poeSources(links, nodeOfPid, node, canSource) {
    if (!Array.isArray(links) || !node || typeof nodeOfPid !== 'function') return [];
    const rows = [];
    for (const l of links) {
      const cls = l && l.poe && l.poe !== 'none' ? _s(l.poe) : '';
      if (!cls) continue;
      const a = nodeOfPid(l.src), b = nodeOfPid(l.dst);
      if (!a || !b) continue;
      const mine = a.id === node.id ? [l.src, l.dst, b] : b.id === node.id ? [l.dst, l.src, a] : null;
      if (!mine || mine[2].id === node.id) continue;
      if (typeof canSource === 'function' && !canSource(mine[2])) continue;
      rows.push({ poe: cls, fromId: mine[2].id, fromPid: mine[1], toPid: mine[0] });
    }
    return rows;
  }

  return { MAX_POWER_INLETS, POWER_INLET_TYPES, normalizeInlets, connectionsTo, powerCables, outletsAway, outletChoices, powerSummary, poeSources };
});

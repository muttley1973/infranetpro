// ============================================================
// POWER-CABLE — il cavo di alimentazione come OGGETTO: da una presa di un PDU/UPS all'ingresso di un apparato. Logica PURA.
//
// Tre cose, e ognuna sta in un posto solo:
//   · CHI è collegato a COSA sta SULLA PRESA (`connectionOvr`, o `connectedTo` se viene da NetBox): lo scrive il pannello del PDU
//     e lo legge anche questo file, da lì. Non esiste una seconda copia del collegamento «vivo».
//   · I DATI DEL CAVO (tipo, lunghezza, colore, nota) stanno in `state.powerCables`, un record per cavo, scritti dalla persona.
//     Niente si deduce e niente si inventa: un campo vuoto resta vuoto.
//   · Il record ricorda anche la COPPIA presa–ingresso come la persona l'ha lasciata (`a`, `b`, con id stabili e il nome di allora):
//     serve a UNA cosa, `restorePatch`, che rimette sulla presa il collegamento registrato quando la presa dice altro (un
//     riordino, un reimport, una mano sbagliata). Si confronta, non si sovrascrive da solo.
//
// I cavi che già esistono (le prese già collegate) compaiono nell'elenco anche SENZA record, con i campi vuoti: un progetto di ieri
// si apre senza perdere niente e senza scrivere niente. Il record nasce solo quando la persona scrive un dato (`adoptCable`).
//
// Predisposto per ciò che verrà (ramo A/B, ampere, carico della PDU): il record è un oggetto aperto, e `a`/`b` tengono già gli id
// stabili di presa e ingresso su cui agganciarlo. Qui non c'è niente di quei campi.
//
// Condivisa browser + test (UMD-lite). Niente DOM.
// ============================================================
(function (root, factory) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const api = factory(isNode ? require('./pdu-layout.js') : root, isNode ? require('./power-inlets.js') : root);
  if (isNode) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function (pdu, inl) {
  'use strict';

  // Vocabolario CHIUSO dei colori del cavo (slug; le parole le mette la UI). Ciò che qui non c'è è «altro», non un colore inventato.
  const CABLE_COLORS = Object.freeze(['black', 'gray', 'white', 'red', 'blue', 'yellow', 'green', 'orange', 'violet', 'other']);
  const MAX_TYPE = 40, MAX_NOTE = 200, MAX_LENGTH_M = 1000;

  function _s(v) { return String(v == null ? '' : v).trim(); }
  function _norm(v) { return _s(v).toLowerCase(); }
  const _nodes = (state) => (state && Array.isArray(state.nodes) ? state.nodes : []);
  const _byId = (state, id) => _nodes(state).find((n) => n && _s(n.id) === _s(id)) || null;
  const _nodeName = (n) => (n ? _s(n.name || n.hostname || n.id) : '');
  const _outlets = (holder) => (holder ? pdu.pduOutletSource(holder) : []);
  // Il nome con cui si legge una presa: l'etichetta o il nome che porta, altrimenti il posto («P3»).
  const _outletLabel = (outlet, index) => _s(outlet && (outlet.label || outlet.name)) || ('P' + (index + 1));

  // Un record, pulito. Un record senza i due capi riconoscibili si scarta; i campi fuori misura si tolgono, mai si correggono a caso.
  function normalizeCable(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const a = raw.a && typeof raw.a === 'object' ? raw.a : {}, b = raw.b && typeof raw.b === 'object' ? raw.b : {};
    const id = _s(raw.id).slice(0, 40);
    if (!id || !_s(a.nodeId) || !_s(b.nodeId) || (!_s(a.outletId) && !_s(a.label)) || (!_s(b.inletId) && !_s(b.label))) return null;
    const rec = {
      id,
      a: { nodeId: _s(a.nodeId), outletId: _s(a.outletId).slice(0, 40), label: _s(a.label).slice(0, 40) },
      b: { nodeId: _s(b.nodeId), inletId: _s(b.inletId).slice(0, 40), label: _s(b.label).slice(0, 40) },
    };
    const type = _s(raw.type).slice(0, MAX_TYPE);
    if (type) rec.type = type;
    const len = Number(String(raw.lengthM == null ? '' : raw.lengthM).replace(',', '.'));
    if (_s(raw.lengthM) !== '' && Number.isFinite(len) && len > 0 && len <= MAX_LENGTH_M) rec.lengthM = Math.round(len * 100) / 100;
    if (CABLE_COLORS.indexOf(_s(raw.color)) >= 0) rec.color = _s(raw.color);
    const note = _s(raw.note).slice(0, MAX_NOTE);
    if (note) rec.note = note;
    return rec;
  }

  function cableRecords(state) {
    const raw = state && Array.isArray(state.powerCables) ? state.powerCables : [];
    const seen = new Set();
    const out = [];
    for (const r of raw) {
      const rec = normalizeCable(r);
      if (!rec || seen.has(rec.id)) continue;   // un id si usa una volta sola
      seen.add(rec.id);
      out.push(rec);
    }
    return out;
  }

  // La presa del record: per id (quello che non cambia quando si riordinano le prese), poi per nome sul STESSO apparato.
  function _findOutlet(holder, rec) {
    const list = _outlets(holder);
    const id = _s(rec.a.outletId);
    let i = id ? list.findIndex((o) => o && _s(o.id) === id) : -1;
    if (i < 0 && rec.a.label) i = list.findIndex((o, k) => _norm(_outletLabel(o, k)) === _norm(rec.a.label));
    return i < 0 ? null : { index: i, outlet: list[i] };
  }
  // L'ingresso del record: per id, poi per nome.
  function _findInlet(node, rec) {
    const list = inl.normalizeInlets(node);
    const id = _s(rec.b.inletId);
    let i = id ? list.findIndex((x) => _s(x.id) === id) : -1;
    if (i < 0 && rec.b.label) i = list.findIndex((x) => _norm(x.label) === _norm(rec.b.label));
    return i < 0 ? null : { index: i, inlet: list[i] };
  }

  // Quello che la persona legge sul cavo: i nomi dei due capi come stanno ADESSO.
  function _ends(state, holder, outletIndex, node, inletIndex) {
    const outlets = _outlets(holder);
    const inlets = node ? inl.normalizeInlets(node) : [];
    return {
      holderName: _nodeName(holder), outletLabel: outlets[outletIndex] ? _outletLabel(outlets[outletIndex], outletIndex) : '', outletNo: outletIndex + 1,
      nodeName: _nodeName(node), inletLabel: inlets[inletIndex] ? _s(inlets[inletIndex].label) : '', inletNo: inletIndex + 1,
      inletType: inlets[inletIndex] ? inlets[inletIndex].type : '',
      outletType: outlets[outletIndex] ? _s(outlets[outletIndex].type) : '',
    };
  }

  /**
   * Tutti i cavi di alimentazione del progetto: quelli che le prese dicono (anche senza record) e i record la cui presa non è più
   * collegata. Ogni voce: { id, record, holderId, outletIndex, outletId, nodeId, inletIndex, inletId, status, live, ...nomi }.
   * `status`: 'ok' (la presa dice quello che il record dice, o non c'è record), 'moved' (la presa è collegata ad altro),
   * 'unplugged' (la presa non è più collegata), 'gone' (l'apparato o la presa registrati non esistono più).
   * Non scrive niente.
   */
  function cableList(state) {
    const rows = inl.powerCables(state, null);
    const records = cableRecords(state);
    const used = new Set();
    const out = [];
    for (const r of rows) {
      const holder = _byId(state, r.pduId), node = _byId(state, r.nodeId);
      if (!holder || !node) continue;
      const outlet = _outlets(holder)[r.outlet];
      const outletId = _s(outlet && outlet.id);
      const inlets = inl.normalizeInlets(node);
      const inletId = r.inletIndex >= 0 ? _s(inlets[r.inletIndex] && inlets[r.inletIndex].id) : '';
      // Il record di QUESTA presa: per id, poi per nome sullo stesso apparato.
      const rec = records.find((x) => !used.has(x.id) && _s(x.a.nodeId) === _s(holder.id) && ((outletId && x.a.outletId === outletId) || (!x.a.outletId && _norm(x.a.label) === _norm(_outletLabel(outlet, r.outlet))) || (!outletId && x.a.label && _norm(x.a.label) === _norm(_outletLabel(outlet, r.outlet))))) || null;
      if (rec) used.add(rec.id);
      const sameEnd = rec ? (_s(rec.b.nodeId) === _s(node.id) && (rec.b.inletId ? rec.b.inletId === inletId : _norm(rec.b.label) === _norm(r.inletIndex >= 0 ? inlets[r.inletIndex].label : ''))) : true;
      out.push(Object.assign({
        id: rec ? rec.id : 'pc:' + _s(holder.id) + ':' + (outletId || ('o' + r.outlet)),
        record: rec,
        holderId: holder.id, outletIndex: r.outlet, outletId,
        nodeId: node.id, inletIndex: r.inletIndex, inletId,
        manual: !!r.manual, sameRack: !!r.sameRack,
        status: sameEnd ? 'ok' : 'moved',
        live: true,
      }, _ends(state, holder, r.outlet, node, r.inletIndex)));
    }
    // I record che nessuna presa collegata ha raccolto: la presa c'è ma non è più collegata, oppure non c'è più niente.
    for (const rec of records) {
      if (used.has(rec.id)) continue;
      const holder = _byId(state, rec.a.nodeId), node = _byId(state, rec.b.nodeId);
      const fo = holder ? _findOutlet(holder, rec) : null, fi = node ? _findInlet(node, rec) : null;
      const base = {
        id: rec.id, record: rec,
        holderId: holder ? holder.id : rec.a.nodeId, outletIndex: fo ? fo.index : -1, outletId: fo ? _s(fo.outlet.id) : rec.a.outletId,
        nodeId: node ? node.id : rec.b.nodeId, inletIndex: fi ? fi.index : -1, inletId: fi ? _s(fi.inlet.id) : rec.b.inletId,
        manual: false, sameRack: !!(holder && node && _s(holder.rackId) === _s(node.rackId)),
        status: fo && fi ? 'unplugged' : 'gone',
        live: false,
      };
      const ends = _ends(state, holder, fo ? fo.index : -1, node, fi ? fi.index : -1);
      // Quello che non si ritrova si legge dal nome registrato.
      if (!fo) ends.outletLabel = rec.a.label;
      if (!fi) ends.inletLabel = rec.b.label;
      ends.holderName = ends.holderName || '';
      ends.nodeName = ends.nodeName || '';
      out.push(Object.assign(base, ends));
    }
    return out;
  }

  /** Un cavo per id (di un record o derivato). */
  function cableEntry(state, id) {
    const key = _s(id);
    return key ? cableList(state).find((c) => c.id === key) || null : null;
  }

  /** Il cavo che parte da una presa, per posto: lo cerca la UI quando si clicca il cavo disegnato. */
  function cableAtOutlet(state, holderId, outletIndex) {
    return cableList(state).find((c) => _s(c.holderId) === _s(holderId) && c.outletIndex === Number(outletIndex)) || null;
  }

  function _uid() { return Math.random().toString(36).slice(2, 8) + Date.now().toString(36).slice(-3); }

  /**
   * Fa nascere il record di un cavo che c'è solo come collegamento: dà un id stabile alla presa e all'ingresso (se non l'hanno) e
   * registra la coppia COME STA ADESSO. Scrive su `state`: chi chiama fa prima la foto per l'annulla. Se il record c'è già lo torna.
   * Un cavo senza ingresso su cui appoggiarsi non ha capo B: niente record (`null`).
   */
  function adoptCable(state, entry) {
    if (!state || !entry || !entry.live) return entry && entry.record ? entry.record : null;
    if (entry.record) return entry.record;
    const holder = _byId(state, entry.holderId), node = _byId(state, entry.nodeId);
    if (!holder || !node || entry.inletIndex < 0) return null;
    const outlets = _outlets(holder);
    let outlet = outlets[entry.outletIndex];
    if (!outlet || typeof outlet !== 'object') return null;
    if (!_s(outlet.id)) outlet.id = 'po_' + _uid();
    const rawInlets = (Array.isArray(node.powerInlets) ? node.powerInlets : []).slice(0, inl.MAX_POWER_INLETS).filter((r) => r && typeof r === 'object');
    const rawInlet = rawInlets[entry.inletIndex];
    if (!rawInlet) return null;
    if (!_s(rawInlet.id)) rawInlet.id = 'pi_' + _uid();
    const rec = {
      id: 'cab_' + _uid(),
      a: { nodeId: _s(holder.id), outletId: _s(outlet.id), label: _outletLabel(outlet, entry.outletIndex) },
      b: { nodeId: _s(node.id), inletId: _s(rawInlet.id), label: _s(rawInlet.label) },
    };
    if (!Array.isArray(state.powerCables)) state.powerCables = [];
    state.powerCables.push(rec);
    return rec;
  }

  /**
   * Scrive UN dato del cavo. Il campo si pulisce come in `normalizeCable` (una lunghezza fuori misura o un colore fuori elenco non si
   * scrive); un campo svuotato si toglie dal record. Ritorna il record, o `null` se il dato non entra / il cavo non ha un capo B.
   */
  function setCableField(state, entry, field, value) {
    if (['type', 'lengthM', 'color', 'note'].indexOf(field) < 0) return null;
    const found = adoptCable(state, entry);
    if (!found) return null;
    // I record letti sono COPIE pulite: si scrive sull'oggetto vero, quello che sta nel progetto.
    const rec = (state.powerCables || []).find((r) => r && _s(r.id) === found.id);
    if (!rec) return null;
    const clean = normalizeCable(Object.assign({}, rec, { [field]: value }));
    if (!clean) return null;
    if (_s(value) === '') delete rec[field];
    else if (clean[field] !== undefined) rec[field] = clean[field];
    else return null;   // il valore non è valido (colore fuori elenco, lunghezza assurda): resta com'era
    return rec;
  }

  /**
   * Cosa scrivere sulla presa per rimettere il cavo come registrato. Non scrive: ritorna
   * { ok:true, holderId, outletIndex, connectionOvr:{deviceId,deviceName,portName} } oppure { ok:false, reason }.
   *   reason: 'no-record' (non c'è niente di registrato) · 'no-outlet' (la presa non si ritrova per id né per nome) ·
   *   'no-device' (l'apparato registrato non c'è più) · 'no-inlet' (l'ingresso registrato non si ritrova) · 'already' (la presa dice già così).
   */
  function restorePatch(state, entry) {
    const rec = entry && entry.record;
    if (!rec) return { ok: false, reason: 'no-record' };
    const holder = _byId(state, rec.a.nodeId);
    const found = holder ? _findOutlet(holder, rec) : null;
    if (!found) return { ok: false, reason: 'no-outlet' };
    const node = _byId(state, rec.b.nodeId);
    if (!node) return { ok: false, reason: 'no-device' };
    const inlet = _findInlet(node, rec);
    if (!inlet) return { ok: false, reason: 'no-inlet' };
    const cur = pdu.pduOutletConnection(found.outlet);
    const want = { deviceId: _s(node.id), deviceName: _nodeName(node), portName: _s(inlet.inlet.label) };
    if (cur.connected && _s(cur.deviceId) === want.deviceId && _norm(cur.portName) === _norm(want.portName)) return { ok: false, reason: 'already' };
    return { ok: true, holderId: holder.id, outletIndex: found.index, outletId: _s(found.outlet.id), connectionOvr: want };
  }

  // ── i due capi, per un adesivo che resta attaccato (QR sulle etichette) ────────────────────────────
  // Un capo è l'apparato più il suo posto: l'id stabile della presa o dell'ingresso quando c'è, e sempre il numero. L'id del cavo non
  // serve: quello di un cavo senza record cambia quando il record nasce.
  /** I due capi di un cavo di `cableList`: { a:{nodeId,outletId,no}, b:{nodeId,inletId,no} }. `no` 0 = posto non noto. */
  function powerEnds(c) {
    return {
      a: { nodeId: _s(c.holderId), outletId: _s(c.outletId), no: c.outletIndex + 1 },
      b: { nodeId: _s(c.nodeId), inletId: _s(c.inletId), no: c.inletIndex + 1 },
    };
  }
  // Stessa presa: per id quando tutti e due lo hanno (le prese riordinate restano quelle), altrimenti per posto.
  const sameOutlet = (x, y) => x.nodeId === y.nodeId && (x.outletId && y.outletId ? x.outletId === y.outletId : x.no === y.no);
  // Stesso ingresso: un ingresso non dichiarato alla stampa (0) non contraddice quello scritto dopo.
  const sameInlet = (x, y) => x.nodeId === y.nodeId && (x.inletId && y.inletId ? x.inletId === y.inletId : !x.no || !y.no || x.no === y.no);
  const samePowerEnds = (x, y) => sameOutlet(x.a, y.a) && sameInlet(x.b, y.b);

  /** Come si leggono OGGI i due capi stampati, anche se non sono più collegati fra loro. Un apparato che non c'è più ha nome ''. */
  function describePowerEnds(state, ends) {
    const holder = _byId(state, ends.a.nodeId), node = _byId(state, ends.b.nodeId);
    const outlets = _outlets(holder), inlets = node ? inl.normalizeInlets(node) : [];
    let o = ends.a.outletId ? outlets.findIndex((x) => x && _s(x.id) === ends.a.outletId) : -1;
    if (o < 0) o = ends.a.no - 1;
    let i = ends.b.inletId ? inlets.findIndex((x) => _s(x.id) === ends.b.inletId) : -1;
    if (i < 0) i = ends.b.no - 1;
    return {
      holderId: ends.a.nodeId, holderName: _nodeName(holder), outletLabel: outlets[o] ? _outletLabel(outlets[o], o) : '', outletNo: o + 1,
      deviceId: ends.b.nodeId, deviceName: _nodeName(node), inletLabel: inlets[i] ? _s(inlets[i].label) : '', inletNo: i + 1,
    };
  }

  return { powerEnds, sameOutlet, sameInlet, samePowerEnds, describePowerEnds, CABLE_COLORS, normalizeCable, cableRecords, cableList, cableEntry, cableAtOutlet, adoptCable, setCableField, restorePatch };
});

// ============================================================
// CABLE-LABELS — costruzione PURA delle righe etichetta cavo
// (P1.3 export etichette, sessione 23).
//
// Unica sorgente di verita' per CSV ed export PDF etichette: separa il
// "QUALI dati" (questa lib) dal "COME stamparli" (export.js per il CSV,
// server/label-sheet.js per il PDF). Niente duplicazione della mappatura
// link → riga; la logica e' testabile in Node.
//
// buildCableLabelRows(model) → [ rowDescriptor ]
//
//   row = {
//     id, label, from, to, color, lengthM (number|null), cableType,
//     vlan (number|null), vlanName, isPermanent (bool),
//     installedAt, installedBy, notes
//   }
//
// model: SOLO plain-data + helper iniettati (niente DOM, niente globali):
//   links[]
//   helpers: {
//     nodeByPortId(pid) → node|undefined,
//     cableAutoLabel(link) → string   (label calcolata se manca l.label),
//     linkVlan(link) → number,        (VLAN dominante; 1/0 = nessuna)
//     vlanNames: { [vlan]: name } | undefined,
//     roomName(node) → string         (nome stanza che contiene il node, '' se nessuna)
//   }
//
// buildPowerCableLabelRows(rows, words, opts) → [ rowDescriptor ]   (stessa forma, per i cavi di ALIMENTAZIONE)
//   Una etichetta per cavo, su DUE righe — «PDU-A · presa 3» e «-> SRV-01 · ingresso 1» — le stesse che legge la scheda del cavo
//   (lib/power-cable-report.js `labelLines`). `rows` = righe di buildPowerCableReport; `opts.copies` = quante etichette per cavo.
//   Tipo, lunghezza, colore e nota ci sono SOLO se la persona li ha scritti. CSV e PDF (Avery / Dymo / generico) partono da qui.
//
// Ricalca la logica gia' presente in export.js _buildPdfReportData (cavi).
// Condivisa browser + test (UMD-lite). NON muta il model.
// ============================================================
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  // "sw-001-24" → "24" (la porta e' tutto cio' che segue il primo id-nodo).
  function _portSuffix(pid) {
    return String(pid == null ? '' : pid).split('-').slice(1).join('-');
  }

  // Il nome di una presa RADIO sta sul modello (`node.radios[i].label`, scritto a
  // mano o importato dal DCIM), non nel pid: la risoluzione e' UNA sola, in
  // lib/radio.js. Risolta alla chiamata perche' nel browser radio.js e' caricato
  // DOPO questo file. null = non e' una radio, o non ha nome.
  function _radioLabel(node, pid) {
    const api = (typeof module !== 'undefined' && module.exports) ? require('./radio.js') : root;
    const fn = api && api.radioLabelForPid;
    return (typeof fn === 'function') ? fn(node, pid) : null;
  }

  // Una radio si stampa col suo nome, senza la "P" delle porte numeriche.
  function _endpointName(node, pid) {
    const name = node && node.name ? node.name : '?';
    const radio = _radioLabel(node, pid);
    return radio ? `${name} ${radio}` : `${name} P${_portSuffix(pid)}`;
  }

  // Il colore del filo come lo vede chi guarda l'etichetta (pallino): parole del vocabolario del cavo → esadecimale.
  const POWER_COLOR_HEX = Object.freeze({
    black: '#111111', gray: '#808080', white: '#e5e7eb', red: '#dc2626', blue: '#2563eb',
    yellow: '#eab308', green: '#16a34a', orange: '#ea580c', violet: '#7c3aed',
  });
  const MAX_COPIES = 99;

  function _copies(n) {
    const v = Math.floor(Number(n));
    return Number.isFinite(v) ? Math.min(MAX_COPIES, Math.max(1, v)) : 1;
  }

  function _powerReport() {
    const api = (typeof module !== 'undefined' && module.exports) ? require('./power-cable-report.js') : root;
    return api && api.labelLines ? api : null;
  }

  function buildPowerCableLabelRows(rows, words, opts) {
    const rep = _powerReport();
    const n = _copies(opts && opts.copies);
    const out = [];
    for (const r of (Array.isArray(rows) ? rows : [])) {
      if (!r) continue;
      const two = rep ? rep.labelLines(r, words) : [String(r.holderName || ''), '→ ' + String(r.deviceName || '')];
      const row = {
        id:          r.id || '',
        label:       two[0],
        customLabel: two[0],
        from:        two[1].replace(/→/g, '->'),   // Helvetica non ha la freccia: sul foglio è «->»
        to:          '',
        flagSecond:  two[1].replace(/→/g, '->'),   // la bandierina ripete DUE righe: senza la seconda non si sa dove va il cavo
        color:       POWER_COLOR_HEX[r.color] || '',
        colorName:   r.color || '',
        lengthM:     r.lengthM != null ? r.lengthM : null,
        cableType:   r.cableType || '',
        vlan:        null,
        vlanName:    '',
        isPermanent: null,
        installedAt: '',
        installedBy: '',
        notes:       r.note || '',
        room:        r.rack || '',
      };
      for (let i = 0; i < n; i++) out.push(Object.assign({}, row));
    }
    return out;
  }

  // I campi opzionali dell'etichetta di alimentazione: nome per il PDF (label-sheet) → colonna del CSV.
  const POWER_LABEL_FIELDS = Object.freeze(['tipo_cavo', 'lunghezza', 'colore', 'note']);

  /**
   * Il CSV per il mail-merge (Avery Design&Print, Dymo Connect, Word): [intestazioni, ...righe]. Sempre `riga1` e `riga2`
   * (le due righe dell'etichetta); poi, SE scelti, tipo, lunghezza, colore (con la parola di `words.color`) e nota.
   */
  function powerCableLabelCsv(labelRows, fields, words) {
    const f = fields instanceof Set ? fields : new Set(fields || []);
    const w = words || {};
    /** @type {Array<[string, (r: any) => any]>} */
    const cols = [['riga1', (r) => r.label], ['riga2', (r) => r.from]];
    if (f.has('tipo_cavo'))  cols.push(['tipo_cavo',   (r) => r.cableType]);
    if (f.has('lunghezza'))  cols.push(['lunghezza_m', (r) => (r.lengthM != null ? String(r.lengthM) : '')]);
    if (f.has('colore'))     cols.push(['colore',      (r) => (r.colorName ? (typeof w.color === 'function' ? w.color(r.colorName) : r.colorName) : '')]);
    if (f.has('note'))       cols.push(['note',        (r) => r.notes]);
    return [cols.map((c) => c[0])].concat((labelRows || []).map((r) => cols.map((c) => c[1](r))));
  }

  function _linkState(link) {
    const api = (typeof module !== 'undefined' && module.exports) ? require('./linkstate.js') : root;
    return api.linkState(link);
  }

  /**
   * Quali collegamenti possono avere un'etichetta. Un collegamento radio non ha un cavo su cui appiccicarla: mai.
   * Un cavo che l'app ha solo dedotto (MAC/ARP, descrizione di porta) può non essere quello che si ha in mano:
   * resta fuori finché non lo si chiede. Che cosa è dedotto lo dice lib/linkstate.js, come nel pannello del cavo.
   * `radio` e `inferred` contano quelli incontrati, anche quando i dedotti si tengono.
   * `only` = quel cavo soltanto: chiederlo per nome è chiederlo, anche se è dedotto. `inScope` restringe la scelta (un rack)
   * e i conti di ciò che resta fuori valgono dentro quella scelta.
   * @param {any[]} links
   * @param {{includeInferred?: boolean, only?: string|null, inScope?: (link: any) => boolean}} [opts]
   */
  function pickCableLabelLinks(links, opts) {
    const o = opts || {};
    const only = o.only != null ? o.only : null;
    const keep = !!o.includeInferred || only !== null;
    const out = { links: /** @type {any[]} */ ([]), radio: 0, inferred: 0 };
    for (const l of (Array.isArray(links) ? links : [])) {
      if (!l) continue;
      if (only !== null && l.id !== only) continue;
      if (o.inScope && !o.inScope(l)) continue;
      if (l.wireless) { out.radio++; continue; }
      if (_linkState(l).certaintyKey === 'ambiguous') {
        out.inferred++;
        if (!keep) continue;
      }
      out.links.push(l);
    }
    return out;
  }

  function buildCableLabelRows(model) {
    const m = model || {};
    const links = m.links || [];
    const h = m.helpers || {};
    const nodeByPortId = h.nodeByPortId || (() => undefined);
    const cableAutoLabel = h.cableAutoLabel || (() => '');
    const linkVlan = h.linkVlan || (() => 0);
    const vlanNames = h.vlanNames || {};
    const roomName = h.roomName || (() => '');

    return links.map(l => {
      const sn = nodeByPortId(l.src);
      const dn = nodeByPortId(l.dst);
      const vl = Number(linkVlan(l)) || 0;

      // Stanze degli estremi (nome): uniche, non vuote.
      const rooms = [...new Set([roomName(sn), roomName(dn)].filter(Boolean))];

      // lunghezza: lengthM ha priorita', fallback su length (modello legacy).
      const lenRaw = (l.lengthM != null) ? l.lengthM : l.length;
      const lenNum = Number(lenRaw);
      const lengthM = Number.isFinite(lenNum) ? lenNum : null;

      return {
        id:          l.id || '',
        // label: usato per stampare l'etichetta (fallback "da → a" se manca).
        // customLabel: SOLO l'etichetta assegnata a mano (vuota se assente) →
        // il CSV la usa per non duplicare le colonne da/a quando non c'e' label.
        label:       l.label || cableAutoLabel(l),
        customLabel: l.label || '',
        from:        _endpointName(sn, l.src),
        to:          _endpointName(dn, l.dst),
        // Il colore DEL CAVO (dato, per esempio da NetBox). NON `colorOvr`, che è il colore scelto
        // per dipingere la linea sulla mappa: non è una proprietà del cavo fisico.
        color:       l.color || '',
        lengthM:     lengthM,
        cableType:   l.cableType || l.cableCategory || l.category || '',
        vlan:        vl > 1 ? vl : null,
        vlanName:    vl > 1 ? (vlanNames[vl] || '') : '',
        isPermanent: (l.isPermanent == null ? null : !!l.isPermanent),
        installedAt: l.installedAt || '',
        installedBy: l.installedBy || '',
        notes:       l.notes || '',
        room:        rooms.join(' / '),
      };
    });
  }

  return { pickCableLabelLinks, buildCableLabelRows, buildPowerCableLabelRows, powerCableLabelCsv, POWER_LABEL_FIELDS, POWER_COLOR_HEX, MAX_COPIES };
});

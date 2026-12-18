// ============================================================
// POWER-CABLE-REPORT — il cavo di alimentazione per i FOGLI: dossier PDF, CSV, API v1 (e, dopo, le etichette). Logica PURA.
//
// Una sola riga per cavo, la stessa per tutti i consumatori: chi stampa non rilegge le prese, e il PDF, il CSV e l'API non
// possono dire cose diverse dello stesso cavo. Le righe vengono da `lib/power-cable.js` (`cableList`): il collegamento «vivo» è
// quello che dice la presa, i dati del cavo sono quelli che la persona ha scritto — mai dedotti, un campo vuoto resta vuoto.
//
// La lingua NON sta qui: la riga porta numeri e nomi grezzi, e `labelLines` compone «PDU-A · presa 3» a capo «→ SRV-01 · ingresso 1»
// con le parole che chi chiama passa (il browser le prende dal dizionario, il server dal suo).
//
// Condivisa browser + server + test (UMD-lite). Niente DOM.
// ============================================================
(function (root, factory) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const api = factory(isNode ? require('./power-cable.js') : root);
  if (isNode) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function (cable) {
  'use strict';

  function _s(v) { return String(v == null ? '' : v).trim(); }

  // «P3» si legge «presa 3»; un nome scritto dalla persona resta com'è.
  function outletText(row, words) {
    const label = _s(row.outletLabel);
    return (!label || /^P\d+$/i.test(label)) ? words.outlet(row.outletNo) : label;
  }
  function inletText(row, words) {
    return _s(row.inletLabel) || words.inlet(row.inletNo);
  }

  /**
   * Le due righe dell'etichetta, come si leggono dai due capi: «PDU-A · presa 3» e «→ SRV-01 · ingresso 1».
   * `words` = { outlet(n) → 'presa 3', inlet(n) → 'ingresso 1' }.
   */
  function labelLines(row, words) {
    const w = words || { outlet: (n) => 'outlet ' + n, inlet: (n) => 'inlet ' + n };
    return [`${row.holderName} · ${outletText(row, w)}`, `→ ${row.deviceName} · ${inletText(row, w)}`];
  }

  /**
   * Le righe del capitolo «Cavi di alimentazione». `state` = { nodes, racks?, powerCables? } (anche una fetta del progetto).
   * Ogni riga: { id, rack, holderId, holderName, outletLabel, outletNo, outletType, deviceId, deviceName, inletLabel, inletNo,
   *   inletType, cableType, lengthM, color, note, recorded, status }.
   * `status`: 'ok' · 'moved' (la presa dice altro del registrato) · 'unplugged' · 'gone'.
   * Ordine: per apparato che fornisce, poi per presa. `totals` conta e somma SOLO ciò che la persona ha scritto.
   */
  function buildPowerCableReport(state) {
    const racks = new Map((state && Array.isArray(state.racks) ? state.racks : []).filter((r) => r && r.id != null).map((r) => [_s(r.id), _s(r.name || r.id)]));
    const nodes = new Map((state && Array.isArray(state.nodes) ? state.nodes : []).filter((n) => n && n.id != null).map((n) => [_s(n.id), n]));
    const rows = cable.cableList(state).map((c) => {
      const holder = nodes.get(_s(c.holderId)), device = nodes.get(_s(c.nodeId));
      const rec = c.record || {};
      const rackId = _s(holder && holder.rackId) || _s(device && device.rackId);
      return {
        id: c.id,
        rack: racks.get(rackId) || '',
        holderId: c.holderId, holderName: c.holderName || _s(holder && (holder.name || holder.hostname || holder.id)),
        outletLabel: c.outletLabel, outletNo: c.outletNo, outletType: c.outletType || '',
        deviceId: c.nodeId, deviceName: c.nodeName || _s(device && (device.name || device.hostname || device.id)),
        inletLabel: c.inletLabel, inletNo: c.inletNo, inletType: c.inletType || '',
        cableType: _s(rec.type), lengthM: rec.lengthM != null ? rec.lengthM : null, color: _s(rec.color), note: _s(rec.note),
        recorded: !!c.record, status: c.status,
      };
    });
    rows.sort((a, b) => a.holderName.localeCompare(b.holderName, undefined, { sensitivity: 'base', numeric: true }) || a.outletNo - b.outletNo);
    const withLength = rows.filter((r) => r.lengthM != null);
    return {
      rows,
      totals: {
        cables: rows.length,
        recorded: rows.filter((r) => r.recorded).length,
        outOfPlace: rows.filter((r) => r.status !== 'ok').length,
        withLength: withLength.length,
        lengthM: Math.round(withLength.reduce((s, r) => s + r.lengthM, 0) * 100) / 100,
      },
    };
  }

  // Le colonne del CSV, nell'ordine in cui si leggono sul foglio. L'intestazione la sceglie chi chiama (lingua).
  const CSV_FIELDS = Object.freeze(['holder', 'outlet', 'device', 'inlet', 'cableType', 'lengthM', 'color', 'note', 'rack', 'status']);

  function csvRow(row, words) {
    return {
      holder: row.holderName,
      outlet: outletText(row, words),
      device: row.deviceName,
      inlet: inletText(row, words),
      cableType: row.cableType,
      lengthM: row.lengthM != null ? String(row.lengthM) : '',
      color: row.color,
      note: row.note,
      rack: row.rack,
      status: row.status,
    };
  }

  return { buildPowerCableReport, labelLines, CSV_FIELDS, csvRow, outletText, inletText };
});

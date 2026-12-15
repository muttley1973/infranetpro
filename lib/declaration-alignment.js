// ============================================================
// DECLARATION-ALIGNMENT — progetto e apparato dicono lo stesso posto? Una riga per apparato, con le DUE strade
// (UMD-lite, browser + Node · puro · senza DOM)
// ============================================================
// Le fasi 2 e 3 del piano «dichiarazioni sui dispositivi» guardano la stessa cosa da due lati:
//   · la fase 2 parte dall'APPARATO: dice «Rack B, U 5» e il progetto lo mette lì (`placementProposals`, adotta);
//   · la fase 3 parte dal PROGETTO: dice «Rack B, U 5» e l'apparato va riscritto (`writebackPlan`, riga da incollare).
// Dove i due non coincidono, uno dei due e' vecchio, e l'app NON sa quale (non sa chi si e' mosso per ultimo): lo sa la persona. Quindi una
// riga sola con le due strade — «adotta la lettura» o «riscrivi l'apparato» — e mai una scelta fatta per lei.
//
// Le righe:
//   aligned       i due dicono lo stesso posto: niente da fare
//   conflict      il progetto ha un posto e l'apparato ne dice un altro: due strade
//   deviceOnly    il progetto non ha un posto per l'apparato e l'apparato ne dice uno: si adotta (o e' bloccato, e si dice perche')
//   projectOnly   il progetto ha un posto e l'apparato non lo dice (vuoto, mai letto, senza rack): si riscrive
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ORDER = Object.freeze(['conflict', 'deviceOnly', 'projectOnly', 'blocked', 'ignored', 'aligned']);

  /** Il posto che l'apparato dice, in una forma confrontabile (rack in minuscolo senza spazi, unita'): serve a riconoscere «e' lo stesso disaccordo di prima». */
  const placeKey = (rack, unit) => String(rack == null ? '' : rack).toLowerCase().replace(/[^a-z0-9]+/g, '') + '#' + (unit == null ? '' : unit);

  /**
   * @param {{ items?: any[] }} proposals  il risultato di `placementProposals`
   * @param {{ items?: any[] }} writeback  il risultato di `writebackPlan`
   * @param {Record<string,string>} [ignored]  { id apparato: placeKey del posto che diceva quando la persona ha scelto di non seguirlo }: se l'apparato
   *   dice ANCORA quello, il disaccordo non si ripropone (kind 'ignored'); se dice altro, torna.
   * `todo` = le righe che chiedono una DECISIONE (conflict, deviceOnly). `unlabelled` = quelle in cui l'apparato non dice dove sta: il formato e'
   * facoltativo, quindi non sono un errore e non entrano nel conto.
   * @returns {{ rows: any[], counts: Record<string,number>, todo: number, unlabelled: number }}
   */
  function alignmentRows(proposals, writeback, ignored) {
    const ign = ignored && typeof ignored === 'object' ? ignored : {};
    const props = new Map(((proposals && proposals.items) || []).map((i) => [i.nodeId, i]));
    const wbs = new Map(((writeback && writeback.items) || []).map((i) => [i.nodeId, i]));
    const rows = [];
    for (const id of new Set([...props.keys(), ...wbs.keys()])) {
      const p = props.get(id) || null, w = wbs.get(id) || null;
      const row = {
        nodeId: id, name: (w && w.name) || (p && p.name) || id, ip: (w && w.ip) || '',
        project: w ? { rack: w.project.rack, unit: w.project.unit } : (p && p.current ? { rack: p.current.rack, unit: p.current.unit } : null),
        device: { text: (w && w.read.text) || (p && p.text) || '', rack: (w && w.read.rack) || (p && p.read.rack) || '', unit: w ? w.read.unit : (p && /^\d+$/.test(p.read.unit) ? parseInt(p.read.unit, 10) : null) },
        kind: '', adopt: null, write: null, why: '', family: (w && w.family) || null, familyLabel: (w && w.familyLabel) || '',
      };
      const canAdopt = !!(p && p.adoptable), canWrite = !!(w && w.needsWrite && w.writable);
      if (canAdopt) row.adopt = p;
      if (canWrite) row.write = w;
      // `status` e' la parola che la finestra scrive: ok · differs · missing/empty/unread (l'apparato non lo dice) · place/newrack (la lettura propone) ·
      // oppure il motivo per cui non si puo' adottare (busy, outside, partial, ...).
      // rack e unita' coincidono ma la stanza del progetto manca sull'apparato (o e' un'altra), o il testo libero e' un altro: d'accordo sul posto, e c'e' una riga da scrivere
      if (w && (w.status === 'room' || w.status === 'note')) { row.kind = 'aligned'; row.status = w.status; row.labelOnly = canWrite; }
      else if ((w && w.status === 'ok') || (p && p.status === 'same')) { row.kind = 'aligned'; row.status = 'ok'; }
      else if (w && w.status === 'differs') { row.kind = 'conflict'; row.status = 'differs'; row.why = p && !p.adoptable ? p.status : ''; }
      else if (w) { row.kind = 'projectOnly'; row.status = w.status; }
      else if (canAdopt) { row.kind = 'deviceOnly'; row.status = p.status; }
      else { row.kind = 'blocked'; row.status = p ? p.status : ''; }
      row.placeKey = placeKey(row.device.rack, row.device.unit);
      if (row.kind === 'conflict' && ign[id] && ign[id] === row.placeKey) row.kind = 'ignored';
      row.roomDiffers = !!(w && w.roomDiffers);
      row.room = { project: (w && w.project.room) || '', device: (w && w.read.room) || (p && p.read.room) || '' };
      row.blockers = (p && p.blockers) || [];
      row.reason = (p && p.reason) || '';
      row.unwritable = !!(w && w.needsWrite && !w.writable);
      rows.push(row);
    }
    rows.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    /** @type {Record<string,number>} */
    const counts = {};
    for (const r of rows) counts[r.kind] = (counts[r.kind] || 0) + 1;
    return { rows, counts, todo: (counts.conflict || 0) + (counts.deviceOnly || 0), unlabelled: counts.projectOnly || 0 };
  }

  return { ORDER, placeKey, alignmentRows };
});

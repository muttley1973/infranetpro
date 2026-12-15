// ============================================================
// DECLARATION-PROPOSALS — dalla posizione LETTA sull'apparato a una PROPOSTA di collocazione nel rack
// (UMD-lite, browser + Node · puro · senza DOM)
// ============================================================
// Fase 2 del piano «dichiarazioni sui dispositivi» (15/12/2026). Il progetto ha dichiarato le chiavi di `sysLocation`
// (lib/declarations.js) e quale chiave dice il rack e quale l'unità; qui si confronta ciò che l'apparato DICE con ciò che il progetto
// DOCUMENTA, e per ogni apparato esce UNA riga con il suo esito. La lettura è una prova, non un ordine: non si applica da sola, si
// propone, e ogni riga è una decisione (come l'import da NetBox).
//
// Cosa NON fa, di proposito:
//   · non indovina il rack dall'unità né l'unità dal rack: se manca una delle due la riga è «incompleta» e non si adotta;
//   · non confronta nomi per stringa grezza: «Rack A», «rack  a» e «RACK A» sono lo stesso rack (`rackKey`); due rack con la stessa
//     chiave sono «ambigui» e non si sceglie per la persona;
//   · non sposta niente in un'unità occupata da un altro apparato, né oltre l'altezza del rack;
//   · la SALA si mostra ma non si adotta (la planimetria non ha ancora un posto per accoglierla);
//   · l'unità è la PIÙ BASSA occupata dall'apparato (come `rackU` nel documento e `position` in NetBox).
// Le righe dei rack «dietro» (`rearOf`) non si offrono come destinazione: il rack è quello davanti.
// ============================================================
(function (root, factory) {
  const api = factory(typeof require === 'function' ? require('./declarations.js') : root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this, function (D) {
  'use strict';

  const DEFAULT_NEW_RACK_U = 42;
  const _s = (v) => (v == null ? '' : String(v));
  /** La chiave di confronto di un nome di rack: minuscole, spazi ripuliti. Mai il testo grezzo. */
  const rackKey = (name) => _s(name).trim().replace(/\s+/g, ' ').toLowerCase();

  function _tagValue(parsed, key) {
    if (!key) return '';
    const t = parsed.tags.find((x) => x.key === key);
    return t ? _s(t.value).trim() : '';
  }

  /**
   * Una riga per ogni apparato che ha letto una posizione nel formato dichiarato con almeno un rack o un'unità.
   * @param {{ nodes: any[], racks: any[], declarations: any, rackable?: (n:any)=>boolean, sizeOf?: (n:any)=>number, newRackSizeU?: number }} input
   * @returns {{ ready: boolean, why: string, items: any[], counts: Record<string,number>, offFormat: number, read: number }}
   */
  function placementProposals(input) {
    /** @type {any} */
    const o = input || {};
    const nodes = Array.isArray(o.nodes) ? o.nodes : [];
    const racks = (Array.isArray(o.racks) ? o.racks : []).filter((r) => r && r.id != null);
    const keys = D.declaredKeys(o.declarations, 'location');
    const roles = D.declaredRoles(o.declarations);
    const out = { ready: false, why: '', items: [], counts: {}, offFormat: 0, read: 0 };
    out.ready = true;
    const rackable = typeof o.rackable === 'function' ? o.rackable : () => true;
    const sizeOf = typeof o.sizeOf === 'function' ? o.sizeOf : (n) => (Number.isFinite(n.sizeU) && n.sizeU > 0 ? n.sizeU : 1);
    const newU = Number.isFinite(o.newRackSizeU) && o.newRackSizeU > 0 ? Math.floor(o.newRackSizeU) : DEFAULT_NEW_RACK_U;

    const front = racks.filter((r) => !_s(r.rearOf));
    const byKey = new Map();
    for (const r of front) { const k = rackKey(r.name); if (!k) continue; (byKey.get(k) || byKey.set(k, []).get(k)).push(r); }
    const rackById = new Map(racks.map((r) => [_s(r.id), r]));
    const inRack = new Map();   // id del rack → gli apparati che lo occupano
    for (const n of nodes) { if (n && n.rackId != null && Number.isFinite(n.rackU)) { const k = _s(n.rackId); (inRack.get(k) || inRack.set(k, []).get(k)).push(n); } }

    for (const n of nodes) {
      const text = n && n.integration && n.integration.system && n.integration.system.sysLocation;
      if (!_s(text).trim()) continue;
      out.read++;
      const p = D.parseDeclaration(text, keys);
      if (!p.inFormat) { out.offFormat++; continue; }
      const rackV = _tagValue(p, roles.rack), unitV = _tagValue(p, roles.unit), roomV = _tagValue(p, roles.room);
      if (!rackV && !unitV) continue;   // dice solo la sala (o altro): non c'e' niente da collocare
      const cur = n.rackId != null ? rackById.get(_s(n.rackId)) : null;
      const it = {
        nodeId: _s(n.id), name: _s(n.name || n.id), text: p.text, read: { room: roomV, rack: rackV, unit: unitV },
        current: cur ? { rack: _s(cur.name), unit: Number.isFinite(n.rackU) ? n.rackU : null } : null,
        status: '', adoptable: false, reason: '', blockers: [],
        target: { rackId: null, rackName: rackV, unit: null, create: false },
      };
      out.items.push(it);
      const done = (status, adoptable, reason) => { it.status = status; it.adoptable = !!adoptable; if (reason) it.reason = reason; };

      if (!rackable(n)) { done('floor', false); continue; }
      if (!rackV || !unitV) { done('partial', false, rackV ? 'unit' : 'rack'); continue; }
      if (!/^\d{1,3}$/.test(unitV) || parseInt(unitV, 10) < 1) { done('badunit', false); continue; }
      const unit = parseInt(unitV, 10), size = Math.max(1, Math.floor(sizeOf(n) || 1));
      it.target.unit = unit;
      const cand = byKey.get(rackKey(rackV)) || [];
      if (cand.length > 1) { done('ambiguous', false); continue; }
      const rack = cand[0] || null;
      const rackU = rack ? (Number.isFinite(rack.sizeU) && rack.sizeU > 0 ? rack.sizeU : DEFAULT_NEW_RACK_U) : newU;
      if (unit + size - 1 > rackU) { it.reason = String(rackU); done('outside', false, String(rackU)); continue; }
      if (!rack) { it.target.create = true; done('newrack', true); continue; }
      it.target.rackId = _s(rack.id); it.target.rackName = _s(rack.name);
      if (_s(n.rackId) === _s(rack.id) && n.rackU === unit) { done('same', false); continue; }
      const blockers = (inRack.get(_s(rack.id)) || []).filter((m) => m !== n && Math.max(m.rackU, unit) <= Math.min(m.rackU + Math.max(1, Math.floor(sizeOf(m) || 1)) - 1, unit + size - 1));
      if (blockers.length) { it.blockers = blockers.map((m) => _s(m.name || m.id)); done('busy', false); continue; }
      done(cur ? 'move' : 'place', true);
    }
    for (const it of out.items) out.counts[it.status] = (out.counts[it.status] || 0) + 1;
    return out;
  }

  /**
   * Cosa scrivere nel documento per adottare una proposta: crea il rack se non c'e' (con l'altezza passata) e dice dove sta l'apparato.
   * @param {any} item  una riga di `placementProposals`
   * @param {number} [newRackSizeU]
   * @returns {{ createRack: { name: string, sizeU: number } | null, rackId: string | null, rackU: number } | null}
   */
  function placementPatch(item, newRackSizeU) {
    if (!item || !item.adoptable || !item.target || !Number.isFinite(item.target.unit)) return null;
    const u = Number.isFinite(newRackSizeU) && newRackSizeU > 0 ? Math.floor(newRackSizeU) : DEFAULT_NEW_RACK_U;
    return {
      createRack: item.target.create ? { name: item.target.rackName, sizeU: u } : null,
      rackId: item.target.create ? null : item.target.rackId,
      rackU: item.target.unit,
    };
  }

  return { DEFAULT_NEW_RACK_U, rackKey, placementProposals, placementPatch };
});

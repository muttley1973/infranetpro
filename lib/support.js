// ============================================================
// CHI CHIAMARE — i fornitori del progetto e la pagina da appendere vicino all'armadio (puro, UMD)
// ============================================================
// Un fornitore si scrive UNA volta (nome, telefono, orari) e un apparato lo sceglie da un elenco: il numero di telefono e' un fatto solo, scritto in un
// posto solo. L'apparato porta `supplierId` e, suo, `contractRef` (il numero di contratto); la scadenza e' la garanzia che l'apparato ha gia'.
// Tutto e' DICHIARATO: nessuna lettura riempie questi campi, e niente qui e' dedotto. Il telefono si compone da un link `tel:` solo se contiene cifre.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MAX_SUPPLIERS = 100, MAX_NAME = 60, MAX_PHONE = 40, MAX_HOURS = 80, MAX_CONTRACT = 60;
  const SOON_DAYS = 60;      // «scade tra poco»
  const UNCOVERED_SHOWN = 12;

  // Cio' che non ha senso chiamare: piani e stanze, ripiani, passivi di cablaggio, il quadro elettrico.
  const NOT_SUPPORTED = ['storey', 'room', 'wallport', 'patchpanel', 'fiberdrawer', 'blankpanel', 'cablemanager', 'custompassive', 'shelf', 'panelboard'];
  /** Un apparato di questo tipo ha qualcuno da chiamare? */
  function supportApplies(type) { return NOT_SUPPORTED.indexOf(String(type || '')) < 0; }

  const _str = (v) => (v == null ? '' : String(v)).trim();
  const _cut = (v, n) => _str(v).slice(0, n);
  const _phone = (v) => _cut(String(v == null ? '' : v).replace(/[^0-9A-Za-z+()\-./ #*]/g, ''), MAX_PHONE);

  /** L'elenco com'e' scritto → quello che si tiene: id sicuri e unici, nome obbligatorio, tetti di lunghezza. Mai un fornitore inventato. */
  function normalizeSuppliers(raw) {
    const out = [], seen = new Set();
    for (const s of (Array.isArray(raw) ? raw : [])) {
      if (!s || typeof s !== 'object') continue;
      const id = _str(s.id);
      const name = _cut(s.name, MAX_NAME);
      if (!/^[A-Za-z0-9_-]{1,40}$/.test(id) || !name || seen.has(id)) continue;
      seen.add(id);
      out.push({ id, name, phone: _phone(s.phone), hours: _cut(s.hours, MAX_HOURS) });
      if (out.length >= MAX_SUPPLIERS) break;
    }
    return out;
  }

  /** Il fornitore scelto da un apparato; null se non ne ha scelto uno o se non c'e' piu' nell'elenco. */
  function supplierOf(suppliers, node) {
    const id = node && node.supplierId;
    return id ? (suppliers || []).find((s) => s.id === id) || null : null;
  }

  /** Il link per chiamare: `tel:` con le sole cifre (e un + iniziale); '' se il numero non ha almeno tre cifre. */
  function dialHref(phone) {
    const p = _str(phone);
    const digits = p.replace(/\D/g, '');
    if (digits.length < 3) return '';
    return 'tel:' + (p.startsWith('+') ? '+' : '') + digits;
  }

  /** Giorni da `now` a una data AAAA-MM-GG (negativi se passata); null se non e' una data. */
  function daysUntil(date, now) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(_str(date));
    if (!m) return null;
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    const n = now instanceof Date ? now : new Date();
    return Math.round((t - Date.UTC(n.getFullYear(), n.getMonth(), n.getDate())) / 86400000);
  }

  const _where = (state, n) => {
    if (!n.rackId) return '';
    const rack = (state.racks || []).find((r) => r.id === n.rackId);
    return (rack ? rack.name || rack.id : '') + (n.rackU ? ' · U' + n.rackU : '');
  };

  /**
   * La pagina: i fornitori con i loro apparati, le linee internet col loro riferimento di assistenza, e chi non ha nessuno da chiamare.
   * @param {any} state il progetto
   * @param {Array<{provider?:string|null, circuitId?:string|null, supportRef?:string|null}>} uplinks le linee della sede (se il progetto e' una sede)
   * @param {Date} [now]
   */
  function supportSheet(state, uplinks, now) {
    const suppliers = normalizeSuppliers(state && state.suppliers);
    const groups = suppliers.map((s) => ({ supplier: s, devices: [] }));
    const uncovered = [];
    const nodes = ((state && state.nodes) || []).filter((n) => n && n.type && supportApplies(n.type));
    for (const n of nodes) {
      const g = groups.find((x) => x.supplier.id === n.supplierId);
      const name = _str(n.name) || _str(n.hostname) || n.id;
      if (!g) { uncovered.push(name); continue; }
      const days = daysUntil(n.warrantyUntil, now);
      g.devices.push({ id: n.id, name, type: n.type, where: _where(state, n), contractRef: _cut(n.contractRef, MAX_CONTRACT),
        warrantyUntil: _str(n.warrantyUntil), daysLeft: days, expired: days != null && days < 0, soon: days != null && days >= 0 && days <= SOON_DAYS });
    }
    const collator = (a, b) => a.name.localeCompare(b.name, 'it', { sensitivity: 'base' });
    for (const g of groups) g.devices.sort(collator);
    uncovered.sort((a, b) => a.localeCompare(b, 'it', { sensitivity: 'base' }));
    const lines = (Array.isArray(uplinks) ? uplinks : []).filter((u) => u && (_str(u.provider) || _str(u.supportRef)))
      .map((u) => ({ provider: _str(u.provider), circuitId: _str(u.circuitId), supportRef: _str(u.supportRef) }));
    return {
      groups: groups.filter((g) => g.devices.length),
      unused: groups.filter((g) => !g.devices.length).map((g) => g.supplier),
      lines,
      uncovered: { shown: uncovered.slice(0, UNCOVERED_SHOWN), more: Math.max(0, uncovered.length - UNCOVERED_SHOWN), total: uncovered.length },
    };
  }

  return { MAX_SUPPLIERS, MAX_NAME, MAX_PHONE, MAX_HOURS, MAX_CONTRACT, SOON_DAYS, supportApplies, normalizeSuppliers, supplierOf, dialHref, daysUntil, supportSheet };
});

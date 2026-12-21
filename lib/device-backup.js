// ============================================================
// BACKUP DEGLI APPARATI — lo stato del backup di configurazione, per apparato e per progetto (puro, UMD)
// ============================================================
// InfraNet NON conserva la configurazione e non ha le password degli apparati: sa DOVE sta il backup (`node.backup.ref`), con QUALE strumento
// (`method`), QUANDO e' stato fatto (`at`), OGNI QUANTO si aspetta che si faccia (`everyDays`) e QUANDO qualcuno ha provato davvero a rimettere
// quella configurazione su un apparato (`testedAt`). Qui da quei campi si ricava lo stato: nessuna lettura dall'apparato, niente di dedotto.
//
//   none   nessun backup dichiarato (ne' strumento, ne' posto, ne' data)
//   never  c'e' uno strumento o un posto, ma nessuno ha mai segnato una data
//   fresh  l'ultimo backup e' dentro l'intervallo atteso
//   late   l'ultimo backup e' piu' vecchio dell'intervallo atteso
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY = 86400000;
  const DEFAULT_DAYS = 30, MIN_DAYS = 1, MAX_DAYS = 365;
  /** Gli apparati la cui configurazione vale un backup. Un altro apparato con un backup dichiarato compare lo stesso (v. `backupSheet`). */
  const BACKUP_TYPES = Object.freeze(['switch', 'router', 'firewall', 'wlanctrl', 'sdwan', 'vpncon', 'ap']);
  const ORDER = Object.freeze({ none: 0, never: 1, late: 2, fresh: 3 });   // il piu' scoperto in cima

  const _b = (n) => (n && n.backup && typeof n.backup === 'object' ? n.backup : {});
  const _ms = (v) => { const t = v ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };
  const _str = (v) => (v == null ? '' : String(v)).trim();

  function backupApplies(type) { return BACKUP_TYPES.indexOf(String(type || '')) >= 0; }

  /** «Ogni quanto»: un intero fra 1 e 365; qualunque altra cosa = null (si usa il predefinito, 30). */
  function normalizeDays(v) {
    if (v == null || String(v).trim() === '') return null;
    const n = Number(v);
    return Number.isInteger(n) && n >= MIN_DAYS && n <= MAX_DAYS ? n : null;
  }
  const everyOf = (n) => normalizeDays(_b(n).everyDays) || DEFAULT_DAYS;

  function isConfigured(n) { const b = _b(n); return !!(_str(b.method) || _str(b.ref) || _ms(b.at) !== null); }

  /**
   * Lo stato del backup di UN apparato.
   * @param {any} node
   * @param {number|Date} [now]
   * @returns {{state:'none'|'never'|'fresh'|'late', days:number|null, everyDays:number, overdue:number, dueAt:number|null}}
   */
  function backupState(node, now) {
    const t = now instanceof Date ? now.getTime() : (Number.isFinite(now) ? Number(now) : Date.now());
    const every = everyOf(node);
    const at = _ms(_b(node).at);
    if (at === null) return { state: isConfigured(node) ? 'never' : 'none', days: null, everyDays: every, overdue: 0, dueAt: null };
    const days = Math.max(0, Math.floor((t - at) / DAY));
    const dueAt = at + every * DAY;
    const overdue = t > dueAt ? Math.floor((t - dueAt) / DAY) : 0;
    return { state: t > dueAt ? 'late' : 'fresh', days, everyDays: every, overdue, dueAt };
  }

  /** La prova di ripristino: quando e' stata fatta l'ultima volta (giorni fa), o null se mai. */
  function testState(node, now) {
    const t = now instanceof Date ? now.getTime() : (Number.isFinite(now) ? Number(now) : Date.now());
    const at = _ms(_b(node).testedAt);
    return at === null ? { tested: false, days: null } : { tested: true, days: Math.max(0, Math.floor((t - at) / DAY)) };
  }

  const _where = (state, n) => {
    if (!n.rackId) return '';
    const rack = ((state && state.racks) || []).find((r) => r.id === n.rackId);
    return (rack ? rack.name || rack.id : '') + (n.rackU ? ' · U' + n.rackU : '');
  };

  /**
   * La pagina del progetto: una riga per apparato di rete (e per ogni altro apparato che ha un backup dichiarato), i piu' scoperti in cima.
   * @param {any} state il progetto
   * @param {number|Date} [now]
   */
  function backupSheet(state, now) {
    const nodes = (state && Array.isArray(state.nodes)) ? state.nodes : [];
    const rows = [];
    for (const n of nodes) {
      if (!n || !(backupApplies(n.type) || isConfigured(n))) continue;
      const s = backupState(n, now), t = testState(n, now);
      rows.push({
        id: n.id, name: _str(n.name) || String(n.id), type: n.type, where: _where(state, n), method: _str(_b(n).method),
        state: s.state, days: s.days, everyDays: s.everyDays, overdue: s.overdue, tested: t.tested, testDays: t.days,
      });
    }
    rows.sort((a, c) => ORDER[a.state] - ORDER[c.state] || a.name.localeCompare(c.name));
    const counts = { none: 0, never: 0, late: 0, fresh: 0 };
    for (const r of rows) counts[r.state]++;
    return { rows, counts, total: rows.length, untested: rows.filter((r) => r.state !== 'none' && !r.tested).length };
  }

  return { BACKUP_TYPES, DEFAULT_DAYS, MIN_DAYS, MAX_DAYS, backupApplies, normalizeDays, backupState, testState, backupSheet, isConfigured };
});

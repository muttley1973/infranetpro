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
//   failed l'ULTIMO tentativo, misurato dallo strumento, e' fallito dopo l'ultimo backup buono
//
// DICHIARATO e MISURATO (v. manual-first): `node.backup.at` lo scrive una persona; un'OSSERVAZIONE la porta una fonte (Semaphore, una cartella, uno strumento)
// e sta in un file a lato dei progetti, mai nel documento. L'ultimo backup valido e' il piu' RECENTE dei due, col suo segno («dichiarato» o il nome della fonte).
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
  const ORDER = Object.freeze({ none: 0, failed: 1, never: 2, late: 3, fresh: 4 });   // il piu' scoperto in cima
  const STATUSES = Object.freeze(['success', 'failed', 'running', 'unknown']);
  const SOURCE_RE = /^[a-z][a-z0-9-]{0,30}$/;
  const HOST_RE = /^[A-Za-z0-9._-]{1,60}$/;
  const MAX_SIZE = 1099511627776;   // 1 TB: oltre non e' la dimensione di un file di configurazione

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

  /**
   * QUALE modello di Semaphore vale per un apparato (backup o ripristino): la scelta fatta NELL'APPARATO (`node.backup.templateId` / `restoreTemplateId`); altrimenti la riga della tabella
   * per il suo SISTEMA OPERATIVO (`cfg.byOs[codice]`); se il sistema operativo NON e' indicato, la riga «non indicato» (`cfg.templateId` / `restoreTemplateId`). Un sistema operativo indicato ma
   * senza riga NON ha modello: mandare il modello di un'altra marca puo' finire «riuscito» senza aver fatto niente (nessun host del gruppo), cioe' un backup finto. Nessuno = `id: 0`: non si indovina.
   * @param {any} node
   * @param {{templateId?:number, restoreTemplateId?:number, byOs?:Object<string,{templateId?:number, restoreTemplateId?:number}>}} cfg
   * @param {'backup'|'restore'} kind
   * @param {string} [osCode] il sistema operativo dell'apparato (lib/os-icon.js nodeOsCode)
   * @returns {{id:number, source:'device'|'os'|'default'|null}}
   */
  function templateFor(node, cfg, kind, osCode) {
    const key = kind === 'restore' ? 'restoreTemplateId' : 'templateId';
    const num = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n <= 1e9 ? n : 0; };
    const own = num(_b(node)[key]);
    if (own) return { id: own, source: 'device' };
    const c = cfg && typeof cfg === 'object' ? cfg : {};
    const code = _str(osCode);
    const row = code && c.byOs && typeof c.byOs === 'object' && Object.prototype.hasOwnProperty.call(c.byOs, code) ? c.byOs[code] : null;
    const viaOs = row ? num(row[key]) : 0;
    if (viaOs) return { id: viaOs, source: 'os' };
    if (code) return { id: 0, source: null };                       // il sistema operativo e' indicato e la tabella non ha la sua riga (o non ha quel modello)
    const d = num(c[key]);
    return d ? { id: d, source: 'default' } : { id: 0, source: null };
  }

  /** Il nome dell'apparato nello strumento (inventario di Semaphore, nome del file, nodo di Oxidized): `backup.host`, poi hostname, poi nome. Solo `A-Za-z0-9._-`: e' quello che va in `--limit` e nei nomi di file. */
  function normalizeHost(v) { const t = _str(v); return HOST_RE.test(t) ? t : ''; }
  function hostKey(node) {
    const n = node || {};
    return normalizeHost(_b(n).host) || normalizeHost(n.hostname) || normalizeHost(n.name);
  }

  /**
   * Una osservazione portata da una fonte → la forma che si tiene, o null se non si regge.
   * @param {any} raw { source, status, at (ISO o millisecondi), size? }
   * @returns {{source:string,status:'success'|'failed'|'running'|'unknown',ok:boolean,at:number|null,size:number|null}|null}
   */
  function normalizeObservation(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const source = _str(raw.source);
    if (!SOURCE_RE.test(source)) return null;
    const status = STATUSES.indexOf(raw.status) >= 0 ? raw.status : null;
    if (!status) return null;
    const at = typeof raw.at === 'number' ? (Number.isFinite(raw.at) && raw.at > 0 ? raw.at : null) : _ms(raw.at);
    if ((status === 'success' || status === 'failed') && at === null) return null;   // un esito senza ora non dice niente
    let size = null;
    if (raw.size != null && raw.size !== '') { const n = Number(raw.size); if (Number.isInteger(n) && n >= 0 && n <= MAX_SIZE) size = n; }
    return { source, status, ok: status === 'success', at, size };
  }
  // Un lavoro «in corso» (o di esito sconosciuto) porta con se' l'ULTIMO esito vero della stessa fonte (`last`): partire non cancella il backup di ieri.
  const _obsList = (obs) => {
    const raw = Array.isArray(obs) ? obs : (obs && typeof obs === 'object' ? Object.keys(obs).map((k) => Object.assign({ source: k }, obs[k])) : []);
    const out = [];
    for (const r of raw) {
      const o = normalizeObservation(r);
      if (!o) continue;
      out.push(o);
      if ((o.status === 'running' || o.status === 'unknown') && r.last && typeof r.last === 'object') {
        const l = normalizeObservation(Object.assign({}, r.last, { source: o.source }));
        if (l && (l.status === 'success' || l.status === 'failed')) out.push(l);
      }
    }
    return out;
  };

  function isConfigured(n, obs) { const b = _b(n); return !!(_str(b.method) || _str(b.ref) || _ms(b.at) !== null || (obs && _obsList(obs).length)); }

  /**
   * Lo stato del backup di UN apparato.
   * @param {any} node
   * @param {number|Date} [now]
   * @param {any} [obs] le osservazioni delle fonti per questo apparato: { fonte: {status, at, size?} } oppure una lista
   * @returns {{state:'none'|'never'|'failed'|'fresh'|'late', at:number|null, days:number|null, everyDays:number, overdue:number, dueAt:number|null, source:string|null, measured:boolean, failedAt:number|null, running:boolean}}
   */
  function backupState(node, now, obs) {
    const t = now instanceof Date ? now.getTime() : (Number.isFinite(now) ? Number(now) : Date.now());
    const every = everyOf(node);
    const list = _obsList(obs);
    const declared = _ms(_b(node).at);
    let bestOk = null, failedAt = null;
    for (const o of list) {
      if (o.status === 'success' && (bestOk === null || o.at > bestOk.at)) bestOk = o;
      if (o.status === 'failed' && (failedAt === null || o.at > failedAt)) failedAt = o.at;
    }
    const measured = !!bestOk && (declared === null || bestOk.at >= declared);
    const at = measured ? bestOk.at : declared;
    const source = at === null ? null : (measured ? bestOk.source : 'declared');
    const failed = failedAt !== null && (at === null || failedAt > at);
    const running = list.some((o) => o.status === 'running');
    const base = { everyDays: every, source, measured, at, failedAt: failed ? failedAt : null, running };
    if (at === null) return Object.assign(base, { state: failed ? 'failed' : (isConfigured(node, list) ? 'never' : 'none'), days: null, overdue: 0, dueAt: null });
    const days = Math.max(0, Math.floor((t - at) / DAY));
    const dueAt = at + every * DAY;
    const overdue = t > dueAt ? Math.floor((t - dueAt) / DAY) : 0;
    return Object.assign(base, { state: failed ? 'failed' : (t > dueAt ? 'late' : 'fresh'), days, overdue, dueAt });
  }

  /**
   * La prova di ripristino: quando e' stata fatta l'ultima volta (giorni fa), o null se mai.
   * DICHIARATA (`node.backup.testedAt`, la scrive una persona) e MISURATA (un ripristino riuscito che l'amministratore ha segnato «prova», dall'archivio delle osservazioni):
   * vale la piu' recente, col suo segno.
   * @param {any} node
   * @param {number|Date} [now]
   * @param {{at:string|number}|null} [measured]
   * @returns {{tested:boolean, days:number|null, at:number|null, measured:boolean}}
   */
  function testState(node, now, measured) {
    const t = now instanceof Date ? now.getTime() : (Number.isFinite(now) ? Number(now) : Date.now());
    const declared = _ms(_b(node).testedAt);
    const m = measured && typeof measured === 'object' ? (typeof measured.at === 'number' ? (Number.isFinite(measured.at) && measured.at > 0 ? measured.at : null) : _ms(measured.at)) : null;
    const useM = m !== null && (declared === null || m >= declared);
    const at = useM ? m : declared;
    return at === null ? { tested: false, days: null, at: null, measured: false } : { tested: true, days: Math.max(0, Math.floor((t - at) / DAY)), at, measured: useM };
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
   * @param {Object<string,any>} [obsByNode] le osservazioni per id di apparato
   * @param {Object<string,any>} [testsByNode] le prove di ripristino misurate per id di apparato
   */
  function backupSheet(state, now, obsByNode, testsByNode) {
    const nodes = (state && Array.isArray(state.nodes)) ? state.nodes : [];
    const rows = [];
    for (const n of nodes) {
      const obs = obsByNode && obsByNode[n && n.id];
      if (!n || !(backupApplies(n.type) || isConfigured(n, obs))) continue;
      const s = backupState(n, now, obs), t = testState(n, now, testsByNode && testsByNode[n.id]);
      rows.push({
        id: n.id, name: _str(n.name) || String(n.id), type: n.type, where: _where(state, n), method: _str(_b(n).method),
        state: s.state, days: s.days, everyDays: s.everyDays, overdue: s.overdue, source: s.source, measured: s.measured, running: s.running,
        tested: t.tested, testDays: t.days, testMeasured: t.measured,
      });
    }
    rows.sort((a, c) => ORDER[a.state] - ORDER[c.state] || a.name.localeCompare(c.name));
    const counts = { none: 0, failed: 0, never: 0, late: 0, fresh: 0 };
    for (const r of rows) counts[r.state]++;
    return { rows, counts, total: rows.length, untested: rows.filter((r) => r.state !== 'none' && !r.tested).length };
  }

  return { BACKUP_TYPES, DEFAULT_DAYS, MIN_DAYS, MAX_DAYS, STATUSES, HOST_RE, backupApplies, normalizeDays, normalizeHost, hostKey, templateFor, normalizeObservation, backupState, testState, backupSheet, isConfigured };
});

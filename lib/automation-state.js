// ============================================================
// GIRO AUTOMATICO SUL SERVER — config, stato e coda (UMD-lite, browser + Node · puro · vendor-neutral)
// ============================================================
// Il MODELLO di tre dati che il server tiene per progetto, fuori dal documento (`history/<id>/automation*.json`):
//   · config  — acceso/spento, ogni quanto, in quali fasce orarie;
//   · stato   — il giro in corso, l'ultimo, gli ultimi 50, i fallimenti di fila, i giri mancati;
//   · coda    — le PROPOSTE che il giro ha preparato e che una persona approva o rifiuta.
// Tutto qui è PURO: funzioni che ricevono un valore e ne restituiscono uno nuovo (mai mutano l'ingresso), con l'orologio
// passato da fuori (`now`, millisecondi). Il disco, il timer e le rotte stanno altrove e usano queste regole.
//
// Le regole che tengono onesto il giro (piano 18/12/2026, §1):
//   · V4 — un giro FALLITO, SALTATO o INTERROTTO si dice SEMPRE. Ogni via d'uscita lascia una riga con un esito e un motivo che il
//     modello conosce: un motivo inventato è un errore di programma (si lancia), non una scritta. Un giro rimasto «in corso» perché il
//     server si è fermato si chiude all'avvio come INTERROTTO (`recoverInterrupted`): mai «in corso» per sempre.
//   · V6 — nessun segreto in stato o coda. Il dettaglio di un errore passa da `safeText` (toglie i segreti che gli si danno e i pezzi
//     `community=…`/`password=…`), i conteggi sono solo numeri, i passi hanno nomi noti, e la coda tiene SOLO i campi scalari che il
//     genere di proposta dichiara: l'oggetto `integration` di un apparato non può entrarci, perché non è nell'elenco.
//   · manual-first — la coda tiene proposte, mai un documento. «Pre-autorizzata» è un DATO della proposta (l'utente aveva acceso
//     «segui il dispositivo»): il server non approva niente, la applica il browser.
(function (root, factory) {
  const api = factory(typeof module !== 'undefined' && module.exports ? require('./auto-monitor.js') : root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function (autoMonitor) {
  'use strict';

  const INTERVALS = Object.freeze((autoMonitor.MONITOR_INTERVALS.full || [60, 360, 720, 1440]).slice());   // una definizione sola: quella del monitoraggio
  const DEFAULT_INTERVAL = 360;
  const TRIGGERS = Object.freeze(['schedule', 'manual', 'catchup']);
  const OUTCOMES = Object.freeze(['ok', 'partial', 'failed', 'skipped']);
  const SKIP_REASONS = Object.freeze(['busy-manual', 'outside-window', 'previous-running', 'no-targets', 'project-unreadable', 'project-deleted', 'server-was-off', 'disabled-by-env']);
  const FAIL_REASONS = Object.freeze(['error', 'interrupted', 'stopped', 'timeout', 'project-unreadable']);
  const PARTIAL_REASONS = Object.freeze(['some-unreachable', 'some-unread']);
  const STEP_NAMES = Object.freeze(['load', 'poll', 'reach', 'verify', 'propose', 'snapshot', 'discover']);
  // Saltati per SCELTA (non e' un problema, il giro non e' perso): fuori fascia, lavoro manuale in corso, un altro giro.
  const CHOICE_SKIPS = Object.freeze(['outside-window', 'busy-manual', 'previous-running']);
  const HISTORY_MAX = 50, MISSED_MAX = 20, MAX_WINDOWS = 7;
  const QUEUE_MAX = 500, QUEUE_KEEP_MS = 30 * 86400e3;

  const _clone = (x) => JSON.parse(JSON.stringify(x));
  const _isInt = (n) => typeof n === 'number' && Number.isInteger(n);
  const _isNum = (n) => typeof n === 'number' && Number.isFinite(n);
  const _hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;

  // Un testo che puo' finire in un file o in una risposta: senza a capo, corto, senza i segreti che gli si danno e senza i pezzi che
  // sembrano un segreto. Non e' una garanzia contro tutto (un segreto che nessuno ci ha detto non lo conosce): per questo il chiamante
  // passa le credenziali del progetto, e i messaggi dei driver non entrano mai interi dove non serve.
  const _SECRETISH = /(community|passw(?:or)?d|pass|token|secret|authpass|privpass|v3user)\s*[=:]\s*\S+/gi;
  function safeText(s, secrets, max) {
    let t = (s == null) ? '' : String(s);
    for (const sec of (Array.isArray(secrets) ? secrets : [])) {
      const v = (sec == null) ? '' : String(sec);
      if (v.length >= 3) t = t.split(v).join('***');
    }
    t = t.replace(_SECRETISH, '$1=***').replace(/\p{Cc}+/gu, ' ').replace(/\s+/g, ' ').trim();
    const n = Number.isInteger(max) && max > 0 ? max : 160;
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
  }

  // ── CONFIG ────────────────────────────────────────────────
  function defaultConfig() { return { enabled: false, where: 'server', intervalMin: DEFAULT_INTERVAL, windows: [] }; }

  function _windowProblem(w) {
    if (!w || typeof w !== 'object' || Array.isArray(w)) return 'fascia non valida';
    if (!Array.isArray(w.days) || !w.days.length || !w.days.every(d => _isInt(d) && d >= 0 && d <= 6)) return 'giorni non validi (0-6)';
    if (typeof w.from !== 'string' || !_hhmm.test(w.from) || typeof w.to !== 'string' || !_hhmm.test(w.to)) return 'ore non valide (HH:MM)';
    if (w.from === w.to) return 'la fascia ha inizio e fine uguali';
    return '';
  }

  // `raw` e' cio' che arriva dalla rete; `base` e' la config di prima (un campo che manca la mantiene, mai un valore inventato).
  function validateConfig(raw, base) {
    const out = Object.assign(defaultConfig(), (base && typeof base === 'object') ? _pick(base) : {});
    const problems = [];
    const r = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    if ('enabled' in r) { if (typeof r.enabled === 'boolean') out.enabled = r.enabled; else problems.push('enabled: serve vero o falso'); }
    if ('where' in r) { if (r.where === 'server') out.where = 'server'; else problems.push('where: per ora solo «server»'); }
    if ('intervalMin' in r) { if (INTERVALS.includes(r.intervalMin)) out.intervalMin = r.intervalMin; else problems.push('intervalMin: ammessi ' + INTERVALS.join(', ') + ' minuti'); }
    if ('windows' in r) {
      if (!Array.isArray(r.windows)) problems.push('windows: serve un elenco');
      else if (r.windows.length > MAX_WINDOWS) problems.push('windows: al massimo ' + MAX_WINDOWS + ' fasce');
      else {
        const clean = [];
        r.windows.forEach((w, i) => {
          const p = _windowProblem(w);
          if (p) problems.push('windows[' + i + ']: ' + p);
          else clean.push({ days: Array.from(new Set(w.days)).sort((a, b) => a - b), from: w.from, to: w.to });
        });
        if (!problems.some(x => x.startsWith('windows'))) out.windows = clean;
      }
    }
    return { ok: problems.length === 0, config: out, problems };
  }
  function _pick(c) {
    const o = {};
    if (typeof c.enabled === 'boolean') o.enabled = c.enabled;
    if (c.where === 'server') o.where = 'server';
    if (INTERVALS.includes(c.intervalMin)) o.intervalMin = c.intervalMin;
    if (Array.isArray(c.windows) && c.windows.length <= MAX_WINDOWS && c.windows.every(w => !_windowProblem(w))) {
      o.windows = c.windows.map(w => ({ days: Array.from(new Set(w.days)).sort((a, b) => a - b), from: w.from, to: w.to }));
    }
    return o;
  }

  // ── STATO ─────────────────────────────────────────────────
  function emptyState() { return { v: 1, rev: 0, running: null, lastRun: null, history: [], consecutiveFailures: 0, missed: [], nextAt: null }; }

  function _counts(c) {
    const o = {};
    if (c && typeof c === 'object' && !Array.isArray(c)) {
      let n = 0;
      for (const k of Object.keys(c)) {
        if (n >= 20) break;
        if (/^[a-z][A-Za-z0-9]{0,23}$/.test(k) && _isNum(c[k])) { o[k] = c[k]; n++; }
      }
    }
    return o;
  }
  function _steps(list, secrets) {
    const out = [];
    for (const s of (Array.isArray(list) ? list : [])) {
      if (!s || !STEP_NAMES.includes(s.step)) continue;
      const row = { step: s.step, ok: s.ok === true, ms: _isNum(s.ms) ? Math.max(0, Math.round(s.ms)) : 0 };
      if (s.note) row.note = safeText(s.note, secrets, 80);
      out.push(row);
    }
    return out.slice(0, 12);
  }
  function _basis(b) {
    const o = {};
    if (b && typeof b === 'object') {
      if (typeof b.etag === 'string') o.etag = safeText(b.etag, null, 80);
      if (_isNum(b.readAt)) o.readAt = b.readAt;
    }
    return o;
  }

  function _commit(state, fn) {
    const s = _clone(state);
    fn(s);
    s.rev = (state.rev || 0) + 1;
    return s;
  }
  function _pushHistory(s, row) {
    s.lastRun = row;
    s.history.push(row);
    if (s.history.length > HISTORY_MAX) s.history.splice(0, s.history.length - HISTORY_MAX);
  }

  function _reasonFor(outcome, reason) {
    if (outcome === 'ok') return '';
    const allowed = outcome === 'skipped' ? SKIP_REASONS : outcome === 'failed' ? FAIL_REASONS : PARTIAL_REASONS;
    const r = reason || (outcome === 'failed' ? 'error' : '');
    if (!allowed.includes(r)) throw new Error('Motivo non ammesso per l\'esito «' + outcome + '»: ' + String(reason));
    return r;
  }
  function _trigger(t) {
    if (!TRIGGERS.includes(t)) throw new Error('Origine del giro sconosciuta: ' + String(t));
    return t;
  }

  // Un giro che NON parte, ma che lascia comunque la sua riga (V4).
  function skipRun(state, a) {
    const reason = _reasonFor('skipped', a.reason);
    const trigger = _trigger(a.trigger);
    return _commit(state, s => {
      _pushHistory(s, { id: String(a.id), trigger, startedAt: a.now, endedAt: a.now, outcome: 'skipped', reason,
        detail: a.detail ? safeText(a.detail, a.secrets, 160) : '', counts: {}, steps: [], basis: {} });
    });
  }

  // Un giro che parte. Se ce n'e' gia' uno in corso NON parte, e lo dice: ritorna { state, started:false } con la riga «saltato».
  function beginRun(state, a) {
    const trigger = _trigger(a.trigger);
    if (state.running) {
      return { started: false, state: skipRun(state, { id: a.id, trigger, reason: 'previous-running', now: a.now }) };
    }
    return { started: true, state: _commit(state, s => { s.running = { id: String(a.id), trigger, startedAt: a.now }; }) };
  }

  function finishRun(state, a) {
    const outcome = a.outcome;
    if (!OUTCOMES.includes(outcome)) throw new Error('Esito sconosciuto: ' + String(outcome));
    const reason = _reasonFor(outcome, a.reason);
    const run = (state.running && state.running.id === String(a.id)) ? state.running : null;
    return _commit(state, s => {
      s.running = run ? null : s.running;
      _pushHistory(s, {
        id: String(a.id), trigger: run ? run.trigger : _trigger(a.trigger || 'manual'), startedAt: run ? run.startedAt : a.now, endedAt: a.now,
        outcome, reason, detail: a.detail ? safeText(a.detail, a.secrets, 160) : '', counts: _counts(a.counts),
        steps: _steps(a.steps, a.secrets), basis: _basis(a.basis),
      });
      if (outcome === 'failed') s.consecutiveFailures = (s.consecutiveFailures || 0) + 1;
      else if (outcome === 'ok' || outcome === 'partial') s.consecutiveFailures = 0;
    });
  }

  // All'avvio del server (o alla sua chiusura ordinata): un giro rimasto «in corso» non sta piu' girando.
  function recoverInterrupted(state, a) {
    if (!state.running) return state;
    const reason = a.reason === 'stopped' ? 'stopped' : 'interrupted';
    const run = state.running;
    return _commit(state, s => {
      s.running = null;
      _pushHistory(s, { id: run.id, trigger: run.trigger, startedAt: run.startedAt, endedAt: a.now, outcome: 'failed', reason,
        detail: '', counts: {}, steps: [], basis: {} });
      s.consecutiveFailures = (s.consecutiveFailures || 0) + 1;
    });
  }

  function noteMissed(state, a) {
    if (!_isNum(a.from) || !_isNum(a.to) || a.to < a.from) throw new Error('Intervallo mancato non valido');
    return _commit(state, s => {
      s.missed.push({ from: a.from, to: a.to });
      if (s.missed.length > MISSED_MAX) s.missed.splice(0, s.missed.length - MISSED_MAX);
    });
  }
  function setNextAt(state, nextAt) {
    return _commit(state, s => { s.nextAt = _isNum(nextAt) ? nextAt : null; });
  }

  // ── CODA ──────────────────────────────────────────────────
  // I campi che ogni GENERE di proposta puo' portare. Un campo che non e' qui non entra, qualunque cosa arrivi (V6).
  const KINDS = Object.freeze({
    ipChanged: { patch: ['oldIp', 'newIp', 'mac'], precondition: ['nodeId', 'ip'] },
  });

  function emptyQueue() { return { v: 1, rev: 0, items: [] }; }

  function _scalars(src, fields) {
    const o = {};
    if (src && typeof src === 'object') {
      for (const f of fields) {
        const v = src[f];
        if (typeof v === 'string') o[f] = safeText(v, null, 120);
        else if (_isNum(v) || typeof v === 'boolean') o[f] = v;
      }
    }
    return o;
  }
  function _hash(str) { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0; return h.toString(36); }

  function _cleanProposal(p) {
    if (!p || typeof p !== 'object' || !KINDS[p.kind] || typeof p.key !== 'string' || !p.key) return null;
    const k = KINDS[p.kind];
    return {
      kind: p.kind, key: safeText(p.key, null, 160), nodeId: safeText(p.nodeId, null, 80), label: safeText(p.label, null, 120),
      summary: safeText(p.summary, null, 200), patch: _scalars(p.patch, k.patch), precondition: _scalars(p.precondition, k.precondition),
      basis: _basis(p.basis), preauthorized: p.preauthorized === true,
    };
  }

  function mergeProposals(queue, proposals, a) {
    const before = JSON.stringify(queue);
    const q = _clone(queue);
    const now = a.now;
    const ignored = new Set(Array.isArray(a.ignored) ? a.ignored : []);
    let added = 0, refreshed = 0, staled = 0, overflow = 0;

    // 1) scadenze: una «new» vecchia di 30 giorni e' superata; le risolte vecchie di 30 giorni se ne vanno.
    for (const it of q.items) {
      if (it.status === 'new' && now - it.createdAt > QUEUE_KEEP_MS) { it.status = 'stale'; it.staleReason = 'expired'; it.resolvedAt = now; staled++; }
    }
    q.items = q.items.filter(it => it.status === 'new' || !(now - (it.resolvedAt || it.createdAt) > QUEUE_KEEP_MS));

    // 2) le proposte di questo giro
    const seen = new Set();
    for (const raw of (Array.isArray(proposals) ? proposals : [])) {
      const p = _cleanProposal(raw);
      if (!p || ignored.has(p.key)) continue;
      seen.add(p.key);
      const open = q.items.find(i => i.key === p.key && i.status === 'new');
      if (open) { Object.assign(open, { label: p.label, summary: p.summary, patch: p.patch, precondition: p.precondition, basis: p.basis, preauthorized: p.preauthorized, lastSeenAt: now }); refreshed++; continue; }
      if (q.items.some(i => i.key === p.key && i.status === 'rejected')) continue;   // «no» e' no: non rispunta finche' la risposta e' viva
      if (q.items.length >= QUEUE_MAX) { overflow++; continue; }
      q.items.push(Object.assign({ id: 'p' + _hash(p.key) + '-' + now.toString(36), status: 'new', createdAt: now, lastSeenAt: now, runId: String(a.runId || '') }, p));
      added++;
    }

    // 3) un giro COMPLETO che non la vede piu' dice che e' superata; uno parziale non puo' dirlo.
    if (a.complete === true) {
      for (const it of q.items) {
        if (it.status === 'new' && !seen.has(it.key)) { it.status = 'stale'; it.staleReason = 'gone'; it.resolvedAt = now; staled++; }
      }
    }
    if (JSON.stringify(q) !== before) q.rev = (queue.rev || 0) + 1;
    return { queue: q, added, refreshed, staled, overflow };
  }

  function resolveItem(queue, id, a) {
    if (a.status !== 'approved' && a.status !== 'rejected') return { ok: false, error: 'bad-status', queue };
    const i = queue.items.findIndex(x => x.id === id);
    if (i < 0) return { ok: false, error: 'not-found', queue };
    if (queue.items[i].status !== 'new') return { ok: false, error: 'not-open', queue };
    const q = _clone(queue);
    Object.assign(q.items[i], { status: a.status, resolvedAt: a.now, resolvedBy: safeText(a.by, null, 60) });
    q.rev = (queue.rev || 0) + 1;
    return { ok: true, queue: q, item: q.items[i] };
  }

  // Un esito che chi apre la Storia o guarda l'indicatore deve RITROVARE: fallito, parziale, o saltato per un problema.
  function isAlarming(outcome, reason) {
    return outcome === 'failed' || outcome === 'partial' || (outcome === 'skipped' && !CHOICE_SKIPS.includes(reason));
  }

  return {
    CHOICE_SKIPS, isAlarming, INTERVALS, TRIGGERS, OUTCOMES, SKIP_REASONS, FAIL_REASONS, PARTIAL_REASONS, STEP_NAMES, KINDS, QUEUE_MAX,
    safeText, defaultConfig, validateConfig,
    emptyState, beginRun, finishRun, skipRun, recoverInterrupted, noteMissed, setNextAt,
    emptyQueue, mergeProposals, resolveItem,
  };
});

// ============================================================
// NOTIFY-RULES — QUANDO e COSA si manda per posta. Logica PURA (UMD-lite, Node + browser): niente rete, niente file, niente orologio
// proprio (il chiamante passa `now`).
//
// Un EVENTO è una cosa accaduta che qualcuno vuole sapere: { type, at, project, severity, title, detail }. Gli eventi si mettono in una
// CODA; ogni tanto lo scheduler del server chiede a `planDelivery` se è ora di mandarli, e `buildDigest` ne fa UN messaggio solo.
//
//   rules = {
//     events: { 'verify.changes': true, … },      quali tipi di evento interessano (un tipo non elencato = spento): vedi EVENT_TYPES
//     mode: 'immediate' | 'hourly' | 'daily',     subito (al prossimo giro dello scheduler) · al più uno all'ora · uno al giorno
//     dailyAt: 'HH:MM',                           per 'daily': dopo quest'ora, una volta per giorno
//     maxPerDay: 10,                              tetto di messaggi in 24 ore: oltre, gli eventi restano in coda
//     quiet: { enabled, from: 'HH:MM', to: 'HH:MM' }   orari silenziosi (anche a cavallo della mezzanotte): niente messaggi, gli eventi aspettano
//   }
//
// ⚠️ Un evento NON va perso perché «non è l'ora»: resta in coda (fino a QUEUE_MAX; oltre, i più vecchi cadono e si CONTANO: il messaggio dice
//    «+N più vecchi non elencati»). E un messaggio che non parte per il tetto o per l'orario lo dice `planDelivery` con un MOTIVO, mai in silenzio.
// ============================================================
(function (root, factory) {
  const isNode = typeof module !== 'undefined' && module.exports;
  const api = factory(isNode ? require('./drift-report.js') : root, isNode ? require('./update-summary.js') : root);
  if (isNode) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function (drift, upd) {
  'use strict';

  /** I tipi di evento che oggi hanno un produttore. Ogni tipo nuovo (un giro fallito, uno saltato…) si aggiunge QUI e nelle schede. */
  const EVENT_TYPES = Object.freeze(['verify.changes', 'automation.proposals', 'automation.failed', 'deadlines.due']);
  const MODES = Object.freeze(['immediate', 'hourly', 'daily']);
  const QUEUE_MAX = 100;
  const DEFAULT_RULES = Object.freeze({
    events: Object.freeze({ 'verify.changes': true, 'automation.proposals': true, 'automation.failed': true, 'deadlines.due': true }),
    mode: 'immediate',
    dailyAt: '08:00',
    maxPerDay: 10,
    quiet: Object.freeze({ enabled: false, from: '22:00', to: '07:00' }),
  });

  const HOUR = 3600 * 1000, DAY = 24 * HOUR;

  function _hhmm(s, fallback) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(s == null ? '' : s).trim());
    if (!m) return fallback;
    const h = Number(m[1]), mi = Number(m[2]);
    return h >= 0 && h <= 23 && mi >= 0 && mi <= 59 ? String(h).padStart(2, '0') + ':' + m[2] : fallback;
  }
  const _mins = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };

  /** Un valore del modulo è valido? (per chi salva a pezzi: un valore non valido NON cambia quello di prima, non torna al predefinito.) */
  const isHHMM = (s) => _hhmm(s, null) !== null;
  const isMaxPerDay = (n) => { const v = Number.parseInt(n, 10); return Number.isInteger(v) && v >= 1 && v <= 200; };

  /** Le regole come devono essere: solo i campi noti, valori in scala, mai un tipo di evento inventato. */
  function normalizeRules(raw) {
    const r = (raw && typeof raw === 'object') ? raw : {};
    const ev = (r.events && typeof r.events === 'object') ? r.events : {};
    const events = {};
    for (const t of EVENT_TYPES) events[t] = ev[t] === undefined ? DEFAULT_RULES.events[t] === true : ev[t] === true;
    const max = Number.parseInt(r.maxPerDay, 10);
    const q = (r.quiet && typeof r.quiet === 'object') ? r.quiet : {};
    return {
      events,
      mode: MODES.includes(r.mode) ? r.mode : DEFAULT_RULES.mode,
      dailyAt: _hhmm(r.dailyAt, DEFAULT_RULES.dailyAt),
      maxPerDay: Number.isInteger(max) && max >= 1 && max <= 200 ? max : DEFAULT_RULES.maxPerDay,
      quiet: { enabled: q.enabled === true, from: _hhmm(q.from, DEFAULT_RULES.quiet.from), to: _hhmm(q.to, DEFAULT_RULES.quiet.to) },
    };
  }

  /** `now` cade negli orari silenziosi? Vale anche a cavallo della mezzanotte (22:00 → 07:00). Da == a = nessun silenzio (non «tutto il giorno»). */
  function inQuiet(quiet, now) {
    if (!quiet || !quiet.enabled) return false;
    const from = _mins(_hhmm(quiet.from, '22:00')), to = _mins(_hhmm(quiet.to, '07:00'));
    if (from === to) return false;
    const d = new Date(now), cur = d.getHours() * 60 + d.getMinutes();
    return from < to ? (cur >= from && cur < to) : (cur >= from || cur < to);
  }

  /** Aggiunge un evento alla coda: forma ripulita, tetto QUEUE_MAX (i più vecchi cadono, e se ne tiene il conto). Ritorna { queue, dropped }. */
  function enqueue(queue, event, now) {
    const list = Array.isArray(queue) ? queue.slice() : [];
    const e = event && typeof event === 'object' ? event : {};
    if (!EVENT_TYPES.includes(e.type)) return { queue: list, dropped: 0 };
    list.push({
      type: e.type,
      at: Number.isFinite(e.at) ? e.at : now,
      project: String(e.project == null ? '' : e.project).replace(/[\r\n]+/g, ' ').trim().slice(0, 80),
      severity: ['ok', 'warn', 'err'].includes(e.severity) ? e.severity : 'warn',
      lang: e.lang === 'en' ? 'en' : 'it',
      title: String(e.title == null ? '' : e.title).replace(/[\r\n]+/g, ' ').trim().slice(0, 160),
      detail: String(e.detail == null ? '' : e.detail).replace(/[\r\n]+/g, ' ').trim().slice(0, 300),
    });
    const dropped = Math.max(0, list.length - QUEUE_MAX);
    return { queue: dropped ? list.slice(dropped) : list, dropped };
  }

  /**
   * È ora di mandare? { send, events, reason } — `reason` quando NON si manda e c'era qualcosa da mandare:
   * 'quiet' (orari silenziosi) · 'cap' (tetto del giorno) · 'not-due' (la frequenza non è ancora scaduta). Coda vuota o canale spento: reason 'empty' / 'disabled'.
   * @param {{ rules:object, queue:object[], sentAt:number[], now:number, channelEnabled:boolean }} p `sentAt` = gli istanti degli ultimi invii
   */
  function planDelivery(p) {
    const rules = normalizeRules(p && p.rules);
    const now = p && p.now;
    if (!(p && p.channelEnabled)) return { send: false, events: [], reason: 'disabled' };
    const events = (Array.isArray(p.queue) ? p.queue : []).filter((e) => rules.events[e.type] === true);
    if (!events.length) return { send: false, events: [], reason: 'empty' };
    if (inQuiet(rules.quiet, now)) return { send: false, events, reason: 'quiet' };
    const sentAt = (Array.isArray(p.sentAt) ? p.sentAt : []).filter((x) => Number.isFinite(x));
    if (sentAt.filter((x) => now - x < DAY).length >= rules.maxPerDay) return { send: false, events, reason: 'cap' };
    const last = sentAt.length ? Math.max.apply(null, sentAt) : 0;
    if (rules.mode === 'hourly' && last && now - last < HOUR) return { send: false, events, reason: 'not-due' };
    if (rules.mode === 'daily') {
      const d = new Date(now), cur = d.getHours() * 60 + d.getMinutes();
      const todayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      if (cur < _mins(rules.dailyAt) || (last && last >= todayStart)) return { send: false, events, reason: 'not-due' };
    }
    return { send: true, events, reason: null };
  }

  const WORDS = {
    it: {
      subject1: 'InfraNet Pro — 1 novità', subjectN: 'InfraNet Pro — {n} novità', sev: { ok: 'a posto', warn: 'da vedere', err: 'errore' },
      head: 'Dall’ultimo messaggio:', more: '… e {n} più vecchi non elencati.',
      foot: 'Messaggio automatico di InfraNet Pro. Le regole (quando, quanti al giorno, orari silenziosi) stanno in Impostazioni → Notifiche.',
    },
    en: {
      subject1: 'InfraNet Pro — 1 update', subjectN: 'InfraNet Pro — {n} updates', sev: { ok: 'all clear', warn: 'to check', err: 'error' },
      head: 'Since the last message:', more: '… and {n} older ones not listed.',
      foot: 'Automatic message from InfraNet Pro. The rules (when, how many per day, quiet hours) are in Settings → Notifications.',
    },
  };

  /** Un messaggio solo per tutti gli eventi: oggetto + testo. Al più 20 eventi elencati (i più recenti); degli altri si dice quanti. */
  function buildDigest(events, lang, droppedBefore) {
    const W = WORDS[lang === 'en' ? 'en' : 'it'];
    const list = (Array.isArray(events) ? events : []).slice().sort((a, b) => a.at - b.at);
    const shown = list.slice(-20);
    const hidden = list.length - shown.length + (Number.isFinite(droppedBefore) ? droppedBefore : 0);
    const subject = list.length === 1 ? W.subject1 : W.subjectN.replace('{n}', String(list.length));
    const lines = [W.head, ''];
    for (const e of shown) {
      const d = new Date(e.at);
      const when = Number.isNaN(d.getTime()) ? '' : String(d.getDate()).padStart(2, '0') + '/' + String(d.getMonth() + 1).padStart(2, '0') + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
      lines.push('• ' + (when ? when + ' · ' : '') + (e.project ? e.project + ' · ' : '') + '[' + (W.sev[e.severity] || e.severity) + '] ' + e.title);
      if (e.detail) lines.push('    ' + e.detail);
    }
    if (hidden > 0) lines.push('', W.more.replace('{n}', String(hidden)));
    lines.push('', '—', W.foot, '');
    return { subject, text: lines.join('\n') };
  }

  const EV = {
    it: { n: 'nuovi', c: 'cambi di stato', i: 'identità', ip: 'IP cambiati', se: 'sensori', o: 'prese spostate', t: (n) => n + ' differenze fra il documento e la rete', back: 'La rete è di nuovo allineata al documento' },
    en: { n: 'new', c: 'state changes', i: 'identities', ip: 'IPs changed', se: 'sensors', o: 'outlets moved', t: (n) => n + ' differences between the document and the network', back: 'The network is aligned with the document again' },
  };

  /**
   * Dalla Verifica appena finita (e da quella di prima) all'evento da notificare, o null. Si avvisa quando c'è qualcosa in PIÙ da vedere
   * (le discrepanze nascono o crescono) e quando la rete RIENTRA (da «da vedere» ad «allineato»). Una Verifica «cieca» (nulla di verificabile)
   * non è una buona né una cattiva notizia: nessun avviso. `prev`/`next` = `state.lastVerify` ({ at, counts, banner }).
   */
  function verifyEvent(prev, next, project, lang) {
    if (!next || typeof next !== 'object') return null;
    const W = EV[lang === 'en' ? 'en' : 'it'];
    const nc = next.counts || {}, pc = (prev && prev.counts) || {};
    const act = drift.driftActionable(nc), pact = prev ? drift.driftActionable(pc) : 0;
    const base = { type: 'verify.changes', at: Number.isFinite(next.at) ? next.at : undefined, project: project || '', lang: lang === 'en' ? 'en' : 'it' };
    if (next.banner === 'discrepancies' && (!prev || prev.banner !== 'discrepancies' || act > pact)) {
      const s = upd.summarizeDriftReport({ counts: nc });
      const bits = [];
      if (s.newCount) bits.push(s.newCount + ' ' + W.n);
      if (s.changedCount) bits.push(s.changedCount + ' ' + W.c);
      if (s.identityCount) bits.push(s.identityCount + ' ' + W.i);
      if ((nc.ipChanged || 0) > 0) bits.push(nc.ipChanged + ' ' + W.ip);
      if ((nc.sensorHealth || 0) > 0) bits.push(nc.sensorHealth + ' ' + W.se);
      if ((nc.outletMoved || 0) > 0) bits.push(nc.outletMoved + ' ' + W.o);
      return Object.assign(base, { severity: 'warn', title: W.t(act), detail: bits.join(' · ') });
    }
    if (next.banner === 'aligned' && prev && prev.banner === 'discrepancies') {
      return Object.assign(base, { severity: 'ok', title: W.back, detail: '' });
    }
    return null;
  }

  // ── Gli eventi del giro automatico sul SERVER (nascono lì, senza browser) ─────────────────────────────────────────────────
  // Numeri, un codice di motivo noto e il nome del progetto: mai indirizzi, nomi di apparati o testo libero del server.
  const AUTO = {
    it: {
      props1: 'Presenza in rete ha preparato 1 proposta', propsN: (n) => 'Presenza in rete ha preparato ' + n + ' proposte', propsD: 'Aspettano la tua approvazione nel progetto: nulla è stato cambiato.',
      failed: 'Presenza in rete: il controllo non è andato a buon fine', partial: 'Presenza in rete: il controllo è andato a metà', skipped: 'Presenza in rete: il controllo non è partito',
      reason: {
        error: 'errore imprevisto', timeout: 'la rete non ha risposto in tempo', interrupted: 'il server si è fermato durante il controllo', stopped: 'il server è stato chiuso durante il controllo',
        'project-unreadable': 'il progetto non si riesce a leggere', 'project-deleted': 'il progetto non c’è più', 'some-unread': 'alcuni indirizzi non sono stati letti', 'some-unreachable': 'alcuni indirizzi non rispondono',
        'no-targets': 'nel progetto non c’è nessun indirizzo da controllare', 'server-was-off': 'il server era spento', 'disabled-by-env': 'il controllo è spento da chi gestisce il server',
      },
    },
    en: {
      props1: 'Network presence prepared 1 proposal', propsN: (n) => 'Network presence prepared ' + n + ' proposals', propsD: 'They are waiting for your approval in the project: nothing has been changed.',
      failed: 'Network presence: the check did not complete', partial: 'Network presence: the check only half completed', skipped: 'Network presence: the check did not start',
      reason: {
        error: 'unexpected error', timeout: 'the network did not answer in time', interrupted: 'the server stopped during the check', stopped: 'the server was shut down during the check',
        'project-unreadable': 'the project cannot be read', 'project-deleted': 'the project is gone', 'some-unread': 'some addresses could not be read', 'some-unreachable': 'some addresses do not answer',
        'no-targets': 'the project has no address to check', 'server-was-off': 'the server was off', 'disabled-by-env': 'the check is switched off by whoever runs the server',
      },
    },
  };

  /**
   * Il giro automatico ha finito: all'evento da notificare, o null.
   *   kind 'proposals': p = { project, added, at, lang } — solo se il giro ha messo in coda proposte NUOVE (added > 0).
   *   kind 'run':       p = { project, outcome, reason, at, lang } — solo un giro andato male (failed / partial / skipped per un problema).
   * Il chiamante decide se un esito è «allarmante» (lib/automation-state `isAlarming`); qui si guarda solo che non sia ok.
   */
  function automationEvent(kind, p, lang) {
    const W = AUTO[lang === 'en' ? 'en' : 'it'];
    const q = p || {};
    const base = { at: Number.isFinite(q.at) ? q.at : undefined, project: q.project || '', lang: lang === 'en' ? 'en' : 'it' };
    if (kind === 'proposals') {
      const n = Number.isInteger(q.added) ? q.added : 0;
      if (n < 1) return null;
      return Object.assign(base, { type: 'automation.proposals', severity: 'warn', title: n === 1 ? W.props1 : W.propsN(n), detail: W.propsD });
    }
    if (kind === 'run') {
      if (!['failed', 'partial', 'skipped'].includes(q.outcome)) return null;
      return Object.assign(base, { type: 'automation.failed', severity: q.outcome === 'failed' ? 'err' : 'warn', title: W[q.outcome], detail: Object.prototype.hasOwnProperty.call(W.reason, q.reason) ? W.reason[q.reason] : '' });
    }
    return null;
  }

  /** Scadenze arrivate a una soglia: SOLO numeri, mai nomi (come gli altri avvisi). p = { expired, soon, at } */
  function deadlineEvent(p, lang) {
    const q = p || {};
    const ex = Number.isInteger(q.expired) ? q.expired : 0, soon = Number.isInteger(q.soon) ? q.soon : 0;
    const num = (k) => (Number.isInteger(q[k]) ? q[k] : 0);
    const eol = num('eol'), eolSoon = num('eolSoon'), war = num('warranty'), warSoon = num('warrantySoon'), bk = num('backupLate'), bkf = num('backupFailed');
    if (ex + soon + eol + eolSoon + war + warSoon + bk + bkf < 1) return null;
    const en = lang === 'en';
    const bits = [];
    const say = (n, it1, itN, enText) => { if (n) bits.push(en ? n + ' ' + enText : (n === 1 ? '1 ' + it1 : n + ' ' + itN)); };
    say(ex, 'scaduta', 'scadute', 'expired');
    say(soon, 'in scadenza', 'in scadenza', 'expiring soon');
    say(eol, 'apparato a fine vita', 'apparati a fine vita', 'device(s) at end of life');
    say(eolSoon, 'apparato vicino a fine vita', 'apparati vicini a fine vita', 'device(s) near end of life');
    say(war, 'garanzia scaduta', 'garanzie scadute', 'warranty(ies) expired');
    say(warSoon, 'garanzia in scadenza', 'garanzie in scadenza', 'warranty(ies) expiring soon');
    say(bk, 'backup in ritardo', 'backup in ritardo', 'device backup(s) late');
    say(bkf, 'backup non riuscito', 'backup non riusciti', 'device backup(s) failed');
    const onlyBackup = bk + bkf > 0 && ex + soon + eol + eolSoon + war + warSoon === 0;
    return { type: 'deadlines.due', at: Number.isFinite(q.at) ? q.at : undefined, project: '', lang: en ? 'en' : 'it', severity: ex || eol || war || bkf ? 'err' : 'warn',
      title: (onlyBackup ? (en ? 'Backups: ' : 'Backup: ') : (en ? 'Expiry dates: ' : 'Scadenze: ')) + bits.join(', '),
      detail: onlyBackup ? (en ? 'See Device backups in the user menu.' : 'Vedi «Backup degli apparati» nel menu utente.') : (en ? 'See Settings → Expiry dates.' : 'Vedi Impostazioni → Scadenze.') };
  }

  return { deadlineEvent, EVENT_TYPES, MODES, QUEUE_MAX, DEFAULT_RULES, isHHMM, isMaxPerDay, normalizeRules, inQuiet, enqueue, planDelivery, buildDigest, verifyEvent, automationEvent };
});

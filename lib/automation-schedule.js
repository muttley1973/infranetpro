// ============================================================
// GIRO AUTOMATICO — le fasce orarie e le prossime scadenze (UMD-lite, browser + Node · puro · vendor-neutral)
// ============================================================
// Due tempi diversi, tenuti separati di proposito (piano 18/12/2026, §12.5):
//   · fra un giro e l'altro: MILLISECONDI ASSOLUTI (un intervallo di 6 ore e' 6 ore, anche quando le lancette si spostano);
//   · «sono in fascia?»: l'ORA DEL MURO del fuso del SERVER (un fuso IANA: `Europe/Rome`), non quello del browser.
// L'ora legale tocca soltanto il secondo: un'ora che NON esiste (02:30 in primavera) vale come l'inizio della prima ora valida (si
// cerca minuto per minuto e si trova la prima che esiste); un'ora che si RIPETE (autunno) non fa partire due giri, perche' fra due giri
// passa sempre un intervallo intero e lo decide l'ultimo giro, non l'orologio.
// Nessuna dipendenza: `Intl` e' di Node (e del browser). Un fuso che non esiste ricade su UTC (`safeTz`), mai un'eccezione.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, { automationSchedule: api });
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MIN = 60000;
  const DAYS_AHEAD = 8;   // oltre una settimana senza una fascia raggiungibile, la config e' sbagliata: si dice «nessuna»
  const _fmt = new Map();
  const _offsets = new Map();   // «fuso|quarto d'ora» → scarto dall'UTC in ms
  const BUCKET = 15 * MIN;       // lo scarto cambia solo alle transizioni di ora legale, che cadono su multipli di 15 minuti (UTC)

  const _tzOk = new Map();   // costruire un Intl.DateTimeFormat e' lento: la risposta per fuso si ricorda
  function safeTz(tz) {
    if (typeof tz !== 'string' || !tz) return 'UTC';
    let ok = _tzOk.get(tz);
    if (ok === undefined) {
      try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); ok = true; } catch (_) { ok = false; }
      if (_tzOk.size > 200) _tzOk.clear();
      _tzOk.set(tz, ok);
    }
    return ok ? tz : 'UTC';
  }
  function _formatter(tz) {
    let f = _fmt.get(tz);
    if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }); _fmt.set(tz, f); }
    return f;
  }
  // Quanto l'ora del muro di `tz` e' avanti rispetto all'UTC, in ms, a quell'istante. Il formattatore (lento) si interroga UNA volta per
  // quarto d'ora: cercare una fascia scorrendo i minuti di una settimana costerebbe altrimenti ~1,4 s.
  function _offsetMs(ms, tz) {
    const key = tz + '|' + Math.floor(ms / BUCKET);
    let off = _offsets.get(key);
    if (off === undefined) {
      const t = Math.floor(ms / BUCKET) * BUCKET;
      let y = 1970, mo = 1, d = 1, h = 0, mi = 0;
      for (const p of _formatter(tz).formatToParts(new Date(t))) {
        if (p.type === 'year') y = parseInt(p.value, 10); else if (p.type === 'month') mo = parseInt(p.value, 10);
        else if (p.type === 'day') d = parseInt(p.value, 10); else if (p.type === 'hour') h = parseInt(p.value, 10) % 24;
        else if (p.type === 'minute') mi = parseInt(p.value, 10);
      }
      off = Date.UTC(y, mo - 1, d, h, mi) - t;
      if (_offsets.size > 5000) _offsets.clear();
      _offsets.set(key, off);
    }
    return off;
  }

  // Giorno della settimana (0 = domenica) e minuti dalla mezzanotte, nell'ora del muro di `tz`.
  function localParts(ms, tz) {
    const local = ms + _offsetMs(ms, safeTz(tz));
    const d = new Date(local);
    return { dow: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
  }
  const _min = (hhmm) => parseInt(hhmm.slice(0, 2), 10) * 60 + parseInt(hhmm.slice(3, 5), 10);

  // Senza fasce il giro e' sempre permesso. L'inizio e' incluso, la fine no; una fascia che attraversa la mezzanotte
  // appartiene al giorno in cui INIZIA.
  function inWindow(windows, ms, tz) {
    if (!Array.isArray(windows) || !windows.length) return true;
    const { dow, minutes } = localParts(ms, tz);
    const ieri = (dow + 6) % 7;
    for (const w of windows) {
      const from = _min(w.from), to = _min(w.to);
      if (from < to) { if (w.days.includes(dow) && minutes >= from && minutes < to) return true; }
      else {
        if (w.days.includes(dow) && minutes >= from) return true;     // la sera in cui inizia
        if (w.days.includes(ieri) && minutes < to) return true;       // la mattina dopo
      }
    }
    return false;
  }

  // Il primo istante (a minuto intero) dal quale si e' in fascia, o null se in `DAYS_AHEAD` giorni non ce n'e'.
  function nextAllowedMs(windows, fromMs, tz) {
    if (inWindow(windows, fromMs, tz)) return fromMs;
    let t = Math.ceil(fromMs / MIN) * MIN;
    const end = fromMs + DAYS_AHEAD * 86400e3;
    for (; t <= end; t += MIN) if (inWindow(windows, t, tz)) return t;
    return null;
  }

  // Le prossime `count` scadenze. Un giro gia' dovuto parte ADESSO (mai nel passato); poi ogni intervallo, spostato all'inizio della fascia.
  function nextRunTimes(config, a) {
    const interval = ((config && config.intervalMin) || 360) * MIN;
    const windows = config && config.windows;
    const out = [];
    let t = a.lastRunAt == null ? a.now + interval : Math.max(a.lastRunAt + interval, a.now);
    for (let i = 0; i < (a.count || 1); i++) {
      const ok = nextAllowedMs(windows, t, a.tz);
      if (ok == null) break;
      out.push(ok);
      t = ok + interval;
    }
    return out;
  }

  return { safeTz, localParts, inWindow, nextAllowedMs, nextRunTimes };
});

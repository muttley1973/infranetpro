// ============================================================
// SNAPSHOT RETENTION — quali fotografie del progetto si tengono (UMD-lite, browser + Node · puro · vendor-neutral)
// ============================================================
// La regola di conservazione sta QUI e non dentro l'archivio a file (`server/history-store-fs.js`): è una DECISIONE sul tempo, non un
// dettaglio del disco. Il giorno che lo storico passa a SQLite (ADR D7, interfaccia `historyStore`) il nuovo archivio chiama la stessa
// `snapThin` sull'elenco dei suoi record e cancella le righe che essa scarta: la politica non si riscrive, non si può far divergere
// fra i due archivi, e i suoi test (test/snapshot-retention.test.js) valgono per entrambi.
//
// Una macchina del tempo che butta tutto a 30 giorni non mostra nessuna EVOLUZIONE: la storia si dirada, non finisce.
//   · meno di 48 ore ........ tutte
//   · 48 ore → 7 giorni ..... una per ora
//   · 7 → 90 giorni ......... una per giorno
//   · 90 giorni → 1 anno .... una per settimana (da lunedì)
//   · oltre ................. una per mese
// Le fotografie con un NOME (`label`) non si diradano, ma hanno un tetto TUTTO LORO (`LABELED_CAP`): senza, ogni import e ogni punto
// scritto a mano le accumulava, e a 600 con nome il tetto lasciava zero posti alle automatiche — ogni fotografia nuova era scartata appena
// creata. Il tetto dei nomi e' quello che avanza dal caso peggiore delle automatiche, cosi' queste hanno SEMPRE il loro posto; oltre, si
// scartano le piu' vecchie con nome.
//
// ⚠️ Il tetto deve BASTARE a contenere le finestre, altrimenti è lui la regola vera (la stessa lezione della timeline in
// `history-store-fs.js`). Caso peggiore: le 48 ore hanno una fotografia ogni 10 minuti (`SNAP_MIN_GAP_MS`, il ritmo massimo con cui il
// client ne crea una su Salva), poi 120 ore, 83 giorni, 39 settimane: ~530. `snapWorstCase()` lo ricalcola dalle costanti e il test
// lo confronta con `SNAPSHOT_CAP`. Una fotografia pesa ~20-40 KB compressa: 600 stanno in 12-24 MB per progetto, nel caso peggiore.
//
// Il timbro `at` è UTC («YYYY-MM-DD HH:MM:SS», senza fuso): si legge con `tmParseAt` (lib/time-machine.js), mai con Date.parse.

(function (root, factory) {
  const api = factory(typeof module !== 'undefined' && module.exports ? require('./time-machine.js') : root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function (tm) {
  'use strict';

  const HOUR = 3600e3, DAY = 86400e3;
  const SNAPSHOT_CAP     = 600;
  const SNAP_KEEP_ALL_MS = 48 * HOUR;
  const SNAP_HOURLY_MS   = 7 * DAY;
  const SNAP_DAILY_MS    = 90 * DAY;
  const SNAP_WEEKLY_MS   = 365 * DAY;
  const SNAP_MIN_GAP_MS  = 10 * 60 * 1000;

  // Il numero massimo di fotografie NON etichettate che le finestre possono tenere (nel caso peggiore), per confrontarlo col tetto.
  function snapWorstCase() {
    return Math.ceil(SNAP_KEEP_ALL_MS / SNAP_MIN_GAP_MS)                                  // le ultime 48 ore, una ogni 10 minuti
      + Math.ceil((SNAP_HOURLY_MS - SNAP_KEEP_ALL_MS) / HOUR)                             // 48 ore → 7 giorni: una per ora
      + Math.ceil((SNAP_DAILY_MS - SNAP_HOURLY_MS) / DAY)                                 // 7 → 90 giorni: una per giorno
      + Math.ceil((SNAP_WEEKLY_MS - SNAP_DAILY_MS) / (7 * DAY)) + 1;                      // 90 giorni → 1 anno: una per settimana (+1 per il bordo)
  }

  // Quante fotografie con un NOME si tengono: il tetto meno il caso peggiore delle automatiche (v. in cima).
  const LABELED_CAP = Math.max(0, SNAPSHOT_CAP - snapWorstCase());

  // Decide quali record tenere. `metas` = [{ id, at, label? }, …] (altri campi ignorati). `now` in ms. `cap` = il tetto (di partenza
  // SNAPSHOT_CAP). Ritorna { keep: Set(id), drop: [id] }: l'archivio cancella i `drop`. Niente viene modificato.
  function snapThin(metas, now, cap) {
    const list = Array.isArray(metas) ? metas : [];
    const tetto = Number.isFinite(cap) ? cap : SNAPSHOT_CAP;
    const unlabeled = list.filter((m) => !m.label);
    // Con nome: le piu' recenti, fino a LABELED_CAP (e mai piu' del tetto intero, per chi lo abbassa).
    const labeledAll = list.filter((m) => m.label).sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const labeledMax = Math.min(LABELED_CAP, tetto);
    const labeled = labeledAll.length > labeledMax ? labeledAll.slice(labeledAll.length - labeledMax) : labeledAll;
    const keep = new Set(labeled.map((m) => m.id));
    // Ordina per data ASC; itera dal PIÙ RECENTE per tenere il più nuovo di ogni bucket.
    const asc = unlabeled.slice().sort((a, b) => String(a.at).localeCompare(String(b.at)));
    const hourSeen = new Set(), daySeen = new Set(), weekSeen = new Set(), monthSeen = new Set();
    const kept = [];
    const keepFirst = (seen, k, m) => { if (!seen.has(k)) { seen.add(k); kept.push(m); } };
    for (let i = asc.length - 1; i >= 0; i--) {
      const m = asc[i];
      const t = tm.tmParseAt(m.at), tt = Number.isFinite(t) ? t : 0;
      const age = now - tt;
      if (age < SNAP_KEEP_ALL_MS) { kept.push(m); continue; }                                              // < 48h: tutte
      if (age < SNAP_HOURLY_MS)   { keepFirst(hourSeen, String(m.at).slice(0, 13), m); continue; }         // una per ora
      if (age < SNAP_DAILY_MS)    { keepFirst(daySeen,  String(m.at).slice(0, 10), m); continue; }         // una per giorno
      if (age < SNAP_WEEKLY_MS)   { keepFirst(weekSeen, Math.floor((tt - 4 * DAY) / (7 * DAY)), m); continue; }   // una per settimana, da lunedì (il 1/1/1970 era un giovedì)
      keepFirst(monthSeen, String(m.at).slice(0, 7), m);                                                   // una per mese
    }
    // Cap sulle NON etichettate (le etichettate non contano nel taglio, ma occupano il tetto).
    const allow = Math.max(0, tetto - labeled.length);
    let capped = kept.slice().sort((a, b) => String(a.at).localeCompare(String(b.at)));   // ASC
    if (capped.length > allow) capped = capped.slice(capped.length - allow);              // tieni le più recenti
    capped.forEach((m) => keep.add(m.id));
    const drop = list.filter((m) => !keep.has(m.id)).map((m) => m.id);
    return { keep, drop };
  }

  // Il FRENO delle fotografie su Salva, UNO PER PROGETTO: il caso peggiore qui sopra conta una fotografia ogni
  // `SNAP_MIN_GAP_MS` per progetto, e il conto di un progetto non deve fermare le fotografie di un altro (un progetto
  // appena importato restava senza, perché un Salva altrove aveva già «speso» i dieci minuti).
  // `wait(pid, now)` = millisecondi che mancano prima che `pid` possa farne un'altra (0 = subito); `took` segna che l'ha fatta.
  function createSaveBrake(gapMs) {
    const gap = Number.isFinite(gapMs) ? gapMs : SNAP_MIN_GAP_MS;
    const last = new Map();
    return {
      wait(pid, now) {
        const l = last.get(String(pid));
        return l === undefined ? 0 : Math.max(0, gap - (now - l));
      },
      took(pid, now) { last.set(String(pid), now); },
    };
  }

  return { SNAPSHOT_CAP, LABELED_CAP, SNAP_KEEP_ALL_MS, SNAP_HOURLY_MS, SNAP_DAILY_MS, SNAP_WEEKLY_MS, SNAP_MIN_GAP_MS, snapWorstCase, snapThin, createSaveBrake };
});

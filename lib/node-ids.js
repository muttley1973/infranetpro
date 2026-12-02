// ============================================================
// GLI ID DEGLI APPARATI — un numero dato non si ridà più (UMD-lite, browser + Node · vendor-neutral)
// ============================================================
// Un apparato si chiama `<prefisso del tipo><numero>`: `sw3`, `prn8`, `wp41` (il prefisso: NODE_ID_PREFIX in src/app-types.js).
// Fino alla 2.18.0 il numero nuovo era «il più alto che c'è + 1»: cancellata l'ULTIMA stampante (`prn8`), la stampante dopo
// riprendeva `prn8`. Per il progetto di adesso era innocuo; per la STORIA no. La Time Machine (lib/time-machine.js,
// `tmChangeMarks`) accoppia l'allora e l'adesso per id, e accoppiava così due apparati diversi: la stampante tolta compariva
// «cambiata (Nome, Marca…)» invece che tolta, e quella nuova non compariva aggiunta. Un'affermazione sbagliata, in un colore.
//
// La regola: per ogni prefisso il progetto ricorda l'ULTIMO numero dato (`state.idSeq`, es. `{ prn: 9, pc: 35 }`), e il prossimo
// numero è il più alto fra quello e quelli in uso, più uno. Il contatore non torna MAI indietro: nemmeno con Annulla (un
// apparato creato e annullato ha comunque «usato» il suo numero, e un salvataggio automatico può averlo già messo in una
// fotografia). Un progetto che arriva senza contatore lo riceve dagli id che ha (`nodeIdMax`) e, se ha una storia, dagli id più
// alti delle sue fotografie (il server li annota nell'indice, v. server/history-store-fs.js), così un numero cancellato PRIMA di
// questa versione non torna in circolo.
//
// Qui solo la logica pura; chi la usa: `_nextNodeId` e `_normalizeProjectNodeIds` (src/app.js), la Time Machine
// (src/app-time-machine.js), l'indice delle fotografie (server/history-store-fs.js).

(function (factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;   // niente globali sulla finestra: lo importa il bundle e lo richiedono server e test
})(function () {
  'use strict';

  // Un numero oltre questo non è un id che l'app ha dato: è un valore arrivato da fuori (un file, le API). Si ignora invece di
  // farlo diventare il contatore (un `1e300` porterebbe ogni id nuovo fuori dagli interi esatti).
  const MAX_SEQ = 1e9;
  const RX = /^([A-Za-z]+)(\d{1,10})$/;

  /** `'prn12'` → `{ prefix: 'prn', n: 12 }`; null se l'id non ha la forma «lettere + numero». */
  function nodeIdParts(id) {
    const m = RX.exec(String(id == null ? '' : id));
    if (!m) return null;
    const n = parseInt(m[2], 10);
    return Number.isSafeInteger(n) && n <= MAX_SEQ ? { prefix: m[1], n } : null;
  }

  /** Il numero più alto per prefisso fra gli apparati (o fra gli id) dati: `{ prn: 8, pc: 34 }`. */
  function nodeIdMax(nodes) {
    const out = {};
    (Array.isArray(nodes) ? nodes : []).forEach((x) => {
      const p = nodeIdParts(x && typeof x === 'object' ? x.id : x);
      if (p && !(out[p.prefix] >= p.n)) out[p.prefix] = p.n;
    });
    return out;
  }

  /**
   * Gli id più alti per prefisso come TESTO, uno scalare: `'ap9 pc35 prn9'` (ordinati). È la forma in cui l'indice delle fotografie
   * li ricorda (server/history-store-fs.js: il record resta una riga di tabella fatta di scalari); si rilegge con
   * `nodeIdMax(testo.split(' '))`. Vuoto se nessun id ha la forma «lettere + numero».
   */
  function nodeIdTopText(nodes) {
    const m = nodeIdMax(nodes);
    return Object.keys(m).sort().map((k) => k + m[k]).join(' ');
  }

  /**
   * Il contatore `seq` alzato con i numeri di `more` (stessa forma): per ogni prefisso vince il più alto, nessuno scende mai.
   * Ritorna un oggetto NUOVO; le voci che non sono «prefisso di lettere → intero fra 0 e MAX_SEQ» si scartano (il contatore
   * arriva anche da un file).
   */
  function mergeNodeIdSeq(seq, more) {
    const out = {};
    const add = (src) => {
      if (!src || typeof src !== 'object' || Array.isArray(src)) return;
      for (const k of Object.keys(src)) {
        const v = src[k];
        if (!/^[A-Za-z]+$/.test(k) || !Number.isSafeInteger(v) || v < 0 || v > MAX_SEQ) continue;
        if (!(out[k] >= v)) out[k] = v;
      }
    };
    add(seq); add(more);
    return out;
  }

  /**
   * Il prossimo id per `prefix`: più alto di ogni numero in `used` (un Set di id) e di `seq[prefix]`, e mai uno di `used`.
   * Ritorna `{ id, n }`; chi lo usa ricorda `n` nel contatore (mergeNodeIdSeq).
   */
  function nextNodeIdFor(prefix, used, seq) {
    const p = String(prefix || 'n');
    let max = 0;
    const ids = used instanceof Set ? used : new Set(Array.isArray(used) ? used.map(String) : []);
    for (const id of ids) {
      const q = nodeIdParts(id);
      if (q && q.prefix === p && q.n > max) max = q.n;
    }
    const s = mergeNodeIdSeq(seq, null)[p];
    if (Number.isSafeInteger(s) && s > max) max = s;
    // `n` supera ogni numero in uso con questo prefisso: `p + n` non può essere uno degli id in `ids` (un id con un numero che
    // nodeIdParts non legge — oltre MAX_SEQ — ha comunque un numero più lungo, quindi un testo diverso).
    const n = max + 1;
    return { id: p + n, n };
  }

  return { NODE_ID_MAX_SEQ: MAX_SEQ, nodeIdParts, nodeIdMax, nodeIdTopText, mergeNodeIdSeq, nextNodeIdFor };
});

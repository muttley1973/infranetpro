// ============================================================
// TIME MACHINE — la logica PURA della barra del tempo (UMD-lite, browser + Node · vendor-neutral)
// ============================================================
// La barra in fondo alla pagina mostra l'EVOLUZIONE del progetto: una curva di quanti nodi e quanti cavi c'erano, le fotografie
// (gli snapshot compressi che InfraNet tiene fuori dal file di progetto), le modifiche del giornale e le Verifiche. Qui sta tutto
// ciò che si può decidere SENZA toccare la pagina: l'istante di un timbro, le scale, le tacche dell'asse, come i punti vicini si
// fondono in uno, le curve a gradino, a quale categoria appartiene una voce del giornale. Il disegno (HTML, trascinamento, rotella)
// sta in `src/app-time-machine.js`; i dati arrivano da `server/routes/history.js`.
//
// ⚠️ UN timbro `at` («2026-10-28 16:49:51», niente fuso) lo scrive `utils.timestamp()` in UTC. `Date.parse` di quella forma lo legge
// come ora LOCALE e sposta il punto di 1-2 ore: ogni lettore passa da `tmParseAt`, mai da `Date.parse` diretto.
//
// ⚠️ «nodi» e «cavi» sono i conteggi GREZZI di `state.nodes` e `state.links`, gli stessi che la Verifica scrive in `totals`: contano
// anche stanze e passivi, quindi NON si chiamano «apparati» (la sotto-header, con la sua definizione, dice «apparati»). Una sola
// definizione per questa serie, scritta qui (`tmStateCounts`), usata dal server alla creazione di una fotografia.

(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const MIN = 60e3, HOUR = 3600e3, DAY = 86400e3;

  // ── il timbro ─────────────────────────────────────────────────────────────
  // «YYYY-MM-DD HH:MM:SS» (UTC, senza fuso) oppure una ISO completa. NaN se non si legge.
  function tmParseAt(at) {
    if (typeof at === 'number') return Number.isFinite(at) ? at : NaN;
    const s = String(at == null ? '' : at).trim();
    if (!s) return NaN;
    const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/.exec(s);   // senza fuso → UTC
    return Date.parse(m ? m[1] + 'T' + m[2] + 'Z' : s);
  }

  // ── i conteggi di una fotografia ──────────────────────────────────────────
  function tmStateCounts(state) {
    const s = state && typeof state === 'object' ? state : {};
    return { nodes: Array.isArray(s.nodes) ? s.nodes.length : 0, links: Array.isArray(s.links) ? s.links.length : 0 };
  }

  // ── le scale: la lunghezza della finestra, dalla più larga alla più stretta ─
  const TM_SCALES = Object.freeze([
    Object.freeze({ k: '1y', ms: 365 * DAY }),
    Object.freeze({ k: '6m', ms: 182 * DAY }),
    Object.freeze({ k: '3m', ms: 91 * DAY }),
    Object.freeze({ k: '6w', ms: 42 * DAY }),
    Object.freeze({ k: '2w', ms: 14 * DAY }),
    Object.freeze({ k: '1w', ms: 7 * DAY }),
    Object.freeze({ k: '3d', ms: 3 * DAY }),
    Object.freeze({ k: '1d', ms: DAY }),
    Object.freeze({ k: '6h', ms: 6 * HOUR }),
    Object.freeze({ k: '1h', ms: HOUR }),
    Object.freeze({ k: '15m', ms: 15 * MIN }),
  ]);

  // La scala di partenza: la più stretta che contiene TUTTA la storia che c'è (con un margine), ma non più stretta di una
  // settimana né più larga di un anno. Senza dati, sei settimane.
  function tmPickScale(oldestMs, nowMs) {
    const iWeek = TM_SCALES.findIndex((s) => s.k === '1w'), iDef = TM_SCALES.findIndex((s) => s.k === '6w');
    if (!Number.isFinite(oldestMs) || !Number.isFinite(nowMs) || oldestMs >= nowMs) return iDef;
    const need = (nowMs - oldestMs) * 1.08;
    for (let i = TM_SCALES.length - 1; i >= 0; i--) if (TM_SCALES[i].ms >= need) return Math.min(i, iWeek);
    return 0;
  }

  // Il bordo destro della finestra sta fra «adesso» e un punto tale che il bordo sinistro non vada oltre la storia più vecchia
  // (meno un po' d'aria). Mai oltre «adesso».
  function tmClampEnd(endMs, windowMs, nowMs, oldestMs) {
    let e = Number.isFinite(endMs) ? endMs : nowMs;
    const minEnd = Number.isFinite(oldestMs) ? Math.min(nowMs, oldestMs - windowMs * 0.03 + windowMs) : nowMs;
    if (e < minEnd) e = minEnd;
    return Math.min(e, nowMs);
  }

  // ── le tacche dell'asse ───────────────────────────────────────────────────
  const _STEPS = [['h', 1], ['h', 3], ['h', 6], ['h', 12], ['d', 1], ['d', 2], ['w', 1], ['w', 2], ['m', 1], ['m', 3], ['m', 6]];
  const _stepMs = (k, n) => n * (k === 'h' ? HOUR : k === 'd' ? DAY : k === 'w' ? 7 * DAY : 30.4 * DAY);
  const _ORIGIN = new Date(2020, 0, 6).getTime();   // un lunedì: i passi di 2 giorni o 2 settimane partono sempre dagli stessi giorni

  // Le tacche entro [t0, t1], a distanza di almeno `minPx` l'una dall'altra su `widthPx` pixel. Allineate all'ora, alla mezzanotte, al
  // lunedì o al primo del mese LOCALI. Ritorna [{ t, label, major }].
  function tmTicks(t0, t1, widthPx, opts) {
    const o = opts || {};
    const span = t1 - t0;
    if (!(span > 0) || !(widthPx > 0)) return [];
    const minPx = o.minPx || 72;
    const pxPerMs = widthPx / span;
    const pick = _STEPS.find((s) => _stepMs(s[0], s[1]) * pxPerMs >= minPx) || _STEPS[_STEPS.length - 1];
    const k = pick[0], n = pick[1];
    const loc = o.locale || 'it';
    const fHM = new Intl.DateTimeFormat(loc, { hour: '2-digit', minute: '2-digit' });
    const fDM = new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'short' });
    const fM = new Intl.DateTimeFormat(loc, { month: 'short' });
    const fMY = new Intl.DateTimeFormat(loc, { month: 'short', year: 'numeric' });
    const out = [];
    const push = (d, label, major) => { const t = d.getTime(); if (t >= t0 && t <= t1) out.push({ t, label, major: !!major }); };
    if (k === 'h') {
      const d = new Date(t0); d.setMinutes(0, 0, 0); d.setHours(d.getHours() - (d.getHours() % n));
      for (let i = 0; i < 4000 && d.getTime() <= t1; i++) {
        const mid = d.getHours() === 0;
        push(d, mid ? fDM.format(d) : fHM.format(d), mid);
        const nx = new Date(d); nx.setHours(nx.getHours() + n);
        d.setTime(nx.getTime() > d.getTime() ? nx.getTime() : d.getTime() + n * HOUR);
      }
    } else if (k === 'd' || k === 'w') {
      // Giorni: si avanza di uno e si tiene solo quello allineato (i passi di 2 giorni partono sempre dagli stessi giorni).
      // Settimane: si parte dal lunedì e si avanza di 7 giorni (i passi di 2 settimane, allineati dal lunedì di riferimento).
      const d = new Date(t0); d.setHours(0, 0, 0, 0);
      if (k === 'w') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
      const stepDays = (k === 'w' ? 7 : 1) * n, advance = k === 'w' ? 7 : 1;
      for (let i = 0; i < 4000 && d.getTime() <= t1; i++) {
        const idx = Math.round((d.getTime() - _ORIGIN) / DAY);
        if ((idx % stepDays + stepDays) % stepDays === 0) push(d, fDM.format(d), k === 'w' ? d.getDate() <= 7 : d.getDay() === 1);
        d.setDate(d.getDate() + advance);
      }
    } else {
      const d = new Date(t0); d.setHours(0, 0, 0, 0); d.setDate(1);
      let first = true;
      for (let i = 0; i < 400 && d.getTime() <= t1; i++) {
        if (d.getMonth() % n === 0 || n === 1) {
          const jan = d.getMonth() === 0;
          push(d, jan || first ? fMY.format(d) : fM.format(d), jan);
          if (d.getTime() >= t0) first = false;
        }
        d.setMonth(d.getMonth() + 1);
      }
    }
    return out;
  }

  // ── i punti vicini si fondono in uno ──────────────────────────────────────
  // `points` = [{ id, t, … }]. Dentro [t0, t1] i punti a meno di `gapPx` l'uno dall'altro (a catena) formano un gruppo. Il gruppo è
  // rappresentato dal suo membro PIÙ RECENTE (`last`); `x` è il centro dei suoi membri. ⚠️ Un punto con un nome (`label`) conta
  // in più: `named` lo dice, perché il gruppo non lo nasconda.
  function tmGroupPoints(points, t0, t1, widthPx, gapPx) {
    const span = t1 - t0;
    if (!(span > 0) || !(widthPx > 0)) return [];
    const gap = gapPx > 0 ? gapPx : 22;
    const xs = (p) => (p.t - t0) / span * widthPx;
    const items = (points || []).filter((p) => p && Number.isFinite(p.t)).sort((a, b) => a.t - b.t)
      .map((p) => ({ p, x: xs(p) })).filter((i) => i.x >= -gap && i.x <= widthPx + gap);
    const groups = [];
    for (const it of items) {
      const g = groups[groups.length - 1];
      if (g && it.x - g.lastX < gap) { g.members.push(it.p); g.lastX = it.x; g.maxX = it.x; }
      else groups.push({ members: [it.p], minX: it.x, maxX: it.x, lastX: it.x });
    }
    return groups.map((g) => {
      const last = g.members.reduce((a, b) => (b.t > a.t ? b : a), g.members[0]);
      return { members: g.members, count: g.members.length, last, x: (g.minX + g.maxX) / 2, named: g.members.some((m) => !!m.label) };
    });
  }

  // ── la curva: quanti nodi e quanti cavi c'erano ───────────────────────────
  // Campioni = le fotografie (che portano i conteggi) e le Verifiche (che scrivono `totals`), nell'ordine del tempo. Due campioni
  // consecutivi uguali non aggiungono niente: restano solo i cambi.
  function tmSamples(snapshots, verifications) {
    const out = [];
    for (const m of snapshots || []) {
      const t = tmParseAt(m && m.at);
      if (Number.isFinite(t) && Number.isFinite(m.nodes) && Number.isFinite(m.links)) out.push({ t, nodes: m.nodes, cables: m.links });
    }
    for (const e of verifications || []) {
      const t = tmParseAt(e && e.at), tot = e && e.totals;
      if (Number.isFinite(t) && tot && Number.isFinite(tot.nodes) && Number.isFinite(tot.cables)) out.push({ t, nodes: tot.nodes, cables: tot.cables });
    }
    out.sort((a, b) => a.t - b.t);
    return out.filter((s, i) => i === 0 || s.nodes !== out[i - 1].nodes || s.cables !== out[i - 1].cables);
  }

  // Le due linee a gradino per la finestra [t0, t1], ognuna su `widthPx` × `heightPx` e CON LA SUA SCALA (stanno in due corsie).
  // Un valore resta valido fino al campione dopo. Se prima della finestra c'è un campione, la linea entra dal bordo sinistro con
  // quel valore; se non c'è niente di più vecchio, la linea parte dal primo campione (prima di allora non si sa). Ritorna
  // `{ nodes, cables, nodesRange, cablesRange, lastNodes, lastCables }` (i range sono `{ lo, hi }`) oppure `null` se in finestra
  // non c'è nulla da disegnare.
  function tmCurve(samples, t0, t1, widthPx, heightPx) {
    const span = t1 - t0;
    const S = Array.isArray(samples) ? samples : [];
    if (!(span > 0) || !(widthPx > 0) || !(heightPx > 0) || !S.length) return null;
    const before = S.filter((s) => s.t < t0);
    const inside = S.filter((s) => s.t >= t0 && s.t <= t1);
    const carry = before.length ? before[before.length - 1] : null;
    const seq = (carry ? [Object.assign({}, carry, { t: t0 })] : []).concat(inside);
    if (!seq.length) return null;
    // OGNI serie ha la sua scala: nodi e cavi stanno in due corsie separate (la barra le divide con una linea sottile), e una scala
    // sola schiacciava quella che varia di meno — 40 nodi e 32 cavi si leggevano come due linee quasi uguali.
    const range = (key) => {
      let lo = Infinity, hi = -Infinity;
      seq.forEach((s) => { if (s[key] < lo) lo = s[key]; if (s[key] > hi) hi = s[key]; });
      if (hi - lo < 4) { const mid = (hi + lo) / 2; lo = mid - 2; hi = mid + 2; }   // una serie piatta sta a meta', non sul bordo
      else { lo -= 1; hi += 1; }
      return { lo, hi };
    };
    const X = (t) => Math.max(0, Math.min(widthPx, (t - t0) / span * widthPx));
    const f = (n) => Math.round(n * 10) / 10;
    const path = (key, r) => {
      const Y = (v) => heightPx - 2 - (v - r.lo) / (r.hi - r.lo) * (heightPx - 4);
      let d = '';
      seq.forEach((s, i) => { const x = f(X(s.t)), y = f(Y(s[key])); d += i === 0 ? 'M' + x + ' ' + y : 'H' + x + 'V' + y; });
      return d + 'H' + f(widthPx);
    };
    const last = seq[seq.length - 1];
    const rn = range('nodes'), rc = range('cables');
    return { nodes: path('nodes', rn), cables: path('cables', rc), nodesRange: rn, cablesRange: rc, lastNodes: last.nodes, lastCables: last.cables };
  }

  // ── il giornale: a quale categoria appartiene una voce ────────────────────
  // add · remove · change · restore · null (rumore: la lettura SNMP periodica non è una modifica del progetto). La regola è sulla
  // FORMA del nome (`…-add`, `…-remove`), così un'azione nuova di domani trova subito il suo posto.
  function tmAuditKind(action) {
    const a = String(action || '');
    if (!a) return null;
    if (a === 'snmp-sync') return null;
    if (a === 'restore') return 'restore';
    if (/-remove$/.test(a)) return 'remove';
    if (/-add$/.test(a) || a === 'discovery-import' || a === 'project-create') return 'add';
    return 'change';
  }
  const _KIND_RANK = { add: 1, change: 2, restore: 3, remove: 4 };

  // Raggruppa in colonne larghe `binPx` gli eventi `[{ t, kind|level }]`: per ogni colonna il numero di voci e la categoria più
  // forte (`rank` = ordine, il maggiore vince). Ritorna [{ x, count, kind }] dentro [t0, t1].
  function tmBin(items, t0, t1, widthPx, binPx, rankOf) {
    const span = t1 - t0;
    if (!(span > 0) || !(widthPx > 0)) return [];
    const w = binPx > 0 ? binPx : 4;
    const rank = rankOf || ((k) => _KIND_RANK[k] || 0);
    const bins = new Map();
    for (const it of items || []) {
      if (!it || !Number.isFinite(it.t) || it.t < t0 || it.t > t1) continue;
      const b = Math.floor((it.t - t0) / span * widthPx / w);
      const cur = bins.get(b);
      if (!cur) bins.set(b, { x: b * w + w / 2, count: 1, kind: it.kind });
      else { cur.count++; if (rank(it.kind) > rank(cur.kind)) cur.kind = it.kind; }
    }
    return Array.from(bins.values()).sort((a, b) => a.x - b.x);
  }

  // ── cosa è cambiato fra il passato e l'adesso ─────────────────────────────
  // Confronta due elenchi (nodi, o cavi) per CHIAVE di identità, mai per posizione né per nome. `keyOf` dà la chiave di una voce.
  // Ritorna { added, removed, kept }: `added` = ci sono ADESSO e allora no; `removed` = c'erano ALLORA e adesso no; `kept` = quante
  // sono in comune. Chiavi duplicate nello stesso elenco contano una volta sola.
  function tmDiffKeys(past, now, keyOf) {
    const key = typeof keyOf === 'function' ? keyOf : (x) => x && x.id;
    const keys = (L) => { const m = new Map(); (Array.isArray(L) ? L : []).forEach((x) => { const k = key(x); if (k != null && k !== '' && !m.has(k)) m.set(k, x); }); return m; };
    const P = keys(past), N = keys(now);
    const added = [], removed = [];
    let kept = 0;
    N.forEach((x, k) => { if (P.has(k)) kept++; else added.push(x); });
    P.forEach((x, k) => { if (!N.has(k)) removed.push(x); });
    return { added, removed, kept };
  }

  // ── il confronto con la fotografia di prima ───────────────────────────────
  // Differenza netta di nodi e cavi fra due fotografie con i conteggi; `null` se uno dei due conteggi manca.
  function tmDelta(prev, cur) {
    if (!prev || !cur || !Number.isFinite(prev.nodes) || !Number.isFinite(cur.nodes) || !Number.isFinite(prev.links) || !Number.isFinite(cur.links)) return null;
    return { nodes: cur.nodes - prev.nodes, links: cur.links - prev.links };
  }

  // ── cosa e' CAMBIATO fra allora e adesso (per evidenziarlo E per raccontarlo) ──
  // Un apparato (o un cavo) e' «modificato» se ha lo stesso id in tutti e due e differisce in un campo che una PERSONA scrive: classe
  // `document` nello schema (`classify(scope, chiave)`, v. lib/project-schema.js). Niente misure e niente cio' che si ricalcola (un
  // Sync cambierebbe mezzo progetto ogni volta); non conta la posizione sul disegno (x, y). Le porte di un apparato (`ports['<id>-<n>']`)
  // contano per l'apparato. Un campo NON classificato (`null`) non conta: «non lo so» non e' una modifica. Vuoto = assente.
  //
  // Il risultato dice anche COSA e' cambiato, campo per campo (`detail`): { scope, key, before, after, how, by }.
  //   · `how`: 'filled' (era vuoto), 'cleared' (ora e' vuoto), 'changed' (un valore al posto di un altro);
  //   · `by`: 'read' se il valore di ADESSO lo ha scritto una LETTURA (Sync, Discovery: `opts.origin`, v. fieldOrigin in
  //     lib/field-provenance.js), null se non lo sappiamo. Mai «lo ha scritto una persona»: non si afferma cio' che il record non dice.
  // ⭐ Un campo che una lettura ha RIEMPITO (`filled` + `read`) e' qualcosa che l'app ha IMPARATO, non qualcosa che la rete ha fatto:
  // un apparato le cui sole differenze sono di questo tipo e' `learned`, non `mod` (firmware, matricola e modello riempiti dal Sync non
  // lo rendono «modificato»). Una lettura che CAMBIA un valore (un firmware aggiornato, una VLAN di porta diversa) resta una modifica.
  //
  // Dentro un apparato si guarda cosi' (nessun contenitore si confronta «tutto intero», perche' porterebbe dentro misure e segreti):
  //   · `spec`: sotto-campo per sotto-campo, con la classifica dello scope `spec`;
  //   · `vms`: per id, senza cio' che scrive la rete (proof, stateAuto, snmpSeen, snmpError) e senza le credenziali (integration, snmp):
  //     le VM non hanno ancora una classifica propria (lo dice anche lib/project-format.js), e questo elenco e' la stessa cautela;
  //   · `radios`: per radio (banda, standard, etichetta) e per SSID (id, nome, sicurezza, VLAN).
  // Fuori dagli apparati: VLAN (nomi e ruoli), subnet e prefissi, rack, gruppi LAG, soglie di salute → `other`.
  const _LAYOUT_ONLY = new Set(['x', 'y']);
  const _VM_SKIP = new Set(['id', 'proof', 'stateAuto', 'snmpSeen', 'snmpError', 'integration', 'snmp']);
  // I lucchetti `<campo>Manual` («l'ha deciso una persona, non riscrivetelo») sono contabilita', non configurazione: un lucchetto che si chiude
  // non e' una modifica che l'utente riconosca, e il campo che proteggono compare per conto suo se e' cambiato.
  const _LOCK_FLAG = /Manual$/;
  const _isObj = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
  function _vuoto(v) { return v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length); }
  function _stable(v) {
    if (_vuoto(v)) return 'null';
    if (v === null || typeof v !== 'object') return JSON.stringify(v);
    if (Array.isArray(v)) return '[' + v.map(_stable).join(',') + ']';
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + _stable(v[k])).join(',') + '}';
  }
  function _how(a, b) { return _vuoto(a) ? 'filled' : (_vuoto(b) ? 'cleared' : 'changed'); }
  function _learned(f) { return f.how === 'filled' && f.by === 'read'; }
  function tmLinkKey(l) { return (l && (l.id || [l.src, l.dst].sort().join('|'))) || null; }

  // Le differenze di UN record. `cls` = null: tutti i campi (per i contenitori che non hanno una classifica: il progetto stesso).
  function _fieldDiffs(scope, a, b, skip, cls, origin, extra) {
    const A = _isObj(a) ? a : {}, B = _isObj(b) ? b : {};
    const out = [];
    for (const k of new Set(Object.keys(A).concat(Object.keys(B)))) {
      if (skip && skip.has(k)) continue;
      if (_LOCK_FLAG.test(k)) continue;
      if (cls && cls(scope, k) !== 'document') continue;
      if (_stable(A[k]) === _stable(B[k])) continue;
      const d = { scope, key: k, before: A[k], after: B[k], how: _how(A[k], B[k]), by: origin ? (origin(scope, B, k) || null) : null };
      if (extra) Object.assign(d, extra);
      out.push(d);
    }
    return out;
  }
  // Due elenchi di record con un id: aggiunti, tolti, e i campi cambiati di quelli in comune. `skip`: campi da non guardare.
  function _itemDiffs(scope, A, B, idOf, nameOf, skip, origin) {
    const idx = (L) => { const m = new Map(); (Array.isArray(L) ? L : []).forEach((x, i) => { const k = _isObj(x) ? idOf(x, i) : null; if (k != null && k !== '' && !m.has(String(k))) m.set(String(k), x); }); return m; };
    const a = idx(A), b = idx(B), out = [];
    a.forEach((x, k) => {
      if (!b.has(k)) { out.push({ scope, key: scope, item: nameOf(x), before: nameOf(x), after: undefined, how: 'removed', by: null }); return; }
      _fieldDiffs(scope, x, b.get(k), skip, null, origin, { item: nameOf(b.get(k)) }).forEach((d) => out.push(d));
    });
    b.forEach((x, k) => { if (!a.has(k)) out.push({ scope, key: scope, item: nameOf(x), before: undefined, after: nameOf(x), how: 'added', by: null }); });
    return out;
  }
  const _vmName = (v) => String(v.name || v.hostname || v.id || '');
  // `stateAuto`: lo stato della VM lo ha scritto la Verifica (lib/vm-presence.js), non una persona.
  const _vmOrigin = (scope, rec, key) => (key === 'state' && rec && rec.stateAuto === true ? 'read' : null);
  function _radioDiffs(a, b) {
    const flat = (L) => {
      const radios = [], ssids = [];
      (Array.isArray(L) ? L : []).forEach((r, i) => {
        if (!_isObj(r)) return;
        const rid = 'r' + i, rname = String(r.label || r.band || ('#' + (i + 1)));
        radios.push({ id: rid, name: rname, label: r.label, band: r.band, standard: r.standard });
        (Array.isArray(r.ssids) ? r.ssids : []).forEach((s) => { if (_isObj(s)) ssids.push(Object.assign({}, s, { id: s.id || (rid + ':' + (s.ssid || '')), name: String(s.ssid || s.id || '') })); });
      });
      return { radios, ssids };
    };
    const fa = flat(a), fb = flat(b);
    return _itemDiffs('radio', fa.radios, fb.radios, (x) => x.id, (x) => x.name, new Set(['id', 'name']))
      .concat(_itemDiffs('ssid', fa.ssids, fb.ssids, (x) => x.id, (x) => x.name, new Set(['id', 'name'])));
  }
  // Tutto cio' che e' cambiato DENTRO un apparato (i suoi campi, quelli del suo `spec`, le sue VM e radio, le sue porte).
  // Le porte di ogni apparato, indicizzate UNA volta per tutto il progetto (prima ogni apparato scorreva tutte le porte: 500 apparati x 12000 porte = 2 s).
  // Una porta `<id>-<n>` appartiene all'apparato `<id>`: si taglia all'ULTIMO trattino (`sw-1-3` e' la porta 3 di `sw-1`, non la `1-3` di `sw`).
  function _portIndex(S) {
    const idx = new Map(), all = _isObj(S.ports) ? S.ports : {};
    Object.keys(all).forEach((k) => { const i = k.lastIndexOf('-'); if (i <= 0) return; const nid = k.slice(0, i); let o = idx.get(nid); if (!o) idx.set(nid, o = {}); o[k] = all[k]; });
    return idx;
  }
  function _nodeDiffs(n, m, id, pa, pb, cls, origin) {
    const out = [];
    const A = _isObj(n) ? n : {}, B = _isObj(m) ? m : {};
    for (const k of new Set(Object.keys(A).concat(Object.keys(B)))) {
      if (_LAYOUT_ONLY.has(k) || _LOCK_FLAG.test(k) || cls('node', k) !== 'document') continue;
      if (k === 'spec') { _fieldDiffs('spec', A.spec, B.spec, null, cls, origin).forEach((d) => out.push(d)); continue; }
      if (k === 'vms') { _itemDiffs('vm', A.vms, B.vms, (v) => v.id, _vmName, _VM_SKIP, _vmOrigin).forEach((d) => out.push(d)); continue; }
      if (k === 'radios') { _radioDiffs(A.radios, B.radios).forEach((d) => out.push(d)); continue; }
      if (_stable(A[k]) === _stable(B[k])) continue;
      out.push({ scope: 'node', key: k, before: A[k], after: B[k], how: _how(A[k], B[k]), by: origin ? (origin('node', B, k) || null) : null });
    }
    for (const pid of new Set(Object.keys(pa).concat(Object.keys(pb)))) {
      _fieldDiffs('port', pa[pid], pb[pid], null, cls, origin, { port: pid }).forEach((d) => out.push(d));
    }
    return out;
  }

  // ── i parametri di PROGETTO (fuori dagli apparati) ─────────────────────────
  // Solo quelli che un network engineer chiama «la configurazione»: nomi e ruoli delle VLAN, subnet e prefissi, rack, gruppi LAG, soglie.
  // La vista (zoom, pan, rack corrente, sfondo, colori dell'interfaccia) non e' una modifica. Ogni chiave passa dalla classifica dello
  // scope `state`: se una domani diventasse misura, uscirebbe da sola.
  function _mapEntries(area, A, B, labelOf) {
    const a = _isObj(A) ? A : {}, b = _isObj(B) ? B : {}, out = [];
    for (const id of new Set(Object.keys(a).concat(Object.keys(b)))) {
      if (_stable(a[id]) === _stable(b[id])) continue;
      const how = _vuoto(a[id]) ? 'added' : (_vuoto(b[id]) ? 'removed' : 'changed');
      const e = { area, id, label: labelOf ? labelOf(id, how === 'removed' ? a[id] : b[id]) : id, how, before: a[id], after: b[id] };
      if (_isObj(a[id]) && _isObj(b[id])) e.fields = _fieldDiffs(area, a[id], b[id], null, null, null);
      out.push(e);
    }
    return out;
  }
  function _otherChanges(P, N, cls) {
    const out = [], doc = (k) => cls('state', k) === 'document';
    if (doc('vlanNames')) out.push(..._mapEntries('vlan', P.vlanNames, N.vlanNames));
    ['mgmtVlans', 'voiceVlans', 'guestVlans', 'nativeVlan'].forEach((k) => {
      if (!doc(k) || _stable(P[k]) === _stable(N[k])) return;
      out.push({ area: 'vlanRole', id: k, label: k, how: _how(P[k], N[k]), before: P[k], after: N[k] });
    });
    if (doc('ipam')) {
      const pi = _isObj(P.ipam) ? P.ipam : {}, ni = _isObj(N.ipam) ? N.ipam : {};
      out.push(..._mapEntries('subnet', pi.vlans, ni.vlans));
      const byCidr = (L) => { const o = {}; (Array.isArray(L) ? L : []).forEach((x) => { if (_isObj(x) && x.cidr) o[x.cidr] = x; }); return o; };
      out.push(..._mapEntries('prefix', byCidr(pi.prefixes), byCidr(ni.prefixes)));
    }
    if (doc('racks')) {
      const byId = (L) => { const o = {}; (Array.isArray(L) ? L : []).forEach((x) => { if (_isObj(x) && x.id) { const c = Object.assign({}, x); delete c.x; delete c.y; o[x.id] = c; } }); return o; };
      out.push(..._mapEntries('rack', byId(P.racks), byId(N.racks), (id, r) => (r && r.name) || id));
    }
    if (doc('lagGroups')) out.push(..._mapEntries('lag', P.lagGroups, N.lagGroups));
    if (doc('lagModes')) out.push(..._mapEntries('lagMode', P.lagModes, N.lagModes));
    if (doc('healthThresholds')) out.push(..._mapEntries('health', P.healthThresholds, N.healthThresholds));
    return out;
  }

  function tmChangeMarks(past, now, classify, opts) {
    const cls = typeof classify === 'function' ? classify : () => null;
    const origin = opts && typeof opts.origin === 'function' ? opts.origin : null;
    const P = _isObj(past) ? past : {}, N = _isObj(now) ? now : {};
    const byKey = (L, key) => { const m = new Map(); (Array.isArray(L) ? L : []).forEach((x) => { const k = key(x); if (k != null && k !== '' && !m.has(k)) m.set(k, x); }); return m; };
    const nP = byKey(P.nodes, (n) => n && n.id), nN = byKey(N.nodes, (n) => n && n.id);
    const lP = byKey(P.links, tmLinkKey), lN = byKey(N.links, tmLinkKey);
    const idxP = _portIndex(P), idxN = _portIndex(N);
    const out = { nodes: {}, links: {}, detail: { nodes: {}, links: {} }, other: [], counts: { nodesAdded: 0, nodesRemoved: 0, nodesMod: 0, nodesLearned: 0, linksAdded: 0, linksRemoved: 0, linksMod: 0, other: 0 } };
    nP.forEach((n, id) => {
      if (!nN.has(id)) { out.nodes[id] = 'removed'; out.detail.nodes[id] = { kind: 'removed', fields: [] }; out.counts.nodesRemoved++; return; }
      const fields = _nodeDiffs(n, nN.get(id), id, idxP.get(id) || {}, idxN.get(id) || {}, cls, origin);
      if (!fields.length) return;
      const kind = fields.some((f) => !_learned(f)) ? 'mod' : 'learned';
      out.nodes[id] = kind; out.detail.nodes[id] = { kind, fields };
      if (kind === 'mod') out.counts.nodesMod++; else out.counts.nodesLearned++;
    });
    nN.forEach((n, id) => { if (!nP.has(id)) out.counts.nodesAdded++; });
    lP.forEach((l, k) => {
      if (!lN.has(k)) { out.links[k] = 'removed'; out.detail.links[k] = { kind: 'removed', fields: [] }; out.counts.linksRemoved++; return; }
      const fields = _fieldDiffs('link', l, lN.get(k), null, cls, origin);
      if (!fields.length) return;
      out.links[k] = 'mod'; out.detail.links[k] = { kind: 'mod', fields }; out.counts.linksMod++;
    });
    lN.forEach((l, k) => { if (!lP.has(k)) out.counts.linksAdded++; });
    out.other = _otherChanges(P, N, cls);
    out.counts.other = out.other.length;
    return out;
  }
  // La classe CSS di una voce quando si guardano «solo i cambiamenti»: `removed` e `mod` si evidenziano, tutto il resto si attenua.
  // `learned` (solo campi riempiti da una lettura) si evidenzia piano se `marks.showLearned`, altrimenti si attenua come il resto.
  // Senza `marks` (opzione spenta) niente.
  function tmMarkClass(marks, kind, id) {
    if (!marks) return '';
    const v = marks[kind] && Object.prototype.hasOwnProperty.call(marks[kind], id) ? marks[kind][id] : null;
    if (v === 'removed') return ' tt-chg-removed';
    if (v === 'mod') return ' tt-chg-mod';
    if (v === 'learned' && marks.showLearned) return ' tt-chg-learned';
    return ' tt-dim';
  }

  // ── come si RACCONTA un cambiamento ─────────────────────────────────────────
  // Il nome leggibile di un campo e' una chiave i18n (`tm.f.*`). Si cerca prima `<scope>.<campo>` (lo stesso nome vuol dire cose diverse in
  // scope diversi: il `name` di una VM non e' quello di un apparato), poi `<campo>`. Un campo senza nome (raro) non ha chiave: chi mostra
  // ripiega sul nome del campo, leggibile quanto basta e mai inventato.
  const TM_FIELD_LABELS = {
    name: 'tm.f.name', type: 'tm.f.type', brand: 'tm.f.brand', model: 'tm.f.model', serialNumber: 'tm.f.serialNumber', firmwareVer: 'tm.f.firmwareVer',
    ip: 'tm.f.ip', ip6: 'tm.f.ip6', hostname: 'tm.f.hostname', mac: 'tm.f.mac', status: 'tm.f.status', notes: 'tm.f.notes', vlan: 'tm.f.vlan',
    voiceVlan: 'tm.f.voiceVlan', mgmtVlan: 'tm.f.mgmtVlan', mgmtUrl: 'tm.f.mgmtUrl', mgmtProto: 'tm.f.mgmtProto', ports: 'tm.f.portCount',
    rackId: 'tm.f.rackId', rackU: 'tm.f.rackU', sizeU: 'tm.f.sizeU', placement: 'tm.f.placement', ownership: 'tm.f.ownership', haRole: 'tm.f.haRole',
    haPeer: 'tm.f.haPeer', platform: 'tm.f.platform', connection: 'tm.f.connection', color: 'tm.f.color', colorOvr: 'tm.f.color', opacity: 'tm.f.opacity',
    w: 'tm.f.width', h: 'tm.f.height', fontSize: 'tm.f.fontSize', catalogMatch: 'tm.f.catalogMatch', backup: 'tm.f.backup',
    desc: 'tm.f.desc', vlanOvr: 'tm.f.vlanOvr', statusOvr: 'tm.f.statusOvr', mode: 'tm.f.mode', trunkVlans: 'tm.f.trunkVlans', speed: 'tm.f.speed', speedOvr: 'tm.f.speedOvr',
    duplex: 'tm.f.duplex', duplexOvr: 'tm.f.duplexOvr', transceiver: 'tm.f.transceiver', lagGroup: 'tm.f.lagGroup', lagId: 'tm.f.lagId', ifName: 'tm.f.ifName', isTrunk: 'tm.f.isTrunk',
    src: 'tm.f.src', dst: 'tm.f.dst', category: 'tm.f.category', cableCategory: 'tm.f.category', cableType: 'tm.f.cableType', length: 'tm.f.length', lengthM: 'tm.f.length',
    protocol: 'tm.f.protocol', wifiSecurity: 'tm.f.wifiSecurity', wifiCipher: 'tm.f.wifiCipher', installedAt: 'tm.f.installedAt', installedBy: 'tm.f.installedBy',
    isPermanent: 'tm.f.isPermanent', lagMembers: 'tm.f.lagMembers', wireless: 'tm.f.wireless',
    iotType: 'tm.f.iotType', iotProto: 'tm.f.iotProto', lagLogicalKey: 'tm.f.lagLogicalKey', confidence: 'tm.f.confidence', hvPlatform: 'tm.f.hvPlatform', hvRamGb: 'tm.f.hvRamGb', hvStorageTb: 'tm.f.hvStorageTb',
    rtRoutingProtos: 'tm.f.rtRoutingProtos', rtWanType: 'tm.f.rtWanType', stackId: 'tm.f.stackId', stackRole: 'tm.f.stackRole', stackMemberId: 'tm.f.stackMemberId', swPoeBudgetW: 'tm.f.swPoeBudgetW',
    tags: 'tm.f.tags', autoLinked: 'tm.f.autoLinked', resolution: 'tm.f.resolution', source: 'tm.f.source',
    assignedUser: 'tm.f.assignedUser', osType: 'tm.f.osType', srvOs: 'tm.f.osType', tvOs: 'tm.f.osType', supplierId: 'tm.f.supplier', contractRef: 'tm.f.contractRef', swRole: 'tm.f.swRole', swLayer: 'tm.f.swLayer', swMgmt: 'tm.f.swMgmt',
    'vm.vm': 'tm.f.vm', 'vm.name': 'tm.f.name', 'vm.hostname': 'tm.f.hostname', 'vm.state': 'tm.f.vmState', 'vm.vcpu': 'tm.f.vcpu', 'vm.ramGb': 'tm.f.ramGb', 'vm.diskGb': 'tm.f.diskGb', 'vm.nics': 'tm.f.nics',
    'radio.radio': 'tm.f.radio', 'radio.band': 'tm.f.band', 'radio.standard': 'tm.f.standard', 'radio.label': 'tm.f.name',
    'ssid.ssid': 'tm.f.ssid', 'ssid.security': 'tm.f.security', 'ssid.vlan': 'tm.f.vlan',
  };
  function tmFieldLabelKey(scope, key) {
    const k = String(key == null ? '' : key), s = String(scope == null ? '' : scope);
    const has = (x) => Object.prototype.hasOwnProperty.call(TM_FIELD_LABELS, x);
    if (has(s + '.' + k)) return TM_FIELD_LABELS[s + '.' + k];
    return (s !== 'vm' && s !== 'radio' && s !== 'ssid' && has(k)) ? TM_FIELD_LABELS[k] : null;
  }
  // Le aree dei parametri di progetto (`other[].area`) hanno la loro chiave: {id} e' l'identificatore (numero di VLAN, CIDR, nome del rack).
  const TM_AREA_LABELS = {
    vlan: 'tm.a.vlan', vlanRole: null, subnet: 'tm.a.subnet', prefix: 'tm.a.prefix', rack: 'tm.a.rack', lag: 'tm.a.lag', lagMode: 'tm.a.lagMode', health: 'tm.a.health',
  };
  const TM_ROLE_LABELS = { mgmtVlans: 'tm.a.mgmtVlans', voiceVlans: 'tm.a.voiceVlans', guestVlans: 'tm.a.guestVlans', nativeVlan: 'tm.a.nativeVlan' };
  // Un valore in poche parole: vuoto → '', elenchi semplici → «a, b, c», il resto in forma compatta e troncata. Mai un'intera struttura.
  function tmValueText(v, max) {
    const cap = max > 0 ? max : 80;
    if (_vuoto(v)) return '';
    const cut = (s) => (s.length > cap ? s.slice(0, cap - 1) + '…' : s);
    if (Array.isArray(v)) return cut(v.map((x) => (x !== null && typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', '));
    if (typeof v === 'object') return cut(JSON.stringify(v));
    return cut(String(v));
  }

  return { TM_VM_SKIP: _VM_SKIP, TM_FIELD_LABELS, TM_AREA_LABELS, TM_ROLE_LABELS, tmFieldLabelKey, tmValueText, TM_SCALES, tmParseAt, tmStateCounts, tmPickScale, tmClampEnd, tmTicks, tmGroupPoints, tmSamples, tmCurve, tmAuditKind, tmBin, tmDiffKeys, tmDelta, tmLinkKey, tmChangeMarks, tmMarkClass };
});

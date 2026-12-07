// ============================================================
// RACK-PAIR — un armadio con DUE STRATI: gli apparati montati davanti e quelli montati dietro. Logica PURA.
//
// Ogni strato è un rack vero (stessa altezza, i suoi apparati, le sue U): è come si lavora in Visio e come l'import di NetBox
// spezza un rack con apparati su entrambe le facce («Rack» e «Rack · retro»). Quello che li lega è UN campo sul rack dietro:
// `rearOf` = l'id del rack davanti. Una sola dichiarazione; il lato opposto si ricava (nessuna seconda copia da tenere uguale).
//
// Cosa fa il legame — e cosa no:
//   · nel selettore, nella planimetria e nei conteggi la coppia è UN rack (quello davanti); un interruttore passa da uno strato
//     all'altro. Ogni strato mostra i suoi apparati per intero, fronte e retro: niente «vista fisica» che ne nasconda uno;
//   · NON dice niente sulla profondità né sulle U condivise: i due strati sono indipendenti.
//
// Un legame che non regge (il rack davanti non c'è più, è esso stesso un rack dietro, o ce n'è già un altro dietro) non conta:
// i due rack tornano a essere due rack, nessun dato si perde. Condivisa browser + test (UMD-lite). Niente DOM.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const _s = (v) => (v == null ? '' : String(v));
  const _list = (racks) => (Array.isArray(racks) ? racks.filter((r) => r && typeof r === 'object' && r.id != null) : []);
  const _byId = (racks, id) => _list(racks).find((r) => _s(r.id) === _s(id)) || null;

  // Il rack dietro `rear` è valido se: dichiara un rack davanti che esiste, non è se stesso, quel davanti non è a sua volta un rack
  // dietro, e `rear` è il PRIMO (nell'ordine dei rack) a dichiararlo — un davanti ha un solo dietro.
  function _isValidRear(racks, rear) {
    const frontId = _s(rear && rear.rearOf);
    if (!frontId || frontId === _s(rear.id)) return false;
    const front = _byId(racks, frontId);
    if (!front || _s(front.rearOf)) return false;
    return _list(racks).find((r) => _s(r.rearOf) === frontId) === rear;
  }

  /**
   * La coppia a cui appartiene un rack: `{ front, rear, side }` con gli id dei due strati e il lato di `rackId`
   * ('front' | 'rear'); null se è un rack da solo (o il suo legame non regge).
   */
  function pairOf(racks, rackId) {
    const me = _byId(racks, rackId);
    if (!me) return null;
    if (_s(me.rearOf) && _isValidRear(racks, me)) return { front: _s(me.rearOf), rear: _s(me.id), side: 'rear' };
    const rear = _list(racks).find((r) => _s(r.rearOf) === _s(me.id) && _isValidRear(racks, r));
    return rear ? { front: _s(me.id), rear: _s(rear.id), side: 'front' } : null;
  }

  /** Il rack che RAPPRESENTA l'armadio (selettore, planimetria): il davanti della coppia, o lui stesso se è da solo. */
  function frontOf(racks, rackId) {
    const p = pairOf(racks, rackId);
    return p ? p.front : _s(rackId);
  }

  /** L'altro strato della coppia di `rackId`, o null se è da solo. */
  function otherSide(racks, rackId) {
    const p = pairOf(racks, rackId);
    return p ? (p.side === 'front' ? p.rear : p.front) : null;
  }

  /** I rack da elencare nel selettore: tutti, tranne i rack dietro di una coppia valida (li raggiunge l'interruttore). */
  function listed(racks) {
    return _list(racks).filter((r) => !(_s(r.rearOf) && _isValidRear(racks, r)));
  }

  /**
   * Si può dichiarare `rearId` come retro di `frontId`? { ok, reason }: reason ∈ missing | self | frontIsRear | rearIsFront |
   * frontHasRear. `rearIsFront` = il rack che diventerebbe «dietro» ha già un suo dietro.
   */
  function canSetRearOf(racks, rearId, frontId) {
    const rear = _byId(racks, rearId), front = _byId(racks, frontId);
    if (!rear || !front) return { ok: false, reason: 'missing' };
    if (_s(rear.id) === _s(front.id)) return { ok: false, reason: 'self' };
    if (_s(front.rearOf)) return { ok: false, reason: 'frontIsRear' };
    if (_list(racks).some((r) => _s(r.rearOf) === _s(rear.id))) return { ok: false, reason: 'rearIsFront' };
    if (_list(racks).some((r) => r !== rear && _s(r.rearOf) === _s(front.id))) return { ok: false, reason: 'frontHasRear' };
    return { ok: true, reason: '' };
  }

  /**
   * I progetti importati prima di questo legame hanno i due rack di un armadio bifacciale con gli id di sempre
   * (`nb-rack-<n>` e `nb-rack-<n>-rear`, stesso riferimento a NetBox). Sono già una coppia: si dichiara. Torna la lista dei
   * legami da scrivere, senza toccare niente.
   * @returns {{rearId:string, frontId:string}[]}
   */
  function legacyImportedPairs(racks) {
    const out = [];
    for (const r of _list(racks)) {
      const m = /^nb-rack-(.+)-rear$/.exec(_s(r.id));
      if (!m || _s(r.rearOf)) continue;
      const front = _byId(racks, 'nb-rack-' + m[1]);
      if (front && canSetRearOf(racks, r.id, front.id).ok) out.push({ rearId: _s(r.id), frontId: _s(front.id) });
    }
    return out;
  }

  /** Scrive i legami di `legacyImportedPairs` sui rack (idempotente). @returns {number} quanti ne ha scritti */
  function applyLegacyImportedPairs(racks) {
    let n = 0;
    for (const { rearId, frontId } of legacyImportedPairs(racks)) {
      const rear = _byId(racks, rearId);
      if (rear && canSetRearOf(racks, rearId, frontId).ok) { rear.rearOf = frontId; n++; }
    }
    return n;
  }

  // ── Le ETICHETTE dei due strati ────────────────────────────────────────────────────────────
  // Sull'armadio fisico c'e' un'etichetta per lato: «Rack 1/F» davanti e «Rack 1/R» dietro. I due nomi sono quello dei rack
  // (nessun campo in piu'); sul tasto che passa da uno strato all'altro si scrive solo la parte che li distingue (F, R, o A, B
  // se li chiami «Rack 1/A» e «Rack 1/B»), e nel selettore la parte che hanno in comune. Nomi senza una parte in comune (un
  // retro che si chiama come vuole): sul tasto restano F e R, nel selettore il nome del davanti.
  // I separatori che stanno fra un nome e la sua etichetta: spazio, barra, puntino a mezz'altezza, trattini, due punti…
  const _SEPS = ' /·-_.:|	';
  const _isSep = (c) => c !== undefined && _SEPS.indexOf(c) >= 0;
  const _trimSep = (str) => {
    let a = 0, b = String(str).length;
    const x = String(str);
    while (a < b && _isSep(x[a])) a++;
    while (b > a && _isSep(x[b - 1])) b--;
    return x.slice(a, b);
  };
  const _FRONT_WORDS = /^(f|fronte|front|davanti|anteriore)$/i;
  const _REAR_WORDS = /^(r|retro|rear|back|dietro|posteriore)$/i;
  const _MAX_TAG = 8;

  function _tag(rest, fallback, words) {
    const t = _trimSep(rest);
    return !t || words.test(t) || t.length > _MAX_TAG ? fallback : t;
  }

  /**
   * Come si chiamano i due strati di una coppia, per l'interfaccia: { base, front: {id, name, tag}, rear: {id, name, tag} }.
   * `base` = la parte in comune dei due nomi (o il nome del davanti); `tag` = la parte che distingue (F/R se non c'e').
   * null se `rackId` non e' in una coppia.
   */
  function pairLabels(racks, rackId) {
    const p = pairOf(racks, rackId);
    if (!p) return null;
    const f = _byId(racks, p.front), r = _byId(racks, p.rear);
    const a = _s(f.name || f.id), b = _s(r.name || r.id);
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    // la parte in comune vale solo se finisce dove finisce una parola: «Rack 10» e «Rack 11» non hanno «Rack 1» in comune
    const holds = i >= 2 && (i === a.length || i === b.length || _isSep(a[i - 1]) || _isSep(a[i]) || _isSep(b[i]));
    const base = holds ? (_trimSep(a.slice(0, i)) || a) : a;
    let ft = holds ? _tag(a.slice(i), 'F', _FRONT_WORDS) : 'F';
    let rt = holds ? _tag(b.slice(i), 'R', _REAR_WORDS) : 'R';
    if (ft.toLowerCase() === rt.toLowerCase()) { ft = 'F'; rt = 'R'; }
    return { base, front: { id: p.front, name: a, tag: ft }, rear: { id: p.rear, name: b, tag: rt } };
  }

  return { pairOf, frontOf, otherSide, listed, pairLabels, canSetRearOf, legacyImportedPairs, applyLegacyImportedPairs };
});

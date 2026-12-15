// ============================================================
// DECLARATIONS — le «dichiarazioni sul dispositivo»: un testo a tag dentro i campi che ogni apparato già ha (posizione, contatto)
// (UMD-lite, browser + Node · puro · vendor-neutral · senza DOM)
// ============================================================
// Idea (piano 15/12/2026): come per la descrizione della porta (`presa | testo`), si DICHIARA un formato e InfraNet lo legge:
//     chiave=valore; chiave=valore | testo libero
// dentro `sysLocation` (posizione) e `sysContact` (contatto). Esempio:  s=CED; r=A; u=12 | Sede Milano, primo piano
//
// I nomi sono FISSI (stanza, rack, unita: i concetti che InfraNet ha già): la persona non li sceglie. Un testo che non li usa resta com'è
// (paletto «manual-first / no-invenzioni»). Il formato della PORTA è un altro e resta com'è:
// `presa | testo`, posizionale (lib/port-descriptions.js). Qui si leggono i campi di APPARATO.
//
// Misurato sul lab il 15/12/2026 (5 famiglie, prima e dopo il riavvio) — cosa questo modulo sa:
//   · il testo con `;`, `=` e `|` passa intero su Cisco, Arista, Aruba, Junos, MikroTik;
//   · l'Aruba CX tiene le VIRGOLETTE come parte del testo se le scrivi: `"PNET-LAB"` → la lettura le toglie (`unquote`);
//   · l'Arista PERDE gli accenti e `·` (anche incollati): il default di `formatDeclaration` è ASCII (`foldAscii`);
//   · il limite è 64 caratteri per la descrizione di porta (Cisco di base, Arista, Aruba) e 255 per posizione e contatto (RFC 3418);
//   · LibreNMS legge `[lat, long]` tra parentesi quadre in `sysLocation`: le quadre NON si usano nei valori.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** I campi che si dichiarano e la lunghezza massima del loro valore sull'apparato (caratteri). */
  const DECLARATION_FIELDS = Object.freeze({
    location: { snmp: 'sysLocation', max: 255 },
    contact: { snmp: 'sysContact', max: 255 },
  });
  const MAX_KEYS = 12;

  // ── I nomi nell'etichetta sono FISSI e CORTI: s = stanza, r = rack, u = unita' (i concetti che InfraNet ha gia') ───────────────────────
  // La persona non sceglie piu' ne' i nomi ne' il loro significato: `s=Server Room; r=Main Rack; u=26`. Corti perche' il campo ha 255 caratteri e quello che
  // avanza e' del testo libero. ASCII per l'Arista (perde gli accenti).
  // Il contatto non ha un formato: il progetto non ha un valore da scriverci.
  const FIXED_LOCATION_KEYS = Object.freeze([
    Object.freeze({ key: 's', label: 'Stanza' }), Object.freeze({ key: 'r', label: 'Rack' }), Object.freeze({ key: 'u', label: 'Unita' }),
  ]);
  const FIXED_ROLES = Object.freeze({ room: 's', rack: 'r', unit: 'u' });
  const KEY_RE = /^[a-z][a-z0-9_-]{0,15}$/;
  const FREE_SEP = '|';

  const _str = (v) => (v == null ? '' : String(v));
  const _label = (key) => key.charAt(0).toUpperCase() + key.slice(1).replace(/[-_]/g, ' ');

  /** Il testo com'è davvero: tolti spazi e le virgolette che avvolgono TUTTO il testo (l'Aruba CX le tiene dentro il valore). */
  function unquote(text) {
    let s = Array.from(_str(text), (c) => (c < ' ' ? ' ' : c)).join('').trim();   // i caratteri di controllo diventano spazi
    for (let i = 0; i < 2; i++) {
      const m = /^(["'])([\s\S]*)\1$/.exec(s);
      if (!m) break;
      s = m[2].trim();
    }
    return s;
  }

  /** Toglie accenti e segni non ASCII (à → a, · → -): ciò che passa su QUALUNQUE apparato (l'Arista perde il resto). */
  function foldAscii(text) {
    return _str(text)
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[·•–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
      .replace(/[^\x20-\x7e]/g, '');
  }

  /**
   * L'elenco di chiavi ripulito: minuscole, formato `a-z0-9_-`, niente doppioni, al più MAX_KEYS; l'etichetta è la chiave con la maiuscola
   * (o quella scritta dalla persona). Un valore che non è un elenco → [].
   * @param {any} raw  array di stringhe o di { key, label }
   * @returns {Array<{ key: string, label: string }>}
   */
  function sanitizeKeys(raw) {
    const out = [], seen = new Set();
    for (const it of (Array.isArray(raw) ? raw : [])) {
      const key = _str(it && typeof it === 'object' ? it.key : it).trim().toLowerCase();
      if (!KEY_RE.test(key) || seen.has(key)) continue;
      seen.add(key);
      const lab = _str(it && typeof it === 'object' ? it.label : '').trim().slice(0, 24);
      out.push({ key, label: lab || _label(key) });
      if (out.length >= MAX_KEYS) break;
    }
    return out;
  }

  /** I significati che la persona può dare alle chiavi della POSIZIONE: quale chiave dice la sala, quale il rack, quale l'unità. */
  const LOCATION_ROLES = Object.freeze(['room', 'rack', 'unit']);

  /**
   * I significati ripuliti: ognuno punta a una chiave DICHIARATA, e una chiave ha un solo significato. Niente di indovinato dal nome:
   * una chiave che si chiama `rack` non vale «rack» finché la persona non lo dice. Nessuno valido → `null`.
   * @param {any} raw  { room?, rack?, unit? } con i nomi delle chiavi
   * @param {Array<{key:string}>} keys  le chiavi dichiarate
   * @returns {Record<string,string>|null}
   */
  function sanitizeRoles(raw, keys) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const known = new Set((Array.isArray(keys) ? keys : []).map((k) => k.key));
    const used = new Set();
    /** @type {Record<string,string>} */
    const out = {};
    for (const r of LOCATION_ROLES) {
      const k = _str(raw[r]).trim().toLowerCase();
      if (k && known.has(k) && !used.has(k)) { out[r] = k; used.add(k); }
    }
    return Object.keys(out).length ? out : null;
  }

  // ── Le «famiglie» dichiarate dalla persona: la riga per un costruttore che InfraNet non sa scrivere ─────────────────────────────────
  // Il catalogo (lib/declaration-writeback.js) ha solo le righe PROVATE. Per un altro costruttore la scrive la persona: si riconosce da una o piu'
  // parole (marca, modello, sistema), e porta una o piu' righe di configurazione con `{testo}` dove va la posizione. Resta nel progetto, quindi
  // viaggia con lui; e' una DICHIARAZIONE, non una verita' dell'app, e non e' mai segnata come collaudata.
  const PLACEHOLDER = '{testo}';
  const MAX_FAMILIES = 8, MAX_MATCH = 6, MAX_LINES = 8;

  /** Pulisce una riga-modello: niente caratteri di controllo, niente graffe o backtick tranne il segnaposto (Jinja/YAML non devono vederli). */
  function _templateLine(line) {
    const clean = Array.from(_str(line), (c) => (c < ' ' ? ' ' : c)).join('');
    return clean.split(PLACEHOLDER).map((seg) => seg.replace(/[{}\x60]/g, '')).join(PLACEHOLDER).trim().slice(0, 200);
  }

  /**
   * Le famiglie ripulite. Una famiglia a meta' (senza parole di riconoscimento o senza `{testo}`) RESTA — la persona la sta scrivendo — ma non vale:
   * `familyIssues` dice cosa manca e `declaredFamilies` consegna solo quelle complete.
   * @param {any} raw  array di { id, label, match, lines }; `match` e `lines` array o testo (virgole / righe)
   * @returns {Array<{ id: string, label: string, match: string[], lines: string[], ai?: boolean }>}
   */
  function sanitizeFamilies(raw) {
    const out = [], seen = new Set();
    for (const it of (Array.isArray(raw) ? raw : [])) {
      if (!it || typeof it !== 'object') continue;
      const id = _str(it.id).trim().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const m = Array.isArray(it.match) ? it.match : _str(it.match).split(/[,;\n]/);
      const match = [];
      for (const x of m) { const w = _str(x).trim().toLowerCase().slice(0, 30); if (w && !match.includes(w)) match.push(w); if (match.length >= MAX_MATCH) break; }
      const l = Array.isArray(it.lines) ? it.lines : _str(it.lines).split(/\r?\n/);
      const lines = [];
      for (const x of l) { const w = _templateLine(x); if (w) lines.push(w); if (lines.length >= MAX_LINES) break; }
      const fam = { id, label: _str(it.label).trim().slice(0, 40) || 'Costruttore', match, lines };
      if (it.ai === true) fam.ai = true;   // la riga l'ha proposta l'assistente e la persona l'ha salvata: si dice sempre da dove viene
      out.push(fam);
      if (out.length >= MAX_FAMILIES) break;
    }
    return out;
  }

  /** Cosa manca a una famiglia per valere: 'match' (nessuna parola di riconoscimento), 'testo' (nessuna riga con il segnaposto). [] = completa. */
  function familyIssues(f) {
    const issues = [];
    if (!f || !f.match || !f.match.length) issues.push('match');
    if (!f || !f.lines || !f.lines.some((x) => x.includes(PLACEHOLDER))) issues.push('testo');
    return issues;
  }

  const MAX_NO_LABEL = 2000;

  /**
   * `state.declarations` ripulito. Cosa si DICHIARA: le famiglie (le righe per altri costruttori), `noLabel` (gli apparati che la persona ha detto
   * che non portano l'etichetta: id) e `ignored` ({ id apparato: posto che diceva quando la persona ha scelto di non seguirlo }). I nomi dell'etichetta
   * non si dichiarano: sono fissi. Vecchi `location`/`contact` salvati da una versione di prova cadono qui. Vuoto → `null`.
   */
  function sanitizeDeclarations(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const out = {};
    const fams = sanitizeFamilies(raw.families);
    if (fams.length) out.families = fams;
    const no = [];
    for (const x of (Array.isArray(raw.noLabel) ? raw.noLabel : [])) { const id = _str(x).trim(); if (id && !no.includes(id)) no.push(id); if (no.length >= MAX_NO_LABEL) break; }
    if (no.length) out.noLabel = no;
    const ig = {};
    if (raw.ignored && typeof raw.ignored === 'object' && !Array.isArray(raw.ignored)) {
      for (const k of Object.keys(raw.ignored).slice(0, MAX_NO_LABEL)) { const v = _str(raw.ignored[k]).trim().slice(0, 80); if (k && v) ig[k] = v; }
    }
    if (Object.keys(ig).length) out.ignored = ig;
    return Object.keys(out).length ? out : null;
  }

  /** Gli apparati che la persona ha dichiarato senza etichetta (id). */
  function noLabelIds(declarations) {
    const d = sanitizeDeclarations(declarations);
    return (d && d.noLabel) || [];
  }

  /** I disaccordi che la persona ha scelto di non seguire: { id apparato: posto che l'apparato diceva allora }. */
  function ignoredPlaces(declarations) {
    const d = sanitizeDeclarations(declarations);
    return (d && d.ignored) || {};
  }

  /** Tutte le famiglie dichiarate (anche a meta'), per il pannello. */
  function allFamilies(declarations) {
    const d = sanitizeDeclarations(declarations);
    return (d && d.families) || [];
  }

  /** Le famiglie dichiarate COMPLETE: le sole che il motore usa. */
  function declaredFamilies(declarations) {
    return allFamilies(declarations).filter((f) => familyIssues(f).length === 0);
  }

  /** I significati dei nomi della posizione: sempre quelli fissi { room: 's', rack: 'r', unit: 'u' } (l'argomento resta per i chiamanti). */
  // eslint-disable-next-line no-unused-vars
  function declaredRoles(declarations) { return Object.assign({}, FIXED_ROLES); }

  /** I nomi dell'etichetta per un campo: per la posizione quelli fissi, per il contatto nessuno (niente formato). */
  function declaredKeys(declarations, field) {
    return field === 'location' ? FIXED_LOCATION_KEYS.map((k) => Object.assign({}, k)) : [];
  }

  /**
   * Legge un testo nel formato `chiave=valore; … | testo libero`.
   * Non indovina: una chiave non dichiarata si riporta come `unknown`, mai come nota; senza chiavi dichiarate `inFormat` è sempre false.
   * @param {string} text   il testo letto dall'apparato
   * @param {Array<{key:string,label:string}>} keys  le chiavi dichiarate dalla persona
   * @returns {{ raw: string, text: string, inFormat: boolean, tags: Array<{key:string,label:string,value:string}>, unknown: Array<{key:string,value:string}>, free: string, problems: string[] }}
   */
  function parseDeclaration(text, keys) {
    const raw = _str(text);
    const clean = unquote(raw);
    const known = new Map(sanitizeKeys(keys).map((k) => [k.key, k]));
    const res = { raw, text: clean, inFormat: false, tags: [], unknown: [], free: '', problems: [] };
    if (!clean || !known.size) { res.free = known.size ? clean : ''; return res; }
    const i = clean.indexOf(FREE_SEP);
    const head = (i >= 0 ? clean.slice(0, i) : clean).trim();
    res.free = i >= 0 ? clean.slice(i + FREE_SEP.length).trim() : '';
    const seen = new Set();
    let pairs = 0;
    for (const part of head.split(';')) {
      const p = part.trim();
      if (!p) continue;
      const m = /^([A-Za-z][A-Za-z0-9_-]*)\s*=\s*(.*)$/.exec(p);
      if (!m) { res.problems.push('nokey:' + p.slice(0, 24)); continue; }
      pairs++;
      const key = m[1].toLowerCase(), value = m[2].trim();
      if (!value) { res.problems.push('empty:' + key); continue; }
      if (seen.has(key)) { res.problems.push('dup:' + key); continue; }
      seen.add(key);
      if (known.has(key)) res.tags.push({ key, label: known.get(key).label, value });
      else res.unknown.push({ key, value });
    }
    res.inFormat = res.tags.length > 0;
    // Un testo senza nessuna chiave valida è TESTO LIBERO (non «formato rotto»): niente problemi da segnalare.
    if (!res.inFormat && !res.unknown.length && !pairs) { res.free = clean; res.problems = []; }
    return res;
  }

  /** Un valore sull'apparato non può contenere i separatori né le quadre (LibreNMS le legge come coordinate): si sostituiscono. */
  function _cleanValue(v, ascii) {
    let s = _str(v).replace(/[;|=[\]\r\n\t]+/g, '-').replace(/\s+/g, ' ').trim();
    if (ascii) s = foldAscii(s);
    return s;
  }

  /**
   * Costruisce il testo da scrivere sull'apparato. La parte che CONTA (i tag) va prima; il testo libero in fondo, e se non ci sta si taglia
   * da DESTRA (come fanno gli apparati): prima il testo libero, poi tag interi dall'ultimo (mai un tag a metà).
   * @param {Record<string,string>} values  { chiave: valore } — solo le chiavi dichiarate, nell'ordine dell'elenco
   * @param {Array<{key:string}>} keys
   * @param {{ free?: string, max?: number, ascii?: boolean }} [opts]  ascii: default true
   * @returns {{ text: string, length: number, truncated: boolean, dropped: string[], max: number }}
   */
  function formatDeclaration(values, keys, opts) {
    const o = opts || {};
    const ascii = o.ascii !== false;
    const max = Number.isFinite(o.max) && o.max > 0 ? Math.floor(o.max) : 255;
    const v = values || {};
    const tags = [];
    for (const k of sanitizeKeys(keys)) {
      const val = _cleanValue(v[k.key], ascii);
      if (val) tags.push({ key: k.key, s: k.key + '=' + val });
    }
    const free = _cleanValue(o.free, ascii).replace(/\|/g, '-');
    let head = tags.map((t) => t.s).join('; ');
    let text = free ? (head ? head + ' ' + FREE_SEP + ' ' + free : free) : head;
    const dropped = [];
    let truncated = false;
    if (text.length > max) {
      truncated = true;
      if (head && free) {                              // 1) si accorcia il testo libero
        const room = max - head.length - (' ' + FREE_SEP + ' ').length;
        text = room > 0 ? head + ' ' + FREE_SEP + ' ' + free.slice(0, room).trimEnd() : head;
      }
      while (text.length > max && tags.length > 1) {   // 2) poi si tolgono i tag interi, dall'ultimo (il primo non si toglie: meglio tagliato che perso)
        dropped.unshift(tags.pop().key);
        head = tags.map((t) => t.s).join('; ');
        text = head;
      }
      if (text.length > max) text = text.slice(0, max).trimEnd();   // un solo tag più lungo del limite: lo tagliano gli apparati comunque
    }
    return { text, length: text.length, truncated, dropped, max };
  }

  /**
   * Il censimento di quanti apparati dichiarano nel formato (per il pannello delle convenzioni).
   * @param {Array<{ sysLocation?: string, sysContact?: string }>} systems  le letture di sistema di ogni apparato
   * @param {any} declarations  `state.declarations`
   * @returns {{ readers: number, fields: Record<string, { present: number, inFormat: number, unknownKeys: number }> }}
   */
  function declarationCensus(systems, declarations) {
    const list = Array.isArray(systems) ? systems : [];
    const out = { readers: list.length, fields: {} };
    for (const f of Object.keys(DECLARATION_FIELDS)) {
      const keys = declaredKeys(declarations, f);
      const c = { present: 0, inFormat: 0, unknownKeys: 0 };
      for (const s of list) {
        const text = s && s[DECLARATION_FIELDS[f].snmp];
        if (!_str(text).trim()) continue;
        c.present++;
        const p = parseDeclaration(text, keys);
        if (p.inFormat) c.inFormat++;
        if (p.unknown.length) c.unknownKeys++;
      }
      out.fields[f] = c;
    }
    return out;
  }

  return { FIXED_LOCATION_KEYS, FIXED_ROLES, noLabelIds, ignoredPlaces, DECLARATION_FIELDS, LOCATION_ROLES, MAX_KEYS, PLACEHOLDER, MAX_FAMILIES, MAX_MATCH, MAX_LINES, sanitizeFamilies, familyIssues, allFamilies, declaredFamilies, unquote, foldAscii, sanitizeKeys, sanitizeRoles, sanitizeDeclarations, declaredRoles, declaredKeys, parseDeclaration, formatDeclaration, declarationCensus };
});

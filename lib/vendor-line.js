// ============================================================
// VENDOR-LINE — «Chiedi all'assistente la riga»: cosa ESCE verso il modello e cosa si ACCETTA di quello che torna
// (UMD-lite, browser + Node · puro · senza DOM · senza rete)
// ============================================================
// Per un costruttore fuori catalogo (lib/declaration-writeback.js) l'assistente puo' PROPORRE le righe che scrivono la posizione SNMP. Due regole:
//
//   · ESCE il minimo: marca, modello, piattaforma e descrizione di sistema. Mai il nome dell'apparato, gli indirizzi, la matricola o la posizione.
//     `sysDescr` e' testo libero dell'apparato e spesso li contiene (un Linux ci mette il suo hostname): si ripuliscono qui. Il browser mostra
//     alla persona ESATTAMENTE questo prima di inviare, e il server lo ripassa dallo stesso filtro: la pagina non e' la garanzia.
//   · TORNA una BOZZA: JSON, al piu' sei righe, con `{testo}`. Se il modello dice di non sapere, o risponde altro, o mette un comando che fa piu'
//     che scrivere una posizione, non c'e' nessuna bozza. E anche una bozza buona non vale finche' la persona non la salva.
// ============================================================
(function (root, factory) {
  const api = factory(typeof require === 'function' ? require('./declarations.js') : root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this, function (D) {
  'use strict';

  const _s = (v) => (v == null ? '' : String(v));
  const FIELDS = Object.freeze(['brand', 'model', 'platform', 'system']);
  const CAPS = Object.freeze({ brand: 60, model: 80, platform: 60, system: 240 });
  const MAX_REPLY_LINES = 6;

  /** Toglie da un testo libero indirizzi, MAC, matricole, email e URL. */
  function redact(text) {
    return Array.from(_s(text), (c) => (c < ' ' ? ' ' : c)).join('')
      .replace(/\bhttps?:\/\/\S+/gi, ' ')
      .replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, ' ')
      .replace(/\b(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}\b/gi, ' ')
      .replace(/\b[0-9a-f]{4}\.[0-9a-f]{4}\.[0-9a-f]{4}\b/gi, ' ')
      .replace(/\b(?:s\/n|sn|serial(?:\s*(?:number|no\.?))?)\s*[:=#]?\s*[A-Z0-9-]*\d[A-Z0-9-]*/gi, ' ')
      .replace(/(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{0,4}|(?:[0-9a-f]{1,4}:)+:[0-9a-f:]*/gi, ' ')
      .replace(/\s+/g, ' ').trim();
  }
  // Un IPv4 ha la stessa forma di una versione a quattro numeri («7.2.5.1»), e la versione serve: si toglie solo se e' un indirizzo privato o
  // se il testo lo chiama indirizzo. Gli indirizzi DELL'APPARATO si tolgono comunque per valore, in `vendorIdentity`.
  function _dropIps(text) {
    return text
      .replace(/\b(?:10|127)(?:\.\d{1,3}){3}\b|\b192\.168(?:\.\d{1,3}){2}\b|\b172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}\b|\b169\.254(?:\.\d{1,3}){2}\b/g, ' ')
      .replace(/\b(?:ip|addr(?:ess)?|host)\s*[:=]?\s*\d{1,3}(?:\.\d{1,3}){3}\b/gi, ' ')
      .replace(/\s+/g, ' ').trim();
  }

  /** L'identita' ripulita e tagliata: solo i quattro campi noti, qualunque cosa arrivi. */
  function cleanIdentity(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    /** @type {Record<string,string>} */
    const out = {};
    for (const f of FIELDS) out[f] = typeof r[f] === 'string' ? _dropIps(redact(r[f])).slice(0, CAPS[f]).trim() : '';
    return out;
  }

  const _esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /** Cosa direbbe l'app all'assistente di un apparato: niente che dica QUALE apparato e' o DOVE sta. */
  function vendorIdentity(node) {
    const n = node || {};
    const sys = (n.integration && n.integration.system) || {};
    let system = _s(sys.sysDescr);
    const own = [n.name, n.hostname, sys.sysName, n.ip, n.ip6, n.mac, n.serialNumber, sys.sysLocation, sys.sysContact]
      .map((v) => _s(v).trim()).filter((v) => v.length >= 3).sort((a, b) => b.length - a.length);
    const keep = [n.brand, n.model].map((v) => _s(v).trim().toLowerCase()).filter(Boolean);
    for (const v of own) {
      if (keep.includes(v.toLowerCase())) continue;   // un apparato chiamato come il suo modello: il modello serve
      system = system.replace(new RegExp('(^|[^A-Za-z0-9])' + _esc(v) + '(?![A-Za-z0-9])', 'gi'), '$1 ');
    }
    const src = n.source || {};
    return cleanIdentity({ brand: _s(n.brand), model: _s(n.model), platform: _s(src.platformName || src.platformSlug), system });
  }

  /** C'e' abbastanza per fare la domanda? Senza marca, modello ne' sistema la risposta sarebbe un'invenzione. */
  const hasIdentity = (id) => !!(id && (id.brand || id.model || id.platform || id.system));
  /** Il testo che la persona vede prima di inviare: tutto quello che esce. */
  const identityText = (id) => FIELDS.map((f) => (id && id[f]) || '').filter(Boolean).join(' · ');

  // Una riga che fa piu' che scrivere la posizione. Non e' un'analisi della CLI di ogni costruttore: e' una rete sotto la bozza, che resta da leggere.
  const UNSAFE = /\b(?:reload|reboot|reset|restart|erase|delete|remove|format|factory|shutdown|halt|poweroff|rm|no|undo|unset|disable|community|passw(?:or)?d|secret|user(?:name)?|key|copy|tftp|ftp|scp|wget|curl|bash|sh|exec|import|install|upgrade)\b|[;&|`]|\$\(/i;
  const isUnsafeLine = (line) => UNSAFE.test(_s(line).split(D.PLACEHOLDER).join(' '));

  function _json(text) {
    const s = _s(text);
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { const j = JSON.parse(s.slice(a, b + 1)); return j && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch (_e) { return null; }
  }

  /**
   * La risposta del modello, ridotta a una bozza o a un no.
   * @param {string} text
   * @returns {{ status: 'draft'|'unknown'|'unsafe'|'invalid', lines: string[], note: string }}
   */
  function parseVendorLineReply(text) {
    const j = _json(text);
    if (!j) return { status: 'invalid', lines: [], note: '' };
    const note = redact(typeof j.note === 'string' ? j.note : '').slice(0, 240);
    if (j.known !== true) return { status: 'unknown', lines: [], note };
    const raw = Array.isArray(j.lines) ? j.lines.filter((l) => typeof l === 'string') : [];
    if (!raw.length || raw.length > MAX_REPLY_LINES) return { status: 'invalid', lines: [], note };
    if (raw.some((l) => /[\r\n]/.test(l) || isUnsafeLine(l))) return { status: 'unsafe', lines: [], note };
    const fam = D.sanitizeFamilies([{ id: 'x', match: ['x'], lines: raw }])[0];
    if (D.familyIssues(fam).length) return { status: 'invalid', lines: [], note };   // senza {testo} non scrive la posizione
    return { status: 'draft', lines: fam.lines, note };
  }

  /**
   * La bozza di famiglia da mettere davanti alla persona. La parola di riconoscimento la sceglie l'app, dal MODELLO (il piu' stretto), non l'AI: una
   * riga per un modello non deve valere per tutta la marca finche' non lo decide la persona, accorciandola.
   */
  function draftFamily(identity, lines) {
    const id = cleanIdentity(identity);
    const match = (id.model || id.brand || id.platform || id.system.split(' ')[0] || '').toLowerCase().replace(/[,;]/g, ' ').slice(0, 30).trim();
    const brandInModel = id.brand && id.model.toLowerCase().startsWith(id.brand.toLowerCase());
    const label = [brandInModel ? '' : id.brand, id.model].filter(Boolean).join(' ') || id.platform || match;
    return { label: label.slice(0, 40), match: match ? [match] : [], lines: Array.isArray(lines) ? lines.slice() : [] };
  }

  return { FIELDS, MAX_REPLY_LINES, redact, cleanIdentity, vendorIdentity, hasIdentity, identityText, isUnsafeLine, parseVendorLineReply, draftFamily };
});

// ============================================================
// STORIA DI UN CAVO — i due capi di un collegamento e le righe che lo riguardano (pura)
// ============================================================
// Non e' un <script> della pagina: i moduli src la importano (come snmp-sync-audit.js),
// cosi' non passa dal ponte.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const _clean = (v) => (v == null ? '' : String(v)).trim();
  const _str = (v) => (v == null ? '' : String(v));

  /**
   * Il collegamento INTERO di cui un tratto fa parte: le porte in ordine, da un capo all'altro,
   * attraversando i passanti (prese, pannelli). Parte dal lato di `link.src`.
   * La storia di un cavo si segue dai due capi: instradarlo cambia i tratti, non i capi.
   */
  function cablePath(links, link, isPassThroughPid) {
    const list = Array.isArray(links) ? links : [];
    const isPT = typeof isPassThroughPid === 'function' ? isPassThroughPid : () => false;
    const src = _clean(link && link.src), dst = _clean(link && link.dst);
    if (!src || !dst) return [];
    const used = new Set([link]), seen = new Set([src, dst]);
    const walk = (from) => {
      const out = [];
      let cur = from;
      while (isPT(cur)) {
        const next = list.find((l) => !used.has(l) && (_clean(l.src) === cur || _clean(l.dst) === cur));
        if (!next) break;
        used.add(next);
        cur = _clean(next.src) === cur ? _clean(next.dst) : _clean(next.src);
        if (!cur || seen.has(cur)) break;
        seen.add(cur); out.push(cur);
      }
      return out;
    };
    return [...walk(src).reverse(), src, dst, ...walk(dst)];
  }

  /** Il nome stabile di un collegamento: i suoi due capi, in ordine. */
  function cableEndsKey(links, link, isPassThroughPid) {
    const p = cablePath(links, link, isPassThroughPid);
    return p.length ? [p[0], p[p.length - 1]].sort().join('|') : '';
  }

  /** Per ogni porta cablata, i capi del collegamento che la attraversa oggi. */
  function cableEndsIndex(links, isPassThroughPid) {
    const out = new Map();
    for (const l of (Array.isArray(links) ? links : [])) {
      const path = cablePath(links, l, isPassThroughPid);
      if (!path.length || out.has(_clean(l.src)) && out.has(_clean(l.dst))) continue;
      const key = [path[0], path[path.length - 1]].sort().join('|');
      for (const p of path) out.set(p, key);
    }
    return out;
  }

  // Le righe che parlano di un cavo, un gruppo per collegamento. `ends` = porta → capi di oggi
  // (cableEndsIndex, lib/cabling.js): una riga scritta quando il cavo era montato a meta' finisce
  // col collegamento di cui le sue porte fanno parte adesso. `current` = esiste ancora fra quei capi.
  function groupAuditByCable(log, ends) {
    const at = (pid) => (ends && ends.get(pid)) || '';
    const groups = new Map();
    for (const e of (Array.isArray(log) ? log : [])) {
      const own = _str(e && e.cable);
      if (!own) continue;
      const [a, b] = own.split('|');
      const key = (at(a) && at(a) === at(b)) ? at(a) : own;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    const when = (e) => Date.parse(e.ts) || 0;
    return [...groups].map(([key, entries]) => {
      entries.reverse().sort((x, y) => when(y) - when(x));   // a parita' d'istante, l'ultima scritta per prima
      const [a, b] = key.split('|');
      return { key, current: at(a) === key && at(b) === key, entries };
    }).sort((x, y) => when(y.entries[0]) - when(x.entries[0]));
  }

  return { cablePath, cableEndsKey, cableEndsIndex, groupAuditByCable };
});

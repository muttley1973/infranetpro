// ============================================================
// TAG — il catalogo (nome, colore) e il filtro sugli apparati (puro)
// ============================================================
// Un tag dice di un apparato cio' che il programma non puo' sapere («videosorveglianza», «critico»). E' solo MANUALE:
// niente lo crea ne' lo assegna da se'. Il catalogo e' dell'organizzazione (data/tags.json); sull'apparato (`node.tags`)
// restano i soli id, cosi' rinominare e ricolorare non tocca i progetti, e un id che il catalogo non ha piu' non conta.
// Non e' un <script> della pagina: i moduli src la importano.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TAG_COLORS = ['#b47cff', '#ff6b6b', '#ffb347', '#4ade80', '#38bdf8', '#94a3b8'];
  const MAX_TAGS = 100;
  const MAX_NAME = 40;

  const _name = (v) => (typeof v === 'string' ? v : '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  const _key = (v) => _name(v).toLocaleLowerCase();

  /** Il catalogo com'e' lecito scriverlo: nomi unici (senza badare alle maiuscole), id unici, colore #rrggbb. */
  function normalizeTags(raw) {
    const out = [], ids = new Set(), names = new Set();
    for (const t of (Array.isArray(raw) ? raw : [])) {
      if (out.length >= MAX_TAGS) break;
      if (!t || typeof t !== 'object') continue;
      const name = _name(t.name);
      if (!name || names.has(_key(name))) continue;
      let id = /^[A-Za-z0-9_-]{1,40}$/.test(t.id || '') ? t.id : '';
      for (let i = 1; !id || ids.has(id); i++) id = 'tg' + i;
      const color = /^#[0-9a-f]{6}$/i.test(t.color || '') ? t.color.toLowerCase() : TAG_COLORS[out.length % TAG_COLORS.length];
      ids.add(id); names.add(_key(name));
      out.push({ id, name, color });
    }
    return out;
  }

  /** Il tag con quel nome, senza badare a maiuscole e spazi doppi. */
  function findTag(catalog, name) {
    const k = _key(name);
    return (k && (catalog || []).find((t) => _key(t.name) === k)) || null;
  }

  /** I tag di un apparato che il catalogo conosce, nell'ordine del catalogo. */
  function tagsOfNode(node, catalog) {
    const own = node && Array.isArray(node.tags) ? node.tags : [];
    return (catalog || []).filter((t) => own.includes(t.id));
  }

  /** Quanti apparati portano ogni tag del catalogo. */
  function countByTag(nodes, catalog) {
    const out = new Map((catalog || []).map((t) => [t.id, 0]));
    for (const n of (nodes || [])) for (const t of tagsOfNode(n, catalog)) out.set(t.id, out.get(t.id) + 1);
    return out;
  }

  /** `filter` = null | {kind:'tag'|'type', value}. */
  function nodeMatches(node, filter) {
    if (!filter) return true;
    if (!node) return false;
    if (filter.kind === 'type') return node.type === filter.value;
    return Array.isArray(node.tags) && node.tags.includes(filter.value);
  }

  return { TAG_COLORS, MAX_TAGS, MAX_NAME, normalizeTags, findTag, tagsOfNode, countByTag, nodeMatches };
});

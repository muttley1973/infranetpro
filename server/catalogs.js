'use strict';

// I CATALOGHI OUI (IEEE: dal MAC al produttore) e PEN (IANA: dal numero d'impresa SNMP al produttore), aggiornabili DALL'APP.
//
// Prima si aggiornavano solo da riga di comando (`npm run update-oui`, `update-pen`) e con quattro difetti:
//  ① se uno dei quattro registri IEEE non si scaricava, lo script scriveva comunque un file incompleto al posto di quello buono;
//  ② nessuna copia del precedente, e la scrittura non era atomica;
//  ③ in Docker il file aggiornato finiva nel contenitore, non nel volume;
//  ④ serviva riavviare (cache di modulo e motori singleton).
// Qui: si scarica TUTTO prima di toccare qualcosa; si confronta col catalogo in uso (un calo troppo forte non sostituisce, salvo
// «sostituisci comunque»); si tiene la copia del precedente; si scrive in modo atomico nella cartella dei dati (server/catalog-paths.js:
// quello di fabbrica non si tocca); e si ricarica a caldo. «Carica da file» e' l'alternativa per chi non ha rete.
const fs = require('fs');
const paths = require('./catalog-paths');

const SHRINK_LIMIT = 0.10;          // un calo oltre il 10% delle voci non sostituisce da solo
const PEN_MIN = 10000;              // sotto, il file non e' il registro IANA: non si sostituisce nemmeno forzando
const OUI_MIN = 1000;
const MAX_FILE_CHARS = 19 * 1024 * 1024;   // sotto il limite del corpo delle richieste (20 MB)

const DEFS = {
  oui: { id: 'oui', file: 'oui-db.json', min: OUI_MIN },
  pen: { id: 'pen', file: 'pen-db.json', min: PEN_MIN },
};

class CatalogError extends Error {
  constructor(code, extra) { super(code); this.code = code; this.extra = extra || {}; }
}

let _busy = '';

function _def(id) { const d = DEFS[id]; if (!d) throw new CatalogError('unknown'); return d; }

function _readJson(file) {
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    return doc && typeof doc === 'object' && doc.entries && typeof doc.entries === 'object' ? doc : null;
  } catch (_) { return null; }
}
const _prevFile = (d) => paths.userFile(d.file.replace(/\.json$/, '.prev.json'));
function _count(id, doc) { return doc ? Object.keys(doc.entries).length : 0; }

/** Lo stato di un catalogo: quale file e' in uso (aggiornato o di fabbrica), quante voci, di quando, e se c'e' una copia del precedente. */
function status(id) {
  const d = _def(id);
  const used = paths.resolveRead(d.file);
  const doc = _readJson(used);
  const prev = _readJson(_prevFile(d));
  const out = {
    id,
    available: !!doc,
    version: doc ? String(doc.version || '') : '',
    generatedAt: doc ? String(doc.generatedAt || '') : '',
    count: _count(id, doc),
    usingFactory: used === paths.factoryFile(d.file),
    hasPrevious: !!prev,
    previousCount: _count(id, prev),
    busy: _busy === id,
  };
  if (id === 'oui' && doc) out.byRegistry = (doc.counts && doc.counts.byRegistry) || {};
  if (id === 'pen' && doc) out.source = String(doc.source || '');
  return out;
}

function _delta(cur, next) {
  const a = cur ? cur.entries : {}, b = next.entries;
  let added = 0, removed = 0;
  for (const k of Object.keys(b)) if (!(k in a)) added++;
  for (const k of Object.keys(a)) if (!(k in b)) removed++;
  return { added, removed };
}

/** Sostituisce il catalogo: controlla il calo, tiene la copia del precedente, scrive in modo atomico, ricarica a caldo. */
function _apply(id, nextDoc, opts) {
  const d = _def(id);
  const o = opts || {};
  const curFile = paths.resolveRead(d.file);
  const cur = _readJson(curFile);
  const nextCount = _count(id, nextDoc);
  if (nextCount < d.min) throw new CatalogError('tooFew', { count: nextCount, min: d.min });   // non e' il registro giusto: mai, nemmeno forzando
  const curCount = _count(id, cur);
  if (curCount && nextCount < curCount * (1 - SHRINK_LIMIT) && !o.force) {
    throw new CatalogError('shrink', { current: curCount, next: nextCount, percent: Math.round((1 - nextCount / curCount) * 100) });
  }
  const target = paths.userFile(d.file);
  // la copia del precedente: il file in uso adesso (aggiornato o di fabbrica), cosi' «torna alla precedente» ha sempre dove tornare
  if (cur) paths.writeAtomic(_prevFile(d), fs.readFileSync(curFile, 'utf8'));
  paths.writeAtomic(target, JSON.stringify(nextDoc) + '\n');
  reload();
  return { status: status(id), delta: _delta(cur, nextDoc) };
}

/** Rimette in uso la copia del precedente (e il file sostituito diventa la copia: si puo' tornare avanti). */
function restorePrevious(id) {
  const d = _def(id);
  const prev = _readJson(_prevFile(d));
  if (!prev) throw new CatalogError('noPrevious');
  const curFile = paths.resolveRead(d.file);
  const cur = _readJson(curFile);
  const prevText = fs.readFileSync(_prevFile(d), 'utf8');
  if (cur) paths.writeAtomic(_prevFile(d), fs.readFileSync(curFile, 'utf8'));
  paths.writeAtomic(paths.userFile(d.file), prevText);
  reload();
  return { status: status(id), delta: _delta(cur, prev) };
}

/** Ricarica a caldo: i motori che hanno gia' letto il catalogo lo rileggono, senza riavviare. */
function reload() {
  for (const mod of ['./classify', './routes/discovery']) {
    try { const m = require(mod); if (typeof m._reloadCatalogs === 'function') m._reloadCatalogs(); } catch (_) { /* il motore non e' ancora partito: leggera' il file nuovo */ }
  }
}

function _guard(id) {
  if (_busy) throw new CatalogError('busy');
  _busy = id;
}
const _release = () => { _busy = ''; };

// ── OUI ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
function _ouiDoc(fetched, base) {
  const { buildDb } = require('../scripts/update-oui-db.js');
  if (!base) return buildDb(fetched, []);
  // «Carica da file» con UN registro (per esempio solo oui.csv): quello si sostituisce, gli altri restano com'erano
  const keep = Object.entries(base.entries).filter(([, e]) => !fetched.some((f) => f.source.registry === e.registry));
  const merged = buildDb(fetched, []);
  for (const [k, e] of keep) if (!(k in merged.entries)) merged.entries[k] = e;
  merged.entries = Object.fromEntries(Object.entries(merged.entries).sort(([a], [b]) => a.localeCompare(b)));
  const regs = Object.assign({}, (base.counts && base.counts.byRegistry) || {});
  for (const f of fetched) regs[f.source.registry] = f.entries.length;
  merged.counts = { total: Object.keys(merged.entries).length, byRegistry: regs };
  const known = (base.sources || []).filter((s) => !fetched.some((f) => f.source.registry === s.registry));
  merged.sources = known.concat(merged.sources);
  return merged;
}

async function _updateOui(opts) {
  const o = require('../scripts/update-oui-db.js');
  const fetched = [];
  for (const source of o.SOURCES) {
    let csv;
    try { csv = await o.download(source.url); } catch (e) { throw new CatalogError('network', { source: source.registry, message: String(e && e.message || e) }); }
    const entries = o.parseCsv(csv, source.registry);
    if (!entries.length) throw new CatalogError('empty', { source: source.registry });
    fetched.push({ source, entries });
  }
  return _apply('oui', _ouiDoc(fetched, null), opts);
}

function _updateOuiFiles(files, opts) {
  const o = require('../scripts/update-oui-db.js');
  const byRegistry = new Map();
  for (const f of files) {
    const text = String(f.text || '');
    if (!/^\ufeff?\s*Registry\s*,/i.test(text)) throw new CatalogError('badFile', { name: String(f.name || '') });   // l'intestazione dei CSV dell'IEEE
    for (const line of text.split(/\r?\n/).slice(1)) {
      if (!line) continue;
      const cols = o.parseCsvLine(line);
      const reg = String(cols[0] || '').trim().toUpperCase();
      if (!['MA-L', 'MA-M', 'MA-S', 'IAB'].includes(reg) || cols.length < 3) continue;
      const prefix = o.normalizePrefix(cols[1]);
      const vendor = String(cols[2] || '').trim().replace(/\s+/g, ' ');
      if (!prefix || !vendor) continue;
      if (!byRegistry.has(reg)) byRegistry.set(reg, { name: String(f.name || ''), entries: [] });
      byRegistry.get(reg).entries.push({ prefix, vendor, registry: reg });
    }
  }
  if (!byRegistry.size) throw new CatalogError('badFile', { name: files.map((f) => f.name).join(', ') });
  const mask = { 'MA-L': 24, 'MA-M': 28, 'MA-S': 36, IAB: 36 };
  const fetched = [...byRegistry.entries()].map(([registry, v]) => ({ source: { url: 'file:' + v.name, registry, mask: mask[registry] }, entries: v.entries }));
  const base = _readJson(paths.resolveRead(DEFS.oui.file));
  return _apply('oui', _ouiDoc(fetched, base), opts);
}

// ── PEN ────────────────────────────────────────────────────────────────────────────────────────────────────────────────
const PEN_SOURCE = 'https://www.iana.org/assignments/enterprise-numbers/enterprise-numbers';

function _penDoc(text, source) {
  const { parseIana } = require('../scripts/update-pen-db.js');
  const entries = parseIana(text);
  const now = new Date();
  return {
    version: now.toISOString().slice(0, 10), generatedAt: now.toISOString(), source, count: Object.keys(entries).length,
    entries: Object.fromEntries(Object.entries(entries).sort(([a], [b]) => parseInt(a, 10) - parseInt(b, 10))),
  };
}

async function _updatePen(opts) {
  const { download } = require('../scripts/update-pen-db.js');
  let text;
  try { text = await download(PEN_SOURCE); } catch (e) { throw new CatalogError('network', { source: 'IANA', message: String(e && e.message || e) }); }
  return _apply('pen', _penDoc(text, PEN_SOURCE), opts);
}

function _updatePenFile(files, opts) {
  const f = files[0];
  const doc = _penDoc(String(f.text || ''), 'file:' + String(f.name || ''));
  if (!doc.count) throw new CatalogError('badFile', { name: String(f.name || '') });
  return _apply('pen', doc, opts);
}

// ── Ingressi pubblici ──────────────────────────────────────────────────────────────────────────────────────────────────
/** Aggiorna da internet. `opts.force` = sostituisci anche con un calo forte. */
async function updateFromNetwork(id, opts) {
  _def(id); _guard(id);
  try { return id === 'oui' ? await _updateOui(opts) : await _updatePen(opts); } finally { _release(); }
}

/** Aggiorna da file. `files` = [{ name, text }]: i CSV dell'IEEE (uno o piu') per l'OUI, il testo dell'IANA per il PEN. */
function updateFromFiles(id, files, opts) {
  _def(id);
  const list = (Array.isArray(files) ? files : []).filter((f) => f && typeof f.text === 'string' && f.text.length);
  if (!list.length) throw new CatalogError('noFile');
  if (list.some((f) => f.text.length > MAX_FILE_CHARS)) throw new CatalogError('tooBig');
  _guard(id);
  try { return id === 'oui' ? _updateOuiFiles(list, opts) : _updatePenFile(list, opts); } finally { _release(); }
}

module.exports = { status, updateFromNetwork, updateFromFiles, restorePrevious, reload, CatalogError, DEFS, SHRINK_LIMIT, PEN_MIN, OUI_MIN };

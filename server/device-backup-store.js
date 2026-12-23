'use strict';
// ============================================================
//  server/device-backup-store.js — le OSSERVAZIONI dei backup degli apparati: cosa ha visto uno strumento (Semaphore, una cartella…), non cosa ha scritto una persona.
//
//  Stanno in un file A LATO dei progetti, mai nel documento: cosi' leggere uno strumento non muove l'ETag di nessun progetto e non litiga con chi sta salvando.
//  Forma:  { v:1, projects: { "<id progetto>": { "<id apparato>": { "<fonte>": { status, at, size?, seen } } } } }
//  Una fonte per apparato, sempre l'ULTIMA osservazione: non e' uno storico (lo storico e' dello strumento).
//  Con INFRANET_SETTINGS_FILE (Docker) il file sta accanto alle impostazioni, cioe' nel volume dei dati. Permessi 0600, scrittura atomica con .bak.
//  NON e' una parte del backup dell'installazione: si rifa da solo alla prossima lettura degli strumenti.
// ============================================================
const fs = require('fs');
const path = require('path');
const { atomicWriteFile, readJsonWithBak } = require('./projects-store');
const B = require('../lib/device-backup');

const FILE = process.env.INFRANET_BACKUP_RUNS_FILE || (process.env.INFRANET_SETTINGS_FILE
  ? process.env.INFRANET_SETTINGS_FILE.replace(/\.json$/i, '') + '-backup-runs.json'
  : path.join(__dirname, '..', 'data', 'device-backup-runs.json'));

const MAX_PROJECTS = 1000, MAX_NODES = 2000, MAX_SOURCES = 8, MAX_ID = 80;
const RUNNING_TTL_MS = 30 * 60 * 1000;           // «in corso» da piu' di mezz'ora: lo strumento non ha piu' detto niente, non e' piu' in corso
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const _okKey = (k) => typeof k === 'string' && k.length > 0 && k.length <= MAX_ID && !BAD_KEYS.has(k);

function _read() {
  const v = readJsonWithBak(FILE, { shape: 'object' }).value;
  const out = Object.create(null);
  const projects = v && v.projects && typeof v.projects === 'object' ? v.projects : {};
  let np = 0;
  for (const pid of Object.keys(projects)) {
    if (!_okKey(pid) || ++np > MAX_PROJECTS) continue;
    const nodes = projects[pid];
    if (!nodes || typeof nodes !== 'object') continue;
    const mp = Object.create(null);
    let nn = 0;
    for (const nid of Object.keys(nodes)) {
      if (!_okKey(nid) || ++nn > MAX_NODES) continue;
      const sources = nodes[nid];
      if (!sources || typeof sources !== 'object') continue;
      const ms = Object.create(null);
      let ns = 0;
      for (const src of Object.keys(sources)) {
        if (++ns > MAX_SOURCES) break;
        const o = B.normalizeObservation(Object.assign({ source: src }, sources[src]));
        if (o) ms[o.source] = _store(o, sources[src]);
      }
      if (Object.keys(ms).length) mp[nid] = ms;
    }
    if (Object.keys(mp).length) out[pid] = mp;
  }
  return out;
}

/** La forma che si scrive su disco (ora in ISO, mai oggetti strani). */
function _store(o, raw) {
  const seen = typeof (raw && raw.seen) === 'number' ? raw.seen : Date.parse(raw && raw.seen);
  const r = { status: o.status };
  if (o.at !== null) r.at = new Date(o.at).toISOString();
  if (o.size !== null) r.size = o.size;
  r.seen = new Date(Number.isFinite(seen) ? seen : Date.now()).toISOString();
  // «in corso» / «sconosciuto» tengono l'ultimo esito vero (riuscito o non riuscito) della stessa fonte: non si perde il backup di ieri mentre ne parte uno.
  if ((o.status === 'running' || o.status === 'unknown') && raw && raw.last && typeof raw.last === 'object') {
    const l = B.normalizeObservation(Object.assign({}, raw.last, { source: o.source }));
    if (l && (l.status === 'success' || l.status === 'failed')) {
      r.last = { status: l.status, at: new Date(l.at).toISOString() };
      if (l.size !== null) r.last.size = l.size;
    }
  }
  return r;
}
/** L'esito vero (riuscito o no) di una voce gia' scritta, da portare dietro a un «in corso». */
const _lastOf = (e) => (!e ? undefined : (e.status === 'success' || e.status === 'failed') ? { status: e.status, at: e.at, size: e.size } : e.last);

// Le PROVE DI RIPRISTINO misurate (un ripristino riuscito che l'amministratore ha dichiarato «prova»): { "<progetto>": { "<apparato>": { at, file } } }.
// Stanno nello stesso file ma NON sono osservazioni di una fonte: non contano come backup.
const FILE_RE = /^[A-Za-z0-9._-]{1,120}$/;
function _readTests() {
  const v = readJsonWithBak(FILE, { shape: 'object' }).value;
  const src = v && v.tests && typeof v.tests === 'object' ? v.tests : {};
  const out = Object.create(null);
  let np = 0;
  for (const pid of Object.keys(src)) {
    if (!_okKey(pid) || ++np > MAX_PROJECTS || !src[pid] || typeof src[pid] !== 'object') continue;
    const mp = Object.create(null);
    let nn = 0;
    for (const nid of Object.keys(src[pid])) {
      const e = src[pid][nid];
      if (!_okKey(nid) || ++nn > MAX_NODES || !e || typeof e !== 'object') continue;
      const at = Date.parse(e.at);
      if (!Number.isFinite(at) || at <= 0) continue;
      mp[nid] = { at: new Date(at).toISOString(), file: typeof e.file === 'string' && FILE_RE.test(e.file) ? e.file : '' };
    }
    if (Object.keys(mp).length) out[pid] = mp;
  }
  return out;
}

function _write(all, tests) {
  const dir = path.dirname(FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  const t = tests || _readTests();
  const doc = { v: 1, projects: all };
  if (Object.keys(t).length) doc.tests = t;
  atomicWriteFile(FILE, JSON.stringify(doc, null, 2), 0o600);
}

/** Le prove di ripristino misurate di un progetto: { idApparato: { at (ISO), file } }. */
function readTests(projectId) {
  const mp = _readTests()[String(projectId)] || {};
  const out = {};
  for (const nid of Object.keys(mp)) out[nid] = Object.assign({}, mp[nid]);
  return out;
}

/** Registra una prova di ripristino riuscita: l'apparato, il file rimesso, il momento. */
function recordTest(projectId, nodeId, info, now) {
  const pid = String(projectId == null ? '' : projectId), nid = String(nodeId == null ? '' : nodeId);
  if (!_okKey(pid) || !_okKey(nid)) return false;
  const t = _readTests();
  const mp = t[pid] || (t[pid] = Object.create(null));
  if (!mp[nid] && Object.keys(mp).length >= MAX_NODES) return false;
  const at = Number.isFinite(now) ? now : Date.now();
  mp[nid] = { at: new Date(at).toISOString(), file: info && typeof info.file === 'string' && FILE_RE.test(info.file) ? info.file : '' };
  _write(_read(), t);
  return true;
}

/** Le osservazioni di un progetto: { idApparato: { fonte: {status, at, size, seen} } }. «In corso» troppo vecchio diventa «sconosciuto». */
function readProject(projectId, now) {
  const t = Number.isFinite(now) ? now : Date.now();
  const mp = _read()[String(projectId)] || Object.create(null);
  const out = {};
  for (const nid of Object.keys(mp)) {
    out[nid] = {};
    for (const src of Object.keys(mp[nid])) {
      const o = Object.assign({}, mp[nid][src]);
      if (o.status === 'running' && t - Date.parse(o.seen) > RUNNING_TTL_MS) o.status = 'unknown';
      out[nid][src] = o;
    }
  }
  return out;
}

// Il «turno» di una fonte: sale ogni volta che la fonte viene spenta (dropSource). Chi comincia a leggere prende il turno PRIMA di chiedere, e lo
// riporta con le osservazioni: se nel frattempo e' salito, quello che l'altro strumento ha risposto dopo non entra (v. record).
const _turn = Object.create(null);
const sourceTurn = (source) => _turn[String(source)] || 0;

/**
 * Scrive una o piu' osservazioni in un colpo solo. entries = [{ projectId, nodeId, source, status, at?, size? }].
 * Ritorna quante ne ha tenute: una non valida si scarta, le altre entrano. Una con `turn` (il turno della fonte preso prima di leggere) che non
 * e' piu' quello di adesso e' vecchia: la fonte e' stata spenta mentre si leggeva, e non si scrive.
 */
function record(entries, now) {
  const t = Number.isFinite(now) ? now : Date.now();
  const all = _read();
  let kept = 0;
  for (const e of (Array.isArray(entries) ? entries : [])) {
    if (!e || typeof e !== 'object') continue;
    if (e.turn !== undefined && e.turn !== sourceTurn(e.source)) continue;
    const pid = String(e.projectId == null ? '' : e.projectId), nid = typeof e.nodeId === 'string' ? e.nodeId : String(e.nodeId == null ? '' : e.nodeId);
    if (!_okKey(pid) || !_okKey(nid)) continue;
    const o = B.normalizeObservation(e);
    if (!o) continue;
    const mp = all[pid] || (all[pid] = Object.create(null));
    const ms = mp[nid] || (mp[nid] = Object.create(null));
    if (!ms[o.source] && Object.keys(ms).length >= MAX_SOURCES) continue;
    if (!mp[nid] && Object.keys(mp).length >= MAX_NODES) continue;
    ms[o.source] = _store(o, { seen: t, last: _lastOf(ms[o.source]) });
    kept++;
  }
  if (kept) _write(all);
  return kept;
}

/** Toglie gli apparati che nel progetto non ci sono piu'. */
function pruneProject(projectId, validNodeIds) {
  const all = _read();
  const mp = all[String(projectId)];
  const valid = new Set((validNodeIds || []).map(String));
  let n = 0;
  if (mp) for (const nid of Object.keys(mp)) if (!valid.has(nid)) { delete mp[nid]; n++; }
  const t = _readTests(), tp = t[String(projectId)];
  let nt = 0;
  if (tp) { for (const nid of Object.keys(tp)) if (!valid.has(nid)) { delete tp[nid]; nt++; } if (!Object.keys(tp).length) delete t[String(projectId)]; }
  if (n || nt) { if (mp && !Object.keys(mp).length) delete all[String(projectId)]; _write(all, t); }
  return n + nt;
}

/**
 * Toglie l'osservazione di UNA fonte per alcuni apparati (la fonte non li vede piu': un file sparito non e' un backup recente).
 * entries = [{ projectId, nodeId, source }]. Ritorna quante ne ha tolte.
 */
function forget(entries) {
  const all = _read();
  let n = 0;
  for (const e of (Array.isArray(entries) ? entries : [])) {
    if (!e || typeof e !== 'object') continue;
    const pid = String(e.projectId == null ? '' : e.projectId), nid = String(e.nodeId == null ? '' : e.nodeId), src = String(e.source || '');
    const mp = all[pid], ms = mp && mp[nid];
    if (!ms || !ms[src]) continue;
    delete ms[src]; n++;
    if (!Object.keys(ms).length) delete mp[nid];
    if (!Object.keys(mp).length) delete all[pid];
  }
  if (n) _write(all);
  return n;
}

/** Toglie TUTTE le osservazioni di una fonte (la fonte e' stata spenta: quello che disse non vale piu'). */
function dropSource(source) {
  _turn[String(source)] = sourceTurn(source) + 1;   // anche se non c'era niente da togliere: una lettura in corso non vale piu'
  const all = _read();
  let n = 0;
  for (const pid of Object.keys(all)) {
    const mp = all[pid];
    for (const nid of Object.keys(mp)) {
      if (mp[nid][source]) { delete mp[nid][source]; n++; }
      if (!Object.keys(mp[nid]).length) delete mp[nid];
    }
    if (!Object.keys(mp).length) delete all[pid];
  }
  if (n) _write(all);
  return n;
}

/** A progetto eliminato. */
function dropProject(projectId) {
  const all = _read(), t = _readTests();
  const had = !!all[String(projectId)] || !!t[String(projectId)];
  if (!had) return false;
  delete all[String(projectId)]; delete t[String(projectId)];
  _write(all, t);
  return true;
}

module.exports = { FILE, RUNNING_TTL_MS, readProject, readTests, recordTest, record, forget, dropSource, sourceTurn, pruneProject, dropProject };

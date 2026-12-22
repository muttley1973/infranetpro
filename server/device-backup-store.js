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

function _write(all) {
  const dir = path.dirname(FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  atomicWriteFile(FILE, JSON.stringify({ v: 1, projects: all }, null, 2), 0o600);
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

/**
 * Scrive una o piu' osservazioni in un colpo solo. entries = [{ projectId, nodeId, source, status, at?, size? }].
 * Ritorna quante ne ha tenute: una non valida si scarta, le altre entrano.
 */
function record(entries, now) {
  const t = Number.isFinite(now) ? now : Date.now();
  const all = _read();
  let kept = 0;
  for (const e of (Array.isArray(entries) ? entries : [])) {
    if (!e || typeof e !== 'object') continue;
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
  if (!mp) return 0;
  const valid = new Set((validNodeIds || []).map(String));
  let n = 0;
  for (const nid of Object.keys(mp)) if (!valid.has(nid)) { delete mp[nid]; n++; }
  if (n) { if (!Object.keys(mp).length) delete all[String(projectId)]; _write(all); }
  return n;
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
  const all = _read();
  if (!all[String(projectId)]) return false;
  delete all[String(projectId)];
  _write(all);
  return true;
}

module.exports = { FILE, RUNNING_TTL_MS, readProject, record, forget, dropSource, pruneProject, dropProject };

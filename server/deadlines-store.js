'use strict';
// ============================================================
//  server/deadlines-store.js — le scadenze (certificati, licenze, garanzie): `data/deadlines.json`, una per INSTALLAZIONE.
//  Con INFRANET_SETTINGS_FILE (Docker) sta accanto alle impostazioni, cioè nel volume dei dati. Permessi 0600.
//  `notified` ricorda la soglia già avvisata: un avviso per soglia, e si riparte se la data cambia.
// ============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { atomicWriteFile, readJsonWithBak, listProjects, loadProject } = require('./projects-store');
const D = require('../lib/deadlines');
const B = require('../lib/device-backup');

const FILE = process.env.INFRANET_DEADLINES_FILE || (process.env.INFRANET_SETTINGS_FILE
  ? process.env.INFRANET_SETTINGS_FILE.replace(/\.json$/i, '') + '-deadlines.json'
  : path.join(__dirname, '..', 'data', 'deadlines.json'));

function _read() {
  const v = readJsonWithBak(FILE, { shape: 'object' }).value || {};
  const out = [];
  for (const raw of (Array.isArray(v.items) ? v.items : [])) {
    const item = D.normalizeDeadline(raw);
    if (item && item.id) out.push(Object.assign(item, Number.isInteger(raw.notified) ? { notified: raw.notified } : {}));
  }
  return out;
}

function _seen() {
  const v = readJsonWithBak(FILE, { shape: 'object' }).value || {};
  return v.seen && typeof v.seen === 'object' ? v.seen : {};
}

function _write(items, seen) {
  const dir = path.dirname(FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  atomicWriteFile(FILE, JSON.stringify({ items, seen: seen || _seen() }, null, 2), 0o600);
}

const _public = (items) => items.map((x) => { const y = Object.assign({}, x); delete y.notified; return y; })
  .sort((a, b) => a.expires.localeCompare(b.expires) || a.name.localeCompare(b.name));

/** Garanzia e fine vita scritte sugli apparati di tutti i progetti: SOLA LETTURA, la verità resta nella scheda dell'apparato. */
function fromDevices() {
  const out = [];
  let projects;
  try { projects = listProjects() || []; } catch (_) { return out; }
  for (const p of projects) {
    let pr;
    try { pr = loadProject(p.id); } catch (_) { continue; }
    const nodes = pr && pr.state && Array.isArray(pr.state.nodes) ? pr.state.nodes : [];
    for (const n of nodes) {
      for (const [field, type] of [['eolDate', 'eol'], ['warrantyUntil', 'devwarranty']]) {
        const expires = D.isoDay(String((n && n[field]) || '').slice(0, 10));
        if (!expires) continue;
        out.push({ id: `node:${p.id}:${n.id}:${type}`, name: String(n.name || n.id).slice(0, 120), type, usedBy: String((pr && pr.name) || '').slice(0, 160), expires, readonly: true });
      }
    }
  }
  return out.sort((a, b) => a.expires.localeCompare(b.expires) || a.name.localeCompare(b.name));
}

/** I backup di configurazione scaduti (l'ultimo e' piu' vecchio di «ogni quanto»): SOLA LETTURA, come le garanzie. `expires` e' il giorno in cui sono scaduti: se qualcuno rifa il backup cambia, e un nuovo ritardo avvisa di nuovo. */
function backupsLate(now) {
  const out = [];
  let projects;
  try { projects = listProjects() || []; } catch (_) { return out; }
  for (const p of projects) {
    let pr;
    try { pr = loadProject(p.id); } catch (_) { continue; }
    const nodes = pr && pr.state && Array.isArray(pr.state.nodes) ? pr.state.nodes : [];
    for (const n of nodes) {
      const s = B.backupState(n, now);
      if (s.state === 'late') out.push({ id: `node:${p.id}:${n.id}:backup`, expires: new Date(s.dueAt).toISOString().slice(0, 10) });
    }
  }
  return out;
}

function list() { return _public(_read()); }

/** Crea (senza id) o aggiorna (con id). Errori: 'invalid' · 'missing' · 'full'. */
function save(raw) {
  const item = D.normalizeDeadline(raw);
  if (!item) return { error: 'invalid' };
  const items = _read();
  if (raw && raw.id) {
    const i = items.findIndex((x) => x.id === raw.id);
    if (i < 0) return { error: 'missing' };
    item.id = items[i].id;
    // Data o preavvisi cambiati = si riparte: la soglia già avvisata non vale più.
    if (items[i].expires === item.expires && items[i].notice.join() === item.notice.join() && Number.isInteger(items[i].notified)) item.notified = items[i].notified;
    items[i] = item;
  } else {
    if (items.length >= D.DEADLINES_MAX) return { error: 'full' };
    item.id = 'dl-' + crypto.randomBytes(6).toString('hex');
    items.push(item);
  }
  _write(items);
  return { id: item.id, items: _public(items) };
}

function remove(id) {
  const items = _read();
  const next = items.filter((x) => x.id !== id);
  if (next.length === items.length) return { error: 'missing' };
  _write(next);
  return { items: _public(next) };
}

/** Le soglie raggiunte e non ancora avvisate: le segna come avvisate e ritorna quante sono, divise fra scadute e in scadenza. */
function takeDue(now) {
  const items = _read();
  let expired = 0, soon = 0;
  const before = _seen(), seen = {};
  const dev = { eol: 0, eolSoon: 0, warranty: 0, warrantySoon: 0 };
  let backupLate = 0;
  let changed = false;
  for (const x of fromDevices()) {
    const th = D.reachedThreshold(x.expires, now);
    const old = before[x.id] && before[x.id].expires === x.expires ? before[x.id] : null;
    if (old) seen[x.id] = old;
    if (th === null || (old && old.th <= th)) continue;
    seen[x.id] = { expires: x.expires, th };
    changed = true;
    const k = x.type === 'eol' ? 'eol' : 'warranty';
    dev[th === 0 ? k : k + 'Soon']++;
  }
  for (const x of backupsLate(now)) {            // un avviso per ritardo: finche' la data di scadenza e' la stessa non si ripete
    const old = before[x.id] && before[x.id].expires === x.expires ? before[x.id] : null;
    seen[x.id] = old || { expires: x.expires, th: 0 };
    if (!old) { changed = true; backupLate++; }
  }
  for (const x of items) {
    const th = D.reachedThreshold(x.expires, now, x.notice);
    if (th === null || (Number.isInteger(x.notified) && x.notified <= th)) continue;
    x.notified = th;
    if (th === 0) expired++; else soon++;
  }
  if (expired || soon || changed) _write(items, seen);
  return Object.assign({ expired, soon }, dev, backupLate ? { backupLate } : {});
}

/** Il certificato PUBBLICO (PEM o DER) → nome e scadenza. Una chiave privata si rifiuta: qui non deve arrivare. */
function readCertificate(buf) {
  if (buf.includes('PRIVATE KEY')) return { error: 'private-key' };
  try {
    const c = new crypto.X509Certificate(buf);
    const cn = /(?:^|\n)CN=([^\n]+)/.exec(c.subject || '');
    return { name: (cn ? cn[1] : String(c.subject || '').split('\n')[0]).slice(0, 120), expires: new Date(c.validTo).toISOString().slice(0, 10) };
  } catch (_) { return { error: 'not-a-certificate' }; }
}

module.exports = { list, fromDevices, save, remove, takeDue, readCertificate, FILE };

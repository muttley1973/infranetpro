'use strict';
// ============================================================
//  server/device-backup-folder.js — la fonte «Cartella»: guarda una cartella del server dove un programma salva i file dei backup.
//
//  Si legge SOLO il nome, la data (ultima modifica) e la dimensione dei file: MAI il contenuto (e' una configurazione: puo' portare segreti).
//  Sola lettura: non scrive, non crea, non cancella. Nessun collegamento simbolico (ne' file ne' sottocartelle): quel che e' fuori dalla cartella non si vede.
//
//  Un file e' di un apparato se:
//    • sta nella cartella e il nome (senza estensione) e' il suo «nome nel posto» (lib/device-backup.js hostKey), oppure il nome seguito da una DATA
//      (`sw-core_2026-12-21_0300.cfg`, `sw-core.20261221.txt`): maiuscole e minuscole non contano; `sw-core-lab_…` NON e' di `sw-core`;
//    • oppure sta in una sottocartella che si chiama come l'apparato (un livello), qualunque sia il nome.
//  L'ultimo file (per data di modifica) e' l'osservazione: pieno = riuscito, vuoto = non riuscito. Una data nel futuro non vale (un orologio sbagliato
//  renderebbe «aggiornato» per sempre un backup vecchio).
// ============================================================
const fs = require('fs');
const path = require('path');

const MAX_TOP = 20000;        // voci lette nella cartella
const MAX_SUB = 1000;         // voci lette in una sottocartella
const FUTURE_SLACK_MS = 3600000;
const DATE_AT = /^[_.-](\d{4})[-_.]?(\d{2})[-_.]?(\d{2})/;

const _lower = (s) => String(s).toLowerCase();

/** Il nome di un file senza l'ultima estensione (1–8 lettere o cifre). */
function _stem(name) { return name.replace(/\.[A-Za-z0-9]{1,8}$/, ''); }

/**
 * I nomi di apparato che un file puo' avere (minuscoli): il nome intero, il nome senza estensione, e ogni prefisso che e' seguito da una data.
 * Cosi' si guarda ogni file UNA volta, non una volta per apparato.
 */
function keysOf(fileName) {
  const out = new Set();
  const full = _lower(fileName);
  for (const base of [full, _lower(_stem(fileName))]) {
    if (base) out.add(base);
    for (let i = 1; i < base.length; i++) {
      const c = base[i];
      if (c !== '_' && c !== '.' && c !== '-') continue;
      const m = DATE_AT.exec(base.slice(i));
      if (m && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1 && +m[3] <= 31) out.add(base.slice(0, i));
    }
  }
  return out;
}

/** Il file `fileName` e' di un apparato che nel posto si chiama `key`? */
function fileMatches(fileName, key) { return !!key && keysOf(fileName).has(_lower(key)); }

function _statFile(dir, name) {
  let st; try { st = fs.lstatSync(path.join(dir, name)); } catch (_) { return null; }
  return st.isFile() ? st : null;                   // lstat: un collegamento simbolico non e' un file
}

/** La cartella → il suo percorso vero, o lancia con un codice: 'path' (non e' un percorso assoluto), 'missing', 'not-a-folder', 'unreadable'. */
function openRoot(dir) {
  const p = typeof dir === 'string' ? dir.trim() : '';
  if (!p || p.indexOf('\0') >= 0 || p.length > 400 || !path.isAbsolute(p)) throw Object.assign(new Error('path'), { code: 'path' });
  let real;
  try { real = fs.realpathSync(p); } catch (e) { throw Object.assign(new Error('missing'), { code: e && e.code === 'ENOENT' ? 'missing' : 'unreadable' }); }
  let st; try { st = fs.statSync(real); } catch (_) { throw Object.assign(new Error('unreadable'), { code: 'unreadable' }); }
  if (!st.isDirectory()) throw Object.assign(new Error('not-a-folder'), { code: 'not-a-folder' });
  return real;
}

/**
 * Guarda la cartella una volta e dice, per ogni nome richiesto, il file piu' recente.
 * @param {string} dir
 * @param {string[]} keys i «nomi nel posto» (hostKey)
 * @param {number} [now]
 * @returns {{ files:number, found: Map<string,{at:number,size:number}> }} `files` = i file direttamente nella cartella
 */
function scan(dir, keys, now) {
  const t = Number.isFinite(now) ? now : Date.now();
  const root = openRoot(dir);
  let top;
  try { top = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { throw Object.assign(new Error('unreadable'), { code: 'unreadable' }); }
  if (top.length > MAX_TOP) top = top.slice(0, MAX_TOP);
  const wanted = [...new Set((keys || []).map(_lower).filter(Boolean))];
  const found = new Map();
  const take = (key, st) => {
    if (st.mtimeMs > t + FUTURE_SLACK_MS) return;
    const cur = found.get(key);
    if (!cur || st.mtimeMs > cur.at) found.set(key, { at: Math.floor(st.mtimeMs), size: st.size });
  };
  const fileNames = [], dirNames = new Map();
  for (const d of top) {
    if (d.isFile()) fileNames.push(d.name);
    else if (d.isDirectory()) dirNames.set(_lower(d.name), d.name);
  }
  const wantedSet = new Set(wanted);
  for (const name of fileNames) {
    for (const k of keysOf(name)) if (wantedSet.has(k)) { const st = _statFile(root, name); if (st) take(k, st); }
  }
  for (const key of wanted) {
    const sub = dirNames.get(key);
    if (sub) {
      let inner; try { inner = fs.readdirSync(path.join(root, sub), { withFileTypes: true }); } catch (_) { inner = []; }
      for (const f of inner.slice(0, MAX_SUB)) if (f.isFile()) { const st = _statFile(path.join(root, sub), f.name); if (st) take(key, st); }
    }
  }
  return { files: fileNames.length, found };
}

const NAME_RE = /^[A-Za-z0-9._-]{1,120}$/;
const MAX_VERSIONS = 50;

/**
 * Le VERSIONI di un apparato: i file della cartella (solo direttamente nella cartella) che sono suoi, dal piu' recente. Nome, data e dimensione: mai il contenuto.
 * Un nome con caratteri fuori da `A-Za-z0-9._-` non si elenca: e' quello che poi si passa allo strumento per rimetterlo.
 * @returns {{name:string, at:number, size:number}[]}
 */
function list(ctx, device) {
  const t = ctx && Number.isFinite(ctx.now) ? ctx.now : Date.now();
  const root = openRoot(ctx.config.path);
  const key = _lower(device && device.key);
  if (!key) return [];
  let top;
  try { top = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { throw Object.assign(new Error('unreadable'), { code: 'unreadable' }); }
  const out = [];
  for (const d of top.slice(0, MAX_TOP)) {
    if (!d.isFile() || !NAME_RE.test(d.name) || !keysOf(d.name).has(key)) continue;
    const st = _statFile(root, d.name);
    if (st && st.mtimeMs <= t + FUTURE_SLACK_MS) out.push({ name: d.name, at: Math.floor(st.mtimeMs), size: st.size });
  }
  out.sort((a, b) => b.at - a.at || (a.name < b.name ? 1 : -1));
  return out.slice(0, MAX_VERSIONS);
}

/** Per la sincronizzazione: i file trovati → osservazioni nella forma del contratto. */
function observe(ctx, devices) {
  const keys = devices.map((d) => d.key);
  const { found } = scan(ctx.config.path, keys, ctx.now);
  const out = [];
  for (const d of devices) {
    const f = found.get(_lower(d.key));
    if (f) out.push({ key: d.key, status: f.size > 0 ? 'success' : 'failed', at: f.at, size: f.size });
  }
  return out;
}

/**
 * «Prova»: la cartella si legge? quanti file ci sono, quanti degli apparati osservati si riconoscono, quanto e' recente il piu' nuovo.
 * @returns {{ ok:true, files:number, devices:number, recognized:number, newestAt:number|null } | { ok:false, code:string }}
 */
function probe(dir, devices, now) {
  try {
    const list = Array.isArray(devices) ? devices : [];
    const { files, found } = scan(dir, list.map((d) => d.key), now);
    let newest = null, recognized = 0;
    for (const d of list) { const f = found.get(_lower(d.key)); if (f) { recognized++; if (newest === null || f.at > newest) newest = f.at; } }
    return { ok: true, files, devices: list.length, recognized, newestAt: newest };
  } catch (e) { return { ok: false, code: String((e && e.code) || 'unreadable') }; }
}

/** La fonte, nella forma del contratto (server/device-backup-providers.js). */
const provider = Object.freeze({
  id: 'folder',
  label: { it: 'Cartella', en: 'Folder' },
  tier: 'free',
  methods: ['ansible', 'rancid', 'oxidized', 'git', 'manual'],
  allDevices: true,
  capabilities: { observe: true, list: true },
  observe,
  list,
  test: (ctx) => probe(ctx.config.path, [], ctx.now),
});

module.exports = { provider, scan, probe, fileMatches, keysOf, openRoot, observe, list };

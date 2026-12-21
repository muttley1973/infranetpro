'use strict';
// ============================================================
//  BACKUP E RIPRISTINO dell'installazione — scarico di tutto o a parti, ripristino con anteprima.
//  (Il contenitore del file — gzip, AES-256-GCM, intestazione — sta in server/backup-format.js.)
//
//  Cinque PARTI, ognuna fatta di «radici» (una cartella o un file) che si risolvono dagli STESSI percorsi che usano gli archivi
//  (variabili d'ambiente comprese): cosi' in Docker finisce tutto sul volume senza una seconda lista da tenere allineata.
//
//    projects      i progetti (+ fotografie, storico) e la lista dei tag         «Solo LAN»
//    organization  azienda, sedi, linee WAN, collegamenti, logo                   «Solo WAN»
//    settings      notifiche, scadenze, AI, NetBox, registro delle impostazioni
//    access        utenti e token API
//    library       skin e cataloghi aggiornati dall'app
//
//  Regole:
//   · Le parti con credenziali (projects: community SNMP · settings · access) vogliono una password; senza password si scarica
//     «senza credenziali»: le parti `settings` e `access` non entrano e nei progetti le credenziali sono svuotate (come per chi non e' admin).
//   · `.session-secret` NON entra: firma solo i cookie, e il segreto del secondo fattore sta gia' in users.json. Ripristinarlo non servirebbe
//     (si legge all'avvio) e chi lo leggesse potrebbe falsificare sessioni.
//   · Il ripristino SOVRASCRIVE i file del backup e non cancella mai niente di cio' che il backup non ha; prima di scrivere mette da parte una
//     copia di com'era (cartella dei backup, `before-restore-*`, si tengono le ultime 5). File di una versione piu' NUOVA: rifiutato.
//   · Tutti i nomi dentro il file si controllano PRIMA di scrivere qualsiasi cosa: nessuna voce puo' uscire dalla sua cartella.
// ============================================================
const fs = require('fs');
const path = require('path');
const fmt = require('./backup-format');
const { BackupError } = fmt;

const PARTS = Object.freeze(['projects', 'organization', 'settings', 'access', 'library']);
const CREDENTIAL_PARTS = Object.freeze(['projects', 'settings', 'access']);   // portano segreti (v. testa)
const KEEP_AUTO = 5;
const AUTO_PREFIX = 'before-restore-';
const EXT = '.infranetbak';

// Cio' che e' solo una copia di sicurezza o un file a meta' di scrittura: non si porta (la copia buona e' il file principale).
const SKIP_RE = /(^|\.)(bak|tmp)(\.|-|$)|\.tmp-|\.pre-|\.wave\d|\.dirty\./i;

const _appVersion = () => { try { return require('../package.json').version; } catch (_) { return '0.0.0'; } };

/** Le radici di ogni parte, risolte ADESSO dagli archivi. { part: [{key, dir?|file?}] } */
function roots() {
  const P = require('./projects-store');
  const settings = require('./settings-store');
  return {
    projects: [{ key: 'projects', dir: P.PROJECTS_DIR, filter: true }, { key: 'tags', file: require('./tags-store').TAGS_FILE }],
    organization: [{ key: 'organization', file: require('./organization-store').ORG_FILE }],
    settings: [
      { key: 'settings', file: settings.FILE }, { key: 'settings-log', file: settings.LOG_FILE },
      { key: 'deadlines', file: require('./deadlines-store').FILE }, { key: 'notify', file: require('./notify-queue').FILE },
      { key: 'ai', file: require('./ai-config').CONFIG_FILE }, { key: 'dcim', file: require('./dcim-config').CONFIG_FILE },
    ],
    access: [{ key: 'users', file: require('../auth').USERS_FILE }, { key: 'tokens', file: require('./api-tokens').TOKENS_FILE }],
    library: [{ key: 'skins', dir: require('./skins-store').SKINS_DIR }, { key: 'catalogs', dir: require('./catalog-paths').userDir() }],
  };
}

/** radice → parte */
function _partOfRoot(rootsMap) {
  const m = new Map();
  for (const part of PARTS) for (const r of rootsMap[part]) m.set(r.key, { part, root: r });
  return m;
}

function backupDir() {
  if (process.env.INFRANET_BACKUP_DIR) return path.resolve(process.env.INFRANET_BACKUP_DIR);
  if (process.env.INFRANET_SETTINGS_FILE) return path.join(path.dirname(process.env.INFRANET_SETTINGS_FILE), 'backups');
  return path.join(__dirname, '..', 'data', 'backups');
}

function _walk(dir, rel, out) {
  let names;
  try { names = fs.readdirSync(path.join(dir, rel)); } catch (_) { return; }
  for (const name of names.sort()) {
    if (SKIP_RE.test(name)) continue;
    const r = rel ? rel + '/' + name : name;
    let st;
    try { st = fs.lstatSync(path.join(dir, r)); } catch (_) { continue; }
    if (st.isSymbolicLink()) continue;          // un collegamento non si segue mai: potrebbe portare fuori dalla cartella
    if (st.isDirectory()) _walk(dir, r, out);
    else if (st.isFile()) out.push({ rel: r, size: st.size });
  }
}

/** Il progetto a cui appartiene un file della cartella dei progetti: «12.json», «12.governance.json», «history/12/…» → 12; altro → null. */
function _projectIdOf(rel) {
  const m = /^(\d+)\./.exec(rel) || /^history\/(\d+)(?:\/|$)/.exec(rel);
  return m ? Number(m[1]) : null;
}

/** I file di una radice → [{rel, size, abs}] (con il filtro dei progetti, se c'e'). */
function _filesOf(root, projectIds) {
  const out = [];
  if (root.file) {
    try { const st = fs.statSync(root.file); if (st.isFile()) out.push({ rel: path.basename(root.file), size: st.size, abs: root.file }); } catch (_) { /* non c'e' */ }
    return out;
  }
  const found = [];
  _walk(root.dir, '', found);
  for (const f of found) {
    if (root.filter && projectIds) {
      const id = _projectIdOf(f.rel);
      if (id !== null && !projectIds.has(id)) continue;     // di un progetto che non si e' scelto
    }
    out.push({ ...f, abs: path.join(root.dir, f.rel) });
  }
  return out;
}

/** Cosa c'e' ora, parte per parte: { part:{files, bytes}, projects:[{id,name}] }. Per la scheda (mai il contenuto). */
function describe() {
  const R = roots();
  const parts = {};
  for (const part of PARTS) {
    let files = 0, bytes = 0;
    for (const r of R[part]) for (const f of _filesOf(r)) { files++; bytes += f.size; }
    parts[part] = { files, bytes, credentials: CREDENTIAL_PARTS.includes(part) };
  }
  let projects = [];
  try { projects = require('./projects-store').listProjects().map((p) => ({ id: Number(p.id), name: String(p.name || p.id) })); } catch (_) { /* nessun progetto */ }
  return { app: _appVersion(), parts, projects, dir: backupDir() };
}

function _parseParts(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const parts = PARTS.filter((p) => list.includes(p));
  if (!parts.length) throw new BackupError('no-parts', 'scegli almeno una parte');
  return parts;
}
function _parseIds(raw) {
  if (raw == null) return null;
  const a = (Array.isArray(raw) ? raw : []).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  return new Set(a);
}

/** @param {{parts:string[], projectIds?:number[], password?:string, noCredentials?:boolean, now?:Date}} o → { buffer, name, meta } */
async function create(o) {
  const parts = _parseParts(o.parts);
  const noCreds = !!o.noCredentials;
  const password = o.password ? String(o.password) : '';
  if (noCreds && parts.some((p) => p === 'settings' || p === 'access')) {
    throw new BackupError('credentials-part', 'Impostazioni e Accessi portano credenziali: senza credenziali non si possono includere');
  }
  if (!o._auto && !noCreds && !password && parts.some((p) => CREDENTIAL_PARTS.includes(p))) {
    throw new BackupError('need-password', 'serve una password (o scegli «senza credenziali»)');
  }
  if (password && password.length < fmt.MIN_PASSWORD) throw new BackupError('weak-password', 'la password deve avere almeno ' + fmt.MIN_PASSWORD + ' caratteri');
  const ids = _parseIds(o.projectIds);
  const R = roots();
  const entries = [];
  const counts = {};
  for (const part of PARTS) {
    if (!parts.includes(part)) continue;
    counts[part] = { files: 0, bytes: 0 };
    for (const r of R[part]) {
      for (const f of _filesOf(r, part === 'projects' ? ids : null)) {
        let data;
        try { data = fs.readFileSync(f.abs); } catch (_) { continue; }   // sparito fra l'elenco e la lettura
        if (noCreds && r.key === 'projects' && /^\d+\.json$/.test(f.rel)) data = _redactProject(data);
        entries.push({ name: r.key + '/' + f.rel, data });
        counts[part].files++; counts[part].bytes += data.length;
      }
    }
  }
  if (ids && parts.includes('projects')) counts.projects.selected = ids.size;
  const now = o.now instanceof Date ? o.now : new Date();
  const meta = {
    app: _appVersion(), createdAt: now.toISOString(), parts: counts,
    credentials: !noCreds && parts.some((p) => CREDENTIAL_PARTS.includes(p)),
    credentialsRemoved: noCreds,
  };
  const buffer = await fmt.seal({ entries, meta, password });
  return { buffer, name: 'infranet-backup-' + _stamp(now) + EXT, meta };
}

const _pad = (n) => String(n).padStart(2, '0');
const _stamp = (d) => `${d.getFullYear()}${_pad(d.getMonth() + 1)}${_pad(d.getDate())}-${_pad(d.getHours())}${_pad(d.getMinutes())}${_pad(d.getSeconds())}`;

/** Un progetto senza le credenziali, come lo vede chi non e' admin. Un file che non si legge si porta com'e'. */
function _redactProject(data) {
  let doc;
  try { doc = JSON.parse(data.toString('utf8')); } catch (_) { return data; }
  require('./routes/projects')._redactSnmpSecrets(doc);
  return Buffer.from(JSON.stringify(doc), 'utf8');
}

/** Il nome di una voce → { part, root, rel } o BackupError. Mai fuori dalla radice, mai assoluto. */
function _target(name, map) {
  const i = name.indexOf('/');
  const key = i > 0 ? name.slice(0, i) : '';
  const rel = i > 0 ? name.slice(i + 1) : '';
  const hit = map.get(key);
  if (!hit) throw new BackupError('corrupt', 'voce sconosciuta nel file: ' + name.slice(0, 60));
  if (!rel || rel.includes('\\') || rel.includes('\0') || rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || rel.split('/').some((s) => s === '..' || s === '.' || s === '')) {
    throw new BackupError('corrupt', 'nome di file non ammesso nel backup');
  }
  const r = hit.root;
  if (r.file) {
    if (rel !== path.basename(r.file)) throw new BackupError('corrupt', 'nome di file non ammesso nel backup');
    return { part: hit.part, root: r, rel, abs: r.file };
  }
  const base = path.resolve(r.dir);
  const abs = path.resolve(base, rel);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new BackupError('corrupt', 'nome di file non ammesso nel backup');
  return { part: hit.part, root: r, rel, abs };
}

function _checkVersion(header) {
  if (fmt.cmpVersion(header.app, _appVersion()) > 0) {
    throw new BackupError('too-new', 'il file e\' della versione ' + header.app + ', questa e\' la ' + _appVersion() + ': aggiorna prima il programma');
  }
}

/** Apre il file e dice cosa c'e' e cosa cambierebbe. Non scrive niente. */
async function inspect(buf, password) {
  const { header, entries } = await fmt.open(buf, password);
  _checkVersion(header);
  const map = _partOfRoot(roots());
  const parts = {};
  const projects = [];
  for (const e of entries) {
    const t = _target(e.name, map);
    const p = parts[t.part] || (parts[t.part] = { files: 0, bytes: 0, overwrites: 0 });
    p.files++; p.bytes += e.data.length;
    if (fs.existsSync(t.abs)) p.overwrites++;
    if (t.root.key === 'projects' && /^\d+\.json$/.test(t.rel)) {
      let name = t.rel.replace(/\.json$/, '');
      try { const d = JSON.parse(e.data.toString('utf8')); if (d && d.name) name = String(d.name); } catch (_) { /* nome = id */ }
      projects.push({ id: Number(t.rel.replace(/\.json$/, '')), name, exists: fs.existsSync(t.abs) });
    }
  }
  projects.sort((a, b) => a.id - b.id);
  return {
    app: header.app, createdAt: header.createdAt, encrypted: !!header.encrypted,
    credentials: !!header.credentials, credentialsRemoved: !!header.credentialsRemoved, parts, projects,
  };
}

/** Riscrive i file scelti. Prima mette da parte com'era: se non ci riesce, non scrive niente. */
async function restore(buf, password, o) {
  const { header, entries } = await fmt.open(buf, password);
  _checkVersion(header);
  const R = roots();
  const map = _partOfRoot(R);
  const wanted = _parseParts(o && o.parts);
  const ids = _parseIds(o && o.projectIds);
  // 1) tutti i nomi, PRIMA di toccare qualcosa
  const all = entries.map((e) => ({ e, t: _target(e.name, map) }));
  // 2) la scelta
  const inFile = new Set(all.filter((x) => x.t.root.key === 'projects' && /^\d+\.json$/.test(x.t.rel)).map((x) => Number(x.t.rel.replace(/\.json$/, ''))));
  const allProjects = !ids || [...inFile].every((i) => ids.has(i));
  const chosen = all.filter((x) => {
    if (!wanted.includes(x.t.part)) return false;
    if (x.t.root.key === 'projects' && ids) { const id = _projectIdOf(x.t.rel); return id === null || ids.has(id); }
    if (x.t.root.key === 'tags') return allProjects;      // la lista dei tag e' una sola: si cambia solo se si riprendono tutti i progetti
    return true;
  });
  if (!chosen.length) throw new BackupError('nothing', 'in quel file non c\'e\' niente di quello che hai scelto');
  // 3) la copia di com'e' ora
  let auto;
  try { auto = await _autoCopy(wanted); } catch (e) { throw new BackupError('autocopy-failed', 'non riesco a mettere da parte lo stato attuale: ' + (e && e.message)); }
  // 4) scrittura
  const done = {};
  const P = require('./projects-store');
  for (const { e, t } of chosen) {
    _writeFile(t.abs, e.data, P);
    done[t.part] = (done[t.part] || 0) + 1;
  }
  return { restored: done, autoCopy: auto ? auto.name : null };
}

function _writeFile(abs, data, P) {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = abs + '.tmp-restore-' + process.pid;
  const fd = fs.openSync(tmp, 'w', P.PRIVATE_MODE);
  try { fs.writeSync(fd, data, 0, data.length); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.renameSync(tmp, abs); } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) { /* non c'e' piu' */ }
    throw e;
  }
  P.hardenFile(abs);
}

async function _autoCopy(parts) {
  const dir = backupDir();
  const r = await create({ parts, noCredentials: false, password: '', _auto: true, now: new Date() });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const name = AUTO_PREFIX + r.name.replace(/^infranet-backup-/, '');
  fs.writeFileSync(path.join(dir, name), r.buffer, { mode: 0o600 });
  try {
    const old = fs.readdirSync(dir).filter((n) => n.startsWith(AUTO_PREFIX) && n.endsWith(EXT)).sort();
    for (const n of old.slice(0, Math.max(0, old.length - KEEP_AUTO))) fs.unlinkSync(path.join(dir, n));
  } catch (_) { /* la pulizia non blocca il ripristino */ }
  return { name };
}

module.exports = { PARTS, CREDENTIAL_PARTS, EXT, KEEP_AUTO, AUTO_PREFIX, backupDir, describe, create, inspect, restore, _target, _projectIdOf };

'use strict';
// ============================================================
//  server/device-backup-semaphore.js — la fonte «Ansible (Semaphore)»: lancia il modello di backup su UN apparato e legge l'esito dei lavori.
//
//  Semaphore (https://semaphoreui.com) esegue i playbook Ansible: il modello che salva la configurazione lo scrive e lo possiede l'utente, con le
//  sue credenziali. InfraNet comanda (quale apparato) e controlla (come e' andata); non vede la configurazione e non ha le password degli apparati.
//
//  Sicurezza (tutta decisa prima del codice):
//   • si leggono solo gli STATI dei lavori: l'OUTPUT di un lavoro non si legge mai (potrebbe portare segreti, anche con no_log);
//   • chiamate: solo http/https, nessun reindirizzamento, 10 secondi, risposta al massimo 1 MB; il token sta solo nell'intestazione Authorization e
//     non finisce mai in un messaggio d'errore o nel registro (un errore e' un CODICE: unauthorized, timeout, refused…);
//   • al lavoro passa solo `limit` = il nome dell'apparato nel posto (lib/device-backup.js hostKey: A-Za-z0-9._-): niente altro.
//  Le API di Semaphore documentate (2.16) non elencano gli stati dei lavori: uno sconosciuto vale «in corso» finche' non cambia, mai «riuscito».
// ============================================================
const http = require('http');
const https = require('https');
const B = require('../lib/device-backup');

const TIMEOUT_MS = Math.max(1000, parseInt(process.env.INFRANET_SEMAPHORE_TIMEOUT_MS, 10) || 10000);
const MAX_BYTES = 1048576;
const MAX_LIST = 200;
const KEY_RE = /^[A-Za-z0-9._-]{1,60}$/;

const _err = (code) => Object.assign(new Error(code), { code, infra: true });

function _netCode(e) {
  const c = String((e && e.code) || '');
  if (c === 'ECONNREFUSED') return 'refused';
  if (c === 'ENOTFOUND' || c === 'EAI_AGAIN') return 'dns';
  if (c === 'ETIMEDOUT' || c === 'ESOCKETTIMEDOUT') return 'timeout';
  if (/^(CERT_|DEPTH_ZERO|UNABLE_TO_VERIFY|SELF_SIGNED|ERR_TLS|ERR_SSL)/.test(c)) return 'tls';
  return 'network';
}

/** Una chiamata. → { status, body } (body = JSON se lo e', altrimenti testo); rifiuta con un errore che porta solo un CODICE. */
function request(cfg, method, apiPath, body) {
  return new Promise((resolve, reject) => {
    let u;
    try { u = new URL(String(cfg.url).replace(/\/+$/, '') + apiPath); } catch (_) { return reject(_err('bad-config')); }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(_err('bad-config'));
    const lib = u.protocol === 'https:' ? https : http;
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const headers = { Accept: 'application/json', Authorization: 'Bearer ' + cfg.token };
    if (payload) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = String(payload.length); }
    let done = false;
    const fail = (e) => { if (!done) { done = true; reject(e && e.infra ? e : _err(_netCode(e))); } };
    const req = lib.request(u, { method, headers, timeout: TIMEOUT_MS }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400) { res.resume(); return fail(_err('redirect')); }   // un reindirizzamento porterebbe il token altrove
      const chunks = []; let size = 0;
      res.on('data', (c) => { size += c.length; if (size > MAX_BYTES) { req.destroy(_err('too-large')); return; } chunks.push(c); });
      res.on('error', fail);
      res.on('end', () => {
        if (done) return;
        const text = Buffer.concat(chunks).toString('utf8');
        const st = res.statusCode;
        if (st === 401) return fail(_err('unauthorized'));
        if (st === 403) return fail(_err('forbidden'));
        if (st === 404) return fail(_err('not-found'));
        if (st >= 400) return fail(_err('http-' + st));
        let parsed = null;
        if (text) { try { parsed = JSON.parse(text); } catch (_) { parsed = text; } }
        done = true; resolve({ status: st, body: parsed });
      });
    });
    req.on('timeout', () => req.destroy(_err('timeout')));
    req.on('error', fail);
    if (payload) req.write(payload);
    req.end();
  });
}

const _list = (v) => (Array.isArray(v) ? v.slice(0, MAX_LIST) : []);
const _name = (v) => Array.from(String(v == null ? '' : v), (c) => (c.charCodeAt(0) < 32 ? ' ' : c)).join('').trim().slice(0, 80);   // niente caratteri di controllo in un nome mostrato

/**
 * «Prova»: il server risponde, il token vale, quali progetti e quali modelli ci sono. Mai segreti, mai contenuti.
 * @param {{url:string,token:string}} cfg
 * @param {number} [projectId] se c'e', anche i modelli di quel progetto
 * @returns {Promise<{ok:true, version:string, projects:{id:number,name:string}[], templates:{id:number,name:string}[]}>}
 */
async function probe(cfg, projectId) {
  await request(cfg, 'GET', '/api/ping');
  await request(cfg, 'GET', '/api/user');                      // 401 qui = il token non vale
  let version = '';
  try { const i = await request(cfg, 'GET', '/api/info'); if (i.body && typeof i.body === 'object' && typeof i.body.version === 'string') version = _name(i.body.version).slice(0, 30); } catch (_) { /* facoltativo */ }
  const projects = _list((await request(cfg, 'GET', '/api/projects')).body).filter((p) => p && Number.isInteger(p.id)).map((p) => ({ id: p.id, name: _name(p.name) }));
  let templates = [];
  if (Number.isInteger(projectId) && projectId > 0) {
    const t = await request(cfg, 'GET', '/api/project/' + projectId + '/templates?sort=name&order=asc');
    templates = _list(t.body).filter((x) => x && Number.isInteger(x.id) && (!x.app || x.app === 'ansible')).map((x) => ({ id: x.id, name: _name(x.name) }));
  }
  return { ok: true, version, projects, templates };
}

// ── gli stati dei lavori ──────────────────────────────────────────────
const OK = new Set(['success']);
const BAD = new Set(['error', 'fail', 'failed', 'failure']);
const STOPPED = new Set(['stopped', 'canceled', 'cancelled', 'rejected']);
/** Lo stato di Semaphore → quello del nostro contratto. Uno sconosciuto vale «in corso»: mai «riuscito». */
function mapStatus(s) {
  const v = String(s == null ? '' : s).toLowerCase();
  if (OK.has(v)) return 'success';
  if (BAD.has(v)) return 'failed';
  if (STOPPED.has(v)) return 'unknown';           // fermato a mano: non e' un fallimento del backup, ne' un backup
  return 'running';
}
/** Il momento di un lavoro: la fine, altrimenti l'inizio, altrimenti la creazione. null se non ce n'e' uno leggibile. */
function taskTime(t) {
  for (const k of ['end', 'start', 'created']) {
    const ms = t && t[k] ? Date.parse(t[k]) : NaN;
    if (Number.isFinite(ms) && ms > 0) return ms;
  }
  return null;
}
// Chi e' stato nominato nel lavoro: `params.limit` (lista, Semaphore 2.18: misurato sul 2.18.29) e, per le versioni piu' vecchie, `limit` (testo con le virgole).
const _limits = (t) => {
  const out = new Set();
  const p = t && t.params && typeof t.params === 'object' ? t.params.limit : null;
  for (const x of (Array.isArray(p) ? p : [])) { const k = String(x == null ? '' : x).trim().toLowerCase(); if (k) out.add(k); }
  for (const x of String(t && t.limit == null ? '' : t.limit).split(',')) { const k = x.trim().toLowerCase(); if (k) out.add(k); }
  return [...out];
};

/** Per la lettura: i lavori del modello → per ogni apparato il PIU' RECENTE (id piu' alto). Un lavoro senza `limit` (tutto l'inventario) non si attribuisce a nessuno. */
function newestByDevice(tasks, templateId) {
  const best = new Map();
  for (const t of tasks) {
    if (!t || Number(t.template_id) !== Number(templateId) || !Number.isFinite(Number(t.id))) continue;
    for (const k of _limits(t)) { const cur = best.get(k); if (!cur || Number(t.id) > Number(cur.id)) best.set(k, t); }
  }
  return best;
}

// ── i modelli del progetto (il menu dell'apparato e il controllo «esiste ancora») ───────────────────────────────────
const _tplCache = new Map();
const TPL_TTL_MS = Math.max(0, parseInt(process.env.INFRANET_SEMAPHORE_TEMPLATES_TTL_MS, 10) || 60000);
/** I modelli Ansible del progetto: [{ id, name }], in cache un minuto. Rifiuta con un codice se Semaphore non risponde. */
async function templates(cfg, fresh) {
  const k = cfg.url + '|' + cfg.projectId;
  const c = _tplCache.get(k);
  if (!fresh && c && Date.now() - c.at < TPL_TTL_MS) return c.list;
  const r = await request(cfg, 'GET', '/api/project/' + cfg.projectId + '/templates?sort=name&order=asc');
  const list = _list(r.body).filter((x) => x && Number.isInteger(x.id) && (!x.app || x.app === 'ansible')).map((x) => ({ id: x.id, name: _name(x.name) }));
  _tplCache.set(k, { at: Date.now(), list });
  return list;
}
/** Il modello che vale per questo apparato (la sua scelta, poi la riga per sistema operativo, poi il predefinito): 0 se nessuno. */
const _tid = (cfg, device, kind) => B.templateFor({ backup: device && device.own }, cfg, kind, device && device.os).id;
/** Il modello c'e' ancora in Semaphore? Se no → 'template-gone' (un modello tolto non si sostituisce di nascosto con un altro). */
async function _checkTemplate(cfg, id) {
  const list = await templates(cfg);
  if (!list.some((x) => x.id === id)) throw _err('template-gone');
}

async function observe(ctx, devices) {
  const cfg = ctx.config;
  const tasks = _list0((await request(cfg, 'GET', '/api/project/' + cfg.projectId + '/tasks/last')).body);
  const perTemplate = new Map();                                   // i lavori piu' recenti per apparato, per ogni modello in uso
  const bestFor = (tid) => { if (!perTemplate.has(tid)) perTemplate.set(tid, newestByDevice(tasks, tid)); return perTemplate.get(tid); };
  const out = [];
  for (const d of devices) {
    const tid = _tid(cfg, d, 'backup');
    if (!tid) continue;                                            // nessun modello per questo apparato: non si sa cosa guardare
    const t = bestFor(tid).get(String(d.key).toLowerCase());
    if (!t) continue;
    const status = mapStatus(t.status);
    const at = taskTime(t);
    if ((status === 'success' || status === 'failed') && at === null) { out.push({ key: d.key, status: 'unknown' }); continue; }   // un esito senza ora non dice niente
    out.push({ key: d.key, status, at: at === null ? undefined : at });
  }
  return out;
}
const _list0 = (v) => (Array.isArray(v) ? v : []);

/**
 * Il lavoro lanciato ha DAVVERO i parametri chiesti? (limit = solo quell'apparato; dry_run = solo controllo.) Misurato sul 2.18.29: il limite sta in `params.limit` e
 * `dry_run` in `params.dry_run`; un `dry_run` scritto al livello alto viene scartato. Se la risposta non conferma, il lavoro si FERMA subito: un «a secco» che
 * scrive o un lavoro su tutto l'inventario sarebbero molto peggio di un errore.
 */
async function _launch(cfg, body, key, dryRun) {
  const r = (await request(cfg, 'POST', '/api/project/' + cfg.projectId + '/tasks', body)).body;
  const t = r && typeof r === 'object' ? r : {};
  const lim = _limits(t);
  const limitOk = lim.length > 0 && lim.every((x) => x === String(key).toLowerCase());
  const dryOk = !dryRun || (t.params && t.params.dry_run === true) || t.dry_run === true;
  if (!limitOk || !dryOk) {
    const id = Number(t.id);
    if (Number.isInteger(id) && id > 0) { try { await request(cfg, 'POST', '/api/project/' + cfg.projectId + '/tasks/' + id + '/stop', {}); } catch (_) { /* si e' fatto il possibile */ } }
    throw _err(limitOk ? 'dry-run-not-applied' : 'limit-not-applied');
  }
  return { taskId: Number.isFinite(Number(t.id)) ? Number(t.id) : null };
}

/** Lancia il modello di backup su UN apparato. Passa solo il nome nel posto come limite (in `params.limit` e, per le versioni vecchie, `limit`). → { taskId } */
async function run(ctx, device) {
  const cfg = ctx.config;
  if (!device || !KEY_RE.test(String(device.key))) throw _err('bad-device');
  const key = String(device.key);
  const tid = _tid(cfg, device, 'backup');
  if (!tid) throw _err('no-template');
  await _checkTemplate(cfg, tid);
  return _launch(cfg, { template_id: tid, environment: '{}', limit: key, params: { limit: [key] }, message: 'InfraNet Pro' }, key, false);
}

/**
 * Lancia il modello di RIPRISTINO su UN apparato, con UN file. Passa solo `limit` = il nome nel posto e `backup_file` = il nome della versione
 * (gia' ripulito: A-Za-z0-9._-, scelto fra quelli elencati dal server); `dry_run` = Ansible in modalita' di controllo, non scrive.
 */
async function restore(ctx, device, version, opts) {
  const cfg = ctx.config;
  if (!device || !KEY_RE.test(String(device.key))) throw _err('bad-device');
  const rid = _tid(cfg, device, 'restore');
  if (!rid) throw _err('no-restore-template');
  await _checkTemplate(cfg, rid);
  const name = version && typeof version.name === 'string' ? version.name : '';
  if (!/^[A-Za-z0-9._-]{1,120}$/.test(name)) throw _err('bad-version');
  const key = String(device.key), dry = !!(opts && opts.dryRun);
  const params = { limit: [key] }; if (dry) params.dry_run = true;
  const body = { template_id: rid, environment: JSON.stringify({ backup_file: name }), limit: key, params, message: 'InfraNet Pro' };
  if (dry) body.dry_run = true;
  return _launch(cfg, body, key, dry);
}

/** Come sta andando UN lavoro (lanciato da noi): solo lo stato e il momento, mai l'output. */
async function status(ctx, taskId) {
  const id = Number(taskId);
  if (!Number.isInteger(id) || id <= 0) throw _err('bad-task');
  const t = (await request(ctx.config, 'GET', '/api/project/' + ctx.config.projectId + '/tasks/' + id)).body;
  if (!t || typeof t !== 'object') return { status: 'unknown' };
  const st = mapStatus(t.status), at = taskTime(t);
  return (st === 'success' || st === 'failed') && at === null ? { status: 'unknown' } : { status: st, at: at === null ? undefined : at };
}

const provider = Object.freeze({
  id: 'semaphore',
  label: 'Ansible (Semaphore)',
  tier: 'free',
  methods: ['ansible'],
  capabilities: { observe: true, run: true, restore: true },
  observe,
  run,
  restore,
  status,
  templates,
  test: (ctx) => probe(ctx.config, ctx.config.projectId),
});

function _resetCache() { _tplCache.clear(); }

module.exports = { provider, request, probe, observe, run, restore, status, templates, _resetCache, mapStatus, taskTime, newestByDevice, KEY_RE };

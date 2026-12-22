#!/usr/bin/env node
'use strict';
// ============================================================
//  tools/semaphore-check.js — controlla UN Semaphore VERO e scrive un rapporto di cio' che l'API risponde davvero.
//
//  Perche': la documentazione che abbiamo (api-docs.yml, versione 2.16) non elenca gli stati dei lavori, non dice se hanno `start`/`end`, e non e' chiaro se i
//  percorsi vogliono la barra finale. La fonte «Ansible (Semaphore)» (server/device-backup-semaphore.js) si basa su queste cose: qui si MISURANO.
//  NON fa parte della suite: parla con un server vero. Lo lanci TU, nel tuo terminale: il token lo scrivi qui (non compare mai) e non passa da nessun altro.
//
//    node tools/semaphore-check.js                        solo LETTURE: ping, utente, progetti, modelli, ultimi lavori, stati e campi di tempo visti
//    node tools/semaphore-check.js --run-backup=NOME      in piu' LANCIA il modello di backup su UN apparato (NOME = il suo nome in Semaphore) e lo segue
//    node tools/semaphore-check.js --dry-restore=NOME:FILE   in piu' lancia il modello di RIPRISTINO in modalita' di CONTROLLO («a secco», non scrive) con quel file
//    opzioni:  --folder=PERCORSO   dopo un backup, guarda se il file nuovo compare in quella cartella e quando
//              --out=FILE          dove scrivere il rapporto (predefinito: semaphore-check-report.json)
//    ambiente (facoltativo, per non digitare): SEMAPHORE_URL, SEMAPHORE_TOKEN, SEMAPHORE_PROJECT, SEMAPHORE_TEMPLATE, SEMAPHORE_RESTORE_TEMPLATE
//
//  Il RIPRISTINO VERO non esiste in questo strumento. Il rapporto non contiene il token, ne' l'indirizzo, ne' il testo dei lavori: solo nomi di campi, stati, orari e conteggi.
// ============================================================
const fs = require('fs');
const path = require('path');
const readline = require('readline');
const S = require('../server/device-backup-semaphore');
const F = require('../server/device-backup-folder');

const args = Object.fromEntries(process.argv.slice(2).map((a) => { const m = /^--([a-z-]+)(?:=(.*))?$/.exec(a); return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true]; }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const POLL_MS = Math.max(50, parseInt(process.env.SEMAPHORE_CHECK_POLL_MS, 10) || 3000);

// ── domande al terminale (il token senza eco) ─────────────────────────────────────────
let _lines = null;
function ask(question, hidden) {
  if (!process.stdin.isTTY) {                                    // da un file/pipe (i test): una riga per domanda
    if (_lines === null) _lines = fs.readFileSync(0, 'utf8').split(/\r?\n/);
    process.stdout.write(question + '\n');
    return Promise.resolve((_lines.shift() || '').trim());
  }
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    let muted = false;
    rl._writeToOutput = (s) => { if (!muted) rl.output.write(s); };
    rl.question(question, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(a.trim()); });
    muted = !!hidden;
  });
}

const report = { when: new Date().toISOString(), node: process.version, steps: [], notes: [] };
const step = (name, outcome, extra) => { report.steps.push(Object.assign({ name, outcome }, extra || {})); console.log((outcome === 'ok' ? '  ✔ ' : '  ✖ ') + name + (outcome === 'ok' ? '' : ' → ' + outcome)); };
const code = (e) => String((e && e.code) || 'error');
const shape = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).sort() : null);
const timeSample = (v) => (typeof v === 'string' ? v.replace(/\d/g, 'N') : v === null ? null : typeof v);

async function tryGet(cfg, p) { try { const r = await S.request(cfg, 'GET', p); return { outcome: 'ok', body: r.body }; } catch (e) { return { outcome: code(e) }; } }

async function main() {
  console.log('Controllo di un Semaphore. Solo letture, salvo le opzioni --run-backup e --dry-restore che hai scritto tu.\n');
  const url = (process.env.SEMAPHORE_URL || await ask('Indirizzo di Semaphore (per esempio http://192.168.1.20:3000): ', false)).replace(/\/+$/, '');
  const token = process.env.SEMAPHORE_TOKEN || await ask('Token API (non si vede mentre lo scrivi): ', true);
  if (!/^https?:\/\//i.test(url) || !token) { console.error('Servono un indirizzo http(s) e il token.'); process.exit(2); }
  const cfg = { url, token, projectId: 0, templateId: 0, restoreTemplateId: 0 };

  // 1 · raggiungibile, token, versione
  console.log('\n1 · Accesso');
  const ping = await tryGet(cfg, '/api/ping'); step('GET /api/ping', ping.outcome, { answer: typeof ping.body === 'string' ? ping.body.slice(0, 20) : undefined });
  const user = await tryGet(cfg, '/api/user'); step('GET /api/user (token valido, senza barra finale)', user.outcome, { keys: shape(user.body) });
  const userSlash = await tryGet(cfg, '/api/user/'); step('GET /api/user/ (con barra finale)', userSlash.outcome);
  if (user.outcome !== 'ok' && userSlash.outcome !== 'ok') { console.log('\nIl token non vale (o l\'indirizzo e\' sbagliato): mi fermo qui.'); report.notes.push('accesso non riuscito'); return finish(); }
  const info = await tryGet(cfg, '/api/info'); step('GET /api/info (versione)', info.outcome, { version: info.body && info.body.version, keys: shape(info.body) });
  report.semaphoreVersion = info.body && info.body.version ? String(info.body.version).slice(0, 30) : null;
  report.user = { admin: !!(user.body && user.body.admin) };
  if (user.body && user.body.admin) report.notes.push('l\'utente del token e\' amministratore: meglio un utente con il solo ruolo Task Runner');

  // 2 · progetti e modelli
  console.log('\n2 · Progetti e modelli');
  const pr = await tryGet(cfg, '/api/projects'); step('GET /api/projects', pr.outcome, { keys: shape((pr.body || [])[0]) });
  const prSlash = await tryGet(cfg, '/api/projects/'); step('GET /api/projects/ (con barra)', prSlash.outcome);
  const projects = Array.isArray(pr.body) ? pr.body.filter((p) => p && Number.isInteger(p.id)) : [];
  report.projects = projects.map((p) => ({ id: p.id, name: String(p.name).slice(0, 60) }));
  if (!projects.length) { console.log('Nessun progetto visibile con questo token.'); return finish(); }
  let pid = Number(process.env.SEMAPHORE_PROJECT) || 0;
  if (!pid) {
    projects.forEach((p, i) => console.log('   ' + (i + 1) + ') ' + p.name + '  (id ' + p.id + ')'));
    const n = Number(await ask('Quale progetto (numero)? ', false));
    pid = (projects[n - 1] || projects[0]).id;
  }
  cfg.projectId = pid; report.project = pid;
  const tp = await tryGet(cfg, '/api/project/' + pid + '/templates?sort=name&order=asc'); step('GET /api/project/N/templates', tp.outcome, { keys: shape((tp.body || [])[0]) });
  const templates = Array.isArray(tp.body) ? tp.body.filter((t) => t && Number.isInteger(t.id)) : [];
  report.templates = templates.map((t) => ({ id: t.id, name: String(t.name).slice(0, 60), app: t.app || null, hasLimitField: Object.prototype.hasOwnProperty.call(t, 'limit') }));
  const pick = async (label, envName) => {
    const e = Number(process.env[envName]) || 0;
    if (e) return e;
    templates.forEach((t, i) => console.log('   ' + (i + 1) + ') ' + t.name + '  (id ' + t.id + (t.app ? ', ' + t.app : '') + ')'));
    const n = Number(await ask(label + ' (numero, vuoto = nessuno)? ', false));
    return n ? (templates[n - 1] || {}).id || 0 : 0;
  };
  cfg.templateId = await pick('Modello che SALVA la configurazione', 'SEMAPHORE_TEMPLATE');
  if (args['dry-restore']) cfg.restoreTemplateId = await pick('Modello di RIPRISTINO', 'SEMAPHORE_RESTORE_TEMPLATE');
  report.template = cfg.templateId; report.restoreTemplate = cfg.restoreTemplateId;

  // 3 · i lavori: stati, campi, tempi
  console.log('\n3 · Ultimi lavori');
  const tl = await tryGet(cfg, '/api/project/' + pid + '/tasks/last'); step('GET /api/project/N/tasks/last', tl.outcome);
  const tasks = Array.isArray(tl.body) ? tl.body.filter((t) => t && typeof t === 'object') : [];
  const statuses = {}, keys = new Set(), timeFields = { created: 0, start: 0, end: 0 }, limits = { distinct: new Set(), empty: 0 };
  for (const t of tasks) {
    statuses[t.status] = (statuses[t.status] || 0) + 1;
    Object.keys(t).forEach((k) => keys.add(k));
    for (const k of Object.keys(timeFields)) if (t[k]) timeFields[k]++;
    const lm = [...(Array.isArray(t.params && t.params.limit) ? t.params.limit : []), ...String(t.limit || '').split(',')].map((x) => String(x).trim().toLowerCase()).filter(Boolean);   // 2.18: params.limit (lista); prima: limit (testo)
    if (lm.length) lm.forEach((x) => limits.distinct.add(x)); else limits.empty++;
  }
  report.tasks = {
    count: tasks.length, statuses, keys: [...keys].sort(), timeFields, paramsSeen: tasks.filter((t) => t.params).length, limits: { distinct: limits.distinct.size, empty: limits.empty, withComma: [...limits.distinct].filter((l) => l.includes(',')).length },
    samples: tasks.slice(0, 6).map((t) => ({ id: t.id, template_id: t.template_id, status: t.status, limitIsSet: !!(t.limit || (t.params && t.params.limit && t.params.limit.length)), created: timeSample(t.created), start: timeSample(t.start), end: timeSample(t.end), dry_run: t.dry_run })),
  };
  console.log('   lavori: ' + tasks.length + ' · stati visti: ' + (Object.keys(statuses).join(', ') || '—') + ' · con end: ' + timeFields.end + ' · con start: ' + timeFields.start);
  const unknown = Object.keys(statuses).filter((s) => !['success', 'error', 'waiting', 'starting', 'running', 'stopping', 'stopped', 'confirmed', 'rejected', 'waiting_confirmation'].includes(String(s)));
  if (unknown.length) report.notes.push('stati che il lettore non conosce (valgono «in corso»): ' + unknown.join(', '));
  if (cfg.templateId) {
    const devices = [...limits.distinct].filter((l) => /^[a-z0-9._-]{1,60}$/i.test(l) && !l.includes(',')).map((key) => ({ key }));
    try {
      const out = await S.observe({ config: cfg, now: Date.now() }, devices);
      report.observeSelectedTemplate = out.map((o) => ({ status: o.status, hasTime: o.at !== undefined }));
      console.log('   la fonte, letti i lavori del modello scelto: ' + out.length + ' apparati con un esito (' + [...new Set(out.map((o) => o.status))].join(', ') + ')');
      step('lettura della fonte sul modello scelto', 'ok');
    } catch (e) { step('lettura della fonte sul modello scelto', code(e)); }
  }

  // 4 · (solo se richiesto) un lancio vero e seguito
  if (args['run-backup'] && args['run-backup'] !== true) {
    if (!cfg.templateId) { console.log('--run-backup: serve il modello di backup.'); }
    else {
      const key = String(args['run-backup']);
      console.log('\n4 · Lancio del backup su UN apparato: «' + key + '» (lo hai chiesto tu con --run-backup)');
      await followRun(cfg, key, (c, d) => S.run({ config: c, now: Date.now() }, d), args.folder);
    }
  }
  if (args['dry-restore'] && args['dry-restore'] !== true) {
    const m = /^([^:]+):(.+)$/.exec(String(args['dry-restore']));
    if (!m || !cfg.restoreTemplateId) console.log('--dry-restore=NOME:FILE e il modello di ripristino sono necessari.');
    else {
      console.log('\n5 · Ripristino A SECCO (modalita\' di controllo, non scrive) su «' + m[1] + '» col file «' + m[2] + '» (lo hai chiesto tu con --dry-restore)');
      await followRun(cfg, m[1], (c, d) => S.restore({ config: c, now: Date.now() }, d, { name: m[2] }, { dryRun: true }), null, 'dryRestore');
    }
  }
  finish();
}

/** Lancia UN lavoro e lo segue: registra OGNI stato grezzo visto, i campi di tempo e (se c'e' la cartella) quando compare il file. */
async function followRun(cfg, key, launch, folder, label) {
  const tag = label || 'run';
  const rec = { device: '(nome dato da te)', launched: false, rawStatuses: [], mapped: [], times: {}, taskKeys: null, ms: 0 };
  report[tag] = rec;
  let before = null;
  if (folder) { try { before = F.list({ config: { path: folder }, now: Date.now() }, { key }); } catch (e) { rec.folderError = code(e); } }
  const t0 = Date.now();
  let out;
  try { out = await launch(cfg, { key, projectId: 0, nodeId: 'check', name: key }); rec.launched = true; step('lancio', 'ok', { taskId: out.taskId }); }
  catch (e) { step('lancio', code(e)); return; }
  const until = Date.now() + 5 * 60000;
  let last = null;
  while (Date.now() < until) {
    let raw = null;
    try { raw = (await S.request(cfg, 'GET', '/api/project/' + cfg.projectId + '/tasks/' + out.taskId)).body; } catch (e) { rec.pollError = code(e); }
    if (raw && typeof raw === 'object') {
      rec.taskKeys = shape(raw);
      if (raw.status !== last) { rec.rawStatuses.push({ status: raw.status, afterMs: Date.now() - t0 }); last = raw.status; console.log('   stato: ' + raw.status + '  (+' + Math.round((Date.now() - t0) / 1000) + ' s)'); }
      rec.times = { created: timeSample(raw.created), start: timeSample(raw.start), end: timeSample(raw.end) };
      rec.mapped.push(S.mapStatus(raw.status));
      if (S.mapStatus(raw.status) !== 'running') { rec.final = { status: raw.status, mapped: S.mapStatus(raw.status), end: raw.end || null, hasEnd: !!raw.end, hasStart: !!raw.start }; rec.endMs = raw.end ? Date.parse(raw.end) : null; break; }
    }
    await sleep(POLL_MS);
  }
  rec.ms = Date.now() - t0;
  rec.mapped = [...new Set(rec.mapped)];
  if (!rec.final) { step('esito', 'non finito entro 5 minuti'); return; }
  step('esito', 'ok', { raw: rec.final.status, mapped: rec.final.mapped });
  try { const s = await S.status({ config: cfg, now: Date.now() }, out.taskId); rec.productStatus = { status: s.status, hasTime: s.at !== undefined }; } catch (e) { rec.productStatusError = code(e); }
  if (folder && before) {
    await sleep(2000);
    try {
      const after = F.list({ config: { path: folder }, now: Date.now() }, { key });
      const fresh = after.filter((v) => !before.some((b) => b.name === v.name));
      rec.folder = { before: before.length, after: after.length, newFiles: fresh.length, newestAgeVsEndMs: fresh[0] && rec.endMs ? fresh[0].at - rec.endMs : null };
      console.log('   cartella: file nuovi ' + fresh.length + (rec.folder.newestAgeVsEndMs !== null ? ' · il piu\' recente e\' di ' + Math.round(rec.folder.newestAgeVsEndMs / 1000) + ' s rispetto alla fine del lavoro' : ''));
    } catch (e) { rec.folderError = code(e); }
  }
}

function finish() {
  const out = path.resolve(typeof args.out === 'string' ? args.out : 'semaphore-check-report.json');
  fs.writeFileSync(out, JSON.stringify(report, null, 2));
  console.log('\nRapporto scritto in ' + out + '\n(non contiene il token, ne\' l\'indirizzo, ne\' il testo dei lavori: puoi leggerlo e mandarmelo).');
}

main().catch((e) => { console.error('Errore imprevisto: ' + code(e)); report.notes.push('errore imprevisto: ' + code(e)); try { finish(); } catch (_) { /* niente */ } process.exit(1); });

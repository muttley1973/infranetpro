'use strict';
// Il RIPRISTINO di un apparato: i freni li fa rispettare il SERVER (contro un Semaphore FINTO e una cartella vera di prova: nessuna rete vera, nessun apparato).
//  ① la versione e' una di quelle ELENCATE dalla cartella; mai testo libero; ② prima una prova a secco riuscita, sullo stesso file, e vale per UN ripristino;
//  ③ la conferma e' l'id dell'apparato scelto; ④ il backup di sicurezza deve riuscire E il file nuovo deve comparire: se no il ripristino non parte;
//  ⑤ «era una prova» scrive la prova MISURATA solo se riesce; ⑥ un ripristino alla volta per apparato, e uno ogni tanto; ⑦ solo l'amministratore.
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-rst-'));
process.env.INFRANET_SETTINGS_FILE = path.join(TMP, 'settings.json');
process.env.INFRANET_SETTINGS_LOG_FILE = path.join(TMP, 'settings-log.json');
process.env.INFRANET_PROJECTS_DIR = path.join(TMP, 'projects');
process.env.INFRANET_BACKUP_RUNS_FILE = path.join(TMP, 'runs.json');
process.env.INFRANET_BACKUP_RESTORE_POLL_MS = '25';
process.env.INFRANET_BACKUP_RESTORE_FILE_MS = '300';
process.env.INFRANET_BACKUP_RESTORE_GAP_MS = '60000';
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR, { recursive: true });
const FOLDER = path.join(TMP, 'backup-rete'); fs.mkdirSync(FOLDER);
const NODES = [
  { id: 'a', name: 'aruba-lab', type: 'switch', backup: { method: 'ansible' } },
  { id: 'b', name: 'core-sw-1', type: 'switch', backup: { method: 'ansible' } },
  { id: 'c', name: 'man-sw', type: 'switch', backup: { method: 'manual' } },
  { id: 'd', name: 'sw con spazi', type: 'switch', backup: { method: 'ansible' } },
  { id: 'e', name: 'edge-1', type: 'switch', backup: { method: 'ansible' } },
];
fs.writeFileSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'), JSON.stringify({ id: 1, name: 'P', state: { nodes: NODES } }));

const express = require('express');
const providers = require('../server/device-backup-providers');
const setup = require('../server/device-backup-setup');
const settings = require('../server/settings-store');
const dstore = require('../server/device-backup-store');
const restore = require('../server/device-backup-restore');
const { startFakeSemaphore } = require('./fixtures/fake-semaphore');
const TOKEN = 'tok-ripristino';
let fake, server, base, role = 'admin';
const behave = { dry: 'success', backup: 'success', restore: 'success', writeFile: true };

const day = (n) => Date.now() - n * 86400000;
const put = (name, daysAgo, content = 'configurazione') => { const f = path.join(FOLDER, name); fs.writeFileSync(f, content); const t = new Date(day(daysAgo)); fs.utimesSync(f, t, t); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v) return v; if (Date.now() > end) throw new Error('until: scaduto'); await wait(20); } }

before(async () => {
  fake = await startFakeSemaphore({ token: TOKEN, templates: { 1: [{ id: 4, name: 'Backup', app: 'ansible' }, { id: 6, name: 'Ripristino', app: 'ansible' }] } });
  fake.onLaunch = (task, j) => {
    const dev = String(j.limit);
    const outcome = task.template_id === 4 ? behave.backup : (j.dry_run ? behave.dry : behave.restore);
    setTimeout(() => {
      task.status = outcome === 'success' ? 'success' : 'error'; task.end = new Date().toISOString();
      if (task.template_id === 4 && outcome === 'success' && behave.writeFile) { fs.writeFileSync(path.join(FOLDER, dev + '_2026-12-22_' + task.id + '.cfg'), 'x'.repeat(100)); }
    }, 80);
  };
  providers._reset(); setup._reset(); setup.init();
  settings.setDeviceBackupSemaphore({ url: fake.url, token: TOKEN, projectId: 1, templateId: 4, restoreTemplateId: 6 }, 'test');
  settings.setDeviceBackupFolder({ path: FOLDER }, 'test');
  settings.setDeviceBackupRestore({ enabled: true }, 'test');   // spento di serie: i test del ripristino lo accendono (v. «SPENTO DI SERIE» sotto)
  const app = express();
  app.use((req, _res, next) => { req.session = { user: { id: 1, username: 'amministra', role } }; next(); });
  app.use(require('../server/routes/device-backup'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { try { server.close(); await fake.close(); } catch (_) { /* gia' chiusi */ } try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* temp */ } });
beforeEach(() => {
  restore._reset(); Object.assign(behave, { dry: 'success', backup: 'success', restore: 'success', writeFile: true });
  fake.tasks.length = 0; fake.launched.length = 0; fake.requests.length = 0;
  for (const f of fs.readdirSync(FOLDER)) fs.rmSync(path.join(FOLDER, f));
  put('aruba-lab_2026-12-21_0300.cfg', 1); put('aruba-lab_2026-12-14_0300.cfg', 8); put('core-sw-1_2026-12-20.cfg', 2); put('aruba-lab-2_2026-12-21.cfg', 1);
  try { fs.rmSync(dstore.FILE); fs.rmSync(dstore.FILE + '.bak'); } catch (_) { /* niente */ }
});

const j = (method, url, body) => fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const R = (p) => '/api/projects/1/device-backup/restore/' + p;
const FILE = 'aruba-lab_2026-12-21_0300.cfg';
const dryOk = async (node = 'a', file = FILE) => { const r = await j('POST', R('dry'), { node, file }); assert.equal(r.status, 200, JSON.stringify(r.body)); await until(async () => (await j('GET', R('jobs/' + r.body.job.id))).body.job.state !== 'running'); return r.body.job.id; };
const finish = async (id) => until(async () => { const x = (await j('GET', R('jobs/' + id))).body.job; return x.state !== 'running' ? x : null; });

test('le versioni: solo i file di QUELL\'apparato, dal piu\' recente; un nome piu\' lungo non e\' un\'altra versione', async () => {
  const r = await j('GET', R('versions?node=a'));
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.versions.map((v) => v.name), [FILE, 'aruba-lab_2026-12-14_0300.cfg']);
  assert.ok(r.body.versions.every((v) => v.size > 0 && v.at > 0));
});

test('senza modello di ripristino o con un apparato che non e\' suo, niente', async () => {
  assert.equal((await j('GET', R('versions?node=c'))).body.code, 'no-restore', 'il metodo e\' Manuale');
  assert.equal((await j('GET', R('versions?node=d'))).body.code, 'no-name', 'un nome con spazi non va allo strumento');
  assert.equal((await j('GET', R('versions?node=zzz'))).status, 404);
  settings.setDeviceBackupSemaphore({ restoreTemplateId: 0 }, 'test');
  try { assert.equal((await j('GET', R('versions?node=a'))).body.code, 'no-restore'); } finally { settings.setDeviceBackupSemaphore({ restoreTemplateId: 6 }, 'test'); }
});

test('① la versione dev\'essere una di quelle elencate: mai testo libero', async () => {
  for (const file of ['../../etc/passwd', 'core-sw-1_2026-12-20.cfg', 'aruba-lab-2_2026-12-21.cfg', 'non-esiste.cfg', '', 'a b.cfg', 'x;y']) {
    const r = await j('POST', R('dry'), { node: 'a', file });
    assert.deepEqual([r.status, r.body.code], [400, 'no-version'], JSON.stringify(file));
  }
  assert.equal(fake.launched.length, 0, 'nessun lavoro e\' partito');
});

test('② il ripristino vero chiede una prova a secco riuscita, sullo stesso file; vale per UNO solo', async () => {
  let r = await j('POST', R('start'), { node: 'a', file: FILE, confirm: 'a' });
  assert.deepEqual([r.status, r.body.code], [409, 'dry-required']);
  assert.equal(fake.launched.length, 0);
  // una prova a secco su un altro file non vale
  await dryOk('a', 'aruba-lab_2026-12-14_0300.cfg');
  r = await j('POST', R('start'), { node: 'a', file: FILE, confirm: 'a' });
  assert.equal(r.body.code, 'dry-required');
  // una prova che NON riesce non vale
  behave.dry = 'error';
  const id = await dryOk('a', FILE);
  assert.equal((await j('GET', R('jobs/' + id))).body.job.code, 'dry-failed');
  assert.equal((await j('POST', R('start'), { node: 'a', file: FILE, confirm: 'a' })).body.code, 'dry-required');
  // riuscita: il ripristino parte, e poi la prova e' consumata
  behave.dry = 'success'; await dryOk('a', FILE);
  const go = await j('POST', R('start'), { node: 'a', file: FILE, confirm: 'a' });
  assert.equal(go.status, 200, JSON.stringify(go.body));
  await finish(go.body.job.id);
  assert.equal((await j('POST', R('start'), { node: 'a', file: FILE, confirm: 'a' })).body.code, 'dry-required', 'una prova per un ripristino');
});

test('③ la conferma e\' l\'apparato giusto: un altro del menu non basta', async () => {
  await dryOk('a');
  for (const confirm of ['b', 'e', '', 'A', 'aruba-lab']) {
    const r = await j('POST', R('start'), { node: 'a', file: FILE, confirm });
    assert.deepEqual([r.status, r.body.code], [400, 'confirm-mismatch'], JSON.stringify(confirm));
  }
  assert.ok(!fake.launched.some((x) => !x.dry_run && x.template_id === 6), 'nessun ripristino vero');
});

test('④⑤ il giro intero: prova a secco → backup di sicurezza → ripristino, e la prova misurata', async () => {
  await dryOk('a');
  const go = await j('POST', R('start'), { node: 'a', file: FILE, confirm: 'a', isTest: true });
  const job = await finish(go.body.job.id);
  assert.deepEqual([job.state, job.phase, job.safety, job.step, job.code], ['success', 'done', 'success', 'success', null]);
  assert.deepEqual(fake.launched.map((x) => [x.template_id, !!x.dry_run, x.limit]), [[6, true, 'aruba-lab'], [4, false, 'aruba-lab'], [6, false, 'aruba-lab']], 'a secco, poi la sicurezza, poi il ripristino');
  assert.deepEqual(JSON.parse(fake.launched[2].environment), { backup_file: FILE }, 'allo strumento va solo il nome del file');
  assert.equal(Object.keys(fake.launched[2]).sort().join(), 'environment,limit,message,params,template_id', 'un ripristino vero non porta dry_run');
  assert.deepEqual(fake.launched[2].params, { limit: ['aruba-lab'] });
  assert.deepEqual(fake.launched[0].params, { limit: ['aruba-lab'], dry_run: true }, 'a secco: params.dry_run (un dry_run al livello alto Semaphore 2.18 lo scarta)');
  const t = dstore.readTests(1);
  assert.equal(t.a.file, FILE); assert.ok(Math.abs(Date.parse(t.a.at) - Date.now()) < 5000);
  assert.deepEqual(dstore.readProject(1), {}, 'una prova di ripristino non e\' un backup');
});

test('⑤ senza «era una prova» non si scrive niente; se non riesce nemmeno con «era una prova»', async () => {
  await dryOk('a');
  const ok = await j('POST', R('start'), { node: 'a', file: FILE, confirm: 'a' });
  assert.equal((await finish(ok.body.job.id)).state, 'success');
  assert.deepEqual(dstore.readTests(1), {}, 'non e\' stata dichiarata una prova');
  restore._reset();
  behave.restore = 'error'; await dryOk('b', 'core-sw-1_2026-12-20.cfg');
  const bad = await j('POST', R('start'), { node: 'b', file: 'core-sw-1_2026-12-20.cfg', confirm: 'b', isTest: true });
  const job = await finish(bad.body.job.id);
  assert.deepEqual([job.state, job.code, job.step], ['failed', 'restore-failed', 'failed']);
  assert.deepEqual(dstore.readTests(1), {}, 'una prova che non riesce non e\' una prova');
});

test('④ il backup di sicurezza non riesce: il ripristino NON parte', async () => {
  await dryOk('a');
  behave.backup = 'error';
  const go = await j('POST', R('start'), { node: 'a', file: FILE, confirm: 'a', isTest: true });
  const job = await finish(go.body.job.id);
  assert.deepEqual([job.state, job.code, job.safety, job.phase], ['failed', 'safety-failed', 'failed', 'done']);
  assert.deepEqual(fake.launched.filter((x) => x.template_id === 6 && !x.dry_run), [], 'nessun ripristino vero');
  assert.deepEqual(dstore.readTests(1), {});
});

test('④ il backup di sicurezza «riuscito» ma il file nuovo non compare nella cartella: il ripristino NON parte', async () => {
  await dryOk('a');
  behave.writeFile = false;
  const go = await j('POST', R('start'), { node: 'a', file: FILE, confirm: 'a' });
  const job = await finish(go.body.job.id);
  assert.deepEqual([job.state, job.code, job.safety], ['failed', 'safety-no-file', 'failed']);
  assert.deepEqual(fake.launched.filter((x) => x.template_id === 6 && !x.dry_run), []);
});

test('⑥ uno alla volta per apparato, e non due di fila', async () => {
  await dryOk('a'); await dryOk('b', 'core-sw-1_2026-12-20.cfg');
  const first = await j('POST', R('start'), { node: 'a', file: FILE, confirm: 'a' });
  assert.equal(first.status, 200);
  const dup = await j('POST', R('dry'), { node: 'a', file: FILE });
  assert.deepEqual([dup.status, dup.body.code], [429, 'busy'], 'finche\' gira non se ne lancia un altro');
  await finish(first.body.job.id);
  await dryOk('a');
  const again = await j('POST', R('start'), { node: 'a', file: FILE, confirm: 'a' });
  assert.deepEqual([again.status, again.body.code], [429, 'too-soon'], 'il secondo ripristino sullo stesso apparato aspetta');
  const other = await j('POST', R('start'), { node: 'b', file: 'core-sw-1_2026-12-20.cfg', confirm: 'b' });
  assert.equal(other.status, 200, 'un altro apparato va');
  await finish(other.body.job.id);
});

test('⑦ solo l\'amministratore: chi non lo e\' non elenca, non prova, non ripristina', async () => {
  role = 'viewer';
  try {
    for (const [m, u, b] of [['GET', R('versions?node=a')], ['POST', R('dry'), { node: 'a', file: FILE }], ['POST', R('start'), { node: 'a', file: FILE, confirm: 'a' }], ['GET', R('jobs/x')]]) {
      const r = await j(m, u, b); assert.ok(r.status === 401 || r.status === 403, m + ' ' + u + ' → ' + r.status);
    }
    role = 'technician';
    assert.ok([401, 403].includes((await j('POST', R('start'), { node: 'a', file: FILE, confirm: 'a' })).status), 'nemmeno il tecnico');
  } finally { role = 'admin'; }
  assert.equal(fake.launched.length, 0);
});

test('SPENTO DI SERIE: senza l\'interruttore nessuna rotta di ripristino parte e nessun apparato mostra «Ripristina…»; acceso torna tutto', async () => {
  assert.equal(settings.getDeviceBackupRestoreEnabled(), true, 'nel setup dei test è acceso');
  settings.setDeviceBackupRestore({ enabled: false }, 'test');
  try {
    const launchedBefore = fake.launched.length;
    for (const [m, u, b] of [['GET', R('versions?node=a')], ['POST', R('dry'), { node: 'a', file: FILE }], ['POST', R('start'), { node: 'a', file: FILE, confirm: 'a' }]]) {
      const r = await j(m, u, b);
      assert.equal(r.status, 409, m + ' ' + u);
      assert.equal(r.body.code, 'restore-off', m + ' ' + u);
    }
    assert.equal(fake.launched.length, launchedBefore, 'spento: Semaphore non riceve niente');
    assert.deepEqual((await j('GET', '/api/device-backup/observations?project=1')).body.restoreMethods, [], 'nessun apparato mostra «Ripristina…»');
  } finally { settings.setDeviceBackupRestore({ enabled: true }, 'test'); }
  assert.deepEqual((await j('GET', '/api/device-backup/observations?project=1')).body.restoreMethods, ['ansible'], 'acceso: torna');
  assert.equal((await j('GET', R('versions?node=a'))).status, 200);
});

test('l\'interruttore: solo un vero/falso, e il registro dice chi l\'ha girato senza altro', () => {
  assert.deepEqual(settings.setDeviceBackupRestore({ enabled: 'si' }, 'test'), { error: 'enabled' });
  assert.deepEqual(settings.setDeviceBackupRestore({}, 'test'), { error: 'enabled' });
  assert.deepEqual(settings.setDeviceBackupRestore({ enabled: false }, 'test'), { settings: { restore: { enabled: false } }, changed: true });
  assert.deepEqual(settings.setDeviceBackupRestore({ enabled: false }, 'test'), { settings: { restore: { enabled: false } }, changed: false }, 'lo stesso valore non è un cambio');
  settings.setDeviceBackupRestore({ enabled: true }, 'test');
  const ev = settings.getLog().filter((e) => /^deviceBackup\.restore\.(on|off)$/.test(e.what));
  assert.ok(ev.length >= 2 && ev.every((e) => e.by === 'test' && JSON.stringify(e.fields) === '["enabled"]'), 'chi e che cosa, mai altro');
});

test('la pagina sa se il ripristino e\' pronto e vede le prove misurate; il registro dice chi e che cosa', async () => {
  const o = await j('GET', '/api/device-backup/observations?project=1');
  assert.deepEqual(o.body.restoreMethods, ['ansible']);
  assert.deepEqual(o.body.tests, {});
  settings.setDeviceBackupFolder({ path: '' }, 'test');
  try { assert.deepEqual((await j('GET', '/api/device-backup/observations?project=1')).body.restoreMethods, [], 'senza elenco delle versioni non si ripristina'); }
  finally { settings.setDeviceBackupFolder({ path: FOLDER }, 'test'); }
  await dryOk('a');
  const go = await j('POST', R('start'), { node: 'a', file: FILE, confirm: 'a', isTest: true });
  await finish(go.body.job.id);
  const log = JSON.stringify(settings.getLog());
  assert.match(log, /deviceBackup\.restore\.start/); assert.match(log, /deviceBackup\.restore\.end/); assert.match(log, /aruba-lab/);
  assert.ok(!log.includes(TOKEN));
  assert.equal((await j('GET', '/api/device-backup/observations?project=1')).body.tests.a.file, FILE);
});

test('il ripristino sceglie il modello per sistema operativo; senza modello di ripristino per quell\'apparato il tasto non c\'e\'', async () => {
  fs.writeFileSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'), JSON.stringify({ id: 1, name: 'P', state: { nodes: NODES.concat([{ id: 'f', name: 'cisco-1', type: 'switch', osType: 'ios-xe', backup: { method: 'ansible' } }]) } }));
  fake.templates[1].push({ id: 7, name: 'Ripristino Cisco', app: 'ansible' });
  require('../server/device-backup-semaphore')._resetCache();
  settings.setDeviceBackupSemaphore({ byOs: { 'ios-xe': { templateId: 4, restoreTemplateId: 7 } } }, 'test');
  put('cisco-1_2026-12-20.cfg', 2);
  try {
    const FILE_C = 'cisco-1_2026-12-20.cfg';
    const dry = await j('POST', R('dry'), { node: 'f', file: FILE_C });
    assert.equal(dry.status, 200, JSON.stringify(dry.body));
    await finish(dry.body.job.id);
    assert.deepEqual(fake.launched.map((x) => [x.template_id, !!x.dry_run]), [[7, true]], 'il Cisco usa il suo modello di ripristino (7), non il predefinito (6)');
    // senza nessun modello di ripristino (ne' dell'apparato, ne' della tabella, ne' il predefinito) il ripristino non c'e'
    settings.setDeviceBackupSemaphore({ restoreTemplateId: 0, byOs: {} }, 'test');
    assert.equal((await j('GET', R('versions?node=f'))).body.code, 'no-restore');
    assert.equal((await j('GET', R('versions?node=a'))).body.code, 'no-restore');
  } finally {
    settings.setDeviceBackupSemaphore({ restoreTemplateId: 6 }, 'test');
    fs.writeFileSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'), JSON.stringify({ id: 1, name: 'P', state: { nodes: NODES } }));
  }
});

'use strict';
// Le rotte di Semaphore: l'accesso (Impostazioni › Backup) e «Esegui backup ora».
//  ① il token entra e non esce MAI (lettura, salvataggio, prova, registro); non mandato = invariato; '' lo toglie;
//  ② la «Prova» non salva, e il token salvato non va a un indirizzo diverso: serve scriverlo di nuovo;
//  ③ cambiare indirizzo butta il token e quel che la fonte diceva;
//  ④ il lancio: solo chi ha la voce; il nome per lo strumento lo ricava il SERVER dal progetto (non dal browser); un lancio al minuto per apparato;
//  ⑤ un lancio scrive «in corso» subito, lo strumento riceve solo `limit`, e il registro dice chi e quale apparato (mai il token).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-semr-'));
process.env.INFRANET_SETTINGS_FILE = path.join(TMP, 'settings.json');
process.env.INFRANET_SETTINGS_LOG_FILE = path.join(TMP, 'settings-log.json');
process.env.INFRANET_PROJECTS_DIR = path.join(TMP, 'projects');
process.env.INFRANET_BACKUP_RUNS_FILE = path.join(TMP, 'runs.json');
process.env.INFRANET_BACKUP_WATCH_MS = '60';
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR, { recursive: true });
fs.writeFileSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'), JSON.stringify({ id: 1, name: 'P', state: { nodes: [
  { id: 'a', name: 'ACC SW 1', hostname: 'acc-sw-1', type: 'switch', backup: { method: 'ansible' } },
  { id: 'b', name: 'SW-B', type: 'switch', backup: { method: 'manual' } },
  { id: 'c', name: 'Switch senza nome valido', type: 'switch', backup: { method: 'ansible' } },
  { id: 'd', name: 'SW-D', type: 'switch', backup: { method: 'ansible', host: 'aruba-lab' } },
] } }));

const express = require('express');
const providers = require('../server/device-backup-providers');
const setup = require('../server/device-backup-setup');
const dstore = require('../server/device-backup-store');
const { startFakeSemaphore } = require('./fixtures/fake-semaphore');
const TOKEN = 'tok-segretissimo-777';
let server, base, role = 'admin', fake;

before(async () => {
  providers._reset(); setup._reset(); setup.init();
  fake = await startFakeSemaphore({ token: TOKEN });
  const app = express();
  app.use((req, _res, next) => { req.session = { user: { id: 1, username: 'amministra', role } }; next(); });
  app.use(require('../server/routes/settings'));
  app.use(require('../server/routes/device-backup'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { try { server.close(); await fake.close(); } catch (_) { /* gia' chiusi */ } try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* temp */ } });

const j = (method, url, body) => fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const all = async () => JSON.stringify([(await j('GET', '/api/settings')).body, (await j('GET', '/api/settings/log')).body]);

test('salvare l\'accesso: il token entra, non esce, sta solo nel file del server', async () => {
  const bad = await j('PUT', '/api/settings/device-backup/semaphore', { url: 'ftp://x' });
  assert.deepEqual([bad.status, bad.body.error], [400, 'url']);
  for (const u of ['http://u:p@host:3000', 'http://host:3000?x=1', 'host:3000', '']) if (u) assert.equal((await j('PUT', '/api/settings/device-backup/semaphore', { url: u })).status, 400, u);
  const ok = await j('PUT', '/api/settings/device-backup/semaphore', { url: fake.url + '/', token: TOKEN, projectId: 1, templateId: 4 });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.settings, { url: fake.url, projectId: 1, templateId: 4, restoreTemplateId: 0, byOs: {}, tokenSet: true });
  const g = await j('GET', '/api/settings');
  assert.deepEqual(g.body.settings.deviceBackup.semaphore, { url: fake.url, projectId: 1, templateId: 4, restoreTemplateId: 0, byOs: {}, tokenSet: true });
  assert.ok(!(await all()).includes(TOKEN), 'mai nelle risposte ne\' nel registro');
  assert.equal(JSON.parse(fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8')).deviceBackup.semaphore.token, TOKEN, 'sta nel file del server');
  const log = JSON.stringify((await j('GET', '/api/settings/log')).body);
  assert.match(log, /deviceBackup\.semaphore\.save/); assert.match(log, /"secrets"/);
  // un salvataggio senza token non lo tocca
  await j('PUT', '/api/settings/device-backup/semaphore', { templateId: 4 });
  assert.equal(JSON.parse(fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8')).deviceBackup.semaphore.token, TOKEN);
  // e un altro salvataggio delle impostazioni (la cartella) non perde l'accesso
  await j('PUT', '/api/settings/device-backup/folder', { path: '' });
  assert.equal((await j('GET', '/api/settings')).body.settings.deviceBackup.semaphore.tokenSet, true);
});

test('«Prova»: legge i campi del modulo, non salva, e il token salvato non va a un altro indirizzo', async () => {
  const r = await j('POST', '/api/settings/device-backup/semaphore/test', { projectId: 1 });
  assert.equal(r.body.ok, true);
  assert.deepEqual(r.body.templates, [{ id: 4, name: 'Backup AOS-CX' }]);
  assert.deepEqual(r.body.projects.map((p) => p.id), [1, 2]);
  const r2 = await j('POST', '/api/settings/device-backup/semaphore/test', { projectId: 2 });
  assert.deepEqual(r2.body.templates, [{ id: 9, name: 'Altro modello' }]);
  assert.equal((await j('POST', '/api/settings/device-backup/semaphore/test', { url: 'http://127.0.0.1:9' })).body.code, 'tokenNeeded', 'l\'indirizzo e\' un altro: il token salvato non parte');
  const wrong = await j('POST', '/api/settings/device-backup/semaphore/test', { token: 'sbagliato' });
  assert.deepEqual(wrong.body, { ok: false, code: 'unauthorized' });
  const down = await j('POST', '/api/settings/device-backup/semaphore/test', { url: 'http://127.0.0.1:9', token: 'x' });
  assert.equal(down.body.ok, false); assert.ok(!JSON.stringify(down.body).includes('127.0.0.1'));
  assert.equal((await j('GET', '/api/settings')).body.settings.deviceBackup.semaphore.projectId, 1, 'la prova non salva');
  assert.ok(!(await all()).includes(TOKEN));
});

test('chi non e\' amministratore non salva e non prova', async () => {
  role = 'viewer';
  try { for (const [m, u] of [['PUT', '/api/settings/device-backup/semaphore'], ['POST', '/api/settings/device-backup/semaphore/test']]) { const r = await j(m, u, {}); assert.ok(r.status === 401 || r.status === 403, u); } }
  finally { role = 'admin'; }
});

test('«Esegui backup ora»: il nome lo ricava il server, lo strumento riceve solo limit, un lancio al minuto', async () => {
  fake.requests.length = 0; fake.tasks.length = 0;
  const run = (body, id = 1) => j('POST', `/api/projects/${id}/device-backup/run`, body);
  assert.equal((await run({ node: 'a', source: 'folder' })).body.code, 'no-run', 'la cartella non lancia niente');
  assert.equal((await run({ node: 'nessuno', source: 'semaphore' })).status, 404);
  assert.equal((await run({ node: 'b', source: 'semaphore' })).body.code, 'bad-method', 'il metodo e\' Manuale: non e\' di Semaphore');
  assert.equal((await run({ node: 'c', source: 'semaphore' })).body.code, 'no-name', 'un nome con spazi non va in --limit');
  assert.equal((await j('POST', '/api/projects/abc/device-backup/run', {})).status, 400);
  assert.equal(fake.launched.length, 0, 'finora niente e\' partito');

  const r = await run({ node: 'a', source: 'semaphore', key: 'x; rm -rf /', limit: 'altro' });   // il browser non sceglie il nome
  assert.deepEqual([r.status, r.body.ok, typeof r.body.taskId], [200, true, 'number']);
  assert.deepEqual(fake.launched.map((x) => x.limit), ['acc-sw-1'], 'hostname, dal progetto');
  assert.equal(dstore.readProject(1).a.semaphore.status, 'running', '«in corso» subito');
  assert.equal((await run({ node: 'a', source: 'semaphore' })).body.code, 'too-soon');
  assert.equal(fake.launched.length, 1);
  assert.equal((await run({ node: 'd', source: 'semaphore' })).status, 200);
  assert.equal(fake.launched[1].limit, 'aruba-lab', 'vale «Nome nel posto»');

  const log = (await j('GET', '/api/settings/log')).body;
  const ev = JSON.stringify(log);
  assert.match(ev, /deviceBackup\.run/); assert.match(ev, /ACC SW 1/); assert.ok(!ev.includes(TOKEN));
  // il lavoro finisce: chi guarda se ne accorge
  const mine = fake.tasks.find((t) => ((t.params || {}).limit || [])[0] === 'acc-sw-1');
  mine.status = 'success'; mine.end = new Date().toISOString();
  await new Promise((res) => setTimeout(res, 400));
  assert.equal(dstore.readProject(1).a.semaphore.status, 'success');
});

test('«Esegui backup ora» senza accesso impostato, e per chi non ha la voce', async () => {
  const obs = await j('GET', '/api/device-backup/observations?project=1');
  assert.deepEqual(obs.body.providers.filter((p) => p.id === 'semaphore').map((p) => [p.configured, p.capabilities.run]), [[true, true]]);
  role = 'viewer';
  try { const r = await j('POST', '/api/projects/1/device-backup/run', { node: 'a', source: 'semaphore' }); assert.ok(r.status === 401 || r.status === 403); }
  finally { role = 'admin'; }
  await j('PUT', '/api/settings/device-backup/semaphore', { token: '' });
  assert.equal((await j('POST', '/api/projects/1/device-backup/run', { node: 'd', source: 'semaphore' })).body.code, 'not-configured');
});

test('cambiare indirizzo butta il token e quel che la fonte diceva', async () => {
  await j('PUT', '/api/settings/device-backup/semaphore', { url: fake.url, token: TOKEN });
  assert.ok(Object.keys(dstore.readProject(1)).length, 'ci sono osservazioni di Semaphore');
  const r = await j('PUT', '/api/settings/device-backup/semaphore', { url: 'http://127.0.0.1:9' });
  assert.equal(r.body.settings.tokenSet, false, 'il token non segue l\'indirizzo');
  assert.deepEqual(dstore.readProject(1), {}, 'quel che diceva l\'altro Semaphore non vale');
});

test('«Esegui backup ora» usa il modello della tabella per sistema operativo; la scheda sa quali modelli ci sono; senza modello non parte', async () => {
  const pf = path.join(process.env.INFRANET_PROJECTS_DIR, '1.json');
  const pr = JSON.parse(fs.readFileSync(pf, 'utf8'));
  pr.state.nodes.push({ id: 'e', name: 'cisco-e', type: 'switch', osType: 'ios-xe', backup: { method: 'ansible' } }, { id: 'g', name: 'speciale', type: 'switch', osType: 'ios-xe', backup: { method: 'ansible', templateId: 11 } }, { id: 'h', name: 'predefinito-h', type: 'switch', backup: { method: 'ansible' } }, { id: 'i', name: 'cisco-i', type: 'switch', osType: 'ios-xe', backup: { method: 'ansible' } }, { id: 'j', name: 'speciale-j', type: 'switch', osType: 'ios-xe', backup: { method: 'ansible', templateId: 11 } });
  fs.writeFileSync(pf, JSON.stringify(pr));
  fake.templates[1].push({ id: 10, name: 'Backup Cisco', app: 'ansible' }, { id: 11, name: 'Backup speciale', app: 'ansible' });
  require('../server/device-backup-semaphore')._resetCache();
  await j('PUT', '/api/settings/device-backup/semaphore', { url: fake.url, token: TOKEN, projectId: 1, templateId: 4, byOs: { 'ios-xe': { templateId: 10 } } });
  fake.launched.length = 0;
  const run = (node) => j('POST', '/api/projects/1/device-backup/run', { node, source: 'semaphore' });
  assert.equal((await run('e')).status, 200);
  assert.equal((await run('g')).status, 200);
  assert.equal((await run('h')).status, 200);
  assert.deepEqual(fake.launched.map((x) => [x.limit, x.template_id]), [['cisco-e', 10], ['speciale', 11], ['predefinito-h', 4]], 'tabella, scelta dell\'apparato, predefinito');
  const o = (await j('GET', '/api/device-backup/observations?project=1')).body.templateCfg;
  assert.deepEqual([o.provider, o.defaults, o.byOs], ['semaphore', { backup: 4, restore: 0 }, { 'ios-xe': { templateId: 10, restoreTemplateId: 0 } }]);
  assert.deepEqual(o.list.map((x) => x.id), [4, 10, 11], 'solo modelli Ansible del progetto');
  assert.ok(!JSON.stringify(o).includes(TOKEN));
  // niente predefinito e niente riga: l'apparato senza modello non parte
  await j('PUT', '/api/settings/device-backup/semaphore', { templateId: 0, byOs: { 'ios-xe': { templateId: 10 } } });
  fake.launched.length = 0;
  const none = await run('h');
  assert.deepEqual([none.status, none.body.code], [409, 'no-template']);
  assert.equal(fake.launched.length, 0);
  assert.equal((await run('i')).status, 200, 'chi ha la riga in tabella parte lo stesso');
  // un modello scelto nell'apparato che in Semaphore non c'e' piu': si dice, non si sostituisce
  fake.templates[1] = fake.templates[1].filter((x) => x.id !== 11);
  require('../server/device-backup-semaphore')._resetCache();
  const gone = await run('j');
  assert.deepEqual([gone.status, gone.body.code], [409, 'template-gone']);
});

test('la tabella per sistema operativo: si salva, rifiuta il non valido, e cambiando progetto si svuota', async () => {
  await j('PUT', '/api/settings/device-backup/semaphore', { url: fake.url, token: TOKEN, projectId: 1, templateId: 4, byOs: {} });
  for (const bad of [{ 'Bad Code': { templateId: 1 } }, { 'ios-xe': { templateId: 'x' } }, { 'ios-xe': 5 }, [], 'testo', { __proto__x: 1 }]) {
    const r = await j('PUT', '/api/settings/device-backup/semaphore', { byOs: bad });
    assert.deepEqual([r.status, r.body.error], [400, 'byOs'], JSON.stringify(bad));
  }
  const ok = await j('PUT', '/api/settings/device-backup/semaphore', { byOs: { 'ios-xe': { templateId: 10, restoreTemplateId: 12 }, aruba: { templateId: 0, restoreTemplateId: 0 } } });
  assert.deepEqual(ok.body.settings.byOs, { 'ios-xe': { templateId: 10, restoreTemplateId: 12 } }, 'una riga senza modelli non si tiene');
  assert.deepEqual((await j('GET', '/api/settings')).body.settings.deviceBackup.semaphore.byOs, { 'ios-xe': { templateId: 10, restoreTemplateId: 12 } });
  assert.match(JSON.stringify((await j('GET', '/api/settings/log')).body), /byOs/, 'il registro dice QUALE campo');
  const moved = await j('PUT', '/api/settings/device-backup/semaphore', { projectId: 2 });
  assert.deepEqual([moved.body.settings.byOs, moved.body.settings.templateId], [{}, 0], 'un altro progetto ha altri modelli: la tabella e i predefiniti si svuotano');
});

test('i sistemi operativi in uso: solo conteggi, per proporre le righe che mancano', async () => {
  const r = await j('GET', '/api/settings/device-backup/os-in-use');
  assert.equal(r.status, 200);
  assert.equal(typeof r.body.unset, 'number');
  assert.ok(r.body.byOs['ios-xe'] >= 1, 'i Cisco col metodo Ansible');
  assert.ok(!JSON.stringify(r.body).includes('cisco-e'), 'nessun nome di apparato');
  role = 'viewer';
  try { const v = await j('GET', '/api/settings/device-backup/os-in-use'); assert.ok(v.status === 401 || v.status === 403); } finally { role = 'admin'; }
});

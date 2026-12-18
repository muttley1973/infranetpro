'use strict';
// LA TABELLA DEI PERMESSI (Impostazioni › Permessi): le scelte dell'amministratore sopra il registro, e il cancello `requireCap` che le legge.
// Quello che deve reggere:
//  ① si salvano solo le DIFFERENZE dal registro; ② la colonna dell'amministratore non si cambia; ③ voci o ruoli inventati non entrano;
//  ④ il cancello segue le scelte (concedere e togliere), ma il tecnico vale sempre e solo sui progetti assegnati;
//  ⑤ default-deny: un registro con un valore illeggibile non apre; ⑥ solo l'amministratore salva; ⑦ ogni modifica è nel registro, senza altro;
//  ⑧ ogni voce del registro ha nome e spiegazione in italiano e in inglese (una voce nuova senza testo non passa).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const bcrypt = require('bcryptjs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-perm-'));
const UF = path.join(TMP, 'users.json');
process.env.INFRANET_USERS_FILE = UF;
process.env.INFRANET_PROJECTS_DIR = path.join(TMP, 'projects');
process.env.INFRANET_SETTINGS_FILE = path.join(TMP, 'settings.json');
process.env.SESSION_SECRET = 'fixed-test-secret';
delete process.env.INFRANET_DEV_NO_AUTH;
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR, { recursive: true });
const H = (p) => bcrypt.hashSync(p, 4);
fs.writeFileSync(UF, JSON.stringify([
  { id: 1, username: 'admin', passwordHash: H('adminpw'), role: 'admin', createdAt: 'x' },
  { id: 2, username: 'tecno', passwordHash: H('tecnopw'), role: 'technician', createdAt: 'x', editProjects: [] },
  { id: 3, username: 'viewer', passwordHash: H('viewerpw'), role: 'viewer', createdAt: 'x' },
]));

const express = require('express');
const auth = require('../auth.js');
const perm = require('../lib/permissions.js');
const ov = require('../lib/permissions-overrides.js');
const app = express();
app.use(express.json());
auth.register(app);
app.use(require('../server/routes/settings.js'));
// Una rotta di prova per OGNI voce del registro: passa dal cancello vero. `:id` è il progetto, come nelle rotte dell'automazione.
for (const cap of Object.keys(perm.CAPABILITIES)) app.get('/probe/:id/' + cap, auth.requireCap(cap), (req, res) => res.json({ ok: true }));

let server, port;
function request(method, p, opts) {
  opts = opts || {};
  return new Promise((resolve, reject) => {
    const data = opts.body != null ? JSON.stringify(opts.body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (opts.cookie) headers.Cookie = opts.cookie;
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (_) { /* x */ } resolve({ status: res.statusCode, json: j, text: b, cookie: (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ') }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const login = async (u, p) => (await request('POST', '/api/auth/login', { body: { username: u, password: p } })).cookie;
const put = (cookie, body) => request('PUT', '/api/settings/permissions', { cookie, body });
const probe = (cookie, cap, pid) => request('GET', '/probe/' + (pid || 7) + '/' + cap, { cookie }).then((r) => r.status);
const CAP = 'automation.run';

before(async () => { await new Promise((r) => { server = app.listen(0, '127.0.0.1', () => { port = server.address().port; r(); }); }); });
after(() => { if (server) server.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('① ② ③ normalize: solo le differenze, mai l\'amministratore, mai voci inventate, solo booleani', () => {
  const base = perm.CAPABILITIES;
  assert.deepEqual(ov.normalize({ [CAP]: { technician: false, viewer: false } }, base), {}, 'uguale al registro = non si salva');
  assert.deepEqual(ov.normalize({ [CAP]: { technician: true, viewer: false } }, base), { [CAP]: { technician: true } });
  assert.deepEqual(ov.normalize({ [CAP]: { admin: false } }, base), {}, 'l\'amministratore non si cambia');
  assert.deepEqual(ov.normalize({ 'automation.fly': { viewer: true }, [CAP]: { superuser: true, viewer: 'yes' } }, base), {});
  assert.deepEqual(ov.normalize(null, base), {});
  assert.deepEqual(ov.normalize({ __proto__: { x: 1 }, constructor: { viewer: true } }, base), {});
  const eff = ov.effective(base, { [CAP]: { viewer: true, admin: false } });
  assert.equal(eff[CAP].viewer, true);
  assert.equal(eff[CAP].admin, true);
  assert.ok(Object.isFrozen(eff) && Object.isFrozen(eff[CAP]));
  assert.equal(base[CAP].viewer, false, 'il registro vero non si tocca');
});

test('⑥ solo l\'amministratore vede e salva la tabella', async () => {
  const tecno = await login('tecno', 'tecnopw');
  assert.equal((await put(tecno, { matrix: {} })).status, 403);
  assert.equal((await put(undefined, { matrix: {} })).status, 401);
  assert.equal((await request('GET', '/api/settings', { cookie: tecno })).status, 403);
  const adm = await login('admin', 'adminpw');
  const g = await request('GET', '/api/settings', { cookie: adm });
  const p = g.json.settings.permissions;
  assert.deepEqual(p.roles, ['admin', 'technician', 'viewer']);
  assert.deepEqual(p.editable, ['technician', 'viewer']);
  assert.deepEqual(p.rows.map((r) => r.cap).sort(), Object.keys(perm.CAPABILITIES).sort());
  assert.equal(p.rows.find((r) => r.cap === CAP).effective.viewer, false);
});

test('③ voci e ruoli inventati, colonna amministratore e valori non booleani sono rifiutati e non cambiano niente', async () => {
  const adm = await login('admin', 'adminpw');
  for (const [body, err] of [
    [{ matrix: { 'automation.fly': { viewer: true } } }, 'unknown'],
    [{ matrix: { [CAP]: { superuser: true } } }, 'unknown'],
    [{ matrix: { [CAP]: { admin: false } } }, 'value'],
    [{ matrix: { [CAP]: { viewer: 'yes' } } }, 'value'],
    [{}, 'value'],
    [{ matrix: [] }, 'value'],
  ]) {
    const r = await put(adm, body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.json.error, err, JSON.stringify(body));
  }
  assert.equal(await probe(await login('admin', 'adminpw'), CAP), 200, 'l\'amministratore passa sempre');
  assert.ok(!fs.existsSync(path.join(TMP, 'settings-log.json')) || !/access\.permissions/.test(fs.readFileSync(path.join(TMP, 'settings-log.json'), 'utf8')));
});

test('④ il cancello segue la tabella: concedere e togliere; il tecnico solo sui progetti assegnati', async () => {
  const adm = await login('admin', 'adminpw');
  const viewer = await login('viewer', 'viewerpw');
  const tecno = await login('tecno', 'tecnopw');
  assert.equal(await probe(viewer, CAP), 403, 'di partenza chiuso');
  assert.equal(await probe(tecno, CAP), 403);
  // si concede al visualizzatore e al tecnico
  const r = await put(adm, { matrix: { [CAP]: { viewer: true, technician: true } } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.settings.rows.find((x) => x.cap === CAP).effective.viewer, true);
  assert.equal(await probe(viewer, CAP), 200, 'subito, senza riavvio');
  assert.equal(await probe(tecno, CAP, 7), 403, 'il tecnico senza il progetto assegnato NO, anche se il ruolo ha la voce');
  const u = JSON.parse(fs.readFileSync(UF, 'utf8')); u.find((x) => x.id === 2).editProjects = [7]; fs.writeFileSync(UF, JSON.stringify(u));
  assert.equal(await probe(tecno, CAP, 7), 200, 'col progetto assegnato sì');
  assert.equal(await probe(tecno, CAP, 8), 403, 'ma non su un altro');
  assert.equal(await probe(viewer, 'automation.approve'), 403, 'le altre voci non si muovono');
  // si salva SOLO la differenza
  const saved = JSON.parse(fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8')).permissions;
  assert.deepEqual(saved, { [CAP]: { technician: true, viewer: true } });
  // si toglie di nuovo: il file torna senza scelte
  await put(adm, { matrix: { [CAP]: { viewer: false, technician: false } } });
  assert.equal(await probe(viewer, CAP), 403);
  assert.deepEqual(JSON.parse(fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8')).permissions, {});
});

test('«Ripristina»: tutte le scelte tornano ai valori del registro', async () => {
  const adm = await login('admin', 'adminpw');
  const viewer = await login('viewer', 'viewerpw');
  await put(adm, { matrix: { 'automation.view': { viewer: true }, 'automation.approve': { viewer: true } } });
  assert.equal(await probe(viewer, 'automation.view'), 200);
  const r = await put(adm, { reset: true });
  assert.equal(r.status, 200);
  assert.ok(r.json.settings.rows.every((x) => JSON.stringify(x.effective) === JSON.stringify(x.defaults)));
  assert.equal(await probe(viewer, 'automation.view'), 403);
});

test('⑤ un valore illeggibile nel file non apre niente (default-deny)', async () => {
  const adm = await login('admin', 'adminpw');
  const viewer = await login('viewer', 'viewerpw');
  await put(adm, { reset: true });
  const f = process.env.INFRANET_SETTINGS_FILE;
  const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
  raw.permissions = { [CAP]: { viewer: 'true' }, 'automation.fly': { viewer: true }, 'automation.view': 'tutto' };
  fs.writeFileSync(f, JSON.stringify(raw));
  assert.equal(await probe(viewer, CAP), 403);
  assert.equal(await probe(viewer, 'automation.view'), 403);
  fs.writeFileSync(f, '{ non json');
  assert.equal(await probe(viewer, CAP), 403, 'file illeggibile: nessuno si apre');
  assert.equal(await probe(adm, CAP), 200, 'e l\'amministratore resta dov\'è');
});

test('⑦ il registro dice cosa è cambiato (ruolo e voce), senza altro', async () => {
  const adm = await login('admin', 'adminpw');
  await put(adm, { reset: true });
  const logOf = () => JSON.parse(fs.readFileSync(path.join(TMP, 'settings-log.json'), 'utf8')).filter((e) => e.what === 'access.permissions.save');
  await put(adm, { matrix: { [CAP]: { viewer: true } } });
  const n1 = logOf().length;
  assert.ok(logOf().pop().fields.includes(CAP + ':viewer:on'));
  assert.equal(logOf().pop().by, 'admin');
  await put(adm, { matrix: { [CAP]: { viewer: true } } });   // identico: niente riga
  assert.equal(logOf().length, n1, 'un salvataggio uguale non riscrive il registro');
  assert.ok(!JSON.stringify(logOf()).includes('adminpw'));
});

test('⑧ ogni voce del registro ha nome e spiegazione in italiano e in inglese', () => {
  const { _i18nDict: I18N } = require('../lib/i18n.js');
  for (const lang of ['it', 'en']) {
    const d = (I18N && I18N[lang]) || {};
    for (const cap of Object.keys(perm.CAPABILITIES)) {
      for (const k of ['set.perm.cap.' + cap, 'set.perm.capDesc.' + cap]) assert.ok(typeof d[k] === 'string' && d[k].length > 3, lang + ' manca ' + k);
    }
  }
});

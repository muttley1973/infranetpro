'use strict';
// ============================================================
// Gli account TECNICO e la Dashboard per utente (auth.js)
// ============================================================
// Il tecnico scrive l'inventario dei soli progetti che un amministratore gli ha assegnato (`editProjects`). Qui si prova la parte
// del server che tiene in piedi quella promessa: chi puo' ricevere un'assegnazione, che cosa succede quando il ruolo cambia o il
// progetto sparisce, e che la preferenza della Dashboard (uguale per ogni ruolo) accetti solo le schede che esistono.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-techusers-'));
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.INFRANET_PROJECTS_DIR = path.join(TMP, 'projects');
process.env.SESSION_SECRET = 'test';
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR, { recursive: true });
const auth = require('../auth');
const store = require('../server/projects-store');
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const log = console.log, warn = console.warn;
before(() => { console.log = () => {}; console.warn = () => {}; });
after(() => { console.log = log; console.warn = warn; });

const hash = 'x';
const seed = (users) => auth.saveUsers(users);
const reply = () => { const out = {}; return { out, res: { status(c) { out.status = c; return this; }, json(j) { out.json = j; return this; } } }; };
const update = (id, body) => { const { out, res } = reply(); auth._updateUser({ params: { id: String(id) }, body, session: { user: { id: 99, role: 'admin' } } }, res); return out; };
const create = (body) => { const { out, res } = reply(); auth._createUser({ body, session: { user: { id: 99, role: 'admin' } } }, res); return out; };
const prefs = (userId, body) => { const { out, res } = reply(); auth._dashboardPreferencesApi({ body, session: { user: { id: userId, role: 'viewer' }, save: (cb) => cb() } }, res); return out; };
const tech = () => auth.loadUsers().find((u) => u.id === 2);

before(async () => {
  for (const id of [1, 2, 3]) await store.saveProject(id, 'P' + id, {}, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
});
const base = () => seed([
  { id: 1, username: 'admin', passwordHash: hash, role: 'admin' },
  { id: 2, username: 'tecnico', passwordHash: hash, role: 'technician' },
  { id: 3, username: 'ospite', passwordHash: hash, role: 'viewer' },
]);

test('il ruolo tecnico esiste in creazione e in modifica; un ruolo inventato no', () => {
  base();
  assert.equal(create({ username: 'nuovo', password: 'Una-password-lunga-1', role: 'technician' }).json.ok, true);
  assert.equal(update(3, { role: 'technician' }).json.ok, true);
  assert.equal(update(3, { role: 'tecnico' }).status, 400);
});

test('un tecnico appena creato non puo\' scrivere in nessun progetto', () => {
  base();
  assert.deepEqual(auth.editableProjects({ id: 2, role: 'technician' }), []);
});

test('le assegnazioni: solo progetti che esistono, solo interi, solo a un tecnico, senza doppioni', () => {
  base();
  assert.equal(update(2, { editProjects: [1, 1, 3] }).json.ok, true);
  assert.deepEqual(tech().editProjects, [1, 3]);
  for (const bad of [[99], ['1'], [1.5], [null], 'tutti', { 1: true }, [Number.MAX_SAFE_INTEGER + 2]]) {
    assert.equal(update(2, { editProjects: bad }).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual(tech().editProjects, [1, 3], 'un rifiuto non cambia niente');
  assert.equal(update(3, { editProjects: [1] }).status, 400, 'un visualizzatore non riceve assegnazioni');
  assert.equal(update(1, { editProjects: [1] }).status, 400, 'nemmeno un amministratore');
});

test('l\'assegnazione si legge dal file a ogni richiesta: toglierla vale subito', () => {
  base();
  update(2, { editProjects: [1, 2] });
  assert.deepEqual(auth.editableProjects({ id: 2, role: 'technician' }), [1, 2]);
  update(2, { editProjects: [2] });
  assert.deepEqual(auth.editableProjects({ id: 2, role: 'technician' }), [2]);
  assert.deepEqual(auth.editableProjects({ id: 2, role: 'viewer' }), [], 'il ruolo della SESSIONE decide: un altro ruolo non scrive');
  assert.deepEqual(auth.editableProjects(null), []);
});

test('uno che smette di essere tecnico perde le assegnazioni, e non le ritrova tornandolo', () => {
  base();
  update(2, { editProjects: [1] });
  assert.equal(update(2, { role: 'viewer' }).json.ok, true);
  assert.equal('editProjects' in tech(), false);
  assert.equal(update(2, { role: 'technician' }).json.ok, true);
  assert.deepEqual(auth.editableProjects({ id: 2, role: 'technician' }), []);
});

test('un progetto cancellato non lascia deleghe: il numero puo\' tornare a un progetto nuovo', () => {
  base();
  update(2, { editProjects: [1, 2] });
  auth.forgetProjectAccess(2);
  assert.deepEqual(tech().editProjects, [1]);
  auth.forgetProjectAccess(77);   // nessuno lo aveva: niente da fare, niente errore
  assert.deepEqual(tech().editProjects, [1]);
});

test('Dashboard: la scelta valida si salva, e torna cosi\' com\'e\'', () => {
  base();
  const r = prefs(3, { dashboardSections: ['health', 'complete'] });
  assert.equal(r.json.ok, true);
  assert.deepEqual(auth.loadUsers().find((u) => u.id === 3).dashboardSections, ['health', 'complete']);
});

test('Dashboard: schede che non esistono, doppioni, vuoto e troppe sono rifiutati senza toccare il file', () => {
  base();
  prefs(3, { dashboardSections: ['truth'] });
  for (const bad of [[], ['nonesiste'], ['truth', 'truth'], 'truth', null, undefined, ['complete', 'truth', 'margin', 'recovery', 'security', 'health', 'complete'], [1], [{}]]) {
    assert.equal(prefs(3, { dashboardSections: bad }).status, 400, JSON.stringify(bad));
  }
  assert.equal(prefs(3, undefined).status, 400);
  assert.deepEqual(auth.loadUsers().find((u) => u.id === 3).dashboardSections, ['truth']);
});

test('Dashboard: un utente che non c\'e\' non riceve niente, e il file degli altri non cambia', () => {
  base();
  const before = fs.readFileSync(process.env.INFRANET_USERS_FILE, 'utf8');
  assert.equal(prefs(404, { dashboardSections: ['truth'] }).status, 404);
  assert.equal(fs.readFileSync(process.env.INFRANET_USERS_FILE, 'utf8'), before);
});

test('Dashboard: una preferenza guasta nel file torna alle tre schede di sempre', () => {
  assert.deepEqual(auth._validDashboardSections(undefined), ['complete', 'truth', 'margin']);
  assert.deepEqual(auth._validDashboardSections(['x', 'x']), ['complete', 'truth', 'margin']);
  assert.deepEqual(auth._validDashboardSections([]), ['complete', 'truth', 'margin']);
  assert.deepEqual(auth._validDashboardSections(['health', 'zzz', 'health', 'security']), ['health', 'security']);
});

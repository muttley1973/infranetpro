'use strict';
// ============================================================
// Registro dei permessi (lib/permissions.js) + cancello `requireCap` (auth.js)
// ============================================================
// Le quattro capacita' dell'automazione sul server: vedere, configurare, eseguire, approvare.
// Regola di fondo (come lib/viewer-lock.js): DEFAULT-DENY. Una capacita' o un ruolo che il registro non
// conosce non e' consentito, e una voce nuova nasce chiusa per tutti tranne l'amministratore.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-perm-'));
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.SESSION_SECRET = 'test';
const auth = require('../auth');
const perm = require('../lib/permissions');
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const CAPS = ['automation.view', 'automation.configure', 'automation.run', 'automation.approve'];
const admin = { id: 1, username: 'a', role: 'admin' };
const tech = (projects) => ({ id: 2, username: 't', role: 'technician', editProjects: projects });
const viewer = { id: 3, username: 'v', role: 'viewer' };

test('i ruoli del registro sono quelli di auth.js (una definizione sola)', () => {
  assert.deepEqual([...perm.ROLES], [...auth.userRoles]);
});

test('le capacita\' dell\'automazione sono esattamente le quattro, e ognuna dice tutti i ruoli', () => {
  assert.deepEqual(Object.keys(perm.CAPABILITIES).filter(k => k.startsWith('automation.')).sort(), [...CAPS].sort());
  for (const cap of Object.keys(perm.CAPABILITIES)) {
    for (const role of perm.ROLES) {
      assert.equal(typeof perm.CAPABILITIES[cap][role], 'boolean', `${cap} non dice nulla per ${role}`);
    }
  }
});

test('di default SOLO l\'amministratore ha le quattro capacita\'', () => {
  for (const cap of CAPS) {
    assert.equal(perm.can(admin, cap), true, `admin ${cap}`);
    assert.equal(perm.can(tech([7]), cap, { projectId: 7 }), false, `tecnico ${cap}`);
    assert.equal(perm.can(viewer, cap), false, `visualizzatore ${cap}`);
  }
});

test('default-deny: capacita\' ignota, ruolo ignoto, nessun utente', () => {
  assert.equal(perm.can(admin, 'automation.fly'), false);
  assert.equal(perm.can(admin, undefined), false);
  assert.equal(perm.can({ id: 9, role: 'superuser' }, 'automation.view'), false);
  assert.equal(perm.can(null, 'automation.view'), false);
  assert.equal(perm.can(undefined, 'automation.view'), false);
  assert.equal(perm.can({ role: 'admin' }, 'toString'), false, 'il nome non si cerca nella catena dei prototipi');
  assert.equal(perm.can({ role: 'constructor' }, 'automation.view'), false);
});

test('il registro non si puo\' alterare a runtime', () => {
  assert.throws(() => { 'use strict'; perm.CAPABILITIES['automation.view'].viewer = true; });
  assert.equal(perm.can(viewer, 'automation.view'), false);
});

test('il tecnico conta solo sui progetti che gli sono assegnati, anche se il registro glielo concede', () => {
  const open = { 'automation.view': { admin: true, technician: true, viewer: false } };
  assert.equal(perm.can(tech([7]), 'automation.view', { projectId: 7 }, open), true);
  assert.equal(perm.can(tech([7]), 'automation.view', { projectId: 8 }, open), false, 'progetto non assegnato');
  assert.equal(perm.can(tech([7]), 'automation.view', {}, open), false, 'senza progetto non si puo\' sapere: no');
  assert.equal(perm.can(tech([]), 'automation.view', { projectId: 7 }, open), false);
  assert.equal(perm.can(tech(undefined), 'automation.view', { projectId: 7 }, open), false);
  assert.equal(perm.can(tech([7]), 'automation.view', { projectId: '7' }, open), true, 'l\'id arriva dall\'URL come testo');
});

test('un registro che dimentica un ruolo nega quel ruolo (non lo lascia passare)', () => {
  const holey = { 'automation.view': { admin: true } };
  assert.equal(perm.can(viewer, 'automation.view', {}, holey), false);
  assert.equal(perm.can(admin, 'automation.view', {}, holey), true);
});

function run(mw, req) {
  const out = { status: 200, body: null, nexted: false };
  const res = { status(c) { out.status = c; return res; }, json(b) { out.body = b; return res; } };
  mw(req, res, () => { out.nexted = true; });
  return out;
}

test('requireCap: l\'amministratore passa, gli altri ricevono 403 con un codice leggibile', () => {
  const mw = auth.requireCap('automation.run');
  assert.equal(run(mw, { params: { id: '4' }, session: { user: admin } }).nexted, true);
  for (const user of [tech([4]), viewer, null]) {
    const r = run(mw, { params: { id: '4' }, session: user ? { user } : {} });
    assert.equal(r.nexted, false);
    assert.equal(r.status, 403);
    assert.equal(r.body.ok, false);
    assert.equal(r.body.code, 'forbidden');
  }
});

test('requireCap: una capacita\' che non esiste e\' un errore di programma, subito (non una rotta aperta)', () => {
  assert.throws(() => auth.requireCap('automation.fly'), /capacit/i);
});

test('ogni rotta /automation sotto /api/projects/:id passa da requireCap', () => {
  const dir = path.join(__dirname, '..', 'server', 'routes');
  const bad = [];
  for (const f of fs.readdirSync(dir).filter(n => n.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/router\.(get|post|put|patch|delete)\(\s*['"`]\/api\/projects\/:id\/automation[^'"`]*['"`]\s*,([^\n]*)/g)) {
      if (!/requireCap\(/.test(m[2])) bad.push(`${f}: ${m[0].slice(0, 90)}`);
    }
  }
  assert.deepEqual(bad, []);
});

'use strict';
// ============================================================
// updateUser: il ruolo e' uno dei due che esistono, e l'ultimo amministratore resta
// ============================================================
// `createUser` rifiuta un ruolo che non sia admin|viewer; `updateUser` no: accettava qualsiasi
// valore («superuser», 42, un oggetto) e lo scriveva nel file degli utenti. Un ruolo che nessuno
// conosce non e' un'escalation (`requireAdmin` guarda `=== 'admin'`), ma e' un account che non
// puo' piu' fare niente e che la guardia dell'ultimo amministratore non vedeva: quella scattava
// SOLO per `viewer`, quindi declassare l'ultimo admin a «superuser» passava.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-authrole-'));
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.SESSION_SECRET = 'test';
const auth = require('../auth');
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const log = console.log, warn = console.warn;
before(() => { console.log = () => {}; console.warn = () => {}; });
after(() => { console.log = log; console.warn = warn; });

const hash = 'x';   // non serve un hash vero: updateUser non lo legge se la password non cambia
const seed = (users) => auth.saveUsers(users);
const call = (id, body, actorId = 99) => {
  const out = {};
  const res = { status(c) { out.status = c; return this; }, json(j) { out.json = j; return this; } };
  auth._updateUser({ params: { id: String(id) }, body, session: { user: { id: actorId, role: 'admin' } } }, res);
  return out;
};

test('un ruolo che non esiste e\' rifiutato e il file degli utenti non cambia', () => {
  seed([{ id: 1, username: 'a', passwordHash: hash, role: 'admin' }, { id: 2, username: 'b', passwordHash: hash, role: 'viewer' }]);
  for (const role of ['superuser', 42, {}, ['admin']]) {
    const r = call(2, { role });
    assert.equal(r.status, 400, `ruolo ${JSON.stringify(role)}`);
  }
  assert.equal(auth.loadUsers().find((u) => u.id === 2).role, 'viewer');
});

test('l\'ultimo amministratore non si declassa, a nessun valore (non solo a `viewer`)', () => {
  seed([{ id: 1, username: 'a', passwordHash: hash, role: 'admin' }, { id: 2, username: 'b', passwordHash: hash, role: 'viewer' }]);
  for (const role of ['viewer', 'superuser']) {
    const r = call(1, { role });
    assert.equal(r.status, 400, `ruolo ${role}`);
  }
  assert.equal(auth.loadUsers().find((u) => u.id === 1).role, 'admin');
});

test('i cambi legittimi passano: viewer -> admin, e admin -> viewer se resta un altro admin', () => {
  seed([{ id: 1, username: 'a', passwordHash: hash, role: 'admin' }, { id: 2, username: 'b', passwordHash: hash, role: 'viewer' }]);
  assert.equal(call(2, { role: 'admin' }).json.ok, true);
  assert.equal(call(1, { role: 'viewer' }).json.ok, true);
  assert.deepEqual(auth.loadUsers().map((u) => u.role), ['viewer', 'admin']);
});

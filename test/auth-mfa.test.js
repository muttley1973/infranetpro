'use strict';
// IL SECONDO FATTORE (codice a tempo) NEL LOGIN VERO — auth.register() su un'app usa-e-getta, come test/auth-api.test.js.
// Quello che deve reggere:
//  ① con il fattore acceso la password NON apre la sessione: serve il codice (o un codice di recupero);
//  ② un codice già usato non si riusa, uno di recupero vale una volta, cinque errori bruciano il biglietto;
//  ③ si accende solo con la password e un codice giusto, e si spegne solo con password + codice;
//  ④ nessuna risposta (me, elenco utenti, iscrizione dopo la conferma) porta il segreto o le impronte;
//  ⑤ l'amministratore può resettare il fattore di un altro, e solo lui.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const bcrypt = require('bcryptjs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-mfa-'));
const UF = path.join(TMP, 'users.json');
process.env.INFRANET_USERS_FILE = UF;
process.env.INFRANET_PROJECTS_DIR = path.join(TMP, 'projects');
process.env.INFRANET_SETTINGS_FILE = path.join(TMP, 'settings.json');
process.env.SESSION_SECRET = 'fixed-test-secret';
delete process.env.INFRANET_DEV_NO_AUTH;
delete process.env.INFRANET_TRUST_PROXY;
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR, { recursive: true });

const totp = require('../server/totp.js');
const SECRET_TECH = totp.generateSecret();
const H = (pw) => bcrypt.hashSync(pw, 4);
const seed = () => JSON.stringify([
  { id: 1, username: 'admin', passwordHash: H('adminpw'), role: 'admin', createdAt: '2026-01-01 00:00:00' },
  { id: 2, username: 'viewer', passwordHash: H('viewerpw'), role: 'viewer', createdAt: '2026-01-01 00:00:00' },
  { id: 3, username: 'tecno', passwordHash: H('tecnopw'), role: 'technician', createdAt: '2026-01-01 00:00:00', editProjects: [],
    mfa: { secret: SECRET_TECH, enabled: true, enabledAt: '2026-01-01T00:00:00Z', lastStep: -1, recovery: ['AAAA-BBBB-CCCC', 'DDDD-EEEE-FFFF'].map(totp.hashRecovery) } },
]);
fs.writeFileSync(UF, seed());

const express = require('express');
const auth = require('../auth.js');
const app = express();
app.use(express.json());
auth.register(app);

let server, port;
function request(method, p, opts) {
  opts = opts || {};
  return new Promise((resolve, reject) => {
    const data = opts.body != null ? JSON.stringify(opts.body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (opts.cookie) headers.Cookie = opts.cookie;
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => {
        let json = null; try { json = JSON.parse(b); } catch (_) { /* non-json */ }
        const sc = res.headers['set-cookie'];
        resolve({ status: res.statusCode, json, text: b, cookie: sc ? sc.map((c) => c.split(';')[0]).join('; ') : null });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const login = (u, p) => request('POST', '/api/auth/login', { body: { username: u, password: p } });
const step = (ticket, code) => request('POST', '/api/auth/login/mfa', { body: { ticket, code } });
const users = () => JSON.parse(fs.readFileSync(UF, 'utf8'));
const resetLast = () => { const u = users(); u.find((x) => x.id === 3).mfa.lastStep = -1; fs.writeFileSync(UF, JSON.stringify(u)); };
const codeNow = (secret, off) => totp.totpAt(secret, Date.now() + (off || 0));

before(async () => { await new Promise((r) => { server = app.listen(0, '127.0.0.1', () => { port = server.address().port; r(); }); }); });
after(() => { if (server) server.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('① con il fattore acceso la password da sola non apre niente: arriva un biglietto, non una sessione', async () => {
  const r = await login('tecno', 'tecnopw');
  assert.equal(r.status, 200);
  assert.equal(r.json.mfa, 'required');
  assert.ok(typeof r.json.ticket === 'string' && r.json.ticket.length > 20);
  assert.equal(r.json.user, undefined, 'nessun utente: non è entrato');
  assert.equal(r.cookie, null, 'nessun cookie di sessione');
  assert.equal((await request('GET', '/api/auth/me')).status, 401);
  assert.equal((await login('tecno', 'sbagliata')).status, 401, 'password sbagliata: come sempre');
  const noMfa = await login('viewer', 'viewerpw');
  assert.ok(noMfa.json.ok && noMfa.cookie && !noMfa.json.mfa, 'chi non ha il fattore entra come prima');
});

test('① + ②: il codice giusto apre la sessione; lo stesso codice non si riusa; uno sbagliato no', async () => {
  resetLast();
  const t1 = (await login('tecno', 'tecnopw')).json.ticket;
  const bad = await step(t1, '000000');
  assert.deepEqual([bad.status, bad.json.code], [401, 'mfa-bad']);
  const code = codeNow(SECRET_TECH);
  const ok = await step(t1, code);
  assert.equal(ok.status, 200);
  assert.equal(ok.json.user.username, 'tecno');
  assert.ok(ok.cookie, 'ora sì, la sessione');
  assert.equal((await request('GET', '/api/auth/me', { cookie: ok.cookie })).json.user.username, 'tecno');
  // lo stesso biglietto non si riusa, e lo stesso codice non vale per un altro login
  assert.equal((await step(t1, codeNow(SECRET_TECH))).status, 429, 'biglietto consumato');
  const t2 = (await login('tecno', 'tecnopw')).json.ticket;
  assert.equal((await step(t2, code)).status, 401, 'codice già usato');
});

test('② codici di recupero: valgono una volta, anche scritti con minuscole e senza trattini', async () => {
  const t = (await login('tecno', 'tecnopw')).json.ticket;
  const ok = await step(t, 'aaaa bbbb cccc');
  assert.equal(ok.status, 200);
  assert.equal(users().find((u) => u.id === 3).mfa.recovery.length, 1, 'il codice usato è sparito');
  const t2 = (await login('tecno', 'tecnopw')).json.ticket;
  assert.equal((await step(t2, 'AAAA-BBBB-CCCC')).status, 401, 'già usato');
  assert.equal((await step(t2, 'DDDD-EEEE-FFFF')).status, 200, 'l\'altro vale');
  assert.equal(users().find((u) => u.id === 3).mfa.recovery.length, 0);
});

test('② cinque codici sbagliati bruciano il biglietto: anche quello giusto, dopo, non serve', async () => {
  resetLast();
  const t = (await login('tecno', 'tecnopw')).json.ticket;
  for (let i = 0; i < 5; i++) assert.equal((await step(t, '111111')).status, 401);
  const r = await step(t, codeNow(SECRET_TECH));
  assert.deepEqual([r.status, r.json.code], [429, 'mfa-locked']);
  assert.equal((await login('tecno', 'tecnopw')).json.mfa, 'required', 'un biglietto nuovo si può chiedere (con la password)');
});

test('① un biglietto manomesso, vuoto o di un altro tipo non apre niente', async () => {
  const t = (await login('tecno', 'tecnopw')).json.ticket;
  const [p, s] = t.split('.');
  const forged = Buffer.from(JSON.stringify({ u: 1, e: 0, n: 'x', x: Date.now() + 1e6 })).toString('base64url') + '.' + s;
  for (const bad of [forged, p + '.' + 'x'.repeat(s.length), p, '', null, 12, { a: 1 }, 'a.b.c']) {
    const r = await step(bad, codeNow(SECRET_TECH));
    assert.equal(r.status, 401, JSON.stringify(bad));
    assert.equal(r.json.code, 'mfa-expired');
  }
});

test('un cambio di password invalida i biglietti già in giro (l\'epoca)', async () => {
  resetLast();
  const t = (await login('tecno', 'tecnopw')).json.ticket;
  const adm = (await login('admin', 'adminpw')).cookie;
  const u = await request('PUT', '/api/auth/users/3', { cookie: adm, body: { password: 'nuovapw12' } });
  assert.equal(u.status, 200, u.text);
  assert.equal((await step(t, codeNow(SECRET_TECH))).status, 401, 'biglietto di prima della modifica');
  assert.equal((await login('tecno', 'nuovapw12')).json.mfa, 'required');
});

test('③ iscrizione: serve la password, il segreto non torna dopo, il codice giusto accende e dà i codici di recupero UNA volta', async () => {
  const cookie = (await login('admin', 'adminpw')).cookie;
  assert.equal((await request('POST', '/api/auth/mfa/begin', { body: { password: 'adminpw' } })).status, 401, 'senza sessione no');
  assert.equal((await request('POST', '/api/auth/mfa/begin', { cookie, body: { password: 'sbagliata' } })).status, 401);
  assert.equal((await request('POST', '/api/auth/mfa/begin', { cookie, body: {} })).status, 400);
  const b = await request('POST', '/api/auth/mfa/begin', { cookie, body: { password: 'adminpw' } });
  assert.equal(b.status, 200);
  assert.match(b.json.secret, /^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/);
  assert.match(b.json.uri, /^otpauth:\/\/totp\/InfraNet%20Pro:admin\?secret=[A-Z2-7]{32}&issuer=InfraNet%20Pro/);
  assert.equal(users().find((u) => u.id === 1).mfa, undefined, 'finché non si conferma, niente su disco');
  const secret = b.json.secret.replace(/\s/g, '');
  assert.equal((await request('POST', '/api/auth/mfa/confirm', { cookie, body: { code: '000000' } })).status, 401);
  const c = await request('POST', '/api/auth/mfa/confirm', { cookie, body: { code: codeNow(secret) } });
  assert.equal(c.status, 200);
  assert.equal(c.json.recovery.length, 10);
  const onDisk = users().find((u) => u.id === 1).mfa;
  assert.equal(onDisk.enabled, true);
  assert.equal(onDisk.secret, secret, 'il segreto sta solo nel file del server');
  assert.deepEqual(onDisk.recovery, c.json.recovery.map(totp.hashRecovery), 'di recupero solo le impronte');
  assert.ok(!JSON.stringify(onDisk).includes(c.json.recovery[0]), 'mai i codici in chiaro su disco');
  // ④ nessuna lettura riporta il segreto o le impronte
  const me = await request('GET', '/api/auth/me', { cookie });
  const lst = await request('GET', '/api/auth/users', { cookie });
  assert.equal(me.json.user.mfa, true);
  assert.equal(lst.json.find((u) => u.id === 1).mfa, true);
  for (const r of [me, lst]) assert.ok(!r.text.includes(secret) && !r.text.includes(onDisk.recovery[0]), 'segreto o impronta in una lettura');
  assert.equal((await request('POST', '/api/auth/mfa/begin', { cookie, body: { password: 'adminpw' } })).status, 409, 'già acceso');
  // ora il login dell'admin chiede il codice
  const l = await login('admin', 'adminpw');
  assert.equal(l.json.mfa, 'required');
  // ③ spegnere: password + codice
  const dcookie = (await step(l.json.ticket, codeNow(secret, 30000))).cookie;
  assert.ok(dcookie);
  const noPw = await request('POST', '/api/auth/mfa/disable', { cookie: dcookie, body: { code: c.json.recovery[0] } });
  assert.equal(noPw.status, 400);
  const badCode = await request('POST', '/api/auth/mfa/disable', { cookie: dcookie, body: { password: 'adminpw', code: '000000' } });
  assert.equal(badCode.status, 401);
  const off = await request('POST', '/api/auth/mfa/disable', { cookie: dcookie, body: { password: 'adminpw', code: c.json.recovery[0] } });
  assert.equal(off.status, 200, off.text);
  assert.equal(users().find((u) => u.id === 1).mfa, undefined);
  assert.ok((await login('admin', 'adminpw')).cookie, 'senza fattore entra con la sola password');
});

test('⑤ il reset dell\'amministratore: toglie il fattore a un altro; chi non è amministratore non può', async () => {
  const adm = (await login('admin', 'adminpw')).cookie;
  const vw = (await login('viewer', 'viewerpw')).cookie;
  assert.equal((await request('POST', '/api/auth/users/3/mfa/reset', { cookie: vw })).status, 403);
  assert.equal((await request('POST', '/api/auth/users/3/mfa/reset')).status, 401);
  assert.equal((await request('POST', '/api/auth/users/99/mfa/reset', { cookie: adm })).status, 404);
  assert.equal((await request('POST', '/api/auth/users/2/mfa/reset', { cookie: adm })).status, 400, 'chi non lo ha acceso: niente da resettare');
  const r = await request('POST', '/api/auth/users/3/mfa/reset', { cookie: adm });
  assert.equal(r.status, 200);
  assert.equal(users().find((u) => u.id === 3).mfa, undefined);
  assert.ok((await login('tecno', 'nuovapw12')).cookie, 'senza fattore entra con la password');
});

test('il registro dice chi ha acceso, spento, resettato — e nessun segreto', async () => {
  const log = JSON.parse(fs.readFileSync(path.join(TMP, 'settings-log.json'), 'utf8'));
  const what = log.map((e) => e.what);
  for (const w of ['access.mfa.enabled', 'access.mfa.disabled', 'access.mfa.reset', 'access.mfa.recovery-used']) assert.ok(what.includes(w), w);
  const text = JSON.stringify(log);
  assert.ok(!text.includes(SECRET_TECH) && !/[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}/.test(text), 'nessun segreto o codice nel registro');
  assert.deepEqual(log.find((e) => e.what === 'access.mfa.reset').fields, ['user:tecno']);
});

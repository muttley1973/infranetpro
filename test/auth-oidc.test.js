'use strict';
// L'ACCESSO CON IL PROVIDER AZIENDALE (OIDC), contro un provider FINTO su questo computer: scoperta, chiavi, scambio del codice con PKCE,
// firma dell'id_token. Il «browser» lo facciamo noi: seguiamo a mano i reindirizzamenti, con il cookie di legame.
// Quello che deve reggere:
//  ① il giro felice apre una sessione vera, con il ruolo che i gruppi danno; il ruolo più alto vince; senza ruolo e senza ripiego NON si entra;
//  ② lo stato vale una volta e solo per il browser che ha cominciato; ③ un id_token con firma, emittente, destinatario, nonce o scadenza
//     sbagliati, o con alg «none»/HS256, non apre niente; ④ chi arriva dal provider non si prende l'account locale omonimo e non ha una
//     password; ⑤ il segreto del client non torna mai (né risposte né registro) e al provider arriva solo nell'intestazione Basic;
//  ⑥ un ruolo cambiato nel provider uccide le sessioni vecchie; ⑦ le impostazioni rifiutano indirizzi non sicuri.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-oidc-'));
const UF = path.join(TMP, 'users.json');
process.env.INFRANET_USERS_FILE = UF;
process.env.INFRANET_PROJECTS_DIR = path.join(TMP, 'projects');
process.env.INFRANET_SETTINGS_FILE = path.join(TMP, 'settings.json');
process.env.SESSION_SECRET = 'fixed-test-secret';
delete process.env.INFRANET_DEV_NO_AUTH;
delete process.env.INFRANET_TRUST_PROXY;
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR, { recursive: true });
fs.writeFileSync(UF, JSON.stringify([
  { id: 1, username: 'admin', passwordHash: bcrypt.hashSync('adminpw', 4), role: 'admin', createdAt: '2026-01-01 00:00:00' },
  { id: 2, username: 'mario.rossi', passwordHash: bcrypt.hashSync('localpw99', 4), role: 'viewer', createdAt: '2026-01-01 00:00:00' },
]));

const express = require('express');
const auth = require('../auth.js');
const { verifyIdToken, resolveRole, parseProviderUrl } = require('../server/oidc.js');
const app = express();
app.use(express.json());
auth.register(app);
app.use(require('../server/routes/settings.js'));

const CLIENT_SECRET = 'segreto-del-client-ZZ9';
const CLIENT_ID = 'infranet-test';
const kp = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const kpOther = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwkPub = Object.assign(kp.publicKey.export({ format: 'jwk' }), { kid: 'k1', use: 'sig', alg: 'RS256' });
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const b64u = (b) => Buffer.from(b).toString('base64url');

let idp, idpBase, server, port;
const codes = new Map();            // code → { nonce, challenge, claims }
const seen = { tokenAuth: [], tokenBody: [], authorize: [] };
let mutate = null;                  // (header, claims) => { header, claims, key, alg } per fabbricare id_token difettosi

function sign({ header, claims, key, alg }) {
  const h = b64u(JSON.stringify(header)), c = b64u(JSON.stringify(claims));
  let sig;
  if (alg === 'RS256') sig = crypto.sign('RSA-SHA256', Buffer.from(h + '.' + c), key);
  else if (alg === 'ES256') sig = crypto.sign('SHA256', Buffer.from(h + '.' + c), { key, dsaEncoding: 'ieee-p1363' });
  else if (alg === 'HS256') sig = crypto.createHmac('sha256', CLIENT_SECRET).update(h + '.' + c).digest();
  else sig = Buffer.alloc(0);
  return h + '.' + c + '.' + b64u(sig);
}

function startIdp() {
  idp = http.createServer((req, res) => {
    const u = new URL(req.url, idpBase);
    const json = (o, st) => { res.statusCode = st || 200; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (u.pathname === '/.well-known/openid-configuration') return json({ issuer: idpBase, authorization_endpoint: idpBase + '/authorize', token_endpoint: idpBase + '/token', jwks_uri: idpBase + '/jwks', code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_basic'] });
    if (u.pathname === '/jwks') return json({ keys: [jwkPub] });
    if (u.pathname === '/token' && req.method === 'POST') {
      let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
        const f = new URLSearchParams(b);
        seen.tokenAuth.push(req.headers.authorization || ''); seen.tokenBody.push(b);
        const rec = codes.get(f.get('code')); codes.delete(f.get('code'));
        if (!rec) return json({ error: 'invalid_grant' }, 400);
        const challenge = crypto.createHash('sha256').update(f.get('code_verifier') || '').digest('base64url');
        if (challenge !== rec.challenge) return json({ error: 'invalid_grant', why: 'pkce' }, 400);
        if (req.headers.authorization !== 'Basic ' + Buffer.from(CLIENT_ID + ':' + CLIENT_SECRET).toString('base64')) return json({ error: 'invalid_client' }, 401);
        const now = Math.floor(Date.now() / 1000);
        let tok = { header: { alg: 'RS256', typ: 'JWT', kid: 'k1' }, claims: Object.assign({ iss: idpBase, aud: CLIENT_ID, sub: 'sub-1', iat: now, exp: now + 300, nonce: rec.nonce }, rec.claims), key: kp.privateKey, alg: 'RS256' };
        if (mutate) tok = mutate(tok) || tok;
        json({ access_token: 'x', token_type: 'Bearer', id_token: sign(tok) });
      });
      return;
    }
    res.statusCode = 404; res.end();
  });
  return new Promise((r) => idp.listen(0, '127.0.0.1', () => { idpBase = 'http://127.0.0.1:' + idp.address().port; r(); }));
}

function request(method, p, opts) {
  opts = opts || {};
  return new Promise((resolve, reject) => {
    const data = opts.body != null ? JSON.stringify(opts.body) : null;
    const headers = { 'Content-Type': 'application/json' };
    if (opts.cookie) headers.Cookie = opts.cookie;
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; });
      res.on('end', () => {
        let j = null; try { j = JSON.parse(b); } catch (_) { /* html */ }
        const sc = res.headers['set-cookie'] || [];
        resolve({ status: res.statusCode, json: j, text: b, location: res.headers.location || null, cookies: sc.map((c) => c.split(';')[0]), setCookie: sc });
      });
    });
    r.on('error', reject);
    if (data) r.write(data);
    r.end();
  });
}
const cookieStr = (cs) => cs.join('; ');
const users = () => JSON.parse(fs.readFileSync(UF, 'utf8'));

async function adminCookie() { const r = await request('POST', '/api/auth/login', { body: { username: 'admin', password: 'adminpw' } }); return cookieStr(r.cookies); }
const PUBLIC = () => 'http://127.0.0.1:' + port;
async function configure(patch, id) {
  const ck = await adminCookie();
  await request('PUT', '/api/settings/sso', { cookie: ck, body: { publicUrl: PUBLIC() } });
  return request('PUT', '/api/settings/sso/providers/' + (id || 'oidc'), { cookie: ck, body: patch });
}
const BASE = () => ({ enabled: true, issuer: idpBase, clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, roleClaim: 'groups', roleMap: { admin: 'infra-admins', technician: 'infra-tech\ninfra-ops', viewer: 'infra-view' }, defaultRole: '' });

// Il «browser»: /start → (provider) → /callback. `claims` = cosa il provider dirà dell'utente. Ritorna la risposta del callback.
async function sso(claims, over) {
  over = over || {};
  const st = await request('GET', '/api/auth/oidc/start?provider=' + (over.provider || 'oidc'));
  if (st.status !== 302) return { start: st };
  const loc = new URL(st.location);
  seen.authorize.push(loc);
  const code = 'code-' + crypto.randomBytes(8).toString('hex');
  codes.set(code, { nonce: loc.searchParams.get('nonce'), challenge: loc.searchParams.get('code_challenge'), claims: claims || {} });
  const state = over.state !== undefined ? over.state : loc.searchParams.get('state');
  const ck = over.cookie !== undefined ? over.cookie : cookieStr(st.cookies);
  const cb = await request('GET', '/api/auth/oidc/callback?code=' + encodeURIComponent(code) + '&state=' + encodeURIComponent(state), { cookie: ck });
  return { start: st, cb, state, ck, code };
}
const ok = (r) => r.cb && r.cb.status === 200 && /http-equiv="refresh"/.test(r.cb.text);
const fail = (r) => (r.cb && r.cb.status === 302 && /^\/login\?sso=/.test(r.cb.location)) ? r.cb.location.slice('/login?sso='.length) : null;

before(async () => {
  await startIdp();
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', () => { port = server.address().port; r(); }); });
});
after(() => { if (server) server.close(); if (idp) idp.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('spento: il pulsante non c\'è e /start rimanda al login con «off»', async () => {
  const c = await request('GET', '/api/auth/oidc/config');
  assert.deepEqual(c.json, { ok: true, enabled: false, providers: [] });
  for (const q of ['', '?provider=oidc', '?provider=google', '?provider=__proto__']) {
    const s = await request('GET', '/api/auth/oidc/start' + q);
    assert.deepEqual([s.status, s.location], [302, '/login?sso=off'], q);
  }
});

test('⑦ le impostazioni: indirizzi non sicuri rifiutati, acceso solo se completo, segreto mai in chiaro', async () => {
  const ck = await adminCookie();
  const put = (b, id) => request('PUT', '/api/settings/sso/providers/' + (id || 'oidc'), { cookie: ck, body: b });
  const shared = (b) => request('PUT', '/api/settings/sso', { cookie: ck, body: b });
  assert.equal((await put({ issuer: 'http://idp.example.com' })).json.error, 'issuer', 'http fuori da questo computer no');
  assert.equal((await put({ issuer: 'javascript:alert(1)' })).json.error, 'issuer');
  assert.equal((await shared({ publicUrl: 'ftp://x' })).json.error, 'publicUrl');
  assert.equal((await put({ enabled: true })).json.error, 'incomplete', 'senza indirizzo pubblico né emittente');
  assert.equal((await put({ enabled: true }, 'nonesiste')).json.error, 'provider');
  assert.equal((await shared({ publicUrl: PUBLIC() })).status, 200);
  const miss = await put({ enabled: true, clientId: 'x' });
  assert.deepEqual([miss.json.error, miss.json.field], ['incomplete', 'issuer'], 'dice cosa manca');
  assert.equal((await put({ enabled: true, clientId: 'x' }, 'microsoft')).json.field, 'tenant');
  assert.equal((await put({ enabled: true, clientId: 'x', tenant: 'common' }, 'microsoft')).json.field, 'tenant', 'common non va: ogni directory firma con un emittente suo');
  const r = await put(BASE());
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.settings.providers.oidc.clientSecretSet, true);
  assert.deepEqual(r.json.settings.providers.oidc.roleMap.technician, ['infra-tech', 'infra-ops']);
  assert.equal(r.json.settings.catalog.length, 7);
  const g = await request('GET', '/api/settings', { cookie: ck });
  assert.ok(!g.text.includes(CLIENT_SECRET) && !r.text.includes(CLIENT_SECRET), 'il segreto non torna');
  assert.equal(g.json.settings.sso.providers.oidc.clientSecretSet, true);
  assert.equal((await request('PUT', '/api/settings/sso/providers/oidc', { body: {} })).status, 401);
  const vw = await request('POST', '/api/auth/login', { body: { username: 'mario.rossi', password: 'localpw99' } });
  assert.equal((await request('PUT', '/api/settings/sso/providers/oidc', { cookie: cookieStr(vw.cookies), body: {} })).status, 403, 'solo l\'amministratore');
  assert.deepEqual((await request('GET', '/api/auth/oidc/config')).json, { ok: true, enabled: true, providers: [{ id: 'oidc', label: '' }] });
});

test('«Prova»: legge scoperta e chiavi e dice l\'indirizzo di ritorno; un provider che non c\'è dà un codice, mai il testo grezzo', async () => {
  const ck = await adminCookie();
  const url = '/api/settings/sso/providers/oidc/test';
  const r = await request('POST', url, { cookie: ck, body: {} });
  assert.equal(r.json.ok, true, r.text);
  assert.equal(r.json.redirectUri, PUBLIC() + '/api/auth/oidc/callback');
  assert.equal(r.json.keys, 1);
  const bad = await request('POST', url, { cookie: ck, body: { config: { issuer: 'http://127.0.0.1:1' } } });
  assert.equal(bad.json.ok, false);
  assert.equal(bad.json.code, 'network');
  assert.ok(!bad.text.includes(CLIENT_SECRET));
  assert.equal((await request('POST', '/api/settings/sso/providers/nonesiste/test', { cookie: ck, body: {} })).status, 404);
});

test('① il giro felice: PKCE, Basic al provider, sessione vera col ruolo dai gruppi; pagina che riparte, non un 302', async () => {
  const r = await sso({ sub: 'sub-1', preferred_username: 'anna', groups: ['infra-view', 'altro'] });
  assert.ok(ok(r), r.cb && r.cb.text);
  const u = seen.authorize[seen.authorize.length - 1];
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.equal(u.searchParams.get('redirect_uri'), 'http://127.0.0.1:' + port + '/api/auth/oidc/callback');
  assert.equal(u.searchParams.get('scope'), 'openid profile email');
  assert.match(r.start.setCookie[0], /infranet\.oidc=/);
  assert.match(r.start.setCookie[0], /SameSite=Lax/i);
  assert.match(r.start.setCookie[0], /HttpOnly/i);
  const sess = cookieStr(r.cb.cookies.filter((c) => c.startsWith('infranet.sid=')));
  const me = await request('GET', '/api/auth/me', { cookie: sess });
  assert.equal(me.json.user.username, 'anna');
  assert.equal(me.json.user.role, 'viewer');
  assert.ok(seen.tokenAuth[seen.tokenAuth.length - 1].startsWith('Basic '), 'il segreto va solo nell\'intestazione Basic');
  assert.ok(!seen.tokenBody[seen.tokenBody.length - 1].includes(CLIENT_SECRET));
  const rec = users().find((x) => x.username === 'anna');
  assert.deepEqual(rec.sso, { issuer: idpBase, sub: 'sub-1', provider: 'oidc' });
  // ④ nessuna password nota
  assert.equal((await request('POST', '/api/auth/login', { body: { username: 'anna', password: '' } })).status, 400);
  assert.equal((await request('POST', '/api/auth/login', { body: { username: 'anna', password: 'qualunque-cosa' } })).status, 401);
  const adm = await adminCookie();
  assert.equal((await request('GET', '/api/auth/users', { cookie: adm })).json.find((x) => x.username === 'anna').sso, true);
});

test('① il ruolo più alto vince; senza corrispondenza NON si entra; con un ruolo di ripiego sì', async () => {
  const a = await sso({ sub: 'sub-2', preferred_username: 'capo', groups: ['infra-view', 'infra-ops', 'infra-admins'] });
  assert.ok(ok(a));
  assert.equal(users().find((x) => x.username === 'capo').role, 'admin');
  const t = await sso({ sub: 'sub-3', preferred_username: 'tecno', groups: ['infra-ops'] });
  assert.ok(ok(t));
  const tu = users().find((x) => x.username === 'tecno');
  assert.deepEqual([tu.role, tu.editProjects], ['technician', []]);
  const before = users().length;
  const n = await sso({ sub: 'sub-4', preferred_username: 'estraneo', groups: ['contabilita'] });
  assert.equal(fail(n), 'no-role');
  assert.equal(users().length, before, 'nessun account creato');
  await configure({ defaultRole: 'viewer' });
  const d = await sso({ sub: 'sub-4', preferred_username: 'estraneo', groups: ['contabilita'] });
  assert.ok(ok(d));
  assert.equal(users().find((x) => x.username === 'estraneo').role, 'viewer');
  await configure({ defaultRole: '' });
  const log = JSON.parse(fs.readFileSync(path.join(TMP, 'settings-log.json'), 'utf8'));
  assert.ok(log.some((e) => e.what === 'access.sso.created'));
  assert.ok(log.some((e) => e.what === 'access.sso.login' && e.ok === false && e.code === 'no-role'));
});

test('④ chi arriva dal provider non si prende l\'account locale omonimo: prende un nome libero', async () => {
  const r = await sso({ sub: 'sub-5', preferred_username: 'mario.rossi', groups: ['infra-admins'] });
  assert.ok(ok(r));
  const all = users();
  assert.equal(all.find((x) => x.username === 'mario.rossi').role, 'viewer', 'l\'account locale è com\'era');
  assert.equal(all.find((x) => x.username === 'mario.rossi').sso, undefined);
  assert.equal(all.find((x) => x.sso && x.sso.sub === 'sub-5').username, 'mario.rossi~sso');
  const sess = cookieStr(r.cb.cookies.filter((c) => c.startsWith('infranet.sid=')));
  assert.equal((await request('GET', '/api/auth/me', { cookie: sess })).json.user.username, 'mario.rossi~sso');
  // lo stesso (emittente, sub) è lo stesso account anche se il nome nel provider cambia
  const again = await sso({ sub: 'sub-5', preferred_username: 'altro-nome', groups: ['infra-admins'] });
  assert.ok(ok(again));
  assert.equal(users().filter((x) => x.sso && x.sso.sub === 'sub-5').length, 1);
});

test('② lo stato vale una volta e solo per il browser che ha cominciato', async () => {
  const a = await sso({ sub: 'sub-6', groups: ['infra-view'] });
  assert.ok(ok(a));
  // stesso state di nuovo (il codice è bruciato, ma comunque lo stato non esiste più)
  const re = await request('GET', '/api/auth/oidc/callback?code=x&state=' + encodeURIComponent(a.state), { cookie: a.ck });
  assert.equal(re.location, '/login?sso=state');
  assert.equal(fail(await sso({ sub: 'sub-6', groups: ['infra-view'] }, { cookie: '' })), 'state', 'senza il cookie di legame');
  assert.equal(fail(await sso({ sub: 'sub-6', groups: ['infra-view'] }, { cookie: 'infranet.oidc=altro' })), 'state', 'con un cookie altrui');
  assert.equal(fail(await sso({ sub: 'sub-6', groups: ['infra-view'] }, { state: 'inventato' })), 'state');
  const err = await request('GET', '/api/auth/oidc/callback?error=access_denied&state=zzz');
  assert.equal(err.location, '/login?sso=state');
});

test('③ id_token difettosi: firma, emittente, destinatario, nonce, scadenza, alg none/HS256 — nessuna sessione', async () => {
  const cases = {
    'firma di un\'altra chiave': (t) => Object.assign(t, { key: kpOther.privateKey }),
    'emittente': (t) => { t.claims.iss = 'http://127.0.0.1:1'; return t; },
    'destinatario': (t) => { t.claims.aud = 'un-altro-client'; return t; },
    'scaduto': (t) => { t.claims.exp = Math.floor(Date.now() / 1000) - 3600; return t; },
    'nonce': (t) => { t.claims.nonce = 'altro'; return t; },
    'senza nonce': (t) => { delete t.claims.nonce; return t; },
    'alg none': (t) => { t.header.alg = 'none'; t.alg = 'none'; return t; },
    'HS256 col segreto del client': (t) => { t.header.alg = 'HS256'; t.alg = 'HS256'; return t; },
    'kid sconosciuto': (t) => { t.header.kid = 'ignoto'; return t; },
    'senza sub': (t) => { delete t.claims.sub; return t; },
  };
  const before = users().length;
  try {
    for (const [name, fn] of Object.entries(cases)) {
      mutate = fn;
      const r = await sso({ sub: 'sub-bad', preferred_username: 'intruso', groups: ['infra-admins'] });
      assert.ok(/^(idtoken|nonce)$/.test(fail(r) || ''), name + ' → ' + (r.cb && r.cb.location));
      assert.equal(r.cb.cookies.filter((c) => c.startsWith('infranet.sid=')).length, 0, name + ': nessuna sessione');
    }
  } finally { mutate = null; }
  assert.equal(users().length, before, 'nessun account creato da un token difettoso');
});

test('⑥ un ruolo cambiato nel provider uccide le sessioni vecchie di quell\'account', async () => {
  const a = await sso({ sub: 'sub-7', preferred_username: 'luca', groups: ['infra-admins'] });
  const old = cookieStr(a.cb.cookies.filter((c) => c.startsWith('infranet.sid=')));
  assert.equal((await request('GET', '/api/auth/me', { cookie: old })).status, 200);
  const b = await sso({ sub: 'sub-7', preferred_username: 'luca', groups: ['infra-view'] });
  assert.ok(ok(b));
  assert.equal(users().find((x) => x.username === 'luca').role, 'viewer');
  assert.equal((await request('GET', '/api/auth/me', { cookie: old })).status, 401, 'la sessione da amministratore è morta');
  const fresh = cookieStr(b.cb.cookies.filter((c) => c.startsWith('infranet.sid=')));
  assert.equal((await request('GET', '/api/auth/me', { cookie: fresh })).json.user.role, 'viewer');
});

test('⑤ il segreto del client non è mai nel registro né nel file utenti; l\'accesso locale resta', async () => {
  const log = fs.readFileSync(path.join(TMP, 'settings-log.json'), 'utf8');
  assert.ok(!log.includes(CLIENT_SECRET));
  assert.ok(!fs.readFileSync(UF, 'utf8').includes(CLIENT_SECRET));
  const sv = JSON.parse(log).find((e) => e.what === 'access.sso.save' && e.secrets);
  assert.ok(sv && Array.isArray(sv.fields) && sv.secrets.includes('clientSecret:replaced'));
  const l = await request('POST', '/api/auth/login', { body: { username: 'mario.rossi', password: 'localpw99' } });
  assert.equal(l.status, 200, 'la password locale funziona ancora');
});

test('unità: verifyIdToken con ES256, ruolo da un claim annidato, indirizzi del provider', () => {
  const jwk = Object.assign(ec.publicKey.export({ format: 'jwk' }), { kid: 'e1', use: 'sig' });
  const now = Math.floor(Date.now() / 1000);
  const claims = { iss: 'https://idp.example/', aud: ['c1'], sub: 's', exp: now + 60, iat: now, nonce: 'n1' };
  const tok = sign({ header: { alg: 'ES256', kid: 'e1' }, claims, key: ec.privateKey, alg: 'ES256' });
  assert.equal(verifyIdToken(tok, { keys: [jwk], issuer: 'https://idp.example', clientId: 'c1', nonce: 'n1' }).sub, 's');
  assert.throws(() => verifyIdToken(tok, { keys: [jwk], issuer: 'https://idp.example', clientId: 'c1', nonce: 'n2' }), { code: 'nonce' });
  const two = Object.assign({}, claims, { aud: ['c1', 'c2'] });
  const t2 = sign({ header: { alg: 'ES256', kid: 'e1' }, claims: two, key: ec.privateKey, alg: 'ES256' });
  assert.throws(() => verifyIdToken(t2, { keys: [jwk], issuer: 'https://idp.example', clientId: 'c1', nonce: 'n1' }), { code: 'idtoken' }, 'più destinatari senza azp');
  assert.equal(resolveRole({ realm_access: { roles: ['x', 'ops'] } }, { roleClaim: 'realm_access.roles', roleMap: { admin: [], technician: ['ops'], viewer: [] }, defaultRole: '' }), 'technician');
  assert.equal(resolveRole({ groups: 'infra-admins' }, { roleClaim: 'groups', roleMap: { admin: ['infra-admins'], technician: [], viewer: [] }, defaultRole: '' }), 'admin', 'un claim stringa');
  assert.equal(resolveRole({}, { roleClaim: 'groups', roleMap: { admin: ['g'], technician: [], viewer: [] }, defaultRole: '' }), null);
  assert.equal(parseProviderUrl('https://idp.example.com/realms/x').hostname, 'idp.example.com');
  for (const bad of ['http://idp.example.com', 'ftp://x', 'https://u:p@x.com', 'nonsense', '', null]) assert.equal(parseProviderUrl(bad), null, String(bad));
  assert.ok(parseProviderUrl('http://localhost:8080/realms/x'));
});

test('⑧ l\'accesso aziendale riporta alla pagina chiesta, e mai fuori da InfraNet', async () => {
  const go = async (next) => {
    const st = await request('GET', '/api/auth/oidc/start?provider=oidc&next=' + encodeURIComponent(next));
    const loc = new URL(st.location);
    const code = 'code-' + crypto.randomBytes(8).toString('hex');
    codes.set(code, { nonce: loc.searchParams.get('nonce'), challenge: loc.searchParams.get('code_challenge'), claims: { sub: 'sub-next', preferred_username: 'nina', groups: ['infra-view'] } });
    return request('GET', '/api/auth/oidc/callback?code=' + code + '&state=' + encodeURIComponent(loc.searchParams.get('state')), { cookie: cookieStr(st.cookies) });
  };
  assert.match((await go('/q/abc?x=1&y=2')).text, /content="0;url=\/q\/abc\?x=1&amp;y=2"/);
  assert.match((await go('https://example.com')).text, /content="0;url=\/"/);
});

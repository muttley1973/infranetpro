'use strict';
// I PROVIDER DELL'ACCESSO — Microsoft, Google (e gli altri OpenID) contro un «internet» finto: il modulo server/oidc.js parla con
// i loro indirizzi veri, ma la rete è una funzione `fetch` nostra. Quello che deve reggere:
//  ① Google: emittente fisso (anche scritto senza «https://», come fa Google), ruolo dal dominio `hd` o dall'e-mail VERIFICATA;
//  ② Microsoft: l'emittente è della directory; un token firmato per un'altra directory non entra;
//  ③ AWS Cognito: l'emittente dipende da regione e pool; i campi sbagliati sono rifiutati e il catalogo dice cosa manca;
//  ④ una e-mail non verificata non dà MAI un dominio: né ruolo né ingresso; ⑤ l'elenco dei domini ammessi vale anche col ruolo di ripiego;
//  ⑥ più provider accesi insieme: senza dire quale non si parte; lo stesso `sub` di due provider sono due account.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const express = require('express');
const { createOidc, normalizeClaims, domainAllowed } = require('../server/oidc.js');
const providers = require('../server/oidc-providers.js');

const kp = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = Object.assign(kp.publicKey.export({ format: 'jwk' }), { kid: 'k1', use: 'sig' });
const b64u = (b) => Buffer.from(b).toString('base64url');
const TENANT = '11111111-2222-3333-4444-555555555555';
const OTHER_TENANT = '99999999-2222-3333-4444-555555555555';

const WORLD = {   // l'«internet»: dove sta ciascun provider
  google: { issuer: 'https://accounts.google.com', auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token', jwks: 'https://www.googleapis.com/oauth2/v3/certs' },
  microsoft: { issuer: 'https://login.microsoftonline.com/' + TENANT + '/v2.0', auth: 'https://login.microsoftonline.com/' + TENANT + '/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/' + TENANT + '/oauth2/v2.0/token', jwks: 'https://login.microsoftonline.com/' + TENANT + '/discovery/v2.0/keys' },
};
let tokenCalls = [];          // cosa è arrivato agli endpoint dei token
let nextToken = null;         // (host) → { iss, claims } da firmare
const codes = new Map();

function fakeFetch(url, opts) {
  const u = String(url);
  const reply = (obj, st) => Promise.resolve({ status: st || 200, text: () => Promise.resolve(JSON.stringify(obj)) });
  for (const [name, w] of Object.entries(WORLD)) {
    if (u === w.issuer + '/.well-known/openid-configuration') return reply({ issuer: name === 'google' ? 'https://accounts.google.com' : w.issuer, authorization_endpoint: w.auth, token_endpoint: w.token, jwks_uri: w.jwks, code_challenge_methods_supported: ['S256'] });
    if (u === w.jwks) return reply({ keys: [jwk] });
    if (u === w.token) {
      const f = new URLSearchParams(opts.body);
      tokenCalls.push({ name, auth: (opts.headers || {}).Authorization || '', form: f });
      const rec = codes.get(f.get('code')); codes.delete(f.get('code'));
      if (!rec) return reply({ error: 'invalid_grant' }, 400);
      const now = Math.floor(Date.now() / 1000);
      const claims = Object.assign({ iss: w.issuer, aud: rec.clientId, sub: 's1', iat: now, exp: now + 300, nonce: rec.nonce }, nextToken ? nextToken.claims : {});
      const h = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1' })), c = b64u(JSON.stringify(claims));
      return reply({ id_token: h + '.' + c + '.' + b64u(crypto.sign('RSA-SHA256', Buffer.from(h + '.' + c), kp.privateKey)) });
    }
  }
  return Promise.reject(new Error('rete finta: ' + u));
}

let CONFIG, USERS, LOG, server, port, mod;
const base = (over) => Object.assign({ enabled: true, clientId: 'cid', clientSecret: 'sec', label: '', scopes: '', roleClaim: 'hd', roleMap: { admin: [], technician: [], viewer: ['azienda.it'] }, defaultRole: '', allowedDomains: [], issuer: '', tenant: '', region: '', poolId: '' }, over);
function reset() {
  USERS = [];
  LOG = [];
  tokenCalls = []; nextToken = null; codes.clear();
  CONFIG = { publicUrl: 'http://127.0.0.1:' + port, providers: { google: base({}), microsoft: base({ enabled: false, tenant: TENANT, roleClaim: 'groups', roleMap: { admin: [], technician: [], viewer: ['gruppo-vista'] } }) } };
}

function request(method, p, opts) {
  opts = opts || {};
  return new Promise((resolve, reject) => {
    const headers = {};
    if (opts.cookie) headers.Cookie = opts.cookie;
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode, text: b, location: res.headers.location || null, cookies: (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]), setCookie: res.headers['set-cookie'] || [] }));
    });
    r.on('error', reject); r.end();
  });
}

// «Il browser»: /start → il provider → ritorno (GET). Ritorna cosa è successo.
async function login(provider, claims, over) {
  over = over || {};
  const st = await request('GET', '/api/auth/oidc/start?provider=' + provider);
  if (st.status !== 302) return { st };
  const loc = new URL(st.location);
  const code = 'c-' + crypto.randomBytes(6).toString('hex');
  codes.set(code, { nonce: loc.searchParams.get('nonce'), clientId: CONFIG.providers[provider].clientId });
  nextToken = { claims };
  const cookie = over.cookie !== undefined ? over.cookie : st.cookies.join('; ');
  const state = loc.searchParams.get('state');
  const cb = await request('GET', '/api/auth/oidc/callback?code=' + code + '&state=' + encodeURIComponent(state), { cookie });
  return { st, loc, cb };
}
const entered = (r) => r.cb && r.cb.status === 200 && /http-equiv="refresh"/.test(r.cb.text);
const failed = (r) => (r.cb && r.cb.status === 302 && /^\/login\?sso=/.test(r.cb.location)) ? r.cb.location.slice('/login?sso='.length) : null;

before(async () => {
  const app = express();
  mod = createOidc({
    fetch: fakeFetch,
    getConfig: () => CONFIG,
    loadUsers: () => USERS, saveUsers: (u) => { USERS = u; }, nextId: (u) => u.length + 1,
    unusablePasswordHash: () => 'x'.repeat(60),
    openSession: (req, res, user, epoch, onOpen) => onOpen(),
    epochOf: () => 0, bumpEpoch: () => {}, log: (e) => LOG.push(e),
  });
  mod.registerPublic(app);
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', () => { port = server.address().port; r(); }); });
  reset();
});
after(() => { if (server) server.close(); });

test('① Google: emittente fisso (anche senza «https://»), ruolo dal dominio hd, nome dall\'e-mail', async () => {
  reset();
  const r = await login('google', { iss: 'accounts.google.com', sub: 'g-1', email: 'anna@azienda.it', email_verified: true, hd: 'azienda.it' });
  assert.ok(entered(r), r.cb.text);
  assert.equal(r.loc.host, 'accounts.google.com');
  assert.equal(r.loc.searchParams.get('scope'), 'openid profile email');
  assert.equal(r.loc.searchParams.get('response_mode'), null);
  assert.equal(r.loc.searchParams.get('code_challenge_method'), 'S256');
  assert.deepEqual(USERS.map((u) => [u.username, u.role, u.sso.provider, u.sso.issuer]), [['anna@azienda.it', 'viewer', 'google', 'https://accounts.google.com']]);
  assert.match(tokenCalls[0].auth, /^Basic /);
  // un dominio non in elenco, anche con un account Google vero, non entra
  const o = await login('google', { sub: 'g-2', email: 'x@altro.com', email_verified: true, hd: 'altro.com' });
  assert.equal(failed(o), 'no-role');
  assert.equal(USERS.length, 1);
});

test('④ ⑤ l\'e-mail non verificata non dà un dominio; i domini ammessi valgono anche con il ruolo di ripiego', async () => {
  reset();
  CONFIG.providers.google = base({ roleClaim: 'email_domain', roleMap: { admin: [], technician: [], viewer: ['azienda.it'] } });
  const unv = await login('google', { sub: 'g-3', email: 'chiunque@azienda.it', email_verified: false });
  assert.equal(failed(unv), 'no-role', 'un\'e-mail scritta a mano non vale');
  assert.equal(failed(await login('google', { sub: 'g-3b', email: 'chiunque@azienda.it' })), 'no-role', 'senza il campo, non verificata');
  const ok = await login('google', { sub: 'g-4', email: 'Mario@Azienda.IT', email_verified: true });
  assert.ok(entered(ok));
  // ruolo di ripiego + domini ammessi: entra solo chi è di quel dominio, e verificato
  reset();
  CONFIG.providers.google = base({ roleClaim: 'hd', roleMap: { admin: [], technician: [], viewer: [] }, defaultRole: 'viewer', allowedDomains: ['@Azienda.it'] });
  assert.equal(failed(await login('google', { sub: 'a', email: 'a@gmail.com', email_verified: true })), 'no-role', 'ripiego, ma dominio fuori elenco');
  assert.equal(failed(await login('google', { sub: 'b', email: 'b@azienda.it', email_verified: false })), 'no-role', 'dominio giusto ma e-mail non verificata');
  assert.ok(entered(await login('google', { sub: 'c', email: 'c@azienda.it', email_verified: true })));
  assert.equal(USERS.length, 1);
  assert.equal(USERS[0].role, 'viewer');
  // senza elenco e con il ripiego, entra chiunque abbia un account: è una scelta dell'amministratore, e va fatta apposta
  CONFIG.providers.google.allowedDomains = [];
  assert.ok(entered(await login('google', { sub: 'd', email: 'd@gmail.com', email_verified: true })));
});

test('unità: normalizeClaims e domainAllowed', () => {
  assert.equal(normalizeClaims({ email: 'a@B.com', email_verified: 'true' }).email_domain, 'b.com', 'certi provider mandano «true» come stringa');
  assert.equal(normalizeClaims({ email: 'a@b.com', email_verified: 'false' }).email_domain, undefined);
  assert.equal(normalizeClaims({ email: 'non-una-mail', email_verified: true }).email_domain, undefined);
  assert.equal(normalizeClaims({ email_domain: 'evil.com', email: 'a@b.com' }).email_domain, undefined, 'un claim chiamato email_domain dal provider non conta');
  assert.equal(domainAllowed({}, { allowedDomains: [] }), true);
  assert.equal(domainAllowed({ email_domain: 'a.it' }, { allowedDomains: ['A.IT'] }), true);
  assert.equal(domainAllowed({}, { allowedDomains: ['a.it'] }), false);
});

test('② Microsoft: l\'emittente è della directory; un token di un\'altra directory non entra', async () => {
  reset();
  CONFIG.providers.microsoft.enabled = true; CONFIG.providers.google.enabled = false;
  const r = await login('microsoft', { sub: 'm-1', preferred_username: 'luisa@azienda.it', groups: ['gruppo-vista', 'altro'] });
  assert.ok(entered(r), r.cb.text);
  assert.equal(r.loc.host, 'login.microsoftonline.com');
  assert.ok(r.loc.pathname.startsWith('/' + TENANT + '/'));
  assert.deepEqual(USERS.map((u) => [u.username, u.role, u.sso.provider]), [['luisa@azienda.it', 'viewer', 'microsoft']]);
  const bad = await login('microsoft', { sub: 'm-2', preferred_username: 'x@y', groups: ['gruppo-vista'], iss: 'https://login.microsoftonline.com/' + OTHER_TENANT + '/v2.0' });
  assert.equal(failed(bad), 'idtoken');
  assert.equal(USERS.length, 1);
});

test('③ AWS Cognito e il catalogo: campi sbagliati rifiutati, il catalogo dice cosa manca, e Apple non c\'è', () => {
  assert.equal(providers.resolve('aws', { clientId: 'a', region: 'eu-west-1', poolId: 'eu-west-1_AbC123' }).issuer, 'https://cognito-idp.eu-west-1.amazonaws.com/eu-west-1_AbC123');
  assert.equal(providers.resolve('aws', { clientId: 'a', region: 'EU', poolId: 'x' }).error, 'region');
  assert.equal(providers.resolve('aws', { clientId: 'a', region: 'eu-west-1', poolId: 'zzz' }).error, 'poolId');
  assert.equal(providers.resolve('aws', { region: 'eu-west-1', poolId: 'eu-west-1_AbC123' }).error, 'clientId');
  assert.equal(providers.resolve('okta', { clientId: 'a' }).error, 'issuer');
  assert.equal(providers.resolve('okta', { clientId: 'a', issuer: 'https://x.okta.com/oauth2/default/' }).issuer, 'https://x.okta.com/oauth2/default');
  assert.equal(providers.resolve('nope', {}).error, 'provider');
  assert.equal(providers.resolve('__proto__', {}).error, 'provider');
  assert.equal(providers.resolve('apple', { clientId: 'a' }).error, 'provider', 'Apple è stato tolto: su una rete privata non è utilizzabile');
  assert.deepEqual(providers.IDS, ['microsoft', 'google', 'aws', 'oidc', 'authentik', 'keycloak', 'okta']);
});

test('il ritorno è solo GET: nessuna rotta POST senza sessione da attaccare', async () => {
  const r = await request('POST', '/api/auth/oidc/callback');
  assert.ok(r.status === 404, 'status ' + r.status);
});

test('⑥ più provider insieme: senza dire quale non si parte; lo stesso sub di due provider sono due account', async () => {
  reset();
  CONFIG.providers.microsoft.enabled = true;
  const cfg = JSON.parse((await request('GET', '/api/auth/oidc/config')).text);
  assert.deepEqual(cfg.providers.map((p) => p.id), ['microsoft', 'google']);
  assert.equal(JSON.stringify(cfg).includes('sec'), false, 'nessun segreto nella pagina di login');
  assert.equal((await request('GET', '/api/auth/oidc/start')).location, '/login?sso=off', 'ambiguo');
  assert.equal((await request('GET', '/api/auth/oidc/start?provider=aws')).location, '/login?sso=off', 'spento');
  assert.ok(entered(await login('google', { sub: 'same', email: 'a@azienda.it', email_verified: true, hd: 'azienda.it' })));
  assert.ok(entered(await login('microsoft', { sub: 'same', preferred_username: 'a@azienda.it', groups: ['gruppo-vista'] })));
  assert.equal(USERS.length, 2);
  assert.notEqual(USERS[0].username, USERS[1].username, 'nomi diversi anche se uguali nel provider');
});

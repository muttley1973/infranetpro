'use strict';
// ============================================================
//  server/oidc.js — l'accesso con il provider dell'azienda (OpenID Connect, «Authorization Code» + PKCE).
//
//  Il giro: /api/auth/oidc/start → il provider (l'utente si autentica LÀ, con i suoi mezzi: password, codice, carta) → /api/auth/oidc/callback
//  → qui si scambia il codice per l'id_token, se ne VERIFICA la firma (RS256/ES256, chiavi dal JWKS del provider), l'emittente, il
//  destinatario (aud), la scadenza e il nonce → si leggono i gruppi/ruoli, si traducono in un ruolo di InfraNet → si apre la SESSIONE.
//
//  Regole che non si negoziano:
//    • lo stato (state, nonce, verificatore PKCE) sta SUL SERVER, a perdere dopo un uso o 10 minuti; al browser va solo un cookie di
//      legame (Lax: la ripartenza dal provider è una navigazione fra siti, un cookie Strict non partirebbe);
//    • l'account si riconosce da (emittente, sub), MAI dal nome: chi arriva dal provider non può prendersi l'account locale omonimo;
//    • nessun ruolo corrispondente e nessun ruolo di ripiego → NON si entra (default-deny);
//    • l'accesso locale con nome e password non si tocca; un account SSO ha una password che nessuno conosce;
//    • l'indirizzo del provider lo mette l'amministratore: https obbligatorio (http solo su questo computer), niente redirect seguiti,
//      risposte con un tetto di dimensione e di tempo; il segreto del client non esce mai e non va nei messaggi d'errore;
//    • il registro delle Impostazioni riceve solo ciò che conta (un account creato, un ruolo cambiato, un accesso negato per mancanza di ruolo):
//      NON ogni accesso né ogni tentativo fallito, o chiunque potrebbe riempirlo (tiene gli ultimi 200);
//    • la risposta al callback è una pagina che riparte da sola (meta refresh), non un 302: un 302 resta «fra siti» e il cookie
//      di sessione Strict non verrebbe mandato alla pagina iniziale.
// ============================================================
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');

const PENDING_TTL_MS = 10 * 60 * 1000;
const PENDING_MAX = 500;
const DISCOVERY_TTL_MS = 10 * 60 * 1000;
const MAX_BODY = 1024 * 1024;
const HTTP_TIMEOUT_MS = 8000;
const LEEWAY_S = 60;
const ROLE_RANK = { viewer: 1, technician: 2, admin: 3 };
const ALGS = ['RS256', 'ES256'];
const CODES = ['config', 'discovery', 'jwks', 'network', 'token', 'idtoken', 'nonce', 'state', 'idp', 'no-role', 'off'];

class OidcError extends Error { constructor(code, msg) { super(msg || code); this.code = code; } }

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const sha256b64u = (s) => b64u(crypto.createHash('sha256').update(s).digest());

/** Un indirizzo del provider ammesso: https, oppure http SOLO su questo computer (prove e sviluppo). Ritorna l'URL o null. */
function parseProviderUrl(v) {
  if (typeof v !== 'string') return null;
  let u; try { u = new URL(v.trim()); } catch (_) { return null; }
  const loop = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) || u.hostname.endsWith('.localhost');
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loop)) return null;
  if (u.username || u.password || u.hash) return null;
  return u;
}

async function _http(fetchImpl, url, opts) {
  let res;
  try {
    res = await fetchImpl(url, Object.assign({ redirect: 'manual', signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) }, opts || {}));
  } catch (e) { throw new OidcError('network', 'network'); }
  if (res.status >= 300 && res.status < 400) throw new OidcError('network', 'redirect');
  const text = await res.text();
  if (text.length > MAX_BODY) throw new OidcError('network', 'too-large');
  let json = null; try { json = JSON.parse(text); } catch (_) { /* non JSON */ }
  return { status: res.status, json };
}

// ── JWT ────────────────────────────────────────────────────────────────────
function _decodeJwt(token) {
  if (typeof token !== 'string' || token.length > 16384) throw new OidcError('idtoken', 'format');
  const parts = token.split('.');
  if (parts.length !== 3) throw new OidcError('idtoken', 'format');
  let header, claims;
  try { header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); }
  catch (_) { throw new OidcError('idtoken', 'format'); }
  if (!header || typeof header !== 'object' || !claims || typeof claims !== 'object') throw new OidcError('idtoken', 'format');
  return { header, claims, signed: parts[0] + '.' + parts[1], sig: Buffer.from(parts[2], 'base64url') };
}

function _verifySignature(jwt, jwk) {
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  if (jwt.header.alg === 'RS256') return crypto.verify('RSA-SHA256', Buffer.from(jwt.signed), key, jwt.sig);
  if (jwt.header.alg === 'ES256') return crypto.verify('SHA256', Buffer.from(jwt.signed), { key, dsaEncoding: 'ieee-p1363' }, jwt.sig);
  return false;
}

/**
 * Verifica un id_token contro un elenco di chiavi (JWKS). Lancia OidcError('idtoken'|'nonce'). Solo RS256/ES256: `none` e le HMAC
 * (che userebbero il segreto del client come chiave) non esistono qui. Ritorna i claims.
 */
function verifyIdToken(token, { keys, issuer, clientId, nonce, now }) {
  const jwt = _decodeJwt(token);
  if (!ALGS.includes(jwt.header.alg)) throw new OidcError('idtoken', 'alg');
  const cands = (keys || []).filter((k) => k && typeof k === 'object' && (!k.use || k.use === 'sig')
    && (jwt.header.kid === undefined ? true : k.kid === jwt.header.kid)
    && (jwt.header.alg === 'RS256' ? k.kty === 'RSA' : k.kty === 'EC' && k.crv === 'P-256'));
  if (!cands.length) throw new OidcError('idtoken', 'kid');
  let ok = false;
  for (const k of cands) { try { if (_verifySignature(jwt, k)) { ok = true; break; } } catch (_) { /* chiave illeggibile: si prova la prossima */ } }
  if (!ok) throw new OidcError('idtoken', 'signature');
  const c = jwt.claims, nowS = Math.floor((now === undefined ? Date.now() : now) / 1000);
  if (typeof c.iss !== 'string' || c.iss.replace(/\/+$/, '') !== String(issuer).replace(/\/+$/, '')) throw new OidcError('idtoken', 'iss');
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!aud.includes(clientId)) throw new OidcError('idtoken', 'aud');
  if (aud.length > 1 && c.azp !== clientId) throw new OidcError('idtoken', 'azp');
  if (!Number.isFinite(c.exp) || c.exp + LEEWAY_S < nowS) throw new OidcError('idtoken', 'exp');
  if (c.nbf !== undefined && (!Number.isFinite(c.nbf) || c.nbf - LEEWAY_S > nowS)) throw new OidcError('idtoken', 'nbf');
  if (c.iat !== undefined && (!Number.isFinite(c.iat) || c.iat - LEEWAY_S > nowS)) throw new OidcError('idtoken', 'iat');
  if (typeof c.sub !== 'string' || !c.sub || c.sub.length > 255) throw new OidcError('idtoken', 'sub');
  if (typeof c.nonce !== 'string' || typeof nonce !== 'string' || c.nonce.length !== nonce.length
      || !crypto.timingSafeEqual(Buffer.from(c.nonce), Buffer.from(nonce))) throw new OidcError('nonce', 'nonce');
  return c;
}

// ── Ruoli e nomi ───────────────────────────────────────────────────────────
function _claimValues(claims, path) {
  let v = claims;
  for (const seg of String(path || '').split('.')) { if (v && typeof v === 'object' && seg in v) v = v[seg]; else return []; }
  const arr = Array.isArray(v) ? v : [v];
  return arr.filter((x) => typeof x === 'string' && x);
}

/** Dai claims al ruolo di InfraNet: il più alto fra quelli che corrispondono; altrimenti il ruolo di ripiego; altrimenti null (non si entra). */
function resolveRole(claims, cfg) {
  const have = new Set(_claimValues(claims, cfg.roleClaim));
  let best = null;
  for (const role of Object.keys(ROLE_RANK)) {
    if ((cfg.roleMap && cfg.roleMap[role] || []).some((g) => have.has(g)) && (!best || ROLE_RANK[role] > ROLE_RANK[best])) best = role;
  }
  if (best) return best;
  return ROLE_RANK[cfg.defaultRole] ? cfg.defaultRole : null;
}

function _baseUsername(claims) {
  const raw = [claims.preferred_username, claims.email, claims.name, claims.sub].find((x) => typeof x === 'string' && x.trim()) || 'sso-user';
  const s = raw.trim().replace(/[^\p{L}\p{N}._@+\- ]/gu, '_').slice(0, 64).trim();
  return s || 'sso-user';
}

/**
 * Trova (o crea) l'account di (emittente, sub). Un account locale con lo stesso nome NON si tocca: chi arriva dal provider prende un nome
 * libero («nome~sso», «nome~sso2»…). Il ruolo si rilegge a ogni accesso; se cambia, le sessioni vecchie muoiono (epoca).
 */
function upsertUser({ users, claims, issuer, role, nextId, passwordHash, now }) {
  let u = users.find((x) => x.sso && x.sso.sub === claims.sub && x.sso.issuer === issuer);
  let changed = false, roleChanged = false;
  if (!u) {
    const taken = (n) => users.some((x) => x.username.toLowerCase() === n.toLowerCase());
    let name = _baseUsername(claims), i = 1;
    if (taken(name)) { name = name + '~sso'; while (taken(name)) name = _baseUsername(claims) + '~sso' + (++i); }
    u = { id: nextId, username: name, passwordHash, role, createdAt: now, sso: { issuer, sub: claims.sub } };
    if (role === 'technician') u.editProjects = [];
    users.push(u); changed = true;
  } else if (u.role !== role) {
    u.role = role; if (role !== 'technician') delete u.editProjects; else if (!u.editProjects) u.editProjects = [];
    changed = true; roleChanged = true;
  }
  return { user: u, changed, roleChanged, created: changed && !roleChanged };
}

// ── Il modulo ──────────────────────────────────────────────────────────────
function createOidc(d) {
  const fetchImpl = d.fetch || globalThis.fetch;
  const now = d.now || (() => Date.now());
  const pending = new Map();          // state → { nonce, verifier, bind, at }
  const meta = new Map();             // emittente → { at, doc, keys, keysAt }

  const redirectUri = (cfg) => cfg.publicUrl.replace(/\/+$/, '') + '/api/auth/oidc/callback';

  async function discover(cfg) {
    const iss = parseProviderUrl(cfg.issuer);
    if (!iss) throw new OidcError('config', 'issuer');
    const cached = meta.get(cfg.issuer);
    if (cached && now() - cached.at < DISCOVERY_TTL_MS) return cached;
    const url = iss.href.replace(/\/+$/, '') + '/.well-known/openid-configuration';
    const r = await _http(fetchImpl, url);
    const doc = r.json;
    if (r.status !== 200 || !doc || typeof doc !== 'object') throw new OidcError('discovery', 'status');
    if (typeof doc.issuer !== 'string' || doc.issuer.replace(/\/+$/, '') !== cfg.issuer.replace(/\/+$/, '')) throw new OidcError('discovery', 'issuer-mismatch');
    for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
      const p = parseProviderUrl(doc[k]);
      if (!p) throw new OidcError('discovery', k);
    }
    if (Array.isArray(doc.code_challenge_methods_supported) && !doc.code_challenge_methods_supported.includes('S256')) throw new OidcError('discovery', 'pkce');
    const entry = { at: now(), doc, keys: null, keysAt: 0 };
    meta.set(cfg.issuer, entry);
    return entry;
  }

  async function keysOf(entry, force) {
    if (!force && entry.keys && now() - entry.keysAt < DISCOVERY_TTL_MS) return entry.keys;
    if (force && entry.keys && now() - entry.keysAt < 60 * 1000) return entry.keys;   // un provider che non ha la chiave non si martella
    const r = await _http(fetchImpl, entry.doc.jwks_uri);
    if (r.status !== 200 || !r.json || !Array.isArray(r.json.keys)) throw new OidcError('jwks', 'status');
    entry.keys = r.json.keys; entry.keysAt = now();
    return entry.keys;
  }

  /** «Prova»: il provider risponde, il suo JWKS ha chiavi, e questo è l'indirizzo di ritorno da registrare presso di lui. */
  async function probe(cfg) {
    if (!parseProviderUrl(cfg.publicUrl || '')) throw new OidcError('config', 'publicUrl');
    meta.delete(cfg.issuer);
    const entry = await discover(cfg);
    const keys = await keysOf(entry, true);
    if (!keys.length) throw new OidcError('jwks', 'empty');
    return { redirectUri: redirectUri(cfg), keys: keys.length, endpointHost: new URL(entry.doc.authorization_endpoint).host };
  }

  function _prune() {
    const t = now();
    for (const [k, v] of pending) if (t - v.at > PENDING_TTL_MS) pending.delete(k);
    while (pending.size >= PENDING_MAX) pending.delete(pending.keys().next().value);
  }

  const _fail = (res, code) => res.redirect('/login?sso=' + encodeURIComponent(CODES.includes(code) ? code : 'idp'));
  const _usable = (cfg) => cfg && cfg.enabled && cfg.issuer && cfg.clientId && cfg.publicUrl;

  async function start(req, res) {
    try {
      const cfg = d.getConfig();
      if (!_usable(cfg)) return _fail(res, 'off');
      const entry = await discover(cfg);
      _prune();
      const state = b64u(crypto.randomBytes(24)), nonce = b64u(crypto.randomBytes(24)), verifier = b64u(crypto.randomBytes(32)), bind = b64u(crypto.randomBytes(24));
      pending.set(state, { nonce, verifier, bind, at: now() });
      res.cookie('infranet.oidc', bind, { httpOnly: true, sameSite: 'lax', secure: /^https:/i.test(cfg.publicUrl), path: '/api/auth/oidc', maxAge: PENDING_TTL_MS });
      const u = new URL(entry.doc.authorization_endpoint);
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('client_id', cfg.clientId);
      u.searchParams.set('redirect_uri', redirectUri(cfg));
      u.searchParams.set('scope', cfg.scopes || 'openid profile email');
      u.searchParams.set('state', state);
      u.searchParams.set('nonce', nonce);
      u.searchParams.set('code_challenge', sha256b64u(verifier));
      u.searchParams.set('code_challenge_method', 'S256');
      res.redirect(u.href);
    } catch (e) {
      _fail(res, e && e.code);
    }
  }

  async function callback(req, res) {
    let code = 'idp';
    try {
      const cfg = d.getConfig();
      if (!_usable(cfg)) { code = 'off'; throw new OidcError('off'); }
      const q = req.query || {};
      const st = typeof q.state === 'string' ? q.state : '';
      const p = pending.get(st);
      pending.delete(st);                                                       // si usa una volta sola, anche se poi fallisce
      const cookies = String(req.headers.cookie || '').split(/;\s*/).map((c) => c.split('='));
      const bound = (cookies.find((c) => c[0] === 'infranet.oidc') || [])[1] || '';
      res.clearCookie('infranet.oidc', { path: '/api/auth/oidc' });
      if (!p || now() - p.at > PENDING_TTL_MS || bound.length !== p.bind.length || !crypto.timingSafeEqual(Buffer.from(bound), Buffer.from(p.bind))) { code = 'state'; throw new OidcError('state'); }
      if (typeof q.error === 'string') { code = 'idp'; throw new OidcError('idp', 'idp'); }
      if (typeof q.code !== 'string' || !q.code || q.code.length > 2048) { code = 'idp'; throw new OidcError('idp'); }

      const entry = await discover(cfg);
      const methods = entry.doc.token_endpoint_auth_methods_supported;
      const form = new URLSearchParams({ grant_type: 'authorization_code', code: q.code, redirect_uri: redirectUri(cfg), code_verifier: p.verifier });
      const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' };
      if (!cfg.clientSecret) form.set('client_id', cfg.clientId);
      else if (Array.isArray(methods) && !methods.includes('client_secret_basic') && methods.includes('client_secret_post')) { form.set('client_id', cfg.clientId); form.set('client_secret', cfg.clientSecret); }
      else headers.Authorization = 'Basic ' + Buffer.from(encodeURIComponent(cfg.clientId) + ':' + encodeURIComponent(cfg.clientSecret)).toString('base64');
      const tr = await _http(fetchImpl, entry.doc.token_endpoint, { method: 'POST', headers, body: form.toString() });
      if (tr.status !== 200 || !tr.json || typeof tr.json.id_token !== 'string') { code = 'token'; throw new OidcError('token', 'status'); }

      let claims;
      const verify = (keys) => verifyIdToken(tr.json.id_token, { keys, issuer: cfg.issuer, clientId: cfg.clientId, nonce: p.nonce, now: now() });
      try { claims = verify(await keysOf(entry, false)); }
      catch (e) { if (e instanceof OidcError && e.code === 'idtoken' && (e.message === 'kid' || e.message === 'signature')) claims = verify(await keysOf(entry, true)); else throw e; }

      const role = resolveRole(claims, cfg);
      if (!role) { code = 'no-role'; d.log({ by: _baseUsername(claims), what: 'access.sso.login', ok: false, code: 'no-role' }); throw new OidcError('no-role'); }
      const users = d.loadUsers();
      const r = upsertUser({ users, claims, issuer: cfg.issuer, role, nextId: d.nextId(users), passwordHash: d.unusablePasswordHash(), now: new Date().toISOString().replace('T', ' ').substring(0, 19) });
      if (r.changed) d.saveUsers(users);
      if (r.roleChanged) d.bumpEpoch(r.user.id);
      if (r.created) d.log({ by: r.user.username, what: 'access.sso.created' });
      if (r.roleChanged) d.log({ by: r.user.username, what: 'access.sso.role', fields: [role] });
      d.openSession(req, res, r.user, d.epochOf(r.user.id), () => {
        res.set('Cache-Control', 'no-store');
        res.type('html').send('<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=/"><title>InfraNet Pro</title><a href="/">InfraNet Pro</a>');
      });
    } catch (e) {
      const c = e && e.code && CODES.includes(e.code) ? e.code : code;
      if (!res.headersSent) _fail(res, c);
    }
  }

  const limiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 60, standardHeaders: true, legacyHeaders: false, message: { ok: false, error: 'Troppi tentativi. Riprova tra 15 minuti.' } });

  return {
    discover, probe, redirectUri,
    registerPublic(app) {
      // Per la pagina di login: c'è un pulsante SSO? (nome ed etichetta, mai altro)
      app.get('/api/auth/oidc/config', (req, res) => { const c = d.getConfig(); res.json({ ok: true, enabled: !!_usable(c), label: _usable(c) ? (c.label || '') : '' }); });
      app.get('/api/auth/oidc/start', limiter, start);
      app.get('/api/auth/oidc/callback', limiter, callback);
    },
  };
}

module.exports = { createOidc, verifyIdToken, resolveRole, upsertUser, parseProviderUrl, OidcError, CODES, ROLE_RANK };

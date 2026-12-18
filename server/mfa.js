'use strict';
// ============================================================
//  server/mfa.js — il secondo fattore (codice a tempo, TOTP) per gli account locali. Si innesta in auth.js (vedi `createMfa`).
//
//  Il giro:
//    1. LOGIN. nome utente e password giusti + l'account ha il secondo fattore → NIENTE sessione: il server risponde { mfa:'required', ticket }.
//       Il ticket è un biglietto firmato (HMAC col segreto di sessione), valido 5 minuti, legato a quell'utente e alla sua «epoca»
//       (cambiare la password o resettare il fattore lo invalida), con al più 5 tentativi.
//    2. SECONDO PASSO. POST /api/auth/login/mfa { ticket, code }: il codice a 6 cifre (o un codice di recupero) → solo allora la sessione.
//       Un codice a tempo già usato non si riusa (`mfa.lastStep`); un codice di recupero vale una volta e poi sparisce.
//    3. ISCRIZIONE (account già dentro): begin (serve la password; mostra il segreto) → confirm (un codice giusto accende il fattore e
//       mostra i 10 codici di recupero, UNA volta) → disable (password + un codice). L'amministratore può RESETTARE il fattore di un altro account.
//
//  Dove sta cosa: nel record utente (users.json, 0600) `mfa: { secret, enabled, enabledAt, lastStep, recovery:[impronte] }`. Il segreto TOTP
//  deve essere leggibile dal server (non si può «hashare» come una password), quindi sta com'è nel file privato; i codici di recupero solo come impronta.
//  Niente segreto o codice in una risposta d'errore, né nel registro: nel registro entra CHI ha acceso / spento / resettato / usato un recupero.
// ============================================================
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const totp = require('./totp');

const TICKET_TTL_MS = 5 * 60 * 1000;
const PENDING_TTL_MS = 10 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const ISSUER = 'InfraNet Pro';

const _b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');

/**
 * @param {object} d dipendenze di auth.js:
 *   secret, loadUsers, saveUsers, openSession(req,res,user,epoch), checkPassword(user,password)→Promise<true|false|null(busy)>,
 *   epochOf, bumpEpoch, requireAdmin, log(entry), now?()
 */
function createMfa(d) {
  const now = d.now || Date.now;
  const attempts = new Map();   // nonce → tentativi sbagliati (99 = biglietto consumato)

  function _sig(p) { return crypto.createHmac('sha256', d.secret).update('mfa-ticket:' + p).digest('base64url'); }

  function makeTicket(user, epoch) {
    const payload = _b64({ u: user.id, e: epoch || 0, n: crypto.randomBytes(9).toString('base64url'), x: now() + TICKET_TTL_MS });
    return payload + '.' + _sig(payload);
  }

  function readTicket(t) {
    if (typeof t !== 'string' || t.length > 400) return null;
    const [p, s] = t.split('.');
    if (!p || !s) return null;
    const want = Buffer.from(_sig(p)), got = Buffer.from(s);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
    let o; try { o = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')); } catch (_) { return null; }
    if (!o || !Number.isInteger(o.u) || typeof o.n !== 'string' || !(o.x > now())) return null;
    return o;
  }

  function _gc() {
    if (attempts.size < 500) return;
    attempts.clear();   // dopo mezz'ora i biglietti sono comunque scaduti: ripartire da zero non riapre niente (un biglietto scaduto non si legge)
  }

  const _hasMfa = (u) => !!(u && u.mfa && u.mfa.enabled && u.mfa.secret);

  /** Il codice (a tempo o di recupero) è valido per QUESTO record? Ritorna { ok, kind, patch } senza scrivere. */
  function checkCode(user, code) {
    const raw = String(code == null ? '' : code);
    if (/^\s*\d{3}\s*\d{3}\s*$/.test(raw)) {
      const r = totp.verifyTotp(user.mfa.secret, raw, now(), { lastStep: Number.isInteger(user.mfa.lastStep) ? user.mfa.lastStep : -1 });
      return r.ok ? { ok: true, kind: 'totp', step: r.step } : { ok: false };
    }
    const i = totp.findRecovery(user.mfa.recovery, raw);
    return i >= 0 ? { ok: true, kind: 'recovery', index: i } : { ok: false };
  }

  function _apply(users, user, res) {
    const rec = users.find((u) => u.id === user.id);
    if (!rec || !rec.mfa) return;
    if (res.kind === 'totp') rec.mfa.lastStep = res.step;
    else rec.mfa.recovery = (rec.mfa.recovery || []).filter((_, i) => i !== res.index);
    d.saveUsers(users);
  }

  // ── limiti ──
  const _ip = (req) => rateLimit.ipKeyGenerator(req.ip);
  const stepLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true,
    message: { ok: false, error: 'Troppi tentativi. Riprova tra 15 minuti.' }, keyGenerator: _ip,
  });
  const selfLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false, skipSuccessfulRequests: true,
    message: { ok: false, error: 'Troppi tentativi. Riprova tra 15 minuti.' },
    keyGenerator: (req) => (req.session && req.session.user ? 'u' + req.session.user.id : _ip(req)),
  });

  // ── secondo passo del login (pubblico: il ticket è la prova della password) ──
  async function loginStep(req, res) {
    try {
      const { ticket, code } = req.body ?? {};
      const t = readTicket(ticket);
      if (!t) return res.status(401).json({ ok: false, code: 'mfa-expired', error: 'Accesso scaduto: rifai il login.' });
      _gc();
      const n = attempts.get(t.n) || 0;
      if (n >= MAX_ATTEMPTS) return res.status(429).json({ ok: false, code: 'mfa-locked', error: 'Troppi codici sbagliati: rifai il login.' });
      const users = d.loadUsers();
      const user = users.find((u) => u.id === t.u);
      if (!user || !_hasMfa(user) || d.epochOf(user.id) !== t.e) return res.status(401).json({ ok: false, code: 'mfa-expired', error: 'Accesso scaduto: rifai il login.' });
      const r = checkCode(user, code);
      if (!r.ok) { attempts.set(t.n, n + 1); return res.status(401).json({ ok: false, code: 'mfa-bad', error: 'Codice non valido.' }); }
      attempts.set(t.n, 99);                       // il biglietto vale una volta
      _apply(users, user, r);
      if (r.kind === 'recovery') d.log({ by: user.username, what: 'access.mfa.recovery-used' });
      d.openSession(req, res, user, t.e);
    } catch (e) {
      console.error('[mfa] secondo passo:', e && e.message);
      if (!res.headersSent) res.status(500).json({ ok: false, error: 'Errore interno' });
    }
  }

  // ── iscrizione e gestione del proprio fattore ──
  const _me = (req) => d.loadUsers().find((u) => u.id === req.session.user.id);
  async function _pw(user, password, res) {
    if (typeof password !== 'string' || !password) { res.status(400).json({ ok: false, error: 'Password obbligatoria' }); return false; }
    const ok = await d.checkPassword(user, password);
    if (ok === null) { res.status(503).json({ ok: false, error: 'Server occupato, riprova' }); return false; }
    if (!ok) { res.status(401).json({ ok: false, code: 'bad-password', error: 'Password non valida' }); return false; }
    return true;
  }

  async function begin(req, res) {
    try {
      const user = _me(req);
      if (!user) return res.status(404).json({ ok: false, error: 'Account non trovato' });
      if (_hasMfa(user)) return res.status(409).json({ ok: false, code: 'already', error: 'Il secondo fattore è già attivo' });
      if (!(await _pw(user, (req.body ?? {}).password, res))) return;
      const secret = totp.generateSecret();
      req.session.mfaPending = { secret, at: now() };
      req.session.save((err) => {
        if (err) return res.status(500).json({ ok: false, error: 'Errore sessione' });
        res.json({ ok: true, secret: totp.groupSecret(secret), uri: totp.otpauthUri({ issuer: ISSUER, account: user.username, secret }), issuer: ISSUER });
      });
    } catch (e) { console.error('[mfa] begin:', e && e.message); if (!res.headersSent) res.status(500).json({ ok: false, error: 'Errore interno' }); }
  }

  function confirm(req, res) {
    try {
      const pend = req.session.mfaPending;
      if (!pend || !(now() - pend.at < PENDING_TTL_MS)) { delete req.session.mfaPending; return res.status(400).json({ ok: false, code: 'no-pending', error: 'Ricomincia l\'iscrizione' }); }
      const r = totp.verifyTotp(pend.secret, (req.body ?? {}).code, now(), {});
      if (!r.ok) return res.status(401).json({ ok: false, code: 'mfa-bad', error: 'Codice non valido.' });
      const users = d.loadUsers();
      const rec = users.find((u) => u.id === req.session.user.id);
      if (!rec) return res.status(404).json({ ok: false, error: 'Account non trovato' });
      const codes = totp.generateRecoveryCodes();
      rec.mfa = { secret: pend.secret, enabled: true, enabledAt: new Date(now()).toISOString(), lastStep: r.step, recovery: codes.map(totp.hashRecovery) };
      d.saveUsers(users);
      delete req.session.mfaPending;
      d.log({ by: rec.username, what: 'access.mfa.enabled' });
      req.session.save(() => res.json({ ok: true, recovery: codes }));
    } catch (e) { console.error('[mfa] confirm:', e && e.message); if (!res.headersSent) res.status(500).json({ ok: false, error: 'Errore interno' }); }
  }

  async function disable(req, res) {
    try {
      const users = d.loadUsers();
      const rec = users.find((u) => u.id === req.session.user.id);
      if (!rec || !_hasMfa(rec)) return res.status(400).json({ ok: false, code: 'not-enabled', error: 'Il secondo fattore non è attivo' });
      const b = req.body ?? {};
      if (!(await _pw(rec, b.password, res))) return;
      const r = checkCode(rec, b.code);
      if (!r.ok) return res.status(401).json({ ok: false, code: 'mfa-bad', error: 'Codice non valido.' });
      delete rec.mfa;
      d.saveUsers(users);
      d.log({ by: rec.username, what: 'access.mfa.disabled' });
      res.json({ ok: true });
    } catch (e) { console.error('[mfa] disable:', e && e.message); if (!res.headersSent) res.status(500).json({ ok: false, error: 'Errore interno' }); }
  }

  // L'amministratore toglie il secondo fattore a un altro account (telefono perso, codici di recupero finiti). Le sessioni di quell'account muoiono.
  function reset(req, res) {
    const id = parseInt(req.params.id, 10);
    const users = d.loadUsers();
    const rec = users.find((u) => u.id === id);
    if (!rec) return res.status(404).json({ ok: false, error: 'Utente non trovato' });
    if (!_hasMfa(rec)) return res.status(400).json({ ok: false, code: 'not-enabled', error: 'Il secondo fattore non è attivo' });
    delete rec.mfa;
    d.saveUsers(users);
    d.bumpEpoch(id);
    d.log({ by: req.session.user.username, what: 'access.mfa.reset', fields: ['user:' + rec.username] });
    res.json({ ok: true });
  }

  return {
    hasMfa: _hasMfa, makeTicket, readTicket, checkCode,
    registerPublic(app) { app.post('/api/auth/login/mfa', stepLimiter, loginStep); },
    registerPrivate(app) {
      app.post('/api/auth/mfa/begin', selfLimiter, begin);
      app.post('/api/auth/mfa/confirm', selfLimiter, confirm);
      app.post('/api/auth/mfa/disable', selfLimiter, disable);
      app.post('/api/auth/users/:id/mfa/reset', d.requireAdmin, reset);
    },
  };
}

module.exports = { createMfa, TICKET_TTL_MS, MAX_ATTEMPTS };

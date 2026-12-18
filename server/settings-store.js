'use strict';
// ============================================================
//  server/settings-store.js — l'archivio dei PARAMETRI dell'installazione (pagina «Impostazioni»).
//
//  data/settings.json (gitignorato, permessi 0o600): oggi le notifiche via posta; poi gli altri canali e l'accesso (SSO).
//  Stessa filosofia di server/ai-config.js e server/dcim-config.js:
//    • i SEGRETI (la password SMTP) non tornano MAI al browser: la forma pubblica porta solo `passwordSet` (booleano);
//    • un PUT che non manda il segreto lo lascia com'è; '' lo toglie; una stringa lo sostituisce;
//    • una sola scrittura atomica, con la copia .bak.
//  Ogni salvataggio finisce nel REGISTRO (data/settings-log.json, ultimi 200): chi, quando, QUALI campi — mai i valori dei
//  segreti, e di un campo non segreto solo il nome. Anche l'esito di una «Prova» ci finisce (ok o il codice dell'errore).
//
//  File iniettabili per i test: INFRANET_SETTINGS_FILE, INFRANET_SETTINGS_LOG_FILE.
// ============================================================
const fs = require('fs');
const path = require('path');
const { atomicWriteFile, readJsonWithBak } = require('./projects-store');
const { parseRecipients, isEmail } = require('./mailer');
const { normalizeRules, isHHMM, isMaxPerDay, MODES } = require('../lib/notify-rules.js');

const FILE = process.env.INFRANET_SETTINGS_FILE || path.join(__dirname, '..', 'data', 'settings.json');
const LOG_FILE = process.env.INFRANET_SETTINGS_LOG_FILE || (process.env.INFRANET_SETTINGS_FILE
  ? process.env.INFRANET_SETTINGS_FILE.replace(/\.json$/i, '') + '-log.json'
  : path.join(__dirname, '..', 'data', 'settings-log.json'));
const LOG_MAX = 200;

const SECURITY = ['starttls', 'tls', 'none'];
const MAIL_DEFAULTS = Object.freeze({ enabled: false, host: '', port: 587, security: 'starttls', verifyTls: true, user: '', password: '', from: '', to: '' });
// I campi di posta, e quali sono segreti (non entrano mai nel registro come valore).
const MAIL_FIELDS = Object.freeze(['enabled', 'host', 'port', 'security', 'verifyTls', 'user', 'password', 'from', 'to']);
const MAIL_SECRETS = Object.freeze(['password']);

function _str(v, max) { return typeof v === 'string' ? v.trim().slice(0, max || 200) : ''; }

function _normalizeMail(raw) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const port = Number.parseInt(r.port, 10);
  return {
    enabled: r.enabled === true,
    host: _str(r.host, 253),
    port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : MAIL_DEFAULTS.port,
    security: SECURITY.includes(r.security) ? r.security : MAIL_DEFAULTS.security,
    verifyTls: r.verifyTls === false ? false : true,
    user: _str(r.user, 254),
    password: typeof r.password === 'string' ? r.password.slice(0, 500) : '',
    from: _str(r.from, 254),
    to: parseRecipients(r.to).ok.join(', '),
  };
}

function _read() {
  const raw = readJsonWithBak(FILE, { shape: 'object' }).value || {};
  return { notifications: { mail: _normalizeMail(raw.notifications && raw.notifications.mail), rules: normalizeRules(raw.notifications && raw.notifications.rules) } };
}

function _write(state) {
  const dir = path.dirname(FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  atomicWriteFile(FILE, JSON.stringify(state, null, 2), 0o600);
  try { fs.chmodSync(FILE, 0o600); } catch (_) { /* best-effort (Windows/FAT) */ }
}

/** La forma per il browser: tutto tranne i segreti, che sono solo «impostato sì/no». */
function _maskMail(m) {
  const out = Object.assign({}, m);
  delete out.password;
  out.passwordSet = !!m.password;
  return out;
}

function getSettings() {
  const s = _read();
  return { notifications: { mail: _maskMail(s.notifications.mail), rules: s.notifications.rules } };
}

/** Le regole delle notifiche (quando, quanti, orari silenziosi): non sono segreti. */
function getRules() { return _read().notifications.rules; }

/** La posta COMPLETA (con la password), per chi la usa lato server. Mai nelle risposte. `override` = campi del form non ancora salvati. */
function getMailForSend(override) {
  const cur = _read().notifications.mail;
  if (!override || typeof override !== 'object') return cur;
  const merged = Object.assign({}, cur);
  for (const k of MAIL_FIELDS) {
    if (k === 'password') continue;
    if (override[k] !== undefined) merged[k] = override[k];
  }
  // La password digitata nel form vale; un campo vuoto o assente = quella già salvata.
  if (typeof override.password === 'string' && override.password !== '') merged.password = override.password;
  return _normalizeMail(merged);
}

function _log() {
  const v = readJsonWithBak(LOG_FILE, { shape: 'array' }).value;
  return Array.isArray(v) ? v : [];
}

/** Aggiunge una riga al registro. `entry` = { by, what, fields?, secrets?, ok?, code?, n? } — mai valori. */
function logEvent(entry) {
  const e = entry || {};
  const rec = {
    at: new Date().toISOString(),
    by: _str(e.by, 80) || '?',
    what: _str(e.what, 80),
  };
  if (Array.isArray(e.fields)) rec.fields = e.fields.filter((f) => typeof f === 'string').slice(0, 20);
  if (Array.isArray(e.secrets)) rec.secrets = e.secrets.filter((f) => typeof f === 'string').slice(0, 10);
  if (typeof e.ok === 'boolean') rec.ok = e.ok;
  if (e.code) rec.code = _str(e.code, 40);
  if (Number.isInteger(e.n) && e.n >= 0) rec.n = e.n;
  const list = _log();
  list.push(rec);
  const dir = path.dirname(LOG_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  atomicWriteFile(LOG_FILE, JSON.stringify(list.slice(-LOG_MAX), null, 2), 0o600);
  return rec;
}

function getLog() { return _log().slice().reverse(); }

/**
 * Aggiorna la posta con i campi forniti. Ritorna { settings (mascherate), changed:{fields,secrets}, error? }.
 * `to` con un indirizzo non valido è rifiutato per intero (error 'recipients').
 */
function setMail(patch, actor) {
  const p = (patch && typeof patch === 'object') ? patch : {};
  if (p.to !== undefined) {
    const r = parseRecipients(p.to);
    if (r.bad.length) return { error: 'recipients', bad: r.bad.slice(0, 5) };
  }
  if (p.from !== undefined && String(p.from).trim() !== '' && !isEmail(String(p.from))) return { error: 'from' };
  const state = _read();
  const cur = state.notifications.mail;
  const next = Object.assign({}, cur);
  const fields = [], secrets = [];
  for (const k of MAIL_FIELDS) {
    if (p[k] === undefined) continue;
    if (k === 'password') {
      if (typeof p.password !== 'string') continue;
      if (p.password !== cur.password) { next.password = p.password; secrets.push(p.password === '' ? 'password:removed' : 'password:replaced'); }
      continue;
    }
    next[k] = p[k];
  }
  const norm = _normalizeMail(next);
  for (const k of MAIL_FIELDS) if (!MAIL_SECRETS.includes(k) && JSON.stringify(norm[k]) !== JSON.stringify(cur[k])) fields.push(k);
  state.notifications.mail = norm;
  _write(state);
  if (fields.length || secrets.length) logEvent({ by: actor, what: 'notifications.mail.save', fields, secrets });
  return { settings: { notifications: { mail: _maskMail(norm), rules: state.notifications.rules } }, changed: { fields, secrets } };
}

/** Aggiorna le regole con i campi forniti (il resto resta com'è). Ritorna { rules, changed }. */
function setRules(patch, actor) {
  const p = (patch && typeof patch === 'object') ? patch : {};
  const state = _read();
  const cur = state.notifications.rules;
  const next = normalizeRules({
    events: Object.assign({}, cur.events, p.events && typeof p.events === 'object' ? p.events : {}),
    // un valore non valido non cambia quello di prima (non torna al predefinito)
    mode: MODES.includes(p.mode) ? p.mode : cur.mode,
    dailyAt: isHHMM(p.dailyAt) ? p.dailyAt : cur.dailyAt,
    maxPerDay: isMaxPerDay(p.maxPerDay) ? p.maxPerDay : cur.maxPerDay,
    quiet: {
      enabled: p.quiet && typeof p.quiet.enabled === 'boolean' ? p.quiet.enabled : cur.quiet.enabled,
      from: p.quiet && isHHMM(p.quiet.from) ? p.quiet.from : cur.quiet.from,
      to: p.quiet && isHHMM(p.quiet.to) ? p.quiet.to : cur.quiet.to,
    },
  });
  const fields = [];
  for (const k of ['mode', 'dailyAt', 'maxPerDay']) if (next[k] !== cur[k]) fields.push('rules.' + k);
  for (const k of Object.keys(next.events)) if (next.events[k] !== cur.events[k]) fields.push('rules.event:' + k);
  for (const k of ['enabled', 'from', 'to']) if (next.quiet[k] !== cur.quiet[k]) fields.push('rules.quiet.' + k);
  state.notifications.rules = next;
  _write(state);
  if (fields.length) logEvent({ by: actor, what: 'notifications.rules.save', fields });
  return { rules: next, changed: fields };
}

module.exports = { getSettings, getRules, setRules, getMailForSend, setMail, logEvent, getLog, MAIL_FIELDS, MAIL_SECRETS, SECURITY, FILE, LOG_FILE };

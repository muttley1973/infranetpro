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
const { isTelegramToken, isTelegramChat, parseWebhookUrl } = require('./notifiers');
const { FORMATS } = require('../lib/notify-format.js');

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

// Telegram: il token del bot è un SEGRETO (sta nell'URL dell'API), il chat id no. Un valore non valido su disco si butta.
function _normalizeTelegram(raw) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  return {
    enabled: r.enabled === true,
    botToken: isTelegramToken(r.botToken) ? r.botToken.trim() : '',
    chatId: isTelegramChat(r.chatId) ? r.chatId.trim() : '',
  };
}

// Webhook: l'URL è un SEGRETO (quello di Slack, Teams, Discord contiene la chiave): alla pagina esce solo il nome del server.
function _normalizeWebhook(raw) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const u = parseWebhookUrl(r.url);
  return {
    enabled: r.enabled === true,
    url: u ? u.href : '',
    format: FORMATS.includes(r.format) ? r.format : 'json',
    verifyTls: r.verifyTls === false ? false : true,
  };
}

function _read() {
  const raw = readJsonWithBak(FILE, { shape: 'object' }).value || {};
  const n = raw.notifications || {};
  return { notifications: { mail: _normalizeMail(n.mail), telegram: _normalizeTelegram(n.telegram), webhook: _normalizeWebhook(n.webhook), rules: normalizeRules(n.rules) } };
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

function _maskTelegram(t) { return { enabled: t.enabled, chatId: t.chatId, botTokenSet: !!t.botToken }; }
function _maskWebhook(w) {
  let host = '';
  try { host = w.url ? new URL(w.url).host : ''; } catch (_) { /* url già validato */ }
  return { enabled: w.enabled, format: w.format, verifyTls: w.verifyTls, urlSet: !!w.url, urlHost: host };
}

function getSettings() {
  const s = _read().notifications;
  return { notifications: { mail: _maskMail(s.mail), telegram: _maskTelegram(s.telegram), webhook: _maskWebhook(s.webhook), rules: s.rules } };
}

/** Un canale COMPLETO (con i segreti) per chi lo usa lato server; `override` = campi del modulo non ancora salvati (un segreto vuoto = quello salvato). */
function getChannelForSend(name, override) {
  const cur = _read().notifications[name];
  if (!cur) return null;
  if (!override || typeof override !== 'object') return cur;
  const merged = Object.assign({}, cur);
  for (const k of Object.keys(cur)) {
    if (override[k] === undefined) continue;
    if ((name === 'telegram' && k === 'botToken') || (name === 'webhook' && k === 'url')) { if (typeof override[k] === 'string' && override[k] !== '') merged[k] = override[k]; continue; }
    merged[k] = override[k];
  }
  return name === 'telegram' ? _normalizeTelegram(merged) : _normalizeWebhook(merged);
}

/** Salva Telegram. Il token: non mandato = invariato; '' = tolto; una stringa = sostituito (se non ha la forma di un token: errore 'token'). */
function setTelegram(patch, actor) {
  const p = (patch && typeof patch === 'object') ? patch : {};
  if (typeof p.botToken === 'string' && p.botToken !== '' && !isTelegramToken(p.botToken)) return { error: 'token' };
  if (typeof p.chatId === 'string' && p.chatId.trim() !== '' && !isTelegramChat(p.chatId)) return { error: 'chat' };
  const state = _read();
  const cur = state.notifications.telegram;
  const next = Object.assign({}, cur);
  const fields = [], secrets = [];
  if (typeof p.enabled === 'boolean') next.enabled = p.enabled;
  if (typeof p.chatId === 'string') next.chatId = p.chatId.trim();
  if (typeof p.botToken === 'string' && p.botToken !== cur.botToken) { next.botToken = p.botToken.trim(); secrets.push(p.botToken === '' ? 'botToken:removed' : 'botToken:replaced'); }
  const norm = _normalizeTelegram(next);
  for (const k of ['enabled', 'chatId']) if (norm[k] !== cur[k]) fields.push(k);
  state.notifications.telegram = norm;
  _write(state);
  if (fields.length || secrets.length) logEvent({ by: actor, what: 'notifications.telegram.save', fields, secrets });
  return { settings: _maskTelegram(norm) };
}

/** Salva il webhook. L'URL: non mandato = invariato; '' = tolto; una stringa = sostituito (se non è un URL valido: errore 'url'). */
function setWebhook(patch, actor) {
  const p = (patch && typeof patch === 'object') ? patch : {};
  if (typeof p.url === 'string' && p.url !== '' && !parseWebhookUrl(p.url)) return { error: 'url' };
  const state = _read();
  const cur = state.notifications.webhook;
  const next = Object.assign({}, cur);
  const fields = [], secrets = [];
  if (typeof p.enabled === 'boolean') next.enabled = p.enabled;
  if (FORMATS.includes(p.format)) next.format = p.format;
  if (typeof p.verifyTls === 'boolean') next.verifyTls = p.verifyTls;
  if (typeof p.url === 'string') {
    const nu = p.url === '' ? '' : parseWebhookUrl(p.url).href;
    if (nu !== cur.url) { next.url = nu; secrets.push(nu === '' ? 'url:removed' : 'url:replaced'); }
  }
  const norm = _normalizeWebhook(next);
  for (const k of ['enabled', 'format', 'verifyTls']) if (norm[k] !== cur[k]) fields.push(k);
  state.notifications.webhook = norm;
  _write(state);
  if (fields.length || secrets.length) logEvent({ by: actor, what: 'notifications.webhook.save', fields, secrets });
  return { settings: _maskWebhook(norm) };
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
  if (typeof e.channel === 'string') rec.channel = _str(e.channel, 20);
  if (Array.isArray(e.channels)) rec.channels = e.channels.filter((c) => typeof c === 'string').map((c) => _str(c, 20)).slice(0, 5);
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

module.exports = { getSettings, getRules, setRules, getMailForSend, getChannelForSend, setMail, setTelegram, setWebhook, logEvent, getLog, MAIL_FIELDS, MAIL_SECRETS, SECURITY, FILE, LOG_FILE };

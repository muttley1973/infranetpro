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
const { parseProviderUrl, ROLE_RANK } = require('./oidc');
const providers = require('./oidc-providers');
const perms = require('../lib/permissions.js');
const permOv = require('../lib/permissions-overrides.js');
const { checkQrAddress } = require('../lib/qr-address.js');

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

// L'accesso con i provider (OpenID Connect): Microsoft, Google, AWS e gli OpenID (generico, Authentik, Keycloak, Okta).
// `publicUrl` è UNA per tutti (l'indirizzo di ritorno è uno solo); ogni provider ha il suo client, il suo segreto (SEGRETO: stessa regola della
// password della posta; le sue regole (gruppi→ruoli, domini ammessi, ruolo di ripiego). Defaul-deny: senza una
// regola che dia un ruolo, nessuno entra. Un file con la forma vecchia (un provider solo, in cima) diventa il provider «oidc».
const SSO_ROLES = Object.freeze(['admin', 'technician', 'viewer']);
const SSO_PROVIDER_FIELDS = Object.freeze(['enabled', 'clientId', 'label', 'scopes', 'roleClaim', 'roleMap', 'defaultRole', 'allowedDomains', 'issuer', 'tenant', 'region', 'poolId']);
function _list(v, lower) {
  const arr = Array.isArray(v) ? v : (typeof v === 'string' ? v.split(/[\n,]+/) : []);
  const out = [];
  for (const x of arr) { let t = typeof x === 'string' ? x.trim().slice(0, 200) : ''; if (lower) t = t.toLowerCase(); if (t && !out.includes(t)) out.push(t); }
  return out.slice(0, 50);
}
function _normalizeSsoProvider(id, raw) {
  const p = providers.CATALOG[id];
  const r = (raw && typeof raw === 'object') ? raw : {};
  const map = (r.roleMap && typeof r.roleMap === 'object') ? r.roleMap : {};
  const out = {
    enabled: r.enabled === true,
    clientId: _str(r.clientId, 200),
    clientSecret: typeof r.clientSecret === 'string' ? r.clientSecret.slice(0, 500) : '',
    label: _str(r.label, 60),
    scopes: _str(r.scopes, 200).replace(/[^\w .:/-]/g, ''),
    roleClaim: _str(r.roleClaim, 100).replace(/[^\w.:/-]/g, '') || p.defaults.roleClaim,
    roleMap: { admin: _list(map.admin), technician: _list(map.technician), viewer: _list(map.viewer) },
    defaultRole: ROLE_RANK[r.defaultRole] ? r.defaultRole : '',
    allowedDomains: _list(r.allowedDomains, true).map((d) => d.replace(/^@/, '')),
  };
  for (const f of p.fields) {
    if (f === 'issuer') { const u = parseProviderUrl(r.issuer); out.issuer = u ? u.href.replace(/\/+$/, '') : ''; }
    else out[f] = _str(r[f], 100);
  }
  return out;
}
function _normalizeSso(raw) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const pub = parseProviderUrl(r.publicUrl);
  const src = (r.providers && typeof r.providers === 'object') ? r.providers : (r.issuer !== undefined || r.clientId !== undefined ? { oidc: r } : {});
  const out = { publicUrl: pub ? (pub.origin + pub.pathname).replace(/\/+$/, '') : '', providers: {} };
  for (const id of providers.IDS) out.providers[id] = _normalizeSsoProvider(id, src[id]);
  return out;
}
function _maskSsoProvider(x) {
  const out = Object.assign({}, x);
  delete out.clientSecret;
  out.clientSecretSet = !!x.clientSecret;
  return out;
}
function _ssoCatalog() {
  return providers.IDS.map((id) => ({ id, group: providers.CATALOG[id].group, fields: providers.CATALOG[id].fields.slice(), defaults: Object.assign({}, providers.CATALOG[id].defaults) }));
}
function _maskSso(x) {
  const out = { publicUrl: x.publicUrl, providers: {}, catalog: _ssoCatalog() };
  for (const id of providers.IDS) out.providers[id] = _maskSsoProvider(x.providers[id]);
  return out;
}

// ── Catalogo hardware: DA DOVE si scarica ───────────────────────────────────────────────────────────────────────────
// Del catalogo CC0 e' l'INSTALLAZIONE a decidere (non il progetto): un repository git (di default quello pubblico della
// comunita' NetBox, o una copia interna dell'azienda) con un ramo/etichetta facoltativo, oppure una CARTELLA locale
// (le installazioni senza rete). Si salva qui, vale per tutti i progetti e per i prossimi aggiornamenti.
// Niente segreti: un indirizzo con nome utente e password dentro si rifiuta (verrebbe salvato in chiaro).
const CATALOG_DEFAULT_SOURCE = 'https://github.com/netbox-community/devicetype-library.git';
function _catalogUrl(v) {
  const x = typeof v === 'string' ? v.trim() : '';
  if (!x) return '';
  if (x.length > 300 || /\s/.test(x)) return null;
  let u; try { u = new URL(x); } catch (_) { return null; }
  if (u.protocol !== 'https:' || !u.hostname || u.username || u.password) return null;
  return x;
}
function _catalogRef(v) {
  const x = typeof v === 'string' ? v.trim() : '';
  if (!x) return '';
  return /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(x) ? x : null;
}
function _catalogDir(v) {
  const x = typeof v === 'string' ? v.trim() : '';
  if (!x) return '';
  if (x.length > 400 || x.indexOf('\0') >= 0 || !path.isAbsolute(x)) return null;
  return x;
}
function _normalizeCatalog(raw) {
  const c = (raw && typeof raw === 'object') ? raw : {};
  const url = _catalogUrl(c.sourceUrl), ref = _catalogRef(c.ref), dir = _catalogDir(c.localDir);
  return { mode: c.mode === 'folder' ? 'folder' : 'url', sourceUrl: url || '', ref: ref || '', localDir: dir || '' };
}
// Backup degli apparati: dove un programma salva i file (fonte «Cartella») e l'accesso a Semaphore (fonte «Ansible»).
// Il TOKEN di Semaphore e' un SEGRETO: sta solo qui (file 0600 con .bak), non torna mai al browser (alla pagina esce solo `tokenSet`), non entra nel registro.
// Un valore non valido su disco si butta.
function _semUrl(v) {
  const x = typeof v === 'string' ? v.trim() : '';
  if (!x) return '';
  if (x.length > 300 || /[\s\0]/.test(x)) return null;
  let u; try { u = new URL(x); } catch (_) { return null; }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || !u.hostname || u.username || u.password || u.search || u.hash) return null;
  return u.origin + u.pathname.replace(/\/+$/, '');
}
const _semId = (v) => { if (v === undefined || v === null || v === '' || v === 0 || v === '0') return 0; const n = Number(v); return Number.isInteger(n) && n > 0 && n <= 1e9 ? n : null; };
const _osCode = (v) => (typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(v) ? v : null);
/** La tabella «sistema operativo → modelli»: { codice: { templateId, restoreTemplateId } } (al massimo 40 righe, una riga senza modelli non si tiene). null = non valida. */
function _semByOs(v) {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  const keys = Object.keys(v);
  if (keys.length > 40) return null;
  for (const k of keys) {
    const code = _osCode(k), row = v[k];
    if (!code || !row || typeof row !== 'object') return null;
    const t = _semId(row.templateId), r = _semId(row.restoreTemplateId);
    if (t === null || r === null) return null;
    if (t || r) out[code] = { templateId: t || 0, restoreTemplateId: r || 0 };
  }
  return out;
}
const _semToken = (v) => (typeof v === 'string' && v.length <= 500 && !/\s/.test(v) && !Array.from(v).some((c) => c.charCodeAt(0) < 32) ? v : null);
function _normalizeDeviceBackup(raw) {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const f = (r.folder && typeof r.folder === 'object') ? r.folder : {};
  const m = (r.semaphore && typeof r.semaphore === 'object') ? r.semaphore : {};
  return {
    folder: { path: _catalogDir(f.path) || '' },
    restore: { enabled: !!(r.restore && typeof r.restore === 'object' && r.restore.enabled === true) },   // spento di serie: il ripristino lo accende l'amministratore
    semaphore: { url: _semUrl(m.url) || '', token: _semToken(m.token) || '', projectId: _semId(m.projectId) || 0, templateId: _semId(m.templateId) || 0, restoreTemplateId: _semId(m.restoreTemplateId) || 0, byOs: _semByOs(m.byOs) || {} },
  };
}
/** La forma per il browser: mai il token. */
function _maskDeviceBackup(d) {
  return { folder: { path: d.folder.path }, restore: { enabled: !!d.restore.enabled }, semaphore: { url: d.semaphore.url, projectId: d.semaphore.projectId, templateId: d.semaphore.templateId, restoreTemplateId: d.semaphore.restoreTemplateId, byOs: d.semaphore.byOs, tokenSet: !!d.semaphore.token } };
}
function _catalogView(c) { return Object.assign({}, c, { defaultSource: CATALOG_DEFAULT_SOURCE }); }

// L'indirizzo per i QR (lib/qr-address.js): quello che il telefono apre. Un valore non valido su disco si butta.
function _normalizeQr(raw) {
  const c = checkQrAddress(raw && typeof raw === 'object' ? raw.address : '');
  return { address: c.ok ? c.value : '' };
}

function _read() {
  const raw = readJsonWithBak(FILE, { shape: 'object' }).value || {};
  const n = raw.notifications || {};
  return { catalog: _normalizeCatalog(raw.catalog), notifications: { mail: _normalizeMail(n.mail), telegram: _normalizeTelegram(n.telegram), webhook: _normalizeWebhook(n.webhook), rules: normalizeRules(n.rules) }, sso: _normalizeSso(raw.sso), permissions: permOv.normalize(raw.permissions, perms.CAPABILITIES), deviceBackup: _normalizeDeviceBackup(raw.deviceBackup), qr: _normalizeQr(raw.qr) };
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
  const all = _read(), s = all.notifications;
  return { catalog: _catalogView(all.catalog), deviceBackup: _maskDeviceBackup(all.deviceBackup), permissions: _permsView(all.permissions), notifications: { mail: _maskMail(s.mail), telegram: _maskTelegram(s.telegram), webhook: _maskWebhook(s.webhook), rules: s.rules }, sso: _maskSso(all.sso) };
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

// ── Permessi: le scelte dell'amministratore sopra il registro (lib/permissions.js) ─────────────────────────────────
// La forma per la pagina: per ogni capacità, i valori iniziali e quelli effettivi, e quali ruoli si possono cambiare.
function _permsView(ov) {
  const eff = permOv.effective(perms.CAPABILITIES, ov);
  const rows = Object.keys(perms.CAPABILITIES).map((cap) => ({ cap, defaults: Object.assign({}, perms.CAPABILITIES[cap]), effective: Object.assign({}, eff[cap]),
    locked: Object.fromEntries(permOv.ROLES_EDITABLE.filter((r) => perms.isLocked(cap, r)).map((r) => [r, true])) }));
  return { roles: perms.ROLES.slice(), editable: permOv.ROLES_EDITABLE.slice(), rows };
}

// Il registro effettivo per i cancelli lato server (auth.requireCap). Riletto solo se il file è cambiato (mtime): un cancello gira a ogni richiesta.
let _permCache = { mtime: -1, reg: null };
function effectiveRegistry() {
  let m;
  try { m = fs.statSync(FILE).mtimeMs; } catch (_) { m = 0; }
  if (_permCache.reg && _permCache.mtime === m) return _permCache.reg;
  _permCache = { mtime: m, reg: permOv.effective(perms.CAPABILITIES, _read().permissions) };
  return _permCache.reg;
}

/**
 * Salva i permessi. `patch` = { matrix: { cap: { technician: bool, viewer: bool } } } (i valori che si vogliono) oppure { reset: true }.
 * Una capacità o un ruolo ignoti → error 'unknown'; la colonna dell'amministratore o un valore non booleano → error 'value'.
 */
function setPermissions(patch, actor) {
  const p = (patch && typeof patch === 'object') ? patch : {};
  const state = _read();
  const cur = state.permissions;
  let wanted;
  if (p.reset === true) wanted = {};
  else {
    const m = (p.matrix && typeof p.matrix === 'object' && !Array.isArray(p.matrix)) ? p.matrix : null;
    if (!m) return { error: 'value' };
    const base = perms.CAPABILITIES;
    for (const cap of Object.keys(m)) {
      if (!Object.prototype.hasOwnProperty.call(base, cap) || !m[cap] || typeof m[cap] !== 'object') return { error: 'unknown' };
      for (const role of Object.keys(m[cap])) {
        if (role === 'admin') return { error: 'value' };
        if (!permOv.ROLES_EDITABLE.includes(role)) return { error: 'unknown' };
        if (typeof m[cap][role] !== 'boolean') return { error: 'value' };
        if (perms.isLocked(cap, role) && m[cap][role] === true) return { error: 'value' };   // una casella bloccata non si accende
      }
    }
    // Le righe non mandate restano come sono: si parte dalle scelte attuali e si sovrappongono quelle nuove.
    wanted = JSON.parse(JSON.stringify(cur));
    for (const cap of Object.keys(m)) for (const role of Object.keys(m[cap])) (wanted[cap] || (wanted[cap] = {}))[role] = m[cap][role];
  }
  const next = permOv.normalize(wanted, perms.CAPABILITIES);
  const fields = permOv.diff(cur, next, perms.CAPABILITIES);
  state.permissions = next;
  _write(state);
  _permCache = { mtime: -1, reg: null };   // la prossima lettura del cancello rilegge, anche se l'mtime non si è mosso
  if (p.reset === true && fields.length) fields.unshift('reset');
  if (fields.length) logEvent({ by: actor, what: 'access.permissions.save', fields: fields.slice(0, 20) });
  return { settings: _permsView(next) };
}

/** L'SSO COMPLETO (con i segreti dei client) per chi lo usa lato server. Mai nelle risposte. */
function getSsoForUse() { return _read().sso; }

/** Un provider COMPLETO per la «Prova»: i campi del modulo non ancora salvati sopra quelli salvati (segreto vuoto = quello salvato). */
function getSsoProviderForTest(id, override, publicUrlOverride) {
  if (!providers.isProviderId(id)) return null;
  const cur = _read().sso;
  const merged = Object.assign({}, cur.providers[id]);
  if (override && typeof override === 'object') {
    for (const k of SSO_PROVIDER_FIELDS) if (override[k] !== undefined) merged[k] = override[k];
    if (typeof override.clientSecret === 'string' && override.clientSecret !== '') merged.clientSecret = override.clientSecret;
  }
  const pub = typeof publicUrlOverride === 'string' && publicUrlOverride.trim() ? _normalizeSso({ publicUrl: publicUrlOverride }).publicUrl : cur.publicUrl;
  return { cfg: _normalizeSsoProvider(id, merged), publicUrl: pub };
}

/** Salva l'indirizzo pubblico di InfraNet (uno per tutti i provider). Non valido → error 'publicUrl'. */
function setSsoShared(patch, actor) {
  const p = (patch && typeof patch === 'object') ? patch : {};
  if (p.publicUrl !== undefined && String(p.publicUrl).trim() !== '' && !parseProviderUrl(p.publicUrl)) return { error: 'publicUrl' };
  const state = _read();
  const cur = state.sso;
  if (p.publicUrl === undefined) return { settings: _maskSso(cur) };
  const next = _normalizeSso({ publicUrl: p.publicUrl, providers: cur.providers });
  if (!next.publicUrl) for (const id of providers.IDS) if (next.providers[id].enabled) return { error: 'incomplete' };   // niente indirizzo = nessun provider può restare acceso
  const changed = next.publicUrl !== cur.publicUrl;
  state.sso = next;
  _write(state);
  if (changed) logEvent({ by: actor, what: 'access.sso.save', fields: ['publicUrl'] });
  return { settings: _maskSso(next) };
}

/**
 * Salva UN provider. Il segreto: non mandato = invariato; '' = tolto; una stringa = sostituito. Un indirizzo non https (se non su questo
 * computer) → error 'issuer'. Accendere un provider incompleto, o senza indirizzo pubblico → error 'incomplete' (con `field`: cosa manca).
 */
function setSsoProvider(id, patch, actor) {
  if (!providers.isProviderId(id)) return { error: 'provider' };
  const p = (patch && typeof patch === 'object') ? patch : {};
  if (p.issuer !== undefined && String(p.issuer).trim() !== '' && !parseProviderUrl(p.issuer)) return { error: 'issuer' };
  const state = _read();
  const cur = state.sso.providers[id];
  const next = Object.assign({}, cur);
  const fields = [], secrets = [];
  for (const k of SSO_PROVIDER_FIELDS) if (p[k] !== undefined) next[k] = k === 'roleMap' ? Object.assign({}, cur.roleMap, p.roleMap && typeof p.roleMap === 'object' ? p.roleMap : {}) : p[k];
  if (typeof p.clientSecret === 'string' && p.clientSecret !== cur.clientSecret) { next.clientSecret = p.clientSecret; secrets.push(p.clientSecret === '' ? 'clientSecret:removed' : 'clientSecret:replaced'); }
  const norm = _normalizeSsoProvider(id, next);
  if (norm.enabled) {
    if (!state.sso.publicUrl) return { error: 'incomplete', field: 'publicUrl' };
    const rt = providers.resolve(id, norm);
    if (rt.error) return { error: 'incomplete', field: rt.error };
  }
  for (const k of SSO_PROVIDER_FIELDS) if (norm[k] !== undefined && JSON.stringify(norm[k]) !== JSON.stringify(cur[k])) fields.push(id + ':' + k);
  state.sso.providers[id] = norm;
  _write(state);
  if (fields.length || secrets.length) logEvent({ by: actor, what: 'access.sso.save', fields, secrets, channel: id });
  return { settings: _maskSso(state.sso) };
}

/** Le regole delle notifiche (quando, quanti, orari silenziosi): non sono segreti. */
/** La sorgente del catalogo, per chi lo aggiorna (lato server) e per la scheda. */
/** L'accesso a Semaphore COMPLETO (con il token), per chi lo usa lato server; null se non e' tutto impostato. Mai nelle risposte. */
function getDeviceBackupSemaphore() {
  const m = _read().deviceBackup.semaphore;
  const anyBackup = m.templateId || Object.keys(m.byOs).some((k) => m.byOs[k].templateId);
  return m.url && m.token && m.projectId && anyBackup ? Object.assign({}, m) : null;
}

/**
 * L'accesso per la «Prova»: i campi del modulo non ancora salvati sopra quelli salvati. `override` = { url?, token?, projectId? }.
 * Il token salvato NON viaggia verso un indirizzo diverso da quello a cui era stato dato: se l'indirizzo cambia serve scrivere anche il token (error 'tokenNeeded').
 * → { cfg } oppure { error: 'url' | 'token' | 'projectId' | 'tokenNeeded' | 'incomplete' }
 */
function getDeviceBackupSemaphoreForTest(override) {
  const cur = _read().deviceBackup.semaphore;
  const o = (override && typeof override === 'object') ? override : {};
  const url = o.url === undefined || o.url === '' ? cur.url : _semUrl(o.url);
  if (url === null) return { error: 'url' };
  const typed = typeof o.token === 'string' && o.token !== '';
  const tok = typed ? _semToken(o.token) : '';
  if (typed && tok === null) return { error: 'token' };
  const sameHost = url === cur.url;
  if (!typed && !sameHost && url) return { error: 'tokenNeeded' };
  const token = typed ? tok : (sameHost ? cur.token : '');
  const pid = o.projectId === undefined || o.projectId === '' ? cur.projectId : _semId(o.projectId);
  if (pid === null) return { error: 'projectId' };
  if (!url || !token) return { error: 'incomplete' };
  return { cfg: { url, token, projectId: pid || 0, templateId: cur.templateId } };
}

/**
 * Salva l'accesso a Semaphore. `patch` = { url?, token?, projectId?, templateId? }; un campo non mandato non cambia; `token` '' lo toglie.
 * Se l'indirizzo cambia e il token non viene mandato, il token salvato si butta (non va a un altro server). Cambiare progetto azzera il modello, se non e' mandato.
 * Error: 'url' · 'token' · 'projectId' · 'templateId' · 'restoreTemplateId' (il modello di RIPRISTINO e' facoltativo: 0 = spento) · 'byOs' (la tabella sistema operativo → modelli: al massimo 40 righe, codici `a-z0-9-`).
 * `templateId` e `restoreTemplateId` sono i PREDEFINITI; `byOs` le righe per sistema operativo; la scelta nell'apparato (node.backup) batte entrambi (lib/device-backup.js templateFor). Il registro dice QUALI campi, mai il token.
 */
function setDeviceBackupSemaphore(patch, actor) {
  const p = (patch && typeof patch === 'object') ? patch : {};
  const state = _read();
  const cur = state.deviceBackup.semaphore;
  const url = p.url === undefined ? cur.url : _semUrl(p.url);
  if (url === null) return { error: 'url' };
  const tokenSent = p.token !== undefined;
  const token = tokenSent ? (p.token === '' ? '' : _semToken(p.token)) : cur.token;
  if (token === null) return { error: 'token' };
  const projectId = p.projectId === undefined ? cur.projectId : _semId(p.projectId);
  if (projectId === null) return { error: 'projectId' };
  const templateId = p.templateId === undefined ? (projectId !== cur.projectId ? 0 : cur.templateId) : _semId(p.templateId);
  if (templateId === null) return { error: 'templateId' };
  const restoreTemplateId = p.restoreTemplateId === undefined ? (projectId !== cur.projectId ? 0 : cur.restoreTemplateId) : _semId(p.restoreTemplateId);
  if (restoreTemplateId === null) return { error: 'restoreTemplateId' };
  const byOs = p.byOs === undefined ? (projectId !== cur.projectId ? {} : cur.byOs) : _semByOs(p.byOs);
  if (byOs === null) return { error: 'byOs' };
  const next = { url, token: (!tokenSent && url !== cur.url) ? '' : token, projectId, templateId, restoreTemplateId, byOs };
  const fields = ['url', 'projectId', 'templateId', 'restoreTemplateId'].filter((k) => next[k] !== cur[k]);
  if (JSON.stringify(next.byOs) !== JSON.stringify(cur.byOs)) fields.push('byOs');
  const secrets = next.token !== cur.token ? ['token'] : [];
  state.deviceBackup.semaphore = next;
  _write(state);
  if (fields.length || secrets.length) logEvent({ by: actor, what: 'deviceBackup.semaphore.save', fields, secrets });
  return { settings: _maskDeviceBackup(state.deviceBackup).semaphore, changed: !!(fields.length || secrets.length), fields };
}

/** Il ripristino dei backup e' acceso? SPENTO DI SERIE: lo accende l'amministratore, e senza questo nessuna rotta di ripristino parte. */
function getDeviceBackupRestoreEnabled() { return _read().deviceBackup.restore.enabled === true; }

/** Accende o spegne il ripristino. `patch` = { enabled: true|false } (solo un booleano vero: ogni altro valore e' error 'enabled'). */
function setDeviceBackupRestore(patch, actor) {
  const p = (patch && typeof patch === 'object') ? patch : {};
  if (typeof p.enabled !== 'boolean') return { error: 'enabled' };
  const state = _read();
  const cur = state.deviceBackup.restore.enabled === true;
  state.deviceBackup.restore = { enabled: p.enabled };
  _write(state);
  if (p.enabled !== cur) logEvent({ by: actor, what: p.enabled ? 'deviceBackup.restore.on' : 'deviceBackup.restore.off', fields: ['enabled'] });
  return { settings: { restore: { enabled: p.enabled } }, changed: p.enabled !== cur };
}

/** La cartella dei backup degli apparati ('' = nessuna). */
function getDeviceBackupFolder() { return _read().deviceBackup.folder.path; }

/**
 * Salva la cartella dei backup degli apparati. `patch` = { path } ('' la toglie).
 * Un percorso che non e' assoluto → error 'path'; che non esiste o non e' una cartella → 'pathMissing'. Il registro dice solo QUALE campo, mai il percorso.
 */
function setDeviceBackupFolder(patch, actor) {
  const p = (patch && typeof patch === 'object') ? patch : {};
  const state = _read();
  const cur = state.deviceBackup.folder.path;
  const dir = p.path === undefined ? cur : _catalogDir(p.path);
  if (dir === null) return { error: 'path' };
  if (dir) { let st; try { st = fs.statSync(dir); } catch (_) { st = null; } if (!st || !st.isDirectory()) return { error: 'pathMissing' }; }
  state.deviceBackup.folder = { path: dir };
  _write(state);
  if (dir !== cur) logEvent({ by: actor, what: dir ? 'deviceBackup.folder.save' : 'deviceBackup.folder.clear', fields: ['path'] });
  return { settings: { folder: { path: dir } }, changed: dir !== cur };
}

function getCatalogSource() { return _catalogView(_read().catalog); }

/**
 * Salva da dove si scarica il catalogo. `patch` = { mode?: 'url'|'folder', sourceUrl?, ref?, localDir?, reset? }.
 * Un campo non valido rifiuta TUTTO senza salvare: error 'sourceUrl' (serve https, senza nome utente e password), 'ref', 'localDir'
 * (serve un percorso assoluto) o 'localDirMissing' (non esiste, o non e' una cartella). `reset` torna al predefinito.
 */
function setCatalogSource(patch, actor) {
  const p = (patch && typeof patch === 'object') ? patch : {};
  const state = _read();
  const cur = state.catalog;
  let next;
  if (p.reset === true) next = _normalizeCatalog({});
  else {
    const url = p.sourceUrl === undefined ? cur.sourceUrl : _catalogUrl(p.sourceUrl);
    const ref = p.ref === undefined ? cur.ref : _catalogRef(p.ref);
    const dir = p.localDir === undefined ? cur.localDir : _catalogDir(p.localDir);
    if (url === null) return { error: 'sourceUrl' };
    if (ref === null) return { error: 'ref' };
    if (dir === null) return { error: 'localDir' };
    const mode = p.mode === undefined ? cur.mode : (p.mode === 'folder' ? 'folder' : 'url');
    if (mode === 'folder') {
      if (!dir) return { error: 'localDir' };
      let st; try { st = fs.statSync(dir); } catch (_) { st = null; }
      if (!st || !st.isDirectory()) return { error: 'localDirMissing' };
    }
    next = { mode, sourceUrl: url, ref, localDir: dir };
  }
  const fields = ['mode', 'sourceUrl', 'ref', 'localDir'].filter((k) => next[k] !== cur[k]);
  state.catalog = next;
  _write(state);
  if (fields.length) logEvent({ by: actor, what: p.reset === true ? 'catalog.source.reset' : 'catalog.source.save', fields });   // mai i valori: solo quali campi
  return { settings: _catalogView(next) };
}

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
  if (Number.isInteger(e.status)) rec.status = e.status;   // il codice HTTP del webhook: non e' un segreto, e senza la frase resta col buco
  if (Number.isInteger(e.n) && e.n >= 0) rec.n = e.n;
  if (typeof e.channel === 'string') rec.channel = _str(e.channel, 20);
  if (typeof e.target === 'string') rec.target = _str(e.target, 80);   // di che cosa si parla (un apparato): un nome, mai un valore segreto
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

/** L'indirizzo per i QR, o '' se non è stato scritto. */
function getQrAddress() { return _read().qr.address; }

/** Salva l'indirizzo per i QR ('' lo toglie). Non valido → error 'address'. Gli avvisi non bloccano: li legge chi salva. */
function setQrAddress(value, actor) {
  const c = checkQrAddress(value);
  if (!c.ok || (value !== undefined && value !== null && typeof value !== 'string')) return { error: 'address' };
  const state = _read();
  if (state.qr.address !== c.value) {
    state.qr = { address: c.value };
    _write(state);
    logEvent({ by: actor, what: 'qr.address.save', fields: ['address'] });
  }
  return { address: c.value, warnings: c.warnings };
}

module.exports = { getQrAddress, setQrAddress, getDeviceBackupRestoreEnabled, setDeviceBackupRestore, getDeviceBackupFolder, setDeviceBackupFolder, getDeviceBackupSemaphore, getDeviceBackupSemaphoreForTest, setDeviceBackupSemaphore, getCatalogSource, setCatalogSource, CATALOG_DEFAULT_SOURCE, effectiveRegistry, setPermissions, getSettings, getSsoForUse, getSsoProviderForTest, setSsoShared, setSsoProvider, SSO_ROLES, getRules, setRules, getMailForSend, getChannelForSend, setMail, setTelegram, setWebhook, logEvent, getLog, MAIL_FIELDS, MAIL_SECRETS, SECURITY, FILE, LOG_FILE };

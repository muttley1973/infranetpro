'use strict';
// ============================================================
//  InfraNet Pro — Auth module
//  Gestione utenti, sessioni, middleware ruoli
// ============================================================

const fs        = require('fs');
const path      = require('path');
const crypto    = require('crypto');
const bcrypt    = require('bcryptjs');
const session   = require('express-session');
const rateLimit = require('express-rate-limit');
// Helper della libreria: normalizza l'IP (mascheratura /56 dell'IPv6) per una
// keyGenerator personalizzata — express-rate-limit v8 lo richiede quando si compone
// la chiave a partire da req.ip, altrimenti avverte del rischio di bypass IPv6.
const ipKeyGenerator = rateLimit.ipKeyGenerator;
const { atomicWriteFile, readJsonWithBak, PRIVATE_MODE, hardenBackup, listProjects } = require('./server/projects-store');
const { createGate } = require('./lib/concurrency-gate.js');
const { createMfa } = require('./server/mfa');
const { createOidc } = require('./server/oidc');   // l'accesso con il provider aziendale (OIDC): server/oidc.js   // il secondo fattore (codice a tempo): server/mfa.js
const { safeNextPath } = require('./lib/next-path.js');   // dove tornare dopo l'accesso: solo pagine di questa installazione
const permissions = require('./lib/permissions.js');   // il registro delle capacita' (default-deny); qui solo il cancello per le rotte

// Override via INFRANET_USERS_FILE: tiene gli account su un volume dati persistente
// (es. /data/users.json in Docker); default invariato su bare-metal.
const USERS_FILE  = process.env.INFRANET_USERS_FILE || path.join(__dirname, 'users.json');
const BCRYPT_COST = 12;
// Hash fittizio (stesso costo di quelli reali) contro cui confrontare la password
// quando lo username NON esiste: equipara il tempo di risposta del login e nega
// l'enumerazione degli utenti validi via timing. Calcolato una volta al boot.
const _DUMMY_HASH = bcrypt.hashSync('infranet-dummy', BCRYPT_COST);

// ── Quanti confronti bcrypt alla volta ───────────────────────────────────────
// Un confronto a costo 12 vale ~340 ms di CPU (misurati) e il processo e' UNO: `compare`
// cede il controllo fra una fetta e l'altra, ma il lavoro si SOMMA. Cento login nello stesso
// istante sono ~34 secondi di CPU prima di rispondere a chiunque altro — anche al
// monitoraggio, anche a chi e' gia' dentro — e il limite per IP non li vede: conta il budget
// di un indirizzo, non quanti ne arrivano insieme (o da quanti indirizzi). Il cancello li
// tiene a INFRANET_LOGIN_CONCURRENCY alla volta (default 2), ne mette in coda al piu'
// INFRANET_LOGIN_QUEUE (default 8) e oltre risponde 503 SUBITO: rifiutare costa nulla.
// Un picco breve (un ufficio che apre alle 9:00) passa, solo un po' piu' lento.
const _intEnv = (name, def, min) => { const v = parseInt(process.env[name], 10); return Number.isFinite(v) && v >= min ? v : def; };
const _bcryptGate = createGate({
  max:    _intEnv('INFRANET_LOGIN_CONCURRENCY', 2, 1),
  queue:  _intEnv('INFRANET_LOGIN_QUEUE', 8, 0),
  waitMs: 5000,
});
// Esegue `fn` (lavoro bcrypt) dentro un posto del cancello. `{busy:true}` = cancello saturo.
async function _withBcryptSlot(fn) {
  const release = await _bcryptGate.acquire();
  if (!release) return { busy: true };
  try {
    // Cedere il controllo UNA volta PRIMA di cominciare. bcryptjs lavora a fette di <=100 ms e passa da una
    // all'altra con `setImmediate`, ma la PRIMA fetta parte dentro il callback di rete che ha portato la
    // richiesta (fase di poll) e il `setImmediate` che accoda gira nella fase di check della STESSA iterazione,
    // prima che i timer abbiano un turno: le prime due fette (~100 ms l'una) fanno UN blocco solo da ~200 ms.
    // Misurato (esperimento isolato e CI): buchi 0+205 205+101 contro 0+103 103+101 204+101 con questo
    // yield. Cosi' anche la prima fetta parte dalla fase di check e le altre dalla successiva: fra due
    // fette c'e' sempre un giro di timer, e il server non resta mai fermo piu' di una fetta.
    await new Promise((resolve) => setImmediate(resolve));
    return { value: await fn() };
  } finally { release(); }
}
function _busy(res) {
  res.set('Retry-After', '3');
  return res.status(503).json({ ok: false, error: 'Server occupato: troppi accessi contemporanei. Riprova tra qualche secondo.' });
}

// ---- Bypass auth SOLO per sviluppo (off di default) -------------------------
// Attivabile con INFRANET_DEV_NO_AUTH=1: inietta una sessione admin fittizia così
// gli strumenti di preview/anteprima possono vedere la UI senza login.
// SEC-M2 (audit 2026-07-21): fail-closed. Il bypass è onorato SOLO se il server è
// legato al loopback (dev locale) e NON è in produzione. Con un HOST di rete
// (0.0.0.0/::/IP) o NODE_ENV=production il flag viene IGNORATO: un no-auth su
// un'interfaccia raggiungibile darebbe accesso admin a chiunque la contatti.
function _computeDevNoAuth(env) {
  env = env || {};
  if (env.INFRANET_DEV_NO_AUTH !== '1') return { requested: false, enabled: false, reason: '' };
  if (env.NODE_ENV === 'production') return { requested: true, enabled: false, reason: 'NODE_ENV=production' };
  const host = String(env.HOST || '127.0.0.1').trim().toLowerCase();
  const loopback = host === '127.0.0.1' || host === '::1' || host === 'localhost';
  if (!loopback) return { requested: true, enabled: false, reason: `HOST=${env.HOST} non è loopback` };
  return { requested: true, enabled: true, reason: '' };
}
const _DEV_NO_AUTH = _computeDevNoAuth(process.env);
const DEV_NO_AUTH = _DEV_NO_AUTH.enabled;
const DEV_USER = { id: 0, username: 'dev', role: 'admin' };

// ---- Reverse-proxy TLS ------------------------------------------------------
// Dietro un reverse-proxy che termina il TLS: INFRANET_TRUST_PROXY=1 marca il
// cookie di sessione come `secure` (inviato solo su HTTPS) e fa fidare Express
// dell'header X-Forwarded-*. OFF di default → su HTTP/localhost nulla cambia.
const TRUST_PROXY = process.env.INFRANET_TRUST_PROXY === '1';

// ---- Secret auto-generato (persiste tra riavvii grazie a .session-secret) --

// Override via INFRANET_SESSION_SECRET_FILE: in Docker (utente non-root, /app di
// sola lettura) il secret auto-generato deve poter essere scritto su un path
// scrivibile e persistente (/data), altrimenti l'avvio senza SESSION_SECRET nell'
// ambiente fallirebbe con EACCES. Default invariato su bare-metal.
const SECRET_FILE = process.env.INFRANET_SESSION_SECRET_FILE || path.join(__dirname, '.session-secret');

function _genSecret() {
  if (fs.existsSync(SECRET_FILE)) {
    // Retrofit permessi: un file preesistente poteva essere stato scritto coi
    // permessi di default (world-readable) → il secret firma TUTTI i cookie di
    // sessione, quindi chi lo legge forgia sessioni admin. Lo irrigidiamo a 0o600.
    try { fs.chmodSync(SECRET_FILE, 0o600); } catch (_) { /* best-effort (no-op su Windows) */ }
    return fs.readFileSync(SECRET_FILE, 'utf8').trim();
  }
  // CSPRNG (NON Math.random): il secret firma i cookie di sessione → deve essere
  // imprevedibile. 48 byte casuali → ~64 char base64 ad alta entropia. 0o600:
  // leggibile solo dal proprietario (mai da altri utenti dell'host).
  const s = crypto.randomBytes(48).toString('base64');
  fs.writeFileSync(SECRET_FILE, s, { encoding: 'utf8', mode: 0o600 });
  return s;
}

const SESSION_SECRET = process.env.SESSION_SECRET || _genSecret();

// ---- Users storage ----------------------------------------------------------

// Legge e parsa il file utenti distinguendo TRE esiti (serve a ensureDefaultAdmin
// per non rigenerare l'admin sopra un DB corrotto → perdita silenziosa di account):
//   { ok:true,  users:[...] }              file valido (anche vuoto), o recuperato dal .bak
//   { ok:false, absent:true }              nessun file → primo avvio legittimo
//   { ok:false, absent:false }             file PRESENTE ma illeggibile/corrotto (e .bak idem)
function _readUsersFile() {
  // La politica e' quella comune (`readJsonWithBak`, in projects-store): main, poi
  // il backup lasciato da atomicWriteFile, mancante compreso. Qui resta solo cosa
  // significano i due esiti senza valore.
  const r = readJsonWithBak(USERS_FILE, { shape: 'array', recoverMissing: true });
  if (r.value) return { ok: true, users: r.value };
  // c'era ma e' corrotto/non-array (e il .bak idem) vs davvero primo avvio
  return { ok: false, absent: r.reason === 'missing' };
}

function loadUsers() {
  const r = _readUsersFile();
  return r.ok ? r.users : [];
}

function saveUsers(users) {
  // Scrittura atomica (temp + fsync + rename) con .bak, come i progetti: un crash a
  // meta' scrittura lascia intatto il file precedente invece di troncarlo.
  atomicWriteFile(USERS_FILE, JSON.stringify(users, null, 2), PRIVATE_MODE);   // gli hash delle password: solo il proprietario
  hardenBackup(USERS_FILE);
}

function nextUserId(users) {
  // reduce() evita il limite dello stack di Math.max(...spread) su array grandi
  return users.reduce((max, u) => u.id > max ? u.id : max, 0) + 1;
}

// ---- Policy password --------------------------------------------------------
// Requisito minimo: la LUNGHEZZA. Niente vincoli di composizione (maiuscole/
// simboli obbligatori spingono a password prevedibili — «Password1!» — e sono
// scoraggiati dalle linee guida NIST). Vale a chi CREA o CAMBIA una password
// (createUser, updateUser, cambio-proprio); il LOGIN non la applica, perché si
// deve poter entrare con la password esistente qualunque essa sia. Ritorna un
// messaggio d'errore (stringa) o null se accettabile.
const MIN_PASSWORD_LEN = 8;
const MAX_USERNAME_LEN = 64;   // oltre, la finestra Utenti si sfonda (un nome utente non e' un testo)
function _passwordError(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD_LEN) {
    return `La password deve avere almeno ${MIN_PASSWORD_LEN} caratteri`;
  }
  return null;
}

// ---- Invalidazione sessioni: un'EPOCA per utente ----------------------------
//
// Mappa in-memory id utente → epoca (contatore). Ogni sessione porta con sé
// l'epoca letta al login; un cambio di password o ruolo, o la cancellazione,
// incrementano l'epoca e ogni sessione più vecchia muore alla prima richiesta.
// Un NUOVO login non riabilita le vecchie: legge l'epoca corrente, le altre
// restano indietro. (Smoke 06/09: con un Set svuotato al login, una sessione
// declassata e lasciata intatta tornava admin appena l'utente rientrava
// altrove.) Si azzera al riavvio, come le sessioni Express.

const _sessionEpoch = new Map();
const _epochOf   = id => _sessionEpoch.get(id) || 0;
const _bumpEpoch = id => _sessionEpoch.set(id, _epochOf(id) + 1);
// Forma pubblica dell'utente in sessione: l'epoca resta dentro il server.
const _publicUser = u => ({ id: u.id, username: u.username, role: u.role });
const userRoles = ['admin', 'technician', 'viewer'];

function editableProjects(user) {
  if (user?.role !== 'technician') return [];
  const account = loadUsers().find(u => u.id === user.id && u.role === 'technician');
  return account?.editProjects || [];
}

// Il tecnico che crea o copia un progetto ne diventa assegnato (altrimenti non potrebbe nemmeno aprirlo in scrittura). Altri ruoli: niente.
function assignProject(user, id) {
  if (user?.role !== 'technician') return;
  const record = _readUsersFile();
  if (!record.ok) throw new Error('Archivio utenti illeggibile');
  const users = record.users || [];
  const u = users.find(x => x.id === user.id && x.role === 'technician');
  if (!u) return;
  u.editProjects = [...new Set([...(u.editProjects || []), id])];
  saveUsers(users);
}

function forgetProjectAccess(id) {
  const record = _readUsersFile();
  if (!record.ok && !record.absent) throw new Error('Archivio utenti illeggibile');
  const users = record.users || [];
  if (!users.some(u => u.editProjects?.includes(id))) return;
  for (const u of users) if (u.editProjects) u.editProjects = u.editProjects.filter(p => p !== id);
  saveUsers(users);
}

// ---- Primo avvio: crea admin di default ------------------------------------

function ensureDefaultAdmin() {
  const r = _readUsersFile();

  // File PRESENTE ma illeggibile/corrotto (e nessun .bak valido): NON rigenerare.
  // Sovrascrivere qui con un admin fresco cancellerebbe in silenzio tutti gli
  // account. Meglio fermare l'avvio e chiedere intervento umano (ripristino).
  if (!r.ok && !r.absent) {
    console.error('');
    console.error('  ============================================================');
    console.error('  FATAL - users.json presente ma ILLEGGIBILE/CORROTTO');
    console.error(`         (${USERS_FILE})`);
    console.error('         NON rigenero l\'admin per non cancellare gli account.');
    console.error('         Ripristina il file (o il suo .bak) e riavvia.');
    console.error('  ============================================================');
    console.error('');
    throw new Error('users.json corrupt - refusing to overwrite existing accounts');
  }

  if (r.ok && r.users.length > 0) return;   // gia' inizializzato

  const pwd  = _randomPassword();
  const hash = bcrypt.hashSync(pwd, BCRYPT_COST);
  const now  = new Date().toISOString().replace('T', ' ').substring(0, 19);

  // `passwordGenerated`: questa password l'ha scelta il SERVER e l'ha scritta nel suo log. Finche' il
  // flag c'e', /api/auth/me lo dice e la pagina mostra un avviso; sparisce quando la password cambia
  // (changeOwnPassword, o il reset di un admin in updateUser). Un avviso, non un obbligo: nessuna rotta
  // si ferma per questo. Solo l'admin creato QUI lo porta: una password scelta da una persona
  // (createUser) non e' «generata», e uno `users.json` di prima del flag non lo ha — non si sa se
  // quella password sia stata cambiata, e dirlo comunque sarebbe un'invenzione.
  saveUsers([{ id: 1, username: 'admin', passwordHash: hash, role: 'admin', createdAt: now, passwordGenerated: true }]);

  console.log('');
  console.log('  ╔══════════════════════════════════════════════════╗');
  console.log('  ║   PRIMO AVVIO — Credenziali amministratore       ║');
  console.log('  ║                                                  ║');
  console.log(`  ║   Utente  :  admin                               ║`);
  console.log(`  ║   Password:  ${pwd.padEnd(35)} ║`);
  console.log('  ║                                                  ║');
  console.log('  ║   ⚠  Cambia la password al primo accesso!        ║');
  console.log('  ╚══════════════════════════════════════════════════╝');
  console.log('');
}

// L'account ha ancora la password che il server ha generato al primo avvio? Falso per chi non e' nel file
// (anche la sessione fittizia del bypass di sviluppo, id 0) e per ogni account senza il flag.
function _hasGeneratedPassword(userId) {
  const u = loadUsers().find(x => x.id === userId);
  return !!(u && u.passwordGenerated === true);
}

function _randomPassword() {
  // CSPRNG + keyspace ampio: la password admin di primo avvio non deve essere
  // né prevedibile (Math.random) né a basso numero di combinazioni. Prefisso
  // leggibile + 12 char casuali url-safe da crypto.randomBytes (~72 bit).
  const w = ['Net','Pro','Rack','Infra','Switch','Vlan','Port','Link'];
  const word = w[crypto.randomInt(w.length)];
  const rand = crypto.randomBytes(9).toString('base64url');
  return `${word}-${rand}!`;
}

// ---- Session middleware -----------------------------------------------------

function sessionMiddleware() {
  return session({
    secret:            SESSION_SECRET,
    resave:            false,
    saveUninitialized: false,
    cookie: {
      httpOnly:  true,
      sameSite:  'strict',
      secure:    TRUST_PROXY,        // dietro reverse-proxy TLS → cookie solo su HTTPS
      maxAge:    8 * 60 * 60 * 1000, // 8 ore
    },
    name: 'infranet.sid',
  });
}

// ---- Rate limiter login -----------------------------------------------------

const loginLimiter = rateLimit({
  windowMs:         15 * 60 * 1000, // 15 minuti
  max:              10,
  standardHeaders:  true,
  legacyHeaders:    false,
  message:          { ok: false, error: 'Troppi tentativi. Riprova tra 15 minuti.' },
  skipSuccessfulRequests: true,
  // Chiave IP+username, non il solo IP. Dietro un reverse-proxy senza
  // INFRANET_TRUST_PROXY (o nel bridge di docker-compose) tutte le richieste
  // arrivano da un unico IP: con la sola chiave-IP 10 tentativi di CHIUNQUE
  // bloccavano il login a TUTTI per 15' (smoke 06/09). Con IP+username l'attacco
  // a un utente non consuma il budget degli altri; un anonimo senza username
  // ricade sulla sola chiave-IP. `req.body` è già parsato (express.json globale
  // gira prima di questa route). Username non-stringa → si usa il solo IP.
  keyGenerator: (req) => {
    const ipKey = ipKeyGenerator(req.ip);
    const u = (req.body && typeof req.body.username === 'string') ? req.body.username.toLowerCase().trim() : '';
    return u ? `${ipKey}|${u}` : ipKey;
  },
});

// Il limite IP+username sopra non limita NIENTE a chi cambia username a ogni
// tentativo: ogni coppia ha un budget nuovo di 10, e lo username "sconosciuto" costa
// al server un confronto bcrypt intero (v. loginApi: si fa SEMPRE, per non rivelare
// chi esiste). Quindi un secondo limite, per IP SOLO, a soglia molto piu' larga: non
// sostituisce quello per-utente (che protegge dal blocco reciproco dietro un proxy
// non dichiarato) — lo affianca, e mette un tetto a quanti tentativi falliti totali
// un indirizzo puo' far fare al server. 100 in 15' sono ~10 volte quanto sbaglia
// un ufficio intero in condizioni normali, e ~400/ora per IP: un attacco a
// dizionario non e' piu' gratuito. INFRANET_LOGIN_IP_MAX lo regola.
const LOGIN_IP_MAX = Math.max(1, parseInt(process.env.INFRANET_LOGIN_IP_MAX, 10) || 100);
const loginIpLimiter = rateLimit({
  windowMs:         15 * 60 * 1000,
  max:              LOGIN_IP_MAX,
  standardHeaders:  true,
  legacyHeaders:    false,
  message:          { ok: false, error: 'Troppi tentativi. Riprova tra 15 minuti.' },
  skipSuccessfulRequests: true,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
});

// ---- Middleware autenticazione ----------------------------------------------

// Chi chiedeva una pagina ci torna dopo l'accesso: l'indirizzo viaggia in `next`. La radice non ha bisogno di dirlo.
function _loginUrl(req) {
  const wanted = safeNextPath(req.originalUrl);
  return wanted === '/' ? '/login' : '/login?next=' + encodeURIComponent(wanted);
}

function requireAuth(req, res, next) {
  if (DEV_NO_AUTH) {                       // bypass dev: sessione admin fittizia
    if (req.session && !req.session.user) req.session.user = DEV_USER;
    return next();
  }
  if (req.session?.user) {
    // Sessione più vecchia dell'epoca corrente (cambio password / ruolo, utente
    // cancellato e ricreato con lo stesso id) → distrutta.
    if ((req.session.user.epoch || 0) !== _epochOf(req.session.user.id)) {
      req.session.destroy(() => {});
      if (req.method === 'GET' && !req.path.startsWith('/api/'))
        return res.redirect(_loginUrl(req));
      return res.status(401).json({ ok: false, error: 'Sessione scaduta — rieffettua il login' });
    }
    return next();
  }
  if (req.method === 'GET' && !req.path.startsWith('/api/')) {
    return res.redirect(_loginUrl(req));
  }
  return res.status(401).json({ ok: false, error: 'Non autenticato' });
}

function requireAdmin(req, res, next) {
  if (req.session?.user?.role === 'admin') return next();
  return res.status(403).json({ ok: false, error: 'Richiede privilegi amministratore' });
}

// Il cancello per UNA capacita' del registro (lib/permissions.js). Si usa sulle rotte nuove (automazione); requireAdmin resta
// com'e' per tutte le altre. Il progetto, se serve (il tecnico vale solo sui suoi), e' `:id` dell'URL.
// Una capacita' sconosciuta e' un errore di PROGRAMMA e salta alla registrazione della rotta: mai una rotta aperta per un refuso.
// `canDo`: la stessa domanda per chi non e' una rotta (l'intestazione che dice alla pagina se puo' scrivere, per esempio).
function canDo(su, cap, projectId) {
  // la sessione non porta i progetti assegnati al tecnico: si leggono dall'account (come fa editableProjects)
  const user = su && su.role === 'technician' ? { ...su, editProjects: editableProjects(su) } : su;
  // il registro EFFETTIVO: i valori iniziali con sopra le scelte dell'amministratore (Impostazioni › Permessi)
  return permissions.can(user, cap, { projectId }, require('./server/settings-store').effectiveRegistry());
}

// Un cancello per una rotta che serve DUE voci (il Ping del pannello e «Chi risponde» usano la stessa lettura di Scopri e Verifica): basta una.
function requireAnyCap(caps) {
  for (const c of caps) if (!permissions.isKnownCapability(c)) throw new Error('Capacita\' sconosciuta nel registro dei permessi: ' + c);
  return function (req, res, next) {
    if (caps.some(c => canDo(req.session?.user, c, req.params?.id))) return next();
    return res.status(403).json({ ok: false, code: 'forbidden', error: 'Non hai il permesso per questa azione' });
  };
}

function requireCap(cap) {
  if (!permissions.isKnownCapability(cap)) throw new Error('Capacita\' sconosciuta nel registro dei permessi: ' + cap);
  return function (req, res, next) {
    if (canDo(req.session?.user, cap, req.params?.id)) return next();
    return res.status(403).json({ ok: false, code: 'forbidden', error: 'Non hai il permesso per questa azione' });
  };
}

// ---- Route handlers ---------------------------------------------------------

function loginPage(req, res) {
  if (DEV_NO_AUTH || req.session?.user) return res.redirect(safeNextPath(req.query?.next));
  res.sendFile(path.join(__dirname, 'login.html'));
}

// ⚠️ ASINCRONO, e non per eleganza: bcrypt a costo 12 e' ~340 ms di CPU (misurati), e con
// `compareSync` il server intero — anche le API del monitoraggio, anche chi e' gia'
// loggato — restava fermo per tutto quel tempo, a OGNI tentativo (riuscito o no, perche'
// il confronto si fa sempre). `compare` cede il controllo fra una fetta e l'altra
// (bcryptjs lavora a fette di <=100 ms): il costo in CPU e' lo stesso, ma il server
// resta vivo. Express 4 non raccoglie le promesse rifiutate di un handler: l'errore si
// prende QUI, o la richiesta resta appesa.
// Apre la sessione di un utente già riconosciuto (password, e secondo fattore se c'è).
// Anti session-fixation: si RIGENERA l'id di sessione al passaggio da anonimo ad autenticato, così un id piantato prima del login
// (via cookie preimpostato) non sopravvive all'accesso. Solo DOPO la rigenerazione si scrive l'utente.
function _openSession(req, res, user, loginEpoch, onOpen) {
  req.session.regenerate(regenErr => {
    if (regenErr) return res.status(500).json({ ok: false, error: 'Errore sessione' });
    // L'epoca CORRENTE entra nella sessione nuova; quelle già aperte restano all'epoca in cui sono nate e, se è passata,
    // muoiono alla prossima richiesta.
    req.session.user = { id: user.id, username: user.username, role: user.role, epoch: loginEpoch };
    req.session.save(err => {
      if (err) return res.status(500).json({ ok: false, error: 'Errore sessione' });
      if (onOpen) return onOpen();   // l'accesso SSO risponde con una pagina, non con JSON
      res.json({ ok: true, user: _publicUser(req.session.user) });
    });
  });
}

// Il secondo fattore: il suo giro (biglietto, codici, iscrizione) sta in server/mfa.js; qui solo le prese su ciò che è di auth.js.
const mfa = createMfa({
  secret: SESSION_SECRET,
  loadUsers: () => loadUsers(), saveUsers: (u) => saveUsers(u),
  openSession: (req, res, user, epoch) => _openSession(req, res, user, epoch),
  checkPassword: async (user, password) => {
    const cmp = await _withBcryptSlot(() => bcrypt.compare(password, user.passwordHash));
    return cmp.busy ? null : cmp.value;
  },
  epochOf: (id) => _epochOf(id), bumpEpoch: (id) => _bumpEpoch(id),
  requireAdmin: (req, res, next) => requireAdmin(req, res, next),
  log: (entry) => { try { require('./server/settings-store').logEvent(entry); } catch (_) { /* il registro non deve mai fermare un accesso */ } },
});

// L'accesso con il provider aziendale: il giro sta in server/oidc.js; qui le prese su ciò che è di auth.js. Un account SSO ha una
// password che NESSUNO conosce (un hash di 32 byte casuali): con la sola password non si entra, e un amministratore può comunque
// impostarne una dalla scheda Utenti.
const oidc = createOidc({
  getConfig: () => require('./server/settings-store').getSsoForUse(),
  loadUsers: () => loadUsers(), saveUsers: (u) => saveUsers(u), nextId: (u) => nextUserId(u),
  unusablePasswordHash: () => bcrypt.hashSync(crypto.randomBytes(32).toString('base64'), 4),
  openSession: (req, res, user, epoch, onOpen) => _openSession(req, res, user, epoch, onOpen),
  epochOf: (id) => _epochOf(id), bumpEpoch: (id) => _bumpEpoch(id),
  log: (entry) => { try { require('./server/settings-store').logEvent(entry); } catch (_) { /* il registro non deve mai fermare un accesso */ } },
});

async function loginApi(req, res) {
  try {
    const { username, password } = req.body ?? {};
    // Tipo controllato PRIMA di usarli: un body {"username":{}} arrivava a
    // toLowerCase() e usciva come 500 (smoke 06/09).
    if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
      return res.status(400).json({ ok: false, error: 'Username e password obbligatori' });
    }

    const users = loadUsers();
    const user  = users.find(u => u.username.toLowerCase() === username.toLowerCase());

    // Anti user-enumeration: esegui SEMPRE un compare bcrypt (contro l'hash fittizio
    // se l'utente non esiste) così il tempo di risposta non distingue "username
    // sconosciuto" da "password errata".
    const loginEpoch = user ? _epochOf(user.id) : null;
    const cmp = await _withBcryptSlot(() => bcrypt.compare(password, user ? user.passwordHash : _DUMMY_HASH));
    if (cmp.busy) return _busy(res);
    const okPw = cmp.value;
    if (!user || !okPw || _epochOf(user.id) !== loginEpoch) {
      return res.status(401).json({ ok: false, error: 'Credenziali non valide' });
    }

    // Con il secondo fattore attivo la password NON basta: niente sessione, un biglietto firmato (5 minuti) per il passo dopo
    // (POST /api/auth/login/mfa, server/mfa.js). Chi non lo ha acceso entra come sempre.
    if (mfa.hasMfa(user)) return res.json({ ok: true, mfa: 'required', ticket: mfa.makeTicket(user, loginEpoch) });
    _openSession(req, res, user, loginEpoch);
  } catch (e) {
    console.error('[auth] login:', e && e.message);
    if (!res.headersSent) res.status(500).json({ ok: false, error: 'Errore interno' });
  }
}

function logoutApi(req, res) {
  req.session.destroy(() => {
    res.clearCookie('infranet.sid');
    res.json({ ok: true });
  });
}

// La versione dell'app la dice il SERVER, dal package.json: la testata la mostra sotto il logo
// (lib/app-version.js) e non e' un quinto posto da toccare al rilascio.
const APP_VERSION = require('./package.json').version;

function meApi(req, res) {
  // `passwordGenerated` sta FUORI da `user`: `user` e' la sessione, questo e' lo stato del file utenti, e si
  // legge a ogni richiesta cosi' sparisce non appena la password cambia, senza un nuovo login.
  const user = _publicUser(req.session.user);
  const record = loadUsers().find(u => u.id === req.session.user.id);
  user.dashboardSections = _validDashboardSections((record && record.dashboardSections) || req.session.user.dashboardSections);
  user.mfa = mfa.hasMfa(record);   // il secondo fattore di QUESTO account: sì/no (mai il segreto)
  user.sso = !!(record && record.sso);   // arriva dal provider aziendale: niente password né codice locali
  if (user.role === 'technician') user.editProjects = editableProjects(user);
  // I valori EFFETTIVI dei permessi (le scelte dell'amministratore sopra quelli iniziali): la pagina li usa per mostrare solo cio' che il server accetta.
  const permissions = require('./server/settings-store').effectiveRegistry();
  // Solo all'amministratore, e solo se serve: le cartelle dei dati in cui il server non puo' scrivere (server/data-writable.js).
  const dw = require('./server/data-writable');
  const unwritable = user.role === 'admin' ? dw.unwritableDirs(dw.dataDirs(USERS_FILE)) : [];
  res.json({ ok: true, user, permissions, version: APP_VERSION,
             passwordGenerated: _hasGeneratedPassword(req.session.user.id), ...(unwritable.length ? { unwritable } : {}) });
}

const DASHBOARD_SECTIONS = Object.freeze(['complete', 'truth', 'margin', 'recovery', 'security', 'health']);
const DEFAULT_DASHBOARD_SECTIONS = Object.freeze(['complete', 'truth', 'margin']);
function _validDashboardSections(value) {
  if (!Array.isArray(value)) return [...DEFAULT_DASHBOARD_SECTIONS];
  const sections = value.filter((key, i) => DASHBOARD_SECTIONS.includes(key) && value.indexOf(key) === i);
  return sections.length ? sections : [...DEFAULT_DASHBOARD_SECTIONS];
}
function dashboardPreferencesApi(req, res) {
  const sections = req.body && req.body.dashboardSections;
  if (!Array.isArray(sections) || sections.length < 1 || sections.length > DASHBOARD_SECTIONS.length ||
      sections.some((key, i) => !DASHBOARD_SECTIONS.includes(key) || sections.indexOf(key) !== i)) {
    return res.status(400).json({ ok: false, error: 'Sezioni Dashboard non valide' });
  }
  const users = loadUsers();
  const idx = users.findIndex(u => u.id === req.session.user.id);
  if (idx < 0 && DEV_NO_AUTH) {
    req.session.user.dashboardSections = [...sections];
    return req.session.save(err => {
      if (err) return res.status(500).json({ ok: false, error: 'Errore nel salvataggio delle preferenze' });
      res.json({ ok: true, dashboardSections: [...sections] });
    });
  }
  if (idx < 0) return res.status(404).json({ ok: false, error: 'Utente non trovato' });
  users[idx].dashboardSections = [...sections];
  saveUsers(users);
  res.json({ ok: true, dashboardSections: [...sections] });
}

// Cambio password del PROPRIO account: ogni utente autenticato, viewer inclusi
// (che non hanno accesso alla gestione utenti admin-only). Richiede la password
// ATTUALE — difende da una sessione lasciata aperta o dirottata — e rispetta la
// policy. Le ALTRE sessioni dell'utente muoiono (epoca+1); QUESTA resta viva
// perché ne riallineiamo l'epoca: cambiare la propria password non deve
// disconnettere chi la sta cambiando.
// Asincrono per la stessa ragione del login (v. loginApi) — e qui pesa di piu': la rotta
// non ha limite di tentativi, quindi anche un viewer poteva fermare il server a
// ripetizione con password attuali sbagliate.
// ⚠️ Gli `await` stanno FUORI dalla sezione che legge e riscrive users.json: con l'I/O
// sincrona di prima nessun'altra richiesta poteva infilarsi fra la lettura e la
// scrittura, ed e' una garanzia che un await in mezzo butterebbe via (due cambi di
// password insieme, o un reset dell'admin, si sovrascriverebbero a vicenda). Quindi: si
// verifica e si calcola l'hash nuovo, POI si rilegge e si scrive senza cedere il
// controllo, controllando che l'hash verificato sia ancora quello dell'utente.
async function changeOwnPassword(req, res) {
  try {
    const { currentPassword, newPassword } = req.body ?? {};
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
      return res.status(400).json({ ok: false, error: 'Password attuale e nuova obbligatorie' });
    }
    const pErr = _passwordError(newPassword);
    if (pErr) return res.status(400).json({ ok: false, error: pErr });

    const uid     = req.session.user.id;
    const current = loadUsers().find(u => u.id === uid);
    if (!current) return res.status(404).json({ ok: false, error: 'Utente non trovato' });

    // Il confronto si fa SEMPRE (non un ramo che salta il bcrypt): la password attuale
    // sbagliata è un 403, non un errore di forma.
    // Confronto e hash nuovo nello STESSO posto del cancello: sono un'operazione sola.
    const done = await _withBcryptSlot(async () => (
      (await bcrypt.compare(currentPassword, current.passwordHash))
        ? { newHash: await bcrypt.hash(newPassword, BCRYPT_COST) }
        : { wrong: true }));
    if (done.busy) return _busy(res);
    if (done.value.wrong) {
      return res.status(403).json({ ok: false, error: 'Password attuale errata' });
    }
    const newHash = done.value.newHash;

    // ── sezione critica: SENZA await ──
    const users = loadUsers();
    const idx   = users.findIndex(u => u.id === uid);
    if (idx < 0) return res.status(404).json({ ok: false, error: 'Utente non trovato' });
    if (users[idx].passwordHash !== current.passwordHash) {
      return res.status(409).json({ ok: false, error: 'La password è stata modificata nel frattempo: riprova' });
    }
    users[idx].passwordHash = newHash;
    delete users[idx].passwordGenerated;                    // ora la password l'ha scelta una persona
    saveUsers(users);
    _bumpEpoch(uid);                                        // le ALTRE sessioni muoiono
    req.session.user.epoch = _epochOf(uid);                 // ...ma non questa
    req.session.save(err => {
      if (err) return res.status(500).json({ ok: false, error: 'Errore sessione' });
      res.json({ ok: true });
    });
  } catch (e) {
    console.error('[auth] cambio password:', e && e.message);
    if (!res.headersSent) res.status(500).json({ ok: false, error: 'Errore interno' });
  }
}

// ---- User CRUD (admin only) -------------------------------------------------

function listUsers(req, res) {
  const users = loadUsers().map(({ id, username, role, createdAt, editProjects, mfa: m, sso }) =>
    ({ id, username, role, createdAt, mfa: !!(m && m.enabled), ...(sso && { sso: true }), ...(role === 'technician' && { editProjects: editProjects || [] }) }));
  res.json(users);
}

function createUser(req, res) {
  const { password, role } = req.body ?? {};
  // Lo username si taglia PRIMA di ogni confronto: « mario » e «mario» sono lo stesso account (il login legge il primo che trova, e il
  // secondo, anche se admin, non si raggiunge piu').
  const username = typeof req.body?.username === 'string' ? req.body.username.trim() : req.body?.username;
  if (!username || !password) {
    return res.status(400).json({ ok: false, error: 'Username e password obbligatori' });
  }
  if (typeof username !== 'string') {
    return res.status(400).json({ ok: false, error: 'Username non valido' });
  }
  if (username.length > MAX_USERNAME_LEN) {
    return res.status(400).json({ ok: false, error: `Username troppo lungo: massimo ${MAX_USERNAME_LEN} caratteri` });
  }
  if (!userRoles.includes(role)) {
    return res.status(400).json({ ok: false, error: 'Ruolo non valido' });
  }
  const users = loadUsers();
  if (users.find(u => u.username.toLowerCase() === username.toLowerCase())) {
    return res.status(409).json({ ok: false, error: 'Username già esistente' });
  }
  const pErr = _passwordError(password);
  if (pErr) return res.status(400).json({ ok: false, error: pErr });
  const now  = new Date().toISOString().replace('T', ' ').substring(0, 19);
  const user = {
    id:           nextUserId(users),
    username,
    passwordHash: bcrypt.hashSync(password, BCRYPT_COST),
    role,
    createdAt:    now,
  };
  users.push(user);
  saveUsers(users);
  res.status(201).json({ ok: true, user: { id: user.id, username: user.username, role: user.role, createdAt: user.createdAt } });
}

function updateUser(req, res) {
  const id    = parseInt(req.params.id);
  const users = loadUsers();
  const idx   = users.findIndex(u => u.id === id);
  if (idx < 0) return res.status(404).json({ ok: false, error: 'Utente non trovato' });

  const { password, role } = req.body ?? {};

  // Se si imposta una nuova password, deve rispettare la policy (lunghezza).
  if (password !== undefined) {
    const pErr = _passwordError(password);
    if (pErr) return res.status(400).json({ ok: false, error: pErr });
  }
  // Il ruolo, se c'e', e' uno dei due che esistono (come in createUser): prima qualsiasi valore finiva nel file
  if (role != null && !userRoles.includes(role)) {
    return res.status(400).json({ ok: false, error: 'Ruolo non valido' });
  }
  // Impedisce di cambiare il proprio ruolo
  if (req.session.user.id === id && role && role !== users[idx].role) {
    return res.status(400).json({ ok: false, error: 'Non puoi cambiare il tuo ruolo' });
  }
  // Impedisce di eliminare l'ultimo admin
  if (role != null && role !== 'admin' && users[idx].role === 'admin') {
    const adminCount = users.filter(u => u.role === 'admin').length;
    if (adminCount <= 1) {
      return res.status(400).json({ ok: false, error: 'Deve esistere almeno un amministratore' });
    }
  }

  // Invalida le sessioni attive dell'utente se password o ruolo cambiano
  // (check PRIMA di aggiornare users[idx] per confrontare il valore corrente)
  const invalidate = password || (role && role !== users[idx].role);

  const grants = req.body?.editProjects;
  if (grants !== undefined) {
    const known = new Set(listProjects().map(p => p.id));
    if ((role || users[idx].role) !== 'technician' || !Array.isArray(grants) ||
        grants.some(p => !Number.isSafeInteger(p) || !known.has(p))) {
      return res.status(400).json({ ok: false, error: 'Assegnazione progetti non valida' });
    }
    users[idx].editProjects = [...new Set(grants)];
  }
  if (role) users[idx].role = role;
  if (users[idx].role !== 'technician') delete users[idx].editProjects;
  if (password) {
    users[idx].passwordHash = bcrypt.hashSync(password, BCRYPT_COST);
    delete users[idx].passwordGenerated;                    // la password l'ha scelta un amministratore, non il server
  }

  saveUsers(users);
  if (invalidate) _bumpEpoch(id);
  res.json({ ok: true, user: { id: users[idx].id, username: users[idx].username, role: users[idx].role } });
}

function deleteUser(req, res) {
  const id    = parseInt(req.params.id);
  if (req.session.user.id === id) {
    return res.status(400).json({ ok: false, error: 'Non puoi eliminare te stesso' });
  }
  const users = loadUsers();
  const user  = users.find(u => u.id === id);
  if (!user) return res.status(404).json({ ok: false, error: 'Utente non trovato' });

  if (user.role === 'admin') {
    const adminCount = users.filter(u => u.role === 'admin').length;
    if (adminCount <= 1) {
      return res.status(400).json({ ok: false, error: 'Deve esistere almeno un amministratore' });
    }
  }

  _bumpEpoch(id); // ogni sessione dell'utente muore alla prossima richiesta; un futuro utente con lo stesso id non le eredita
  saveUsers(users.filter(u => u.id !== id));
  res.json({ ok: true, deleted_id: id });
}

// ---- Registra route su app Express -----------------------------------------

function register(app) {
  ensureDefaultAdmin();

  // Dietro reverse-proxy TLS: fidati dell'header X-Forwarded-Proto così il
  // cookie `secure` viene impostato anche se l'hop proxy→app è in chiaro.
  if (TRUST_PROXY) app.set('trust proxy', 1);

  if (DEV_NO_AUTH) {
    console.warn('');
    console.warn('  ⚠️  INFRANET_DEV_NO_AUTH=1 — AUTENTICAZIONE DISABILITATA (solo sviluppo)');
    console.warn('      Chiunque raggiunga il server entra come admin. NON usare in produzione.');
    console.warn('');
  } else if (_DEV_NO_AUTH.requested) {
    // Richiesto ma RIFIUTATO (fail-closed, SEC-M2): l'auth resta attiva.
    console.warn('');
    console.warn('  🔒 INFRANET_DEV_NO_AUTH=1 IGNORATO — auth ATTIVA.');
    console.warn(`      Motivo: ${_DEV_NO_AUTH.reason}. Il bypass è ammesso solo su loopback e fuori produzione.`);
    console.warn('');
  }

  app.use(sessionMiddleware());

  // Pagina login — pubblica
  app.get('/login', loginPage);

  // API auth — pubbliche
  app.post('/api/auth/login',  loginIpLimiter, loginLimiter, loginApi);
  app.post('/api/auth/logout', logoutApi);
  mfa.registerPublic(app);   // il secondo passo del login: POST /api/auth/login/mfa
  oidc.registerPublic(app);  // l'accesso con il provider aziendale: /api/auth/oidc/config|start|callback

  // Tutto il resto richiede autenticazione
  app.use(requireAuth);

  // API auth — autenticate
  app.get('/api/auth/me', meApi);
  app.put('/api/auth/preferences', dashboardPreferencesApi);
  app.post('/api/auth/password', changeOwnPassword);   // cambio password proprio (ogni ruolo)
  mfa.registerPrivate(app);   // iscrizione / spegnimento del proprio secondo fattore, e il reset dell'amministratore

  // API utenti — solo admin
  app.get   ('/api/auth/users',     requireAdmin, listUsers);
  app.post  ('/api/auth/users',     requireAdmin, createUser);
  app.put   ('/api/auth/users/:id', requireAdmin, updateUser);
  app.delete('/api/auth/users/:id', requireAdmin, deleteUser);
}

module.exports = {
  register, requireAdmin, requireCap, requireAnyCap, canDo, userRoles, editableProjects, assignProject, forgetProjectAccess,
  // esposti per i test (F16): store utenti + inizializzazione admin
  loadUsers, saveUsers, ensureDefaultAdmin, _readUsersFile, USERS_FILE,
  // SEC-M2: guardia pura del bypass auth (loopback + non-produzione)
  _computeDevNoAuth,
  // policy password (pura, testabile a tavolino)
  _passwordError, MIN_PASSWORD_LEN,
  // il cancello dei confronti bcrypt: i test ne leggono lo stato (active/waiting) durante una raffica
  _bcryptGate,
  // la route di modifica utente, per provarla senza montare il server
  _updateUser: updateUser,
  _createUser: createUser,
  _validDashboardSections,
  _dashboardPreferencesApi: dashboardPreferencesApi,
};

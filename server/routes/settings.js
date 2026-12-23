'use strict';
// ============================================================
//  server/routes/settings.js — la pagina «Impostazioni»: i parametri dell'installazione. SOLO AMMINISTRATORE.
//
//    • GET  /api/settings                          → i parametri, MASCHERATI (mai un segreto: solo `passwordSet`)
//    • PUT  /api/settings/notifications/mail       → salva la posta (un campo non mandato non cambia; la password solo se mandata)
//    • PUT  /api/settings/notifications/rules      → le regole: quali avvisi, ogni quanto, quanti al giorno, orari silenziosi
//    • POST /api/settings/notifications/mail/test  → «Prova»: manda UN messaggio di prova con i campi del modulo, SENZA salvare
//    • PUT  /api/settings/notifications/telegram | webhook, e POST …/telegram|webhook/test → lo stesso per gli altri due canali (il token e l'URL
//      sono segreti: stessa regola della password — non tornano mai, non mandati = invariati, '' = tolti)
//    • PUT  /api/settings/sso (l'indirizzo pubblico), PUT /api/settings/sso/providers/:id e POST …/:id/test → l'accesso con i provider (OpenID Connect);
//      il segreto del client come gli altri segreti; «Prova» legge scoperta e chiavi del provider e dice l'indirizzo di ritorno, SENZA salvare
//    • PUT  /api/settings/permissions → la tabella dei permessi per ruolo (le scelte sopra il registro; la colonna amministratore non si cambia)
//    • GET  /api/settings/log                      → il registro: chi ha cambiato cosa e quando (mai i valori dei segreti)
//
//  Montata DOPO auth.register: tutte le route sono dietro la sessione, e qui anche dietro `requireAdmin`.
//  L'assistente AI resta alle sue rotte (/api/ai/config): la pagina le usa, non le sposta.
// ============================================================
const express = require('express');
const auth = require('../../auth');
const store = require('../settings-store');
const deadlines = require('../deadlines-store');
const mailer = require('../mailer');
const queue = require('../notify-queue');
const notifiers = require('../notifiers');
const oidcMod = require('../oidc');

const router = express.Router();
router.use('/api/settings', auth.requireAdmin);

const _who = (req) => (req.session && req.session.user && (req.session.user.username || req.session.user.id)) || '?';

router.get('/api/settings', (req, res) => {
  res.json({ ok: true, settings: store.getSettings(), state: queue.getState() });
});

// ── Scadenze (certificati, licenze, garanzie) ────────────────────────────────
router.get('/api/settings/deadlines', (req, res) => {
  res.json({ ok: true, items: deadlines.list(), devices: deadlines.fromDevices() });
});

router.put('/api/settings/deadlines', express.json({ limit: '20kb' }), (req, res) => {
  const out = deadlines.save(req.body);
  if (out.error) return res.status(out.error === 'missing' ? 404 : 400).json({ ok: false, error: out.error });
  res.json({ ok: true, id: out.id, items: out.items });
});

router.delete('/api/settings/deadlines/:id', (req, res) => {
  const out = deadlines.remove(req.params.id);
  if (out.error) return res.status(404).json({ ok: false, error: out.error });
  res.json({ ok: true, items: out.items });
});

// Il file del certificato arriva in base64 e NON si salva: se ne leggono nome e scadenza.
router.post('/api/settings/deadlines/read-cert', express.json({ limit: '200kb' }), (req, res) => {
  const data = req.body && typeof req.body.data === 'string' ? req.body.data : '';
  const out = data ? deadlines.readCertificate(Buffer.from(data, 'base64')) : { error: 'not-a-certificate' };
  if (out.error) return res.status(400).json({ ok: false, error: out.error });
  res.json({ ok: true, name: out.name, expires: out.expires });
});

router.get('/api/settings/log', (req, res) => {
  res.json({ ok: true, log: store.getLog() });
});

router.put('/api/settings/notifications/mail', express.json({ limit: '20kb' }), (req, res) => {
  const out = store.setMail(req.body, _who(req));
  if (out.error) return res.status(400).json({ ok: false, error: out.error, bad: out.bad });
  res.json({ ok: true, settings: out.settings });
});

router.put('/api/settings/notifications/rules', express.json({ limit: '20kb' }), (req, res) => {
  const out = store.setRules(req.body, _who(req));
  res.json({ ok: true, rules: out.rules, state: queue.getState() });
});

// ── Gli avvisi in attesa: si vedono e si possono svuotare (la coda non parte se nessun canale e' acceso) ──
router.get('/api/settings/notifications/queue', (req, res) => {
  res.json(Object.assign({ ok: true }, queue.listEvents()));
});

router.post('/api/settings/notifications/queue/clear', (req, res) => {
  const out = queue.clearQueue();
  if (out.busy) return res.status(409).json({ ok: false, error: 'busy' });
  store.logEvent({ by: _who(req), what: 'notifications.queue.clear', ok: true, n: out.cleared });
  res.json({ ok: true, cleared: out.cleared, state: queue.getState() });
});

// «Prova» in corso: uno alla volta (un amministratore che preme dieci volte non fa partire dieci connessioni).
let _testing = false;

router.post('/api/settings/notifications/mail/test', express.json({ limit: '20kb' }), async (req, res) => {
  if (_testing) return res.status(429).json({ ok: false, error: 'busy' });
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const lang = body.lang === 'en' ? 'en' : 'it';
  const cfg = store.getMailForSend(body.config);
  const rcpt = mailer.parseRecipients(cfg.to);
  _testing = true;
  try {
    if (!rcpt.ok.length) throw new mailer.MailError('config', 'config: nessun destinatario');
    const text = lang === 'en'
      ? 'If you can read this, InfraNet Pro can send mail with these settings.\n\nIt is a test: nothing was saved.\n'
      : 'Se leggi questo messaggio, InfraNet Pro riesce a mandare la posta con queste impostazioni.\n\nÈ una prova: non è stato salvato niente.\n';
    const subject = lang === 'en' ? 'InfraNet Pro — test message' : 'InfraNet Pro — messaggio di prova';
    const msg = mailer.buildMessage({ from: cfg.from, to: rcpt.ok, subject, text });
    const r = await mailer.sendMail(cfg, rcpt.ok, msg);
    store.logEvent({ by: _who(req), what: 'notifications.mail.test', ok: true });
    res.json({ ok: true, accepted: r.accepted, recipients: rcpt.ok.length });
  } catch (e) {
    const code = (e && e.code && mailer.CODES.includes(e.code)) ? e.code : 'protocol';
    store.logEvent({ by: _who(req), what: 'notifications.mail.test', ok: false, code });
    // il CODICE dice cosa è andato storto; il testo grezzo del server non esce (può citare l'account)
    res.json({ ok: false, code });
  } finally {
    _testing = false;
  }
});

// ── Telegram e webhook ───────────────────────────────────────────────────────
const _CHANNELS = { telegram: (b, who) => store.setTelegram(b, who), webhook: (b, who) => store.setWebhook(b, who) };

router.put('/api/settings/notifications/:channel(telegram|webhook)', express.json({ limit: '20kb' }), (req, res) => {
  const out = _CHANNELS[req.params.channel](req.body, _who(req));
  if (out.error) return res.status(400).json({ ok: false, error: out.error });
  res.json({ ok: true, settings: out.settings });
});

const _testingCh = new Set();

router.post('/api/settings/notifications/:channel(telegram|webhook)/test', express.json({ limit: '20kb' }), async (req, res) => {
  const ch = req.params.channel;
  if (_testingCh.has(ch)) return res.status(429).json({ ok: false, error: 'busy' });
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const en = body.lang === 'en';
  const cfg = store.getChannelForSend(ch, body.config);
  const digest = {
    subject: en ? 'InfraNet Pro — test message' : 'InfraNet Pro — messaggio di prova',
    text: en ? 'If you can read this, InfraNet Pro can reach this channel with these settings.\n\nIt is a test: nothing was saved.\n'
             : 'Se leggi questo messaggio, InfraNet Pro raggiunge questo canale con queste impostazioni.\n\nÈ una prova: non è stato salvato niente.\n',
  };
  _testingCh.add(ch);
  try {
    if (ch === 'telegram') await notifiers.sendTelegram(cfg, digest);
    else await notifiers.sendWebhook(cfg, digest, []);
    store.logEvent({ by: _who(req), what: 'notifications.' + ch + '.test', ok: true });
    res.json({ ok: true });
  } catch (e) {
    const code = (e && e.code && notifiers.CODES.includes(e.code)) ? e.code : 'protocol';
    store.logEvent({ by: _who(req), what: 'notifications.' + ch + '.test', ok: false, code, status: e && e.status });
    // il codice (e lo stato HTTP del webhook, che non è un segreto); mai l'indirizzo né il token
    res.json(Object.assign({ ok: false, code }, e && e.status ? { status: e.status } : {}));
  } finally {
    _testingCh.delete(ch);
  }
});

// ── Accesso con i provider (OpenID Connect) ───────────────────────────────────
// L'indirizzo pubblico di InfraNet è uno per tutti; ogni provider ha le sue rotte: salva e «Prova».
// ── Cataloghi OUI (IEEE) e PEN (IANA): stato, aggiornamento da internet o da file, ritorno alla copia precedente ─────────
const catalogs = require('../catalogs');
const _catErr = (res, e) => {
  if (!(e instanceof catalogs.CatalogError)) return res.status(500).json({ ok: false, error: 'internal' });
  const code = e.code, status = code === 'shrink' || code === 'busy' ? 409 : code === 'network' ? 502 : code === 'noPrevious' ? 404 : 400;
  return res.status(status).json(Object.assign({ ok: false, error: code }, e.extra || {}));
};
const _catLog = (req, what, id, source, status) => store.logEvent({ by: _who(req), what, channel: id, fields: source ? [source] : undefined, n: status.count, ok: true });

router.get('/api/settings/catalogs', (req, res) => {
  res.json({ ok: true, oui: catalogs.status('oui'), pen: catalogs.status('pen') });
});

router.post('/api/settings/catalogs/:id(oui|pen)/update', express.json({ limit: '20kb' }), async (req, res) => {
  try {
    const out = await catalogs.updateFromNetwork(req.params.id, { force: !!(req.body && req.body.force) });
    _catLog(req, 'catalog.data.update', req.params.id, 'network', out.status);
    res.json(Object.assign({ ok: true }, out));
  } catch (e) { _catErr(res, e); }
});

router.post('/api/settings/catalogs/:id(oui|pen)/upload', express.json({ limit: '20mb' }), (req, res) => {
  try {
    const out = catalogs.updateFromFiles(req.params.id, req.body && req.body.files, { force: !!(req.body && req.body.force) });
    _catLog(req, 'catalog.data.update', req.params.id, 'file', out.status);
    res.json(Object.assign({ ok: true }, out));
  } catch (e) { _catErr(res, e); }
});

router.post('/api/settings/catalogs/:id(oui|pen)/restore', express.json({ limit: '20kb' }), (req, res) => {
  try {
    const out = catalogs.restorePrevious(req.params.id);
    _catLog(req, 'catalog.data.restore', req.params.id, '', out.status);
    res.json(Object.assign({ ok: true }, out));
  } catch (e) { _catErr(res, e); }
});

// ── Catalogo hardware: da dove si scarica ────────────────────────────────────────────────────────────────────────────
router.put('/api/settings/catalog', express.json({ limit: '20kb' }), (req, res) => {
  const out = store.setCatalogSource(req.body, _who(req));
  if (out.error) return res.status(400).json({ ok: false, error: out.error });
  res.json({ ok: true, settings: out.settings });
});

router.put('/api/settings/sso', express.json({ limit: '20kb' }), (req, res) => {
  const out = store.setSsoShared(req.body, _who(req));
  if (out.error) return res.status(400).json({ ok: false, error: out.error });
  res.json({ ok: true, settings: out.settings });
});

router.put('/api/settings/sso/providers/:id', express.json({ limit: '20kb' }), (req, res) => {
  const out = store.setSsoProvider(req.params.id, req.body, _who(req));
  if (out.error) return res.status(400).json({ ok: false, error: out.error, field: out.field });
  res.json({ ok: true, settings: out.settings });
});

const _testingSso = new Set();
const _probe = oidcMod.createOidc({ getConfig: () => store.getSsoForUse() });

router.post('/api/settings/sso/providers/:id/test', express.json({ limit: '60kb' }), async (req, res) => {
  const id = req.params.id;
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const t = store.getSsoProviderForTest(id, body.config, body.publicUrl);
  if (!t) return res.status(404).json({ ok: false, error: 'provider' });
  if (_testingSso.has(id)) return res.status(429).json({ ok: false, error: 'busy' });
  _testingSso.add(id);
  try {
    const r = await _probe.probe(id, t.cfg, t.publicUrl);
    store.logEvent({ by: _who(req), what: 'access.sso.test', ok: true, channel: id });
    res.json({ ok: true, redirectUri: r.redirectUri, keys: r.keys, host: r.endpointHost });
  } catch (e) {
    const code = (e && e.code && oidcMod.CODES.includes(e.code)) ? e.code : 'network';
    store.logEvent({ by: _who(req), what: 'access.sso.test', ok: false, code, channel: id });
    // il codice, e quale pezzo (indirizzo, scoperta, chiavi): mai il testo grezzo del provider
    res.json({ ok: false, code, part: e && e.message && /^[\w-]{1,40}$/.test(e.message) ? e.message : undefined });
  } finally {
    _testingSso.delete(id);
  }
});

// ── Backup degli apparati: la cartella dove un programma salva i file (fonte «Cartella», server/device-backup-folder.js) ──
// Si legge solo nome, data e dimensione dei file: mai il contenuto. Un «Prova» legge la cartella scritta nel modulo SENZA salvarla.
router.put('/api/settings/device-backup/folder', express.json({ limit: '20kb' }), (req, res) => {
  const out = store.setDeviceBackupFolder(req.body, _who(req));
  if (out.error) return res.status(400).json({ ok: false, error: out.error });
  if (out.changed) {
    try { require('../device-backup-store').dropSource('folder'); } catch (_) { /* si rifanno alla prossima lettura */ }   // quel che disse la cartella di prima non vale per la nuova
    try { require('../device-backup-sync').markStale(); } catch (_) { /* il prossimo giro parte comunque */ }
  }
  res.json({ ok: true, settings: out.settings });
});

// ── Backup degli apparati: l'interruttore del ripristino (SPENTO di serie, solo amministratore) ──
router.put('/api/settings/device-backup/restore', express.json({ limit: '2kb' }), (req, res) => {
  const out = store.setDeviceBackupRestore(req.body, _who(req));
  if (out.error) return res.status(400).json({ ok: false, error: out.error });
  res.json({ ok: true, settings: out.settings });
});

router.post('/api/settings/device-backup/folder/test', express.json({ limit: '20kb' }), (req, res) => {
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const dir = typeof body.path === 'string' && body.path.trim() ? body.path : store.getDeviceBackupFolder();
  if (!dir) return res.json({ ok: false, code: 'path' });
  const folder = require('../device-backup-folder');
  const sync = require('../device-backup-sync');
  const { devices } = sync.collect(folder.provider.methods, true);
  res.json(folder.probe(dir, devices, Date.now()));
});

// ── Backup degli apparati: l'accesso a Semaphore (fonte «Ansible», server/device-backup-semaphore.js) ──────────────────
// Il token e' un SEGRETO: entra, non esce mai (alla pagina solo `tokenSet`), non va nel registro; '' lo toglie; non mandato = invariato.
router.put('/api/settings/device-backup/semaphore', express.json({ limit: '20kb' }), (req, res) => {
  const out = store.setDeviceBackupSemaphore(req.body, _who(req));
  if (out.error) return res.status(400).json({ ok: false, error: out.error });
  if (out.fields.length) {
    try { require('../device-backup-store').dropSource('semaphore'); } catch (_) { /* si rifanno alla prossima lettura */ }   // un altro server, progetto o modello: quel che si sapeva non vale
  }
  if (out.changed) { try { require('../device-backup-sync').markStale(); } catch (_) { /* il prossimo giro parte comunque */ } }
  res.json({ ok: true, settings: out.settings });
});

// «Prova»: usa i campi del modulo (il token salvato solo se l'indirizzo e' lo stesso) e NON salva. Risponde con progetti e modelli per le due scelte.
const _testingSem = { on: false };
router.post('/api/settings/device-backup/semaphore/test', express.json({ limit: '20kb' }), async (req, res) => {
  const t = store.getDeviceBackupSemaphoreForTest(req.body);
  if (t.error) return res.json({ ok: false, code: t.error });
  if (_testingSem.on) return res.status(429).json({ ok: false, code: 'busy' });
  _testingSem.on = true;
  try {
    const pid = Number(req.body && req.body.projectId);
    const r = await require('../device-backup-semaphore').probe(t.cfg, Number.isInteger(pid) && pid > 0 ? pid : t.cfg.projectId);
    res.json(r);
  } catch (e) {
    res.json({ ok: false, code: String((e && e.infra && e.code) || 'network').slice(0, 40) });   // il codice, mai il testo: potrebbe portare un indirizzo
  } finally { _testingSem.on = false; }
});

// I sistemi operativi degli apparati col metodo Ansible, in tutti i progetti: quanti ce ne sono per ciascuno e quanti non ne hanno uno indicato.
// Serve alla tabella dei modelli per proporre le righe che mancano. Solo conteggi: nessun nome di apparato.
router.get('/api/settings/device-backup/os-in-use', (req, res) => {
  const { devices } = require('../device-backup-sync').collect(['ansible'], false);
  const byOs = {}; let unset = 0;
  for (const d of devices) { if (d.os) byOs[d.os] = (byOs[d.os] || 0) + 1; else unset++; }
  res.json({ ok: true, unset, byOs });
});

router.put('/api/settings/permissions', express.json({ limit: '20kb' }), (req, res) => {
  const out = store.setPermissions(req.body, _who(req));
  if (out.error) return res.status(400).json({ ok: false, error: out.error });
  res.json({ ok: true, settings: out.settings });
});

module.exports = router;

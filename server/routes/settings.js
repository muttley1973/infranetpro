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
//    • PUT  /api/settings/sso, POST /api/settings/sso/test → l'accesso con il provider aziendale (OIDC); il segreto del client come gli altri segreti;
//      «Prova» legge il documento di scoperta e le chiavi del provider e dice l'indirizzo di ritorno da registrare, SENZA salvare
//    • PUT  /api/settings/permissions → la tabella dei permessi per ruolo (le scelte sopra il registro; la colonna amministratore non si cambia)
//    • GET  /api/settings/log                      → il registro: chi ha cambiato cosa e quando (mai i valori dei segreti)
//
//  Montata DOPO auth.register: tutte le route sono dietro la sessione, e qui anche dietro `requireAdmin`.
//  L'assistente AI resta alle sue rotte (/api/ai/config): la pagina le usa, non le sposta.
// ============================================================
const express = require('express');
const auth = require('../../auth');
const store = require('../settings-store');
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
    store.logEvent({ by: _who(req), what: 'notifications.' + ch + '.test', ok: false, code });
    // il codice (e lo stato HTTP del webhook, che non è un segreto); mai l'indirizzo né il token
    res.json(Object.assign({ ok: false, code }, e && e.status ? { status: e.status } : {}));
  } finally {
    _testingCh.delete(ch);
  }
});

// ── Accesso con il provider aziendale (OIDC) ─────────────────────────────────
router.put('/api/settings/sso', express.json({ limit: '20kb' }), (req, res) => {
  const out = store.setSso(req.body, _who(req));
  if (out.error) return res.status(400).json({ ok: false, error: out.error });
  res.json({ ok: true, settings: out.settings });
});

let _testingSso = false;
const _probe = oidcMod.createOidc({ getConfig: () => store.getSsoForUse() });

router.post('/api/settings/sso/test', express.json({ limit: '20kb' }), async (req, res) => {
  if (_testingSso) return res.status(429).json({ ok: false, error: 'busy' });
  const body = (req.body && typeof req.body === 'object') ? req.body : {};
  const cfg = store.getSsoForUse(body.config);
  _testingSso = true;
  try {
    const r = await _probe.probe(cfg);
    store.logEvent({ by: _who(req), what: 'access.sso.test', ok: true });
    res.json({ ok: true, redirectUri: r.redirectUri, keys: r.keys, host: r.endpointHost });
  } catch (e) {
    const code = (e && e.code && oidcMod.CODES.includes(e.code)) ? e.code : 'network';
    store.logEvent({ by: _who(req), what: 'access.sso.test', ok: false, code });
    // il codice, e quale pezzo (indirizzo, scoperta, chiavi): mai il testo grezzo del provider
    res.json({ ok: false, code, part: e && e.message && /^[\w-]{1,40}$/.test(e.message) ? e.message : undefined });
  } finally {
    _testingSso = false;
  }
});

router.put('/api/settings/permissions', express.json({ limit: '20kb' }), (req, res) => {
  const out = store.setPermissions(req.body, _who(req));
  if (out.error) return res.status(400).json({ ok: false, error: out.error });
  res.json({ ok: true, settings: out.settings });
});

module.exports = router;

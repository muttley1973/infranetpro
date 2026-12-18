'use strict';
// ============================================================
//  server/routes/settings.js — la pagina «Impostazioni»: i parametri dell'installazione. SOLO AMMINISTRATORE.
//
//    • GET  /api/settings                          → i parametri, MASCHERATI (mai un segreto: solo `passwordSet`)
//    • PUT  /api/settings/notifications/mail       → salva la posta (un campo non mandato non cambia; la password solo se mandata)
//    • PUT  /api/settings/notifications/rules      → le regole: quali avvisi, ogni quanto, quanti al giorno, orari silenziosi
//    • POST /api/settings/notifications/mail/test  → «Prova»: manda UN messaggio di prova con i campi del modulo, SENZA salvare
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

module.exports = router;

'use strict';
// ============================================================
//  server/notify-queue.js — la CODA delle notifiche e il suo giro: gli eventi aspettano qui finché le regole dicono che è ora.
//
//  data/notify-state.json: { queue:[eventi], sentAt:[istanti degli ultimi invii], dropped, retryAfter, lastFailLogAt }.
//  `tick()` è il giro: guarda le regole (lib/notify-rules.js `planDelivery`), compone UN messaggio con tutti gli eventi in coda,
//  lo manda con la posta (server/mailer.js) e, solo se è partito, li toglie dalla coda. Se non parte, restano.
//
//  ⚠️ Niente si perde in silenzio:
//    • un evento che non parte per l'orario o per il tetto RESTA in coda (e un invio mancato si riprova fra 5 minuti);
//    • un invio che FALLISCE entra nel registro (il codice, mai il testo del server) — la prima volta e poi al più una ogni 30 minuti,
//      così un server di posta spento non riempie il registro di righe uguali;
//    • oltre QUEUE_MAX i più vecchi cadono e si CONTANO: il messaggio dice «+N più vecchi non elencati».
//  Mai un segreto qui dentro: la password sta solo in settings-store e va a mailer.sendMail.
//
//  File iniettabile per i test: INFRANET_NOTIFY_STATE_FILE (o, se c'è INFRANET_SETTINGS_FILE, accanto a lui).
// ============================================================
const fs = require('fs');
const path = require('path');
const { atomicWriteFile, readJsonWithBak } = require('./projects-store');
const rules = require('../lib/notify-rules.js');
const settings = require('./settings-store');
const mailer = require('./mailer');

const FILE = process.env.INFRANET_NOTIFY_STATE_FILE || (process.env.INFRANET_SETTINGS_FILE
  ? process.env.INFRANET_SETTINGS_FILE.replace(/\.json$/i, '') + '-notify.json'
  : path.join(__dirname, '..', 'data', 'notify-state.json'));

const RETRY_MS = 5 * 60 * 1000;
const FAIL_LOG_EVERY_MS = 30 * 60 * 1000;
const SENT_KEEP = 200;

function _read() {
  const v = readJsonWithBak(FILE, { shape: 'object' }).value || {};
  return {
    queue: Array.isArray(v.queue) ? v.queue.filter((e) => e && rules.EVENT_TYPES.includes(e.type)) : [],
    sentAt: (Array.isArray(v.sentAt) ? v.sentAt : []).filter((x) => Number.isFinite(x)).slice(-SENT_KEEP),
    dropped: Number.isFinite(v.dropped) ? v.dropped : 0,
    retryAfter: Number.isFinite(v.retryAfter) ? v.retryAfter : 0,
    lastFailLogAt: Number.isFinite(v.lastFailLogAt) ? v.lastFailLogAt : 0,
  };
}

function _write(s) {
  const dir = path.dirname(FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  atomicWriteFile(FILE, JSON.stringify(s, null, 2), 0o600);
}

/** Mette un evento in coda (se il suo tipo esiste). Ritorna { queued:boolean }. */
function enqueueEvent(event, now) {
  const t = Number.isFinite(now) ? now : Date.now();
  const s = _read();
  const r = rules.enqueue(s.queue, event, t);
  const queued = r.queue.length > s.queue.length || r.dropped > 0;
  if (!queued) return { queued: false };
  s.queue = r.queue;
  s.dropped += r.dropped;
  _write(s);
  return { queued: true };
}

/** Per la pagina: quanti eventi aspettano, e quando è partito l'ultimo messaggio. */
function getState() {
  const s = _read();
  return { queued: s.queue.length, lastSentAt: s.sentAt.length ? Math.max.apply(null, s.sentAt) : null };
}

let _busy = false;

/**
 * Un giro. `send` (iniettabile nei test) = mailer.sendMail. Ritorna { did, reason?, ok?, code?, n? }:
 *   did 'sent' | 'failed' | 'held' | 'idle'; `reason` quando trattiene ('quiet' | 'cap' | 'not-due' | 'retry').
 */
async function tick(opts) {
  const o = opts || {};
  const now = Number.isFinite(o.now) ? o.now : Date.now();
  const send = o.send || mailer.sendMail;
  if (_busy) return { did: 'idle', reason: 'busy' };
  _busy = true;
  try {
    const s = _read();
    const mail = settings.getMailForSend();
    const plan = rules.planDelivery({ rules: settings.getRules(), queue: s.queue, sentAt: s.sentAt, now, channelEnabled: !!mail.enabled });
    if (!plan.send) return plan.reason === 'empty' || plan.reason === 'disabled' ? { did: 'idle', reason: plan.reason } : { did: 'held', reason: plan.reason };
    if (s.retryAfter && now < s.retryAfter) return { did: 'held', reason: 'retry' };
    const rcpt = mailer.parseRecipients(mail.to).ok;
    const lastLang = plan.events[plan.events.length - 1].lang;
    const digest = rules.buildDigest(plan.events, lastLang, s.dropped);
    try {
      if (!rcpt.length) throw new mailer.MailError('config');
      const msg = mailer.buildMessage({ from: mail.from, to: rcpt, subject: digest.subject, text: digest.text });
      await send(mail, rcpt, msg);
    } catch (e) {
      const code = (e && e.code && mailer.CODES.includes(e.code)) ? e.code : 'protocol';
      s.retryAfter = now + RETRY_MS;
      if (!s.lastFailLogAt || now - s.lastFailLogAt >= FAIL_LOG_EVERY_MS) {
        settings.logEvent({ by: 'scheduler', what: 'notifications.send', ok: false, code });
        s.lastFailLogAt = now;
      }
      _write(s);
      return { did: 'failed', code };
    }
    // si tolgono dalla coda solo gli eventi inclusi nel messaggio; gli altri tipi restano
    s.queue = s.queue.filter((e) => !plan.events.some((p) => p === e || (p.at === e.at && p.type === e.type && p.title === e.title && p.project === e.project)));
    s.sentAt = s.sentAt.concat([now]).slice(-SENT_KEEP);
    s.dropped = 0;
    s.retryAfter = 0;
    s.lastFailLogAt = 0;
    _write(s);
    settings.logEvent({ by: 'scheduler', what: 'notifications.send', ok: true, n: plan.events.length });
    return { did: 'sent', n: plan.events.length };
  } finally {
    _busy = false;
  }
}

module.exports = { enqueueEvent, getState, tick, FILE, RETRY_MS };

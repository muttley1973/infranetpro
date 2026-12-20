'use strict';
// ============================================================
//  server/notify-queue.js — la CODA delle notifiche e il suo giro: gli eventi aspettano qui finché le regole dicono che è ora.
//
//  data/notify-state.json: { queue:[eventi], sentAt:[istanti degli ultimi invii], dropped, retryAfter, failLog:{canale: istante} }.
//  `tick()` è il giro: guarda le regole (lib/notify-rules.js `planDelivery`), compone UN messaggio con tutti gli eventi in coda,
//  lo manda su OGNI canale acceso (posta, Telegram, webhook) e li toglie dalla coda se ALMENO UN canale l'ha preso. Se nessuno, restano.
//  Un canale che fallisce mentre un altro riesce finisce comunque nel registro (col suo nome): l'altro non lo nasconde.
//
//  ⚠️ Niente si perde in silenzio:
//    • un evento che non parte per l'orario o per il tetto RESTA in coda (e un invio mancato si riprova fra 5 minuti);
//    • un invio che FALLISCE entra nel registro (canale + codice, mai il testo del server) — la prima volta e poi al più una ogni 30 minuti
//      PER CANALE, così un server spento non riempie il registro di righe uguali;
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
const notifiers = require('./notifiers');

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
    // l'ultima volta che un guasto di QUEL canale è entrato nel registro (uno per canale: un canale rotto non nasconde l'altro)
    failLog: (v.failLog && typeof v.failLog === 'object') ? Object.fromEntries(Object.entries(v.failLog).filter(([, t]) => Number.isFinite(t))) : {},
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

/** Gli eventi in attesa, dal piu' recente, per la pagina Impostazioni. Hanno solo numeri e nomi di progetto (mai un segreto: vedi `rules.enqueue`). */
function listEvents() {
  const s = _read();
  return {
    events: s.queue.slice().reverse().map((e) => ({ type: e.type, at: e.at, project: e.project, severity: e.severity, title: e.title, detail: e.detail })),
    dropped: s.dropped,
  };
}

let _busy = false;

/** Svuota la coda (solo gli eventi in attesa: gli istanti degli invii restano). Se un giro e' in corso dice `busy` e non tocca niente. */
function clearQueue() {
  if (_busy) return { busy: true, cleared: 0 };
  const s = _read();
  const cleared = s.queue.length;
  if (cleared || s.dropped) { s.queue = []; s.dropped = 0; _write(s); }
  return { busy: false, cleared };
}

const _code = (e, codes) => (e && e.code && codes.includes(e.code)) ? e.code : 'protocol';

/**
 * Un giro. `send` (alias di `senders.mail`) e `senders` sono iniettabili nei test. Ritorna { did, reason?, code?, n? }:
 *   did 'sent' | 'failed' | 'held' | 'idle'; `reason` quando trattiene ('quiet' | 'cap' | 'not-due' | 'retry' | 'disabled' | 'empty').
 */
async function tick(opts) {
  const o = opts || {};
  const now = Number.isFinite(o.now) ? o.now : Date.now();
  const senders = Object.assign({ mail: mailer.sendMail, telegram: notifiers.sendTelegram, webhook: notifiers.sendWebhook }, o.senders || {}, o.send ? { mail: o.send } : {});
  if (_busy) return { did: 'idle', reason: 'busy' };
  _busy = true;
  try {
    const s = _read();
    const mail = settings.getMailForSend();
    const tg = settings.getChannelForSend('telegram');
    const wh = settings.getChannelForSend('webhook');
    const on = [mail.enabled && 'mail', tg.enabled && 'telegram', wh.enabled && 'webhook'].filter(Boolean);
    const plan = rules.planDelivery({ rules: settings.getRules(), queue: s.queue, sentAt: s.sentAt, now, channelEnabled: on.length > 0 });
    if (!plan.send) return plan.reason === 'empty' || plan.reason === 'disabled' ? { did: 'idle', reason: plan.reason } : { did: 'held', reason: plan.reason };
    if (s.retryAfter && now < s.retryAfter) return { did: 'held', reason: 'retry' };
    const lastLang = plan.events[plan.events.length - 1].lang;
    const digest = rules.buildDigest(plan.events, lastLang, s.dropped);
    const done = [], failed = {}, failedStatus = {};
    for (const ch of on) {
      try {
        if (ch === 'mail') {
          const rcpt = mailer.parseRecipients(mail.to).ok;
          if (!rcpt.length) throw new mailer.MailError('config');
          await senders.mail(mail, rcpt, mailer.buildMessage({ from: mail.from, to: rcpt, subject: digest.subject, text: digest.text }));
        } else if (ch === 'telegram') await senders.telegram(tg, digest);
        else await senders.webhook(wh, digest, plan.events);
        done.push(ch);
      } catch (e) { failed[ch] = _code(e, ch === 'mail' ? mailer.CODES : notifiers.CODES); failedStatus[ch] = e && e.status; }
    }
    // ogni canale che ha fallito entra nel registro (la prima volta, poi al più una ogni 30 minuti per quel canale)
    for (const [ch, code] of Object.entries(failed)) {
      if (!s.failLog[ch] || now - s.failLog[ch] >= FAIL_LOG_EVERY_MS) {
        settings.logEvent({ by: 'scheduler', what: 'notifications.send', ok: false, code, channel: ch, status: failedStatus[ch] });
        s.failLog[ch] = now;
      }
    }
    if (!done.length) {
      s.retryAfter = now + RETRY_MS;
      _write(s);
      return { did: 'failed', code: failed[on[0]] };
    }
    // si tolgono dalla coda solo gli eventi inclusi nel messaggio; gli altri tipi restano
    s.queue = s.queue.filter((e) => !plan.events.some((p) => p === e || (p.at === e.at && p.type === e.type && p.title === e.title && p.project === e.project)));
    s.sentAt = s.sentAt.concat([now]).slice(-SENT_KEEP);
    s.dropped = 0;
    s.retryAfter = 0;
    for (const ch of done) delete s.failLog[ch];
    _write(s);
    settings.logEvent({ by: 'scheduler', what: 'notifications.send', ok: true, n: plan.events.length, channels: done });
    return { did: 'sent', n: plan.events.length };
  } finally {
    _busy = false;
  }
}

module.exports = { enqueueEvent, getState, listEvents, clearQueue, tick, FILE, RETRY_MS };

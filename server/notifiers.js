'use strict';
// ============================================================
//  server/notifiers.js — i canali oltre la posta: TELEGRAM (Bot API) e il WEBHOOK generico. Nessuna dipendenza (https/http di Node).
//
//  Gli errori sono CODICI brevi (`NotifyError.code`), mai il testo grezzo della risposta e mai l'indirizzo: il token di Telegram sta nell'URL
//  dell'API e l'URL di un webhook è spesso il segreto stesso (Slack, Teams, Discord). Né il token né l'URL escono da qui — non in un
//  messaggio d'errore, non nel registro, non nella risposta alla «Prova».
//
//    codici: config · connect · timeout · tls · auth (token rifiutato) · chat (chat non trovata / bot bloccato) · rate (troppe richieste)
//            · http (il webhook ha risposto con un errore) · protocol
//  Niente redirect seguiti (una risposta 3xx è «http»): un webhook non deve poter rimandare i dati altrove.
//
//  Per i test: INFRANET_TELEGRAM_API_BASE sposta l'API di Telegram su un server locale.
// ============================================================
const https = require('https');
const http = require('http');
const { telegramText, webhookBody, FORMATS } = require('../lib/notify-format.js');

const CODES = Object.freeze(['config', 'connect', 'timeout', 'tls', 'auth', 'chat', 'rate', 'http', 'protocol']);
class NotifyError extends Error {
  constructor(code, status) { super(code); this.name = 'NotifyError'; this.code = code; if (status) this.status = status; }
}

const TELEGRAM_BASE = () => String(process.env.INFRANET_TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
const TOKEN_RE = /^\d{3,}:[A-Za-z0-9_-]{20,}$/;
const CHAT_RE = /^(-?\d{1,20}|@[A-Za-z][A-Za-z0-9_]{3,})$/;

/** Un token di bot ha la forma «123456:ABC…»; un chat id è un intero (anche negativo) o un @canale. */
const isTelegramToken = (s) => typeof s === 'string' && TOKEN_RE.test(s.trim());
const isTelegramChat = (s) => typeof s === 'string' && CHAT_RE.test(s.trim());

function _isLoopback(h) { return /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?)$/i.test(String(h || '')); }

/** Un URL di webhook valido: https (o http solo su questo computer), senza credenziali nel «user:pass@». Ritorna l'URL o null. */
function parseWebhookUrl(raw) {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch (_) { return null; }
  if (u.username || u.password) return null;
  if (u.protocol === 'https:') return u;
  if (u.protocol === 'http:' && _isLoopback(u.hostname)) return u;
  return null;
}

// Una richiesta JSON: scadenza, niente redirect, corpo della risposta limitato (si legge solo lo stato e, per Telegram, un pezzetto).
function _post(url, bodyObj, timeoutMs, opts) {
  return new Promise((resolve, reject) => {
    const lib = url.protocol === 'http:' ? http : https;
    const data = Buffer.from(JSON.stringify(bodyObj), 'utf8');
    let done = false;
    const end = (err, val) => { if (done) return; done = true; clearTimeout(timer); err ? reject(err) : resolve(val); };
    const req = lib.request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length, 'User-Agent': 'InfraNetPro-notify' },
      rejectUnauthorized: !(opts && opts.insecureTls),
    }, (res) => {
      const chunks = [];
      let n = 0;
      res.on('data', (c) => { n += c.length; if (n < 4096) chunks.push(c); });
      res.on('end', () => end(null, { status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
      res.on('error', () => end(new NotifyError('protocol')));
    });
    const timer = setTimeout(() => { end(new NotifyError('timeout')); try { req.destroy(); } catch (_) { /* già chiusa */ } }, timeoutMs);
    req.on('error', (e) => end(new NotifyError(/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|HOSTNAME/i.test(String(e.code || e.message)) ? 'tls' : 'connect')));
    req.end(data);
  });
}

/** Manda un testo a una chat di Telegram. cfg = { botToken, chatId }. */
async function sendTelegram(cfg, digest, opts) {
  if (!cfg || !isTelegramToken(cfg.botToken) || !isTelegramChat(cfg.chatId)) throw new NotifyError('config');
  const url = new URL(TELEGRAM_BASE() + '/bot' + cfg.botToken.trim() + '/sendMessage');
  const r = await _post(url, { chat_id: cfg.chatId.trim(), text: telegramText(digest), disable_web_page_preview: true }, (opts && opts.timeoutMs) || 10000, { insecureTls: false });
  if (r.status >= 200 && r.status < 300) return { ok: true };
  if (r.status === 401 || r.status === 404) throw new NotifyError('auth', r.status);
  if (r.status === 429) throw new NotifyError('rate', r.status);
  if (r.status === 400 || r.status === 403) throw new NotifyError('chat', r.status);
  throw new NotifyError('protocol', r.status);
}

/** Manda il messaggio a un webhook. cfg = { url, format }. */
async function sendWebhook(cfg, digest, events, opts) {
  const url = cfg && parseWebhookUrl(cfg.url);
  if (!url) throw new NotifyError('config');
  const format = FORMATS.includes(cfg.format) ? cfg.format : 'json';
  const r = await _post(url, webhookBody(format, digest, events), (opts && opts.timeoutMs) || 10000, { insecureTls: cfg.verifyTls === false });
  if (r.status >= 200 && r.status < 300) return { ok: true, status: r.status };
  throw new NotifyError('http', r.status);
}

module.exports = { NotifyError, CODES, isTelegramToken, isTelegramChat, parseWebhookUrl, sendTelegram, sendWebhook };

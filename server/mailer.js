'use strict';
// ============================================================
//  server/mailer.js — la posta, quanto basta per le notifiche: il messaggio e un client SMTP minimo (nessuna dipendenza).
//
//  • buildMessage(): un messaggio di TESTO, UTF-8, con l'oggetto codificato (RFC 2047) e il corpo in base64: nessuna sorpresa
//    sui caratteri accentati, nessun punto a inizio riga da proteggere.
//  • sendMail(cfg, msg): connessione TLS diretta (465), STARTTLS (587) o in chiaro (solo dove non serve segreto), EHLO, AUTH
//    PLAIN/LOGIN, MAIL FROM, RCPT TO, DATA, QUIT. Ogni passo ha una scadenza; un errore è un CODICE breve (`MailError.code`),
//    mai il testo del server grezzo con dentro la password.
//
//  ⚠️ La PASSWORD non esce mai di qui: non finisce in un messaggio d'errore, non nel registro, non nella risposta alla Prova.
//     E non viaggia in chiaro: con sicurezza «nessuna» e un account, il server SMTP deve essere questo stesso computer.
// ============================================================
const net = require('net');
const tls = require('tls');
const os = require('os');

const CODES = Object.freeze(['config', 'connect', 'timeout', 'tls', 'starttls', 'insecure-auth', 'auth', 'sender', 'recipient', 'data', 'protocol']);

class MailError extends Error {
  constructor(code, message) { super(message || code); this.name = 'MailError'; this.code = code; }
}

const EMAIL_RE = /^[^\s@<>()",;:\\]+@[^\s@<>()",;:\\]+\.[^\s@<>()",;:\\]{2,}$|^[^\s@<>()",;:\\]+@localhost$/i;
function isEmail(s) { return typeof s === 'string' && s.length <= 254 && EMAIL_RE.test(s.trim()); }

/** Gli indirizzi scritti in un campo (virgola, punto e virgola, spazio, a capo): { ok:[…], bad:[…] }, senza doppioni, al massimo 20. */
function parseRecipients(text) {
  const parts = String(text == null ? '' : text).split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
  const ok = [], bad = [], seen = new Set();
  for (const p of parts) {
    const k = p.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    (isEmail(p) ? ok : bad).push(p);
  }
  return { ok: ok.slice(0, 20), bad };
}

/** Un'intestazione: ASCII com'è, altrimenti «encoded-word» UTF-8 in base64. Niente a capo (iniezione di intestazioni). */
function encodeHeader(value) {
  const s = String(value == null ? '' : value).replace(/[\r\n]+/g, ' ').trim();
  return /^[\x20-\x7e]*$/.test(s) ? s : '=?UTF-8?B?' + Buffer.from(s, 'utf8').toString('base64') + '?=';
}

function buildMessage({ from, to, subject, text, date, messageId }) {
  const d = date instanceof Date ? date : new Date();
  const body = Buffer.from(String(text == null ? '' : text).replace(/\r?\n/g, '\r\n'), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  const host = (String(from).split('@')[1] || 'localhost').replace(/[^A-Za-z0-9.-]/g, '');
  return [
    'From: ' + encodeHeader(from),
    'To: ' + (Array.isArray(to) ? to : [to]).map(encodeHeader).join(', '),
    'Subject: ' + encodeHeader(subject),
    'Date: ' + d.toUTCString().replace('GMT', '+0000'),
    'Message-ID: <' + (messageId || (d.getTime().toString(36) + '.' + Math.random().toString(36).slice(2, 10))) + '@' + host + '>',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    'X-Mailer: InfraNet Pro',
    '',
    body,
    '',
  ].join('\r\n');
}

const _isLoopback = (h) => /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/i.test(String(h || '').trim());

/** Toglie dal testo di un errore ogni cosa che somigli a un segreto passato (la password, anche codificata). */
function _scrub(text, secrets) {
  let t = String(text == null ? '' : text);
  for (const s of secrets) {
    if (!s) continue;
    for (const v of [s, Buffer.from(s, 'utf8').toString('base64')]) t = t.split(v).join('***');
  }
  return t.slice(0, 200);
}

/**
 * Invia UN messaggio. cfg = { host, port, security: 'tls'|'starttls'|'none', verifyTls, user, password, from }.
 * @param {string[]} recipients indirizzi già validati
 * @param {string} message il messaggio intero (buildMessage)
 * @returns {Promise<{ok:true, accepted:number}>} oppure rifiuta con MailError
 */
function sendMail(cfg, recipients, message, opts) {
  const timeoutMs = (opts && opts.timeoutMs) || 15000;
  const secrets = [cfg && cfg.password];
  return new Promise((resolve, reject) => {
    const host = String(cfg && cfg.host || '').trim();
    const port = Number(cfg && cfg.port);
    const security = ['tls', 'starttls', 'none'].includes(cfg && cfg.security) ? cfg.security : 'starttls';
    if (!host || !Number.isInteger(port) || port < 1 || port > 65535 || !isEmail(cfg && cfg.from) || !recipients || !recipients.length) {
      return reject(new MailError('config'));
    }
    const hasAuth = !!(cfg.user && cfg.password);
    if (security === 'none' && hasAuth && !_isLoopback(host)) return reject(new MailError('insecure-auth'));

    let sock = null, buf = '', waiting = null, finished = false, timer = null, phase = 'connect';
    const done = (err, val) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      try { if (sock) sock.destroy(); } catch (_) { /* già chiusa */ }
      err ? reject(err) : resolve(val);
    };
    const fail = (code, detail) => done(new MailError(code, detail ? code + ': ' + _scrub(detail, secrets) : code));
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => fail('timeout', phase), timeoutMs); };

    // Una risposta SMTP: una o più righe «250-…», l'ultima «250 …».
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      for (;;) {
        const m = /^(?:\d{3}-[^\r\n]*\r?\n)*(\d{3}) [^\r\n]*\r?\n/.exec(buf);
        if (!m) break;
        const reply = { code: Number(m[1]), text: m[0] };
        buf = buf.slice(m[0].length);
        if (waiting) { const w = waiting; waiting = null; w(reply); }
      }
      if (buf.length > 65536) fail('protocol', 'risposta troppo lunga');
    };
    const read = () => new Promise((res) => { waiting = res; });
    const send = (line) => { sock.write(line + '\r\n'); };
    const expect = async (okPrefix, code, label) => {
      arm();
      const r = await read();
      if (String(r.code)[0] !== String(okPrefix)) throw new MailError(code, code + ': ' + (label || '') + ' ' + _scrub(r.text.replace(/\r?\n/g, ' ').trim(), secrets));
      return r;
    };
    const cmd = async (line, okPrefix, code, label) => { send(line); return expect(okPrefix, code, label); };

    const connected = (s) => {
      sock = s;
      sock.setEncoding && sock.setEncoding('utf8');
      sock.on('data', onData);
      sock.on('error', (e) => fail(/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|HOSTNAME/i.test(String(e.code || e.message)) ? 'tls' : (phase === 'connect' ? 'connect' : 'protocol'), e.code || e.message));
      sock.on('close', () => { if (!finished) fail('protocol', 'connessione chiusa dal server'); });
      run().then((v) => done(null, v), (e) => done(e instanceof MailError ? e : new MailError('protocol', _scrub(e && e.message, secrets))));
    };

    async function run() {
      phase = 'greeting';
      await expect(2, 'protocol', 'saluto');
      const name = (os.hostname() || 'localhost').replace(/[^A-Za-z0-9.-]/g, '') || 'localhost';
      phase = 'ehlo';
      let r = await cmd('EHLO ' + name, 2, 'protocol', 'EHLO');
      if (security === 'starttls') {
        if (!/STARTTLS/i.test(r.text)) throw new MailError('starttls', 'starttls: il server non lo offre');
        phase = 'starttls';
        await cmd('STARTTLS', 2, 'starttls', 'STARTTLS');
        const plain = sock;
        plain.removeAllListeners('data'); plain.removeAllListeners('close'); plain.removeAllListeners('error');
        sock = await new Promise((res, rej) => {
          const t = tls.connect({ socket: plain, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: cfg.verifyTls !== false }, () => res(t));
          t.once('error', (e) => rej(new MailError('tls', 'tls: ' + _scrub(e.code || e.message, secrets))));
        });
        sock.setEncoding('utf8');
        sock.on('data', onData);
        sock.on('error', (e) => fail('protocol', e.code || e.message));
        sock.on('close', () => { if (!finished) fail('protocol', 'connessione chiusa dal server'); });
        r = await cmd('EHLO ' + name, 2, 'protocol', 'EHLO');
      }
      if (hasAuth) {
        phase = 'auth';
        const plainTok = Buffer.from('\0' + cfg.user + '\0' + cfg.password, 'utf8').toString('base64');
        if (/AUTH[^\r\n]*PLAIN/i.test(r.text) || !/AUTH/i.test(r.text)) {
          await cmd('AUTH PLAIN ' + plainTok, 2, 'auth', 'AUTH');
        } else {
          await cmd('AUTH LOGIN', 3, 'auth', 'AUTH');
          await cmd(Buffer.from(cfg.user, 'utf8').toString('base64'), 3, 'auth', 'AUTH');
          await cmd(Buffer.from(cfg.password, 'utf8').toString('base64'), 2, 'auth', 'AUTH');
        }
      }
      phase = 'sender';
      await cmd('MAIL FROM:<' + String(cfg.from).trim() + '>', 2, 'sender', 'MAIL FROM');
      let accepted = 0;
      phase = 'recipient';
      for (const rc of recipients) {
        send('RCPT TO:<' + rc + '>');
        arm();
        const rr = await read();
        if (String(rr.code)[0] === '2') accepted += 1;
      }
      if (!accepted) throw new MailError('recipient', 'recipient: nessun destinatario accettato');
      phase = 'data';
      await cmd('DATA', 3, 'data', 'DATA');
      // dot-stuffing: una riga che comincia con «.» ne raddoppia il punto
      send(String(message).replace(/\r?\n/g, '\r\n').replace(/^\./gm, '..').replace(/\r\n$/, '') + '\r\n.');
      await expect(2, 'data', 'DATA');
      try { send('QUIT'); } catch (_) { /* il server può avere già chiuso */ }
      return { ok: true, accepted };
    }

    arm();
    const onConnErr = (e) => fail(/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|HOSTNAME/i.test(String(e.code || e.message)) ? 'tls' : 'connect', e.code || e.message);
    if (security === 'tls') {
      const s = tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: cfg.verifyTls !== false });
      s.once('error', onConnErr);
      s.once('secureConnect', () => { s.removeListener('error', onConnErr); connected(s); });
    } else {
      const s = net.connect({ host, port });
      s.once('error', onConnErr);
      s.once('connect', () => { s.removeListener('error', onConnErr); connected(s); });
    }
  });
}

module.exports = { MailError, CODES, isEmail, parseRecipients, encodeHeader, buildMessage, sendMail };

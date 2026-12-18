'use strict';
// La posta delle notifiche: il messaggio ben formato e il client SMTP provato contro un server finto sul computer stesso.
// Quello che conta: la password non viaggia dove non deve (mai in chiaro verso un altro host, mai in un errore) e un
// errore è un CODICE breve, non il testo del server.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { MailError, isEmail, parseRecipients, encodeHeader, buildMessage, sendMail } = require('../server/mailer.js');

// Un server SMTP finto, in chiaro, sul loopback. `plan` decide come rispondere.
function fakeSmtp(plan = {}) {
  const log = [];
  let data = '';
  const server = net.createServer((sock) => {
    let inData = false, buf = '';
    const reply = (s) => sock.write(s + '\r\n');
    reply('220 finto ESMTP');
    sock.on('data', (c) => {
      buf += c.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) {
          if (line === '.') { inData = false; log.push({ DATA: data }); reply('250 ok'); } else data += line + '\n';
          continue;
        }
        log.push(line);
        if (/^EHLO/i.test(line)) reply('250-finto\r\n250 AUTH PLAIN LOGIN');
        else if (/^AUTH PLAIN/i.test(line)) reply(plan.authFail ? '535 5.7.8 credenziali sbagliate: ' + Buffer.from(line.slice(11), 'base64').toString('utf8').split('\0')[2] : '235 ok');
        else if (/^MAIL FROM/i.test(line)) reply('250 ok');
        else if (/^RCPT TO:<(.+)>/i.test(line)) reply(plan.rejectRcpt && line.includes(plan.rejectRcpt) ? '550 no' : '250 ok');
        else if (/^DATA/i.test(line)) { inData = true; data = ''; reply('354 vai'); }
        else if (/^QUIT/i.test(line)) { reply('221 ciao'); sock.end(); }
        else reply('500 ?');
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((res) => server.listen(0, '127.0.0.1', () => res({ server, port: server.address().port, log, close: () => new Promise((r) => server.close(r)) })));
}

const CFG = (port, extra) => Object.assign({ host: '127.0.0.1', port, security: 'none', user: 'u', password: 'segretissima', from: 'infranet@example.com' }, extra);

test('indirizzi: validi, doppioni, separatori, tetto', () => {
  assert.equal(isEmail('a@b.it'), true);
  assert.equal(isEmail('a@localhost'), true);
  assert.equal(isEmail('a b@c.it'), false);
  assert.equal(isEmail('<a@b.it>'), false);
  const r = parseRecipients('a@b.it, c@d.it;A@B.IT\nx y@z.it  nonmail');
  assert.deepEqual(r.ok, ['a@b.it', 'c@d.it', 'x', 'y@z.it'].filter(isEmail));
  assert.ok(r.bad.includes('nonmail') && r.bad.includes('x'));
  assert.equal(parseRecipients(Array.from({ length: 30 }, (_, i) => 'u' + i + '@e.it').join(',')).ok.length, 20);
});

test('messaggio: oggetto accentato codificato, nessuna iniezione di intestazioni, corpo in base64', () => {
  assert.equal(encodeHeader('Prova'), 'Prova');
  assert.match(encodeHeader('Verifica è fallita'), /^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
  assert.equal(encodeHeader('a\r\nBcc: x@y.it'), 'a Bcc: x@y.it', 'un a capo nell\'oggetto non apre un\'altra intestazione');
  const m = buildMessage({ from: 'i@e.it', to: ['a@b.it'], subject: 'Giro è finito', text: 'riga1\n.riga con punto\nè' });
  const [head, body] = m.split('\r\n\r\n');
  assert.match(head, /Content-Transfer-Encoding: base64/);
  assert.equal(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8'), 'riga1\r\n.riga con punto\r\nè');
  assert.ok(!/\n\.\./.test(m), 'il corpo in base64 non ha righe che cominciano per punto');
});

test('invio: AUTH PLAIN, mittente, destinatari, messaggio', async () => {
  const s = await fakeSmtp();
  try {
    const msg = buildMessage({ from: 'infranet@example.com', to: ['a@b.it'], subject: 'Prova', text: 'ciao' });
    const r = await sendMail(CFG(s.port), ['a@b.it', 'c@d.it'], msg);
    assert.deepEqual(r, { ok: true, accepted: 2 });
    const cmds = s.log.filter((x) => typeof x === 'string');
    assert.ok(cmds.some((c) => c.startsWith('AUTH PLAIN ')));
    assert.ok(cmds.includes('MAIL FROM:<infranet@example.com>'));
    assert.ok(cmds.includes('RCPT TO:<a@b.it>') && cmds.includes('RCPT TO:<c@d.it>'));
    assert.match(s.log.find((x) => x.DATA).DATA, /Subject: Prova/);
  } finally { await s.close(); }
});

test('invio: un destinatario rifiutato non ferma gli altri; tutti rifiutati = errore «recipient»', async () => {
  const s = await fakeSmtp({ rejectRcpt: 'cattivo' });
  try {
    const msg = buildMessage({ from: 'infranet@example.com', to: ['x'], subject: 'P', text: 't' });
    assert.equal((await sendMail(CFG(s.port), ['cattivo@b.it', 'buono@b.it'], msg)).accepted, 1);
    await assert.rejects(() => sendMail(CFG(s.port), ['cattivo@b.it'], msg), (e) => e instanceof MailError && e.code === 'recipient');
  } finally { await s.close(); }
});

test('⭐ la password non finisce in nessun errore, nemmeno se il server la rimanda indietro', async () => {
  const s = await fakeSmtp({ authFail: true });
  try {
    const msg = buildMessage({ from: 'infranet@example.com', to: ['x'], subject: 'P', text: 't' });
    await assert.rejects(() => sendMail(CFG(s.port), ['a@b.it'], msg), (e) => {
      assert.equal(e.code, 'auth');
      assert.ok(!String(e.message).includes('segretissima'), 'password nel messaggio: ' + e.message);
      assert.ok(!JSON.stringify(e).includes('segretissima'));
      return true;
    });
  } finally { await s.close(); }
});

test('⭐ senza cifratura la password non va verso un altro computer', async () => {
  const msg = buildMessage({ from: 'infranet@example.com', to: ['x'], subject: 'P', text: 't' });
  await assert.rejects(() => sendMail(CFG(25, { host: 'smtp.example.com' }), ['a@b.it'], msg), (e) => e.code === 'insecure-auth');
});

test('configurazione incompleta e porta chiusa: codici chiari', async () => {
  const msg = 'x';
  await assert.rejects(() => sendMail(CFG(25, { host: '' }), ['a@b.it'], msg), (e) => e.code === 'config');
  await assert.rejects(() => sendMail(CFG(25, { from: 'non-una-mail' }), ['a@b.it'], msg), (e) => e.code === 'config');
  await assert.rejects(() => sendMail(CFG(25), [], msg), (e) => e.code === 'config');
  const s = await fakeSmtp(); const port = s.port; await s.close();
  await assert.rejects(() => sendMail(CFG(port), ['a@b.it'], msg), (e) => e.code === 'connect');
});

test('un server che non risponde: scade con «timeout»', async () => {
  const server = net.createServer(() => { /* accetta e tace */ });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(() => sendMail(CFG(server.address().port), ['a@b.it'], 'x', { timeoutMs: 300 }), (e) => e.code === 'timeout');
  } finally { await new Promise((r) => { server.close(r); server.closeAllConnections && server.closeAllConnections(); }); }
});

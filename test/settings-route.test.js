'use strict';
// «Impostazioni»: l'archivio dei parametri e le sue rotte. Quello che deve reggere:
//  ① solo l'amministratore (chi non lo è non legge niente);
//  ② la password non torna MAI in una risposta, in nessun giro (lettura, salvataggio, prova, registro);
//  ③ un salvataggio senza password non la tocca; con '' la toglie; con un valore la sostituisce;
//  ④ la «Prova» usa i campi del modulo (e la password salvata se il campo è vuoto) e NON salva;
//  ⑤ il registro dice chi ha cambiato cosa, mai i valori dei segreti.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-settings-'));
process.env.INFRANET_SETTINGS_FILE = path.join(TMP, 'settings.json');
process.env.INFRANET_SETTINGS_LOG_FILE = path.join(TMP, 'settings-log.json');
process.env.INFRANET_PROJECTS_DIR = path.join(TMP, 'projects');
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR, { recursive: true });

const express = require('express');
let server, base, role = 'admin', smtp;

// Un SMTP finto, in chiaro, che ricorda chi ha incontrato.
function fakeSmtp() {
  const seen = { auth: [], rcpt: [] };
  const srv = net.createServer((sock) => {
    let inData = false, buf = '';
    const reply = (s) => sock.write(s + '\r\n');
    reply('220 finto');
    sock.on('data', (c) => {
      buf += c.toString('utf8');
      let i;
      while ((i = buf.indexOf('\r\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) { if (line === '.') { inData = false; reply('250 ok'); } continue; }
        if (/^EHLO/i.test(line)) reply('250-finto\r\n250 AUTH PLAIN');
        else if (/^AUTH PLAIN (.+)/i.test(line)) { seen.auth.push(Buffer.from(line.slice(11), 'base64').toString('utf8').split('\0')); reply('235 ok'); }
        else if (/^MAIL FROM/i.test(line)) reply('250 ok');
        else if (/^RCPT TO:<(.+)>/i.test(line)) { seen.rcpt.push(/<(.+)>/.exec(line)[1]); reply('250 ok'); }
        else if (/^DATA/i.test(line)) { inData = true; reply('354 vai'); }
        else if (/^QUIT/i.test(line)) { reply('221 ciao'); sock.end(); }
        else reply('500 ?');
      }
    });
    sock.on('error', () => {});
  });
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => res({ srv, seen, port: srv.address().port })));
}

before(async () => {
  smtp = await fakeSmtp();
  const app = express();
  app.use((req, _res, next) => { req.session = { user: { id: 1, username: 'amministra', role } }; next(); });
  app.use(require('../server/routes/settings'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { try { server.close(); smtp.srv.close(); } catch (_) { /* già chiusi */ } });

const j = (method, url, body) => fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null), text: null }));
const SEGRETO = 'pa$$word-molto-segreta';

test('① chi non è amministratore non legge, non salva, non prova', async () => {
  role = 'viewer';
  try {
    for (const [m, u, b] of [['GET', '/api/settings'], ['GET', '/api/settings/log'], ['PUT', '/api/settings/notifications/mail', { host: 'x' }], ['POST', '/api/settings/notifications/mail/test', {}]]) {
      const r = await j(m, u, b);
      assert.ok(r.status === 403 || r.status === 401, m + ' ' + u + ' → ' + r.status);
    }
  } finally { role = 'admin'; }
  assert.equal(fs.existsSync(process.env.INFRANET_SETTINGS_FILE), false, 'nessun file scritto da chi non poteva');
});

test('lettura iniziale: tutto spento, nessun segreto', async () => {
  const r = await j('GET', '/api/settings');
  assert.equal(r.status, 200);
  const m = r.body.settings.notifications.mail;
  assert.equal(m.enabled, false);
  assert.equal(m.passwordSet, false);
  assert.equal('password' in m, false);
});

test('②③ salvare la posta: la password entra, non esce, e sta nel file con permessi stretti', async () => {
  const r = await j('PUT', '/api/settings/notifications/mail', { enabled: true, host: '127.0.0.1', port: 2525, security: 'none', user: 'robot', password: SEGRETO, from: 'infranet@example.com', to: 'a@b.it, c@d.it' });
  assert.equal(r.status, 200);
  const m = r.body.settings.notifications.mail;
  assert.equal(m.passwordSet, true);
  assert.equal('password' in m, false);
  assert.equal(m.to, 'a@b.it, c@d.it');
  assert.ok(!JSON.stringify(r.body).includes(SEGRETO));
  const onDisk = JSON.parse(fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8'));
  assert.equal(onDisk.notifications.mail.password, SEGRETO, 'sta solo nel file del server');
  if (process.platform !== 'win32') assert.equal(fs.statSync(process.env.INFRANET_SETTINGS_FILE).mode & 0o077, 0, 'file leggibile solo dal proprietario');
  const g = await j('GET', '/api/settings');
  assert.ok(!JSON.stringify(g.body).includes(SEGRETO));
});

test('③ un salvataggio senza password non la tocca; con «» la toglie', async () => {
  await j('PUT', '/api/settings/notifications/mail', { port: 2526 });
  let d = JSON.parse(fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8'));
  assert.equal(d.notifications.mail.password, SEGRETO);
  assert.equal(d.notifications.mail.port, 2526);
  const r = await j('PUT', '/api/settings/notifications/mail', { password: '' });
  assert.equal(r.body.settings.notifications.mail.passwordSet, false);
  d = JSON.parse(fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8'));
  assert.equal(d.notifications.mail.password, '');
  await j('PUT', '/api/settings/notifications/mail', { password: SEGRETO, port: 2525 });
});

test('indirizzi e porte non validi: rifiutati o ripuliti, mai salvati storti', async () => {
  const bad = await j('PUT', '/api/settings/notifications/mail', { to: 'a@b.it, non una mail' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'recipients');
  const bad2 = await j('PUT', '/api/settings/notifications/mail', { from: 'senza chiocciola' });
  assert.equal(bad2.status, 400);
  const p = await j('PUT', '/api/settings/notifications/mail', { port: 99999, security: 'inventata' });
  assert.equal(p.body.settings.notifications.mail.port, 587);
  assert.equal(p.body.settings.notifications.mail.security, 'starttls');
  await j('PUT', '/api/settings/notifications/mail', { port: 2525, security: 'none' });
});

test('④ «Prova»: usa il modulo, la password salvata se il campo è vuoto, e non salva niente', async () => {
  smtp.seen.auth.length = 0; smtp.seen.rcpt.length = 0;
  const before = fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8');
  const r = await j('POST', '/api/settings/notifications/mail/test', { lang: 'it', config: { host: '127.0.0.1', port: smtp.port, security: 'none', user: 'robot', password: '', from: 'infranet@example.com', to: 'prova@example.com' } });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.ok, r.body.recipients], [true, 1]);
  assert.deepEqual(smtp.seen.auth[0].slice(1), ['robot', SEGRETO], 'campo vuoto = la password salvata');
  assert.deepEqual(smtp.seen.rcpt, ['prova@example.com'], 'va ai destinatari del modulo, non a quelli salvati');
  assert.equal(fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8'), before, 'la prova non salva');
  assert.ok(!JSON.stringify(r.body).includes(SEGRETO));
  // una password digitata nel modulo vale al posto di quella salvata
  smtp.seen.auth.length = 0;
  await j('POST', '/api/settings/notifications/mail/test', { config: { host: '127.0.0.1', port: smtp.port, security: 'none', user: 'robot', password: 'altra', from: 'infranet@example.com', to: 'prova@example.com' } });
  assert.equal(smtp.seen.auth[0][2], 'altra');
});

test('④ una prova che fallisce dice un CODICE, mai il testo del server né la password', async () => {
  const dead = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  const r = await j('POST', '/api/settings/notifications/mail/test', { config: { host: '127.0.0.1', port: dead, security: 'none', to: 'prova@example.com' } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { ok: false, code: 'connect' });
  const nodest = await j('POST', '/api/settings/notifications/mail/test', { config: { to: '' } });
  assert.equal(nodest.body.code, 'config');
});

test('⑤ il registro: chi, cosa, quali campi — e nessun segreto', async () => {
  const r = await j('GET', '/api/settings/log');
  assert.equal(r.status, 200);
  const text = JSON.stringify(r.body);
  assert.ok(!text.includes(SEGRETO) && !text.includes('altra'), 'nessun segreto nel registro');
  const salva = r.body.log.filter((e) => e.what === 'notifications.mail.save');
  assert.ok(salva.length >= 3);
  assert.ok(salva.every((e) => e.by === 'amministra' && e.at));
  assert.ok(salva.some((e) => (e.secrets || []).includes('password:replaced')));
  assert.ok(salva.some((e) => (e.secrets || []).includes('password:removed')));
  assert.ok(salva.some((e) => (e.fields || []).includes('port')));
  const prove = r.body.log.filter((e) => e.what === 'notifications.mail.test');
  assert.ok(prove.some((e) => e.ok === true) && prove.some((e) => e.ok === false && e.code === 'connect'));
  assert.ok(r.body.log[0].at >= r.body.log[r.body.log.length - 1].at, 'dal più recente');
});

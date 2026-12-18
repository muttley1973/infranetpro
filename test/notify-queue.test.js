'use strict';
// La coda delle notifiche e il suo giro (server/notify-queue.js) con la posta finta, più le rotte che la riempiono e la configurano.
// Quello che conta: un evento non si perde per l'orario o per un invio fallito; il registro non si riempie di righe uguali;
// l'avviso della Verifica nasce solo se c'è davvero qualcosa di nuovo; chi non è amministratore non scrive niente.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-notify-'));
process.env.INFRANET_SETTINGS_FILE = path.join(TMP, 'settings.json');
process.env.INFRANET_SETTINGS_LOG_FILE = path.join(TMP, 'settings-log.json');
process.env.INFRANET_PROJECTS_DIR = path.join(TMP, 'projects');
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR, { recursive: true });

const express = require('express');
const store = require('../server/settings-store.js');
const queue = require('../server/notify-queue.js');
const { MailError } = require('../server/mailer.js');

let server, base, role = 'admin';
const at = (h, m, day) => new Date(2026, 11, day || 18, h, m).getTime();
const MAIL = { enabled: true, host: 'smtp.example.com', port: 587, security: 'starttls', user: 'robot', password: 'segretissima-xyz', from: 'infranet@example.com', to: 'a@b.it, c@d.it' };
const EV = (extra) => Object.assign({ type: 'verify.changes', at: at(9, 0), project: 'Lab', severity: 'warn', title: '3 differenze fra il documento e la rete', detail: '2 nuovi', lang: 'it' }, extra);
const stato = () => JSON.parse(fs.readFileSync(queue.FILE, 'utf8'));
const log = () => store.getLog();

before(async () => {
  const app = express();
  app.use((req, _res, next) => { req.session = { user: { id: 1, username: 'amministra', role } }; next(); });
  app.use(require('../server/routes/settings'));
  app.use(require('../server/routes/notify'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { try { server.close(); } catch (_) { /* già chiuso */ } });
const j = (method, url, body) => fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

test('canale spento: l\'evento aspetta in coda, niente parte', async () => {
  assert.equal(queue.enqueueEvent(EV(), at(9, 0)).queued, true);
  let chiamate = 0;
  const r = await queue.tick({ now: at(9, 1), send: async () => { chiamate++; } });
  assert.deepEqual([r.did, r.reason, chiamate], ['idle', 'disabled', 0]);
  assert.equal(stato().queue.length, 1, 'l\'evento è ancora lì');
});

test('canale acceso: UN messaggio con tutti gli eventi, alla posta giusta; poi la coda è vuota e il registro lo dice', async () => {
  store.setMail(MAIL, 'test');
  queue.enqueueEvent(EV({ title: 'secondo evento', at: at(9, 5) }), at(9, 5));
  const viste = [];
  const r = await queue.tick({ now: at(9, 10), send: async (cfg, rcpt, msg) => { viste.push({ cfg, rcpt, msg }); return { ok: true }; } });
  assert.deepEqual([r.did, r.n], ['sent', 2]);
  assert.equal(viste.length, 1, 'un messaggio solo');
  assert.deepEqual(viste[0].rcpt, ['a@b.it', 'c@d.it']);
  const testo = Buffer.from(viste[0].msg.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString('utf8');
  assert.match(testo, /3 differenze fra il documento e la rete/);
  assert.match(testo, /secondo evento/);
  const subj = /Subject: =\?UTF-8\?B\?([^?]+)\?=/.exec(viste[0].msg);
  assert.equal(Buffer.from(subj[1], 'base64').toString('utf8'), 'InfraNet Pro — 2 novità');
  assert.ok(!viste[0].msg.includes('segretissima-xyz'), 'la password non è nel messaggio');
  assert.equal(stato().queue.length, 0);
  assert.equal(stato().sentAt.length, 1);
  assert.deepEqual(log()[0].what, 'notifications.send');
  assert.deepEqual([log()[0].ok, log()[0].n, log()[0].by], [true, 2, 'scheduler']);
});

test('orari silenziosi: l\'evento resta in coda e parte quando finiscono', async () => {
  store.setRules({ quiet: { enabled: true, from: '22:00', to: '07:00' } }, 'test');
  queue.enqueueEvent(EV({ at: at(23, 0) }), at(23, 0));
  const send = async () => ({ ok: true });
  assert.deepEqual(await queue.tick({ now: at(23, 5), send }), { did: 'held', reason: 'quiet' });
  assert.equal(stato().queue.length, 1);
  const r = await queue.tick({ now: at(7, 5, 19), send });
  assert.equal(r.did, 'sent');
  assert.equal(stato().queue.length, 0);
  store.setRules({ quiet: { enabled: false } }, 'test');
});

test('invio che fallisce: l\'evento resta, si riprova dopo 5 minuti, e il registro non si riempie', async () => {
  queue.enqueueEvent(EV({ at: at(12, 0, 19) }), at(12, 0, 19));
  const prima = log().length;
  const rotta = async () => { throw new MailError('connect', 'connect: ECONNREFUSED segretissima-xyz'); };
  assert.deepEqual(await queue.tick({ now: at(12, 1, 19), send: rotta }), { did: 'failed', code: 'connect' });
  assert.deepEqual(await queue.tick({ now: at(12, 2, 19), send: rotta }), { did: 'held', reason: 'retry' }, 'non martella il server');
  assert.equal(stato().queue.length, 1, 'l\'evento non si perde');
  assert.equal(log().length, prima + 1, 'una riga sola per il guasto');
  assert.deepEqual([log()[0].ok, log()[0].code], [false, 'connect']);
  assert.ok(!JSON.stringify(log()).includes('segretissima-xyz'));
  await queue.tick({ now: at(12, 7, 19), send: rotta });    // riprova (5 min dopo), fallisce ancora: stessa mezz'ora → niente nuova riga
  assert.equal(log().length, prima + 1);
  await queue.tick({ now: at(12, 40, 19), send: rotta });   // oltre i 30 minuti: una nuova riga
  assert.equal(log().length, prima + 2);
  const ok = await queue.tick({ now: at(13, 0, 19), send: async () => ({ ok: true }) });
  assert.equal(ok.did, 'sent');
  assert.equal(stato().queue.length, 0);
});

test('tetto del giorno: oltre il massimo gli eventi aspettano', async () => {
  store.setRules({ maxPerDay: 1 }, 'test');
  const send = async () => ({ ok: true });
  queue.enqueueEvent(EV({ at: at(14, 0, 20) }), at(14, 0, 20));
  assert.equal((await queue.tick({ now: at(14, 1, 20), send })).did, 'sent');
  queue.enqueueEvent(EV({ at: at(14, 5, 20) }), at(14, 5, 20));
  assert.deepEqual(await queue.tick({ now: at(14, 6, 20), send }), { did: 'held', reason: 'cap' });
  assert.equal((await queue.tick({ now: at(14, 1, 21), send })).did, 'sent', 'passate 24 ore parte');
  store.setRules({ maxPerDay: 10 }, 'test');
});

test('rotta della Verifica: nasce l\'evento solo se c\'è del nuovo; il corpo del browser si ripulisce', async () => {
  const s0 = stato().queue.length;
  const nuova = { at: 5, banner: 'discrepancies', counts: { undocumented: 2, stateDrift: 1, 'x y': 5, inf: 1.5 } };
  const r = await j('POST', '/api/notify/verify', { project: 'Lab\r\nBcc: x', prev: { at: 1, banner: 'aligned', counts: {} }, next: nuova, lang: 'en' });
  assert.deepEqual([r.status, r.body.queued], [200, true]);
  const q = stato().queue;
  assert.equal(q.length, s0 + 1);
  assert.equal(q[q.length - 1].project, 'Lab Bcc: x');
  assert.match(q[q.length - 1].title, /3 differences between the document and the network/);
  assert.equal(q[q.length - 1].lang, 'en');
  const uguale = await j('POST', '/api/notify/verify', { project: 'Lab', prev: nuova, next: nuova });
  assert.deepEqual([uguale.status, uguale.body.queued], [200, false], 'Verifica uguale a quella di prima: niente');
  assert.equal((await j('POST', '/api/notify/verify', { project: 'Lab' })).status, 400, 'senza `next` non si accetta');
  const sporco = await j('POST', '/api/notify/verify', { project: 'L', next: { banner: '<script>', counts: { a: 'x', b: -1 } } });
  assert.equal(sporco.status, 200);
  assert.equal(sporco.body.queued, false, 'banner e numeri non validi non fanno nascere eventi');
  role = 'viewer';
  try { assert.ok([401, 403].includes((await j('POST', '/api/notify/verify', { next: nuova })).status)); } finally { role = 'admin'; }
});

test('regole: si leggono con lo stato della coda, si salvano a pezzi e il registro dice quali campi', async () => {
  const g = await j('GET', '/api/settings');
  assert.equal(g.body.settings.notifications.rules.mode, 'immediate');
  assert.equal(typeof g.body.state.queued, 'number');
  const p = await j('PUT', '/api/settings/notifications/rules', { mode: 'daily', dailyAt: '07:30', maxPerDay: 3, quiet: { enabled: true }, events: { 'verify.changes': false } });
  assert.equal(p.status, 200);
  assert.deepEqual([p.body.rules.mode, p.body.rules.dailyAt, p.body.rules.maxPerDay, p.body.rules.quiet.enabled, p.body.rules.events['verify.changes']], ['daily', '07:30', 3, true, false]);
  assert.equal(p.body.rules.quiet.from, '22:00', 'un campo non mandato non cambia');
  const bad = await j('PUT', '/api/settings/notifications/rules', { mode: 'sempre', maxPerDay: 'x', dailyAt: '99:99' });
  assert.deepEqual([bad.body.rules.mode, bad.body.rules.maxPerDay, bad.body.rules.dailyAt], ['daily', 3, '07:30'], 'valori non validi: restano quelli di prima');
  const salvate = log().filter((e) => e.what === 'notifications.rules.save');
  assert.ok(salvate.length >= 1);
  assert.ok(salvate[0].fields.includes('rules.mode') || salvate.some((e) => e.fields.includes('rules.mode')));
  const spento = await queue.tick({ now: at(20, 0, 22), send: async () => { throw new Error('non doveva partire'); } });
  assert.equal(spento.did, 'idle', 'con il tipo di evento spento non parte niente');
});

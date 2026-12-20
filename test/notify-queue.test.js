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

// ── Telegram e webhook: salvataggio, prova, e la coda su più canali ──────────────────────────────────────────
// Finto, e composto a pezzi apposta: scritto intero ha la forma di un token vero e il controllo dei segreti di GitHub lo segnala.
const TOKEN = '123456789:' + 'finto_token_dei_test_'.padEnd(35, 'x');
const HOOK = 'https://hooks.example.com/services/T000/B000/chiave-segreta-abc';

function fakeHttp(status = 200) {
  const seen = [];
  const s = http.createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { seen.push({ url: req.url, body: b }); res.statusCode = s.status; res.end('{}'); }); });
  s.status = status;
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r({ s, seen, port: s.address().port, close: () => new Promise((x) => { s.close(x); s.closeAllConnections && s.closeAllConnections(); }) })));
}

test('Telegram: salvataggio con token mascherato, valori non validi rifiutati, nessun segreto in giro', async () => {
  const bad = await j('PUT', '/api/settings/notifications/telegram', { botToken: 'non-un-token' });
  assert.deepEqual([bad.status, bad.body.error], [400, 'token']);
  assert.equal((await j('PUT', '/api/settings/notifications/telegram', { chatId: 'a b c' })).body.error, 'chat');
  const ok = await j('PUT', '/api/settings/notifications/telegram', { enabled: true, botToken: TOKEN, chatId: '-100123' });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.settings, { enabled: true, chatId: '-100123', botTokenSet: true });
  assert.ok(!JSON.stringify((await j('GET', '/api/settings')).body).includes(TOKEN), 'il token non torna in nessuna lettura');
  assert.equal(JSON.parse(fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8')).notifications.telegram.botToken, TOKEN, 'sta solo nel file del server');
  await j('PUT', '/api/settings/notifications/telegram', { chatId: '-100999' });
  assert.equal(JSON.parse(fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8')).notifications.telegram.botToken, TOKEN, 'non mandato = invariato');
  const l = JSON.stringify((await j('GET', '/api/settings/log')).body);
  assert.ok(!l.includes(TOKEN) && !l.includes('123456789'), 'nemmeno il registro');
  assert.match(l, /botToken:replaced/);
});

test('webhook: l\'URL è un segreto, alla pagina esce solo il nome del server', async () => {
  assert.equal((await j('PUT', '/api/settings/notifications/webhook', { url: 'http://example.com/x' })).body.error, 'url');
  assert.equal((await j('PUT', '/api/settings/notifications/webhook', { url: 'https://u:p@example.com/x' })).body.error, 'url');
  const ok = await j('PUT', '/api/settings/notifications/webhook', { enabled: true, url: HOOK, format: 'slack' });
  assert.deepEqual(ok.body.settings, { enabled: true, format: 'slack', verifyTls: true, urlSet: true, urlHost: 'hooks.example.com' });
  const tutto = JSON.stringify((await j('GET', '/api/settings')).body) + JSON.stringify((await j('GET', '/api/settings/log')).body);
  assert.ok(!tutto.includes('chiave-segreta-abc') && !tutto.includes('/services/'), 'né l\'URL né la sua chiave');
  const fmt = await j('PUT', '/api/settings/notifications/webhook', { format: 'inventato' });
  assert.equal(fmt.body.settings.format, 'slack', 'un formato sconosciuto non cambia quello di prima');
  const rem = await j('PUT', '/api/settings/notifications/webhook', { url: '' });
  assert.deepEqual([rem.body.settings.urlSet, rem.body.settings.urlHost], [false, '']);
  await j('PUT', '/api/settings/notifications/webhook', { enabled: false });
});

test('«Prova» di Telegram e del webhook: con i campi del modulo, il segreto salvato se il campo è vuoto, e il codice se fallisce', async () => {
  const tg = await fakeHttp(200), wh = await fakeHttp(200);
  process.env.INFRANET_TELEGRAM_API_BASE = 'http://127.0.0.1:' + tg.port;
  try {
    const before = fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8');
    const r = await j('POST', '/api/settings/notifications/telegram/test', { lang: 'en', config: { chatId: '-100777' } });   // il token salvato, la chat del modulo
    assert.deepEqual(r.body, { ok: true });
    assert.equal(tg.seen[0].url, '/bot' + TOKEN + '/sendMessage');
    assert.equal(JSON.parse(tg.seen[0].body).chat_id, '-100777');
    assert.match(JSON.parse(tg.seen[0].body).text, /test message/);
    tg.s.status = 401;
    const bad = await j('POST', '/api/settings/notifications/telegram/test', {});
    assert.deepEqual(bad.body, { ok: false, code: 'auth', status: 401 }, 'il codice e lo stato HTTP di Telegram: mai il token');
    const w = await j('POST', '/api/settings/notifications/webhook/test', { config: { url: 'http://127.0.0.1:' + wh.port + '/hook', format: 'discord' } });
    assert.deepEqual(w.body, { ok: true });
    assert.ok(JSON.parse(wh.seen[0].body).content.includes('messaggio di prova'));
    wh.s.status = 503;
    const w2 = await j('POST', '/api/settings/notifications/webhook/test', { config: { url: 'http://127.0.0.1:' + wh.port + '/hook' } });
    assert.deepEqual(w2.body, { ok: false, code: 'http', status: 503 });
    assert.equal(fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8'), before, 'le prove non salvano');
    const l = JSON.stringify((await j('GET', '/api/settings/log')).body);
    assert.ok(!l.includes(TOKEN) && !l.includes('/hook'));
    assert.match(l, /notifications\.telegram\.test/);
  } finally { delete process.env.INFRANET_TELEGRAM_API_BASE; await tg.close(); await wh.close(); }
});

test('coda su più canali: parte se ALMENO UNO riesce, e un canale rotto non nasconde l\'altro nel registro', async () => {
  // si parte da una situazione pulita: posta + Telegram accesi, regole di default
  store.setRules({ mode: 'immediate', maxPerDay: 50, quiet: { enabled: false }, events: { 'verify.changes': true } }, 'test');
  store.setMail({ enabled: true }, 'test');
  await j('PUT', '/api/settings/notifications/telegram', { enabled: true, botToken: TOKEN, chatId: '-100123' });
  const day = 25;
  queue.enqueueEvent(EV({ at: at(9, 0, day) }), at(9, 0, day));
  const aspettano = stato().queue.length;   // (c'è anche un avviso rimasto dalla prova della rotta)
  const prima = log().length;
  const visti = [];
  const r = await queue.tick({
    now: at(9, 5, day),
    senders: {
      mail: async () => { throw new MailError('auth'); },
      telegram: async (cfg, digest) => { visti.push({ cfg, digest }); return { ok: true }; },
    },
  });
  assert.deepEqual([r.did, r.n], ['sent', aspettano], 'Telegram ha preso gli avvisi');
  assert.equal(visti.length, 1);
  assert.deepEqual([visti[0].cfg.botToken, visti[0].cfg.chatId], [TOKEN, '-100123']);
  assert.equal(stato().queue.length, 0);
  const righe = log().slice(0, log().length - prima);
  const rotto = righe.find((e) => e.what === 'notifications.send' && e.ok === false);
  assert.deepEqual([rotto.channel, rotto.code], ['mail', 'auth'], 'il guasto della posta c\'è, col nome del canale');
  const buono = righe.find((e) => e.what === 'notifications.send' && e.ok === true);
  assert.deepEqual(buono.channels, ['telegram']);

  // tutti i canali rotti: l'avviso resta e si dice per ognuno
  queue.enqueueEvent(EV({ at: at(10, 0, day) }), at(10, 0, day));
  const giu = async () => { throw new Error('giù'); };
  const f = await queue.tick({ now: at(10, 5, day), senders: { mail: async () => { throw new MailError('connect'); }, telegram: giu } });
  assert.equal(f.did, 'failed');
  assert.equal(stato().queue.length, 1);
  const tg = log().find((e) => e.channel === 'telegram' && e.ok === false);
  assert.equal(tg.code, 'protocol', 'un errore sconosciuto è «protocol», mai il suo testo');
  await j('PUT', '/api/settings/notifications/telegram', { enabled: false });
  store.setMail({ enabled: false }, 'test');
});

test('avvisi in attesa: si leggono dal piu\' recente con soli campi sicuri, si svuotano (solo amministratore), e il registro conta senza dati', async () => {
  queue.clearQueue();
  queue.enqueueEvent(EV({ title: 'primo', at: at(8, 0), project: 'Lab', detail: 'uno' }), at(8, 0));
  queue.enqueueEvent(EV({ type: 'automation.failed', severity: 'err', title: 'secondo', at: at(9, 0), project: 'Casa', detail: 'due' }), at(9, 0));
  const l = await j('GET', '/api/settings/notifications/queue');
  assert.equal(l.status, 200);
  assert.deepEqual(l.body.events.map((e) => e.title), ['secondo', 'primo'], 'dal piu\' recente');
  assert.deepEqual(Object.keys(l.body.events[0]).sort(), ['at', 'detail', 'project', 'severity', 'title', 'type'], 'solo i campi da mostrare');
  // un visualizzatore non legge e non svuota
  role = 'viewer';
  try {
    assert.ok([401, 403].includes((await j('GET', '/api/settings/notifications/queue')).status));
    assert.ok([401, 403].includes((await j('POST', '/api/settings/notifications/queue/clear')).status));
  } finally { role = 'admin'; }
  assert.equal((await j('GET', '/api/settings/notifications/queue')).body.events.length, 2, 'il visualizzatore non ha toccato niente');
  const c = await j('POST', '/api/settings/notifications/queue/clear');
  assert.deepEqual([c.status, c.body.cleared, c.body.state.queued], [200, 2, 0]);
  assert.equal((await j('GET', '/api/settings/notifications/queue')).body.events.length, 0);
  const riga = store.getLog().find((e) => e.what === 'notifications.queue.clear');
  assert.ok(riga && riga.n === 2 && riga.by === 'amministra', 'il registro dice quanti, e chi');
  assert.ok(!JSON.stringify(riga).includes('secondo'), 'nessun testo degli avvisi nel registro');
  assert.deepEqual((await j('POST', '/api/settings/notifications/queue/clear')).body.cleared, 0, 'svuotare una coda vuota non e\' un errore');
});

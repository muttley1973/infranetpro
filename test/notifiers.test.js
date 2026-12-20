'use strict';
// Telegram e webhook: i corpi nei loro formati (puri) e l'invio provato contro server HTTP finti sul computer stesso.
// Quello che conta: gli errori sono codici, mai il token né l'indirizzo; un redirect non si segue; il testo lungo non rompe Telegram.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const F = require('../lib/notify-format.js');
const N = require('../server/notifiers.js');

// Finto, e composto a pezzi apposta: scritto intero ha la forma di un token vero e il controllo dei segreti di GitHub lo segnala.
const TOKEN = '123456789:' + 'finto_token_dei_test_'.padEnd(35, 'x');
const DIGEST = { subject: 'InfraNet Pro — 2 novità', text: 'Dall’ultimo messaggio:\n\n• Lab · [da vedere] 3 differenze\n' };
const EVENTS = [{ type: 'verify.changes', at: Date.UTC(2026, 11, 18, 9, 0), project: 'Lab', severity: 'warn', title: '3 differenze', detail: '2 nuovi' }];

function fake(handler) {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => { seen.push({ url: req.url, method: req.method, headers: req.headers, body: b }); handler(req, res, b); });
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ srv, seen, port: srv.address().port, close: () => new Promise((x) => { srv.close(x); srv.closeAllConnections && srv.closeAllConnections(); }) })));
}

test('formati: ognuno ha la sua forma, e il tetto di Telegram e Discord si rispetta dicendolo', () => {
  assert.deepEqual(Object.keys(F.webhookBody('slack', DIGEST, EVENTS)), ['text']);
  assert.deepEqual(Object.keys(F.webhookBody('discord', DIGEST, EVENTS)), ['content']);
  const t = F.webhookBody('teams', DIGEST, EVENTS);
  assert.equal(t['@type'], 'MessageCard');
  assert.equal(t.summary, DIGEST.subject);
  const j = F.webhookBody('json', DIGEST, EVENTS);
  assert.equal(j.source, 'infranet-pro');
  assert.equal(j.count, 1);
  assert.equal(j.events[0].at, '2026-12-18T09:00:00.000Z');
  assert.deepEqual(Object.keys(j.events[0]), ['type', 'at', 'project', 'severity', 'title', 'detail'], 'solo i campi dell\'evento, niente altro');
  assert.deepEqual(F.webhookBody('inventato', DIGEST, EVENTS), j, 'un formato sconosciuto torna al generico');
  const lungo = { subject: 'S', text: 'x'.repeat(10000) };
  const tg = F.telegramText(lungo);
  assert.ok(tg.length <= F.TELEGRAM_MAX, 'Telegram: ' + tg.length);
  assert.match(tg, /troncato \/ cut\)$/);
  assert.ok(F.webhookBody('discord', lungo, []).content.length <= F.DISCORD_MAX);
  assert.equal(F.telegramText(DIGEST), DIGEST.subject + '\n\n' + DIGEST.text, 'un testo corto non si tocca');
});

test('validazione: token, chat e URL', () => {
  assert.equal(N.isTelegramToken(TOKEN), true);
  assert.equal(N.isTelegramToken('123:abc'), false);
  assert.equal(N.isTelegramToken('non un token'), false);
  assert.equal(N.isTelegramChat('-1001234567890'), true);
  assert.equal(N.isTelegramChat('@canale_mio'), true);
  assert.equal(N.isTelegramChat('1; DROP'), false);
  assert.ok(N.parseWebhookUrl('https://hooks.slack.com/services/T0/B0/xyz'));
  assert.ok(N.parseWebhookUrl('http://127.0.0.1:9000/hook'), 'http solo su questo computer');
  assert.equal(N.parseWebhookUrl('http://example.com/hook'), null, 'http verso un altro computer: no');
  assert.equal(N.parseWebhookUrl('https://utente:pw@example.com/x'), null, 'niente credenziali nell\'indirizzo');
  assert.equal(N.parseWebhookUrl('ftp://example.com'), null);
  assert.equal(N.parseWebhookUrl('non un url'), null);
});

test('Telegram: manda al bot giusto, con la chat e il testo; i codici d\'errore sono chiari e senza token', async () => {
  let status = 200;
  const s = await fake((req, res) => { res.statusCode = status; res.end(JSON.stringify({ ok: status === 200, description: 'chat not found ' + TOKEN })); });
  process.env.INFRANET_TELEGRAM_API_BASE = 'http://127.0.0.1:' + s.port;
  try {
    const cfg = { botToken: TOKEN, chatId: '-100123' };
    assert.deepEqual(await N.sendTelegram(cfg, DIGEST), { ok: true });
    assert.equal(s.seen[0].url, '/bot' + TOKEN + '/sendMessage');
    assert.equal(s.seen[0].method, 'POST');
    const b = JSON.parse(s.seen[0].body);
    assert.equal(b.chat_id, '-100123');
    assert.equal(b.text, DIGEST.subject + '\n\n' + DIGEST.text);
    assert.equal(b.disable_web_page_preview, true);
    for (const [st, code] of [[401, 'auth'], [404, 'auth'], [400, 'chat'], [403, 'chat'], [429, 'rate'], [500, 'protocol']]) {
      status = st;
      await assert.rejects(() => N.sendTelegram(cfg, DIGEST), (e) => {
        assert.equal(e.code, code, 'stato ' + st);
        assert.ok(!JSON.stringify(e).includes(TOKEN) && !String(e.message).includes(TOKEN), 'token nell\'errore');
        return true;
      });
    }
    await assert.rejects(() => N.sendTelegram({ botToken: 'x', chatId: '1' }, DIGEST), (e) => e.code === 'config');
    await assert.rejects(() => N.sendTelegram({ botToken: TOKEN, chatId: 'a b' }, DIGEST), (e) => e.code === 'config');
  } finally { delete process.env.INFRANET_TELEGRAM_API_BASE; await s.close(); }
});

test('Telegram: server irraggiungibile o muto = connect / timeout', async () => {
  const dead = await fake(() => {}); const port = dead.port; await dead.close();
  process.env.INFRANET_TELEGRAM_API_BASE = 'http://127.0.0.1:' + port;
  try {
    await assert.rejects(() => N.sendTelegram({ botToken: TOKEN, chatId: '1' }, DIGEST), (e) => e.code === 'connect');
  } finally { delete process.env.INFRANET_TELEGRAM_API_BASE; }
  const muto = await fake(() => { /* non risponde */ });
  process.env.INFRANET_TELEGRAM_API_BASE = 'http://127.0.0.1:' + muto.port;
  try {
    await assert.rejects(() => N.sendTelegram({ botToken: TOKEN, chatId: '1' }, DIGEST, { timeoutMs: 250 }), (e) => e.code === 'timeout');
  } finally { delete process.env.INFRANET_TELEGRAM_API_BASE; await muto.close(); }
});

test('webhook: nel formato scelto, 2xx = ok; altrimenti «http» con lo stato; i redirect non si seguono', async () => {
  let reply = { status: 204, headers: {} };
  const s = await fake((req, res) => { res.writeHead(reply.status, reply.headers); res.end(); });
  const url = 'http://127.0.0.1:' + s.port + '/hook/segreto-xyz';
  try {
    for (const format of ['json', 'slack', 'discord', 'teams']) {
      assert.equal((await N.sendWebhook({ url, format }, DIGEST, EVENTS)).ok, true, format);
    }
    assert.deepEqual(s.seen.map((x) => Object.keys(JSON.parse(x.body))[0]), ['source', 'text', 'content', '@type']);
    assert.match(s.seen[0].headers['content-type'], /application\/json/);
    reply = { status: 500, headers: {} };
    await assert.rejects(() => N.sendWebhook({ url, format: 'json' }, DIGEST, EVENTS), (e) => { assert.deepEqual([e.code, e.status], ['http', 500]); assert.ok(!JSON.stringify(e).includes('segreto-xyz')); return true; });
    const n0 = s.seen.length;
    reply = { status: 302, headers: { Location: 'http://127.0.0.1:1/altrove' } };
    await assert.rejects(() => N.sendWebhook({ url, format: 'json' }, DIGEST, EVENTS), (e) => e.code === 'http' && e.status === 302);
    assert.equal(s.seen.length, n0 + 1, 'una sola richiesta: il redirect non è stato seguito');
    await assert.rejects(() => N.sendWebhook({ url: 'http://example.com/x', format: 'json' }, DIGEST, EVENTS), (e) => e.code === 'config');
    await assert.rejects(() => N.sendWebhook({ url: '', format: 'json' }, DIGEST, EVENTS), (e) => e.code === 'config');
  } finally { await s.close(); }
  await assert.rejects(() => N.sendWebhook({ url, format: 'json' }, DIGEST, EVENTS), (e) => e.code === 'connect');
});

test('webhook: un server muto scade con «timeout»', async () => {
  const s = await fake(() => { /* non risponde */ });
  try {
    await assert.rejects(() => N.sendWebhook({ url: 'http://127.0.0.1:' + s.port + '/x', format: 'json' }, DIGEST, EVENTS, { timeoutMs: 250 }), (e) => e.code === 'timeout');
  } finally { await s.close(); }
});

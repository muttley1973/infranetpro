'use strict';
// ============================================================
// Il tempo di risposta del ping (per il «Ping» a mano su ogni dispositivo)
// ============================================================
// `_pingHost` leggeva solo se l'host risponde e il TTL. Il ping a mano del pannello mostra anche QUANTO ci ha messo: il tempo si legge
// dalla riga della risposta (non dal riepilogo min/medio/max) in qualunque lingua di `ping`, e `/api/reachability` lo restituisce
// (`ms`, e `msLess` quando l'OS dice «<1ms»: un tetto, non una misura).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const { parseRtt } = require('../lib/os-hint');

test('parseRtt: Linux/macOS, Windows inglese e italiano, «<1ms»', () => {
  assert.deepEqual(parseRtt('64 bytes from 10.0.0.1: icmp_seq=1 ttl=64 time=0.352 ms\n\n--- 10.0.0.1 ping statistics ---\nrtt min/avg/max/mdev = 0.352/0.352/0.352/0.000 ms'), { ms: 0.352, less: false });
  assert.deepEqual(parseRtt('Reply from 10.0.0.1: bytes=32 time=2ms TTL=64'), { ms: 2, less: false });
  assert.deepEqual(parseRtt('Reply from 10.0.0.1: bytes=32 time<1ms TTL=64'), { ms: 1, less: true });
  assert.deepEqual(parseRtt('Risposta da 10.0.0.1: byte=32 durata=12ms TTL=255'), { ms: 12, less: false });
  assert.deepEqual(parseRtt('64 bytes from 10.0.0.1: icmp_seq=1 ttl=64 time=1,5 ms'), { ms: 1.5, less: false });
});

test('parseRtt: senza una riga di risposta, o senza tempo, e\' null (niente invenzioni)', () => {
  assert.equal(parseRtt(''), null);
  assert.equal(parseRtt(null), null);
  assert.equal(parseRtt('Request timed out.\nPackets: Sent = 1, Received = 0, Lost = 1 (100% loss)'), null);
  // il riepilogo da solo non e' una risposta: nessun TTL, nessuna misura
  assert.equal(parseRtt('Minimum = 1ms, Maximum = 1ms, Average = 1ms'), null);
  assert.equal(parseRtt('Reply from 10.0.0.1: bytes=32 TTL=64'), null);
});

test('_pingHostRetry: il tempo del tentativo riuscito arriva fino al chiamante', async () => {
  const { _pingHostRetry } = require('../server/netscan');
  const r = await _pingHostRetry('10.0.0.1', 500, 2, async () => ({ alive: true, ttl: 64, rttMs: 3.5, rttLess: false }));
  assert.deepEqual(r, { alive: true, ttl: 64, rttMs: 3.5, rttLess: false });
  const no = await _pingHostRetry('10.0.0.1', 500, 1, async () => ({ alive: false, ttl: null }), 0);
  assert.deepEqual(no, { alive: false, ttl: null, rttMs: null, rttLess: false });
});

// ── la route ─────────────────────────────────────────────────────────────────────────────────────────
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-rtt-'));
const dir = (n) => { const p = path.join(TMP, n); fs.mkdirSync(p, { recursive: true }); return p; };
process.env.INFRANET_PROJECTS_DIR = dir('projects');
process.env.INFRANET_SKINS_DIR = dir('skins');
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_API_TOKENS_FILE = path.join(TMP, 'api-tokens.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.SESSION_SECRET = 'test';
const express = require('express');
let server, base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { id: 0, username: 'test', role: 'admin' } }; next(); });
  app.use(require('../server/routes/discovery'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { if (server) server.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('/api/reachability: un host che risponde torna con via e tempo (numero, mai inventato)', async () => {
  const j = await (await fetch(base + '/api/reachability', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ips: ['127.0.0.1'] }),
  })).json();
  assert.equal(j.ok, true);
  const r = j.results['127.0.0.1'];
  assert.equal(r.alive, true);
  assert.equal(r.via, 'ping');
  assert.equal(typeof r.ms, 'number', 'il tempo c\'e\': ' + JSON.stringify(r));
  assert.ok(r.ms >= 0 && r.ms < 1000);
  assert.equal(typeof r.msLess, 'boolean');
});

test('/api/reachability: un host che non c\'e\' torna senza tempo', async () => {
  const j = await (await fetch(base + '/api/reachability', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ips: ['192.0.2.77'], timeout: 1 }),
  })).json();
  const r = j.results['192.0.2.77'];
  assert.equal(r.alive, false);
  assert.equal(r.ms, null);
});

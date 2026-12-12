'use strict';
// ============================================================
// Strumenti di rete a mano: ping ×10, traceroute, DNS (lib/net-tools.js + server/routes/nettools.js)
// ============================================================
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pingStats, parseTraceroute, traceReached, dnsVerdict } = require('../lib/net-tools');

// ── pingStats ───────────────────────────────────────────────────────────────────────────────────────
test('pingStats: minimo, medio, massimo, perdita e jitter', () => {
  const s = pingStats([2, 4, null, 6, 2]);
  assert.deepEqual(s, { sent: 5, received: 4, lossPct: 20, min: 2, avg: 3.5, max: 6, jitter: 3 });
});

test('pingStats: il jitter e\' fra pacchetti CONSECUTIVI (un perso in mezzo non si scavalca)', () => {
  // 2, 10, (perso), 2: solo la coppia 2→10 e' consecutiva
  assert.equal(pingStats([2, 10, null, 2]).jitter, 8);
  assert.equal(pingStats([5, null, 5]).jitter, null, 'nessuna coppia consecutiva: niente jitter inventato');
});

test('pingStats: tutto perso o niente inviato non inventa numeri', () => {
  assert.deepEqual(pingStats([null, null]), { sent: 2, received: 0, lossPct: 100, min: null, avg: null, max: null, jitter: null });
  assert.deepEqual(pingStats([]), { sent: 0, received: 0, lossPct: 0, min: null, avg: null, max: null, jitter: null });
  assert.equal(pingStats(undefined).sent, 0);
});

// ── parseTraceroute ─────────────────────────────────────────────────────────────────────────────────
const WIN_EN = `
Tracing route to 8.8.8.8 over a maximum of 30 hops

  1    <1 ms    <1 ms    <1 ms  192.168.1.1
  2     5 ms     4 ms     6 ms  10.20.0.1
  3     *        *        *     Request timed out.
  4    12 ms    11 ms    13 ms  8.8.8.8

Trace complete.
`;
const WIN_IT = `
Rilevazione instradamento verso dns.google [8.8.8.8]
su un massimo di 30 punti di passaggio:

  1    <1 ms    <1 ms    <1 ms  192.168.1.1
  2     *        *        *     Richiesta scaduta.
  3    12 ms    11 ms    13 ms  8.8.8.8

Traccia completata.
`;
const LINUX = `traceroute to 8.8.8.8 (8.8.8.8), 20 hops max, 60 byte packets
 1  192.168.1.1  0.411 ms
 2  * 
 3  10.20.0.1  1.250 ms
 4  8.8.8.8  12.5 ms
`;

test('parseTraceroute: Windows inglese, Windows italiano e Linux danno gli stessi salti', () => {
  const en = parseTraceroute(WIN_EN).hops;
  assert.deepEqual(en.map((h) => [h.n, h.ip]), [[1, '192.168.1.1'], [2, '10.20.0.1'], [3, null], [4, '8.8.8.8']]);
  assert.equal(en[0].less, true, '«<1 ms» e\' un tetto');
  assert.equal(en[1].ms, 5);
  assert.equal(en[2].ms, null, 'un salto muto non ha tempo');
  assert.equal(en[2].lost, 3);
  const it = parseTraceroute(WIN_IT).hops;
  assert.deepEqual(it.map((h) => [h.n, h.ip]), [[1, '192.168.1.1'], [2, null], [3, '8.8.8.8']]);
  const lx = parseTraceroute(LINUX).hops;
  assert.deepEqual(lx.map((h) => [h.n, h.ip]), [[1, '192.168.1.1'], [2, null], [3, '10.20.0.1'], [4, '8.8.8.8']]);
  assert.equal(lx[3].ms, 12.5);
  assert.equal(lx[0].less, false, '0,411 ms su Linux e\' una misura, non «<1»');
});

test('parseTraceroute: l\'intestazione, il piede e il vuoto non sono salti', () => {
  assert.deepEqual(parseTraceroute('').hops, []);
  assert.deepEqual(parseTraceroute(null).hops, []);
  assert.equal(parseTraceroute('Tracing route to x over a maximum of 30 hops\n\nTrace complete.').hops.length, 0);
});

test('traceReached: arriva se l\'ultimo salto e\' il bersaglio (per chiave, non per stringa)', () => {
  const hops = [{ n: 1, ip: '10.0.0.1' }, { n: 2, ip: '8.8.8.8' }];
  assert.equal(traceReached(hops, '8.8.8.8'), true);
  assert.equal(traceReached(hops, '008.008.008.008'), true, 'stessa chiave');
  assert.equal(traceReached(hops, '8.8.4.4'), false);
  assert.equal(traceReached([{ n: 1, ip: null }], '8.8.8.8'), false);
  assert.equal(traceReached([], '8.8.8.8'), false);
});

// ── dnsVerdict ──────────────────────────────────────────────────────────────────────────────────────
test('dnsVerdict: il nome breve vale come il nome completo', () => {
  assert.deepEqual(dnsVerdict({ ip: '10.0.0.5', hostname: 'sw1', ptr: ['SW1.lab.local'], fwd: ['10.0.0.5'] }), { ptrCode: 'ptr-match', fwdCode: 'fwd-match' });
});

test('dnsVerdict: nome diverso, nessun nome, indirizzo diverso', () => {
  assert.equal(dnsVerdict({ ip: '10.0.0.5', hostname: 'sw1', ptr: ['altro.lab'], fwd: [] }).ptrCode, 'ptr-differs');
  assert.equal(dnsVerdict({ ip: '10.0.0.5', hostname: 'sw1', ptr: [], fwd: [] }).ptrCode, 'ptr-none');
  assert.equal(dnsVerdict({ ip: '10.0.0.5', hostname: 'sw1', ptr: [], fwd: [] }).fwdCode, 'fwd-none');
  assert.equal(dnsVerdict({ ip: '10.0.0.5', hostname: 'sw1', ptr: ['sw1'], fwd: ['10.0.0.9'] }).fwdCode, 'fwd-differs');
});

test('dnsVerdict: gli indirizzi si confrontano per chiave (IPv6 in forme diverse)', () => {
  assert.equal(dnsVerdict({ ip: '2001:db8::1', hostname: 'h', ptr: ['h'], fwd: ['2001:DB8:0:0:0:0:0:1'] }).fwdCode, 'fwd-match');
});

test('dnsVerdict: senza hostname dichiarato non c\'e\' niente da confrontare', () => {
  assert.deepEqual(dnsVerdict({ ip: '10.0.0.5', hostname: '', ptr: ['sw1'], fwd: [] }), { ptrCode: 'no-hostname', fwdCode: 'no-hostname' });
  assert.deepEqual(dnsVerdict({ ip: '10.0.0.5', hostname: '', ptr: [], fwd: [] }), { ptrCode: 'ptr-none', fwdCode: 'no-hostname' });
});

// ── le rotte ────────────────────────────────────────────────────────────────────────────────────────
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-nettools-'));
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
  app.use(require('../server/routes/nettools'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { if (server) server.close(); fs.rmSync(TMP, { recursive: true, force: true }); });
const post = async (p, body) => (await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();

test('/api/net/ping: tre ping sull\'host locale tornano con le statistiche', async () => {
  const j = await post('/api/net/ping', { ip: '127.0.0.1', count: 3 });
  assert.equal(j.ok, true, JSON.stringify(j));
  assert.equal(j.stats.sent, 3);
  assert.equal(j.stats.received, 3);
  assert.equal(j.stats.lossPct, 0);
  assert.equal(typeof j.stats.avg, 'number');
  assert.equal(j.samples.length, 3);
});

test('/api/net/ping: il numero di pacchetti ha un tetto, e un bersaglio non valido non parte', async () => {
  const bad = await post('/api/net/ping', { ip: '999.1.1.1' });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'bad-target');
  const multicast = await post('/api/net/ping', { ip: '224.0.0.1' });
  assert.equal(multicast.ok, false);
});

test('/api/net/trace: sull\'host locale arriva (o dice che manca lo strumento)', async () => {
  const j = await post('/api/net/trace', { ip: '127.0.0.1' });
  if (!j.ok && j.code === 'tool-missing') return;   // un container senza traceroute: lo si DICE, non e' un errore del test
  assert.equal(j.ok, true, JSON.stringify(j));
  assert.ok(j.hops.length >= 1);
  assert.equal(j.hops[j.hops.length - 1].ip, '127.0.0.1');
  assert.equal(j.reached, true);
});

test('/api/net/dns: il nome e l\'indirizzo del localhost si confrontano', async () => {
  const j = await post('/api/net/dns', { ip: '127.0.0.1', hostname: 'localhost' });
  assert.equal(j.ok, true, JSON.stringify(j));
  assert.ok(Array.isArray(j.fwd));
  assert.equal(j.fwdCode, 'fwd-match', JSON.stringify(j));
  assert.ok(['ptr-match', 'ptr-differs', 'ptr-none'].includes(j.ptrCode));
});

test('/api/net/dns: un hostname che non e\' un nome non parte', async () => {
  const j = await post('/api/net/dns', { ip: '127.0.0.1', hostname: 'a b;c' });
  assert.equal(j.ok, false);
  assert.equal(j.code, 'bad-hostname');
});

test('/api/net/ping: un conteggio enorme ha un tetto (20 pacchetti)', async () => {
  const j = await post('/api/net/ping', { ip: '127.0.0.1', count: 500 });
  assert.equal(j.ok, true);
  assert.equal(j.stats.sent, 20);
});

// ── il client: una scheda sola, accanto al tile ───────────────────────────────────────────────────────
test('dal tasto destro ogni strumento (Ping, Ping ×10, Traceroute) usa la STESSA scheda, e la scheda sta accanto al tile', () => {
  const ping = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-ping.js'), 'utf8');
  const tools = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-nettools.js'), 'utf8');
  // le tre voci del menu passano tutte da `node-nettool` (la scheda); nessun avviso a parte per il Ping
  assert.match(ping, /item\('node-nettool', ' data-tool="ping"'/);
  assert.match(ping, /item\('node-nettool', ' data-tool="ping10"'/);
  assert.match(ping, /item\('node-nettool', ' data-tool="trace"'/);
  assert.equal(/data-toast|opts\.toast|_showToast/.test(ping), false, 'il menu non usa piu\' gli avvisi');
  // la scheda si piazza accanto al tile e si ripiazza quando il contenuto cambia misura
  assert.match(tools, /function _placeCard\(card, nodeId\)/);
  assert.match(tools, /_tileOf\(nodeId\)/);
  assert.ok((tools.match(/_placeCard\(mine, n\.id\)/g) || []).length >= 4, 'ripiazzata dopo ogni esito');
  assert.match(tools, /tool === 'ping' \|\| tool === 'ping10' \|\| tool === 'trace'/);
});

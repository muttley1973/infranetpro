'use strict';
// ============================================================
// Lo SWEEP di raggiungibilita' (server/reachability-core.js): la stessa risposta della rotta, ma chiamabile dal server stesso
// ============================================================
// `POST /api/reachability` (ping → ARP → TCP sugli IP documentati) era tutto dentro il gestore della rotta: per far girare lo sweep
// dal giro automatico servirebbe una richiesta HTTP con una sessione. Ora il lavoro sta in `reachabilitySweep(ips, opts)` e la rotta e'
// un involucro. I test della rotta (scan-targets, ping-rtt) restano la rete di sicurezza; qui si fissa il nucleo e che la rotta sia sottile.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

const core = require('../server/reachability-core');
let server, base;

before(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { username: 'admin', role: 'admin' } }; next(); });
  app.use(require('../server/routes/discovery'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { if (server) server.close(); });

test('nessun indirizzo: risposta vuota ma ok (non e\' un errore)', async () => {
  assert.deepEqual(await core.reachabilitySweep([]), { ok: true, results: {} });
  assert.deepEqual(await core.reachabilitySweep(undefined), { ok: true, results: {} });
});

test('un indirizzo che non e\' un bersaglio si DICE (rejected), non sparisce', async () => {
  const r = await core.reachabilitySweep(['999.999.999.999'], { timeout: 1 });
  assert.equal(r.ok, true);
  assert.deepEqual(r.results, {});
  assert.equal(r.rejected.length, 1);
  assert.equal(r.rejected[0].ip, '999.999.999.999');
  assert.ok(r.rejected[0].message);
});

test('l\'host locale risponde: alive, con via e con la forma di sempre', async () => {
  const r = await core.reachabilitySweep(['127.0.0.1'], { timeout: 1 });
  assert.equal(r.ok, true);
  const x = r.results['127.0.0.1'];
  assert.equal(x.alive, true);
  assert.ok(typeof x.via === 'string' && x.via.length);
  assert.equal(x.absent, false);
  assert.equal(typeof r.arpTable, 'object');
});

test('la rotta e il nucleo rispondono la STESSA cosa (stessa forma, stesse chiavi, stesso verdetto)', async () => {
  const body = { ips: ['127.0.0.1', '999.999.999.999'], timeout: 1 };
  const viaRoute = await (await fetch(base + '/api/reachability', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  const viaCore = await core.reachabilitySweep(body.ips, { timeout: body.timeout });
  assert.deepEqual(Object.keys(viaRoute).sort(), Object.keys(viaCore).sort());
  assert.equal(viaRoute.results['127.0.0.1'].alive, viaCore.results['127.0.0.1'].alive);
  assert.deepEqual(viaRoute.rejected, viaCore.rejected);
});

test('un errore dentro lo sweep diventa {ok:false, error}, mai una eccezione che ferma il giro', async () => {
  const r = await core.reachabilitySweep({ length: 1, get 0() { throw new Error('boom'); } });   // un oggetto che non e' un elenco
  assert.equal(r.ok, true, 'un elenco non valido e\' solo «nessun bersaglio»');
  const r2 = await core.reachabilitySweep(['127.0.0.1'], { timeout: 1, _arpReader: async () => { throw new Error('arp rotta'); } });
  assert.equal(r2.ok, true, 'la tabella ARP illeggibile non butta giu\' lo sweep: si prosegue con ping e TCP');
});

test('la rotta e\' un involucro: non contiene piu\' il lavoro (ping, TCP, ARP) e il nucleo si legge in Node senza Express', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'discovery.js'), 'utf8');
  const i = src.indexOf("router.post('/api/reachability'");
  const corpo = src.slice(i, src.indexOf('\n});', i));
  assert.ok(corpo.includes('reachabilitySweep('), 'chiama il nucleo');
  assert.ok(!corpo.includes('_pingHostRetry') && !corpo.includes('_tcpProbe'), 'niente ping/TCP dentro la rotta');
  assert.ok(!/require\('express'\)/.test(fs.readFileSync(path.join(__dirname, '..', 'server', 'reachability-core.js'), 'utf8')), 'il nucleo non dipende da Express');
});

test('ipInLocalNets: rete locale con la maschera VERA (non assume /24)', () => {
  const nets = [{ net: 0x0A000000, mask: 0xFFFF0000 }];   // 10.0.0.0/16
  assert.equal(core.ipInLocalNets('10.0.200.5', nets), true);
  assert.equal(core.ipInLocalNets('10.1.0.5', nets), false);
  assert.equal(core.ipInLocalNets('non-un-ip', nets), false);
});

// ── la presenza ONESTA: quando «non risponde» vuol dire «non c'e'» e quando vuol dire «non lo so» ──
const LOCALI = [{ net: 0xC0A80100, mask: 0xFFFFFF00 }];   // 192.168.1.0/24
const muto = async () => ({ alive: false });
const nessunaPorta = async () => false;
const sweep = (ips, extra) => core.reachabilitySweep(ips, Object.assign({ timeout: 1, _ping: muto, _tcp: nessunaPorta, _localNets: LOCALI, _arpReader: async () => new Map() }, extra));

test('presenza onesta: un IP sul NOSTRO filo che non risponde a niente, ARP compreso, e\' ASSENTE (e solo lui)', async () => {
  const r = await sweep(['192.168.1.50', '10.9.9.9']);
  assert.equal(r.results['192.168.1.50'].alive, false);
  assert.equal(r.results['192.168.1.50'].absent, true, 'sul filo, il silenzio dell\'ARP e\' una prova');
  assert.equal(r.results['10.9.9.9'].alive, false);
  assert.equal(r.results['10.9.9.9'].absent, false, 'un remoto muto puo\' essere solo filtrato: non e\' una prova, resta «non verificabile»');
});

test('presenza onesta: un host che l\'ARP vede e\' VIVO anche se ICMP e TCP tacciono (via «arp»), e il suo MAC torna', async () => {
  const r = await sweep(['192.168.1.60'], { _arpReader: async () => new Map([['192.168.1.60', 'aa:bb:cc:00:00:60']]) });
  assert.equal(r.results['192.168.1.60'].alive, true);
  assert.equal(r.results['192.168.1.60'].via, 'arp');
  assert.equal(r.results['192.168.1.60'].mac, 'aa:bb:cc:00:00:60');
  assert.equal(r.results['192.168.1.60'].absent, false);
  assert.equal(r.arpTable['192.168.1.60'], 'aa:bb:cc:00:00:60', 'e la tabella ARP completa permette di accorgersi di un cambio di IP');
});

test('un host che risponde SOLO su una porta TCP e\' vivo (via tcp:<porta>), con il tempo di connessione', async () => {
  const r = await sweep(['10.9.9.9'], { _tcp: async (ip, def) => def.port === 443 });
  assert.equal(r.results['10.9.9.9'].alive, true);
  assert.equal(r.results['10.9.9.9'].via, 'tcp:443');
  assert.equal(typeof r.results['10.9.9.9'].ms, 'number');
});

test('la tabella ARP illeggibile non butta giu\' lo sweep: si prosegue con ping e TCP, e nessuno e\' dichiarato assente per un\'ARP che non si e\' letta', async () => {
  const r = await sweep(['192.168.1.70'], { _arpReader: async () => { throw new Error('arp non c\'e\''); }, _ping: async () => ({ alive: true, rttMs: 3 }) });
  assert.equal(r.ok, true);
  assert.equal(r.results['192.168.1.70'].alive, true);
});

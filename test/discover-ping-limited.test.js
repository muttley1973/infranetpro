'use strict';
// ============================================================
// POST /api/discover: un host acceso che perde il ping non sparisce
// ============================================================
// Un percorso che LIMITA il ritmo dei ping (router, firewall, CoPP) lascia passare i primi e scarta il
// resto: lo sweep li manda a decine insieme, quindi host accesi restavano senza risposta e sparivano
// dall'elenco (misurato: di ogni raffica passavano i primi 6). Il secondo segnale e' TCP, lo stesso
// che usa /api/reachability, e non passa dal limite sull'ICMP.
// Qui ping, ARP, TCP e schede di rete sono FINTI: nessun pacchetto lascia la macchina.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-discping-'));
const dir = (n) => { const p = path.join(TMP, n); fs.mkdirSync(p, { recursive: true }); return p; };
process.env.INFRANET_PROJECTS_DIR = dir('projects');
process.env.INFRANET_SKINS_DIR = dir('skins');
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_API_TOKENS_FILE = path.join(TMP, 'api-tokens.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.SESSION_SECRET = 'test';

// I finti si mettono PRIMA di caricare la route, che prende le funzioni al caricamento.
const netscan = require('../server/netscan');
const tcpAsked = [];
let arp = new Map();
netscan._pingHostRetry = async (ip) => ({ alive: ip.endsWith('.1'), ttl: null });   // risponde al ping solo il .1
netscan._readArpMap = async () => arp;
netscan._netbiosProbe = async () => null;                                            // niente nbtstat vero su Windows
netscan._tcpProbe = async (ip, def) => {                                             // .3 ha SSH aperto, gli altri niente
  tcpAsked.push(`${ip}:${def.port}`);
  return (ip.endsWith('.3') && def.port === 22) ? { port: 22, service: 'ssh', banner: '' } : null;
};

const { DRIVERS } = require('../server/drivers');
DRIVERS['snmp-v2c'].probe = async () => ({ reachable: false });                      // nessuno parla SNMP

const realInterfaces = os.networkInterfaces;
const express = require('express');
let server, base;
const log = console.log, warn = console.warn;
before(async () => {
  console.log = () => {}; console.warn = () => {};
  // Il server sta su 203.0.113.0/24: tutto il resto e' «oltre un router».
  os.networkInterfaces = () => ({ eth0: [{ family: 'IPv4', internal: false, address: '203.0.113.200', netmask: '255.255.255.0', mac: '00:11:22:33:44:55' }] });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { id: 0, username: 'test', role: 'admin' } }; next(); });
  app.use(require('../server/routes/discovery'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  os.networkInterfaces = realInterfaces;
  console.log = log; console.warn = warn;
  if (server) server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
});

const scan = async (extra = {}, subnet = '198.51.100.1-4') => {
  tcpAsked.length = 0;
  const r = await fetch(base + '/api/discover', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    // Nessuna sonda vera: web, DNS e nomi spenti; la sonda SNMP e' finta.
    body: JSON.stringify({ subnet, driver: 'snmp-v2c', detectWeb: false, detectDns: false, mdns: false, deepScan: false, ...extra }),
  });
  const j = await r.json();
  assert.equal(j.ok, true, JSON.stringify(j).slice(0, 300));
  return j;
};
const row = (j, ip) => j.results.find((x) => x.ip === ip);

test('host muto al ping ma con una porta aperta: c\'e\', ed e\' detto da dove si sa', async () => {
  arp = new Map();
  const j = await scan();
  const r = row(j, '198.51.100.3');
  assert.ok(r, 'il .3 deve comparire: ' + j.results.map((x) => x.ip).join(','));
  assert.equal(r.alive, true);
  assert.equal(r.pingReachable, false, 'al ping non ha risposto: non si finge il contrario');
  assert.deepEqual(r.services.map((s) => s.port), [22]);
  assert.equal(row(j, '198.51.100.4'), undefined, 'chi non risponde a niente resta fuori');
  assert.ok(!tcpAsked.some((a) => a.startsWith('198.51.100.1:')), 'chi ha risposto al ping non si sonda di nuovo');
});

test('le porte sondate sono quelle di /api/reachability, una definizione sola', async () => {
  arp = new Map();
  await scan();
  const ports = tcpAsked.filter((a) => a.startsWith('198.51.100.2:')).map((a) => Number(a.split(':')[1]));
  assert.deepEqual(ports.sort((a, b) => a - b), [22, 23, 80, 443]);
});

test('«Furtiva» e «Solo ping» chiedono meno rumore: nessuna connessione TCP', async () => {
  arp = new Map();
  await scan({ stealth: true, scanDelay: 50 });
  assert.deepEqual(tcpAsked, [], 'furtiva');
  await scan({ detectSnmp: false });
  assert.deepEqual(tcpAsked, [], 'solo ping');
});

test('sul segmento del server decide l\'ARP: chi non ci compare non si sonda', async () => {
  arp = new Map([['203.0.113.1', 'aa:bb:cc:00:00:01']]);
  await scan({}, '203.0.113.1-4');
  assert.deepEqual(tcpAsked, []);
});

test('senza tabella ARP la prova sul segmento non c\'e\': si sonda anche li\'', async () => {
  arp = new Map();
  const j = await scan({}, '203.0.113.1-4');
  assert.ok(row(j, '203.0.113.3'), 'il .3 compare');
});

// Le sonde TCP allungano la scansione (misurato: /22 vuota, da 60 a 79 s): il dialogo deve aspettare di piu'.
test('il dialogo aspetta abbastanza e il messaggio non scrive un numero di secondi', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-discovery.js'), 'utf8');
  const m = src.match(/stealth \? (\d+) : \(deepScan \? (\d+) : (\d+)\)/);
  assert.ok(m, 'il tetto della scansione non si trova');
  assert.ok(Number(m[3]) >= 150000 && Number(m[2]) >= 240000, m[0]);
  assert.ok(!/entro 90 secondi/.test(src));
});

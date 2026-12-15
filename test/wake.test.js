'use strict';
// ============================================================
// «Sveglia gli endpoint silenziosi»: un giro alla volta, e si ferma se il client se ne va (server/wake.js)
// ============================================================
// Prima: il server finiva tutti i gruppi di ping anche se il client aveva smesso di aspettare, e un giro nuovo partiva mentre il vecchio girava
// ancora (i giri si sommavano: piu' ping insieme, la firma che un Sync discreto evita). La sonda e' finta: la prova non tocca la rete.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createWakeRunner } = require('../server/wake');

const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const ips = (n) => Array.from({ length: n }, (_, i) => '192.0.2.' + (i + 1));

test('un giro pinga tutti gli indirizzi, a gruppi, e li conta', async () => {
  const seen = [], groups = [];
  let inFlight = 0, maxIn = 0;
  const wake = createWakeRunner(async (ip) => { inFlight++; maxIn = Math.max(maxIn, inFlight); await tick(5); seen.push(ip); inFlight--; }, 4);
  const r = await wake(ips(10), () => false);
  assert.deepEqual(r, { busy: false, count: 10, stopped: false });
  assert.equal(seen.length, 10);
  assert.ok(maxIn <= 4, 'mai piu\' di un gruppo insieme: ' + maxIn);
  void groups;
});

test('un giro che arriva mentre un altro gira NON parte: risponde busy e non manda un ping', async () => {
  let pings = 0;
  const wake = createWakeRunner(async () => { pings++; await tick(20); }, 2);
  const primo = wake(ips(6), () => false);
  await tick(5);
  const secondo = await wake(ips(6), () => false);
  assert.deepEqual(secondo, { busy: true, count: 0, stopped: false });
  const e = await primo;
  assert.equal(e.count, 6);
  assert.equal(pings, 6, 'solo i ping del primo giro');
  // finito il primo, se ne puo' fare un altro
  assert.equal((await wake(ips(2), () => false)).busy, false);
});

test('se chi l\'ha chiesto se ne va, il giro si ferma fra un gruppo e il successivo (prima: arrivava in fondo)', async () => {
  let pings = 0, gone = false;
  const wake = createWakeRunner(async () => { pings++; await tick(10); }, 3);
  const giro = wake(ips(30), () => gone);
  await tick(15);
  gone = true;
  const r = await giro;
  assert.equal(r.stopped, true);
  assert.ok(pings < 30 && pings >= 3, 'ha smesso dopo un paio di gruppi: ' + pings);
  assert.equal(r.count, pings, 'il conto e\' dei ping partiti');
});

test('e dopo un giro fermato il successivo parte (il «gia\' in corso» non resta acceso)', async () => {
  let gone = true;
  const wake = createWakeRunner(async () => {}, 2);
  assert.equal((await wake(ips(8), () => gone)).stopped, true);
  gone = false;
  assert.deepEqual(await wake(ips(8), () => gone), { busy: false, count: 8, stopped: false });
});

test('un ping che fallisce non ferma il giro, e non lo lascia «in corso»', async () => {
  const wake = createWakeRunner(async (ip) => { if (ip.endsWith('.2')) throw new Error('boom'); }, 2);
  assert.equal((await wake(ips(5), () => false)).count, 5);
  assert.equal((await wake(ips(1), () => false)).busy, false);
});

test('la rotta e la pagina lo usano: la chiusura della RISPOSTA ferma il giro, e la modalita\' furtiva non lo fa partire', () => {
  const route = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'discovery.js'), 'utf8');
  const sezione = route.slice(route.indexOf("router.post('/api/wake'"), route.indexOf('// ---- Raggiungibilità'));
  assert.match(sezione, /res\.on\('close', \(\) => \{ if \(!res\.writableEnded\) gone = true; \}\)/);
  assert.match(sezione, /_wake\(list, \(\) => gone\)/);
  assert.doesNotMatch(sezione, /req\.on\('close'/, 'req.on(close) scatta col corpo letto: non e\' il client che se ne va');
  const page = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-snmp.js'), 'utf8');
  const fn = page.slice(page.indexOf('function _wakeQuietEndpoints()'), page.indexOf('// opts.dataOnly'));
  assert.match(fn, /disc-scan-mode'\)\?\.value === 'stealth'\) return \(\) => \{\}/);
  assert.ok(fn.indexOf("'stealth'") < fn.indexOf('quietEndpointIps('), 'si guarda PRIMA di scegliere gli indirizzi');
});

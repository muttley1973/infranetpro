'use strict';
// ============================================================
// La lettura per porta ha le guardie della walk: un agente che gira a vuoto non appende la richiesta ne' riempie la memoria
// ============================================================
// `_subtreeMap` (usata per trovare l'ifIndex dal nome) chiamava `session.subtree` nuda: un agente che ripete un OID, o che manda valori a
// oltranza, la teneva viva per sempre e il risultato riempiva la memoria. `_runWalks` ha le sue guardie (OID non crescente, WALK_MAX_VARBINDS,
// scadenza); qui si prova che le ha anche la lettura per porta, e che pollPort ha un tetto complessivo anche con un agente che non risponde.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const drv = require('../drivers/snmp.js');
const { _subtreeMap, _findIfIndex, PORT_POLL_BUDGET_MS } = drv._internals;

const IFNAME = '1.3.6.1.2.1.31.1.1.1.1';
const vb = (n, v = 'x') => ({ oid: IFNAME + '.' + n, value: Buffer.from(v), type: 4 });
// Un agente finto: manda i varbind che gli si dicono, a pacchetti, e rispetta il «fermati» del chiamante (il feed che torna true).
const agent = (batches) => ({
  subtree(base, reps, feed, done) {
    for (const b of batches) if (feed(b)) return done(null);
    done(null);
  },
  close() {},
});

test('una walk normale torna la mappa indice → nome', async () => {
  const m = await _subtreeMap(agent([[vb(1, 'Gi0/1'), vb(2, 'Gi0/2')], [vb(3, 'Gi0/3')]]), IFNAME);
  assert.deepEqual(m, { 1: 'Gi0/1', 2: 'Gi0/2', 3: 'Gi0/3' });
});

test('un OID che non avanza (agente che si ripete) INTERROMPE la lettura: non resta un elenco a meta\'', async () => {
  await assert.rejects(_subtreeMap(agent([[vb(1), vb(2)], [vb(2), vb(2)]]), IFNAME), /Lettura interrotta.*OID non crescente/);
  await assert.rejects(_subtreeMap(agent([[vb(5), vb(3)]]), IFNAME), /OID non crescente/);
});

test('un agente che non finisce mai (troppi valori a OID crescenti) si ferma al tetto', async () => {
  let sent = 0;
  const infinito = {
    subtree(base, reps, feed, done) {
      let n = 0;
      for (let round = 0; round < 120; round++) {
        const batch = Array.from({ length: 1000 }, () => vb(++n));
        sent += batch.length;
        if (feed(batch)) return done(null);
      }
      done(null);
    },
  };
  await assert.rejects(_subtreeMap(infinito, IFNAME), /Lettura interrotta.*troppi valori/);
  assert.ok(sent < 200000, 'ha smesso di leggere: ' + sent);
});

test('una scadenza gia\' passata ferma la lettura al primo pacchetto', async () => {
  await assert.rejects(_subtreeMap(agent([[vb(1)], [vb(2)]]), IFNAME, { deadline: Date.now() - 1 }), /tempo scaduto/);
});

test('_findIfIndex non scambia una lettura interrotta per «ifName assente»: non ripiega su ifDescr', async () => {
  let walks = 0;
  const s = { subtree(base, reps, feed, done) { walks++; if (feed([vb(2), vb(1)])) return done(null); done(null); }, close() {} };
  await assert.rejects(_findIfIndex(s, 'Gi0/1'), /Lettura interrotta/);
  assert.equal(walks, 1, 'una sola walk: un agente che gira a vuoto non ne riceve una seconda');
});

test('pollPort: un agente che non risponde MAI e\' tagliato dal tetto complessivo (e non dal timeout di una richiesta)', async () => {
  assert.ok(PORT_POLL_BUDGET_MS >= 15000, 'il tetto e\' esposto e ragionevole');
  // Un socket UDP che ascolta e non risponde mai: l'agente sordo. Il tetto vero e' di 45 s: qui il timer che lo arma e' accorciato.
  const dgram = require('node:dgram');
  const sordo = dgram.createSocket('udp4');
  await new Promise((r) => sordo.bind(0, '127.0.0.1', r));
  const real = global.setTimeout, calls = [];
  global.setTimeout = (fn, ms, ...a) => { calls.push(ms); return real(fn, ms === PORT_POLL_BUDGET_MS ? 50 : ms, ...a); };
  const t0 = Date.now();
  try {
    await assert.rejects(
      drv.pollPort({ host: '127.0.0.1', port: sordo.address().port, driver: 'snmp-v2c', community: 'x', timeout: 8 }, { ifName: 'Gi0/1' }),
      /tempo massimo superato/);
  } finally { global.setTimeout = real; sordo.close(); }
  assert.ok(Date.now() - t0 < 3000, 'tagliato dal tetto, non dopo i timeout delle richieste (8 s)');
  assert.ok(calls.includes(PORT_POLL_BUDGET_MS), 'il tetto complessivo e\' armato');
});

test('la rotta ha il suo tetto sopra quello del driver', () => {
  const fs = require('node:fs'), path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'discovery.js'), 'utf8');
  const m = src.match(/POLL_PORT_ROUTE_MS = (\d+)/);
  assert.ok(m, 'la rotta ha un tetto');
  assert.ok(Number(m[1]) > PORT_POLL_BUDGET_MS, 'sopra il tetto del driver');
  assert.match(src, /Promise\.race\(\[\s*drv\.pollPort\(/);
});

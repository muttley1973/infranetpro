'use strict';
// ============================================================
//  VICINO LLDP ATTRAVERSO UN SEGMENTO — il caso «CaciLaMa» (GS1900 + GS1200 non gestito)
// ============================================================
// Il PC «CaciLaMa» sta sul GS1200 (non gestito) al piano di sopra, e il GS1200 INOLTRA i pacchetti LLDP, che un ponte
// conforme non inoltrerebbe. Il GS1900 sente allora il PC sulla sua porta 9 — la stessa dove ha l'uplink verso il GS1200,
// con 8 MAC appresi — e il Sync lo cablava lì (LLDP+MAC 0.99), accanto al vecchio cavo della porta 6 (ora giù).
//
// Queste prove fanno girare `_autoDiscoverLinks` INTERA (come autolink-endpoint-attach) con un `fetch` finto, in DUE forme:
//   · senza `suggestedLinks` (il server non ha correlato → ripiego sul browser);
//   · col verdetto del server (`unresolvedNeighbors` con motivo `behind-segment`).
// La regola vive in lib/correlate.js (provata a parte, con i mutanti); qui si fissa ciò che il Sync ne FA: che il cavo
// sbagliato scritto da un giro vecchio venga TOLTO, e che nient'altro lo segua.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');
const PC_MAC = '18:60:24:78:37:0b', GS12_MAC = 'bc:cf:4f:d0:41:90';
const altri = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`d1:d1:d1:d1:d1:${String(i + 1).padStart(2, '0')}`, 'lan8']));
const FDB_9 = { [GS12_MAC]: 'lan8', [PC_MAC]: 'lan8', ...altri(6) };      // 8 MAC sulla porta 9

const SW3 = { id: 'sw3', type: 'switch', name: 'GS1900', ports: 12, ip: '10.0.0.3', snmpStatus: 'ok', integration: { driver: 'snmp-v2c', host: '10.0.0.3' } };
const SW2 = { id: 'sw2', type: 'switch', name: 'GS1200', ports: 8, mac: GS12_MAC };                       // non gestito: nessuna integrazione
const PC1 = { id: 'pc1', type: 'pc', name: 'CaciLaMa', ports: 25, mac: PC_MAC, ip: '10.0.0.178' };
const PORTE = [
  ['sw3-6', { ifName: 'lan5', operUp: false, status: 'inactive' }],
  ['sw3-7', { ifName: 'lan6', operUp: false, status: 'inactive' }],
  ['sw3-9', { ifName: 'lan8', operUp: true, status: 'active', bridges: true }],
  ['pc1-1', { ifName: 'Ethernet', mac: PC_MAC, operUp: true, status: 'active' }],
  ['pc1-2', { ifName: 'Ethernet 2', operUp: false, status: 'inactive' }],
];
const auto = (id, src, dst, protocol, confidence) => ({ id, src, dst, autoLinked: true, confidence, protocol });
const VECCHIO   = auto('l_old',  'pc1-1', 'sw3-6', 'LLDP', 0.97);                // la posizione di PRIMA (porta ora giù)
const SBAGLIATO = auto('l_bad',  'pc1-1', 'sw3-9', 'LLDP+MAC', 0.99);            // quello scritto dal giro che non sapeva del GS1200
const UPLINK    = auto('l_up',   'sw2-1', 'sw3-9', 'MAC-UPLINK', 0.82);          // l'altro capo VERO del cavo sulla porta 9

const ANNUNCIO = [{ localPort: 'lan8', remoteDevice: PC_MAC, remotePort: '', remotePortMac: PC_MAC, remoteIP: '', remoteMac: PC_MAC, remotePlatform: '', remoteCaps: '00', protocol: 'LLDP' }];
const VERDETTO = { reason: 'behind-segment', remoteNodeId: 'pc1', srcNodeId: 'sw3', protocol: 'LLDP', localPort: 'lan8', localPortId: 'sw3-9', segment: 'shared-segment' };

async function esegui({ links, fdb = FDB_9, neighbors = ANNUNCIO, server = false, nodes = [SW3, SW2, PC1], ports = PORTE }) {
  const APP = loadApp(ROOT);
  const ctx = APP.ctx;
  ctx.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve(Object.assign(
    { ok: true, neighbors, fdbTable: fdb, arpTable: {} },
    server ? { suggestedLinks: [{ src: 'sw3-9', dst: 'sw2-1', confidence: 0.82, protocol: 'MAC-UPLINK' }], unresolvedNeighbors: [VERDETTO] } : {})) });
  run(ctx, `
    state = _buildDefaultState();
    state.nodes.length = 0; state.links.length = 0; state.ports = {}; state.racks.length = 0;
    state.lagGroups = {};
    state.nodes.push(...${JSON.stringify(nodes)});
    Object.assign(state.ports, ${JSON.stringify(Object.fromEntries(ports))});
    state.links.push(...${JSON.stringify(links)});
    if(typeof _invalidateIdx==='function') _invalidateIdx();
  `);
  return JSON.parse(await run(ctx, `_autoDiscoverLinks(['sw3']).then(r => JSON.stringify({
    created: r.created, pruned: r.pruned, reasons: r.diag.neighborReasons || {},
    links: state.links.map(l => l.src + '|' + l.dst + '|' + (l.autoLinked ? (l.protocol || 'auto') : 'manuale')).sort(),
  }))`));
}
const L = (src, dst, tag) => `${src}|${dst}|${tag}`;

for (const [nome, server] of [['ripiego del browser', false], ['verdetto del server', true]]) {
  test(`${nome}: i due cavi di CaciLaMa sullo GS1900 (quello sbagliato e quello di prima) vengono TOLTI, l'uplink resta`, async () => {
    const r = await esegui({ links: [VECCHIO, SBAGLIATO, UPLINK], server });
    assert.deepEqual(r.links, [L('sw2-1', 'sw3-9', 'MAC-UPLINK')], 'CaciLaMa non è più «collegato» allo GS1900: sta dietro il GS1200');
    assert.equal(r.pruned, 2);
    assert.equal(r.created, 0, 'e il Sync non scrive un cavo nuovo al suo posto: la porta del GS1200 non si legge, non si inventa');
    assert.deepEqual(r.reasons, { 'behind-segment': 1 }, 'il motivo si dice, non sparisce in silenzio');
  });

  test(`${nome}: un cavo SCRITTO A MANO (o confermato) non si tocca mai`, async () => {
    const mano = { id: 'l_man', src: 'pc1-1', dst: 'sw3-9' };      // niente autoLinked: lo ha voluto la persona
    const r = await esegui({ links: [mano, UPLINK], server });
    assert.deepEqual(r.links, [L('pc1-1', 'sw3-9', 'manuale'), L('sw2-1', 'sw3-9', 'MAC-UPLINK')], 'manual-first');
    assert.equal(r.pruned, 0);
  });

  test(`${nome}: il cavo scelto dalla persona in «Segmento L2 condiviso» (FDB-SEGMENT) non si tocca`, async () => {
    const seg = auto('l_seg', 'pc1-1', 'sw3-9', 'FDB-SEGMENT', 0.7);
    const r = await esegui({ links: [seg, UPLINK], server });
    assert.deepEqual(r.links, [L('pc1-1', 'sw3-9', 'FDB-SEGMENT'), L('sw2-1', 'sw3-9', 'MAC-UPLINK')]);
    assert.equal(r.pruned, 0);
  });

  test(`${nome}: la seconda scheda di rete del PC, su un'altra porta, non c'entra e resta`, async () => {
    const seconda = auto('l_nic2', 'pc1-2', 'sw3-7', 'LLDP', 0.97);      // porta giù, ma è un'ALTRA porta del PC
    const r = await esegui({ links: [SBAGLIATO, UPLINK, seconda], server });
    assert.deepEqual(r.links, [L('pc1-2', 'sw3-7', 'LLDP'), L('sw2-1', 'sw3-9', 'MAC-UPLINK')],
      'si toglie il cavo di pc1-1: l\'altra scheda non l\'ha smentita nessuno');
    assert.equal(r.pruned, 1);
  });

  test(`${nome}: un altro cavo dedotto dello stesso PC verso una porta ANCORA SU non si tocca (lì il PC c'è davvero)`, async () => {
    const porte = [...PORTE, ['sw3-5', { ifName: 'lan4', operUp: true, status: 'active' }]];
    const vivo = auto('l_live', 'pc1-1', 'sw3-5', 'MAC', 0.85);
    const r = await esegui({ links: [SBAGLIATO, UPLINK, vivo], server, ports: porte });
    assert.ok(r.links.includes(L('pc1-1', 'sw3-5', 'MAC')), 'quel cavo non è «la posizione di prima»: la sua porta è su');
    assert.ok(!r.links.includes(L('pc1-1', 'sw3-9', 'LLDP+MAC')), 'e il cavo sbagliato va via comunque');
  });

  test(`${nome}: se il cavo sbagliato non c'era, il vecchio non si tocca (non si inventa una storia)`, async () => {
    const r = await esegui({ links: [VECCHIO, UPLINK], server });
    assert.deepEqual(r.links, [L('pc1-1', 'sw3-6', 'LLDP'), L('sw2-1', 'sw3-9', 'MAC-UPLINK')]);
    assert.equal(r.pruned, 0);
  });
}

test('ripiego del browser — una porta DEDICATA al PC resta un cavo (LLDP corroborato dal MAC: nessuna regressione)', async () => {
  const r = await esegui({ links: [], fdb: { [PC_MAC]: 'lan8' } });
  assert.deepEqual(r.links, [L('pc1-1', 'sw3-9', 'LLDP+MAC')], 'su una porta con il solo PC l\'annuncio è il cavo, e il MAC lo conferma');
  assert.deepEqual(r.reasons, {});
  assert.equal(r.created, 1);
});

// La stessa prova vale per il MAC appreso (ramo FDB del client), non solo per l'annuncio LLDP: senza vicini, col GS1200 e il PC sulla stessa
// porta (2 MAC, sopra la confidenza 0.80 di «due MAC = daisy-chain»), il PC veniva cablato lì.
test('FDB — il MAC del PC appreso accanto a quello del GS1200 sulla stessa porta NON diventa un cavo', async () => {
  const dietro = await esegui({ links: [], neighbors: [], fdb: { [GS12_MAC]: 'lan8', [PC_MAC]: 'lan8' } });
  assert.deepEqual(dietro.links, [], 'il PC sta dietro il GS1200: nessun cavo PC ↔ porta 9');
  assert.equal(dietro.created, 0);
  const solo = await esegui({ links: [], neighbors: [], fdb: { [PC_MAC]: 'lan8', 'd1:d1:d1:d1:d1:01': 'lan8' } });
  assert.deepEqual(solo.links, [L('pc1-1', 'sw3-9', 'MAC')], 'controprova: senza uno switch accanto, 2 MAC sono il daisy-chain di sempre (0.80)');
});

test('ripiego del browser — il PC annunciato accanto al GS1200 con POCHI MAC (2) sta comunque dietro di lui', async () => {
  const r = await esegui({ links: [UPLINK], fdb: { [GS12_MAC]: 'lan8', [PC_MAC]: 'lan8' } });
  assert.deepEqual(r.links, [L('sw2-1', 'sw3-9', 'MAC-UPLINK')], 'nessun cavo PC ↔ porta 9: l\'altro capo di quel cavo è il GS1200');
  assert.equal(r.created, 0);
  assert.deepEqual(r.reasons, { 'behind-segment': 1 });
});

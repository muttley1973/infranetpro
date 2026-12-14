'use strict';
// ============================================================
// Il merge dell'inventario di un TECNICO (server/technician-inventory.js)
// ============================================================
// Un tecnico riceve il progetto SENZA i segreti (community SNMP svuotate) e rimanda l'inventario. Il server non puo' fidarsi di cio' che
// torna: questo file e' la prova che un corpo ostile non cambia la configurazione di gestione, non inquina i prototipi e non porta
// campi che il tecnico non possiede. Il flusso intero (sessione, ETag, revoca) e' in test/e2e/technician-project.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mergeInventory } = require('../server/technician-inventory');
const { redactSecretBag } = require('../lib/project-format');

const server = () => ({
  racks: [{ id: 'r1', name: 'Rack' }], idSeq: { n: 50 }, links: [], ports: {}, auditLog: ['keep-me'],
  nodes: [
    { id: 'n1', type: 'switch', name: 'sw', ip: '10.0.0.1', hostname: 'sw',
      integration: { driver: 'snmp-v2c', community: 'SECRET', port: 161 },
      vms: [{ id: 'v1', nics: [], integration: { driver: 'snmp-v2c', community: 'VMSECRET' } }] },
    { id: 'n2', type: 'pc', name: 'pc' },
  ],
});
// Cio' che il tecnico ha in mano: lo stesso progetto, segreti svuotati dalla stessa funzione che li svuota sulla risposta.
const received = () => {
  const s = server();
  for (const n of s.nodes) { redactSecretBag(n.integration); for (const vm of n.vms || []) redactSecretBag(vm.integration); }
  return { racks: s.racks, nodes: s.nodes, links: s.links, ports: s.ports, idSeq: s.idSeq };
};
const merge = (mutate) => { const body = received(); if (mutate) mutate(body); return mergeInventory(server(), body); };
const denied = (mutate, status) => assert.throws(() => merge(mutate), (e) => e.status === status, 'atteso ' + status);

test('il giro intatto restituisce i segreti del server, non la copia svuotata', () => {
  const out = merge();
  assert.equal(out.nodes[0].integration.community, 'SECRET');
  assert.equal(out.nodes[0].vms[0].integration.community, 'VMSECRET');
  assert.equal(out.nodes[0].integration.port, 161);
});

test('rinominare un apparato gestito passa, e il resto del documento resta (giornale compreso)', () => {
  const out = merge((b) => { b.nodes[0].name = 'sw-nord'; b.racks[0].name = 'Armadio'; });
  assert.equal(out.nodes[0].name, 'sw-nord');
  assert.equal(out.racks[0].name, 'Armadio');
  assert.deepEqual(out.auditLog, ['keep-me']);
  assert.equal(out.nodes[0].integration.community, 'SECRET');
});

test('la configurazione di gestione non si cambia: community, driver, rimozione del contenitore', () => {
  denied((b) => { b.nodes[0].integration.community = 'mia'; }, 403);
  denied((b) => { b.nodes[0].integration.driver = 'snmp-v1'; }, 403);
  denied((b) => { delete b.nodes[0].integration; }, 403);
  denied((b) => { b.nodes[0].snmp = { community: 'x' }; }, 403);
});

test('un apparato nuovo non nasce gia\' gestito', () => {
  denied((b) => { b.nodes.push({ id: 'n3', type: 'pc', integration: { driver: 'snmp-v2c' } }); }, 403);
  denied((b) => { b.nodes.push({ id: 'n3', type: 'pc', snmp: { community: 'x' } }); }, 403);
});

test('la destinazione di un apparato gestito non si sposta: indirizzo e nome di rete', () => {
  denied((b) => { b.nodes[0].ip = '10.9.9.9'; }, 403);
  denied((b) => { b.nodes[0].hostname = 'altro'; }, 403);
});

test('le VM gestite: ne' + ' la configurazione ne\' le interfacce', () => {
  denied((b) => { b.nodes[0].vms[0].integration.driver = 'snmp-v1'; }, 403);
  denied((b) => { b.nodes[0].vms[0].nics = [{ mac: 'AA:BB:CC:00:00:01' }]; }, 403);
});

test('i campi MISURATI tornano quelli del server, qualunque cosa mandi il tecnico', () => {
  const s = server(); s.nodes[1].snmpStatus = 'ok';
  const body = received(); body.nodes[1].snmpStatus = 'err';
  const out = mergeInventory(s, body);
  assert.equal(out.nodes[1].snmpStatus, 'ok');
  const fresh = received(); fresh.nodes[1].snmpStatus = 'ok';   // il server non l'ha mai misurato: non entra dal corpo
  assert.equal(Object.hasOwn(mergeInventory(server(), fresh).nodes[1], 'snmpStatus'), false);
});

test('solo le chiavi dell\'inventario: il resto del documento non si scrive da qui', () => {
  for (const key of ['auditLog', 'autoPoll', 'bgImage', 'orgSites', 'presence']) denied((b) => { b[key] = []; }, 400);
});

test('la forma e\' controllata: righe senza id, id doppi o non sicuri, collegamenti senza capi', () => {
  denied((b) => { b.nodes.push({ type: 'pc' }); }, 400);
  denied((b) => { b.nodes.push({ id: 'n2', type: 'pc' }); }, 400);
  denied((b) => { b.nodes.push({ id: '__proto__', type: 'pc' }); }, 400);
  denied((b) => { b.nodes[1].type = 5; }, 400);
  denied((b) => { b.links.push({ id: 'l1', src: '', dst: 'x' }); }, 400);
  denied((b) => { b.nodes = {}; }, 400);
  denied((b) => { b.ports = []; }, 400);
  denied((b) => { b.currentRack = 'inesistente'; }, 400);
});

test('nessun nome riservato in nessun punto: nemmeno dentro i dati, nemmeno profondo', () => {
  denied((b) => { b.nodes[1].constructor = 1; }, 400);
  denied((b) => { b.nodes[1].extra = { a: { b: { prototype: 1 } } }; }, 400);
  const hostile = JSON.parse('{"racks":[],"nodes":[],"links":[],"ports":{"__proto__":{"x":1}}}');
  assert.throws(() => mergeInventory(server(), hostile), (e) => e.status === 400);
  const viaNode = JSON.parse('{"racks":[],"nodes":[{"id":"n9","type":"pc","a":{"__proto__":{"polluted":true}}}],"links":[],"ports":{}}');
  assert.throws(() => mergeInventory(server(), viaNode), (e) => e.status === 400);
  assert.equal({}.polluted, undefined);
});

test('la «spec» non porta di nascosto un campo di gestione', () => {
  for (const key of ['integration', 'snmp', 'ip', 'hostname', 'id', 'type']) {
    denied((b) => { b.nodes[1].spec = { [key]: 'x' }; }, 400);
  }
  assert.doesNotThrow(() => merge((b) => { b.nodes[1].spec = { cpu: '4 core' }; }));
});

test('un documento troppo profondo e\' rifiutato, non attraversato', () => {
  denied((b) => { let o = b.nodes[1]; for (let i = 0; i < 60; i++) { o.d = {}; o = o.d; } }, 400);
});

test('il contatore degli id non torna mai indietro', () => {
  assert.deepEqual(merge((b) => { b.idSeq = { n: 1 }; }).idSeq, { n: 50 });
  assert.ok(merge((b) => { b.nodes.push({ id: 'n900', type: 'pc' }); }).idSeq.n >= 900);
});

test('un apparato o una VM GESTITI non si tolgono: la loro configurazione la rimette solo un amministratore', () => {
  denied((b) => { b.nodes = b.nodes.filter((n) => n.id !== 'n1'); }, 403);
  denied((b) => { b.nodes[0].vms = []; }, 403);
  denied((b) => { delete b.nodes[0].vms; }, 403);
  // il contenitore non gestito che ospita una VM gestita porta la VM con se': stesso divieto
  const s = server(); s.nodes[1].vms = [{ id: 'v2', nics: [], integration: { driver: 'snmp-v2c', community: 'X' } }];
  const body = received(); body.nodes = body.nodes.filter((n) => n.id !== 'n2');
  assert.throws(() => mergeInventory(s, body), (e) => e.status === 403);
});

test('un apparato NON gestito si toglie, e anche una VM non gestita', () => {
  const out = merge((b) => { b.nodes = b.nodes.filter((n) => n.id !== 'n2'); });
  assert.equal(out.nodes.some((n) => n.id === 'n2'), false);
  const s = server(); s.nodes[1].vms = [{ id: 'v9', nics: [] }];
  const body = received(); body.nodes[1].vms = [];
  assert.doesNotThrow(() => mergeInventory(s, body));
});

test('le misure di una PORTA tornano quelle del server: stato, STP, PoE, LAG — il corpo non le inventa', () => {
  const s = server(); s.ports = { 'p1': { desc: 'presa 4', operUp: true, stpBlocked: false, snmpPoe: 'delivering' } };
  const body = received(); body.ports = { 'p1': { desc: 'presa 4B', operUp: false, stpBlocked: true, snmpPoe: 'off', lagIfIndex: 7 }, 'p2': { operUp: true, adminDown: true } };
  const out = mergeInventory(s, body);
  assert.equal(out.ports.p1.desc, 'presa 4B', 'la descrizione e\' del tecnico');
  assert.deepEqual([out.ports.p1.operUp, out.ports.p1.stpBlocked, out.ports.p1.snmpPoe], [true, false, 'delivering']);
  assert.equal(Object.hasOwn(out.ports.p1, 'lagIfIndex'), false, 'una misura che il server non ha non entra');
  assert.deepEqual(out.ports.p2, {}, 'una porta nuova nasce senza misure');
});

test('un progetto senza stato non fa cadere il merge', () => {
  const body = () => ({ racks: [], nodes: [{ id: 'x', type: 'pc' }], links: [], ports: {} });
  assert.doesNotThrow(() => mergeInventory(undefined, body()));
  assert.doesNotThrow(() => mergeInventory(null, body()));
});

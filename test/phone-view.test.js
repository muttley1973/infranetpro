'use strict';
// Quello che il telefono riceve di un progetto (lib/phone-view.js): per elenco, con le regole di InfraNet.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildPhoneView } = require('../lib/phone-view.js');

const STATE = () => ({
  racks: [{ id: 'r1', name: 'Rack CED', x: 500, y: 500 }],
  lagGroups: { g1: 'Port-channel1' },
  nodes: [
    { id: 'room1', type: 'room', name: 'Ufficio 3', x: 0, y: 0, w: 200, h: 200 },
    { id: 'sw1', type: 'switch', name: 'SW3', ports: 4, rackId: 'r1', rackU: 10, ip: '10.0.0.2', snmpStatus: 'ok',
      integration: { driver: 'snmp-v2c', community: 'SEGRETA-1' }, snmp: { community: 'SEGRETA-2' }, mgmtUrl: 'https://u:SEGRETA-3@10.0.0.2', notes: 'password SEGRETA-4' },
    { id: 'pp1', type: 'patchpanel', name: 'PP1', ports: 4, rackId: 'r1', rackU: 8 },
    { id: 'pp2', type: 'patchpanel', name: 'PP2', ports: 2, rackId: 'r1', rackU: 6, frontPanel: { ppContinueFrom: 'pp1' } },
    { id: 'w1', type: 'wallport', portId: 'W12', ports: 1, x: 20, y: 20 },
    { id: 'pc-014', type: 'pc', name: 'PC-014', ports: 1, x: 30, y: 30, mac: 'aa:bb:cc:00:00:14' },
  ],
  ports: {
    'sw1-1': { ifName: 'Gi1/0/1', vlan: 10, lagGroup: 'g1' },
    'sw1-2': { ifName: 'Gi1/0/2', operUp: true },
    'sw1-3': { ifName: 'Gi1/0/3', operUp: false, vlanOvr: 30 },
    'sw1-4': { hidden: true },
  },
  links: [
    { id: 'a', src: 'sw1-1', dst: 'pp1-1' },
    { id: 'b', src: 'pp1-1', dst: 'w1-1' },
    { id: 'c', src: 'w1-1', dst: 'pc-014-1', autoLinked: true, protocol: 'MAC' },
  ],
});

test('telefono: nessuna credenziale, nota o indirizzo di gestione esce dal progetto', () => {
  const out = JSON.stringify(buildPhoneView(STATE()));
  assert.doesNotMatch(out, /SEGRETA|community|integration|mgmtUrl|notes/);
});

test('telefono: il cavo intero da un capo all\'altro, con il grado di ogni tratto', () => {
  const v = buildPhoneView(STATE());
  assert.equal(v.cables.length, 1, 'tre tratti, un cavo');
  const c = v.cables[0];
  const way = c.path[0] === 'sw1-1' ? c : { path: c.path.slice().reverse(), steps: c.steps.slice().reverse() };
  assert.deepEqual(way.path, ['sw1-1', 'pp1-1', 'w1-1', 'pc-014-1']);
  assert.deepEqual(way.steps.map((s) => s.grade), ['declared', 'declared', 'derived']);
});

test('telefono: nomi, sale, numerazione dei pannelli e porte come in InfraNet', () => {
  const v = buildPhoneView(STATE());
  assert.equal(v.nodes.w1.name, 'W12', 'la presa si chiama col suo codice');
  assert.equal(v.nodes.w1.room, 'Ufficio 3');
  assert.equal(v.nodes['pc-014'].room, 'Ufficio 3');
  assert.deepEqual(v.nodes.pp2.ports.map((p) => v.ports[p].tag), ['5', '6'], 'il secondo pannello continua dal primo');
  assert.equal(v.ports['pc-014-1'].nid, 'pc-014', 'id con il trattino');
  assert.equal(v.ports['sw1-4'], undefined, 'le porte nascoste non ci sono');
  assert.deepEqual([v.ports['sw1-1'].vlan, v.ports['sw1-1'].vg, v.ports['sw1-1'].lag], [10, 'measured', 'Port-channel1']);
  assert.deepEqual([v.ports['sw1-3'].vlan, v.ports['sw1-3'].vg], [30, 'declared'], 'scritta a mano');
});

test('telefono: libera = senza cavo scritto; attiva senza cavo è un sospetto, non una porta libera', () => {
  const v = buildPhoneView(STATE());
  assert.equal(v.ports['sw1-1'].free, undefined);
  assert.deepEqual([v.ports['sw1-2'].free, v.ports['sw1-2'].suspect], [true, true]);
  assert.deepEqual([v.ports['sw1-3'].free, v.ports['sw1-3'].suspect], [true, undefined]);
});

test('telefono: un collegamento disegnato a tratti (segments) vale i suoi tratti; un progetto vuoto non rompe', () => {
  const s = STATE();
  s.links = [{ id: 'x', src: 'sw1-1', dst: 'w1-1', segments: [{ from: 'sw1-1', to: 'pp1-1' }, { from: 'pp1-1', to: 'w1-1' }] }];
  assert.deepEqual(buildPhoneView(s).cables.map((c) => c.path.length), [3]);
  assert.deepEqual(buildPhoneView(undefined), { racks: [], nodes: {}, ports: {}, cables: [] });
});

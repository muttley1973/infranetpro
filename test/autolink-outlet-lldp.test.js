'use strict';
// A device that ANNOUNCES itself (LLDP/CDP: access points, phones) behind a wall outlet. The announcement says
// which switch port it is on; the drawing or the port description says which outlet that port serves. So the
// cable goes to the outlet, never straight onto the switch port beside the run — also when nothing was
// connected to that outlet yet, and when the run was never drawn (description only).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');
const mac = (p) => `${p}:${p}:${p}:${p}:${p}:01`;
const PA = mac('a1'), PB = mac('b1');
const SW1 = { id: 'sw1', type: 'switch', name: 'SW1', ports: 8, ip: '10.0.0.1', snmpStatus: 'ok',
  integration: { driver: 'snmp-v2c', host: '10.0.0.1' } };
const PP = { id: 'pp', type: 'patchpanel', name: 'PP', ports: 8 };
const presa = (id, name) => ({ id, type: 'wallport', name, ports: 1 });
const NODES = [SW1, PP, presa('wa1', 'WA-01'), presa('wa2', 'WA-02')];
const AP = { id: 'ap', type: 'ap', name: 'AP', ports: 1, mac: PA };
const mano = (id, src, dst) => ({ id, src, dst });
const dedotto = (id, src, dst, protocol) => ({ id, src, dst, autoLinked: true, confidence: 0.85, protocol });
const RUN1 = [mano('r1', 'sw1-1', 'pp-1'), mano('r2', 'pp-1', 'wa1-1')];
const RUN2 = [mano('r3', 'sw1-2', 'pp-2'), mano('r4', 'pp-2', 'wa2-1')];
const su = (ifName, ...macs) => Object.fromEntries(macs.map((m) => [m, ifName]));

async function sync({ nodes = [...NODES, AP], links = [], desc = '', table = {}, announced = 'ap-1', port = 'sw1-2' }) {
  const { ctx } = loadApp(ROOT);
  ctx.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, neighbors: [], fdbTable: table, arpTable: {},
    suggestedLinks: [{ src: port, dst: announced, confidence: 0.97, protocol: 'LLDP' }] }) });
  run(ctx, `state = _buildDefaultState();
    state.nodes.length = 0; state.links.length = 0; state.ports = {}; state.racks.length = 0; state.lagGroups = {}; state.auditLog = [];
    state.nodes.push(...${JSON.stringify(nodes)});
    state.ports['sw1-1'] = { status: 'active', ifName: 'Gi1/1' };
    state.ports['sw1-2'] = { status: 'active', ifName: 'Gi1/2', desc: ${JSON.stringify(desc)} };
    state.links.push(...${JSON.stringify(links)});
    _invalidateIdx();`);
  // Every cable that is not one of the drawn runs (`r…`), as `end end protocol`. Two Syncs: the second must change nothing.
  const cables = () => JSON.parse(run(ctx, `JSON.stringify(state.links.filter(l => !/^r\\d/.test(l.id))
    .map(l => [l.src, l.dst].sort().join(' ') + ' ' + (l.protocol || 'manual')).sort())`));
  const once = async () => run(ctx, `_autoDiscoverLinks(['sw1']).then(r => JSON.stringify(r.diag.endpointReasons))`);
  const reasons = JSON.parse(await once());
  const first = cables();
  await once();
  assert.deepEqual(cables(), first, 'a second Sync changes nothing');
  return { cables: first, reasons };
}

test('run drawn to an empty outlet: the announced device goes in the outlet, not beside the run', async () => {
  for (const table of [su('Gi1/2', PA), {}]) {
    const r = await sync({ links: RUN2, table });
    assert.deepEqual(r.cables, ['ap-1 wa2-1 MAC-WALLPORT']);
  }
});

test('description only: the announced device goes on the outlet it names, and the port is wired to it', async () => {
  for (const table of [su('Gi1/2', PA), {}]) {
    const r = await sync({ desc: 'WA-02 | x', table });
    assert.deepEqual(r.cables, ['ap-1 wa2-1 MAC-WALLPORT', 'sw1-2 wa2-1 PORT-DESC']);
  }
});

test('an announced device that moved: the inferred cable follows to the new outlet', async () => {
  const r = await sync({ links: [...RUN1, ...RUN2, dedotto('c1', 'wa1-1', 'ap-1', 'MAC-WALLPORT')], table: su('Gi1/2', PA) });
  assert.deepEqual(r.cables, ['ap-1 wa2-1 MAC-WALLPORT']);
});

test('an announced device that moved, hand-drawn cable: untouched, and no second cable', async () => {
  const r = await sync({ links: [...RUN1, ...RUN2, mano('c1', 'wa1-1', 'ap-1')], table: su('Gi1/2', PA) });
  assert.deepEqual(r.cables, ['ap-1 wa1-1 manual']);
});

test('description and drawing disagree: the announcement draws nothing either', async () => {
  const r = await sync({ links: [...RUN1, ...RUN2], desc: 'WA-01 | x', table: su('Gi1/2', PA) });
  assert.deepEqual(r.cables, []);
  assert.ok(r.reasons['outlet-conflict'] >= 1, 'said, once per source that proposed the cable');
});

test('the announcement says which of two devices on the port is in the outlet', async () => {
  const laptop = { id: 'lap', type: 'pc', name: 'LAP', ports: 1, mac: PB };
  const r = await sync({ nodes: [...NODES, AP, laptop], links: RUN2, table: su('Gi1/2', PA, PB) });
  assert.deepEqual(r.cables, ['ap-1 wa2-1 MAC-WALLPORT'], 'the client behind the access point is not drawn');
});

test('a direct cable an earlier Sync left beside an empty outlet gives way to the outlet', async () => {
  const r = await sync({ links: [...RUN2, dedotto('d', 'sw1-2', 'ap-1', 'LLDP')], table: su('Gi1/2', PA) });
  assert.deepEqual(r.cables, ['ap-1 wa2-1 MAC-WALLPORT']);
});

test('no run and no description: the announced device is cabled to the switch port, as before', async () => {
  const r = await sync({ table: su('Gi1/2', PA) });
  assert.deepEqual(r.cables, ['ap-1 sw1-2 LLDP+MAC']);
});

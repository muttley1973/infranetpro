'use strict';
// ============================================================
//  A NEIGHBOUR ANNOUNCED AT THE END OF A DRAWN RUN
// ============================================================
// Cabling documented by hand: switch port → patch panel → wall outlet → AP. The switch hears the
// AP over LLDP and the Sync added a second, direct cable switch port ↔ AP next to the drawn run:
// two cables on the AP, the hand-written one contradicted on its own. A port that already reaches
// that device through passive elements only is that connection: no direct cable is added.
//
// Same technique as autolink-endpoint-attach: the WHOLE `_autoDiscoverLinks` with a fake `fetch`.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');

const sw = (id, n) => ({ id, type: 'switch', name: id.toUpperCase(), ports: 8, ip: `10.0.0.${n}`, snmpStatus: 'ok',
  integration: { driver: 'snmp-v2c', host: `10.0.0.${n}` } });
const SW1 = sw('sw1', 1), SW2 = sw('sw2', 2);
const PP = { id: 'pp', type: 'patchpanel', name: 'PP', ports: 8 };
const PP2 = { id: 'pp2', type: 'patchpanel', name: 'PP2', ports: 8 };
const WA = { id: 'wa', type: 'wallport', name: 'WA-01', ports: 1 };
const AP = { id: 'ap', type: 'ap', name: 'AP-01', ports: 1 };

const PORTS = { 'sw1-1': { status: 'active', ifName: 'Gi1/1' }, 'sw2-1': { status: 'active', ifName: 'Gi2/1' } };
const hand = (id, src, dst) => ({ id, src, dst });
const auto = (id, src, dst, protocol) => ({ id, src, dst, autoLinked: true, confidence: 0.9, protocol });
const RUN = [hand('r1', 'sw1-1', 'pp-1'), hand('r2', 'pp-1', 'wa-1'), hand('r3', 'wa-1', 'ap-1')];
const NODES = [SW1, PP, WA, AP];
const lldp = (src, dst, protocol = 'LLDP') => ({ src, dst, confidence: 0.97, protocol });

/** Runs ONE `_autoDiscoverLinks` on sw1; `served` is what `/api/topology` answers. */
async function sync({ nodes = NODES, links, served }) {
  const APP = loadApp(ROOT);
  const ctx = APP.ctx;
  ctx.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({
    ok: true, neighbors: [], fdbTable: {}, arpTable: {}, ...served,
  }) });
  run(ctx, `
    state = _buildDefaultState();
    state.nodes.length = 0; state.links.length = 0; state.ports = {}; state.racks.length = 0;
    state.lagGroups = {};
    state.nodes.push(...${JSON.stringify(nodes)});
    Object.assign(state.ports, ${JSON.stringify(PORTS)});
    state.links.push(...${JSON.stringify(links)});
    if(typeof _invalidateIdx==='function') _invalidateIdx();
  `);
  return JSON.parse(await run(ctx, `_autoDiscoverLinks(['sw1']).then(r => JSON.stringify({
    created: r.created, pruned: r.pruned,
    cables: state.links.map(l => [l.src, l.dst].sort().join(' ') + ' ' + (l.protocol || 'manual')).sort(),
  }))`));
}

// A cable's two ends are compared regardless of which one is `src`.
const drawn = (links) => links.map((l) => `${[l.src, l.dst].sort().join(' ')} ${l.protocol || 'manual'}`).sort();

test('switch → panel → outlet → AP drawn by hand: LLDP adds no direct cable', async () => {
  const r = await sync({ links: RUN, served: { suggestedLinks: [lldp('sw1-1', 'ap-1')] } });
  assert.deepEqual(r.cables, drawn(RUN));
  assert.equal(r.created, 0);
});

test('the same neighbour matched in the browser (no suggestedLinks), and announced by CDP', async () => {
  for (const protocol of ['LLDP', 'CDP']) {
    const r = await sync({ links: RUN, served: { neighbors: [{ localPort: 'Gi1/1', remoteDevice: 'AP-01', protocol }] } });
    assert.deepEqual(r.cables, drawn(RUN), protocol);
  }
});

test('the announcement read from the other end (AP → switch port) adds nothing either', async () => {
  const r = await sync({ links: RUN, served: { suggestedLinks: [lldp('ap-1', 'sw1-1')] } });
  assert.deepEqual(r.cables, drawn(RUN));
});

test('last leg inferred from a MAC (outlet → AP): the run still counts, no direct cable', async () => {
  const links = [RUN[0], RUN[1], auto('r3', 'wa-1', 'ap-1', 'MAC-WALLPORT')];
  const r = await sync({ links, served: { suggestedLinks: [lldp('sw1-1', 'ap-1')] } });
  assert.deepEqual(r.cables, drawn(links));
});

test('the direct LLDP cable left by an earlier Sync is removed, the drawn run stays', async () => {
  const links = [...RUN, auto('d', 'sw1-1', 'ap-1', 'LLDP')];
  const r = await sync({ links, served: { suggestedLinks: [lldp('sw1-1', 'ap-1')] } });
  assert.deepEqual(r.cables, drawn(RUN));
  assert.equal(r.pruned, 1);
  assert.equal(r.created, 0);
});

test('a direct cable written by hand is never touched', async () => {
  const links = [...RUN, hand('d', 'sw1-1', 'ap-1')];
  const r = await sync({ links, served: { suggestedLinks: [lldp('sw1-1', 'ap-1')] } });
  assert.deepEqual(r.cables, drawn(links));
  assert.equal(r.pruned, 0);
});

test('switch to switch through two patch panels: no direct cable', async () => {
  const links = [hand('a', 'sw1-1', 'pp-1'), hand('b', 'pp-1', 'pp2-1'), hand('c', 'pp2-1', 'sw2-1')];
  const r = await sync({ nodes: [SW1, SW2, PP, PP2], links, served: { suggestedLinks: [lldp('sw1-1', 'sw2-1')] } });
  assert.deepEqual(r.cables, drawn(links));
});

test('nothing drawn: the neighbour still becomes a cable', async () => {
  const r = await sync({ links: [], served: { suggestedLinks: [lldp('sw1-1', 'ap-1')] } });
  assert.deepEqual(r.cables, ['ap-1 sw1-1 LLDP']);
  assert.equal(r.created, 1);
});

test('an active device along the way is not a passive run: nothing changes', async () => {
  const links = [hand('a', 'sw1-1', 'sw2-1'), hand('b', 'sw2-2', 'ap-1')];
  const r = await sync({ nodes: [SW1, SW2, AP], links, served: { suggestedLinks: [lldp('sw1-1', 'ap-1')] } });
  assert.deepEqual(r.cables, drawn([...links, auto('d', 'sw1-1', 'ap-1', 'LLDP')]));
});

'use strict';
// ============================================================
//  SWITCH → PATCH PANEL → WALL OUTLET → PC
// ============================================================
// With the cabling documented through a patch panel and a wall outlet, moving the PC to
// another outlet went unnoticed: `_isTransitPort` called «transit» every switch port cabled
// to a non-leaf node (patch panel and outlet included), so the resolver answered `port-trunk`
// even for a PC that had not moved, and the outlet lookup (`MAC-WALLPORT`) was never reached.
// A port whose only way out is passive elements down to an outlet is NOT transit. Trunk, LAG,
// uplink, several MACs and an active device behind the outlet still are.
//
// Same technique as autolink-endpoint-attach: the WHOLE `_autoDiscoverLinks` with a fake
// `fetch` serving the FDB tables.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');
const { outletBehind } = require('../lib/endpoint-attach.js');

const ROOT = path.join(__dirname, '..');

const mac = (pref, n) => `${pref}:${pref}:${pref}:${pref}:${pref}:${String(n).padStart(2, '0')}`;
const SW1 = { id: 'sw1', type: 'switch', name: 'SW1', ports: 8, ip: '10.0.0.1', snmpStatus: 'ok',
  integration: { driver: 'snmp-v2c', host: '10.0.0.1' } };
const PP = { id: 'pp', type: 'patchpanel', name: 'PP', ports: 8 };
const presa = (id, name) => ({ id, type: 'wallport', name, ports: 1 });
const pc = (id, m, extra) => Object.assign({ id, type: 'pc', name: id.toUpperCase(), ports: 1, mac: m }, extra || {});
const PA = mac('a1', 1), PB = mac('b1', 1);
const A = pc('pcA', PA), B = pc('pcB', PB);

const PORTS = { 'sw1-1': { status: 'active', ifName: 'Gi1/1' }, 'sw1-2': { status: 'active', ifName: 'Gi1/2' } };
const mano = (id, src, dst, extra) => Object.assign({ id, src, dst }, extra || {});
const dedotto = (id, src, dst, protocol = 'MAC-WALLPORT') => ({ id, src, dst, autoLinked: true, confidence: 0.85, protocol });
// Two runs drawn by hand: Gi1/1 → panel 1 → WA-01, Gi1/2 → panel 2 → WA-02.
const RUNS = [
  mano('r1', 'sw1-1', 'pp-1'), mano('r2', 'pp-1', 'wa1-1'),
  mano('r3', 'sw1-2', 'pp-2'), mano('r4', 'pp-2', 'wa2-1'),
];
const NODES = [SW1, PP, presa('wa1', 'WA-01'), presa('wa2', 'WA-02')];
const su = (ifName, ...macs) => macs.map((m) => [m, ifName]);
const fdb = (...g) => Object.fromEntries(g.flat());

async function carica({ nodes, ports = PORTS, links, table, suggested }) {
  const APP = loadApp(ROOT);
  const ctx = APP.ctx;
  ctx.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({
    ok: true, neighbors: [], fdbTable: table || {}, arpTable: {}, ...(suggested ? { suggestedLinks: suggested } : {}),
  }) });
  run(ctx, `
    state = _buildDefaultState();
    state.nodes.length = 0; state.links.length = 0; state.ports = {}; state.racks.length = 0;
    state.lagGroups = {};
    state.nodes.push(...${JSON.stringify(nodes)});
    Object.assign(state.ports, ${JSON.stringify(ports)});
    state.links.push(...${JSON.stringify(links)});
    if(typeof _invalidateIdx==='function') _invalidateIdx();
  `);
  return ctx;
}
// The cables touching an endpoint, as `from>to protocol` (hand-drawn cables have no protocol).
const cavi = (ctx, epPid) => JSON.parse(run(ctx, `JSON.stringify(state.links
  .filter(l => l.src === ${JSON.stringify(epPid)} || l.dst === ${JSON.stringify(epPid)})
  .map(l => (l.src === ${JSON.stringify(epPid)} ? l.dst : l.src) + ' ' + (l.protocol || 'manual')).sort())`));

async function sync(opts) {
  const ctx = await carica(opts);
  const r = JSON.parse(await run(ctx, `_autoDiscoverLinks(['sw1']).then(r => JSON.stringify({
    created: r.created, pruned: r.pruned, reasons: r.diag.endpointReasons }))`));
  return { ...r, ctx, a: cavi(ctx, 'pcA-1'), b: cavi(ctx, 'pcB-1'), links: JSON.parse(run(ctx, 'JSON.stringify(state.links)')) };
}

const conA = (cavoA, extra = {}) => ({ nodes: [...NODES, A], links: [...RUNS, ...(cavoA ? [cavoA] : [])], ...extra });

// ── The PC has not moved ────────────────────────────────────────────────────

test('PC still on WA-01, inferred cable: nothing changes and there is nothing to explain', async () => {
  const r = await sync(conA(dedotto('c1', 'wa1-1', 'pcA-1'), { table: fdb(su('Gi1/1', PA)) }));
  assert.deepEqual(r.a, ['wa1-1 MAC-WALLPORT']);
  assert.equal(r.created, 0);
  assert.equal(r.pruned, 0);
  assert.deepEqual(r.reasons, {}, 'before the fix: port-trunk, although the PC had not moved');
});

test('PC still on WA-01, hand-drawn cable: untouched', async () => {
  const r = await sync(conA(mano('c1', 'wa1-1', 'pcA-1'), { table: fdb(su('Gi1/1', PA)) }));
  assert.deepEqual(r.a, ['wa1-1 manual']);
  assert.equal(r.links.length, 5);
});

test('PC with no cable yet: it is attached to the outlet, not to the switch port', async () => {
  const r = await sync(conA(null, { table: fdb(su('Gi1/1', PA)) }));
  assert.deepEqual(r.a, ['wa1-1 MAC-WALLPORT']);
  assert.equal(r.created, 1);
});

// ── The PC has moved ────────────────────────────────────────────────────────

test('PC moved, inferred cable: Sync moves it to the outlet behind the new port', async () => {
  const r = await sync(conA(dedotto('c1', 'wa1-1', 'pcA-1'), { table: fdb(su('Gi1/2', PA)) }));
  assert.deepEqual(r.a, ['wa2-1 MAC-WALLPORT']);
  assert.equal(r.links.length, 5, 'the four hand-drawn runs plus one cable for the PC');
});

test('PC moved, inferred cable straight to the old switch port: it goes to the outlet too', async () => {
  const r = await sync({ nodes: [...NODES, A], links: [...RUNS.slice(2), dedotto('c1', 'sw1-1', 'pcA-1', 'MAC')],
    table: fdb(su('Gi1/2', PA)) });
  assert.deepEqual(r.a, ['wa2-1 MAC-WALLPORT']);
});

test('PC moved, hand-drawn cable: it is not touched', async () => {
  const r = await sync(conA(mano('c1', 'wa1-1', 'pcA-1'), { table: fdb(su('Gi1/2', PA)) }));
  assert.deepEqual(r.a, ['wa1-1 manual']);
  assert.equal(r.links.length, 5);
});

test('the MAC candidate proposed by the server (switch port ↔ PC) is taken to the outlet as well', async () => {
  const r = await sync(conA(dedotto('c1', 'wa1-1', 'pcA-1'), { table: fdb(su('Gi1/2', PA)),
    suggested: [{ src: 'sw1-2', dst: 'pcA-1', confidence: 0.85, protocol: 'MAC' }] }));
  assert.deepEqual(r.a, ['wa2-1 MAC-WALLPORT']);
});

// ── The outlet is already taken ─────────────────────────────────────────────

const dueA_B = (cavoA, cavoB, table) => ({ nodes: [...NODES, A, B], links: [...RUNS, cavoA, cavoB], table });

test('two PCs swap outlets (both inferred): both cables follow', async () => {
  const r = await sync(dueA_B(dedotto('c1', 'wa1-1', 'pcA-1'), dedotto('c2', 'wa2-1', 'pcB-1'),
    fdb(su('Gi1/2', PA), su('Gi1/1', PB))));
  assert.deepEqual(r.a, ['wa2-1 MAC-WALLPORT']);
  assert.deepEqual(r.b, ['wa1-1 MAC-WALLPORT']);
  assert.equal(r.links.length, 6);
});

test('outlet taken by a hand-drawn cable: nothing is created, neither there nor on the switch port', async () => {
  const r = await sync(dueA_B(dedotto('c1', 'wa1-1', 'pcA-1'), mano('c2', 'wa2-1', 'pcB-1'), fdb(su('Gi1/2', PA))));
  assert.deepEqual(r.b, ['wa2-1 manual']);
  assert.deepEqual(r.a, ['wa1-1 MAC-WALLPORT']);
  assert.equal(r.links.length, 6);
  assert.deepEqual(r.reasons, { 'manual-link': 1, 'outlet-occupied': 1 });
});

test('outlet taken by the inferred cable of a PC that is not in any table: it stays (no evidence it left)', async () => {
  const r = await sync(dueA_B(dedotto('c1', 'wa1-1', 'pcA-1'), dedotto('c2', 'wa2-1', 'pcB-1'), fdb(su('Gi1/2', PA))));
  assert.deepEqual(r.b, ['wa2-1 MAC-WALLPORT']);
  assert.deepEqual(r.a, ['wa1-1 MAC-WALLPORT']);
  assert.deepEqual(r.reasons, { 'outlet-occupied': 1, 'mac-not-in-fdb': 1 });
});

// Two documented devices seen on the same port cannot both be in one outlet, and the tables do not say which one is.
test('two uncabled PCs behind one outlet: neither is drawn', async () => {
  const r = await sync({ nodes: [...NODES, A, B], links: RUNS, table: fdb(su('Gi1/2', PA, PB)) });
  assert.deepEqual(r.a, []);
  assert.deepEqual(r.b, []);
  assert.deepEqual(r.reasons, { 'outlet-occupied': 2 });
});

test('a phone and the PC behind it: the outlet goes to the phone, in either order', async () => {
  const phone = { ...B, type: 'voip' };
  for (const nodes of [[...NODES, A, phone], [...NODES, phone, A]]) {
    const r = await sync({ nodes, links: RUNS, table: fdb(su('Gi1/2', PA, PB)) });
    assert.deepEqual(r.b, ['wa2-1 MAC-WALLPORT']);
    assert.deepEqual(r.a, [], 'the PC is behind the phone, not in the outlet');
  }
});

// An outlet run makes the port «not transit» for ENDPOINT cables only.
test('a documented server seen behind an outlet port gets no second cable on the switch port', async () => {
  const srv = { id: 'srv', type: 'server', name: 'SRV', ports: 4 };
  const ports = { ...PORTS, 'srv-1': { mac: mac('c1', 1) } };
  const r = await sync({ nodes: [...NODES, srv], ports, links: RUNS, table: fdb(su('Gi1/2', mac('c1', 1))) });
  assert.equal(r.links.length, RUNS.length);
});

test('a VoIP phone that moves keeps ONE cable to an outlet, and the PC behind it stays on it', async () => {
  const phone = { ...B, type: 'voip' };
  const r = await sync({ nodes: [...NODES, A, phone],
    links: [...RUNS, dedotto('c1', 'wa1-1', 'pcB-1'), mano('c2', 'pcB-1', 'pcA-1')], table: fdb(su('Gi1/2', PB)) });
  assert.deepEqual(r.b, ['pcA-1 manual', 'wa2-1 MAC-WALLPORT']);
});

// ── What is still transit ───────────────────────────────────────────────────

test('trunk, uplink, LAG, a trunk cable along the run and an active device behind the outlet stay transit', async () => {
  const switchDietro = { id: 'sw9', type: 'switch', name: 'SW9', ports: 8 };
  const port = (extra) => ({ ...PORTS, 'sw1-2': { ...PORTS['sw1-2'], ...extra } });
  const casi = [
    ['trunk port', { ports: port({ isTrunk: true }) }],
    ['rack uplink', { ports: port({ sharedSegmentRole: 'rackuplink' }) }],
    ['LAG member', { ports: port({ lagGroup: 'snmp-lag-sw1-1' }) }],
    ['trunk cable between panel and outlet', { links: RUNS.map((l) => (l.id === 'r4' ? { ...l, mode: 'trunk' } : l)) }],
    ['switch behind the outlet', { nodes: [...NODES, A, switchDietro], links: [...RUNS, mano('r5', 'wa2-1', 'sw9-1')] }],
    ['panel port with no outlet behind it', { links: RUNS.filter((l) => l.id !== 'r4') }],
    ['switch behind the panel', { nodes: [...NODES, A, switchDietro], links: [...RUNS.filter((l) => l.id !== 'r4'), mano('r5', 'pp-2', 'sw9-1')] }],
  ];
  for (const [nome, extra] of casi) {
    const r = await sync({ nodes: [...NODES, A], links: RUNS, table: fdb(su('Gi1/2', PA)), ...extra });
    assert.deepEqual(r.a, [], `${nome}: no cable`);
    assert.equal(r.reasons['port-trunk'], 1, nome);
  }
});

test('more than four MACs behind the outlet: port-uplink, no cable', async () => {
  const r = await sync(conA(null, { table: fdb(su('Gi1/2', PA, ...[1, 2, 3, 4].map((n) => mac('d1', n)))) }));
  assert.deepEqual(r.a, []);
  assert.deepEqual(r.reasons, { 'port-uplink': 1 });
});

// ── The «link automatically» button (`_autoLinkEndpoint`) ───────────────────

const bottone = async (cavoA, table) => {
  const ctx = await carica(conA(cavoA, {}));
  run(ctx, `_topoFdbCache.sw1 = ${JSON.stringify(table)};`);
  const r = JSON.parse(run(ctx, `JSON.stringify(_autoLinkEndpoint('pcA'))`));
  return { r, a: cavi(ctx, 'pcA-1') };
};

test('button, PC not moved: the cable stays on its outlet', async () => {
  const { r, a } = await bottone(dedotto('c1', 'wa1-1', 'pcA-1'), fdb(su('Gi1/1', PA)));
  assert.equal(r.ok, true);
  assert.deepEqual(a, ['wa1-1 MAC-WALLPORT'], 'not moved onto the switch port');
});

test('button, PC moved: the cable goes to the new outlet', async () => {
  const { r, a } = await bottone(dedotto('c1', 'wa1-1', 'pcA-1'), fdb(su('Gi1/2', PA)));
  assert.equal(r.ok, true);
  assert.deepEqual(a, ['wa2-1 MAC-WALLPORT']);
});

test('button, outlet taken: it says so and draws nothing', async () => {
  const ctx = await carica(dueA_B(dedotto('c1', 'wa1-1', 'pcA-1'), mano('c2', 'wa2-1', 'pcB-1'), {}));
  run(ctx, `_topoFdbCache.sw1 = ${JSON.stringify(fdb(su('Gi1/2', PA)))};`);
  const r = JSON.parse(run(ctx, `JSON.stringify(_autoLinkEndpoint('pcA'))`));
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'outlet-occupied');
  assert.deepEqual(cavi(ctx, 'pcA-1'), ['wa1-1 MAC-WALLPORT']);
});

// ── The pure walk ───────────────────────────────────────────────────────────

test('outletBehind: follows passive elements to the one outlet, gives up on anything else', () => {
  const nodi = { s: 'switch', p: 'patchpanel', q: 'patchpanel', w: 'wallport', v: 'wallport', e: 'pc', m: 'mediaconv' };
  const cammino = (links) => outletBehind('s-1', {
    linksOf: (pid) => links.filter((l) => l.src === pid || l.dst === pid),
    adjacent: (l, pid) => [l.src === pid ? l.dst : l.src],
    nodeOf: (pid) => ({ type: nodi[pid.split('-')[0]] }),
    isOutlet: (n) => n.type === 'wallport',
    isPassThrough: (n) => n.type === 'wallport' || n.type === 'patchpanel',
    isLeaf: (n) => n.type === 'pc',
  });
  const L = (src, dst, extra) => ({ src, dst, ...extra });
  assert.equal(cammino([L('s-1', 'w-1')]), 'w-1');
  assert.equal(cammino([L('s-1', 'p-1'), L('p-1', 'q-1'), L('q-1', 'w-1'), L('w-1', 'e-1')]), 'w-1');
  assert.equal(cammino([L('s-1', 'e-1')]), '', 'no outlet');
  assert.equal(cammino([L('s-1', 'p-1')]), '', 'the run stops at the panel');
  assert.equal(cammino([L('s-1', 'p-1'), L('p-1', 'w-1'), L('p-1', 'v-1')]), '', 'two outlets: ambiguous');
  assert.equal(cammino([L('s-1', 'm-1')]), '', 'a media converter does not carry the walk');
  assert.equal(cammino([L('s-1', 'w-1'), L('w-1', 's-2')]), '', 'an active device behind the outlet');
  assert.equal(cammino([L('s-1', 'w-1', { mode: 'trunk' })]), '', 'a trunk cable');
});

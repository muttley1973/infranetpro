'use strict';
// ============================================================
// UN APPARATO, PIU' INDIRIZZI — riconosciuto anche da quello che non e' il principale
// ============================================================
// Il caso vero (lab, 17/12/2026): il core ha un indirizzo per VLAN. Visto da un altro di quelli, l'import
// lo trattava come un apparato nuovo, o gli spostava l'indirizzo principale a ogni scansione. Ora il nodo
// ricorda i suoi indirizzi (`ownIps`) e il motore SNMP (`snmpEngine`).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');
let APP;
test('load app (discovery-own-addresses)', () => { APP = loadApp(ROOT); assert.ok(APP.ctx); });

const CORE = () => ({ id:'sw1', type:'switch', name:'SW-CORE', ip:'10.10.10.1', integration:{ host:'10.10.10.1' },
  ownIps:['10.10.10.1','10.10.20.1','10.10.30.1'] });
const now = () => Math.round(Date.now() / 1000);

const setState = (nodes) => run(APP.ctx, `window.state = { ports: {}, nodes: ${JSON.stringify(nodes)} };
window._discResults = []; _discInvalidateExistingIndexes();`);
const find = (row) => JSON.parse(run(APP.ctx, `(() => {
  const r = _discFindExistingDevice(${JSON.stringify(row)}, _discBuildExistingIndexes());
  return JSON.stringify({ node: r.node ? r.node.id : null, matchedBy: r.matchedBy || '' });
})()`));
// il giro dell'import su un nodo gia' documentato: si trova, si aggiorna, si ricorda
const importRow = (row) => JSON.parse(run(APP.ctx, `(() => {
  const row = ${JSON.stringify(row)};
  const idx = _discBuildExistingIndexes();
  const m = _discFindExistingDevice(row, idx);
  _discTouchNodeIdentity(m.node, row, m.matchedBy, idx);
  _discRememberAddresses(m.node, row, m.matchedBy);
  return JSON.stringify(m.node);
})()`));

test('an address the node remembers as its own finds it', () => {
  setState([CORE()]);
  assert.deepEqual(find({ ip:'10.10.20.1' }), { node:'sw1', matchedBy:'own-ip' });
});

test('a row whose IP table holds the node main address is that node, even without memory', () => {
  const n = CORE(); delete n.ownIps; setState([n]);
  assert.deepEqual(find({ ip:'10.10.99.1', snmpReachable:true, ownIps:['10.10.99.1','10.10.10.1'] }), { node:'sw1', matchedBy:'own-ip' });
});

test('an address two nodes claim identifies neither', () => {
  setState([CORE(), { id:'sw2', type:'switch', name:'SW-2', ip:'10.10.40.1', ownIps:['10.10.40.1','10.10.20.1'] }]);
  assert.equal(find({ ip:'10.10.20.1' }).node, null);
});

test('a different serial, or a silent row with a stranger MAC, is not that node', () => {
  setState([Object.assign(CORE(), { serialNumber:'AAA', mac:'AA:BB:CC:00:00:01' })]);
  assert.equal(find({ ip:'10.10.20.1', snmpReachable:true, serialNumber:'BBB' }).node, null);
  assert.equal(find({ ip:'10.10.20.1', mac:'AA:BB:CC:00:00:99' }).node, null);
});

test('seen from another of its addresses: the main one stays, nothing is called a move', () => {
  setState([CORE()]);
  const n = importRow({ ip:'10.10.20.1' });
  assert.equal(n.ip, '10.10.10.1');
  assert.equal(n.integration.host, '10.10.10.1');
  assert.equal(n.currentIp, '10.10.10.1');
  assert.ok(!n.previousIps);
  assert.deepEqual(n.ownIps, ['10.10.10.1','10.10.20.1','10.10.30.1']);
});

test('a table read from the device replaces the memory; an address that left it is a real move', () => {
  setState([CORE()]);
  const n = importRow({ ip:'10.10.10.1', snmpReachable:true, ownIps:['10.10.10.1','10.10.30.1'] });
  assert.deepEqual(n.ownIps, ['10.10.10.1','10.10.30.1']);
});

test('folded rows are remembered; loopback and link-local never are', () => {
  setState([{ id:'sw1', type:'switch', name:'SW-CORE', ip:'10.10.10.1' }]);
  const n = importRow({ ip:'10.10.10.1', _foldedRows:[{ ip:'10.10.20.1', ownIps:['127.0.0.1','169.254.1.1'] }] });
  assert.deepEqual(n.ownIps, ['10.10.10.1','10.10.20.1']);
});

test('the SNMP engine finds the node from an address never seen before, and keeps its main one', () => {
  setState([{ id:'sw1', type:'switch', name:'SW-CORE', ip:'10.10.10.1', snmpEngine:{ id:'80001f8880aa', boots:55, bootAt:1000000, seenAt:now() } }]);
  const row = { ip:'10.10.20.1', snmpReachable:true, engineId:'80001f8880aa', engineBoots:55, engineBootAt:1000004 };
  assert.deepEqual(find(row), { node:'sw1', matchedBy:'engine-id' });
  const n = importRow(row);
  assert.equal(n.ip, '10.10.10.1');
  assert.deepEqual(n.ownIps, ['10.10.10.1','10.10.20.1']);
});

test('the engine finds nothing after a restart (other boot count) or with two candidates', () => {
  const eng = { id:'80001f8880aa', boots:55, bootAt:1000000, seenAt:now() };
  const row = { ip:'10.10.20.1', engineId:'80001f8880aa', engineBoots:56, engineBootAt:2000000 };
  setState([{ id:'sw1', type:'switch', name:'a', ip:'10.0.0.1', snmpEngine:eng }]);
  assert.equal(find(row).node, null);
  setState([{ id:'sw1', type:'switch', name:'a', ip:'10.0.0.1', snmpEngine:eng }, { id:'sw2', type:'switch', name:'b', ip:'10.0.0.2', snmpEngine:eng }]);
  assert.equal(find(Object.assign(row, { engineBoots:55, engineBootAt:1000000 })).node, null);
});

// ── «Sono lo stesso apparato» e «Dividi» ──
const merge = (rows) => JSON.parse(run(APP.ctx, `(() => {
  window._discResults = ${JSON.stringify(rows)};
  window._discSelMap = {};
  _discMergeRows(window._discResults.slice(), window._discResults[0]);
  return JSON.stringify(window._discResults);
})()`));

test('by hand: the chosen rows become one, and the choice is remembered apart from readings', () => {
  setState([{ id:'fw', type:'firewall', name:'FGT', ip:'10.0.0.1' }]);
  const rows = merge([{ ip:'10.0.0.1' }, { ip:'10.0.1.1', mac:'AA:BB:CC:00:00:07' }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]._mergeKey, 'manual');
  const n = importRow(rows[0]);
  assert.deepEqual(n.ownIpsDeclared, ['10.0.0.1','10.0.1.1']);
  // una lettura successiva che non nomina l'indirizzo non toglie la scelta
  setState([n]);
  const after = importRow({ ip:'10.0.0.1', snmpReachable:true, ownIps:['10.0.0.1','10.0.2.1'] });
  assert.deepEqual(after.ownIpsDeclared, ['10.0.0.1','10.0.1.1']);
  setState([after]);
  // vale anche per una riga muta con un MAC che il nodo non conosce
  assert.deepEqual(find({ ip:'10.0.1.1', mac:'AA:BB:CC:00:00:07' }), { node:'fw', matchedBy:'own-ip' });
});

test('split rows are not joined again by remembered addresses or engine', () => {
  setState([CORE()]);
  assert.equal(find({ ip:'10.10.20.1', _apart:true }).node, null);
});

// ── Indirizzi delle porte e nome (difetti trovati sul lab il 17/12/2026) ──
const setPorts = (nodes, ports) => run(APP.ctx, `window.state = { ports: ${JSON.stringify(ports)}, nodes: ${JSON.stringify(nodes)}, links: [] };
window._discResults = []; _invalidateIdx(); _discInvalidateExistingIndexes();`);
const FW = () => ({ id:'fw1', type:'firewall', name:'pfSense.lab', hostname:'pfSense.lab', ip:'10.10.40.1' });
const PORTS = { 'fw1-1': { ip:'10.10.99.40' }, 'fw1-2': { ip:'10.10.40.1' } };

test('an address the Sync read on a port finds the device: no duplicate', () => {
  setPorts([FW()], PORTS);
  assert.deepEqual(find({ ip:'10.10.99.40' }), { node:'fw1', matchedBy:'own-ip' });
  const n = importRow({ ip:'10.10.99.40' });
  assert.equal(n.ip, '10.10.40.1', 'the main address stays');
  assert.ok(!n.previousIps);
});

test('loopback on a port identifies nobody, and an address on two devices neither', () => {
  setPorts([FW(), { id:'fw2', type:'firewall', name:'b', ip:'10.0.0.2' }], { 'fw1-1': { ip:'127.0.0.1' }, 'fw1-2': { ip:'10.9.9.9' }, 'fw2-1': { ip:'10.9.9.9' } });
  assert.equal(find({ ip:'127.0.0.1' }).node, null);
  assert.equal(find({ ip:'10.9.9.9' }).node, null);
});

const named = (before, row, opts) => JSON.parse(run(APP.ctx, `JSON.stringify(_discImportedName(${JSON.stringify(before)}, ${JSON.stringify(row)}, ${JSON.stringify(opts || {})}))`));

test('a read without a hostname never turns a real name into an address', () => {
  assert.equal(named({ name:'pfSense.lab', hostname:'pfSense.lab', ip:'10.10.40.1' }, { ip:'10.10.40.1' }), 'pfSense.lab');
  assert.equal(named({ name:'pfSense.lab', hostname:'pfSense.lab', ip:'10.10.40.1' }, { ip:'10.10.99.40' }), 'pfSense.lab');
});

test('an automatic name still gets something better, a hand-written one stays', () => {
  assert.equal(named({ name:'10.0.0.5', ip:'10.0.0.5' }, { ip:'10.0.0.5', hostname:'nas' }), 'nas');
  assert.equal(named({ name:'10.0.0.5', ip:'10.0.0.5' }, { ip:'10.0.0.9' }), '10.0.0.9');
  assert.equal(named({ name:'old-host', hostname:'old-host', ip:'10.0.0.5' }, { ip:'10.0.0.5', hostname:'new-host' }), 'new-host');
  assert.equal(named({ name:'Core', nameManual:true, ip:'10.0.0.5' }, { ip:'10.0.0.5', hostname:'x' }), 'Core');
});

test('rows folded together that still include the main address: it has not moved', () => {
  setPorts([{ id:'sw1', type:'switch', name:'SW-CORE', ip:'10.10.99.1' }], {});
  const n = importRow({ ip:'10.10.10.1', _foldedRows:[{ ip:'10.10.99.1' }, { ip:'10.10.20.1' }] });
  assert.equal(n.ip, '10.10.99.1');
  assert.ok(!n.previousIps);
});

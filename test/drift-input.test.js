'use strict';
// ============================================================
// Gli INGRESSI della Verifica (lib/drift-input.js): come si passa dallo stato del progetto ai due «fotogrammi» che `buildDriftReport` confronta
// ============================================================
// Prima stavano dentro src/app-drift.js (`_driftBuildDocSnapshot`, `_driftBuildSnmpSnapshot`) e leggevano lo stato globale della pagina e
// le cache della Sync (`store._topo*`). Ora la costruzione sta in lib/ e riceve tutto da fuori: il browser le da' le sue cache, il server
// quelle del giro che sta facendo (o vuote). Questi test fissano le regole che il codice di pagina applicava in silenzio.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const di = require('../lib/drift-input');
const { buildDocSnapshot, buildSnmpSnapshot } = require('../lib/drift-snapshot');
const { buildDriftReport } = require('../lib/drift-report');
const { prefixesOf } = require('../lib/ipam-model');
const { isPassiveNoIpType } = require('../lib/type-catalog');
const mac = require('../lib/mac-class');

const deps = { buildDocSnapshot, buildSnmpSnapshot, prefixesOf, isPassiveNoIpType };
const helpers = {
  portLabel: pid => 'P:' + pid, nodeLabel: n => n.name || n.id, cableLabel: l => l.label || l.id, normMac: m => String(m || '').toLowerCase(),
  isVirtualMac: mac.isVirtualMac, isRandomizedMac: mac.isRandomizedMac, isLeaseStale: () => false, countMacsPerPort: mac.countMacsPerPort,
  fdbSeenLabel: (sw, i) => 'seen ' + sw + (i ? ' ' + i : ''), leaseSeenLabel: ip => 'lease ' + ip,
};

const state = () => ({
  nodes: [
    { id: 'sw1', type: 'switch', name: 'SW-1', ip: '10.0.0.2', mac: 'AA:BB:CC:00:00:01', integration: { driver: 'snmp-v2c', host: '10.0.0.2' } },
    { id: 'pc1', type: 'pc', name: 'PC-1', ip: '10.0.0.50', mac: 'AA:BB:CC:00:00:50' },
    { id: 'wp1', type: 'wallport', name: 'WP-1', mac: 'AA:BB:CC:00:00:99' },
  ],
  links: [{ id: 'l1', src: 'sw1-1', dst: 'pc1-1' }],
  ports: { 'sw1-1': { status: 'active', ifName: 'Gi1/0/1' }, 'pc1-1': {} },
  ipam: { prefixes: [{ cidr: '10.0.0.0/24' }] },
});

test('docInput: e\' buildDocSnapshot con gli stessi ingressi di sempre, e un passivo SENZA IP (la presa) non entra tra i MAC da verificare', () => {
  const s = state();
  const viaLib = di.docInput(s, deps, helpers);
  const diretto = buildDocSnapshot({ nodes: s.nodes, links: s.links, ports: s.ports, prefixes: prefixesOf(s), portLabel: helpers.portLabel,
    nodeLabel: helpers.nodeLabel, cableLabel: helpers.cableLabel, normMac: helpers.normMac, isPassiveNoIp: n => isPassiveNoIpType(n.type) });
  assert.deepEqual(viaLib, diretto);
  assert.ok(!viaLib.macs.some(m => m.nodeId === 'wp1'), 'la presa a muro non ha un MAC suo');
  assert.ok(viaLib.macs.some(m => m.nodeId === 'pc1'));
});

test('snmpInput: ARP e ND dei router si appiattiscono MAC→IP, vince il PRIMO (first-wins); mancanti = vuoti', () => {
  const s = state();
  const doc = di.docInput(s, deps, helpers);
  const flat = di.flattenFirstWins({ r1: { 'aa:aa': '10.0.0.1', 'bb:bb': '10.0.0.2' }, r2: { 'aa:aa': '10.9.9.9', 'cc:cc': '10.0.0.3' }, r3: null });
  assert.deepEqual(flat, { 'aa:aa': '10.0.0.1', 'bb:bb': '10.0.0.2', 'cc:cc': '10.0.0.3' });
  assert.deepEqual(di.flattenFirstWins(undefined), {});
  const snap = di.snmpInput(s, doc, {}, deps, helpers);
  assert.ok(snap && typeof snap === 'object');
});

test('snmpInput senza nessuna lettura NON e\' una prova di allineamento: con sweep a null il report non dichiara assente nessuno', () => {
  const s = state();
  const doc = di.docInput(s, deps, helpers);
  const snap = di.snmpInput(s, doc, { reachable: null, arpTable: null }, deps, helpers);
  const rep = buildDriftReport(snap, doc, s.driftIgnores || [], di.reportOptions(s, 3));
  assert.equal(rep.counts.macOrphan, 0, 'senza osservabilita\' nessuno e\' «assente»');
});

test('snmpInput: con uno sweep che vede il PC a un altro IP, il report dice «IP cambiato» (cio\' che la versione Presenza propone)', () => {
  const s = state();
  const doc = di.docInput(s, deps, helpers);
  const sweep = { reachable: { '10.0.0.2': { alive: true, via: 'ping' } }, arpTable: { '10.0.0.77': 'AA:BB:CC:00:00:50' } };
  const snap = di.snmpInput(s, doc, sweep, deps, helpers);
  const rep = buildDriftReport(snap, doc, [], di.reportOptions(s, 3));
  assert.equal(rep.counts.ipChanged, 1);
  assert.equal(rep.ipChanged[0].oldIp, '10.0.0.50');
  assert.equal(rep.ipChanged[0].newIp, '10.0.0.77');
  assert.equal(rep.ipChanged[0].nodeId, 'pc1');
});

test('reportOptions: soglie e VLAN dallo stato; il tetto «uplink/hub» e\' 5 MAC; lo stato manca = vuoti, non errori', () => {
  assert.deepEqual(di.reportOptions({ guestVlans: [30], mgmtVlans: [99] }, 3), { downStreakN: 3, guestVlans: [30], mgmtVlans: [99], endpointPortThreshold: 5 });
  assert.deepEqual(di.reportOptions({}, 4), { downStreakN: 4, guestVlans: [], mgmtVlans: [], endpointPortThreshold: 5 });
});

test('src/app-drift.js non costruisce piu\' gli ingressi a mano: usa lib/drift-input.js', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-drift.js'), 'utf8');
  assert.ok(/from '\.\.\/lib\/drift-input\.js'/.test(src), 'importa i costruttori');
  assert.ok(!/const snmpArp = \{\};/.test(src), 'l\'appiattimento ARP non e\' piu\' scritto qui');
  assert.ok(!/isPassiveNoIp: n => \{ const def = TYPES/.test(src), 'la regola dei passivi senza IP e\' nel catalogo');
});

test('snmpInput passa a buildSnmpSnapshot cio\' che il browser passava: lease, «rilasciato», firme note, cavi rifiutati, ARP/ND appiattiti', () => {
  const s = Object.assign(state(), { leaseReleasedHint: true, rejectedAutoLinks: ['x|y'] });
  const doc = di.docInput(s, deps, helpers);
  let got = null;
  const spy = { ...deps, buildSnmpSnapshot: (m) => { got = m; return {}; } };
  di.snmpInput(s, doc, { fdb: { sw1: { m: 1 } }, vlanCache: { sw1: {} }, arpCache: { r: { 'aa:aa': '1.1.1.1' } }, ndCache: { r: { 'bb:bb': 'fe80::1' } }, leases: [{ ip: '1.1.1.9' }], reachable: { a: 1 }, arpTable: { b: 2 } }, spy, helpers);
  assert.equal(got.leaseReleasedHint, true);
  assert.deepEqual(got.rejectedAutoLinks, ['x|y']);
  assert.deepEqual(got.knownSigs, doc.deviceSigs);
  assert.deepEqual(got.docPorts, doc.ports);
  assert.deepEqual(got.snmpArp, { 'aa:aa': '1.1.1.1' });
  assert.deepEqual(got.snmpNd, { 'bb:bb': 'fe80::1' });
  assert.deepEqual(got.leases, [{ ip: '1.1.1.9' }]);
  assert.deepEqual(got.reachable, { a: 1 });
  assert.deepEqual(got.arpTable, { b: 2 });
  const vuoto = (di.snmpInput(Object.assign(state()), doc, undefined, { ...deps, buildSnmpSnapshot: (m) => { got = m; return {}; } }, helpers), got);
  assert.equal(vuoto.leaseReleasedHint, false, 'di default NON si annota «rilasciato»');
  assert.deepEqual(vuoto.fdb, {}); assert.deepEqual(vuoto.leases, []); assert.equal(vuoto.reachable, undefined);
});

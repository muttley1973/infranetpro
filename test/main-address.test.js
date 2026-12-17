// Un apparato che risponde con più indirizzi: quale gli si dà (lib/host-merge.js, `_pickPrimary`).
const test = require('node:test');
const assert = require('node:assert/strict');
const { foldScanRows } = require('../lib/host-merge.js');
const { segmentKey } = require('../lib/cidr.js');

const row = (ip, ownIps, extra) => Object.assign({ ip, snmpReachable: true, ownIps }, extra);
const CORE = ['10.99.0.2', '10.10.10.1', '10.10.99.1'];
const scan = () => [
  row('10.99.0.2', CORE), row('10.10.10.1', CORE), row('10.10.99.1', CORE),
  row('10.99.0.1', ['10.99.0.1']), row('10.10.99.11', ['10.10.99.11']), row('10.10.99.13', ['10.10.99.13']),
];
const pref = (extra) => Object.assign({ segmentOf: (ip) => segmentKey(ip, []) }, extra);
const mainOf = (opts) => foldScanRows(scan(), opts).rows.find((r) => r._foldedRows).ip;

test('senza preferenze resta il primo, come prima', () => {
  assert.equal(mainOf(), '10.99.0.2');
});

test('la rete dove stanno più altri apparati: la gestione di fatto', () => {
  assert.equal(mainOf(pref()), '10.10.99.1');
});

test('la VLAN di gestione dichiarata batte il conteggio', () => {
  assert.equal(mainOf(pref({ isMgmt: (ip) => ip === '10.10.10.1' })), '10.10.10.1');
});

test('un punto-punto dichiarato va in fondo', () => {
  const rows = [row('10.0.0.1', ['10.0.0.1', '10.0.5.1']), row('10.0.5.1', ['10.0.0.1', '10.0.5.1']), row('10.0.0.2', ['10.0.0.2'])];
  const out = foldScanRows(rows, pref({ isPointToPoint: (ip) => ip.startsWith('10.0.0.') })).rows;
  assert.equal(out.find((r) => r._foldedRows).ip, '10.0.5.1');
});

test('una NIC muta non diventa mai il capofila', () => {
  const rows = [row('10.0.0.1', ['10.0.0.1', '10.10.99.9']), row('10.10.99.9', [], { snmpReachable: false }), row('10.10.99.11', ['10.10.99.11'])];
  assert.equal(foldScanRows(rows, pref()).rows.find((r) => r._foldedRows).ip, '10.0.0.1');
});

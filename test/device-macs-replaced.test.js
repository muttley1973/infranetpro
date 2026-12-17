// Un apparato senza matricola sostituito: nessun MAC di porta torna (lib/identity-reconcile.js → drift-snapshot → drift-report).
const test = require('node:test');
const assert = require('node:assert/strict');
const { deviceMacs, noteDeviceMacs, acceptDeviceMacs } = require('../lib/identity-reconcile.js');
const { buildSnmpSnapshot } = require('../lib/drift-snapshot.js');
const { buildDriftReport } = require('../lib/drift-report.js');

const OLD = ['aa:bb:cc:00:10:00', 'aa:bb:cc:00:10:10', 'aa:bb:cc:00:10:20'];
const NEW = ['aa:bb:cc:00:90:00', 'aa:bb:cc:00:90:10'];

test('deviceMacs: una forma sola; fuori zero, multicast, VRRP e doppioni', () => {
  assert.deepEqual(deviceMacs(['AA-BB-CC-00-10-00', 'aabb.cc00.1000', '00:00:00:00:00:00', '01:00:5e:00:00:01', '00:00:5e:00:01:0a', 'ff:ff:ff:ff:ff:ff', '', null]), ['aa:bb:cc:00:10:00']);
});

test('nessun indirizzo torna: si segna, e gli indirizzi noti restano quelli di prima', () => {
  const n = { id: 'n1' };
  noteDeviceMacs(n, { before: OLD, read: NEW, name: 'SW-ACC3', wasName: 'vEOS' });
  assert.deepEqual(n.ifMacs, OLD);
  assert.deepEqual(n.otherMacs, { macs: NEW, name: 'SW-ACC3', wasName: 'vEOS' });
  // seconda lettura uguale: il nome di prima non si perde anche se node.hostname è già quello nuovo
  noteDeviceMacs(n, { before: NEW, read: NEW, name: 'SW-ACC3', wasName: 'SW-ACC3' });
  assert.equal(n.otherMacs.wasName, 'vEOS');
});

test('uno che torna basta; con un solo indirizzo noto non si giudica; una lettura vuota non contraddice', () => {
  const a = { id: 'a' };
  noteDeviceMacs(a, { before: OLD, read: [OLD[2], ...NEW] });
  assert.equal(a.otherMacs, undefined);
  assert.deepEqual(a.ifMacs, [OLD[2], ...NEW]);
  const b = { id: 'b' };
  noteDeviceMacs(b, { before: [OLD[0]], read: NEW });
  assert.equal(b.otherMacs, undefined);
  const c = { id: 'c', ifMacs: OLD };
  noteDeviceMacs(c, { read: [] });
  assert.deepEqual(c.ifMacs, OLD);
});

test('il compagno HA che risponde al suo posto non è una sostituzione', () => {
  const n = { id: 'n1' };
  noteDeviceMacs(n, { before: OLD, read: NEW, partner: NEW });
  assert.equal(n.otherMacs, undefined);
});

test('tornato quello di prima, il segno se ne va; «è stato sostituito» adotta i nuovi', () => {
  const n = { id: 'n1' };
  noteDeviceMacs(n, { before: OLD, read: NEW });
  noteDeviceMacs(n, { read: OLD });
  assert.equal(n.otherMacs, undefined);
  noteDeviceMacs(n, { read: NEW });
  acceptDeviceMacs(n);
  assert.deepEqual(n.ifMacs, NEW);
  assert.equal(n.otherMacs, undefined);
});

test('Verifica: una riga «apparato sostituito» anche senza matricola, e «ignora» vale finché è lo stesso', () => {
  const n = { id: 'n1', name: 'SW-ACC3', snmpStatus: 'ok' };
  noteDeviceMacs(n, { before: OLD, read: NEW, name: 'SW-ACC3', wasName: 'vEOS' });
  const snap = buildSnmpSnapshot({ nodes: [n], docPorts: {}, ports: {} });
  const rep = buildDriftReport(snap, { identities: [], ports: {} }, []);
  assert.equal(rep.counts.identityDrift, 1);
  const row = rep.identityDrift[0];
  assert.equal(row.identity, true);
  assert.deepEqual(row.diffs.map((d) => [d.field, d.doc, d.real]), [['portMacs', 'aa:bb:cc:00:10:00 (+2)', 'aa:bb:cc:00:90:00 (+1)'], ['sysName', 'vEOS', 'SW-ACC3']]);
  assert.equal(row.patch.portMacs, true);
  assert.equal(buildDriftReport(snap, { identities: [], ports: {} }, [row.key]).counts.identityDrift, 0);
});

test('un apparato muto non viene accusato', () => {
  const n = { id: 'n1', snmpStatus: 'error', ifMacs: OLD, otherMacs: { macs: NEW } };
  assert.equal(buildSnmpSnapshot({ nodes: [n], docPorts: {}, ports: {} }).otherDevice, undefined);
});

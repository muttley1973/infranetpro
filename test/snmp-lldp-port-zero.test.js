'use strict';
// Some agents index lldpRemTable with local port 0, which does not exist (lldpPortNum starts at 1).
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractNeighbors, N_OID } = require('../drivers/snmp.js')._internals;

const B = s => Buffer.from(s, 'utf8');
const read = ports => {
  const vbs = { [`${N_OID.sysName}.0`]: B('R1'), [`${N_OID.lldpRemSysName}.0.0.1`]: B('SW1') };
  ports.forEach((name, i) => { vbs[`${N_OID.lldpLocPortDesc}.${i + 1}`] = B(name); });
  return extractNeighbors(vbs).neighbors[0].localPort;
};

test('local port 0 with a single announced port: that port', () => {
  assert.equal(read(['ether1']), 'ether1');
});

test('local port 0 with several announced ports, or none: nothing is chosen', () => {
  assert.equal(read(['ether1', 'ether2']), 'port0');
  assert.equal(read([]), 'port0');
});

// ── «L'UNICA porta» e' una questione di quante porte LOCALI l'apparato annuncia, non di quante hanno un nome ─────────────────────
// Il ripiego contava le voci con un nome: con due porte annunciate e una senza nome (per esempio col solo MAC come identificatore)
// ne contava UNA, e il vicino finiva sulla porta con il nome — che poteva essere quella sbagliata.
const readWith = (descs, ids) => {
  const vbs = { [`${N_OID.sysName}.0`]: B('R1'), [`${N_OID.lldpRemSysName}.0.0.1`]: B('SW1') };
  descs.forEach((name, i) => { if (name) vbs[`${N_OID.lldpLocPortDesc}.${i + 1}`] = B(name); });
  for (const [num, sub, val] of ids) { vbs[`${N_OID.lldpLocPortId}.${num}`] = val; vbs[`${N_OID.lldpLocPortIdSubtype}.${num}`] = sub; }
  return extractNeighbors(vbs).neighbors[0].localPort;
};

test('local port 0, two ports announced and only one with a name: nothing is chosen (the unnamed one could be the source)', () => {
  assert.equal(readWith(['ether1'], [[2, 3, Buffer.from('aabbccddeeff', 'hex')]]), 'port0');
});

test('local port 0, ONE announced port that has no description but a name-type identifier: that name', () => {
  assert.equal(readWith([], [[1, 5, B('Management1')]]), 'Management1');
});

test('local port 0, one announced port with no usable name at all: nothing is invented', () => {
  assert.equal(readWith([], [[1, 3, Buffer.from('aabbccddeeff', 'hex')]]), 'port0');
});

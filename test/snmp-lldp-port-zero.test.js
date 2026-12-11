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

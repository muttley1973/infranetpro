'use strict';
// Le SVI di uno switch L3 non sono porte, ma i loro indirizzi dicono chi instrada ogni rete. Lab, 19/12: SW-CORE aveva 4 SVI, il Sync le
// buttava e il report «chi instrada» non guardava nemmeno gli indirizzi che Scopri aveva salvato sul nodo.
const test = require('node:test');
const assert = require('node:assert/strict');

const { extractData, OID } = require('../drivers/snmp.js')._internals;
const { buildL3Report, findNodeByIp } = require('../lib/l3-gateway.js');
const { _parseCidrInfo, _ipInCidr } = require('../lib/cidr.js');

const txt = (s) => Buffer.from(s);
const svi = () => {
  const v = { [`${OID.sysName}.0`]: txt('core') };
  for (const [ip, idx] of [['10.10.10.1', 10], ['10.10.20.1', 20], ['10.10.99.1', 99], ['127.0.0.1', 1]]) v[`${OID.ipAdEntIfIndex}.${ip}`] = idx;
  return v;
};

test('il poll restituisce tutti gli indirizzi dell\'apparato (SVI comprese), non il loopback', () => {
  const d = extractData(svi());
  assert.deepEqual([...d.ownIps].sort(), ['10.10.10.1', '10.10.20.1', '10.10.99.1']);
});

test('una tabella tagliata non diventa un elenco a meta\'; senza indirizzi non c\'e\' il campo', () => {
  const v = svi();
  Object.defineProperty(v, '__failedBases', { value: new Set([OID.ipAdEntIfIndex]), enumerable: false });
  assert.equal(extractData(v).ownIps, undefined);
  assert.equal(extractData({ [`${OID.sysName}.0`]: txt('x') }).ownIps, undefined);
});

test('il report «chi instrada» risolve i gateway con gli altri indirizzi dell\'apparato', () => {
  const nodes = [{ id: 'core', name: 'SW-CORE', ip: '10.10.99.1', own: ['10.10.10.1', '10.10.20.1'] }, { id: 'fw', name: 'FW', ip: '10.10.40.1' }];
  const rep = buildL3Report({
    prefixes: [{ cidr: '10.10.10.0/24', vlan: 10, gateway: '10.10.10.1' }, { cidr: '10.10.20.0/24', vlan: 20, gateway: '10.10.20.1' }, { cidr: '10.10.99.0/24', vlan: 99, gateway: '10.10.99.1' }],
    vlans: [], ipamByVid: {}, nodes, parseCidr: _parseCidrInfo, ipInCidr: _ipInCidr,
  });
  assert.deepEqual(rep.rows.map((r) => [r.status, r.nodeName]), [['auto', 'SW-CORE'], ['auto', 'SW-CORE'], ['auto', 'SW-CORE']]);
});

test('un indirizzo che hanno DUE apparati (VIP di una coppia, stesso IP in due VRF) non si assegna a caso; l\'ip del nodo resta primo', () => {
  const nodes = [{ id: 'a', ip: '10.0.0.2', own: ['10.0.0.1'] }, { id: 'b', ip: '10.0.0.3', own: ['10.0.0.1'] }, { id: 'c', ip: '10.0.0.9', own: ['10.0.0.3'] }];
  assert.equal(findNodeByIp(nodes, '10.0.0.1'), null);
  assert.equal(findNodeByIp(nodes, '10.0.0.3').id, 'b', 'chi ha quell\'indirizzo come suo vince su chi lo elenca fra gli altri');
});

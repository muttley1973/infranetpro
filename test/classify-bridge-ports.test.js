'use strict';
// Uno switch non e' un router perche' il suo banner dice «IOS».
//
// Misurato sul lab il 17/12/2026: SW-CORE e SW-ACC1 (IOS su Linux, `sysServices` 78) uscivano «router» — il banner non
// dice «switch», e il core stava pure sull'indirizzo .1. La misura che li distingue non e' di una marca: la BRIDGE-MIB.
// Porte di ponte: SW-CORE 8, SW-ACC1 5, SW-ACC3 6, R-EDGE 0, R-HA1 0. Inoltro IP: acceso su SW-CORE e sui router,
// spento sugli switch di accesso.
const test = require('node:test');
const assert = require('node:assert/strict');
const { _classifyDiscoveredDevice } = require('../server/classify.js');

const IOS = 'Cisco IOS Software, Linux Software (I86BI_LINUXL2-ADVENTERPRISEK9-M), Version 15.2';
const riga = (extra) => ({ ip: '10.10.99.11', hostname: 'SW-ACC1', descr: IOS, objectId: '1.3.6.1.4.1.9.1.1227', sysServices: 78,
  snmpReachable: true, alive: true, ...extra });

test('switch di accesso: porte di ponte e nessun inoltro IP', () => {
  assert.equal(_classifyDiscoveredDevice(riga({ bridgePorts: 5, ipForwarding: 2 })), 'switch');
});

test('switch che instrada, anche sull\'indirizzo .1: tante porte di ponte', () => {
  assert.equal(_classifyDiscoveredDevice(riga({ ip: '10.10.99.1', hostname: 'SW-CORE', bridgePorts: 8, ipForwarding: 1 })), 'switch');
});

test('un router resta un router: nessuna porta di ponte', () => {
  const r = riga({ ip: '10.99.0.1', hostname: 'R-EDGE', descr: 'Cisco IOS Software, Linux Software (I86BI_LINUX-ADVENTERPRISEK9-M)', bridgePorts: 0, ipForwarding: 1 });
  assert.equal(_classifyDiscoveredDevice(r), 'router');
});

test('il router di casa, con poche porte sul ponte e l\'inoltro acceso, non diventa uno switch', () => {
  const senza = riga({ ip: '192.168.1.1', hostname: 'gateway', descr: 'Linux router 5.15', sysServices: 78 });
  assert.equal(_classifyDiscoveredDevice({ ...senza, bridgePorts: 4, ipForwarding: 1 }), _classifyDiscoveredDevice(senza));
});

test('un firewall resta un firewall anche se fa da ponte su molte porte', () => {
  const r = riga({ ip: '10.0.0.1', hostname: 'fw-edge', descr: 'FortiGate-60F firewall', objectId: '1.3.6.1.4.1.12356.101.1.641', bridgePorts: 10, ipForwarding: 1 });
  assert.equal(_classifyDiscoveredDevice(r), 'firewall');
});

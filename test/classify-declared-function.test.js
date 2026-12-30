'use strict';
// A description that names the function beats a vendor-level catalog vote.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { _scoreDiscoveredDevice } = require('../server/classify');

const type = (objectId, descr, extra = {}) =>
  _scoreDiscoveredDevice({ objectId, descr, snmpReachable: true, alive: true, ...extra }).deviceType;

const TPLINK = '1.3.6.1.4.1.11863.5.190';
const HP = '1.3.6.1.4.1.11.2.51';

test('a product-line name does not turn a declared switch into an access point', () => {
  assert.equal(type(TPLINK, 'Omada 18-Port Gigabit Smart Switch with 16-Port PoE+'), 'switch');
  assert.equal(type(TPLINK, 'Omada Gigabit Smart Switch', { hostname: 'sw-ap-floor' }), 'switch');
});

test('the same vendor still reads a declared access point or router', () => {
  assert.equal(type(TPLINK, 'Omada Wireless Access Point'), 'ap');
  assert.equal(type(TPLINK, 'EAP245'), 'ap');
  assert.equal(type(TPLINK, 'Omada VPN Gateway'), 'router');
  assert.equal(type(TPLINK, 'ER605'), 'router');
});

test('a storage array is not a switch just because the vendor also makes switches', () => {
  assert.equal(type(HP, 'HP MSA 2040 SAN'), 'nas');
  assert.equal(type(HP, 'Example Disk Array'), 'nas');
});

test('a SAN switch, or a host merely named san, is not a storage array', () => {
  assert.equal(type(HP, 'Example SAN Switch'), 'switch');
  assert.notEqual(type('1.3.6.1.4.1.8072.3.2.10', 'Linux san 5.15.0 x86_64'), 'nas');
  assert.notEqual(type(HP, '', { hostname: 'lab-san' }), 'nas');
});

test('with nothing declaring another function the catalog fallback stands', () => {
  assert.equal(type(HP, ''), 'switch');
  assert.equal(type(TPLINK, ''), 'switch');
});

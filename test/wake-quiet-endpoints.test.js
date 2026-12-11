'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { quietEndpointIps } = require('../lib/endpoint-attach.js');

const isLeaf = n => n.type === 'iot' || n.type === 'pc';
const ep = (id, ip, extra = {}) => ({ id, type: 'iot', mac: '00:0C:C1:00:00:01', ip, ...extra });

test('quietEndpointIps: only uncabled endpoints with a MAC and an IPv4', () => {
  const nodes = [
    ep('a', '10.0.0.1'),
    ep('b', '10.0.0.2'),                                     // already cabled
    ep('c', '10.0.0.3', { mac: '' }),                        // no MAC: nothing to look up
    ep('d', 'host.local'),                                   // not an IPv4
    ep('e', '10.0.0.9', { integration: { host: '10.0.0.5' } }),
    ep('f', '10.0.0.1'),                                     // same address twice
    ep('g', '10.0.0.7'),                                     // associated over the air
    ep('h', '10.0.0.8', { radios: [{}] }),                  // declares a radio
    { id: 'sw', type: 'switch', mac: 'AA:BB:CC:00:00:01', ip: '10.0.0.100' },
  ];
  const links = [{ src: 'sw-3', dst: 'b-1' }, { src: 'ap-radio', dst: 'g-radio', wireless: true }];
  assert.deepEqual(quietEndpointIps(nodes, links, isLeaf), ['10.0.0.1', '10.0.0.5']);
});

test('quietEndpointIps: empty project', () => {
  assert.deepEqual(quietEndpointIps(undefined, undefined, isLeaf), []);
});

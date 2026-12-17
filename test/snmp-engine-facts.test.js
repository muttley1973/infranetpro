'use strict';
// I fatti del motore SNMPv3 letti dalla scoperta senza credenziali: cosa vale e cosa no.
const test = require('node:test');
const assert = require('node:assert/strict');
const { _v3EngineFacts } = require('../drivers/snmp.js')._internals;

const id = Buffer.from('80001f8880aabbccdd', 'hex');
const params = (over) => Object.assign({ msgAuthoritativeEngineID: id, msgAuthoritativeEngineBoots: 55, msgAuthoritativeEngineTime: 3790 }, over);

test('engine facts: id in hex, boots, and the boot instant = now - engineTime', () => {
  assert.deepEqual(_v3EngineFacts(params(), null, 10000000),
    { engineId: '80001f8880aabbccdd', engineBoots: 55, engineBootAt: 10000 - 3790 });
});

test('engine facts: nothing is made up from an empty, short, zero or local engine ID', () => {
  for (const raw of [undefined, Buffer.alloc(0), Buffer.from('80001f88', 'hex'), Buffer.alloc(12)])
    assert.equal(_v3EngineFacts(params({ msgAuthoritativeEngineID: raw }), null, 1e7), null);
  assert.equal(_v3EngineFacts(params(), id, 1e7), null, 'the library local engine is not the remote one');
});

test('engine facts: zero or latched counters are no identity', () => {
  for (const over of [{ msgAuthoritativeEngineBoots: 0 }, { msgAuthoritativeEngineTime: 0 }, { msgAuthoritativeEngineBoots: 2147483647 }])
    assert.equal(_v3EngineFacts(params(over), null, 1e7), null);
});

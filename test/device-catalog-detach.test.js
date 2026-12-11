'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { detachApplied } = require('../lib/device-catalog.js');

test('detachApplied: the link and the written brand/model go, the drawing stays', () => {
  const n = { brand: 'Acme', model: 'X1', ports: 24, frontPanel: { a: 1 }, catalogMatch: { manual: true }, source: { catalogMatch: 'manual-override', id: 7 } };
  detachApplied(n, 'Acme X1');
  assert.deepEqual(n, { brand: '', model: '', ports: 24, frontPanel: { a: 1 }, source: { id: 7 } });
});

test('detachApplied: a brand or model typed by a person afterwards is not touched', () => {
  const n = { brand: 'Acme', model: 'mine', catalogMatch: { manual: true } };
  detachApplied(n, 'Acme X1');
  assert.equal(n.model, 'mine');
  assert.equal(n.catalogMatch, undefined);
});

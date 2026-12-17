'use strict';
// Lo stesso costruttore scritto in modi diversi e' UN gruppo (la riga «posizione» si scrive una volta per costruttore).
const test = require('node:test');
const assert = require('node:assert/strict');
const { groupByVendor } = require('../lib/node-label.js');

const n = (id, brand) => ({ id, brand, name: id });
const shape = (items) => groupByVendor(items).map((g) => [g.label, g.ids.join(' ')]);

test('case, punctuation and company suffixes do not split a vendor, whatever the vendor', () => {
  assert.deepEqual(shape([n('a', 'Zyxel'), n('b', 'ZyXEL, Inc.'), n('c', 'Zyxel'), n('d', 'Cisco'), n('e', 'Cisco Systems, Inc.')]),
    [['Cisco', 'd e'], ['Zyxel', 'a b c']]);
});

test('a single spelling is shown as written; a registry placeholder is no brand', () => {
  assert.deepEqual(shape([n('a', 'Extreme Networks'), n('b', 'Extreme Networks'), n('c', 'Private'), n('d', '')]),
    [['', 'c d'], ['Extreme Networks', 'a b']]);
});

test('different vendors stay apart', () => {
  assert.deepEqual(shape([n('a', 'HP'), n('b', 'HPE'), n('c', 'Hewlett Packard Enterprise')]), [['HP', 'a'], ['HPE', 'b c']]);
});

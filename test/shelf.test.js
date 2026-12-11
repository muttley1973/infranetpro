'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { canSitOnShelf, shelfOf, shelfGuests, rackGuests, guestSpot, frameRect } = require('../lib/shelf.js');

const nodes = [
  { id: 'shf1', type: 'shelf', rackId: 'r1' },
  { id: 'shf2', type: 'shelf', rackId: 'r1-rear' },
  { id: 'nas1', type: 'nasdesktop', shelfId: 'shf1' },
  { id: 'pc1', type: 'pc', shelfId: 'shf2' },
  { id: 'cam1', type: 'webcam', shelfId: 'shf1' },
  { id: 'pc2', type: 'pc', shelfId: 'gone' },
  { id: 'pc3', type: 'pc' },
];
const front = (id) => String(id).replace('-rear', '');

test('canSitOnShelf: anything the person puts there, except structures and rack-mounted gear', () => {
  for (const type of ['pc', 'nasdesktop', 'webcam', 'voip', 'ap', 'wallport', 'iot']) assert.equal(canSitOnShelf({ type }), true, type);
  for (const type of ['room', 'storey', 'shelf']) assert.equal(canSitOnShelf({ type }), false, type);
  assert.equal(canSitOnShelf({ type: 'switch', rackId: 'r1' }), false);
});

test('a shelfId that leads nowhere means no shelf', () => {
  assert.equal(shelfOf(nodes, nodes[5]), null);
  assert.equal(shelfOf(nodes, nodes[6]), null);
  assert.equal(shelfOf(nodes, nodes[2]).id, 'shf1');
});

test('guests of a shelf and of a rack, rear layer included', () => {
  assert.deepEqual(shelfGuests(nodes, 'shf1').map((n) => n.id), ['nas1', 'cam1']);
  assert.deepEqual(rackGuests(nodes, 'r1', front).map((n) => n.id), ['nas1', 'pc1', 'cam1']);
  assert.deepEqual(rackGuests(nodes, 'r2', front), []);
});

test('guestSpot: three per row, right of the rack', () => {
  assert.deepEqual(guestSpot({ x: 100, y: 200 }, 0), { x: 220, y: 200 });
  assert.deepEqual(guestSpot({ x: 100, y: 200 }, 4), { x: 330, y: 290 });
});

test('frameRect: encloses every box with margin and title band', () => {
  assert.deepEqual(frameRect([{ x: 10, y: 20, w: 50, h: 30 }, { x: 200, y: 5, w: 40, h: 40 }]), { x: -2, y: -29, w: 254, h: 91 });
  assert.equal(frameRect([]), null);
});

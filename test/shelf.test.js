'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { canSitOnShelf, shelfOf, shelfGuests, rackGuests, guestSpot, freeGuestSpot } = require('../lib/shelf.js');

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

test('freeGuestSpot: il primo posto libero accanto all’armadio, anche contando chi è nascosto sul ripiano', () => {
  const rack = { x: 100, y: 200 };
  const me = { id: 'me', type: 'pc' };
  const nodes = [me, { id: 'a', type: 'pc', ...guestSpot(rack, 0), shelfId: 'sh' }, { id: 'b', type: 'pc', ...guestSpot(rack, 2) },
    { id: 'sw', type: 'switch', rackId: 'r', x: guestSpot(rack, 1).x, y: guestSpot(rack, 1).y }];   // un apparato del rack non occupa posto
  assert.deepEqual(freeGuestSpot(rack, nodes, me), guestSpot(rack, 1));
  assert.deepEqual(freeGuestSpot(rack, [me], me), guestSpot(rack, 0));
});

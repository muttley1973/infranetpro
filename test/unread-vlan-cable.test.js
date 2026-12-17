// Una VLAN di cui lo switch non ha dato la tabella MAC: «non letto» non è «vuoto», il cavo non va declassato (lib/proof.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { cableProof, unreadVlanOfLink } = require('../lib/proof.js');

const sw = { id: 'sw', fdbVlansUnread: [10, 20] };
const pc = { id: 'pc' };
const nodeOf = (pid) => (pid.startsWith('sw') ? sw : pc);
const link = { id: 'l1', src: 'sw-1', dst: 'pc-1', autoLinked: true, confidence: 0.9, protocol: 'FDB' };
const now = Date.now();
const ok = { status: 'proven', lastProvenAt: new Date(now).toISOString() };
const unseen = { status: 'unverified' };

test('il cavo verso una porta d\'accesso in una VLAN non letta è riconosciuto', () => {
  assert.equal(unreadVlanOfLink(link, { 'sw-1': { vlan: 10 } }, nodeOf), 10);
  assert.equal(unreadVlanOfLink(link, { 'sw-1': { vlan: 1, vlanOvr: 20 } }, nodeOf), 20);
  assert.equal(unreadVlanOfLink(link, { 'sw-1': { vlan: 1 } }, nodeOf), null);
  assert.equal(unreadVlanOfLink(link, { 'sw-1': { vlan: 10, isTrunk: true } }, nodeOf), null);
});

test('PC non visto: fantasma se la VLAN è stata letta, resta com\'è se non lo è stata', () => {
  assert.equal(cableProof(link, ok, unseen, now), 'ghost');
  assert.equal(cableProof({ ...link, unreadVlan: 10 }, ok, unseen, now), 'derived-weak');
});

test('le contraddizioni valgono anche con la VLAN non letta', () => {
  const l = { ...link, unreadVlan: 10 };
  assert.equal(cableProof({ ...l, portDown: true }, ok, unseen, now), 'ghost');
  assert.equal(cableProof({ ...l, miscabled: {} }, ok, unseen, now), 'ghost');
  assert.equal(cableProof(l, ok, { status: 'absent' }, now), 'ghost');
});

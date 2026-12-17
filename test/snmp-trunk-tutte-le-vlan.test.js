'use strict';
// Un trunk che PERMETTE tutte le VLAN non le fa esistere.
//
// Misurato sul banco il 17/12/2026: un trunk Cisco configurato senza elenco (permette tutte) metteva 1023 VLAN nel
// progetto, e il PDF completo non finiva. La bitmap `vlanTrunkPortVlansEnabled` dice che cosa PUO' passare; quali VLAN
// lo switch ha lo dice `vtpVlanState`, che sul banco portava 1, 10, 20, 30, 99 (piu' le 1002-1005 di servizio).
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractData, OID } = require('../drivers/snmp.js')._internals;

const B = s => Buffer.from(s, 'utf8');
const TUTTE = Buffer.alloc(128, 0xff);   // VLAN 0-1023
// La bitmap di poche VLAN: il bit 0 e' la VLAN 0, dal piu' significativo.
function bitmap(...vlan) {
  const b = Buffer.alloc(128);
  for (const v of vlan) b[v >> 3] |= 0x80 >> (v & 7);
  return b;
}
function switchConTrunk(permesse, esistenti) {
  const v = {
    [`${OID.sysName}.0`]: B('SW'),
    [`${OID.ifDescr}.1`]: B('Gi1/0/1'), [`${OID.ifType}.1`]: 6,
    [`${OID.vlanTrunkPortDynState}.1`]: 1,          // trunk configurato a mano
    [`${OID.vlanTrunkPortVlans}.1`]: permesse,
  };
  for (const vid of esistenti || []) v[`${OID.vtpVlanState}.1.${vid}`] = 1;
  return extractData(v);
}

test('trunk «tutte»: sul trunk e nel progetto solo le VLAN che lo switch ha', () => {
  const d = switchConTrunk(TUTTE, [1, 10, 20, 30, 99, 1002, 1003, 1004, 1005]);
  const p = d.interfaces[0];
  assert.equal(p.isTrunk, true);
  assert.deepEqual(p.trunkVlans, [1, 10, 20, 30, 99]);
  assert.deepEqual(d.vlans, [1, 10, 20, 30, 99]);
});

test('le permesse che lo switch non ha restano fuori anche con un elenco breve', () => {
  const d = switchConTrunk(bitmap(10, 20, 500), [1, 10, 20]);
  assert.deepEqual(d.interfaces[0].trunkVlans, [10, 20]);
  assert.ok(!d.vlans.includes(500));
});

test('senza l\'elenco delle VLAN esistenti, «tutte» non ne registra nessuna', () => {
  const d = switchConTrunk(TUTTE, null);
  const p = d.interfaces[0];
  assert.equal(p.isTrunk, true, 'il trunk resta trunk');
  assert.deepEqual(p.trunkVlans, []);
  assert.ok(d.vlans.length < 5, 'vlans: ' + d.vlans.length);
});

test('senza l\'elenco, un trunk con poche VLAN dichiarate le tiene', () => {
  const d = switchConTrunk(bitmap(10, 20), null);
  assert.deepEqual(d.interfaces[0].trunkVlans, [10, 20]);
});

test('le VLAN sopra la 1023 (colonne 2k, 3k, 4k) entrano nel trunk', () => {
  const v = {
    [`${OID.sysName}.0`]: B('SW'),
    [`${OID.ifDescr}.1`]: B('Gi1/0/1'), [`${OID.ifType}.1`]: 6,
    [`${OID.vlanTrunkPortDynState}.1`]: 1,
    [`${OID.vlanTrunkPortVlans}.1`]: bitmap(10),
    [`${OID.vlanTrunkPortVlans2k}.1`]: bitmap(2000 - 1024),
    [`${OID.vlanTrunkPortVlans3k}.1`]: bitmap(3000 - 2048),
    [`${OID.vlanTrunkPortVlans4k}.1`]: bitmap(4000 - 3072),
  };
  for (const vid of [1, 10, 2000, 3000, 4000]) v[`${OID.vtpVlanState}.1.${vid}`] = 1;
  assert.deepEqual(extractData(v).interfaces[0].trunkVlans, [10, 2000, 3000, 4000]);
});

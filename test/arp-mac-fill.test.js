'use strict';
// Il MAC di un host dietro un router: sta nell'ARP di chi gli instrada davanti.
//
// Misurato sul lab il 17/12/2026: il core aveva in ARP tutti e quattro i PC, e lo Scopri li lasciava senza MAC — la
// tabella serviva solo ad aggiungere indirizzi non ancora trovati. Senza MAC quei PC non ricevono il cavo.
const test = require('node:test');
const assert = require('node:assert/strict');
const { arpMacByIp } = require('../lib/correlate.js');

const PC = '00:50:79:66:68:44';
const core = (table) => [{ table, fromIp: '10.10.10.1' }];

test('l\'ARP di un router dà il MAC per indirizzo, in qualunque grafia', () => {
  const m = arpMacByIp(core({ '0050.7966.6844': '10.10.10.117', '00-50-79-66-68-45': '10.10.20.118' }));
  assert.deepEqual(m, { '10.10.10.117': PC, '10.10.20.118': '00:50:79:66:68:45' });
});

test('due router che dicono due MAC diversi: nessuno dei due', () => {
  const m = arpMacByIp([...core({ [PC]: '10.10.10.117' }), { table: { '00:50:79:66:68:99': '10.10.10.117' }, fromIp: '10.0.0.2' }]);
  assert.deepEqual(m, {});
});

test('lo stesso MAC per piu\' indirizzi e\' di chi inoltra, non di chi risponde', () => {
  assert.deepEqual(arpMacByIp([{ table: { [PC]: '10.1.1.5' } }, { table: { [PC]: '10.1.1.6' } }]), {});
});

test('i MAC virtuali di VRRP, HSRP e GLBP non sono di nessun apparato', () => {
  for (const mac of ['00:00:5e:00:01:1e', '00:00:0c:07:ac:01', '00:00:0c:9f:f0:01', '00:07:b4:00:01:01']) {
    assert.deepEqual(arpMacByIp(core({ [mac]: '10.10.30.254' })), {}, mac);
  }
});

test('la scheda di rete di una macchina virtuale e\' il suo MAC', () => {
  assert.equal(arpMacByIp(core({ '00:50:56:aa:bb:cc': '10.10.10.50' }))['10.10.10.50'], '00:50:56:aa:bb:cc');
});

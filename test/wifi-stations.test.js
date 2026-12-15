'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { stationOids, readStations } = require('../lib/wifi-stations.js');

const mac = h => Buffer.from(h.replace(/:/g, ''), 'hex');

test('stationOids: only the tables of the vendor the device declares', () => {
  assert.deepEqual(stationOids('1.3.6.1.4.1.8072.3.2.10'), []);
  assert.deepEqual(stationOids(''), []);
  assert.deepEqual(stationOids('1.3.6.1.4.1.14988.1'), ['1.3.6.1.4.1.14988.1.1.1.2.1.3']);
  assert.ok(stationOids('1.3.6.1.4.1.9.1.2861').every(o => o.startsWith('1.3.6.1.4.1.14179.')));
});

test('readStations: controller table, client resolved to its AP', () => {
  const e = '1.3.6.1.4.1.14179.2.1.4.1', ap = '1.3.6.1.4.1.14179.2.2.1.1';
  const got = readStations({
    [`${e}.1.2.3.4.5.6.7`]: mac('0c:23:69:0f:cd:f8'),
    [`${e}.4.2.3.4.5.6.7`]: mac('00:3c:10:68:99:a0'),
    [`${ap}.3.0.60.16.104.153.160`]: Buffer.from('AP-1'),
    [`${ap}.33.0.60.16.104.153.160`]: mac('00:3c:10:00:00:01'),
  });
  assert.deepEqual(got, [{ mac: '0c:23:69:0f:cd:f8', apMac: '00:3c:10:68:99:a0', apEthMac: '00:3c:10:00:00:01', apName: 'AP-1' }]);
});

test('readStations: MAC taken from the index, multicast ignored', () => {
  assert.deepEqual(readStations({
    '1.3.6.1.4.1.14988.1.1.1.2.1.3.0.39.16.50.237.96.9': -63,
    '1.3.6.1.4.1.41112.1.4.7.1.17.1.0.21.109.0.0.1': 639600,
    '1.3.6.1.4.1.14988.1.1.1.2.1.3.1.0.94.0.0.1.9': -63,
  }).map(s => s.mac), ['00:27:10:32:ed:60', '00:15:6d:00:00:01']);
});

test('readStations: the client row names the AP by IP (Aruba Instant)', () => {
  const e = '1.3.6.1.4.1.14823.2.3.3.1.2.4.1', ap = '1.3.6.1.4.1.14823.2.3.3.1.2.1.1';
  const got = readStations({
    [`${e}.1.2.204.32.203.151.109`]: mac('02:cc:20:cb:97:6d'),
    [`${e}.4.2.204.32.203.151.109`]: '192.168.128.41',
    [`${ap}.1.168.186.37.194.47.64`]: mac('a8:ba:25:c2:2f:40'),
    [`${ap}.2.168.186.37.194.47.64`]: Buffer.from('AP-02'),
    [`${ap}.3.168.186.37.194.47.64`]: '192.168.128.41',
  });
  assert.deepEqual(got, [{ mac: '02:cc:20:cb:97:6d', apIp: '192.168.128.41', apEthMac: 'a8:ba:25:c2:2f:40', apName: 'AP-02' }]);
});

// ── Cisco (enterprise 9) e' un produttore GRANDE: il banner decide, non solo il sysObjectID ─────────────────────────────────────
// Prima OGNI sysObjectID Cisco riceveva i sottoalberi del controller Airespace: uno switch o un router con un agente che tace sul MIB pagava 2-4 timeout.
const { WLC_BANNER, stationNeedsBanner } = require('../lib/wifi-stations.js');
const CISCO = '1.3.6.1.4.1.9.1.2861';

test('stationOids: uno switch o un router Cisco NON riceve le tabelle del controller (senza banner, o con un banner che non lo e\')', () => {
  assert.deepEqual(stationOids(CISCO), []);
  assert.deepEqual(stationOids(CISCO, ''), []);
  assert.deepEqual(stationOids('1.3.6.1.4.1.9.1.1208', 'Cisco IOS Software, C3750E Software (C3750E-UNIVERSALK9-M), Version 15.0(2)SE'), []);
  assert.deepEqual(stationOids('1.3.6.1.4.1.9.1.1745', 'Cisco IOS Software, C2960X Software; Catalyst 9300 L3 Switch Software (CAT9K_IOSXE)'), []);
  assert.deepEqual(stationOids('1.3.6.1.4.1.9.1.516', 'Cisco IOS Software, 7200 Software (C7200-ADVENTERPRISEK9-M), Version 12.4'), []);
});

test('stationOids: un controller wireless Cisco (il banner lo dice) riceve le sue tabelle', () => {
  for (const banner of ['Cisco Controller', 'Cisco IOS Software [Bengaluru], C9800-CL Software (C9800-CL-K9_IOSXE), Version 17.6.4', 'Cisco IOS XE Software, Catalyst C9800-L-F-K9', 'Cisco Wireless LAN Controller', 'Cisco WLC 5520']) {
    const oids = stationOids(CISCO, banner);
    assert.ok(oids.length > 0 && oids.every(o => o.startsWith('1.3.6.1.4.1.14179.')), banner);
  }
});

test('stationOids: la firma Airespace (14179) basta da sola, come prima', () => {
  const oids = stationOids('1.3.6.1.4.1.14179.1.1.4.3');
  assert.ok(oids.length > 0 && oids.every(o => o.startsWith('1.3.6.1.4.1.14179.')));
});

test('stationNeedsBanner: solo per Cisco; gli altri produttori non pagano una GET in piu\'', () => {
  assert.equal(stationNeedsBanner(CISCO), true);
  for (const id of ['1.3.6.1.4.1.14179.1.1.4.3', '1.3.6.1.4.1.14988.1', '1.3.6.1.4.1.41112.1', '1.3.6.1.4.1.8072.3.2.10', '', null]) assert.equal(stationNeedsBanner(id), false, String(id));
});

test('il banner non e\' una regex ingorda: un testo lungo e ostile non la blocca', () => {
  const t0 = Date.now();
  WLC_BANNER.test(('C98' + '9'.repeat(5000) + '-').repeat(20));
  assert.ok(Date.now() - t0 < 200);
});

// ── Il driver: la GET del banner e le tabelle partono solo dove servono ─────────────────────────────────────────────────────────────
const drv = require('../drivers/snmp.js')._internals;
function sessione(valori, walked) {
  return {
    subtree(base, _reps, feed, done) {
      walked.push(base);
      const vbs = Object.entries(valori).filter(([oid]) => oid.startsWith(base + '.') || oid === base).map(([oid, value]) => ({ oid, value, type: 4 }));
      if (vbs.length) feed(vbs);
      done(null);
    },
    close() {},
  };
}
const walkedFor = async (sysObjectId, sysDescr) => {
  const walked = [];
  const v = { '1.3.6.1.2.1.1.5.0': Buffer.from('dev'), '1.3.6.1.2.1.1.2.0': sysObjectId, '1.3.6.1.2.1.1.1.0': Buffer.from(sysDescr) };
  await drv.walkNeighbors(sessione(v, walked), {});
  return walked;
};

test('walkNeighbors: uno switch Cisco non chiede nessuna tabella Airespace; un controller si', async () => {
  const sw = await walkedFor('1.3.6.1.4.1.9.1.1208', 'Cisco IOS Software, C3750E Software, Version 15.0');
  assert.equal(sw.some(b => b.startsWith('1.3.6.1.4.1.14179.')), false, 'switch: nessun sottoalbero Airespace');
  const wlc = await walkedFor('1.3.6.1.4.1.9.1.2861', 'Cisco Controller');
  assert.equal(wlc.some(b => b.startsWith('1.3.6.1.4.1.14179.')), true, 'controller: le sue tabelle');
});

test('walkNeighbors: un apparato non Cisco non paga nemmeno la GET del banner in piu\'', async () => {
  const mk = await walkedFor('1.3.6.1.4.1.14988.1', 'RouterOS');
  assert.equal(mk.filter(b => b === '1.3.6.1.2.1.1.1').length, 0);
  const cisco = await walkedFor('1.3.6.1.4.1.9.1.1208', 'Cisco IOS');
  assert.equal(cisco.filter(b => b === '1.3.6.1.2.1.1.1').length, 1, 'Cisco: una sola lettura del banner');
});

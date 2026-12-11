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

'use strict';
// «Sistema operativo» scelto da menu, separato da «Firmware / versione»: elenco, migrazione una tantum, logo.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  osFromText, nodeOsCode, nodeOsField, osChoices, migrateNodeOs, osIconFromNodeOs,
} = require('../lib/os-icon.js');

test('parole chiave del vecchio campo → sistema operativo', () => {
  const casi = [
    ['Android 13', 'pc', 'android'], ['Android TV 12', 'tv', 'android-tv'], ['LineageOS 20', 'phone', 'android'], ['iOS 17.2', 'phone', 'ios'], ['iPadOS 17', 'tablet', 'ipados'],
    ['Windows 11 Pro', 'pc', 'win11'], ['Windows Server 2022', 'server', 'win-srv'], ['windows', 'pc', 'windows'], ['macOS 14', 'pc', 'macos'],
    ['Ubuntu 22.04', 'server', 'ubuntu'], ['Debian 12', 'pc', 'debian'], ['Linux 6.1', 'iot', 'linux'],
    ['Linux Mint 21', 'pc', 'mint'], ['Raspberry Pi OS 12', 'iot', 'raspberrypi'], ['Raspbian 11', 'iot', 'raspberrypi'], ['Rocky Linux 9', 'server', 'rocky'],
    ['AlmaLinux 9', 'server', 'alma'], ['CentOS 7', 'server', 'centos'], ['Red Hat Enterprise Linux 9', 'server', 'rhel'], ['Arch Linux', 'pc', 'arch'],
    ['Alpine 3.20', 'server', 'alpine'], ['Kali 2024.2', 'pc', 'kali'], ['Manjaro', 'pc', 'manjaro'],
    ['Kubuntu 24.04', 'pc', 'kubuntu'], ['Xubuntu', 'pc', 'xubuntu'], ['Ubuntu MATE 24.04', 'pc', 'ubuntumate'], ['OpenWrt 23.05', 'router', 'openwrt'],
    ['TrueNAS SCALE 24', 'nas', 'truenas'], ['TrueNAS CORE 13', 'nas', 'bsd'], ['Pop!_OS 22.04', 'pc', 'popos'], ['Zorin OS 17', 'pc', 'zorin'],
    ['NixOS 24.05', 'server', 'nixos'], ['Devuan 5', 'server', 'devuan'], ['Home Assistant OS 13', 'iot', 'homeassistant'], ['HAOS 12.4', 'server', 'homeassistant'], ['pfSense 2.7', 'firewall', 'pfsense'], ['OPNsense 24', 'firewall', 'opnsense'], ['FreeBSD 14', 'server', 'bsd'], ['UniFi 7.0', 'ap', 'ubiquiti'],
    ['Synology DSM 7.2', 'nas', 'synology'], ['QTS 5.1', 'nas', 'qnap'], ['ArubaOS 8', 'ap', 'aruba'], ['PAN-OS 11', 'firewall', 'panos'], ['HPE Comware', 'switch', 'hpe'], ['ZyNOS 4.70', 'switch', 'zyxel'], ['Zyxel V2.80', 'switch', 'zyxel'], ['Arista EOS 4.31', 'switch', 'arista'], ['VyOS 1.4', 'router', 'vyos'], ['ExtremeXOS 32.1', 'switch', 'extreme'], ['Yealink 66.86', 'voip', 'yealink'],
    ['RouterOS 7.14', 'router', 'routeros'], ['IOS-XE 17.9', 'switch', 'ios-xe'], ['Cisco IOS 15.2', 'switch', 'ios-xe'],
    ['IOS 15.2(4)E', 'switch', 'ios-xe'], ['Junos 22.4', 'router', 'junos'], ['FortiOS 7.4', 'firewall', 'fortios'],
  ];
  for (const [testo, tipo, atteso] of casi) assert.equal(osFromText(testo, tipo), atteso, `${testo} su ${tipo}`);
  for (const testo of ['', '2.5.1', '15.2(4)E7', 'BIOS 1.4', 'V1.00(AAHJ.3)', null]) assert.equal(osFromText(testo, 'switch'), '', String(testo));
});

test('migrazione: imposta il menu, lascia il testo, mantiene il lucchetto, non ripassa sopra una scelta', () => {
  const nodi = [
    { id: 'a', type: 'phone', firmwareVer: 'Android 13', firmwareVerManual: true },
    { id: 'b', type: 'server', firmwareVer: 'Ubuntu 22.04' },
    { id: 'c', type: 'switch', firmwareVer: '2.5.1', firmwareVerManual: true },
    { id: 'd', type: 'pc', osType: 'win10', firmwareVer: 'Linux' },
    { id: 'e', type: 'hypervisor', hvPlatform: 'proxmox', firmwareVer: 'Debian 12' },
  ];
  migrateNodeOs(nodi);
  assert.deepEqual([nodi[0].osType, nodi[0].firmwareVer, nodi[0].osManual, nodi[0].firmwareVerManual], ['android', 'Android 13', true, true]);
  assert.deepEqual([nodi[1].srvOs, nodi[1].osType, nodi[1].osManual], ['ubuntu', undefined, undefined]);
  assert.deepEqual([nodeOsCode(nodi[2]), nodi[2].firmwareVer, nodi[2].firmwareVerManual, nodi[2].osManual], ['', '2.5.1', true, undefined]);
  assert.equal(nodi[3].osType, 'win10', 'una scelta gia fatta non si tocca');
  assert.equal(nodeOsCode(nodi[4]), '', 'la piattaforma dell hypervisor e gia il suo sistema');
  const dopo = JSON.stringify(nodi);
  migrateNodeOs(nodi);
  assert.equal(JSON.stringify(nodi), dopo, 'idempotente');
});

test('elenco: le famiglie per tutti, i dettagli del tipo, e il valore gia scritto non sparisce', () => {
  const codici = (tipo, ora) => osChoices(tipo, ora).map(([c]) => c);
  const base = codici('switch', '');
  for (const c of ['', 'android', 'ios', 'windows', 'win-srv', 'macos', 'linux', 'bsd', 'routeros', 'ios-xe', 'junos', 'fortios', 'altro']) assert.ok(base.includes(c), c);
  assert.equal(base[0], '');
  assert.equal(base[base.length - 1], 'altro');
  assert.ok(codici('pc', '').includes('win11') && codici('server', '').includes('proxmox') && codici('tv', '').includes('tizen'));
  assert.ok(codici('switch', 'tizen').includes('tizen'), 'il valore gia scritto resta anche dove non e una voce del tipo');
  // le distribuzioni sono di tutti, in un gruppo «Linux», e ognuna ha il suo logo
  const linux = osChoices('switch', '').filter((c) => c[2] === 'linux').map((c) => c[0]);
  for (const c of ['linux', 'ubuntu', 'debian', 'raspberrypi', 'mint', 'fedora', 'rhel', 'centos', 'rocky', 'alma', 'suse', 'arch', 'manjaro', 'alpine', 'kali']) {
    assert.ok(linux.includes(c), c);
    assert.equal(osIconFromNodeOs(c).key, c, 'logo di ' + c);
  }
  assert.equal(new Set(base).size, base.length, 'nessuna voce doppia');
  // ogni voce del gruppo ha il suo logo, e l'elenco e' in ordine di nome con «Linux» in testa
  const gruppo = osChoices('switch', '').filter((c) => c[2] === 'linux');
  assert.equal(gruppo.length, 45);
  const rete = osChoices('switch', '').filter((c) => c[2] === 'net');
  assert.equal(rete.length, 54);
  for (const [c] of rete) assert.ok(osIconFromNodeOs(c) && osIconFromNodeOs(c).family === 'netdev', 'logo di ' + c);
  const nomiRete = rete.map((c) => c[1]);
  assert.deepEqual(nomiRete, [...nomiRete].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
  for (const [c] of gruppo) assert.equal(osIconFromNodeOs(c).key, c, 'logo di ' + c);
  assert.equal(gruppo[0][0], 'linux');
  const nomi = gruppo.slice(1).map((c) => c[1]);
  assert.deepEqual(nomi, [...nomi].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
  assert.deepEqual([nodeOsField('server'), nodeOsField('tv'), nodeOsField('pc'), nodeOsField('switch')], ['srvOs', 'tvOs', 'osType', 'osType']);
});

test('logo: dalla voce scelta nel menu; «altro» e «non dichiarato» non ne hanno', () => {
  const k = (c) => (osIconFromNodeOs(c) || {}).key || null;
  for (const [c, logo] of [['android', 'android'], ['windows', 'windows'], ['bsd', 'bsd'], ['routeros', 'mikrotik'], ['ios-xe', 'cisco'], ['fortios', 'fortinet'], ['junos', 'juniper']]) assert.equal(k(c), logo, c);
  assert.equal(osIconFromNodeOs('junos').family, 'netdev');   // il logo e' di Juniper, la famiglia resta quella degli apparati di rete
  assert.equal(k('altro'), null);
  assert.equal(k(''), null);
});

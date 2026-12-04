'use strict';
// ============================================================
// NETBOX → INFRANET: l'MTU delle interfacce, il GRUPPO della VLAN, l'AMBITO della rete.
//   · MTU → `port.mtu`, dichiarato: lo si modifica nel pannello della porta e il cavo ne confronta i due capi
//     (`mtu-mismatch`). Nessuna soglia: conta solo che i due capi dicano la stessa cosa.
//   · gruppo VLAN → `ipam.vlans[vid].group`, col nome; due gruppi con lo stesso VID stanno nella stessa riga.
//   · ambito della rete → `prefix.scope` (`scope` da NetBox 4.2, prima `site`).
// Le fixture portano il NULL che manda l'API vera.
// ============================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const dcim = require('../lib/dcim-map.js');
const { validateCable } = require('../lib/cable-validate.js');
const { classifyField } = require('../lib/project-schema.js');
const { projectToInventory } = require('../lib/api-shape.js');
const { vlanPaletteColor, VLAN_PALETTE } = require('../lib/link-vlan-color.js');
const i18n = require('../lib/i18n.js');

const DEV = (id, name) => ({ id, name, role: { id: 40 }, site: { id: 1, name: 'S' }, device_type: { id: 7, model: 'SW', manufacturer: { slug: 'x', name: 'X' }, u_height: 1 } });
const ITF = (id, device, name, extra) => Object.assign({ id, device: { id: device }, name, type: { value: '1000base-t' }, enabled: true }, extra || {});
const importa = (extra) => dcim.netboxToState(Object.assign({ deviceRoles: [{ id: 40, slug: 'switch', name: 'Switch' }], devices: [DEV(1, 'A')], racks: [], interfaces: [] }, extra));
const porta = (r, name) => Object.values(r.state.ports).find((p) => p.ifName === name);

test('MTU: un intero dichiarato entra sulla porta', () => {
  const r = importa({ interfaces: [ITF(10, 1, 'e1', { mtu: 9216 }), ITF(11, 1, 'e2', { mtu: '1500' })] });
  assert.equal(porta(r, 'e1').mtu, 9216);
  assert.equal(porta(r, 'e2').mtu, 1500);
});

test('MTU: null (come lo manda NetBox), vuoto, zero, negativo, non intero o fuori misura = nessun MTU', () => {
  for (const mtu of [null, undefined, '', 0, -1, 1500.5, 'jumbo', 65537]) {
    const r = importa({ interfaces: [ITF(10, 1, 'e1', { mtu })] });
    assert.equal('mtu' in porta(r, 'e1'), false, JSON.stringify(mtu));
  }
});

test('MTU: il campo e\' un dato del documento (esce negli export)', () => {
  assert.equal(classifyField('port', 'mtu'), 'document');
});

test('mtu-mismatch: avvisa solo quando i DUE capi dichiarano e dicono cose diverse', () => {
  const codici = (srcMtu, dstMtu) => validateCable({}, { srcMtu, dstMtu }).filter((f) => f.code === 'mtu-mismatch');
  assert.deepEqual(codici(9216, 1500), [{ level: 'warn', code: 'mtu-mismatch', params: { a: 9216, b: 1500 } }]);
  assert.equal(codici(1500, 1500).length, 0);
  assert.equal(codici('1500', 1500).length, 0, 'testo o numero: lo stesso valore');
  for (const [a, b] of [[9216, null], [null, 1500], [null, null], [0, 1500], ['', 1500]]) assert.equal(codici(a, b).length, 0, `${a}/${b}`);
});

test('gruppo VLAN: il nome entra nella VLAN; lo stesso VID in due gruppi li nomina entrambi', () => {
  const r = importa({ vlans: [
    { id: 1, vid: 10, name: 'Dati', group: { id: 3, name: 'Piano 1' } },
    { id: 2, vid: 10, name: 'Dati', group: { id: 4, name: 'Piano 2' } },
    { id: 3, vid: 10, name: 'Dati', group: { id: 4, name: 'Piano 2' } },
    { id: 4, vid: 20, name: 'Voce', group: null },
    { id: 5, vid: 30, name: 'Ospiti', group: { display: 'Campus' } },
  ] });
  assert.equal(r.state.ipam.vlans[10].group, 'Piano 1, Piano 2');
  assert.equal('group' in r.state.ipam.vlans[20], false, 'senza gruppo: nessun campo');
  assert.equal(r.state.ipam.vlans[30].group, 'Campus');
});

test('ambito della rete: `scope` (NetBox 4.2+), prima `site`; assente = nessun campo', () => {
  const r = importa({ prefixes: [
    { id: 1, prefix: '10.1.0.0/24', scope: { id: 9, name: 'Sede Milano' }, scope_type: 'dcim.site' },
    { id: 2, prefix: '10.2.0.0/24', scope: null, site: { id: 8, name: 'Sede Roma' } },
    { id: 3, prefix: '10.3.0.0/24', scope: null, site: null },
    // la stessa rete dichiarata due volte: l'ambito non si perde in qualunque ordine arrivi
    { id: 4, prefix: '10.4.0.0/24' },
    { id: 5, prefix: '10.4.0.0/24', scope: { name: 'DMZ' } },
  ] });
  const ambito = (cidr) => r.state.ipam.prefixes.find((p) => p.cidr === cidr).scope;
  assert.equal(ambito('10.1.0.0/24'), 'Sede Milano');
  assert.equal(ambito('10.2.0.0/24'), 'Sede Roma');
  assert.equal(ambito('10.3.0.0/24'), undefined);
  assert.equal(ambito('10.4.0.0/24'), 'DMZ');
});

test('API: gruppo e ambito escono dove ci sono', () => {
  const r = importa({
    vlans: [{ id: 1, vid: 10, name: 'Dati', group: { name: 'Piano 1' } }, { id: 2, vid: 20, name: 'Voce' }],
    prefixes: [{ id: 1, prefix: '10.1.0.0/24', vlan: { vid: 10 }, scope: { name: 'Sede Milano' } }],
  });
  const inv = projectToInventory({ id: 1, name: 'x', state: r.state });
  assert.equal(inv.vlans.find((v) => v.id === 10).group, 'Piano 1');
  assert.equal('group' in inv.vlans.find((v) => v.id === 20), false);
  assert.equal(inv.prefixes[0].scope, 'Sede Milano');
});

test('i testi nuovi esistono nelle due lingue', () => {
  const I18N = i18n.I18N || i18n._i18nDict || i18n;
  for (const k of ['port.mtu', 'floor.netScope', 'floor.vlanGroup', 'cbl.mtu-mismatch.t', 'cbl.mtu-mismatch.w']) {
    assert.ok(I18N.it[k], `${k} in it`);
    assert.ok(I18N.en[k], `${k} in en`);
  }
});

test('ogni VLAN dichiarata ha un colore, quindi una scheda: anche quella che nessuna porta usa', () => {
  const r = importa({
    vlans: [{ id: 1, vid: 201, name: 'Solo dichiarata', group: { name: 'Campus' } }, { id: 2, vid: 1, name: 'default' }, { id: 3, vid: 10, name: 'Dati' }],
    prefixes: [{ id: 1, prefix: '10.9.0.0/24', vlan: { vid: 999 } }, { id: 2, prefix: '10.8.0.0/24', vlan: null }],
  });
  assert.deepEqual(Object.keys(r.state.vlanColors).sort(), ['10', '201', '999'], 'la 1 la mette il caricamento; niente «VLAN 0»');
  assert.equal(r.state.vlanColors[201], vlanPaletteColor(201), 'la stessa tinta che darebbe la pagina');
  assert.ok(VLAN_PALETTE.includes(r.state.vlanColors[10]));
});

test('un NetBox senza VLAN non ne inventa', () => {
  assert.deepEqual(importa({}).state.vlanColors, {});
});

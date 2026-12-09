'use strict';
// ============================================================================
// Lo stesso nome su PIU' interfacce non e' un nome: si prende ifName, e chi appaia le porte non le schiaccia su una
// ============================================================================
// Il caso (09/12/2026, un server Linux del banco con cinque schede virtio): `ifDescr` vale «Red Hat, Inc. Device 0001» per TUTTE, `ifName` vale
// eth0…eth4. Il lettore dava cinque porte con lo stesso nome, e chi applica la lettura le appaia per nome: tutte e cinque finivano sulla PRIMA porta
// (l'ultima letta vinceva: la porta 1 del server aveva il MAC e lo stato della quinta scheda, e l'indirizzo IP), le altre restavano ferme alla
// lettura di prima. Trovato confrontando il documento con la rete.
//   · il lettore: dove lo stesso ifDescr sta su piu' righe e ifName c'e' per tutte e le distingue, il nome e' ifName (letto in un passaggio a parte,
//     solo quando serve); se ifName non c'e' o non distingue, resta ifDescr — nessun nome inventato;
//   · chi applica: un nome che sta su piu' interfacce della lettura (o su piu' porte del documento) non appaia niente: li' vale la posizione.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { extractData, OID, _ifDescrRepeated } = require('../drivers/snmp.js')._internals;
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');
const IFNAME = '1.3.6.1.2.1.31.1.1.1.1';
const B = (s) => Buffer.from(s, 'utf8');
const mac = (n) => Buffer.from([0x50, 0x5b, 0x5b, 0x00, 0x25, n]);

/** Un host con `n` schede dallo stesso ifDescr. `ifName`: 'distinti' | 'assenti' | 'uguali'. `su`: quale scheda (1-based) e' up. */
function host({ n = 5, ifName = 'distinti', descr = 'Red Hat, Inc. Device 0001', su = 4 } = {}) {
  const vbs = { [`${OID.sysObjectID}.0`]: '1.3.6.1.4.1.8072.3.2.10' };
  vbs[`${OID.ifDescr}.1`] = B('lo'); vbs[`${OID.ifType}.1`] = 24;
  for (let i = 1; i <= n; i++) {
    const idx = i + 1;
    vbs[`${OID.ifDescr}.${idx}`] = B(descr);
    vbs[`${OID.ifType}.${idx}`] = 6;
    vbs[`${OID.ifPhysAddress}.${idx}`] = mac(i - 1);
    vbs[`${OID.ifOperStatus}.${idx}`] = i === su ? 1 : 2;
    if (ifName === 'distinti') vbs[`${IFNAME}.${idx}`] = B(`eth${i - 1}`);
    if (ifName === 'uguali') vbs[`${IFNAME}.${idx}`] = B('eth');
  }
  return vbs;
}
const nomi = (vbs) => extractData(vbs).interfaces.map(p => p.name);

test('lettore: stesso ifDescr su cinque schede e ifName che le distingue → i nomi sono eth0…eth4', () => {
  assert.deepEqual(nomi(host()), ['eth0', 'eth1', 'eth2', 'eth3', 'eth4']);
});

test('lettore: senza ifName resta ifDescr — nessun nome inventato', () => {
  assert.deepEqual(nomi(host({ ifName: 'assenti', n: 3 })), Array(3).fill('Red Hat, Inc. Device 0001'));
});

test('lettore: se neanche ifName le distingue resta ifDescr', () => {
  assert.deepEqual(nomi(host({ ifName: 'uguali', n: 3 })), Array(3).fill('Red Hat, Inc. Device 0001'));
});

test('lettore: dove ifDescr e\' gia\' un nome per riga NON si tocca, anche se ifName c\'e\' ed e\' diverso (i progetti salvati tengono «GigabitEthernet0/1»)', () => {
  const vbs = { [`${OID.sysObjectID}.0`]: '1.3.6.1.4.1.9.1.1' };
  for (const [idx, d, n] of [[1, 'GigabitEthernet0/1', 'Gi0/1'], [2, 'GigabitEthernet0/2', 'Gi0/2']]) {
    vbs[`${OID.ifDescr}.${idx}`] = B(d); vbs[`${OID.ifType}.${idx}`] = 6; vbs[`${OID.ifPhysAddress}.${idx}`] = mac(idx); vbs[`${IFNAME}.${idx}`] = B(n);
  }
  assert.deepEqual(nomi(vbs), ['GigabitEthernet0/1', 'GigabitEthernet0/2']);
  assert.equal(_ifDescrRepeated(vbs), false, 'e nessun passaggio in piu\' sulla rete');
});

test('lettore: il passaggio in piu\' per ifName parte solo se un ifDescr si ripete', () => {
  assert.equal(_ifDescrRepeated(host({ ifName: 'assenti' })), true);
  assert.equal(_ifDescrRepeated(host({ ifName: 'assenti', n: 1 })), false);
  assert.equal(_ifDescrRepeated({}), false);
});

// ---- chi applica la lettura -------------------------------------------------------------------------------------------------------------------------
const applica = (letture, portePrima = {}) => {
  const ctx = loadApp(ROOT).ctx;
  run(ctx, `state = _buildDefaultState(); state.nodes.length=0; state.links.length=0; state.ports=${JSON.stringify(portePrima)}; state.racks.length=0;
    state.nodes.push({id:'srv',type:'server',name:'kvm',ports:5}); if(typeof _invalidateIdx==='function') _invalidateIdx();`);
  let out = null;
  for (const d of letture) {
    out = JSON.parse(run(ctx, `applyPollResult('srv', ${JSON.stringify(d)}, {noHistory:true, noRender:true}); JSON.stringify(
      Object.keys(state.ports).filter(k => /^srv-\\d+$/.test(k)).sort((a,b)=>a.split('-')[1]-b.split('-')[1]).map(k => k.slice(4) + '=' + state.ports[k].ifName + '/' + (state.ports[k].mac||'').slice(-2) + '/' + state.ports[k].status))`));
  }
  return out;
};
const dati = (vbs) => JSON.parse(JSON.stringify(extractData(vbs)));

test('chi applica: cinque interfacce con lo STESSO nome vanno su cinque porte (per posizione), non tutte sulla prima', () => {
  const d = dati(host({ ifName: 'assenti' }));
  assert.deepEqual(applica([d, d]), [
    '1=Red Hat, Inc. Device 0001/00/inactive', '2=Red Hat, Inc. Device 0001/01/inactive', '3=Red Hat, Inc. Device 0001/02/inactive',
    '4=Red Hat, Inc. Device 0001/03/active', '5=Red Hat, Inc. Device 0001/04/inactive'],
    'alla SECONDA lettura (quando i nomi ci sono gia\') ogni scheda resta sulla sua porta: prima la porta 1 prendeva il MAC …04');
});

test('chi applica: un progetto gia\' rovinato (cinque porte con lo stesso nome, la prima col MAC della quinta) si rimette a posto da solo alla lettura dopo', () => {
  const rovinato = {};
  for (let i = 1; i <= 5; i++) rovinato[`srv-${i}`] = { ifName: 'Red Hat, Inc. Device 0001', mac: `50:5b:5b:00:25:0${i === 1 ? 4 : i - 1}`, status: 'inactive' };
  assert.deepEqual(applica([dati(host())], rovinato), ['1=eth0/00/inactive', '2=eth1/01/inactive', '3=eth2/02/inactive', '4=eth3/03/active', '5=eth4/04/inactive']);
});

test('chi applica: con nomi distinti l\'appaiamento resta PER NOME (una porta spostata nel documento tiene i suoi dati)', () => {
  // il documento tiene eth3 sulla porta 2 (qualcuno l'ha ordinato a mano): la lettura la ritrova li', non in posizione 4
  const doc = { 'srv-2': { ifName: 'eth3' } };
  const r = applica([dati(host())], doc);
  assert.ok(r.includes('2=eth3/03/active'), JSON.stringify(r));
});

test('lettore: un\'interfaccia virtuale riconosciuta DAL NOME resta fuori anche quando il nome viene preso da ifName', () => {
  // un PC con due «VirtualBox Host-Only Ethernet Adapter» (stesso ifDescr, ifName «ethernet_32777» / «ethernet_32774»): col nome nuovo
  // sfuggivano al filtro dei nomi virtuali e diventavano due porte in piu' (25 → 27, misurato dal vivo il 09/12/2026).
  const vbs = { [`${OID.sysObjectID}.0`]: '1.3.6.1.4.1.311.1.1.3.1.1' };
  const riga = (idx, d, n, m) => { vbs[`${OID.ifDescr}.${idx}`] = B(d); vbs[`${OID.ifType}.${idx}`] = 6; vbs[`${OID.ifPhysAddress}.${idx}`] = mac(m); vbs[`${IFNAME}.${idx}`] = B(n); };
  riga(7, 'Realtek PCIe GbE Family Controller', 'ethernet_32769', 1);
  riga(8, 'VirtualBox Host-Only Ethernet Adapter', 'ethernet_32777', 2);
  riga(35, 'VirtualBox Host-Only Ethernet Adapter', 'ethernet_32774', 3);
  assert.deepEqual(nomi(vbs), ['Realtek PCIe GbE Family Controller']);
});

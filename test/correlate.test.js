// Test per le primitive pure di correlazione (lib/correlate.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  pairSig, createCandidateSet,
  matchNodeByIdent, buildPortIndex, buildMacIndex, collectNodeMacs,
  buildPortMacIndex, findPortByIfName, buildNeighborCandidates, buildFdbCandidates,
  buildSegmentEvidence, neighborBehindSegment,
} = require('../lib/correlate.js');
const { linkState } = require('../lib/linkstate.js');

test('collectNodeMacs: chassis + MAC interfacce, deduplicati', () => {
  const node = { id: 'sw1', mac: 'AA:BB:CC:00:00:01' };
  const ports = {
    'sw1-1': { mac: 'AA:BB:CC:00:00:02' },
    'sw1-2': { mac: 'AA:BB:CC:00:00:01' },   // dup del chassis → deduplicato
    'sw1-3': { mac: '' },
    'sw9-1': { mac: 'DE:AD:BE:EF:00:00' },   // altro nodo → escluso
  };
  const macs = collectNodeMacs(node, ports, m => String(m || '').toUpperCase()).sort();
  assert.deepEqual(macs, ['AA:BB:CC:00:00:01', 'AA:BB:CC:00:00:02']);
});

test('collectNodeMacs: node.mac vuoto → usa solo i MAC delle porte', () => {
  const node = { id: 'pc1', mac: '' };
  const ports = { 'pc1-1': { mac: '11:22:33:44:55:66' } };
  assert.deepEqual(collectNodeMacs(node, ports, m => m), ['11:22:33:44:55:66']);
});

test('collectNodeMacs: nodo nullo o senza MAC → array vuoto', () => {
  assert.deepEqual(collectNodeMacs(null, {}), []);
  assert.deepEqual(collectNodeMacs({ id: 'x' }, {}), []);
});

test('pairSig: ordine-indipendente', () => {
  assert.equal(pairSig('a-1', 'b-2'), pairSig('b-2', 'a-1'));
  assert.equal(pairSig('sw1-1', 'sw2-3'), 'sw1-1||sw2-3');
});

test('pairSig: normalizza null/undefined a stringa vuota', () => {
  assert.equal(pairSig(null, 'x'), pairSig('x', null));
  assert.equal(pairSig(undefined, undefined), '||');
  assert.equal(pairSig('', 'a'), '||a');
});

test('pairSig: coppie diverse -> firme diverse', () => {
  assert.notEqual(pairSig('a-1', 'b-1'), pairSig('a-1', 'b-2'));
});

test('createCandidateSet: dedup per coppia, tiene la confidenza migliore', () => {
  const cs = createCandidateSet();
  cs.add('a-1', 'b-1', 0.72, 'MAC');
  cs.add('b-1', 'a-1', 0.97, 'LLDP'); // stessa coppia (ordine inverso), conf maggiore -> vince
  cs.add('a-1', 'b-1', 0.50, 'ARP');  // conf minore -> ignorato
  assert.equal(cs.size(), 1);
  const v = cs.values()[0];
  // GAP 1: LLDP (trusted) + MAC/ARP (inferiti) sulla stessa coppia si
  // corroborano -> fusione: conf 0.97+0.02 (cap 0.99), protocol 'LLDP+MAC'.
  assert.equal(v.confidence, 0.99);
  assert.equal(v.protocol, 'LLDP+MAC');
  assert.equal(v.corroborated, true);
});

test('createCandidateSet GAP1: LLDP da solo NON viene fuso', () => {
  const cs = createCandidateSet();
  cs.add('a-1', 'b-1', 0.97, 'LLDP');
  const v = cs.values()[0];
  assert.equal(v.confidence, 0.97);
  assert.equal(v.protocol, 'LLDP');
  assert.equal(v.corroborated, undefined);
});

test('createCandidateSet GAP1: due evidenze inferite NON si fondono (niente boost)', () => {
  const cs = createCandidateSet();
  cs.add('a-1', 'b-1', 0.85, 'MAC');
  cs.add('a-1', 'b-1', 0.84, 'ARP-MAC');
  const v = cs.values()[0];
  assert.equal(v.confidence, 0.85);  // max, nessun +0.02
  assert.equal(v.protocol, 'MAC');
});

test('createCandidateSet GAP1: CDP + ARP-MAC -> CDP+MAC 0.92', () => {
  const cs = createCandidateSet();
  cs.add('a-1', 'b-1', 0.90, 'CDP');
  cs.add('a-1', 'b-1', 0.84, 'ARP-MAC');
  const v = cs.values()[0];
  assert.equal(v.confidence, 0.92);
  assert.equal(v.protocol, 'CDP+MAC');
});

test('createCandidateSet GAP1: fusione idempotente (stessa evidenza N volte non cumula)', () => {
  const cs = createCandidateSet();
  cs.add('a-1', 'b-1', 0.97, 'LLDP');
  cs.add('a-1', 'b-1', 0.85, 'MAC');
  cs.add('a-1', 'b-1', 0.85, 'MAC');
  cs.add('a-1', 'b-1', 0.97, 'LLDP');
  assert.equal(cs.values()[0].confidence, 0.99); // sempre max+0.02, mai 0.97+N*0.02
  assert.equal(cs.values()[0].confidence, 0.99); // values() richiamabile senza side-effect
});

test('createCandidateSet GAP1: label fusa in input (server) resta trusted-family', () => {
  // Il client ri-aggiunge i suggestedLinks del server (gia' fusi come
  // 'LLDP+MAC') nel proprio cset insieme a nuove evidenze MAC: la label
  // fusa appartiene alla famiglia trusted -> nessun doppio boost ne'
  // degradazione a inferito.
  const cs = createCandidateSet();
  cs.add('a-1', 'b-1', 0.99, 'LLDP+MAC');
  cs.add('a-1', 'b-1', 0.85, 'MAC');
  const v = cs.values()[0];
  assert.equal(v.protocol, 'LLDP+MAC');
  assert.equal(v.confidence, 0.99); // cap, non 1.01
});

test('createCandidateSet: scarta input invalidi (vuoti / self-link)', () => {
  const cs = createCandidateSet();
  cs.add('', 'b-1', 0.9, 'MAC');
  cs.add('a-1', '', 0.9, 'MAC');
  cs.add('a-1', 'a-1', 0.9, 'MAC'); // self-link
  assert.equal(cs.size(), 0);
});

test('createCandidateSet: protocollo di default AUTO; values preserva le coppie', () => {
  const cs = createCandidateSet();
  cs.add('a-1', 'b-1', 0.9);          // proto omesso -> AUTO
  cs.add('c-1', 'd-1', 0.8, 'CDP');
  assert.equal(cs.size(), 2);
  assert.equal(cs.values().find(c => c.src === 'a-1').protocol, 'AUTO');
});

// ============================================================
// C — funzioni pure LLDP/CDP (matchNodeByIdent, findPortByIfName, buildNeighborCandidates)
// ============================================================

// ---- matchNodeByIdent -------------------------------------------------------

test('matchNodeByIdent: priorità P1>P2>P3>P4', () => {
  const nodes = [
    { id:'sw1', hostname:'sw1.example.lan', name:'Core Switch', ip:'10.0.0.1' },
    { id:'sw2', hostname:'',             name:'sw1.example.lan', ip:'10.0.0.2' }, // P2 match su name
    { id:'sw3', hostname:'sw3.example.lan', name:'Switch 3',    ip:'10.0.0.3' },
    { id:'rtr', hostname:'',             name:'Router',       ip:'10.0.0.100' },
  ];
  // P1: exact hostname
  assert.equal(matchNodeByIdent('sw1.example.lan', null, nodes)?.id, 'sw1');
  // P2: exact name (quando hostname non c'è)
  assert.equal(matchNodeByIdent('sw1.example.lan', null, [nodes[1]])?.id, 'sw2');
  // P3: short-name (ignora dominio)
  assert.equal(matchNodeByIdent('sw3', null, nodes)?.id, 'sw3');
  // P4: IP
  assert.equal(matchNodeByIdent('', '10.0.0.100', nodes)?.id, 'rtr');
  // Nessun match
  assert.equal(matchNodeByIdent('unknown', '9.9.9.9', nodes), null);
  // Input vuoti
  assert.equal(matchNodeByIdent('', '', nodes), null);
});

test('matchNodeByIdent: IP in integration.host', () => {
  const nodes = [
    { id:'fw1', hostname:'', name:'Firewall', ip:'', integration:{ host:'192.168.1.254' } },
  ];
  assert.equal(matchNodeByIdent('', '192.168.1.254', nodes)?.id, 'fw1');
});

// ---- buildPortIndex / findPortByIfName --------------------------------------

const SAMPLE_PORTS = {
  'sw1-1': { ifName:'GigabitEthernet0/1', alias:'uplink-core' },
  'sw1-2': { ifName:'GigabitEthernet0/2', alias:'' },
  'sw1-3': { ifName:'Port-channel1',      alias:'' },
  'sw1-4': { ifName:'gi4',                alias:'' },   // short form già normalizzata
};

test('buildPortIndex: struttura base', () => {
  const idx = buildPortIndex(SAMPLE_PORTS);
  assert.ok(Array.isArray(idx.ports['sw1']));
  assert.equal(idx.ports['sw1'].length, 4);
  assert.ok(idx.ports['sw1'].every(e => e.portId && e.ifName !== undefined));
});

test('buildPortIndex: usa il nodeId noto piu lungo per i PID con trattini', () => {
  const idx = buildPortIndex({
    'nb-dev-100-logical-123': { ifName: 'Gi0/1' },
  }, {}, ['nb-dev-100', 'nb-dev-100-logical']);
  assert.equal(idx.ports['nb-dev-100-logical'][0].portId, 'nb-dev-100-logical-123');
});

test('findPortByIfName: match exact (raw)', () => {
  const idx = buildPortIndex(SAMPLE_PORTS);
  assert.equal(findPortByIfName('sw1', 'GigabitEthernet0/1', idx), 'sw1-1');
});

test('findPortByIfName: match normalized vendor-neutral (Gi0/1 → GigabitEthernet0/1)', () => {
  const idx = buildPortIndex(SAMPLE_PORTS);
  // "Gi0/1" normalizzato → "0/1"; "GigabitEthernet0/1" normalizzato → "0/1" → match
  assert.equal(findPortByIfName('sw1', 'Gi0/1', idx), 'sw1-1');
  assert.equal(findPortByIfName('sw1', 'Te0/2', idx), 'sw1-2'); // TenGig fallback numOnly
});

test('findPortByIfName: match su alias', () => {
  const idx = buildPortIndex(SAMPLE_PORTS);
  assert.equal(findPortByIfName('sw1', 'uplink-core', idx), 'sw1-1');
});

test('findPortByIfName: MAC come ifName -> null (subtype MAC non abbinabile)', () => {
  const idx = buildPortIndex(SAMPLE_PORTS);
  assert.equal(findPortByIfName('sw1', 'aa:bb:cc:dd:ee:ff', idx), null);
});

test('findPortByIfName: nodo senza porte -> null', () => {
  const idx = buildPortIndex(SAMPLE_PORTS);
  assert.equal(findPortByIfName('sw99', 'Gi0/1', idx), null);
});

test('findPortByIfName: LAG logico (Port-channel1 / po1)', () => {
  const idx = buildPortIndex(SAMPLE_PORTS);
  assert.equal(findPortByIfName('sw1', 'Port-channel1', idx), 'sw1-3');
  assert.equal(findPortByIfName('sw1', 'Po1',           idx), 'sw1-3');
});

// REGRESSIONE (uplink reale, es. Zyxel GS1900): la FDB impara i MAC sull'aggregato
// "LAG1"; un aggregato NON deve risolversi alla porta FISICA che condivide il numero
// (porta 1) via il fallback numerico. Vendor-neutral: vale per Po/ae/Eth-Trunk/bond…
const PORTS_PHYS_ONLY = {
  'sw3-1': { ifName:'GigabitEthernet1', alias:'' },   // porta FISICA n.1
  'sw3-3': { ifName:'GigabitEthernet3', alias:'' },
  'sw3-6': { ifName:'GigabitEthernet6', alias:'' },
};
test('findPortByIfName: un aggregato (LAG1/Po1/ae1) NON cade sulla porta fisica 1', () => {
  const idx = buildPortIndex(PORTS_PHYS_ONLY);
  // Nessun LAG modellato → non risolto (mai la porta fisica 1, che è down/altro).
  assert.equal(findPortByIfName('sw3', 'LAG1', idx), null);
  assert.equal(findPortByIfName('sw3', 'Po1',  idx), null);
  assert.equal(findPortByIfName('sw3', 'ae1',  idx), null);
  // Controprova: una porta fisica normale continua a risolversi.
  assert.equal(findPortByIfName('sw3', 'Gi3', idx), 'sw3-3');
});

test('findPortByIfName: LAG con porte-membro (lagId) → prima porta membro, non la fisica 1', () => {
  const idx = buildPortIndex({
    'sw3-1': { ifName:'GigabitEthernet1' },              // fisica 1 (trappola)
    'sw3-3': { ifName:'GigabitEthernet3', lagId:1 },     // membro LAG1
    'sw3-6': { ifName:'GigabitEthernet6', lagId:1 },     // membro LAG1
  });
  assert.equal(findPortByIfName('sw3', 'LAG1', idx), 'sw3-3');   // uplink reale, membro più basso
});

// ---- buildMacIndex ----------------------------------------------------------

test('buildMacIndex: nodi e porte', () => {
  const nodes = [
    { id:'sw1', mac:'00:11:22:33:44:55' },
    { id:'sw2', mac:'' },
  ];
  const ports = {
    'sw2-1': { mac:'aa:bb:cc:dd:ee:ff', ifName:'Gi0/1' },
    'sw2-2': { mac:'',                  ifName:'Gi0/2' },
  };
  const idx = buildMacIndex(nodes, ports);
  assert.equal(idx['00:11:22:33:44:55'], 'sw1');
  assert.equal(idx['aa:bb:cc:dd:ee:ff'], 'sw2');
  assert.ok(!idx['']);  // MAC vuoto non indicizzato
});

test('buildPortMacIndex: MAC porta -> nodeId/portId', () => {
  const ports = {
    'sw2-1': { mac:'aa:bb:cc:dd:ee:ff', ifName:'Gi0/1' },
    'sw2-2': { mac:'00:00:00:00:00:00', ifName:'Gi0/2' },
  };
  const idx = buildPortMacIndex(ports);
  assert.deepEqual(idx['aa:bb:cc:dd:ee:ff'], { nodeId:'sw2', portId:'sw2-1' });
  assert.equal(idx['00:00:00:00:00:00'], undefined);
});

// ---- buildNeighborCandidates ------------------------------------------------

test('buildNeighborCandidates: LLDP exact match -> conf 0.97', () => {
  const nodes = [
    { id:'sw1', hostname:'sw1', name:'SW1', ip:'10.0.0.1', ports:24 },
    { id:'sw2', hostname:'sw2', name:'SW2', ip:'10.0.0.2', ports:24 },
  ];
  const ports = {
    'sw1-1': { ifName:'GigabitEthernet0/1' },
    'sw1-2': { ifName:'GigabitEthernet0/2' },
    'sw2-1': { ifName:'GigabitEthernet0/1' },
  };
  const idx = buildPortIndex(ports);
  const neighbors = [
    { protocol:'LLDP', remoteDevice:'sw2', remoteIP:'10.0.0.2',
      localPort:'GigabitEthernet0/1', remotePort:'GigabitEthernet0/1' },
  ];
  const cset = buildNeighborCandidates('sw1', neighbors, nodes, idx);
  assert.equal(cset.size(), 1);
  const c = cset.values()[0];
  assert.equal(c.confidence, 0.97);
  assert.equal(c.protocol, 'LLDP');
  assert.ok(c.src === 'sw1-1' || c.dst === 'sw1-1');
  assert.ok(c.src === 'sw2-1' || c.dst === 'sw2-1');
});

test('buildNeighborCandidates: CDP -> conf 0.90', () => {
  const nodes = [
    { id:'rtr1', hostname:'rtr1', name:'Router1', ip:'10.0.0.1', ports:4 },
    { id:'sw1',  hostname:'sw1',  name:'SW1',     ip:'10.0.0.2', ports:24 },
  ];
  const ports = {
    'rtr1-1': { ifName:'GigabitEthernet0/0' },
    'sw1-2':  { ifName:'GigabitEthernet0/2' },
  };
  const idx = buildPortIndex(ports);
  const neighbors = [
    { protocol:'CDP', remoteDevice:'sw1', remoteIP:'10.0.0.2',
      localPort:'GigabitEthernet0/0', remotePort:'GigabitEthernet0/2' },
  ];
  const cset = buildNeighborCandidates('rtr1', neighbors, nodes, idx);
  assert.equal(cset.size(), 1);
  assert.equal(cset.values()[0].confidence, 0.90);
  assert.equal(cset.values()[0].protocol, 'CDP');
});

test('buildNeighborCandidates: nodo remoto sconosciuto -> saltato', () => {
  const nodes = [{ id:'sw1', hostname:'sw1', name:'SW1', ip:'10.0.0.1', ports:24 }];
  const idx = buildPortIndex({ 'sw1-1': { ifName:'Gi0/1' } });
  const neighbors = [
    { protocol:'LLDP', remoteDevice:'unknown-device', remoteIP:'9.9.9.9',
      localPort:'Gi0/1', remotePort:'Gi0/1' },
  ];
  const cset = buildNeighborCandidates('sw1', neighbors, nodes, idx);
  assert.equal(cset.size(), 0);
});

test('buildNeighborCandidates: endpoint a porta singola -> fallback ${id}-1', () => {
  const nodes = [
    { id:'sw1', hostname:'sw1', name:'SW1', ip:'10.0.0.1', ports:24 },
    { id:'pc1', hostname:'pc1', name:'PC1', ip:'10.0.0.50', ports:1 }, // 1 porta
  ];
  const ports = {
    'sw1-3': { ifName:'GigabitEthernet0/3' },
    // pc1 non ha porte nel progetto → fallback pc1-1
  };
  const idx = buildPortIndex(ports);
  const neighbors = [
    { protocol:'LLDP', remoteDevice:'pc1', remoteIP:'10.0.0.50',
      localPort:'GigabitEthernet0/3', remotePort:'Gi0/0' }, // remotePort non risolvibile
  ];
  const cset = buildNeighborCandidates('sw1', neighbors, nodes, idx);
  assert.equal(cset.size(), 1);
  const c = cset.values()[0];
  assert.ok(c.src === 'pc1-1' || c.dst === 'pc1-1', 'fallback porta singola deve usare pc1-1');
});

test('buildNeighborCandidates: gateway MULTI-PORTA con chassis-id MAC -> agganciato ma DEDOTTO (da confermare)', () => {
  // Caso reale: il router/gateway ha 5 porte e l'LLDP lo annuncia col chassis-MAC
  // (porta remota non risolvibile). Prima veniva SCARTATO (fallback solo a 1 porta);
  // ora si aggancia alla prima porta libera del nodo remoto (router-1) MA la porta
  // remota è una NOSTRA inferenza → il link NON è LLDP autorevole: nasce dedotto
  // ('INFERRED', conf < 0.90) così linkState() lo mostra "da confermare".
  const GW_MAC = 'd4:1a:d1:82:11:20';
  const nodes = [
    { id: 'gs', hostname: 'GS1900', name: 'GS1900', ip: '192.168.1.100', ports: 24 },
    { id: 'router', hostname: '', name: '', ip: '', ports: 5, mac: GW_MAC }, // gateway documentato, 5 porte
  ];
  const ports = { 'gs-23': { ifName: 'GigabitEthernet23' } };
  const idx = buildPortIndex(ports);
  const macIndex = buildMacIndex(nodes, {});
  const neighbors = [
    { protocol: 'LLDP', remoteDevice: GW_MAC, remoteMac: GW_MAC, remoteIP: '',
      localPort: 'GigabitEthernet23', remotePort: GW_MAC.toUpperCase() }, // porta remota = MAC → irrisolvibile
  ];
  const cset = buildNeighborCandidates('gs', neighbors, nodes, idx, macIndex);
  assert.equal(cset.size(), 1, 'il gateway multi-porta NON deve più essere scartato');
  const c = cset.values()[0];
  assert.ok((c.src === 'gs-23' && c.dst === 'router-1') || (c.src === 'router-1' && c.dst === 'gs-23'),
    'cavo GS1900 porta 23 ↔ router porta 1');
  assert.equal(c.protocol, 'INFERRED', 'porta remota dedotta → NON etichettato LLDP');
  assert.ok(c.confidence >= 0.80 && c.confidence < 0.90, 'sopra soglia auto (0.80), sotto trusted (0.90)');
  // Il link risultante deve classificarsi "da confermare" (banner giallo).
  assert.equal(linkState({ autoLinked: true, confidence: c.confidence, protocol: c.protocol }).key, 'ambiguous');
});

test('buildNeighborCandidates: due vicini multi-porta sullo stesso nodo -> porte remote distinte (no collisione)', () => {
  const R_MAC = 'aa:bb:cc:00:00:99';
  const nodes = [
    { id: 'sw', hostname: 'SW', name: 'SW', ip: '10.0.0.1', ports: 24 },
    { id: 'rt', hostname: '', name: '', ip: '', ports: 8, mac: R_MAC },
  ];
  const ports = { 'sw-1': { ifName: 'Gi1' }, 'sw-2': { ifName: 'Gi2' } };
  const idx = buildPortIndex(ports);
  const macIndex = buildMacIndex(nodes, {});
  const neighbors = [
    { protocol: 'LLDP', remoteDevice: R_MAC, remoteMac: R_MAC, remoteIP: '', localPort: 'Gi1', remotePort: R_MAC.toUpperCase() },
    { protocol: 'LLDP', remoteDevice: R_MAC, remoteMac: R_MAC, remoteIP: '', localPort: 'Gi2', remotePort: R_MAC.toUpperCase() },
  ];
  const cset = buildNeighborCandidates('sw', neighbors, nodes, idx, macIndex);
  const dsts = cset.values().map(c => (c.src.indexOf('rt-') === 0 ? c.src : c.dst)).sort();
  assert.deepEqual(dsts, ['rt-1', 'rt-2'], 'le due porte remote di fallback sono distinte');
});

test('buildNeighborCandidates: fallback MAC per nodo senza hostname/IP', () => {
  const nodes = [
    { id:'sw1', hostname:'sw1', name:'SW1', ip:'10.0.0.1', ports:24 },
    { id:'sw2', hostname:'',    name:'',    ip:'',          ports:24, mac:'00:aa:bb:cc:dd:ee' },
  ];
  const ports = {
    'sw1-1': { ifName:'Gi0/1' },
    'sw2-1': { ifName:'Gi0/1' },
  };
  const idx    = buildPortIndex(ports);
  const macIdx = buildMacIndex(nodes, ports);
  const neighbors = [
    { protocol:'LLDP', remoteDevice:'00:aa:bb:cc:dd:ee', remoteIP:'',
      remoteMac:'00:aa:bb:cc:dd:ee',
      localPort:'Gi0/1', remotePort:'Gi0/1' },
  ];
  const cset = buildNeighborCandidates('sw1', neighbors, nodes, idx, macIdx);
  assert.equal(cset.size(), 1, 'il fallback MAC deve trovare sw2');
});

test('buildFdbCandidates: MAC FDB verso porta nota del progetto', () => {
  const nodes = [
    { id:'sw1', type:'switch', hostname:'sw1', name:'SW1', ip:'10.0.0.1', ports:24, isActive:true },
    { id:'sw2', type:'switch', hostname:'sw2', name:'SW2', ip:'10.0.0.2', ports:24, isActive:true },
  ];
  const ports = {
    'sw1-1': { ifName:'Gi0/1' },
    'sw2-1': { ifName:'Gi0/1', mac:'00:aa:bb:cc:dd:ee' },
  };
  const idx = buildPortIndex(ports);
  const portMacIdx = buildPortMacIndex(ports);
  const res = buildFdbCandidates('sw1', { '00:aa:bb:cc:dd:ee':'Gi0/1' }, {}, nodes, idx, portMacIdx);
  assert.equal(res.cset.size(), 1);
  const c = res.cset.values()[0];
  assert.equal(c.protocol, 'MAC');
  assert.equal(c.confidence, 0.85);   // GAP 3: 1 solo MAC sulla porta -> 0.85
  assert.ok(c.src === 'sw1-1' || c.dst === 'sw1-1');
  assert.ok(c.src === 'sw2-1' || c.dst === 'sw2-1');
});

test('buildFdbCandidates GAP2: FDB + ifPhysAddress + ARP concordi -> MAC+ARP boost', () => {
  const nodes = [
    { id:'sw1', type:'switch', hostname:'sw1', ip:'10.0.0.1', ports:24, isActive:true },
    { id:'sw2', type:'switch', hostname:'sw2', ip:'10.0.0.2', ports:24, isActive:true },
  ];
  const ports = {
    'sw1-1': { ifName:'Gi0/1' },
    'sw2-1': { ifName:'Gi0/1', mac:'00:aa:bb:cc:dd:ee' },
  };
  const idx = buildPortIndex(ports);
  const portMacIdx = buildPortMacIndex(ports);
  // ARP: il MAC risolve all'IP di sw2 -> terza evidenza concorde
  const res = buildFdbCandidates(
    'sw1',
    { '00:aa:bb:cc:dd:ee':'Gi0/1' },
    { '00:aa:bb:cc:dd:ee':'10.0.0.2' },
    nodes, idx, portMacIdx
  );
  const c = res.cset.values()[0];
  assert.equal(c.protocol, 'MAC+ARP');
  assert.equal(c.confidence, 0.90);   // 0.85 + 0.05
});

test('buildFdbCandidates GAP2: ARP che punta a un ALTRO nodo -> nessun boost', () => {
  const nodes = [
    { id:'sw1', type:'switch', hostname:'sw1', ip:'10.0.0.1', ports:24, isActive:true },
    { id:'sw2', type:'switch', hostname:'sw2', ip:'10.0.0.2', ports:24, isActive:true },
    { id:'sw3', type:'switch', hostname:'sw3', ip:'10.0.0.3', ports:24, isActive:true },
  ];
  const ports = {
    'sw1-1': { ifName:'Gi0/1' },
    'sw2-1': { ifName:'Gi0/1', mac:'00:aa:bb:cc:dd:ee' },
  };
  const idx = buildPortIndex(ports);
  const portMacIdx = buildPortMacIndex(ports);
  const res = buildFdbCandidates(
    'sw1',
    { '00:aa:bb:cc:dd:ee':'Gi0/1' },
    { '00:aa:bb:cc:dd:ee':'10.0.0.3' },  // contraddizione: ip di sw3
    nodes, idx, portMacIdx
  );
  const c = res.cset.values()[0];
  assert.equal(c.protocol, 'MAC');     // niente boost su evidenze discordi
  assert.equal(c.confidence, 0.85);
});

test('buildFdbCandidates GAP3: soglie graduate 2 MAC -> 0.80, 3 MAC -> 0.68', () => {
  const nodes = [
    { id:'sw1', type:'switch', hostname:'sw1', ip:'10.0.0.1', ports:24, isActive:true },
    { id:'sw2', type:'switch', hostname:'sw2', ip:'10.0.0.2', ports:24, isActive:true },
  ];
  const ports = {
    'sw1-1': { ifName:'Gi0/1' },
    'sw2-1': { ifName:'Gi0/1', mac:'00:aa:bb:cc:dd:ee' },
  };
  const idx = buildPortIndex(ports);
  const portMacIdx = buildPortMacIndex(ports);
  // 2 MAC sulla porta
  const r2 = buildFdbCandidates('sw1', {
    '00:aa:bb:cc:dd:ee':'Gi0/1',
    '00:00:00:00:00:99':'Gi0/1',
  }, {}, nodes, idx, portMacIdx);
  assert.equal(r2.cset.values()[0].confidence, 0.80);
  // 3 MAC sulla porta -> sospetto mini-switch, sotto soglia auto-create
  const r3 = buildFdbCandidates('sw1', {
    '00:aa:bb:cc:dd:ee':'Gi0/1',
    '00:00:00:00:00:98':'Gi0/1',
    '00:00:00:00:00:99':'Gi0/1',
  }, {}, nodes, idx, portMacIdx);
  assert.equal(r3.cset.values()[0].confidence, 0.68);
});

test('buildFdbCandidates GAP3: porta shared-segment (>4 MAC) -> ZERO candidati punto-punto', () => {
  const nodes = [
    { id:'sw1', type:'switch', hostname:'sw1', ip:'10.0.0.1', ports:24, isActive:true },
    { id:'sw2', type:'switch', hostname:'sw2', ip:'10.0.0.2', ports:24, isActive:true },
    { id:'pc1', type:'pc', hostname:'pc1', ip:'10.0.0.50', ports:1, isLeafEndpoint:true },
  ];
  const ports = {
    'sw1-10': { ifName:'Gi0/10' },
    'sw2-1':  { ifName:'Gi0/1', mac:'00:aa:bb:cc:dd:ee' },
  };
  const idx = buildPortIndex(ports);
  const portMacIdx = buildPortMacIndex(ports);
  // 6 MAC sulla stessa porta: dietro c'e' uno switch non gestito.
  // Anche se uno dei MAC matcha una porta nota (sw2-1) e un altro risolve
  // via ARP a un endpoint (pc1), NESSUN link punto-punto va inferito:
  // sono tutti DIETRO il segmento, non collegati direttamente.
  const fdb = {
    '00:aa:bb:cc:dd:ee':'Gi0/10',  // matcherebbe sw2-1 via portMacIndex
    '00:11:22:33:44:55':'Gi0/10',  // matcherebbe pc1 via ARP
    '00:00:00:00:00:03':'Gi0/10',
    '00:00:00:00:00:04':'Gi0/10',
    '00:00:00:00:00:05':'Gi0/10',
    '00:00:00:00:00:06':'Gi0/10',
  };
  const res = buildFdbCandidates(
    'sw1', fdb,
    { '00:11:22:33:44:55':'10.0.0.50' },
    nodes, idx, portMacIdx
  );
  assert.equal(res.cset.size(), 0, 'nessun candidato da porta shared-segment');
  assert.equal(res.sharedSegments.length, 1, 'evidenza shared-segment preservata');
  assert.equal(res.sharedSegments[0].portId, 'sw1-10');
});

test('buildFdbCandidates UPLINK: router documentato su porta affollata -> cablato (target uplink, no LLDP)', () => {
  // Caso reale: il router (trovato in scansione, aggiunto come router, MAC noto)
  // ha il suo MAC appreso su una porta con TANTI MAC (l'uplink). Prima: scartato
  // (>4 = shared-segment). Ora: è il device diretto (target dell'uplink).
  const GW = 'd4:1a:d1:82:11:20';
  const nodes = [
    { id:'gs', type:'switch', hostname:'GS1900', ip:'192.168.1.100', ports:24, isActive:true },
    { id:'router', type:'router', hostname:'router', ip:'192.168.1.1', ports:5, mac:GW }, // documentato
  ];
  const ports = { 'gs-23': { ifName:'GigabitEthernet23' } };
  const idx = buildPortIndex(ports);
  const portMacIdx = buildPortMacIndex(ports);
  // 8 MAC sulla porta 23: il router + 7 device OLTRE di lui (transito).
  const fdb = {
    [GW]: 'GigabitEthernet23',
    '40:9f:38:6e:0f:99':'GigabitEthernet23', '4c:bc:e9:aa:e5:ca':'GigabitEthernet23',
    'f0:03:8c:d5:88:14':'GigabitEthernet23', 'f4:39:09:62:f2:46':'GigabitEthernet23',
    'f4:bf:80:da:ed:dc':'GigabitEthernet23', 'f4:f5:e8:50:32:32':'GigabitEthernet23',
    '00:04:4b:b4:b0:d4':'GigabitEthernet23',
  };
  const res = buildFdbCandidates('gs', fdb, {}, nodes, idx, portMacIdx);
  assert.equal(res.cset.size(), 1, 'esattamente 1 candidato: il router (gli altri 7 sono transito)');
  const c = res.cset.values()[0];
  assert.ok((c.src === 'gs-23' && c.dst === 'router-1') || (c.src === 'router-1' && c.dst === 'gs-23'),
    'router cablato alla porta uplink 23');
  assert.equal(c.protocol, 'MAC-UPLINK');
  assert.equal(res.sharedSegments.length, 1, 'la porta resta segnalata come segmento (7 MAC oltre)');
});

test('buildFdbCandidates UPLINK: DUE infra documentati sulla stessa porta -> ambiguo, nessun cavo', () => {
  const A = 'aa:aa:aa:00:00:01', B = 'bb:bb:bb:00:00:02';
  const nodes = [
    { id:'gs', type:'switch', hostname:'GS', ip:'10.0.0.1', ports:24, isActive:true },
    { id:'r1', type:'router', hostname:'r1', ip:'10.0.0.2', ports:5, mac:A },
    { id:'sw2', type:'switch', hostname:'sw2', ip:'10.0.0.3', ports:24, mac:B, isActive:true },
  ];
  const ports = { 'gs-5': { ifName:'Gi5' } };
  const idx = buildPortIndex(ports);
  const fdb = { [A]:'Gi5', [B]:'Gi5', '00:00:00:00:00:03':'Gi5', '00:00:00:00:00:04':'Gi5', '00:00:00:00:00:05':'Gi5' };
  const res = buildFdbCandidates('gs', fdb, {}, nodes, idx, buildPortMacIndex(ports));
  assert.equal(res.cset.size(), 0, 'due infra sulla porta = ambiguo → non si indovina, resta segmento');
});

test('buildFdbCandidates UPLINK: endpoint multi-porta (NAS 2 porte) sul LAG NON crea falsa ambiguità → switch agganciato', () => {
  // Caso reale GS1900/LAG1: sull'interfaccia aggregata LAG1 sono appresi il MAC del
  // GS1200 (switch, infra) + un NAS Synology a 2 porte + una stampante. Il NAS NON
  // deve contare come "infra" (host terminale, anche se multi-porta per NIC teaming):
  // solo lo switch inoltra → nessuna ambiguità, il GS1200 si aggancia come uplink sulla
  // prima porta membro. Prima: isLeafEndpointNode(NAS 2 porte)=false → il NAS contava
  // come infra → set.size=2 → ambiguo → nessun cavo (bug).
  const SW = 'aa:aa:aa:00:00:01', NAS = '00:11:32:8f:53:51', PRN = '18:60:24:78:37:0b';
  const nodes = [
    { id:'gs', type:'switch', hostname:'GS1900', ip:'192.168.1.100', ports:26, isActive:true },
    { id:'gs1200', type:'switch', hostname:'GS1200', ip:'192.168.1.98', ports:8, mac:SW, isActive:true },
    { id:'nas', type:'nas', hostname:'NAS', ip:'192.168.1.120', ports:2, mac:NAS, isActive:true },
    { id:'prn', type:'printer', hostname:'PRN', ip:'192.168.1.178', ports:1, mac:PRN, isLeafEndpoint:true },
  ];
  const ports = { 'gs-3': { ifName:'GigabitEthernet3', lagId:1, lagGroup:'snmp-lag-gs-1' } };
  const idx = buildPortIndex(ports, { 'snmp-lag-gs-1':'LAG1' });
  const fdb = { [SW]:'LAG1', [NAS]:'LAG1', [PRN]:'LAG1' };   // MAC appresi sull'aggregato
  const res = buildFdbCandidates('gs', fdb, {}, nodes, idx, buildPortMacIndex(ports));
  const cands = res.cset.values();
  assert.equal(cands.length, 1, 'un solo candidato: il GS1200 (NAS/stampante = host, non infra)');
  const c = cands[0];
  assert.ok((c.src === 'gs-3' && c.dst === 'gs1200-1') || (c.src === 'gs1200-1' && c.dst === 'gs-3'),
    'GS1200 agganciato alla prima porta membro del LAG (gs-3)');
  assert.equal(c.protocol, 'MAC-UPLINK');
  assert.equal(linkState({ autoLinked:true, confidence:c.confidence, protocol:c.protocol }).key, 'ambiguous', 'link "da confermare"');
});

test('buildFdbCandidates: ARP+FDB verso endpoint a porta singola', () => {
  const nodes = [
    { id:'sw1', type:'switch', hostname:'sw1', name:'SW1', ip:'10.0.0.1', ports:24, isActive:true },
    { id:'pc1', type:'pc', hostname:'pc1', name:'PC1', ip:'10.0.0.50', ports:1, isLeafEndpoint:true },
  ];
  const ports = {
    'sw1-3': { ifName:'Gi0/3' },
  };
  const idx = buildPortIndex(ports);
  const res = buildFdbCandidates(
    'sw1',
    { '00:11:22:33:44:55':'Gi0/3' },
    { '00:11:22:33:44:55':'10.0.0.50' },
    nodes,
    idx,
    {}
  );
  assert.equal(res.cset.size(), 1);
  const c = res.cset.values()[0];
  assert.equal(c.protocol, 'ARP-MAC');
  assert.ok(c.src === 'pc1-1' || c.dst === 'pc1-1');
});

test('buildFdbCandidates: shared segment hint su porta con molti MAC', () => {
  const nodes = [
    { id:'sw1', type:'switch', hostname:'sw1', name:'SW1', ip:'10.0.0.1', ports:24, isActive:true },
  ];
  const ports = {
    'sw1-10': { ifName:'Gi0/10' },
  };
  const fdb = {
    '00:00:00:00:00:01':'Gi0/10',
    '00:00:00:00:00:02':'Gi0/10',
    '00:00:00:00:00:03':'Gi0/10',
    '00:00:00:00:00:04':'Gi0/10',
    '00:00:00:00:00:05':'Gi0/10',
  };
  const idx = buildPortIndex(ports);
  const res = buildFdbCandidates('sw1', fdb, {}, nodes, idx, {});
  assert.equal(res.sharedSegments.length, 1);
  assert.equal(res.sharedSegments[0].portId, 'sw1-10');
  assert.equal(res.sharedSegments[0].reason, 'shared-segment');
  assert.equal(res.sharedSegments[0].macCount, 5);
});

test('buildFdbCandidates: opts.isVirtualMac salta link per MAC virtuali (VMware/Docker)', () => {
  const nodes = [
    { id:'sw1', type:'switch', hostname:'sw1', ip:'10.0.0.1', ports:24, isActive:true },
    { id:'sv1', type:'server', hostname:'esxi1', ip:'10.0.0.50', ports:1, isLeafEndpoint:true },
  ];
  const ports = {
    'sw1-3': { ifName:'Gi0/3' },
  };
  const idx = buildPortIndex(ports);

  // Without the predicate: VMware MAC 00:50:56:* generates an ARP-MAC link
  const baseline = buildFdbCandidates(
    'sw1',
    { '00:50:56:aa:bb:cc':'Gi0/3' },
    { '00:50:56:aa:bb:cc':'10.0.0.50' },
    nodes, idx, {},
  );
  assert.equal(baseline.cset.size(), 1, 'baseline should generate a link');

  // With the predicate: VMware MAC is filtered → no candidate generated
  const filtered = buildFdbCandidates(
    'sw1',
    { '00:50:56:aa:bb:cc':'Gi0/3' },
    { '00:50:56:aa:bb:cc':'10.0.0.50' },
    nodes, idx, {},
    { isVirtualMac: m => /^00:50:56/i.test(m) }
  );
  assert.equal(filtered.cset.size(), 0, 'virtual MAC should not drive any link');
});

test('buildFdbCandidates: virtual MAC non gonfia il counter shared-segment', () => {
  const nodes = [
    { id:'sw1', type:'switch', hostname:'sw1', ip:'10.0.0.1', ports:24, isActive:true },
  ];
  const ports = {
    'sw1-10': { ifName:'Gi0/10' },
  };
  // 50 Docker veth MAC + 1 real physical MAC on the same port: without the
  // predicate the shared-segment heuristic fires; with it, physical count
  // drops below threshold and the segment is reported with the breakdown.
  const fdb = {};
  for (let i = 1; i <= 50; i++) {
    const lastByte = i.toString(16).padStart(2, '0');
    fdb[`02:42:ac:11:00:${lastByte}`] = 'Gi0/10';
  }
  fdb['aa:bb:cc:dd:ee:ff'] = 'Gi0/10';
  const idx = buildPortIndex(ports);

  const withVirtual = buildFdbCandidates(
    'sw1', fdb, {}, nodes, idx, {},
    { isVirtualMac: m => /^02:42:/i.test(m) }
  );
  assert.equal(withVirtual.sharedSegments.length, 0,
    'when only 1 physical MAC remains the shared segment should not be raised');
});

test('buildFdbCandidates: shared-segment expone physicalMacCount/virtualMacCount', () => {
  const nodes = [
    { id:'sw1', type:'switch', hostname:'sw1', ip:'10.0.0.1', ports:24, isActive:true },
  ];
  const ports = {
    'sw1-10': { ifName:'Gi0/10' },
  };
  // 10 Docker MACs + 10 real MACs → real shared segment (10 > 4) + breakdown
  const fdb = {};
  for (let i = 1; i <= 10; i++) {
    const hex = i.toString(16).padStart(2, '0');
    fdb[`02:42:00:00:00:${hex}`] = 'Gi0/10';     // virtual
    fdb[`aa:bb:00:00:00:${hex}`] = 'Gi0/10';     // physical
  }
  const idx = buildPortIndex(ports);
  const res = buildFdbCandidates(
    'sw1', fdb, {}, nodes, idx, {},
    { isVirtualMac: m => /^02:42:/i.test(m) }
  );
  assert.equal(res.sharedSegments.length, 1);
  const seg = res.sharedSegments[0];
  assert.equal(seg.macCount, 20);
  assert.equal(seg.virtualMacCount, 10);
  assert.equal(seg.physicalMacCount, 10);
});

// ── S2.4 (audit 2026-07-20): short-name ambiguo → nessun match ──────────────
test('matchNodeByIdent: short-name ambiguo (2+ nodi) → null, non first-wins', () => {
  const nodes = [
    { id: 'a', name: 'gw.siteA', hostname: 'gw.sitea.lan', ip: '10.1.0.1' },
    { id: 'b', name: 'gw.siteB', hostname: 'gw.siteb.lan', ip: '10.2.0.1' },
  ];
  // Il vicino annuncia solo "gw": due candidati → nessun aggancio a 0.97.
  assert.equal(matchNodeByIdent('gw', '', nodes), null, 'ambiguo → null');
  // Con l'IP l'ambiguità short-name si risolve via P4.
  assert.equal(matchNodeByIdent('gw', '10.2.0.1', nodes).id, 'b', 'IP scioglie il tie');
  // Exact match vince sempre, anche con short-name ambiguo.
  assert.equal(matchNodeByIdent('gw.sitea.lan', '', nodes).id, 'a');
  // Short-name UNICO continua a funzionare.
  assert.equal(matchNodeByIdent('gw', '', [nodes[0]]).id, 'a');
  // Stesso nodo che matcha sia per hostname che per name NON è "ambiguo".
  const one = [{ id: 'x', name: 'core', hostname: 'core.lan', ip: '10.0.0.2' }];
  assert.equal(matchNodeByIdent('core', '', one).id, 'x');
});

// ── S2.6 / A2 (audit 2026-07-20): un'adiacenza = un solo cavo ───────────────
const { suppressInferredDuplicates } = require('../lib/correlate.js');
const _pn = pid => pid.replace(/-\d+$/, '');

test('A2: doppio cavo + porta fantasma — INFERRED soppresso dal trusted sulla stessa porta', () => {
  // Vista di A: (swA-1 ↔ swB-1) INFERRED 0.82 (porta remota inventata).
  // Vista di B: (swB-3 ↔ swA-1) LLDP 0.97 (adiacenza dichiarata).
  // Stessa adiacenza, pair diversi → prima del fix restavano DUE cavi su swA-1.
  const links = [
    { id: 'l1', src: 'swA-1', dst: 'swB-1', autoLinked: true, protocol: 'INFERRED', confidence: 0.82 },
    { id: 'l2', src: 'swB-3', dst: 'swA-1', autoLinked: true, protocol: 'LLDP', confidence: 0.97 },
  ];
  const r = suppressInferredDuplicates(links, _pn);
  assert.deepEqual(r.removed.map(l => l.id), ['l1'], 'l\'inferito duplicato va rimosso');
  assert.deepEqual(r.links.map(l => l.id), ['l2'], 'il trusted resta');
});

test('A2: anche un link MANUALE copre l\'adiacenza (manual-first), e non è mai rimosso', () => {
  const links = [
    { id: 'm1', src: 'swA-1', dst: 'swB-3' },  // manuale (autoLinked falsy)
    { id: 'l1', src: 'swA-1', dst: 'swB-1', autoLinked: true, protocol: 'INFERRED', confidence: 0.82 },
  ];
  const r = suppressInferredDuplicates(links, _pn);
  assert.deepEqual(r.removed.map(l => l.id), ['l1']);
  assert.deepEqual(r.links.map(l => l.id), ['m1']);
});

test('A2: porte DIVERSE verso lo stesso nodo = link paralleli legittimi, nessuna soppressione', () => {
  // Due cavi reali tra gli stessi switch (ridondanza/LAG): porte locali diverse.
  const links = [
    { id: 'l1', src: 'swA-1', dst: 'swB-3', autoLinked: true, protocol: 'LLDP', confidence: 0.97 },
    { id: 'l2', src: 'swA-2', dst: 'swB-4', autoLinked: true, protocol: 'INFERRED', confidence: 0.82 },
  ];
  const r = suppressInferredDuplicates(links, _pn);
  assert.equal(r.removed.length, 0, 'porta diversa → adiacenza distinta, si conserva');
});

test('A2: inferito SENZA copertura trusted resta (unica evidenza dell\'adiacenza)', () => {
  const links = [
    { id: 'l1', src: 'swA-1', dst: 'swB-1', autoLinked: true, protocol: 'INFERRED', confidence: 0.82 },
    { id: 'l2', src: 'swA-2', dst: 'swC-1', autoLinked: true, protocol: 'LLDP', confidence: 0.97 },  // altro nodo
  ];
  const r = suppressInferredDuplicates(links, _pn);
  assert.equal(r.removed.length, 0);
});

// ---- AUDIT 2026-08-13: fix R2 (LLDP+MAC è trusted) + F4 (parità IPv6) -------
test('suppressInferredDuplicates: un link corroborato LLDP+MAC copre la porta e sopprime il doppione INFERRED', () => {
  const portNodeId = (pid) => String(pid).split('-')[0];
  const links = [
    { id: 'l1', src: 'sw1-1', dst: 'rt1-3', autoLinked: true, protocol: 'LLDP+MAC' }, // adiacenza vera
    { id: 'l2', src: 'sw1-1', dst: 'rt1-9', autoLinked: true, protocol: 'INFERRED' }, // doppione, porta inventata
  ];
  const { removed, links: kept } = suppressInferredDuplicates(links, portNodeId);
  assert.deepEqual(removed.map((l) => l.id), ['l2'], 'il doppione INFERRED va rimosso anche nel caso corroborato');
  assert.deepEqual(kept.map((l) => l.id), ['l1']);
  // due link INFERRED indipendenti (nessuna copertura trusted) non si toccano
  assert.equal(suppressInferredDuplicates(
    [{ id: 'x', src: 'a-1', dst: 'b-1', autoLinked: true, protocol: 'INFERRED' }], portNodeId).removed.length, 0);
});

test('matchNodeByIdent: aggancia per l\'IPv6 di gestione, per identità e non per grafia (F4)', () => {
  const nodes = [{ id: 'rt1', name: 'core', hostname: '', ip: '', ip6: '2001:DB8:0:20:0:0:0:1' }];
  // il vicino annuncia il mgmt v6 in forma canonica: deve agganciare comunque
  assert.equal(matchNodeByIdent('', '2001:db8:0:20::1', nodes)?.id, 'rt1');
  // un v6 diverso non aggancia
  assert.equal(matchNodeByIdent('', '2001:db8:0:20::2', nodes), null);
  // l'IPv4 continua a funzionare
  assert.equal(matchNodeByIdent('', '10.0.0.1', [{ id: 'a', ip: '10.0.0.1' }])?.id, 'a');
});

// ── D2: on-segment si decide con la maschera VERA del collector ─────────────
const { buildArpCandidates } = require('../lib/correlate.js');
// Se un IP è in una rete del collector, la sua ARP locale è autorevole: un host
// che non ha risposto è MORTO e non va resuscitato dall'ARP (spesso stantia) di
// un altro apparato. Il confine veniva assunto /24; ma `os.networkInterfaces()`
// la maschera ce l'ha, e su una /22 metà degli host locali finiva trattata come
// "off-segment" → device morti riproposti come vivi nello Scopri.
test('D2: con la /22 locale un IP di un altro /24 è comunque ON-segment (niente resurrezione)', () => {
  const arp = { 'aa:bb:cc:00:00:01': '10.0.2.50' };   // stesso /22 del collector, altro /24
  const scanSet = new Set(['10.0.2.50']);
  const conMaschera = buildArpCandidates(arp, { scanSet, localPrefixes: ['10.0.0.10/22'] });
  assert.equal(conMaschera.length, 0, 'on-segment per la maschera vera → non resuscitato');
  const conAssunzione = buildArpCandidates(arp, { scanSet, localSubnets: new Set(['10.0.0']) });
  assert.equal(conAssunzione.length, 1, 'con la /24 assunta sembrava off-segment: ecco il difetto');
});

test('D2: un host DAVVERO off-segment resta un candidato (lo scopo dell\'ARP-SNMP)', () => {
  const arp = { 'aa:bb:cc:00:00:02': '192.168.9.7' };
  const out = buildArpCandidates(arp, { scanSet: new Set(['192.168.9.7']), localPrefixes: ['10.0.0.10/22'] });
  assert.equal(out.length, 1, 'dietro un confine L3: è il caso per cui la funzione esiste');
  assert.equal(out[0].mac, 'aa:bb:cc:00:00:02');
});

// ---- porta remota identificata dal MAC (LLDP portIdSubtype = macAddress) -----
// Misurato sul banco il 2026-08-20: un MikroTik annuncia le proprie porte col loro
// MAC invece che col nome. È un'identità ESATTA — se quel MAC sta su una porta del
// nodo remoto, la porta è LETTA dal protocollo, non indovinata.

test('buildNeighborCandidates: porta remota per MAC -> porta ESATTA, link autorevole', () => {
  const PORT_MAC = '50:48:de:00:1f:01';
  const nodes = [
    { id: 'sw',  hostname: 'SW-CORE', name: 'SW-CORE', ports: 24 },
    { id: 'rtr', hostname: 'R-EDGE',  name: 'R-EDGE',  ports: 5 },
  ];
  const ports = {
    'sw-23': { ifName: 'GigabitEthernet23' },
    'rtr-2': { ifName: 'ether2', mac: PORT_MAC.toUpperCase() },
  };
  const idx  = buildPortIndex(ports);
  const pmac = buildPortMacIndex(ports);
  const neighbors = [
    { protocol: 'LLDP', remoteDevice: 'R-EDGE', remoteMac: '', remoteIP: '',
      localPort: 'GigabitEthernet23', remotePort: '', remotePortMac: PORT_MAC.toUpperCase() },
  ];
  const cset = buildNeighborCandidates('sw', neighbors, nodes, idx, buildMacIndex(nodes, ports), pmac);
  assert.equal(cset.size(), 1);
  const c = cset.values()[0];
  assert.ok((c.src === 'sw-23' && c.dst === 'rtr-2') || (c.src === 'rtr-2' && c.dst === 'sw-23'),
    'la porta remota è la 2, quella che porta quel MAC — non la prima libera');
  assert.equal(c.protocol, 'LLDP', 'letta dal protocollo → resta autorevole, non «dedotta»');
  assert.ok(c.confidence >= 0.90);
});

test('buildNeighborCandidates: senza portMacIndex il comportamento resta quello di prima', () => {
  const nodes = [
    { id: 'sw',  hostname: 'SW-CORE', name: 'SW-CORE', ports: 24 },
    { id: 'rtr', hostname: 'R-EDGE',  name: 'R-EDGE',  ports: 5 },
  ];
  const ports = { 'sw-23': { ifName: 'GigabitEthernet23' }, 'rtr-2': { ifName: 'ether2', mac: '50:48:de:00:1f:01' } };
  const neighbors = [
    { protocol: 'LLDP', remoteDevice: 'R-EDGE', remoteMac: '', remoteIP: '',
      localPort: 'GigabitEthernet23', remotePort: '', remotePortMac: '50:48:DE:00:1F:01' },
  ];
  const cset = buildNeighborCandidates('sw', neighbors, nodes, buildPortIndex(ports), {});
  const c = cset.values()[0];
  assert.ok(c.dst === 'rtr-1' || c.src === 'rtr-1', 'prima porta libera: la vecchia deduzione');
  assert.equal(c.protocol, 'INFERRED');
});

test('buildNeighborCandidates: il MAC della porta remota identifica anche l\'APPARATO', () => {
  const PORT_MAC = '50:48:de:00:1f:03';
  const nodes = [
    { id: 'sw',  hostname: 'SW-CORE', name: 'SW-CORE', ports: 24 },
    { id: 'rtr', hostname: '', name: '', ip: '', ports: 5 },   // niente nome, niente IP, niente chassis-MAC
  ];
  const ports = { 'sw-23': { ifName: 'GigabitEthernet23' }, 'rtr-4': { ifName: 'ether4', mac: PORT_MAC } };
  const neighbors = [
    { protocol: 'LLDP', remoteDevice: 'nome-che-nel-documento-non-c-e', remoteMac: '', remoteIP: '',
      localPort: 'GigabitEthernet23', remotePort: '', remotePortMac: PORT_MAC },
  ];
  const cset = buildNeighborCandidates('sw', neighbors, nodes, buildPortIndex(ports),
    buildMacIndex(nodes, ports), buildPortMacIndex(ports));
  assert.equal(cset.size(), 1, 'quella porta è sua: l\'apparato è identificato');
  const c = cset.values()[0];
  assert.ok(c.dst === 'rtr-4' || c.src === 'rtr-4');
});

// ---- vicini che NON diventano un cavo: il motivo si dice ---------------------
// Un vicino scartato in silenzio è indistinguibile da un apparato senza vicini, ed
// è così che i difetti si nascondono: D3 (lldpLocPortNum ≠ ifIndex) è vissuto
// mesi dentro un `if (!src) return`. I motivi restano DISTINTI perché chiedono
// azioni opposte: scansionare, aggiungere al documento, o correggere il codice.

const _nodiBase = () => ([
  { id: 'sw',  hostname: 'SW-CORE', name: 'SW-CORE', ports: 24 },
  { id: 'rtr', hostname: 'R-EDGE',  name: 'R-EDGE',  ports: 5 },
]);
const _portiBase = () => ({ 'sw-23': { ifName: 'GigabitEthernet23' }, 'rtr-1': { ifName: 'ether1' } });

test('unresolved: apparato letto benissimo ma assente dal documento → device-unknown', () => {
  const unresolved = [];
  const neighbors = [{ protocol: 'LLDP', remoteDevice: 'SW-CHE-NON-CE', remoteMac: 'aa:bb:cc:00:00:99',
    remoteIP: '10.0.0.9', localPort: 'GigabitEthernet23', remotePort: 'Gi0/1' }];
  const cset = buildNeighborCandidates('sw', neighbors, _nodiBase(), buildPortIndex(_portiBase()), {}, {}, { unresolved });
  assert.equal(cset.size(), 0);
  assert.equal(unresolved.length, 1);
  assert.equal(unresolved[0].reason, 'device-unknown', 'si chiude scansionandolo, non scrivendo codice');
  assert.equal(unresolved[0].remoteDevice, 'SW-CHE-NON-CE', 'si riporta ciò che il vicino ha DETTO');
  assert.equal(unresolved[0].localPort, 'GigabitEthernet23');
});

test('unresolved: vicino che non annuncia nulla di cercabile → no-identity', () => {
  const unresolved = [];
  const neighbors = [{ protocol: 'LLDP', remoteDevice: '', remoteMac: '', remoteIP: '', remotePortMac: '',
    localPort: 'GigabitEthernet23', remotePort: '' }];
  const cset = buildNeighborCandidates('sw', neighbors, _nodiBase(), buildPortIndex(_portiBase()), {}, {}, { unresolved });
  assert.equal(cset.size(), 0);
  assert.equal(unresolved[0].reason, 'no-identity', 'qui non c\'è niente da scansionare: o è muto, o non lo sappiamo leggere');
});

test('unresolved: apparato noto ma porta LOCALE non risolta → local-port-unresolved (il sintomo di D3)', () => {
  const unresolved = [];
  const neighbors = [{ protocol: 'LLDP', remoteDevice: 'R-EDGE', remoteMac: '', remoteIP: '',
    localPort: 'port97', remotePort: 'ether1' }];   // «port97» non è nessuna porta di sw
  const cset = buildNeighborCandidates('sw', neighbors, _nodiBase(), buildPortIndex(_portiBase()), {}, {}, { unresolved });
  assert.equal(cset.size(), 0, 'il cavo non si può disegnare: manca una delle due punte');
  assert.equal(unresolved[0].reason, 'local-port-unresolved');
  assert.equal(unresolved[0].localPort, 'port97', 'il nome che non ha combaciato resta leggibile');
});

test('unresolved: un vicino che diventa un cavo NON finisce nella lista', () => {
  const unresolved = [];
  const neighbors = [{ protocol: 'LLDP', remoteDevice: 'R-EDGE', remoteMac: '', remoteIP: '',
    localPort: 'GigabitEthernet23', remotePort: 'ether1' }];
  const cset = buildNeighborCandidates('sw', neighbors, _nodiBase(), buildPortIndex(_portiBase()), {}, {}, { unresolved });
  assert.equal(cset.size(), 1);
  assert.equal(unresolved.length, 0, 'la lista è dei MANCATI, non un registro di tutto');
});

test('unresolved: senza il raccoglitore il motore si comporta esattamente come prima', () => {
  const neighbors = [{ protocol: 'LLDP', remoteDevice: 'SW-CHE-NON-CE', localPort: 'GigabitEthernet23' }];
  const cset = buildNeighborCandidates('sw', neighbors, _nodiBase(), buildPortIndex(_portiBase()), {}, {});
  assert.equal(cset.size(), 0, 'nessuna eccezione, nessun cambio di comportamento');
});

// ---- un annuncio LLDP arrivato ATTRAVERSO un segmento non è un cavo ----------------------------------------------------------
// Caso reale (GS1900 + GS1200 non gestito): il PC «CaciLaMa» sta sul GS1200 al piano di sopra, e il GS1200 INOLTRA i pacchetti LLDP
// (un ponte conforme non lo fa, uno economico sì). Il GS1900 sente allora il PC sulla sua porta 9 — la stessa dove ha l'uplink verso
// il GS1200, 8 MAC appresi — e il motore lo cablava lì, con la fiducia piena di LLDP (0.97, «LLDP+MAC» 0.99).
// La prova che non è un cavo sta nella tabella MAC della STESSA porta, non nel vendor né nel nome.

const PC_MAC = '18:60:24:78:37:0b', GS12_MAC = 'bc:cf:4f:d0:41:90';
const _segNodi = () => ([
  { id: 'sw3',  type: 'switch', hostname: 'GS1900',   name: 'GS1900',   ports: 24, mac: 'bc:cf:4f:d0:41:30', isActive: true },
  { id: 'sw2',  type: 'switch', hostname: 'GS1200',   name: 'GS1200',   ports: 8,  mac: GS12_MAC, isActive: true },
  { id: 'pc1',  type: 'pc',     hostname: 'CaciLaMa', name: 'CaciLaMa', ports: 25, mac: PC_MAC, ip: '192.168.1.178' },
]);
const _segPorte = () => ({ 'sw3-9': { ifName: 'lan8' }, 'sw3-6': { ifName: 'lan5' }, 'pc1-1': { ifName: 'Ethernet', mac: PC_MAC } });
const _annuncioPc = (localPort) => ([{ protocol: 'LLDP', remoteDevice: PC_MAC, remoteMac: PC_MAC, remotePortMac: PC_MAC, remotePort: '', localPort }]);
const _macs = (n, ifName, prefix = '02:00:00:00:00:') => { const o = {}; for (let i = 1; i <= n; i++) o[prefix + String(i).padStart(2, '0')] = ifName; return o; };
const _run = (neighbors, fdbTable, opts = {}) => {
  const nodes = _segNodi(), ports = _segPorte(), unresolved = [];
  const cset = buildNeighborCandidates('sw3', neighbors, nodes, buildPortIndex(ports), buildMacIndex(nodes, ports), buildPortMacIndex(ports),
    { unresolved, fdbTable, ...opts });
  return { cset, unresolved };
};

test('dietro un segmento: il PC annunciato su una porta con 8 MAC NON diventa un cavo (il caso CaciLaMa)', () => {
  const fdb = { [GS12_MAC]: 'lan8', [PC_MAC]: 'lan8', ..._macs(6, 'lan8') };   // 8 MAC: lo switch a valle, il PC e altri sei
  const { cset, unresolved } = _run(_annuncioPc('lan8'), fdb);
  assert.equal(cset.size(), 0, 'il PC sta DIETRO il segmento: nessun cavo PC ↔ porta 9');
  assert.equal(unresolved.length, 1, 'e non sparisce in silenzio: esce col suo motivo');
  assert.equal(unresolved[0].reason, 'behind-segment');
  assert.equal(unresolved[0].segment, 'shared-segment');
  assert.equal(unresolved[0].localPortId, 'sw3-9', 'la porta locale arriva risolta: serve a togliere il cavo che un giro vecchio aveva scritto');
  assert.equal(unresolved[0].remoteNodeId, 'pc1');
});

test('dietro un segmento: bastano POCHI MAC se uno è lo switch a valle documentato (un cavo ha due capi)', () => {
  const fdb = { [GS12_MAC]: 'lan8', [PC_MAC]: 'lan8' };    // 2 MAC soltanto: sotto la soglia dei 4
  const { cset, unresolved } = _run(_annuncioPc('lan8'), fdb);
  assert.equal(cset.size(), 0, 'l\'altro capo del cavo è il GS1200: il PC sta dietro di lui');
  assert.equal(unresolved[0].reason, 'behind-segment');
  assert.equal(unresolved[0].segment, 'bridge-behind');
});

test('dietro un segmento: sulla porta del PC c\'è solo il PC → è un cavo (nessuna regressione)', () => {
  const { cset, unresolved } = _run(_annuncioPc('lan8'), { [PC_MAC]: 'lan8' });
  assert.equal(cset.size(), 1, 'un annuncio su una porta dedicata resta il cavo di sempre');
  assert.equal(unresolved.length, 0);
  assert.equal(cset.values()[0].protocol, 'LLDP');
});

test('dietro un segmento: senza la tabella MAC il motore si comporta esattamente come prima', () => {
  const { cset, unresolved } = _run(_annuncioPc('lan8'), undefined);
  assert.equal(cset.size(), 1, 'non c\'è niente con cui smentire l\'annuncio: resta il cavo');
  assert.equal(unresolved.length, 0);
});

test('dietro un segmento: un APPARATO DI RETE annunciato su una porta affollata è l\'uplink, non si tocca', () => {
  const swAnn = [{ protocol: 'LLDP', remoteDevice: 'GS1200', remoteMac: GS12_MAC, remotePort: '', localPort: 'lan8' }];
  const fdb = { [GS12_MAC]: 'lan8', [PC_MAC]: 'lan8', ..._macs(10, 'lan8') };   // 12 MAC: tutti dietro il GS1200, com'è normale
  const { cset, unresolved } = _run(swAnn, fdb);
  assert.equal(cset.size(), 1, 'i MAC che ha dietro non smentiscono un switch che si annuncia da solo');
  assert.equal(unresolved.length, 0);
});

test('dietro un segmento: i MAC VIRTUALI (VM, Docker) non fanno segmento', () => {
  // un PC con un hypervisor: 6 MAC virtuali + il suo. Senza il filtro sarebbero 7 → «segmento»; con, ne resta 1 → è il cavo.
  const virt = _macs(6, 'lan8', '02:42:ac:00:00:');
  const fdb = { [PC_MAC]: 'lan8', ...virt };
  const isVirtualMac = (m) => String(m).toLowerCase().startsWith('02:42:ac');
  assert.equal(_run(_annuncioPc('lan8'), fdb).cset.size(), 0, 'se li contassi, sarebbe un segmento');
  assert.equal(_run(_annuncioPc('lan8'), fdb, { isVirtualMac }).cset.size(), 1, 'ma sono ospiti virtuali: la porta è dedicata');
});

test('dietro un segmento: la porta di un vicino scartato NON resta prenotata per quelli che restano', () => {
  const nodes = [
    { id: 'sw3', type: 'switch', hostname: 'GS1900', ports: 24, isActive: true },
    { id: 'nas', type: 'nas', hostname: 'NAS', ports: 4, mac: 'aa:aa:aa:00:00:07' },
  ];
  const ports = { 'sw3-1': { ifName: 'lan0' }, 'sw3-9': { ifName: 'lan8' } };
  const unresolved = [];
  const neighbors = [   // il NAS annunciato PRIMA su una porta-segmento, POI sulla sua porta vera: il secondo deve prendere nas-1
    { protocol: 'LLDP', remoteDevice: 'NAS', remoteMac: 'aa:aa:aa:00:00:07', localPort: 'lan8' },
    { protocol: 'LLDP', remoteDevice: 'NAS', remoteMac: 'aa:aa:aa:00:00:07', localPort: 'lan0' },
  ];
  const fdb = { ..._macs(6, 'lan8'), 'aa:aa:aa:00:00:07': 'lan0' };
  const cset = buildNeighborCandidates('sw3', neighbors, nodes, buildPortIndex(ports), {}, {}, { unresolved, fdbTable: fdb });
  assert.equal(cset.size(), 1);
  const c = cset.values()[0];
  assert.ok(c.src === 'sw3-1' || c.dst === 'sw3-1');
  assert.ok(c.src === 'nas-1' || c.dst === 'nas-1', 'la porta remota non è stata consumata dal vicino scartato');
  assert.deepEqual(unresolved.map((u) => u.reason), ['behind-segment']);
});

test('neighborBehindSegment: la decisione è pura e dice PERCHÉ', () => {
  const ev = { physical: { 'a-1': 5, 'a-2': 2, 'a-3': 1 }, infra: { 'a-2': new Set(['sw2']) } };
  const pc = { id: 'pc', type: 'pc' }, sw = { id: 'sw2', type: 'switch' };
  assert.equal(neighborBehindSegment(pc, 'a-1', ev), 'shared-segment');
  assert.equal(neighborBehindSegment(pc, 'a-2', ev), 'bridge-behind');
  assert.equal(neighborBehindSegment(pc, 'a-3', ev), '');
  assert.equal(neighborBehindSegment(sw, 'a-1', ev), '', 'un apparato di rete non è mai «dietro»');
  assert.equal(neighborBehindSegment(pc, 'a-2', { physical: {}, infra: { 'a-2': new Set(['pc']) } }), '', 'l\'unico apparato di rete visto sulla porta è il vicino stesso');
  assert.equal(neighborBehindSegment(pc, '', ev), '');
  assert.equal(neighborBehindSegment(pc, 'a-1', null), '');
});

test('buildSegmentEvidence: conta i MAC fisici per porta e registra gli apparati di rete documentati', () => {
  const nodes = _segNodi(), ports = _segPorte();
  const ev = buildSegmentEvidence('sw3', { [GS12_MAC]: 'lan8', [PC_MAC]: 'lan8', '02:00:00:00:00:01': 'lan5' }, nodes, buildPortIndex(ports));
  assert.equal(ev.physical['sw3-9'], 2);
  assert.equal(ev.physical['sw3-6'], 1);
  assert.deepEqual([...ev.infra['sw3-9']], ['sw2'], 'solo lo switch è «di rete»: il PC no');
  assert.equal(ev.infra['sw3-6'], undefined);
});

// Lo stesso principio vale per i MAC dell'FDB: un endpoint appreso su una porta dove si impara anche un apparato di rete documentato
// sta dietro di lui — anche con 2-3 MAC, dove la soglia dei 4 non scatta e il motore lo cablava (0.80, sopra la soglia).
test('buildFdbCandidates: un endpoint appreso accanto a uno switch documentato sulla stessa porta NON si cabla lì', () => {
  const nodes = _segNodi(), ports = _segPorte();
  const idx = buildPortIndex(ports), pmac = buildPortMacIndex(ports);
  const dietro = buildFdbCandidates('sw3', { [GS12_MAC]: 'lan8', [PC_MAC]: 'lan8' }, {}, nodes, idx, pmac);
  const prot = dietro.cset.values().map((c) => c.protocol);
  assert.deepEqual(prot, ['MAC-UPLINK'], 'resta solo l\'uplink verso il GS1200: il PC è dietro di lui');
  const solo = buildFdbCandidates('sw3', { [PC_MAC]: 'lan8', '02:00:00:00:00:09': 'lan5' }, {}, nodes, idx, pmac);
  assert.deepEqual(solo.cset.values().map((c) => c.protocol), ['MAC'], 'senza un apparato di rete accanto è il cavo di sempre');
});

// ── supersededNeighborLinks — il cavo dichiarato ieri, smentito oggi sulla stessa porta (09/12/2026) ─────────────────────────────
// Sul banco: la porta 1/1/7 dello switch con DUE cavi, uno verso ciascun firewall di una coppia HA. Quello verso il firewall B era stato scritto
// da un giro vecchio (LLDP 0.97) e nessuno lo toglieva: «il cavo auto vecchio». Una porta fisica ha un cavo: se in questo giro il vicino ne dichiara
// uno verso un ALTRO apparato e il vecchio non l'ha riletto nessuno, il vecchio va via.
const { supersededNeighborLinks } = require('../lib/correlate.js');
const _nodoDi = (pid) => String(pid).split('-')[0];
const _cavo = (src, dst, protocol, extra) => Object.assign({ src, dst, autoLinked: true, protocol }, extra || {});

test('supersededNeighborLinks: stessa porta, altro apparato dichiarato in QUESTO giro → il cavo vecchio e\' tolto (anche se era LLDP e il nuovo e\' dedotto)', () => {
  const buono = _cavo('fwB-1', 'sw-8', 'LLDP'), nuovo = _cavo('fwA-1', 'sw-7', 'INFERRED'), vecchio = _cavo('fwB-1', 'sw-7', 'LLDP');
  const r = supersededNeighborLinks([buono, nuovo, vecchio], new Set([buono, nuovo]), _nodoDi);
  assert.deepEqual(r.removed, [vecchio]);
  assert.deepEqual(r.links, [buono, nuovo]);
});

test('supersededNeighborLinks: un cavo non riletto ma NON smentito resta (il silenzio non e\' una smentita)', () => {
  const a = _cavo('sw-1', 'x-1', 'LLDP'), b = _cavo('sw-2', 'y-1', 'CDP');
  const r = supersededNeighborLinks([a, b], new Set([a]), _nodoDi);
  assert.equal(r.removed.length, 0);
});

test('supersededNeighborLinks: due vicini freschi sulla stessa porta (telefono col PC dietro, switch non gestito) non si smentiscono', () => {
  const tel = _cavo('sw-5', 'tel-1', 'LLDP'), pc = _cavo('sw-5', 'pc-1', 'LLDP');
  assert.equal(supersededNeighborLinks([tel, pc], new Set([tel, pc]), _nodoDi).removed.length, 0);
});

test('supersededNeighborLinks: non tocca i cavi scritti a mano, i wireless e quelli dedotti dalla tabella MAC', () => {
  const nuovo = _cavo('sw-7', 'fwA-1', 'LLDP');
  const mano = { src: 'sw-7', dst: 'pp-1' };                                   // scritto da una persona
  const wifi = _cavo('sw-7', 'ap-radio', 'LLDP', { wireless: true });
  const mac = _cavo('sw-7', 'cam-1', 'MAC');                                   // lo governa lib/endpoint-cable.js
  const r = supersededNeighborLinks([nuovo, mano, wifi, mac], new Set([nuovo]), _nodoDi);
  assert.equal(r.removed.length, 0);
});

test('supersededNeighborLinks: stesso apparato su un\'altra SUA porta non e\' una smentita (due cavi verso lo stesso vicino: un LAG)', () => {
  const m1 = _cavo('sw-1', 'core-1', 'LLDP'), m2 = _cavo('sw-1', 'core-2', 'LLDP');
  // m2 non riletto: sulla porta sw-1 il vicino fresco e' sempre «core» → non smentisce
  assert.equal(supersededNeighborLinks([m1, m2], new Set([m1]), _nodoDi).removed.length, 0);
});

test('supersededNeighborLinks: la smentita vale da tutti e due i capi, e senza cavi freschi non toglie niente', () => {
  const vecchio = _cavo('a-1', 'b-1', 'CDP+MAC'), nuovo = _cavo('c-1', 'b-1', 'CDP');
  assert.deepEqual(supersededNeighborLinks([vecchio, nuovo], new Set([nuovo]), _nodoDi).removed, [vecchio]);
  assert.equal(supersededNeighborLinks([vecchio, nuovo], new Set(), _nodoDi).removed.length, 0);
  assert.equal(supersededNeighborLinks(null, null, _nodoDi).links.length, 0);
});

// ── la porta remota: la descrizione LLDP come seconda possibilita', e il MAC di porta che e' il MAC dell'apparato (09/12/2026) ──
const { buildNeighborCandidates: _bnc, buildPortIndex: _bpi, buildMacIndex: _bmi, buildPortMacIndex: _bpmi, findPortByIfName: _fpi } = require('../lib/correlate.js');
const _ctx = () => {
  const nodes = [{ id: 'sw', name: 'SW', ports: 8 }, { id: 'fw', name: 'FW-JUNIPER', ports: 4 }, { id: 'rt', name: 'HUB', mac: 'D4:1A:D1:82:11:20', ports: 8 }];
  const ports = { 'sw-7': { ifName: 'GigabitEthernet1/2' }, 'sw-23': { ifName: 'lan23' }, 'fw-1': { ifName: 'ge-0/0/0' }, 'fw-2': { ifName: 'ge-0/0/1' }, 'fw-3': { ifName: 'ge-0/0/2' } };
  return { nodes, pi: _bpi(ports, {}), mi: _bmi(nodes, ports), pm: _bpmi(ports) };
};
const _cand = (nb, un) => { const c = _ctx(); return _bnc('sw', nb, c.nodes, c.pi, c.mi, c.pm, { unresolved: un || [] }).values().map(x => `${x.src}<->${x.dst} ${x.protocol}`); };

test('porta remota: port-id «locale» che non e\' un nome (Junos: «509») + descrizione «ge-0/0/1.0» → la porta ESATTA, letta dal protocollo', () => {
  assert.deepEqual(_cand([{ localPort: 'GigabitEthernet1/2', remoteDevice: 'FW-JUNIPER', remotePort: '509', remotePortDesc: 'ge-0/0/1.0', protocol: 'LLDP' }]), ['sw-7<->fw-2 LLDP']);
});

test('porta remota: senza descrizione resta com\'era (porta dedotta, «INFERRED»)', () => {
  assert.deepEqual(_cand([{ localPort: 'GigabitEthernet1/2', remoteDevice: 'FW-JUNIPER', remotePort: '509', protocol: 'LLDP' }]), ['sw-7<->fw-1 INFERRED']);
});

test('porta remota: una descrizione a testo libero con un numero dentro NON sceglie la porta con quel numero', () => {
  // un apparato con le porte eth1, eth2: «verso la sala 2» ha un 2 dentro, e il ripiego «solo il numero» lo porterebbe su eth2
  const nodes = [{ id: 'sw', name: 'SW', ports: 8 }, { id: 'ap', name: 'AP-1', ports: 2 }];
  const ports = { 'sw-7': { ifName: 'GigabitEthernet1/2' }, 'ap-1': { ifName: 'eth1' }, 'ap-2': { ifName: 'eth2' } };
  const pi = _bpi(ports, {});
  const r = _bnc('sw', [{ localPort: 'GigabitEthernet1/2', remoteDevice: 'AP-1', remotePort: '509', remotePortDesc: 'verso la sala 2', protocol: 'LLDP' }],
    nodes, pi, _bmi(nodes, ports), _bpmi(ports), {}).values().map(x => `${x.src}<->${x.dst} ${x.protocol}`);
  assert.deepEqual(r, ['sw-7<->ap-1 INFERRED'], 'la porta resta DEDOTTA (la prima libera), non «letta» sulla eth2');
  assert.equal(_fpi('ap', 'verso la sala 2', pi), 'ap-2', 'il ripiego «solo il numero» esiste ancora per gli identificatori…');
  assert.equal(_fpi('ap', 'verso la sala 2', pi, { strongOnly: true }), null, '…ma non per il testo libero');
});

test('porta remota: se l\'identificatore da\' gia\' la porta, la descrizione non la cambia', () => {
  assert.deepEqual(_cand([{ localPort: 'GigabitEthernet1/2', remoteDevice: 'FW-JUNIPER', remotePort: 'ge-0/0/2', remotePortDesc: 'ge-0/0/0', protocol: 'LLDP' }]), ['sw-7<->fw-3 LLDP']);
});

test('vicino che annuncia un chassis sconosciuto ma il MAC di PORTA di un apparato documentato → e\' quell\'apparato, non «sconosciuto»', () => {
  const un = [];
  const r = _cand([{ localPort: 'lan23', remoteDevice: 'd6:1a:d1:82:11:22', remoteMac: 'd6:1a:d1:82:11:22', remotePortMac: 'd4:1a:d1:82:11:20', protocol: 'LLDP' }], un);
  assert.deepEqual(r, ['sw-23<->rt-1 INFERRED']);
  assert.equal(un.filter(u => u.reason === 'device-unknown').length, 0);
});

test('lo stesso apparato annunciato DUE volte sulla stessa porta (due chassis, stesso MAC di porta): un cavo solo, non due porte dedotte', () => {
  // il router di casa: il suo chassis e quello della rete ospiti, dalla stessa porta. Prima il secondo era «sconosciuto»; riconosciuto, non deve
  // prendersi la «prima porta libera» successiva (lan23 usciva con due cavi verso lo stesso router: rt-1 e rt-2).
  const r = _cand([
    { localPort: 'lan23', remoteDevice: 'd4:1a:d1:82:11:20', remoteMac: 'd4:1a:d1:82:11:20', remotePortMac: 'd4:1a:d1:82:11:20', protocol: 'LLDP' },
    { localPort: 'lan23', remoteDevice: 'd6:1a:d1:82:11:22', remoteMac: 'd6:1a:d1:82:11:22', remotePortMac: 'd4:1a:d1:82:11:20', protocol: 'LLDP' }]);
  assert.deepEqual(r, ['sw-23<->rt-1 INFERRED']);
});

test('…mentre due apparati DIVERSI, o lo stesso su due porte locali diverse (un LAG), tengono ognuno la sua porta dedotta', () => {
  const nodes = [{ id: 'sw', name: 'SW', ports: 8 }, { id: 'core', name: 'CORE', ports: 8 }];
  const ports = { 'sw-1': { ifName: 'lan1' }, 'sw-2': { ifName: 'lan2' } };
  const r = _bnc('sw', [{ localPort: 'lan1', remoteDevice: 'CORE', remotePort: '', protocol: 'LLDP' }, { localPort: 'lan2', remoteDevice: 'CORE', remotePort: '', protocol: 'LLDP' }],
    nodes, _bpi(ports, {}), _bmi(nodes, ports), _bpmi(ports), {}).values().map(x => `${x.src}<->${x.dst}`);
  assert.deepEqual(r, ['sw-1<->core-1', 'sw-2<->core-2']);
});

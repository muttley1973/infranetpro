// Test per lib/api-shape.js — trasformazioni PURE state→DTO della REST API v1.
// Verifica: allowlist (niente segreti), VLAN derivata da IP↔subnet, esclusione
// dei tipi strutturali, forma Ansible dynamic inventory.
const test = require('node:test');
const assert = require('node:assert/strict');

const {
  projectToInventory, projectToDevices, toAnsibleInventory, nodeToDevice, applyPortMacFallback, applyDeviceNotes,
  isStructuralCabling, projectToLinks,
} = require('../lib/api-shape.js');

// Progetto campione minimale ma realistico (modellato su projects/8.json).
function sampleProject() {
  return {
    id: 8,
    name: 'Azienda Demo',
    updated_at: '2026-06-27 10:00:00',
    state: {
      vlanNames: { 10: 'Management', 20: 'Dati' },
      // Schema 2: la subnet e` un prefisso, la VLAN un riferimento. Un progetto in
      // formato 1 arriva qui gia` migrato — lo fa server/projects-store.js al load
      // (v. il test in coda), perche` la REST API non passa da _migrateState.
      ipam: { vlans: {}, prefixes: [
        { cidr: '10.20.10.0/24', vlan: 10, gateway: '10.20.10.1', dns: '10.20.10.1' },
        { cidr: '10.20.20.0/24', vlan: 20, gateway: '10.20.20.1', dns: '10.20.10.1' },
      ] },
      racks: [{ id: 'rk-core', name: 'CED · Rack Core', sizeU: 42, x: 1, y: 2 }],
      nodes: [
        { id: 'sw1', type: 'switch', name: 'CORE-SW-1', brand: 'Cisco', model: 'C9300-48P', rackId: 'rk-core', rackU: 42, sizeU: 1, ports: 48,
          mac: '50:9d:dd:30:03:07', ip: '10.20.10.2', hostname: 'core-sw-1.corp.local',
          serialNumber: 'FCW2245X0AB', firmwareVer: 'IOS-XE 17.6', mgmtProto: 'ssh', mgmtUrl: 'ssh://10.20.10.2',
          integration: { driver: 'snmp-v2c', host: '10.20.10.2', community: 'SECRET-COMMUNITY' } },
        { id: 'pc1', type: 'pc', name: 'PC-Ufficio', ip: '10.20.20.50', mac: 'aa:bb:cc:dd:ee:01' },
        { id: 'ap1', type: 'ap', name: 'AP-Sala', ip: '10.20.10.30', mac: 'aa:bb:cc:dd:ee:02', radios: [{ band: '5' }] },
        { id: 'r1', type: 'room', name: 'Server Room' },     // strutturale → escluso
        { id: 'wp1', type: 'wallport', name: 'Presa 1' },     // passivo senza IP, niente VLAN
      ],
    },
  };
}

test('projectToInventory: forma stabile + counts', () => {
  const inv = projectToInventory(sampleProject());
  assert.equal(inv.id, 8);
  assert.equal(inv.name, 'Azienda Demo');
  assert.equal(inv.updated_at, '2026-06-27 10:00:00');
  // room escluso, gli altri 4 inclusi
  assert.equal(inv.devices.length, 4);
  assert.equal(inv.counts.devices, 4);
  assert.equal(inv.counts.withIp, 3);   // sw1, pc1, ap1
  assert.equal(inv.counts.snmp, 1);     // solo sw1
  // VLAN normalizzate (id numerico, nome, subnet)
  const v10 = inv.vlans.find(v => v.id === 10);
  assert.equal(v10.name, 'Management');
  assert.equal(v10.subnet, '10.20.10.0/24');
  // rack normalizzato
  assert.equal(inv.racks[0].id, 'rk-core');
  assert.equal(inv.racks[0].sizeU, 42);
});

test('nodeToDevice: ALLOWLIST — la community SNMP non trapela', () => {
  const inv = projectToInventory(sampleProject());
  const sw = inv.devices.find(d => d.id === 'sw1');
  // booleano snmp presente, ma nessun campo che contenga il segreto
  assert.equal(sw.snmp, true);
  const json = JSON.stringify(sw);
  assert.ok(!/community/i.test(json), 'la chiave community non deve comparire');
  assert.ok(!/SECRET-COMMUNITY/.test(json), 'il valore community non deve comparire');
  // MAC normalizzato in UPPER (identità)
  assert.equal(sw.mac, '50:9D:DD:30:03:07');
  // rack + posizione U
  assert.equal(sw.rack.id, 'rk-core');
  assert.equal(sw.rack.u, 42);
});

test('VLAN derivata da IP↔subnet', () => {
  const inv = projectToInventory(sampleProject());
  assert.equal(inv.devices.find(d => d.id === 'sw1').vlan, 10); // 10.20.10.2 ∈ 10.20.10.0/24
  assert.equal(inv.devices.find(d => d.id === 'pc1').vlan, 20); // 10.20.20.50 ∈ 10.20.20.0/24
  assert.equal(inv.devices.find(d => d.id === 'ap1').vlan, 10);
  assert.equal(inv.devices.find(d => d.id === 'wp1').vlan, null); // niente IP → niente VLAN
});

test('wireless: true solo con radios', () => {
  const inv = projectToInventory(sampleProject());
  assert.equal(inv.devices.find(d => d.id === 'ap1').wireless, true);
  assert.equal(inv.devices.find(d => d.id === 'sw1').wireless, false);
});

test('projectToDevices: stessa lista, senza contorno', () => {
  const devs = projectToDevices(sampleProject());
  assert.equal(devs.length, 4);
  assert.ok(devs.every(d => d.type !== 'room'));
});

test('isStructuralCabling: cablaggio strutturale (wallport/panelboard) sì, il resto no', () => {
  // presa a muro + quadro elettrico = infrastruttura, non asset IT
  assert.equal(isStructuralCabling('wallport'), true);
  assert.equal(isStructuralCabling('panelboard'), true);
  // patch panel / passacavo / pannello cieco sono elementi RACK → restano asset
  assert.equal(isStructuralCabling('patchpanel'), false);
  assert.equal(isStructuralCabling('cablemanager'), false);
  assert.equal(isStructuralCabling('blankpanel'), false);
  // apparati attivi e endpoint → asset
  assert.equal(isStructuralCabling('switch'), false);
  assert.equal(isStructuralCabling('pc'), false);
  // accetta sia una stringa sia un DTO { type }
  assert.equal(isStructuralCabling({ type: 'wallport' }), true);
  assert.equal(isStructuralCabling({ type: 'switch' }), false);
  // input difensivi
  assert.equal(isStructuralCabling(null), false);
  assert.equal(isStructuralCabling({}), false);
});

test('Registro asset: il cablaggio strutturale è escluso, la REST inventory lo tiene', () => {
  // REST API v1 (topologia): il wallport RESTA nell'inventario (contratto invariato)
  const rest = projectToDevices(sampleProject());
  assert.ok(rest.some(d => d.type === 'wallport'), 'REST inventory include ancora il wallport');
  // Registro asset PDF: stessa lista, filtrata dal cablaggio strutturale
  const assets = rest.filter(d => !isStructuralCabling(d));
  assert.ok(!assets.some(d => d.type === 'wallport'), 'il wallport NON è nel registro asset');
  assert.equal(assets.length, rest.length - 1); // rimosso solo wp1
});

test('toAnsibleInventory: _meta.hostvars + gruppi per tipo/VLAN/rack/brand', () => {
  const inv = toAnsibleInventory(sampleProject());
  // solo i 3 device con IP diventano host (wallport e room esclusi)
  const hosts = Object.keys(inv._meta.hostvars);
  assert.equal(hosts.length, 3);
  // ansible_host = IP
  assert.equal(inv._meta.hostvars['CORE-SW-1'].ansible_host, '10.20.10.2');
  assert.equal(inv._meta.hostvars['CORE-SW-1'].infranet_type, 'switch');
  // niente segreti nelle hostvars
  assert.ok(!/community/i.test(JSON.stringify(inv._meta)));
  // gruppi
  assert.deepEqual(inv.type_switch.hosts, ['CORE-SW-1']);
  assert.deepEqual(inv.vlan_10.hosts.sort(), ['AP-Sala', 'CORE-SW-1']);
  assert.deepEqual(inv.vlan_20.hosts, ['PC-Ufficio']);
  assert.deepEqual(inv.rack_rk_core.hosts, ['CORE-SW-1']);
  assert.ok(inv.brand_cisco.hosts.includes('CORE-SW-1'));
  // all.children elenca tutti i gruppi + ungrouped
  assert.ok(inv.all.children.includes('type_switch'));
  assert.ok(inv.all.children.includes('ungrouped'));
});

test('nodeToDevice: campi arricchiti (serial/firmware/hostname/mgmt) nel DTO', () => {
  const sw = projectToInventory(sampleProject()).devices.find(d => d.id === 'sw1');
  assert.equal(sw.serial, 'FCW2245X0AB');
  assert.equal(sw.firmware, 'IOS-XE 17.6');
  assert.equal(sw.hostname, 'core-sw-1.corp.local');
  assert.equal(sw.model, 'C9300-48P');
  assert.equal(sw.mgmtProtocol, 'ssh');
  assert.equal(sw.mgmtUrl, 'ssh://10.20.10.2');
  // device senza questi campi → null (non stringa vuota)
  const pc = projectToInventory(sampleProject()).devices.find(d => d.id === 'pc1');
  assert.equal(pc.serial, null);
  assert.equal(pc.mgmtProtocol, null);
});

test('nodeToDevice: mgmtUrl con credenziali → ripulito (mai esporre user:pass)', () => {
  const d = nodeToDevice({ id: 'fw', type: 'firewall', name: 'FW', ip: '10.0.0.1', mgmtUrl: 'https://admin:s3cr3t@10.0.0.1' }, {});
  assert.equal(d.mgmtUrl, 'https://10.0.0.1');
  assert.ok(!/admin|s3cr3t|@/.test(JSON.stringify(d)), 'nessuna credenziale nell\'URL esposto');
});

test('toAnsibleInventory: hostvars arricchite (contesto rete + asset + mgmt) e gruppi wireless/snmp_managed', () => {
  const inv = toAnsibleInventory(sampleProject());
  const sw = inv._meta.hostvars['CORE-SW-1'];
  // contesto di rete derivato dalla VLAN del device (vlan 10 → 10.20.10.0/24)
  assert.equal(sw.subnet, '10.20.10.0/24');
  assert.equal(sw.gateway, '10.20.10.1');
  assert.equal(sw.dns, '10.20.10.1');
  assert.equal(sw.vlan_name, 'Management');
  // asset + collocazione + gestione
  assert.equal(sw.serial, 'FCW2245X0AB');
  assert.equal(sw.firmware, 'IOS-XE 17.6');
  assert.equal(sw.hostname, 'core-sw-1.corp.local');
  assert.equal(sw.rack_id, 'rk-core');
  assert.equal(sw.rack_unit, 42);
  assert.equal(sw.mgmt_protocol, 'ssh');
  assert.equal(sw.mgmt_url, 'ssh://10.20.10.2');
  // pc1 ∈ vlan 20 → contesto rete della sua VLAN
  assert.equal(inv._meta.hostvars['PC-Ufficio'].subnet, '10.20.20.0/24');
  // nuovi gruppi facet
  assert.deepEqual(inv.wireless.hosts, ['AP-Sala']);
  assert.deepEqual(inv.snmp_managed.hosts, ['CORE-SW-1']);
  assert.ok(inv.all.children.includes('wireless'));
  assert.ok(inv.all.children.includes('snmp_managed'));
  // ancora ZERO segreti dopo l'arricchimento
  assert.ok(!/community|SECRET/i.test(JSON.stringify(inv._meta)));
});

test('toAnsibleInventory: ansible_network_os dal vendor noto + puntatore backup + gruppo backup_missing', () => {
  const proj = sampleProject();
  // sw1 (Cisco) senza backup: network_os derivato, ref null, ∈ backup_missing.
  const inv = toAnsibleInventory(proj);
  const sw = inv._meta.hostvars['CORE-SW-1'];
  assert.equal(sw.ansible_network_os, 'cisco.ios.ios');
  assert.equal(sw.config_backup_ref, null);
  assert.ok(inv.backup_missing.hosts.includes('CORE-SW-1'), 'senza ref → backup_missing');
  // vendor ignoto (pc/ap) → network_os OMESSO (mai null, romperebbe la connessione).
  assert.ok(!('ansible_network_os' in inv._meta.hostvars['PC-Ufficio']), 'vendor ignoto → nessun network_os');

  // La platform DICHIARATA dall'import DCIM batte l'ipotesi da marca: un Nexus
  // dichiarato non deve ricevere comandi IOS solo perche' il brand dice "Cisco".
  proj.state.nodes[0].source = { system: 'netbox', platformSlug: 'cisco-nxos', platformName: 'Cisco NX-OS' };
  assert.equal(toAnsibleInventory(proj)._meta.hostvars['CORE-SW-1'].ansible_network_os, 'cisco.nxos.nxos');
  delete proj.state.nodes[0].source;

  // con backup dichiarato → ref esposto, fuori da backup_missing.
  proj.state.nodes[0].backup = { ref: 'smb://nas/configs/sw-core', method: 'ansible', at: '2026-07-20', by: 'user:1' };
  const inv2 = toAnsibleInventory(proj);
  const sw2 = inv2._meta.hostvars['CORE-SW-1'];
  assert.equal(sw2.config_backup_ref, 'smb://nas/configs/sw-core');
  assert.equal(sw2.config_backup_method, 'ansible');
  assert.ok(!(inv2.backup_missing && inv2.backup_missing.hosts.includes('CORE-SW-1')), 'con ref → fuori da backup_missing');
  // 🔒 `by` (metadato d'audit) NON trapela nell'inventory pubblico.
  assert.ok(!/user:1/.test(JSON.stringify(inv2._meta)), 'by non esposto');
  assert.ok(!/community|SECRET/i.test(JSON.stringify(inv2._meta)), 'ancora nessun segreto');
});

test('nodeToDevice: 🔒 ref backup cred-strippato nel DTO (difesa in profondità)', () => {
  const proj = sampleProject();
  proj.state.nodes[0].backup = { ref: 'ftp://admin:s3cr3t@nas/configs' };
  const inv = projectToInventory(proj);
  const sw = inv.devices.find(d => d.id === 'sw1');
  assert.ok(sw.backup && sw.backup.ref, 'ref presente');
  assert.ok(!/s3cr3t|admin:/.test(JSON.stringify(sw)), 'credenziali strippate dal DTO');
});

test('toAnsibleInventory: hostname deduplicato su collisione di nome', () => {
  const proj = { id: 1, name: 'x', state: { nodes: [
    { id: 'a', type: 'pc', name: 'NODO', ip: '1.1.1.1' },
    { id: 'b', type: 'pc', name: 'NODO', ip: '1.1.1.2' },
  ] } };
  const inv = toAnsibleInventory(proj);
  const hosts = Object.keys(inv._meta.hostvars).sort();
  assert.deepEqual(hosts, ['NODO', 'NODO_2']);
});

test('robustezza: progetto/stato vuoti non esplodono', () => {
  assert.deepEqual(projectToDevices({}), []);
  assert.deepEqual(projectToDevices(null), []);
  const inv = projectToInventory(null);
  assert.equal(inv.devices.length, 0);
  const ans = toAnsibleInventory({});
  assert.deepEqual(Object.keys(ans._meta.hostvars), []);
  assert.deepEqual(ans.all.children, ['ungrouped']);
});

test('nodeToDevice: funzione diretta con context vuoto', () => {
  const d = nodeToDevice({ id: 'x', type: 'server', name: 'SRV', ip: '10.0.0.9' }, {});
  assert.equal(d.id, 'x');
  assert.equal(d.vlan, null);  // nessun vlanIdx → null
  assert.equal(d.rack, null);
  assert.equal(d.snmp, false);
});

// ── C3 (audit 2026-08-20): «gestito via SNMP» = driver **e** indirizzo ───────
// Guardare il solo driver contava anche chi non ha un indirizzo a cui
// rivolgersi: quel device finiva nel conteggio pubblico E nel gruppo Ansible
// `snmp_managed`, cioè fra i bersagli di un playbook. La condizione è quella di
// lib/subbar-stats.js `_hasSnmp`, che decide chi l'app interroga davvero.
test('nodeToDevice: driver SNMP senza indirizzo NON è «gestito via SNMP» (C3)', () => {
  const conAddr = nodeToDevice({ id: 'a', type: 'switch', ip: '10.0.0.2', integration: { driver: 'snmp-v2c' } }, {});
  const conHost = nodeToDevice({ id: 'b', type: 'switch', integration: { driver: 'snmp-v3', host: '10.0.0.3' } }, {});
  const senza = nodeToDevice({ id: 'c', type: 'switch', integration: { driver: 'snmp-v2c' } }, {});
  const altro = nodeToDevice({ id: 'd', type: 'switch', ip: '10.0.0.5', integration: { driver: 'ssh' } }, {});
  assert.equal(conAddr.snmp, true, 'driver + IP del nodo');
  assert.equal(conHost.snmp, true, 'driver + host esplicito (anche senza IP sul nodo)');
  assert.equal(senza.snmp, false, 'driver scelto ma nessun indirizzo: non lo si può interrogare');
  assert.equal(altro.snmp, false, 'un driver che non è SNMP non rende SNMP l\'apparato');
});

test('inventario Ansible: chi non ha indirizzo resta fuori da snmp_managed (C3)', () => {
  const proj = { id: 1, name: 'x', state: { nodes: [
    { id: 'sw1', type: 'switch', name: 'SW-1', ip: '10.0.0.2', integration: { driver: 'snmp-v2c' } },
    { id: 'sw2', type: 'switch', name: 'SW-2', integration: { driver: 'snmp-v2c' } },
  ], links: [], ports: {}, racks: [], ipam: { vlans: {}, prefixes: [] } } };
  const inv = toAnsibleInventory(proj);
  assert.deepEqual(inv.snmp_managed.hosts, ['SW-1'], 'un solo bersaglio: l\'altro non ha un indirizzo');
  assert.equal(projectToInventory(proj).counts.snmp, 1, 'e il conteggio pubblico dice lo stesso');
});

// ── applyPortMacFallback (registro asset: MAC infra dalle porte) ─────────────
test('applyPortMacFallback: device senza MAC eredita il MAC della porta col suffisso piu basso (uppercase)', () => {
  const devices = [
    { id: 'sw1', name: 'SW-CORE', mac: null },                 // infra: no device-mac
    { id: 'pc1', name: 'PC1', mac: 'AA:BB:CC:DD:EE:FF' },       // endpoint: device-mac gia presente
    { id: 'fw1', name: 'FW', mac: null },                      // nessuna porta con mac
  ];
  const ports = {
    'sw1-2': { mac: '50:25:c2:00:29:07' },
    'sw1-1': { mac: '50:25:c2:00:29:00' },   // suffisso piu basso -> scelto
    'sw1-radio': { mac: 'de:ad:be:ef:00:00' }, // pid non numerico -> scartato
    'pc1-1': { mac: '11:22:33:44:55:66' },
    'fw1-1': { status: 'active' },            // porta senza mac
  };
  applyPortMacFallback(devices, ports);
  assert.equal(devices[0].mac, '50:25:C2:00:29:00', 'infra: MAC dalla porta -1, uppercase');
  assert.equal(devices[1].mac, 'AA:BB:CC:DD:EE:FF', 'endpoint: device-mac non toccato');
  assert.equal(devices[2].mac, null, 'nessuna porta con mac -> resta null');
});

test('applyPortMacFallback: difensivo su input mancanti', () => {
  assert.deepEqual(applyPortMacFallback(null, null), []);
  assert.deepEqual(applyPortMacFallback([{ id: 'a', mac: null }], undefined), [{ id: 'a', mac: null }]);
});

// ── applyDeviceNotes (registro asset: la nota sulla riga del suo apparato) ────
test('applyDeviceNotes: la nota del nodo finisce sul device omonimo, trimmata', () => {
  const devices = [{ id: 'sw1', name: 'SW-CORE' }, { id: 'ap1', name: 'AP' }, { id: 'fw1', name: 'FW' }];
  const nodes = [
    { id: 'sw1', notes: '  spegnere di notte  ' },
    { id: 'ap1', notes: '   ' },              // solo spazi -> non e' una nota
    { id: 'zz9', notes: 'orfana' },           // nessun device corrispondente
  ];
  applyDeviceNotes(devices, nodes);
  assert.equal(devices[0].notes, 'spegnere di notte');
  assert.equal(devices[1].notes, undefined, 'nota vuota -> il campo non nasce nemmeno');
  assert.equal(devices[2].notes, undefined);
});

test('applyDeviceNotes: il DTO condiviso non porta note (solo il registro) + difensivo', () => {
  // Contratto REST v1 / Ansible: nessun testo libero nel DTO.
  assert.equal('notes' in nodeToDevice({ id: 'n1', type: 'switch', name: 'S', notes: 'segreta' }, {}), false);
  assert.deepEqual(applyDeviceNotes(null, null), []);
  assert.deepEqual(applyDeviceNotes([{ id: 'a' }], undefined), [{ id: 'a' }]);
});

test('nodeToDevice: ip6 e\' un campo DISTINTO (non finisce in ip; ansible resta IPv4)', () => {
  const d = nodeToDevice({ id: 'v6', type: 'server', name: 'SRV6', ip: '10.0.0.9', ip6: 'fe80::0211:22ff:fe33:4455' }, {});
  assert.equal(d.ip, '10.0.0.9', 'ip resta l\'IPv4');
  assert.equal(d.ip6, 'fe80::0211:22ff:fe33:4455', 'ip6 esposto come campo a se\'');
  const d2 = nodeToDevice({ id: 'x', type: 'pc', name: 'PC', ip: '1.2.3.4' }, {});
  assert.equal(d2.ip6, null, 'ip6 assente -> null');
});

// ── Formato 1 → 2: il server migra al load, non solo il client ───────────────
// La REST API, l'inventario Ansible, il PDF e l'assistente leggono il progetto
// dal disco senza passare da _migrateState (che vive nel bundle del browser). Se
// la migrazione fosse solo lato client, ogni progetto salvato prima di questo
// cambiamento sarebbe arrivato all'API senza NESSUNA subnet, e la VLAN derivata
// da IP↔subnet sarebbe diventata null su tutta la flotta.
test('un progetto in formato 1 migrato da` lo stesso inventario di uno in formato 2', () => {
  const { migrateIpam } = require('../lib/ipam-model.js');
  const legacy = sampleProject();
  legacy.state.ipam = { vlans: {
    10: { subnet: '10.20.10.0/24', gateway: '10.20.10.1', dns: '10.20.10.1' },
    20: { subnet: '10.20.20.0/24', gateway: '10.20.20.1', dns: '10.20.10.1' },
  } };
  migrateIpam(legacy.state);
  assert.deepEqual(toAnsibleInventory(legacy), toAnsibleInventory(sampleProject()));
  // e senza migrazione la VLAN derivata sparirebbe: e` quello che il gate deve vedere
  const raw = sampleProject();
  raw.state.ipam = { vlans: { 10: { subnet: '10.20.10.0/24' } } };
  assert.equal(projectToDevices(raw).find(d => d.id === 'sw1').vlan, null);
});

test('projectToInventory: `prefixes` porta TUTTE le reti, anche quelle senza VLAN', () => {
  // `vlans[].subnet` e` il prefisso principale e da solo mente due volte: di una
  // VLAN dual-stack mostra meta', e le reti senza VLAN non le nomina.
  const p = sampleProject();
  p.state.ipam.prefixes.push(
    { cidr: '2001:db8:0:10::/64', vlan: 10, source: 'dcim', description: 'Mgmt v6' },
    { cidr: '10.255.0.0/30', vlan: null, name: 'punto-punto R1-R2', source: 'manual' },
  );
  const inv = projectToInventory(p);

  assert.equal(inv.prefixes.length, 4);
  assert.deepEqual(inv.prefixes.map(x => x.cidr),
    ['10.20.10.0/24', '10.20.20.0/24', '2001:db8:0:10::/64', '10.255.0.0/30']);
  // la VLAN 10 ha due reti: nell'elenco ci sono entrambe...
  assert.equal(inv.prefixes.filter(x => x.vlan === 10).length, 2);
  // ...mentre il campo singolo di `vlans[]` resta l'IPv4 (contratto invariato)
  assert.equal(inv.vlans.find(v => v.id === 10).subnet, '10.20.10.0/24');
  // rete senza VLAN: `vlan` null, mai 0
  const p2p = inv.prefixes.find(x => x.cidr === '10.255.0.0/30');
  assert.equal(p2p.vlan, null);
  assert.equal(p2p.name, 'punto-punto R1-R2');
  assert.equal(p2p.source, 'manual');
  // allowlist: nessun campo fuori elenco (niente `id` NetBox nel DTO pubblico)
  assert.deepEqual(Object.keys(p2p).sort(),
    ['cidr', 'description', 'dns', 'gateway', 'name', 'source', 'status', 'vlan']);
});

// ── Cavi (GET /projects/:id/links) ──────────────────────────────────────────
// Il progetto di prova: un cavo disegnato a mano con una nota che contiene una
// password, uno dedotto da LLDP, un'associazione radio e un capo rimasto orfano.
function linksProject() {
  return {
    id: 3, name: 'Cavi',
    state: {
      nodes: [
        { id: 'nb-sw-1', type: 'switch', name: 'SW-ACC' },       // id CON trattini
        { id: 'srv', type: 'server', name: 'SRV' },
        { id: 'ap1', type: 'ap', name: 'AP', radios: [{ band: '5', label: 'wlan0' }] },
        { id: 'tab', type: 'smartphone', name: 'Tablet', radios: [{ band: '5' }] },
      ],
      ports: { 'nb-sw-1-24': { desc: 'PP1-14', ifName: 'Gi0/24' }, 'srv-1': { ifName: 'eno1' } },
      links: [
        { id: 'l1', src: 'nb-sw-1-24', dst: 'srv-1', cableCategory: 'cat6', length: 3, color: 'blue', label: 'C-001',
          cableStatus: 'active', isPermanent: true, mode: 'trunk', trunkVlans: [10, '20'],
          notes: 'admin password=hunter2', installedBy: 'Mario Rossi', installedAt: '2026-01-02' },
        { id: 'l2', src: 'nb-sw-1-2', dst: 'ap1-1', autoLinked: true, protocol: 'lldp', confidence: 0.95, lengthM: '12.5' },
        { id: 'l3', src: 'ap1-r1', dst: 'tab-r1', wireless: true },
        { id: 'l4', src: 'nb-sw-1-3', dst: 'sparito-9' },
        { id: 'l5', src: 'nb-sw-1-4' },                            // senza un capo: non e' un cavo
      ],
    },
  };
}

test('projectToLinks: i due capi, i dati dichiarati, e niente note ne\' persone', () => {
  const out = projectToLinks(linksProject());
  assert.deepEqual(out.map(l => l.id), ['l1', 'l2', 'l3', 'l4']);
  const [l1, l2, l3, l4] = out;
  assert.deepEqual(l1.a, { device: 'nb-sw-1', deviceName: 'SW-ACC', port: '24', portName: 'PP1-14', transceiver: null });
  assert.deepEqual(l1.b, { device: 'srv', deviceName: 'SRV', port: '1', portName: 'eno1', transceiver: null });
  assert.equal(l1.kind, 'cable');
  assert.equal(l1.origin, 'declared');
  assert.equal(l1.protocol, null);
  assert.equal(l1.category, 'cat6');
  assert.equal(l1.lengthM, 3);
  assert.equal(l1.label, 'C-001');
  assert.equal(l1.status, 'active');
  assert.equal(l1.permanent, true);
  assert.deepEqual(l1.trunkVlans, [10, 20]);
  assert.equal(l2.origin, 'deduced');
  assert.equal(l2.protocol, 'lldp');
  assert.equal(l2.lengthM, 12.5);
  assert.equal(l2.permanent, null);
  assert.equal(l3.kind, 'wireless');
  assert.equal(l3.a.deviceName, 'AP');
  // un capo che non e' di un apparato noto resta com'e' scritto, senza inventarne uno
  assert.deepEqual(l4.b, { device: null, deviceName: null, port: 'sparito-9', portName: null, transceiver: null });
  const testo = JSON.stringify(out);
  assert.ok(!/hunter2|password|Mario Rossi/.test(testo), 'note libere e nomi di persone non escono');
});

test('projectToLinks: mai verificato ⇒ proof null; dopo una Verifica lo stato del pannello cavo', () => {
  const p = linksProject();
  assert.deepEqual(projectToLinks(p).map(l => l.proof), [null, null, null, null]);
  const adesso = new Date().toISOString();
  p.state.nodes[0].proof = { status: 'proven', lastProvenAt: adesso };
  p.state.nodes[2].proof = { status: 'proven', lastProvenAt: adesso };
  p.state.links[0].miscabled = { observed: 'x', declared: 'y' };
  const stati = projectToLinks(p).map(l => l.proof);
  assert.equal(stati[0], 'declared-review', 'il vicino osservato contraddice il cavo dichiarato');
  assert.equal(stati[1], 'derived-strong', 'dedotto da LLDP con i due capi provati');
});

test('projectToLinks: progetto vuoto o senza cavi', () => {
  assert.deepEqual(projectToLinks({}), []);
  assert.deepEqual(projectToLinks({ state: { nodes: [], links: null } }), []);
});

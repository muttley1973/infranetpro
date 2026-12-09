'use strict';
// ============================================================
// HA — la lettura fatta a questo indirizzo e' di un'ALTRA unita' dello stesso gruppo?
// ============================================================
// Dopo un failover l'indirizzo del cluster risponde con l'altra unita': i suoi vicini LLDP, la sua FDB e la sua
// ARP sono dell'altra unita', non del nodo che il documento tiene su quell'indirizzo. Credere a quella lettura
// per quel nodo disegnava un SECONDO cavo sulla stessa porta (visto sul banco, 03/11 e 15/11/2026: il cavo
// del firewall B verso la porta dello switch dove e' attaccato il firewall A).
// Questa regola dice SOLO se la lettura e' dell'altra unita'; cosa farne sta nel glue dell'auto-link.
// ============================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const { answeredByHaPartner } = require('../lib/ha-failover.js');

const CL = { group: 'LAB-HA', mode: 'active-passive', members: [{ serial: 'SER-A', name: 'FGT-A' }, { serial: 'SER-B', name: 'FGT-B' }] };
const fw3 = (over = {}, inv = { serialNumber: 'SER-A', model: 'FGT-VM' }, cluster = CL) => ({
  id: 'fw3', name: 'FGT-B', serialNumber: 'SER-B', integration: { host: '10.0.0.50', inventory: inv, ...(cluster ? { cluster } : {}) }, ...over,
});

test('la serie che risponde e\' quella di un altro membro del cluster letto → e\' un\'altra unita\'', () => {
  const n = fw3();
  const r = answeredByHaPartner(n, [n]);
  assert.equal(r.source, 'cluster');
  assert.equal(r.realName, 'FGT-A');
});

test('senza lettura del cluster: la prova e\' il documento (coppia dichiarata + serie del compagno)', () => {
  const b = fw3({ spec: { haPeer: 'fw4' } }, undefined, null);
  const a = { id: 'fw4', name: 'FGT-A', serialNumber: 'SER-A', spec: { haPeer: 'fw3' } };
  assert.equal(answeredByHaPartner(b, [a, b]).source, 'declared');
});

test('la serie che risponde e\' la STESSA documentata → la lettura e\' di questo nodo', () => {
  assert.equal(answeredByHaPartner(fw3({}, { serialNumber: 'SER-B' }), []), null);
});

test('una serie che nessun compagno ha → NON si dice che e\' un\'altra unita\' (un apparato sostituito resta un apparato sostituito)', () => {
  assert.equal(answeredByHaPartner(fw3({}, { serialNumber: 'SER-Z' }), []), null);
});

test('una misura non riconfermata (stale) non decide niente', () => {
  assert.equal(answeredByHaPartner(fw3({}, { serialNumber: 'SER-A', stale: true }), []), null);
  assert.equal(answeredByHaPartner(fw3({}, null), []), null);
});

test('una serie bloccata dall\'utente non si contesta: la lettura resta di questo nodo', () => {
  assert.equal(answeredByHaPartner(fw3({ serialNumberManual: true }), []), null);
});

test('senza una serie documentata o misurata non si puo\' dire', () => {
  assert.equal(answeredByHaPartner(fw3({ serialNumber: '' }), []), null);
  assert.equal(answeredByHaPartner(fw3({}, { serialNumber: '', model: 'x' }), []), null);
});

// ── la lettura di QUESTO poll, non ancora scritta sul nodo ─────────────────────────────────────────
// `applyPollResult` decide cosa scrivere PRIMA di salvare l'inventario nuovo: la domanda «risponde un'altra
// unita'?» va fatta sulla lettura appena arrivata (`fresh`), non sulla misura del giro prima.
test('fresh: la lettura appena arrivata decide, anche se la misura salvata dice che e\' tutto a posto', () => {
  const n = fw3({}, { serialNumber: 'SER-B', model: 'FGT-VM' }, null);   // salvata: risponde il nodo stesso
  assert.equal(answeredByHaPartner(n, [n]), null);
  const r = answeredByHaPartner(n, [n], undefined, { inventory: { serialNumber: 'SER-A', model: 'FGT-VM' }, cluster: CL });
  assert.equal(r.source, 'cluster');
  assert.equal(r.realName, 'FGT-A');
});

test('fresh: una lettura senza identita\' non decide (non si ricade sulla misura vecchia)', () => {
  const n = fw3();   // salvata: risponde A, quindi sarebbe un\'altra unita\'
  assert.ok(answeredByHaPartner(n, [n]));
  assert.equal(answeredByHaPartner(n, [n], undefined, { inventory: {}, cluster: CL }), null);
});

test('fresh: il cluster della lettura nuova vince su quello salvato', () => {
  const n = fw3({}, { serialNumber: 'SER-A' }, { group: 'VECCHIO', members: [{ serial: 'SER-A' }, { serial: 'SER-B' }] });
  const r = answeredByHaPartner(n, [n], undefined, { inventory: { serialNumber: 'SER-A' }, cluster: CL });
  assert.equal(r.group, 'LAB-HA');
});

test('un nodo qualunque, senza HA ne\' cluster, non e\' toccato', () => {
  const sw = { id: 'sw', name: 'SW', serialNumber: 'S1', integration: { inventory: { serialNumber: 'S2' } } };
  assert.equal(answeredByHaPartner(sw, [sw]), null);
  assert.equal(answeredByHaPartner(null, []), null);
});

// ── cio' che dell'ALTRA unita' era gia' scritto sul nodo (09/12/2026) ──────────────────────────────────────────────
// La cura sopra impedisce di SCRIVERE il nome dell'altra unita'. Ma il progetto del banco lo aveva gia' (hostname «FGT-A» sul nodo FGT-B, e i MAC
// delle schede di A sulle porte di B): un vicino che annuncia «FGT-A» si agganciava ancora al nodo di B, e il secondo cavo sulla stessa porta
// rinasceva a ogni Sync anche dopo averlo tolto a mano. `partnerResidue` dice cosa correggere; `applyPollResult` lo applica.
const { partnerResidue } = require('../lib/ha-failover.js');
const ESITO = { source: 'cluster', group: 'LAB-HA', docName: 'FGT-B', realName: 'FGT-A' };

test('residuo: l\'hostname del nodo e\' quello dell\'unita\' che risponde → si scrive il nome che il CLUSTER da\' all\'unita\' documentata', () => {
  assert.equal(partnerResidue({ hostname: 'FGT-A' }, ESITO, 'FGT-A', []).hostname, 'FGT-B');
  assert.equal(partnerResidue({ hostname: 'fgt-a ' }, ESITO, 'FGT-A', []).hostname, 'FGT-B', 'maiuscole e spazi non contano');
});

test('residuo: se il cluster non dice come si chiama l\'unita\' documentata l\'hostname si SVUOTA (mai un nome inventato)', () => {
  assert.equal(partnerResidue({ hostname: 'FGT-A' }, { source: 'cluster', realName: 'FGT-A' }, 'FGT-A', []).hostname, '');
  // prova dal documento (coppia dichiarata): `docName` e' l'etichetta del nodo, non un hostname misurato
  assert.equal(partnerResidue({ hostname: 'FGT-A' }, { source: 'declared', docName: 'Firewall B', realName: 'FGT-A' }, 'FGT-A', []).hostname, '');
});

test('residuo: un hostname scritto a mano, o che non e\' quello dell\'altra unita\', non si tocca', () => {
  assert.equal(partnerResidue({ hostname: 'FGT-A', hostnameManual: true }, ESITO, 'FGT-A', []).hostname, undefined);
  assert.equal(partnerResidue({ hostname: 'FGT-B' }, ESITO, 'FGT-A', []).hostname, undefined);
  assert.equal(partnerResidue({ hostname: '' }, ESITO, 'FGT-A', []).hostname, undefined);
});

test('residuo: i MAC delle schede lette sono dell\'altra unita\' (in qualunque grafia), e i MAC nulli non contano', () => {
  const r = partnerResidue({}, ESITO, 'FGT-A', [{ mac: '50:B6:61:00:35:00' }, { mac: '50-b6-61-00-35-01' }, { mac: '00:00:00:00:00:00' }, { mac: '' }, {}]);
  assert.deepEqual([...r.dropMacs].sort(), ['50:b6:61:00:35:00', '50:b6:61:00:35:01']);
});

test('residuo: senza esito (la lettura e\' del nodo) non c\'e\' niente da correggere', () => {
  const r = partnerResidue({ hostname: 'FGT-A' }, null, 'FGT-A', [{ mac: '50:b6:61:00:35:00' }]);
  assert.equal(r.hostname, undefined);
  assert.equal(r.dropMacs.size, 0);
});

// ── …e chi applica la lettura lo fa davvero (stub DOM: il codice che gira nell'app) ───────────────────────────────
const _path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');
test('applyPollResult: risponde l\'altra unita\' → hostname corretto col nome del cluster e i MAC dell\'altra unita\' tolti dalle porte', () => {
  const ctx = loadApp(_path.join(__dirname, '..')).ctx;
  const out = JSON.parse(run(ctx, `state = _buildDefaultState(); state.nodes.length=0; state.links.length=0; state.racks.length=0;
    state.ports = { 'fw3-1': { ifName: 'port1', mac: '50:b6:61:00:35:00' }, 'fw3-2': { ifName: 'port2', mac: '50:b6:61:00:35:01' } };
    state.nodes.push({ id:'fw3', type:'firewall', name:'FGT-B', hostname:'FGT-A', serialNumber:'SER-B', ports:4, integration:{ driver:'snmp-v2c', host:'10.0.0.50' } });
    state.nodes.push({ id:'fw4', type:'firewall', name:'FGT-A', hostname:'FGT-A', mac:'50:b6:61:00:35:00', ports:4 });
    if(typeof _invalidateIdx==='function') _invalidateIdx();
    applyPollResult('fw3', { ok:true, hostname:'FGT-A',
      inventory:{ serialNumber:'SER-A', model:'FGT-VM' },
      cluster:{ group:'LAB-HA', mode:'active-passive', members:[{serial:'SER-A',name:'FGT-A'},{serial:'SER-B',name:'FGT-B'}] },
      interfaces:[ { index:1, name:'port1', mac:'50:b6:61:00:35:00', operStatus:1, adminStatus:1 }, { index:2, name:'port2', mac:'50:b6:61:00:35:01', operStatus:1, adminStatus:1 } ] },
      {noHistory:true, noRender:true});
    JSON.stringify({ hostname: state.nodes[0].hostname, mac1: state.ports['fw3-1'].mac || null, mac2: state.ports['fw3-2'].mac || null, nomeA: state.nodes[1].hostname, macA: state.nodes[1].mac })`));
  assert.equal(out.hostname, 'FGT-B', 'il nodo di FGT-B non porta piu\' il nome di FGT-A');
  assert.equal(out.mac1, null); assert.equal(out.mac2, null);
  assert.equal(out.nomeA, 'FGT-A'); assert.equal(out.macA, '50:b6:61:00:35:00', 'il nodo dell\'altra unita\' non si tocca');
});

test('applyPollResult: quando risponde il nodo stesso i suoi MAC e il suo nome si scrivono come sempre', () => {
  const ctx = loadApp(_path.join(__dirname, '..')).ctx;
  const out = JSON.parse(run(ctx, `state = _buildDefaultState(); state.nodes.length=0; state.links.length=0; state.racks.length=0; state.ports = {};
    state.nodes.push({ id:'fw3', type:'firewall', name:'FGT-B', serialNumber:'SER-B', ports:4, integration:{ driver:'snmp-v2c', host:'10.0.0.50' } });
    if(typeof _invalidateIdx==='function') _invalidateIdx();
    applyPollResult('fw3', { ok:true, hostname:'FGT-B', inventory:{ serialNumber:'SER-B', model:'FGT-VM' },
      interfaces:[ { index:1, name:'port1', mac:'50:04:5e:00:36:00', operStatus:1, adminStatus:1 } ] }, {noHistory:true, noRender:true});
    JSON.stringify({ hostname: state.nodes[0].hostname, mac1: state.ports['fw3-1'].mac || null })`));
  assert.equal(out.hostname, 'FGT-B');
  assert.equal(String(out.mac1).toLowerCase(), '50:04:5e:00:36:00');
});

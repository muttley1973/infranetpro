'use strict';
// ============================================================
// ALIMENTAZIONE DELL'APPARATO — gli ingressi dichiarati, chi alimenta (letto dalle prese), il giudizio derivato, il PoE
// (lib/power-inlets.js) e il suo collegamento alla scheda del pannello.
// ============================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../lib/power-inlets.js');
const { pduOutletSource } = require('../lib/pdu-layout.js');
const { classifyField } = require('../lib/project-schema.js');
const I18N = require('../lib/i18n.js')._i18nDict;

const leggi = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const pdu = (id, name, outlets, extra) => Object.assign({ id, type: 'pdu', name, powerOutlets: outlets }, extra || {});
const sul = (deviceId, deviceName, portName) => ({ connectionOvr: Object.assign({ deviceId, deviceName }, portName ? { portName } : {}) });
const srv = { id: 'srv1', type: 'server', name: 'SRV-01' };

test('ingressi: voci rotte scartate, connettore fuori elenco = «non indicato», watt interi positivi, al massimo otto', () => {
  assert.deepEqual(P.normalizeInlets({}), []);
  assert.deepEqual(P.normalizeInlets({ powerInlets: 'x' }), []);
  const r = P.normalizeInlets({ powerInlets: [
    null, 'a', { label: '  PSU 1  ', type: 'iec-60320-c14', maxW: '750' },
    { label: 'x'.repeat(40), type: 'schuko-inventato', maxW: -5 },
    { label: 'W', type: 'other', maxW: 0 }, { label: 'W2', maxW: 'molti' }, { maxW: 100001 },
  ] });
  assert.deepEqual(r[0], { label: 'PSU 1', type: 'iec-60320-c14', maxW: 750, external: false });
  assert.equal(r[1].label.length, 24);
  assert.equal(r[1].type, '', 'un connettore fuori dal vocabolario non entra');
  assert.equal(r[1].maxW, null);
  assert.deepEqual(r.slice(2).map((x) => x.maxW), [null, null, null]);
  const molti = P.normalizeInlets({ powerInlets: Array.from({ length: 20 }, (_, i) => ({ label: 'I' + i })) });
  assert.equal(molti.length, P.MAX_POWER_INLETS);
});

test('alimentatore esterno: dichiarato per ingresso, conta solo `true`, e il giudizio sui PDU non cambia', () => {
  const r = P.normalizeInlets({ powerInlets: [
    { label: 'RPS', external: true }, { label: 'a', external: 'true' }, { label: 'b', external: 1 }, { label: 'c', external: false }, { label: 'd' },
  ] });
  assert.deepEqual(r.map((x) => x.external), [true, false, false, false, false], 'solo il booleano true: né «true» scritto, né 1');
  const dich = P.normalizeInlets({ powerInlets: [{ external: true }, { external: true }, {}] });
  const c = (pduId) => ({ pduId });
  const s = P.powerSummary(dich, [c('a')]);
  assert.equal(s.external, 2);
  assert.equal(s.declared, 3);
  assert.equal(P.powerSummary(P.normalizeInlets({ powerInlets: [{}, {}] }), [c('a'), c('b')]).external, 0, 'senza spunta: zero');
  // L'unità esterna non cambia CHI sta su quale PDU: lo stesso giudizio con e senza spunta.
  const senza = P.powerSummary(P.normalizeInlets({ powerInlets: [{}, {}] }), [c('a'), c('a')]);
  const con = P.powerSummary(P.normalizeInlets({ powerInlets: [{ external: true }, { external: true }] }), [c('a'), c('a')]);
  assert.equal(con.redundancy, senza.redundancy);
  assert.equal(P.powerSummary(null, null).external, 0);
});

test('chi alimenta: per id, per id NetBox, per nome (senza badare alle maiuscole); gli altri apparati e il PDU stesso no', () => {
  const nb = { id: 'nb-dev-7', type: 'server', name: 'Lab', source: { deviceId: 7 } };
  const state = { nodes: [
    srv, nb, { id: 'altro', type: 'server', name: 'ALTRO' },
    // l'import NetBox porta l'id NetBox e un nome che nel progetto non c'è: deve bastare l'id; l'ultima presa punta al PDU stesso
    pdu('pduA', 'PDU-A', [{ name: 'P1' }, sul('srv1', 'SRV-01', 'PSU1'), { connectedTo: { deviceId: 7, deviceName: 'nome-nel-dcim', portName: 'PSU2' } }, sul('altro', 'ALTRO'), sul('pduA', 'PDU-A')]),
    pdu('pduB', 'PDU-B', [{ name: 'P1', connectionOvr: { deviceName: 'srv-01' } }]),
  ] };
  const a = P.connectionsTo(state, srv);
  assert.deepEqual(a.map((c) => [c.pduName, c.label, c.portName, c.manual]), [['PDU-A', 'P2', 'PSU1', true], ['PDU-B', 'P1', '', true]], 'id e nome, minuscole comprese');
  const b = P.connectionsTo(state, nb);
  assert.deepEqual(b.map((c) => [c.pduName, c.label, c.portName, c.imported, c.manual]), [['PDU-A', 'P3', 'PSU2', true, false]], 'l\'id NetBox dell\'apparato');
  assert.deepEqual(P.connectionsTo(state, { id: 'nessuno', name: 'Nessuno' }), []);
  assert.deepEqual(P.connectionsTo(state, state.nodes[3]), [], 'un PDU non alimenta se stesso');
  assert.deepEqual(P.connectionsTo(null, srv), []);
});

test('giudizio: derivato dai collegamenti, mai dalla sola dichiarazione', () => {
  const c = (pduId) => ({ pduId });
  const S = (inlets, conns) => P.powerSummary(new Array(inlets).fill({}), conns.map(c)).redundancy;
  assert.equal(S(0, []), 'unknown');
  assert.equal(S(2, []), 'unknown', 'due ingressi dichiarati non dicono niente sulla ridondanza');
  assert.equal(S(0, ['a']), 'single');
  assert.equal(S(1, ['a']), 'single');
  assert.equal(S(2, ['a']), 'partial');
  assert.equal(S(2, ['a', 'a']), 'samePdu');
  assert.equal(S(0, ['a', 'a', 'a']), 'samePdu', 'anche senza ingressi dichiarati: due collegamenti sono due collegamenti');
  assert.equal(S(2, ['a', 'b']), 'multiPdu');
  assert.deepEqual(P.powerSummary(new Array(3).fill({}), [c('a')]), { declared: 3, external: 0, connected: 1, pdus: 1, missing: 2, redundancy: 'partial' });
});

test('menu delle prese: tutte le prese di ogni PDU/UPS, con chi le tiene; un apparato senza prese non compare', () => {
  const state = { racks: [{ id: 'r1', name: 'Rack 1' }], nodes: [
    srv, pdu('pduA', 'PDU-A', [{ name: 'P1' }, sul('srv1', 'SRV-01')], { pduOutletCount: 3, rackId: 'r1' }),
    { id: 'ups1', type: 'ups', name: 'UPS' },
  ] };
  const holder = (id, i) => (id === 'pduA' && i === 1 ? 'SRV-01' : '');
  const ch = P.outletChoices(state, {}, holder);
  assert.deepEqual(ch.map((g) => g.pduName).sort(), ['PDU-A', 'UPS'], 'solo apparati con prese');
  const a = ch.find((g) => g.pduId === 'pduA');
  assert.equal(a.rackName, 'Rack 1');
  assert.deepEqual(a.outlets.map((o) => [o.label, o.takenBy]), [['P1', ''], ['P2', 'SRV-01'], ['P3', '']], 'tante prese quante ne dichiara il PDU');
  assert.equal(ch.find((g) => g.pduId === 'ups1').outlets.length, 8, 'senza elenco: il predefinito del modello');
  // Dopo la compattazione il numero di prese sta in `spec`, e la prima presa scritta crea `powerOutlets` con UNA voce: il PDU
  // non diventa «da una presa» (bug trovato nel browser: il menu perdeva tutte le altre dopo il primo collegamento).
  const compatto = { nodes: [pdu('pduS', 'PDU-S', [sul('srv1', 'SRV-01')], { spec: { pduOutletCount: 4 } })] };
  assert.deepEqual(P.outletChoices(compatto, {})[0].outlets.map((o) => o.label), ['P1', 'P2', 'P3', 'P4']);
  assert.equal(ch.some((g) => g.pduId === 'srv1'), false);
});

test('PoE: dal cavo con classe PoE, da qualunque capo, solo se l\'altro capo può alimentare', () => {
  const nodes = { 'sw1-3': { id: 'sw1', type: 'switch' }, 'ap1-1': { id: 'ap1', type: 'ap' }, 'pc1-1': { id: 'pc1', type: 'pc' } };
  const of = (pid) => nodes[pid] || null;
  const links = [
    { src: 'sw1-3', dst: 'ap1-1', poe: '802.3at' },
    { src: 'pc1-1', dst: 'sw1-3', poe: '802.3af' },
    { src: 'sw1-3', dst: 'ap1-1', poe: 'none' },
    { src: 'sw1-3', dst: 'ap1-1' },
    { src: 'sw1-3', dst: 'zzz-1', poe: '802.3at' },
  ];
  const puo = (o) => o.type === 'switch';
  assert.deepEqual(P.poeSources(links, of, nodes['ap1-1'], puo), [{ poe: '802.3at', fromId: 'sw1', fromPid: 'sw1-3', toPid: 'ap1-1' }]);
  assert.deepEqual(P.poeSources(links, of, nodes['pc1-1'], puo).map((r) => r.poe), ['802.3af'], 'il capo può essere src o dst');
  assert.deepEqual(P.poeSources(links, of, nodes['sw1-3'], puo), [], 'lo switch non è alimentato dai suoi client');
  assert.deepEqual(P.poeSources(null, of, nodes['ap1-1']), []);
});

test('il campo è del documento e ha un posto solo: schema, definizione delle prese, azioni, parole', () => {
  assert.equal(classifyField('node', 'powerInlets'), 'document', 'tipabile dal pannello: sta nell\'export');
  const dev = leggi('src/app-properties-node-devices.js'), port = leggi('src/app-properties-port.js');
  for (const [nome, src] of [['pannello nodo', dev], ['card porta', port]]) {
    assert.match(src, /function _pduOutletSource\([a-z]+\)\{ return pduOutletSource\([a-z]+\); \}/, nome + ': una definizione sola, in lib/pdu-layout.js');
    assert.doesNotMatch(src, /spec\?\.pduOutlets/, nome + ': niente copia della catena di precedenze');
  }
  assert.deepEqual(pduOutletSource({ spec: { powerOutlets: [1] } }), [1]);
  assert.deepEqual(pduOutletSource({ powerOutlets: [2], spec: { powerOutlets: [1] } }), [2], 'il nodo prima di spec');
  assert.deepEqual(pduOutletSource({ pduOutlets: [3] }), [3]);
  assert.deepEqual(pduOutletSource(null), []);
  for (const act of ['power-inlet-add', 'power-inlet-del', 'power-inlet-field', 'power-connect', 'power-goto']) {
    assert.match(dev, new RegExp("'" + act + "':"), act + ' registrata');
  }
  assert.match(dev, /power: _powerInletsSectionHtml\(n, facts\)/, 'la scheda usa gli stessi dati del riepilogo');
  const nodo = leggi('src/app-properties-node.js');
  assert.match(nodo, /_powerInletsHtml = _dc\.power/);
  assert.match(nodo, /\+ _layoutPortsHtml\s+\+ _powerInletsHtml/, 'sui rack sta dopo il layout porte');
  assert.match(nodo, /h \+= _powerInletsHtml \+ _integrationHtml/, 'sui floor sta prima dell\'integrazione');
  const chiavi = new Set([...dev.matchAll(/t\('(pwi\.[a-zA-Z0-9.-]*[a-zA-Z0-9])'/g)].map((m) => m[1]));
  for (const ty of P.POWER_INLET_TYPES) chiavi.add('pwi.type.' + ty);
  assert.ok(chiavi.size > 25);
  for (const lingua of ['it', 'en']) for (const k of chiavi) assert.ok(I18N[lingua][k], lingua + ' ' + k);
});

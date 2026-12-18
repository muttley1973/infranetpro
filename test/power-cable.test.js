'use strict';
// Il cavo di alimentazione come oggetto (lib/power-cable.js): l'elenco nasce dalle prese, il record dai dati che la persona scrive,
// «Ripristina» rimette sulla presa la coppia registrata. Il collegamento «vivo» sta SOLO sulla presa.
const test = require('node:test');
const assert = require('node:assert/strict');
const pc = require('../lib/power-cable.js');

function stato() {
  return {
    nodes: [
      { id: 'pdu1', type: 'pdu', name: 'PDU-A', rackId: 'r1', spec: { pduOutletCount: 4 },
        powerOutlets: [{ name: 'P1' }, { name: 'P2' }, { name: 'P3', connectionOvr: { deviceId: 'srv1', deviceName: 'SRV-01', portName: 'PSU1' } }, { name: 'P4' }] },
      { id: 'srv1', type: 'server', name: 'SRV-01', rackId: 'r1', powerInlets: [{ label: 'PSU1', type: 'iec-60320-c14' }, { label: 'PSU2', type: 'iec-60320-c14' }] },
      { id: 'srv2', type: 'server', name: 'SRV-02', rackId: 'r1', powerInlets: [{ label: 'PSU1', type: 'iec-60320-c14' }] },
    ],
    links: [],
  };
}
const unico = (s) => pc.cableList(s)[0];

test('i cavi che le prese dicono compaiono senza record, e leggere non scrive niente', () => {
  const s = stato();
  const prima = JSON.stringify(s);
  const list = pc.cableList(s);
  assert.equal(list.length, 1);
  const c = list[0];
  assert.equal(c.record, null);
  assert.equal(c.status, 'ok');
  assert.equal(c.holderName, 'PDU-A');
  assert.equal(c.outletNo, 3);
  assert.equal(c.nodeName, 'SRV-01');
  assert.equal(c.inletLabel, 'PSU1');
  assert.match(c.id, /^pc:pdu1:/);
  assert.equal(JSON.stringify(s), prima, 'nessuna scrittura: il progetto di ieri si apre com\'era');
  assert.equal(s.powerCables, undefined);
});

test('scrivere un dato fa nascere il record, con gli id stabili di presa e ingresso', () => {
  const s = stato();
  const rec = pc.setCableField(s, unico(s), 'type', 'C13–C14');
  assert.ok(rec && rec.id);
  assert.equal(rec.type, 'C13–C14');
  assert.equal(s.powerCables.length, 1);
  assert.ok(s.nodes[0].powerOutlets[2].id, 'la presa ha ora un id');
  assert.ok(s.nodes[1].powerInlets[0].id, 'l\'ingresso ha ora un id');
  assert.equal(rec.a.outletId, s.nodes[0].powerOutlets[2].id);
  assert.equal(rec.b.inletId, s.nodes[1].powerInlets[0].id);
  // la voce adesso porta l'id del record e lo stesso collegamento
  const c = unico(s);
  assert.equal(c.id, rec.id);
  assert.equal(c.status, 'ok');
  assert.equal(pc.cableList(s).length, 1, 'un solo cavo, non due');
});

test('i campi si puliscono: lunghezza, colore in elenco, testi corti; un campo svuotato si toglie', () => {
  const s = stato();
  let c = unico(s);
  pc.setCableField(s, c, 'lengthM', '1,5');
  assert.equal(s.powerCables[0].lengthM, 1.5);
  assert.equal(pc.setCableField(s, unico(s), 'lengthM', '-3'), null, 'una lunghezza assurda non entra');
  assert.equal(pc.setCableField(s, unico(s), 'lengthM', '5000'), null);
  assert.equal(s.powerCables[0].lengthM, 1.5, 'e quella di prima resta');
  assert.equal(pc.setCableField(s, unico(s), 'color', 'rosa-shocking'), null, 'un colore fuori elenco non entra');
  pc.setCableField(s, unico(s), 'color', 'red');
  assert.equal(s.powerCables[0].color, 'red');
  pc.setCableField(s, unico(s), 'type', 'x'.repeat(90));
  assert.equal(s.powerCables[0].type.length, 40);
  pc.setCableField(s, unico(s), 'note', 'dietro il montante');
  pc.setCableField(s, unico(s), 'lengthM', '');
  assert.equal('lengthM' in s.powerCables[0], false, 'svuotato = tolto');
  assert.equal(pc.setCableField(s, unico(s), 'ampere', '16'), null, 'un campo che non c\'è non si scrive');
});

test('riordinando le prese il cavo segue la sua presa: lo stesso record, il nuovo posto', () => {
  const s = stato();
  pc.setCableField(s, unico(s), 'type', 'C13–C14');
  const id = s.powerCables[0].id;
  const o = s.nodes[0].powerOutlets;
  [o[0], o[2]] = [o[2], o[0]];   // la presa col cavo passa dal posto 3 al posto 1
  const c = unico(s);
  assert.equal(c.id, id);
  assert.equal(c.outletIndex, 0);
  assert.equal(c.status, 'ok');
});

test('la presa dice altro: «moved», e Ripristina rimette il collegamento registrato', () => {
  const s = stato();
  pc.setCableField(s, unico(s), 'type', 'C13–C14');
  s.nodes[0].powerOutlets[2].connectionOvr = { deviceId: 'srv2', deviceName: 'SRV-02', portName: 'PSU1' };
  let c = unico(s);
  assert.equal(c.status, 'moved');
  assert.equal(c.nodeName, 'SRV-02', 'la scheda legge dalla presa cosa c\'è adesso');
  const patch = pc.restorePatch(s, c);
  assert.equal(patch.ok, true);
  assert.deepEqual(patch.connectionOvr, { deviceId: 'srv1', deviceName: 'SRV-01', portName: 'PSU1' });
  assert.equal(patch.outletIndex, 2);
  s.nodes[0].powerOutlets[patch.outletIndex].connectionOvr = patch.connectionOvr;
  c = unico(s);
  assert.equal(c.status, 'ok');
  assert.equal(pc.restorePatch(s, c).reason, 'already', 'a posto: niente da ripristinare');
});

test('la presa non è più collegata: il record resta e Ripristina lo ricollega', () => {
  const s = stato();
  pc.setCableField(s, unico(s), 'type', 'C13–C14');
  delete s.nodes[0].powerOutlets[2].connectionOvr;
  const list = pc.cableList(s);
  assert.equal(list.length, 1);
  assert.equal(list[0].status, 'unplugged');
  assert.equal(list[0].live, false);
  assert.equal(list[0].outletNo, 3);
  const patch = pc.restorePatch(s, list[0]);
  assert.equal(patch.ok, true);
  assert.equal(patch.connectionOvr.deviceId, 'srv1');
});

test('dopo un reimport le prese non hanno più id: si ritrovano per nome sullo stesso apparato', () => {
  const s = stato();
  pc.setCableField(s, unico(s), 'type', 'C13–C14');
  // le prese rifatte da zero: stessi nomi, niente id, il collegamento perso
  s.nodes[0].powerOutlets = [{ name: 'P1' }, { name: 'P2' }, { name: 'P3' }, { name: 'P4' }];
  const c = pc.cableList(s)[0];
  assert.equal(c.status, 'unplugged');
  assert.equal(c.outletIndex, 2, 'P3 si ritrova per nome');
  const patch = pc.restorePatch(s, c);
  assert.equal(patch.ok, true);
  assert.equal(patch.outletIndex, 2);
});

test('apparato cancellato: «gone», e Ripristina dice perché non può', () => {
  const s = stato();
  pc.setCableField(s, unico(s), 'type', 'C13–C14');
  s.nodes = s.nodes.filter((n) => n.id !== 'srv1');
  const c = pc.cableList(s)[0];
  assert.equal(c.status, 'gone');
  assert.equal(pc.restorePatch(s, c).reason, 'no-device');
  assert.equal(pc.restorePatch(s, { record: null }).reason, 'no-record');
});

test('un cavo senza ingresso su cui appoggiarsi non ha record: niente capo B inventato', () => {
  const s = stato();
  s.nodes[1].powerInlets = [];
  const c = pc.cableList(s)[0];
  assert.equal(c, undefined, 'senza ingressi dichiarati il cavo non e\' un cavo disegnabile');
  const s2 = stato();
  s2.nodes[1].powerInlets = [{ label: 'PSU9' }];
  s2.nodes[0].powerOutlets[2].connectionOvr.portName = 'PSU1';
  const e = pc.cableList(s2)[0];
  assert.equal(e.inletIndex, 0, 'il nome non torna: prende il primo ingresso libero, come il disegno del retro');
});

test('normalizeCable scarta i record senza capi e gli id doppi', () => {
  assert.equal(pc.normalizeCable(null), null);
  assert.equal(pc.normalizeCable({ id: 'x', a: {}, b: {} }), null);
  const s = stato();
  s.powerCables = [
    { id: 'c1', a: { nodeId: 'pdu1', label: 'P3' }, b: { nodeId: 'srv1', label: 'PSU1' } },
    { id: 'c1', a: { nodeId: 'pdu1', label: 'P1' }, b: { nodeId: 'srv1', label: 'PSU2' } },
    'testo', { id: 'c3' },
  ];
  assert.equal(pc.cableRecords(s).length, 1);
});

test('un UPS fornisce energia come un PDU', () => {
  const s = stato();
  s.nodes[0].type = 'ups';
  const c = pc.cableList(s);
  assert.equal(c.length, 1);
});

test('l\'esportazione JSON del progetto porta il registro dei cavi, con i soli campi del cavo', () => {
  const { createPortableProjectExport } = require('../lib/project-format.js');
  const s = stato();
  s.powerCables = [{ id: 'cab_x', a: { nodeId: 'pdu1', outletId: 'po_1', label: 'P1' }, b: { nodeId: 'srv1', inletId: 'pi_1', label: 'PSU 1' }, type: 'C13-C14', lengthM: 2, color: 'red', note: 'dietro il montante' }];
  const out = createPortableProjectExport(s, { projectName: 'Prova' });
  assert.equal(out.state.powerCables.length, 1, 'il registro esce');
  assert.equal(out.state.powerCables[0].id, 'cab_x');
  assert.equal(out.state.powerCables[0].lengthM, 2);
  assert.equal(out.state.powerCables[0].a.outletId, 'po_1', 'i due capi restano agganciati per id stabile');
});

'use strict';
// Il cavo di alimentazione per i fogli (dossier, CSV, API): una riga per cavo, la stessa per tutti, solo dati dichiarati.
const test = require('node:test');
const assert = require('node:assert/strict');
const rep = require('../lib/power-cable-report.js');
const pc = require('../lib/power-cable.js');

const IT = { outlet: (n) => 'presa ' + n, inlet: (n) => 'ingresso ' + n };
function stato() {
  return {
    racks: [{ id: 'r1', name: 'Rack Lab' }],
    nodes: [
      { id: 'pdu1', type: 'pdu', name: 'PDU-A', rackId: 'r1', spec: { pduOutletCount: 4 },
        powerOutlets: [{ name: 'P1', connectionOvr: { deviceId: 'srv2', deviceName: 'SRV-02', portName: 'PSU1' } }, { name: 'P2' },
          { name: 'P3', connectionOvr: { deviceId: 'srv1', deviceName: 'SRV-01', portName: 'PSU1' } }] },
      { id: 'srv1', type: 'server', name: 'SRV-01', rackId: 'r1', powerInlets: [{ label: 'PSU1', type: 'iec-60320-c14' }] },
      { id: 'srv2', type: 'server', name: 'SRV-02', rackId: 'r1', powerInlets: [{ label: '' }] },
    ],
  };
}

test('una riga per cavo, con i nomi dei due capi e il rack, senza dati inventati', () => {
  const r = rep.buildPowerCableReport(stato());
  assert.equal(r.rows.length, 2);
  assert.deepEqual(r.rows.map((x) => [x.holderName, x.outletNo, x.deviceName]), [['PDU-A', 1, 'SRV-02'], ['PDU-A', 3, 'SRV-01']], 'ordine per presa');
  assert.equal(r.rows[0].rack, 'Rack Lab');
  assert.equal(r.rows[1].cableType, '');
  assert.equal(r.rows[1].lengthM, null, 'una lunghezza non scritta resta vuota, non zero');
  assert.equal(r.rows[1].recorded, false);
  assert.deepEqual(r.totals, { cables: 2, recorded: 0, outOfPlace: 0, withLength: 0, lengthM: 0 });
});

test('i dati scritti dalla persona entrano, e i totali sommano solo quelli', () => {
  const s = stato();
  pc.setCableField(s, pc.cableList(s).find((c) => c.outletNo === 3), 'type', 'C13–C14');
  pc.setCableField(s, pc.cableList(s).find((c) => c.outletNo === 3), 'lengthM', '1,5');
  pc.setCableField(s, pc.cableList(s).find((c) => c.outletNo === 1), 'lengthM', '2');
  const r = rep.buildPowerCableReport(s);
  const tre = r.rows.find((x) => x.outletNo === 3);
  assert.deepEqual([tre.cableType, tre.lengthM, tre.recorded], ['C13–C14', 1.5, true]);
  assert.equal(r.totals.recorded, 2);
  assert.equal(r.totals.withLength, 2);
  assert.equal(r.totals.lengthM, 3.5);
});

test('un cavo fuori posto si conta e si dice', () => {
  const s = stato();
  pc.setCableField(s, pc.cableList(s).find((c) => c.outletNo === 3), 'type', 'C13–C14');
  s.nodes[0].powerOutlets[2].connectionOvr = { deviceId: 'srv2', deviceName: 'SRV-02', portName: 'PSU1' };
  s.nodes[0].powerOutlets[0] = { name: 'P1' };
  const r = rep.buildPowerCableReport(s);
  assert.equal(r.totals.outOfPlace, 1);
  assert.equal(r.rows.find((x) => x.status === 'moved').deviceName, 'SRV-02');
});

test('le due righe dell\'etichetta si leggono dai due capi, con le parole di chi chiama', () => {
  const row = rep.buildPowerCableReport(stato()).rows[1];
  assert.deepEqual(rep.labelLines(row, IT), ['PDU-A · presa 3', '→ SRV-01 · PSU1']);
  const senzaNome = rep.buildPowerCableReport(stato()).rows[0];
  assert.deepEqual(rep.labelLines(senzaNome, IT), ['PDU-A · presa 1', '→ SRV-02 · ingresso 1'], 'un ingresso senza nome si legge dal suo numero');
  const en = rep.labelLines(row, { outlet: (n) => 'outlet ' + n, inlet: (n) => 'inlet ' + n });
  assert.equal(en[0], 'PDU-A · outlet 3');
});

test('una presa col nome scritto dalla persona lo tiene', () => {
  const s = stato();
  s.nodes[0].powerOutlets[2].name = 'C13-3';
  const row = rep.buildPowerCableReport(s).rows.find((x) => x.deviceName === 'SRV-01');
  assert.equal(rep.labelLines(row, IT)[0], 'PDU-A · C13-3');
});

test('il CSV ha le colonne nell\'ordine del foglio', () => {
  const row = rep.buildPowerCableReport(stato()).rows[1];
  const c = rep.csvRow(row, IT);
  assert.deepEqual(Object.keys(c), rep.CSV_FIELDS.slice());
  assert.equal(c.outlet, 'presa 3');
  assert.equal(c.lengthM, '');
});

test('nessuna riga se il progetto non ha cavi di alimentazione', () => {
  const r = rep.buildPowerCableReport({ nodes: [], racks: [] });
  assert.deepEqual(r.rows, []);
  assert.equal(r.totals.cables, 0);
});

'use strict';
// ============================================================
// La rinumerazione degli id dei nodi porta con se' i riferimenti da un apparato all'altro
// ============================================================
// `_normalizeProjectNodeIds` riscrive gli id che non seguono lo schema (`core-shelf` → `shf1`) e rimappa i capi dei cavi, le chiavi delle porte e i LAG. Non
// rimappava `node.shelfId` (gli ospiti di un ripiano con un id non standard uscivano dal ripiano), `powerOutlets[].connectionOvr.deviceId` (i cavi di
// alimentazione dei PDU perdevano il capo) e `spec.haPeer` (la coppia HA).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

let APP;
test("carica l'app nel DOM finto", () => { APP = loadApp(path.join(__dirname, '..')); assert.ok(APP.ctx); });
const J = (code) => JSON.parse(run(APP.ctx, "(() => { try { " + code + " } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.message||e) }); } })()"));

const STATO = `
  const s = Object.assign(_buildDefaultState(), { racks: [{ id: 'r1', sizeU: 24 }], links: [], ports: {}, nodes: [
    { id: 'shelf-nord', type: 'shelf', name: 'Mensola', rackId: 'r1', rackU: 3, sizeU: 1 },
    { id: 'nas-ospite', type: 'nas', name: 'NAS', shelfId: 'shelf-nord', x: 10, y: 10 },
    { id: 'srv-uno', type: 'server', name: 'SRV', rackId: 'r1', rackU: 10, sizeU: 2, spec: { haPeer: 'srv-due' } },
    { id: 'srv-due', type: 'server', name: 'SRV2', rackId: 'r1', rackU: 12, sizeU: 2, spec: { haPeer: 'srv-uno' } },
    { id: 'pdu-a', type: 'pdu', name: 'PDU', rackId: 'r1', rackU: 1, sizeU: 1, pduOutletCount: 4, powerOutlets: [
      { name: 'P1', connectionOvr: { deviceId: 'srv-uno', deviceName: 'SRV', portName: 'PS1' } }, { name: 'P2' },
      { name: 'P3', connectionOvr: { deviceId: 'srv-due', deviceName: 'SRV2' } }, { name: 'P4', connectionOvr: { deviceName: 'solo nome' } } ] },
  ] });
  const out = _migrateState(s);
  const byName = (n) => out.nodes.find(x => x.name === n);
`;

test('gli id fuori schema si rinumerano (il caso di partenza) e i riferimenti seguono', () => {
  const r = J(STATO + `
    const sh = byName('Mensola'), nas = byName('NAS'), a = byName('SRV'), b = byName('SRV2'), pdu = byName('PDU');
    return JSON.stringify({ ok:true, shId: sh.id, nasShelf: nas.shelfId, aId: a.id, bId: b.id, aPeer: a.spec.haPeer, bPeer: b.spec.haPeer,
      p1: pdu.powerOutlets[0].connectionOvr, p3: pdu.powerOutlets[2].connectionOvr, p4: pdu.powerOutlets[3].connectionOvr, p2: pdu.powerOutlets[1] });`);
  assert.ok(r.ok, r.err);
  assert.notEqual(r.shId, 'shelf-nord', 'l\'id e\' stato rinumerato (altrimenti il caso non prova niente)');
  assert.equal(r.nasShelf, r.shId, 'l\'ospite sta ancora sul suo ripiano');
  assert.equal(r.aPeer, r.bId, 'la coppia HA punta al nuovo id');
  assert.equal(r.bPeer, r.aId);
  assert.equal(r.p1.deviceId, r.aId, 'il cavo della presa 1 ha ancora il suo capo');
  assert.equal(r.p3.deviceId, r.bId);
  assert.deepEqual(r.p1.portName, 'PS1', 'il resto del collegamento resta');
  assert.deepEqual(r.p4, { deviceName: 'solo nome' }, 'un collegamento scritto con il solo nome non si tocca');
  assert.deepEqual(r.p2, { name: 'P2' });
});

test('un id gia\' in schema non si tocca, e un riferimento a un apparato che non c\'e\' resta com\'e\'', () => {
  const r = J(`
    const s = Object.assign(_buildDefaultState(), { racks: [], links: [], ports: {}, nodes: [
      { id: 'sw1', type: 'switch', name: 'SW', shelfId: 'fantasma', spec: { haPeer: 'sw9' } } ] });
    const out = _migrateState(s);
    return JSON.stringify({ ok:true, id: out.nodes[0].id, shelf: out.nodes[0].shelfId, peer: out.nodes[0].spec.haPeer });`);
  assert.ok(r.ok, r.err);
  assert.deepEqual([r.id, r.shelf, r.peer], ['sw1', 'fantasma', 'sw9']);
});

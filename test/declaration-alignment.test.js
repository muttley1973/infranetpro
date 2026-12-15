'use strict';
// Progetto e apparato: una riga per apparato con le DUE strade (lib/declaration-alignment.js). L'app non sa chi si e' mosso per ultimo.
const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../lib/declaration-proposals.js');
const W = require('../lib/declaration-writeback.js');
const A = require('../lib/declaration-alignment.js');

const DECL = {};   // i nomi sono fissi: stanza, rack, unita
const RACKS = [{ id: 'r1', name: 'Rack A', sizeU: 42 }, { id: 'r2', name: 'Rack B', sizeU: 42 }];
const node = (id, loc, extra) => Object.assign({ id, name: id.toUpperCase(), type: 'switch', ip: '10.0.0.' + id.slice(2), brand: 'Cisco', sizeU: 1,
  integration: loc === undefined ? undefined : { system: { sysLocation: loc } } }, extra || {});
const run = (nodes) => A.alignmentRows(
  P.placementProposals({ nodes, racks: RACKS, declarations: DECL }),
  W.writebackPlan({ nodes, racks: RACKS, declarations: DECL }));
const byId = (r, id) => r.rows.find((x) => x.nodeId === id);

test('aligned: i due dicono lo stesso posto — nessuna azione', () => {
  const r = run([node('sw1', 'r=Rack A; u=5', { rackId: 'r1', rackU: 5 })]);
  const row = byId(r, 'sw1');
  assert.deepEqual([row.kind, row.status, row.adopt, row.write], ['aligned', 'ok', null, null]);
  assert.equal(r.todo, 0);
});

test('conflict: il progetto dice un posto e l\'apparato un altro — le DUE strade, e nessuna scelta fatta per la persona', () => {
  const r = run([node('sw1', 'r=Rack A; u=12', { rackId: 'r2', rackU: 5 })]);
  const row = byId(r, 'sw1');
  assert.equal(row.kind, 'conflict'); assert.equal(row.status, 'differs');
  assert.deepEqual(row.project, { rack: 'Rack B', unit: 5 });
  assert.deepEqual([row.device.rack, row.device.unit], ['Rack A', 12]);
  assert.ok(row.adopt && row.adopt.status === 'move', 'adotta la lettura: il progetto va in Rack A, U 12');
  assert.ok(row.write && /r=Rack B; u=5/.test(row.write.text), 'oppure riscrivi l\'apparato con quello del progetto');
});

test('conflict con l\'unita\' occupata: si puo\' ancora riscrivere l\'apparato, non adottare — e si dice perche\'', () => {
  const other = node('sw9', null, { rackId: 'r1', rackU: 12, name: 'Firewall', ip: '' });
  const r = run([node('sw1', 'r=Rack A; u=12', { rackId: 'r2', rackU: 5 }), other]);
  const row = byId(r, 'sw1');
  assert.equal(row.kind, 'conflict'); assert.equal(row.adopt, null); assert.ok(row.write);
  assert.equal(row.why, 'busy'); assert.deepEqual(row.blockers, ['Firewall']);
});

test('deviceOnly: il progetto non ha un posto, l\'apparato lo dice — solo adotta', () => {
  const r = run([node('sw1', 'r=Rack A; u=3')]);
  const row = byId(r, 'sw1');
  assert.deepEqual([row.kind, row.status, row.write], ['deviceOnly', 'place', null]);
  assert.ok(row.adopt); assert.equal(row.project, null);
  assert.equal(run([node('sw1', 'r=Nuovo; u=3')]).rows[0].status, 'newrack');
});

test('projectOnly: il progetto ha un posto, l\'apparato non lo dice — solo riscrivi (vuoto, fuori formato, mai letto)', () => {
  for (const [loc, st] of [['', 'empty'], ['PNET', 'missing'], [undefined, 'unread']]) {
    const row = byId(run([node('sw1', loc, { rackId: 'r1', rackU: 4 })]), 'sw1');
    assert.deepEqual([row.kind, row.status, !!row.adopt, !!row.write], ['projectOnly', st, false, true], String(loc));
  }
});

test('un costruttore che non so scrivere: la riga c\'e\', ma non c\'e\' la strada «riscrivi»', () => {
  const row = byId(run([node('sw1', 'PNET', { rackId: 'r1', rackU: 4, brand: 'Zyxel' })]), 'sw1');
  assert.deepEqual([row.kind, row.write, row.unwritable], ['projectOnly', null, true]);
});

test('blocked: la lettura non si puo\' adottare (incompleta, non ci sta) e il progetto non ha un posto', () => {
  const r = run([node('sw1', 'r=Rack A'), node('sw2', 'r=Rack A; u=99')]);
  assert.deepEqual([byId(r, 'sw1').kind, byId(r, 'sw1').status], ['blocked', 'partial']);
  assert.deepEqual([byId(r, 'sw2').kind, byId(r, 'sw2').status], ['blocked', 'outside']);
});

test('l\'ordine: prima cio\' che chiede una decisione, l\'allineato in fondo; e «da decidere» conta solo le due che chiedono una scelta', () => {
  const r = run([
    node('sw1', 'r=Rack A; u=5', { rackId: 'r1', rackU: 5 }),                 // aligned
    node('sw2', 'r=Rack A; u=9', { rackId: 'r2', rackU: 5 }),                 // conflict
    node('sw3', 'r=Rack A; u=3'),                                              // deviceOnly
    node('sw4', '', { rackId: 'r1', rackU: 20 }),                                 // projectOnly
    node('sw5', 'r=Rack A'),                                                   // blocked
  ]);
  assert.deepEqual(r.rows.map((x) => x.kind), ['conflict', 'deviceOnly', 'projectOnly', 'blocked', 'aligned']);
  assert.equal(r.todo, 2, 'conflitto e «lo dice solo l\'apparato»: due decisioni');
  assert.equal(r.unlabelled, 1, 'chi non dice dove e\' non e\' un errore, e non entra nel conto');
  assert.deepEqual(r.counts, { aligned: 1, conflict: 1, deviceOnly: 1, projectOnly: 1, blocked: 1 });
});

test('senza chiavi o significati dichiarati non esce nessuna riga', () => {
  const r = A.alignmentRows(P.placementProposals({ nodes: [node('sw1', 'x')], racks: RACKS, declarations: null }), W.writebackPlan({ nodes: [node('sw1', 'x')], racks: RACKS, declarations: null }));
  assert.deepEqual([r.rows.length, r.todo], [0, 0]);
});

test('«Ignora»: lo stesso disaccordo non si ripropone; se l\'apparato dice un altro posto, torna', () => {
  const nodes = (loc) => [node('sw1', loc, { rackId: 'r2', rackU: 5 })];
  const asked = (loc, ignored) => A.alignmentRows(
    P.placementProposals({ nodes: nodes(loc), racks: RACKS, declarations: DECL }),
    W.writebackPlan({ nodes: nodes(loc), racks: RACKS, declarations: DECL }), ignored);
  const first = asked('r=Rack A; u=12').rows[0];
  assert.equal(first.kind, 'conflict');
  assert.equal(first.placeKey, A.placeKey('Rack A', 12));
  const ign = { sw1: first.placeKey };
  const again = asked('R = rack a; u=12', ign);
  assert.equal(again.rows[0].kind, 'ignored', 'lo stesso posto (anche scritto in modo diverso): resta ignorato');
  assert.equal(again.todo, 0, 'e non chiede piu\' una decisione');
  assert.equal(asked('r=Rack A; u=13', ign).rows[0].kind, 'conflict', 'se l\'apparato dice altro il disaccordo e\' nuovo');
  assert.equal(asked('r=Rack A; u=12', {}).rows[0].kind, 'conflict', 'senza ignorati non cambia niente');
});

test('la stanza che manca o e\' diversa: d\'accordo sul posto, e c\'e\' una riga da scrivere (nessuna decisione)', () => {
  const racks = [{ id: 'r1', name: 'Rack A', sizeU: 42, x: 100, y: 100 }];
  const nodes = [node('sw1', 's=CED; r=Rack A; u=5', { rackId: 'r1', rackU: 5 }), { id: 'room', type: 'room', name: 'Server Room', x: 0, y: 0, w: 400, h: 400 }];
  const r = A.alignmentRows(P.placementProposals({ nodes, racks, declarations: DECL }), W.writebackPlan({ nodes, racks, declarations: DECL }));
  const row = r.rows.find((x) => x.nodeId === 'sw1');
  assert.deepEqual([row.kind, row.status, row.labelOnly, row.roomDiffers, row.room], ['aligned', 'room', true, true, { project: 'Server Room', device: 'CED' }]);
  assert.ok(row.write && /s=Server Room; r=Rack A; u=5/.test(row.write.text));
  assert.equal(r.todo, 0);
});

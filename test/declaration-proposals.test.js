'use strict';
// Dalla posizione LETTA a una proposta di collocazione (lib/declaration-proposals.js): ogni esito, e cosa NON si propone mai.
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../lib/declarations.js');
const P = require('../lib/declaration-proposals.js');

const DECL = {};   // i nomi sono fissi: stanza, rack, unita
const sys = (loc) => ({ integration: { system: { sysLocation: loc } } });
const node = (id, loc, extra) => Object.assign({ id, name: id.toUpperCase(), type: 'switch', sizeU: 1 }, loc === null ? {} : sys(loc), extra || {});
const racks = [{ id: 'r1', name: 'Rack A', sizeU: 42 }, { id: 'r2', name: 'Rack B', sizeU: 12 }];
const run = (nodes, over) => P.placementProposals(Object.assign({ nodes, racks, declarations: DECL }, over || {}));
const one = (loc, extra, over) => run([node('sw', loc, extra)], over).items[0];

test('i significati delle chiavi: puntano a chiavi dichiarate, una chiave un significato, mai dal nome', () => {
  const keys = D.sanitizeKeys(['sala', 'rack', 'u']);
  assert.deepEqual(D.sanitizeRoles({ rack: 'rack', unit: 'u', room: 'sala' }, keys), { room: 'sala', rack: 'rack', unit: 'u' });
  assert.deepEqual(D.sanitizeRoles({ rack: 'RACK', unit: 'rack', room: 'piano' }, keys), { rack: 'rack' }, 'una chiave ha un solo significato; una non dichiarata non conta');
  assert.equal(D.sanitizeRoles({ rack: 'x' }, keys), null);
  assert.equal(D.sanitizeRoles(['rack'], keys), null);
  assert.deepEqual(D.declaredRoles(DECL), { room: 's', rack: 'r', unit: 'u' }, 'i significati dei nomi sono fissi');
  assert.deepEqual(D.declaredRoles({ location: { keys: ['rack'] } }), { room: 's', rack: 'r', unit: 'u' }, 'quello che il progetto aveva salvato non conta');
});

test('i nomi sono fissi: senza dichiarare niente si legge e si propone', () => {
  const r = run([node('a', 'r=A; u=3')], { declarations: null });
  assert.deepEqual([r.ready, r.why, r.items.length], [true, '', 1]);
  const old = run([node('a', 'r=A; u=3')], { declarations: { location: { keys: ['rack'] } } });
  assert.equal(old.items.length, 1, 'un vecchio elenco di chiavi salvato da una versione di prova non toglie niente');
});

test('place: l\'apparato non e\' in nessun rack, il rack c\'e\' e l\'unita\' e\' libera', () => {
  const it = one('s=CED; r=Rack A; u=12', {});
  assert.equal(it.status, 'place'); assert.equal(it.adoptable, true);
  assert.deepEqual(it.target, { rackId: 'r1', rackName: 'Rack A', unit: 12, create: false });
  assert.deepEqual(it.read, { room: 'CED', rack: 'Rack A', unit: '12' });
  assert.equal(it.current, null);
  assert.deepEqual(P.placementPatch(it), { createRack: null, rackId: 'r1', rackU: 12 });
});

test('i nomi dei rack si confrontano per chiave, non per stringa — e «A» non e\' «Rack A»', () => {
  assert.equal(one('r=A; u=3').status, 'newrack', 'un nome piu\' corto non si completa: niente indovinare');
  assert.equal(one('r=  RACK   a ; u=3').status, 'place');
  assert.equal(P.rackKey('  Rack   A '), P.rackKey('rack a'));
});

test('same: gia\' li\' — niente da fare, non e\' adottabile', () => {
  const it = one('r=Rack A; u=5', { rackId: 'r1', rackU: 5 });
  assert.deepEqual([it.status, it.adoptable], ['same', false]);
});

test('move: documentato altrove — si mostrano tutti e due i posti', () => {
  const it = one('r=Rack B; u=3', { rackId: 'r1', rackU: 20 });
  assert.equal(it.status, 'move'); assert.equal(it.adoptable, true);
  assert.deepEqual(it.current, { rack: 'Rack A', unit: 20 });
  assert.equal(it.target.rackName, 'Rack B');
  assert.equal(one('r=Rack A; u=7', { rackId: 'r1', rackU: 5 }).status, 'move', 'stesso rack, altra unita\'');
});

test('newrack: il rack non c\'e\' — si propone di crearlo con l\'altezza passata, mai indovinata dal testo', () => {
  const it = one('r=Z9; u=4');
  assert.equal(it.status, 'newrack'); assert.equal(it.adoptable, true);
  assert.deepEqual(P.placementPatch(it, 24), { createRack: { name: 'Z9', sizeU: 24 }, rackId: null, rackU: 4 });
  assert.equal(P.placementPatch(it).createRack.sizeU, 42);
  assert.equal(one('r=Z9; u=40', {}, { newRackSizeU: 24 }).status, 'outside', 'oltre l\'altezza del rack nuovo');
});

test('busy: l\'unita\' e\' di un altro apparato — nessuna proposta, e si dice chi la occupa (anche a cavallo, per altezza)', () => {
  const other = node('x', null, { rackId: 'r1', rackU: 11, sizeU: 2, name: 'Firewall' });
  const r = run([node('sw', 'r=Rack A; u=12'), other]);
  const it = r.items[0];
  assert.deepEqual([it.status, it.adoptable, it.blockers], ['busy', false, ['Firewall']]);
  const tall = run([node('sw', 'r=Rack A; u=10', { sizeU: 2 }), other]).items[0];
  assert.equal(tall.status, 'busy', 'un 2U da 10 occupa 10-11 e urta il 11-12');
  assert.equal(run([node('sw', 'r=Rack A; u=13'), other]).items[0].status, 'place', 'accanto non e\' occupato');
});

test('outside: l\'apparato non ci sta nell\'altezza del rack', () => {
  assert.equal(one('r=Rack B; u=12', { sizeU: 2 }).status, 'outside');
  assert.equal(one('r=Rack B; u=12', { sizeU: 1 }).status, 'place');
});

test('incompleta, unita\' non valida, rack ambiguo, apparato non da rack: mai adottabili', () => {
  assert.deepEqual([one('r=Rack A').status, one('r=Rack A').reason], ['partial', 'unit']);
  assert.deepEqual([one('u=4').status, one('u=4').reason], ['partial', 'rack']);
  for (const bad of ['u=alto', 'u=0', 'u=-3', 'u=1000', 'u=2.5']) assert.equal(one('r=Rack A; ' + bad).status, 'badunit', bad);
  const amb = run([node('sw', 'r=dup; u=2')], { racks: [{ id: 'a', name: 'Dup', sizeU: 42 }, { id: 'b', name: ' dup ', sizeU: 42 }] }).items[0];
  assert.deepEqual([amb.status, amb.adoptable], ['ambiguous', false]);
  const fl = one('r=Rack A; u=2', {}, { rackable: () => false });
  assert.deepEqual([fl.status, fl.adoptable], ['floor', false]);
});

test('i rack «dietro» non sono destinazioni', () => {
  const r = run([node('sw', 'r=Retro; u=2')], { racks: [{ id: 'r1', name: 'Rack A', sizeU: 42 }, { id: 'rr', name: 'Retro', sizeU: 42, rearOf: 'r1' }] });
  assert.equal(r.items[0].status, 'newrack');
});

test('si leggono solo le posizioni nel formato; la sola sala non e\' una collocazione', () => {
  const r = run([node('a', 'PNET-LAB'), node('b', 's=CED'), node('c', 'r=Rack A; u=1'), node('d', null)]);
  assert.deepEqual(r.items.map((i) => i.nodeId), ['c']);
  assert.equal(r.read, 3); assert.equal(r.offFormat, 1);
});

test('le virgolette dell\'Aruba non rompono la lettura', () => {
  assert.equal(one('"r=Rack A; u=8"').status, 'place');
});

test('i conteggi tornano con le righe', () => {
  const r = run([node('a', 'r=Rack A; u=1'), node('b', 'r=Rack A; u=2', { rackId: 'r1', rackU: 2 }), node('c', 'r=Z; u=1'), node('d', 'r=Rack A')]);
  assert.deepEqual(r.counts, { place: 1, same: 1, newrack: 1, partial: 1 });
  assert.equal(P.placementPatch(r.items[1]), null, 'una riga non adottabile non da\' nessuna modifica');
});

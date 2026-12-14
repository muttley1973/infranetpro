'use strict';
// ============================================================
// Gli ingressi di alimentazione hanno UN indice: quello che legge la scheda e quello che scrive chi modifica
// ============================================================
// normalizeInlets salta le voci che non sono oggetti; setPowerInletField / removePowerInlet / deleteRearElement / il trascinamento indicizzano l'elenco
// grezzo. Con `powerInlets: [null, {…}]` l'ingresso vero era il numero 0 per chi legge e il numero 1 per chi scrive: non si poteva modificare ne' togliere.
// All'apertura le voci che non sono oggetti si tolgono, e i due indici coincidono.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

let APP;
test("carica l'app nel DOM finto", () => { APP = loadApp(path.join(__dirname, '..')); assert.ok(APP.ctx); });
const J = (code) => JSON.parse(run(APP.ctx, "(() => { try { " + code + " } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.message||e) }); } })()"));
const apri = (powerInlets) => J(`
  const s = Object.assign(_buildDefaultState(), { racks: [{ id: 'r1', sizeU: 24 }], links: [], ports: {}, nodes: [
    { id: 'srv1', type: 'server', name: 'SRV', rackId: 'r1', rackU: 4, sizeU: 2, powerInlets: ${JSON.stringify(powerInlets)} } ] });
  const out = _migrateState(s);
  const n = out.nodes[0];
  return JSON.stringify({ ok: true, raw: n.powerInlets === undefined ? null : n.powerInlets, norm: normalizeInlets(n) });`);

test('voci che non sono oggetti: tolte all\'apertura, e l\'indice grezzo e quello letto coincidono', () => {
  const r = apri([null, { label: 'PS2', type: 'iec-c14' }, 'x', 7, [1], { label: 'PS3' }]);
  assert.ok(r.ok, r.err);
  assert.deepEqual(r.raw.map((x) => x.label), ['PS2', 'PS3']);
  assert.deepEqual(r.norm.map((x) => x.label), r.raw.map((x) => x.label), 'chi legge e chi scrive vedono le stesse voci negli stessi posti');
});

test('un elenco di sole voci non valide lascia il nodo senza ingressi (nessun elenco vuoto)', () => {
  const r = apri([null, 3]);
  assert.equal(r.raw, null);
  assert.deepEqual(r.norm, []);
});

test('un elenco gia\' sano non cambia', () => {
  const r = apri([{ label: 'A' }, { label: 'B', x: 0.2, y: 0.3 }]);
  assert.deepEqual(r.raw.map((x) => x.label), ['A', 'B']);
  assert.equal(r.raw[1].x, 0.2);
});

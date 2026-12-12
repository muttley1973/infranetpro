'use strict';
// L'ingresso di una PDU: il cavo che le porta la corrente (spina e portata in ampere), dichiarato dalla persona. La PDU ha una faccia sola
// (le prese) e quindi NON ha la scheda Retro: ha una sua scheda «Ingresso». Un UPS non la riceve.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const P = require('../lib/power-inlets.js');
const C = require('../lib/power-connector.js');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

test('vocabolario: le spine NEMA L6 e le IEC 60309 ci sono, ognuna col suo disegno e le sue misure', () => {
  for (const ty of ['nema-l6-20p', 'nema-l6-30p', 'iec-60309-p-n-e-6h', 'iec-60309-3p-n-e-6h']) {
    assert.ok(P.POWER_INLET_TYPES.includes(ty), ty + ' nel vocabolario');
    assert.ok(C.POWER_CONNECTOR_TYPES.includes(ty), ty + ' ha un disegno');
    const mm = C.powerConnectorMm(ty);
    assert.ok(mm.w > 20 && mm.h > 20, ty + ' ha le sue misure');
  }
  assert.match(C.powerConnectorSvg('iec-60309-p-n-e-6h'), /pc-ind-blue/, 'monofase: il blu della norma');
  assert.match(C.powerConnectorSvg('iec-60309-3p-n-e-6h'), /pc-ind-red/, 'trifase: il rosso della norma');
});

test('la portata in ampere: un intero positivo o niente, e il campo c\'è solo se è scritto', () => {
  const n = (v) => P.normalizeInlets({ powerInlets: [{ type: 'iec-60320-c20', maxA: v }] })[0];
  assert.equal(n('16').maxA, 16);
  assert.equal(n(32).maxA, 32);
  for (const bad of [0, -3, 'x', '', null, undefined, 1001, 2.5e9]) assert.ok(!('maxA' in n(bad)), 'scartato: ' + bad);
});

let APP;
test("carica l'app nel DOM finto", () => { APP = loadApp(path.join(__dirname, '..')); assert.ok(APP.ctx); });
const J = (code) => JSON.parse(run(APP.ctx, "(() => { try { " + code + " } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.message||e) }); } })()"));
const panel = (node) => {
  const r = J(`
    state = _buildDefaultState(); if(typeof _migrateState==='function') _migrateState(state);
    _propsExplicit = true; state.ports = state.ports || {};
    state.nodes.push(${JSON.stringify(node)});
    if(typeof _invalidateIdx==='function') _invalidateIdx();
    selType='node'; selId=${JSON.stringify(node.id)}; renderProps();
    return JSON.stringify({ ok:true, html: document.getElementById('props-panel').innerHTML || '' });`);
  assert.ok(r.ok, r.err);
  return r.html;
};

test('PDU senza ingresso: la scheda c\'è e propone di dichiararlo', () => {
  const h = panel({ id: 'pdi1', type: 'pdu', name: 'PDU-A', ports: 0, rackId: 'rack_1', rackU: 3, sizeU: 1, pduOutletCount: 8 });
  assert.match(h, /data-section="pdu-input"/);
  assert.match(h, /data-act="power-inlet-add"/);
  assert.doesNotMatch(h, /data-section="power-inlets"/, 'la PDU non ha la scheda Retro');
});

test('PDU con ingresso: tipo e portata sono nella scheda', () => {
  const h = panel({ id: 'pdi2', type: 'pdu', name: 'PDU-B', ports: 0, rackId: 'rack_1', rackU: 3, sizeU: 1, pduOutletCount: 8, powerInlets: [{ label: 'Ingresso', type: 'nema-l6-30p', maxA: 24 }] });
  assert.match(h, /data-ifield="maxA"[^>]*>/);
  assert.match(h, /value="24"/);
  assert.match(h, /<option value="nema-l6-30p" selected/);
  assert.doesNotMatch(h, /data-act="power-inlet-add"/, 'ne ha già uno');
});

test('un UPS non riceve la scheda «Ingresso» (resta da documentare a parte)', () => {
  const h = panel({ id: 'upi1', type: 'ups', name: 'UPS-A', ports: 1, rackId: 'rack_1', rackU: 3, sizeU: 2, pduOutletCount: 4 });
  assert.doesNotMatch(h, /data-section="pdu-input"/);
});

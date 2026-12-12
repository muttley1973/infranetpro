'use strict';
// Una VM si riporta in planimetria con un gesto (il contrario dell'assorbimento): non si elimina, e il tile porta
// l'identita' che la scheda della VM dichiarava. Le altre schede e le risorse non hanno posto nel tile: si dice.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');
let APP;
test("carica l'app nel DOM finto", () => { APP = loadApp(ROOT); assert.ok(APP.ctx); });
const J = (code) => JSON.parse(run(APP.ctx, "(() => { try { " + code + " } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.message||e) }); } })()"));

test('releaseVmToFloor: la VM esce dall\'host e diventa un PC in planimetria, con nome, hostname, IP e MAC della prima scheda', () => {
  const r = J(`
    state = _buildDefaultState();
    state.nodes.push({ id:'hl9', type:'homelab', name:'LAB', ports:1, x:300, y:200, vms:[
      { id:'vmA', name:'web', hostname:'web.lan', notes:'serve il sito', nics:[{ id:'nic1', ip:'192.168.1.50', mac:'AA:BB:CC:00:11:22' }] },
      { id:'vmB', name:'db', vcpu:4, nics:[{ id:'nic1', ip:'192.168.1.51' }, { id:'nic2', ip:'10.0.0.2' }] } ] });
    if(typeof _invalidateIdx==='function') _invalidateIdx();
    const n0 = state.nodes.length;
    const ok = releaseVmToFloor('hl9', 'vmA');
    const nuovo = state.nodes.find(n => n.name === 'web');
    return JSON.stringify({ ok:true, ritorno: ok, n0, n1: state.nodes.length, nuovo, vms: nodeById('hl9').vms.map(v => v.id) });`);
  assert.ok(r.ok, r.err);
  assert.equal(r.ritorno, true);
  assert.equal(r.n1, r.n0 + 1);
  assert.deepEqual(r.vms, ['vmB'], 'la VM non e\' piu\' sull\'host, e l\'altra resta');
  assert.equal(r.nuovo.type, 'pc');
  assert.equal(r.nuovo.hostname, 'web.lan');
  assert.equal(r.nuovo.ip, '192.168.1.50');
  assert.equal(r.nuovo.mac, 'AA:BB:CC:00:11:22');
  assert.equal(r.nuovo.notes, 'serve il sito');
  assert.ok(Number.isFinite(r.nuovo.x) && Number.isFinite(r.nuovo.y), 'ha una posizione sul disegno');
});

test('releaseVmToFloor: due VM riportate di fila non finiscono una sopra l\'altra, e una VM che non c\'e\' non cambia niente', () => {
  const r = J(`
    state = _buildDefaultState();
    state.nodes.push({ id:'hl8', type:'homelab', name:'LAB', ports:1, x:300, y:200, vms:[ { id:'v1', name:'uno' }, { id:'v2', name:'due' } ] });
    if(typeof _invalidateIdx==='function') _invalidateIdx();
    releaseVmToFloor('hl8', 'v1'); releaseVmToFloor('hl8', 'v2');
    const a = state.nodes.find(n => n.name === 'uno'), b = state.nodes.find(n => n.name === 'due');
    const n = state.nodes.length;
    const nessuna = releaseVmToFloor('hl8', 'nonc-e');
    return JSON.stringify({ ok:true, a:[a.x,a.y], b:[b.x,b.y], nessuna, invariato: state.nodes.length === n });`);
  assert.ok(r.ok, r.err);
  assert.notDeepEqual(r.a, r.b);
  assert.equal(r.nessuna, false);
  assert.equal(r.invariato, true);
});

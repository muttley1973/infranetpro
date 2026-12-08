'use strict';
// ============================================================================
// Le interfacce «di servizio» in un progetto: si tengono come lettura, la persona decide (applyPollResult → node.serviceInterfaces / ifaceRoles)
// ============================================================================
// Il lettore (drivers/snmp.js) non numera le interfacce che non sono porte del bridge ma ne portano il MAC (la CPU, il bridge, una porta di gestione:
// da fuori identiche): le manda a parte in `serviceInterfaces`. Qui: il nodo le tiene come LETTURA (si riscrive a ogni lettura, sparisce se l'apparato non
// le elenca piu'), e la scelta della persona, per nome (`ifaceRoles`), vale per ogni lettura dopo — 'port' le porta fra le porte, IN CODA; 'ignore' le
// lascia in elenco, spente. Una lettura senza la chiave (un server piu' vecchio) o un errore non toccano niente.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');
const lan = (i) => ({ index: 2 + i, name: `lan${i}`, adminStatus: 1, operStatus: 2, speed: 0, mac: '' });
const SERV = [{ index: 2, name: 'eth0', adminStatus: 1, operStatus: 1, speed: 1000, mac: 'bc:cf:4f:d0:41:32' },
              { index: 31, name: 'switch', adminStatus: 1, operStatus: 1, speed: 0, mac: 'bc:cf:4f:d0:41:32' }];
const FIGLIA = [{ index: 32, name: 'switch.1', adminStatus: 1, operStatus: 1, mac: 'bc:cf:4f:d0:41:32', parentIndex: 31 }];

function lettura({ dati, nodo = {}, prima = null }) {
  const ctx = loadApp(ROOT).ctx;
  run(ctx, `
    state = _buildDefaultState();
    state.nodes.length = 0; state.links.length = 0; state.ports = {}; state.racks.length = 0;
    state.nodes.push(Object.assign({ id:'sw', type:'switch', name:'SW', ports:0 }, ${JSON.stringify(nodo)}));
    if(typeof _invalidateIdx==='function') _invalidateIdx();
  `);
  const applica = (d) => run(ctx, `applyPollResult('sw', ${JSON.stringify(d)}, {noHistory:true, noRender:true}); JSON.stringify((() => { const n = state.nodes[0];
    const ps = Object.keys(state.ports).sort((a,b)=>a.localeCompare(b,'en',{numeric:true}));
    return { ports: n.ports, servizio: n.serviceInterfaces || null, porte: ps.filter(k=>/^sw-\\d+$/.test(k)).map(k=>k.slice(3)+'='+state.ports[k].ifName), logiche: ps.filter(k=>state.ports[k].logical).map(k=>state.ports[k].ifName) }; })())`);
  if (prima) applica(prima);
  return JSON.parse(applica(dati));
}
const BASE = () => ({ ok: true, hostname: 'SW', interfaces: [1, 2, 3, 4].map(lan), serviceInterfaces: SERV, lags: [], subInterfaces: FIGLIA });

test('di servizio: restano fuori dalle porte, il nodo le tiene come lettura e la figlia diventa una porta LOGICA', () => {
  const r = lettura({ dati: BASE() });
  assert.deepEqual(r.porte, ['1=lan1', '2=lan2', '3=lan3', '4=lan4'], 'solo le porte vere, dalla prima');
  assert.equal(r.ports, 4);
  assert.deepEqual(r.servizio.map((s) => [s.name, s.role, s.up, s.mac]), [['eth0', 'service', true, 'bc:cf:4f:d0:41:32'], ['switch', 'service', true, 'bc:cf:4f:d0:41:32']]);
  assert.deepEqual(r.logiche, ['switch.1'], 'l\'IP e la VLAN di gestione non si perdono: stanno nell\'interfaccia logica');
});

test('«ignora»: resta in elenco, spenta, e non diventa una porta', () => {
  const r = lettura({ dati: BASE(), nodo: { ifaceRoles: { eth0: 'ignore' } } });
  assert.deepEqual(r.servizio.map((s) => [s.name, s.role]), [['eth0', 'ignore'], ['switch', 'service']]);
  assert.equal(r.ports, 4);
});

test('«è una porta»: entra fra le porte, IN CODA, e non è più in elenco', () => {
  const r = lettura({ dati: BASE(), nodo: { ifaceRoles: { eth0: 'port' } } });
  assert.deepEqual(r.porte, ['1=lan1', '2=lan2', '3=lan3', '4=lan4', '5=eth0'], 'le porte vere non scalano: la promossa segue');
  assert.equal(r.ports, 5);
  assert.deepEqual(r.servizio.map((s) => s.name), ['switch']);
});

test('il nome si confronta senza maiuscole: «ETH0» scelto dalla persona vale per «eth0» letto', () => {
  const r = lettura({ dati: BASE(), nodo: { ifaceRoles: { eth0: 'port' } } });
  assert.ok(r.porte.includes('5=eth0'));
  const r2 = lettura({ dati: Object.assign(BASE(), { serviceInterfaces: [Object.assign({}, SERV[0], { name: 'ETH0' })] }), nodo: { ifaceRoles: { eth0: 'port' } } });
  assert.ok(r2.porte.some((p) => /^5=ETH0$/i.test(p)));
});

test('una lettura SENZA la chiave (server piu\' vecchio) non tocca l\'elenco che c\'era', () => {
  const sd = BASE(); delete sd.serviceInterfaces;
  const r = lettura({ prima: BASE(), dati: sd });
  assert.deepEqual(r.servizio.map((s) => s.name), ['eth0', 'switch']);
});

test('l\'apparato non ne elenca piu\': l\'elenco sparisce (una lettura che non e\' piu\' vera non resta)', () => {
  const r = lettura({ prima: BASE(), dati: Object.assign(BASE(), { serviceInterfaces: [] }) });
  assert.equal(r.servizio, null);
});

test('una lettura fallita non tocca niente', () => {
  const r = lettura({ prima: BASE(), dati: { ok: false, error: 'timeout' } });
  assert.deepEqual(r.servizio.map((s) => s.name), ['eth0', 'switch']);
  assert.equal(r.ports, 4);
});

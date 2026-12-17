// Un membro di LAG senza link che smette di dichiararsi nel gruppo (appartenenza letta da LACP) non è uscito dal bundle: è giù.
// Se il Sync lo togliesse, il LAG zoppo non si vedrebbe mai (src/app-snmp.js, applyPollResult).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const iface = (i, up, lagId) => ({ index: i, name: 'Ethernet0/' + i, mac: 'aa:bb:cc:00:10:0' + i, operStatus: up ? 1 : 2, adminStatus: 1, vlan: 1, ...(lagId ? { lagId } : {}) });
function dopo(...letture) {
  const ctx = loadApp(path.join(__dirname, '..')).ctx;
  run(ctx, `state = _buildDefaultState(); state.nodes.length=0; state.links.length=0; state.ports={}; state.racks.length=0;
    state.nodes.push({id:'sw',type:'switch',name:'SW',ports:0}); if(typeof _invalidateIdx==='function') _invalidateIdx();`);
  for (const l of letture) run(ctx, `applyPollResult('sw', ${JSON.stringify({ ok: true, interfaces: l })}, {noHistory:true, noRender:true}); 1`);
  return JSON.parse(run(ctx, `JSON.stringify([1,2,3].map(i => (state.ports['sw-' + i] || {}).lagGroup || ''))`));
}
const INTERO = [iface(1, true, 1), iface(2, true, 1), iface(3, true)];

test('membro giù che non si dichiara più: resta nel gruppo', () => {
  assert.deepEqual(dopo(INTERO, [iface(1, true, 1), iface(2, false), iface(3, true)]), ['snmp-lag-sw-1', 'snmp-lag-sw-1', '']);
});

test('membro SU che non si dichiara più: è uscito davvero', () => {
  assert.deepEqual(dopo(INTERO, [iface(1, true, 1), iface(2, true), iface(3, true)]), ['snmp-lag-sw-1', '', '']);
});

test('nessuno dichiara più il gruppo: se ne va anche quello giù', () => {
  assert.deepEqual(dopo(INTERO, [iface(1, true), iface(2, false), iface(3, true)]), ['', '', '']);
});

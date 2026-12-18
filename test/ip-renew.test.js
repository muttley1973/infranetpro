'use strict';
// ============================================================
// Il CAMBIO DI IP di un apparato seguito dalla rete (lib/ip-renew.js): una regola sola per tre strade
// ============================================================
// Prima erano due copie dello stesso blocco in src/app-drift.js (il bottone «Applica» di una riga della Verifica e il rinnovo automatico
// «segui il dispositivo»). Ora la regola sta qui e la usano anche le proposte del giro automatico sul server. Fissa che:
//   · si scrive l'IP nuovo, l'IP smette di essere «a mano» (viene dalla rete, verificata), e l'host SNMP segue SOLO se era l'IP vecchio o
//     vuoto e non e' stato fissato a mano (`hostManual`);
//   · una proposta si applica solo se la PRECONDIZIONE e' ancora vera: l'apparato c'e', ha ancora l'IP vecchio, il nuovo non e' di un altro;
//   · un IP fissato a mano non si cambia senza una decisione esplicita.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/ip-renew');
const { addrKey } = require('../lib/cidr');

const mk = () => ({ nodes: [
  { id: 'pc1', ip: '10.0.0.50', integration: { host: '10.0.0.50' } },
  { id: 'pc2', ip: '10.0.0.60' },
  { id: 'sw1', ip: '10.0.0.2', ipManual: true, integration: { host: '10.0.0.2', hostManual: true } },
] });
const item = (over) => Object.assign({ patch: { oldIp: '10.0.0.50', newIp: '10.0.0.77', mac: 'aa' }, precondition: { nodeId: 'pc1', ip: '10.0.0.50' } }, over || {});

test('applyIpChange: IP nuovo, non piu\' «a mano», e l\'host SNMP segue se era l\'IP vecchio', () => {
  const n = { id: 'a', ip: '10.0.0.50', ipManual: true, integration: { host: '10.0.0.50' } };
  R.applyIpChange(n, '10.0.0.50', '10.0.0.77');
  assert.equal(n.ip, '10.0.0.77');
  assert.equal(n.ipManual, false);
  assert.equal(n.integration.host, '10.0.0.77');
});

test('applyIpChange: l\'host SNMP segue anche se era VUOTO; non segue se e\' diverso dal vecchio o fissato a mano', () => {
  const a = { id: 'a', ip: '10.0.0.50', integration: {} };
  R.applyIpChange(a, '10.0.0.50', '10.0.0.77'); assert.equal(a.integration.host, '10.0.0.77');
  const b = { id: 'b', ip: '10.0.0.50', integration: { host: 'switch.lan' } };
  R.applyIpChange(b, '10.0.0.50', '10.0.0.77'); assert.equal(b.integration.host, 'switch.lan', 'un nome non e\' l\'IP vecchio');
  const c = { id: 'c', ip: '10.0.0.50', integration: { host: '10.0.0.50', hostManual: true } };
  R.applyIpChange(c, '10.0.0.50', '10.0.0.77'); assert.equal(c.integration.host, '10.0.0.50', 'fissato a mano: resta');
  const d = { id: 'd', ip: '10.0.0.50' };
  R.applyIpChange(d, '10.0.0.50', '10.0.0.77'); assert.deepEqual(d.integration, { host: '10.0.0.77' }, 'senza integrazione la crea con l\'host nuovo');
});

test('checkProposal: tutto a posto → ok col nodo', () => {
  const s = mk();
  const r = R.checkProposal(s, item(), { addrKey });
  assert.equal(r.ok, true); assert.equal(r.node.id, 'pc1');
});

test('checkProposal: l\'apparato non c\'e\' piu\' / ha gia\' cambiato IP / il nuovo IP e\' di un altro / un IP a mano — mai applicata', () => {
  const s = mk();
  assert.deepEqual(R.checkProposal(s, item({ precondition: { nodeId: 'nope', ip: '10.0.0.50' } }), { addrKey }), { ok: false, reason: 'node-missing' });
  s.nodes[0].ip = '10.0.0.51';
  assert.deepEqual(R.checkProposal(s, item(), { addrKey }), { ok: false, reason: 'ip-changed' });
  const t = mk(); t.nodes[1].ip = '10.0.0.77';
  assert.deepEqual(R.checkProposal(t, item(), { addrKey }), { ok: false, reason: 'ip-taken' });
  const m = mk();
  assert.deepEqual(R.checkProposal(m, item({ precondition: { nodeId: 'sw1', ip: '10.0.0.2' }, patch: { oldIp: '10.0.0.2', newIp: '10.0.0.3' } }), { addrKey }), { ok: false, reason: 'manual' });
  assert.equal(R.checkProposal(m, item({ precondition: { nodeId: 'sw1', ip: '10.0.0.2' }, patch: { oldIp: '10.0.0.2', newIp: '10.0.0.3' } }), { addrKey, allowManual: true }).ok, true, 'con una decisione esplicita si');
});

test('checkProposal: gli indirizzi si confrontano per IDENTITA\' (addrKey), mai per stringa: 10.0.0.050 e 10.0.0.50 sono lo stesso', () => {
  const s = mk(); s.nodes[0].ip = '10.0.0.050';
  assert.equal(R.checkProposal(s, item(), { addrKey }).ok, true, 'l\'IP vecchio scritto con uno zero davanti e\' lo stesso indirizzo');
  const t = mk(); t.nodes[1].ip = '10.000.000.077';
  assert.equal(R.checkProposal(t, item(), { addrKey }).reason, 'ip-taken');
});

test('checkProposal: una proposta malformata non si applica (niente nodo, IP nuovo vuoto o non-IP)', () => {
  const s = mk();
  assert.equal(R.checkProposal(s, null, { addrKey }).ok, false);
  assert.equal(R.checkProposal(s, item({ patch: { oldIp: '10.0.0.50', newIp: '' } }), { addrKey }).reason, 'bad');
  assert.equal(R.checkProposal(s, item({ patch: { oldIp: '10.0.0.50', newIp: '<script>' } }), { addrKey }).reason, 'bad');
  assert.equal(R.checkProposal(s, item({ precondition: {} }), { addrKey }).ok, false);
});

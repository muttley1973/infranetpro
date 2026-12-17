// LAG con un membro senza link: il bundle resta su, e InfraNet deve dirlo (lib/lag-audit.js → lib/overview.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { lagDownMembers } = require('../lib/lag-audit.js');
const { buildOverview } = require('../lib/overview.js');

const m = (nodeId, name, operUp, adminDown) => ({ nodeId, name, operUp, adminDown });

test('si conta per apparato e torna il lato messo peggio', () => {
  assert.deepEqual(lagDownMembers([m('a', 'Et0/1', true), m('a', 'Et0/2', false), m('b', 'Et0/1', false), m('b', 'Et0/2', false)]),
    { nodeId: 'b', total: 2, down: ['Et0/1', 'Et0/2'] });
});

test('una porta spenta a mano conta; una mai misurata no', () => {
  assert.deepEqual(lagDownMembers([m('a', 'g1', true), m('a', 'g2', undefined, true)]).down, ['g2']);
  assert.equal(lagDownMembers([m('a', 'g1'), m('a', 'g2')]), null);
});

test('la riga «Aggregazioni LAG» conta i gruppi zoppi e li mette per primi', () => {
  const ov = buildOverview({
    lagGroups: { 'snmp-lag-1': 'Po1', 'snmp-lag-2': 'Po2' }, lagMembers: { 'snmp-lag-1': ['a'], 'snmp-lag-2': ['a'] },
    lagDown: { 'snmp-lag-2': { nodeId: 'a', total: 2, down: ['Et0/2'] } },
  });
  const row = Object.values(ov).flatMap((s) => (s && Array.isArray(s.rows) ? s.rows : [])).find((r) => r.key === 'lags');
  assert.equal(row.extra.crippled, 1);
  assert.equal(row.items[0].meta, 'Po2');
  assert.deepEqual(row.items[0].down.down, ['Et0/2']);
});

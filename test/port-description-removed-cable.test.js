'use strict';
// A cable a person deletes stays deleted (27/12): the `p=/w=` description that names it does not draw it again at the
// next Sync, even when InfraNet still holds a copy of the text. A new text on the port draws again.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');
const D = 'p=PP-1; w=W12';
const NODES = [
  { id: 'sw1', type: 'switch', name: 'SW1', ports: 48, ip: '10.0.0.1', snmpStatus: 'ok', integration: { driver: 'snmp-v2c', host: '10.0.0.1' } },
  { id: 'pp', type: 'patchpanel', name: 'PP', ports: 8 },
  { id: 'wa12', type: 'wallport', name: 'W12', ports: 1 },
  { id: 'wa13', type: 'wallport', name: 'W13', ports: 1 },
];
const WALL = [{ id: 'r1', src: 'pp-1', dst: 'wa12-1' }, { id: 'r2', src: 'pp-2', dst: 'wa13-1' }];
const CORD = { id: 'c1', src: 'sw1-24', dst: 'pp-1' };

function world(links) {
  const { ctx } = loadApp(ROOT);
  ctx.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, neighbors: [], fdbTable: {}, arpTable: {} }) });
  run(ctx, `state = _buildDefaultState();
    state.nodes.length = 0; state.links.length = 0; state.ports = {}; state.racks.length = 0; state.lagGroups = {}; state.auditLog = []; state.rejectedAutoLinks = [];
    state.nodes.push(...${JSON.stringify(NODES)}); state.links.push(...${JSON.stringify(links)}); _invalidateIdx();`);
  const json = (code) => JSON.parse(run(ctx, `JSON.stringify(${code})`));
  return {
    do: (code) => run(ctx, code),
    // one Sync: what the switch says on each port, then the links
    async sync(said) {
      for (const [n, alias] of Object.entries(said))
        run(ctx, `_applySnmpBasePortFields('sw1-${n}', ${JSON.stringify({ name: 'Gi1/0/' + n, alias, operStatus: 1 })})`);
      await run(ctx, `_autoDiscoverLinks(['sw1'], {}).then(() => 1)`);
    },
    cord: (n) => json(`state.links.filter(l => l.src === 'sw1-${n}' || l.dst === 'sw1-${n}').map(l => l.src === 'sw1-${n}' ? l.dst : l.src)`),
    between: (a, b) => json(`state.links.filter(l => [l.src, l.dst].includes('${a}') && [l.src, l.dst].includes('${b}')).map(l => l.id)`),
    port: (n) => json(`state.ports['sw1-${n}'] || {}`),
    rows: () => json(`_outletDriftRows().filter(r => r.kind === 'chain').map(r => r.reason)`),
    remove: (n) => run(ctx, `deleteLink(state.links.find(l => l.src === 'sw1-${n}' || l.dst === 'sw1-${n}').id)`),
  };
}

test('deleted and removed on the switch too: it stays deleted and the copy goes away', async () => {
  const w = world([...WALL, CORD]);
  await w.sync({ 24: D });
  w.remove(24);
  await w.sync({ 24: '' });
  assert.deepStrictEqual(w.cord(24), []);
  assert.strictEqual(w.port(24).desc, undefined);
  assert.deepStrictEqual(w.rows(), []);
});

test('deleted but the switch still names it: not drawn again, and the Verify says it', async () => {
  const w = world([...WALL, CORD]);
  await w.sync({ 24: D });
  w.remove(24);
  await w.sync({ 24: D });
  await w.sync({ 24: D });
  assert.deepStrictEqual(w.cord(24), []);
  assert.deepStrictEqual(w.rows(), ['removed']);
  w.do(`state.links.push({ id: 'again', src: 'sw1-24', dst: 'pp-1' }); _invalidateIdx();`);
  assert.deepStrictEqual(w.rows(), [], 'drawn again by hand: nothing to say');
});

test('a cable drawn from the description, deleted: the same text does not draw it again, a new one does', async () => {
  const w = world(WALL);
  await w.sync({ 24: D });
  assert.deepStrictEqual(w.cord(24), ['pp-1']);
  w.remove(24);
  await w.sync({ 24: D });
  assert.deepStrictEqual(w.cord(24), []);
  await w.sync({ 24: 'p=PP-2; w=W13' });
  assert.deepStrictEqual(w.cord(24), ['pp-2']);
});

test('a wall run drawn from the description, deleted, stays deleted', async () => {
  const w = world([CORD]);
  await w.sync({ 24: D });
  const [id] = w.between('pp-1', 'wa12-1');
  assert.ok(id, 'the run was drawn from the description');
  w.do(`deleteLink('${id}')`);
  await w.sync({ 24: D });
  assert.deepStrictEqual(w.between('pp-1', 'wa12-1'), []);
});

test('a text typed by a person stays in the field, and does not bring the cable back', async () => {
  const w = world([...WALL, CORD]);
  w.do(`state.ports['sw1-24'] = { desc: '${D}' };`);
  await w.sync({ 24: '' });
  w.remove(24);
  await w.sync({ 24: '' });
  assert.deepStrictEqual(w.cord(24), []);
  assert.strictEqual(w.port(24).desc, D);
});

test('moved by deleting and drawing anew: the old port ends clean once the switch drops its text', async () => {
  const w = world([...WALL, CORD]);
  await w.sync({ 24: D });
  w.remove(24);
  w.do(`state.links.push({ id: 'n1', src: 'sw1-26', dst: 'pp-1' }); _invalidateIdx();`);
  await w.sync({ 24: '', 26: D });
  assert.deepStrictEqual([w.cord(24), w.cord(26)], [[], ['pp-1']]);
  assert.deepStrictEqual(w.rows(), []);
});

test('the point undo goes back to still has the cable and no memory of the removal', async () => {
  const w = world([...WALL, CORD]);
  await w.sync({ 24: D });
  w.remove(24);
  const before = JSON.parse(w.do(`JSON.stringify(_history[_history.length - 1])`));
  const saved = typeof before === 'string' ? JSON.parse(before) : before;
  assert.ok(saved.links.some((l) => l.id === 'c1'), 'the cable is in the undo point');
  assert.strictEqual(saved.ports['sw1-24'].descDismissed, undefined);
});

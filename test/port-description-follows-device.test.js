'use strict';
// The description of a switch port in the document and the one on the device (26/12). A copy of the device follows it;
// a text a person wrote stays, and the Verify says when the device names another jack. Nothing is rewritten on its own.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');
const { adoptedDescription, copiedDescription } = require('../lib/port-descriptions.js');

const ROOT = path.join(__dirname, '..');
const MAC = 'a1:a1:a1:a1:a1:01';
const NODES = [
  { id: 'sw1', type: 'switch', name: 'SW1', ports: 48, ip: '10.0.0.1', snmpStatus: 'ok', integration: { driver: 'snmp-v2c', host: '10.0.0.1' } },
  { id: 'pp', type: 'patchpanel', name: 'PP', ports: 8 },
  { id: 'wa13', type: 'wallport', name: 'W13', ports: 1 },
  { id: 'wa14', type: 'wallport', name: 'W14', ports: 1 },
  { id: 'pc', type: 'pc', name: 'PC', ports: 1, mac: MAC },
];
const WALL = [{ id: 'r2', src: 'pp-2', dst: 'wa13-1' }, { id: 'r3', src: 'pp-3', dst: 'wa14-1' }];
const DEVICE = 'p=PP-3; w=W14';
const OLD = 'p=PP-2; w=W13';
const deviceRows = (r) => r.rows.filter((x) => x.kind === 'chain' && x.reason === 'device' && x.swPid === 'sw1-26');

async function sync({ desc, seen = true, alias = DEVICE, links = [] }) {
  const { ctx } = loadApp(ROOT);
  const fdbTable = seen ? { [MAC]: 'Gi1/26' } : {};
  ctx.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, neighbors: [], fdbTable, arpTable: {} }) });
  const port = { status: 'active', ifName: 'Gi1/26', alias, ...(desc ? { desc } : {}) };
  run(ctx, `state = _buildDefaultState();
    state.nodes.length = 0; state.links.length = 0; state.ports = {}; state.racks.length = 0; state.lagGroups = {}; state.auditLog = [];
    state.nodes.push(...${JSON.stringify(NODES)}); state.ports['sw1-26'] = ${JSON.stringify(port)};
    state.links.push(...${JSON.stringify([...WALL, ...links])}); _invalidateIdx();`);
  await run(ctx, `_autoDiscoverLinks(['sw1'], {}).then(() => 1)`);
  const json = (code) => JSON.parse(run(ctx, `JSON.stringify(${code})`));
  return { rows: json('_driftComputeFromDoc(_driftBuildDocSnapshot(), {}).outletMoved'), desc: json('state.ports["sw1-26"].desc || ""') };
}
function reader() {
  const { ctx } = loadApp(ROOT);
  run(ctx, `state = _buildDefaultState(); state.nodes.length = 0; state.ports = {}; state.nodes.push(...${JSON.stringify(NODES)}); _invalidateIdx();`);
  return {
    ctx,
    read: (alias) => run(ctx, `_applySnmpBasePortFields('sw1-26', ${JSON.stringify({ name: 'Gi1/26', alias, operStatus: 1 })})`),
    type: (value) => run(ctx, `state.ports['sw1-26'].desc = ${JSON.stringify(value)}; forgetFromRead(state.ports['sw1-26'], 'desc')`),
    port: () => JSON.parse(run(ctx, 'JSON.stringify(state.ports["sw1-26"])')),
  };
}

// ── The copy follows the device ─────────────────────────────────────────────

test('a copied description follows the device after the text was removed from the switch and written again', () => {
  const m = reader();
  m.read(OLD); m.read('');
  assert.strictEqual(m.port().desc, OLD, 'a reading without the text keeps the description');
  m.read(DEVICE);
  assert.strictEqual(m.port().desc, DEVICE);
});

test('a description typed by a person is never rewritten, whatever was copied before', () => {
  const m = reader();
  m.read(OLD); m.read(''); m.type('ufficio commerciale'); m.read(DEVICE);
  assert.strictEqual(m.port().desc, 'ufficio commerciale');
  m.read('altro');
  assert.strictEqual(m.port().desc, 'ufficio commerciale');
});

test('what is remembered is the text: a description that differs from it is a person\'s', () => {
  // the server keeps the measured fields, so a technician's new text arrives beside the old memory
  assert.strictEqual(adoptedDescription({ desc: 'mine', descCopied: OLD }, undefined, DEVICE), undefined);
  assert.strictEqual(copiedDescription({ desc: 'mine', descCopied: OLD }, undefined, DEVICE), '');
  assert.strictEqual(adoptedDescription({ desc: OLD, descCopied: OLD }, undefined, DEVICE), DEVICE);
});

// ── A text of its own: the Verify says it ───────────────────────────────────

test('no text of its own: the Sync follows the device and the Verify has nothing to add', async () => {
  const r = await sync({});
  assert.deepStrictEqual(deviceRows(r), []);
});

for (const seen of [true, false]) {
  test(`an old hand-written description, device ${seen ? 'seen' : 'off'}: the Verify says what the device names`, async () => {
    const r = await sync({ desc: OLD, seen });
    assert.strictEqual(r.desc, OLD, 'the document is not changed');
    const [row] = deviceRows(r);
    assert.ok(row, 'no row');
    assert.strictEqual(row.said, DEVICE);
    assert.strictEqual(row.drawn, OLD);
  });
}

test('a free note hides the line of the device: the Verify says it', async () => {
  const r = await sync({ desc: 'ufficio commerciale' });
  assert.strictEqual(deviceRows(r).length, 1);
});

test('a free note and the drawing already where the device says: nothing to report', async () => {
  const r = await sync({ desc: 'ufficio commerciale', links: [{ id: 'c1', src: 'sw1-26', dst: 'pp-3' }] });
  assert.deepStrictEqual(deviceRows(r), []);
});

test('the same jack written two ways is not a disagreement', async () => {
  const r = await sync({ desc: 'p=PP-3 | ufficio' });
  assert.deepStrictEqual(deviceRows(r), []);
});

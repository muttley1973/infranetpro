'use strict';
// Due scelte del 17/12/2026: il progetto nuovo parte vuoto, e Scopri segue i collegamenti fra gli switch di partenza.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');

test('a new project is empty: a rack, and nothing that a scan could be merged into', () => {
  const app = loadApp(ROOT);
  const s = JSON.parse(run(app.ctx, 'JSON.stringify(_buildEmptyState())'));
  assert.deepEqual([s.nodes, s.links, s.ports, s.vlanColors], [[], [], {}, {}]);
  assert.equal(s.racks.length, 1);
  assert.equal(s.currentRack, s.racks[0].id);
});

test('an empty VLAN list stays empty when the project is opened again; a project without the field gets the starting set', () => {
  const app = loadApp(ROOT);
  const riaperto = (vlanColors) => JSON.parse(run(app.ctx,
    `(() => { const s = _buildEmptyState(); ${vlanColors}; _migrateState(s); return JSON.stringify(s.vlanColors); })()`));
  assert.deepEqual(Object.keys(riaperto('')), ['1']);                      // VLAN 1 is on every project
  assert.deepEqual(Object.keys(riaperto('delete s.vlanColors')), ['1', '10', '20', '30', '40', '99']);
});

test('the demo project still comes with its sample', () => {
  const app = loadApp(ROOT);
  assert.ok(JSON.parse(run(app.ctx, 'JSON.stringify(_buildDefaultState())')).nodes.length > 0);
});

test('«New project» uses the empty state, and «follow the links» starts ticked', () => {
  const core = fs.readFileSync(path.join(ROOT, 'src', 'app-core.js'), 'utf8');
  assert.match(core, /async function newProject\(\)[\s\S]{0,200}_buildEmptyState\(\)/);
  const html = fs.readFileSync(path.join(ROOT, 'netmapper.html'), 'utf8');
  assert.match(html, /<input id="disc-expand-topology"[^>]*\schecked>/);
});

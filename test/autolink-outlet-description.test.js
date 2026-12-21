'use strict';
// The outlet a switch port serves can be DECLARED in its description (`WA-02 | office 3`). It works where the run
// is not drawn, and it is checked against the drawing where it is. What the Sync cannot move by itself (a
// hand-drawn cable) becomes a row of the Verify report with «Apply», and every move leaves a line in the History.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');
const { outletVerdict, outletFinding } = require('../lib/endpoint-attach.js');
const { buildDriftReport, driftActionable } = require('../lib/drift-report.js');

const ROOT = path.join(__dirname, '..');
const mac = (p) => `${p}:${p}:${p}:${p}:${p}:01`;
const PA = mac('a1'), PB = mac('b1');
const SW1 = { id: 'sw1', type: 'switch', name: 'SW1', ports: 8, ip: '10.0.0.1', snmpStatus: 'ok',
  integration: { driver: 'snmp-v2c', host: '10.0.0.1' } };
const PP = { id: 'pp', type: 'patchpanel', name: 'PP', ports: 8 };
const presa = (id, name) => ({ id, type: 'wallport', name, ports: 1 });
const pc = (id, m, extra) => Object.assign({ id, type: 'pc', name: id.toUpperCase(), ports: 1, mac: m }, extra || {});
const NODES = [SW1, PP, presa('wa1', 'WA-01'), presa('wa2', 'WA-02')];
const A = pc('pcA', PA), B = pc('pcB', PB);
const porte = (d1, d2) => ({
  'sw1-1': Object.assign({ status: 'active', ifName: 'Gi1/1' }, d1 ? { desc: d1 } : {}),
  'sw1-2': Object.assign({ status: 'active', ifName: 'Gi1/2' }, d2 ? { desc: d2 } : {}),
});
const mano = (id, src, dst, extra) => Object.assign({ id, src, dst }, extra || {});
const dedotto = (id, src, dst, protocol = 'MAC-WALLPORT') => ({ id, src, dst, autoLinked: true, confidence: 0.85, protocol });
const RUN1 = [mano('r1', 'sw1-1', 'pp-1'), mano('r2', 'pp-1', 'wa1-1')];
const RUN2 = [mano('r3', 'sw1-2', 'pp-2'), mano('r4', 'pp-2', 'wa2-1')];
const su = (ifName, ...macs) => Object.fromEntries(macs.map((m) => [m, ifName]));

function monta({ nodes = [...NODES, A], ports = porte(), links = [], table = {} }) {
  const { ctx } = loadApp(ROOT);
  const box = { table };
  ctx.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, neighbors: [], fdbTable: box.table, arpTable: {} }) });
  run(ctx, `state = _buildDefaultState();
    state.nodes.length = 0; state.links.length = 0; state.ports = {}; state.racks.length = 0; state.lagGroups = {}; state.auditLog = [];
    state.nodes.push(...${JSON.stringify(nodes)});
    Object.assign(state.ports, ${JSON.stringify(ports)});
    state.links.push(...${JSON.stringify(links)});
    _invalidateIdx();`);
  const json = (code) => JSON.parse(run(ctx, `JSON.stringify(${code})`));
  return {
    ctx, box, json,
    sync: async (opts) => JSON.parse(await run(ctx, `_autoDiscoverLinks(['sw1'], ${JSON.stringify(opts || {})})
      .then(r => JSON.stringify({ reasons: r.diag.endpointReasons, created: r.created }))`)),
    // cables of a port, as `other-end protocol`
    cavi: (pid) => json(`state.links.filter(l => l.src === '${pid}' || l.dst === '${pid}')
      .map(l => (l.src === '${pid}' ? l.dst : l.src) + ' ' + (l.protocol || 'manual')).sort()`),
    storia: () => json(`state.auditLog.filter(e => e.action.startsWith('outlet-')).map(e => e.action + ' ' + e.target + ': ' + e.summary)`),
    righe: () => json('_outletDriftRows()'),
  };
}

// ── The description ─────────────────────────────────────────────────────────

test('outlet named by the description, run never drawn: the PC goes there and the port is wired to it', async () => {
  const m = monta({ ports: porte('', 'wa 02 | ufficio 3'), table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(m.cavi('pcA-1'), ['wa2-1 MAC-WALLPORT']);
  assert.deepEqual(m.cavi('sw1-2'), ['wa2-1 PORT-DESC']);
  await m.sync();
  assert.deepEqual(m.cavi('sw1-2'), ['wa2-1 PORT-DESC'], 'a second Sync changes nothing');
});

test('office case without a drawn run: plugged elsewhere, the inferred cable follows the description', async () => {
  const m = monta({ ports: porte('WA-01 | a', 'WA-02 | b'), table: su('Gi1/1', PA) });
  await m.sync();
  assert.deepEqual(m.cavi('pcA-1'), ['wa1-1 MAC-WALLPORT']);
  m.box.table = su('Gi1/2', PA);
  await m.sync();
  assert.deepEqual(m.cavi('pcA-1'), ['wa2-1 MAC-WALLPORT']);
  assert.deepEqual(m.storia(), ['outlet-move PCA: WA-01 → WA-02 (SW1 · Gi1/2)']);
});

test('description and drawing agree: nothing to add', async () => {
  const m = monta({ ports: porte('', 'WA-02 |'), links: RUN2, table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(m.cavi('pcA-1'), ['wa2-1 MAC-WALLPORT']);
  assert.deepEqual(m.cavi('sw1-2'), ['pp-2 manual']);
});

test('description and drawing disagree: nothing moves, and it is said', async () => {
  const m = monta({ ports: porte('', 'WA-01 | x'), links: [...RUN1, ...RUN2, dedotto('c1', 'wa1-1', 'pcA-1')], table: su('Gi1/2', PA) });
  const r = await m.sync();
  assert.deepEqual(m.cavi('pcA-1'), ['wa1-1 MAC-WALLPORT']);
  assert.equal(r.reasons['outlet-conflict'], 1);
  const [row] = m.righe();
  assert.equal(row.kind, 'conflict');
  assert.equal(row.describedName, 'WA-01');
  assert.equal(row.drawnName, 'WA-02');
  assert.equal(row.fed, false);
});

test('the described outlet already hangs from another port: the row says which port, not which outlet', async () => {
  const m = monta({ ports: porte('', 'WA-01 | x'), links: [...RUN1, dedotto('c1', 'wa1-1', 'pcA-1')], table: su('Gi1/2', PA) });
  const r = await m.sync();
  assert.equal(r.reasons['outlet-conflict'], 1);
  const [row] = m.righe();
  assert.equal(row.fed, true);
  assert.match(row.drawnName, /Gi1\/1/, 'la porta a cui WA-01 arriva nel disegno');
});

test('a description naming a panel port follows the drawn wall run to the outlet', async () => {
  const m = monta({ ports: porte('', 'PP-2 | x'), links: [mano('r4', 'pp-2', 'wa2-1')], table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(m.cavi('pcA-1'), ['wa2-1 MAC-WALLPORT']);
});

test('a run drawn only up to the panel is completed by the description', async () => {
  const m = monta({ ports: porte('', 'WA-02 | x'), links: [mano('r3', 'sw1-2', 'pp-2')], table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(m.cavi('pcA-1'), ['wa2-1 MAC-WALLPORT']);
  assert.deepEqual(m.cavi('sw1-2'), ['pp-2 manual'], 'no second cable on the switch port');
});

test('a description without the separator, or naming no outlet, says nothing', async () => {
  for (const d of ['WA-02', 'PC di Mario | x', 'WA-99 | x']) {
    const m = monta({ ports: porte('', d), table: su('Gi1/2', PA) });
    await m.sync();
    assert.deepEqual(m.cavi('pcA-1'), ['sw1-2 MAC'], d);
  }
});

test('the run drawn from a description goes when the description changes, or when someone draws the real one', async () => {
  const m = monta({ ports: porte('', 'WA-02 | x'), table: su('Gi1/2', PA) });
  await m.sync();
  run(m.ctx, `state.links.push({ id:'h1', src:'sw1-2', dst:'pp-2' }, { id:'h2', src:'pp-2', dst:'wa2-1' }); _invalidateIdx();`);
  await m.sync();
  assert.deepEqual(m.cavi('sw1-2'), ['pp-2 manual']);
  const n = monta({ ports: porte('', 'WA-02 | x'), table: su('Gi1/2', PA) });
  await n.sync();
  run(n.ctx, `state.ports['sw1-2'].desc = 'WA-01 | x';`);
  await n.sync();
  assert.deepEqual(n.cavi('sw1-2'), ['wa1-1 PORT-DESC']);
  assert.deepEqual(n.cavi('pcA-1'), ['wa1-1 MAC-WALLPORT']);
});

// ── A hand-drawn cable: the row, Apply, the History ─────────────────────────

const manuale = (extra) => mano('c1', 'wa1-1', 'pcA-1', extra);

test('hand-drawn cable, PC seen behind the other outlet: untouched, one row, one History line', async () => {
  const m = monta({ links: [...RUN1, ...RUN2, manuale()], table: su('Gi1/2', PA) });
  await m.sync();
  await m.sync();
  assert.deepEqual(m.cavi('pcA-1'), ['wa1-1 manual']);
  const [row] = m.righe();
  assert.deepEqual([row.kind, row.fromName, row.toName, row.swName], ['moved', 'WA-01', 'WA-02', 'SW1 · Gi1/2']);
  assert.deepEqual(m.storia(), ['outlet-seen PCA: visto in WA-02 (disegno: WA-01)']);
  m.box.table = su('Gi1/1', PA);
  await m.sync();
  assert.deepEqual(m.righe(), [], 'plugged back: the row goes away by itself');
  assert.equal(m.storia()[1], 'outlet-back PCA: di nuovo in WA-01');
  m.box.table = su('Gi1/2', PA);
  await m.sync();
  assert.equal(m.storia().length, 3, 'and if it happens again it is written again');
});

test('a port with no outlet known: the row names the switch port', async () => {
  const m = monta({ links: [...RUN1, manuale()], table: su('Gi1/2', PA) });
  await m.sync();
  const [row] = m.righe();
  assert.deepEqual([row.kind, row.toPid, row.fromName, row.swName], ['moved', '', 'WA-01', 'SW1 · Gi1/2']);
});

test('an outlet whose run was never documented raises no row', async () => {
  const m = monta({ links: [manuale()], table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(m.righe(), []);
  assert.deepEqual(m.storia(), []);
});

const applica = (m) => m.json(`(() => { const rows = _outletDriftRows(); let undo = 0;
  const r = _applyOutletMove(rows.find(x => x.nodeId === 'pcA'), rows, () => { undo++; }); return { ok: r.ok, reason: r.reason, n: (r.moved || []).length, undo }; })()`);

test('Apply moves the drawn cable and keeps what was written on it', async () => {
  const m = monta({ links: [...RUN1, ...RUN2, manuale({ label: 'C-017', color: '#f00' })], table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(applica(m), { ok: true, n: 1, undo: 1 });
  const c = m.json(`state.links.find(l => l.id === 'c1')`);
  assert.deepEqual([[c.src, c.dst].sort(), c.label, c.color, !!c.autoLinked], [['pcA-1', 'wa2-1'], 'C-017', '#f00', false]);
  assert.deepEqual(m.righe(), []);
});

test('Apply on a taken outlet changes nothing; two that swapped places are swapped together', async () => {
  const due = [...RUN1, ...RUN2, manuale(), mano('c2', 'wa2-1', 'pcB-1')];
  const occupata = monta({ nodes: [...NODES, A, B], links: due, table: su('Gi1/2', PA) });
  await occupata.sync();
  assert.deepEqual(applica(occupata), { ok: false, reason: 'occupied', n: 0, undo: 0 });
  assert.deepEqual(occupata.cavi('pcA-1'), ['wa1-1 manual']);

  const scambio = monta({ nodes: [...NODES, A, B], links: due, table: { ...su('Gi1/2', PA), ...su('Gi1/1', PB) } });
  await scambio.sync();
  assert.deepEqual(applica(scambio), { ok: true, n: 2, undo: 1 });
  assert.deepEqual(scambio.cavi('pcA-1'), ['wa2-1 manual']);
  assert.deepEqual(scambio.cavi('pcB-1'), ['wa1-1 manual']);
});

// ── Undo on a monitoring round ──────────────────────────────────────────────

test('a silent Sync that moves a cable off an outlet leaves an undo point; one that moves nothing does not', async () => {
  const m = monta({ links: [...RUN1, ...RUN2, dedotto('c1', 'wa1-1', 'pcA-1')], table: su('Gi1/1', PA) });
  const undo = () => m.json('_history.length');
  const prima = undo();
  await m.sync({ silent: true });
  assert.equal(undo(), prima);
  m.box.table = su('Gi1/2', PA);
  await m.sync({ silent: true });
  assert.equal(undo(), prima + 1);
  assert.deepEqual(m.cavi('pcA-1'), ['wa2-1 MAC-WALLPORT']);
});

// ── Pure rules and the report ───────────────────────────────────────────────

test('outletVerdict and outletFinding', () => {
  assert.equal(outletVerdict('s-1', 'w', '', []).outlet, 'w');
  assert.equal(outletVerdict('s-1', '', 'w', []).outlet, 'w');
  assert.equal(outletVerdict('s-1', 'w', 'w', ['s-1']).outlet, 'w');
  assert.ok(outletVerdict('s-1', 'v', 'w', []).conflict);
  assert.ok(outletVerdict('s-1', '', 'w', ['s-2']).conflict, 'the drawing runs that outlet to another port');
  const v = { outlet: '', conflict: null };
  assert.equal(outletFinding({ current: 'w', fed: [], swPid: 's-2', verdict: v }), null);
  assert.equal(outletFinding({ current: 'w', fed: ['s-2'], swPid: 's-2', verdict: v }), null);
  assert.deepEqual(outletFinding({ current: 'w', fed: ['s-1'], swPid: 's-2', verdict: v }), { kind: 'moved', to: '' });
  assert.equal(outletFinding({ current: '', fed: [], swPid: 's-2', verdict: { outlet: 'w', conflict: null } }), null);
});

test('the report counts the rows as work to do, and «ignore» follows the place seen', () => {
  const row = { kind: 'moved', nodeId: 'pcA', toPid: 'wa2-1', swPid: 'sw1-2' };
  const r = buildDriftReport({ outletMoved: [row] }, {}, []);
  assert.equal(r.counts.outletMoved, 1);
  assert.equal(driftActionable(r.counts), 1);
  const key = r.outletMoved[0].key;
  assert.equal(buildDriftReport({ outletMoved: [row] }, {}, [key]).counts.outletMoved, 0);
  assert.equal(buildDriftReport({ outletMoved: [{ ...row, toPid: 'wa3-1' }] }, {}, [key]).counts.outletMoved, 1);
});

// ── One line, the whole chain: `p=panel port; w=wall outlet` ────────────────

const CHAIN = 'p=PP-2; w=WA-02 | ufficio';
const WALL = mano('w2', 'pp-2', 'wa2-1');
const CORD = mano('c2', 'sw1-2', 'pp-2');
const tutto = (m) => ({ sw: m.cavi('sw1-2'), pp: m.cavi('pp-2'), pc: m.cavi('pcA-1') });
const DISEGNATA = { sw: ['pp-2 PORT-DESC'], pp: ['sw1-2 PORT-DESC', 'wa2-1 PORT-DESC'], pc: ['wa2-1 MAC-WALLPORT'] };

test('p= and w=, nothing drawn: cord, wall run and device, and no cable from the switch to the outlet', async () => {
  const m = monta({ ports: porte('', CHAIN), table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(tutto(m), DISEGNATA);
  await m.sync();
  assert.deepEqual(tutto(m), DISEGNATA, 'a second Sync changes nothing');
  assert.deepEqual(m.righe(), []);
});

test('the order of the keys, a space instead of «;» and no free text read the same', async () => {
  for (const d of ['w=WA-02; p=PP-2', 'P = pp 2 w=wa_02 |x']) {
    const m = monta({ ports: porte('', d), table: su('Gi1/2', PA) });
    await m.sync();
    assert.deepEqual(tutto(m), DISEGNATA, d);
  }
});

test('wall run drawn: the cord goes to the panel port, whether the line names it or not', async () => {
  for (const d of [CHAIN, 'w=WA-02', 'WA-02 | x', 'p=PP-2']) {
    const m = monta({ ports: porte('', d), links: [WALL], table: su('Gi1/2', PA) });
    await m.sync();
    await m.sync();
    assert.deepEqual(tutto(m), { sw: ['pp-2 PORT-DESC'], pp: ['sw1-2 PORT-DESC', 'wa2-1 manual'], pc: ['wa2-1 MAC-WALLPORT'] }, d);
    assert.deepEqual(m.righe(), [], d);
  }
});

test('cord drawn by hand: only the wall run p= names is added', async () => {
  const m = monta({ ports: porte('', CHAIN), links: [CORD], table: su('Gi1/2', PA) });
  await m.sync();
  await m.sync();
  assert.deepEqual(tutto(m), { sw: ['pp-2 manual'], pp: ['sw1-2 manual', 'wa2-1 PORT-DESC'], pc: ['wa2-1 MAC-WALLPORT'] });
  assert.deepEqual(m.righe(), []);
});

test('no panel named and none drawn: port to outlet, and it becomes a cord once the wall run is drawn', async () => {
  const m = monta({ ports: porte('', 'w=WA-02'), table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(m.cavi('sw1-2'), ['wa2-1 PORT-DESC']);
  run(m.ctx, `state.links.push({ id:'w2', src:'pp-2', dst:'wa2-1' }); _invalidateIdx();`);
  await m.sync();
  assert.deepEqual(m.cavi('sw1-2'), ['pp-2 PORT-DESC']);
});

test('the line changes: what it drew goes, the new chain comes', async () => {
  const m = monta({ ports: porte('', CHAIN), table: su('Gi1/2', PA) });
  await m.sync();
  run(m.ctx, `state.ports['sw1-2'].desc = 'p=PP-3; w=WA-01';`);
  await m.sync();
  assert.deepEqual(m.cavi('sw1-2'), ['pp-3 PORT-DESC']);
  assert.deepEqual(m.cavi('pp-3'), ['sw1-2 PORT-DESC', 'wa1-1 PORT-DESC']);
  assert.deepEqual(m.cavi('pp-2'), []);
  assert.deepEqual(m.cavi('pcA-1'), ['wa1-1 MAC-WALLPORT']);
});

test('a segment drawn another way: nothing is drawn or moved, and one row says which, with no device needed', async () => {
  const casi = [
    ['the wall run of that panel port ends on another outlet', [mano('w', 'pp-2', 'wa1-1')], 'PP-2 → WA-01'],
    ['the outlet hangs from another panel port', [mano('w', 'pp-5', 'wa2-1')], 'PP-5 → WA-02'],
    ['the cord on the switch port goes elsewhere', [mano('c', 'sw1-2', 'pp-5')], 'SW1 · Gi1/2 → PP-5'],
    ['the outlet is patched to another switch port', [WALL, mano('c', 'sw1-1', 'pp-2')], 'SW1 · Gi1/1 → WA-02'],
  ];
  for (const [cosa, links, disegnato] of casi) {
    const m = monta({ nodes: [...NODES], ports: porte('', CHAIN), links });
    const righe = m.righe();
    assert.deepEqual(righe.map((r) => [r.kind, r.reason, r.swPid, r.said, r.drawn]), [['chain', 'drawn', 'sw1-2', 'PP-2 → WA-02', disegnato]], cosa);
  }
  const m = monta({ ports: porte('', CHAIN), links: [mano('w', 'pp-5', 'wa2-1')], table: su('Gi1/2', PA) });
  const r = await m.sync();
  assert.equal(r.reasons['outlet-conflict'], 1, 'like any contradiction: the device is not cabled by guess');
  assert.deepEqual(m.cavi('pcA-1'), []);
  assert.deepEqual(m.cavi('pp-2'), []);
  assert.deepEqual(m.righe().map((r) => r.kind), ['chain'], 'told once, not again for the device');
});

test('a name the project does not have is said on the port; the other one still works', async () => {
  const m = monta({ ports: porte('', 'p=PP-99; w=WA-02'), table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(m.cavi('pcA-1'), ['wa2-1 MAC-WALLPORT']);
  assert.deepEqual(m.righe().map((r) => [r.kind, r.reason, r.said]), [['chain', 'unknown', 'PP-99']]);
  const r = buildDriftReport({ outletMoved: m.righe() }, {}, []);
  assert.equal(r.counts.outletMoved, 1);
  assert.equal(buildDriftReport({ outletMoved: m.righe() }, {}, [r.outletMoved[0].key]).counts.outletMoved, 0);
});

test('the keys only find their own kind: p= is a panel port, w= a wall outlet', async () => {
  const m = monta({ ports: porte('', 'p=WA-02; w=PP-2'), table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(m.cavi('pcA-1'), ['sw1-2 MAC']);
  assert.deepEqual(m.righe().map((r) => r.reason), ['unknown', 'unknown']);
});

test('the port description census reads the keyed form', () => {
  const { parsePortDescription, portDescriptionCensus } = require('../lib/port-descriptions.js');
  assert.deepEqual(parsePortDescription('p=PP-A-2; w=WA-02 | a; b=c'), { inFormat: true, jack: 'PP-A-2 · WA-02', note: 'a; b=c', panel: 'PP-A-2', outlet: 'WA-02' });
  assert.equal(parsePortDescription('p=; w=').inFormat, false);
  const jacks = [{ label: 'PP-A-2', kind: 'panel' }, { label: 'WA-02', kind: 'outlet' }];
  const stato = (desc) => portDescriptionCensus([{ id: 's', ports: [{ pid: 's-1', desc }] }], { jacks }).items[0].jackState;
  assert.equal(stato('p=PP-A-2; w=WA-02'), 'known');
  assert.equal(stato('p=PP-A-2; w=WA-09'), 'unknown');
});

const room = (id, name, x) => ({ id, type:'room', name, x, y:0, w:100, h:100 });
const rooms = [room('office1', 'Ufficio 1', 0), room('office2', 'Ufficio 2', 120)];
const officeNodes = NODES.map(n => n.id === 'wa2' ? { ...n, x:160, y:50 } : n).concat(rooms);
const labeledPort = (alias, desc) => {
  const ports = porte('', desc);
  ports['sw1-2'].alias = alias;
  return ports;
};

test('optional s= allows any key order and keeps both old formats', () => {
  const { parsePortDescription } = require('../lib/port-descriptions.js');
  const parsed = parsePortDescription('S = Ufficio 2 W=WA-02; p=PP-2 | s=nota');
  assert.deepEqual(parsed, { inFormat:true, jack:'PP-2 · WA-02', note:'s=nota', panel:'PP-2', outlet:'WA-02', room:'Ufficio 2' });
  assert.equal(parsePortDescription('w=WA-02; s=').room, undefined);
  assert.equal(parsePortDescription('s=Ufficio 2').inFormat, false);
  assert.equal(parsePortDescription('WA-02 | s=nota').note, 's=nota');
  assert.equal(parsePortDescription('w=WA-02; s=Ufficio 2 · nota', { separator:'·' }).room, 'Ufficio 2');
});

test('s= resolves same-named outlets by the room in the floor plan', async () => {
  const m = monta({
    nodes: [...officeNodes, { ...presa('same', 'WA-02'), x:40, y:50 }, A],
    ports: labeledPort('p=PP-2; w=WA-02; s=ufficio-2'),
    table: su('Gi1/2', PA),
  });
  await m.sync();
  assert.deepEqual(tutto(m), DISEGNATA);
  assert.deepEqual(m.cavi('same-1'), []);
  assert.deepEqual(m.righe(), []);
  const html = run(m.ctx, `selId = 'sw1-2'; selType = 'port';
    const portPanel = document.createElement('div'); _renderPortProps(portPanel); portPanel.innerHTML;`);
  assert.match(html, /PP-2 → WA-02 · Ufficio 2 \(planimetria\)/);
});

test('a same-named outlet in the declared room cannot override the drawn run elsewhere', async () => {
  const m = monta({
    nodes: [...officeNodes, { ...presa('same', 'WA-02'), x:40, y:50 }, A],
    ports: labeledPort('p=PP-2; w=WA-02; s=Ufficio 1'),
    links: [WALL], table: su('Gi1/2', PA),
  });
  await m.sync();
  assert.deepEqual(m.cavi('wa2-1'), ['pp-2 manual']);
  assert.deepEqual(m.cavi('same-1'), []);
  assert.deepEqual(m.cavi('pcA-1'), []);
  assert.deepEqual(m.righe().filter(r => r.reason === 'room').map(r => [r.said, r.drawn]), [['Ufficio 1', 'Ufficio 2']]);
});

test('a different room blocks inferred cabling and Verify reports both rooms', async () => {
  const m = monta({ nodes: [...officeNodes, A], ports: labeledPort('p=PP-2; w=WA-02; s=Ufficio 1'),
    links: [CORD, WALL], table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(tutto(m), { sw:['pp-2 manual'], pp:['sw1-2 manual', 'wa2-1 manual'], pc:[] });
  const report = buildDriftReport({ outletMoved:m.righe() }, {}, []);
  assert.deepEqual(report.outletMoved.map(r => [r.reason, r.said, r.drawn, r.outletName, r.source]),
    [['room', 'Ufficio 1', 'Ufficio 2', 'WA-02', 'snmp']]);
});

test('Verify checks the alias even when a manual description defines the cable', async () => {
  const m = monta({ nodes: [...officeNodes, A], ports: labeledPort('w=WA-02; s=Ufficio 1', CHAIN),
    table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(tutto(m), DISEGNATA);
  assert.deepEqual(m.righe().map(r => [r.reason, r.said, r.drawn, r.source]), [['room', 'Ufficio 1', 'Ufficio 2', 'snmp']]);
});

test('an outlet outside all rooms is unverified and a duplicate without a matching room stays ambiguous', async () => {
  const alias = 'p=PP-2; w=WA-02; s=Ufficio 2';
  const unmapped = monta({ ports: labeledPort(alias) });
  assert.deepEqual(unmapped.righe().map(r => [r.reason, r.said, r.outletName]), [['roomUnmapped', 'Ufficio 2', 'WA-02']]);
  const duplicate = monta({ nodes: [...NODES, presa('same', 'WA-02'), A], ports:labeledPort(alias), table:su('Gi1/2', PA) });
  await duplicate.sync();
  assert.deepEqual(tutto(duplicate), { sw:[], pp:[], pc:[] });
  assert.deepEqual(duplicate.righe().map(r => r.reason), ['ambiguous']);
});

// ── An outlet another device holds ──────────────────────────────────────────

test('a device whose outlet is held by a hand-drawn cable gets a row instead of silence, and nothing moves', async () => {
  const m = monta({ nodes: [...NODES, A, B], ports: porte('', 'WA-02 | b'), links: [mano('h', 'pcB-1', 'wa2-1')], table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(m.cavi('pcA-1'), [], 'not cabled: the outlet takes one device');
  assert.deepEqual(m.cavi('wa2-1').includes('pcB-1 manual'), true, 'the hand-drawn cable stays');
  const righe = m.righe().filter((r) => r.kind === 'taken');
  assert.deepEqual(righe.map((r) => [r.nodeId, r.toName, r.occupantName, r.hand]), [['pcA', 'WA-02', 'PCB', true]]);
  const r = buildDriftReport({ outletMoved: righe }, {}, []);
  assert.equal(r.counts.outletMoved, 1);
  assert.equal(buildDriftReport({ outletMoved: righe }, {}, [r.outletMoved[0].key]).counts.outletMoved, 0);
});

test('two devices on the same switch port are not «a taken outlet»', async () => {
  const m = monta({ nodes: [...NODES, A, B], ports: porte('', 'WA-02 | b'), links: [mano('h', 'pcB-1', 'wa2-1')], table: su('Gi1/2', PA, PB) });
  await m.sync();
  assert.deepEqual(m.righe().filter((r) => r.kind === 'taken'), []);
});

// ── A line changed for a moment and put back (smoke 18/12/2026) ─────────────────────────────────────────────────
// The pieces drawn from a description live as long as a description names them. They went the moment the line changed,
// but were only ever drawn when a device was learned on the port: on a switch that does not publish its MAC table nothing
// brought them back, and the wall run and the patch cord stayed gone after the description was put back.
test('the line changes and is put back: the pieces it drew come back, with no device seen on the port', async () => {
  const m = monta({ ports: porte('', CHAIN), table: su('Gi1/2', PA) });
  await m.sync();
  assert.deepEqual(tutto(m), DISEGNATA);
  run(m.ctx, `state.ports['sw1-2'].desc = 'p=PP-3; w=WA-01';`);
  m.box.table = {};                                                       // the table says nothing any more
  await m.sync();
  assert.deepEqual(m.cavi('pp-2'), [], 'the old pieces are gone while the line says something else');
  run(m.ctx, `state.ports['sw1-2'].desc = ${JSON.stringify(CHAIN)};`);
  await m.sync();
  assert.deepEqual(m.cavi('sw1-2'), ['pp-2 PORT-DESC'], 'the patch cord is back');
  assert.deepEqual(m.cavi('pp-2'), ['sw1-2 PORT-DESC', 'wa2-1 PORT-DESC'], 'and the wall run');
});

test('a described chain with no device and no table is drawn from the description alone, and a second Sync changes nothing', async () => {
  const m = monta({ ports: porte('', CHAIN), table: {} });
  await m.sync();
  assert.deepEqual(m.cavi('sw1-2'), ['pp-2 PORT-DESC']);
  assert.deepEqual(m.cavi('pp-2'), ['sw1-2 PORT-DESC', 'wa2-1 PORT-DESC']);
  await m.sync();
  assert.deepEqual(m.cavi('pp-2'), ['sw1-2 PORT-DESC', 'wa2-1 PORT-DESC']);
});

test('a hand-drawn run is never redrawn over: the description does not touch what a person drew', async () => {
  const m = monta({ ports: porte('', CHAIN), links: RUN2, table: {} });
  await m.sync();
  assert.deepEqual(m.cavi('sw1-2'), ['pp-2 manual']);
  assert.deepEqual(m.cavi('pp-2'), ['sw1-2 manual', 'wa2-1 manual']);
});

// Two lines naming the same jack: a jack takes one cable, so one of them is wrong — and the Verify has to say so.
test('two ports whose lines name the same panel port: one row each, naming the other', async () => {
  const m = monta({ ports: porte('p=PP-2; w=WA-02', 'p=PP-2; w=WA-02'), table: {} });
  await m.sync();
  const righe = m.righe().filter((r) => r.kind === 'chain' && r.reason === 'claimed');
  assert.ok(righe.length >= 2, 'una riga per porta che nomina la presa');
  assert.deepEqual([...new Set(righe.map((r) => r.swPid))].sort(), ['sw1-1', 'sw1-2']);
  const r1 = righe.find((r) => r.swPid === 'sw1-1');
  assert.match(r1.drawn, /Gi1\/2/, 'la riga di una porta nomina l\'altra');
});

test('one line, one jack: no «claimed» row', async () => {
  const m = monta({ ports: porte('p=PP-1; w=WA-01', 'p=PP-2; w=WA-02'), table: {} });
  await m.sync();
  assert.deepEqual(m.righe().filter((r) => r.reason === 'claimed'), []);
});

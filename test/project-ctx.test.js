'use strict';
// ============================================================
// L'INDICE del progetto (nodo per id, porta→nodo, cavi per porta) vive in lib/project-ctx.js: lo usano il browser e il server
// ============================================================
// Era dentro src/app-index.js e leggeva lo stato GLOBALE della pagina: il server non poteva usarlo (e due progetti insieme sarebbero
// stati impossibili). Ora la regola sta in lib/ e legge lo stato che le si da'. Il browser la usa con lo stato globale, il server con
// quello del progetto che sta guardando. Stessa regola: i casi dei trattini (id con trattini, suffissi -logical-…, -mgmt1) la mettono alla prova.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeCtx, createProjectIndex } = require('../lib/project-ctx');

const state = () => ({
  nodes: [{ id: 'sw1' }, { id: 'nb-dev-100' }, { id: 'nb-dev-100-1' }, { id: 'pc7' }],
  links: [{ id: 'l1', src: 'sw1-1', dst: 'pc7-1' }, { id: 'l2', src: 'sw1-2', dst: 'nb-dev-100-3' }],
});

test('nodeById: O(1), null se non c\'e\'', () => {
  const c = makeCtx(state());
  assert.equal(c.nodeById('sw1').id, 'sw1');
  assert.equal(c.nodeById('nope'), null);
  assert.equal(c.nodeById(undefined), null);
});

test('getPortNodeId: id canonici, id con trattini, suffissi multi-trattino (-logical-…, -mgmt1)', () => {
  const c = makeCtx(state());
  assert.equal(c.getPortNodeId('sw1-24'), 'sw1');
  assert.equal(c.getPortNodeId('nb-dev-100-1'), 'nb-dev-100', 'lo split sull\'ultimo trattino e\' un nodo noto: e\' la risposta');
  assert.equal(c.getPortNodeId('nb-dev-100-logical-123'), 'nb-dev-100', 'suffisso multi-trattino: longest-prefix');
  assert.equal(c.getPortNodeId('sw1-mgmt1'), 'sw1');
  assert.equal(c.getPortNodeId(''), '');
  assert.equal(c.getPortNodeId(null), '');
  assert.equal(c.getPortNodeId('sw1-1-2', ['sw1', 'sw1-1']), 'sw1-1', 'con un elenco di id noti passato dal chiamante si usa QUELLO');
  assert.equal(c.getPortNodeId('sw1-1-2'), 'sw1', 'senza elenco: l\'indice del progetto (che conosce solo «sw1»)');
});

test('getNodeByPortId e isPortOnNode', () => {
  const c = makeCtx(state());
  assert.equal(c.getNodeByPortId('pc7-1').id, 'pc7');
  assert.equal(c.getNodeByPortId('ghost-1'), null);
  assert.equal(c.isPortOnNode('sw1-3', 'sw1'), true);
  assert.equal(c.isPortOnNode('sw1-3', 'pc7'), false);
});

test('linksForPort: i cavi che toccano la porta; vuoto se nessuno', () => {
  const c = makeCtx(state());
  assert.deepEqual(c.linksForPort('sw1-1').map(l => l.id), ['l1']);
  assert.deepEqual(c.linksForPort('nb-dev-100-3').map(l => l.id), ['l2']);
  assert.deepEqual(c.linksForPort('sw1-9'), []);
});

test('l\'indice e\' pigro e si ricostruisce SOLO dopo invalidate() (come nel browser: lo stato non e\' osservato)', () => {
  const s = state();
  const c = makeCtx(s);
  assert.equal(c.nodeById('new1'), null);
  s.nodes.push({ id: 'new1' });
  assert.equal(c.nodeById('new1'), null, 'senza invalidate resta l\'indice di prima');
  c.invalidate();
  assert.equal(c.nodeById('new1').id, 'new1');
  assert.equal(c.getPortNodeId('new1-2'), 'new1');
});

test('due progetti, due contesti: non si pestano i piedi (il server li tratta in sequenza, ma senza stato globale)', () => {
  const a = makeCtx({ nodes: [{ id: 'a1' }], links: [] });
  const b = makeCtx({ nodes: [{ id: 'b1' }], links: [] });
  assert.equal(a.nodeById('b1'), null);
  assert.equal(b.nodeById('a1'), null);
  assert.equal(a.nodeById('a1').id, 'a1');
});

test('createProjectIndex: lo stato lo da il chiamante ogni volta (il browser lo RIASSEGNA a ogni apertura di progetto)', () => {
  let s = { nodes: [{ id: 'x1' }], links: [] };
  const ix = createProjectIndex(() => s, () => []);
  assert.equal(ix.nodeById('x1').id, 'x1');
  s = { nodes: [{ id: 'y1' }], links: [] };
  ix.invalidate();
  assert.equal(ix.nodeById('x1'), null);
  assert.equal(ix.nodeById('y1').id, 'y1');
});

test('src/app-index.js non ha piu\' l\'algoritmo: usa quello di lib/ con lo stato globale (una definizione sola)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-index.js'), 'utf8');
  assert.ok(/createProjectIndex/.test(src), 'delega a createProjectIndex');
  assert.ok(!/_pidNodeMemo\s*=\s*Object\.create/.test(src), 'niente memo scritto a mano');
  for (const nome of ['nodeById', '_linksForPort', 'getPortNodeId', 'isPortOnNode', 'getNodeByPortId', '_invalidateIdx']) {
    assert.ok(new RegExp('export (function|const) ' + nome + '\\b|export \\{[^}]*\\b' + nome + '\\b').test(src), 'esporta ancora ' + nome);
  }
});

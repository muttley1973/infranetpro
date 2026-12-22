'use strict';
// Le osservazioni dei backup: un file a lato dei progetti, l'ultima per fonte, mai il documento.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-dbk-'));
process.env.INFRANET_BACKUP_RUNS_FILE = path.join(dir, 'runs.json');
process.env.INFRANET_PROJECTS_DIR = path.join(dir, 'projects');
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR);
const store = require('../server/device-backup-store');
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* temp */ } });

const NOW = Date.parse('2026-12-22T10:00:00Z');
const iso = (m) => new Date(NOW - m * 60000).toISOString();
const reset = () => { try { fs.rmSync(store.FILE); fs.rmSync(store.FILE + '.bak'); } catch (_) { /* non c'era */ } };

test('si scrive e si rilegge: l\'ultima osservazione per fonte, in ISO', () => {
  reset();
  assert.equal(store.record([{ projectId: 1, nodeId: 'sw', source: 'semaphore', status: 'success', at: iso(60), size: 4096 }], NOW), 1);
  assert.equal(store.record([{ projectId: 1, nodeId: 'sw', source: 'semaphore', status: 'failed', at: iso(5) }], NOW), 1, 'la nuova sostituisce la vecchia, non si accumula');
  const p = store.readProject(1, NOW);
  assert.deepEqual(Object.keys(p.sw), ['semaphore']);
  assert.deepEqual(p.sw.semaphore, { status: 'failed', at: iso(5), seen: new Date(NOW).toISOString() });
  assert.deepEqual(store.readProject(2, NOW), {}, 'un altro progetto non vede niente');
});

test('piu\' fonti per lo stesso apparato convivono', () => {
  reset();
  store.record([{ projectId: 1, nodeId: 'sw', source: 'semaphore', status: 'success', at: iso(60) }, { projectId: 1, nodeId: 'sw', source: 'folder', status: 'success', at: iso(30), size: 10 }], NOW);
  assert.deepEqual(Object.keys(store.readProject(1, NOW).sw).sort(), ['folder', 'semaphore']);
});

test('le osservazioni non valide si scartano e le altre entrano', () => {
  reset();
  const kept = store.record([
    { projectId: 1, nodeId: 'a', source: 'semaphore', status: 'riuscito', at: iso(1) },
    { projectId: 1, nodeId: 'b', source: 'Semaphore', status: 'success', at: iso(1) },
    { projectId: 1, nodeId: 'c', source: 'semaphore', status: 'success' },
    { projectId: 1, nodeId: '__proto__', source: 'semaphore', status: 'success', at: iso(1) },
    { projectId: '__proto__', nodeId: 'x', source: 'semaphore', status: 'success', at: iso(1) },
    { projectId: 1, nodeId: '', source: 'semaphore', status: 'success', at: iso(1) },
    { projectId: 1, nodeId: 'x'.repeat(81), source: 'semaphore', status: 'success', at: iso(1) },
    null, 'x', 5,
    { projectId: 1, nodeId: 'ok', source: 'semaphore', status: 'success', at: iso(1) },
  ], NOW);
  assert.equal(kept, 1);
  assert.deepEqual(Object.keys(store.readProject(1, NOW)), ['ok']);
  assert.equal(({}).polluted, undefined);
  assert.equal(store.record('non una lista', NOW), 0);
});

test('tetti: otto fonti per apparato, non una di piu\'', () => {
  reset();
  const many = Array.from({ length: 12 }, (_, i) => ({ projectId: 1, nodeId: 'sw', source: 'src' + i, status: 'success', at: iso(i + 1) }));
  assert.equal(store.record(many, NOW), 8);
  assert.equal(Object.keys(store.readProject(1, NOW).sw).length, 8);
});

test('«in corso» da piu\' di mezz\'ora non e\' piu\' in corso', () => {
  reset();
  store.record([{ projectId: 1, nodeId: 'sw', source: 'semaphore', status: 'running' }], NOW);
  assert.equal(store.readProject(1, NOW + 10 * 60000).sw.semaphore.status, 'running');
  assert.equal(store.readProject(1, NOW + 31 * 60000).sw.semaphore.status, 'unknown');
});

test('potatura e cancellazione del progetto', () => {
  reset();
  store.record([{ projectId: 1, nodeId: 'a', source: 'folder', status: 'success', at: iso(1) }, { projectId: 1, nodeId: 'b', source: 'folder', status: 'success', at: iso(1) }, { projectId: 2, nodeId: 'a', source: 'folder', status: 'success', at: iso(1) }], NOW);
  assert.equal(store.pruneProject(1, ['a']), 1);
  assert.deepEqual(Object.keys(store.readProject(1, NOW)), ['a']);
  assert.equal(store.dropProject(1), true);
  assert.equal(store.dropProject(1), false);
  assert.deepEqual(Object.keys(store.readProject(2, NOW)), ['a'], 'l\'altro progetto resta');
});

test('un file rovinato non rompe niente, e uno scritto a mano con cose strane si ripulisce', () => {
  reset();
  fs.writeFileSync(store.FILE, '{ non json');
  assert.deepEqual(store.readProject(1, NOW), {});
  fs.writeFileSync(store.FILE, JSON.stringify({ v: 1, projects: { 1: { sw: { semaphore: { status: 'success', at: iso(1) }, 'BAD KEY': { status: 'success', at: iso(1) }, folder: { status: 'boh', at: iso(1) } }, x: 5 }, __proto__: { y: 1 }, 7: 'no' } }));
  assert.deepEqual(Object.keys(store.readProject(1, NOW).sw), ['semaphore']);
});

test('la scrittura è atomica con copia .bak e non lascia temporanei', () => {
  reset();
  store.record([{ projectId: 1, nodeId: 'a', source: 'folder', status: 'success', at: iso(1) }], NOW);
  store.record([{ projectId: 1, nodeId: 'b', source: 'folder', status: 'success', at: iso(1) }], NOW);
  assert.ok(fs.existsSync(store.FILE + '.bak'));
  assert.deepEqual(fs.readdirSync(dir).filter((n) => /\.tmp/.test(n)), []);
});

// ── Le prove di ripristino MISURATE: stesso file, ma non sono osservazioni ──
test('le prove di ripristino: si scrivono, si leggono, non contano come backup e sopravvivono a una scrittura di osservazioni', () => {
  reset();
  const NOW2 = Date.parse('2026-12-22T10:00:00Z');
  assert.equal(store.recordTest(1, 'a', { file: 'sw-a_2026-12-21.cfg' }, NOW2), true);
  assert.deepEqual(store.readTests(1), { a: { at: '2026-12-22T10:00:00.000Z', file: 'sw-a_2026-12-21.cfg' } });
  assert.deepEqual(store.readProject(1, NOW2), {}, 'non e\' un backup');
  store.record([{ projectId: 1, nodeId: 'a', source: 'folder', status: 'success', at: NOW2 }], NOW2);   // una scrittura delle osservazioni non butta le prove
  assert.equal(store.readTests(1).a.file, 'sw-a_2026-12-21.cfg');
  assert.equal(store.recordTest(1, '__proto__', { file: 'x' }, NOW2), false);
  assert.equal(store.recordTest(1, 'b', { file: '../../etc/passwd' }, NOW2), true);
  assert.equal(store.readTests(1).b.file, '', 'un nome di file non valido non si tiene');
  assert.equal(store.pruneProject(1, ['a']) > 0, true, 'l\'apparato tolto dal progetto perde la prova');
  assert.deepEqual(Object.keys(store.readTests(1)), ['a']);
  assert.equal(store.dropProject(1), true);
  assert.deepEqual(store.readTests(1), {});
});

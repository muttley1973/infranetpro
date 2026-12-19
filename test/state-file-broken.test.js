'use strict';
// Un file di stato rotto e senza .bak sembrava vuoto, e la prima scrittura lo distruggeva: ora il contenuto si mette da parte (una volta)
// e il log lo dice. Collaudo 2.20.0 (organization, settings, scadenze, token API, config AI e DCIM, e un progetto).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-broken-'));
process.env.INFRANET_PROJECTS_DIR = path.join(DIR, 'projects');
const { readJsonWithBak, atomicWriteFile, listProjects } = require('../server/projects-store');
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const copie = (file) => fs.readdirSync(path.dirname(file)).filter((f) => f.startsWith(path.basename(file) + '.corrupt-'));
const muto = (fn) => { const orig = console.error; const righe = []; console.error = (m) => righe.push(String(m)); try { return { valore: fn(), righe }; } finally { console.error = orig; } };

test('file rotto senza .bak: il contenuto si mette da parte prima che qualcuno lo sovrascriva', () => {
  const f = path.join(DIR, 'organization.json');
  fs.writeFileSync(f, '{"sites":[{"name":"Milano"},');   // troncato
  const { valore, righe } = muto(() => readJsonWithBak(f, { shape: 'object' }));
  assert.equal(valore.value, null);
  assert.equal(copie(f).length, 1, 'una copia del file rotto');
  assert.equal(fs.readFileSync(path.join(DIR, copie(f)[0]), 'utf8'), '{"sites":[{"name":"Milano"},');
  assert.ok(righe.some((r) => r.includes('organization.json')), 'il log lo dice');
  assert.ok(!righe.some((r) => r.includes('Milano')), 'mai il contenuto: i file di stato portano segreti');
  muto(() => readJsonWithBak(f, { shape: 'object' }));
  assert.equal(copie(f).length, 1, 'una sola copia per lo stesso contenuto');
  atomicWriteFile(f, '{"sites":[]}');   // la prima scrittura dopo il guasto
  assert.equal(fs.readFileSync(path.join(DIR, copie(f)[0]), 'utf8'), '{"sites":[{"name":"Milano"},', 'l\'originale resta');
});

test('un file rotto CON un .bak valido si legge dalla copia, senza metterlo da parte; uno assente non crea niente', () => {
  const f = path.join(DIR, 'settings.json');
  fs.writeFileSync(f, 'rotto'); fs.writeFileSync(f + '.bak', '{"a":1}');
  const r = readJsonWithBak(f, { shape: 'object', quiet: true });
  assert.deepEqual([r.value, r.source], [{ a: 1 }, 'backup']);
  assert.equal(copie(f).length, 0);
  assert.equal(readJsonWithBak(path.join(DIR, 'mancante.json'), { shape: 'object' }).value, null);
});

test('un progetto rotto senza .bak non sparisce in silenzio', () => {
  const dir = process.env.INFRANET_PROJECTS_DIR; fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, '7.json');
  fs.writeFileSync(f, '{"id":7,"name":"Lab","state":{');
  const { valore, righe } = muto(() => listProjects());
  assert.ok(!valore.some((p) => p.id === 7));
  assert.equal(copie(f).length, 1, 'messo da parte');
  assert.ok(righe.some((r) => r.includes('7.json')));
});

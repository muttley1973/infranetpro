'use strict';
// ============================================================
// IMPORT DAL DCIM, due cose che avvengono nella route (server/routes/integrations.js), con un finto NetBox:
//   · il progetto appena creato ha SUBITO una fotografia con un nome (la Time Machine parte da «com'e' arrivato»,
//     e le fotografie con un nome non si sfoltiscono mai);
//   · l'anteprima dice se da quelle sedi esiste GIA' un progetto, prima di crearne un altro quasi uguale.
// ============================================================
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-dcimhist-'));
process.env.INFRANET_DCIM_CONFIG_FILE = path.join(TMP, 'dcim-config.json');
const PROJECTS = path.join(TMP, 'projects');
fs.mkdirSync(PROJECTS, { recursive: true });
process.env.INFRANET_PROJECTS_DIR = PROJECTS;
process.env.INFRANET_DEVICE_TYPES = path.join(TMP, 'no-catalog.json');
delete process.env.INFRANET_DCIM_URL;
delete process.env.INFRANET_DCIM_TOKEN;

const express = require('express');
const { createFsHistoryStore } = require('../server/history-store-fs');

let site = { id: 40, name: 'HQ' };   // la sede che il finto NetBox serve: i test la cambiano
let nb, server, base;
const tabelle = () => ({
  '/api/dcim/sites/': [Object.assign({ device_count: 1 }, site)],
  '/api/dcim/device-roles/': [{ id: 20, name: 'Switch', slug: 'switch', device_count: 1 }],
  '/api/dcim/devices/': [{ id: 100, name: 'SW-1', site, device_type: { id: 10 }, role: { id: 20 } }],
  '/api/dcim/device-types/': [{ id: 10, manufacturer: { id: 1, name: 'X' }, model: 'SW', u_height: 1 }],
});

before(async () => {
  nb = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (p === '/api/status/') return res.end(JSON.stringify({ 'netbox-version': '4.1.3' }));
    const rows = tabelle()[p] || [];
    return res.end(JSON.stringify({ count: rows.length, next: null, results: rows }));
  });
  await new Promise((r) => nb.listen(0, '127.0.0.1', r));
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { username: 'admin', role: 'admin' } }; next(); });
  app.use(require('../server/routes/integrations'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const put = await fetch(`${base}/api/integrations/dcim/config`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: `http://127.0.0.1:${nb.address().port}/`, token: 'SEG-RE-TO', verifyTls: false }) });
  assert.equal(put.status, 200);
});

after(() => {
  if (server) server.close();
  if (nb) nb.close();
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {}
});

async function importa(extra) {
  const r = await fetch(`${base}/api/integrations/dcim/import`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({ refresh: true, selection: { allowUnresolved: true } }, extra || {})) });
  return { status: r.status, body: await r.json() };
}

test('anteprima senza progetti: nessun avviso, e non scrive niente', async () => {
  const r = await importa();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.existingProjects, []);
  assert.deepEqual(fs.readdirSync(PROJECTS).filter((f) => f.endsWith('.json')), []);
});

test('il progetto importato ha subito una fotografia con un nome, uguale a quello salvato', async () => {
  const r = await importa({ commit: true, projectName: 'Ufficio' });
  assert.equal(r.status, 201);
  const store = createFsHistoryStore({ baseDir: path.join(PROJECTS, 'history') });
  const foto = store.listSnapshots(r.body.projectId);
  assert.equal(foto.length, 1);
  assert.equal(foto[0].label, 'Import NetBox');
  assert.equal(foto[0].reason, 'dcim-import');
  assert.equal(foto[0].by, 'admin');
  assert.equal(foto[0].nodes, 1);
  const salvato = JSON.parse(fs.readFileSync(path.join(PROJECTS, r.body.projectId + '.json'), 'utf8'));
  const dentro = store.getSnapshot(r.body.projectId, foto[0].id);
  assert.deepEqual(dentro.nodes, (salvato.state || salvato).nodes);
  assert.equal('auditLog' in dentro, false);
});

test('anteprima di nuovo sulle stesse sedi: nomina il progetto che esiste gia\'', async () => {
  const r = await importa();
  assert.deepEqual(r.body.existingProjects.map((p) => p.name), ['Ufficio']);
});

test('un\'altra sede, un progetto fatto a mano o senza origine: nessun avviso', async () => {
  fs.writeFileSync(path.join(PROJECTS, '90.json'), JSON.stringify({ id: 90, name: 'A mano', state: { nodes: [], links: [] } }));
  site = { id: 41, name: 'Filiale' };
  const r = await importa();
  assert.deepEqual(r.body.existingProjects, []);
  site = { id: 40, name: 'HQ' };
  const ancora = await importa();
  assert.deepEqual(ancora.body.existingProjects.map((p) => p.name), ['Ufficio'], 'il progetto a mano non e\' contato');
});

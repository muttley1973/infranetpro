'use strict';
// La rotta dei backup degli apparati: chi è dentro legge le osservazioni, solo l'amministratore fa leggere gli strumenti.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-dbr-'));
process.env.INFRANET_BACKUP_RUNS_FILE = path.join(dir, 'runs.json');
process.env.INFRANET_PROJECTS_DIR = path.join(dir, 'projects');
process.env.INFRANET_USERS_FILE = path.join(dir, 'users.json');
process.env.INFRANET_API_TOKENS_FILE = path.join(dir, 'tokens.json');
process.env.SESSION_SECRET = 'test';
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR);
const express = require('express');
const providers = require('../server/device-backup-providers');
const store = require('../server/device-backup-store');
const router = require('../server/routes/device-backup');
test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* temp */ } });

function serve(session) {
  const app = express();
  app.use((req, _res, next) => { req.session = session; next(); });
  app.use(router);
  return new Promise((res) => { const s = app.listen(0, '127.0.0.1', () => res({ s, port: s.address().port })); });
}
const call = (port, method, p) => new Promise((res, rej) => {
  const r = http.request({ host: '127.0.0.1', port, method, path: p }, (x) => { let b = ''; x.on('data', (c) => { b += c; }); x.on('end', () => res({ status: x.statusCode, body: b ? JSON.parse(b) : null })); });
  r.on('error', rej); r.end();
});

test('le osservazioni di un progetto, con le fonti registrate (mai funzioni né configurazione)', async () => {
  providers._reset();
  providers.register({ id: 'semaphore', label: 'S', tier: 'free', methods: ['ansible'], capabilities: { observe: true }, observe: async () => [] });
  store.record([{ projectId: 1, nodeId: 'sw', source: 'semaphore', status: 'success', at: '2026-12-22T09:00:00Z' }]);
  const { s, port } = await serve({ user: { id: 1, role: 'viewer' } });
  try {
    const r = await call(port, 'GET', '/api/device-backup/observations?project=1');
    assert.equal(r.status, 200);
    assert.equal(r.body.observations.sw.semaphore.status, 'success');
    assert.deepEqual(r.body.providers, [{ id: 'semaphore', label: 'S', tier: 'free', methods: ['ansible'], capabilities: { observe: true }, configured: false }]);
    assert.equal((await call(port, 'GET', '/api/device-backup/observations?project=2')).body.observations && Object.keys((await call(port, 'GET', '/api/device-backup/observations?project=2')).body.observations).length, 0);
    for (const bad of ['', '?project=', '?project=abc', '?project=-1', '?project=../x', '?project=0']) assert.equal((await call(port, 'GET', '/api/device-backup/observations' + bad)).status, 400, bad);
  } finally { s.close(); }
});

test('far leggere gli strumenti è dell\'amministratore', async () => {
  const viewer = await serve({ user: { id: 2, role: 'viewer' } });
  try { assert.equal((await call(viewer.port, 'POST', '/api/device-backup/sync')).status, 403); } finally { viewer.s.close(); }
  const tech = await serve({ user: { id: 3, role: 'technician' } });
  try { assert.equal((await call(tech.port, 'POST', '/api/device-backup/sync')).status, 403); } finally { tech.s.close(); }
  const anon = await serve(undefined);
  try { assert.equal((await call(anon.port, 'POST', '/api/device-backup/sync')).status, 403); } finally { anon.s.close(); }
  const admin = await serve({ user: { id: 1, role: 'admin' } });
  try {
    const r = await call(admin.port, 'POST', '/api/device-backup/sync');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.results.map((x) => x.id), ['semaphore']);
  } finally { admin.s.close(); }
});

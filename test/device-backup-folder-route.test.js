'use strict';
// Le rotte della cartella dei backup degli apparati (Impostazioni › Backup): solo l'amministratore; «Prova» legge la cartella del modulo SENZA salvarla;
// il salvataggio cambia la fonte e dimentica quel che diceva la cartella di prima.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-dbfr-'));
process.env.INFRANET_SETTINGS_FILE = path.join(TMP, 'settings.json');
process.env.INFRANET_SETTINGS_LOG_FILE = path.join(TMP, 'settings-log.json');
process.env.INFRANET_PROJECTS_DIR = path.join(TMP, 'projects');
process.env.INFRANET_BACKUP_RUNS_FILE = path.join(TMP, 'runs.json');
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR, { recursive: true });
fs.writeFileSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'), JSON.stringify({ id: 1, name: 'P', state: { nodes: [
  { id: 'a', name: 'SW-A', type: 'switch' }, { id: 'b', name: 'SW-B', type: 'switch' }, { id: 'c', name: 'SW-C', type: 'router' }, { id: 's', name: 'SRV', type: 'server' }] } }));

const express = require('express');
const providers = require('../server/device-backup-providers');
const setup = require('../server/device-backup-setup');
const sync = require('../server/device-backup-sync');
const dstore = require('../server/device-backup-store');
let server, base, role = 'admin';

before(async () => {
  providers._reset(); setup._reset(); setup.init();
  const app = express();
  app.use((req, _res, next) => { req.session = { user: { id: 1, username: 'amministra', role } }; next(); });
  app.use(require('../server/routes/settings'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { try { server.close(); } catch (_) { /* gia' chiuso */ } try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) { /* temp */ } });

const j = (method, url, body) => fetch(base + url, { method, headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));
const folder = path.join(TMP, 'backup-rete');
const put = (name, content, daysAgo) => { const f = path.join(folder, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); const t = new Date(Date.now() - daysAgo * 86400000); fs.utimesSync(f, t, t); };
fs.mkdirSync(folder);

test('chi non e\' amministratore non salva e non prova', async () => {
  role = 'viewer';
  try {
    for (const [m, u, b] of [['PUT', '/api/settings/device-backup/folder', { path: folder }], ['POST', '/api/settings/device-backup/folder/test', { path: folder }]]) {
      const r = await j(m, u, b); assert.ok(r.status === 403 || r.status === 401, m + ' ' + r.status);
    }
  } finally { role = 'admin'; }
  assert.equal(fs.existsSync(process.env.INFRANET_SETTINGS_FILE), false);
});

test('«Prova» legge la cartella scritta nel modulo e NON la salva', async () => {
  put('sw-a_2026-12-21.cfg', 'x', 1); put('sw-b.cfg', 'x', 3); put('note.txt', 'x', 0);
  const r = await j('POST', '/api/settings/device-backup/folder/test', { path: folder });
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.ok, r.body.files, r.body.devices, r.body.recognized], [true, 3, 3, 2], 'tre apparati di rete (il server non conta), due riconosciuti');
  assert.equal((await j('GET', '/api/settings')).body.settings.deviceBackup.folder.path, '', 'non salvata');
});

test('«Prova» con un percorso sbagliato: un codice, mai il percorso', async () => {
  for (const [p, code] of [['relativa', 'path'], [path.join(TMP, 'non-esiste'), 'missing'], [path.join(folder, 'note.txt'), 'not-a-folder']]) {
    const r = await j('POST', '/api/settings/device-backup/folder/test', { path: p });
    assert.deepEqual(r.body, { ok: false, code }, p);
  }
  assert.deepEqual((await j('POST', '/api/settings/device-backup/folder/test', {})).body, { ok: false, code: 'path' }, 'niente scritto e niente salvato');
});

test('salvare: il percorso vale, la prossima lettura e\' subito; togliere: la fonte dimentica', async () => {
  assert.equal((await j('PUT', '/api/settings/device-backup/folder', { path: 'relativa' })).status, 400);
  assert.equal((await j('PUT', '/api/settings/device-backup/folder', { path: path.join(TMP, 'nulla') })).body.error, 'pathMissing');
  const ok = await j('PUT', '/api/settings/device-backup/folder', { path: folder });
  assert.equal(ok.body.settings.folder.path, folder);
  const r = await sync.syncAll(Date.now());
  const f = r.results.find((x) => x.id === 'folder');
  assert.deepEqual([f.devices, f.recorded], [3, 2]);
  assert.deepEqual(Object.keys(dstore.readProject(1)).sort(), ['a', 'b']);
  const off = await j('PUT', '/api/settings/device-backup/folder', { path: '' });
  assert.equal(off.body.settings.folder.path, '');
  assert.deepEqual(dstore.readProject(1), {}, 'quel che diceva la cartella non vale piu\'');
});

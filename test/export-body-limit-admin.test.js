'use strict';
// Il corpo dell'esportazione PDF DOPO l'accesso da amministratore (login spento, solo loopback): 25 MB passano, 70 MB no, e le altre rotte restano a 20 MB.
// Vedi test/export-body-limit.test.js per la parte «senza accesso».
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-exportlimit2-'));
const dir = (n) => { const p = path.join(TMP, n); fs.mkdirSync(p, { recursive: true }); return p; };
process.env.INFRANET_PROJECTS_DIR = dir('projects');
process.env.INFRANET_SKINS_DIR = dir('skins');
process.env.INFRANET_ORG_FILE = path.join(TMP, 'organization.json');
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_API_TOKENS_FILE = path.join(TMP, 'api-tokens.json');
process.env.INFRANET_AI_CONFIG_FILE = path.join(TMP, 'ai.json');
process.env.INFRANET_DCIM_CONFIG_FILE = path.join(TMP, 'dcim.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.SESSION_SECRET = 'test';
process.env.INFRANET_DEV_NO_AUTH = '1';

const { app } = require('../server.js');
let server, base;
before(async () => { await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { try { server.close(); } catch (_) { /* gia' chiuso */ } fs.rmSync(TMP, { recursive: true, force: true }); delete process.env.INFRANET_DEV_NO_AUTH; });
const log = console.log, warn = console.warn;
before(() => { console.log = () => {}; console.warn = () => {}; });
after(() => { console.log = log; console.warn = warn; });

const grosso = (mb) => JSON.stringify({ projectName: 'x', svg: '<svg viewBox="0 0 10 10"/>', reportData: {}, reportOptions: {}, pad: 'a'.repeat(mb * 1024 * 1024) });
const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body });

test('l\'esportazione PDF accetta un corpo di 25 MB (prima: 413 oltre i 20)', async () => {
  const r = await post('/api/export-pdf', grosso(25));
  assert.notEqual(r.status, 413, 'il corpo non e\' troppo grande per lei');
});

test('...ma non uno di 70 MB: ha un tetto', async () => {
  assert.equal((await post('/api/export-pdf', grosso(70))).status, 413);
});

test('le altre rotte restano a 20 MB', async () => {
  assert.equal((await post('/api/projects', JSON.stringify({ name: 'x', pad: 'a'.repeat(22 * 1024 * 1024) }))).status, 413);
});

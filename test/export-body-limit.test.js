'use strict';
// ============================================================
// Il corpo dell'esportazione PDF: oltre i 20 MB degli altri, ma letto solo da un amministratore
// ============================================================
// Il corpo JSON era di 20 MB per OGNI rotta. L'esportazione PDF porta gli SVG di ogni rack (fronte e retro) e un progetto con circa 90 rack pieni lo supera:
// il dossier cadeva con un 413. Il tetto sale a 64 MB (INFRANET_EXPORT_MAX_MB) per quella rotta SOLTANTO, e il corpo si legge dopo l'accesso da amministratore:
// una richiesta anonima non ne fa leggere nemmeno uno.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-exportlimit-'));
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
delete process.env.INFRANET_DEV_NO_AUTH;

const { app } = require('../server.js');
let server, base;
before(async () => { await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); }); base = `http://127.0.0.1:${server.address().port}`; });
after(() => { try { server.close(); } catch (_) { /* gia' chiuso */ } fs.rmSync(TMP, { recursive: true, force: true }); });
const log = console.log, warn = console.warn;
before(() => { console.log = () => {}; console.warn = () => {}; });
after(() => { console.log = log; console.warn = warn; });

const grosso = (mb) => JSON.stringify({ projectName: 'x', pad: 'a'.repeat(mb * 1024 * 1024) });
const post = (p, body) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body });

test('senza accesso, un corpo enorme all\'esportazione e\' un 401 — e un altro enorme su una rotta qualsiasi, il solito rifiuto', async () => {
  const a = await post('/api/export-pdf', grosso(30));
  assert.equal(a.status, 401, 'l\'accesso viene PRIMA: nessun corpo letto per chi non e\' entrato');
  const b = await post('/api/projects', grosso(25));
  assert.ok(b.status === 413 || b.status === 401, 'status ' + b.status);
});

test('il tetto del corpo e\' dichiarato nella rotta e il parser generale la lascia a lei', () => {
  const route = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'export.js'), 'utf8');
  assert.match(route, /EXPORT_BODY_LIMIT = Math\.max\(8, Math\.min\(parseInt\(process\.env\.INFRANET_EXPORT_MAX_MB, 10\) \|\| 64, 256\)\) \+ 'mb'/);
  assert.match(route, /router\.post\('\/api\/export-pdf', auth\.requireCap\('export\.pdf'\), express\.json\(\{ limit: EXPORT_BODY_LIMIT \}\)/);
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(srv, /req\.path === '\/api\/export-pdf' \? next\(\) : jsonBody\(req, res, next\)/);
});

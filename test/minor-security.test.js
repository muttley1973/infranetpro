'use strict';
// I difetti minori di sicurezza del collaudo 2.20.0: formule nei CSV, l'indirizzo di NetBox visibile a tutti, il progetto importato da un
// tecnico che non gli veniva assegnato (quindi non poteva salvarlo).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-minsec-'));
process.env.INFRANET_DCIM_CONFIG_FILE = path.join(TMP, 'dcim-config.json');
process.env.INFRANET_PROJECTS_DIR = path.join(TMP, 'projects');
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_DEVICE_TYPES = path.join(TMP, 'no-catalog.json');
process.env.INFRANET_SETTINGS_FILE = path.join(TMP, 'settings.json');
delete process.env.INFRANET_DCIM_URL; delete process.env.INFRANET_DCIM_TOKEN;
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR, { recursive: true });
fs.writeFileSync(process.env.INFRANET_USERS_FILE, JSON.stringify([{ id: 2, username: 'tecno', passwordHash: 'x', role: 'technician', createdAt: 'x', editProjects: [] }]));

const express = require('express');
const { csvSafe } = require('../lib/csv-safe.js');
const { auditToCsv } = require('../lib/audit-log.js');

test('CSV: un testo che comincia come una formula non lo e\'; i numeri restano numeri', () => {
  for (const bad of ['=cmd|calc', '+SUM(A1)', '-2+3', '@x', '\t=1']) assert.equal(csvSafe(bad), "'" + bad);
  for (const ok of ['SW-CORE', '10.0.0.1', '-5', '+3.2', '-> SRV-01 · PSU 1', '', null]) assert.equal(csvSafe(ok), String(ok == null ? '' : ok));
  assert.match(auditToCsv([{ ts: '2026-12-19T10:00:00.000Z', user: '=evil', action: 'x', target: 't', summary: 's' }]), /'=evil/);
});

let nb, server, base, role = 'admin';
before(async () => {
  nb = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (p === '/api/status/') return res.end(JSON.stringify({ 'netbox-version': '4.1.3' }));
    const rows = {
      '/api/dcim/sites/': [{ id: 40, name: 'HQ', device_count: 1 }], '/api/dcim/device-roles/': [{ id: 20, name: 'Switch', slug: 'switch', device_count: 1 }],
      '/api/dcim/devices/': [{ id: 100, name: 'SW-1', site: { id: 40, name: 'HQ' }, device_type: { id: 10 }, role: { id: 20 } }],
      '/api/dcim/device-types/': [{ id: 10, manufacturer: { id: 1, name: 'X' }, model: 'SW', u_height: 1 }],
    }[p] || [];
    return res.end(JSON.stringify({ count: rows.length, next: null, results: rows }));
  });
  await new Promise((r) => nb.listen(0, '127.0.0.1', r));
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: role === 'admin' ? { id: 1, username: 'admin', role } : { id: 2, username: 'tecno', role: 'technician', editProjects: [1] } }; next(); });
  app.use(require('../server/routes/integrations'));
  await new Promise((r) => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
  const put = await fetch(`${base}/api/integrations/dcim/config`, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: `http://127.0.0.1:${nb.address().port}/`, token: 'SEG-RE-TO', verifyTls: false }) });
  assert.equal(put.status, 200);
});
after(() => { if (server) server.close(); if (nb) nb.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('l\'indirizzo di NetBox lo riceve solo l\'amministratore', async () => {
  role = 'admin';
  assert.match((await (await fetch(`${base}/api/integrations/dcim/config`)).json()).url, /127\.0\.0\.1/);
  role = 'technician';
  const c = await (await fetch(`${base}/api/integrations/dcim/config`)).json();
  assert.equal(c.url, '');
  assert.equal(c.urlSet, true, 'si sa che e\' configurato, non dove');
});

test('il progetto importato da un tecnico gli viene assegnato (altrimenti non puo\' salvarlo)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'integrations.js'), 'utf8');
  assert.match(src, /await saveProject\(nuovo, name, state, now, now\);\s+const u = req\.session && req\.session\.user;\s+auth\.assignProject\(u, nuovo\);/);
});

// Un CSV nuovo nasce senza difesa: chi costruisce le righe (join per ; o ,) e le scarica come text/csv deve passare da csvSafe.
test('ogni modulo che scrive un CSV passa le celle da csvSafe', () => {
  const fs = require('node:fs'), path = require('node:path');
  const root = path.join(__dirname, '..');
  const files = ['export.js', ...fs.readdirSync(path.join(root, 'src')).filter((f) => f.endsWith('.js')).map((f) => 'src/' + f)];
  const scrive = files.filter((f) => {
    const s = fs.readFileSync(path.join(root, f), 'utf8');
    return /text\/csv/.test(s) && /\.join\(['"][;,]['"]\)/.test(s);
  });
  assert.ok(scrive.length >= 5, 'il riconoscimento vede i moduli che scrivono CSV');
  assert.deepEqual(scrive.filter((f) => !/csvSafe\(/.test(fs.readFileSync(path.join(root, f), 'utf8'))), []);
});

'use strict';
// Lo strumento che controlla un Semaphore VERO (tools/semaphore-check.js), provato contro il Semaphore FINTO: il rapporto dice cio' che l'API risponde,
// e NON contiene mai il token, l'indirizzo o il testo dei lavori. La suite non parla con nessun Semaphore vero.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { startFakeSemaphore } = require('./fixtures/fake-semaphore');

const SCRIPT = path.join(__dirname, '..', 'tools', 'semaphore-check.js');
const TOKEN = 'tok-controllo-segretissimo';
function run(args, env, stdin) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [SCRIPT, ...args], { env: { ...process.env, SEMAPHORE_CHECK_POLL_MS: '60', ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => resolve({ code, out }));
    p.stdin.end(stdin || '');
  });
}

test('solo letture: il rapporto dice stati, campi e tempi visti, senza il token e senza l\'indirizzo', async () => {
  const fake = await startFakeSemaphore({ token: TOKEN, tasks: [
    { id: 1, template_id: 4, status: 'success', limit: 'sw-a', created: '2026-12-21T03:00:00Z', start: '2026-12-21T03:00:01Z', end: '2026-12-21T03:00:09Z', message: 'testo segretissimo del lavoro' },
    { id: 2, template_id: 4, status: 'strano', limit: 'sw-b', created: '2026-12-21T04:00:00Z' },
    { id: 3, template_id: 4, status: 'error', limit: '', end: '2026-12-21T05:00:00Z' },
  ] });
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-chk-')), 'r.json');
  try {
    const r = await run([`--out=${out}`], { SEMAPHORE_URL: fake.url, SEMAPHORE_TOKEN: TOKEN, SEMAPHORE_PROJECT: '1', SEMAPHORE_TEMPLATE: '4' });
    assert.equal(r.code, 0, r.out);
    const text = fs.readFileSync(out, 'utf8'); const rep = JSON.parse(text);
    assert.ok(!r.out.includes(TOKEN) && !text.includes(TOKEN), 'mai il token');
    assert.ok(!text.includes(fake.url) && !text.includes('127.0.0.1'), 'mai l\'indirizzo');
    assert.ok(!text.includes('segretissimo'), 'mai il testo dei lavori');
    assert.equal(rep.semaphoreVersion, 'v2.18.29');
    assert.deepEqual(rep.tasks.statuses, { success: 1, strano: 1, error: 1 });
    assert.deepEqual(rep.tasks.timeFields, { created: 2, start: 1, end: 2 });
    assert.equal(rep.tasks.limits.empty, 1);
    assert.ok(rep.tasks.keys.includes('template_id'));
    assert.match(rep.notes.join(' '), /strano/, 'segnala lo stato che il lettore non conosce');
    assert.deepEqual(rep.projects, [{ id: 1, name: 'Rete' }, { id: 2, name: 'Altro' }]);
    assert.ok(rep.steps.find((s) => s.name.startsWith('GET /api/user (')).outcome === 'ok');
    assert.equal(fake.launched.length, 0, 'senza opzioni non lancia niente');
    assert.ok(fake.requests.every((q) => q.method === 'GET'), 'solo letture');
  } finally { await fake.close(); }
});

test('--run-backup lancia UN lavoro e lo segue; --dry-restore lo lancia a secco; con --folder dice se il file compare', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-chk-f-'));
  fs.writeFileSync(path.join(folder, 'sw-a_2026-12-20.cfg'), 'x');
  const fake = await startFakeSemaphore({ token: TOKEN, templates: { 1: [{ id: 4, name: 'Backup', app: 'ansible' }, { id: 6, name: 'Ripristino', app: 'ansible' }] } });
  fake.onLaunch = (task, j) => setTimeout(() => { task.status = 'success'; task.start = new Date().toISOString(); task.end = new Date().toISOString(); if (task.template_id === 4) fs.writeFileSync(path.join(folder, j.limit + '_2026-12-22_' + task.id + '.cfg'), 'nuovo'); }, 120);
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-chk-')), 'r.json');
  try {
    const r = await run([`--out=${out}`, '--run-backup=sw-a', '--dry-restore=sw-a:sw-a_2026-12-20.cfg', `--folder=${folder}`], { SEMAPHORE_URL: fake.url, SEMAPHORE_TOKEN: TOKEN, SEMAPHORE_PROJECT: '1', SEMAPHORE_TEMPLATE: '4', SEMAPHORE_RESTORE_TEMPLATE: '6' });
    assert.equal(r.code, 0, r.out);
    const rep = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.deepEqual(fake.launched.map((x) => [x.template_id, x.limit, !!x.dry_run]), [[4, 'sw-a', false], [6, 'sw-a', true]], 'solo cio\' che e\' stato chiesto, e il ripristino solo a secco');
    assert.equal(JSON.parse(fake.launched[1].environment).backup_file, 'sw-a_2026-12-20.cfg');
    assert.equal(rep.run.final.status, 'success'); assert.equal(rep.run.final.hasEnd, true);
    assert.ok(rep.run.rawStatuses.length >= 1 && rep.run.taskKeys.includes('status'));
    assert.equal(rep.run.folder.newFiles, 1, 'il file nuovo compare nella cartella');
    assert.equal(rep.dryRestore.final.mapped, 'success');
    assert.ok(!fs.readFileSync(out, 'utf8').includes(TOKEN));
  } finally { await fake.close(); fs.rmSync(folder, { recursive: true, force: true }); }
});

test('senza ambiente chiede indirizzo e token (da un file, riga per riga); con un token sbagliato si ferma senza scrivere il token', async () => {
  const fake = await startFakeSemaphore({ token: TOKEN });
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-chk-')), 'r.json');
  try {
    const bad = await run([`--out=${out}`], {}, `${fake.url}\ntoken-sbagliato\n`);
    assert.equal(bad.code, 0, bad.out);
    const rep = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.match(JSON.stringify(rep.steps), /unauthorized/);
    assert.ok(!bad.out.includes('token-sbagliato') && !JSON.stringify(rep).includes('token-sbagliato'));
    const good = await run([`--out=${out}`], {}, `${fake.url}\n${TOKEN}\n1\n1\n`);
    assert.equal(good.code, 0, good.out);
    assert.equal(JSON.parse(fs.readFileSync(out, 'utf8')).project, 1);
  } finally { await fake.close(); }
});

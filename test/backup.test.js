'use strict';
// Backup e ripristino: il file (cifrato o no), le parti, le credenziali, il ripristino senza uscire dalle cartelle.
// Tutto su cartelle TEMPORANEE: gli archivi si puntano con le stesse variabili d'ambiente del server, PRIMA del require.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-bk-'));
const P = (n) => path.join(T, n);
process.env.INFRANET_PROJECTS_DIR = P('projects');
process.env.INFRANET_SKINS_DIR = P('skins');
process.env.INFRANET_USERS_FILE = P('users.json');
process.env.INFRANET_API_TOKENS_FILE = P('api-tokens.json');
process.env.INFRANET_AI_CONFIG_FILE = P('ai-config.json');
process.env.INFRANET_DCIM_CONFIG_FILE = P('dcim-config.json');
process.env.INFRANET_SETTINGS_FILE = P('settings.json');
process.env.INFRANET_ORG_FILE = P('organization.json');
process.env.INFRANET_TAGS_FILE = P('tags.json');
process.env.INFRANET_CATALOGS_DIR = P('catalogs');
process.env.INFRANET_BACKUP_DIR = P('backups');
process.env.SESSION_SECRET = 'test-secret';

const fmt = require('../server/backup-format');
const backup = require('../server/backup');

const write = (rel, text) => { const f = P(rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const read = (rel) => fs.readFileSync(P(rel), 'utf8');
function seed() {
  fs.rmSync(T, { recursive: true, force: true });
  write('projects/1.json', JSON.stringify({ id: 1, name: 'Sede', state: { nodes: [{ id: 'a', integration: { community: 'SEGRETO' } }] } }));
  write('projects/2.json', JSON.stringify({ id: 2, name: 'Casa', state: { nodes: [] } }));
  write('projects/1.json.bak', 'vecchio');
  write('projects/history/1/timeline.jsonl', '{"a":1}\n');
  write('projects/history/2/timeline.jsonl', '{"a":2}\n');
  write('projects/assets/foto.png', 'PNG');
  write('tags.json', JSON.stringify([{ id: 't1', name: 'Critico' }]));
  write('organization.json', JSON.stringify({ company: 'ACME' }));
  write('settings.json', JSON.stringify({ mail: { password: 'PWD-POSTA' } }));
  write('users.json', JSON.stringify([{ id: 1, username: 'admin' }]));
  write('api-tokens.json', '[]');
  write('skins/index.json', '[]');
  write('catalogs/oui.json', '{}');
}

test('il file: senza password si legge, con password solo con quella giusta', async () => {
  const entries = [{ name: 'organization/organization.json', data: Buffer.from('{"x":1}') }];
  const plain = await fmt.seal({ entries, meta: { app: '2.20.0' } });
  assert.equal((await fmt.open(plain)).entries[0].data.toString(), '{"x":1}');
  const enc = await fmt.seal({ entries, meta: { app: '2.20.0' }, password: 'una password lunga' });
  assert.equal(enc.includes(Buffer.from('"x":1')), false, 'cifrato: il contenuto non si legge');
  await assert.rejects(fmt.open(enc), (e) => e.code === 'need-password');
  await assert.rejects(fmt.open(enc, 'sbagliata sbagliata'), (e) => e.code === 'bad-password');
  assert.equal((await fmt.open(enc, 'una password lunga')).entries.length, 1);
});

test('il file: un byte cambiato, un file troncato o non nostro si rifiutano', async () => {
  const entries = [{ name: 'organization/organization.json', data: Buffer.from('{"x":1}') }];
  const plain = await fmt.seal({ entries, meta: {} });
  const bad = Buffer.from(plain); bad[bad.length - 5] ^= 0xff;
  await assert.rejects(fmt.open(bad), (e) => e.code === 'corrupt');
  await assert.rejects(fmt.open(plain.subarray(0, plain.length - 9)), (e) => e.code === 'corrupt');
  await assert.rejects(fmt.open(Buffer.from('PK\x03\x04 non sono io')), (e) => e.code === 'not-backup');
  const enc = await fmt.seal({ entries, meta: { app: '2.20.0' }, password: 'una password lunga' });
  const head = Buffer.from(enc); head[20] ^= 0x01;   // l'intestazione e' dato autenticato
  await assert.rejects(fmt.open(head, 'una password lunga'));
  await assert.rejects(fmt.seal({ entries, meta: {}, password: 'corta' }), (e) => e.code === 'weak-password');
});

test('scarico: le parti con credenziali vogliono la password, o si scarica senza credenziali', async () => {
  seed();
  await assert.rejects(backup.create({ parts: ['projects'] }), (e) => e.code === 'need-password');
  await assert.rejects(backup.create({ parts: [] }), (e) => e.code === 'no-parts');
  await assert.rejects(backup.create({ parts: ['settings'], noCredentials: true }), (e) => e.code === 'credentials-part');
  const org = await backup.create({ parts: ['organization', 'library'] });          // niente segreti: anche senza password
  assert.deepEqual(Object.keys(org.meta.parts).sort(), ['library', 'organization']);
  assert.equal(org.meta.credentials, false);
});

test('senza credenziali: la community SNMP dei progetti non esce, il resto si', async () => {
  seed();
  const r = await backup.create({ parts: ['projects'], noCredentials: true });
  const { entries } = await fmt.open(r.buffer);
  const p1 = JSON.parse(entries.find((e) => e.name === 'projects/1.json').data.toString());
  assert.equal(p1.state.nodes[0].integration.community, '');
  assert.equal(p1.name, 'Sede');
  assert.equal(r.meta.credentialsRemoved, true);
  assert.equal(r.buffer.includes(Buffer.from('SEGRETO')), false);
});

test('cosa entra: niente copie .bak, niente .session-secret; i progetti scelti portano il loro storico', async () => {
  seed();
  const all = await backup.create({ parts: ['projects'], password: 'una password lunga' });
  const names = (await fmt.open(all.buffer, 'una password lunga')).entries.map((e) => e.name).sort();
  assert.deepEqual(names, ['projects/1.json', 'projects/2.json', 'projects/assets/foto.png', 'projects/history/1/timeline.jsonl', 'projects/history/2/timeline.jsonl', 'tags/tags.json']);
  const one = await backup.create({ parts: ['projects'], projectIds: [2], password: 'una password lunga' });
  const n1 = (await fmt.open(one.buffer, 'una password lunga')).entries.map((e) => e.name).sort();
  assert.deepEqual(n1, ['projects/2.json', 'projects/assets/foto.png', 'projects/history/2/timeline.jsonl', 'tags/tags.json']);
  const every = await backup.create({ parts: ['settings', 'access', 'organization', 'library'], password: 'una password lunga' });
  const n2 = (await fmt.open(every.buffer, 'una password lunga')).entries.map((e) => e.name);
  assert.equal(n2.some((n) => /session-secret/.test(n)), false);
  assert.ok(n2.includes('users/users.json') && n2.includes('settings/settings.json') && n2.includes('catalogs/oui.json'));
});

test('anteprima: dice cosa c\'e\', che nomi hanno i progetti e quanti file ne sovrascriverebbe; non scrive', async () => {
  seed();
  const r = await backup.create({ parts: ['projects', 'organization'], password: 'una password lunga' });
  write('projects/2.json', JSON.stringify({ id: 2, name: 'Casa (cambiata)' }));
  fs.rmSync(P('projects/1.json'));
  const before = read('projects/2.json');
  const info = await backup.inspect(r.buffer, 'una password lunga');
  assert.deepEqual(info.projects, [{ id: 1, name: 'Sede', exists: false }, { id: 2, name: 'Casa', exists: true }]);
  assert.equal(info.parts.organization.overwrites, 1);
  assert.equal(read('projects/2.json'), before, 'l\'anteprima non scrive');
  assert.equal(fs.existsSync(P('backups')), false);
});

test('ripristino: riscrive le parti scelte, mette da parte lo stato di prima, non cancella e non tocca il resto', async () => {
  seed();
  const r = await backup.create({ parts: ['projects', 'organization'], password: 'una password lunga' });
  write('organization.json', '{"company":"CAMBIATA"}');
  write('projects/2.json', JSON.stringify({ id: 2, name: 'Casa (cambiata)' }));
  write('projects/3.json', JSON.stringify({ id: 3, name: 'Nuovo' }));
  write('users.json', '[{"id":9}]');
  const out = await backup.restore(r.buffer, 'una password lunga', { parts: ['organization', 'projects'] });
  assert.equal(read('organization.json'), '{"company":"ACME"}');
  assert.equal(JSON.parse(read('projects/2.json')).name, 'Casa');
  assert.ok(fs.existsSync(P('projects/3.json')), 'cio\' che il backup non ha non si cancella');
  assert.equal(read('users.json'), '[{"id":9}]', 'una parte non scelta non si tocca');
  assert.ok(out.autoCopy && fs.existsSync(P('backups/' + out.autoCopy)));
  const was = await fmt.open(fs.readFileSync(P('backups/' + out.autoCopy)));
  assert.equal(JSON.parse(was.entries.find((e) => e.name === 'organization/organization.json').data.toString()).company, 'CAMBIATA');
  assert.equal(fs.existsSync(P('projects/2.json.tmp-restore-' + process.pid)), false);
});

test('ripristino di UN progetto: gli altri e la lista dei tag restano come sono', async () => {
  seed();
  const r = await backup.create({ parts: ['projects'], password: 'una password lunga' });
  write('projects/1.json', '{"id":1,"name":"Sede (cambiata)"}');
  write('projects/2.json', '{"id":2,"name":"Casa (cambiata)"}');
  write('tags.json', '[{"id":"nuovo","name":"Nuovo"}]');
  await backup.restore(r.buffer, 'una password lunga', { parts: ['projects'], projectIds: [1] });
  assert.equal(JSON.parse(read('projects/1.json')).name, 'Sede');
  assert.equal(JSON.parse(read('projects/2.json')).name, 'Casa (cambiata)');
  assert.equal(JSON.parse(read('tags.json'))[0].id, 'nuovo');
  assert.equal(fs.readFileSync(P('projects/history/2/timeline.jsonl'), 'utf8'), '{"a":2}\n');
  await backup.restore(r.buffer, 'una password lunga', { parts: ['projects'] });        // tutti: anche i tag tornano
  assert.equal(JSON.parse(read('tags.json'))[0].id, 't1');
});

test('ripristino: una voce che esce dalla sua cartella blocca TUTTO prima di scrivere', async () => {
  seed();
  for (const name of ['projects/../../evil.txt', 'projects/..\\x', 'projects//x', 'nonesiste/x', 'projects/C:/x', 'users/altro.json', 'projects/']) {
    const buf = await fmt.seal({ entries: [{ name: 'organization/organization.json', data: Buffer.from('{"company":"X"}') }, { name, data: Buffer.from('x') }], meta: { app: '2.20.0' } });
    write('organization.json', '{"company":"PRIMA"}');
    await assert.rejects(backup.restore(buf, '', { parts: ['organization', 'projects', 'access'] }), (e) => e.code === 'corrupt', name);
    assert.equal(read('organization.json'), '{"company":"PRIMA"}', 'non ha scritto niente: ' + name);
    assert.equal(fs.existsSync(path.join(T, '..', 'evil.txt')), false);
  }
});

test('ripristino: file di una versione piu\' nuova rifiutato; ripristino di niente rifiutato', async () => {
  seed();
  const buf = await fmt.seal({ entries: [{ name: 'organization/organization.json', data: Buffer.from('{}') }], meta: { app: '99.0.0' } });
  await assert.rejects(backup.inspect(buf, ''), (e) => e.code === 'too-new');
  await assert.rejects(backup.restore(buf, '', { parts: ['organization'] }), (e) => e.code === 'too-new');
  const ok = await backup.create({ parts: ['organization'] });
  await assert.rejects(backup.restore(ok.buffer, '', { parts: ['library'] }), (e) => e.code === 'nothing');
});

test('copie messe da parte: se ne tengono le ultime 5', async () => {
  seed();
  const r = await backup.create({ parts: ['organization'] });
  fs.mkdirSync(P('backups'), { recursive: true });
  for (let i = 1; i <= 7; i++) fs.writeFileSync(P('backups/before-restore-2020010' + i + '-000000.infranetbak'), 'x');
  await backup.restore(r.buffer, '', { parts: ['organization'] });
  const left = fs.readdirSync(P('backups'));
  assert.equal(left.length, backup.KEEP_AUTO);
  assert.ok(!left.includes('before-restore-20200101-000000.infranetbak'), 'le piu\' vecchie vanno');
});

test.after(() => { try { fs.rmSync(T, { recursive: true, force: true }); } catch (_) { /* temp */ } });

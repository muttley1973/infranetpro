'use strict';
// ============================================================
// I PERMESSI DI BASE DEL PROGETTO (Impostazioni › Permessi): creare, copiare, eliminare, salvare, inventario; Storia, rete, uscita, sedi
// ============================================================
// Il «tecnico di fiducia»: l'amministratore accende al tecnico una voce e lui la fa — ma le CREDENZIALI SNMP restano al loro posto:
//   ① il registro ha le voci nuove, di default chiuse (tranne l'inventario del tecnico) e il visualizzatore ha le caselle bloccate;
//   ② le voci senza progetto (creare, rete, uscita, sedi) bastano, per il tecnico, con un progetto assegnato;
//   ③ salvare per intero: il tecnico cambia tutto tranne le credenziali (quelle del documento tornano, anche se la pagina ne manda altre);
//   ④ creare e copiare: chi lo fa ne diventa assegnato, la risposta non porta credenziali, la copia le tiene sul server;
//   ⑤ ogni rotta passa dal cancello: di default 403, con la voce accesa passa, e senza progetto assegnato no.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const bcrypt = require('bcryptjs');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-permproj-'));
const UF = path.join(TMP, 'users.json');
process.env.INFRANET_USERS_FILE = UF;
process.env.INFRANET_PROJECTS_DIR = path.join(TMP, 'projects');
process.env.INFRANET_SETTINGS_FILE = path.join(TMP, 'settings.json');
process.env.SESSION_SECRET = 'fixed-test-secret';
delete process.env.INFRANET_DEV_NO_AUTH;
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR, { recursive: true });
const H = (p) => bcrypt.hashSync(p, 4);
fs.writeFileSync(UF, JSON.stringify([
  { id: 1, username: 'admin', passwordHash: H('adminpw'), role: 'admin', createdAt: 'x' },
  { id: 2, username: 'tecno', passwordHash: H('tecnopw'), role: 'technician', createdAt: 'x', editProjects: [1] },
  { id: 3, username: 'viewer', passwordHash: H('viewerpw'), role: 'viewer', createdAt: 'x' },
  { id: 4, username: 'solo', passwordHash: H('solopw'), role: 'technician', createdAt: 'x', editProjects: [] },
]));

const express = require('express');
const perm = require('../lib/permissions.js');
const ov = require('../lib/permissions-overrides.js');
const { keepSecrets } = require('../server/secret-keep');
const auth = require('../auth.js');
const { saveProject, loadProject } = require('../server/projects-store');

const SECRET = 'COMMUNITY-SEGRETA';
const baseState = () => ({
  racks: [], links: [], ports: {}, idSeq: 5,
  nodes: [{ id: 'n1', type: 'switch', name: 'SW-1', ip: '10.0.0.2', integration: { driver: 'snmp-v2c', host: '10.0.0.2', community: SECRET } }],
});

const NEW = ['project.create', 'project.copy', 'project.delete', 'project.save', 'project.inventory', 'history.view', 'history.write', 'history.delete', 'network.poll', 'network.tools', 'network.netbox', 'export.pdf', 'organization.edit', 'devicebackup.run'];

test('① il registro ha le voci di base, chiuse di default (il tecnico ha solo l\'inventario), e il visualizzatore le ha bloccate', () => {
  for (const cap of NEW) {
    assert.ok(perm.isKnownCapability(cap), cap);
    const row = perm.CAPABILITIES[cap];
    assert.equal(row.admin, true, cap + ' admin');
    assert.equal(row.technician, cap === 'project.inventory', cap + ' tecnico');
    assert.equal(row.viewer, false, cap + ' visualizzatore');
    assert.equal(perm.isLocked(cap, 'viewer'), true, cap + ' bloccata per il visualizzatore');
    assert.equal(perm.isLocked(cap, 'technician'), false, cap + ' il tecnico si puo\' scegliere');
  }
  assert.equal(perm.isLocked('automation.view', 'viewer'), false, 'le voci dell\'automazione restano com\'erano');
});

test('① una casella bloccata non si accende: ne\' da un registro piu\' aperto, ne\' da un file scritto a mano', () => {
  const open = { ...perm.CAPABILITIES, 'project.save': Object.freeze({ admin: true, technician: true, viewer: true }) };
  assert.equal(perm.can({ role: 'viewer' }, 'project.save', { projectId: 1 }, open), false);
  const eff = ov.effective(perm.CAPABILITIES, { 'project.save': { viewer: true, technician: true } });
  assert.equal(eff['project.save'].viewer, false, 'il visualizzatore resta spento');
  assert.equal(eff['project.save'].technician, true, 'il tecnico si accende');
  assert.deepEqual(ov.normalize({ 'export.pdf': { viewer: true } }, perm.CAPABILITIES), {}, 'una scelta sulla casella bloccata non si salva');
});

test('② le voci senza progetto: al tecnico basta un progetto assegnato; senza, no', () => {
  const reg = ov.effective(perm.CAPABILITIES, { 'network.tools': { technician: true }, 'project.create': { technician: true } });
  const withProject = { role: 'technician', editProjects: [4] }, without = { role: 'technician', editProjects: [] };
  for (const cap of perm.GLOBAL) {
    assert.equal(perm.can(withProject, cap, {}, reg), reg[cap].technician === true, cap + ' con un progetto');
    assert.equal(perm.can(without, cap, {}, reg), false, cap + ' senza progetti');
  }
  assert.equal(perm.can(withProject, 'project.save', { projectId: 4 }, ov.effective(perm.CAPABILITIES, { 'project.save': { technician: true } })), true, 'le voci col progetto contano sul suo');
  assert.equal(perm.can(withProject, 'project.save', { projectId: 9 }, ov.effective(perm.CAPABILITIES, { 'project.save': { technician: true } })), false);
});

test('③ secret-keep: le credenziali del documento tornano, anche se la pagina ne manda altre; un apparato nuovo non ne porta', () => {
  const stored = baseState();
  stored.nodes[0].vms = [{ id: 'v1', integration: { community: 'CVM' } }];
  const incoming = JSON.parse(JSON.stringify(stored));
  incoming.nodes[0].integration.community = '';                       // la pagina del tecnico non le vede
  incoming.nodes[0].vms[0].integration.community = 'HACK';           // e se ne prova a mettere un'altra, si butta
  incoming.nodes[0].name = 'SW-rinominato';                           // il resto cambia
  incoming.nodes.push({ id: 'n2', integration: { community: 'NUOVA' } });
  keepSecrets(stored, incoming);
  assert.equal(incoming.nodes[0].integration.community, SECRET);
  assert.equal(incoming.nodes[0].vms[0].integration.community, 'CVM');
  assert.equal(incoming.nodes[0].name, 'SW-rinominato');
  assert.equal(incoming.nodes[1].integration.community, '', 'un apparato nuovo non porta credenziali');
  const gone = JSON.parse(JSON.stringify(stored)); delete gone.nodes[0].integration;
  keepSecrets(stored, gone);
  assert.equal(gone.nodes[0].integration.community, SECRET, 'chi non vede la configurazione non puo\' nemmeno toglierla');
});

const app = express();
app.use(express.json({ limit: '5mb' }));
auth.register(app);
app.use(require('../server/routes/settings.js'));
app.use(require('../server/routes/projects.js'));
let server, port;
function request(method, p, opts) {
  opts = opts || {};
  return new Promise((resolve, reject) => {
    const data = opts.body != null ? JSON.stringify(opts.body) : null;
    const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
    if (opts.cookie) headers.Cookie = opts.cookie;
    const r = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => {
      let b = ''; res.on('data', (c) => { b += c; });
      res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch (_) { /* x */ } resolve({ status: res.statusCode, json: j, text: b, headers: res.headers, cookie: (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join(';') }); });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}
const login = async (u, p) => (await request('POST', '/api/auth/login', { body: { username: u, password: p } })).cookie;
const grant = (cookie, matrix) => request('PUT', '/api/settings/permissions', { cookie, body: { matrix } });
const reset = (cookie) => request('PUT', '/api/settings/permissions', { cookie, body: { reset: true } });
const usersFile = () => JSON.parse(fs.readFileSync(UF, 'utf8'));

before(async () => {
  await saveProject(1, 'Lab', baseState(), '2026-12-18 09:00:00', '2026-12-18 09:00:00');
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', () => { port = server.address().port; r(); }); });
});
after(() => { if (server) server.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('⑤ di default il tecnico non salva per intero, non crea, non copia, non elimina: 403 (come prima dei permessi)', async () => {
  const adm = await login('admin', 'adminpw'), tec = await login('tecno', 'tecnopw'), view = await login('viewer', 'viewerpw');
  await reset(adm);
  for (const c of [tec, view]) {
    assert.equal((await request('PUT', '/api/projects/1', { cookie: c, body: { state: baseState() } })).status, 403);
    assert.equal((await request('POST', '/api/projects', { cookie: c, body: { name: 'X' } })).status, 403);
    assert.equal((await request('POST', '/api/projects/1/copy', { cookie: c, body: {} })).status, 403);
    assert.equal((await request('DELETE', '/api/projects/1', { cookie: c })).status, 403);
  }
  const g = await request('GET', '/api/projects/1', { cookie: tec });
  assert.equal(g.headers['x-infranet-assigned'], '1');
  assert.equal(g.headers['x-infranet-inventory-edit'], '1', 'l\'inventario il tecnico ce l\'ha da sempre');
});

test('③ un tecnico con «salvare» salva per intero, ma le credenziali del documento restano (e la pagina non le vede)', async () => {
  const adm = await login('admin', 'adminpw'), tec = await login('tecno', 'tecnopw');
  assert.equal((await grant(adm, { 'project.save': { technician: true } })).status, 200);
  const g = await request('GET', '/api/projects/1', { cookie: tec });
  assert.equal(g.json.state.nodes[0].integration.community, '', 'la pagina del tecnico non vede la credenziale');
  const state = g.json.state;
  state.nodes[0].name = 'SW-del-tecnico';
  state.nodes[0].integration.community = 'HACK';       // prova a cambiarla
  const r = await request('PUT', '/api/projects/1', { cookie: tec, headers: { 'If-Match': g.headers.etag }, body: { name: 'Lab rinominato', state } });
  assert.equal(r.status, 200, r.text);
  const saved = loadProject(1);
  assert.equal(saved.name, 'Lab rinominato');
  assert.equal(saved.state.nodes[0].name, 'SW-del-tecnico', 'il resto cambia');
  assert.equal(saved.state.nodes[0].integration.community, SECRET, 'la credenziale e\' rimasta quella del documento');
  assert.ok(!r.text.includes(SECRET) && !r.text.includes('HACK'));
  // l'amministratore, invece, la cambia
  const g2 = await request('GET', '/api/projects/1', { cookie: adm });
  g2.json.state.nodes[0].integration.community = SECRET;
  assert.equal((await request('PUT', '/api/projects/1', { cookie: adm, body: { state: g2.json.state } })).status, 200);
  // il tecnico NON assegnato a un progetto non lo salva, anche col permesso
  const solo = await login('solo', 'solopw');
  assert.equal((await request('PUT', '/api/projects/1', { cookie: solo, body: { state: baseState() } })).status, 403);
  await reset(adm);
});

test('④ creare e copiare: la risposta non porta credenziali, chi lo fa ne diventa assegnato, la copia le tiene sul server', async () => {
  const adm = await login('admin', 'adminpw'), tec = await login('tecno', 'tecnopw'), solo = await login('solo', 'solopw');
  await grant(adm, { 'project.create': { technician: true }, 'project.copy': { technician: true } });
  const c = await request('POST', '/api/projects/1/copy', { cookie: tec, body: { name: 'Copia del tecnico' } });
  assert.equal(c.status, 201, c.text);
  assert.equal(c.json.state.nodes[0].integration.community, '', 'la risposta non porta la credenziale');
  assert.ok(!c.text.includes(SECRET));
  assert.equal(loadProject(c.json.id).state.nodes[0].integration.community, SECRET, 'la copia l\'ha tenuta sul server');
  assert.ok(usersFile().find((u) => u.id === 2).editProjects.includes(c.json.id), 'chi copia ne diventa assegnato');
  const n = await request('POST', '/api/projects', { cookie: tec, body: { name: 'Nuovo', state: baseState() } });
  assert.equal(n.status, 201, n.text);
  assert.equal(loadProject(n.json.id).state.nodes[0].integration.community, '', 'un progetto creato da un tecnico non porta credenziali');
  assert.ok(usersFile().find((u) => u.id === 2).editProjects.includes(n.json.id));
  assert.equal((await request('POST', '/api/projects', { cookie: solo, body: { name: 'X' } })).status, 403, 'senza un progetto assegnato non si crea (voce senza progetto)');
  await reset(adm);
});

test('⑤ eliminare: solo con la voce accesa e solo su un progetto assegnato; l\'inventario si toglie e la pagina lo sa', async () => {
  const adm = await login('admin', 'adminpw'), tec = await login('tecno', 'tecnopw');
  const mine = (await request('POST', '/api/projects', { cookie: adm, body: { name: 'Da eliminare', state: baseState() } })).json.id;
  const other = (await request('POST', '/api/projects', { cookie: adm, body: { name: 'Non suo', state: baseState() } })).json.id;
  const u = usersFile(); u.find((x) => x.id === 2).editProjects = [1, mine]; fs.writeFileSync(UF, JSON.stringify(u));
  await grant(adm, { 'project.delete': { technician: true } });
  assert.equal((await request('DELETE', '/api/projects/' + other, { cookie: tec })).status, 403, 'non e\' suo');
  assert.equal((await request('DELETE', '/api/projects/' + mine, { cookie: tec })).status, 200);
  assert.equal(loadProject(mine), null);
  // inventario spento: la pagina lo sa (intestazione 0) e il server rifiuta
  await grant(adm, { 'project.inventory': { technician: false } });
  const g = await request('GET', '/api/projects/1', { cookie: tec });
  assert.equal(g.headers['x-infranet-assigned'], '1');
  assert.equal(g.headers['x-infranet-inventory-edit'], '0');
  const p = await request('PATCH', '/api/projects/1/inventory', { cookie: tec, headers: { 'If-Match': g.headers.etag }, body: { racks: [], nodes: [], links: [], ports: {} } });
  assert.equal(p.status, 403);
  assert.equal(p.json.code, 'project-readonly');
  await reset(adm);
});

test('⑤ la tabella non accende una casella bloccata e la colonna del visualizzatore non si apre', async () => {
  const adm = await login('admin', 'adminpw');
  const r = await grant(adm, { 'project.save': { viewer: true } });
  assert.equal(r.status, 400, r.text);
  const v = await request('GET', '/api/settings', { cookie: adm });
  const row = v.json.settings.permissions.rows.find((x) => x.cap === 'project.save');
  assert.deepEqual(row.locked, { viewer: true });
  assert.equal(row.effective.viewer, false);
  const view = await login('viewer', 'viewerpw');
  assert.equal((await request('PUT', '/api/projects/1', { cookie: view, body: { state: baseState() } })).status, 403);
});

test('/api/auth/me porta i permessi effettivi (la pagina mostra solo cio\' che il server accetta)', async () => {
  const adm = await login('admin', 'adminpw'), tec = await login('tecno', 'tecnopw');
  await grant(adm, { 'export.pdf': { technician: true } });
  const me = await request('GET', '/api/auth/me', { cookie: tec });
  assert.equal(me.json.permissions['export.pdf'].technician, true);
  assert.equal(me.json.permissions['project.delete'].technician, false);
  await reset(adm);
});

test('③b secret-keep: se il tecnico cambia l\'indirizzo SNMP dell\'apparato, la community salvata non lo segue', () => {
  const stored = baseState();
  stored.nodes[0].ip = '10.0.0.1'; stored.nodes[0].integration.host = '10.0.0.1';
  stored.nodes[0].vms = [{ id: 'v1', ip: '10.0.0.9', integration: { host: '10.0.0.9', community: 'CVM' } }];
  const moved = JSON.parse(JSON.stringify(stored));
  moved.nodes[0].integration.host = '203.0.113.7'; moved.nodes[0].integration.community = '';
  moved.nodes[0].vms[0].integration.host = '203.0.113.8'; moved.nodes[0].vms[0].integration.community = '';
  keepSecrets(stored, moved);
  assert.equal(moved.nodes[0].integration.community, '', 'host cambiato: nessuna community ereditata');
  assert.equal(moved.nodes[0].vms[0].integration.community, '', 'vale anche per le VM');
  // senza `integration.host` l'indirizzo e' l'IP del nodo: cambiarlo e' la stessa cosa
  const s2 = baseState(); s2.nodes[0].ip = '10.0.0.1'; delete s2.nodes[0].integration.host;
  const m2 = JSON.parse(JSON.stringify(s2)); m2.nodes[0].ip = '203.0.113.7'; delete m2.nodes[0].integration;
  keepSecrets(s2, m2);
  assert.notEqual((m2.nodes[0].integration || {}).community, SECRET, 'IP cambiato (e configurazione tolta): la community non resta');
  // lo stesso indirizzo (anche con spazi e maiuscole) la tiene
  const same = JSON.parse(JSON.stringify(stored)); same.nodes[0].integration.host = ' 10.0.0.1 '; same.nodes[0].integration.community = '';
  keepSecrets(stored, same);
  assert.equal(same.nodes[0].integration.community, SECRET, 'stesso indirizzo: la community resta');
});

test('⑥ il giornale delle modifiche esce solo a chi vede la Storia, e un salvataggio di chi non la vede non lo perde', async () => {
  const adm = await login('admin', 'adminpw'), tec = await login('tecno', 'tecnopw'), view = await login('viewer', 'viewerpw');
  await reset(adm);
  const st = (await request('GET', '/api/projects/1', { cookie: adm })).json.state;
  st.auditLog = [{ user: 'admin', action: 'nodo-aggiunto', ts: '2026-12-19T10:00:00.000Z', target: 'SW-1' }];
  assert.equal((await request('PUT', '/api/projects/1', { cookie: adm, body: { state: st } })).status, 200);
  const vede = async (c) => ((await request('GET', '/api/projects/1', { cookie: c })).json.state.auditLog || []).some((e) => e.action === 'nodo-aggiunto');
  assert.equal(await vede(adm), true, 'l\'amministratore lo vede');
  assert.equal(await vede(tec), false, 'il tecnico senza «Storia: vedere» no');
  assert.equal(await vede(view), false, 'il visualizzatore no');
  await grant(adm, { 'history.view': { technician: true }, 'project.save': { technician: true } });
  assert.equal(await vede(tec), true, 'con la voce accesa lo vede');
  await grant(adm, { 'project.save': { technician: true } });
  await reset(adm); await grant(adm, { 'project.save': { technician: true } });
  const sua = (await request('GET', '/api/projects/1', { cookie: tec })).json.state;
  assert.equal((await request('PUT', '/api/projects/1', { cookie: tec, body: { state: sua } })).status, 200);
  assert.equal(await vede(adm), true, 'il salvataggio del tecnico non ha perso il giornale');
  await reset(adm);
});

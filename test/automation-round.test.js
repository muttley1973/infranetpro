'use strict';
// ============================================================
// Il giro «PRESENZA» (server/automation/round.js): sweep sugli IP documentati → Verifica → proposte in coda
// ============================================================
// Cosa fissano (piano 18/12/2026, §1, §13, §14):
//   V1  il documento non si muove (byte per byte, ETag): il giro lavora su un CLONE;
//   V4  ogni via d'uscita lascia una riga con esito e motivo, e un giro non resta MAI «in corso»;
//   V6  nessun segreto in stato, coda e dettagli di errore;
//   ② «nessuna invenzione»: la Presenza non ha letto niente con SNMP, quindi cio' che il documento ricorda di una lettura vecchia
//      (snmpStatus, stato delle porte) NON vale come prova di adesso — ne' per dire «c'e'» ne' per dire «e' cambiato».
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-round-'));
const PROJECTS = path.join(TMP, 'projects');
fs.mkdirSync(PROJECTS, { recursive: true });
process.env.INFRANET_PROJECTS_DIR = PROJECTS;
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.SESSION_SECRET = 'test';

const { saveProject, loadProject, projectEtag, withProject, HISTORY_DIR } = require('../server/projects-store');
const { createFsHistoryStore } = require('../server/history-store-fs');
const { runPresenceRound } = require('../server/automation/round');

const CANARY = 'CANARINO-NON-USCIRE';
const store = createFsHistoryStore({ baseDir: HISTORY_DIR });
const file = (id) => path.join(PROJECTS, id + '.json');
const T0 = Date.UTC(2026, 11, 18, 10, 0, 0);

const baseState = () => ({
  nodes: [
    { id: 'sw1', type: 'switch', name: 'SW-1', ip: '10.0.0.2', mac: 'AA:BB:CC:00:00:01', snmpStatus: 'ok',
      integration: { driver: 'snmp-v2c', host: '10.0.0.2', community: CANARY, v3authPass: CANARY + '-v3' } },
    { id: 'pc1', type: 'pc', name: 'PC-1', ip: '10.0.0.50', mac: 'AA:BB:CC:00:00:50' },
  ],
  links: [{ id: 'l1', src: 'sw1-1', dst: 'pc1-1' }],
  ports: { 'sw1-1': { status: 'active', ifName: 'Gi1/0/1', operUp: true }, 'pc1-1': {} },
  ipam: { prefixes: [{ cidr: '10.0.0.0/24' }] },
});

let pid = 0;
const mk = async (mut) => {
  const id = ++pid; const st = baseState(); if (mut) mut(st);
  await saveProject(id, 'P' + id, st, '2026-12-18 09:00:00', '2026-12-18 09:00:00');
  return id;
};
const env = (sweep, over) => Object.assign({ store, loadProject, projectEtag, withProject, sweep, now: () => T0, deadlineMs: 2000 }, over || {});
const alive = (...ips) => Object.fromEntries(ips.map(ip => [ip, { alive: true, via: 'ping' }]));
// il PC (MAC ...50) risponde a un altro indirizzo: 10.0.0.77
const pcMoved = async () => ({ ok: true, results: alive('10.0.0.2'), arpTable: { '10.0.0.2': 'AA:BB:CC:00:00:01', '10.0.0.77': 'AA:BB:CC:00:00:50' } });
const pcHome = async () => ({ ok: true, results: alive('10.0.0.2', '10.0.0.50'), arpTable: { '10.0.0.2': 'AA:BB:CC:00:00:01', '10.0.0.50': 'AA:BB:CC:00:00:50' } });
const q = (id) => store.readAutomation(id, 'queue');
const st = (id) => store.readAutomation(id, 'state');

before(() => { /* niente */ });
after(() => fs.rmSync(TMP, { recursive: true, force: true }));
beforeEach(() => { /* ogni test crea il suo progetto */ });

test('un PC che risponde a un altro IP: il giro lo PROPONE (cambio IP), e il documento NON si muove (byte per byte, ETag)', async () => {
  const id = await mk();
  const etag0 = projectEtag(id), bytes0 = fs.readFileSync(file(id));
  const r = await runPresenceRound(env(pcMoved), { projectId: id, trigger: 'manual' });
  assert.equal(r.outcome, 'ok');
  const items = q(id).items;
  assert.equal(items.length, 1);
  const it = items[0];
  assert.equal(it.kind, 'ipChanged'); assert.equal(it.nodeId, 'pc1'); assert.equal(it.status, 'new');
  assert.deepEqual(it.patch, { oldIp: '10.0.0.50', newIp: '10.0.0.77', mac: 'AA:BB:CC:00:00:50' });
  assert.deepEqual(it.precondition, { nodeId: 'pc1', ip: '10.0.0.50' });
  assert.equal(it.basis.etag, etag0, 'la proposta dice SU QUALE versione del documento e\' stata calcolata');
  assert.equal(it.preauthorized, false);
  assert.equal(projectEtag(id), etag0);
  assert.ok(fs.readFileSync(file(id)).equals(bytes0), 'file del progetto identico');
  assert.equal(JSON.stringify(loadProject(id).state.nodes.find(n => n.id === 'pc1').ip), '"10.0.0.50"', 'l\'IP nel documento e\' ancora quello vecchio');
});

test('lo stato dice com\'e\' andata: esito, quanti IP, quante proposte; il giro NON resta «in corso»', async () => {
  const id = await mk();
  await runPresenceRound(env(pcMoved), { projectId: id, trigger: 'schedule' });
  const s = st(id);
  assert.equal(s.running, null);
  assert.equal(s.lastRun.outcome, 'ok');
  assert.equal(s.lastRun.trigger, 'schedule');
  assert.equal(s.lastRun.startedAt, T0);
  assert.equal(s.lastRun.counts.targets, 2);
  assert.equal(s.lastRun.counts.proposals, 1);
  assert.equal(s.lastRun.counts.added, 1);
  assert.deepEqual(s.lastRun.steps.map(x => x.step), ['load', 'reach', 'verify', 'propose']);
  assert.equal(s.lastRun.basis.etag, projectEtag(id));
  assert.equal(s.consecutiveFailures, 0);
});

test('un secondo giro con lo stesso esito NON duplica la proposta (la «rinfresca»)', async () => {
  const id = await mk();
  await runPresenceRound(env(pcMoved), { projectId: id, trigger: 'manual' });
  const id0 = q(id).items[0].id;
  const r2 = await runPresenceRound(env(pcMoved, { now: () => T0 + 6 * 3600e3 }), { projectId: id, trigger: 'schedule' });
  assert.equal(r2.outcome, 'ok');
  assert.equal(q(id).items.length, 1);
  assert.equal(q(id).items[0].id, id0);
  assert.equal(q(id).items[0].lastSeenAt, T0 + 6 * 3600e3);
  assert.equal(st(id).lastRun.counts.added, 0);
  assert.equal(st(id).history.length, 2);
});

test('se il PC torna al suo IP il giro COMPLETO dice che la proposta e\' superata («gone»)', async () => {
  const id = await mk();
  await runPresenceRound(env(pcMoved), { projectId: id, trigger: 'manual' });
  await runPresenceRound(env(pcHome, { now: () => T0 + 3600e3 }), { projectId: id, trigger: 'manual' });
  assert.equal(q(id).items[0].status, 'stale');
  assert.equal(q(id).items[0].staleReason, 'gone');
});

test('«segui il dispositivo» acceso: la proposta e\' PRE-AUTORIZZATA (la applica il browser), ma una con IP fissato a mano no', async () => {
  const a = await mk(s => { s.autoIpRenew = true; });
  await runPresenceRound(env(pcMoved), { projectId: a, trigger: 'manual' });
  assert.equal(q(a).items[0].preauthorized, true);
  assert.equal(q(a).items[0].status, 'new', 'il server non approva niente');
  const b = await mk(s => { s.autoIpRenew = true; s.nodes[1].ipManual = true; });
  await runPresenceRound(env(pcMoved), { projectId: b, trigger: 'manual' });
  assert.equal(q(b).items[0].preauthorized, false, 'un IP fissato a mano resta una decisione della persona');
});

test('una riga che l\'utente ha IGNORATO nella Verifica non diventa proposta', async () => {
  const id = await mk();
  await runPresenceRound(env(pcMoved), { projectId: id, trigger: 'manual' });
  const key = q(id).items[0].key;
  const id2 = await mk(s => { s.driftIgnores = [key]; });
  await runPresenceRound(env(pcMoved), { projectId: id2, trigger: 'manual' });
  assert.deepEqual((q(id2) || { items: [] }).items, []);
});

test('NESSUNA lettura SNMP: cio\' che il documento ricorda di una lettura vecchia non vale come prova (ne\' «c\'e\'» ne\' «e\' cambiato»)', async () => {
  const id = await mk(s => { s.nodes[0].snmpStatus = 'ok'; s.ports['sw1-1'].operUp = false; s.ports['sw1-1'].status = 'down'; });
  const r = await runPresenceRound(env(async () => ({ ok: true, results: { '10.0.0.2': { alive: false, via: '', absent: true }, '10.0.0.50': { alive: true, via: 'ping' } }, arpTable: {} })), { projectId: id, trigger: 'manual' });
  assert.equal(r.report.counts.stateDrift, 0, 'le porte non sono state misurate: niente «porta diversa dal dichiarato»');
  assert.equal(r.report.counts.identityDrift, 0);
  assert.ok(r.report.macOrphan.some(x => x.nodeId === 'sw1'), 'lo switch e\' sul filo e non risponde a niente: assente — il vecchio «snmpStatus: ok» non lo nasconde');
  assert.equal(JSON.stringify(loadProject(id).state.nodes[0].snmpStatus), '"ok"', 'e il documento conserva comunque quello che aveva');
});

test('nessun IP da verificare: «saltato: no-targets» (una riga, non il silenzio)', async () => {
  const id = await mk(s => { s.nodes.forEach(n => { delete n.ip; if (n.integration) delete n.integration.host; }); });
  let chiamato = false;
  const r = await runPresenceRound(env(async () => { chiamato = true; return { ok: true, results: {} }; }), { projectId: id, trigger: 'schedule' });
  assert.equal(r.outcome, 'skipped'); assert.equal(r.reason, 'no-targets');
  assert.equal(chiamato, false);
  assert.equal(st(id).lastRun.reason, 'no-targets'); assert.equal(st(id).running, null);
});

test('progetto sparito: «saltato: project-deleted»; il giro non lancia e non resta in corso', async () => {
  const r = await runPresenceRound(env(pcMoved), { projectId: 9999, trigger: 'schedule' });
  assert.equal(r.outcome, 'skipped'); assert.equal(r.reason, 'project-deleted');
});

test('lo sweep fallisce con un segreto nel messaggio: giro «failed/error», dettaglio SENZA segreti, niente resta «in corso»', async () => {
  const id = await mk();
  const r = await runPresenceRound(env(async () => ({ ok: false, error: `snmp 10.0.0.2 community=${CANARY} rifiutata (${CANARY}-v3)` })), { projectId: id, trigger: 'manual' });
  assert.equal(r.outcome, 'failed'); assert.equal(r.reason, 'error');
  assert.equal(st(id).running, null);
  assert.equal(st(id).consecutiveFailures, 1);
  for (const f of fs.readdirSync(path.join(HISTORY_DIR, String(id)))) assert.ok(!fs.readFileSync(path.join(HISTORY_DIR, String(id), f), 'utf8').includes(CANARY), f);
});

test('lo sweep LANCIA un\'eccezione: lo stesso, e il giro dopo puo\' partire', async () => {
  const id = await mk();
  const r = await runPresenceRound(env(async () => { throw new Error(`boom ${CANARY}`); }), { projectId: id, trigger: 'manual' });
  assert.equal(r.outcome, 'failed');
  assert.equal(st(id).running, null);
  const r2 = await runPresenceRound(env(pcMoved), { projectId: id, trigger: 'manual' });
  assert.equal(r2.outcome, 'ok');
  assert.equal(st(id).consecutiveFailures, 0);
  assert.ok(!JSON.stringify(st(id)).includes(CANARY));
});

test('lo sweep NON TORNA MAI: alla scadenza il giro finisce «failed/timeout» (come il client: una richiesta senza scadenza spegne il giro in silenzio)', async () => {
  const id = await mk();
  const r = await runPresenceRound(env(() => new Promise(() => {}), { deadlineMs: 30 }), { projectId: id, trigger: 'schedule' });
  assert.equal(r.outcome, 'failed'); assert.equal(r.reason, 'timeout');
  assert.equal(st(id).running, null);
});

test('un giro e\' gia\' in corso: il secondo NON parte e lascia «saltato: previous-running» (senza toccare la rete)', async () => {
  const id = await mk();
  let release; const gate = new Promise(r => { release = r; });
  let chiamate = 0;
  const lento = async () => { chiamate++; await gate; return pcMoved(); };
  const primo = runPresenceRound(env(lento), { projectId: id, trigger: 'schedule' });
  await new Promise(r => setTimeout(r, 30));
  assert.equal(st(id).running.trigger, 'schedule', 'mentre gira, lo stato lo dice');
  const secondo = await runPresenceRound(env(lento), { projectId: id, trigger: 'manual' });
  assert.equal(secondo.outcome, 'skipped'); assert.equal(secondo.reason, 'previous-running');
  assert.equal(chiamate, 1, 'la rete la tocca UNA volta sola');
  release();
  assert.equal((await primo).outcome, 'ok');
  assert.equal(st(id).running, null);
});

test('indirizzi che non si possono sondare: giro «partial» (e lo dice), e una proposta NON viene dichiarata superata da un giro incompleto', async () => {
  const id = await mk();
  await runPresenceRound(env(pcMoved), { projectId: id, trigger: 'manual' });
  const r = await runPresenceRound(env(async () => ({ ok: true, results: alive('10.0.0.2', '10.0.0.50'), arpTable: {}, rejected: [{ ip: '999.1.1.1', reason: 'x', message: 'no' }] }), { now: () => T0 + 1000 }), { projectId: id, trigger: 'manual' });
  assert.equal(r.outcome, 'partial'); assert.equal(r.reason, 'some-unread');
  assert.equal(q(id).items[0].status, 'new', 'giro incompleto: non puo\' dire «sparita»');
});

// ── la STORIA: una riga solo per cio' che non e' andato bene ────────────────────────────────────────────────────────────────────
const audit = (id) => (store.readAudit(id) || { entries: [] }).entries.filter(e => e.action === 'auto-run');

test('STORIA: un giro FALLITO lascia una riga «auto-run» (utente «automazione», esito e motivo, senza segreti); uno RIUSCITO no', async () => {
  const ok = await mk();
  await runPresenceRound(env(pcMoved), { projectId: ok, trigger: 'manual' });
  assert.deepEqual(audit(ok), [], 'un giro riuscito e\' rumore: non va nel giornale');
  const ko = await mk();
  await runPresenceRound(env(async () => ({ ok: false, error: `community=${CANARY} rifiutata` })), { projectId: ko, trigger: 'schedule' });
  const righe = audit(ko);
  assert.equal(righe.length, 1);
  assert.equal(righe[0].user, 'automazione');
  assert.equal(righe[0].target, 'schedule');
  assert.match(righe[0].summary, /^failed: error/);
  assert.ok(!JSON.stringify(righe).includes(CANARY));
});

test('STORIA: saltato per un PROBLEMA (nessun IP) si scrive; saltato per SCELTA (un altro giro in corso) no', async () => {
  const vuoto = await mk(s => { s.nodes.forEach(n => { delete n.ip; if (n.integration) delete n.integration.host; }); });
  await runPresenceRound(env(pcMoved), { projectId: vuoto, trigger: 'schedule' });
  assert.equal(audit(vuoto).length, 1);
  assert.match(audit(vuoto)[0].summary, /^skipped: no-targets/);
  const occ = await mk();
  let release; const gate = new Promise(r => { release = r; });
  const primo = runPresenceRound(env(async () => { await gate; return pcMoved(); }), { projectId: occ, trigger: 'schedule' });
  await new Promise(r => setTimeout(r, 30));
  await runPresenceRound(env(pcMoved), { projectId: occ, trigger: 'manual' });
  release(); await primo;
  assert.deepEqual(audit(occ), [], 'previous-running e\' una scelta, non un problema');
});

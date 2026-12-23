'use strict';
// Lo stato del backup degli apparati: nessun backup, mai fatto, aggiornato, in ritardo; la prova di ripristino; la pagina del progetto.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const B = require('../lib/device-backup.js');

const NOW = Date.parse('2026-12-21T12:00:00Z');
const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString();

test('stato: nessun backup · mai fatto · aggiornato · in ritardo', () => {
  assert.equal(B.backupState({ type: 'switch' }, NOW).state, 'none');
  assert.equal(B.backupState({ type: 'switch', backup: {} }, NOW).state, 'none');
  assert.equal(B.backupState({ type: 'switch', backup: { method: 'manual' } }, NOW).state, 'never', 'uno strumento senza data');
  assert.equal(B.backupState({ type: 'switch', backup: { ref: 'smb://nas/x' } }, NOW).state, 'never', 'un posto senza data');
  const f = B.backupState({ backup: { method: 'manual', at: daysAgo(10) } }, NOW);
  assert.deepEqual([f.state, f.days, f.everyDays, f.overdue], ['fresh', 10, 30, 0]);
  const l = B.backupState({ backup: { method: 'manual', at: daysAgo(42) } }, NOW);
  assert.deepEqual([l.state, l.days, l.overdue], ['late', 42, 12], 'in ritardo di 12 giorni sopra i 30 attesi');
});

test('«ogni quanto»: per apparato, predefinito 30, e un valore sbagliato non rompe niente', () => {
  assert.equal(B.backupState({ backup: { at: daysAgo(10), everyDays: 7 } }, NOW).state, 'late');
  assert.equal(B.backupState({ backup: { at: daysAgo(10), everyDays: 7 } }, NOW).overdue, 3);
  for (const bad of [0, -3, 400, 'x', 2.5, null, '']) assert.equal(B.backupState({ backup: { at: daysAgo(10), everyDays: bad } }, NOW).everyDays, 30, String(bad));
  assert.equal(B.normalizeDays('14'), 14);
  assert.equal(B.normalizeDays(365), 365);
  assert.equal(B.normalizeDays(366), null);
});

test('il giorno stesso della scadenza e' + "' ancora in regola; un giorno dopo no", () => {
  assert.equal(B.backupState({ backup: { at: daysAgo(30) } }, NOW).state, 'fresh');
  assert.equal(B.backupState({ backup: { at: daysAgo(31) } }, NOW).state, 'late');
});

test('una data illeggibile non e\' una data: resta «mai fatto»', () => {
  assert.equal(B.backupState({ backup: { method: 'git', at: 'ieri' } }, NOW).state, 'never');
  assert.equal(B.backupState({ backup: { at: 'ieri' } }, NOW).state, 'none');
});

test('prova di ripristino: mai, o da quanti giorni', () => {
  const pick = (x) => ({ tested: x.tested, days: x.days, measured: x.measured });
  assert.deepEqual(pick(B.testState({ backup: {} }, NOW)), { tested: false, days: null, measured: false });
  assert.deepEqual(pick(B.testState({ backup: { testedAt: daysAgo(90) } }, NOW)), { tested: true, days: 90, measured: false });
  assert.deepEqual(pick(B.testState({}, NOW)), { tested: false, days: null, measured: false });
});

test('prova di ripristino MISURATA: vale la piu\' recente fra dichiarata e misurata, col suo segno', () => {
  const pick = (x) => ({ tested: x.tested, days: x.days, measured: x.measured });
  assert.deepEqual(pick(B.testState({}, NOW, { at: daysAgo(3) })), { tested: true, days: 3, measured: true }, 'senza dichiarata vale la misurata');
  assert.deepEqual(pick(B.testState({ backup: { testedAt: daysAgo(90) } }, NOW, { at: daysAgo(3) })), { tested: true, days: 3, measured: true });
  assert.deepEqual(pick(B.testState({ backup: { testedAt: daysAgo(1) } }, NOW, { at: daysAgo(3) })), { tested: true, days: 1, measured: false }, 'la dichiarata e\' piu\' recente');
  assert.deepEqual(pick(B.testState({}, NOW, { at: 'non una data' })), { tested: false, days: null, measured: false });
  assert.deepEqual(pick(B.testState({}, NOW, null)), { tested: false, days: null, measured: false });
  const sheet = B.backupSheet({ nodes: [{ id: 'a', type: 'switch', name: 'SW', backup: { method: 'manual' } }] }, NOW, {}, { a: { at: daysAgo(2) } });
  assert.deepEqual([sheet.rows[0].tested, sheet.rows[0].testDays, sheet.rows[0].testMeasured], [true, 2, true]);
});

test('la pagina: solo apparati di rete (e chi ha un backup dichiarato), i piu\' scoperti in cima', () => {
  const state = {
    racks: [{ id: 'r', name: 'Armadio' }],
    nodes: [
      { id: 'fw', type: 'firewall', name: 'Firewall', rackId: 'r', rackU: 9, backup: { method: 'ansible', at: daysAgo(1), testedAt: daysAgo(90) } },
      { id: 'sw', type: 'switch', name: 'Switch core', backup: { method: 'manual', at: daysAgo(42) } },
      { id: 'sw2', type: 'switch', name: 'Switch piano 1', backup: { method: 'manual' } },
      { id: 'ap', type: 'ap', name: 'Access point sala' },
      { id: 'nas', type: 'nas', name: 'NAS', backup: { method: 'git', at: daysAgo(2) } },
      { id: 'pc', type: 'pc', name: 'PC' },
      { id: 'pp', type: 'patchpanel', name: 'Patch panel' },
    ],
  };
  const s = B.backupSheet(state, NOW);
  assert.deepEqual(s.rows.map((r) => r.id), ['ap', 'sw2', 'sw', 'fw', 'nas'], 'nessun backup · mai fatto · in ritardo · aggiornati');
  assert.deepEqual(s.counts, { none: 1, failed: 0, never: 1, late: 1, fresh: 2 });
  assert.equal(s.total, 5);
  assert.equal(s.rows.find((r) => r.id === 'fw').where, 'Armadio · U9');
  assert.equal(s.rows.find((r) => r.id === 'fw').tested, true);
  assert.equal(s.untested, 3, 'chi ha un backup ma nessuna prova di ripristino (l\'access point senza backup non conta)');
  assert.equal(B.backupSheet({}, NOW).total, 0);
});

// ── Fase A: dichiarato + misurato ───────────────────────────────────────────
const ok = (source, d, extra) => Object.assign({ source, status: 'success', at: daysAgo(d) }, extra || {});
const ko = (source, d) => ({ source, status: 'failed', at: daysAgo(d) });

test('un\'osservazione si regge solo con fonte valida, stato noto e (per un esito) un\'ora', () => {
  assert.deepEqual(B.normalizeObservation({ source: 'semaphore', status: 'success', at: daysAgo(1), size: 1234 }), { source: 'semaphore', status: 'success', ok: true, at: NOW - 86400000, size: 1234 });
  assert.equal(B.normalizeObservation({ source: 'Semaphore', status: 'success', at: daysAgo(1) }), null, 'fonte: minuscole e trattini');
  assert.equal(B.normalizeObservation({ source: 'x y', status: 'success', at: daysAgo(1) }), null);
  assert.equal(B.normalizeObservation({ source: 'folder', status: 'riuscito', at: daysAgo(1) }), null, 'stato sconosciuto: scartato, mai «riuscito»');
  assert.equal(B.normalizeObservation({ source: 'folder', status: 'success' }), null, 'un esito senza ora non dice niente');
  assert.equal(B.normalizeObservation({ source: 'folder', status: 'failed', at: 'ieri' }), null);
  assert.notEqual(B.normalizeObservation({ source: 'folder', status: 'running' }), null, 'in corso: l\'ora non serve');
  assert.equal(B.normalizeObservation({ source: 'folder', status: 'success', at: daysAgo(1), size: -5 }).size, null);
  assert.equal(B.normalizeObservation({ source: 'folder', status: 'success', at: daysAgo(1), size: 2e12 }).size, null);
  for (const bad of [null, 'x', 5, [], undefined]) assert.equal(B.normalizeObservation(bad), null);
});

test('misurato più recente del dichiarato vince, col nome della fonte; se è più vecchio resta il dichiarato', () => {
  const dich = { backup: { method: 'manual', at: daysAgo(20) } };
  const a = B.backupState(dich, NOW, { semaphore: { status: 'success', at: daysAgo(2) } });
  assert.deepEqual([a.state, a.days, a.source, a.measured], ['fresh', 2, 'semaphore', true]);
  const b = B.backupState(dich, NOW, { folder: { status: 'success', at: daysAgo(40) } });
  assert.deepEqual([b.state, b.days, b.source, b.measured], ['fresh', 20, 'declared', false]);
  const c = B.backupState({ backup: { method: 'ansible' } }, NOW, [ok('semaphore', 3), ok('folder', 1)]);
  assert.deepEqual([c.days, c.source], [1, 'folder'], 'fra più fonti, la più recente');
});

test('senza dichiarazione, un\'osservazione basta a far esistere il backup', () => {
  assert.equal(B.backupState({ type: 'switch' }, NOW).state, 'none');
  const s = B.backupState({ type: 'switch' }, NOW, { semaphore: { status: 'success', at: daysAgo(3) } });
  assert.deepEqual([s.state, s.days, s.source], ['fresh', 3, 'semaphore']);
  assert.equal(B.backupState({ type: 'switch' }, NOW, { semaphore: { status: 'running' } }).state, 'never', 'solo «in corso»: configurato ma mai riuscito');
});

test('«Non riuscito»: solo se l\'ultimo tentativo è DOPO l\'ultimo buono', () => {
  const dich = { backup: { method: 'ansible', at: daysAgo(10) } };
  const f = B.backupState(dich, NOW, { semaphore: { status: 'failed', at: daysAgo(1) } });
  assert.deepEqual([f.state, f.days, f.failedAt], ['failed', 10, NOW - 86400000], 'conserva da quanti giorni è l\'ultimo buono');
  assert.equal(B.backupState(dich, NOW, { semaphore: { status: 'failed', at: daysAgo(15) } }).state, 'fresh', 'un fallimento più vecchio del buono non conta');
  assert.equal(B.backupState({ backup: { method: 'ansible' } }, NOW, { semaphore: { status: 'failed', at: daysAgo(1) } }).state, 'failed', 'mai riuscito e già fallito');
  const rec = B.backupState(dich, NOW, [ko('semaphore', 5), ok('semaphore', 1)]);
  assert.equal(rec.state, 'fresh', 'dopo un fallimento, un buono più recente lo cancella');
});

test('in corso è un segno, non uno stato: lo stato resta quello di prima', () => {
  const dich = { backup: { method: 'ansible', at: daysAgo(42) } };
  const s = B.backupState(dich, NOW, { semaphore: { status: 'running' } });
  assert.deepEqual([s.state, s.running], ['late', true]);
  assert.equal(B.backupState(dich, NOW).running, false);
});

test('osservazioni rovinate non rompono niente', () => {
  const dich = { backup: { method: 'manual', at: daysAgo(5) } };
  for (const bad of [null, undefined, 'x', 7, [], {}, { semaphore: null }, { semaphore: 5 }, [null, 'x'], { '': { status: 'success', at: daysAgo(1) } }]) {
    assert.equal(B.backupState(dich, NOW, bad).days, 5);
  }
});

test('nome nello strumento: backup.host, poi hostname, poi nome; mai caratteri che passerebbero in --limit', () => {
  assert.equal(B.hostKey({ name: 'SW-CORE', backup: { host: 'aruba-lab' } }), 'aruba-lab');
  assert.equal(B.hostKey({ name: 'SW-CORE', hostname: 'sw-core.lan' }), 'sw-core.lan');
  assert.equal(B.hostKey({ name: 'SW-CORE' }), 'SW-CORE');
  assert.equal(B.hostKey({ name: 'Switch core', hostname: 'sw core' }), '', 'spazi: non valido');
  for (const bad of ['a b', 'a;b', 'a,b', '$(x)', 'a\nb', '../x', 'a'.repeat(61), '', null]) assert.equal(B.normalizeHost(bad), '', String(bad));
  assert.equal(B.hostKey({ name: 'x y', backup: { host: 'bad host' } }), '', 'se nessuno e\' valido, niente: non si inventa');
  assert.equal(B.hostKey(null), '');
});

test('la pagina: «Non riuscito» in cima dopo «Nessun backup», e il misurato conta', () => {
  const state = { nodes: [
    { id: 'a', type: 'switch', name: 'A', backup: { method: 'ansible', at: daysAgo(3) } },
    { id: 'b', type: 'switch', name: 'B', backup: { method: 'ansible' } },
    { id: 'c', type: 'switch', name: 'C' },
    { id: 'd', type: 'switch', name: 'D', backup: { method: 'ansible', at: daysAgo(60) } },
  ] };
  const s = B.backupSheet(state, NOW, {
    a: { semaphore: { status: 'failed', at: daysAgo(1) } },
    b: { semaphore: { status: 'success', at: daysAgo(2) } },
    d: { folder: { status: 'success', at: daysAgo(4) } },
  });
  assert.deepEqual(s.rows.map((r) => [r.id, r.state, r.source]), [['c', 'none', null], ['a', 'failed', 'declared'], ['b', 'fresh', 'semaphore'], ['d', 'fresh', 'folder']]);
  assert.deepEqual(s.counts, { none: 1, failed: 1, never: 0, late: 0, fresh: 2 });
});

test('quale modello vale: l\'apparato batte la tabella per sistema operativo; la riga «non indicato» vale solo per chi non ha il sistema operativo; nessuno = 0 (non si indovina)', () => {
  const cfg = { templateId: 1, restoreTemplateId: 2, byOs: { 'ios-xe': { templateId: 10, restoreTemplateId: 11 }, fortios: { templateId: 20 }, junos: { restoreTemplateId: 31 } } };
  const t = (node, kind, os) => B.templateFor(node, cfg, kind, os);
  assert.deepEqual(t({}, 'backup', ''), { id: 1, source: 'default' }, 'senza sistema operativo vale il predefinito');
  assert.deepEqual(t({}, 'backup', 'altro-os'), { id: 0, source: null }, 'sistema operativo indicato ma non in tabella: NESSUN modello (quello di un\'altra marca potrebbe finire «riuscito» senza fare niente)');
  assert.deepEqual(t({}, 'backup', 'ios-xe'), { id: 10, source: 'os' });
  assert.deepEqual(t({}, 'restore', 'ios-xe'), { id: 11, source: 'os' });
  assert.deepEqual(t({}, 'restore', 'fortios'), { id: 0, source: null }, 'la riga ha solo il backup: il ripristino di quel sistema operativo non c\'e\'');
  assert.deepEqual(t({}, 'restore', ''), { id: 2, source: 'default' }, 'senza sistema operativo vale la riga «non indicato»');
  assert.deepEqual(t({ backup: { templateId: 99 } }, 'backup', 'ios-xe'), { id: 99, source: 'device' }, 'la scelta nell\'apparato vince');
  assert.deepEqual(t({ backup: { templateId: 99 } }, 'restore', 'ios-xe'), { id: 11, source: 'os' }, 'backup e ripristino sono scelte separate');
  assert.deepEqual(t({ backup: { restoreTemplateId: 98 } }, 'restore', ''), { id: 98, source: 'device' });
  assert.deepEqual(t({ backup: { templateId: 99 } }, 'backup', 'altro-os'), { id: 99, source: 'device' }, 'la scelta fatta nell\'apparato vale anche se il suo sistema operativo non e\' in tabella');
  assert.deepEqual(B.templateFor({}, {}, 'backup', 'ios-xe'), { id: 0, source: null }, 'niente configurato: nessun modello');
  assert.deepEqual(B.templateFor({ backup: { templateId: '7' } }, null, 'backup', ''), { id: 7, source: 'device' });
  for (const bad of [0, -1, 1.5, 'x', null, 1e12]) assert.equal(B.templateFor({ backup: { templateId: bad } }, {}, 'backup', '').id, 0, String(bad));
  for (const k of ['constructor', '__proto__', 'toString']) assert.equal(B.templateFor({}, { byOs: {} }, 'backup', k).id, 0, k + ': una chiave ereditata non e\' una riga');
});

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
  assert.deepEqual(B.testState({ backup: {} }, NOW), { tested: false, days: null });
  assert.deepEqual(B.testState({ backup: { testedAt: daysAgo(90) } }, NOW), { tested: true, days: 90 });
  assert.deepEqual(B.testState({}, NOW), { tested: false, days: null });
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
  assert.deepEqual(s.counts, { none: 1, never: 1, late: 1, fresh: 2 });
  assert.equal(s.total, 5);
  assert.equal(s.rows.find((r) => r.id === 'fw').where, 'Armadio · U9');
  assert.equal(s.rows.find((r) => r.id === 'fw').tested, true);
  assert.equal(s.untested, 3, 'chi ha un backup ma nessuna prova di ripristino (l\'access point senza backup non conta)');
  assert.equal(B.backupSheet({}, NOW).total, 0);
});

'use strict';
// ============================================================
// Lo storico: le CARTELLE sono private come i file (0700 accanto a 0600)
// ============================================================
// I file dello storico — fotografie intere del progetto (credenziali SNMP comprese), presenza, giornale — nascono 0600, ma le cartelle che li contengono si
// creavano con `mkdirSync(dir, { recursive: true })`, cioe' con la maschera di default (0755): chiunque sulla macchina ne vedeva i NOMI (quali progetti, quante
// fotografie, quando) e poteva entrarci. Le cartelle ricevono il modo che segue quello dei file (`PRIVATE_DIR_MODE`: dove il file ha «lettura», la cartella ha «accesso»).
// La prova non dipende dal sistema: si guarda il modo con cui lo storico CHIEDE la cartella (su Windows chmod non fa niente), e dove ci sono i permessi veri si
// guarda anche il disco.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createFsHistoryStore } = require('../server/history-store-fs.js');
const { PRIVATE_MODE, PRIVATE_DIR_MODE, _dirModeOf } = require('../server/projects-store.js');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'inp-hist-dirs-'));

test('_dirModeOf: dove il file ha «lettura» la cartella ha «accesso», e niente in piu\'', () => {
  assert.equal(_dirModeOf(0o600), 0o700);
  assert.equal(_dirModeOf(0o640), 0o750);
  assert.equal(_dirModeOf(0o660), 0o770);
  assert.equal(PRIVATE_DIR_MODE, _dirModeOf(PRIVATE_MODE));
});

test('ogni cartella dello storico viene chiesta col modo privato (le sette strade: timeline, fotografie, presenza, osservazioni, giornale, salute, vicini)', () => {
  const dir = tmp();
  const real = fs.mkdirSync;
  const chiamate = [];
  fs.mkdirSync = function (p, o) { if (String(p).startsWith(dir)) chiamate.push({ p: String(p), o }); return real.apply(this, arguments); };
  try {
    const store = createFsHistoryStore({ baseDir: path.join(dir, 'history') });
    store.appendTimeline(7, { at: '2026-12-15 10:00:00', verify: 'manual' });
    store.putSnapshot(7, { at: '2026-12-15 10:00:00', by: 'a' }, { nodes: [], links: [] });
    store.savePresence(7, { nodes: {} });
    store.saveObservations(7, { observations: [] });
    store.saveAudit(7, { entries: [] });
    store.saveHealth(7, { nodes: {} });
    store.saveNeighbors(7, { nodes: {} });
  } finally { fs.mkdirSync = real; }
  assert.ok(Number.isInteger(PRIVATE_DIR_MODE), 'il modo delle cartelle esiste');
  assert.ok(chiamate.length >= 7, 'le strade che creano una cartella: ' + chiamate.length);
  for (const c of chiamate) assert.equal(c.o && c.o.mode, PRIVATE_DIR_MODE, c.p + ' chiesta senza il modo privato: ' + JSON.stringify(c.o));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('sui sistemi con i permessi: la cartella del progetto e quella delle fotografie sono 0700 sul DISCO', { skip: process.platform === 'win32' }, () => {
  const dir = tmp();
  const old = process.umask(0o022);   // la maschera di default che prima le lasciava 0755
  try {
    const store = createFsHistoryStore({ baseDir: path.join(dir, 'history') });
    store.putSnapshot(9, { at: '2026-12-15 10:00:00', by: 'a' }, { nodes: [], links: [] });
    for (const p of [path.join(dir, 'history', '9'), path.join(dir, 'history', '9', 'snapshots')]) {
      assert.equal(fs.statSync(p).mode & 0o777, PRIVATE_DIR_MODE, p);
    }
  } finally { process.umask(old); fs.rmSync(dir, { recursive: true, force: true }); }
});

'use strict';
// ============================================================
// I comandi che un TECNICO non ha (lib/viewer-lock.js · TECHNICIAN_OFF_ACTS)
// ============================================================
// Un tecnico scrive l'inventario dei progetti assegnati; i comandi che chiamano una rotta da amministratore il server li rifiuta, e la
// pagina non li offre. La lista e' un sottoinsieme di quella del visualizzatore: un tecnico su un progetto NON assegnato e' un
// visualizzatore a tutti gli effetti, quindi chi e' spento per il tecnico lo e' anche li.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { TECHNICIAN_OFF_ACTS, VIEWER_OFF_ACTS, technicianBlocksEvent } = require('../lib/viewer-lock');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

test('la lista e\' congelata, senza doppioni, e contenuta in quella del visualizzatore', () => {
  assert.ok(Object.isFrozen(TECHNICIAN_OFF_ACTS));
  assert.equal(new Set(TECHNICIAN_OFF_ACTS).size, TECHNICIAN_OFF_ACTS.length);
  assert.deepEqual(TECHNICIAN_OFF_ACTS.filter((a) => !VIEWER_OFF_ACTS.includes(a)), []);
});

test('quello che un tecnico DEVE poter fare non e\' nella lista: salvare, annullare, il rack, il CSV', () => {
  for (const act of ['project-save', 'undo', 'redo', 'rack-add', 'rack-rename', 'rack-delete', 'csv-import', 'csv-file-pick', 'impexp-import-csv']) {
    assert.equal(TECHNICIAN_OFF_ACTS.includes(act), false, act);
    assert.equal(technicianBlocksEvent('click', act), false, act);
  }
});

test('quello che il server gli rifiuta si ferma: progetti, scoperta, Verifica, DHCP, NetBox, utenti, token', () => {
  for (const act of ['project-new', 'project-delete', 'disc-run', 'run-drift-check', 'dhcp-verify', 'dcim-save', 'topo-crawl-run', 'user-manager-open', 'tk-create', 'impexp-import-json']) {
    assert.equal(technicianBlocksEvent('click', act), true, act);
  }
});

test('la guardia ferma il CLICK e basta: un campo, un cambio o un tasto con lo stesso nome non sono comandi', () => {
  for (const type of ['change', 'input', 'blur', 'focus', 'keydown', 'dragstart', 'toggle']) {
    assert.equal(technicianBlocksEvent(type, 'project-new'), false, type);
  }
  assert.equal(technicianBlocksEvent('click', undefined), false);
  assert.equal(technicianBlocksEvent('click', ''), false);
});

test('ogni voce della lista ha ancora un elemento o un gestore (una voce rimasta dopo un ritiro non protegge niente)', () => {
  const html = read('netmapper.html');
  const src = fs.readdirSync(path.join(root, 'src')).filter((f) => f.endsWith('.js')).map((f) => read('src/' + f)).join('\n');
  for (const act of TECHNICIAN_OFF_ACTS) {
    assert.ok(html.includes('data-act="' + act + '"') || src.includes("'" + act + "'"), act + ': ne\' gestore ne\' elemento');
  }
});

test('la pagina la applica: la guardia della delegazione e il segno sui comandi sono collegati', () => {
  assert.match(read('src/app-delegation.js'), /technician-mode['"]\)\s*&&\s*technicianBlocksEvent\(type, key\)\s*&&\s*!techActAllowed\(key\)/);
  assert.match(read('src/app-auth.js'), /TECHNICIAN_OFF_ACTS\.forEach/);
  assert.match(read('src/app-auth.js'), /techActAllowed\(act\)/, 'un permesso dato dall\'amministratore riaccende il comando');
  assert.match(read('styles/09-user-theme.css'), /\.technician-mode \.tech-off \{ display:none !important; \}/);
});

test('il tecnico non chiama le rotte della storia: Time Machine, salute, vicini, lettura dal vivo', () => {
  assert.match(read('src/app-time-machine.js'), /const visibile = \(\) => canDo\('history\.view'\)/);
  assert.match(read('src/app-time-machine.js'), /isViewer\(\) \|\| !canDo\('history\.view'\)/);
  for (const f of ['src/app-health.js', 'src/app-neighbors.js']) {
    assert.match(read(f), /const _isViewer = \(\) => !\(canDo\('history\.view'\) && canDo\('history\.write'\)\)/, f);
  }
  assert.match(read('src/app-port-live.js'), /const _isViewer = \(\) => !canDo\('network\.poll'\)/);
});

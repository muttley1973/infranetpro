'use strict';
// ============================================================
// VIEWER-LOCK — la regola del pannello delle proprietà in sola lettura (lib/viewer-lock.js)
// ============================================================
// Un account `viewer` guarda e basta. Il pannello a destra era scrivibile: si digitava, il documento si segnava «modificato» in
// memoria, nessuno diceva che non sarebbe stato conservato. La regola — cosa resta vivo, cosa si ferma — sta in lib/viewer-lock.js
// ed e' PURA; il disegno (campi bloccati, riga «Sola lettura») e la guardia (delegazione degli eventi) la usano. Il flusso nel
// browser, con un visualizzatore vero, e' in test/e2e/viewer-panel.test.js; qui si fissa la regola e il COLLEGAMENTO fra i pezzi.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { PANEL_READONLY_ACTS, viewerBlocksPanelEvent, fieldLockKind } = require('../lib/viewer-lock.js');

const ROOT = path.join(__dirname, '..');
const leggi = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('la guardia: i tipi di evento che modificano un campo si fermano SEMPRE, il toggle delle sezioni passa', () => {
  for (const tipo of ['change', 'input', 'blur', 'focus', 'keydown', 'dragstart']) {
    assert.strictEqual(viewerBlocksPanelEvent(tipo, 'qualsiasi'), true, tipo + ' dal pannello e\' una modifica di un campo: si ferma');
    assert.strictEqual(viewerBlocksPanelEvent(tipo, PANEL_READONLY_ACTS[0]), true, tipo + ' si ferma anche con la chiave di un\'azione consentita (la lista vale solo per i click)');
  }
  assert.strictEqual(viewerBlocksPanelEvent('toggle', 'props-section'), false, 'aprire/chiudere una sezione a fisarmonica passa');
});

test('la guardia sui click: passa SOLO una azione della lista; una azione sconosciuta o nuova nasce BLOCCATA', () => {
  for (const a of PANEL_READONLY_ACTS) assert.strictEqual(viewerBlocksPanelEvent('click', a), false, a + ' e\' consentita');
  for (const a of ['node-delete', 'nets-add', 'vlan-clear-all', 'port-mode', 'snmp-poll', 'backup-mark-now', 'node-lock', 'hv-add-vm', 'vm-remove', 'azione-di-domani', '', undefined, null]) {
    assert.strictEqual(viewerBlocksPanelEvent('click', a), true, String(a) + ' si ferma (la lista e\' di quelle CONSENTITE: il resto e\' bloccato)');
  }
});

test('la lista delle azioni consentite e\' FISSATA: aggiungerne una e\' una decisione, non una svista', () => {
  // ⚠️ Prima di aggiungere una voce: leggere il suo gestore. Deve solo cambiare la selezione, aprire qualcosa o ridisegnare l'aspetto
  // del pannello — mai scrivere nello stato (`markDirty`, un campo del nodo, una richiesta al server). Poi si aggiorna questo elenco.
  assert.deepStrictEqual([...PANEL_READONLY_ACTS].sort(), [
    'ifh-open-port', 'link-seg-pick', 'mgmt-open', 'net-goto', 'prefix-expand', 'props-collapse-all', 'props-expand-all',
    'props-reset-sections', 'pw-toggle', 'vm-back', 'vm-mgmt-open', 'vm-open', 'wifi-assoc-open',
  ]);
  assert.ok(Object.isFrozen(PANEL_READONLY_ACTS), 'la lista e\' congelata: nessuno la allunga a runtime');
});

test('ogni azione consentita ESISTE ancora come click delegato (una voce rimasta dopo un ritiro non protegge niente)', () => {
  const sorgenti = fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => leggi('src/' + f)).join('\n');
  for (const a of PANEL_READONLY_ACTS) {
    assert.ok(new RegExp("['\"]" + a.replace(/[-]/g, '\\-') + "['\"]\\s*:").test(sorgenti), a + ': nessun gestore registrato con questa chiave in src/');
  }
});

test('come si blocca un campo: il TESTO in sola lettura (resta copiabile), tutto il resto disabilitato', () => {
  for (const ty of ['text', 'number', 'date', 'password', 'search', 'email', 'url', 'tel', 'time', '']) {
    assert.strictEqual(fieldLockKind('INPUT', ty), 'readonly', 'input ' + ty);
  }
  assert.strictEqual(fieldLockKind('TEXTAREA', ''), 'readonly');
  for (const ty of ['checkbox', 'radio', 'color', 'range', 'file', 'button', 'submit']) assert.strictEqual(fieldLockKind('input', ty), 'disabled', 'input ' + ty + ': readOnly per lui non esiste');
  assert.strictEqual(fieldLockKind('select', ''), 'disabled');
  assert.strictEqual(fieldLockKind('BUTTON', ''), 'disabled');
  assert.strictEqual(fieldLockKind('div', ''), null, 'un div non e\' un campo: lo spegne la classe, non la proprieta\'');
  assert.strictEqual(fieldLockKind(undefined, undefined), null);
});

test('il COLLEGAMENTO: la guardia sta nella delegazione PRIMA del gestore, e il blocco parte dal ruolo', () => {
  const del = leggi('src/app-delegation.js');
  const iGuardia = del.indexOf('_viewerBlocks(type, key, el)');
  const iGestore = del.indexOf('fn(el, ev);');
  assert.ok(iGuardia > 0 && iGestore > iGuardia, 'in _dispatch la guardia viene PRIMA di fn(el, ev)');
  assert.match(del, /viewerBlocksPanelEvent\(type, key\)/, 'la guardia chiede alla regola pura');
  assert.match(del, /closest\('#props-panel'\)/, 'la guardia vale solo dentro #props-panel: il resto dell\'app non cambia');
  assert.match(del, /classList\.contains\('viewer-mode'\)/, 'la guardia vale solo con body.viewer-mode');

  const auth = leggi('src/app-auth.js');
  const ramo = auth.slice(auth.indexOf("role === 'viewer'"), auth.indexOf('async function doLogout'));
  assert.match(ramo, /installViewerPanelLock\(\)/, '_applyRoleUI installa il blocco SOLO nel ramo del visualizzatore');
  assert.match(auth, /import \{ installViewerPanelLock \} from '\.\/app-viewer-lock\.js'/);

  const blocco = leggi('src/app-viewer-lock.js');
  assert.match(blocco, /new MutationObserver/, 'il pannello si riscrive spesso: l\'osservatore ribussa il blocco dopo ogni riscrittura');
  assert.match(blocco, /t\('props\.readOnly'\)/, 'la riga «Sola lettura» passa dall\'i18n');
});

test('la riga «Sola lettura» del pannello e\' tradotta, e dice la stessa cosa del Multisito', () => {
  const i18n = leggi('lib/i18n.js');
  assert.match(i18n, /'props\.readOnly': 'Sola lettura: serve un account amministratore per modificare\.'/);
  assert.match(i18n, /'props\.readOnly': 'Read-only: an administrator account is required to make changes\.'/);
});

'use strict';
// ============================================================
// VIEWER-LOCK — la regola dell'app in sola lettura per un visualizzatore (lib/viewer-lock.js)
// ============================================================
// Un account `viewer` guarda e basta. Il pannello a destra era scrivibile, e la planimetria e il rack pure: si digitava, si
// trascinava, si cancellava con Canc, si aggiungeva dalla libreria; il documento si segnava «modificato» in memoria e nessuno
// diceva che non sarebbe stato conservato. La regola — cosa resta vivo, cosa si ferma — sta in lib/viewer-lock.js ed e' PURA;
// il disegno (campi bloccati, comandi spenti, riga «Sola lettura») e la guardia (delegazione degli eventi + i punti in cui un
// gesto parte) la usano. I flussi nel browser, con un visualizzatore vero, sono in test/e2e/viewer-panel.test.js; qui si
// fissano la regola e il COLLEGAMENTO fra i pezzi.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { PANEL_READONLY_ACTS, VIEWER_OFF_ACTS, LOCKED_REGIONS_SELECTOR, viewerBlocksPanelEvent, viewerBlocksEvent, fieldLockKind } = require('../lib/viewer-lock.js');

const ROOT = path.join(__dirname, '..');
const leggi = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const sorgenti = () => fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => leggi('src/' + f)).join('\n');
const chiaveRegistrata = (src, k) => new RegExp("['\"]" + k.replace(/[-]/g, '\\-') + "['\"]\\s*:").test(src);
// il corpo di una funzione: da `function nome(` alla prima riga che inizia con `}` in colonna 0
const corpo = (src, nome) => {
  const i = src.search(new RegExp('(^|\\n)(export )?function ' + nome + '\\('));
  assert.ok(i >= 0, 'funzione ' + nome + ' non trovata');
  const j = src.indexOf('\n}', i);
  return src.slice(i, j + 2);
};

test('il pannello: i tipi di evento che modificano un campo si fermano SEMPRE, il toggle delle sezioni passa', () => {
  for (const tipo of ['change', 'input', 'blur', 'focus', 'keydown', 'dragstart']) {
    assert.strictEqual(viewerBlocksPanelEvent(tipo, 'qualsiasi'), true, tipo + ' dal pannello e\' una modifica di un campo: si ferma');
    assert.strictEqual(viewerBlocksPanelEvent(tipo, PANEL_READONLY_ACTS[0]), true, tipo + ' si ferma anche con la chiave di un\'azione consentita (la lista vale solo per i click)');
  }
  assert.strictEqual(viewerBlocksPanelEvent('toggle', 'props-section'), false, 'aprire/chiudere una sezione a fisarmonica passa');
});

test('il pannello: passa SOLO un click su una azione della lista; una azione sconosciuta o nuova nasce BLOCCATA', () => {
  for (const a of PANEL_READONLY_ACTS) assert.strictEqual(viewerBlocksPanelEvent('click', a), false, a + ' e\' consentita');
  for (const a of ['node-delete', 'nets-add', 'vlan-clear-all', 'port-mode', 'snmp-poll', 'backup-mark-now', 'node-lock', 'hv-add-vm', 'vm-remove', 'azione-di-domani', '', undefined, null]) {
    assert.strictEqual(viewerBlocksPanelEvent('click', a), true, String(a) + ' si ferma (la lista e\' di quelle CONSENTITE: il resto e\' bloccato)');
  }
});

test('la lista delle azioni consentite nel pannello e\' FISSATA: aggiungerne una e\' una decisione, non una svista', () => {
  // ⚠️ Prima di aggiungere una voce: leggere il suo gestore. Deve solo cambiare la selezione, aprire qualcosa o ridisegnare l'aspetto
  // del pannello — mai scrivere nello stato (`markDirty`, un campo del nodo, una richiesta al server). Poi si aggiorna questo elenco.
  assert.deepStrictEqual([...PANEL_READONLY_ACTS].sort(), [
    'backup-sheet-open', 'ifh-open-port', 'link-seg-pick', 'mgmt-open', 'net-goto', 'power-cable-goto', 'power-goto', 'prefix-expand', 'props-collapse-all', 'props-expand-all',
    'props-reset-sections', 'pw-toggle', 'support-sheet-open', 'vlan-expand', 'vm-back', 'vm-mgmt-open', 'vm-open', 'wifi-assoc-open',
  ]);
  assert.ok(Object.isFrozen(PANEL_READONLY_ACTS), 'la lista e\' congelata: nessuno la allunga a runtime');
  assert.ok(Object.isFrozen(VIEWER_OFF_ACTS), 'anche quella dei comandi spenti');
});

test('ogni azione consentita nel pannello ESISTE ancora come click delegato (una voce rimasta dopo un ritiro non protegge niente)', () => {
  const src = sorgenti();
  for (const a of PANEL_READONLY_ACTS) assert.ok(chiaveRegistrata(src, a), a + ': nessun gestore registrato con questa chiave in src/');
});

test('i comandi di scrittura dell\'ossatura (testata, rack, progetti, importazioni) si fermano OVUNQUE; il resto fuori dai contenitori passa', () => {
  for (const a of VIEWER_OFF_ACTS) {
    assert.strictEqual(viewerBlocksEvent('click', a, false), true, a + ' e\' un comando che scrive: si ferma anche fuori dal pannello');
    assert.strictEqual(viewerBlocksEvent('click', a, true), true, a + ' si ferma anche dentro');
  }
  for (const a of ['right-tab', 'zoom-floor', 'toggle-topology', 'overview-toggle', 'org-open', 'report-audit', 'una-azione-qualsiasi']) {
    assert.strictEqual(viewerBlocksEvent('click', a, false), false, a + ' e\' navigazione: fuori dai contenitori passa');
  }
  assert.strictEqual(viewerBlocksEvent('change', 'qualsiasi', false), false, 'fuori dai contenitori un change passa (un filtro, una ricerca)');
  assert.strictEqual(viewerBlocksEvent('change', 'qualsiasi', true), true, 'dentro un contenitore bloccato un change si ferma');
  assert.strictEqual(viewerBlocksEvent('click', 'vm-open', true), false, 'dentro, una azione consentita passa');
  assert.match(LOCKED_REGIONS_SELECTOR, /#props-panel/);
  assert.match(LOCKED_REGIONS_SELECTOR, /#automation-dropdown/, 'le impostazioni delle automazioni scrivono nel documento: sono un contenitore bloccato');
});

// Le azioni dell'ossatura che NON scrivono. Pinned: una `data-act` nuova nel file HTML non entra se qualcuno non la mette QUI
// (navigazione, chiusura di una finestra, apertura di un menu) o fra i comandi spenti nella regola.
const OSSATURA_NAVIGAZIONE = [
  'ai-clear', 'account-backdrop', 'account-close', 'account-open', 'ai-send', 'automation-menu-toggle', 'change-password', 'chpwd-backdrop', 'chpwd-close', 'chpwd-submit',
  'csv-backdrop', 'csv-close', 'dcim-backdrop', 'dcim-close', 'dcim-tab', 'dhcp-backdrop', 'dhcp-close', 'disc-backdrop', 'disc-close',
  'floor-fit', 'impexp-toggle', 'org-brand-toggle', 'lang-switch', 'lblexp-target', 'lib-strip', 'logout', 'mgmt-proto-backdrop', 'mgmt-proto-close', 'modal-resolve', 'ms-dock-toggle', 'org-open',
  'overview-toggle', 'palette-expand', 'palette-filter-clear', 'palette-group', 'pwd-notice-dismiss', 'storage-notice-dismiss', 'rack-face', 'rack-fit', 'rack-menu-toggle', 'rack-side',
  'rack-panel-toggle', 'report-audit', 'right-tab', 'search-clear', 'settings-backdrop', 'settings-close', 'settings-queue-toggle', 'settings-tab', 'sidebar-toggle', 'backup-sheet-open', 'support-sheet-open', 'ssbind-back',
  'ssbind-backdrop', 'ssbind-close', 'tk-copy', 'toggle-topology', 'tol-backdrop', 'tol-close', 'topo-crawl-backdrop', 'topo-crawl-close',
  'um-backdrop', 'um-close', 'um-switch-tab', 'user-menu-toggle', 'vm-backdrop', 'vm-close', 'zoom-floor', 'zoom-rack',
];

test('OGNI azione dell\'ossatura (netmapper.html) e\' classificata: scrive (spenta al visualizzatore) o non scrive — nessuna nasce senza una decisione', () => {
  const html = leggi('netmapper.html');
  const chiavi = [...new Set([...html.matchAll(/data-act="([a-z0-9-]+)"/g)].map((m) => m[1]))].sort();
  const spente = new Set(VIEWER_OFF_ACTS);
  const nav = new Set(OSSATURA_NAVIGAZIONE);
  const senza = chiavi.filter((k) => !spente.has(k) && !nav.has(k));
  assert.deepStrictEqual(senza, [], 'azioni nell\'HTML senza una classificazione (mettile fra i comandi che scrivono in lib/viewer-lock.js, o fra quelli di navigazione qui): ' + senza.join(', '));
  assert.deepStrictEqual(VIEWER_OFF_ACTS.filter((k) => nav.has(k)), [], 'una azione non puo\' essere insieme «scrive» e «navigazione»');
  const stantie = OSSATURA_NAVIGAZIONE.filter((k) => !chiavi.includes(k));
  assert.deepStrictEqual(stantie, [], 'voci di navigazione che non sono piu\' nell\'HTML: ' + stantie.join(', '));
  const fantasma = VIEWER_OFF_ACTS.filter((k) => !chiavi.includes(k));
  assert.deepStrictEqual(fantasma, [], 'comandi spenti che non sono piu\' nell\'HTML: ' + fantasma.join(', '));
});

test('ogni comando di scrittura dell\'ossatura ha ancora un gestore (una voce rimasta dopo un ritiro non protegge niente)', () => {
  const src = sorgenti();
  const html = leggi('netmapper.html');
  for (const a of VIEWER_OFF_ACTS) assert.ok(chiaveRegistrata(src, a) || html.includes('data-act="' + a + '"'), a + ': ne\' gestore ne\' elemento');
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
  assert.match(del, /viewerBlocksEvent\(type, key, dentro\)/, 'la guardia chiede alla regola pura');
  assert.match(del, /closest\(LOCKED_REGIONS_SELECTOR\)/, 'i contenitori bloccati sono quelli della regola');
  assert.match(del, /const cl = document\.body\.classList;/, 'la guardia legge le classi del body…');
  assert.match(del, /cl\.contains\('viewer-mode'\)/, '…vale con body.viewer-mode…');
  assert.match(del, /cl\.contains\('time-travel'\)/, '…e con body.time-travel (la pagina mostra il passato)');
  assert.match(del, /pastBlocksEvent\(type, key, dentro\)/, 'per il passato la regola e\' quella con l\'elenco in piu\'');

  const auth = leggi('src/app-auth.js');
  const ramo = auth.slice(auth.indexOf("role === 'viewer'"), auth.indexOf('async function doLogout'));
  assert.match(ramo, /installViewerLock\(\)/, '_applyRoleUI installa il blocco SOLO nel ramo del visualizzatore');
  assert.match(auth, /import \{ installViewerLock \} from '\.\/app-viewer-lock\.js'/);

  const blocco = leggi('src/app-viewer-lock.js');
  assert.match(blocco, /new MutationObserver/, 'i contenitori si riscrivono spesso: l\'osservatore ribussa il blocco dopo ogni riscrittura');
  assert.match(blocco, /t\('props\.readOnly'\)/, 'la riga «Sola lettura» passa dall\'i18n');
  assert.match(blocco, /'#?automation-dropdown'|automation-dropdown/, 'anche il popover delle automazioni e\' bloccato');
});

test('i PUNTI D\'INGRESSO di una modifica si chiedono «sono un visualizzatore?» come PRIMA cosa', () => {
  // Il mouse e i tasti non passano dalla delegazione: ogni gesto che cambia il progetto ha la sua guardia dove parte.
  const ptr = leggi('src/app-pointer.js');
  for (const nome of ['onDragStart', 'handleDrop', '_tryFinishLink']) {
    const c = corpo(ptr, nome);
    assert.ok(/isReadOnly\(\)/.test(c.split('\n').slice(0, 4).join('\n')), nome + ': la guardia sta nelle prime righe');
  }
  assert.match(corpo(ptr, '_startTouchHold'), /isReadOnly\(\)/, 'il dito non solleva un apparato');
  assert.match(corpo(ptr, 'handlePointerMove'), /\(!_holdReady \|\| isReadOnly\(\)\) && \(store\.dragNode \|\| store\.dragRack\)\) _dragBecomesPan\(\)/, 'il gesto che spostava un apparato diventa la panoramica della vista');
  const down = corpo(ptr, 'handlePointerDown');
  assert.match(down, /if\(RMB\)\{[\s\S]{0,120}isReadOnly\(\)\) return;/, 'il tasto destro su una porta non avvia un collegamento');
  assert.match(down, /if\(resize\)\{[\s\S]{0,120}isReadOnly\(\)\) return;/, 'la maniglia di una stanza non si afferra');

  const hist = leggi('src/app-history.js');
  for (const nome of ['undo', 'redo', 'markDirty']) assert.match(corpo(hist, nome), /isReadOnly\(\)\) return;/, nome + ': guardia');
  const app = leggi('src/app.js');
  assert.match(corpo(app, 'deleteNode'), /isReadOnly\(\)/, 'deleteNode');
  assert.match(corpo(app, 'deleteLink'), /isReadOnly\(\)\) return;/, 'deleteLink');
  assert.match(app, /e\.key==='s'\) \{ e\.preventDefault\(\); if\(!isReadOnly\(\)\) saveProject\(\)/, 'Ctrl+S non salva da un visualizzatore');
});

test('il segno «Sola lettura» sta accanto al percorso, e le due righe sono tradotte', () => {
  const sub = leggi('src/app-subbar.js');
  assert.match(sub, /if \(isViewer\(\)\) \{[\s\S]{0,400}t\('subbar\.readOnly'\)/, 'la barra mostra il segno a un visualizzatore');
  const i18n = leggi('lib/i18n.js');
  assert.match(i18n, /'props\.readOnly': 'Sola lettura: serve un account amministratore per modificare\.'/);
  assert.match(i18n, /'props\.readOnly': 'Read-only: an administrator account is required to make changes\.'/);
  assert.match(i18n, /'subbar\.readOnly': 'Sola lettura'/);
  assert.match(i18n, /'subbar\.readOnly': 'Read-only'/);
});

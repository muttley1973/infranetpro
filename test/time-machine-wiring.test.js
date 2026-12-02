'use strict';
// ============================================================
// TIME MACHINE — i COLLEGAMENTI (cio' che un test unitario di lib/ non vede)
// ============================================================
// La logica pura e' in test/time-machine.test.js e test/snapshot-retention.test.js; il comportamento nel browser in
// test/e2e/time-machine-flows.test.js. Qui si fissa che le GUARDIE che tengono sicuro il passato stiano dove devono: sono quelle che un
// giorno qualcuno potrebbe togliere «perche' tanto c'e' l'altra». Ognuna ha la sua prova nel browser (mutante), questa le ancora al
// sorgente cosi' un refactor che le sposta fa rosso invece di sparire.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const leggi = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
// Il corpo di una funzione (da «function nome» alla prima riga a margine che chiude), per guardare dentro UNA e non l'intero file.
const corpo = (src, nome) => {
  const i = src.search(new RegExp('(?:async )?function ' + nome + '\\b'));
  assert.ok(i >= 0, 'funzione ' + nome + ' non trovata');
  const j = src.indexOf('\n}', i);
  return src.slice(i, j + 2);
};
const { PAST_OFF_ACTS, VIEWER_OFF_ACTS, pastBlocksEvent, viewerBlocksEvent } = require('../lib/viewer-lock.js');
const { TM_SCALES } = require('../lib/time-machine.js');
const { _i18nDict } = require('../lib/i18n.js');

test('la regola del PASSATO: stesse liste del visualizzatore, piu\' quattro comandi', () => {
  assert.ok(Object.isFrozen(PAST_OFF_ACTS));
  assert.deepStrictEqual(PAST_OFF_ACTS.slice().sort(), ['assistant-open', 'snap-create', 'snap-restore', 'storia-clear']);
  assert.ok(!PAST_OFF_ACTS.includes('toggle-topology'), 'la topologia si VEDE anche nel passato (cablaggio e vicini salvati nella fotografia): a non partire e solo il suo aggiornamento, che interroga la rete di adesso');
  for (const a of PAST_OFF_ACTS) assert.ok(!VIEWER_OFF_ACTS.includes(a), a + ': un visualizzatore non e\' bloccato dalla stessa riga (il suo server lo rifiuta)');
  for (const a of PAST_OFF_ACTS) assert.strictEqual(pastBlocksEvent('click', a, false), true, a + ' si ferma nel passato, anche fuori dal pannello');
  for (const a of PAST_OFF_ACTS) assert.strictEqual(viewerBlocksEvent('click', a, false), false, a + ' per il visualizzatore resta com\'era');
  for (const a of VIEWER_OFF_ACTS) assert.strictEqual(pastBlocksEvent('click', a, false), true, a + ' vale anche nel passato');
  assert.strictEqual(pastBlocksEvent('click', 'overview-toggle', false), false, 'la navigazione resta viva');
  assert.strictEqual(pastBlocksEvent('change', 'assistant-open', false), false, 'l\'elenco in piu\' vale solo sul click');
  assert.strictEqual(pastBlocksEvent('input', 'qualunque', true), true, 'dentro il pannello tutto cio\' che non e\' consentito si ferma');
});

test('ogni comando dell\'elenco del passato ESISTE (un nome sbagliato non bloccherebbe niente)', () => {
  const html = leggi('netmapper.html');
  const src = fs.readdirSync(path.join(ROOT, 'src')).filter((f) => f.endsWith('.js')).map((f) => leggi('src/' + f)).join('\n');
  for (const a of PAST_OFF_ACTS) {
    const registrata = new RegExp("['\"]" + a + "['\"]\\s*:").test(src);
    assert.ok(registrata || html.includes('data-act="' + a + '"'), a + ': ne\' gestore ne\' elemento');
  }
});

test('saveProject: la guardia sul passato sta PRIMA di ogni scrittura', () => {
  const sp = corpo(leggi('src/app-core.js'), 'saveProject');
  const iGuardia = sp.indexOf('if (store._timeTravel) return;');
  const iScrive = sp.indexOf('apiFetch(');
  assert.ok(iGuardia > 0, 'la guardia c\'e\'');
  assert.ok(iScrive > iGuardia, 'e viene prima della PUT');
  assert.ok(iGuardia < sp.indexOf('dirtyEpoch()'), 'e prima di leggere l\'epoca');
});

test('il monitoraggio non gira mentre si guarda il passato', () => {
  const d = leggi('src/app-drift.js');
  assert.match(d, /isBlocked: \(\) => _driftRunning \|\| !!store\._snmpSyncing \|\| !!store\._timeTravel/, 'lo scheduler e\' bloccato: il giro resta DOVUTO e riparte da solo all\'uscita');
});

test('caricare un altro progetto congeda il passato PRIMA di sostituire lo stato', () => {
  const lp = corpo(leggi('src/app-core.js'), 'loadProject');
  const iAbbandona = lp.indexOf('store._timeTravel.abandon()');
  assert.ok(iAbbandona > 0, 'loadProject congeda il passato');
  assert.ok(iAbbandona < lp.indexOf('store.state = _migrateState(proj.state)'), '…prima di sostituire lo stato');
  assert.match(lp, /inp:project-loaded/, 'e avvisa la Time Machine che c\'e\' un progetto nuovo');
});

test('nel passato la topologia si VEDE (clic normale), ma NON si aggiorna dalla rete (clic destro: gestore inline, fuori dalla delegazione)', () => {
  const dt = corpo(leggi('src/app-topology-discover.js'), 'discoverTopology');
  assert.ok(dt.split('\n').slice(0, 6).join('\n').includes('store._timeTravel && force'), 'la guardia riguarda SOLO l\'aggiornamento (force) e sta nelle prime righe');
  assert.ok(!/if\(store\._timeTravel\) return;/.test(dt), 'non ferma piu\' anche il clic normale');
  const tt = leggi('src/app-time-travel.js');
  assert.match(tt, /store\.state = st;\s*_restoreTopoSession\(\)/, 'entrando, i vicini sono quelli salvati NELLA fotografia (topoCache), non quelli di adesso');
  assert.match(tt, /store\.state = vivo;[\s\S]{0,400}resetProjectRuntime\(\);[\s\S]{0,200}tt\.saved/, 'uscendo, prima si azzera il runtime e poi si rimette quello vivo: la topologia accesa nel passato non resta');
});

test('la delegazione conosce body.time-travel e la regola con l\'elenco in piu\'', () => {
  const d = leggi('src/app-delegation.js');
  assert.match(d, /classList;[\s\S]{0,200}contains\('time-travel'\)/);
  assert.match(d, /pastBlocksEvent\(type, key, dentro\)/);
});

test('i punti d\'ingresso di una modifica chiedono isReadOnly() (visualizzatore O passato), non isViewer()', () => {
  for (const f of ['src/app-pointer.js', 'src/app-history.js', 'src/app.js']) {
    const s = leggi(f);
    assert.match(s, /import \{ isReadOnly \} from ["']\.\/app-viewer-lock\.js["']/, f + ' importa isReadOnly');
    assert.ok(!/\bisViewer\(\)/.test(s), f + ' non chiede piu\' solo «sono un visualizzatore?»');
  }
});

test('il Salva su Annulla/fotografia: un Salva dentro i 10 minuti ottiene la sua fotografia a fine finestra', () => {
  const c = leggi('src/app-core.js');
  assert.match(c, /_trailingSnap/, 'la fotografia a fine finestra c\'e\'');
  const f = corpo(c, '_maybeSnapshotOnSave');
  assert.match(f, /store\._isDirty/, 'non fotografa uno stato sporco come «salvato»');
  assert.match(f, /store\._timeTravel/, 'ne\' mentre si guarda il passato');
  assert.match(f, /store\.currentProjectId !== pid/, 'ne\' dopo un cambio di progetto');
});

test('lo storico: l\'elenco delle fotografie porta i conteggi; la politica non e\' nell\'archivio a file', () => {
  assert.match(leggi('server/routes/history.js'), /listSnapshots\(id, \{ withCounts: true \}\)/);
  const st = leggi('server/history-store-fs.js');
  assert.match(st, /require\('\.\.\/lib\/snapshot-retention\.js'\)/, 'l\'archivio a file USA la politica di lib/');
  assert.ok(!/function _thinSnapshots/.test(st), 'e non ne ha una copia (un archivio SQLite chiamerebbe la stessa snapThin)');
  assert.ok(!/Date\.parse\(m\.at\)/.test(st), 'i timbri delle fotografie si leggono con tmParseAt (UTC), non con Date.parse');
});

test('la finestra Storia mostra i timbri in ora locale, partendo da UTC', () => {
  const a = corpo(leggi('src/app-audit.js'), '_fmtWhen');
  assert.match(a, /tmParseAt\(at\)/);
});

test('i testi: «Time Machine» e\' lo STESSO titolo in italiano e in inglese; ogni scala ha il suo nome in entrambe', () => {
  assert.strictEqual(_i18nDict.it['tm.title'], 'Time Machine');
  assert.strictEqual(_i18nDict.en['tm.title'], 'Time Machine');
  for (const s of TM_SCALES) for (const l of ['it', 'en']) assert.ok(_i18nDict[l]['tm.scale.' + s.k], 'tm.scale.' + s.k + ' (' + l + '): la chiave e\' costruita a pezzi, il test delle chiavi usate non la vede');
  const chiavi = (l) => Object.keys(_i18nDict[l]).filter((k) => k.startsWith('tm.')).sort();
  assert.deepStrictEqual(chiavi('it'), chiavi('en'), 'stesse chiavi tm.* nelle due lingue');
  for (const r of ['on-demand', 'pre-restore', 'save', 'manual', 'daily', 'pre-import', 'pre-adopt', 'pre-delete']) {
    assert.ok(_i18nDict.it['storia.reason.' + r] && _i18nDict.en['storia.reason.' + r], 'il motivo «' + r + '» e\' tradotto: la barra lo mostra');
  }
});

test('la pagina: la barra sta nella colonna della MAPPA (sotto di lei, allineata), non sotto tutta la pagina: il rack resta a tutta altezza', () => {
  const html = leggi('netmapper.html');
  const col = html.indexOf('id="floor-col"'), mappa = html.indexOf('id="floorplan"'), fineMappa = html.indexOf('</main>', mappa);
  const fineCol = html.indexOf('id="floor-rack-divider"');
  assert.ok(col > 0 && col < mappa, 'la mappa sta dentro la colonna centrale');
  assert.ok(html.indexOf('id="tm-div"') > fineMappa && html.indexOf('id="tm-div"') < fineCol, 'il bordo sta SOTTO la mappa, prima del divisore del rack');
  assert.ok(html.indexOf('id="time-machine"') > html.indexOf('id="tm-div"') && html.indexOf('id="time-machine"') < fineCol, 'e la barra dopo di lui, nella stessa colonna');
  assert.ok(html.indexOf('id="rack-view"') > fineCol, 'il rack e\' FUORI dalla colonna: non perde altezza');
  assert.ok(html.indexOf('id="tm-div"') < html.indexOf('id="modal-root"'), 'prima dei modali');
  assert.ok(/#floor-col \{[^}]*flex-direction:\s*column/.test(leggi('styles/03-layout.css')), 'la colonna e\' una colonna flex (mappa che cresce, barra sotto)');
  assert.ok(html.includes('/styles/14-time-machine.css'), 'il foglio di stile e\' collegato');
  const css = leggi('styles/14-time-machine.css');
  for (const sel of ['body.view-overview #tm-div', 'body.view-multisite #tm-div', 'body.viewer-mode #tm-div', 'body.time-travel .past-off', 'max-height:680px']) assert.ok(css.includes(sel), 'il CSS contiene «' + sel + '»');
  assert.ok(leggi('styles/README.md').includes('14-time-machine.css'), 'e il README degli stili la elenca');
});

test('main.js carica i due moduli, il viaggio PRIMA della barra', () => {
  const m = leggi('src/main.js');
  const a = m.indexOf("import './app-time-travel.js'"), b = m.indexOf("import './app-time-machine.js'");
  assert.ok(a > 0 && b > a);
});

test('i moduli del tempo si agganciano a `document`, MAI a `window` al caricamento: il DOM finto dei test non ha window.addEventListener', () => {
  // Un solo `window.addEventListener(...)` a livello di modulo faceva cadere il caricamento dell'app in ogni test che la carica (594 rossi).
  for (const f of ['src/app-time-machine.js', 'src/app-time-travel.js', 'src/app-time-changes.js', 'src/app-time-detail.js']) {
    const righe = leggi(f).split('\n').filter((r) => /^\S/.test(r) && /window\.addEventListener\(/.test(r));
    assert.deepStrictEqual(righe, [], f + ': un ascoltatore su window a livello di modulo rompe lo smoke di tutta l\'app');
  }
});

test('la legenda del passato sta nell INTESTAZIONE della finestra Time Machine, dopo la sintesi e prima di LIVE, con quadratini PIENI (non tratteggiati) — non nella striscia ne nella sotto-header', () => {
  const css = leggi('styles/14-time-machine.css');
  const righe = css.split('\n').filter((r) => r.startsWith('.tm-legend') || r.startsWith('body.tt-learned .tm-legend'));
  assert.ok(righe.length >= 8, 'le regole della legenda ci sono');
  assert.ok(!righe.some((r) => /dashed|border:/.test(r)), 'i quadratini della legenda non hanno bordo ne\' tratteggio: sono pieni');
  assert.ok(righe.filter((r) => /background:var\(--(text-muted|active-color|fault-color|idle-color)\)/.test(r)).length >= 4, 'e hanno un colore di fondo: grigio, verde, rosso, ambra');
  assert.ok(righe.some((r) => r.includes('.tm-legend::before')), 'un filo verticale la separa dalla sintesi');
  assert.ok(!css.includes('body.tt-learned') && !/classList\.(toggle|add|remove)\([^)]*'tt-learned'/.test(leggi('src/app-time-changes.js') + leggi('src/app-time-travel.js')), '«completato dal Sync» non e nella legenda: la sua tinta si spiega nella scheda Cambiamenti, accanto alla spunta');
  assert.ok(/\.tm-sum \{ flex:0 100 auto/.test(css) && css.includes('.tm-head .tm-now { margin-left:auto'), 'la legenda sta a sinistra, subito dopo la sintesi; LIVE resta a destra');
  const tm = leggi('src/app-time-machine.js');
  const head = corpo(tm, '_renderHead');
  assert.ok(head.indexOf('id="tm-sum"') < head.indexOf('class="tm-legend"') && head.indexOf('class="tm-legend"') < head.indexOf('id="tm-now"'), 'dopo la sintesi, prima del pulsante LIVE');
  assert.ok(/\(past \? '<div class="tm-legend"/.test(head), 'solo guardando il passato');
  assert.ok(!leggi('src/app-time-travel.js').includes('tt-legend') && !leggi('src/app-subbar.js').includes('msb-legend'), 'non e piu ne nella striscia ne nella sotto-header');
  const js = leggi('src/app-time-travel.js');
  assert.ok(!js.includes('tt-sub') && !js.includes('tt-since'), 'e la striscia non ha piu la riga «Da allora»: la frase e il suggerimento del pulsante Elenco');
});

test('il dettaglio: ogni nome di campo, di area e di ruolo ha il suo testo in italiano E in inglese', () => {
  const T = require('../lib/time-machine.js');
  const chiavi = new Set([...Object.values(T.TM_FIELD_LABELS), ...Object.values(T.TM_AREA_LABELS).filter(Boolean), ...Object.values(T.TM_ROLE_LABELS)]);
  assert.ok(chiavi.size > 60, 'il censimento dei nomi e quello vero: ' + chiavi.size);
  for (const k of chiavi) for (const lang of ['it', 'en']) assert.ok(typeof _i18nDict[lang][k] === 'string' && _i18nDict[lang][k].length, lang + ': manca ' + k);
  // un nome che il codice del dettaglio chiede per chiave letterale esiste anch'esso
  for (const k of ['tm.chg.title', 'tm.chg.learned', 'tm.chg.learnedTip', 'tm.chg.nodes', 'tm.chg.cables', 'tm.chg.other', 'tm.chg.empty', 'tm.chg.locate', 'tm.chg.readTag', 'tm.chg.card', 'tm.chg.more', 'tm.chg.yes', 'tm.chg.no', 'tm.chg.kindLearned', 'tm.chg.port', 'tm.chg.goTip', 'tm.chg.tabTip', 'tm.list', 'tab.changes', 'tm.chg.cable', 'tm.listTip', 'tm.nodesLearned1', 'tm.nodesLearnedN', 'tm.otherMod1', 'tm.otherModN']) {
    for (const lang of ['it', 'en']) assert.ok(_i18nDict[lang][k], lang + ': manca ' + k);
  }
});

test('le VM nel confronto: tutto cio\' che l\'export toglie (misure e credenziali) NON viene confrontato ne\' mostrato', () => {
  // Le VM non hanno ancora una classifica propria (lib/project-format.js lo dice): l'elenco di cio' che non si guarda e' la stessa cautela dell'export.
  // Se l'export comincia a togliere un campo in piu' dalle VM, il confronto deve toglierlo anch'esso: qui rosso, non un segreto nel dettaglio.
  const fmt = leggi('lib/project-format.js');
  const dallExport = new Set([...fmt.matchAll(/delete vm\.(\w+)/g)].map((m) => m[1]).concat([...fmt.matchAll(/redactSecretBag\(vm\.(\w+)\)/g)].map((m) => m[1])));
  assert.ok(dallExport.size >= 4, 'ho trovato cio\' che l\'export toglie dalle VM: ' + [...dallExport]);
  const { TM_VM_SKIP } = require('../lib/time-machine.js');
  for (const k of dallExport) assert.ok(TM_VM_SKIP.has(k), 'l\'export toglie vm.' + k + ' ma il confronto delle VM lo guarderebbe');
});

test('renderProps avvisa la scheda dei cambiamenti SOLO guardando il passato; uscire dal passato chiude e dimentica l\'elenco', () => {
  const p = leggi('src/app-properties.js');
  assert.ok(/if\(store\._timeTravel\)\s*document\.dispatchEvent\(new CustomEvent\('inp:props-rendered'\)\)/.test(corpo(p, 'renderProps')), 'l\'avviso parte solo nel passato: nessun costo nel resto del tempo');
  assert.ok(leggi('src/app-time-changes.js').includes("document.addEventListener('inp:props-rendered'"), 'e la scheda lo ascolta');
  assert.ok(/resetChanges\(\)/.test(corpo(leggi('src/app-time-travel.js'), '_ripulisci')), 'uscire dal passato (o cambiare progetto) chiude l\'elenco');
});

test('l\'elenco dei cambiamenti e la QUARTA scheda del pannello destro (nascosta fuori dal passato); il pulsante «Elenco» sta con gli altri della striscia', () => {
  const html = leggi('netmapper.html');
  assert.ok(/id="tab-changes"[^>]*\bhidden\b/.test(html), 'la scheda c e nell HTML e parte nascosta');
  assert.ok(html.indexOf('id="tab-changes"') > html.indexOf('id="tab-ai"') && html.indexOf('id="tab-changes"') < html.indexOf('id="props-panel-wrap"'), 'dopo Rack, Proprieta e Assistente, dentro la barra delle schede');
  assert.ok(/id="changes-panel-wrap"[\s\S]*id="tt-changes"/.test(html), 'e il suo pannello contiene l elenco');
  assert.ok(leggi('styles/04-floor-rack.css').includes('.right-tab[hidden]'), 'senza questa regola il display:flex del tema mostrerebbe sempre la scheda');
  const tabs = leggi('src/app-props-tabs.js');
  assert.ok(tabs.includes("getElementById('tab-changes')") && tabs.includes("tab==='changes'") && tabs.includes("'inp:right-tab'"), 'switchRightTab conosce la quarta scheda e avvisa a ogni cambio');
  const ch = leggi('src/app-time-changes.js');
  assert.ok(ch.includes("document.addEventListener('inp:right-tab'") && !/window\.addEventListener/.test(ch), 'e l elenco si disegna quando tocca a lui, senza importare switchRightTab da qui in senso inverso');
  const js = leggi('src/app-time-travel.js');
  const att = js.slice(js.indexOf('class="tt-actions"'));
  assert.ok(att.indexOf('data-tt="list"') > 0 && att.indexOf('data-tt="list"') < att.indexOf('data-tt="only"') && att.indexOf('data-tt="only"') < att.indexOf('data-tt="restore"') && att.indexOf('data-tt="restore"') < att.indexOf('data-tt="back"'), 'ordine dei pulsanti: Elenco, Solo cambiamenti, Ripristina, Torna al live (l azione principale per ultima, all angolo)');
  assert.ok(/keepChangesTab\(\(\) => renderAll\(\)\)/.test(corpo(js, '_toggleOnly')), 'un ridisegno con un elemento selezionato non butta fuori dalla scheda Cambiamenti');
  const css = leggi('styles/14-time-machine.css');
  assert.ok(/\.tt-banner \{[^}]*flex-wrap:wrap/.test(css.replace(/\n\s+/g, ' ')), 'la striscia va a capo invece di sovrapporre il testo ai bottoni');
  assert.ok(css.includes('.tt-banner .tt-actions') && css.includes('#floor-col[data-tm-compact] .tt-banner .tt-lbl'), 'i pulsanti vanno a capo insieme, e a icona sotto gli 860 px');
});

test('andare al campo: ogni famiglia di campi ha il suo attributo nel pannello Proprieta, e il nome e l eccezione', () => {
  const ch = leggi('src/app-time-changes.js');
  for (const a of ['data-nfield', 'data-field', 'data-pfield', 'data-lprop', 'data-vm-field']) assert.ok(ch.includes("'" + a + "'"), a);
  assert.ok(ch.includes('[data-change="floor-id"]'), 'l input «Nome / ID» non ha data-nfield: ha il suo gestore');
  // gli attributi esistono davvero nei pannelli (se un pannello li rinomina, questa prova diventa rossa invece di non trovare piu niente)
  assert.ok(/data-nfield="/.test(leggi('src/app-properties-node.js')) && /data-pfield="/.test(leggi('src/app-properties-port.js')) && /data-lprop="/.test(leggi('src/app-properties-link.js')) && /data-vm-field="/.test(leggi('src/app-properties-vm.js')));
  assert.ok(/data-change="floor-id"/.test(leggi('src/app-properties-node-devices.js')), 'il gestore del nome esiste (i device da pianta lo usano)');
});

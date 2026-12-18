'use strict';
// ============================================================
// STORIA — il CESTINO: azzerare la lista della scheda in vista (Modifiche, Verifiche, Ripristino)
// ============================================================
// Il comportamento nel browser sta in test/e2e/time-machine-flows.test.js («E2E Storia»); quello dell'archivio in
// test/history-store-fs.test.js. Qui si fissano i COLLEGAMENTI che un refactor potrebbe sciogliere in silenzio: chi puo' chiamare la DELETE,
// chi scrive la traccia, che il pulsante sparisca per chi guarda soltanto, che i testi esistano in entrambe le lingue.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const leggi = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const { _i18nDict } = require('../lib/i18n.js');
const { ACTION_LABELS, ACTION_LABELS_EN } = require('../lib/audit-log.js');
const { PAST_OFF_ACTS } = require('../lib/viewer-lock.js');
const { createFsHistoryStore } = require('../server/history-store-fs.js');

test('le tre DELETE esistono, sono SOLO per amministratori, e ognuna lascia la sua traccia scritta dal SERVER', () => {
  const r = leggi('server/routes/history.js');
  for (const p of ['audit', 'timeline', 'snapshots']) {
    assert.ok(new RegExp("router\\.delete\\('/api/projects/:id/history/" + p + "', auth\\.requireCap\\('history\\.delete'\\)").test(r), 'DELETE ' + p + ': solo admin');
  }
  const trace = r.slice(r.indexOf('function _clearTrace'), r.indexOf("router.delete('/api/projects/:id/history/audit'"));
  assert.ok(trace.includes('_user(req)') && trace.includes("action: 'history-clear'") && trace.includes('buildAuditEntry'), 'la riga la timbra il server: utente di sessione, azione, ora autorevole');
  assert.ok(!/user:\s*req\.body/.test(trace) && !/ts:\s*req\.body/.test(trace), 'autore e ora NON si prendono dal corpo della richiesta');
  assert.ok(trace.includes('.slice(0, 200)'), 'il testo del client si taglia: e solo descrizione');
  assert.ok(trace.includes('store.saveAudit(id, foldAudit(store.readAudit(id), [entry]))'), 'e si aggiunge al giornale (unione), non lo sostituisce');
  // ogni DELETE ELIMINA (via lo store) e POI scrive la traccia: per le Modifiche la traccia resta da sola, per le altre si aggiunge
  for (const [p, fn] of [['audit', 'clearAudit'], ['timeline', 'clearTimeline'], ['snapshots', 'clearSnapshots']]) {
    const i = r.indexOf("router.delete('/api/projects/:id/history/" + p + "'");
    const corpo = r.slice(i, r.indexOf('\n});', i));
    assert.ok(corpo.indexOf('store.' + fn + '(id)') > 0 && corpo.indexOf('store.' + fn) < corpo.indexOf('_clearTrace('), p + ': prima si elimina, poi si lascia la traccia');
  }
});

test('l\'interfaccia dello store ha le tre funzioni, e il contratto in testa al file le elenca (un backend SQLite le deve avere)', () => {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-clr-'));
  const st = createFsHistoryStore({ baseDir });
  for (const fn of ['clearTimeline', 'clearSnapshots', 'clearAudit']) assert.strictEqual(typeof st[fn], 'function', fn);
  const testa = leggi('server/history-store-fs.js').split('const fs = require')[0];
  for (const fn of ['clearSnapshots', 'clearTimeline', 'clearAudit']) assert.ok(testa.includes(fn), 'il contratto cita ' + fn);
});

test('il pulsante: a destra della riga delle schede, nascosto a chi guarda soltanto (visualizzatore o passato), spento a lista vuota', () => {
  const a = leggi('src/app-audit.js');
  assert.ok(/data-act="storia-clear" id="storia-clear" data-tip-pos="left" style="margin-left:auto"/.test(a), 'a destra (margin-left:auto) nella riga delle schede, col suggerimento a sinistra (a destra verrebbe tagliato dalla finestra)');
  const set = a.slice(a.indexOf('function _setClearBtn'), a.indexOf('function _clearActiveTab'));
  assert.ok(set.includes("(isReadOnly() || !canDo('history.delete')) ? 'none' : ''"), 'nascosto se la pagina e di sola lettura, o se manca il permesso di cancellare la Storia');
  assert.ok(set.includes('b.disabled = !(n > 0)'), 'spento se non c e niente da azzerare (o la lista non e ancora arrivata)');
  const clr = a.slice(a.indexOf('function _clearActiveTab'), a.indexOf('function _auditEnsureOverlay') > 0 ? a.length : a.length);
  assert.ok(/if\(isReadOnly\(\) \|\| !store\.currentProjectId\) return;/.test(clr), 'anche il gesto, non solo il pulsante, rifiuta in sola lettura');
  assert.ok(clr.includes('showConfirm('), 'si chiede conferma PRIMA di cancellare');
  assert.ok(clr.indexOf('showConfirm(') < clr.indexOf("method:'DELETE'"), 'la DELETE sta DENTRO la conferma');
  assert.ok(clr.includes("new CustomEvent('inp:history-cleared')"), 'avvisa la Time Machine');
  assert.ok(leggi('src/app-time-machine.js').includes("document.addEventListener('inp:history-cleared'"), 'e la Time Machine rilegge');
  assert.ok(PAST_OFF_ACTS.includes('storia-clear'), 'nel passato il comando e fermo anche dalla delegazione');
  assert.ok(/registerClickActions\(\{[\s\S]*'storia-clear':\s*\(\) => _clearActiveTab\(\)/.test(a), 'e il comando esiste');
});

test('i numeri della conferma vengono dalla lista che si vede: il giornale intero (non filtrato), le Verifiche con «+» se sono tagliate, le fotografie con quante hanno un nome', () => {
  const a = leggi('src/app-audit.js');
  assert.ok(a.includes('_clearInfo.audit = log.length'), 'giornale: TUTTE le voci, anche quelle che il filtro nasconde');
  assert.ok(/_clearInfo\.more = rows\.length >= _TL_VIEW_MAX \? '\+' : ''/.test(a), 'Verifiche: se la lista e tagliata a 500, il numero dice «500+»');
  assert.ok(/_clearInfo\.named = rows\.filter\(m => m && m\.label\)\.length/.test(a), 'fotografie: quante hanno un nome');
});

test('testi: ogni chiave del cestino esiste in italiano e in inglese; l\'azione «history-clear» ha etichetta in entrambe le lingue e un\'icona', () => {
  const a = leggi('src/app-audit.js');
  const chiavi = [...a.matchAll(/'(storia\.clear\.[A-Za-z]+)'/g)].map((m) => m[1]);
  const tutte = new Set(chiavi.concat(['storia.clear.done', 'storia.clear.failed', 'audit.act.history-clear']));
  assert.ok(tutte.size >= 12, 'le chiavi trovate sono quelle vere: ' + tutte.size);
  for (const k of tutte) for (const lang of ['it', 'en']) assert.ok(typeof _i18nDict[lang][k] === 'string' && _i18nDict[lang][k].length, lang + ': manca ' + k);
  assert.ok(ACTION_LABELS['history-clear'] && ACTION_LABELS_EN['history-clear'], 'etichette per il PDF e il CSV, in tutte e due le lingue');
  assert.ok(/'history-clear':'fa-trash'/.test(a), 'icona nella lista');
  for (const k of ['storia.clear.confirmTimeline', 'storia.clear.confirmSnaps', 'storia.clear.confirmAudit']) {
    for (const lang of ['it', 'en']) assert.ok(!/\b\d+ (righe|voci|fotografie|rows|entries|snapshots)\b/.test(_i18nDict[lang][k]), lang + ' ' + k + ': niente «1 righe»: il numero va in forma «voci: N»');
  }
});

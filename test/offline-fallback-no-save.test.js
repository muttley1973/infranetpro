'use strict';
// ============================================================
// Il ripiego «offline» non deve poter sovrascrivere il progetto vero
// ============================================================
// `_initApp` fissa `store.currentProjectId` sul primo progetto PRIMA di caricarlo. Se il caricamento fallisce
// (file illeggibile, 5xx), il ripiego mostra lo stato Demo ma l'id restava quello vero: il primo salvataggio
// partiva senza `If-Match` (nessun ETag, `loadProject` non era riuscito) e il server lo accettava — il progetto
// reale diventava il Demo. La prova legge il sorgente perche' `_initApp` vive nel bundle del browser: guarda che
// il ramo di ripiego SPEGNA l'id (e l'ETag) prima di mostrare lo stato Demo, e che `saveProject` esca senza id.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-core.js'), 'utf8');

test('il ramo catch di _initApp azzera id ed ETag PRIMA di _loadDefaultLocal', () => {
  const catchAt = SRC.indexOf("console.warn('Server non disponibile:'");
  assert.ok(catchAt > 0, 'il ripiego non e\' piu\' dove lo cerco: aggiorna la prova, non toglierla');
  const resto = SRC.slice(catchAt, catchAt + 900);
  const iId = resto.indexOf('store.currentProjectId = null');
  const iEtag = resto.indexOf('_projectEtag = null');
  const iDemo = resto.indexOf('_loadDefaultLocal()');
  assert.ok(iId >= 0, 'l\'id del progetto vero resta in piedi nel ripiego');
  assert.ok(iEtag >= 0, 'l\'ETag resta in piedi nel ripiego');
  assert.ok(iDemo > iId && iDemo > iEtag, 'prima si spegne il progetto, poi si mostra il Demo');
});

test('saveProject non scrive niente senza un progetto corrente', () => {
  const at = SRC.indexOf('export async function saveProject');
  assert.ok(/if \(!store\.currentProjectId\) return;/.test(SRC.slice(at, at + 200)));
});

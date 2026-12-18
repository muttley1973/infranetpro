'use strict';
// L'aggancio «una Verifica è finita → avviso» nel browser. Il browser non gira qui: si guarda che il filo ci sia e che non porti niente di troppo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const leggi = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('la Verifica avvisa il server DOPO aver scritto lastVerify, con l\'esito di prima preso PRIMA di sovrascriverlo', () => {
  const src = leggi('src', 'app-drift.js');
  const iPrev = src.indexOf('const prevVerify = store.state.lastVerify');
  const iSet = src.indexOf('store.state.lastVerify = {');
  const iHook = src.indexOf('notifyVerifyDone(prevVerify, store.state.lastVerify)');
  assert.ok(iPrev > 0 && iSet > iPrev && iHook > iSet, 'prima si legge l\'esito di prima, poi si scrive il nuovo, poi si avvisa');
  assert.match(src, /import \{ notifyVerifyDone \} from '\.\/app-notify\.js'/);
});

test('l\'avviso manda solo il progetto, i due esiti e la lingua: niente nomi di apparati, indirizzi o segreti', () => {
  const src = leggi('src', 'app-notify.js');
  assert.match(src, /JSON\.stringify\(\{ project: _projectName\(\), prev: prev \|\| null, next, lang:/);
  assert.match(src, /role === 'admin'/, 'la rotta è dell\'amministratore: gli altri non la chiamano');
  assert.match(src, /store\._timeTravel/, 'il passato non si racconta');
  assert.ok(!/state\.nodes|\.ip\b|community|password/i.test(src.replace(/\/\/.*$/gm, '')), 'nessun dato di rete nel corpo');
});

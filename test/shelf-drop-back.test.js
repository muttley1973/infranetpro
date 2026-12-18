'use strict';
// «RIPORTATO INDIETRO»: il messaggio di un device rilasciato fuori da ogni bersaglio dice SOLO dove quel device può davvero andare.
// Prima diceva sempre «planimetria o area Importa VM», anche per un apparato che sta su un ripiano e non può essere una VM.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { dropBackKey } = require('../lib/shelf.js');
const { _i18nDict: D } = require('../lib/i18n.js');

const ENDPOINT = { isFloor: true, hasIP: true };                       // può essere una VM
const HOST = { isFloor: true, hostsVms: true, hasIP: true };           // un host non diventa una VM
const PASSIVO = { isFloor: true, isPassive: true, hasIP: false };      // un passivo senza IP nemmeno

test('la chiave dice i bersagli veri: planimetria sempre, ripiano se ci sta, Importa VM se può diventare una VM', () => {
  assert.equal(dropBackKey(ENDPOINT, false), 'hv.dropBack.vm');
  assert.equal(dropBackKey(ENDPOINT, true), 'hv.dropBack.shelfVm');
  assert.equal(dropBackKey(HOST, true), 'hv.dropBack.shelf', 'un host sta su un ripiano ma non è una VM');
  assert.equal(dropBackKey(HOST, false), 'hv.dropBack.plan');
  assert.equal(dropBackKey(PASSIVO, false), 'hv.dropBack.plan');
  assert.equal(dropBackKey(undefined, false), 'hv.dropBack.plan', 'un tipo ignoto non promette l\'area VM');
});

test('le quattro frasi esistono in italiano e in inglese e nominano solo ciò che dicono', () => {
  for (const lang of ['it', 'en']) {
    const m = (k) => D[lang]['hv.dropBack.' + k];
    for (const k of ['plan', 'shelf', 'vm', 'shelfVm']) assert.ok(typeof m(k) === 'string' && m(k).length > 20, lang + ' ' + k);
    assert.ok(!/VM/.test(m('plan')) && !/VM/.test(m('shelf')), lang + ': senza VM possibile, niente «Importa VM»');
    assert.ok(/VM/.test(m('vm')) && /VM/.test(m('shelfVm')));
    assert.ok(!/ripian|shel/i.test(m('plan')) && !/ripian|shel/i.test(m('vm')), lang + ': senza ripiano possibile, niente ripiano');
    assert.ok(/ripian|shel/i.test(m('shelf')) && /ripian|shel/i.test(m('shelfVm')));
  }
});

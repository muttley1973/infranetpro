'use strict';
// La scheda di un apparato sul ripiano ha UN filetto solo, in ogni stato (selezionata, assente, in errore SNMP, in conflitto):
// il bordo da 1px. Un secondo anello interno (`inset 0 0 0 1px`) accanto al bordo si leggeva come un doppio filetto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

test('scheda sul ripiano: nessuna regola aggiunge un secondo anello interno accanto al bordo', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'styles', '04-floor-rack.css'), 'utf8');
  const regole = css.split('}').filter((r) => /\.shelf-tile\.shelf-dev[.\w-]*\s*\{/.test(r));
  assert.ok(regole.length >= 5, 'le regole di stato della scheda ci sono');
  const doppie = regole.filter((r) => /inset\s+0\s+0\s+0\s+\d+px/.test(r)).map((r) => r.trim().split('{')[0]);
  assert.deepEqual(doppie, [], 'anello interno accanto al bordo: ' + doppie.join(', '));
});

'use strict';
// Il retro di un telaio modulare riusa gli SLOT dichiarati sul frontale (una scheda non si dichiara due volte) e li disegna con la STESSA grafica.
// Il disegno è nel renderer del rack (DOM): qui si fissano le regole sul codice, come per le altre superfici del retro.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const leggi = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('il retro disegna le schede del telaio con la STESSA funzione del frontale, senza stato né cavi', () => {
  const core = leggi('src/app-render-core.js');
  assert.match(core, /chassis-rear[^;]*chassisHtml\(normalizeChassis\(n\)[^;]*_chassisRearPortUnit/s, 'stesso `chassisHtml` del frontale, con una porta solo da vedere');
  const unit = core.slice(core.indexOf('function _chassisRearPortUnit'), core.indexOf('function _chassisPortUnit'));
  assert.doesNotMatch(unit, /data-pid/, 'sul retro la porta non porta id: i cavi e lo stato stanno sul frontale');
  assert.match(unit, /uplink/, 'la gabbia argento di SFP e QSFP c\'è anche qui');
});

test('con gli slot dichiarati le schede del retro non si ripetono come moduli, e ingressi e ventole di partenza stanno nella fascia in basso', () => {
  const vista = leggi('src/app-rear-view.js');
  assert.match(vista, /export function rearChassisBand/);
  assert.match(vista, /_CARD_MODULES = \['line-card', 'supervisor', 'blank-card'\]/, 'le tre famiglie di schede');
  assert.match(vista, /faceOf\(r\.item\) === f && !\(band && _isCardModule\(r\.item\)\)/, 'le schede-modulo si saltano se ci sono gli slot');
  assert.match(vista, /p\.y = band\.y/, 'gli ingressi di partenza scendono nella fascia');
  assert.match(vista, /pos\[i\] = \{ x: pos\[i\]\.x, y: band\.y \}/, 'e così le voci del retro');
});

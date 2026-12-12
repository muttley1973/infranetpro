'use strict';
// La FACCIA di un elemento del retro (ingresso, console, USB, ventola, modulo, altra porta): «fronte» o «retro». Nei telai veri alimentatori e
// ventole stanno a volte davanti (Catalyst 9400: tutto servibile dal fronte), a volte dietro. Dichiarata, mai dedotta; l'assenza è il retro.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../lib/power-inlets.js');
const R = require('../lib/rear-items.js');
const leggi = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('la faccia: solo «front» si scrive, ogni altra cosa è il retro (il campo manca)', () => {
  const inl = P.normalizeInlets({ powerInlets: [{ type: 'iec-60320-c14', face: 'front' }, { type: 'iec-60320-c14', face: 'rear' }, { type: 'iec-60320-c14', face: 'sopra' }, { type: 'iec-60320-c14' }] });
  assert.deepEqual(inl.map((i) => i.face), ['front', undefined, undefined, undefined]);
  assert.ok(!('face' in inl[1]), 'il retro è l\'assenza del campo');
  const items = R.normalizeRearItems({ rearItems: [{ kind: 'fan', type: 'fan-40', face: 'front' }, { kind: 'fan', type: 'fan-40', face: 'rear' }, { kind: 'usb', type: 'usb-a' }] });
  assert.deepEqual(items.map((i) => i.face), ['front', undefined, undefined]);
});

test('il disegno sceglie per faccia, e i gesti non sono più solo del retro', () => {
  const vista = leggi('src/app-rear-view.js');
  assert.match(vista, /export const faceOf = /);
  assert.match(vista, /filter\(o => faceOf\(o\.inlet\) === f\)/, 'gli ingressi si disegnano sulla loro faccia');
  assert.match(vista, /rearChassisBand\(n, face\)/, 'la fascia del telaio dipende dalla faccia');
  const core = leggi('src/app-render-core.js');
  assert.match(core, /rearInletsHtml\(n,rackUPx\(\),_fb,'front'\)\+rearItemsHtml\(n,rackUPx\(\),sU,_fb,'front'\)/, 'sul fronte si disegnano gli elementi dichiarati lì');
  const ptr = leggi('src/app-rear-pointer.js');
  assert.match(ptr, /niente cavo di alimentazione dal fronte/, 'dal fronte si sposta e si seleziona, ma il cavo parte dal retro');
  assert.match(ptr, /rackFace\(\) !== 'rear' && !store\._rearSel/, 'Canc toglie anche un elemento del fronte selezionato');
  const lib = leggi('src/app-rear-library.js');
  assert.match(lib, /face: rackFace\(\) === 'rear' \? 'rear' : 'front'/, 'dalla libreria nasce sulla faccia che si guarda');
});

test('la scheda Retro ha la scelta Fronte / Retro per ogni elemento', () => {
  const sc = leggi('src/app-properties-node-devices.js');
  assert.match(sc, /_faceFieldHtml\('power-inlet-field'/, 'per gli ingressi');
  assert.match(sc, /_faceFieldHtml\('rear-item-field'/, 'per console, USB, ventole, moduli e altre porte');
  assert.match(sc, /if\(value === 'front'\) inlet\.face = 'front'; else delete inlet\.face;\s*delete inlet\.x; delete inlet\.y;/, 'cambiando faccia la posizione trascinata riparte da quella di partenza');
});

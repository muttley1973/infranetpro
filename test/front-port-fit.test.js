'use strict';
// ============================================================================
// La porta del frontale prende la PIU' GRANDE misura che ci sta nel suo apparato
// ============================================================================
// Il calcolo lo fa il CSS (container query); la lib dice solo i numeri che il CSS non puo' sapere. Qui si difende la lib e il legame fra lib,
// renderer e CSS (un `.css` non si importa da Node: vale la ricetta della casa, un test che legge i file). La misura vera, nel browser, su una
// griglia di configurazioni, sta in test/e2e/port-size-fit.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const F = require('../lib/front-port-fit.js');

const leggi = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
const W = 242;   // la larghezza utile del frontale a zoom 1 (misurata)

test('la larghezza dei blocchi laterali: niente SFP né MGMT = 0; cresce con le colonne SFP, con i gruppi e con la MGMT', () => {
  assert.equal(F.frontPortSideWidth([], 0, false), 0);
  assert.equal(F.frontPortSideWidth(undefined, undefined), 0);
  assert.equal(F.frontPortSideWidth([], 1, false), 14, 'la MGMT da sola');
  const uno = F.frontPortSideWidth([2], 0, false), due = F.frontPortSideWidth([4], 0, false), tre = F.frontPortSideWidth([6], 0, false);
  assert.ok(uno < due && due < tre, 'una colonna ogni due SFP');
  assert.ok(F.frontPortSideWidth([2, 2], 0, false) > F.frontPortSideWidth([4], 0, false), 'due gruppi si distanziano');
  assert.equal(F.frontPortSideWidth([4], 1, false), F.frontPortSideWidth([4], 0, false) + 14, 'la MGMT si somma');
  assert.ok(F.frontPortSideWidth([8], 0, true) < F.frontPortSideWidth([8], 0, false), 'l\'«ultra denso» ha celle SFP più strette');
  assert.equal(F.frontPortSideWidth([0, -3, 'x'], 0, false), 0, 'conteggi spuri non contano');
});

test('i numeri per il CSS: porte per fila, spazio fra le celle, massimo per i 1U e per i 2U+', () => {
  const a = F.frontPortFit({ rowLen: 24, sizeU: 1 });
  assert.deepEqual([a.per, a.gap, a.cap, a.minCell, a.side], [24, 1, 9, 5, 0], 'una fila lunga: spazio di 1 px');
  assert.equal(F.frontPortFit({ rowLen: 12, sizeU: 1 }).gap, 2, 'una fila corta respira: 2 px (lo stesso `breathGap` del renderer)');
  for (const u of [1, 2, 3, undefined]) assert.equal(F.frontPortFit({ rowLen: 12, sizeU: u }).cap, 9, 'la misura massima è la STESSA in ogni apparato (' + u + 'U)');
  assert.equal(F.frontPortFit({}).per, 1, 'niente dati: una porta, non NaN');
});

test('la cella che il CSS calcolerà: la più grande che ci sta, tra il minimo e il massimo', () => {
  const cella = (o) => F.frontPortCell(F.frontPortFit(o), W);
  assert.equal(cella({ rowLen: 12, sizeU: 1 }), 9, '1U da 24: il massimo (LED 8)');
  assert.equal(cella({ rowLen: 12, sizeU: 2 }), 9, '2U da 24: la STESSA misura del 1U da 24 (LED 8)');
  assert.equal(cella({ rowLen: 4, sizeU: 1 }), cella({ rowLen: 12, sizeU: 2 }), 'pochi porte e tante: stessa porta finché ci stanno');
  assert.equal(cella({ rowLen: 24, sizeU: 1 }), 8, '1U da 48: LED 7 (prima 5)');
  assert.equal(cella({ rowLen: 24, sizeU: 1, sfpGroups: [4] }), 7, '1U da 48 con 4 SFP: LED 6');
  assert.equal(cella({ rowLen: 32, sizeU: 2 }), 6, 'un 2U da 64 porte ci stava a 7 px solo sforando: ora LED 5');
  assert.equal(cella({ rowLen: 48, sizeU: 2 }), 5, 'un 2U da 96 non ci sta: il minimo, e il test e2e lo segnala');
  // Mai sotto il minimo, mai sopra il massimo, qualunque cosa si chieda.
  for (const rowLen of [1, 8, 16, 24, 32, 48, 80]) for (const sizeU of [1, 2, 4]) for (const sfp of [[], [4], [8, 4]]) {
    const c = cella({ rowLen, sizeU, sfpGroups: sfp, mgmtCount: 1, ultraDense: sfp.length > 1 });
    assert.ok(c >= F.FRONT_PORT_MIN_CELL && c <= 9, `${rowLen}/${sizeU}U/${JSON.stringify(sfp)} → ${c}`);
  }
  // Più porte per fila non fanno mai la porta più grande.
  let prec = 99;
  for (let n = 1; n <= 60; n++) { const c = cella({ rowLen: n, sizeU: 2 }); assert.ok(c <= prec, 'non cresce con le porte'); prec = c; }
});

test('lib/front-port-fit.js è logica pura: niente DOM, niente archivio del browser', () => {
  const src = leggi('lib/front-port-fit.js').replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(src, /\b(document|localStorage|sessionStorage|fetch)\b/);
});

test('il renderer dà i numeri al CSS e il CSS li usa: `.fit-ports` con --per, --side, --cap, --fgap; il cassetto ottico no', () => {
  const rc = leggi('src/app-render-core.js'), css = leggi('styles/04-floor-rack.css');
  assert.match(rc, /import \{ frontPortFit \} from '\.\.\/lib\/front-port-fit\.js'/);
  assert.match(rc, /const _fit = _slotLay \? null : frontPortFit\(/, 'il cassetto ottico (slot) non ha la dimensione dinamica');
  assert.match(rc, /--per:\$\{_fit\.per\};--side:\$\{_fit\.side\}px;--cap:\$\{_fit\.cap\}px;--fgap:\$\{_fit\.gap\}px;/);
  assert.equal((rc.match(/\$\{fitCls\}/g) || []).length, 3, 'le tre forme del frontale (una fila · due file · con blocchi SFP/MGMT) portano .fit-ports');
  assert.match(css, /\.rack-ports\.fit-ports \{ container-type:inline-size; \}/);
  // la variabile sta sui FIGLI: una container query misura l'ANTENATO, e il frontale è il contenitore
  assert.match(css, /\.rack-ports\.fit-ports > \* \{\s*--rack-port-cell: clamp\(5px, round\(down, calc\(\(100cqw - var\(--side, 0px\) - 14px - \(var\(--per, 1\) - 1\) \* var\(--fgap, 1px\)\) \/ var\(--per, 1\)\), 1px\), var\(--cap, 9px\)\);/);
  assert.match(css, /\.rack-ports\.fit-ports \.rack-port-unit \.port-led:not\(\.sfp-slot\)[^{]*\{ width:calc\(var\(--rack-port-cell\) - 1px\) !important;/);
  assert.match(css, /\.rack-ports\.dense-xl\.compact-1u \.port-num, \.rack-ports\.fit-ports \.port-num \{ font-size:3px;/, 'il numero di porta è a 3px in OGNI apparato: uguale, così la porta non sembra più piccola dove le porte sono poche');
  assert.match(css, /compact-1u:not\(\.dense-xl\):not\(\.fit-ports\) \.port-num \{ font-size:4px;/, 'il 4px resta solo per i frontali senza dimensione dinamica');
  // le righe SFP seguono la porta rame (stesse orizzontali): un row-gap per ramo, in funzione della cella
  for (const ramo of ['rack-ports-sfp-layout', 'rack-ports-sfp-layout.compact-1u', 'rack-ports-sfp-layout.dense-xxl', 'rack-ports-sfp-layout.dense-xxl.compact-1u.dense-xl'])
    assert.ok(css.includes('.rack-ports.fit-ports.' + ramo + ' .rack-sfp-side { row-gap:max(0px, calc('), 'row-gap dell\'SFP in funzione della cella: ' + ramo);
});

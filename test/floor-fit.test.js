'use strict';
// ============================================================
// «VEDI TUTTO» in planimetria, e l'apertura di un progetto mai inquadrato (lib/floor-fit.js), più il suo collegamento.
// ============================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { floorBounds, floorFit, isFactoryView, cutOffAtFactory, FIT_MIN_ZOOM } = require('../lib/floor-fit.js');
const I18N = require('../lib/i18n.js')._i18nDict;

const leggi = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const box = (x, y, w, h) => ({ x, y, w, h });
const VISTA = { w: 800, h: 600 };

// Dove finisce un riquadro di tela sullo schermo con la vista v.
const aSchermo = (b, v) => ({ x1: v.x + b.x * v.zoom, y1: v.y + b.y * v.zoom, x2: v.x + (b.x + b.w) * v.zoom, y2: v.y + (b.y + b.h) * v.zoom });

test('il riquadro d\'insieme ignora ciò che non si misura (nascosto, non numerico)', () => {
  assert.deepEqual(floorBounds([box(10, 20, 30, 40), box(100, -5, 10, 10), box(999, 999, 0, 0), box(NaN, 0, 5, 5), null]), box(10, -5, 100, 65));
  assert.equal(floorBounds([]), null);
  assert.equal(floorBounds([box(1, 1, 0, 0)]), null);
  assert.equal(floorBounds(undefined), null);
});

test('«vedi tutto»: tutto sta dentro i margini, centrato', () => {
  const scene = [box(0, 0, 400, 300), box(2600, 1700, 200, 100)];
  const margini = { top: 80, right: 24, bottom: 60, left: 24 };
  const v = floorFit(scene, VISTA, margini);
  const r = aSchermo(floorBounds(scene), v);
  assert.ok(r.x1 >= margini.left - 1 && r.y1 >= margini.top - 1, JSON.stringify(r));
  assert.ok(r.x2 <= VISTA.w - margini.right + 1 && r.y2 <= VISTA.h - margini.bottom + 1, JSON.stringify(r));
  assert.ok(Math.abs((r.x1 - margini.left) - (VISTA.w - margini.right - r.x2)) <= 2, 'centrato in orizzontale');
  assert.ok(Math.abs((r.y1 - margini.top) - (VISTA.h - margini.bottom - r.y2)) <= 2, 'centrato in verticale');
  assert.ok(v.zoom < 1);
});

test('poche cose non si INGRANDISCONO: 100%, al centro', () => {
  const v = floorFit([box(5000, 5000, 100, 50)], VISTA);
  assert.deepEqual(v, { x: -4650, y: -4725, zoom: 1 });
});

test('una scena enorme non scende sotto il pavimento dello zoom a mano; senza niente o senza finestra: null', () => {
  assert.equal(floorFit([box(0, 0, 1e6, 1e6)], VISTA).zoom, FIT_MIN_ZOOM);
  assert.equal(floorFit([], VISTA), null);
  assert.equal(floorFit([box(0, 0, 10, 10)], { w: 0, h: 0 }), null);
  assert.equal(floorFit([box(0, 0, 10, 10)], { w: 100, h: 100 }, { top: 60, bottom: 60 }), null);
});

test('vista di fabbrica: assente o {0,0,1}; una vista scelta non lo è', () => {
  for (const v of [undefined, null, {}, { x: 0, y: 0, zoom: 1 }]) assert.equal(isFactoryView(v), true, JSON.stringify(v));
  for (const v of [{ x: 1, y: 0, zoom: 1 }, { x: 0, y: -3, zoom: 1 }, { x: 0, y: 0, zoom: 0.5 }]) assert.equal(isFactoryView(v), false, JSON.stringify(v));
});

test('all\'apertura si inquadra solo se qualcosa resta fuori', () => {
  assert.equal(cutOffAtFactory([box(10, 10, 100, 100)], VISTA), false);
  assert.equal(cutOffAtFactory([box(750, 10, 100, 100)], VISTA), true, 'oltre il bordo destro');
  assert.equal(cutOffAtFactory([box(10, 550, 100, 100)], VISTA), true, 'oltre il bordo basso');
  assert.equal(cutOffAtFactory([box(-40, 10, 100, 100)], VISTA), true, 'a sinistra dell\'origine');
  assert.equal(cutOffAtFactory([box(10, -40, 100, 100)], VISTA), true, 'sopra l\'origine');
  assert.equal(cutOffAtFactory([], VISTA), false);
});

test('il collegamento: il comando c\'è, l\'apertura non marca il progetto come modificato, le parole esistono', () => {
  const html = leggi('netmapper.html');
  assert.equal((html.match(/data-act="floor-fit"/g) || []).length, 2, 'la percentuale e il bottone');
  const zoom = leggi('src/app-search-zoom-rack.js');
  assert.match(zoom, /'floor-fit':\s*\(\)\s*=>\s*\{\s*if\s*\(fitFloor\(\)\)\s*markDirty\(\);\s*\}/);
  const apertura = zoom.slice(zoom.indexOf('export function frameFloorOnOpen'), zoom.indexOf('function handleFloorZoom'));
  assert.ok(apertura.length > 100, 'trovata la funzione');
  assert.doesNotMatch(apertura, /markDirty/, 'aprire non è modificare');
  const core = leggi('src/app-core.js');
  const carica = core.slice(core.indexOf('async function loadProject('), core.indexOf('export function applyRestoredState'));
  assert.match(carica, /requestAnimationFrame\(frameFloorOnOpen\)/);
  for (const lingua of ['it', 'en']) for (const k of ['floor.fitTip', 'floor.fitAria']) assert.ok(I18N[lingua][k], lingua + ' ' + k);
});

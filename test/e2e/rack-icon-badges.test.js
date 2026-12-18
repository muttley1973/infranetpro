'use strict';
// L'icona dell'armadio in planimetria: il totale degli apparati sta in alto a destra e il «+N» dei ripiani subito SOTTO, sempre a destra
// (il «!» della topologia sta a sinistra: non si tocca con nessuno dei due).
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('icona del rack: il «+N» dei ripiani sta sotto il totale, a destra, senza sovrapporsi', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      Object.assign(state, { racks: [{ id: 'r1', name: 'R', sizeU: 12, x: 520, y: 140 }], currentRack: 'r1', links: [], ports: {},
        nodes: [{ id: 'sw', type: 'switch', name: 'SW', ports: 8, rackId: 'r1', rackU: 10, sizeU: 1 }] });
      _invalidateIdx(); _renderAllNow();
      // lo stesso pulsante che disegna buildShelfCounts()
      const i = document.querySelector('.floor-rack-icon'); const b = document.createElement('button');
      b.type = 'button'; b.className = 'floor-shelf-count'; b.textContent = '+1'; i.appendChild(b);
    });
    const r = await page.evaluate(() => {
      const box = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom }; };
      return { icon: box('.floor-rack-icon'), tot: box('.floor-rack-badge'), shelf: box('.floor-shelf-count') };
    });
    const cx = (b) => (b.l + b.r) / 2;
    assert.ok(cx(r.shelf) > cx(r.icon), 'il «+N» dei ripiani sta a destra del centro, sotto il totale');
    assert.ok(r.shelf.t > r.tot.t, 'e sotto il totale');
    assert.ok(cx(r.tot) > cx(r.icon), 'il totale sta a destra del centro');
    assert.ok(r.shelf.r <= r.tot.l || r.shelf.b <= r.tot.t || r.shelf.l >= r.tot.r || r.shelf.t >= r.tot.b, 'i due non si sovrappongono');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

test('topologia: il «!» dei cavi inferiti dentro un armadio sta sull\'angolo a SINISTRA dell\'icona (a destra sta il totale)', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      Object.assign(state, { racks: [{ id: 'r1', name: 'R', sizeU: 12, x: 520, y: 140 }], currentRack: 'r1', ports: {},
        nodes: [{ id: 'sw', type: 'switch', name: 'SW', ports: 8, rackId: 'r1', rackU: 10, sizeU: 1 }, { id: 'pp', type: 'patchpanel', name: 'PP', ports: 8, rackId: 'r1', rackU: 8, sizeU: 1 }],
        links: [{ id: 'l1', src: 'sw-1', dst: 'pp-1', autoLinked: true, protocol: 'MAC' }] });
      _invalidateIdx(); _renderAllNow();
      window._topoVisible = true; window._viewMode = 'topology'; renderTopoOverlay();
    });
    await page.waitForSelector('.topo-rack-alert', { timeout: 5000 });
    const r = await page.evaluate(() => {
      const c = (el) => { const b = el.getBoundingClientRect(); return (b.left + b.right) / 2; };
      return { alert: c(document.querySelector('.topo-rack-alert')), rack: c(document.querySelector('.floor-rack')), icon: c(document.querySelector('.floor-rack-icon')) };
    });
    assert.ok(r.alert < r.rack, 'il «!» sta a sinistra del centro dell\'armadio (non a destra, sopra il totale)');
    assert.ok(r.alert < r.icon, 'e a sinistra dell\'icona');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

'use strict';
// Import CSV dei dispositivi: le colonne `rackU` e `sizeU` si leggono (prima l'intestazione in minuscolo le faceva ignorare), un posto
// occupato non si sovrappone, e un numero fuori misura tiene fuori la riga e lo dice. Collaudo 2.20.0.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('CSV: rackU, sizeU e numeri fuori misura', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => { state = _buildDefaultState(); _migrateState(state); state.nodes = []; state.racks = []; state.links = []; state.ports = {}; _invalidateIdx(); _renderAllNow(); });
    const csv = ['name,type,rack,rackU,sizeU,ports', 'SW-A,switch,CSV,5,2,24', 'SW-B,switch,CSV,5,1,8', 'SW-C,switch,CSV,9,1,-5', 'SW-D,switch,CSV,10,1,100000'].join('\n');
    await page.evaluate((v) => { const a = document.getElementById('csv-textarea'); a.value = v; a.dispatchEvent(new Event('input', { bubbles: true })); }, csv);
    await page.evaluate(() => document.querySelector('[data-act="csv-import"]').click());
    const n = await page.evaluate(() => Object.fromEntries(state.nodes.map((x) => [x.name, { u: x.rackU, s: x.sizeU, p: x.ports }])));
    assert.deepEqual(n['SW-A'], { u: 5, s: 2, p: 24 });
    assert.ok(n['SW-B'] && n['SW-B'].u !== 5 && n['SW-B'].u !== 6, 'il posto occupato non si sovrappone: ' + JSON.stringify(n['SW-B']));
    assert.equal(n['SW-C'], undefined, 'porte negative: riga fuori');
    assert.equal(n['SW-D'], undefined, 'porte fuori misura: riga fuori');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

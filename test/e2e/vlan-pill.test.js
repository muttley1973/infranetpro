'use strict';
// La VLAN e' una pillola (pallino colorato + «VLAN 10») dove e' nominata: qui nei riquadri del pannello di destra, colore e larghezza uguali.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('VLAN: la pillola nei riquadri della colonna destra', { skip: SKIP }, async (t) => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
      state.vlanNames = { 1: 'default', 10: 'DATA', 20: 'VOIP', 99: 'MGMT' };
      state.vlanColors = { 1: '#8b949e', 10: '#22d3ee', 20: '#c084fc', 99: '#f87171' };
      state.selType = null; selType = null; selId = null;
      _renderAllNow(); switchRightTab('props'); renderProps();
    });
    await page.waitForSelector('#props-panel .ptile');

    await t.test('il riquadro «Reti e VLAN» mostra ogni VLAN come pillola col suo colore', async () => {
      const righe = await page.$$eval('#props-panel .ptile[data-area="nets"] .ptile-row .vlan-pill', (p) => p.map((x) => [x.textContent.trim(), x.querySelector('.vlan-dot').style.backgroundColor]));
      assert.deepEqual(righe.map((r) => r[0]), ['VLAN 1', 'VLAN 10', 'VLAN 20', 'VLAN 99']);
      assert.ok(righe.every((r) => r[1]), 'ogni pallino ha il suo colore');
      assert.equal(new Set(righe.map((r) => r[1])).size, 4, 'quattro colori diversi');
    });

    await t.test('le pillole di tutte le righe hanno la stessa larghezza', async () => {
      const w = await page.$$eval('#props-panel .ptile[data-area="nets"] .ptile-k .vlan-pill', (p) => p.map((x) => Math.round(x.getBoundingClientRect().width)));
      assert.ok(w.length >= 4);
      assert.equal(new Set(w).size, 1, 'larghezze: ' + w.join(','));
    });

    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

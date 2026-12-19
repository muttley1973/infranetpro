'use strict';
// «Reti e VLAN»: l'indirizzo di una rete IPv4 non si tronca a pannello stretto, nemmeno con due icone dei tipi sulla VLAN: cade la barra
// d'occupazione (per tutte le righe), non l'indirizzo. Collaudo 2.20.0: «192.168.10.0…».
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Reti e VLAN: l\'indirizzo IPv4 si legge intero a 1400 px, con due icone dei tipi', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
      state.vlanNames = { 10: 'DATA' }; state.vlanColors = { 10: '#22d3ee' };
      state.ipam = { vlans: {}, prefixes: [{ cidr: '192.168.10.0/24', vlan: 10 }, { cidr: '10.255.255.0/24', vlan: null }] };
      toggleMgmtVlan(10); toggleVoiceVlan(10);
      selType = null; selId = null; _renderAllNow(); switchRightTab('props'); renderProps();
      document.querySelector('#props-panel details[data-section="floor-nets"]').open = true;
    });
    await page.waitForSelector('#props-panel .net-prow-cidr');
    const r = await page.$$eval('#props-panel .net-prow-cidr', (e) => e.map((x) => [x.textContent.trim(), x.scrollWidth <= x.clientWidth + 1]));
    assert.deepEqual(r.filter((x) => !x[1]), [], 'indirizzi troncati: ' + JSON.stringify(r));
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

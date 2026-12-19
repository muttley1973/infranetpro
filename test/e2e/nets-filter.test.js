'use strict';
// «Reti e VLAN»: la ricerca (rete, numero o nome della VLAN, nome) e le tre pillole «Tutte» / «VLAN senza rete» / «Reti senza VLAN» con il conteggio.
// Il filtro e' solo vista: non scrive nel progetto, e una pillola a zero non si mostra.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Reti e VLAN: ricerca e pillole di filtro', { skip: SKIP }, async (t) => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    const SEC = '#props-panel details[data-section="floor-nets"]';
    await page.evaluate(() => {
      state.vlanNames = { 20: 'VOIP', 40: 'Guest' };
      state.vlanColors = { 20: '#c084fc', 30: '#39d353', 40: '#f87171' };
      state.ipam = { vlans: {}, prefixes: [
        { cidr: '10.10.20.0/24', vlan: 20, name: 'Telefoni' },
        { cidr: '10.10.30.0/24', vlan: 30 },
        { cidr: '172.16.0.0/16', vlan: null, name: 'Lab' },
      ] };
      selType = null; selId = null; _renderAllNow(); switchRightTab('props'); renderProps();
      const d = document.querySelector('#props-panel details[data-section="floor-nets"]'); if (d) d.open = true;
    });
    await page.waitForSelector(SEC + ' .nets-search input');
    const cidrs = () => page.$$eval(SEC + ' .net-prow-cidr', (e) => e.map((x) => x.textContent.trim()));
    const vlanOnly = () => page.$$eval(SEC + ' .vlan-prow', (e) => e.length);
    const pills = () => page.$$eval(SEC + ' .nets-fpill', (e) => e.map((x) => x.textContent.replace(/\s+/g, ' ').trim()));

    await t.test('le pillole portano il conteggio, e ognuna a zero non si mostra', async () => {
      const p = await pills();
      assert.ok(p[0].startsWith('Tutte'), p.join('|'));
      assert.ok(p.some((x) => x.startsWith('VLAN senza rete')), 'ci sono VLAN senza rete (40 e la 1 di default)');
      assert.ok(p.some((x) => x.startsWith('Reti senza VLAN 1')), 'una rete senza VLAN');
    });

    await t.test('la ricerca trova per indirizzo, nome della rete, numero e nome della VLAN, e tiene il fuoco', async () => {
      await page.click(SEC + ' .nets-search input');
      await page.keyboard.type('172.16');
      assert.deepEqual(await cidrs(), ['172.16.0.0/16']);
      assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.matches('[data-input="nets-search"]')), true, 'il fuoco resta nel campo');
      await page.fill(SEC + ' .nets-search input', 'voip');
      assert.deepEqual(await cidrs(), ['10.10.20.0/24']);
      await page.fill(SEC + ' .nets-search input', '30');
      assert.deepEqual(await cidrs(), ['10.10.30.0/24']);
      await page.fill(SEC + ' .nets-search input', 'guest');
      assert.deepEqual(await cidrs(), []);
      assert.equal(await vlanOnly(), 1, 'la VLAN senza rete si trova per nome');
      await page.fill(SEC + ' .nets-search input', 'zzz');
      assert.equal(await page.$$eval(SEC + ' .nets-fnone', (e) => e.length), 1, 'nessun risultato lo dice');
      await page.fill(SEC + ' .nets-search input', '');
      assert.equal((await cidrs()).length, 3);
    });

    await t.test('«Reti senza VLAN» e «VLAN senza rete» tolgono il tipo di riga che non c\'entra', async () => {
      await page.click(SEC + ' .nets-fpill[data-mode="noVlan"]');
      assert.deepEqual(await cidrs(), ['172.16.0.0/16']);
      assert.equal(await vlanOnly(), 0);
      await page.click(SEC + ' .nets-fpill[data-mode="vlanOnly"]');
      assert.deepEqual(await cidrs(), []);
      assert.ok(await vlanOnly() >= 1);
      await page.click(SEC + ' .nets-fpill[data-mode="all"]');
      assert.equal((await cidrs()).length, 3);
    });

    await t.test('il filtro non scrive nel progetto', async () => {
      const before = await page.evaluate(() => JSON.stringify(state.ipam));
      await page.fill(SEC + ' .nets-search input', 'lab');
      await page.fill(SEC + ' .nets-search input', '');
      assert.equal(await page.evaluate(() => JSON.stringify(state.ipam)), before);
    });

    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

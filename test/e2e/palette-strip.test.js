'use strict';
// La libreria a striscia col mouse vero: la partenza, le due frecce, un gruppo aperto sopra la mappa, il trascinamento,
// la libreria sparita e la scelta ricordata.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('libreria a striscia: frecce, gruppo, trascinamento, sparita, memoria', { skip: SKIP }, async (t) => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    // la libreria non deve «stringersi sotto gli occhi»: all'avvio nessuna animazione sulla sua larghezza
    await page.addInitScript(() => document.addEventListener('transitionrun', (e) => { if (e.target && e.target.id === 'sidebar-left') window.__libreriaAnimata = true; }, true));
    const animata = () => page.evaluate(() => !!window.__libreriaAnimata);
    const pronta = async () => {
      await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
      await page.waitForLoadState('networkidle');
    };
    await page.goto(srv.baseURL);
    await pronta();
    const larga = () => page.evaluate(() => Math.round(document.getElementById('sidebar-left').getBoundingClientRect().width));
    const gruppiVisibili = () => page.$$eval('#sidebar-left .palette-group', (g) => g.filter((x) => x.getBoundingClientRect().height > 0).map((x) => x.dataset.paletteGroup));
    const attendiLarga = (atteso) => page.waitForFunction((w) => { const l = document.getElementById('sidebar-left').getBoundingClientRect().width; return w > 200 ? l > 200 : Math.round(l) === w; }, atteso);
    const stringi = '#sidebar-collapse-btn', allarga = '#sidebar-expand-btn';
    const frecce = async () => [await page.isVisible(stringi), await page.isVisible(allarga)];

    await t.test('si parte dalla striscia, con le due frecce', async () => {
      assert.equal(await larga(), 68);
      assert.equal(await animata(), false, 'nasce gia\' a striscia');
      assert.equal(await page.isVisible('#lib-strip'), true);
      assert.deepEqual(await gruppiVisibili(), []);
      assert.deepEqual(await frecce(), [true, true]);
    });

    await t.test('niente barra di scorrimento in basso, neanche in una finestra bassa', async () => {
      for (const height of [900, 600, 420]) {
        await page.setViewportSize({ width: 1440, height });
        const m = await page.evaluate(() => { const e = document.getElementById('lib-strip'); return { sw: e.scrollWidth, cw: e.clientWidth }; });
        assert.ok(m.sw <= m.cw, `a ${height} la striscia sborda in larghezza: ${JSON.stringify(m)}`);
      }
      await page.setViewportSize({ width: 1440, height: 900 });
    });

    await t.test('un gruppo apre solo il suo elenco', async () => {
      await page.click('.lib-strip-btn[data-val="floor_net"]');
      assert.deepEqual(await gruppiVisibili(), ['floor_net']);
      await page.click('.lib-strip-btn[data-val="floor_net"]');
      assert.deepEqual(await gruppiVisibili(), [], 'un secondo clic richiude');
    });

    await t.test('un gruppo rimasto chiuso nella libreria intera dalla striscia si vede lo stesso; Esc chiude', async () => {
      await page.evaluate(() => document.querySelector('.palette-group[data-palette-group="floor_net"]').classList.add('collapsed'));
      await page.click('.lib-strip-btn[data-val="floor_net"]');
      // `isVisible` non basta: un gruppo chiuso ha le tessere trasparenti e alte zero nel loro contenitore
      await page.waitForFunction(() => { const b = document.querySelector('.strip-pick .palette-group-body'); return b && b.getBoundingClientRect().height > 40 && getComputedStyle(b).opacity === '1'; }, null, { timeout: 4000 });
      await page.keyboard.press('Escape');
      assert.deepEqual(await gruppiVisibili(), []);
    });

    await t.test('dall\'elenco aperto si trascina sulla mappa', async () => {
      const quanti = () => page.evaluate(() => state.nodes.filter((n) => n.type === 'ap').length);
      const prima = await quanti();
      await page.click('.lib-strip-btn[data-val="floor_net"]');
      await page.dragAndDrop('#sidebar-left .equip-item[data-type="ap"]', '#floor-col', { targetPosition: { x: 600, y: 400 } });
      await page.waitForFunction((n) => state.nodes.filter((x) => x.type === 'ap').length === n + 1, prima);
    });

    await t.test('un clic sulla mappa richiude l\'elenco; «Cerca» e «Moduli» aprono la loro parte', async () => {
      await page.mouse.click(700, 600);
      assert.deepEqual(await gruppiVisibili(), []);
      await page.click('.lib-strip-btn[data-val="search"]');
      assert.equal(await page.evaluate(() => document.activeElement.id), 'palette-search');
      assert.ok((await gruppiVisibili()).length >= 5, 'cerca: ' + JSON.stringify(await gruppiVisibili()));
      await page.click('.lib-strip-btn[data-val="rear"]');
      assert.ok((await gruppiVisibili()).every((g) => g.startsWith('rear_')), 'moduli: ' + JSON.stringify(await gruppiVisibili()));
      await page.click('.lib-strip-btn[data-val="floor_endpoints"]');
      assert.deepEqual(await gruppiVisibili(), ['floor_endpoints']);
    });

    await t.test('«‹» la fa sparire del tutto, e la mappa prende il posto; resta sparita dopo il ricaricamento', async () => {
      const mappa = () => page.evaluate(() => Math.round(document.getElementById('floor-col').getBoundingClientRect().left));
      await page.click(stringi); await attendiLarga(0);
      assert.equal(await page.isVisible('#lib-strip'), false);
      assert.equal(await mappa(), 0, 'la mappa parte dal bordo della finestra');
      assert.deepEqual(await frecce(), [false, true]);
      await page.reload(); await pronta();
      assert.equal(await larga(), 0);
      await page.click(allarga); await attendiLarga(68);
      assert.equal(await page.isVisible('#lib-strip'), true);
    });

    await t.test('«›» porta la libreria intera, ricordata; «‹» torna alla striscia', async () => {
      await page.click(allarga); await attendiLarga(288);
      assert.equal(await page.isVisible('#lib-strip'), false);
      assert.ok((await gruppiVisibili()).length >= 5, 'i gruppi tornano tutti');
      assert.deepEqual(await frecce(), [true, false]);
      await page.reload(); await pronta();
      assert.ok(await larga() > 200);
      assert.equal(await animata(), false, 'anche la scelta salvata si applica senza animazione');
      await page.click(stringi); await attendiLarga(68);
    });

    assert.deepEqual(errs, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});

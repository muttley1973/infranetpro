'use strict';
// Nella Sintesi ogni riquadro e' cliccabile e porta alla SCHEDA della sua colonna (LAN · Verifica · Espansione); da li' si torna alla Sintesi.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Sintesi: il clic su un riquadro porta alla scheda corrispondente', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof toggleOverview === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => { localStorage.removeItem('infranet.ov.lens'); });
    await page.click('#btn-overview');
    await page.waitForSelector('#overview .ov-col');
    const lente = () => page.evaluate(() => (document.querySelector('#overview .ov-lens-btn.is-active') || {}).dataset?.lens);

    assert.equal(await lente(), 'summary');
    assert.equal(await page.$$eval('#overview .ov-col', (c) => c.length), 3, 'la Sintesi ha tre colonne');
    // ogni riquadro della Sintesi e' un bottone che porta alla scheda; nessun dettaglio si apre sul posto
    const tutti = await page.$$eval('#overview .ov-col .ov-r', (r) => r.map((x) => [x.tagName, x.dataset.act]));
    assert.ok(tutti.length > 6);
    assert.ok(tutti.every(([tag, act]) => tag === 'BUTTON' && act === 'overview-tab'), 'tutti i riquadri portano alla scheda: ' + JSON.stringify(tutti.filter(([t, a]) => t !== 'BUTTON' || a !== 'overview-tab')));
    assert.equal(await page.$$eval('#overview .ov-detail', (d) => d.length), 0);

    for (const sec of ['truth', 'margin', 'complete']) {
      await page.click('#overview .ov-lens-btn[data-lens="summary"]');
      await page.waitForSelector('#overview .ov-cols:not(.ov-cols-single)');
      await page.click('#overview .ov-col[data-sec="' + sec + '"] .ov-r');
      await page.waitForSelector('#overview .ov-cols-single');
      assert.equal(await lente(), sec, 'il clic porta alla scheda ' + sec);
      assert.equal(await page.$$eval('#overview .ov-col', (c) => c.length), 1);
      assert.equal(await page.$eval('#overview .ov-col', (c) => c.dataset.sec), sec);
    }
    // Il riquadro Gateway resta raggiungibile anche quando e' grigio (nessuna subnet dichiarata): la finestra dei gateway si apre comunque.
    await page.click('#overview .ov-lens-btn[data-lens="summary"]');
    await page.waitForSelector('#overview .ov-cols:not(.ov-cols-single)');
    assert.ok(await page.$('#overview .ov-col[data-sec="complete"] .ov-r[data-key="gateways"]'), 'il riquadro Gateway c\'e\'');
    await page.click('#overview .ov-col[data-sec="complete"] .ov-r[data-key="gateways"]');
    await page.waitForSelector('#overview .ov-cols-single');
    await page.waitForSelector('#overview .ov-detail.is-open [data-act="overview-l3-report"]', { timeout: 5000 });
    await page.click('#overview .ov-detail.is-open [data-act="overview-l3-report"]');
    await page.waitForSelector('#l3-overlay #l3-title', { state: 'visible', timeout: 5000 });
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

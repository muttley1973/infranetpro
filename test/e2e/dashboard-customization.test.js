'use strict';

const test = require('node:test');
const assert = require('node:assert');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'E2E headless OFF (RUN_E2E=1 per attivarlo; richiede Chrome di sistema)';
let chromium, startServer;
if (RUN) {
  ({ chromium } = require('playwright-core'));
  ({ startServer } = require('./helpers/server.js'));
}

test('E2E Dashboard: schede selezionate, viste coerenti e preferenza persistente', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(srv.baseURL, { waitUntil: 'load' });
    await page.waitForFunction(() => typeof renderAll === 'function' && document.querySelector('#user-label'));
    await page.click('#btn-overview');
    await page.waitForSelector('#overview .ov-col');
    await page.click('#overview [data-act="overview-customize"]');
    await page.locator('#overview input[data-sec="truth"]').click();
    await page.locator('#overview input[data-sec="margin"]').click();
    await page.click('#overview [data-act="overview-section-save"]');
    await page.waitForFunction(() => !document.querySelector('#overview .ov-customize:not([hidden])'));

    let view = await page.evaluate(() => ({
      sections: [...document.querySelectorAll('#overview .ov-col')].map(el => el.dataset.sec),
      lenses: [...document.querySelectorAll('#overview .ov-lens-btn')].map(el => el.dataset.lens),
      saved: null,
    }));
    view.saved = await page.evaluate(() => fetch('/api/auth/me').then(r => r.json()).then(d => d.user.dashboardSections));
    assert.deepEqual(view.sections, ['complete'], 'con la sola scheda LAN, la Sintesi mostra soltanto LAN');
    assert.deepEqual(view.lenses, ['summary'], 'le viste escluse non restano raggiungibili dalla barra');
    assert.deepEqual(view.saved, ['complete'], 'la preferenza viene salvata sul profilo');

    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => typeof renderAll === 'function' && !!document.getElementById('user-label')?.textContent.trim());
    await page.waitForFunction(() => document.body.classList.contains('view-overview'));
    if (!await page.locator('body.view-overview').count()) await page.click('#btn-overview');
    await page.waitForSelector('#overview .ov-col[data-sec="complete"]');
    assert.equal(await page.locator('#overview .ov-col').count(), 1, 'la scelta sopravvive al ricaricamento');

    await page.click('#overview [data-act="overview-customize"]');
    for (const key of ['truth', 'margin', 'recovery', 'security', 'health']) {
      await page.locator(`#overview input[data-sec="${key}"]`).click();
    }
    await page.click('#overview [data-act="overview-section-move"][data-sec="health"][data-delta="-1"]');
    await page.click('#overview [data-act="overview-section-move"][data-sec="health"][data-delta="-1"]');
    await page.click('#overview [data-act="overview-section-save"]');
    await page.waitForFunction(() => document.querySelectorAll('#overview .ov-col').length === 6);
    view = await page.evaluate(() => ({
      sections: [...document.querySelectorAll('#overview .ov-col')].map(el => el.dataset.sec),
      lenses: [...document.querySelectorAll('#overview .ov-lens-btn')].map(el => el.dataset.lens),
    }));
    assert.deepEqual(view.sections, ['complete', 'truth', 'margin', 'health', 'recovery', 'security'], 'l’ordine scelto resta applicato');
    assert.deepEqual(view.lenses, ['summary', 'health', 'recovery', 'security'], 'le viste attive seguono l’ordine scelto');
    assert.deepEqual(errors, [], 'nessun errore JavaScript');
  } finally {
    await browser.close();
    await srv.close();
  }
});

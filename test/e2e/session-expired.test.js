'use strict';
// Sessione scaduta al Salva: un avviso dice cosa fare (accedere in un'altra scheda, poi Salva), la pagina non se ne va e le modifiche
// restano; quando il salvataggio riesce l'avviso si toglie. Collaudo 2.20.0.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Sessione scaduta: l\'avviso dice cosa fare e se ne va quando si torna a salvare', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    let scaduta = false;
    await page.route('**/api/projects/**', (route) => (scaduta && route.request().method() === 'PUT'
      ? route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Non autenticato' }) }) : route.fallback()));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    const url = page.url();
    const avviso = () => page.evaluate(() => [...document.querySelectorAll('#toast-stack .toast')].filter((x) => /accedi di nuovo|sign in again/i.test(x.textContent)).length);
    const salva = () => page.evaluate(() => document.getElementById('btn-save').click());
    scaduta = true;
    await salva();
    await page.waitForFunction(() => /accedi di nuovo|sign in again/i.test((document.getElementById('toast-stack') || {}).textContent || ''), null, { timeout: 10000 });
    await salva(); await page.waitForTimeout(400);
    assert.equal(await avviso(), 1, 'un avviso solo');
    assert.equal(page.url(), url, 'la pagina non se ne va: le modifiche restano');
    scaduta = false;
    await salva();
    await page.waitForFunction(() => !/accedi di nuovo|sign in again/i.test((document.getElementById('toast-stack') || {}).textContent || ''), null, { timeout: 10000 });
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

'use strict';
// «Il server non risponde» compare negli Avvisi della sotto-header (non in una fascia a parte) e se ne va da solo quando il server torna,
// senza ricaricare la pagina che butterebbe le modifiche. Collaudo 2.20.0.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Server giu\': l\'avviso sta nella sotto-header e si toglie quando il server torna', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    let giu = false;
    await page.route('**/api/**', (route) => (giu ? route.abort('connectionrefused') : route.fallback()));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    const avvisi = () => page.evaluate(() => [...document.querySelectorAll('#toast-stack .toast')].map((x) => x.textContent).filter((x) => /le modifiche restano qui|changes are still here/i.test(x)).length);   // l'avviso di stato (l'esito del Salva e' un'altra riga)
    assert.equal(await page.$('#conn-banner'), null, 'niente fascia a parte');
    assert.equal(await avvisi(), 0);
    giu = true;
    await page.click('#btn-save');
    await page.waitForFunction(() => /le modifiche restano qui|changes are still here/i.test((document.getElementById('toast-stack') || {}).textContent || ''), null, { timeout: 10000 });
    await page.evaluate(() => document.getElementById('btn-save').click());   // un secondo tentativo a server giu' non raddoppia l'avviso (il tasto pulsa: clic diretto)
    await page.waitForTimeout(400);
    assert.equal(await avvisi(), 1, 'un avviso solo');
    giu = false;
    await page.waitForFunction(() => !/le modifiche restano qui|changes are still here/i.test((document.getElementById('toast-stack') || {}).textContent || ''), null, { timeout: 20000 });
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

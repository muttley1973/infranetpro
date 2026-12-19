'use strict';
// L'ESITO di un'azione va negli Avvisi della sotto-header, senza finestra da chiudere; con una finestra aperta sopra (che coprirebbe
// l'avviso) si dice ancora con la finestra di dialogo.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Esiti: negli Avvisi, o in finestra se un\'altra finestra li coprirebbe', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof showOutcome === 'function');
    await page.waitForLoadState('networkidle');
    const dialogo = () => page.evaluate(() => /ESITO-PROVA/.test(document.getElementById('modal-msg').textContent));
    await page.evaluate(() => showOutcome('ESITO-PROVA uno', 'ok'));
    assert.match(await page.textContent('#toast-stack'), /ESITO-PROVA uno/);
    assert.equal(await dialogo(), false, 'nessuna finestra da chiudere');
    await page.evaluate(() => { document.getElementById('settings-overlay').style.display = 'flex'; showOutcome('ESITO-PROVA due', 'err'); });
    assert.equal(await dialogo(), true, 'con una finestra aperta sopra si dice nella finestra di dialogo');
    assert.doesNotMatch(await page.textContent('#toast-stack'), /ESITO-PROVA due/);
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

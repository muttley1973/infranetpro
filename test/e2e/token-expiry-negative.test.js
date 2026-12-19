'use strict';
// Token API dalla finestra: una scadenza scritta sbagliata («-5») non crea un token che non scade. Collaudo 2.20.0: partiva senza
// `expiresInDays` e il server, che rifiuta i valori sbagliati, non la vedeva mai.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Token API: «-5» giorni non crea niente e lo dice', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    const crea = async (giorni) => page.evaluate((g) => {
      document.getElementById('tk-new-label').value = 'prova ' + g;
      document.getElementById('tk-new-days').value = g;
      document.querySelector('[data-act="tk-create"]').click();
    }, giorni);
    const quanti = () => page.evaluate(async () => ((await (await fetch('/api/auth/tokens')).json()).tokens || []).length);
    await crea('-5');
    await page.waitForTimeout(700);
    assert.equal(await quanti(), 0, 'nessun token creato');
    assert.match(await page.textContent('#tk-new-msg'), /scadenza|expiry/i);
    await crea('');   // vuoto = non scade, come sempre
    await page.waitForFunction(async () => ((await (await fetch('/api/auth/tokens')).json()).tokens || []).length === 1, null, { timeout: 8000 });
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

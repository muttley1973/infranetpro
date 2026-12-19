'use strict';
// Salvataggio automatico in conflitto (il progetto e' cambiato in un'altra sessione): si dice negli Avvisi, una volta. Collaudo 2.20.0:
// il tasto Salva restava ambra e basta, e chi si fida dell'autosave non sapeva di non stare salvando.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Autosave: il conflitto si dice negli Avvisi, una volta sola', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.click('#btn-save');
    await page.waitForTimeout(500);
    // l'altra sessione salva: la versione sul server cambia sotto i piedi di questa
    await page.evaluate(async () => {
      const id = window.currentProjectId;
      const cur = await (await fetch('/api/projects/' + id)).json();
      const st = cur.state; st.altraSessione = 1;
      await fetch('/api/projects/' + id, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ state: st }) });
    });
    await page.evaluate(() => { state.autoPoll = Object.assign(state.autoPoll || {}, { autosave: true, autosaveDebounceMs: 700 }); markDirty(); });
    const conta = () => page.evaluate(() => (document.body.textContent.match(/Salvataggio automatico fermo|Autosave stopped/g) || []).length);
    await page.waitForFunction(() => /Salvataggio automatico fermo|Autosave stopped/.test(document.body.textContent), null, { timeout: 10000 });
    const n = await conta();
    await page.evaluate(() => markDirty());   // un secondo giro: non si ripete
    await page.waitForTimeout(2000);
    assert.equal(await conta(), n, 'una volta sola');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

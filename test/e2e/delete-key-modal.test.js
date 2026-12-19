'use strict';
// Il tasto Canc toglie l'apparato selezionato solo a finestre chiuse: con una finestra aperta (Storia, Scopri, Impostazioni…) il tasto
// non e' per la mappa. Collaudo 2.20.0: l'apparato spariva senza conferma.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Canc: con una finestra aperta non cancella l\'apparato selezionato', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    const id = await page.evaluate(() => {
      state.nodes = [{ id: 'n-del', type: 'switch', name: 'SW-DEL', x: 200, y: 200, ports: 8 }];
      _renderAllNow();
      selType = 'node'; selId = 'n-del';
      return 'n-del';
    });
    const count = () => page.evaluate(() => state.nodes.length);
    // una finestra aperta (un tool-modal come Storia/Scopri/Impostazioni): Canc non tocca l'apparato
    await page.evaluate(() => { document.getElementById('settings-overlay').style.display = 'flex'; });
    await page.keyboard.press('Delete');
    await page.waitForTimeout(250);
    assert.equal(await count(), 1, 'con la finestra aperta l\'apparato resta');
    // finestra chiusa: Canc lo toglie come sempre
    await page.evaluate(() => { document.getElementById('settings-overlay').style.display = 'none'; });
    await page.keyboard.press('Delete');
    await page.waitForTimeout(400);
    const dialog = await page.evaluate(() => { const m = document.getElementById('modal-overlay'); return !!(m && m.style.display && m.style.display !== 'none'); });
    if (dialog) { await page.evaluate(() => { try { modalResolve(true); } catch (_) {} }); await page.waitForTimeout(300); }
    assert.equal(await count(), 0, 'a finestre chiuse Canc cancella');
    assert.deepEqual(errs, []);
    void id;
  } finally { await browser.close(); await srv.close(); }
});

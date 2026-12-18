'use strict';
// «Utente assegnato» (PC e telefono/tablet) sta a tutta riga come «Nome / ID», non in un terzo della griglia dei riquadri.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('utente assegnato: largo quanto nome/id, sul PC e sul telefono', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    for (const tipo of ['pc', 'mobile']) {
      const w = await page.evaluate((tipo) => {
        state.nodes.push({ id: 'u-' + tipo, type: tipo, name: 'X-' + tipo, x: 40, y: 40, ports: 1, floorId: state.currentFloor });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        _propsExplicit = true; selType = 'node'; selId = 'u-' + tipo; renderProps();
        const lung = (sel) => Math.round(document.querySelector(sel).getBoundingClientRect().width);
        return { nome: lung('#props-panel .ptile-fields > .prop-group:first-child input'), utente: lung('[data-nfield="assignedUser"]') };
      }, tipo);
      assert.ok(w.nome > 150, tipo + ': il campo nome ha una larghezza vera');
      assert.equal(w.utente, w.nome, tipo + ': «Utente assegnato» largo come nome/ID');
    }
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

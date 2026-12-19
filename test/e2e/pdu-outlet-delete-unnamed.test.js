'use strict';
// Canc su una presa MAI MODIFICATA (senza nome scritto nel nodo): la selezione del disegno («pdu::3») e la presa trovata da Canc devono
// essere la stessa. Collaudo 2.20.0: la lista completa le dava «P3», la chiave non combaciava e Canc non faceva niente.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('PDU: Canc toglie una presa mai modificata', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      Object.assign(state, {
        racks: [{ id: 'r1', name: 'R', sizeU: 12, x: 520, y: 140 }], currentRack: 'r1', links: [], ports: {},
        nodes: [{ id: 'pdu', type: 'pdu', name: 'PDU', ports: 0, rackId: 'r1', rackU: 6, sizeU: 1, spec: { pduOutletCount: 6 } }],   // nessuna presa scritta: tutte «mai modificate»
      });
      _invalidateIdx(); _renderAllNow(); switchRightTab('rack');
    });
    const cella = page.locator('#rack-chassis .pdu-power-outlet[data-pdu-node="pdu"]').nth(2);
    await cella.waitFor();
    const b = await cella.boundingBox();
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
    assert.equal(await page.evaluate(() => selType), 'pdu-outlet', 'la presa e\' scelta');
    await page.keyboard.press('Delete');
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => nodeById('pdu').spec.pduOutletCount), 5, 'Canc ha tolto la presa');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

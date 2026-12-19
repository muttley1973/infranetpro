'use strict';
// Un ripiano da 1U con uno o due apparati sopra mostra tutti gli apparati: il «+N» compare solo quando una tessera e' DAVVERO tagliata.
// Collaudo 2.20.0: una tessera che usciva di 2 px dalla faccia era contata come tagliata e il rack diceva «+1» con tutto visibile.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Ripiano da 1U: nessun «+N» falso', { skip: SKIP }, async (t) => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    const guests = (n) => Array.from({ length: n }, (_, i) => ({ id: 'g' + i, type: 'server', name: 'SRV-' + i, ports: 2, shelfId: 'sh', ip: '10.0.0.' + (10 + i) }));
    const mostra = (n, sizeU) => page.evaluate(({ nodes, sizeU }) => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      Object.assign(state, { racks: [{ id: 'r1', name: 'R', sizeU: 12, x: 520, y: 140 }], currentRack: 'r1', links: [], ports: {},
        nodes: [{ id: 'sh', type: 'shelf', name: 'Ripiano', ports: 0, rackId: 'r1', rackU: 4, sizeU }].concat(nodes) });
      _invalidateIdx(); _renderAllNow(); switchRightTab('rack'); _renderAllNow();
      return { tiles: document.querySelectorAll('#rack-chassis .shelf-tile').length, more: Array.from(document.querySelectorAll('#rack-chassis .shelf-more')).map((x) => x.textContent) };
    }, { nodes: guests(n), sizeU });
    await t.test('1U con un apparato: si vede, nessun «+N»', async () => {
      const r = await mostra(1, 1);
      assert.ok(r.tiles >= 1, 'la tessera c\'e\'');
      assert.deepEqual(r.more, []);
    });
    await t.test('1U con due apparati: nessun «+N»', async () => {
      const r = await mostra(2, 1);
      assert.deepEqual(r.more, [], 'tessere: ' + r.tiles);
    });
    await t.test('con tante tessere che non ci stanno, il «+N» c\'e\' ancora', async () => {
      const r = await mostra(12, 1);
      assert.ok(r.more.length === 1 && /^\+\d+$/.test(r.more[0]), 'segno: ' + r.more.join(','));
    });
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

'use strict';
// Descrizioni di porta: un gruppo per apparato, chiuso, col riassunto nel titolo; chi ha prese da guardare sta in cima.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('descrizioni di porta: fisarmonica per apparato con il riassunto', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
      state = _buildDefaultState(); _migrateState(state);
      state.racks = [{ id: 'r', name: 'A', sizeU: 24, x: 600, y: 200 }]; state.currentRack = 'r';
      state.nodes = [
        { id: 'a', type: 'switch', name: 'SW-ALFA', rackId: 'r', rackU: 1, sizeU: 1, ports: 8 },
        { id: 'b', type: 'switch', name: 'SW-BETA', rackId: 'r', rackU: 3, sizeU: 1, ports: 8 },
        { id: 'w', type: 'wallport', name: 'WA-01', x: 100, y: 100, ports: 1 },
      ];
      state.links = [];
      state.ports = {
        'a-1': { desc: 'uplink' },
        'b-1': { desc: 'WA-01 | ufficio' }, 'b-2': { desc: 'PP9-9 | sala' }, 'b-3': { desc: 'PP9-8 | sala' }, 'b-4': { desc: 'router' },
      };
      _invalidateIdx(); _renderAllNow();
    });
    await page.evaluate(() => { const x = document.createElement('button'); x.dataset.act = 'overview-portdesc-report'; document.body.appendChild(x); x.click(); x.remove(); });
    await page.waitForSelector('#portdesc-body .pd-group');

    const gruppi = () => page.$$eval('#portdesc-body .pd-group', (els) => els.map((g) => ({
      nome: g.querySelector('.pd-group-name').textContent,
      chip: [...g.querySelectorAll('.pd-chip')].map((c) => c.textContent),
      daGuardare: [...g.querySelectorAll('.pd-chip-look')].map((c) => c.textContent),
      aperto: g.querySelector('.pd-group-head').getAttribute('aria-expanded'),
      righeVisibili: [...g.querySelectorAll('.pd-row:not(.pd-row-head)')].filter((r) => r.offsetParent).length,
    })));
    const parole = await page.evaluate(() => ({
      beta: [t('pd.acc.ports', { n: 4 }), t('pd.acc.jacks', { n: 3 }), t('pd.acc.noJack', { n: 1 }), t('pd.acc.unknown', { n: 2 })],
      alfa: [t('pd.acc.ports1'), t('pd.acc.noJack', { n: 1 })],
    }));
    let g = await gruppi();
    assert.deepEqual(g.map((x) => x.nome), ['SW-BETA', 'SW-ALFA'], 'chi ha prese sconosciute sta in cima');
    assert.deepEqual(g[0].chip, parole.beta);
    assert.deepEqual(g[0].daGuardare, [parole.beta[3]], 'solo le prese da guardare sono evidenziate');
    assert.deepEqual(g[1].chip, parole.alfa, 'con presa + senza presa fanno le porte descritte; niente zeri');
    assert.deepEqual(g.map((x) => [x.aperto, x.righeVisibili]), [['false', 0], ['false', 0]], 'si parte chiusi');

    const dove = () => page.$eval('#portdesc-body .pd-group-head', (el) => Math.round(el.getBoundingClientRect().top));
    const prima = await dove();
    await page.locator('#portdesc-body .pd-group-head').first().click();
    assert.equal(await dove(), prima, 'aprendo un apparato il titolo non si sposta da sotto il mouse');
    g = await gruppi();
    assert.deepEqual(g.map((x) => [x.aperto, x.righeVisibili]), [['true', 4], ['false', 0]]);
    assert.equal(await page.locator('#portdesc-body .pd-group').first().locator('.pd-row-head > span').count(), 5, 'la colonna Dispositivo non serve piu\'');

    // cambiare il separatore ridisegna il report: quello aperto resta aperto
    await page.fill('#portdesc-sep', '/');
    await page.press('#portdesc-sep', 'Tab');
    await page.waitForTimeout(300);
    assert.equal(await page.locator('#portdesc-body .pd-group-head[data-dev="b"]').getAttribute('aria-expanded'), 'true');

    await page.locator('#portdesc-body .pd-group-head[data-dev="b"]').click();
    g = await gruppi();
    assert.equal(g.reduce((s, x) => s + x.righeVisibili, 0), 0, 'un secondo clic richiude');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

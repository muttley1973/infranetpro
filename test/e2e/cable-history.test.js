'use strict';
// Storia per cavo: tirato a mano, instradato, modificato, tappa tolta, cancellato — un gruppo solo, coi due capi nel titolo.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('storia: la vita di un cavo in un gruppo solo', { skip: SKIP }, async () => {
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
        { id: 'a', type: 'switch', name: 'SW-A', rackId: 'r', rackU: 1, sizeU: 1, ports: 8 },
        { id: 'p', type: 'patchpanel', name: 'PP', rackId: 'r', rackU: 3, sizeU: 1, ports: 24 },
        { id: 'c', type: 'pc', name: 'PC-1', x: 120, y: 120, ports: 1 },
      ];
      state.links = []; state.ports = {}; state.auditLog = [];
      _invalidateIdx(); _renderAllNow();
    });
    // gesti veri: tirare il cavo, cambiarlo, instradarlo, togliere la tappa
    await page.evaluate(() => { linkStart = 'a-1'; _tryFinishLink('c-1'); });
    const id = () => page.evaluate(() => state.links[0].id);
    await page.evaluate((i) => { setLinkProp(i, 'length', 10); setLinkProp(i, 'notes', 'password segreta'); }, await id());
    await page.evaluate((i) => { selType = 'link'; selId = i; enterRoutingMode(i); }, await id());
    await page.evaluate(() => _routingPickPort('p-2'));
    assert.equal(await page.evaluate(() => state.links.length), 2, 'instradato: due tratti');
    await page.evaluate(() => removeRouteHop('p-2'));
    await page.evaluate(() => { const x = document.createElement('button'); x.dataset.act = 'report-audit'; document.body.appendChild(x); x.click(); x.remove(); });
    await page.click('#audit-view-cable');

    const gruppi = () => page.$$eval('#storia-body .pd-group', (els) => els.map((g) => ({
      nome: g.querySelector('.pd-group-name').textContent,
      sparito: g.querySelector('.pd-group-name').classList.contains('audit-gone'),
      righe: [...g.querySelectorAll('.audit-row')].map((r) => r.querySelector('.audit-act').textContent),
      testo: g.querySelector('.pd-group-body').textContent,
      aperto: g.querySelector('.pd-group-head').getAttribute('aria-expanded'),
    })));
    const parole = await page.evaluate(() => Object.fromEntries(['cable-add', 'cable-change', 'cable-route', 'cable-unroute', 'cable-remove'].map((k) => [k, t('audit.act.' + k)])));
    let g = await gruppi();
    assert.equal(g.length, 1, 'un collegamento, un gruppo: ' + JSON.stringify(g.map((x) => x.nome)));
    assert.match(g[0].nome, /SW-A.*PC-1|PC-1.*SW-A/);
    assert.deepEqual(g[0].righe, ['cable-unroute', 'cable-route', 'cable-change', 'cable-change', 'cable-add'].map((k) => parole[k]));
    assert.match(g[0].testo, /PP P2/, 'la riga dell\'instradamento dice per dove passa');
    assert.match(g[0].testo, /→ 10 m/);
    assert.ok(!g[0].testo.includes('segreta'), 'il testo delle note non finisce in Storia');
    assert.equal(g[0].aperto, 'false', 'si parte chiusi');

    // cancellato: resta in elenco, barrato
    await page.click('[data-act="audit-close"]');
    await page.evaluate((i) => deleteLink(i), await id());
    await page.evaluate(() => { const x = document.createElement('button'); x.dataset.act = 'report-audit'; document.body.appendChild(x); x.click(); x.remove(); });
    g = await gruppi();
    assert.equal(g.length, 1);
    assert.equal(g[0].sparito, true);
    assert.equal(g[0].righe[0], parole['cable-remove']);
    await page.click('#storia-body .pd-group-head');
    assert.equal((await gruppi())[0].aperto, 'true');
    await page.click('#audit-view-date');
    assert.equal(await page.locator('#storia-body .audit-row').count(), 6, 'la vista per data resta');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

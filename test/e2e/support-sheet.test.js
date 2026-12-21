'use strict';
// «Chi chiamare»: il riquadro sta in fondo alla scheda, un fornitore si scrive una volta e si sceglie su piu' apparati, la pagina li raccoglie.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('chi chiamare: riquadro in fondo, fornitore scritto una volta, pagina con apparati e scadenze', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.keyboard.press('p');
    const tra24 = new Date(Date.now() + 24 * 864e5).toISOString().slice(0, 10);
    await page.evaluate((scade) => {
      state = _buildDefaultState(); _migrateState(state);
      state.racks = [{ id: 'r', name: 'Armadio', sizeU: 12, x: 600, y: 120 }]; state.currentRack = 'r';
      state.nodes = [
        { id: 'fw', type: 'firewall', name: 'Firewall', rackId: 'r', rackU: 9, sizeU: 1, ports: 8 },
        { id: 'nas', type: 'nas', name: 'NAS', rackId: 'r', rackU: 4, sizeU: 2, ports: 2, warrantyUntil: scade },
        { id: 'pc', type: 'pc', name: 'PC Contabilita', x: 130, y: 150, ports: 1 },
        { id: 'pp', type: 'patchpanel', name: 'Patch panel', rackId: 'r', rackU: 11, sizeU: 1, ports: 24 },
      ];
      state.links = []; state.ports = {}; _invalidateIdx(); _renderAllNow();
      selType = 'node'; selId = 'fw'; _propsExplicit = true; renderProps();
    }, tra24);

    const aree = () => page.$$eval('#props-panel .ptile', (els) => els.map((e) => e.dataset.area));
    const a = await aree();
    assert.equal(a[a.length - 1], 'support', 'il riquadro e\' in fondo: ' + a.join(' > '));
    assert.equal(await page.evaluate(() => { selId = 'pp'; renderProps(); return document.querySelectorAll('#props-panel .ptile[data-area="support"]').length; }), 0, 'un patch panel non ha nessuno da chiamare');
    await page.evaluate(() => { selId = 'fw'; renderProps(); });

    await page.locator('#props-panel .ptile[data-area="support"]').click();
    await page.fill('#support-new-name', 'Rete Sicura Srl');
    await page.click('[data-act="support-add"]');
    for (const [sel, v] of [['input[data-sfield="phone"]', '02 0000 0000'], ['input[data-nfield="contractRef"]', 'AS-1']]) { await page.locator(sel).fill(v); await page.locator(sel).blur(); await page.waitForTimeout(200); }
    assert.equal(await page.evaluate(() => state.suppliers.length), 1);
    assert.equal(await page.evaluate(() => nodeById('fw').supplierId === state.suppliers[0].id), true, 'il fornitore nuovo e\' quello scelto');

    // lo stesso fornitore su un altro apparato: si sceglie, non si riscrive
    await page.evaluate(() => { selId = 'nas'; renderProps(); });
    await page.locator('#props-panel .ptile[data-area="support"]').click();
    const opzioni = await page.$$eval('#props-panel select[data-nfield="supplierId"] option', (o) => o.map((x) => x.textContent));
    assert.deepEqual(opzioni, ['— nessuno —', 'Rete Sicura Srl']);
    await page.selectOption('#props-panel select[data-nfield="supplierId"]', { label: 'Rete Sicura Srl' });
    assert.equal(await page.evaluate(() => state.suppliers.length), 1, 'sempre un fornitore solo');

    // un nome gia' scritto non ne fa un secondo
    await page.fill('#support-new-name', 'rete sicura srl'); await page.click('[data-act="support-add"]');
    assert.equal(await page.evaluate(() => state.suppliers.length), 1);

    await page.evaluate(() => { const b = document.createElement('button'); b.dataset.act = 'support-sheet-open'; document.body.appendChild(b); b.click(); b.remove(); });
    await page.waitForSelector('#support-body .sup-group');
    const testo = (await page.textContent('#support-body')).replace(/\s+/g, ' ');
    assert.match(testo, /Rete Sicura Srl/); assert.match(testo, /02 0000 0000/);
    assert.match(testo, /Firewall.*AS-1/); assert.match(testo, /NAS.*scade tra 24 giorni/);
    assert.match(testo, /Senza nessuno da chiamare: PC Contabilita/);
    assert.equal(await page.locator('#support-body a[href^="tel:"]').count(), 1);
    assert.equal(await page.locator('#support-body .sup-until.warn').count(), 1, 'la scadenza vicina e\' in evidenza');

    await page.click('[data-act="support-sheet-close"]');
    // togliere il fornitore lo toglie dagli apparati
    await page.evaluate(() => { selId = 'fw'; renderProps(); });
    await page.locator('#props-panel .ptile[data-area="support"]').click();
    await page.click('[data-act="support-delete"]');
    await page.click('[data-act="modal-resolve"][data-val="1"]');
    assert.equal(await page.evaluate(() => (state.suppliers || []).length), 0, 'il fornitore e\' sparito');
    assert.deepEqual(await page.evaluate(() => state.nodes.filter((n) => n.supplierId || n.contractRef).map((n) => n.id)), [], 'e non resta su nessun apparato');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

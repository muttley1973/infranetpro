'use strict';
// Backup degli apparati: la sezione nella scheda (stato, «ogni quanto», «Fatto ora», «Provato ora», annulla) e la pagina del progetto dal menu utente.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('backup degli apparati: sezione nella scheda e pagina del progetto', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 1000 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.keyboard.press('p');
    await page.evaluate(() => {
      const ago = (d) => new Date(Date.now() - d * 864e5).toISOString();
      state = _buildDefaultState(); _migrateState(state);
      state.racks = [{ id: 'r', name: 'Armadio', sizeU: 12, x: 640, y: 120 }]; state.currentRack = 'r';
      state.nodes = [
        { id: 'fw', type: 'firewall', name: 'Firewall', rackId: 'r', rackU: 9, sizeU: 1, ports: 8, backup: { method: 'ansible', at: ago(1), testedAt: ago(90) } },
        { id: 'sw', type: 'switch', name: 'Switch core', rackId: 'r', rackU: 7, sizeU: 1, ports: 24, backup: { method: 'manual', ref: 'smb://nas/b/sw.cfg', at: ago(42) } },
        { id: 'sw2', type: 'switch', name: 'Switch piano 1', rackId: 'r', rackU: 5, sizeU: 1, ports: 24, backup: { method: 'manual' } },
        { id: 'ap', type: 'ap', name: 'Access point sala', x: 300, y: 260, ports: 1 },
        { id: 'pc', type: 'pc', name: 'PC', x: 130, y: 150, ports: 1 },
      ];
      state.links = []; state.ports = {}; _invalidateIdx(); _renderAllNow();
      selType = 'node'; selId = 'sw'; _propsExplicit = true; renderProps();
    });
    await page.locator('#props-panel .ptile[data-area="manage"]').click();
    const chip = () => page.textContent('details[data-section="backup"] summary .bkd-chip');
    assert.equal(await chip(), 'In ritardo · 12 gg');
    assert.equal(await page.locator('details[data-section="backup"] summary .props-collapsible-preview').count(), 1, 'una sola anteprima: il bollino');

    // lo stato per primo; le impostazioni (gia' fatte) stanno chiuse sotto un riepilogo; un solo pulsante «vero» e questo apparato non ne ha (metodo Manuale)
    await page.locator('details[data-section="backup"]').evaluate((d) => { d.open = true; });
    assert.equal((await page.textContent('.bkd-card-state .bkd-card-title')).trim(), 'In ritardo di 12 giorni');
    assert.match(await page.textContent('.bkd-card-state'), /Andava rifatto entro il/);
    assert.equal((await page.textContent('.bkd-card-test .bkd-card-title')).trim(), 'Ripristino mai provato');
    assert.equal(await page.locator('.bkd-primary').count(), 0, 'metodo Manuale: nessun pulsante pieno');
    assert.equal(await page.locator('details.bkd-set').evaluate((d) => d.open), false, 'apparato configurato: impostazioni chiuse');
    assert.equal((await page.textContent('.bkd-set-recap')).trim(), 'Manuale · 30 gg');

    // «ogni quanto»: 60 giorni → i 42 trascorsi sono in regola
    await page.click('details.bkd-set summary');
    await page.fill('input.bkd-days', '60'); await page.locator('input.bkd-days').blur();
    await page.waitForFunction(() => /Aggiornato/.test(document.querySelector('details[data-section="backup"] summary .bkd-chip').textContent));
    assert.equal(await page.evaluate(() => nodeById('sw').backup.everyDays), 60);
    // un valore sbagliato torna al predefinito e non si salva
    await page.fill('input.bkd-days', '9999'); await page.locator('input.bkd-days').blur();
    await page.waitForFunction(() => /In ritardo/.test(document.querySelector('details[data-section="backup"] summary .bkd-chip').textContent));
    assert.equal(await page.evaluate(() => nodeById('sw').backup.everyDays), undefined);

    // «Provato ora» e «Fatto ora»
    await page.click('[data-act="backup-test-now"]');
    assert.equal(await page.evaluate(() => Math.round((Date.now() - Date.parse(nodeById('sw').backup.testedAt)) / 1000) < 60), true);
    await page.click('[data-act="backup-mark-now"]');
    await page.waitForFunction(() => /Aggiornato/.test(document.querySelector('details[data-section="backup"] summary .bkd-chip').textContent));
    // annulla riporta com'era (la foto PRIMA di «Fatto ora»)
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => Math.round((Date.now() - Date.parse(nodeById('sw').backup.at)) / 864e5)), 42);

    // la pagina dal menu utente
    await page.evaluate(() => document.querySelector('[data-act="backup-sheet-open"]').click());
    await page.waitForSelector('#bkd-body .bkd-table');
    const rows = await page.$$eval('#bkd-body tbody tr', (r) => r.map((x) => [x.cells[0].innerText.split('\n')[0], x.cells[2].innerText]));
    assert.deepEqual(rows, [['Access point sala', 'Nessun backup'], ['Switch piano 1', 'Mai fatto'], ['Switch core', 'In ritardo · 12 gg'], ['Firewall', 'Aggiornato']], 'i piu\' scoperti in cima; il PC non c\'e\'');
    assert.match(await page.textContent('#bkd-body .bkd-note'), /senza prova di ripristino/);

    // un apparato ancora da configurare: le impostazioni si vedono da sole, e la carta dice cosa fare
    await page.click('#bkd-overlay [data-act="backup-sheet-close"]');
    await page.evaluate(() => { delete nodeById('sw2').backup; selType = 'node'; selId = 'sw2'; _propsExplicit = true; renderProps(); });
    await page.locator('#props-panel .ptile[data-area="manage"]').click();
    await page.waitForSelector('.bkd-card-state');
    assert.equal((await page.textContent('.bkd-card-state .bkd-card-title')).trim(), 'Nessun backup');
    assert.equal(await page.locator('details.bkd-set').evaluate((d) => d.open), true, 'da configurare: impostazioni aperte');
    assert.equal((await page.textContent('.bkd-set-recap')).trim(), 'Da configurare');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

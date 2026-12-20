'use strict';
// I difetti minori del collaudo 2.20.0 che si vedono solo nel browser: Esc sui menu, fuoco nelle conferme, testo selezionato, VLAN e Wi-Fi
// che non lasciano resti, nomi mai doppi.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Difetti minori del collaudo: menu, finestre, VLAN, Wi-Fi', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof deleteVlanColor === 'function' && typeof setDeviceWifi === 'function');
    await page.waitForLoadState('networkidle');

    // Esc chiude il menu Importa/Esporta
    await page.click('#btn-impexp');
    await page.waitForSelector('#impexp-dropdown', { state: 'visible' });
    await page.keyboard.press('Escape');
    await page.waitForSelector('#impexp-dropdown', { state: 'hidden' });

    // «Nuovo progetto»: il nome proposto e' selezionato, scrivendo si sostituisce
    await page.click('[data-act="project-new"]');
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'modal-input');
    await page.keyboard.type('Solo questo');
    assert.equal(await page.inputValue('#modal-input'), 'Solo questo');
    await page.keyboard.press('Escape');

    // Una conferma tiene il fuoco dentro, su «Annulla»: Invio non cancella
    await page.evaluate(() => { state.vlanColors[10] = '#ff0000'; clearAllVlans(); });
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'modal-cancel');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#modal-overlay', { state: 'hidden' });
    assert.equal(await page.evaluate(() => state.vlanColors[10]), '#ff0000', 'Invio ha annullato, non cancellato');

    const r = await page.evaluate(() => {
      state = _buildDefaultState(); _migrateState(state);
      state.nodes = [{ id: 'ap1', type: 'ap', name: 'AP', x: 100, y: 100, ports: 1, radios: [{}] }, { id: 'pc1', type: 'pc', name: 'PC', x: 300, y: 100, ports: 1, radios: [{}] }];
      state.links = [{ id: 'w1', src: 'pc1-radio', dst: 'ap1-radio', wireless: true }]; state.ports = {};
      state.vlanColors[10] = '#ff0000'; state.guestVlans = [10]; state.mgmtVlans = [10];
      _invalidateIdx(); _renderAllNow();
      deleteVlanColor(10);
      const ruoli = state.guestVlans.length + state.mgmtVlans.length;
      setDeviceWifi('pc1', false);
      return { ruoli, spento: state.links.length };
    });
    await page.keyboard.press('Control+z');
    r.annullato = await page.evaluate(() => state.links.length);
    assert.equal(r.ruoli, 0, 'la VLAN cancellata non lascia ruoli');
    assert.equal(r.spento, 0, 'spento il Wi-Fi, l\'associazione se ne va');
    assert.equal(r.annullato, 1, 'e l\'Annulla la riporta');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

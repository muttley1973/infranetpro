'use strict';
// Etichette dei cavi di rete: si stampa solo ciò che è un cavo. I collegamenti radio mai; i cavi Dedotti solo con la casella.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('etichette di rete: niente Wi-Fi, i Dedotti solo con la casella', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const p = await (await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true })).newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(srv.baseURL, { waitUntil: 'load' });
    await p.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await p.waitForLoadState('networkidle');
    await p.waitForTimeout(1200);
    const disegna = (links) => p.evaluate((ls) => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      Object.assign(state, { racks: [{ id: 'r1', name: 'Rack-Sala', sizeU: 12 }], currentRack: 'r1', ports: {}, links: ls,
        nodes: [
          { id: 'sw1', type: 'switch', name: 'SW1', ports: 24, rackId: 'r1', rackU: 10, sizeU: 1 },
          { id: 'pp1', type: 'patchpanel', name: 'PP1', ports: 24, rackId: 'r1', rackU: 8, sizeU: 1 },
          { id: 'ap1', type: 'ap', name: 'AP-01', x: 100, y: 100 },
          { id: 'pc1', type: 'pc', name: 'PORTATILE', x: 300, y: 100 },
        ] });
      _invalidateIdx(); _renderAllNow();
    }, links);
    const mano = { id: 'l1', src: 'sw1-1', dst: 'pp1-1' };
    const dedotto = { id: 'l2', src: 'sw1-2', dst: 'pp1-2', autoLinked: true, protocol: 'PORT-DESC', confidence: 0.85 };
    const radio = { id: 'l3', src: 'ap1-1', dst: 'pc1-1', wireless: true, autoLinked: true, protocol: 'MAC' };

    const finestra = () => p.locator('#label-export-overlay.open');
    const vai = '#label-export-overlay .tool-modal-footer .toolbar-btn.primary';
    const apri = async () => {
      await p.click('[data-act="impexp-toggle"]');
      await p.click('#impexp-dropdown [onclick*="openLabelExportOptions"]');
      await finestra().waitFor();
    };
    const anteprima = () => p.locator('#lblexp-preview').innerText();
    const scarica = async () => {
      const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 5000 }), p.click(vai)]);
      return fs.readFileSync(await dl.path(), 'utf8').slice(1).split('\r\n');
    };

    await disegna([mano, dedotto, radio]);
    await apri();
    assert.match(await anteprima(), /(etichette|labels): 1\b/);
    assert.match(await p.locator('#lblexp-leftout').innerText(), /Wi-Fi \([^)]*\): 1 · (Dedotti|Derived): 1/);
    assert.equal(await p.locator('#lblexp-inferred-row').isVisible(), true);
    assert.equal(await p.locator('#lblexp-inferred').isChecked(), false, 'di serie i Dedotti stanno fuori');
    let righe = await scarica();
    assert.equal(righe.length, 2, 'intestazione + il solo cavo scritto a mano');
    assert.doesNotMatch(righe.join('\n'), /AP-01/);

    await apri();
    await p.check('#lblexp-inferred');
    assert.match(await anteprima(), /(etichette|labels): 2\b/);
    assert.match((await p.locator('#lblexp-leftout').innerText()).trim(), /Wi-Fi \([^)]*\): 1$/, 'resta fuori solo la radio');
    righe = await scarica();
    assert.equal(righe.length, 3);
    assert.doesNotMatch(righe.join('\n'), /AP-01/);

    await apri();
    assert.equal(await p.locator('#lblexp-inferred').isChecked(), false, 'alla riapertura la casella è di nuovo spenta');
    await p.click('#label-export-overlay .tool-modal-header button');

    // solo Dedotti: la scheda resta accesa, e senza casella non si scarica un file vuoto
    await disegna([dedotto]);
    await apri();
    assert.equal(await p.locator('#lblexp-tab-net').isDisabled(), false);
    assert.match(await anteprima(), /(etichette|labels): 0\b/);
    await p.click(vai);
    await p.waitForTimeout(400);
    assert.equal(await finestra().count(), 1, 'la finestra resta aperta: non c\'è niente da stampare');
    await p.click('#label-export-overlay .tool-modal-header button');

    // un rack: solo i cavi che ci arrivano; con un cavo selezionato, «solo questo cavo»
    const inPiano = { id: 'l4', src: 'ap1-1', dst: 'pc1-1' };   // cavo tra due apparati di planimetria: in nessun rack
    await disegna([mano, dedotto, inPiano]);
    await p.evaluate(() => { selType = null; selId = null; });
    await apri();
    assert.equal(await p.locator('[name="netlbl-scope"]').count(), 0, 'senza un cavo selezionato non si offre «solo questo»');
    assert.match(await anteprima(), /(etichette|labels): 2\b/);
    await p.selectOption('#lblexp-rack', 'r1');
    assert.match(await anteprima(), /(etichette|labels): 1\b/);
    righe = await scarica();
    assert.equal(righe.length, 2);
    assert.doesNotMatch(righe.join('\n'), /AP-01/);

    await p.evaluate(() => { selType = 'link'; selId = 'l4'; renderProps(); });
    await apri();
    assert.equal(await p.locator('#lblexp-rack').inputValue(), '', 'ogni apertura riparte da tutto il progetto');
    assert.equal(await p.locator('[name="netlbl-scope"][value="one"]').isChecked(), true);
    assert.equal(await p.locator('#lblexp-rack-row').isVisible(), false);
    assert.match(await anteprima(), /(etichette|labels): 1\b/);
    righe = await scarica();
    assert.equal(righe.length, 2);
    assert.match(righe[1], /AP-01/);
    await apri();
    await p.check('[name="netlbl-scope"][value="all"]');
    assert.match(await anteprima(), /(etichette|labels): 2\b/);
    assert.equal(await p.locator('#lblexp-rack-row').isVisible(), true);
    await p.click('#label-export-overlay .tool-modal-header button');

    // il cavo selezionato è Dedotto: chiesto da solo si stampa, ed è detto
    await disegna([mano, dedotto]);
    await p.evaluate(() => { selType = 'link'; selId = 'l2'; renderProps(); });
    await apri();
    assert.match(await anteprima(), /(etichette|labels): 1\b/);
    assert.match(await p.locator('#lblexp-leftout').innerText(), /Dedotto|Derived/);
    assert.equal(await p.locator('#lblexp-inferred-row').isVisible(), false);
    await p.click('#label-export-overlay .tool-modal-header button');
    await p.evaluate(() => { selType = null; selId = null; renderProps(); });

    // nessun Dedotto, nessuna casella e nessuna riga di spiegazione
    await disegna([mano]);
    await apri();
    assert.equal(await p.locator('#lblexp-inferred-row').isVisible(), false);
    assert.equal(await p.locator('#lblexp-leftout').count(), 0);
    assert.deepEqual(errs, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});

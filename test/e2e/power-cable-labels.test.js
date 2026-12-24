'use strict';
// Etichette dei cavi di alimentazione: sono la scheda «Cavi di alimentazione» della finestra «Esporta etichette» — si apre dal menu Esporta (tutti i cavi)
// o dalla scheda del cavo («solo questo»);
// il CSV ha le due righe e le copie; il PDF parte dal server con le stesse righe. Esportare non scrive niente nel progetto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('etichette alimentazione: finestra dalla scheda e dal menu, copie, CSV e PDF', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const p = await (await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true })).newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(srv.baseURL, { waitUntil: 'load' });
    await p.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await p.waitForLoadState('networkidle');
    await p.waitForTimeout(1200);
    await p.evaluate(() => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      Object.assign(state, { racks: [{ id: 'r1', name: 'Rack-Sala', sizeU: 12 }], currentRack: 'r1', links: [], ports: {},
        powerCables: [{ id: 'cab_1', a: { nodeId: 'pdu1', outletId: 'po_1', label: 'P1' }, b: { nodeId: 'srv1', inletId: 'pi_1', label: 'PSU 1' }, type: 'C13-C14', lengthM: 1.5, color: 'red' }],
        nodes: [
          { id: 'pdu1', type: 'pdu', name: 'PDU-A', rackId: 'r1', rackU: 12, sizeU: 1, pduOutletCount: 4,
            powerOutlets: [{ id: 'po_1', connectionOvr: { deviceId: 'srv1', deviceName: 'SRV-01', portName: 'PSU 1' } }, { connectionOvr: { deviceId: 'srv2', deviceName: 'SRV-02', portName: 'PSU 1' } }, {}, {}] },
          { id: 'srv1', type: 'server', name: 'SRV-01', rackId: 'r1', rackU: 8, sizeU: 2, powerInlets: [{ id: 'pi_1', label: 'PSU 1', type: 'iec-60320-c14' }] },
          { id: 'srv2', type: 'server', name: 'SRV-02', rackId: 'r1', rackU: 5, sizeU: 1, powerInlets: [{ label: 'PSU 1', type: 'iec-60320-c14' }] },
        ] });
      _invalidateIdx(); _renderAllNow();
    });
    const prima = await p.evaluate(() => JSON.stringify(state.powerCables) + JSON.stringify(state.nodes));
    const finestra = () => p.locator('#label-export-overlay.open');
    const vai = '#label-export-overlay .tool-modal-footer .toolbar-btn.primary';

    // dal menu Esporta: tutti i cavi (due), CSV con le copie
    await p.click('[data-act="impexp-toggle"]');
    assert.equal(await p.locator('#impexp-dropdown [data-act="power-cable-labels"], #impexp-dropdown [data-act="export-power-cables-csv"]').count(), 0, 'nel menu non ci sono piu\' le due voci a parte');
    await p.click('#impexp-dropdown [onclick*="openLabelExportOptions"]');
    await finestra().waitFor();
    // il progetto di prova non ha cavi di rete: la scheda vuota resta spenta e la finestra si apre gia' su quelli di alimentazione
    assert.equal(await p.locator('#lblexp-tab-net').isDisabled(), true, 'senza cavi di rete la scheda e\' spenta');
    assert.match(await p.locator('#lblexp-n-net').innerText(), /nessun cavo|no cables/);
    assert.equal(await p.evaluate(() => typeof window._cableLabelRows + '/' + typeof window._genericGridFromUi), 'function/function', 'export.js da\' alla scheda alimentazione il conto dei cavi di rete e la griglia (senza, la scheda rete risultava sempre vuota)');
    await p.click('[data-act="lblexp-target"][data-target="power"]');
    assert.equal(await p.locator('#label-export-overlay [name="pcab-lbl-scope"]').count(), 0, 'dal menu non c\'e\' la scelta «solo questo»');
    assert.match(await p.locator('#lblexp-preview').innerText(), /2 etichette|2 labels/, 'due cavi, una copia ciascuno');
    await p.fill('#label-export-overlay [data-pcab-copies]', '2');
    assert.match(await p.locator('#lblexp-preview').innerText(), /4 etichette/, 'l\'anteprima segue le copie');
    await p.check('#label-export-overlay [data-pcab-field="tipo_cavo"]');
    await p.check('#label-export-overlay [data-pcab-field="lunghezza"]');
    const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 5000 }), p.click(vai)]);
    const righe = fs.readFileSync(await dl.path(), 'utf8').slice(1).split('\r\n');
    assert.match(dl.suggestedFilename(), /_power_labels\.csv$/);
    assert.equal(righe[0], '"riga1","riga2","tipo_cavo","lunghezza_m"');
    assert.equal(righe.length, 5, 'intestazione + 2 cavi x 2 copie');
    assert.equal(righe[1], '"PDU-A · presa 1","-> SRV-01 · PSU 1","C13-C14","1.5"');
    assert.equal(righe[3], '"PDU-A · presa 2","-> SRV-02 · PSU 1","",""', 'il cavo senza dati scritti: celle vuote, mai inventate');
    assert.equal(await finestra().count(), 0, 'dopo lo scaricamento la finestra si chiude');

    // dalla scheda del cavo: «solo questo», PDF dal server
    await p.click('[data-act="rack-face"][data-face="rear"]'); await p.waitForTimeout(400);
    const pt = await p.evaluate(() => {
      const el = document.querySelector('.power-cable-hit[data-pdu="pdu1"][data-outlet="0"]');
      const q = el.getPointAtLength(el.getTotalLength() / 2), m = el.getScreenCTM();
      return { x: q.x * m.a + q.y * m.c + m.e, y: q.x * m.b + q.y * m.d + m.f };
    });
    await p.mouse.click(pt.x, pt.y); await p.waitForTimeout(400);
    // La scheda del cavo non ha piu' etichetta ne' «Stampa etichetta»: si stampa da Esporta etichette, che vede la scheda aperta.
    await p.waitForSelector('#props-panel [data-pcfield="type"]');
    assert.equal(await p.locator('#props-panel .pcab-label, #props-panel [data-act="power-cable-labels"]').count(), 0);
    await p.evaluate(() => window.openLabelExportOptions({ target: 'power' }));
    await finestra().waitFor();
    assert.equal(await p.locator('#lblexp-tab-power').getAttribute('aria-selected'), 'true', 'dalla scheda del cavo si apre gia\' sui cavi di alimentazione');
    assert.equal(await p.locator('#label-export-overlay [name="pcab-lbl-scope"][value="one"]').isChecked(), true);
    assert.match(await p.locator('#lblexp-preview').innerText(), /1 etichett/);
    await p.selectOption('#lblexp-format', 'avery-l7651');
    assert.equal(await p.locator('#lblexp-wrap-row').isVisible(), true, 'la bandierina si offre anche per i cavi di alimentazione');
    await p.check('#lblexp-wrap');
    assert.equal(await p.locator('#lblexp-preview .pcab-lbl-fold').count(), 1, 'l\'anteprima mostra le due meta\'');
    // la scritta non si schiaccia contro la piega: almeno 6 px d'aria sopra e sotto (come nel PDF, dove ogni meta' centra il suo testo)
    const gaps = await p.evaluate(() => {
      const r = (e) => e.getBoundingClientRect(); const fold = r(document.querySelector('#lblexp-preview .pcab-lbl-fold'));
      const l2 = [...document.querySelectorAll('#lblexp-preview .pcab-lbl-l2')].map(r), l1 = [...document.querySelectorAll('#lblexp-preview .pcab-lbl-l1')].map(r);
      return { above: fold.top - l2[0].bottom, below: l1[1].top - fold.bottom };
    });
    assert.ok(gaps.above >= 6 && gaps.below >= 6, 'aria dalla piega: ' + JSON.stringify(gaps));
    const [pdf] = await Promise.all([p.waitForEvent('download', { timeout: 15000 }), p.click(vai)]);
    assert.match(pdf.suggestedFilename(), /_power_labels\.pdf$/);
    assert.equal(fs.readFileSync(await pdf.path()).slice(0, 4).toString(), '%PDF');

    assert.equal(await p.evaluate(() => JSON.stringify(state.powerCables) + JSON.stringify(state.nodes)), prima, 'stampare etichette non scrive nel progetto');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

'use strict';
// Etichette dei cavi di alimentazione: la finestra si apre dalla scheda del cavo («solo questo») e dal menu Esporta (tutti);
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
    const finestra = () => p.locator('#pcab-labels-overlay.open');

    // dal menu Esporta: tutti i cavi (due), CSV con le copie
    await p.click('[data-act="impexp-toggle"]');
    await p.click('[data-act="power-cable-labels"]');
    await finestra().waitFor();
    assert.equal(await p.locator('#pcab-labels-overlay [name="pcab-lbl-scope"]').count(), 0, 'dal menu non c\'e\' la scelta «solo questo»');
    assert.match(await p.locator('#pcab-labels-overlay [data-pcab-preview]').innerText(), /2 etichette|2 labels/, 'due cavi, una copia ciascuno');
    await p.fill('#pcab-labels-overlay [data-pcab-copies]', '2');
    assert.match(await p.locator('#pcab-labels-overlay [data-pcab-preview]').innerText(), /4 etichette/, 'l\'anteprima segue le copie');
    await p.check('#pcab-labels-overlay [data-pcab-field="tipo_cavo"]');
    await p.check('#pcab-labels-overlay [data-pcab-field="lunghezza"]');
    const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 5000 }), p.click('[data-act="pcab-lbl-go"]')]);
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
    await p.waitForSelector('#props-panel [data-act="power-cable-labels"]');
    await p.click('#props-panel [data-act="power-cable-labels"]');
    await finestra().waitFor();
    assert.equal(await p.locator('#pcab-labels-overlay [name="pcab-lbl-scope"][value="one"]').isChecked(), true);
    assert.match(await p.locator('#pcab-labels-overlay [data-pcab-preview]').innerText(), /1 etichett/);
    await p.selectOption('#pcab-labels-overlay [data-pcab-format]', 'avery-l7651');
    const [pdf] = await Promise.all([p.waitForEvent('download', { timeout: 15000 }), p.click('[data-act="pcab-lbl-go"]')]);
    assert.match(pdf.suggestedFilename(), /_power_labels\.pdf$/);
    assert.equal(fs.readFileSync(await pdf.path()).slice(0, 4).toString(), '%PDF');

    assert.equal(await p.evaluate(() => JSON.stringify(state.powerCables) + JSON.stringify(state.nodes)), prima, 'stampare etichette non scrive nel progetto');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

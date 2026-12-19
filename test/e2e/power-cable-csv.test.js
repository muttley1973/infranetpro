'use strict';
// «CSV — registro completo dei cavi», un formato della scheda «Cavi di alimentazione» della finestra «Esporta etichette»: una riga per cavo, con le intestazioni nella lingua dell'app, i valori scritti dalla persona
// (niente lunghezze inventate) e le virgolette raddoppiate. Senza cavi il file non si scarica e lo dice.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('finestra Esporta etichette: il registro CSV dei cavi di alimentazione', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const p = await (await browser.newContext({ viewport: { width: 1500, height: 950 }, acceptDownloads: true })).newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(srv.baseURL, { waitUntil: 'load' });
    await p.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await p.waitForLoadState('networkidle');
    await p.waitForTimeout(1200);
    const carica = async (powerCables) => {
      await p.evaluate((pc) => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        Object.assign(state, { racks: [{ id: 'r1', name: 'Rack-Sala', sizeU: 12 }], currentRack: 'r1', links: [], ports: {}, powerCables: pc,
          nodes: [
            { id: 'pdu1', type: 'pdu', name: 'PDU-A', rackId: 'r1', rackU: 12, sizeU: 1, pduOutletCount: 4,
              powerOutlets: [{ id: 'po_1', connectionOvr: { deviceId: 'srv1', deviceName: 'SRV-01', portName: 'PSU 1' } }, {}, {}, {}] },
            { id: 'srv1', type: 'server', name: 'SRV-01', rackId: 'r1', rackU: 8, sizeU: 2, powerInlets: [{ id: 'pi_1', label: 'PSU 1', type: 'iec-60320-c14' }] },
          ] });
        _invalidateIdx(); _renderAllNow();
      }, powerCables);
    };
    const scarica = async () => {
      await p.click('[data-act="impexp-toggle"]');
      await p.click('#impexp-dropdown [onclick*="openLabelExportOptions"]');
      await p.click('[data-act="lblexp-target"][data-target="power"]');
      await p.selectOption('#lblexp-format', 'registry');
      assert.equal(await p.locator('#lblexp-power').isVisible(), false, 'il registro e\' la tabella intera: niente copie ne\' campi da scegliere');
      const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 5000 }), p.click('#label-export-overlay .tool-modal-footer .toolbar-btn.primary')]);
      return { name: dl.suggestedFilename(), text: fs.readFileSync(await dl.path(), 'utf8') };
    };

    await carica([{ id: 'cab_1', a: { nodeId: 'pdu1', outletId: 'po_1', label: 'P1' }, b: { nodeId: 'srv1', inletId: 'pi_1', label: 'PSU 1' }, type: 'C13-C14', lengthM: 1.5, color: 'red', note: 'dietro "il" montante' }]);
    const f = await scarica();
    assert.match(f.name, /_power_cables\.csv$/);
    assert.ok(f.text.startsWith('﻿'), 'BOM per Excel');
    const righe = f.text.slice(1).split('\r\n');
    assert.equal(righe.length, 2, 'intestazione + un cavo');
    assert.match(righe[0], /^"Da \(fornisce\)","Presa","A \(alimentato\)","Ingresso","Tipo cavo","Lunghezza \(m\)","Colore","Nota","Rack","Stato"$/);
    assert.equal(righe[1], '"PDU-A","presa 1","SRV-01","PSU 1","C13-C14","1.5","Rosso","dietro ""il"" montante","Rack-Sala","Collegato"');

    // senza cavi dichiarati: il collegamento sulla presa c'e' comunque, e i campi non dichiarati restano vuoti (mai una lunghezza inventata)
    await carica([]);
    const g = await scarica();
    assert.equal(g.text.slice(1).split('\r\n')[1], '"PDU-A","presa 1","SRV-01","PSU 1","","","","","Rack-Sala","Collegato"');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

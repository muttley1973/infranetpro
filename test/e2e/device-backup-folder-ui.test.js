'use strict';
// Backup degli apparati, fonte «Cartella»: la scheda in Impostazioni › Backup (Prova, Salva, Aggiorna ora), il campo «Nome nel posto» e il segno
// «da cartella» sulla data, nella scheda dell'apparato e nella pagina del progetto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('backup degli apparati: cartella dei file → «da cartella» sull\'apparato e sulla pagina', { skip: SKIP }, async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-e2e-bk-'));
  const put = (name, content, daysAgo) => { const f = path.join(folder, name); fs.writeFileSync(f, content); const t = new Date(Date.now() - daysAgo * 864e5); fs.utimesSync(f, t, t); };
  put('sw-core_2026-01-01.cfg', 'configurazione', 1);
  put('fw.cfg', '', 2);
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
      state = _buildDefaultState(); _migrateState(state);
      state.racks = [{ id: 'r', name: 'Armadio', sizeU: 12, x: 640, y: 120 }]; state.currentRack = 'r';
      state.nodes = [
        { id: 'sw', type: 'switch', name: 'SW-CORE', rackId: 'r', rackU: 7, sizeU: 1, ports: 24 },
        { id: 'fw', type: 'firewall', name: 'FW', rackId: 'r', rackU: 9, sizeU: 1, ports: 8 },
        { id: 'ap', type: 'ap', name: 'AP sala riunioni', x: 300, y: 260, ports: 1 },
      ];
      state.links = []; state.ports = {}; _invalidateIdx(); _renderAllNow();
      markDirty();
    });
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => !window._isDirty, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(500);

    // ── Impostazioni › Backup: la scheda della cartella ──
    await page.click('[data-act="settings-open"]').catch(async () => { await page.click('[data-act="user-menu-toggle"]'); await page.click('[data-act="settings-open"]'); });
    await page.click('[data-act="settings-tab"][data-tab="backup"]');
    await page.waitForSelector('#bkdset-card #bkdset-path');
    assert.match(await page.textContent('#bkdset-card'), /Nessuna cartella/);
    assert.equal(await page.locator('#bkdset-card [data-act="devbk-sync"]').isDisabled(), true, 'senza cartella «Aggiorna ora» non si preme');

    await page.fill('#bkdset-path', path.join(folder, 'non-esiste'));
    await page.click('[data-act="devbk-test"]');
    await page.waitForSelector('#bkdset-card .um-msg.err');
    assert.match(await page.textContent('#bkdset-card .um-msg'), /non esiste sul server/);
    assert.ok(!(await page.textContent('#bkdset-card .um-msg')).includes(folder), 'il messaggio non ripete il percorso');

    await page.fill('#bkdset-path', 'relativa');
    await page.click('[data-act="devbk-save"]');
    await page.waitForSelector('#bkdset-card .um-msg.err');
    assert.match(await page.textContent('#bkdset-card .um-msg'), /percorso completo/);

    await page.fill('#bkdset-path', folder);
    await page.click('[data-act="devbk-test"]');
    await page.waitForSelector('#bkdset-card .um-msg.ok');
    assert.match(await page.textContent('#bkdset-card .um-msg'), /2 file · 2 apparati riconosciuti su 2/, 'l\'AP ha un nome con spazi: non ha un nome valido nel posto');
    assert.equal(await page.inputValue('#bkdset-path'), folder, 'il campo non si svuota ai ridisegni');
    assert.match(await page.textContent('#bkdset-card'), /Nessuna cartella/, 'Prova non salva');

    await page.click('[data-act="devbk-save"]');
    await page.waitForSelector('#bkdset-card .set-chip.ok');
    await page.click('[data-act="devbk-sync"]');
    await page.waitForFunction(() => /Letta adesso/.test((document.querySelector('#bkdset-card .um-msg') || {}).textContent || ''));
    assert.match(await page.textContent('#bkdset-card .um-msg'), /2 apparati su 2/);
    await page.click('[data-act="settings-close"]');

    // ── la scheda dell'apparato: «da cartella», «Non riuscito» per il file vuoto ──
    await page.evaluate(() => { selType = 'node'; selId = 'sw'; _propsExplicit = true; renderProps(); });
    await page.locator('#props-panel .ptile[data-area="manage"]').click();
    await page.locator('details[data-section="backup"]').evaluate((d) => { d.open = true; });
    await page.waitForFunction(() => /da cartella/.test((document.querySelector('details[data-section="backup"]') || {}).textContent || ''));
    assert.match(await page.textContent('details[data-section="backup"] summary .bkd-chip'), /Aggiornato/);
    assert.equal(await page.evaluate(() => nodeById('sw').backup), undefined, 'il misurato non si scrive nel progetto');
    assert.equal(await page.locator('details.bkd-set').evaluate((d) => d.open), true, 'senza un metodo dichiarato le impostazioni sono aperte');
    assert.match(await page.textContent('.bkd-host-default'), /SW-CORE/, 'col nome vuoto la scheda dice quale si usa');

    // «Nome nel posto»: un nome valido si salva, uno con spazi no
    await page.fill('input[data-change="backup-host"]', 'sw core');
    await page.locator('input[data-change="backup-host"]').blur();
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => (nodeById('sw').backup || {}).host), undefined);
    await page.evaluate(() => { const o = document.querySelector('.modal-overlay [data-act="modal-resolve"], [data-act="modal-resolve"]'); if (o) o.click(); });
    await page.fill('input[data-change="backup-host"]', 'sw-core');
    await page.locator('input[data-change="backup-host"]').blur();
    await page.waitForFunction(() => (nodeById('sw').backup || {}).host === 'sw-core');

    // ── la pagina del progetto ──
    await page.evaluate(() => document.querySelector('[data-act="backup-sheet-open"]').click());
    await page.waitForSelector('#bkd-body .bkd-table');
    const rows = await page.$$eval('#bkd-body tbody tr', (r) => r.map((x) => [x.cells[0].innerText.split('\n')[0], x.cells[2].innerText, x.cells[3].innerText.replace(/\s+/g, ' ')]));
    assert.deepEqual(rows.find((r) => r[0] === 'SW-CORE'), ['SW-CORE', 'Aggiornato', 'ieri da cartella']);
    assert.equal(rows.find((r) => r[0] === 'FW')[1], 'Non riuscito', 'un file vuoto è un backup non riuscito');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); try { fs.rmSync(folder, { recursive: true, force: true }); } catch (_) { /* temp */ } }
});

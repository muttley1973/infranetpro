'use strict';
// Backup degli apparati, fonte «Ansible (Semaphore)»: la scheda in Impostazioni › Backup (Prova, scelte, Salva, token che non torna) e
// «Esegui backup ora» nella scheda dell'apparato, contro un Semaphore FINTO (test/fixtures/fake-semaphore.js).
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer, startFakeSemaphore;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); ({ startFakeSemaphore } = require('../fixtures/fake-semaphore.js')); }

test('semaphore: accesso, scelte, token che non torna, «Esegui backup ora» fino a «riuscito»', { skip: SKIP }, async () => {
  const TOKEN = 'tok-e2e-segretissimo';
  process.env.INFRANET_BACKUP_WATCH_MS = '300';          // il server guarda il lavoro ogni 0,3 s (il server di prova eredita l'ambiente)
  const fake = await startFakeSemaphore({ token: TOKEN });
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
        { id: 'a', type: 'switch', name: 'ACC-SW-1', rackId: 'r', rackU: 9, sizeU: 1, ports: 24, backup: { method: 'ansible' } },
        { id: 'b', type: 'switch', name: 'ACC-SW-2', rackId: 'r', rackU: 7, sizeU: 1, ports: 24, backup: { method: 'manual' } },
      ];
      state.links = []; state.ports = {}; _invalidateIdx(); _renderAllNow(); markDirty();
    });
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => !window._isDirty, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(500);

    // ── Impostazioni › Backup: la scheda di Semaphore ──
    await page.click('[data-act="settings-open"]').catch(async () => { await page.click('[data-act="user-menu-toggle"]'); await page.click('[data-act="settings-open"]'); });
    await page.click('[data-act="settings-tab"][data-tab="backup"]');
    await page.waitForSelector('#bkdsem-card #bkdsem-url');
    assert.match(await page.textContent('#bkdsem-card'), /Non impostato/);
    await page.fill('#bkdsem-url', fake.url);
    await page.fill('#bkdsem-token', 'sbagliato');
    await page.click('[data-act="devbk-sem-test"]');
    await page.waitForSelector('#bkdsem-card .um-msg.err');
    assert.match(await page.textContent('#bkdsem-card .um-msg'), /rifiutato il token/);
    await page.fill('#bkdsem-token', TOKEN);
    await page.click('[data-act="devbk-sem-test"]');
    await page.waitForSelector('#bkdsem-card .um-msg.ok');
    assert.match(await page.textContent('#bkdsem-card .um-msg'), /progetti trovati: 2/);
    assert.equal(await page.inputValue('#bkdsem-url'), fake.url, 'il campo non si svuota ai ridisegni');
    await page.selectOption('#bkdsem-project', '1');
    await page.waitForFunction(() => document.querySelectorAll('#bkdsem-template option').length === 2);
    assert.deepEqual(await page.$$eval('#bkdsem-template option', (o) => o.map((x) => x.textContent)), ['— scegli (premi Prova) —', 'Backup AOS-CX'], 'solo i modelli Ansible');
    await page.selectOption('#bkdsem-template', '4');
    await page.click('[data-act="devbk-sem-save"]');
    await page.waitForSelector('#bkdsem-card .set-chip.ok');
    assert.match(await page.textContent('#bkdsem-card'), /già impostato/);
    assert.equal(await page.locator('#bkdsem-token').count(), 0, 'il token non e\' piu\' nel campo');
    assert.ok(!(await page.content()).includes(TOKEN), 'il token non e\' da nessuna parte nella pagina');
    await page.click('[data-act="settings-close"]');

    // ── la scheda dell'apparato: il tasto c'e' solo per chi ha il metodo Ansible ──
    await page.evaluate(() => { selType = 'node'; selId = 'b'; _propsExplicit = true; renderProps(); });
    await page.locator('#props-panel .ptile[data-area="manage"]').click();
    const open = async () => { if (!(await page.locator('details[data-section="backup"]').evaluate((d) => d.open))) await page.click('details[data-section="backup"] summary'); };   // un clic vero: l'apertura si ricorda anche quando il pannello si ridisegna
    await open();
    await page.waitForTimeout(600);
    assert.equal(await page.locator('[data-act="backup-run"]').count(), 0, 'metodo Manuale: nessun tasto');
    await page.evaluate(() => { selId = 'a'; renderProps(); });
    const tile = page.locator('#props-panel .ptile[data-area="manage"]'); if (await tile.count()) await tile.click();
    await open();
    await page.waitForSelector('[data-act="backup-run"]');
    assert.match(await page.textContent('details[data-section="backup"] label[for], details[data-section="backup"] .prop-group:nth-child(3) label'), /Nome in Semaphore/);

    await page.click('[data-act="backup-run"]');
    await page.waitForFunction(() => /in esecuzione/.test(document.querySelector('details[data-section="backup"]').textContent), null, { timeout: 8000 });
    assert.equal(await page.locator('[data-act="backup-run"]').isDisabled(), true, 'mentre gira non si rilancia');
    assert.deepEqual(fake.launched.map((x) => [x.template_id, x.limit]), [[4, 'ACC-SW-1']]);

    // il lavoro finisce: la pagina se ne accorge da sola
    const t = fake.tasks.find((x) => ((x.params || {}).limit || [])[0] === 'ACC-SW-1'); t.status = 'success'; t.end = new Date().toISOString();
    await page.waitForFunction(() => /da Semaphore/.test(document.querySelector('details[data-section="backup"]').textContent), null, { timeout: 20000 });
    assert.match(await page.textContent('details[data-section="backup"] summary .bkd-chip'), /Aggiornato/);
    assert.equal(await page.evaluate(() => (nodeById('a').backup || {}).at), undefined, 'il misurato non si scrive nel progetto');

    // la pagina del progetto
    await page.evaluate(() => document.querySelector('[data-act="backup-sheet-open"]').click());
    await page.waitForSelector('#bkd-body .bkd-table');
    const rows = await page.$$eval('#bkd-body tbody tr', (r) => r.map((x) => [x.cells[0].innerText.split('\n')[0], x.cells[3].innerText.replace(/\s+/g, ' ')]));
    assert.deepEqual(rows.find((r) => r[0] === 'ACC-SW-1'), ['ACC-SW-1', 'oggi da Semaphore']);
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); await fake.close(); delete process.env.INFRANET_BACKUP_WATCH_MS; }
});

'use strict';
// Il ripristino nel browser, contro un Semaphore FINTO e una cartella di prova (nessun apparato vero): la finestra «Ripristina…» a tre passi.
//  il tasto c'e' solo se il ripristino e' pronto; «Ripristina» resta spento finche' non c'e' la versione, la prova a secco riuscita e l'apparato GIUSTO nel menu;
//  poi backup di sicurezza → ripristino, e con «È una prova» la prova di ripristino compare come «misurata».
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer, startFakeSemaphore;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); ({ startFakeSemaphore } = require('../fixtures/fake-semaphore.js')); }

test('ripristino: tre passi, i freni, il backup di sicurezza e la prova misurata', { skip: SKIP }, async () => {
  const TOKEN = 'tok-e2e-ripristino';
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-e2e-rst-'));
  const put = (name, daysAgo) => { const f = path.join(folder, name); fs.writeFileSync(f, 'configurazione di prova'); const t = new Date(Date.now() - daysAgo * 864e5); fs.utimesSync(f, t, t); };
  put('aruba-lab_2026-12-21_0300.cfg', 1); put('aruba-lab_2026-12-14_0300.cfg', 8);
  Object.assign(process.env, { INFRANET_BACKUP_RESTORE_POLL_MS: '60', INFRANET_BACKUP_RESTORE_FILE_MS: '3000' });
  const fake = await startFakeSemaphore({ token: TOKEN, templates: { 1: [{ id: 4, name: 'Backup', app: 'ansible' }, { id: 6, name: 'Ripristino', app: 'ansible' }] } });
  fake.onLaunch = (task, j) => setTimeout(() => {
    task.status = 'success'; task.end = new Date().toISOString();
    if (task.template_id === 4) fs.writeFileSync(path.join(folder, j.limit + '_2026-12-22_' + task.id + '.cfg'), 'x'.repeat(50));
  }, 150);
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
        { id: 'a', type: 'switch', name: 'aruba-lab', rackId: 'r', rackU: 9, sizeU: 1, ports: 24, backup: { method: 'ansible' } },
        { id: 'b', type: 'switch', name: 'core-sw-1', rackId: 'r', rackU: 7, sizeU: 1, ports: 24, backup: { method: 'ansible' } },
      ];
      state.links = []; state.ports = {}; _invalidateIdx(); _renderAllNow(); markDirty();
    });
    await page.keyboard.press('Control+s');
    await page.waitForFunction(() => !window._isDirty, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(500);

    // le impostazioni (a mano, via rotte): Semaphore con il modello di ripristino, e la cartella
    const put2 = (url, body) => page.evaluate(async ([u, b]) => (await fetch(u, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) })).status, [url, body]);
    assert.equal(await put2('/api/settings/device-backup/folder', { path: folder }), 200);
    // senza il modello di ripristino il tasto non c'e'
    assert.equal(await put2('/api/settings/device-backup/semaphore', { url: fake.url, token: TOKEN, projectId: 1, templateId: 4 }), 200);
    await page.evaluate(() => { selType = 'node'; selId = 'a'; _propsExplicit = true; renderProps(); });
    await page.locator('#props-panel .ptile[data-area="manage"]').click();
    const open = async () => { if (!(await page.locator('details[data-section="backup"]').evaluate((d) => d.open))) await page.click('details[data-section="backup"] summary'); };
    await open(); await page.waitForTimeout(800);
    assert.equal(await page.locator('[data-act="backup-restore-open"]').count(), 0, 'senza modello di ripristino non c\'e\' «Ripristina…»');
    assert.equal(await put2('/api/settings/device-backup/semaphore', { restoreTemplateId: 6 }), 200);
    // col modello ma con l'interruttore SPENTO (di serie) il tasto non c'e' ancora: lo accende l'amministratore
    await page.reload();
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function' && state.nodes.length === 2);
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => { selType = 'node'; selId = state.nodes[0].id; _propsExplicit = true; renderProps(); });
    await page.locator('#props-panel .ptile[data-area="manage"]').click();
    if (!(await page.locator('details[data-section="backup"]').evaluate((d) => d.open))) await page.click('details[data-section="backup"] summary');
    await page.waitForTimeout(800);
    assert.equal(await page.locator('[data-act="backup-restore-open"]').count(), 0, 'col modello ma con il ripristino spento (di serie) non c\'e\' «Ripristina…»');
    assert.equal(await put2('/api/settings/device-backup/restore', { enabled: true }), 200);
    await page.reload();                                     // la pagina rilegge le osservazioni e i metodi pronti
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function' && state.nodes.length === 2);
    await page.waitForLoadState('networkidle');
    const idA = await page.evaluate(() => state.nodes.find((n) => n.name === 'aruba-lab').id), idB = await page.evaluate(() => state.nodes.find((n) => n.name === 'core-sw-1').id);   // la pagina puo' rinumerare gli id al caricamento
    await page.evaluate(() => markDirty()); await page.keyboard.press('Control+s');                 // il server deve avere gli id di adesso
    await page.waitForFunction(() => !window._isDirty, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(500);
    await page.evaluate((a) => { selType = 'node'; selId = a; _propsExplicit = true; renderProps(); }, idA);
    await page.locator('#props-panel .ptile[data-area="manage"]').click();
    await open();
    await page.waitForFunction(() => document.querySelector('[data-act="backup-restore-open"]'), null, { timeout: 15000 });

    // la finestra
    await page.click('[data-act="backup-restore-open"]');
    await page.waitForSelector('#bkr-overlay input[name="bkr-file"]');
    assert.deepEqual(await page.$$eval('#bkr-overlay input[name="bkr-file"]', (r) => r.map((x) => [x.value, x.checked])), [['aruba-lab_2026-12-21_0300.cfg', true], ['aruba-lab_2026-12-14_0300.cfg', false]]);
    // mai provato su questo apparato: la finestra lo dice (e non impedisce niente)
    assert.match(await page.textContent('#bkr-overlay .bkr-never'), /nessuna prova di ripristino/);
    const go = page.locator('[data-act="bkr-go"]');
    assert.equal(await go.isDisabled(), true, 'all\'inizio spento');
    assert.deepEqual(await page.$$eval('#bkr-confirm option', (o) => o.map((x) => x.textContent)), ['— scegli l\'apparato —', 'aruba-lab · Armadio · U9', 'core-sw-1 · Armadio · U7'], 'tutti gli apparati, nessuno scelto');
    await page.selectOption('#bkr-confirm', String(idA));
    assert.equal(await go.isDisabled(), true, 'senza prova a secco non si va');
    await page.click('[data-act="bkr-dry"]');
    await page.waitForFunction(() => /riuscita/.test(document.querySelector('#bkr-overlay').textContent), null, { timeout: 15000 });
    assert.equal(await go.isDisabled(), false, 'versione + prova a secco + apparato giusto');
    await page.selectOption('#bkr-confirm', String(idB));
    assert.equal(await go.isDisabled(), true, 'un altro apparato: spento');
    await page.selectOption('#bkr-confirm', String(idA));
    await page.check('#bkr-test');
    // cambiare versione annulla la prova a secco
    await page.check('input[name="bkr-file"][value="aruba-lab_2026-12-14_0300.cfg"]');
    assert.equal(await go.isDisabled(), true, 'un\'altra versione: serve una nuova prova a secco');
    await page.check('input[name="bkr-file"][value="aruba-lab_2026-12-21_0300.cfg"]');
    await page.click('[data-act="bkr-dry"]');
    await page.waitForFunction(() => document.querySelector('[data-act="bkr-go"]') && !document.querySelector('[data-act="bkr-go"]').disabled, null, { timeout: 15000 });
    await go.click();
    await page.waitForFunction(() => /Ripristino riuscito\./.test(document.querySelector('#bkr-overlay').textContent), null, { timeout: 30000 });
    assert.match(await page.textContent('#bkr-overlay'), /Ultima prova di ripristino registrata \(misurata\)/);
    assert.deepEqual(fake.launched.map((x) => [x.template_id, !!x.dry_run]), [[6, true], [6, true], [4, false], [6, false]], 'due prove a secco, la sicurezza, il ripristino');
    assert.deepEqual(JSON.parse(fake.launched[3].environment), { backup_file: 'aruba-lab_2026-12-21_0300.cfg' });

    // chiusa la finestra, la scheda dice «misurata»
    await page.click('#bkr-overlay [data-act="bkr-close"]');
    await page.waitForFunction(() => /misurata/.test(document.querySelector('details[data-section="backup"]').textContent), null, { timeout: 15000 });
    assert.equal(await page.evaluate((id) => (nodeById(id).backup || {}).testedAt, idA), undefined, 'il misurato non si scrive nel progetto');
    // dopo una prova riuscita l'avviso non c'e' piu'; un altro apparato mai provato ce l'ha ancora
    await page.click('[data-act="backup-restore-open"]');
    await page.waitForSelector('#bkr-overlay input[name="bkr-file"]');
    assert.equal(await page.locator('#bkr-overlay .bkr-never').count(), 0, 'aruba-lab ha la sua prova misurata: niente avviso');
    await page.click('#bkr-overlay [data-act="bkr-close"]');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); await fake.close(); try { fs.rmSync(folder, { recursive: true, force: true }); } catch (_) { /* temp */ } for (const k of ['INFRANET_BACKUP_RESTORE_POLL_MS', 'INFRANET_BACKUP_RESTORE_FILE_MS']) delete process.env[k]; }
});

'use strict';
// Impostazioni › Backup, nel browser e sulla rotta vera: scarico con password, lettura (password mancante / sbagliata / giusta),
// ripristino con conferma, e le regole del server (conferma obbligatoria, niente scrittura in anteprima).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('backup: la scheda scarica, legge e ripristina; il server vuole la conferma', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-bkui-'));
  try {
    const page = await (await browser.newContext({ viewport: { width: 1300, height: 1000 }, acceptDownloads: true })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0);
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => document.querySelector('[data-act="settings-open"]').click());
    await page.click('#set-tab-backup');
    await page.waitForSelector('#set-backup-body .bk-part');
    assert.equal(await page.locator('#set-backup-body .bk-part input:checked').count(), 5, 'Completo: tutte le parti spuntate');
    await page.click('[data-preset="wan"]');
    assert.equal(await page.locator('#set-backup-body .bk-part input:checked').count(), 1, 'Solo WAN: una parte');
    await page.click('[data-preset="full"]');

    // senza password: rifiutato; password diverse: rifiutato
    await page.click('[data-act="backup-download"]');
    assert.match(await page.textContent('#bk-msg-dl'), /password/i);
    await page.fill('#bk-pw', 'una password lunga'); await page.fill('#bk-pw2', 'un\'altra password');
    await page.click('[data-act="backup-download"]');
    assert.match(await page.textContent('#bk-msg-dl'), /non sono uguali/);
    // «senza credenziali»: niente password, Impostazioni e Accessi si spengono
    await page.check('[data-change="backup-nocreds"]');
    assert.equal(await page.locator('#set-backup-body .bk-part input:checked').count(), 3);
    assert.equal(await page.locator('#bk-pw').isDisabled(), true);
    await page.uncheck('[data-change="backup-nocreds"]');
    await page.fill('#bk-pw', 'una password lunga'); await page.fill('#bk-pw2', 'una password lunga');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('[data-act="backup-download"]')]);
    const file = path.join(tmp, 'b.infranetbak'); await dl.saveAs(file);
    assert.match(dl.suggestedFilename(), /^infranet-backup-\d{8}-\d{6}\.infranetbak$/);
    assert.equal(await page.inputValue('#bk-pw'), '', 'la password non resta nella pagina');
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.subarray(0, 8).toString('latin1'), 'INFRABK1');
    assert.equal(bytes.includes(Buffer.from('admin')), false, 'cifrato: i nomi degli utenti non si leggono');

    // lettura: manca la password, sbagliata, giusta
    await page.setInputFiles('#bk-file', file);
    assert.match(await page.textContent('.bk-pick-name'), /b\.infranetbak/);
    await page.click('[data-act="backup-read"]');
    await page.waitForSelector('#bk-msg-rs.err');
    await page.fill('#bk-rpw', 'sbagliata sbagliata'); await page.click('[data-act="backup-read"]');
    await page.waitForFunction(() => /Password sbagliata/.test(document.querySelector('#bk-msg-rs').textContent));
    await page.fill('#bk-rpw', 'una password lunga'); await page.click('[data-act="backup-read"]');
    await page.waitForSelector('.bk-preview');
    assert.ok(await page.locator('.bk-preview .bk-part').count() >= 1);

    // il server: niente conferma, niente scrittura
    const usersBefore = fs.readFileSync(path.join(path.dirname(srv.projectsDir), 'users.json'), 'utf8');
    const r0 = await fetch(srv.baseURL + '/api/backup/restore', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'X-Backup-Password': 'una password lunga', 'X-Backup-Parts': 'access' }, body: bytes });
    assert.equal(r0.status, 400);
    assert.equal(fs.readFileSync(path.join(path.dirname(srv.projectsDir), 'users.json'), 'utf8'), usersBefore);
    const r1 = await fetch(srv.baseURL + '/api/backup/preview', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: Buffer.from('non sono un backup') });
    assert.equal((await r1.json()).code, 'not-backup');

    // ripristino dal pulsante: conferma, poi messaggio con la copia di prima
    await page.click('[data-act="backup-restore"]');
    await page.click('[data-act="modal-resolve"][data-val="1"]');
    await page.waitForSelector('#bk-msg-rs.ok');
    assert.match(await page.textContent('#bk-msg-rs'), /before-restore-\d{8}-\d{6}\.infranetbak/);
    assert.equal(await page.inputValue('#bk-rpw'), '', 'nemmeno la password del file resta');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

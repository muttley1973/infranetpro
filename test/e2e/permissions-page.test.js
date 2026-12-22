'use strict';
// Utenti e accessi › Permessi nel browser vero: la tabella ha una riga per voce del registro, la colonna dell'amministratore è fissa,
// un interruttore acceso e salvato cambia davvero il cancello del server, «Ripristina» lo riporta com'era.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');

test('Permessi: tabella, colonna admin fissa, salva, il cancello segue, ripristina', { skip: process.env.RUN_E2E !== '1' }, async () => {
  const { chromium } = require('playwright-core');
  const password = 'perm-e2e-password';
  const passwordHash = require('bcryptjs').hashSync(password, 4);
  const srv = await startServer({ users: [{ id: 1, username: 'admin', role: 'admin', passwordHash }, { id: 2, username: 'vista', role: 'viewer', passwordHash }] });
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const url = srv.baseURL;
    const p = await (await browser.newContext({ viewport: { width: 1400, height: 950 } })).newPage();
    assert.equal((await p.request.post(url + '/api/auth/login', { data: { username: 'admin', password } })).status(), 200);
    await p.goto(url);
    await p.waitForFunction(() => window.currentProjectId > 0);
    const pid = await p.evaluate(() => window.currentProjectId);
    await p.locator('[data-act="user-menu-toggle"]').click();
    await p.locator('[data-act="user-manager-open"]').click();
    const larg = () => p.locator('#user-manager-modal').evaluate((e) => Math.round(e.getBoundingClientRect().width));
    assert.ok(Math.abs((await larg()) - 720) <= 2, 'la scheda Utenti ha la larghezza normale (720px)');
    await p.locator('#um-tab-perm').click();
    await p.waitForTimeout(400);   // la finestra si allarga con una transizione
    assert.ok((await larg()) >= 1300, 'la tabella dei permessi usa tutta la larghezza (96% di 1400): ' + (await larg()));
    await p.locator('#um-tab-users').click();
    await p.waitForTimeout(400);
    assert.ok(Math.abs((await larg()) - 720) <= 2, 'tornando agli Utenti si restringe');
    await p.locator('#um-tab-perm').click();
    await p.locator('.set-perm-row:not(.set-perm-head)').first().waitFor();
    const RIGHE = 18;   // le 4 del giro automatico + le 13 di base del progetto + «Backup degli apparati: eseguire ora» (lib/permissions.js)
    assert.equal(await p.locator('.set-perm-row:not(.set-perm-head)').count(), RIGHE);
    const admins = p.locator('.set-perm-sw[data-role="admin"]');
    assert.equal(await admins.count(), RIGHE);
    for (let i = 0; i < RIGHE; i++) { assert.equal(await admins.nth(i).isDisabled(), true); assert.equal(await admins.nth(i).isChecked(), true); }
    assert.match(await p.locator('#set-perm-chip').innerText(), /iniziali|Starting/);
    // il visualizzatore, prima: niente
    const viewer = await browser.newContext();
    assert.equal((await viewer.request.post(url + '/api/auth/login', { data: { username: 'vista', password } })).status(), 200);
    const gate = async () => (await viewer.request.get(url + '/api/projects/' + pid + '/automation')).status();
    assert.equal(await gate(), 403);
    // si accende «vedere» al visualizzatore e si salva
    await p.locator('.set-perm-sw[data-cap="automation.view"][data-role="viewer"]').check();
    assert.match(await p.locator('#set-perm-chip').innerText(), /salvat|Unsaved|non|not/i);
    await p.locator('[data-act="settings-perm-save"]').click();
    await p.locator('#set-perm-msg.ok').waitFor();
    assert.match(await p.locator('#set-perm-chip').innerText(), /1/);
    assert.equal(await p.locator('.set-perm-cell.changed').count(), 1);
    assert.equal(await gate(), 200, 'il cancello del server ha seguito la tabella');
    // ripristina
    await p.locator('[data-act="settings-perm-reset"]').click();
    await p.locator('#set-perm-msg.ok').waitFor();
    assert.equal(await p.locator('.set-perm-cell.changed').count(), 0);
    assert.equal(await gate(), 403);
  } finally {
    if (browser) await browser.close();
    await srv.close();
  }
});

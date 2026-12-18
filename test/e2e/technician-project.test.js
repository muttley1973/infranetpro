'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');

test('Tecnico: concessione dal menu, modifica e revoca in una sessione reale', { skip: process.env.RUN_E2E !== '1' }, async () => {
  const { chromium } = require('playwright-core');
  const password = 'inventory-test-password';
  const passwordHash = require('bcryptjs').hashSync(password, 4);
  const srv = await startServer({ users: [{ id: 1, username: 'admin', role: 'admin', passwordHash }] });
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const admin = await browser.newPage();
    const tech = await browser.newPage();
    const url = srv.baseURL;
    const login = async (page, username) => {
      assert.equal((await page.request.post(url + '/api/auth/login', { data: { username, password } })).status(), 200);
      await page.goto(url);
      await page.waitForFunction(() => window.currentProjectId > 0);
    };
    const api = url + '/api/projects';
    await login(admin, 'admin');
    const project = (await (await admin.request.get(api)).json())[0];
    const extra = await (await admin.request.post(api, { data: { name: 'Sola lettura' } })).json();
    await admin.locator('[data-act="user-menu-toggle"]').click();
    await admin.locator('[data-act="user-manager-open"]').click();
    await admin.locator('#um-new-username').fill('tecnico');
    await admin.locator('#um-new-password').fill(password);
    await admin.locator('#um-new-role').selectOption('technician');
    await admin.locator('[data-act="um-create-user"]').click();
    const access = admin.locator('.um-user-row').filter({ hasText: 'tecnico' }).locator('.um-access');
    await access.locator('summary').click();
    const grant = access.locator('input[value="' + project.id + '"]');
    await grant.check();
    const changeGrant = async () => {
      const saved = admin.waitForResponse(r => r.url().includes('/api/auth/users/') && r.request().method() === 'PUT');
      await access.locator('button').click();
      assert.equal((await saved).status(), 200);
    };
    await changeGrant();
    await login(tech, 'tecnico');
    await tech.waitForFunction(() => document.querySelector('#project-select').options.length > 0);
    await tech.locator('#project-select').selectOption(String(project.id));
    await tech.waitForFunction(id => window.currentProjectId === id && !document.body.classList.contains('viewer-mode'), project.id);
    const state = (await (await admin.request.get(api + '/' + project.id)).json()).state;
    const first = state.nodes.find(n => n.type === 'switch');
    first.integration = { driver: 'snmp-v2c', community: 'isolated-test-value' };
    assert.equal((await admin.request.put(api + '/' + project.id, { data: { state } })).status(), 200);
    await tech.reload();
    await tech.waitForFunction(() => document.querySelector('#project-select').options.length > 0);
    await tech.locator('#project-select').selectOption(String(project.id));
    await tech.waitForFunction(id => window.currentProjectId === id && !document.body.classList.contains('viewer-mode'), project.id);
    const edits = await tech.evaluate(() => {
      state.racks[0].name = 'Armadio Nord';
      state.links[0].label = 'Tratta Nord';
      state.nodes.find(n => n.type === 'switch').name = 'Switch Nord';
      markDirty();
      return state.nodes.find(n => n.type === 'switch').integration.community;
    });
    assert.equal(edits, '');
    // il PATCH che porta le modifiche di questo test (un salvataggio automatico di prima non conta: non le ha dentro)
    const saved = tech.waitForResponse(r => r.url().endsWith('/inventory') && r.request().method() === 'PATCH' && String(r.request().postData() || '').includes('Armadio Nord'));
    await tech.locator('#btn-save').click();
    const result = await saved;
    assert.equal(result.status(), 200, await result.text());
    const updated = (await (await admin.request.get(api + '/' + project.id)).json()).state;
    assert.equal(updated.racks[0].name, 'Armadio Nord');
    assert.equal(updated.links[0].label, 'Tratta Nord');
    assert.equal(updated.nodes.find(n => n.id === first.id).name, 'Switch Nord');
    assert.deepEqual(updated.nodes.find(n => n.id === first.id).integration, first.integration);
    assert.equal((await tech.request.get(url + '/api/auth/users')).status(), 403);
    assert.equal((await tech.request.put(api + '/' + project.id, { data: { name: 'rename' } })).status(), 403);
    assert.equal((await tech.request.patch(api + '/' + extra.id + '/inventory', { data: {} })).status(), 403);
    assert.equal((await tech.request.patch(api + '/' + project.id + '/inventory', { data: {} })).status(), 409);
    await tech.locator('#project-select').selectOption(String(extra.id));
    await tech.waitForFunction(() => document.body.classList.contains('viewer-mode'));
    assert.ok(await tech.locator('#btn-save').isDisabled());
    await tech.locator('#project-select').selectOption(String(project.id));
    await tech.waitForFunction(() => !document.body.classList.contains('viewer-mode'));
    await access.locator('summary').click();
    await grant.uncheck();
    await changeGrant();
    assert.equal((await tech.request.patch(api + '/' + project.id + '/inventory', { data: {} })).status(), 403);
  } finally { if (browser) await browser.close(); await srv.close(); }
});

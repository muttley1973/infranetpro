'use strict';
// «Elimina» una scadenza: chiede conferma e, premuto OK, la voce sparisce (prima non spariva mai).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('Scadenze: Annulla tiene la voce, OK la toglie', { skip: !process.env.RUN_E2E, timeout: 90000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-dl-e2e-'));
  process.env.INFRANET_DEADLINES_FILE = path.join(dir, 'deadlines.json');
  const { startServer } = require('./helpers/server');
  const { chromium } = require('playwright-core');
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  t.after(async () => { await browser.close(); await srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const p = await browser.newPage();
  await p.goto(srv.baseURL, { waitUntil: 'load' });
  await p.waitForFunction(() => window.currentProjectId > 0);
  await p.click('[data-act="user-menu-toggle"]');
  await p.click('[data-act="settings-open"]');
  await p.click('#set-tab-deadlines');
  await p.click('[data-act="dl-new"]');
  await p.fill('#dl-form [data-f="name"]', 'Licenza di prova');
  await p.fill('#dl-form [data-f="expires"]', '2030-01-01');
  await p.click('[data-act="dl-save"]');
  await p.locator('.dl-head').first().waitFor();
  await p.locator('[data-act="dl-toggle"]').first().click();
  await p.click('[data-act="dl-delete"]');
  await p.click('[data-act="modal-resolve"][data-val="0"]');
  assert.strictEqual(await p.locator('[data-act="dl-toggle"]').count(), 1, 'Annulla non cancella');
  await p.click('[data-act="dl-delete"]');
  await p.click('#modal-ok');
  await p.waitForFunction(() => !document.querySelector('[data-act="dl-toggle"]'), null, { timeout: 5000 });
  const left = await p.evaluate(async () => (await (await fetch('/api/settings/deadlines')).json()).items.length);
  assert.strictEqual(left, 0);
});

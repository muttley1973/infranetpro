'use strict';
// IL SECONDO FATTORE, NEL BROWSER VERO: da «Il mio account» — e con un VISUALIZZATORE, non con l'amministratore: ogni ruolo lo può — si accende (password → segreto → codice → codici di recupero),
// poi la pagina di login chiede il codice dopo la password; un codice sbagliato non apre; quello giusto sì;
// uno di recupero apre una volta sola. Il segreto vive nella pagina solo durante l'iscrizione.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/server');

test('Secondo fattore: iscrizione da «Il mio account» (con un visualizzatore), login con codice e con codice di recupero', { skip: process.env.RUN_E2E !== '1' }, async () => {
  const { chromium } = require('playwright-core');
  const totp = require('../../server/totp.js');
  const password = 'mfa-e2e-password';
  const passwordHash = require('bcryptjs').hashSync(password, 4);
  const srv = await startServer({ users: [{ id: 1, username: 'admin', role: 'admin', passwordHash }, { id: 2, username: 'vista', role: 'viewer', passwordHash }] });
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    // un visualizzatore non crea progetti: li crea l'amministratore, e il visualizzatore li vede
    const adm = await browser.newContext();
    assert.equal((await adm.request.post(srv.baseURL + '/api/auth/login', { data: { username: 'admin', password } })).status(), 200);
    assert.equal((await adm.request.post(srv.baseURL + '/api/projects', { data: { name: 'Prova' } })).status() < 300, true);
    await adm.close();
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 950 } });
    const p = await ctx.newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    const url = srv.baseURL;
    assert.equal((await p.request.post(url + '/api/auth/login', { data: { username: 'vista', password } })).status(), 200);
    await p.goto(url);
    await p.waitForFunction(() => window.currentProjectId > 0);
    await p.locator('[data-act="user-menu-toggle"]').click();
    await p.locator('[data-act="account-open"]').click();
    await p.locator('[data-act="settings-mfa-start"]').waitFor();
    assert.match(await p.locator('#account-mfa .set-chip').first().innerText(), /Non attivo|Off/);
    await p.locator('[data-act="settings-mfa-start"]').click();
    // password sbagliata: resta lì, dice l'errore
    await p.locator('#set-mfa-pw').fill('sbagliata');
    await p.locator('[data-act="settings-mfa-begin"]').click();
    await p.locator('#set-mfa-msg.err').waitFor();
    await p.locator('#set-mfa-pw').fill(password);
    await p.locator('[data-act="settings-mfa-begin"]').click();
    await p.locator('.set-mfa-secret code').waitFor();
    const secret = (await p.locator('.set-mfa-secret code').innerText()).replace(/\s/g, '');
    assert.match(secret, /^[A-Z2-7]{32}$/);
    // codice sbagliato → errore; giusto → codici di recupero
    await p.locator('#set-mfa-code').fill('000000');
    await p.locator('[data-act="settings-mfa-confirm"]').click();
    await p.locator('#set-mfa-msg.err').waitFor();
    await p.locator('#set-mfa-code').fill(totp.totpAt(secret, Date.now()));
    await p.locator('[data-act="settings-mfa-confirm"]').click();
    await p.locator('.set-mfa-codes code').first().waitFor();
    const recovery = await p.locator('.set-mfa-codes code').allInnerTexts();
    assert.equal(recovery.length, 10);
    assert.ok(recovery.every((c) => /^[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(c)), recovery.join(','));
    await p.locator('[data-act="settings-mfa-done"]').click();
    assert.match(await p.locator('#account-mfa .set-chip').first().innerText(), /Attivo|On/);
    const html = await p.locator('#account-mfa').innerHTML();
    assert.ok(!html.includes(secret) && !html.includes(recovery[0]), 'finita l\'iscrizione, né segreto né codici restano nella pagina');
    assert.deepEqual(errs, []);

    // ── la pagina di login vera, senza sessione ──
    const q = await browser.newContext({ viewport: { width: 1000, height: 800 } });
    const l = await q.newPage();
    const fill = async () => { await l.goto(url + '/login.html'); await l.locator('#username').fill('vista'); await l.locator('#password').fill(password); await l.locator('#btn-login').click(); await l.locator('#mfa-form').waitFor({ state: 'visible' }); };
    await fill();
    assert.equal(await l.locator('#login-form').isVisible(), false, 'la password sola non apre: compare il passo del codice');
    await l.locator('#mfa-code').fill('000000');
    await l.locator('#btn-mfa').click();
    await l.locator('#err-msg.visible').waitFor();
    assert.match(await l.locator('#err-text').innerText(), /Codice non valido|Invalid code/);
    assert.ok((await l.evaluate(() => location.pathname)).includes('login'), 'ancora sulla pagina di login');
    // il codice giusto — quello dell'iscrizione è già stato usato: serve il passo successivo (+30 s)
    await l.locator('#mfa-code').fill(totp.totpAt(secret, Date.now() + 30000));
    await Promise.all([l.waitForURL((u) => !/login/.test(u.pathname)), l.locator('#btn-mfa').click()]);
    assert.equal((await q.request.get(url + '/api/auth/me')).status(), 200);
    await q.close();

    // ── un codice di recupero: una volta sola ──
    const q2 = await browser.newContext();
    const l2 = await q2.newPage();
    const viaRecovery = async (code) => {
      await l2.goto(url + '/login.html'); await l2.locator('#username').fill('vista'); await l2.locator('#password').fill(password); await l2.locator('#btn-login').click();
      await l2.locator('#mfa-form').waitFor({ state: 'visible' });
      await l2.locator('#mfa-code').fill(code); await l2.locator('#btn-mfa').click();
    };
    await viaRecovery(recovery[0]);
    await l2.waitForURL((u) => !/login/.test(u.pathname));
    await q2.clearCookies();
    await viaRecovery(recovery[0]);
    await l2.locator('#err-msg.visible').waitFor();
    assert.ok((await l2.evaluate(() => location.pathname)).includes('login'), 'lo stesso codice di recupero non riapre');
    await q2.close();
  } finally {
    if (browser) await browser.close();
    await srv.close();
  }
});

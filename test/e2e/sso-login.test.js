'use strict';
// L'ACCESSO CON IL PROVIDER AZIENDALE, NEL BROWSER VERO, contro un provider finto: l'amministratore lo configura dalle Impostazioni
// (con «Prova»), la pagina di login mostra il pulsante, il giro passa dal provider e torna con la sessione del ruolo giusto;
// chi non ha un ruolo torna al login con il messaggio. Il segreto del client non resta nella pagina.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { startServer } = require('./helpers/server');

test('SSO: configurazione da «Utenti e accessi», pulsante nel login, giro dal provider, ruolo dai gruppi, niente ruolo = niente accesso', { skip: process.env.RUN_E2E !== '1' }, async () => {
  const { chromium } = require('playwright-core');
  const password = 'sso-e2e-password', SECRET = 'segreto-e2e-QQ7', CLIENT = 'infranet-e2e';
  const passwordHash = require('bcryptjs').hashSync(password, 4);
  const kp = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const jwk = Object.assign(kp.publicKey.export({ format: 'jwk' }), { kid: 'k', use: 'sig' });
  const codes = new Map();
  let claims = { sub: 'u-1', preferred_username: 'giulia', groups: ['tecnici'] };
  let base;
  const idp = http.createServer((req, res) => {
    const u = new URL(req.url, base);
    const json = (o, st) => { res.statusCode = st || 200; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(o)); };
    if (u.pathname === '/.well-known/openid-configuration') return json({ issuer: base, authorization_endpoint: base + '/authorize', token_endpoint: base + '/token', jwks_uri: base + '/jwks', code_challenge_methods_supported: ['S256'] });
    if (u.pathname === '/jwks') return json({ keys: [jwk] });
    if (u.pathname === '/authorize') {   // il provider «autentica» subito e rimanda indietro
      const code = crypto.randomBytes(8).toString('hex');
      codes.set(code, { nonce: u.searchParams.get('nonce'), ch: u.searchParams.get('code_challenge') });
      res.statusCode = 302; res.setHeader('Location', u.searchParams.get('redirect_uri') + '?code=' + code + '&state=' + encodeURIComponent(u.searchParams.get('state'))); return res.end();
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => {
        const f = new URLSearchParams(b), rec = codes.get(f.get('code'));
        if (!rec || crypto.createHash('sha256').update(f.get('code_verifier') || '').digest('base64url') !== rec.ch
            || req.headers.authorization !== 'Basic ' + Buffer.from(CLIENT + ':' + SECRET).toString('base64')) return json({ error: 'invalid_grant' }, 400);
        const now = Math.floor(Date.now() / 1000);
        const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k' })).toString('base64url');
        const c = Buffer.from(JSON.stringify(Object.assign({ iss: base, aud: CLIENT, iat: now, exp: now + 300, nonce: rec.nonce }, claims))).toString('base64url');
        json({ id_token: h + '.' + c + '.' + crypto.sign('RSA-SHA256', Buffer.from(h + '.' + c), kp.privateKey).toString('base64url') });
      });
      return;
    }
    res.statusCode = 404; res.end();
  });
  await new Promise((r) => idp.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + idp.address().port;
  const srv = await startServer({ users: [{ id: 1, username: 'admin', role: 'admin', passwordHash }] });
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    const url = srv.baseURL;
    const p = await (await browser.newContext({ viewport: { width: 1400, height: 950 } })).newPage();
    assert.equal((await p.request.post(url + '/api/auth/login', { data: { username: 'admin', password } })).status(), 200);
    await p.goto(url);
    await p.waitForFunction(() => window.currentProjectId > 0);
    await p.locator('[data-act="user-menu-toggle"]').click();
    // «Accesso (SSO)» sta in «Utenti e accessi», fra i Permessi e i Token API (non piu' nelle Impostazioni)
    await p.locator('[data-act="user-manager-open"]').click();
    assert.deepEqual(await p.locator('#user-manager-modal .um-tab').evaluateAll((a) => a.map((e) => e.dataset.tab)), ['users', 'perm', 'sso', 'tokens'], 'ordine delle schede');
    await p.locator('#um-tab-sso').click();
    // la scheda Accesso: l'indirizzo pubblico, poi un provider per riga (7), tutti chiusi e spenti
    await p.locator('#set-sso-shared-publicUrl').waitFor();
    assert.equal(await p.locator('#set-sso-card .set-acc').count(), 7);
    assert.equal(await p.locator('#set-sso-card .set-acc.open').count(), 0);
    for (const id of ['microsoft', 'google', 'aws', 'oidc', 'authentik', 'keycloak', 'okta']) assert.equal(await p.locator('.set-acc[data-acc="sso-' + id + '"]').count(), 1, id);
    await p.locator('#set-sso-shared-publicUrl').fill(url);
    assert.equal(await p.locator('#set-sso-redirect').innerText(), url + '/api/auth/oidc/callback');
    await p.locator('.set-acc[data-acc="sso-oidc"] > .set-acc-hd').click();
    // acceso senza dati: la pagina dice cosa manca
    await p.locator('#set-sso-oidc-enabled').check();
    await p.locator('[data-act="settings-sso-save"][data-prov="oidc"]').click();
    await p.locator('#set-sso-oidc-msg.err').waitFor();
    assert.match(await p.locator('#set-sso-oidc-msg').innerText(), /manca|need/i);
    await p.locator('#set-sso-oidc-issuer').fill(base);
    await p.locator('#set-sso-oidc-clientId').fill(CLIENT);
    await p.locator('#set-sso-oidc-secret').fill(SECRET);
    await p.locator('#set-sso-oidc-role-admin').fill('capi');
    await p.locator('#set-sso-oidc-role-technician').fill('tecnici\nassistenza');
    await p.locator('[data-act="settings-sso-test"][data-prov="oidc"]').click();
    await p.locator('#set-sso-oidc-msg.ok').waitFor();
    await p.locator('[data-act="settings-sso-save"][data-prov="oidc"]').click();
    await p.locator('#set-sso-oidc-msg.ok').waitFor();
    assert.match(await p.locator('#set-sso-oidc-chip').innerText(), /Pronto|Ready/);
    assert.match(await p.locator('#set-acc-sum-sso-oidc').innerText(), /127\.0\.0\.1/, 'il riepilogo segue');
    // Microsoft: serve il tenant, e lo dice
    await p.locator('.set-acc[data-acc="sso-microsoft"] > .set-acc-hd').click();
    await p.locator('#set-sso-microsoft-enabled').check();
    await p.locator('#set-sso-microsoft-clientId').fill('x');
    await p.locator('[data-act="settings-sso-save"][data-prov="microsoft"]').click();
    await p.locator('#set-sso-microsoft-msg.err').waitFor();
    assert.match(await p.locator('#set-sso-microsoft-msg').innerText(), /tenant/i);
    // il segreto non resta nella pagina: «già impostato», il campo è sparito
    assert.equal(await p.locator('#set-sso-oidc-secret').isVisible(), false);
    assert.ok(!(await p.locator('#set-sso-card').innerHTML()).includes(SECRET));
    assert.ok(!(await (await p.request.get(url + '/api/settings')).text()).includes(SECRET));

    // ── il login: pulsante, giro, sessione ──
    const mk = async () => { const c = await browser.newContext(); return { c, page: await c.newPage() }; };
    const a = await mk();
    await a.page.goto(url + '/login.html');
    await a.page.locator('.btn-sso[data-provider="oidc"]').waitFor({ state: 'visible' });
    assert.equal(await a.page.locator('.btn-sso').count(), 1, 'solo i provider accesi');
    await Promise.all([a.page.waitForURL((u) => !/login|authorize|oidc/.test(u.pathname), { timeout: 15000 }), a.page.locator('.btn-sso[data-provider="oidc"]').click()]);
    const me = await (await a.c.request.get(url + '/api/auth/me')).json();
    assert.deepEqual([me.user.username, me.user.role], ['giulia', 'technician']);
    await a.c.close();

    // ── senza un ruolo: torna al login col messaggio, nessuna sessione ──
    claims = { sub: 'u-2', preferred_username: 'ospite', groups: ['altro'] };
    const b = await mk();
    await b.page.goto(url + '/login.html');
    await b.page.locator('.btn-sso[data-provider="oidc"]').click();
    await b.page.locator('#err-msg.visible').waitFor();
    assert.match(await b.page.locator('#err-text').innerText(), /ruolo|role/);
    assert.equal((await b.c.request.get(url + '/api/auth/me')).status(), 401);
    await b.c.close();
  } finally {
    if (browser) await browser.close();
    await srv.close();
    idp.close();
  }
});

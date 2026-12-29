'use strict';
// Dopo l'accesso si torna alla pagina chiesta; chi è già entrato e arriva da un altro sito (un QR, un link in un messaggio)
// non deve rifarlo: il cookie di sessione è SameSite=strict e su quella prima visita il browser non lo presenta.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer, bcrypt;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); bcrypt = require('bcryptjs'); }

test('accesso: ritorno alla pagina chiesta, niente secondo login arrivando da fuori', { skip: SKIP }, async () => {
  const srv = await startServer({ users: [{ id: 1, username: 'mario', passwordHash: bcrypt.hashSync('prova-accesso-1', 4), role: 'viewer', createdAt: '2026-01-01 00:00:00' }] });
  // «un altro sito»: localhost e 127.0.0.1 per il browser sono due siti diversi
  let link = '';
  const other = http.createServer((_q, res) => { res.setHeader('Content-Type', 'text/html'); res.end(`<a id="go" href="${link}">apri</a>`); });
  await new Promise((r) => other.listen(0, 'localhost', r));
  const outside = `http://localhost:${other.address().port}/`;
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const p = await (await browser.newContext()).newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    const seen = []; p.on('request', (r) => { if (r.isNavigationRequest()) seen.push(r.url().replace(srv.baseURL, '')); });
    const at = (path) => p.waitForURL(srv.baseURL + path, { timeout: 10000 });

    // 1. senza sessione: modulo, password, e si arriva alla pagina chiesta
    await p.goto(srv.baseURL + '/q/abc');
    await at('/login?next=%2Fq%2Fabc');
    await p.waitForTimeout(600);
    assert.match(p.url(), /\/login\?next=/, 'senza sessione il modulo resta: nessun giro a vuoto');
    await p.fill('#username', 'mario');
    await p.fill('#password', 'prova-accesso-1');
    await p.click('#btn-login');
    // `/q/<codice>` porta alla pagina per telefono, che dice che questo codice non e' di qui (anche senza nessun progetto)
    await at('/m');
    await p.waitForSelector('.note.bad');
    assert.ok(seen.includes('/q/abc') && seen.includes('/m?q=abc'), seen.join(' '));

    // 2. già entrati, si arriva da un altro sito: niente da digitare
    link = srv.baseURL + '/q/xyz';
    await p.goto(outside);
    seen.length = 0;
    await p.click('#go');
    await at('/m');
    await p.waitForSelector('.note.bad');
    assert.ok(seen.includes('/m?q=xyz'), seen.join(' '));
    assert.ok(seen.includes('/login?next=%2Fq%2Fxyz'), 'il browser non ha presentato il cookie alla prima visita: ' + seen.join(' '));

    // 3. anche chi arriva alla pagina principale da fuori
    link = srv.baseURL + '/';
    await p.goto(outside);
    await p.click('#go');
    await at('/');
    await p.waitForLoadState('load');
    assert.equal(await p.locator('#login-form').count(), 0);

    // 4. una destinazione che porta altrove non si segue
    link = srv.baseURL + '/login?next=' + encodeURIComponent('//example.com/x');
    await p.goto(outside);
    await p.click('#go');
    await at('/');
    assert.deepEqual(errs, []);
  } finally {
    await browser.close();
    other.close();
    await srv.close();
  }
});

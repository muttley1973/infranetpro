'use strict';
// ============================================================
// La scheda «Ping» non resta bloccata se un ping dello stesso apparato e' gia' in corso
// ============================================================
// `pingNode` tornava `null` quando un ping dello stesso nodo girava gia' (il pulsante accanto all'IP, o una scheda aperta un attimo prima).
// La scheda del menu non guardava il valore: leggeva l'esito (ancora «in corso») e restava su «Checking…» col segno «!» per sempre. Ora chi
// arriva dopo ASPETTA il ping in corso e mostra lo stesso esito: una richiesta sola.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Ping: la scheda aperta mentre il ping del pannello e\' in corso aspetta quello, mostra l\'esito vero, e parte UNA richiesta sola', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(String(e)));
    let reach = 0;
    // L'esito arriva con un ritardo: il tempo per aprire la scheda mentre il ping e' ancora in corso.
    await page.route('**/api/reachability', async (route) => {
      reach++;
      await new Promise((r) => setTimeout(r, 700));
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, results: { '10.1.1.9': { alive: true, via: 'ping', ms: 3.2, mac: '' } } }) });
    });
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      state.nodes = [{ id: 'pc1', type: 'pc', name: 'PC-uno', ip: '10.1.1.9', ports: 1, x: 100, y: 100 }];
      state.links = []; state.ports = {};
      if (typeof _invalidateIdx === 'function') _invalidateIdx();
      _renderAllNow();
    });
    // Il gesto vero: il pulsante «Ping» del pannello, poi SUBITO la voce del menu (stesso nodo): due click con il loro data-act.
    await page.evaluate(() => {
      const host = document.createElement('div'); host.id = 'gesture-host'; document.body.appendChild(host);
      host.innerHTML = '<button data-act="node-ping" data-nid="pc1"></button><button data-act="node-nettool" data-tool="ping" data-nid="pc1"></button>';
      host.querySelector('[data-act="node-ping"]').click();
      host.querySelector('[data-act="node-nettool"]').click();
      host.remove();
    });
    await page.waitForSelector('.nettool-card .nt-badge:not(.nt-hopsb)', { timeout: 3000 });
    // Dopo l'esito il segno e' quello vero (OK), non «!», e il corpo non resta su «Checking…».
    await page.waitForFunction(() => {
      const b = document.querySelector('.nettool-card .nt-badge:not(.nt-hopsb)');
      return b && b.textContent.trim() !== '' && b.textContent.trim() !== '!';
    }, null, { timeout: 4000 }).catch(() => {});
    const card = await page.evaluate(() => {
      const c = document.querySelector('.nettool-card');
      return { badge: c.querySelector('.nt-badge:not(.nt-hopsb)').textContent.trim(), body: c.querySelector('.nt-body').textContent.trim() };
    });
    assert.equal(card.badge, 'OK', 'l\'esito del ping in corso: ' + JSON.stringify(card));
    assert.doesNotMatch(card.body, /Checking|Verifica in corso|In corso/i, 'non resta in attesa: ' + card.body);
    assert.equal(reach, 1, 'UNA richiesta sola: la seconda attende la prima');
    assert.deepEqual(errs, []);
    await ctx.close();
  } finally { await browser.close(); await srv.close(); }
});

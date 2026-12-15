'use strict';
// ============================================================
// Dashboard: ogni scheda è una voce della barra e si apre a PIENO SCHERMO. Niente rotellina «Personalizza».
// ============================================================
const test = require('node:test');
const assert = require('node:assert');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'E2E headless OFF (RUN_E2E=1 per attivarlo; richiede Chrome di sistema)';
let chromium, startServer;
if (RUN) {
  ({ chromium } = require('playwright-core'));
  ({ startServer } = require('./helpers/server.js'));
}

const VOCI = ['summary', 'complete', 'truth', 'margin', 'recovery', 'security', 'health'];

test('E2E Dashboard: una voce per scheda, ognuna a pieno schermo, e la Sintesi resta a tre colonne', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
    const errors = [];
    page.on('pageerror', e => errors.push(String(e)));
    await page.goto(srv.baseURL, { waitUntil: 'load' });
    await page.waitForFunction(() => typeof renderAll === 'function' && document.querySelector('#user-label'));
    await page.evaluate(() => { try { localStorage.removeItem('infranet.ov.lens'); } catch (_) { /* niente */ } });
    await page.click('#btn-overview');
    await page.waitForSelector('#overview .ov-col');

    const barra = await page.evaluate(() => ({
      voci: [...document.querySelectorAll('#overview .ov-lens-btn')].map(b => b.dataset.lens),
      testi: [...document.querySelectorAll('#overview .ov-lens-btn')].map(b => b.textContent.trim()),
      rotellina: document.querySelectorAll('#overview [data-act="overview-customize"], #overview .ov-settings-btn, #overview .ov-customize').length,
      attiva: (document.querySelector('#overview .ov-lens-btn.is-active') || {}).dataset?.lens,
      sezioni: [...document.querySelectorAll('#overview .ov-col')].map(c => c.dataset.sec),
    }));
    assert.deepEqual(barra.voci, VOCI, 'Sintesi e una voce per ognuna delle sei schede');
    assert.equal(barra.rotellina, 0, 'la rotellina non c\'e\' piu\'');
    assert.equal(barra.attiva, 'summary');
    assert.deepEqual(barra.sezioni, ['complete', 'truth', 'margin'], 'la Sintesi affianca le tre schede di sempre');
    assert.deepEqual(barra.testi.slice(1, 4), ['LAN', 'Conformità', 'Espansione']);

    for (const voce of VOCI.slice(1)) {
      await page.click(`#overview .ov-lens-btn[data-lens="${voce}"]`);
      const r = await page.evaluate(() => {
        const cols = [...document.querySelectorAll('#overview .ov-col')];
        const c = cols[0], b = c && c.getBoundingClientRect(), o = document.getElementById('overview').getBoundingClientRect();
        return { n: cols.length, sec: c && c.dataset.sec, attiva: document.querySelector('#overview .ov-lens-btn.is-active').dataset.lens, pressed: document.querySelector('#overview .ov-lens-btn.is-active').getAttribute('aria-pressed'), larga: !!b && b.width > o.width * 0.9 };
      });
      assert.equal(r.n, 1, voce + ': una scheda sola');
      assert.equal(r.sec, voce);
      assert.deepEqual([r.attiva, r.pressed], [voce, 'true']);
      assert.equal(r.larga, true, voce + ': a pieno schermo (occupa tutta la larghezza)');
    }

    // la scelta resta dopo un ricaricamento (e' una preferenza di questa macchina, non del progetto)
    await page.click('#overview .ov-lens-btn[data-lens="margin"]');
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => typeof renderAll === 'function' && !!document.getElementById('user-label')?.textContent.trim());
    if (!await page.locator('body.view-overview').count()) await page.click('#btn-overview');
    await page.waitForSelector('#overview .ov-col[data-sec="margin"]');
    assert.equal(await page.locator('#overview .ov-col').count(), 1);

    await page.click('#overview .ov-lens-btn[data-lens="summary"]');
    await page.waitForFunction(() => document.querySelectorAll('#overview .ov-col').length === 3);
    assert.deepEqual(errors, [], 'nessun errore JavaScript');
  } finally {
    await browser.close();
    await srv.close();
  }
});

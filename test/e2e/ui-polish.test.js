'use strict';
// ============================================================
// E2E «DETTAGLI DELL'INTERFACCIA» (Chrome vero, server vero)
// ============================================================
// Quattro difetti trovati guardando l'app (26/12/2026), che un test unitario non vede:
//   1. i suggerimenti tagliati: fuori dalla finestra (la versione), dentro la mappa («Topologia»), sotto il bordo del pannello (le schede a destra);
//   2. il pannello dell'Assistente che scorreva di lato per colpa dei suggerimenti invisibili;
//   3. il menu utente che restava aperto dietro la finestra che aveva appena aperto;
//   4. due menu vicini con due aspetti (uno TUTTO MAIUSCOLO e su due righe).
// OFF di default come gli altri e2e: RUN_E2E=1.
const test = require('node:test');
const assert = require('node:assert');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'E2E headless OFF (RUN_E2E=1 per attivarlo; richiede Chrome di sistema)';

let chromium, startServer;
if (RUN) {
  ({ chromium } = require('playwright-core'));
  ({ startServer } = require('./helpers/server.js'));
}

test('E2E interfaccia: suggerimenti sempre interi, Assistente senza scorrimento di lato, menu utente che si chiude, i due menu con lo stesso aspetto', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
    await page.goto(srv.baseURL, { waitUntil: 'load' });
    await page.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && window._currentUser && window._currentUser.role; } catch (e) { return false; } }, null, { timeout: 15000 });
    await page.evaluate(() => setLang('it'));

    // — 1) i suggerimenti: il riquadro unico sta INTERO nella finestra e dice quello che dice il controllo
    const prova = async (selettore, nome) => {
      await page.mouse.move(720, 600);
      await page.waitForFunction(() => { const t = document.getElementById('ui-tip'); return !t || t.hidden; }, null, { timeout: 3000 });
      await page.hover(selettore);
      await page.waitForSelector('#ui-tip.show:not([hidden])', { timeout: 3000 });
      const r = await page.evaluate((sel) => {
        const el = document.querySelector(sel), t = document.getElementById('ui-tip'), b = t.getBoundingClientRect();
        return { testo: t.textContent, atteso: el.getAttribute('data-tip'), dentro: b.left >= 0 && b.top >= 0 && b.right <= innerWidth && b.bottom <= innerHeight && b.width > 0,
          psNascosto: getComputedStyle(el, '::after').visibility === 'hidden', box: [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)] };
      }, selettore);
      assert.strictEqual(r.testo, r.atteso, nome + ': il testo e quello del controllo');
      assert.ok(r.dentro, nome + ': il suggerimento sta intero nella finestra ' + JSON.stringify(r.box));
      assert.ok(r.psNascosto, nome + ': il suggerimento in CSS e nascosto (non se ne vedono due)');
    };
    await prova('#app-version', 'versione (bordo sinistro della finestra)');
    await prova('#btn-topology', 'Topologia (in cima alla mappa)');
    await prova('#tab-ai', 'scheda Assistente (in cima al pannello di destra)');
    await prova('#floor-zoom-lbl', 'zoom della planimetria (angolo in basso a sinistra)');
    await page.mouse.move(720, 600);
    await page.waitForFunction(() => document.getElementById('ui-tip').hidden && !document.querySelector('[data-tip-js]'), null, { timeout: 3000 });
    // il clic lo ritira: non resta appeso sopra quello che si sta facendo
    await page.hover('#tab-ai');
    await page.waitForSelector('#ui-tip.show:not([hidden])', { timeout: 3000 });
    await page.click('#tab-ai');
    assert.strictEqual(await page.evaluate(() => document.getElementById('ui-tip').hidden), true, 'al clic il suggerimento se ne va');

    // — 2) l'Assistente non scorre di lato
    const lati = await page.evaluate(() => { const w = document.getElementById('ai-panel-wrap'); return { scroll: w.scrollWidth, largo: w.clientWidth }; });
    assert.ok(lati.scroll <= lati.largo + 1, 'Assistente: nessuno scorrimento di lato ' + JSON.stringify(lati));

    // — 3) scegliere una voce del menu utente chiude il menu; la lingua invece lo lascia aperto
    await page.click('#btn-user');
    await page.click('#user-dropdown [data-act="settings-open"]');
    await page.waitForFunction(() => document.getElementById('user-dropdown').style.display === 'none', null, { timeout: 3000 });
    await page.keyboard.press('Escape');
    await page.click('#btn-user');
    await page.click('#user-dropdown [data-lang="it"]');
    assert.notStrictEqual(await page.evaluate(() => document.getElementById('user-dropdown').style.display), 'none', 'la lingua non chiude il menu');

    // — 4) i due menu: stesso carattere, stesso peso, niente maiuscole forzate, una riga sola per voce
    const voce = (sel) => page.evaluate((s) => Array.from(document.querySelectorAll(s)).filter((e) => e.offsetParent).map((e) => { const c = getComputedStyle(e); return { peso: c.fontWeight, corpo: c.fontSize, maiuscole: c.textTransform, righe: Math.round(e.getBoundingClientRect().height) }; }), sel);
    const utente = await voce('#user-dropdown .user-menu-item');
    await page.click('#btn-user');
    await page.click('#btn-impexp');
    const esporta = await voce('#impexp-dropdown .header-menu-item');
    assert.ok(utente.length >= 4 && esporta.length >= 4, 'le voci ci sono: ' + utente.length + ' e ' + esporta.length);
    for (const v of utente.concat(esporta)) {
      assert.deepStrictEqual([v.peso, v.corpo, v.maiuscole], [utente[0].peso, utente[0].corpo, 'none'], 'stessa faccia: ' + JSON.stringify(v));
      assert.ok(v.righe <= 40, 'una riga sola: ' + JSON.stringify(v));
    }

    assert.deepStrictEqual(errs, [], 'nessun errore nella pagina: ' + errs.join(' | '));
  } finally {
    await browser.close();
    await srv.close();
  }
});

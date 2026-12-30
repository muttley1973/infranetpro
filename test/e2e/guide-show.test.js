'use strict';
// «Mostrami» nella Guida: il tasto sotto un punto accende il comando di cui si parla (alone + nuvoletta), apre il pannello se serve,
// non esegue niente, e finisce da solo o con Esc. Prova col browser vero, in italiano e in inglese.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Guida · Primi passi: i tasti «Mostrami» accendono il comando giusto e non toccano il progetto', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 1000 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.click('#tab-guide'); await page.click('.guide-chip[data-topic="start"]');

    const tasti = await page.$$eval('.guide-show', (e) => e.map((b) => ({ id: b.dataset.show, t: b.textContent.replace(/\s+/g, ' ').trim(), off: b.disabled })));
    assert.deepEqual(tasti.map((x) => x.id), ['org', 'context', 'rooms', 'discover', 'active', 'applyModel', 'verify', 'labels']);
    assert.equal(tasti.find((x) => x.id === 'discover').t, 'Mostrami «Scopri»');
    // «Applica modello» serve un apparato: spento, e lo dice
    assert.equal(tasti.find((x) => x.id === 'applyModel').off, true);
    assert.match(await page.textContent('.guide-show-why:not(.guide-show-msg)'), /«Applica modello»: prima seleziona un apparato/);
    assert.equal(tasti.filter((x) => x.off).length, 1, 'gli altri sono accesi');

    const halo = () => page.$$eval('.show-halo', (e) => e.map((x) => x.id || x.dataset.val || x.className.slice(0, 30)));
    const tip = () => page.$$eval('.show-tip', (e) => e.map((x) => x.textContent));
    const prima = await page.evaluate(() => JSON.stringify({ n: state.nodes, l: state.links, p: state.prefixes || null, f: state.bgImage || null }));

    // Scopri: alone sul tasto, nuvoletta col nome, Esc lo toglie
    await page.click('.guide-show[data-show="discover"]');
    await page.waitForSelector('#btn-discover.show-halo');
    assert.deepEqual(await tip(), ['Qui: «Scopri»']);
    assert.equal(await page.evaluate(() => document.getElementById('disc-overlay') && getComputedStyle(document.getElementById('disc-overlay')).display !== 'none' && document.getElementById('disc-overlay').offsetParent !== null), false, 'NON apre la finestra di Scopri: mostra soltanto');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.show-halo') && !document.querySelector('.show-tip'));

    // un solo alone alla volta
    await page.click('.guide-show[data-show="verify"]');
    await page.waitForSelector('#btn-drift.show-halo');
    await page.click('.guide-show[data-show="org"]');
    await page.waitForSelector('#btn-org.show-halo');
    assert.equal((await halo()).length, 1, 'un solo alone alla volta');
    assert.equal(await page.evaluate(() => /view-multisite/.test(document.body.className)), false, 'NON apre Organizzazione');

    // la libreria: il pannello si apre da solo e l'alone e' sul suo tasto
    await page.click('.guide-show[data-show="active"]');
    await page.waitForSelector('#lib-strip .lib-strip-btn[data-val="rack_active"].show-halo');
    assert.equal(await page.getAttribute('#lib-strip .lib-strip-btn[data-val="rack_active"]', 'aria-expanded'), 'true');
    await page.keyboard.press('Escape');

    // «Contesto progetto»: toglie la selezione, passa a Proprietà, alone sul titolo
    await page.click('.guide-show[data-show="context"]');
    // Il testo si legge nell'istante in cui l'alone c'e': il pannello Proprieta' puo' ridisegnarsi poco dopo (arriva un dato in
    // ritardo) e l'alone se ne va col vecchio titolo; letto in un secondo passaggio, a macchina carica non c'era piu'.
    const titolo = await (await page.waitForFunction(() => { const e = document.querySelector('#props-panel-wrap .show-halo'); return e && e.textContent; })).jsonValue();
    assert.equal(await page.evaluate(() => document.getElementById('tab-props').classList.contains('active')), true);
    assert.match(titolo, /contesto progetto/i);
    await page.keyboard.press('Escape');

    // «Applica modello»: con un apparato selezionato il tasto si accende (alla riapertura della Guida) e porta al campo
    await page.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', 'switch'); const el = document.getElementById('rack-view'); const r = el.getBoundingClientRect(); el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.top + 240 })); });
    await page.evaluate(() => { selectAndFocusNode(state.nodes.find((n) => n.type === 'switch' && n.name === 'SW-01')); });
    await page.click('#tab-guide'); await page.click('.guide-chip[data-topic="start"]');
    assert.equal(await page.$eval('.guide-show[data-show="applyModel"]', (b) => b.disabled), false, 'con un apparato selezionato si accende');
    await page.click('.guide-show[data-show="applyModel"]');
    await page.waitForSelector('#props-panel-wrap .show-halo', { timeout: 5000 });
    assert.deepEqual(await tip(), ['Qui: «Applica modello»']);
    await page.keyboard.press('Escape');

    // niente e' stato scritto nel progetto (l'apparato trascinato e' mio: lo tolgo dal confronto)
    const dopo = await page.evaluate(() => JSON.stringify({ n: state.nodes.filter((x) => x.type !== 'switch'), l: state.links, p: state.prefixes || null, f: state.bgImage || null }));
    const prima2 = JSON.stringify({ n: JSON.parse(prima).n.filter((x) => x.type !== 'switch'), l: JSON.parse(prima).l, p: JSON.parse(prima).p, f: JSON.parse(prima).f });
    assert.equal(dopo, prima2, 'i tasti «Mostrami» non scrivono nel progetto');

    // in inglese: stesso tasto, nome inglese
    await page.evaluate(() => { [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === 'EN').click(); });
    await page.waitForTimeout(600);
    await page.click('#tab-guide'); await page.click('.guide-chip[data-topic="start"]');
    assert.equal(await page.$eval('.guide-show[data-show="discover"]', (b) => b.textContent.replace(/\s+/g, ' ').trim()), 'Show me “Discover”');
    await page.click('.guide-show[data-show="discover"]');
    await page.waitForSelector('#btn-discover.show-halo');
    assert.deepEqual(await tip(), ['Here: “Discover”']);
    assert.deepEqual(errs, [], 'errori di pagina: ' + errs.join(' | '));
  } finally { await browser.close(); await srv.close(); }
});

'use strict';
// ============================================================
// La mappa geografica del Multisito: il messaggio «sfondo non disponibile» si vede, un guasto momentaneo non spegne lo sfondo fino al
// ricaricamento, e un nuovo tentativo di caricare Leaflet non accumula link e script
// ============================================================
//  · `dillo(t('org.geoMapNoTiles'))` veniva cancellato subito da un `dillo('')`: con lo sfondo spento (`INFRANET_TILES_URL=off`) il messaggio non compariva mai.
//  · `_loadTilesStatus` teneva in cache anche il risultato `null` di un errore: un errore momentaneo spegneva lo sfondo fino al ricaricamento.
//  · `_loadLeaflet` aggiungeva un link e uno script a ogni tentativo, anche dopo un guasto.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

const ORG = JSON.stringify({
  id: 'e2e-geo', name: 'E2E Geo',
  sites: [
    { id: 'mi', name: 'Milano', role: 'hub', geo: { lat: 45.46, lng: 9.19, source: 'manual' } },
    { id: 'pa', name: 'Palermo', role: 'spoke', geo: { lat: 38.11, lng: 13.36, source: 'manual' } },
  ],
  uplinks: [], links: [],
});

async function avvia(setup) {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  if (setup) await setup(page);
  await page.goto(srv.baseURL);
  await page.waitForFunction(() => typeof renderAll === 'function' && Array.isArray(state.nodes) && window.currentProjectId > 0, null, { timeout: 15000 });
  await page.waitForLoadState('networkidle');
  const seed = await page.evaluate(async (org) => (await fetch('/api/organization', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: org })).status, ORG);
  assert.equal(seed, 200);
  return { srv, browser, page, errs };
}
const apri = async (page) => {
  await page.click('#btn-org');
  await page.waitForSelector('body.view-multisite #ms-master tbody tr', { timeout: 8000 });
};
const chiudi = async (page) => { await page.click('#btn-org'); await page.waitForFunction(() => !document.body.classList.contains('view-multisite'), null, { timeout: 5000 }); };

test('sfondo spento (INFRANET_TILES_URL=off): il messaggio «sfondo non disponibile» RESTA sulla carta', { skip: SKIP }, async () => {
  const c = await avvia(async (page) => { await page.route('**/api/tiles/status', (r) => r.fulfill({ contentType: 'application/json', body: JSON.stringify({ enabled: false }) })); });
  try {
    await apri(c.page);
    await c.page.waitForSelector('#org-geo-map .leaflet-pane', { state: 'attached', timeout: 15000 });
    await c.page.waitForFunction(() => document.querySelectorAll('#org-geo-map .org-geo-pin').length >= 1, null, { timeout: 8000 });
    const note = await c.page.evaluate(() => { const n = document.getElementById('org-geo-map-note'); return { hidden: n.hidden, text: n.textContent.trim(), want: t('org.geoMapNoTiles') }; });
    assert.equal(note.hidden, false, 'il messaggio si vede');
    assert.equal(note.text, note.want);
    assert.deepEqual(c.errs, []);
  } finally { await c.browser.close(); await c.srv.close(); }
});

test('un errore momentaneo dello stato dello sfondo NON resta in cache: la volta dopo si riprova', { skip: SKIP }, async () => {
  let chiamate = 0;
  const c = await avvia(async (page) => {
    await page.route('**/api/tiles/status', (r) => {
      chiamate++;
      if (chiamate === 1) return r.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
      return r.fulfill({ contentType: 'application/json', body: JSON.stringify({ enabled: false }) });
    });
  });
  try {
    await apri(c.page);
    await c.page.waitForSelector('#org-geo-map .leaflet-pane', { state: 'attached', timeout: 15000 });
    assert.ok(chiamate >= 1, 'la prima apertura ha chiesto lo stato (e ha avuto un errore)');
    const dopoLaPrima = chiamate;
    await chiudi(c.page);
    await apri(c.page);
    await c.page.waitForSelector('#org-geo-map .leaflet-pane', { state: 'attached', timeout: 15000 });
    await c.page.waitForFunction(() => document.querySelectorAll('#org-geo-map .org-geo-pin').length >= 1, null, { timeout: 8000 });
    assert.ok(chiamate > dopoLaPrima, 'la seconda apertura rilegge lo stato (prima: restava il risultato dell\'errore fino al ricaricamento): ' + chiamate + ' contro ' + dopoLaPrima);
    const note = await c.page.evaluate(() => document.getElementById('org-geo-map-note').textContent.trim());
    assert.equal(note, await c.page.evaluate(() => t('org.geoMapNoTiles')), 'e ora lo stato letto dice «spento»: lo dice');
  } finally { await c.browser.close(); await c.srv.close(); }
});

test('Leaflet che non si carica e poi si carica: un link e uno script soli, non uno per tentativo', { skip: SKIP }, async () => {
  // Il numero di richieste della libreria non e' fisso (un ridisegno puo' chiederla piu' volte): il guasto si accende e si spegne a comando, non si conta.
  let guasto = true, tentativi = 0;
  const c = await avvia(async (page) => {
    await page.route('**/vendor/leaflet/leaflet.js', (r) => { tentativi++; return guasto ? r.abort() : r.continue(); });
  });
  try {
    for (let i = 0; i < 2; i++) {
      await apri(c.page);
      await c.page.waitForFunction(() => { const n = document.getElementById('org-geo-map-note'); return !!n && !n.hidden && n.textContent.trim() !== '' && n.textContent.trim() !== t('org.geoMapLoading'); }, null, { timeout: 15000 });
      await chiudi(c.page);
    }
    guasto = false;
    await apri(c.page);
    await c.page.waitForSelector('#org-geo-map .leaflet-pane', { state: 'attached', timeout: 20000 });
    const dom = await c.page.evaluate(() => ({
      script: document.querySelectorAll('script[src*="vendor/leaflet/leaflet.js"]').length,
      css: document.querySelectorAll('link[href*="vendor/leaflet/leaflet.css"]').length,
    }));
    assert.ok(tentativi >= 3, 'almeno due guasti e un tentativo riuscito: ' + tentativi);
    assert.deepEqual(dom, { script: 1, css: 1 }, 'niente avanzi dei tentativi falliti');
  } finally { await c.browser.close(); await c.srv.close(); }
});

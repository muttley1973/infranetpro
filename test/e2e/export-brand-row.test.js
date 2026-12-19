'use strict';
// LA RIGA «Logo e nome dell'azienda» nel dialogo di export PDF: dice cosa uscira' sulla copertina. Progetto collegato a una sede = spunta
// accesa con «Azienda · Sede X» e si toglie; progetto non collegato = spenta, bloccata, con la spiegazione.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Export PDF: la riga del marchio segue il collegamento progetto-sede', { skip: SKIP }, async () => {
  const srv = await startServer({});
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const p = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(srv.baseURL);
    await p.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await p.waitForTimeout(1200);
    const pid = await p.evaluate(() => String(window.currentProjectId));
    const riga = async () => {
      await p.evaluate(() => { closePdfExportOptions(); openPdfExportOptions(); });
      await p.waitForFunction(() => document.getElementById('pdf-brand-sub').textContent !== '…');
      return p.evaluate(() => ({ checked: document.getElementById('pdf-brand').checked, disabled: document.getElementById('pdf-brand').disabled, sub: document.getElementById('pdf-brand-sub').textContent }));
    };
    // senza organizzazione: non collegato
    let r = await riga();
    assert.deepEqual([r.checked, r.disabled], [false, true]);
    assert.match(r.sub, /non è collegato a una sede|not linked to a site/);
    // con una sede che punta a questo progetto
    const put = await p.request.put(srv.baseURL + '/api/organization', { data: { id: 'org1', name: 'Azienda Rossi', sites: [{ id: 's1', name: 'Milano DC', role: 'standalone', projectRef: pid }], uplinks: [], links: [] } });
    assert.equal(put.status(), 200, await put.text());
    r = await riga();
    assert.deepEqual([r.checked, r.disabled], [true, false]);
    assert.match(r.sub, /Azienda Rossi · (Sede|Site) Milano DC/);
    // la spunta si toglie e il dialogo la manda come coverBrand (si legge la richiesta che parte, senza farla arrivare)
    const manda = async () => {
      let body = null;
      await p.route('**/api/export-pdf', (route) => { body = JSON.parse(route.request().postData() || '{}'); route.abort(); });
      await p.evaluate(() => confirmPdfExport());
      await p.waitForFunction(() => !document.getElementById('pdf-export-overlay').classList.contains('open'));
      for (let i = 0; i < 40 && !body; i++) await p.waitForTimeout(100);
      await p.unroute('**/api/export-pdf');
      return body && body.reportOptions;
    };
    await p.locator('#pdf-brand').uncheck();
    assert.equal((await manda()).coverBrand, false, 'tolta la spunta: coverBrand false');
    await p.evaluate(() => openPdfExportOptions());
    await p.waitForFunction(() => document.getElementById('pdf-brand-sub').textContent !== '…');
    assert.equal((await manda()).coverBrand, true, 'riaperto il dialogo: di nuovo acceso');
    await p.evaluate(() => openPdfExportOptions());
    await p.waitForFunction(() => document.getElementById('pdf-brand-sub').textContent !== '…');
    // «Deseleziona tutto» non tocca il marchio: non e' una sezione
    await p.evaluate(() => setPdfExportAll(false));
    assert.equal(await p.evaluate(() => document.getElementById('pdf-brand').checked), true);
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

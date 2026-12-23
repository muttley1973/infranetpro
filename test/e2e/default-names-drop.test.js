'use strict';
// Il nome che nasce con un apparato trascinato dalla libreria: CODICE-NN (SW-01), non «Switch 1».
// Si prova con un rilascio vero sul rack e sulla planimetria, non solo con la funzione pura (test/default-names.test.js).
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('trascinare apparati dalla libreria dà nomi CODICE-NN, in ordine e senza doppioni', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 1000 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    const drop = (zone, type) => page.evaluate(({ zone, type }) => {
      const dt = new DataTransfer(); dt.setData('text/plain', type);
      const el = document.getElementById(zone === 'rack' ? 'rack-view' : 'floorplan');
      const r = el.getBoundingClientRect();
      el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: r.left + r.width / 2, clientY: r.top + 220 + Math.random() * 40 }));
      return state.nodes[state.nodes.length - 1].name;
    }, { zone, type });
    await page.evaluate(() => { state.nodes = []; state.links = []; });   // partenza vuota: i nomi della demo non contano

    assert.equal(await drop('rack', 'switch'), 'SW-01');
    assert.equal(await drop('rack', 'switch'), 'SW-02');
    assert.equal(await drop('rack', 'router'), 'RTR-01');
    assert.equal(await drop('rack', 'firewall'), 'FW-01');
    assert.equal(await drop('floor', 'room'), 'STANZA-01');
    assert.equal(await drop('floor', 'wallport'), 'WA-01');
    assert.equal(await drop('floor', 'pc'), 'PC-01');

    // il numero segue il più alto, non il conteggio: tolto SW-01, il prossimo è SW-03, non SW-02 di nuovo
    await page.evaluate(() => { state.nodes = state.nodes.filter((n) => n.name !== 'SW-01'); });
    assert.equal(await drop('rack', 'switch'), 'SW-03');

    // tutti i nomi nati così rispettano la regola della Guida: maiuscole, niente spazi
    const names = await page.evaluate(() => state.nodes.map((n) => n.name));
    for (const n of names) assert.match(n, /^[A-Z0-9]+(-[A-Z0-9]+)*$/, '«' + n + '» è fuori regola');
    assert.equal(new Set(names).size, names.length, 'nomi doppi: ' + names.join(', '));
    assert.deepEqual(errs, [], 'errori di pagina: ' + errs.join(' | '));
  } finally { await browser.close(); await srv.close(); }
});

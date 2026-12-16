'use strict';
// ============================================================
// Un elemento di RETE sul retro che E' una porta vera: stato, numero, «dove va» e clic sono quelli della porta
// ============================================================
// Nel browser vero: un server con due porte di rete e la MGMT dietro, cablato a uno switch.
//   · il menu «È la porta…» offre le porte che l'apparato ha, e una porta sta su un elemento solo;
//   · l'elemento collegato prende il colore di stato della porta (la MGMT il ciano), col numero sotto e il suggerimento «→ dove va»;
//   · un clic apre le proprietà della PORTA; uno non collegato resta un disegno (apre l'apparato);
//   · l'elemento non porta `data-pid` (cavi e cablaggio restano sul LED del frontale) e il frontale non cambia.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Porta sul retro: collegata a una porta vera ne mostra stato e nome, e il clic la apre', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
      const sw = { id: 'sw', type: 'switch', name: 'SW-CORE', ports: 24, rackId: 'r1', rackU: 42, sizeU: 1 };
      const sv = { id: 'sv', type: 'server', name: 'SRV-01', ports: 4, rackId: 'r1', rackU: 40, sizeU: 2, frontPanel: { mgmtCount: 1, mgmtPosition: 'left' },
        rearItems: [{ kind: 'net', type: 'rj-45', label: 'NIC 1' }, { kind: 'net', type: 'rj-45', label: 'NIC 2' }, { kind: 'net', type: 'rj-45', label: 'iLO', mgmt: true }] };
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      Object.assign(state, { racks: [{ id: 'r1', name: 'R', sizeU: 42 }], nodes: [sw, sv], links: [{ id: 'L1', src: 'sw-5', dst: 'sv-1' }], currentRack: 'r1',
        ports: { 'sv-1': { statusOvr: 'active', ifName: 'eno1' }, 'sv-2': { statusOvr: 'fault' } } });
      _invalidateIdx(); _renderAllNow(); switchRightTab('rack');
    });
    // la scheda dell'apparato: si sceglie la porta
    await page.locator('.rack-device[data-id="sv"]').click({ position: { x: 14, y: 8 } });
    await page.getByRole('tab', { name: 'Proprietà' }).click();
    await page.waitForSelector('[data-rear-row="item:0"]', { state: 'attached' });
    const pick = async (i, key) => {
      await page.evaluate((i) => { let d = document.querySelector('[data-rear-row="item:' + i + '"]').closest('details'); while (d) { d.open = true; d = d.parentElement && d.parentElement.closest('details'); } }, i);
      await page.selectOption('[data-rear-row="item:' + i + '"] select[data-ifield="port"]', key);
    };
    const options = () => page.$$eval('[data-rear-row="item:1"] select[data-ifield="port"] option', (os) => os.map((o) => [o.value, o.disabled, o.textContent]));
    await pick(0, '1');
    const opts = await options();
    assert.deepEqual(opts.map((o) => o[0]), ['', '1', '2', '3', '4', 'mgmt1'], 'le porte che l’apparato ha, e «nessuna»');
    assert.equal(opts[1][1], true, 'la porta 1 è già di un altro elemento');
    assert.match(opts[1][2], /^1 · eno1 · .*SW-CORE/, 'la scelta dice numero, nome dell’interfaccia (come in NetBox) e a chi è collegata');
    await pick(1, '2');
    await pick(2, 'mgmt1');
    assert.deepEqual(await page.evaluate(() => nodeById('sv').rearItems.map((r) => r.port)), ['1', '2', 'mgmt1']);

    // il retro (prima, i due fotogrammi del ridisegno in coda: il pannello proprietà, ridisegnandosi, riporta avanti la sua scheda)
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.evaluate(() => switchRightTab('rack'));
    await page.click('.rack-face-btn[data-face="rear"]');
    await page.waitForSelector('.rear-item.linked');
    const look = () => page.$$eval('.rack-device[data-id="sv"] .rear-item', (els) => els.map((e) => ({ linked: e.classList.contains('linked'), fill: getComputedStyle(e.querySelector('.pc-port .pc-hole')).fill,
      num: (e.querySelector('.rear-port-num') || {}).textContent || '', title: e.title, pid: e.querySelectorAll('[data-pid]').length + (e.hasAttribute('data-pid') ? 1 : 0) })));
    const rear = await look();
    assert.deepEqual(rear.map((r) => r.linked), [true, true, true]);
    assert.deepEqual(rear.map((r) => r.num), ['1', '2', 'MGMT']);
    assert.equal(rear[0].fill, 'rgb(57, 211, 83)', 'verde come sul frontale (--active-color)');
    assert.equal(rear[1].fill, 'rgb(248, 81, 73)', 'rosso: guasta');
    assert.equal(rear[2].fill, 'rgb(0, 212, 255)', 'la MGMT è ciano');
    assert.match(rear[0].title, /NIC 1.*→.*SW-CORE/, 'dice dove va: ' + rear[0].title);
    assert.deepEqual(rear.map((r) => r.pid), [0, 0, 0], 'niente data-pid sul retro');

    // il clic apre la porta
    await page.locator('.rear-item[data-pitem="sv:0"]').click();
    assert.deepEqual(await page.evaluate(() => [selType, selId]), ['port', 'sv-1']);

    // scollegata, torna un disegno
    await page.evaluate(() => { delete nodeById('sv').rearItems[1].port; _renderAllNow(); });
    const dopo = await look();
    assert.equal(dopo[1].linked, false);
    assert.equal(dopo[1].fill, 'rgb(43, 43, 43)', 'bocca scura');
    assert.equal(dopo[1].num, '');
    assert.deepEqual(errs, [], 'nessun errore di pagina');
  } finally { await browser.close(); await srv.close(); }
});

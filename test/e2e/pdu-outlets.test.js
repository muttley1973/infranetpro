'use strict';
// Le prese di una PDU col mouse vero: trascinarle, aggiungerne dalla libreria, toglierle con Canc.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('PDU: le prese si trascinano, si aggiungono e si tolgono', { skip: SKIP }, async (t) => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    await page.addInitScript(() => localStorage.setItem('infranet.palette.strip.v1', '0'));   // si prova con la libreria intera
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      Object.assign(state, {
        racks: [{ id: 'r1', name: 'R', sizeU: 12, x: 520, y: 140 }], currentRack: 'r1', links: [], ports: {},
        nodes: [
          { id: 'pdu', type: 'pdu', name: 'PDU', ports: 0, rackId: 'r1', rackU: 6, sizeU: 1, spec: { pduOutletCount: 4 }, powerOutlets: [{ name: 'P1' }, { name: 'P2', connectionOvr: { deviceId: 'sw', deviceName: 'SW' } }, { name: 'P3' }, { name: 'P4' }] },
          { id: 'sw', type: 'switch', name: 'SW', ports: 8, rackId: 'r1', rackU: 10, sizeU: 1 },
        ],
      });
      _invalidateIdx(); _renderAllNow(); switchRightTab('rack');
    });
    const cella = (i) => page.locator('#rack-chassis .pdu-power-outlet[data-pdu-node="pdu"]').nth(i);
    // Il rack si ridisegna dopo ogni gesto (e la linguetta puo' cambiare): si aspetta che la casella ci sia prima di misurarla.
    const centro = async (i) => {
      for (let giro = 0; giro < 40; giro++) {
        await page.evaluate(() => switchRightTab('rack'));
        const b = await cella(i).boundingBox();
        if (b) return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width };
        await page.waitForTimeout(100);
      }
      throw new Error('la presa ' + i + ' non si vede');
    };
    const prese = () => page.evaluate(() => nodeById('pdu').powerOutlets.map((o) => [o.name, o.typeOvr || '', o.connectionOvr ? o.connectionOvr.deviceId : '']));
    const numero = () => page.evaluate(() => nodeById('pdu').spec.pduOutletCount);

    await t.test('un clic senza muoversi apre la presa, come prima', async () => {
      const a = await centro(0);
      await page.mouse.click(a.x, a.y);
      assert.equal(await page.evaluate(() => selType + ' ' + selId), 'pdu-outlet pdu::P1');
      await page.evaluate(() => switchRightTab('rack'));
    });

    await t.test('trascinata in fondo: cambia posto e si porta dietro il cavo, con un segno dove cadrà', async () => {
      await page.waitForTimeout(400);
      const da = await centro(1), a = await centro(3);
      await page.mouse.move(da.x, da.y); await page.mouse.down();
      // oltre il bordo dell'ultima casella, ancora dentro la PDU: spazio FRA le caselle, non dentro una
      await page.mouse.move(a.x + a.w / 2 + 6, a.y, { steps: 8 });
      assert.equal(await page.locator('.pdu-drop-mark').count(), 1, 'il segno di inserimento');
      assert.equal(await page.locator('.pdu-power-outlet.drop-into').count(), 0, 'nessuna casella evidenziata');
      await page.mouse.up();
      assert.equal(await page.locator('.pdu-drop-mark').count(), 0);
      assert.deepEqual(await prese(), [['P1', '', ''], ['P2', '', ''], ['P3', '', ''], ['P4', '', 'sw']]);
      await page.keyboard.press('Control+z'); await page.waitForTimeout(300);
      assert.equal((await prese())[1][2], 'sw', 'un solo passo di annulla');
    });

    await t.test('una tessera «Prese» rilasciata fra la seconda e la terza si infila lì', async () => {
      await page.click('[data-act="lib-tab"][data-tab="rear"]');
      await page.waitForTimeout(300);
      const tessera = page.locator('#sidebar-left .rear-tile[data-type="rear:outlet:eaton-c39"]');
      await tessera.scrollIntoViewIfNeeded();
      const b = await cella(1).boundingBox(), c = await cella(2).boundingBox();
      const dev = await page.locator('#rack-chassis .rack-device[data-id="pdu"]').boundingBox();
      await tessera.dragTo(page.locator('#rack-chassis .rack-device[data-id="pdu"]'), { targetPosition: { x: (b.x + b.width + c.x) / 2 - dev.x, y: b.y + b.height / 2 - dev.y } });
      await page.waitForTimeout(300);
      assert.deepEqual((await prese()).map((p) => p[1]), ['', '', 'eaton-c39', '', '']);
      assert.equal(await numero(), 5);
      assert.equal(await cella(2).locator('.po-svg').count(), 1, 'si vede il suo disegno');
      assert.equal(await page.locator('.pdu-drop-mark').count(), 0);
    });


    await t.test('dentro la casella di una presa NON c\'e\' la linea: la tessera prende quel posto, la presa spostata fa lo scambio', async () => {
      await page.evaluate(() => switchRightTab('rack')); await page.waitForTimeout(300);
      const prima = (await prese()).length;
      // una tessera rilasciata sul CENTRO della casella 0 ne cambia il tipo e non ne aggiunge
      await page.click('[data-act="lib-tab"][data-tab="rear"]'); await page.waitForTimeout(300);
      const tessera = page.locator('#sidebar-left .rear-tile[data-type="rear:outlet:eaton-c39"]');
      await tessera.scrollIntoViewIfNeeded();
      const b = await cella(0).boundingBox(), dev = await page.locator('#rack-chassis .rack-device[data-id="pdu"]').boundingBox();
      await tessera.dragTo(page.locator('#rack-chassis .rack-device[data-id="pdu"]'), { targetPosition: { x: b.x + b.width / 2 - dev.x, y: b.y + b.height / 2 - dev.y } });
      await page.waitForTimeout(300);
      assert.equal((await prese()).length, prima, 'nessuna presa in piu\'');
      assert.equal((await prese())[0][1], 'eaton-c39', 'la presa 0 ha il tipo della tessera');
      assert.equal(await page.locator('.pdu-drop-mark').count(), 0);
      assert.equal(await page.locator('.pdu-power-outlet.drop-into').count(), 0);
      await page.keyboard.press('Control+z'); await page.waitForTimeout(300);
      assert.equal((await prese())[0][1], '', 'un solo passo di annulla');
      // una presa trascinata sulla casella di un'altra: niente linea, la casella si evidenzia, e al rilascio si scambiano
      await page.evaluate(() => switchRightTab('rack')); await page.waitForTimeout(300);
      const prima2 = await prese();
      const da = await centro(1), su = await centro(3);
      await page.mouse.move(da.x, da.y); await page.mouse.down();
      await page.mouse.move(su.x, su.y, { steps: 8 });
      assert.equal(await page.locator('.pdu-drop-mark').count(), 0, 'sopra una casella non c\'e\' la linea azzurra');
      assert.equal(await page.locator('.pdu-power-outlet.drop-into').count(), 1, 'la casella che accoglie e\' evidenziata');
      await page.mouse.up();
      assert.equal(await page.locator('.pdu-power-outlet.drop-into').count(), 0);
      const dopo = await prese();
      assert.equal(dopo.length, prima2.length, 'lo scambio non cambia il numero');
      assert.equal(dopo[3][2], prima2[1][2], 'il cavo della presa spostata ora sta al posto 3');
      await page.keyboard.press('Control+z'); await page.waitForTimeout(300);
      assert.deepEqual(await prese(), prima2);
    });

    await t.test('Canc toglie la presa scelta; una presa che alimenta qualcuno no', async () => {
      await page.evaluate(() => switchRightTab('rack')); await page.waitForTimeout(300);
      let a = await centro(2);
      await page.mouse.click(a.x, a.y);
      await page.keyboard.press('Delete');
      assert.equal(await numero(), 4);
      assert.equal((await prese()).some((p) => p[1] === 'eaton-c39'), false);
      await page.evaluate(() => switchRightTab('rack')); await page.waitForTimeout(300);
      a = await centro(1);
      await page.mouse.click(a.x, a.y);
      await page.keyboard.press('Delete');
      assert.equal(await numero(), 4, 'la presa cablata resta');
      assert.equal((await prese())[1][2], 'sw');
    });

    assert.deepEqual(errs, [], 'errori in pagina');
  } finally {
    await browser.close();
    await srv.close();
  }
});

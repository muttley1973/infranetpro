'use strict';
// Il cavo di alimentazione come oggetto: un clic sul cavo disegnato sul retro apre la sua scheda; i dati si scrivono e si annullano;
// se la presa dice altro, «Ripristina» rimette il collegamento registrato. Il collegamento sta SOLO sulla presa.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('cavo di alimentazione: la scheda al clic, i dati, Ripristina', { skip: SKIP }, async (t) => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  let id = null;
  const p = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
  try {
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(srv.baseURL, { waitUntil: 'load' });
    await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
    await p.waitForTimeout(1500);
    id = await p.evaluate(async () => {
      const st = _buildDefaultState();
      st.racks = [{ id: 'r1', name: 'Rack 1', sizeU: 12 }]; st.currentRack = 'r1';
      const mk = (nid, type, name, u, sz, extra) => Object.assign({ id: nid, type, name, rackId: 'r1', rackU: u, sizeU: sz, ports: 2 }, extra || {});
      st.nodes = [
        mk('pdu1', 'pdu', 'PDU-A', 12, 1, { pduOutletCount: 8 }),
        mk('srv1', 'server', 'SRV-01', 8, 2, { powerInlets: [{ label: 'PSU 1', type: 'iec-60320-c14' }, { label: 'PSU 2', type: 'iec-60320-c14' }] }),
        mk('srv3', 'server', 'SRV-03', 5, 1, { powerInlets: [{ label: 'PSU 1', type: 'iec-60320-c14' }] }),
      ];
      st.nodes[0].powerOutlets = [{ connectionOvr: { deviceId: 'srv1', deviceName: 'SRV-01', portName: 'PSU 1' } }, { name: 'P2' }];
      const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Cavo alimentazione prova', state: st }) });
      return (await r.json()).id;
    });
    await p.evaluate((i) => loadProject(i), id);
    await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 10000 });
    await p.waitForTimeout(500);
    const rec = () => p.evaluate(() => JSON.parse(JSON.stringify(state.powerCables || [])));
    const outlet0 = () => p.evaluate(() => JSON.parse(JSON.stringify(nodeById('pdu1').powerOutlets[0])));
    const pannello = () => p.evaluate(() => document.getElementById('props-panel').innerText.replace(/\s+/g, ' '));
    const campo = (name) => p.locator('#props-panel [data-pcfield="' + name + '"]');

    await p.click('[data-act="rack-face"][data-face="rear"]'); await p.waitForTimeout(400);
    const puntoCavo = () => p.evaluate(() => {
      const el = document.querySelector('.power-cable-hit[data-pdu="pdu1"][data-outlet="0"]');
      const pt = el.getPointAtLength(el.getTotalLength() / 2), m = el.getScreenCTM();
      return { x: pt.x * m.a + pt.y * m.c + m.e, y: pt.x * m.b + pt.y * m.d + m.f };
    });
    // Il rack si vede solo con la linguetta Rack: dopo l'annulla la scheda e' chiusa, si torna al retro e si clicca il cavo.
    const apriScheda = async () => {
      await p.evaluate(() => { _propsExplicit = false; switchRightTab('rack'); }); await p.waitForTimeout(300);
      const h = await puntoCavo(); await p.mouse.click(h.x, h.y); await p.waitForTimeout(400);
    };
    const prima = JSON.stringify(await p.evaluate(() => state.nodes));

    await t.test('un clic sul cavo apre la scheda, e aprirla non scrive niente', async () => {
      await apriScheda();
      assert.equal(await p.evaluate(() => selType), 'power-cable');
      const txt = await pannello();
      assert.match(txt, /PDU-A/); assert.match(txt, /SRV-01/); assert.match(txt, /PSU 1/);
      assert.equal(await p.evaluate(() => window._rightTab), 'props');
      assert.equal(JSON.stringify(await p.evaluate(() => state.nodes)), prima, 'guardare il cavo non cambia il progetto');
      assert.deepEqual(await rec(), []);
      assert.equal(await p.locator('#props-panel [data-act="power-cable-restore"]').count(), 0, 'a posto: niente Ripristina');
    });

    await t.test('i dati si scrivono, il record nasce alla prima scrittura e ogni gesto si annulla', async () => {
      await campo('type').fill('C13–C14'); await campo('type').blur(); await p.waitForTimeout(250);
      let r = await rec();
      assert.equal(r.length, 1); assert.equal(r[0].type, 'C13–C14');
      assert.ok((await outlet0()).id, 'la presa ha un id stabile'); 
      await campo('lengthM').fill('1,5'); await campo('lengthM').blur(); await p.waitForTimeout(250);
      await campo('color').selectOption('red'); await p.waitForTimeout(250);
      await campo('note').fill('fascetta rossa'); await campo('note').blur(); await p.waitForTimeout(250);
      r = await rec();
      assert.deepEqual([r[0].lengthM, r[0].color, r[0].note], [1.5, 'red', 'fascetta rossa']);
      await campo('lengthM').fill('-4'); await campo('lengthM').blur(); await p.waitForTimeout(250);
      assert.equal((await rec())[0].lengthM, 1.5, 'una lunghezza assurda non entra');
      await p.evaluate(() => { document.activeElement && document.activeElement.blur(); });
      await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
      assert.equal((await rec())[0].note, undefined, 'un passo di annulla toglie l\'ultima nota');
    });

    await t.test('se la presa dice altro compare l\'avviso e «Ripristina» rimette il collegamento registrato, in un solo passo', async () => {
      await apriScheda();   // l'annulla di prima ha chiuso la scheda: si riapre dal cavo
      assert.equal(await p.evaluate(() => selType), 'power-cable');
      await p.evaluate(() => { nodeById('pdu1').powerOutlets[0].connectionOvr = { deviceId: 'srv3', deviceName: 'SRV-03', portName: 'PSU 1' }; renderAll(); renderProps(); });
      await p.waitForTimeout(300);
      const txt = await pannello();
      assert.match(txt, /SRV-03/, 'la scheda legge dalla presa cosa c\'e\' adesso');
      assert.equal(await p.locator('#props-panel [data-act="power-cable-restore"]').count(), 1);
      await p.click('#props-panel [data-act="power-cable-restore"]'); await p.waitForTimeout(400);
      assert.equal((await outlet0()).connectionOvr.deviceId, 'srv1');
      assert.equal(await p.locator('#props-panel [data-act="power-cable-restore"]').count(), 0, 'a posto: il tasto sparisce');
      await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
      assert.equal((await outlet0()).connectionOvr.deviceId, 'srv3', 'un solo passo di annulla rimette com\'era');
    });

    await t.test('riordinando le prese il cavo segue la sua presa', async () => {
      await apriScheda();
      await p.evaluate(() => { const o = nodeById('pdu1').powerOutlets; o[0].connectionOvr = { deviceId: 'srv1', deviceName: 'SRV-01', portName: 'PSU 1' }; [o[0], o[1]] = [o[1], o[0]]; renderAll(); renderProps(); });
      await p.waitForTimeout(300);
      const s = await p.evaluate(() => ({ sel: selType, id: selId, rec: state.powerCables[0].id }));
      assert.equal(s.sel, 'power-cable');
      assert.equal(s.id, s.rec, 'il cavo e\' lo stesso: l\'id non e\' nel posto della presa');
      assert.equal(await p.locator('#props-panel [data-act="power-cable-restore"]').count(), 0, 'nessun avviso: la presa si e\' mossa col suo collegamento');
      assert.match(await pannello(), /PDU-A/);
    });

    assert.deepEqual(errs, [], 'errori in pagina');
  } finally {
    if (id) await p.evaluate(async (i) => { await fetch('/api/projects/' + i, { method: 'DELETE' }); }, id).catch(() => {});
    await browser.close(); await srv.close();
  }
});

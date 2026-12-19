'use strict';
// I valori fuori misura non entrano: VLAN di porta fuori da 1–4094, velocita' che non e' una velocita', cavo lungo un numero negativo,
// porta SNMP e timeout fuori intervallo. Collaudo 2.20.0.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Valori fuori misura: rifiutati, e quello di prima resta', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof setPortField === 'function' && typeof setPortSpeed === 'function' && typeof setLinkProp === 'function');
    await page.waitForLoadState('networkidle');
    const r = await page.evaluate(() => {
      state = _buildDefaultState(); _migrateState(state);
      state.nodes = [{ id: 's1', type: 'switch', name: 'SW', ports: 4, x: 100, y: 100 }, { id: 's2', type: 'switch', name: 'SW2', ports: 4, x: 300, y: 100 }];
      state.links = [{ id: 'l1', src: 's1-1', dst: 's2-1' }]; state.ports = {}; _invalidateIdx(); _renderAllNow();
      const vlanPrima = Object.keys(state.vlanColors).length;
      setPortField('s1-1', 'vlanOvr', '4095'); setPortField('s1-1', 'vlanOvr', '-3'); setPortField('s1-1', 'vlanOvr', '0');
      setPortSpeed('s1-1', '2.5G'); setPortSpeed('s1-1', 'pippo'); setPortSpeed('s1-1', '-5G');
      setLinkProp('l1', 'length', 12); setLinkProp('l1', 'length', -3);
      const out = { vlan: state.ports['s1-1'].vlanOvr, vlanNuove: Object.keys(state.vlanColors).length - vlanPrima, velocita: state.ports['s1-1'].speedOvr, lungo: state.links[0].length };
      setPortField('s1-1', 'vlanOvr', '20');
      out.valida = state.ports['s1-1'].vlanOvr;
      return out;
    });
    assert.equal(r.vlan, undefined, 'nessuna VLAN fuori intervallo sulla porta');
    assert.equal(r.vlanNuove, 0, 'ne\' nell\'elenco del progetto');
    assert.equal(r.velocita, 2500, 'la velocita\' di prima resta');
    assert.equal(r.lungo, 12, 'il cavo non diventa lungo -3');
    assert.equal(String(r.valida), '20', 'un valore giusto entra come sempre');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

'use strict';
// Tag: si creano nelle Impostazioni o dalla scheda, filtrano la mappa (uno alla volta, avviso in alto), e restano sul server.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('tag: catalogo, scheda, filtro della mappa e Impostazioni', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 900 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
      state = _buildDefaultState(); _migrateState(state);
      state.racks = [{ id: 'r', name: 'CED', sizeU: 12, x: 120, y: 260 }]; state.currentRack = 'r';
      const f = (id, type, name, x, y) => ({ id, type, name, x, y, ports: 1 });
      state.nodes = [{ id: 's', type: 'switch', name: 'SW-PoE', rackId: 'r', rackU: 1, sizeU: 1, ports: 8 }, { id: 'u', type: 'switch', name: 'SW-U', rackId: 'r', rackU: 3, sizeU: 1, ports: 8 },
        f('c', 'webcam', 'CAM-1', 420, 160), f('p', 'pc', 'PC-1', 420, 300)];
      state.links = [_createLinkRecord('s-1', 'c-1'), _createLinkRecord('s-2', 'p-1')]; state.ports = {};
      _invalidateIdx(); _renderAllNow();
    });
    const scheda = async (id) => {
      await page.evaluate((i) => { selType = 'node'; selId = i; switchRightTab('props'); renderProps(); }, id);
      await page.waitForSelector('#panel-props .tag-field, .tag-field');
    };
    const assegna = async (id, nome) => {
      await scheda(id);
      await page.fill('.tag-field input', nome);
      await page.press('.tag-field input', 'Tab');
      await page.waitForFunction((n) => [...document.querySelectorAll('.tag-pill')].some((x) => x.textContent.includes(n)), nome);
    };
    await assegna('c', 'videosorveglianza');
    await assegna('s', 'videosorveglianza');   // il secondo apparato riusa lo stesso tag
    // la scheda di un apparato in rack: nome a tutta riga, misure colore sulla stessa, il tag accanto al nome in testa
    const scheda_ = await page.evaluate(() => {
      const top = (s) => Math.round(document.querySelector('#props-panel ' + s).getBoundingClientRect().top);
      const width = (s) => Math.round(document.querySelector('#props-panel ' + s).getBoundingClientRect().width);
      return { testa: document.querySelector('#props-panel .props-selected-title .tag-pill')?.textContent || '',
        accanto: (() => { const t = document.querySelector('#props-panel .props-selected-text'), pill = t.querySelector('.tag-pill'); const r = document.createRange(); r.selectNodeContents(t.firstChild); return Math.abs(r.getBoundingClientRect().top - pill.getBoundingClientRect().top) < 14; })(),
        nome: width('.prop-wide'), campi: width('.ptile-fields'), riga: [top('.prop-u'), top('.ptile-color')] };
    });
    assert.match(scheda_.testa, /videosorveglianza/);
    // il nome del tag porta alla pagina dove si gestiscono
    await page.click('#props-panel .tag-field .tag-pill-name');
    await page.waitForSelector('#settings-overlay.open #set-pane-tags.active .tag-row');
    await page.click('#settings-modal [data-act="settings-close"]');
    assert.ok(scheda_.accanto, 'il tag sta accanto al nome, non sotto');
    assert.equal(scheda_.nome, scheda_.campi, 'il nome prende tutta la riga');
    assert.ok(Math.abs(scheda_.riga[0] - scheda_.riga[1]) < 30, 'misure e colore sulla stessa riga: ' + scheda_.riga);
    assert.ok(await page.evaluate(() => { const r = (s) => document.querySelector('#props-panel ' + s).getBoundingClientRect(); return Math.abs(r('.ptile-color').right - r('.ptile-fields').right) < 4; }), 'il colore sta in fondo alla riga');
    assert.equal((await (await page.request.get(srv.baseURL + '/api/tags')).json()).tags.length, 1, 'un tag solo nel catalogo');
    assert.equal(await page.evaluate(() => state.nodes.find((n) => n.id === 'c').tags.length), 1, 'sull\'apparato resta l\'id');

    // barra: tendina → Tag → la voce
    await page.click('#topo-legend [data-leg="mode-menu"]');
    await page.click('#topo-legend [data-leg="mode"][data-value="tag"]');
    await page.click('#topo-legend [data-leg="values-menu"]');
    await page.click('#topo-legend [data-leg="pick"]');
    const mappa = () => page.evaluate(() => ({
      spenti: [...document.querySelectorAll('.floor-node.vlan-dim')].map((x) => x.dataset.id),
      rack: document.querySelector('.floor-rack').className,
      sbiaditi: [...document.querySelectorAll('.rack-device.filter-dim')].length,
      pieni: [...document.querySelectorAll('.rack-device:not(.filter-dim)')].length,
      accesi: [...document.querySelectorAll('.floor-node.tag-hit')].map((x) => x.dataset.id),
      dentro: document.querySelector('.floor-rack-hit')?.textContent || '',
      avviso: document.querySelector('.msb-vlan-txt')?.textContent || '',
      cavi: document.querySelectorAll('#cables-floor path.cable, path.cable').length,
    }));
    await page.waitForTimeout(400);
    let m = await mappa();
    assert.deepEqual(m.spenti, ['p'], 'resta spento solo il PC');
    assert.deepEqual(m.accesi, ['c'], 'e la telecamera si illumina');
    assert.match(m.rack, /rack-hit/);
    assert.match(m.dentro, /SW-PoE/);
    assert.deepEqual([m.sbiaditi, m.pieni], [1, 1], 'nel rack pieno solo lo switch col tag');
    assert.match(m.avviso, /videosorveglianza/);

    // l'avviso toglie il filtro
    await page.click('.msb-vlan');
    await page.waitForTimeout(300);
    m = await mappa();
    assert.deepEqual([m.spenti, m.avviso, /rack-hit/.test(m.rack)], [[], '', false]);

    // filtro per tipo, e il filtro VLAN lo sostituisce
    await page.click('#topo-legend [data-leg="mode-menu"]');
    await page.click('#topo-legend [data-leg="mode"][data-value="type"]');
    await page.click('#topo-legend [data-leg="values-menu"]');
    await page.click('#topo-legend [data-leg="pick"][data-value="pc"]');
    await page.waitForTimeout(300);
    assert.deepEqual((await mappa()).spenti, ['c']);
    await page.evaluate(() => setVlanFilter(10));
    await page.waitForTimeout(300);
    assert.match((await mappa()).avviso, /VLAN/);
    await page.evaluate(() => setVlanFilter(null));

    // Impostazioni: crea, rinomina, elimina (e l'apparato resta)
    await page.evaluate(() => { const x = document.createElement('button'); x.dataset.act = 'settings-open'; document.body.appendChild(x); x.click(); x.remove(); });
    await page.click('#set-tab-tags');
    await page.waitForSelector('.tag-row');
    assert.match(await page.textContent('.tag-row .tag-count'), /2/);
    await page.fill('#tag-new-name', 'critico');
    await page.press('#tag-new-name', 'Enter');
    await page.waitForFunction(() => document.querySelectorAll('.tag-row').length === 2);
    await page.locator('.tag-row').first().locator('[data-act="tag-rename-start"]').click();
    await page.fill('.tag-name-input', 'telecamere');
    await page.press('.tag-name-input', 'Tab');
    await page.waitForFunction(() => [...document.querySelectorAll('.tag-name')].some((x) => x.textContent === 'telecamere'));
    await page.locator('.tag-row').first().locator('[data-act="tag-delete"]').click();
    await page.click('#modal-ok');
    await page.waitForFunction(() => document.querySelectorAll('.tag-row').length === 1);
    assert.deepEqual(await page.evaluate(() => state.nodes.map((n) => !!n.tags)), [false, false, false, false]);
    assert.equal(await page.evaluate(() => state.nodes.length), 4);
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

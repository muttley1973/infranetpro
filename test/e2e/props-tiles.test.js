'use strict';
// ============================================================
// Il pannello Proprietà a RIQUADRI (src/app-props-tiles.js), nel browser vero
// ============================================================
//   • il riepilogo non mostra sezioni; un riquadro apre la sua area, «indietro» torna; aprire una sezione da codice porta lì;
//   • le macchine virtuali, annidate nella fisarmonica del tipo, stanno nella LORO area (una volta sparivano);
//   • l'identità rilevata sta in pillole sotto il nome: «SNMP confermato» non si ripete, il suggerimento sul produttore è una pillola;
//   • il ripiano resta un blocco a tutta larghezza sul riepilogo e ci si trascina sopra un apparato della planimetria;
//   • il pannello del progetto (nessuna selezione) è a riquadri anche lui, e da una VLAN si arriva alla sua rete.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Proprietà a riquadri: aree, pillole in testata e trascinamento sul ripiano', { skip: SKIP }, async (t) => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      Object.assign(state, {
        racks: [{ id: 'r1', name: 'R', sizeU: 12, x: 520, y: 140 }], currentRack: 'r1', links: [], ports: {},
        nodes: [
          { id: 'sw', type: 'switch', name: 'SW', ports: 8, rackId: 'r1', rackU: 12, sizeU: 1, identitySource: 'snmp', identityConfidence: 'high', vendorHint: 'AzureWave', integration: { driver: 'snmp-v2c', host: '192.0.2.1' } },
          { id: 'sh', type: 'shelf', name: 'Ripiano', ports: 0, rackId: 'r1', rackU: 8, sizeU: 2 },
          { id: 'nuc', type: 'homelab', name: 'NUC', ports: 1, x: 140, y: 300 },
          { id: 'pc1', type: 'pc', name: 'PC-1', ports: 1, x: 140, y: 140 },
          { id: 'pc2', type: 'pc', name: 'PC-2', ports: 1, x: 260, y: 140 },
        ],
      });
      _invalidateIdx(); _renderAllNow(); switchRightTab('props');
    });
    const select = (id) => page.evaluate((id) => { selType = 'node'; selId = id; switchRightTab('props'); renderProps(); }, id);   // come chi le apre apposta
    const visibleSections = () => page.$$eval('#props-panel details[data-section]', (els) => els.filter((e) => e.offsetParent).map((e) => e.dataset.section));

    await t.test('riepilogo, area, indietro, apertura da codice', async () => {
      await select('sw');
      assert.deepEqual(await visibleSections(), [], 'sul riepilogo nessuna sezione');
      const back = page.locator('#props-panel .props-selected-title .ptile-back');
      assert.equal(await back.isVisible(), false, 'sul riepilogo non c’è niente a cui tornare');
      await page.click('#props-panel .ptile[data-area="ports"]');
      assert.ok((await visibleSections()).includes('layout-ports'));
      await page.evaluate(() => { document.getElementById('props-panel-wrap').scrollTop = 10000; });
      const [b, wrap] = [await back.boundingBox(), await page.locator('#props-panel-wrap').boundingBox()];
      assert.ok(b.width >= 40 && b.y >= wrap.y && b.y < wrap.y + 30, 'grande, in testata, e resta in cima anche in fondo all’area: ' + JSON.stringify([b, wrap.y]));
      await back.click();
      assert.deepEqual(await visibleSections(), []);
      await page.evaluate(() => { document.querySelector('#props-panel details[data-section="notes"]').open = true; });
      await page.waitForSelector('#props-panel details[data-section="notes"]', { state: 'visible', timeout: 4000 });
    });

    await t.test('più gruppi nella stessa area: righe chiuse con la loro informazione, si aprono al clic e restano così', async () => {
      await select('sw');
      await page.click('#props-panel .ptile-back');   // la prova di prima ha lasciato aperta «Note»
      await page.click('#props-panel .ptile[data-area="manage"]');
      const righe = () => page.$$eval('#props-panel .ptile-area[data-area="manage"] > details', (els) => els.map((d) => [d.dataset.section, d.open, (d.querySelector(':scope > summary .props-collapsible-preview') || {}).textContent]));
      const chiuse = await righe();
      assert.ok(chiuse.length > 1 && chiuse.every((r) => r[1] === false), 'tutte chiuse: ' + JSON.stringify(chiuse));
      assert.ok(chiuse.every((r) => String(r[2] || '').trim()), 'ognuna dice che cosa c’è dentro: ' + JSON.stringify(chiuse));
      assert.equal(await page.locator('#props-panel details[data-section="integration"] [data-act="snmp-poll"]').count(), 1, 'il bottone d’importazione sta dentro «Integrazione»');
      assert.equal(await page.locator('#props-panel [data-act="snmp-poll"]').isVisible(), false, 'chiusa la riga, chiuso anche lui');
      await page.click('#props-panel details[data-section="integration"] > summary');
      assert.equal(await page.locator('#props-panel [data-act="snmp-poll"]').first().isVisible(), true);
      await page.evaluate(() => renderProps());
      assert.equal((await righe()).find((r) => r[0] === 'integration')[1], true, 'ridisegnato, resta aperta');
      await page.click('#props-panel details[data-section="integration"] > summary');
      await page.click('#props-panel .ptile-back');
    });

    await t.test('la riga delle Note dice la nota, su una riga, non quanti caratteri ha', async () => {
      const nota = 'Alimentatore cambiato a marzo, il ricambio e nel cassetto in basso dell armadio di destra';
      await page.evaluate((nota) => { nodeById('sw').notes = nota; }, nota);
      await select('sw');
      const riga = page.locator('#props-panel .ptile[data-area="notes"] .ptile-v.clip');
      assert.equal(await riga.textContent(), nota);
      assert.equal(await riga.getAttribute('title'), nota, 'intera nel suggerimento');
      const m = await riga.evaluate((e) => ({ alta: e.getBoundingClientRect().height, tagliata: e.scrollWidth > e.clientWidth, fuori: e.getBoundingClientRect().right > e.closest('.ptile').getBoundingClientRect().right }));
      assert.ok(m.alta < 30 && m.tagliata && !m.fuori, 'una riga sola, tagliata dentro il riquadro: ' + JSON.stringify(m));
      await page.evaluate(() => { nodeById('sw').notes = ''; });
    });

    await t.test('pillole sotto il nome', async () => {
      await select('sw');
      const pills = await page.$$eval('#props-panel .ptile-pills > *', (els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
      assert.deepEqual(pills, ['high', 'SNMP', 'OUI: AzureWave'], 'niente «SNMP confermato» accanto a «SNMP»');
      await page.click('#props-panel .ptile-pills button[data-ptile="sheet"]');
      assert.equal(await page.locator('#props-panel .ptile-area[data-area="sheet"]').isVisible(), true);
      await page.click('#props-panel .ptile-back');
    });

    await t.test('ciò che dichiara il DCIM sta intero nella «Scheda», titolo e righe insieme', async () => {
      await page.evaluate(() => { for (const id of ['sw', 'nuc', 'pc2']) { nodeById(id).source = { tenant: 'ACME', roleSlug: 'access-switch' }; } });
      for (const id of ['sw', 'nuc', 'pc2']) {   // anche un PC, che ha i suoi campi e non il blocco comune
        await select(id);
        const dove = await page.$$eval('#props-panel .dcim-src, #props-panel .dcim-src-row', (els) => els.map((e) => e.closest('.ptile-area')?.dataset.area));
        assert.deepEqual(dove, ['sheet', 'sheet', 'sheet'], id + ': riquadro e righe nella stessa area: ' + JSON.stringify(dove));
        assert.equal(await page.locator('#props-panel .ptile-area[data-area="sheet"] .prop-notes-header:has-text("DCIM")').count(), 1, id + ': col suo titolo');
      }
      await select('pc2');
      assert.ok((await page.locator('#props-panel .ptile[data-area="sheet"]').textContent()).includes('ACME'), 'il riquadro «Scheda» del PC dice di chi è');
      await page.evaluate(() => { for (const id of ['sw', 'nuc', 'pc2']) delete nodeById(id).source; });
    });

    await t.test('le macchine virtuali hanno la loro area', async () => {
      await select('nuc');
      await page.click('#props-panel .ptile[data-area="vm"]');
      assert.ok((await visibleSections()).includes('hv-vms'), 'la sezione VM si vede');
    });

    const drag = async (id, target) => {
      const a = await page.locator('#floorplan [data-id="' + id + '"]').boundingBox();
      const b = await page.locator(target).boundingBox();
      await page.mouse.move(a.x + a.width / 2, a.y + a.height - 6);   // dal nome: al centro c'è la porta, e di lì parte un cavo
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
      const lit = await page.$eval(target, (e) => e.classList.contains('shelf-drop'));
      await page.mouse.up();
      return { lit, width: b.width };
    };
    const shelfOfNode = (id) => page.evaluate((id) => nodeById(id).shelfId || '', id);

    await t.test('ripiano: si trascina sul blocco del pannello', async () => {
      await select('sh');
      const panelWidth = await page.locator('#props-panel').evaluate((e) => e.clientWidth);
      const r = await drag('pc1', '#props-panel [data-shelf-drop]');
      assert.ok(r.width > panelWidth * 0.9, 'blocco a tutta larghezza, non una colonna della griglia: ' + r.width);
      assert.equal(r.lit, true, 'si accende mentre ci si passa sopra');
      assert.equal(await shelfOfNode('pc1'), 'sh');
      assert.equal(await page.locator('#props-panel [data-shelf-drop] .shelf-row').count(), 1);
    });

    await t.test('chi sta sul ripiano lo dice sotto il nome, senza finire nella «Scheda»', async () => {
      await select('pc1');
      assert.equal(await page.locator('#props-panel .shelf-where').isVisible(), true);
    });

    await t.test('ripiano: si trascina anche sul ripiano nel rack', async () => {
      await select('sh');
      await page.evaluate(() => switchRightTab('rack'));
      await drag('pc2', '.rack-device[data-id="sh"]');
      assert.equal(await shelfOfNode('pc2'), 'sh');
    });

    await t.test('il pannello del progetto: riquadri, e dalla rete si arriva alla sua area', async () => {
      await page.evaluate(() => {
        state.vlanColors['10'] = '#00d4ff'; state.vlanNames = { ...state.vlanNames, 10: 'Uffici' };
        state.ipam = { vlans: {}, prefixes: [{ cidr: '192.0.2.0/24', vlan: 10 }] };
        state.mgmtVlans = [10];
        selType = null; selId = null; switchRightTab('props'); renderProps();
      });
      assert.deepEqual(await visibleSections(), [], 'sul riepilogo nessuna sezione');
      const tile = (k) => page.locator('#props-panel .ptile[data-area="' + k + '"]');
      assert.match(await tile('nets').innerText(), /192\.0\.2\.0\/24/, 'il riquadro dice quali reti');
      // le stesse informazioni delle righe dentro l'area: rete, VLAN, occupazione e icone dei tipi attivi
      assert.match(await tile('nets').innerText(), /VLAN 10\s*\d+\/254/);
      assert.equal(await tile('nets').locator('.vlan-pill').count(), 1, 'la VLAN della rete e\' una pillola');
      assert.match(await tile('vlan').innerText(), /VLAN 10\s*Uffici\s+192\.0\.2\.0\/24/, 'e quali VLAN, col nome e la rete');
      assert.ok(await tile('vlan').locator('.vlan-pill').count() >= 1, 'ogni VLAN e\' una pillola');
      assert.equal(await tile('vlan').locator('[aria-label="VLAN di management"]').count(), 1);
      const quante = await page.evaluate(() => Object.keys(state.vlanColors).length);
      assert.equal(await tile('vlan').locator('.ptile-row').count(), quante, 'una riga per VLAN');
      assert.equal(await tile('vlan').locator('.ptile-title .ptile-count').innerText(), String(quante), 'il conteggio sta nel titolo');
      assert.equal(await tile('nets').locator('.ptile-title .ptile-count').innerText(), '1');
      await tile('vlan').click();
      assert.deepEqual(await visibleSections(), ['floor-vlan']);
      assert.equal(await page.locator('#props-panel .props-selected-title .ptile-back').isVisible(), true);
      // «Cancella tutte le VLAN» sta sulla riga del titolo (e quello delle reti no), col cestino rosso
      assert.equal(await page.locator('#props-panel .ptile-bar [data-act="vlan-clear-all"]').isVisible(), true);
      assert.equal(await page.locator('#props-panel .ptile-bar [data-act="nets-clear-all"]').isVisible(), false);
      // una riga per VLAN, chiusa: numero, nome, rete e l'icona dei soli tipi attivi; un clic apre il dettaglio
      const card = page.locator('#props-panel .vlan-ipam-card[data-vid="10"]');
      assert.match(await card.locator('.vlan-prow').innerText(), /VLAN 10\s+Uffici\s+192\.0\.2\.0\/24/);
      assert.deepEqual(await card.locator('.vlan-prow-roles i').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label'))), ['VLAN di management']);
      assert.equal(await card.locator('.vlan-detail').isVisible(), false);
      await card.locator('.vlan-prow').click();
      assert.equal(await card.locator('.vlan-detail input[data-change="vlan-name"]').isVisible(), true);
      assert.equal(await page.$eval('#props-panel [data-act="vlan-delete"] .fa-trash-alt', (e) => getComputedStyle(e).color), 'rgb(248, 81, 73)', 'per eliminare: cestino rosso');
      // il chip della rete nella scheda della VLAN porta in «Reti», sulla riga
      await page.click('#props-panel .vlan-ipam-card[data-vid="10"] .net-chip');
      assert.deepEqual(await visibleSections(), ['floor-nets']);
      assert.equal(await page.locator('#props-panel .net-detail:not(.vlan-detail)').isVisible(), true);
      // ridisegnato (un campo scritto), resta nella sua area
      await page.evaluate(() => renderProps());
      assert.deepEqual(await visibleSections(), ['floor-nets']);
      await page.click('#props-panel .ptile-back');
      assert.deepEqual(await visibleSections(), []);
    });

    await t.test('cavo, porta, stanza e macchina virtuale hanno le stesse schede', async () => {
      await page.evaluate(() => {
        state.links = [{ id: 'L1', src: 'sw-1', dst: 'pc1-1' }];
        state.nodes.push({ id: 'st', type: 'room', name: 'CED', x: 600, y: 400, w: 200, h: 160 });
        Object.assign(state.nodes.find((n) => n.id === 'nuc'), { vms: [{ id: 'v1', name: 'VM-A', nics: [] }] });
        _invalidateIdx(); _renderAllNow();
      });
      const apri = (tipo, id, vm) => page.evaluate(([tipo, id, vm]) => { selType = tipo; selId = id; if (vm) selVmId = vm; switchRightTab('props'); renderProps(); }, [tipo, id, vm || '']);
      const schede = () => page.$$eval('#props-panel .ptile', (els) => els.map((e) => e.dataset.area));
      await apri('link', 'L1');
      assert.deepEqual(await schede(), ['link', 'link-vlan', 'link-physical-path', 'link-physical-specs']);
      assert.match(await page.locator('#props-panel .ptile[data-area="link"]').innerText(), /SW · porta 1/i, 'i capi si leggono sulla scheda');
      assert.deepEqual(await visibleSections(), [], 'sul riepilogo nessuna sezione');
      await page.click('#props-panel .ptile[data-area="link-vlan"]');
      assert.deepEqual(await visibleSections(), ['link-vlan']);
      await page.evaluate(() => renderProps());
      assert.deepEqual(await visibleSections(), ['link-vlan'], 'ridisegnato, resta lì');
      await page.click('#props-panel .ptile-back');

      await apri('port', 'sw-1');
      assert.deepEqual((await schede()).slice(0, 2), ['port', 'port-vlan']);
      await page.click('#props-panel .ptile[data-area="port"]');
      assert.equal(await page.locator('#props-panel .ptile-area[data-area="port"] .prop-group').first().isVisible(), true);

      await apri('node', 'st');
      assert.deepEqual(await schede(), ['look', 'size', 'note']);
      assert.equal(await page.locator('#props-panel [data-nfield="name"]').isVisible(), true, 'il nome resta in vista');
      await page.click('#props-panel .ptile[data-area="size"]');
      assert.equal(await page.locator('#props-panel [data-nfield="w"]').isVisible(), true);

      await apri('vm', 'nuc', 'v1');
      assert.ok((await schede()).includes('vm-identity'));
      await page.click('#props-panel .ptile[data-area="vm-identity"]');
      assert.deepEqual(await visibleSections(), ['vm-identity']);
    });

    await t.test('planimetria: «+N» verde sotto il totale, nessun riquadro, e sull’icona dell’armadio non si rilascia', async () => {
      await page.evaluate(() => { nodeById('pc1').shelfId = 'sh'; delete nodeById('pc2').shelfId; _renderAllNow(); });
      const plus = page.locator('#floorplan .floor-rack[data-rackid="r1"] .floor-shelf-count');
      assert.equal(await plus.textContent(), '+1');
      assert.equal(await plus.evaluate((e) => getComputedStyle(e).backgroundColor), 'rgb(57, 211, 83)', 'verde');
      const sopra = await page.locator('#floorplan .floor-rack[data-rackid="r1"] .floor-rack-badge').boundingBox(), sotto = await plus.boundingBox();
      assert.ok(sotto.y >= sopra.y + sopra.height - 3, 'sotto il totale: ' + JSON.stringify([sopra, sotto]));
      assert.ok(Math.abs((sotto.x + sotto.width) - (sopra.x + sopra.width)) <= 1, 'allineato a destra col totale');
      const nome = await page.locator('#floorplan .floor-rack[data-rackid="r1"] .floor-rack-name').boundingBox();
      assert.ok(sotto.y + sotto.height <= nome.y + 1, 'e non copre il nome');
      assert.equal(await page.locator('.floor-shelf-frame').count(), 0, 'niente riquadro');
      await page.evaluate(() => switchRightTab('props'));
      await plus.click();
      assert.equal(await page.evaluate(() => _rightTab), 'rack', 'un clic porta all’armadio');
      // sull'icona dell'armadio non si mette niente sul ripiano
      const a = await page.locator('#floorplan [data-id="pc2"]').boundingBox(), b = await page.locator('#floorplan .floor-rack[data-rackid="r1"] .floor-rack-name').boundingBox();
      await page.mouse.move(a.x + a.width / 2, a.y + a.height - 6);
      await page.mouse.down();
      await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
      await page.mouse.up();
      assert.equal(await shelfOfNode('pc2'), '');
    });

    await t.test('sul ripiano: l’apparato sta nel rack (scheda, porte, cavo), in planimetria e in Topologia', async () => {
      await page.evaluate(() => {
        state.links = [{ id: 'l1', src: 'sw-2', dst: 'pc1-1' }]; nodeById('pc1').ip = '192.0.2.7';
        selType = null; selId = null; _invalidateIdx(); switchRightTab('props'); _renderAllNow();
        state.rackView.x = -400;   // la vista del rack lasciata altrove: il «+N» deve portare comunque sul ripiano
      });
      await page.click('#floorplan .floor-shelf-count');
      const tile = page.locator('#floorplan .floor-node[data-id="pc1"]');
      const card = page.locator('.rack-device[data-id="sh"] .shelf-dev[data-nid="pc1"]');
      assert.equal(await tile.isVisible(), false, 'in planimetria niente riquadro accanto');
      assert.equal(await card.isVisible(), true);
      const [cb, vb] = [await card.boundingBox(), await page.locator('#rack-viewport').boundingBox()];
      assert.ok(cb.x >= vb.x && cb.x + cb.width <= vb.x + vb.width && cb.y >= vb.y, 'la scheda è dentro il pannello: ' + JSON.stringify([cb, vb]));
      const testo = await card.textContent();
      assert.ok(testo.includes('PC-1') && testo.includes('192.0.2.7'), 'nome e indirizzo, come sul riquadro: ' + testo);
      // un clic sulla sua porta, come per una porta del rack: si resta nel rack e il cavo si vede, sulla porta della scheda e non nel vuoto
      await card.locator('[data-pid="pc1-1"]').click();
      assert.equal(await page.evaluate(() => _rightTab), 'rack');
      const scarto = () => page.evaluate(() => {
        const path = document.querySelector('path.cable[data-link-id="l1"]');
        const port = document.querySelector('.shelf-dev [data-pid="pc1-1"]').getBoundingClientRect();
        if (!path) return 'nessun cavo';
        const m = path.getScreenCTM();
        return Math.min(...[0, path.getTotalLength()].map((l) => { const q = path.getPointAtLength(l).matrixTransform(m); return Math.hypot(q.x - port.x - port.width / 2, q.y - port.y - port.height / 2); }));
      });
      await page.waitForFunction(() => document.querySelector('path.cable[data-link-id="l1"]'));
      assert.ok(await scarto() < 4, 'cavo sulla porta della scheda: ' + await scarto());
      // un clic sul nome la seleziona (l'icona è la porta, come sul riquadro) e si vede; un clic sul vuoto la toglie; ridisegnando non resta accesa
      await card.click({ position: { x: 40, y: 8 } });
      assert.equal(await page.evaluate(() => selId), 'pc1');
      assert.equal(await card.evaluate((e) => e.classList.contains('selected')), true);
      await page.evaluate(() => { selType = null; selId = null; renderScope('selection'); });
      await page.waitForFunction(() => !document.querySelector('.shelf-dev.selected'));
      await page.evaluate(() => _renderAllNow());
      assert.equal(await card.evaluate((e) => e.classList.contains('selected')), false);
      // tasto destro: il menu è del dispositivo, non del ripiano
      await card.click({ button: 'right', position: { x: 40, y: 8 } });
      assert.equal(await page.locator('.node-ctx-menu [data-act="node-nettool"]').first().getAttribute('data-nid'), 'pc1');
      await page.keyboard.press('Escape');
      // col filtro VLAN si attenua come il suo riquadro
      await page.evaluate(() => { _filterVlan = 999; _renderAllNow(); });
      assert.equal(await card.evaluate((e) => e.classList.contains('vlan-dim')), true);
      await page.evaluate(() => { _filterVlan = null; _renderAllNow(); });
      // il disegno esportato segue lo schermo: non c'è né in planimetria né nella pagina Topologia
      const disegno = await page.evaluate(() => { const prima = _topoVisible, out = []; for (const v of [false, true]) { _topoVisible = v; out.push(_exportInternals._buildFloorSVG({ skipBgImage: true, pdfMode: true }).includes('PC-1')); } _topoVisible = prima; return out; });
      assert.deepEqual(disegno, [false, false], 'PC-1 non ha un riquadro nel disegno (planimetria, topologia)');
      // nemmeno in Topologia torna accanto: sta nell'armadio
      await page.evaluate(() => { _viewMode = 'topology'; selType = null; selId = null; highPath.clear(); _renderAllNow(); renderCables(); });
      assert.equal(await tile.isVisible(), false);
      // e nel pannello del rack il suo cavo resta sulla scheda, senza selezionare niente (in Topologia i cavi sono tutti accesi)
      await page.waitForFunction(() => document.querySelector('#rack-cable-overlay path.cable[data-link-id="l1"]'));
      assert.ok(await scarto() < 4, 'in Topologia il cavo finisce sulla scheda: ' + await scarto());
      // un collegamento avviato dalla porta di una scheda non è «verso un altro armadio»
      await page.evaluate(() => { linkStart = 'pc1-1'; renderCables(); });
      await page.waitForTimeout(150);
      assert.equal(await page.locator('#cross-rack-banner.show').count(), 0, 'niente avviso: il ripiano è in questo rack');
      await page.evaluate(() => { linkStart = null; renderCables(); });
      // le linee della Topologia: verso un apparato della planimetria partono dall'icona del rack, verso lo switch accanto non ce ne sono
      const linee = async (dst) => page.evaluate(async (dst) => {
        state.links = [{ id: 'l1', src: dst, dst: 'pc1-1' }]; _invalidateIdx(); _topoVisible = true; _renderAllNow(); renderTopoOverlay();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return document.querySelectorAll('#topo-floor-overlay line:not([stroke="transparent"]), #topo-floor-overlay path.tfl, #topo-floor-overlay path.tfl-fanout, #topo-floor-overlay .tfl').length;
      }, dst);
      assert.equal(await linee('sw-2'), 0, 'dentro lo stesso armadio niente linee');
      assert.ok(await linee('pc2-1') > 0, 'verso la planimetria una linea c’è');
      await page.evaluate(() => { state.links = [{ id: 'l1', src: 'sw-2', dst: 'pc1-1' }]; _invalidateIdx(); _topoVisible = false; _viewMode = 'map'; _renderAllNow(); });
      assert.equal(await tile.isVisible(), false);
    });

    await t.test('tolto dal ripiano torna in planimetria, coi suoi cavi verso il rack; Annulla lo rimette', async () => {
      await page.evaluate(() => { state.links = [{ id: 'l1', src: 'sw-2', dst: 'pc1-1' }]; _invalidateIdx(); _viewMode = 'map'; _topoVisible = false; selType = null; selId = null; highPath.clear(); _renderAllNow(); });
      const tile = page.locator('#floorplan .floor-node[data-id="pc1"]');
      const card = page.locator('.shelf-dev[data-nid="pc1"]');
      assert.equal(await tile.isVisible(), false);
      await select('sh');
      await page.click('#props-panel [data-act="shelf-remove"][data-nid="pc1"]');
      await tile.waitFor({ state: 'visible' });
      assert.equal(await card.count(), 0, 'non è più una scheda nel rack');
      // in planimetria: selezionandolo si vede il cavo che va al rack
      await page.evaluate(() => { switchRightTab('rack'); selType = 'node'; selId = 'pc1'; renderCables(); });
      await page.waitForFunction(() => document.querySelector('path.cable[data-link-id="l1"]'));
      // in Topologia: il riquadro c'è e ha la sua linea verso l'armadio
      await page.evaluate(() => { selType = null; selId = null; _viewMode = 'topology'; _topoVisible = true; _renderAllNow(); });
      await page.waitForFunction(() => document.querySelectorAll('#topo-floor-overlay .tfl').length > 0);
      assert.equal(await tile.isVisible(), true);
      // non ricompare sopra un altro riquadro
      const sovrapposti = await page.evaluate(() => { const a = nodeById('pc1'); return state.nodes.filter((n) => n !== a && !n.rackId && n.x !== undefined && Math.abs(n.x - a.x) < 80 && Math.abs(n.y - a.y) < 60).map((n) => n.id); });
      assert.deepEqual(sovrapposti, []);
      await page.evaluate(() => { _viewMode = 'map'; _topoVisible = false; });
      await page.keyboard.press('Control+z');
      await card.waitFor({ state: 'visible' });
      assert.equal(await tile.isVisible(), false, 'annullato: di nuovo nel rack');
    });

    assert.deepEqual(errs, [], 'nessun errore di pagina');
  } finally { await browser.close(); await srv.close(); }
});

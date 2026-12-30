'use strict';
// ============================================================
// E2E HEADLESS REALE — carica l'app in un Chrome vero (Playwright su Chrome
// di sistema, niente Chromium scaricato) bypassando il login via
// INFRANET_DEV_NO_AUTH, ed esercita i FLUSSI CRITICI sul DOM/JS reale del
// browser. Toglie il punto cieco "non riproducibile in browser" che gli smoke
// su DOM-stub (node:vm) non possono coprire: ordine/caricamento reale degli
// script, API DOM/SVG reali, event wiring del pointer.
//
// OFF di default (richiede Chrome + spawn del server): si attiva con RUN_E2E=1.
//   RUN_E2E=1 npm run e2e        oppure        RUN_E2E=1 node --test test/e2e
// ============================================================
const { apriSezione, apriRetro } = require('./helpers/props.js');
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'E2E headless OFF (RUN_E2E=1 per attivarlo; richiede Chrome di sistema)';

// require pigro: senza RUN_E2E non tocchiamo playwright né spawniamo il server.
let chromium, startServer;
if (RUN) {
  ({ chromium } = require('playwright-core'));
  ({ startServer } = require('./helpers/server.js'));
}
const { reachabilityBudgetMs } = require('../../lib/auto-monitor.js');   // il budget dello sweep: i test lo accorciano dal valore VERO, non da un numero scritto a mano

// Una route 404 attesa: il browser chiede /favicon.ico (nessuna favicon servita).
const isBenign404 = (u) => /\/favicon\.ico(\?|$)/.test(u);

const DCIM_E2E_DATA = {
  '/api/dcim/sites/': [{ id: 40, name: 'HQ', device_count: 2 }, { id: 41, name: 'Branch', device_count: 0 }],
  '/api/dcim/racks/': [{ id: 30, name: 'Rack A', u_height: 42, site: { id: 40, name: 'HQ' }, device_count: 1 }],
  '/api/dcim/device-roles/': [{ id: 20, name: 'E2E Unknown', slug: 'e2e-unknown', device_count: 2 }],
  '/api/extras/tags/': [{ id: 1, name: 'Production', slug: 'production', tagged_items: 2 }, { id: 2, name: 'Managed', slug: 'managed', tagged_items: 2 }],
  '/api/dcim/devices/': [
    { id: 100, name: 'E2E-RACK-SW', site: { id: 40, name: 'HQ' }, device_type: { id: 10 }, role: { id: 20 }, rack: { id: 30 }, position: 40, serial: 'E2E-RACK-100', primary_ip4: { address: '10.40.0.2/24' } },
    { id: 101, name: 'E2E-FLOOR-AP', site: { id: 40, name: 'HQ' }, location: { name: 'Ufficio 1' }, device_type: { id: 11 }, role: { id: 20 }, rack: null, primary_ip4: { address: '10.40.0.3/24' } },
  ],
  '/api/dcim/device-types/': [
    { id: 10, manufacturer: { id: 1, name: 'E2E Vendor', slug: 'e2e-vendor' }, model: 'E2E-Rack-Unknown', slug: 'e2e-rack-unknown', u_height: 1 },
    { id: 11, manufacturer: { id: 1, name: 'E2E Vendor', slug: 'e2e-vendor' }, model: 'E2E-Floor-Unknown', slug: 'e2e-floor-unknown', u_height: 1 },
  ],
  '/api/dcim/interfaces/': [
    { id: 1000, device: { id: 100 }, name: 'Gi1/0/1', mac_address: '00:40:00:00:00:01', mode: { value: 'access' }, untagged_vlan: { vid: 10 } },
    { id: 1001, device: { id: 100 }, name: 'Gi1/0/2', mode: { value: 'tagged' }, tagged_vlans: [{ vid: 10 }, { vid: 20 }] },
    { id: 1100, device: { id: 101 }, name: 'eth0', mac_address: '00:40:00:00:00:02' },
  ],
  '/api/dcim/front-ports/': [],
  // Endpoint ausiliari che l'import interroga per il modello PDU/console (i device
  // di test non ne hanno): un NetBox reale li espone e risponde []. Senza queste
  // voci il mock 404-erebbe e l'import fallirebbe (502) prima della riconciliazione.
  '/api/dcim/power-outlets/': [],
  '/api/dcim/power-ports/': [],
  '/api/dcim/console-ports/': [],
  '/api/dcim/cables/': [
    { id: 500, a_terminations: [{ object_type: 'dcim.interface', object_id: 1001 }], b_terminations: [{ object_type: 'dcim.interface', object_id: 1100 }], type: { value: 'cat6' }, length: 3, length_unit: { value: 'm' } },
  ],
  '/api/ipam/vlans/': [{ id: 60, vid: 10, name: 'Management' }],
  '/api/ipam/prefixes/': [{ id: 70, prefix: '10.40.0.0/24', vlan: { vid: 10 } }],
  '/api/ipam/ip-addresses/': [
    { id: 80, address: '10.40.0.2/24', assigned_object: { id: 1000, device: { id: 100 } } },
    { id: 81, address: '10.40.0.3/24', assigned_object: { id: 1100, device: { id: 101 } } },
  ],
};

// Le rotte che il pannello «Sedi e collegamenti» interroga quando legge le linee
// WAN di una sede: i CIRCUITI (che cosa una sede compra) e i TUNNEL (che cosa la
// lega alle altre), che in NetBox vivono in due applicazioni separate.
//
// Due circuiti, uno per sede, ciascuno con un capo solo su una sede → due
// uplink. Un tunnel IPsec fra un apparato di HQ e uno di Branch → un
// collegamento fra le due sedi. `/api/dcim/devices/` è sovrascritto perché il
// tunnel ha bisogno di due apparati in DUE sedi diverse (vedi startMockNetBox).
const ORG_WAN_DATA = {
  '/api/dcim/devices/': [
    { id: 200, name: 'HQ-FW-01', display: 'HQ-FW-01', site: { id: 40, name: 'HQ' } },
    { id: 201, name: 'BR-FW-01', display: 'BR-FW-01', site: { id: 41, name: 'Branch' } },
  ],
  '/api/circuits/circuits/': [
    {
      id: 900, cid: 'FW-HQ-1G',
      provider: { id: 5, name: 'Fastweb', slug: 'fastweb' },
      type: { id: 1, name: 'Internet Access', slug: 'internet' },
      status: { value: 'active', label: 'Active' },
      commit_rate: 1000000,   // kbps: NetBox li tiene così, e il mapper divide
      termination_a: { termination_type: 'dcim.site', termination_id: 40, termination: { id: 40, name: 'HQ' } },
      termination_z: null,
    },
    {
      id: 901, cid: 'TIM-BR-100M',
      provider: { id: 6, name: 'TIM', slug: 'tim' },
      type: { id: 1, name: 'Internet Access', slug: 'internet' },
      status: { value: 'active', label: 'Active' },
      commit_rate: 100000,
      termination_a: { termination_type: 'dcim.site', termination_id: 41, termination: { id: 41, name: 'Branch' } },
      termination_z: null,
    },
  ],
  // Le terminazioni lette a parte (quelle che porterebbero il cavo, e con lui la
  // porta WAN) qui non servono: il fixture usa quelle ANNIDATE nel circuito, che
  // sono il ripiego previsto dal mapper. La porta WAN ha già i suoi banchi.
  '/api/circuits/circuit-terminations/': [],
  '/api/vpn/l2vpns/': [],
  '/api/vpn/l2vpn-terminations/': [],
  '/api/vpn/tunnels/': [
    { id: 700, name: 'HQ-BR', display: 'HQ-BR', encapsulation: { value: 'ipsec-tunnel', label: 'IPsec - Tunnel' }, status: { value: 'active', label: 'Active' } },
  ],
  '/api/vpn/tunnel-terminations/': [
    {
      id: 710, tunnel: { id: 700 }, role: { value: 'peer', label: 'Peer' },
      termination_type: 'dcim.interface',
      termination: { id: 1, name: 'Gi0/0', display: 'Gi0/0', device: { id: 200, name: 'HQ-FW-01', display: 'HQ-FW-01' } },
      outside_ip: { address: '198.51.100.21/32' },
    },
    {
      id: 711, tunnel: { id: 700 }, role: { value: 'peer', label: 'Peer' },
      termination_type: 'dcim.interface',
      termination: { id: 2, name: 'Gi0/0', display: 'Gi0/0', device: { id: 201, name: 'BR-FW-01', display: 'BR-FW-01' } },
      outside_ip: { address: '203.0.113.20/32' },
    },
  ],
};

/**
 * Il mock NetBox. `extra` SOVRASCRIVE le rotte di `DCIM_E2E_DATA` per la sola
 * istanza che lo chiede: il flusso WAN ha bisogno di due apparati in due sedi
 * DIVERSE, mentre i due dell'import stanno tutti e due in HQ. Cambiare il
 * fixture condiviso li avrebbe fatti diventare tre, e l'import conta i nodi che
 * crea — un test avrebbe pagato per l'altro.
 */
async function startMockNetBox(extra) {
  const DATA = Object.assign({}, DCIM_E2E_DATA, extra || {});
  const authHeaders = [];
  const requestUrls = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    authHeaders.push(req.headers.authorization || '');
    requestUrls.push(req.url);
    res.setHeader('Content-Type', 'application/json');
    if (req.headers.authorization !== 'Bearer nbt_key.secret') {
      res.statusCode = 401;
      return res.end(JSON.stringify({ detail: 'NetBox v2 Bearer token required' }));
    }
    if (url.pathname === '/api/status/') return res.end(JSON.stringify({ 'netbox-version': '4.2.0-e2e' }));
    const results = DATA[url.pathname];
    if (!results) {
      res.statusCode = 404;
      return res.end(JSON.stringify({ detail: 'Not found' }));
    }
    res.end(JSON.stringify({ count: results.length, next: null, results }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    baseURL: `http://127.0.0.1:${server.address().port}`,
    authHeaders,
    requestUrls,
    async close() { await new Promise(resolve => server.close(resolve)); },
  };
}

const CABLE_RENDER_FIXTURE = {
  racks: [{ id: 'rk-acc', name: 'CED · Rack Accesso', sizeU: 24, x: 1576, y: 2742 }],
  currentRack: 'rk-acc',
  nodes: [
    { id: 'sw3', type: 'switch', name: 'ACC-SW-1', brand: 'Cisco', rackId: 'rk-acc', rackU: 24, sizeU: 1, ports: 48 },
    { id: 'sw4', type: 'switch', name: 'ACC-SW-2', brand: 'Cisco', rackId: 'rk-acc', rackU: 23, sizeU: 1, ports: 48 },
    { id: 'pp4', type: 'patchpanel', name: 'PP-ACC-B', brand: 'CommScope', rackId: 'rk-acc', rackU: 13, sizeU: 2, ports: 24 },
    { id: 'nasd1', type: 'nasdesktop', name: 'NAS-IT', brand: 'Synology', x: 1560, y: 2480, ports: 1 },
    { id: 'ap1', type: 'ap', name: 'AP-UFFICI-1', brand: 'Aruba', x: 840, y: 1700, ports: 1 },
    { id: 'wp64', type: 'wallport', name: 'WA-64', ports: 1, portId: 'WA-64', x: 626, y: 1708 },
  ],
  links: [
    { id: 'l81', src: 'nasd1-1', dst: 'sw3-25' },
    { id: 'l_ms8rqigb7es', src: 'ap1-1', dst: 'wp64-1' },
    { id: 'l_ms8rqop0jko', src: 'wp64-1', dst: 'pp4-12' },
    { id: 'l_ms8rr14j3ab', src: 'pp4-12', dst: 'sw4-21' },
  ],
  ports: {
    'nasd1-1': { status: 'active', vlan: 20, vlanProp: 20 },
    'sw3-25': { status: 'inactive', vlan: 20, speed: 1000 },
    'ap1-1': { status: 'active', mode: 'trunk', trunkVlans: [10, 20, 40, 50], vlanOvr: 10, isTrunk: true },
    'wp64-1': { status: 'active', vlanProp: 10, trunkProp: [10, 20, 40, 50], isTrunkProp: true },
    'pp4-12': { status: 'active', vlanProp: 10, trunkProp: [10, 20, 40, 50], isTrunkProp: true },
    'sw4-21': { status: 'active', vlan: 10, speed: 1000, mode: 'trunk', trunkVlans: [10, 20, 40, 50], vlanOvr: 10, isTrunk: true },
  },
};

test('E2E flussi critici nel browser reale (Chrome headless)', { skip: SKIP }, async (t) => {
  const srv = await startServer();
  // In CI (utente non-root, niente /dev/shm ampio) Chrome headless può crashare
  // senza questi flag; in locale process.env.CI è assente → args:[] → comportamento
  // identico a prima. Chrome è preinstallato sui runner ubuntu-latest (channel:'chrome').
  const ciArgs = process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [];
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ciArgs });
  const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });

  const pageErrors = [];
  const consoleErrors = [];
  const httpErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  page.on('response', (r) => { if (r.status() >= 400) httpErrors.push({ url: r.url(), status: r.status() }); });
  // La salute delle interfacce (`/api/poll-health`) e' un passo del Sync verso un apparato VERO. Il server di prova non ne ha:
  // una richiesta a un IP inesistente aspetterebbe la sua scadenza (decine di secondi) dentro OGNI flusso che fa il Sync.
  // Si risponde «nessun apparato dietro»; il flusso che la prova (Salute interfacce) la recita da solo con window.fetch.
  await page.route('**/api/poll-health', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'e2e: nessun apparato dietro' }) }));

  // Misura di un nodo che il RENDER RICREA (stanze, device nel rack, porte…).
  //
  // ⚠️ NON si usa locator.boundingBox() per questi: renderAll() coalesce il paint
  // in un requestAnimationFrame (app-render-core.js), e fra l'istante in cui
  // Playwright risolve il selettore e quello in cui misura il nodo, il re-render
  // può averlo già sostituito. Un nodo staccato non ha box → boundingBox() torna
  // null, e il test muore su `.x of null` a qualche riga di distanza, dicendo la
  // cosa sbagliata: sembra che l'elemento non ci sia, mentre c'è ed è visibile —
  // solo, è un ALTRO nodo. È una race, quindi rossa un giro su tre: in locale
  // passa, in CI no (o viceversa).
  //
  // Il rect si legge DAL PAGE SCOPE, in un colpo solo, e solo quando è stabile
  // (w/h > 0): lì non c'è finestra fra risoluzione e misura.
  const rectStabile = async (sel, timeout = 5000) => {
    try {
      const h = await page.waitForFunction((s) => {
        const el = document.querySelector(s);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return (r.width > 0 && r.height > 0) ? { x: r.x, y: r.y, width: r.width, height: r.height } : null;
      }, sel, { timeout });
      return await h.jsonValue();
    } catch (e) {
      // Un misuratore che non riesce a misurare deve dire COSA non ha trovato,
      // non lasciare un timeout anonimo a valle.
      const quanti = await page.evaluate((s) => document.querySelectorAll(s).length, sel).catch(() => '?');
      throw new Error(`rect non misurabile per «${sel}» entro ${timeout}ms (nel DOM: ${quanti} elementi)`, { cause: e });
    }
  };

  // ── Annulla / Ripeti: helper dei sottotest che li provano ─────────────────────────────────────
  // Riparte da un progetto con SOLO questi nodi (e questi cavi), storia vuota, niente da salvare.
  const ripartiDa = (nodes, links) => page.evaluate(({ nodes, links }) => {
    state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
    state.nodes.length = 0; state.links.length = 0; state.ports = {};
    for (const n of nodes) state.nodes.push(n);
    for (const l of (links || [])) state.links.push(l);
    if (typeof _invalidateIdx === 'function') _invalidateIdx();
    _history = []; _histIdx = -1; selId = null; selType = null;
    _renderAllNow(); _updateHistoryBtns(); _clearDirty();
    if (typeof updateTransforms === 'function') updateTransforms();   // la vista torna a 0,0: anche il DOM (un pan di prima lo teneva spostato)
  }, { nodes, links });
  // La foto del DOCUMENTO come la fa app-history (senza sfondo, giornale e vista: pan, zoom e scheda del rack non sono operazioni).
  const fotoDoc = () => page.evaluate(() => { const c = Object.assign({}, state); for (const k of ['bgImage', 'auditLog', 'floorView', 'rackView', 'currentRack']) delete c[k]; return JSON.stringify(c); });
  // Un tasto vero, dopo aver tolto il fuoco da dove stava (altrimenti sarebbe del campo).
  const tasto = async (k) => { await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); }); await page.keyboard.press(k); await page.waitForTimeout(60); };
  // Quanti punti ha la storia, se i pulsanti sono accesi, se c'e' qualcosa da salvare.
  const storia = () => page.evaluate(() => ({ punti: _history.length, annulla: !document.getElementById('btn-undo').disabled, ripeti: !document.getElementById('btn-redo').disabled, daSalvare: !!_isDirty }));

  try {
    // La prima navigazione è il punto in cui si manifesta un server di prova
    // caduto: il browser dice ERR_CONNECTION_RESET, che sembra un difetto
    // dell'app e non lo è. Prima di rilanciare si CHIEDE al server se è vivo —
    // se è morto, l'errore lo dice e porta con sé il suo output.
    try {
      await page.goto(srv.baseURL, { waitUntil: 'load' });
    } catch (e) {
      const motivo = (typeof srv.morto === 'function') ? srv.morto() : null;
      if (motivo) throw new Error(`navigazione fallita su ${srv.baseURL}: ${motivo}`, { cause: e });
      throw e;
    }
    // L'app è pronta quando i globali chiave esistono e lo stato è caricato.
    await page.waitForFunction(() => {
      try { return typeof renderAll === 'function' && typeof state === 'object' && Array.isArray(state.nodes); }
      catch (e) { return false; }
    }, null, { timeout: 15000 });
    // init() rende via renderAll(), che COALESCE il primo paint in un
    // requestAnimationFrame (app-render-core.js:35). In headless CI il rAF può
    // essere throttlato → un waitForTimeout fisso è una race: lo stato risulta
    // caricato (state.nodes pieno) ma il DOM non ha ancora le porte, e il boot
    // falliva su dataPid=0 solo in CI. Aspetta la POST-CONDIZIONE osservabile:
    // il primo render ha davvero prodotto le porte [data-pid] nel DOM.
    await page.waitForFunction(
      () => document.querySelectorAll('[data-pid]').length > 10,
      null, { timeout: 15000 });

    await t.test('boot: bundle caricato in Chrome reale, nessun errore JS, default render produce DOM', async () => {
      const info = await page.evaluate(() => ({
        nodes: (state.nodes || []).length,
        links: (state.links || []).length,
        dataPid: document.querySelectorAll('[data-pid]').length,
        fnsOk: typeof renderAll === 'function' && typeof renderProps === 'function' &&
          typeof propagateVlans === 'function' && typeof _effPortVlan === 'function' &&
          typeof getCablePath === 'function' && typeof setClientAssoc === 'function' &&
          typeof apSsidList === 'function' && typeof validMidTypes === 'function',
      }));
      assert.equal(pageErrors.length, 0, 'errori JS in pagina: ' + pageErrors.join(' | '));
      const realConsoleErrs = consoleErrors.filter((m) => !/Failed to load resource/.test(m));
      assert.deepEqual(realConsoleErrs, [], 'errori console (oltre al 404 risorsa): ' + realConsoleErrs.join(' | '));
      const badHttp = httpErrors.filter((e) => !isBenign404(e.url));
      assert.deepEqual(badHttp, [], 'risposte HTTP di errore inattese: ' + JSON.stringify(badHttp));
      assert.ok(info.fnsOk, 'funzioni di ingresso chiave definite nel browser reale');
      assert.ok(info.nodes >= 5, 'stato di default caricato (nodi)');
      assert.ok(info.dataPid > 10, 'render reale: porte [data-pid] presenti nel DOM');
    });

    await t.test('DCIM import: riconciliazione manuale, progetto nuovo e JSON persistito', async () => {
      const mock = await startMockNetBox();
      const dcimPage = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      const dcimPageErrors = [];
      const dcimConsoleErrors = [];
      dcimPage.on('pageerror', error => dcimPageErrors.push(String(error)));
      dcimPage.on('console', message => { if (message.type() === 'error') dcimConsoleErrors.push(message.text()); });
      try {
        await dcimPage.goto(srv.baseURL, { waitUntil: 'load' });
        await dcimPage.waitForFunction(() => typeof renderAll === 'function' && Array.isArray(state.nodes), null, { timeout: 15000 });

        const setup = await dcimPage.evaluate(async (url) => {
          const put = await fetch('/api/integrations/dcim/config', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url, token: 'nbt_key.secret', verifyTls: false }),
          });
          const putBody = await put.json();
          const probe = await fetch('/api/integrations/dcim/test', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
          });
          return { putStatus: put.status, putBody, probeStatus: probe.status, probe: await probe.json() };
        }, mock.baseURL);
        assert.equal(setup.putStatus, 200, 'la configurazione DCIM viene salvata');
        assert.equal('token' in setup.putBody, false, 'la risposta di configurazione non espone il token');
        assert.equal(setup.probeStatus, 200, 'la prova connessione risponde');
        assert.equal(setup.probe.ok, true, 'il mock NetBox viene raggiunto');
        assert.equal(setup.probe.version, '4.2.0-e2e');

        await dcimPage.click('#btn-impexp');
        await dcimPage.click('[data-act="dcim-open"]');
        await dcimPage.waitForSelector('#dcim-overlay.open', { timeout: 5000 });
        // ⭐ Dalla 2.9.2 il mago si apre sulla SCELTA DEL SITO, non sullo scarico
        // globale: un sito = un progetto è la strada, «Importa tutto il DCIM» la
        // deviazione. La prova che conta è che «Avanti» resti SPENTO finché non
        // scegli — è quella la regola, non il testo del bottone.
        await dcimPage.waitForSelector('input[data-change="dcim-scope"][data-id="40"]', { timeout: 10000 });
        const scopeQuick = await dcimPage.evaluate(() => ({
          siteList: !!document.querySelector('input[data-change="dcim-scope"][data-kind="site"]'),
          globalEscape: !!document.querySelector('button[data-act="dcim-scope-all"]'),
          nextEnabled: document.querySelector('button[data-act="dcim-wiz-next"]')?.disabled === false,
        }));
        assert.equal(scopeQuick.siteList, true, 'il primo passo è la scelta del sito');
        assert.equal(scopeQuick.globalEscape, true, 'l’importazione globale resta raggiungibile, declassata');
        assert.equal(scopeQuick.nextEnabled, false, 'senza un ambito scelto non si va avanti');
        await dcimPage.fill('input[data-input="dcim-scope-search"]', 'HQ');
        assert.equal(await dcimPage.locator('[data-scope-option]:not([hidden])').count(), 1, 'la ricerca riduce la lista degli ambiti');
        await dcimPage.fill('input[data-input="dcim-scope-search"]', '');
        await dcimPage.waitForFunction((url) => document.getElementById('dcim-url')?.value === url, mock.baseURL, { timeout: 5000 });
        await dcimPage.click('#dcim-test-btn');
        await dcimPage.waitForFunction(() => /v2/i.test(document.getElementById('dcim-status')?.textContent || ''), null, { timeout: 10000 });
        assert.equal(await dcimPage.inputValue('#dcim-url'), mock.baseURL, "la UI mostra l'istanza configurata");

        await dcimPage.check('input[data-change="dcim-scope"][data-kind="site"][data-id="40"]');
        await dcimPage.click('button[data-act="dcim-scope-kind"][data-kind="role"]');
        await dcimPage.click('button[data-act="dcim-scope-select-all"]');
        await dcimPage.click('button[data-act="dcim-scope-kind"][data-kind="tag"]');
        await dcimPage.click('button[data-act="dcim-scope-select-all"]');
        const scopeSummary = await dcimPage.locator('.dcim-scope-summary').textContent();
        assert.match(scopeSummary, /tutti i ruoli/);
        assert.match(scopeSummary, /tutti i tag/);
        await dcimPage.click('button[data-act="dcim-wiz-next"]');
        await dcimPage.waitForSelector('input[data-change="dcim-ent"][data-key="devices"]', { timeout: 5000 });
        await dcimPage.click('button[data-act="dcim-wiz-next"]');
        // Le tendine dei tipi da confermare vivono nelle righe APERTE (article):
        // le fisarmoniche dei ruoli VLAN hanno anche loro .dcim-dec-selects, e il
        // selettore stretto tiene distinti i due conteggi.
        await dcimPage.waitForSelector('.dcim-decisions article.dcim-dec .dcim-dec-selects', { timeout: 15000 });

        const deviceRequests = mock.requestUrls.filter(url => /\/api\/dcim\/devices\//.test(url));
        const previewDeviceRequest = deviceRequests[deviceRequests.length - 1] || '';
        assert.match(previewDeviceRequest, /site_id=40/, 'la preview mantiene il filtro sito scelto');
        assert.doesNotMatch(previewDeviceRequest, /(?:^|[?&])role=/, 'la selezione completa dei ruoli non restringe l’importazione');
        assert.doesNotMatch(previewDeviceRequest, /(?:^|[?&])tag=/, 'la selezione completa dei tag non restringe l’importazione');

        const initialReview = await dcimPage.evaluate(() => ({
          groups: document.querySelectorAll('article.dcim-dec .dcim-dec-selects').length,
          devices: [...document.querySelectorAll('.dcim-decisions .dcim-dec-label')].map(el => el.textContent.trim()).join(' | '),
          outcomes: document.querySelectorAll('.dcim-outcome').length,
          kpis: document.querySelectorAll('.dcim-preview-kpi').length,
          attention: !!document.querySelector('.dcim-preview-attention'),
          blocksTag: !!document.querySelector('.dcim-dec-blocks'),
          warningCards: document.querySelectorAll('.dcim-decisions .dcim-dec').length,
          commitDisabled: document.querySelector('button[data-act="dcim-commit"]')?.disabled === true,
        }));
        assert.equal(initialReview.groups, 2, 'la UI raggruppa i due modelli da riconciliare, una riga di decisione ciascuno');
        assert.match(initialReview.devices, /2/);
        assert.equal(initialReview.outcomes, 1, 'un preventivo solo: la schermata non ripete i numeri');
        assert.equal(initialReview.kpis, 0, 'niente card KPI sopra il preventivo');
        assert.equal(initialReview.attention, false, 'niente banner giallo: il semaforo è uno solo');
        assert.equal(initialReview.blocksTag, true, 'la riga che blocca la creazione porta il suo tag addosso');
        assert.ok(initialReview.warningCards <= 8, 'una riga per DECISIONE, mai una per apparato');
        assert.equal(initialReview.commitDisabled, true, 'la creazione resta bloccata finché la riconciliazione non è risolta');

        await dcimPage.selectOption('select[data-change="dcim-map-type"][data-group="0"]', 'switch');
        await dcimPage.selectOption('select[data-change="dcim-map-placement"][data-group="0"]', 'rack');
        await dcimPage.selectOption('select[data-change="dcim-map-type"][data-group="1"]', 'ap');
        await dcimPage.selectOption('select[data-change="dcim-map-placement"][data-group="1"]', 'floor');
        await dcimPage.click('button[data-act="dcim-reconcile-preview"]');
        await dcimPage.waitForSelector('button[data-act="dcim-commit"]:not([disabled])', { timeout: 15000 });

        const resolvedReview = await dcimPage.evaluate(() => ({
          panelGone: !document.querySelector('article.dcim-dec .dcim-dec-selects'),
          commitDisabled: document.querySelector('button[data-act="dcim-commit"]')?.disabled === true,
        }));
        assert.equal(resolvedReview.panelGone, true, 'le righe da confermare spariscono quando tutti i casi sono risolti');
        assert.equal(resolvedReview.commitDisabled, false, 'la creazione viene abilitata dopo il ricalcolo');

        await dcimPage.fill('#dcim-name', 'E2E DCIM Import');
        await dcimPage.click('button[data-act="dcim-commit"]');
        await dcimPage.waitForSelector('button[data-act="dcim-open-created"]', { timeout: 15000 });

        const resultText = await dcimPage.evaluate(() => [...document.querySelectorAll('.dcim-result-count')].map(el => el.textContent.replace(/\s+/g, ' ').trim()).join(' | '));
        assert.match(resultText, /2/);
        assert.match(resultText, /3/);
        assert.match(resultText, /1/);

        const saved = await dcimPage.evaluate(async () => {
          const list = await (await fetch('/api/projects')).json();
          const meta = list.find(item => item.name === 'E2E DCIM Import');
          if (!meta) return null;
          return await (await fetch('/api/projects/' + meta.id)).json();
        });
        assert.ok(saved, 'il progetto importato compare nella lista progetti');
        assert.equal(saved.name, 'E2E DCIM Import');
        assert.equal(saved.state.nodes.length, 2);
        assert.equal(saved.state.ports && Object.keys(saved.state.ports).length, 3);
        assert.equal(saved.state.links.length, 1);
        assert.equal(saved.state.racks.length, 1);
        assert.equal(saved.state.vlanNames['10'], 'Management');
        assert.equal(saved.state.ipam.addresses.length, 2);
        const rackNode = saved.state.nodes.find(node => node.id === 'nb-dev-100');
        const floorNode = saved.state.nodes.find(node => node.id === 'nb-dev-101');
        assert.equal(rackNode.type, 'switch');
        assert.equal(rackNode.placement, 'rack');
        assert.equal(rackNode.source.manualMapping.type, 'switch');
        assert.equal(floorNode.type, 'ap');
        assert.equal(floorNode.placement, 'floor');
        assert.equal(floorNode.source.manualMapping.placement, 'floor');

        await dcimPage.click('button[data-act="dcim-open-created"]');
        await dcimPage.waitForFunction(() => document.title.includes('E2E DCIM Import') && state.nodes.length === 2 && state.links.length === 1, null, { timeout: 10000 });
        const loaded = await dcimPage.evaluate(() => ({
          nodes: state.nodes.map(node => [node.name, node.type, node.placement]),
          links: state.links.length,
          ports: Object.keys(state.ports || {}).length,
          rack: state.racks[0]?.name,
          vlan: state.vlanNames?.[10],
        }));
        assert.deepEqual(loaded.nodes.map(node => node[1]), ['switch', 'ap']);
        assert.equal(loaded.links, 1);
        assert.equal(loaded.ports, 3);
        assert.equal(loaded.rack, 'Rack A');
        assert.equal(loaded.vlan, 'Management');
        // La Time Machine di un progetto importato parte da «com'è arrivato»: una fotografia con un nome, e il progetto appena
        // aperto (con le normalizzazioni del caricamento) non risulta «cambiato» rispetto a quella.
        const foto = await dcimPage.evaluate(async () => {
          const elenco = (await (await fetch('/api/projects/' + currentProjectId + '/history/snapshots')).json()).snapshots;
          const st = elenco[0] ? (await (await fetch('/api/projects/' + currentProjectId + '/history/snapshots/' + elenco[0].id)).json()).state : null;
          // come fa `enterTimeTravel`: la fotografia passa dallo stesso caricamento (che rinumera gli id del DCIM) e poi si confronta
          const m = st ? tmChangeMarks(_migrateState(st), state, classifyField, { origin: fieldOrigin }) : null;
          return { n: elenco.length, nome: elenco[0] && elenco[0].label, cambiati: m && { nodi: m.nodes, cavi: m.links, altro: m.other } };
        });
        assert.equal(foto.n, 1, 'l’import ha fatto la sua fotografia');
        assert.equal(foto.nome, 'Import NetBox');
        assert.deepEqual(foto.cambiati, { nodi: {}, cavi: {}, altro: [] }, 'appena aperto: niente risulta cambiato');
        // Importare di nuovo le stesse sedi: prima di creare, il mago nomina il progetto che c'è già.
        const gia = await dcimPage.evaluate(async () => {
          const r = await (await fetch('/api/integrations/dcim/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ selection: { allowUnresolved: true } }) })).json();
          return (r.existingProjects || []).map((p) => p.name);
        });
        assert.ok(gia.includes('E2E DCIM Import'), 'il progetto già nato da quella sede è nominato: ' + JSON.stringify(gia));
        assert.ok(mock.authHeaders.length > 0 && mock.authHeaders.every(value => value === 'Bearer nbt_key.secret'),'ogni chiamata verso NetBox usa il token v2 Bearer');
        assert.deepEqual(dcimPageErrors, [], 'nessun errore JS nel flusso DCIM: ' + dcimPageErrors.join(' | '));
        assert.deepEqual(dcimConsoleErrors.filter(message => !/Failed to load resource/.test(message)), [], 'nessun errore console nel flusso DCIM');
      } finally {
        await dcimPage.close();
        await mock.close();
      }
    });

    await t.test('header: i badge di stato non mandano la barra a due righe (fitter)', async () => {
      // Fascia critica ~1738–1920px: sopra il breakpoint ≤1737 la ricerca ha
      // ancora un basis largo (320px), quindi PRIMA del fitter bastava attivare
      // il polling (badge "Auto …") per spingere il cluster destro su una
      // seconda riga. Pagina dedicata a 1760px, isolata dal `page` condiviso a
      // 1500 per non disturbare i subtest successivi.
      const p = await browser.newPage({ viewport: { width: 1760, height: 950 } });
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(
          () => typeof window._fitHeader === 'function' && !!document.querySelector('header'),
          null, { timeout: 15000 });
        // La versione sotto il logo arriva da /api/auth/me: si aspetta che ci sia prima di misurare.
        await p.waitForFunction(() => { const v = document.getElementById('app-version'); return !!v && !v.hidden && /^v\d+\.\d+\.\d+$/.test(v.textContent); }, null, { timeout: 15000 });
        const r = await p.evaluate(() => {
          // Accende i badge come fa l'app quando il polling è attivo e i dati
          // sono freschi (stessa via: style.display sul badge).
          const auto = document.getElementById('autopoll-badge');
          if (auto) { auto.textContent = 'Auto 4m'; auto.style.display = 'inline-flex'; }
          window._fitHeader();   // deterministico: non aspetta il rAF dell'osservatore
          const h = document.querySelector('header');
          const right = h.querySelector('.header-right');
          const title = h.querySelector('.header-title');
          const verifica = document.querySelector('#btn-drift .btn-label');
          return {
            twoRows: (right.offsetTop - title.offsetTop) > 20,
            verificaShown: verifica ? Math.round(verifica.getBoundingClientRect().width) > 5 : false,
            // Col nome del logo visibile la versione sta dentro la sua larghezza: non cede mai.
            nameShown: getComputedStyle(h.querySelector('.header-name')).display !== 'none',
            versionShown: getComputedStyle(document.getElementById('app-version')).display !== 'none',
            hfv: h.classList.contains('hfv'),
          };
        });
        assert.equal(r.twoRows, false, 'header su UNA riga coi badge di stato accesi (niente wrap)');
        assert.ok(r.verificaShown, 'l’etichetta «Verifica» (azione primaria) resta visibile');
        assert.ok(r.nameShown, 'a 1760px il nome del logo è a schermo');
        assert.ok(r.versionShown && !r.hfv, 'col nome visibile la versione sotto il logo resta (non pesa: sta dentro la larghezza del nome)');
        // Sotto pressione VERA (la testata va a capo comunque) la versione resta lo stesso: con il nome visibile sta
        // dentro la sua larghezza, e toglierla non libererebbe niente — cederebbe per niente.
        const r1b = await p.evaluate(() => {
          const h = document.querySelector('header');
          const right = h.querySelector('.header-right');
          const title = h.querySelector('.header-title');
          const ver = document.getElementById('app-version');
          const spacer = document.createElement('span');
          spacer.style.cssText = 'display:inline-block;height:1px;flex-shrink:0;width:2000px';
          right.appendChild(spacer);
          window._fitHeader();
          const out = { cls: h.className, versionShown: getComputedStyle(ver).display !== 'none', wrapped: (right.offsetTop - title.offsetTop) > 20 };
          spacer.remove();
          window._fitHeader();
          return out;
        });
        assert.equal(r1b.wrapped, true, 'precondizione: con 2000px di distanziatore la testata va a capo anche dopo il fitter');
        assert.ok(r1b.versionShown && !/\bhfv\b/.test(r1b.cls), 'col nome visibile, anche sotto pressione, la versione non cede (toglierla non libera niente)');
      } finally {
        await p.close();
      }
      // A 1300px il nome è nascosto e la versione affianca il riquadro (+34px): coi badge accesi è la PRIMA a cedere,
      // prima di qualunque etichetta (hfv, non hf1) — se no a 1300 si perdono cinque etichette per una scritta.
      const p2 = await browser.newPage({ viewport: { width: 1300, height: 900 } });
      try {
        await p2.goto(srv.baseURL, { waitUntil: 'load' });
        await p2.waitForFunction(
          () => typeof window._fitHeader === 'function' && !!document.querySelector('header'),
          null, { timeout: 15000 });
        await p2.waitForFunction(() => { const v = document.getElementById('app-version'); return !!v && !v.hidden && /^v\d+\.\d+\.\d+$/.test(v.textContent); }, null, { timeout: 15000 });
        const r2 = await p2.evaluate(() => {
          const h = document.querySelector('header');
          const right = h.querySelector('.header-right');
          const title = h.querySelector('.header-title');
          const ver = document.getElementById('app-version');
          const wrapped = () => (right.offsetTop - title.offsetTop) > 20;
          // La pressione si CREA: un distanziatore nel cluster destro. Quanti badge servano per andare a capo
          // cambia con il font e la finestra; lo spazio libero invece si misura (ricerca binaria sulla larghezza
          // piu' grande che sta con la versione nascosta).
          const spacer = document.createElement('span');
          spacer.style.cssText = 'display:inline-block;height:1px;flex-shrink:0;width:0';
          right.appendChild(spacer);
          const wrapsWith = (w, versionHidden) => { h.className = ''; ver.style.display = versionHidden ? 'none' : ''; spacer.style.width = w + 'px'; void h.offsetWidth; return wrapped(); };
          let lo = 0, hi = 600;
          while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (wrapsWith(mid, true)) hi = mid - 1; else lo = mid; }
          const slack = lo;                       // px liberi a testata senza versione
          const stato = () => { ver.style.display = ''; window._fitHeader(); return { cls: h.className, versionShown: getComputedStyle(ver).display !== 'none', wrap: wrapped() }; };
          // Pressione: 10px meno dello spazio libero — sta SENZA la versione (+34px) e non CON.
          const conPressione = { wrapSenzaFitter: wrapsWith(slack - 10, false) };
          spacer.style.width = (slack - 10) + 'px';
          Object.assign(conPressione, stato());
          // Nessuna pressione: 60px meno dello spazio libero — la versione ci sta e DEVE restare.
          spacer.style.width = Math.max(0, slack - 60) + 'px';
          const senzaPressione = stato();
          spacer.remove(); ver.style.display = ''; window._fitHeader();
          return { nameShown: getComputedStyle(h.querySelector('.header-name')).display !== 'none', slack, conPressione, senzaPressione };
        });
        assert.equal(r2.nameShown, false, 'a 1300px il nome del logo è nascosto (resta il riquadro)');
        assert.ok(r2.slack >= 60, 'la prova ha bisogno di almeno 60px liberi a testata senza versione (misurati ' + r2.slack + '): se non ci sono, la testata a 1300px è già al limite');
        assert.equal(r2.senzaPressione.versionShown, true, 'con spazio a sufficienza la versione c’è, accanto al riquadro');
        assert.equal(r2.senzaPressione.wrap, false);
        assert.doesNotMatch(r2.senzaPressione.cls, /\bhfv\b/, 'senza pressione la versione non cede');
        assert.equal(r2.conPressione.wrapSenzaFitter, true, 'precondizione: con la versione e quella pressione la testata andrebbe a capo');
        assert.equal(r2.conPressione.wrap, false, 'col fitter la testata resta su UNA riga');
        assert.equal(r2.conPressione.versionShown, false, 'sotto pressione la versione cede');
        assert.match(r2.conPressione.cls, /\bhfv\b/, 'ed è la classe hfv a farla cedere');
        assert.doesNotMatch(r2.conPressione.cls, /\bhf1\b/, 'prima della versione NESSUNA etichetta si porta a icona');
      } finally {
        await p2.close();
      }
    });

    await t.test('header a 1920: «Salva» ha la sua scritta, e cede dopo Esporta e Dashboard', async () => {
      // 1920 è la larghezza desktop più diffusa (ed è quella dello schermo dell'utente).
      // Due affermazioni, misurate a schermo e non dedotte dal CSS:
      //   a) a badge spenti l'etichetta «Salva» SI LEGGE — è il motivo di tutta la
      //      modifica, e una regola @media letta a occhio non lo dimostra;
      //   b) l'ordine in cui le parole cedono è Esporta → Dashboard → Salva → Multisito
      //      → Scopri. Questo si prova un gradino alla volta (una sola classe hfN
      //      addosso all'header) invece che accendendo badge: così non dipende da quanto
      //      è lungo il nome del progetto o il testo di un chip, che cambiano larghezza.
      const p = await browser.newPage({ viewport: { width: 1920, height: 1000 } });
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(
          () => typeof window._fitHeader === 'function' && !!document.querySelector('header'),
          null, { timeout: 15000 });
        const r = await p.evaluate(() => {
          const h = document.querySelector('header');
          const right = h.querySelector('.header-right');
          const title = h.querySelector('.header-title');
          // Larghezza RESA: l'sr-only lascia l'elemento nel DOM a 1px, quindi
          // «si vede» = più largo di una manciata di pixel, non «esiste».
          const w = (sel) => { const e = document.querySelector(sel); return e ? Math.round(e.getBoundingClientRect().width) : 0; };
          const ETICHETTE = {
            esporta: '#btn-impexp .btn-label', dashboard: '#btn-overview .btn-label',
            salva: '#save-label', multisito: '#btn-org .btn-label',
            scopri: '#btn-discover .btn-label', verifica: '#btn-drift .btn-label',
          };
          const lette = () => Object.fromEntries(Object.entries(ETICHETTE).map(([k, s]) => [k, w(s) > 5]));
          window._fitHeader();
          const nudo = { wrap: (right.offsetTop - title.offsetTop) > 20, ...lette() };
          // Un gradino per volta: che cosa toglie hfN, da solo.
          const classiPrima = h.className;
          const scala = [];
          for (let i = 1; i <= 6; i++) {
            h.className = 'hf' + i;
            void h.offsetWidth;
            const v = lette();
            scala.push(Object.keys(ETICHETTE).filter((k) => !v[k]));
          }
          h.className = classiPrima;
          return { nudo, scala };
        });
        assert.equal(r.nudo.wrap, false, 'a 1920 e a badge spenti l’header sta su UNA riga');
        assert.ok(r.nudo.salva, '«Salva» si legge a 1920: è la larghezza desktop più diffusa');
        assert.ok(r.nudo.multisito, '«Multisito» si legge a 1920 (non ha ceduto il posto a Salva)');
        assert.ok(r.nudo.verifica, '«Verifica» (azione primaria) si legge sempre');
        assert.deepEqual(
          r.scala,
          [['esporta'], ['dashboard'], ['salva'], ['multisito'], ['scopri'], []],
          'la scala del fitter cede nell’ordine Esporta → Dashboard → Salva → Multisito → Scopri (hf6 stringe la ricerca, non toglie parole)');
      } finally {
        await p.close();
      }
    });

    await t.test('Esporta PDF: il dossier di consegna è dentro e non si spegne, la voce separata non c\'è, le sezioni partono spente', async () => {
      // Prima il menù aveva DUE voci per lo stesso file («Esporta PDF», tutte le caselle
      // accese; «Dossier di consegna», un preset). Ora la voce è una, il dossier
      // (copertina + storia modifiche) è la cornice di ogni PDF e le sezioni si
      // aggiungono. Si guarda ciò che PARTE verso il server, non solo la pagina.
      const richieste = [];
      await page.route('**/api/export-pdf', async (route) => {
        richieste.push(JSON.parse(route.request().postData() || '{}'));
        await route.fulfill({ status: 200, contentType: 'application/pdf', body: '%PDF-1.4\n%%EOF\n' });
      });
      const attendiRichiesta = async (n) => {
        const fine = Date.now() + 8000;
        while (richieste.length < n && Date.now() < fine) await page.waitForTimeout(50);
        assert.equal(richieste.length, n, 'la richiesta di export è partita');
        return richieste[n - 1].reportOptions;
      };
      const caselle = () => page.evaluate(() => Object.fromEntries(
        [...document.querySelectorAll('#pdf-export-overlay input[id^="pdfopt-"]')]
          .map((i) => [i.id, { checked: i.checked, disabled: i.disabled }])));
      try {
        // ── Il menù: una voce sola per il PDF, nessun «dossier» a parte ──
        await page.click('#btn-impexp');
        const voci = await page.evaluate(() => [...document.querySelectorAll('#impexp-dropdown .header-menu-item')]
          .map((b) => b.textContent.replace(/\s+/g, ' ').trim()));
        assert.ok(voci.some((v) => /Esporta PDF/.test(v)), 'la voce «Esporta PDF» c\'è: ' + voci.join(' | '));
        assert.deepEqual(voci.filter((v) => /dossier/i.test(v)), [], 'nel menù non c\'è più la voce del dossier');
        await page.click('#btn-export-pdf');
        await page.waitForSelector('#pdf-export-overlay.open', { timeout: 5000 });

        // ── Il dialogo: dossier acceso e bloccato, ogni sezione accesa ──
        let c = await caselle();
        assert.deepEqual(c['pdfopt-dossier'], { checked: true, disabled: true }, 'il dossier è sempre dentro e non si spegne');
        const spente = () => Object.entries(c).filter(([, v]) => !v.checked).map(([id]) => id);
        const accese = () => Object.entries(c).filter(([id, v]) => id !== 'pdfopt-dossier' && v.checked).map(([id]) => id);
        assert.deepEqual(spente(), [], 'ogni sezione parte accesa');
        assert.ok(Object.keys(c).length >= 16, 'le caselle sono quelle vere');
        assert.equal(c['pdfopt-bg'].disabled, false, 'lo sfondo segue la planimetria: accesa lei, libero lui');

        // ── Esporta senza toccare niente: parte il documento intero ──
        await page.click('#pdf-export-overlay .toolbar-btn.primary');
        let opz = await attendiRichiesta(1);
        assert.equal(opz.includeCover, true, 'copertina sempre');
        assert.equal(opz.includeChangelog, true, 'storia modifiche sempre');
        assert.deepEqual(Object.entries(opz).filter(([k, v]) => /^include/.test(k) && !v).map(([k]) => k), [], 'tutte le sezioni viaggiano');

        // ── «Deseleziona tutto» svuota davvero; «Seleziona tutto» le riaccende ──
        await page.evaluate(() => openPdfExportOptions());
        await page.click('#pdf-export-overlay button[onclick="setPdfExportAll(false)"]');
        c = await caselle();
        assert.deepEqual(accese(), [], '«Deseleziona tutto» non lascia accesa nemmeno la planimetria');
        assert.equal(c['pdfopt-bg'].disabled, true, 'spenta la planimetria, lo sfondo si blocca');
        assert.deepEqual(c['pdfopt-dossier'], { checked: true, disabled: true }, 'e il dossier resta com\'è');
        await page.click('#pdf-export-overlay button[onclick="setPdfExportAll(true)"]');
        c = await caselle();
        assert.deepEqual(spente(), [], '«Seleziona tutto» accende ogni sezione');

        // ── Una spunta tolta non viaggia; riaprendo, il dialogo riparte pieno ──
        await page.uncheck('#pdfopt-vlans');
        await page.click('#pdf-export-overlay .toolbar-btn.primary');
        opz = await attendiRichiesta(2);
        assert.equal(opz.includeVlans, false, 'la sezione tolta non viaggia');
        assert.equal(opz.includeCover && opz.includeChangelog && opz.includePorts, true, 'le altre sì');
        await page.evaluate(() => openPdfExportOptions());
        c = await caselle();
        assert.equal(c['pdfopt-vlans'].checked, true, 'nessuna preferenza ricordata: a ogni apertura il dialogo riparte pieno');
        await page.evaluate(() => closePdfExportOptions());

        // ── La cornice non si spegne nemmeno per chi chiama exportPDF a mano ──
        await page.evaluate(() => exportPDF({ includeCover: false, includeChangelog: false, includeRacks: true }));
        opz = await attendiRichiesta(3);
        assert.equal(opz.includeCover, true, 'exportPDF rimette la copertina');
        assert.equal(opz.includeChangelog, true, 'exportPDF rimette la storia modifiche');
        assert.equal(opz.includeRacks, true, 'e rispetta le sezioni chieste');
      } finally {
        await page.unroute('**/api/export-pdf');
        await page.evaluate(() => { try { closePdfExportOptions(); } catch (_) { /* già chiuso */ } });
      }
    });

    await t.test('instradamento cavi: getCablePath è direction-true (niente nodo) nel browser reale', async () => {
      const r = await page.evaluate(() => ({
        horiz: getCablePath(10, 20, 210, 20),
        vert: getCablePath(20, 10, 20, 210),
      }));
      // Orizzontale: i punti di controllo restano sulla y degli estremi (no nodo verticale).
      assert.match(r.horiz, /^M 10 20 C \S+ 20,\S+ 20,210 20$/, 'cavo orizzontale piega solo in x: ' + r.horiz);
      // Verticale: i punti di controllo restano sulla x degli estremi (no nodo orizzontale).
      assert.match(r.vert, /^M 20 10 C 20 \S+,20 \S+,20 210$/, 'cavo verticale piega solo in y: ' + r.vert);
    });

    await t.test('render cavi: la catena floor→wallport→patch panel→switch e il diretto floor→switch usano porte reali', async () => {
      const r = await page.evaluate((incoming) => {
        state = Object.assign(_buildDefaultState(), structuredClone(incoming));
        state = _migrateState(state);
        _invalidateIdx();
        state.currentRack = 'rk-acc';
        _viewMode = 'map'; _topoVisible = false;
        selType = 'port'; selId = 'ap1-1'; highPath.clear(); trace('ap1-1');
        renderRackTabs(); updateTransforms(); renderNow(); renderCables();
        return new Promise(resolve => requestAnimationFrame(() => {
          const cable = (id, root = '#cable-overlay') => document.querySelector(`${root} path.cable[data-link-id="${id}"]`);
          const pathData = (id, root) => cable(id, root)?.getAttribute('d') || '';
          const chain = {
            apToWall: pathData('l_ms8rqigb7es'),
            wallToPatch: pathData('l_ms8rqop0jko'),
            patchToSwitch: pathData('l_ms8rr14j3ab', '#rack-cable-overlay'),
          };
          selId = 'nasd1-1'; highPath.clear(); trace('nasd1-1'); renderNow(); renderCables();
          requestAnimationFrame(() => resolve({
            chain,
            chainVisible: Object.values(chain).every(Boolean),
            chainHasOrigin: Object.values(chain).some(d => /^M 0(?:[ .-]|$)/.test(d)),
            direct: pathData('l81'),
          }));
        }));
      }, CABLE_RENDER_FIXTURE);
      assert.ok(r.chainVisible, 'tutti i tre segmenti della catena fisica sono visibili');
      assert.equal(r.chainHasOrigin, false, 'nessun segmento della catena parte dall’origine');
      assert.ok(r.direct, 'il collegamento diretto floor→switch è visibile');
      assert.equal(/^M 0(?:[ .-]|$)/.test(r.direct), false, 'il collegamento diretto non parte dall’origine');
    });

    await t.test('proof-state cavo: eredita lo stato degli estremi (cable-derived / cable-ghost / il dichiarato resta pieno)', async () => {
      const r = await page.evaluate((incoming) => {
        state = Object.assign(_buildDefaultState(), structuredClone(incoming));
        state = _migrateState(state);
        _invalidateIdx();
        state.currentRack = 'rk-acc';
        _viewMode = 'map'; _topoVisible = false;
        const L = () => state.links.find((l) => l.id === 'l81');
        const setProof = (id, p) => { const n = state.nodes.find((x) => x.id === id); if (n) n.proof = p; };
        const now = new Date().toISOString();
        const clsOf = () => {
          const p = document.querySelector('#cable-overlay path.cable[data-link-id="l81"]')
                 || document.querySelector('#rack-cable-overlay path.cable[data-link-id="l81"]');
          return p ? p.getAttribute('class') : null;
        };
        const renderTrace = () => { selType = 'port'; selId = 'nasd1-1'; highPath.clear(); trace('nasd1-1'); renderNow(); renderCables(); };
        // A) DEDOTTO forte (LLDP 0.97) con estremi provati freschi → derived-strong
        Object.assign(L(), { autoLinked: true, protocol: 'LLDP', confidence: 0.97 });
        setProof('nasd1', { status: 'proven', lastProvenAt: now });
        setProof('sw3', { status: 'proven', lastProvenAt: now });
        renderTrace();
        return new Promise((resolve) => requestAnimationFrame(() => {
          const strong = clsOf();
          // B) stesso cavo DEDOTTO ma un estremo 'unverified' → ghost (persa l'evidenza)
          setProof('nasd1', { status: 'unverified' });
          renderTrace();
          requestAnimationFrame(() => {
            const ghost = clsOf();
            // C) stesso estremo muto, ma cavo MANUALE (dichiarato) → resta pieno, nessuna classe proof
            Object.assign(L(), { autoLinked: false });
            renderTrace();
            requestAnimationFrame(() => resolve({ strong, ghost, declared: clsOf() }));
          });
        }));
      }, CABLE_RENDER_FIXTURE);
      const has = (c, s) => (c || '').split(/\s+/).indexOf(s) >= 0;
      assert.ok(has(r.strong, 'cable-derived') && !has(r.strong, 'cable-ghost'), `dedotto forte → cable-derived (era: ${r.strong})`);
      assert.ok(has(r.ghost, 'cable-ghost'), `dedotto con estremo muto → cable-ghost (era: ${r.ghost})`);
      assert.ok(!has(r.declared, 'cable-ghost') && !has(r.declared, 'cable-derived'),
        `il DICHIARATO è legge: cavo manuale verso estremo muto resta pieno, senza classe proof (era: ${r.declared})`);
    });

    await t.test('porta senza link: il LED è GRIGIO come una porta vuota e il segno sta sul CAVO dichiarato (tratteggiato, sbiadito)', async () => {
      const r = await page.evaluate(async (incoming) => {
        state = Object.assign(_buildDefaultState(), structuredClone(incoming));
        state = _migrateState(state);
        _invalidateIdx();
        state.currentRack = 'rk-acc';
        _viewMode = 'map'; _topoVisible = false;
        const raf = () => new Promise((res) => requestAnimationFrame(() => res()));
        const L = () => state.links.find((l) => l.id === 'l81');
        const portOf = (pid) => (state.ports[pid] = state.ports[pid] || {});
        const reset = () => { for (const pid of [L().src, L().dst]) { const p = portOf(pid); delete p.downStreak; delete p.adminDown; delete p.operUp; } };
        const shot = async () => {
          // il cavo di prova si vede quando se ne traccia il percorso (come nel sottotest del proof-state qui sopra)
          selType = 'port'; selId = 'nasd1-1'; highPath.clear(); trace('nasd1-1'); renderNow(); renderCables(); await raf(); await raf();
          const p = document.querySelector('#cable-overlay path.cable[data-link-id="l81"]') || document.querySelector('#rack-cable-overlay path.cable[data-link-id="l81"]');
          if (!p) return null;
          const cs = getComputedStyle(p);
          return { cls: p.getAttribute('class'), dash: cs.strokeDasharray, op: cs.opacity };
        };
        const out = {};
        Object.assign(L(), { autoLinked: false }); delete L().protocol; delete L().confidence;
        reset(); out.sano = await shot();
        reset(); portOf(L().dst).downStreak = 3; portOf(L().dst).operUp = false; out.giu = await shot();
        reset(); portOf(L().src).downStreak = 3; portOf(L().src).operUp = false; out.giuSrc = await shot();
        reset(); portOf(L().dst).downStreak = 1; out.blip = await shot();
        reset(); portOf(L().dst).downStreak = 9; portOf(L().dst).adminDown = true; out.spenta = await shot();
        // un cavo DEDOTTO con la porta giù: non e' il nostro caso (e' gia' fantasma/derivato), niente doppio segno
        reset(); Object.assign(L(), { autoLinked: true, protocol: 'MAC', confidence: 0.85 }); portOf(L().dst).downStreak = 3; portOf(L().dst).operUp = false; out.dedotto = await shot();
        // il LED: stessa faccia di una porta vuota, senza alone
        // l'opacità si misura su un cavo NON evidenziato (l'evidenziato torna pieno, di proposito): un campione nello stesso overlay
        const ov = document.querySelector('#cable-overlay') || document.querySelector('#rack-cable-overlay');
        const camp = document.createElementNS('http://www.w3.org/2000/svg', 'path'); camp.setAttribute('class', 'cable cable-nolink'); camp.setAttribute('d', 'M 0 0 L 10 10'); ov.appendChild(camp);
        const ccs = getComputedStyle(camp); out.campione = { dash: ccs.strokeDasharray, op: ccs.opacity }; camp.remove();
        const mk = (c) => { const d = document.createElement('div'); d.className = c; document.body.appendChild(d); const cs = getComputedStyle(d); const o = { bg: cs.backgroundColor, sh: cs.boxShadow }; d.remove(); return o; };
        out.ledVuoto = mk('port-led'); out.ledNoLink = mk('port-led no-link'); out.ledAttivo = mk('port-led active');
        return out;
      }, CABLE_RENDER_FIXTURE);
      const has = (o, s) => !!o && (o.cls || '').split(/\s+/).indexOf(s) >= 0;
      assert.ok(r.sano && !has(r.sano, 'cable-nolink'), `senza misure il cavo è pieno (era: ${r.sano && r.sano.cls})`);
      for (const k of ['giu', 'giuSrc']) {
        assert.ok(has(r[k], 'cable-nolink'), `${k}: porta senza link da 3 verifiche → cavo cable-nolink (era: ${r[k] && r[k].cls})`);
        assert.notEqual(r[k].dash, 'none', `${k}: il cavo è tratteggiato`);
      }
      assert.notEqual(r.campione.dash, 'none', 'la regola CSS tratteggia il cavo');
      assert.ok(+r.campione.op < 1 && +r.campione.op > 0.3, `sbiadito ma leggibile (opacità ${r.campione.op})`);
      assert.ok(!has(r.blip, 'cable-nolink'), 'un blip sotto soglia non è un fatto: il cavo resta pieno');
      assert.ok(!has(r.spenta, 'cable-nolink'), '«spenta a mano» è un\'altra cosa: batte «senza link», niente segno');
      assert.ok(!has(r.dedotto, 'cable-nolink'), 'un cavo DEDOTTO ha già il suo linguaggio (derivato/fantasma): niente doppio segno');
      assert.equal(r.ledNoLink.bg, r.ledVuoto.bg, 'il LED senza link ha lo stesso grigio di una porta vuota');
      assert.notEqual(r.ledNoLink.bg, r.ledAttivo.bg, 'e non è il verde del documento');
      assert.ok(/none/.test(r.ledNoLink.sh), `nessun alone sul LED senza link (era: ${r.ledNoLink.sh})`);
    });

    await t.test('instradamento cavi: validMidTypes/canRouteThrough applicano la gerarchia TIA-568', async () => {
      const r = await page.evaluate(() => ({
        wpSwitch: validMidTypes('wallport', 'switch'),
        pcThroughPp: canRouteThrough('pc', 'patchpanel', 'switch'),
        pcThroughPc: canRouteThrough('pc', 'pc', 'switch'),
      }));
      assert.deepEqual(r.wpSwitch, ['patchpanel'], 'tra wallport e switch passa solo il patch panel');
      assert.equal(r.pcThroughPp, true, 'pc→patchpanel→switch instradabile');
      assert.equal(r.pcThroughPc, false, 'pc→pc→switch NON instradabile');
    });

    await t.test('propagazione VLAN: AP serve un SSID/VLAN, il client wireless la eredita', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push(
          { id: 'ap', type: 'ap', name: 'AP', x: 0, y: 0, ports: 1, radios: [{ band: '5', ssids: [{ id: 'g', ssid: 'Guest', vlan: 20 }] }] },
          { id: 'cl', type: 'pc', name: 'CL', x: 9, y: 9, ports: 1, radios: [{}] });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const wl = _createLinkRecord('ap-radio', 'cl-radio'); wl.wireless = true;
        state.links.push(wl); if (typeof _invalidateIdx === 'function') _invalidateIdx();
        _assignWirelessBss(wl); // 1 solo SSID → bss assegnato in automatico
        propagateVlans();
        return { bss: wl.bss, clientVlan: _effPortVlan('cl-radio') };
      });
      assert.equal(r.bss, 'g', 'associazione automatica al BSS unico');
      assert.equal(r.clientVlan, 20, 'il client eredita la VLAN del BSS servito dall’AP');
    });

    await t.test('wireless: ri-associare il client a un altro BSS ne cambia la VLAN', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push(
          { id: 'ap2', type: 'ap', name: 'AP2', x: 0, y: 0, ports: 1, radios: [{ ssids: [{ id: 'a', ssid: 'A', vlan: 30 }, { id: 'b', ssid: 'B', vlan: 40 }] }] },
          { id: 'c2', type: 'pc', name: 'C2', x: 9, y: 9, ports: 1, radios: [{}] });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const l2 = _createLinkRecord('ap2-radio', 'c2-radio'); l2.wireless = true;
        state.links.push(l2); if (typeof _invalidateIdx === 'function') _invalidateIdx();
        _assignWirelessBss(l2); // 2 SSID → nessuna assegnazione automatica
        _pickBss(l2.id, 'a'); propagateVlans();
        const vA = _effPortVlan('c2-radio');
        _pickBss(l2.id, 'b'); propagateVlans();
        const vB = _effPortVlan('c2-radio');
        return { vA, vB };
      });
      assert.equal(r.vA, 30, 'BSS A → VLAN 30');
      assert.equal(r.vB, 40, 'cambiando BSS a B → VLAN 40');
    });

    // GUARDIA (2.6.2): il filtro VLAN deve matchare le VLAN che il cavo REALMENTE
    // porta (`_getLinkTrunk().vlans`, DERIVATO incluso), non solo il campo grezzo
    // `l.trunkVlans` / la sola nativa. Regressione storica: un trunk derivato (voce
    // VoIP, VLAN-per-SSID) spariva dal filtro pur essendo colorato/mostrato giusto —
    // divergenza motore↔renderer. Fixture: uplink AP→switch che porta la VLAN 20
    // dell'SSID SENZA `trunkVlans` manuale.
    await t.test('filtro VLAN: un cavo su TRUNK DERIVATO (VLAN-per-SSID) matcha il filtro, non solo il campo grezzo', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push(
          { id: 'sw', type: 'switch', name: 'SW', x: 0, y: 0, ports: 8 },
          { id: 'ap', type: 'ap', name: 'AP', x: 5, y: 5, ports: 1, radios: [{ band: '5', ssids: [{ id: 'g', ssid: 'Guest', vlan: 20 }] }] });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const up = _createLinkRecord('sw-1', 'ap-1');   // uplink CABLATO AP→switch
        state.links.push(up); if (typeof _invalidateIdx === 'function') _invalidateIdx();
        propagateVlans();
        const derivedVlans = _getLinkTrunk(up).vlans;
        const rawTrunk = String(up.trunkVlans || '');
        setVlanFilter(20);  const match20  = _linkMatchesVlanFilter(up);
        setVlanFilter(777); const match777 = _linkMatchesVlanFilter(up);
        setVlanFilter(null);
        return { derivedVlans, rawTrunk, match20, match777 };
      });
      // Il DERIVATO porta la 20 (SSID) MA il campo grezzo è vuoto: è proprio il caso
      // che il filtro storico mancava (guardava solo il grezzo / la nativa).
      assert.ok(r.derivedVlans.includes(20), 'il trunk DERIVATO del cavo porta la VLAN 20 (SSID): ' + JSON.stringify(r.derivedVlans));
      assert.equal(r.rawTrunk, '', 'il campo grezzo l.trunkVlans è VUOTO → trunk derivato, non manuale');
      assert.equal(r.match20, true, 'il filtro VLAN 20 MATCHA il cavo (via _getLinkTrunk, non il grezzo)');
      assert.equal(r.match777, false, 'nessun over-match: una VLAN non portata non matcha');
    });

    await t.test('app-wifi migrato: gestore radio + pannello SSID + report coerenza VLAN nel browser reale', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push(
          { id: 'apw', type: 'ap', name: 'AP-W', x: 0, y: 0, ports: 1, radios: [{ band: '5', channel: 44, ssids: [{ id: 's1', ssid: 'Corp', vlan: 20, security: 'wpa3-personal' }] }] },
          { id: 'clw', type: 'pc', name: 'CL-W', x: 9, y: 9, ports: 1, radios: [{}] });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const wl = _createLinkRecord('apw-radio', 'clw-radio'); wl.wireless = true;
        state.links.push(wl); if (typeof _invalidateIdx === 'function') _invalidateIdx();
        _assignWirelessBss(wl); // 1 SSID → bss assegnato in automatico

        // Gestore interfacce radio dell'AP (HTML builder esposto dal bundle).
        const ifaces = _radioIfacesHtml(state.nodes[0]);

        // Pannello della singola radio dell'AP, renderizzato in un elemento reale.
        const panel = document.createElement('div');
        selType = 'port'; selId = 'apw-radio';
        _renderRadioProps(panel, 'apw-radio');
        const radioPanelHtml = panel.innerHTML;

        // Aggiunta SSID + rinomina via i setter esposti (mutano stato + ri-render).
        const bid = addBss('apw', 0, 30);
        updateBssCfg('apw', 0, bid, 'ssid', 'Guest');
        const ssN = (apSsidList(state.nodes[0]) || []).length;

        // Pannello associazione: eredita il Wi-Fi dell'AP servente.
        const assoc = _wifiAssocHtml(wl);

        // Il report «Coerenza VLAN wireless» è ASSORBITO nella Panoramica (lente ⑤,
        // verdetto pieno nel motore lib/overview.js) — l'overlay standalone è ritirato.

        // cleanup: niente selezione residua per i test successivi.
        selType = null; selId = null;
        const bm = document.getElementById('bss-menu-overlay'); if (bm) bm.remove();

        return {
          bss: wl.bss,
          ifacesHasInput: ifaces.indexOf('data-change="radio-count"') >= 0,   // ASSE B: ex setNodeRadioCount inline
          radioPanelHasSsid: radioPanelHtml.indexOf('Corp') >= 0,
          radioPanelHasAddBtn: /data-act="radio-add-bss"/.test(radioPanelHtml),   // ASSE B: ex addBss( inline
          ssN, bidOk: !!bid,
          assocInherits: assoc.indexOf('Corp') >= 0,
        };
      });
      assert.equal(r.bss, 's1', 'associazione automatica al BSS unico (s1)');
      assert.ok(r.bidOk, 'addBss ritorna un id BSS');
      assert.ok(r.ifacesHasInput, 'il gestore radio espone il setter conteggio (setNodeRadioCount)');
      assert.ok(r.radioPanelHasSsid, 'il pannello radio dell’AP mostra l’SSID Corp');
      assert.ok(r.radioPanelHasAddBtn, 'il pannello radio offre "Aggiungi SSID" (addBss)');
      assert.equal(r.ssN, 2, 'addBss aggiunge un secondo SSID (Corp + Guest)');
      assert.ok(r.assocInherits, 'il pannello associazione eredita l’SSID Corp dall’AP');
    });

    await t.test('app-properties-floor migrato: pannello contesto progetto + reti cross-boundary (_prefixOpen)', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.vlanColors['10'] = '#00d4ff';
        state.vlanNames = state.vlanNames || {}; state.vlanNames['10'] = 'Uffici';
        state.ipam = { vlans: {}, prefixes: [{ cidr: '192.168.10.0/24', vlan: 10 }] };
        _prefixOpen.clear();
        const panel = document.createElement('div');
        _renderFloorProps(panel);
        const closed = panel.innerHTML;
        // cross-boundary: un writer classic mette la rete fra quelle col dettaglio
        // aperto (Set var-ificato su window); il modulo bundle deve leggerla via
        // win._prefixOpen. È lo stesso fatto che verificava _vlanIpamOpen prima che
        // il cassetto IPAM della card VLAN sparisse — cambia il soggetto, non il giunto.
        _prefixOpen.add('192.168.10.0/24');
        _renderFloorProps(panel);
        const opened = panel.innerHTML;
        _prefixOpen.clear();
        // Il monitoraggio vive nel popover "Automazioni" in header; le REGOLE del progetto (rinnovo IP…) sono
        // tornate nel pannello del progetto, in una sezione loro.
        state.autoPoll = { enabled: true, interval: 10 };
        state.autoIpRenew = true;
        renderAutomationMenu();
        const pop = (document.getElementById('automation-dropdown') || {}).innerHTML || '';
        return {
          hasHeader: closed.indexOf('Contesto progetto') >= 0,
          monitorMovedOut: closed.indexOf('Verifica live') < 0,
          hasColors: closed.indexOf('Colori workspace') >= 0,
          hasVlan10Card: closed.indexOf('VLAN 10') >= 0,
          ipamClosed: closed.indexOf('net-detail') < 0,
          ipamOpenedReflectsSet: opened.indexOf('net-detail') >= 0,
          popHasMonitor: pop.indexOf('Verifica live') >= 0,
          popHasIpRenew: pop.indexOf('Rinnovo automatico IP') >= 0,
          panelHasIpRenew: closed.indexOf('Rinnovo automatico IP') >= 0,
        };
      });
      assert.ok(r.hasHeader, 'header "Contesto progetto"');
      assert.ok(r.monitorMovedOut, 'Monitoraggio NON è nel Contesto progetto (vive nel popover Automazioni)');
      assert.ok(r.hasColors, 'sezione Colori workspace');
      assert.ok(r.hasVlan10Card, 'card VLAN 10 presente');
      assert.ok(r.ipamClosed, 'nessun dettaglio aperto di default');
      assert.ok(r.ipamOpenedReflectsSet, 'il modulo legge win._prefixOpen: aprendo la rete compare il suo dettaglio (cross-boundary)');
      assert.ok(r.popHasMonitor, 'popover Automazioni: scheda Verifica live');
      assert.equal(r.popHasIpRenew, false, 'il popover Automazioni non ha piu\' le regole del progetto');
      assert.ok(r.panelHasIpRenew, 'il pannello del progetto ha il Rinnovo automatico IP (sezione Regole del progetto)');
    });

    await t.test('IPAM × DHCP: l\'occupazione sta nella riga della rete (lib/ipam.js, opzione A), coi lease contati', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.vlanColors['20'] = '#00d4ff';
        state.vlanNames = state.vlanNames || {}; state.vlanNames['20'] = 'Uffici';
        state.ipam = state.ipam || { vlans: {} };
        state.ipam.vlans['20'] = { subnet: '192.168.20.0/24', gateway: '192.168.20.1' };
        _migrateState(state);   // formato 1 -> 2: la subnet diventa un prefisso, come al caricamento
        state.nodes.push({ id: 'pc20', type: 'pc', name: 'PC-20', x: 10, y: 10, ports: 1, ip: '192.168.20.10' });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        // Lease: .10 = già documentato · .45 = solo-DHCP (non documentato) · .99 = SCADUTO
        // (deve essere ignorato da isLeaseStale). → usati = gateway(.1)+nodo(.10)+soloDHCP(.45) = 3.
        window._dhcpLeases = [
          { mac: 'AA:BB:CC:00:00:10', ip: '192.168.20.10', hostname: 'pc-20' },
          { mac: 'AA:BB:CC:00:00:45', ip: '192.168.20.45', hostname: 'tv-sala' },
          { mac: 'AA:BB:CC:00:00:99', ip: '192.168.20.99', state: 'expired' },
        ];
        const panel = document.createElement('div');
        _prefixOpen.add('192.168.20.0/24');
        _renderFloorProps(panel);
        const withLeases = panel.innerHTML;
        // Manual-first: senza lease la riga conta i soli documentati e l'invito ad adottare sparisce.
        window._dhcpLeases = null;
        _renderFloorProps(panel);
        const noLeases = panel.innerHTML;
        // La riga del gateway: etichetta e chip nello stesso contenitore.
        const gwRow = panel.querySelector('.net-detail .net-gw-row');
        _prefixOpen.clear();
        return {
          rowOcc: withLeases.indexOf('>3/254<') >= 0,
          noBlock: withLeases.indexOf('vlan-ipam-occ"') < 0 && withLeases.indexOf('vlan-ipam-occ-bar') < 0,
          adoptShown: withLeases.indexOf('vlan-ipam-occ-adopt') >= 0,
          noLeaseRow: noLeases.indexOf('>2/254<') >= 0,
          noLeaseNoAdopt: noLeases.indexOf('vlan-ipam-occ-adopt') < 0,
          gwOneRow: !!(gwRow && gwRow.querySelector(':scope > label') && gwRow.querySelector(':scope > .net-chip')),
        };
      });
      assert.ok(r.rowOcc, 'occupazione = 3/254 nella riga (gateway + nodo + 1 solo-DHCP; lease scaduto ignorato da isLeaseStale)');
      assert.ok(r.noBlock, 'il dettaglio non ripete il riquadro Occupazione');
      assert.ok(r.adoptShown, 'l\'invito ad adottare i non documentati resta nel dettaglio');
      assert.ok(r.noLeaseRow, 'manual-first: senza lease la riga conta i soli documentati (2/254)');
      assert.ok(r.noLeaseNoAdopt, 'manual-first: senza lease niente invito ad adottare');
      assert.ok(r.gwOneRow, 'gateway: etichetta e valore sulla stessa riga');
    });

    await t.test('IPAM × DHCP — Adotta dalla card: i "solo DHCP" diventano device documentati (no Verifica)', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.vlanColors['20'] = '#00d4ff';
        state.vlanNames = state.vlanNames || {}; state.vlanNames['20'] = 'Uffici';
        state.ipam = state.ipam || { vlans: {} };
        state.ipam.vlans['20'] = { subnet: '192.168.20.0/24', gateway: '192.168.20.1' };
        _migrateState(state);   // formato 1 -> 2: la subnet diventa un prefisso, come al caricamento
        state.nodes.push({ id: 'pc20', type: 'pc', name: 'PC-20', x: 10, y: 10, ports: 1, mac: 'AA:BB:CC:00:00:10', ip: '192.168.20.10' });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        window._dhcpLeases = [
          { mac: 'AA:BB:CC:00:00:10', ip: '192.168.20.10', hostname: 'pc-20' },   // già documentato (MAC+IP)
          { mac: 'AA:BB:CC:00:00:45', ip: '192.168.20.45', hostname: 'tv-sala' }, // solo-DHCP → adottabile
          { mac: 'AA:BB:CC:00:00:99', ip: '192.168.20.99', state: 'expired' },    // scaduto → ignorato
        ];
        window._driftReport = null;   // nessuna Verifica: l'adozione da lease deve funzionare lo stesso

        // 1) la card aperta mostra il badge "Adotta" coi non documentati
        const panel = document.createElement('div');
        _prefixOpen.add('192.168.20.0/24'); _renderFloorProps(panel);
        const badge = panel.innerHTML;
        _prefixOpen.clear();

        // 2) apri il modal seeded DIRETTAMENTE dai lease (senza Drift report)
        openAdoptFromPrefix(prefixKey('192.168.20.0/24'));
        const tb = document.getElementById('adopt-tbody').innerHTML;
        const rowCount = document.querySelectorAll('#adopt-tbody tr').length;

        // 3) SPUNTA il candidato: il modale non arriva più pre-selezionato (ADR
        // manual-first, «mai pre-selezionare un osservato»). L'adozione è un gesto,
        // e il test lo esegue come lo eseguirebbe una persona.
        const chkPrima = [...document.querySelectorAll('#adopt-tbody .adopt-chk')].filter(c => c.checked).length;
        const senzaSpunta = state.nodes.length;
        document.querySelector('#adopt-overlay [data-act="adopt-apply"]').click();
        const dopoSenzaSpunta = state.nodes.length;   // deve NON aver adottato nulla
        document.querySelectorAll('#adopt-tbody .adopt-chk').forEach(c => { c.checked = true; });

        // 4) adotta (flusso completo) — ASSE B: via CLICK REALE delegato sul bottone Applica
        selType = null; selId = null;   // contesto floor per il renderProps post-adozione
        const before = state.nodes.length;
        document.querySelector('#adopt-overlay [data-act="adopt-apply"]').click();
        const after = state.nodes.length;
        const adopted = state.nodes.find(n => n.ip === '192.168.20.45') || {};

        // 4) ri-render: il device è ora documentato → l'ambra "solo DHCP" e il badge spariscono
        const panel2 = document.createElement('div');
        _prefixOpen.add('192.168.20.0/24'); _renderFloorProps(panel2);
        const afterHtml = panel2.innerHTML;
        _prefixOpen.clear();
        window._dhcpLeases = null;
        const ov = document.getElementById('adopt-overlay'); if (ov) ov.style.display = 'none';

        return {
          badgeShown: badge.indexOf('vlan-ipam-occ-adopt') >= 0 && badge.indexOf('data-act="adopt-from-leases" data-key="192.168.20.0/24"') >= 0,
          modalHas45: tb.indexOf('AA:BB:CC:00:00:45') >= 0,
          modalNotDoc: tb.indexOf('AA:BB:CC:00:00:10') < 0,
          modalNotExpired: tb.indexOf('AA:BB:CC:00:00:99') < 0,
          rowCount,
          chkPrima,                                  // 0 = nessun candidato pre-spuntato
          deltaSenzaSpunta: dopoSenzaSpunta - senzaSpunta,   // 0 = «Applica» senza spunte non adotta
          delta: after - before,
          adoptedIp: adopted.ip || '',
          adoptedName: adopted.name || '',
          adoptedMac: adopted.mac || '',
          amberGone: afterHtml.indexOf('vlan-ipam-occ-adopt') < 0 && afterHtml.indexOf('solo DHCP') < 0,
        };
      });
      assert.ok(r.badgeShown, 'la card IPAM aperta mostra il badge "Adotta" coi non documentati');
      assert.ok(r.modalHas45, 'il modal Adotta-da-lease mostra il MAC del lease solo-DHCP (.45)');
      assert.ok(r.modalNotDoc, 'il modal NON ripropone il lease già documentato (.10)');
      assert.ok(r.modalNotExpired, 'il modal NON mostra il lease scaduto (.99, isLeaseStale)');
      assert.equal(r.rowCount, 1, 'un solo candidato (il .45)');
      assert.equal(r.chkPrima, 0, 'nessun osservato PRE-SPUNTATO: l\'adozione è un gesto, non il default');
      assert.equal(r.deltaSenzaSpunta, 0, '«Applica» senza spunte non aggiunge nulla al documento');
      assert.equal(r.delta, 1, 'adoptApply crea 1 nodo');
      assert.equal(r.adoptedIp, '192.168.20.45', 'il device adottato nasce con l\'IP del lease');
      assert.equal(r.adoptedName, 'tv-sala', 'il device adottato prende il nome dal lease (hostname)');
      assert.equal(r.adoptedMac, 'AA:BB:CC:00:00:45', 'MAC del device adottato normalizzato');
      assert.ok(r.amberGone, 'adozione → device documentato → sparisce l\'ambra "solo DHCP" e il badge (loop chiuso)');
    });

    await t.test('VLAN di management: toggle persistente + i lease lì si adottano come infra (non endpoint)', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        selType = null; selId = null;
        state.vlanColors['20'] = '#00d4ff';
        state.vlanNames = state.vlanNames || {}; state.vlanNames['20'] = 'Mgmt';
        state.ipam = state.ipam || { vlans: {} };
        state.ipam.vlans['20'] = { subnet: '192.168.20.0/24', gateway: '192.168.20.1' };
        _migrateState(state);   // formato 1 -> 2: la subnet diventa un prefisso, come al caricamento
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        window._dhcpLeases = [{ mac: 'AA:BB:CC:00:00:45', ip: '192.168.20.45', hostname: 'sw-access' }];

        const wasEmpty = !(state.mgmtVlans || []).length;
        toggleMgmtVlan(20);
        const markedOn = (state.mgmtVlans || []).map(Number).includes(20);

        // la card VLAN mostra il pulsante management
        const panel = document.createElement('div');
        _prefixOpen.add('192.168.20.0/24'); _renderFloorProps(panel); _prefixOpen.clear();
        const cardHasMgmtBtn = panel.innerHTML.indexOf('data-act="vlan-mgmt-toggle" data-vid="20"') >= 0;

        // adozione dalla card: su VLAN di management il candidato è INFRA → typeDefault 'switch', non 'pc'
        openAdoptFromPrefix(prefixKey('192.168.20.0/24'));
        const tb = document.getElementById('adopt-tbody').innerHTML;
        // Contratto (B): su VLAN di management il candidato è INFRA (riga non
        // is-endpoint → in rack, non nascosto come BYOD). Il tipo di default poi
        // lo guida l'OUI come sempre — fuori scope qui.
        const rowIsInfra = tb.indexOf('AA:BB:CC:00:00:45') >= 0 && tb.indexOf('is-endpoint') < 0;
        const ov = document.getElementById('adopt-overlay'); if (ov) ov.style.display = 'none';

        toggleMgmtVlan(20);   // idempotenza: ri-clic toglie
        const markedOff = (state.mgmtVlans || []).map(Number).includes(20);
        window._dhcpLeases = null;
        return { wasEmpty, markedOn, cardHasMgmtBtn, rowIsInfra, markedOff };
      });
      assert.ok(r.wasEmpty, 'mgmtVlans parte vuoto');
      assert.ok(r.markedOn, 'toggleMgmtVlan marca la VLAN come management (persistito in state)');
      assert.ok(r.cardHasMgmtBtn, 'la card VLAN mostra il pulsante "VLAN di management"');
      assert.ok(r.rowIsInfra, 'su VLAN di management il candidato è classificato INFRA (riga non is-endpoint), non BYOD');
      assert.ok(!r.markedOff, 'toggleMgmtVlan è idempotente (ri-clic rimuove)');
    });

    await t.test('app-properties-port migrato: pannello switchport + delega a _renderRadioProps nel browser reale', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push(
          { id: 'sw', type: 'switch', name: 'SW1', x: 0, y: 0, ports: 4 },
          { id: 'apx', type: 'ap', name: 'APx', x: 9, y: 9, ports: 1, radios: [{ band: '5', ssids: [{ id: 'r1', ssid: 'Net', vlan: 20 }] }] });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();

        // Switchport ATTIVO: Port ID + setter stato/desc + bottoni modalità Access/Trunk.
        const panel = document.createElement('div');
        selType = 'port'; selId = 'sw-1';
        _renderPortProps(panel);
        const swHtml = panel.innerHTML;

        // pid radio → _renderPortProps deve DELEGARE a win._renderRadioProps (app-wifi
        // già nel bundle): prova della chiamata cross-modulo via window.
        selType = 'port'; selId = 'apx-radio';
        _renderPortProps(panel);
        const radioHtml = panel.innerHTML;

        selType = null; selId = null;
        return {
          swHasPortId: swHtml.indexOf('Port ID') >= 0,
          swHasField: swHtml.indexOf('data-change="port-field"') >= 0,
          swHasMode: swHtml.indexOf('data-act="port-mode"') >= 0,
          radioDelegated: radioHtml.indexOf('Net') >= 0 || /data-act="radio-add-bss"/.test(radioHtml),   // ASSE B: ex addBss( inline
        };
      });
      assert.ok(r.swHasPortId, 'switchport: mostra Port ID');
      assert.ok(r.swHasField, 'switchport: setter stato/descrizione (setPortField)');
      assert.ok(r.swHasMode, 'switchport attivo: bottoni modalità Access/Trunk (setPortMode)');
      assert.ok(r.radioDelegated, 'pid radio: _renderPortProps delega a _renderRadioProps (app-wifi)');
    });

    await t.test('Porta: «Lettura dal vivo» — traffico, errori e stato letti al clic, ambra solo se un errore SALE, mai salvata', async () => {
      // Il server di prova non ha uno switch vero dietro: la risposta di /api/poll-port si recita (page.route), con la
      // forma che il driver consegna (due letture, colonna non pubblicata = null). Si prova il PANNELLO: cosa chiede,
      // cosa disegna, quando NON legge, e che non lasci niente nel documento.
      const letture = [];
      let risposta = null;
      await page.route('**/api/poll-port', async (route) => {
        letture.push(JSON.parse(route.request().postData() || '{}'));
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify(risposta) });
      });
      const campione = (upCs, v) => ({ upCs, at: upCs * 10, v });
      const sana = { oper: 1, admin: 1, lastChange: 2000, mtu: 1500, speed: 1000000000, highSpeed: 1000, duplex: 3,
        hcInOctets: 6926135670, hcOutOctets: 677016500224, hcInUcast: 18000000, hcInMulti: 100000, hcInBcast: 20000,
        hcOutUcast: 739000000, hcOutMulti: 600000, hcOutBcast: 75000, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0,
        inUnknown: 0, fcs: 0, align: 0, symbol: 0, tooLong: 0, macRx: 0, macTx: 0, late: 0, excessive: 0, carrier: 0,
        single: 0, multiple: 0, deferred: 0, pauseIn: 0, pauseOut: 0 };
      const scena = (con) => page.evaluate((snmp) => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'sw', type: 'switch', name: 'SW1', x: 0, y: 0, ports: 4,
          integration: snmp ? { driver: 'snmp-v2c', host: '10.9.9.9', community: 'segreta', port: 161, timeout: 3 } : undefined });
        state.nodes.push({ id: 'pc', type: 'pc', name: 'PC1', x: 9, y: 9, ports: 1 });
        state.ports['sw-1'] = { ifName: 'Gi0/1' };
        state.ports['sw-2'] = {};                                   // porta mai sincronizzata: nessun ifName
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        _currentUser = null;
        _clearDirty();
      }, con);
      const apri = (pid) => page.evaluate((p) => { selType = 'port'; selId = p; renderProps(); document.querySelector('#props-panel .ptile[data-area="port-live"]')?.click(); }, pid);   // la scheda sta nel suo riquadro
      const card = () => page.evaluate(() => {
        const d = document.querySelector('details[data-section="port-live"]');
        if (!d) return null;
        return { open: d.open, testo: d.innerText, warn: Array.from(d.querySelectorAll('.pl-item.warn')).map(e => e.innerText),
                 gruppi: Array.from(d.querySelectorAll('.pl-gt')).map(e => e.textContent.trim().toLowerCase()), img: d.querySelectorAll('img').length };
      });
      // Il pannello Proprieta' non e' per forza la scheda in primo piano (qui c'e' il Rack): il clic va all'elemento, la delega lo vede lo stesso.
      const aggiorna = () => page.evaluate(() => document.querySelector('[data-act="port-live-refresh"]').click());
      const attendi = (re) => page.waitForFunction((src) => { const d = document.querySelector('details[data-section="port-live"]'); return !!d && new RegExp(src, 'i').test(d.innerText); }, re.source, { timeout: 8000 });
      try {
        // 1) Porta con ifName su un apparato SNMP: la card c'e', e' APERTA, e legge da sola con le credenziali del nodo.
        await scena(true);
        risposta = { ok: true, found: true, ifIndex: 1, ifName: 'Gi0/1', via: 'ifName', gapMs: 3000, samples: [
          campione(1000000, { ...sana, outDiscards: 11 }),
          campione(1000304, { ...sana, outDiscards: 14, hcInOctets: 6926135670 + 145000, hcOutOctets: 677016500224 + 2520000 })] };
        await apri('sw-1');
        await attendi(/Traffico/);
        let c = await card();
        assert.ok(c.open, 'la fisarmonica e\' aperta di default');
        assert.deepEqual(c.gruppi, ['traffico', 'errori', 'stato']);
        // L'ORDINE del pannello porta, dall'alto: «Aggiungi a LAG» · il blocco descrizione · la fisarmonica VLAN · la lettura dal vivo.
        const ordine = await page.evaluate(() => {
          const p = document.getElementById('props-panel');
          const tutti = Array.from(p.querySelectorAll('*'));
          const pos = (sel) => { const e = p.querySelector(sel); return e ? tutti.indexOf(e) : -1; };
          const vlan = p.querySelector('details[data-section="port-vlan"]');
          return { lag: pos('[data-act="port-lag-add"]'), desc: pos('[data-pfield="desc"]'), vlan: pos('details[data-section="port-vlan"]'),
                   live: pos('details[data-section="port-live"]'), vlanAperta: !!(vlan && vlan.open), vlanTit: vlan ? vlan.querySelector('summary').innerText.trim() : '' };
        });
        assert.ok(ordine.lag > 0 && ordine.lag < ordine.desc, 'prima «Aggiungi a LAG», poi la descrizione: ' + JSON.stringify(ordine));
        assert.ok(ordine.desc < ordine.vlan, 'poi la fisarmonica VLAN: ' + JSON.stringify(ordine));
        assert.ok(ordine.vlan < ordine.live, 'e per ultima la lettura dal vivo: ' + JSON.stringify(ordine));
        assert.deepEqual(await page.$$eval('#props-panel .ptile', (els) => els.map((e) => e.dataset.area)), ['port', 'port-vlan', 'port-live'], 'e i riquadri stanno nello stesso ordine');
        assert.match(ordine.vlanTit, /^VLAN/, 'il titolo dice VLAN');
        assert.match(c.testo, /↓\s*[\d,.]+\s*kbit\/s/, 'velocita\' in ingresso dalla differenza fra le due letture');
        assert.match(c.testo, /↑\s*[\d,.]+\s*Mbit\/s/, 'velocita\' in uscita');
        assert.match(c.testo, /1 Gbit\/s/, 'velocita\' del link');
        assert.match(c.testo, /full duplex/);
        assert.equal(letture.length, 1, 'una sola richiesta per il clic');
        assert.equal(letture[0].ifName, 'Gi0/1', 'chiede la porta per NOME');
        assert.equal(letture[0].host, '10.9.9.9');
        assert.equal(letture[0].community, 'segreta', 'le credenziali sono quelle del nodo');
        assert.equal(letture[0].gapMs, 3000);
        // l'ambra: gli scarti in uscita sono SALITI (11 → 14) fra le due letture
        assert.equal(c.warn.length, 1, 'un solo riquadro ambra: ' + JSON.stringify(c.warn));
        assert.match(c.warn[0], /Scarti/);
        assert.match(c.warn[0], /\+3 in 3 s/, 'quanto e\' salito e in quanto tempo');

        // 2) Non e' un monitor: ridisegnare il pannello con una lettura recente NON ne lancia un'altra.
        await page.evaluate(() => renderProps());
        await page.waitForTimeout(600);
        assert.equal(letture.length, 1, 'una lettura di meno di 15 s non si ripete da sola');
        // ...ma «Aggiorna» la rifa' subito
        await aggiorna();
        await page.waitForFunction(() => document.querySelector('details[data-section="port-live"] .pl-when')?.textContent.trim().length > 0, null, { timeout: 8000 });
        await page.waitForTimeout(300);
        assert.equal(letture.length, 2, '«Aggiorna» rilegge');

        // 3) Nessun errore nuovo: i valori restano, l'ambra NO. Rete sana = una riga, non 20 zeri.
        risposta = { ok: true, found: true, ifIndex: 1, ifName: 'Gi0/1', via: 'ifName', gapMs: 3000, samples: [
          campione(1000000, sana), campione(1000300, sana)] };
        await aggiorna();
        await attendi(/Nessun errore né scarto/);
        c = await card();
        assert.deepEqual(c.warn, [], 'nessun errore salito = nessuna ambra');

        // 4) Scarti vecchi ma fermi: si VEDONO (11), non fanno ambra.
        risposta = { ok: true, found: true, ifIndex: 1, ifName: 'Gi0/1', via: 'ifName', gapMs: 3000, samples: [
          campione(1000000, { ...sana, outDiscards: 11 }), campione(1000300, { ...sana, outDiscards: 11 })] };
        await aggiorna();
        await attendi(/0 \/ 11/);
        c = await card();
        assert.deepEqual(c.warn, [], 'scarti vecchi e fermi: visibili, non ambra');

        // 5) Una porta MAI sincronizzata (nessun ifName): niente richiesta, e lo dice invece di fingere uno zero.
        const prima = letture.length;
        await apri('sw-2');
        await page.waitForTimeout(700);
        c = await card();
        assert.match(c.testo, /Sync/, 'dice cosa fare');
        assert.equal(letture.length, prima, 'senza ifName non si interroga nessuno');

        // 6) Apparato senza SNMP: la card non c'e' proprio.
        await scena(false);
        await apri('sw-1');
        assert.equal(await card(), null, 'un apparato senza SNMP non ha la card');

        // 7) La porta non esiste piu' sull'apparato: lo dice col NOME, senza markup attivo (il nome arriva dall'apparato).
        await scena(true);
        await page.evaluate(() => { state.ports['sw-1'].ifName = '<img src=x onerror=window.__pwn=1>'; });
        risposta = { ok: true, found: false, reason: 'not-found' };
        await apri('sw-1');
        await attendi(/non ha un'interfaccia chiamata/);
        c = await card();
        assert.equal(c.img, 0, 'il nome dell\'interfaccia resta testo');
        assert.equal(await page.evaluate(() => window.__pwn), undefined);

        // 8) L'apparato non risponde: l'errore si legge, il resto del pannello resta.
        await scena(true);
        risposta = { ok: false, error: 'Timeout: nessuna risposta SNMP' };
        await apri('sw-1');
        await attendi(/Lettura non riuscita/);
        c = await card();
        assert.match(c.testo, /Timeout/);

        // 9) Un account di SOLA LETTURA non puo' interrogare (le rotte SNMP sono da admin): lo dice e non chiama.
        await scena(true);
        await page.evaluate(() => { _currentUser = { role: 'viewer' }; });
        const prima9 = letture.length;
        await apri('sw-1');
        await page.waitForTimeout(700);
        c = await card();
        assert.match(c.testo, /amministratore/);
        assert.equal(letture.length, prima9, 'un viewer non lancia la lettura');

        // 10) Non resta niente nel DOCUMENTO: nessun campo nuovo, niente da salvare.
        await scena(true);
        risposta = { ok: true, found: true, ifIndex: 1, ifName: 'Gi0/1', via: 'ifName', gapMs: 3000, samples: [campione(1000000, sana), campione(1000300, { ...sana, hcOutOctets: sana.hcOutOctets + 1000000 })] };
        const fotoPrima = await fotoDoc();
        await apri('sw-1');
        await attendi(/Traffico/);
        assert.equal(await fotoDoc(), fotoPrima, 'la lettura dal vivo non scrive nel documento');
        assert.equal((await storia()).daSalvare, false, 'e non sporca il progetto');
      } finally {
        await page.unroute('**/api/poll-port');
        await page.evaluate(() => { _currentUser = null; selType = null; selId = null; });
      }
    });

    await t.test('app-properties-link migrato: pannello cavo + associazione wireless nel browser reale', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push(
          { id: 'sw', type: 'switch', name: 'SW1', x: 0, y: 0, ports: 4 },
          { id: 'pc', type: 'pc', name: 'PC1', x: 5, y: 5, ports: 1 },
          { id: 'ap', type: 'ap', name: 'AP1', x: 9, y: 9, ports: 1, radios: [{ band: '5', ssids: [{ id: 's1', ssid: 'Net', vlan: 20 }] }] },
          { id: 'cl', type: 'pc', name: 'CL1', x: 12, y: 12, ports: 1, radios: [{}] });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const cable = _createLinkRecord('sw-1', 'pc-1'); state.links.push(cable);
        const wl = _createLinkRecord('ap-radio', 'cl-radio'); wl.wireless = true; state.links.push(wl);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        _assignWirelessBss(wl);

        const panel = document.createElement('div');
        // Cavo: header + endpoint Da/A (_cablePortDesc) + modalità + specifiche fisiche.
        selType = 'link'; selId = cable.id;
        _renderLinkProps(panel);
        const cableHtml = panel.innerHTML;

        // Wireless: sezione associazione che eredita il Wi-Fi via win._wifiAssocHtml.
        selType = 'link'; selId = wl.id;
        _renderLinkProps(panel);
        const wlHtml = panel.innerHTML;

        selType = null; selId = null;
        return {
          cableHasMode: /data-act="link-mode"/.test(cableHtml),
          cableHasSrc: cableHtml.indexOf('SW1') >= 0,
          cablePortDescOk: cableHtml.indexOf('PC1') >= 0,
          cableHasSpecs: cableHtml.indexOf('data-change="link-prop"') >= 0,
          wlHasWifi: /fa-wifi/.test(wlHtml),
          wlInheritsSsid: wlHtml.indexOf('Net') >= 0,
        };
      });
      assert.ok(r.cableHasMode, 'cavo: bottoni modalità Access/Trunk (setLinkMode)');
      assert.ok(r.cableHasSrc, 'cavo: endpoint sorgente SW1');
      assert.ok(r.cablePortDescOk, 'cavo: descrittore porta altro capo (PC1) via _cablePortDesc');
      assert.ok(r.cableHasSpecs, 'cavo: sezione specifiche fisiche (setLinkProp)');
      assert.ok(r.wlHasWifi, 'wireless: sezione associazione (icona fa-wifi)');
      assert.ok(r.wlInheritsSsid, 'wireless: eredita l’SSID Net via win._wifiAssocHtml');
    });

    await t.test('app-properties (core) migrato: dispatcher renderProps + builder + stato sezioni nel browser reale', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'sv', type: 'server', name: 'SRV', x: 0, y: 0, ports: 2, ip: '10.0.0.5', mac: 'aa:bb:cc:dd:ee:ff' });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const panel = document.getElementById('props-panel');

        // 1) Dispatch su NODE → _renderNodeProps (ancora classic) via win.*
        selType = 'node'; selId = 'sv'; renderProps();
        const nodeHtml = panel.innerHTML;
        // 2) Dispatch "nessuna selezione" → _renderFloorProps
        selType = null; selId = null; renderProps();
        const floorHtml = panel.innerHTML;
        // 3) Builder condivisi diretti
        const header = _buildPropsHeader('T', 'sub', 'fa-server');
        const net = _buildNetAccessHtml(state.nodes[0], TYPES['server'] || {}, {});
        // 4) Stato sezioni: round-trip (module-private _propsSectionsState)
        setPropsSectionState('network-access', false);
        const closedAfterSet = _propsSectionIsOpen('network-access') === false;
        setPropsSectionState('network-access', true);
        const openAfterSet = _propsSectionIsOpen('network-access') === true;

        // 5) A riquadri l'apertura la decide la vista: le sezioni del pannello NON portano data-toggle (non salvano preferenze). La delega
        //    in cattura (ASSE B, mai ontoggle inline) resta per un <details> che lo porta: la provo su uno aggiunto apposta.
        selType = 'node'; selId = 'sv'; renderProps();
        const sezioni = [...panel.querySelectorAll('details[data-section]')];
        const foundDataToggle = sezioni.length > 0 && sezioni.every((d) => !d.hasAttribute('data-toggle'));
        const noInlineOntoggle = panel.innerHTML.indexOf('ontoggle') < 0;
        const det = document.createElement('details');
        det.dataset.toggle = 'props-section'; det.dataset.section = 'network-access';
        panel.appendChild(det);
        const before = _propsSectionIsOpen('network-access');
        det.open = !before;
        det.dispatchEvent(new Event('toggle'));          // non-bubbling → cattura
        const delegatedToggle = _propsSectionIsOpen('network-access') === !before;
        det.open = before; det.dispatchEvent(new Event('toggle'));   // ripristino
        det.remove();

        selType = null; selId = null;
        return {
          nodeDispatched: nodeHtml.indexOf('SRV') >= 0,
          floorDispatched: floorHtml.indexOf('Contesto progetto') >= 0,
          headerOk: header.indexOf('fa-server') >= 0 && header.indexOf('sub') >= 0,
          netHasIp: net.indexOf('10.0.0.5') >= 0 || /updateN\('ip'/.test(net),
          sectionRoundTrip: closedAfterSet && openAfterSet,
          foundDataToggle, noInlineOntoggle, delegatedToggle,
        };
      });
      assert.ok(r.nodeDispatched, 'renderProps dispatcha al ramo NODE (_renderNodeProps)');
      assert.ok(r.floorDispatched, 'renderProps dispatcha al ramo FLOOR senza selezione');
      assert.ok(r.headerOk, '_buildPropsHeader produce l’header con icona/sottotitolo');
      assert.ok(r.netHasIp, '_buildNetAccessHtml mostra IP/campi di rete');
      assert.ok(r.sectionRoundTrip, 'setPropsSectionState↔_propsSectionIsOpen round-trip (stato module-private)');
      assert.ok(r.foundDataToggle, 'a riquadri le sezioni non salvano la preferenza di apertura');
      assert.ok(r.noInlineOntoggle, 'nessun ontoggle="" inline residuo nel pannello proprietà (ASSE B)');
      assert.ok(r.delegatedToggle, 'un toggle delegato (in cattura) chiama setPropsSectionState e persiste lo stato');
    });

    await t.test('patch panel: la tipologia non dichiarata resta non dichiarata (niente «Cat 6 · U/UTP» inventato)', async () => {
      const r = await page.evaluate(() => {
        // 1) Funzione pura: preview solo sul DICHIARATO.
        const vuoto      = _buildPatchPanelPreview({ type: 'patchpanel' });
        const soloPorte  = _buildPatchPanelPreview({ type: 'patchpanel', ports: 24 });
        const dichiarato = _buildPatchPanelPreview({
          type: 'patchpanel', ports: 24, ppMedia: 'copper', ppCopperCat: 'cat6a', ppCopperShield: 'ftp',
        });
        const fibra = _buildPatchPanelPreview({
          type: 'patchpanel', ports: 12, ppMedia: 'fiber', ppFiberMode: 'mm-om4', ppFiberConnector: 'lc-duplex',
        });

        // 2) Il pannello: le tendine non si aprono gia' su un valore.
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        const rackId = (state.racks[0] && state.racks[0].id) || state.currentRack;
        state.nodes.push({ id: 'pp1', type: 'patchpanel', name: 'PP-1', ports: 24, rackId, rackU: 1, sizeU: 1 });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const panel = document.getElementById('props-panel');
        selType = 'node'; selId = 'pp1'; window._propsExplicit = true;
        renderProps();
        // ASSE B (Blocco 4): le tendine patch-panel scrivono per delegation
        // (data-change="update-n" data-nfield="pp*"), non piu' con onchange inline.
        const selMedia = panel.querySelector('select[data-change="update-n"][data-nfield="ppMedia"]');
        const mediaValue = selMedia ? selMedia.value : '(assente)';
        // Nessun blocco rame/fibra finche' il supporto non e' dichiarato.
        const catShown = !!panel.querySelector('select[data-change="update-n"][data-nfield="ppCopperCat"]');

        window._propsExplicit = false; selType = null; selId = null;
        return { vuoto, soloPorte, dichiarato, fibra, mediaValue, catShown };
      });
      assert.equal(r.vuoto, '', 'pannello senza alcun dato: nessuna preview, come per marca/modello');
      assert.ok(/24p/.test(r.soloPorte) && !/Cat|UTP/.test(r.soloPorte),
        'con le sole porte la preview dice «24p» e NON inventa categoria/schermatura');
      assert.ok(/Cat 6A/.test(r.dichiarato) && /F\/UTP/.test(r.dichiarato) && /24p/.test(r.dichiarato),
        'quando la tipologia e\' dichiarata la preview la mostra per intero');
      assert.ok(/OM4 LC duplex/.test(r.fibra) && /12p/.test(r.fibra), 'ramo fibra: modo + connettore dichiarati');
      assert.equal(r.mediaValue, '', 'la tendina «tipologia» si apre su «non dichiarato», non su Rame');
      assert.equal(r.catShown, false, 'senza supporto dichiarato non si mostra un blocco rame che nessuno ha scelto');
    });

    await t.test('app-properties-node-devices migrato: catena device-spec FLOOR/RACK + _floorAccessVlanRow', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        const pc = { id: 'pcx', type: 'pc', name: 'PC-X', x: 0, y: 0, ports: 1, brand: 'Dell', ip: '10.0.0.9' };
        const srv = { id: 'srx', type: 'server', name: 'SRV-X', x: 5, y: 5, ports: 2 };
        state.nodes.push(pc, srv);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();

        const dPc = (typeof TYPES !== 'undefined' && TYPES['pc']) || {};
        const dSrv = (typeof TYPES !== 'undefined' && TYPES['server']) || {};
        // Ramo FLOOR (pc → h) e ramo RACK/attivo (server → devSpec).
        const pcChain = _nodeDeviceChainHtml(pc, dPc);
        const srvChain = _nodeDeviceChainHtml(srv, dSrv);
        // Helper esposto, usato anche da app-properties-port (bundle).
        const vlanRow = _floorAccessVlanRow(pc);

        return {
          pcFloorBranch: (pcChain.h || '').indexOf('data-nfield="brand"') >= 0,   // ASSE B: ex onchange="updateN('brand',…)"
          pcHasDell: (pcChain.h || '').indexOf('Dell') >= 0,
          srvRackBranch: (srvChain.devSpec || '').indexOf('device-server') >= 0,
          vlanRowOk: (vlanRow || '').indexOf('data-change="endpoint-vlan"') >= 0,   // ASSE B: ex onchange="setEndpointVlan(…)"
        };
      });
      assert.ok(r.pcFloorBranch, '_nodeDeviceChainHtml: ramo FLOOR (pc) popola h con i campi device');
      assert.ok(r.pcHasDell, '_nodeDeviceChainHtml: win.selected rende l’opzione brand (Dell)');
      assert.ok(r.srvRackBranch, '_nodeDeviceChainHtml: ramo RACK (server) popola devSpec');
      assert.ok(r.vlanRowOk, '_floorAccessVlanRow produce la riga VLAN endpoint editabile');
    });

    await t.test('app-properties-node migrato: _renderNodeProps rack + guard _propsExplicit (var-ify)', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        const rackId = (state.racks[0] && state.racks[0].id) || state.currentRack;
        state.nodes.push({ id: 'swk', type: 'switch', name: 'SW-K', ports: 8, rackId, rackU: 1, sizeU: 1 });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const panel = document.getElementById('props-panel');

        selType = 'node'; selId = 'swk';
        // guard OFF: un rack NON apre le proprietà senza intent esplicito → early return
        // (prova che il modulo legge win._propsExplicit, var-ificato in app.js).
        window._propsExplicit = false;
        panel.innerHTML = '__SENTINEL__';
        renderProps();
        const blockedWhenImplicit = panel.innerHTML === '__SENTINEL__';

        // guard ON: _renderNodeProps rende il nodo + la sezione device-spec switch.
        window._propsExplicit = true;
        renderProps();
        const rendersWhenExplicit = panel.innerHTML.indexOf('SW-K') >= 0;
        const hasSwitchSpec = panel.innerHTML.indexOf('device-switch') >= 0;

        window._propsExplicit = false; selType = null; selId = null;
        return { blockedWhenImplicit, rendersWhenExplicit, hasSwitchSpec };
      });
      assert.ok(r.blockedWhenImplicit, 'rack senza _propsExplicit: il dispatcher non apre le proprietà (guard via win._propsExplicit)');
      assert.ok(r.rendersWhenExplicit, 'rack con _propsExplicit=true: _renderNodeProps rende il nodo (SW-K)');
      assert.ok(r.hasSwitchSpec, 'rende la sezione device-spec switch (integra la catena node-devices)');
    });

    await t.test('golden del classificatore CLIENT: `_guessType` sul corpus condiviso', async () => {
      // Gemello di test/classify-golden.test.js (che copre il motore server). Lo
      // stesso corpus passa nei DUE classificatori: e' l'unico modo di vedere le
      // divergenze fra loro — il reperto V5 — e di accorgersi quando un fix su un
      // lato lascia l'altro indietro. `_guessType` vive nel browser, quindi il suo
      // golden si puo' prendere solo da qui.
      const fs = require('node:fs');
      const path = require('node:path');
      const { CORPUS } = require('../fixtures/classify-corpus.js');
      const GOLDEN = path.join(__dirname, '..', 'golden', 'classify-golden-client.json');

      const cur = await page.evaluate((corpus) => {
        const out = {};
        for (const c of corpus) {
          const r = c.row || {};
          try {
            out[c.id] = _guessType(r.descr || '', r.objectId || '', r.vendor || '',
              r.httpTitle || r.httpsTitle || '', r.hostname || '') || '';
          } catch (e) { out[c.id] = '__ERR__ ' + (e && e.message); }
        }
        return out;
      }, CORPUS.map(c => ({ id: c.id, row: c.row })));

      const errs = Object.keys(cur).filter(k => String(cur[k]).startsWith('__ERR__'));
      assert.equal(errs.length, 0, 'righe in errore: ' + errs.map(k => `${k}=${cur[k]}`).join(', '));

      if (process.env.UPDATE_CLASSIFY_GOLDEN || !fs.existsSync(GOLDEN)) {
        fs.writeFileSync(GOLDEN, JSON.stringify(cur, null, 1) + '\n');
        return;
      }
      const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
      assert.deepEqual(Object.keys(cur).sort(), Object.keys(golden).sort(),
        'il set di righe del corpus è cambiato: UPDATE_CLASSIFY_GOLDEN=1 per rigenerare');
      const byId = new Map(CORPUS.map(c => [c.id, c]));
      const diffs = Object.keys(cur).filter(k => cur[k] !== golden[k]).map(k =>
        `  ${k}: golden «${golden[k] || '(nessuno)'}» → ora «${cur[k] || '(nessuno)'}» — ${(byId.get(k) || {}).note || ''}`);
      assert.equal(diffs.length, 0,
        `\n${diffs.length} righe cambiano tipo lato CLIENT.\nSe il movimento è quello voluto: UPDATE_CLASSIFY_GOLDEN=1 RUN_E2E=1 npm run e2e\n` + diffs.join('\n'));
    });

    await t.test('app-topology-crawl migrato: utility rack condivise _findFreeU / _resolveRackOverlap', async () => {
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        const rackId = (state.racks[0] && state.racks[0].id) || state.currentRack;
        if (state.racks[0]) state.racks[0].sizeU = 42;
        state.nodes.length = 0;
        // U1-2 occupati da uno switch 2U
        state.nodes.push({ id: 'a', type: 'switch', rackId, rackU: 1, sizeU: 2, ports: 8 });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();

        const freeU = _findFreeU(rackId, 1); // deve evitare U 1-2

        // overlap: nuovo nodo a U1 (occupato) → _resolveRackOverlap lo riposiziona
        const b = { id: 'b', type: 'server', rackId, rackU: 1, sizeU: 1 };
        state.nodes.push(b);
        _resolveRackOverlap(b);

        return { freeU, bRackU: b.rackU, freeAvoidsOccupied: freeU !== 1 && freeU !== 2 };
      });
      assert.ok(typeof r.freeU === 'number' && r.freeU >= 1, '_findFreeU ritorna uno slot U valido');
      assert.ok(r.freeAvoidsOccupied, '_findFreeU evita gli U occupati (1-2)');
      assert.notEqual(r.bRackU, 1, '_resolveRackOverlap sposta il nodo sovrapposto fuori da U1');
    });

    await t.test('app-discovery-classify migrato: _guessType + classificazione + indici identità nel browser reale', async () => {
      const r = await page.evaluate(() => {
        // --- euristiche _guessType (OID SNMP, vendor, sysDescr, fallback) ---
        const gtNas    = _guessType('', '1.3.6.1.4.1.6574.', '', '', '');          // Synology OID
        const gtCam    = _guessType('', '', 'Reolink', '', '');                    // vendor → webcam
        const gtSwitch = _guessType('Cisco IOS Software, Catalyst 2960', '', '', '', '');
        const gtPcFb   = _guessType('', '', '', '', 'DESKTOP-A1B2C3');             // fallback endpoint

        // --- OUI vendor da MAC: tabella di primo soccorso + cache dal server ---
        // La tabella locale risponde SUBITO (serve al modale «Adotta», che lavora su
        // MAC dell'FDB senza scansione); il vendor risolto dal server la scavalca.
        const vendor = _discVendorFromMac('ec:71:db:00:11:22');                    // EC:71:DB → Reolink, senza scansione
        _discRememberVendor('EC:71:DB:AA:BB:CC', 'Reolink Innovation Limited');     // come farebbe una riga di scansione
        const vendorDaServer = _discVendorFromMac('ec:71:db:00:11:22');            // stesso OUI, ora dal registro

        // --- sanitize device class (regex early-return, no _discExistingNode) ---
        const klass = _discSanitizeDeviceClass({ vendor: 'Synology', hostname: 'nas01' });

        // --- source → label ---
        const src = _discIdentitySource({ snmpReachable: true });
        const label = _discIdentityLabel(src);

        // --- indici identità + match per mac / ip / conflitto ip-mac ---
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0;
        state.nodes.push({ id: 'n1', type: 'switch', mac: 'AA:BB:CC:DD:EE:FF', ip: '10.0.0.5', hostname: 'sw-core', ports: 8 });
        _discInvalidateExistingIndexes();
        const idx = _discBuildExistingIndexes();
        const byMac    = _discFindExistingDevice({ mac: 'aa:bb:cc:dd:ee:ff' }, idx);
        const byIp     = _discFindExistingDevice({ ip: '10.0.0.5' }, idx);
        const conflict = _discFindExistingDevice({ ip: '10.0.0.5', mac: '11:22:33:44:55:66' }, idx);

        return {
          gtNas, gtCam, gtSwitch, gtPcFb, vendor, vendorDaServer, klass, src, label,
          byMacId: byMac.node && byMac.node.id, byMacBy: byMac.matchedBy,
          byIpBy: byIp.matchedBy, conflictBy: conflict.matchedBy,
        };
      });
      assert.equal(r.gtNas, 'nas', '_guessType riconosce OID Synology → nas');
      assert.equal(r.gtCam, 'webcam', '_guessType riconosce vendor Reolink → webcam');
      assert.equal(r.gtSwitch, 'switch', '_guessType riconosce Catalyst → switch');
      assert.equal(r.gtPcFb, 'pc', '_guessType fallback host DESKTOP- → pc');
      assert.equal(r.vendor, 'Reolink', '_discVendorFromMac risponde subito dalla tabella di primo soccorso');
      assert.equal(r.vendorDaServer, 'Reolink Innovation Limited',
        'quando il server ha parlato, la sua risposta scavalca il ripiego locale');
      assert.equal(r.klass, 'nas', '_discSanitizeDeviceClass classifica Synology → nas');
      assert.equal(r.src, 'snmp', '_discIdentitySource: snmpReachable → snmp');
      assert.equal(r.label, 'SNMP confermato', '_discIdentityLabel mappa snmp → etichetta');
      assert.equal(r.byMacId, 'n1', '_discFindExistingDevice trova il nodo per MAC');
      assert.equal(r.byMacBy, 'mac', 'match per MAC etichettato mac');
      assert.equal(r.byIpBy, 'ip', 'match per IP etichettato ip');
      assert.equal(r.conflictBy, 'conflict', 'stesso IP + MAC diverso → conflitto ip-mac');
    });

    await t.test('app-topology-discover migrato: stato condiviso var-ify + discoverTopology manual-first + _findPortByIfName', async () => {
      const r = await page.evaluate(async () => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = state.ports || {};
          const rackId = (state.racks[0] && state.racks[0].id) || 'r1';
          // nodo senza SNMP → discoverTopology apre la vista dal cablaggio (manual-first)
          state.nodes.push({ id: 'tdx1', type: 'switch', name: 'core1', hostname: 'core1', rackId, ports: 8 });
          state.ports['tdx1-1'] = { ifName: 'GigabitEthernet0/1' };
          if (typeof _invalidateIdx === 'function') _invalidateIdx();

          window._topoData = null; window._topoVisible = false; window._viewMode = 'map';
          await discoverTopology(false);
          const opened = {
            vis: window._topoVisible, mode: window._viewMode,
            // lo stato condiviso deve essere leggibile anche BARE (= var su window, non let)
            sharedBare: (typeof _topoVisible !== 'undefined') && _topoVisible === window._topoVisible,
          };

          // _findPortByIfName: match vendor-neutral Gi0/1 → GigabitEthernet0/1
          const pid = _findPortByIfName('tdx1', 'Gi0/1');

          toggleTopology(); // richiude
          const closed = { vis: window._topoVisible, mode: window._viewMode };
          return { ok: true, opened, pid, closed };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso topologia: ' + r.err);
      assert.equal(r.opened.vis, true, 'discoverTopology (manual-first) apre la vista topologia');
      assert.equal(r.opened.mode, 'topology', 'viewMode passa a topology');
      assert.ok(r.opened.sharedBare, '_topoVisible leggibile bare = vive su window (var-ify _topoData/_topoVisible/_viewMode)');
      assert.equal(r.pid, 'tdx1-1', '_findPortByIfName abbina Gi0/1 → tdx1-1 (match normalizzato)');
      assert.equal(r.closed.vis, false, 'toggleTopology richiude la vista');
      assert.equal(r.closed.mode, 'map', 'viewMode torna a map');
    });

    await t.test('app-discovery migrato: openDiscovery + _discRenderTable + reconcile + var-ify stato nel browser reale', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = state.ports || {};
          // device già in progetto → il reconcile NON deve marcarlo "Nuovo"
          state.nodes.push({ id: 'exist1', type: 'switch', name: 'sw-old', hostname: 'sw-old', ip: '10.0.0.5', mac: 'AA:BB:CC:DD:EE:FF', ports: 8 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();

          openDiscovery(); // apre overlay + azzera stato condiviso (var su window)
          const overlayOpen = document.getElementById('disc-overlay').classList.contains('open');
          const stateReset = window._discResults.length === 0 && window._discRunning === false;

          // popola risultati grezzi e renderizza la tabella (funzione esposta)
          window._discResults = [
            { ip: '10.0.0.5', mac: 'aa:bb:cc:dd:ee:ff', hostname: 'sw-old', alive: true, snmpReachable: true, deviceClass: 'switch', vendor: 'Cisco', sources: [{ id: 'snmp', label: 'SNMP' }], confidence: { score: 80, level: 'high' } },
            { ip: '10.0.0.9', mac: 'EC:71:DB:11:22:33', alive: true, deviceClass: 'webcam', vendor: 'Reolink', sources: [{ id: 'arp', label: 'ARP' }], confidence: { score: 30, level: 'low' } },
          ];
          _discRenderTable();
          const rows = document.querySelectorAll('#disc-tbody tr[data-key]').length;
          const hasTypeSelect = !!document.querySelector('#disc-tbody select.disc-type');
          const hasChk = !!document.querySelector('#disc-tbody input.disc-chk');
          const recCls = [...document.querySelectorAll('#disc-tbody .disc-badge[class*="rec-"]')].map(b => b.className);
          const firstRowExisting = recCls.length > 0 && !recCls[0].includes('rec-new');

          const exposed = ['openDiscovery', 'closeDiscovery', 'runDiscovery', 'importDiscovered',
            '_discExistingNode', '_discRenderTable']
            .filter(f => typeof window[f] === 'function');
          // ASSE B: discSelectAll + i due handler DINAMICI di riga ritirati da window
          const discSelallOffWin = typeof window.discSelectAll === 'undefined';
          const rowFnsOffWin = ['_discOnRowToggle', '_discOnTypeChange'].every(n => typeof window[n] === 'undefined');
          // Pilota "seleziona tutti" con un vero evento change (delegazione)
          const selall = document.getElementById('disc-selall');
          selall.checked = true;
          selall.dispatchEvent(new Event('change', { bubbles: true }));
          const allChecked = [...document.querySelectorAll('#disc-tbody input.disc-chk')].length > 0 &&
            [...document.querySelectorAll('#disc-tbody input.disc-chk')].every(cb => cb.checked);

          // ASSE B superficie DINAMICA: la riga (creata da _discRenderTable dopo il load)
          // porta data-change="disc-row"/"disc-type". Un vero change su una riga passa
          // per il listener delegato sul document e chiama _discOnRowToggle/_discOnTypeChange.
          const chk0 = document.querySelector('#disc-tbody input.disc-chk');
          const rowWired = chk0.getAttribute('data-change') === 'disc-row' && !chk0.hasAttribute('onchange');
          chk0.checked = false;
          chk0.dispatchEvent(new Event('change', { bubbles: true }));   // -> _discOnRowToggle ricalcola "seleziona tutti"
          const selallUnsetByRow = document.getElementById('disc-selall').checked === false;
          const sel0 = document.querySelector('#disc-tbody select.disc-type');
          const typeWired = sel0.getAttribute('data-change') === 'disc-type' && !sel0.hasAttribute('onchange');
          let typeNoThrow = true;
          try {
            const opts = [...sel0.options].map(o => o.value);
            sel0.value = opts.find(v => v !== sel0.value) || sel0.value;
            sel0.dispatchEvent(new Event('change', { bubbles: true }));   // -> _discOnTypeChange
          } catch (e) { typeNoThrow = false; }

          const matched = window._discExistingNode({ mac: 'aa:bb:cc:dd:ee:ff' });

          closeDiscovery();
          const overlayClosed = !document.getElementById('disc-overlay').classList.contains('open');

          return { ok: true, overlayOpen, stateReset, rows, hasTypeSelect, hasChk, firstRowExisting,
            exposedCount: exposed.length, discSelallOffWin, rowFnsOffWin, allChecked,
            rowWired, selallUnsetByRow, typeWired, typeNoThrow, matchedId: matched && matched.id, overlayClosed };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso discovery: ' + r.err);
      assert.ok(r.overlayOpen, 'openDiscovery apre l\'overlay');
      assert.ok(r.stateReset, 'openDiscovery azzera lo stato condiviso (_discResults/_discRunning var su window)');
      assert.equal(r.rows, 2, '_discRenderTable rende 2 righe');
      assert.ok(r.hasTypeSelect && r.hasChk, 'ogni riga ha select-tipo + checkbox (data-change delegati)');
      assert.ok(r.firstRowExisting, 'il device già in progetto NON è marcato "Nuovo" (reconcile via _discFindExistingDevice del bundle)');
      assert.equal(r.exposedCount, 6, 'le 6 funzioni discovery restanti sono esposte su window (selall + i due handler di riga ora delegati)');
      assert.ok(r.discSelallOffWin, 'ASSE B: discSelectAll ritirata da window (data-change="disc-selall")');
      assert.ok(r.rowFnsOffWin, 'ASSE B: _discOnRowToggle/_discOnTypeChange ritirati da window (superficie dinamica delegata)');
      assert.ok(r.allChecked, 'change su #disc-selall (delegation) seleziona tutte le righe della tabella Scopri');
      assert.ok(r.rowWired, 'la riga (dinamica) ha data-change="disc-row" e nessun onchange inline');
      assert.ok(r.selallUnsetByRow, 'change su una riga (delegation) → _discOnRowToggle ricalcola "seleziona tutti"');
      assert.ok(r.typeWired, 'il select-tipo (dinamico) ha data-change="disc-type" e nessun onchange inline');
      assert.ok(r.typeNoThrow, 'change sul select-tipo (delegation) esegue _discOnTypeChange senza errori');
      assert.equal(r.matchedId, 'exist1', '_discExistingNode abbina il device esistente per MAC');
      assert.ok(r.overlayClosed, 'closeDiscovery chiude l\'overlay');
    });

    await t.test('L\'indirizzo sta sull\'INTERFACCIA: dichiarato, ripulito, e avvisato se non è un IP', async () => {
      // Un router ha un indirizzo per presa: finché il modello ne teneva uno solo,
      // la seconda interfaccia poteva esistere solo come un secondo apparato.
      // Manual-first: quello che l'utente scrive si SALVA sempre — se non ha la
      // forma di un IPv4 si avvisa, non si rifiuta.
      const r = await page.evaluate(async () => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'rt9', type: 'router', name: 'R-EDGE', ip: '192.168.1.200', x: 200, y: 200, ports: 4 });
          state.nodes.push({ id: 'pp9', type: 'patchpanel', name: 'PP-9', x: 400, y: 200, ports: 8 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          renderAll();
          await new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
          const open = (pid) => { selType = 'port'; selId = pid; renderProps(); };
          const input = () => document.querySelector('[data-pfield="ip"]');
          const warns = () => (document.getElementById('props-panel')?.textContent || '').includes('Non sembra un indirizzo');
          const type = (v) => { const el = input(); el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); };

          open('rt9-2');
          const onActive = !!input();
          type('  10.10.30.1  '); open('rt9-2');
          const stored = (state.ports['rt9-2'] || {}).ip, warnAfterValid = warns();
          type('sala-server'); open('rt9-2');
          const storedOdd = (state.ports['rt9-2'] || {}).ip, warnAfterOdd = warns();
          type('10.10.30.1'); open('rt9-2');
          const tip = (typeof portTip === 'function') ? portTip('rt9-2') : '';
          open('pp9-3');
          const onPassive = !!input();
          return { ok: true, onActive, stored, warnAfterValid, storedOdd, warnAfterOdd, tip, onPassive };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel pannello porta: ' + r.err);
      assert.ok(r.onActive, 'la porta di un router ha il campo indirizzo');
      assert.ok(!r.onPassive, 'la presa di un patch panel NO: è rame che passa, non un\'interfaccia');
      assert.equal(r.stored, '10.10.30.1', 'salvato senza spazi attorno');
      assert.ok(!r.warnAfterValid, 'un indirizzo valido non fa scattare l\'avviso');
      assert.equal(r.storedOdd, 'sala-server', '⚠️ manual-first: un valore strano si salva lo stesso');
      assert.ok(r.warnAfterOdd, '…ma il pannello dice che non sembra un indirizzo');
      assert.match(r.tip, /10\.10\.30\.1/, 'l\'indirizzo si legge dal tooltip della porta, senza aprire il pannello');
    });

    await t.test('Scopri: la colonna NOME non ripete l\'IP (che ha la sua colonna)', async () => {
      // Su una rete vera metà dei device non annuncia né modello né hostname, e la
      // colonna Nome finiva per stampare l'indirizzo — lo stesso già presente due
      // colonne più in là. Ora si compone dal MISURATO (tipo+marca) con la stessa
      // lib della planimetria, e la riga composta si vede che è composta.
      const r = await page.evaluate(() => {
        try {
          openDiscovery();
          window._discResults = [
            { ip: '10.0.0.7', mac: 'AA:BB:CC:00:00:07', alive: true, hostname: 'CORE-SW', deviceClass: 'switch', vendor: 'Cisco' },
            { ip: '10.0.0.8', mac: 'AA:BB:CC:00:00:08', alive: true, deviceClass: 'iot', vendor: 'AzureWave Technology Inc.' },
          ];
          _discRenderTable();
          const rows = [...document.querySelectorAll('#disc-tbody tr.disc-r')].map(tr => ({
            nome: tr.querySelector('.disc-name').textContent.trim(),
            ip: tr.querySelector('.disc-ip').textContent.trim(),
            derivato: tr.querySelector('.disc-name').classList.contains('nl-derived'),
          }));
          return { ok: true, rows };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel render: ' + r.err);
      assert.equal(r.rows.length, 2);
      assert.equal(r.rows.filter(x => x.nome === x.ip).length, 0, 'nessuna riga ripete l\'IP come nome');
      assert.equal(r.rows[0].nome, 'CORE-SW', 'un hostname vero resta intatto');
      assert.equal(r.rows[0].derivato, false, 'e non è marcato come composto');
      assert.match(r.rows[1].nome, /AzureWave/, 'senza nome si compone dal misurato (tipo+marca)');
      assert.equal(r.rows[1].derivato, true, 'la riga composta si dichiara tale (più tenue)');
    });

    await t.test('Scopri: i filetti delle righe sono allineati (ogni cella di una riga finisce alla stessa altezza)', async () => {
      // 🐞 La cella del Nome era `display:flex`: smetteva di essere una cella, non si allungava con la riga e il suo filetto correva piu' in alto
      // di quello delle altre colonne. Si misura il bordo basso di TUTTE le celle di ogni riga.
      const r = await page.evaluate(() => {
        try {
          openDiscovery();
          window._discResults = [
            { ip: '10.0.0.7', mac: 'AA:BB:CC:00:00:07', alive: true, hostname: 'CORE-SW', deviceClass: 'switch', vendor: 'Cisco', confidence: { score: 90, level: 'high' } },
            { ip: '10.0.0.8', mac: 'AA:BB:CC:00:00:08', alive: true, deviceClass: 'iot', vendor: 'AzureWave Technology Inc.', confidence: { score: 50, level: 'mid' } },
          ];
          _discRenderTable();
          const righe = [...document.querySelectorAll('#disc-tbody tr.disc-r')].map(tr => [...tr.cells].map(td => Math.round(td.getBoundingClientRect().bottom * 10) / 10));
          closeDiscovery();
          return { ok: true, righe };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel render: ' + r.err);
      assert.equal(r.righe.length, 2);
      for (const celle of r.righe) assert.equal(new Set(celle).size, 1, 'tutte le celle della riga finiscono alla stessa altezza: ' + JSON.stringify(celle));
    });

    await t.test('Scopri: colonne trascinabili — la larghezza si ricorda e la tabella scorre in orizzontale', async () => {
      // La colonna Vendor tronca i nomi lunghi ("Zyxel Communic..."): l'utente la
      // allarga. Qui si prova il giro completo — maniglie presenti, larghezza
      // applicata dalla preferenza salvata, e scorrimento orizzontale quando la
      // somma supera il contenitore. Il trascinamento vero (pointer) e' coperto
      // dalla verifica manuale; qui conta che le REGOLE arrivino al DOM.
      const r = await page.evaluate(() => {
        try {
          localStorage.setItem('infranet.discCols.v1', JSON.stringify({ 5: 420, 6: 300, 7: 320 }));
          // ⚠️ La preparazione è IDEMPOTENTE e la preferenza si legge una volta per
          // caricamento (giusto: a cambiarla è solo questo codice, che tiene le
          // larghezze in memoria). Un test precedente ha già aperto la modale su
          // questa pagina, quindi qui si azzera il marcatore per simulare
          // un'apertura a freddo — è l'unico modo di provare il percorso
          // «preferenza salvata → DOM» senza ricaricare e disturbare gli altri test.
          const t0 = document.querySelector('#disc-results-table-wrap .disc-scan-table');
          if (t0) delete t0.dataset.colResizeReady;
          openDiscovery();   // prepara le maniglie e applica le larghezze salvate
          window._discResults = [
            { ip: '10.0.0.5', mac: 'AA:BB:CC:DD:EE:01', alive: true, vendor: 'Zyxel Communications Corporation' },
          ];
          _discRenderTable();
          const wrap = document.getElementById('disc-results-table-wrap');
          const table = wrap.querySelector('.disc-scan-table');
          const grips = table.querySelectorAll('.col-resizer').length;
          // Seconda apertura: le maniglie non devono raddoppiare. ⚠️ openDiscovery
          // riporta la modale in fase SETUP e NASCONDE la tabella: senza il render
          // successivo ogni misura di layout varrebbe 0.
          openDiscovery();
          const gripsAgain = table.querySelectorAll('.col-resizer').length;
          // openDiscovery azzera anche i risultati: si ripopola prima di ridisegnare.
          window._discResults = [
            { ip: '10.0.0.5', mac: 'AA:BB:CC:DD:EE:01', alive: true, vendor: 'Zyxel Communications Corporation' },
          ];
          _discRenderTable();
          const w = [...table.tHead.rows[0].cells].map(th => Math.round(th.getBoundingClientRect().width));
          return {
            ok: true, grips, gripsAgain, widths: w,
            nameHasGrip: !!table.tHead.rows[0].cells[2].querySelector('.col-resizer'),
            chkHasGrip: !!table.tHead.rows[0].cells[0].querySelector('.col-resizer'),
            minWidth: table.style.minWidth,
            wrapClient: wrap.clientWidth,
            overflowX: getComputedStyle(wrap).overflowX,
            scrollsX: wrap.scrollWidth > wrap.clientWidth + 1,
            sticky: getComputedStyle(table.tHead.rows[0].cells[0]).position,
            vendorTitle: !!document.querySelector('#disc-tbody .disc-vendor[title]'),
          };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore preparando le colonne: ' + r.err);
      assert.equal(r.grips, 5, 'una maniglia per colonna fissa (stato·IP·vendor·MAC·tipo)');
      assert.equal(r.gripsAgain, 5, 'riaprire la modale NON raddoppia le maniglie (idempotente)');
      assert.ok(!r.nameHasGrip, 'la colonna Nome resta ELASTICA: assorbe lo spazio, niente maniglia');
      assert.ok(!r.chkHasGrip, 'la colonna della spunta non si ridimensiona');
      assert.deepEqual(r.widths.slice(4), [420, 300, 320], 'le larghezze salvate arrivano al DOM');
      // Lo scorrimento orizzontale NON è una proprietà a sé: nasce dalla larghezza
      // minima della tabella (somma delle colonne + pavimento dell'elastica) contro
      // un contenitore che sa scorrere. Si asserisce il MECCANISMO, non la larghezza
      // della finestra di prova: 34+92+124+420+300+320 + 200 = 1490.
      assert.equal(r.minWidth, '1490px', 'la larghezza minima somma le colonne correnti + il pavimento della elastica');
      assert.match(r.overflowX, /auto|scroll/, 'il contenitore della tabella sa scorrere');
      assert.ok(r.wrapClient >= 1490 || r.scrollsX,
        `contenitore ${r.wrapClient}px più stretto del minimo ${r.minWidth}: doveva scorrere`);
      assert.equal(r.sticky, 'sticky', 'l\'intestazione resta visibile mentre la lista scorre');
      assert.ok(r.vendorTitle, 'la cella Vendor porta il testo intero nel title: leggibile anche senza allargare');
    });

    await t.test('Import: SNMP attivo SOLO sui device che hanno risposto (snmpReachable); gli altri senza driver', async () => {
      const r = await page.evaluate(async () => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = state.ports || {};
          if (typeof _invalidateIdx === 'function') _invalidateIdx();

          openDiscovery();
          // Due NUOVI device: uno che RISPONDE a SNMP (switch v2c), uno che NON risponde
          // (PC visto solo via ARP). Atteso: il primo riceve il driver snmp-v2c, il
          // secondo NESSUN driver SNMP (cosi' il Sync non lo interroga e non va in fail).
          window._discResults = [
            { ip: '10.9.9.1', mac: '11:22:33:44:55:66', hostname: 'sw-new', alive: true, snmpReachable: true, snmpDriver: 'snmp-v2c', deviceClass: 'switch', vendor: 'Cisco', sources: [{ id: 'snmp', label: 'SNMP' }], confidence: { score: 80, level: 'high' } },
            { ip: '10.9.9.2', mac: 'EC:71:DB:AA:BB:CC', alive: true, snmpReachable: false, deviceClass: 'pc', vendor: 'Dell', sources: [{ id: 'arp', label: 'ARP' }], confidence: { score: 30, level: 'low' } },
          ];
          _discRenderTable();
          document.querySelectorAll('#disc-tbody input.disc-chk').forEach(c => { c.checked = true; });
          await importDiscovered();

          const byIp = ip => (state.nodes || []).find(n => (n.ip || (n.integration && n.integration.host)) === ip);
          const sw = byIp('10.9.9.1');
          const pc = byIp('10.9.9.2');
          return {
            ok: true,
            nodeCount: state.nodes.length,
            swDriver: sw && sw.integration ? sw.integration.driver : 'NO-NODE',
            pcDriver: pc && pc.integration ? (pc.integration.driver || '') : 'NO-NODE',
            pcHost: pc && pc.integration ? pc.integration.host : 'NO-NODE',
          };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nell\'import: ' + r.err);
      assert.equal(r.nodeCount, 2, 'importati i 2 device selezionati');
      assert.equal(r.swDriver, 'snmp-v2c', 'il device che ha risposto a SNMP riceve il driver snmp-v2c');
      assert.equal(r.pcDriver, '', 'il device che NON ha risposto a SNMP NON riceve un driver SNMP (il Sync lo salta)');
      assert.equal(r.pcHost, '10.9.9.2', 'il non-responder mantiene comunque host=IP (SNMP abilitabile a mano dal pannello)');
    });

    await t.test('Toolbar Stage A: Sync ritirato, freschezza in chip autonomo, poll ancora esposto', async () => {
      const r = await page.evaluate(() => {
        try {
          const scopri = !!document.getElementById('btn-discover');
          // Il bottone Sync è stato ritirato dalla toolbar (Verifica ⊇ Sync).
          const syncBtnGone = !document.getElementById('btn-snmp-sync');
          const syncLabelGone = !document.getElementById('snmp-sync-label');
          // La freschezza NON e' piu' un chip della barra in alto: l'eta' sta nella sotto-barra,
          // accanto al conteggio («4/18 SNMP · 1 min»), clic → Panoramica.
          const freshChip = document.getElementById('sync-fresh-chip');
          const snmpStat = document.querySelector('#modern-subbar .msb-stat-link');
          const freshChipAct = snmpStat ? snmpStat.getAttribute('data-act') : null;
          // Verifica resta l'azione primaria.
          const verify = !!document.getElementById('btn-drift');
          // Il chip drift (vecchio) resta rimosso.
          const hasBadge = !!document.getElementById('sync-summary-badge');
          // pollAllSNMP resta esposto: lo chiamano Verifica, il menu Automazioni e la Topologia.
          const hasPoll = typeof window.pollAllSNMP === 'function';
          return { ok: true, scopri, syncBtnGone, syncLabelGone, hasFreshChip: !!freshChip, freshChipAct, verify, hasBadge, hasPoll };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso toolbar: ' + r.err);
      assert.ok(r.scopri, 'il bottone Scopri (btn-discover) resta invariato nell\'header');
      assert.ok(r.syncBtnGone, 'il bottone Sync (#btn-snmp-sync) è stato ritirato dalla toolbar');
      assert.ok(r.syncLabelGone, '#snmp-sync-label non esiste più');
      assert.equal(r.hasFreshChip, false, 'il chip freschezza (#sync-fresh-chip) non c\'è più nella barra in alto');
      assert.equal(r.freshChipAct, 'overview-toggle', 'il contatore SNMP della sotto-barra (con l\'età) apre la Panoramica');
      assert.ok(r.verify, 'la Verifica (#btn-drift) resta l\'azione primaria');
      assert.equal(r.hasBadge, false, 'il chip drift #sync-summary-badge resta rimosso');
      assert.ok(r.hasPoll, 'pollAllSNMP resta esposto (Verifica / Automazioni / Topologia)');
    });

    await t.test('sotto-barra: il contatore SNMP porta anche l\'ETÀ dell\'ultima lettura («4/18 SNMP · 2 min»), e non durante un Sync', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'sw1', type: 'switch', name: 'SW-A', x: 100, y: 100, ports: 8, ip: '10.0.0.1', snmpStatus: 'ok', snmpLastOk: new Date().toISOString(), integration: { driver: 'snmp-v2c' } });
          state.lastSnmpSyncResult = { at: Date.now() - 2 * 60000, ok: 1, total: 1 };
          renderSubbar();
          const stat = () => { const e = document.querySelector('#modern-subbar .msb-stat-link'); return e ? { txt: e.textContent.replace(/\s+/g, ' ').trim(), age: !!e.querySelector('.msb-stat-age'), clock: !!e.querySelector('.msb-stat-age > i.fa-clock'), act: e.getAttribute('data-act') } : null; };
          const fermo = stat();
          window._snmpSyncing = true; renderSubbar();
          const durante = stat();
          window._snmpSyncing = false; renderSubbar();
          return { ok: true, fermo, durante, dopo: stat(), chip: !!document.getElementById('sync-fresh-chip') };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore: ' + r.err);
      assert.ok(r.fermo && r.fermo.age, 'con una lettura di 2 minuti fa, l\'età compare accanto al conteggio: ' + JSON.stringify(r.fermo));
      assert.match(r.fermo.txt, /1\/1.*SNMP.*2/, 'il testo dice conteggio e età insieme: ' + r.fermo.txt);
      assert.ok(r.fermo.clock, 'davanti all\'età c\'è l\'orologio');
      assert.equal(r.fermo.act, 'overview-toggle', 'il clic apre la Panoramica');
      assert.equal(r.durante && r.durante.age, false, 'durante un Sync l\'età sarebbe quella del giro PRECEDENTE: non si mostra');
      assert.equal(r.dopo && r.dopo.age, true, 'a Sync finito l\'età torna');
      assert.equal(r.chip, false, 'nessun chip di freschezza nella barra in alto');
    });

    await t.test('sotto-barra: percorso senza il nome del prodotto, Auto-link corto, «Porte libere ×» accanto al filtro, chiave SNMPv3 accanto a SNMP', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'sw1', type: 'switch', name: 'SW-A', x: 100, y: 100, ports: 8, ip: '10.0.0.1', snmpStatus: 'ok', snmpLastOk: new Date().toISOString(), integration: { driver: 'snmp-v2c' } });
          state.nodes.push({ id: 'sw2', type: 'switch', name: 'SW-B', x: 200, y: 100, ports: 8, ip: '10.0.0.2', integration: { driver: 'snmp-v3', v3user: '' } });
          state.lastAutoLinkResult = { created: 3, updated: 0, pruned: 0, protocols: 'LLDP', at: Date.now() };
          toggleSpareHighlight();   // accende (la modalita' era spenta)
          renderSubbar();
          const bar = document.getElementById('modern-subbar');
          const q = (s) => bar.querySelector(s);
          const out = {
            crumb: q('.msb-crumb').textContent.replace(/\s+/g, ' ').trim(),
            autolink: q('.msb-autolink').textContent.trim(), autolinkTip: q('.msb-autolink').title,
            spare: !!q('.msb-spare:not(:empty)'), spareAct: q('.msb-spare') && q('.msb-spare').getAttribute('data-act'),
            v3: q('.msb-v3') && q('.msb-v3').textContent.trim(), v3Act: q('.msb-v3') && q('.msb-v3').getAttribute('data-act'),
            oldChips: !!document.getElementById('v3-pending-chip') || !!document.getElementById('spare-active-badge'),
          };
          q('.msb-spare').click();   // la × spegne (delega data-act)
          out.spareOff = !window._spareActive && !bar.querySelector('.msb-spare:not(:empty)');
          return Object.assign({ ok: true }, out);
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore: ' + r.err);
      assert.ok(!/InfraNet Pro/.test(r.crumb), 'il percorso non ripete il nome del prodotto: ' + r.crumb);
      assert.ok(/creati|created/.test(r.autolink) && !/Auto-link/.test(r.autolink), 'Auto-link è corto, senza la parola: ' + r.autolink);
      assert.ok(/Auto-link/.test(r.autolinkTip), 'la frase intera sta nel suggerimento: ' + r.autolinkTip);
      assert.ok(r.spare && r.spareAct === 'spare-highlight-off', '«Porte libere ×» è nella sotto-barra e si spegne con la delega');
      assert.equal(r.v3, '1', 'la chiave SNMPv3 col numero dei device da configurare');
      assert.equal(r.v3Act, 'v3-jump-next', 'il clic salta al prossimo');
      assert.equal(r.oldChips, false, 'i due chip della barra in alto non ci sono più');
      assert.ok(r.spareOff, 'un clic sul chip spegne l\'evidenziazione e il chip sparisce');
    });

    await t.test('«Regole del progetto» sta nelle Proprietà del progetto (rinnovo IP, salvataggio, fotografia), non più nel menu delle automazioni', async () => {
      const r = await page.evaluate(async () => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          selType = null; selId = null; renderProps();
          const panel = document.getElementById('props-panel');
          const sec = () => panel.querySelector('[data-section="floor-rules"]');
          const out = { has: !!sec() };
          if (!sec()) return Object.assign({ ok: true }, out);
          sec().open = true;
          const box = (act) => sec().querySelector('[data-change="' + act + '"]');
          out.acts = [...sec().querySelectorAll('input[data-change]')].map((e) => e.getAttribute('data-change'));
          out.ipBefore = !!box('autopoll-ip-renew').checked;
          out.snapBefore = !!box('snapshot-on-verify').checked;   // default ACCESA
          out.lease = !!sec().querySelector('[data-act="dhcp-open"]');
          box('autopoll-ip-renew').click();   // delega: scrive nel progetto e ridisegna
          out.ipState = !!state.autoIpRenew;
          out.ipAfter = !!panel.querySelector('[data-section="floor-rules"] [data-change="autopoll-ip-renew"]').checked;
          out.preview = panel.querySelector('[data-section="floor-rules"] .props-collapsible-preview').textContent;
          document.getElementById('btn-automation') || 0;
          const pop = document.getElementById('automation-dropdown');
          if (typeof renderAutomationMenu === 'function') renderAutomationMenu();
          out.popoverHasRules = !!(pop && (pop.querySelector('.autom-rules') || /autopoll-ip-renew|autosave-toggle/.test(pop.innerHTML)));
          return Object.assign({ ok: true }, out);
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore: ' + r.err);
      assert.ok(r.has, 'il pannello del progetto ha la sezione «Regole del progetto»');
      assert.deepEqual(r.acts, ['autopoll-ip-renew', 'autosave-toggle', 'snapshot-on-verify'], 'le tre regole, con le azioni di sempre');
      assert.equal(r.ipBefore, false, 'il rinnovo IP parte spento');
      assert.equal(r.snapBefore, true, 'la fotografia a ogni Verifica parte accesa');
      assert.ok(r.lease, 'la riga dei lease DHCP si porta dietro');
      assert.equal(r.ipState, true, 'l\'interruttore scrive nel progetto');
      assert.equal(r.ipAfter, true, 'e il pannello si ridisegna con la regola accesa');
      assert.match(r.preview, /IP/, 'l\'anteprima della sezione dice quali sono accese: ' + r.preview);
      assert.equal(r.popoverHasRules, false, 'il menu delle automazioni non ha più le regole del progetto');
    });

    await t.test('«Indietro» sta all\'INIZIO della testata, uguale in ogni scheda (VM, presa PDU, riquadro), e uno solo alla volta', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'hvt', type: 'server', name: 'HV-T', x: 100, y: 100, ports: 1, vms: [{ id: 'v1', name: 'UNL', state: 'stopped' }] });
          state.racks = [{ id: 'r1', name: 'R', sizeU: 12, x: 520, y: 140 }]; state.currentRack = 'r1';
          state.nodes.push({ id: 'pdu', type: 'pdu', name: 'PDU-1', ports: 0, rackId: 'r1', rackU: 6, sizeU: 1, spec: { pduOutletCount: 4 }, powerOutlets: [{ name: 'P1' }, { name: 'P2' }] });
          _invalidateIdx(); switchRightTab('props');
          const misura = (sel) => { const e = document.querySelector('#props-panel ' + sel); if (!e) return null; const b = e.getBoundingClientRect(), h = document.querySelector('#props-panel .props-selected-title').getBoundingClientRect(); const primoVisibile = [...e.parentElement.children].find((c) => getComputedStyle(c).display !== 'none'); return { w: Math.round(b.width), h: Math.round(b.height), primo: e === primoVisibile, aSinistra: Math.round(b.left - h.left) <= 1, vis: getComputedStyle(e).display !== 'none' }; };
          const out = {};
          openVmProps('hvt', 'v1');
          out.vm = misura('[data-act="vm-back"]');
          const pill = document.querySelector('#props-panel .ptile'); if (pill) pill.click();
          out.vmInArea = { padre: misura('[data-act="vm-back"]'), riquadro: misura('.ptile-back') };
          selType = 'pdu-outlet'; selId = 'pdu::P1'; renderProps();
          out.presa = misura('[data-act="pdu-outlet-back"]');
          out.vecchioBottone = !!document.querySelector('#props-panel .pdu-outlet-back');
          return Object.assign({ ok: true }, out);
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore: ' + r.err);
      assert.ok(r.vm && r.vm.primo && r.vm.aSinistra && r.vm.vis, 'scheda VM: «indietro» è il primo elemento, a sinistra, visibile: ' + JSON.stringify(r.vm));
      assert.deepEqual([r.vm.w, r.vm.h], [44, 44], 'scheda VM: lo stesso bottone di quello dei riquadri (44×44)');
      assert.equal(r.vmInArea.padre.vis, false, 'dentro un\'area il ritorno al padre si nasconde');
      assert.ok(r.vmInArea.riquadro && r.vmInArea.riquadro.vis && r.vmInArea.riquadro.primo, 'e resta solo quello che torna al riepilogo, nello stesso posto');
      assert.deepEqual([r.vmInArea.riquadro.w, r.vmInArea.riquadro.h], [44, 44]);
      assert.ok(r.presa && r.presa.primo && r.presa.aSinistra, 'presa PDU: «indietro» è il primo elemento della testata: ' + JSON.stringify(r.presa));
      assert.deepEqual([r.presa.w, r.presa.h], [44, 44], 'presa PDU: stesso bottone');
      assert.equal(r.vecchioBottone, false, 'il vecchio bottone a tutta riga sotto la testata non c\'è più');
    });

    await t.test('Storia: la riga del Sync dice cosa ha LETTO e quanti apparati non legge, mai «raggiungibili»', async () => {
      // La riga diceva «18/18 dispositivi · tutti raggiungibili» in un progetto da 47 apparati: i 18 erano
      // quelli con integrazione SNMP, gli unici che il Sync interroga. Qui la colla vera (pollAllSNMP →
      // computeSubbarStats → lib/snmp-sync-audit.js → logAudit) con /api/poll simulata; la logica pura e
      // i testi sono provati a parte in test/snmp-sync-audit.test.js.
      const run = (lang, failHosts) => page.evaluate(async ([lang, failHosts]) => {
        setLang(lang);
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {}; state.auditLog = [];
        for (let i = 0; i < 4; i++) state.nodes.push({ id: 'sw' + i, type: 'switch', name: 'SW' + i, x: 100 + i * 120, y: 100, ports: 8, ip: '10.0.0.' + (i + 1), integration: { driver: 'snmp-v2c', host: '10.0.0.' + (i + 1), community: 'x' } });
        for (let i = 0; i < 3; i++) state.nodes.push({ id: 'pc' + i, type: 'pc', name: 'PC' + i, x: 100 + i * 120, y: 300, ip: '10.0.1.' + (i + 1) });
        state.nodes.push({ id: 'wp1', type: 'wallport', name: 'WA-01', x: 500, y: 300, ports: 1 });   // passivo puro: non conta
        state.nodes.push({ id: 'room1', type: 'room', name: 'Sala', x: 40, y: 40, w: 600, h: 400 });   // stanza: non conta
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const orig = window.fetch;
        window.fetch = (url, opts) => {
          if (String(url).includes('/api/poll') && !String(url).includes('poll-power')) {
            const bad = failHosts.includes(JSON.parse(opts.body).host);
            return Promise.resolve({ json: () => Promise.resolve(bad ? { ok: false, error: 'timeout' } : { ok: true, hostname: 'h', system: { sysDescr: 'x' }, interfaces: [] }) });
          }
          return orig(url, opts);
        };
        try { await pollAllSNMP({ silent: true, dataOnly: true }); } finally { window.fetch = orig; setLang('it'); }
        const a = (state.auditLog || []).filter((x) => x.action === 'snmp-sync').slice(-1)[0];
        return a ? { target: a.target, summary: a.summary } : null;
      }, [lang, failHosts]);

      // Ogni giro MANDA la sua riga al server (PUT /history/audit): si aspetta la risposta, perche' e' quella che prova
      // che la riga e' andata sul disco e non e' rimasta solo in memoria.
      const sync = async (lang, failHosts) => {
        const [resp, r] = await Promise.all([
          page.waitForResponse((x) => x.url().includes('/history/audit') && x.request().method() === 'PUT'),
          run(lang, failHosts),
        ]);
        assert.equal(resp.status(), 200, 'la rotta del giornale risponde');
        return r;
      };
      const ok = await sync('it', []);
      assert.deepEqual(ok, { target: '4/4 apparati SNMP letti', summary: 'nessun errore di lettura · 3 senza SNMP, non letti' },
        'quattro apparati SNMP letti e tre PC che il Sync non tocca (presa a muro e stanza non contano)');
      const bad = await sync('it', ['10.0.0.2']);
      assert.deepEqual(bad, { target: '3/4 apparati SNMP letti', summary: '1 in errore · 3 senza SNMP, non letti' }, 'un fallimento resta detto, e i non letti restano accanto');
      const en = await sync('en', []);
      assert.deepEqual(en, { target: '4/4 SNMP devices read', summary: 'no read errors · 3 without SNMP, not read' }, 'e in inglese');
      for (const r of [ok, bad, en]) assert.doesNotMatch(r.target + ' ' + r.summary, /raggiungibil|reachable/i, 'la riga non parla piu\' di raggiungibilita\'');

      // LE RIGHE SONO SUL DISCO, e il progetto NON e' stato salvato. Il monitoraggio automatico non lo salva nessuno
      // (autosave spento, il default): prima la riga viveva nella memoria della pagina e moriva al ricaricamento, e la
      // scheda Modifiche si fermava all'ultimo Salva mentre la timeline delle Verifiche andava avanti. Qui si rilegge
      // il progetto dal SERVER (che unisce al progetto il giornale su disco): se le tre righe ci sono, sono state scritte.
      const suDisco = await page.evaluate(async () => {
        const id = window.currentProjectId;
        const p = await (await fetch('/api/projects/' + id)).json();
        return (p.state.auditLog || []).filter((e) => e.action === 'snmp-sync').map((e) => e.target + ' | ' + e.summary);
      });
      for (const r of [ok, bad, en]) assert.ok(suDisco.includes(r.target + ' | ' + r.summary), 'la riga e\' sul disco senza che nessuno abbia salvato: ' + r.target + ' | ' + r.summary + ' — trovate: ' + JSON.stringify(suDisco));
      // La rotta accetta SOLO i giri: una voce che descrive una MODIFICA al documento non passa — resterebbe su disco con la
      // modifica mai salvata, e il giornale racconterebbe una cosa che il documento non dice.
      const rifiutata = await page.evaluate(async () => {
        const id = window.currentProjectId;
        const r = await fetch('/api/projects/' + id + '/history/audit', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ entries: [{ ts: new Date().toISOString(), user: 'admin', action: 'device-add', target: 'Switch fantasma', summary: '' }] }),
        });
        const j = await r.json();
        const p = await (await fetch('/api/projects/' + id)).json();
        return { status: r.status, accepted: j.accepted, trovata: (p.state.auditLog || []).some((e) => e.target === 'Switch fantasma') };
      });
      assert.deepEqual(rifiutata, { status: 200, accepted: 0, trovata: false }, 'una voce di modifica NON passa dalla rotta dei giri');
      // E il Salva che arriva dopo non la raddoppia (il giornale e' un'unione senza duplicati).
      // Il Salva vero: il bottone della barra, e si aspetta la risposta del PUT del progetto.
      assert.equal(await page.evaluate(() => document.getElementById('btn-save').disabled), false, 'Salva e\' acceso (il progetto e\' sporco: ogni riga di giro lo sporca)');
      const [saveResp] = await Promise.all([
        page.waitForResponse((x) => /\/api\/projects\/\d+$/.test(new URL(x.url()).pathname) && x.request().method() === 'PUT'),
        page.evaluate(() => document.getElementById('btn-save').click()),
      ]);
      assert.equal(saveResp.status(), 200, 'il Salva riesce');
      const dopoSalva = await page.evaluate(async () => {
        const p = await (await fetch('/api/projects/' + window.currentProjectId)).json();
        return (p.state.auditLog || []).filter((e) => e.action === 'snmp-sync').length;
      });
      assert.equal(dopoSalva, suDisco.length, 'dopo un Salva le righe di giro restano le stesse: ' + dopoSalva + ' vs ' + suDisco.length);
    });

    await t.test('Salute interfacce: letta a ogni Sync, salvata FUORI dal documento, scheda nel pannello dell\'apparato e riga nel Drift', async () => {
      // Il server di prova non ha uno switch dietro: /api/poll e /api/poll-health si recitano (window.fetch), con la forma che
      // il driver consegna. Il sidecar (/history/health) e il progetto sono quelli VERI del server. Si prova la colla vera:
      // pollAllSNMP → pollHealthForNodes → PUT nel sidecar → scheda del pannello → buildDriftReport.
      const ora = Date.now();
      const riga = (ifName, o) => Object.assign({ ifName, oper: 1, admin: 1, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0, fcs: 0, disc: 0 }, o || {});
      const salute = (at, upCs, gi1) => ({ ok: true, at, upCs, rows: [riga('Gi1', gi1), riga('Gi2'), riga('Gi3', { oper: 2, admin: 2 })] });
      const giro = (risposta) => page.evaluate(async (risposta) => {
        setLang('it');
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'swh', type: 'switch', name: 'SWH', x: 100, y: 100, ports: 8, ip: '10.8.8.8', integration: { driver: 'snmp-v2c', host: '10.8.8.8', community: 'segreta' } });
        state.nodes.push({ id: 'pch', type: 'pc', name: 'PCH', x: 300, y: 100, ip: '10.8.8.9' });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const orig = window.fetch;
        const chiamate = [];
        window.fetch = (url, opts) => {
          const u = String(url);
          if (u.includes('/api/poll-health')) { chiamate.push(JSON.parse(opts.body)); return Promise.resolve({ json: () => Promise.resolve(risposta) }); }
          if (u.includes('/api/poll')) return Promise.resolve({ json: () => Promise.resolve({ ok: true, hostname: 'h', system: { sysDescr: 'x' }, interfaces: [] }) });
          return orig(url, opts);
        };
        try { await pollAllSNMP({ silent: true, dataOnly: true }); } finally { window.fetch = orig; }
        selType = 'node'; selId = 'swh'; window._propsExplicit = true; renderProps();   // senza _propsExplicit il pannello mostra il contesto del progetto
        const d = document.querySelector('details[data-section="if-health"]');
        const prev = d && d.querySelector('summary .props-collapsible-preview');
        const rep = _driftComputeFromDoc(_driftBuildDocSnapshot());
        return {
          chiamate,
          sezioni: Array.from(document.querySelectorAll('#props-panel details[data-section]')).map((x) => x.dataset.section),
          card: d ? { aperta: d.open, anteprima: prev ? prev.textContent.trim() : '', testo: d.textContent, tip: Array.from(d.querySelectorAll('.pl-item')).map((e) => e.getAttribute('data-tip') || '').join(' | ') } : null,
          drift: { n: rep.counts.ifHealth, azionabile: driftActionable(rep.counts),
                   righe: (rep.ifHealth || []).map((x) => ({ nodeId: x.nodeId, ifName: x.ifName, grew: x.grew, deltas: x.deltas, source: x.source, oids: x.oids })) },
          nelloStato: JSON.stringify(state).includes('inErrors'),
        };
      }, risposta);
      const conSalvataggio = async (risposta) => {
        const [resp, r] = await Promise.all([
          page.waitForResponse((x) => x.url().includes('/history/health') && x.request().method() === 'PUT'),
          giro(risposta),
        ]);
        assert.equal(resp.status(), 200, 'la rotta del sidecar risponde');
        return r;
      };
      const sidecar = () => page.evaluate(async () => (await (await fetch('/api/projects/' + window.currentProjectId + '/history/health')).json()).health);

      // 1) PRIMA lettura: la scheda c'e' ma NON dice «niente errori» — dice «prima lettura»; nessuna differenza, nessuna riga nel Drift.
      let r = await conSalvataggio(salute(ora - 7200000, 1000000, { inErrors: 10 }));
      assert.equal(r.chiamate.length, 1, 'si legge UN apparato: il PC non ha SNMP e lo switch ne ha');
      assert.equal(r.chiamate[0].host, '10.8.8.8');
      assert.equal(r.chiamate[0].community, 'segreta', 'le credenziali sono quelle del nodo');
      assert.ok(r.card, 'la scheda c\'e\' dopo la prima lettura');
      assert.equal(r.card.aperta, false, 'chiusa di default: una rete sana e\' quasi tutta a zero');
      assert.equal(r.card.anteprima, 'prima lettura');
      // L'ordine del pannello di un apparato da rack: Salute interfacce e Sensori ambientali stanno SOPRA Stacking (non in fondo, dentro Integrazione).
      const _sez = r.sezioni, _iH = _sez.indexOf('if-health'), _iS = _sez.indexOf('stacking'), _iI = _sez.indexOf('integration');
      assert.ok(_iH >= 0 && _iS >= 0 && _iI >= 0, 'nel pannello dello switch ci sono salute, stacking e integrazione: ' + _sez.join(', '));
      assert.ok(_iH < _iS, 'Salute interfacce sta sopra Stacking: ' + _sez.join(', '));
      if (_sez.includes('sensors-health')) assert.ok(_iH < _sez.indexOf('sensors-health') && _sez.indexOf('sensors-health') < _iS, 'Sensori ambientali sta fra Salute interfacce e Stacking: ' + _sez.join(', '));
      assert.ok(_iS < _iI, 'e Stacking resta prima di Integrazione: ' + _sez.join(', '));
      assert.match(r.card.testo, /Prima lettura di 3 interfacce/);
      assert.equal(r.drift.n, 0, 'senza una lettura precedente non c\'e\' nessuna differenza da dire');
      let sc = await sidecar();
      assert.equal(sc.nodes.swh.cur.r.length, 3, 'tre interfacce nel sidecar');
      assert.equal(sc.nodes.swh.prev, null);
      assert.ok(Array.isArray(sc.nodes.swh.cur.r[0]), 'righe in tuple');

      // 2) SECONDA lettura (un'ora dopo): +4 errori in ingresso e +2 FCS su Gi1. La scheda lo dice, il Drift ne fa una riga INFORMATIVA.
      r = await conSalvataggio(salute(ora - 3600000, 1360000, { inErrors: 14, fcs: 2 }));
      assert.equal(r.card.anteprima, '1 con errori in aumento');
      assert.match(r.card.testo, /Gi1/);
      assert.match(r.card.testo, /\+4 errori in/);
      assert.match(r.card.testo, /\+2 FCS/);
      // L'intervallo (e l'orologio su cui e' misurato) sta nel SUGGERIMENTO della riga, non in un paragrafo della scheda.
      assert.match(r.card.tip, /intervallo 60 min \(tempo dell'apparato\)/, 'l\'intervallo e\' quello DELL\'APPARATO (sysUpTime), e lo dice');
      assert.doesNotMatch(r.card.testo, /Confronto con la lettura|Letto via SNMP/, 'sulla scheda niente paragrafi: il come si sa passando sulla riga');
      assert.doesNotMatch(r.card.testo, /Gi2|Gi3/, 'le interfacce a zero non si elencano');
      assert.equal(r.drift.n, 1);
      assert.deepEqual(r.drift.righe[0].grew, ['inErrors', 'fcs']);
      assert.deepEqual({ a: r.drift.righe[0].deltas.inErrors, b: r.drift.righe[0].deltas.fcs }, { a: 4, b: 2 });
      assert.equal(r.drift.righe[0].source, 'snmp');
      assert.match(r.drift.righe[0].oids.inErrors, /^1\.3\.6\.1\.2\.1\.2\.2\.1\.14$/, 'la riga dice DA DOVE lo sa (OID)');
      assert.equal(r.drift.azionabile, 0, 'e\' informativa: non entra nella coda «da verificare»');
      sc = await sidecar();
      assert.notEqual(sc.nodes.swh.prev, null, 'la lettura di prima e\' scorsa in «prima»');

      // 3) Il dispositivo e' RIPARTITO (sysUpTime sceso, contatori ripartiti): nessuna differenza inventata.
      r = await conSalvataggio(salute(ora, 5000, { inErrors: 3 }));
      assert.equal(r.card.anteprima, 'riavviato dall\'ultima lettura');
      assert.equal(r.drift.n, 0, 'un reboot non e\' un errore in salita');

      // 4) Una lettura che NON torna lascia tutto com'era: niente zero al suo posto, niente nuova scrittura.
      const prima = JSON.stringify(await sidecar());
      r = await giro({ ok: false, error: 'timeout' });
      assert.equal(r.card.anteprima, 'riavviato dall\'ultima lettura', 'la scheda mostra ancora l\'ultima lettura vera');
      assert.equal(JSON.stringify(await sidecar()), prima, 'il sidecar non cambia');

      // 5) MAI nel documento: nello stato del client non c'e' un solo contatore (il documento e' la sua serializzazione), e il
      //    server lo ha solo nel sidecar. ⚠️ NON si preme «Salva»: il progetto salvato e' quello che le pagine nuove aprono da sole
      //    (i flussi del monitoraggio), e uno scenario da un solo switch li lascerebbe senza le porte che aspettano.
      assert.equal(r.nelloStato, false, 'nessun contatore nello stato del client');
      const stato = await page.evaluate(() => JSON.stringify(state));
      assert.doesNotMatch(stato, /inErrors|"Gi1"|ifHealth|health/i, "lo stato (cioe' il documento) non porta niente della salute");
      await page.evaluate(() => { selType = null; selId = null; window._propsExplicit = false; });
    });

    await t.test('Sensori: letti nella stessa lettura, gravita\' dell\'apparato o soglia dell\'utente (dichiarata come tale), «non pubblicati» mai «a posto», e riga critica nel Drift', async () => {
      // /api/poll e /api/poll-health si recitano (window.fetch); sidecar e progetto sono quelli VERI. Si prova la colla vera:
      // pollAllSNMP → pollHealthForNodes → PUT nel sidecar → scheda «Sensori» → soglie dell'utente → buildDriftReport.
      const ora = Date.now();
      let passo = 0;
      const sens = (sid, kind, label, value, unit, state, o) => Object.assign({ sid, kind, label, value, unit, state, mib: 'ENTITY-SENSOR-MIB', oid: '1.3.6.1.2.1.99.1.1.1.4.' + sid.replace(/\D/g, ''), limLo: null, limHi: null }, o || {});
      const lettura = (sensors) => ({ ok: true, at: ora - 3 * 3600000 + (++passo) * 600000, upCs: 1000000 + passo * 60000, rows: [{ ifName: 'Gi1', oper: 1, admin: 1, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0, fcs: 0, disc: 0 }], sensors });
      const giro = (risposta) => page.evaluate(async ([risposta]) => {
        setLang('it');
        const soglie = state && state.healthThresholds;
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        if (soglie) state.healthThresholds = soglie;   // le soglie sono del PROGETTO: un giro non le butta
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'swz', type: 'switch', name: 'SWZ', x: 100, y: 100, ports: 8, ip: '10.8.8.7', integration: { driver: 'snmp-v2c', host: '10.8.8.7', community: 'x' } });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const orig = window.fetch;
        window.fetch = (url, opts) => {
          const u = String(url);
          if (u.includes('/api/poll-health')) return Promise.resolve({ json: () => Promise.resolve(risposta) });
          if (u.includes('/api/poll')) return Promise.resolve({ json: () => Promise.resolve({ ok: true, hostname: 'h', system: { sysDescr: 'x' }, interfaces: [] }) });
          return orig(url, opts);
        };
        try { await pollAllSNMP({ silent: true, dataOnly: true }); } finally { window.fetch = orig; }
        return true;
      }, [risposta]);
      const leggi = () => page.evaluate(() => {
        selType = 'node'; selId = 'swz'; window._propsExplicit = true; renderProps();
        const d = document.querySelector('details[data-section="sensors-health"]');
        const prev = d && d.querySelector('summary .props-collapsible-preview');
        const warn = d ? Array.from(d.querySelectorAll('.pl-item.warn')).map(e => e.textContent) : [];
        const crit = d ? Array.from(d.querySelectorAll('.pl-item.crit')).map(e => e.textContent) : [];
        const ok = d ? Array.from(d.querySelectorAll('.pl-item.ok')).map(e => e.textContent) : [];
        const tip = d ? Array.from(d.querySelectorAll('.pl-item')).map(e => e.getAttribute('data-tip') || '').join(' | ') : '';
        const segni = d ? d.querySelectorAll('.pl-item .cty-mark.cty-measured').length : 0;
        const rep = _driftComputeFromDoc(_driftBuildDocSnapshot());
        return {
          card: d ? { aperta: d.open, anteprima: prev ? prev.textContent.trim() : '', testo: d.textContent, warn, crit, ok, tip, segni } : null,
          drift: { crit: rep.counts.sensorHealth, warn: rep.counts.sensorWarn, azionabile: driftActionable(rep.counts), banner: driftBannerKind(rep.counts, rep),
                   righe: (rep.sensorHealth || []).concat(rep.sensorWarn || []).map((x) => ({ sid: x.sid, severity: x.severity, severitySource: x.severitySource, oid: x.oid, mib: x.mib })) },
        };
      });
      const conSalvataggio = async (risposta) => {
        const [resp] = await Promise.all([
          page.waitForResponse((x) => x.url().includes('/history/health') && x.request().method() === 'PUT'),
          giro(risposta),
        ]);
        assert.equal(resp.status(), 200);
      };
      try {
        // 1) Sensori con la gravita' DELL'APPARATO: un alimentatore critico. La temperatura a 62 °C NON e' giudicata (nessuna soglia: l'app non ne ha).
        await conSalvataggio(lettura({ rows: [
          sens('ent:1001', 'temperature', 'CPU Temp', 62, '°C', 'ok'),
          sens('ent:1002', 'fan', 'Fan 1', 4200, 'rpm', 'ok'),
          sens('ent:1004', 'other', 'Ingresso X', 7, '', 'unknown'),
          sens('ent:1005', 'psu', 'PSU 3', null, '', 'unknown'),
          sens('cisco-envmon:supply:1', 'psu', 'PSU 1', null, '', 'critical', { mib: 'CISCO-ENVMON-MIB', oid: '1.3.6.1.4.1.9.9.13.1.5.1.3.1' }),
        ], via: ['entity-sensor'], pen: null, partial: false }));
        let r = await leggi();
        assert.ok(r.card, 'la scheda «Sensori ambientali» c\'e\'');
        assert.equal(r.card.aperta, false, 'chiusa di default');
        assert.equal(r.card.anteprima, '1 critici');
        assert.match(r.card.testo, /PSU 1/);
        // Un sensore solo-stato mostra come VALORE la parola della gravita' in MAIUSCOLO, colorata; sotto la riga non resta niente, e DA CHI viene
        // la gravita' sta nel suggerimento (non scritto sulla riga).
        assert.match(r.card.crit[0], /PSU 1/);
        assert.match(r.card.crit[0], /CRITICO/);
        assert.doesNotMatch(r.card.crit[0], /lo dice l'apparato/, 'la riga non ripete DA CHI viene la gravita\'');
        assert.match(r.card.tip, /Gravità: lo dice l'apparato\./, 'la gravita\' dice DA CHI viene, nel suggerimento della riga');
        assert.equal((r.card.crit[0].match(/CRITICO/g) || []).length, 1, 'la parola «CRITICO» e\' il valore: la sottoriga non la ripete');
        assert.equal(r.card.segni, 5, 'ogni sensore porta il segno «misurato» (cinque righe, cinque segni)');
        assert.equal(r.card.ok.length, 2, 'verdi: la CPU (l\'apparato dice «ok») e la ventola');
        // Di un sensore l'apparato non dice «ok» (stato sconosciuto): resta NEUTRO, mai verde. E un solo-stato senza stato e' «—», non un «ok» inventato.
        assert.match(r.card.testo, /Ingresso X/);
        assert.match(r.card.testo, /PSU 3\s*—/);
        assert.equal(r.card.ok.concat(r.card.warn, r.card.crit).filter((x) => /Ingresso X|PSU 3/.test(x)).length, 0, 'nessuno dei due e\' colorato per stato');
        assert.doesNotMatch(r.card.testo, /Letti via SNMP: ENTITY-SENSOR-MIB|Valori letti/i, 'niente titolo e niente frase finale: stanno nel suggerimento');
        assert.match(r.card.tip, /Misurato — Letto via SNMP: CISCO-ENVMON-MIB, OID 1\.3\.6\.1\.4\.1\.9\.9\.13\.1\.5\.1\.3\.1/, 'il suggerimento dice da quale MIB e OID');
        assert.match(r.card.tip, /ENTITY-SENSOR-MIB, poi le MIB dei fornitori/, 'e COME si legge (la frase che prima chiudeva la scheda)');
        // Una lettura VECCHIA (oltre 6 ore): l'orario si dice a vista; con una recente sta solo nel suggerimento.
        assert.doesNotMatch(r.card.testo, /Letto \d/, 'lettura recente: l\'orario non occupa la scheda');
        await page.evaluate(() => { window.__dateNowVero = Date.now; const adesso = Date.now(); Date.now = () => adesso + 7 * 3600 * 1000; });
        try { assert.match((await leggi()).card.testo, /Letto \d/, 'lettura di 7 ore fa: l\'orario e\' a vista'); }
        finally { await page.evaluate(() => { Date.now = window.__dateNowVero; }); }
        assert.match(r.card.testo, /62 °C/);
        assert.match(r.card.testo, /4\.?200 rpm/);
        assert.equal(r.card.crit.length, 1, 'una sola riga rossa');
        assert.deepEqual(r.card.warn, [], 'la temperatura non e\' giudicata: nessuna soglia');
        assert.equal(r.drift.crit, 1);
        assert.equal(r.drift.azionabile >= 1, true, 'un critico e\' lavoro');
        assert.equal(r.drift.banner, 'discrepancies', 'il banner NON resta verde');
        assert.deepEqual(r.drift.righe.map(x => [x.sid, x.severity, x.severitySource]), [['cisco-envmon:supply:1', 'crit', 'device']]);
        assert.equal(r.drift.righe[0].oid, '1.3.6.1.4.1.9.9.13.1.5.1.3.1', 'la riga dice da quale OID lo sa');

        // 2) La soglia dell'UTENTE: si scrive nel pannello del PROGETTO, e la temperatura diventa un avviso «soglia tua», mai dell'apparato.
        const soglia = await page.evaluate(() => {
          selType = null; selId = null; window._propsExplicit = false; renderProps();
          const sez = document.querySelector('details[data-section="floor-health"]');
          const inp = sez && sez.querySelector('input[data-key="warn"]');
          if (!inp) return { sezione: !!sez, input: false };
          inp.value = '60'; inp.dispatchEvent(new Event('change', { bubbles: true }));
          return { sezione: true, input: true, stato: state.healthThresholds };
        });
        assert.equal(soglia.sezione, true, 'la sezione soglie compare: c\'e\' almeno un apparato con sensori');
        assert.deepEqual(soglia.stato, { temperature: { warn: 60, crit: null } }, 'la soglia e\' del progetto, nella forma pulita');
        r = await leggi();
        assert.equal(r.card.anteprima, '1 critici', 'il critico resta il piu\' grave');
        assert.equal(r.card.warn.length, 1, 'la temperatura a 62 supera la soglia dell\'utente');
        assert.equal(r.card.ok.length, 1, 'la temperatura non e\' piu\' verde: la soglia tua l\'ha fatta avviso; resta verde la ventola');
        assert.match(r.card.warn[0], /CPU Temp/);
        assert.match(r.card.warn[0], /ATTENZIONE/, 'la parola della gravita\' e\' ATTENZIONE, in maiuscolo');
        assert.doesNotMatch(r.card.warn[0], /soglia tua|avviso/, 'DA CHI viene non si scrive sulla riga');
        assert.match(r.card.tip, /Gravità: soglia tua\./, 'DICHIARATA come soglia dell\'utente, non dell\'apparato: nel suggerimento della riga');
        assert.equal(r.drift.warn, 1);
        assert.deepEqual(r.drift.righe.filter(x => x.severity === 'warn').map(x => x.severitySource), ['user_default']);
        // una soglia non valida non si inventa: si cancella
        const dopo = await page.evaluate(() => {
          selType = null; selId = null; renderProps();
          const inp = document.querySelector('details[data-section="floor-health"] input[data-key="warn"]');
          inp.value = '999'; inp.dispatchEvent(new Event('change', { bubbles: true }));
          return state.healthThresholds === undefined;
        });
        assert.equal(dopo, true, '999 °C non e\' una soglia: la chiave sparisce');

        // 3) L'apparato RISPONDE e non pubblica sensori (una VM): «non pubblicati», e lo dice — mai «a posto».
        await conSalvataggio(lettura({ rows: [], via: [], pen: 14988, partial: false }));
        r = await leggi();
        assert.equal(r.card.anteprima, 'non pubblicati');
        assert.match(r.card.testo, /Non vuol dire «tutto a posto»/);
        assert.equal(r.drift.crit + r.drift.warn, 0, 'nessun sensore, nessuna riga nel Drift');

        // 4) Il passo dei sensori NON e' riuscito (rows null): la scheda sparisce — «non letti» non e' «nessuno».
        await conSalvataggio(lettura({ rows: null, via: [], pen: null, partial: true }));
        r = await leggi();
        assert.equal(r.card, null, 'sensori non letti: niente scheda, niente «nessun sensore»');

        // 5) MAI nel documento, tranne la soglia dell'utente (una dichiarazione): nessun sensore nello stato.
        const stato = await page.evaluate(() => JSON.stringify(state));
        assert.doesNotMatch(stato, /ent:1001|cisco-envmon|CPU Temp|PSU 1/, 'nessun sensore nello stato del client');

        // 6) Uno switch con TANTI sensori (come una registrazione vera: temperature dell'apparato e dei moduli ottici, ventole, correnti e
        //    potenze dei moduli). La scheda elenca prima chi ha una gravita' (sempre), poi per tipo nell'ordine temperatura, ventole,
        //    alimentatori, tensioni, correnti, potenze, con al massimo SEI per tipo (le temperature: le piu' calde), e dice quanti ne tace.
        //    Senza il limite per tipo i 40 posti si riempivano di correnti e le temperature dell'apparato finivano in «altri N».
        await page.evaluate(() => { delete state.healthThresholds; });
        const tanti = [];
        [64.8, 64, 53.3, 52, 48, 47, 43, 42, 41.4, 40.8, 36.5, 24.6].forEach((v, i) => tanti.push(sens('ent:' + (1100 + i), 'temperature', 'Apparato T' + i, v, '°C', 'ok')));
        for (let i = 1; i <= 35; i++) tanti.push(sens('ent:' + (2000 + i), 'temperature', 'Modulo temp ' + i, 22 + (i % 18), '°C', 'ok'));
        for (let i = 1; i <= 6; i++) tanti.push(sens('ent:' + (3000 + i), 'fan', 'Ventola ' + i, 3000 + i, 'rpm', 'ok'));
        for (let i = 1; i <= 39; i++) tanti.push(sens('ent:' + (4000 + i), 'current', 'Modulo corrente ' + i, 0.006, 'A', 'ok'));
        for (let i = 1; i <= 70; i++) tanti.push(sens('ent:' + (5000 + i), 'power', 'Modulo potenza ' + i, 0.0007, 'W', 'ok'));
        tanti.push(sens('ent:9001', 'psu', 'Alimentatore guasto', null, '', 'critical'));
        await conSalvataggio(lettura({ rows: tanti, via: ['entity-sensor'], pen: null, partial: false }));
        const el = await page.evaluate(() => {
          selType = 'node'; selId = 'swz'; window._propsExplicit = true; renderProps();
          const d = document.querySelector('details[data-section="sensors-health"]');
          return { etichette: d ? Array.from(d.querySelectorAll('.pl-item .pl-k')).map((e) => e.textContent.trim()) : [], note: d ? Array.from(d.querySelectorAll('.pl-note')).map((e) => e.textContent.trim()) : [] };
        });
        assert.deepEqual(el.etichette, [
          'Alimentatore guasto',
          'Apparato T0', 'Apparato T1', 'Apparato T2', 'Apparato T3', 'Apparato T4', 'Apparato T5',
          'Ventola 1', 'Ventola 2', 'Ventola 3', 'Ventola 4', 'Ventola 5', 'Ventola 6',
          'Modulo corrente 1', 'Modulo corrente 2', 'Modulo corrente 3', 'Modulo corrente 4', 'Modulo corrente 5', 'Modulo corrente 6',
          'Modulo potenza 1', 'Modulo potenza 2', 'Modulo potenza 3', 'Modulo potenza 4', 'Modulo potenza 5', 'Modulo potenza 6',
        ], 'prima il guasto, poi le temperature DELL\'APPARATO (le piu\' calde), le ventole, le correnti, le potenze: sei per tipo');
        assert.equal(el.note.filter((n) => /138/.test(n)).length, 1, 'e dice quanti ne tace: 163 sensori, 25 elencati, 138 no (' + JSON.stringify(el.note) + ')');

        // 7) Il limite per tipo NON vale per chi ha una gravita': con la soglia dell'utente a 40 °C dieci temperature dell'apparato sono in
        //    avviso, e si elencano TUTTE e dieci (piu' di sei), subito dopo il critico.
        const caldi = await page.evaluate(() => {
          state.healthThresholds = { temperature: { warn: 40, crit: null } };
          selType = 'node'; selId = 'swz'; window._propsExplicit = true; renderProps();
          const d = document.querySelector('details[data-section="sensors-health"]');
          return Array.from(d.querySelectorAll('.pl-item .pl-k')).map((e) => e.textContent.trim()).slice(0, 12);
        });
        assert.deepEqual(caldi, ['Alimentatore guasto', 'Apparato T0', 'Apparato T1', 'Apparato T2', 'Apparato T3', 'Apparato T4', 'Apparato T5', 'Apparato T6', 'Apparato T7', 'Apparato T8', 'Apparato T9', caldi[11]],
          'chi ha una gravita\' si elenca sempre, anche oltre i sei per tipo');
        assert.match(caldi[11], /^Modulo temp /, 'e solo dopo vengono le temperature senza gravita\': le piu\' calde dei moduli');

        // 8) Si lascia com'era: il passo dei sensori «non letto». La memoria dei sensori e' del PROGETTO aperto e vive fra i flussi: se restasse
        //    una lettura con 163 sensori, il flusso dopo (il campo della temperatura compare solo se qualche apparato ha pubblicato un sensore)
        //    vedrebbe un campo che non si aspetta.
        await conSalvataggio(lettura({ rows: null, via: [], pen: null, partial: true }));
      } finally {
        await page.evaluate(() => { selType = null; selId = null; window._propsExplicit = false; if (state) delete state.healthThresholds; });
      }
    });

    await t.test('Soglia sugli errori d\'interfaccia: la scrive l\'utente nel progetto, quelle sotto soglia non si segnalano (e la scheda lo dice), svuotata torna ogni aumento', async () => {
      // Due Sync recitati come nel flusso «Salute interfacce» (window.fetch): +9 errori su Gi1 e +40 scarti su Gi2. Sidecar e progetto sono
      // quelli VERI. La soglia si scrive dal campo VERO del pannello del progetto (change → setHealthThreshold), e si legge quello che la
      // scheda dell'apparato e il Drift ne fanno SENZA rileggere l'apparato: la soglia cambia il giudizio, non la misura.
      const ora = Date.now();
      const riga = (ifName, o) => Object.assign({ ifName, oper: 1, admin: 1, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0, fcs: 0, disc: 0 }, o || {});
      const salute = (at, upCs, gi1, gi2) => ({ ok: true, at, upCs, rows: [riga('Gi1', gi1), riga('Gi2', gi2), riga('Gi3')] });
      const giro = (risposta) => page.evaluate(async (risposta) => {
        setLang('it');
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'swi', type: 'switch', name: 'SWI', x: 100, y: 100, ports: 8, ip: '10.8.8.11', integration: { driver: 'snmp-v2c', host: '10.8.8.11', community: 'x' } });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const orig = window.fetch;
        window.fetch = (url, opts) => {
          const u = String(url);
          if (u.includes('/api/poll-health')) return Promise.resolve({ json: () => Promise.resolve(risposta) });
          if (u.includes('/api/poll')) return Promise.resolve({ json: () => Promise.resolve({ ok: true, hostname: 'h', system: { sysDescr: 'x' }, interfaces: [] }) });
          return orig(url, opts);
        };
        try { await pollAllSNMP({ silent: true, dataOnly: true }); } finally { window.fetch = orig; }
        return true;
      }, risposta);
      const conSalvataggio = async (risposta) => {
        const [resp] = await Promise.all([
          page.waitForResponse((x) => x.url().includes('/history/health') && x.request().method() === 'PUT'),
          giro(risposta),
        ]);
        assert.equal(resp.status(), 200);
      };
      const leggi = () => page.evaluate(() => {
        selType = 'node'; selId = 'swi'; window._propsExplicit = true; renderProps();
        const d = document.querySelector('details[data-section="if-health"]');
        const prev = d && d.querySelector('summary .props-collapsible-preview');
        const rep = _driftComputeFromDoc(_driftBuildDocSnapshot());
        return {
          card: d ? { anteprima: prev ? prev.textContent.trim() : '', testo: d.textContent } : null,
          drift: { n: rep.counts.ifHealth, righe: (rep.ifHealth || []).map((x) => x.ifName).sort(), azionabile: driftActionable(rep.counts) },
          stato: state.healthThresholds,
        };
      });
      const scrivi = (valore) => page.evaluate((valore) => {
        selType = null; selId = null; window._propsExplicit = false; renderProps();
        const sez = document.querySelector('details[data-section="floor-health"]');
        const inp = sez && sez.querySelector('input[data-key="ifmin"]');
        if (!inp) return { sezione: !!sez, input: false };
        inp.value = valore; inp.dispatchEvent(new Event('change', { bubbles: true }));
        return { sezione: true, input: true, temperatura: !!sez.querySelector('input[data-key="warn"]'), stato: state.healthThresholds };
      }, valore);
      try {
        await conSalvataggio(salute(ora - 7200000, 1000000, {}, {}));
        await conSalvataggio(salute(ora - 3600000, 1360000, { inErrors: 9 }, { outDiscards: 40 }));

        // 1) Senza soglia ogni aumento segnala: due interfacce. La sezione del progetto offre il campo degli errori, NON quello della
        //    temperatura (nessun apparato ha pubblicato un sensore: un campo morto non si disegna).
        let r = await leggi();
        assert.equal(r.card.anteprima, '2 con errori in aumento');
        assert.equal(r.drift.n, 2);
        assert.deepEqual(r.drift.righe, ['Gi1', 'Gi2']);
        let w = await scrivi('');
        assert.equal(w.sezione, true, 'la sezione compare: c\'e\' una lettura d\'interfacce');
        assert.equal(w.input, true, 'il campo degli errori c\'e\'');
        assert.equal(w.temperatura, false, 'senza sensori non c\'e\' il campo della temperatura');
        assert.equal(w.stato, undefined, 'vuoto = nessuna soglia: nel progetto non c\'e\' niente');

        // 2) Soglia 10: Gi1 (+9) sta SOTTO e non si segnala, Gi2 (+40) si. La scheda dice quante ne ha taciute, e non dice «nessuna».
        w = await scrivi('10');
        assert.deepEqual(w.stato, { ifErrors: { min: 10 } }, 'la soglia e\' del progetto, nella forma pulita');
        r = await leggi();
        assert.equal(r.card.anteprima, '1 con errori in aumento');
        assert.match(r.card.testo, /Gi2/);
        assert.doesNotMatch(r.card.testo, /Gi1/, 'quella sotto soglia non si elenca');
        assert.match(r.card.testo, /1 interfacce con un aumento sotto la tua soglia \(meno di 10\): non segnalate/, 'ma la scheda lo DICE');
        assert.equal(r.drift.n, 1);
        assert.deepEqual(r.drift.righe, ['Gi2']);
        assert.equal(r.drift.azionabile, 0, 'resta informativa');

        // 3) Soglia 50: nessuna delle due la raggiunge. Non si scrive «nessuna interfaccia ha visto errori nuovi»: e' falso, sono salite.
        await scrivi('50');
        r = await leggi();
        assert.equal(r.card.anteprima, '2 sotto la tua soglia');
        assert.doesNotMatch(r.card.testo, /Nessuna delle/, 'sono salite: la frase «nessun errore nuovo» sarebbe una bugia');
        assert.match(r.card.testo, /2 interfacce con un aumento sotto la tua soglia \(meno di 50\)/);
        assert.equal(r.drift.n, 0);

        // 4) Svuotata torna ogni aumento. E «1» e un numero con la virgola non sono soglie: il campo si cancella, non si inventa.
        await scrivi('');
        r = await leggi();
        assert.equal(r.card.anteprima, '2 con errori in aumento');
        assert.equal(r.drift.n, 2);
        for (const v of ['1', '2.5']) {
          w = await scrivi('10');
          assert.deepEqual(w.stato, { ifErrors: { min: 10 } });
          w = await scrivi(v);
          assert.equal(w.stato, undefined, v + ' non e\' una soglia: la chiave sparisce');
        }

        // 5) Le due soglie convivono nello stesso oggetto del progetto: scrivere l'una non cancella l'altra.
        await page.evaluate(() => { state.healthThresholds = { temperature: { warn: 60, crit: null } }; });
        w = await scrivi('10');
        assert.deepEqual(w.stato, { temperature: { warn: 60, crit: null }, ifErrors: { min: 10 } }, 'la temperatura gia\' scritta resta');
        assert.equal(w.temperatura, true, 'una soglia di temperatura gia\' scritta si mostra sempre, anche senza sensori: va potuta cambiare o togliere');
        const cambiata = await page.evaluate(() => {
          const inp = document.querySelector('details[data-section="floor-health"] input[data-key="warn"]');
          inp.value = '65'; inp.dispatchEvent(new Event('change', { bubbles: true }));
          return state.healthThresholds;
        });
        assert.deepEqual(cambiata, { temperature: { warn: 65, crit: null }, ifErrors: { min: 10 } }, 'scrivere la temperatura non cancella gli errori');
        w = await scrivi('');
        assert.deepEqual(w.stato, { temperature: { warn: 65, crit: null } }, 'svuotare gli errori non cancella la temperatura');
      } finally {
        await page.evaluate(() => { selType = null; selId = null; window._propsExplicit = false; if (state) delete state.healthThresholds; });
      }
    });

    // Le tolleranze di salute: il pannello del progetto (compatto), la TABELLA di tutti gli apparati (finestra) e il pannello «Tolleranza»
    // che si apre sulla riga che avvisa. Due Sync recitati (window.fetch, la risposta sceglie dall'IP dell'apparato): sidecar e progetto sono
    // quelli VERI; le tolleranze si scrivono dai campi VERI (change/input → app-health.js) e il giudizio si legge dal DOM e dal Drift.
    const _tolHelpers = () => {
      const ora = Date.now();
      const riga = (ifName, o) => Object.assign({ ifName, oper: 1, admin: 1, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0, fcs: 0, disc: 0 }, o || {});
      const sens = (sid, kind, label, value, unit) => ({ sid, kind, label, value, unit, state: 'ok', mib: 'ENTITY-SENSOR-MIB', oid: '1.3.6.1.2.1.99.1.1.1.4.' + sid.replace(/\D/g, ''), limLo: null, limHi: null });
      const sensori = () => [sens('ent:1001', 'temperature', 'CPU', 68, '°C'), sens('ent:1002', 'fan', 'Ventola 1', 4200, 'rpm')];
      const lettura = (at, upCs, gi1, gi2, conSensori) => ({ ok: true, at, upCs, rows: [riga('Gi1', gi1), riga('Gi2', gi2)], sensors: conSensori ? { rows: sensori(), via: ['entity-sensor'], pen: null, partial: false } : undefined });
      const giro = (risposte, nodi) => page.evaluate(async ([risposte, nodi]) => {
        setLang('it');
        const soglie = state && state.healthThresholds;
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        if (soglie) state.healthThresholds = soglie;   // le soglie sono del PROGETTO: un giro non le butta
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        for (const n of nodi) state.nodes.push(Object.assign({ x: 100, y: 100, ports: 8 }, n));
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const orig = window.fetch;
        window.fetch = (url, opts) => {
          const u = String(url);
          if (u.includes('/api/poll-health')) { const host = JSON.parse(opts.body).host; return Promise.resolve({ json: () => Promise.resolve(risposte[host]) }); }
          if (u.includes('/api/poll')) return Promise.resolve({ json: () => Promise.resolve({ ok: true, hostname: 'h', system: { sysDescr: 'x' }, interfaces: [] }) });
          return orig(url, opts);
        };
        try { await pollAllSNMP({ silent: true, dataOnly: true }); } finally { window.fetch = orig; }
        return true;
      }, [risposte, nodi]);
      const conSalvataggio = async (risposte, nodi) => {
        const [resp] = await Promise.all([
          page.waitForResponse((x) => x.url().includes('/history/health') && x.request().method() === 'PUT'),
          giro(risposte, nodi),
        ]);
        assert.equal(resp.status(), 200);
      };
      const snmp = (id, name, host, extra) => Object.assign({ id, type: 'switch', name, ip: host, integration: { driver: 'snmp-v2c', host, community: 'x' } }, extra || {});
      const doppio = async (nodi, lista) => {
        const prima = {}, dopo = {};
        for (const h of lista) {
          prima[h.host] = lettura(ora - 7200000, 1000000, {}, {}, h.sensore);
          dopo[h.host] = lettura(ora - 3600000, 1360000, { inErrors: 9 }, { outDiscards: 40 }, h.sensore);
        }
        await conSalvataggio(prima, nodi);
        await conSalvataggio(dopo, nodi);
      };
      // Il pannello del progetto, come lo apre l'utente.
      const progetto = (ridisegna = true) => page.evaluate((ridisegna) => {
        if (ridisegna) { selType = null; selId = null; window._propsExplicit = false; renderProps(); }
        const sez = document.querySelector('details[data-section="floor-health"]');
        if (!sez) return { sezione: false };
        return {
          sezione: true,
          righe: Array.from(sez.querySelectorAll('.tol-fr')).map((r) => ({ nome: r.querySelector('.tol-lb').firstChild.textContent.trim(), chiave: r.querySelector('input').dataset.key, valore: r.querySelector('input').value, unita: r.querySelector('.tol-un').textContent.trim(), spiega: (r.querySelector('.tol-info') || { getAttribute: () => '' }).getAttribute('data-tip') || '' })),
          eccezioni: Array.from(sez.querySelectorAll('.tol-ex')).map((e) => ({ id: e.querySelector('[data-act="tol-open"]').dataset.nid, nome: e.querySelector('b').textContent, sintesi: e.querySelector('small').textContent })),
          titoloEcc: (sez.querySelector('.tol-ex-h') || { textContent: '' }).textContent,
          bottone: (sez.querySelector('.tol-open-btn') || { textContent: '' }).textContent.trim(),
          anteprima: sez.querySelector('[data-ifh-prev="top"]').textContent,
          annidate: sez.querySelectorAll('details details').length,
          paragrafi: sez.querySelectorAll('.pl-note').length,
        };
      }, ridisegna);
      return { ora, riga, sens, lettura, giro, conSalvataggio, snmp, doppio, progetto };
    };

    await t.test('Tolleranze · pannello del progetto compatto e TABELLA di tutti gli apparati in DUE GRUPPI: letture accanto ai numeri, modifica sul posto (la riga cambia gruppo), filtri, azioni di gruppo, ↺ dentro il campo', async () => {
      const H = _tolHelpers();
      const { snmp, doppio, progetto } = H;
      const tabella = () => page.evaluate(() => {
        const q = (s, r) => (r || document).querySelector(s);
        const riga = (r) => ({
          id: r.dataset.nid, gruppo: r.closest('.tol-sec').dataset.grp, nome: q('.tol-nm b', r).textContent, sotto: q('.tol-nm small', r).textContent,
          campi: Array.from(r.querySelectorAll('input.tol-in')).map((i) => i.dataset.key + '=' + i.value + '|' + i.placeholder),
          proprio: Array.from(r.querySelectorAll('.tol-fl')).map((w) => w.classList.contains('own')),
          ritorni: Array.from(r.querySelectorAll('.tol-rs')).map((b) => !b.hidden),
          temp: q('.tol-c-temp', r).textContent.trim(), tempClasse: (q('.tol-c-temp span:last-child', r) || { className: '' }).className,
          ifc: q('.tol-c-if', r).textContent.trim(),
        });
        const righe = Array.from(document.querySelectorAll('#tol-body .tol-row')).map(riga).sort((a, b) => (a.id < b.id ? -1 : 1));
        const gruppi = {};
        for (const sec of document.querySelectorAll('#tol-body .tol-sec')) {
          const back = q('[data-act="tol-grp-back"]', sec), fo = q('[data-tol-follow]', sec);
          gruppi[sec.dataset.grp] = {
            ids: Array.from(sec.querySelectorAll('.tol-row')).map((r) => r.dataset.nid), titolo: q('.tol-sh b', sec).textContent, n: q('[data-tol-n]', sec).textContent,
            vuoto: !q('.tol-sempty', sec).hidden, segue: fo ? fo.textContent : null,
            imposta: q('[data-act="tol-grp-set"]', sec).textContent, impostaVisibile: !q('[data-act="tol-grp-set"]', sec).hidden,
            tornano: back ? !back.hidden : null, form: !q('.tol-sform', sec).hidden, applica: q('[data-act="tol-grp-apply"]', sec).textContent,
          };
        }
        const pj = q('#tol-body .tol-pj');
        return {
          aperta: document.getElementById('tol-overlay').classList.contains('open'),
          righe, gruppi,
          senzaSpunteNeBadge: document.querySelectorAll('#tol-body input[type="checkbox"], #tol-body .tol-chip-st, #tol-body .tol-reset, #tol-bulk').length === 0,
          progetto: pj ? { campi: Array.from(pj.querySelectorAll('input.tol-in')).map((i) => i.dataset.key + '=' + i.value) } : null,
          chip: Array.from(document.querySelectorAll('#tol-chips .tol-chip')).map((c) => ({ k: c.dataset.chip, n: Number(q('i', c).textContent), on: c.classList.contains('on') })),
          sub: document.getElementById('tol-sub').textContent,
          tipi: Array.from(document.querySelectorAll('#tol-type option')).map((o) => o.value),
        };
      });
      const apri = async () => { await page.evaluate(() => document.querySelector('details[data-section="floor-health"] .tol-open-btn').click()); await page.waitForFunction(() => document.querySelectorAll('#tol-body .tol-row').length > 0, null, { timeout: 5000 }); await new Promise((r) => setTimeout(r, 80)); };
      const scrivi = (sel, id, chiave, valore) => page.evaluate(([sel, id, chiave, valore]) => {
        const r = sel === 'riga' ? Array.from(document.querySelectorAll('#tol-body .tol-row')).find((x) => x.dataset.nid === id) : document.querySelector('#tol-body .tol-pj');
        const inp = r.querySelector('input[data-key="' + chiave + '"]');
        window.__tolInp = inp; inp.focus(); inp.value = valore; inp.dispatchEvent(new Event('change', { bubbles: true }));
        return { stessoCampo: document.contains(inp) && window.__tolInp === inp, focoRestato: document.activeElement === inp, valoreDopo: inp.value, stato: state.healthThresholds };
      }, [sel, id, chiave, valore]);
      const clic = (sel) => page.evaluate((sel) => document.querySelector(sel).click(), sel);
      const modulo = (grp, campi) => page.evaluate(([grp, campi]) => { const sec = document.querySelector('#tol-body .tol-sec[data-grp="' + grp + '"]'); for (const [k, v] of Object.entries(campi)) sec.querySelector('.tol-gin[data-key="' + k + '"]').value = v; }, [grp, campi]);
      const moduloValore = (grp, k) => page.evaluate(([grp, k]) => document.querySelector('#tol-body .tol-sec[data-grp="' + grp + '"] .tol-gin[data-key="' + k + '"]').value, [grp, k]);
      const cerca = (v) => page.evaluate((v) => { const q = document.getElementById('tol-q'); q.value = v; q.dispatchEvent(new Event('input', { bubbles: true })); }, v);
      const stato = () => page.evaluate(() => state.healthThresholds);
      try {
        // 0) Tre apparati di rete (swa e swc con un sensore a 68 °C, swb senza) e un server che non e' un apparato di rete (messi in ordine INVERSO).
        const nodi = [{ id: 'srv', type: 'server', name: 'SRV', ip: '10.8.8.24' }, snmp('swc', 'SWC', '10.8.8.23'), snmp('swb', 'SWB', '10.8.8.22'), snmp('swa', 'SWA', '10.8.8.21')];
        await doppio(nodi, [{ host: '10.8.8.21', sensore: true }, { host: '10.8.8.22', sensore: false }, { host: '10.8.8.23', sensore: true }]);
        await page.evaluate(() => { state.healthThresholds = { temperature: { warn: 60, crit: null }, ifErrors: { min: 10 } }; });

        // 1) Il pannello del progetto: TRE righe (nome con il «?», campo, unita'), niente fisarmoniche annidate e niente due paragrafi di
        //    spiegazione prima del primo campo (la spiegazione sta nel «?»), nessuna eccezione, il bottone che apre la tabella.
        let p = await progetto();
        assert.equal(p.sezione, true);
        assert.deepEqual(p.righe.map((r) => [r.chiave, r.valore, r.unita]), [['warn', '60', '°C'], ['crit', '', '°C'], ['ifmin', '10', 'in più']]);
        assert.ok(p.righe.every((r) => r.spiega.length > 40), 'ogni voce ha la sua spiegazione nel «?»');
        assert.equal(p.annidate, 0, 'niente elenco annidato nel pannello: gli apparati stanno nella tabella');
        assert.equal(p.paragrafi, 1, 'una riga di introduzione, non due paragrafi');
        assert.deepEqual(p.eccezioni, []);
        assert.equal(p.bottone, 'Tabella delle tolleranze (3)');
        assert.equal(p.anteprima, 'avviso 60 °C · errori da 10', 'il riassunto dice solo i numeri dichiarati: senza critica non scrive «—»');

        // 2) La tabella: solo gli apparati con una lettura (il server non c'e'), la lettura di adesso accanto ai numeri, il numero del progetto in
        //    grigio dentro i campi vuoti, la prima riga e' il progetto, e SOTTO due gruppi: nessuna eccezione, quindi tutti «Come il progetto».
        //    Niente spunte, niente etichetta in fondo alla riga, niente icona di ritorno fuori dai campi.
        await apri();
        let b = await tabella();
        assert.equal(b.aperta, true);
        assert.equal(b.senzaSpunteNeBadge, true, 'la tabella non ha caselle, etichette di stato ne\' barra di selezione');
        assert.deepEqual(b.righe.map((r) => r.id), ['swa', 'swb', 'swc']);
        assert.deepEqual(b.gruppi.own.ids, []);
        assert.deepEqual(b.gruppi.proj.ids, ['swa', 'swb', 'swc'], 'in ordine alfabetico');
        assert.equal(b.gruppi.own.titolo, 'Con tolleranza propria');
        assert.equal(b.gruppi.proj.titolo, 'Come il progetto');
        assert.equal(b.gruppi.own.n, 'apparati: 0');
        assert.equal(b.gruppi.proj.n, 'apparati: 3');
        assert.equal(b.gruppi.own.vuoto, true, 'un gruppo vuoto lo dice');
        assert.equal(b.gruppi.own.impostaVisibile, false, 'senza apparati non c\'e\' niente da impostare');
        assert.equal(b.gruppi.own.tornano, false);
        assert.equal(b.gruppi.proj.segue, 'seguono 60 · — · 10', 'i numeri del progetto, per chi non ne ha di propri');
        assert.equal(b.gruppi.proj.imposta, 'Imposta per tutti (3)…');
        assert.deepEqual(b.righe[0].campi, ['warn=|60', 'crit=|—', 'ifmin=|10']);
        assert.deepEqual(b.righe[0].proprio, [false, false, false]);
        assert.deepEqual(b.righe[0].ritorni, [false, false, false], 'il ↺ c\'e\' solo dove il numero e\' proprio');
        assert.equal(b.righe[0].temp, '68 °C');
        assert.match(b.righe[0].tempClasse, /tol-w/, '68 °C > avviso 60: ambra');
        assert.equal(b.righe[0].ifc, '1 con errori in aumento', '+9 su Gi1 sotto 10, +40 su Gi2 si');
        assert.equal(b.righe[1].temp, 'non pubblica sensori', 'senza sensori lo dice, non scrive «a posto»');
        assert.deepEqual(b.progetto.campi, ['warn=60', 'crit=', 'ifmin=10']);
        assert.match(b.sub, /Apparati: 3 · con eccezione: 0 · ultima lettura \d\d:\d\d/);
        assert.deepEqual(b.chip.map((c) => [c.k, c.n]), [['all', 3], ['own', 0], ['alert', 3], ['unread', 0]]);

        // 3) Un'eccezione di swa (avviso 70) si scrive SUL POSTO: il campo e' lo stesso e il fuoco resta li' anche se la riga CAMBIA GRUPPO
        //    (sale tra le eccezioni), la lettura non e' piu' ambra, il numero diventa «proprio» col suo ↺; il progetto non cambia.
        let w = await scrivi('riga', 'swa', 'warn', '70');
        assert.equal(w.stessoCampo, true, 'la tabella non si ridisegna: il campo, il Tab e lo scorrimento restano');
        assert.equal(w.focoRestato, true, 'spostata la riga, chi stava scrivendo ritrova il fuoco');
        assert.deepEqual(w.stato, { temperature: { warn: 60, crit: null }, ifErrors: { min: 10 }, nodes: { swa: { temperature: { warn: 70, crit: null } } } });
        b = await tabella();
        assert.match(b.righe[0].tempClasse, /tol-ok/, '68 < 70: non e\' piu\' in avviso');
        assert.equal(b.righe[0].gruppo, 'own');
        assert.deepEqual(b.gruppi.own.ids, ['swa']);
        assert.deepEqual(b.gruppi.proj.ids, ['swb', 'swc']);
        assert.equal(b.gruppi.own.n, 'apparati: 1');
        assert.equal(b.gruppi.proj.n, 'apparati: 2');
        assert.equal(b.gruppi.own.vuoto, false);
        assert.equal(b.gruppi.own.tornano, true);
        assert.equal(b.gruppi.proj.imposta, 'Imposta per tutti (2)…');
        assert.deepEqual(b.righe[0].campi, ['warn=70|60', 'crit=|—', 'ifmin=|10']);
        assert.deepEqual(b.righe[0].proprio, [true, false, false]);
        assert.deepEqual(b.righe[0].ritorni, [true, false, false]);
        assert.equal(b.righe[1].gruppo, 'proj');
        assert.match(b.sub, /con eccezione: 1/);
        assert.deepEqual(b.chip.map((c) => c.n), [3, 1, 3, 0]);

        // 4) Un valore UGUALE a quello del progetto non e' un'eccezione (segue il progetto): 60 su swb non scrive niente e la riga resta dov'e'.
        w = await scrivi('riga', 'swb', 'warn', '60');
        assert.equal(w.stato.nodes.swb, undefined);
        assert.equal(w.valoreDopo, '', 'il campo torna «come il progetto»: il 60 e\' in grigio');
        b = await tabella();
        assert.equal(b.righe[1].gruppo, 'proj');

        // 5) Annulla: UN passo per scrittura, e riscrivere lo stesso valore non sporca il progetto.
        const premi = (id) => page.evaluate((id) => { document.getElementById(id).click(); return state.healthThresholds; }, id);
        await page.evaluate(() => { _isDirty = false; });
        await scrivi('riga', 'swa', 'warn', '70');
        assert.equal(await page.evaluate(() => !!_isDirty), false, 'lo stesso valore non segna il progetto come modificato');
        let u = await premi('btn-undo');
        assert.equal(u.nodes, undefined, 'Annulla toglie l\'eccezione appena scritta');
        u = await premi('btn-redo');
        assert.deepEqual(u.nodes.swa, { temperature: { warn: 70, crit: null } });

        // 6) Un campo del PROGETTO (prima riga): cambia il numero in grigio di tutte le righe e quello scritto nel titolo del gruppo; le eccezioni restano.
        w = await scrivi('progetto', null, 'warn', '65');
        assert.equal(w.stato.temperature.warn, 65);
        assert.deepEqual(w.stato.nodes.swa, { temperature: { warn: 70, crit: null } });
        b = await tabella();
        assert.equal(b.righe[1].campi[0], 'warn=|65', 'il segnaposto segue il progetto');
        assert.equal(b.righe[2].campi[0], 'warn=|65');
        assert.deepEqual(b.progetto.campi, ['warn=65', 'crit=', 'ifmin=10']);
        assert.equal(b.gruppi.proj.segue, 'seguono 65 · — · 10');

        // 7) Filtri: «In avviso» (la temperatura sopra la sua tolleranza o interfacce in aumento), «Con eccezione», la ricerca per nome e per IP.
        //    I gruppi seguono i filtri: quello che non ha righe lo dice.
        await scrivi('riga', 'swb', 'ifmin', '100');   // +40 sotto 100: swb non e' piu' in avviso (senza sensori); ed e' un'eccezione: sale
        b = await tabella();
        assert.deepEqual(b.gruppi.own.ids, ['swa', 'swb'], 'sale al suo posto, in ordine');
        assert.deepEqual(b.gruppi.proj.ids, ['swc']);
        await clic('#tol-chips [data-chip="alert"]');
        b = await tabella();
        assert.deepEqual(b.righe.map((r) => r.id), ['swa', 'swc'], 'swb non ha niente in avviso');
        await clic('#tol-chips [data-chip="own"]');
        b = await tabella();
        assert.deepEqual(b.righe.map((r) => r.id), ['swa', 'swb']);
        assert.deepEqual(b.gruppi.proj.ids, []);
        assert.equal(b.gruppi.proj.vuoto, true);
        assert.equal(b.gruppi.proj.n, 'apparati: 0');
        await clic('#tol-chips [data-chip="all"]');
        await cerca('SWC');
        b = await tabella();
        assert.deepEqual(b.righe.map((r) => r.id), ['swc'], 'la ricerca ignora le maiuscole');
        await cerca('8.22');
        b = await tabella();
        assert.deepEqual(b.righe.map((r) => r.id), ['swb'], 'si cerca anche per IP');
        await cerca('non-esiste');
        assert.equal(await page.evaluate(() => document.querySelector('#tol-body .tol-empty').textContent), 'Nessun apparato con questi filtri.');
        assert.equal(await page.evaluate(() => document.querySelectorAll('#tol-body .tol-sec').length), 0, 'senza righe non restano gruppi vuoti');
        await cerca('');
        b = await tabella();
        assert.equal(b.righe.length, 3);
        assert.deepEqual(b.tipi, ['', 'switch'], 'i tipi sono quelli degli apparati in elenco');

        // 8) Azioni di gruppo, nell'intestazione: «Imposta per tutti (N)…» apre UN modulo alla volta (un secondo clic lo richiude); «Applica a N»
        //    scrive SOLO i campi riempiti, per tutti gli apparati del gruppo, in UN passo di Annulla; con niente di riempito non fa nulla.
        await clic('[data-act="tol-grp-set"][data-grp="proj"]');
        b = await tabella();
        assert.equal(b.gruppi.proj.form, true);
        assert.equal(b.gruppi.own.form, false);
        assert.equal(b.gruppi.proj.imposta, 'Imposta per tutti (1)…');
        assert.equal(b.gruppi.proj.applica, 'Applica a 1');
        await clic('[data-act="tol-grp-set"][data-grp="own"]');
        b = await tabella();
        assert.deepEqual([b.gruppi.own.form, b.gruppi.proj.form], [true, false], 'se ne apre uno alla volta');
        await clic('[data-act="tol-grp-set"][data-grp="own"]');
        b = await tabella();
        assert.equal(b.gruppi.own.form, false, 'un secondo clic sullo stesso bottone lo richiude');
        await clic('[data-act="tol-grp-set"][data-grp="proj"]');
        await clic('[data-act="tol-grp-apply"][data-grp="proj"]');   // niente di riempito
        b = await tabella();
        assert.equal(b.gruppi.proj.form, true, 'senza numeri il modulo resta aperto');
        assert.equal((await stato()).nodes.swc, undefined);
        await modulo('proj', { ifmin: '1' });
        await clic('[data-act="tol-grp-apply"][data-grp="proj"]');
        b = await tabella();
        assert.deepEqual(b.righe[2].campi, ['warn=|65', 'crit=|—', 'ifmin=1|10'], 'swc: «ogni aumento»');
        assert.equal(b.righe[2].gruppo, 'own', 'chi riceve un numero proprio sale tra le eccezioni');
        assert.deepEqual(b.gruppi.proj.ids, []);
        assert.equal(b.gruppi.proj.form, false, 'applicato, il modulo si chiude');
        assert.equal(await moduloValore('proj', 'ifmin'), '', 'e i suoi campi si svuotano');
        assert.equal((await stato()).nodes.swc.temperature, undefined, 'un campo lasciato vuoto non scrive e non cancella');
        // sul gruppo delle eccezioni: tutti e tre; la temperatura di swa (70) resta intatta
        await clic('[data-act="tol-grp-set"][data-grp="own"]');
        b = await tabella();
        assert.equal(b.gruppi.own.applica, 'Applica a 3');
        await modulo('own', { ifmin: '1' });
        await clic('[data-act="tol-grp-apply"][data-grp="own"]');
        b = await tabella();
        assert.deepEqual(b.righe[0].campi, ['warn=70|65', 'crit=|—', 'ifmin=1|10'], 'swa: «errori da» scritto, la sua temperatura (70) intatta');
        assert.deepEqual(b.righe[1].campi, ['warn=|65', 'crit=|—', 'ifmin=1|10'], 'swb: da 100 a «ogni aumento»');
        // «Annulla» chiude il modulo senza scrivere
        await clic('[data-act="tol-grp-set"][data-grp="own"]');
        await modulo('own', { warn: '99' });
        await clic('[data-act="tol-grp-cancel"][data-grp="own"]');
        b = await tabella();
        assert.equal(b.gruppi.own.form, false);
        assert.equal(await moduloValore('own', 'warn'), '', 'annullare svuota i campi: la prossima volta non resta un 99 dimenticato');
        assert.equal((await stato()).nodes.swa.temperature.warn, 70);
        // «Tutti tornano al progetto» vale per le righe MOSTRATE: cercando swb, solo lui torna al progetto
        await cerca('SWB');
        await clic('[data-act="tol-grp-back"]');
        await cerca('');
        b = await tabella();
        assert.deepEqual(b.gruppi.own.ids, ['swa', 'swc'], 'swa e swc non erano mostrati: tengono la loro eccezione');
        assert.equal(b.righe[1].gruppo, 'proj');
        assert.equal((await stato()).nodes.swb, undefined);

        // 9) Il ↺ dentro il campo: toglie QUEL numero dell'apparato (torna al progetto), gli altri restano; quando non ne resta nessuno la riga scende.
        await clic('#tol-body .tol-row[data-nid="swa"] .tol-rs[data-key="warn"]');
        b = await tabella();
        assert.deepEqual(b.righe[0].campi, ['warn=|65', 'crit=|—', 'ifmin=1|10']);
        assert.deepEqual(b.righe[0].ritorni, [false, false, true]);
        assert.equal(b.righe[0].gruppo, 'own', 'ha ancora «errori da»: resta tra le eccezioni');
        await clic('#tol-body .tol-row[data-nid="swa"] .tol-rs[data-key="ifmin"]');
        b = await tabella();
        assert.equal(b.righe[0].gruppo, 'proj', 'senza numeri propri torna a «Come il progetto»');
        assert.deepEqual(b.gruppi.own.ids, ['swc']);
        await clic('#tol-body .tol-row[data-nid="swc"] .tol-rs[data-key="ifmin"]');
        b = await tabella();
        assert.deepEqual(b.gruppi.own.ids, []);
        assert.equal(b.gruppi.own.vuoto, true);
        assert.equal((await stato()).nodes, undefined, 'tolta l\'ultima eccezione non resta niente');

        // 10) Chiusa la finestra il pannello del progetto mostra le eccezioni (con la tolleranza in chiaro), e il ritorno al progetto sta li' accanto.
        await scrivi('riga', 'swa', 'warn', '75');
        await scrivi('riga', 'swa', 'crit', '90');
        await scrivi('riga', 'swc', 'ifmin', '1');
        await clic('#tol-modal [data-act="tol-close"]');
        assert.equal(await page.evaluate(() => document.getElementById('tol-overlay').classList.contains('open')), false);
        p = await progetto(false);   // SENZA ridisegnarlo: e' la chiusura della finestra a riportare nel pannello quello che e' cambiato
        assert.deepEqual(p.eccezioni.map((e) => [e.id, e.nome, e.sintesi]), [['swa', 'SWA', 'avviso 75 · critica 90 °C'], ['swc', 'SWC', 'errori da 1 (ogni aumento)']]);
        assert.equal(p.titoloEcc, 'Eccezioni · 2apparati: 3');
        assert.equal(p.anteprima, 'eccezioni: 2 · avviso 65 °C · errori da 10', 'le eccezioni per prime: se la riga si taglia, si taglia in fondo');
        await page.evaluate(() => document.querySelector('details[data-section="floor-health"] .tol-ex-reset').click());
        p = await progetto();
        assert.deepEqual(p.eccezioni.map((e) => e.id), ['swc'], 'il ritorno al progetto toglie SOLO quella riga');
        // un clic sul nome apre la tabella sulla riga dell'apparato
        await page.evaluate(() => document.querySelector('details[data-section="floor-health"] .tol-ex-main').click());
        await new Promise((r) => setTimeout(r, 100));
        assert.equal(await page.evaluate(() => { const f = document.querySelector('#tol-body .tol-row.focus'); return f ? f.dataset.nid : null; }), 'swc');
        await clic('#tol-modal');   // un clic sulla finestra stessa
        assert.equal(await page.evaluate(() => document.getElementById('tol-overlay').classList.contains('open')), true, 'un clic DENTRO la finestra non la chiude');
        await page.evaluate(() => document.getElementById('tol-overlay').dispatchEvent(new MouseEvent('click', { bubbles: true })));
        assert.equal(await page.evaluate(() => document.getElementById('tol-overlay').classList.contains('open')), false, 'un clic sul fondo la chiude');

        // 11) Nessuna soglia orfana: un apparato cancellato perde la sua eccezione alla prossima scrittura.
        await page.evaluate(() => { state.nodes = state.nodes.filter((n) => n.id !== 'swc'); });
        await progetto();
        await apri();
        await scrivi('riga', 'swb', 'ifmin', '3');
        assert.deepEqual(Object.keys((await page.evaluate(() => state.healthThresholds)).nodes), ['swb'], 'swc non c\'e\' piu\': la sua eccezione non resta (swa era gia\' tornata al progetto)');
        await clic('#tol-modal [data-act="tol-close"]');
      } finally {
        await page.evaluate(() => { document.getElementById('tol-overlay').classList.remove('open'); selType = null; selId = null; window._propsExplicit = false; if (state) delete state.healthThresholds; });
      }
    });

    // (Questo flusso ha apparati SUOI — xa, xc — e IP suoi: la memoria della salute e' del progetto aperto e vive fra i flussi, e due letture con gli
    //  stessi contatori sullo stesso apparato direbbero «nessun aumento».)
    await t.test('Tolleranze · pannello «Tolleranza» sulla riga che avvisa: lettura su una scala, effetto scritto prima di applicare, portata (solo l\'apparato / il progetto), interfacce e riquadro della porta', async () => {
      const H = _tolHelpers();
      const { snmp, doppio } = H;
      const nodi = [snmp('xc', 'SWC', '10.8.7.23'), snmp('xa', 'SWA', '10.8.7.21')];
      // L'app ricorda una sezione aperta all'evento `toggle`, che arriva DOPO `d.open = true`: un ridisegno prima di allora la
      // ritrova chiusa (i testi si leggono ancora, ma un campo li' dentro non prende il fuoco). Quindi si aspetta l'evento.
      const apriScheda = (id, sezione) => page.evaluate(async ([id, sezione]) => {
        selType = 'node'; selId = id; window._propsExplicit = true; renderProps();
        const d = document.querySelector('details[data-section="' + sezione + '"]');
        if (d && !d.open) await new Promise((r) => { d.addEventListener('toggle', r, { once: true }); d.open = true; });
        return !!d;
      }, [id, sezione]);
      const pannello = () => page.evaluate(() => {
        const p = document.querySelector('[data-tolp]');
        if (!p) return null;
        const prev = p.previousElementSibling;
        return {
          titolo: p.querySelector('.tolp-h span').textContent,
          sotto: prev ? prev.textContent.replace(/\s+/g, ' ').trim() : '',
          ora: p.querySelector('.tolp-now').textContent.replace(/\s+/g, ' ').trim(),
          campi: Array.from(p.querySelectorAll('input')).map((i) => i.dataset.field + '=' + i.value + '|' + i.placeholder + '|min' + i.min),
          portata: Array.from(p.querySelectorAll('.tolp-seg button')).map((b) => b.textContent + (b.classList.contains('on') ? '*' : '')),
          eredita: p.querySelector('.tolp-mu').textContent,
          effetto: p.querySelector('[data-tolp-fx]').textContent,
          zone: Array.from(p.querySelectorAll('.tolp-z')).map((z) => z.className.replace('tolp-z ', '')),
          segni: Array.from(p.querySelectorAll('.tolp-lb')).map((l) => l.textContent),
          scala: !!p.querySelector('.tolp-bar'),
        };
      });
      // Il fuoco si chiede dopo un fotogramma e si riprova: su una macchina lenta (la CI) il pannello puo' essere ancora in transizione e il primo focus() non attacca.
      const scrivi = (campo, valore) => page.evaluate(async ([campo, valore]) => {
        const inp = document.querySelector('[data-tolp] input[data-field="' + campo + '"]');
        await new Promise((r) => requestAnimationFrame(() => r()));
        for (let i = 0; i < 5 && document.activeElement !== inp; i++) { inp.focus(); if (document.activeElement !== inp) await new Promise((r) => setTimeout(r, 60)); }
        inp.value = valore; inp.dispatchEvent(new Event('input', { bubbles: true }));
        return document.activeElement === inp;
      }, [campo, valore]);
      const clic = (sel) => page.evaluate((sel) => { document.querySelector(sel).click(); }, sel);
      const stato = () => page.evaluate(() => state.healthThresholds);
      try {
        await doppio(nodi, [{ host: '10.8.7.21', sensore: true }, { host: '10.8.7.23', sensore: true }]);
        await page.evaluate(() => { state.healthThresholds = { temperature: { warn: 60, crit: null }, ifErrors: { min: 10 } }; state.ports['xa-1'] = { status: 'active', ifName: 'Gi1' }; state.ports['xa-2'] = { status: 'active', ifName: 'Gi2' }; if (typeof _invalidateIdx === 'function') _invalidateIdx(); });

        // 1) Il bottone sta SOLO sulle righe di temperatura con un valore (non sulla ventola), e non apre niente da solo.
        assert.equal(await apriScheda('xa', 'sensors-health'), true);
        let r = await page.evaluate(() => Array.from(document.querySelectorAll('details[data-section="sensors-health"] .pl-item')).map((i) => [i.querySelector('.pl-k').textContent.trim(), !!i.querySelector('.tol-btn')]));
        assert.deepEqual(r, [['CPU', true], ['Ventola 1', false]]);
        assert.equal(await pannello(), null);

        // 2) Si apre SOTTO la riga: lettura di adesso su una scala, i due campi con il numero del progetto in grigio, la portata «solo questo apparato»,
        //    e l'effetto scritto PRIMA di applicare («68 sopra l'avviso 60: resta in avviso»).
        await clic('details[data-section="sensors-health"] .tol-btn');
        let p = await pannello();
        assert.equal(p.titolo, 'Tolleranza per SWA');
        assert.match(p.sotto, /^CPU/, 'sta sotto la riga che l\'ha aperto');
        assert.match(p.ora, /^CPU · ora 68 °C\s+letta alle \d\d:\d\d$/);
        assert.deepEqual(p.campi, ['warn=60|60|min-50', 'crit=|—|min-50']);
        assert.deepEqual(p.portata, ['Solo SWA*', 'Tutto il progetto']);
        assert.equal(p.eredita, 'Vuoto = come il progetto (avviso 60, critica —)');
        assert.equal(p.effetto, 'Effetto: SWA resta in avviso. Gli altri apparati non cambiano.');
        assert.deepEqual(p.zone, ['ok', 'warn'], 'a posto fino all\'avviso, poi avviso (nessuna critica)');
        assert.ok(p.segni.includes('ora 68') && p.segni.includes('60'));
        assert.equal(await page.evaluate(() => !!document.querySelector('details[data-section="sensors-health"] .tol-btn.on')), true, 'il bottone della riga aperta e\' acceso');

        // 3) Si scrive e l'effetto e la scala seguono SENZA ridisegnare (il campo tiene il fuoco): avviso 70 → «cambia: era in avviso, diventa a posto».
        assert.equal(await scrivi('warn', '70'), true, 'il campo tiene il fuoco');
        p = await pannello();
        assert.equal(p.effetto, 'Effetto: SWA cambia: era in avviso, diventa a posto. Gli altri apparati non cambiano.');
        assert.ok(p.segni.includes('70') && p.segni.includes('progetto 60'), 'sulla scala compare l\'avviso nuovo e quello del progetto');
        await scrivi('crit', '65');
        p = await pannello();
        assert.equal(p.effetto, 'Effetto: SWA cambia: era in avviso, diventa critico. Gli altri apparati non cambiano.', 'la critica (65) vince sull\'avviso (70)');
        assert.deepEqual(p.zone, ['ok', 'warn', 'crit']);
        assert.deepEqual(await stato(), { temperature: { warn: 60, crit: null }, ifErrors: { min: 10 } }, 'finche\' non si applica non si scrive niente');
        await scrivi('crit', '');
        await scrivi('warn', '70');

        // 4) La portata «Tutto il progetto»: la bozza resta, e l'effetto dice quanti apparati toccherebbe (swa e swc, senza tolleranza propria).
        await clic('[data-act="tolp-scope"][data-scope="project"]');
        p = await pannello();
        assert.deepEqual(p.portata, ['Solo SWA', 'Tutto il progetto*']);
        assert.deepEqual(p.campi, ['warn=70|60|min-50', 'crit=|—|min-50'], 'la bozza non si perde cambiando portata');
        assert.equal(p.effetto, 'Effetto: Vale per gli apparati senza tolleranza propria: 2. Con questi numeri, con un sensore sopra l\'avviso: 0.');
        await scrivi('warn', '65');
        p = await pannello();
        assert.equal(p.effetto, 'Effetto: Vale per gli apparati senza tolleranza propria: 2. Con questi numeri, con un sensore sopra l\'avviso: 2.', '68 supera 65: tutti e due i sensori sarebbero in avviso');
        await clic('[data-act="tolp-scope"][data-scope="node"]');

        // 5) Applica «solo SWA» con avviso 70: SWA ha la sua eccezione, SWC resta col progetto. Il pannello si chiude, la riga non e' piu' ambra.
        await scrivi('warn', '70');
        await clic('[data-act="tolp-apply"]');
        assert.equal(await pannello(), null);
        assert.deepEqual(await stato(), { temperature: { warn: 60, crit: null }, ifErrors: { min: 10 }, nodes: { xa: { temperature: { warn: 70, crit: null } } } });
        r = await page.evaluate(() => { const i = document.querySelector('details[data-section="sensors-health"] .pl-item'); return { avviso: i.classList.contains('warn'), testo: i.textContent.replace(/\s+/g, ' ') }; });
        assert.equal(r.avviso, false, '68 < 70: SWA non e\' piu\' in avviso');
        await apriScheda('xc', 'sensors-health');
        assert.equal(await page.evaluate(() => document.querySelector('details[data-section="sensors-health"] .pl-item').classList.contains('warn')), true, 'SWC ha ancora quella del progetto');

        // 6) Annulla: la bozza si butta e non si scrive niente. Cambiando apparato la bozza non lo segue.
        await clic('details[data-section="sensors-health"] .tol-btn');
        await scrivi('warn', '99');
        await clic('[data-act="tolp-close"].toolbar-btn');
        assert.equal(await pannello(), null);
        assert.equal((await stato()).nodes.xc, undefined);
        await clic('details[data-section="sensors-health"] .tol-btn');
        assert.notEqual(await pannello(), null);
        await apriScheda('xa', 'sensors-health');
        assert.equal(await pannello(), null, 'il pannello di SWC non segue la selezione su SWA');
        await apriScheda('xc', 'sensors-health');
        assert.equal(await pannello(), null, 'e tornando su SWC la bozza non c\'e\' piu\': si e\' chiusa cambiando apparato');
        await apriScheda('xa', 'sensors-health');

        // 7) Un valore UGUALE a quello del progetto, applicato a un apparato, TOGLIE la sua eccezione (torna a seguire il progetto).
        await clic('details[data-section="sensors-health"] .tol-btn');
        p = await pannello();
        assert.deepEqual(p.campi, ['warn=70|60|min-50', 'crit=|—|min-50'], 'la bozza parte dai numeri che valgono adesso per SWA');
        await scrivi('warn', '60');
        await clic('[data-act="tolp-apply"]');
        assert.equal((await stato()).nodes, undefined, 'warn 60 e\' quello del progetto: nessuna eccezione');

        // 8) Annulla (storia): UN passo per «Applica».
        await clic('details[data-section="sensors-health"] .tol-btn');
        await scrivi('warn', '72');
        await clic('[data-act="tolp-apply"]');
        assert.equal((await stato()).nodes.xa.temperature.warn, 72);
        await page.evaluate(() => document.getElementById('btn-undo').click());
        assert.equal((await stato()).nodes, undefined, 'un solo Annulla toglie l\'eccezione appena applicata');
        await page.evaluate(() => document.getElementById('btn-redo').click());

        // 9) Sull'INTERFACCIA: «Errori da» con il limite da 1 per l'apparato; l'effetto dice se la riga comparirebbe ancora.
        await apriScheda('xa', 'if-health');
        await clic('details[data-section="if-health"] .tol-btn');
        p = await pannello();
        assert.equal(p.titolo, 'Tolleranza per SWA');
        assert.match(p.ora, /^Gi2 · ora \+40 scarti out/);
        assert.deepEqual(p.campi, ['ifmin=10|10|min1']);
        assert.equal(p.scala, false, 'la scala e\' solo della temperatura');
        assert.equal(p.effetto, 'Effetto: Gi2 resta in elenco (+40 ≥ 10). Gli altri apparati non cambiano.');
        await scrivi('ifmin', '50');
        assert.equal((await pannello()).effetto, 'Effetto: Gi2 non comparirebbe più (+40 < 50). Gli altri apparati non cambiano.');
        await scrivi('ifmin', '1');
        assert.equal((await pannello()).effetto, 'Effetto: Gi2 comparirebbe a ogni aumento. Gli altri apparati non cambiano.');
        await clic('[data-act="tolp-scope"][data-scope="project"]');
        p = await pannello();
        assert.deepEqual(p.campi, ['ifmin=1|10|min2'], 'per il progetto «1» non e\' una soglia: il limite e\' 2');
        assert.equal(p.effetto, 'Effetto: Vale per gli apparati senza tolleranza propria: 2.');
        await clic('[data-act="tolp-scope"][data-scope="node"]');
        await clic('[data-act="tolp-apply"]');
        assert.deepEqual((await stato()).nodes.xa.ifErrors, { min: 1 });
        assert.equal(await page.evaluate(() => document.querySelector('details[data-section="if-health"] summary .props-collapsible-preview').textContent.trim()), '2 con errori in aumento', 'con «ogni aumento» compare anche Gi1 (+9)');

        // 10) Il riquadro della PORTA: la riga «Errori» ha lo stesso bottone, e il pannello si apre dentro il riquadro.
        await page.evaluate(() => { selType = 'port'; selId = 'xa-1'; window._propsExplicit = true; renderProps(); });
        await clic('#props-panel .if-health-port .tol-btn');
        p = await pannello();
        assert.equal(p.titolo, 'Tolleranza per SWA');
        assert.match(p.ora, /^Gi1 · ora \+9 errori in/);
        assert.equal(await page.evaluate(() => !!document.querySelector('#props-panel .if-health-port [data-tolp]')), true, 'sta DENTRO il riquadro della porta');
        await clic('[data-act="tolp-close"].toolbar-btn');
        assert.equal(await pannello(), null);

        // 11) «Tutti gli apparati…» apre la tabella sulla riga di QUELL'apparato.
        await apriScheda('xa', 'sensors-health');
        await clic('details[data-section="sensors-health"] .tol-btn');
        await clic('[data-tolp] [data-act="tol-open"]');
        await new Promise((x) => setTimeout(x, 150));
        assert.equal(await page.evaluate(() => { const f = document.querySelector('#tol-body .tol-row.focus'); return f ? f.dataset.nid : null; }), 'xa');
        assert.equal(await page.evaluate(() => document.getElementById('tol-overlay').classList.contains('open')), true);
        await clic('#tol-modal [data-act="tol-close"]');
      } finally {
        await page.evaluate(() => { document.getElementById('tol-overlay').classList.remove('open'); selType = null; selId = null; window._propsExplicit = false; if (state) delete state.healthThresholds; });
      }
    });

    await t.test('Salute nel pannello della PORTA: due righe corte col segno (dedotto, misurato), ambra solo se segnalata, nessuna per una porta pulita, e dalla scheda dell\'apparato un clic apre la porta', async () => {
      // Due Sync recitati (window.fetch): +9 errori in e +2 FCS su Gi1, +40 scarti out su Gi2, Gi3 pulita. Sidecar e progetto sono quelli VERI.
      // Il pannello della porta si apre come lo apre l'utente (selType/selId + renderProps) e si legge il DOM.
      const ora = Date.now();
      const riga = (ifName, o) => Object.assign({ ifName, oper: 1, admin: 1, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0, fcs: 0, disc: 0 }, o || {});
      // Gi7 non e' una porta del progetto (nessun `swp-7`): sale, ma la sua riga non puo' essere un collegamento.
      const salute = (at, upCs, gi1, gi2, gi7) => ({ ok: true, at, upCs, rows: [riga('Gi1', gi1), riga('Gi2', gi2), riga('Gi3'), riga('Gi7', gi7)] });
      const giro = (risposta) => page.evaluate(async (risposta) => {
        setLang('it');
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'swp', type: 'switch', name: 'SWP', x: 100, y: 100, ports: 8, ip: '10.8.8.12', integration: { driver: 'snmp-v2c', host: '10.8.8.12', community: 'x' } });
        state.ports['swp-1'] = { status: 'active', ifName: 'Gi1' };
        state.ports['swp-2'] = { status: 'active', ifName: 'Gi2' };
        state.ports['swp-3'] = { status: 'active', ifName: 'Gi3' };
        state.ports['swp-4'] = { status: 'active' };                   // nessun nome d'interfaccia: non si abbina a niente
        state.ports['swp-5'] = { status: 'active', ifName: 'Gi9' };    // un nome che la lettura non ha
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const orig = window.fetch;
        window.fetch = (url, opts) => {
          const u = String(url);
          if (u.includes('/api/poll-health')) return Promise.resolve({ json: () => Promise.resolve(risposta) });
          if (u.includes('/api/poll')) return Promise.resolve({ json: () => Promise.resolve({ ok: true, hostname: 'h', system: { sysDescr: 'x' }, interfaces: [] }) });
          return orig(url, opts);
        };
        try { await pollAllSNMP({ silent: true, dataOnly: true }); } finally { window.fetch = orig; }
        return true;
      }, risposta);
      const conSalvataggio = async (risposta) => {
        const [resp] = await Promise.all([
          page.waitForResponse((x) => x.url().includes('/history/health') && x.request().method() === 'PUT'),
          giro(risposta),
        ]);
        assert.equal(resp.status(), 200);
      };
      const porta = (pid) => page.evaluate((pid) => {
        selType = 'port'; selId = pid; window._propsExplicit = true; renderProps();
        const b = document.querySelector('#props-panel .if-health-port');
        if (!b) return null;
        const righe = Array.from(b.querySelectorAll('.pl-item')).map((e) => ({
          k: e.querySelector('.pl-k').textContent.trim(), v: e.querySelector('.pl-v').textContent.trim(), warn: e.classList.contains('warn'),
          tip: e.getAttribute('data-tip') || '', segni: Array.from(e.querySelectorAll('.cty-mark')).map((m) => m.className.replace('cty-mark ', '')),
          segnoConTip: Array.from(e.querySelectorAll('.cty-mark')).some((m) => m.hasAttribute('data-tip')),
        }));
        return { righe, testo: b.textContent, dentro: !!b.closest('details[data-section="port-live"]') };
      }, pid);
      const scheda = () => page.evaluate(() => {
        selType = 'node'; selId = 'swp'; window._propsExplicit = true; renderProps();
        const d = document.querySelector('details[data-section="if-health"]');
        if (!d) return null;
        const prova = document.createElement('span'); prova.style.color = 'var(--accent)'; document.body.appendChild(prova);
        const accento = getComputedStyle(prova).color; prova.remove();
        return {
          testo: d.textContent, accento,
          vaiA: Array.from(d.querySelectorAll('.pl-item[data-act="ifh-open-port"]')).map((e) => e.getAttribute('data-pid')).sort(),
          righe: Array.from(d.querySelectorAll('.pl-item')).map((e) => ({ nome: e.querySelector('.pl-k').textContent.trim(), link: e.getAttribute('data-act') === 'ifh-open-port', colore: getComputedStyle(e.querySelector('.pl-k')).color })),
        };
      });
      try {
        await conSalvataggio(salute(ora - 7200000, 1000000, {}, {}, {}));
        await conSalvataggio(salute(ora - 3600000, 1360000, { inErrors: 9, fcs: 2 }, { outDiscards: 40 }, { inErrors: 12 }));

        // 1) La porta Gi1: «Errori» (dedotto, ambra) e «Dall'avvio» (misurato). Il segno non ha un suggerimento SUO: lo ha la riga, e
        //    comincia dal grado; li' dentro c'e' tutto cio' che prima era scritto in paragrafi (intervallo dell'apparato, MIB).
        const p1 = await porta('swp-1');
        assert.ok(p1, 'il riquadro c\'e\': la porta ha un nome d\'interfaccia letto e un aumento');
        assert.equal(p1.dentro, true, 'la tile sta DENTRO la fisarmonica «Lettura dal vivo», non in un riquadro a parte');
        assert.equal(p1.righe.length, 2);
        assert.deepEqual([p1.righe[0].k, p1.righe[0].v, p1.righe[0].warn], ['Errori', '+9 errori in · +2 FCS', true]);
        assert.deepEqual([p1.righe[1].k, p1.righe[1].v, p1.righe[1].warn], ['Dall\'avvio', '9 errori in · 2 FCS', false]);
        assert.deepEqual(p1.righe[0].segni, ['cty-derived'], 'la differenza e\' DEDOTTA da due misure');
        assert.deepEqual(p1.righe[1].segni, ['cty-measured'], 'i totali sono MISURATI');
        assert.equal(p1.righe[0].segnoConTip || p1.righe[1].segnoConTip, false, 'un solo suggerimento per riga: il segno non ne ha uno dentro quello della riga');
        assert.match(p1.righe[0].tip, /^Dedotto — /);
        assert.match(p1.righe[0].tip, /intervallo 60 min \(tempo dell'apparato\)/, 'il confronto dice quanto e\' durato e su quale orologio');
        assert.match(p1.righe[0].tip, /IF-MIB/, 'e da dove viene');
        assert.match(p1.righe[1].tip, /^Misurato — /);
        assert.doesNotMatch(p1.testo, /Letto via SNMP|Confronto con la lettura|intervallo/, 'sulla porta niente frasi: stanno nel suggerimento');

        // 2) Una porta PULITA (Gi3), una senza nome d'interfaccia e una il cui nome la lettura non ha: nessuna riga, e nessuno «zero».
        for (const pid of ['swp-3', 'swp-4', 'swp-5']) assert.equal(await porta(pid), null, pid + ': niente riquadro');

        // 3) La soglia dell'utente (10): Gi1 (+9) resta visibile ma SPENTA — nel pannello della porta non si nasconde niente — e dice
        //    perche'; Gi2 (+40) e' ambra.
        await page.evaluate(() => { state.healthThresholds = { ifErrors: { min: 10 } }; });
        const sotto = await porta('swp-1');
        assert.equal(sotto.righe[0].warn, false, 'sotto soglia: non e\' ambra');
        assert.match(sotto.righe[0].tip, /Sotto la tua soglia \(meno di 10\): non segnalata/);
        assert.equal((await porta('swp-2')).righe[0].warn, true, 'sopra soglia: ambra');

        // 4) La scheda dell'apparato: solo le interfacce segnalate, una riga ciascuna, senza paragrafi; la riga e' un collegamento alla porta.
        let sc = await scheda();
        assert.deepEqual(sc.vaiA, ['swp-2'], 'con la soglia 10 il collegamento c\'e\' per Gi2 (Gi1 e\' sotto soglia, Gi7 non e\' una porta del progetto)');
        // Il nome dell'interfaccia si LEGGE come un collegamento (colore d'accento) solo dove lo e': Gi7 salita ma senza porta resta una riga semplice.
        const gi2 = sc.righe.find((r) => r.nome === 'Gi2'), gi7 = sc.righe.find((r) => r.nome === 'Gi7');
        assert.equal(gi2.link, true);
        assert.equal(gi2.colore, sc.accento, 'il nome di una riga che apre la porta e\' nel colore d\'accento');
        assert.ok(gi7, 'anche Gi7 e\' in elenco (e\' salita sopra soglia)');
        assert.equal(gi7.link, false, 'senza una porta nel progetto la riga non finge di aprire niente');
        assert.notEqual(gi7.colore, sc.accento, 'e non ha il colore di un collegamento');
        assert.doesNotMatch(sc.testo, /Confronto con la lettura|Letto via SNMP|Totali dall'avvio|Letto 2/, 'niente frasi sulla scheda: stanno nel suggerimento della riga');
        assert.match(sc.testo, /1 interfacce con un aumento sotto la tua soglia/, 'la nota sulle taciute resta: e\' un fatto, non una descrizione');
        await page.evaluate(() => { delete state.healthThresholds; });
        sc = await scheda();
        assert.deepEqual(sc.vaiA, ['swp-1', 'swp-2']);
        await page.evaluate(() => { document.querySelector('details[data-section="if-health"] .pl-item[data-act="ifh-open-port"][data-pid="swp-1"]').click(); });
        await page.waitForTimeout(400);   // renderAll() ridisegna al frame successivo (requestAnimationFrame), non subito
        const aperta = await page.evaluate(() => ({ tipo: selType, id: selId, riquadro: !!document.querySelector('#props-panel .if-health-port') }));
        assert.deepEqual(aperta, { tipo: 'port', id: 'swp-1', riquadro: true }, 'un clic sulla riga apre la porta, e la porta mostra le sue righe');

        // 5) Una lettura VECCHIA (oltre 6 ore) non e' lo stato di adesso: il riquadro della porta sparisce, e la scheda dell'apparato dice
        //    A VISTA quando e' stato letto (il resto, intervallo e totali, sta nei suggerimenti).
        await page.evaluate(() => { window.__dateNowVero = Date.now; const adesso = Date.now(); Date.now = () => adesso + 7 * 3600 * 1000; });
        try {
          assert.equal(await porta('swp-1'), null, 'lettura di 7 ore fa: niente riquadro sulla porta');
          const vecchia = await scheda();
          assert.match(vecchia.testo, /Letto \d/, 'la scheda dice quando e\' stato letto');
        } finally { await page.evaluate(() => { Date.now = window.__dateNowVero; }); }
      } finally {
        await page.evaluate(() => { selType = null; selId = null; window._propsExplicit = false; if (state) delete state.healthThresholds; });
      }
    });

    await t.test('Vicini: un vicino LLDP che non si sente piu\' dopo 3 letture SANE, mai per una lettura fallita, apparato muto = UN fatto, e riga informativa SOLO nella Verifica (nessuna scheda sull\'apparato)', async () => {
      // /api/poll, /api/poll-health e /api/topology si recitano (window.fetch); sidecar e progetto sono quelli VERI. La colla vera:
      // pollAllSNMP (Sync completo) → fase topologia → cache dei vicini → recordNeighbors → PUT nel sidecar → Drift. I vicini silenziosi si
      // vedono SOLO nella Verifica (decisione dell'utente: «lo lasciamo solo dentro a dashboard»): il pannello dell'apparato non ha una scheda.
      const AP ={ localPort: 'Gi1', remoteDevice: 'AP-1', remotePort: 'eth0', remoteMac: 'aa:bb:cc:00:00:01', remoteIP: '', protocol: 'LLDP' };
      const SW = { localPort: 'Gi2', remoteDevice: 'SW-X', remotePort: 'Gi0/24', remoteMac: 'aa:bb:cc:00:00:02', remoteIP: '', protocol: 'LLDP' };
      const giro = (topologia) => page.evaluate(async ([topologia]) => {
        setLang('it');
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'swn', type: 'switch', name: 'SWN', x: 100, y: 100, ports: 8, ip: '10.8.8.5', integration: { driver: 'snmp-v2c', host: '10.8.8.5', community: 'x' } });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const orig = window.fetch;
        window.fetch = (url, opts) => {
          const u = String(url);
          if (u.includes('/api/topology')) return Promise.resolve({ json: () => Promise.resolve(topologia) });
          if (u.includes('/api/poll-health')) return Promise.resolve({ json: () => Promise.resolve({ ok: false, error: 'stub' }) });
          if (u.includes('/api/poll')) return Promise.resolve({ json: () => Promise.resolve({ ok: true, hostname: 'h', system: { sysDescr: 'x' }, interfaces: [] }) });
          return orig(url, opts);
        };
        try { await pollAllSNMP({ silent: true }); } finally { window.fetch = orig; }
        return true;
      }, [topologia]);
      const topo = (neighbors) => ({ ok: true, hostname: 'SWN', neighbors, fdbTable: {}, arpTable: {}, fdbVlan: {}, wifiIfs: [], wifiNeighborMacs: [] });
      const conSalvataggio = async (topologia) => {
        const [resp] = await Promise.all([
          page.waitForResponse((x) => x.url().includes('/history/neighbors') && x.request().method() === 'PUT'),
          giro(topologia),
        ]);
        assert.equal(resp.status(), 200);
      };
      const leggi = () => page.evaluate(() => {
        selType = 'node'; selId = 'swn'; window._propsExplicit = true; renderProps();
        const d = document.querySelector('details[data-section="neighbors-health"]');
        const rep = _driftComputeFromDoc(_driftBuildDocSnapshot());
        return {
          card: !!d,
          drift: { n: rep.counts.neighborLost, azionabile: driftActionable(rep.counts),
                   righe: (rep.neighborLost || []).map((x) => ({ kind: x.kind, localIf: x.localIf, remoteName: x.remoteName, misses: x.misses, oid: x.oid, source: x.source, portState: x.portState })) },
        };
      });
      const sidecar = () => page.evaluate(async () => (await (await fetch('/api/projects/' + window.currentProjectId + '/history/neighbors')).json()).neighbors);
      try {
        // 1) Prima lettura: due vicini. Niente da confrontare: nessuna scheda, nessuna riga.
        await conSalvataggio(topo([AP, SW]));
        let r = await leggi();
        assert.equal(r.card, false, 'il pannello dell\'apparato non ha una scheda dei vicini');
        assert.equal(r.drift.n, 0, 'il primo giro non produce mai «spariti»');
        let sc = await sidecar();
        assert.equal(sc.nodes.swn.r.length, 2, 'due vicini nel sidecar');
        assert.ok(sc.nodes.swn.r.every(t => Array.isArray(t)), 'righe in tuple');

        // 2) L'AP non c'e' piu' per DUE letture sane: ancora niente (anti-flap di 3 letture).
        await conSalvataggio(topo([SW]));
        await conSalvataggio(topo([SW]));
        r = await leggi();
        assert.equal(r.card, false);
        assert.equal(r.drift.n, 0);

        // 3) UNA lettura che NON riesce non e' un silenzio: il conto dei mancati non si muove.
        await giro({ ok: false, error: 'timeout' });
        sc = await sidecar();
        const ap = (f) => f.nodes.swn.r.find(t => t[3] === 'AP-1');
        assert.equal(ap(sc)[7], 2, 'mancati ancora 2: la lettura fallita non conta');

        // 4) La terza lettura sana senza l'AP: una riga nella Verifica, INFORMATIVA, che non dice cosa e' successo al cavo.
        await conSalvataggio(topo([SW]));
        r = await leggi();
        assert.equal(r.card, false, 'i vicini silenziosi stanno SOLO nella Verifica: nessuna scheda sul pannello dell\'apparato');
        assert.equal(r.drift.n, 1);
        assert.equal(r.drift.azionabile, 0, 'informativa: non entra nel «da verificare»');
        assert.deepEqual(r.drift.righe.map(x => [x.kind, x.localIf, x.remoteName, x.misses, x.source, x.oid]), [['neighbor', 'Gi1', 'AP-1', 3, 'LLDP', '1.0.8802.1.1.2.1.4.1']]);

        // 5) Il vicino TORNA: la riga sparisce.
        await conSalvataggio(topo([AP, SW]));
        r = await leggi();
        assert.equal(r.card, false);
        assert.equal(r.drift.n, 0);

        // 6) L'apparato smette di riferire TUTTI i suoi vicini: dopo 3 letture sane e' UN fatto, non due righe.
        for (let i = 0; i < 3; i++) await conSalvataggio(topo([]));
        r = await leggi();
        assert.equal(r.card, false);
        assert.equal(r.drift.n, 1, 'UNA riga');
        assert.equal(r.drift.righe[0].kind, 'device');

        // 7) Il documento non porta niente della memoria dei vicini (la cache di sessione `topoCache` c'era gia', e non ha conteggi).
        const stato = await page.evaluate(() => JSON.stringify(state));
        assert.doesNotMatch(stato, /"misses"|neighborLost|"firstAt"/);
      } finally {
        await page.evaluate(() => { selType = null; selId = null; window._propsExplicit = false; });
      }
    });

    await t.test('lock manual-first: toggleNodeLock (IP/hostname) e togglePortVlanLock fissano/sbloccano il valore', async () => {
      const r = await page.evaluate(() => {
        try {
          const baseN = state.nodes.length;
          state.nodes.push({ id: 'n_lock', type: 'switch', name: 'LOCK-SW', ip: '10.9.9.9' });
          state.ports['n_lock-1'] = { vlan: 30 };
          if (typeof _invalidateIdx === 'function') _invalidateIdx();   // nodeById è lazy-indexed
          selType = 'node'; selId = 'n_lock';
          // IP: lock → ipManual true; unlock → false (riusa il flag manual-first)
          const ipBefore = !!nodeById('n_lock').ipManual;
          toggleNodeLock('ip'); const ipLocked = !!nodeById('n_lock').ipManual;
          toggleNodeLock('ip'); const ipUnlocked = !!nodeById('n_lock').ipManual;
          // hostname: lock → hostnameManual true
          toggleNodeLock('hostname'); const hnLocked = !!nodeById('n_lock').hostnameManual;
          // VLAN porta: lock → vlanOvr = VLAN live; unlock → rimosso
          const ovrBefore = state.ports['n_lock-1'].vlanOvr != null ? state.ports['n_lock-1'].vlanOvr : null;
          togglePortVlanLock('n_lock-1'); const ovrLocked = state.ports['n_lock-1'].vlanOvr != null ? state.ports['n_lock-1'].vlanOvr : null;
          togglePortVlanLock('n_lock-1'); const ovrUnlocked = state.ports['n_lock-1'].vlanOvr != null ? state.ports['n_lock-1'].vlanOvr : null;
          // render del pannello col lucchetto: non deve lanciare
          selType = 'node'; selId = 'n_lock'; renderProps();
          // cleanup (non inquinare i test successivi)
          state.nodes = state.nodes.filter(n => n.id !== 'n_lock');
          delete state.ports['n_lock-1'];
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          selType = null; selId = null; renderProps();
          return { ok: true, ipBefore, ipLocked, ipUnlocked, hnLocked, ovrBefore, ovrLocked, ovrUnlocked, restored: state.nodes.length === baseN };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso lock: ' + r.err);
      assert.equal(r.ipBefore, false);
      assert.equal(r.ipLocked, true, 'lock IP → ipManual true');
      assert.equal(r.ipUnlocked, false, 'unlock IP → ipManual false');
      assert.equal(r.hnLocked, true, 'lock hostname → hostnameManual true');
      assert.equal(r.ovrBefore, null);
      assert.equal(r.ovrLocked, 30, 'lock VLAN porta → vlanOvr = VLAN live (30)');
      assert.equal(r.ovrUnlocked, null, 'unlock VLAN porta → vlanOvr rimosso');
      assert.ok(r.restored, 'stato ripristinato dopo il test');
    });

    await t.test('manual-first: modificare a mano il nome fissa nameManual (Discovery non rinomina piu\')', async () => {
      const r = await page.evaluate(() => {
        try {
          const baseN = state.nodes.length;
          state.nodes.push({ id: 'n_nm', type: 'switch', name: 'SW-CORE', ip: '10.8.8.8' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          selType = 'node'; selId = 'n_nm';
          const before = !!nodeById('n_nm').nameManual;   // nodo nuovo: nessun pin (migrazione conservativa)
          // scrittura a mano dal pannello (data-change="update-n" data-nfield="name")
          updateN('name', 'SALA-CED');
          const afterSet = !!nodeById('n_nm').nameManual;
          const nameVal = nodeById('n_nm').name;
          // svuotare = sbloccare (torna a seguire l'auto-naming), come il campo Hostname
          updateN('name', '');
          const afterClear = !!nodeById('n_nm').nameManual;
          // percorso floor-id (pannello node-devices) → stesso flag
          updateFloorId('PIANO-2');
          const floorFlag = !!nodeById('n_nm').nameManual;
          // cleanup (non inquinare i test successivi)
          state.nodes = state.nodes.filter(n => n.id !== 'n_nm');
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          selType = null; selId = null; renderProps();
          return { ok: true, before, afterSet, nameVal, afterClear, floorFlag, restored: state.nodes.length === baseN };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso nameManual: ' + r.err);
      assert.equal(r.before, false, 'nodo nuovo: nameManual non impostato (migrazione conservativa)');
      assert.equal(r.afterSet, true, 'nome scritto a mano → nameManual true');
      assert.equal(r.nameVal, 'SALA-CED', 'il nome scritto a mano e\' applicato');
      assert.equal(r.afterClear, false, 'nome svuotato → nameManual false (sblocca)');
      assert.equal(r.floorFlag, true, 'updateFloorId con valore → nameManual true');
      assert.ok(r.restored, 'stato ripristinato dopo il test');
    });

    await t.test('app-drift presence-aware: cambio IP (stesso MAC) rilevato dal motore nel browser reale', async () => {
      // Test del motore puro nel browser (no state/render → niente inquinamento
      // della pagina condivisa). Il glue (_driftBuildDocSnapshot/_driftBuildSnmpSnapshot)
      // e l'azione driftApplyIpChange sono verificati a parte (unit + manuale su Test3).
      const r = await page.evaluate(() => {
        try {
          const rep = window.buildDriftReport(
            { observedMacs: [], reachabilityChecked: true, fdbObserved: false, presentNodeIds: {},
              macAtIp: { 'aa:bb:cc:00:00:30': '192.168.1.60', 'aa:bb:cc:00:00:31': '192.168.1.70' } },
            { macs: [
              { mac: 'AA:BB:CC:00:00:30', nodeId: 'srv', ip: '192.168.1.50', label: 'srv' },  // spostato
              { mac: 'AA:BB:CC:00:00:31', nodeId: 'pc',  ip: '192.168.1.70', label: 'pc'  },  // stesso IP
            ] }, [], {});
          return { ok: true, ipChanged: rep.counts.ipChanged, macOrphan: rep.counts.macOrphan,
            row: (rep.ipChanged[0] || null), applyOffWin: typeof window.driftApplyIpChange === 'undefined' };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore: ' + r.err);
      assert.ok(r.applyOffWin, 'ASSE B: driftApplyIpChange ritirata da window (data-act="drift-apply-ip", delegation)');
      assert.equal(r.ipChanged, 1, 'rilevato 1 cambio IP (srv .50→.60); il pc allo stesso IP non conta');
      assert.equal(r.macOrphan, 0, 'nessun assente: i MAC sono vivi in ARP');
      assert.equal(r.row && r.row.oldIp, '192.168.1.50', 'oldIp = IP documentato');
      assert.equal(r.row && r.row.newIp, '192.168.1.60', 'newIp = IP vivo in ARP');
    });

    await t.test('auto-rinnovo IP (DHCP) per MAC noto: opt-in + guard manual-first nel browser reale', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          // pcA: IP derivato dalla rete (ipManual false) → eleggibile al rinnovo.
          // pcB: IP fissato a mano (ipManual true) → NON deve essere toccato.
          const pcA = { id:'pcA', type:'pc', name:'pcA', ip:'192.168.1.50', mac:'AA:BB:CC:00:00:30', ipManual:false };
          const pcB = { id:'pcB', type:'pc', name:'pcB', ip:'192.168.1.70', mac:'AA:BB:CC:00:00:31', ipManual:true  };
          state.nodes.push(pcA, pcB);
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          const mkReport = () => ({ counts: { ipChanged: 2 }, ipChanged: [
            { key:'ipchg:aa:bb:cc:00:00:30', mac:'AA:BB:CC:00:00:30', oldIp:'192.168.1.50', newIp:'192.168.1.60', nodeId:'pcA', label:'pcA' },
            { key:'ipchg:aa:bb:cc:00:00:31', mac:'AA:BB:CC:00:00:31', oldIp:'192.168.1.70', newIp:'192.168.1.75', nodeId:'pcB', label:'pcB' },
          ] });
          // 1) toggle OFF → niente rinnovo
          state.autoIpRenew = false;
          window._driftReport = mkReport();
          const offApplied = window._driftAutoRenewIps();
          const offIpA = pcA.ip;
          // 2) toggle ON → rinnova solo pcA (ipManual false); pcB resta intatto + in tabella
          state.autoIpRenew = true;
          window._driftReport = mkReport();
          const onApplied = window._driftAutoRenewIps();
          return { ok:true, offApplied, offIpA, onApplied,
            ipA: pcA.ip, manualA: pcA.ipManual,
            ipB: pcB.ip, manualB: pcB.ipManual,
            rowsLeft: (window._driftReport.ipChanged || []).map(x => x.nodeId) };
        } catch (e) { return { ok:false, err:String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore: ' + r.err);
      assert.equal(r.offApplied, 0, 'toggle OFF: nessun IP rinnovato');
      assert.equal(r.offIpA, '192.168.1.50', 'toggle OFF: pcA mantiene il vecchio IP');
      assert.equal(r.onApplied, 1, 'toggle ON: rinnovato 1 solo IP (pcA); pcB è manuale');
      assert.equal(r.ipA, '192.168.1.60', 'pcA: IP aggiornato al valore vivo (DHCP)');
      assert.equal(r.manualA, false, 'pcA: resta derivato dalla rete');
      assert.equal(r.ipB, '192.168.1.70', 'pcB: IP manuale NON toccato (manual-first)');
      assert.equal(r.manualB, true, 'pcB: resta fissato a mano');
      assert.deepEqual(r.rowsLeft, ['pcB'], 'in tabella resta solo pcB (manuale, da revisionare)');
    });

    await t.test('app-topology-overlay migrato: legenda VLAN + render SVG overlay (buildTopoLines→_drawTopoPair) nel browser reale', async () => {
      const setup = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.racks = [{ id: 'rA', name: 'A', sizeU: 42, x: 120, y: 120 }, { id: 'rB', name: 'B', sizeU: 42, x: 480, y: 120 }];
          state.currentRack = 'rA';
          state.vlanColors = { 10: '#ff5555', 20: '#55ff55' };
          state.nodes = [
            { id: 'sA', type: 'switch', name: 'swA', rackId: 'rA', rackU: 1, sizeU: 1, ports: 8 },
            { id: 'sB', type: 'switch', name: 'swB', rackId: 'rB', rackU: 1, sizeU: 1, ports: 8 },
          ];
          state.ports = { 'sA-1': {}, 'sB-1': {} };
          state.links = [window._createLinkRecord ? window._createLinkRecord('sA-1', 'sB-1') : { id: 'l1', a: 'sA-1', b: 'sB-1' }];
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          window._topoData = null; window._topoVisible = true; window._viewMode = 'topology';
          renderAll();
          _renderTopoLegend();   // legenda VLAN (esposta)
          renderTopoOverlay();   // overlay coalesced (esposto)
          return { ok: true };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(setup.ok, 'setup overlay senza errori: ' + setup.err);
      // post-condizione osservabile (no timeout fisso): la linea topologia compare nell'SVG
      await page.waitForFunction(() => document.querySelectorAll('#topo-floor-overlay .tfl').length > 0, { timeout: 5000 });
      const r = await page.evaluate(() => ({
        legendPills: document.querySelectorAll('#topo-legend .topo-leg-vlan').length,
        legendVisible: document.getElementById('topo-legend').classList.contains('visible'),
        tflLines: document.querySelectorAll('#topo-floor-overlay .tfl').length,
        exposed: ['renderTopoOverlay', '_renderTopoLegend'].filter(f => typeof window[f] === 'function').length,
      }));
      assert.equal(r.legendPills, 2, '_renderTopoLegend rende 2 pillole VLAN (state.vlanColors via win)');
      assert.ok(r.legendVisible, 'la legenda topologia è marcata visibile');
      assert.ok(r.tflLines >= 1, 'renderTopoOverlay disegna ≥1 linea SVG (buildTopoLines→_drawTopoPair)');
      assert.equal(r.exposed, 2, 'renderTopoOverlay e _renderTopoLegend esposti su window');
    });

    await t.test('sotto-header: avviso "cavi non mostrati" (rack non piazzato) + click che piazza il rack e rivela la linea', async () => {
      const setup = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          // rA piazzato, rB NON piazzato (niente x/y) -> il cavo cross-rack non ha linea.
          state.racks = [{ id: 'rA', name: 'A', sizeU: 42, x: 120, y: 120 }, { id: 'rB', name: 'Sala CED', sizeU: 42 }];
          state.currentRack = 'rA';
          state.nodes = [
            { id: 'sA', type: 'switch', name: 'swA', rackId: 'rA', rackU: 1, sizeU: 1, ports: 8 },
            { id: 'sB', type: 'switch', name: 'swB', rackId: 'rB', rackU: 1, sizeU: 1, ports: 8 },
          ];
          state.ports = { 'sA-1': {}, 'sB-1': {} };
          state.links = [window._createLinkRecord ? window._createLinkRecord('sA-1', 'sB-1') : { id: 'l1', src: 'sA-1', dst: 'sB-1' }];
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          window._topoData = null; window._topoVisible = true; window._viewMode = 'topology';
          renderAll();
          if (typeof renderSubbar === 'function') renderSubbar();   // sotto-header sincrono (renderAll è rAF-coalesced)
          // Ripulisci l'overlay dai residui del test precedente: con rB non piazzato
          // nessuna coppia rack↔rack può formarsi, quindi resta a 0 linee.
          const ov = document.getElementById('topo-floor-overlay'); if (ov) ov.innerHTML = '';
          return { ok: true };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(setup.ok, 'setup senza errori: ' + setup.err);

      const before = await page.evaluate(() => {
        const pill = document.querySelector('#modern-subbar .msb-warn');
        return {
          pillText: pill ? (pill.textContent || '').trim() : null,
          pillKids: pill ? pill.children.length : 0,
          clickable: pill ? pill.getAttribute('role') : null,
          tflLines: document.querySelectorAll('#topo-floor-overlay .tfl').length,
          rBplaced: state.racks.find(r => r.id === 'rB').x !== undefined,
        };
      });
      assert.ok(before.pillKids > 0, 'il pill di avviso è presente (rack non piazzato)');
      assert.match(before.pillText, /cav/i, 'il pill nomina i cavi non mostrati');
      assert.equal(before.clickable, 'button', 'il pill è cliccabile (role=button)');
      assert.equal(before.tflLines, 0, 'nessuna linea topologia finché il rack non è sul piano');
      assert.equal(before.rBplaced, false, 'rB parte NON piazzato');

      // click reale sul pill -> _placeHiddenRacks piazza rB
      await page.evaluate(() => document.querySelector('#modern-subbar .msb-warn').click());
      await page.waitForFunction(() => document.querySelectorAll('#topo-floor-overlay .tfl').length > 0, { timeout: 5000 });

      const after = await page.evaluate(() => {
        const pill = document.querySelector('#modern-subbar .msb-warn');
        const rB = state.racks.find(r => r.id === 'rB');
        return {
          rBplaced: rB.x !== undefined && rB.y !== undefined,
          pillKids: pill ? pill.children.length : 0,
          tflLines: document.querySelectorAll('#topo-floor-overlay .tfl').length,
        };
      });
      assert.ok(after.rBplaced, 'dopo il click rB ha coordinate (piazzato sul piano)');
      assert.equal(after.pillKids, 0, 'il pill si svuota/collassa (niente più cavi nascosti)');
      assert.ok(after.tflLines >= 1, 'la linea topologia ora compare (rack piazzato)');
    });

    await t.test('presenza: i device ASSENTI (macOrphan del Drift) sono attenuati in planimetria (.node-absent)', async () => {
      const r = await page.evaluate(async () => {
        const raf = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          // endpoint floor deterministico (non strutturale → ramo .floor-node)
          const id = 'absent-test-pc';
          state.nodes.push({ id, type: 'pc', name: 'PC test', x: 60, y: 60, mac: 'aa:bb:cc:dd:ee:01' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          // Simula l'esito di una Verifica documentazione: questo device è ASSENTE.
          window._driftReport = { macOrphan: [{ key: 'mac:x', nodeId: id }] };
          renderAll(); await raf();   // renderAll è coalesced in rAF → aspetta il flush
          const sel = `.floor-node[data-id="${id}"]`;
          const absentMarked = !!document.querySelector(sel)?.classList.contains('node-absent');
          const othersGray = document.querySelectorAll('.floor-node.node-absent').length;
          // Guardia: se poi RISPONDE allo SNMP non deve restare grigio. La risposta
          // porta SEMPRE la sua data (ogni poll riuscito scrive snmpLastOk, app-snmp.js):
          // senza, «ha risposto» non è databile e non vale come «vivo ADESSO» — la
          // presenza segue la soglia di freschezza già usata dal LED del rack.
          Object.assign(state.nodes.find(n => n.id === id), { snmpStatus: 'ok', snmpLastOk: new Date().toISOString() });
          renderAll(); await raf();
          const stillAbsentAfterOk = !!document.querySelector(sel)?.classList.contains('node-absent');
          // cleanup: niente report → niente attenuazione
          window._driftReport = null;
          renderAll(); await raf();
          const absentAfterClear = document.querySelectorAll('.node-absent').length;
          return { ok: true, absentMarked, othersGray, stillAbsentAfterOk, absentAfterClear };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso presenza→grigio: ' + r.err);
      assert.ok(r.absentMarked, 'il device assente (macOrphan) riceve la classe .node-absent');
      assert.equal(r.othersGray, 1, 'solo il device assente è attenuato, non gli altri');
      assert.equal(r.stillAbsentAfterOk, false, 'se il device poi risponde allo SNMP (ok) NON resta grigio');
      assert.equal(r.absentAfterClear, 0, 'senza Drift report nessun device è attenuato');
    });

    await t.test('presenza: i device NON verificabili (unverified del Drift) sono marcati .node-unverified, non .node-absent', async () => {
      const r = await page.evaluate(async () => {
        const raf = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          const id = 'unver-test-pc';
          state.nodes.push({ id, type: 'pc', name: 'PC unver', x: 60, y: 60, mac: 'aa:bb:cc:dd:ee:02' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          // Esito Verifica: subnet non raggiunta → presenza NON confermabile (bucket unverified).
          window._driftReport = { macOrphan: [], unverified: [{ key: 'unver:x', nodeId: id }] };
          renderAll(); await raf();
          const sel = `.floor-node[data-id="${id}"]`;
          const el = document.querySelector(sel);
          const unverifiedMarked = !!el?.classList.contains('node-unverified');
          const notAbsent = !el?.classList.contains('node-absent');   // il rosso "assente" NON deve scattare
          window._driftReport = null;
          renderAll(); await raf();
          const clearedAfter = document.querySelectorAll('.node-unverified').length;
          return { ok: true, unverifiedMarked, notAbsent, clearedAfter };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso presenza→unverified: ' + r.err);
      assert.ok(r.unverifiedMarked, 'il device su subnet non raggiunta riceve la classe .node-unverified');
      assert.ok(r.notAbsent, 'un device unverified NON riceve .node-absent (grigio, non rosso)');
      assert.equal(r.clearedAfter, 0, 'senza Drift report nessun device è marcato non-verificabile');
    });

    await t.test('presenza sul RACK (P3): un rack device assente/non-verificabile mostra l\'overlay, distinto da snmp-err', async () => {
      const r = await page.evaluate(async () => {
        const raf = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.racks = [{ id: 'rP3', name: 'Rack P3', sizeU: 42 }]; state.currentRack = 'rP3';
          const id = 'rk-absent-sw';
          // rack device con IP+MAC e SNMP in errore: prima del fix restava solo "snmp-err",
          // senza mai dire "assente" anche quando il Drift lo sapeva (bucket macOrphan).
          state.nodes.push({ id, type: 'switch', name: 'SW-RK', rackId: 'rP3', rackU: 1, sizeU: 1, ports: 8, ip: '10.7.7.7', mac: 'aa:bb:cc:dd:ee:07', integration: { driver: 'snmp-v2c' }, snmpStatus: 'err' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          const sel = `.rack-device[data-id="${id}"]`;
          // ASSENTE confermato (macOrphan): overlay rosso, IN AGGIUNTA al bordo snmp-err
          window._driftReport = { macOrphan: [{ key: 'mac:x', nodeId: id }], unverified: [] };
          renderAll(); await raf();
          const el1 = document.querySelector(sel);
          const absentMarked = !!el1?.classList.contains('node-absent');
          const stillSnmpErr = !!el1?.classList.contains('snmp-err');   // lo stato SNMP resta distinto/visibile
          // Guardia: se poi RISPONDE allo SNMP (ok) l'overlay "assente" sparisce. La
          // risposta porta la sua data (ogni poll riuscito scrive snmpLastOk): un «ok»
          // non databile non vale come «vivo ADESSO», come già per il LED del rack.
          Object.assign(state.nodes.find(n => n.id === id), { snmpStatus: 'ok', snmpLastOk: new Date().toISOString() });
          renderAll(); await raf();
          const absentAfterOk = !!document.querySelector(sel)?.classList.contains('node-absent');
          // NON verificabile (unverified): grigio, non rosso
          state.nodes.find(n => n.id === id).snmpStatus = 'err';
          window._driftReport = { macOrphan: [], unverified: [{ key: 'unver:x', nodeId: id }] };
          renderAll(); await raf();
          const el2 = document.querySelector(sel);
          const unverifiedMarked = !!el2?.classList.contains('node-unverified');
          const notAbsent = !el2?.classList.contains('node-absent');
          // cleanup
          window._driftReport = null; renderAll(); await raf();
          const cleared = document.querySelectorAll('.rack-device.node-absent, .rack-device.node-unverified').length;
          return { ok: true, absentMarked, stillSnmpErr, absentAfterOk, unverifiedMarked, notAbsent, cleared };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso presenza rack: ' + r.err);
      assert.ok(r.absentMarked, 'il rack device assente (macOrphan) riceve .node-absent');
      assert.ok(r.stillSnmpErr, 'lo stato SNMP (snmp-err) resta visibile: presenza e poll sono segnali distinti');
      assert.equal(r.absentAfterOk, false, 'se poi risponde allo SNMP (ok) l\'overlay "assente" sparisce');
      assert.ok(r.unverifiedMarked, 'il rack device su subnet non raggiunta riceve .node-unverified');
      assert.ok(r.notAbsent, 'un rack device unverified NON riceve .node-absent (grigio, non rosso)');
      assert.equal(r.cleared, 0, 'senza Drift report nessun rack device è marcato');
    });

    await t.test('P4 retype = proposta: adotta applica e pinna il tipo suggerito; ignora lo scarta', async () => {
      const r = await page.evaluate(async () => {
        const raf = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          const id = 'p4-node';
          // nodo GIA' documentato come 'switch' con una PROPOSTA di retype a 'router'
          // (registrata dall'import, MAI applicata): possibleReplacement + identity-shift.
          state.nodes.push({ id, type: 'switch', name: 'CORE-1', ip: '10.4.4.4', ports: 24,
            possibleReplacement: true,
            discoveryConflicts: [{ type: 'identity-shift', oldType: 'switch', newType: 'router', source: 'snmp', confidence: 85 }] });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          window._propsExplicit = true; selType = 'node'; selId = id; renderProps(); await raf();
          const adoptBtn = document.querySelector('[data-act="adopt-retype"][data-nid="' + id + '"]');
          const dismissBtn = document.querySelector('[data-act="dismiss-retype"][data-nid="' + id + '"]');
          const shown = !!adoptBtn && !!dismissBtn && adoptBtn.dataset.type === 'router';
          const typeBefore = nodeById(id).type;
          if (adoptBtn) adoptBtn.click(); await raf();
          const nA = nodeById(id);
          const typeAfter = nA.type, pinned = !!nA.typeManual, flagCleared = !nA.possibleReplacement;
          const shiftCleared = !(Array.isArray(nA.discoveryConflicts) && nA.discoveryConflicts.some(c => c.type === 'identity-shift'));
          const rowGone = !document.querySelector('[data-act="adopt-retype"][data-nid="' + id + '"]');
          // IGNORA: un altro nodo con proposta → dismiss non cambia il tipo ne' pinna
          const id2 = 'p4-node2';
          state.nodes.push({ id: id2, type: 'pc', name: 'PC-X', ip: '10.4.4.5',
            possibleReplacement: true,
            discoveryConflicts: [{ type: 'identity-shift', oldType: 'pc', newType: 'nas', source: 'snmp', confidence: 60 }] });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          window._propsExplicit = true; selType = 'node'; selId = id2; renderProps(); await raf();
          const dBtn = document.querySelector('[data-act="dismiss-retype"][data-nid="' + id2 + '"]');
          if (dBtn) dBtn.click(); await raf();
          const n2 = nodeById(id2);
          const typeAfter2 = n2.type, flagCleared2 = !n2.possibleReplacement, notPinned2 = !n2.typeManual;
          // cleanup
          state.nodes = state.nodes.filter(n => n.id !== id && n.id !== id2);
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          window._propsExplicit = false; selType = null; selId = null; renderProps();
          return { ok: true, shown, typeBefore, typeAfter, pinned, flagCleared, shiftCleared, rowGone,
            typeAfter2, flagCleared2, notPinned2 };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso P4 retype: ' + r.err);
      assert.ok(r.shown, 'la proposta mostra Adotta/Ignora col tipo suggerito (router)');
      assert.equal(r.typeBefore, 'switch', 'prima il tipo documentato resta switch (proposta NON applicata)');
      assert.equal(r.typeAfter, 'router', 'Adotta applica il tipo suggerito');
      assert.ok(r.pinned, 'Adotta pinna il tipo (typeManual)');
      assert.ok(r.flagCleared, 'Adotta pulisce possibleReplacement');
      assert.ok(r.shiftCleared, 'Adotta rimuove la proposta identity-shift');
      assert.ok(r.rowGone, 'dopo l\'adozione la riga proposta sparisce');
      assert.equal(r.typeAfter2, 'pc', 'Ignora NON cambia il tipo');
      assert.ok(r.flagCleared2, 'Ignora pulisce possibleReplacement');
      assert.ok(r.notPinned2, 'Ignora non pinna il tipo');
    });

    await t.test('§93 un TIPO pinnato a mano non fa scattare «possibile sostituzione» a ogni scansione', async () => {
      // La prova sta sul percorso VERO: `importDiscovered()` del bundle, con la tabella
      // Scopri resa dal prodotto — non su una copia della condizione. Due nodi IDENTICI
      // tranne il pin, e la stessa riga scoperta su entrambi: l'unica differenza che
      // l'import vede e' il TIPO proposto dal classificatore. Chi non ha il pin e' la
      // CONTROPROVA — senza di lui un `return false` secco passerebbe il test.
      const r = await page.evaluate(async () => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0;
          // Documentati come `firewall`; brand e hostname UGUALI a quelli che la scansione
          // riporta, cosi' vendor/hostname (che sono misure) non hanno niente da dire.
          state.nodes.push({ id: 'pin1', type: 'firewall', typeManual: true, name: 'PF-PIN', hostname: 'pf-pin',
            ip: '10.93.0.1', brand: 'Netgate', ports: 4, rackId: 'rack_1', rackU: 30, sizeU: 1 });
          state.nodes.push({ id: 'free1', type: 'firewall', name: 'PF-FREE', hostname: 'pf-free',
            ip: '10.93.0.2', brand: 'Netgate', ports: 4, rackId: 'rack_1', rackU: 32, sizeU: 1 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();

          openDiscovery();
          // ⚠️ Le righe della PROVA PRECEDENTE sono ancora nel DOM: `_discRenderTable`
          // comincia con `_discCaptureUiState`, che le rilegge per `data-idx` e le
          // indicizza sull'array NUOVO — cosi' il tipo scelto su una riga di prima
          // finisce, per POSIZIONE, su un apparato che non c'entra. Qui la svuoto per
          // isolare la prova. ⚠️ NON e' solo un fatto del banco: `openDiscovery` e
          // `runDiscovery` azzerano `_discResults`/`_discSelMap`/`_discTypeMap` ma NON
          // la tabella, quindi la stessa cosa succede alla SECONDA scansione vera.
          // Difetto separato da questo, da curare a parte.
          document.getElementById('disc-tbody').innerHTML = '';
          window._discResults = [
            { ip: '10.93.0.1', hostname: 'pf-pin', alive: true, snmpReachable: true, deviceClass: 'switch',
              vendor: 'Netgate', sources: [{ id: 'snmp', label: 'SNMP' }], confidence: { score: 85, level: 'high' } },
            { ip: '10.93.0.2', hostname: 'pf-free', alive: true, snmpReachable: true, deviceClass: 'switch',
              vendor: 'Netgate', sources: [{ id: 'snmp', label: 'SNMP' }], confidence: { score: 85, level: 'high' } },
          ];
          _discRenderTable();
          // Seleziona tutto SENZA toccare il select-tipo: cosi' `_typeManual` della RIGA
          // resta falso e il tipo che arriva al merge e' la proposta del classificatore,
          // non una scelta fatta ora nel dialogo (che sarebbe manuale-su-manuale).
          const selall = document.getElementById('disc-selall');
          selall.checked = true; selall.dispatchEvent(new Event('change', { bubbles: true }));
          const proposti = [...document.querySelectorAll('#disc-tbody select.disc-type')].map(s => s.value);

          await importDiscovered();

          const shift = (n) => (Array.isArray(n.discoveryConflicts) ? n.discoveryConflicts : [])
            .filter(c => c && c.type === 'identity-shift');
          const pin = nodeById('pin1'), free = nodeById('free1');
          const out = { ok: true, proposti,
            pinType: pin.type, freeType: free.type,
            pinFlag: !!pin.possibleReplacement, freeFlag: !!free.possibleReplacement,
            pinShift: shift(pin).length, freeShift: shift(free).length,
            freeNewType: (shift(free)[0] || {}).newType || '' };
          closeDiscovery();
          return out;
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso import con tipo pinnato: ' + r.err);
      assert.deepEqual(r.proposti, ['switch', 'switch'], 'il classificatore propone «switch» su entrambe le righe: è la differenza che alzava la bandierina');
      assert.equal(r.pinType, 'firewall', 'il tipo pinnato non viene sovrascritto (manual-first, già garantito prima)');
      assert.equal(r.freeType, 'firewall', 'nemmeno quello non pinnato: la proposta resta una proposta');
      assert.equal(r.pinFlag, false, 'su un TIPO scelto a mano l\'import NON alza più «possibile sostituzione»: una decisione non è l\'indizio che l\'apparato è cambiato');
      assert.equal(r.pinShift, 0, 'e non registra nemmeno la proposta di ri-tipizzazione: sarebbe lo stesso rumore in un\'altra riga');
      assert.equal(r.freeFlag, true, 'CONTROPROVA: senza pin la bandierina si alza ancora — la guardia è mirata, non un interruttore generale');
      assert.equal(r.freeShift, 1, 'e la proposta viene registrata una volta sola');
      assert.equal(r.freeNewType, 'switch', 'col tipo suggerito leggibile dal pannello (Adotta/Ignora)');
    });

    await t.test('la riga di «Scopri» parla solo per sé: «Dividi» non sposta tipo e spunta sui vicini', async () => {
      // 🐞 La cattura dello stato UI leggeva il `data-idx` del DOM e ci indicizzava
      // l'array dei risultati di ADESSO. «Dividi» su una riga fusa fa uno splice IN
      // MEZZO all'array e ri-rende: da lì in giù ogni riga vecchia parlava per la
      // riga successiva, e la scelta dell'utente scivolava su un altro apparato.
      // Gesto VERO (clic sul badge, delegazione reale), non una chiamata di servizio.
      const r = await page.evaluate(async () => {
        const raf = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0;
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          openDiscovery();
          const mk = (ip, cls) => ({ ip, alive: true, pingReachable: true, snmpReachable: true,
            deviceClass: cls, hostname: '', sources: [{ id: 'snmp', label: 'SNMP' }],
            confidence: { score: 80, level: 'high' } });
          // La prima riga tiene una NIC fusa: è lei che porta il badge «Dividi».
          const fusa = mk('10.94.0.11', 'switch');
          const primo = mk('10.94.0.10', 'switch');
          primo._foldedRows = [fusa]; primo._mergeKey = 'serial:E2E-94';
          window._discResults = [primo, mk('10.94.0.12', 'printer'), mk('10.94.0.13', 'nas')];
          _discRenderTable();

          // ⚠️ La riga si identifica dall'IP che MOSTRA, non da un attributo che ho
          // aggiunto io: così la prova misura il comportamento e resta rossa, per il
          // motivo giusto, anche sul codice di prima.
          const perIp = () => { const o = {}; document.querySelectorAll('#disc-tbody tr.disc-r').forEach(tr => {
            o[(tr.querySelector('.disc-ip')?.textContent || '').trim()] = {
              tipo: tr.querySelector('.disc-type')?.value,
              spuntata: !!tr.querySelector('.disc-chk')?.checked }; }); return o; };

          // L'utente decide due cose sulle righe SOTTO quella fusa (eventi veri).
          const trs = [...document.querySelectorAll('#disc-tbody tr.disc-r')];
          const selC = trs[1].querySelector('.disc-type');
          selC.value = 'webcam'; selC.dispatchEvent(new Event('change', { bubbles: true }));
          const chkD = trs[2].querySelector('.disc-chk');
          chkD.checked = false; chkD.dispatchEvent(new Event('change', { bubbles: true }));
          const prima = perIp();

          // Il gesto: «Dividi» sulla riga fusa → splice a metà array + re-render.
          document.querySelector('#disc-tbody .disc-badge.fold[data-act="disc-fold-split"]').click();
          await raf();
          const dopo = perIp();
          closeDiscovery();
          return { ok: true, prima, dopo, righe: Object.keys(dopo).length };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso «Dividi»: ' + r.err);
      assert.equal(r.righe, 4, '«Dividi» rimette la NIC fusa come riga a sé (3 righe → 4)');
      assert.equal(r.prima['10.94.0.12'].tipo, 'webcam', 'prima: il tipo scelto a mano è sulla riga .12');
      assert.equal(r.dopo['10.94.0.12'].tipo, 'webcam', 'DOPO: il tipo scelto resta sulla riga .12, non scivola');
      assert.equal(r.dopo['10.94.0.11'].tipo, 'switch', 'la riga appena divisa NON eredita il tipo scelto sulla .12');
      assert.equal(r.prima['10.94.0.13'].spuntata, false, 'prima: la .13 è stata deselezionata');
      assert.equal(r.dopo['10.94.0.13'].spuntata, false, 'DOPO: la .13 è ancora deselezionata');
      assert.equal(r.dopo['10.94.0.12'].spuntata, true, 'e la .12 NON eredita la deselezione della .13');
    });

    await t.test('«Scopri» riaperto riparte da una tabella VUOTA (le righe di prima non parlano)', async () => {
      const r = await page.evaluate(() => {
        try {
          openDiscovery();
          window._discResults = [
            { ip: '10.94.1.10', alive: true, snmpReachable: true, deviceClass: 'switch', confidence: { score: 80, level: 'high' } },
          ];
          _discRenderTable();
          const primaRighe = document.querySelectorAll('#disc-tbody tr.disc-r').length;
          openDiscovery();   // riapertura: azzera risultati, mappe... e la tabella
          const dopoRighe = document.querySelectorAll('#disc-tbody tr.disc-r').length;
          closeDiscovery();
          return { ok: true, primaRighe, dopoRighe };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nella riapertura: ' + r.err);
      assert.equal(r.primaRighe, 1, 'la tabella aveva una riga');
      assert.equal(r.dopoRighe, 0, 'riaprendo «Scopri» la tabella è vuota: i risultati sono azzerati e le righe pure');
    });

    await t.test('«Scopri»: se NESSUNO risponde a SNMP la scansione lo dice, e lo zero si vede', async () => {
      // «Se c'è qualcosa che non va non si capisce perché non ci sono risultati»: il
      // caso è una scansione che trova host vivi e non ottiene una sola risposta SNMP
      // (community sbagliata, o SNMP spento). Prima: «3 dispositivi trovati» e nessun
      // segno — il chip SNMP a zero era NASCOSTO dal filtro dei chip.
      // Il percorso è quello vero: `runDiscovery()` del bundle, con /api/discover
      // sostituito da una risposta finta. Nessuna funzione interna chiamata a mano.
      const ROTTA = '**/api/discover';
      const rispostaConNRisposte = (conSnmp) => ({
        ok: true, total: 3,
        results: [1, 2, 3].map((i) => ({
          ip: '10.95.9.' + i, mac: '02:11:22:33:44:0' + i, alive: true, pingReachable: true,
          ...(conSnmp && i === 2 ? { snmpReachable: true, descr: 'Cisco IOS Software, Catalyst 2960' } : {}),
        })),
      });
      const scansiona = async (conSnmp) => {
        await page.route(ROTTA, async (route) => {
          await route.fulfill({ status: 200, contentType: 'application/json',
            body: JSON.stringify(rispostaConNRisposte(conSnmp)) });
        });
        const out = await page.evaluate(async () => {
          try {
            state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
            state.nodes.length = 0; state.links.length = 0;
            if (typeof _invalidateIdx === 'function') _invalidateIdx();
            openDiscovery();
            document.getElementById('disc-subnet').value = '10.95.9.0/29';
            const exp = document.getElementById('disc-expand-topology');
            if (exp) exp.checked = false;          // niente fase 2: qui interessa il messaggio
            await runDiscovery();
            const prog = document.getElementById('disc-progress');
            const chips = [...prog.querySelectorAll('.disc-summary-grid span')].map((s) => s.textContent.trim());
            const frase = prog.querySelector('.tm-warn');
            const out = { ok: true, testo: prog.textContent, chips,
              frase: frase ? frase.textContent.trim() : '' };
            closeDiscovery();
            return out;
          } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
        });
        await page.unroute(ROTTA);
        return out;
      };

      const muti = await scansiona(false);
      assert.ok(muti.ok, 'nessun errore nella scansione senza risposte SNMP: ' + muti.err);
      assert.ok(muti.chips.some((c) => /^0\s*SNMP$/.test(c)),
        'il chip «SNMP» si vede ANCHE a zero (era nascosto: è così che l\'assenza diventava invisibile). Chip letti: ' + muti.chips.join(' | '));
      assert.match(muti.frase, /SNMP/,
        'la scansione chiude con una frase sul silenzio SNMP, non solo con «3 dispositivi trovati»');
      assert.match(muti.frase, /3/, 'la frase porta quanti host sono vivi');
      // Due possibilità dichiarate, nessun verdetto: è la regola del motore del silenzio.
      assert.ok(/possibilit|possibilit/i.test(muti.frase) || /community/i.test(muti.frase),
        'la frase offre le due possibilità (community sbagliata / SNMP non attivo) senza scegliere: ' + muti.frase);

      const conUno = await scansiona(true);
      assert.ok(conUno.ok, 'nessun errore nella scansione con una risposta SNMP: ' + conUno.err);
      assert.equal(conUno.frase, '',
        'CONTROPROVA: se anche UNO risponde la frase NON compare — non è un avviso permanente');
      assert.ok(conUno.chips.some((c) => /^1\s*SNMP$/.test(c)),
        'e il chip SNMP conta la risposta vera. Chip letti: ' + conUno.chips.join(' | '));
    });

    await t.test('P5 conteggio porte manual-first: editare a mano pinna portsManual; la misura SNMP resta una proposta adottabile', async () => {
      const r = await page.evaluate(async () => {
        const raf = () => new Promise(res => requestAnimationFrame(() => requestAnimationFrame(res)));
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          // 1) editare a mano il conteggio porte (vero updateN, come il pannello) → pin
          const id = 'p5-sw';
          state.nodes.push({ id, type: 'switch', name: 'SW-P5', ip: '10.5.5.5', ports: 24 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          selType = 'node'; selId = id;
          const before = !!nodeById(id).portsManual;   // nodo nuovo: nessun pin (migrazione conservativa)
          updateN('ports', 24);                          // conferma il conteggio a mano
          const pinned = !!nodeById(id).portsManual;
          // 2) esito d'una sync su nodo pinnato: `ports` resta, la misura va in proposta
          //    (come lo scrive applyPollResult via lib/ports-reconcile.js).
          nodeById(id).portsMeasured = 28;
          window._propsExplicit = true; selType = 'node'; selId = id; renderProps(); await raf();
          const adoptBtn = document.querySelector('[data-act="adopt-ports"][data-nid="' + id + '"]');
          const proposalShown = !!adoptBtn;
          const portsBefore = nodeById(id).ports;
          // 3) Adotta → ports=28, proposta sparita, pin conservato
          if (adoptBtn) adoptBtn.click(); await raf();
          const nA = nodeById(id);
          const portsAfter = nA.ports, proposalGone = nA.portsMeasured == null, stillPinned = !!nA.portsManual;
          const rowGone = !document.querySelector('[data-act="adopt-ports"][data-nid="' + id + '"]');
          // 4) riscrivere a mano a >= misura pendente pulisce la proposta senza pannello
          const id2 = 'p5-sw2';
          state.nodes.push({ id: id2, type: 'switch', name: 'SW-P5b', ip: '10.5.5.6', ports: 24, portsManual: true, portsMeasured: 28 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          selType = 'node'; selId = id2;
          updateN('ports', 28);
          const n2 = nodeById(id2);
          const clearedByEdit = n2.portsMeasured == null && n2.ports === 28 && !!n2.portsManual;
          // cleanup
          state.nodes = state.nodes.filter(x => x.id !== id && x.id !== id2);
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          window._propsExplicit = false; selType = null; selId = null; renderProps();
          return { ok: true, before, pinned, proposalShown, portsBefore, portsAfter, proposalGone, stillPinned, rowGone, clearedByEdit };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso P5 porte: ' + r.err);
      assert.equal(r.before, false, 'nodo nuovo: portsManual non impostato (migrazione conservativa)');
      assert.ok(r.pinned, 'editare a mano il conteggio porte fissa portsManual');
      assert.ok(r.proposalShown, 'con portsMeasured il pannello mostra «Adotta porte rilevate»');
      assert.equal(r.portsBefore, 24, 'col pin la misura SNMP NON alza il conteggio dichiarato (resta 24)');
      assert.equal(r.portsAfter, 28, 'Adotta allinea il conteggio alla misura (28)');
      assert.ok(r.proposalGone, 'dopo l\'adozione la proposta portsMeasured sparisce');
      assert.ok(r.stillPinned, 'dopo l\'adozione il conteggio resta pinnato (valore deciso a mano)');
      assert.ok(r.rowGone, 'dopo l\'adozione la riga proposta sparisce dal pannello');
      assert.ok(r.clearedByEdit, 'riscrivere a mano il conteggio a >= misura pulisce la proposta');
    });

    await t.test('app-csv-import migrato: openCsvImport + previewCsv (con errore) + importCsvNodes nel browser reale', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.racks = [{ id: 'r1', name: 'Rack1', sizeU: 42 }]; state.currentRack = 'r1';
          if (typeof _invalidateIdx === 'function') _invalidateIdx();

          openCsvImport();
          const overlayOpen = document.getElementById('csv-overlay').classList.contains('open');
          const btnDisabledInit = document.getElementById('csv-import-btn').disabled === true;

          const csv = [
            'name,hostname,ip,type,rack,rackU,sizeU,ports',
            'sw-a,sw-a,10.0.0.1,switch,Rack1,1,1,24',
            'srv-b,,10.0.0.2,server,Rack1,2,1,4',
            ',no-name,10.0.0.3,switch,Rack1,3,1,8',
            'cam-c,,10.0.0.4,webcam,,,,',
          ].join('\n');
          const csvArea = document.getElementById('csv-textarea');
          csvArea.value = csv;
          // ASSE B change/input: la textarea porta data-input, il file-input data-change;
          // previewCsv/loadCsvFile NON sono più su window.
          const csvInputWired = csvArea.getAttribute('data-input') === 'csv-preview' && !csvArea.hasAttribute('oninput');
          const csvFileEl = document.getElementById('csv-file');
          const csvFileWired = csvFileEl.getAttribute('data-change') === 'csv-file' && !csvFileEl.hasAttribute('onchange');
          const csvGone = ['previewCsv', 'loadCsvFile'].every(n => typeof window[n] === 'undefined');
          csvArea.dispatchEvent(new Event('input', { bubbles: true }));   // input DELEGATO reale → previewCsv
          const previewVisible = document.getElementById('csv-preview').style.display !== 'none';
          const previewRows = document.querySelectorAll('#csv-preview-table tbody tr').length;
          const hasErrors = (document.getElementById('csv-errors').textContent || '').length > 0;
          const btnEnabledAfter = document.getElementById('csv-import-btn').disabled === false;

          const before = state.nodes.length;
          importCsvNodes();
          const imported = state.nodes.length - before;
          const overlayClosed = !document.getElementById('csv-overlay').classList.contains('open');

          return { ok: true, overlayOpen, btnDisabledInit, previewVisible, previewRows, hasErrors, btnEnabledAfter, imported, overlayClosed, csvInputWired, csvFileWired, csvGone };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso CSV: ' + r.err);
      assert.ok(r.overlayOpen, 'openCsvImport apre l\'overlay');
      assert.ok(r.btnDisabledInit, 'import disabilitato all\'apertura');
      assert.ok(r.csvInputWired, 'ASSE B: csv-textarea ha data-input="csv-preview" e nessun oninput');
      assert.ok(r.csvFileWired, 'ASSE B: csv-file ha data-change="csv-file" e nessun onchange');
      assert.ok(r.csvGone, 'ASSE B: previewCsv/loadCsvFile ritirate dal ponte (data-input/data-change)');
      assert.ok(r.previewVisible, 'l\'evento input delegato ha eseguito previewCsv (anteprima visibile)');
      assert.equal(r.previewRows, 4, 'anteprima rende 4 righe (inclusa quella con errore)');
      assert.ok(r.hasErrors, 'la riga senza name è segnalata come errore');
      assert.ok(r.btnEnabledAfter, 'import abilitato con righe valide');
      assert.equal(r.imported, 3, 'importCsvNodes crea 3 nodi (la riga senza name è scartata)');
      assert.ok(r.overlayClosed, 'importCsvNodes chiude l\'overlay');
    });

    await t.test('app-csv-import: una riga con un ip che NON è un indirizzo resta fuori e si dice', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.racks = [{ id: 'r1', name: 'Rack1', sizeU: 42 }]; state.currentRack = 'r1';
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          openCsvImport();
          // Il campo ip finisce nel pannello Management e in `integration.host`: un valore che non
          // e' un indirizzo (qui, markup) non deve entrare. Il CSV non ha virgolette: niente virgole nel valore.
          document.getElementById('csv-textarea').value = [
            'name,hostname,ip,type,rack,rackU,sizeU,ports',
            'sw-ok,,10.0.0.1,switch,Rack1,1,1,24',
            'sw-bad,,"><img src=x onerror=alert(1)>,switch,Rack1,2,1,24',
            'sw-v6,,2001:db8::1,switch,Rack1,3,1,24',
          ].join('\n');
          document.getElementById('csv-textarea').dispatchEvent(new Event('input', { bubbles: true }));
          const errors = document.getElementById('csv-errors').textContent || '';
          importCsvNodes();
          return { ok: true, errors, names: state.nodes.map(n => n.name), dump: JSON.stringify(state.nodes) };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso CSV: ' + r.err);
      assert.match(r.errors, /3/, 'la riga 3 (l\'ip non valido) è segnalata fra gli errori: ' + r.errors);
      assert.deepEqual(r.names.sort(), ['sw-ok', 'sw-v6'], 'entrano la riga con IPv4 e quella con IPv6; quella con markup no');
      assert.ok(!r.dump.includes('onerror'), 'nessun markup nel modello importato');
    });

    await t.test('campo IP del device: ciò che non è un indirizzo non entra nel modello, e lo dice', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0;
          state.nodes.push({ id: 'swIp', type: 'switch', name: 'SW-IP', x: 10, y: 10, ports: 24, ip: '10.0.0.5', ipManual: true });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          selType = 'node'; selId = 'swIp'; window._propsExplicit = true; renderProps();
          const campo = () => document.getElementById('props-panel').querySelector('[data-change="node-field-manual"][data-field="ip"]');
          const chiudiModale = () => {
            const ok = document.querySelector('#modal-overlay [data-act="modal-resolve"][data-val="1"]');
            if (ok) ok.click(); else document.getElementById('modal-overlay').classList.remove('open');
          };
          const scrivi = (v) => { const c = campo(); c.value = v; c.dispatchEvent(new Event('change', { bubbles: true })); };

          scrivi('"><img src=x onerror=alert(1)>');
          const dopoMarkup = { ip: state.nodes[0].ip, manual: state.nodes[0].ipManual,
            avviso: document.getElementById('modal-overlay').classList.contains('open'),
            testoAvviso: document.getElementById('modal-msg').textContent,
            campoTorna: campo() ? campo().value : null };
          chiudiModale();

          scrivi('switch-01');
          const dopoTesto = { ip: state.nodes[0].ip };
          chiudiModale();

          scrivi('10.0.0.6');
          const dopoValido = { ip: state.nodes[0].ip, manual: state.nodes[0].ipManual,
            avviso: document.getElementById('modal-overlay').classList.contains('open') };

          scrivi('fe80::1%eth0');   // IPv6 con zone-id: un indirizzo vero, deve passare
          const dopoV6 = { ip: state.nodes[0].ip };
          window._propsExplicit = false; selType = null; selId = null;
          return { ok: true, dopoMarkup, dopoTesto, dopoValido, dopoV6 };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore: ' + r.err);
      assert.equal(r.dopoMarkup.ip, '10.0.0.5', 'il markup NON entra nel modello: resta il valore di prima');
      assert.equal(r.dopoMarkup.manual, true, 'e il campo resta «scelto a mano» (non si è azzerato niente)');
      assert.ok(r.dopoMarkup.avviso, 'chi digita viene avvisato (il client è più severo del server)');
      assert.match(r.dopoMarkup.testoAvviso, /IP|indirizzo|address/i, 'l\'avviso dice di cosa si tratta: ' + r.dopoMarkup.testoAvviso);
      assert.equal(r.dopoMarkup.campoTorna, '10.0.0.5', 'il campo torna al valore salvato (renderAll)');
      assert.equal(r.dopoTesto.ip, '10.0.0.5', 'nemmeno un testo qualunque');
      assert.equal(r.dopoValido.ip, '10.0.0.6', 'un indirizzo vero passa');
      assert.equal(r.dopoValido.avviso, false, 'e senza avvisi');
      assert.equal(r.dopoV6.ip, 'fe80::1%eth0', 'un IPv6 con zone-id è un indirizzo vero');
    });

    await t.test('app-dhcp-import: i lease (file) alimentano il motore Verifica (cambio IP cross-VLAN)', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0;
          state.nodes.push({ id: 'pcX', type: 'pc', name: 'PC-X', x: 10, y: 10, ports: 1, mac: 'AA:BB:CC:DD:EE:01', ip: '10.0.0.50' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          window._dhcpLeases = null;

          const exposed = ['openDhcpImport', 'useDhcpLeases'].every(f => typeof window[f] === 'function');
          // ASSE B change/input: previewDhcp/loadDhcpFile fuori da window (data-input/data-change)
          const dhcpGone = ['previewDhcp', 'loadDhcpFile'].every(f => typeof window[f] === 'undefined');
          openDhcpImport();
          const overlayOpen = document.getElementById('dhcp-overlay').classList.contains('open');
          const useDisabledInit = document.getElementById('dhcp-use-btn').disabled === true;
          const dhcpFileEl = document.getElementById('dhcp-file');
          const dhcpFileWired = dhcpFileEl.getAttribute('data-change') === 'dhcp-file' && !dhcpFileEl.hasAttribute('onchange');

          // Lease CSV: pcX a un IP nuovo + un MAC sconosciuto. Niente reconcile qui:
          // i lease vanno in store._dhcpLeases e li usa il motore Drift.
          const dhcpArea = document.getElementById('dhcp-textarea');
          dhcpArea.value = [
            'ip,mac,hostname',
            '10.0.0.80,AA:BB:CC:DD:EE:01,pc-x',
            '10.0.0.82,DE:AD:BE:EF:00:09,ignoto',
          ].join('\n');
          const dhcpInputWired = dhcpArea.getAttribute('data-input') === 'dhcp-preview' && !dhcpArea.hasAttribute('oninput');
          dhcpArea.dispatchEvent(new Event('input', { bubbles: true }));   // input DELEGATO reale → previewDhcp
          const useEnabled = document.getElementById('dhcp-use-btn').disabled === false;
          useDhcpLeases();
          const stored = Array.isArray(window._dhcpLeases) ? window._dhcpLeases.length : 0;
          const overlayStillOpen = document.getElementById('dhcp-overlay').classList.contains('open');
          const sourcesCount = Array.isArray(state.dhcpSources) ? state.dhcpSources.length : 0;

          // Il motore usa i lease come fonte: macAtIp pieno + cambio IP per pcX,
          // senza alcun ARP (è il caso cross-VLAN dietro il firewall).
          const doc = _driftBuildDocSnapshot();
          const snmp = _driftBuildSnmpSnapshot(doc);
          const rep = buildDriftReport(snmp, doc, [], {});
          const ipchgX = (rep.ipChanged || []).find(x => x.nodeId === 'pcX');
          const udIgn = (rep.undocumented || []).find(x => String(x.mac || '').toUpperCase() === 'DE:AD:BE:EF:00:09');
          const out = { ok: true, exposed, dhcpGone, dhcpFileWired, dhcpInputWired, overlayOpen, useDisabledInit, useEnabled, stored, overlayStillOpen, sourcesCount,
            macAtIpX: snmp.macAtIp['aa:bb:cc:dd:ee:01'], reachChecked: snmp.reachabilityChecked,
            ipchgX: ipchgX ? ipchgX.newIp : '',
            udLabel: udIgn ? udIgn.label : '' };
          state.dhcpSources = []; window._dhcpLeases = null;   // non lasciare fonti/lease ai test successivi
          if (typeof closeDhcpImport === 'function') closeDhcpImport();   // chiudi l'overlay: aperto intercetterebbe i click dei test a gesto reale
          { const _ov = document.getElementById('dhcp-overlay'); if (_ov) _ov.classList.remove('open'); }
          return out;
        } catch (e) { return { ok: false, err: String(e && e.message || e) }; }
      });
      assert.ok(r.ok, 'nessun errore: ' + r.err);
      assert.ok(r.exposed, 'openDhcpImport/useDhcpLeases esposte dal bundle');
      assert.ok(r.dhcpGone, 'ASSE B: previewDhcp/loadDhcpFile ritirate dal ponte (data-input/data-change)');
      assert.ok(r.dhcpFileWired, 'ASSE B: dhcp-file ha data-change="dhcp-file" e nessun onchange');
      assert.ok(r.dhcpInputWired, 'ASSE B: dhcp-textarea ha data-input="dhcp-preview" e nessun oninput');
      assert.ok(r.overlayOpen, 'openDhcpImport apre l\'overlay');
      assert.ok(r.useDisabledInit, '"Aggiungi" disabilitato all\'apertura');
      assert.ok(r.useEnabled, 'l\'evento input delegato ha eseguito previewDhcp ("Aggiungi" abilitato)');
      assert.equal(r.stored, 2, 'Aggiungi accumula i lease nella cache store._dhcpLeases');
      assert.equal(r.sourcesCount, 1, 'Aggiungi crea una fonte persistita in state.dhcpSources');
      assert.ok(r.overlayStillOpen, 'Aggiungi NON chiude l\'overlay (si possono aggiungere altre fonti)');
      assert.equal(r.macAtIpX, '10.0.0.80', 'il lease entra in macAtIp del motore (cross-VLAN, senza ARP)');
      assert.ok(r.reachChecked, 'i lease contano come osservabilità');
      assert.equal(r.ipchgX, '10.0.0.80', 'il motore Drift rileva il cambio IP dal lease');
      assert.match(r.udLabel, /ignoto/, 'la riga non-documentata da lease mostra l\'hostname del lease: ' + r.udLabel);
    });

    await t.test('app-dhcp-import: pull live (driver-pack) → carica i lease per la Verifica', async () => {
      const r = await page.evaluate(async () => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          window._dhcpLeases = null;
          // openDhcpImport interroga /api/dhcp-drivers (server reale, pack presente in
          // vendor/) → la sezione live compare e i vendor sono popolati.
          await openDhcpImport();
          const exposed = ['fetchDhcpLive'].every(f => typeof window[f] === 'function');
          // ASSE B change: il select vendor è delegato (data-change), updateDhcpVendorFields fuori da window
          const vendorEl = document.getElementById('dhcp-live-vendor');
          const vendorWired = vendorEl.getAttribute('data-change') === 'dhcp-vendor' && !vendorEl.hasAttribute('onchange');
          const vendorGone = typeof window.updateDhcpVendorFields === 'undefined';
          const liveShown = document.getElementById('dhcp-live-section').style.display !== 'none';
          // Pack-aware (come test/dhcp-drivers.test.js): senza driver-pack
          // (server/dhcp-drivers/vendor/ è gitignored → assente in CI / repo pubblico)
          // la sezione live NON compare. Il pull live è feature locale/a pagamento → salta.
          if (!liveShown) {
            if (typeof closeDhcpImport === 'function') closeDhcpImport();
            { const _ov = document.getElementById('dhcp-overlay'); if (_ov) _ov.classList.remove('open'); }
            return { ok: true, exposed, vendorWired, vendorGone, liveShown: false, noPack: true };
          }
          const vendorCount = document.getElementById('dhcp-live-vendor').options.length;
          const cred2hidden = document.getElementById('dhcp-cred2-wrap').style.display === 'none';
          // Stub solo la POST dei lease (il driver vero lo proviamo su HW reale).
          const _origFetch = window.fetch;
          window.fetch = async () => ({ json: async () => ({ ok: true, format: 'api:fortigate', count: 1, leases: [{ mac: 'AA:BB:CC:DD:EE:0A', ip: '10.0.0.90', hostname: 'pc-l', state: 'active' }] }) });
          document.getElementById('dhcp-live-host').value = '192.168.1.1';
          document.getElementById('dhcp-live-cred1').value = 'tok';
          await fetchDhcpLive();
          const useEnabled = document.getElementById('dhcp-use-btn').disabled === false;
          useDhcpLeases();
          window.fetch = _origFetch;
          const stored = Array.isArray(window._dhcpLeases) ? window._dhcpLeases.length : 0;
          const storedIp = stored ? window._dhcpLeases[0].ip : '';
          state.dhcpSources = []; window._dhcpLeases = null;   // non lasciare fonti/lease ai test successivi
          if (typeof closeDhcpImport === 'function') closeDhcpImport();   // chiudi l'overlay: aperto intercetterebbe i click dei test a gesto reale
          { const _ov = document.getElementById('dhcp-overlay'); if (_ov) _ov.classList.remove('open'); }
          return { ok: true, exposed, vendorWired, vendorGone, liveShown, vendorCount, cred2hidden, useEnabled, stored, storedIp };
        } catch (e) { return { ok: false, err: String(e && e.message || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso live: ' + r.err);
      assert.ok(r.exposed, 'fetchDhcpLive esposta dal bundle');
      assert.ok(r.vendorWired, 'ASSE B: dhcp-live-vendor ha data-change="dhcp-vendor" e nessun onchange');
      assert.ok(r.vendorGone, 'ASSE B: updateDhcpVendorFields ritirata dal ponte (data-change)');
      if (r.noPack) return;   // CI/repo pubblico: nessun driver-pack → pull live non applicabile (degradazione: resta file/incolla)
      assert.ok(r.liveShown, 'la sezione live compare (driver-pack presente in vendor/)');
      assert.ok(r.vendorCount >= 1, 'vendor popolati dal server');
      assert.ok(r.cred2hidden, 'FortiGate: un solo campo credenziale (cred2 nascosto)');
      assert.ok(r.useEnabled, '"Usa nella Verifica" abilitato dopo il pull');
      assert.equal(r.stored, 1, 'useDhcpLeases mette il lease live in store._dhcpLeases');
      assert.equal(r.storedIp, '10.0.0.90', 'IP corretto dal pull live');
    });

    await t.test('app-auth migrato: API esposte + toggle menu/overlay (DOM, no backend) + var-ify _currentUser', async () => {
      const r = await page.evaluate(() => {
        try {
          // 1) le funzioni pubbliche ANCORA su window (expose dal bundle). ASSE B: i
          // menu utente/report + l'INTERO modale «Utenti e accessi»/«Cambia password»
          // sono passati a event delegation → NON più su window.
          const fns = ['initAuth','toggleImpExpMenu','closeImpExpMenu'];
          const allFns = fns.every(n => typeof window[n] === 'function');
          // ASSE B: queste sono DELEGATE (data-act) o interne → ritirate dal ponte.
          // Include il cluster modale utenti/token/password migrato in questo giro.
          const delegatedGone = ['doLogout','toggleUserMenu','closeUserMenu','openUserManager',
            'openChangePassword','toggleReportMenu','closeReportMenu',
            'closeUserManager','umSwitchTab','umLoadUsers','umCreateUser','umToggleRole',
            'umDeleteUser','tkLoadTokens','tkCreateToken','tkRevokeToken','tkCopyToken',
            'closeChangePassword','umChangePassword']
            .every(n => typeof window[n] === 'undefined');
          // _applyRoleUI è interno → NON deve essere esposto
          const internalHidden = typeof window._applyRoleUI === 'undefined';

          // 2) toggle deterministico del menu utente via click DELEGATO su #btn-user (data-act)
          const dd = document.getElementById('user-dropdown');
          dd.style.display = 'none';
          const closed = dd.style.display === 'none';
          document.getElementById('btn-user').click();
          const opened = dd.style.display === 'block';
          document.getElementById('btn-user').click();
          const reclosed = dd.style.display === 'none';

          // 3) overlay cambio password: apre via voce data-act, chiude via click
          // DELEGATO sul bottone «X» (data-act="chpwd-close") — tutto il modale è
          // ora delegato, closeChangePassword non è più su window.
          document.querySelector('[data-act="change-password"]').click();
          const ovOpen = document.getElementById('chpwd-overlay').style.display === 'flex';
          document.querySelector('[data-act="chpwd-close"]').click();
          const ovClosed = document.getElementById('chpwd-overlay').style.display === 'none';

          // 4) var-ify: _currentUser è una proprietà globale leggibile BARE dai file legacy
          // (qui in page-scope, come fa app-core.js apiFetch con `_currentUser?.role`)
          window._currentUser = { id: 7, username: 'tester', role: 'viewer' };
          const bareRead = _currentUser && _currentUser.username;

          return { ok: true, allFns, delegatedGone, internalHidden, closed, opened, reclosed, ovOpen, ovClosed, bareRead };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso auth: ' + r.err);
      assert.ok(r.allFns, 'le funzioni auth ancora classiche sono esposte su window');
      assert.ok(r.delegatedGone, 'ASSE B: toggle/voci menu utente+report ritirati dal ponte (data-act)');
      assert.ok(r.internalHidden, '_applyRoleUI resta interno (non esposto)');
      assert.ok(r.closed, 'stato iniziale: dropdown utente chiuso');
      assert.ok(r.opened, 'click delegato su #btn-user apre il dropdown');
      assert.ok(r.reclosed, 'secondo click delegato richiude il dropdown');
      assert.ok(r.ovOpen, 'la voce "Cambia password" (data-act) apre l\'overlay');
      assert.ok(r.ovClosed, 'closeChangePassword chiude l\'overlay');
      assert.equal(r.bareRead, 'tester', '_currentUser leggibile BARE (var-ify su window) per i file legacy');
    });

    await t.test('avviso «password generata»: lo accende SOLO il server, il dialogo usa la rotta del proprio cambio e lo spegne', async () => {
      // Qui l'auth e' bypassata (DEV_NO_AUTH): /api/auth/me risponde con passwordGenerated:false. Si finge la risposta
      // del server (e quella di /api/auth/password) sostituendo `fetch`, e si pilota la pagina VERA coi click delegati.
      const r = await page.evaluate(async () => {
        const realFetch = window.fetch;
        const calls = [];
        const UTENTE = { id: 0, username: 'dev', role: 'admin' };
        let meBody = { ok: true, user: UTENTE, version: '2.14.0', passwordGenerated: true };
        let pwdReply = { ok: true };
        window.fetch = (u, o) => {
          calls.push({ url: String(u), method: (o && o.method) || 'GET', body: (o && o.body) || null });
          if (u === '/api/auth/me') return Promise.resolve({ ok: true, json: () => Promise.resolve(meBody) });
          if (u === '/api/auth/password') return Promise.resolve({ ok: true, json: () => Promise.resolve(pwdReply) });
          return realFetch(u, o);
        };
        const notice = document.getElementById('pwd-notice');
        const shown = () => notice.classList.contains('show') && getComputedStyle(notice).display !== 'none';
        const msg = document.getElementById('chpwd-msg');
        const pausa = () => new Promise(res => setTimeout(res, 60));
        const apriEInvia = async () => {
          notice.querySelector('[data-act="change-password"]').click();
          const aperto = document.getElementById('chpwd-overlay').style.display === 'flex';
          document.getElementById('chpwd-old').value = 'vecchia-pwd';
          document.getElementById('chpwd-new').value = 'nuova-pwd-1';
          document.getElementById('chpwd-confirm').value = 'nuova-pwd-1';
          calls.length = 0;
          document.querySelector('[data-act="chpwd-submit"]').click();
          await pausa();
          return aperto;
        };
        const out = {};
        try {
          out.inizialeSpento = !shown();

          // 1) tutto cio' che non e' `true` lascia l'avviso spento (campo assente = server piu' vecchio)
          out.nonVero = [];
          for (const v of [false, undefined, null, 'true', 1, 0, '']) {
            meBody = { ok: true, user: UTENTE, version: '2.14.0', passwordGenerated: v };
            await window.initAuth();
            out.nonVero.push(shown());
          }

          // 2) il server dice `true`: l'avviso compare, fra la testata e il sotto-header, senza far uscire i pannelli
          meBody = { ok: true, user: UTENTE, version: '2.14.0', passwordGenerated: true };
          await window.initAuth();
          out.acceso = shown();
          const nr = notice.getBoundingClientRect();
          out.sopra = document.querySelector('header').getBoundingClientRect().bottom <= nr.top + 0.5;
          out.sotto = document.getElementById('modern-subbar').getBoundingClientRect().top >= nr.bottom - 0.5;
          out.dentro = document.getElementById('workspace').getBoundingClientRect().bottom <= innerHeight + 0.5;
          out.testo = notice.querySelector('.pwd-notice-msg').textContent.trim();

          // 3) la X lo nasconde fino al prossimo caricamento (initAuth lo riaccende: non c'e' memoria)
          notice.querySelector('[data-act="pwd-notice-dismiss"]').click();
          out.chiuso = !shown();
          await window.initAuth();
          out.ritorna = shown();

          // 4) «Cambia password» apre il dialogo; l'invio usa la rotta del PROPRIO cambio e basta
          out.dialogoAperto = await apriEInvia();
          out.chiamate = calls.filter(c => c.url.startsWith('/api/auth/')).map(c => c.method + ' ' + c.url);   // le altre richieste della pagina (sondaggi) non c'entrano
          const corpo = calls.find(c => c.url === '/api/auth/password');
          out.corpo = corpo && JSON.parse(corpo.body);
          out.msgOk = msg.textContent;
          out.msgOkClasse = msg.className;
          out.spentoDopo = !shown();
          document.querySelector('[data-act="chpwd-close"]').click();

          // 5) il server rifiuta (password attuale errata): messaggio del server, avviso ancora acceso
          await window.initAuth();
          pwdReply = { ok: false, error: 'Password attuale errata' };
          await apriEInvia();
          out.msgKo = msg.textContent;
          out.msgKoClasse = msg.className;
          out.ancoraAcceso = shown();
          document.querySelector('[data-act="chpwd-close"]').click();
        } finally {
          window.fetch = realFetch;
          await window.initAuth();   // di nuovo la risposta vera del bypass: avviso spento
          out.finale = !shown();
        }
        return out;
      });
      assert.equal(r.inizialeSpento, true, 'col bypass dell\'auth (nessun flag) l\'avviso e\' spento');
      assert.deepEqual(r.nonVero, [false, false, false, false, false, false, false], 'solo `passwordGenerated === true` accende l\'avviso');
      assert.equal(r.acceso, true, 'il server dice true → l\'avviso compare');
      assert.ok(r.sopra && r.sotto, 'sta fra la testata e il sotto-header');
      assert.ok(r.dentro, 'i pannelli non escono dallo schermo: la fascia toglie altezza, non li copre');
      assert.match(r.testo, /password generata al primo avvio/, 'dice quale password');
      assert.equal(r.chiuso, true, 'la X lo nasconde');
      assert.equal(r.ritorna, true, 'senza memoria: al prossimo caricamento il server lo riaccende');
      assert.equal(r.dialogoAperto, true, 'il tasto dell\'avviso apre il dialogo «Cambia password»');
      assert.deepEqual(r.chiamate, ['POST /api/auth/password'],
        'il dialogo chiama SOLO la rotta del proprio cambio: niente login «di controllo», niente PUT /api/auth/users (da amministratore, e azzera la sessione di chi lo chiama)');
      assert.deepEqual(r.corpo, { currentPassword: 'vecchia-pwd', newPassword: 'nuova-pwd-1' });
      assert.equal(r.msgOk, 'Password aggiornata');
      assert.match(r.msgOkClasse, /\bok\b/);
      assert.equal(r.spentoDopo, true, 'cambiata la password, l\'avviso si spegne');
      assert.equal(r.msgKo, 'Password attuale errata', 'l\'errore e\' quello del server');
      assert.match(r.msgKoClasse, /\berr\b/);
      assert.equal(r.ancoraAcceso, true, 'un cambio fallito non spegne l\'avviso');
      assert.equal(r.finale, true, 'ripristino: avviso spento');
    });

    await t.test('ASSE B: modale editor protocolli + modale topo-crawl + tooltip topologia via event delegation', async () => {
      const r = await page.evaluate(() => {
        try {
          // 1) le fn dei DUE modali + del tooltip sono fuori da window (delegate);
          //    restano gli ENTRY (_openMgmtProtoEditor dal pannello golden, openTopoCrawl)
          //    e gli handler del pannello proprieta (golden: _mgmtRow/_openMgmt/_updateMgmtRow).
          const gone = ['_closeMgmtProtoEditor','_resetMgmtProtoEditor','_addMgmtProto',
            '_deleteMgmtProto','_updateMgmtProtoField','closeTopoCrawl','_closeTopoCrawlOverlayClick',
            'runTopoCrawl','importTopoCrawl','_createTopoLink','navigateToRack']
            .every(n => typeof window[n] === 'undefined');
          const entriesKept = ['_openMgmtProtoEditor','openTopoCrawl','_mgmtRow','_openMgmt','_updateMgmtRow']
            .every(n => typeof window[n] === 'function');

          // 2) EDITOR PROTOCOLLI (modale non-golden): apri via entry su window.
          _openMgmtProtoEditor();
          const ov = document.getElementById('mgmt-proto-overlay');
          const opened = ov.style.display === 'flex';
          const tb = document.getElementById('mgmt-proto-tbody');
          const n0 = tb.querySelectorAll('tr').length;
          // add (click delegato)
          ov.querySelector('[data-act="mgmt-proto-add"]').click();
          const nAfterAdd = tb.querySelectorAll('tr').length;
          // input delegato: modifica la label dell'ULTIMA riga
          const lastLabel = tb.querySelector('tr:last-child input[data-field="label"]');
          lastLabel.value = 'ZTEST';
          lastLabel.dispatchEvent(new Event('input', { bubbles: true }));
          // re-render (add) e verifica che 'ZTEST' sia sopravvissuto → l'input handler ha scritto in MGMT_PROTOCOLS
          ov.querySelector('[data-act="mgmt-proto-add"]').click();
          const rows = tb.querySelectorAll('tr');
          const persisted = rows[rows.length - 2].querySelector('input[data-field="label"]').value === 'ZTEST';
          // delete (click delegato) x2 → torna a n0 (ripristina stato/localStorage)
          tb.querySelector('tr:last-child [data-act="mgmt-proto-del"]').click();
          tb.querySelector('tr:last-child [data-act="mgmt-proto-del"]').click();
          const nRestored = tb.querySelectorAll('tr').length;
          // close (click delegato)
          ov.querySelector('[data-act="mgmt-proto-close"]').click();
          const mgmtClosed = ov.style.display === 'none';

          // 3) MODALE TOPO-CRAWL: apri via entry, guardia backdrop.
          openTopoCrawl();
          const tov = document.getElementById('topodisc-overlay');
          const tOpen = tov.classList.contains('open');
          // click DENTRO (input seme) → NON chiude (ev.target !== overlay)
          document.getElementById('td-seed').dispatchEvent(new MouseEvent('click', { bubbles: true }));
          const stillOpenInner = tov.classList.contains('open');
          // click sull'overlay stesso → chiude (nessun crawl in corso)
          tov.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          const tClosedBackdrop = !tov.classList.contains('open');

          // 4) TOOLTIP topologia (#topo-tip, reso da _showTopoTip): i bottoni portano data-act
          //    e l'id in data-pairkey/data-rack (nessun onclick inline).
          const tip = document.getElementById('topo-tip');
          if (typeof _showTopoTip === 'function') {
            _showTopoTip({ clientX: 100, clientY: 100 },
              { protocol: 'Manual', confirmed: false, srcName: 'A', dstName: 'B',
                edges: [], pairKey: 'pk|1', rackAId: 'rA', rackBId: 'rB' });
          }
          const createBtn = tip.querySelector('[data-act="topo-create-link"]');
          const navBtns = tip.querySelectorAll('[data-act="topo-nav-rack"]');
          const tipWired = !!createBtn && createBtn.dataset.pairkey === 'pk|1'
            && navBtns.length === 2 && navBtns[0].dataset.rack === 'rA'
            && !createBtn.getAttribute('onclick');
          if (typeof _hideTopoTip === 'function') _hideTopoTip();

          return { ok: true, gone, entriesKept, opened, n0, nAfterAdd, persisted, nRestored,
            mgmtClosed, tOpen, stillOpenInner, tClosedBackdrop, tipWired };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso modali topologia/management: ' + r.err);
      assert.ok(r.gone, 'ASSE B: 11 fn dei modali/tooltip ritirate dal ponte');
      assert.ok(r.entriesKept, 'entry (_openMgmtProtoEditor/openTopoCrawl) + handler golden proprieta restano su window');
      assert.ok(r.opened, '_openMgmtProtoEditor apre il modale editor');
      assert.equal(r.nAfterAdd, r.n0 + 1, 'click delegato "aggiungi" crea una riga');
      assert.ok(r.persisted, 'input delegato scrive in MGMT_PROTOCOLS (la label sopravvive al re-render)');
      assert.equal(r.nRestored, r.n0, 'due click delegati "elimina" ripristinano il conteggio');
      assert.ok(r.mgmtClosed, 'click delegato "chiudi" chiude il modale editor');
      assert.ok(r.tOpen, 'openTopoCrawl apre il modale');
      assert.ok(r.stillOpenInner, 'guardia backdrop: click DENTRO il modale non chiude');
      assert.ok(r.tClosedBackdrop, 'guardia backdrop: click sull\'overlay chiude (nessun crawl in corso)');
      assert.ok(r.tipWired, 'tooltip topologia: bottoni con data-act + id in data-pairkey/data-rack, nessun onclick');
    });

    await t.test('app-search-zoom-rack migrato: search globale + zoom + gestione rack (switch/move) nel browser reale', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0;
          state.racks = [{ id: 'rA', name: 'Rack A', sizeU: 42 }, { id: 'rB', name: 'Rack B', sizeU: 42 }];
          state.currentRack = 'rA';
          state.nodes.push({ id: 'n1', type: 'switch', name: 'CoreSwitch01', rackId: 'rA', rackU: 1, sizeU: 1, ports: 24 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          renderRackTabs();

          // 1) API esposte dal bundle. NB: zoomFloor/zoomRack/togglePaletteGroup/toggleRackMenu
          //    NON sono più su window (ritiro ponte ASSE B: toolbar rack/zoom/palette → data-act);
          //    filterPaletteItems/updateRackSize NEMMENO (change/input → data-input/data-change);
          //    switchRack NEMMENO (selettore rack → data-change="rack-select"; resta export ESM).
          const fns = ['buildSearchResults','renderRackTabs','moveNodeToRack'];
          const allFns = fns.every(n => typeof window[n] === 'function');

          // 2) ricerca globale: trova il device per nome
          const res = buildSearchResults('coreswitch');
          const foundDevice = res.some(x => x.kind === 'device' && x.id === 'n1');

          // 2b) la PRESA scritta nella descrizione di una porta si trova, scrivendo davvero nel campo (input
          //     delegato) e leggendo il pannello dei risultati: la presa compare accanto alla porta trovata
          state.ports['n1-3'] = Object.assign(state.ports['n1-3'] || {}, { desc: 'PP1-14 | 203' });
          const box = document.getElementById('global-search');
          box.value = 'pp1-14'; box.dispatchEvent(new Event('input', { bubbles: true }));
          const panelText = document.getElementById('search-results').textContent;
          const foundPresa = /CoreSwitch01 - Porta 3/.test(panelText) && /PP1-14 \| 203/.test(panelText);
          box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true }));

          // 3) zoom floor via EVENT DELEGATION (data-act): cambia lo stato + scale() al canvas
          const z0 = state.floorView.zoom;
          document.querySelector('[data-act="zoom-floor"][data-delta="0.1"]').click();
          const zoomed = state.floorView.zoom > z0;
          const transformApplied = /scale\(/.test(document.getElementById('floor-canvas').style.transform);

          // 4) renderRackTabs popola il <select> dei rack
          const opts = document.getElementById('rack-select').options.length;

          // 5) selettore rack via EVENT DELEGATION (data-change="rack-select") → switchRack(el.value)
          const rackSel = document.getElementById('rack-select');
          rackSel.value = 'rB';
          rackSel.dispatchEvent(new Event('change', { bubbles: true }));
          const switched = state.currentRack === 'rB';

          // 6) moveNodeToRack sposta il device (era in rA) nel rack libero rB
          const moved = moveNodeToRack('n1', 'rB');
          const nodeRack = nodeById('n1').rackId;

          // 7) ASSE B: la superficie toolbar rack/zoom/palette è DELEGATA → non su window
          const delegatedGone = ['clearSearch','zoomFloor','zoomRack','toggleRackPanel','toggleSidebarPanel',
            'togglePaletteGroup','setPaletteGroupsExpanded','clearPaletteFilter','toggleRackMenu','closeRackMenu',
            'toggleRackOnFloor','addRack','renameRack','toggleRackUNumbering','deleteCurrentRack']
            .every(n => typeof window[n] === 'undefined');
          // 7b) ASSE B change/input: filterPaletteItems/updateRackSize/switchRack/handleMapUpload fuori da window
          const changeInputGone = ['filterPaletteItems','updateRackSize','switchRack','handleMapUpload']
            .every(n => typeof window[n] === 'undefined');
          // 7c) file-input immagine planimetria cablato via delegation (data-change="map-upload")
          const mapUploadWired = document.getElementById('map-upload').getAttribute('data-change') === 'map-upload';

          return { ok: true, allFns, foundDevice, foundPresa, zoomed, transformApplied, opts, switched, moved, nodeRack, delegatedGone, changeInputGone, mapUploadWired };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso search/zoom/rack: ' + r.err);
      assert.ok(r.allFns, 'le funzioni search/zoom/rack (non-toolbar) sono esposte su window');
      assert.ok(r.delegatedGone, 'ASSE B: le 15 funzioni toolbar rack/zoom/palette sono ritirate dal ponte (data-act)');
      assert.ok(r.changeInputGone, 'ASSE B: filterPaletteItems/updateRackSize/switchRack/handleMapUpload ritirate dal ponte (data-input/data-change)');
      assert.ok(r.mapUploadWired, 'ASSE B: #map-upload cablato via data-change="map-upload" (delegation)');
      assert.ok(r.foundDevice, 'buildSearchResults trova il device per nome');
      assert.ok(r.foundPresa, 'scrivendo la presa nel campo di ricerca compare la porta, con la presa accanto');
      assert.ok(r.zoomed, 'zoomFloor aumenta lo zoom della planimetria');
      assert.ok(r.transformApplied, 'updateTransforms applica scale() al floor-canvas');
      assert.equal(r.opts, 2, 'renderRackTabs popola il select con 2 rack');
      assert.ok(r.switched, 'change su #rack-select (delegation) cambia il rack corrente via switchRack');
      assert.ok(r.moved, 'moveNodeToRack riesce a spostare il device');
      assert.equal(r.nodeRack, 'rB', 'il device e ora nel rack B');
    });

    await t.test('planimetria: un progetto mai inquadrato si apre mostrando tutto, senza risultare modificato; «vedi tutto» ci riporta', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      const creati = [];   // vanno cancellati: le prove dopo aprono «il primo progetto» e devono ritrovare quello di prima
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        // ⚠️ Non basta `currentProjectId`: l'avvio lo scrive PRIMA di caricare il progetto, e quel caricamento sostituirebbe lo stato
        // appena aperto. Si aspetta il primo disegno, poi un respiro (stessa cautela di `monitorPage`).
        await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
        await p.waitForTimeout(1500);
        // Due progetti con la stessa scena, larga ben oltre la finestra: uno con la vista di fabbrica, uno con una vista scelta.
        const [mai, scelta] = await p.evaluate(async () => {
          const crea = async (name, floorView) => {
            const st = _buildDefaultState();
            st.nodes = [{ id: 'v1', type: 'pc', name: 'A', x: 100, y: 120 }, { id: 'v2', type: 'pc', name: 'B', x: 3200, y: 1900 }];
            st.links = [];
            st.floorView = floorView;
            const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, state: st }) });
            return (await r.json()).id;
          };
          return [await crea('Mai inquadrato', { x: 0, y: 0, zoom: 1 }), await crea('Vista scelta', { x: 40, y: 30, zoom: 1 })];
        });
        creati.push(mai, scelta);
        const misura = () => p.evaluate(() => {
          const fp = document.getElementById('floorplan').getBoundingClientRect();
          const bar = document.getElementById('map-view-bar').getBoundingClientRect();
          const nodi = [...document.querySelectorAll('#floor-items > *')].map((e) => e.getBoundingClientRect());
          return {
            nodi: nodi.length,
            fuori: nodi.filter((r) => r.left < fp.left || r.right > fp.right || r.top < bar.bottom || r.bottom > fp.bottom).length,
            vista: Object.assign({}, state.floorView), modificato: !!_isDirty,
          };
        });
        const apri = async (id) => {
          await p.evaluate((i) => loadProject(i), id);
          await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 10000 });
          await p.waitForTimeout(400);
          return misura();
        };

        const a = await apri(mai);
        assert.equal(a.nodi, 2);
        assert.equal(a.fuori, 0, 'si apre con tutto in vista, sotto la barra: ' + JSON.stringify(a));
        assert.ok(a.vista.zoom < 1, 'ha rimpicciolito');
        assert.equal(a.modificato, false, 'aprire non è modificare');

        const b = await apri(scelta);
        assert.deepEqual(b.vista, { x: 40, y: 30, zoom: 1 }, 'una vista scelta non si tocca');
        assert.equal(b.fuori, 1);

        await p.click('#floorplan .zoom-fit-btn');
        await p.waitForTimeout(300);
        const c = await misura();
        assert.equal(c.fuori, 0, '«vedi tutto» col bottone');
        assert.equal(c.modificato, true, 'una vista scelta a mano entra nel documento, come lo zoom');

        await p.click('#floorplan [data-act="zoom-floor"][data-delta="0.1"]');
        await p.click('#floorplan [data-act="zoom-floor"][data-delta="0.1"]');
        await p.click('#floorplan [data-act="zoom-floor"][data-delta="0.1"]');
        assert.ok((await misura()).vista.zoom > c.vista.zoom);
        await p.click('#floor-zoom-lbl');
        await p.waitForTimeout(300);
        const d = await misura();
        assert.equal(d.fuori, 0, '«vedi tutto» anche dalla percentuale');
        assert.equal(d.vista.zoom, c.vista.zoom);
      } finally {
        await p.evaluate(async (ids) => { for (const i of ids) await fetch('/api/projects/' + i, { method: 'DELETE' }); }, creati).catch(() => {});
        await p.close();
      }
    });

    await t.test('scheda «Alimentazione» dell\'apparato: ingressi dichiarati, collegamento scritto SULLA PRESA, giudizio derivato, PoE', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      let id = null;
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
        await p.waitForTimeout(1500);   // dopo il primo disegno: il progetto di avvio sostituirebbe quello aperto da noi
        id = await p.evaluate(async () => {
          const st = _buildDefaultState();
          st.racks = [{ id: 'r1', name: 'Rack 1', sizeU: 42 }]; st.currentRack = 'r1';
          st.nodes = [
            { id: 'pdu1', type: 'pdu', name: 'PDU-A', rackId: 'r1', rackU: 40, sizeU: 1, pduOutletCount: 4 },
            { id: 'pdu2', type: 'pdu', name: 'PDU-B', rackId: 'r1', rackU: 41, sizeU: 1, pduOutletCount: 4 },
            { id: 'srv1', type: 'server', name: 'SRV-01', rackId: 'r1', rackU: 10, sizeU: 2, ports: 2 },
            { id: 'sw1', type: 'switch', name: 'SW-1', rackId: 'r1', rackU: 20, sizeU: 1, ports: 24 },
            { id: 'ap1', type: 'ap', name: 'AP-1', x: 400, y: 300 },
            { id: 'pp1', type: 'patchpanel', name: 'PP-1', rackId: 'r1', rackU: 30, sizeU: 1, ports: 24 },
          ];
          st.links = [{ id: 'l1', src: 'sw1-3', dst: 'ap1-1', poe: '802.3at' }];
          const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Alimentazione prova', state: st }) });
          return (await r.json()).id;
        });
        await p.evaluate((i) => loadProject(i), id);
        await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 10000 });
        await p.waitForTimeout(400);
        const scegli = async (nodeId) => {
          await p.evaluate((n) => { selType = 'node'; selId = n; window._propsExplicit = true; renderProps(); }, nodeId);
          await p.waitForTimeout(150);
        };
        const sezione = () => p.evaluate(() => {
          const d = document.querySelector('[data-section="power-inlets"]');
          if (!d) return null;
          d.open = true;
          return { tono: [...d.querySelectorAll('.pwi-sum')].map((e) => e.className.replace('pwi-sum ', '')), poe: !!d.querySelector('.pwi-poe'), righe: d.querySelectorAll('.pdu-connection-row').length };
        });

        // chi ha prese sue, o è passivo, non ha la scheda; un apparato qualunque sì, e parte «non documentato»
        await scegli('pdu1'); assert.equal(await sezione(), null, 'un PDU ha le sue prese, non gli ingressi');
        await scegli('pp1'); assert.equal(await sezione(), null, 'un passivo non si alimenta');
        await scegli('srv1');
        assert.deepEqual((await sezione()).tono, [], 'senza dichiarazioni, niente giudizio: nemmeno una riga che ripete «nessuna presa documentata»');
        const prima = await p.evaluate(() => nodeById('srv1').powerInlets);
        assert.equal(prima, undefined, 'aprire la scheda non scrive niente nel documento');

        // due ingressi dichiarati
        await p.click('[data-act="power-inlet-add"]'); await p.waitForTimeout(100);
        await p.click('[data-act="power-inlet-add"]'); await p.waitForTimeout(100);
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        await p.selectOption('select[data-ifield="type"] >> nth=0', 'iec-60320-c14');
        await p.fill('input[data-ifield="maxW"] >> nth=0', '750'); await p.press('input[data-ifield="maxW"] >> nth=0', 'Tab');
        const ingressi = await p.evaluate(() => nodeById('srv1').powerInlets);
        assert.equal(ingressi.length, 2);
        assert.deepEqual([ingressi[0].type, ingressi[0].maxW, ingressi[1].type, ingressi[1].maxW], ['iec-60320-c14', 750, '', null]);
        assert.equal((await sezione()).tono[0], 'pwi-sum-muted', 'due ingressi dichiarati e nessun collegamento: ancora niente da giudicare');

        // «alimentatore esterno» (adattatore, RPS): dichiarato per ingresso; toglierlo cancella il campo invece di scrivere `false`
        const esterni = () => p.evaluate(() => ({
            campo: (nodeById('srv1').powerInlets || []).map((i) => i.external),
            badge: document.querySelectorAll('[data-section="power-inlets"] .pwi-ext-badge').length,
            anteprima: (document.querySelector('[data-section="power-inlets"] .props-collapsible-preview') || {}).textContent || '',
        }));
        assert.deepEqual((await esterni()).campo, [undefined, undefined], 'di partenza nessun ingresso è esterno e il campo non c\'è');
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        await p.check('input[data-ifield="external"] >> nth=1'); await p.waitForTimeout(150);
        let est = await esterni();
        assert.deepEqual(est.campo, [undefined, true], 'la spunta scrive true sul SECONDO ingresso, non sul primo');
        assert.equal(est.badge, 1);
        assert.match(est.anteprima, /(esterni|external): 1/, 'l\'anteprima chiusa lo dice');
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        await p.uncheck('input[data-ifield="external"] >> nth=1'); await p.waitForTimeout(150);
        est = await esterni();
        assert.deepEqual(est.campo, [undefined, undefined], 'tolta la spunta il campo sparisce');
        assert.equal(est.badge, 0);
        assert.doesNotMatch(est.anteprima, /(esterni|external):/);
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        await p.check('input[data-ifield="external"] >> nth=0'); await p.waitForTimeout(150);
        assert.deepEqual((await esterni()).campo, [true, undefined], 'e resta quando si cambiano altri campi');
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        await p.fill('input[data-ifield="maxW"] >> nth=0', '800'); await p.press('input[data-ifield="maxW"] >> nth=0', 'Tab'); await p.waitForTimeout(100);
        assert.deepEqual(await p.evaluate(() => { const i = nodeById('srv1').powerInlets[0]; return [i.external, i.maxW]; }), [true, 800]);
        await p.fill('input[data-ifield="maxW"] >> nth=0', '750'); await p.press('input[data-ifield="maxW"] >> nth=0', 'Tab'); await p.waitForTimeout(100);
        // il cestino dell'ingresso è rosso e sta SEMPRE in alto a destra della riga, con o senza l'etichetta «esterno»
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        const cestini = await p.evaluate(() => [...document.querySelectorAll('[data-section="power-inlets"] .pwg-del')].map((b) => {
            const rb = b.getBoundingClientRect(), rh = b.closest('.pdu-connection-head').getBoundingClientRect();
            const sonda = document.createElement('i'); sonda.style.color = 'var(--fault-color)'; document.body.appendChild(sonda);
            const rosso = getComputedStyle(sonda).color; sonda.remove();
            return { fine: Math.round(rh.right - rb.right), colore: getComputedStyle(b).color, rosso };
        }));
        assert.equal(cestini.length, 2);
        for(const c of cestini){
            assert.ok(c.fine >= 0 && c.fine <= 2, 'il cestino sta contro il bordo destro: ' + c.fine);
            assert.equal(c.colore, c.rosso, 'il cestino è del colore di guasto');
        }

        // il collegamento si scrive SULLA PRESA, con lo stesso override del pannello del PDU
        const collega = async (valore) => { await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; }); await p.selectOption('select[data-change="power-connect"]', valore); await p.waitForTimeout(150); };
        await collega('pdu1::0');
        assert.deepEqual(await p.evaluate(() => nodeById('pdu1').powerOutlets[0].connectionOvr), { deviceId: 'srv1', deviceName: 'SRV-01' });
        assert.equal((await sezione()).tono[0], 'pwi-sum-info', 'uno su due ingressi collegato');
        await collega('pdu1::2');
        assert.equal((await sezione()).tono[0], 'pwi-sum-warn', 'due collegamenti sullo stesso PDU');
        await collega('pdu2::1');
        assert.equal((await sezione()).tono[0], 'pwi-sum-ok', 'su due PDU diversi');
        // una presa già tenuta da qualcuno non si può scegliere due volte
        const occupata = await p.evaluate(() => [...document.querySelectorAll('select[data-change="power-connect"] option')].filter((o) => o.disabled).map((o) => o.value));
        assert.deepEqual(occupata.sort(), ['pdu1::0', 'pdu1::2', 'pdu2::1']);

        // si toglie dalla scheda (solo ciò che è scritto a mano) e si salta al PDU
        await p.click('[data-act="pdu-connection-reset"][data-nid="pdu2"]'); await p.waitForTimeout(150);
        assert.equal(await p.evaluate(() => nodeById('pdu2').powerOutlets[1].connectionOvr), undefined);
        assert.equal((await sezione()).tono[0], 'pwi-sum-warn');
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        await p.click('.pwi-goto >> nth=0'); await p.waitForTimeout(200);
        assert.equal(await p.evaluate(() => selId), 'pdu1', 'salta al PDU');

        // si toglie un ingresso; l'ultimo toglie anche la lista
        await scegli('srv1'); await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        await p.click('[data-act="power-inlet-del"] >> nth=0'); await p.waitForTimeout(100);
        await p.click('[data-act="power-inlet-del"] >> nth=0'); await p.waitForTimeout(100);
        assert.equal(await p.evaluate(() => nodeById('srv1').powerInlets), undefined);

        // il PoE si legge dal cavo: «l'app lo sa e non lo dice»
        await scegli('ap1');
        const ap = await sezione();
        assert.equal(ap.poe, true, 'AP: PoE dal cavo verso lo switch');
        assert.equal(ap.tono[0], 'pwi-sum-info', 'via PoE non è «non documentata»');
        assert.match(await p.evaluate(() => document.querySelector('.pwi-poe').textContent), /802\.3at/);
      } finally {
        if (id) await p.evaluate(async (i) => { await fetch('/api/projects/' + i, { method: 'DELETE' }); }, id).catch(() => {});
        await p.close();
      }
    });

    await t.test('retro del rack: Fronte/Retro, ingressi in scala vera, si trascinano dentro l\'apparato, il cavo (tasto destro) fino al PDU si scrive SULLA PRESA', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      let id = null;
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
        await p.waitForTimeout(1500);   // dopo il primo disegno: il progetto di avvio sostituirebbe quello aperto da noi
        id = await p.evaluate(async () => {
          const st = _buildDefaultState();
          st.racks = [{ id: 'r1', name: 'Rack 1', sizeU: 12 }]; st.currentRack = 'r1';
          const mk = (nid, type, name, u, sz, extra) => Object.assign({ id: nid, type, name, rackId: 'r1', rackU: u, sizeU: sz, ports: type === 'server' ? 2 : 24 }, extra || {});
          st.nodes = [
            mk('pdu1', 'pdu', 'PDU-A', 12, 1, { pduOutletCount: 8 }),
            mk('pdu2', 'pdu', 'PDU-B', 11, 1, { pduOutletCount: 8 }),
            mk('srv1', 'server', 'SRV-01', 8, 2, { powerInlets: [{ label: 'PSU 1', type: 'iec-60320-c14' }, { label: 'PSU 2', type: 'iec-60320-c20', external: true }] }),
            mk('srv2', 'server', 'SRV-02', 6, 1, { powerInlets: [{ label: 'PSU 1', type: 'iec-60320-c14' }] }),
            mk('sw1', 'switch', 'SW-1', 4, 1),
          ];
          const dev = (nid, name, port) => ({ connectionOvr: { deviceId: nid, deviceName: name, portName: port } });
          st.nodes[0].powerOutlets = [dev('srv1', 'SRV-01', 'PSU 1'), { name: 'P2' }, dev('srv2', 'SRV-02', 'PSU 1')];
          const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Retro prova', state: st }) });
          return (await r.json()).id;
        });
        await p.evaluate((i) => loadProject(i), id);
        await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 10000 });
        await p.waitForTimeout(500);
        const centro = async (sel) => { const b = await p.locator(sel).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; };
        const nodo = (nid) => p.evaluate((x) => JSON.parse(JSON.stringify(nodeById(x))), nid);

        const retiPrima = await p.evaluate(() => JSON.stringify(state.links));   // il progetto di prova ha i suoi cavi di rete
        // di partenza si vede il FRONTE: porte, nessun ingresso disegnato
        assert.equal(await p.locator('.rear-inlet').count(), 0);
        assert.ok(await p.locator('.rack-device[data-id="srv1"] [data-pid]').count() > 0, 'il fronte ha le porte');
        assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#rack-face-toggle button')].map((b) => b.getAttribute('aria-pressed'))), ['true', 'false']);

        await p.click('[data-act="rack-face"][data-face="rear"]'); await p.waitForTimeout(400);
        assert.equal(await p.locator('.rack-device[data-id="srv1"] [data-pid]').count(), 0, 'sul retro non ci sono le porte di rete');
        assert.equal(await p.locator('.rear-inlet').count(), 3, 'tre ingressi dichiarati, tre sagome');
        assert.equal(await p.locator('.rack-device[data-id="sw1"] .rear-inlet').count(), 0, 'chi non ne ha dichiarati non ne mostra');
        assert.equal(await p.locator('.power-cable').count(), 2, 'i due collegamenti scritti sulle prese sono disegnati come cavi');
        assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#rack-face-toggle button')].map((b) => b.getAttribute('aria-pressed'))), ['false', 'true']);
        assert.ok(await p.evaluate(() => document.getElementById('rack-chassis').classList.contains('rack-rear')));

        // SCALA VERA: un C14 è 28 × 20 mm e 1U è 44,45 mm, quindi alto meno di metà di una U e largo ~63% della sua altezza
        const mis = await p.evaluate(() => {
          const ru = rackUPx();
          const r = (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { w: b.width, h: b.height }; };
          return { ru, c14: r('.rear-inlet[data-pinlet="srv1:0"] .pc-svg'), c20: r('.rear-inlet[data-pinlet="srv1:1"] .pc-svg') };
        });
        const k = mis.ru / 44.45;
        assert.ok(Math.abs(mis.c14.w - 28 * k) < 0.6 && Math.abs(mis.c14.h - 20 * k) < 0.6, 'C14 in scala: ' + JSON.stringify(mis.c14) + ' attesi ' + (28 * k).toFixed(1) + ' x ' + (20 * k).toFixed(1));
        assert.ok(Math.abs(mis.c20.w - 32.5 * k) < 0.6 && Math.abs(mis.c20.h - 24.5 * k) < 0.6, 'C20 in scala: ' + JSON.stringify(mis.c20));
        assert.ok(mis.c14.h < mis.ru / 2, 'un C14 sta in meno di metà di una U');
        assert.ok(mis.c20.w > mis.c14.w, 'un C20 è più grande di un C14');

        // TRASCINARE (tasto sinistro): l'ingresso va dove lo si lascia, in frazione della scatola, dentro i limiti
        const dev1 = await p.locator('.rack-device[data-id="srv1"]').boundingBox();
        const a = await centro('.rear-inlet[data-pinlet="srv1:0"]');
        await p.mouse.move(a.x, a.y); await p.mouse.down(); await p.mouse.move(a.x - 30, a.y, { steps: 4 });
        await p.mouse.move(dev1.x + dev1.width * 0.25, dev1.y + dev1.height * 0.4, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(250);
        let inl = (await nodo('srv1')).powerInlets;
        assert.ok(Math.abs(inl[0].x - 0.25) < 0.01 && Math.abs(inl[0].y - 0.4) < 0.01, 'posizione scritta: ' + inl[0].x + ', ' + inl[0].y);
        assert.equal(inl[1].x, undefined, 'l\'altro ingresso non si e\' mosso e non ha un campo');
        assert.equal(inl[0].type, 'iec-60320-c14', 'gli altri campi dell\'ingresso restano');
        const a2 = await centro('.rear-inlet[data-pinlet="srv1:0"]');
        assert.ok(Math.abs(a2.x - (dev1.x + dev1.width * 0.25)) < 1.5, 'e il disegno sta li\'');
        await p.mouse.move(a2.x, a2.y); await p.mouse.down(); await p.mouse.move(dev1.x - 500, dev1.y - 500, { steps: 5 }); await p.mouse.up(); await p.waitForTimeout(250);
        inl = (await nodo('srv1')).powerInlets;
        assert.ok(inl[0].x >= 0.06 - 1e-9 && inl[0].y >= 0.22 - 1e-9, 'trascinato fuori dalla scatola: resta dentro i limiti (' + inl[0].x + ', ' + inl[0].y + ')');
        // un click senza trascinare non sposta niente
        const prima = JSON.stringify((await nodo('srv1')).powerInlets);
        const c1 = await centro('.rear-inlet[data-pinlet="srv1:1"]');
        await p.mouse.click(c1.x, c1.y); await p.waitForTimeout(200);
        assert.equal(JSON.stringify((await nodo('srv1')).powerInlets), prima, 'un click non scrive');
        // annulla: la foto è presa PRIMA dello spostamento
        await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
        assert.ok(Math.abs((await nodo('srv1')).powerInlets[0].x - 0.25) < 0.01, 'Ctrl+Z riporta l\'ingresso dov\'era');

        // IL CAVO (tasto destro dall'ingresso alla presa): si scrive SULLA PRESA, col nome dell'ingresso
        const b = await centro('.rear-inlet[data-pinlet="srv2:0"]');
        const p5 = await centro('.rack-device[data-id="pdu2"] .pdu-power-outlet:nth-child(5)');
        await p.mouse.move(b.x, b.y); await p.mouse.down({ button: 'right' });
        await p.mouse.move(b.x - 50, b.y - 30, { steps: 4 }); await p.mouse.move(p5.x, p5.y, { steps: 6 });
        assert.equal(await p.evaluate(() => document.body.classList.contains('power-link-mode')), true, 'cavo in mano');
        assert.equal(await p.locator('.pdu-power-outlet.power-target').count(), 1, 'la presa sotto il puntatore si evidenzia');
        assert.notEqual(await p.evaluate(() => document.getElementById('temp-link-rack').getAttribute('d')), '', 'la linea elastica segue il puntatore');
        await p.mouse.up({ button: 'right' }); await p.waitForTimeout(300);
        assert.deepEqual((await nodo('pdu2')).powerOutlets[4].connectionOvr, { deviceId: 'srv2', deviceName: 'SRV-02', portName: 'PSU 1' });
        assert.equal((await nodo('pdu1')).powerOutlets[2].connectionOvr, undefined, 'il cavo si SPOSTA: la presa di prima si libera');
        assert.equal(await p.evaluate(() => document.body.classList.contains('power-link-mode')), false);
        assert.equal(await p.locator('.power-cable').count(), 2, 'sempre due cavi: uno e\' stato spostato');
        assert.equal(await p.evaluate(() => JSON.stringify(state.links)), retiPrima, 'nessun cavo di rete nuovo: il collegamento sta sulla presa');

        // una presa già usata non si ruba: si dice di chi è, e niente cambia
        const c = await centro('.rear-inlet[data-pinlet="srv1:1"]');
        const p1 = await centro('.rack-device[data-id="pdu1"] .pdu-power-outlet:nth-child(1)');
        await p.mouse.move(c.x, c.y); await p.mouse.down({ button: 'right' }); await p.mouse.move(p1.x, p1.y, { steps: 6 }); await p.mouse.up({ button: 'right' }); await p.waitForTimeout(300);
        assert.deepEqual((await nodo('pdu1')).powerOutlets[0].connectionOvr, { deviceId: 'srv1', deviceName: 'SRV-01', portName: 'PSU 1' }, 'la presa P1 e\' ancora di SRV-01 PSU 1');
        assert.match(await p.evaluate(() => document.body.innerText), /P1.*SRV-01|SRV-01.*P1/, 'il messaggio dice di chi e\' la presa');

        // rilasciato fuori da una presa il cavo si annulla; Esc lo annulla in ogni momento
        await p.mouse.move(c.x, c.y); await p.mouse.down({ button: 'right' }); await p.mouse.move(c.x - 90, c.y - 40, { steps: 4 }); await p.mouse.up({ button: 'right' }); await p.waitForTimeout(200);
        assert.equal(await p.evaluate(() => document.body.classList.contains('power-link-mode')), false, 'rilasciato nel vuoto: annullato');
        await p.mouse.move(c.x, c.y); await p.mouse.down({ button: 'right' }); await p.mouse.move(c.x - 40, c.y - 20, { steps: 3 });
        await p.keyboard.press('Escape');
        assert.equal(await p.evaluate(() => document.body.classList.contains('power-link-mode')), false, 'Esc annulla subito, prima ancora del rilascio');
        await p.mouse.up({ button: 'right' });
        assert.equal(await p.evaluate(() => document.getElementById('temp-link-rack').getAttribute('d')), '', 'e toglie la linea elastica');

        // IL CAVO NEL VERSO OPPOSTO (tasto destro dalla PRESA all'ingresso del device): si scrive la stessa cosa, SULLA PRESA
        const q4 = await centro('.rack-device[data-id="pdu1"] .pdu-power-outlet:nth-child(4)');
        const i1 = await centro('.rear-inlet[data-pinlet="srv1:1"]');
        await p.mouse.move(q4.x, q4.y); await p.mouse.down({ button: 'right' });
        await p.mouse.move(q4.x + 40, q4.y + 30, { steps: 4 }); await p.mouse.move(i1.x, i1.y, { steps: 6 });
        assert.equal(await p.evaluate(() => document.body.classList.contains('power-link-from-outlet')), true, 'cavo in mano, partito dalla presa');
        assert.equal(await p.locator('.rear-inlet.power-target').count(), 1, 'l\'ingresso sotto il puntatore si evidenzia');
        assert.notEqual(await p.evaluate(() => document.getElementById('temp-link-rack').getAttribute('d')), '', 'la linea elastica segue il puntatore');
        await p.mouse.up({ button: 'right' }); await p.waitForTimeout(300);
        assert.deepEqual((await nodo('pdu1')).powerOutlets[3].connectionOvr, { deviceId: 'srv1', deviceName: 'SRV-01', portName: 'PSU 2' }, 'scritto SULLA PRESA, col nome dell\'ingresso');
        assert.equal(await p.evaluate(() => document.body.classList.contains('power-link-mode') || document.body.classList.contains('power-link-from-outlet')), false, 'finito');
        assert.equal(await p.evaluate(() => JSON.stringify(state.links)), retiPrima, 'nessun cavo di rete nuovo');
        // una presa già usata non si sposta da qui: si dice di chi è
        const q1 = await centro('.rack-device[data-id="pdu1"] .pdu-power-outlet:nth-child(1)');
        const i2 = await centro('.rear-inlet[data-pinlet="srv2:0"]');
        await p.mouse.move(q1.x, q1.y); await p.mouse.down({ button: 'right' }); await p.mouse.move(i2.x, i2.y, { steps: 6 }); await p.mouse.up({ button: 'right' }); await p.waitForTimeout(300);
        assert.deepEqual((await nodo('pdu1')).powerOutlets[0].connectionOvr, { deviceId: 'srv1', deviceName: 'SRV-01', portName: 'PSU 1' }, 'P1 resta di SRV-01');
        // su un device senza ingressi dichiarati il cavo non parte, e si dice perche'
        const q5 = await centro('.rack-device[data-id="pdu1"] .pdu-power-outlet:nth-child(5)');
        const swc = await centro('.rack-device[data-id="sw1"]');
        await p.mouse.move(q5.x, q5.y); await p.mouse.down({ button: 'right' }); await p.mouse.move(swc.x, swc.y, { steps: 6 }); await p.mouse.up({ button: 'right' }); await p.waitForTimeout(300);
        assert.equal((await nodo('pdu1')).powerOutlets[4], undefined, 'niente scritto');
        assert.match(await p.evaluate(() => document.body.innerText), /SW-1.*ingresso di alimentazione|SW-1.*power inlet/, 'dice che SW-1 non ha un ingresso');
        // rilasciato nel vuoto, o con Esc: annullato
        await p.mouse.move(q5.x, q5.y); await p.mouse.down({ button: 'right' }); await p.mouse.move(q5.x - 120, q5.y - 60, { steps: 4 }); await p.mouse.up({ button: 'right' }); await p.waitForTimeout(200);
        assert.equal(await p.evaluate(() => document.body.classList.contains('power-link-mode')), false, 'nel vuoto: annullato');
        await p.mouse.move(q5.x, q5.y); await p.mouse.down({ button: 'right' }); await p.mouse.move(q5.x - 40, q5.y - 20, { steps: 3 }); await p.keyboard.press('Escape');
        assert.equal(await p.evaluate(() => document.body.classList.contains('power-link-from-outlet')), false, 'Esc annulla');
        await p.mouse.up({ button: 'right' });

        // la scheda «Alimentazione» legge lo stesso fatto dall'altro lato
        await p.evaluate(() => { selType = 'node'; selId = 'srv2'; window._propsExplicit = true; renderProps(); });
        await p.waitForTimeout(150);
        assert.match(await p.evaluate(() => { const d = document.querySelector('[data-section="power-inlets"]'); d.open = true; return d.textContent; }), /PDU-B/, 'la scheda di SRV-02 dice PDU-B: stesso dato');

        // di nuovo il fronte: le porte tornano, gli ingressi spariscono
        await p.evaluate(() => switchRightTab('rack')); await p.waitForTimeout(300);   // la scheda Proprietà ha preso il posto del rack
        await p.click('[data-act="rack-face"][data-face="front"]'); await p.waitForTimeout(400);
        assert.equal(await p.locator('.rear-inlet').count(), 0);
        assert.ok(await p.locator('.rack-device[data-id="srv1"] [data-pid]').count() > 0);
        assert.equal(await p.locator('.power-cable').count(), 0, 'i cavi di alimentazione stanno solo sul retro');
      } finally {
        if (id) await p.evaluate(async (i) => { await fetch('/api/projects/' + i, { method: 'DELETE' }); }, id).catch(() => {});
        await p.close();
      }
    });

    await t.test('retro del rack: il cavo si seleziona con un clic e si toglie con Canc (nessun pulsante sul disegno), come sul fronte; uno importato dal DCIM no', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      let id = null;
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
        await p.waitForTimeout(1500);   // dopo il primo disegno: il progetto di avvio sostituirebbe quello aperto da noi
        id = await p.evaluate(async () => {
          const st = _buildDefaultState();
          st.racks = [{ id: 'r1', name: 'Rack 1', sizeU: 12 }]; st.currentRack = 'r1';
          const mk = (nid, type, name, u, sz, extra) => Object.assign({ id: nid, type, name, rackId: 'r1', rackU: u, sizeU: sz, ports: 2 }, extra || {});
          st.nodes = [
            mk('pdu1', 'pdu', 'PDU-A', 12, 1, { pduOutletCount: 8 }),
            mk('pdu2', 'pdu', 'PDU-B', 11, 1, { pduOutletCount: 8 }),
            mk('srv1', 'server', 'SRV-01', 8, 2, { powerInlets: [{ label: 'PSU 1', type: 'iec-60320-c14' }, { label: 'PSU 2', type: 'iec-60320-c14', x: 0.5, y: 0.5 }] }),
            mk('srv2', 'server', 'SRV-02', 5, 1, { powerInlets: [{ label: 'PSU 1', type: 'iec-60320-c14' }] }),
          ];
          const dev = (nid, name, port) => ({ connectionOvr: { deviceId: nid, deviceName: name, portName: port } });
          st.nodes[0].powerOutlets = [dev('srv1', 'SRV-01', 'PSU 1'), dev('srv2', 'SRV-02', 'PSU 1')];
          st.nodes[1].powerOutlets = [{ connectedTo: { deviceName: 'SRV-01', portName: 'PSU 2' } }];   // importato dal DCIM
          const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Retro cavi prova', state: st }) });
          return (await r.json()).id;
        });
        await p.evaluate((i) => loadProject(i), id);
        await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 10000 });
        await p.waitForTimeout(500);
        const nodo = (nid) => p.evaluate((x) => JSON.parse(JSON.stringify(nodeById(x))), nid);
        const stato = () => p.evaluate(async () => {
          if (typeof switchRightTab === 'function') { _propsExplicit = false; switchRightTab('rack'); await new Promise((r) => setTimeout(r, 250)); }   // il clic su un cavo apre la scheda: per guardare il disegno si torna al rack (e si aspetta il ridisegno)
          return {
          cavi: document.querySelectorAll('.power-cable').length,
          scelti: document.querySelectorAll('.power-cable.selected').length,
          pulsanti: document.querySelectorAll('.power-cable-x, .rear-x').length,   // nessun pulsante sul disegno: si toglie con Canc
          testo: document.body.innerText,
        }; });
        // un clic su un cavo apre la sua scheda (il pannello di destra passa alle proprieta'): per cliccarne un altro si torna al rack
        const meta = async (pdu, outlet) => { await p.evaluate(() => { if (typeof switchRightTab === 'function') { _propsExplicit = false; switchRightTab('rack'); } }); await p.waitForTimeout(250); return p.evaluate(([a, b]) => {
          const el = document.querySelector('.power-cable-hit[data-pdu="' + a + '"][data-outlet="' + b + '"]');
          const pt = el.getPointAtLength(el.getTotalLength() / 2), m = el.getScreenCTM();
          return { x: pt.x * m.a + pt.y * m.c + m.e, y: pt.x * m.b + pt.y * m.d + m.f };
        }, [pdu, outlet]); };

        await p.click('[data-act="rack-face"][data-face="rear"]'); await p.waitForTimeout(400);
        assert.equal((await stato()).cavi, 3, 'due cavi a mano e uno importato');
        assert.equal(await p.locator('.power-cable-hit').count(), 3, 'ognuno ha la sua area di clic');
        assert.equal((await stato()).scelti, 0);

        // l'area di clic NON copre gli estremi: sul centro dell'ingresso il bersaglio e' l'ingresso, non il cavo
        const ing = await p.locator('.rear-inlet[data-pinlet="srv1:0"]').boundingBox();
        assert.equal(await p.evaluate(([x, y]) => !!document.elementFromPoint(x, y).closest('.rear-inlet'), [ing.x + ing.width / 2, ing.y + ing.height / 2]), true, 'il centro dell\'ingresso resta dell\'ingresso');

        // un clic sul cavo lo seleziona (si accende) e basta: nessun pulsante rosso sul disegno
        let m = await meta('pdu1', 0); await p.mouse.click(m.x, m.y); await p.waitForTimeout(250);
        let s = await stato();
        assert.deepEqual([s.scelti, s.pulsanti], [1, 0], 'un cavo scelto, senza pulsanti sul disegno');
        assert.equal(await p.evaluate(() => document.querySelector('.power-cable.selected').getAttribute('class').includes('pf-')), true);
        m = await meta('pdu2', 0); await p.mouse.click(m.x, m.y); await p.waitForTimeout(250);
        s = await stato();
        assert.deepEqual([s.scelti, s.pulsanti], [1, 0], 'si sceglie un cavo solo alla volta');

        // Canc su un cavo importato: non si toglie, e lo si dice
        await p.keyboard.press('Delete'); await p.waitForTimeout(250);
        s = await stato();
        assert.equal(s.cavi, 3, 'il cavo del DCIM e\' ancora li\'');
        assert.match(s.testo, /non si toglie da qui|cannot be removed from here/, 'e il messaggio dice perche\'');
        assert.doesNotMatch(s.testo, /Tolto il cavo scritto a mano|hand-written cable is gone/, 'senza dire che qualcosa e\' stato tolto');
        assert.equal(s.scelti, 0);

        // Canc su un cavo a mano: via la connessione SULLA PRESA, e Ctrl+Z la riporta
        m = await meta('pdu1', 0); await p.mouse.click(m.x, m.y); await p.waitForTimeout(250);
        await p.keyboard.press('Delete'); await p.waitForTimeout(300);
        assert.equal((await nodo('pdu1')).powerOutlets[0].connectionOvr, undefined, 'la presa e\' libera');
        assert.equal((await stato()).cavi, 2);
        assert.match((await stato()).testo, /tolto|removed/i, 'un messaggio dice che e\' tolto');
        assert.equal((await nodo('pdu1')).powerOutlets[1].connectionOvr.deviceId, 'srv2', 'l\'altro cavo e\' intatto');
        await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
        assert.equal((await nodo('pdu1')).powerOutlets[0].connectionOvr.deviceId, 'srv1', 'Ctrl+Z riporta il cavo');
        assert.equal((await stato()).cavi, 3);

        // un clic altrove deseleziona; Esc pure
        m = await meta('pdu1', 0); await p.mouse.click(m.x, m.y); await p.waitForTimeout(200);
        assert.equal((await stato()).scelti, 1);
        const vuoto = await p.locator('.rack-device[data-id="srv2"]').boundingBox();
        await p.mouse.click(vuoto.x + 20, vuoto.y + vuoto.height / 2); await p.waitForTimeout(250);
        assert.equal((await stato()).scelti, 0, 'un clic altrove toglie la scelta');
        m = await meta('pdu1', 0); await p.mouse.click(m.x, m.y); await p.waitForTimeout(200);
        await p.keyboard.press('Escape'); await p.waitForTimeout(200);
        assert.equal((await stato()).scelti, 0, 'Esc toglie la scelta');
        assert.equal((await stato()).cavi, 3, 'e non toglie il cavo');

        // con un APPARATO selezionato, Canc sul cavo toglie il cavo e non l'apparato (il gestore del tasto sul resto dell'app toglie nodi)
        await p.evaluate(() => { selType = 'node'; selId = 'srv2'; });
        m = await meta('pdu1', 0); await p.mouse.click(m.x, m.y); await p.waitForTimeout(200);
        await p.keyboard.press('Delete'); await p.waitForTimeout(300);
        assert.equal(await p.evaluate(() => !!nodeById('srv2')), true, 'l\'apparato selezionato non si è tolto');
        assert.equal((await nodo('pdu1')).powerOutlets[0].connectionOvr, undefined, 'si è tolto il cavo');
        await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
        assert.equal((await nodo('pdu1')).powerOutlets[0].connectionOvr.deviceId, 'srv1');

        // Canc con un campo di testo in primo piano e' del campo: il cavo resta
        m = await meta('pdu1', 0); await p.mouse.click(m.x, m.y); await p.waitForTimeout(200);
        await p.evaluate(() => { const i = document.createElement('input'); i.id = 'prova-canc'; document.body.appendChild(i); i.focus(); });
        await p.keyboard.press('Delete'); await p.waitForTimeout(200);
        assert.equal((await nodo('pdu1')).powerOutlets[0].connectionOvr.deviceId, 'srv1', 'in un campo di testo il tasto e\' del campo');
        await p.evaluate(() => document.getElementById('prova-canc').remove());

        // un cavo di RETE scelto sul fronte non si toglie da dietro con Canc: cambiando faccia la scelta cade
        await p.evaluate(() => { _propsExplicit = false; switchRightTab('rack'); }); await p.waitForTimeout(250); await p.click('[data-act="rack-face"][data-face="front"]'); await p.waitForTimeout(300);
        const reti = await p.evaluate(() => state.links.length);
        assert.ok(reti > 0, 'il progetto di prova ha i suoi cavi di rete');
        await p.evaluate(() => { selType = 'link'; selId = state.links[0].id; });
        await p.click('[data-act="rack-face"][data-face="rear"]'); await p.waitForTimeout(300);
        await p.keyboard.press('Delete'); await p.waitForTimeout(200);
        assert.equal(await p.evaluate(() => state.links.length), reti, 'Canc sul retro non tocca i cavi di rete');
        assert.equal((await stato()).scelti, 0, 'e nessun cavo di alimentazione risulta scelto');
      } finally {
        if (id) await p.evaluate(async (i) => { await fetch('/api/projects/' + i, { method: 'DELETE' }); }, id).catch(() => {});
        await p.close();
      }
    });

    await t.test('scheda «Retro»: console, USB e ventole si dichiarano, compaiono sul retro in scala vera senza sovrapporsi, si trascinano dentro l\'apparato e si tolgono', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      let id = null;
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
        await p.waitForTimeout(1500);   // dopo il primo disegno: il progetto di avvio sostituirebbe quello aperto da noi
        id = await p.evaluate(async () => {
          const st = _buildDefaultState();
          st.racks = [{ id: 'r1', name: 'Rack 1', sizeU: 8 }]; st.currentRack = 'r1';
          const mk = (nid, type, name, u, sz, extra) => Object.assign({ id: nid, type, name, rackId: 'r1', rackU: u, sizeU: sz, ports: type === 'server' ? 2 : 24 }, extra || {});
          st.nodes = [
            mk('srv1', 'server', 'SRV-01', 5, 2, { powerInlets: [{ label: 'PSU 1', type: 'iec-60320-c14' }, { label: 'PSU 2', type: 'iec-60320-c14' }] }),
            mk('srv2', 'server', 'SRV-02', 3, 1),
            mk('pdu1', 'pdu', 'PDU-A', 8, 1, { pduOutletCount: 8 }),
            mk('sw1', 'switch', 'SW-1', 1, 1),
          ];
          const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Retro voci prova', state: st }) });
          return (await r.json()).id;
        });
        await p.evaluate((i) => loadProject(i), id);
        await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 10000 });
        await p.waitForTimeout(500);
        const nodo = (nid) => p.evaluate((x) => JSON.parse(JSON.stringify(nodeById(x))), nid);
        const scheda = async (nid) => {
          await p.evaluate((n) => { selType = 'node'; selId = n; window._propsExplicit = true; renderProps(); }, nid);
          await p.waitForTimeout(150);
          await p.evaluate(() => { const d = document.querySelector('[data-section="power-inlets"]'); if (d) d.open = true; });
        };

        // la scheda c'è per chi non ha prese sue (con il titolo «Ingressi e connessioni»); un PDU ha le sue prese e non ce l'ha; aprirla non scrive niente
        await scheda('pdu1');
        assert.equal(await p.locator('[data-section="power-inlets"]').count(), 0, 'un PDU non ha la scheda');
        await scheda('srv1');
        assert.match(await p.evaluate(() => document.querySelector('[data-section="power-inlets"] summary').textContent), /Ingressi e connessioni|Inlets & connections/);
        assert.equal((await nodo('srv1')).rearItems, undefined, 'aprire la scheda non scrive niente nel documento');

        // dichiarare: una console, due ventole (una da 40 e una da 60 mm), ognuna col suo tipo
        await apriRetro(p);
        await p.click('[data-act="rear-item-add"][data-kind="console"]'); await p.waitForTimeout(150);
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        await p.click('[data-act="rear-item-add"][data-kind="fan"]'); await p.waitForTimeout(150);
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        await p.click('[data-act="rear-item-add"][data-kind="fan"]'); await p.waitForTimeout(150);
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        let items = (await nodo('srv1')).rearItems;
        assert.deepEqual(items.map((i) => [i.kind, i.type]), [['console', ''], ['fan', ''], ['fan', '']], 'tre voci, tipo non ancora indicato');
        assert.ok(items.every((i) => i.label && i.x === undefined), 'hanno un nome di partenza e nessuna posizione scritta');
        await p.selectOption('select[data-change="rear-item-field"][data-ifield="type"] >> nth=0', 'rj-45');
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        await p.selectOption('select[data-change="rear-item-field"][data-ifield="type"] >> nth=1', 'fan-40');
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        await p.selectOption('select[data-change="rear-item-field"][data-ifield="type"] >> nth=2', 'fan-60');
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        await p.fill('input[data-change="rear-item-field"][data-ifield="label"] >> nth=0', '  Console di servizio  '); await p.press('input[data-change="rear-item-field"][data-ifield="label"] >> nth=0', 'Tab'); await p.waitForTimeout(150);
        items = (await nodo('srv1')).rearItems;
        assert.deepEqual(items.map((i) => [i.kind, i.type, i.label === 'Console di servizio' || undefined]), [['console', 'rj-45', true], ['fan', 'fan-40', undefined], ['fan', 'fan-60', undefined]]);
        const prev = await p.evaluate(() => document.querySelector('[data-section="power-inlets"] .props-collapsible-preview').textContent);
        assert.match(prev, /(console): 1/); assert.match(prev, /(ventole|fans): 2/);
        // il tipo di una famiglia non vale per l'altra: un tipo fuori elenco diventa «non indicato»
        await p.evaluate(() => { document.querySelector('[data-section="power-inlets"]').open = true; });
        const liste = await p.evaluate(() => [...document.querySelectorAll('select[data-change="rear-item-field"][data-ifield="type"]')].map((s) => [...s.options].map((o) => o.value)));
        assert.equal(liste.length, 3, 'un menu per voce');
        assert.ok(liste[0].includes('rj-45') && liste[0].includes('de-9') && !liste[0].includes('usb-c') && !liste[0].includes('fan-40'), 'la console offre i suoi connettori, non USB né ventole');
        for (const l of liste.slice(1)) assert.ok(l.includes('fan-40') && l.includes('fan-80') && !l.includes('rj-45'), 'una ventola offre le sue misure, non i connettori');
        // chi ha un tipo di apparato senza scheda (passivo) non ne può aggiungere
        await scheda('srv2');
        assert.equal((await nodo('srv2')).rearItems, undefined);

        // IL RETRO: tre sagome sul server, niente sugli altri, in scala vera e senza sovrapporsi
        // (con un apparato selezionato l'app porta in primo piano le Proprietà a ogni disegno: per guardare il rack si deseleziona)
        await p.evaluate(() => { selType = null; selId = null; window._propsExplicit = false; switchRightTab('rack'); }); await p.waitForTimeout(300);
        await p.click('[data-act="rack-face"][data-face="rear"]'); await p.waitForTimeout(400);
        assert.equal(await p.locator('.rack-device[data-id="srv1"] .rear-item').count(), 3);
        assert.equal(await p.locator('.rack-device[data-id="srv2"] .rear-item').count(), 0, 'chi non ne ha dichiarati non ne mostra');
        assert.equal(await p.locator('.rack-device[data-id="srv1"] .rear-inlet').count(), 2, 'gli ingressi restano');
        const geom = await p.evaluate(() => {
          const ru = rackUPx(), dev = document.querySelector('.rack-device[data-id="srv1"]').getBoundingClientRect();
          const box = (el) => { const b = el.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; };
          return { ru, dev: { l: dev.left, r: dev.right, t: dev.top, b: dev.bottom },
            voci: [...document.querySelectorAll('.rack-device[data-id="srv1"] .rear-item .pc-svg')].map(box), ingressi: [...document.querySelectorAll('.rack-device[data-id="srv1"] .rear-inlet .pc-svg')].map(box) };
        });
        const k = geom.ru / 44.45;
        assert.ok(Math.abs(geom.voci[0].w - 16 * k) < 0.6 && Math.abs(geom.voci[0].h - 13.5 * k) < 0.6, 'RJ-45 in scala: ' + JSON.stringify(geom.voci[0]));
        assert.ok(Math.abs(geom.voci[1].w - 40 * k) < 0.6 && Math.abs(geom.voci[1].h - 40 * k) < 0.6, 'ventola 40 in scala');
        assert.ok(Math.abs(geom.voci[2].w - 60 * k) < 0.6, 'ventola 60 in scala');
        const tutte = geom.voci.concat(geom.ingressi);
        for (const b of tutte) assert.ok(b.l >= geom.dev.l - 1 && b.r <= geom.dev.r + 1 && b.t >= geom.dev.t - 1 && b.b <= geom.dev.b + 1, 'sta dentro l\'apparato: ' + JSON.stringify(b));
        for (let i = 0; i < tutte.length; i++) for (let j = i + 1; j < tutte.length; j++) {
          const a = tutte[i], b = tutte[j];
          assert.ok(a.r <= b.l + 0.5 || b.r <= a.l + 0.5 || a.b <= b.t + 0.5 || b.b <= a.t + 0.5, 'si sovrappongono: ' + i + ' e ' + j);
        }
        assert.match(await p.evaluate(() => document.querySelector('.rear-item[data-pitem="srv1:0"]').getAttribute('title')), /Console di servizio.*RJ-45/, 'il nome e il tipo stanno nel suggerimento');
        assert.equal(await p.locator('.power-cable').count(), 0, 'console e ventole non hanno cavi');

        // TRASCINARE: la console va dove la si lascia (frazione della scatola), dentro i limiti; un click non scrive; Ctrl+Z annulla
        const dev1 = await p.locator('.rack-device[data-id="srv1"]').boundingBox();
        const c0 = await p.locator('.rear-item[data-pitem="srv1:0"]').boundingBox();
        const cx = c0.x + c0.width / 2, cy = c0.y + c0.height / 2;
        await p.mouse.move(cx, cy); await p.mouse.down(); await p.mouse.move(cx + 25, cy, { steps: 4 });
        await p.mouse.move(dev1.x + dev1.width * 0.3, dev1.y + dev1.height * 0.4, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(250);
        items = (await nodo('srv1')).rearItems;
        assert.ok(Math.abs(items[0].x - 0.3) < 0.015 && Math.abs(items[0].y - 0.4) < 0.015, 'posizione scritta: ' + items[0].x + ', ' + items[0].y);
        assert.equal(items[1].x, undefined, 'le altre voci non si sono mosse e non hanno un campo');
        assert.equal(items[0].type, 'rj-45', 'gli altri campi della voce restano');
        const nuovo = await p.locator('.rear-item[data-pitem="srv1:0"]').boundingBox();
        assert.ok(Math.abs(nuovo.x + nuovo.width / 2 - (dev1.x + dev1.width * 0.3)) < 1.5, 'e il disegno sta lì');
        // fuori dalla scatola: l'INTERO disegno resta dentro (la ventola da 40 mm in 2U ha poco margine in alto e in basso)
        const f = await p.locator('.rear-item[data-pitem="srv1:1"]').boundingBox();
        await p.mouse.move(f.x + f.width / 2, f.y + f.height / 2); await p.mouse.down(); await p.mouse.move(dev1.x - 400, dev1.y - 400, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(250);
        const xAlto = (await nodo('srv1')).rearItems[1].x;   // dopo il primo spostamento (in alto a sinistra): è dove deve tornare l'annulla
        // Il VALORE scritto tiene l'intero disegno dentro: il ridisegno lo rimetterebbe a posto comunque (e un valore fuori misura
        // resterebbe nel documento), quindi si controlla la frazione scritta, non solo dove si vede.
        const interno = await p.evaluate(() => { const d = document.querySelector('.rack-device[data-id="srv1"]'); return { w: d.clientWidth, h: d.clientHeight }; });
        const scritta = (await nodo('srv1')).rearItems[1], mezzoX = (fb0w) => fb0w / 2 / interno.w;
        const fb0 = await p.locator('.rear-item[data-pitem="srv1:1"] .pc-svg').boundingBox();
        assert.ok(scritta.x >= mezzoX(fb0.width) - 0.004 && scritta.y >= fb0.height / 2 / interno.h - 0.004, 'la posizione SCRITTA tiene tutto il disegno dentro (in alto a sinistra): ' + scritta.x + ', ' + scritta.y);
        const fb = await p.locator('.rear-item[data-pitem="srv1:1"] .pc-svg').boundingBox();
        // dentro il riquadro INTERNO (il telaio ha 1 px di bordo in alto e 3 a sinistra): l'intero disegno, non solo il suo centro
        assert.ok(fb.x >= dev1.x + 2 && fb.y >= dev1.y + 0.5, 'la ventola trascinata in alto a sinistra resta tutta dentro: ' + JSON.stringify(fb));
        await p.mouse.move(fb.x + fb.width / 2, fb.y + fb.height / 2); await p.mouse.down(); await p.mouse.move(dev1.x + dev1.width + 400, dev1.y + dev1.height + 400, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(250);
        const fc = await p.locator('.rear-item[data-pitem="srv1:1"] .pc-svg').boundingBox();
        assert.ok(fc.x + fc.width <= dev1.x + dev1.width - 0.5 && fc.y + fc.height <= dev1.y + dev1.height - 1.5, 'e in basso a destra: ' + JSON.stringify(fc));
        const scritta2 = (await nodo('srv1')).rearItems[1];
        assert.ok(scritta2.x <= 1 - fc.width / 2 / interno.w + 0.004 && scritta2.y <= 1 - fc.height / 2 / interno.h + 0.004, 'la posizione SCRITTA tiene tutto il disegno dentro (in basso a destra): ' + scritta2.x + ', ' + scritta2.y);
        const prima = JSON.stringify((await nodo('srv1')).rearItems);
        const c2 = await p.locator('.rear-item[data-pitem="srv1:2"]').boundingBox();
        await p.mouse.click(c2.x + c2.width / 2, c2.y + c2.height / 2); await p.waitForTimeout(200);
        assert.equal(JSON.stringify((await nodo('srv1')).rearItems), prima, 'un click non scrive');
        await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
        assert.equal((await nodo('srv1')).rearItems[1].x, xAlto, 'Ctrl+Z annulla l\'ULTIMO spostamento della ventola (in basso a destra) e la riporta dov\'era prima (in alto a sinistra)');
        assert.ok(Math.abs((await nodo('srv1')).rearItems[0].x - 0.3) < 0.015, 'e lascia la console dov\'è');

        // toglierle: dalla scheda; l'ultima toglie anche la lista
        await p.evaluate(() => switchRightTab('props')); await p.waitForTimeout(200);
        await scheda('srv1');
        for (let n = 0; n < 3; n++) { await p.click('[data-act="rear-item-del"] >> nth=0'); await p.waitForTimeout(120); await p.evaluate(() => { const d = document.querySelector('[data-section="power-inlets"]'); if (d) d.open = true; }); }
        assert.equal((await nodo('srv1')).rearItems, undefined, 'l\'ultima voce tolta toglie anche la lista');
        await p.evaluate(() => switchRightTab('rack')); await p.waitForTimeout(300);
        assert.equal(await p.locator('.rear-item').count(), 0, 'e il retro non le disegna più');
      } finally {
        if (id) await p.evaluate(async (i) => { await fetch('/api/projects/' + i, { method: 'DELETE' }); }, id).catch(() => {});
        await p.close();
      }
    });

    await t.test('libreria «Moduli»: una scheda a parte, le tessere si trascinano sul retro e nascono dichiarate dove si lasciano, si selezionano e si tolgono', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      await p.addInitScript(() => localStorage.setItem('infranet.palette.strip.v1', '0'));   // si prova con la libreria intera
      let id = null;
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
        await p.waitForTimeout(1500);   // dopo il primo disegno: il progetto di avvio sostituirebbe quello aperto da noi
        id = await p.evaluate(async () => {
          const st = _buildDefaultState();
          st.racks = [{ id: 'r1', name: 'Rack 1', sizeU: 8 }]; st.currentRack = 'r1';
          const mk = (nid, type, name, u, sz, extra) => Object.assign({ id: nid, type, name, rackId: 'r1', rackU: u, sizeU: sz, ports: 2 }, extra || {});
          st.nodes = [
            mk('srv1', 'server', 'SRV-01', 4, 3, { powerInlets: [{ label: 'PSU 1', type: 'iec-60320-c14' }] }),
            mk('pdu1', 'pdu', 'PDU-A', 8, 1, { pduOutletCount: 8 }),
            mk('sw1', 'switch', 'SW-1', 1, 1),
          ];
          const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Libreria retro prova', state: st }) });
          return (await r.json()).id;
        });
        await p.evaluate((i) => loadProject(i), id);
        await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 10000 });
        await p.waitForTimeout(500);
        const nodo = (nid) => p.evaluate((x) => JSON.parse(JSON.stringify(nodeById(x))), nid);
        const visibili = (sel) => p.evaluate((s) => [...document.querySelectorAll(s)].filter((e) => e.offsetParent !== null).length, sel);
        const toast = () => p.evaluate(() => document.body.innerText);
        const sul = (tessera, nid, x, y) => p.dragAndDrop('.equip-item[data-type="' + tessera + '"]', '.rack-device[data-id="' + nid + '"]', { targetPosition: { x, y } });

        // DUE SCHEDE: «Dispositivi» (come sempre) e «Moduli»; la seconda NON sostituisce la prima
        assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#sidebar-left .lib-tab')].map((b) => b.dataset.tab + (b.classList.contains('active') ? '*' : ''))), ['devices*', 'rear']);
        const gruppiDisp = await visibili('#sidebar-left .palette-group:not(.rear-lib)');
        assert.ok(gruppiDisp >= 3, 'i gruppi dei dispositivi si vedono');
        assert.equal(await visibili('#sidebar-left .palette-group.rear-lib'), 0, 'quelli del retro no');
        assert.ok(await visibili('#sidebar-left .equip-item[data-type="server"]') >= 1, 'e i dispositivi restano trascinabili');
        await p.click('.lib-tab[data-tab="rear"]'); await p.waitForTimeout(200);
        assert.equal(await visibili('#sidebar-left .palette-group:not(.rear-lib)'), 0, 'sulla scheda Retro i dispositivi si nascondono');
        assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#sidebar-left .palette-group.rear-lib')].filter((g) => g.offsetParent).map((g) => g.dataset.paletteGroup)), ['rear_power', 'rear_outlet', 'rear_psu', 'rear_console', 'rear_usb', 'rear_net', 'rear_fan', 'rear_module']);
        const gettoni = await p.evaluate(() => [...document.querySelectorAll('#sidebar-left .rear-tile')].map((e) => e.dataset.type));
        for (const g of ['rear:power:iec-60320-c20', 'rear:console:rj-45', 'rear:console:de-9', 'rear:usb:usb-c', 'rear:fan:fan-40', 'rear:fan:fan-80']) assert.ok(gettoni.includes(g), 'tessera ' + g);
        assert.equal(gettoni.includes('rear:fan:other'), false, '«non indicato» non è una tessera');
        assert.ok(await p.evaluate(() => [...document.querySelectorAll('#sidebar-left .rear-tile')].every((e) => e.draggable && e.querySelector('svg') && e.querySelector('.rt-name').textContent.trim())), 'ogni tessera ha disegno, nome e si trascina');
        // la ricerca vale anche qui: «40 mm» lascia solo la ventola da 40
        await p.fill('#palette-search', '40 mm'); await p.waitForTimeout(200);
        assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#sidebar-left .rear-tile')].filter((e) => e.style.display !== 'none').map((e) => e.dataset.type)), ['rear:fan:fan-40']);
        assert.equal(await visibili('#sidebar-left .palette-group.rear-lib'), 1, 'e i gruppi vuoti spariscono');
        await p.fill('#palette-search', ''); await p.waitForTimeout(200);
        // la scheda si ricorda
        await p.reload({ waitUntil: 'load' });
        await p.waitForFunction(() => document.body.classList.contains('lib-tab-rear'), null, { timeout: 10000 });
        await p.evaluate((i) => loadProject(i), id);
        await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 10000 });
        await p.waitForTimeout(500);

        // SUL FRONTE la tessera nasce sul fronte (la faccia e' dichiarata: «front»), e si toglie per ripartire dal retro
        await sul('rear:console:rj-45', 'srv1', 120, 25); await p.waitForTimeout(300);
        assert.deepEqual(((await nodo('srv1')).rearItems || []).map((i) => [i.kind, i.type, i.face]), [['console', 'rj-45', 'front']], 'sul fronte nasce, con la faccia «front»');
        await p.evaluate(() => { const n = nodeById('srv1'); delete n.rearItems; if (typeof renderAll === 'function') renderAll(); });
        await p.waitForTimeout(200);

        // SUL RETRO: la tessera nasce dove la si lascia, dichiarata, e resta selezionata
        await p.click('[data-act="rack-face"][data-face="rear"]'); await p.waitForTimeout(400);
        const dev = await p.locator('.rack-device[data-id="srv1"]').boundingBox();
        await sul('rear:console:rj-45', 'srv1', 120, 40); await p.waitForTimeout(400);
        let items = (await nodo('srv1')).rearItems;
        assert.deepEqual(items.map((i) => [i.kind, i.type]), [['console', 'rj-45']], 'una console RJ-45 dichiarata');
        assert.ok(items[0].label && Number.isFinite(items[0].x) && Number.isFinite(items[0].y), 'con un nome di partenza e la posizione scritta');
        const c0 = await p.locator('.rear-item[data-pitem="srv1:0"]').boundingBox();
        assert.ok(Math.abs(c0.x + c0.width / 2 - (dev.x + 120)) < 3 && Math.abs(c0.y + c0.height / 2 - (dev.y + 40)) < 3, 'e il disegno sta dove l\'hai lasciata: ' + JSON.stringify([c0, dev]));
        assert.equal(await p.locator('.rear-item.selected').count(), 1, 'appena nata è selezionata');
        assert.equal(await p.locator('.rear-x').count(), 0, 'senza pulsanti sul disegno: si toglie con Canc o col cestino della scheda');
        // Ctrl+Z annulla (una foto per rilascio) e il documento torna com'era
        await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
        assert.equal((await nodo('srv1')).rearItems, undefined, 'Ctrl+Z toglie la tessera e anche la lista');
        // più tessere: console, ventola, USB, ingresso (questo finisce fra gli ingressi dell'apparato). Posizioni DENTRO l'apparato (largo ~318 px) e senza
        // sovrapporsi (i clic che seguono devono colpire l'elemento giusto); l'ingresso già presente sta a destra (x≈0,89).
        await sul('rear:console:rj-45', 'srv1', 120, 40); await p.waitForTimeout(300);
        await sul('rear:fan:fan-40', 'srv1', 170, 45); await p.waitForTimeout(300);
        await sul('rear:usb:usb-c', 'srv1', 230, 70); await p.waitForTimeout(300);
        await sul('rear:power:iec-60320-c20', 'srv1', 230, 20); await p.waitForTimeout(300);
        const n1 = await nodo('srv1');
        assert.deepEqual(n1.rearItems.map((i) => [i.kind, i.type]), [['console', 'rj-45'], ['fan', 'fan-40'], ['usb', 'usb-c']]);
        assert.deepEqual(n1.powerInlets.map((i) => i.type), ['iec-60320-c14', 'iec-60320-c20'], 'l\'ingresso va con gli ingressi, dopo quello che c\'era');
        assert.ok(Number.isFinite(n1.powerInlets[1].x), 'con la sua posizione');
        assert.equal(await p.locator('.rack-device[data-id="srv1"] .rear-item').count(), 3);
        assert.equal(await p.locator('.rack-device[data-id="srv1"] .rear-inlet').count(), 2);
        // in un angolo: il disegno INTERO resta dentro, anche il valore scritto
        await sul('rear:fan:fan-80', 'srv1', dev.width - 8, dev.height - 6); await p.waitForTimeout(300);
        const f80 = (await nodo('srv1')).rearItems[3], fb = await p.locator('.rear-item[data-pitem="srv1:3"] .pc-svg').boundingBox();
        assert.ok(f80.x < 1 && f80.y < 1, 'la frazione scritta è dentro la scatola: ' + f80.x + ', ' + f80.y);
        assert.ok(fb.x + fb.width <= dev.x + dev.width - 0.5 && fb.y + fb.height <= dev.y + dev.height - 0.5, 'e il disegno sta tutto dentro: ' + JSON.stringify([fb, dev]));
        // un apparato che non ha un retro da dichiarare (il PDU) rifiuta, con una frase
        const sulPdu = (await nodo('pdu1')).rearItems;
        await sul('rear:console:rj-45', 'pdu1', 100, 12); await p.waitForTimeout(300);
        assert.deepEqual((await nodo('pdu1')).rearItems, sulPdu, 'il PDU non riceve niente');
        assert.match(await toast(), /«PDU-A»/, 'e si dice perché');

        // SELEZIONARE e TOGLIERE: clic sull'elemento lo seleziona (uno solo); Canc lo toglie; Ctrl+Z lo riporta
        const fan = await p.locator('.rear-item[data-pitem="srv1:1"]').boundingBox();
        await p.mouse.click(fan.x + fan.width / 2, fan.y + fan.height / 2); await p.waitForTimeout(200);
        assert.equal(await p.locator('.rear-item.selected').count() + await p.locator('.rear-inlet.selected').count(), 1, 'un solo elemento selezionato');
        assert.equal(await p.locator('.rear-item[data-pitem="srv1:1"].selected').count(), 1, 'è la ventola');
        const prima = JSON.stringify((await nodo('srv1')).rearItems);
        await p.keyboard.press('Delete'); await p.waitForTimeout(300);
        items = (await nodo('srv1')).rearItems;
        assert.deepEqual(items.map((i) => i.kind), ['console', 'usb', 'fan'], 'Canc toglie solo la ventola da 40 (restano console, USB e la ventola da 80)');
        assert.equal(await p.locator('.rear-item.selected, .rear-inlet.selected').count(), 0, 'e non resta niente di selezionato');
        await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
        assert.equal(JSON.stringify((await nodo('srv1')).rearItems), prima, 'Ctrl+Z la riporta, identica');
        // Esc deseleziona senza scrivere
        const usb = await p.locator('.rear-item[data-pitem="srv1:2"]').boundingBox();
        await p.mouse.click(usb.x + usb.width / 2, usb.y + usb.height / 2); await p.waitForTimeout(200);
        assert.equal(await p.locator('.rear-item[data-pitem="srv1:2"].selected').count(), 1, 'un clic sulla USB la seleziona');
        await p.keyboard.press('Escape'); await p.waitForTimeout(200);
        assert.equal(await p.locator('.rear-item.selected').count(), 0, 'Esc deseleziona');
        assert.equal(JSON.stringify((await nodo('srv1')).rearItems), prima, 'senza scrivere');
        // riselezionata: nessun pulsante rosso sul disegno, si toglie solo con Canc (o col cestino della scheda)
        // ⚠️ Due clic sullo STESSO elemento entro 450 ms sono un doppio clic (apre la scheda e porta in primo piano Proprieta', nascondendo il rack):
        // qui il secondo e' un clic NUOVO, non la meta' di un doppio, quindi si aspetta di piu' della finestra.
        await p.waitForTimeout(600);
        await p.mouse.click(usb.x + usb.width / 2, usb.y + usb.height / 2); await p.waitForTimeout(200);
        assert.equal(await p.locator('.rear-x').count(), 0, 'nessun pulsante rosso sul disegno');
        await p.keyboard.press('Delete'); await p.waitForTimeout(300);
        assert.deepEqual((await nodo('srv1')).rearItems.map((i) => i.kind), ['console', 'fan', 'fan'], 'Canc toglie la USB scelta');
        // l'ingresso aggiunto dalla libreria si seleziona e si toglie come gli altri elementi (e lascia quello che c'era)
        const ing = await p.locator('.rear-inlet[data-pinlet="srv1:1"]').boundingBox();
        await p.mouse.click(ing.x + ing.width / 2, ing.y + ing.height / 2); await p.waitForTimeout(200);
        assert.equal(await p.locator('.rear-inlet[data-pinlet="srv1:1"].selected').count(), 1, 'anche un ingresso si seleziona');
        await p.keyboard.press('Delete'); await p.waitForTimeout(300);
        assert.deepEqual((await nodo('srv1')).powerInlets.map((i) => i.type), ['iec-60320-c14'], 'e si toglie con Canc');

        // IL TETTO: a 16 voci non ne nascono altre, con una frase
        await p.evaluate(() => { const n = nodeById('srv1'); n.rearItems = Array.from({ length: 16 }, (_, i) => ({ kind: 'fan', type: 'fan-40', label: 'V' + i, x: 0.05 + 0.05 * i, y: 0.5 })); renderAll(); });
        await p.waitForTimeout(300);
        await sul('rear:usb:usb-c', 'srv1', 200, 40); await p.waitForTimeout(300);
        assert.equal((await nodo('srv1')).rearItems.length, 16, 'oltre il tetto non si aggiunge');
        assert.match(await toast(), /non ce ne stanno altri \(massimo 16\)|No room for more on «SRV-01» \(maximum 16\)/, 'e si dice quanti ne stanno');
      } finally {
        if (id) await p.evaluate(async (i) => { await fetch('/api/projects/' + i, { method: 'DELETE' }); }, id).catch(() => {});
        await p.close();
      }
    });

    await t.test('moduli sul retro: alimentatore a modulo (ingresso con la cornice, il cavo resta attaccato all\'ingresso), vassoi, schede di linea e lastre dalla libreria e dalla scheda', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      await p.addInitScript(() => localStorage.setItem('infranet.palette.strip.v1', '0'));   // si prova con la libreria intera
      let id = null;
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
        await p.waitForTimeout(1500);   // dopo il primo disegno: il progetto di avvio sostituirebbe quello aperto da noi
        id = await p.evaluate(async () => {
          const st = _buildDefaultState();
          st.racks = [{ id: 'r1', name: 'Rack 1', sizeU: 12 }]; st.currentRack = 'r1';
          const mk = (nid, type, name, u, sz, extra) => Object.assign({ id: nid, type, name, rackId: 'r1', rackU: u, sizeU: sz, ports: 2 }, extra || {});
          st.nodes = [mk('srv1', 'server', 'SRV-01', 5, 2), mk('sw2', 'switch', 'CHASSIS-1', 8, 3), mk('pdu1', 'pdu', 'PDU-A', 12, 1, { pduOutletCount: 8 }), mk('sw1', 'switch', 'SW-1', 1, 1)];
          const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Moduli retro prova', state: st }) });
          return (await r.json()).id;
        });
        await p.evaluate((i) => loadProject(i), id);
        await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 10000 });
        await p.waitForTimeout(500);
        const nodo = (nid) => p.evaluate((x) => JSON.parse(JSON.stringify(nodeById(x))), nid);
        const sul = async (tessera, nid, x, y) => { await p.evaluate((s) => { const e = document.querySelector('.equip-item[data-type="' + s + '"]'); if (e) e.scrollIntoView({ block: 'center' }); }, tessera); await p.dragAndDrop('.equip-item[data-type="' + tessera + '"]', '.rack-device[data-id="' + nid + '"]', { targetPosition: { x, y } }); await p.waitForTimeout(350); };
        // dentro l'apparato: il disegno INTERO sta nel riquadro dell'apparato
        const dentro = async (sel, nid) => {
          const d = await p.locator('.rack-device[data-id="' + nid + '"]').boundingBox(), b = await p.locator(sel + ' > svg').first().boundingBox();
          return b.x >= d.x - 0.5 && b.y >= d.y - 0.5 && b.x + b.width <= d.x + d.width + 0.5 && b.y + b.height <= d.y + d.height + 0.5;
        };

        // LA LIBRERIA: sei gruppi; i moduli e i vassoi hanno le loro tessere
        await p.click('.lib-tab[data-tab="rear"]'); await p.waitForTimeout(200);
        assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('#sidebar-left .palette-group.rear-lib')].filter((g) => g.offsetParent).map((g) => g.dataset.paletteGroup)), ['rear_power', 'rear_outlet', 'rear_psu', 'rear_console', 'rear_usb', 'rear_net', 'rear_fan', 'rear_module']);
        const gettoni = await p.evaluate(() => [...document.querySelectorAll('#sidebar-left .rear-tile')].map((e) => e.dataset.type));
        for (const g of ['rear:psu:iec-60320-c14', 'rear:psu:dc-terminal', 'rear:fan:fan-tray-1u', 'rear:fan:fan-tray-2u', 'rear:module:blank-card', 'rear:module:line-card', 'rear:module:supervisor', 'rear:module:blank-psu']) assert.ok(gettoni.includes(g), 'tessera ' + g);
        assert.equal(gettoni.some((g) => /pcie/.test(g)), false, 'nessun modulo INTERNO: niente schede PCIe (solo cio che si monta e si vede dal retro)');
        assert.equal(gettoni.includes('rear:module:other'), false, '«non indicato» non è una tessera');
        await p.click('[data-act="rack-face"][data-face="rear"]'); await p.waitForTimeout(400);
        const dev = await p.locator('.rack-device[data-id="srv1"]').boundingBox();

        // ALIMENTATORE A MODULO: nasce come INGRESSO con la cornice; l'intero modulo sta dentro l'apparato
        await sul('rear:psu:iec-60320-c14', 'srv1', dev.width - 50, 28);
        let n1 = await nodo('srv1');
        assert.deepEqual(n1.powerInlets.map((i) => [i.type, i.module]), [['iec-60320-c14', true]], 'un ingresso C14 con la cornice del modulo');
        assert.ok(Number.isFinite(n1.powerInlets[0].x), 'con la sua posizione');
        assert.equal(await p.locator('.rear-inlet.module[data-pinlet="srv1:0"]').count(), 1);
        assert.equal(await p.locator('.rear-inlet.module[data-pinlet="srv1:0"].selected').count(), 1, 'appena nato è selezionato');
        assert.equal(await dentro('.rear-inlet.module[data-pinlet="srv1:0"]', 'srv1'), true, 'il modulo intero è dentro l\'apparato');
        const k = (await p.evaluate(() => rackUPx())) / 44.45, mb = await p.locator('.rear-inlet.module[data-pinlet="srv1:0"] > svg').boundingBox();
        assert.ok(Math.abs(mb.width - 73.5 * k) < 0.8 && Math.abs(mb.height - 39 * k) < 0.8, 'in scala vera: 73,5 × 39 mm (' + mb.width + ' × ' + mb.height + ')');
        await sul('rear:psu:iec-60320-c14', 'srv1', dev.width - 120, 28);

        // MODULI e VASSOI dalla libreria: nascono come elementi del retro, con un nome di partenza e dentro l'apparato
        await sul('rear:module:blank-psu', 'srv1', 100, 28);
        await sul('rear:fan:fan-tray-1u', 'srv1', 220, 28);
        let items = (await nodo('srv1')).rearItems;
        assert.deepEqual(items.map((i) => [i.kind, i.type]), [['module', 'blank-psu'], ['fan', 'fan-tray-1u']]);
        assert.ok(items.every((i) => i.label && Number.isFinite(i.x)), 'con un nome e la posizione scritta');
        assert.equal(await dentro('.rear-item[data-pitem="srv1:0"]', 'srv1'), true, 'la lastra del vano alimentatore sta dentro l\'apparato');
        const sch = await p.locator('.rear-item[data-pitem="srv1:0"] > svg').boundingBox();
        assert.ok(Math.abs(sch.width - 73.5 * k) < 0.8 && Math.abs(sch.height - 39 * k) < 0.8, 'in scala vera: 73,5 × 39 mm');

        // il telaio da 3U: scheda di linea, supervisor, lastra, ingresso C20 a modulo, vassoio 2U; tutto dentro, il bordo non taglia niente
        const dev2 = await p.locator('.rack-device[data-id="sw2"]').boundingBox();
        await sul('rear:module:supervisor', 'sw2', 130, 24);
        await sul('rear:module:line-card', 'sw2', 130, 62);
        await sul('rear:module:line-card', 'sw2', 2, 2);       // all'angolo: l'intero disegno resta dentro
        await sul('rear:psu:iec-60320-c20', 'sw2', dev2.width - 45, 24);
        await sul('rear:module:blank-psu', 'sw2', dev2.width - 45, 62);
        await sul('rear:psu:iec-60320-c14', 'sw2', 2, 2);      // un alimentatore a modulo all'angolo: l'INTERO modulo resta dentro (non i limiti stretti degli ingressi)
        const it2 = (await nodo('sw2')).rearItems;
        assert.deepEqual(it2.map((i) => [i.kind, i.type]), [['module', 'supervisor'], ['module', 'line-card'], ['module', 'line-card'], ['module', 'blank-psu']]);
        for (let i = 0; i < it2.length; i++) assert.equal(await dentro('.rear-item[data-pitem="sw2:' + i + '"]', 'sw2'), true, 'sw2 modulo ' + i + ' dentro');
        assert.equal(await dentro('.rear-inlet.module[data-pinlet="sw2:0"]', 'sw2'), true, 'anche l\'alimentatore del telaio');
        assert.equal(await dentro('.rear-inlet.module[data-pinlet="sw2:1"]', 'sw2'), true, 'e quello lasciato all\'angolo');
        const angolo = it2[2];
        assert.ok(angolo.x > 0.2 && angolo.y >= 0.02, 'la posizione SCRITTA tiene il disegno dentro (' + angolo.x + ', ' + angolo.y + ')');

        // CANC toglie l'alimentatore a modulo selezionato (un click lo seleziona); l'altro resta
        const m2 = await p.locator('.rear-inlet.module[data-pinlet="srv1:1"] > svg').boundingBox();
        await p.mouse.click(m2.x + 6, m2.y + m2.height / 2); await p.waitForTimeout(200);
        assert.equal(await p.locator('.rear-inlet.module[data-pinlet="srv1:1"].selected').count(), 1, 'un click lo seleziona');
        await p.keyboard.press('Delete'); await p.waitForTimeout(300);
        assert.equal((await nodo('srv1')).powerInlets.length, 1, 'Canc toglie un alimentatore');
        await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
        assert.equal((await nodo('srv1')).powerInlets.length, 2, 'Ctrl+Z lo riporta');

        // TRASCINARE un alimentatore a modulo fuori dall'apparato: l'INTERO modulo resta dentro (limiti larghi, non quelli stretti degli ingressi)
        const m3 = await p.locator('.rear-inlet.module[data-pinlet="srv1:1"] > svg').boundingBox();
        await p.mouse.move(m3.x + 6, m3.y + m3.height / 2); await p.mouse.down(); await p.mouse.move(dev.x - 300, dev.y - 300, { steps: 6 }); await p.mouse.up(); await p.waitForTimeout(300);
        const pi = (await nodo('srv1')).powerInlets[1];
        assert.ok(pi.x >= (73.5 / 2) / 480 - 0.004 && pi.x < 0.2, 'la posizione SCRITTA tiene il modulo intero dentro a sinistra (' + pi.x + ')');
        assert.equal(await dentro('.rear-inlet.module[data-pinlet="srv1:1"]', 'srv1'), true, 'e il disegno sta dentro');

        // LA SCHEDA: «Alimentatore a modulo» si spunta e si toglie sull'ingresso; il blocco «Moduli» ha i suoi tipi
        await p.evaluate(() => { selType = 'node'; selId = 'srv1'; window._propsExplicit = true; renderProps(); }); await p.waitForTimeout(250);
        await p.evaluate(() => { const d = document.querySelector('[data-section="power-inlets"]'); if (d) d.open = true; });
        const casella = p.locator('input[data-ifield="module"] >> nth=0');
        assert.equal(await casella.isChecked(), true, 'l\'ingresso nato dalla libreria ha la spunta');
        await casella.uncheck(); await p.waitForTimeout(250);
        assert.equal('module' in (await nodo('srv1')).powerInlets[0], false, 'tolta la spunta, il campo sparisce (mai un false scritto)');
        await p.evaluate(() => { const d = document.querySelector('[data-section="power-inlets"]'); if (d) d.open = true; });
        await p.locator('input[data-ifield="module"] >> nth=0').check(); await p.waitForTimeout(250);
        assert.equal((await nodo('srv1')).powerInlets[0].module, true, 'rimessa');
        await p.evaluate(() => { const d = document.querySelector('[data-section="power-inlets"]'); if (d) d.open = true; });
        await apriRetro(p);
        await p.click('[data-act="rear-item-add"][data-kind="module"]'); await p.waitForTimeout(250);
        items = (await nodo('srv1')).rearItems;
        assert.deepEqual([items[2].kind, items[2].type], ['module', ''], 'dalla scheda nasce un modulo non indicato');
        await p.evaluate(() => { const d = document.querySelector('[data-section="power-inlets"]'); if (d) d.open = true; });
        const menu = await p.evaluate(() => [...document.querySelectorAll('select[data-change="rear-item-field"][data-ifield="type"]')].map((s) => [...s.options].map((o) => o.value)));
        const mm = menu[menu.length - 1], vent = menu.find((l) => l.includes('fan-40'));
        assert.ok(mm.includes('supervisor') && mm.includes('line-card') && mm.includes('blank-card') && !mm.includes('fan-40') && !mm.includes('psu-1u') && !mm.some((v) => /pcie/.test(v)), 'un modulo offre i suoi tipi (non le ventole, non l\'alimentatore: quello e\' un ingresso)');
        assert.ok(vent.includes('fan-tray-1u') && vent.includes('fan-tray-2u') && vent.includes('fan-80'), 'una ventola offre anche i vassoi');
        assert.match(await p.evaluate(() => document.querySelector('[data-section="power-inlets"] .props-collapsible-preview').textContent), /(moduli|modules): 2/);
        // IL CAVO (per ultimo: il cavo disegnato copre l'apparato sotto di se' e i rilasci della libreria ci inciamperebbero).
        // Si torna al rack: con un apparato selezionato l'app porta in primo piano le Proprieta'.
        await p.evaluate(() => { selType = null; selId = null; window._propsExplicit = false; switchRightTab('rack'); }); await p.waitForTimeout(300);
        // si attacca all'INGRESSO dentro la cornice (non al centro del modulo)
        const anc = await p.evaluate(() => { const a = document.querySelector('.rear-inlet.module[data-pinlet="srv1:0"] .rear-anchor').getBoundingClientRect(); return { x: a.x + a.width / 2, y: a.y + a.height / 2 }; });
        const mb0 = await p.locator('.rear-inlet.module[data-pinlet="srv1:0"]').boundingBox();
        assert.ok(anc.x > mb0.x + mb0.width / 2 + 3, 'il punto d\'attacco sta a destra del centro del modulo, dov\'e\' l\'ingresso');
        const presa = await p.locator('.rack-device[data-id="pdu1"] .pdu-power-outlet >> nth=2').boundingBox();
        await p.mouse.move(anc.x, anc.y); await p.mouse.down({ button: 'right' });
        await p.mouse.move(presa.x + presa.width / 2, presa.y + presa.height / 2, { steps: 8 }); await p.mouse.up({ button: 'right' }); await p.waitForTimeout(400);
        const sp = (await nodo('pdu1')).powerOutlets;
        assert.equal(sp[2].connectionOvr.deviceId, 'srv1', 'il collegamento sta SULLA PRESA, come sempre');
        assert.equal(sp[2].connectionOvr.portName, 'Ingresso 1');
        assert.equal(await p.locator('.power-cable').count(), 1, 'e il cavo si disegna');
        const inizio = await p.evaluate(() => { const c = document.querySelector('.power-cable'), vp = document.getElementById('rack-viewport').getBoundingClientRect(), m = /M\s*(-?[\d.]+)[ ,]+(-?[\d.]+)/.exec(c.getAttribute('d')); return { x: +m[1] + vp.left, y: +m[2] + vp.top }; });
        assert.ok(Math.abs(inizio.x - anc.x) < 2 && Math.abs(inizio.y - anc.y) < 2, 'il cavo parte dal punto d\'attacco dell\'ingresso: ' + JSON.stringify([inizio, anc]));

      } finally {
        if (id) await p.evaluate(async (i) => { await fetch('/api/projects/' + i, { method: 'DELETE' }); }, id).catch(() => {});
        await p.close();
      }
    });

    await t.test('telaio modulare: la sezione «Slot» dai 2U, schede dichiarate a mano con porte VERE numerate di seguito, disposizione a coppie (anche in banchi), supervisor accanto alla grata, un cavo ferma lo spostamento, un modello a catalogo non toglie le porte', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 1500 } });
      let id = null;
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
        await p.waitForTimeout(1500);   // dopo il primo disegno: il progetto di avvio sostituirebbe quello aperto da noi
        id = await p.evaluate(async () => {
          const st = _buildDefaultState();
          st.racks = [{ id: 'r1', name: 'Rack 1', sizeU: 24 }]; st.currentRack = 'r1';
          const mk = (nid, type, name, u, sz, ports) => ({ id: nid, type, name, rackId: 'r1', rackU: u, sizeU: sz, ports });
          st.nodes = [mk('sw1', 'switch', 'CORE-1', 3, 6, 0), mk('sw2', 'switch', 'SW-24', 1, 1, 24), mk('srv1', 'server', 'SRV-1', 20, 2, 2), mk('sw3', 'switch', 'EDGE-2U', 10, 2, 8)];
          const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Telaio prova', state: st }) });
          return (await r.json()).id;
        });
        await p.evaluate((i) => loadProject(i), id);
        await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 10000 });
        await p.waitForTimeout(500);
        const nodo = (nid) => p.evaluate((x) => JSON.parse(JSON.stringify(nodeById(x))), nid);
        const apri = () => p.evaluate(() => { const d = document.querySelector('[data-section="chassis"]'); if (d) d.open = true; });
        const sezione = async (nid) => { await p.evaluate((x) => { selType = 'node'; selId = x; window._propsExplicit = true; renderProps(); }, nid); await apri(); return (await p.locator('[data-section="chassis"]').count()) === 1; };
        const aggiungi = async () => { await apri(); await p.click('[data-act="chassis-add"]'); await p.waitForTimeout(250); await apri(); };
        const campo = async (i, f, v) => { await apri(); const sel = '[data-sindex="' + i + '"][data-sfield="' + f + '"]'; if (f === 'kind' || f === 'media') await p.selectOption(sel, v); else { await p.fill(sel, String(v)); await p.press(sel, 'Tab'); } await p.waitForTimeout(250); await apri(); };
        const alRack = async () => { await p.evaluate(() => { selType = null; selId = null; window._propsExplicit = false; switchRightTab('rack'); renderAll(); }); await p.waitForTimeout(400); };
        const box = (pid) => p.locator('.rack-device[data-id="sw1"] [data-pid="' + pid + '"]').boundingBox();
        // tutte le porte di uno slot stanno dentro la cornice dello slot (il disegno non esce dalla scheda)
        const dentroSlot = async (n) => {
          const s = await p.locator('.rack-device[data-id="sw1"] .chassis-slot[data-slot="' + n + '"]').boundingBox();
          const bs = await p.locator('.rack-device[data-id="sw1"] .chassis-slot[data-slot="' + n + '"] [data-pid]').evaluateAll((els) => els.map((e) => { const b = e.getBoundingClientRect(); return [b.x, b.y, b.width, b.height]; }));
          return bs.length > 0 && bs.every(([x, y, w, h]) => x >= s.x - 0.5 && y >= s.y - 0.5 && x + w <= s.x + s.width + 0.5 && y + h <= s.y + s.height + 0.5);
        };

        // LA SEZIONE: solo per gli apparati di rete dai 2U in su (un 1U e un server no)
        assert.equal(await sezione('sw2'), false, 'su un 1U non compare');
        assert.equal(await sezione('srv1'), false, 'su un server non compare');
        assert.equal(await sezione('sw1'), true, 'su un 6U compare');
        assert.equal(await sezione('sw3'), true, 'su un 2U compare');

        // un apparato con porte già CABLATE non passa agli slot (quelle porte sparirebbero dal frontale): si dice e non si tocca
        await p.evaluate(() => { state.links.push({ id: 'L0', src: 'sw3-1', dst: 'srv1-2' }); renderAll(); });
        await sezione('sw3'); await p.click('[data-act="chassis-add"]'); await p.waitForTimeout(250);
        let n3 = await nodo('sw3');
        assert.equal(n3.chassis, undefined, 'con un cavo sulle porte il primo slot non nasce');
        assert.equal(n3.ports, 8, 'e le porte restano');
        await p.evaluate(() => { state.links = state.links.filter((l) => l.id !== 'L0'); renderAll(); });

        // IL TELAIO: 4 slot dichiarati a mano → 74 porte vere (24 + 48 + 2) e una lastra
        await sezione('sw1');
        await aggiungi(); await campo(0, 'ports', 24); await campo(0, 'media', 'sfp'); await campo(0, 'label', 'X9400-LC-24XY');
        await aggiungi(); await campo(1, 'ports', 48); await campo(1, 'media', 'rj45');
        await aggiungi(); await campo(2, 'kind', 'supervisor'); await campo(2, 'ports', 2); await campo(2, 'media', 'sfp');
        await aggiungi(); await campo(3, 'kind', 'blank');
        let n1 = await nodo('sw1');
        assert.equal(n1.ports, 74, '`node.ports` è la somma delle porte degli slot');
        assert.deepEqual(n1.chassis.slots.map((s) => [s.kind, s.ports, s.media, s.label]), [['card', 24, 'sfp', 'X9400-LC-24XY'], ['card', 48, 'rj45', ''], ['supervisor', 2, 'sfp', ''], ['blank', 0, '', '']]);
        assert.match(await p.evaluate(() => document.querySelector('[data-section="chassis"]').textContent), /1.{1,3}24/, 'la scheda dice quali porte ha');

        // IL FRONTALE (uno sopra l'altro): porte vere, tutte dentro la loro scheda, a coppie con le dispari sopra
        await alRack();
        assert.equal(await p.locator('.rack-device[data-id="sw1"] [data-pid]').count(), 74, 'le 74 porte sono disegnate');
        assert.equal(await p.locator('.rack-device[data-id="sw1"] .chassis-slot').count(), 4);
        assert.equal(await p.locator('.rack-device[data-id="sw1"] .chassis-slot.chassis-blank .chassis-screw').count(), 2, 'la lastra ha le sue due viti');
        assert.equal(await p.locator('.rack-device[data-id="sw1"] .chassis-slot.chassis-blank [data-pid]').count(), 0, 'e nessuna porta');
        for (const s of [1, 2, 3]) assert.equal(await dentroSlot(s), true, 'slot ' + s + ': le porte stanno dentro la scheda (anche le 48)');
        const [b1, b2, b3] = [await box('sw1-1'), await box('sw1-2'), await box('sw1-3')];
        assert.ok(Math.abs(b1.x - b2.x) < 1 && b2.y > b1.y + 4, 'la 1 sta sopra la 2');
        assert.ok(Math.abs(b1.y - b3.y) < 1 && b3.x > b1.x + 4, 'e la 3 accanto alla 1, sulla stessa riga');
        assert.equal(await p.locator('.chassis-slot[data-slot="2"] .port-num').evaluateAll((els) => els.filter((e) => getComputedStyle(e).display !== 'none').length), 48, 'sulle 48 porte i numeri ci sono');
        assert.equal(await p.locator('.chassis-slot[data-slot="1"] .rack-port-unit.uplink').count(), 24, 'le porte SFP hanno la gabbia argento');
        assert.equal(await p.locator('.chassis-slot[data-slot="2"] .rack-port-unit.uplink').count(), 0, 'quelle RJ-45 no');
        assert.match(await p.locator('.rack-device[data-id="sw1"] [data-pid="sw1-30"]').getAttribute('title'), /2.*6.*30/, 'la porta 30 si dice: slot 2, porta 6, n° 30');
        assert.equal(await p.locator('.chassis-slot[data-slot="1"] .port-num >> nth=23').textContent(), '24', 'il numero stampato è quello della scheda');
        // il supervisor: le sue porte accanto alla leva, MAI sopra la grata d'aria
        const sp = await box('sw1-73'), grata = await p.locator('.chassis-slot[data-slot="3"] .chassis-vents').boundingBox();
        assert.ok(sp.x + sp.width <= grata.x, 'le porte del supervisor stanno a sinistra della grata');

        // UN CAVO sulla porta 30 (slot 2): cambiare le porte dello slot 1 o toglierlo è RIFIUTATO, niente si sposta
        await p.evaluate(() => { state.links.push({ id: 'L1', src: 'sw1-30', dst: 'srv1-1' }); renderAll(); });
        await sezione('sw1'); await campo(0, 'ports', 20);
        assert.equal((await nodo('sw1')).chassis.slots[0].ports, 24, 'con un cavo più avanti le porte dello slot 1 non cambiano');
        assert.match(await p.evaluate(() => document.body.innerText), /30/, 'e si dice quale porta si muoverebbe');
        await apri(); await p.click('[data-act="chassis-del"][data-sindex="0"]'); await p.waitForTimeout(250);
        assert.equal((await nodo('sw1')).chassis.slots.length, 4, 'togliere lo slot 1 è rifiutato per lo stesso motivo');
        // un cavo DENTRO la parte che non si muove non ferma niente: aggiungere porte allo slot 3 sposta solo ciò che viene dopo (nulla)
        await campo(2, 'ports', 4);
        assert.equal((await nodo('sw1')).ports, 76, 'allo slot 3 si possono aggiungere porte: nessun cavo dopo');
        await campo(2, 'ports', 2);
        await p.evaluate(() => { state.links = state.links.filter((l) => l.id !== 'L1'); renderAll(); });
        await campo(0, 'ports', 20);
        assert.equal((await nodo('sw1')).ports, 70, 'senza il cavo si può: 20 + 48 + 2');
        await campo(0, 'ports', 24);
        assert.equal((await nodo('sw1')).ports, 74);

        // SLOT AFFIANCATI: banchi a due colonne (dispari | pari), bilanciati, dentro la scheda; le porte del supervisor in alto, sopra la grata MAI
        await apri(); await p.selectOption('[data-change="chassis-axis"]', 'v'); await p.waitForTimeout(300);
        await alRack();
        assert.equal(await p.locator('.rack-device[data-id="sw1"] .chassis-slots.chassis-v').count(), 1);
        assert.deepEqual(await p.evaluate(() => [...document.querySelectorAll('.rack-device[data-id="sw1"] .chassis-slot[data-slot]')].map((s) => [...s.querySelectorAll('.chassis-bank')].map((b) => b.querySelectorAll('[data-pid]').length))), [[12, 12], [16, 16, 16], [2], []], '24 → 12+12, 48 → 16+16+16, supervisor 2');
        assert.equal(await p.locator('.chassis-slot .chassis-ports.dense').count(), 0, 'fino a 48 porte i numeri si leggono');
        assert.equal(await p.locator('.chassis-slot[data-slot="2"] .port-num').evaluateAll((els) => els.filter((e) => getComputedStyle(e).display !== 'none').length), 48, 'anche sulle 48 porte (affiancati)');
        for (const s of [1, 2, 3]) assert.equal(await dentroSlot(s), true, 'verticale, slot ' + s + ': le porte stanno dentro la scheda');
        const [v1, v2, v3, v13] = [await box('sw1-1'), await box('sw1-2'), await box('sw1-3'), await box('sw1-13')];
        assert.ok(Math.abs(v1.y - v2.y) < 1 && v2.x > v1.x + 4, 'la coppia 1|2 sta sulla stessa riga: dispari a sinistra');
        assert.ok(Math.abs(v1.x - v3.x) < 1 && v3.y > v1.y + 4, 'la 3 sotto la 1: si scende a coppie');
        assert.ok(v13.x > v2.x + 4 && Math.abs(v13.y - v1.y) < 1, 'il secondo banco comincia dalla 13, in alto come il primo');
        const sv = await box('sw1-73'), gv = await p.locator('.chassis-slot[data-slot="3"] .chassis-vents').boundingBox();
        assert.ok(sv.y + sv.height <= gv.y, 'verticale: le porte del supervisor stanno sopra la grata, non dentro');

        // «APPLICA MODELLO»: un modello senza porte proprie (telaio a catalogo) cambia marca e modello, NON le porte degli slot
        await sezione('sw1');
        const dopo = await p.evaluate(async () => {
          const input = document.querySelector('[data-change="apply-device-type"]');
          if (!input) return { errore: 'input «Applica modello» assente' };
          input.value = 'Cisco Nexus 9508'; input.dispatchEvent(new Event('change', { bubbles: true }));
          await new Promise((resolve) => requestAnimationFrame(resolve));
          const n = nodeById('sw1');
          return { model: n.model, brand: n.brand, ports: n.ports, slots: n.chassis && n.chassis.slots.length };
        });
        assert.ok(!dopo.errore, dopo.errore || '');
        assert.deepEqual([dopo.brand, dopo.model, dopo.ports, dopo.slots], ['Cisco', 'Nexus 9508', 74, 4], 'il modello cambia nome, le 74 porte dichiarate restano');

        // dopo il modello il frontale disegna ancora tutto
        await alRack();
        assert.equal(await p.locator('.rack-device[data-id="sw1"] [data-pid]').count(), 74, 'dopo il modello le porte sono ancora tutte disegnate');
        assert.equal(await p.locator('.rack-device[data-id="sw1"] .chassis-slot').count(), 4);
      } finally {
        if (id) await p.evaluate(async (i) => { await fetch('/api/projects/' + i, { method: 'DELETE' }); }, id).catch(() => {});
        await p.close();
      }
    });

    await t.test('modulo inserito: il campo compare solo dove c\'e\' un alloggiamento — su OGNI tipo di apparato, e coincide col frontale — si dichiara, parla col cavo, vale per telaio e combo', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 1250 } });
      let id = null;
      const errs = []; p.on('pageerror', (e) => errs.push(String(e.message).slice(0, 200)));
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
        await p.waitForTimeout(1500);   // dopo il primo disegno: il progetto di avvio sostituirebbe quello aperto da noi
        // un apparato per OGNI tipo (tranne piani e stanze), 6 porte e un frontale con 2 alloggiamenti in coda; piu' quattro apparati per i flussi
        id = await p.evaluate(async () => {
          const tipi = Object.keys(TYPES).filter((k) => !(TYPES[k].isFloor && !TYPES[k].hasIP && !TYPES[k].isPassive));
          const st = _buildDefaultState(); st.racks = []; st.nodes = []; st.links = [];
          let rackNo = 0, used = 99;
          const posto = (sz) => { if (used + sz > 42) { rackNo++; st.racks.push({ id: 'r' + rackNo, name: 'Rack ' + rackNo, sizeU: 42 }); used = 0; } const u = used + 1; used += sz; return { rackId: 'r' + rackNo, rackU: u, sizeU: sz }; };
          const SFP = { separateSfp: true, sfpCount: 2 };
          for (const k of tipi) { const n = { id: 't_' + k, type: k, name: k, ports: 6, frontPanel: Object.assign({}, SFP) }; if (TYPES[k].isRack) Object.assign(n, posto(TYPES[k].sizeU || 1)); st.nodes.push(n); }
          st.nodes.push(Object.assign({ id: 'xA', type: 'switch', name: 'ZA', ports: 6, frontPanel: Object.assign({}, SFP) }, posto(1)));
          st.nodes.push(Object.assign({ id: 'xB', type: 'switch', name: 'ZB', ports: 6, frontPanel: Object.assign({}, SFP) }, posto(1)));
          st.nodes.push(Object.assign({ id: 'xC', type: 'switch', name: 'ZC', ports: 6, chassis: { axis: 'h', slots: [{ kind: 'card', label: '', ports: 4, media: 'rj45' }, { kind: 'card', label: '', ports: 2, media: 'sfp' }] } }, posto(2)));
          st.nodes.push(Object.assign({ id: 'xD', type: 'switch', name: 'ZD', ports: 4, frontPanel: { sharedMediaSlots: [{ start: 3, count: 1, media: ['copper', 'fiber'] }] } }, posto(1)));
          const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Modulo inserito prova', state: st }) });
          return (await r.json()).id;
        });
        await p.evaluate((i) => loadProject(i), id);
        await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 15000 });
        await p.waitForTimeout(800);
        const idOf = await p.evaluate(() => Object.fromEntries(state.nodes.map((n) => [n.name, n.id])));   // i nodi si rinominano al caricamento: si cercano per nome
        const campo = (pid) => p.evaluate((x) => { selType = 'port'; selId = x; window._propsExplicit = true; switchRightTab('props'); renderProps(); const s = document.querySelector('select[data-change="port-transceiver"]'); const a = s && s.closest('.ptile-area'); if (a && a.hidden) document.querySelector('#props-panel .ptile[data-area="' + a.dataset.area + '"]').click(); return !!s; }, pid);
        const porteCon = async (nid, quante) => { const o = []; for (let i = 1; i <= quante; i++) if (await campo(nid + '-' + i)) o.push(i); return o; };
        const scegli = async (pid, v) => { await campo(pid); await p.selectOption('select[data-change="port-transceiver"]', v); await p.waitForTimeout(250); };
        const porta = (pid) => p.evaluate((x) => JSON.parse(JSON.stringify(state.ports[x] || {})), pid);
        const testo = (sel) => p.evaluate((s) => [...document.querySelectorAll(s)].map((e) => e.textContent.trim()).join(' | '), sel);

        // 1) OGNI tipo di apparato: il campo sta sulle porte-alloggiamento e solo su quelle
        const tipi = await p.evaluate(() => Object.keys(TYPES).filter((k) => !(TYPES[k].isFloor && !TYPES[k].hasIP && !TYPES[k].isPassive)));
        assert.ok(tipi.length >= 35, 'si provano tutti i tipi: ' + tipi.length);
        const campoSu = {};
        for (const k of tipi) campoSu[k] = await porteCon(idOf[k], 6);
        // quali porte il frontale disegna come alloggiamento (bordo argento), rack per rack
        const fronte = {};
        for (const rid of await p.evaluate(() => state.racks.map((r) => r.id))) {
          await p.evaluate((r) => { state.currentRack = r; selType = null; selId = null; window._propsExplicit = false; switchRightTab('rack'); renderAll(); }, rid); await p.waitForTimeout(350);
          Object.assign(fronte, await p.evaluate(() => { const o = {}; document.querySelectorAll('#rack-chassis .rack-device').forEach((d) => { o[d.dataset.id] = [...new Set([...d.querySelectorAll('.rack-port-unit.uplink [data-pid]')].map((e) => +e.dataset.pid.split('-').pop()))].sort((a, b) => a - b); }); return o; }));
        }
        const SENZA_MODULI = ['wallport', 'panelboard', 'patchpanel', 'fiberdrawer', 'blankpanel', 'cablemanager', 'ups', 'pdu', 'ats'];   // passivi: un foro per un modulo non c'e'
        const CON_MODULI = ['switch', 'router', 'firewall', 'server', 'hypervisor', 'nas', 'kvm', 'pbx', 'consolesvr', 'wlanctrl', 'nvr', 'sdwan', 'vpncon', 'customrack', 'mediaconv'];
        for (const k of CON_MODULI) { assert.ok(tipi.includes(k), 'tipo ' + k + ' in catalogo'); assert.deepEqual(campoSu[k], [5, 6], k + ': il campo sulle due porte SFP e su nessun\'altra'); assert.deepEqual(fronte[idOf[k]], [5, 6], k + ': il frontale disegna lo stesso alloggiamento'); }
        for (const k of tipi) {
          if (SENZA_MODULI.includes(k) || !CON_MODULI.includes(k)) assert.deepEqual(campoSu[k], [], k + ': nessun campo (passivo, o un endpoint)');
          if (CON_MODULI.includes(k)) assert.deepEqual(campoSu[k], fronte[idOf[k]], k + ': il campo coincide con le porte che il frontale disegna come alloggiamento');
        }

        // 2) si dichiara, si ripulisce, rifiuta cio' che non e' del vocabolario
        const A = idOf.ZA, B = idOf.ZB;
        await scegli(A + '-5', 'fiber');
        assert.equal((await porta(A + '-5')).transceiver, 'fiber');
        assert.match(await p.evaluate((x) => (document.querySelector('.rack-device [data-pid="' + x + '"]') || {}).title || '', A + '-5'), /(modulo in fibra|fibre module)/, 'il modulo dichiarato esce anche sul LED');
        assert.equal(await p.locator('select[data-change="port-transceiver"].ovr').count(), 1, 'un campo dichiarato e\' marcato come tale');
        await scegli(A + '-5', '');
        assert.equal('transceiver' in (await porta(A + '-5')), false, 'tornare a «non indicato» toglie il campo: mai un valore vuoto scritto');
        await campo(A + '-5');
        await p.evaluate(() => { const s = document.querySelector('select[data-change="port-transceiver"]'); const o = document.createElement('option'); o.value = 'sfp-inventato'; s.appendChild(o); s.value = 'sfp-inventato'; s.dispatchEvent(new Event('change', { bubbles: true })); });
        await p.waitForTimeout(250);
        assert.equal('transceiver' in (await porta(A + '-5')), false, 'un valore fuori vocabolario non entra nei dati');

        // 3) il cavo SUGGERISCE e CONFRONTA, non scrive
        await p.evaluate(([a, b]) => { state.links.push({ id: 'LX', src: a + '-5', dst: b + '-5', medium: 'copper' }); renderAll(); }, [A, B]);
        await campo(A + '-5');
        assert.match(await testo('.prop-hint'), /(Dal cavo|From the cable): (rame|copper)/i, 'senza dichiarazione: «Dal cavo: rame»');
        assert.equal('transceiver' in (await porta(A + '-5')), false, 'il suggerimento non scrive niente');
        await scegli(A + '-5', 'fiber');
        assert.equal(await p.locator('.prop-hint.warn').count() >= 1, true, 'fibra dichiarata su un cavo in rame: avviso');
        await p.evaluate(() => { selType = 'link'; selId = 'LX'; window._propsExplicit = true; renderProps(); });
        assert.match(await p.evaluate(() => document.body.innerText), /(Modulo e cavo non coincidono|Module and cable do not match)/, 'il pannello del cavo lo dice');
        await scegli(A + '-5', 'copper');
        await p.evaluate(() => { selType = 'link'; selId = 'LX'; window._propsExplicit = true; renderProps(); });
        assert.doesNotMatch(await p.evaluate(() => document.body.innerText), /(Modulo e cavo non coincidono|Module and cable do not match)/, 'd\'accordo: nessun avviso');
        await scegli(A + '-5', 'empty');
        assert.equal(await p.locator('.prop-hint.warn').count() >= 1, true, 'un cavo su un alloggiamento dichiarato vuoto: avviso');
        await p.evaluate(() => { selType = 'link'; selId = 'LX'; window._propsExplicit = true; renderProps(); });
        assert.match(await p.evaluate(() => document.body.innerText), /(Cavo su un alloggiamento vuoto|Cable on an empty slot)/);
        await p.evaluate(() => { state.links = state.links.filter((l) => l.id !== 'LX'); renderAll(); });
        await campo(A + '-5');
        assert.match(await testo('.prop-hint'), /(l'alloggiamento è libero|the slot is free)/, 'vuoto e senza cavo: l\'alloggiamento e\' libero');

        // 4) un telaio modulare: solo la scheda SFP ha il campo; una porta combo ce l'ha
        assert.deepEqual(await porteCon(idOf.ZC, 6), [5, 6], 'telaio: le 4 porte RJ-45 no, le 2 della scheda SFP si');
        await scegli(idOf.ZC + '-6', 'dac');
        await p.evaluate(() => { selType = null; selId = null; window._propsExplicit = false; switchRightTab('rack'); renderAll(); });
        await p.waitForTimeout(300);
        assert.match(await p.evaluate((x) => (document.querySelector('.rack-device [data-pid="' + x + '"]') || {}).title || '', idOf.ZC + '-6'), /DAC/, 'anche sul LED di una scheda del telaio');
        assert.deepEqual(await porteCon(idOf.ZD, 4), [3], 'una porta combo (stesso foro, rame o fibra)');

        // 5) il dato resta: nell'export portabile il campo e' un dato dichiarato (non una misura)
        assert.equal((await porta(idOf.ZC + '-6')).transceiver, 'dac');
        // (il visualizzatore: lo spegne il blocco generico del pannello, provato in test/e2e/viewer-panel.test.js sulla porta SFP)

        assert.deepEqual(errs, [], 'nessun errore in pagina');
      } finally {
        if (id) await p.evaluate(async (i) => { await fetch('/api/projects/' + i, { method: 'DELETE' }); }, id).catch(() => {});
        await p.close();
      }
    });

    await t.test('interfacce di servizio (eth0/switch di un firmware Linux): il pannello le ELENCA fuori dalle porte, «Ignora» le spegne, «È una porta» le porta in coda alla lettura, e la scelta resta nel progetto', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
      let id = null;
      const errs = []; p.on('pageerror', (e) => errs.push(String(e.message).slice(0, 200)));
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
        await p.waitForTimeout(1500);
        id = await p.evaluate(async () => { const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Servizio prova', state: _buildDefaultState() }) }); return (await r.json()).id; });
        await p.evaluate((i) => loadProject(i), id);
        await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 15000 });
        await p.waitForTimeout(600);
        const lan = (i) => ({ index: 2 + i, name: 'lan' + i, adminStatus: 1, operStatus: 2, speed: 0, mac: '' });
        const SERV = [{ index: 2, name: 'eth0', adminStatus: 1, operStatus: 1, speed: 1000, mac: 'bc:cf:4f:d0:41:32' }, { index: 31, name: 'switch', adminStatus: 1, operStatus: 1, speed: 0, mac: 'bc:cf:4f:d0:41:32' }];
        // la lettura che il «server» restituisce: 4 porte vere + le due di servizio (il lettore le manda a parte)
        await p.route('**/api/poll', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, hostname: 'SW', interfaces: [1, 2, 3, 4].map(lan), serviceInterfaces: SERV, lags: [], subInterfaces: [] }) }));
        await p.route('**/api/topology', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, hostname: 'SW', neighbors: [], arpTable: {}, fdbTable: {} }) }));
        await p.evaluate((serv) => {
          state = _buildDefaultState(); state = _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {}; state.racks = [{ id: 'rk1', name: 'R1', sizeU: 12 }]; state.currentRack = 'rk1';
          state.nodes.push({ id: 'sw3', type: 'switch', name: 'SW3', rackId: 'rk1', rackU: 10, sizeU: 1, ports: 4, ip: '10.0.0.3', integration: { driver: 'snmp-v2c', host: '10.0.0.3', community: 'x' }, snmpStatus: 'ok',
            serviceInterfaces: serv.map((s) => ({ name: s.name, mac: s.mac, up: true, role: 'service' })) });
          for (let i = 1; i <= 4; i++) state.ports['sw3-' + i] = { ifName: 'lan' + i };
          _invalidateIdx(); renderAll(); selType = 'node'; selId = 'sw3'; window._propsExplicit = true; switchRightTab('props'); renderProps();
        }, SERV);
        await p.waitForTimeout(400);
        const stato = () => p.evaluate(() => { const n = state.nodes.find((x) => x.id === 'sw3');
          return { ports: n.ports, ifs: Object.keys(state.ports).filter((k) => /^sw3-\d+$/.test(k)).sort((a, b) => +a.slice(4) - +b.slice(4)).map((k) => state.ports[k].ifName),
            roles: n.ifaceRoles || null, servizio: (n.serviceInterfaces || []).map((s) => s.name + ':' + s.role) }; });
        // ① il riquadro elenca le due, FUORI dalle porte (che sono 4)
        await apriSezione(p, 'layout-ports');
        const box = p.locator('.svcif-box');
        await box.waitFor({ state: 'visible', timeout: 5000 });
        const testo = await box.innerText();
        assert.match(testo, /eth0/); assert.match(testo, /switch/);
        assert.match(testo, /Interfacce di servizio \(2\)|Service interfaces \(2\)/, 'dice quante sono');
        assert.deepEqual((await stato()).ifs, ['lan1', 'lan2', 'lan3', 'lan4'], 'non sono porte');
        // le tre scelte sono quelle giuste, e di partenza «di servizio»
        const opzioni = await box.locator('select').first().locator('option').allInnerTexts();
        assert.match(opzioni.join('|'), /(Di servizio|Service)/, `le scelte (erano: ${opzioni.join(' | ')})`);
        assert.match(opzioni.join('|'), /(È una porta|It is a port)/);
        assert.match(opzioni.join('|'), /(Ignora|Ignore)/);
        assert.equal(opzioni.length, 3, `solo le tre scelte, niente «Personalizzato…» (il menu di tutti i pannelli lo aggiunge a ogni select: qui una scelta libera non ha senso). Erano: ${opzioni.join(' | ')}`);
        // ② «Ignora» eth0: la scelta resta nel progetto, la riga si spegne, le porte non cambiano
        await box.locator('select[data-ifname="eth0"]').selectOption('ignore');
        await p.waitForTimeout(300);
        let s = await stato();
        assert.deepEqual(s.roles, { eth0: 'ignore' });
        assert.deepEqual(s.servizio, ['eth0:ignore', 'switch:service']);
        assert.equal(s.ports, 4);
        assert.match(await p.locator('.svcif-row').first().getAttribute('style'), /opacity/, 'la riga ignorata è smorzata');
        // ③ «È una porta» su switch: si rilegge, e diventa la porta 5 — le altre non scalano — e non è più in elenco
        await box.locator('select[data-ifname="switch"]').selectOption('port');
        await p.waitForFunction(() => { const n = state.nodes.find((x) => x.id === 'sw3'); return n.ports === 5; }, null, { timeout: 8000 });
        s = await stato();
        assert.deepEqual(s.ifs, ['lan1', 'lan2', 'lan3', 'lan4', 'switch'], 'in coda: le porte vere restano dove stavano');
        assert.deepEqual(s.roles, { eth0: 'ignore', switch: 'port' });
        assert.deepEqual(s.servizio, ['eth0:ignore'], 'la promossa non e\' piu\' fra quelle di servizio');
        // ④ Ctrl+Z toglie la scelta (annullabile)
        assert.deepEqual(errs, [], 'nessun errore di pagina');
      } finally {
        if (id) await p.evaluate(async (i) => { await fetch('/api/projects/' + i, { method: 'DELETE' }); }, id).catch(() => {});
        await p.close();
      }
    });

    await t.test('la rotellina sopra un campo numerico CON IL FOCUS non ne cambia il valore (il «numero di porte» diventava 30 da solo e si bloccava a mano alla Verifica); le frecce della tastiera, che sono una scelta, funzionano', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
      let id = null;
      const errs = []; p.on('pageerror', (e) => errs.push(String(e.message).slice(0, 200)));
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
        await p.waitForTimeout(1500);
        id = await p.evaluate(async () => { const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Rotella prova', state: _buildDefaultState() }) }); return (await r.json()).id; });
        await p.evaluate((i) => loadProject(i), id);
        await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 15000 });
        await p.waitForTimeout(600);
        await p.evaluate(() => {
          state = _buildDefaultState(); state = _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {}; state.racks = [{ id: 'rk1', name: 'R1', sizeU: 12 }]; state.currentRack = 'rk1';
          state.nodes.push({ id: 'swr', type: 'switch', name: 'SWR', rackId: 'rk1', rackU: 10, sizeU: 1, ports: 26 });
          _invalidateIdx(); renderAll(); selType = 'node'; selId = 'swr'; window._propsExplicit = true; switchRightTab('props'); renderProps();
        });
        await p.waitForTimeout(400);
        await apriSezione(p, 'layout-ports');
        const campo = p.locator('input[data-nfield="ports"]').first();
        await campo.scrollIntoViewIfNeeded();
        const box = await campo.boundingBox();
        const stato = () => p.evaluate(() => { const n = state.nodes.find((x) => x.id === 'swr'); return { campo: document.querySelector('input[data-nfield="ports"]').value, modello: n.ports, bloccato: !!n.portsManual }; });
        // ① la rotellina sul campo SENZA focus scorre il pannello e basta
        await p.mouse.move(box.x + 10, box.y + 8); await p.mouse.wheel(0, -300); await p.waitForTimeout(150);
        assert.deepEqual(await stato(), { campo: '26', modello: 26, bloccato: false }, 'senza focus non cambia');
        // ② col focus: quattro tacche NON cambiano il campo, e il clic su «Verifica» (che gli toglie il focus) non scrive niente nel modello
        await campo.click(); await p.waitForTimeout(100);
        for (let i = 0; i < 4; i++) { await p.mouse.wheel(0, -100); await p.waitForTimeout(60); }
        await p.evaluate(() => { const b = document.getElementById('btn-drift'); if (b) b.focus(); });
        await p.waitForTimeout(250);
        assert.deepEqual(await stato(), { campo: '26', modello: 26, bloccato: false }, 'col focus la rotellina non cambia il campo, e il modello non si blocca a mano');
        // ③ le frecce della tastiera sono una scelta: cambiano il campo e, uscendo, il modello (e lo bloccano, come ogni valore scritto a mano)
        await campo.click(); await p.keyboard.press('ArrowUp'); await p.waitForTimeout(80);
        await p.evaluate(() => { const b = document.getElementById('btn-drift'); if (b) b.focus(); });
        await p.waitForTimeout(250);
        assert.deepEqual(await stato(), { campo: '27', modello: 27, bloccato: true }, 'la freccia su resta una scelta valida');
        assert.deepEqual(errs, [], 'nessun errore di pagina');
      } finally {
        if (id) await p.evaluate(async (i) => { await fetch('/api/projects/' + i, { method: 'DELETE' }); }, id).catch(() => {});
        await p.close();
      }
    });

    await t.test('Salute interfacce conta le PORTE: le interfacce «di servizio» (anche ignorate) e le logiche non entrano (uno switch da 26 porte ne mostrava 30)', async () => {
      // /api/poll e /api/poll-health si recitano (window.fetch): l'apparato manda 4 porte + eth0 + switch + switch.1. Il progetto sa che eth0/switch sono di
      // servizio (una ignorata) e che switch.1 e' una porta LOGICA: la salute dice 4.
      const r = await page.evaluate(async () => {
        setLang('it');
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'swq', type: 'switch', name: 'SWQ', x: 100, y: 100, ports: 4, ip: '10.8.8.20', integration: { driver: 'snmp-v2c', host: '10.8.8.20', community: 'x' },
          serviceInterfaces: [{ name: 'eth0', mac: 'bc:cf:4f:d0:41:32', up: true, role: 'ignore' }, { name: 'switch', mac: 'bc:cf:4f:d0:41:32', up: true, role: 'service' }] });
        for (let i = 1; i <= 4; i++) state.ports['swq-' + i] = { ifName: 'lan' + i };
        state.ports['swq-logical-32'] = { ifName: 'switch.1', logical: true };
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const nomi = ['lan1', 'lan2', 'lan3', 'lan4', 'eth0', 'switch', 'switch.1'];
        const rows = nomi.map((n) => ({ ifName: n, oper: 1, admin: 1, inErrors: 0, outErrors: 0, inDiscards: 0, outDiscards: 0, fcs: 0, disc: 0 }));
        const orig = window.fetch;
        window.fetch = (url, opts) => {
          const u = String(url);
          if (u.includes('/api/poll-health')) return Promise.resolve({ json: () => Promise.resolve({ ok: true, at: Date.now(), upCs: 1000000, rows }) });
          if (u.includes('/api/poll')) return Promise.resolve({ json: () => Promise.resolve({ ok: true, hostname: 'h', system: { sysDescr: 'x' }, interfaces: [] }) });
          return orig(url, opts);
        };
        try { await pollAllSNMP({ silent: true, dataOnly: true }); } finally { window.fetch = orig; }
        selType = 'node'; selId = 'swq'; window._propsExplicit = true; renderProps();
        const d = document.querySelector('details[data-section="if-health"]');
        return { testo: d ? d.textContent : 'NESSUNA SCHEDA' };
      });
      const m = /Prima lettura di (\d+) interfacce|First reading of (\d+) interfaces/.exec(r.testo);
      assert.ok(m, 'la scheda dice quante interfacce ha letto: ' + r.testo.slice(0, 200));
      assert.equal(Number(m[1] || m[2]), 4, 'solo le 4 porte: eth0, switch (di servizio) e switch.1 (logica) non contano');
    });

    await t.test('un apparato a UNA porta ha UN cavo: dopo uno spostamento e con una telecamera dietro uno switch non gestito il Sync ne lascia uno, la scheda sopra l\'apparato dice una porta sola, i progetti che il difetto l\'hanno si sistemano all\'apertura (e un telefono col PC dietro ne tiene due)', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
      let id = null;
      const errs = []; p.on('pageerror', (e) => errs.push(String(e.message).slice(0, 200)));
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
        await p.waitForTimeout(1500);   // dopo il primo disegno: il progetto di avvio sostituirebbe quello aperto da noi
        id = await p.evaluate(async () => { const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Un cavo prova', state: _buildDefaultState() }) }); return (await r.json()).id; });
        await p.evaluate((i) => loadProject(i), id);
        await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 15000 });
        await p.waitForTimeout(600);
        // la tabella FDB che lo switch «risponde»: lo Shield e' sulla lan14 (prima stava sulla lan13), le due telecamere sulla lan24 (con loro: 2 MAC), la stampante sulla lan6
        await p.route('**/api/topology', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, hostname: 'sw3', neighbors: [], arpTable: {}, fdbTable: {
          'AA:BB:CC:00:00:01': 'lan14', 'AA:BB:CC:00:00:11': 'lan24', 'AA:BB:CC:00:00:12': 'lan24', 'AA:BB:CC:00:00:21': 'lan6' } }) }));
        const monta = () => p.evaluate(() => {
          state = _buildDefaultState(); state = _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {}; state.racks = [{ id: 'rk1', name: 'R1', sizeU: 12 }]; state.currentRack = 'rk1';
          const sw = (nid, name, u, extra) => Object.assign({ id: nid, type: 'switch', name, rackId: 'rk1', rackU: u, sizeU: 1, ports: 28 }, extra || {});
          state.nodes.push(sw('sw3', 'SW3', 10, { ip: '10.0.0.3', integration: { driver: 'snmp-v2c', community: 'x' }, snmpStatus: 'ok' }), sw('sw9', 'SW9-NON-GESTITO', 8, { ports: 8 }));
          const ep = (nid, type, name, mac, x) => ({ id: nid, type, name, mac, ip: '10.0.0.' + (50 + state.nodes.length), ports: 1, x, y: 200 });
          state.nodes.push(ep('tv1', 'tv', 'SHIELD', 'AA:BB:CC:00:00:01', 150), ep('cam1', 'webcam', 'IPC-1', 'AA:BB:CC:00:00:11', 300), ep('cam2', 'webcam', 'IPC-2', 'AA:BB:CC:00:00:12', 450), ep('prn1', 'printer', 'PRN', 'AA:BB:CC:00:00:21', 600),
            ep('voip1', 'voip', 'TEL', 'AA:BB:CC:00:00:31', 750));
          for (let i = 1; i <= 28; i++) state.ports['sw3-' + i] = { ifName: 'lan' + (i - 1) };
          // il cavo VECCHIO dello Shield (porta 14 = lan13), le telecamere gia' attaccate dalla persona allo switch non gestito, la stampante a mano su un'altra porta,
          // un telefono (passante: due cavi per costruzione, anche dedotti)
          state.links.push({ id: 'old', src: 'sw3-14', dst: 'tv1-1', autoLinked: true, protocol: 'MAC', confidence: 0.85 },
            { id: 'seg1', src: 'cam1-1', dst: 'sw9-2', autoLinked: true, protocol: 'FDB-SEGMENT', confidence: 0.7 },
            { id: 'seg2', src: 'cam2-1', dst: 'sw9-3', autoLinked: true, protocol: 'FDB-SEGMENT', confidence: 0.7 },
            { id: 'man', src: 'sw3-9', dst: 'prn1-1' },
            { id: 'v1', src: 'sw3-20', dst: 'voip1-1', autoLinked: true, protocol: 'MAC', confidence: 0.85 }, { id: 'v2', src: 'sw3-21', dst: 'voip1-1', autoLinked: true, protocol: 'MAC', confidence: 0.85 });
          _invalidateIdx(); renderAll();
        });
        const cavi = () => p.evaluate(() => {
          const nome = (pid) => { const n = state.nodes.find((x) => pid.startsWith(x.id + '-')); return n ? n.name + ':' + pid.slice(n.id.length + 1) : pid; };
          return Object.fromEntries(['SHIELD', 'IPC-1', 'IPC-2', 'PRN', 'TEL'].map((nm) => { const id = (state.nodes.find((x) => x.name === nm) || {}).id; return [nm, state.links.filter((l) => l.src.startsWith(id + '-') || l.dst.startsWith(id + '-')).map((l) => nome(l.src.startsWith(id + '-') ? l.dst : l.src) + '[' + (l.autoLinked ? l.protocol : 'manuale') + ']').sort()]; }));
        });
        const ATTESO = { SHIELD: ['SW3:15[MAC]'], 'IPC-1': ['SW9-NON-GESTITO:2[FDB-SEGMENT]'], 'IPC-2': ['SW9-NON-GESTITO:3[FDB-SEGMENT]'], PRN: ['SW3:9[manuale]'], TEL: ['SW3:20[MAC]', 'SW3:21[MAC]'] };
        await monta();
        assert.deepEqual(await cavi(), Object.assign({}, ATTESO, { SHIELD: ['SW3:14[MAC]'] }));

        // 1) IL SYNC VERO, con la FDB finta: lo Shield passa alla porta 15 (il vecchio cavo SPARISCE), le telecamere restano dietro lo switch non gestito
        //    (nessun cavo MAC a monte), la stampante resta a mano, il telefono tiene i suoi due cavi.
        const sync1 = await p.evaluate(async () => { const x = await _autoDiscoverLinks(); return { created: x.created, pruned: x.pruned, motivi: x.diag && x.diag.endpointReasons }; });
        assert.deepEqual(await cavi(), ATTESO, 'un cavo per endpoint: ' + JSON.stringify(sync1));
        assert.equal(sync1.created, 1, 'nasce solo il cavo nuovo dello Shield');
        assert.equal(sync1.pruned, 1, 'e il vecchio si conta fra i tolti');
        // un secondo giro non cambia niente (nessun cavo nasce per essere subito tolto)
        const sync2 = await p.evaluate(async () => { const x = await _autoDiscoverLinks(); return { created: x.created, pruned: x.pruned }; });
        assert.deepEqual([sync2.created, sync2.pruned], [0, 0], 'il Sync e\' stabile');
        assert.deepEqual(await cavi(), ATTESO);

        // 2) LA SCHEDA sopra l'apparato: «Collegato a» una porta sola
        await p.evaluate(() => { switchRightTab('rack'); selType = null; selId = null; renderAll(); });
        await p.hover('.floor-node[data-id="tv1"]'); await p.waitForTimeout(700);
        const scheda = await p.evaluate(() => ({ on: !!document.querySelector('#floor-tip.ftip-on'), peers: [...document.querySelectorAll('#floor-tip .ftip-peers .ftip-v')].map((e) => e.textContent.trim()) }));
        assert.equal(scheda.on, true, 'la scheda compare');
        assert.equal(scheda.peers.length, 1, 'una porta sola: ' + JSON.stringify(scheda.peers));
        assert.match(scheda.peers[0], /SW3/);
        await p.mouse.move(5, 5); await p.waitForTimeout(200);

        // 2a) TORNATO INDIETRO: lo Shield e' di nuovo sulla porta di prima (lan13 = porta 14). Vince la lettura di OGGI, anche se il suo cavo e' il piu' vecchio della lista
        await p.route('**/api/topology', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, hostname: 'sw3', neighbors: [], arpTable: {}, fdbTable: { 'AA:BB:CC:00:00:01': 'lan13' } }) }));
        await p.evaluate(() => { state.links = state.links.filter((l) => l.dst !== 'tv1-1'); state.links.push({ id: 'a', src: 'sw3-14', dst: 'tv1-1', autoLinked: true, protocol: 'MAC', confidence: 0.85 }, { id: 'b', src: 'sw3-15', dst: 'tv1-1', autoLinked: true, protocol: 'MAC', confidence: 0.85 }); _invalidateIdx(); });
        await p.evaluate(async () => { await _autoDiscoverLinks(); });
        assert.deepEqual((await cavi()).SHIELD, ['SW3:14[MAC]'], 'tornato indietro: resta il cavo della porta 14, riletto adesso');

        // 2c) il motore lato server PROPONE un cavo MAC per la stampante (che ha un cavo scritto a mano) e per una telecamera (che sta dietro lo switch non gestito, scelta della persona):
        //     non nasce — e non nasce nemmeno per essere tolto subito (niente cavi creati e potati nello stesso giro)
        await p.route('**/api/topology', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, hostname: 'sw3', neighbors: [], arpTable: {}, fdbTable: {},
          suggestedLinks: [{ src: 'sw3-6', dst: 'prn1-1', confidence: 0.85, protocol: 'MAC' }, { src: 'sw3-25', dst: 'cam1-1', confidence: 0.8, protocol: 'MAC' }] }) }));
        const prima2c = await cavi();
        const s2c = await p.evaluate(async () => { const x = await _autoDiscoverLinks(); return { created: x.created, pruned: x.pruned, motivi: x.diag && x.diag.endpointReasons }; });
        assert.deepEqual(await cavi(), prima2c, 'la stampante e la telecamera non hanno un cavo in piu\'');
        assert.deepEqual([s2c.created, s2c.pruned], [0, 0], 'nessun cavo creato e potato nello stesso giro: ' + JSON.stringify(s2c));
        assert.equal(s2c.motivi['already-cabled'], 2, 'e si dice perche\' (due porte gia\' cablate)');

        // 2b) DUE letture dello STESSO endpoint nello stesso giro (il motore lato server propone due porte, a due confidenze): due cavi nascono, ne resta UNO — quello piu' sicuro —
        //     e il contatore dice la verita'
        await p.route('**/api/topology', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, hostname: 'sw', neighbors: [], arpTable: {}, fdbTable: {},
          suggestedLinks: [{ src: 'sw3-15', dst: 'tv1-1', confidence: 0.85, protocol: 'MAC' }, { src: 'sw4-3', dst: 'tv1-1', confidence: 0.8, protocol: 'MAC' }] }) }));
        await p.evaluate(() => {
          state.nodes.push({ id: 'sw4', type: 'switch', name: 'SW4', rackId: 'rk1', rackU: 6, sizeU: 1, ports: 28, ip: '10.0.0.4', integration: { driver: 'snmp-v2c', community: 'x' }, snmpStatus: 'ok' });
          for (let i = 1; i <= 28; i++) state.ports['sw4-' + i] = { ifName: 'lan' + (i - 1) };
          state.links = state.links.filter((l) => l.dst !== 'tv1-1' && l.src !== 'tv1-1'); _invalidateIdx(); renderAll();
        });
        const due = await p.evaluate(async () => { const x = await _autoDiscoverLinks(); return { created: x.created, shield: state.links.filter((l) => l.dst === 'tv1-1' || l.src === 'tv1-1').length, totale: state.links.length }; });
        assert.equal(due.shield, 1, 'due switch, un cavo solo per lo Shield: ' + JSON.stringify(due));
        assert.equal(due.created, 1, 'e il contatore non conta come creato cio\' che e\' stato subito tolto');
        assert.equal(await p.evaluate(() => state.links.find((l) => l.dst === 'tv1-1' || l.src === 'tv1-1').src), 'sw3-15', 'resta quello piu\' sicuro (0.85)');
        await p.evaluate(() => { state.nodes = state.nodes.filter((n) => n.id !== 'sw4'); for (let i = 1; i <= 28; i++) delete state.ports['sw4-' + i]; state.links = state.links.filter((l) => !l.src.startsWith('sw4-') && !l.dst.startsWith('sw4-')); state.links.push({ id: 'new', src: 'sw3-15', dst: 'tv1-1', autoLinked: true, protocol: 'MAC', confidence: 0.85 }); _invalidateIdx(); renderAll(); });

        // 3) UN PROGETTO CHE IL DIFETTO L'HA GIA': all'apertura i cavi dedotti in piu' si tolgono, e si DICE quanti (il telefono col PC dietro non si tocca)
        const doppioni = await p.evaluate(async () => {
          const st = JSON.parse(JSON.stringify(state));
          st.links.unshift({ id: 'old', src: 'sw3-14', dst: 'tv1-1', autoLinked: true, protocol: 'MAC', confidence: 0.85 });   // lo Shield: il cavo di prima, scritto PRIMA di quello di oggi
          st.links.push({ id: 'mac1', src: 'cam1-1', dst: 'sw3-25', autoLinked: true, protocol: 'MAC', confidence: 0.8 },
            { id: 'mac2', src: 'cam2-1', dst: 'sw3-25', autoLinked: true, protocol: 'MAC', confidence: 0.8 });   // le telecamere: la lettura grossolana, scritta DOPO
          const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Un cavo doppioni', state: st }) });
          return (await r.json()).id;
        });
        await p.evaluate((i) => loadProject(i), doppioni);
        await p.waitForFunction((i) => currentProjectId === i, doppioni, { timeout: 15000 });
        await p.waitForTimeout(800);
        assert.deepEqual(await cavi(), ATTESO, 'all\'apertura i tre cavi in piu\' sono spariti');
        assert.match(await p.evaluate(() => document.body.innerText), /(Cavi dedotti doppi tolti: 3|Duplicate deduced cables removed: 3)/, 'e lo si dice');
        assert.equal(await p.evaluate(() => !!window._isDirty), true, 'il progetto e\' da salvare: la sistemazione non resta solo a video');
        await p.evaluate(async (i) => { await fetch('/api/projects/' + i, { method: 'DELETE' }); }, doppioni).catch(() => {});

        assert.deepEqual(errs, [], 'nessun errore in pagina');
      } finally {
        if (id) await p.evaluate(async (i) => { await fetch('/api/projects/' + i, { method: 'DELETE' }); }, id).catch(() => {});
        await p.close();
      }
    });

    await t.test('coppia di rack (davanti + dietro): un armadio nel selettore, interruttore Davanti|Dietro, rimandi fra gli strati, creazione, retro aggiunto e scollegato', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      const creati = [];
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 20000 });
        await p.waitForTimeout(1500);   // dopo il primo disegno: il progetto di avvio sostituirebbe quello aperto da noi
        const apri = async (nome, racks, nodi) => {
          const id = await p.evaluate(async ([n, rs, ns]) => {
            const st = _buildDefaultState();
            st.racks = rs; st.currentRack = rs[0].id; st.nodes = ns;
            const r = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: n, state: st }) });
            return (await r.json()).id;
          }, [nome, racks, nodi]);
          creati.push(id);
          await p.evaluate((i) => loadProject(i), id);
          await p.waitForFunction((i) => currentProjectId === i, id, { timeout: 10000 });
          await p.waitForTimeout(500);
          return id;
        };
        const mk = (nid, type, name, rack, u, sz, extra) => Object.assign({ id: nid, type, name, rackId: rack, rackU: u, sizeU: sz, ports: 8 }, extra || {});
        const stato = () => p.evaluate(() => ({
          opzioni: [...document.querySelectorAll('#rack-select option')].map((o) => o.textContent),
          selezionato: document.getElementById('rack-select').value,
          lato: { visibile: !document.getElementById('rack-side-toggle').hidden, premuto: [...document.querySelectorAll('#rack-side-toggle button')].map((b) => b.getAttribute('aria-pressed')),
                  etichette: [...document.querySelectorAll('#rack-side-toggle button')].map((b) => b.textContent.trim()), suggerimenti: [...document.querySelectorAll('#rack-side-toggle button')].map((b) => b.getAttribute('data-tip')) },
          corrente: state.currentRack,
          apparati: [...document.querySelectorAll('.rack-device')].map((d) => d.dataset.id).sort(),
          icone: [...document.querySelectorAll('.floor-rack')].map((d) => d.dataset.rackid),
          menu: { aggiungi: !document.getElementById('btn-rack-add-rear').hidden, scollega: !document.getElementById('btn-rack-unlink-rear').hidden },
          racks: state.racks.map((r) => ({ id: r.id, name: r.name, sizeU: r.sizeU, rearOf: r.rearOf || null })),
        }));
        const menu = async (azione) => { await p.click('[data-act="rack-menu-toggle"]'); await p.click('[data-act="' + azione + '"]'); await p.waitForTimeout(250); };
        const nome = async (valore) => { await p.evaluate((v) => { document.getElementById('modal-input').value = v; modalResolve(true); }, valore); await p.waitForTimeout(350); };

        const racks = [{ id: 'r1', name: 'Rack 1', sizeU: 12, x: 200, y: 200 }, { id: 'r1b', name: 'Rack 1 · retro', sizeU: 12, rearOf: 'r1', x: 400, y: 200 }, { id: 'r2', name: 'Rack 2', sizeU: 12 }];
        const nodi = [
          mk('srv1', 'server', 'SRV-01', 'r1', 8, 2, { powerInlets: [{ label: 'PSU 1', type: 'iec-60320-c14' }] }),
          mk('sw1', 'switch', 'SW-1', 'r1', 5, 1, { ports: 24 }),
          mk('pdu1', 'pdu', 'PDU-A', 'r1b', 12, 1, { pduOutletCount: 8, powerOutlets: [{ connectionOvr: { deviceId: 'srv1', deviceName: 'SRV-01', portName: 'PSU 1' } }] }),
          mk('fw1', 'switch', 'FW-1', 'r1b', 5, 1, { ports: 8, powerInlets: [{ label: 'AC', type: 'iec-60320-c14' }] }),
        ];
        await apri('Coppia prova', racks, nodi);

        // UN armadio nel selettore (e un solo segnaposto sulla planimetria); l'interruttore compare e dice lo strato
        let s = await stato();
        assert.deepEqual(s.opzioni, ['Rack 1 ⇄', 'Rack 2'], 'la coppia compare una volta, col segno ⇄');
        assert.deepEqual([s.lato.visibile, s.lato.premuto, s.corrente], [true, ['true', 'false'], 'r1']);
        assert.deepEqual(s.lato.etichette, ['F', 'R'], 'sui tasti, F e R: la parte dell’etichetta che distingue i due strati');
        assert.match(s.lato.suggerimenti[1], /Rack 1 · retro/, 'e il nome intero dello strato nel suggerimento');
        assert.deepEqual(s.apparati, ['srv1', 'sw1'], 'lo strato davanti mostra i SUOI apparati, per intero');
        assert.deepEqual(s.icone, ['r1'], 'un segnaposto solo');
        assert.deepEqual(s.menu, { aggiungi: false, scollega: true }, 'una coppia si scollega, non ha un retro da aggiungere');

        // DOVE stanno i due interruttori: F | R (gli STRATI) nella TESTATA, al posto di dove stava la faccia; la FACCIA (Interfacce | Alimentazione) nello spazio BIANCO del rack,
        // in alto a sinistra, subito sotto la testata e SOPRA il rack (in flusso: non lo copre)
        const geo = await p.evaluate(() => {
          const r = (e) => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
          const lato = document.getElementById('rack-side-toggle'), faccia = document.getElementById('rack-face-toggle'), v = document.getElementById('rack-viewport'), h = document.querySelector('#rack-viewport .rack-header-floating'), c = document.getElementById('rack-chassis');
          return { latoInTestata: h.contains(lato), facciaInTestata: h.contains(faccia), facciaNelViewport: v.contains(faccia), lato: r(lato), faccia: r(faccia), v: r(v), h: r(h), c: r(c),
                   parole: [...faccia.querySelectorAll('button')].map((b) => b.getAttribute('aria-label')), icone: [...faccia.querySelectorAll('button i')].map((i) => i.className), testo: faccia.textContent.trim(),
                   fondo: getComputedStyle(faccia).backgroundColor, sfocatura: getComputedStyle(faccia).backdropFilter };
        });
        assert.equal(geo.latoInTestata, true, 'F | R sta nella testata');
        assert.equal(geo.facciaInTestata, false, 'la faccia non e\' piu\' nella testata');
        assert.equal(geo.facciaNelViewport, true, 'ma nel viewport del rack');
        assert.match(geo.parole.join('|'), /^(Interfacce\|Alimentazione|Interfaces\|Power)$/, 'si chiamano Interfacce | Alimentazione (Interfaces | Power in inglese) — nell\'etichetta, non nel testo');
        assert.deepEqual(geo.icone, ['fas fa-ethernet', 'fas fa-bolt'], 'due ICONE: la porta di rete e il fulmine');
        assert.equal(geo.testo, '', 'e nessuna parola scritta sul tasto');
        const alfa = /\/\s*([0-9.]+)\)\s*$/.exec(geo.fondo) || /,\s*([0-9.]+)\)\s*$/.exec(geo.fondo);
        assert.ok(alfa && +alfa[1] > 0.3 && +alfa[1] < 0.95, 'il fondo e\' un VELO, non un blocco: ' + geo.fondo);
        assert.match(geo.sfocatura, /blur/, 'con una sfocatura leggera');
        assert.ok(geo.faccia.x >= geo.v.x && geo.faccia.x - geo.v.x < 60, 'in alto a SINISTRA: ' + JSON.stringify(geo.faccia));
        assert.ok(geo.faccia.y >= geo.h.y + geo.h.h - 1 && geo.faccia.y - (geo.h.y + geo.h.h) < 24, 'subito SOTTO la testata: ' + JSON.stringify([geo.faccia, geo.h]));
        assert.ok(geo.faccia.y + geo.faccia.h <= geo.c.y + 1, 'SOPRA il rack, che parte sotto la barra senza esserne coperto: ' + JSON.stringify([geo.faccia, geo.c]));
        assert.ok(geo.lato.x > geo.h.x && geo.lato.y >= geo.h.y && geo.lato.y + geo.lato.h <= geo.h.y + geo.h.h + 1, 'F | R dentro la testata: ' + JSON.stringify([geo.lato, geo.h]));

        // Davanti → Dietro: cambia lo strato (un rack vero), con i suoi apparati; il selettore resta sull'armadio
        await p.click('[data-act="rack-side"][data-side="rear"]'); await p.waitForTimeout(400);
        s = await stato();
        assert.deepEqual([s.corrente, s.selezionato, s.lato.premuto], ['r1b', 'r1', ['false', 'true']]);
        assert.equal(s.apparati.length, 2);
        assert.ok(s.apparati.includes('pdu1'));

        // sul retro, con la faccia Posteriore: la presa del PDU che alimenta un apparato dell'altro strato si segna e rimanda
        await p.click('[data-act="rack-face"][data-face="rear"]'); await p.waitForTimeout(400);
        assert.equal(await p.locator('.pdu-power-outlet.xlayer').count(), 1, 'la presa collegata all\'altro strato e\' segnata');
        assert.equal(await p.locator('.power-xl').count(), 1, 'con una freccia sul bordo');
        assert.match(await p.locator('.power-xl title').textContent(), /SRV-01.*PSU 1/s, 'e il suggerimento dice a chi va');
        assert.equal(await p.locator('.power-cable:not(.xlayer)').count(), 0, 'nessun cavo intero: l\'altro capo non e\' su questo foglio');
        // un clic sulla freccia porta di la', sullo strato dell'apparato, e apre la scheda del cavo (prima la scheda non si poteva aprire)
        await p.click('.power-xl'); await p.waitForTimeout(400);
        s = await stato();
        assert.equal(s.corrente, 'r1', 'il clic porta allo strato davanti');
        assert.equal(await p.evaluate(() => selType), 'power-cable', 'si apre la scheda del cavo');
        assert.match(await p.locator('#props-panel').textContent(), /SRV-01[\s\S]*PDU-A|PDU-A[\s\S]*SRV-01/, 'con i due capi');
        // dall'altro lato lo stesso cavo: l'ingresso del server e' segnato e rimanda al PDU
        await p.evaluate(() => switchRightTab('rack')); await p.waitForTimeout(300);
        assert.equal(await p.locator('.rear-inlet.xlayer').count(), 1, 'l\'ingresso collegato all\'altro strato e\' segnato');
        assert.match(await p.locator('.power-xl title').textContent(), /PDU-A.*P1/s);
        // sul fronte non ci sono rimandi
        await p.click('[data-act="rack-face"][data-face="front"]'); await p.waitForTimeout(300);
        assert.equal(await p.locator('.power-xl').count(), 0, 'i rimandi sono dei cavi di alimentazione: sul fronte non ci sono');

        // l'altezza e' dell'armadio: cambiarla da uno strato la cambia in entrambi
        await p.click('[data-act="rack-menu-toggle"]');   // il campo sta nel menu del rack
        await p.fill('#rack-size-input', '16'); await p.press('#rack-size-input', 'Tab'); await p.waitForTimeout(300);
        await p.click('[data-act="rack-menu-toggle"]'); await p.waitForTimeout(150);
        assert.deepEqual((await stato()).racks.map((r) => r.sizeU), [16, 16, 12], 'la coppia ha una sola altezza');

        // Nuovo rack fronte + retro: due strati legati, della stessa altezza
        await menu('rack-add-pair'); await nome('Rack 3');
        s = await stato();
        const r3 = s.racks.find((r) => r.name === 'Rack 3/F'), r3b = s.racks.find((r) => r.name === 'Rack 3/R');
        assert.ok(r3 && r3b, 'sono nati i due strati');
        assert.deepEqual([r3b.rearOf, r3b.sizeU, r3.sizeU], [r3.id, 42, 42]);
        assert.ok(s.opzioni.includes('Rack 3 ⇄'), 'nel selettore la parte in comune dei due nomi');
        assert.equal(s.corrente, r3.id, 'si apre sullo strato davanti');
        assert.deepEqual(s.lato.etichette, ['F', 'R'], 'i nomi dell’etichetta fisica: Rack 3/F e Rack 3/R');

        // doppio clic sul tasto: si rinomina lo strato li', dove si legge («Rack 3/A», «Rack 3/B»)
        await p.dblclick('#rack-side-toggle [data-side="rear"]'); await p.waitForTimeout(250);
        assert.equal(await p.evaluate(() => document.getElementById('modal-input').value), 'Rack 3/R', 'il campo parte dal nome dello strato');
        await nome('Rack 3/B');
        s = await stato();
        assert.deepEqual(s.lato.etichette, ['F', 'B'], 'sul tasto compare B');
        assert.ok(s.opzioni.includes('Rack 3 ⇄'));
        await p.dblclick('#rack-side-toggle [data-side="front"]'); await p.waitForTimeout(250);
        await nome('Rack 3/A');
        s = await stato();
        assert.deepEqual(s.lato.etichette, ['A', 'B']);
        assert.deepEqual(s.racks.filter((r) => r.name.startsWith('Rack 3/')).map((r) => r.name).sort(), ['Rack 3/A', 'Rack 3/B']);
        await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
        assert.deepEqual((await stato()).lato.etichette, ['F', 'B'], 'Ctrl+Z riporta il nome di prima');

        // Aggiungi il retro a un rack da solo (Rack 2), e annulla
        await p.selectOption('#rack-select', 'r2'); await p.waitForTimeout(300);
        s = await stato();
        assert.deepEqual([s.lato.visibile, s.menu.aggiungi, s.menu.scollega], [false, true, false], 'un rack da solo non ha l\'interruttore e offre di aggiungere il retro');
        await menu('rack-add-rear');
        s = await stato();
        assert.equal(s.racks.filter((r) => r.rearOf === 'r2').length, 1, 'il retro e\' nato legato a Rack 2');
        assert.equal(s.lato.visibile, true);
        assert.equal(s.opzioni.filter((o) => o === 'Rack 2 ⇄').length, 1);
        await p.keyboard.press('Control+z'); await p.waitForTimeout(300);
        s = await stato();
        assert.equal(s.racks.filter((r) => r.rearOf === 'r2').length, 0, 'Ctrl+Z toglie il retro appena aggiunto');
        await menu('rack-add-rear');

        // Scollega il retro: due rack indipendenti, niente si perde
        await menu('rack-unlink-rear');
        s = await stato();
        assert.equal(s.lato.visibile, false);
        assert.ok(s.opzioni.includes('Rack 2') && s.opzioni.includes('Rack 2/R'), 'tornano due rack nel selettore');
        assert.equal(s.racks.some((r) => r.rearOf === 'r2'), false);

        // Eliminare una coppia toglie entrambi gli strati
        await p.selectOption('#rack-select', 'r1'); await p.waitForTimeout(300);
        const prima = (await stato()).racks.length;
        await menu('rack-delete');
        await p.evaluate(() => modalResolve(true)); await p.waitForTimeout(400);
        s = await stato();
        assert.equal(s.racks.length, prima - 2, 'via il davanti e il dietro');
        assert.equal(await p.evaluate(() => state.nodes.some((n) => ['srv1', 'sw1', 'pdu1', 'fw1'].includes(n.id))), false, 'e gli apparati di entrambi gli strati');

        // Un progetto importato PRIMA del legame ritrova la sua coppia: i rack nb-rack-N e nb-rack-N-rear sono gia' una coppia
        await apri('Import vecchio', [{ id: 'nb-rack-7', name: 'MDF', sizeU: 42 }, { id: 'nb-rack-7-rear', name: 'MDF · retro', sizeU: 42 }, { id: 'altro', name: 'Altro', sizeU: 42 }], []);
        s = await stato();
        assert.deepEqual(s.opzioni, ['MDF ⇄', 'Altro'], 'la coppia e\' tornata, e quello fatto a mano no');
        assert.equal(s.racks.find((r) => r.id === 'nb-rack-7-rear').rearOf, 'nb-rack-7');
      } finally {
        await p.evaluate(async (ids) => { for (const i of ids) await fetch('/api/projects/' + i, { method: 'DELETE' }); }, creati).catch(() => {});
        await p.close();
      }
    });

    await t.test('ASSE B harness change/input: rack size (change) + palette filter (input) via evento reale delegato', async () => {
      const r = await page.evaluate(() => {
        try {
          // Setup rack pulito: currentRack rA (42U) + un device 1U (la riduzione a 30 passa la validazione)
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0;
          state.racks = [{ id: 'rA', name: 'Rack A', sizeU: 42 }];
          state.currentRack = 'rA';
          state.nodes.push({ id: 'n1', type: 'switch', name: 'SW1', rackId: 'rA', rackU: 1, sizeU: 1, ports: 8 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          renderRackTabs();

          // --- CHANGE: #rack-size-input (data-change="rack-size") → updateRackSize(el.value) ---
          const sizeInput = document.getElementById('rack-size-input');
          const sizeWired = sizeInput.getAttribute('data-change') === 'rack-size' && !sizeInput.hasAttribute('onchange');
          sizeInput.value = '30';
          sizeInput.dispatchEvent(new Event('change', { bubbles: true }));   // evento REALE → listener delegato sul document
          const rackAfterChange = state.racks.find(x => x.id === 'rA').sizeU;

          // --- INPUT: #palette-search (data-input="palette-filter") → filterPaletteItems(el.value) ---
          const paletteInput = document.getElementById('palette-search');
          const paletteWired = paletteInput.getAttribute('data-input') === 'palette-filter' && !paletteInput.hasAttribute('oninput');
          const totalItems = document.querySelectorAll('#sidebar-left .equip-item').length;
          // query che non matcha nulla → filterPaletteItems nasconde TUTTE le voci
          paletteInput.value = 'zzz-nessun-elemento-cosi';
          paletteInput.dispatchEvent(new Event('input', { bubbles: true }));
          const hiddenAfterInput = [...document.querySelectorAll('#sidebar-left .equip-item')]
            .filter(it => it.style.display === 'none').length;
          const clearBtn = document.getElementById('palette-search-clear');
          const clearVisible = clearBtn ? getComputedStyle(clearBtn).visibility === 'visible' : null;
          // ripristino (query vuota → tutte visibili di nuovo)
          paletteInput.value = '';
          paletteInput.dispatchEvent(new Event('input', { bubbles: true }));
          const hiddenAfterReset = [...document.querySelectorAll('#sidebar-left .equip-item')]
            .filter(it => it.style.display === 'none').length;

          return { ok: true, sizeWired, rackAfterChange, paletteWired, totalItems, hiddenAfterInput, clearVisible, hiddenAfterReset };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso change/input: ' + r.err);
      // change
      assert.ok(r.sizeWired, '#rack-size-input ha data-change="rack-size" e nessun onchange inline');
      assert.equal(r.rackAfterChange, 30, 'l\'evento change delegato ha eseguito updateRackSize (sizeU 42→30)');
      // input
      assert.ok(r.paletteWired, '#palette-search ha data-input="palette-filter" e nessun oninput inline');
      assert.ok(r.totalItems > 0, 'la palette ha voci (equip-item) su cui filtrare');
      assert.equal(r.hiddenAfterInput, r.totalItems, 'l\'evento input delegato ha eseguito filterPaletteItems (query no-match → tutte nascoste)');
      if (r.clearVisible !== null) assert.ok(r.clearVisible, 'il pulsante clear della palette diventa visibile a query non vuota');
      assert.equal(r.hiddenAfterReset, 0, 'query vuota → filterPaletteItems ripristina tutte le voci');
    });

    await t.test('ASSE B harness focus/keydown: search box (input+focus+keydown) via eventi reali delegati', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0;
          state.nodes.push({ id: 'n1', type: 'switch', name: 'CoreSwitch01', ports: 8 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();

          const box = document.getElementById('global-search');
          const panel = document.getElementById('search-results');
          // wiring: 3 attributi delegati, nessun handler inline
          const wired = box.getAttribute('data-input') === 'global-search'
            && box.getAttribute('data-focus') === 'global-search'
            && box.getAttribute('data-keydown') === 'global-search'
            && !box.hasAttribute('oninput') && !box.hasAttribute('onfocus') && !box.hasAttribute('onkeydown');

          // INPUT reale → handleSearchInput costruisce+mostra i risultati
          box.value = 'core';
          box.dispatchEvent(new Event('input', { bubbles: true }));
          const shownAfterInput = getComputedStyle(panel).display !== 'none'
            && panel.querySelectorAll('.search-result').length > 0;

          // reset: query vuota via input → pannello nascosto
          box.value = '';
          box.dispatchEvent(new Event('input', { bubbles: true }));
          const hiddenAfterEmpty = getComputedStyle(panel).display === 'none';

          // FOCUS reale (focusin, che fa bubbling): con value pre-impostato ri-mostra i risultati
          box.value = 'core';
          box.dispatchEvent(new Event('focusin', { bubbles: true }));
          const shownAfterFocus = getComputedStyle(panel).display !== 'none'
            && panel.querySelectorAll('.search-result').length > 0;

          // KEYDOWN reale Escape → handleSearchKey → clearSearch (svuota + nasconde)
          box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          const clearedAfterEsc = box.value === '' && getComputedStyle(panel).display === 'none';

          // ASSE B superficie DINAMICA: le righe risultato (create da renderSearchResults)
          // portano data-act="search-pick" data-idx; un vero CLICK passa per la delegation.
          box.value = 'core';
          box.dispatchEvent(new Event('input', { bubbles: true }));
          const pick0 = panel.querySelector('.search-result');
          const pickWired = !!pick0 && pick0.getAttribute('data-act') === 'search-pick'
            && pick0.hasAttribute('data-idx') && !pick0.hasAttribute('onclick');
          pick0.click();   // click reale → delegation → selectSearchResult(idx)
          const pickSelected = window.selId === 'n1' && box.value === '';   // seleziona il device e pulisce
          const pickGone = typeof window.selectSearchResult === 'undefined';

          // le fn ritirate dal ponte
          const gone = typeof window.handleSearchInput === 'undefined' && typeof window.handleSearchKey === 'undefined';

          return { ok: true, wired, shownAfterInput, hiddenAfterEmpty, shownAfterFocus, clearedAfterEsc, pickWired, pickSelected, pickGone, gone };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso search box: ' + r.err);
      assert.ok(r.wired, '#global-search cablato via data-input/data-focus/data-keydown, nessun handler inline');
      assert.ok(r.shownAfterInput, 'input delegato → handleSearchInput mostra i risultati');
      assert.ok(r.hiddenAfterEmpty, 'input con query vuota → pannello nascosto');
      assert.ok(r.shownAfterFocus, 'focusin delegato → handleSearchInput ri-mostra i risultati (focus non fa bubbling → agganciato focusin)');
      assert.ok(r.clearedAfterEsc, 'keydown Escape delegato → handleSearchKey esegue clearSearch');
      assert.ok(r.pickWired, 'la riga risultato (dinamica) ha data-act="search-pick" data-idx, nessun onclick inline');
      assert.ok(r.pickSelected, 'click delegato su una riga risultato → selectSearchResult seleziona il device e pulisce la ricerca');
      assert.ok(r.pickGone, 'ASSE B: selectSearchResult ritirata da window (delegation)');
      assert.ok(r.gone, 'ASSE B: handleSearchInput/handleSearchKey ritirate da window (delegation)');
    });

    await t.test('app-shared-segment migrato: rilevazione segmento L2 multi-MAC (FDB) + HTML pannello nel browser reale', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0;
          state.racks = [{ id: 'rA', name: 'Rack A', sizeU: 42 }]; state.currentRack = 'rA';
          state.nodes.push({ id: 'sw1', type: 'switch', name: 'SW-Access', rackId: 'rA', rackU: 1, sizeU: 1, ports: 24 });
          state.ports = state.ports || {};
          state.ports['sw1-1'] = { ifName: 'Gi0/1' };
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          // 2 MAC dietro la stessa porta (FDB) -> segmento L2 condiviso
          window._topoFdbCache = { sw1: { 'aa:bb:cc:dd:ee:01': 'Gi0/1', 'aa:bb:cc:dd:ee:02': 'Gi0/1' } };

          const fns = ['_sharedSegmentInfoForPort','_sharedSegmentHtml','_macRowsForPort',
            '_createSharedSegmentNode','_openSharedSegmentBind','_ignoreSharedSegment','_markSharedSegmentRole'];
          const allFns = fns.every(n => typeof window[n] === 'function');

          const rows = _macRowsForPort('sw1-1') || [];
          const info = _sharedSegmentInfoForPort('sw1-1');
          const html = _sharedSegmentHtml('sw1-1', 'popup') || '';
          const htmlHasBadge = /Segmento L2 condiviso/.test(html);

          // marca il ruolo e verifica che lo stato porta venga scritto
          _markSharedSegmentRole('sw1-1', 'switch');
          const roleSet = (state.ports['sw1-1'] || {}).sharedSegmentRole === 'switch';

          return { ok: true, allFns, rowCount: rows.length, infoMacs: info ? info.macs.length : -1,
                   unknown: info ? info.unknownCount : -1, htmlHasBadge, roleSet };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso shared-segment: ' + r.err);
      assert.ok(r.allFns, 'le funzioni shared-segment sono esposte su window');
      assert.equal(r.rowCount, 2, '_macRowsForPort trova 2 MAC dietro la porta');
      assert.equal(r.infoMacs, 2, '_sharedSegmentInfoForPort rileva il segmento (2 MAC)');
      assert.equal(r.unknown, 2, 'i 2 MAC sono sconosciuti (nessun nodo associato)');
      assert.ok(r.htmlHasBadge, '_sharedSegmentHtml rende il badge del segmento condiviso');
      assert.ok(r.roleSet, '_markSharedSegmentRole scrive sharedSegmentRole sulla porta');
    });

    await t.test('app-autolink migrato: API engine esposte + pruneDiscoveryHistory lib (aging/cap in-place) + _isLeafEndpoint nel browser reale', async () => {
      const r = await page.evaluate(() => {
        try {
          const fns = ['_autoDiscoverLinks','_autoLinkEndpoint','_autoLinkEndpointUI','_resolveEndpointSwitchPort',
            '_recordDiscoveryObservation','_nodeByMacMap','_isLeafEndpoint','_isTransitPort','_matchNodeByIdent'];
          const allFns = fns.every(n => typeof window[n] === 'function');
          // pruneDiscoveryHistory ora vive in lib/discovery-history.js (lib-script): verifica
          // che sia DAVVERO caricato e raggiungibile nello scope pagina (integrazione golden-rule).
          const libLoaded = typeof window.pruneDiscoveryHistory === 'function' && typeof window.DISCOVERY_HISTORY_MAX === 'number';

          // pruneDiscoveryHistory: aging + tetto + in-place (integrazione; logica pura in test/discovery-history.test.js)
          const DAY = 864e5, now = Date.now(), iso = ms => new Date(ms).toISOString();
          const a = [];
          for (let i = 0; i < 5; i++) a.push({ ts: iso(now - 200 * DAY), lastSeen: iso(now - 200 * DAY), mac: 'old' + i });
          a.push({ mac: 'nodate' });
          for (let i = 0; i < 20; i++) a.push({ ts: iso(now - 1 * DAY), lastSeen: iso(now - 1 * DAY), mac: 'new' + i });
          const retA = pruneDiscoveryHistory(a);
          const sameRef = retA === a;
          const noOld = !a.some(x => String(x.mac).startsWith('old'));
          const keptNoDate = a.some(x => x.mac === 'nodate');
          const aLen = a.length;
          const b = []; const N = DISCOVERY_HISTORY_MAX + 50;
          for (let i = 0; i < N; i++) b.push({ ts: iso(now - 1 * DAY), lastSeen: iso(now - 1 * DAY), mac: 'r' + i });
          pruneDiscoveryHistory(b);
          const capped = b.length === DISCOVERY_HISTORY_MAX;

          // _isLeafEndpoint: pc (1 porta, hasIP, !isActive) sì, switch no
          const leafPc = _isLeafEndpoint('pc');
          const leafSwitch = _isLeafEndpoint('switch');

          return { ok: true, allFns, libLoaded, sameRef, noOld, keptNoDate, aLen, capped, leafPc, leafSwitch };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso autolink: ' + r.err);
      assert.ok(r.allFns, 'le funzioni engine auto-link sono esposte su window');
      assert.ok(r.libLoaded, 'lib/discovery-history.js caricato: pruneDiscoveryHistory + DISCOVERY_HISTORY_MAX su window');
      assert.ok(r.sameRef, 'pruneDiscoveryHistory sfoltisce IN PLACE (stesso array)');
      assert.ok(r.noOld, 'aging: observation oltre 90 giorni scartate');
      assert.ok(r.keptNoDate, 'record senza data valida mantenuti');
      assert.equal(r.aLen, 21, 'restano 1 senza-data + 20 recenti');
      assert.ok(r.capped, 'tetto rigido DISCOVERY_HISTORY_MAX applicato');
      assert.ok(r.leafPc, '_isLeafEndpoint riconosce un endpoint foglia (pc)');
      assert.ok(!r.leafSwitch, '_isLeafEndpoint esclude lo switch (infrastruttura)');
    });

    await t.test('app-snmp migrato: applyPollResult mappa interfacce/inventario + converter + freschezza nel browser reale', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.racks = [{ id: 'rA', name: 'Rack A', sizeU: 42 }]; state.currentRack = 'rA';
          state.nodes.push({ id: 'sw1', type: 'switch', name: 'SW', rackId: 'rA', rackU: 1, sizeU: 1, ports: 2 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();

          const fns = ['pollSNMP','pollAllSNMP','applyPollResult','updateIntegration','_snmpFreshness','_pollPowerNode'];
          const allFns = fns.every(n => typeof window[n] === 'function');

          // applyPollResult con dati fittizi (niente fetch): interfacce->porte + inventario
          applyPollResult('sw1', {
            ok: true,
            hostname: 'sw1.lan',
            inventory: { brand: 'Cisco', model: 'C9200', serialNumber: 'ABC123' },
            interfaces: [
              { operStatus: 1, vlan: 10, speed: 1000, name: 'Gi0/1' },
              { operStatus: 2, vlan: 20, speed: 100, name: 'Gi0/2' },
            ],
            vlans: [10, 20], lags: [],
          }, { noHistory: true, noRender: true });

          const n = nodeById('sw1');
          const portCount = n.ports;
          const p1status = (state.ports['sw1-1'] || {}).status;
          const p2status = (state.ports['sw1-2'] || {}).status;
          const p1vlan = (state.ports['sw1-1'] || {}).vlan;
          const brand = n.brand;
          const hostname = n.hostname;
          const snmpOk = n.snmpStatus === 'ok';

          const operActive = _snmpOperToUiStatus(1, null);
          const operFault = _snmpOperToUiStatus(6, null);
          const freshNever = _snmpFreshness(0).level;
          const freshNow = _snmpFreshness(Date.now()).level;

          return { ok: true, allFns, portCount, p1status, p2status, p1vlan, brand, hostname, snmpOk,
                   operActive, operFault, freshNever, freshNow };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso snmp: ' + r.err);
      assert.ok(r.allFns, 'le funzioni SNMP sono esposte su window');
      assert.equal(r.portCount, 2, 'applyPollResult imposta n.ports dal numero di interfacce');
      assert.equal(r.p1status, 'active', 'operStatus 1 -> active');
      assert.equal(r.p2status, 'inactive', 'operStatus 2 -> inactive');
      assert.equal(r.p1vlan, 10, 'PVID interfaccia mappato sulla porta');
      assert.equal(r.brand, 'Cisco', 'inventario brand applicato');
      assert.equal(r.hostname, 'sw1.lan', 'hostname SNMP applicato (no override manuale)');
      assert.ok(r.snmpOk, 'snmpStatus=ok dopo poll riuscito');
      assert.equal(r.operActive, 'active', '_snmpOperToUiStatus(1)=active');
      assert.equal(r.operFault, 'fault', '_snmpOperToUiStatus(6)=fault');
      assert.equal(r.freshNever, 'none', '_snmpFreshness(0)=none');
      assert.equal(r.freshNow, 'fresh', '_snmpFreshness(now)=fresh');
    });

    await t.test('app-vlan-autopoll migrato: propagateVlans (sw->pc) + _effPortVlan + nativa/range nel browser reale', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.racks = [{ id: 'rA', name: 'Rack A', sizeU: 42 }]; state.currentRack = 'rA';
          state.nodes.push({ id: 'sw', type: 'switch', name: 'SW', rackId: 'rA', rackU: 1, sizeU: 1, ports: 4 });
          state.nodes.push({ id: 'pc', type: 'pc', name: 'PC', x: 100, y: 100, ports: 1 });
          state.links.push({ id: 'l1', src: 'sw-1', dst: 'pc-1' });
          state.ports['sw-1'] = { vlanOvr: 10 };
          if (typeof _invalidateIdx === 'function') _invalidateIdx();

          const fns = ['propagateVlans','_effPortVlan','setSiteNativeVlan','toggleVoiceVlan',
            'setLinkMode','showVlanMembers','_vlansToRangeStr','_ensureVlanColor'];
          const allFns = fns.every(n => typeof window[n] === 'function');

          propagateVlans();
          const swEff = _effPortVlan('sw-1');   // switchport access VLAN 10
          const pcEff = _effPortVlan('pc-1');   // endpoint eredita la VLAN propagata
          const vlanColorAdded = !!state.vlanColors[10];

          setSiteNativeVlan(99);
          const nativeSet = state.nativeVlan === 99;
          setSiteNativeVlan(1);
          const nativeReset = state.nativeVlan == null;

          const rangeStr = _vlansToRangeStr([1, 10, 11, 12, 20, 100, 101]);

          return { ok: true, allFns, swEff, pcEff, vlanColorAdded, nativeSet, nativeReset, rangeStr };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso vlan-autopoll: ' + r.err);
      assert.ok(r.allFns, 'le funzioni VLAN/auto-poll sono esposte su window');
      assert.equal(r.swEff, 10, '_effPortVlan: switchport access VLAN 10');
      assert.equal(r.pcEff, 10, 'propagateVlans: il PC eredita la VLAN 10 dallo switch');
      assert.ok(r.vlanColorAdded, '_ensureVlanColor registra la VLAN 10 nella palette');
      assert.ok(r.nativeSet, 'setSiteNativeVlan(99) imposta la nativa di sito');
      assert.ok(r.nativeReset, 'setSiteNativeVlan(1) rimuove la nativa custom');
      assert.equal(r.rangeStr, '1,10-12,20,100-101', '_vlansToRangeStr compatta i range');
    });

    await t.test('app-pointer migrato: trace BFS + _traceNodeFloor + _tryFinishLink crea cavo nel browser reale', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.racks = [{ id: 'rA', name: 'Rack A', sizeU: 42 }]; state.currentRack = 'rA';
          state.nodes.push({ id: 'sw', type: 'switch', name: 'SW', rackId: 'rA', rackU: 1, sizeU: 1, ports: 24 });
          state.nodes.push({ id: 'sw2', type: 'switch', name: 'SW2', rackId: 'rA', rackU: 3, sizeU: 1, ports: 24 });
          state.nodes.push({ id: 'wp', type: 'wallport', name: 'WP', x: 0, y: 0, ports: 1 });
          state.nodes.push({ id: 'pc', type: 'pc', name: 'PC', x: 40, y: 40, ports: 1 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          // catena fisica: sw-1 → wp-1 → pc-1 (2 segmenti)
          state.links.push(_createLinkRecord('sw-1', 'wp-1'), _createLinkRecord('wp-1', 'pc-1'));
          if (typeof _invalidateIdx === 'function') _invalidateIdx();

          const fns = ['handlePointerDown','handlePointerMove','handlePointerUp','handleDrop',
            'onDragStart','handleDoubleClick','handleFloorDoubleClick','trace','_traceNodeFloor',
            '_tryFinishLink','_cancelLink'];
          const allFns = fns.every(n => typeof window[n] === 'function');

          // trace() BFS dal PC: evidenzia tutto il run fisico (2 segmenti)
          highPath.clear(); trace('pc-1'); const traceSize = highPath.size;
          // _traceNodeFloor sul NODO presa a muro: stesso run completo
          highPath.clear(); _traceNodeFloor('wp'); const wpRun = highPath.size;
          highPath.clear(); _traceNodeFloor('pc'); const pcRun = highPath.size;

          // _tryFinishLink: crea un cavo sw-2 ↔ sw2-1 e azzera linkStart (via _cancelLink)
          const before = state.links.length;
          linkStart = 'sw-2';
          const made = _tryFinishLink('sw2-1');
          const after = state.links.length;
          const linkExists = state.links.some(l => (l.src === 'sw-2' && l.dst === 'sw2-1') || (l.src === 'sw2-1' && l.dst === 'sw-2'));

          return { ok: true, allFns, traceSize, wpRun, pcRun, made, before, after, linkExists, linkStartReset: linkStart };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso pointer: ' + r.err);
      assert.ok(r.allFns, 'le funzioni pointer/drag&drop sono esposte su window');
      assert.equal(r.traceSize, 2, 'trace() dal PC evidenzia i 2 segmenti del run');
      assert.equal(r.wpRun, 2, '_traceNodeFloor sulla presa a muro evidenzia lo stesso run');
      assert.equal(r.pcRun, 2, '_traceNodeFloor sul PC evidenzia lo stesso run');
      assert.ok(r.made, '_tryFinishLink restituisce true sul collegamento valido');
      assert.equal(r.after, r.before + 1, '_tryFinishLink aggiunge un cavo allo state');
      assert.ok(r.linkExists, '_tryFinishLink crea il cavo sw-2 ↔ sw2-1');
      assert.equal(r.linkStartReset, null, '_tryFinishLink azzera linkStart via _cancelLink');
    });

    await t.test('app-render-core migrato: renderAll costruisce il DOM + renderScope + getCablePath + shouldRenderLink nel browser reale', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.racks = [{ id: 'rA', name: 'Rack A', sizeU: 42 }]; state.currentRack = 'rA';
          state.nodes.push({ id: 'sw', type: 'switch', name: 'SW', rackId: 'rA', rackU: 1, sizeU: 1, ports: 8 });
          state.nodes.push({ id: 'pc', type: 'pc', name: 'PC', x: 120, y: 80, ports: 1 });
          state.links.push({ id: 'l1', src: 'sw-1', dst: 'pc-1' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();

          const fns = ['renderAll','renderNow','renderScope','renderFloor','_renderAllNow',
            'getCablePath','getRackCablePath','shouldRenderLink','isRackPort','rackUPx','getPortHTML']
            .every(n => typeof window[n] === 'function');

          renderNow(); // build sincrono del DOM
          const floorItems = document.querySelectorAll('#floor-items .floor-node').length;
          const rackDevs = document.querySelectorAll('#rack-chassis .rack-device').length;

          // bezier dei cavi
          const path = getCablePath(0, 0, 100, 50);
          const isPath = typeof path === 'string' && path.startsWith('M ') && path.includes('C');
          const rackPath = getRackCablePath(0, 0, 100, 50);
          const isRackPath = typeof rackPath === 'string' && rackPath.startsWith('M ') && rackPath.includes('Q');

          // isRackPort discrimina rack vs floor
          const swIsRack = isRackPort('sw-1'), pcIsRack = isRackPort('pc-1');

          // shouldRenderLink: porta selezionata → cavo visibile; deselezionato → nascosto.
          // In vista MAPPA esplicita (un test precedente può lasciare _viewMode='topology',
          // dove la pillola 'all' rende comunque tutto visibile: qui vogliamo il declutter puro).
          _viewMode = 'map'; _topoTrunkMode = 'all';
          selType = 'port'; selId = 'sw-1'; highPath.clear();
          const lnkVisible = shouldRenderLink(state.links[0]);
          selType = null; selId = null; highPath.clear();
          const lnkHidden = shouldRenderLink(state.links[0]);

          // shouldRenderLink in topologia: lo stato «TRUNK+ACCESS» (all) mostra TUTTI
          // i cavi anche senza selezione. Prima mancava il ramo 'all' → li nascondeva
          // tutti, e un rack importato senza trunk sembrava "senza cavi" finche' non
          // si passava a «solo access». I due stati esclusivi restano il filtro fine.
          _viewMode = 'topology'; _topoTrunkMode = 'all';
          const lnkTopoAll = shouldRenderLink(state.links[0]);   // sw↔pc access, non selezionato
          _topoTrunkMode = 'trunk';
          const lnkTopoTrunkOnly = shouldRenderLink(state.links[0]); // access → nascosto in «solo trunk»
          _viewMode = 'map'; _topoTrunkMode = 'all';            // ripristina per i test successivi

          renderScope('floor'); // render mirato senza crash (coalescing rAF)

          return { ok: true, fns, floorItems, rackDevs, isPath, isRackPath, swIsRack, pcIsRack, lnkVisible, lnkHidden, lnkTopoAll, lnkTopoTrunkOnly };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso render-core: ' + r.err);
      assert.ok(r.fns, 'le funzioni di render sono esposte su window');
      assert.equal(r.floorItems, 1, 'renderAll costruisce il nodo floor (PC)');
      assert.equal(r.rackDevs, 1, 'renderAll costruisce il device rack (SW)');
      assert.ok(r.isPath, 'getCablePath → bezier cubico (C) valido');
      assert.ok(r.isRackPath, 'getRackCablePath → bezier quadratico (Q) valido');
      assert.ok(r.swIsRack, 'isRackPort: sw-1 è porta di un device rack');
      assert.ok(!r.pcIsRack, 'isRackPort: pc-1 NON è porta di rack');
      assert.ok(r.lnkVisible, 'shouldRenderLink: cavo visibile con la porta selezionata');
      assert.ok(!r.lnkHidden, 'shouldRenderLink: cavo nascosto senza selezione (declutter)');
      assert.ok(r.lnkTopoAll, 'shouldRenderLink: in topologia «trunk+access» il cavo è visibile senza selezione');
      assert.ok(!r.lnkTopoTrunkOnly, 'shouldRenderLink: in topologia «solo trunk» un cavo access resta nascosto');
    });

    await t.test('app-popup migrato: showPop + _getLinkVlan/_linkMatchesVlanFilter + _applyViewMode + stato topo su window', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.racks = [{ id: 'rA', name: 'Rack A', sizeU: 42 }]; state.currentRack = 'rA';
          state.nodes.push({ id: 'sw', type: 'switch', name: 'SW', rackId: 'rA', rackU: 1, sizeU: 1, ports: 8 });
          state.nodes.push({ id: 'pc', type: 'pc', name: 'PC', x: 100, y: 100, ports: 1 });
          state.links.push({ id: 'l1', src: 'sw-1', dst: 'pc-1' });
          state.ports['sw-1'] = { vlanOvr: 10 };
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          propagateVlans();

          const fns = ['showPop','closePop','_getLinkVlan','_linkMatchesVlanFilter','_applyViewMode',
            '_floorNodeColor','_getRackFloorLinks','_vlanLabel','_hideTopoTip','selectPathSegment']
            .every(n => typeof window[n] === 'function');

          // lo stato topo POSSEDUTO da app-popup vive su window (era var top-level classico)
          const topoStateOnWin = (typeof window._topoVisible === 'boolean')
            && (typeof window._viewMode === 'string')
            && (typeof window._topoFdbVlanCache === 'object');

          // _getLinkVlan: il cavo sw-1↔pc-1 è in VLAN 10 (override sullo switch)
          const linkVlan = _getLinkVlan(state.links[0]);
          _filterVlan = 10; const m10 = _linkMatchesVlanFilter(state.links[0]);
          _filterVlan = 20; const m20 = _linkMatchesVlanFilter(state.links[0]);
          _filterVlan = null;

          // _floorNodeColor: colori usati dall'export SVG/PDF (classico)
          const apColor = _floorNodeColor('ap'), fallbackColor = _floorNodeColor('zzz');

          // showPop costruisce il popup della porta
          showPop({ clientX: 50, clientY: 50 }, 'sw-1');
          const pop = document.getElementById('popup');
          const popOpen = pop.style.display === 'block' && pop.innerHTML.includes('Porta');
          closePop();
          const popClosed = pop.style.display === 'none';

          // _applyViewMode: toggle mappa/topologia
          _viewMode = 'topology'; _applyViewMode();
          const isTopo = document.body.classList.contains('view-topology');
          _viewMode = 'map'; _applyViewMode();
          const isMap = document.body.classList.contains('view-map');

          return { ok: true, fns, topoStateOnWin, linkVlan, m10, m20, apColor, fallbackColor, popOpen, popClosed, isTopo, isMap };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso popup: ' + r.err);
      assert.ok(r.fns, 'le funzioni popup/topo sono esposte su window');
      assert.ok(r.topoStateOnWin, 'lo stato topo posseduto da app-popup vive su window');
      assert.equal(r.linkVlan, 10, '_getLinkVlan: cavo in VLAN 10 (override switch)');
      assert.ok(r.m10, '_linkMatchesVlanFilter: il cavo matcha il filtro VLAN 10');
      assert.ok(!r.m20, '_linkMatchesVlanFilter: il cavo NON matcha il filtro VLAN 20');
      assert.equal(r.apColor, '#5ba3f5', '_floorNodeColor: colore AP per l\'export');
      assert.equal(r.fallbackColor, '#8b949e', '_floorNodeColor: colore di fallback');
      assert.ok(r.popOpen, 'showPop apre il popup della porta');
      assert.ok(r.popClosed, 'closePop chiude il popup');
      assert.ok(r.isTopo, '_applyViewMode(topology) attiva la classe view-topology');
      assert.ok(r.isMap, '_applyViewMode(map) attiva la classe view-map');
    });

    await t.test('app-core migrato: modali (showConfirm/showPrompt/modalResolve) + apiFetch viewer-guard nel browser reale', async () => {
      const r = await page.evaluate(async () => {
        try {
          const fns = ['apiFetch','loadProject',
            'showAlert','showConfirm','showPrompt','modalResolve','_initApp']
            .every(n => typeof window[n] === 'function');
          // ASSE B: i 5 bottoni progetto (data-act) + il selettore progetto (data-change)
          // sono delegati → ritirati dal ponte; switchProject non è più su window.
          const projGone = ['newProject','renameProject','duplicateProject','deleteProject','saveProject','switchProject']
            .every(n => typeof window[n] === 'undefined');
          // il selettore progetto è cablato via delegation (data-change="project-select")
          const projSelectWired = document.getElementById('project-select').getAttribute('data-change') === 'project-select';

          // showConfirm apre il modal-overlay; modalResolve(true) → onOk + chiusura
          let confirmed = null;
          showConfirm('Test?', () => { confirmed = true; }, () => { confirmed = false; });
          const overlayOpen = document.getElementById('modal-overlay').classList.contains('open');
          modalResolve(true);
          const overlayClosed = !document.getElementById('modal-overlay').classList.contains('open');

          // showPrompt: il valore digitato torna nella callback
          let promptVal = null;
          showPrompt('Nome?', 'def', v => { promptVal = v; });
          const inp = document.getElementById('modal-input');
          const inpVisible = inp.style.display === 'block';
          inp.value = 'pippo';
          modalResolve(true);
          const promptOk = promptVal === 'pippo';

          // apiFetch: guard ruolo viewer → throw sui metodi non-GET (prima del fetch)
          const prevUser = window._currentUser;
          window._currentUser = { role: 'viewer' };
          let guardThrew = false;
          try { await apiFetch('/api/projects', { method: 'POST', body: '{}' }); }
          catch (e) { guardThrew = /visualizzatori|consentita/i.test(String(e.message)); }
          window._currentUser = prevUser;

          return { ok: true, fns, projGone, projSelectWired, overlayOpen, overlayClosed, confirmed, inpVisible, promptOk, guardThrew };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso core: ' + r.err);
      assert.ok(r.fns, 'le funzioni core (apiFetch/modali) ancora classiche sono esposte su window');
      assert.ok(r.projGone, 'ASSE B: i 5 bottoni progetto + switchProject (selettore) ritirati dal ponte');
      assert.ok(r.projSelectWired, 'ASSE B: #project-select cablato via data-change="project-select" (delegation)');
      assert.ok(r.overlayOpen, 'showConfirm apre il modal-overlay');
      assert.ok(r.overlayClosed, 'modalResolve chiude il modal-overlay');
      assert.equal(r.confirmed, true, 'modalResolve(true) invoca la callback onOk');
      assert.ok(r.inpVisible, 'showPrompt mostra il campo input');
      assert.ok(r.promptOk, 'modalResolve restituisce il valore digitato alla callback prompt');
      assert.ok(r.guardThrew, 'apiFetch blocca i metodi non-GET per il ruolo viewer');
    });

    await t.test('app-cabling-editor migrato: enterRoutingMode → _routingPickPort (split) → removeRouteHop (merge) nel browser reale', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.racks = [{ id: 'rA', name: 'Rack A', sizeU: 42 }]; state.currentRack = 'rA';
          state.nodes.push({ id: 'sw', type: 'switch', name: 'SW', rackId: 'rA', rackU: 1, sizeU: 1, ports: 8 });
          state.nodes.push({ id: 'pp', type: 'patchpanel', name: 'PP', rackId: 'rA', rackU: 3, sizeU: 1, ports: 24 });
          state.nodes.push({ id: 'pc', type: 'pc', name: 'PC', x: 100, y: 100, ports: 1 });
          const orig = _createLinkRecord('sw-1', 'pc-1'); state.links.push(orig);
          if (typeof _invalidateIdx === 'function') _invalidateIdx();

          const fns = ['enterRoutingMode','_exitRoutingMode','_routingPickPort','removeRouteHop',
            '_routeHopRemovable','_paintRoutingTargets','_computeRoutingTargets']
            .every(n => typeof window[n] === 'function');

          // il patch panel è una tappa valida tra switch e PC (gerarchia TIA-568)
          const targets = _computeRoutingTargets(orig.id);
          const ppIsTarget = targets.has('pp-1');

          enterRoutingMode(orig.id);
          const inRouting = window._routingLinkId === orig.id && document.body.classList.contains('routing-mode');

          const before = state.links.length;
          _routingPickPort('pp-1');           // split: sw-1↔pp-1 + pp-1↔pc-1
          const afterSplit = state.links.length;
          const hasA = state.links.some(l => (l.src==='sw-1'&&l.dst==='pp-1') || (l.src==='pp-1'&&l.dst==='sw-1'));
          const hasB = state.links.some(l => (l.src==='pp-1'&&l.dst==='pc-1') || (l.src==='pc-1'&&l.dst==='pp-1'));
          const exitedAfterSplit = !window._routingLinkId;

          const hopRemovable = _routeHopRemovable('pp-1');
          removeRouteHop('pp-1');             // merge → cavo diretto
          const afterMerge = state.links.length;
          const directRestored = state.links.some(l => (l.src==='sw-1'&&l.dst==='pc-1') || (l.src==='pc-1'&&l.dst==='sw-1'));

          return { ok: true, fns, ppIsTarget, inRouting, before, afterSplit, hasA, hasB, exitedAfterSplit, hopRemovable, afterMerge, directRestored };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso cabling-editor: ' + r.err);
      assert.ok(r.fns, 'le funzioni di instradamento sono esposte su window');
      assert.ok(r.ppIsTarget, '_computeRoutingTargets include le porte del patch panel');
      assert.ok(r.inRouting, 'enterRoutingMode attiva la modalità (routing-mode + _routingLinkId)');
      assert.equal(r.afterSplit, r.before + 1, '_routingPickPort spezza il cavo in 2 tratti');
      assert.ok(r.hasA && r.hasB, '_routingPickPort crea i segmenti sw↔pp e pp↔pc');
      assert.ok(r.exitedAfterSplit, '_routingPickPort esce dalla modalità instradamento');
      assert.ok(r.hopRemovable, '_routeHopRemovable: la tappa pp ha esattamente 2 cavi');
      assert.equal(r.afterMerge, r.afterSplit - 1, 'removeRouteHop fonde i 2 tratti');
      assert.ok(r.directRestored, 'removeRouteHop ripristina il cavo diretto sw↔pc');
    });

    await t.test('app-types migrato: catalogo TYPES su window + node-spec (compact/view) + front-panel layout nel browser reale', async () => {
      const r = await page.evaluate(() => {
        try {
          const fns = ['_ensureNodeSpec','_compactNodeSpec','_nodeSpecView','_fixedRackLabel',
            '_frontPanelState','_frontPanelRows','_frontPanelSfpGroups','_frontPanelIsUplink',
            '_isNodeSpecField','_frontPanelPortLabel'].every(n => typeof window[n] === 'function');

          // TYPES è il catalogo foundation su window
          const typesOk = !!(window.TYPES && window.TYPES.switch && window.TYPES.switch.isRack
            && window.TYPES.pc && window.TYPES.pc.isFloor && window.TYPES.patchpanel.passThrough === 'port');
          const prefixOk = !!(window.NODE_ID_PREFIX && window.NODE_ID_PREFIX.switch === 'sw');
          const fixedLabel = _fixedRackLabel('blankpanel');

          // node-spec: _compactNodeSpec migra i campi noti dentro node.spec
          const node = { id: 'sw', type: 'switch', swRole: 'core', name: 'SW' };
          _compactNodeSpec(node);
          const compacted = !!(node.spec && node.spec.swRole === 'core' && node.swRole === undefined);
          const view = _nodeSpecView(node);
          const viewSees = view.swRole === 'core';
          const isSpecField = _isNodeSpecField('swRole') && !_isNodeSpecField('nonEsiste');

          // front-panel: uno switch a 24 porte → 2 righe (dispari/pari)
          const sw = { id: 'sw', type: 'switch', ports: 24 };
          const rows = _frontPanelRows(sw, 24);
          const twoRows = Array.isArray(rows) && rows.length === 2;
          const fpState = _frontPanelState(sw, 24);
          const fpHasPortCount = !!(fpState && typeof fpState.portCount === 'number' && fpState.portCount > 0);

          return { ok: true, fns, typesOk, prefixOk, fixedLabel, compacted, viewSees, isSpecField, twoRows, fpHasPortCount };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso app-types: ' + r.err);
      assert.ok(r.fns, 'le funzioni node-spec/front-panel sono esposte su window');
      assert.ok(r.typesOk, 'il catalogo TYPES (foundation) vive su window');
      assert.ok(r.prefixOk, 'NODE_ID_PREFIX è esposto (switch→sw)');
      assert.equal(r.fixedLabel, 'Pannello vuoto', '_fixedRackLabel risolve l\'etichetta fissa');
      assert.ok(r.compacted, '_compactNodeSpec migra i campi noti in node.spec');
      assert.ok(r.viewSees, '_nodeSpecView espone i campi spec come fossero sul nodo');
      assert.ok(r.isSpecField, '_isNodeSpecField distingue i campi spec dai non-spec');
      assert.ok(r.twoRows, '_frontPanelRows: switch 24 porte → 2 righe');
      assert.ok(r.fpHasPortCount, '_frontPanelState riporta il portCount');
    });

    await t.test('app.js (nucleo) migrato: stato core su window + funzioni core esposte + index O(1) + owned-state sloppy nel browser reale', async () => {
      const r = await page.evaluate(() => {
        try {
          // 1) stato core + funzioni core su window (come quando app.js era classic script)
          const stateOk = !!(window.state && Array.isArray(window.state.nodes)
            && Array.isArray(window.state.links) && window.state.ports && typeof window.state.ports === 'object');
          // NB: undo/redo NON sono più su window (ritiro ponte ASSE B: 1ª superficie
          // migrata a event delegation → data-act, funzioni IMPORTATE non esposte).
          const coreFns = ['nodeById','getNodeByPortId','getPortNodeId','escapeHTML','uid','normalizeNumber',
            'markDirty','pushHistory','renderCables','updateN','deleteNode','switchRightTab','_migrateState',
            '_getLinkPhysicalView','_cableAutoLabel','_resetSelection','logAudit','_buildDefaultState'
          ].every(n => typeof window[n] === 'function');
          // ASSE B: importJSON (file-input JSON) migrata a event delegation → fuori da window,
          // #json-upload cablato via data-change="json-upload".
          const importJsonGone = typeof window.importJSON === 'undefined';
          const jsonUploadWired = document.getElementById('json-upload').getAttribute('data-change') === 'json-upload';

          // 2) utility pure: comportamento corretto
          const esc = escapeHTML('<a>&"') === '&lt;a&gt;&amp;&quot;';
          const num = normalizeNumber('abc', 7, 1, 10) === 7 && normalizeNumber('99', 1, 1, 10) === 10;
          const idp = _idPrefixForType('switch') === 'sw';
          const uidUnique = uid('l') !== uid('l');

          // 3) index O(1) (nodeById/_rebuildIdx) su uno stato default fresh, poi ripristina
          const fresh = _migrateState(_buildDefaultState());
          const node = fresh.nodes.find(n => n.id === 'sw1');
          const saved = window.state;
          window.state = fresh; _invalidateIdx();
          const lookupOk = nodeById('sw1') === node && nodeById('non-esiste') === null;
          const portNodeOk = getNodeByPortId('sw1-1') === node;
          const phys = _getLinkPhysicalView(fresh.links[0]);
          const physOk = !!(phys && Array.isArray(phys.segments) && phys.segments.length >= 1);
          window.state = saved; _invalidateIdx();

          // 4) owned-state condiviso (sloppy mode): la scrittura bare interna
          //    `selId=null` in _resetSelection colpisce window.selId (la stessa
          //    proprietà che gli altri moduli del bundle leggono via win.selId).
          const prevSel = window.selId, prevType = window.selType;
          window.selId = '__probe__'; window.selType = 'node';
          _resetSelection();
          const ownedStateOk = window.selId === null && window.selType === null;
          window.selId = prevSel; window.selType = prevType;

          return { ok: true, stateOk, coreFns, importJsonGone, jsonUploadWired, esc, num, idp, uidUnique, lookupOk, portNodeOk, physOk, ownedStateOk };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso app.js nucleo: ' + r.err);
      assert.ok(r.stateOk, 'window.state (nodes/links/ports) esiste sul nucleo bundlato');
      assert.ok(r.coreFns, 'le funzioni core del nucleo sono esposte su window');
      assert.ok(r.importJsonGone, 'ASSE B: importJSON ritirata dal ponte (data-change="json-upload")');
      assert.ok(r.jsonUploadWired, 'ASSE B: #json-upload cablato via data-change="json-upload" (delegation)');
      assert.ok(r.esc, 'escapeHTML neutralizza i metacaratteri HTML');
      assert.ok(r.num, 'normalizeNumber applica fallback e clamp');
      assert.ok(r.idp, '_idPrefixForType(switch) === sw');
      assert.ok(r.uidUnique, 'uid genera identificatori distinti');
      assert.ok(r.lookupOk, 'nodeById risolve in O(1) e ritorna null sugli assenti');
      assert.ok(r.portNodeOk, 'getNodeByPortId mappa il pid al nodo');
      assert.ok(r.physOk, '_getLinkPhysicalView ritorna almeno un segmento');
      assert.ok(r.ownedStateOk, 'owned-state: _resetSelection azzera window.selId/selType (sloppy bare→window)');
    });

    await t.test('ASSE B — event delegation: Annulla/Ripeti girano via data-act (funzioni IMPORTATE, non su window)', async () => {
      const r = await page.evaluate(() => {
        try {
          const u = document.getElementById('btn-undo'), rd = document.getElementById('btn-redo');
          // 1) i bottoni non hanno più onclick, ma data-act; e undo/redo NON sono su window
          const wiredOk = u && rd && u.getAttribute('data-act') === 'undo' && rd.getAttribute('data-act') === 'redo'
            && !u.getAttribute('onclick') && !rd.getAttribute('onclick')
            && typeof window.undo === 'undefined' && typeof window.redo === 'undefined';
          // 2) una storia costruita come la costruiscono i chiamanti veri — pushHistory() PRIMA, poi la modifica
          //    (marker _mk) — e click DELEGATO
          window._history = []; window._histIdx = -1;
          window.state._mk = 'A'; pushHistory(); window.state._mk = 'B';
          u.disabled = false; u.click();                 // scatta SOLO via delegation
          const undoOk = window.state._mk === 'A' && window._histIdx === 0;
          rd.disabled = false; rd.click();
          const redoOk = window.state._mk === 'B' && window._histIdx === 1;
          delete window.state._mk; window._history = []; window._histIdx = -1;
          return { ok: true, wiredOk, undoOk, redoOk };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso delegation: ' + r.err);
      assert.ok(r.wiredOk, 'i bottoni undo/redo hanno data-act (no onclick) e window.undo/redo sono ritirati dal ponte');
      assert.ok(r.undoOk, 'click delegato su #btn-undo esegue undo() (import) → _histIdx cala, stato ripristinato');
      assert.ok(r.redoOk, 'click delegato su #btn-redo esegue redo() (import) → _histIdx risale');
    });

    await t.test('Annulla / Ripeti con la tastiera vera: un\'operazione alla volta, e il ripeti torna all\'ultimo stato', async () => {
      // Provato su un progetto «appena caricato» (storia vuota, come dopo loadProject): prima la prima operazione non
      // si annullava mai, il primo Ctrl+Z ne saltava una e il Ctrl+Y non arrivava all'ultimo stato.
      const btns = () => page.evaluate(() => ({ undo: !document.getElementById('btn-undo').disabled, redo: !document.getElementById('btn-redo').disabled }));
      await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'lab', type: 'homelab', name: 'NUC-01', x: 400, y: 150, ports: 1, mac: 'AA:BB:CC:00:00:01' });
        state.nodes.push({ id: 'pc1', type: 'pc', name: 'PC1', x: 120, y: 120, ports: 1, mac: 'AA:BB:CC:00:00:11', ip: '10.0.0.11' });
        state.nodes.push({ id: 'pc2', type: 'pc', name: 'PC2', x: 120, y: 260, ports: 1, mac: 'AA:BB:CC:00:00:22', ip: '10.0.0.22' });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        _history = []; _histIdx = -1; selId = null; selType = null;
        _renderAllNow();
        _updateHistoryBtns();
      });
      const S = [await fotoDoc()];
      const b0 = await btns();
      // 1) una VM sull'host (foto prima)  2) un trascinamento col mouse vero  3) elimina con Canc  4) assorbi un tile come VM
      await page.evaluate(() => addVm('lab'));                                                  S.push(await fotoDoc());
      const el = page.locator('[data-id="pc1"]'); const bb = await el.boundingBox();
      await page.mouse.move(bb.x + bb.width / 2, bb.y + bb.height / 2); await page.mouse.down();
      await page.mouse.move(bb.x + bb.width / 2 + 90, bb.y + bb.height / 2 + 60, { steps: 6 }); await page.mouse.up(); await page.waitForTimeout(80);
      S.push(await fotoDoc());
      await page.evaluate(() => { selType = 'node'; selId = 'pc2'; });
      await tasto('Delete');                                                                       S.push(await fotoDoc());
      await page.evaluate(() => absorbNodeAsVm('pc1', 'lab'));                                   S.push(await fotoDoc());
      const bAfter = await btns();
      assert.ok(S.every((x, i) => i === 0 || x !== S[i - 1]), 'ogni operazione ha cambiato il progetto (setup della prova)');

      const back = [];
      for (let i = 0; i < 4; i++) { await tasto('Control+z'); const j = await fotoDoc(); back.push(S.indexOf(j)); }
      await tasto('Control+z'); const stuck = S.indexOf(await fotoDoc());
      const bBack = await btns();
      const fwd = [];
      for (let i = 0; i < 4; i++) { await tasto('Control+Shift+Z'); const j = await fotoDoc(); fwd.push(S.indexOf(j)); }
      await tasto('Control+y'); const stuckFwd = S.indexOf(await fotoDoc());
      const bFwd = await btns();
      // una nuova operazione dopo un annulla butta il «futuro»
      await tasto('Control+z'); await tasto('Control+z');                   // torna allo stato 2
      await page.evaluate(() => addVm('lab'));                          // operazione nuova
      const afterNew = await fotoDoc();
      await tasto('Control+Shift+Z'); const redoAfterNew = (await fotoDoc()) === afterNew;
      await tasto('Control+z'); const undoNew = S.indexOf(await fotoDoc());

      // una modifica NON registrata (come un campo del pannello, o un giro di Sync): si accende «annulla» e Ctrl+Z la toglie,
      // e il ripeti la ridà — lo stato corrente si tiene da parte prima di tornare indietro
      await tasto('Control+z'); await tasto('Control+z'); await tasto('Control+z'); await tasto('Control+z');   // a inizio storia
      await page.evaluate(() => { nodeById('lab').name = 'RINOMINATO'; markDirty(); });
      const bUnrec = await btns();
      await tasto('Control+z'); const nameBack = await page.evaluate(() => nodeById('lab').name);
      await tasto('Control+Shift+Z'); const nameFwd = await page.evaluate(() => nodeById('lab').name);

      assert.deepEqual(b0, { undo: false, redo: false }, 'a progetto appena caricato i due pulsanti sono spenti');
      assert.equal(bUnrec.undo, true, 'una modifica non registrata accende «annulla» anche a inizio storia');
      assert.equal(nameBack, 'NUC-01', 'e Ctrl+Z la toglie');
      assert.equal(nameFwd, 'RINOMINATO', 'e il ripeti la ridà');
      assert.deepEqual(bAfter, { undo: true, redo: false }, 'dopo le operazioni si puo\' annullare, non ripetere');
      assert.deepEqual(back, [3, 2, 1, 0], 'quattro Ctrl+Z tolgono UNA operazione alla volta, fino al progetto com\'era (la prima operazione compresa)');
      assert.equal(stuck, 0, 'oltre l\'inizio non succede niente');
      assert.deepEqual(bBack, { undo: false, redo: true }, 'a storia esaurita «annulla» e\' spento, «ripeti» acceso');
      assert.deepEqual(fwd, [1, 2, 3, 4], 'quattro Ctrl+Shift+Z riportano avanti uno stato per volta, fino all\'ULTIMO (che nessuno aveva fotografato)');
      assert.equal(stuckFwd, 4, 'Ctrl+Y oltre l\'ultimo stato non fa niente');
      assert.deepEqual(bFwd, { undo: true, redo: false });
      assert.ok(redoAfterNew, 'dopo un\'operazione nuova il ripeti non resuscita il futuro vecchio');
      assert.equal(undoNew, 2, 'e annullare l\'operazione nuova torna allo stato di prima, non a quello vecchio');
    });

    await t.test('Ctrl+Z dentro un campo di testo lo annulla il CAMPO (browser), fuori da un campo annulla il progetto', async () => {
      // Prima il tasto era intercettato OVUNQUE e bloccato: nel campo non annullava il testo, e con passi in storia
      // annullava il progetto al posto del testo.
      // 'data': un campo data (garanzia, fine vita...) non ha una storia di testo — il Ctrl+Z e' del progetto.
      const nomi = ['campo testo', 'numero', 'ricerca', 'password', 'area di testo', 'contenteditable', 'casella', 'bottone', 'select', 'data'];
      const tipoTesto = new Set(['campo testo', 'numero', 'ricerca', 'password', 'area di testo', 'contenteditable']);
      const esiti = [];
      for (const nome of nomi) {
        const e = await page.evaluate(({ nome }) => {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab', type: 'homelab', name: 'NUC-01', x: 400, y: 150, ports: 1 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          _history = []; _histIdx = -1; _renderAllNow();
          addVm('lab'); addVm('lab');                      // due operazioni: annullare il progetto sarebbe possibile
          const inp = (type) => { const x = document.createElement('input'); x.type = type; return x; };
          const make = {
            'campo testo': () => inp('text'),
            'numero': () => inp('number'),
            'ricerca': () => inp('search'),
            'password': () => inp('password'),
            'area di testo': () => document.createElement('textarea'),
            'contenteditable': () => { const x = document.createElement('div'); x.contentEditable = 'true'; x.tabIndex = 0; return x; },
            'casella': () => inp('checkbox'),
            'data': () => inp('date'),
            'bottone': () => document.createElement('button'),
            'select': () => document.createElement('select'),
          }[nome]();
          make.id = '__undo_probe'; document.body.appendChild(make); make.focus();
          window.__prev = null;
          window.__spia = (ev) => { if ((ev.ctrlKey || ev.metaKey) && ev.key === 'z') window.__prev = ev.defaultPrevented; };
          document.addEventListener('keydown', window.__spia);
          return { focused: document.activeElement === make, vmsPrima: nodeById('lab').vms.length };
        }, { nome });
        await page.keyboard.press('Control+z'); await page.waitForTimeout(60);
        const d = await page.evaluate(() => { document.removeEventListener('keydown', window.__spia); const el = document.getElementById('__undo_probe'); if (el) el.remove(); return { prevented: window.__prev, vmsDopo: ((nodeById('lab') || {}).vms || []).length }; });
        esiti.push({ nome, ...e, ...d });
      }
      for (const x of esiti) {
        assert.ok(x.focused, x.nome + ': il campo ha il fuoco (setup)');
        if (tipoTesto.has(x.nome)) {
          assert.equal(x.prevented, false, x.nome + ': in un campo di testo il tasto NON si blocca (resta il Ctrl+Z del browser)');
          assert.equal(x.vmsDopo, x.vmsPrima, x.nome + ': e non annulla il progetto al posto del testo');
        } else {
          assert.equal(x.prevented, true, x.nome + ': fuori da un campo di testo il tasto e\' dell\'app');
          assert.equal(x.vmsDopo, x.vmsPrima - 1, x.nome + ': e annulla l\'ultima operazione del progetto');
        }
      }
    });

    await t.test('Annulla dopo un assorbimento col GESTO: il tile torna dov\'era partito, non dove l\'hai lasciato', async () => {
      // Il tile trascinato sulla zona «importa VM» e' sotto il pannello quando lo si lascia: annullare doveva rimetterlo
      // dov'era PRIMA del trascinamento, non nel punto del rilascio.
      const setup = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'lab', type: 'homelab', name: 'NUC-01', x: 140, y: 140, ports: 1, mac: 'AA:BB:CC:00:00:01' });
        state.nodes.push({ id: 'pcvm', type: 'pc', name: 'VM-App', x: 60, y: 60, ports: 1, mac: 'AA:BB:CC:00:00:55', ip: '10.0.0.55' });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        _history = []; _histIdx = -1; _renderAllNow();
        if (typeof switchRightTab === 'function') switchRightTab('props');
        if (typeof setPropsSectionState === 'function') { setPropsSectionState('device-homelab', true); setPropsSectionState('hv-vms', true); }
        selType = 'node'; selId = 'lab'; renderProps();
        return { ok: !!document.querySelector('[data-vm-dropzone][data-host-id="lab"]') };
      });
      assert.ok(setup.ok, 'setup: la zona «importa VM» c\'e\'');
      const S0 = await fotoDoc();
      const geo = await page.evaluate(() => {
        const dz = document.querySelector('[data-vm-dropzone][data-host-id="lab"]').getBoundingClientRect();
        const pc = document.querySelector('[data-id="pcvm"]').getBoundingClientRect();
        return { px: pc.left + pc.width / 2, py: pc.top + pc.height / 2, dx: dz.left + dz.width / 2, dy: dz.top + dz.height / 2 };
      });
      await page.mouse.move(geo.px, geo.py); await page.mouse.down();
      await page.mouse.move(geo.dx, geo.dy, { steps: 8 }); await page.mouse.up(); await page.waitForTimeout(100);
      const after = await page.evaluate(() => ({ vms: ((nodeById('lab') || {}).vms || []).length, tile: !!nodeById('pcvm') }));
      const S1 = await fotoDoc();
      await tasto('Control+z');
      const back = await page.evaluate(() => { const p = nodeById('pcvm'); return { vms: ((nodeById('lab') || {}).vms || []).length, tile: !!p, x: p && p.x, y: p && p.y }; });
      const S1b = await fotoDoc();
      await tasto('Control+z');                              // oltre l'inizio non c'e' altro
      const SstillB = await fotoDoc();
      await tasto('Control+Shift+Z');
      const redoJ = await fotoDoc();
      assert.deepEqual(after, { vms: 1, tile: false }, 'setup: il gesto ha assorbito il tile come VM');
      assert.deepEqual(back, { vms: 0, tile: true, x: 60, y: 60 }, 'Ctrl+Z: la VM sparisce e il tile e\' di nuovo dov\'era PARTITO (60,60)');
      assert.equal(S1b, S0, 'lo stato e\' identico a prima del gesto');
      assert.equal(SstillB, S0, 'e un secondo Ctrl+Z non cambia niente: il trascinamento e l\'assorbimento sono UN passo solo, non due');
      assert.equal(redoJ, S1, 'Ctrl+Shift+Z: assorbito di nuovo, identico a dopo il gesto');
    });

    await t.test('Annulla / Ripeti non perdono il ripeti per un pan, un cambio di scheda o una modifica non registrata', async () => {
      // La foto conteneva la vista: dopo un Ctrl+Z, un pan (o un cambio di scheda del rack) era «una modifica non registrata»,
      // e il Ctrl+Z dopo toglieva SOLO la vista e buttava il ripeti. E il ripeti sovrascriveva in silenzio una modifica non
      // registrata dopo l'annulla (annulla invece la tiene da parte).
      await ripartiDa([{ id: 'lab', type: 'homelab', name: 'NUC-01', x: 400, y: 150, ports: 1 }]);
      await page.evaluate(() => { state.racks.push({ id: 'rk2', name: 'Rack 2', sizeU: 42 }); renderRackTabs(); });
      await page.evaluate(() => { addVm('lab'); addVm('lab'); addVm('lab'); });
      const vms = () => page.evaluate(() => (nodeById('lab').vms || []).length);
      const fx = () => page.evaluate(() => state.floorView.x);
      assert.equal(await vms(), 3, 'setup: tre operazioni');
      await tasto('Control+z');
      assert.equal(await vms(), 2);
      const fx0 = await fx();
      // un pan VERO: Spazio + trascinamento sulla planimetria
      const fp = await page.locator('#floorplan').boundingBox();
      await page.keyboard.down('Space');
      await page.mouse.move(fp.x + 60, fp.y + fp.height - 90); await page.mouse.down();
      await page.mouse.move(fp.x + 220, fp.y + fp.height - 40, { steps: 8 }); await page.mouse.up();
      await page.keyboard.up('Space');
      const fx1 = await fx();
      assert.notEqual(fx1, fx0, 'setup: il pan ha spostato la vista');
      await tasto('Control+z');
      assert.equal(await vms(), 1, 'il secondo Ctrl+Z toglie la SECONDA operazione, non il pan');
      assert.equal(await fx(), fx1, 'e la vista resta dov\'e\': non torna indietro con l\'operazione');
      // la scheda del rack cambia come per l'utente: l'evento `change` del <select> (il select puo' essere nascosto, a seconda del pannello)
      await page.evaluate(() => { const sel = document.getElementById('rack-select'); sel.value = 'rk2'; sel.dispatchEvent(new Event('change', { bubbles: true })); });
      assert.equal(await page.evaluate(() => state.currentRack), 'rk2', 'setup: scheda del rack cambiata');
      await tasto('Control+z');
      assert.equal(await vms(), 0, 'anche dopo un cambio di scheda del rack il Ctrl+Z toglie un\'operazione');
      assert.equal(await page.evaluate(() => state.currentRack), 'rk2', 'e la scheda resta quella');
      const avanti = [];
      for (let i = 0; i < 3; i++) { await tasto('Control+Shift+Z'); avanti.push(await vms()); }
      assert.deepEqual(avanti, [1, 2, 3], 'Ctrl+Maiusc+Z arriva alla TERZA operazione (prima il pan aveva buttato il ripeti)');
      assert.equal(await fx(), fx1, 'la vista non e\' tornata indietro con il ripeti');
      // una modifica non registrata dopo l'annulla (un campo del pannello, un giro silenzioso): il ripeti NON la sovrascrive
      await tasto('Control+z');
      assert.equal(await vms(), 2);
      await page.evaluate(() => { nodeById('lab').name = 'MODIFICATO'; markDirty(); });
      await tasto('Control+Shift+Z');
      assert.deepEqual(await page.evaluate(() => ({ vms: nodeById('lab').vms.length, name: nodeById('lab').name })), { vms: 3, name: 'NUC-01' }, 'il ripeti arriva allo stato che aveva');
      await tasto('Control+z');
      assert.deepEqual(await page.evaluate(() => ({ vms: nodeById('lab').vms.length, name: nodeById('lab').name })), { vms: 2, name: 'MODIFICATO' }, 'e Ctrl+Z ridà la modifica che il ripeti aveva scavalcato (prima andava persa)');
    });

    await t.test('Un trascinamento che non cambia niente non lascia un punto di annulla (ritorno al punto, fuori dalla planimetria, assorbimento rifiutato)', async () => {
      // Il punto si registrava quando il trascinamento SI ARMAVA: se finiva dov'era, fuori dalla planimetria (il tile torna
      // a casa) o rifiutato, restava lì — «Annulla» acceso a vuoto, il ripeti buttato, e «Salva» acceso.
      const nodi = () => [
        { id: 'lab', type: 'homelab', name: 'NUC-01', x: 140, y: 140, ports: 1, mac: 'AA:BB:CC:00:00:01',
          vms: [{ id: 'v1', name: 'App', nics: [{ id: 'nic1', mac: 'AA:BB:CC:00:00:55', ip: '10.0.0.55' }] }] },
        { id: 'pcvm', type: 'pc', name: 'PC-App', x: 60, y: 60, ports: 1, mac: 'AA:BB:CC:00:00:55', ip: '10.0.0.55' },
      ];
      const apriPannello = () => page.evaluate(() => {
        if (typeof switchRightTab === 'function') switchRightTab('props');
        if (typeof setPropsSectionState === 'function') { setPropsSectionState('device-homelab', true); setPropsSectionState('hv-vms', true); }
        selType = 'node'; selId = 'lab'; renderProps();
      });
      const pos = () => page.evaluate(() => { const p = nodeById('pcvm'); return p ? { x: p.x, y: p.y } : null; });
      const centro = async () => { const r = await rectStabile('[data-id="pcvm"]'); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
      const spento = { punti: 0, annulla: false, ripeti: false, daSalvare: false };

      // (a) trascinato lontano e RIPORTATO al punto di partenza nello stesso gesto
      await ripartiDa(nodi()); await apriPannello();
      let c = await centro();
      await page.mouse.move(c.x, c.y); await page.mouse.down();
      await page.mouse.move(c.x + 140, c.y + 90, { steps: 6 }); await page.mouse.move(c.x, c.y, { steps: 6 }); await page.mouse.up();
      await page.waitForTimeout(80);
      assert.deepEqual(await pos(), { x: 60, y: 60 }, '(a) setup: il tile e\' dov\'era');
      assert.deepEqual(await storia(), spento, '(a) riportato al punto: nessun punto, «Annulla» spento, niente da salvare');

      // (b) rilasciato FUORI dalla planimetria: il tile torna a casa
      await ripartiDa(nodi()); await apriPannello();
      c = await centro();
      const fuori = await page.evaluate(() => {
        for (const [x, y] of [[1480, 900], [1450, 880], [1400, 700]]) { const el = document.elementFromPoint(x, y); if (el && !el.closest('#floorplan') && !el.closest('[data-vm-dropzone]')) return { x, y }; }
        return null;
      });
      assert.ok(fuori, '(b) setup: un punto fuori dalla planimetria');
      await page.mouse.move(c.x, c.y); await page.mouse.down();
      await page.mouse.move(fuori.x, fuori.y, { steps: 8 }); await page.mouse.up();
      await page.waitForTimeout(100);
      assert.deepEqual(await pos(), { x: 60, y: 60 }, '(b) il tile e\' tornato a casa');
      assert.deepEqual(await storia(), spento, '(b) fuori dalla planimetria: nessun punto');

      // (c) assorbimento RIFIUTATO (la VM con quel MAC c'e' gia'): il tile resta dov'era
      await ripartiDa(nodi()); await apriPannello();
      const zona = await page.evaluate(() => { const dz = document.querySelector('[data-vm-dropzone][data-host-id="lab"]').getBoundingClientRect(); return { x: dz.left + dz.width / 2, y: dz.top + dz.height / 2 }; });
      c = await centro();
      await page.mouse.move(c.x, c.y); await page.mouse.down();
      await page.mouse.move(zona.x, zona.y, { steps: 8 }); await page.mouse.up();
      await page.waitForTimeout(100);
      assert.deepEqual(await page.evaluate(() => ({ tile: !!nodeById('pcvm'), vms: nodeById('lab').vms.length })), { tile: true, vms: 1 }, '(c) setup: l\'assorbimento e\' stato rifiutato');
      assert.deepEqual(await pos(), { x: 60, y: 60 }, '(c) il tile e\' dov\'era');
      assert.deepEqual(await storia(), spento, '(c) rifiutato: nessun punto');

      // controllo positivo: un trascinamento vero e' UN punto, annullabile, e sporca
      await ripartiDa(nodi()); await apriPannello();
      const S0 = await fotoDoc();
      c = await centro();
      await page.mouse.move(c.x, c.y); await page.mouse.down();
      await page.mouse.move(c.x + 120, c.y + 80, { steps: 6 }); await page.mouse.up();
      await page.waitForTimeout(80);
      const p1 = await pos();
      assert.ok(p1.x !== 60 || p1.y !== 60, '(d) setup: il tile si e\' mosso');
      assert.deepEqual(await storia(), { punti: 1, annulla: true, ripeti: false, daSalvare: true }, '(d) un punto, «Annulla» acceso, da salvare');
      await tasto('Control+z');
      assert.deepEqual(await pos(), { x: 60, y: 60 }, '(d) Ctrl+Z rimette il tile dov\'era partito');
      assert.equal(await fotoDoc(), S0, '(d) stato identico a prima del gesto');
    });

    await t.test('Cavo manuale su una porta con un auto-collegamento: rifiutato non toglie niente, accettato si annulla e li ridà', async () => {
      // Gli auto-collegamenti concorrenti si cancellavano PRIMA delle regole e PRIMA di pushHistory(): un cavo rifiutato li faceva
      // sparire senza punto di annulla ne' «Salva», e anche a cavo accettato Ctrl+Z non li ridava.
      const mk = (id, x, y) => ({ id, type: 'pc', name: id.toUpperCase(), x, y, ports: 1 });
      await ripartiDa([mk('pca', 120, 300), mk('pcb', 320, 300), mk('pcc', 520, 300), mk('pcd', 120, 500), mk('pce', 320, 500)], [
        { id: 'la', src: 'pca-1', dst: 'pcb-1', autoLinked: true },   // dedotto dal Sync, su pca
        { id: 'lm', src: 'pcd-1', dst: 'pce-1' },                      // manuale: la porta di pcd e' PIENA
      ]);
      const cavi = () => page.evaluate(() => JSON.stringify(state.links.map((l) => [l.id, l.src, l.dst, !!l.autoLinked]).sort()));
      // tasto destro sulla porta di partenza e poi su quella di arrivo
      const disegna = async (a, b) => {
        for (const pid of [a, b]) {
          // la porta SULLA planimetria: lo stesso data-pid puo' stare anche in un pannello (v. memoria «ancore data-pid»)
          const r = await rectStabile(`#floorplan [data-pid="${pid}"]`);
          const sopra = await page.evaluate(({ x, y }) => { const el = document.elementFromPoint(x, y); const p = el && el.closest('[data-pid]'); return p ? p.dataset.pid : (el ? '<' + el.tagName + (el.id ? '#' + el.id : '') + '.' + String(el.className).slice(0, 40) + '>' : null); }, { x: r.x + r.width / 2, y: r.y + r.height / 2 });
          assert.equal(sopra, pid, 'setup: sul punto del clic c\'è la porta ' + pid + ' (e non altro: ' + sopra + ')');
          await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2, { button: 'right' });
          await page.waitForTimeout(60);
        }
        await page.waitForTimeout(80);
      };
      // i toast dei sottotest di prima (il tile tornato a casa, l'assorbimento rifiutato) restano a schermo e coprono le porte
      await page.evaluate(() => document.querySelectorAll('.toast-x').forEach((b) => b.click()));
      await page.waitForFunction(() => !document.querySelector('.toast-x'), null, { timeout: 5000 }).catch(() => {});
      const prima = await cavi();

      await disegna('pca-1', 'pcd-1');   // rifiutato: la porta di pcd-1 e' piena
      await page.evaluate(() => modalResolve(true));
      assert.equal(await cavi(), prima, 'rifiutato: gli auto-collegamenti sono ancora tutti li\' (prima sparivano comunque)');
      assert.deepEqual(await storia(), { punti: 0, annulla: false, ripeti: false, daSalvare: false }, 'rifiutato: nessun punto, niente da salvare');

      const S0 = await fotoDoc();
      await disegna('pca-1', 'pcc-1');   // accettato: la porta di pcc-1 e' libera → il cavo manuale SOSTITUISCE quello dedotto
      const dopo = await page.evaluate(() => state.links.map((l) => [l.src, l.dst, !!l.autoLinked]));
      assert.ok(dopo.some(([s, d, a]) => s === 'pca-1' && d === 'pcc-1' && !a), 'accettato: il cavo manuale c\'e\': ' + JSON.stringify(dopo));
      assert.ok(!dopo.some(([s, d]) => s === 'pca-1' && d === 'pcb-1'), 'e ha sostituito quello dedotto');
      assert.deepEqual(await storia(), { punti: 1, annulla: true, ripeti: false, daSalvare: true }, 'un punto solo');
      await tasto('Control+z');
      assert.equal(await cavi(), prima, 'Ctrl+Z ridà l\'auto-collegamento e toglie il cavo manuale');
      assert.equal(await fotoDoc(), S0, 'stato identico a prima del cavo');
    });

    await t.test('Dopo Invio nel campo altezza del rack il Ctrl+Z e\' del progetto (e le frecce non tolgono il fuoco)', async () => {
      // <input type=number> e' un campo di testo per isTextEditingTarget: dopo Invio teneva il fuoco, e il Ctrl+Z successivo
      // andava al campo (senza niente da annullare) e non al progetto.
      await ripartiDa([{ id: 'lab', type: 'homelab', name: 'NUC-01', x: 400, y: 150, ports: 1 }]);
      await page.evaluate(() => { if (typeof switchRightTab === 'function') switchRightTab('rack'); });
      await page.locator('[data-act="rack-menu-toggle"]').first().click();   // il campo sta nel menu del rack
      const inp = page.locator('#rack-size-input');
      const altezza = () => page.evaluate(() => getRackById(state.currentRack).sizeU);
      const fuoco = () => page.evaluate(() => document.activeElement && document.activeElement.id);
      assert.equal(await altezza(), 42, 'setup');
      await inp.focus();
      await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown');
      assert.equal(await fuoco(), 'rack-size-input', 'le frecce emettono un `change` a ogni scatto: dopo, il campo ha ancora il fuoco');
      await inp.fill('36'); await page.keyboard.press('Enter'); await page.waitForTimeout(80);
      assert.equal(await altezza(), 36, 'Invio conferma l\'altezza');
      assert.notEqual(await fuoco(), 'rack-size-input', 'e il campo cede il fuoco');
      await page.keyboard.press('Control+z'); await page.waitForTimeout(80);
      assert.notEqual(await altezza(), 36, 'Ctrl+Z subito dopo Invio annulla il PROGETTO (prima restava al campo)');
    });

    await t.test('Importa JSON: Ctrl+Z riporta anche lo sfondo e il giornale di PRIMA, e Ctrl+Maiusc+Z quelli del file', async () => {
      // La foto non contiene sfondo ne' giornale, e l'annulla riagganciava quelli CORRENTI: dopo un import erano quelli del file
      // importato, attaccati al progetto di prima.
      const VECCHIO = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
      const NUOVO = 'data:image/gif;base64,R0lGODlhAgACAAAAACw=';
      await ripartiDa([{ id: 'lab', type: 'homelab', name: 'NUC-01', x: 400, y: 150, ports: 1 }]);
      await page.evaluate((v) => { state.bgImage = v; state.auditLog = [{ ts: 1, user: 'prima', action: 'device-add', summary: 'giornale di prima' }]; }, VECCHIO);
      const json = await page.evaluate((n) => {
        const s = JSON.parse(JSON.stringify(Object.assign({}, state, { bgImage: null })));
        s.nodes = [{ id: 'pc9', type: 'pc', name: 'IMPORTATO', x: 100, y: 100, ports: 1 }];
        s.links = []; s.ports = {};
        s.bgImage = n; s.auditLog = [{ ts: 2, user: 'file', action: 'device-add', summary: 'giornale del file' }];
        return JSON.stringify(s);
      }, NUOVO);
      await page.setInputFiles('#json-upload', { name: 'p.json', mimeType: 'application/json', buffer: Buffer.from(json) });
      await page.waitForFunction(() => state.nodes.some((n) => n.name === 'IMPORTATO'), null, { timeout: 5000 });
      const dopoImport = await page.evaluate(() => ({ bg: state.bgImage, log: JSON.stringify(state.auditLog) }));
      assert.notEqual(dopoImport.bg, VECCHIO, 'setup: dopo l\'import lo sfondo e\' quello del file');
      await tasto('Control+z');
      const u = await page.evaluate(() => ({ lab: !!nodeById('lab'), imp: state.nodes.some((n) => n.name === 'IMPORTATO'), bg: state.bgImage, log: JSON.stringify(state.auditLog) }));
      assert.ok(u.lab && !u.imp, 'Ctrl+Z riporta il progetto di prima');
      assert.equal(u.bg, VECCHIO, 'e lo sfondo di PRIMA (non quello del file importato)');
      assert.match(u.log, /giornale di prima/, 'e il giornale di PRIMA');
      assert.doesNotMatch(u.log, /giornale del file/);
      await tasto('Control+Shift+Z');
      const r = await page.evaluate(() => ({ imp: state.nodes.some((n) => n.name === 'IMPORTATO'), bg: state.bgImage, log: JSON.stringify(state.auditLog) }));
      assert.ok(r.imp, 'Ctrl+Maiusc+Z ridà l\'importato');
      assert.equal(r.bg, dopoImport.bg, 'con lo sfondo del file');
      assert.equal(r.log, dopoImport.log, 'e il suo giornale');
    });

    await t.test('ASSE B — event delegation: menu utente (toggle/account/lingua/logout) via data-act, non su window', async () => {
      const r = await page.evaluate(() => {
        try {
          const btn = document.getElementById('btn-user');
          const dd = document.getElementById('user-dropdown');
          // 1) le funzioni del menu utente NON sono più su window (ritiro ponte ASSE B)
          const gone = ['toggleUserMenu', 'openUserManager', 'openChangePassword', 'doLogout', 'switchLang']
            .every(n => typeof window[n] === 'undefined');
          // 2) i bottoni portano data-act (no onclick)
          const wiredOk = btn && btn.getAttribute('data-act') === 'user-menu-toggle' && !btn.getAttribute('onclick')
            && document.querySelector('[data-act="user-manager-open"]')
            && document.querySelector('[data-act="change-password"]')
            && document.querySelector('[data-act="logout"]')
            && document.querySelector('[data-act="lang-switch"][data-lang="it"]');
          // 3) il toggle apre/chiude il dropdown via click DELEGATO (no logout/no cambio lingua = niente side-effect)
          dd.style.display = 'none';
          btn.click();
          const opened = dd.style.display === 'block';
          btn.click();
          const closed = dd.style.display === 'none';
          return { ok: true, gone, wiredOk: !!wiredOk, opened, closed };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso menu utente: ' + r.err);
      assert.ok(r.gone, 'toggleUserMenu/openUserManager/openChangePassword/doLogout/switchLang ritirati dal ponte');
      assert.ok(r.wiredOk, 'i bottoni del menu account hanno i data-act attesi (no onclick)');
      assert.ok(r.opened, 'click delegato su #btn-user apre #user-dropdown');
      assert.ok(r.closed, 'secondo click delegato lo richiude (toggle)');
    });

    await t.test('ASSE B — event delegation: bottoni progetto della toolbar via data-act, non su window', async () => {
      // Solo verifica STATICA (wiring + ritiro dal ponte): NON clicco new/save/delete
      // perché mutano lo stato server reale. Il flusso funzionale è coperto altrove.
      const r = await page.evaluate(() => {
        try {
          const map = {
            'project-new': 'newProject', 'project-rename': 'renameProject',
            'project-duplicate': 'duplicateProject', 'project-delete': 'deleteProject',
            'project-save': 'saveProject',
          };
          let wiredOk = true;
          for (const act of Object.keys(map)) {
            const el = document.querySelector('[data-act="' + act + '"]');
            if (!el || el.getAttribute('onclick')) wiredOk = false;
          }
          const btnSave = document.getElementById('btn-save');
          const saveWired = btnSave && btnSave.getAttribute('data-act') === 'project-save';
          const gone = Object.values(map).every(n => typeof window[n] === 'undefined');
          return { ok: true, wiredOk, saveWired: !!saveWired, gone };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore: ' + r.err);
      assert.ok(r.wiredOk, 'i 5 bottoni progetto hanno data-act (no onclick)');
      assert.ok(r.saveWired, '#btn-save ha data-act="project-save"');
      assert.ok(r.gone, 'newProject/renameProject/duplicateProject/deleteProject/saveProject ritirate dal ponte');
    });

    await t.test('VLAN nativa: toggle per-riga sul pannello VLAN imposta state.nativeVlan (stile guest/voce)', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0;
          state.vlanColors = { 1: '#888888', 10: '#ff0000', 99: '#00ff00' };
          delete state.nativeVlan;
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          selType = null; selId = null;                       // contesto progetto (no selezione)
          if (typeof switchRightTab === 'function') switchRightTab('props');
          if (typeof setPropsSectionState === 'function') setPropsSectionState('floor-nets', true);
          if (typeof openVlanInFloor === 'function') openVlanInFloor(99);   // la VLAN 99 non ha reti: la sua scheda si apre da sola
          renderProps();

          const beforeNative = (typeof _siteNativeVlan === 'function') ? _siteNativeVlan() : 1;
          const btn = document.querySelector('button[data-act="vlan-native-toggle"][data-vid="99"]');
          const hadBtn = !!btn;
          if (btn) btn.click();                                // delegazione → toggleSiteNativeVlan(99) + re-render
          const afterNative = (typeof _siteNativeVlan === 'function') ? _siteNativeVlan() : 1;
          const stateNat = state.nativeVlan;
          const btn2 = document.querySelector('button[data-act="vlan-native-toggle"][data-vid="99"]');
          const isActive = btn2 ? btn2.className.includes('primary') : false;
          if (btn2) btn2.click();                              // ri-clic → torna a default (1)
          const afterToggleOff = (typeof _siteNativeVlan === 'function') ? _siteNativeVlan() : 1;

          return { ok: true, hadBtn, beforeNative, afterNative, stateNat, isActive, afterToggleOff };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso VLAN nativa: ' + r.err);
      assert.ok(r.hadBtn, 'il toggle nativa è presente nella scheda della VLAN');
      assert.equal(r.beforeNative, 1, 'nativa di sito parte da 1 (default)');
      assert.equal(r.afterNative, 99, 'clic sul toggle → nativa di sito = 99');
      assert.equal(r.stateNat, 99, 'state.nativeVlan persistito a 99');
      assert.ok(r.isActive, 'il toggle della VLAN scelta è evidenziato (primary)');
      assert.equal(r.afterToggleOff, 1, 're-clic sulla stessa → torna alla nativa default (1)');
    });

    await t.test('app-properties-link: VLAN access editabile sul pannello cavo (capo attivo scrive il PVID)', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'sw', type: 'switch', name: 'SW', rackId: state.currentRack, rackU: 1, sizeU: 1, ports: 8 });
          state.nodes.push({ id: 'pc', type: 'pc', name: 'PC', x: 50, y: 50, w: 60, h: 40, ports: 1 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          const lk = _createLinkRecord('sw-1', 'pc-1'); state.links.push(lk);   // access: pc è leaf → niente trunk
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          if (typeof switchRightTab === 'function') switchRightTab('props');
          selType = 'link'; selId = lk.id; renderProps();

          const inputs = [...document.querySelectorAll('#props-panel input[type="number"]')];
          const vlanInput = inputs.find(i => i.getAttribute('data-change') === 'link-native-vlan');
          const hadInput = !!vlanInput;
          // change delegato: l'evento REALE fa bubbling fino al listener sul document
          if (vlanInput) { vlanInput.value = '50'; vlanInput.dispatchEvent(new Event('change', { bubbles: true })); }

          const portOvr = state.ports['sw-1'] && state.ports['sw-1'].vlanOvr;
          const eff = (typeof _getLinkVlan === 'function') ? _getLinkVlan(state.links[0]) : null;
          return { ok: true, hadInput, portOvr, eff };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso VLAN access cavo: ' + r.err);
      assert.ok(r.hadInput, 'il pannello cavo in Access mostra un input VLAN editabile (data-change="link-native-vlan")');
      assert.equal(r.portOvr, 50, 'la modifica scrive il PVID (vlanOvr=50) della porta switch attiva');
      assert.equal(r.eff, 50, 'la VLAN effettiva del cavo diventa 50');
    });

    await t.test('VLAN voce editabile nel pannello PORTA del telefono (uniformatura interfaccia)', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          const rid = state.currentRack;
          state.nodes.push(
            { id: 'sw', type: 'switch', name: 'SW', rackId: rid, rackU: 1, sizeU: 1, ports: 24 },
            { id: 'tel', type: 'voip', name: 'TEL', x: 0, y: 0, ports: 1, voiceVlan: 30 },
            { id: 'pc', type: 'pc', name: 'PC', x: 0, y: 0, ports: 1 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          state.links.push(_createLinkRecord('sw-2', 'tel-1'), _createLinkRecord('tel-1', 'pc-1'));
          state.ports['sw-2'] = { vlanOvr: 10 };
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          propagateVlans();
          if (typeof switchRightTab === 'function') switchRightTab('props');
          selType = 'port'; selId = 'tel-1'; renderProps();

          // il device-panel del telefono NON deve più avere la VLAN voce (uniformatura)
          selType = 'node'; selId = 'tel'; renderProps();
          const inDevice = (document.getElementById('props-panel').innerHTML || '').includes('node-voice-vlan');
          // il pannello PORTA sì → editor editabile
          selType = 'port'; selId = 'tel-1'; renderProps();
          const inputs = [...document.querySelectorAll('#props-panel input[type="number"]')];
          const voiceInput = inputs.find(i => (i.getAttribute('data-change') || '') === 'node-voice-vlan');
          const hadInput = !!voiceInput;
          // ASSE B: input delegato → l'evento deve BUBBLARE fino al listener sul document
          if (voiceInput) { voiceInput.value = '40'; voiceInput.dispatchEvent(new Event('change', { bubbles: true })); }

          const nodeVoice = (typeof _voipVoiceVlan === 'function') ? _voipVoiceVlan(nodeById('tel')) : nodeById('tel').voiceVlan;
          const carries40 = _getLinkTrunk(state.links[0]).vlans.includes(40);
          return { ok: true, inDevice, hadInput, nodeVoice, carries40 };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso VLAN voce: ' + r.err);
      assert.equal(r.inDevice, false, 'la VLAN voce NON è più nel pannello device del telefono');
      assert.ok(r.hadInput, 'il pannello PORTA del telefono ha l\'editor VLAN voce (setNodeVoiceVlan)');
      assert.equal(r.nodeVoice, 40, 'modificando il campo, node.voiceVlan diventa 40');
      assert.ok(r.carries40, 'il trunk del telefono ora trasporta la nuova VLAN voce (40)');
    });

    await t.test('hypervisor/homelab: le VLAN delle VM rendono l\'uplink un trunk derivato (stesso motore AP)', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          const rid = state.currentRack;
          state.nodes.push(
            { id: 'sw', type: 'switch', name: 'SW', rackId: rid, rackU: 1, sizeU: 1, ports: 24 },
            // hypervisor (rack): 2 VM su VLAN diverse
            { id: 'hv', type: 'hypervisor', name: 'HV', rackId: rid, rackU: 3, sizeU: 2, ports: 4, mgmtVlan: 99,
              vms: [{ id: 'vm1', name: 'dc01', vlan: 20, state: 'running' }, { id: 'vm2', name: 'web01', vlan: 30, state: 'running' }] },
            // homelab (floor): 1 VM su VLAN 40 → stesso motore
            { id: 'hl', type: 'homelab', name: 'HL', x: 10, y: 10, ports: 1,
              vms: [{ id: 'v3', name: 'pbs', vlan: 40, state: 'running' }] });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          state.links.push(_createLinkRecord('sw-2', 'hv-1'), _createLinkRecord('sw-3', 'hl-1'));
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          propagateVlans();

          // carriedVlans (lib vlan-trunk su window) aggrega le VLAN delle VM
          const hvCarried = carriedVlans(nodeById('hv'));
          const hvTrunk = _getLinkTrunk(state.links[0]).vlans;
          const hlTrunk = _getLinkTrunk(state.links[1]).vlans;

          // il pannello device dell'hypervisor (rack) mostra l'editor VM
          selType = 'node'; selId = 'hv'; renderProps();
          const html = document.getElementById('props-panel').innerHTML || '';
          const hasEditor = html.includes('hv-add-vm') && html.includes('hv-vms');   // ASSE B: ex onclick="addVm('…')" → data-act="hv-add-vm"

          // anche il pannello del homelab (FLOOR) dev'essere completo come l'host rack:
          // nome + Rete&Accesso + piattaforma + editor VM (regressione: il device-spec
          // floor finiva nel bucket sbagliato e non veniva mai concatenato).
          selType = 'node'; selId = 'hl'; renderProps();
          const labHtml = document.getElementById('props-panel').innerHTML || '';
          const labComplete = labHtml.includes('hv-add-vm') && labHtml.includes('hvPlatform') && labHtml.includes('data-field="ip"');   // ASSE B: ex onclick="addVm(" → data-act="hv-add-vm"; ex onchange="updateN('ip',…)" → data-field="ip"

          // aggiungere una VM via la funzione esposta e impostarne la VLAN aggiorna il trunk
          addVm('hv');
          const hv = nodeById('hv'); const newVm = hv.vms[hv.vms.length - 1];
          updateVm('hv', newVm.id, 'vlan', '50');
          propagateVlans();
          const carries50 = _getLinkTrunk(state.links[0]).vlans.includes(50);

          return { ok: true, hvCarried, hvTrunk, hlTrunk, hasEditor, labComplete, carries50 };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore nel flusso hypervisor/homelab: ' + r.err);
      assert.deepEqual(r.hvCarried, [20, 30], 'carriedVlans dell\'hypervisor = VLAN delle VM');
      assert.ok(r.hvTrunk.includes(20) && r.hvTrunk.includes(30), 'l\'uplink dell\'hypervisor è un trunk con le VLAN delle VM');
      assert.ok(r.hlTrunk.includes(40), 'l\'uplink del homelab (floor) trasporta la VLAN della sua VM — stesso motore');
      assert.ok(r.hasEditor, 'il pannello device dell\'hypervisor mostra l\'editor "Macchine virtuali"');
      assert.ok(r.labComplete, 'il pannello del homelab (floor) è completo: nome+Rete&Accesso+piattaforma+editor VM');
      assert.ok(r.carries50, 'aggiungendo una VM su VLAN 50 il trunk dell\'uplink la trasporta');
    });

    await t.test('VM: assorbi un tile scoperto come VM dell\'host + chiude il cerchio col MAC', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          // host floor (homelab/mini-server) + un PC scoperto (tile sciolto) con identità di rete
          state.nodes.push({ id: 'lab',  type: 'homelab', name: 'NUC-01', x: 200, y: 120, ports: 1, mac: 'AA:BB:CC:00:00:01' });
          state.nodes.push({ id: 'pcvm', type: 'pc',      name: 'VM-Web', x: 60,  y: 60,  ports: 1, mac: 'AA:BB:CC:00:00:77', ip: '10.0.0.77' });
          state.nodes.push({ id: 'lab2', type: 'homelab', name: 'NUC-02', x: 400, y: 120, ports: 1, mac: 'AA:BB:CC:00:00:02' });
          state.nodes.push({ id: 'pc2',  type: 'pc',      name: 'PC2',    x: 80,  y: 200, ports: 1, mac: 'AA:BB:CC:00:00:88' });
          // NAS da tavolo: dal 2026-08-20 è un tipo che ospita VM → non è una VM.
          state.nodes.push({ id: 'nasd', type: 'nasdesktop', name: 'DS-01', x: 500, y: 200, ports: 1, mac: 'AA:BB:CC:00:00:99', ip: '10.0.0.99' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();

          const ok = absorbNodeAsVm('pcvm', 'lab');
          const lab = nodeById('lab');
          const vm = (lab.vms || [])[0] || {};
          // 78ª: l'identità di rete ereditata sta sulla PRIMA vNIC, non più in
          // campi piatti sulla VM.
          const nic0 = ((vm.nics || [])[0]) || {};
          const vmNameI = vm.name || '', vmIpI = nic0.ip || '', vmMacI = nic0.mac || '', vmId = vm.id;
          const tileGone = !nodeById('pcvm');

          // cerchio: il MAC della VM è "noto" nei deviceSigs → non più non-documentato;
          // e NON entra in doc.macs (audit di presenza) → una VM spenta non risulta "assente".
          const doc = _driftBuildDocSnapshot();
          const hex = s => String(s).toUpperCase().replace(/[^0-9A-F]/g, '');
          const vmKnown = (doc.deviceSigs || []).map(hex).includes('AABBCC000077');
          const inPresence = (doc.macs || []).some(m => hex(m.mac) === 'AABBCC000077');

          // guardie
          const guardHostInHost = absorbNodeAsVm('lab2', 'lab');  // un host non si assorbe in un host
          const guardSameNode  = absorbNodeAsVm('pc2', 'pc2');    // stesso nodo / bersaglio non-host
          const guardNasHost   = absorbNodeAsVm('nasd', 'lab');   // un NAS da tavolo ospita VM: non è una VM

          // scheda VM (5° scope del pannello): campo MAC presente nella
          // fisarmonica «Porte vNIC» + updateVmNic normalizza.
          // Dalla 77ª i campi NON stanno piu' nella lista dell'host ma nella scheda
          // dedicata, che si apre con openVmProps (data-act="vm-open" sulla riga).
          openVmProps('lab', vmId);
          const cardScope = (typeof selType !== 'undefined') ? selType : null;
          const _html = document.getElementById('props-panel').innerHTML || '';
          const panelHasMac = _html.includes('data-vm-field="mac"') && _html.includes('data-change="vm-nic"');
          updateVmNic('lab', vmId, 'nic1', 'mac', 'aabbcc009900');
          const macNorm = (nodeById('lab').vms[0].nics[0] || {}).mac;

          return { ok, vmName: vmNameI, vmIp: vmIpI, vmMac: vmMacI, tileGone, vmKnown, inPresence, guardHostInHost, guardSameNode, guardNasHost, panelHasMac, macNorm, cardScope };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore nel flusso assorbimento VM: ' + r.err);
      assert.ok(r.ok, 'absorbNodeAsVm ritorna true sul drop valido');
      assert.equal(r.vmName, 'VM-Web', 'la VM eredita il nome del tile');
      assert.equal(r.vmIp, '10.0.0.77', 'la VM eredita l\'IP del tile');
      assert.equal(r.vmMac, 'AA:BB:CC:00:00:77', 'la VM eredita il MAC del tile (normalizzato)');
      assert.ok(r.tileGone, 'il tile sciolto sparisce dal floor dopo l\'assorbimento');
      assert.ok(r.vmKnown, 'cerchio chiuso: il MAC della VM è nei deviceSigs del Drift → non più non-documentato');
      assert.ok(!r.inPresence, 'la VM NON entra nell\'audit di presenza (doc.macs): una VM spenta non risulta assente');
      assert.equal(r.guardHostInHost, false, 'guardia: un host non si assorbe dentro un host');
      assert.equal(r.guardSameNode, false, 'guardia: stesso nodo / bersaglio non-host rifiutato');
      assert.equal(r.guardNasHost, false, 'guardia: un NAS da tavolo ospita VM, quindi non si assorbe come VM');
      assert.equal(r.cardScope, 'vm', 'openVmProps porta il pannello nello scope \'vm\' (scheda della VM)');
      assert.ok(r.panelHasMac, 'la scheda VM mostra il campo MAC (data-vm-field="mac")');
      assert.equal(r.macNorm, 'AA:BB:CC:00:99:00', 'updateVm normalizza il MAC della VM');
    });

    await t.test('VM: una macchina, un posto — non si assorbe due volte lo stesso MAC o IP', async () => {
      // Il caso vero (progetto 24): ESKO-LIC-22 era VM di Sinology e fu assorbita anche su MacPro5,1; l'IPAM
      // accusava lo stesso IP su due apparati. Ora l'assorbimento rifiuta SENZA toccare niente e dice dove sta l'altra.
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab',  type: 'homelab', name: 'NUC-01', x: 200, y: 120, ports: 1, mac: 'AA:BB:CC:00:00:01',
            vms: [{ id: 'v1', name: 'UNL', nics: [{ id: 'nic1', ip: '192.168.1.234', mac: '50:23:5F:00:2B:00' }] }] });
          state.nodes.push({ id: 'lab2', type: 'homelab', name: 'NUC-02', x: 400, y: 120, ports: 1, mac: 'AA:BB:CC:00:00:02' });
          // stessa macchina: stesso MAC (scritto in un altro formato) e stesso IP
          state.nodes.push({ id: 'pcmac', type: 'pc', name: 'UNL',   x: 60,  y: 60,  ports: 1, mac: '50-23-5f-00-2b-00', ip: '192.168.1.234' });
          // cross-subnet: solo l'IP, nessun MAC
          state.nodes.push({ id: 'pcip',  type: 'pc', name: 'senzamac', x: 60, y: 160, ports: 1, ip: '192.168.1.234' });
          // un'ALTRA macchina che ha preso lo stesso IP: non è la stessa, quindi si può assorbire (e l'IPAM lo accuserà)
          state.nodes.push({ id: 'pcalt', type: 'pc', name: 'altra', x: 60, y: 260, ports: 1, ip: '192.168.1.234', mac: '00:AA:00:AA:00:99' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();

          const nToasts = () => document.querySelectorAll('.toast-msg').length;
          const t0 = nToasts();
          const byMac = absorbNodeAsVm('pcmac', 'lab2');
          const toastText = [...document.querySelectorAll('.toast-msg')].slice(t0).map(e => e.textContent).join(' | ');
          const afterMac = { tile: !!nodeById('pcmac'), vms2: (nodeById('lab2').vms || []).length };
          const byIp = absorbNodeAsVm('pcip', 'lab2');
          const afterIp = { tile: !!nodeById('pcip'), vms2: (nodeById('lab2').vms || []).length };
          const sameHost = absorbNodeAsVm('pcmac', 'lab');   // anche sullo STESSO host: sarebbe un doppione dentro l'host
          const alt = absorbNodeAsVm('pcalt', 'lab2');
          return { byMac, toastText, afterMac, byIp, afterIp, sameHost, alt, altVms: (nodeById('lab2').vms || []).length };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore: ' + r.err);
      assert.equal(r.byMac, false, 'lo stesso MAC (scritto in un altro formato) di una VM già documentata: rifiutato');
      assert.ok(r.afterMac.tile, 'il rifiuto NON tocca niente: il tile (col suo cavo) è ancora lì');
      assert.equal(r.afterMac.vms2, 0, 'e nessuna VM nata sul secondo host');
      assert.ok(/UNL/.test(r.toastText) && /NUC-01/.test(r.toastText), 'il perché dice quale VM e su quale host: ' + r.toastText);
      assert.equal(r.byIp, false, 'lo stesso IP senza MAC (cross-subnet) di una VM già documentata: rifiutato');
      assert.ok(r.afterIp.tile && r.afterIp.vms2 === 0, 'anche qui niente è cambiato');
      assert.equal(r.sameHost, false, 'nemmeno sullo stesso host che già la ospita');
      assert.equal(r.alt, true, 'un\'ALTRA macchina (MAC diverso) con lo stesso IP si assorbe: non è la stessa, e il conflitto vero resta all\'IPAM');
      assert.equal(r.altVms, 1);
    });

    await t.test('VM: rilascio DENTRO la zona di una macchina GIÀ documentata → rifiutato, il tile TORNA dov\'era (gesto reale)', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab',  type: 'homelab', name: 'NUC-01', x: 140, y: 140, ports: 1, mac: 'AA:BB:CC:00:00:01' });
          state.nodes.push({ id: 'lab2', type: 'homelab', name: 'NUC-02', x: 400, y: 140, ports: 1, mac: 'AA:BB:CC:00:00:02',
            vms: [{ id: 'v1', name: 'ESKO-LIC-22', nics: [{ id: 'nic1', ip: '192.168.1.192', mac: '02:11:32:2D:28:2B' }] }] });
          state.nodes.push({ id: 'pcdup', type: 'pc', name: 'ESKO-LIC-22', x: 60, y: 60, ports: 1, mac: '02:11:32:2D:28:2B', ip: '192.168.1.192' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          _renderAllNow();
          if (typeof switchRightTab === 'function') switchRightTab('props');
          if (typeof setPropsSectionState === 'function') { setPropsSectionState('device-homelab', true); setPropsSectionState('hv-vms', true); }
          selType = 'node'; selId = 'lab'; renderProps();
          const dz = document.querySelector('[data-vm-dropzone][data-host-id="lab"]');
          const pcEl = document.querySelector('[data-id="pcdup"]');
          const pcR = pcEl.getBoundingClientRect(), dzR = dz.getBoundingClientRect();
          const px = pcR.left + pcR.width / 2, py = pcR.top + pcR.height / 2;
          const dx = dzR.left + dzR.width / 2, dy = dzR.top + dzR.height / 2;
          const ox = nodeById('pcdup').x, oy = nodeById('pcdup').y;
          const t0 = document.querySelectorAll('.toast-msg').length;
          pcEl.dispatchEvent(new PointerEvent('pointerdown', { clientX: px, clientY: py, button: 0, bubbles: true }));
          window.dispatchEvent(new PointerEvent('pointermove', { clientX: dx, clientY: dy, button: 0, bubbles: true }));
          window.dispatchEvent(new PointerEvent('pointerup', { clientX: dx, clientY: dy, button: 0, bubbles: true }));
          const pc = nodeById('pcdup');
          const toast = [...document.querySelectorAll('.toast-msg')].slice(t0).map(e => e.textContent).join(' | ');
          return { vmCount: (nodeById('lab').vms || []).length, vmCount2: (nodeById('lab2').vms || []).length,
            tilePresent: !!pc, x: pc ? pc.x : null, y: pc ? pc.y : null, ox, oy, toast };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore: ' + r.err);
      assert.equal(r.vmCount, 0, 'nessuna VM nata sull\'host su cui hai rilasciato');
      assert.equal(r.vmCount2, 1, 'e quella che c\'era resta dov\'era');
      assert.ok(r.tilePresent, 'il tile resta in vita (col suo cavo)');
      assert.equal(r.x, r.ox, 'il tile TORNA alla X di partenza (non resta perso sotto il pannello)');
      assert.equal(r.y, r.oy, 'il tile TORNA alla Y di partenza');
      assert.ok(/ESKO-LIC-22/.test(r.toast) && /NUC-02/.test(r.toast), 'il toast dice dove sta già: ' + r.toast);
    });

    await t.test('Scopri: un apparato già documentato come VM è «Già presente» e l\'import NON crea un tile', async () => {
      // Il caso vero (progetto 24): UNL era una VM di MacPro5,1, Scopri la riproponeva come «Nuovo»,
      // l'import creava `pc14` con lo stesso IP e lo stesso MAC, e l'IPAM accusava il doppione.
      const r = await page.evaluate(async () => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab', type: 'homelab', name: 'MacPro5,1', x: 200, y: 120, ports: 1, mac: 'E8:06:88:CB:DC:AA', ip: '192.168.1.150',
            vms: [{ id: 'v1', name: 'UNL', nics: [{ id: 'nic1', ip: '192.168.1.234', mac: '50:23:5F:00:2B:00' }] }] });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          openDiscovery();
          window._discResults = [
            { ip: '192.168.1.234', mac: '50:23:5f:00:2b:00', hostname: 'UNL', alive: true, deviceClass: 'pc', vendor: '', sources: [{ id: 'arp', label: 'ARP' }], confidence: { score: 80, level: 'high' } },
            { ip: '192.168.1.99',  mac: 'EC:71:DB:11:22:33', hostname: 'nuovo-pc', alive: true, deviceClass: 'pc', vendor: '', sources: [{ id: 'arp', label: 'ARP' }], confidence: { score: 80, level: 'high' } },
          ];
          _discRenderTable();
          const recs = [...document.querySelectorAll('#disc-tbody tr.disc-r')].map(tr => {
            const det = [...document.querySelectorAll('#disc-tbody tr.disc-det-row')].find(d => d.dataset.for === tr.dataset.key);
            const b = tr.querySelector('.disc-badge[class*="rec-"]') || (det && det.querySelector('.disc-badge[class*="rec-"]'));
            return { cls: b ? b.className : '', tip: b ? (b.getAttribute('data-tip') || '') : '' };
          });
          document.querySelectorAll('#disc-tbody .disc-chk').forEach(c => { c.checked = true; });
          const t0 = document.querySelectorAll('.toast-msg').length;
          const before = state.nodes.length;
          await importDiscovered();
          const toast = [...document.querySelectorAll('.toast-msg')].slice(t0).map(e => e.textContent).join(' | ');
          return { recs, before, after: state.nodes.length, ipOwners: state.nodes.filter(n => n.ip === '192.168.1.234').length,
            newOne: state.nodes.filter(n => n.ip === '192.168.1.99').length, toast };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore: ' + r.err);
      assert.equal(r.recs.length, 2);
      assert.ok(r.recs[0].cls.includes('rec-same'), 'la VM già documentata NON è «Nuovo»: ' + r.recs[0].cls);
      assert.ok(/UNL/.test(r.recs[0].tip) && /MacPro5,1/.test(r.recs[0].tip), 'il tooltip dice quale VM e su quale host: ' + r.recs[0].tip);
      assert.ok(r.recs[1].cls.includes('rec-new'), 'un apparato che non c\'è resta «Nuovo»');
      assert.equal(r.ipOwners, 0, 'NESSUN tile con l\'IP della VM: l\'IP sta solo sulla VM');
      assert.equal(r.newOne, 1, 'l\'apparato davvero nuovo viene importato');
      assert.equal(r.after, r.before + 1, 'un solo nodo in più: quello nuovo');
      assert.ok(/VM/.test(r.toast), 'l\'esito lo dice: ' + r.toast);
    });

    await t.test('VM: rilascio DENTRO la drop-zone → import (gesto reale)', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab',  type: 'homelab', name: 'NUC-01', x: 140, y: 140, ports: 1, mac: 'AA:BB:CC:00:00:01' });
          state.nodes.push({ id: 'pcvm', type: 'pc',      name: 'VM-App', x: 60,  y: 60,  ports: 1, mac: 'AA:BB:CC:00:00:55', ip: '10.0.0.55' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          _renderAllNow();   // sincrono (renderAll è rAF-coalescato → il tile non sarebbe ancora nel DOM)
          // host selezionato + tab Proprietà + sezioni aperte → la drop-zone è nel pannello, misurabile
          if (typeof switchRightTab === 'function') switchRightTab('props');
          if (typeof setPropsSectionState === 'function') { setPropsSectionState('device-homelab', true); setPropsSectionState('hv-vms', true); }
          selType = 'node'; selId = 'lab'; renderProps();
          const dz = document.querySelector('[data-vm-dropzone][data-host-id="lab"]');
          const dzPresent = !!dz;
          const dzText = dz ? (dz.textContent || '').trim() : '';
          const pcEl = document.querySelector('[data-id="pcvm"]');
          const pcR = pcEl.getBoundingClientRect(), dzR = dz.getBoundingClientRect();
          const px = pcR.left + pcR.width / 2, py = pcR.top + pcR.height / 2;
          const dx = dzR.left + dzR.width / 2, dy = dzR.top + dzR.height / 2;
          // gesto reale: down sul PC → move (oltre soglia) sulla zona → up DENTRO la zona
          pcEl.dispatchEvent(new PointerEvent('pointerdown', { clientX: px, clientY: py, button: 0, bubbles: true }));
          window.dispatchEvent(new PointerEvent('pointermove', { clientX: dx, clientY: dy, button: 0, bubbles: true }));
          const dzActiveMidDrag = dz.classList.contains('active');
          const ghost = document.querySelector('.vm-drag-ghost');
          const ghostShown = !!ghost && ghost.style.display !== 'none' && (ghost.textContent || '').indexOf('VM-App') >= 0;
          window.dispatchEvent(new PointerEvent('pointerup', { clientX: dx, clientY: dy, button: 0, bubbles: true }));
          const lab = nodeById('lab'); const vm = (lab.vms || [])[0] || {};
          const nic0 = ((vm.nics || [])[0]) || {};   // 78ª: identità sulla prima vNIC
          return { dzPresent, dzText, dzW: Math.round(dzR.width), dzActiveMidDrag, ghostShown,
            vmCount: (lab.vms || []).length, vmName: vm.name || '', vmMac: nic0.mac || '', vmIp: nic0.ip || '', tileGone: !nodeById('pcvm') };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore nel gesto import VM: ' + r.err);
      assert.ok(r.dzPresent, 'il pannello host mostra la drop-zone (data-vm-dropzone) sotto "+ Aggiungi VM"');
      assert.ok(/trascina|drag/i.test(r.dzText), 'la drop-zone indica "trascina qui per importare"');
      assert.ok(r.dzW > 0, 'la drop-zone è visibile/misurabile (sezione aperta)');
      assert.ok(r.dzActiveMidDrag, 'la drop-zone si illumina (.active) col tile sopra durante il drag');
      assert.ok(r.ghostShown, 'mentre trascini sul pannello compare il fantasma col nome del device (non "sparisce sotto" il pannello)');
      assert.equal(r.vmCount, 1, 'il rilascio DENTRO la zona crea una VM sull\'host');
      assert.equal(r.vmName, 'VM-App', 'la VM importata eredita il nome del tile');
      assert.equal(r.vmMac, 'AA:BB:CC:00:00:55', 'la VM importata eredita il MAC del tile');
      assert.equal(r.vmIp, '10.0.0.55', 'la VM importata eredita l\'IP del tile');
      assert.ok(r.tileGone, 'il tile sparisce dal floor dopo l\'import');
    });

    await t.test('VM: rilascio sul PANNELLO ma FUORI dalla zona → NESSUN import e il device TORNA alla posizione di partenza', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab',  type: 'homelab', name: 'NUC-01', x: 140, y: 140, ports: 1, mac: 'AA:BB:CC:00:00:01' });
          state.nodes.push({ id: 'pcvm', type: 'pc',      name: 'VM-App', x: 60,  y: 60,  ports: 1, mac: 'AA:BB:CC:00:00:55', ip: '10.0.0.55' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          _renderAllNow();
          if (typeof switchRightTab === 'function') switchRightTab('props');
          if (typeof setPropsSectionState === 'function') { setPropsSectionState('device-homelab', true); setPropsSectionState('hv-vms', true); }
          selType = 'node'; selId = 'lab'; renderProps();
          const dz = document.querySelector('[data-vm-dropzone][data-host-id="lab"]');
          const pcEl = document.querySelector('[data-id="pcvm"]');
          const pcR = pcEl.getBoundingClientRect(), dzR = dz.getBoundingClientRect();
          const px = pcR.left + pcR.width / 2, py = pcR.top + pcR.height / 2;
          const dx = dzR.left + dzR.width / 2, dy = dzR.top + dzR.height / 2;
          const ox = nodeById('pcvm').x, oy = nodeById('pcvm').y;   // posizione di partenza (60,60)
          const mx = dzR.left + dzR.width / 2, my = dzR.top - 40;   // sul pannello, SOPRA la zona (non è la zona)
          pcEl.dispatchEvent(new PointerEvent('pointerdown', { clientX: px, clientY: py, button: 0, bubbles: true }));
          // 1) passa SOPRA la drop-zone → la "arma" (stato _vmDropHost = 'lab', poi stale)
          window.dispatchEvent(new PointerEvent('pointermove', { clientX: dx, clientY: dy, button: 0, bubbles: true }));
          const wasActiveOverZone = dz.classList.contains('active');
          // 2) RILASCIA sul pannello, fuori dalla zona, SENZA un move intermedio → lo stato
          //    "ultimo move" resta sulla zona (stale): il vecchio codice avrebbe assorbito.
          window.dispatchEvent(new PointerEvent('pointerup', { clientX: mx, clientY: my, button: 0, bubbles: true }));
          const elAt = document.elementFromPoint(mx, my);
          const relOnPanel = !!(elAt && elAt.closest && elAt.closest('#rack-view'));
          const relIsDz = !!(elAt && elAt.closest && elAt.closest('[data-vm-dropzone]'));
          const lab = nodeById('lab'); const pc = nodeById('pcvm');
          return { wasActiveOverZone, relOnPanel, relIsDz, vmCount: (lab.vms || []).length,
            tilePresent: !!pc, x: pc ? pc.x : null, y: pc ? pc.y : null, ox, oy };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore: ' + r.err);
      assert.ok(r.wasActiveOverZone, 'setup: passando sopra la zona questa si arma (stato "ultimo move" sulla zona, poi stale)');
      assert.ok(r.relOnPanel, 'sanity: il rilascio è sul pannello (#rack-view)');
      assert.ok(!r.relIsDz, 'sanity: il rilascio NON è sulla drop-zone');
      assert.equal(r.vmCount, 0, 'NESSUN import (rilasciato fuori dalla zona, anche se l\'ultimo move era sopra)');
      assert.ok(r.tilePresent, 'il device resta in vita');
      assert.equal(r.x, r.ox, 'il device TORNA alla X di partenza (area sbagliata → niente tile perso sotto il pannello)');
      assert.equal(r.y, r.oy, 'il device TORNA alla Y di partenza');
    });

    await t.test('VM: rilascio sulla PLANIMETRIA (altrove) → riposiziona, NON torna indietro', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'pcx', type: 'pc', name: 'PC-Move', x: 80, y: 80, ports: 1, mac: 'AA:BB:CC:00:00:88', ip: '10.0.0.88' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          _renderAllNow();
          const pcEl = document.querySelector('[data-id="pcx"]');
          const pcR = pcEl.getBoundingClientRect();
          const px = pcR.left + pcR.width / 2, py = pcR.top + pcR.height / 2;
          const ox = nodeById('pcx').x, oy = nodeById('pcx').y;
          const fpR = document.getElementById('floorplan').getBoundingClientRect();
          const fx = fpR.left + fpR.width * 0.5, fy = fpR.top + fpR.height * 0.5;   // centro planimetria
          pcEl.dispatchEvent(new PointerEvent('pointerdown', { clientX: px, clientY: py, button: 0, bubbles: true }));
          window.dispatchEvent(new PointerEvent('pointermove', { clientX: fx, clientY: fy, button: 0, bubbles: true }));
          window.dispatchEvent(new PointerEvent('pointerup', { clientX: fx, clientY: fy, button: 0, bubbles: true }));
          const elAt = document.elementFromPoint(fx, fy);
          const relOnFloor = !!(elAt && elAt.closest && elAt.closest('#floorplan'));
          const pc = nodeById('pcx');
          return { relOnFloor, moved: !!(pc && (pc.x !== ox || pc.y !== oy)), present: !!pc };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore: ' + r.err);
      assert.ok(r.relOnFloor, 'sanity: il rilascio è sulla planimetria (#floorplan)');
      assert.ok(r.moved, 'il device si è RIPOSIZIONATO sul floor (un normale spostamento NON viene annullato)');
      assert.ok(r.present, 'il device resta in vita');
    });

    await t.test('UX uniforme floor=rack: single-click seleziona ma NON apre le proprietà (il pannello host regge)', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab',  type: 'homelab', name: 'NUC-01', x: 600, y: 350, ports: 1, mac: 'AA:BB:CC:00:00:01' });
          state.nodes.push({ id: 'pcvm', type: 'pc',      name: 'VM-Web', x: 360, y: 320, ports: 1, mac: 'AA:BB:CC:00:00:55', ip: '10.0.0.55' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          _renderAllNow();
          // host aperto (intent esplicito) → drop-zone nel pannello
          if (typeof switchRightTab === 'function') switchRightTab('props');
          if (typeof setPropsSectionState === 'function') { setPropsSectionState('device-homelab', true); setPropsSectionState('hv-vms', true); }
          window._propsExplicit = true; selType = 'node'; selId = 'lab'; renderProps();
          const hostShown = !!document.querySelector('[data-vm-dropzone][data-host-id="lab"]');

          // SINGLE click reale sul PC (down+up stesso punto, niente drag) = lo scenario del bug
          const el = document.querySelector('[data-id="pcvm"]');
          const rc = el.getBoundingClientRect();
          const x = rc.left + rc.width / 2, y = rc.top + rc.height / 2;
          el.dispatchEvent(new PointerEvent('pointerdown', { clientX: x, clientY: y, button: 0, bubbles: true }));
          window.dispatchEvent(new PointerEvent('pointerup', { clientX: x, clientY: y, button: 0, bubbles: true }));
          const afterSelId = (typeof selId !== 'undefined') ? selId : null;
          const stillHostPanel = !!document.querySelector('[data-vm-dropzone][data-host-id="lab"]');
          const explicit = !!window._propsExplicit;

          // intent esplicito (= ciò che fa il DOPPIO click) → le proprietà del PC SI aprono
          window._propsExplicit = true; selType = 'node'; selId = 'pcvm'; renderProps();
          const dblOpens = (document.getElementById('props-panel').innerHTML || '').includes('VM-Web');
          return { hostShown, afterSelId, stillHostPanel, explicit, dblOpens };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore: ' + r.err);
      assert.ok(r.hostShown, 'setup: il pannello mostra l\'host con la drop-zone');
      assert.equal(r.afterSelId, 'pcvm', 'il single-click SELEZIONA il PC');
      assert.ok(r.stillHostPanel, 'il single-click NON switcha: il pannello resta sull\'host (drop-zone presente) → il drag-import regge anche dopo aver toccato il PC');
      assert.ok(!r.explicit, 'single-click floor → _propsExplicit=false (solo selezione, come il rack)');
      assert.ok(r.dblOpens, 'con intent esplicito (= doppio click) le proprietà del device floor si aprono (VM-Web)');
    });

    await t.test('Scheda VM: le sei sezioni sono riquadri, e ognuna riassume che cosa contiene', async () => {
      // Il pannello dell'host ha in testata le frecce che aprono/chiudono tutte le sezioni in un colpo, e ogni
      // sezione chiusa riassume a destra cosa contiene. La scheda VM aveva solo sezioni sempre aperte, che non
      // ricordavano nemmeno lo stato: chiusa una sezione, al primo campo scritto si riapriva da sola.
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab', type: 'homelab', name: 'MacPro5,1', x: 200, y: 120, ports: 1, mac: 'AA:BB:CC:00:00:01', vms: [
            { id: 'v1', name: 'UNL', role: 'Lab EVE', guestOs: 'linux', vcpu: 4, ramGb: 16, diskGb: 200, hostname: 'unl.lab',
              owner: 'Mario Rossi', criticality: 'high',
              nics: [{ id: 'nic1', ip: '192.168.1.234', mac: '50:23:5F:00:2B:00' }],
              snmpSeen: { at: new Date().toISOString(), sysName: 'unl' } },
            { id: 'v2' },
            { id: 'v3', name: 'x', role: '<img src=x onerror="window.__vmx=1">', hostname: '<b>h</b>' },
            { id: 'v4', name: 'mai letta', nics: [{ id: 'nic1', ip: '10.0.0.4' }] },
            { id: 'v5', name: 'in errore', nics: [{ id: 'nic1', ip: '10.0.0.5' }], snmpError: 'timeout' },
          ] });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          const prev = () => [...document.querySelectorAll('#props-panel details.props-collapsible')].map(d => {
            const p = d.querySelector(':scope > summary .props-collapsible-preview');
            return { sec: d.getAttribute('data-section'), toggle: d.getAttribute('data-toggle'), open: d.open,
              text: p ? p.textContent.replace(/\s+/g, ' ').trim() : null, muted: !!(p && p.classList.contains('muted')),
              shown: p ? getComputedStyle(p).display !== 'none' : false, imgInside: !!(p && p.querySelector('img')) };
          });

          // La scheda «Proprieta'» deve essere quella ATTIVA: con un altro pannello davanti, #props-panel e' nascosto e
          // getBoundingClientRect() da' tutto zero — e la prova sui pulsanti «fuori dal bordo» passava senza misurare niente.
          if (typeof switchRightTab === 'function') switchRightTab('props');
          openVmProps('lab', 'v1');
          const head = document.querySelector('#props-panel .props-selected-title');
          const stillChip = !!(head && head.querySelector('.vm-mode [data-act="vm-state-mode"]')), stillBack = !!(head && head.querySelector('[data-act="vm-back"]'));
          const tiles = [...document.querySelectorAll('#props-panel .ptile')].map(b => b.dataset.area);
          const closed = prev();
          // si apre un riquadro, si scrive un campo (che ridisegna la scheda): si resta lì
          document.querySelector('#props-panel .ptile[data-area="vm-identity"]').click();
          updateVm('lab', 'v1', 'role', 'Router lab');
          const afterEdit = prev();
          const stayed = [...document.querySelectorAll('#props-panel .ptile-area')].filter(x => !x.hidden).map(x => x.dataset.area);

          // VM vuota: ogni riassunto è «vuoto», spento, e dice di non avere un indirizzo dove serve
          openVmProps('lab', 'v2');
          const empty = prev();

          // i dati dell'utente nel riassunto sono testo, non markup
          openVmProps('lab', 'v3');
          const hostile = prev();
          const hostileFired = window.__vmx === 1;

          // l'esito SNMP del riassunto è quello MISURATO: mai letta = solo il driver, errore = errore
          openVmProps('lab', 'v4'); const neverRead = prev();
          openVmProps('lab', 'v5'); const failed = prev();
          // l'intestazione non esce dal bordo: nessun elemento oltre il suo lato destro (a capo, non tagliato)
          const hd = document.querySelector('#props-panel .props-selected-title'); const hr = hd.getBoundingClientRect();
          const outside = [...hd.querySelectorAll('*')].filter(e => e.getBoundingClientRect().right > hr.right + 0.5).length;
          const headVisible = hr.width > 0 && hr.height > 0;
          // ... e anche con un pannello PIU' STRETTO del contenuto delle azioni (~234px): prima il ritorno all'host usciva
          // dal bordo di ~6px (min-width:max-content pretendeva piu' spazio di quello che c'era).
          const pn = document.getElementById('props-panel'); pn.style.width = '229px'; pn.style.boxSizing = 'border-box';
          const hd2 = document.querySelector('#props-panel .props-selected-title'); const hr2 = hd2.getBoundingClientRect();
          const outsideNarrow = [...hd2.querySelectorAll('button')].filter(b => b.getBoundingClientRect().right > hr2.right + 0.5).map(b => b.getAttribute('data-act'));
          const narrowW = hr2.width;
          pn.style.width = '';
          return { ok: true, tiles, stayed, stillChip, stillBack, closed, afterEdit, empty, hostile, hostileFired, neverRead, failed, outside, headVisible, outsideNarrow, narrowW };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore: ' + r.err);
      assert.ok(r.stillChip && r.stillBack, 'l\'interruttore dello stato e il ritorno all\'host restano dov\'erano');
      assert.deepEqual(r.tiles, ['vm-identity', 'vm-resources', 'vm-network', 'vm-nics', 'vm-integration', 'vm-handover'], 'un riquadro per sezione');
      const by = (list, sec) => (list.find(x => x.sec === sec) || {}).text || '';
      assert.match(by(r.closed, 'vm-identity'), /Lab EVE/, 'Identità: il ruolo');
      assert.match(by(r.closed, 'vm-identity'), /Linux/, 'Identità: il sistema operativo, col nome dell\'elenco');
      assert.match(by(r.closed, 'vm-resources'), /4 vCPU.*16 GB RAM.*200 GB/, 'Risorse: solo ciò che è dichiarato');
      assert.match(by(r.closed, 'vm-network'), /unl\.lab/, 'Rete: l\'hostname');
      assert.match(by(r.closed, 'vm-nics'), /192\.168\.1\.234.*50:23:5F:00:2B:00/i, 'vNIC: indirizzo e MAC della scheda');
      assert.match(by(r.closed, 'vm-integration'), /SNMPv2c.*OK/, 'Integrazione: il driver e l\'esito, come nel pannello host');
      assert.match(by(r.closed, 'vm-handover'), /Mario Rossi.*(Alta|High)/, 'Consegna: il responsabile e la criticità');
      assert.deepEqual(r.stayed, ['vm-identity'], 'scrivere un campo NON riporta al riepilogo: si resta nel riquadro');
      assert.match(by(r.afterEdit, 'vm-identity'), /Router lab/, 'e il riassunto segue il valore appena scritto');
      assert.equal(r.empty.filter(x => x.muted).length, 6, 'una VM vuota: tutti e sei i riassunti sono spenti (in corsivo), mai un valore inventato');
      assert.match(by(r.empty, 'vm-integration'), /indirizzo|address/i, 'e senza indirizzo l\'integrazione lo dice');
      assert.ok(!r.hostile.some(x => x.imgInside) && !r.hostileFired, 'un ruolo con markup resta testo nel riassunto: nessun elemento, nessun codice eseguito');
      assert.match(by(r.hostile, 'vm-identity'), /<img/, 'si legge com\'è stato scritto');
      assert.equal(by(r.neverRead, 'vm-integration'), 'SNMPv2c', 'mai letta: solo il driver, niente «OK» che nessuno ha misurato');
      assert.match(by(r.failed, 'vm-integration'), /SNMPv2c.*(errore|error)/i, 'una lettura fallita si vede nel riassunto, come nel pannello host');
      assert.ok(r.headVisible, 'la testata e\' MISURABILE (la scheda Proprieta\' e\' quella attiva): senza, la prova che segue non misurerebbe niente');
      assert.equal(r.outside, 0, 'l\'intestazione non spinge nessun pulsante fuori dal bordo del pannello');
      assert.ok(r.narrowW > 0 && r.narrowW < 235, 'setup: il pannello e\' stato stretto sotto il contenuto delle azioni (' + r.narrowW + 'px)');
      assert.deepEqual(r.outsideNarrow, [], 'a pannello stretto i pulsanti vanno a capo, non escono dal bordo: ' + r.outsideNarrow.join(','));
    });

    await t.test('Scheda VM: una VM appena aggiunta parte dal riepilogo, e disegnare la scheda non scrive in localStorage', async () => {
      // Lo stato aperto/chiuso era CONDIVISO da tutte le VM (una VM nuova si apriva col Nome nascosto) e ogni disegno della scheda scriveva sei
      // volte in localStorage. A riquadri la vista non si salva: ogni VM parte dal riepilogo, e il Nome è a un clic.
      await ripartiDa([{ id: 'lab', type: 'homelab', name: 'NUC-01', x: 400, y: 150, ports: 1 }]);
      const r = await page.evaluate(async () => {
        if (typeof switchRightTab === 'function') switchRightTab('props');
        const orig = Storage.prototype.setItem, calls = [];
        Storage.prototype.setItem = function (k, v) { if (k === 'infranet.props.sections.v1') calls.push(v); return orig.apply(this, arguments); };
        let tiles, aperte, nomeVisibile;
        try {
          addVm('lab');
          document.querySelector('#props-panel .ptile[data-area="vm-identity"]').click();
          const id2 = addVm('lab');                                                      // una VM NUOVA
          tiles = [...document.querySelectorAll('#props-panel .ptile')].map((b) => b.dataset.area);
          aperte = [...document.querySelectorAll('#props-panel .ptile-area')].filter((x) => !x.hidden);
          document.querySelector('#props-panel .ptile[data-area="vm-identity"]').click();
          const nome = document.querySelector('#props-panel [data-vm-field="name"]');
          nomeVisibile = !!(nome && nome.getBoundingClientRect().height > 0);
          renderProps(); updateVm('lab', id2, 'name', 'nuova');
          await new Promise((res) => setTimeout(res, 150));
        } finally { Storage.prototype.setItem = orig; }
        return { tiles: tiles.length, aperte: aperte.length, nomeVisibile, scritture: calls.length };
      });
      assert.equal(r.scritture, 0, 'aprire, disegnare e scrivere non scrive preferenze in localStorage');
      assert.equal(r.tiles, 6);
      assert.equal(r.aperte, 0, 'una VM nuova parte dal riepilogo');
      assert.ok(r.nomeVisibile, 'e il campo Nome è a un clic');
    });

    await t.test('Pannelli Proprietà: le frecce «espandi/comprimi» sono UN costruttore (type e aria-label ovunque), e il riassunto della scheda VM dice le cose giuste', async () => {
      // Le frecce erano quattro copie della stessa stringa (progetto, cavo, apparato, scheda VM) e solo l'ultima aveva
      // type="button" e aria-label. E nel riassunto della scheda VM il protocollo di gestione usciva come id in maiuscolo
      // («WINBOX»), e l'indirizzo delle vNIC era quello della prima scheda che avesse QUALCOSA (un MAC sulla prima e l'IP
      // sulla seconda: nessun indirizzo), invece del primo IPv4 di qualunque scheda (vmPrimaryIp).
      await ripartiDa([
        { id: 'lab', type: 'homelab', name: 'NUC-01', x: 400, y: 150, ports: 1, vms: [
          { id: 'v1', name: 'wb', mgmtProto: 'winbox', nics: [{ id: 'nic1', mac: 'AA:BB:CC:00:00:01' }, { id: 'nic2', ip: '10.0.0.9' }] }] },
        { id: 'pcA', type: 'pc', name: 'A', x: 100, y: 100, ports: 1 }, { id: 'pcB', type: 'pc', name: 'B', x: 100, y: 250, ports: 1 }],
        [{ id: 'l1', src: 'pcA-1', dst: 'pcB-1' }]);
      const r = await page.evaluate(() => {
        switchRightTab('props');
        const leggi = () => [...document.querySelectorAll('#props-panel .props-toggles .props-toggle-btn[data-act^="props-"]')].map((b) => ({ act: b.getAttribute('data-act'), type: b.getAttribute('type'), label: b.getAttribute('aria-label'), tip: b.getAttribute('data-tip') }));
        const frecce = {};
        selId = null; selType = null; renderProps(); frecce.progetto = leggi();
        selType = 'node'; selId = 'lab'; renderProps(); frecce.apparato = leggi();
        selType = 'link'; selId = 'l1'; renderProps(); frecce.cavo = leggi();
        openVmProps('lab', 'v1'); frecce.vm = leggi();
        document.querySelector('#props-panel [data-act="props-collapse-all"]').click();
        const text = (sec) => { const p = document.querySelector('#props-panel details[data-section="' + sec + '"] > summary .props-collapsible-preview'); return p ? p.textContent.replace(/\s+/g, ' ').trim() : null; };
        const riassunti = { rete: text('vm-network'), nics: text('vm-nics') };
        document.querySelector('#props-panel [data-act="props-expand-all"]').click();   // non si lascia lo stato chiuso agli altri test
        return { frecce, riassunti };
      });
      for (const [pannello, bottoni] of Object.entries(r.frecce)) {
        const attese = pannello === 'vm' ? 2 : 3;
        assert.equal(bottoni.length, attese, pannello + ': ' + attese + ' bottoni (espandi, comprimi' + (attese === 3 ? ', ripristina' : '') + '): ' + JSON.stringify(bottoni.map((b) => b.act)));
        assert.ok(bottoni.every((b) => b.type === 'button' && b.label && b.label === b.tip), pannello + ': type="button" e aria-label uguale al suggerimento: ' + JSON.stringify(bottoni));
      }
      assert.match(r.riassunti.rete, /WinBox/, 'il protocollo di gestione ha l\'etichetta della lista, non l\'id in maiuscolo: ' + r.riassunti.rete);
      assert.doesNotMatch(r.riassunti.rete, /WINBOX/);
      assert.match(r.riassunti.nics, /10\.0\.0\.9/, 'il riassunto delle vNIC mostra l\'IP anche se sta sulla seconda scheda (vmPrimaryIp): ' + r.riassunti.nics);
    });

    await t.test('Annulla / Ripeti non serializzano il progetto se dopo l\'ultimo punto non è successo niente', async () => {
      // A ogni pressione di Ctrl+Z (e Ctrl+Y) si fotografava il progetto per il confronto: circa il doppio della 2.11.17, e una
      // foto è TUTTO il progetto. Ora si fotografa solo se qualcosa è in sospeso (pushHistory o markDirty dopo l'ultimo punto).
      await ripartiDa([{ id: 'lab', type: 'homelab', name: 'NUC-01', x: 400, y: 150, ports: 1 }]);
      const conta = () => page.evaluate(() => { const n = window.__stringifyState; window.__stringifyState = 0; return n; });
      await page.evaluate(() => {
        window.__stringifyState = 0;
        const orig = JSON.stringify;
        JSON.stringify = function (v) { if (v && typeof v === 'object' && Array.isArray(v.nodes) && Array.isArray(v.racks)) window.__stringifyState++; return orig.apply(this, arguments); };
        window.__origStringify = orig;
        addVm('lab'); addVm('lab');                      // due operazioni: due punti
      });
      let u1, u2, r1, r2;
      try {
        await conta();                                    // si azzera: qui contano solo annulla e ripeti
        await tasto('Control+z'); u1 = await conta();     // c'è qualcosa in sospeso (l'operazione): UNA foto
        await tasto('Control+z'); u2 = await conta();     // niente in sospeso: nessuna foto
        await tasto('Control+Shift+Z'); r1 = await conta();
        await tasto('Control+Shift+Z'); r2 = await conta();
      } finally {
        await page.evaluate(() => { JSON.stringify = window.__origStringify; });
      }
      assert.equal(u1, 1, 'il primo Ctrl+Z dopo un\'operazione fotografa UNA volta (per confrontare): ' + u1);
      assert.equal(u2, 0, 'il Ctrl+Z di fila, senza niente in sospeso, non serializza il progetto: ' + u2);
      assert.equal(r1, 0, 'Ctrl+Maiusc+Z nemmeno: ' + r1);
      assert.equal(r2, 0, 'e il successivo: ' + r2);
      // e il confronto resta giusto: una modifica in sospeso (markDirty) torna a fotografare e si annulla
      await page.evaluate(() => { nodeById('lab').name = 'MODIFICATO'; markDirty(); });
      await tasto('Control+z');
      assert.equal(await page.evaluate(() => nodeById('lab').name), 'NUC-01', 'la modifica non registrata si annulla (il confronto vero decide)');
    });

    await t.test('Pannello Proprietà: i tooltip della riga del titolo si aprono SOTTO e restano dentro il pannello (non tagliati dal bordo alto)', async () => {
      // La riga del titolo sta in cima al pannello, che taglia cio' che esce dal suo bordo: il tooltip di default si apre
      // sopra l'elemento, quindi veniva tagliato a meta' (interruttore dello stato e icona della scheda VM, ritorno
      // all'host, frecce). Si misura la posizione VERA dell'::after (offset calcolati + translate), non la si assume.
      await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'hvt', type: 'server', name: 'HV-T', x: 100, y: 100, ports: 1, vms: [{ id: 'v1', name: 'UNL', state: 'stopped' }] });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        if (typeof switchRightTab === 'function') switchRightTab('props');
        openVmProps('hvt', 'v1');
      });
      const misure = [];
      for (const sel of ['.vm-mode-btn[data-mode="off"]', '.vm-state-ico', '[data-act="vm-back"]']) {
        await page.hover('#props-panel ' + sel);
        await page.waitForTimeout(800);   // ritardo di 0,3 s + transizione di 0,15 s
        misure.push(await page.evaluate((sel) => {
          const el = document.querySelector('#props-panel ' + sel), panel = document.getElementById('props-panel');
          const a = getComputedStyle(el, '::after'), r = el.getBoundingClientRect(), p = panel.getBoundingClientRect();
          const w = parseFloat(a.width), h = parseFloat(a.height);
          const tr = a.transform === 'none' ? new DOMMatrix() : new DOMMatrix(a.transform);
          const left0 = parseFloat(a.left);
          const left = (Number.isFinite(left0) ? r.left + left0 : r.right - parseFloat(a.right) - w) + tr.m41;
          const top = r.top + parseFloat(a.top) + tr.m42;
          return { sel, testo: a.content, left, right: left + w, top, bottom: top + h, pannello: { left: p.left, right: p.right, top: p.top, bottom: p.bottom }, elTop: r.top, elBottom: r.bottom };
        }, sel));
      }
      for (const m of misure) {
        assert.ok(m.testo && m.testo !== 'none' && m.testo !== 'normal', m.sel + ': ha un tooltip');
        assert.ok(m.top >= m.elBottom - 1, m.sel + ': si apre SOTTO l\'elemento (top ' + m.top.toFixed(1) + ', elemento fino a ' + m.elBottom.toFixed(1) + ')');
        assert.ok(m.top >= m.pannello.top, m.sel + ': non esce dal bordo alto del pannello');
        assert.ok(m.left >= m.pannello.left - 0.5 && m.right <= m.pannello.right + 0.5,
          m.sel + ': non esce di lato (' + m.left.toFixed(1) + '–' + m.right.toFixed(1) + ' nel pannello ' + m.pannello.left.toFixed(1) + '–' + m.pannello.right.toFixed(1) + ')');
      }
    });

    await t.test('VM: la Verifica guarda le VM — la prova sta accanto al dichiarato, in «Auto» la rete lo scrive (annullabile), e una persona ha l\'ultima parola', async () => {
      // Il percorso VERO: runDriftCheck → sweep sugli IP delle vNIC (rotta finta, ma si legge cosa le viene chiesto) →
      // vm.proof → (solo sulle VM in Auto) vm.state. Prima la sweep partiva solo dagli IP dei nodi: una VM non veniva
      // mai contattata e il suo stato restava quello scritto a mano.
      const chiesti = [];
      await page.route('**/api/reachability', async (route) => {
        let body = {}; try { body = JSON.parse(route.request().postData() || '{}'); } catch (_) {}
        chiesti.push(body.ips || []);
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, arpTable: {}, results: {
          '10.0.0.5': { alive: true,  via: 'ping', mac: '', absent: false },   // up   → risponde
          '10.0.0.6': { alive: true,  via: 'arp',  mac: '', absent: false },   // man  → risponde (ma dichiarata spenta)
          '10.0.0.7': { alive: false, via: '',     mac: '', absent: true },    // gone → fuori dal filo locale (ma dichiarata accesa)
          '10.0.0.8': { alive: false, via: '',     mac: '', absent: true },    // auto → idem, ma lo stato l'aveva scritto la rete
          '10.0.0.9': { alive: false, via: '',     mac: '', absent: false },   // mute → tace e basta
        } }) });
      });
      try {
        const r = await page.evaluate(async () => {
          try {
            state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
            state.nodes.length = 0; state.links.length = 0; state.ports = {};
            state.nodes.push({ id: 'hvx', type: 'server', name: 'HV-X', x: 100, y: 100, ports: 1, vms: [
              { id: 'up',   name: 'web', nics: [{ id: 'nic1', ip: '10.0.0.5' }] },
              { id: 'man',  name: 'db',  state: 'stopped', nics: [{ id: 'nic1', ip: '10.0.0.6' }] },
              { id: 'gone', name: 'old', state: 'running', nics: [{ id: 'nic1', ip: '10.0.0.7' }] },
              { id: 'auto', name: 'tmp', state: 'running', stateAuto: true, nics: [{ id: 'nic1', ip: '10.0.0.8' }] },
              { id: 'mute', name: 'fw',  state: 'running', nics: [{ id: 'nic1', ip: '10.0.0.9' }] },
              { id: 'noip', name: 'nip' },
            ] });
            if (typeof _invalidateIdx === 'function') _invalidateIdx();
            // Un lease fa partire la Verifica anche senza apparati SNMP (rete dietro firewall).
            window._dhcpLeases = [{ mac: 'AA:BB:CC:00:00:10', ip: '10.9.9.9', hostname: 'x' }];
            const vmOf = (id) => nodeById('hvx').vms.find((v) => v.id === id);
            const statoDi = () => Object.fromEntries(nodeById('hvx').vms.map((v) => [v.id, (v.state || '') + (v.stateAuto ? '*' : '')]));
            const prove = () => Object.fromEntries(nodeById('hvx').vms.map((v) => [v.id, v.proof ? v.proof.status : null]));
            const marchi = () => nodeById('hvx').vms.filter((v) => _vmRowHtml(v, 'hvx').includes('vm-row-conflict')).map((v) => v.id).sort();

            // 1) il primo giro: in Auto la rete scrive lo stato; quello scelto da una persona resta
            window._history = []; window._histIdx = -1;
            await window.runDriftCheck({ silent: true });
            const acceso = { stato: statoDi(), prove: prove(), marchi: marchi(), storia: window._history.length };
            renderAutomationMenu();
            const vecchiaOpzione = !!document.querySelector('#automation-dropdown input[data-change="autopoll-vm-state"]');

            // 3) Annulla (un solo punto per tutto il lotto): lo stato torna com'era
            const u = document.getElementById('btn-undo'); u.disabled = false; u.click();
            const annullato = { stato: statoDi() };

            // 4) una persona commuta «web» a mano: da qui la rete non lo tocca più, e la discrepanza si vede
            await window.runDriftCheck({ silent: true });          // lo riporta a running (era vuoto)
            const riscritto = statoDi().up;
            updateVm('hvx', 'up', 'state', 'stopped');            // il gesto di una persona (chip della scheda)
            await window.runDriftCheck({ silent: true });
            const persona = { stato: statoDi(), marchi: marchi() };

            // 5) la scheda racconta quanto si sa, e solo quello
            // l'icona a sinistra del titolo porta lo stato: verde acceso · rosso spento · giallo attenzione · grigio non specificato
            const icoOf = () => { const b = document.querySelector('#props-panel .vm-state-ico'); const w = document.querySelector('#props-panel .vm-mode');
              const sel = w && w.querySelector('.is-sel');
              return b ? { cls: b.className, tip: b.getAttribute('aria-label') || '', colore: getComputedStyle(b).color,
                sw: w ? { cls: w.className, voci: [...w.querySelectorAll('button')].map((x) => x.textContent), scelta: sel ? sel.dataset.mode : null } : null } : null; };
            openVmProps('hvx', 'man');
            const schedaMan = document.getElementById('props-panel').innerHTML;
            const icoMan = icoOf();
            openVmProps('hvx', 'mute');
            const schedaMute = document.getElementById('props-panel').innerHTML;
            const icoMute = icoOf();
            openVmProps('hvx', 'noip');
            const schedaNoIp = document.getElementById('props-panel').innerHTML;
            const icoNoIp = icoOf();
            const nomi = { man: schedaMan.includes('Si vede in rete') && schedaMan.includes('Dichiarata spenta, ma risponde in rete'),
              mute: schedaMute.includes('Nessuna risposta') && schedaMute.includes('Non prova che sia spenta'),
              noip: !/hv\.pres|Si vede in rete|Nessuna risposta/.test(schedaNoIp) };

            const prova = JSON.parse(JSON.stringify(vmOf('up').proof || {}));
            // «Auto» ridà la VM alla rete: lo stato è subito quello visto
            openVmProps('hvx', 'up');
            document.querySelector('#props-panel .vm-mode-btn[data-mode="auto"]').click();
            const ridata = statoDi().up;
            window._dhcpLeases = null;
            return { ok: true, ridata, vecchiaOpzione, acceso, annullato, riscritto, persona, nomi, prova, icoMan, icoMute, icoNoIp };
          } catch (e) { return { err: String(e && e.stack || e) }; }
        });
        assert.ok(!r.err, 'nessun errore nel flusso presenza VM: ' + r.err);

        // la sweep chiede anche gli IP delle VM (e non quello di chi non ne ha)
        assert.ok(chiesti.length >= 1, 'la Verifica ha fatto la sweep');
        for (const ip of ['10.0.0.5', '10.0.0.6', '10.0.0.7', '10.0.0.8', '10.0.0.9']) {
          assert.ok(chiesti[0].includes(ip), 'la sweep chiede l\'IP della VM ' + ip + ': ' + JSON.stringify(chiesti[0]));
        }

        // 1) il primo giro
        assert.deepEqual(r.acceso.stato, { up: 'running*', man: 'stopped', gone: 'running', auto: 'stopped*', mute: 'running', noip: '' },
          'la rete scrive dove lo stato è vuoto o suo (Auto); non tocca quello di una persona, né un silenzio');
        assert.deepEqual(r.acceso.prove, { up: 'proven', man: 'proven', gone: 'absent', auto: 'absent', mute: 'unverified', noip: null },
          'la prova ha il vocabolario dei nodi; una VM senza indirizzo non ne ha');
        assert.deepEqual(r.acceso.marchi, ['gone', 'man'], 'il segno solo sulle scelte di una persona che la rete smentisce');
        assert.equal(r.acceso.storia, 1, 'un solo punto di annulla per il lotto');
        assert.equal(r.vecchiaOpzione, false, 'l\'opzione «Segui lo stato delle VM» non c\'è più nel menu');
        assert.equal(r.ridata, 'running*', '«Auto» ridà la VM alla rete');

        // 3) annulla
        assert.deepEqual(r.annullato.stato, { up: '', man: 'stopped', gone: 'running', auto: 'running*', mute: 'running', noip: '' },
          'Annulla riporta gli stati com\'erano prima del giro');

        // 4) una persona
        assert.equal(r.riscritto, 'running*', 'dopo l\'annulla il giro successivo riscrive (lo stato era vuoto)');
        assert.equal(r.persona.stato.up, 'stopped', 'commutato a mano: resta quello che hai messo, senza il segno della rete');
        assert.ok(r.persona.marchi.includes('up'), 'e ora la VM risponde mentre è dichiarata spenta: si vede');

        // 5) la scheda
        assert.ok(r.nomi.man, 'la scheda dice «si vede in rete» e segnala la discrepanza');
        assert.ok(r.nomi.mute, 'il silenzio si racconta come tale, senza dire che è spenta');
        assert.ok(r.nomi.noip, 'senza indirizzi non c\'è niente da raccontare, e nessuna chiave i18n grezza');
        assert.equal(r.prova.method, 'ping');

        // l'icona dello stato: il colore lo dice, il tooltip dice il resto, e la scritta del chip non c'è più
        assert.match(r.icoMan.cls, /is-attention/, 'dichiarata spenta ma risponde: giallo (attenzione), non rosso');
        assert.match(r.icoMan.tip, /Dichiarata spenta, ma risponde in rete/, 'il tooltip dice perché');
        assert.match(r.icoMute.cls, /is-running/, 'dichiarata accesa e silenziosa: verde — il silenzio non prova niente');
        assert.match(r.icoNoIp.cls, /is-unknown/, 'non specificata: grigia');
        assert.notEqual(r.icoMan.colore, r.icoMute.colore, 'i colori sono davvero diversi (attenzione ≠ acceso)');
        assert.notEqual(r.icoMute.colore, r.icoNoIp.colore, 'acceso ≠ non specificato');
        // l\'interruttore mostra lo stato DICHIARATO; l\'anello giallo, la discrepanza con la rete
        assert.deepEqual(r.icoMan.sw.voci, ['Auto', 'On', 'Off']);
        assert.ok(r.icoMan.sw.scelta === 'off' && /has-conflict/.test(r.icoMan.sw.cls), 'dichiarata spenta ma risponde: Off scelto, con l\'anello giallo');
        assert.ok(r.icoMute.sw.scelta === 'on' && !/has-conflict/.test(r.icoMute.sw.cls), 'dichiarata accesa e silenziosa: On scelto, senza anello');
        assert.equal(r.icoNoIp.sw.scelta, 'auto', 'mai dichiarata: Auto');
      } finally {
        await page.unroute('**/api/reachability');
      }
    });

    await t.test('VM: import RIPETUTO (76ª) — la zona resta raggiungibile a ogni giro, non scivola fuori dallo scrollport', async () => {
      // BUG storico: la drop-zone stava in FONDO alla lista VM; ogni import ri-renderizzava
      // il pannello (scroll azzerato) spingendola sotto la piega → dal 2° drop in poi
      // elementFromPoint non la vedeva più e l'import moriva. Ora il bersaglio è TUTTA
      // la sezione (data-vm-dropzone sul <details>) e l'invito visivo sta SOPRA la lista
      // (posizione stabile). Qui si assorbe 4 volte di fila col gesto reale.
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab', type: 'homelab', name: 'NUC-01', x: 600, y: 350, ports: 1, mac: 'AA:BB:CC:00:00:01' });
          for (let i = 1; i <= 4; i++) {
            state.nodes.push({ id: 'pcr' + i, type: 'pc', name: 'PC-R' + i, x: 60 + i * 70, y: 80,
              ports: 1, mac: 'AA:BB:CC:00:11:0' + i, ip: '10.0.1.' + (10 + i) });
          }
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          _renderAllNow();
          if (typeof switchRightTab === 'function') switchRightTab('props');
          if (typeof setPropsSectionState === 'function') { setPropsSectionState('device-homelab', true); setPropsSectionState('hv-vms', true); }
          window._propsExplicit = true; selType = 'node'; selId = 'lab'; renderProps();
          const scroller = document.getElementById('props-panel-wrap');
          const rounds = [];
          for (let i = 1; i <= 4; i++) {
            const dz = document.querySelector('[data-vm-dropzone][data-host-id="lab"]');
            // l'utente mira all'INVITO visivo (zona tratteggiata sopra la lista)
            const aff = dz ? dz.querySelector('.vm-import-dz') : null;
            if (!dz || !aff) { rounds.push({ i, noDz: true }); break; }
            const aR = aff.getBoundingClientRect(), sR = scroller.getBoundingClientRect();
            const visible = aR.top >= sR.top && aR.bottom <= sR.bottom && aR.width > 0;
            const pcEl = document.querySelector('[data-id="pcr' + i + '"]');
            const pR = pcEl.getBoundingClientRect();
            const ax = aR.left + aR.width / 2, ay = aR.top + aR.height / 2;
            pcEl.dispatchEvent(new PointerEvent('pointerdown', { clientX: pR.left + pR.width / 2, clientY: pR.top + pR.height / 2, button: 0, bubbles: true }));
            window.dispatchEvent(new PointerEvent('pointermove', { clientX: ax, clientY: ay, button: 0, bubbles: true }));
            window.dispatchEvent(new PointerEvent('pointerup', { clientX: ax, clientY: ay, button: 0, bubbles: true }));
            rounds.push({ i, visible, vmCount: (nodeById('lab').vms || []).length });
          }
          return { rounds, vmCount: (nodeById('lab').vms || []).length };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore nel giro di import ripetuti: ' + r.err);
      for (const g of r.rounds) {
        assert.ok(g.visible, `giro ${g.i}: l'invito visivo è dentro lo scrollport (non scivola sotto la piega)`);
        assert.equal(g.vmCount, g.i, `giro ${g.i}: la VM è stata assorbita`);
      }
      assert.equal(r.vmCount, 4, 'tutti e 4 gli import ripetuti sono andati a segno');
    });

    await t.test('VM: elimina/aggiungi dopo un single-click floor (76ª) — il pannello si aggiorna SUBITO, niente riga stantia', async () => {
      // BUG storico: il single-click sul floor mette _propsExplicit=false; il click sul
      // cestino di una riga VM mutava i dati ma renderProps veniva bloccato dalla guardia
      // → la riga restava a schermo fino al refresh. Ora add/update/removeVm allineano
      // selezione+intent sull'host (pattern absorbNodeAsVm) prima del re-render.
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab', type: 'homelab', name: 'NUC-01', x: 600, y: 350, ports: 1, mac: 'AA:BB:CC:00:00:01' });
          state.nodes.push({ id: 'pcq', type: 'pc', name: 'PC-Q', x: 120, y: 80, ports: 1, mac: 'AA:BB:CC:00:22:01' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          _renderAllNow();
          if (typeof switchRightTab === 'function') switchRightTab('props');
          if (typeof setPropsSectionState === 'function') { setPropsSectionState('device-homelab', true); setPropsSectionState('hv-vms', true); }
          window._propsExplicit = true; selType = 'node'; selId = 'lab'; renderProps();
          // addVm apre la scheda della VM appena creata (77ª): si torna all'host col
          // breadcrumb, che e' il percorso reale dell'utente prima di guardare la lista.
          addVm('lab'); addVm('lab'); closeVmProps();
          // single-click reale su un tile floor → _propsExplicit=false (solo selezione)
          const el = document.querySelector('[data-id="pcq"]');
          const rc = el.getBoundingClientRect();
          el.dispatchEvent(new PointerEvent('pointerdown', { clientX: rc.left + rc.width / 2, clientY: rc.top + rc.height / 2, button: 0, bubbles: true }));
          window.dispatchEvent(new PointerEvent('pointerup', { clientX: rc.left + rc.width / 2, clientY: rc.top + rc.height / 2, button: 0, bubbles: true }));
          const explicitAfterClick = !!window._propsExplicit;
          // = click sul cestino della riga VM (il pannello host è ancora a schermo)
          const vmId = nodeById('lab').vms[0].id;
          const rowsBefore = document.querySelectorAll('#props-panel .vm-row').length;
          removeVm('lab', vmId);
          const rowsAfter = document.querySelectorAll('#props-panel .vm-row').length;
          return { explicitAfterClick, rowsBefore, rowsAfter,
            dataCount: (nodeById('lab').vms || []).length,
            selBack: (typeof selId !== 'undefined') ? selId : null };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore nel delete post single-click: ' + r.err);
      assert.ok(!r.explicitAfterClick, 'setup: il single-click floor ha messo _propsExplicit=false (scenario del bug)');
      assert.equal(r.rowsBefore, 2, 'setup: 2 righe VM a schermo');
      assert.equal(r.dataCount, 1, 'removeVm ha eliminato la VM nei dati');
      assert.equal(r.rowsAfter, 1, 'la riga eliminata SPARISCE subito dal pannello (niente refresh necessario)');
      assert.equal(r.selBack, 'lab', 'il click su un controllo della sezione VM riallinea la selezione all\'host');
    });

    await t.test('VM (77ª): lista compatta → scheda → indietro, tutto a GESTI REALI (delegation, non onclick inline)', async () => {
      // La riga VM e la scheda sono nate SENZA handler inline: i controlli passano da
      // data-act/data-change + event delegation. Se la registrazione non fosse agganciata
      // i bottoni sarebbero MORTI in silenzio (classe di bug nota del progetto) e un test
      // che chiama openVmProps()/updateVm() a mano NON se ne accorgerebbe. Qui si clicca
      // e si digita davvero, come l'utente.
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab', type: 'homelab', name: 'NUC-01', x: 600, y: 350, ports: 1, mac: 'AA:BB:CC:00:00:01' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          _renderAllNow();
          if (typeof switchRightTab === 'function') switchRightTab('props');
          if (typeof setPropsSectionState === 'function') { setPropsSectionState('device-homelab', true); setPropsSectionState('hv-vms', true); }
          window._propsExplicit = true; selType = 'node'; selId = 'lab'; renderProps();
          const vmId = addVm('lab');            // apre gia' la scheda della nuova VM
          updateVm('lab', vmId, 'name', 'DC01');
          closeVmProps();                        // torna alla lista dell'host

          // 1) la lista mostra UNA riga compatta col nome
          const row = document.querySelector('#props-panel .vm-row');
          const rowHasName = !!row && row.textContent.includes('DC01');

          // 2) CLIC REALE sulla riga → si apre la scheda (data-act="vm-open")
          row.click();
          const scopeAfterOpen = selType;
          const cardHasRole = !!document.querySelector('#props-panel [data-vm-field="role"]');

          // 3) DIGITAZIONE REALE in un campo della scheda → data-change scrive nel modello
          const roleEl = document.querySelector('#props-panel [data-vm-field="role"]');
          roleEl.value = 'Domain Controller';
          roleEl.dispatchEvent(new Event('change', { bubbles: true }));
          const roleSaved = (nodeById('lab').vms[0] || {}).role;

          // 4) campo NUMERICO: "8" deve entrare come numero, non come stringa
          const ramEl = document.querySelector('#props-panel [data-vm-field="ramGb"]');
          ramEl.value = '8';
          ramEl.dispatchEvent(new Event('change', { bubbles: true }));
          const ramSaved = (nodeById('lab').vms[0] || {}).ramGb;
          const ramIsNumber = typeof ramSaved === 'number';

          // 5) CLIC REALE su "indietro" → torna all'host (data-act="vm-back")
          document.querySelector('#props-panel [data-act="vm-back"]').click();
          const scopeAfterBack = selType;
          const rowSum = (document.querySelector('#props-panel .vm-row-sum') || {}).textContent || '';

          // 6) CLIC REALE sul cestino della riga → la VM sparisce (data-act="vm-remove")
          document.querySelector('#props-panel .vm-row [data-act="vm-remove"]').click();
          const vmsLeft = (nodeById('lab').vms || []).length;
          const rowsLeft = document.querySelectorAll('#props-panel .vm-row').length;

          return { rowHasName, scopeAfterOpen, cardHasRole, roleSaved, ramSaved, ramIsNumber,
                   scopeAfterBack, rowSum, vmsLeft, rowsLeft };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore nel giro lista→scheda→indietro: ' + r.err);
      assert.ok(r.rowHasName, 'la lista dell\'host mostra la riga compatta col nome della VM');
      assert.equal(r.scopeAfterOpen, 'vm', 'CLIC sulla riga → il pannello passa allo scope \'vm\' (delegation viva)');
      assert.ok(r.cardHasRole, 'la scheda VM contiene il campo Ruolo');
      assert.equal(r.roleSaved, 'Domain Controller', 'un change su un campo della scheda scrive nel modello (data-change="vm-field")');
      assert.equal(r.ramSaved, 8, 'il campo RAM salva il valore digitato');
      assert.ok(r.ramIsNumber, 'i campi risorsa entrano come NUMERO, non come stringa');
      assert.equal(r.scopeAfterBack, 'node', 'CLIC su indietro → si torna al pannello dell\'host');
      assert.ok(/Domain Controller/.test(r.rowSum), 'tornati alla lista, il riepilogo della riga mostra il ruolo appena scritto');
      assert.ok(/8 GB/.test(r.rowSum), 'e le RISORSE riempiono lo spazio accanto al nome');
      assert.equal(r.vmsLeft, 0, 'CLIC sul cestino della riga elimina la VM dal modello');
      assert.equal(r.rowsLeft, 0, 'e la riga sparisce subito dal pannello');
    });

    await t.test('VM (78ª): fisarmonica «Porte vNIC» — più schede a gesti reali, e NESSUN cavo', async () => {
      // Una VM multi-homed (firewall virtuale WAN/LAN/DMZ) si documenta scheda per
      // scheda. Il test verifica anche cio' che NON deve esserci: la fisarmonica
      // «Porte di rete» del PC genera LED collegabili a un cavo (n.ports 1-8), e
      // una vNIC non ha un cavo — se qualcuno riportasse quel campo qui, il
      // modello direbbe una cosa falsa.
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab', type: 'homelab', name: 'NUC-01', x: 600, y: 350, ports: 1, mac: 'AA:BB:CC:00:00:01' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          _renderAllNow();
          if (typeof switchRightTab === 'function') switchRightTab('props');
          if (typeof setPropsSectionState === 'function') { setPropsSectionState('device-homelab', true); setPropsSectionState('hv-vms', true); }
          window._propsExplicit = true; selType = 'node'; selId = 'lab'; renderProps();
          const vmId = addVm('lab');                 // apre gia' la scheda
          const P = () => document.getElementById('props-panel');
          const type = (sel, val) => { const el = P().querySelector(sel); el.value = val;
                                       el.dispatchEvent(new Event('change', { bubbles: true })); };

          // 1) la scheda nasce con UNA card vNIC vuota, e la sezione non ha nulla
          //    che assomigli al contatore-porte del PC
          const cards0 = P().querySelectorAll('.vnic-card').length;
          // ASSE B (Blocco 4): il contatore-porte scrive per delegation (data-change=
          // "update-n" data-nfield="ports"), non piu' onchange inline. La scheda vNIC
          // non deve contenerlo — negativa che ora punta al selettore giusto.
          const hasPortCount = !!P().querySelector('[data-change="update-n"][data-nfield="ports"]');
          const nicsBefore = (nodeById('lab').vms[0].nics || []).length;

          // 2) DIGITAZIONE REALE nella prima card → la scheda viene CREATA
          type('.vnic-card [data-vm-field="ip"]', '192.168.1.10');
          type('.vnic-card [data-vm-field="vlan"]', '20');
          const nic1 = (nodeById('lab').vms[0].nics || [])[0] || {};

          // 3) CLIC REALE su «Aggiungi interfaccia» → seconda card
          P().querySelector('[data-act="vm-nic-add"]').click();
          const cards2 = P().querySelectorAll('.vnic-card').length;
          const cardsEls = P().querySelectorAll('.vnic-card');
          const nic2Id = cardsEls[1].querySelector('[data-vm-field="ip"]').dataset.vmNic;
          // si compila la SECONDA (il MAC entra normalizzato)
          const el2ip = cardsEls[1].querySelector('[data-vm-field="ip"]');
          el2ip.value = '10.0.0.1'; el2ip.dispatchEvent(new Event('change', { bubbles: true }));
          const c2 = P().querySelectorAll('.vnic-card')[1];
          const el2v = c2.querySelector('[data-vm-field="vlan"]');
          el2v.value = '30'; el2v.dispatchEvent(new Event('change', { bubbles: true }));
          const c2b = P().querySelectorAll('.vnic-card')[1];
          const el2m = c2b.querySelector('[data-vm-field="mac"]');
          el2m.value = 'aabbcc112233'; el2m.dispatchEvent(new Event('change', { bubbles: true }));
          // COPIA, non riferimento: la cancellazione al punto 5 fa splice su
          // QUESTO stesso array, e la serializzazione di page.evaluate avviene
          // alla fine — leggeremmo lo stato post-cancellazione.
          const nics = JSON.parse(JSON.stringify(nodeById('lab').vms[0].nics || []));

          // 4) gli AGGANCI col resto della rete: trunk derivato · Drift · IPAM
          const carried = (typeof carriedVlans === 'function') ? carriedVlans(nodeById('lab')) : [];
          const sigs = (_driftBuildDocSnapshot().deviceSigs || [])
            .map(s => String(s).toUpperCase().replace(/[^0-9A-F]/g, ''));
          const ipamIps = (typeof vmIps === 'function') ? vmIps(nodeById('lab').vms[0]).map(x => x.ip) : [];

          // 5) CLIC REALE sul cestino della seconda → sparisce (e la VLAN col trunk)
          const delBtn = P().querySelectorAll('.vnic-card')[1].querySelector('[data-act="vm-nic-del"]');
          delBtn.click();
          const cardsAfterDel = P().querySelectorAll('.vnic-card').length;
          const carriedAfter = (typeof carriedVlans === 'function') ? carriedVlans(nodeById('lab')) : [];
          // con UNA sola scheda il cestino non c'è: non si toglie l'ultima interfaccia
          const delOnLast = !!P().querySelector('.vnic-card [data-act="vm-nic-del"]');

          return { cards0, hasPortCount, nicsBefore, nic1, cards2, nic2Id, nics,
                   carried, hasMac: sigs.includes('AABBCC112233'), ipamIps,
                   cardsAfterDel, carriedAfter, delOnLast, vmId };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore nel giro vNIC: ' + r.err);
      assert.equal(r.cards0, 1, 'la scheda VM nasce con UNA card vNIC pronta da compilare');
      assert.equal(r.nicsBefore, 0, 'ma il modello resta vuoto finché non scrivi (nessuna scheda inventata)');
      assert.ok(!r.hasPortCount, 'NIENTE contatore-porte in stile PC: una vNIC non ha un cavo');
      assert.equal(r.nic1.ip, '192.168.1.10', 'digitare nella prima card CREA la vNIC e ne salva l\'IP');
      assert.equal(r.nic1.vlan, '20', 'e la sua VLAN');
      assert.equal(r.cards2, 2, 'CLIC su «Aggiungi interfaccia» → seconda card a schermo');
      assert.equal(r.nic2Id, 'nic2', 'la seconda scheda ha un id proprio');
      assert.equal(r.nics.length, 2, 'due vNIC nel modello');
      assert.equal(r.nics[1].ip, '10.0.0.1', 'la seconda card scrive sulla SUA scheda, non sulla prima');
      assert.equal(r.nics[0].ip, '192.168.1.10', 'e la prima resta intatta');
      assert.equal(r.nics[1].mac, 'AA:BB:CC:11:22:33', 'il MAC entra normalizzato');
      assert.deepEqual(r.carried, [20, 30], 'AGGANCIO 1: le VLAN di TUTTE le vNIC alimentano il trunk derivato dell\'uplink dell\'host');
      assert.ok(r.hasMac, 'AGGANCIO 2: il MAC della vNIC è fra i documentati del Drift');
      assert.deepEqual(r.ipamIps, ['192.168.1.10', '10.0.0.1'], 'AGGANCIO 3: entrambi gli indirizzi entrano nel controllo IPAM');
      assert.equal(r.cardsAfterDel, 1, 'CLIC sul cestino → la scheda sparisce dal pannello');
      assert.deepEqual(r.carriedAfter, [20], 'e la sua VLAN esce dal trunk derivato');
      assert.ok(!r.delOnLast, 'con una sola interfaccia il cestino non c\'è: si svuotano i campi, non si resta senza scheda');
    });

    await t.test('VM (78ª): progetto vecchio coi campi piatti → migrato a vNIC senza perdere nulla', async () => {
      // I progetti salvati prima della 78ª hanno vm.ip/mac/vlan come campi della
      // VM. _migrateState li porta sulla prima vNIC: se si perdesse un indirizzo,
      // la macchina tornerebbe "non documentata" alla Verifica.
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState();
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab', type: 'homelab', name: 'NUC-01', x: 600, y: 350, ports: 1,
            vms: [
              { id: 'vmOld', name: 'dc01', state: 'running', ip: '192.168.1.10', mac: 'AA:BB:CC:99:99:01', vlan: '20', ip6: '2001:db8::5' },
              { id: 'vmNoNet', name: 'vuota', state: 'running' },
              { id: 'vmNew', name: 'gia-migrata', nics: [{ id: 'nic1', ip: '10.0.0.9' }] },
            ] });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          _renderAllNow();
          _migrateState(state);
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          // si legge dallo STATO, non da nodeById: _migrateState può riassegnare
          // gli id dei nodi (gotcha noto, quello che ruppe i LAG) e l'id 'lab'
          // potrebbe non esistere più.
          const host = state.nodes[0];
          const vms = host.vms;
          return {
            old: vms[0], noNet: vms[1], neu: vms[2],
            noNetKey: Object.prototype.hasOwnProperty.call(vms[1], 'nics'),
            noNetRead: vmNics(vms[1]),
            carried: (typeof carriedVlans === 'function') ? carriedVlans(host) : [],
          };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore nella migrazione: ' + r.err);
      assert.deepEqual(r.old.nics, [{ id: 'nic1', ip: '192.168.1.10', ip6: '2001:db8::5', mac: 'AA:BB:CC:99:99:01', vlan: '20' }],
        'i campi piatti diventano la prima vNIC, tutti e quattro');
      assert.equal(r.old.ip, undefined, 'e i campi piatti spariscono: una sola verità per lo stesso dato');
      assert.equal(r.old.mac, undefined);
      assert.ok(!r.noNetKey, 'una VM senza dati di rete non si porta a casa nemmeno un campo nics vuoto');
      assert.deepEqual(r.noNetRead, [], 'e chi la legge vede zero schede, non una inventata');
      assert.deepEqual(r.neu.nics, [{ id: 'nic1', ip: '10.0.0.9' }], 'una VM già migrata non viene ri-toccata (idempotente)');
      assert.deepEqual(r.carried, [20], 'e la VLAN migrata alimenta ancora il trunk derivato');
    });

    await t.test('VM (77ª): sistema operativo PERSONALIZZATO + stato nell\'intestazione', async () => {
      // La lista guest OS copre i casi comuni ma una VM può ospitare qualsiasi cosa:
      // la scheda si appoggia all'harness «Personalizzato…» già usato dal pannello
      // device. Il pezzo nuovo e fragile è che quella select usa data-change
      // (delegation) e non un onchange inline: assegnare .value da codice NON emette
      // 'change', quindi senza il dispatch esplicito il valore digitato non
      // arriverebbe mai al modello. Qui si verifica proprio quel giro.
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab', type: 'homelab', name: 'NUC-01', x: 600, y: 350, ports: 1 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          _renderAllNow();
          if (typeof switchRightTab === 'function') switchRightTab('props');
          window._propsExplicit = true; selType = 'node'; selId = 'lab'; renderProps();
          const id = addVm('lab');
          updateVm('lab', id, 'name', 'NAS01');
          updateVm('lab', id, 'ip', '10.10.30.50');            // così l'Integrazione si apre tutta
          updateVmIntegration('lab', id, 'driver', 'snmp-v3'); // e mostra anche i campi v3
          openVmProps('lab', id);

          // Nessuna etichetta deve essere una CHIAVE i18n stampata grezza
          // («pnl.gen.notes» invece di «Note»): il golden non copre questo pannello,
          // quindi un refuso nel nome della chiave passerebbe inosservato.
          const rawKeys = [...document.querySelectorAll('#props-panel label, #props-panel .props-collapsible-head span')]
            .map(e => (e.textContent || '').trim())
            .filter(txt => /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)+$/.test(txt));

          const osSel = document.querySelector('#props-panel [data-vm-field="guestOs"]');
          const critSel = document.querySelector('#props-panel [data-vm-field="criticality"]');
          const hasCustomOpt = [...osSel.options].some(o => o.value === '__custom_manual__');
          const critHasCustom = [...critSel.options].some(o => o.value === '__custom_manual__');

          // Il prompt vero è un MODALE: non risponde nello stesso tick, l'utente
          // digita e conferma dopo. Lo stub deve comportarsi così, altrimenti il
          // test è un falso verde (era il caso: rispondendo subito mascherava il
          // fatto che il pannello veniva ri-renderizzato e la select distrutta
          // prima della conferma).
          let promptOk = null;
          window.showPrompt = (_msg, _def, ok) => { promptOk = ok; };
          osSel.value = '__custom_manual__';
          osSel.dispatchEvent(new Event('change', { bubbles: true }));

          // …mentre il prompt è aperto: nessuna scrittura del token nel modello e
          // la select deve essere ANCORA nel DOM (nessun re-render distruttivo).
          const midValue = nodeById('lab').vms[0].guestOs;
          const selAlive = document.body.contains(osSel);

          promptOk('TrueNAS SCALE 24.04');           // l'utente conferma
          const saved = nodeById('lab').vms[0].guestOs;

          // re-render: il valore custom deve essere RILETTO dal modello (data-mkind)
          openVmProps('lab', id);
          const sel2 = document.querySelector('#props-panel [data-vm-field="guestOs"]');
          const stillThere = sel2.value;

          // stato: chip nell'intestazione, TRI-STATO onesto. Una VM appena creata
          // NON si assume accesa: parte «non specificato» (grigio). Il click la
          // DICHIARA, ciclando non-spec → acceso → spento.
          const modo = () => { const b = document.querySelector('#props-panel .vm-mode-btn.is-sel'); return b ? b.dataset.mode : null; };
          const chipUnknown = modo() === 'auto' && !!document.querySelector('#props-panel .vm-state-ico.is-unknown');
          const inHeader = !!document.querySelector('#props-panel .props-selected-title .props-selected-main > .vm-state-ico') && !!document.querySelector('#props-panel .props-selected-title .vm-head-actions .vm-mode');
          const nessunChip = !document.querySelector('#props-panel .vm-state-chip');
          document.querySelector('#props-panel .vm-mode-btn[data-mode="on"]').click();
          const afterToggle = nodeById('lab').vms[0].state;
          const sw2On = modo() === 'on';
          document.querySelector('#props-panel .vm-mode-btn[data-mode="off"]').click();
          const afterToggle2 = nodeById('lab').vms[0].state;
          return { hasCustomOpt, critHasCustom, saved, stillThere, chipUnknown, inHeader, nessunChip, sw2On, afterToggle, afterToggle2, rawKeys,
                   midValue, selAlive };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore nel giro OS personalizzato: ' + r.err);
      assert.deepEqual(r.rawKeys, [], 'nessuna etichetta è una chiave i18n stampata grezza: ' + JSON.stringify(r.rawKeys));
      assert.ok(r.hasCustomOpt, 'la select Sistema operativo offre «Personalizzato…»');
      assert.ok(!r.critHasCustom, 'la Criticità NO: è una scala chiusa (data-no-manual)');
      assert.equal(r.midValue, undefined, 'col prompt APERTO il token «Personalizzato…» non viene scritto nel modello');
      assert.ok(r.selAlive, 'e la select è ancora nel DOM: nessun re-render la distrugge mentre digiti');
      assert.equal(r.saved, 'TrueNAS SCALE 24.04', 'il valore digitato a mano finisce nel modello');
      assert.equal(r.stillThere, 'TrueNAS SCALE 24.04', 'e viene riletto al re-render (non torna al default)');
      assert.ok(r.inHeader, 'lo stato è l\'ICONA a sinistra del titolo, nell\'intestazione');
      assert.ok(r.nessunChip, 'la scritta del vecchio chip non c\'è più');
      assert.ok(r.sw2On, 'dopo il click è scelto On');
      assert.ok(r.chipUnknown, 'una VM nuova parte in Auto e grigia: NON si assume accesa');
      assert.equal(r.afterToggle, 'running', 'On DICHIARA la VM accesa');
      assert.equal(r.afterToggle2, 'stopped', 'Off la dichiara spenta');
    });

    await t.test('VM (77ª): lettura SNMP della VM — misurato distinto dal dichiarato, e il silenzio non la dichiara spenta', async () => {
      // La VM espone un agente SNMP sul PROPRIO IP: si interroga come qualunque
      // host riusando /api/poll. Qui la rotta è stubbata (nessun device reale in
      // CI) ma il percorso client è quello vero: data-act → pollVmSnmp → fetch →
      // vm.snmpSeen → blocco misurato → travaso esplicito nei campi dichiarati.
      await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'lab', type: 'homelab', name: 'NUC-01', x: 600, y: 350, ports: 1 });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        _renderAllNow();
        if (typeof switchRightTab === 'function') switchRightTab('props');
        window._propsExplicit = true; selType = 'node'; selId = 'lab'; renderProps();
        const id = addVm('lab');
        updateVm('lab', id, 'name', 'DC01');
        updateVm('lab', id, 'ip', '10.10.30.100');
        window.__vmId = id;
        // Stub SOLO di /api/poll: tutto il resto (salvataggi inclusi) resta reale.
        window.__origFetch = window.fetch;
        window.__pollBody = null;
        window.fetch = (url, opts) => {
          if (String(url).includes('/api/poll')) {
            window.__pollBody = JSON.parse(opts.body);
            return Promise.resolve({ json: () => Promise.resolve({
              ok: true, hostname: 'dc01',
              system: { sysDescr: 'Windows Server 2022 Standard', sysUpTimeText: '12 g 4 h' },
              // una sola vNIC con MAC reale → il MAC è univoco e viene accettato
              interfaces: [{ index: 1, name: 'Ethernet0', mac: '00:50:56:8A:1F:22' }],
              hostResources: { cpuCores: 4, ram: { totalBytes: 8589934592 },
                               volumes: [{ totalBytes: 107374182400 }] },
            }) });
          }
          return window.__origFetch(url, opts);
        };
        openVmProps('lab', id);
        document.querySelector('#props-panel [data-act="vm-snmp-read"]').click();
      });
      // La lettura è asincrona: si aspetta che compaia il blocco misurato.
      await page.waitForFunction(() => !!document.querySelector('#props-panel [data-act="vm-snmp-apply"]'), { timeout: 5000 });

      const r = await page.evaluate(() => {
        const vm = nodeById('lab').vms[0];
        const panel = document.getElementById('props-panel').innerHTML;
        const before = { vcpu: vm.vcpu, ramGb: vm.ramGb, diskGb: vm.diskGb };
        document.querySelector('#props-panel [data-act="vm-snmp-apply"]').click();
        const after = nodeById('lab').vms[0];
        return {
          pollHost: window.__pollBody && window.__pollBody.host,
          pollHostRes: window.__pollBody && window.__pollBody.hostResources,
          seen: vm.snmpSeen, state: vm.state, before,
          panelShowsDescr: panel.includes('Windows Server 2022'),
          after: { vcpu: after.vcpu, ramGb: after.ramGb, diskGb: after.diskGb, hostname: after.hostname },
        };
      });
      assert.equal(r.pollHost, '10.10.30.100', 'la VM viene interrogata sul PROPRIO IP');
      assert.equal(r.pollHostRes, true, 'la lettura chiede HOST-RESOURCES (CPU/RAM/dischi: è il senso di interrogare una VM)');
      assert.ok(r.seen && r.seen.at, 'la lettura riuscita lascia un timestamp misurato');
      assert.equal(r.seen.sysName, 'dc01', 'nome di sistema misurato');
      assert.equal(r.seen.cpuCores, 4, 'core misurati');
      assert.equal(r.seen.ramGb, 8, 'RAM misurata convertita in GB');
      assert.equal(r.seen.diskGb, 100, 'disco misurato convertito in GB');
      assert.equal(r.state, 'running', 'ha risposto → la VM è accesa (prova misurata, non dichiarata)');
      assert.ok(r.panelShowsDescr, 'la scheda mostra il sysDescr letto');
      assert.deepEqual(r.before, { vcpu: undefined, ramGb: undefined, diskGb: undefined },
        'la misura NON tocca i campi dichiarati finché non lo chiedi');
      assert.equal(r.after.vcpu, 4, 'dopo «Usa questi valori» il vCPU dichiarato è quello misurato');
      assert.equal(r.after.ramGb, 8, 'idem la RAM');
      assert.equal(r.after.hostname, 'dc01', 'e l\'hostname vuoto viene compilato');

      // MAC: chiude il cerchio col Drift sulle VM che un MAC non ce l'hanno (import
      // cross-subnet). Univoco → si accetta sulla vNIC; già presente → non si
      // sovrascrive; più schede misurate → si mostrano tutte ma non si indovina
      // quale sia quale (le interfacce del poll non portano gli IP).
      const mac = await page.evaluate(async () => {
        const id = window.__vmId;
        const vm0 = nodeById('lab').vms[0];
        const dopoUnaNic = (vm0.snmpSeen.macs || [])[0];         // dalla lettura precedente
        const macDichiarato = ((vm0.nics || [])[0] || {}).mac;   // travasato da «Usa questi valori»
        // 2ª lettura con DUE schede: il MAC non è univoco
        window.fetch = (url, opts) => String(url).includes('/api/poll')
          ? Promise.resolve({ json: () => Promise.resolve({ ok: true, hostname: 'dc01',
              interfaces: [{ mac: '00:50:56:8A:1F:22' }, { mac: '00:50:56:8A:1F:23' },
                           { mac: '00:00:00:00:00:00' }] }) })
          : window.__origFetch(url, opts);
        await pollVmSnmp('lab', id);
        const s2 = nodeById('lab').vms[0].snmpSeen;
        // il pannello va letto ORA: la lettura successiva lo ri-renderizza
        const panel2 = document.getElementById('props-panel').innerHTML || '';
        // 3ª lettura, una sola scheda ma MAC diverso: il campo già compilato resta
        window.fetch = (url, opts) => String(url).includes('/api/poll')
          ? Promise.resolve({ json: () => Promise.resolve({ ok: true, hostname: 'dc01',
              interfaces: [{ mac: 'AA:BB:CC:DD:EE:FF' }] }) })
          : window.__origFetch(url, opts);
        await pollVmSnmp('lab', id);
        applyVmSnmpValues('lab', id);
        window.fetch = window.__origFetch;
        return { dopoUnaNic, macDichiarato, misurati2: s2.macs, panel2,
                 macFinale: ((nodeById('lab').vms[0].nics || [])[0] || {}).mac };
      });
      assert.equal(mac.dopoUnaNic, '00:50:56:8A:1F:22', 'una sola vNIC → il MAC è misurato');
      assert.equal(mac.macDichiarato, '00:50:56:8A:1F:22', 'e «Usa questi valori» lo scrive sulla vNIC senza MAC');
      assert.deepEqual(mac.misurati2, ['00:50:56:8A:1F:22', '00:50:56:8A:1F:23'],
        'con DUE schede si conservano ENTRAMBI i MAC misurati (lo zero-MAC non conta)');
      assert.ok(mac.panel2.includes('00:50:56:8A:1F:23'),
        'e la scheda li mostra tutti, invece di nascondere la misura');
      assert.equal(mac.macFinale, '00:50:56:8A:1F:22', 'un MAC già documentato NON viene sovrascritto da una lettura successiva');

      // Silenzio SNMP: non prova nulla → lo stato NON diventa "spenta".
      const f = await page.evaluate(async () => {
        const id = window.__vmId;
        updateVm('lab', id, 'state', 'running');
        window.fetch = (url, opts) => String(url).includes('/api/poll')
          ? Promise.resolve({ json: () => Promise.resolve({ ok: false, error: 'timeout' }) })
          : window.__origFetch(url, opts);
        await pollVmSnmp('lab', id);
        const vm = nodeById('lab').vms[0];
        window.fetch = window.__origFetch;
        return { state: vm.state, err: vm.snmpError, seenKept: !!vm.snmpSeen };
      });
      assert.equal(f.state, 'running', 'un timeout NON dichiara la VM spenta (il silenzio non è una prova)');
      assert.equal(f.err, 'timeout', 'ma l\'errore viene annotato e mostrato');
      assert.ok(f.seenKept, 'e l\'ultima misura riuscita resta visibile');

      // La config vive in vm.integration con gli STESSI nomi campo dei device
      // (niente secondo vocabolario) e l'host override vince sull'IP, come sui nodi.
      const g = await page.evaluate(async () => {
        const id = window.__vmId;
        updateVmIntegration('lab', id, 'driver', 'snmp-v3');
        updateVmIntegration('lab', id, 'v3user', 'monitor');
        updateVmIntegration('lab', id, 'v3secLevel', 'authNoPriv');
        updateVmIntegration('lab', id, 'host', '10.10.30.200');   // override
        updateVmIntegration('lab', id, 'port', '1161');
        window.fetch = (url, opts) => {
          if (String(url).includes('/api/poll')) {
            window.__pollBody = JSON.parse(opts.body);
            return Promise.resolve({ json: () => Promise.resolve({ ok: true, hostname: 'x' }) });
          }
          return window.__origFetch(url, opts);
        };
        await pollVmSnmp('lab', id);
        window.fetch = window.__origFetch;
        const vm = nodeById('lab').vms[0];
        return { intg: vm.integration, legacy: vm.snmp, body: window.__pollBody };
      });
      assert.ok(g.intg, 'la config sta in vm.integration (stesso contenitore dei device)');
      assert.equal(g.legacy, undefined, 'e NON in un secondo campo parallelo');
      assert.equal(g.intg.driver, 'snmp-v3', 'nomi campo identici a node.integration: driver…');
      assert.equal(g.intg.v3user, 'monitor', '…v3user…');
      assert.equal(g.intg.v3secLevel, 'authNoPriv', '…v3secLevel (il set v3 completo, non un sottoinsieme)');
      assert.equal(g.intg.port, 1161, 'la porta è salvata come numero');
      assert.equal(g.body.host, '10.10.30.200', 'l\'host override vince sull\'IP della VM (come sui device)');
      assert.equal(g.body.port, 1161, 'e porta/timeout finiscono nel poll');
      assert.equal(g.body.v3secLevel, 'authNoPriv', 'il security level v3 arriva al driver');
    });

    await t.test('VM: import di un device SENZA MAC ma con IP/SNMP (cross-subnet, 76ª) → assorbito; senza identità → rifiuto spiegato', async () => {
      // Caso reale (progetto Rete+Lab): pc monitorato solo-SNMP su un'altra subnet →
      // niente MAC (l'ARP non attraversa il router). La vecchia eligibility richiedeva
      // n.mac e rifiutava IN SILENZIO. Ora basta un'identità di rete (MAC o IP/host
      // SNMP); un tile senza nessuna identità resta rifiutato ma con toast che spiega.
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab', type: 'homelab', name: 'NUC-01', x: 600, y: 350, ports: 1, mac: 'AA:BB:CC:00:00:01' });
          // il "kvm" del lab: pc con IP+SNMP ma SENZA MAC (import cross-subnet)
          state.nodes.push({ id: 'pcnm', type: 'pc', name: 'kvm', x: 100, y: 80, ports: 1,
            ip: '10.10.30.10', integration: { host: '10.10.30.10', community: 'public', ver: '2c' } });
          // tile senza NESSUNA identità (né MAC né IP): resta non idoneo
          state.nodes.push({ id: 'pcanon', type: 'pc', name: 'PC-Anon', x: 220, y: 80, ports: 1 });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          _renderAllNow();
          if (typeof switchRightTab === 'function') switchRightTab('props');
          if (typeof setPropsSectionState === 'function') { setPropsSectionState('device-homelab', true); setPropsSectionState('hv-vms', true); }
          window._propsExplicit = true; selType = 'node'; selId = 'lab'; renderProps();
          const gestureDropOn = (srcId) => {
            const dz = document.querySelector('[data-vm-dropzone][data-host-id="lab"]');
            const aff = dz.querySelector('.vm-import-dz') || dz;
            const aR = aff.getBoundingClientRect();
            const el = document.querySelector('[data-id="' + srcId + '"]');
            const rc = el.getBoundingClientRect();
            const ax = aR.left + aR.width / 2, ay = aR.top + aR.height / 2;
            el.dispatchEvent(new PointerEvent('pointerdown', { clientX: rc.left + rc.width / 2, clientY: rc.top + rc.height / 2, button: 0, bubbles: true }));
            window.dispatchEvent(new PointerEvent('pointermove', { clientX: ax, clientY: ay, button: 0, bubbles: true }));
            window.dispatchEvent(new PointerEvent('pointerup', { clientX: ax, clientY: ay, button: 0, bubbles: true }));
          };
          // 1) pc senza MAC ma con IP/SNMP → assorbito
          gestureDropOn('pcnm');
          const lab = nodeById('lab'); const vm = (lab.vms || [])[0] || {};
          const nic0 = ((vm.nics || [])[0]) || {};   // 78ª: identità sulla prima vNIC
          const absorbedNoMac = { count: (lab.vms || []).length, name: vm.name || '', ip: nic0.ip || '', mac: nic0.mac || '', tileGone: !nodeById('pcnm') };
          // 2) pc senza alcuna identità → rifiutato, torna a casa, toast che spiega
          const ox = nodeById('pcanon').x, oy = nodeById('pcanon').y;
          gestureDropOn('pcanon');
          const anon = nodeById('pcanon');
          const toastText = (document.getElementById('toast-stack') || {}).textContent || '';
          return { absorbedNoMac, anonAlive: !!anon, anonBackX: anon ? anon.x === ox : null, anonBackY: anon ? anon.y === oy : null,
            anonCount: (lab.vms || []).length, toastText };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore: ' + r.err);
      assert.equal(r.absorbedNoMac.count, 1, 'il pc SENZA MAC (IP/SNMP cross-subnet) viene assorbito come VM');
      assert.equal(r.absorbedNoMac.name, 'kvm', 'la VM eredita il nome');
      assert.equal(r.absorbedNoMac.ip, '10.10.30.10', 'la VM eredita l\'IP');
      assert.equal(r.absorbedNoMac.mac, '', 'nessun MAC inventato (② no-invenzioni): il campo resta vuoto');
      assert.ok(r.absorbedNoMac.tileGone, 'il tile sciolto sparisce dal floor');
      assert.equal(r.anonCount, 1, 'il tile senza identità NON viene assorbito');
      assert.ok(r.anonAlive && r.anonBackX && r.anonBackY, 'il tile senza identità torna alla posizione di partenza');
      assert.match(r.toastText, /identità|identity/i, 'il rifiuto è SPIEGATO (toast), non silenzioso');
    });

    await t.test('gesto reale DOPPIO click su device floor → apre le Proprietà (regressione: dblclick nativo non scatta, il DOM si ricostruisce tra i click)', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'pcx', type: 'pc', name: 'PC-Doppio', x: 520, y: 300, ports: 1, mac: 'AA:BB:CC:00:00:77', ip: '10.0.0.77' });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          window._propsExplicit = false; selType = null; selId = null;
          if (typeof switchRightTab === 'function') switchRightTab('props');
          _renderAllNow();

          const fireDown = (x, y) => { document.querySelector('[data-id="pcx"]').dispatchEvent(new PointerEvent('pointerdown', { clientX: x, clientY: y, button: 0, bubbles: true })); };
          const fireUp = (x, y) => { window.dispatchEvent(new PointerEvent('pointerup', { clientX: x, clientY: y, button: 0, bubbles: true })); };
          const center = () => { const rc = document.querySelector('[data-id="pcx"]').getBoundingClientRect(); return { x: rc.left + rc.width / 2, y: rc.top + rc.height / 2 }; };

          // 1° click reale (down+up stesso punto, niente drag)
          let c = center();
          fireDown(c.x, c.y); fireUp(c.x, c.y);
          const explicitAfter1 = !!window._propsExplicit;          // false = solo selezione
          const selAfter1 = (typeof selId !== 'undefined') ? selId : null;

          // Forza il rebuild del DOM del floor (è ciò che fa il renderAll del 1°
          // click → renderFloor fa innerHTML=''): l'elemento del nodo diventa NUOVO
          // → il dblclick nativo NON scatterebbe. Il rilevamento manuale per
          // id+timestamp deve reggere comunque.
          _renderAllNow();

          // 2° click reale entro la soglia, sullo STESSO nodo
          c = center();
          fireDown(c.x, c.y); fireUp(c.x, c.y);
          const explicitAfter2 = !!window._propsExplicit;          // true = doppio click
          const opens = (document.getElementById('props-panel').innerHTML || '').includes('PC-Doppio');
          return { explicitAfter1, selAfter1, explicitAfter2, opens };
        } catch (e) { return { err: String(e && e.stack || e) }; }
      });
      assert.ok(!r.err, 'nessun errore: ' + r.err);
      assert.ok(!r.explicitAfter1, '1° click reale: solo selezione (_propsExplicit resta false)');
      assert.equal(r.selAfter1, 'pcx', '1° click reale: il device è selezionato');
      assert.ok(r.explicitAfter2, '2° click reale sullo stesso nodo entro 350ms → doppio click → _propsExplicit=true');
      assert.ok(r.opens, 'il DOPPIO click reale apre le Proprietà del device floor (PC-Doppio) ANCHE dopo un rebuild del DOM tra i due click');
    });

    await t.test('gesto reale: click su un device seleziona ed aggiorna il pannello Proprietà', async () => {
      await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        renderAll();
      });
      await page.waitForSelector('.floor-node', { timeout: 5000 });
      await page.click('.floor-node'); // pointer reale → handler di selezione (app-pointer.js)
      await page.waitForTimeout(150);
      const r = await page.evaluate(() => {
        if (typeof switchRightTab === 'function') switchRightTab('props');
        renderProps();
        const placeholder = 'Seleziona un elemento';
        const txt = document.getElementById('props-panel').textContent || '';
        return {
          selType: typeof selType !== 'undefined' ? selType : null,
          selId: typeof selId !== 'undefined' ? selId : null,
          hasSelectedEl: !!document.querySelector('[class*="selected"]'),
          propsRefreshed: txt.length > 15 && !txt.includes(placeholder),
        };
      });
      assert.ok(['node', 'port'].includes(r.selType), 'il click seleziona un device/porta (event wiring reale): ' + r.selType);
      assert.ok(r.selId, 'selId impostato dal click');
      assert.ok(r.hasSelectedEl, 'la selezione è riflessa nel DOM (classe .selected)');
      assert.ok(r.propsRefreshed, 'il pannello Proprietà si aggiorna sull’elemento selezionato');
    });

    await t.test('riuso keyed (fase ② cura render): un render non sostituisce un elemento esistente, e un nodo cambiato viene patchato in place', async () => {
      // L'invariante nuovo di app-render-core (_keyedSync): un elemento con
      // data-id o si RIUSA (firma identica) o si PATCHA (stessa identità DOM,
      // contenuto nuovo) — mai distrutto e ricreato. È anche la cura della
      // race storica sui boundingBox nulli (un nodo ricreato non ha box):
      // qui si prova con l'identità JS, che un rebuild non può falsificare.
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        _renderAllNow();
        const fi = document.getElementById('floor-items');
        const prima = fi.querySelector('.floor-node[data-id]');
        const id = prima.dataset.id;
        const htmlPrima = prima.innerHTML;
        // ① niente cambia → stesso elemento, stesso contenuto (riuso puro)
        _renderAllNow();
        const dopoNulla = fi.querySelector(`.floor-node[data-id="${id}"]`);
        // ② cambia il NOME → stesso elemento (patch in place), contenuto nuovo
        const nodo = state.nodes.find(n => String(n.id) === id);
        const nomePrima = nodo.name;
        nodo.name = 'RIUSO-PROVA';
        _renderAllNow();
        const dopoRinomina = fi.querySelector(`.floor-node[data-id="${id}"]`);
        const htmlDopo = dopoRinomina ? dopoRinomina.innerHTML : '';
        // ③ il nodo sparisce dallo stato → l'elemento sparisce dal DOM
        state.nodes = state.nodes.filter(n => String(n.id) !== id);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        _renderAllNow();
        const dopoRimozione = fi.querySelector(`.floor-node[data-id="${id}"]`);
        return {
          riusato: prima === dopoNulla,
          patchatoInPlace: prima === dopoRinomina,
          contenutoInvariato: htmlPrima === (dopoNulla ? dopoNulla.innerHTML : null) || false,
          contenutoAggiornato: htmlDopo.includes('RIUSO-PROVA') && htmlDopo !== htmlPrima,
          nomePrimaDiverso: nomePrima !== 'RIUSO-PROVA',
          rimosso: !dopoRimozione,
        };
      });
      assert.ok(r.nomePrimaDiverso, 'il fixture non si chiamava già come il nome di prova');
      assert.ok(r.riusato, 'render senza cambi: STESSO elemento DOM (riuso, non ricreazione)');
      assert.ok(r.patchatoInPlace, 'nodo rinominato: stessa identità DOM (patch in place)');
      assert.ok(r.contenutoAggiornato, 'la patch ha davvero aggiornato il contenuto (il nome nuovo è a schermo)');
      assert.ok(r.rimosso, 'nodo tolto dallo stato: l\'elemento lascia il DOM');
    });

    await t.test('bundle esbuild: i moduli ESM migrati (app-audit, app-spare, app-management) girano nel browser reale', async () => {
      const r = await page.evaluate(() => {
        // Le funzioni provengono dal bundle (src/*.js → expose()).
        const exposed = typeof _applySpareHighlight === 'function' &&
          typeof _mgmtRow === 'function' && typeof _openMgmt === 'function';
        // ASSE B: openAuditLog/openSpareReport sono DELEGATE (voci menu Report via data-act) → non su window
        const delegatedGone = typeof window.openAuditLog === 'undefined' && typeof window.openSpareReport === 'undefined';
        // ASSE B: le azioni interne agli overlay Storia/Porte-libere sono delegate → fuori da window
        const reportFnsOffWin = ['exportAuditCsv', '_closeAuditLog', 'setAuditFilter',
          'spareExportCsv', '_closeSpareReport', 'setSpareHighlight'].every((n) => typeof window[n] === 'undefined');
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        // app-audit: legge win.state.auditLog (ponte) + t()/getLang() importati dai puri
        state.auditLog = [{ ts: Date.now(), action: 'device-add', target: 'SW-Core', user: 'tester' }];
        document.querySelector('[data-act="report-audit"]').click();   // apre l'overlay via event delegation
        const av = document.getElementById('audit-overlay');
        // app-spare: usa win.TYPES/_isLeafEndpoint/_frontPanelSfpGroups (ponte) +
        // buildSpareReport (import puro) sul default state (switch 24 porte).
        // UX: il report Porte libere e' ASSORBITO nella Dashboard → si lancia via l'azione
        // delegata overview-spare-report (CTA nel drill-down ③ Margine), non piu' dal menu.
        const _spareCta = document.createElement('button');
        _spareCta.dataset.act = 'overview-spare-report'; document.body.appendChild(_spareCta);
        _spareCta.click();   // -> openSpareReport via event delegation
        const sv = document.getElementById('spare-overlay');
        // ASSE B: wiring delegato degli overlay + drive di eventi REALI (se un handler
        // lancia, l'evaluate rigetta e il test fallisce → prova che la route delegata gira).
        const auditWired = !!av.querySelector('[data-act="audit-close"]') && !!av.querySelector('[data-act="audit-export"]')
          && !!av.querySelector('[data-input="audit-filter"]');
        const spareWired = !!sv.querySelector('[data-act="spare-close"]') && !!sv.querySelector('[data-act="spare-export"]')
          && !!sv.querySelector('[data-change="spare-highlight"]');
        const filt = av.querySelector('[data-input="audit-filter"]');
        filt.value = 'SW'; filt.dispatchEvent(new Event('input', { bubbles: true }));   // -> setAuditFilter
        const hl = sv.querySelector('[data-change="spare-highlight"]');
        hl.checked = true; hl.dispatchEvent(new Event('change', { bubbles: true }));      // -> setSpareHighlight
        hl.checked = false; hl.dispatchEvent(new Event('change', { bubbles: true }));     // ripristino
        // app-management: _mgmtRow legge win.nodeById/win.escapeHTML (ponte) e
        // costruisce l'URL primario protocollo+IP (https di default).
        const firstNode = (state.nodes || [])[0];
        const mgmtHtml = firstNode ? _mgmtRow('', '10.0.0.9', firstNode.id) : '';
        // ⭐ XSS memorizzato: `t()` non escapa i parametri, e `n.ip` finiva dentro data-tip="…"
        // cosi' com'era. Si PARSA l'HTML prodotto (non si cerca una sottostringa): un `"`
        // nell'IP deve restare TESTO dentro l'attributo, non aprire un elemento.
        const hostileIp = '"><img src=x onerror="window.__mgmtPwn=1">';
        const hostileDoc = new DOMParser().parseFromString('<div>' + _mgmtRow('', hostileIp, firstNode.id) + '</div>', 'text/html');
        const hostileTip = (hostileDoc.querySelector('.mgmt-open-btn') || { getAttribute: () => '' }).getAttribute('data-tip') || '';
        const hostile = {
          imgs: hostileDoc.querySelectorAll('img').length,
          onerror: hostileDoc.querySelectorAll('[onerror]').length,
          tipKeepsText: hostileTip.indexOf(hostileIp) >= 0,
        };
        return {
          exposed, hostile,
          auditVisible: !!av && av.style.display === 'flex',
          auditRow: av ? (av.querySelector('.audit-row') || {}).textContent || '' : '',
          spareVisible: !!sv && sv.style.display === 'flex',
          spareHasRows: !!sv && sv.querySelectorAll('.spare-row').length > 0,
          mgmtHtml,
          delegatedGone, reportFnsOffWin, auditWired, spareWired,
        };
      });
      assert.ok(r.exposed, 'le funzioni dei moduli migrati sono pubblicate su window dal bundle');
      assert.ok(r.delegatedGone, 'ASSE B: openAuditLog/openSpareReport ritirate dal ponte (voci menu Report via data-act)');
      assert.ok(r.reportFnsOffWin, 'ASSE B: azioni interne agli overlay Storia/Porte-libere ritirate da window (delegation)');
      assert.ok(r.auditWired, 'overlay Storia cablato via data-act/data-input (close/export/filter)');
      assert.ok(r.spareWired, 'overlay Porte-libere cablato via data-act/data-change (close/export/highlight)');
      assert.ok(r.auditVisible, 'la voce "Storia" del menu Report (data-act) apre l’overlay (render reale)');
      assert.match(r.auditRow, /SW-Core/, 'la riga audit legge state via il ponte e rende il target');
      assert.ok(r.spareVisible, 'la voce "Porte libere" del menu Report (data-act) apre l’overlay');
      assert.ok(r.spareHasRows, 'il report porte legge state+TYPES via il ponte e calcola le righe');
      assert.match(r.mgmtHtml, /mgmt-block/, '_mgmtRow rende il blocco Management');
      assert.match(r.mgmtHtml, /https:\/\/10\.0\.0\.9/, '_mgmtRow costruisce l’URL primario protocollo+IP via il ponte');
      assert.equal(r.hostile.imgs, 0, 'XSS: un IP ostile NON apre un elemento (era: <img> iniettato fuori da data-tip)');
      assert.equal(r.hostile.onerror, 0, 'XSS: nessun attributo di evento nato dall’IP');
      assert.ok(r.hostile.tipKeepsText, 'l’IP ostile resta TESTO nel tooltip: si vede, non si esegue');
    });

    await t.test('app-stack-ha migrato: setNodeHaPair propaga la simmetria nel browser reale', async () => {
      const r = await page.evaluate(() => {
        // I setter sono nel bundle (src/app-stack-ha.js → expose()). Leggono
        // win.nodeById/selId/TYPES/_ensureNodeSpec/propagateHaSymmetry/state.
        const exposed = typeof setNodeHaPair === 'function' && typeof removeNodeFromHa === 'function' &&
          typeof _defaultStackName === 'function';
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        // due firewall (tipo haEligible) — modello nodo minimale come negli smoke
        const fwA = { id: 'fwA', type: 'firewall', name: 'FW-A', x: 0, y: 0, w: 60, h: 40 };
        const fwB = { id: 'fwB', type: 'firewall', name: 'FW-B', x: 80, y: 0, w: 60, h: 40 };
        state.nodes.push(fwA, fwB);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        selType = 'node'; selId = 'fwA';
        setNodeHaPair('fwB', 'active', 'active-passive');   // A→B
        const a = nodeById('fwA'), b = nodeById('fwB');
        return {
          exposed,
          aPeer: a?.spec?.haPeer || null, aRole: a?.spec?.haRole || null,
          bPeer: b?.spec?.haPeer || null, bRole: b?.spec?.haRole || null,  // simmetria propagata
          slug: _defaultStackName({ hostname: 'Core01.lan' }),
        };
      });
      assert.ok(r.exposed, 'i setter stack/HA sono pubblicati su window dal bundle');
      assert.equal(r.aPeer, 'fwB', 'A punta a B (setter scrive spec via il ponte)');
      assert.equal(r.bPeer, 'fwA', 'B punta ad A: propagateHaSymmetry ha letto win.state.nodes');
      assert.equal(r.bRole, 'standby', 'il peer riceve il ruolo complementare (active→standby)');
      assert.equal(r.slug, 'stk-core01', '_defaultStackName slugifica hostname senza dominio');
    });

    await t.test('app-panel-skin migrato: sezione skin + fallback render nel browser reale', async () => {
      const r = await page.evaluate(() => {
        // Funzioni dal bundle (src/app-panel-skin.js → expose()). Leggono t (ponte
        // i18n), win.escapeHTML/_propsSectionIsOpen e win.parsePanelSkin (panel-skin.js).
        const exposed = typeof _panelSkinSectionHtml === 'function' &&
          typeof _resolveNodeSkin === 'function' && typeof _panelSkinRackHtml === 'function' &&
          typeof loadPanelSkinStore === 'function' && typeof assignNodeSkin === 'function';
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        const sw = { id: 'swSkin', type: 'switch', name: 'SW-1', brand: 'Cisco', model: 'C9300' };
        state.nodes.push(sw);
        // nodo senza skin: la sezione rende il dropdown "nessuna" e il rack html è '' (fallback)
        const sectionHtml = _panelSkinSectionHtml(sw);
        const rackHtml = _panelSkinRackHtml(sw);
        const resolved = _resolveNodeSkin(sw);

        // A1 (XSS stored): skin con handler on* BEN FORMATO (valido come XML, quindi
        // supera DOMParser). Non deve sopravvivere ne' all'anteprima (era innerHTML
        // grezzo) ne' al rack (ri-serializzava senza strip). Skin inline retro-compat.
        const swMal = { id: 'swMal', type: 'switch', name: 'SW-2',
          panelSkin: { face: 'front', viewBox: '0 0 10 10',
            ports: [{ id: 'port-1', kind: 'port', num: 1 }],
            svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">'
               + '<rect id="port-1" onload="window.__xss=1" width="10" height="10"/></svg>' } };
        state.nodes.push(swMal);
        const malSection = _panelSkinSectionHtml(swMal);
        const malRack = _panelSkinRackHtml(swMal);

        return {
          exposed,
          sectionHasSelect: sectionHtml.indexOf('skin-assign') >= 0 && sectionHtml.indexOf('skin') >= 0,   // ASSE B: ex onchange="assignNodeSkin(this.value)" → data-change="skin-assign"
          rackFallback: rackHtml === '',          // niente skin → fallback al layout generato
          resolvedNull: resolved === null,
          malPreviewClean: malSection.indexOf('onload') === -1 && malSection.indexOf('__xss') === -1,
          malRackClean: malRack.indexOf('onload') === -1 && malRack.indexOf('__xss') === -1,
          malRackRendered: malRack.indexOf('port-1') !== -1,   // la skin rende comunque, sanitizzata
        };
      });
      assert.ok(r.exposed, 'le funzioni panel-skin sono pubblicate su window dal bundle');
      assert.ok(r.sectionHasSelect, '_panelSkinSectionHtml rende il dropdown (legge t + win.escapeHTML via ponte)');
      assert.ok(r.rackFallback, '_panelSkinRackHtml ritorna \'\' senza skin (fallback al layout generato)');
      assert.ok(r.resolvedNull, '_resolveNodeSkin → null per nodo senza skin');
      assert.ok(r.malPreviewClean, 'A1: l\'anteprima skin NON contiene handler on* (sink XSS stored chiuso)');
      assert.ok(r.malRackClean, 'A1: il rack NON re-serializza handler on* dalla skin');
      assert.ok(r.malRackRendered, 'A1: la skin viene comunque resa (sanitizzata, non svuotata)');
    });

    await t.test('app-l3 migrato: report L3 + badge gateway + SVI nel browser reale', async () => {
      // Copertura spostata qui dallo smoke (test/smoke-app.test.js) dopo la migrazione
      // di app-l3 al bundle: lo stub-DOM dello smoke non carica /dist/app.bundle.js.
      const r = await page.evaluate(() => {
        const exposed = typeof _l3GatewayNodeIds === 'function' &&
          typeof _l3SviSectionHtml === 'function';
        // ASSE B: openL3Report è DELEGATA (voce "Mappa L3" del menu Report via data-act) → non su window
        const delegatedGone = typeof window.openL3Report === 'undefined';
        // ASSE B: le azioni interne al report L3 (chiudi/export/scelta gateway) sono delegate → fuori da window
        const l3FnsOffWin = ['l3ExportCsv', '_closeL3Report', 'updateVlanGatewayNode'].every((n) => typeof window[n] === 'undefined');
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        // Il router è DUAL-STACK: dichiara un IPv4 e un IPv6, come ogni apparato
        // che instrada davvero due famiglie.
        const rt = { id: 'l3rt', type: 'router', name: 'GW', x: 0, y: 0, w: 60, h: 40,
          ip: '192.168.50.1', ip6: '2001:db8:0:50::1', ports: 8 };
        state.nodes.push(rt);
        state.vlanColors[50] = '#00d4ff'; state.vlanNames[50] = 'Test';
        // La rete si dichiara in `ipam.prefixes[]`, che è l'autorità (schemaVersion 2):
        // scriverla come campo della VLAN è la forma legacy, e la migrazione ha il
        // suo test dedicato (test/ipam-prefix-migration.test.js). Qui interessa il
        // report. ⚠️ Niente _migrateState DOPO aver inserito il nodo: rinumera gli
        // id non canonici (l3rt → rt1) e il test finirebbe a cercare un altro nodo.
        // Due prefissi sulla STESSA VLAN = dual-stack. Il gateway v6 è scritto in
        // forma estesa e maiuscola, diversa da quella del device: è lo stesso
        // indirizzo, e il confronto dev'essere canonico per accorgersene.
        state.ipam.prefixes.push(
          { cidr: '192.168.50.0/24', vlan: 50, gateway: '192.168.50.1' },
          { cidr: '2001:db8:0:50::/64', vlan: 50, gateway: '2001:DB8:0:50:0:0:0:1' });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const ids = _l3GatewayNodeIds();                 // legge win.buildL3Report + win._parseCidrInfo via ponte
        const svi = _l3SviSectionHtml('l3rt');
        // UX: report L3/Gateway ASSORBITO nella Dashboard → azione delegata overview-l3-report
        // (CTA nel drill-down del tile Gateway), non piu' dal menu header.
        const _l3Cta = document.createElement('button');
        _l3Cta.dataset.act = 'overview-l3-report'; document.body.appendChild(_l3Cta);
        _l3Cta.click();   // -> openL3Report via event delegation
        const ov = document.getElementById('l3-overlay');
        const l3Wired = !!ov && !!ov.querySelector('[data-act="l3-close"]') && !!ov.querySelector('[data-act="l3-export"]');
        const rep = _l3Compute(false);
        const res = {
          exposed,
          delegatedGone, l3FnsOffWin, l3Wired,
          isL3: ids.has('l3rt'),
          sviVlan: svi.indexOf('VLAN 50') >= 0,
          overlayVisible: !!ov && ov.style.display === 'flex',
          overlayHasVlan: !!ov && ov.textContent.indexOf('VLAN 50') >= 0,
          // IPv6: due righe per la VLAN dual-stack, e il gateway v6 agganciato al
          // router benché scritto in una forma diversa da quella del device.
          netRows: rep.rows.filter((x) => x.cidr).map((x) => x.cidr),
          v6Node: (rep.rows.find((x) => x.cidr === '2001:db8:0:50::/64') || {}).nodeId,
          overlayHasV6: !!ov && ov.textContent.indexOf('2001:db8:0:50::/64') >= 0,
          sviHasBoth: svi.indexOf('192.168.50.0/24') >= 0 && svi.indexOf('2001:db8:0:50::/64') >= 0,
        };
        // pulizia via CLICK REALE delegato (data-act="l3-close"): non coprire il rack ai test successivi
        const clBtn = ov && ov.querySelector('[data-act="l3-close"]');
        if (clBtn) clBtn.click();
        res.closedByClick = !!ov && ov.style.display === 'none';
        return res;
      });
      assert.ok(r.exposed, 'le funzioni L3 sono pubblicate su window dal bundle');
      assert.ok(r.delegatedGone, 'ASSE B: openL3Report ritirata dal ponte (voce "Mappa L3" del menu Report via data-act)');
      assert.ok(r.l3FnsOffWin, 'ASSE B: chiudi/export/gateway del report L3 ritirati da window (delegation)');
      assert.ok(r.l3Wired, 'report L3 cablato via data-act (close/export)');
      assert.ok(r.closedByClick, 'click delegato su "chiudi" (data-act="l3-close") nasconde l’overlay L3');
      assert.ok(r.isL3, '_l3GatewayNodeIds riconosce il router come gateway (auto per IP) via il ponte');
      assert.ok(r.sviVlan, '_l3SviSectionHtml elenca VLAN 50 nel pannello device');
      assert.ok(r.overlayVisible, 'la voce "Mappa L3" del menu Report (data-act) apre l’overlay');
      assert.ok(r.overlayHasVlan, 'l’overlay L3 rende la riga VLAN 50');
      // IPv6 nel browser reale, col bundle vero: una riga PER RETE.
      assert.deepEqual(r.netRows, ['192.168.50.0/24', '2001:db8:0:50::/64'],
        'la VLAN dual-stack produce due righe, ordinate per spazio degli indirizzi');
      assert.equal(r.v6Node, 'l3rt',
        'il gateway IPv6 aggancia il router via node.ip6, anche scritto in forma estesa/maiuscola');
      assert.ok(r.overlayHasV6, 'l’overlay mostra il prefisso IPv6, che prima non ci arrivava');
      assert.ok(r.sviHasBoth, 'la sezione SVI del device elenca ENTRAMBE le reti che instrada');
    });

    await t.test('igiene IPAM: lo stesso IP in due VRF dichiarate NON è un duplicato (e si dice), nella stessa VRF sì', async () => {
      // Il caso vero: due firewall di due clienti sulla stessa 172.16.0.1, e due server nella STESSA VRF sulla
      // 10.0.0.5. L'indirizzo si lega all'apparato per `source.deviceId` (come lo scrive l'import NetBox) e la VRF
      // si legge da `ipam.addresses[]`. Dal bundle vero: il vecchio controllo accusava anche i primi due.
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        const mk = (id, name, ip, deviceId) => ({ id, type: 'router', name, x: 0, y: 0, w: 60, h: 40, ip, ports: 4, source: { deviceId } });
        state.nodes.push(mk('vrfa', 'FW-CLIENTE-A', '172.16.0.1', 11), mk('vrfb', 'FW-CLIENTE-B', '172.16.0.1', 12),
                         mk('vrfc', 'SRV-ALFA', '10.0.0.5', 13), mk('vrfd', 'SRV-BETA', '10.0.0.5', 14));
        // Un IP di PORTA (un'interfaccia routed) si lega alla porta, anche su un apparato senza `source`: due router
        // con lo stesso 10.8.8.8 su una loro interfaccia, in due VRF.
        const nodoSenzaRef = (id, name) => ({ id, type: 'router', name, x: 0, y: 0, w: 60, h: 40, ports: 4 });
        state.nodes.push(nodoSenzaRef('vrfe', 'RT-NORD'), nodoSenzaRef('vrff', 'RT-SUD'));
        state.ports['vrfe-1'] = Object.assign(state.ports['vrfe-1'] || {}, { ip: '10.8.8.8' });
        state.ports['vrff-1'] = Object.assign(state.ports['vrff-1'] || {}, { ip: '10.8.8.8' });
        state.ipam.addresses = [
          { address: '10.8.8.8/24', portId: 'vrfe-1', vrfId: 3, vrfName: 'RETE-X' },
          { address: '10.8.8.8/24', portId: 'vrff-1', vrfId: 4, vrfName: 'RETE-Y' },
          { address: '172.16.0.1/24', deviceId: '11', vrfId: 1, vrfName: 'CLIENTE-A' },
          { address: '172.16.0.1/24', deviceId: '12', vrfId: 2, vrfName: 'CLIENTE-B' },
          { address: '10.0.0.5/24', deviceId: '13', vrfId: 7, vrfName: 'COMUNE' },
          { address: '10.0.0.5/24', deviceId: '14', vrfId: 7, vrfName: 'COMUNE' },
        ];
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const _cta = document.createElement('button');
        _cta.dataset.act = 'overview-l3-report'; document.body.appendChild(_cta);
        _cta.click();
        const ov = document.getElementById('l3-overlay');
        const hyg = ov ? ov.querySelector('.l3-hygiene') : null;
        const res = { text: hyg ? hyg.textContent : '', hasHygiene: !!hyg };
        const clBtn = ov && ov.querySelector('[data-act="l3-close"]');
        if (clBtn) clBtn.click();
        return res;
      });
      assert.ok(r.hasHygiene, 'la sezione «Igiene IPAM» c\'è (un duplicato vero e una nota a parte)');
      assert.ok(!/IP 172\.16\.0\.1 su più device|IP 172\.16\.0\.1 on multiple devices/.test(r.text),
        'due VRF diverse: nessuna accusa di duplicato sulla 172.16.0.1: ' + r.text);
      assert.ok(/172\.16\.0\.1/.test(r.text) && /CLIENTE-A/.test(r.text) && /CLIENTE-B/.test(r.text),
        'ma si dice, coi nomi delle VRF: «ce n\'erano e li ho giudicati normali»: ' + r.text);
      assert.ok(/IP 10\.0\.0\.5 (su più device|on multiple devices)/.test(r.text),
        'la STESSA VRF resta un duplicato vero: ' + r.text);
      assert.ok(!/IP 10\.8\.8\.8 (su più device|on multiple devices)/.test(r.text),
        'l\'IP di PORTA si lega alla porta: due VRF diverse, nessuna accusa: ' + r.text);
      assert.ok(/10\.8\.8\.8/.test(r.text) && /RETE-X/.test(r.text) && /RETE-Y/.test(r.text),
        'e anche quello si dice, coi nomi: ' + r.text);
    });

    await t.test('igiene VLAN: una VLAN in uso che il piano non dichiara arriva a schermo', async () => {
      // Prima non c'era NESSUN segnale: un apparato poteva portare la VLAN 30 e il
      // piano non nominarla mai. La regola sta nei test puri di lib/ipam-audit.js;
      // qui si chiude la catena — raccolta dal documento, audit, riga nel report —
      // perché il pezzo in mezzo (il modello che costruisce l'app) non lo vede
      // nessun test puro, e se smettesse di raccogliere uscirebbe «tutto a posto».
      const r = await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'sw1', type: 'switch', name: 'CORE', rackId: state.currentRack,
          rackU: 1, sizeU: 1, ports: 8 });
        // Il piano dichiara la 10 e basta. Sul filo, la porta 2 misura la 30.
        state.ipam.prefixes.push({ cidr: '10.0.10.0/24', vlan: 10 });
        state.ports['sw1-1'] = { vlan: 10 };
        state.ports['sw1-2'] = { vlan: 30 };
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const cta = document.createElement('button');
        cta.dataset.act = 'overview-l3-report'; document.body.appendChild(cta);
        cta.click();
        const ov = document.getElementById('l3-overlay');
        const hyg = ov && ov.querySelector('.l3-hygiene');
        const txt = hyg ? hyg.textContent : '';
        const res = {
          sezione: !!hyg,
          dice30: txt.indexOf('VLAN 30') >= 0,
          diceChi: txt.indexOf('CORE') >= 0,
          tace10: txt.indexOf('VLAN 10') < 0,
        };
        const cl = ov && ov.querySelector('[data-act="l3-close"]');
        if (cl) cl.click();
        cta.remove();
        return res;
      });
      assert.ok(r.sezione, 'la sezione «igiene» compare quando c\'è qualcosa da dire');
      assert.ok(r.dice30, 'la VLAN usata e mai dichiarata arriva fino alla riga del report');
      assert.ok(r.diceChi, 'e la riga nomina chi la porta, che è da dove si va a guardare');
      assert.ok(r.tace10, 'la VLAN dichiarata nel piano NON viene accusata');
    });

    await t.test('app-drift-adopt migrato: candidati + creazione nodi + dedup nel browser reale', async () => {
      // Copertura spostata dallo smoke. Esercita anche il var-ify di _driftReport:
      // il modulo (bundle) legge win._driftReport che impostiamo qui dalla pagina.
      const r = await page.evaluate(() => {
        const exposed = typeof openAdoptModal === 'function' && typeof _adoptCandidates === 'function' &&
          typeof _adoptCreateNodes === 'function';
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        // drift report finto su window (var condivisa): due MAC non documentati
        _driftReport = { undocumented: [
          { key: 'dev:1', sig: '1', mac: 'AA:BB:CC:00:00:01', label: 'vista su Sw1 · Gi0/3', cls: 'infra', vlan: 10 },
          { key: 'dev:2', sig: '2', mac: '11:22:33:44:55:66', label: 'vista su Sw1 · Gi0/4', cls: 'endpoint', vlan: 20 },
        ], counts: { undocumented: 1, undocumentedEndpoint: 1 } };
        const cands = _adoptCandidates();                 // legge win._driftReport + win.buildAdoptCandidates
        openAdoptModal();                                 // costruisce overlay + tabella
        const ov = document.getElementById('adopt-overlay');
        // ASSE B: modale Adotta cablato via delegation; le 3 azioni interne fuori da window
        const adoptWired = !!ov && !!ov.querySelector('[data-act="adopt-close"]')
          && !!ov.querySelector('[data-act="adopt-apply"]') && !!ov.querySelector('[data-change="adopt-selall"]');
        const adoptFnsOffWin = ['_closeAdoptModal', '_adoptToggleAll', 'adoptApply'].every((n) => typeof window[n] === 'undefined');
        // "seleziona tutti" via evento change REALE delegato → _adoptToggleAll spunta le righe
        const selAll = ov && ov.querySelector('#adopt-all');
        if (selAll) { selAll.checked = true; selAll.dispatchEvent(new Event('change', { bubbles: true })); }
        const allRowsChecked = !!ov && [...ov.querySelectorAll('#adopt-tbody .adopt-chk')].length > 0
          && [...ov.querySelectorAll('#adopt-tbody .adopt-chk')].every((c) => c.checked);
        const before = state.nodes.length;
        const res = _adoptCreateNodes([
          { cand: cands[0], type: 'switch' },
          { cand: cands[1], type: 'pc' },
        ], false);                                        // autoLink off (nessuna FDB nel test)
        const after = state.nodes.length;
        const res2 = _adoptCreateNodes([{ cand: cands[0], type: 'switch' }], false);  // dedup
        if (ov) ov.style.display = 'none';                // pulizia
        return {
          exposed, cands: cands.length, added: res.added, delta: after - before,
          dedup: res2.skipped, overlayRendered: !!ov && ov.querySelectorAll('.adopt-row').length === 2,
          adoptWired, adoptFnsOffWin, allRowsChecked,
        };
      });
      assert.ok(r.exposed, 'le funzioni adopt (openAdoptModal/_adoptCandidates/_adoptCreateNodes) sono su window');
      assert.ok(r.adoptWired, 'ASSE B: modale Adotta cablato via data-act/data-change (close/apply/selall)');
      assert.ok(r.adoptFnsOffWin, 'ASSE B: _closeAdoptModal/_adoptToggleAll/adoptApply ritirate da window (delegation)');
      assert.ok(r.allRowsChecked, 'change reale su #adopt-all (delegation) → _adoptToggleAll spunta tutte le righe');
      assert.equal(r.cands, 2, '_adoptCandidates legge win._driftReport (var-ify) → 2 candidati');
      assert.equal(r.added, 2, '_adoptCreateNodes aggiunge 2 nodi via il ponte');
      assert.equal(r.delta, 2, 'state.nodes cresce di 2');
      assert.equal(r.dedup, 1, 'dedup: il MAC già adottato viene saltato');
      assert.ok(r.overlayRendered, 'openAdoptModal rende 2 righe nella tabella');
    });

    await t.test('app-drift-adopt: un MAC che è già una VM di un host non si adotta come nodo', async () => {
      // La Verifica non lo propone (i MAC delle VM sono deviceSigs), ma chi adotta da una lista di candidati
      // (lease DHCP, FDB) non passa da lì: l'indice «esiste già?» deve conoscere le VM anche qui.
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          state.nodes.length = 0; state.links.length = 0; state.ports = {};
          state.nodes.push({ id: 'lab', type: 'homelab', name: 'NUC-01', x: 200, y: 120, ports: 1, mac: 'AA:BB:CC:00:00:01',
            vms: [{ id: 'v1', name: 'UNL', nics: [{ id: 'nic1', ip: '192.168.1.234', mac: '50:23:5F:00:2B:00' }] }] });
          if (typeof _invalidateIdx === 'function') _invalidateIdx();
          const res = _adoptCreateNodes([
            { cand: { mac: '50-23-5f-00-2b-00', ip: '192.168.1.234', hostname: 'UNL' }, type: 'pc' },
            { cand: { mac: '11:22:33:44:55:66', ip: '192.168.1.88', hostname: 'altro' }, type: 'pc' },
          ], false);
          return { ok: true, added: res.added, skipped: res.skipped, nodes: state.nodes.map(n => n.id), tileForVm: state.nodes.filter(n => n.ip === '192.168.1.234').length };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore: ' + r.err);
      assert.equal(r.skipped, 1, 'il MAC della VM è già documentato: saltato');
      assert.equal(r.added, 1, 'l\'altro, che non c\'è, viene adottato');
      assert.equal(r.tileForVm, 0, 'nessun tile accanto alla VM');
    });

    await t.test('Topologia (crawl): un apparato già documentato come VM non diventa un tile', async () => {
      const ROTTA = '**/api/discover/topology';
      await page.route(ROTTA, async (route) => {
        const ev = [
          { type: 'found', total: 1, device: { ip: '192.168.1.234', hostname: 'UNL', mac: '50:23:5F:00:2B:00', descr: 'Linux UNL 5.4', depth: 1 } },
          { type: 'found', total: 2, device: { ip: '192.168.1.88', hostname: 'sw-nuovo', mac: '11:22:33:44:55:66', descr: 'switch', depth: 1 } },
          { type: 'done', total: 2 },
        ];
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body: ev.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('') });
      });
      try {
        const r = await page.evaluate(async () => {
          try {
            state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
            state.nodes.length = 0; state.links.length = 0; state.ports = {};
            state.nodes.push({ id: 'lab', type: 'homelab', name: 'MacPro5,1', x: 200, y: 120, ports: 1, mac: 'E8:06:88:CB:DC:AA', ip: '192.168.1.150',
              vms: [{ id: 'v1', name: 'UNL', nics: [{ id: 'nic1', ip: '192.168.1.234', mac: '50:23:5F:00:2B:00' }] }] });
            if (typeof _invalidateIdx === 'function') _invalidateIdx();
            openTopoCrawl();
            document.getElementById('td-seed').value = '192.168.1.1';
            document.querySelector('[data-act="topo-crawl-run"]').click();
            let tries = 0;
            while ((document.querySelectorAll('#td-tbody tr').length < 2 || document.getElementById('td-import-btn').style.display === 'none') && tries++ < 80) {
              await new Promise(res => setTimeout(res, 50));
            }
            const rows = document.querySelectorAll('#td-tbody tr').length;
            const t0 = document.querySelectorAll('.toast-msg').length;
            const before = state.nodes.length;
            document.querySelector('[data-act="topo-crawl-import"]').click();
            const toast = [...document.querySelectorAll('.toast-msg')].slice(t0).map(e => e.textContent).join(' | ');
            return { ok: true, rows, before, after: state.nodes.length,
              tileForVm: state.nodes.filter(n => n.ip === '192.168.1.234').length,
              newOne: state.nodes.filter(n => n.ip === '192.168.1.88').length, toast };
          } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
        });
        assert.ok(r.ok, 'nessun errore: ' + r.err);
        assert.equal(r.rows, 2, 'la tabella del crawl ha le due righe');
        assert.equal(r.tileForVm, 0, 'NESSUN tile con l\'IP della VM');
        assert.equal(r.newOne, 1, 'l\'apparato davvero nuovo viene importato');
        assert.equal(r.after, r.before + 1);
        assert.ok(/VM/.test(r.toast), 'l\'esito lo dice: ' + r.toast);
      } finally {
        await page.unroute(ROTTA);
      }
    });

    await t.test('«Questa macchina c\'è già?» è UNA funzione: adozione, vicino LLDP/CDP e assorbimento guardano MAC, nome e indirizzo della riga', async () => {
      // Ogni percorso decideva da sé quali campi guardare, e ognuno ne dimenticava uno: l'adozione cercava la VM per solo MAC
      // (una VM con IP o nome e senza MAC veniva creata una seconda volta, tile accanto), il vicino LLDP/CDP controllava solo i
      // nodi (la VM tornava come tile a OGNI Sync), l'assorbimento non portava il nome.
      const PVE = () => ({ id: 'pve', type: 'homelab', name: 'PVE', x: 200, y: 120, ports: 1, mac: 'AA:BB:CC:00:00:01', ip: '10.0.0.2', vms: [
        { id: 'dc', name: 'dc01', nics: [{ id: 'nic1', ip: '10.0.0.5' }] },     // conosciuta per IP (e nome), senza MAC
        { id: 'solo', name: 'plex', nics: [] },                                   // conosciuta per il solo nome
      ] });
      // ── l'adozione dalla Verifica ──
      await ripartiDa([PVE()]);
      const ad = await page.evaluate(() => {
        const res = _adoptCreateNodes([
          { cand: { mac: 'AA:BB:CC:DD:EE:01', ip: '10.0.0.5', hostname: 'dc01' }, type: 'pc' },     // la VM dc01 (IP+nome, senza MAC)
          { cand: { mac: 'AA:BB:CC:DD:EE:02', ip: '10.0.0.77', hostname: 'dc01' }, type: 'pc' },    // un server fisico omonimo, altro indirizzo
          { cand: { mac: 'AA:BB:CC:DD:EE:03', ip: '10.0.0.99', hostname: 'altro' }, type: 'pc' },   // sconosciuto
        ], false);
        return { added: res.added, skipped: res.skipped, ips: state.nodes.filter((n) => n.type === 'pc').map((n) => n.ip).sort() };
      });
      assert.deepEqual([ad.added, ad.skipped], [2, 1], 'l\'adozione salta la VM (IP+nome, senza MAC) e adotta il server omonimo con un altro indirizzo');
      assert.deepEqual(ad.ips, ['10.0.0.77', '10.0.0.99'], 'nessun tile con l\'IP della VM');

      // ── il vicino LLDP/CDP che e' una VM documentata ──
      await ripartiDa([PVE(), { id: 'e2eSw', type: 'switch', name: 'E2E SW', rackId: null, ports: 24 }]);
      const POLL = [{ nodeId: 'e2eSw', fdbTable: {}, suggestedSharedSegments: [], neighbors: [
        { localPort: 'Gi1', remoteDevice: 'dc01', remoteMac: '', remoteIP: '10.0.0.5', protocol: 'LLDP' },                          // la VM, per indirizzo
        { localPort: 'Gi2', remoteDevice: 'plex', remoteMac: 'aa:00:00:00:20:02', remoteIP: '', protocol: 'LLDP' },                 // la VM, per solo nome
        { localPort: 'Gi3', remoteDevice: 'altro-sw', remoteMac: 'aa:00:00:00:20:03', remoteIP: '10.0.0.88', protocol: 'LLDP' },    // uno nuovo
      ] }];
      await page.evaluate(() => { for (const k of [1, 2, 3]) state.ports['e2eSw-' + k] = { ifName: 'Gi' + k }; _invalidateIdx(); });
      const mat = await page.evaluate((poll) => {
        const r1 = materializeTopologyNodes(poll);
        const r2 = materializeTopologyNodes(poll);
        return { first: r1.nodes, second: r2.nodes, names: state.nodes.filter((n) => n.inferred).map((n) => n.hostname).sort() };
      }, POLL);
      assert.equal(mat.first, 1, 'nasce solo il vicino nuovo: le due VM documentate non si ricreano');
      assert.deepEqual(mat.names, ['altro-sw']);
      assert.equal(mat.second, 0, 'e al giro dopo (anche quello del monitoraggio automatico) niente di nuovo');

      // ── l'assorbimento guarda anche il NOME ──
      await ripartiDa([PVE(),
        { id: 't1', type: 'pc', name: 'dc01', x: 60, y: 60, ports: 1 },                                                 // solo il nome, come la VM
        { id: 't2', type: 'pc', name: 'dc01', x: 60, y: 160, ports: 1, ip: '10.0.0.77', mac: 'AA:BB:CC:DD:EE:02' },    // omonimo ma ALTRO indirizzo
        { id: 't3', type: 'pc', name: 'diverso', x: 60, y: 260, ports: 1, ip: '10.0.0.5' }]);                          // altro nome, stesso IP
      const ab = await page.evaluate(() => ({ t1: absorbNodeAsVm('t1', 'pve'), t3: absorbNodeAsVm('t3', 'pve'), t2: absorbNodeAsVm('t2', 'pve'), vms: nodeById('pve').vms.length }));
      assert.equal(ab.t1, false, 'lo stesso nome di una VM (nessun indirizzo che la smentisca): rifiutato');
      assert.equal(ab.t3, false, 'lo stesso IP: rifiutato, come prima');
      assert.equal(ab.t2, true, 'un omonimo con un altro indirizzo e\' un\'altra macchina: si assorbe');
      assert.equal(ab.vms, 3);
    });

    await t.test('Scopri e crawl: un import di sole righe «già VM» non lascia un punto di annulla né sporca; il match per solo nome lo dice', async () => {
      // pushHistory() all'inizio dell'import e markDirty() alla fine scattavano anche quando tutte le righe erano «già VM»: Annulla
      // acceso a vuoto e il documento da salvare per niente. Il tooltip di una riga trovata per il solo nome dice che e' solo per nome.
      const LAB = () => ({ id: 'lab', type: 'homelab', name: 'MacPro5,1', x: 200, y: 120, ports: 1, mac: 'E8:06:88:CB:DC:AA', ip: '192.168.1.150', vms: [
        { id: 'v1', name: 'UNL', nics: [{ id: 'nic1', ip: '192.168.1.234', mac: '50:23:5F:00:2B:00' }] },
        { id: 'solo', name: 'plex', nics: [] }] });
      await ripartiDa([LAB()]);
      const r = await page.evaluate(async () => {
        openDiscovery();
        window._discResults = [
          { ip: '192.168.1.234', mac: '50:23:5f:00:2b:00', hostname: 'UNL', alive: true, deviceClass: 'pc', vendor: '', sources: [{ id: 'arp', label: 'ARP' }], confidence: { score: 80, level: 'high' } },
          { ip: '192.168.1.60', hostname: 'plex', alive: true, deviceClass: 'pc', vendor: '', sources: [{ id: 'arp', label: 'ARP' }], confidence: { score: 80, level: 'high' } },
        ];
        _discRenderTable();
        const tips = [...document.querySelectorAll('#disc-tbody tr.disc-r')].map((tr) => { const det = [...document.querySelectorAll('#disc-tbody tr.disc-det-row')].find((d) => d.dataset.for === tr.dataset.key); const b = tr.querySelector('.disc-badge[class*="rec-"]') || (det && det.querySelector('.disc-badge[class*="rec-"]')); return { cls: b ? b.className : '', tip: b ? (b.getAttribute('data-tip') || '') : '' }; });
        document.querySelectorAll('#disc-tbody .disc-chk').forEach((c) => { c.checked = true; });
        _history = []; _histIdx = -1; _clearDirty(); _updateHistoryBtns();
        const before = state.nodes.length;
        await importDiscovered();
        return { tips, before, after: state.nodes.length, punti: _history.length, daSalvare: !!_isDirty, undo: !document.getElementById('btn-undo').disabled };
      });
      assert.equal(r.after, r.before, 'niente di nuovo');
      assert.deepEqual([r.punti, r.daSalvare, r.undo], [0, false, false], 'Scopri, sole righe «già VM»: nessun punto di annulla, niente da salvare');
      assert.ok(r.tips[0].cls.includes('rec-same') && r.tips[1].cls.includes('rec-same'), 'entrambe «Già presente»: ' + JSON.stringify(r.tips));
      assert.ok(!/stesso nome|same name/.test(r.tips[0].tip), 'quella confermata da MAC e IP NON dice «solo per nome»');
      assert.ok(/stesso nome|same name/.test(r.tips[1].tip), 'quella per solo nome lo dice: ' + r.tips[1].tip);
      // controllo positivo: con una riga davvero nuova, UN punto e da salvare
      const c = await page.evaluate(async () => {
        openDiscovery();
        window._discResults = [{ ip: '192.168.1.99', mac: 'EC:71:DB:11:22:33', hostname: 'nuovo-pc', alive: true, deviceClass: 'pc', vendor: '', sources: [{ id: 'arp', label: 'ARP' }], confidence: { score: 80, level: 'high' } }];
        _discRenderTable();
        document.querySelectorAll('#disc-tbody .disc-chk').forEach((x) => { x.checked = true; });
        _history = []; _histIdx = -1; _clearDirty();
        await importDiscovered();
        return { punti: _history.length, daSalvare: !!_isDirty, nodi: state.nodes.filter((n) => n.ip === '192.168.1.99').length };
      });
      assert.deepEqual(c, { punti: 1, daSalvare: true, nodi: 1 }, 'una riga nuova: un punto, da salvare');

      // lo stesso per l'import del crawl
      const ROTTA = '**/api/discover/topology';
      await page.route(ROTTA, async (route) => {
        const ev = [
          { type: 'found', total: 1, device: { ip: '192.168.1.234', hostname: 'UNL', mac: '50:23:5F:00:2B:00', descr: 'Linux UNL 5.4', depth: 1 } },
          { type: 'done', total: 1 },
        ];
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body: ev.map((e) => 'data: ' + JSON.stringify(e) + '\n\n').join('') });
      });
      try {
        await ripartiDa([LAB()]);
        const k = await page.evaluate(async () => {
          openTopoCrawl();
          document.getElementById('td-seed').value = '192.168.1.1';
          document.querySelector('[data-act="topo-crawl-run"]').click();
          let tries = 0;
          while ((document.querySelectorAll('#td-tbody tr').length < 1 || document.getElementById('td-import-btn').style.display === 'none') && tries++ < 80) await new Promise((res) => setTimeout(res, 50));
          _history = []; _histIdx = -1; _clearDirty(); _updateHistoryBtns();
          const before = state.nodes.length;
          document.querySelector('[data-act="topo-crawl-import"]').click();
          return { rows: document.querySelectorAll('#td-tbody tr').length, before, after: state.nodes.length, punti: _history.length, daSalvare: !!_isDirty };
        });
        assert.equal(k.rows, 1);
        assert.equal(k.after, k.before, 'niente di nuovo');
        assert.deepEqual([k.punti, k.daSalvare], [0, false], 'crawl, sole righe «già VM»: nessun punto di annulla, niente da salvare');
      } finally {
        await page.unroute(ROTTA);
      }
    });

    await t.test('app-drift migrato: snapshot DOC + render pannello + azioni 1-click nel browser reale', async () => {
      // Copertura della glue Drift (ex lib/app-drift.js) nel bundle ESM. Esercita:
      //  • _driftBuildDocSnapshot (precedenza override statusOvr/vlanOvr);
      //  • _renderDriftReport che legge win._driftReport (var cross-boundary,
      //    scritta qui dalla pagina) e popola l'overlay;
      //  • driftIgnore (persistenza in state.driftIgnores + drop riga);
      //  • driftApplyDoc (allinea state.ports alla realtà, rimuove gli override);
      //  • _closeDriftReport (overlay nascosto → non copre i test rack seguenti).
      const r = await page.evaluate(() => {
        const exposed = ['runDriftCheck', '_driftBuildDocSnapshot', '_driftBuildSnmpSnapshot',
          '_renderDriftReport']
          .every((f) => typeof window[f] === 'function');
        // ASSE B: le 7 azioni 1-click del pannello Drift sono ritirate da window
        // (template dinamico → data-act/data-change, event delegation).
        const driftFnsOffWin = ['driftIgnore', 'driftApplyDoc', 'driftInvestigate', 'driftApplyIpChange',
          '_driftScanNetwork', '_closeDriftReport', 'setDriftShowEndpoints']
          .every((n) => typeof window[n] === 'undefined');
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        // Elementi PASSIVI senza IP (es. presa a muro) con un MAC stampato a valle
        // dal Sync NON sono verificabili → fuori dall'audit di presenza (doc.macs):
        // non rispondono a ping/SNMP/ARP, finirebbero sempre "assenti". Un device
        // ATTIVO con MAC invece c'è. (regressione: wall port marcata "assente".)
        state.nodes.push({ id: 'wp9', type: 'wallport', name: 'WP-9', x: 10, y: 10, ports: 1, mac: 'AA:BB:CC:DD:EE:01' });
        state.nodes.push({ id: 'pc9', type: 'pc', name: 'PC-9', x: 20, y: 20, ports: 1, mac: 'AA:BB:CC:DD:EE:02' });
        // DOC snapshot: un link con override su una porta → il diff engine deve
        // vedere i valori override, non i base.
        state.links = [{ id: 'lk1', src: 'sw1-1', dst: 'sw2-1' }];
        state.ports['sw1-1'] = { status: 'down', statusOvr: 'active', vlan: 1, vlanOvr: 99 };
        const doc = _driftBuildDocSnapshot();
        const _macSet = new Set((doc.macs || []).map((m) => String(m.mac).toUpperCase()));
        const wallportExcluded = !_macSet.has('AA:BB:CC:DD:EE:01');
        const activeMacIncluded = _macSet.has('AA:BB:CC:DD:EE:02');
        const snmp = _driftBuildSnmpSnapshot(doc);   // non deve lanciare (FDB vuota → {})
        // Report finto su window (var condivisa col modulo): una riga per categoria.
        _driftReport = {
          consistent: [],
          stateDrift: [{ key: 'sd:1', label: 'Sw1 / P1', patch: { pid: 'sw1-1', status: 'active', speed: 1000, vlan: 99 }, diffs: [{ field: 'status', doc: 'down', real: 'active' }] }],
          macOrphan: [{ key: 'mo:1', label: 'Vecchio PC', mac: 'AA:BB:CC:00:00:09' }],
          undocumented: [{ key: 'ud:1', mac: '11:22:33:44:55:66', label: 'vista su Sw1 · Gi0/4', cls: 'infra', vlan: 20 }],
          ghostCable: [{ key: 'gc:1', label: 'Sw1 ↔ Sw2', downStreak: 3 }],
          counts: { consistent: 0, stateDrift: 1, macOrphan: 1, undocumented: 1, undocumentedEndpoint: 0, ghostCable: 1 },
        };
        _renderDriftReport();
        const ov = document.getElementById('drift-overlay');
        const rowsRendered = ov ? ov.querySelectorAll('.drift-row').length : 0;
        // ignora il MAC orfano via CLICK REALE delegato (data-act="drift-ignore")
        // → esce dal report + finisce in state.driftIgnores
        const ignBtn = ov.querySelector('[data-act="drift-ignore"][data-key="mo:1"]');
        const ignWired = !!ignBtn && !ignBtn.hasAttribute('onclick');
        ignBtn.click();
        const ignored = Array.isArray(state.driftIgnores) && state.driftIgnores.includes('mo:1');
        const macOrphanLeft = _driftReport.macOrphan.length;
        // applica la doc via CLICK REALE delegato (data-act="drift-apply-doc")
        ov.querySelector('[data-act="drift-apply-doc"][data-key="sd:1"]').click();
        const applied = state.ports['sw1-1'] && state.ports['sw1-1'].status === 'active' && !('statusOvr' in state.ports['sw1-1']);
        const stateDriftLeft = _driftReport.stateDrift.length;
        // chiudi via CLICK REALE delegato (data-act="drift-close")
        ov.querySelector('[data-act="drift-close"]').click();
        const closed = !!ov && ov.style.display === 'none';
        return {
          exposed, driftFnsOffWin, ignWired,
          docStatus: doc.ports['sw1-1'] && doc.ports['sw1-1'].status,
          docVlan: doc.ports['sw1-1'] && doc.ports['sw1-1'].vlan,
          snmpOk: !!snmp && typeof snmp === 'object',
          rowsRendered, ignored, macOrphanLeft, applied, stateDriftLeft, closed,
          wallportExcluded, activeMacIncluded,
        };
      });
      assert.ok(r.exposed, 'le funzioni Drift NON-di-riga (runDriftCheck/snapshot/render) restano su window');
      assert.ok(r.driftFnsOffWin, 'ASSE B: le 7 azioni 1-click del Drift sono ritirate da window (data-act/data-change)');
      assert.ok(r.ignWired, 'il bottone "ignora" (dinamico) ha data-act="drift-ignore", nessun onclick inline');
      assert.equal(r.docStatus, 'active', '_driftBuildDocSnapshot usa statusOvr (override) sopra status base');
      assert.equal(r.docVlan, 99, '_driftBuildDocSnapshot usa vlanOvr (override) sopra vlan base');
      assert.ok(r.snmpOk, '_driftBuildSnmpSnapshot non lancia con FDB vuota');
      assert.ok(r.rowsRendered >= 4, `_renderDriftReport popola l'overlay (righe: ${r.rowsRendered})`);
      assert.ok(r.ignored, 'driftIgnore persiste la chiave in state.driftIgnores');
      assert.equal(r.macOrphanLeft, 0, 'driftIgnore rimuove la riga dal report');
      assert.ok(r.applied, 'driftApplyDoc scrive il valore reale e rimuove statusOvr');
      assert.equal(r.stateDriftLeft, 0, 'driftApplyDoc rimuove la riga applicata');
      assert.ok(r.closed, '_closeDriftReport nasconde l\'overlay (non copre i test rack)');
      assert.ok(r.wallportExcluded, 'elemento passivo senza IP (wall port) escluso da doc.macs (audit presenza)');
      assert.ok(r.activeMacIncluded, 'un device attivo con MAC resta in doc.macs');
    });

    await t.test('Verifica: le porte NON VERIFICATE hanno la loro sezione, chiusa, senza azioni e fuori dal «da verificare»', async () => {
      const r = await page.evaluate(() => {
        try {
          state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
          const zeri = { consistent: 0, stateDrift: 0, macOrphan: 0, undocumented: 0, undocumentedEndpoint: 0, ghostCable: 0, shutCable: 0, ipChanged: 0, unverified: 0, identityDrift: 0, identityFirmware: 0 };
          const sezione = (re) => Array.from(document.querySelectorAll('#drift-body details.drift-sec')).find(d => re.test(d.querySelector('summary').textContent));
          const RE = /Porte non verificate|Unverified ports/i;

          // (1) solo porte non lette: banner «allineata» CON la nota di copertura
          _driftReport = { consistent: [], stateDrift: [], macOrphan: [], undocumented: [], ghostCable: [], shutCable: [], ipChanged: [], unverified: [], identityDrift: [],
            portUnverified: [{ key: 'portunver:sw1-1', pid: 'sw1-1', label: 'SW1 / P1', nodeId: 'sw1' }],
            counts: Object.assign({}, zeri, { portUnverified: 1 }) };
          _renderDriftReport();
          const sec = sezione(RE);
          const solo = {
            esiste: !!sec,
            conteggio: sec ? sec.querySelector('.drift-count').textContent.trim() : null,
            aperta: sec ? sec.hasAttribute('open') : null,
            righe: sec ? sec.querySelectorAll('.drift-row').length : 0,
            azioniNellaRiga: sec ? sec.querySelectorAll('.drift-row [data-act]').length : -1,
            testoRiga: sec ? sec.querySelector('.drift-row').textContent : '',
            nota: (document.querySelector('#drift-body .drift-allok .drift-allok-note') || {}).textContent || '',
            allineata: !!document.querySelector('#drift-body .drift-allok'),
          };

          // (2) con una divergenza vera: il «da verificare» conta quella, NON le porte non lette
          _driftReport = Object.assign({}, _driftReport, {
            stateDrift: [{ key: 'sd:1', label: 'Sw1 / P2', patch: { pid: 'sw1-2' }, diffs: [{ field: 'status', doc: 'down', real: 'active' }] }],
            counts: Object.assign({}, zeri, { portUnverified: 5, stateDrift: 1 }) });
          _renderDriftReport();
          const sommario = (document.querySelector('#drift-body .drift-summary') || {}).textContent || '';
          const sec2 = sezione(RE);
          const conDiv = { sommario, aperta: sec2 ? sec2.hasAttribute('open') : null };

          document.querySelector('#drift-overlay [data-act="drift-close"]').click();
          return { ok: true, solo, conDiv };
        } catch (e) { return { ok: false, err: String(e && e.stack || e) }; }
      });
      assert.ok(r.ok, 'nessun errore: ' + r.err);
      assert.ok(r.solo.esiste, 'la sezione «Porte non verificate» esiste');
      assert.equal(r.solo.conteggio, '1');
      assert.equal(r.solo.aperta, false, 'chiusa: è copertura, non lavoro da fare');
      assert.equal(r.solo.righe, 1);
      assert.equal(r.solo.azioniNellaRiga, 0, 'niente da ignorare, adottare o spiegare: non serve decidere niente');
      assert.match(r.solo.testoRiga, /SW1 \/ P1/);
      assert.ok(r.solo.allineata, 'nessuna anomalia: il banner resta «allineata»...');
      assert.match(r.solo.nota, /1/, '...ma dice quante porte non sono state lette: «allineata» riguarda ciò che si è guardato');
      assert.match(r.conDiv.sommario, /\b1\b/, 'il «da verificare» conta la divergenza (1), non le 5 porte non lette: ' + r.conDiv.sommario);
      assert.equal(r.conDiv.aperta, false, 'e la sezione resta chiusa anche quando il resto del report è aperto');
    });

    await t.test('Verifica PROGRAMMATA (monitoraggio automatico): non lascia il bottone appeso allo spinner', async () => {
      // REGRESSIONE — «attivando il monitoraggio automatico la Verifica resta in spinning».
      // Il monitoraggio a profondità 'full' (il DEFAULT) esegue runDriftCheck({silent:true}),
      // che per contratto NON tocca #btn-drift. Ma la Verifica chiama pollAllSNMP, e quello
      // scriveva comunque il progresso sul bottone perché deduceva il possesso da
      // store._driftRunning — vero anche per la Verifica programmata, che però il bottone
      // non lo prende e quindi non lo ripristina: spinner acceso PER SEMPRE (e nemmeno una
      // Verifica manuale successiva lo recuperava, perché si salvava lo spinner stesso come
      // "etichetta originale"). Serve il percorso REALE: senza un nodo SNMP la Verifica esce
      // subito e il bottone non verrebbe toccato comunque, quindi il test non proverebbe nulla.
      // L'host è un TLD riservato (RFC 6761) → il poll fallisce subito, ma la scrittura sul
      // bottone avviene PRIMA del risultato: è esattamente il punto che ci interessa.
      const r = await page.evaluate(async () => {
        const btn = document.getElementById('btn-drift');
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.push({ id: 'snmpx', type: 'switch', name: 'SNMP-X', x: 5, y: 5, ports: 8,
          integration: { driver: 'snmp-v2c', host: 'invalid.invalid', community: 'public' } });
        const before = btn.innerHTML;
        await window.runDriftCheck({ silent: true });
        const afterSilent = btn.innerHTML;
        // ...e la Verifica VISIBILE deve continuare a prendere e RIRILASCIARE il bottone.
        const p = window.runDriftCheck();
        const duringManual = { spin: /fa-spin/.test(btn.innerHTML), disabled: btn.disabled };
        await p;
        const out = {
          silentUntouched: afterSilent === before,
          silentNoStrayLbl: btn.dataset._lbl == null,
          silentNoSpinner: !/fa-spin/.test(afterSilent),
          manualSpins: duringManual.spin,
          manualDisables: duringManual.disabled,
          manualRestored: btn.innerHTML === before,
          manualNoStrayLbl: btn.dataset._lbl == null,
        };
        // La Verifica VISIBILE atterra nella Panoramica (setOverview(true)): senza
        // rientrare, tutti i test di vista che seguono (drag/pan rack, planimetria,
        // onboarding, topologia) girerebbero sulla schermata sbagliata. Stessa
        // disciplina del blocco Drift qui sopra, che chiude il suo overlay.
        window._driftReport = null; delete state.lastVerify;
        localStorage.removeItem('infranet.view');
        if (typeof setOverview === 'function') setOverview(false);
        return out;
      });
      assert.ok(r.silentNoSpinner, 'la Verifica programmata non lascia lo spinner acceso su #btn-drift');
      assert.ok(r.silentUntouched, 'la Verifica programmata non tocca affatto l\'etichetta di #btn-drift');
      assert.ok(r.silentNoStrayLbl, 'la Verifica programmata non lascia un dataset._lbl orfano sul bottone');
      assert.ok(r.manualSpins, 'la Verifica manuale mostra ancora lo spinner sul bottone');
      assert.ok(r.manualDisables, 'la Verifica manuale disabilita ancora il bottone mentre gira');
      assert.ok(r.manualRestored, 'la Verifica manuale ripristina l\'etichetta originale a fine controllo');
      assert.ok(r.manualNoStrayLbl, 'la Verifica manuale ripulisce dataset._lbl a fine controllo');
    });

    // ── Monitoraggio automatico: le tre fragilità lette il 03/10 (handoff §124 ③) ──────────────
    // Pagina DEDICATA (non il `page` condiviso): ha timer accorciati e una rotta `/api/poll`
    // finta, due cose che non devono toccare i subtest che seguono. Le scadenze lunghe del
    // prodotto (budget di una lettura ~70 s, intervallo del monitoraggio 5 min) si accorciano
    // nel browser: ciò che si prova è la LOGICA di scadenza, non l'orologio.
    //   · `/api/poll` verso `hung.invalid` NON RISPONDE MAI (la rotta non chiama fulfill);
    //   · ogni altro host risponde subito con una lettura minima valida.
    //   · con `sweepMs`, anche `/api/reachability` NON RISPONDE MAI e il suo budget (che scala con
    //     gli IP: una ondata = reachabilityBudgetMs(1)) si accorcia a `sweepMs`. `/api/topology`
    //     risponde sempre «niente»: nessun pacchetto vero esce dalla macchina di prova.
    const monitorPage = async (readMs, sweepMs) => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      await p.addInitScript(({ ms, sweep, sweepBudget }) => {
        window.__readMs = ms;
        const st = window.setTimeout.bind(window), si = window.setInterval.bind(window);
        window.setTimeout = (fn, d, ...a) => st(fn, (d >= 60000 && d < 300000) ? window.__readMs : ((sweep && d === sweepBudget) ? sweep : d), ...a);
        window.setInterval = (fn, d, ...a) => si(fn, d >= 300000 ? 3000 : d, ...a);
      }, { ms: readMs, sweep: sweepMs || 0, sweepBudget: reachabilityBudgetMs(1) });
      const warns = [];
      p.on('console', (m) => { if (m.type() === 'warning') warns.push(m.text()); });
      const sweepAppese = [];
      if (sweepMs) {
        await p.route('**/api/reachability', async (route) => { sweepAppese.push(route); });   // non risponde MAI
        await p.route('**/api/topology', async (route) => { await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'stub' }) }); });
      }
      const appese = [];
      await p.route('**/api/poll-health', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'stub' }) }));   // la salute delle interfacce non e' l'oggetto di questa pagina
      await p.route('**/api/poll', async (route) => {
        let host = '';
        try { host = JSON.parse(route.request().postData() || '{}').host || ''; } catch (_) { /* corpo non JSON */ }
        if (host === 'hung.invalid') { appese.push(route); return; }   // non risponde MAI
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, hostname: 'sw-ok', interfaces: [] }) });
      });
      await p.goto(srv.baseURL, { waitUntil: 'load' });
      await p.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 15000 });
      await p.waitForTimeout(1500);   // ⚠️ dopo il primo render: l'init carica da solo un progetto e sostituirebbe lo stato iniettato
      await p.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.push(
          { id: 'okx',   type: 'switch', name: 'OK-X',   x: 5,  y: 5, ports: 8, integration: { driver: 'snmp-v2c', host: 'ok.invalid',   community: 'public' } },
          { id: 'hungx', type: 'switch', name: 'HUNG-X', x: 25, y: 5, ports: 8, integration: { driver: 'snmp-v2c', host: 'hung.invalid', community: 'public' } });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        renderAll();
      });
      return { p, warns, appese, sweepAppese };
    };

    await t.test('lettura SNMP che non risponde MAI: viene abbandonata, il giro finisce e il campo si libera', async () => {
      // PRIMA: `fetch('/api/poll')` senza segnale né tetto. Una sola risposta che non tornava
      // teneva `_snmpSyncing` acceso per sempre — Salva spento, Verifica muta, ogni giro del
      // monitoraggio dopo usciva in silenzio. Ora scade (budget lato client) e il nodo diventa «err».
      const { p, warns, appese } = await monitorPage(1500);
      try {
        const r = await p.evaluate(async () => {
          const t0 = performance.now();
          const giro = window.pollAllSNMP({ dataOnly: true });
          const durante = { syncing: !!window._snmpSyncing, saveDisabled: document.getElementById('btn-save').disabled };
          const esito = await Promise.race([giro.then(() => 'finito'), new Promise((res) => setTimeout(res, 12000, 'APPESO'))]);
          return {
            esito, ms: Math.round(performance.now() - t0), durante,
            syncingDopo: !!window._snmpSyncing, saveDisabledDopo: document.getElementById('btn-save').disabled,
            ok: nodeById('okx').snmpStatus, hung: nodeById('hungx').snmpStatus,
          };
        });
        assert.equal(r.esito, 'finito', 'il giro TERMINA anche se una lettura non risponde mai (prima restava appeso per sempre)');
        assert.ok(r.durante.syncing && r.durante.saveDisabled, 'durante il giro il campo è occupato e Salva è spento (comportamento invariato)');
        assert.ok(r.ms >= 1200 && r.ms < 8000, `l'attesa è il budget (accorciato a 1,5 s), non zero e non infinita: ${r.ms} ms`);
        assert.equal(r.syncingDopo, false, '_snmpSyncing torna spento');
        assert.equal(r.saveDisabledDopo, false, 'Salva torna acceso');
        assert.equal(r.hung, 'err', 'il nodo che non ha risposto è «err»');
        assert.equal(r.ok, 'ok', 'gli altri nodi del giro sono letti normalmente');
        assert.ok(warns.some((w) => /HUNG-X/.test(w) && /nessuna risposta entro|no answer within/.test(w)), 'il motivo è leggibile nel log: ' + warns.join(' | '));
        assert.equal(appese.length, 1, 'la richiesta appesa era una sola');
      } finally {
        await p.close();
      }
    });

    await t.test('giro programmato: si VEDE (badge «Auto» con icona che gira) e un clic su Verifica non torna muto', async () => {
      // Il giro programmato è silenzioso: Salva spento, nessuna scritta, ~2,5 min sul lab. Il
      // badge dice «in corso» (più corto di «Auto 5m»: il budget di larghezza dell'header è
      // tarato al pixel) e Verifica / Sincronizza ora, che tornavano senza dire niente, avvisano.
      const { p } = await monitorPage(2500);
      try {
        await p.evaluate(() => toggleAutomationMenu());
        await p.waitForTimeout(300);
        await p.evaluate(() => {
          document.querySelector('[data-act="automonitor-depth"][data-depth="light"]').click();
          const tg = document.querySelector('[data-change="automonitor-toggle"]'); tg.checked = true; tg.dispatchEvent(new Event('change', { bubbles: true }));
        });
        await p.evaluate(() => toggleAutomationMenu());
        const badge = () => p.evaluate(() => { const b = document.getElementById('autopoll-badge'); return { txt: b.textContent.trim(), spin: !!b.querySelector('.fa-spin'), w: Math.round(b.getBoundingClientRect().width), tip: b.getAttribute('data-tip') || '' }; });
        const idle = await badge();
        assert.match(idle.txt, /^\d+[ms]$/, 'a riposo il controllo conta alla rovescia (senza la parola «Auto»: l\'icona dice il tipo): ' + idle.txt);
        assert.equal(await p.evaluate(() => !!document.querySelector('#autopoll-badge .fa-wave-square')), true, 'il monitoraggio LEGGERO ha l\'icona dell\'onda');
        assert.equal(idle.spin, false, 'a riposo non gira');
        // ⚠️ I giri si ripetono ogni pochi secondi: ciò che si controlla «durante» e «a giro finito» si legge e si fa NELLO STESSO
        // istante della pagina. In più passaggi, a macchina carica, il giro finiva (o ne partiva un altro) fra un controllo e l'altro.
        const during = await (await p.waitForFunction(() => {
          const b = document.getElementById('autopoll-badge');
          if (!b.querySelector('.fa-spin')) return false;
          const messages = () => [...document.querySelectorAll('.toast .toast-msg')].map((e) => e.textContent);
          const run = { txt: b.textContent.trim(), w: Math.round(b.getBoundingClientRect().width), tip: b.getAttribute('data-tip') || '' };
          const prima = document.querySelectorAll('.toast').length;
          document.getElementById('btn-drift').click();
          window.pollAllSNMP();   // «Sincronizza ora» passa di qui
          return { run, prima, toasts: messages() };
        }, null, { timeout: 12000 })).jsonValue();
        const { run, prima, toasts } = during;
        assert.equal(run.txt, '', 'durante il giro l\'icona del tipo gira e non c\'e\' nessun numero: ' + run.txt);
        assert.match(run.tip, /in corso|in progress/, 'il tooltip dice che sta leggendo la rete: ' + run.tip);
        assert.ok(run.w <= idle.w, `il badge in corso NON è più largo di quello a riposo (${run.w} > ${idle.w}px: budget dell'header)`);
        assert.equal(toasts.length - prima, 2, 'Verifica e Sincronizza ora avvisano entrambi: ' + toasts.join(' | '));
        assert.ok(toasts.slice(prima).every((x) => /verifica live|live check/i.test(x)), 'e dicono che è la verifica live: ' + toasts.join(' | '));
        const fine = await (await p.waitForFunction(() => {
          const b = document.getElementById('autopoll-badge');
          if (b.querySelector('.fa-spin')) return false;
          return { txt: b.textContent.trim(), syncing: !!window._snmpSyncing, saveDisabled: document.getElementById('btn-save').disabled };
        }, null, { timeout: 12000 })).jsonValue();
        assert.match(fine.txt, /^\d+[ms]$/, 'a giro finito il conto alla rovescia RIPARTE: ' + fine.txt);
        assert.equal(fine.syncing, false, 'il campo è libero');
        assert.equal(fine.saveDisabled, false, 'Salva è acceso');
        // …e una lettura lanciata A CAMPO LIBERO non dice «occupato».
        const libero = await (await p.waitForFunction(() => {
          if (window._snmpSyncing) return false;
          const prima = document.querySelectorAll('.toast').length;
          window.pollAllSNMP({ dataOnly: true });
          return { prima, dopo: document.querySelectorAll('.toast').length };
        }, null, { timeout: 12000 })).jsonValue();
        assert.equal(libero.dopo, libero.prima, 'a campo libero nessun avviso di «occupato»');
      } finally {
        await p.close();
      }
    });

    await t.test('tasto destro su Topologia: se l\'aggiornamento esce con un errore il bottone NON resta «Topologia…» spento', async () => {
      // Il ripristino dipendeva da chi falliva: la lettura vera lo fa nel proprio finally, ma
      // un errore DOPO (o in un ramo che non passa di lì) lasciava il bottone con lo spinner e
      // `disabled` per sempre. Ora il ripristino è garantito dal chiamante, e l'errore si DICE.
      const { p } = await monitorPage(1500);
      try {
        const r = await p.evaluate(async () => {
          const btn = document.getElementById('btn-topology');
          const orig = window.pollAllSNMP;
          window.pollAllSNMP = async () => { throw new Error('boom-e2e'); };
          let rifiutata = false;
          try { await discoverTopology(true); } catch (_) { rifiutata = true; }
          const dopoErrore = { disabled: btn.disabled, spin: /fa-spin/.test(btn.innerHTML) };
          window.pollAllSNMP = orig;
          // Un giro già in corso: la cache si usa lo stesso, ma lo si DICE.
          const prima = document.querySelectorAll('.toast').length;
          window._snmpSyncing = true;
          await discoverTopology(true);
          window._snmpSyncing = false;
          const avvisi = [...document.querySelectorAll('.toast .toast-msg')].slice(prima).map((e) => e.textContent);
          const dopoOccupato = { disabled: btn.disabled, spin: /fa-spin/.test(btn.innerHTML) };
          return { rifiutata, dopoErrore, dopoOccupato, avvisi, toastErrore: [...document.querySelectorAll('.toast .toast-msg')].map((e) => e.textContent).some((x) => /boom-e2e/.test(x)) };
        });
        assert.equal(r.rifiutata, false, 'discoverTopology non propaga l\'errore al gestore del tasto destro (rejection non gestita)');
        assert.deepEqual(r.dopoErrore, { disabled: false, spin: false }, 'dopo l\'errore il bottone è di nuovo cliccabile e senza spinner');
        assert.ok(r.toastErrore, 'l\'errore si dice a schermo, non solo in console');
        assert.deepEqual(r.dopoOccupato, { disabled: false, spin: false }, 'con un giro già in corso il bottone non resta spento');
        assert.ok(r.avvisi.some((x) => /lettura|reading|read/i.test(x)), 'con un giro in corso il «refresh» chiesto NON parte, e lo dice: ' + r.avvisi.join(' | '));
      } finally {
        await p.close();
      }
    });

    await t.test('sweep di raggiungibilità che non risponde MAI: la Verifica finisce comunque e non lascia il campo occupato', async () => {
      // PRIMA: `fetch('/api/reachability')` senza scadenza, e il suo `await` sta DENTRO runDriftCheck.
      // Una risposta che non tornava teneva acceso `_driftRunning`: la Verifica, e con lei il
      // monitoraggio «Completo», non partivano più — in silenzio. Ora lo sweep scade (budget scalato
      // sugli IP), la Verifica prosegue SENZA la presenza multi-segnale e il campo si libera.
      const { p, warns, sweepAppese } = await monitorPage(1500, 1500);
      try {
        const r = await p.evaluate(async () => {
          // lo sweep legge solo IPv4 letterali: i nomi non contano
          nodeById('okx').integration.host = '203.0.113.5';
          nodeById('hungx').integration.host = '203.0.113.6';
          delete state.lastVerify;
          const t0 = performance.now();
          const giro = window.runDriftCheck({ silent: true });
          const esito = await Promise.race([giro.then(() => 'finito'), new Promise((res) => setTimeout(res, 12000, 'APPESO'))]);
          return {
            esito, ms: Math.round(performance.now() - t0),
            verificata: !!(state.lastVerify && state.lastVerify.at),
            saveDisabled: document.getElementById('btn-save').disabled, syncing: !!window._snmpSyncing,
          };
        });
        assert.equal(r.esito, 'finito', 'la Verifica TERMINA anche se lo sweep non risponde mai (prima restava appesa per sempre)');
        assert.ok(r.ms >= 1200 && r.ms < 9000, `l'attesa è il budget (accorciato a 1,5 s), non zero e non infinita: ${r.ms} ms`);
        assert.equal(r.verificata, true, 'la Verifica è arrivata in fondo: ha persistito lo stato (lastVerify)');
        assert.equal(r.saveDisabled, false, 'Salva è acceso');
        assert.equal(r.syncing, false, 'il campo SNMP è libero');
        assert.ok(warns.some((w) => /sweep di raggiungibilit/.test(w) && /nessuna risposta entro/.test(w)), 'il motivo è nel log: ' + warns.join(' | '));
        assert.equal(sweepAppese.length, 1, 'una sola richiesta di sweep, ed era quella appesa');
        // …e il campo è DAVVERO libero: una seconda Verifica parte (prima restava `_driftRunning`).
        await p.evaluate(() => { window.runDriftCheck({ silent: true }); });
        await p.waitForTimeout(900);
        assert.equal(sweepAppese.length, 2, 'una seconda Verifica PARTE (arriva allo sweep): `_driftRunning` si era liberato');
      } finally {
        await p.close();
      }
    });

    await t.test('tasto destro su Topologia: durante un refresh lungo il bottone resta «Topologia…» anche se qualcuno lo riallinea', async () => {
      // `_refreshTopoBtnState` gira da un timer ogni 60 s (app.js) e a ogni render, e riportava il
      // bottone a «normale» con la lettura ancora in corso (sul lab dura ~2 minuti): visto dal vivo.
      // Qui il timer lo simula la chiamata diretta. Il bottone lo ripristina chi l'ha messo, a fine lavoro.
      const { p } = await monitorPage(2500, 1500);
      try {
        const r = await p.evaluate(async () => {
          const btn = document.getElementById('btn-topology');
          const stato = () => ({ disabled: btn.disabled, spin: /fa-spin/.test(btn.innerHTML) });
          const lavoro = discoverTopology(true);                         // la lettura appesa tiene il refresh ~2,5 s
          await new Promise((res) => setTimeout(res, 400));
          const durante1 = stato();
          _refreshTopoBtnState();                                         // ciò che fa il timer da 60 s
          const durante2 = stato();
          await lavoro;
          const dopo = stato();
          // a lavoro finito il riallineamento torna a funzionare: un bottone rimasto spento a mano si riaccende
          btn.disabled = true;
          _refreshTopoBtnState();
          return { durante1, durante2, dopo, dopoRealign: stato() };
        });
        assert.deepEqual(r.durante1, { disabled: true, spin: true }, 'durante il refresh il bottone è «Topologia…» e spento');
        assert.deepEqual(r.durante2, { disabled: true, spin: true }, 'un riallineamento (timer da 60 s, render) NON lo ripristina a lettura in corso');
        assert.deepEqual(r.dopo, { disabled: false, spin: false }, 'a refresh finito il bottone è acceso e senza spinner');
        assert.deepEqual(r.dopoRealign, { disabled: false, spin: false }, 'e il riallineamento ordinario funziona di nuovo (un bottone spento a mano si riaccende)');
      } finally {
        await p.close();
      }
    });

    await t.test('app-ports migrato: override porta + flusso LAG + stato cross-boundary su window', async () => {
      // Copertura della glue Ports (ex lib/app-ports.js) nel bundle ESM. Verifica
      // soprattutto i binding CROSS-BOUNDARY che solo il browser reale cattura:
      //  • lagSelMode/lagSelPorts (var-ificate in app.js) scritte dal bundle e
      //    bare-lette dai classic (app-render-core durante renderAll);
      //  • _focusedLagGroup/_focusedLagPorts spostate su window (init nel modulo,
      //    scritte dai classic non-strict, lette da _isLagFocusedPort nel render).
      const r = await page.evaluate(() => {
        const fns = ['renderPortsTable', 'setPortField', 'setPortSpeed', 'clearAllPortOverrides',
          'startLagMode', '_toggleLagPort', 'confirmLag', 'cancelLag', '_focusLagForPort',
          '_isLagFocusedPort', 'portTip'];
        const exposed = fns.every((f) => typeof window[f] === 'function');
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const sw = nodeById('sw1');
        if (!sw || (sw.ports || 0) < 2) return { abort: 'sw1 senza ≥2 porte', ports: sw && sw.ports };
        const p1 = 'sw1-1', p2 = 'sw1-2';
        // 1) override stato + velocità su una porta, poi reset
        setPortField(p1, 'statusOvr', 'active');
        setPortSpeed(p1, '10G');
        const ovrSet = state.ports[p1] && state.ports[p1].statusOvr === 'active' && state.ports[p1].speedOvr === 10000;
        clearAllPortOverrides(p1);
        const ovrCleared = !state.ports[p1] || (state.ports[p1].statusOvr == null && state.ports[p1].speedOvr == null);
        // 2) flusso LAG: startLagMode scrive win.lagSelMode (var-ify in app.js) e
        //    renderAll (classic) lo legge senza crash → la var è davvero su window
        startLagMode(p1);
        const lagModeOn = window.lagSelMode === true && window.lagSelPorts.has(p1);
        _toggleLagPort(p2);
        const twoSelected = window.lagSelPorts.size === 2;
        confirmLag();
        const lagCreated = !!(state.ports[p1] && state.ports[p1].lagGroup) && window.lagSelMode === false;
        // 3) focus LAG: stato spostato su window, letto da _isLagFocusedPort (render)
        _focusLagForPort(p1);
        const focused = window._focusedLagPorts.has(p1) && _isLagFocusedPort(p1) === true;
        const tipHasLag = /LAG/.test(portTip(p1));
        // cleanup: azzera le flag UI su window per non sporcare i test rack seguenti
        window.lagSelMode = false; window.lagSelPorts = new Set();
        window._focusedLagGroup = null; window._focusedLagPorts = new Set();
        if (typeof selType !== 'undefined') { selType = null; selId = null; }
        return { exposed, ovrSet, ovrCleared, lagModeOn, twoSelected, lagCreated, focused, tipHasLag };
      });
      assert.ok(!r.abort, `precondizione fallita: ${r.abort} (ports=${r.ports})`);
      assert.ok(r.exposed, 'le funzioni Ports sono pubblicate su window dal bundle');
      assert.ok(r.ovrSet, 'setPortField/setPortSpeed scrivono gli override (statusOvr=active, speedOvr=10000)');
      assert.ok(r.ovrCleared, 'clearAllPortOverrides rimuove gli override');
      assert.ok(r.lagModeOn, 'startLagMode scrive win.lagSelMode=true (var-ify app.js) + ancora la porta');
      assert.ok(r.twoSelected, '_toggleLagPort aggiunge la seconda porta alla selezione');
      assert.ok(r.lagCreated, 'confirmLag crea il gruppo LAG e chiude la modalità');
      assert.ok(r.focused, '_focusLagForPort scrive win._focusedLagPorts, letto da _isLagFocusedPort');
      assert.ok(r.tipHasLag, 'portTip riporta il LAG nella porta in gruppo');
    });

    await t.test('REGRESSIONE (tenuta JSON): _migrateState non spezza i LAG rinumerando ID non-canonici', async () => {
      // Scoperto nello smoke test enterprise-500: caricando un progetto con node ID
      // NON canonici (es. "core1") + LAG in formato lag-<nodeId>-poN, la rinumerazione
      // (_normalizeProjectNodeIds) rimappava le CHIAVI di state.lagGroups ma NON i
      // riferimenti ports[].lagGroup (gestiva solo snmp-lag-*) → tutti i LAG orfani.
      // Fix: remapLagId applicata SIMMETRICAMENTE a chiavi mappa e riferimenti porta.
      const r = await page.evaluate(() => {
        const st = {
          nodes: [
            { id: 'core1', type: 'switch', name: 'CORE-1', ports: 8, rackId: 'r1', rackU: 1 },
            { id: 'dist1', type: 'switch', name: 'DIST-1', ports: 8, rackId: 'r1', rackU: 2 },
          ],
          links: [ { id: 'L1', src: 'core1-1', dst: 'dist1-1' }, { id: 'L2', src: 'core1-2', dst: 'dist1-2' } ],
          ports: {
            'core1-1': { lagGroup: 'lag-core1-po1', lagId: 1, status: 'active' },
            'core1-2': { lagGroup: 'lag-core1-po1', lagId: 1, status: 'active' },
            'dist1-1': { lagGroup: 'lag-dist1-po1', lagId: 1, status: 'active' },
            'dist1-2': { lagGroup: 'lag-dist1-po1', lagId: 1, status: 'active' },
          },
          lagGroups: { 'lag-core1-po1': 'Po1', 'lag-dist1-po1': 'Po1' },
          racks: [ { id: 'r1', name: 'R1', sizeU: 42 } ], currentRack: 'r1',
        };
        const m = _migrateState(JSON.parse(JSON.stringify(st)));
        // 1) ID canonicalizzati (core1/dist1 → sw*)
        const idsCanonical = m.nodes.every(n => /^sw\d+$/.test(n.id)) && !m.nodes.some(n => n.id === 'core1');
        // 2) TENUTA LAG: ogni ports[].lagGroup è una chiave presente in state.lagGroups
        const lagKeys = new Set(Object.keys(m.lagGroups));
        const refs = new Set();
        for (const p of Object.values(m.ports)) if (p && p.lagGroup) refs.add(p.lagGroup);
        const dangling = [...refs].filter(x => !lagKeys.has(x));
        const orphan = [...lagKeys].filter(k => !refs.has(k));
        // 3) idempotenza: un secondo migrate resta allineato
        const m2 = _migrateState(JSON.parse(JSON.stringify(m)));
        const keys2 = new Set(Object.keys(m2.lagGroups));
        const refs2 = new Set(); for (const p of Object.values(m2.ports)) if (p && p.lagGroup) refs2.add(p.lagGroup);
        const stillAligned = [...refs2].every(x => keys2.has(x)) && refs2.size === keys2.size;
        return { idsCanonical, lagKeys: lagKeys.size, refs: refs.size, dangling, orphan, stillAligned };
      });
      assert.ok(r.idsCanonical, 'gli ID non-canonici sono stati rinumerati (core1→sw*)');
      assert.equal(r.dangling.length, 0, 'nessun ports[].lagGroup dangling dopo la rinumerazione: ' + r.dangling.join(', '));
      assert.equal(r.orphan.length, 0, 'nessun LAG orfano (chiave senza porte) dopo la rinumerazione: ' + r.orphan.join(', '));
      assert.equal(r.refs, r.lagKeys, 'riferimenti LAG delle porte e chiavi mappa in corrispondenza 1:1');
      assert.ok(r.stillAligned, 'idempotenza: un secondo _migrateState non rispezza i LAG');
    });

    await t.test('rimuovere un LAG da Proprieta riporta porte E cavi allo stato normale (anche LAG da SNMP)', async () => {
      // Regressione: un LAG derivato dall'SNMP marca la porta con lagGroup='snmp-lag-…'
      // MA ANCHE con lagId (l'aggregatore). dissolveLag/removePortFromLag cancellavano
      // solo lagGroup → _portLagGid() ricavava di nuovo il gruppo da lagId>0 e la porta
      // restava viola/LAG a video; il cavo restava "bundle" (lagLogicalKey). Il fix
      // pulisce lagGroup+lagId+lagIfIndex sulle porte e i marcatori LAG sui cavi.
      const r = await page.evaluate(() => {
        const exposed = ['dissolveLag', 'removePortFromLag', '_portLagGid']
          .every((f) => typeof window[f] === 'function');
        const mkSnmpLag = (gid, lid, a, b) => {
          for (const pid of [a, b]) {
            state.ports[pid] = Object.assign(state.ports[pid] || {}, { lagGroup: gid, lagId: lid, lagIfIndex: lid });
          }
          state.lagGroups = state.lagGroups || {}; state.lagGroups[gid] = `Po${lid}`;
          state.links = state.links || [];
          state.links.push({ id: `l_test_${lid}`, src: a, dst: 'sw2-1',
            lagLogicalKey: 'L:test', lagMemberPair: `${a}|sw2-1`, lagMembers: [`${a}||sw2-1`] });
        };

        // --- Scenario A: dissolveLag (✕ sul gruppo nel pannello Proprieta) ---
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const gidA = 'snmp-lag-sw1-3';
        mkSnmpLag(gidA, 3, 'sw1-1', 'sw1-2');
        const beforeA = _portLagGid('sw1-1') !== '';           // porta È in LAG prima
        dissolveLag(gidA);
        const linkA = state.links.find((l) => l.id === 'l_test_3') || {};
        const afterA = {
          gidEmpty: _portLagGid('sw1-1') === '' && _portLagGid('sw1-2') === '', // porte NORMALI
          noLagId: !state.ports['sw1-1'].lagId && !state.ports['sw1-2'].lagId,
          noGroup: !(state.lagGroups && state.lagGroups[gidA]),
          cableNormal: !linkA.lagLogicalKey && !linkA.lagMemberPair && !linkA.lagMembers,
        };

        // --- Scenario B: removePortFromLag su gruppo a 2 membri → collassa ---
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        const gidB = 'snmp-lag-sw1-4';
        mkSnmpLag(gidB, 4, 'sw1-1', 'sw1-2');
        removePortFromLag('sw1-1');
        const afterB = {
          gidEmpty: _portLagGid('sw1-1') === '' && _portLagGid('sw1-2') === '',
          groupGone: !(state.lagGroups && state.lagGroups[gidB]),
        };

        if (typeof selType !== 'undefined') { selType = null; selId = null; }
        return { exposed, beforeA, afterA, afterB };
      });
      assert.ok(r.exposed, 'dissolveLag/removePortFromLag/_portLagGid pubblicate su window');
      assert.ok(r.beforeA, 'precondizione: la porta risulta in LAG prima della rimozione');
      assert.ok(r.afterA.gidEmpty, 'dissolveLag: le porte NON risultano piu in LAG (_portLagGid vuoto) — no residuo lagId');
      assert.ok(r.afterA.noLagId, 'dissolveLag: lagId rimosso dalle porte del gruppo');
      assert.ok(r.afterA.noGroup, 'dissolveLag: il nome gruppo e rimosso da state.lagGroups');
      assert.ok(r.afterA.cableNormal, 'dissolveLag: il cavo torna normale (no lagLogicalKey/lagMemberPair/lagMembers)');
      assert.ok(r.afterB.gidEmpty, 'removePortFromLag: gruppo a 2 membri collassa → entrambe le porte tornano normali');
      assert.ok(r.afterB.groupGone, 'removePortFromLag: il gruppo collassato e rimosso da state.lagGroups');
    });

    await t.test('drag rack: il device segue il cursore (px→U usa --ru-h, non 24 hardcoded)', async () => {
      // Regressione: il drag convertiva px→U con /24 hardcoded mentre l'altezza
      // 1U (--ru-h) è 29px dopo il "rack in scala". Trascinando di k×ruH px il
      // device deve muoversi di ESATTAMENTE k unità (resta sotto il cursore).
      // Distanza scelta = 3×ruH: con il bug (/24) round(87/24)=4 ≠ 3 → fallirebbe.
      await page.evaluate(() => {
        // chiudi eventuali overlay aperti dai sotto-test precedenti (coprono il rack)
        ['audit-overlay', 'spare-overlay'].forEach((id) => { const o = document.getElementById(id); if (o) o.style.display = 'none'; });
        if (typeof selType !== 'undefined') { selType = null; selId = null; }
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        if (typeof switchRightTab === 'function') switchRightTab('rack'); // rende visibile il rack-viewport
        renderAll();
      });
      const dev = page.locator('.rack-device[data-id="sw1"]');
      await dev.waitFor({ timeout: 5000 });
      const env = await page.evaluate(() => ({ ruH: rackUPx(), zoom: state.rackView.zoom, before: nodeById('sw1').rackU }));
      assert.equal(env.ruH, 29, 'precondizione: --ru-h = 29px (rack in scala)');
      const box = await rectStabile('.rack-device[data-id="sw1"]');
      const gx = box.x + box.width - 8;          // bordo destro (targhetta), lontano dalle porte
      const gy = box.y + box.height / 2;
      const k = 3;
      await page.mouse.move(gx, gy);
      await page.mouse.down();
      await page.mouse.move(gx, gy + 10);        // supera la soglia 5px
      await page.mouse.move(gx, gy + k * env.ruH); // k unità in giù
      await page.mouse.up();
      const after = await page.evaluate(() => nodeById('sw1').rackU);
      assert.equal(env.before - after, k, `trascinando ${k}×ruH px il device scende di ${k}U (era ${env.before}, ora ${after})`);
    });

    await t.test('pan rack: niente scrollbar; drag su area vuota panna via translate, anche LATERALE a zoom alto', async () => {
      await page.evaluate(() => {
        ['audit-overlay', 'spare-overlay'].forEach((id) => { const o = document.getElementById(id); if (o) o.style.display = 'none'; });
        if (typeof selType !== 'undefined') { selType = null; selId = null; }
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        if (typeof switchRightTab === 'function') switchRightTab('rack');
        // zoom alto: lo zoom è transform:scale → il pan DEVE essere via translate
        // (lo scroll non muoverebbe il contenuto zoomato, specie lateralmente).
        state.rackView.zoom = 2.5; state.rackView.x = 0; state.rackView.y = 0;
        updateTransforms();
      });
      const vpLoc = page.locator('#rack-viewport');
      await vpLoc.waitFor({ timeout: 5000 });
      await page.waitForTimeout(200);
      const pre = await page.evaluate(() => {
        const rv = document.getElementById('rack-viewport');
        const cs = getComputedStyle(rv);
        return { overflow: cs.overflow, scrollbar: rv.offsetWidth - rv.clientWidth, rx: state.rackView.x || 0, ry: state.rackView.y || 0, swBefore: nodeById('sw1').rackU };
      });
      assert.equal(pre.overflow, 'hidden', 'il rack-viewport non ha più scrollbar (overflow hidden)');
      assert.equal(pre.scrollbar, 0, 'nessun gutter di scrollbar');
      const vp = await vpLoc.boundingBox();
      const sw1Before = await rectStabile('.rack-device[data-id="sw1"]');
      // area VUOTA bassa, drag diagonale: +150 a destra, -80 in alto (il contenuto segue)
      const px = vp.x + vp.width * 0.5, py = vp.y + vp.height * 0.9;
      await page.mouse.move(px, py);
      await page.mouse.down();                 // PLAIN drag, senza Space
      await page.mouse.move(px + 70, py - 40);
      await page.mouse.move(px + 150, py - 80);
      await page.mouse.up();
      const res = await page.evaluate(() => ({ rx: state.rackView.x || 0, ry: state.rackView.y || 0, swAfter: nodeById('sw1').rackU, panning: isPanningRack }));
      const sw1After = await rectStabile('.rack-device[data-id="sw1"]');
      assert.equal(res.rx - pre.rx, 150, 'pan LATERALE a zoom 2.5: il translate x segue il cursore (+150)');
      assert.equal(res.ry - pre.ry, -80, 'pan verticale a zoom 2.5: il translate y segue il cursore (-80)');
      assert.ok(Math.abs((sw1After.x - sw1Before.x) - 150) <= 2, 'il device si sposta a schermo col pan (laterale reale)');
      assert.equal(res.swAfter, pre.swBefore, 'il pan NON sposta il device nel rack (drag su area vuota ≠ drag su device)');
      assert.equal(res.panning, false, 'a pointerup il pan è terminato (isPanningRack=false)');
    });

    await t.test('Planimetria: la stanza segue il cursore, e la griglia disegnata è quella su cui ci si ferma', async () => {
      // Preparazione: una stanza sola, niente altro sotto il cursore.
      await page.evaluate(() => {
        ['audit-overlay', 'spare-overlay'].forEach((id) => { const o = document.getElementById(id); if (o) o.style.display = 'none'; });
        const um = document.getElementById('user-manager-overlay'); if (um) um.classList.remove('open');
        document.querySelectorAll('.modal-overlay.open, .overlay.open').forEach(o => o.classList.remove('open'));
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'rmA', type: 'room', name: 'Ufficio', x: 60, y: 60, w: 120, h: 120, color: '#16212b' });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        state.floorView.x = 0; state.floorView.y = 0; state.floorView.zoom = 1;
        // ⚠️ Un test precedente puo' lasciare la vista in TOPOLOGIA: li' la legenda
        // copre la planimetria e il mouse VERO non arriva mai alla stanza (il primo
        // giro e' fallito cosi': elementFromPoint tornava 'topo-leg-vlan').
        _viewMode = 'map';
        renderAll();
      });

      // Trascinamento vero, con un delta che NON è multiplo di nessun passo.
      const trascina = async (grigliaVisibile) => {
        await page.evaluate((v) => { toggleFloorGrid(v); const n = nodeById('rmA'); n.x = 60; n.y = 60; renderAll(); }, grigliaVisibile);
        const b = await rectStabile('.floor-room[data-id="rmA"]');
        const x0 = Math.round(b.x + 30), y0 = Math.round(b.y + 30);
        await page.mouse.move(x0, y0);
        await page.mouse.down();
        await page.mouse.move(x0 + 8, y0 + 8);        // supera la soglia dei 5px
        await page.mouse.move(x0 + 37, y0 + 13);      // delta dispari, di proposito
        const durante = await page.evaluate((p) => {
          const sotto = document.elementFromPoint(p.x, p.y);
          const el = document.querySelector('.floor-room[data-id="rmA"]');
          const n = nodeById('rmA');
          return { left: el.style.left, top: el.style.top, x: n.x, y: n.y,
                   sotto: sotto ? (sotto.id || sotto.className || sotto.tagName) : '(niente)',
                   dentroFloorplan: !!(sotto && sotto.closest && sotto.closest('#floorplan')) };
        }, { x: x0 + 37, y: y0 + 13 });
        await page.mouse.up();
        const dopo = await page.evaluate(() => {
          const n = nodeById('rmA');
          const g = document.getElementById('floorplan-grid');
          // ⚠️ backgroundSize è in pixel di SCHERMO: da quando la griglia sta nella
          // vista (30/08) il suo passo è quello di aggancio × zoom. Diviso per lo
          // zoom torna il passo del MODELLO, che è il numero con cui ha senso
          // confrontare dove si ferma un oggetto. Senza questa divisione il banco
          // resterebbe verde — qui si gira a zoom 1 — e avrebbe smesso di dire
          // quello che dice di dire.
          const passo = (parseFloat(getComputedStyle(g).backgroundSize) || 0) / (state.floorView.zoom || 1);
          return { x: n.x, y: n.y, passoDisegnato: passo, zoom: state.floorView.zoom };
        });
        return { durante, dopo };
      };

      // ── Griglia SPENTA: si ferma dove la lasci ──────────────────────────
      const spenta = await trascina(false);
      assert.equal(spenta.durante.left, spenta.durante.x + 'px',
        'il rettangolo della stanza SEGUE il cursore mentre trascini (non solo il dato)');
      assert.equal(spenta.durante.top, spenta.durante.y + 'px', 'idem in verticale');
      assert.ok(Math.abs((spenta.dopo.x - 60) - 37) <= 1,
        'griglia spenta: la stanza si sposta esattamente di quanto si è spostato il puntatore (' + (spenta.dopo.x - 60) + ' invece di 37; sotto il rilascio: ' + spenta.durante.sotto + ', dentro la planimetria: ' + spenta.durante.dentroFloorplan + ')');
      assert.ok(Math.abs((spenta.dopo.y - 60) - 13) <= 1, 'griglia spenta: idem in verticale');

      // ── Griglia ACCESA: si ferma sul passo che vedi disegnato ───────────
      const accesa = await trascina(true);
      assert.equal(accesa.durante.left, accesa.durante.x + 'px', 'anche con la griglia accesa il rettangolo segue');
      assert.ok(accesa.dopo.passoDisegnato > 0, 'la griglia deve dichiarare un passo');
      // ⚠️ Il passo NON è ricopiato qui: si legge da ciò che la griglia disegna.
      // Se qualcuno cambia il disegno senza cambiare l\'aggancio (o viceversa),
      // questa riga diventa rossa — è il difetto «disegnata a 40, aggancio a 20».
      assert.equal(accesa.dopo.x % accesa.dopo.passoDisegnato, 0,
        'griglia accesa: ci si ferma sulla linea che la griglia disegna (x=' + accesa.dopo.x + ', passo=' + accesa.dopo.passoDisegnato + ')');
      assert.equal(accesa.dopo.y % accesa.dopo.passoDisegnato, 0, 'idem in verticale');
    });

    await t.test('Planimetria: la griglia non ha bordo — copre la vista a ogni panoramica e a ogni zoom', async () => {
      // ⚠️ Perché questo banco esiste. La griglia era il background di
      // #floor-canvas, un rettangolo di 5000×5000px: finiva dove finiva quello, e
      // bastava trascinare 200px oltre l'origine per trovare il vuoto — l'angolo
      // della tela coincide con quello della vista. Ora è figlia della VISTA e a
      // muoversi è il suo background-position, che non ha estremi.
      // Si provano le tre cose che possono rompersi, non la regola CSS:
      //   ① che copra la vista anche a 9000px dall'origine (col disegno vecchio là
      //      la griglia era interamente fuori schermo);
      //   ② che il motivo segua la panoramica invece di restare fermo;
      //   ③ l'invariante che rende la griglia VERA — ogni riga disegnata è una
      //      posizione di aggancio. Sotto zoom basso il passo si RADDOPPIA (le
      //      righe diventano un sottoinsieme dei punti di aggancio); se qualcuno
      //      lo dimezzasse si disegnerebbero righe dove non si aggancia niente, e
      //      questa riga diventerebbe rossa.
      const r = await page.evaluate(() => {
        const fp = document.getElementById('floorplan');
        const g = document.getElementById('floorplan-grid');
        const orig = { x: state.floorView.x, y: state.floorView.y, zoom: state.floorView.zoom };
        const R = (e) => { const b = e.getBoundingClientRect(); return { sx: Math.round(b.x), sy: Math.round(b.y), dx: Math.round(b.right), giu: Math.round(b.bottom) }; };
        const misura = (x, y, z) => {
          state.floorView.x = x; state.floorView.y = y; state.floorView.zoom = z;
          updateTransforms();
          const cs = getComputedStyle(g);
          const cella = parseFloat(cs.backgroundSize);
          const bp = cs.backgroundPosition.split(' ').map(parseFloat);
          const vp = R(fp), gr = R(g);
          return {
            z, cella, passoModello: cella / z,
            copre: gr.sx === vp.sx && gr.sy === vp.sy && gr.dx === vp.dx && gr.giu === vp.giu,
            segue: bp[0] === x && bp[1] === y,
          };
        };
        const casi = [[0, 0, 1], [-9000, -7000, 1], [-9000, -7000, 2.5], [340, -120, 0.2], [0, 0, 0.05]].map((a) => misura(a[0], a[1], a[2]));
        const ordine = Array.from(fp.children).map((c) => c.id);
        state.floorView.x = orig.x; state.floorView.y = orig.y; state.floorView.zoom = orig.zoom;
        updateTransforms();
        return { casi, ordine };
      });
      // Il passo di aggancio NON è ricopiato qui: si legge da ciò che la griglia
      // disegna a zoom 1, come nel banco sopra. Un numero scritto due volte è la
      // premessa del difetto «disegnata a 40, aggancio a 20».
      const passo = r.casi[0].passoModello;
      assert.ok(passo > 0, 'la griglia deve dichiarare un passo');
      for (const c of r.casi) {
        assert.ok(c.copre, 'zoom ' + c.z + ': la griglia copre tutta la vista (col disegno vecchio, a 9000px dall’origine era interamente fuori schermo)');
        assert.ok(c.segue, 'zoom ' + c.z + ': il motivo segue la panoramica — background-position = floorView, o la griglia resta ferma mentre la planimetria scorre');
        const multiplo = c.passoModello / passo;
        assert.ok(Math.abs(multiplo - Math.round(multiplo)) < 1e-9 && multiplo >= 1,
          'zoom ' + c.z + ': ogni riga disegnata è una posizione di aggancio (passo modello ' + c.passoModello + ', cioè ' + multiplo + '× quello di aggancio). Sotto zoom basso il passo si RADDOPPIA, mai si dimezza.');
      }
      assert.ok(r.ordine.indexOf('floorplan-grid') < r.ordine.indexOf('floor-canvas'),
        "la griglia sta PRIMA della tela nel DOM: fra fratelli posizionati a z-index 0/auto decide l'ordine del DOM, e dopo la tela coprirebbe apparati e cavi");
    });

    await t.test('Planimetria: il PIANO si trascina e si cancella come la stanza', async () => {
      // ⚠️ Perché questo banco esiste. Il livello di interazione riconosceva un
      // contenitore da un ELENCO di classi scritto a mano (`.floor-node,
      // .floor-room`), nato quando la stanza era l'unico contenitore. Il giorno in
      // cui è nato il PIANO l'elenco non l'ha seguito: il piano si disegnava e si
      // ridimensionava — la maniglia risale al parentElement e non passa da quel
      // selettore — ma non si poteva né spostare né cancellare, perché senza
      // selezione deleteNode() esce alla prima riga. Nessun errore, nessun rosso:
      // un selettore che non trova niente non si lamenta. Il banco prova le due
      // AZIONI che mancavano, non la classe che le abilita: se domani cambia il
      // modo di marcare i contenitori, qui resta rosso solo se si rompe l'uso.
      await page.evaluate(() => {
        ['audit-overlay', 'spare-overlay'].forEach((id) => { const o = document.getElementById(id); if (o) o.style.display = 'none'; });
        const um = document.getElementById('user-manager-overlay'); if (um) um.classList.remove('open');
        document.querySelectorAll('.modal-overlay.open, .overlay.open').forEach(o => o.classList.remove('open'));
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.nodes.push({ id: 'piA', type: 'storey', name: 'Piano 1', x: 60, y: 60, w: 220, h: 220, color: '#111a22' });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        state.floorView.x = 0; state.floorView.y = 0; state.floorView.zoom = 1;
        _viewMode = 'map';
        toggleFloorGrid(false);   // griglia spenta: il delta si legge esatto, senza aggancio
        renderAll();
      });

      // ── Trascinamento ────────────────────────────────────────────────────
      const b = await rectStabile('.floor-storey[data-id="piA"]');
      const x0 = Math.round(b.x + 40), y0 = Math.round(b.y + 40);
      await page.mouse.move(x0, y0);
      await page.mouse.down();
      await page.mouse.move(x0 + 8, y0 + 8);      // supera la soglia dei 5px
      await page.mouse.move(x0 + 37, y0 + 13);    // delta dispari, di proposito
      await page.mouse.up();

      const dopo = await page.evaluate(() => {
        const n = nodeById('piA');
        const el = document.querySelector('[data-id="piA"]');
        return { x: n.x, y: n.y, left: el ? el.style.left : '', cls: el ? el.className : '' };
      });
      assert.ok(Math.abs((dopo.x - 60) - 37) <= 1,
        'il PIANO si sposta di quanto si è spostato il puntatore (' + (dopo.x - 60) + ' invece di 37)');
      assert.ok(Math.abs((dopo.y - 60) - 13) <= 1, 'idem in verticale (' + (dopo.y - 60) + ' invece di 13)');
      assert.equal(dopo.left, dopo.x + 'px', 'il rettangolo SEGUE il dato (non solo il dato si sposta)');
      assert.ok(/\bselected\b/.test(dopo.cls),
        'dopo il click il piano risulta SELEZIONATO: senza selezione non è cancellabile (classi: ' + dopo.cls + ')');

      // ── Cancellazione col tasto Canc ─────────────────────────────────────
      await page.keyboard.press('Delete');
      const nelModello = await page.evaluate(() => !!nodeById('piA'));
      assert.equal(nelModello, false, 'il piano sparisce dal modello col tasto Canc');
      // ⚠️ Il ridisegno è differito di un frame (renderAll è debounced su rAF):
      // leggere il DOM subito dopo il tasto misura il frame PRECEDENTE, e il primo
      // giro è fallito così — il modello era già pulito, il rettangolo «ancora lì».
      // Si ASPETTA la sparizione invece di fotografarla: un rosso qui vuol dire che
      // il rettangolo resta davvero, non che siamo arrivati un frame presto.
      await page.waitForFunction(() => !document.querySelector('[data-id="piA"]'), { timeout: 3000 });
    });

    await t.test('Assistente AI (scheletro): 3ª tab + entry toolbar + shortcut «A» + scheda impostazioni + a11y', async () => {
      await page.evaluate(() => {
        ['audit-overlay', 'spare-overlay'].forEach((id) => { const o = document.getElementById(id); if (o) o.style.display = 'none'; });
        const um = document.getElementById('user-manager-overlay'); if (um) um.classList.remove('open');
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        if (typeof switchRightTab === 'function') switchRightTab('rack');
      });

      // 1) ASSE B — app-ai: openAssistant resta pubblicata (shortcut «A» + entry
      //    chiamano su window), ma le 5 superfici migrate a event delegation
      //    (data-act) sono USCITE da window e sono cablate nel DOM.
      const api = await page.evaluate(() => ({
        openAssistant: typeof openAssistant,
        gone: ['openAiSettings', 'aiClearChat', 'aiSend', 'aiCfgSave', 'aiCfgPreview']
          .filter((n) => typeof window[n] !== 'undefined'),
        acts: ['ai-settings-open', 'ai-clear', 'ai-send', 'ai-cfg-save', 'ai-cfg-preview']
          .filter((k) => !!document.querySelector('[data-act="' + k + '"]')),
      }));
      assert.equal(api.openAssistant, 'function', 'openAssistant resta pubblicata (shortcut «A» / entry toolbar)');
      assert.deepEqual(api.gone, [], 'le 5 fn assistente migrate a data-act NON sono più su window: ' + api.gone.join(', '));
      assert.equal(api.acts.length, 5, 'i 5 bottoni assistente sono cablati con data-act (il robot della testata è diventato l\'ingranaggio nel pannello: stesso data-act ai-settings-open): ' + api.acts.join(', '));

      // 2) switchRightTab('ai') attiva tab+pannello, nasconde il rack, aggiorna aria-selected
      const sw = await page.evaluate(() => {
        switchRightTab('ai');
        const tabAi = document.getElementById('tab-ai');
        const aw = document.getElementById('ai-panel-wrap');
        return {
          rightTab: typeof _rightTab !== 'undefined' ? _rightTab : null,
          tabActive: tabAi.classList.contains('active'),
          tabRole: tabAi.getAttribute('role'),
          tabAriaSel: tabAi.getAttribute('aria-selected'),
          panelActive: aw.classList.contains('active'),
          panelRole: aw.getAttribute('role'),
          rackHidden: document.getElementById('rack-viewport').style.display === 'none',
          propsAria: document.getElementById('tab-props').getAttribute('aria-selected'),
        };
      });
      assert.equal(sw.rightTab, 'ai', '_rightTab = ai');
      assert.ok(sw.tabActive, 'la tab Assistente è attiva');
      assert.equal(sw.tabRole, 'tab', 'role=tab sulla tab (a11y)');
      assert.equal(sw.tabAriaSel, 'true', 'aria-selected=true sulla tab attiva');
      assert.equal(sw.propsAria, 'false', 'aria-selected=false sulle altre tab');
      assert.ok(sw.panelActive, '#ai-panel-wrap è attivo');
      assert.equal(sw.panelRole, 'tabpanel', 'role=tabpanel sul pannello (a11y)');
      assert.ok(sw.rackHidden, 'il rack-viewport è nascosto con la tab AI attiva');

      // 3) Empty-state «non configurato» presente + i18n statica applicata (IT)
      const empty = await page.evaluate(() => {
        const p = document.getElementById('ai-panel');
        return {
          hasRobot: !!p.querySelector('.ai-empty-icon'),
          title: (p.querySelector('.ai-empty-title')?.textContent || '').trim(),
          hasConfigBtn: !!p.querySelector('button[data-act="ai-settings-open"]'),
          footer: (p.querySelector('.ai-foot')?.textContent || '').trim(),
        };
      });
      assert.ok(empty.hasRobot, 'icona robot nell\'empty-state');
      assert.ok(/non è ancora configurato/i.test(empty.title), 'titolo empty-state tradotto (IT): ' + empty.title);
      assert.ok(empty.hasConfigBtn, 'pulsante «Configura» (apre la scheda AI)');
      assert.ok(empty.footer.length > 10, 'footer advisory presente');

      // 4) openAssistant() da un'altra tab → porta alla tab AI
      const viaEntry = await page.evaluate(() => {
        switchRightTab('rack');
        openAssistant();
        return { rightTab: _rightTab, panelActive: document.getElementById('ai-panel-wrap').classList.contains('active') };
      });
      assert.equal(viaEntry.rightTab, 'ai', 'openAssistant() (entry toolbar) apre la tab AI');
      assert.ok(viaEntry.panelActive, 'openAssistant() attiva il pannello AI');

      // 5) shortcut tastiera «A» (gesto reale) → apre l'assistente
      await page.evaluate(() => {
        switchRightTab('rack');
        if (typeof selType !== 'undefined') { selType = null; selId = null; }
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
      });
      await page.keyboard.press('a');
      await page.waitForTimeout(80);
      const viaKey = await page.evaluate(() => _rightTab);
      assert.equal(viaKey, 'ai', 'il tasto «A» apre la tab Assistente');

      // 6) scheda AI nel modale «Impostazioni»: click DELEGATO sulla tab
      //    (data-act="settings-tab" data-tab="ai") → _aiCfgLoad popola i campi via
      //    fetch (async). ASSE B: umSwitchTab non è più su window.
      await page.evaluate(() => { document.getElementById('set-tab-ai').click(); });
      await page.waitForFunction(() => {
        const el = document.getElementById('ai-cfg-endpoint');
        return !!(el && el.value && el.value.length > 0);
      }, null, { timeout: 5000 });
      const cfg = await page.evaluate(() => ({
        tabActive: document.getElementById('set-tab-ai').classList.contains('active'),
        paneActive: document.getElementById('set-pane-ai').classList.contains('active'),
        endpointDefault: (document.getElementById('ai-cfg-endpoint') || {}).value || '',
        keyType: (document.getElementById('ai-cfg-key') || {}).type || '',
      }));
      assert.ok(cfg.tabActive && cfg.paneActive, 'settingsSwitchTab("ai") attiva scheda + pane AI');
      assert.equal(cfg.endpointDefault, 'http://localhost:11434/v1', 'endpoint default = Ollama locale (privacy), caricato dal server');
      assert.equal(cfg.keyType, 'password', 'la chiave API è un campo password (write-only)');
    });

    await t.test('Assistente AI: salvare la config aggiorna SUBITO il pannello (empty-state→chat, senza cambiare tab)', async () => {
      // Parti da DISABILITATO → empty-state visibile, chat nascosta.
      await page.evaluate(async () => {
        await fetch('/api/ai/config', {
          method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false }),
        });
        if (typeof switchRightTab === 'function') switchRightTab('ai');   // _aiPanelOpen rilegge la config
      });
      await page.waitForFunction(() => {
        const e = document.getElementById('ai-empty');
        const c = document.getElementById('ai-chat');
        return !!(e && e.style.display !== 'none' && c && c.style.display === 'none');
      }, null, { timeout: 5000 });

      // Compila il form della scheda AI e SALVA (gesto = aiCfgSave) restando sulla tab Assistente.
      await page.evaluate(() => { document.getElementById('set-tab-ai').click(); });
      await page.waitForFunction(() => {
        const el = document.getElementById('ai-cfg-endpoint');
        return !!(el && el.value && el.value.length > 0);
      }, null, { timeout: 5000 });
      await page.evaluate(() => {
        document.getElementById('ai-cfg-enabled').checked = true;
        document.getElementById('ai-cfg-endpoint').value = 'http://127.0.0.1:11434/v1';   // LAN → chip «Locale»
        // Salva via CLICK DELEGATO (data-act="ai-cfg-save") — prova end-to-end
        // dell'harness ASSE B: aiCfgSave non è più su window.
        document.getElementById('ai-cfg-save').click();
      });
      // SENZA cambiare tab: il pannello riflette subito enabled (chat) + endpoint (chip Locale).
      await page.waitForFunction(() => {
        const e = document.getElementById('ai-empty');
        const c = document.getElementById('ai-chat');
        const chip = document.getElementById('ai-chip-status');
        return !!(c && c.style.display !== 'none' && e && e.style.display === 'none' &&
                  chip && /Locale|Local/.test(chip.textContent || ''));
      }, null, { timeout: 5000 });
    });

    await t.test('Assistente AI L0: config round-trip (PUT→GET mascherato, chiave mai esposta) + preview sanitizzato', async () => {
      const r = await page.evaluate(async () => {
        const put = await fetch('/api/ai/config', {
          method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true, endpoint: 'https://api.example.com/v1', model: 'llama3.1', key: 'sk-LEAKTEST-123' }),
        });
        const putStatus = put.status;
        const getText = await (await fetch('/api/ai/config', { credentials: 'same-origin' })).text();
        const list = await (await fetch('/api/projects', { credentials: 'same-origin' })).json();
        const pid = Array.isArray(list) && list.length ? list[0].id : null;
        let previewText = '';
        if (pid != null) {
          const pv = await fetch('/api/ai/preview', {
            method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ projectId: pid }),
          });
          previewText = await pv.text();
        }
        return { putStatus, getText, getJson: JSON.parse(getText), pid, previewText, preview: previewText ? JSON.parse(previewText) : null };
      });
      assert.equal(r.putStatus, 200, 'PUT config ok (sessione dev = admin)');
      assert.equal(r.getJson.enabled, true, 'enabled persistito sul server');
      assert.equal(r.getJson.model, 'llama3.1', 'model persistito');
      assert.equal(r.getJson.keySet, true, 'keySet=true dopo aver salvato una chiave');
      assert.ok(!('key' in r.getJson), 'la config restituita non contiene il campo key');
      assert.ok(!/sk-LEAKTEST-123/.test(r.getText), 'la CHIAVE non compare mai nella config restituita (paletto sicurezza)');
      assert.ok(r.pid != null, 'progetto corrente disponibile per il preview');
      assert.ok(r.preview && r.preview.context && r.preview.context.summary, 'il preview restituisce il contesto sanitizzato');
      assert.ok(!/sk-LEAKTEST-123/.test(r.previewText), 'la chiave non compare nel preview');
    });

    await t.test('Assistente AI: chat end-to-end con provider MOCK (config → invio → risposta + grounding nel contesto)', async () => {
      // Provider OpenAI-compatibile finto in-process: cattura la richiesta e
      // risponde con un contenuto canned → pipe deterministico, niente modello vero.
      let seen = null;
      const mock = http.createServer((req, res) => {
        let b = '';
        req.on('data', (c) => { b += c; });
        req.on('end', () => {
          seen = { url: req.url, body: b };
          res.writeHead(200, { 'Content-Type': 'application/json' });
          // La risposta cita un IP INVENTATO (TEST-NET-3, mai in un progetto reale)
          // → chip ⚠ (anti-invenzione, L1) + un blocco ```yaml → card-bozza (L3).
          const content = 'RISPOSTA-MOCK: dal tuo inventario; nodo sconosciuto 203.0.113.250.\n\n```yaml\n- hosts: all\n  tasks:\n    - ansible.builtin.ping:\n```';
          res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
        });
      });
      await new Promise((r) => mock.listen(0, '127.0.0.1', r));
      const mockPort = mock.address().port;
      try {
        // Abilita + punta al mock (nessuna key → endpoint LAN = «Locale»).
        await page.evaluate(async (ep) => {
          await fetch('/api/ai/config', {
            method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ enabled: true, endpoint: ep, model: 'mock', key: '' }),
          });
        }, `http://127.0.0.1:${mockPort}/v1`);

        // Aprendo la tab, _aiPanelOpen rilegge la config → mostra la chat.
        await page.evaluate(() => { if (typeof switchRightTab === 'function') switchRightTab('ai'); });
        await page.waitForFunction(() => {
          const c = document.getElementById('ai-chat');
          return !!(c && c.style.display !== 'none');
        }, null, { timeout: 5000 });

        // Semina un Drift VIVO nel runtime del browser (NON nel JSON): _aiCollectLiveFacts
        // deve allegarlo alla POST e il server ri-sanitizzarlo nel contesto (liveFacts L1).
        await page.evaluate(() => {
          window._driftReport = { undocumented: [{ key: 'dev:x', mac: 'de:ad:be:ef:00:01', label: 'mystery', vlan: 99 }] };
        });

        // Gesto reale: digita + clic Invia.
        await page.fill('#ai-input', 'Chi è sulla VLAN 20?');
        await page.click('#ai-send-btn');
        await page.waitForFunction(
          () => /RISPOSTA-MOCK/.test((document.getElementById('ai-messages') || {}).textContent || ''),
          null, { timeout: 8000 });

        const ui = await page.evaluate(() => {
          const g = document.querySelector('#ai-chat .ai-gear');
          return {
            msgs: document.getElementById('ai-messages').textContent || '',
            chip: (document.getElementById('ai-chip-status') || {}).textContent || '',
            gearVisible: !!(g && g.offsetParent !== null),   // ingranaggio impostazioni raggiungibile anche a chat aperta (admin)
            // copia per-messaggio (stile chat Claude): un'iconcina su input utente + output AI
            copyBtns: document.querySelectorAll('#ai-messages .ai-msg-copy').length,
          };
        });
        assert.match(ui.msgs, /Chi è sulla VLAN 20\?/, 'la domanda utente compare in chat');
        assert.match(ui.msgs, /RISPOSTA-MOCK/, 'la risposta del provider compare in chat');
        assert.match(ui.chip, /Locale|Local/, 'chip privacy «Locale» (endpoint LAN, niente key)');
        assert.ok(ui.gearVisible, 'l\'ingranaggio impostazioni resta accessibile nella testata della chat (admin)');
        assert.ok(ui.copyBtns >= 2, 'copia per-messaggio presente su domanda utente + risposta AI (stile Claude)');

        // Il provider ha ricevuto system-prompt (grounding) + contesto + turno utente.
        assert.ok(seen, 'il mock provider ha ricevuto la richiesta');
        assert.match(seen.url, /\/v1\/chat\/completions$/, 'POST a /chat/completions');
        const payload = JSON.parse(seen.body);
        assert.equal(payload.messages[0].role, 'system', 'primo messaggio = system');
        assert.match(payload.messages[0].content, /GROUNDING/, 'il system-prompt porta le regole di grounding');
        assert.match(payload.messages[0].content, /context:/, 'il contesto sanitizzato è incluso nel system');
        assert.equal(payload.messages[payload.messages.length - 1].content, 'Chi è sulla VLAN 20?', 'ultimo turno = domanda utente');
        assert.ok(!/SUPERSECRET|community/i.test(seen.body), 'nessun segreto nel payload verso il provider');
        // I liveFacts (Drift dal runtime browser) sono arrivati al provider via contesto.
        assert.match(seen.body, /de:ad:be:ef:00:01/, 'il Drift vivo (non-documentato) viaggia nel contesto sanitizzato');

        // Grounding: l'IP inventato 203.0.113.250 → chip ⚠ «riferimento non trovato».
        const grounding = await page.evaluate(() => {
          const chips = [...document.querySelectorAll('#ai-messages .ai-cite-chip')];
          const unknown = chips.find((c) => c.classList.contains('ai-cite-unknown'));
          return { unknownText: unknown ? unknown.textContent : null };
        });
        assert.ok(grounding.unknownText && /203\.0\.113\.250/.test(grounding.unknownText),
          'il controllo anti-invenzione marca l\'IP citato ma assente dai dati');

        // L3: il blocco ```yaml → card-bozza con banner «non applicata» + Copia.
        const draft = await page.evaluate(() => {
          const card = document.querySelector('#ai-messages .ai-draft');
          return {
            present: !!card,
            warn: !!(card && card.classList.contains('ai-draft-warn')),
            code: card ? (card.querySelector('.ai-draft-code') || {}).textContent || '' : '',
            hasCopy: !!(card && card.querySelector('.ai-draft-copy')),
          };
        });
        assert.ok(draft.present && draft.warn, 'la bozza Ansible è una card con banner «non applicata»');
        assert.ok(draft.hasCopy, 'la card-bozza ha il bottone Copia');
        assert.match(draft.code, /hosts: all/, 'il codice della bozza è preservato');

        // L4: aiExplain semina la domanda e la invia (loop «Spiega» dal Drift).
        const explainOffWin = await page.evaluate(() => typeof aiExplainDrift === 'undefined');
        assert.ok(explainOffWin, 'ASSE B: aiExplainDrift ritirata da window (bottone «Spiega» del Drift via data-act="drift-explain")');
        await page.evaluate(() => { if (typeof aiExplain === 'function') aiExplain('DOMANDA-L4'); });
        await page.waitForFunction(
          () => /DOMANDA-L4/.test((document.getElementById('ai-messages') || {}).textContent || ''),
          null, { timeout: 5000 });

        // Cestino «Pulisci chat»: compare a conversazione avviata → click → reset.
        const clearVisible = await page.evaluate(() => {
          const b = document.getElementById('ai-clear-btn');
          return !!(b && b.offsetParent !== null);
        });
        assert.ok(clearVisible, 'il cestino «Pulisci chat» compare a conversazione avviata');
        await page.click('#ai-clear-btn');
        // Reset = la risposta del provider (marcatore univoco, mai nel saluto/esempi)
        // sparisce e il cestino si ri-nasconde (conversazione vuota → torna il saluto).
        await page.waitForFunction(() => {
          const msgs = (document.getElementById('ai-messages') || {}).textContent || '';
          const b = document.getElementById('ai-clear-btn');
          return !/RISPOSTA-MOCK/.test(msgs) && !!(b && b.offsetParent === null);
        }, null, { timeout: 5000 });
      } finally {
        await new Promise((r) => mock.close(r));
      }
    });

    await t.test('Onboarding §4d: chip «prossimo passo» (empty-state) + spotlight sul bottone reale + passo che evolve', async () => {
      // L'onboarding deve guidare ANCHE prima di configurare un modello → forziamo
      // l'assistente DISABILITATO così è visibile l'empty-state (non la chat).
      await page.evaluate(async () => {
        await fetch('/api/ai/config', {
          method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: false, endpoint: 'http://localhost:11434/v1', model: '', key: '' }),
        });
      });

      // Stato 1: rete VUOTA, nessuna Verifica → passo «Scopri».
      await page.evaluate(() => {
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes = []; state.links = [];   // svuota i nodi demo → rete vuota davvero
        window._driftReport = null;
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        if (typeof switchRightTab === 'function') { switchRightTab('rack'); switchRightTab('ai'); }
      });
      await page.waitForFunction(() => {
        const e = document.getElementById('ai-empty');
        const chip = document.querySelector('#ai-empty .ai-nextstep');
        return !!(e && e.style.display !== 'none' && chip);
      }, null, { timeout: 5000 });

      const s1 = await page.evaluate(() => {
        const chip = document.querySelector('#ai-empty .ai-nextstep');
        const act = chip && chip.querySelector('.ai-nextstep-act');
        return { text: chip ? (chip.querySelector('.ai-nextstep-txt') || {}).textContent || '' : '', actText: act ? act.textContent : '' };
      });
      assert.match(s1.text, /Scopri|Discover/, 'rete vuota → passo «Scopri»: ' + s1.text);
      assert.ok(/Mostrami|Show me/.test(s1.actText), 'azione «Mostrami» (spotlight) presente: ' + s1.actText);

      // Click «Mostrami» (gesto reale) → illumina il bottone REALE #btn-discover.
      await page.click('#ai-empty .ai-nextstep-act');
      const lit = await page.evaluate(() => {
        const b = document.getElementById('btn-discover');
        return !!(b && b.classList.contains('coach-spotlight'));
      });
      assert.ok(lit, 'lo spotlight (coach-mark) illumina il bottone reale «Scopri»');

      // PERSISTENZA: il faro resta acceso (nessun auto-spegnimento a tempo)…
      await page.waitForTimeout(350);
      const persisted = await page.evaluate(() => document.getElementById('btn-discover').classList.contains('coach-spotlight'));
      assert.ok(persisted, 'il faro resta acceso finché non lo si clicca (niente timer)');
      // …e si spegne SOLO quando si clicca il bottone illuminato (neutralizzo la
      // DELEGA — il bottone ora usa data-act, non onclick — per non aprire la
      // discovery: testo solo lo spegnimento. Lo spotlight-clear è un listener
      // `click` diretto sull'elemento (app-ai.js), indipendente dal data-act).
      const cleared = await page.evaluate(() => {
        const b = document.getElementById('btn-discover');
        b.removeAttribute('data-act'); b.click();
        return !b.classList.contains('coach-spotlight');
      });
      assert.ok(cleared, 'cliccando il bottone illuminato il faro si spegne');

      // Stato 2: device documentati ma SENZA Verifica → il passo evolve in «Verifica».
      await page.evaluate(() => {
        state.nodes.push({ id: 'ob1', type: 'switch', name: 'OB-SW', rackId: state.currentRack, rackU: 1, sizeU: 1, ip: '10.0.0.2', mac: '00:11:22:33:44:aa', integration: { driver: 'snmp' } });
        window._driftReport = null;
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        if (typeof switchRightTab === 'function') { switchRightTab('rack'); switchRightTab('ai'); }   // ri-render empty-state
      });
      await page.waitForFunction(() => {
        const chip = document.querySelector('#ai-empty .ai-nextstep .ai-nextstep-txt');
        return !!(chip && /Verifica|Verify/.test(chip.textContent || ''));
      }, null, { timeout: 5000 });
      const s2 = await page.evaluate(() => {
        const act = document.querySelector('#ai-empty .ai-nextstep .ai-nextstep-act');
        // simula il click → deve illuminare #btn-drift
        if (act) act.click();
        const b = document.getElementById('btn-drift');
        return { litDrift: !!(b && b.classList.contains('coach-spotlight')) };
      });
      assert.ok(s2.litDrift, 'con device non verificati lo spotlight punta a «Verifica» (#btn-drift)');

      // Dismiss «×»: chiude il chip per quel passo → sparisce.
      await page.evaluate(() => {
        const x = document.querySelector('#ai-empty .ai-nextstep .ai-nextstep-x');
        if (x) x.click();
      });
      const dismissed = await page.evaluate(() => !document.querySelector('#ai-empty .ai-nextstep'));
      assert.ok(dismissed, 'il chip si nasconde dopo «×» (dismiss per-passo)');
    });

    await t.test('Sync: materializza gateway annunciato; intermediario inferito → segmento L2 (ruolo suggerito)', async () => {
      const errBefore = pageErrors.length;
      await page.evaluate(() => {
        state.nodes.push({ id: 'e2eGs', type: 'switch', name: 'E2E GS', rackId: null, ports: 24 });
        state.ports['e2eGs-23'] = { ifName: 'Gi23' };
        state.ports['e2eGs-24'] = { ifName: 'Gi24' };
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
      });
      const POLL = [{
        nodeId: 'e2eGs',
        fdbTable: { 'ec:71:db:49:58:05': 'Gi24', 'ec:71:db:4f:bd:51': 'Gi24' }, // 2 webcam su Gi24
        neighbors: [{ localPort: 'Gi23', remoteDevice: 'd4:1a:d1:82:11:20', remoteMac: 'd4:1a:d1:82:11:20', remoteIP: '', protocol: 'LLDP' }],
        suggestedSharedSegments: [],
      }];
      const first = await page.evaluate((poll) => {
        const r = materializeTopologyNodes(poll);
        const gw = state.nodes.find(n => n.identitySource === 'lldp' && n.mac === 'd4:1a:d1:82:11:20');
        const inf = state.nodes.find(n => n.identitySource === 'inferred' && n.type === 'switch');
        const gwLink = gw ? state.links.find(l => String(l.src).indexOf(gw.id + '-') === 0 || String(l.dst).indexOf(gw.id + '-') === 0) : null;
        const seg = state.ports['e2eGs-24'] || {};
        return {
          nodes: r.nodes, segments: r.segments, hasGateway: !!gw, gwRack: gw ? !!gw.rackId : false,
          gwLinked: !!gwLink,
          gwLinkProto: gwLink ? gwLink.protocol : null,
          gwLinkState: (gwLink && typeof linkState === 'function') ? linkState(gwLink).key : null,
          hasInferredNode: !!inf,
          segHint: !!seg.sharedSegmentHint, segRole: seg.sharedSegmentRoleSuggested || null,
        };
      }, POLL);
      assert.ok(first.hasGateway, 'gateway annunciato materializzato (identitySource lldp)');
      assert.ok(first.gwRack, 'il gateway è in un RACK');
      assert.ok(first.gwLinked, 'il gateway è cablato alla porta 23 annunciata');
      assert.notEqual(first.gwLinkProto, 'LLDP', 'il cavo del gateway materializzato NON è etichettato LLDP');
      assert.equal(first.gwLinkState, 'ambiguous', 'il cavo del gateway nasce "da confermare"');
      assert.ok(!first.hasInferredNode, 'NESSUN nodo switch inferito auto-creato (lo gestisce il pannello Segmento L2)');
      assert.equal(first.nodes, 1, 'un solo nodo materializzato: il gateway');
      assert.ok(first.segments >= 1, 'almeno un segmento L2 segnalato (porta 24)');
      assert.ok(first.segHint, 'la porta 24 è marcata come segmento condiviso (hint)');
      assert.equal(first.segRole, 'switch', '2 webcam wired → ruolo suggerito = switch');
      const second = await page.evaluate((poll) => materializeTopologyNodes(poll), POLL);
      assert.equal(second.nodes, 0, 're-run = 0 nodi (idempotente)');
      const errs = pageErrors.slice(errBefore);
      assert.equal(errs.length, 0, 'nessun errore JS: ' + errs.join(' | '));
    });

    await t.test('Sync: il vicino annunciato nasce del TIPO che dichiara — AP/telefono sul piano, server in rack, non sempre «switch»', async () => {
      const errBefore = pageErrors.length;
      await page.evaluate(() => {
        state.nodes.push({ id: 'e2eTy', type: 'switch', name: 'E2E TY', rackId: null, ports: 24 });
        for (const k of [1, 2, 3, 4, 5]) state.ports['e2eTy-' + k] = { ifName: 'Gi' + k };
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
      });
      const POLL = [{
        nodeId: 'e2eTy', fdbTable: {}, suggestedSharedSegments: [],
        neighbors: [
          { localPort: 'Gi1', remoteDevice: 'AP-PIANO1', remoteMac: 'aa:00:00:00:10:01', remoteIP: '10.77.0.11', protocol: 'LLDP',
            remotePlatform: 'UniFi AP U6-Lite', remoteCaps: '3000' },
          { localPort: 'Gi2', remoteDevice: 'SEP00AA00AA0002', remoteMac: '', remoteIP: '10.77.0.12', protocol: 'CDP',
            remotePlatform: 'Cisco IP Phone 8841', remoteCaps: '00000090' },
          { localPort: 'Gi3', remoteDevice: 'srv-db01', remoteMac: 'aa:00:00:00:10:03', remoteIP: '10.77.0.13', protocol: 'LLDP',
            remotePlatform: 'Linux srv-db01 5.15.0-91-generic', remoteCaps: '0100' },
          { localPort: 'Gi4', remoteDevice: 'RT-BORDO', remoteMac: 'aa:00:00:00:10:04', remoteIP: '127.0.0.1', protocol: 'LLDP',
            remotePlatform: '', remoteCaps: '0800' },
          { localPort: 'Gi5', remoteDevice: 'MUTO-1', remoteMac: 'aa:00:00:00:10:05', remoteIP: '', protocol: 'LLDP' },
        ],
      }];
      const r = await page.evaluate((poll) => {
        const res = materializeTopologyNodes(poll);
        const by = (mac) => state.nodes.find(n => n.mac === mac);
        const pick = (n) => n && ({ type: n.type, rack: !!n.rackId, floor: typeof n.x === 'number' && typeof n.y === 'number',
                                    ip: n.ip, src: n.identitySource, inferred: !!n.inferred });
        const phone = state.nodes.find(n => n.hostname === 'SEP00AA00AA0002');
        const floorPts = state.nodes.filter(n => n.inferred && typeof n.x === 'number').map(n => n.x + ',' + n.y);
        return { made: res.nodes, links: res.links, ap: pick(by('aa:00:00:00:10:01')), phone: pick(phone), srv: pick(by('aa:00:00:00:10:03')),
                 rt: pick(by('aa:00:00:00:10:04')), mute: pick(by('aa:00:00:00:10:05')), floorPts,
                 madeIds: (res.made || []).length };
      }, POLL);
      assert.equal(r.made, 5);
      assert.equal(r.madeIds, 5, 'ogni nodo nato viene restituito: il riepilogo del Sync li toglie dai «non agganciati»');
      assert.equal(r.links, 5, 'un cavo per vicino');
      assert.deepEqual(r.ap, { type: 'ap', rack: false, floor: true, ip: '10.77.0.11', src: 'lldp', inferred: true }, 'AP: sul piano, non nello scaffale');
      assert.equal(r.phone.type, 'voip');
      assert.equal(r.phone.rack, false);
      assert.equal(r.phone.src, 'cdp', 'il vicino letto via CDP non si dichiara LLDP');
      assert.deepEqual([r.srv.type, r.srv.rack], ['server', true], 'server: in rack');
      assert.deepEqual([r.rt.type, r.rt.rack], ['router', true], 'router: in rack');
      assert.equal(r.rt.ip, '', 'un IP di loopback annunciato NON diventa l\'IP del nodo');
      assert.deepEqual([r.mute.type, r.mute.rack], ['switch', true], 'senza prove: il default storico, in rack');
      assert.equal(new Set(r.floorPts).size, r.floorPts.length, 'i nodi nati sul piano nello stesso giro non si sovrappongono');
      const again = await page.evaluate((poll) => materializeTopologyNodes(poll).nodes, POLL);
      assert.equal(again, 0, 're-run = 0 nodi (idempotente)');
      // Stesso IP di un nodo già nato: non se ne crea un secondo.
      const dup = await page.evaluate(() => {
        state.ports['e2eTy-6'] = { ifName: 'Gi6' };
        const before = state.nodes.length;
        const res = materializeTopologyNodes([{ nodeId: 'e2eTy', fdbTable: {}, suggestedSharedSegments: [], neighbors: [
          { localPort: 'Gi6', remoteDevice: 'AP-RINOMINATO', remoteMac: 'aa:00:00:00:99:99', remoteIP: '10.77.0.11', protocol: 'LLDP' } ] }]);
        return { made: res.nodes, delta: state.nodes.length - before, sameIp: state.nodes.filter(n => n.ip === '10.77.0.11').length };
      });
      assert.deepEqual(dup, { made: 0, delta: 0, sameIp: 1 }, 'due nodi con lo stesso IP sono due identità in conflitto');
      const errs = pageErrors.slice(errBefore);
      assert.equal(errs.length, 0, 'nessun errore JS: ' + errs.join(' | '));
    });

    await t.test('Scopri: il NOME di una riga — sysName per un apparato SNMP, modello dove l\'hostname e\' generico, `dc-01` non e\' un blob', async () => {
      const r = await page.evaluate(() => ({
        // dodici «Catalyst 2960» in colonna non dicono quale sia quale: il nome che l'amministratore ha dato, si'
        snmp: _discDisplayName({ ip: '10.0.0.11', snmpReachable: true, snmpModel: 'Catalyst 2960', hostname: 'SW-ACCESS-01' }),
        // senza hostname leggibile resta il modello
        snmpNoName: _discDisplayName({ ip: '10.0.0.12', snmpReachable: true, snmpModel: 'Catalyst 2960', hostname: '' }),
        // dove l'hostname e' un default generico (mDNS/ONVIF) il modello e' l'identita'
        mdns: _discDisplayName({ ip: '10.0.0.13', hostname: 'IPC-BO', mdns: { model: 'RLC-810A' } }),
        // un nome fatto di sillabe a-f/cifre e' un nome
        dc: _discDisplayName({ ip: '10.0.0.14', hostname: 'dc-01' }),
        // un UUID no: si ricade sull'IP
        uuid: _discDisplayName({ ip: '10.0.0.15', hostname: '5f2a9c1e-0b3d-4c8e-9a41-7d6e2b1f3a90' }),
        // un hostname generico di classe («gateway») nemmeno
        generic: _discDisplayName({ ip: '10.0.0.16', snmpReachable: true, snmpModel: 'RB4011', hostname: 'router' }),
      }));
      assert.equal(r.snmp, 'SW-ACCESS-01');
      assert.equal(r.snmpNoName, 'Catalyst 2960');
      assert.equal(r.mdns, 'RLC-810A');
      assert.equal(r.dc, 'dc-01');
      assert.equal(r.uuid, '10.0.0.15');
      assert.equal(r.generic, 'RB4011', 'un hostname generico non batte il modello');
    });

    await t.test('Export: titoli e nomi dei file portano il nome del progetto APERTO, non «InfraNet Pro»/«infranet»', async () => {
      const r = await page.evaluate(() => {
        const sel = document.getElementById('project-select');
        const opt = sel && sel.selectedOptions && sel.selectedOptions[0];
        const nome = opt ? opt.textContent.trim() : '';
        const X = window._exportInternals;
        const out = { nome, project: X._exportProjectName(), stem: X._exportFileStem() };
        // un nome con spazi, accenti e simboli: lo stem resta un nome di file sicuro e non si svuota
        const old = opt ? opt.textContent : null;
        if (opt) opt.textContent = 'Sede Società & C. / piano 2';
        out.stemSporco = X._exportFileStem();
        if (opt) opt.textContent = '日本語';
        out.stemSoloSimboli = X._exportFileStem();
        if (opt) opt.textContent = old;
        return out;
      });
      assert.ok(r.nome, 'c\'e\' un progetto aperto con un nome');
      assert.equal(r.project, r.nome, 'il titolo e\' il nome del progetto');
      assert.match(r.stem, /^[A-Za-z0-9_-]+$/, 'stem sicuro per un file');
      assert.notEqual(r.stem, 'infranet', 'non il segnaposto');
      assert.equal(r.stemSporco, 'Sede_Societ_C_piano_2', 'spazi, accenti e simboli → un nome di file leggibile');
      assert.equal(r.stemSoloSimboli, 'infranet', 'un nome fatto solo di simboli non lascia un file senza nome');
    });

    // Etichetta di planimetria: PRIMA cosa e', POI dove sta. Lo Scopri, senza
    // hostname, mette l'IP in `node.name` (app-discovery.js `_discDisplayName`):
    // la riga leggibile va DERIVATA dal misurato, senza riscrivere il documento.
    await t.test('Planimetria: etichetta nome-primo — nome vero, riga derivata, e `node.name` mai riscritto', async () => {
      const errBefore = pageErrors.length;
      await page.evaluate(() => {
        state.nodes.push(
          { id: 'e2eLblA', type: 'nasdesktop', name: 'NAS-Backup', ip: '10.9.0.10', brand: 'Synology', x: 40, y: 40 },
          { id: 'e2eLblB', type: 'webcam', name: '10.9.0.20',     ip: '10.9.0.20', brand: 'Reolink',  x: 40, y: 140 },
          { id: 'e2eLblC', type: 'pc',     name: '10.9.0.30',     ip: '10.9.0.30', brand: 'Private',  x: 40, y: 240 },
        );
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        renderAll();
      });
      // renderAll e' coalescato su requestAnimationFrame: dentro un evaluate
      // sincrono il DOM non e' ancora riscritto. Serve un'attesa VERA.
      await page.waitForSelector('#floor-items [data-id="e2eLblC"] .label', { timeout: 5000 });
      const r = await page.evaluate(() => {
        const read = id => {
          const el = document.querySelector(`#floor-items [data-id="${id}"] .label`);
          return el ? {
            name: el.querySelector('.nl-name')?.textContent || '',
            addr: el.querySelector('.nl-addr')?.textContent || '',
            derived: !!el.querySelector('.nl-derived'),
          } : null;
        };
        const stored = id => (state.nodes.find(n => n.id === id) || {}).name;
        return {
          a: read('e2eLblA'), b: read('e2eLblB'), c: read('e2eLblC'),
          storedB: stored('e2eLblB'), storedC: stored('e2eLblC'),
        };
      });
      // Nome dichiarato: vince, e l'IP scende in seconda riga.
      assert.deepEqual(r.a, { name: 'NAS-Backup', addr: '10.9.0.10', derived: false });
      // Nome = IP: riga leggibile derivata da tipo + vendor MISURATI, con il
      // tipo ridotto al token che distingue («Dispositivo IoT» → «IoT»).
      assert.equal(r.b.name, 'Webcam-Reolink', 'tipo breve + vendor OUI');
      assert.equal(r.b.addr, '10.9.0.20', 'l’indirizzo resta sempre visibile');
      assert.ok(r.b.derived, 'la riga derivata è marcata (resa più tenue)');
      assert.equal(r.c.name, 'PC', 'tipo composto «PC / Workstation» ridotto alla prima voce');
      // Il paletto: si cambia il DISPLAY, mai il dato dichiarato.
      assert.equal(r.storedB, '10.9.0.20', 'node.name NON riscritto');
      assert.equal(r.storedC, '10.9.0.30', 'node.name NON riscritto');
      const errs = pageErrors.slice(errBefore);
      assert.equal(errs.length, 0, 'nessun errore JS: ' + errs.join(' | '));
    });

    await t.test('Cambiare VISTA non sporca il DOCUMENTO (Topologia, click fermo) — un pan vero sì', async () => {
      // Regressione 2026-07-23: il bottone Topologia vive DENTRO #floorplan
      // (#map-view-bar e' chrome a viewport fissa). Il pointerdown finiva nel
      // ramo "click su area vuota della mappa" → apriva un pan, e il pointerup
      // chiamava markDirty(): guardare la topologia marcava il progetto come
      // non salvato. Un indicatore di modifica che mente si impara a ignorare.
      const dirty = () => page.evaluate(() => !!document.getElementById('btn-save')?.classList.contains('save-dirty'));
      const clean = () => page.evaluate(() => { if (typeof _clearDirty === 'function') _clearDirty(); });
      const box = await page.locator('#floorplan').boundingBox();
      // angolo in basso a destra della mappa: area vuota (i nodi stanno in alto a sinistra)
      const ex = box.x + box.width - 40, ey = box.y + box.height - 40;

      // Parti da uno stato noto: i test precedenti possono aver lasciato la
      // topologia accesa (il click sarebbe uno SPEGNIMENTO).
      await page.evaluate(() => { if (window._topoVisible && typeof toggleTopology === 'function') toggleTopology(); });
      await page.waitForFunction(() => window._viewMode !== 'topology', null, { timeout: 5000 });

      await clean();
      await page.click('#btn-topology');
      await page.waitForFunction(() => window._viewMode === 'topology', null, { timeout: 5000 });
      assert.equal(await dirty(), false, 'attivare la vista Topologia non sporca il progetto');

      await page.click('#btn-topology');
      await page.waitForFunction(() => window._viewMode === 'map', null, { timeout: 5000 });
      assert.equal(await dirty(), false, 'nemmeno tornare alla mappa');

      // ⚠️ La pila dei toast NON scade (scelta del 31/08): resta in piedi finché
      // non la chiudi, e le sue X sono l'unica parte cliccabile — 24px di bersaglio
      // sopra la planimetria, in basso al CENTRO. Se l'angolo del riquadro cade lì
      // sotto, il `mousedown` del pan finisce su una X di due prove prima e la
      // vista non si sposta: `-120` diventa `0`. È già successo — sta scritto in
      // `styles/08-topology.css` — ed è tornato a succedere qui, a intermittenza,
      // perché quale toast resti aperto dipende dalle prove che girano prima.
      // La prova deve partire da uno stato NOTO: la pila si svuota, come si
      // spegne la topologia due righe più su. Non cambia cosa si sta provando.
      await page.evaluate(() => { const s = document.getElementById('toast-stack'); if (s) s.innerHTML = ''; });

      // Stessa classe di difetto: un click FERMO sulla mappa apre e chiude un pan
      // che non ha spostato nulla → niente da salvare.
      await clean();
      await page.mouse.click(ex, ey);
      assert.equal(await dirty(), false, 'un click fermo sulla mappa non è una modifica');

      // Ma la vista (state.floorView) VIAGGIA col progetto: un pan vero è una modifica.
      const fvBefore = await page.evaluate(() => ({ x: state.floorView.x, y: state.floorView.y }));
      await page.mouse.move(ex, ey);
      await page.mouse.down();
      await page.mouse.move(ex - 120, ey - 80, { steps: 6 });
      await page.mouse.up();
      const fvAfter = await page.evaluate(() => ({ x: state.floorView.x, y: state.floorView.y }));
      assert.equal(fvAfter.x - fvBefore.x, -120, 'il pan ha davvero spostato la vista');
      assert.equal(await dirty(), true, 'un pan vero sporca il progetto (la vista è salvata)');

      // Ripristina la vista per i test successivi.
      await page.evaluate((fv) => { state.floorView.x = fv.x; state.floorView.y = fv.y; updateTransforms(); }, fvBefore);
      await clean();
    });

    await t.test('Panoramica: tre sezioni con provenienza, dettaglio in loco, e il documento resta pulito', async () => {
      const errBefore = pageErrors.length;
      const dirty = () => page.evaluate(() => !!document.getElementById('btn-save')?.classList.contains('save-dirty'));
      await page.evaluate(() => {
        state = _buildDefaultState();
        if (typeof _migrateState === 'function') _migrateState(state);
        // Due lacune deliberate: un device senza nome proprio (si chiama come il
        // suo IP) e uno senza MAC. La Panoramica deve VEDERLE, non arrotondarle.
        state.nodes.push(
          { id: 'ovA', type: 'pc', name: '10.7.0.11', ip: '10.7.0.11', mac: 'aa:bb:cc:07:00:11', x: 60, y: 60 },
          { id: 'ovB', type: 'printer', name: 'Stampante-Rossi', ip: '10.7.0.12', x: 60, y: 160 },
        );
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        if (typeof _clearDirty === 'function') _clearDirty();
        renderAll();
      });
      await page.click('#btn-overview');
      await page.waitForSelector('#overview .ov-col', { timeout: 8000 });

      const v = await page.evaluate(() => {
        const cols = [...document.querySelectorAll('.ov-col')];
        const row = (sec, key) => document.querySelector(`.ov-col[data-sec="${sec}"] .ov-r[data-key="${key}"]`)
          || [...document.querySelectorAll(`.ov-col[data-sec="${sec}"] .ov-r`)]
            .find((r) => r.dataset.key === key) || null;
        const rowsOf = (sec) => [...document.querySelectorAll(`.ov-col[data-sec="${sec}"] .ov-r`)];
        const provOf = (el) => (el && (el.querySelector('.ov-d')?.className.match(/p-(\w+)/) || [])[1]) || null;
        return {
          sections: cols.map((c) => c.dataset.sec),
          // OGNI voce ha il suo numero grande e il suo verdetto: nessun titolo
          // unico che parli per tutta la sezione (correzione del 2026-07-23).
          tilesWithNumber: [...document.querySelectorAll('.ov-r')].filter((r) => (r.querySelector('.ov-num')?.textContent || '').trim()).length,
          tilesWithVerdict: [...document.querySelectorAll('.ov-r')].filter((r) => (r.querySelector('.ov-st')?.textContent || '').trim()).length,
          hasSingleHeadline: !!document.querySelector('.ov-head'),
          metaItems: document.querySelectorAll('.ov-col[data-sec="truth"] .ov-meta-item').length,
          metaText: (document.querySelector('.ov-col[data-sec="truth"] .ov-meta-strip')?.textContent || '').replace(/\s+/g, ' ').trim(),
          floorHidden: getComputedStyle(document.getElementById('export-area')).display === 'none',
          viewMode: window._viewMode,
          // Terzo segmento del fil di Arianna: deve dire la vista in cui SEI.
          // Entrando in Panoramica restava su quella di prima, perche' setOverview
          // cambiava _viewMode senza ridisegnare la sotto-barra (Planimetria e
          // Topologia passano da renderAll e non avevano il problema).
          crumbView: (document.querySelector('.msb-crumb')?.lastElementChild?.textContent || '').trim(),
          storedView: localStorage.getItem('infranet.view'),
          stateHasView: JSON.stringify(state).indexOf('overview') !== -1,
          // ogni riga dichiara la provenienza; nessuna riga senza pallino
          allHaveProv: [...document.querySelectorAll('.ov-r')].every((r) => !!provOf(r)),
          // il dato mancante NON è uno zero: subnet non dichiarate → 'none' + trattino
          subnetsProv: provOf(row('complete', 'subnets')),
          subnetsTxt: row('complete', 'subnets')?.querySelector('.ov-val')?.textContent.trim().charAt(0),
          nameClickable: rowsOf('complete').find((r) => r.dataset.key === 'name')?.tagName,
          // «Rispondono a SNMP» parla solo di chi si interroga: i due dispositivi senza accesso SNMP di
          // questo progetto non compaiono in un secondo contatore («N non verificabili»).
          // Le righe senza dettaglio non hanno `data-key`: la scheda si riconosce dall'etichetta.
          snmpRows: rowsOf('truth').filter((r) => /SNMP/i.test(r.querySelector('.ov-t')?.textContent || '')).length,
          verifiableAlt: rowsOf('truth').filter((r) => /SNMP/i.test(r.querySelector('.ov-t')?.textContent || ''))
            .some((r) => !!r.querySelector('.ov-alt')),
          // Senza NESSUN accesso SNMP la scheda non ha un numero grande e il verdetto lo dice a parole:
          // il segnale «N non osservati» non si aggiunge a una riga tratteggiata.
          snmpNote: rowsOf('truth').filter((r) => /SNMP/i.test(r.querySelector('.ov-t')?.textContent || ''))
            .some((r) => !!r.querySelector('.ov-note')),
          rowsPerSection: ['complete', 'truth', 'margin'].map((s) => rowsOf(s).length),
        };
      });
      assert.equal(v.snmpRows, 1, 'la scheda «Rispondono a SNMP» e\' nella colonna Vero (senza questa prova l\'asserzione sotto passerebbe a vuoto)');
      assert.equal(v.verifiableAlt, false, '«Rispondono a SNMP» non ha un secondo contatore per chi non ha SNMP');
      assert.equal(v.snmpNote, false, 'senza nessun accesso SNMP la riga e\' tratteggiata e non aggiunge il segnale «non osservati»');
      assert.deepEqual(v.sections, ['complete', 'truth', 'margin'], 'le tre domande, in ordine');
      // Colonna 2: «Ultima lettura» e «Verifica completa» non sono risultati ma
      // la DATA del capitolo → stanno nella striscia in cima, non fra i riquadri.
      // ① Progetto (6: il MAC non è più un riquadro suo, sta dentro «Indirizzo IP e MAC»)
      // · ② Vero +«Conflitti IPAM» +«Stato dichiarato» (6, con lastSync+verify in cima)
      // · ③ Espansione (6). Lo «Stato dichiarato» c'è anche quando nessuno lo dichiara:
      // tratteggiato, perché una lacuna dichiarata vale più di una riga che sparisce.
      assert.deepEqual(v.rowsPerSection, [6, 6, 6], 'sei · sei (+2 in cima) · sei');
      assert.equal(v.tilesWithNumber, 18, 'ogni riquadro ha il SUO numero grande');
      assert.equal(v.tilesWithVerdict, 18, '…e il suo verdetto in parole: un numero solo non dice se va bene');
      assert.ok(!v.hasSingleHeadline, 'nessun titolo unico che parli per tutta la sezione');
      assert.equal(v.metaItems, 2, 'lettura e Verifica sono la data del capitolo, in cima alla colonna');
      assert.ok(/mai/i.test(v.metaText), 'e dichiarano quando: ' + v.metaText);
      assert.ok(v.floorHidden, 'la planimetria lascia il posto alla Panoramica');
      assert.equal(v.viewMode, 'overview');
      assert.equal(v.crumbView, 'Dashboard',
        'il fil di Arianna dice la vista in cui sei, non quella da cui vieni: ' + v.crumbView);
      assert.ok(v.allHaveProv, 'ogni numero dichiara da dove viene (paletto ②)');
      assert.equal(v.subnetsProv, 'none', 'nessuna subnet dichiarata → «non dichiarato»');
      assert.equal(v.subnetsTxt, '—', 'il dato che manca è un trattino, mai uno zero');
      assert.equal(v.nameClickable, 'BUTTON', 'una riga con lacune si apre');
      // La vista è una preferenza LOCALE: nel progetto non deve finirci.
      assert.equal(v.storedView, 'overview', 'la scelta vive in localStorage');
      assert.ok(!v.stateHasView, 'nessuna traccia della vista dentro state');
      assert.equal(await dirty(), false, 'guardare la Panoramica non sporca il documento');

      // Dalla Sintesi un riquadro porta alla SCHEDA della sua colonna, con il dettaglio gia' aperto (la Sintesi non apre dettagli sul posto).
      await page.click('.ov-col[data-sec="complete"] .ov-r[data-key="name"]');
      await page.waitForSelector('#overview .ov-cols-single .ov-detail.is-open');
      const d = await page.evaluate(() => {
        const col = document.querySelector('.ov-col[data-sec="complete"]');
        const det = col.querySelector('.ov-detail.is-open');
        const box = col.getBoundingClientRect();
        return {
          open: !!det,
          items: det ? [...det.querySelectorAll('li')].map((li) => li.textContent) : [],
          // Il dettaglio si apre DENTRO la colonna: tutte le altre voci restano
          // a schermo. Un overlay coprirebbe il contesto, che è la schermata stessa.
          numbersVisible: [...document.querySelectorAll('.ov-r .ov-num')]
            .filter((n) => n.getBoundingClientRect().height > 0).length,
          rowsVisible: [...col.querySelectorAll('.ov-r')].filter((r) => r.getBoundingClientRect().bottom <= box.bottom).length,
          rowsTotal: col.querySelectorAll('.ov-r').length,
          bodyScrolls: document.body.scrollHeight > window.innerHeight,
        };
      });
      assert.ok(d.open, 'il dettaglio si apre');
      assert.ok(d.items.some((x) => /10\.7\.0\.11/.test(x)), 'elenca il device che si chiama come il suo IP');
      assert.equal(d.numbersVisible, d.rowsTotal, 'tutti i numeri della scheda restano visibili: mai un overlay');
      assert.equal(d.rowsVisible, d.rowsTotal, 'nessuna riga viene nascosta per far posto');
      assert.ok(!d.bodyScrolls, 'tutto in una schermata');

      // Dal dettaglio al dispositivo: qui si ESCE dalla vista, di proposito.
      await page.click('.ov-col[data-sec="complete"] .ov-detail.is-open li button.ov-go');
      const after = await page.evaluate(() => ({
        inOverview: document.body.classList.contains('view-overview'),
        sel: window.selId, tab: window._rightTab,
      }));
      assert.equal(after.inOverview, false, 'agire porta fuori dalla Panoramica');
      assert.ok(after.sel, 'il dispositivo è selezionato: ' + after.sel);
      assert.equal(after.tab, 'props', 'e il pannello si apre dove il dato si corregge');
      assert.equal(await dirty(), false, 'nemmeno il salto al dispositivo sporca il documento');

      await page.evaluate(() => { localStorage.removeItem('infranet.view'); localStorage.removeItem('infranet.ov.lens'); });
      const errs = pageErrors.slice(errBefore);
      assert.equal(errs.length, 0, 'nessun errore JS: ' + errs.join(' | '));
    });

    await t.test('Panoramica: «Rispondono a SNMP» dice, in discreto, quanti apparati non osserva — senza contatore ambra né elenco', async () => {
      const errBefore = pageErrors.length;
      await page.evaluate(() => {
        state = _buildDefaultState();
        if (typeof _migrateState === 'function') _migrateState(state);
        // Lo stato di default porta gia' dei dispositivi (senza SNMP): si parte da zero, o il conto non e' quello della prova.
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        const sw = (id, ip) => ({ id, type: 'switch', name: id.toUpperCase(), ip, ports: 8, snmpStatus: 'ok',
          integration: { driver: 'snmp-v2c', host: ip, community: 'public' } });
        state.nodes.push(sw('nsw1', '10.8.0.1'), sw('nsw2', '10.8.0.2'),
          { id: 'npc1', type: 'pc', name: 'PC-N1', ip: '10.8.0.50', x: 80, y: 80 },
          { id: 'npc2', type: 'pc', name: 'PC-N2', ip: '10.8.0.51', x: 80, y: 160 },
          { id: 'npc3', type: 'pc', name: 'PC-N3', ip: '10.8.0.52', x: 80, y: 240 });
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        if (typeof _clearDirty === 'function') _clearDirty();
        renderAll();
      });
      await page.click('#btn-overview');
      await page.waitForSelector('#overview .ov-col', { timeout: 8000 });
      // Dalla Sintesi ogni riquadro porta alla sua scheda: la questione «apre un elenco?» si guarda nella scheda Verifica.
      await page.click('#overview .ov-lens-btn[data-lens="truth"]');
      await page.waitForSelector('#overview .ov-cols-single');
      const c = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('#overview .ov-col[data-sec="truth"] .ov-r')]
          .filter((r) => /SNMP/i.test(r.querySelector('.ov-t')?.textContent || ''));
        const r = rows[0];
        const note = r && r.querySelector('.ov-note');
        return {
          rows: rows.length,
          big: (r?.querySelector('.ov-num')?.textContent || '').trim(),
          note: note ? note.textContent.trim() : null,
          noteTitle: note ? note.title : '',
          alt: !!(r && r.querySelector('.ov-alt')),
          hasAlt: !!(r && r.classList.contains('has-alt')),
          clickable: !!(r && r.tagName === 'BUTTON'),
        };
      });
      assert.equal(c.rows, 1, 'la scheda «Rispondono a SNMP» e\' una sola');
      assert.equal(c.big, '2', 'il numero grande resta quello degli interrogati');
      assert.ok(c.note && /3/.test(c.note), 'il segnale discreto dice QUANTI non si osservano (3 PC): ' + c.note);
      assert.ok(c.noteTitle && c.noteTitle.length > 20, 'e il suo suggerimento spiega cosa sono');
      assert.equal(c.alt, false, 'niente contatore ambra');
      assert.equal(c.hasAlt, false, 'e la scheda non si allarga a due celle');
      assert.equal(c.clickable, false, 'non apre nessun elenco: per loro, da qui, non c\'e\' niente da fare');
      // Il dossier consegnato dice lo stesso numero: un «2 di 2» verde non deve tacere i tre non osservati.
      const doss = await page.evaluate(() => {
        const rep = buildOverviewReport(); let row = null;
        const walk = (o) => { if (!o || typeof o !== 'object' || row) return; if (Array.isArray(o)) { o.forEach(walk); return; }
          if (typeof o.label === 'string' && /SNMP/i.test(o.label) && 'sub' in o) row = o; Object.values(o).forEach(walk); };
        walk(rep);
        return row ? { value: row.value, sub: row.sub } : null;
      });
      assert.ok(doss, 'la riga «Rispondono a SNMP» e\' nel dossier');
      assert.ok(/3/.test(doss.sub) && !/verificabil/i.test(doss.sub), 'il dossier dice i non osservati e non il vecchio «non verificabili»: ' + doss.sub);
      // Torna alla vista di prima: la Panoramica e' una preferenza locale, non una modifica.
      await page.click('#btn-overview');
      await page.evaluate(() => { localStorage.removeItem('infranet.view'); localStorage.removeItem('infranet.ov.lens'); });
      const errs = pageErrors.slice(errBefore);
      assert.equal(errs.length, 0, 'nessun errore JS: ' + errs.join(' | '));
    });

    await t.test('barra: le statistiche (Doc, Device, SNMP) sono ingrandite al 120% e ci stanno, anche alla larghezza minima con le etichette', async () => {
      // 16/10, a richiesta («ingrandisci del 120%»): testo 12 → 14,4 px, numeri 12,5 → 15, pallino 8 → 10. 17/12: la scala sale di un punto, 15,6 e 16.
      // Si misura a schermo in un Chrome vero — il CSS letto a occhio non dice se ci sta — a 1920 e a 1210 px,
      // cioe' appena sopra il punto (1200) sotto cui le etichette-parola si nascondono: e' il caso piu' stretto
      // in cui le tre voci hanno testo, numero e pallino insieme.
      for (const width of [1920, 1210]) {
        const p = await browser.newPage({ viewport: { width, height: 900 } });
        try {
          await p.goto(srv.baseURL, { waitUntil: 'load' });
          await p.waitForFunction(() => !!document.querySelector('#modern-subbar .msb-stat'), null, { timeout: 15000 });
          const m = await p.evaluate(() => {
            const bar = document.getElementById('modern-subbar');
            const stats = bar.querySelector('.msb-stats');
            const items = [...bar.querySelectorAll('.msb-stat')];
            const px = (el, prop) => parseFloat(getComputedStyle(el)[prop]);
            const br = bar.getBoundingClientRect(), sr = stats.getBoundingClientRect();
            return {
              n: items.length,
              label: px(bar.querySelector('.msb-stat-l'), 'fontSize'),
              number: px(bar.querySelector('.msb-stat b'), 'fontSize'),
              dot: bar.querySelectorAll('.msb-dot').length,
              snmpIco: !!bar.querySelector('.msb-stat > i.msb-snmp-ico'),
              tallest: Math.max(...items.map((e) => e.getBoundingClientRect().height)),
              barH: br.height,
              rightGap: br.right - sr.right,
              overflowX: bar.scrollWidth > bar.clientWidth,
              oneRow: Math.max(...items.map((e) => e.getBoundingClientRect().top)) - Math.min(...items.map((e) => e.getBoundingClientRect().top)) < 3,
              labelsShown: items.every((e) => getComputedStyle(e.querySelector('.msb-stat-l')).display !== 'none'),
            };
          });
          const at = ' (a ' + width + ' px)';
          assert.equal(m.n, 3, 'le tre voci ci sono' + at);
          assert.ok(Math.abs(m.label - 15.6) < 0.3, 'etichette a 15,6 px = 120% di 13: ' + m.label + at);
          assert.ok(Math.abs(m.number - 16) < 0.3, 'numeri a 16 px: ' + m.number + at);
          assert.equal(m.dot, 0, 'niente piu\' pallino: lo stato SNMP e\' l\'icona colorata' + at);
          assert.ok(m.snmpIco, 'l\'icona di stato SNMP c\'e\'' + at);
          assert.ok(m.tallest <= m.barH - 4, 'la voce piu\' alta (' + m.tallest + ' px) sta nella barra (' + m.barH + ' px)' + at);
          assert.ok(m.rightGap >= 10, 'il gruppo non esce dal bordo destro: ' + m.rightGap + at);
          assert.equal(m.overflowX, false, 'la barra non scorre in orizzontale' + at);
          assert.ok(m.oneRow, 'le tre voci restano su una riga' + at);
          assert.ok(m.labelsShown, 'a ' + width + ' px le etichette-parola ci sono ancora (il caso piu\' largo di testo)');
        } finally {
          await p.close();
        }
      }
    });

    await t.test('Stage B «Vero»: categorie drill SOLO dopo una Verifica (non un Sync), Investiga esce, mirror non contaminato', async () => {
      const errBefore = pageErrors.length;
      await page.evaluate(() => {
        // builder inline (niente eval: evita ogni attrito con la CSP della pagina)
        window.__C = (sd, cons) => ({ stateDrift: sd, macOrphan: 0, undocumented: 0, undocumentedEndpoint: 0, ghostCable: 0, ipChanged: 0, unverified: 0, identityDrift: 0, identityFirmware: 0, consistent: cons });
        window.__mk = (counts, key) => ({
          stateDrift: [{ key, pid: 'swX-1', label: 'SW-X p1', diffs: [{ field: 'status', doc: 'active', real: 'down' }], patch: { pid: 'swX-1', status: 'down' } }],
          macOrphan: [], undocumented: [], ghostCable: [], ipChanged: [], unverified: [], identityDrift: [], consistent: [],
          counts, docCount: 2, evaluated: true,
        });
        state = _buildDefaultState();
        if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.push(
          { id: 'swX', type: 'switch', name: 'SW-X', ip: '10.9.0.1', ports: 8, integration: { driver: 'snmp-v2c', host: '10.9.0.1', community: 'public' } },
          { id: 'pcX', type: 'pc', name: 'PC-X', ip: '10.9.0.50', mac: 'aa:bb:cc:09:00:50', x: 80, y: 80 },
        );
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        if (typeof _clearDirty === 'function') _clearDirty();
        renderAll();
        // report "da SYNC": popolato ma SENZA _fromVerify e SENZA lastVerify persistito.
        window._driftReport = window.__mk(window.__C(1, 5), 'drift:swX-1');
        delete state.lastVerify;
      });
      await page.click('#btn-overview');
      await page.waitForSelector('#overview .ov-col', { timeout: 8000 });

      // D1 — report da Sync (no _fromVerify): NIENTE righe-categoria; verify NON contraddice.
      const sync = await page.evaluate(() => {
        renderOverview();
        return {
          drill: [...document.querySelectorAll('#overview .ov-col[data-sec="truth"] .ov-r')].filter(r => /^drift/.test(r.dataset.key || '')).length,
          meta: (document.querySelector('.ov-col[data-sec="truth"] .ov-meta-strip')?.textContent || '').replace(/\s+/g, ' ').trim(),
        };
      });
      assert.equal(sync.drill, 0, 'D1: un report da Sync (senza _fromVerify) NON mostra righe-categoria nella «Vero»');
      assert.ok(/mai/i.test(sync.meta), 'D1: nessuna contraddizione — la meta-riga verify resta «mai eseguita», non elenca differenze vive');

      // …ora una VERIFICA: stesso report marcato _fromVerify + lastVerify persistito → categorie compaiono.
      const verified = await page.evaluate(() => {
        window._driftReport._fromVerify = true;
        state.lastVerify = { at: 1700000000000, banner: 'discrepancies', docCount: 2, counts: Object.assign({}, window._driftReport.counts) };
        renderOverview();
        return [...document.querySelectorAll('#overview .ov-col[data-sec="truth"] .ov-r')].filter(r => /^drift/.test(r.dataset.key || '')).map(r => r.dataset.key);
      });
      assert.ok(verified.includes('driftState'), 'D1: dopo una Verifica (con _fromVerify) la riga-categoria «Porte cambiate» compare');

      // D3 — «Investiga» dal drill-down «Vero» deve USCIRE dalla Panoramica (come _gotoNode).
      const inv = await page.evaluate(() => {
        const row = [...document.querySelectorAll('#overview .ov-col[data-sec="truth"] .ov-r')].find(r => r.dataset.key === 'driftState');
        row.click();
        const b = document.querySelector('#overview .ov-detail[data-for="truth:driftState"] [data-act="drift-investigate"]');
        const had = !!b; if (b) b.click();
        return { had, inOverview: document.body.classList.contains('view-overview') };
      });
      assert.ok(inv.had, 'il drill-down «Vero» include il bottone Investiga');
      assert.equal(inv.inOverview, false, 'D3: Investiga porta FUORI dalla Panoramica (mappa in primo piano)');

      // D2 — un Sync rimpiazza store._driftReport (nuovo oggetto, no _fromVerify) mentre il
      // bottone Ignora stantìo è ancora nel DOM; il clic risolve la riga sul report da-Sync
      // ma NON deve contaminare lastVerify.counts (il mirror è gated su _fromVerify).
      const mirror = await page.evaluate(() => {
        if (typeof setOverview === 'function') setOverview(true);
        state.lastVerify = { at: 1700000000000, banner: 'discrepancies', docCount: 2, counts: window.__C(1, 5) };
        renderOverview();
        const row = [...document.querySelectorAll('#overview .ov-col[data-sec="truth"] .ov-r')].find(r => r.dataset.key === 'driftState');
        row.click();   // apre il drill-down (bottone Ignora reso)
        const before = JSON.parse(JSON.stringify(state.lastVerify.counts));
        // SYNC: rimpiazza il report con un nuovo oggetto SENZA _fromVerify, stessa chiave, conteggi diversi
        window._driftReport = window.__mk(window.__C(1, 9), 'drift:swX-1');
        const ign = document.querySelector('#overview .ov-detail[data-for="truth:driftState"] [data-act="drift-ignore"]');
        if (ign) ign.click();   // → driftIgnore → _driftDropRow: mirror SKIPPATO (report da-Sync)
        return { before, after: state.lastVerify.counts, ignoredKey: (state.driftIgnores || []).includes('drift:swX-1') };
      });
      assert.ok(mirror.ignoredKey, 'l\'azione Ignora è scattata sul report corrente');
      assert.deepEqual(mirror.after, mirror.before, 'D2: risolvere una riga dopo un Sync intercorso NON contamina lastVerify.counts (mirror gated su _fromVerify)');

      await page.evaluate(() => { window._driftReport = null; delete state.lastVerify; delete window.__mk; delete window.__C; localStorage.removeItem('infranet.view'); if (typeof setOverview === 'function') setOverview(false); });
      const e = pageErrors.slice(errBefore);
      assert.equal(e.length, 0, 'nessun errore JS: ' + e.join(' | '));
    });

    await t.test('Dashboard «Porte da verificare»: le porte NON LETTE sono una scheda, non una riga (layout intatto)', async () => {
      // Una porta documentata che l'SNMP non ha mai misurato non è coerente. La Dashboard non la
      // mostrava da nessuna parte; ora sta nel dettaglio di una riga che ESISTE GIA`. Il contratto di
      // layout (sei righe per sezione, tutto in una schermata) non si tocca.
      const errBefore = pageErrors.length;
      await page.evaluate(() => {
        state = _buildDefaultState();
        if (typeof _migrateState === 'function') _migrateState(state);
        state.nodes.push({ id: 'swU', type: 'switch', name: 'SW-U', ip: '10.9.1.1', ports: 8, snmpStatus: 'ok',
          integration: { driver: 'snmp-v2c', host: '10.9.1.1', community: 'public' } });
        state.lastSnmpSyncAt = Date.now() - 60000; state.lastSnmpSyncResult = { ok: 1, total: 1 };
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        if (typeof _clearDirty === 'function') _clearDirty();
        window._driftReport = null; delete state.lastVerify;
        renderAll();
      });
      await page.click('#btn-overview');
      await page.waitForSelector('#overview .ov-col', { timeout: 8000 });

      const rilievo = () => page.evaluate(() => {
        const col = document.querySelector('.ov-col[data-sec="truth"]');
        // Una riga senza lista (nessun elemento da aprire) non è un bottone e non porta `data-key`:
        // si riconosce dal NOME, che è quello che vede chi guarda.
        // Le righe `drift*` sono le categorie della Verifica che compaiono COL report vivo (e «Reti della
        // LAN»): esistevano gia`. Quello che qui non deve cambiare è il resto della sezione.
        const righe = col ? [...col.querySelectorAll('.ov-r')].filter((r) => !/^drift/.test(r.dataset.key || '')) : [];
        const row = righe.find((r) => /Porte da verificare|Ports to check/i.test(r.textContent));
        return {
          righe: righe.length,
          verdetto: row ? (row.querySelector('.ov-st')?.textContent || '').replace(/\s+/g, ' ').trim() : '(riga «Porte da verificare» assente)',
          apribile: row ? row.tagName : null,
        };
      });
      const prima = await rilievo();
      assert.ok(prima.apribile, 'la riga «Porte da verificare» c\'è: ' + prima.verdetto);
      assert.ok(!/non lette|not read/i.test(prima.verdetto), 'senza Verifica nessuna menzione delle porte non lette: ' + prima.verdetto);

      // …una Verifica con due porte non lette sullo stesso apparato
      await page.evaluate(() => {
        const zeri = { consistent: 6, stateDrift: 0, macOrphan: 0, undocumented: 0, undocumentedEndpoint: 0, ghostCable: 0, shutCable: 0, ipChanged: 0, unverified: 0, identityDrift: 0, identityFirmware: 0 };
        window._driftReport = { _fromVerify: true, consistent: [], stateDrift: [], macOrphan: [], undocumented: [], ghostCable: [], shutCable: [], ipChanged: [], unverified: [], identityDrift: [],
          portUnverified: [{ key: 'portunver:swU-1', pid: 'swU-1', label: 'SW-U / P1', nodeId: 'swU' }, { key: 'portunver:swU-2', pid: 'swU-2', label: 'SW-U / P2', nodeId: 'swU' }],
          counts: Object.assign({}, zeri, { portUnverified: 2 }), docCount: 1, evaluated: true };
        state.lastVerify = { at: Date.now() - 1000, banner: 'aligned', docCount: 1, counts: Object.assign({}, window._driftReport.counts) };
        renderOverview();
      });
      const dopo = await rilievo();
      assert.equal(dopo.righe, prima.righe, 'NESSUNA riga in più nella sezione: il contratto di layout resta com\'è');
      assert.match(dopo.verdetto, /2 .*(non lette|not read)/i, 'il verdetto della riga lo dice in parole: ' + dopo.verdetto);
      assert.equal(dopo.apribile, 'BUTTON', 'e la riga si apre, perché ha una lista da mostrare');
      // Il singolare è una frase a parte: «1 non letta», mai «1 non lette».
      await page.evaluate(() => {
        window._driftReport.portUnverified = window._driftReport.portUnverified.slice(0, 1);
        window._driftReport.counts.portUnverified = 1;
        state.lastVerify.counts = Object.assign({}, window._driftReport.counts);
        renderOverview();
      });
      const uno = await rilievo();
      assert.match(uno.verdetto, /1 non letta\b|1 not read/i, 'con una sola porta il verdetto è al singolare: ' + uno.verdetto);
      assert.ok(!/1 non lette/i.test(uno.verdetto), 'mai «1 non lette»: ' + uno.verdetto);

      await page.click('.ov-col[data-sec="truth"] .ov-r[data-key="suspectPorts"]');
      const det = await page.evaluate(() => {
        const d = document.querySelector('.ov-detail[data-for="truth:suspectPorts"]');
        const col = document.querySelector('.ov-col[data-sec="truth"]');
        const box = col.getBoundingClientRect();
        return {
          aperto: !!d && d.classList.contains('is-open'),
          schede: d ? [...d.querySelectorAll('.ov-tab')].map((x) => x.textContent.trim()) : [],
          voci: d ? [...d.querySelectorAll('.ov-tab-panel:not([hidden]) li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim()) : [],
          righeVisibili: [...col.querySelectorAll('.ov-r')].filter((r) => r.getBoundingClientRect().bottom <= box.bottom).length,
          righeTotali: col.querySelectorAll('.ov-r').length,
          bodyScorre: document.body.scrollHeight > window.innerHeight,
        };
      });
      assert.ok(det.aperto, 'il dettaglio si apre in loco');
      assert.equal(det.schede.length, 1, 'senza porte sospette c\'è la sola scheda delle non lette: ' + det.schede.join('|'));
      assert.match(det.schede[0], /Non lette|Not read/i);
      // (il report e` stato ridotto a UNA porta per provare il singolare: l'apparato ne conta una)
      assert.ok(det.voci.some((v) => /SW-U\s*1$/.test(v)), 'elenca l\'apparato con il numero di porte non lette: ' + det.voci.join(' | '));
      assert.equal(det.righeVisibili, det.righeTotali, 'nessuna riga viene nascosta per far posto');
      assert.ok(!det.bodyScorre, 'tutto in una schermata');

      await page.evaluate(() => { window._driftReport = null; delete state.lastVerify; delete state.lastSnmpSyncAt; delete state.lastSnmpSyncResult; localStorage.removeItem('infranet.view'); if (typeof setOverview === 'function') setOverview(false); });
      const e = pageErrors.slice(errBefore);
      assert.equal(e.length, 0, 'nessun errore JS: ' + e.join(' | '));
    });

    await t.test('Quello che il DCIM dichiara si VEDE (e gli slug tecnici restano fuori)', async () => {
      // Audit 2026-08-12: `node.source` era scritto dall'import e letto da NESSUNA
      // schermata — 13 nodi su 14 con un tenant invisibile. Sola lettura: `source`
      // è la voce dell'import, non la tua, e non va travasata nelle note (al
      // round-trip verso NetBox finirebbe nella description).
      const errBefore = pageErrors.length;
      const r = await page.evaluate(() => {
        state = _buildDefaultState();
        if (typeof _migrateState === 'function') _migrateState(state);
        const n = state.nodes.find((x) => x && x.type === 'switch') || state.nodes[0];
        n.source = {
          tenant: 'NC State University', status: 'active', roleSlug: 'core-switch',
          deviceTypeSlug: 'ex9214', manufacturerSlug: 'juniper', catalogMatch: 'normalized-name',
        };
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        if (typeof switchRightTab === 'function') switchRightTab('props');
        selType = 'node'; selId = n.id;
        renderProps();
        const blk = document.querySelector('#props-panel .dcim-src');
        const txt = blk ? (blk.textContent || '') : '';
        // Un nodo SENZA source non deve produrre nemmeno l'intestazione.
        const bare = state.nodes.find((x) => x && x.id !== n.id && !x.source);
        let emptyHasBlock = null;
        if (bare) { selId = bare.id; renderProps(); emptyHasBlock = !!document.querySelector('#props-panel .dcim-src'); }
        return {
          present: !!blk,
          rows: blk ? blk.querySelectorAll('.dcim-src-row').length : 0,
          showsTenant: txt.includes('NC State University'),
          showsStatus: txt.includes('active'),
          showsRole: txt.includes('core-switch'),
          leaksSlug: txt.includes('ex9214') || txt.includes('juniper') || txt.includes('normalized-name'),
          emptyHasBlock,
        };
      });
      // Igiene: questo test lascia una selezione e la scheda Proprietà davanti.
      // Senza ripristino il test successivo trova il pannello rack nascosto (LED a
      // rect 0×0) e fallisce per una ragione che non è sua.
      await page.evaluate(() => {
        selType = null; selId = null;
        if (typeof switchRightTab === 'function') switchRightTab('rack');
        renderAll(); renderProps();
      });
      assert.ok(r.present, 'il blocco «Dichiarato dal DCIM» compare quando l\'import ha dichiarato qualcosa');
      assert.equal(r.rows, 3, 'una riga per campo dichiarato (tenant, stato, ruolo): ' + r.rows);
      assert.ok(r.showsTenant && r.showsStatus && r.showsRole, 'tenant, stato e ruolo sono a schermo');
      assert.equal(r.leaksSlug, false, 'gli slug tecnici (catalogo/vendor) NON finiscono sotto gli occhi dell\'utente');
      if (r.emptyHasBlock !== null) assert.equal(r.emptyHasBlock, false, 'nessun blocco (e nessuna intestazione vuota) su un nodo senza dichiarazione DCIM');
      const e = pageErrors.slice(errBefore);
      assert.equal(e.length, 0, 'nessun errore JS: ' + e.join(' | '));
    });

    await t.test('L\'anteprima del cavo parte dalla PORTA, non dal primo [data-pid] del documento', async () => {
      // REGRESSIONE: `data-pid` e' dual-use — oltre al LED della porta lo portano
      // anche i controlli del pannello Proprieta'. Appena parte un collegamento la
      // porta viene selezionata e il pannello si ridisegna: un querySelector nudo
      // restituiva un BUTTON del pannello (o il suo rect 0x0 con la scheda Rack
      // davanti) e l'anteprima partiva dall'angolo — «il cavo arriva dal pavimento».
      const errBefore = pageErrors.length;
      await page.evaluate(() => {
        state = _buildDefaultState();
        if (typeof _migrateState === 'function') _migrateState(state);
        if (typeof _invalidateIdx === 'function') _invalidateIdx();
        if (typeof switchRightTab === 'function') switchRightTab('rack');
        renderAll();
      });
      await page.waitForSelector('.rack-device [data-pid]', { timeout: 5000 });
      const r = await page.evaluate(() => {
        const led0 = document.querySelector('.rack-device [data-pid]');
        const pid = led0.getAttribute('data-pid');
        // La condizione che fa scattare il difetto: il pannello Proprieta' della
        // PORTA renderizzato — sparge lo stesso data-pid su input/select/button —
        // mentre davanti resta la scheda Rack, che li lascia nascosti (rect 0x0).
        selType = 'port'; selId = pid;
        renderProps();
        const led = document.querySelector(`.rack-device [data-pid="${CSS.escape(pid)}"]`);
        const b = led.getBoundingClientRect();
        const cx = Math.round(b.left + b.width / 2), cy = Math.round(b.top + b.height / 2);
        const mk = (t, x, y) => new PointerEvent(t, { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 2, buttons: 2, pointerId: 1, isPrimary: true, pointerType: 'mouse' });
        led.dispatchEvent(mk('pointerdown', cx, cy));       // tasto destro = avvia il collegamento
        document.dispatchEvent(mk('pointermove', cx + 160, cy + 110));
        // Il LED va RIPRESO dopo il renderAll che la selezione ha innescato.
        const led2 = document.querySelector(`.rack-device [data-pid="${CSS.escape(pid)}"]`);
        const b2 = led2.getBoundingClientRect();
        const vp = document.getElementById('rack-viewport').getBoundingClientRect();
        const d = document.getElementById('temp-link-rack').getAttribute('d') || '';
        const m = d.match(/^M\s+(-?[\d.]+)\s+(-?[\d.]+)/);
        const nudo = document.querySelector(`[data-pid="${CSS.escape(pid)}"]`);
        const out = {
          pid,
          disegnata: m ? { x: Math.round(+m[1]), y: Math.round(+m[2]) } : null,
          attesa: { x: Math.round(b2.left - vp.left + b2.width / 2), y: Math.round(b2.top - vp.top + b2.height / 2) },
          // Quanti elementi condividono il pid, e se il PRIMO del documento e' un
          // controllo del pannello: se lo e', il selettore nudo sarebbe caduto qui.
          totali: document.querySelectorAll(`[data-pid="${CSS.escape(pid)}"]`).length,
          nudoInPannello: !!(nudo && nudo.closest('#props-panel')),
          nudoCentro: nudo ? (() => { const n = nudo.getBoundingClientRect(); return { x: Math.round(n.left - vp.left + n.width / 2), y: Math.round(n.top - vp.top + n.height / 2) }; })() : null,
        };
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return out;
      });
      // Senza questa la guardia sarebbe CIECA: se il pannello non spargesse più il
      // pid, il test passerebbe anche col selettore nudo e non proteggerebbe nulla.
      assert.ok(r.totali > 1 && r.nudoInPannello,
        `condizione del difetto riprodotta: più elementi con ${r.pid} (${r.totali}) e il primo del documento è nel pannello Proprietà (${r.nudoInPannello})`);
      assert.ok(r.disegnata, 'l\'anteprima del cavo viene disegnata (temp-link-rack ha un path)');
      assert.ok(Math.abs(r.disegnata.x - r.attesa.x) <= 2 && Math.abs(r.disegnata.y - r.attesa.y) <= 2,
        `l'anteprima parte dal centro del LED della porta ${r.pid}: disegnata ${JSON.stringify(r.disegnata)} vs attesa ${JSON.stringify(r.attesa)}`);
      // Quando il pid e' condiviso col pannello Proprieta', il PRIMO elemento del
      // documento e' un altro punto: l'anteprima non deve mai finire li'.
      if (r.totali > 1 && r.nudoInPannello) {
        assert.ok(Math.abs(r.disegnata.x - r.nudoCentro.x) > 2 || Math.abs(r.disegnata.y - r.nudoCentro.y) > 2,
          `l'anteprima NON parte dal controllo del pannello che condivide il pid (${r.totali} elementi con ${r.pid})`);
      }
      const e = pageErrors.slice(errBefore);
      assert.equal(e.length, 0, 'nessun errore JS: ' + e.join(' | '));
    });

    // Chi lascia l'app sulla Dashboard e ricarica deve ritrovare i SUOI numeri.
    // ⚠️ Questo NON è la guardia del difetto C4 (audit 2026-08-20): qui il
    // progetto è già caricato quando la vista viene ripristinata, quindi l'ordine
    // che innescava il difetto non si riproduce — verificato reintroducendolo, e
    // il test passava lo stesso. La guardia vera sta in test/bundle-architecture
    // («resetProjectRuntime non azzera la vista Dashboard»). Questo resta uno
    // smoke onesto: boot pulito, vista salvata, la Dashboard si disegna e si
    // RIdisegna. Pagina dedicata: serve un boot vero.
    await t.test('Dashboard: dopo un ricaricamento con la vista salvata si disegna e si ridisegna', async () => {
      const p = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      try {
        await p.goto(srv.baseURL, { waitUntil: 'load' });
        await p.evaluate(() => { localStorage.setItem('infranet.view', 'overview'); });
        await p.reload({ waitUntil: 'load' });
        // Il progetto è caricato quando il documento ha dei nodi: è la stessa
        // condizione che il difetto batteva sul tempo.
        await p.waitForFunction(
          () => typeof state !== 'undefined' && state.nodes && state.nodes.length > 0,
          null, { timeout: 15000 });
        await p.waitForTimeout(300);   // lascia scadere il rAF di renderAll
        const r = await p.evaluate(() => {
          const root = document.getElementById('overview');
          const out = {
            nodi: state.nodes.length,
            inOverview: document.body.classList.contains('view-overview'),
            renderizzata: !!(root && root.children.length),
          };
          // IL PUNTO: un re-render NORMALE deve continuare a ridisegnare la
          // Dashboard. Se il caricamento del progetto ha demosso `_viewMode` a
          // 'map' — lasciando però il <body> in `view-overview` — `renderOverview`
          // esce subito e il contenitore resta vuoto: è così che la Dashboard
          // restava congelata alla schermata disegnata prima del progetto.
          if (root) root.textContent = '';
          if (typeof renderNow === 'function') renderNow();
          else if (typeof renderAll === 'function') renderAll();
          out.riDisegnata = !!(root && root.children.length);
          const txt = (root && root.innerText) || '';
          out.sommaNumeri = (txt.match(/\d+/g) || []).map(Number).reduce((a, b) => a + b, 0);
          return out;
        });
        assert.ok(r.nodi > 0, 'il documento è caricato');
        assert.ok(r.inOverview, 'la vista salvata è stata ripristinata');
        assert.ok(r.renderizzata, 'la Dashboard ha disegnato qualcosa al boot');
        assert.ok(r.riDisegnata,
          'un re-render normale ridisegna la Dashboard: se il flag di vista è stato azzerato dal caricamento del progetto, resta vuota (difetto C4)');
        assert.ok(r.sommaNumeri > 0, 'e i numeri sono quelli del progetto, non tutti zero');
      } finally {
        await p.close();
      }
    });

    // Il passo che chiude il giro: il catalogo a runtime porta le PRESE (prima
    // teneva solo le porte di rete, e un UPS ci arrivava con zero) e il GRUPPO
    // letto dal nome che il costruttore ha scritto. Qui si guida l'input vero
    // «Applica modello» con un gesto vero: se il catalogo servito non avesse le
    // prese, o se l'applicazione non le travasasse, il test fallirebbe.
    await t.test('Applica modello: un UPS a catalogo porta prese e gruppi, senza cancellare il tuo lavoro', async () => {
      const errBefore = pageErrors.length;
      const r = await page.evaluate(async () => {
        state = _buildDefaultState();
        state = _migrateState(state);
        state.nodes.length = 0; state.links.length = 0; state.ports = {};
        state.racks = [{ id: 'rk1', name: 'R1', sizeU: 12 }];
        state.currentRack = 'rk1';
        state.nodes.push({
          id: 'ups1', type: 'ups', name: 'UPS-Sala', rackId: 'rk1', rackU: 1, sizeU: 2, ports: 1,
          // Lavoro gia' fatto a mano: un collegamento dichiarato sulla prima presa
          // e un gruppo dichiarato dall'utente. Devono sopravvivere al modello.
          powerOutlets: [{ name: 'la mia presa', connectionOvr: { deviceName: 'Server-01' } }],
          powerGroups: [{ id: 'g1', name: 'Critici', switching: 'always', backup: 'battery' }],
        });
        _invalidateIdx();
        selType = 'node'; selId = 'ups1';
        renderProps();
        const input = document.querySelector('[data-change="apply-device-type"]');
        if (!input) return { errore: 'input «Applica modello» assente: catalogo non caricato' };
        input.value = 'APC Smart-UPS SRT 3000VA RM';
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise(resolve => requestAnimationFrame(resolve));
        const n = nodeById('ups1');
        return {
          prese: (n.powerOutlets || []).length,
          nomePrima: (n.powerOutlets || [])[0] && n.powerOutlets[0].name,
          tipoPrima: (n.powerOutlets || [])[0] && n.powerOutlets[0].type,
          gruppoDedotto: (n.powerOutlets || [])[0] && n.powerOutlets[0].group,
          collegamentoSopravvissuto: !!((n.powerOutlets || [])[0] || {}).connectionOvr,
          gruppiDichiarati: (n.powerGroups || []).map(g => g.name),
          // Il conteggio prese e' un campo `spec`: si legge con la precedenza
          // dell'app (spec prima del nodo), la stessa di lib/pdu-layout.js
          // `nodeField` e di hw-capabilities. «Applica modello» lo scrive li'.
          conteggio: (n.spec && n.spec.pduOutletCount != null) ? n.spec.pduOutletCount : n.pduOutletCount,
          conteggioSulNodo: n.pduOutletCount,
          modello: n.model,
        };
      });
      assert.ok(!r.errore, r.errore || '');
      assert.equal(r.prese, 10, 'le 10 prese del modello arrivano sul nodo (prima erano zero)');
      assert.equal(r.nomePrima, 'Group 1 Outlet 1', 'il nome viene dal costruttore: e\' hardware');
      assert.equal(r.tipoPrima, 'iec-60320-c13', 'e con lui il tipo di spina');
      assert.equal(r.gruppoDedotto, 'g1', 'il gruppo si legge dal nome della presa, senza chiederlo');
      assert.equal(r.conteggio, 10);
      assert.equal(r.conteggioSulNodo, undefined,
        'una copia sola: il conteggio vive in `spec`, non anche sul nodo (audit C2)');
      assert.ok(r.collegamentoSopravvissuto, 'il collegamento dichiarato a mano NON viene cancellato dal modello');
      assert.deepEqual(r.gruppiDichiarati, ['Critici'], 'i gruppi che hai dichiarato non vengono ribattezzati dal catalogo');
      const e = pageErrors.slice(errBefore);
      assert.equal(e.length, 0, 'nessun errore JS: ' + e.join(' | '));
    });
    // ⭐ Il pannello «Sedi e collegamenti» non aveva NESSUN e2e, ed era il buco
    // segnato come «quello che si ripete»: le diramazioni del disegnatore si
    // guardavano a schermo, una per una, a ogni modifica. Scriverlo si è ripagato
    // subito — la prima cosa trovata è che il server di prova non isolava
    // `data/organization.json` (helpers/server.js), cioè un e2e che avesse premuto
    // Salva avrebbe riscritto le sedi VERE di chi esegue i test.
    //
    // Qui si prova la catena intera, che è l'unica prova che conta: le linee
    // arrivano dal DCIM, il pannello offre quelle dei due capi e non tutte, e la
    // scelta sopravvive al salvataggio — che è il punto in cui il campo veniva
    // buttato via prima della 2.10.3.
    await t.test('«Sedi e collegamenti»: le linee WAN arrivano dal DCIM, e la linea su cui corre un collegamento si spunta e si salva', async () => {
      const mock = await startMockNetBox(ORG_WAN_DATA);
      const orgPage = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      const orgErrors = [];
      orgPage.on('pageerror', (e) => orgErrors.push(String(e)));
      try {
        await orgPage.goto(srv.baseURL, { waitUntil: 'load' });
        await orgPage.waitForFunction(() => typeof renderAll === 'function' && Array.isArray(state.nodes), null, { timeout: 15000 });

        const seed = await orgPage.evaluate(async (url) => {
          await fetch('/api/integrations/dcim/config', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url, token: 'nbt_key.secret', verifyTls: false }),
          });
          // Un progetto per sede, ciascuno con la fetta di DCIM da cui è nato: è
          // il documento a dire QUALI siti NetBox chiedere, non chi sta guardando.
          const progetto = async (name, siteId, siteName, devName) => {
            const r = await fetch('/api/projects', {
              method: 'POST', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                name,
                state: {
                  nodes: [{ id: 'fw1', type: 'firewall', name: devName }],
                  racks: [], links: [],
                  source: { dcim: { sites: [{ id: siteId, name: siteName }] } },
                },
              }),
            });
            return (await r.json()).id;
          };
          const pMi = await progetto('E2E Org Milano', 40, 'HQ', 'HQ-FW-01');
          const pRm = await progetto('E2E Org Roma', 41, 'Branch', 'BR-FW-01');
          // ⚠️ La TERZA sede con la sua linea è il perno del test: senza una linea
          // che NON può portare il collegamento, «si offrono solo quelle dei due
          // capi» resta un'affermazione che nessuno controlla.
          const put = await fetch('/api/organization', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: 'e2e', name: 'E2E Multi-sede',
              sites: [
                { id: 'mi', name: 'Milano', role: 'hub', projectRef: String(pMi) },
                { id: 'rm', name: 'Roma', role: 'spoke', projectRef: String(pRm) },
                { id: 'to', name: 'Torino', role: 'spoke' },
              ],
              uplinks: [{ id: 'u-to', siteId: 'to', provider: 'WindTre Business' }],
              links: [],
            }),
          });
          return { putStatus: put.status, pMi, pRm };
        }, mock.baseURL);
        assert.equal(seed.putStatus, 200, "l'organizzazione di partenza viene scritta");

        await orgPage.click('#btn-org');
        await orgPage.waitForSelector('body.view-multisite #ms-master tbody tr[data-id="mi"]', { timeout: 5000 });
        // La lettura è per SEDE e sta nella scheda della sede: si sceglie dalla tabella.
        await orgPage.click('#ms-master tbody tr[data-id="mi"]');
        await orgPage.waitForSelector('button[data-act="org-wan-from-dcim"][data-idx="0"]:not([disabled])', { timeout: 10000 });

        // Milano, poi Roma: l'ambito lo decide il progetto della SEDE, quindi la
        // lettura è per sede e non una sola per tutta l'organizzazione.
        await orgPage.click('button[data-act="org-wan-from-dcim"][data-idx="0"]');
        await orgPage.waitForSelector('.org-wan-report', { timeout: 15000 });
        await orgPage.waitForFunction(() => /Milano/.test(document.querySelector('.org-wan-head')?.textContent || ''), null, { timeout: 10000 });
        // L'esito porta alla scheda delle linee: per leggere la seconda sede si torna alle sedi.
        await orgPage.click('#ms-tabs [data-tab="sites"]');
        await orgPage.click('#ms-master tbody tr[data-id="rm"]');
        await orgPage.waitForSelector('button[data-act="org-wan-from-dcim"][data-idx="1"]:not([disabled])', { timeout: 10000 });
        await orgPage.click('button[data-act="org-wan-from-dcim"][data-idx="1"]');
        await orgPage.waitForFunction(() => /Roma/.test(document.querySelector('.org-wan-head')?.textContent || ''), null, { timeout: 15000 });

        // Le linee di TUTTE le sedi stanno nella tabella «Linee WAN»: è lì che si conta cosa c'è.
        await orgPage.click('#ms-tabs [data-tab="wan"]');
        await orgPage.waitForSelector('#ms-master tbody tr', { timeout: 5000 });
        const dopoImport = await orgPage.evaluate(() => ({
          uplinks: document.querySelectorAll('#ms-master tbody tr').length,
          conto: document.querySelector('#ms-tabs [data-tab="wan"] .ms-count').textContent.trim(),
          providers: [...document.querySelectorAll('#ms-master tbody tr td:nth-of-type(2)')].map(i => i.textContent.trim()),
        }));
        assert.equal(dopoImport.uplinks, 3, 'le due linee lette dal DCIM si AGGIUNGONO a quella scritta a mano, non la sostituiscono');
        assert.equal(dopoImport.conto, '3', 'e il conto del gruppo dice lo stesso');
        assert.deepEqual(dopoImport.providers.slice().sort(), ['Fastweb', 'TIM', 'WindTre Business']);

        await orgPage.click('button[data-act="org-tab"][data-tab="links"]');
        await orgPage.waitForSelector('.org-f-underlay', { timeout: 10000 });

        const caselle = await orgPage.evaluate(() => {
          const box = document.querySelector('.org-f-underlay');
          const et = [...box.querySelectorAll('label.org-check')].map(l => l.textContent.replace(/\s+/g, ' ').trim());
          return {
            righeCollegamento: document.querySelectorAll('#ms-master tbody tr').length,
            n: box.querySelectorAll('input[data-change="org-underlay"]').length,
            etichette: et,
            spuntate: box.querySelectorAll('input[data-change="org-underlay"]:checked').length,
          };
        });
        assert.equal(caselle.righeCollegamento, 1, 'il tunnel letto da NetBox è diventato UN collegamento fra le due sedi');
        // ⭐ La misura che il pannello prometteva e che nessuno controllava: si
        // offrono le linee dei DUE CAPI. Tre linee esistono, due possono portare
        // questo collegamento, e quella di Torino non compare.
        assert.equal(caselle.n, 2, 'si offrono le linee WAN delle due sedi, non tutte quelle dell\'organizzazione');
        assert.equal(caselle.etichette.some(e => /Fastweb · Milano/.test(e)), true, "la linea si legge con l'operatore e la SEDE: l'id non dice niente");
        assert.equal(caselle.etichette.some(e => /TIM · Roma/.test(e)), true);
        assert.equal(caselle.etichette.some(e => /WindTre/.test(e)), false, 'una linea di Torino non può portare un Milano↔Roma, e non viene offerta');
        assert.equal(caselle.spuntate, 0, "⑳ nessun import lo deduce: il campo arriva VUOTO ed è chi documenta a dichiararlo");

        const idFastweb = await orgPage.evaluate(() => {
          const l = [...document.querySelectorAll('.org-f-underlay label.org-check')].find(x => /Fastweb/.test(x.textContent));
          return l ? l.querySelector('input').dataset.uplink : null;
        });
        assert.ok(idFastweb, 'la casella della Fastweb esiste');
        await orgPage.check(`.org-f-underlay input[data-uplink="${idFastweb}"]`);
        await orgPage.waitForSelector('button[data-act="org-save"]:not([disabled])', { timeout: 5000 });
        await orgPage.click('button[data-act="org-save"]');
        await orgPage.waitForSelector('button[data-act="org-save"][disabled]', { timeout: 10000 });

        // ⚠️ La prova vera è QUI, e non sulla casella: il punto in cui il campo
        // veniva buttato via era il salvataggio, in silenzio e senza finire fra
        // gli scarti. Una verifica sul solo DOM sarebbe stata verde anche prima.
        const salvato = await orgPage.evaluate(async () => {
          const j = await (await fetch('/api/organization')).json();
          const l = j.organization.links[0];
          return {
            transport: l.transport,
            tunnel: l.tunnel,
            underlay: l.underlayUplinkIds,
            capi: [l.aSiteId, l.bSiteId],
            capoA: l.endpointA || {},
            problemi: (j.audit.underlaysNotAtEnds || []).length,
          };
        });
        // ㉔ Un tunnel di NetBox finisce sull'asse TUNNEL, e il trasporto resta
        // muto: NetBox non dice su cosa quel tunnel corra, e inventarlo sarebbe
        // esattamente il difetto che i due assi esistono per togliere.
        assert.equal(salvato.tunnel, 'ipsec', 'la natura viene dal vocabolario CHIUSO di NetBox, non da un\'etichetta libera');
        assert.equal(salvato.transport, null, 'e su cosa corra non lo dice nessuno: non si inventa');
        assert.deepEqual(salvato.capi, ['mi', 'rm']);
        assert.deepEqual(salvato.underlay, [idFastweb], 'la linea dichiarata sopravvive al salvataggio: è il giro che prima la perdeva');
        // ① un RIFERIMENTO al nodo del progetto-sede, non il nome ricopiato: il
        // nome combaciava con un apparato solo, e allora si aggancia.
        assert.equal(salvato.capoA.deviceRef, 'fw1', 'il capo del tunnel si aggancia all\'apparato del progetto-sede');
        assert.equal(salvato.capoA.deviceName, null, 'agganciato = niente copia del nome accanto al riferimento');
        assert.equal(salvato.capoA.peerIp, '203.0.113.20', '⚠️ gli indirizzi si INCROCIANO: il peer di Milano è l\'esterno di Roma');
        assert.equal(salvato.problemi, 0, 'una linea di un capo VERO non è un\'incoerenza');

        assert.deepEqual(orgErrors, [], 'nessun errore JS nel pannello multi-sede: ' + orgErrors.join(' | '));
      } finally {
        await orgPage.close();
        await mock.close();
      }
    });

    // ⭐ Le due diramazioni che finora si guardavano a occhio (handoff 29-30/08).
    // Sono l'una il rovescio dell'altra rispetto al filtro qui sopra: si offre di
    // MENO, ma ciò che è già dichiarato non si nasconde MAI — un valore che sta
    // nel modello e non si vede a schermo è impossibile da spegnere, e intanto
    // continua a stampare sulla scheda di ripristino del dossier.
    await t.test('«Sedi e collegamenti»: una linea dichiarata non si nasconde — nemmeno se è di una terza sede o se è stata cancellata', async () => {
      const orgPage = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      const orgErrors = [];
      orgPage.on('pageerror', (e) => orgErrors.push(String(e)));
      try {
        await orgPage.goto(srv.baseURL, { waitUntil: 'load' });
        await orgPage.waitForFunction(() => typeof renderAll === 'function' && Array.isArray(state.nodes), null, { timeout: 15000 });

        // Il caso vero non si costruisce col pannello: il file si scrive a mano,
        // torna da un backup, e i capi si cambiano DOPO aver spuntato le linee.
        const seed = await orgPage.evaluate(async () => {
          const r = await fetch('/api/organization', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: 'e2e2', name: 'E2E Linee sbagliate',
              sites: [
                { id: 'mi', name: 'Milano', role: 'hub' },
                { id: 'rm', name: 'Roma', role: 'spoke' },
                { id: 'to', name: 'Torino', role: 'spoke' },
              ],
              uplinks: [
                { id: 'u-mi', siteId: 'mi', provider: 'Fastweb' },
                { id: 'u-rm', siteId: 'rm', provider: 'TIM' },
                { id: 'u-to', siteId: 'to', provider: 'WindTre Business' },
              ],
              links: [{
                id: 'isl-1', aSiteId: 'mi', bSiteId: 'rm', kind: 'ipsec',
                underlayUplinkIds: ['u-to', 'wan_sparito_ieri'],
              }],
            }),
          });
          const j = await r.json();
          return { status: r.status, dropped: j.dropped, underlay: j.organization.links[0].underlayUplinkIds };
        });
        assert.equal(seed.status, 200);
        assert.equal(seed.dropped.links, 0, 'il server non butta via un collegamento perché una sua linea non torna: lo TIENE e l\'audit lo dice');
        assert.deepEqual(seed.underlay, ['u-to', 'wan_sparito_ieri'], 'e non ne cancella nemmeno una in silenzio');

        await orgPage.click('#btn-org');
        await orgPage.waitForSelector('body.view-multisite #ms-dock', { timeout: 5000 });
        await orgPage.click('button[data-act="org-tab"][data-tab="links"]');
        await orgPage.waitForSelector('.org-f-underlay', { timeout: 10000 });

        const mostrate = await orgPage.evaluate(() => {
          const box = document.querySelector('.org-f-underlay');
          return [...box.querySelectorAll('label.org-check')].map(l => ({
            testo: l.textContent.replace(/\s+/g, ' ').trim(),
            id: l.querySelector('input').dataset.uplink,
            spuntata: l.querySelector('input').checked,
          }));
        });
        const perId = (id) => mostrate.find(x => x.id === id);
        assert.equal(mostrate.length, 4, 'le due dei capi PIÙ le due dichiarate che cadono fuori');
        assert.equal(perId('u-mi').spuntata, false);
        assert.equal(perId('u-rm').spuntata, false);
        // ① la linea di una TERZA sede: fuori dal filtro, ma dichiarata → si vede.
        assert.ok(perId('u-to'), 'la linea di Torino è dichiarata: si mostra anche se il filtro non la offrirebbe');
        assert.equal(perId('u-to').spuntata, true);
        assert.match(perId('u-to').testo, /WindTre Business · Torino/);
        // ② la linea CANCELLATA dopo: non c'è più niente da cui prendere un nome,
        // e allora si mostra l'id con la ragione — mai una casella muta.
        assert.ok(perId('wan_sparito_ieri'), 'una linea cancellata dopo resta spegnibile: se sparisse dal pannello, resterebbe accesa per sempre');
        assert.equal(perId('wan_sparito_ieri').spuntata, true);
        assert.match(perId('wan_sparito_ieri').testo, /wan_sparito_ieri — linea WAN non più descritta/);

        // L'audit le racconta tutte e due, e nomina la SEDE — che è il pezzo che
        // sulla carta non c'è: la scheda di ripristino stampa «operatore · codice»
        // senza sede, quindi una linea sbagliata si legge come una giusta.
        await orgPage.click('button[data-act="org-tab"][data-tab="audit"]');
        await orgPage.waitForSelector('.org-audit-group.is-problem', { timeout: 5000 });
        const audit = await orgPage.evaluate(() => {
          const blocchi = [...document.querySelectorAll('.org-audit-group.is-problem .org-audit-item')];
          const b = blocchi.find(x => /non appartiene a nessuna delle loro due sedi/.test(x.querySelector('h5').textContent));
          return b ? { n: b.querySelectorAll('li').length, righe: [...b.querySelectorAll('li')].map(li => li.textContent.replace(/\s+/g, ' ').trim()) } : null;
        });
        assert.ok(audit, 'l\'incoerenza sta fra i PROBLEMI, non fra le lacune: è una dichiarazione falsa, non una che manca');
        assert.equal(audit.n, 2);
        assert.equal(audit.righe.some(r => /Milano ↔ Roma/.test(r) && /WindTre Business · Torino/.test(r)), true);
        assert.equal(audit.righe.some(r => /wan_sparito_ieri — linea WAN non più descritta/.test(r)), true);

        // E si spengono: è tutto il motivo per cui si mostrano.
        await orgPage.click('button[data-act="org-tab"][data-tab="links"]');
        await orgPage.waitForSelector('.org-f-underlay', { timeout: 5000 });
        await orgPage.uncheck('.org-f-underlay input[data-uplink="u-to"]');
        await orgPage.uncheck('.org-f-underlay input[data-uplink="wan_sparito_ieri"]');
        await orgPage.waitForSelector('button[data-act="org-save"]:not([disabled])', { timeout: 5000 });
        await orgPage.click('button[data-act="org-save"]');
        await orgPage.waitForSelector('button[data-act="org-save"][disabled]', { timeout: 10000 });

        const dopo = await orgPage.evaluate(async () => {
          const j = await (await fetch('/api/organization')).json();
          return { underlay: j.organization.links[0].underlayUplinkIds, problemi: (j.audit.underlaysNotAtEnds || []).length };
        });
        assert.deepEqual(dopo.underlay, [], 'tolte le spunte, il modello resta senza linee dichiarate — vuoto è una RISPOSTA, non un buco');
        assert.equal(dopo.problemi, 0, 'e l\'incoerenza sparisce perché è stata riparata, non perché è stata nascosta');

        assert.deepEqual(orgErrors, [], 'nessun errore JS: ' + orgErrors.join(' | '));
      } finally {
        await orgPage.close();
      }
    });

    await t.test('«Sedi e collegamenti»: ogni «aggiungi» sta dove si aggiunge, e cambiare un valore non riporta la scheda in cima', async () => {
      const orgPage = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      const orgErrors = [];
      orgPage.on('pageerror', (e) => orgErrors.push(String(e)));
      try {
        await orgPage.goto(srv.baseURL, { waitUntil: 'load' });
        await orgPage.waitForFunction(() => typeof renderAll === 'function' && Array.isArray(state.nodes), null, { timeout: 15000 });

        // ⚠️ OTTO sedi e SETTE collegamenti, e non due: servono a far SCORRERE la scheda.
        // Con poche righe il riquadro non trabocca, lo scorrimento è 0 prima e 0 dopo, e la
        // prova passerebbe senza provare niente. È successo davvero misurando a mano — per
        // questo la prima asserzione qui sotto è che ci sia qualcosa da scorrere.
        await orgPage.evaluate(async () => {
          await fetch('/api/organization', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: 'e2e3', name: 'E2E Scorrimento',
              sites: Array.from({ length: 8 }, (_, i) => ({ id: 's' + i, name: 'Sede ' + i, role: 'standalone' })),
              uplinks: [{ id: 'u0', siteId: 's0', provider: 'Tizio' }],
              links: Array.from({ length: 7 }, (_, i) => ({ id: 'l' + i, aSiteId: 's' + i, bSiteId: 's' + (i + 1) })),
            }),
          });
        });
        await orgPage.click('#btn-org');
        await orgPage.waitForSelector('body.view-multisite #ms-master tbody tr', { timeout: 5000 });

        // ① «Aggiungi» è UNO, in testa al cassetto, e cambia con la scheda aperta: la sede, il
        // collegamento, la linea — e NESSUNO nella coerenza, che è un referto. Le vecchie barre non ci sono più.
        const perScheda = {};
        for (const tab of ['sites', 'links', 'wan', 'audit']) {
          await orgPage.click('#ms-tabs [data-tab="' + tab + '"]');
          await orgPage.waitForFunction((k) => document.querySelector('#ms-tabs .ms-tab.active')?.dataset.tab === k, tab, { timeout: 5000 });
          perScheda[tab] = await orgPage.evaluate(() => {
            const azioni = [...document.querySelectorAll('#ms-actions [data-act^="org-add-"]')];
            const bar = document.querySelector('.ms-dock-bar').getBoundingClientRect();
            const b = azioni[0];
            return {
              azioni: azioni.map(x => x.dataset.act),
              dentroLaBarra: !!b && b.getBoundingClientRect().top >= bar.top - 1 && b.getBoundingClientRect().bottom <= bar.bottom + 1,
            };
          });
        }
        assert.deepEqual(perScheda.sites.azioni, ['org-add-site'], 'la scheda Sedi offre «aggiungi una sede», e solo quella');
        assert.deepEqual(perScheda.links.azioni, ['org-add-link'], 'la scheda Collegamenti offre «aggiungi un collegamento»');
        assert.deepEqual(perScheda.wan.azioni, ['org-add-uplink'], 'la scheda Linee WAN offre «aggiungi una linea»');
        assert.deepEqual(perScheda.audit.azioni, [], 'la Coerenza non ha un bottone di aggiunta: è un referto');
        for (const k of ['sites', 'links', 'wan']) assert.ok(perScheda[k].dentroLaBarra, k + ': il bottone sta DENTRO la barra del cassetto, non sopra o sotto');
        assert.equal(await orgPage.evaluate(() => document.querySelectorAll('.org-tab-add, #ms-left, #ms-right').length), 0, 'le vecchie barre e le colonne laterali non ci sono più');

        // ② Cambiare un valore non riporta in cima. La scheda della riga è lunga, e scorre da sé.
        await orgPage.click('#ms-tabs [data-tab="links"]');
        await orgPage.waitForSelector('#ms-detail .org-row select', { timeout: 5000 });
        // ⚠️ Il cassetto si apre alla misura che mostra TUTTA la scheda: non c'è niente da scorrere. Lo si
        // restringe con la tastiera dalla maniglia (freccia giù), che è anche la prova che la maniglia risponde.
        await orgPage.focus('#ms-dock-grip');
        for (let i = 0; i < 12; i++) await orgPage.keyboard.press('ArrowDown');
        const scorrimento = await orgPage.evaluate(async () => {
          const attesa = (ms) => new Promise((r) => setTimeout(r, ms));
          const pane = () => document.getElementById('ms-detail');
          const scorribile = pane().scrollHeight - pane().clientHeight;
          pane().scrollTop = 300;
          await attesa(80);
          const prima = Math.round(pane().scrollTop);
          const rigaVecchia = pane().querySelector('.org-row');
          const sel = pane().querySelector('.org-row select');
          sel.selectedIndex = (sel.selectedIndex + 1) % sel.options.length;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
          await attesa(400);
          return { scorribile, prima, dopo: Math.round(pane().scrollTop), ridisegnato: !rigaVecchia.isConnected };
        });
        assert.ok(scorrimento.scorribile > 200, 'la scheda deve avere qualcosa da scorrere, o la prova è vuota (scorribile=' + scorrimento.scorribile + ')');
        assert.ok(scorrimento.prima >= 250, 'e lo scorrimento deve aver fatto effetto prima di misurare (prima=' + scorrimento.prima + ')');
        // ⚠️ Questa asserzione è la metà che conta: senza, «lo scorrimento è
        // rimasto» sarebbe vero anche se la scheda non si fosse ridisegnata
        // affatto — cioè per il motivo sbagliato.
        assert.ok(scorrimento.ridisegnato, 'il cambio di valore RIDISEGNA la scheda (la vecchia riga è staccata dal documento)');
        assert.ok(Math.abs(scorrimento.dopo - scorrimento.prima) <= 2,
          'e dopo il ridisegno si resta dov’eri: ' + scorrimento.prima + ' → ' + scorrimento.dopo);

        // ③ Aggiungendo dal bottone in testa, la riga nuova — che nasce in FONDO — si vede, è scelta,
        // e la sua scheda è quella aperta a destra.
        const aggiunta = await orgPage.evaluate(async () => {
          const attesa = (ms) => new Promise((r) => setTimeout(r, ms));
          const master = document.getElementById('ms-master');
          document.querySelector('#ms-actions [data-act="org-add-link"]').click();
          await attesa(500);
          const righe = [...master.querySelectorAll('tbody tr')];
          const n = righe[righe.length - 1];
          const rb = n.getBoundingClientRect(), pb = master.getBoundingClientRect();
          return {
            righe: righe.length, altezza: rb.height, vista: pb.height,
            fetta: Math.min(rb.bottom, pb.bottom) - Math.max(rb.top, pb.top),
            scelta: n.classList.contains('is-sel'),
            schedaAperta: document.querySelector('#ms-detail .org-row')?.dataset.row === n.dataset.row,
          };
        });
        assert.equal(aggiunta.righe, 8, 'il bottone aggiunge davvero una riga');
        assert.ok(aggiunta.fetta >= Math.min(aggiunta.altezza, aggiunta.vista) - 2,
          'e la riga nuova è sotto gli occhi: se ne vede tutto quello che ci sta (' + Math.round(aggiunta.fetta) + ' di ' + Math.round(aggiunta.altezza) + 'px)');
        assert.ok(aggiunta.scelta, 'ed è la riga scelta');
        assert.ok(aggiunta.schedaAperta, 'e la scheda a destra è la sua: si compila subito');

        assert.deepEqual(orgErrors, [], 'nessun errore JS: ' + orgErrors.join(' | '));
      } finally {
        await orgPage.close();
      }
    });

    // ⭐ Il Multisito non è più una finestra: è una VISTA che prende il posto della planimetria. Questo
    // flusso prova la vista intera, dal bottone alla carta, e i due modi in cui sbagliare è facile:
    // lasciare qualcosa della planimetria che si vede (o si muove) sotto la carta, e dimenticare di
    // restituirle lo spazio quando si spegne.
    await t.test('«Multisito» come vista: la carta prende il posto della planimetria, il tile filtra i tipi di connessione, e spento restituisce tutto', async () => {
      const orgPage = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      const orgErrors = [];
      // La traccia dell'errore resta nel messaggio: «_leaflet_pos di undefined» senza dire DA DOVE non si ripara.
      orgPage.on('pageerror', (e) => orgErrors.push(String(e) + (e && e.stack ? ' @ ' + e.stack.split('\n').slice(1, 7).join(' << ') : '')));
      try {
        await orgPage.goto(srv.baseURL, { waitUntil: 'load' });
        await orgPage.waitForFunction(() => typeof renderAll === 'function' && Array.isArray(state.nodes), null, { timeout: 15000 });

        // ⚠️ Tre sedi LONTANE sulla carta: due cerchi a meno di 46 px diventano UNO col numero (è giusto così), e con il
        // cassetto aperto alla misura della scheda la carta è bassa — Roma e Napoli, a un grado, si fonderebbero.
        const seed = await orgPage.evaluate(async () => {
          const r = await fetch('/api/organization', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: 'e2e-vista', name: 'E2E Vista',
              sites: [
                { id: 'mi', name: 'Milano', role: 'hub', geo: { lat: 45.46, lng: 9.19, source: 'manual' } },
                { id: 'rm', name: 'Roma', role: 'spoke', geo: { lat: 41.9, lng: 12.5, source: 'manual' } },
                { id: 'pa', name: 'Palermo', role: 'spoke', geo: { lat: 38.11, lng: 13.36, source: 'manual' } },
              ],
              uplinks: [
                { id: 'u1', siteId: 'mi', provider: 'Alfa', serviceType: 'FTTH' },
                { id: 'u2', siteId: 'pa', provider: 'Beta', serviceType: 'FWA' },
              ],
              links: [
                { id: 'l1', aSiteId: 'mi', bSiteId: 'rm', transport: 'mpls', state: { origin: 'declared', value: 'up' } },
                { id: 'l2', aSiteId: 'rm', bSiteId: 'pa', transport: 'internet', tunnel: 'ipsec', state: { origin: 'declared', value: 'down' } },
              ],
            }),
          });
          return r.status;
        });
        assert.equal(seed, 200, "l'organizzazione di partenza viene scritta");

        // Prima: la planimetria c'è, con le sue colonne.
        const prima = await orgPage.evaluate(() => ({
          vista: document.body.classList.contains('view-multisite'),
          premuto: document.getElementById('btn-org').getAttribute('aria-pressed'),
          pavimento: getComputedStyle(document.getElementById('floor-canvas')).display,
          libreria: getComputedStyle(document.getElementById('sidebar-left')).display,
          rack: getComputedStyle(document.getElementById('rack-view')).display,
        }));
        assert.equal(prima.vista, false);
        assert.equal(prima.premuto, 'false', 'il bottone è un interruttore, e parte spento');
        assert.notEqual(prima.pavimento, 'none');
        assert.notEqual(prima.libreria, 'none');
        assert.notEqual(prima.rack, 'none');

        // Acceso: la carta al posto della planimetria, il cassetto al posto delle colonne.
        await orgPage.click('#btn-org');
        await orgPage.waitForSelector('body.view-multisite #ms-master tbody tr', { timeout: 5000 });
        await orgPage.waitForSelector('#org-geo-map .leaflet-pane', { state: 'attached', timeout: 15000 });
        await orgPage.waitForFunction(() => document.querySelectorAll('#org-geo-map .org-geo-pin').length === 3, null, { timeout: 10000 });
        // La sotto-header si aggiorna dopo il cambio di vista: la si aspetta (sotto carico, nella suite lunga, arrivava un attimo dopo).
        await orgPage.waitForFunction(() => /Organizzazione/.test(document.getElementById('modern-subbar').textContent), null, { timeout: 5000 });
        const acceso = await orgPage.evaluate(() => ({
          premuto: document.getElementById('btn-org').getAttribute('aria-pressed'),
          pavimento: getComputedStyle(document.getElementById('floor-canvas')).display,
          libreria: getComputedStyle(document.getElementById('sidebar-left')).display,
          rack: getComputedStyle(document.getElementById('rack-view')).display,
          vlan: getComputedStyle(document.getElementById('btn-topology')).display,
          cassetto: Math.round(document.getElementById('ms-dock').getBoundingClientRect().height),
          carta: Math.round(document.getElementById('org-geo-map').getBoundingClientRect().height),
          briciola: document.getElementById('modern-subbar').textContent,
        }));
        assert.equal(acceso.premuto, 'true');
        assert.equal(acceso.pavimento, 'none', 'la planimetria non si vede sotto la carta');
        assert.equal(acceso.libreria, 'none', 'la libreria degli elementi non serve');
        assert.equal(acceso.rack, 'none', 'e nemmeno il rack');
        assert.equal(acceso.vlan, 'none', 'i selettori delle VLAN lasciano il posto al tile dei tipi di connessione');
        assert.ok(acceso.cassetto > 150 && acceso.carta > 200, 'la carta e il cassetto si dividono lo spazio (cassetto ' + acceso.cassetto + 'px, carta ' + acceso.carta + 'px)');
        assert.match(acceso.briciola, /Organizzazione/, 'la sotto-header dice dove si è');

        // La barra del cassetto non si sovrappone alle schede, nemmeno con un testo più largo. In CI (Linux, un altro font) il
        // campo «Organizzazione» copriva «Sedi» e il clic su quella scheda non arrivava: tre flussi caduti dopo 30 s. Il testo si
        // allarga con la spaziatura fra le lettere. E il campo non deve uscire dal SUO riquadro: ritagliato non copre nessuno, ma è
        // tagliato a metà. ⚠️ Quanto spazio manca dipende dal font (con 1,2 px su Windows ci stava anche prima, con 2,4 px su Linux
        // non basta nemmeno togliere la parola): su ogni macchina si controlla la regola, a questa larghezza la parola non c'è.
        const barra = await orgPage.evaluate(async () => {
          const st = document.createElement('style');
          st.textContent = '.ms-dock-bar, .ms-dock-bar * { letter-spacing: 1.2px !important; }';
          document.head.appendChild(st);
          await new Promise(r => setTimeout(r, 200));
          const schede = [...document.querySelectorAll('#ms-tabs .ms-tab')];
          const coperte = schede.filter(t => {
            const r = t.getBoundingClientRect();
            const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return !(e && (e === t || t.contains(e)));
          }).map(t => t.dataset.tab);
          const campo = document.getElementById('ms-org-name').getBoundingClientRect();
          const prima = schede[0].getBoundingClientRect();
          const bar = document.querySelector('.ms-dock-bar');
          const riquadro = document.querySelector('.ms-org').getBoundingClientRect();
          const esito = { schede: schede.length, coperte, campoR: Math.round(campo.right), riquadroR: Math.round(riquadro.right), primaX: Math.round(prima.x), parola: getComputedStyle(document.querySelector('.ms-org-lab')).display, sbordo: bar.scrollWidth - bar.clientWidth };
          st.remove();
          return esito;
        });
        assert.equal(barra.schede, 4);
        assert.deepEqual(barra.coperte, [], 'nessuna scheda è coperta da un altro elemento della barra');
        assert.ok(barra.campoR <= barra.primaX, 'il campo del nome finisce prima della prima scheda (campo a ' + barra.campoR + ' px, scheda a ' + barra.primaX + ' px)');
        assert.ok(barra.campoR <= barra.riquadroR, 'il campo del nome non è tagliato dal suo riquadro (campo a ' + barra.campoR + ' px, riquadro a ' + barra.riquadroR + ' px)');
        assert.equal(barra.sbordo, 0, 'la barra non sborda');
        assert.equal(barra.parola, 'none', 'a questa larghezza la parola «Organizzazione» lascia il posto al campo');

        // Acceso, il bottone della testata è cyan pieno come «Verifica» (stesso fondo e stesso colore del testo): è un interruttore.
        // Il mouse resta SOPRA il bottone dopo il clic, e l'hover lo scurisce (come quello di «Verifica»): lo si sposta prima di confrontare.
        await orgPage.mouse.move(5, 400);
        // ⚠️ Si ASPETTA l'uguaglianza invece di leggerla subito: i bottoni hanno una transizione di 0,15 s su sfondo e colore, e
        // una lettura nell'istante del clic vede il colore di PRIMA — cioè un test che passa o no secondo il momento.
        await orgPage.waitForFunction(() => {
          const c = (id) => getComputedStyle(document.getElementById(id));
          const a = c('btn-org'), b = c('btn-drift');
          return a.backgroundColor === b.backgroundColor && a.color === b.color;
        }, null, { timeout: 3000 });

        // ⭐ Il nome dell'ORGANIZZAZIONE sta in testa al cassetto: nella finestra vecchia aveva il suo campo, e
        // nel cassetto era sparito senza che nessuno se ne accorgesse — se ne è accorto chi lo usa.
        const nome = await orgPage.evaluate(() => ({ v: document.getElementById('ms-org-name').value, d: document.getElementById('ms-org-name').disabled }));
        assert.equal(nome.v, 'E2E Vista', "il campo mostra il nome dell'organizzazione scritto sul server");
        assert.equal(nome.d, false);
        await orgPage.fill('#ms-org-name', 'E2E Vista Rinominata');
        await orgPage.waitForSelector('#ms-actions button[data-act="org-save"]:not([disabled])', { timeout: 5000 });
        await orgPage.click('#ms-actions button[data-act="org-save"]');
        await orgPage.waitForSelector('#ms-actions button[data-act="org-save"][disabled]', { timeout: 10000 });
        const scritto = await orgPage.evaluate(async () => (await (await fetch('/api/organization')).json()).organization.name);
        assert.equal(scritto, 'E2E Vista Rinominata', 'il nome scritto nel campo arriva sul server');

        // Il tile elenca i tipi che CI SONO, e filtra la carta senza sporcare il documento.
        const tile = await orgPage.evaluate(() => ({
          tipi: [...document.querySelectorAll('#ms-tile [data-kind]')].map(b => b.dataset.kind).sort(),
          accessi: [...document.querySelectorAll('#ms-tile [data-access]')].map(b => b.dataset.access).sort(),
          linee: document.querySelectorAll('#org-geo-map path.leaflet-interactive').length,
          giu: document.querySelectorAll('#org-geo-map .ms-down').length,
        }));
        assert.deepEqual(tile.tipi, ['ipsec', 'mpls'], 'una pastiglia per ogni tipo presente, e nessun altro');
        assert.deepEqual(tile.accessi, ['ftth', 'fwa']);
        assert.equal(tile.linee, 2);
        assert.equal(tile.giu, 1, 'il collegamento giù porta il bollino con la parola');

        await orgPage.click('#ms-tile [data-kind="ipsec"]');
        const spento = await orgPage.evaluate(() => ({
          premuto: document.querySelector('#ms-tile [data-kind="ipsec"]').getAttribute('aria-pressed'),
          linee: document.querySelectorAll('#org-geo-map path.leaflet-interactive').length,
          giu: document.querySelectorAll('#org-geo-map .ms-down').length,
          nascosti: (document.querySelector('#ms-tile .ms-hid') || {}).textContent || '',
          salva: document.querySelector('#ms-actions button[data-act="org-save"]').disabled,
        }));
        assert.equal(spento.premuto, 'false');
        assert.equal(spento.linee, 1, 'spento un tipo, i suoi collegamenti spariscono dalla carta');
        assert.equal(spento.giu, 0, 'e con loro il bollino');
        assert.match(spento.nascosti, /1/, 'il tile dice quanti ne nasconde');
        assert.equal(spento.salva, true, 'guardare con un filtro non è documentare: niente «da salvare»');
        await orgPage.click('#ms-tile [data-act="ms-kind-reset"]');
        assert.equal(await orgPage.evaluate(() => document.querySelectorAll('#org-geo-map path.leaflet-interactive').length), 2, '«Mostra tutti» riporta le linee');

        // Un accesso scelto: le sedi che non ce l'hanno si abbassano, e il tile dice quante sono quelle che ce l'hanno.
        await orgPage.click('#ms-tile [data-access="fwa"]');
        const accesso = await orgPage.evaluate(() => ({
          spente: document.querySelectorAll('#org-geo-map .org-geo-pin.is-dim').length,
          nota: (document.querySelector('#ms-tile .ms-note') || {}).textContent || '',
        }));
        assert.equal(accesso.spente, 2, 'Milano e Roma non hanno una FWA: si abbassano');
        assert.match(accesso.nota, /1 sede con FWA/);
        await orgPage.click('#ms-tile [data-access="fwa"]');
        assert.equal(await orgPage.evaluate(() => document.querySelectorAll('#org-geo-map .org-geo-pin.is-dim').length), 0, 'un secondo clic toglie la scelta');

        // La sede si sceglie dalla tabella E dalla carta, e le due viste dicono la stessa cosa.
        await orgPage.click('#ms-master tbody tr[data-id="rm"]');
        const dallaTabella = await orgPage.evaluate(() => ({
          riga: document.querySelector('#ms-master tr.is-sel')?.dataset.id,
          cerchi: document.querySelectorAll('#org-geo-map .org-geo-pin.is-sel').length,
          scheda: document.querySelector('#ms-detail .org-row-title')?.value,
        }));
        assert.equal(dallaTabella.riga, 'rm');
        assert.equal(dallaTabella.cerchi, 1, 'il cerchio della sede scelta si evidenzia');
        assert.equal(dallaTabella.scheda, 'Roma', 'e la scheda a destra è la sua');
        await orgPage.locator('#org-geo-map .leaflet-marker-icon .org-geo-pin').nth(2).click({ force: true });
        await orgPage.waitForFunction(() => document.querySelector('#ms-master tr.is-sel')?.dataset.id === 'pa', null, { timeout: 5000 });
        assert.equal(await orgPage.evaluate(() => document.querySelector('#ms-detail .org-row-title')?.value), 'Palermo', 'il clic su un cerchio sceglie la sede e ne apre la scheda');

        // Le altre schede del cassetto.
        await orgPage.click('#ms-tabs [data-tab="links"]');
        assert.equal(await orgPage.evaluate(() => document.querySelectorAll('#ms-master tbody tr').length), 2);
        await orgPage.click('#ms-master tbody tr[data-id="l2"]');
        assert.equal(await orgPage.evaluate(() => document.querySelectorAll('#org-geo-map path.leaflet-interactive').length), 2, 'scegliere un collegamento non ne toglie nessuno dalla carta');
        await orgPage.click('#ms-tabs [data-tab="audit"]');
        await orgPage.waitForSelector('#ms-master .org-audit-group', { timeout: 5000 });
        assert.equal(await orgPage.evaluate(() => getComputedStyle(document.getElementById('ms-detail')).display), 'none', 'il referto non ha una scheda a destra');

        // Il cassetto si riduce alla barra e la carta si riprende lo spazio.
        const altezze = await orgPage.evaluate(async () => {
          const attesa = (ms) => new Promise((r) => setTimeout(r, ms));
          const carta = () => Math.round(document.getElementById('org-geo-map').getBoundingClientRect().height);
          const aperto = carta();
          document.getElementById('ms-dock-toggle').click();
          await attesa(300);
          const chiuso = carta();
          document.getElementById('ms-dock-toggle').click();
          await attesa(300);
          return { aperto, chiuso, riaperto: carta() };
        });
        assert.ok(altezze.chiuso > altezze.aperto + 100, 'ridotto il cassetto la carta cresce (' + altezze.aperto + ' → ' + altezze.chiuso + ')');
        assert.equal(altezze.riaperto, altezze.aperto, 'e riaperto torna com\'era');

        // La rotella sulla carta non deve ingrandire un pavimento che non si vede.
        const rotella = await orgPage.evaluate(() => {
          const prima = JSON.stringify(state.floorView);
          const m = document.getElementById('org-geo-map');
          const r = m.getBoundingClientRect();
          for (let i = 0; i < 3; i++) m.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, clientX: r.left + 200, clientY: r.top + 100, bubbles: true, cancelable: true }));
          return prima === JSON.stringify(state.floorView);
        });
        assert.equal(rotella, true, 'la rotella sulla carta non cambia lo zoom della planimetria nascosta');
        // ⚠️ Lo zoom a rotella di Leaflet parte dopo ~40 ms e anima per 250: si lascia partire e POI si spegne la vista, con
        // l'animazione ancora in volo. È la corsa che, senza la chiusura fatta in `_destroyGeoMap`, lasciava un errore
        // («_leaflet_pos») a intermittenza: la prova non può dipendere dalla fortuna.
        await orgPage.waitForTimeout(90);

        // Una vista alla volta: la Panoramica cede il posto, e il Multisito spento non lascia niente.
        await orgPage.click('#btn-overview');
        const panoramica = await orgPage.evaluate(() => ({
          multisito: document.body.classList.contains('view-multisite'),
          panoramica: document.body.classList.contains('view-overview'),
          premuto: document.getElementById('btn-org').getAttribute('aria-pressed'),
        }));
        assert.equal(panoramica.panoramica, true);
        assert.equal(panoramica.multisito, false, 'accendere la Panoramica spegne il Multisito');
        assert.equal(panoramica.premuto, 'false');
        await orgPage.click('#btn-overview');                    // fuori dalla Panoramica
        await orgPage.click('#btn-org');
        await orgPage.waitForSelector('body.view-multisite #org-geo-map .leaflet-pane', { state: 'attached', timeout: 15000 });
        // Con una modifica non salvata NON si spegne senza chiedere.
        await orgPage.click('#ms-tabs [data-tab="sites"]');
        await orgPage.click('#ms-actions [data-act="org-add-site"]');
        await orgPage.click('#btn-org');
        assert.equal(await orgPage.evaluate(() => document.body.classList.contains('view-multisite')), true, 'con una sede appena aggiunta e non salvata, il Multisito non si spegne di nascosto');
        assert.deepEqual(orgErrors, [], 'nessun errore JS: ' + orgErrors.join(' | '));
      } finally {
        await orgPage.close();
      }
    });

    await t.test('«Multisito» spento restituisce la planimetria con le sue colonne, e la carta non resta in memoria', async () => {
      const orgPage = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      const orgErrors = [];
      orgPage.on('pageerror', (e) => orgErrors.push(String(e)));
      try {
        await orgPage.goto(srv.baseURL, { waitUntil: 'load' });
        await orgPage.waitForFunction(() => typeof renderAll === 'function' && Array.isArray(state.nodes), null, { timeout: 15000 });
        await orgPage.evaluate(async () => {
          await fetch('/api/organization', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: 'e2e-vista2', name: 'E2E Vista 2', sites: [{ id: 'mi', name: 'Milano', geo: { lat: 45.46, lng: 9.19, source: 'manual' } }], uplinks: [], links: [] }),
          });
        });
        await orgPage.click('#btn-org');
        await orgPage.waitForSelector('body.view-multisite #org-geo-map .leaflet-pane', { state: 'attached', timeout: 15000 });
        await orgPage.click('#btn-org');
        await orgPage.waitForFunction(() => !document.body.classList.contains('view-multisite'), null, { timeout: 5000 });
        const dopo = await orgPage.evaluate(() => ({
          pavimento: getComputedStyle(document.getElementById('floor-canvas')).display,
          libreria: getComputedStyle(document.getElementById('sidebar-left')).display,
          rack: getComputedStyle(document.getElementById('rack-view')).display,
          vlan: getComputedStyle(document.getElementById('btn-topology')).display,
          cassetto: getComputedStyle(document.getElementById('ms-dock')).display,
          carta: getComputedStyle(document.getElementById('ms-stage')).display,
          riquadri: document.querySelectorAll('#org-geo-map .leaflet-pane').length,
          altezza: getComputedStyle(document.getElementById('floorplan')).getPropertyValue('--ms-dock-h').trim(),
          premuto: document.getElementById('btn-org').getAttribute('aria-pressed'),
        }));
        assert.notEqual(dopo.pavimento, 'none', 'la planimetria torna');
        assert.notEqual(dopo.libreria, 'none');
        assert.notEqual(dopo.rack, 'none');
        assert.notEqual(dopo.vlan, 'none', 'i selettori delle VLAN tornano al loro posto');
        assert.equal(dopo.cassetto, 'none');
        assert.equal(dopo.carta, 'none');
        assert.equal(dopo.riquadri, 0, 'la carta viene buttata: Leaflet lasciata attaccata a un contenitore nascosto perde memoria');
        assert.equal(dopo.altezza, '0px', 'e il cassetto non tiene più spazio');
        assert.equal(dopo.premuto, 'false');
        assert.deepEqual(orgErrors, [], 'nessun errore JS: ' + orgErrors.join(' | '));
      } finally {
        await orgPage.close();
      }
    });

    // ⭐ Il «↥ Organizzazione» della briciola: dal progetto SALE alle sedi e atterra sulla sede da cui si viene, e a vista
    // accesa TORNA alla planimetria di quella sede. Non aveva nessuna prova: con la vista accesa non faceva niente, e
    // salendo atterrava sulla prima riga dell'elenco — due difetti che chi lo usa ha visto subito.
    await t.test('«Multisito» dalla briciola: «↥ organizzazione» atterra sulla sede da cui si viene, e a vista accesa riporta alla planimetria', async () => {
      const orgPage = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      const orgErrors = [];
      orgPage.on('pageerror', (e) => orgErrors.push(String(e)));
      try {
        await orgPage.goto(srv.baseURL, { waitUntil: 'load' });
        await orgPage.waitForFunction(() => typeof renderAll === 'function' && Array.isArray(state.nodes) && window.currentProjectId != null, null, { timeout: 15000 });
        const pid = await orgPage.evaluate(() => String(window.currentProjectId));
        // ⚠️ La sede del progetto aperto NON è la prima dell'elenco: se lo fosse, «atterra sulla sede giusta» sarebbe vero
        // anche con la scelta automatica della prima riga, cioè per il motivo sbagliato.
        await orgPage.evaluate(async (id) => {
          await fetch('/api/organization', {
            method: 'PUT', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: 'e2e-su', name: 'E2E Su',
              sites: [
                { id: 'rm', name: 'Roma', role: 'spoke', geo: { lat: 41.9, lng: 12.5, source: 'manual' } },
                { id: 'mi', name: 'Milano', role: 'hub', projectRef: id, geo: { lat: 45.46, lng: 9.19, source: 'manual' } },
              ],
              uplinks: [], links: [],
            }),
          });
        }, pid);
        await orgPage.reload({ waitUntil: 'load' });
        await orgPage.waitForFunction(() => typeof renderAll === 'function' && Array.isArray(state.nodes) && window.currentProjectId != null, null, { timeout: 15000 });
        assert.equal(await orgPage.evaluate(() => String(window.currentProjectId)), pid, 'dopo il ricaricamento si è nello stesso progetto');
        await orgPage.waitForSelector('.msb-up', { timeout: 10000 });

        const prima = await orgPage.evaluate(() => {
          const b = document.querySelector('.msb-up');
          return { testo: b.textContent.trim(), tip: b.title, vista: document.body.classList.contains('view-multisite') };
        });
        assert.match(prima.testo, /E2E Su/, 'il bottone porta il nome dell\'organizzazione');
        assert.match(prima.tip, /Milano/, 'e il tooltip dice la sede in cui si è');
        assert.equal(prima.vista, false);

        // Salire: la vista si accende e la sede scelta è QUELLA, non la prima.
        await orgPage.click('.msb-up');
        await orgPage.waitForSelector('body.view-multisite #ms-master tbody tr.is-sel', { timeout: 10000 });
        const su = await orgPage.evaluate(() => ({
          riga: document.querySelector('#ms-master tr.is-sel')?.dataset.id,
          scheda: document.querySelector('#ms-detail .org-row-title')?.value,
          tip: document.querySelector('.msb-up').title,
        }));
        assert.equal(su.riga, 'mi', 'si arriva sulla sede del progetto aperto, che non è la prima dell\'elenco');
        assert.equal(su.scheda, 'Milano', 'e la sua scheda è quella aperta');
        assert.match(su.tip, /planimetria/i, 'a vista accesa il bottone dice che riporta alla planimetria');

        // Scendere: lo stesso bottone spegne la vista e rende la planimetria. Con un solo verso questo clic non faceva niente.
        await orgPage.click('.msb-up');
        await orgPage.waitForFunction(() => !document.body.classList.contains('view-multisite'), null, { timeout: 5000 });
        const giu = await orgPage.evaluate(() => ({
          pavimento: getComputedStyle(document.getElementById('floor-canvas')).display,
          tip: document.querySelector('.msb-up').title,
        }));
        assert.notEqual(giu.pavimento, 'none', 'la planimetria è tornata');
        assert.match(giu.tip, /sedi e ai collegamenti/, 'e il bottone torna a dire «su»');
        assert.deepEqual(orgErrors, [], 'nessun errore JS: ' + orgErrors.join(' | '));
      } finally {
        await orgPage.close();
      }
    });

    // Il progetto può finire di caricarsi DOPO che hai aperto Multisito (rete lenta, progetto grande): la vista deve restare quella.
    await t.test('«Multisito» aperto mentre il progetto sta ancora caricando: l’app non se ne dimentica', async () => {
      const orgPage = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      try {
        await orgPage.goto(srv.baseURL, { waitUntil: 'load' });
        await orgPage.waitForFunction(() => typeof renderAll === 'function' && window.currentProjectId != null, null, { timeout: 15000 });
        await orgPage.waitForLoadState('networkidle');
        let molla;
        const trattenuto = new Promise((r) => { molla = r; });
        await orgPage.route(/\/api\/projects\/\d+(\?.*)?$/, async (route) => { if (route.request().method() === 'GET') await trattenuto; await route.continue(); });
        await orgPage.reload({ waitUntil: 'domcontentloaded' });
        const chiesto = orgPage.waitForResponse((r) => /\/api\/projects\/\d+(\?.*)?$/.test(r.url()) && r.request().method() === 'GET', { timeout: 20000 });
        await orgPage.waitForSelector('#btn-org', { state: 'visible' });
        await orgPage.waitForFunction(() => window._viewMode === 'map');   // l'app è su, il progetto no
        await orgPage.click('#btn-org');
        await orgPage.waitForSelector('body.view-multisite');
        molla();
        await chiesto;
        await orgPage.waitForLoadState('networkidle');
        assert.equal(await orgPage.evaluate(() => window._viewMode), 'multisite', 'il progetto arrivato non riporta a «map»');
        assert.equal(await orgPage.evaluate(() => document.body.classList.contains('view-multisite')), true);
      } finally {
        await orgPage.close();
      }
    });

    await t.test('Una modifica fatta DURANTE il salvataggio non si perde, e il segnale «da salvare» non si spegne', async () => {
      // Difetto misurato il 30/08 (audit A1): il corpo del PUT viene serializzato
      // PRIMA della richiesta, quindi ciò che l'utente tocca mentre la richiesta è
      // in volo non è in quel corpo — ma al ritorno `_clearDirty()` spegneva il
      // segnale comunque. Risultato: la modifica non era su disco e l'interfaccia
      // diceva «salvato». Con l'autosave acceso il timer già armato trovava
      // `_isDirty` falso e SALTAVA: la modifica restava in memoria fino al primo
      // edit successivo, e se era l'ultima azione della giornata spariva.
      //
      // La finestra vera è di ~200 ms su un progetto grosso e di pochi ms su
      // questo: qui la si APRE apposta ritardando la risposta del PUT, perché una
      // corsa che si vince per fortuna non è una prova (e domani, su una macchina
      // più veloce, non la si vincerebbe più).
      const racePage = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      const raceErrors = [];
      racePage.on('pageerror', (e) => raceErrors.push(String(e)));
      try {
        await racePage.goto(srv.baseURL, { waitUntil: 'load' });
        await racePage.waitForFunction(() => typeof renderAll === 'function' && Array.isArray(state.nodes), null, { timeout: 15000 });
        // ⚠️ `state.nodes` esiste PRIMA che il boot abbia finito: `_initApp` fa
        // `loadProject` e poi `loadProjectList`, e `loadProject` chiude con un
        // `_clearDirty()` senza argomento — legittimo, lì il documento è appena
        // stato caricato. Partire troppo presto vuol dire correre contro il boot e
        // vedersi spegnere il segnale da lui: misurato, 194ms, con lo stack.
        // La tendina piena è il segnale che `loadProjectList` è passata, cioè che
        // `_initApp` è oltre; `networkidle` chiude anche le code in ritardo.
        await racePage.waitForFunction(
          () => document.getElementById('project-select')?.options.length > 0, null, { timeout: 15000 });
        await racePage.waitForLoadState('networkidle');

        await racePage.route('**/api/projects/*', async (route) => {
          if (route.request().method() !== 'PUT') return route.continue();
          await new Promise((r) => setTimeout(r, 700));   // la finestra, resa visibile
          return route.continue();
        });

        const sporco = () => racePage.evaluate(() =>
          !!document.getElementById('btn-save')?.classList.contains('save-dirty'));

        // Diario di chi accende e spegne il segnale, con i tempi: se questo banco
        // torna rosso, la prima domanda è «chi l'ha spento», e senza il diario si
        // risponde a indovinelli.
        await racePage.evaluate(() => {
          window.__diario = [];
          const b = document.getElementById('btn-save');
          const t0 = performance.now();
          const ora = () => Math.round(performance.now() - t0) + 'ms ';
          new MutationObserver(() => window.__diario.push(
            ora() + 'segnale sporco=' + b.classList.contains('save-dirty')
              + ' _isDirty=' + window._isDirty
          )).observe(b, { attributes: true, attributeFilter: ['class'] });
          const vero = window.fetch;
          window.fetch = function (u, o) {
            const m = (o && o.method) || 'GET';
            const breve = String(u).replace(/^https?:\/\/[^/]+/, '');
            if (m === 'PUT') window.__diario.push(ora() + 'PUT parte ' + breve);
            return vero.apply(this, arguments).then((r) => {
              if (m === 'PUT') window.__diario.push(ora() + 'PUT torna ' + r.status);
              return r;
            });
          };
        });

        await racePage.evaluate(() => { _clearDirty(); });
        assert.equal(await sporco(), false, 'si parte da un documento pulito');

        // Il Salva parte e NON si aspetta: mentre è in volo si modifica davvero.
        // ⚠️ `store` è un binding ESM del bundle, NON un globale di pagina: citarlo
        // qui dentro è un ReferenceError prima ancora del ternario. L'id del
        // progetto si legge da `window.currentProjectId`, che è la cella vera —
        // `store.js` non fa che proxarla.
        const id = await racePage.evaluate(() => {
          document.getElementById('btn-save').click();
          return window.currentProjectId;
        });
        await racePage.waitForTimeout(120);
        await racePage.evaluate(() => {
          state.nodes.push({ id: 'NODO-CORSA', type: 'pc', name: 'aggiunto durante il salvataggio', x: 40, y: 40 });
          markDirty();
        });
        assert.equal(await sporco(), true, 'la modifica accende il segnale');

        // Il PUT risponde: è qui che prima si spegneva tutto.
        await racePage.waitForTimeout(1200);
        const diario = await racePage.evaluate(() => window.__diario.join(' | '));
        assert.equal(await sporco(), true,
          'il segnale resta ACCESO: quel salvataggio non conteneva la modifica — diario: ' + diario);

        // E il documento sul server non la contiene davvero — la coerenza è il punto:
        // l'interfaccia sta dicendo la verità, non è rimasta indietro.
        const dopoIlPrimo = await racePage.evaluate(async (pid) => {
          const p = await (await fetch('/api/projects/' + pid)).json();
          return p.state.nodes.some((n) => n.id === 'NODO-CORSA');
        }, id);
        assert.equal(dopoIlPrimo, false, 'la modifica non era in quel corpo, e infatti non è sul disco');

        // Secondo Salva, senza ritardo: adesso ci va, e il segnale si spegne.
        await racePage.unroute('**/api/projects/*');
        await racePage.evaluate(() => { document.getElementById('btn-save').click(); });
        await racePage.waitForFunction(() =>
          !document.getElementById('btn-save')?.classList.contains('save-dirty'), null, { timeout: 10000 });
        const dopoIlSecondo = await racePage.evaluate(async (pid) => {
          const p = await (await fetch('/api/projects/' + pid)).json();
          return p.state.nodes.some((n) => n.id === 'NODO-CORSA');
        }, id);
        assert.equal(dopoIlSecondo, true, 'il salvataggio successivo la porta a destinazione');

        assert.deepEqual(raceErrors, [], 'nessun errore JS: ' + raceErrors.join(' | '));
      } finally {
        await racePage.close();
      }
    });

    // ── Gli avvisi si RACCOLGONO e NON SCADONO ──────────────────────────────
    // Un riquadro nella sotto-header col numero e l'ultimo messaggio; l'elenco si apre in giu'. Restano finche'
    // non li togli (richiesta utente, 31/08). Niente avviso volante: nemmeno quando una finestra copre il riquadro (richiesta utente, 18/12).
    await t.test('avvisi: si raccolgono nel riquadro, non scadono, la X toglie solo il suo; niente avviso volante, nemmeno sopra una finestra', async () => {
      const tp = await browser.newPage({ viewport: { width: 1500, height: 950 } });
      const erroriToast = [];
      tp.on('pageerror', (e) => erroriToast.push(String(e)));
      try {
        await tp.goto(srv.baseURL, { waitUntil: 'load' });
        await tp.waitForFunction(() => typeof _showToast === 'function' && window.currentProjectId > 0, null, { timeout: 15000 });
        await tp.waitForLoadState('networkidle');
        const leggi = () => tp.evaluate(() => ({
          numero: document.querySelector('.msb-ntc .ntc-num').textContent,
          ultimo: document.querySelector('.msb-ntc .ntc-last').textContent,
          colore: ['err', 'warn', 'ok'].find((k) => document.querySelector('.msb-ntc').classList.contains('ntc-' + k)),
          righe: [...document.querySelectorAll('#toast-stack .toast .toast-msg')].map((e) => e.textContent),
          aperto: !document.querySelector('.ntc-pop').hidden,
          volanti: document.querySelectorAll('#toast-float .toast').length,
        }));

        await tp.evaluate(() => {
          document.querySelector('.msb-ntc .ntc-clear').click();   // parto da elenco vuoto
          _showToast('PRIMO messaggio di prova', 'ok');
          _showToast('SECONDO messaggio di prova', 'warn');
        });
        let s = await leggi();
        assert.deepEqual([s.numero, s.ultimo, s.colore, s.volanti, s.aperto], ['2', 'SECONDO messaggio di prova', 'warn', 0, false], JSON.stringify(s));
        assert.deepEqual(s.righe, ['PRIMO messaggio di prova', 'SECONDO messaggio di prova']);
        // la sotto-header si ridisegna a ogni cambio: l'elenco resta quello
        await tp.evaluate(() => { renderSubbar(); renderSubbar(); });
        s = await leggi();
        assert.deepEqual([s.numero, s.righe.length, await tp.$$eval('#toast-stack', (l) => l.length)], ['2', 2, 1], 'ridisegno: ' + JSON.stringify(s));
        await tp.evaluate(() => _showToast('TERZO, un errore', 'err'));
        assert.equal((await leggi()).colore, 'err', 'un errore in elenco fa il numero rosso');

        // un clic apre in giu', il piu' recente in cima; il doppio clic non richiude
        await tp.dblclick('.ntc-btn');
        assert.equal((await leggi()).aperto, true);
        const cime = await tp.$$eval('#toast-stack .toast', (r) => r.map((e) => Math.round(e.getBoundingClientRect().top)));
        assert.ok(cime[2] < cime[1] && cime[1] < cime[0], 'il piu\' recente sta in cima: ' + cime);
        assert.ok(await tp.evaluate(() => { const r = document.querySelector('#toast-stack .toast:last-child').getBoundingClientRect(); return !!document.elementFromPoint(r.left + 40, r.top + 8).closest('.ntc-pop'); }), 'l\'elenco sta SOPRA la barra della mappa');

        // non scadono: il vecchio riquadro a tempo spariva dopo 5,5s nel caso piu' lungo
        await tp.waitForTimeout(6200);
        assert.equal((await leggi()).numero, '3', 'dopo 6,2s ci sono ancora tutti');
        await tp.click('#toast-stack .toast:first-child .toast-x');
        s = await leggi();
        assert.deepEqual(s.righe, ['SECONDO messaggio di prova', 'TERZO, un errore'], 'la X toglie QUELLO su cui hai cliccato');
        assert.equal(s.aperto, true);

        await tp.keyboard.press('Escape');
        assert.equal((await leggi()).aperto, false);
        await tp.click('.ntc-btn');
        await tp.mouse.click(600, 600);
        assert.equal((await leggi()).aperto, false, 'un clic sulla mappa richiude');

        // una finestra copre il riquadro: il messaggio NON vola in alto a destra, va solo nell'elenco
        await tp.click('#btn-discover');
        await tp.waitForSelector('#disc-overlay', { state: 'visible' });
        await tp.waitForTimeout(400);
        await tp.evaluate(() => _showToast('QUARTO, a finestra aperta', 'ok'));
        s = await leggi();
        assert.deepEqual([s.volanti, s.numero], [0, '3'], JSON.stringify(s));
        assert.equal(await tp.evaluate(() => !!document.getElementById('toast-float')), false, 'nessuno strato volante');
        await tp.evaluate(() => closeDiscovery());
        assert.equal((await leggi()).numero, '3', 'chiusa la finestra il messaggio resta nell\'elenco');

        await tp.click('.ntc-btn');
        await tp.click('.ntc-clear');
        assert.equal(await tp.isVisible('.ntc-btn'), false, 'vuoto, il riquadro non c\'e\'');

        assert.deepEqual(erroriToast, [], 'nessun errore JS: ' + erroriToast.join(' | '));
      } finally {
        await tp.close();
      }
    });
  } finally {
    await browser.close();
    await srv.close();
  }
});

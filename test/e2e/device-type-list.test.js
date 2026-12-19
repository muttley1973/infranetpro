'use strict';
// ============================================================
// E2E «APPLICA MODELLO»: L'ELENCO SEGUE IL TIPO DEL DISPOSITIVO (Chrome vero, catalogo vero)
// ============================================================
// Il campo «Applica modello» suggeriva i 5.616 modelli del catalogo a QUALUNQUE dispositivo: a uno switch anche i
// firewall, i PDU, gli access point. Ora a uno switch si propongono gli switch (e i modelli che il catalogo non sa
// classificare), a un firewall i firewall, a un UPS gli UPS; un tipo senza una classe propria (un server) vede tutto, e
// «Mostra tutti i modelli» li ridà tutti agli altri. Il catalogo e' quello VERO servito dal server di prova: cosi' si
// prova anche che i ruoli scritti dal generatore arrivano al browser.
// OFF di default come gli altri e2e: RUN_E2E=1.
const { apriSezione } = require('./helpers/props.js');
const test = require('node:test');
const assert = require('node:assert');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'E2E headless OFF (RUN_E2E=1 per attivarlo; richiede Chrome di sistema)';

let chromium, startServer;
if (RUN) {
  ({ chromium } = require('playwright-core'));
  ({ startServer } = require('./helpers/server.js'));
}

test('E2E «Applica modello»: elenco per tipo, catalogo completo e rifiuto di un modello incompatibile', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
    await page.goto(srv.baseURL, { waitUntil: 'load' });
    await page.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes); } catch (e) { return false; } }, null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelectorAll('[data-pid]').length > 10, null, { timeout: 15000 });
    await page.waitForFunction(() => document.getElementById('devtype-options') && document.getElementById('devtype-options').children.length > 1000, null, { timeout: 15000 });
    const totale = await page.evaluate(() => document.getElementById('devtype-options').children.length);
    assert.ok(totale > 1000, 'il catalogo vero e\' caricato');
    // ⚠️ Il catalogo si AGGIORNA: i modelli di prova si scelgono dal catalogo servito, per RUOLO, non per nome — un
    // aggiornamento che toglie un modello noto non deve far cadere la prova.
    const cat = await page.evaluate(() => fetch('/api/device-types').then((r) => r.json()));
    const nome = (c) => c.brand + ' ' + c.model;
    const pick = (role) => { const c = cat.find((x) => x.role === role); assert.ok(c, `nel catalogo servito non c'e' nessun modello di ruolo «${role}»: il generatore non scrive i ruoli?`); return c; };
    const SWE = pick('switch'), FWE = pick('firewall'), RTE = pick('router'), PWE = pick('power'), NASE = pick('nas');
    const SW = nome(SWE), FW = nome(FWE), RT = nome(RTE), PW = nome(PWE), NAS = nome(NASE);

    await page.evaluate(() => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      state.racks = [{ id: 'r1', name: 'Rack', sizeU: 12 }]; state.currentRack = 'r1';
      state.nodes = []; state.links = []; state.ports = {};
      const mk = (id, type, u) => state.nodes.push({ id, type, name: id, ports: 8, rackId: 'r1', rackU: u, sizeU: 1 });
      mk('sw1', 'switch', 1); mk('fw1', 'firewall', 2); mk('rt1', 'router', 3); mk('ups1', 'ups', 4); mk('srv1', 'server', 5); mk('nas1', 'nas', 6);
      if (typeof _invalidateIdx === 'function') _invalidateIdx();
      document.body.classList.remove('view-overview');
      _renderAllNow();
    });
    const apri = async (id) => {
      await page.evaluate((nid) => { window._propsExplicit = true; selType = 'node'; selId = nid; renderProps(); }, id);
      await apriSezione(page, 'layout-ports');
      await page.waitForSelector('input[data-change="apply-device-type"]', { timeout: 8000 });
    };
    const elenco = async () => {
      const r = await page.evaluate(() => {
        const inp = document.querySelector('input[data-change="apply-device-type"]');
        const dl = document.getElementById(inp.getAttribute('list'));
        const opts = [...dl.children].map((o) => o.value);
        return { list: inp.getAttribute('list'), n: opts.length, opts,
          scope: (document.querySelector('.devtype-scope') || {}).textContent || '', toggle: !!document.querySelector('input[data-change="devtype-show-all"]') };
      });
      r.opts = new Set(r.opts);   // un Set non attraversa page.evaluate
      return r;
    };
    const ha = (e, nome) => e.opts.has(nome);

    // — switch: gli switch, non i firewall né i router
    await apri('sw1');
    let e = await elenco();
    assert.strictEqual(e.list, 'devtype-options-switch');
    assert.ok(ha(e, SW), 'uno switch');
    assert.ok(!ha(e, FW), 'un firewall non e\' proposto a uno switch');
    assert.ok(!ha(e, RT), 'un router non e\' proposto a uno switch');
    assert.ok(!ha(e, PW) && !ha(e, NAS), 'ne\' un PDU/UPS ne\' un NAS');
    assert.ok(e.n < totale && e.n > 0, `elenco piu' stretto del catalogo: ${e.n} su ${totale}`);
    assert.match(e.scope, new RegExp(String(e.n)), 'la riga dice quanti modelli ci sono');
    assert.strictEqual(e.toggle, true);

    // — firewall e router
    await apri('fw1'); e = await elenco();
    assert.strictEqual(e.list, 'devtype-options-firewall');
    assert.ok(ha(e, FW) && !ha(e, SW) && !ha(e, RT));
    await apri('rt1'); e = await elenco();
    assert.strictEqual(e.list, 'devtype-options-router');
    assert.ok(ha(e, RT) && !ha(e, FW) && !ha(e, SW));

    // — UPS: solo l'alimentazione (nessun apparato di rete)
    await apri('ups1'); e = await elenco();
    assert.strictEqual(e.list, 'devtype-options-power');
    assert.ok(ha(e, PW) && e.n < totale, `elenco dell'alimentazione: ${e.n}`);
    for (const x of [SW, FW, RT, NAS]) assert.ok(!ha(e, x), x);

    // — NAS: solo i NAS
    await apri('nas1'); e = await elenco();
    assert.strictEqual(e.list, 'devtype-options-nas');
    assert.ok(ha(e, NAS) && !ha(e, SW) && !ha(e, PW));

    // — un server non ha una classe propria nel catalogo: vede tutto, senza riga ne' interruttore
    await apri('srv1'); e = await elenco();
    assert.strictEqual(e.list, 'devtype-options');
    assert.strictEqual(e.n, totale);
    assert.strictEqual(e.scope, '');
    assert.strictEqual(e.toggle, false);

    // — «Mostra tutti i modelli»: li ridà tutti a uno switch, e l'interruttore resta acceso passando ad altri dispositivi
    await apri('sw1');
    await page.check('input[data-change="devtype-show-all"]');
    await page.waitForFunction(() => document.querySelector('input[data-change="apply-device-type"]').getAttribute('list') === 'devtype-options');
    e = await elenco();
    assert.strictEqual(e.n, totale, 'tutti i modelli');
    assert.ok(ha(e, FW), 'ora anche un firewall');
    assert.strictEqual(e.scope, '', 'niente riga «Elenco per…» quando si vede tutto');
    assert.strictEqual(await page.isChecked('input[data-change="devtype-show-all"]'), true);
    await apri('fw1'); e = await elenco();
    assert.strictEqual(e.n, totale, 'resta acceso su un altro dispositivo');
    await page.uncheck('input[data-change="devtype-show-all"]');
    await page.waitForFunction(() => document.querySelector('input[data-change="apply-device-type"]').getAttribute('list') === 'devtype-options-firewall');
    e = await elenco();
    assert.ok(e.n < totale, 'spento: torna l\'elenco del tipo');

    // — il catalogo si AGGIORNA mentre l'app e' aperta: gli elenchi per tipo non restano quelli di prima. Qui il catalogo
    //   nuovo e' uno «vecchio» (senza `role`: nessuno sa di che tipo sia ciascuno) → a uno switch si propone tutto; poi torna.
    await apri('sw1');
    await page.evaluate(() => {
      window.__fetchPrima = window.fetch;
      window.fetch = (u, o) => (String(u).indexOf('/api/device-types') >= 0
        ? window.__fetchPrima(u, o).then((r) => r.json()).then((l) => new Response(JSON.stringify(l.map((c) => { const x = Object.assign({}, c); delete x.role; return x; }))))
        : window.__fetchPrima(u, o));
      window.dispatchEvent(new Event('infranet:catalog-updated'));
    });
    await page.waitForFunction((n) => { const i = document.querySelector('input[data-change="apply-device-type"]'); const d = i && document.getElementById(i.getAttribute('list')); return d && d.children.length === n; }, totale, { timeout: 8000 });
    e = await elenco();
    assert.strictEqual(e.n, totale, 'catalogo senza ruoli: nessun modello nascosto');
    await page.evaluate(() => { window.fetch = window.__fetchPrima; window.dispatchEvent(new Event('infranet:catalog-updated')); });
    await page.waitForFunction((n) => { const i = document.querySelector('input[data-change="apply-device-type"]'); const d = i && document.getElementById(i.getAttribute('list')); return d && d.children.length > 0 && d.children.length < n; }, totale, { timeout: 8000 });
    e = await elenco();
    assert.ok(ha(e, SW) && !ha(e, FW), 'il catalogo con i ruoli rimette l\'elenco del tipo');

    // Anche a catalogo completo, digitare il nome esatto non aggira la compatibilità.
    await apri('sw1');
    await page.check('input[data-change="devtype-show-all"]');
    const snapshot = () => page.evaluate(() => JSON.stringify([nodeById('sw1'), window._histIdx]));
    const before = await snapshot();
    await page.evaluate((v) => {
      const inp = document.querySelector('input[data-change="apply-device-type"]');
      inp.value = v;
      inp.dispatchEvent(new Event('change', { bubbles: true }));
    }, FW);
    await page.waitForFunction((m) => document.querySelector('#modal-msg').textContent.includes(m), FW);
    assert.equal(await snapshot(), before);

    assert.deepStrictEqual(errs, [], 'nessun errore in console');
    await ctx.close();
  } finally {
    await browser.close();
    await srv.close();
  }
});

test('E2E «Applica modello»: resta scritto quale, si annulla col tasto vero, e dice «poi modificato»', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
    await page.goto(srv.baseURL, { waitUntil: 'load' });
    await page.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes); } catch (e) { return false; } }, null, { timeout: 15000 });
    await page.waitForFunction(() => document.querySelectorAll('[data-pid]').length > 10, null, { timeout: 15000 });
    await page.waitForFunction(() => document.getElementById('devtype-options') && document.getElementById('devtype-options').children.length > 1000, null, { timeout: 15000 });
    const cat = await page.evaluate(() => fetch('/api/device-types').then((r) => r.json()));
    const sw = cat.find((x) => x.role === 'switch' && x.ports > 8);
    assert.ok(sw, 'uno switch con piu\' di 8 porte nel catalogo servito');
    const nomeSw = sw.brand + ' ' + sw.model;

    await page.evaluate(() => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      state.racks = [{ id: 'r1', name: 'Rack', sizeU: 12 }]; state.currentRack = 'r1';
      state.nodes = [{ id: 'sw1', type: 'switch', name: 'sw1', ports: 8, rackId: 'r1', rackU: 1, sizeU: 1,
        integration: { driver: 'snmp-v2c' }, powerInlets: [{ label: 'PS1' }, { label: 'PS2', external: true }] }];
      state.links = []; state.ports = {};
      if (typeof _invalidateIdx === 'function') _invalidateIdx();
      document.body.classList.remove('view-overview');
      _renderAllNow();
    });
    const apri = async () => {
      await page.evaluate(() => { window._propsExplicit = true; selType = 'node'; selId = 'sw1'; renderProps(); });
      await apriSezione(page, 'layout-ports');
      await page.waitForSelector('input[data-change="apply-device-type"]', { timeout: 8000 });
    };
    const nodo = () => page.evaluate(() => { const n = nodeById('sw1'); return { model: n.model || '', ports: n.ports, traccia: !!(n.catalogMatch && n.catalogMatch.applied) }; });
    const traccia = () => page.evaluate(() => {
      const r = document.querySelector('.devtype-trace');
      return r ? { testo: r.textContent, modificato: !!r.querySelector('.devtype-trace-changed') } : null;
    });
    // il focus fuori dai campi di testo: li' Ctrl+Z e' del browser
    const tasto = async (k) => { await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); }); await page.keyboard.press(k); };

    await apri();
    assert.strictEqual(await traccia(), null, 'senza un modello applicato non c\'e\' nessuna riga');
    assert.strictEqual(await page.isDisabled('#btn-undo'), true, 'niente da annullare');

    await page.fill('input[data-change="apply-device-type"]', nomeSw);
    await page.press('input[data-change="apply-device-type"]', 'Tab');
    await page.waitForFunction((m) => nodeById('sw1').model === m, sw.model, { timeout: 5000 });
    await page.waitForFunction((m) => (document.getElementById('toast-stack') || {}).textContent.includes(m), nomeSw, { timeout: 5000 });   // l'esito sta negli Avvisi, senza finestra da chiudere
    let t = await traccia();
    assert.ok(t && t.testo.includes(nomeSw), 'la riga dice quale modello');
    // i riquadri dicono modello, gestione e ingressi (il riepilogo in fondo alle fisarmoniche non si mostra più)
    const riquadro = (k) => page.locator('#props-panel .ptile[data-area="' + k + '"]').textContent();
    assert.ok((await riquadro('sheet')).includes(sw.model));
    assert.match(await riquadro('manage'), /SNMPv2c/);
    const alim = await riquadro('power');
    assert.match(alim, /(?:Ingressi|Inlets): 2/i);
    assert.match(alim, /(?:Collegamenti|Connections): 0/i);
    assert.match(alim, /(?:esterni|external): 1/i);
    assert.strictEqual(t.modificato, false);
    assert.strictEqual(await page.isDisabled('#btn-undo'), false, 'applicare si puo\' annullare');

    await tasto('Control+z');
    await page.waitForFunction(() => !nodeById('sw1').model, null, { timeout: 5000 });
    assert.deepStrictEqual(await nodo(), { model: '', ports: 8, traccia: false }, 'torna com\'era, traccia compresa');
    await tasto('Control+Shift+Z');
    await page.waitForFunction((m) => nodeById('sw1').model === m, sw.model, { timeout: 5000 });
    assert.deepStrictEqual(await nodo(), { model: sw.model, ports: sw.ports, traccia: true }, 'ripeti lo rimette');

    await apri();
    const altre = sw.ports === 12 ? 16 : 12;
    await page.fill('input[data-nfield="ports"]', String(altre));
    await page.press('input[data-nfield="ports"]', 'Tab');
    await page.waitForFunction((p) => nodeById('sw1').ports === p, altre, { timeout: 5000 });
    await apri();
    t = await traccia();
    assert.ok(t && t.testo.includes(nomeSw), 'il modello resta scritto');
    assert.strictEqual(t.modificato, true, 'e dice che dopo e\' cambiato');

    // un nodo applicato PRIMA che la traccia si salvasse: il nome viene dalla scheda del catalogo, e «poi modificato»
    // solo se il catalogo e' ancora quello di allora (se e' cambiato non si sa chi ha cambiato cosa). Un apparato
    // IMPORTATO ha lo stesso campo ma il modello non l'hai applicato tu: nessuna riga.
    const versione = await page.evaluate(() => fetch('/api/integrations/dcim/catalog').then((r) => r.json()).then((x) => String(x.sourceRef || x.generatedAt || '')));
    assert.ok(versione, 'il catalogo di prova ha una versione');
    const conTraccia = async (match) => {
      await page.evaluate((m) => { nodeById('sw1').catalogMatch = m; renderProps(); }, Object.assign({ sourceSlug: sw.sourceSlug || sw.slug }, match));
      return traccia();
    };
    t = await conTraccia({ manual: true, catalogVersion: versione });
    assert.ok(t && t.testo.includes(nomeSw) && t.modificato === true, 'vecchio nodo, stesso catalogo: porte diverse dalla scheda');
    t = await conTraccia({ manual: true, catalogVersion: 'un-altro' });
    assert.ok(t && t.testo.includes(nomeSw) && t.modificato === false, 'vecchio nodo, catalogo cambiato: solo il nome');
    assert.strictEqual(await conTraccia({ catalogVersion: versione }), null, 'importato: nessuna riga');

    assert.deepStrictEqual(errs, [], 'nessun errore in console');
    await ctx.close();
  } finally {
    await browser.close();
    await srv.close();
  }
});

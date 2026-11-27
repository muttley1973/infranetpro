'use strict';
// ============================================================
// E2E «SCHEDA SULL'APPARATO» DELLA PLANIMETRIA (Chrome vero, server vero)
// ============================================================
// Fermando il puntatore su un apparato della planimetria compare una scheda: nome, tipo, marca e modello, indirizzo, MAC, VLAN,
// «Collegato a» (l'altro capo del cavo, oltre presa a muro e patch panel) e lo stato SE QUALCUNO L'HA MISURATO. Solo lettura: non cambia la selezione, non scrive nel progetto.
// Quello che qui si prova e che un test unitario non vede: il puntatore VERO, il ritardo, il posto della scheda rispetto
// all'apparato e alla finestra, i `title` nativi che non devono sovrapporsi, la porta di un apparato a piu' porte che resta
// col suo suggerimento.
// OFF di default come gli altri e2e: RUN_E2E=1.
const test = require('node:test');
const assert = require('node:assert');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'E2E headless OFF (RUN_E2E=1 per attivarlo; richiede Chrome di sistema)';

let chromium, startServer;
if (RUN) {
  ({ chromium } = require('playwright-core'));
  ({ startServer } = require('./helpers/server.js'));
}

test('E2E scheda sull\'apparato: dati, altro capo del cavo, stato misurato, ritiro, porte a parte', { skip: SKIP }, async () => {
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
    // ⚠️ Il progetto di avvio si carica DOPO che le funzioni esistono: lo stato di prova messo prima verrebbe sostituito.
    await page.waitForFunction(() => document.querySelectorAll('[data-pid]').length > 10, null, { timeout: 15000 });

    // — presa a muro → patch panel → switch, e un PC sulla presa; una webcam che la Verifica ha provato ASSENTE; una stampante a 4 porte
    await page.evaluate(() => {
      setLang('it');
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      state.nodes.length = 0; state.links.length = 0; state.ports = {};
      state.racks = [{ id: 'rack_1', name: 'Main Rack', sizeU: 42 }]; state.currentRack = 'rack_1';
      const at = new Date().toISOString();
      state.nodes.push(
        { id: 'wp1', type: 'wallport', x: 200, y: 160, name: 'WA-01', ports: 1 },
        { id: 'pp1', type: 'patchpanel', rackU: 41, sizeU: 2, ports: 24, name: 'PP-A', brand: 'CommScope', rackId: 'rack_1' },
        { id: 'sw1', type: 'switch', rackU: 39, sizeU: 1, ports: 24, name: 'SW-Core', brand: 'Cisco', rackId: 'rack_1' },
        { id: 'pcA', type: 'pc', x: 330, y: 150, name: 'PC-Anna', ip: '10.0.20.15', mac: '3c:52:82:aa:10:01', brand: 'Dell Inc.', model: 'OptiPlex 7090',
          // ⚠️ nella FORMA VERA di un progetto salvato: i campi del pannello stanno in `spec`, non sul nodo.
          // (La prima versione li metteva sul nodo, passava, e su un progetto vero non mostrava ne' utente ne' logo.)
          spec: { assignedUser: 'Mario Rossi', osType: 'win11' } },
        { id: 'camB', type: 'webcam', x: 330, y: 300, name: 'Cam-ingresso', ip: '10.0.30.40', brand: 'Hangzhou Hikvision Digital Technology Co.,Ltd.', model: 'DS-2CD2143', proof: { status: 'absent', at } },
        { id: 'prtC', type: 'printer', x: 470, y: 150, name: 'Stampante-4P', ip: '10.0.20.60', ports: 4 },
        { id: 'iotD', type: 'iot', x: 470, y: 300, name: 'Sensore', ip: '10.0.20.77' },
      );
      state.links.push(
        { id: 'l1', src: 'wp1-1', dst: 'pp1-1' },
        { id: 'l2', src: 'pp1-1', dst: 'sw1-1' },
        { id: 'l3', src: 'pcA-1', dst: 'wp1-1' },
      );
      if (typeof _invalidateIdx === 'function') _invalidateIdx();
      renderAll();
    });
    await page.waitForFunction(() => ['pcA', 'camB', 'prtC', 'iotD'].every((id) => document.querySelector('.floor-node[data-id="' + id + '"] .label')), null, { timeout: 10000 });

    const card = '#floor-tip.ftip-on';
    const testo = () => page.evaluate(() => (document.getElementById('floor-tip') || { innerText: '' }).innerText);
    const selPrima = await page.evaluate(() => (typeof selId !== 'undefined' ? selId : null));
    const nodiPrima = await page.evaluate(() => JSON.stringify(state.nodes) + JSON.stringify(state.links));

    // 1) il PC: tutto quello che il progetto sa, e l'altro capo del cavo oltre presa e patch panel
    await page.hover('.floor-node[data-id="pcA"]');
    await page.waitForSelector(card, { timeout: 3000 });
    const pc = await testo();
    assert.match(pc, /PC-Anna/, 'il titolo e\' il nome');
    assert.match(pc, /Dell OptiPlex 7090/, 'marca (senza la ragione sociale) e modello, senza ripetere la marca');
    assert.match(pc, /Utente[\s\S]*Mario Rossi/, 'l\'utente assegnato, con la sua etichetta');
    assert.ok(pc.indexOf('Mario Rossi') < pc.indexOf('10.0.20.15'), 'l\'utente viene prima dell\'indirizzo: e\' la risposta a «di chi e\'?»');
    assert.match(pc, /10\.0\.20\.15/);
    assert.match(pc, /3c:52:82:aa:10:01/);
    // il logo del sistema operativo DICHIARATO sta davanti al nome, sulla stessa riga, nel colore del brand
    const logo = await page.evaluate(() => {
      const ti = document.querySelector('#floor-tip .ftip-title');
      const os = ti && ti.querySelector('.ftip-os svg.os-ico use');
      const nome = ti && ti.querySelector('.ftip-name');
      const o = ti && ti.querySelector('.ftip-os').getBoundingClientRect(), nm = nome && nome.getBoundingClientRect();
      return { href: os && os.getAttribute('href'), prima: !!(o && nm && o.right <= nm.left + 1), stessaRiga: !!(o && nm && Math.abs((o.top + o.height / 2) - (nm.top + nm.height / 2)) < nm.height), w: o && Math.round(o.width) };
    });
    assert.strictEqual(logo.href, '#os-windows', 'win11 dichiarato → logo Windows');
    assert.ok(logo.prima && logo.stessaRiga, 'il logo sta prima del nome, sulla stessa riga');
    assert.ok(logo.w >= 14 && logo.w <= 24, 'e ha una misura da logo (' + logo.w + ' px)');
    assert.match(pc, /Collegato a[\s\S]*SW-Core[\s\S]*Porta 1/, 'l\'altro capo e\' lo SWITCH, non la presa a muro in mezzo');
    assert.doesNotMatch(pc, /WA-01|PP-A/, 'i passivi in mezzo non sono «l\'altro capo»');
    assert.doesNotMatch(pc, /Doppio clic/, 'nessun suggerimento d\'uso in fondo alla scheda');
    assert.doesNotMatch(pc, /online|offline|raggiungibile/i, 'senza una misura non si dice lo stato: la riga manca');

    // 2) il posto: sopra l'apparato, tutta nella finestra, e non prende il puntatore
    const geo = await page.evaluate(() => {
      const c = document.getElementById('floor-tip').getBoundingClientRect();
      const t = document.querySelector('.floor-node[data-id="pcA"]').getBoundingClientRect();
      return { cBottom: c.bottom, cTop: c.top, cLeft: c.left, cRight: c.right, tTop: t.top, tCx: t.left + t.width / 2, w: innerWidth, pe: getComputedStyle(document.getElementById('floor-tip')).pointerEvents };
    });
    assert.ok(geo.cBottom <= geo.tTop, 'la scheda sta sopra l\'apparato');
    assert.ok(geo.cTop >= 0 && geo.cLeft >= 0 && geo.cRight <= geo.w, 'e dentro la finestra');
    assert.ok(geo.tCx >= geo.cLeft && geo.tCx <= geo.cRight, 'centrata sull\'apparato (la freccia lo indica)');
    assert.strictEqual(geo.pe, 'none', 'non prende mai il puntatore');

    // 3) solo lettura: nessuna selezione, nessuna modifica al progetto
    assert.strictEqual(await page.evaluate(() => (typeof selId !== 'undefined' ? selId : null)), selPrima, 'passare sopra non cambia la selezione');

    // 4) uscita: la scheda si ritira
    await page.mouse.move(900, 700);
    await page.waitForFunction(() => !document.querySelector('#floor-tip.ftip-on'), null, { timeout: 3000 });

    // 5) la webcam provata ASSENTE: lo stato dice una PAROLA col suo perche', e nessun «Collegato a» inventato (non ha cavi)
    await page.hover('.floor-node[data-id="camB"]');
    await page.waitForSelector(card, { timeout: 3000 });
    const cam = await testo();
    assert.match(cam, /Cam-ingresso/);
    assert.doesNotMatch(cam, /Utente/, 'nessun utente dichiarato: nessuna riga');
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('#floor-tip .ftip-os').length), 0, 'nessun OS dichiarato: nessun logo inventato');
    assert.match(cam, /Hikvision DS-2CD2143/);
    assert.match(cam, /Contraddetto/, 'lo stato e\' una parola, non solo un colore');
    assert.match(cam, /sonda/i, 'col perche\'');
    assert.doesNotMatch(cam, /Collegato a/, 'senza cavi non c\'e\' un altro capo da dire');
    // il suggerimento nativo che la tile porta per l'assenza non si sovrappone: finche' la scheda e' in vista non c'e'; poi torna
    const tit = await page.evaluate(() => document.querySelector('.floor-node[data-id="camB"]').getAttribute('title'));
    assert.strictEqual(tit, null, 'mentre la scheda e\' in vista il browser non ne mostra una sua');
    await page.mouse.move(900, 700);
    await page.waitForFunction(() => !document.querySelector('#floor-tip.ftip-on'), null, { timeout: 3000 });
    const titDopo = await page.evaluate(() => document.querySelector('.floor-node[data-id="camB"]').getAttribute('title'));
    assert.match(titDopo || '', /Contraddetto/, 'ritirata la scheda, il suggerimento nativo e\' tornato');

    // 6) un apparato SENZA misura non ha riga di stato
    await page.hover('.floor-node[data-id="iotD"]');
    await page.waitForSelector(card, { timeout: 3000 });
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('#floor-tip .ftip-state').length), 0, 'nessuna misura = nessuna riga di stato');
    await page.mouse.move(900, 700);
    await page.waitForFunction(() => !document.querySelector('#floor-tip.ftip-on'), null, { timeout: 3000 });

    // 7) un apparato a PIU' porte: sulla porta resta il suggerimento nativo di QUELLA porta, la scheda non compare; sull'etichetta si'
    const ledTitle = await page.evaluate(() => document.querySelector('.floor-node[data-id="prtC"] [data-pid]').getAttribute('title'));
    assert.ok(ledTitle, 'la porta ha il suo suggerimento');
    await page.hover('.floor-node[data-id="prtC"] [data-pid]');
    await page.waitForTimeout(600);   // piu' del ritardo (280 ms): se dovesse comparire, sarebbe gia' qui
    assert.strictEqual(await page.evaluate(() => !!document.querySelector('#floor-tip.ftip-on')), false, 'sulla porta di un apparato a piu\' porte la scheda dell\'apparato non c\'e\'');
    assert.strictEqual(await page.evaluate(() => document.querySelector('.floor-node[data-id="prtC"] [data-pid]').getAttribute('title')), ledTitle, 'e il suggerimento della porta e\' intatto');
    await page.hover('.floor-node[data-id="prtC"]', { position: { x: 6, y: 6 } });
    await page.waitForSelector(card, { timeout: 3000 });
    assert.match(await testo(), /Stampante-4P/);
    assert.doesNotMatch(await testo(), /VLAN/, 'su piu\' porte non si dice «la» VLAN: non e\' una sola');

    // 8) un clic (anche l'inizio di un trascinamento) la ritira subito
    await page.mouse.down();
    await page.waitForFunction(() => !document.querySelector('#floor-tip.ftip-on'), null, { timeout: 1000 });
    await page.mouse.up();
    await page.mouse.move(900, 700);

    // 9) in inglese, le parole sono quelle dell'altra lingua
    await page.evaluate(() => { setLang('en'); });
    await page.hover('.floor-node[data-id="pcA"]');
    await page.waitForSelector(card, { timeout: 3000 });
    const en = await testo();
    assert.match(en, /User[\s\S]*Mario Rossi/);
    assert.match(en, /Linked to/);
    assert.match(en, /Port 1/);
    assert.doesNotMatch(en, /Double-click/);
    await page.mouse.move(900, 700);

    // 10) lettura pura: nulla e' cambiato nel progetto, e nessun errore in console
    assert.strictEqual(await page.evaluate(() => JSON.stringify(state.nodes) + JSON.stringify(state.links)), nodiPrima, 'la scheda non scrive nel progetto');
    assert.deepStrictEqual(errs, [], 'nessun errore in console: ' + errs.join(' | '));
  } finally {
    await browser.close();
    await srv.close();
  }
});

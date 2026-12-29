'use strict';
// IL CATALOGO HARDWARE nelle Impostazioni: la scheda (stato, comandi, DA DOVE si scarica), il salvataggio della sorgente e i rimandi
// dalla finestra NetBox e dal selettore dei modelli, che non hanno piu' i comandi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Catalogo hardware: scheda nelle Impostazioni, sorgente salvata, rimandi da NetBox e dal selettore', { skip: SKIP }, async () => {
  const password = 'pw-di-prova-catalogo-1';
  const passwordHash = require('bcryptjs').hashSync(password, 4);
  const srv = await startServer({ users: [{ id: 1, username: 'admin', role: 'admin', passwordHash }] });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  const cartella = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-cat-'));
  try {
    const p = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    assert.equal((await p.request.post(srv.baseURL + '/api/auth/login', { data: { username: 'admin', password } })).status(), 200);
    await p.goto(srv.baseURL);
    await p.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await p.waitForLoadState('networkidle');

    // ── la scheda ──
    await p.locator('[data-act="user-menu-toggle"]').click();
    await p.locator('[data-act="settings-open"]').click();
    assert.deepEqual(await p.locator('#settings-modal .um-tab').evaluateAll((a) => a.map((e) => e.dataset.tab)), ['notif', 'deadlines', 'catalog', 'tags', 'backup', 'phone', 'ai', 'log'], 'le schede, col catalogo dopo le notifiche e le scadenze');
    await p.locator('#set-tab-catalog').click();
    await p.locator('[data-act="settings-catalog-check"]').waitFor();   // la scheda si disegna due volte: subito (senza stato) e a dati letti
    assert.equal(await p.locator('#set-pane-catalog.active').count(), 1);
    for (const act of ['settings-catalog-check', 'settings-catalog-update', 'settings-catalog-save', 'settings-catalog-reset']) assert.equal(await p.locator('[data-act="' + act + '"]').count(), 1, act);
    assert.equal(await p.locator('[data-act="settings-catalog-diff"]').count(), 0, 'controllo e differenze sono un tasto solo');
    assert.equal(await p.locator('#set-catalog-url').inputValue(), 'https://github.com/netbox-community/devicetype-library.git', 'il predefinito si vede scritto nel campo');
    assert.equal(await p.locator('#set-catalog-dir').isDisabled(), true, 'in modalita\' repository la cartella e\' spenta');

    // ── un indirizzo non valido si rifiuta e quello che hai scritto resta ──
    await p.locator('#set-catalog-url').fill('https://utente:segreto@git.azienda.it/x.git');
    await p.locator('[data-act="settings-catalog-save"]').click();
    await p.locator('#set-catalog-src-msg.err').waitFor();
    assert.match(await p.locator('#set-catalog-src-msg').innerText(), /https:\/\/|https/);
    assert.equal(await p.locator('#set-catalog-url').inputValue(), 'https://utente:segreto@git.azienda.it/x.git', 'il campo non si svuota davanti a un errore');
    const grezzo = await (await p.request.get(srv.baseURL + '/api/settings')).text();
    assert.ok(!grezzo.includes('segreto'), 'niente e\' stato salvato');

    // ── un indirizzo valido con un ramo si salva, e sopravvive a una riapertura ──
    await p.locator('#set-catalog-url').fill('https://git.azienda.it/it/devicetype-library.git');
    await p.locator('#set-catalog-ref').fill('v2026.12');
    await p.locator('[data-act="settings-catalog-save"]').click();
    await p.locator('#set-catalog-src-msg.ok').waitFor();
    let cat = (await (await p.request.get(srv.baseURL + '/api/settings')).json()).settings.catalog;
    assert.deepEqual([cat.mode, cat.sourceUrl, cat.ref], ['url', 'https://git.azienda.it/it/devicetype-library.git', 'v2026.12']);
    await p.locator('#set-tab-notif').click();
    await p.locator('#set-tab-catalog').click();
    await p.waitForFunction(() => document.getElementById('set-catalog-url') && document.getElementById('set-catalog-url').value.includes('git.azienda.it'));

    // ── la cartella: una che non esiste si rifiuta, una vera si salva e diventa la modalita' ──
    await p.locator('input[name="set-catalog-mode"][value="folder"]').check();
    assert.equal(await p.locator('#set-catalog-dir').isDisabled(), false, 'in modalita\' cartella si scrive la cartella');
    assert.equal(await p.locator('#set-catalog-url').isDisabled(), true);
    await p.locator('#set-catalog-dir').fill(path.join(cartella, 'non-esiste'));
    await p.locator('[data-act="settings-catalog-save"]').click();
    await p.locator('#set-catalog-src-msg.err').waitFor();
    await p.locator('#set-catalog-dir').fill(cartella);
    await p.locator('[data-act="settings-catalog-save"]').click();
    await p.locator('#set-catalog-src-msg.ok').waitFor();
    cat = (await (await p.request.get(srv.baseURL + '/api/settings')).json()).settings.catalog;
    assert.deepEqual([cat.mode, cat.localDir], ['folder', cartella]);

    // ── ripristina ──
    await p.locator('[data-act="settings-catalog-reset"]').click();
    await p.locator('#set-catalog-src-msg.ok').waitFor();
    cat = (await (await p.request.get(srv.baseURL + '/api/settings')).json()).settings.catalog;
    assert.deepEqual([cat.mode, cat.sourceUrl, cat.ref, cat.localDir], ['url', '', '', '']);
    // salvare senza cambiare il predefinito lo lascia VUOTO nel file: l'installazione continua a seguire il predefinito
    assert.match(await p.locator('#set-catalog-url').inputValue(), /netbox-community\/devicetype-library/);
    await p.locator('[data-act="settings-catalog-save"]').click();
    await p.locator('#set-catalog-src-msg.ok').waitFor();
    cat = (await (await p.request.get(srv.baseURL + '/api/settings')).json()).settings.catalog;
    assert.equal(cat.sourceUrl, '', 'l\'indirizzo predefinito non si salva scritto');
    // il registro dice COSA e' cambiato, mai i valori
    const log = (await (await p.request.get(srv.baseURL + '/api/settings/log')).json()).log.filter((e) => /^catalog\./.test(e.what));
    assert.ok(log.length >= 3 && log.every((e) => e.by === 'admin'));
    assert.ok(!JSON.stringify(log).includes('git.azienda.it'), 'nessun indirizzo nel registro');
    await p.locator('[data-act="settings-close"]').first().click();

    // ── la finestra NetBox: non ha piu' i comandi, rimanda alle Impostazioni ──
    await p.evaluate(() => document.querySelector('[data-act="dcim-open"]').click());   // la voce del menu ⇄ (nascosta finche' il menu e' chiuso)
    await p.waitForSelector('#dcim-overlay.open');
    await p.locator('#dcim-catalog-summary [data-act="catalog-manage"]').waitFor();
    for (const act of ['dcim-catalog-check', 'dcim-catalog-diff', 'dcim-catalog-update']) assert.equal(await p.locator('[data-act="' + act + '"]').count(), 0, act + ' non c\'e\' piu\' in NetBox');
    await p.locator('#dcim-catalog-summary [data-act="catalog-manage"]').click();
    await p.waitForSelector('#settings-overlay.open');
    assert.equal(await p.locator('#set-pane-catalog.active').count(), 1, 'il rimando apre le Impostazioni sulla scheda del catalogo');
    assert.equal(await p.locator('#dcim-overlay.open').count(), 0, 'e chiude la finestra NetBox');
    await p.locator('[data-act="settings-close"]').first().click();

    // ── il selettore dei modelli: la data del catalogo e il rimando ──
    const riga = await p.evaluate(() => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      state.nodes.length = 0; state.links.length = 0; state.ports = {};
      state.nodes.push({ id: 'sw1', type: 'switch', name: 'SW-A', x: 100, y: 100, ports: 8, ip: '10.0.0.1' });
      _invalidateIdx(); switchRightTab('props'); selType = 'node'; selId = 'sw1'; renderProps();
      const e = document.querySelector('#props-panel .devtype-cat');
      return e ? { testo: e.textContent.trim(), link: !!e.querySelector('[data-act="catalog-manage"]') } : null;
    });
    assert.ok(riga, 'sotto il selettore c\'e\' la riga del catalogo');
    assert.match(riga.testo, /\d{4}-\d{2}-\d{2}/, 'con la data dell\'ultimo aggiornamento: ' + riga.testo);
    assert.equal(riga.link, true, 'e per l\'amministratore il rimando «Gestisci»');
    assert.deepEqual(errs, [], 'nessun errore di pagina');
  } finally {
    await browser.close();
    await srv.close();
    fs.rmSync(cartella, { recursive: true, force: true });
  }
});

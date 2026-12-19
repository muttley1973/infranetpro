'use strict';
// LA PAGINA «CATALOGHI» nelle Impostazioni: i modelli hardware, l'OUI e il PEN in una pagina sola. Qui si prova l'OUI e il PEN:
// stato, «Carica da file» (file finti: niente rete), il calo forte che chiede «Sostituisci comunque», «Torna alla precedente», i file
// sbagliati rifiutati con la parola giusta, il registro delle modifiche senza valori, e che lo sbagliato non tocchi il file di fabbrica.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

const csv = (reg, n, base) => ['Registry,Assignment,Organization Name,Organization Address']
  .concat(Array.from({ length: n }, (_, i) => `${reg},${(base + i).toString(16).toUpperCase().padStart(7, '0')},"Prova ${i}, Inc.",Via Roma 1`)).join('\n');
const iana = (n) => Array.from({ length: n }, (_, i) => `${i + 1}\n  Organizzazione ${i + 1}\n    Contatto\n      mail@esempio.it\n`).join('\n');

test('Cataloghi: OUI e PEN da file, calo forte, ritorno alla precedente, file sbagliati', { skip: SKIP }, async () => {
  const password = 'pw-di-prova-cataloghi-1';
  const passwordHash = require('bcryptjs').hashSync(password, 4);
  const srv = await startServer({ users: [{ id: 1, username: 'admin', role: 'admin', passwordHash }] });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const p = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    assert.equal((await p.request.post(srv.baseURL + '/api/auth/login', { data: { username: 'admin', password } })).status(), 200);
    await p.goto(srv.baseURL);
    await p.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await p.waitForLoadState('networkidle');
    await p.locator('[data-act="user-menu-toggle"]').click();
    await p.locator('[data-act="settings-open"]').click();
    assert.match(await p.locator('#set-tab-catalog').innerText(), /Cataloghi|Catalogues/, 'la scheda si chiama «Cataloghi»');
    await p.locator('#set-tab-catalog').click();
    await p.locator('[data-catalog="pen"] [data-act="settings-cat-update"]:not([disabled])').waitFor();   // la scheda si disegna due volte: subito (spenta) e a dati letti
    assert.equal(await p.locator('[data-catalog]').count(), 2, 'due schede dati: OUI e PEN (il catalogo hardware ha le sue)');
    assert.equal(await p.locator('#set-catalog-url').count(), 1, 'e il catalogo hardware sta nella stessa pagina');

    // ── all'inizio: quello di fabbrica, nessuna copia precedente ──
    const st0 = (await (await p.request.get(srv.baseURL + '/api/settings/catalogs')).json());
    assert.equal(st0.pen.usingFactory, true); assert.equal(st0.pen.hasPrevious, false);
    assert.equal(await p.locator('[data-catalog="pen"] [data-act="settings-cat-restore"]').isDisabled(), true, '«Torna alla precedente» e\' spento senza copia');
    assert.equal(await p.locator('[data-catalog="pen"] [data-act="settings-cat-update"]').isDisabled(), false);

    // ── PEN: un file molto piu' piccolo del registro in uso → avviso e «Sostituisci comunque» ──
    await p.locator('#set-cat-file-pen').setInputFiles({ name: 'enterprise-numbers.txt', mimeType: 'text/plain', buffer: Buffer.from(iana(12000)) });
    await p.locator('#set-cat-msg-pen.err').waitFor();
    assert.match(await p.locator('#set-cat-msg-pen').innerText(), /12[.,]?000/, 'dice quante voci ha il nuovo elenco');
    assert.equal((await (await p.request.get(srv.baseURL + '/api/settings/catalogs')).json()).pen.count, st0.pen.count, 'finche\' non confermi non cambia niente');
    await p.locator('#set-cat-msg-pen [data-act="settings-cat-force"]').click();
    await p.locator('#set-cat-msg-pen.ok').waitFor();
    const st1 = (await (await p.request.get(srv.baseURL + '/api/settings/catalogs')).json());
    assert.equal(st1.pen.count, 12000); assert.equal(st1.pen.hasPrevious, true); assert.equal(st1.pen.previousCount, st0.pen.count);
    assert.equal(await p.locator('[data-catalog="pen"] [data-act="settings-cat-restore"]').isDisabled(), false);

    // ── torna alla precedente ──
    await p.locator('[data-catalog="pen"] [data-act="settings-cat-restore"]').click();
    await p.locator('#set-cat-msg-pen.ok').waitFor();
    assert.equal((await (await p.request.get(srv.baseURL + '/api/settings/catalogs')).json()).pen.count, st0.pen.count);

    // ── un file che non e' il registro si rifiuta, e non tocca niente ──
    await p.locator('#set-cat-file-pen').setInputFiles({ name: 'pochi.txt', mimeType: 'text/plain', buffer: Buffer.from(iana(300)) });
    await p.locator('#set-cat-msg-pen.err').waitFor();
    assert.equal(await p.locator('#set-cat-msg-pen [data-act="settings-cat-force"]').count(), 0, 'sotto il minimo non si offre nemmeno «comunque»');
    assert.equal((await (await p.request.get(srv.baseURL + '/api/settings/catalogs')).json()).pen.count, st0.pen.count);

    // ── OUI: UN csv sostituisce solo il suo registro ──
    await p.locator('#set-cat-file-oui').setInputFiles({ name: 'mam.csv', mimeType: 'text/csv', buffer: Buffer.from(csv('MA-M', st0.oui.byRegistry['MA-M'], 0x100000)) });
    await p.locator('#set-cat-msg-oui.ok').waitFor();
    const st2 = (await (await p.request.get(srv.baseURL + '/api/settings/catalogs')).json());
    assert.equal(st2.oui.byRegistry['MA-L'], st0.oui.byRegistry['MA-L'], 'gli altri registri restano');
    assert.equal(st2.oui.usingFactory, false);
    // …e un CSV sbagliato no
    await p.locator('#set-cat-file-oui').setInputFiles({ name: 'sbagliato.csv', mimeType: 'text/csv', buffer: Buffer.from('a,b,c\n1,2,3') });
    await p.locator('#set-cat-msg-oui.err').waitFor();
    assert.match(await p.locator('#set-cat-msg-oui').innerText(), /sbagliato\.csv/);

    // ── il registro dice COSA e' cambiato, mai i dati ──
    const log = (await (await p.request.get(srv.baseURL + '/api/settings/log')).json()).log.filter((e) => /^catalog\.data\./.test(e.what));
    assert.ok(log.length >= 3 && log.every((e) => e.by === 'admin' && ['oui', 'pen'].includes(e.channel)));
    assert.ok(!JSON.stringify(log).includes('Organizzazione'), 'nessuna riga del catalogo nel registro');
    assert.deepEqual(errs, [], 'nessun errore di pagina');
  } finally {
    await browser.close();
    await srv.close();
  }
});

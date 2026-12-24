'use strict';
// «Controlla aggiornamenti» nelle Impostazioni › Cataloghi DICE in parole se ci sono novita' e COSA cambia (quanti modelli, quali).
// Il catalogo di prova e' una cartella locale: nessuna rete.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

const ROOT = path.join(__dirname, '..', '..');
const yaml = (slug, model, u) => ['slug: ' + slug, 'manufacturer: Acme', 'model: ' + model, 'u_height: ' + u, 'interfaces:', '  - name: p1', '    type: 1000base-t', '  - name: p2', '    type: 1000base-t'].join('\n');

test('Controlla aggiornamenti: «aggiornato», oppure quali modelli nuovi, tolti e cambiati', { skip: SKIP }, async () => {
  const password = 'pw-di-prova-catalogo-2';
  const passwordHash = require('bcryptjs').hashSync(password, 4);
  const srv = await startServer({ users: [{ id: 1, username: 'admin', role: 'admin', passwordHash }] });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  const lib = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-lib-'));
  const cat = path.join(path.dirname(srv.projectsDir), 'catalogs');
  const scrivi = (slug, model, u) => fs.writeFileSync(path.join(lib, slug + '.yaml'), yaml(slug, model, u), 'utf8');
  try {
    // il catalogo «installato» e' quello costruito dalla cartella: da li' in poi il confronto parte da un punto noto
    scrivi('acme-a', 'A Switch', 1); scrivi('acme-b', 'B Switch', 1);
    fs.mkdirSync(cat, { recursive: true });
    execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'update-device-types.js'), '--quiet', '--input=' + lib,
      '--canonical=' + path.join(cat, 'device-types-canonical.json'), '--catalog=' + path.join(cat, 'device-types.json'),
      '--manifest=' + path.join(cat, 'device-types-manifest.json'), '--diff=' + path.join(cat, 'device-types-diff.json'), '--prev-dir=' + cat], { cwd: ROOT, stdio: 'pipe' });

    const p = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    assert.equal((await p.request.post(srv.baseURL + '/api/auth/login', { data: { username: 'admin', password } })).status(), 200);
    assert.equal((await p.request.put(srv.baseURL + '/api/settings/catalog', { data: { mode: 'folder', sourceUrl: '', ref: '', localDir: lib } })).status(), 200);
    await p.goto(srv.baseURL);
    await p.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await p.waitForLoadState('networkidle');
    await p.locator('[data-act="user-menu-toggle"]').click();
    await p.locator('[data-act="settings-open"]').click();
    await p.locator('#set-tab-catalog').click();
    const check = p.locator('[data-act="settings-catalog-check"]');
    await check.waitFor();

    // 1) niente e' cambiato: lo dice
    await check.click();
    await p.locator('#set-catalog-msg.ok').waitFor({ timeout: 60000 });
    assert.match(await p.locator('#set-catalog-msg').textContent(), /aggiornato.*nessuna novit/i, 'senza novita\' lo dice chiaro');

    // 2) un modello nuovo, uno tolto, uno cambiato: dice QUANTI e QUALI, e cosa fare
    scrivi('acme-c', 'C Switch', 1); fs.rmSync(path.join(lib, 'acme-b.yaml')); scrivi('acme-a', 'A Switch', 2);
    await p.locator('[data-act="settings-catalog-check"]:not([disabled])').click();
    await p.waitForFunction(() => /Cosa cambia/.test((document.getElementById('set-catalog-msg') || {}).textContent || ''), null, { timeout: 60000 });
    const msg = await p.locator('#set-catalog-msg').textContent();
    assert.match(msg, /Nuovi: 1 \(acme-c\)/, msg);
    assert.match(msg, /Tolti: 1 \(acme-b\)/, msg);
    assert.match(msg, /Con dati diversi: 1 \(acme-a\)/, msg);
    assert.match(msg, /Aggiorna/, 'e dice cosa premere');
    assert.equal(await p.locator('#set-catalog-msg').evaluate((e) => getComputedStyle(e).whiteSpace), 'pre-line', 'una riga per categoria');
    assert.deepEqual(errs, [], 'nessun errore di pagina');
  } finally {
    await browser.close();
    await srv.close();
    fs.rmSync(lib, { recursive: true, force: true });
  }
});

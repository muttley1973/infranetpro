'use strict';
// GLI AVVISI IN ATTESA nelle Impostazioni › Notifiche: «N in attesa» e' un tasto che apre l'elenco (dal piu' recente: quando, gravita', titolo,
// progetto · dettaglio); «Svuota» chiede conferma e toglie tutto. A coda vuota il tasto non e' cliccabile.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Notifiche: «N in attesa» apre l\'elenco degli avvisi, e «Svuota» li toglie dopo conferma', { skip: SKIP }, async () => {
  const password = 'pw-di-prova-coda-1';
  const passwordHash = require('bcryptjs').hashSync(password, 4);
  const srv = await startServer({ users: [{ id: 1, username: 'admin', role: 'admin', passwordHash }] });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    // la coda di QUESTA istanza: accanto al file delle impostazioni, come la legge il server
    const stato = path.join(path.dirname(srv.projectsDir), 'settings-notify.json');
    const ev = (n, extra) => Object.assign({ type: 'verify.changes', at: Date.UTC(2026, 11, 19, 8 + n, 0), project: 'Milano DC', severity: 'warn', lang: 'it', title: 'Evento ' + n, detail: 'dettaglio ' + n }, extra || {});
    fs.writeFileSync(stato, JSON.stringify({ queue: [ev(0), ev(1), ev(2, { severity: 'err', type: 'automation.failed' })], sentAt: [], dropped: 4 }));
    const p = await (await browser.newContext({ viewport: { width: 1400, height: 1000 } })).newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    assert.equal((await p.request.post(srv.baseURL + '/api/auth/login', { data: { username: 'admin', password } })).status(), 200);
    await p.goto(srv.baseURL);
    await p.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await p.locator('[data-act="user-menu-toggle"]').click();
    await p.locator('[data-act="settings-open"]').click();
    await p.waitForFunction(() => /3/.test(document.getElementById('set-rules-state').textContent));
    const chip = p.locator('#set-rules-state');
    assert.equal(await chip.isDisabled(), false, 'con avvisi in attesa il tasto si puo\' premere');
    assert.equal(await p.locator('#set-queue').isHidden(), true, 'l\'elenco parte chiuso');
    await chip.click();
    await p.locator('#set-queue .set-queue-row').first().waitFor();
    const righe = await p.locator('#set-queue .set-queue-row').evaluateAll((a) => a.map((r) => r.textContent));
    assert.equal(righe.length, 3);
    assert.match(righe[0], /Evento 2.*Milano DC · dettaglio 2/, 'il piu\' recente per primo, con progetto e dettaglio');
    assert.match(righe[2], /Evento 0/);
    assert.equal(await p.locator('#set-queue .set-queue-dot.err').count(), 1, 'la gravita\' si vede');
    assert.match(await p.locator('#set-queue').innerText(), /4 più vecchi non elencati|4 older not listed/, 'i caduti dalla coda si contano');
    assert.equal(await chip.getAttribute('aria-expanded'), 'true');
    // un secondo clic richiude
    await chip.click();
    assert.equal(await p.locator('#set-queue').isHidden(), true);
    await chip.click();
    await p.locator('#set-queue .set-queue-row').first().waitFor();
    // Svuota: chiede conferma, e «Annulla» non toglie niente
    await p.locator('[data-act="settings-queue-clear"]').click();
    await p.locator('#modal-ok').waitFor({ state: 'visible' });
    await p.locator('#modal-cancel').click();
    assert.equal(JSON.parse(fs.readFileSync(stato, 'utf8')).queue.length, 3, 'annullato: la coda resta');
    await p.locator('[data-act="settings-queue-clear"]').click();
    await p.locator('#modal-ok').click();
    await p.waitForFunction(() => document.getElementById('set-rules-state').disabled);
    assert.equal(JSON.parse(fs.readFileSync(stato, 'utf8')).queue.length, 0, 'la coda e\' vuota sul server');
    assert.equal(await p.locator('#set-queue').isHidden(), true);
    assert.match(await p.locator('#set-rules-msg').innerText(), /3/, 'il messaggio dice quanti ne ha tolti');
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

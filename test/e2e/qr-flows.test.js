'use strict';
// I QR da capo a fondo: l'amministratore scrive l'indirizzo, stampa le etichette, il telefono apre ciò che ha inquadrato.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer, bcrypt;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); bcrypt = require('bcryptjs'); }

const STATE = {
  racks: [{ id: 'r1', name: 'Rack CED', sizeU: 12 }],
  nodes: [
    { id: 'sw1', type: 'switch', name: 'SW3', ports: 4, rackId: 'r1', rackU: 10, sizeU: 1 },
    { id: 'pp1', type: 'patchpanel', name: 'PP1', ports: 4, rackId: 'r1', rackU: 8, sizeU: 1 },
    { id: 'wp1', type: 'wallport', portId: 'W12', ports: 1, x: 20, y: 20 },
    { id: 'pdu1', type: 'pdu', name: 'PDU-A', rackId: 'r1', rackU: 5, sizeU: 1,
      powerOutlets: [{ name: 'P1', connectionOvr: { deviceId: 'srv1', deviceName: 'SRV-01', portName: 'PSU A' } }, { name: 'P2' }] },
    { id: 'srv1', type: 'server', name: 'SRV-01', rackId: 'r1', rackU: 2, sizeU: 2, powerInlets: [{ label: 'PSU A' }, { label: 'PSU B' }] },
  ],
  ports: {},
  links: [{ id: 'a', src: 'sw1-1', dst: 'pp1-1', label: 'C-001' }, { id: 'b', src: 'pp1-1', dst: 'wp1-1', label: 'C-002' }],
};
const PASS = 'prova-qr-12345';
const user = (id, username, role) => ({ id, username, passwordHash: bcrypt.hashSync(PASS, 4), role, createdAt: '2026-01-01 00:00:00' });

test('QR: indirizzo nelle impostazioni, etichette, e il telefono apre rack e cavo', { skip: SKIP }, async () => {
  const srv = await startServer({ users: [user(1, 'admin', 'admin'), user(2, 'guarda', 'viewer')] });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true });
    const api = ctx.request;
    assert.equal((await api.post(srv.baseURL + '/api/auth/login', { data: { username: 'admin', password: PASS } })).status(), 200);
    const made = await api.post(srv.baseURL + '/api/projects', { data: { name: 'Sede prova', state: STATE } });
    assert.equal(made.status(), 201, await made.text());
    const id = (await made.json()).id;

    // chi guarda non scrive l'indirizzo e non fa nascere codici
    const other = await browser.newContext();
    await other.request.post(srv.baseURL + '/api/auth/login', { data: { username: 'guarda', password: PASS } });
    assert.equal((await other.request.put(srv.baseURL + '/api/settings/qr', { data: { address: 'http://altrove' } })).status(), 403);
    assert.equal((await other.request.post(srv.baseURL + '/api/qr/rack-labels', { data: { projectId: id, racks: ['r1'] } })).status(), 403);

    const p = await ctx.newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(srv.baseURL + '/?full=1');
    await p.waitForFunction(() => typeof window.openLabelExportOptions === 'function' && window.state && window.state.links.length === 2);

    // senza indirizzo la scheda «Rack» dice perché
    await p.evaluate(() => window.openLabelExportOptions());
    await p.click('#lblexp-tab-rack');
    await p.waitForSelector('#lblexp-rackqr [data-act="lblexp-qr-settings"]');
    await p.click('#lblexp-rackqr [data-act="lblexp-qr-settings"]');

    // Impostazioni › Telefono: proposto l'indirizzo in uso, con l'avviso; salvato, compare il QR di prova
    await p.waitForSelector('#set-qr-address');
    assert.equal(await p.locator('#set-deadlines-badge').isVisible(), false, 'senza scadenze vicine non resta uno «0» acceso');
    assert.equal(await p.inputValue('#set-qr-address'), srv.baseURL);
    assert.equal(await p.locator('#set-qr-img').count(), 0);
    await p.fill('#set-qr-address', 'non un indirizzo');
    assert.equal(await p.locator('#set-qr-hints .set-hint.err').count(), 1);
    await p.fill('#set-qr-address', srv.baseURL + '/');
    await p.click('[data-act="set-qr-save"]');
    await p.waitForSelector('#set-qr-img');
    await p.waitForFunction(() => document.getElementById('set-qr-img').naturalWidth > 0);
    await p.click('#settings-modal [data-act="settings-close"] >> nth=0');

    // etichette dei rack
    await p.evaluate(() => window.openLabelExportOptions());
    await p.click('#lblexp-tab-rack');
    await p.waitForSelector('.lbl-rack-card');
    assert.equal(await p.locator('#lblexp-format-row').isVisible(), false);
    const [rackPdf] = await Promise.all([p.waitForEvent('download'), p.click('#label-export-overlay .toolbar-btn.primary')]);
    assert.match(rackPdf.suggestedFilename(), /_qr_rack\.pdf$/);

    // etichette dei cavi col QR: solo sui PDF, mai a bandierina
    await p.evaluate(() => window.openLabelExportOptions());
    await p.click('#lblexp-tab-net');
    assert.equal(await p.locator('#lblexp-qr-row').isVisible(), false, 'nel CSV non c\'è disegno');
    await p.selectOption('#lblexp-format', 'avery-l7651');
    await p.check('#lblexp-wrap');
    assert.equal(await p.locator('#lblexp-qr').isDisabled(), true);
    await p.uncheck('#lblexp-wrap');
    await p.check('#lblexp-qr');
    assert.equal(await p.locator('#lblexp-preview .lbl-qr-glyph').count(), 1);
    const sent = p.waitForRequest('**/api/export-labels-pdf');
    const [cablePdf] = await Promise.all([p.waitForEvent('download'), p.click('#label-export-overlay .toolbar-btn.primary')]);
    assert.match(cablePdf.suggestedFilename(), /\.pdf$/);
    assert.equal((await sent).postDataJSON().qr.ends.length, 2);
    assert.deepEqual(errs, []);

    // cavi di alimentazione: la stessa casella, sulla loro scheda
    await p.evaluate(() => window.openLabelExportOptions());
    await p.click('#lblexp-tab-power');
    await p.selectOption('#lblexp-format', 'avery-l7651');
    await p.check('#lblexp-qr');
    assert.match(await p.locator('#lblexp-qr-row').innerText(), /alimentazione|power/);
    assert.equal(await p.locator('#lblexp-preview .lbl-qr-glyph').count(), 1);
    if (process.env.QR_SHOTS) await p.locator('#label-export-overlay > div').screenshot({ path: process.env.QR_SHOTS + '/finestra.png' });
    const sentPower = p.waitForRequest('**/api/export-labels-pdf');
    const [powerPdf] = await Promise.all([p.waitForEvent('download'), p.click('#label-export-overlay .toolbar-btn.primary')]);
    assert.match(powerPdf.suggestedFilename(), /_power_labels\.pdf$/);
    if (process.env.QR_SHOTS) await powerPdf.saveAs(process.env.QR_SHOTS + '/etichette-alimentazione.pdf');
    assert.equal((await sentPower).postDataJSON().qr.power.length, 1);
    assert.deepEqual(errs, []);

    const codes = JSON.parse(fs.readFileSync(path.join(srv.projectsDir, `${id}.qr.json`), 'utf8'));
    const powerCode = Object.keys(codes.power)[0];
    assert.equal(Object.keys(codes.power).length, 1);
    const rackCode = codes.racks.r1;
    const cableCode = Object.keys(codes.cables).find((c) => codes.cables[c].linkId === 'a');
    assert.equal(Object.keys(codes.cables).length, 2);

    // dal telefono. Senza accesso: la pagina di accesso, che poi riporta al QR
    const fresh = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
    const f = await fresh.newPage();
    await f.goto(srv.baseURL + '/q/' + rackCode);
    assert.equal(new URL(f.url()).pathname, '/login');
    await f.fill('#username', 'guarda');
    await f.fill('#password', PASS);
    await f.press('#password', 'Enter');
    await f.waitForURL(/\/m#r\/r1$/);
    await f.waitForSelector('text=PP1');
    assert.equal(await f.locator('#title').innerText(), 'Rack CED');

    await f.goto(srv.baseURL + '/q/' + cableCode);
    await f.waitForSelector('.note');
    assert.match(await f.locator('.note').innerText(), /ancora giusta|still right/);
    assert.equal(await f.locator('.note.bad').count(), 0);
    assert.match(await f.locator('.path').innerText(), /SW3[\s\S]*PP1/);
    await f.click('#back');
    await f.waitForSelector('.search');
    assert.equal(await f.locator('.note').count(), 0, 'l\'avviso resta sulla vista del QR');

    await f.goto(srv.baseURL + '/q/' + powerCode);
    await f.waitForSelector('.note');
    assert.equal(await f.locator('.note.bad').count(), 0);
    assert.match(await f.locator('#view').innerText(), /PDU-A · (presa|outlet) 1[\s\S]*SRV-01 · PSU A/);
    if (process.env.QR_SHOTS) await f.screenshot({ path: process.env.QR_SHOTS + '/telefono-giusta.png', fullPage: true });

    await f.goto(srv.baseURL + '/q/test');
    await f.waitForSelector('.note');
    assert.match(await f.locator('.note').innerText(), /funziona|works/);
    await f.goto(srv.baseURL + '/q/ZZZZZZZZ');
    await f.waitForSelector('.note.bad');

    // il cavo viene tolto e il progetto salvato: l'adesivo lo dice
    const now = await (await api.get(srv.baseURL + '/api/projects/' + id)).json();
    const state = Object.assign({}, now.state, { links: now.state.links.filter((l) => l.id !== 'a') });
    const saved = await api.put(srv.baseURL + '/api/projects/' + id, { data: { name: now.name, state } });
    assert.ok(saved.ok(), await saved.text());
    await f.goto(srv.baseURL + '/q/' + cableCode);
    await f.waitForSelector('.note.bad');
    assert.match(await f.locator('.note').innerText(), /non unisce più|no longer joins/);

    // il cavo di alimentazione passa sulla presa 2: l'adesivo dice che non è più così, e dove sta ora
    const after = await (await api.get(srv.baseURL + '/api/projects/' + id)).json();
    const pdu = after.state.nodes.find((n) => n.id === 'pdu1');
    pdu.powerOutlets[1].connectionOvr = pdu.powerOutlets[0].connectionOvr;
    delete pdu.powerOutlets[0].connectionOvr;
    const moved = await api.put(srv.baseURL + '/api/projects/' + id, { data: { name: after.name, state: after.state } });
    assert.ok(moved.ok(), await moved.text());
    await f.goto(srv.baseURL + '/q/' + powerCode);
    await f.waitForSelector('.note.bad');
    assert.match(await f.locator('#view').innerText(), /(presa|outlet) 2[\s\S]*SRV-01 · PSU A/);
    if (process.env.QR_SHOTS) await f.screenshot({ path: process.env.QR_SHOTS + '/telefono-cambiata.png', fullPage: true });
  } finally {
    await browser.close();
    await srv.close();
  }
});

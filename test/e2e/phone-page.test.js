'use strict';
// La pagina per telefono (/m): da un telefono InfraNet apre quella, si cerca, si segue un cavo, si torna alla versione completa.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer, bcrypt;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); bcrypt = require('bcryptjs'); }

const STATE = {
  racks: [{ id: 'r1', name: 'Rack CED', sizeU: 12 }],
  nodes: [
    { id: 'sw1', type: 'switch', name: 'SW3', ports: 4, rackId: 'r1', rackU: 10, sizeU: 1, integration: { driver: 'snmp-v2c', community: 'SEGRETA-9' } },
    { id: 'pp1', type: 'patchpanel', name: 'PP1', ports: 4, rackId: 'r1', rackU: 8, sizeU: 1 },
    { id: 'w1', type: 'wallport', portId: 'W12', ports: 1, x: 20, y: 20 },
    { id: 'pc1', type: 'pc', name: '<img src=x onerror=alert(1)> PC', ports: 1, x: 60, y: 20, ip: '10.0.10.14', mac: 'aa:bb:cc:00:00:14' },
  ],
  ports: { 'sw1-1': { ifName: 'Gi1/0/24', vlan: 10 } },
  links: [{ id: 'a', src: 'sw1-1', dst: 'pp1-1' }, { id: 'b', src: 'pp1-1', dst: 'w1-1' }, { id: 'c', src: 'w1-1', dst: 'pc1-1', autoLinked: true, protocol: 'MAC' }],
};

test('pagina per telefono: si apre dal telefono, cerca, mostra il percorso, non riceve segreti', { skip: SKIP }, async () => {
  const srv = await startServer({ users: [{ id: 1, username: 'admin', passwordHash: bcrypt.hashSync('prova-telefono-1', 4), role: 'admin', createdAt: '2026-01-01 00:00:00' }] });
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
    const p = await ctx.newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    p.on('dialog', (d) => { errs.push('dialog ' + d.message()); d.dismiss(); });
    const api = ctx.request;
    assert.equal((await api.get(srv.baseURL + '/api/phone/projects')).status(), 401, 'senza accesso niente dati');
    assert.equal((await api.post(srv.baseURL + '/api/auth/login', { data: { username: 'admin', password: 'prova-telefono-1' } })).status(), 200);
    const made = await api.post(srv.baseURL + '/api/projects', { data: { name: 'Sede prova', state: STATE } });
    assert.equal(made.status(), 201, await made.text());
    const id = (await made.json()).id;
    const raw = await (await api.get(srv.baseURL + '/api/phone/projects/' + id)).text();
    assert.doesNotMatch(raw, /SEGRETA|community/, 'nemmeno all\'amministratore');

    // dal telefono la radice porta alla pagina per telefono
    await p.goto(srv.baseURL + '/');
    await p.waitForURL(/\/m$/);
    if (await p.locator('#project').isVisible()) await p.selectOption('#project', String(id));
    await p.waitForSelector('text=Rack CED');
    assert.match(await p.locator('#brand').innerText(), /InfraNet Pro\s+v\d+\.\d+\.\d+/, 'il marchio con la versione, come nell\'app');
    assert.match(await p.locator('.proj').innerText(), /Sede prova/);

    // ricerca per presa, poi il percorso
    await p.fill('.search', 'w12');
    await p.click('button.li:has-text("W12")');
    await p.waitForSelector('.path');
    assert.equal(await p.locator('#brand').isVisible(), false, 'dentro, la testata dice cosa si guarda');
    const answer = await p.locator('.answer').innerText();
    assert.match(answer, /W12.*(è su|is on)/s);
    assert.match(answer, /SW3 · Gi1\/0\/24/);
    assert.equal(await p.locator('.path .hop').count(), 4);
    assert.match(await p.locator('.path').innerText(), /Dedotto|Derived/);
    assert.match(await p.locator('.kv').first().innerText(), /VLAN\s*10/);
    assert.equal(await p.locator('img').count(), 0, 'un nome con del codice resta testo');

    // indietro, poi rack → pannello; MAC scritto a modo suo
    await p.click('#back');
    await p.waitForSelector('.search');
    await p.fill('.search', 'AA-BB-CC-00-00-14');
    assert.equal(await p.locator('button.li').count(), 1);
    await p.fill('.search', '');
    await p.click('button.li:has-text("Rack CED")');
    await p.click('button.li:has-text("PP1")');
    await p.waitForSelector('.legend');   // la vista cambia al giro dopo
    assert.match(await p.locator('button.li').first().innerText(), /SW3 · Gi1\/0\/24[\s\S]*W12/);
    await p.goBack(); await p.goBack();
    await p.waitForSelector('.search');
    await p.click('button.li:has-text("Porte libere"), button.li:has-text("Free ports")');
    await p.waitForSelector('#back:visible');
    assert.match(await p.locator('#view').innerText(), /SW3[\s\S]*3/);

    // niente scorrimento di lato
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);

    // la versione completa, ricordata; riaprendo /m si torna alla pagina per telefono
    await p.goBack();
    await p.click('text=/Versione completa|Full version/');
    await p.waitForURL(/\?full=1$/);
    await p.goto(srv.baseURL + '/');
    await p.waitForTimeout(500);
    assert.equal(new URL(p.url()).pathname, '/', 'la scelta si ricorda');
    await p.goto(srv.baseURL + '/m');
    await p.goto(srv.baseURL + '/');
    await p.waitForURL(/\/m$/);

    // un tablet e un computer restano sulla versione completa
    const wide = await browser.newContext({ viewport: { width: 1024, height: 768 }, isMobile: true, hasTouch: true, storageState: await ctx.storageState() });
    const t = await wide.newPage();
    await t.goto(srv.baseURL + '/');
    await t.waitForTimeout(500);
    assert.equal(new URL(t.url()).pathname, '/');
    assert.deepEqual(errs, []);
  } finally {
    await browser.close();
    await srv.close();
  }
});

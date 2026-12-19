'use strict';
// Verifica con il nostro server che non risponde (o sessione scaduta): non e' un apparato muto. Il documento resta com'era e si dice perche'.
// Collaudo 2.20.0: la Verifica toglieva le VLAN lette e lo stato delle porte e scriveva «Failed to fetch» sugli apparati.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

test('Verifica: server spento o sessione scaduta non cambiano il documento', { skip: SKIP }, async (t) => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1600, height: 950 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    let guasto = 'spento';
    await page.route('**/api/poll**', (route) => guasto === 'spento' ? route.abort('connectionrefused')
      : route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ ok: false, error: 'Non autenticato' }) }));
    await page.route('**/api/reachability', (route) => route.abort('connectionrefused'));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    await page.evaluate(() => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      state.nodes = [1, 2, 3, 4, 5, 6, 7].map((i) => ({ id: 's' + i, type: 'switch', name: 'SW-' + i, ports: 4, x: 100 * i, y: 100, ip: '10.0.0.' + i,
        snmpStatus: 'ok', integration: { driver: 'snmp-v2c', host: '10.0.0.' + i, community: 'prova' } }));
      state.ports = {}; for (let i = 1; i <= 7; i++) state.ports['s' + i + '-1'] = { ifName: 'Gi0/1', operUp: true, vlan: 20 };
      state.lastSnmpSyncResult = { ok: 7, err: 0, total: 7, at: 1 };
      _invalidateIdx(); _renderAllNow();
    });
    const foto = () => page.evaluate(() => JSON.stringify({ n: state.nodes.map((n) => [n.id, n.snmpStatus, n.snmpError || '']), p: state.ports, l: state.lastSnmpSyncResult, v: state.lastVerify || null }));
    const prima = await foto();
    for (const [caso, parola] of [['spento', /server non risponde|server is not answering/i], ['401', /Sessione scaduta|session has expired/i]]) {
      await t.test(`${caso}: niente cambia e il messaggio dice perche'`, async () => {
        guasto = caso;
        await page.click('#btn-drift');
        await page.waitForFunction((re) => new RegExp(re, 'i').test((document.getElementById('toast-stack') || {}).textContent || ''), parola.source, { timeout: 30000 });   // l'esito sta negli Avvisi
        await page.waitForFunction(() => !document.getElementById('btn-drift').disabled, null, { timeout: 15000 });
        assert.equal(await foto(), prima, 'documento invariato');
      });
    }
    assert.deepEqual(errs, []);
  } finally { await browser.close(); await srv.close(); }
});

'use strict';
// Il giro automatico sul server, nella pagina (livello «Presenza»): l'indicatore nella sotto-header, il riquadro nella Panoramica con le
// proposte da decidere, le impostazioni nel popover Automazioni. Il SERVER è quello vero (isolato dall'helper): lo stato, la coda e la config
// vengono seminati sul disco come li scriverebbe il giro, così si prova la pagina senza aspettare la rete.
//   · un giro andato male si VEDE (V4) e non somiglia a uno riuscito;
//   · «Applica» scatta la fotografia di «prima» (obbligatoria), cambia il documento VIVO (con annulla) e NON lo salva da solo (l'ETag non si muove);
//   · una proposta superata non si applica; una «pre-autorizzata» si applica all'apertura, dicendolo;
//   · le impostazioni scrivono sul server (fuori dal documento).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

const A = require('../../lib/automation-state');

test('Giro automatico: indicatore, riquadro con le proposte, Applica con fotografia e annulla, impostazioni', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const p = await (await browser.newContext({ viewport: { width: 1500, height: 950 } })).newPage();
    const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
    await p.goto(srv.baseURL, { waitUntil: 'load' });
    await p.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await p.waitForLoadState('networkidle');
    const pid = await p.evaluate(() => window.currentProjectId);
    const hdir = path.join(srv.projectsDir, 'history', String(pid));
    const put = (what, v) => { fs.mkdirSync(hdir, { recursive: true }); fs.writeFileSync(path.join(hdir, what), JSON.stringify(v)); };
    const get = async (u) => (await (await p.request.get(srv.baseURL + u)).json());
    // si aspetta dal lato di Node (un predicato async passato alla pagina non aspetta: la Promise e' gia' «vera»)
    const until = async (fn, ms = 20000) => { const t0 = Date.now(); for (;;) { if (await fn()) return; if (Date.now() - t0 > ms) throw new Error('timeout: ' + fn); await new Promise(r => setTimeout(r, 200)); } };

    // Il progetto vero ha da esistere sul server (il Salva lo crea se serve) e due apparati.
    await p.evaluate(() => {
      state.nodes.push({ id: 'pc-e2e', type: 'pc', name: 'PC-E2E', ip: '10.9.0.50', mac: 'AA:BB:CC:00:09:50', x: 100, y: 100 });
      state.nodes.push({ id: 'pc-e2e2', type: 'pc', name: 'PC-E2E2', ip: '10.9.0.60', mac: 'AA:BB:CC:00:09:60', x: 200, y: 100 });
      if (typeof _invalidateIdx === 'function') _invalidateIdx();
    });
    await p.evaluate(() => { markDirty(); });
    await p.click('#btn-save');
    await p.waitForFunction(() => !window._isDirty);
    const etag0 = (await p.request.get(srv.baseURL + '/api/projects/' + pid)).headers()['etag'];

    // ── 1) un giro FALLITO si vede, e non somiglia a uno riuscito ───────────────────────────────────────────────
    const T = Date.now();
    let st = A.emptyState();
    st = A.beginRun(st, { id: 'r1', trigger: 'schedule', now: T - 90000 }).state;
    st = A.finishRun(st, { id: 'r1', outcome: 'failed', reason: 'timeout', now: T - 60000 });
    put('automation.json', Object.assign(A.defaultConfig(), { enabled: true, intervalMin: 360 }));
    put('automation-state.json', st);
    const prop = (id, nodeId, oldIp, newIp, over) => Object.assign({ id, kind: 'ipChanged', key: 'ipchg:' + nodeId + ':' + newIp, status: 'new', nodeId, label: nodeId.toUpperCase(),
      summary: oldIp + ' → ' + newIp, patch: { oldIp, newIp, mac: 'aa' }, precondition: { nodeId, ip: oldIp }, basis: {}, preauthorized: false, createdAt: T, lastSeenAt: T, runId: 'r1' }, over || {});
    put('automation-queue.json', { v: 1, rev: 1, items: [prop('p-ok', 'pc-e2e', '10.9.0.50', '10.9.0.77'), prop('p-stale', 'pc-e2e2', '10.9.0.99', '10.9.0.88')] });
    await p.evaluate(() => document.dispatchEvent(new CustomEvent('inp:project-loaded')));
    await p.waitForSelector('#modern-subbar .msb-autorun.is-attention');
    const chip = await p.locator('#modern-subbar .msb-autorun').innerText();
    assert.match(chip, /fallit[ao]|failed/i, 'dice che e\' fallito: ' + chip);
    assert.match(chip, /nessuna risposta|no answer/i, 'e perche\': ' + chip);

    // ── 2) la Panoramica ha il riquadro con le due proposte ────────────────────────────────────────────────────
    await p.click('#modern-subbar .msb-autorun');
    await p.waitForSelector('#overview .ov-auto');
    assert.equal(await p.locator('#overview .ov-auto-row').count(), 2);
    assert.equal(await p.locator('#overview .ov-col').count() > 0, true, 'le colonne ci sono ancora (il riquadro sta sotto)');
    assert.match(await p.locator('#overview .ov-auto-hist').innerText(), /fallit[ao]|failed/i, 'gli ultimi giri si leggono');

    // ── 3) Applica sulla proposta buona: fotografia «prima», documento VIVO cambiato, annulla, ETag intatto ───────────
    const nSnap0 = (await get('/api/projects/' + pid + '/history/snapshots')).snapshots.length;
    await p.locator('#overview .ov-auto-row', { hasText: 'PC-E2E ' }).first().locator('[data-act="automation-approve"]').click();
    await p.waitForFunction(() => nodeById('pc-e2e').ip === '10.9.0.77');
    const snaps = (await get('/api/projects/' + pid + '/history/snapshots')).snapshots;
    assert.equal(snaps.length, nSnap0 + 1, 'una fotografia in piu\'');
    assert.equal(snaps[snaps.length - 1].reason, 'pre-adopt', 'la fotografia di «prima»');
    assert.equal((await p.request.get(srv.baseURL + '/api/projects/' + pid)).headers()['etag'], etag0, 'il documento sul server NON si e\' mosso: lo salva la persona');
    await until(async () => (await get('/api/projects/' + pid + '/automation/queue')).queue.items.find(i => i.id === 'p-ok').status === 'approved');
    assert.equal(await p.evaluate(() => state.auditLog.some(e => e.action === 'drift-ipchange')), true, 'una riga nella Storia');
    await p.keyboard.press('Control+z');
    await p.waitForFunction(() => nodeById('pc-e2e').ip === '10.9.0.50');   // Annulla: torna com'era

    // ── 4) la proposta SUPERATA non si applica ────────────────────────────────────────────────────────────────
    await p.locator('#overview .ov-auto-row', { hasText: 'PC-E2E2' }).first().locator('[data-act="automation-approve"]').click();
    await p.waitForTimeout(600);
    assert.equal(await p.evaluate(() => nodeById('pc-e2e2').ip), '10.9.0.60', 'l\'IP documentato non e\' quello della proposta: non si tocca');
    assert.equal((await get('/api/projects/' + pid + '/automation/queue')).queue.items.find(i => i.id === 'p-stale').status, 'new', 'resta in coda: la dira\' superata il giro dopo');

    // ── 5) Rifiuta ───────────────────────────────────────────────────────────────────────────────────────────
    await p.locator('#overview .ov-auto-row', { hasText: 'PC-E2E2' }).first().locator('[data-act="automation-reject"]').click();
    await until(async () => (await get('/api/projects/' + pid + '/automation/queue')).queue.items.find(i => i.id === 'p-stale').status === 'rejected');

    // ── 6) «Segui il dispositivo»: una proposta PRE-AUTORIZZATA si applica all'apertura, e la pagina lo dice ───────────
    await p.evaluate(() => { state.autoIpRenew = true; });
    put('automation-queue.json', { v: 1, rev: 9, items: [prop('p-pre', 'pc-e2e', '10.9.0.50', '10.9.0.78', { preauthorized: true })] });
    await p.evaluate(() => document.dispatchEvent(new CustomEvent('inp:project-loaded')));
    await p.waitForFunction(() => nodeById('pc-e2e').ip === '10.9.0.78');
    assert.equal((await get('/api/projects/' + pid + '/history/snapshots')).snapshots.at(-1).reason, 'pre-adopt', 'anche questa dopo la fotografia di «prima»');
    await p.keyboard.press('Control+z');
    await p.waitForFunction(() => nodeById('pc-e2e').ip === '10.9.0.50');

    // ── 7) le impostazioni scrivono sul server (fuori dal documento) ──────────────────────────────────────────────
    await p.click('#autopoll-badge');   // il controllo unico delle automazioni (prima: il bottone «Automazioni»)
    await p.waitForSelector('#autom-server');
    await p.locator('#autom-server [data-change="autosrv-toggle"]').evaluate((e) => { e.checked = !e.checked; e.dispatchEvent(new Event('change', { bubbles: true })); });
    await until(async () => (await get('/api/projects/' + pid + '/automation')).config.enabled === false);
    await p.waitForSelector('#autom-server [data-change="autosrv-toggle"]:not(:checked)', { state: 'attached' });   // il popover si e' ridisegnato da spento: solo ora l'elemento e' quello vivo
    await p.locator('#autom-server [data-change="autosrv-toggle"]').evaluate((e) => { e.checked = true; e.dispatchEvent(new Event('change', { bubbles: true })); });
    await until(async () => (await get('/api/projects/' + pid + '/automation')).config.enabled === true);
    await p.click('#autom-server [data-act="autosrv-interval"][data-interval="720"]');
    await until(async () => (await get('/api/projects/' + pid + '/automation')).config.intervalMin === 720);
    await p.waitForSelector('#autom-server [data-interval="720"].primary');   // il popover si e' ridisegnato col valore nuovo: solo ora l'elemento e' quello vivo
    await p.locator('#autom-server [data-change="autosrv-window"]').evaluate((e) => { e.checked = true; e.dispatchEvent(new Event('change', { bubbles: true })); });
    try { await p.waitForSelector('#autom-server [data-field="from"]', { timeout: 8000 }); }
    catch (e) { throw new Error('la fascia non compare. config=' + JSON.stringify((await get('/api/projects/' + pid + '/automation')).config) + ' html=' + (await p.locator('#autom-server').innerHTML()).replace(/\s+/g, ' ').slice(0, 900) + ' errs=' + JSON.stringify(errs), { cause: e }); }
    assert.equal((await get('/api/projects/' + pid + '/automation')).config.windows.length, 1);
    assert.match(await p.locator('#autom-server').innerText(), /Ora del server|Server time/, 'dice che l\'ora e\' quella del server');
    assert.equal((await p.request.get(srv.baseURL + '/api/projects/' + pid)).headers()['etag'], etag0, 'configurare non muove il documento');

    // ── 8) «Esegui ora»: parte sul server, e l'esito si vede ─────────────────────────────────────────────────────
    await p.click('#automation-dropdown [data-act="autosrv-run"]');   // «Esegui giro» sta nella barra delle azioni in alto, non piu' dentro la scheda del server
    await until(async () => { const d = await get('/api/projects/' + pid + '/automation'); return !!d.state.lastRun && d.state.lastRun.trigger === 'manual'; }, 90000);
    const fin = (await get('/api/projects/' + pid + '/automation')).state;
    const last = fin.lastRun;
    assert.equal(last.trigger, 'manual', JSON.stringify(fin.history.map(r => [r.trigger, r.outcome, r.reason])));
    assert.ok(['ok', 'partial', 'skipped', 'failed'].includes(last.outcome), 'un esito c\'e\' sempre: ' + last.outcome);
    assert.deepEqual(errs, [], 'nessun errore di pagina');
  } finally { await browser.close(); await srv.close(); }
});

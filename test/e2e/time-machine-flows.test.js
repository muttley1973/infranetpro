'use strict';
// ============================================================
// E2E «TIME MACHINE» — la barra del tempo e il PASSATO in sola lettura (Chrome vero, server vero)
// ============================================================
// Due cose, e la seconda e' la grave:
//   1. la BARRA: chiusa all'inizio (la linguetta c'e'), si apre, mostra le fotografie vere del progetto, la ROTELLA cambia la finestra
//      (da un anno a 15 minuti) attorno al punto dove sta il mouse, si scorre trascinando e con la tastiera, e la scelta si ricorda;
//   2. il PASSATO: un clic su una fotografia mette in pagina lo stato di ALLORA. Da li' non si scrive piu' niente (stessa regola del
//      visualizzatore) e SOPRATTUTTO non si salva mai: l'ETag del progetto combacerebbe, e il server accetterebbe una versione vecchia
//      sopra quella vera. Si prova la guardia piu' profonda con la strada che nessun gesto vede: un autosave GIA' armato che scatta
//      mentre si guarda il passato. Tornando all'adesso, lo stato vivo (con le sue modifiche non salvate) e' tutto la'.
// Le fotografie si seminano su disco con la data voluta (nessun orologio da falsare): -3, -2 e -1 giorni.
// OFF di default come gli altri e2e: RUN_E2E=1.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'E2E headless OFF (RUN_E2E=1 per attivarlo; richiede Chrome di sistema)';

let chromium, startServer;
if (RUN) {
  ({ chromium } = require('playwright-core'));
  ({ startServer } = require('./helpers/server.js'));
}
const DAY = 86400e3;
const utc = (ms) => new Date(ms).toISOString().replace('T', ' ').substring(0, 19);

// Il banco, DENTRO la pagina: i tre apparati dell'adesso (con il quarto non salvato) e i tre «com'erano».
const VIVO = () => {
  setLang('it');
  state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
  state.nodes.length = 0; state.links.length = 0; state.ports = {};
  state.nodes.push(
    { id: 'sw1', type: 'switch', x: 120, y: 120, name: 'SW-Adesso', ports: 8, ip: '10.0.0.2' },
    { id: 'pc1', type: 'pc', x: 300, y: 160, name: 'PC-Anna', ports: 1, ip: '10.0.0.50' },
    { id: 'pc2', type: 'pc', x: 440, y: 160, name: 'PC-Bruno', ports: 1, ip: '10.0.0.51' },
  );
  state.links.push({ id: 'l1', src: 'sw1-1', dst: 'pc1-1' }, { id: 'l2', src: 'sw1-2', dst: 'pc2-1' });
  if (typeof _invalidateIdx === 'function') _invalidateIdx();
  renderAll();
};

// Le tre fotografie com'erano: -3 giorni (solo lo switch), -2 (switch + PC-Anna, un cavo), -1 (come adesso, senza PC-Bruno).
function fotografie(base) {
  const sw = { id: 'sw1', type: 'switch', x: 120, y: 120, name: 'SW-Passato', ports: 8, ip: '10.0.0.2' };
  const pc1 = { id: 'pc1', type: 'pc', x: 300, y: 160, name: 'PC-Anna-Passato', ports: 1, ip: '10.0.0.50' };
  const mk = (nodes, links) => Object.assign(JSON.parse(JSON.stringify(base)), { nodes, links, ports: {} });
  return [
    { dt: -3 * DAY, state: mk([sw], []) },
    { dt: -2 * DAY, state: mk([sw, pc1], [{ id: 'l1', src: 'sw1-1', dst: 'pc1-1' }]) },
    { dt: -1 * DAY, state: mk([sw, pc1], [{ id: 'l1', src: 'sw1-1', dst: 'pc1-1' }]) },
  ];
}

async function avvia(opts) {
  const o = opts || {};
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  // `E2E_FONT=Verdana`: il carattere dell'interfaccia al posto di `system-ui`. Sul runner Linux della CI `system-ui` è DejaVu Sans,
  // più largo di Segoe UI: un testo che a Windows ci sta può toccare il vicino. Verdana ha misure vicine a DejaVu e c'è su Windows.
  if (process.env.E2E_FONT) await ctx.addInitScript((f) => { document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = ':root{--font-ui:' + f + ' !important}'; document.head.appendChild(s); }); }, JSON.stringify(process.env.E2E_FONT) + ', sans-serif');
  const page = await ctx.newPage();
  await page.addInitScript(() => localStorage.setItem('infranet.palette.strip.v1', '0'));   // si prova con la libreria intera
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
  if (o.viewer) {
    await page.route('**/api/auth/me', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, user: { id: 2, username: 'lettore', role: 'viewer' }, version: 'test' }) }));
  }
  await page.goto(srv.baseURL, { waitUntil: 'load' });
  await page.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && window._currentUser && window._currentUser.role; } catch (e) { return false; } }, null, { timeout: 15000 });
  // Il progetto di partenza lo crea la PAGINA, un attimo dopo l'accesso: leggere l'elenco subito poteva trovarlo vuoto e
  // seminare lo storico di nessuno (la barra restava senza punti, una volta ogni tanto). Si prende l'id che la pagina usa.
  // Un visualizzatore non crea il progetto di partenza.
  let pid = null;
  if (!o.viewer) {
    await page.waitForFunction(() => { try { return !!currentProjectId; } catch (e) { return false; } }, null, { timeout: 15000 });
    pid = await page.evaluate(() => currentProjectId);
  }
  if (o.seme) {
    // si prende dalla pagina lo stato di partenza, si semina lo STORICO su disco con le date volute, si ricarica
    const base = JSON.parse(await page.evaluate(() => JSON.stringify(_buildDefaultState())));
    const { createFsHistoryStore } = require('../../server/history-store-fs.js');
    const store = createFsHistoryStore({ baseDir: path.join(srv.projectsDir, 'history') });
    const now = Date.now();
    (o.fotografie || fotografie)(base).forEach((f) => store.putSnapshot(pid, { at: utc(now + f.dt), by: 'admin', reason: 'save' }, f.state));
    if (typeof o.dopoSeme === 'function') o.dopoSeme(store, pid, base, now);
    await page.reload({ waitUntil: 'load' });
    await page.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && window._currentUser && window._currentUser.role; } catch (e) { return false; } }, null, { timeout: 15000 });
  }
  await page.waitForFunction(() => document.querySelectorAll('[data-pid]').length > 3, null, { timeout: 15000 }).catch(() => {});
  return { srv, browser, ctx, page, errs, pid };
}
async function chiudi(c) { try { await c.browser.close(); } catch (_) { /* gia' chiuso */ } try { await c.srv.close(); } catch (_) { /* gia' chiuso */ } }

// Il centro di un elemento. Un nodo RICREATO a meta' lettura non ha riquadro (il render ridisegna il DOM): si riprova finche' ne ha uno stabile.
const centro = async (page, sel) => {
  let b = null;
  for (let k = 0; k < 15 && !b; k++) {
    await page.waitForSelector(sel, { state: 'visible', timeout: 1500 }).catch(() => {});
    const el = await page.$(sel);
    b = el ? await el.boundingBox().catch(() => null) : null;
    if (!b) await page.waitForTimeout(120);
  }
  assert.ok(b, 'senza riquadro (non visibile?): ' + sel);
  return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
};
const etag = async (c) => (await fetch(c.srv.baseURL + '/api/projects/' + c.pid)).headers.get('ETag');
const stato = (page) => page.evaluate(() => JSON.stringify({ nodes: state.nodes.map((n) => [n.id, n.name, n.x, n.y]), links: state.links.length, dirty: !!window._isDirty }));
const apriBarra = async (page) => {
  await page.click('#tm-div [data-tm="toggle"]');
  await page.waitForSelector('#time-machine:not([hidden]) #tm-axis [data-g]', { timeout: 8000 });
};
const marcatori = (page) => page.locator('#tm-axis .tm-mk');
const inPasto = (page) => page.waitForFunction(() => !!window._timeTravel, null, { timeout: 8000 });
const scala = (page) => page.evaluate(() => document.getElementById('tm-scale').textContent);
const ticks = (page) => page.evaluate(() => Array.from(document.querySelectorAll('#tm-axis .tm-tick')).map((e) => e.textContent).join('|'));

test('E2E Time Machine: la barra — chiusa, si apre, mostra la storia, la rotella cambia la finestra, si scorre, si ricorda', { skip: SKIP }, async () => {
  const c = await avvia({ seme: true });
  const { page } = c;
  try {
    // ── 1 · all'inizio la barra e' CHIUSA: c'e' la linguetta e la pianta ha tutta la sua altezza ──────────────────
    // Si misura la MAPPA (la barra le toglie altezza) e, a parte, il rack e la palette: devono restare a tutta altezza, sempre.
    const misure = () => page.evaluate(() => { const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right), t: Math.round(b.top), b: Math.round(b.bottom), h: Math.round(b.height) }; }; return { mappa: r('floorplan'), rack: r('rack-view'), palette: r('sidebar-left'), barra: document.getElementById('time-machine').hidden ? null : r('time-machine') }; });
    const m0 = await misure();
    const alto0 = m0.mappa.h;
    assert.ok(await page.isVisible('#tm-div .tm-toggle'), 'la linguetta c\'e\'');
    assert.match(await page.innerText('#tm-div .tm-toggle'), /Time Machine/, 'la linguetta dice «Time Machine» (in italiano come in inglese)');
    assert.ok(await page.evaluate(() => document.getElementById('time-machine').hidden), 'la barra e\' chiusa');

    // ── 2 · si apre: tre fotografie, l'orologio, ADESSO acceso; la pianta cede ~200 px ───────────────────────────
    await apriBarra(page);
    assert.strictEqual(await marcatori(page).count(), 3, 'tre fotografie, tre punti (separati: sono a un giorno l\'una dall\'altra)');
    assert.ok(await page.evaluate(() => document.getElementById('tm-now').classList.contains('on')), 'ADESSO e\' acceso: si guarda il presente');
    assert.match(await page.innerText('#tm-clock'), /\d\d:\d\d:\d\d/, 'l\'orologio dice l\'ora, con i secondi');
    // a 1500 px la colonna e' stretta: il titolo e' la sola icona (testo nascosto dal CSS), il nome sta nel tooltip e nel DOM
    assert.match(await page.getAttribute('.tm-head .tm-title', 'title'), /Time Machine/);
    assert.match(await page.textContent('.tm-head .tm-title'), /Time Machine/);
    const m1 = await misure();
    const alto1 = m1.mappa.h;
    assert.ok(alto0 - alto1 > 150 && alto0 - alto1 < 260, 'la barra prende ~200 px alla MAPPA (' + (alto0 - alto1) + ')');
    assert.deepStrictEqual(m1.rack, m0.rack, '⚠️ il RACK resta uguale, a tutta altezza: la barra non gli toglie niente (' + JSON.stringify(m0.rack) + ' → ' + JSON.stringify(m1.rack) + ')');
    assert.deepStrictEqual(m1.palette, m0.palette, 'e la palette a sinistra pure');
    assert.ok(m1.barra && m1.barra.l === m1.mappa.l && m1.barra.r === m1.mappa.r, 'la barra è ALLINEATA alla mappa, bordo a bordo (' + JSON.stringify(m1.barra) + ' / ' + JSON.stringify(m1.mappa) + ')');
    assert.ok(m1.barra.t >= m1.mappa.b - 1 && m1.barra.b <= m1.rack.b + 1, 'e sta sotto la mappa, dentro la stessa altezza del rack');
    assert.ok(await page.evaluate(() => !!document.querySelector('#tm-axis .tm-curve path.n')), 'la curva dei nodi c\'e\'');
    // i numeri della curva sono quelli delle fotografie (1, 2, 2 nodi): l'ultimo valore a destra
    assert.strictEqual(await page.evaluate(() => document.querySelector('#tm-axis .tm-end.n').textContent), '2');

    // ── 3 · la ROTELLA cambia la finestra: avanti = piu' dettaglio, indietro = piu' tempo ─────────────────────────
    const s0 = await scala(page);
    const ax = await page.locator('#tm-axis').boundingBox();
    await page.mouse.move(ax.x + ax.width * 0.4, ax.y + 50);
    await page.mouse.wheel(0, -120);
    await page.waitForFunction((v) => document.getElementById('tm-scale').textContent !== v, s0, { timeout: 3000 });
    const s1 = await scala(page);
    assert.notStrictEqual(s1, s0, 'la rotella in avanti restringe la finestra: ' + s0 + ' → ' + s1);
    await page.waitForTimeout(160);
    await page.mouse.wheel(0, 120);
    await page.waitForFunction((v) => document.getElementById('tm-scale').textContent === v, s0, { timeout: 3000 });
    assert.strictEqual(await scala(page), s0, 'e all\'indietro torna com\'era');
    // fino in fondo: una finestra da 15 minuti c'e'
    await page.focus('#tm-axis');
    for (let i = 0; i < 14; i++) await page.keyboard.press('+');
    assert.match(await scala(page), /15 min/, 'si arriva a 15 minuti: il dettaglio c\'e\'');
    assert.ok(await page.evaluate(() => document.querySelector('#time-machine [data-tm="in"]').disabled), 'e il bottone «+» si spegne in fondo');
    for (let i = 0; i < 14; i++) await page.keyboard.press('-');
    assert.match(await scala(page), /anno/, 'e all\'altro capo: un anno');
    assert.ok(await page.evaluate(() => document.querySelector('#time-machine [data-tm="out"]').disabled), 'e il bottone «−» si spegne');

    // ── 4 · si scorre: Maiusc + rotella e trascinamento spostano la finestra (le tacche cambiano) ──────────────────
    // La storia e' di 3 giorni: per poter scorrere la finestra dev'essere piu' stretta, un giorno.
    for (let i = 0; i < 7; i++) await page.keyboard.press('+');
    assert.match(await scala(page), /1 giorno/);
    const t0 = await ticks(page);
    await page.mouse.move(ax.x + ax.width * 0.5, ax.y + 60);
    await page.keyboard.down('Shift'); await page.mouse.wheel(0, -300); await page.keyboard.up('Shift');
    await page.waitForFunction((v) => Array.from(document.querySelectorAll('#tm-axis .tm-tick')).map((e) => e.textContent).join('|') !== v, t0, { timeout: 3000 });
    const t1 = await ticks(page);
    assert.notStrictEqual(t1, t0, 'Maiusc + rotella fa scorrere il tempo');
    await page.mouse.move(ax.x + 300, ax.y + 100); await page.mouse.down(); await page.mouse.move(ax.x + 450, ax.y + 100, { steps: 5 }); await page.mouse.up();
    await page.waitForTimeout(100);
    assert.notStrictEqual(await ticks(page), t1, 'trascinare con il mouse sposta la finestra');
    assert.strictEqual(await page.evaluate(() => !document.querySelector('#tm-axis .tm-nowline')), true, 'scorrendo nel passato la riga di «adesso» esce dalla finestra');
    await page.focus('#tm-axis'); await page.keyboard.press('End');
    await page.waitForFunction(() => !!document.querySelector('#tm-axis .tm-nowline'), null, { timeout: 3000 });
    assert.ok(true, 'Fine riporta su «adesso»: la riga torna in vista');
    assert.strictEqual(await page.evaluate(() => !!window._timeTravel), false, 'tutto questo non ha mosso il progetto nel passato');

    // ── 5 · la scelta di tenerla aperta si ricorda; chiudere restituisce la pianta ────────────────────────────────
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#time-machine:not([hidden])', { timeout: 8000 });
    await page.click('#tm-div [data-tm="toggle"]');
    assert.ok(await page.evaluate(() => document.getElementById('time-machine').hidden), 'chiusa col bottone');
    const alto2 = (await misure()).mappa.h;
    assert.ok(Math.abs(alto2 - alto0) < 3, 'la mappa ha di nuovo tutta la sua altezza (' + alto0 + ' / ' + alto2 + ')');
    assert.deepStrictEqual(c.errs, [], 'nessun errore nella pagina: ' + c.errs.join(' | '));
  } finally { await chiudi(c); }
});

// Le misure della barra, lette dal DOM: i testi (nomi delle corsie, date, valori a destra, «adesso») e i segni (rombi, numeri, barre
// delle modifiche e delle Verifiche) NON devono toccarsi, e ogni corsia sta nella sua fascia. Un testo si misura sul testo vero
// (un Range), non sul suo riquadro: il riquadro di un nome di corsia e' largo come la colonna.
const SOVRAPPOSIZIONI = () => {
  const tight = (el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); };
  const box = (el) => el.getBoundingClientRect();
  const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
  const nome = (el) => String(el.className && el.className.baseVal === undefined ? el.className : 'svg') + '«' + (el.textContent || '').trim().slice(0, 12) + '»';
  const testi = Array.from(document.querySelectorAll('#tm-lanes .tm-lane, #tm-axis .tm-tick, #tm-axis .tm-end, #tm-axis .tm-nowlbl')).map((el) => ({ el, r: tight(el) })).filter((x) => x.r.width > 0);
  const segni = Array.from(document.querySelectorAll('#tm-axis .tm-mk i, #tm-axis .tm-grp, #tm-axis .tm-chg, #tm-axis .tm-ver')).map((el) => ({ el, r: box(el) })).filter((x) => x.r.width > 0);
  const toccano = [];
  testi.forEach((a, i) => {
    for (let j = i + 1; j < testi.length; j++) if (hit(a.r, testi[j].r)) toccano.push('testo/testo ' + nome(a.el) + ' × ' + nome(testi[j].el));
    segni.forEach((m) => { if (hit(a.r, m.r)) toccano.push('testo/segno ' + nome(a.el) + ' × ' + nome(m.el)); });
  });
  const ax = box(document.getElementById('tm-axis')), col = box(document.getElementById('tm-lanes'));
  const fascia = (sel) => { const e = document.querySelector(sel); if (!e) return null; const r = box(e); return [Math.round(r.top - ax.top), Math.round(r.bottom - ax.top)]; };
  const dateTop = Math.min.apply(null, Array.from(document.querySelectorAll('#tm-axis .tm-tick')).map((e) => tight(e).top)) - ax.top;
  return {
    toccano,
    colonnaFuori: col.right <= ax.left + 0.5,
    nodi: fascia('#tm-axis svg:has(path.n)'),
    cavi: fascia('#tm-axis svg:has(path.c)'),
    linee: Array.from(document.querySelectorAll('#tm-axis .tm-hsep')).map((e) => Math.round(box(e).top - ax.top)),
    lineeColonna: Array.from(document.querySelectorAll('#tm-lanes .tm-hsep')).map((e) => Math.round(box(e).top - ax.top)),
    nomi: Array.from(document.querySelectorAll('#tm-lanes .tm-lane')).map((e) => [e.textContent, e.scrollWidth <= e.clientWidth, Math.round(box(e).top - ax.top), Math.round(box(e).bottom - ax.top)]),
    fondoSegni: segni.length ? Math.max.apply(null, segni.map((m) => m.r.bottom)) - ax.top : 0,
    dateTop,
    segni: segni.length,
  };
};

test('E2E Time Machine: nodi e cavi in due corsie divise da linee sottili, e nessun testo ne\' segno si sovrappone (due larghezze, due lingue, piu\' scale)', { skip: SKIP }, async () => {
  const c = await avvia({ seme: true });
  const { page } = c;
  try {
    // Dati veri in ogni corsia: due Verifiche (una con disallineamenti, che e' la barra alta), voci del giornale di tutte le categorie.
    const { createFsHistoryStore } = require('../../server/history-store-fs.js');
    const store = createFsHistoryStore({ baseDir: path.join(c.srv.projectsDir, 'history') });
    const ora = Date.now();
    store.appendTimeline(c.pid, { at: utc(ora - 2 * DAY), totals: { nodes: 2, cables: 1 }, counts: { stateDrift: 2 } });
    store.appendTimeline(c.pid, { at: utc(ora - 1.2 * DAY), totals: { nodes: 2, cables: 1 }, counts: {} });
    // Il progetto si carica DOPO che la pagina e' pronta: si semina il giornale solo a progetto caricato, o il caricamento lo sostituisce.
    const caricato = () => page.waitForFunction(() => { try { return !!currentProjectId && document.querySelectorAll('[data-pid]').length > 3; } catch (e) { return false; } }, null, { timeout: 15000 });
    await page.reload({ waitUntil: 'load' });
    await caricato();
    const semina = () => page.evaluate(([a, b, d, e]) => { state.auditLog = [{ ts: a, action: 'device-add' }, { ts: b, action: 'device-remove' }, { ts: d, action: 'device-edit' }, { ts: e, action: 'restore' }]; }, [utc(ora - 2.5 * DAY), utc(ora - 1.5 * DAY), utc(ora - 0.9 * DAY), utc(ora - 0.4 * DAY)]);
    await semina();
    await apriBarra(page);

    const controlla = async (quando) => {
      await page.waitForTimeout(250);
      const m = await page.evaluate(SOVRAPPOSIZIONI);
      assert.deepStrictEqual(m.toccano, [], quando + ': nessun testo tocca un altro testo o un segno');
      assert.ok(m.colonnaFuori, quando + ': i nomi delle corsie stanno FUORI dall\'asse (niente scorre sotto una scritta)');
      assert.strictEqual(m.linee.length, 4, quando + ': quattro linee sottili fra cinque corsie');
      assert.deepStrictEqual(m.lineeColonna, m.linee, quando + ': le stesse linee, alla stessa altezza, nella colonna dei nomi');
      assert.strictEqual(m.nomi.length, 5);
      m.nomi.forEach(([nome, intero, su, giu], i) => {
        assert.ok(intero, quando + ': il nome «' + nome + '» ci sta intero, senza puntini');
        const sopra = i === 0 ? -1 : m.linee[i - 1], sotto = i === 4 ? 1e9 : m.linee[i];
        assert.ok(su > sopra && giu <= sotto + 1, quando + ': «' + nome + '» sta fra le sue due linee (' + su + '–' + giu + ' fra ' + sopra + ' e ' + sotto + ')');
      });
      assert.ok(m.nodi && m.cavi, quando + ': ci sono le due linee a gradino');
      assert.ok(m.nodi[1] <= m.linee[0] && m.cavi[0] > m.linee[0] && m.cavi[1] <= m.linee[1], quando + ': nodi e cavi stanno in due corsie diverse, divise da una linea (' + JSON.stringify(m.nodi) + ' / ' + JSON.stringify(m.cavi) + ' / ' + m.linee + ')');
      assert.ok(m.fondoSegni < m.dateTop - 2, quando + ': nessun segno scende sulla riga delle date (' + m.fondoSegni + ' / ' + m.dateTop + ')');
      return m;
    };

    // ── 1500 px: tutte le scale, dalla piu' larga alla piu' stretta ──
    const prima = await controlla('1500 px, 6 settimane');
    assert.ok(prima.segni >= 7, 'in finestra ci sono i segni di tutte le corsie: 3 fotografie, barre di modifiche e di Verifiche (' + prima.segni + ')');
    await page.focus('#tm-axis');
    for (let i = 0; i < 6; i++) { await page.keyboard.press('+'); await controlla('1500 px, ' + await scala(page)); }
    for (let i = 0; i < 14; i++) await page.keyboard.press('-');
    await controlla('1500 px, ' + await scala(page));
    // ── in inglese i nomi sono piu' lunghi («Verifications»): ci stanno lo stesso ──
    await page.evaluate(() => { setLang('en'); });
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('#time-machine:not([hidden]) #tm-axis [data-g]', { timeout: 8000 });
    await caricato();
    await semina();
    // ── 1366 × 720: un portatile. La barra e' larga quanto la MAPPA (rack e palette aperti): qui l'asse e' stretto, ma c'e' ──
    await page.setViewportSize({ width: 1366, height: 720 });
    await page.waitForTimeout(300);
    const en = await controlla('1366 px, inglese');
    assert.ok(en.nomi.map((n) => n[0]).join('|').includes('Verifications'), 'la lingua e\' cambiata davvero (inglese)');
    // ── rack allargato a mano (il divisore lo porta fino al 65%): la colonna della mappa e' troppo stretta per l'asse → la barra si
    //    NASCONDE (niente barra vuota) e la pagina non si rompe. Con le proporzioni normali la colonna e' ~47% della finestra. ──
    await page.evaluate(() => { const rv = document.getElementById('rack-view'); rv.style.width = '700px'; rv.style.minWidth = '700px'; });
    await page.waitForTimeout(500);
    assert.ok(await page.evaluate(() => getComputedStyle(document.getElementById('time-machine')).display === 'none' && document.getElementById('floor-col').hasAttribute('data-tm-narrow')), 'con la mappa troppo stretta la barra si nasconde');
    assert.ok(await page.evaluate(() => { const m = document.getElementById('floorplan').getBoundingClientRect(), r = document.getElementById('rack-view').getBoundingClientRect(); return m.bottom <= r.bottom + 1 && m.height > 400; }), 'e la mappa riprende tutta la sua altezza');
    assert.deepStrictEqual(c.errs, [], 'nessun errore nella pagina: ' + c.errs.join(' | '));
  } finally { await chiudi(c); }
});

test('E2E Time Machine: il passato — si vede, e di sola lettura, NON si salva mai, e si torna all\'adesso con il lavoro non salvato intatto', { skip: SKIP }, async () => {
  const c = await avvia({ seme: true });
  const { page } = c;
  try {
    await page.evaluate(VIVO);
    // Una modifica non salvata, con la sua storia (Annulla ha qualcosa da annullare): e' lo stato VIVO che deve sopravvivere al viaggio.
    // Due modifiche e un Annulla: lo stato vivo e' quello della prima (il nome NON salvato), e Ripeti ha un passo da rifare (la seconda).
    // Cosi' nel passato sia Annulla sia Ripeti avrebbero qualcosa da fare: se partissero, il documento in pagina cambierebbe.
    await page.evaluate(() => {
      const pc = () => state.nodes.find((n) => n.id === 'pc1');
      pushHistory(); pc().name = 'PC-Anna-NONSALVATO'; markDirty();
      pushHistory(); pc().x += 40; markDirty();
    });
    await page.keyboard.press('Control+z');
    assert.ok(await page.evaluate(() => state.nodes.find((n) => n.id === 'pc1').x === 300 && !document.getElementById('btn-redo').disabled), 'controprova: da vivo Ctrl+Z annulla (x torna a 300) e Ripeti ha il suo passo');
    const vivo = await stato(page);
    assert.ok(JSON.parse(vivo).dirty, 'lo stato vivo e\' sporco');
    const e0 = await etag(c);
    await apriBarra(page);
    // L'autosave GIA' ARMATO: scatta durante il viaggio. E' la strada che nessun gesto vede, quindi quella che la guardia in fondo a
    // saveProject deve fermare da sola (Ctrl+S e i bottoni sono gia' fermati prima). Si arma ORA, un attimo prima del clic.
    await page.evaluate(() => { state.autoPoll = Object.assign(state.autoPoll || {}, { autosave: true, autosaveDebounceMs: 2500 }); markDirty(); });

    // ── 1 · il clic su una fotografia mette in pagina il passato ───────────────────────────────────────────────
    await marcatori(page).nth(1).click();               // -2 giorni: lo switch e PC-Anna
    await inPasto(page);
    await page.waitForFunction(() => state.nodes.length === 2, null, { timeout: 8000 });
    assert.deepStrictEqual(await page.evaluate(() => state.nodes.map((n) => n.name).sort()), ['PC-Anna-Passato', 'SW-Passato'], 'in pagina c\'e\' lo stato di ALLORA');
    assert.ok(await page.evaluate(() => document.body.classList.contains('time-travel')), 'la pagina lo dice (classe sul body)');
    const banner = await page.innerText('#tt-banner');
    assert.match(banner, /sola lettura/i, 'il cartello dice «sola lettura»');
    const riassunto = (await page.getAttribute('#tt-list', 'title'));
    assert.match(riassunto, /1 device aggiunto \(PC-Bruno\).*1 cavo aggiunto/, 'e il pulsante Elenco dice COSA e\' cambiato da allora, coi nomi: ' + riassunto);
    // La striscia sta in FONDO alla pagina, sotto la barra e FUORI dalla pianta: il filtro VLAN (in alto a destra, sopra la pianta, largo
    // quanto le sue pillole) copriva il cartello che stava li', e con lui «Torna ad adesso». Qui il filtro e' carico di pillole.
    const coperture = await page.evaluate(() => {
      const leg = document.getElementById('topo-legend');
      leg.className = 'visible';
      leg.innerHTML = Array.from({ length: 14 }, (_, i) => '<span class="topo-leg-vlan" style="padding:3px 14px">VLAN ' + (i + 1) + '</span>').join('');
      const box = (e) => e.getBoundingClientRect();
      const b = document.getElementById('tt-banner'), fp = document.getElementById('floorplan'), bar = document.getElementById('map-view-bar'), tm = document.getElementById('time-machine');
      const hit = (x, y) => box(x).left < box(y).right && box(y).left < box(x).right && box(x).top < box(y).bottom && box(y).top < box(x).bottom;
      const sopra = (btn) => { const r = box(btn), el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!el && (el === btn || btn.contains(el)); };
      return {
        dentro: fp.contains(b), dopoBarra: b.previousElementSibling === tm, sotto: box(b).top >= box(tm).bottom - 1, fondo: Math.round(box(b).bottom) <= innerHeight,
        allineata: Math.round(box(b).left) === Math.round(box(fp).left) && Math.round(box(b).right) === Math.round(box(fp).right), rackIntero: Math.round(box(document.getElementById('rack-view')).bottom) >= Math.round(box(b).bottom),
        tocca: hit(b, fp) || hit(b, bar), barraLarga: Math.round(box(bar).width),
        back: sopra(document.getElementById('tt-back')), restore: sopra(document.getElementById('tt-restore')),
      };
    });
    assert.strictEqual(coperture.dentro, false, 'la striscia NON sta dentro la planimetria');
    assert.ok(coperture.dopoBarra && coperture.sotto && coperture.fondo, 'sta subito sotto la barra Time Machine, in fondo alla pagina: ' + JSON.stringify(coperture));
    assert.ok(coperture.allineata && coperture.rackIntero, 'ed è allineata alla mappa: il rack a destra le sta accanto, a tutta altezza (' + JSON.stringify(coperture) + ')');
    assert.strictEqual(coperture.tocca, false, 'non tocca la pianta ne\' il filtro VLAN (largo ' + coperture.barraLarga + ' px)');
    assert.ok(coperture.back && coperture.restore, '«Torna ad adesso» e «Ripristina» sono in cima a tutto: nessuno li copre');
    await page.evaluate(() => { const leg = document.getElementById('topo-legend'); leg.className = ''; leg.innerHTML = ''; });
    // La striscia e' la riga di stato della barra: si apre e si chiude CON lei (chiusa la linguetta, resta il segno «Passato» in alto).
    // E non e' alta: la mappa non perde piu' di una riga o due.
    const altezzaStriscia = await page.evaluate(() => Math.round(document.getElementById('tt-banner').getBoundingClientRect().height));
    assert.ok(altezzaStriscia <= 70, 'la striscia e\' compatta (' + altezzaStriscia + ' px)');
    await page.click('#tm-div [data-tm="toggle"]');
    assert.ok(await page.evaluate(() => getComputedStyle(document.getElementById('tt-banner')).display === 'none'), 'chiusa la barra, la striscia si chiude con lei');
    assert.ok(await page.evaluate(() => !!window._timeTravel && !!document.querySelector('.msb-past')), 'si guarda ancora il passato, e il segno «Passato» della sotto-header resta (riporta al live)');
    await page.click('#tm-div [data-tm="toggle"]');
    await page.waitForSelector('#tt-banner', { state: 'visible', timeout: 3000 });
    assert.ok(await page.evaluate(() => { const b = document.getElementById('tt-back').getBoundingClientRect(); return b.width > 0 && getComputedStyle(document.getElementById('tt-banner')).display !== 'none'; }), 'riaperta la barra, la striscia torna con i suoi pulsanti');
    assert.ok(await page.evaluate(() => !document.getElementById('tm-now').classList.contains('on')), 'ADESSO si spegne');
    assert.ok(await page.evaluate(() => !!document.querySelector('.msb-past')), 'e la sotto-header porta il segno «Passato»');
    assert.ok(await page.evaluate(() => document.getElementById('btn-save').classList.contains('past-off')), '«Salva» e\' spento');
    assert.ok(await page.evaluate(() => document.querySelector('.equip-item').getAttribute('draggable') === 'false'), 'la libreria non si afferra');

    // ── 2 · il passato NON si modifica: ogni gesto, due volte? no — qui solo nel passato (l'amministratore lo prova il test del viso) ──
    const passato = await stato(page);
    await page.evaluate(() => { selType = 'node'; selId = 'pc1'; renderProps(); });
    await page.keyboard.press('Delete');
    // Annulla e Ripeti, UNO ALLA VOLTA e col controllo dopo ciascuno: premuti in coppia si rimettono a posto da soli (Annulla porta
    // via il passato, Ripeti lo riporta) e nessun controllo finale se ne accorgerebbe — cosi' la guardia tolta non faceva fallire il test.
    await page.keyboard.press('Control+y');             // Ripeti ha un passo da rifare (v. sopra): nel passato non parte
    assert.strictEqual(await stato(page), passato, 'Ripeti (Ctrl+Y) nel passato non muove niente');
    await page.keyboard.press('Control+z');             // e l'Annulla vivo cambierebbe il documento: nel passato non parte
    assert.strictEqual(await stato(page), passato, 'Annulla (Ctrl+Z) nel passato non muove niente, da solo');
    const tile = await centro(page, '.floor-node[data-id="pc1"]');
    await page.mouse.move(tile.x, tile.y); await page.mouse.down(); await page.mouse.move(tile.x + 90, tile.y + 40, { steps: 6 }); await page.mouse.up();
    // un campo del pannello: si prova a scrivere
    await page.click('#tab-props').catch(() => {});
    const campo = page.locator('#props-panel input[type="text"]').first();
    if (await campo.count()) { await campo.click({ force: true }).catch(() => {}); await page.keyboard.type('ZZZ'); }
    await page.click('#btn-save', { force: true }).catch(() => {});
    await page.keyboard.press('Control+s');
    // Un comando che SCRIVE e che nessuna guardia interna ferma (aprirebbe «Rinomina progetto»): lo ferma solo la delegazione.
    await page.evaluate(() => document.querySelector('[data-act="project-rename"]').click());
    await page.waitForTimeout(250);
    assert.ok(!(await page.isVisible('#modal-ok')), 'un comando che scrive (Rinomina progetto) non parte nel passato: lo ferma la guardia della delegazione');
    await page.waitForTimeout(3300);                    // il tempo dell'autosave armato (2,5 s) e un po' di piu'
    assert.strictEqual(await stato(page), passato, 'Canc, Annulla, Ripeti, il trascinamento, la scrittura nel pannello e Salva: lo stato del passato non si muove');
    assert.strictEqual(await etag(c), e0, '⚠️ IL PROGETTO SUL SERVER NON E\' STATO TOCCATO: ne\' da Ctrl+S, ne\' dal bottone, ne\' dall\'autosave gia\' armato');
    assert.ok(await page.evaluate(() => { const i = document.querySelector('#props-panel input[type="text"]'); return !i || i.readOnly; }), 'i campi del pannello sono in sola lettura');

    // ── 3 · scorrere fra i punti: da una fotografia all'altra, senza passare dall'adesso ─────────────────────────
    await marcatori(page).nth(0).click();               // -3 giorni: solo lo switch
    await page.waitForFunction(() => state.nodes.length === 1, null, { timeout: 8000 });
    assert.deepStrictEqual(await page.evaluate(() => state.nodes.map((n) => n.id)), ['sw1']);
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('#tt-banner').length), 1, 'un cartello solo');

    // ── 4 · ADESSO riporta il vivo: ogni cosa com'era, compresa la modifica NON salvata ────────────────────────
    await page.click('#tm-now');
    await page.waitForFunction(() => !window._timeTravel, null, { timeout: 8000 });
    assert.strictEqual(await stato(page), vivo, 'lo stato vivo e\' tornato com\'era (anche PC-Anna-NONSALVATO, anche «sporco»)');
    assert.ok(await page.evaluate(() => !document.body.classList.contains('time-travel') && !document.getElementById('tt-banner') && document.querySelectorAll('.past-off, [data-past-lock]').length === 0), 'blocco, cartello e fantasmi spariti');
    assert.ok(await page.evaluate(() => document.querySelector('.equip-item').getAttribute('draggable') === 'true'), 'la libreria si afferra di nuovo');
    assert.ok(await page.evaluate(() => document.getElementById('tm-now').classList.contains('on')), 'ADESSO e\' di nuovo acceso');
    // (controprova: all'adesso lo stesso comando riparte)
    await page.evaluate(() => document.querySelector('[data-act="project-rename"]').click());
    await page.waitForSelector('#modal-ok', { state: 'visible', timeout: 3000 });
    await page.click('#modal-cancel');
    // …e l'autosave che era stato fermato si riarma: il lavoro non salvato si salva da solo, col suo stato VIVO
    // (si interroga il server da QUI, non dalla pagina: un predicato asincrono in waitForFunction non e' una prova)
    let salvato = null;
    for (let i = 0; i < 50 && !salvato; i++) {
      await page.waitForTimeout(200);
      if ((await etag(c)) !== e0) salvato = await (await fetch(c.srv.baseURL + '/api/projects/' + c.pid)).json();
    }
    assert.ok(salvato, 'tornati all\'adesso, l\'autosave fermato dalla guardia si RIARMA e salva');
    assert.ok(salvato.state.nodes.some((n) => n.name === 'PC-Anna-NONSALVATO') && salvato.state.nodes.length === 3, 'e salva lo stato VIVO (3 nodi, con la modifica), non quello del passato');
    // Annulla torna a funzionare (la sua storia non e' stata toccata dal viaggio)
    assert.ok(await page.evaluate(() => !document.getElementById('btn-undo').disabled), 'Annulla ha ancora la sua storia');
    assert.ok(await page.evaluate(() => !document.getElementById('btn-redo').disabled), '…e Ripeti il suo passo da rifare: il viaggio non ha toccato la storia');
    assert.deepStrictEqual(c.errs, [], 'nessun errore nella pagina: ' + c.errs.join(' | '));
  } finally { await chiudi(c); }
});

test('E2E Time Machine: la topologia dei cavi si VEDE nel passato (cablaggio di allora), non si aggiorna dalla rete, e al ritorno al live resta com\'era', { skip: SKIP }, async () => {
  const c = await avvia({ seme: true });
  const { page } = c;
  try {
    await page.evaluate(VIVO);
    await apriBarra(page);
    const vista = () => page.evaluate(() => ({ topo: document.body.classList.contains('view-topology'), legenda: document.getElementById('topo-legend').classList.contains('visible'), cavi: state.links.length }));
    // ── nel passato: il tasto Topologia e' vivo, e mostra i cavi di ALLORA (1), non quelli di adesso (2) ──
    await marcatori(page).nth(1).click();               // -2 giorni: switch + PC-Anna, un cavo
    await inPasto(page);
    await page.waitForFunction(() => state.nodes.length === 2, null, { timeout: 8000 });
    assert.ok(await page.evaluate(() => { const b = document.getElementById('btn-topology'); return !b.classList.contains('past-off') && !b.disabled; }), 'il tasto Topologia non e\' spento nel passato');
    await page.click('#btn-topology');
    await page.waitForFunction(() => document.body.classList.contains('view-topology'), null, { timeout: 5000 });
    const inPassato = await vista();
    assert.ok(inPassato.topo && inPassato.legenda, 'la vista topologia e\' accesa nel passato (e la sua legenda)');
    assert.strictEqual(inPassato.cavi, 1, 'e disegna i cavi di ALLORA (1), non quelli di adesso (2)');
    // ── il suo AGGIORNAMENTO (tasto destro) interroga la rete di adesso: non parte ──
    await page.evaluate(() => { window.__sync = 0; window.pollAllSNMP = () => { window.__sync++; return Promise.resolve(); }; });
    await page.evaluate(() => document.getElementById('btn-topology').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
    await page.waitForTimeout(400);
    assert.strictEqual(await page.evaluate(() => window.__sync), 0, 'il tasto destro NON legge la rete (pollAllSNMP non e\' partito)');
    assert.ok((await vista()).topo, 'e la vista resta com\'era');
    // ── al ritorno al live: la topologia accesa nel passato non resta, e lo stato vivo e' intatto ──
    await page.click('#tm-now');
    await page.waitForFunction(() => !window._timeTravel, null, { timeout: 8000 });
    const dopo = await vista();
    assert.ok(!dopo.topo, 'tornati al live la topologia (accesa nel passato) e\' spenta, come prima del viaggio: ' + JSON.stringify(dopo));
    assert.strictEqual(dopo.cavi, 2, 'e i cavi sono quelli di adesso');
    // ── se la topologia era accesa PRIMA del viaggio, ritorna accesa ──
    await page.click('#btn-topology');
    await page.waitForFunction(() => document.body.classList.contains('view-topology'), null, { timeout: 5000 });
    await marcatori(page).nth(1).click();
    await inPasto(page);
    await page.waitForFunction(() => state.nodes.length === 2, null, { timeout: 8000 });
    assert.ok(!(await vista()).topo, 'nel passato si parte dalla mappa (la topologia viva e\' custodita, non si mischia)');
    await page.click('#tm-now');
    await page.waitForFunction(() => !window._timeTravel, null, { timeout: 8000 });
    const ritorno = await vista();
    assert.ok(ritorno.topo, 'tornati al live la topologia era accesa prima, ed e\' di nuovo accesa');
    assert.strictEqual(ritorno.cavi, 2);
    assert.deepStrictEqual(c.errs, [], 'nessun errore nella pagina: ' + c.errs.join(' | '));
  } finally { await chiudi(c); }
});

test('E2E Time Machine: «Solo cambiamenti» — nel passato risalta cio\' che e\' cambiato dopo (modificato, tolto) e si attenua il resto; sulla pianta, sul rack e sui cavi', { skip: SKIP }, async () => {
  const c = await avvia({ seme: true });
  const { page } = c;
  try {
    await page.evaluate(VIVO);
    // Adesso: PC-Anna ha lo STESSO nome di allora (non e' cambiato); lo switch no (modificato: sta nel rack, la striscia lo conta).
    await page.evaluate(() => { state.nodes.find((n) => n.id === 'pc1').name = 'PC-Anna-Passato'; renderAll(); });
    await apriBarra(page);
    const classi = () => page.evaluate(() => {
      const r = {};
      // un apparato sta sulla pianta (.floor-node) o nel rack (.rack-device): si guardano tutti e due i posti
      ['sw1', 'pc1'].forEach((id) => { r[id] = Array.from(document.querySelectorAll('.floor-node[data-id="' + id + '"], .rack-device[data-id="' + id + '"]')).map((e) => e.className).join(' | ') || null; });
      r.dim = document.querySelectorAll('.floor-node.tt-dim').length;
      r.cavo = (() => { const p = document.querySelector('#cable-overlay path.cable[data-link-id="l1"]'); return p ? p.getAttribute('class') : null; })();
      return r;
    });
    await marcatori(page).nth(1).click();               // -2 giorni: switch + PC-Anna + un cavo
    await inPasto(page);
    await page.waitForFunction(() => state.nodes.length === 2, null, { timeout: 8000 });
    // ── spento: niente evidenziato, niente attenuato ──
    assert.ok(await page.evaluate(() => document.getElementById('tt-only').getAttribute('aria-pressed') === 'false'), 'l\'opzione parte spenta');
    let k = await classi();
    assert.ok(!/tt-dim|tt-chg/.test(k.sw1 + k.pc1), 'spenta: nessun apparato attenuato o evidenziato: ' + JSON.stringify(k));
    // ── acceso: PC-Anna (nome cambiato) risalta in ambra, lo switch (uguale) si attenua ──
    await page.click('#tt-only');
    await page.waitForFunction(() => document.body.classList.contains('tt-only'), null, { timeout: 3000 });
    await page.waitForFunction(() => document.querySelectorAll('.tt-dim, .tt-chg-mod, .tt-chg-removed').length > 0, null, { timeout: 4000 });   // il disegno segue (e' differito)
    assert.ok(await page.evaluate(() => document.getElementById('tt-only').getAttribute('aria-pressed') === 'true'), 'ora e\' acceso');
    k = await classi();
    const segni = await page.evaluate(() => window._timeTravel && window._timeTravel.marks);
    assert.match(k.pc1, /tt-dim/, 'PC-Anna è uguale a prima: si attenua — classi ' + JSON.stringify(k) + ' segni ' + JSON.stringify(segni));
    assert.deepStrictEqual(segni.nodes, { sw1: 'mod' }, 'lo switch ha cambiato nome: è l\'unico segnato come modificato dopo');
    assert.ok(await page.evaluate(() => document.querySelectorAll('.rack-device.tt-dim, .rack-device.tt-chg-mod, .rack-device.tt-chg-removed').length === document.querySelectorAll('.rack-device').length), 'anche sul rack: ogni apparato e\' o attenuato o evidenziato');
    assert.match((await page.getAttribute('#tt-list', 'title')), /1 device modificato/, 'e il pulsante Elenco lo dice: ' + (await page.getAttribute('#tt-list', 'title')));
    assert.ok(await page.evaluate(() => !!document.querySelector('#time-machine .tm-legend .mod')), 'la legenda (nell intestazione della finestra Time Machine) ha «modificato dopo»');
    // ── si ricorda: tornati al live e rientrati, resta acceso ──
    await page.click('#tm-now');
    await page.waitForFunction(() => !window._timeTravel, null, { timeout: 8000 });
    assert.ok(await page.evaluate(() => !document.body.classList.contains('tt-only') && document.querySelectorAll('.tt-dim, .tt-chg-mod, .tt-chg-removed').length === 0), 'al live non resta niente di attenuato o evidenziato');
    // ── un apparato e un cavo TOLTI dopo risaltano in rosso ──
    await page.evaluate(() => { state.nodes = state.nodes.filter((n) => n.id !== 'pc1'); state.links = state.links.filter((l) => l.id !== 'l1'); _invalidateIdx(); renderAll(); });
    await marcatori(page).nth(1).click();
    await inPasto(page);
    await page.waitForFunction(() => state.nodes.length === 2, null, { timeout: 8000 });
    assert.ok(await page.evaluate(() => document.getElementById('tt-only').getAttribute('aria-pressed') === 'true'), 'l\'opzione si e\' ricordata');
    k = await classi();
    assert.match(k.pc1, /tt-chg-removed/, 'PC-Anna adesso non c\'è più: risalta in rosso (tolto dopo)');
    assert.ok(await page.evaluate(() => document.querySelectorAll('.floor-node.tt-chg-removed').length === 1), 'e solo lei');
    if (k.cavo) assert.match(k.cavo, /tt-chg-removed/, 'e il suo cavo risalta in rosso');
    // ── spento di nuovo: tutto com\'era ──
    await page.click('#tt-only');
    await page.waitForFunction(() => !document.body.classList.contains('tt-only'), null, { timeout: 3000 });
    await page.waitForFunction(() => document.querySelectorAll('.tt-dim, .tt-chg-mod, .tt-chg-removed').length === 0, null, { timeout: 4000 }).catch(() => {});   // il disegno segue (e' differito)
    assert.ok(await page.evaluate(() => document.querySelectorAll('.tt-dim, .tt-chg-mod, .tt-chg-removed').length === 0), 'spento: niente attenuato, niente evidenziato');
    assert.deepStrictEqual(c.errs, [], 'nessun errore nella pagina: ' + c.errs.join(' | '));
  } finally { await chiudi(c); }
});

test(`E2E Time Machine: il DETTAGLIO dei cambiamenti — elenco, campo per campo, «completato dal Sync», scheda nel pannello, suggerimento, e nessuna credenziale`, { skip: SKIP }, async () => {
  // Una fotografia SUA (-1 giorno): lo switch e PC-Anna come adesso tranne il nome, e PC-Carla (che adesso ha una matricola letta).
  const foto = (base) => {
    const mk = (nodes, links) => Object.assign(JSON.parse(JSON.stringify(base)), { nodes, links, ports: {} });
    return [{ dt: -1 * DAY, state: mk([
      { id: 'sw1', type: 'switch', x: 120, y: 120, name: 'SW-Adesso', ports: 8, ip: '10.0.0.2' },
      { id: 'pc1', type: 'pc', x: 300, y: 160, name: 'PC-Anna-Passato', ports: 1, ip: '10.0.0.50' },
      { id: 'pc3', type: 'pc', x: 560, y: 160, name: 'PC-Carla', ports: 1, ip: '10.0.0.52' },
    ], [{ id: 'l1', src: 'sw1-1', dst: 'pc1-1' }]) }];
  };
  const c = await avvia({ seme: true, fotografie: foto });
  const { page } = c;
  try {
    await page.evaluate(VIVO);
    // Adesso:
    //   · pc1: nome cambiato (modificato) + firmware RIEMPITO da una lettura (campo imparato, col segno);
    //   · sw1: SOLO campi riempiti da una lettura (firmware) + una credenziale SNMP (mai nel dettaglio) → completato dal Sync, e non sta sulla pianta;
    //   · pc3: SOLO una matricola riempita da una lettura → completato dal Sync, e sta sulla pianta (si vede l evidenziazione piana);
    //   · pc2 e il cavo l2: aggiunti dopo; il cavo l1: lunghezza scritta; una VLAN con un nome (parametro del progetto).
    await page.evaluate(() => {
      const sw = state.nodes.find((n) => n.id === 'sw1'); sw.name = 'SW-Adesso'; sw.firmwareVer = '2.0'; sw.copiedFromRead = { firmwareVer: true }; sw.integration = { community: 'SEGRETO-SNMP' };
      const pc = state.nodes.find((n) => n.id === 'pc1'); pc.name = 'PC-Anna'; pc.firmwareVer = '9.1'; pc.copiedFromRead = { firmwareVer: true }; pc.notes = 'Scrivania 4';
      state.nodes.push({ id: 'pc3', type: 'pc', x: 560, y: 160, name: 'PC-Carla', ports: 1, ip: '10.0.0.52', serialNumber: 'S-9', copiedFromRead: { serialNumber: true } });
      state.links.find((l) => l.id === 'l1').length = 5;
      state.ports['pc1-1'] = { desc: 'verso scrivania' };
      state.vlanNames = { 10: 'Uffici' };
      _invalidateIdx(); renderAll();
    });
    await apriBarra(page);
    await marcatori(page).nth(0).click();
    await inPasto(page);
    await page.waitForFunction(() => state.nodes.length === 3, null, { timeout: 8000 });

    // ── il confronto: campo per campo, con prima e dopo ──
    const m = await page.evaluate(() => { const x = window._timeTravel.marks; return { nodes: x.nodes, links: x.links, pc: x.detail.nodes.pc1.fields.map((f) => [f.key, f.before === undefined ? null : f.before, f.after === undefined ? null : f.after, f.how, f.by]), other: x.other.map((o) => o.area + ':' + o.id) }; });
    assert.deepStrictEqual(m.nodes, { pc1: 'mod', sw1: 'learned', pc3: 'learned' }, 'pc1 modificato; sw1 e pc3 solo completati dal Sync: ' + JSON.stringify(m.nodes));
    assert.deepStrictEqual(m.links, { l1: 'mod' });
    assert.deepStrictEqual(m.pc.find((f) => f[0] === 'name'), ['name', 'PC-Anna-Passato', 'PC-Anna', 'changed', null], 'il nome: prima, dopo, come');
    assert.deepStrictEqual(m.pc.find((f) => f[0] === 'firmwareVer'), ['firmwareVer', null, '9.1', 'filled', 'read'], 'il firmware riempito da una lettura ha il segno');
    assert.deepStrictEqual(m.other, ['vlan:10'], 'la VLAN col nome e un parametro del progetto');
    assert.ok(!JSON.stringify(m).includes('SEGRETO'), 'una credenziale non entra mai nel confronto');

    // ── la striscia: la frase «Da allora» e il tasto dell elenco (i soli «completati dal Sync» NON sono tra le voci, ma la frase li dice) ──
    const frase = (await page.getAttribute('#tt-list', 'title'));
    assert.ok(/1 device aggiunto/.test(frase) && /1 device modificato/.test(frase) && /1 cavo aggiunto/.test(frase) && /1 cavo modificato/.test(frase) && /1 altro parametro cambiato/.test(frase), 'la frase e il tasto: pc2 aggiunto, pc1 modificato, cavo l2 aggiunto, cavo l1 modificato, 1 parametro — ' + frase);
    assert.match(frase, /2 device completati dal Sync/, 'non sono nascosti in silenzio: il pulsante Elenco li dice');
    assert.match(frase, /1 altro parametro cambiato/);
    assert.ok(await page.evaluate(() => !document.querySelector('#tt-banner .tt-legend, #tt-banner .tt-sub, #tt-banner .tt-since, #modern-subbar .msb-legend')), 'la striscia non ha piu ne la legenda ne la riga «Da allora»');
    assert.strictEqual(await page.innerText('#tt-list .tm-count'), '5', 'il pulsante Elenco porta il numero delle voci');

    // ── la scheda «Cambiamenti»: c e SOLO nel passato, e la QUARTA del pannello destro (accanto a Rack, Proprieta e Assistente), col numero delle voci ──
    assert.ok(await page.evaluate(() => { const t = document.getElementById('tab-changes'); return !t.hidden && t.getBoundingClientRect().width > 0 && t.parentElement.id === 'right-tab-bar'; }), 'la scheda c e, nella barra delle schede a destra');
    assert.strictEqual(await page.innerText('#changes-tab-badge'), '5', 'col numero delle voci: pc1 modificato, pc2 aggiunto, cavo l2 aggiunto, cavo l1 modificato, 1 parametro');
    assert.ok(await page.evaluate(() => !document.getElementById('changes-panel-wrap').classList.contains('active')), 'chiusa all inizio: si resta dove si era');
    await page.click('#tt-list');
    await page.waitForSelector('#changes-panel-wrap.active #tt-changes', { timeout: 3000 });
    assert.ok(await page.evaluate(() => document.getElementById('tab-changes').classList.contains('active') && document.getElementById('tab-changes').getAttribute('aria-selected') === 'true' && document.getElementById('tt-list').getAttribute('aria-pressed') === 'true'), 'la scheda e in vista e il tasto della striscia risulta premuto');
    const box = await page.evaluate(() => { const p = document.getElementById('tt-changes').getBoundingClientRect(), r = document.getElementById('rack-view').getBoundingClientRect(); return { inRack: document.getElementById('rack-view').contains(document.getElementById('tt-changes')), w: Math.round(p.width), h: Math.round(p.height), pLeft: p.left, rLeft: r.left, pRight: p.right, rRight: r.right }; });
    assert.ok(box.inRack && box.w > 200 && box.h > 100 && box.pLeft >= box.rLeft - 0.5 && box.pRight <= box.rRight + 0.5, 'sta DENTRO il pannello destro (non galleggia sulla mappa): ' + JSON.stringify(box));
    assert.ok(await page.evaluate(() => getComputedStyle(document.getElementById('rack-viewport')).display === 'none'), 'e il rack ha ceduto il posto');
    let testo = await page.innerText('#tt-changes');
    assert.match(testo, /PC-Anna-Passato/, 'la riga del nodo modificato (col nome di allora)');
    assert.match(testo, /PC-Bruno/, 'il nodo aggiunto dopo');
    assert.strictEqual(await page.locator('#tt-changes [data-key="n:sw1"], #tt-changes [data-key="n:pc3"]').count(), 0, 'i nodi solo completati dal Sync NON ci sono, finche non si spunta');
    assert.match(testo, /VLAN 10/, 'il parametro del progetto');
    assert.strictEqual(await page.locator('#tt-changes .tt-c-sec').count(), 3, 'tre sezioni: nodi, cavi, parametri');
    // si apre una riga: i campi con prima → dopo, e il segno «letto dal Sync» dove serve
    await page.click('#tt-changes [data-tc="toggle"][data-key="n:pc1"]');
    await page.waitForSelector('#tt-changes .tt-c-body', { timeout: 3000 });
    testo = await page.innerText('#tt-changes .tt-c-body');
    assert.match(testo, /Nome[\s\S]*PC-Anna-Passato[\s\S]*PC-Anna/, 'il nome: prima e dopo — ' + testo);
    assert.match(testo, /Firmware[\s\S]*9\.1[\s\S]*letto dal Sync/, 'il firmware riempito dalla lettura porta il segno');
    assert.ok(!/SEGRETO|community|integration/i.test(testo), 'nessuna credenziale');
    // spuntare: compaiono i «completati dal Sync», si ricorda, e la legenda ne mostra il segno
    await page.check('#tt-learned');
    await page.waitForSelector('#tt-changes [data-key="n:pc3"]', { timeout: 3000 });
    assert.ok(await page.evaluate(() => localStorage.getItem('inp-tt-learned') === '1'), 'la scelta si ricorda');

    // ── la striscia non si sovrappone: titolo, legenda (con la voce in piu\') e frase non toccano i bottoni, in colonna stretta (icone) e larga (parole) ──
    const sovrapposti = () => page.evaluate(() => {
      const r = (e) => e.getBoundingClientRect();
      const hit = (a, b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
      const bots = Array.from(document.querySelectorAll('#tt-banner .tt-actions button')).map(r);
      const blocchi = Array.from(document.querySelectorAll('#tt-banner .tt-title')).filter((e) => getComputedStyle(e).display !== 'none').map((e) => [e.className || e.tagName, r(e)]);
      const out = [];
      blocchi.forEach(([n, b]) => bots.forEach((x, i) => { if (hit(b, x)) out.push(n + ' x bottone ' + i); }));
      for (let i = 0; i < blocchi.length; i++) for (let j = i + 1; j < blocchi.length; j++) if (hit(blocchi[i][1], blocchi[j][1])) out.push(blocchi[i][0] + ' x ' + blocchi[j][0]);
      const leg = document.querySelector('#time-machine .tm-legend'), hd = document.querySelector('#time-machine .tm-head');
      if (leg) {
        const ls = Array.from(leg.querySelectorAll('span')).filter((e) => getComputedStyle(e).display !== 'none').map(r), now = r(document.getElementById('tm-now')), hr = r(hd), lr = r(leg), sm = r(document.getElementById('tm-sum'));
        for (let i = 0; i < ls.length; i++) { for (let j = i + 1; j < ls.length; j++) if (hit(ls[i], ls[j])) out.push('legenda: voce ' + i + ' x voce ' + j); if (hit(ls[i], now)) out.push('legenda x LIVE'); if (ls[i].right > hr.right + 0.5 || ls[i].left < hr.left - 0.5) out.push('legenda: voce ' + i + ' fuori dall intestazione'); }
        if (hit(lr, sm)) out.push('legenda x sintesi');
        if (lr.right > now.left + 0.5) out.push('la legenda arriva a LIVE');
        const tagliata = ls.length > 0 && Math.max.apply(null, ls.map((x) => x.right)) > lr.right + 0.5;
        if (tagliata) out.push('legenda tagliata (non c e posto): ' + Math.round(lr.width) + ' px, voci ' + ls.map((x) => Math.round(x.width)).join('+') + ', sintesi ' + Math.round(sm.width) + ' px, intestazione ' + Math.round(hr.width) + ' px');
      } else out.push('legenda assente dall intestazione');
      return { out, compact: document.getElementById('floor-col').hasAttribute('data-tm-compact'), h: Math.round(r(document.getElementById('tt-banner')).height), colW: Math.round(r(document.getElementById('floor-col')).width), parole: getComputedStyle(document.querySelector('#tt-only .tt-lbl')).display !== 'none' };
    });
    let ov = await sovrapposti();
    assert.ok(ov.compact && !ov.parole && ov.colW < 960, 'colonna stretta: bottoni a sola icona — ' + JSON.stringify(ov));
    assert.deepStrictEqual(ov.out, [], 'colonna stretta: niente si sovrappone nella striscia — ' + JSON.stringify(ov));
    await page.setViewportSize({ width: 2400, height: 1100 });
    await page.waitForFunction(() => !document.getElementById('floor-col').hasAttribute('data-tm-compact'), null, { timeout: 4000 });
    ov = await sovrapposti();
    assert.ok(!ov.compact && ov.parole && ov.colW >= 960, 'colonna larga: i bottoni tornano con le parole — ' + JSON.stringify(ov));
    assert.deepStrictEqual(ov.out, [], 'colonna larga: niente si sovrappone nella striscia — ' + JSON.stringify(ov));
    await page.setViewportSize({ width: 1500, height: 950 });
    await page.waitForFunction(() => document.getElementById('floor-col').hasAttribute('data-tm-compact'), null, { timeout: 4000 });

    // ── «Mostra sulla mappa» seleziona il device e RESTA nella scheda Cambiamenti ──
    await page.click('#tt-changes [data-tc="locate"][data-type="node"][data-id="pc1"]');
    await page.waitForFunction(() => selId === 'pc1', null, { timeout: 4000 });
    assert.ok(await page.evaluate(() => document.getElementById('tab-changes').classList.contains('active') && document.getElementById('changes-panel-wrap').classList.contains('active')), 'il locate non butta fuori dalla scheda');

    // ── un clic su un CAMPO porta al pannello Proprieta del device, col campo in vista e un lampo ──
    await page.locator('#tt-changes .tt-d-row.go', { hasText: 'Nome' }).first().click();
    await page.waitForSelector('#tab-props.active', { timeout: 4000 });
    await page.waitForSelector('#props-panel [data-change="floor-id"]', { timeout: 4000 });
    assert.ok(await page.evaluate(() => selType === 'node' && selId === 'pc1'), 'il device e selezionato');
    await page.waitForFunction(() => { const e = document.querySelector('#props-panel [data-change="floor-id"]'); return !!(e && e.closest('.prop-group') && e.closest('.prop-group').classList.contains('tt-flash')); }, null, { timeout: 3000 });
    assert.ok(await page.evaluate(() => { const r = document.querySelector('#props-panel [data-change="floor-id"]').getBoundingClientRect(), p = document.getElementById('props-panel-wrap').getBoundingClientRect(); return r.top >= p.top - 1 && r.bottom <= p.bottom + 1; }), 'e il campo e in vista nel pannello');
    // la scheda in cima al pannello racconta il device
    testo = await page.innerText('#props-panel .tt-d-card');
    assert.match(testo, /Cambiato dopo questo punto/);
    assert.match(testo, /PC-Anna-Passato[\s\S]*PC-Anna/, 'la scheda racconta il nome — ' + testo);
    assert.strictEqual(await page.locator('#props-panel .tt-d-card').count(), 1, 'una sola scheda, non una per ogni ridisegno');
    // un campo di una PORTA: si va alla porta, col suo campo
    await page.click('#tab-changes');
    await page.locator('#tt-changes .tt-d-row.go', { hasText: 'Descrizione' }).first().click();
    await page.waitForSelector('#props-panel [data-pfield="desc"]', { timeout: 4000 });
    assert.ok(await page.evaluate(() => selType === 'port' && selId === 'pc1-1'), 'un campo di porta porta alla porta');
    assert.match(await page.innerText('#props-panel .tt-d-card'), /Descrizione/, 'e la scheda della porta mostra solo i suoi campi');
    // un campo di un CAVO: si va al cavo
    await page.click('#tab-changes');
    await page.click('#tt-changes [data-tc="toggle"][data-key="l:l1"]');
    await page.locator('#tt-changes .tt-d-row.go', { hasText: 'Lunghezza' }).first().click();
    await page.waitForSelector('#props-panel [data-lprop="length"]', { timeout: 4000 });
    assert.ok(await page.evaluate(() => selType === 'link' && selId === 'l1'), 'un campo di cavo porta al cavo');
    assert.match(await page.innerText('#props-panel .tt-d-card'), /Lunghezza/, 'e la sua scheda dice la lunghezza');
    // anche la riga della scheda nel pannello e cliccabile: porta al campo (qui il cavo e gia selezionato: il campo si rimette in vista e lampeggia)
    await page.locator('#props-panel .tt-d-card .tt-d-row.go').first().click();
    await page.waitForFunction(() => { const e = document.querySelector('#props-panel [data-lprop="length"]'); return !!(e && e.closest('.prop-group') && e.closest('.prop-group').classList.contains('tt-flash')); }, null, { timeout: 3000 });

    // ── il suggerimento sul device (passando il mouse): cosa e cambiato, anche senza «Solo cambiamenti» ──
    const tip = await page.evaluate(() => { const e = document.querySelector('.floor-node[data-id="pc1"]'); return e ? e.title : null; });
    assert.ok(tip && /Nome: PC-Anna-Passato → PC-Anna/.test(tip), 'il title del device dice il cambiamento: ' + tip);
    assert.strictEqual(await page.evaluate(() => document.querySelector('.floor-node[data-id="pc2"]') ? 1 : 0), 0, 'pc2 non esiste nel passato');

    // ── con «Solo cambiamenti» il device completato dal Sync si evidenzia piano (e senza la spunta si attenua) ──
    await page.click('#tt-only');
    await page.waitForFunction(() => document.querySelectorAll('.tt-chg-learned').length > 0, null, { timeout: 4000 });
    assert.ok(await page.evaluate(() => !!document.querySelector('.floor-node[data-id="pc3"].tt-chg-learned')), 'pc3 e completato dal Sync: evidenziato piano');
    assert.ok(await page.evaluate(() => !!document.querySelector('.floor-node[data-id="pc1"].tt-chg-mod')), 'pc1 modificato: evidenziato pieno');
    await page.click('#tab-changes');
    await page.uncheck('#tt-learned');
    await page.waitForFunction(() => document.querySelectorAll('.tt-chg-learned').length === 0, null, { timeout: 4000 });
    assert.ok(await page.evaluate(() => /tt-dim/.test((document.querySelector('.floor-node[data-id="pc3"]') || {}).className || '')), 'tolta la spunta, pc3 si attenua come tutto il resto');
    assert.ok(await page.evaluate(() => document.getElementById('tab-changes').classList.contains('active')), 'e con un elemento selezionato il ridisegno NON butta fuori dalla scheda Cambiamenti');

    // ── il tasto della striscia apre la scheda e, premuto ancora, torna a dove si era ──
    await page.click('#tab-rack');
    assert.ok(await page.evaluate(() => document.getElementById('tt-list').getAttribute('aria-pressed') === 'false'), 'altrove il tasto non risulta premuto');
    await page.click('#tt-list');
    await page.waitForSelector('#changes-panel-wrap.active', { timeout: 3000 });
    await page.click('#tt-list');
    await page.waitForFunction(() => document.getElementById('tab-rack').classList.contains('active') && !document.getElementById('changes-panel-wrap').classList.contains('active'), null, { timeout: 3000 });
    assert.ok(await page.evaluate(() => !!window._timeTravel), 'si e ancora nel passato');

    // ── tornati al live: la scheda sparisce, si torna a dove si era, niente avanzi ──
    await page.click('#tt-list');
    await page.waitForSelector('#changes-panel-wrap.active');
    await page.click('#tm-now');
    await page.waitForFunction(() => !window._timeTravel, null, { timeout: 8000 });
    assert.ok(await page.evaluate(() => document.getElementById('tab-changes').hidden && !document.getElementById('changes-panel-wrap').classList.contains('active') && document.getElementById('tab-rack').classList.contains('active') && document.getElementById('tt-changes').innerHTML === '' && !document.querySelector('.tt-d-card')), 'al live la scheda sparisce, si torna al rack, niente avanzi');
    assert.deepStrictEqual(c.errs, [], 'nessun errore nella pagina: ' + c.errs.join(' | '));
  } finally { await chiudi(c); }
});

test(`E2E Storia: il CESTINO azzera la lista della scheda in vista (Modifiche, Verifiche, Ripristino), con conferma e numeri, lascia una riga di traccia, e non c e nel passato`, { skip: SKIP }, async () => {
  const fs = require('node:fs');
  const c = await avvia({
    seme: true,
    dopoSeme: (store, pid, base, now) => {
      store.putSnapshot(pid, { at: utc(now - 12 * 3600e3), by: 'admin', reason: 'manual', label: 'Prima del cambio' }, JSON.parse(JSON.stringify(base)));
      store.appendTimeline(pid, { at: utc(now - 2 * DAY), by: 'admin', verify: 'manual', counts: { stateDrift: 1 }, totals: { nodes: 3, cables: 2 } });
      store.appendTimeline(pid, { at: utc(now - 1 * DAY), by: 'admin', verify: 'auto', counts: {}, totals: { nodes: 3, cables: 2 } });
      store.saveAudit(pid, { entries: [
        { ts: new Date(now - 3 * DAY).toISOString(), user: 'admin', action: 'device-add', target: 'sw1', summary: 'uno' },
        { ts: new Date(now - 2 * DAY).toISOString(), user: 'admin', action: 'device-add', target: 'sw2', summary: 'due' },
        { ts: new Date(now - 1 * DAY).toISOString(), user: 'admin', action: 'cable-add', target: 'l1', summary: 'tre' },
      ] });
    },
  });
  const { page } = c;
  const dir = require('node:path').join(c.srv.projectsDir, 'history', String(c.pid));
  const giornale = () => { try { return JSON.parse(fs.readFileSync(require('node:path').join(dir, 'audit.json'), 'utf8')).entries; } catch (_) { return null; } };
  const apriStoria = async (tab) => {
    await page.evaluate(() => document.getElementById('btn-audit').click());
    await page.waitForSelector('#audit-overlay', { state: 'visible', timeout: 4000 });
    if (tab) await page.click('#storia-tab-' + tab);
  };
  const confermaTesto = async () => { await page.waitForSelector('#modal-overlay.open', { timeout: 3000 }); return page.innerText('#modal-msg'); };
  try {
    // ── nel passato il cestino non c e (e non si puo azzerare niente) ──
    await apriBarra(page);
    await marcatori(page).nth(1).click();
    await inPasto(page);
    await apriStoria('snapshots');
    assert.ok(await page.evaluate(() => getComputedStyle(document.getElementById('storia-clear')).display === 'none'), 'guardando il passato il cestino e nascosto');
    await page.evaluate(() => { document.getElementById('audit-overlay').style.display = 'none'; });
    await page.click('#tm-now');
    await page.waitForFunction(() => !window._timeTravel, null, { timeout: 8000 });

    // ── MODIFICHE: 3 voci. Annulla = non succede niente; Conferma = una sola riga di traccia, timbrata dal server ──
    await apriStoria('audit');
    await page.waitForFunction(() => document.querySelectorAll('#storia-body .audit-row').length === 3, null, { timeout: 5000 });
    assert.ok(await page.evaluate(() => { const b = document.getElementById('storia-clear'); return getComputedStyle(b).display !== 'none' && !b.disabled && b.title.length > 0; }), 'il cestino c e, e acceso, e dice cosa fa');
    assert.ok(await page.evaluate(() => { const b = document.getElementById('storia-clear'), r = b.getBoundingClientRect(), tabs = document.getElementById('storia-tab-snapshots').getBoundingClientRect(), box = document.querySelector('#audit-overlay .drift-modal').getBoundingClientRect(); return r.left > tabs.right && box.right - r.right < 40; }), 'sta a DESTRA della riga delle schede');
    // ── i SUGGERIMENTI dei controlli sul bordo destro non escono dalla finestra (il default si centra sopra e la finestra li taglia): si misura il riquadro
    //    del suggerimento (lo pseudo-elemento ::after) per le tre schede e per chiudi, cestino ed Esporta CSV ──
    const tagliati = async () => page.evaluate(() => {
      const m = document.querySelector('#audit-overlay .drift-modal').getBoundingClientRect(), out = [];
      for (const sel of ['[data-act="audit-close"]', '#storia-clear', '#audit-export']) {
        const el = document.querySelector('#audit-overlay ' + sel);
        if (!el || getComputedStyle(el).display === 'none' || el.getBoundingClientRect().width === 0) continue;
        const ps = getComputedStyle(el, '::after'), r = el.getBoundingClientRect(), w = parseFloat(ps.width), h = parseFloat(ps.height), pos = el.getAttribute('data-tip-pos');
        let L, T;
        if (pos === 'left') { L = r.left - 6 - w; T = r.top + r.height / 2 - h / 2; } else { L = r.left + r.width / 2 - w / 2; T = r.top - 6 - h; }
        if (L < m.left - 0.5 || L + w > m.right + 0.5 || T < m.top - 0.5 || T + h > m.bottom + 0.5) out.push(sel + ' (' + el.getAttribute('data-tip') + '): suggerimento ' + Math.round(L) + ',' + Math.round(T) + ' ' + Math.round(w) + 'x' + Math.round(h) + ' fuori dalla finestra ' + Math.round(m.left) + ',' + Math.round(m.top) + '-' + Math.round(m.right) + ',' + Math.round(m.bottom));
      }
      return out;
    });
    assert.deepStrictEqual(await tagliati(), [], 'Modifiche: nessun suggerimento tagliato');
    assert.strictEqual(await page.evaluate(() => document.getElementById('storia-clear').getAttribute('data-tip')), 'Azzera Modifiche', 'il suggerimento e il NOME della scheda');
    await page.click('#storia-clear');
    assert.match(await confermaTesto(), /voci: 3/, 'la conferma dice QUANTE voci vanno');
    await page.click('#modal-cancel');
    await page.waitForFunction(() => !document.getElementById('modal-overlay').classList.contains('open'), null, { timeout: 3000 });
    assert.strictEqual((giornale() || []).length, 3, 'annullato: il giornale e intero');
    await page.click('#storia-clear');
    await confermaTesto();
    await page.click('#modal-ok');
    await page.waitForFunction(() => document.querySelectorAll('#storia-body .audit-row').length === 1, null, { timeout: 5000 });
    let g = giornale();
    assert.strictEqual(g.length, 1, 'resta UNA riga');
    assert.strictEqual(g[0].action, 'history-clear', 'la riga di traccia');
    assert.ok(g[0].user && g[0].user !== 'sistema' && /voci eliminate: 3/.test(g[0].summary), 'timbrata col nome dell utente di sessione (non del client), con il numero: ' + JSON.stringify(g[0]));
    assert.ok(await page.evaluate(() => state.auditLog.length === 1 && state.auditLog[0].action === 'history-clear'), 'e la pagina tiene in mano lo stesso giornale');
    assert.match(await page.innerText('#storia-body'), /Storia azzerata/, 'la riga si legge nella lista');

    // ── VERIFICHE: 2 righe → azzerate; il cestino si spegne a lista vuota; la traccia si aggiunge ──
    await page.click('#storia-tab-timeline');
    await page.waitForFunction(() => document.querySelectorAll('#storia-body .audit-row').length === 2, null, { timeout: 5000 });
    assert.deepStrictEqual(await tagliati(), [], 'Verifiche: nessun suggerimento tagliato');
    assert.strictEqual(await page.evaluate(() => document.getElementById('storia-clear').getAttribute('data-tip')), 'Azzera Verifiche');
    await page.click('#storia-clear');
    assert.match(await confermaTesto(), /righe: 2/, 'la conferma dice QUANTE righe');
    await page.click('#modal-ok');
    await page.waitForFunction(() => /nessuna verifica/i.test(document.getElementById('storia-body').innerText), null, { timeout: 5000 });
    assert.ok(await page.evaluate(() => document.getElementById('storia-clear').disabled), 'lista vuota: il cestino e spento');
    assert.strictEqual(await (await fetch(c.srv.baseURL + '/api/projects/' + c.pid + '/history/timeline')).json().then((d) => d.entries.length), 0, 'sul server la timeline e vuota');
    g = giornale();
    assert.deepStrictEqual(g.map((e) => e.action), ['history-clear', 'history-clear'], 'la seconda traccia si aggiunge alla prima');

    // ── RIPRISTINO: 4 fotografie (1 con nome) → tutte eliminate, e la Time Machine le rilegge ──
    await page.click('#storia-tab-snapshots');
    await page.waitForFunction(() => document.querySelectorAll('#storia-body [data-act="snap-restore"]').length === 4, null, { timeout: 5000 });
    assert.deepStrictEqual(await tagliati(), [], 'Ripristino: nessun suggerimento tagliato');
    assert.strictEqual(await page.evaluate(() => document.getElementById('storia-clear').getAttribute('data-tip')), 'Azzera Ripristino');
    await page.click('#storia-clear');
    const t3 = await confermaTesto();
    assert.ok(/totale: 4/.test(t3) && /con nome: 1/.test(t3), 'la conferma dice quante sono e quante hanno un nome: ' + t3);
    await page.click('#modal-ok');
    await page.waitForFunction(() => /nessuna fotografia/i.test(document.getElementById('storia-body').innerText), null, { timeout: 5000 });
    assert.strictEqual(await (await fetch(c.srv.baseURL + '/api/projects/' + c.pid + '/history/snapshots')).json().then((d) => d.snapshots.length), 0, 'sul server non ne resta nessuna');
    assert.strictEqual(fs.readdirSync(require('node:path').join(dir, 'snapshots')).filter((x) => /\.json\.gz$/.test(x)).length, 0, 'e nemmeno un blob su disco');
    assert.strictEqual(giornale().length, 3, 'e una terza traccia');
    // la barra Time Machine non mostra piu fotografie
    await page.evaluate(() => { document.getElementById('audit-overlay').style.display = 'none'; });
    await page.waitForFunction(() => document.querySelectorAll('#tm-axis [data-g]').length === 0, null, { timeout: 5000 });
    assert.deepStrictEqual(c.errs, [], 'nessun errore nella pagina: ' + c.errs.join(' | '));
  } finally { await chiudi(c); }
});

test('E2E Storia: un visualizzatore non ha il cestino, e il server rifiuta comunque la DELETE (solo amministratori)', { skip: SKIP }, async () => {
  const c = await avvia({ viewer: true });
  const { page } = c;
  try {
    await page.evaluate(() => document.getElementById('btn-audit') && document.getElementById('btn-audit').click());
    await page.waitForSelector('#audit-overlay', { state: 'visible', timeout: 4000 }).catch(() => {});
    const nascosto = await page.evaluate(() => { const b = document.getElementById('storia-clear'); return !b || getComputedStyle(b).display === 'none'; });
    assert.ok(nascosto, 'un visualizzatore non vede il cestino');
    // il server: la DELETE esiste solo per gli amministratori (la sessione di prova e admin: si prova la guardia nel sorgente di rotta)
    const rotte = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '..', 'server', 'routes', 'history.js'), 'utf8');
    for (const p of ['audit', 'timeline', 'snapshots']) assert.ok(new RegExp("router\\.delete\\('/api/projects/:id/history/" + p + "', auth\\.requireCap\\('history\\.delete'\\)").test(rotte), 'DELETE ' + p + ': dietro il permesso (di default solo admin)');
  } finally { await chiudi(c); }
});

test(`E2E Guida: la scheda Guida si apre sull'ARGOMENTO del pannello da cui arrivi (generale, rack, dispositivo, porta, cavo, assistente), la riga degli argomenti li fa girare, il capitolo si legge nella scheda (niente PDF), e si chiude tornando a dove si era`, { skip: SKIP }, async () => {
  const c = await avvia({});
  const { page } = c;
  const INDICE = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'manual-index.json'), 'utf8'));
  try {
    // ── la scheda c e, COMPLETA: icona «?» e la scritta «Guida» sempre visibili, dopo le altre; con CINQUE schede (le «Cambiamenti» nel passato) niente esce dalla barra ──
    const barra = () => page.evaluate(() => { const bar = document.getElementById('right-tab-bar'), b = bar.getBoundingClientRect(); return { larga: Math.round(b.width), overflow: bar.scrollWidth > bar.clientWidth + 1, tab: Array.from(bar.querySelectorAll('.right-tab')).filter((t) => !t.hidden).map((t) => { const r = t.getBoundingClientRect(); return { id: t.id, testo: t.textContent.replace(/\s+/g, ' ').trim(), dentro: r.left >= b.left - 0.5 && r.right <= b.right + 0.5, tagliata: t.scrollWidth > t.clientWidth + 1, w: Math.round(r.width) }; }) }; });
    let b4 = await barra();
    const gu = b4.tab.find((x) => x.id === 'tab-guide');
    assert.ok(gu && /Guida/.test(gu.testo) && gu.w > 60 && gu.dentro && !gu.tagliata, 'Guida: scritta visibile, scheda intera, dentro la barra: ' + JSON.stringify(b4.tab));
    assert.strictEqual(b4.tab.map((x) => x.id).join(','), 'tab-rack,tab-props,tab-ai,tab-guide', 'dopo le altre');
    assert.ok(await page.evaluate(() => getComputedStyle(document.querySelector('#tab-guide i.fa-circle-question')).display !== 'none' && document.getElementById('tab-guide').getAttribute('aria-selected') === 'false'), 'il punto interrogativo c e');
    await page.evaluate(() => { document.getElementById('tab-changes').hidden = false; document.getElementById('changes-tab-badge').textContent = '12'; document.getElementById('changes-tab-badge').classList.add('show'); });
    const b5 = await barra();
    assert.ok(!b5.overflow && b5.tab.length === 5 && b5.tab.every((x) => x.dentro && !x.tagliata), 'con cinque schede (Cambiamenti col numero) nessuna esce dalla barra ne e tagliata: ' + JSON.stringify(b5));
    await page.evaluate(() => { document.getElementById('tab-changes').hidden = true; });

    await page.evaluate(VIVO);
    // L'argomento in vista, letto dalla pagina: id, titolo, numeri dei punti, titoli dei punti, chip acceso, pulsanti in fondo.
    const vista = () => page.evaluate(() => {
      const g = document.querySelector('#guide-panel-wrap .guide');
      return !g ? null : {
        id: g.dataset.topic, titolo: g.querySelector('.guide-title').textContent, sub: (g.querySelector('.guide-sub') || {}).textContent || '',
        numeri: Array.from(g.querySelectorAll('.guide-n')).map((e) => e.textContent).join(''),
        punti: Array.from(g.querySelectorAll('.guide-step h3')).map((e) => e.textContent),
        chips: Array.from(g.querySelectorAll('.guide-chip')).map((b) => b.textContent.trim()),
        acceso: Array.from(g.querySelectorAll('.guide-chip.on')).map((b) => b.dataset.topic).join(','),
        premuto: Array.from(g.querySelectorAll('.guide-chip[aria-pressed="true"]')).map((b) => b.dataset.topic).join(','),
        bottoni: Array.from(g.querySelectorAll('.guide-actions button')).map((b) => b.textContent.trim()),
      };
    });
    const apriGuida = async (atteso) => {
      await page.click('#tab-guide');
      await page.waitForFunction((a) => { const g = document.querySelector('#guide-panel-wrap.active .guide'); return !!g && g.dataset.topic === a; }, atteso, { timeout: 4000 });
      return vista();
    };
    const chiudiGuida = async (tabAtteso) => {
      await page.click('[data-act="guide-close"]');
      await page.waitForFunction((t) => document.getElementById('tab-' + t).classList.contains('active') && !document.getElementById('guide-panel-wrap').classList.contains('active'), tabAtteso, { timeout: 3000 });
    };
    const seleziona = (tipo, id) => page.evaluate(([t, i]) => { selType = t; selId = i; renderProps(); switchRightTab('props'); }, [tipo, id]);

    // ── dalla planimetria (nessuna scheda scelta): la guida GENERALE, con i sei passi e la riga dei nove argomenti ──
    let v = await apriGuida('general');
    assert.ok(await page.evaluate(() => document.getElementById('tab-guide').classList.contains('active') && document.getElementById('tab-guide').getAttribute('aria-selected') === 'true' && ['tab-rack', 'tab-props', 'tab-ai'].every((id) => !document.getElementById(id).classList.contains('active'))), 'in vista, con l etichetta, e le altre cedono il posto');
    assert.strictEqual(v.titolo, 'Orientati'); assert.match(v.sub, /\S+ · \d+ device/, 'sottotitolo: il progetto e quanti device: ' + v.sub);
    assert.strictEqual(v.numeri, '123456', 'sei passi numerati');
    assert.deepStrictEqual(v.punti, ['Parti dalla planimetria', 'Collega con i cavi', 'Scopri e Verifica', 'Leggi la rete', 'Salva e torna indietro', 'Guarda com’era: la Time Machine']);
    assert.deepStrictEqual(v.chips, ['Primi passi', 'Generale', 'Rack', 'Dispositivo', 'Porta', 'Cavo', 'Assistente', 'Time Machine', 'Backup']);
    assert.strictEqual(v.acceso, 'general'); assert.strictEqual(v.premuto, 'general', 'aria-pressed dice quale e acceso');
    // la riga degli argomenti sta dentro il pannello (va a capo, non esce) e i pulsanti in fondo si raggiungono
    const dentro = () => page.evaluate(() => { const p = document.getElementById('guide-panel-wrap'), r = p.getBoundingClientRect(); return { orizzontale: p.scrollWidth > p.clientWidth + 1, fuori: Array.from(p.querySelectorAll('.guide-chip')).filter((b) => { const q = b.getBoundingClientRect(); return q.right > r.right + 0.5 || q.left < r.left - 0.5; }).length }; });
    assert.deepStrictEqual(await dentro(), { orizzontale: false, fuori: 0 }, 'i nove argomenti vanno a capo dentro il pannello');
    await page.locator('[data-act="guide-close"]').scrollIntoViewIfNeeded();
    assert.ok(await page.evaluate(() => { const b = document.querySelector('[data-act="guide-close"]').getBoundingClientRect(), p = document.getElementById('guide-panel-wrap').getBoundingClientRect(); return b.bottom <= p.bottom + 1 && b.top >= p.top; }), 'in fondo i pulsanti sono raggiungibili');
    await chiudiGuida('rack');                                                    // nessuna scheda scelta: si torna al Rack, com era

    // ── dal RACK: la guida del rack, e solo quella ──
    await page.click('#tab-rack');
    v = await apriGuida('rack');
    assert.strictEqual(v.titolo, 'Il rack'); assert.strictEqual(v.numeri, '123456');
    assert.deepStrictEqual(v.punti, ['Crea e sposta i rack', 'Metti gli apparati', 'Porte, porte libere e gateway', 'Il retro', 'Telai e moduli SFP', 'Il ripiano']);
    assert.strictEqual(v.acceso, 'rack');
    await chiudiGuida('rack');

    // ── dalle PROPRIETA: dipende da cosa e selezionato — dispositivo, porta, cavo ──
    await seleziona('node', 'sw1');
    v = await apriGuida('device'); assert.strictEqual(v.titolo, 'Il dispositivo'); assert.strictEqual(v.numeri, '123456'); assert.strictEqual(v.acceso, 'device');
    await chiudiGuida('props');                                                   // si torna alle Proprieta, da dove si veniva
    await seleziona('port', 'sw1-1');
    v = await apriGuida('port'); assert.strictEqual(v.titolo, 'La porta'); assert.deepStrictEqual(v.punti, ['Tre stati, non di più', 'La tua dichiarazione resta tua', 'Nella descrizione, la catena','Lettura dal vivo', 'Prese di corrente e altre porte', 'Più porte su un endpoint']);
    await chiudiGuida('props');
    await seleziona('link', 'l1');
    v = await apriGuida('cable'); assert.strictEqual(v.titolo, 'Il cavo'); assert.strictEqual(v.numeri, '123456');
    await chiudiGuida('props');
    // Proprieta senza selezione (il contesto del progetto): niente di piu preciso della guida generale
    await page.evaluate(() => { selType = null; selId = null; renderProps(); switchRightTab('props'); });
    v = await apriGuida('general'); await chiudiGuida('props');

    // ── dall'ASSISTENTE ──
    await page.click('#tab-ai');
    v = await apriGuida('ai'); assert.strictEqual(v.titolo, 'L’assistente'); assert.strictEqual(v.numeri, '12345');

    // ── la riga degli argomenti: un clic cambia argomento, resta in vista, il fuoco resta sul pulsante, e «Chiudi» torna comunque all'Assistente ──
    await page.click('.guide-chip[data-topic="time"]');
    await page.waitForFunction(() => document.querySelector('#guide-panel-wrap .guide').dataset.topic === 'time', null, { timeout: 3000 });
    v = await vista();
    assert.strictEqual(v.titolo, 'La Time Machine'); assert.strictEqual(v.acceso, 'time'); assert.strictEqual(v.premuto, 'time');
    assert.deepStrictEqual(v.punti, ['Una fotografia a ogni Salva', 'Guarda il passato', 'Cosa è cambiato', 'Ripristina e pulisci']);
    assert.ok(await page.evaluate(() => document.activeElement && document.activeElement.dataset.topic === 'time' && document.getElementById('guide-panel-wrap').scrollTop === 0), 'dopo il ridisegno la tastiera resta sul pulsante dell argomento');
    // l'argomento Backup (la guida breve di Semaphore) non si apre da nessun pannello: solo col suo pulsante
    await page.click('.guide-chip[data-topic="backup"]');
    await page.waitForFunction(() => document.querySelector('#guide-panel-wrap .guide').dataset.topic === 'backup', null, { timeout: 3000 });
    v = await vista();
    assert.strictEqual(v.titolo, 'Il backup degli apparati'); assert.strictEqual(v.numeri, '12345'); assert.strictEqual(v.acceso, 'backup');
    assert.deepStrictEqual(v.punti, ['Dove finiscono i file', 'Collega Semaphore', 'Un modello per sistema operativo', 'L’apparato', 'Il ripristino']);
    await chiudiGuida('ai');
    // riaprendo, l'argomento si sceglie di nuovo da dove si arriva (non resta quello scelto col clic)
    v = await apriGuida('ai'); assert.strictEqual(v.acceso, 'ai');

    // ── il capitolo del manuale: il pulsante c e (l'indice arriva dal server), nomina il capitolo e lo LEGGE nella scheda: niente PDF, niente finestra nuova ──
    const nuove = []; c.ctx.on('page', (pg) => nuove.push(pg));
    await page.click('.guide-chip[data-topic="rack"]');
    await page.waitForSelector('[data-act="guide-chapter"]', { timeout: 6000 });
    v = await vista();
    assert.deepStrictEqual(v.bottoni, ['Apri il capitolo «' + INDICE.chapters.rack.it.title + '»', 'Tutti i capitoli', 'Chiudi la guida']);
    const lettura = () => page.evaluate(() => {
      const w = document.getElementById('guide-panel-wrap'), g = w.querySelector('.guide[data-view="read"]'), d = g && g.querySelector('.guide-doc'), r = w.getBoundingClientRect();
      if (!g) return null;
      const svgIds = Array.from(d.querySelectorAll('svg [id]')).map((e) => e.id);
      return {
        cap: g.dataset.chapter, kicker: g.querySelector('.guide-kicker').textContent, titolo: g.querySelector('.guide-title').textContent,
        bottoni: Array.from(g.querySelectorAll('.guide-actions button')).map((b) => b.textContent.trim()),
        h3: d.querySelectorAll('h3').length, testo: d.textContent.length, figure: d.querySelectorAll('figure svg').length,
        orizzontale: w.scrollWidth > w.clientWidth + 1,
        fuori: Array.from(d.querySelectorAll('figure, .note, p, h3, ul, ol, .term')).filter((e) => e.getBoundingClientRect().right > r.right + 0.5).length,
        idPrefissati: svgIds.every((i) => i.startsWith('m-rack-')), scripts: d.querySelectorAll('script, [onclick], [onerror], iframe').length,
        fuoco: document.activeElement && document.activeElement.classList.contains('guide-title'),
      };
    });
    await page.click('[data-act="guide-chapter"]');
    await page.waitForFunction(() => { const g = document.querySelector('#guide-panel-wrap .guide[data-view="read"] .guide-doc'); return g && g.querySelector('h3'); }, null, { timeout: 8000 });
    let L = await lettura();
    assert.strictEqual(L.cap, 'rack'); assert.strictEqual(L.titolo, INDICE.chapters.rack.it.title); assert.strictEqual(L.kicker, 'Manuale · capitolo ' + INDICE.chapters.rack.num);
    assert.deepStrictEqual(L.bottoni, ['Torna alla guida', 'Tutti i capitoli', 'Chiudi la guida', 'Torna alla guida', 'Tutti i capitoli', 'Chiudi la guida'], 'in cima e in fondo');
    assert.ok(L.h3 >= 3 && L.testo > 2000 && L.figure >= 1, 'il testo del capitolo c e, con le sue figure: ' + JSON.stringify(L));
    assert.deepStrictEqual([L.orizzontale, L.fuori, L.idPrefissati, L.scripts, L.fuoco], [false, 0, true, 0, true], 'niente esce dal pannello, id delle figure prefissati, niente di attivo, il fuoco passa al titolo: ' + JSON.stringify(L));
    assert.strictEqual(nuove.length, 0, 'nessuna finestra nuova: il manuale si legge qui');
    // l'indice delle sezioni in testa al capitolo: un titolo per ogni sezione (`<h3>`), e un clic porta la sezione in cima al pannello
    const sez = await page.evaluate(() => { const w = document.getElementById('guide-panel-wrap'); return { link: w.querySelectorAll('.guide-sec-link').length, h3: w.querySelectorAll('.guide-doc h3').length, ids: Array.from(w.querySelectorAll('.guide-doc h3')).every((h, i) => h.id === 'guide-sec-' + (i + 1)) }; });
    assert.ok(sez.h3 >= 5 && sez.link === sez.h3 && sez.ids, 'un rimando per sezione, e gli id seguono la posizione: ' + JSON.stringify(sez));
    await page.locator('.guide-sec-link').nth(7).click();
    const alto = () => page.evaluate(() => { const w = document.getElementById('guide-panel-wrap'), h = document.activeElement; return { id: h.id, testo: h.textContent, scarto: Math.round(h.getBoundingClientRect().top - w.getBoundingClientRect().top) }; });
    let A = await alto();
    assert.strictEqual(A.id, 'guide-sec-8'); assert.match(A.testo, /^Telai modulari/); assert.ok(Math.abs(A.scarto) <= 2, 'la sezione e in cima al pannello e ha il fuoco: ' + JSON.stringify(A));
    // «Torna alla guida»: di nuovo l'argomento da cui si era partiti, con la riga degli argomenti
    await page.click('.guide-actions:not(.guide-actions-top) [data-act="guide-back"]');
    await page.waitForFunction(() => document.querySelector('#guide-panel-wrap .guide[data-topic="rack"]'), null, { timeout: 3000 });
    assert.strictEqual((await vista()).acceso, 'rack');
    // «Dettagli nel manuale» sotto i punti: il Rack li ha tutti e sei; dal 6 («Il ripiano») il manuale si apre GIA alla sezione del ripiano
    const piu = await page.evaluate(() => Array.from(document.querySelectorAll('#guide-panel-wrap .guide-step')).map((st) => !!st.querySelector('.guide-more')));
    assert.deepStrictEqual(piu, [true, true, true, true, true, true], 'Rack: un rimando per punto');
    await page.locator('.guide-more').nth(5).click();
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'guide-sec-6', null, { timeout: 8000 });
    A = await alto();
    assert.match(A.testo, /^Il ripiano/); assert.ok(Math.abs(A.scarto) <= 2, 'dal punto «Il ripiano» il manuale e gia alla sua sezione: ' + JSON.stringify(A));
    await page.click('.guide-actions:not(.guide-actions-top) [data-act="guide-back"]');
    await page.waitForFunction(() => document.querySelector('#guide-panel-wrap .guide[data-topic="rack"]'), null, { timeout: 3000 });
    // un punto senza sezione (Cavo, «Come si crea») non ha il tasto; gli altri si
    await page.click('.guide-chip[data-topic="cable"]');
    await page.waitForFunction(() => document.querySelector('#guide-panel-wrap .guide').dataset.topic === 'cable', null, { timeout: 3000 });
    assert.deepStrictEqual(await page.evaluate(() => Array.from(document.querySelectorAll('#guide-panel-wrap .guide-step')).map((st) => !!st.querySelector('.guide-more'))), [false, true, true, true, true, true], 'Cavo: il punto 1 non ha una sezione, gli altri si');
    await page.click('.guide-chip[data-topic="rack"]');
    await page.waitForFunction(() => document.querySelector('#guide-panel-wrap .guide').dataset.topic === 'rack', null, { timeout: 3000 });
    // un argomento su due capitoli apre il PRIMO (Dispositivo: L'interfaccia)
    await page.click('.guide-chip[data-topic="device"]');
    await page.waitForFunction(() => document.querySelector('#guide-panel-wrap .guide').dataset.topic === 'device', null, { timeout: 3000 });
    assert.ok((await vista()).bottoni[0] === 'Apri il capitolo «' + INDICE.chapters.interfaccia.it.title + '»', 'il primo dei suoi capitoli');
    // «Tutti i capitoli»: l'elenco, un tasto per capitolo, e ognuno si legge qui
    await page.click('[data-act="guide-full"]');
    await page.waitForSelector('.guide[data-view="list"] .guide-toc-item', { timeout: 3000 });
    const voci = await page.evaluate(() => Array.from(document.querySelectorAll('.guide-toc-item')).map((b) => b.dataset.chapter));
    assert.deepStrictEqual(voci, Object.keys(INDICE.chapters), 'tutti i capitoli, nell ordine del manuale');
    await page.click('.guide-toc-item[data-chapter="vlan"]');
    await page.waitForFunction(() => { const g = document.querySelector('#guide-panel-wrap .guide[data-view="read"] .guide-doc'); return g && g.querySelector('h3'); }, null, { timeout: 8000 });
    assert.strictEqual((await lettura()).titolo, INDICE.chapters.vlan.it.title);
    // «Tutti i capitoli» dalla lettura torna all'elenco; da li «Torna alla guida» all'argomento; e il server serve ancora il PDF e l'indice
    await page.click('.guide-actions-top [data-act="guide-full"]');
    await page.waitForSelector('.guide[data-view="list"]', { timeout: 3000 });
    await page.click('.guide[data-view="list"] [data-act="guide-back"]');
    await page.waitForFunction(() => document.querySelector('#guide-panel-wrap .guide[data-topic]'), null, { timeout: 3000 });
    const m = await fetch(c.srv.baseURL + '/manual/it');
    assert.ok(m.status === 200 && /pdf/.test(m.headers.get('content-type')), 'il server serve ancora il PDF (nella radice del repository), anche se la Guida non lo apre piu');
    const ix = await fetch(c.srv.baseURL + '/manual/index.json');
    assert.ok(ix.status === 200 && (await ix.json()).chapters.rack.stamp === INDICE.chapters.rack.stamp, 'il server serve l indice dei capitoli');
    assert.strictEqual((await fetch(c.srv.baseURL + '/manual/xx')).status, 404, 'una lingua che non c e: 404');
    assert.strictEqual((await fetch(c.srv.baseURL + '/manual/chapter/it/rack')).status, 200); assert.strictEqual((await fetch(c.srv.baseURL + '/manual/chapter/it/nope')).status, 404);
    // riaprire la scheda riparte sempre dall'argomento, mai da un capitolo rimasto a meta
    await page.click('.guide-chip[data-topic="rack"]'); await page.click('[data-act="guide-chapter"]');
    await page.waitForSelector('.guide[data-view="read"]', { timeout: 3000 });
    await page.click('#tab-rack'); await page.click('#tab-guide');
    await page.waitForFunction(() => document.querySelector('#guide-panel-wrap .guide[data-topic]'), null, { timeout: 3000 });

    // ── in inglese: testi, argomenti, titolo del capitolo e testo del capitolo INGLESE ──
    await chiudiGuida('rack');
    await page.evaluate(() => setLang('en'));
    await page.click('#tab-rack');
    v = await apriGuida('rack');
    assert.strictEqual(v.titolo, 'The rack');
    assert.deepStrictEqual(v.chips, ['Quick start', 'General', 'Rack', 'Device', 'Port', 'Cable', 'Assistant', 'Time Machine', 'Backup']);
    await page.waitForSelector('[data-act="guide-chapter"]', { timeout: 6000 });
    assert.deepStrictEqual((await vista()).bottoni, ['Open the chapter “' + INDICE.chapters.rack.en.title + '”', 'All chapters', 'Close the guide']);
    const [risp] = await Promise.all([page.waitForResponse((r) => /\/manual\/chapter\/en\/rack$/.test(r.url()), { timeout: 8000 }), page.click('[data-act="guide-chapter"]')]);
    assert.strictEqual(risp.status(), 200, 'in inglese: il capitolo inglese');
    await page.waitForFunction(() => { const g = document.querySelector('#guide-panel-wrap .guide[data-view="read"] .guide-doc'); return g && g.querySelector('h3'); }, null, { timeout: 8000 });
    L = await lettura();
    assert.strictEqual(L.titolo, INDICE.chapters.rack.en.title); assert.strictEqual(L.kicker, 'Manual · chapter ' + INDICE.chapters.rack.num);
    assert.deepStrictEqual(L.bottoni.slice(0, 3), ['Back to the guide', 'All chapters', 'Close the guide']);
    // in inglese il numero della sezione e un altro (nel manuale inglese «The shelf» e la nona): il tasto lo risolve nella lingua di adesso
    await page.click('.guide-actions:not(.guide-actions-top) [data-act="guide-back"]');
    await page.waitForFunction(() => document.querySelector('#guide-panel-wrap .guide[data-topic="rack"]'), null, { timeout: 3000 });
    assert.strictEqual(await page.locator('.guide-more').first().textContent().then((x) => x.trim()), 'Details in the manual');
    await page.locator('.guide-more').nth(5).click();
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'guide-sec-9', null, { timeout: 8000 });
    A = await alto();
    assert.match(A.testo, /^The shelf/); assert.ok(Math.abs(A.scarto) <= 2, 'in inglese «The shelf» e la sezione 9: ' + JSON.stringify(A));
    assert.strictEqual(nuove.length, 0, 'nessuna finestra nuova nemmeno in inglese');
    await page.click('.guide-actions:not(.guide-actions-top) [data-act="guide-close"]');
    await page.waitForFunction(() => document.getElementById('tab-rack').classList.contains('active') && !document.getElementById('guide-panel-wrap').classList.contains('active'), null, { timeout: 3000 });
    assert.deepStrictEqual(c.errs, [], 'nessun errore nella pagina: ' + c.errs.join(' | '));
  } finally { await chiudi(c); }
});

test('E2E Time Machine: ripristinare dal cartello fotografa PRIMA lo stato vivo, poi torna al passato', { skip: SKIP }, async () => {
  const c = await avvia({ seme: true });
  const { page } = c;
  try {
    await page.evaluate(VIVO);
    await apriBarra(page);
    await marcatori(page).nth(1).click();                // -2 giorni: switch + PC-Anna
    await inPasto(page);
    await page.waitForFunction(() => state.nodes.length === 2, null, { timeout: 8000 });
    await page.click('#tt-restore');
    await page.click('#modal-ok');                       // «Ripristinare la fotografia del …?»
    await page.waitForFunction(() => !window._timeTravel, null, { timeout: 8000 });
    let dopo = null;
    for (let i = 0; i < 50 && !dopo; i++) {
      await page.waitForTimeout(200);
      const j = await (await fetch(c.srv.baseURL + '/api/projects/' + c.pid)).json();
      if (j.state.nodes.length === 2) dopo = j;
    }
    assert.ok(dopo, 'il ripristino ha scritto sul server la fotografia (2 nodi)');
    // il punto di sicurezza «prima di un ripristino» ha i nodi dello stato VIVO (3), non quelli della fotografia che si guardava (2)
    const elenco = await (await fetch(c.srv.baseURL + '/api/projects/' + c.pid + '/history/snapshots')).json();
    const pre = elenco.snapshots.filter((m) => m.reason === 'pre-restore');
    assert.strictEqual(pre.length, 1, 'un punto di sicurezza');
    assert.strictEqual(pre[0].nodes, 3, '⚠️ il punto di sicurezza fotografa lo stato VIVO (3 nodi), non il passato che si guardava (2)');
    assert.strictEqual(pre[0].links, 2);
    assert.deepStrictEqual(await page.evaluate(() => state.nodes.map((n) => n.id).sort()), ['pc1', 'sw1'], 'e il progetto e\' tornato alla fotografia');
    assert.deepStrictEqual(c.errs, [], 'nessun errore nella pagina: ' + c.errs.join(' | '));
  } finally { await chiudi(c); }
});

test('E2E Time Machine: cambiare progetto mentre si guarda il passato congeda il passato; un visualizzatore non ha la barra', { skip: SKIP }, async () => {
  // ── un altro progetto sostituisce lo stato: il passato non deve restare appeso ──
  const c = await avvia({ seme: true });
  try {
    const { page } = c;
    await page.evaluate(VIVO);
    await apriBarra(page);
    await marcatori(page).nth(0).click();
    await inPasto(page);
    const b = await page.evaluate(async () => { const r = await apiFetch('/api/projects', { method: 'POST', body: JSON.stringify({ name: 'Altro', state: _buildDefaultState() }) }); return r.id; });
    await page.evaluate((id) => loadProject(id), b);
    await page.waitForFunction(() => !window._timeTravel, null, { timeout: 8000 });
    assert.ok(await page.evaluate(() => !document.body.classList.contains('time-travel') && !document.getElementById('tt-banner') && document.querySelectorAll('.past-off, [data-past-lock]').length === 0), 'cartello, blocco e fantasmi spariti col cambio di progetto');
    assert.ok(await page.evaluate(() => document.getElementById('tm-now').classList.contains('on')), 'la barra torna sul presente (dell\'altro progetto)');
    assert.deepStrictEqual(c.errs, [], 'nessun errore nella pagina: ' + c.errs.join(' | '));
  } finally { await chiudi(c); }

  // ── un visualizzatore non vede ne' la linguetta ne' la barra (le rotte dello storico sono da amministratore) ──
  const v = await avvia({ viewer: true });
  try {
    await v.page.waitForTimeout(600);
    assert.ok(await v.page.evaluate(() => document.body.classList.contains('viewer-mode')), 'il ruolo e\' visualizzatore');
    assert.ok(await v.page.evaluate(() => getComputedStyle(document.getElementById('tm-div')).display === 'none' && getComputedStyle(document.getElementById('time-machine')).display === 'none'), 'niente linguetta, niente barra');
  } finally { await chiudi(v); }
});

// ── il freno delle fotografie su Salva: UNO PER PROGETTO ──────────────────────────────────────
// Il difetto: il conto dei 10 minuti era uno solo per tutta la pagina. Salvato un progetto, il primo Salva su un ALTRO (per esempio
// uno appena importato) non fotografava, e quella fotografia poteva non nascere mai. Qui col tasto vero (Ctrl+S) e il server vero.
test('E2E Time Machine: il freno e\' per progetto — il primo Salva di un ALTRO progetto fotografa subito, un secondo Salva ravvicinato no', { skip: SKIP }, async () => {
  const c = await avvia();
  try {
    const { page } = c;
    const quante = async (id) => ((await (await fetch(c.srv.baseURL + '/api/projects/' + id + '/history/snapshots')).json()).snapshots || []).length;
    const aspetta = async (id, n) => { for (let k = 0; k < 60 && (await quante(id)) < n; k++) await page.waitForTimeout(100); return quante(id); };
    const salva = async () => {
      const risposta = page.waitForResponse((r) => r.request().method() === 'PUT' && /\/api\/projects\/\d+$/.test(r.url()), { timeout: 8000 });
      await page.evaluate(() => { if (document.activeElement) document.activeElement.blur(); });
      await page.keyboard.press('Control+s');
      assert.strictEqual((await risposta).status(), 200);
    };

    await salva();
    assert.strictEqual(await aspetta(c.pid, 1), 1, 'il primo Salva del primo progetto fotografa');

    const altro = await page.evaluate(async () => (await apiFetch('/api/projects', { method: 'POST', body: JSON.stringify({ name: 'Altro', state: _buildDefaultState() }) })).id);
    await page.evaluate((id) => loadProject(id), altro);
    await page.waitForFunction((id) => currentProjectId === id, altro, { timeout: 8000 });
    assert.strictEqual(await quante(altro), 0, 'appena creato: nessuna fotografia');
    await salva();
    assert.strictEqual(await aspetta(altro, 1), 1, 'il primo Salva dell\'ALTRO progetto fotografa subito: il suo conto parte da zero');
    await salva();
    await page.waitForTimeout(600);
    assert.strictEqual(await quante(altro), 1, 'dentro i 10 minuti dello STESSO progetto il freno tiene');
    assert.strictEqual(await quante(c.pid), 1, 'e il primo progetto non ne ha ricevute altre');
    assert.deepStrictEqual(c.errs, [], 'nessun errore nella pagina: ' + c.errs.join(' | '));
  } finally { await chiudi(c); }
});

// Una fotografia con un nome fatta APPENA (per esempio quella dell'import) sta in fondo all'asse: la sua etichetta non deve
// finire sopra «live» ne' uscire dalla barra. Una piu' indietro resta a destra del suo punto, come sempre.
test('E2E Time Machine: l\'etichetta di una fotografia appena fatta sta a sinistra del punto — non copre «live» e non esce dall\'asse', { skip: SKIP }, async () => {
  const c = await avvia({ seme: true, fotografie: (base) => [
    { dt: -4 * DAY, state: base, label: 'Vecchia' },
    { dt: -1000, state: base, label: 'Import NetBox' },
  ].map((f) => f), dopoSeme: (store, pid, base, now) => {
    store.clearSnapshots(pid);
    store.putSnapshot(pid, { at: utc(now - 4 * DAY), by: 'admin', label: 'Vecchia', reason: 'manual' }, base);
    store.putSnapshot(pid, { at: utc(now - 1000), by: 'admin', label: 'Import NetBox', reason: 'dcim-import' }, base);
  } });
  try {
    const { page } = c;
    await apriBarra(page);
    await page.waitForSelector('#tm-axis .tm-mk-label.before', { timeout: 8000 });
    const m = await page.evaluate(() => {
      const r = (e) => e.getBoundingClientRect();
      const etichette = [...document.querySelectorAll('#tm-axis .tm-mk-label')];
      const nuova = etichette.find((e) => /Import NetBox/.test(e.textContent));
      const vecchia = etichette.find((e) => /Vecchia/.test(e.textContent));
      const live = r(document.querySelector('#tm-axis .tm-nowlbl'));
      const asse = r(document.getElementById('tm-axis'));
      const n = r(nuova);
      return {
        copreLive: n.right > live.left && n.left < live.right && n.bottom > live.top && n.top < live.bottom,
        dentro: n.left >= asse.left && n.right <= asse.right,
        intera: nuova.scrollWidth <= nuova.clientWidth,
        vecchiaADestra: !vecchia.classList.contains('before'),
      };
    });
    assert.deepStrictEqual(m, { copreLive: false, dentro: true, intera: true, vecchiaADestra: true });
    assert.deepStrictEqual(c.errs, [], 'nessun errore nella pagina: ' + c.errs.join(' | '));
  } finally { await chiudi(c); }
});

// ── un numero di id dato non torna (lib/node-ids.js) ──────────────────────────────────────────────────────────────────────
// Il difetto: il prossimo id era «il più alto in uso + 1». Una stampante cancellata PRIMA (che vive in una fotografia come `prn9`)
// avrebbe ridato il suo id alla stampante dopo, e la Time Machine — che accoppia allora e adesso per id — l'avrebbe mostrata
// «cambiata». Qui: gli id delle fotografie alzano il contatore del progetto al caricamento, e Annulla (Ctrl+Z vero) non lo abbassa.
test('E2E Time Machine: un numero di id dato non torna — né da una fotografia né dopo Annulla', { skip: SKIP }, async () => {
  const stampanti = (n) => Array.from({ length: n }, (_, i) => ({ id: 'prn' + (i + 1), type: 'printer', name: 'PRN-0' + (i + 1), ports: 1, x: 40 * i, y: 40 }));
  const c = await avvia({ seme: true, fotografie: (base) => {
    const mk = (nodes) => Object.assign(JSON.parse(JSON.stringify(base)), { nodes, links: [], ports: {} });
    return [{ dt: -2 * DAY, state: mk(stampanti(9)) }, { dt: -1 * DAY, state: mk(stampanti(3)) }];
  } });
  const { page } = c;
  try {
    // la barra carica le fotografie (anche chiusa) e il contatore sale fino a `prn9`, che nel progetto di adesso non c'è
    await page.waitForFunction(() => { try { return !!(state.idSeq && state.idSeq.prn >= 9); } catch (e) { return false; } }, null, { timeout: 10000 });
    const sporco = await page.evaluate(() => !!window._isDirty);
    assert.strictEqual(sporco, false, 'alzare il contatore non sporca il documento');
    const primo = await page.evaluate(() => {
      pushHistory();
      const id = _nextNodeId('printer');
      state.nodes.push({ id, type: 'printer', name: 'PRN-NUOVA', ports: 1, x: 300, y: 300 });
      if (typeof _invalidateIdx === 'function') _invalidateIdx();
      markDirty(); renderAll();
      return id;
    });
    assert.strictEqual(primo, 'prn10', 'non riprende prn9, che vive in una fotografia');
    await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => !state.nodes.some((n) => n.id === 'prn10'), null, { timeout: 5000 });
    const dopo = await page.evaluate(() => ({ seq: state.idSeq && state.idSeq.prn, prossimo: _nextNodeId('printer') }));
    assert.strictEqual(dopo.seq, 10, 'annullato l\'apparato, il suo numero resta dato');
    assert.strictEqual(dopo.prossimo, 'prn11');
    assert.deepStrictEqual(c.errs, [], 'nessun errore nella pagina: ' + c.errs.join(' | '));
  } finally { await chiudi(c); }
});

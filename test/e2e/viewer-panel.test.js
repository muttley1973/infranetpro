'use strict';
// ============================================================
// E2E «PANNELLO DELLE PROPRIETÀ IN SOLA LETTURA» PER UN VISUALIZZATORE (Chrome vero, server vero)
// ============================================================
// Un account `viewer` guarda e basta: il server rifiuta ogni scrittura e «Salva» è spento. Ma il pannello a destra restava
// scrivibile: nei campi si poteva digitare, il documento si segnava «modificato» in memoria e nessuno diceva che la modifica
// non sarebbe stata conservata. Ora il pannello ha due strati (v. lib/viewer-lock.js):
//   · il blocco VISIBILE — campi di testo in sola lettura (copiabili), il resto disabilitato, la riga «Sola lettura» in cima;
//   · la GUARDIA nella delegazione degli eventi — un controllo del pannello fuori dalla lista delle azioni consentite NON
//     raggiunge il suo gestore, anche se il blocco visibile fosse aggirato.
// Qui si prova nel browser quello che un test unitario non vede: il ruolo che arriva da /api/auth/me, il pannello che si
// riscrive a ogni selezione, e i due strati UNO ALLA VOLTA (la guardia si prova riaprendo a forza un controllo bloccato).
// Il server dell'e2e ha l'autenticazione spenta (DEV_NO_AUTH): il ruolo `viewer` si fa arrivare fingendo la risposta di
// /api/auth/me. Per la prova con un LOGIN vero, e il 403 del server, c'e' la sonda `_local/tools/smoke/sonda-pannello-viewer.js`.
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
const { PANEL_READONLY_ACTS } = require('../../lib/viewer-lock.js');

// Il banco: uno switch con la sua porta, un PC collegato, un server con una VM.
const SEME = () => {
  setLang('it');
  state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
  state.nodes.length = 0; state.links.length = 0; state.ports = {};
  state.nodes.push(
    { id: 'sw1', type: 'switch', x: 120, y: 120, name: 'SW-Core', ports: 8, ip: '10.0.0.2', brand: 'Cisco' },
    { id: 'pcA', type: 'pc', x: 300, y: 160, name: 'PC-Anna', ip: '10.0.0.50', ports: 1, spec: { assignedUser: 'Mario Rossi' } },
    { id: 'srv1', type: 'server', x: 460, y: 160, name: 'HV-1', ip: '10.0.0.60', ports: 2,
      vms: [{ id: 'v1', name: 'App', state: 'running', nics: [{ id: 'nic1', mac: 'AA:BB:CC:00:00:55', ip: '10.0.0.55' }] }] },
  );
  state.ports['sw1-1'] = { ifName: 'Gi0/1' };
  state.links.push({ id: 'l1', src: 'sw1-1', dst: 'pcA-1' });
  if (typeof _invalidateIdx === 'function') _invalidateIdx();
  renderAll();
};

// Cosa, nel pannello, un visualizzatore potrebbe ancora SCRIVERE: i campi di testo non in sola lettura, tutto il resto non disabilitato,
// e le azioni portate da elementi che non sono controlli senza la classe di blocco. Le azioni CONSENTITE restano fuori dall'elenco.
const APERTI = (consentite) => {
  const root = document.getElementById('props-panel');
  const TESTO = ['', 'text', 'number', 'date', 'password', 'search', 'email', 'url', 'tel', 'time', 'datetime-local', 'month', 'week'];
  const cattivi = [];
  root.querySelectorAll('input, select, textarea, button').forEach((e) => {
    const act = e.getAttribute('data-act');
    if (act && consentite.includes(act)) return;
    const ty = (e.type || '').toLowerCase();
    const testo = e.tagName === 'TEXTAREA' || (e.tagName === 'INPUT' && TESTO.includes(ty));
    if (!(testo ? e.readOnly : e.disabled)) cattivi.push(e.tagName.toLowerCase() + (ty ? ':' + ty : '') + ' ' + (act || e.getAttribute('data-input') || e.getAttribute('data-change') || e.id || ''));
  });
  root.querySelectorAll('[data-act]').forEach((e) => {
    if (['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(e.tagName)) return;
    if (consentite.includes(e.getAttribute('data-act'))) return;
    if (!e.classList.contains('viewer-locked')) cattivi.push('non-controllo ' + e.getAttribute('data-act'));
  });
  const vivi = Array.from(root.querySelectorAll('[data-act]')).filter((e) => !e.disabled && !e.classList.contains('viewer-locked')).map((e) => e.getAttribute('data-act'));
  const nota = root.firstElementChild && root.firstElementChild.hasAttribute('data-viewer-note') ? root.firstElementChild.innerText.trim() : null;
  return { cattivi, vivi: Array.from(new Set(vivi)), nota, campi: root.querySelectorAll('input, select, textarea').length };
};

async function apri(browser, srv, ruolo) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
  if (ruolo === 'viewer') {
    await page.route('**/api/auth/me', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, user: { id: 2, username: 'lettore', role: 'viewer' }, version: '2.17.0', passwordGenerated: false }) }));
  }
  await page.goto(srv.baseURL, { waitUntil: 'load' });
  await page.waitForFunction(() => { try { return typeof renderAll === 'function' && Array.isArray(state.nodes) && window._currentUser && window._currentUser.role; } catch (e) { return false; } }, null, { timeout: 15000 });
  await page.waitForFunction(() => document.querySelectorAll('[data-pid]').length > 10, null, { timeout: 15000 });
  await page.evaluate(SEME);
  await page.click('#tab-props').catch(() => {});
  return { ctx, page, errs };
}

// La selezione si cambia con una STRINGA valutata nella pagina (come fa la sonda): niente `new Function`, che una CSP severa vieterebbe.
const scegli = (page, js) => page.evaluate(js + ' renderProps();');

test('E2E pannello in sola lettura: un visualizzatore non scrive, un amministratore sì', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    // ── 0 · CONTROLLO: l'amministratore vede il pannello di sempre ─────────────────────────────────────────────
    {
      const { ctx, page, errs } = await apri(browser, srv, 'admin');
      await page.evaluate(() => { selType = 'node'; selId = 'pcA'; renderProps(); });
      await page.waitForTimeout(150);
      const r = await page.evaluate(APERTI, PANEL_READONLY_ACTS);
      assert.strictEqual(r.nota, null, 'l\'amministratore NON ha la riga «Sola lettura»');
      assert.ok(r.cattivi.length > 5, 'l\'amministratore ha i campi liberi (' + r.cattivi.length + ' controlli aperti): il blocco non deve toccarlo');
      const elimina = await page.evaluate(() => { const b = document.querySelector('#props-panel [data-act="node-delete"]'); return !!b && !b.disabled; });
      assert.ok(elimina, 'l\'amministratore ha il bottone «Elimina» acceso');
      assert.deepStrictEqual(errs, [], 'nessun errore (amministratore): ' + errs.join(' | '));
      await ctx.close();
    }

    // ── 1 · il VISUALIZZATORE: il blocco visibile, in ogni tipo di selezione ───────────────────────────────────
    const { ctx, page, errs } = await apri(browser, srv, 'viewer');
    assert.ok(await page.evaluate(() => document.body.classList.contains('viewer-mode')), 'la pagina e\' in modalita\' visualizzatore (il ruolo arriva da /api/auth/me)');
    const SCOPE = [
      ['il progetto (nessuna selezione)', 'selType = null; selId = null;'],
      ['uno switch', "selType = 'node'; selId = 'sw1';"],
      ['un PC', "selType = 'node'; selId = 'pcA';"],
      ['un server con VM', "selType = 'node'; selId = 'srv1';"],
      ['una porta', "selType = 'port'; selId = 'sw1-1';"],
      ['un cavo', "selType = 'link'; selId = 'l1';"],
      ['una VM', "selType = 'vm'; selId = 'srv1'; selVmId = 'v1';"],
    ];
    for (const [nome, js] of SCOPE) {
      await scegli(page, js);
      await page.waitForTimeout(120);
      const r = await page.evaluate(APERTI, PANEL_READONLY_ACTS);
      assert.ok(r.campi > 0 || nome.includes('cavo'), nome + ': il pannello ha dei campi da bloccare');
      assert.match(r.nota || '', /Sola lettura/, nome + ': in cima al pannello c\'e\' la riga «Sola lettura»');
      assert.deepStrictEqual(r.cattivi, [], nome + ': nessun controllo aperto a un visualizzatore → ' + r.cattivi.join(', '));
      const fuori = r.vivi.filter((a) => !PANEL_READONLY_ACTS.includes(a));
      assert.deepStrictEqual(fuori, [], nome + ': restano vive SOLO le azioni consentite → ' + fuori.join(', '));
    }

    // ── 2 · il pannello si RISCRIVE: il blocco torna da solo, anche su un frammento che nessun renderer ha ritoccato ──
    await scegli(page, "selType = 'node'; selId = 'pcA';");
    await page.evaluate(() => {
      const p = document.getElementById('props-panel');
      p.insertAdjacentHTML('beforeend', '<input id="zz-nuovo" type="text" data-input="zz"><button id="zz-btn" data-act="node-delete">x</button><div id="zz-div" data-act="vlan-clear-all">y</div>');
    });
    await page.waitForTimeout(80);
    const nuovo = await page.evaluate(() => ({ campo: document.getElementById('zz-nuovo').readOnly, bottone: document.getElementById('zz-btn').disabled, div: document.getElementById('zz-div').classList.contains('viewer-locked') }));
    assert.deepStrictEqual(nuovo, { campo: true, bottone: true, div: true }, 'un controllo comparso dopo (frammento riscritto) nasce GIA\' bloccato');
    await page.evaluate(() => { ['zz-nuovo', 'zz-btn', 'zz-div'].forEach((id) => document.getElementById(id).remove()); });

    // ── 3 · la GUARDIA da sola: si riapre a forza un controllo bloccato e si prova a usarlo ─────────────────────
    const pulito = () => page.evaluate(() => { document.getElementById('btn-save').classList.remove('save-dirty'); });
    const sporco = () => page.evaluate(() => document.getElementById('btn-save').classList.contains('save-dirty'));
    await scegli(page, "selType = 'port'; selId = 'sw1-1';");
    await pulito();
    const campo = '#props-panel input[placeholder="Gi0/1"]';
    const prima = await page.inputValue(campo);
    await page.click(campo); await page.keyboard.type('digitata dal lettore'); await page.keyboard.press('Tab');
    assert.strictEqual(await page.inputValue(campo), prima, 'la tastiera non cambia un campo in sola lettura');
    assert.strictEqual(await sporco(), false, 'digitare nel campo bloccato non sporca il documento');
    await page.evaluate((s) => { document.querySelector(s).readOnly = false; }, campo);     // il blocco visibile aggirato…
    await page.fill(campo, 'scritta di forza'); await page.press(campo, 'Tab');
    await page.waitForTimeout(300);
    assert.strictEqual(await sporco(), false, '…e la GUARDIA ferma l\'evento: il documento resta pulito');
    assert.deepStrictEqual(await page.evaluate(() => JSON.stringify(state.ports['sw1-1'])), JSON.stringify({ ifName: 'Gi0/1' }), 'la porta non e\' cambiata');
    // un bottone di scrittura riacceso a forza: «Elimina» dell'apparato
    await scegli(page, "selType = 'node'; selId = 'pcA';");
    page.on('dialog', (d) => d.accept().catch(() => {}));
    const prima2 = await page.evaluate(() => state.nodes.length);
    await page.evaluate(() => { const b = document.querySelector('#props-panel [data-act="node-delete"]'); b.disabled = false; b.classList.remove('viewer-locked'); });
    await page.click('#props-panel [data-act="node-delete"]', { force: true });
    await page.waitForTimeout(300);
    assert.strictEqual(await page.evaluate(() => state.nodes.length), prima2, 'il bottone «Elimina» riacceso a forza NON elimina: la guardia lo ferma');

    // ── 4 · la NAVIGAZIONE e la fisarmonica restano vive e non sporcano ─────────────────────────────────────────
    await scegli(page, "selType = 'node'; selId = 'srv1';");
    await pulito();
    await page.click('#props-panel [data-act="vm-open"]');
    await page.waitForTimeout(200);
    assert.strictEqual(await page.evaluate(() => selType), 'vm', '«Apri la scheda della VM» funziona per un visualizzatore');
    await page.click('#props-panel [data-act="vm-back"]');
    await page.waitForTimeout(200);
    assert.strictEqual(await page.evaluate(() => selType), 'node', '«Torna all\'apparato» funziona');
    const aperte = await page.evaluate(() => document.querySelectorAll('#props-panel details.props-collapsible[open]').length);
    await page.click('#props-panel [data-act="props-collapse-all"]');
    await page.waitForTimeout(150);
    const chiuse = await page.evaluate(() => document.querySelectorAll('#props-panel details.props-collapsible[open]').length);
    assert.ok(aperte > 0 && chiuse < aperte, '«Comprimi tutto» funziona (' + aperte + ' → ' + chiuse + ')');
    assert.strictEqual(await sporco(), false, 'navigare e stringere le sezioni non sporca il documento');
    // l'ASPETTO: un bottone bloccato si VEDE spento, uno vivo no, e la riga «Sola lettura» e' disegnata (non solo presente nel DOM)
    await scegli(page, 'selType = null; selId = null;');
    const aspetto = await page.evaluate(() => {
      const el = (s) => document.querySelector(s);
      const op = (s) => { const e = el(s); return e ? +getComputedStyle(e).opacity : null; };
      const nota = el('#props-panel .props-readonly-note');
      return { spento: op('#props-panel [data-act="nets-add"]'), spento2: op('#props-panel [data-act="vlan-clear-all"]'), vivo: op('#props-panel [data-act="props-expand-all"]'),
        notaVisibile: !!nota && nota.getBoundingClientRect().height > 10 && getComputedStyle(nota).display !== 'none' };
    });
    assert.ok(aspetto.spento !== null && aspetto.spento <= 0.45 && aspetto.spento2 <= 0.45, 'un bottone bloccato appare SPENTO (opacita\' ' + aspetto.spento + ' / ' + aspetto.spento2 + ')');
    assert.strictEqual(aspetto.vivo, 1, 'un bottone consentito resta a piena luce');
    assert.ok(aspetto.notaVisibile, 'la riga «Sola lettura» e\' disegnata, con la sua altezza');
    // TUTTI i bottoni bloccati di un apparato si spengono allo stesso modo (senza la regola, alcuni restavano a piena luce pur essendo inerti)
    // e l'interruttore personalizzato (spunta nascosta) si attenua come componente.
    const toggle = await page.evaluate(() => { const t = document.querySelector('#props-panel .toggle-sw'); return t ? +getComputedStyle(t).opacity : null; });
    assert.ok(toggle !== null && toggle <= 0.5, 'l\'interruttore personalizzato bloccato appare attenuato (opacita\' ' + toggle + ')');
    await scegli(page, "selType = 'node'; selId = 'sw1';");
    const spenti = await page.evaluate(() => Array.from(document.querySelectorAll('#props-panel button:disabled')).map((b) => +getComputedStyle(b).opacity));
    assert.ok(spenti.length >= 5 && Math.max(...spenti) <= 0.45, 'tutti i bottoni bloccati dello switch sono spenti allo stesso modo (' + spenti.length + ' bottoni, la piu\' accesa a ' + Math.max(...spenti) + ')');
    // il testo di un campo si puo' ancora SELEZIONARE e copiare (sola lettura, non disabilitato): l'IP di un PC
    await scegli(page, "selType = 'node'; selId = 'pcA';");
    const copiabile = await page.evaluate(() => { const i = Array.from(document.querySelectorAll('#props-panel input')).find((e) => e.value === '10.0.0.50'); return !!i && i.readOnly && !i.disabled; });
    assert.ok(copiabile, 'l\'IP del PC e\' un campo in sola lettura, non disabilitato: si puo\' selezionare e copiare');

    assert.deepStrictEqual(errs, [], 'nessun errore di pagina/console (visualizzatore): ' + errs.join(' | '));
    await ctx.close();
  } finally {
    await browser.close().catch(() => {});
    await srv.close();
  }
});

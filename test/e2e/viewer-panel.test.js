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
    { id: 'sw1', type: 'switch', x: 120, y: 120, name: 'SW-Core', ports: 8, ip: '10.0.0.2', brand: 'Cisco', frontPanel: { separateSfp: true, sfpCount: 2 } },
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
    if (e.hasAttribute('data-panel-nav') && !act) return;   // i pulsanti dei riquadri (e «indietro»): spostano la vista, non scrivono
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
  await page.addInitScript(() => localStorage.setItem('infranet.palette.strip.v1', '0'));   // si prova con la libreria intera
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
      ['una porta con alloggiamento SFP (il campo «Modulo inserito»)', "selType = 'port'; selId = 'sw1-7';"],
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
    // «Il documento e' cambiato?» si misura sullo STATO, non sul segnale «modificato»: per un visualizzatore `markDirty` tace (non puo'
    // salvare), quindi quel segnale non proverebbe piu' niente. La vista (pan/zoom) non e' una modifica del progetto: resta fuori.
    let base;
    const stato = () => page.evaluate(() => JSON.stringify(state, (k, v) => (k === 'floorView' || k === 'rackView') ? undefined : v));
    const pulito = async () => { base = await stato(); };
    const sporco = async () => (await stato()) !== base;
    await scegli(page, "selType = 'port'; selId = 'sw1-1';");
    await pulito();
    await page.click('#props-panel .ptile[data-area="port"]');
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
    // «Modulo inserito» sulla porta SFP: c'e', e' spento, e la GUARDIA ferma la scelta anche se lo si riaccende a forza
    await scegli(page, "selType = 'port'; selId = 'sw1-7';");
    await page.click('#props-panel .ptile[data-area="port"]');
    const tx = '#props-panel select[data-change="port-transceiver"]';
    assert.strictEqual(await page.evaluate((s) => { const e = document.querySelector(s); return !!e && e.disabled; }, tx), true, 'il campo «Modulo inserito» c\'e\' ed e\' spento per un visualizzatore');
    await pulito();
    await page.evaluate((s) => { document.querySelector(s).disabled = false; }, tx);
    await page.selectOption(tx, 'copper');
    await page.waitForTimeout(300);
    assert.strictEqual(await sporco(), false, '…e la GUARDIA ferma la scelta: il documento resta pulito');
    assert.strictEqual(await page.evaluate(() => 'transceiver' in (state.ports['sw1-7'] || {})), false, 'nessun modulo scritto');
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
    // i riquadri sono navigazione: un visualizzatore li apre, torna indietro, e la testata non copre la riga «Sola lettura»
    await page.click('#props-panel .ptile[data-area="vm"]');
    assert.ok(await page.evaluate(() => document.querySelector('#props-panel .props-readonly-note').getBoundingClientRect().bottom <= document.querySelector('#props-panel .props-selected-title').getBoundingClientRect().top + 1), 'la riga «Sola lettura» resta intera sopra la testata');
    await page.click('#props-panel [data-act="vm-open"]');
    await page.waitForTimeout(200);
    assert.strictEqual(await page.evaluate(() => selType), 'vm', '«Apri la scheda della VM» funziona per un visualizzatore');
    await page.click('#props-panel [data-act="vm-back"]');
    await page.waitForTimeout(200);
    assert.strictEqual(await page.evaluate(() => selType), 'node', '«Torna all\'apparato» funziona');
    await page.click('#props-panel .ptile-back');
    assert.strictEqual(await page.locator('#props-panel .ptile[data-area="vm"]').isVisible(), true, '«Indietro» torna al riepilogo');
    assert.strictEqual(await sporco(), false, 'navigare fra i riquadri non sporca il documento');
    // l'ASPETTO: un bottone bloccato si VEDE spento, uno vivo no, e la riga «Sola lettura» e' disegnata (non solo presente nel DOM)
    await scegli(page, 'selType = null; selId = null;');
    const aspetto = await page.evaluate(() => {
      const el = (s) => document.querySelector(s);
      const op = (s) => { const e = el(s); return e ? +getComputedStyle(e).opacity : null; };
      const nota = el('#props-panel .props-readonly-note');
      return { spento: op('#props-panel [data-act="nets-add"]'), spento2: op('#props-panel [data-act="vlan-clear-all"]'), vivo: op('#props-panel .ptile'),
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

// ============================================================
// PLANIMETRIA E RACK: lo stesso gesto, con l'amministratore CAMBIA il progetto, con un visualizzatore NO
// ============================================================
// Il pannello e' solo una parte: sulla planimetria un visualizzatore trascinava gli apparati, ne aggiungeva dalla libreria, li
// cancellava con Canc (senza una domanda), annullava, apriva il menu del rack. Nulla partiva verso il server, ma il documento
// in memoria cambiava. Ogni gesto qui si fa DUE volte sullo stesso banco: con l'amministratore (deve cambiare lo stato — cosi'
// si sa che il gesto funziona davvero) e con un visualizzatore (non deve cambiare niente). La vista (pan/zoom) non e' una
// modifica: resta fuori dal confronto e deve continuare a funzionare.
const SEME_PIANTA = () => {
  setLang('it');
  state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
  state.nodes.length = 0; state.links.length = 0; state.ports = {};
  state.racks = [{ id: 'rk1', name: 'Rack 1', sizeU: 42, x: 560, y: 360 }]; state.currentRack = 'rk1';
  state.nodes.push(
    { id: 'room1', type: 'room', x: 60, y: 320, w: 240, h: 170, name: 'Sala' },
    { id: 'pcA', type: 'pc', x: 120, y: 120, name: 'PC-A', ip: '10.0.0.50', ports: 1 },
    { id: 'pcB', type: 'pc', x: 360, y: 120, name: 'PC-B', ip: '10.0.0.51', ports: 1 },
    { id: 'sw1', type: 'switch', rackU: 40, sizeU: 1, ports: 8, name: 'SW-1', rackId: 'rk1' },
    { id: 'sw2', type: 'switch', rackU: 30, sizeU: 1, ports: 8, name: 'SW-2', rackId: 'rk1' },
  );
  state.links.push({ id: 'l1', src: 'sw1-1', dst: 'sw2-1' });
  selType = null; selId = null;
  // La VISTA riparte da zero: un gesto di panoramica fatto prima (anche da un visualizzatore, che scorre la vista al posto di spostare
  // un apparato) lascia la trasformazione nel DOM, e senza questo il gesto dopo cercherebbe un bersaglio che non sta piu' li'.
  state.floorView = { x: 0, y: 0, zoom: 1 }; state.rackView = { zoom: 1 };
  if (typeof updateTransforms === 'function') updateTransforms();
  if (typeof _invalidateIdx === 'function') _invalidateIdx();
  renderAll();
};

// I gesti. Ognuno riceve la pagina; `cambia` dice se con l'amministratore lo stato DEVE cambiare.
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
  return { x: b.x + b.width / 2, y: b.y + b.height / 2, b };
};
const trascina = async (page, da, dx, dy) => { await page.mouse.move(da.x, da.y); await page.mouse.down(); await page.mouse.move(da.x + dx, da.y + dy, { steps: 10 }); await page.mouse.up(); };
const GESTI = [
  { nome: 'trascinare un PC sulla planimetria', cambia: true, fa: async (p) => { const c = await centro(p, '.floor-node[data-id="pcA"]'); await trascina(p, c, 150, 90); } },
  { nome: "trascinare l'icona del rack sulla planimetria", cambia: true, fa: async (p) => { const c = await centro(p, '.floor-rack[data-rackid="rk1"]'); await trascina(p, c, -120, -60); } },
  { nome: 'ridimensionare una stanza dalla maniglia', cambia: true, fa: async (p) => {
    await p.evaluate(() => { selType = 'node'; selId = 'room1'; renderAll(); });
    const c = await centro(p, '[data-id="room1"] .resize-handle'); await trascina(p, c, 60, 50); } },
  { nome: 'portare un elemento dalla libreria sulla planimetria', cambia: true, fa: async (p) => { await p.dragAndDrop('.equip-item[data-type="webcam"]', '#floorplan', { targetPosition: { x: 520, y: 220 } }); } },
  { nome: 'portare uno switch dalla libreria nel rack', cambia: true, fa: async (p) => {
    await p.click('#tab-rack').catch(() => {});
    await p.dragAndDrop('.equip-item[data-type="switch"]', '#rack-chassis', { targetPosition: { x: 150, y: 400 } }); } },
  { nome: 'Canc su un apparato scelto', cambia: true, fa: async (p) => { await p.evaluate(() => { selType = 'node'; selId = 'pcB'; renderAll(); }); await p.keyboard.press('Delete'); } },
  { nome: 'Canc su un cavo scelto', cambia: true, fa: async (p) => { await p.evaluate(() => { selType = 'link'; selId = 'l1'; renderAll(); }); await p.keyboard.press('Delete'); } },
  { nome: 'collegare due porte col tasto destro', cambia: true, fa: async (p) => {
    const a = await centro(p, '.floor-node[data-id="pcA"] [data-pid]'), b = await centro(p, '.floor-node[data-id="pcB"] [data-pid]');
    await p.mouse.click(a.x, a.y, { button: 'right' }); await p.mouse.click(b.x, b.y, { button: 'right' }); } },
  { nome: 'spostare un apparato dentro il rack', cambia: true, fa: async (p) => {
    await p.click('#tab-rack').catch(() => {});
    const c = await centro(p, '.rack-device[data-id="sw1"]'); await trascina(p, { x: c.b.x + 5, y: c.y }, 0, 120); } },   // dal bordo sinistro: il centro e' coperto da un LED di porta
  // Annulla ha un punto da annullare solo se prima qualcuno ha modificato: `prepara` lo crea (pushHistory + una modifica) PRIMA della
  // foto di partenza, quindi il confronto misura solo cio' che fa il tasto. Senza, un Ctrl+Z a vuoto passerebbe anche senza la guardia.
  { nome: 'Annulla da tastiera', cambia: true,
    prepara: async (p) => { await p.evaluate(() => { pushHistory(); state.nodes.find((n) => n.id === 'pcA').name = 'PC-rinominato'; markDirty(); }); },
    fa: async (p) => { await p.keyboard.press('Control+z'); } },
];

test('E2E planimetria e rack: lo stesso gesto cambia il progetto per un amministratore, NON per un visualizzatore', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const A = await apri(browser, srv, 'admin');
    const V = await apri(browser, srv, 'viewer');
    for (const { page } of [A, V]) page.on('dialog', (d) => d.accept().catch(() => {}));
    const stato = (p) => p.evaluate(() => JSON.stringify(state, (k, v) => (k === 'floorView' || k === 'rackView') ? undefined : v));
    const rimetti = async (p) => { await p.evaluate(SEME_PIANTA); await p.click('#tab-props').catch(() => {}); await p.waitForTimeout(150); };

    // ── 0 · il segno e la libreria: un visualizzatore li vede spenti, un amministratore no ─────────────────────
    const aspetto = (p) => p.evaluate(() => ({
      segno: (document.querySelector('#modern-subbar .msb-ro') || {}).textContent || null,
      libreriaFerma: Array.from(document.querySelectorAll('.equip-item')).every((e) => e.getAttribute('draggable') === 'false' && e.classList.contains('viewer-off')),
      libreriaLibera: Array.from(document.querySelectorAll('.equip-item')).every((e) => e.getAttribute('draggable') === 'true'),
      spenti: Array.from(document.querySelectorAll('.viewer-off[data-act]')).map((e) => e.getAttribute('data-act')),
      undoOff: (() => { const b = document.getElementById('btn-undo'); return !!b && b.classList.contains('viewer-off') && b.disabled; })(),
      opacita: (() => { const e = document.querySelector('.equip-item'); return e ? +getComputedStyle(e).opacity : null; })(),
    }));
    await rimetti(A.page); await rimetti(V.page);
    const av = await aspetto(V.page), aa = await aspetto(A.page);
    assert.match(av.segno || '', /Sola lettura/, 'un visualizzatore vede «Sola lettura» accanto al percorso, anche col pannello chiuso');
    assert.strictEqual(aa.segno, null, 'un amministratore non lo vede');
    assert.ok(av.libreriaFerma && av.opacita <= 0.45, "la libreria di un visualizzatore e' ferma e spenta (opacita' " + av.opacita + ')');
    assert.ok(aa.libreriaLibera && aa.spenti.length === 0, "la libreria e i comandi di un amministratore sono quelli di sempre");
    assert.ok(av.undoOff && ['rack-add', 'project-delete', 'disc-open', 'impexp-import-csv'].every((a) => av.spenti.includes(a)), 'Annulla, rack, progetti, Scopri e importazioni sono spenti: ' + av.spenti.length + ' comandi');

    // ── 1 · ogni gesto, due volte ───────────────────────────────────────────────────────────────────────────
    for (const g of GESTI) {
      await rimetti(A.page);
      if (g.prepara) await g.prepara(A.page);
      const a0 = await stato(A.page);
      await g.fa(A.page); await A.page.waitForTimeout(350);
      const a1 = await stato(A.page);
      if (g.cambia) assert.notStrictEqual(a1, a0, g.nome + ": con l'AMMINISTRATORE il gesto deve cambiare il progetto (altrimenti il test non prova niente)");

      await rimetti(V.page);
      if (g.prepara) await g.prepara(V.page);
      const v0 = await stato(V.page);
      await g.fa(V.page); await V.page.waitForTimeout(350);
      assert.strictEqual(await stato(V.page), v0, g.nome + ': con un VISUALIZZATORE il progetto NON deve cambiare');
    }

    // ── 2 · i comandi di scrittura dell'ossatura, cliccati a forza: nessuna finestra, nessun cambiamento ────────────
    await rimetti(V.page);
    const spenti = Array.from(new Set(await V.page.evaluate(() => Array.from(document.querySelectorAll('.viewer-off[data-act]')).map((e) => e.getAttribute('data-act'))))).filter((a) => a !== 'project-save');
    assert.ok(spenti.length >= 30, 'i comandi spenti sono tanti: ' + spenti.length);
    const v0 = await stato(V.page);
    for (const act of spenti) {
      await V.page.evaluate((a) => { document.querySelectorAll('[data-act="' + a + '"]').forEach((e) => { e.disabled = false; }); }, act);
      await V.page.click('[data-act="' + act + '"]', { force: true, timeout: 2000 }).catch(() => {});
      await V.page.waitForTimeout(40);
      const finestre = await V.page.evaluate(() => document.querySelectorAll('.tool-modal-overlay.open, .tool-modal-overlay[style*="flex"], #modal-overlay.open, .drift-overlay').length);
      assert.strictEqual(finestre, 0, '«' + act + '» a forza non deve aprire nessuna finestra');
      await V.page.keyboard.press('Escape');
    }
    assert.strictEqual(await stato(V.page), v0, "dopo tutti i comandi cliccati a forza il progetto e' identico");

    // ── 3 · cio' che a un visualizzatore DEVE restare: selezionare, aprire, panoramica, zoom, rack ───────────────
    await rimetti(V.page);
    const c = await centro(V.page, '.floor-node[data-id="pcA"]');
    await V.page.mouse.click(c.x, c.y);
    assert.strictEqual(await V.page.evaluate(() => selId), 'pcA', 'cliccare un apparato lo seleziona');
    // il click sull'icona del rack lo apre ancora (prima dello zoom: dopo la rotellina l'icona non sta piu' dove la si cerca)
    await rimetti(V.page);
    const r = await centro(V.page, '.floor-rack[data-rackid="rk1"]'); await V.page.mouse.click(r.x, r.y); await V.page.waitForTimeout(250);
    const tabAttiva = (p) => p.evaluate(() => ({ rack: (document.getElementById('tab-rack') || {}).className, props: (document.getElementById('tab-props') || {}).className, scheda: typeof _rightTab !== 'undefined' ? _rightTab : null }));
    const viewerTab = await tabAttiva(V.page);
    await rimetti(A.page); const ra = await centro(A.page, '.floor-rack[data-rackid="rk1"]'); await A.page.mouse.click(ra.x, ra.y); await A.page.waitForTimeout(250);
    const adminTab = await tabAttiva(A.page);
    assert.ok(/rack/.test(String(viewerTab.scheda)), "un click sull'icona del rack apre la scheda Rack (visualizzatore: " + JSON.stringify(viewerTab) + ' · amministratore: ' + JSON.stringify(adminTab) + ')');
    const vista0 = await V.page.evaluate(() => ({ x: state.floorView.x, y: state.floorView.y, z: state.floorView.zoom }));
    await V.page.mouse.move(700, 560); await V.page.mouse.down(); await V.page.mouse.move(780, 610, { steps: 6 }); await V.page.mouse.up();
    await V.page.mouse.move(700, 500); await V.page.mouse.wheel(0, -300); await V.page.waitForTimeout(200);
    const vista1 = await V.page.evaluate(() => ({ x: state.floorView.x, y: state.floorView.y, z: state.floorView.zoom }));
    assert.ok(vista1.x !== vista0.x || vista1.y !== vista0.y, 'la panoramica della mappa funziona');
    assert.notStrictEqual(vista1.z, vista0.z, 'lo zoom con la rotellina funziona');
    // un trascinamento che parte DA un apparato non lo sposta: scorre la vista (come col dito)
    await rimetti(V.page);
    const p0 = await V.page.evaluate(() => ({ x: state.nodes.find((n) => n.id === 'pcA').x, vx: state.floorView.x }));
    const c2 = await centro(V.page, '.floor-node[data-id="pcA"]'); await trascina(V.page, c2, 140, 80); await V.page.waitForTimeout(200);
    const p1 = await V.page.evaluate(() => ({ x: state.nodes.find((n) => n.id === 'pcA').x, vx: state.floorView.x }));
    assert.strictEqual(p1.x, p0.x, "l'apparato non si sposta");
    assert.notStrictEqual(p1.vx, p0.vx, 'ma il gesto scorre la vista');
    const vErr = V.errs.concat(A.errs);
    assert.deepStrictEqual(vErr, [], 'nessun errore di pagina/console: ' + vErr.join(' | '));
    await A.ctx.close(); await V.ctx.close();
  } finally {
    await browser.close().catch(() => {});
    await srv.close();
  }
});

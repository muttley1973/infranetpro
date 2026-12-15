'use strict';
// ============================================================
// Etichette dei dispositivi (src/app-declarations.js): la posizione scritta nel campo che l'apparato gia' ha. Il lavoro si fa nello spazio che si
// apre cliccando la riga «Posizione» della Dashboard → Ripristinabilità, senza finestre: UNA volta «Etichetta gli apparati» (tre passi), ogni giorno
// «Applica» / «Ignora» sull'apparato che dice un altro posto. I nomi sono fissi (stanza, rack, unita'); la scheda dell'apparato la legge a pezzi.
// ============================================================
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

const _launch = async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  const page = await (await browser.newContext({ viewport: { width: 1500, height: 1000 } })).newPage();
  const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(srv.baseURL);
  await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
  await page.waitForLoadState('networkidle');
  return { srv, browser, page, errs };
};
// Si arriva al lavoro come ci arriva una persona: Dashboard → Ripristinabilità → riga «Posizione» (il dettaglio resta aperto da una volta all'altra:
// se c'e' gia', il clic sulla riga lo chiuderebbe).
const apri = async (page) => {
  await page.evaluate(() => { try { localStorage.setItem('infranet.ov.lens', 'recovery'); } catch (_) { /* niente */ } if (!document.body.classList.contains('view-overview')) document.getElementById('btn-overview').click(); else renderOverview(); });
  if (!await page.evaluate(() => !!document.querySelector('#overview .ov-detail.is-open[data-for="recovery:drLocation"]'))) await page.click('#overview .ov-r[data-key="drLocation"]');
  await page.waitForSelector('#overview .ov-detail.is-open[data-for="recovery:drLocation"]');
};
// La Dashboard si ridisegna dopo un attimo (debounce): si aspetta che dica quello che deve.
const aspetta = (page, fn, arg) => page.waitForFunction(fn, arg, { timeout: 8000 });
const stato = (page, nodi, extra) => page.evaluate(({ nodi, extra }) => {
  state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
  Object.assign(state, Object.assign({ racks: [{ id: 'r1', name: 'Rack A', sizeU: 42 }], currentRack: 'r1', nodes: nodi, links: [], ports: {} }, extra || {}));
  _invalidateIdx(); _renderAllNow(); selType = null; selId = null; window._propsExplicit = false; renderProps();
}, { nodi, extra });
const mk = (id, name, loc, extra) => Object.assign({ id, type: 'switch', name, ports: 8, sizeU: 1, ip: '10.0.0.' + id.replace(/\D/g, ''), brand: 'Cisco', integration: { driver: 'snmp-v2c', system: loc === undefined ? undefined : { sysLocation: loc } } }, extra || {});
const stanza = (id, name, x, y, w, h) => ({ id, type: 'room', name, x, y, w, h });
// «Righe CLI» di un apparato: si copiano negli appunti (finti, qui) e si leggono da li'.
const copiato = (page, nid) => page.evaluate(async (id) => {
  window.__copiato = null; Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (t) => { window.__copiato = t; } } });
  document.querySelector('#overview [data-act="decl-copy"][data-nid="' + id + '"]').click(); await new Promise((r) => setTimeout(r, 150));
  return window.__copiato;
}, nid);
// I file si leggono dal Blob che l'app scarica.
const file = (page, act) => page.evaluate(async (a) => {
  const got = {}; const orig = URL.createObjectURL;
  URL.createObjectURL = (b) => { b.text().then((t) => { got.t = t; }); return orig(b); };
  document.querySelector('#overview [data-act="' + a + '"]').click(); await new Promise((r) => setTimeout(r, 150));
  URL.createObjectURL = orig; return got.t;
}, act);

test('Etichetta: l\'esempio e\' una riga VERA (con la stanza che contiene il rack), la scheda dell\'apparato la legge a pezzi, e non c\'e\' nessuna finestra', { skip: SKIP }, async () => {
  const { srv, browser, page, errs } = await _launch();
  try {
    await stato(page, [
      stanza('room1', 'Server Room', 0, 0, 400, 400),
      mk('n1', 'SW1', 's=CED; r=Rack A; u=12; resp=mario | Sede Milano', { rackId: 'r1', rackU: 12 }),
      mk('n2', 'SW2', 'PNET-LAB', { rackId: 'r1', rackU: 20 }),
      mk('n3', 'SW3', '"s=LAB; piano=2"'),
    ], { racks: [{ id: 'r1', name: 'Rack A', sizeU: 42, x: 100, y: 100 }] });
    await apri(page);

    // 1) il pannello sta DENTRO il dettaglio della riga; il primo passo e' un esempio vero: il primo apparato in un rack, con la stanza che lo contiene
    const p = await page.evaluate(() => ({
      dentro: !!document.querySelector('#overview .ov-detail.is-open .ov-decl .da-panel'),
      esempio: document.querySelector('#overview .da-step .decl-ex code').textContent,
      passi: [...document.querySelectorAll('#overview .da-step-h b')].map((b) => b.textContent),
      finestra: !!document.getElementById('declalign-overlay'),
    }));
    assert.equal(p.dentro, true); assert.equal(p.esempio, 's=Server Room; r=Rack A; u=12');
    assert.deepEqual(p.passi, ['Come si scrive', 'Cosa scrivo']);
    assert.equal(p.finestra, false, 'niente finestra');
    // n1 dice rack e unita' giusti ma un'altra stanza (CED, mentre la pianta dice Server Room): la riga la completa, e il pannello lo dice
    assert.match(await page.evaluate(() => document.querySelectorAll('#overview .da-step')[1].textContent), /1 dicono già rack e unità, ma la riga va completata/);

    // 2) la scheda dell'apparato legge l'etichetta a pezzi (nomi fissi, parole dell'interfaccia); il testo fuori formato resta com'e'; una chiave sconosciuta e' tratteggiata
    const c1 = await page.evaluate(() => {
      selType = 'node'; selId = 'n1'; window._propsExplicit = true; renderProps();
      return { chips: [...document.querySelectorAll('.decl-chip')].map((c) => c.textContent.replace(/\s+/g, ' ').trim()), unk: [...document.querySelectorAll('.decl-chip.unk')].map((c) => c.textContent.replace(/\s+/g, ' ').trim()), free: (document.querySelector('.decl-free') || {}).textContent };
    });
    assert.deepEqual(c1.chips, ['Stanza CED', 'Rack Rack A', 'Unità 12', 'resp mario'], 'resp non e\' un nome dell\'etichetta: si vede, tratteggiato');
    assert.deepEqual(c1.unk, ['resp mario']); assert.equal(c1.free, 'Sede Milano');
    assert.equal(await page.evaluate(() => { selId = 'n2'; renderProps(); return document.querySelectorAll('.decl-chip').length; }), 0, 'PNET-LAB non e\' nel formato: nessun pezzo');

    // 3) l'apparato dice una STANZA diversa da quella della planimetria: lo si segnala nella scheda, senza fare un disaccordo
    const c3 = await page.evaluate(() => { selId = 'n1'; renderProps(); return [...document.querySelectorAll('.decl-cen')].map((e) => e.textContent).join('|'); });
    assert.match(c3, /planimetria dice stanza «Server Room»|floor plan says room "Server Room"/);
    assert.deepEqual(errs, [], 'nessun errore di pagina');
  } finally { await browser.close(); await srv.close(); }
});

test('Una volta: tre passi, i file solo per i PRONTI, i costruttori per gruppo, «Non porta etichetta» e la barra', { skip: SKIP }, async () => {
  const { srv, browser, page, errs } = await _launch();
  try {
    await stato(page, [
      mk('sw1', 'SW-CISCO', 'PNET', { brand: 'Cisco', rackId: 'r1', rackU: 5 }),
      mk('sw2', 'SW-ARISTA', 'x', { brand: 'Arista', rackId: 'r1', rackU: 7 }),
      mk('f1', 'FW-1', 'lab', { brand: 'Fortinet', rackId: 'r1', rackU: 10 }),
      mk('f2', 'FW-2', 'lab', { brand: 'Fortinet', rackId: 'r1', rackU: 12 }),
      mk('v1', 'VYOS1', '', { brand: 'VyOS', rackId: 'r1', rackU: 14 }),
      mk('a1', 'SW-OK', 'r=Rack A; u=20', { brand: 'Aruba', rackId: 'r1', rackU: 20 }),
    ]);
    await apri(page);

    // 1) cosa scrivo: quanti sono pronti e quanti da sistemare; «Vedi cosa scrivo» mostra «ora dice → scriverò» solo per i pronti
    const s = await page.evaluate(() => ({
      somma: document.querySelectorAll('#overview .da-step')[1].querySelector('.decl-cen').textContent,
      gruppi: [...document.querySelectorAll('#overview .da-g')].map((g) => g.querySelector('.da-g-n').textContent),
      barra: document.querySelector('#overview .da-prog span').textContent,
    }));
    assert.match(s.somma, /^5 apparati non dicono dove sono: 2 pronti, 3 da sistemare/);
    assert.deepEqual(s.gruppi, ['Fortinet (2)', 'VyOS'], 'uno per costruttore, non uno per apparato');
    assert.match(s.barra, /^1 di 6 dicono dove sono/);
    const prev = await page.evaluate(() => { document.querySelector('#overview .da-more > summary').click(); return [...document.querySelectorAll('#overview .da-prow:not(.da-prow-head)')].map((r) => [...r.children].map((c) => c.textContent)); });
    // «ora dice» non indovina cosa sia «x» o «PNET» (stanza? apparato? porta?): dice solo che e' testo libero, che resta dopo il «|»
    assert.deepEqual(prev, [['SW-ARISTA', 'xtesto libero, resta dopo il |', 'r=Rack A; u=7|1/239', ' Righe CLI'], ['SW-CISCO', 'PNETtesto libero, resta dopo il |', 'r=Rack A; u=5|4/239', ' Righe CLI']], 'TUTTI i pronti, non i primi cinque; ognuno con le sue righe CLI');
    assert.match(await page.evaluate(() => document.querySelector('#overview .da-prow-head').children[1].textContent), /Campo posizione, ora/);

    // 2) «Righe CLI» e' PER APPARATO (complete: modo configurazione, la riga, salvataggio); Ansible e CSV sono per tutti i pronti. InfraNet non scrive sugli apparati
    assert.equal(await copiato(page, 'sw1'), 'configure terminal\nsnmp-server location r=Rack A; u=5 | PNET\nend\nwrite memory');
    assert.equal(await copiato(page, 'sw2'), 'configure terminal\nsnmp-server location r=Rack A; u=7 | x\nend\nwrite memory');
    assert.equal(await page.evaluate(() => document.querySelectorAll('#overview [data-act="declwb-cli"]').length), 0, 'non c\'e\' un file CLI per tutti');

    // 2b) il testo libero (dopo il |) si SCRIVE per apparato, fino a riempire lo spazio utile (255 meno le etichette); il contatore dice quanto resta
    const sel = '#overview .da-pfree[data-nid="sw1"]';
    assert.deepEqual(await page.evaluate((q) => { const i = document.querySelector(q); return { v: i.value, max: i.maxLength, cnt: i.parentElement.querySelector('.da-pcount').textContent }; }, sel), { v: 'PNET', max: 239, cnt: '4/239' });
    await page.locator(sel).fill('Sede Milano, sala A');
    assert.equal(await page.evaluate((q) => document.querySelector(q).parentElement.querySelector('.da-pcount').textContent, sel), '19/239', 'il contatore si muove mentre scrivi');
    await page.locator(sel).blur();
    assert.equal(await page.evaluate(() => nodeById('sw1').locationNote), 'Sede Milano, sala A', 'sta nell\'apparato del progetto');
    assert.equal(await copiato(page, 'sw1'), 'configure terminal\nsnmp-server location r=Rack A; u=5 | Sede Milano, sala A\nend\nwrite memory');
    assert.match(await file(page, 'declwb-ansible'), /"sw1": "r=Rack A; u=5 \| Sede Milano, sala A"/);
    // piu' di quanto ci sta non si scrive; e riportarlo a quello che l'apparato gia' dice toglie la scelta
    await page.locator(sel).fill('x'.repeat(300)); await page.locator(sel).blur();
    assert.equal(await page.evaluate(() => nodeById('sw1').locationNote.length), 239, 'il tetto e\' lo spazio utile');
    await page.locator(sel).fill('PNET'); await page.locator(sel).blur();
    assert.equal(await page.evaluate(() => 'locationNote' in nodeById('sw1')), false, 'uguale a quello che l\'apparato dice: nessuna scelta da ricordare');
    const ans = await file(page, 'declwb-ansible');
    assert.match(ans, /"sw1": "r=Rack A; u=5 \| PNET"/); assert.ok(!/"f1"/.test(ans));
    assert.match(await file(page, 'declwb-csv'), /SW-CISCO;10\.0\.0\.1;Cisco IOS/);

    // 3) «Non porta etichetta» toglie tutto il gruppo dal lavoro (e lo ricorda nel progetto); la barra si ricalcola; «Annulla» lo rimette
    const off = await page.evaluate(() => { document.querySelector('#overview [data-act="decl-nolabel"]').click(); return JSON.parse(JSON.stringify(state.declarations)); });
    assert.deepEqual(off, { noLabel: ['f1', 'f2'] });
    await aspetta(page, () => /^1 di 4 dicono/.test(document.querySelector('#overview .da-prog span').textContent));
    assert.match(await page.evaluate(() => document.querySelectorAll('#overview .da-step')[1].querySelector('.decl-cen').textContent), /^3 apparati non dicono dove sono: 2 pronti, 1 da sistemare/);
    assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#overview .da-g')].map((g) => [g.querySelector('.da-g-n').textContent, g.classList.contains('da-g-off')])), [['VyOS', false], ['Fortinet (2)', true]]);
    await page.evaluate(() => document.querySelector('#overview [data-act="decl-nolabel-undo"]').click());
    await aspetta(page, () => /^1 di 6 dicono/.test(document.querySelector('#overview .da-prog span').textContent));
    assert.equal(await page.evaluate(() => state.declarations), undefined, 'annullato: niente resta nel progetto');
    // ...e Annulla (Ctrl+Z) fa un passo, come ogni cosa che cambia il progetto
    await page.evaluate(() => { document.querySelector('#overview [data-act="decl-nolabel"]').click(); });
    assert.deepEqual(await page.evaluate(() => state.declarations.noLabel), ['f1', 'f2']);
    await page.evaluate(() => document.getElementById('btn-undo').click());
    assert.equal(await page.evaluate(() => state.declarations), undefined);
    assert.deepEqual(errs, [], 'nessun errore di pagina');
  } finally { await browser.close(); await srv.close(); }
});

test('Ogni giorno: «Applica» e «Ignora» sulla riga dell\'apparato che dice un altro posto, senza finestre e senza avvisi', { skip: SKIP }, async () => {
  const { srv, browser, page, errs } = await _launch();
  try {
    await stato(page, [
      mk('sw1', 'SW-CORE', 'r=Rack A; u=12 | Sede Milano', { rackId: 'r2', rackU: 5 }),   // i due dicono cose diverse
      mk('sw2', 'SW-OK', 'r=Rack A; u=20', { rackId: 'r1', rackU: 20 }),                  // allineato: non compare
      mk('sw3', 'SW-NUOVO', 'r=Rack Nuovo; u=3'),                                         // il progetto non lo colloca: «lo dice l'apparato»
    ], { racks: [{ id: 'r1', name: 'Rack A', sizeU: 42 }, { id: 'r2', name: 'Rack B', sizeU: 42 }] });
    await apri(page);
    const elenco = () => page.evaluate(() => [...document.querySelectorAll('#overview .ov-detail.is-open li')].map((li) => ({
      nome: li.querySelector('.ov-go span').textContent, testo: li.textContent.replace(/\s+/g, ' ').trim(),
      azioni: [...li.querySelectorAll('.ov-acts button')].map((b) => b.dataset.act),
    })));

    // 1) l'elenco: A → B, e le azioni. SW-CORE ne ha due; SW-NUOVO solo «Applica» (non c'e' un posto del progetto da tenere)
    const l1 = await elenco();
    assert.deepEqual(l1.map((x) => x.nome), ['SW-CORE', 'SW-NUOVO']);
    assert.match(l1[0].testo, /Rack B · U 5 → Rack A · U 12/);
    assert.deepEqual(l1[0].azioni, ['decl-adopt', 'decl-ignore']); assert.deepEqual(l1[1].azioni, ['decl-adopt']);
    assert.equal(await page.evaluate(() => !!document.getElementById('declalign-overlay')), false, 'nessuna finestra');

    // 2) «Ignora»: il progetto resta com'e'; il disaccordo non si ripropone finche' l'apparato dice lo STESSO posto
    await page.click('#overview [data-act="decl-ignore"][data-nid="sw1"]');
    const ig = await page.evaluate(() => ({ dich: JSON.parse(JSON.stringify(state.declarations)), rackId: nodeById('sw1').rackId, rackU: nodeById('sw1').rackU }));
    assert.deepEqual(ig.dich, { ignored: { sw1: 'racka#12' } }); assert.deepEqual([ig.rackId, ig.rackU], ['r2', 5]);
    await aspetta(page, () => ![...document.querySelectorAll('#overview .ov-detail.is-open li')].some((li) => /SW-CORE/.test(li.textContent)));
    assert.deepEqual((await elenco()).map((x) => x.nome), ['SW-NUOVO']);

    // 3) se l'apparato dice un posto NUOVO, il disaccordo torna
    await page.evaluate(() => { nodeById('sw1').integration.system.sysLocation = 'r=Rack A; u=13'; _invalidateIdx(); _renderAllNow(); renderOverview(); });
    await aspetta(page, () => [...document.querySelectorAll('#overview .ov-detail.is-open li')].some((li) => /SW-CORE/.test(li.textContent) && /U 13/.test(li.textContent)));

    // 4) «Applica»: il progetto prende il posto dell'apparato (l'apparato ha vinto), e la riga sparisce
    await page.click('#overview [data-act="decl-adopt"][data-nid="sw1"]');
    assert.deepEqual(await page.evaluate(() => [nodeById('sw1').rackId, nodeById('sw1').rackU]), ['r1', 13]);
    await aspetta(page, () => ![...document.querySelectorAll('#overview .ov-detail.is-open li')].some((li) => /SW-CORE/.test(li.textContent)));

    // 5) «Applica» dove il rack non c'e': lo crea con l'altezza predefinita; Annulla toglie anche il rack creato
    await page.click('#overview [data-act="decl-adopt"][data-nid="sw3"]');
    const a3 = await page.evaluate(() => { const n = nodeById('sw3'), r = state.racks.find((x) => x.id === n.rackId); return { rack: r && { name: r.name, sizeU: r.sizeU }, rackU: n.rackU }; });
    assert.deepEqual(a3, { rack: { name: 'Rack Nuovo', sizeU: 42 }, rackU: 3 });
    assert.deepEqual(await page.evaluate(() => { document.getElementById('btn-undo').click(); return { rackId: nodeById('sw3').rackId || null, nRacks: state.racks.length }; }), { rackId: null, nRacks: 2 });
    assert.deepEqual(errs, [], 'nessun errore di pagina');
  } finally { await browser.close(); await srv.close(); }
});

test('Un posto diverso non e\' ripristinabile: la riga Posizione lo dice, e «Applica» fa salire il conto', { skip: SKIP }, async () => {
  const { srv, browser, page, errs } = await _launch();
  try {
    const serial = (n) => ({ serialNumber: 'SN' + n, backup: { ref: 'x', at: new Date().toISOString() } });
    await stato(page, [
      mk('sw1', 'SW-CORE', 's=CED; r=Rack A; u=12 | Sede Milano', Object.assign({ brand: 'Cisco', rackId: 'r2', rackU: 5 }, serial(1))),
      mk('sw2', 'SW-OK', 'r=Rack A; u=20', Object.assign({ brand: 'Arista', rackId: 'r1', rackU: 20 }, serial(2))),
      mk('sw3', 'SW-NORACK', 'x', { brand: 'Cisco' }),
    ], { racks: [{ id: 'r1', name: 'Rack A', sizeU: 42 }, { id: 'r2', name: 'Rack B', sizeU: 42 }] });
    await apri(page);
    const riga = () => page.evaluate(() => document.querySelector('#overview .ov-r[data-key="drLocation"]').textContent.replace(/\s+/g, ' ').trim());
    assert.match(await riga(), /1 da riverificare|1 to recheck/, 'SW-CORE: il progetto e l\'apparato non dicono lo stesso posto');
    assert.match(await page.evaluate(() => document.querySelector('.ov-dr-big').textContent.replace(/\s+/g, ' ').trim()), /^1/, 'solo SW-OK e\' ripristinabile: SW-CORE ha un posto che si contraddice, SW-NORACK non ne ha');
    await page.click('#overview [data-act="decl-adopt"][data-nid="sw1"]');
    await aspetta(page, () => /^2/.test(document.querySelector('.ov-dr-big').textContent.trim()));
    assert.doesNotMatch(await riga(), /riverificare|recheck/);
    assert.deepEqual(errs, [], 'nessun errore di pagina');
  } finally { await browser.close(); await srv.close(); }
});

test('Righe per altri costruttori: «Scrivila tu» apre la scheda gia\' compilata a meta\', e un costruttore fuori catalogo diventa scrivibile', { skip: SKIP }, async () => {
  const { srv, browser, page, errs } = await _launch();
  try {
    await stato(page, [mk('fg1', 'FW-FORTI', 'PNET', { type: 'firewall', brand: 'Fortinet', model: 'FortiGate 60F', rackId: 'r1', rackU: 5 })], { racks: [{ id: 'r1', name: 'Rack B', sizeU: 42 }] });
    await apri(page);
    const gruppi = () => page.evaluate(() => [...document.querySelectorAll('#overview .da-g .da-g-n')].map((g) => g.textContent));

    // 1) il catalogo non conosce Fortinet: nessuna riga inventata, e nessuna scheda di costruttori finche' nessuno ne ha bisogno
    assert.deepEqual(await gruppi(), ['Fortinet']);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.decl-fam').length), 0);

    // 2) «Scrivila tu»: nasce la scheda con il nome e da cosa si riconosce (il MODELLO, il piu' stretto), e dice cosa manca
    const f1 = await page.evaluate(() => {
      document.querySelector('#overview [data-act="decl-fam-for"][data-nid="fg1"]').click();
      const card = document.querySelector('#overview .decl-fam');
      return { n: document.querySelectorAll('#overview .decl-fam').length, nota: card.textContent, fam: JSON.parse(JSON.stringify(state.declarations.families)), fuoco: document.activeElement && document.activeElement.tagName };
    });
    assert.equal(f1.n, 1); assert.match(f1.nota, /manca una riga con|a line with .* is missing/);
    assert.deepEqual([f1.fam[0].label, f1.fam[0].match, f1.fam[0].lines], ['Fortinet FortiGate 60F', ['fortigate 60f'], []]);
    assert.equal(f1.fuoco, 'TEXTAREA', 'il cursore e\' gia\' nelle righe: e\' l\'unica cosa che manca');

    // 3) le righe: graffe e righe vuote si ripuliscono; l'anteprima mostra come diventa; ora il costruttore e' PRONTO e la riga esce nei file
    const f2 = await page.evaluate(() => {
      const el = document.querySelector('#overview .decl-fam textarea'); el.value = 'config system snmp sysinfo\n\nset location "{testo}" {{x}}\nend'; el.dispatchEvent(new Event('change', { bubbles: true }));
      return { lines: JSON.parse(JSON.stringify(state.declarations.families[0].lines)) };
    });
    assert.deepEqual(f2.lines, ['config system snmp sysinfo', 'set location "{testo}" x', 'end']);
    await aspetta(page, () => /set location "r=Rack B; u=5" x/.test((document.querySelector('#overview .decl-fam .decl-ex') || {}).textContent || ''));
    await aspetta(page, () => !!document.querySelector('#overview [data-act="declwb-ansible"]'));
    assert.equal(await page.evaluate(() => state.declarations.families.length), 1);
    assert.equal(await page.evaluate(() => document.querySelectorAll('#overview .da-g').length), 0, 'non e\' piu\' da sistemare: ha una riga');
    assert.equal(await copiato(page, 'fg1'), 'config system snmp sysinfo\nset location "r=Rack B; u=5 | PNET" x\nend', 'la famiglia tua porta le sue righe com\'e\'');

    // 4) la bozza Ansible la manda con il modulo neutro, e dice che la riga e' tua
    const y = await file(page, 'declwb-ansible');
    assert.match(y, /ansible\.netcommon\.cli_config:/); assert.match(y, /famiglia tua: Fortinet FortiGate 60F/);

    // 5) «Togli» cancella la famiglia e `declarations` non porta piu' famiglie; il costruttore torna da sistemare
    const g = await page.evaluate(() => { document.querySelector('#overview [data-act="decl-fam-del"]').click(); return { famiglie: (state.declarations || {}).families }; });
    assert.equal(g.famiglie, undefined);
    await aspetta(page, () => document.querySelectorAll('#overview .da-g').length === 1);
    assert.deepEqual(errs, [], 'nessun errore di pagina');
  } finally { await browser.close(); await srv.close(); }
});

test('Chiedi all\'assistente la riga: si vede cosa esce, la bozza non vale finche\' non la salvi, e poi e\' una riga come le altre', { skip: SKIP }, async () => {
  // un «provider» finto sul computer: nessuna richiesta esce davvero
  const ricevute = [];
  let risposta = { known: false, lines: [], note: 'si configura solo da web' };
  const llm = require('node:http').createServer((req, res) => { let b = ''; req.on('data', (c) => { b += c; }); req.on('end', () => { ricevute.push(b); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(risposta) } }] })); }); });
  await new Promise((r) => llm.listen(0, '127.0.0.1', r));
  const { srv, browser, page, errs } = await _launch();
  try {
    await page.evaluate(async (port) => {
      await fetch('/api/ai/config', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: true, endpoint: 'http://127.0.0.1:' + port + '/v1', model: 'finto' }) });
    }, llm.address().port);
    await stato(page, [mk('z1', 'SW-SEGRETO', 'PNET', { brand: 'Zyxel', model: 'GS1900-24E', rackId: 'r1', rackU: 5, integration: { driver: 'snmp-v2c', system: { sysLocation: 'PNET', sysDescr: 'SW-SEGRETO fw 2.70 at 10.0.0.9' } } })], { racks: [{ id: 'r1', name: 'Rack B', sizeU: 42 }] });
    await apri(page);
    const clic = (act) => page.click('#overview [data-act="' + act + '"]');

    // 1) prima di inviare si vede tutto quello che esce, e non e' ancora partito niente
    await clic('decl-ask');
    const esce = await page.textContent('#overview .da-ask-out');
    assert.match(esce, /Zyxel · GS1900-24E · fw 2\.70/); assert.ok(!/SEGRETO|10\.0\.0\.9/.test(esce));
    assert.equal(ricevute.length, 0);

    // 2) l'assistente non lo sa: lo dice, e non nasce nessuna riga
    await clic('decl-ask-send');
    await page.waitForFunction(() => /non conosce il comando|does not know the command/.test((document.querySelector('#overview .da-ask') || {}).textContent || ''));
    assert.ok(!/SEGRETO|10\.0\.0\.9|PNET|Rack B/.test(ricevute[0]), 'quello che e\' arrivato al provider e\' quello che si e\' visto');
    assert.equal(await page.evaluate(() => (state.declarations || {}).families), undefined);
    await clic('decl-ask-cancel');

    // 3) stavolta propone: la bozza si vede e si corregge, ma non e' nel progetto e non esce nei file
    risposta = { known: true, lines: ['snmp-server location {testo}'], note: 'salva con write memory' };
    await clic('decl-ask'); await clic('decl-ask-send');
    await page.waitForSelector('#decl-ask-lines');
    const bozza = await page.evaluate(() => ({ righe: document.getElementById('decl-ask-lines').value, match: document.getElementById('decl-ask-match').value, testo: document.querySelector('#overview .da-ask').textContent, fam: (state.declarations || {}).families, file: !!document.querySelector('#overview [data-act="declwb-ansible"]') }));
    assert.deepEqual([bozza.righe, bozza.match], ['snmp-server location {testo}', 'gs1900-24e']);
    assert.match(bozza.testo, /Non è provata|not tested/); assert.match(bozza.testo, /write memory/);
    assert.deepEqual([bozza.fam, bozza.file], [undefined, false], 'una bozza non e\' una riga');

    // 4) una parola che non riconosce l'apparato non si salva, e quello che si e' scritto resta
    await page.fill('#decl-ask-match', 'altro'); await page.fill('#decl-ask-lines', 'snmp-server location "{testo}"');
    await clic('decl-ask-save');
    assert.match(await page.textContent('#overview .da-ask'), /non varrebbe per SW-SEGRETO|would not apply to SW-SEGRETO/);
    assert.equal(await page.inputValue('#decl-ask-lines'), 'snmp-server location "{testo}"');

    // 5) corretta e salvata: e' nel progetto con la sua provenienza, ora e' PRONTO (esce nei file), e la scheda del costruttore lo dice
    await page.fill('#decl-ask-match', 'gs1900'); await clic('decl-ask-save');
    await aspetta(page, () => !!document.querySelector('#overview [data-act="declwb-ansible"]'));
    const fine = await page.evaluate(() => ({ f: JSON.parse(JSON.stringify(state.declarations.families)), ask: !!document.querySelector('#overview .da-ask'), gruppi: document.querySelectorAll('#overview .da-g').length, scheda: document.querySelector('#overview .decl-fam') && document.querySelector('#overview .decl-fam').textContent }));
    assert.equal(fine.f.length, 1);
    assert.deepEqual([fine.f[0].label, fine.f[0].match, fine.f[0].lines, fine.f[0].ai], ['Zyxel GS1900-24E', ['gs1900'], ['snmp-server location "{testo}"'], true]);
    assert.deepEqual([fine.ask, fine.gruppi], [false, 0]);
    assert.match(fine.scheda, /Proposta dall'assistente|Proposed by the assistant/);
    assert.equal(ricevute.length, 2);
    assert.deepEqual(errs, [], 'nessun errore di pagina');
  } finally { await browser.close(); await srv.close(); llm.close(); }
});

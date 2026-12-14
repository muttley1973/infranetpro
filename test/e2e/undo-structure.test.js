'use strict';
// ============================================================
// Annulla (Ctrl+Z) sulle azioni STRUTTURALI del retro, delle prese e della mensola
// ============================================================
// La convenzione e' una: pushHistory() PRIMA di modificare (src/app-history.js). Sei azioni nuove chiamavano solo markDirty(): dopo il
// caricamento Ctrl+Z non faceva niente e l'elemento tolto (con posizione e cavo) era perso; con una storia gia' piena un Ctrl+Z
// annullava anche modifiche non registrate. Ogni caso qui parte da una storia VUOTA (com'e' dopo il caricamento), fa il gesto vero
// (il click o il cambio sul controllo con il suo data-act, come lo riceve la delegazione) e chiede: «annulla riporta il progetto
// com'era?». Senza la foto prima, annulla non ha niente da riportare e il confronto cade.
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) {
  ({ chromium } = require('playwright-core'));
  ({ startServer } = require('./helpers/server.js'));
}

test('Annulla riporta com\'era: ingresso, voce del retro, gruppo di prese, numero di prese, tipo a gruppo, gruppo di una presa, mensola', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const ctx = await browser.newContext({ viewport: { width: 1500, height: 950 } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    // Il caricamento del progetto finisce DOPO che l'id c'e': se un gesto lo precede, la fine del caricamento azzera la storia e il test misura il caricamento, non l'annulla.
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1200);

    const seed = () => page.evaluate(() => {
      state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
      state.racks = [{ id: 'r1', name: 'Rack', sizeU: 24 }]; state.currentRack = 'r1';
      state.nodes = [
        { id: 'srv', type: 'server', name: 'srv', ports: 2, rackId: 'r1', rackU: 10, sizeU: 2,
          powerInlets: [{ label: 'PS1', type: 'iec-c14', maxW: 500, x: 0.3, y: 0.4 }, { label: 'PS2', type: 'iec-c14', maxW: 500 }],
          rearItems: [{ kind: 'usb', type: 'usb-a', label: 'USB 1', x: 0.2, y: 0.5 }, { kind: 'console', type: 'rj45', label: 'Console 1' }] },
        { id: 'pdu', type: 'pdu', name: 'pdu', ports: 0, rackId: 'r1', rackU: 1, sizeU: 1, pduOutletCount: 8,
          powerGroups: [{ id: 'A', name: 'A', switching: 'switched', backup: 'battery' }, { id: 'B', name: 'B', switching: 'fixed', backup: 'none' }],
          powerOutlets: [{ name: 'P1', groupOvr: 'A' }, { name: 'P2', groupOvr: 'A' }, { name: 'P3' }, { name: 'P4' }, { name: 'P5' }, { name: 'P6' }, { name: 'P7' }, { name: 'P8' }] },
      ];
      state.links = []; state.ports = {};
      if (typeof _invalidateIdx === 'function') _invalidateIdx();
      _renderAllNow();
      _history = []; _histIdx = -1;   // com'e' subito dopo il caricamento: nessun punto da annullare
    });
    const photo = () => page.evaluate(() => JSON.stringify({ nodes: state.nodes, racks: state.racks }));
    const undoEnabled = () => page.evaluate(() => !document.getElementById('btn-undo').disabled);
    const undo = () => page.evaluate(() => { document.getElementById('btn-undo').click(); });

    // Un controllo con il suo data-act, nello stesso posto in cui lo mette il pannello, e il gesto vero sopra.
    const gesture = (spec) => page.evaluate((s) => {
      const host = document.createElement('div'); host.id = 'test-gesture-host'; document.body.appendChild(host);
      host.innerHTML = s.html;
      const el = host.querySelector(s.pick);
      if (s.type === 'change') { if (s.value !== undefined) el.value = s.value; el.dispatchEvent(new Event('change', { bubbles: true })); }
      else el.click();
      host.remove();
    }, spec);

    const casi = [
      ['ingresso di alimentazione tolto (con la sua posizione)', '<button data-act="power-inlet-del" data-nid="srv" data-iindex="0"></button>', 'button', 'click'],
      ['voce del retro tolta (USB con la sua posizione)', '<button data-act="rear-item-del" data-nid="srv" data-iindex="0"></button>', 'button', 'click'],
      ['gruppo di prese tolto (le prese tornano senza gruppo)', '<button data-act="power-group-del" data-nid="pdu" data-gid="A"></button>', 'button', 'click'],
      ['numero di prese di un gruppo', '<input data-change="power-group-count" data-nid="pdu" data-gid="B" value="3">', 'input', 'change', '3'],
      ['gruppo di UNA presa', '<select data-change="pdu-outlet-group" data-nid="pdu" data-pindex="3"><option value="B">B</option></select>', 'select', 'change', 'B'],
      ['tipo e gruppo su un intervallo di prese',
        '<div class="pdu-type-bulk"><input data-bulk="from" value="3"><input data-bulk="to" value="5"><select data-bulk="type"><option value="iec-60320-c13">C13</option></select><select data-bulk="group"><option value="B">B</option></select><button data-act="pdu-outlet-type-apply" data-nid="pdu" data-count="8"></button></div>', 'button', 'click'],
      ['mensola aperta/chiusa', '<button data-act="shelf-toggle" data-rack="r1"></button>', 'button', 'click'],
    ];

    const cadute = [];
    for (const [nome, html, pick, type, value] of casi) {
      try {
        await seed();
        const prima = await photo();
        assert.equal(await undoEnabled(), false, 'si parte senza niente da annullare');
        await gesture({ html, pick, type, value });
        const dopo = await photo();
        assert.notEqual(dopo, prima, 'il gesto ha cambiato il progetto (altrimenti il caso non prova niente)');
        assert.equal(await undoEnabled(), true, 'il gesto lascia un punto da annullare');
        await undo();
        assert.equal(await photo(), prima, 'annulla riporta il progetto com\'era');
      } catch (e) { cadute.push(nome + ' → ' + e.message.split('\n')[0]); }
    }
    assert.deepEqual(cadute, [], 'azioni senza il loro punto di annulla');
    assert.deepEqual(errs, [], 'nessun errore in pagina');
    await ctx.close();
  } finally { await browser.close(); await srv.close(); }
});

'use strict';
// ============================================================
// La porta del frontale prende la PIU' GRANDE misura che ci sta: nessun apparato esce, e la lib dice quello che fa il CSS
// ============================================================
// Su una griglia di apparati (1U e 2U, 16–48 porte rame, con e senza blocchi SFP e MGMT), nel browser vero:
//   · nessuna porta, nessun blocco SFP/MGMT esce dall'apparato (né in larghezza, né in altezza);
//   · le righe SFP restano sulle STESSE orizzontali delle porte rame (a meno di 1 px) con la porta più grande;
//   · la misura che il CSS ha scelto è quella che `lib/front-port-fit.js` prevede (la lib e il CSS non possono divergere);
//   · un 2U da 64 porte (100G, comune nei datacenter), che a 7 px sforava, ora ci sta; un 2U da 96 NON ci sta a nessuna misura e il test lo dice
//     (è un limite noto: oltre le due file serve un avviso o un'altra fila, non una porta più piccola).
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../../lib/front-port-fit.js');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

const cfgs = [];
for (const sU of [1, 2]) for (const rj of [8, 16, 24, 32, 48]) for (const sfp of [[0, 0], [4, 0], [6, 2], [8, 4]]) for (const mg of [0, 1, 2]) {
  if (rj === 8 && sU === 1 && sfp[0]) continue;
  cfgs.push({ sU, rj, s1: sfp[0], s2: sfp[1], mg });
}
cfgs.push({ sU: 2, rj: 64, s1: 0, s2: 0, mg: 0, noto: 'due file da 32: ci sta a 5 px' });
cfgs.push({ sU: 2, rj: 96, s1: 0, s2: 0, mg: 0, noto: 'due file da 48: non ci sta', sfora: true });

test('Dimensione della porta: nessun apparato esce, le SFP restano allineate, e il CSS fa quello che la lib prevede', { skip: SKIP }, async () => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1500, height: 1100 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    const risultati = [];
    for (let i = 0; i < cfgs.length; i += 10) {
      const batch = cfgs.slice(i, i + 10);
      const res = await page.evaluate((batch) => {
        let off = 0;
        const nodes = batch.map((c, k) => { const n = { id: 'c' + k, type: 'switch', name: 'S' + k, ports: c.rj + c.s1 + c.s2, rackId: 'r1', rackU: 42 - off - c.sU + 1, sizeU: c.sU, frontPanel: { separateSfp: c.s1 > 0, sfpCount: c.s1, sfp2Count: c.s2, mgmtCount: c.mg, sfpRight: true, mgmtPosition: 'left' } }; off += c.sU; return n; });
        state = _buildDefaultState(); if (typeof _migrateState === 'function') _migrateState(state);
        Object.assign(state, { racks: [{ id: 'r1', name: 'R', sizeU: 42 }], nodes, links: [], ports: {}, currentRack: 'r1' });
        _invalidateIdx(); _renderAllNow(); switchRightTab('rack');
        return new Promise((r) => setTimeout(() => r(batch.map((c, k) => {
          const d = document.querySelector('.rack-device[data-id="c' + k + '"]'); const rp = d.querySelector('.rack-ports');
          const db = d.getBoundingClientRect(), cb = rp.getBoundingClientRect();
          let oh = -99, ov = -99;
          for (const e of rp.querySelectorAll('.rack-port-unit, .rack-sfp-side, .rack-mgmt-side')) { const r2 = e.getBoundingClientRect(); oh = Math.max(oh, cb.left - r2.left, r2.right - cb.right); ov = Math.max(ov, db.top + 1 - r2.top, r2.bottom - (db.bottom - 2)); }
          const led = rp.querySelector('.port-led:not(.sfp-slot):not(.mgmt-slot)'), lb = led.getBoundingClientRect();
          const main = [...rp.querySelectorAll('.rack-ports-main .port-led, .rack-ports-row .port-led')].filter((l) => !l.classList.contains('sfp-slot'));
          const sfp = [...rp.querySelectorAll('.rack-sfp-side .port-led')];
          const cy = (l) => { const b = l.getBoundingClientRect(); return Math.round((b.top + b.height / 2) * 2) / 2; };
          let align = null;
          if (sfp.length && main.length) { const ys = [...new Set(main.map(cy))].sort((a, b) => a - b), sy = [...new Set(sfp.map(cy))].sort((a, b) => a - b); if (ys.length >= 2 && sy.length >= 2) align = Math.max(Math.abs(ys[0] - sy[0]), Math.abs(ys[ys.length - 1] - sy[sy.length - 1])); }
          const lato = (s) => { const e = rp.querySelector(s); if (!e) return null; const b = e.getBoundingClientRect(); return [b.width, b.height]; };
          return { c, oh, ov, w: lb.width, h: lb.height, align, sfp: lato('.port-led.sfp-slot'), mgmt: lato('.port-led.mgmt-slot'), fit: rp.classList.contains('fit-ports'), cls: rp.className, num: getComputedStyle(rp.querySelector('.port-num')).fontSize };
        })), 300));
      }, batch);
      risultati.push(...res);
    }
    assert.deepEqual(errs, [], 'nessun errore di pagina');
    for (const r of risultati) {
      const nome = JSON.stringify(r.c);
      assert.ok(r.fit, nome + ': manca .fit-ports');
      assert.equal(r.w, r.h, nome + ': la porta resta quadrata');
      assert.equal(r.num, '3px', nome + ': il numero di porta è lo stesso in ogni apparato (' + r.num + ')');
      assert.ok(Number.isInteger(r.w), nome + ': misura intera, niente bordi sfocati (' + r.w + ')');
      // le porte dei blocchi laterali stanno in proporzione alla RJ-45: la MGMT e' una RJ-45 (stesso quadrato), la gabbia SFP e' 15,6/16 di larghezza e 10,5/13,5 di altezza
      if (r.mgmt) assert.deepEqual(r.mgmt, [r.w, r.h], nome + ': la MGMT è grande come le altre RJ-45');
      if (r.sfp) assert.ok(Math.abs(r.sfp[0] - r.w * 15.6 / 16) < 0.1 && Math.abs(r.sfp[1] - r.h * 10.5 / 13.5) < 0.1, nome + ': SFP ' + r.sfp.join('x') + ' accanto a porte da ' + r.w);
      if (r.c.sfora) { assert.ok(r.oh > 0.5, nome + ': un 2U da 96 non ci sta e il test lo sa'); continue; }
      assert.ok(r.oh <= 0.5, nome + ': esce in larghezza di ' + r.oh + ' px');
      assert.ok(r.ov <= 0.5, nome + ': esce in altezza di ' + r.ov + ' px');
      if (r.align != null) assert.ok(r.align <= 1.1, nome + ': le righe SFP non sono sulle orizzontali del rame (' + r.align + ' px)');
      // la lib prevede la cella; il LED è la cella meno 1 (nell'«ultra denso» pari alla cella). Il CSS arrotonda per difetto come la lib.
      const rowLen = Math.ceil(r.c.rj / 2) > 0 && r.c.rj > 8 ? Math.ceil(r.c.rj / 2) : r.c.rj;
      const sfpTot = r.c.s1 + r.c.s2, ultraDense = sfpTot > 0 && (rowLen >= 20 || sfpTot >= 8 || rowLen + sfpTot >= 28);   // la stessa regola del renderer
      const fit = F.frontPortFit({ rowLen, sizeU: r.c.sU, sfpGroups: [r.c.s1, r.c.s2], mgmtCount: r.c.mg, ultraDense });
      const cella = F.frontPortCell(fit, 242);
      const attesi = [ultraDense ? Math.min(cella, fit.cap - 1) : cella - 1];   // l'«ultra denso» non supera mai il massimo: la porta non è più grande qui che altrove   // il LED è la cella meno 1, o la cella stessa nell'«ultra denso»
      assert.ok(attesi.includes(r.w), nome + ': il CSS ha scelto ' + r.w + ' px, la lib ne prevede ' + attesi.join(' o '));
    }
    const dueU64 = risultati.find((r) => r.c.rj === 64), dueU48 = risultati.find((r) => r.c.rj === 48 && r.c.sU === 2 && !r.c.s1 && !r.c.mg), unU48 = risultati.find((r) => r.c.rj === 48 && r.c.sU === 1 && !r.c.s1 && !r.c.mg);
    assert.ok(dueU64.oh <= 0.5, 'un 2U da 64 porte ora ci sta (a 7 px sforava di 23 px)');
    assert.equal(unU48.w, 7, 'un 1U da 48 porte: 7 px (prima 5)');
    assert.ok(dueU48.w >= 7, 'un 2U da 48 porte: almeno 7 px');
    // LA STESSA misura: un apparato con poche porte non ha la porta più piccola di uno con molte, né un 1U di un 2U (finché ci stanno)
    const w = (rj, sU) => risultati.find((r) => r.c.rj === rj && r.c.sU === sU && !r.c.s1 && !r.c.mg).w;
    assert.deepEqual([w(8, 1), w(16, 1), w(24, 1), w(32, 1), w(8, 2), w(16, 2), w(24, 2), w(32, 2)], new Array(8).fill(8), 'pochi o tanti, 1U o 2U: tutti 8 px finché ci stanno');
  } finally { await browser.close(); await srv.close(); }
});

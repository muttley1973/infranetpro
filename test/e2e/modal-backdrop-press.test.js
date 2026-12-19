'use strict';
// Una finestra NON si chiude se premi dentro (per esempio per selezionare il testo di un campo) e rilasci sullo sfondo:
// il `click` nasce sull'antenato comune, cioe' lo sfondo, e ogni finestra che si chiudeva «se il click e' sullo sfondo»
// spariva portandosi via quello che si stava scrivendo. La regola e' una sola per tutte (src/app-delegation.js, la guardia
// dello sfondo): qui si prova con il mouse VERO su una finestra per famiglia di gestore — il modale generico (listener),
// i dialoghi di esportazione (`onclick` inline) e un modale statico (`data-act="…-backdrop"`).
const test = require('node:test');
const assert = require('node:assert/strict');

const RUN = process.env.RUN_E2E === '1';
const SKIP = RUN ? false : 'e2e: lancia con RUN_E2E=1';
let chromium, startServer;
if (RUN) { ({ chromium } = require('playwright-core')); ({ startServer } = require('./helpers/server.js')); }

const CASI = [
  { nome: 'modale generico (prompt)', overlay: '#modal-overlay', campo: '#modal-input', apri: () => showPrompt('Nome?', 'abcdef', () => {}) },
  { nome: 'esportazione PDF (onclick inline)', overlay: '#pdf-export-overlay', campo: '#pdf-export-overlay input', apri: () => openPdfExportOptions() },
  { nome: 'etichette (onclick inline)', overlay: '#label-export-overlay', campo: '#label-export-overlay select, #label-export-overlay input', apri: () => openLabelExportOptions() },
  { nome: 'importazione CSV (data-act backdrop)', overlay: '#csv-overlay', campo: '#csv-overlay input, #csv-overlay select, #csv-overlay textarea', apri: () => openCsvImport() },
];

test('Finestre: premere dentro e rilasciare sullo sfondo non le chiude; un clic vero sullo sfondo si', { skip: SKIP }, async (t) => {
  const srv = await startServer();
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.CI ? ['--no-sandbox', '--disable-dev-shm-usage'] : [] });
  try {
    const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(String(e)));
    await page.goto(srv.baseURL);
    await page.waitForFunction(() => window.currentProjectId > 0 && typeof nodeById === 'function');
    await page.waitForLoadState('networkidle');
    const aperta = (ov) => page.evaluate((s) => { const e = document.querySelector(s); return e.classList.contains('open') || getComputedStyle(e).display !== 'none'; }, ov);

    for (const c of CASI) {
      await t.test(c.nome, async () => {
        await page.evaluate(new Function('return (' + c.apri.toString() + ')()'));
        await page.waitForTimeout(400);
        assert.equal(await aperta(c.overlay), true, 'setup: la finestra e\' aperta');
        const geo = await page.evaluate(([ov, campo]) => {
          const f = [...document.querySelectorAll(campo)].find((e) => e.getBoundingClientRect().width > 0);
          if (!f) return null;
          const b = f.getBoundingClientRect(), r = document.querySelector(ov).getBoundingClientRect();
          return { fx: b.left + 10, fy: b.top + b.height / 2, ox: r.left + 8, oy: r.top + 8 };
        }, [c.overlay, c.campo]);
        assert.ok(geo, 'setup: c\'e\' un campo visibile da cui cominciare');
        // premo DENTRO il campo, trascino sullo sfondo e rilascio (una selezione che esce dalla finestra)
        await page.mouse.move(geo.fx, geo.fy); await page.mouse.down();
        await page.mouse.move(geo.ox, geo.oy, { steps: 8 }); await page.mouse.up();
        await page.waitForTimeout(250);
        assert.equal(await aperta(c.overlay), true, 'la finestra RESTA aperta dopo una selezione che finisce sullo sfondo');
        // un clic vero sullo sfondo, invece, la chiude
        await page.mouse.click(geo.ox, geo.oy);
        await page.waitForTimeout(250);
        assert.equal(await aperta(c.overlay), false, 'un clic (pressione e rilascio) sullo sfondo la chiude ancora');
      });
    }
    assert.deepEqual(errs, [], 'nessun errore di pagina');
  } finally {
    await browser.close();
    await srv.close();
  }
});

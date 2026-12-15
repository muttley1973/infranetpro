'use strict';
// ============================================================
// Il dossier PDF non si perde per il viewBox di un rack, e una pagina che non si disegna non butta le altre
// ============================================================
// `drawRackPage` leggeva il viewBox dello SVG del rack con `Number()` e se lo teneva se era «vero»: `0 0 Infinity Infinity` (o numeri negativi, o enormi)
// dava dimensioni NaN a pdfkit, che lanciava FUORI dal try — `doc.addPage` stava prima — e il dossier intero andava perso (un 500, nessun PDF). Ora il viewBox
// vale solo se sono numeri finiti e positivi (altrimenti la misura di partenza), le dimensioni hanno un tetto, e una pagina che non si disegna si salta e
// si dice, senza far cadere il resto.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-rackvb-'));
process.env.INFRANET_PROJECTS_DIR = path.join(TMP, 'projects');
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR, { recursive: true });
process.env.INFRANET_ORG_FILE = path.join(TMP, 'organization.json');

const express = require('express');
let server, base, deps;
try { deps = require('../server/pdf-report.js')._loadPdfDeps(); } catch { /* pdfkit non installato: si salta sotto */ }
const { before, after } = test;
before(async () => {
  const app = express();
  app.use(express.json({ limit: '30mb' }));
  app.use((req, _res, next) => { req.session = { user: { id: 1, username: 'test', role: 'admin' } }; next(); });
  app.use(require('../server/routes/export'));
  await new Promise(r => { server = http.createServer(app).listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { try { server.close(); } catch (_) { /* gia' chiuso */ } fs.rmSync(TMP, { recursive: true, force: true }); });

const svg = (viewBox, extra) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="100" height="100"><rect x="0" y="0" width="50" height="50" fill="#38bdf8"/>${extra || ''}</svg>`;
const pdf = async (rackSvgs) => {
  const r = await fetch(`${base}/api/export-pdf`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ projectName: 'Rete Prova', lang: 'it', svg: '<svg viewBox="0 0 10 10"/>', reportData: { rackSvgs }, reportOptions: { includeRacks: true } }),
  });
  const buf = Buffer.from(await r.arrayBuffer());
  return { status: r.status, buf, pages: (buf.toString('latin1').match(/\/Type\s*\/Page\b(?!s)/g) || []).length };
};
const log = console.log, err = console.error;
before(() => { console.error = () => {}; });
after(() => { console.error = err; console.log = log; });

test('un viewBox buono: una pagina per rack (la base di confronto)', { skip: !deps }, async () => {
  const base1 = await pdf([{ rackId: 'r1', rackName: 'R1', svg: svg('0 0 560 840') }]);
  assert.equal(base1.status, 200);
  assert.match(base1.buf.slice(0, 5).toString(), /%PDF/);
  assert.ok(base1.pages >= 2, 'copertina o cornice + la pagina del rack: ' + base1.pages);
});

test('viewBox ostili o rotti: il PDF si fa lo stesso, e le pagine degli altri rack restano', { skip: !deps }, async () => {
  const buono = { rackId: 'ok', rackName: 'OK', svg: svg('0 0 560 840') };
  const reference = (await pdf([buono, buono])).pages;
  for (const vb of ['0 0 Infinity Infinity', '0 0 -Infinity 100', '0 0 -5 -9', '0 0 0 0', '0 0 NaN NaN', '0 0 1e308 1e308', '0 0 1e-300 1e-300', '0 0 abc def', '', '1 2 3']) {
    const r = await pdf([{ rackId: 'x', rackName: 'X', svg: svg(vb) }, buono]);
    assert.equal(r.status, 200, 'viewBox «' + vb + '»');
    assert.match(r.buf.slice(0, 5).toString(), /%PDF/, vb);
    assert.ok(r.pages >= reference - 1, `«${vb}»: il rack buono e il guasto hanno le loro pagine (${r.pages} contro ${reference})`);
  }
});

test('anche il retro, con il suo viewBox rotto, non fa cadere il dossier', { skip: !deps }, async () => {
  const r = await pdf([{ rackId: 'r1', rackName: 'R1', svg: svg('0 0 560 840'), rearSvg: svg('0 0 Infinity Infinity') }]);
  assert.equal(r.status, 200);
  assert.match(r.buf.slice(0, 5).toString(), /%PDF/);
});

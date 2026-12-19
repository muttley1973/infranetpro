'use strict';
// L'azienda nei report: logo e intestazione entrano nell'organizzazione solo se sono quel che dicono, e il dossier esce con o senza.
const test = require('node:test');
const assert = require('node:assert');
const { normalizeOrganization, isOrgLogo } = require('../lib/inter-site.js');
const { _loadPdfDeps, _addCoverPage } = require('../server/pdf-report.js');

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('azienda: logo PNG/JPEG/SVG incorporato e intestazione restano, il resto non entra', () => {
  const o = normalizeOrganization({ name: 'Rossi', header: 'Via Roma 1', logo: PNG });
  assert.strictEqual(o.logo, PNG);
  assert.ok(!('header' in o), 'l\'indirizzo non e\' un campo dell\'azienda: lo dice la scheda della sede');
  assert.deepStrictEqual(normalizeOrganization(o), o, 'normalizzare due volte non cambia niente');
  for (const bad of ['https://esempio.invalid/logo.png', 'data:image/png;base64,' + 'A'.repeat(700001), 42]) {
    assert.strictEqual(isOrgLogo(bad), false);
    assert.ok(!('logo' in normalizeOrganization({ logo: bad })));
  }
});

test('copertina: disegna il logo, e un logo illeggibile non ferma il dossier', () => {
  const deps = _loadPdfDeps();
  const PDFDocument = deps.PDFDocument;
  for (const logo of [PNG, 'data:image/png;base64,AAAA', '']) {
    const doc = new PDFDocument({ size: [595, 842], margin: 0, autoFirstPage: false });
    let drawn = 0;
    const image = doc.image.bind(doc);
    doc.image = (...a) => { drawn++; return image(...a); };
    _addCoverPage(doc, { project: 'Demo', company: 'Rossi', companyHeader: 'Via Roma 1', site: 'Centrale', logo }, 'it');
    doc.end();
    assert.strictEqual(drawn, logo === PNG ? 1 : 0);
  }
});

test('copertina: un logo SVG si disegna vettoriale, anche se il file dichiara misure enormi', () => {
  const PDFDocument = _loadPdfDeps().PDFDocument;
  const svg = (tag) => 'data:image/svg+xml;base64,' + Buffer.from(tag + '<rect width="100" height="40" fill="#ff0000"/></svg>').toString('base64');
  const draw = (logo) => {
    const doc = new PDFDocument({ size: [595, 842], margin: 0, autoFirstPage: false });
    let ops = 0, images = 0;
    const add = doc.addContent.bind(doc), image = doc.image.bind(doc);
    doc.addContent = (x) => { ops++; return add(x); };
    doc.image = (...a) => { images++; return image(...a); };
    _addCoverPage(doc, { project: 'Demo', logo }, 'it');
    doc.end();
    return { ops, images };
  };
  const none = draw('');
  for (const tag of ['<svg xmlns="http://www.w3.org/2000/svg" width="5000" height="2000" viewBox="0 0 100 40">', '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40">']) {
    assert.ok(isOrgLogo(svg(tag)));
    const r = draw(svg(tag));
    assert.strictEqual(r.images, 0, 'nessuna immagine a pixel');
    assert.ok(r.ops > none.ops + 3, 'il disegno vettoriale entra nella pagina');
  }
  assert.strictEqual(draw(svg('<svg xmlns="http://www.w3.org/2000/svg">')).ops, none.ops, 'senza misure non si disegna, e il dossier esce');
});

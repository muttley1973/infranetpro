'use strict';
// ============================================================
// Correzioni dello smoke test di rilascio 2.20.0 — ognuna con la prova che prima falliva
// ============================================================
//   D-3  etichetta piccola (Dymo 11353, 25x13 mm): il corpo si riduce prima di troncare, e 8 etichette sono 8 pagine (erano 12)
//   D-1  il dossier PDF chiede le «Porte libere» a una funzione che la pagina deve esporre su window
//   DOC-2 rinominare un apparato di planimetria scrive «Dispositivo rinominato» nella Storia
//   ACCESSO-1 una fotografia della Storia non porta credenziali a chi non e' amministratore (e quella scritta da un tecnico le tiene)
//   ACCESSO-3 il Ping del pannello (reachability) vale per chi ha la rete «strumenti» OPPURE «scoprire e verificare»
//   ACCESSO-7/8 niente X-Powered-By; una scadenza del token scritta male e' un errore, non «mai»
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('D-3 etichette piccole: su Dymo 11353 la presa si legge intera (il corpo si riduce, non si taglia) e 8 cavi sono 8 pagine', async () => {
  const PDFDocument = require('pdfkit');
  const { addLabelPages } = require('../server/label-sheet.js');
  // la forma che manda «Etichette cavi di alimentazione»: etichetta, «-> apparato · ingresso», lunghezza, colore, nota
  const rows = Array.from({ length: 8 }, (_, i) => ({ id: 'p' + i, label: 'VR-PDU-01 · presa ' + (i + 1), from: '->VR-ACC-SW-1 · ingresso 1', color: '#cc0000', lengthM: 1.5, cableType: 'IEC C13-C14', notes: 'rack Nord', room: 'Sala server 2' }));
  const drawn = [];
  const orig = PDFDocument.prototype.text;
  PDFDocument.prototype.text = function (t, ...rest) { drawn.push(String(t)); return orig.call(this, t, ...rest); };
  let pages;
  try {
    pages = await new Promise((resolve, reject) => {
      const doc = new PDFDocument({ margin: 0, autoFirstPage: false });
      let p = 0; doc.on('pageAdded', () => { p++; });
      doc.on('data', () => {}); doc.on('error', reject); doc.on('end', () => resolve(p));
      addLabelPages(doc, rows, { template: 'dymo-11353', fields: ['label', 'da', 'tipo_cavo', 'lunghezza', 'colore', 'note'] });
      doc.end();
    });
  } finally { PDFDocument.prototype.text = orig; }
  assert.equal(pages, 8, 'una pagina per etichetta (un rullo)');
  for (let i = 1; i <= 8; i++) assert.ok(drawn.includes('VR-PDU-01 · presa ' + i), 'la presa ' + i + ' si legge intera (prima: «VR-PDU-01…» uguale per tutte)');
});

test('D-1 il dossier chiede le «Porte libere» a una funzione che app-spare.js espone su window', () => {
  assert.match(read('export.js'), /typeof _spareBuildDevices === 'function'/);
  assert.match(read('src/app-spare.js'), /expose\(\{[^}]*_spareBuildDevices[^}]*\}\)/, 'senza expose() export.js (uno script classico) non la vede e la sezione non esce mai');
});

test('DOC-2 il nome di un apparato di planimetria cambiato a mano scrive «device-rename» nella Storia', () => {
  const src = read('src/app.js');
  const fn = src.slice(src.indexOf('function updateFloorId('), src.indexOf('function updateP('));
  assert.match(fn, /logAudit\('device-rename'/);
});

test('ACCESSO-1/3/7/8 le rotte: fotografia redatta e tenuta, reachability a due voci, niente X-Powered-By, scadenza sbagliata = 400', () => {
  const hist = read('server/routes/history.js');
  assert.match(hist, /if \(req\.session\?\.user\?\.role !== 'admin'\) _redactSnmpSecrets\(\{ state \}\)/, 'la fotografia arriva senza credenziali a chi non e\' amministratore');
  assert.match(hist, /keepSecrets\(cur && cur\.state, state\)/, 'la fotografia scritta da un tecnico riprende le credenziali del documento');
  assert.match(read('server/routes/discovery.js'), /router\.post\('\/api\/reachability', auth\.requireAnyCap\(\['network\.poll', 'network\.tools'\]\)/);
  assert.match(read('server.js'), /app\.disable\('x-powered-by'\)/);
  assert.match(read('server/routes/api-tokens.js'), /code: 'bad-expiry'/);
});

test('UI-1 un modello lasciato dalla libreria su un\'unita\' occupata cerca il posto libero (come promettono la Guida e il manuale)', () => {
  const src = read('src/app-pointer.js');
  const fn = src.slice(src.indexOf('function handleDrop('), src.indexOf('Evidenzia e inquadra il nodo appena inserito'));
  assert.match(fn, /_resolveRackOverlap\(n\);\s*\n\s*pushHistory\(\); store\.state\.nodes\.push\(n\);/);
});

test('DOC-1 gli endpoint BYOD non spariscono dalla Dashboard: una riga grigia collassata, e «Mostra utente/BYOD» li riporta in chiaro', () => {
  const src = read('src/app-overview.js');
  const fn = src.slice(src.indexOf('function _undocumentedDetailHtml('), src.indexOf("document.addEventListener('inp:drift-endpoints-toggled'"));
  assert.match(fn, /drift-endpoint-group/);
  assert.match(fn, /data-change="drift-show-endpoints"/);
  assert.match(fn, /undocumentedEndpoint/, 'ogni dispositivo nascosto dice perche\' (il suo «why»)');
  assert.match(src, /if \(cat === 'undocumented'\) return _undocumentedDetailHtml\(rows\);/, 'non si filtrano piu\' in silenzio');
  assert.match(read('src/app-drift.js'), /inp:drift-endpoints-toggled/, 'l\'interruttore ridisegna anche la Dashboard');
});

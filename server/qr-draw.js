'use strict';
// Il disegno del QR (libreria `qrcode-generator`, MIT, senza dipendenze): una matrice di moduli che qui diventa SVG (la prova nelle
// Impostazioni) o rettangoli in un PDF (le etichette). Livello di correzione M, con il margine bianco di 4 moduli che i lettori vogliono.
const qrcode = require('qrcode-generator');

const QUIET = 4;

function matrix(text) {
  const qr = qrcode(0, 'M');
  qr.addData(String(text));
  qr.make();
  const size = qr.getModuleCount();
  return { size, dark: (row, col) => qr.isDark(row, col) };
}

/** Le strisce scure di ogni riga: [colonna, riga, lunghezza] — meno oggetti, e nessuna fessura fra moduli vicini. */
function runs(m) {
  const out = [];
  for (let r = 0; r < m.size; r++) {
    let start = -1;
    for (let c = 0; c <= m.size; c++) {
      const on = c < m.size && m.dark(r, c);
      if (on && start < 0) start = c;
      if (!on && start >= 0) { out.push([start, r, c - start]); start = -1; }
    }
  }
  return out;
}

function svg(text) {
  const m = matrix(text);
  const side = m.size + QUIET * 2;
  const d = runs(m).map(([x, y, w]) => `M${x + QUIET} ${y + QUIET}h${w}v1h-${w}z`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${side} ${side}" width="${side * 6}" height="${side * 6}" shape-rendering="crispEdges"><rect width="${side}" height="${side}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

/** Il QR in un PDF (pdfkit): un quadrato di lato `side` (punti) con l'angolo in alto a sinistra in (x, y), margine bianco compreso. */
function drawPdf(doc, text, x, y, side, quiet = QUIET) {
  const m = matrix(text);
  const unit = side / (m.size + quiet * 2);
  doc.save();
  doc.rect(x, y, side, side).fill('#ffffff');
  for (const [c, r, w] of runs(m)) doc.rect(x + (c + quiet) * unit, y + (r + quiet) * unit, w * unit, unit);
  doc.fill('#000000');
  doc.restore();
}

module.exports = { matrix, svg, drawPdf, QUIET };

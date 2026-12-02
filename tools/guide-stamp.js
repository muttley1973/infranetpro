#!/usr/bin/env node
'use strict';
// Conferma che un argomento della scheda Guida e' stato RILETTO contro i capitoli del manuale (lib/guide-topics.js, `reviewed`).
//   node tools/guide-stamp.js --list          dice, per argomento, se e' allineato o da rileggere (e quali capitoli sono cambiati)
//   node tools/guide-stamp.js <argomento>     riscrive i timbri di quell'argomento con quelli correnti di manual-index.json
//
// ⚠️ REGOLA (utente, 02/12/2026): a ogni rigenerazione dei PDF dei manuali si aggiorna anche la Guida. Il test (test/guide-manual.test.js) va rosso
// finche' un capitolo e' cambiato e l'argomento no. Questo comando serve a CONFERMARE una lettura gia' fatta — i comandi nominati esistono
// ancora con quel nome, le frasi sono ancora vere, i testi sono aggiornati in italiano E in inglese — non a far tacere il test.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FILE = path.join(ROOT, 'lib', 'guide-topics.js');
const { GUIDE_TOPICS } = require(FILE);
let index;
try { index = JSON.parse(fs.readFileSync(path.join(ROOT, 'manual-index.json'), 'utf8')); } catch (e) { console.error('manual-index.json non leggibile: ' + e.message); process.exit(2); }

function stato(tp) {
  const cambiati = [], mancanti = [];
  for (const id of tp.chapters) {
    const c = index.chapters && index.chapters[id];
    if (!c) mancanti.push(id);
    else if (tp.reviewed[id] !== c.stamp) cambiati.push(id);
  }
  return { cambiati, mancanti };
}

const arg = process.argv[2];
if (!arg) { console.error('uso: node tools/guide-stamp.js --list | <argomento>'); process.exit(2); }
if (arg === '--list') {
  let da = 0;
  for (const tp of GUIDE_TOPICS) {
    const s = stato(tp);
    const ok = !s.cambiati.length && !s.mancanti.length;
    if (!ok) da++;
    console.log((ok ? '  allineato   ' : '  DA RILEGGERE') + '  ' + tp.id.padEnd(8) + (s.cambiati.length ? ' capitoli cambiati: ' + s.cambiati.join(', ') : '') + (s.mancanti.length ? ' capitoli MANCANTI nel manuale: ' + s.mancanti.join(', ') : ''));
  }
  process.exit(da ? 1 : 0);
}
const tp = GUIDE_TOPICS.find((x) => x.id === arg);
if (!tp) { console.error('argomento sconosciuto: ' + arg + ' (ci sono: ' + GUIDE_TOPICS.map((x) => x.id).join(', ') + ')'); process.exit(2); }
const s = stato(tp);
if (s.mancanti.length) { console.error('il manuale non ha piu questi capitoli: ' + s.mancanti.join(', ') + ' — l\'argomento va riscritto o riagganciato, non timbrato'); process.exit(2); }
const nuovo = '{ ' + tp.chapters.map((id) => "'" + id + "': '" + index.chapters[id].stamp + "'").join(', ') + ' }';
const src = fs.readFileSync(FILE, 'utf8');
const re = new RegExp("(\\{ id: '" + tp.id + "',[\\s\\S]*?reviewed: )\\{[^}]*\\}");
if (!re.test(src)) { console.error('non trovo la riga reviewed di ' + tp.id + ' in lib/guide-topics.js'); process.exit(2); }
fs.writeFileSync(FILE, src.replace(re, (m, a) => a + nuovo));
console.log(tp.id + ': ' + (s.cambiati.length ? 'riletto, capitoli cambiati ' + s.cambiati.join(', ') : 'gia allineato') + ' → timbri aggiornati');

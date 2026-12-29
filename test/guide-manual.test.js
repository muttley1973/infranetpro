'use strict';
// ============================================================
// GUIDA ↔ MANUALE — la regola dell'utente (02/12/2026): a OGNI rigenerazione dei PDF dei manuali si aggiorna anche la Guida
// ============================================================
// La scheda Guida (src/app-guide.js) ha un argomento per pannello, e ognuno poggia su uno o piu' CAPITOLI del manuale (lib/guide-topics.js:
// `chapters`). La build dei manuali (`_local/tools/manuali/index.js`) riscrive `manual-index.json` accanto ai PDF, con il TIMBRO corrente del testo
// di ogni capitolo; ogni argomento porta il timbro con cui e' stato RILETTO l'ultima volta (`reviewed`). Se un capitolo cambia e l'argomento no,
// questo test va rosso e dice quale: una regola scritta in una nota si dimentica, un test rosso no.
//
// ⚠️ Per rimetterlo verde NON basta cambiare il timbro: si rilegge l'argomento (i comandi nominati esistono ancora con quel nome? le frasi sono ancora
// vere? italiano E inglese?) e POI si conferma con `node tools/guide-stamp.js <argomento>`.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const { GUIDE_TOPICS } = require('../lib/guide-topics.js');
const index = JSON.parse(fs.readFileSync(path.join(ROOT, 'manual-index.json'), 'utf8'));

test('manual-index.json: forma, un capitolo per nome fisso, titoli e pagine nelle due lingue, pagine crescenti', () => {
  assert.strictEqual(index.version, 1);
  assert.ok(/^\d+\.\d+\.\d+$/.test(index.manual), 'versione del manuale: ' + index.manual);
  assert.ok(Number.isInteger(index.pages.it) && Number.isInteger(index.pages.en) && index.pages.it > 20 && index.pages.en > 20, 'pagine dei due PDF');
  const ids = Object.keys(index.chapters);
  assert.ok(ids.length >= 22, 'i capitoli: ' + ids.length);
  let n = 0, pi = 0, pe = 0;
  for (const id of ids) {
    const c = index.chapters[id];
    assert.ok(/^[a-z0-9-]+$/.test(id), id);
    assert.strictEqual(c.num, ++n, id + ': numeri consecutivi nell ordine del manuale');
    assert.ok(/^[0-9a-f]{10}$/.test(c.stamp), id + ': timbro');
    for (const lang of ['it', 'en']) {
      assert.ok(typeof c[lang].title === 'string' && c[lang].title.length > 2, id + ' ' + lang + ': titolo');
      assert.ok(typeof c[lang].desc === 'string' && c[lang].desc.length > 10, id + ' ' + lang + ': riga di presentazione');
      assert.ok(Number.isInteger(c[lang].page) && c[lang].page >= 1 && c[lang].page <= index.pages[lang], id + ' ' + lang + ': pagina dentro il PDF');
    }
    assert.ok(c.it.page > pi && c.en.page > pe, id + ': le pagine crescono (' + pi + '→' + c.it.page + ', ' + pe + '→' + c.en.page + ')');
    pi = c.it.page; pe = c.en.page;
  }
  assert.strictEqual(new Set(ids.map((i) => index.chapters[i].stamp)).size, ids.length, 'ogni capitolo ha un timbro suo');
});

test('REGOLA: ogni argomento della Guida e stato riletto contro la versione ATTUALE dei suoi capitoli del manuale', () => {
  const rossi = [];
  for (const tp of GUIDE_TOPICS) {
    for (const ch of tp.chapters) {
      const c = index.chapters[ch];
      if (!c) { rossi.push('«' + tp.id + '»: il manuale non ha piu il capitolo «' + ch + '» — riscrivi o riaggancia l argomento (lib/guide-topics.js), non timbrarlo'); continue; }
      if (tp.reviewed[ch] !== c.stamp) rossi.push('«' + tp.id + '»: il capitolo «' + ch + '» (' + c.it.title + ') e cambiato dopo l ultima rilettura (timbro ' + (tp.reviewed[ch] || 'mai') + ' → ' + c.stamp + ')');
    }
  }
  assert.deepStrictEqual(rossi, [],
    '\nLa Guida va aggiornata insieme ai PDF (regola dell utente, 02/12/2026). Per ogni argomento qui sotto: rileggi guide.<argomento>.* in lib/i18n.js (italiano E inglese) contro il capitolo, correggi, poi `node tools/guide-stamp.js <argomento>`:\n  - ' + rossi.join('\n  - '));
});

test('tools/guide-stamp.js: --list dice cosa va rivisto; <argomento> riscrive SOLO la sua riga; sconosciuto o capitolo sparito = errore', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-gs-'));
  fs.mkdirSync(path.join(tmp, 'tools')); fs.mkdirSync(path.join(tmp, 'lib'));
  fs.copyFileSync(path.join(ROOT, 'tools', 'guide-stamp.js'), path.join(tmp, 'tools', 'guide-stamp.js'));
  fs.copyFileSync(path.join(ROOT, 'lib', 'guide-topics.js'), path.join(tmp, 'lib', 'guide-topics.js'));
  const idx = JSON.parse(JSON.stringify(index));
  idx.chapters.rack.stamp = 'ffffffffff';                                   // il manuale e cambiato nel capitolo del rack
  fs.writeFileSync(path.join(tmp, 'manual-index.json'), JSON.stringify(idx));
  const run = (...a) => spawnSync(process.execPath, [path.join(tmp, 'tools', 'guide-stamp.js'), ...a], { encoding: 'utf8' });
  const src0 = fs.readFileSync(path.join(tmp, 'lib', 'guide-topics.js'), 'utf8');

  let r = run('--list');
  assert.strictEqual(r.status, 1, 'ce qualcosa da rileggere: uscita 1');
  assert.match(r.stdout, /DA RILEGGERE\s+rack\s+capitoli cambiati: rack/);
  assert.ok(!/DA RILEGGERE\s+(general|device|port|cable|ai|time)\b/.test(r.stdout), 'gli altri argomenti restano allineati');

  r = run('rack');
  assert.strictEqual(r.status, 0, r.stderr);
  const src1 = fs.readFileSync(path.join(tmp, 'lib', 'guide-topics.js'), 'utf8');
  const a = src0.split('\n'), b = src1.split('\n');
  assert.strictEqual(a.length, b.length);
  const diverse = a.map((x, i) => (x !== b[i] ? i : -1)).filter((i) => i >= 0);
  assert.strictEqual(diverse.length, 1, 'cambia UNA riga sola: ' + diverse.join(','));
  assert.match(b[diverse[0]], /reviewed: \{ 'rack': 'ffffffffff'[ ,]/);
  assert.strictEqual(run('--list').status, 0, 'dopo la conferma e tutto allineato');
  assert.strictEqual(run('rack').stdout.includes('gia allineato'), true, 'timbrare due volte e innocuo');

  assert.strictEqual(run('nonesiste').status, 2); assert.strictEqual(run('constructor').status, 2); assert.strictEqual(run().status, 2);
  delete idx.chapters.cavi;                                                 // il capitolo e sparito dal manuale: non si timbra, si riscrive l argomento
  fs.writeFileSync(path.join(tmp, 'manual-index.json'), JSON.stringify(idx));
  r = run('cable');
  assert.strictEqual(r.status, 2); assert.match(r.stderr, /non ha piu questi capitoli: cavi/);
});

test('il legame sta scritto dove serve: il modulo spiega la regola, e la guida dei manuali di _local la ricorda (se c e)', () => {
  const t = fs.readFileSync(path.join(ROOT, 'lib', 'guide-topics.js'), 'utf8');
  assert.ok(/REGOLA \(utente, 02\/12\/2026\)/.test(t) && t.includes('tools/guide-stamp.js') && t.includes('test/guide-manual.test.js'));
  const g = fs.readFileSync(path.join(ROOT, 'src', 'app-guide.js'), 'utf8');
  assert.ok(/REGOLA \(utente, 02\/12\/2026\)/.test(g) && g.includes('test/guide-manual.test.js'));
  const readme = path.join(ROOT, '_local', 'tools', 'manuali', 'README.md');
  if (fs.existsSync(readme)) assert.ok(/aggiorna anche la Guida|aggiornare la GUIDA/.test(fs.readFileSync(readme, 'utf8')), 'il README degli attrezzi dei manuali dice che la Guida si aggiorna con i PDF');
});

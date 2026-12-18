'use strict';
// ============================================================
// Giro automatico: come si ATTACCA al server (server.js) e come conta il lavoro manuale (server/automation/activity.js)
// ============================================================
//   · parte SOLO quando server.js e' il programma principale: `require('./server')` (i test, gli e2e) non avvia niente;
//   · alla chiusura ordinata (Ctrl+C, `docker stop`) un giro in volo si chiude come «stopped»;
//   · il contatore del lavoro manuale conta le richieste di rete ancora aperte, comprese quelle che il client abbandona;
//   · ogni rotta che parla con gli apparati passa dal contatore (altrimenti il giro automatico non sa che qualcuno sta scansionando).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const express = require('express');

const ROOT = path.join(__dirname, '..');
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const activity = require('../server/automation/activity');

test('server.js: il contatore si monta PRIMA del router delle rotte di rete, sull\'elenco ESPLICITO dei percorsi', () => {
  const iAct = server.indexOf('_activity.track');
  const iDisc = server.indexOf("require('./server/routes/discovery')");
  assert.ok(iAct > 0 && iDisc > 0 && iAct < iDisc, 'prima della scoperta');
  assert.ok(/app\.use\(_activity\.NETWORK_PATHS,\s*_activity\.track\)/.test(server));
});

test('ogni rotta di rete di discovery.js e\' nell\'elenco del contatore (una rotta nuova che scansiona va aggiunta)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'server', 'routes', 'discovery.js'), 'utf8');
  const rotte = [...src.matchAll(/router\.(?:get|post)\('(\/api\/[^']+)'/g)].map(m => m[1]);
  // quelle che NON toccano la rete degli apparati: l'elenco dei driver, la pianificazione (solo testo), le reti locali del server
  const senzaRete = new Set(['/api/dhcp-drivers', '/api/discover/plan', '/api/discover/networks']);
  const mancanti = rotte.filter(r => !senzaRete.has(r) && !activity.NETWORK_PATHS.includes(r));
  assert.deepEqual(mancanti, [], 'rotte che parlano con la rete e il giro automatico non vede: ' + mancanti.join(', '));
});

test('server.js: il giro parte solo da programma principale, dopo l\'ascolto, e si ferma con i segnali di chiusura', () => {
  const main = server.slice(server.indexOf('if (require.main === module) {'));
  assert.ok(/instance\(\)\.start\(\)/.test(main), 'parte nel blocco del programma principale');
  assert.ok(!/instance\(\)\.start\(\)/.test(server.slice(0, server.indexOf('if (require.main === module) {'))), 'mai a `require`');
  for (const sig of ['SIGINT', 'SIGTERM']) assert.ok(main.includes(`'${sig}'`), 'gestisce ' + sig);
  assert.ok(/instance\(\)\.stop\(\{ reason: 'stopped' \}\)/.test(main), 'alla chiusura chiude il giro in volo come «stopped»');
});

test('`require(\'./server\')` NON avvia il giro automatico', () => {
  const { instance } = require('../server/automation');
  require('../server');
  assert.equal(instance().isStarted(), false);
});

test('il contatore: una richiesta aperta conta, una finita no, una ABBANDONATA dal client nemmeno', async () => {
  const app = express();
  let release; const gate = new Promise(r => { release = r; });
  app.use('/lento', activity.track);
  app.get('/lento', async (req, res) => { await gate; res.json({ ok: true }); });
  const srv = await new Promise(r => { const s = http.createServer(app).listen(0, '127.0.0.1', () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const n0 = activity.count();
    const ctl = new AbortController();
    const a = fetch(base + '/lento', { signal: ctl.signal }).catch(() => {});
    const b = fetch(base + '/lento').then(r => r.json());
    await new Promise(r => setTimeout(r, 60));
    assert.equal(activity.count(), n0 + 2, 'due richieste aperte');
    ctl.abort(); await a;
    await new Promise(r => setTimeout(r, 60));
    assert.equal(activity.count(), n0 + 1, 'quella abbandonata dal client non resta contata');
    release(); await b;
    await new Promise(r => setTimeout(r, 30));
    assert.equal(activity.count(), n0, 'finite: zero');
  } finally { release(); srv.close(); }   // si libera comunque la richiesta rimasta aperta: chiudere il server aspetterebbe per sempre
});

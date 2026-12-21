'use strict';
// ============================================================
// La versione della forma del progetto: 4 («Sistema operativo» separato dal firmware), e un file piu' recente di questa app lo dice
// ============================================================
// La forma e' cresciuta (retro, telaio, mensola, prese dei PDU, contatore degli id) restando a 2. Ora e' 3 (nessun passo di migrazione: sono campi
// additivi). Un file piu' alto di quello che l'app conosce si apre, e si CONSERVA la sua versione, ma l'app lo dice una volta: un campo che non conosce
// non e' ne' disegnato ne' tutelato.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { PROJECT_STATE_SCHEMA_VERSION } = require('../lib/project-format.js');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

test('la versione corrente e\' 4', () => assert.equal(PROJECT_STATE_SCHEMA_VERSION, 4));

let APP;
test("carica l'app nel DOM finto", () => { APP = loadApp(path.join(__dirname, '..')); assert.ok(APP.ctx); });
const J = (code) => JSON.parse(run(APP.ctx, "(() => { try { " + code + " } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.message||e) }); } })()"));
const MIGRA = (incoming, opts) => J(`
  let timers = 0; const _st = setTimeout; setTimeout = (f, ms) => { timers++; return _st(f, ms); };
  const s = ${incoming === undefined ? '{}' : '{ schemaVersion: ' + incoming + ' }'};
  Object.assign(s, { nodes: [], racks: [], links: [], ports: {} });
  const out = _migrateState(s${opts ? ', ' + opts : ''});
  return JSON.stringify({ ok: true, v: out.schemaVersion, avvisi: timers });`);

test('un progetto a 2, a 3, a 4 o senza versione si apre senza avviso e prende 4', () => {
  for (const v of [1, 2, 3, 4, undefined]) {
    const r = MIGRA(v);
    assert.ok(r.ok, r.err);
    assert.equal(r.v, 4, 'versione ' + v);
    assert.equal(r.avvisi, 0, 'nessun avviso per la versione ' + v);
  }
});

test('un progetto di una versione PIU\' ALTA si apre, la sua versione si conserva, e l\'app lo dice', () => {
  const r = MIGRA(7);
  assert.ok(r.ok, r.err);
  assert.equal(r.v, 7, 'non si abbassa in silenzio');
  assert.equal(r.avvisi, 1, 'un avviso');
});

test('una fotografia da guardare (storica) non mostra l\'avviso', () => {
  const r = MIGRA(7, '{ historic: true }');
  assert.equal(r.v, 7);
  assert.equal(r.avvisi, 0);
});

test('l\'avviso c\'e\' in italiano e in inglese, con il numero del file e quello dell\'app', () => {
  const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'lib', 'i18n.js'), 'utf8');
  const keys = src.match(/'msg\.schema\.newer': '[^\n]*\{n\}[^\n]*\{cur\}/g) || [];
  assert.equal(keys.length, 2, 'IT ed EN, entrambe con {n} e {cur}');
});

// Schema 3 → 4: all'apertura il vecchio «Firmware / OS» riempie il menu «Sistema operativo», una volta sola.
test('un progetto a 3 riceve il sistema operativo dal testo; a 4 non si ripassa', () => {
  const run3 = (v, osType) => J(`
    const s = { schemaVersion: ${v}, racks: [], links: [], ports: {}, nodes: [{ id: 'n1', type: 'pc', name: 'A', x: 1, y: 1, firmwareVer: 'Ubuntu 22.04', firmwareVerManual: true ${osType ? ", osType: '" + osType + "'" : ''} }] };
    const n = _migrateState(s).nodes[0];
    return JSON.stringify({ ok: true, os: (n.spec && n.spec.osType) || n.osType || '', fw: n.firmwareVer, lock: !!n.osManual });`);
  assert.deepEqual(run3(3), { ok: true, os: 'ubuntu', fw: 'Ubuntu 22.04', lock: true });
  assert.deepEqual(run3(3, 'debian'), { ok: true, os: 'debian', fw: 'Ubuntu 22.04', lock: false });
  assert.deepEqual(run3(4), { ok: true, os: '', fw: 'Ubuntu 22.04', lock: false }, 'a 4 «non dichiarato» resta tale');
});

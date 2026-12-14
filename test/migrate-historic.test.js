'use strict';
// ============================================================
// Una FOTOGRAFIA che si guarda (Time Machine) non e' il progetto in uso: la sua migrazione non tocca la pagina
// ============================================================
// enterTimeTravel passa lo stato della fotografia da _migrateState — stessa rinumerazione degli id del progetto di adesso, perche' il
// confronto li accoppi per id. Ma _migrateState scriveva anche `store._dhcpLeases` (la cache letta da Verifica, IPAM, auto-poll VLAN e
// Scopri) e programmava l'avviso «aggregato rimosso»: uscendo dal passato i lease restavano quelli della fotografia, e l'avviso compariva per
// un LAG che si era gia' visto. `{ historic: true }` tiene la migrazione e toglie i due effetti.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

let APP;
test("carica l'app nel DOM finto", () => { APP = loadApp(path.join(__dirname, '..')); assert.ok(APP.ctx); });
const J = (code) => JSON.parse(run(APP.ctx, "(() => { try { " + code + " } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.message||e) }); } })()"));

// Due stati: il VIVO con il suo lease, e una FOTOGRAFIA con un altro lease e un cavo-LAG verso un elemento passivo (quello che fa partire l'avviso).
const PREPARA = `
  state = _buildDefaultState(); _migrateState(state);
  state.dhcpSources = [{ id: 'vivo', leases: [{ mac: 'AA:AA:AA:AA:AA:01', ip: '10.0.0.10', state: 'active', expiry: null }] }];
  _migrateState(state);   // il progetto in uso: scrive i suoi lease
  const foto = () => ({
    ...JSON.parse(JSON.stringify(_buildDefaultState())),
    nodes: [ { id: 'sw1', type: 'switch', name: 'SW', ports: 8, x: 100, y: 100 }, { id: 'pp1', type: 'patchpanel', name: 'PP', ports: 8, x: 300, y: 100 } ],
    links: [ { id: 'l1', src: 'sw1-1', dst: 'pp1-1', lagLogicalKey: 'k1' } ],
    dhcpSources: [{ id: 'passato', leases: [{ mac: 'BB:BB:BB:BB:BB:02', ip: '10.9.9.9', state: 'active', expiry: null }] }],
  });
  let timers = 0; const _st = setTimeout; setTimeout = (f, ms) => { timers++; return _st(f, ms); };
`;

test('una fotografia migrata come storica lascia i lease VIVI e non programma nessun avviso', () => {
  const r = J(PREPARA + `
    const prima = JSON.stringify(window._dhcpLeases || _dhcpLeases);
    const t0 = timers;
    _migrateState(foto(), { historic: true });
    return JSON.stringify({ ok:true, leasesInvariati: JSON.stringify(window._dhcpLeases || _dhcpLeases) === prima, timer: timers - t0, macVivo: (window._dhcpLeases || _dhcpLeases).map(l => l.mac) });`);
  assert.ok(r.ok, r.err);
  assert.deepEqual(r.macVivo, ['AA:AA:AA:AA:AA:01'], 'i lease sono quelli del progetto in uso');
  assert.equal(r.leasesInvariati, true);
  assert.equal(r.timer, 0, 'nessun avviso programmato');
});

test('controprova: la STESSA fotografia migrata come progetto in uso cambia i lease e programma l\'avviso', () => {
  const r = J(PREPARA + `
    const t0 = timers;
    _migrateState(foto());
    return JSON.stringify({ ok:true, timer: timers - t0, mac: (window._dhcpLeases || _dhcpLeases).map(l => l.mac) });`);
  assert.ok(r.ok, r.err);
  assert.deepEqual(r.mac, ['BB:BB:BB:BB:BB:02'], 'il caricamento di un progetto aggiorna i lease: e\' voluto');
  assert.ok(r.timer >= 1, 'e l\'avviso c\'e\': senza questa riga il test sopra non proverebbe niente');
});

test('la migrazione storica fa il resto uguale: la rinumerazione degli id e la pulizia del LAG restano', () => {
  const r = J(PREPARA + `
    const s = _migrateState(foto(), { historic: true });
    return JSON.stringify({ ok:true, lag: !!(s.links[0] && (s.links[0].lagLogicalKey || s.links[0].lagMemberPair)), ids: s.nodes.map(n => n.id) });`);
  assert.ok(r.ok, r.err);
  assert.equal(r.lag, false, 'il tag LAG sul cavo verso un passivo si toglie anche nella fotografia');
  assert.deepEqual(r.ids, ['sw1', 'pp1']);
});

test('enterTimeTravel migra la fotografia come storica', () => {
  const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'src', 'app-time-travel.js'), 'utf8');
  assert.match(src, /_migrateState\(grezzo, \{ historic: true \}\)/);
});

'use strict';
// Regressione: il "cavo fantasma" (porta down da N sync) NON deve scattare su una
// porta cablata A MANO senza ifName. Quelle porte non sono verificabili per-porta
// (manual-first, come lo skip in applyPollResult): il loro `status` puo' essere
// stantio o mis-mappato da un vecchio sync posizionale -> falso allarme.
// Usa la DOM-stub harness (come snmp-portmap.test.js).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');

let APP;
test('load app (drift-streak-manual)', () => { APP = loadApp(ROOT); assert.ok(APP.ctx); });

test('cavo fantasma: porta manuale (no ifName) NON conta; porta ifName inactive SI', () => {
  const out = run(APP.ctx, `(() => {
    state = _buildDefaultState();
    state.nodes.push(
      { id:'sw1', type:'switch', name:'SW1', ports:8, ip:'10.0.0.1', snmpStatus:'ok' },
      { id:'sw2', type:'switch', name:'SW2', ports:8, ip:'10.0.0.2', snmpStatus:'ok' },
      { id:'pcM', type:'pc', name:'PCM', ports:1, ip:'10.0.0.50' },
      { id:'pcI', type:'pc', name:'PCI', ports:1, ip:'10.0.0.51' }
    );
    // porta MANUALE senza ifName, status inactive stantio + streak gia' alto
    state.ports['sw1-1'] = { status:'inactive', downStreak:5 };
    state.ports['pcM-1'] = { status:'active' };
    // porta SNMP-mappata (ifName) e MISURATA giu' (operUp:false, non solo 'status'
    // stantio: e' la misura a valere) + streak alto
    state.ports['sw2-1'] = { status:'inactive', operUp:false, ifName:'GigabitEthernet0/0', downStreak:5 };
    state.ports['pcI-1'] = { status:'active' };
    state.links.push(
      { id:'cM', src:'pcM-1', dst:'sw1-1', autoLinked:true },   // cavo DEDOTTO sulla porta manuale (no ifName)
      { id:'cI', src:'pcI-1', dst:'sw2-1', autoLinked:true }    // cavo DEDOTTO sulla porta ifName
    );
    if(typeof _invalidateIdx==='function') _invalidateIdx();
    const docSnap = _driftBuildDocSnapshot();
    const report = _driftComputeFromDoc(docSnap, {});
    return JSON.stringify({
      ghosts: (report.ghostCable||[]).map(g=>g.id).sort(),
      streakManual: state.ports['sw1-1'].downStreak,
      streakIfName: state.ports['sw2-1'].downStreak,
    });
  })()`);
  const r = JSON.parse(out);
  assert.deepEqual(r.ghosts, ['cI'], 'solo il cavo sulla porta con ifName e fantasma; quello manuale no');
  assert.equal(r.streakManual, 0, 'la porta manuale (no ifName) ha lo streak azzerato');
  assert.ok(r.streakIfName >= 3, 'la porta ifName inactive continua ad accumulare streak');
});

// «Senza link» (ambra) vale per una porta con un CAVO. Il caso reale: l'uplink e' passato dalla porta 6 alla 9, il cavo vecchio sulla 6
// e' stato tolto, ma lo `downStreak` (3) era salvato nel progetto e la porta restava ambra — vuota, e comunque «da guardare».
test('porta SENZA cavo: lo streak si azzera e la porta torna neutra (niente ambra su una porta vuota)', () => {
  const out = run(APP.ctx, `(() => {
    state = _buildDefaultState();
    state.nodes.length = 0; state.links.length = 0; state.ports = {};
    state.nodes.push({ id:'sw', type:'switch', name:'SW', ports:8, ip:'10.0.0.1', snmpStatus:'ok' },
                     { id:'pc', type:'pc', name:'PC', ports:1, ip:'10.0.0.50' });
    state.ports['sw-6'] = { status:'inactive', operUp:false, ifName:'lan5', downStreak:3 };   // ex porta dell'uplink: nessun cavo
    state.ports['sw-9'] = { status:'inactive', operUp:false, ifName:'lan8', downStreak:3 };   // porta CON cavo, giu'
    state.links.push({ id:'c', src:'pc-1', dst:'sw-9', autoLinked:true });
    if(typeof _invalidateIdx==='function') _invalidateIdx();
    const docSnap = _driftBuildDocSnapshot();
    // il Sync toglie il cavo DOPO l'istantanea: la porta 9 ora e' vuota anche lei
    const dopoSync = JSON.parse(JSON.stringify(docSnap));
    _driftComputeFromDoc(docSnap, {});
    const conCavo = state.ports['sw-9'].downStreak, vuota = state.ports['sw-6'].downStreak;
    state.links.length = 0;
    _driftComputeFromDoc(dopoSync, {});
    return JSON.stringify({ vuota, conCavo, dopoSync: state.ports['sw-9'].downStreak,
      ombra: portShade(state.ports['sw-6'], DOWN_STREAK_N), ombraDopo: portShade(state.ports['sw-9'], DOWN_STREAK_N) });
  })()`);
  const r = JSON.parse(out);
  assert.equal(r.vuota, 0, 'sw-6 non ha cavo: lo streak vecchio non resta a tingerla');
  assert.equal(r.ombra, null, 'e la porta non e\' piu\' «senza link»');
  assert.ok(r.conCavo >= 3, 'una porta CON cavo e giu\' continua ad accumulare: l\'ambra resta per chi ha un cavo che non passa');
  assert.equal(r.dopoSync, 0, 'toglie il cavo (anche dopo l\'istantanea presa prima del Sync) e lo streak se ne va');
  assert.equal(r.ombraDopo, null);
});

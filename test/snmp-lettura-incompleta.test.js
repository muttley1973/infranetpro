'use strict';
// ============================================================================
// Una lettura INCOMPLETA non deve far rientrare fra le porte la CPU (eth0/switch) né alzare il conteggio
// ============================================================================
// Il caso (08/12/2026, GS1900-24 con OpenWrt): la classificazione delle interfacce (quali righe sono porte) dipende dalla tabella del bridge
// (dot1dBasePortIfIndex). Se quella tabella è TAGLIATA — un timeout, il tetto di 25 s che salta il fondo dell'elenco, come già misurato sullo stesso
// apparato per l'ENTITY-MIB — la classificazione non ha più la prova: `eth0` e `switch` tornavano fra le porte (28 invece di 26), il conteggio saliva a 28
// e ci restava ANCHE alla lettura completa dopo, con una porta fantasma `sw10-28 = switch`. Trovato rompendo il codice con una lettura incompleta.
//   · il lettore sa se una base è stata letta per intero (`walkSession` → `__failedBases`) e, se la tabella del bridge è tagliata, NON classifica e dice
//     `interfacesIncomplete`; una tabella semplicemente VUOTA (l'agente non la ha) resta silenzio, non allarme;
//   · chi applica la lettura, su un apparato che ha già porte, non aggiunge porte e non alza il conteggio; al primo giro (nessuna porta) la applica com'è.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { extractData, OID, walkSession } = require('../drivers/snmp.js')._internals;
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');
const B = (s) => Buffer.from(s, 'utf8');
const mac = (n) => Buffer.from([0xbc, 0xcf, 0x4f, 0xd0, 0x41, n]);
const BASE = 0x32;

/** Uno switch Linux: lan1…lanN (porte del bridge) + eth0/switch/switch.1 col MAC di base. `tagliata`: la tabella del bridge è stata TAGLIATA (con `quante` righe lette). */
function lettura({ lanes = 4, tagliata = false, quante = 0, senzaTabella = false, sistema = true, macUnici = false } = {}) {
  const vbs = { [`${OID.sysObjectID}.0`]: '1.3.6.1.4.1.8072.3.2.10' };
  const iface = (idx, name, m) => { vbs[`${OID.ifDescr}.${idx}`] = B(name); vbs[`${OID.ifType}.${idx}`] = 6; vbs[`${OID.ifPhysAddress}.${idx}`] = m; vbs[`${OID.ifOperStatus}.${idx}`] = 1; };
  for (let i = 1; i <= lanes; i++) {
    iface(2 + i, `lan${i}`, mac(BASE + i - 1));
    if (!senzaTabella && (!tagliata || i <= quante)) vbs[`${OID.bridgePortIf}.${i}`] = 2 + i;
  }
  if (sistema) { iface(2, 'eth0', macUnici ? mac(0x70) : mac(BASE)); iface(31, 'switch', macUnici ? mac(0x71) : mac(BASE)); iface(32, 'switch.1', macUnici ? mac(0x71) : mac(BASE)); }
  if (tagliata || senzaTabella) Object.defineProperty(vbs, '__failedBases', { value: new Set(tagliata ? [OID.bridgePortIf] : []), enumerable: false });
  return vbs;
}
const nomi = (a) => a.map((p) => p.name);

test('lettura completa: eth0/switch di servizio, switch.1 logica, nessuna bandiera', () => {
  const r = extractData(lettura());
  assert.deepEqual(nomi(r.interfaces), ['lan1', 'lan2', 'lan3', 'lan4']);
  assert.deepEqual(nomi(r.serviceInterfaces), ['eth0', 'switch']);
  assert.equal(r.interfacesIncomplete, undefined, 'una lettura intera non porta la bandiera (le 468 walk del corpus restano identiche)');
});

test('tabella del bridge TAGLIATA del tutto: non si classifica (niente «di servizio») e la lettura si dichiara incompleta', () => {
  const r = extractData(lettura({ tagliata: true, quante: 0 }));
  assert.equal(r.interfacesIncomplete, true);
  assert.deepEqual(nomi(r.serviceInterfaces), [], 'senza la prova non si decide');
});

test('tabella del bridge tagliata A META: le porte non ancora lette NON passano per «di servizio» (porte vere nascoste)', () => {
  const r = extractData(lettura({ lanes: 10, tagliata: true, quante: 4 }));
  assert.equal(r.interfacesIncomplete, true);
  assert.deepEqual(nomi(r.serviceInterfaces), [], 'con la tabella a meta\' le lan5…lan10 sarebbero sparite dalle porte');
  assert.ok(nomi(r.interfaces).includes('lan10'));
});

test('tabella del bridge VUOTA (l\'agente non la ha, nessun errore): silenzio, non allarme — come prima', () => {
  const r = extractData(lettura({ senzaTabella: true }));
  assert.equal(r.interfacesIncomplete, undefined);
});

test('tabella tagliata ma niente MAC ripetuti (un router senza BRIDGE-MIB): niente da perdere, nessuna bandiera', () => {
  const r = extractData(lettura({ tagliata: true, quante: 0, sistema: false, lanes: 3 }));
  assert.equal(r.interfacesIncomplete, undefined, 'un apparato senza la forma ambigua non viene frenato');
});

test('una delle tabelle da cui si classifica (tipo, MAC, ifStack) tagliata: la lettura e\' incompleta anche senza MAC ripetuti', () => {
  for (const base of [OID.ifType, OID.ifPhysAddress, OID.ifStackStatus]) {
    const v = lettura({ sistema: false, lanes: 3 });
    Object.defineProperty(v, '__failedBases', { value: new Set([base]), enumerable: false });
    assert.equal(extractData(v).interfacesIncomplete, true, `tagliata ${base}`);
  }
});

test('walkSession: una base che va in errore o che il tetto salta entra in `__failedBases` (e non e\' un varbind)', async () => {
  const S = (s) => Buffer.from(s);
  const sess = { subtree(base, maxReps, feedCb, doneCb) {
    if (base === OID.sysName) return setImmediate(() => { feedCb([{ oid: OID.sysName + '.0', value: S('SW') }]); doneCb(null); });
    if (base === OID.bridgePortIf) return setImmediate(() => doneCb(new Error('Request timed out')));
    setImmediate(() => doneCb(null));
  } };
  const vbs = await walkSession(sess, { deadline: Date.now() + 20000 });
  assert.ok(vbs.__failedBases instanceof Set);
  assert.ok(vbs.__failedBases.has(OID.bridgePortIf), 'la tabella che e\' andata in timeout e\' segnata');
  assert.ok(!Object.keys(vbs).includes('__failedBases'), 'non e\' enumerabile: nessun codice che scorre i varbind lo trova');
  assert.ok(!vbs.__failedBases.has(OID.ifType), 'una base letta (anche se vuota) non e\' segnata');
});

// ---- chi applica la lettura -------------------------------------------------------------------------------------------------------------------------
const nodoDopo = (letture, nodo = {}) => {
  const ctx = loadApp(ROOT).ctx;
  run(ctx, `state = _buildDefaultState(); state.nodes.length=0; state.links.length=0; state.ports={}; state.racks.length=0;
    state.nodes.push(Object.assign({id:'sw',type:'switch',name:'SW',ports:0}, ${JSON.stringify(nodo)})); if(typeof _invalidateIdx==='function') _invalidateIdx();`);
  let out = null;
  for (const l of letture) {
    const d = JSON.parse(JSON.stringify(extractData(l)));
    out = JSON.parse(run(ctx, `applyPollResult('sw', ${JSON.stringify(d)}, {noHistory:true, noRender:true}); JSON.stringify((() => { const n = state.nodes[0];
      const ks = Object.keys(state.ports).filter(k => /^sw-\\d+$/.test(k)).sort((a,b)=>a.split('-')[1]-b.split('-')[1]);
      return { ports: n.ports, real: n.portsReal === undefined ? null : n.portsReal, porte: ks.map(k => k.slice(3) + '=' + state.ports[k].ifName), servizio: (n.serviceInterfaces || []).map(s => s.name) }; })())`));
  }
  return out;
};

test('apparato che ha già le porte: una lettura incompleta NON ne aggiunge, NON alza il conteggio e NON tocca l\'elenco di servizio — e la lettura completa dopo lo trova com\'era', () => {
  const r = nodoDopo([lettura(), lettura({ tagliata: true, quante: 0 }), lettura()]);
  assert.deepEqual(r.porte, ['1=lan1', '2=lan2', '3=lan3', '4=lan4'], 'nessuna porta fantasma');
  assert.equal(r.ports, 4);
  assert.deepEqual(r.servizio, ['eth0', 'switch']);
});

test('…e nel mezzo, durante la lettura incompleta, nessuna porta fantasma e nessun conteggio alzato', () => {
  const r = nodoDopo([lettura(), lettura({ tagliata: true, quante: 0 })]);
  assert.equal(r.ports, 4, 'la lettura incompleta non alza il conteggio (era 6)');
  assert.deepEqual(r.porte, ['1=lan1', '2=lan2', '3=lan3', '4=lan4']);
  assert.deepEqual(r.servizio, ['eth0', 'switch'], 'l\'elenco di servizio della lettura intera resta');
});

test('primo giro (nessuna porta ancora): la lettura incompleta si applica com\'e\' — senza, un apparato nuovo non avrebbe porte', () => {
  const r = nodoDopo([lettura({ tagliata: true, quante: 0 })]);
  assert.ok(r.porte.length >= 4, 'le porte nascono comunque');
});

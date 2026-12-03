'use strict';
// ============================================================
// La VERSIONE dello spanning-tree nel pannello dello switch e sul LED — disegnati davvero (stub DOM, due lingue)
// ============================================================
// La scheda «Spanning-tree» ha una riga «Versione» (lib/stp-mode.js): il nome del protocollo e, nel suggerimento,
// cosa vuol dire e da quale MIB e' stato letto. L'AMBITO nel titolo («albero predefinito») si precisa solo dove la
// modalita' di fornitore lo dimostra: Cisco PVST+/Rapid-PVST+ → «VLAN 1», Cisco MST → «istanza 0 (CIST)». Lo stesso
// ambito arriva al suggerimento del LED di una porta bloccata: la scheda e il rack non raccontano due storie.
// Dati recitati (nessuna rete vera): le forme sono quelle che scrive `src/app-snmp.js` dopo un poll riuscito.
// ============================================================
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');
let APP;
test('load app (stp-mode-card)', () => { APP = loadApp(ROOT); assert.ok(APP.ctx); });

const AT = '2026-12-02T12:00:00.000Z';
const ALBERO = { scope: 'default', isRoot: false, rootMac: '02:00:00:00:00:01', rootPriority: 32768, rootSysId: 1, rootCost: 4,
  rootPortIfIndex: 1, rootPortName: 'Gi0/0', topologyChanges: 2, blocked: [{ ifIndex: 2, name: 'Gi0/1', state: 'blocking' }], at: AT };

// Disegna il pannello dello switch e il suggerimento del LED della sua porta 2 (bloccata). `stp`/`stpMode` come li scrive il poll.
function disegna(lang, { stp = ALBERO, stpMode = null } = {}) {
  const out = run(APP.ctx, `(() => {
    try {
      setLang(${JSON.stringify(lang)});
      state = _buildDefaultState(); if(typeof _migrateState==='function') _migrateState(state);
      state.nodes = []; state.links = []; state.ports = {};
      state.nodes.push({ id:'sw1', type:'switch', name:'SW1', rackId:state.currentRack, rackU:1, sizeU:1, ports:4, ip:'10.0.0.1',
        snmpStatus:'ok', snmpLastOk:${JSON.stringify(AT)},
        integration:{ driver:'snmp-v2c', host:'10.0.0.1', lastPoll:${JSON.stringify(AT)},
          stp:${JSON.stringify(stp)}, stpMode:${JSON.stringify(stpMode && { ...stpMode, at: AT })} } });
      state.ports['sw1-2'] = { ifName:'Gi0/1', stpBlocked:'blocking' };
      if(typeof _invalidateIdx==='function') _invalidateIdx();
      _propsExplicit = true; selType='node'; selId='sw1'; renderProps();
      const html = document.getElementById('props-panel').innerHTML || '';
      const tip = String(portTip('sw1-2'));
      setLang('it');
      return JSON.stringify({ ok:true, html, tip });
    } catch(e){ try{ setLang('it'); }catch(_){} return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, 'il pannello lancia: ' + r.err);
  return r;
}
// La card spanning-tree, e la riga «Versione» con il suo suggerimento.
const card = (html) => { const i = html.indexOf('fa-sitemap'); assert.ok(i > 0, 'la card spanning-tree c\'e\''); return html.slice(i - 200, i + 3000); };
const titolo = (html) => card(html).match(/fa-sitemap[^>]*><\/i>([^<]*)</)[1];

test('Cisco PVST+: «Versione PVST+ (Cisco)», titolo «VLAN 1», LED «STP blocking · VLAN 1»', () => {
  const { html, tip } = disegna('it', { stpMode: { mode: 'pvst', source: 'cisco' } });
  assert.match(titolo(html), /Spanning-tree · VLAN 1/);
  assert.match(card(html), /Versione<\/span>[^]*?PVST\+ \(Cisco\)/);
  assert.match(card(html), /data-tip="PVST\+ \(Cisco\): un albero per ogni VLAN[^"]*Letta dalla MIB Cisco/);
  assert.match(tip, /STP blocking · VLAN 1/);
});

test('Cisco MST: titolo «istanza 0 (CIST)» e lo stesso sul LED', () => {
  const { html, tip } = disegna('it', { stpMode: { mode: 'mst', source: 'cisco' } });
  assert.match(titolo(html), /istanza 0 \(CIST\)/);
  assert.match(card(html), /MST \(Cisco\)/);
  assert.match(tip, /STP blocking · istanza 0 \(CIST\)/);
});

test('versione dallo STANDARD: il nome c\'e\', l\'ambito resta «albero predefinito» (sulla scheda e sul LED)', () => {
  const { html, tip } = disegna('it', { stpMode: { mode: 'rstp', source: 'standard' } });
  assert.match(titolo(html), /albero predefinito/);
  assert.match(card(html), /RSTP \(802\.1w\)/);
  assert.match(card(html), /Letta dalla MIB standard \(RSTP-MIB, dot1dStpVersion\)/);
  assert.match(tip, /STP blocking · albero predefinito/);
});

test('versione NON letta: la riga dice «non letta», mai una versione per difetto', () => {
  const { html, tip } = disegna('it', { stpMode: null });
  const riga = card(html).match(/Versione<\/span><span[^>]*>([^<]*)</);
  assert.ok(riga, 'la riga «Versione» c\'e\' anche senza lettura');
  assert.equal(riga[1], 'non letta', 'nessun protocollo nominato senza una lettura');
  assert.match(titolo(html), /albero predefinito/);
  assert.match(tip, /STP blocking · albero predefinito/);
});

test('core Cisco: albero della VLAN 1 non letto ma modalita\' letta → «PVST+ (Cisco)» e «non letto», insieme', () => {
  const { html } = disegna('it', { stp: null, stpMode: { mode: 'pvst', source: 'cisco' } });
  assert.match(card(html), /PVST\+ \(Cisco\)/);
  assert.match(card(html), /Radice<\/span>[^]*?non letta/);
  assert.match(titolo(html), /VLAN 1/);
});

// ---- Dal POLL alla scheda: il percorso vero (extractData → applyPollResult → pannello e LED), non uno stato seminato ----
const { extractData, CISCO_STPX_TYPE, OID } = require('../drivers/snmp.js')._internals;
const { ciscoPoll } = require('./fixtures/stp-poll.js');
const CISCO_SYS = '1.3.6.1.4.1.9.1.9999';   // enterprise 9: il numero di modello e' finto (fixture sintetica)
const pollJson = (extra) => JSON.parse(JSON.stringify(extractData({ ...ciscoPoll({ po1State: 2 }), [`${OID.sysObjectID}.0`]: CISCO_SYS, ...extra })));

function dopoIPoll(sequenza) {
  const out = run(APP.ctx, `(() => {
    try {
      setLang('it');
      state = _buildDefaultState(); if(typeof _migrateState==='function') _migrateState(state);
      state.nodes = []; state.links = []; state.ports = {};
      state.nodes.push({ id:'swx', type:'switch', name:'SWX', rackId:state.currentRack, rackU:1, sizeU:1, ports:5, ip:'10.0.0.1' });
      if(typeof _invalidateIdx==='function') _invalidateIdx();
      const passi = [];
      for (const d of ${JSON.stringify(sequenza)}) {
        applyPollResult('swx', d, { noHistory:true });
        const n = state.nodes.find(x => x.id === 'swx');
        const pid = Object.keys(state.ports).find(p => state.ports[p] && state.ports[p].stpBlocked);
        passi.push({ stpMode: n.integration && n.integration.stpMode, tip: pid ? String(portTip(pid)) : '' });
      }
      return JSON.stringify({ ok:true, passi });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, 'applyPollResult lancia: ' + r.err);
  return r.passi;
}

test('dal poll: la versione Cisco arriva su `integration.stpMode` (con la data) e precisa l\'ambito sul LED; un poll che non la dice la CANCELLA; un poll fallito non la tocca', () => {
  const conPvst = pollJson({ [`${CISCO_STPX_TYPE}.0`]: 1 });
  const senza = pollJson({});
  const [a, b, c] = dopoIPoll([conPvst, { ok: false }, senza]);
  assert.equal(a.stpMode && a.stpMode.mode, 'pvst');
  assert.equal(a.stpMode.source, 'cisco');
  assert.ok(a.stpMode.at, 'la lettura porta la sua data, come `stp`');
  assert.match(a.tip, /STP blocking · VLAN 1/, 'il LED del membro del Po bloccato dice l\'ambito della scheda');
  assert.deepEqual(b.stpMode, a.stpMode, 'poll fallito: non si e\' misurato ne\' smentito (resta com\'era, con la sua data)');
  assert.equal(c.stpMode, null, 'una versione di ieri non sopravvive a un poll riuscito che non la dice');
  assert.match(c.tip, /STP blocking · albero predefinito/);
});

// ---- Aruba CX in RPVST: un albero per VLAN (fixture SINTETICA nella forma della MIB e del banco: test/fixtures/stp-poll.js) ----
const { arubaPoll, CORE } = require('./fixtures/stp-poll.js');
const PER_VLAN = { scope: 'per-vlan', at: AT,
  trees: [{ vlan: 99, rootMac: CORE, rootPriority: 32768, rootCost: 20000, isRoot: false, rootPortIfIndex: 1, rootPortName: '1/1/1', topologyChanges: 5 }],
  blocked: [{ ifIndex: 2, name: '1/1/2', state: 'broken', vlan: 99, reason: 'rootGuard' }, { ifIndex: 9, name: '1/1/9', state: 'blocking', vlan: 99 }] };

test('Aruba RPVST: la scheda dice «per VLAN», una riga per VLAN, e le porte bloccate con la loro VLAN (e la ragione)', () => {
  const { html } = disegna('it', { stp: PER_VLAN, stpMode: { mode: 'aruba-rpvst', source: 'aruba' } });
  assert.match(titolo(html), /Spanning-tree · per VLAN/);
  assert.match(card(html), /Versione<\/span>[^]*?RPVST \(Aruba\)/);
  assert.match(card(html), /VLAN 99<\/span><span[^>]*>50:25:c2:00:29:00 · priorità 32768 · costo 20000 · porta radice 1\/1\/1 · 5 cambi</);
  assert.match(card(html), /Porte bloccate<\/span><span[^>]*>1\/1\/2 \(VLAN 99, root guard\), 1\/1\/9 \(VLAN 99\)</);
  const en = disegna('en', { stp: PER_VLAN, stpMode: { mode: 'aruba-rpvst', source: 'aruba' } });
  assert.match(titolo(en.html), /per VLAN/);
  assert.match(card(en.html), /root port 1\/1\/1 · 5 changes/);
});

function dopoIPollAruba(sequenza) {
  const out = run(APP.ctx, `(() => {
    try {
      setLang('it');
      state = _buildDefaultState(); if(typeof _migrateState==='function') _migrateState(state);
      state.nodes = []; state.links = []; state.ports = {};
      state.nodes.push({ id:'swa', type:'switch', name:'ARUBA-CX', rackId:state.currentRack, rackU:1, sizeU:1, ports:12, ip:'10.0.0.34' });
      if(typeof _invalidateIdx==='function') _invalidateIdx();
      const passi = [];
      for (const d of ${JSON.stringify(sequenza)}) {
        applyPollResult('swa', d, { noHistory:true });
        const pid = Object.keys(state.ports).find(p => state.ports[p] && state.ports[p].ifName === '1/1/9');
        const pi = pid ? state.ports[pid] : {};
        passi.push({ blk: pi.stpBlocked || null, vlans: pi.stpBlockedVlans || null, tip: pid ? String(portTip(pid)) : '' });
      }
      return JSON.stringify({ ok:true, passi });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, 'applyPollResult lancia: ' + r.err);
  return r.passi;
}

test('dal poll Aruba RPVST al LED: «STP blocking · VLAN 99»; in MSTP la VLAN se ne va col segno', () => {
  const rpvst = JSON.parse(JSON.stringify(extractData(arubaPoll())));
  const mstp = JSON.parse(JSON.stringify(extractData(arubaPoll({ roles: { 1: 1, 2: 3, 9: 2 } }))));
  const [a, b] = dopoIPollAruba([rpvst, mstp]);
  assert.equal(a.blk, 'blocking');
  assert.deepEqual(a.vlans, [99]);
  assert.match(a.tip, /STP blocking · VLAN 99/);
  assert.equal(b.blk, null, 'in MSTP la tabella standard dice «inoltra» e vale: nessun segno');
  assert.equal(b.vlans, null, 'le VLAN non sopravvivono al segno');
});

test('le VLAN del blocco scadono con il segno (forgetPortMeasure)', () => {
  const { forgetPortMeasure } = require('../lib/port-state.js');
  const pi = { ifName: '1/1/9', stpBlocked: 'blocking', stpBlockedVlans: [99] };
  assert.equal(forgetPortMeasure(pi), true);
  assert.equal('stpBlocked' in pi, false);
  assert.equal('stpBlockedVlans' in pi, false);
});

test('in INGLESE: «Version», «instance 0 (CIST)», «not read»', () => {
  const mst = disegna('en', { stpMode: { mode: 'mst', source: 'cisco' } });
  assert.match(card(mst.html), /Version<\/span>[^]*?MST \(Cisco\)/);
  assert.match(titolo(mst.html), /instance 0 \(CIST\)/);
  assert.match(mst.tip, /STP blocking · instance 0 \(CIST\)/);
  const none = disegna('en', { stpMode: null });
  assert.match(card(none.html), /Version<\/span>[^]*?not read/);
  assert.match(titolo(none.html), /default tree/);
});

// ---- Cisco: porte bloccate di OGNI albero (dalla tabella dei ruoli) ----------------------------------------------
const MST_RUOLI = { scope: 'default', isRoot: false, rootMac: '02:00:00:00:00:01', rootPriority: 32768, rootSysId: 0, rootCost: 0,
  rootBridgePort: 1, blockedTrees: 'instance', blocked: [{ bridgePort: 7, state: 'blocking', instance: 0 }], at: AT };

test('Cisco MST con i ruoli: porta radice e porta bloccata col NUMERO STP, «tutte le istanze», e la frase sul titolo lo dice', () => {
  const { html } = disegna('it', { stp: MST_RUOLI, stpMode: { mode: 'mst', source: 'cisco' } });
  assert.match(card(html), /data-tip="[^"]*Prio\.Nbr[^"]*"><span[^>]*>Porta radice<\/span><span[^>]*>porta STP 1</);
  assert.match(card(html), /Porte bloccate, tutte le istanze<\/span><span[^>]*>porta STP 7 \(istanza 0\)</);
  // La frase sul titolo e' lunga: sta prima del ritaglio di `card`, si cerca in tutto il pannello.
  assert.match(html, /data-tip="[^"]*le porte bloccate si leggono per tutte le istanze[^"]*"><i class="fas fa-sitemap"/);
  const en = disegna('en', { stp: MST_RUOLI, stpMode: { mode: 'mst', source: 'cisco' } });
  assert.match(card(en.html), /Blocked ports, all instances<\/span><span[^>]*>STP port 7 \(instance 0\)</);
});

test('Cisco Rapid-PVST+ senza radice leggibile: «non letta» E le porte bloccate, una voce per porta con le sue VLAN a intervalli', () => {
  const una = (vlan) => ({ ifIndex: 8, bridgePort: 8, name: 'Gi1/3', state: 'blocking', vlan });
  const stp = { scope: 'default', rootUnread: true, blockedTrees: 'vlan', at: AT,
    blocked: [una(10), una(11), una(12), { bridgePort: 65, state: 'broken', reason: 'rootGuard', vlan: 99 }, una(99)] };
  const { html } = disegna('it', { stp, stpMode: { mode: 'rapid-pvst', source: 'cisco' } });
  assert.match(card(html), /Radice<\/span><span[^>]*>non letta</);
  assert.match(card(html), /Porte bloccate, tutte le VLAN<\/span><span[^>]*>Gi1\/3 \(VLAN 10–12, 99\), porta STP 65 \(VLAN 99, root guard\)</);
  assert.doesNotMatch(card(html), /Cambi di topologia|priorità \d/, 'della radice non si inventa niente');
});

test('Cisco con i ruoli e nessuna porta bloccata: «nessuna», detta di tutti gli alberi', () => {
  const { html } = disegna('it', { stp: { ...MST_RUOLI, blocked: [] }, stpMode: { mode: 'mst', source: 'cisco' } });
  assert.match(card(html), /Porte bloccate, tutte le istanze<\/span><span[^>]*>nessuna</);
});

test('gli elenchi di VLAN a intervalli e il raggruppamento per porta (lib/stp-mode.js)', () => {
  const { stpTreeList, stpBlockedByPort, stpAllTreesTipKey } = require('../lib/stp-mode.js');
  assert.equal(stpTreeList([99, 3, 1, 2, 3, 10, 11]), '1–3, 10, 11, 99', 'due di fila restano due numeri, tre diventano un intervallo');
  assert.equal(stpTreeList([0]), '0');
  assert.equal(stpTreeList(null), '');
  const g = stpBlockedByPort([{ bridgePort: 8, state: 'blocking', vlan: 2 }, { bridgePort: 8, state: 'broken', reason: 'rootGuard', vlan: 3 },
    { bridgePort: 8, state: 'blocking', vlan: 4 }], 'vlan');
  assert.deepEqual(g.map((x) => [x.bridgePort, x.reason || null, x.trees]), [[8, null, [2, 4]], [8, 'rootGuard', [3]]],
    'una ragione diversa e\' un\'altra voce');
  assert.equal(stpAllTreesTipKey('vlan'), 'intg.stpScopeTipVlan1Roles');
  assert.equal(stpAllTreesTipKey('constructor'), null);
  assert.equal(stpAllTreesTipKey(undefined), null);
});

test('radice non pubblicata ma una porta bloccata (RouterOS prima della 7.23): «Radice non letta», il perche\' nel suggerimento, la porta per nome', () => {
  const stp = { scope: 'default', rootUnread: true, blocked: [{ ifIndex: 2, name: 'ether4', state: 'blocking' }], at: AT };
  const { html, tip } = disegna('it', { stp, stpMode: null });
  assert.match(titolo(html), /Spanning-tree · albero predefinito/);
  assert.match(card(html), /data-tip="L&#39;apparato non pubblica una radice leggibile[^"]*"><span[^>]*>Radice<\/span><span[^>]*>non letta</);
  assert.match(card(html), /Porte bloccate<\/span><span[^>]*>ether4</);
  assert.doesNotMatch(card(html), /nessuna|priorità \d|Porta radice/);
  assert.match(tip, /STP blocking · albero predefinito/);
});

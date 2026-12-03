'use strict';
// ============================================================
// STP — la VERSIONE: quale spanning-tree parla lo switch (e quale albero si legge)
// ============================================================
// La scala (drivers/snmp.js `extractStpMode`, stessa idea di SNMP::Info/Netdisco):
//   1. il lettore del FORNITORE, solo dove l'enterprise del sysObjectID ne ha uno (oggi Cisco, `stpxSpanningTreeType`:
//      misurato = 1 «pvstPlus» su tre vIOS del banco, 10/11/2026);
//   2. lo STANDARD `dot1dStpVersion` (RSTP-MIB, RFC 4318: 0 stpCompatible · 2 rstp; 3 = mstp nella codifica IEEE),
//      creduto SOLO accanto a una lettura valida dell'albero (il suo valore di fabbrica e' «rstp»: uno switch con lo
//      STP spento puo' dirlo lo stesso). Misurato = 3 sull'EXOS del banco (10/11/2026).
// E la regola dell'ambito (lib/stp-mode.js): «VLAN 1» / «istanza 0 (CIST)» solo dove la modalita' di fornitore lo
// dimostra; dallo standard resta «albero predefinito» (un Aruba CX risponde «MSTP» anche in RPVST: SNMP::Info).
// Le fixture ricalcano le catture del banco senza community ne' indirizzi; dove un valore NON e' stato misurato
// (Cisco 4/5, standard 0/2) lo si dice: viene dalla MIB del fornitore o dall'RFC, non da un apparato.
// ============================================================
const test = require('node:test');
const assert = require('node:assert/strict');

const { extractStp, extractStpMode, _stpModeBases, CISCO_STPX_TYPE, extractData, OID, _runWalks,
  CISCO_STP_PORT_ROLE, CISCO_STP_INCONSISTENT, CISCO_STP_MST_INCONSISTENT, CISCO_STP_ROOT_INCONSISTENT, CISCO_STP_LOOP_INCONSISTENT } = require('../drivers/snmp.js')._internals;
const { STP_MODES, STP_MODE_SOURCES, STP_SCOPES, stpModeInfo, stpScope } = require('../lib/stp-mode.js');
const { _i18nDict } = require('../lib/i18n.js');

const P = OID.dot1dStp;
const SYS = `${OID.sysObjectID}.0`;
const VER = `${P}.16.0`;
const STPX = `${CISCO_STPX_TYPE}.0`;
const CISCO_SYS = '1.3.6.1.4.1.9.1.9999';     // un sysObjectID di enterprise 9 (Cisco): il numero di modello e' finto
const EXOS_SYS = '1.3.6.1.4.1.1916.2.9999';   // enterprise 1916 (Extreme): idem
const ZYXEL_SYS = '1.3.6.1.4.1.890.1.9999';   // enterprise 890 (Zyxel): idem
const mac = (s) => Buffer.from(s.replace(/[^0-9a-f]/gi, ''), 'hex');
const bridgeId = (prio, m) => Buffer.concat([Buffer.from([(prio >> 8) & 0xff, prio & 0xff]), mac(m)]);
const sc = (n) => `${P}.${n}.0`;
const TIMERS = { [sc(8)]: 2000, [sc(9)]: 200, [sc(11)]: 1500 };

// EXOS del banco (10/11/2026): radice di se stesso, lettura conforme, `dot1dStpVersion` = 3.
function exos(extra = {}) {
  const vbs = {
    [SYS]: EXOS_SYS,
    [sc(5)]: bridgeId(0x8000, '50:a4:8c:00:2d:00'), [sc(6)]: 0, [sc(7)]: 0, [sc(4)]: 0, ...TIMERS,
    [`${OID.dot1dBaseAddr}.0`]: mac('50:a4:8c:00:2d:00'),
    [`${P}.15.1.3.1`]: 5,
    [VER]: 3,
    ...extra,
  };
  for (const [k, v] of Object.entries(vbs)) if (v === undefined) delete vbs[k];
  const ctx = { bpToIf: { 1: 1001 }, ifaces: { 1001: { name: '1:1', macBuf: mac('50:a4:8c:00:2d:00'), oper: 1 } } };
  return { vbs, ctx, stp: extractStp(vbs, ctx) };
}

// ---- lo standard ----------------------------------------------------------------------------------------------
test('EXOS: dot1dStpVersion 3 accanto a una lettura valida → MSTP, dalla MIB standard', () => {
  const { vbs, stp } = exos();
  assert.ok(stp, 'la lettura dell\'albero e\' valida (prerequisito)');
  assert.deepEqual(extractStpMode(vbs, stp), { mode: 'mstp', source: 'standard' });
});

test('standard: 0 → STP classico, 2 → RSTP (valori della RFC 4318)', () => {
  for (const [v, mode] of [[0, 'stp'], [2, 'rstp']]) {
    const { vbs, stp } = exos({ [VER]: v });
    assert.deepEqual(extractStpMode(vbs, stp), { mode, source: 'standard' }, `dot1dStpVersion ${v}`);
  }
  // lo stesso valore arrivato come buffer di 1, 2 o 4 ottetti
  for (const buf of [Buffer.from([2]), Buffer.from([0, 2]), Buffer.from([0, 0, 0, 2])]) {
    const { vbs, stp } = exos({ [VER]: buf });
    assert.deepEqual(extractStpMode(vbs, stp), { mode: 'rstp', source: 'standard' });
  }
});

test('standard SENZA una lettura valida dell\'albero → NON letta (il default «rstp» di uno switch con lo STP spento non e\' una versione)', () => {
  const { vbs } = exos({ [VER]: 2 });
  assert.equal(extractStpMode(vbs, null), null);
  // il segnaposto vero: lo Zyxel con lo STP spento (BridgeId come testo) → albero null → versione non letta
  const z = exos({ [SYS]: ZYXEL_SYS, [sc(5)]: Buffer.from('0/00:00:00:00:00:00'), [VER]: 2 });
  assert.equal(z.stp, null);
  assert.equal(extractStpMode(z.vbs, z.stp), null);
});

test('standard: valore fuori tabella o che NON e\' un intero → NON letta (mai «STP classico» per difetto)', () => {
  for (const v of [1, 4, 99, -1, 2.5, Buffer.from('2'), Buffer.alloc(0), Buffer.from([0, 0, 2]), null, 'rstp']) {
    const { vbs, stp } = exos({ [VER]: v });
    assert.equal(extractStpMode(vbs, stp), null, `dot1dStpVersion = ${Buffer.isBuffer(v) ? 'buffer ' + v.toString('hex') : JSON.stringify(v)}`);
  }
  const { vbs, stp } = exos({ [VER]: undefined });
  assert.equal(extractStpMode(vbs, stp), null, 'oggetto non pubblicato (vIOS, Zyxel): non letta');
});

// ---- il lettore Cisco ------------------------------------------------------------------------------------------
test('Cisco PVST+ (cattura vera: stpxSpanningTreeType = 1) → «pvst», anche con l\'albero della VLAN 1 VUOTO (core del banco)', () => {
  const vbs = { [SYS]: CISCO_SYS, [STPX]: 1 };
  assert.deepEqual(extractStpMode(vbs, null), { mode: 'pvst', source: 'cisco' },
    'la MIB del fornitore dice la modalita\' anche dove la tabella standard non da\' niente');
});

test('Cisco: i cinque valori della MIB (1 e\' misurato; 2–5 dalla MIB del fornitore)', () => {
  const atteso = { 1: 'pvst', 2: 'mistp', 3: 'mistp-pvst', 4: 'mst', 5: 'rapid-pvst' };
  for (const [v, mode] of Object.entries(atteso)) {
    assert.deepEqual(extractStpMode({ [SYS]: CISCO_SYS, [STPX]: Number(v) }, null), { mode, source: 'cisco' }, `stpx ${v}`);
  }
  for (const v of [0, 6, 99, Buffer.from('5'), null]) {
    assert.equal(extractStpMode({ [SYS]: CISCO_SYS, [STPX]: v }, null), null, `stpx ${JSON.stringify(v)}: non e' una modalita'`);
  }
});

test('Cisco: il lettore del fornitore VINCE sullo standard (Rapid-PVST+ e\' RSTP per VLAN: lo standard non lo sa dire)', () => {
  const { vbs, stp } = exos({ [SYS]: CISCO_SYS, [STPX]: 5, [VER]: 2 });
  assert.deepEqual(extractStpMode(vbs, stp), { mode: 'rapid-pvst', source: 'cisco' });
});

test('Cisco che tace sulla sua MIB (walk non arrivata): si torna allo standard, con la sua cautela', () => {
  const { vbs, stp } = exos({ [SYS]: CISCO_SYS, [VER]: 2 });
  assert.deepEqual(extractStpMode(vbs, stp), { mode: 'rstp', source: 'standard' });
  assert.equal(extractStpMode(vbs, null), null, 'e senza un albero valido nemmeno lo standard');
});

test('il gate e\' l\'enterprise del sysObjectID: la stessa colonna Cisco su un altro fornitore o senza sysObjectID NON e\' letta', () => {
  assert.equal(extractStpMode({ [SYS]: ZYXEL_SYS, [STPX]: 1 }, null), null);
  assert.equal(extractStpMode({ [STPX]: 1 }, null), null);
  const { vbs, stp } = exos({ [STPX]: 4 });   // EXOS (1916) con un varbind Cisco nel sacchetto: conta lo standard
  assert.deepEqual(extractStpMode(vbs, stp), { mode: 'mstp', source: 'standard' });
});

test('il passaggio in piu\' del poll: la base Cisco SOLO su un apparato Cisco, nessuna base altrove', () => {
  assert.deepEqual(_stpModeBases({ [SYS]: CISCO_SYS }), [CISCO_STPX_TYPE, CISCO_STP_PORT_ROLE, CISCO_STP_INCONSISTENT,
    CISCO_STP_MST_INCONSISTENT, CISCO_STP_ROOT_INCONSISTENT, CISCO_STP_LOOP_INCONSISTENT], 'la modalita\' per prima, poi i ruoli e le protezioni');
  assert.deepEqual(_stpModeBases({ [SYS]: EXOS_SYS }), [], 'lo standard sta gia\' nella walk di base: niente passaggi');
  assert.deepEqual(_stpModeBases({ [SYS]: ZYXEL_SYS }), []);
  assert.deepEqual(_stpModeBases({}), [], 'senza sysObjectID non si chiede niente a nessuno');
  assert.equal(CISCO_STPX_TYPE, '1.3.6.1.4.1.9.9.82.1.6.1', 'stpxSpanningTreeType (CISCO-STP-EXTENSIONS-MIB)');
});

test('extractData porta sempre il campo `stpMode` (null quando non c\'e\' niente da leggere)', () => {
  const r = extractData({ [`${OID.sysName}.0`]: Buffer.from('sw-x') });
  assert.ok(Object.prototype.hasOwnProperty.call(r, 'stpMode'), 'il chiamante lo scrive anche null: una versione di ieri non sopravvive');
  assert.equal(r.stpMode, null);
});

test('extractData: dal poll di uno switch Cisco alla versione (fixture nella forma del banco vIOS)', () => {
  const { ciscoPoll } = require('./fixtures/stp-poll.js');
  const r = extractData({ ...ciscoPoll(), [SYS]: CISCO_SYS, [STPX]: 1 });
  assert.ok(r.stp, 'l\'albero si legge');
  assert.deepEqual(r.stpMode, { mode: 'pvst', source: 'cisco' });
});

// ---- la regola dell'ambito (lib/stp-mode.js) -------------------------------------------------------------------
test('ambito: Cisco PVST+/Rapid-PVST+ → VLAN 1; Cisco MST → istanza 0 (CIST); lo standard → albero predefinito', () => {
  const k = (mode, source) => stpScope({ mode, source }).key;
  assert.equal(k('pvst', 'cisco'), 'vlan1');
  assert.equal(k('rapid-pvst', 'cisco'), 'vlan1');
  assert.equal(k('mst', 'cisco'), 'cist');
  for (const m of ['stp', 'rstp', 'mstp']) assert.equal(k(m, 'standard'), 'default', `${m} dallo standard non precisa l'ambito`);
  assert.equal(k('mistp', 'cisco'), 'default');
  assert.equal(stpScope(null).key, 'default', 'versione non letta: albero predefinito, come prima');
  assert.equal(stpScope(undefined).key, 'default');
});

test('versione non riconosciuta (modo o fonte fuori tabella, chiavi del prototipo) → «non letta», ambito predefinito', () => {
  for (const bad of [{ mode: 'pvst' }, { mode: 'pvst', source: 'boh' }, { mode: 'vstp', source: 'cisco' },
    { mode: 'constructor', source: 'cisco' }, { mode: '__proto__', source: 'standard' }, { mode: 'rstp', source: 'toString' },
    'rstp', 42, []]) {
    assert.equal(stpModeInfo(bad), null, JSON.stringify(bad));
    assert.equal(stpScope(bad).key, 'default', JSON.stringify(bad));
  }
  assert.deepEqual(stpModeInfo({ mode: 'rstp', source: 'standard', at: 'x' }),
    { mode: 'rstp', label: 'RSTP (802.1w)', tip: 'intg.stpVerTipRstp', src: 'intg.stpVerSrcStandard' });
});

test('ogni modalita\' che il driver puo\' scrivere ha un nome, una frase e una fonte — in italiano E in inglese', () => {
  const driverModes = ['stp', 'rstp', 'mstp', 'pvst', 'rapid-pvst', 'mst', 'mistp', 'mistp-pvst', 'aruba-mstp', 'aruba-rpvst'];
  assert.deepEqual(Object.keys(STP_MODES).sort(), driverModes.sort(), 'la tabella di lib/stp-mode.js copre tutte le modalita\' del driver');
  const chiavi = new Set();
  for (const m of Object.values(STP_MODES)) { assert.ok(m.label); chiavi.add(m.tip); }
  for (const k of Object.values(STP_MODE_SOURCES)) chiavi.add(k);
  for (const s of Object.values(STP_SCOPES)) { chiavi.add(s.label); chiavi.add(s.tip); }
  for (const k of Object.values(require('../lib/stp-mode.js').STP_BLOCK_REASONS)) chiavi.add(k);
  for (const k of chiavi) {
    for (const lang of ['it', 'en']) {
      assert.ok(Object.prototype.hasOwnProperty.call(_i18nDict[lang], k), `${k} manca in ${lang}`);
    }
  }
});

// ============================================================
// Aruba AOS-CX: MSTP o RPVST, e in RPVST l'albero PER VLAN dalla MIB dell'Aruba
// ============================================================
// ⚠️ Fixture SINTETICA, non una cattura: la FORMA viene dalla MIB (ARUBAWIRED-RPVST-MIB, HPE 2020), dal lettore di
// Netdisco (SNMP::Info `Layer3/ArubaCX.pm`, scritto su AOS-CX 10.16) e dal banco del 12/11/2026 (Aruba CX OVA 10.14 in
// RPVST, anello verso un Cisco sulla VLAN 99: radice = SW-CORE con sys-id 99, porta radice 1/1/1, 1/1/9 «Alternate
// Blocking» per la console ma `forwarding` nella tabella standard). I valori sono costruiti: servono per i casi che il
// banco non ha dato (tagli, root guard, LAG, due VLAN). Le catture VERE del 02/12 hanno la loro sezione piu' sotto.
const { extractStpVendor, ARUBA_RPVST, IEEE_CIST_PORT_ROLE } = require('../drivers/snmp.js')._internals;
const { arubaPoll, ARUBA_SYS, CORE, ARUBA } = require('./fixtures/stp-poll.js');

test('Aruba CX in RPVST: si legge la VLAN 99 dalla MIB dell\'Aruba e 1/1/9 e\' BLOCCATA (la tabella standard diceva «inoltra»)', () => {
  const r = extractData(arubaPoll());
  assert.deepEqual(r.stpMode, { mode: 'aruba-rpvst', source: 'aruba' });
  assert.equal(r.stp.scope, 'per-vlan');
  assert.deepEqual(r.stp.trees, [{ vlan: 99, rootMac: CORE, rootPriority: 32768, rootCost: 20000, isRoot: false,
    rootPortIfIndex: 1, rootPortName: '1/1/1', topologyChanges: 5 }]);
  assert.deepEqual(r.stp.blocked, [{ ifIndex: 9, name: '1/1/9', state: 'blocking', vlan: 99 }]);
  const p9 = r.interfaces.find((i) => i.index === 9);
  assert.equal(p9.stpState, 'blocking');
  assert.deepEqual(p9.stpVlans, [99], 'la VLAN viaggia col segno della porta');
  // Il confronto che giustifica il lettore: lo STESSO sacchetto letto come se non fosse un Aruba (sysObjectID d'altri)
  const cieco = extractData({ ...arubaPoll(), [SYS]: ZYXEL_SYS });
  assert.deepEqual(cieco.stp.blocked, [], 'senza il lettore Aruba: «nessuna bloccata» — il falso negativo del banco');
});

test('Aruba CX in MSTP: un ruolo CIST definito → MSTP, e la tabella standard (la CIST) vale', () => {
  const r = extractData(arubaPoll({ roles: { 1: 1, 2: 3, 9: 2 } }));
  assert.deepEqual(r.stpMode, { mode: 'aruba-mstp', source: 'aruba' });
  assert.equal(r.stp.scope, 'default', 'la lettura e\' quella standard');
  assert.equal(stpScope(r.stpMode).key, 'cist', 'e l\'ambito si dice: istanza 0 (CIST), misurato sul banco il 12/11');
});

test('Aruba CX: RPVST acceso su qualche VLAN ma modalita\' NON riconosciuta → la tabella standard non si crede (non letto)', () => {
  const senzaRuoli = { [`${IEEE_CIST_PORT_ROLE}.1.1`]: undefined, [`${IEEE_CIST_PORT_ROLE}.1.2`]: undefined, [`${IEEE_CIST_PORT_ROLE}.1.9`]: undefined };
  const r = extractData(arubaPoll({ extra: senzaRuoli }));
  assert.equal(r.stp, null, 'la tabella standard sarebbe quella vecchia: meglio «non letto» che «nessuna bloccata»');
  assert.equal(r.stpMode, null);
  const giu = extractData(arubaPoll({ oper: { 1: 2, 2: 2, 9: 2 } }));
  assert.equal(giu.stp, null, 'ruoli tutti 6 ma nessuna porta su: puo\' essere MSTP con le porte giu\' — non si decide');
});

test('Aruba CX senza RPVST e senza ruoli: il lettore tace e resta la lettura standard di sempre', () => {
  const via = {};
  for (const k of Object.keys(arubaPoll())) if (k.startsWith(ARUBA_RPVST) || k.startsWith(IEEE_CIST_PORT_ROLE)) via[k] = undefined;
  assert.equal(extractStpVendor(arubaPoll({ extra: via }), {}), null);
  assert.equal(extractData(arubaPoll({ extra: via })).stp.scope, 'default');
});

test('Aruba RPVST: una tabella TAGLIATA non dice «nessuna» (ruolo senza stato, VLAN mancante, VLAN accesa senza righe)', () => {
  // la colonna degli stati si e' fermata: 99.9 ha il ruolo ma non lo stato
  const tagliata = extractData(arubaPoll({ states: { '99.1': 5, '99.2': 5 }, pvRoles: { '99.1': 1, '99.2': 3, '99.9': 2 } }));
  assert.equal(tagliata.stp.blocked, null);
  assert.equal(tagliata.stp.trees.length, 1, 'le radici si leggono lo stesso');
  // uno stato di una VLAN che la tabella VLAN non ha: la tabella VLAN si e' fermata
  assert.equal(extractData(arubaPoll({ states: { '99.1': 5, '99.9': 2, '200.1': 5 } })).stp.blocked, null);
  // la VLAN 99 e' accesa ma non ha nessuna riga per porta
  assert.equal(extractData(arubaPoll({ states: { '1.1': 5 }, pvRoles: {} })).stp.blocked, null);
});

test('Aruba RPVST: blocchi di protezione (root guard…) come «broken» con la ragione; porta giu\' no; link non letto → non lette', () => {
  const rg = extractData(arubaPoll({ states: { '99.1': 5, '99.2': 10, '99.9': 2 } }));
  assert.deepEqual(rg.stp.blocked, [{ ifIndex: 2, name: '1/1/2', state: 'broken', vlan: 99, reason: 'rootGuard' },
    { ifIndex: 9, name: '1/1/9', state: 'blocking', vlan: 99 }]);
  assert.deepEqual(extractData(arubaPoll({ oper: { 9: 2 } })).stp.blocked, [], '1/1/9 giu\': non e\' bloccata, e\' giu\'');
  assert.equal(extractData(arubaPoll({ extra: { [`${OID.ifOperStatus}.9`]: undefined } })).stp.blocked, null);
});

test('Aruba RPVST: un LAG bloccato e\' «su» se lo e\' un suo membro (l\'AOS-CX lo da\' giu\'), e il segno va sui membri', () => {
  const r = extractData(arubaPoll({ lag: true, states: { '99.1': 5, '99.9': 5, '99.769': 2 }, pvRoles: { '99.1': 1, '99.9': 3, '99.769': 2 } }));
  assert.deepEqual(r.stp.blocked, [{ ifIndex: 769, name: 'lag1', state: 'blocking', vlan: 99 }]);
  const m = r.interfaces.find((i) => i.index === 2);
  assert.equal(m.stpState, 'blocking');
  assert.deepEqual(m.stpVlans, [99]);
});

test('Aruba RPVST: la radice e\' MIA → «questo apparato»; mia ma con una porta radice → lettura non intera', () => {
  const io = extractData(arubaPoll({ vlan99: { 11: 0, 12: 0, 13: mac(ARUBA) } }));
  assert.equal(io.stp.trees[0].isRoot, true);
  assert.equal(io.stp.trees[0].rootPortName, undefined);
  assert.equal(extractData(arubaPoll({ vlan99: { 13: mac(ARUBA) } })).stp, null, 'radice mia + porta radice 1/1/1: si contraddice');
  assert.equal(extractData(arubaPoll({ vlan99: { 11: 55 } })).stp, null, 'porta radice che non e\' un\'interfaccia nota');
  assert.equal(extractData(arubaPoll({ vlan99: { 13: mac('00:00:00:00:00:00') } })).stp, null, 'radice senza MAC: VLAN accesa senza radice leggibile');
});

test('Aruba RPVST: una porta bloccata in DUE VLAN porta entrambe le VLAN e lo stato piu\' grave (broken > blocking)', () => {
  const V = (c, vlan) => `${ARUBA_RPVST}.2.1.${c}.${vlan}`;
  const vlan40 = { [V(7, 40)]: 1, [V(10, 40)]: 32808, [V(11, 40)]: 1, [V(12, 40)]: 20000, [V(13, 40)]: mac(CORE), [V(16, 40)]: 1 };
  // il blocco ordinario nella VLAN che viene PRIMA (40), il root guard in quella dopo (99): vince lo stesso il piu' grave
  const r = extractData(arubaPoll({ states: { '40.1': 5, '40.9': 2, '99.1': 5, '99.9': 10 }, extra: vlan40 }));
  assert.deepEqual(r.stp.trees.map((t) => t.vlan), [40, 99]);
  const p9 = r.interfaces.find((i) => i.index === 9);
  assert.equal(p9.stpState, 'broken', 'root guard in VLAN 99 pesa piu\' del blocco ordinario in VLAN 40');
  assert.deepEqual(p9.stpVlans, [40, 99]);
});

test('il passaggio del poll su un Aruba CX: quattro tabelle, nell\'ordine che rende visibile un taglio', () => {
  assert.deepEqual(_stpModeBases({ [SYS]: ARUBA_SYS }),
    [`${ARUBA_RPVST}.2.1`, `${ARUBA_RPVST}.4.1.7`, `${ARUBA_RPVST}.4.1.6`, IEEE_CIST_PORT_ROLE]);
  assert.equal(ARUBA_RPVST, '1.3.6.1.4.1.47196.4.1.1.3.5.1', 'ARUBAWIRED-RPVST-MIB (wndFeatures 5), oggetti');
  assert.equal(IEEE_CIST_PORT_ROLE, '1.3.111.2.802.1.1.6.1.3.1.14', 'ieee8021MstpCistPortRole');
});

// ============================================================
// Aruba AOS-CX: le catture VERE del banco (02/12/2026, OVA 10.14) — test/fixtures/snmprec/aruba-cx-10.14-*.snmprec
// ============================================================
// Le attese di base stanno nei sidecar `.expect.json` (test/snmprec-replay.test.js). Qui il PERCHE' del lettore: cosa
// direbbe la tabella standard da sola, e che il segno arriva sull'interfaccia giusta. In MSTP la cattura e' stata
// confrontata con la console dell'Aruba nello stesso minuto; in RPVST con quella di SW-ACC1 (vedi le intestazioni).
// ⚠️ Il corpus `.snmprec` e il suo lettore sono FUORI da git (COMPATIBILITY.md: una cattura vera puo' portare dati
// personali). Dove mancano (la CI, un clone pulito) questi test si dichiarano SALTATI, non verdi: la copertura che
// viaggia col repo e' quella della fixture sintetica qui sopra.
const path = require('path');
const fs = require('fs');
const _CORPUS = path.join(__dirname, 'fixtures', 'snmprec');
const _LOADER = path.join(__dirname, '..', 'tools', 'snmprec.js');
const _file = (nome) => path.join(_CORPUS, `aruba-cx-10.14-${nome}.snmprec`);
const SENZA_CATTURE = (fs.existsSync(_LOADER) && ['stp-off', 'rpvst', 'rpvst-loop', 'mstp'].every((n) => fs.existsSync(_file(n))))
  ? false : 'catture vere assenti: test/fixtures/snmprec/ e tools/snmprec.js sono fuori da git (COMPATIBILITY.md)';
const cattura = (nome) => require(_LOADER).loadSnmprec(_file(nome));

test('cattura vera, RPVST con l\'anello: 1/1/9 bloccata sulla VLAN 99 dalla MIB Aruba, «forwarding» nella tabella standard', { skip: SENZA_CATTURE }, () => {
  const vbs = cattura('rpvst-loop');
  assert.equal(vbs[`${OID.bridgePortIf}.9`], 9, 'bridge-port 9 = ifIndex 9 (1/1/9)');
  assert.equal(vbs[`${P}.15.1.3.9`], 5, 'la tabella standard la dice forwarding');
  const r = extractData(vbs);
  assert.deepEqual(r.stp.blocked, [{ ifIndex: 9, name: '1/1/9', state: 'blocking', vlan: 99 }]);
  assert.deepEqual(r.interfaces.filter((i) => i.stpState).map((i) => [i.name, i.stpState, i.stpVlans]), [['1/1/9', 'blocking', [99]]],
    'il segno sta solo sulla porta bloccata, con la sua VLAN');
  assert.equal(extractData({ ...vbs, [SYS]: ZYXEL_SYS }).stp, null, 'senza il lettore Aruba lo stesso sacchetto e\' «non letto»');
});

test('cattura vera: in RPVST gli scalari standard restano quelli di AVVIO (uguali a STP spento); in MSTP sono la CIST viva', { skip: SENZA_CATTURE }, () => {
  const radice = (n) => cattura(n)[sc(5)].toString('hex');
  assert.equal(radice('rpvst'), radice('stp-off'));
  assert.equal(radice('rpvst-loop'), radice('stp-off'));
  assert.notEqual(radice('mstp'), radice('stp-off'));
  // Il 12/11 gli scalari rimasti erano plausibili e la lettura standard diceva «nessuna bloccata» (il falso negativo);
  // il 02/12 erano quelli di avvio e la lettura standard li rifiuta. In tutti e due i casi non dicono l'RPVST.
  assert.equal(extractData(cattura('stp-off')).stp, null, 'STP spento: «non letto»');
  assert.equal(extractData({ ...cattura('rpvst'), [SYS]: ZYXEL_SYS }).stp, null);
  assert.deepEqual(extractData(cattura('rpvst')).stp.blocked, [], 'con il lettore: l\'albero della VLAN 99, nessuna bloccata');
});

test('cattura vera, MSTP: la tabella RPVST e\' quella VECCHIA (VLAN 99 accesa, radice SW-CORE) ma i ruoli CIST dicono MSTP', { skip: SENZA_CATTURE }, () => {
  const vbs = cattura('mstp');
  const V = (c, vlan) => `${ARUBA_RPVST}.2.1.${c}.${vlan}`;
  assert.equal(vbs[V(7, 99)], 1, 'la VLAN 99 risulta ancora accesa nella tabella RPVST');
  assert.equal(vbs[V(13, 99)].toString('hex'), CORE.replace(/:/g, ''), 'con la radice dell\'ultima RPVST');
  const ruoli = Object.keys(vbs).filter((k) => k.startsWith(`${IEEE_CIST_PORT_ROLE}.`)).map((k) => vbs[k]);
  assert.deepEqual([...new Set(ruoli)], [3], 'ruoli CIST tutti designated: la console diceva Designated su 1/1/1…1/1/9');
  const r = extractData(vbs);
  assert.deepEqual(r.stpMode, { mode: 'aruba-mstp', source: 'aruba' });
  assert.equal(stpScope(r.stpMode).key, 'cist');
  assert.deepEqual(r.stp, extractData({ ...vbs, [SYS]: ZYXEL_SYS }).stp, 'in MSTP l\'albero e\' quello della tabella standard');
  assert.equal(r.interfaces.some((i) => i.stpState), false, 'nessun segno: il blocco sta sull\'altro switch');
});

// ---- Cisco: i ruoli di porta di ogni albero (Rapid-PVST+ e MST) -------------------------------------------------
// La FORMA e' quella del banco del 03/12/2026 (tre vIOS, anello ACC1–ACC2 con due cavi), i MAC sono sostituiti.
const ACC1 = '02:00:00:00:0a:01';   // la radice
const ACC2 = '02:00:00:00:0a:02';
const NOMI = { 1: 'Gi0/0', 4: 'Gi0/3', 5: 'Gi1/0', 6: 'Gi1/1', 7: 'Gi1/2', 8: 'Gi1/3', 11: 'Po1' };
const u32 = (n) => Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);

// `flat` = le porte della tabella standard (la VLAN 1): { <porta del ponte>: { ix, state?, designata? } }.
// `ruoli` = stpxRSTPPortRoleTable: { '<albero>.<porta del ponte>': ruolo } (2 root · 3 designated · 4 alternate · 5 backup).
function cisco({ modo, radice = null, mio = ACC2, costo = 0, porta = 0, flat = {}, ruoli = {}, extra = {} }) {
  const v = { [SYS]: CISCO_SYS, [STPX]: modo, [`${OID.dot1dBaseAddr}.0`]: mac('02:00:00:00:00:99') };
  for (const [ix, nome] of Object.entries(NOMI)) {
    v[`${OID.ifDescr}.${ix}`] = Buffer.from(nome);
    v[`${OID.ifType}.${ix}`] = nome.startsWith('Po') ? 53 : 6;
    v[`${OID.ifPhysAddress}.${ix}`] = mac(mio.slice(0, -2) + Number(ix).toString(16).padStart(2, '0'));
    v[`${OID.ifOperStatus}.${ix}`] = u32(1);
  }
  v[`${OID.ifPhysAddress}.1`] = mac(mio);
  if (radice) Object.assign(v, { [sc(5)]: bridgeId(0x8000, radice), [sc(6)]: costo, [sc(7)]: porta, [sc(4)]: 3, ...TIMERS });
  for (const [bp, f] of Object.entries(flat)) {
    v[`${OID.bridgePortIf}.${bp}`] = u32(f.ix);
    v[`${P}.15.1.1.${bp}`] = Number(bp);
    v[`${P}.15.1.3.${bp}`] = f.state === undefined ? 5 : f.state;
    v[`${P}.15.1.6.${bp}`] = bridgeId(0x8000, radice);
    v[`${P}.15.1.8.${bp}`] = bridgeId(0x8000, f.designata || mio);
  }
  for (const [k, r] of Object.entries(ruoli)) v[`${CISCO_STP_PORT_ROLE}.${k}`] = r;
  return Object.assign(v, extra);
}
// SW-ACC2 in MST: NON radice, porta radice Gi0/0 (ponte 1) fuori dalla VLAN 1; in VLAN 1 c'e' solo Gi1/3.
const MST_ACC2 = { modo: 4, radice: ACC1, porta: 1, flat: { 8: { ix: 8 } },
  ruoli: { '0.1': 2, '0.4': 3, '0.5': 3, '0.6': 3, '0.7': 4, '0.8': 3, '0.65': 3 } };
const segni = (r) => r.interfaces.filter((i) => i.stpState).map((i) => [i.name, i.stpState, i.stpVlans || null]);

test('Cisco MST, non radice con la porta radice fuori dalla VLAN 1: si legge (il ruolo «root» la conferma) e Gi1/2 risulta BLOCCATA', () => {
  const senzaRuoli = extractData(cisco({ ...MST_ACC2, ruoli: {} }));
  assert.equal(senzaRuoli.stp, null, 'senza la tabella dei ruoli la riga della porta radice manca: non letto, come prima');
  const r = extractData(cisco(MST_ACC2));
  assert.deepEqual(r.stpMode, { mode: 'mst', source: 'cisco' });
  assert.equal(r.stp.isRoot, false);
  assert.equal(r.stp.rootMac, ACC1);
  assert.equal(r.stp.rootBridgePort, 1, 'la porta radice senza nome si dice col numero di porta del ponte');
  assert.equal(r.stp.rootPortIfIndex, undefined);
  assert.equal(r.stp.blockedTrees, 'instance');
  assert.deepEqual(r.stp.blocked, [{ bridgePort: 7, state: 'blocking', instance: 0 }], 'porta del ponte 7 = Gi1/2: il nome non e\' pubblicato');
  assert.deepEqual(segni(r), [], 'senza nome non si segna nessuna porta (non si indovina che 7 sia l\'ifIndex 7)');
});

test('Cisco MST: una RIGA della porta radice che nomina un\'altra radice resta una contraddizione: la radice NON si dice, i blocchi si\'', () => {
  const v = cisco({ ...MST_ACC2, flat: { 1: { ix: 1 }, 8: { ix: 8 } }, extra: { [`${P}.15.1.6.1`]: bridgeId(0x8000, '02:ee:ee:ee:ee:ee') } });
  const r = extractData(v);
  assert.equal(r.stp.rootUnread, true, 'qualunque cosa dica il ruolo «root», una lettura che si contraddice non da\' una radice');
  assert.equal(r.stp.rootMac, undefined);
  assert.deepEqual(r.stp.blocked.map((b) => b.bridgePort), [7], 'i ruoli sono una tabella a se\'');
});

test('Cisco MST senza i ruoli (tabella assente o arrivata a meta\'): MAI «nessuna», perche\' ha visto solo le porte della VLAN 1', () => {
  const radice = { modo: 4, radice: ACC2, flat: { 8: { ix: 8, designata: ACC2 } } };
  assert.equal(extractData(cisco(radice)).stp.blocked, null, 'tabella dei ruoli assente');
  const conRuoli = cisco({ ...radice, ruoli: { '0.8': 3 } });
  assert.deepEqual(extractData(conRuoli).stp.blocked, [], 'con i ruoli interi «nessuna» e\' un\'affermazione fondata');
  assert.equal(extractData(conRuoli).stp.blockedTrees, 'instance');
  for (const base of [CISCO_STP_PORT_ROLE, CISCO_STP_ROOT_INCONSISTENT, CISCO_STP_INCONSISTENT]) {
    const r = extractData(conRuoli, { failed: new Set([base]) });
    assert.equal(r.stp.blocked, null, `walk fallita di ${base}`);
    assert.equal(r.stp.blockedTrees, undefined);
  }
  assert.deepEqual(extractData(cisco({ ...radice, modo: 5 })).stp.blocked, [],
    'in Rapid-PVST+ senza ruoli resta la lettura della VLAN 1, che l\'ambito dichiara');
});

test('Cisco Rapid-PVST+ senza nessuna porta in VLAN 1 (SW-ACC1 del banco): radice «non letta», e i blocchi della VLAN 99 si dicono lo stesso', () => {
  const r = extractData(cisco({ modo: 5, mio: ACC1, ruoli: { '10.65': 2, '99.1': 3, '99.4': 2, '99.8': 4, '99.65': 4, '777.4': 3, '777.8': 3 } }));
  assert.deepEqual(r.stp, { scope: 'default', rootUnread: true, blockedTrees: 'vlan', blocked: [
    { bridgePort: 8, state: 'blocking', vlan: 99 }, { bridgePort: 65, state: 'blocking', vlan: 99 }] });
  assert.equal(extractData(cisco({ modo: 5, mio: ACC1 })).stp, null, 'senza radice e senza ruoli: non letto');
});

test('Cisco Rapid-PVST+ con le porte nominate: il segno arriva sulla porta con TUTTE le sue VLAN, e «backup» blocca come «alternate»', () => {
  const r = extractData(cisco({ modo: 5, radice: ACC2, flat: { 7: { ix: 7, designata: ACC2 } },
    ruoli: { '1.7': 3, '10.7': 4, '99.7': 5, '99.8': 6 } }));
  assert.deepEqual(r.stp.blocked, [
    { bridgePort: 7, state: 'blocking', vlan: 10, ifIndex: 7, name: 'Gi1/2' },
    { bridgePort: 7, state: 'blocking', vlan: 99, ifIndex: 7, name: 'Gi1/2' }]);
  assert.deepEqual(segni(r), [['Gi1/2', 'blocking', [10, 99]]]);
});

test('Cisco MST: sul LED solo i blocchi dell\'istanza 0; quelli di un\'altra istanza stanno nell\'elenco', () => {
  const r = extractData(cisco({ modo: 4, radice: ACC2, flat: { 7: { ix: 7, designata: ACC2 }, 8: { ix: 8, designata: ACC2 } },
    ruoli: { '0.7': 3, '2.7': 4, '0.8': 4 } }));
  assert.deepEqual(r.stp.blocked.map((b) => [b.name, b.instance]), [['Gi1/3', 0], ['Gi1/2', 2]]);
  assert.deepEqual(segni(r), [['Gi1/3', 'blocking', null]], 'e un\'istanza non e\' una VLAN: niente «VLAN» sul LED');
});

test('Cisco: le porte tenute giu\' da una protezione (root guard, loop guard, BPDU incoerenti) sono «broken» con la ragione', () => {
  const r = extractData(cisco({ modo: 5, radice: ACC2, flat: { 7: { ix: 7, designata: ACC2 } },
    ruoli: { '1.7': 3, '99.7': 4, '99.8': 3, '10.8': 3, '20.8': 3 },
    extra: {
      [`${CISCO_STP_ROOT_INCONSISTENT}.99.7`]: 1,
      [`${CISCO_STP_LOOP_INCONSISTENT}.10.8`]: 1,
      [`${CISCO_STP_LOOP_INCONSISTENT}.20.8`]: 2,             // false: la riga c'e' ma non e' incoerente
      [`${CISCO_STP_INCONSISTENT}.30.8`]: Buffer.from([0x40]), // pvidInconsistent
      [`${CISCO_STP_MST_INCONSISTENT}.40.8`]: Buffer.from([0x80]), // typeInconsistent
      [`${CISCO_STP_INCONSISTENT}.50.8`]: Buffer.from([0x00]),
    } }));
  assert.deepEqual(r.stp.blocked.map((b) => [b.vlan, b.bridgePort, b.state, b.reason]), [
    [10, 8, 'broken', 'loopInconsistent'], [30, 8, 'broken', 'pvidInconsistent'], [40, 8, 'broken', 'typeInconsistent'],
    [99, 7, 'broken', 'rootGuard']], 'la protezione vince sul ruolo «alternate» della stessa porta nello stesso albero');
});

test('Cisco: un blocco che vede solo la tabella standard resta, nel suo albero, e non si ripete se i ruoli lo dicono gia\'', () => {
  const r = extractData(cisco({ modo: 5, radice: ACC2, flat: { 7: { ix: 7, state: 6, designata: ACC2 }, 8: { ix: 8, state: 2, designata: ACC2 } },
    ruoli: { '1.7': 3, '1.8': 4 } }));
  assert.deepEqual(r.stp.blocked.map((b) => [b.name, b.vlan, b.state]), [['Gi1/2', 1, 'broken'], ['Gi1/3', 1, 'blocking']]);
});

test('Cisco PVST+ classico: la tabella dei ruoli non esiste (MIB) e non si usa nemmeno se arrivasse qualcosa', () => {
  const r = extractData(cisco({ modo: 1, radice: ACC2, flat: { 8: { ix: 8, designata: ACC2 } }, ruoli: { '99.8': 4 } }));
  assert.deepEqual(r.stp.blocked, []);
  assert.equal(r.stp.blockedTrees, undefined);
});

test('le walk che non arrivano intere si sanno: la base fallita e quelle saltate per tempo finiscono in `failed`', async () => {
  const sessione = (rotta) => ({ subtree(base, reps, feed, done) { setImmediate(() => done(base === rotta ? new Error('Timeout') : null)); } });
  const una = new Set();
  await _runWalks(sessione('1.2'), ['1.1', '1.2', '1.3'], {}, 'PROVA', 1, { failed: una });
  assert.deepEqual([...una], ['1.2']);
  const tutte = new Set();
  await _runWalks(sessione(null), ['1.1', '1.2'], {}, 'PROVA', 1, { failed: tutte, deadline: 1 });
  assert.deepEqual([...tutte], ['1.1', '1.2']);
});

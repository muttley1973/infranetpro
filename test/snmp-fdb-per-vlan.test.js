'use strict';
// La tabella MAC VLAN per VLAN (`community@vlan`, o contesto `vlan-N` in SNMPv3).
//
// Misurato sul banco il 17/12/2026 su un Catalyst 9000v (17.15): la community semplice porta la sola VLAN 1 — un MAC, quello
// del trunk — mentre `community@10` e `community@20` portano i due PC sulle loro porte, gli stessi di `show mac address-table`.
// InfraNet chiedeva una volta sola e i PC non li vedeva. Le immagini IOL e vIOS alle community per VLAN non rispondono
// affatto: li' si smette presto e le VLAN risultano «non lette», che non vuol dire vuote.
// Nessuna rete: la sessione net-snmp e' finta.
const test = require('node:test');
const assert = require('node:assert/strict');
const snmp = require('net-snmp');
const driver = require('../drivers/snmp.js');
const { N_OID, extractNeighbors, _vlansToIndex, _vlanSessionCfg, _readVlanFdb, VTP_VLAN_STATE, VLAN_FDB_GIVE_UP } = driver._internals;

const CISCO = '1.3.6.1.4.1.9.1.2494';
const ALTRO = '1.3.6.1.4.1.47196.4.1.1.1';
const PC10 = '00:50:79:66:68:44';
const PC20 = '00:50:79:66:68:45';
const CORE = 'aa:bb:cc:00:04:22';
const idx = mac => mac.split(':').map(h => parseInt(h, 16)).join('.');

const nomi = () => ({ [`${N_OID.ifDescr}.1`]: Buffer.from('Gi1/0/1'), [`${N_OID.ifDescr}.2`]: Buffer.from('Gi1/0/2'), [`${N_OID.ifDescr}.3`]: Buffer.from('Gi1/0/3') });
// Una tabella MAC di una VLAN: le porte del ponte e le righe [mac, porta del ponte, stato].
function tabella(porte, righe) {
  const v = {};
  for (const [bp, ifIndex] of Object.entries(porte)) v[`${N_OID.bridgePortIf}.${bp}`] = ifIndex;
  for (const [mac, bp, stato = 3] of righe) { v[`${N_OID.fdbPort}.${idx(mac)}`] = bp; v[`${N_OID.fdbStatus}.${idx(mac)}`] = stato; }
  return v;
}
const statoVlan = (...voci) => Object.fromEntries(voci.map(([vlan, stato]) => [`${VTP_VLAN_STATE}.1.${vlan}`, stato]));

const perArco = (a, b) => { const A = a.split('.').map(Number), B = b.split('.').map(Number); for (let i = 0; i < Math.min(A.length, B.length); i++) if (A[i] !== B[i]) return A[i] - B[i]; return A.length - B.length; };
// Sessione finta: `dati` = oid → valore; `null` = l'agente tace (ogni richiesta va in timeout).
function finta(dati, chieste) {
  return {
    subtree(base, maxReps, feed, done) {
      if (chieste) chieste.push(base);
      setImmediate(() => {
        if (dati === null) return done(new Error('Request timed out'));
        const righe = Object.keys(dati).filter(o => o.startsWith(base + '.')).sort(perArco).map(oid => ({ oid, value: dati[oid] }));
        if (righe.length) feed(righe);
        done(null);
      });
    },
    close() {},
  };
}
// Un apparato intero: community → dati. Una community che non c'e' tace.
async function conApparato(perCommunity, fn) {
  const vera = snmp.createSession;
  const aperte = [];
  snmp.createSession = (host, community) => { aperte.push(community); return finta(community in perCommunity ? perCommunity[community] : null); };
  try { return await fn(aperte); } finally { snmp.createSession = vera; }
}
const base = (objectId, extra = {}) => ({
  [`${N_OID.sysName}.0`]: Buffer.from('SW'), [`${N_OID.sysObjectId}.0`]: objectId, ...nomi(),
  ...tabella({ 1: 1 }, [[CORE, 1]]), ...extra,
});
const leggi = () => driver.pollNeighbors({ host: '192.0.2.10', driver: 'snmp-v2c', community: 'public' });

test('le VLAN da chiedere: operative, senza la 1 e senza le quattro di servizio', () => {
  const v = statoVlan([1, 1], [20, 1], [10, 1], [30, 2], [1002, 1], [1003, 1], [1004, 1], [1005, 1], [4094, 1]);
  assert.deepEqual(_vlansToIndex(v), [10, 20, 4094], 'la 1 la porta gia\' la community semplice; la 30 e\' sospesa');
});

test('come si chiede una VLAN: community@vlan, o il contesto in v3, senza toccare cio\' che ha scritto l\'utente', () => {
  assert.equal(_vlanSessionCfg('snmp-v2c', { community: 'ro' }, 10).community, 'ro@10');
  assert.equal(_vlanSessionCfg('snmp-v1', {}, 10).community, 'public@10');
  assert.equal(_vlanSessionCfg('snmp-v3', { v3user: 'u' }, 20).v3context, 'vlan-20');
  assert.equal(_vlanSessionCfg('snmp-v2c', { community: 'ro@7' }, 10), null, 'ha gia\' scelto lui la VLAN');
  assert.equal(_vlanSessionCfg('snmp-v3', { v3context: 'jetdirect' }, 10), null, 'il contesto e\' suo');
});

test('Catalyst: i PC delle VLAN 10 e 20 compaiono, ognuno sulla sua porta e nella sua VLAN', async () => {
  const data = await conApparato({
    public: base(CISCO, statoVlan([1, 1], [10, 1], [20, 1])),
    'public@10': tabella({ 1: 1, 2: 2 }, [[PC10, 2], [CORE, 1]]),
    'public@20': tabella({ 1: 1, 3: 3 }, [[PC20, 3], [CORE, 1]]),
  }, leggi);
  assert.equal(data.fdbTable[PC10], 'Gi1/0/2');
  assert.equal(data.fdbTable[PC20], 'Gi1/0/3');
  assert.equal(data.fdbTable[CORE], 'Gi1/0/1');
  assert.equal(data.fdbVlan[PC10], 10);
  assert.equal(data.fdbVlan[PC20], 20);
  assert.equal(data.fdbVlan[CORE], undefined, 'il MAC del trunk sta in piu\' VLAN: non ne ha una');
  assert.equal(data.fdbVlansUnread, undefined);
});

test('solo i MAC imparati entrano, anche per VLAN', () => {
  const vbs = { ...nomi(), ...tabella({ 1: 1 }, [[CORE, 1]]) };
  const data = extractNeighbors(vbs, { tables: [[10, tabella({ 2: 2 }, [[PC10, 2, 4]])]], unread: [] });
  assert.equal(data.fdbTable[PC10], undefined, 'stato 4 = il MAC dello switch, non di chi sta sulla porta');
});

test('chi non risponde VLAN per VLAN (IOL, vIOS): si smette presto e le VLAN restano «non lette»', async () => {
  let aperte;
  const data = await conApparato({ public: base(CISCO, statoVlan([1, 1], [10, 1], [20, 1], [30, 1], [99, 1])) }, async (a) => { aperte = a; return leggi(); });
  assert.deepEqual(data.fdbVlansUnread, [10, 20, 30, 99]);
  assert.equal(aperte.filter(c => c.includes('@')).length, VLAN_FDB_GIVE_UP, 'dopo due silenzi non si insiste');
  assert.equal(data.fdbTable[CORE], 'Gi1/0/1', 'quello che c\'era resta');
});

test('una VLAN muta in mezzo non ferma le altre', async () => {
  const data = await conApparato({
    public: base(CISCO, statoVlan([10, 1], [15, 1], [20, 1])),
    'public@10': tabella({ 2: 2 }, [[PC10, 2]]),
    'public@20': tabella({ 3: 3 }, [[PC20, 3]]),
  }, leggi);
  assert.equal(data.fdbTable[PC20], 'Gi1/0/3');
  assert.deepEqual(data.fdbVlansUnread, [15]);
});

test('un apparato di un altro produttore non riceve ne\' la MIB VTP ne\' community con la chiocciola', async () => {
  let aperte;
  const data = await conApparato({ public: base(ALTRO, statoVlan([10, 1])) }, async (a) => { aperte = a; return leggi(); });
  assert.deepEqual(aperte, ['public']);
  assert.equal(data.fdbVlansUnread, undefined);
});

test('se la Q-BRIDGE ha gia\' portato la tabella con le VLAN, non si rifa\' il giro', async () => {
  let aperte;
  const q = { [`1.3.6.1.2.1.17.7.1.2.2.1.2.10.${idx(PC10)}`]: 1, [`1.3.6.1.2.1.17.7.1.2.2.1.3.10.${idx(PC10)}`]: 3 };
  await conApparato({ public: base(CISCO, { ...statoVlan([10, 1]), ...q }) }, async (a) => { aperte = a; return leggi(); });
  assert.deepEqual(aperte, ['public']);
});

test('finito il tempo, le VLAN rimaste si dichiarano non lette', async () => {
  const { tables, unread } = await _readVlanFdb([10, 20], () => finta({}), { deadline: Date.now() - 1 });
  assert.deepEqual(tables, []);
  assert.deepEqual(unread, [10, 20]);
});

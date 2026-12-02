'use strict';
// ============================================================
// Fixture SINTETICA: il poll di uno switch Cisco con DUE Port-channel (nessun dato di rete reale)
// ============================================================
// La FORMA e' quella misurata sul banco (vIOS, 24/09/2026): il Port-channel e' ifType 53, i membri
// stanno in ifStackTable, e i MEMBRI non sono porte del bridge — lo e' l'aggregatore (e' lui l'unica
// porta che lo spanning-tree vede). I numeri (ifIndex, MAC, costi) sono inventati e lo dicono: una
// prova costruita non e' una cattura, e nessun test che la usa va letto come «provato sull'apparato».
//
//   ifIndex 2, 3   Gi0/1, Gi0/2   membri di Port-channel1 (ifIndex 11)
//   ifIndex 4      Gi0/3          porta radice, fuori da ogni LAG
//   ifIndex 5, 6   Gi0/4, Gi0/5   membri di Port-channel2 (ifIndex 12)
//   bridge-port    1→4 (Gi0/3, radice) · 2→11 (Po1) · 3→12 (Po2)
//
// `po1State` / `po2State` = lo stato STP (RFC 4188) letto per l'aggregatore: 5 forwarding · 2 blocking · 6 broken.
const { OID } = require('../../drivers/snmp.js')._internals;

const B = (s) => Buffer.from(s, 'utf8');
const mac = (s) => Buffer.from(s.replace(/[^0-9a-f]/gi, ''), 'hex');
const u32 = (n) => Buffer.from([(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
const bridgeId = (prio, m) => Buffer.concat([Buffer.from([(prio >> 8) & 255, prio & 255]), mac(m)]);
const P = OID.dot1dStp;
const sc = (n) => `${P}.${n}.0`;
const col = (c, bp) => `${P}.15.1.${c}.${bp}`;

/** I varbind di un poll con la radice altrove (non radice), porta radice Gi0/3, due aggregati. */
function ciscoPoll({ name = 'SW-SYN', po1State = 5, po2State = 5, oper = 1 } = {}) {
  const v = { [`${OID.sysName}.0`]: B(name) };
  const iface = (ix, nm, type, m) => {
    v[`${OID.ifDescr}.${ix}`] = B(nm);
    v[`${OID.ifType}.${ix}`] = type;
    v[`${OID.ifPhysAddress}.${ix}`] = mac(m);
    if (oper !== null) v[`${OID.ifOperStatus}.${ix}`] = u32(oper);
  };
  iface(2, 'GigabitEthernet0/1', 6, '02:00:00:00:00:02');
  iface(3, 'GigabitEthernet0/2', 6, '02:00:00:00:00:03');
  iface(4, 'GigabitEthernet0/3', 6, '02:00:00:00:00:04');
  iface(5, 'GigabitEthernet0/4', 6, '02:00:00:00:00:05');
  iface(6, 'GigabitEthernet0/5', 6, '02:00:00:00:00:06');
  iface(11, 'Port-channel1', 53, '02:00:00:00:00:0b');
  iface(12, 'Port-channel2', 53, '02:00:00:00:00:0c');
  // appartenenza (ifStackTable): aggregatore.membro
  v[`${OID.ifStackStatus}.11.2`] = 1; v[`${OID.ifStackStatus}.11.3`] = 1;
  v[`${OID.ifStackStatus}.12.5`] = 1; v[`${OID.ifStackStatus}.12.6`] = 1;
  // bridge-port → ifIndex: SOLO la radice e i due aggregati (i membri non sono porte del bridge)
  v[`${OID.bridgePortIf}.1`] = u32(4); v[`${OID.bridgePortIf}.2`] = u32(11); v[`${OID.bridgePortIf}.3`] = u32(12);
  // STP: non radice, costo 4, porta radice = bridge-port 1; timer positivi (un bridge che esegue lo STP li ha)
  v[sc(5)] = bridgeId(0x8001, '02:ff:ff:ff:ff:01'); v[sc(6)] = 4; v[sc(7)] = 1; v[sc(4)] = 1;
  v[sc(8)] = 2000; v[sc(9)] = 200; v[sc(11)] = 1500;
  // tabella porte: colonna 1 (porta), 2 (priorita'), 3 (STATO) per ognuna delle tre
  const stati = { 1: 5, 2: po1State, 3: po2State };
  for (const bp of [1, 2, 3]) { v[col(1, bp)] = bp; v[col(2, bp)] = 128; v[col(3, bp)] = stati[bp]; }
  return v;
}

// ============================================================
// Fixture SINTETICA: il poll di un Aruba CX in RPVST (o MSTP, coi ruoli giusti)
// ============================================================
// La FORMA viene dalla MIB (ARUBAWIRED-RPVST-MIB, HPE 2020), dal lettore di Netdisco (SNMP::Info `Layer3/ArubaCX.pm`,
// AOS-CX 10.16) e dal banco del 12/11/2026 (Aruba CX OVA 10.14 in RPVST, anello verso un Cisco sulla VLAN 99: radice =
// SW-CORE con sys-id 99, porta radice 1/1/1, 1/1/9 «Alternate Blocking» per la console ma `forwarding` nella tabella
// standard). I valori sono COSTRUITI: nessun test che la usa va letto come «provato sull'apparato». Le catture VERE
// (02/12/2026, quattro stati) stanno nel corpus locale `test/fixtures/snmprec/aruba-cx-10.14-*`, fuori da git.
const { ARUBA_RPVST, IEEE_CIST_PORT_ROLE } = require('../../drivers/snmp.js')._internals;
const ARUBA_SYS = '1.3.6.1.4.1.47196.4.1.1.1.9999';   // enterprise 47196 (Aruba CX); il modello e' finto
const CORE = '50:25:c2:00:29:00';
const ARUBA = '08:00:09:1d:04:bf';
const TIMERS = { [sc(8)]: 2000, [sc(9)]: 200, [sc(11)]: 1500 };

function arubaPoll({ roles = 6, vlan99 = {}, states = { '99.1': 5, '99.2': 5, '99.9': 2 }, pvRoles = null, oper = {}, lag = false, extra = {} } = {}) {
  const v = { [`${OID.sysName}.0`]: B('ARUBA-CX'), [`${OID.sysObjectID}.0`]: ARUBA_SYS, [`${OID.dot1dBaseAddr}.0`]: mac(ARUBA) };
  const ports = { 1: '1/1/1', 2: '1/1/2', 9: '1/1/9' };
  for (const [ix, nm] of Object.entries(ports)) {
    v[`${OID.ifDescr}.${ix}`] = B(nm); v[`${OID.ifType}.${ix}`] = 6;
    v[`${OID.ifPhysAddress}.${ix}`] = mac(`08:00:09:1d:04:${(0xc0 + Number(ix)).toString(16)}`);
    v[`${OID.ifOperStatus}.${ix}`] = u32(oper[ix] ?? 1);
    v[`${OID.bridgePortIf}.${ix}`] = u32(Number(ix));
  }
  if (lag) {   // lag1 (ifIndex 769) con 1/1/2 come membro; l'AOS-CX da' il LAG giu' con il membro su (Netdisco 10.16)
    v[`${OID.ifDescr}.769`] = B('lag1'); v[`${OID.ifType}.769`] = 161;
    v[`${OID.ifPhysAddress}.769`] = mac('08:00:09:1d:05:01'); v[`${OID.ifOperStatus}.769`] = u32(2);
    v[`${OID.ifStackStatus}.769.2`] = 1;
  }
  // La tabella STANDARD, ibrida come sul banco: scalari della VLAN 99, e 1/1/9 «forwarding».
  Object.assign(v, { [sc(5)]: bridgeId(0x8063, CORE), [sc(6)]: 0, [sc(7)]: 1, [sc(4)]: 72, ...TIMERS,
    [col(3, 1)]: 5, [col(3, 2)]: 5, [col(3, 9)]: 5,
    [col(6, 1)]: bridgeId(0x8063, CORE), [col(6, 2)]: bridgeId(0x8063, CORE), [col(6, 9)]: bridgeId(0x8063, CORE) });
  // RPVST, tabella VLAN: la 99 accesa (radice SW-CORE, priorita' 32768 — pura, senza la VLAN: misurato sul banco il 02/12 —,
  // porta radice 1/1/1, costo 20000), la 1 e la 40 spente.
  const V = (c, vlan) => `${ARUBA_RPVST}.2.1.${c}.${vlan}`;
  Object.assign(v, { [V(7, 1)]: 2, [V(7, 40)]: 2, [V(7, 99)]: 1, [V(10, 99)]: 32768, [V(11, 99)]: 1, [V(12, 99)]: 20000,
    [V(13, 99)]: mac(CORE), [V(16, 99)]: 5 });
  for (const [c, x] of Object.entries(vlan99)) v[V(c, 99)] = x;
  for (const [k, s] of Object.entries(states)) v[`${ARUBA_RPVST}.4.1.7.${k}`] = s;
  const ruoli = pvRoles || Object.fromEntries(Object.keys(states).map((k) => [k, 3]));
  for (const [k, r] of Object.entries(ruoli)) v[`${ARUBA_RPVST}.4.1.6.${k}`] = r;
  // Ruoli della CIST (componente 1): 6 su ogni porta in RPVST; un ruolo definito in MSTP.
  for (const ix of [1, 2, 9]) v[`${IEEE_CIST_PORT_ROLE}.1.${ix}`] = typeof roles === 'object' ? roles[ix] : roles;
  for (const [k, x] of Object.entries(extra)) { if (x === undefined) delete v[k]; else v[k] = x; }
  return v;
}

module.exports = { ciscoPoll, col, sc, bridgeId, mac, u32, arubaPoll, ARUBA_SYS, CORE, ARUBA };

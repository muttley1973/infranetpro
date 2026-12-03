'use strict';
// Un'interfaccia che si dichiara VIRTUALE non è una porta che si cabla.
//
// Il driver riconosce come fisiche le ifType 6/62/117 e scarta per NOME quelle
// virtuali — ma l'elenco dei nomi era tutto di scuola Linux (docker, veth, virbr,
// lxc, cni…) e non conteneva la parola che descrive la cosa: «virtual».
//
// Misurato sul banco il 2026-08-20: un controller wireless Cisco espone due
// interfacce ifType 117 con lo STESSO MAC — «Unit: 0 Slot: 0 Port: 1 Gigabit…»,
// che è la porta vera, e «Virtual Interface», che porta è non è. Entravano
// entrambe: l'apparato risultava a due porte, e siccome un vicino annunciato su
// un device MULTI-porta fa dedurre la porta invece di conoscerla, il cavo del
// controller usciva «Inferito · da verificare» pur essendo l'unico possibile.
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractData, OID } = require('../drivers/snmp.js')._internals;

const B = s => Buffer.from(s, 'utf8');
const nomi = vbs => extractData(vbs).interfaces.map(p => p.name);

// Il WLC del banco, ridotto: due ifType 117, stesso MAC, un nome che si dichiara.
const MAC = Buffer.from([0x50, 0xfb, 0x8a, 0x00, 0x28, 0x01]);
const wlc = () => ({
  [`${OID.sysName}.0`]: B('Cisco_00:28:01'),
  [`${OID.ifDescr}.1`]: B('Unit: 0 Slot: 0 Port: 1 Gigabit - Level 0x7030001'),
  [`${OID.ifType}.1`]: 117, [`${OID.ifPhysAddress}.1`]: MAC,
  [`${OID.ifDescr}.2`]: B('Virtual Interface'),
  [`${OID.ifType}.2`]: 117, [`${OID.ifPhysAddress}.2`]: MAC,
});

test('«Virtual Interface» non è una porta fisica (WLC Cisco, dal banco)', () => {
  const p = nomi(wlc());
  assert.equal(p.length, 1, 'una porta sola: quella che si può cablare');
  assert.equal(p[0], 'Unit: 0 Slot: 0 Port: 1 Gigabit - Level 0x7030001');
});

test('il nome vale anche col MAC buono: un MAC reale non rende fisica una virtuale', () => {
  // Le due interfacce condividono lo STESSO MAC vero: se bastasse il MAC a
  // promuoverle, la seconda passerebbe. È la stessa regola per cui `docker0`
  // resta fuori pur avendo un MAC.
  const d = extractData(wlc());
  assert.equal(d.interfaces.filter(x => /virtual/i.test(x.name)).length, 0);
});

test('la regola è sul PREFISSO, non sulla parola ovunque', () => {
  // «Virtual» in coda descrive la porta, non la sostituisce: un nome che
  // CONTIENE la parola più avanti non deve sparire, o si perderebbero porte vere.
  const v = wlc();
  v[`${OID.ifDescr}.3`] = B('Port 3 (virtual chassis link)');
  v[`${OID.ifType}.3`] = 6;
  assert.ok(nomi(v).includes('Port 3 (virtual chassis link)'),
    'una porta fisica che nomina «virtual» a metà frase resta una porta');
});

test('le altre virtuali già note restano escluse (nessuna regressione)', () => {
  const v = {
    [`${OID.sysName}.0`]: B('LINUX'),
    [`${OID.ifDescr}.1`]: B('eth0'),    [`${OID.ifType}.1`]: 6,
    [`${OID.ifDescr}.2`]: B('docker0'), [`${OID.ifType}.2`]: 6,
    [`${OID.ifDescr}.3`]: B('veth9a1'), [`${OID.ifType}.3`]: 6,
    [`${OID.ifDescr}.4`]: B('virbr0'),  [`${OID.ifType}.4`]: 6,
  };
  assert.deepEqual(nomi(v), ['eth0']);
});

// ── i nomi corti dei tunnel Linux sono anche l'inizio di parole ─────────────
// «SITE-LAN», la porta LAN accesa di un apparato in una walk pubblica, spariva perche' comincia per `sit`.
const solo = (nome) => nomi({ [`${OID.sysName}.0`]: B('X'), [`${OID.ifDescr}.1`]: B(nome), [`${OID.ifType}.1`]: 6 });

test('«SITE-LAN» e le parole che cominciano come un tunnel Linux restano porte', () => {
  for (const nome of ['SITE-LAN', 'sito-nord', 'tappeto', 'Tunisi', 'GREEN-PC', 'greco', 'wgserver']) {
    assert.deepEqual(solo(nome), [nome], nome);
  }
});

test('i tunnel Linux veri restano fuori: col numero, col separatore, o col tap di OpenStack', () => {
  for (const nome of ['sit0', 'tun0', 'tunl0', 'tunnel0', 'tap0', 'tapa1b2c3d4-e5', 'gre0', 'gretap0', 'wg0', 'wg-vpn']) {
    assert.deepEqual(solo(nome), [], nome);
  }
});

// ── posti vuoti: decide l'inventario dell'apparato (ENTITY-MIB) ─────────────
// FORMA presa da walk pubbliche (uno switch da 28 porte che ne elencava 208); i numeri sono COSTRUITI.
//   ifIndex 1, 2  porte presenti · 3  slot SFP vuoto ma nell'inventario · 4, 5, 6  posti di una pila che non c'e'
const { _needsPortAlias } = require('../drivers/snmp.js')._internals;
const ALIAS = '1.3.6.1.2.1.47.1.3.2.1.2';
const IF_INDEX = '1.3.6.1.2.1.2.2.1.1';
function conPostiVuoti({ alias = [1, 2, 3], porte = 3, stati = [1, 2, 6, 6, 6, 6] } = {}) {
  const v = { [`${OID.sysName}.0`]: B('SW-PILA') };
  stati.forEach((oper, i) => {
    v[`${OID.ifDescr}.${i + 1}`] = B(`Gi1/0/${i + 1}`);
    v[`${OID.ifType}.${i + 1}`] = 6;
    v[`${OID.ifOperStatus}.${i + 1}`] = oper;
  });
  for (let p = 1; p <= porte; p++) v[`${OID.entPhysicalClass}.${100 + p}`] = 10;   // 10 = port
  alias.forEach((ix, i) => { v[`${ALIAS}.${101 + i}.0`] = `${IF_INDEX}.${ix}`; });
  return v;
}
const indici = (v) => extractData(v).interfaces.map((p) => p.index);

test('posto vuoto: non presente E fuori dall\'inventario non e\' una porta; lo slot SFP vuoto resta', () => {
  assert.deepEqual(indici(conPostiVuoti()), [1, 2, 3]);
});

test('senza la tabella degli alias non si toglie niente', () => {
  assert.deepEqual(indici(conPostiVuoti({ alias: [] })), [1, 2, 3, 4, 5, 6]);
});

test('inventario incompleto (una porta senza il suo ifIndex): non si toglie niente', () => {
  assert.deepEqual(indici(conPostiVuoti({ alias: [1, 2] })), [1, 2, 3, 4, 5, 6]);
});

test('alias che non portano a un ifIndex (0.0): non si toglie niente', () => {
  const v = conPostiVuoti();
  for (const k of Object.keys(v)) if (k.startsWith(ALIAS)) v[k] = '0.0';
  assert.deepEqual(indici(v), [1, 2, 3, 4, 5, 6]);
});

test('l\'inventario deve coprire PIU\' di meta\' delle porte presenti', () => {
  // due presenti (1 e 2), l'inventario ne ha una sola: la meta' esatta non basta
  assert.deepEqual(indici(conPostiVuoti({ alias: [1, 3], porte: 2 })), [1, 2, 3, 4, 5, 6]);
});

test('una porta PRESENTE fuori dall\'inventario resta (porta di servizio)', () => {
  assert.deepEqual(indici(conPostiVuoti({ stati: [1, 2, 6, 1, 6, 6] })), [1, 2, 3, 4]);
});

test('la tabella degli alias si chiede solo con interfacce non presenti e porte nell\'inventario', () => {
  assert.equal(_needsPortAlias(conPostiVuoti({ alias: [] })), true);
  assert.equal(_needsPortAlias(conPostiVuoti({ alias: [], stati: [1, 2, 2] })), false, 'nessuna assente');
  assert.equal(_needsPortAlias(conPostiVuoti({ alias: [], porte: 0 })), false, 'nessun inventario');
});

// Un apparato finto per `poll`: risponde coi varbind dati e segna i sottoalberi che gli sono stati chiesti.
async function pollFinto(vbs) {
  const netSnmp = require('net-snmp');
  const vero = netSnmp.createSession;
  const chiesti = [];
  const ordine = Object.keys(vbs).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  netSnmp.createSession = () => ({
    get: (oids, cb) => setImmediate(() => cb(null, oids.map((o) => (o in vbs
      ? { oid: o, type: netSnmp.ObjectType.OctetString, value: vbs[o] }
      : { oid: o, type: netSnmp.ObjectType.NoSuchInstance, value: null })))),
    subtree: (base, max, feed, done) => setImmediate(() => {
      chiesti.push(base);
      const sotto = ordine.filter((o) => o.startsWith(base + '.'));
      if (sotto.length) feed(sotto.map((o) => ({ oid: o, type: netSnmp.ObjectType.OctetString, value: vbs[o] })));
      done(null);
    }),
    on() {}, close() {},
  });
  try {
    const r = await require('../drivers/snmp.js').poll({ driver: 'snmp-v2c', host: '192.0.2.1', community: 'x', timeout: 3 });
    return { r, chiesti };
  } finally { netSnmp.createSession = vero; }
}

test('`poll` va a leggere gli alias quando servono, e solo allora', async () => {
  const con = await pollFinto(conPostiVuoti());
  assert.ok(con.chiesti.includes(ALIAS), 'chiesti');
  assert.deepEqual(con.r.interfaces.map((p) => p.index), [1, 2, 3]);
  const senza = await pollFinto(conPostiVuoti({ stati: [1, 2, 2] }));
  assert.ok(!senza.chiesti.includes(ALIAS), 'su un apparato senza posti vuoti costa zero');
});

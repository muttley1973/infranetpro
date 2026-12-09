'use strict';
// ============================================================================
// Le interfacce che NON sono porte: le figlie e quelle «di servizio» (drivers/snmp.js)
// ============================================================================
// Il caso: un GS1900-24 con OpenWrt (08/12/2026) rispondeva con 29 «porte» invece di 26: accanto a `lan1`…`lan26` l'agente elencava `eth0` (la
// scheda della CPU), `switch` (il bridge) e `switch.1` (la VLAN di gestione, con l'IP) — tutte ifType 6, tutte col MAC di base. La CPU era la «porta 1» e
// ogni porta vera scalava di uno. Lo standard vuole una riga per ogni sottolivello e non dice quali sono porte; `ifConnectorPresent` e `ifStack` non
// aiutano su Linux; e su 468 walk NESSUN segnale strutturale separa una scheda interna da una porta di gestione vera. Quindi due classi, non una:
//   · FIGLIA provata (`padre.N`, padre presente, stesso MAC): interfaccia LOGICA — non porta, ma l'IP e la VLAN di gestione stanno li' e non si buttano;
//   · «di SERVIZIO» (non e' porta del bridge, ha il MAC di una che lo e', non e' di un LAG): AMBIGUA — non si cancella e non si numera, esce a parte e
//     la persona decide. ⚠️ Il prezzo: una porta di gestione vera con la stessa impronta (Eltex `oob`, Huawei `MEth0/0/1`…) finisce li' finche' non la si promuove.
const test = require('node:test');
const assert = require('node:assert/strict');
const { extractData, OID } = require('../drivers/snmp.js')._internals;

const B = (s) => Buffer.from(s, 'utf8');
const mac = (n) => Buffer.from([0xbc, 0xcf, 0x4f, 0xd0, 0x41, n]);
const BASE = 0x32;   // il MAC di base dello switch

/**
 * Una lettura: `lan1…lanN` come porte del bridge (ifIndex 3…), più le interfacce che si vogliono mettere accanto: `[ifIndex, nome, tipo, mac]`.
 * @param {{pen?: string, lanes?: number, extra?: Array, bridgeTable?: boolean}} o
 */
function lettura(o) {
  const { pen = '8072', lanes = 4, extra = [], bridgeTable = true } = o || {};
  const vbs = { [`${OID.sysObjectID}.0`]: `1.3.6.1.4.1.${pen}.3.2.10` };
  const iface = (idx, name, type, m, oper) => {
    vbs[`${OID.ifDescr}.${idx}`] = B(name);
    vbs[`${OID.ifType}.${idx}`] = type;
    if (m) vbs[`${OID.ifPhysAddress}.${idx}`] = m;
    vbs[`${OID.ifOperStatus}.${idx}`] = oper || 1;
  };
  for (let i = 1; i <= lanes; i++) {
    iface(2 + i, `lan${i}`, 6, mac(BASE + i - 1), i === 1 ? 2 : 1);   // come sul vero: lan1 porta il MAC di base
    if (bridgeTable) vbs[`${OID.bridgePortIf}.${i}`] = 2 + i;         // la porta i del bridge sta sull'ifIndex 2+i
  }
  for (const [idx, name, type, m] of extra) iface(idx, name, type, m);
  return vbs;
}
const porte = (vbs) => extractData(vbs).interfaces.map((p) => p.name);
const servizio = (vbs) => extractData(vbs).serviceInterfaces.map((p) => p.name);
const logiche = (vbs) => extractData(vbs).subInterfaces.map((p) => p.name);

// Le tre del caso vero, con gli ifIndex del vero: eth0 prima delle lan, switch e switch.1 dopo.
const SISTEMA = [[2, 'eth0', 6, mac(BASE)], [31, 'switch', 6, mac(BASE)], [32, 'switch.1', 6, mac(BASE)]];

test('GS1900 con OpenWrt: le porte sono le lan, numerate dalla prima — eth0, switch e switch.1 non sono porte', () => {
  assert.deepEqual(porte(lettura({ extra: SISTEMA })), ['lan1', 'lan2', 'lan3', 'lan4'],
    'con le tre in piu la CPU era la porta 1 e ogni porta vera scalava di uno');
});

test('…eth0 e switch (ambigue) escono A PARTE, come interfacce di servizio, con i loro dati', () => {
  const r = extractData(lettura({ extra: SISTEMA }));
  assert.deepEqual(r.serviceInterfaces.map((p) => p.name), ['eth0', 'switch']);
  const eth0 = r.serviceInterfaces[0];
  assert.equal(eth0.index, 2);
  assert.equal(eth0.mac, 'bc:cf:4f:d0:41:32');
  assert.equal(eth0.operStatus, 1);
});

test('…switch.1 (figlia provata: padre presente, stesso MAC) è un\'interfaccia LOGICA, non una porta né una di servizio', () => {
  const r = extractData(lettura({ extra: SISTEMA }));
  const sub = r.subInterfaces.find((p) => p.name === 'switch.1');
  assert.ok(sub, 'non si butta: porta l\'IP e la VLAN di gestione');
  assert.equal(sub.parentIndex, 31, 'ha per padre `switch`');
  assert.equal(sub.vlan, undefined, 'la VLAN NON si ricava dal numero nel nome: non e\' una misura');
  assert.ok(!r.serviceInterfaces.some((p) => p.name === 'switch.1'));
});

test('senza le tre il risultato è lo stesso: la regola non cambia chi era già giusto', () => {
  const r = extractData(lettura({}));
  assert.deepEqual(r.interfaces.map((p) => p.name), ['lan1', 'lan2', 'lan3', 'lan4']);
  assert.deepEqual([r.serviceInterfaces.length, r.subInterfaces.length], [0, 0]);
});

test('vale per OGNI firmware: nessun vincolo di marca o di sistema (lo stesso elenco con un altro enterprise)', () => {
  for (const pen of ['8072', '890', '2636', '9', '']) {
    assert.deepEqual(porte(lettura({ pen, extra: SISTEMA })), ['lan1', 'lan2', 'lan3', 'lan4'], `enterprise «${pen}»`);
    assert.deepEqual(servizio(lettura({ pen, extra: SISTEMA })), ['eth0', 'switch'], `enterprise «${pen}»`);
  }
});

test('IL PREZZO, dichiarato: una porta di gestione fuori banda con il MAC di base (oob) esce fra quelle di servizio, non sparisce', () => {
  const v = lettura({ pen: '890', extra: [[2, 'oob', 6, mac(BASE)]] });
  assert.deepEqual(porte(v), ['lan1', 'lan2', 'lan3', 'lan4'], 'non e\' numerata…');
  assert.deepEqual(servizio(v), ['oob'], '…ma e\' elencata, e la persona la promuove a porta con un clic');
});

test('un\'interfaccia con un MAC SUO resta una porta (una scheda vera, un\'altra porta)', () => {
  const v = lettura({ extra: [[2, 'eth1', 6, mac(0x99)]] });
  assert.deepEqual(porte(v), ['eth1', 'lan1', 'lan2', 'lan3', 'lan4']);
  assert.deepEqual(servizio(v), []);
});

test('senza la tabella del bridge niente è «di servizio» (silenzio, non un «no») — ma una figlia provata resta figlia', () => {
  const v = lettura({ extra: SISTEMA, bridgeTable: false });
  assert.deepEqual(porte(v), ['eth0', 'lan1', 'lan2', 'lan3', 'lan4', 'switch']);
  assert.deepEqual(servizio(v), []);
  assert.deepEqual(logiche(v), ['switch.1'], 'il padre e il MAC bastano a provarla, con o senza bridge');
});

test('con UNA sola porta del bridge non c\'è una tabella su cui giudicare', () => {
  const v = lettura({ lanes: 1, extra: SISTEMA });
  assert.deepEqual(servizio(v), []);
  assert.deepEqual(porte(v), ['eth0', 'lan1', 'switch']);
});

test('i membri di un LAG non si toccano, anche se non sono porte del bridge e portano il MAC di base', () => {
  const v = lettura({ extra: [[60, 'lan5', 6, mac(BASE)], [61, 'Po1', 161, mac(BASE)]] });
  v[`${OID.ifStackStatus}.61.60`] = 1;    // Po1 poggia su lan5: lan5 è membro
  assert.ok(porte(v).includes('lan5'));
  assert.deepEqual(servizio(v), []);
});

test('un multiplexer (ha livelli SOTTO di sé nell\'ifStack) non è «di servizio»: resta com\'è', () => {
  const v = lettura({ extra: [[60, 'agg9', 6, mac(BASE)], [61, 'lan5', 6, mac(0x77)]] });
  v[`${OID.ifStackStatus}.60.61`] = 1;    // agg9 poggia su lan5
  assert.ok(!servizio(v).includes('agg9'), 'un\'interfaccia che ne regge altre non è la scheda della CPU');
});

test('FIGLIA: serve il padre fra le interfacce e lo stesso MAC — altrimenti è una porta come le altre', () => {
  // «1.1» senza un «1»: un nome con un punto non è una VLAN
  assert.ok(porte(lettura({ extra: [[2, '1.1', 6, mac(0x71)]] })).includes('1.1'));
  // padre presente ma MAC diverso: una VLAN eredita il MAC del padre
  const v = lettura({ extra: [[50, 'x', 6, mac(0x72)], [51, 'x.10', 6, mac(0x73)]] });
  assert.ok(porte(v).includes('x.10'));
  assert.deepEqual(logiche(v), []);
  // una porta del bridge che si chiama «a.1» non è mai una figlia
  const w = lettura({ lanes: 2, extra: [[40, 'lan1.5', 6, mac(BASE)]] });
  w[`${OID.bridgePortIf}.9`] = 40;
  assert.ok(porte(w).includes('lan1.5'));
});

test('eth0.10 sopra eth0 (la VLAN di un Linux qualunque, anche senza bridge) è una figlia', () => {
  const v = lettura({ bridgeTable: false, extra: [[50, 'eth9', 6, mac(0x61)], [51, 'eth9.10', 6, mac(0x61)]] });
  assert.deepEqual(logiche(v), ['eth9.10']);
  assert.ok(porte(v).includes('eth9') && !porte(v).includes('eth9.10'));
});

// ---- il MAC deve essere PER PORTA perche' condividerlo dica qualcosa (09/12/2026) ------------------------------------------------------------------
// Sul banco, un ExtremeXOS: le porte 1 e 2 (del bridge) e la «Management Port» (fuori dal bridge) portano TUTTE lo stesso MAC, quello di sistema. La
// porta di gestione ha un cavo vero — lo switch a monte la annuncia in LLDP come `mgmt` — e la regola la metteva fra le «di servizio». Dove due porte
// del bridge hanno lo stesso MAC, averlo uguale non distingue niente. Misurato su 465 walk pubbliche: 9 tornano com'erano prima della regola (le porte
// di gestione vere di Comware, Huawei, Eltex, Zyxel…), ne restano «di servizio» 2, e il GS1900 con OpenWrt (un MAC per porta) non cambia.
test('MAC di sistema su TUTTE le porte del bridge (ExtremeXOS): la porta di gestione fuori banda resta una PORTA', () => {
  const vbs = { [`${OID.sysObjectID}.0`]: '1.3.6.1.4.1.1916.2.365' };
  const sys = mac(0x00);
  const iface = (idx, name) => { vbs[`${OID.ifDescr}.${idx}`] = B(name); vbs[`${OID.ifType}.${idx}`] = 6; vbs[`${OID.ifPhysAddress}.${idx}`] = sys; vbs[`${OID.ifOperStatus}.${idx}`] = 1; };
  iface(1001, 'EXOS-VM Port 1'); iface(1002, 'EXOS-VM Port 2'); iface(1003, 'Management Port');
  vbs[`${OID.bridgePortIf}.1`] = 1001; vbs[`${OID.bridgePortIf}.2`] = 1002;
  assert.deepEqual(porte(vbs), ['EXOS-VM Port 1', 'EXOS-VM Port 2', 'Management Port']);
  assert.deepEqual(servizio(vbs), []);
});

test('…e basta che il MAC in comune sia di DUE porte del bridge: non e\' piu\' il MAC di una porta', () => {
  // lan1 e lan2 con lo stesso MAC, lan3 e lan4 col loro: `oob` porta il MAC condiviso → non si sa di chi e' → porta
  const vbs = lettura({ extra: [[40, 'oob', 6, mac(BASE)]] });
  vbs[`${OID.ifPhysAddress}.4`] = mac(BASE);                       // lan2 = stesso MAC di lan1
  assert.ok(porte(vbs).includes('oob'));
  assert.deepEqual(servizio(vbs), []);
});

test('…mentre col MAC di UNA sola porta del bridge la regola resta quella (il GS1900 con OpenWrt non cambia)', () => {
  assert.deepEqual(servizio(lettura({ extra: SISTEMA })), ['eth0', 'switch']);
});

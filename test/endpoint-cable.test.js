'use strict';
// Un apparato a UNA porta (telecamera, TV, stampante, PC…) ha UN cavo (lib/endpoint-cable.js). Il difetto: la scheda sopra l'apparato diceva «Collegato a»
// due porte dello switch, perche' i cavi DEDOTTI dal Sync erano davvero due — dopo uno spostamento, o con una telecamera dietro uno switch non gestito.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const E = require('../lib/endpoint-cable.js');
const { endpointAttachDecision } = require('../lib/endpoint-attach.js');
const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

const L = (id, src, dst, extra) => Object.assign({ id, src, dst }, extra || {});
const auto = (id, src, dst, protocol, confidence, extra) => L(id, src, dst, Object.assign({ autoLinked: true, protocol, confidence }, extra || {}));
// gli endpoint a una porta del progetto di prova: `tv1-1`, `cam1-1`, `cam2-1`, `prn1-1`; `voip1-1` e' un passante (telefono col PC dietro): due cavi per costruzione
const ENDPOINTS = new Set(['tv1-1', 'cam1-1', 'cam2-1', 'prn1-1']);
const endpointPidOf = (l) => (ENDPOINTS.has(l.src) ? l.src : (ENDPOINTS.has(l.dst) ? l.dst : ''));
const ids = (r) => r.links.map((l) => l.id);

test('lo SPOSTAMENTO: l\'endpoint passa da una porta all\'altra, resta UN cavo — quello riletto dal Sync, anche se e\' il piu\' vecchio della lista', () => {
  const vecchio = auto('old', 'sw3-14', 'tv1-1', 'MAC', 0.85), nuovo = auto('new', 'sw3-15', 'tv1-1', 'MAC', 0.85);
  // senza altra informazione vince l'ultimo scritto (lo spostamento e' piu' recente)
  assert.deepEqual(ids(E.settleEndpointCables([vecchio, nuovo], endpointPidOf)), ['new']);
  // ...ma se il Sync che sta girando ha riletto il VECCHIO (l'apparato e' tornato indietro) vince lui: la lettura fresca batte l'ordine
  assert.deepEqual(ids(E.settleEndpointCables([vecchio, nuovo], endpointPidOf, { fresh: new Set([vecchio]) })), ['old']);
  // a parita' di tutto il resto, la confidenza decide prima dell'ordine
  assert.deepEqual(ids(E.settleEndpointCables([auto('a', 'sw3-14', 'tv1-1', 'MAC', 0.93), auto('b', 'sw3-15', 'tv1-1', 'MAC', 0.8)], endpointPidOf)), ['a']);
});

test('DUE LETTURE: «dietro lo switch non gestito» (FDB-SEGMENT, scelta della persona) batte «la MAC si vede a monte» (MAC), in qualunque ordine', () => {
  const seg = auto('seg', 'cam1-1', 'sw9-2', 'FDB-SEGMENT', 0.7), mac = auto('mac', 'cam1-1', 'sw3-25', 'MAC', 0.8);
  assert.deepEqual(ids(E.settleEndpointCables([seg, mac], endpointPidOf)), ['seg']);
  assert.deepEqual(ids(E.settleEndpointCables([mac, seg], endpointPidOf)), ['seg']);
  assert.deepEqual(ids(E.settleEndpointCables([seg, mac], endpointPidOf, { fresh: new Set([mac]) })), ['seg'], 'nemmeno una lettura fresca e piu\' sicura la scalza');
  for (const proto of ['ARP-MAC', 'MAC+ARP', 'MAC-WALLPORT']) assert.deepEqual(ids(E.settleEndpointCables([seg, auto('x', 'cam1-1', 'sw3-25', proto, 0.93)], endpointPidOf)), ['seg'], proto);
});

test('un cavo scritto a mano, o di un protocollo che DICHIARA il vicino, non si discute: le deduzioni dalla MAC cedono', () => {
  const manuale = L('man', 'sw3-9', 'prn1-1'), mac = auto('mac', 'sw3-6', 'prn1-1', 'MAC', 0.85), seg = auto('seg', 'prn1-1', 'sw9-2', 'FDB-SEGMENT', 0.7);
  assert.deepEqual(ids(E.settleEndpointCables([mac, manuale], endpointPidOf)), ['man']);
  assert.deepEqual(ids(E.settleEndpointCables([manuale, mac, seg], endpointPidOf)), ['man'], 'anche una deduzione di grado alto cede a un cavo di una persona');
  const lldp = auto('lldp', 'sw3-8', 'prn1-1', 'LLDP', 0.95);
  assert.deepEqual(ids(E.settleEndpointCables([mac, lldp], endpointPidOf)), ['lldp'], 'LLDP dichiara il vicino: la MAC non lo contraddice');
  // due cavi che NON sono deduzioni non li tocca nessuno (due schede di rete cablate a mano, un wireless piu' un filo)
  assert.deepEqual(ids(E.settleEndpointCables([L('m1', 'sw3-1', 'prn1-1'), L('m2', 'sw3-2', 'prn1-1')], endpointPidOf)), ['m1', 'm2']);
  assert.deepEqual(ids(E.settleEndpointCables([L('m1', 'sw3-1', 'prn1-1'), auto('w', 'ap1-1', 'prn1-1', 'WIFI-FDB', 0.85)], endpointPidOf)), ['m1', 'w']);
});

test('chi non e\' un endpoint a una porta non si tocca: i passanti (due cavi per costruzione), gli uplink fra switch, un solo cavo', () => {
  const links = [
    auto('u1', 'sw3-1', 'sw4-1', 'MAC-UPLINK', 0.82), auto('u2', 'sw3-1', 'sw4-2', 'MAC', 0.8),         // fra due switch: non e' un endpoint
    auto('v1', 'sw3-5', 'voip1-1', 'MAC', 0.85), auto('v2', 'voip1-1', 'pc9-1', 'MAC', 0.85),           // un telefono: passante, `endpointPidOf` dice ''
    auto('t', 'sw3-14', 'tv1-1', 'MAC', 0.85),                                                          // un solo cavo: resta
  ];
  const r = E.settleEndpointCables(links, endpointPidOf);
  assert.deepEqual(ids(r), ['u1', 'u2', 'v1', 'v2', 't']);
  assert.deepEqual(r.removed, []);
});

test('non muta l\'ingresso, conserva l\'ordine, dice cosa ha tolto', () => {
  const links = [auto('a', 'sw3-1', 'tv1-1', 'MAC', 0.85), L('x', 'sw3-3', 'sw3-4'), auto('b', 'sw3-2', 'tv1-1', 'MAC', 0.85)];
  const copy = JSON.stringify(links);
  const r = E.settleEndpointCables(links, endpointPidOf);
  assert.equal(JSON.stringify(links), copy, 'la lista di partenza e\' intatta');
  assert.deepEqual(ids(r), ['x', 'b'], 'stesso ordine, senza il perdente');
  assert.deepEqual(r.removed.map((l) => l.id), ['a']);
  assert.deepEqual(E.settleEndpointCables(null, endpointPidOf), { links: [], removed: [] });
});

test('un NUOVO cavo dedotto puo\' nascere su una porta che ne ha gia\' uno? Solo se quello che c\'e\' e\' una deduzione di pari o minor grado', () => {
  const C = E.candidateOnEndpoint;
  assert.equal(C('MAC', []), 'add', 'porta libera');
  assert.equal(C('MAC', [auto('o', 'sw3-14', 'tv1-1', 'MAC', 0.85)]), 'add', 'una deduzione uguale: poi se ne tiene una sola');
  assert.equal(C('FDB-SEGMENT', [auto('o', 'sw3-14', 'tv1-1', 'MAC', 0.85)]), 'add', 'quella di grado alto scalza la piu\' grossolana');
  assert.equal(C('MAC', [auto('o', 'cam1-1', 'sw9-2', 'FDB-SEGMENT', 0.7)]), 'skip', 'la piu\' grossolana non scalza quella specifica');
  assert.equal(C('MAC', [L('m', 'sw3-9', 'prn1-1')]), 'skip', 'un cavo di una persona');
  assert.equal(C('MAC', [auto('l', 'sw3-8', 'prn1-1', 'LLDP', 0.95)]), 'skip', 'un cavo che dichiara il vicino');
  assert.equal(C('MAC', [auto('o', 'sw3-14', 'tv1-1', 'MAC', 0.85), L('m', 'sw3-9', 'prn1-1')]), 'skip');
  assert.equal(C('MAC', null), 'add');
});

test('il Layer 4 non discute con la FDB un cavo che la persona ha deciso: nemmeno FDB-SEGMENT; una deduzione ordinaria si', () => {
  const boom = () => { throw new Error('il risolutore non va interpellato'); };
  assert.deepEqual(endpointAttachDecision({ autoLinked: true, protocol: 'FDB-SEGMENT' }, boom), { action: 'keep-manual' });
  assert.deepEqual(endpointAttachDecision({ autoLinked: false }, boom), { action: 'keep-manual' });
  assert.equal(endpointAttachDecision({ autoLinked: true, protocol: 'MAC' }, () => ({ ok: true, swPid: 'sw3-15', confidence: 0.85 })).action, 'propose');
});

test('il progetto vero («Caci»): lo Shield spostato dalla porta 14 alla 15 e due telecamere con un secondo cavo a monte — in tutto 3 cavi di troppo, e nient\'altro', () => {
  const links = [
    auto('l_mvc8vpqebk3', 'sw3-14', 'tv1-1', 'MAC', 0.85), auto('l_mxdf7gpdfo4', 'sw3-15', 'tv1-1', 'MAC', 0.85),
    auto('l_mvc9cmkbpj7', 'cam1-1', 'sw9-2', 'FDB-SEGMENT', 0.7), auto('l_mxdf7gpdjuc', 'cam1-1', 'sw3-25', 'MAC', 0.8),
    auto('l_mvc9cmkb4wl', 'cam2-1', 'sw9-3', 'FDB-SEGMENT', 0.7), auto('l_mxdf7gpdbhr', 'cam2-1', 'sw3-25', 'MAC', 0.8),
    L('man', 'sw3-1', 'sw3-2'),
  ];
  const r = E.settleEndpointCables(links, endpointPidOf);
  assert.deepEqual(r.removed.map((l) => l.id), ['l_mvc8vpqebk3', 'l_mxdf7gpdjuc', 'l_mxdf7gpdbhr']);
  assert.deepEqual(ids(r), ['l_mxdf7gpdfo4', 'l_mvc9cmkbpj7', 'l_mvc9cmkb4wl', 'man']);
});

test('la lib e\' vendor-neutral e pura', () => {
  const src = read('lib', 'endpoint-cable.js').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  assert.equal(/\b(cisco|juniper|arista|huawei|nexus|catalyst|aruba|hpe|extreme|nokia|fortinet|mikrotik|zyxel|netgear)\b/i.test(src), false);
  assert.equal(/document\.|localStorage|window\.[a-z]/.test(src.replace(/window\)\s*Object/g, '')), false, 'logica pura');
});

test('la regola e\' cablata: Sync (filtro, pulizia, conteggi), Layer 4, apertura del progetto, parole', () => {
  const al = read('src', 'app-autolink.js');
  assert.match(al, /import \{ candidateOnEndpoint, settleEndpointCables, isInferredEndpointLink \} from '\.\.\/lib\/endpoint-cable\.js'/);
  assert.match(al, /if\(!n \|\| !_isLeafEndpoint\(n\.type, n\) \|\| TYPES\[n\.type\]\.passThrough\) return '';/, 'un passante (telefono) non e\' «a una porta»');
  assert.match(al, /candidateOnEndpoint\(cand\.protocol, store\.state\.links\.filter\(l => l !== existing && !direct\.includes\(l\) && _linkTouchesPort\(l, _epPid\)\)\) === 'skip'/, 'prima di creare, si guarda cosa c\'e\' gia\' sulla porta dell\'endpoint');
  assert.match(al, /diag\.endpointReasons\['already-cabled'\]/, 'e si conta, non e\' un silenzio');
  assert.match(al, /freshLinks\.add\(existing\);/, 'una lettura riconfermata e\' «fresca»');
  assert.match(al, /for\(const rl of settleEndpointCablesNow\(freshLinks\)\)\{[\s\S]*?if\(createdLinks\.has\(rl\)\) created--;[\s\S]*?prunedEndpointLinks\+\+;/, 'dopo l\'applicazione: pulizia, e cio\' che era appena nato e viene tolto non conta come creato');
  assert.match(al, /export function settleEndpointCablesNow\(fresh\)/);
  assert.match(read('src', 'app-core.js'), /const _doppi = settleEndpointCablesNow\(\);\s*\n\s*if \(_doppi\.length\) \{ markDirty\(\); _showToast\(t\('ep\.cable\.settled', \{ n: _doppi\.length \}\), 'info'\); \}/, 'all\'apertura: si sistema, si segna da salvare, si DICE quanti');
  assert.match(read('lib', 'endpoint-attach.js'), /ex\.protocol === 'FDB-SEGMENT'\)\) return \{ action: 'keep-manual' \}/);
  const i18n = read('lib', 'i18n.js');
  assert.equal(i18n.split("'ep.cable.settled':").length - 1, 2, 'la frase c\'e\' in italiano e in inglese');
});

// Test per il builder puro delle righe etichetta cavo (lib/cable-labels.js).
const test   = require('node:test');
const assert = require('node:assert/strict');

const { buildCableLabelRows, pickCableLabelLinks } = require('../lib/cable-labels.js');

// Helper di comodo: costruisce un model con nodi indicizzati per id-porta.
function mkModel(links, nodes = {}, opts = {}) {
  return {
    links,
    helpers: {
      nodeByPortId: pid => {
        // pid "sw1-24" → nodo "sw1"
        const nid = String(pid).split('-')[0];
        return nodes[nid];
      },
      cableAutoLabel: l => `AUTO(${l.src}->${l.dst})`,
      linkVlan: l => l.vlan || 0,
      vlanNames: opts.vlanNames || {},
    },
  };
}

test('una riga per link', () => {
  const rows = buildCableLabelRows(mkModel([
    { id: 'a', src: 'sw1-1', dst: 'pp1-1' },
    { id: 'b', src: 'sw1-2', dst: 'pp1-2' },
  ]));
  assert.equal(rows.length, 2);
});

test('label: usa l.label se presente, altrimenti cableAutoLabel', () => {
  const rows = buildCableLabelRows(mkModel([
    { id: 'a', src: 'sw1-1', dst: 'pp1-1', label: 'RUN-A12' },
    { id: 'b', src: 'sw1-2', dst: 'pp1-2' },
  ]));
  assert.equal(rows[0].label, 'RUN-A12');
  assert.equal(rows[1].label, 'AUTO(sw1-2->pp1-2)');
  // customLabel: SOLO l'etichetta a mano (vuota se assente) → nel CSV non duplica da/a
  assert.equal(rows[0].customLabel, 'RUN-A12');
  assert.equal(rows[1].customLabel, '');
});

test('from/to: nome nodo + numero porta, "?" se nodo mancante', () => {
  const nodes = { sw1: { name: 'Core-01' }, pp1: { name: 'Patch-A' } };
  const rows = buildCableLabelRows(mkModel(
    [{ id: 'a', src: 'sw1-24', dst: 'pp1-12' }], nodes));
  assert.equal(rows[0].from, 'Core-01 P24');
  assert.equal(rows[0].to,   'Patch-A P12');

  const orphan = buildCableLabelRows(mkModel(
    [{ id: 'b', src: 'ghost-3', dst: 'pp1-1' }], { pp1: { name: 'Patch-A' } }));
  assert.equal(orphan[0].from, '? P3');
});

test('porta multi-segmento nel pid (mgmt/sfp): suffisso completo', () => {
  const rows = buildCableLabelRows(mkModel(
    [{ id: 'a', src: 'sw1-mgmt-1', dst: 'sw2-sfp-2' }],
    { sw1: { name: 'A' }, sw2: { name: 'B' } }));
  assert.equal(rows[0].from, 'A Pmgmt-1');
  assert.equal(rows[0].to,   'B Psfp-2');
});

// Il nome di una presa radio vive sul modello (`node.radios[i].label`, scritto a
// mano o importato dal DCIM): l'etichetta lo stampa invece del suffisso interno
// del pid, e senza la "P" che è la convenzione delle porte fisiche.
test('radio: il nome della radio al posto di "Pradio", "P" solo per le porte fisiche', () => {
  const nodes = {
    ap1:  { id: 'ap1',  name: 'AP-1',       radios: [{ label: 'radio0' }, { label: 'radio1' }] },
    mob1: { id: 'mob1', name: 'Smartphone', radios: [{ label: 'wlan0' }] },
    mob2: { id: 'mob2', name: 'Tablet',     radios: [{}] },   // radio senza nome
  };
  const rows = buildCableLabelRows(mkModel([
    { id: 'w1', src: 'ap1-radio2', dst: 'mob1-radio' },
    { id: 'w2', src: 'ap1-radio',  dst: 'mob2-radio' },
    { id: 'c1', src: 'ap1-1',      dst: 'mob1-1' },
  ], nodes));
  assert.equal(rows[0].from, 'AP-1 radio1');
  assert.equal(rows[0].to,   'Smartphone wlan0');
  assert.equal(rows[1].to,   'Tablet Pradio', 'radio senza nome: comportamento storico invariato');
  assert.equal(rows[2].from, 'AP-1 P1',       'le porte fisiche restano numerate con la P');
});

test('lengthM: numerico da lengthM, fallback su length, null se assente/NaN', () => {
  const rows = buildCableLabelRows(mkModel([
    { id: 'a', src: 'x-1', dst: 'y-1', lengthM: 12.5 },
    { id: 'b', src: 'x-2', dst: 'y-2', length: 25 },     // legacy
    { id: 'c', src: 'x-3', dst: 'y-3' },                  // assente
    { id: 'd', src: 'x-4', dst: 'y-4', lengthM: 'abc' },  // non numerico
  ]));
  assert.equal(rows[0].lengthM, 12.5);
  assert.equal(rows[1].lengthM, 25);
  assert.equal(rows[2].lengthM, null);
  assert.equal(rows[3].lengthM, null);
});

test('vlan: >1 popolata con nome, 1/0/assente → null', () => {
  const rows = buildCableLabelRows(mkModel([
    { id: 'a', src: 'x-1', dst: 'y-1', vlan: 10 },
    { id: 'b', src: 'x-2', dst: 'y-2', vlan: 1 },
    { id: 'c', src: 'x-3', dst: 'y-3' },
  ], {}, { vlanNames: { 10: 'Voce' } }));
  assert.equal(rows[0].vlan, 10);
  assert.equal(rows[0].vlanName, 'Voce');
  assert.equal(rows[1].vlan, null);
  assert.equal(rows[2].vlan, null);
  assert.equal(rows[2].vlanName, '');
});

test('color: la distinta mostra il colore DEL CAVO (`color`), non l\'override della linea (`colorOvr`)', () => {
  // `color` è il colore del cavo come dato (per esempio da NetBox): va sull'etichetta e nel CSV.
  // `colorOvr` è il colore che una persona sceglie per dipingere la LINEA sulla mappa — non è una
  // proprietà del cavo fisico, quindi non finisce nella distinta.
  const rows = buildCableLabelRows(mkModel([
    { id: 'a', src: 'x-1', dst: 'y-1', color: '#0066cc' },
    { id: 'b', src: 'x-2', dst: 'y-2', colorOvr: '#ff0000' },
    { id: 'c', src: 'x-3', dst: 'y-3' },
  ]));
  assert.equal(rows[0].color, '#0066cc', 'il colore del cavo resta');
  assert.equal(rows[1].color, '', 'un colore scelto per la linea non è il colore del cavo');
  assert.equal(rows[2].color, '', 'senza colore, vuoto');
});

test('campi cabling: cableType (fallback categoria), isPermanent, installedAt/By, notes', () => {
  const rows = buildCableLabelRows(mkModel([
    { id: 'a', src: 'x-1', dst: 'y-1', cableType: 'cat6a-ftp', isPermanent: true,
      installedAt: '2024-03-15', installedBy: 'Mario', notes: 'dorsale' },
    { id: 'b', src: 'x-2', dst: 'y-2', cableCategory: 'om4' },
    { id: 'c', src: 'x-3', dst: 'y-3', isPermanent: false },
  ]));
  assert.equal(rows[0].cableType, 'cat6a-ftp');
  assert.equal(rows[0].isPermanent, true);
  assert.equal(rows[0].installedAt, '2024-03-15');
  assert.equal(rows[0].installedBy, 'Mario');
  assert.equal(rows[0].notes, 'dorsale');
  assert.equal(rows[1].cableType, 'om4');     // fallback su cableCategory
  assert.equal(rows[1].isPermanent, null);    // nessun isPermanent → "non specificato" (non piu' forzato a "patch")
  assert.equal(rows[2].isPermanent, false);   // "patch cord" ESPLICITO preservato (tri-stato)
});

test('puro: non muta il model ne i link', () => {
  const links = [{ id: 'a', src: 'x-1', dst: 'y-1', label: 'L' }];
  const snapshot = JSON.stringify(links);
  buildCableLabelRows(mkModel(links));
  assert.equal(JSON.stringify(links), snapshot);
});

test('robusto: model vuoto / helper assenti → []', () => {
  assert.deepEqual(buildCableLabelRows(undefined), []);
  assert.deepEqual(buildCableLabelRows({}), []);
  assert.deepEqual(buildCableLabelRows({ links: [] }), []);
  // senza helpers: label cade su '' e from/to su "? Pn"
  const rows = buildCableLabelRows({ links: [{ id: 'a', src: 'x-1', dst: 'y-2' }] });
  assert.equal(rows[0].label, '');
  assert.equal(rows[0].from, '? P1');
});

// ---- Etichette dei cavi di ALIMENTAZIONE ----------------------------------------------------------------------------
const { buildPowerCableLabelRows, powerCableLabelCsv, MAX_COPIES } = require('../lib/cable-labels.js');
const WORDS = { outlet: (n) => 'presa ' + n, inlet: (n) => 'ingresso ' + n };
const RIGA = { id: 'cab_1', holderName: 'PDU-A', outletLabel: 'P3', outletNo: 3, deviceName: 'SRV-01', inletLabel: '', inletNo: 1,
  cableType: 'C13-C14', lengthM: 1.5, color: 'red', note: 'dietro il montante', rack: 'Rack-Sala' };

test('alimentazione: UNA etichetta per cavo, su due righe — «PDU-A · presa 3» e «-> SRV-01 · ingresso 1»', () => {
  const [r, ...resto] = buildPowerCableLabelRows([RIGA], WORDS);
  assert.equal(resto.length, 0);
  assert.equal(r.label, 'PDU-A · presa 3');
  assert.equal(r.from, '-> SRV-01 · ingresso 1', 'la freccia e\' «->»: il font del foglio non ha «→»');
  assert.equal(r.color, '#dc2626');
  assert.equal(r.cableType, 'C13-C14');
  assert.equal(r.lengthM, 1.5);
});

test('alimentazione: le copie ripetono l\'etichetta, con un tetto e un minimo', () => {
  assert.equal(buildPowerCableLabelRows([RIGA, RIGA], WORDS, { copies: 3 }).length, 6);
  assert.equal(buildPowerCableLabelRows([RIGA], WORDS, { copies: 0 }).length, 1, 'zero copie non cancella l\'etichetta');
  assert.equal(buildPowerCableLabelRows([RIGA], WORDS, { copies: 'x' }).length, 1);
  assert.equal(buildPowerCableLabelRows([RIGA], WORDS, { copies: 5000 }).length, MAX_COPIES);
});

test('alimentazione: ciò che non è scritto resta vuoto (mai una lunghezza o un colore inventati)', () => {
  const [r] = buildPowerCableLabelRows([{ id: 'x', holderName: 'PDU-A', outletNo: 1, deviceName: 'SRV-02', inletNo: 2, lengthM: null, color: '' }], WORDS);
  assert.equal(r.lengthM, null);
  assert.equal(r.color, '');
  assert.equal(r.cableType, '');
  assert.equal(r.label, 'PDU-A · presa 1');
  assert.equal(r.from, '-> SRV-02 · ingresso 2');
  assert.deepEqual(buildPowerCableLabelRows(null, WORDS), []);
  assert.deepEqual(buildPowerCableLabelRows([null, undefined], WORDS), []);
});

test('alimentazione: il CSV ha sempre le due righe; il resto solo se scelto', () => {
  const rows = buildPowerCableLabelRows([RIGA], WORDS, { copies: 2 });
  const base = powerCableLabelCsv(rows, []);
  assert.deepEqual(base[0], ['riga1', 'riga2']);
  assert.equal(base.length, 3, 'intestazione + due copie');
  assert.deepEqual(base[1], ['PDU-A · presa 3', '-> SRV-01 · ingresso 1']);
  const tutto = powerCableLabelCsv(rows, ['tipo_cavo', 'lunghezza', 'colore', 'note'], { color: (k) => k === 'red' ? 'Rosso' : k });
  assert.deepEqual(tutto[0], ['riga1', 'riga2', 'tipo_cavo', 'lunghezza_m', 'colore', 'note']);
  assert.deepEqual(tutto[1], ['PDU-A · presa 3', '-> SRV-01 · ingresso 1', 'C13-C14', '1.5', 'Rosso', 'dietro il montante']);
});

test('alimentazione: non muta le righe del report', () => {
  const copia = JSON.stringify(RIGA);
  buildPowerCableLabelRows([RIGA], WORDS, { copies: 2 });
  assert.equal(JSON.stringify(RIGA), copia);
});

// ── Quali collegamenti possono avere un'etichetta ───────────────────────────
const LINKS = [
  { id: 'mano', src: 'sw1-1', dst: 'pp1-1' },
  { id: 'lldp', src: 'sw1-2', dst: 'sw2-1', autoLinked: true, protocol: 'LLDP', confidence: 1 },
  { id: 'mac', src: 'sw1-3', dst: 'pc1-1', autoLinked: true, protocol: 'MAC', confidence: 0.7 },
  { id: 'desc', src: 'sw1-4', dst: 'pp1-4', autoLinked: true, protocol: 'PORT-DESC', confidence: 0.85 },
  { id: 'wifi', src: 'ap1-1', dst: 'pc2-1', wireless: true, autoLinked: true, protocol: 'MAC' },
  { id: 'ponte', src: 'ap1-2', dst: 'ap2-1', wireless: true },
];

test('etichette: i collegamenti radio non escono mai, i cavi Dedotti solo se chiesti', () => {
  const base = pickCableLabelLinks(LINKS);
  assert.deepEqual(base.links.map((l) => l.id), ['mano', 'lldp'], 'resta ciò che è scritto a mano o annunciato dallo switch');
  assert.equal(base.radio, 2);
  assert.equal(base.inferred, 2);
  const all = pickCableLabelLinks(LINKS, { includeInferred: true });
  assert.deepEqual(all.links.map((l) => l.id), ['mano', 'lldp', 'mac', 'desc']);
  assert.equal(all.radio, 2, 'la casella dei Dedotti non riporta dentro le radio');
  assert.equal(all.inferred, 2, 'il conto dei Dedotti non cambia se si stampano: la casella resta');
});

test('etichette: un cavo confermato a mano non è più Dedotto', () => {
  const confirmed = { ...LINKS[3] };
  delete confirmed.autoLinked;
  delete confirmed.protocol;
  delete confirmed.confidence;
  assert.equal(pickCableLabelLinks([confirmed]).links.length, 1);
});

test('etichette: niente collegamenti, niente errori', () => {
  assert.deepEqual(pickCableLabelLinks(undefined), { links: [], radio: 0, inferred: 0 });
  assert.deepEqual(pickCableLabelLinks([null]).links, []);
});

test('etichette: solo un cavo — chiesto per nome esce anche se Dedotto, la radio no', () => {
  const one = pickCableLabelLinks(LINKS, { only: 'mac' });
  assert.deepEqual(one.links.map((l) => l.id), ['mac']);
  assert.equal(one.inferred, 1, 'si sa che è Dedotto, per dirlo');
  assert.deepEqual(pickCableLabelLinks(LINKS, { only: 'wifi' }).links, []);
  assert.deepEqual(pickCableLabelLinks(LINKS, { only: 'non-c-e' }).links, []);
});

test('etichette: un rack restringe la scelta, e i conti di ciò che resta fuori valgono lì dentro', () => {
  const inScope = (l) => l.src.startsWith('ap1') || l.id === 'mano';
  const got = pickCableLabelLinks(LINKS, { inScope });
  assert.deepEqual(got.links.map((l) => l.id), ['mano']);
  assert.equal(got.radio, 2);
  assert.equal(got.inferred, 0);
});

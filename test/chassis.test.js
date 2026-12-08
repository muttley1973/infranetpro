'use strict';
// Il telaio modulare dichiarato a slot (lib/chassis.js): il dato, la numerazione di seguito delle porte, quando compare la sezione,
// quali porte si muovono se cambia una scheda e quali di esse sono in uso (chi modifica rifiuta invece di spostare un cavo).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../lib/chassis.js');

const slots = (...ports) => ({ chassis: { axis: 'h', slots: ports.map((p) => ({ kind: p === 0 ? 'blank' : 'card', label: '', ports: p, media: '' })) } });

test('il dato si pulisce: niente telaio senza slot, tipo ignoto = lastra, porte nei limiti, lastra senza porte, tetto agli slot', () => {
  for (const bad of [null, undefined, {}, { chassis: null }, { chassis: 'x' }, { chassis: {} }, { chassis: { slots: 'x' } }, { chassis: { slots: [] } }, { chassis: { slots: [null, 7, 'x'] } }]) assert.equal(C.normalizeChassis(bad), null, JSON.stringify(bad));
  const ch = C.normalizeChassis({ chassis: { axis: 'q', slots: [
    { kind: 'card', label: '  X9400-LC-24XY  ', ports: '24', media: 'sfp' },
    { kind: 'card', ports: 500, media: 'fibra' },            // sopra il tetto; famiglia ignota
    { kind: 'card', ports: -3 },
    { kind: 'supervisor', ports: 2, media: 'qsfp' },
    { kind: 'blank', ports: 48, media: 'rj45', label: 'x'.repeat(60) },   // una lastra non ha porte né famiglia
    { kind: 'modulo-inventato', ports: 12, media: 'sfp' },    // tipo ignoto: non si inventano porte
    null, 7,
  ] } });
  assert.equal(ch.axis, 'h', 'senza un asse valido: slot uno sopra l\'altro');
  assert.deepEqual(ch.slots.map((s) => [s.kind, s.ports, s.media]), [['card', 24, 'sfp'], ['card', 96, ''], ['card', 0, ''], ['supervisor', 2, 'qsfp'], ['blank', 0, ''], ['blank', 0, '']]);
  assert.equal(ch.slots[0].label, 'X9400-LC-24XY');
  assert.equal(ch.slots[4].label.length, 24);
  assert.equal(C.normalizeChassis({ chassis: { axis: 'v', slots: [{ kind: 'card', ports: 1 }] } }).axis, 'v');
  assert.equal(C.normalizeChassis({ chassis: { slots: Array.from({ length: 40 }, () => ({ kind: 'card', ports: 1 })) } }).slots.length, C.MAX_SLOTS, 'al più 16 slot');
});

test('le porte si numerano di seguito, nell\'ordine degli slot, e si sa a quale slot appartiene ognuna', () => {
  const ch = C.normalizeChassis(slots(24, 48, 0, 2));
  assert.equal(C.chassisPortTotal(ch), 74);
  assert.deepEqual(C.slotRanges(ch).map((r) => [r.first, r.last, r.count, r.offset]), [[1, 24, 24, 0], [25, 72, 48, 24], [73, 72, 0, 72], [73, 74, 2, 72]]);
  assert.deepEqual(C.locatePort(ch, 1), { slot: 1, port: 1 });
  assert.deepEqual(C.locatePort(ch, 24), { slot: 1, port: 24 });
  assert.deepEqual(C.locatePort(ch, 25), { slot: 2, port: 1 });
  assert.deepEqual(C.locatePort(ch, 72), { slot: 2, port: 48 });
  assert.deepEqual(C.locatePort(ch, 73), { slot: 4, port: 1 }, 'una lastra non ha porte: si salta');
  assert.deepEqual(C.locatePort(ch, 74), { slot: 4, port: 2 });
  for (const bad of [0, -1, 75, 1.5, 'x', null, undefined]) assert.equal(C.locatePort(ch, bad), null, String(bad));
  assert.equal(C.chassisPortTotal(null), 0);
});

test('la sezione compare per gli apparati di rete dai 2U in su, e sempre se il telaio c\'è già', () => {
  const sw = { type: 'switch', rackId: 'r1' };
  assert.equal(C.chassisSectionVisible(sw, 1, false), false, 'un 1U non ci sta: la scheda è più alta');
  assert.equal(C.chassisSectionVisible(sw, 2, false), true);
  assert.equal(C.chassisSectionVisible(sw, 13, false), true);
  assert.equal(C.chassisSectionVisible({ type: 'router', rackId: 'r1' }, 4, false), true);
  assert.equal(C.chassisSectionVisible({ type: 'firewall', rackId: 'r1' }, 4, false), true);
  for (const type of ['server', 'pdu', 'ups', 'patchpanel', 'ap', 'nas', 'pc']) assert.equal(C.chassisSectionVisible({ type, rackId: 'r1' }, 6, false), false, type + ': niente schede con porte di rete');
  assert.equal(C.chassisSectionVisible({ type: 'switch' }, 6, false), false, 'fuori dal rack (planimetria) non ha slot');
  assert.equal(C.chassisSectionVisible(sw, 1, true), true, 'i dati dichiarati non spariscono se riduci l\'altezza');
  assert.equal(C.chassisSectionVisible(sw, undefined, false), false);
  assert.equal(C.chassisSectionVisible(null, 6, false), false);
  assert.equal(C.MIN_CHASSIS_U, 2);
});

test('quali porte si muovono o spariscono: cambiare le porte di una scheda, togliere uno slot', () => {
  const ch = C.normalizeChassis(slots(24, 48, 2));   // 1–24 · 25–72 · 73–74
  const r = (op) => C.affectedRange(ch, op);
  assert.deepEqual(r({ type: 'ports', index: 0, ports: 20 }), { from: 21, to: 74 }, 'meno porte: spariscono 21–24 e le altre scorrono');
  assert.deepEqual(r({ type: 'ports', index: 0, ports: 30 }), { from: 25, to: 74 }, 'più porte: le prime 24 restano, tutte quelle dopo scorrono');
  assert.deepEqual(r({ type: 'ports', index: 1, ports: 24 }), { from: 49, to: 74 });
  assert.equal(r({ type: 'ports', index: 2, ports: 8 }), null, 'più porte sull\'ULTIMO slot: non si muove niente');
  assert.deepEqual(r({ type: 'ports', index: 2, ports: 1 }), { from: 74, to: 74 }, 'meno porte sull\'ultimo: sparisce solo l\'ultima');
  assert.equal(r({ type: 'ports', index: 0, ports: 24 }), null, 'stesso numero: niente');
  assert.deepEqual(r({ type: 'remove', index: 0 }), { from: 1, to: 74 }, 'toglierne uno fa scorrere tutti i seguenti');
  assert.deepEqual(r({ type: 'remove', index: 2 }), { from: 73, to: 74 });
  const conLastra = C.normalizeChassis(slots(24, 0, 2));
  assert.equal(C.affectedRange(conLastra, { type: 'remove', index: 1 }), null, 'togliere una lastra (0 porte) non sposta niente');
  for (const bad of [null, {}, { type: 'x', index: 0 }, { type: 'ports', index: 9, ports: 1 }, { type: 'remove', index: -1 }]) assert.equal(C.affectedRange(ch, bad), null, JSON.stringify(bad));
  assert.equal(C.affectedRange(null, { type: 'remove', index: 0 }), null);
  assert.deepEqual(C.affectedRange(ch, { type: 'ports', index: 0, ports: 9999 }), { from: 25, to: 74 }, 'un valore enorme vale il tetto (96)');
});

test('fra quelle porte, quali sono IN USO: un cavo a un capo o all\'altro, o dati scritti sulla porta', () => {
  const links = [{ src: 'sw1-30', dst: 'pc1-1' }, { src: 'pc2-1', dst: 'sw1-73' }, { src: 'sw10-30', dst: 'pc3-1' }, null, { src: 'sw1-5', dst: 'x-1' }];
  const ports = { 'sw1-40': { status: 'up' }, 'sw1-41': {}, 'sw1-60': { vlan: 10 }, 'sw2-31': { status: 'up' } };
  assert.deepEqual(C.portsInUse('sw1', { from: 25, to: 74 }, links, ports), [30, 40, 60, 73], 'cavi (30, 73) e dati (40, 60); la 41 ha una voce vuota; sw10 e sw2 sono altri apparati');
  assert.deepEqual(C.portsInUse('sw1', { from: 1, to: 24 }, links, ports), [5]);
  assert.deepEqual(C.portsInUse('sw1', null, links, ports), []);
  assert.deepEqual(C.portsInUse('sw1', { from: 1, to: 10 }, null, null), []);
  assert.deepEqual(C.portsInUse('sw1', { from: 74, to: 74 }, [], {}), []);
});

test('la lib è vendor-neutral: nessun costruttore nel codice, nessun DOM', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'chassis.js'), 'utf8').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');   // senza i commenti, anche in coda alle righe
  assert.equal(/\b(cisco|juniper|arista|huawei|nexus|catalyst|aruba|dell|hpe|extreme|nokia|fortinet|mikrotik)\b/i.test(src), false, 'nessun nome di costruttore nel codice');
  assert.equal(/document\.|window\.[a-z]|localStorage/.test(src), false, 'logica pura');
});

test('le porte DENTRO la scheda: uno sopra l\'altro una griglia sola; affiancati banchi a coppie, bilanciati, mai righe intere da 3 o 4', () => {
  // 'h' (scheda larga): una griglia a 2 righe; i numeri si leggono fino a 48 porte (24 colonne) e spariscono dopo
  assert.deepEqual(C.portLayout('h', 24), { dense: false, banks: [24] });
  assert.deepEqual(C.portLayout('h', 48), { dense: false, banks: [48] }, 'sulle 48 porte i numeri ci sono');
  assert.deepEqual(C.portLayout('h', 96), { dense: true, banks: [96] });
  assert.deepEqual(C.portLayout('h', 0), { dense: false, banks: [] }, 'nessuna porta: nessun banco');
  // 'v' (scheda alta): coppie dispari|pari; con i numeri (fino a 48 porte) al più 10 coppie per banco, senza numeri (oltre 48) al più 16
  assert.deepEqual(C.portLayout('v', 2), { dense: false, banks: [2] });
  assert.deepEqual(C.portLayout('v', 20), { dense: false, banks: [20] });
  assert.deepEqual(C.portLayout('v', 24), { dense: false, banks: [12, 12] }, '24 porte: due banchi bilanciati, non uno da 20 e uno da 4');
  assert.deepEqual(C.portLayout('v', 48), { dense: false, banks: [16, 16, 16] }, 'sulle 48 porte i numeri ci sono: tre banchi');
  assert.deepEqual(C.portLayout('v', 64), { dense: true, banks: [32, 32] });
  assert.deepEqual(C.portLayout('v', 96), { dense: true, banks: [32, 32, 32] });
  for (let n = 0; n <= C.MAX_SLOT_PORTS; n++) {
    for (const axis of ['h', 'v']) {
      const { dense, banks } = C.portLayout(axis, n);
      assert.equal(banks.reduce((a, b) => a + b, 0), n, `${axis} ${n}: la somma dei banchi è il numero di porte`);
      if (axis === 'v') {
        const cap = dense ? 32 : 20;
        for (let i = 0; i < banks.length; i++) {
          assert.ok(banks[i] <= cap, `v ${n}: il banco ${i + 1} sta nell'altezza`);
          if (i < banks.length - 1) assert.equal(banks[i] % 2, 0, `v ${n}: una coppia dispari|pari non si spezza fra due banchi`);
        }
      }
    }
  }
  assert.equal(C.portLayout('boh', 10).banks.length, 1, 'un asse ignoto vale come uno sopra l\'altro');
});

test('il frontale: i banchi, il tipo di porta e il supervisor sono cablati nel disegno', () => {
  const root = path.join(__dirname, '..');
  const view = fs.readFileSync(path.join(root, 'src', 'app-chassis-view.js'), 'utf8');
  assert.match(view, /portLayout\(ch\.axis, r\.count\)/, 'la vista decide la disposizione con la funzione pura');
  assert.match(view, /chassis-bank/, 'affiancati: un banco per gruppo di coppie');
  assert.match(view, /mkUnit\(r\.offset \+ p, i \+ 1, p, s\.media\)/, 'il tipo di porta arriva al disegno di ogni porta');
  const core = fs.readFileSync(path.join(root, 'src', 'app-render-core.js'), 'utf8');
  assert.match(core, /media === 'sfp' \|\| media === 'qsfp' \? ' uplink' : ''/, 'SFP e QSFP hanno la gabbia argento delle porte SFP/uplink di sempre');
  const css = fs.readFileSync(path.join(root, 'styles', '04-floor-rack.css'), 'utf8');
  assert.match(css, /\.chassis-v \.chassis-supervisor \{ align-items:flex-start; \}/, 'le porte del supervisor non stanno sopra la grata (affiancati)');
  assert.match(css, /\.chassis-h \.chassis-supervisor \{ justify-content:flex-start; \}/, 'le porte del supervisor non stanno sopra la grata (uno sopra l\'altro)');
  assert.match(css, /\.chassis-ports \.rack-port-unit \{ width:auto; min-width:0; max-width:none; \}/, 'le colonne si stringono: le porte restano nella cornice');
});

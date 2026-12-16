'use strict';
// I disegni del retro (console, USB, porte di rete, ventole) di lib/rear-connector.js: una sagoma per ogni voce dei vocabolari,
// in millimetri, che sta nel proprio riquadro, con le sole classi del CSS delle prese; il tipo non indicato è la sagoma neutra.
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/rear-connector.js');
const P = require('../lib/power-connector.js');

const CLASSES_OK = new Set(['pc-svg', 'pc-body', 'pc-fill', 'pc-hole', 'pc-pin', 'pc-hot', 'pc-port', 'pc-solid']);

function viewBoxOf(svg) { const m = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg); return m ? { w: Number(m[1]), h: Number(m[2]) } : null; }

// I limiti di ogni forma: rettangoli, cerchi e tracciati assoluti (M L H V Z). Chi esce dal riquadro verrebbe tagliato (o sbordare).
function extents(svg) {
  const pts = [];
  for (const m of svg.matchAll(/<rect [^>]*?x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)) { pts.push([+m[1], +m[2]], [+m[1] + +m[3], +m[2] + +m[4]]); }
  for (const m of svg.matchAll(/<circle [^>]*?cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)) { pts.push([+m[1] - +m[3], +m[2] - +m[3]], [+m[1] + +m[3], +m[2] + +m[3]]); }
  for (const m of svg.matchAll(/ d="([^"]+)"/g)) {
    let x = 0, y = 0;
    for (const t of m[1].matchAll(/([MLHVZ])([^MLHVZ]*)/g)) {
      const n = t[2].trim() ? t[2].trim().split(/[\s,]+/).map(Number) : [];
      if (t[1] === 'H') x = n[0]; else if (t[1] === 'V') y = n[0]; else if (t[1] === 'M' || t[1] === 'L') { x = n[0]; y = n[1]; } else continue;
      pts.push([x, y]);
    }
  }
  return pts;
}

test('ogni voce dei vocabolari ha il suo disegno', () => {
  for (const list of [R.REAR_CONSOLE_TYPES, R.REAR_USB_TYPES, R.REAR_NETWORK_TYPES, R.REAR_FAN_TYPES]) {
    for (const t of list) {
      assert.ok(R.REAR_CONNECTOR_TYPES.includes(t), t + ': manca il disegno');
      assert.ok(R.rearConnectorSvg(t).startsWith('<svg class="pc-svg'), t);
    }
  }
  assert.equal(R.REAR_CONNECTOR_TYPES.length, 18, 'sono ' + R.REAR_CONNECTOR_TYPES.length + ': se ne aggiungi uno, aggiorna anche l\'elenco di NetBox qui sotto');
});

test('il viewBox è la misura reale in millimetri e ogni forma sta dentro', () => {
  for (const t of R.REAR_CONNECTOR_TYPES) {
    const svg = R.rearConnectorSvg(t), mm = R.rearConnectorMm(t), vb = viewBoxOf(svg);
    assert.ok(vb, t + ': niente viewBox');
    assert.deepEqual(vb, mm, t + ': viewBox ≠ ingombro');
    assert.ok(mm.w > 0 && mm.h > 0, t);
    for (const [x, y] of extents(svg)) {
      assert.ok(x >= -0.01 && x <= mm.w + 0.01, t + ': x ' + x + ' fuori da ' + mm.w);
      assert.ok(y >= -0.01 && y <= mm.h + 0.01, t + ': y ' + y + ' fuori da ' + mm.h);
    }
  }
});

test('solo le classi del CSS delle prese, e nessun valore guasto', () => {
  for (const t of R.REAR_CONNECTOR_TYPES.concat([''])) {
    const svg = R.rearConnectorSvg(t);
    assert.ok(!/NaN|undefined|\$\{|<script|on[a-z]+=/i.test(svg), t + ': stringa guasta');
    for (const m of svg.matchAll(/class="([^"]+)"/g)) {
      for (const c of m[1].split(/\s+/)) assert.ok(CLASSES_OK.has(c) || c === 'pc-' + (t || 'unknown') || c === 'pc-unknown', t + ': classe ' + c);
    }
    assert.equal((svg.match(/<svg /g) || []).length, 1, t);
    assert.ok(svg.endsWith('</svg>'), t);
  }
});

test('il tipo non indicato o sconosciuto è la sagoma neutra tratteggiata', () => {
  for (const t of ['', undefined, null, 'usb-d', 'sfp-plus', '__proto__', 'constructor']) {
    assert.ok(R.rearConnectorSvg(t).includes('pc-unknown'), String(t));
    assert.deepEqual(R.rearConnectorMm(t), R.rearConnectorMm(''), String(t));
  }
  assert.ok(R.rearConnectorSvg('other').includes('pc-other'));
});

test('misure vere: le gabbie contengono il modulo, il D-sub ha i fori a 25 mm, le ventole sono quadrate', () => {
  const mm = R.rearConnectorMm;
  assert.ok(mm('sfp').w >= 13.4 && mm('sfp').h >= 8.5, 'SFP: modulo 13,4 × 8,5');
  assert.ok(mm('qsfp').w >= 18.4 && mm('qsfp').h >= 8.5, 'QSFP: 18,4 × 8,5');
  assert.deepEqual(mm('qsfp-dd'), mm('qsfp'), 'QSFP-DD ha lo stesso ingombro del QSFP');
  assert.ok(mm('osfp').w >= 22.6 && mm('osfp').h >= 13, 'OSFP: 22,6 × 13');
  assert.ok(mm('rj-45').w >= 14.5 && mm('rj-45').w <= 17, 'RJ-45: schermo ~16 mm');
  assert.equal(mm('de-9').w, 30.8);
  const holes = [...R.rearConnectorSvg('de-9').matchAll(/<circle class="pc-hole" cx="([\d.]+)" cy="6.25" r="1.6"/g)].map((m) => +m[1]);
  assert.equal(holes.length, 2);
  assert.ok(Math.abs(holes[1] - holes[0] - 25) < 0.01, 'fori a 25 mm: ' + holes);
  for (const [t, s] of [['fan-40', 40], ['fan-60', 60], ['fan-80', 80]]) assert.deepEqual(mm(t), { w: s, h: s }, t);
  assert.equal((R.rearConnectorSvg('fan-40').match(/<path class="pc-hot"/g) || []).length, 7, 'sette pale');
});

test('alla scala del rack: la ventola da 40 sta in 1U, quella da 80 no (come nella realtà)', () => {
  const ppm = P.pixelsPerMm(29);
  assert.ok(R.rearConnectorMm('fan-40').h * ppm < 29);
  assert.ok(R.rearConnectorMm('fan-60').h * ppm > 29);
  assert.ok(R.rearConnectorMm('fan-80').h * ppm > 29);
  for (const t of ['rj-45', 'usb-a', 'de-9', 'sfp', 'qsfp', 'osfp']) assert.ok(R.rearConnectorMm(t).h * ppm < 29, t + ' deve stare in 1U');
});

test('i tipi sono quelli di NetBox (nessuna parola inventata)', () => {
  const netbox = new Set(['rj-45', 'rj-12', 'rj-11', 'de-9', 'mini-din-8', 'usb-a', 'usb-b', 'usb-mini-b', 'usb-micro-b', 'usb-c', 'other', 'sfp', 'qsfp', 'qsfp-dd', 'osfp', 'fan-40', 'fan-60', 'fan-80']);
  for (const t of R.REAR_CONNECTOR_TYPES) assert.ok(netbox.has(t), t);
});

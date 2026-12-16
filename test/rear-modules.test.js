'use strict';
// I disegni dei MODULI del retro (alimentatore a modulo, vassoi ventole, schede di linea e supervisor, lastre cieche) di
// lib/rear-modules.js: una sagoma per ogni tipo, in millimetri, che sta nel proprio riquadro, con le sole classi del CSS delle prese;
// l'alimentatore porta dentro il suo ingresso (lo stesso disegno delle prese); il tipo non indicato è la sagoma neutra.
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../lib/rear-modules.js');
const P = require('../lib/power-connector.js');
const PI = require('../lib/power-inlets.js');
const C = require('../lib/rear-connector.js');
const R = require('../lib/rear-items.js');

const CLASSES_OK = new Set(['pc-svg', 'pc-body', 'pc-fill', 'pc-hole', 'pc-pin', 'pc-hot', 'pc-port', 'pc-solid', 'pc-unknown']);
const TYPES = M.REAR_MODULE_TYPES;

function viewBoxOf(svg) { const m = /viewBox="0 0 ([\d.]+) ([\d.]+)"/.exec(svg); return m ? { w: Number(m[1]), h: Number(m[2]) } : null; }

// I limiti di una stringa di forme: rettangoli, cerchi e tracciati assoluti (M L H V Z), SENZA i gruppi.
function extentsFlat(s) {
  const pts = [];
  for (const m of s.matchAll(/<rect [^>]*?x="(-?[\d.]+)" y="(-?[\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)) { pts.push([+m[1], +m[2]], [+m[1] + +m[3], +m[2] + +m[4]]); }
  for (const m of s.matchAll(/<circle [^>]*?cx="(-?[\d.]+)" cy="(-?[\d.]+)" r="([\d.]+)"/g)) { pts.push([+m[1] - +m[3], +m[2] - +m[3]], [+m[1] + +m[3], +m[2] + +m[3]]); }
  for (const m of s.matchAll(/ d="([^"]+)"/g)) {
    let x = 0, y = 0;
    for (const t of m[1].matchAll(/([MLHVZ])([^MLHVZ]*)/g)) {
      const n = t[2].trim() ? t[2].trim().split(/[\s,]+/).map(Number) : [];
      if (t[1] === 'H') x = n[0]; else if (t[1] === 'V') y = n[0]; else if (t[1] === 'M' || t[1] === 'L') { x = n[0]; y = n[1]; } else continue;
      pts.push([x, y]);
    }
  }
  return pts;
}
const box = (pts) => ({ l: Math.min(...pts.map((p) => p[0])), r: Math.max(...pts.map((p) => p[0])), t: Math.min(...pts.map((p) => p[1])), b: Math.max(...pts.map((p) => p[1])) });
// I gruppi `<g transform="translate(x y)">…</g>` (un disegno dentro l'altro): il riquadro di ognuno, già spostato.
function groups(svg) {
  return [...svg.matchAll(/<g(?: class="pc-unknown")? transform="translate\((-?[\d.]+) (-?[\d.]+)\)">(.*?)<\/g>/g)].map((m) => {
    const b = box(extentsFlat(m[3]));
    return { l: b.l + +m[1], r: b.r + +m[1], t: b.t + +m[2], b: b.b + +m[2], tx: +m[1], ty: +m[2] };
  });
}
// Tutte le forme, con i gruppi spostati al loro posto.
function extents(svg) {
  const out = extentsFlat(svg.replace(/<g [^>]*>.*?<\/g>/g, ''));
  for (const g of groups(svg)) out.push([g.l, g.t], [g.r, g.b]);
  return out;
}

test('ogni tipo ha il suo disegno, e sono quelli che ci aspettiamo', () => {
  assert.deepEqual([...TYPES], ['psu-1u', 'fan-tray-1u', 'fan-tray-2u', 'line-card', 'supervisor', 'blank-psu', 'blank-card', 'other']);
  for (const t of TYPES) assert.ok(M.rearModuleSvg(t).startsWith('<svg class="pc-svg pc-' + t), t);
  assert.equal(M.rearModuleSvg('psu-1u', 'iec-60320-c20').startsWith('<svg class="pc-svg pc-psu-1u"'), true);
});

test('il viewBox è la misura reale in millimetri e ogni forma sta dentro (anche con ogni ingresso nell\'alimentatore)', () => {
  const casi = TYPES.map((t) => [t, undefined]).concat(PI.POWER_INLET_TYPES.map((i) => ['psu-1u', i]));   // anche un connettore troppo grande: il modulo lo disegna generico e resta intero
  for (const [t, inlet] of casi) {
    const svg = M.rearModuleSvg(t, inlet), mm = M.rearModuleMm(t), vb = viewBoxOf(svg);
    const nome = t + (inlet ? ' + ' + inlet : '');
    assert.deepEqual(vb, mm, nome + ': viewBox ≠ ingombro');
    assert.ok(mm.w > 0 && mm.h > 0, nome);
    for (const [x, y] of extents(svg)) {
      assert.ok(x >= -0.01 && x <= mm.w + 0.01, nome + ': x ' + x + ' fuori da ' + mm.w);
      assert.ok(y >= -0.01 && y <= mm.h + 0.01, nome + ': y ' + y + ' fuori da ' + mm.h);
    }
  }
});

test('solo le classi del CSS delle prese, un solo <svg>, nessun valore guasto', () => {
  for (const t of TYPES.concat([''])) {
    const svg = M.rearModuleSvg(t);
    assert.ok(!/NaN|undefined|\$\{|<script|on[a-z]+=/i.test(svg), t + ': stringa guasta');
    for (const m of svg.matchAll(/class="([^"]+)"/g)) {
      for (const c of m[1].split(/\s+/)) assert.ok(CLASSES_OK.has(c) || c === 'pc-' + (t || 'unknown'), t + ': classe ' + c);
    }
    assert.equal((svg.match(/<svg /g) || []).length, 1, t + ': un disegno dentro l\'altro è un gruppo, non un secondo <svg> (il CSS ne fisserebbe la misura)');
    assert.ok(svg.endsWith('</svg>'), t);
  }
});

test('il tipo non indicato o sconosciuto è la sagoma neutra tratteggiata', () => {
  for (const t of ['', undefined, null, 'psu', 'fan-tray', '__proto__', 'constructor', 'toString']) {
    assert.ok(M.rearModuleSvg(t).includes('pc-unknown'), String(t));
    assert.deepEqual(M.rearModuleMm(t), M.rearModuleMm(''), String(t));
  }
  assert.ok(M.rearModuleSvg('other').includes('pc-other'));
});

test('l\'alimentatore porta dentro il SUO ingresso: lo stesso disegno delle prese, nel posto giusto e senza coprire la maniglia', () => {
  const inner = (svg) => svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>$/, '');
  const sta = (i) => { const m = P.powerConnectorMm(i); return m.w <= 40 && m.h <= 36; };
  for (const inlet of PI.POWER_INLET_TYPES.filter((i) => !sta(i))) {
    assert.ok(M.rearModuleSvg('psu-1u', inlet).includes(inner(P.powerConnectorSvg('other'))), inlet + ': troppo grande per il modulo, si disegna la sagoma generica');
  }
  for (const inlet of PI.POWER_INLET_TYPES.filter(sta)) {
    const svg = M.rearModuleSvg('psu-1u', inlet);
    assert.ok(svg.includes(inner(P.powerConnectorSvg(inlet))), inlet + ': dentro c\'è il disegno dell\'ingresso, tale e quale');
    const [g] = groups(svg), im = P.powerConnectorMm(inlet);
    assert.ok(g.l >= g.tx - 0.01 && g.r <= g.tx + im.w + 0.01 && g.t >= g.ty - 0.01 && g.b <= g.ty + im.h + 0.01, inlet + ': il disegno sta nel SUO ingombro in millimetri, solo spostato');
    assert.ok(g.tx + im.w <= 73.5 - 2 + 0.01, inlet + ': resta dentro la cornice');
    assert.ok(g.tx >= 30, inlet + ': lascia posto a maniglia, spia e grata (' + g.tx + ')');
    assert.ok(g.ty >= 1 && g.ty + im.h <= 38, inlet + ': sta dentro in altezza');
  }
  assert.notEqual(M.rearModuleSvg('psu-1u', 'iec-60320-c14'), M.rearModuleSvg('psu-1u', 'iec-60320-c20'), 'cambia l\'ingresso, cambia il disegno');
  assert.equal(M.rearModuleSvg('psu-1u'), M.rearModuleSvg('psu-1u', 'iec-60320-c14'), 'senza ingresso indicato: C14 (il più comune)');
  const ignoto = M.rearModuleSvg('psu-1u', 'boh');
  assert.ok(ignoto.includes('<g class="pc-unknown" transform='), 'un ingresso sconosciuto dentro l\'alimentatore è la sagoma neutra, e il CSS la tratteggia: non si indovina');
  assert.ok(ignoto.startsWith('<svg class="pc-svg pc-psu-1u"'), 'ma la cornice è nota: non diventa tratteggiata');
});

test('misure vere: alimentatore CRPS 73,5 × 39, schede di linea 379 × 40,6, tutto ciò che sta in una U ci sta', () => {
  const mm = M.rearModuleMm;
  assert.deepEqual(mm('psu-1u'), { w: 73.5, h: 39 }, 'CRPS');
  assert.deepEqual(mm('blank-psu'), mm('psu-1u'), 'la lastra copre il vano dell\'alimentatore: stessa misura');
  assert.deepEqual(mm('blank-card'), mm('line-card'), 'la lastra copre il vano della scheda: stessa misura');
  const una = R.rearBoxHeightMm(1);
  for (const t of ['psu-1u', 'fan-tray-1u', 'blank-psu']) assert.ok(mm(t).h <= una, t + ' sta in una U');
  assert.deepEqual(mm('line-card'), { w: 379, h: 40.6 }, 'Cisco Catalyst 9400: 1,6 × 14,92 in');
  assert.deepEqual(mm('supervisor'), mm('line-card'), 'il supervisor ha la faccia di una scheda di linea');
  for (const t of ['line-card', 'supervisor', 'blank-card']) assert.ok(mm(t).h > una && mm(t).h <= R.rearBoxHeightMm(2), t + ' è alta una U piena (40,6 mm): sta in 2U, non nel retro utile di 1U');
  assert.ok(mm('fan-tray-1u').h > una * 0.9, 'e il vassoio 1U la riempie (non è un giocattolo)');
  assert.ok(mm('fan-tray-2u').h <= R.rearBoxHeightMm(2) && mm('fan-tray-2u').h > una, 'vassoio 2U: sta in 2U, non in 1U');
  assert.ok(mm('line-card').w <= R.REAR_BOX_W_MM && mm('line-card').w * 2 > R.REAR_BOX_W_MM, 'una scheda di linea ha una fila tutta per sé: quasi tutta la larghezza del telaio');
});

test('dentro una scheda le gabbie e le porte sono quelle delle sagome (stessa scala) e non si toccano fra loro né con le leve', () => {
  const n = (svg) => (svg.match(/<g transform=/g) || []).length;
  assert.equal(n(M.rearModuleSvg('blank-card')), 0, 'una lastra cieca non ha porte');
  assert.equal(n(M.rearModuleSvg('line-card')), 24, 'ventiquattro gabbie in due file');
  assert.equal(n(M.rearModuleSvg('supervisor')), 7, 'due RJ-45 (console e gestione), una USB-A e quattro gabbie');
  const sfp = C.rearConnectorMm('sfp');
  for (const t of ['line-card']) for (const g of groups(M.rearModuleSvg(t))) {
    assert.ok(Math.abs(g.r - g.l - (sfp.w - 1)) < 0.06 && Math.abs(g.b - g.t - (sfp.h - 1)) < 0.06, t + ': la gabbia ha la sua misura vera (il contorno è rientrato di 0,5 mm per lato)');
  }
  const leve = { sx: [2.2, 11.2], dx: [379 - 11.2, 379 - 2.2] };   // le cavità delle leve di una scheda lunga
  for (const t of ['line-card', 'supervisor']) {
    const g = groups(M.rearModuleSvg(t));
    for (let i = 0; i < g.length; i++) {
      assert.ok(g[i].l >= leve.sx[1] + 2 && g[i].r <= leve.dx[0] - 2, t + ': la porta ' + i + ' non tocca le leve (' + g[i].l + '–' + g[i].r + ')');
      for (let j = i + 1; j < g.length; j++) assert.ok(g[i].r <= g[j].l - 0.5 || g[j].r <= g[i].l - 0.5 || g[i].b <= g[j].t - 0.5 || g[j].b <= g[i].t - 0.5, t + ': le porte ' + i + ' e ' + j + ' si sovrappongono');
    }
  }
});

test('SOLO ciò che si monta e si vede dall\'esterno: nessun modulo interno (schede PCIe, dischi, RAM, CPU) né nei tipi né nei disegni', () => {
  const interno = /pcie|pci-|disk|drive|ssd|hdd|ram|dimm|cpu|riser|mezz/i;
  for (const t of M.REAR_MODULE_TYPES.concat(M.REAR_MODULE_ITEM_TYPES, M.REAR_FAN_TRAY_TYPES)) assert.equal(interno.test(t), false, t + ': un modulo interno non si vede dal retro');
  const lib = require('../lib/rear-library.js');
  for (const g of lib.REAR_LIBRARY_GROUPS) for (const ty of g.types) assert.equal(interno.test(ty), false, g.kind + '/' + ty + ': nemmeno in libreria');
  const I18N = require('../lib/i18n.js')._i18nDict;
  for (const lang of ['it', 'en']) assert.equal(Object.keys(I18N[lang]).some((k) => /^rit\.type\.pcie/.test(k)), false, lang + ': niente parole per schede PCIe');
});

test('i vassoi hanno sette pale come le ventole, e la ventola sta nel suo vassoio', () => {
  for (const t of ['fan-tray-1u', 'fan-tray-2u']) {
    const svg = M.rearModuleSvg(t), mm = M.rearModuleMm(t);
    assert.equal((svg.match(/class="pc-hot"/g) || []).length, 7, t + ': sette pale');
    const cerchi = [...svg.matchAll(/<circle class="pc-hole" cx="([\d.]+)" cy="([\d.]+)" r="([\d.]+)"/g)].map((m) => ({ cx: +m[1], cy: +m[2], r: +m[3] })).sort((a, b) => b.r - a.r);
    const grande = cerchi[0];
    assert.ok(grande.r >= 17 && grande.cx + grande.r < mm.w && grande.cx - grande.r >= 12, t + ': la bocca sta a destra della presa e delle viti');
    assert.ok(Math.abs(grande.cy - mm.h / 2) < 0.01, t + ': centrata');
  }
  assert.ok(M.rearModuleMm('fan-tray-1u').w < 80 && M.rearModuleMm('fan-tray-2u').w > 80, 'il vassoio 2U è più largo');
});

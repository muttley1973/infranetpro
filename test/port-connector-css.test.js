'use strict';
// ============================================================================
// Le porte del frontale sono il CONNETTORE (RJ-45, gabbia SFP), non un quadratino
// ============================================================================
// Il disegno è quello della libreria del retro (lib/rear-connector.js), tenuto nella SCATOLA di prima: le porte quadrate restano
// quadrate e gli slot SFP/MGMT conservano il loro 8x5. Il colore di stato non è più `background`/`border-color` ma `--ink`, e l'alone
// non è più un `box-shadow` (un rettangolo) ma un `filter: drop-shadow` (segue la presa).
//
// Cosa si difende qui (un `.css` non si importa da Node: vale la ricetta della casa, un test che legge il file):
//   · OGNI regola che dà un colore a una porta dichiara anche `--ink` — uno stato che se ne dimentica lascia la presa del colore di prima;
//   · le maschere stanno nel CSS in SCALA con il disegno della libreria (stesso viewBox, stessa bocca): se si ridisegna la libreria, le due copie divergono;
//   · l'interno è grigio scuro, NON nero; «spenta a mano» e «senza link» non hanno mai l'alone;
//   · la barra dello STP resta dentro la sagoma, sottile e di un colore solo.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const leggi = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const conn = require('../lib/rear-connector.js');

/** Il corpo `{…}` della PRIMA regola con questo selettore (esatto: preceduto da spazio/inizio riga). */
function corpo(css, selettore) {
  const re = new RegExp('(^|\\n)\\s*' + selettore.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}');
  const m = re.exec(css);
  assert.ok(m, `regola «${selettore}» non trovata`);
  return m[2];
}

const F04 = leggi('styles/04-floor-rack.css'), F06 = leggi('styles/06-panels.css'), F08 = leggi('styles/08-topology.css'), F09 = leggi('styles/09-user-theme.css');

test('ogni stato che dà un colore alla porta dichiara anche --ink', () => {
  const regole = [
    [F04, '.port-led'], [F04, '.port-led.active'], [F04, '.port-led.fault'], [F04, '.port-led.no-link'], [F04, '.port-led.admin-down'],
    [F04, '.port-led.sfp-slot'], [F04, '.port-led.sfp-slot.active'], [F04, '.port-led.sfp-slot.fault'], [F04, '.port-led.sfp-slot.no-link'], [F04, '.port-led.sfp-slot.admin-down'],
    [F04, '.port-led.mgmt-slot'], [F04, '.port-led.mgmt-slot.active'], [F04, '.port-led.mgmt-slot.fault'], [F04, '.port-led.mgmt-slot.no-link'], [F04, '.port-led.mgmt-slot.admin-down'],
    [F04, '.rack-port-unit.shared-media-slot .port-led'],
    [F06, '.port-led.lag-member'], [F06, '.port-led.admin-down'], [F06, '.port-led.no-link'], [F06, '.port-led.lag-focus'],
  ];
  for (const [css, sel] of regole) assert.match(corpo(css, sel), /--ink\s*:/, `«${sel}» dà un colore alla porta ma non scrive --ink: la presa resterebbe del colore di prima`);
  for (const cls of ['spare-free', 'spare-suspect']) assert.match(F09, new RegExp('\\.port-led\\.' + cls + ' \\{\\s*background:[^}]*--ink\\s*:'), 'le porte libere/sospette (modo «porte libere») devono scrivere --ink: ' + cls);
  assert.match(F08, /body\.routing-mode \.port-led\.routing-target \{[^}]*--ink\s*:/, 'il cavo da fare (giallo) deve scrivere --ink');
});

const dec = (nome) => {
  const m = new RegExp('--' + nome + ':\\s*url\\("data:image/svg\\+xml,([^"]+)"\\)').exec(F04);
  assert.ok(m, 'manca --' + nome);
  return decodeURIComponent(m[1]);
};
const TOKEN = (nome) => new RegExp('--' + nome + ':\\s*(#[0-9a-fA-F]{6})').exec(leggi('styles/01-tokens.css'))[1].toLowerCase();

test('i disegni del CSS sono in scala con quelli della libreria del retro, e la bocca è la stessa', () => {
  const rj = conn.rearConnectorMm('rj-45'), sfp = conn.rearConnectorMm('sfp');
  for (const n of ['rj-frame', 'rj-pins', 'rj-cav', 'rj-stp']) assert.match(dec('conn-' + n), new RegExp("viewBox='0 0 " + rj.w + ' ' + rj.h + "'"), n + ': la scala deve restare quella dell\'RJ-45 della libreria (' + rj.w + 'x' + rj.h + ' mm)');
  assert.match(F04, /--conn-rj-full:[^;]*viewBox%3D'0%200%2016%2013\.5'/, 'sagoma piena dell\'RJ-45 in scala');
  for (const n of ['sfp-frame', 'sfp-inner', 'sfp-cav', 'sfp-stp']) assert.match(dec('conn-' + n), new RegExp("viewBox='0 0 " + sfp.w + ' ' + sfp.h + "'"), n + ': la scala deve restare quella della gabbia SFP della libreria');
  // l'INTERNO (la bocca) è ESATTAMENTE quello del disegno della libreria: stessi punti
  const bocca = /class="pc-hole" d="([^"]+)"/.exec(conn.rearConnectorSvg('rj-45'));
  assert.ok(bocca, 'bocca dell\'RJ-45 nella libreria');
  assert.ok(dec('conn-rj-cav').includes(bocca[1]), 'l\'interno dell\'RJ-45 ha la bocca del disegno della libreria: ' + bocca[1]);
  // …e la gabbia SFP: la bocca è il rettangolo del modulo (13,4 x 8,5 mm) centrato
  assert.match(dec('conn-sfp-cav'), /x='1\.1' y='1' width='13\.4' height='8\.5'/);
});

test('telaio e contatti grigio chiaro, interno grigio scuro (NON nero), barra nera come «spenta a mano»', () => {
  // Il grigio scuro dell'interno è quello della parte SCURA del rack: l'estremo in basso di --rack-metal (01-tokens.css), non un grigio a parte. Telaio e contatti sono il chiaro.
  const metal = /--rack-metal:\s*linear-gradient\(180deg,\s*#[0-9a-fA-F]{6},\s*(#[0-9a-fA-F]{6})\)/.exec(leggi('styles/01-tokens.css'));
  assert.ok(metal, '--rack-metal nel blocco scuro dei token');
  const FRAME = '#8b949e', INTERNO = metal[1].toLowerCase();
  assert.equal(INTERNO, '#2b2b2b');
  for (const n of ['rj-frame', 'sfp-frame', 'rj-pins']) assert.ok(dec('conn-' + n).toLowerCase().includes("fill='" + FRAME + "'"), n + ': il telaio e i contatti sono il grigio chiaro ' + FRAME);
  assert.equal(/--conn-interior:\s*(#[0-9a-fA-F]{6})/.exec(F04)[1].toLowerCase(), INTERNO, 'interno di una porta che non dice niente: grigio scuro');
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(INTERNO.slice(i, i + 2), 16));
  assert.ok(Math.max(r, g, b) >= 0x20, 'l\'interno è grigio scuro, non nero');
  assert.notEqual(INTERNO, TOKEN('shut-color'), 'l\'interno a riposo non è del colore di «spenta a mano»: altrimenti una porta spenta non si distingue');
  assert.ok(dec('conn-rj-stp').toLowerCase().includes("stroke='" + TOKEN('shut-color') + "'"), 'la barra STP ha il nero del token --shut-color');
});

test('l\'interno si accende con lo stato (--cav: var(--ink)) e resta grigio scuro altrimenti', () => {
  const blocco = F04.slice(F04.indexOf('IL CONNETTORE'));
  assert.match(blocco, /--cav:var\(--conn-interior\)/, 'di base: grigio scuro');
  for (const st of ['.active', '.fault', '.lag-member', '.lag-focus', '.routing-target', '.admin-down']) {
    assert.ok(blocco.includes(':not(.fo-cell)' + st + ',') || blocco.includes(':not(.fo-cell)' + st + ' {'), 'lo stato ' + st + ' accende l\'interno');
  }
  assert.match(blocco, /\{ --cav:var\(--ink\); \}/, 'gli stati vivi, la MGMT e le combo prendono il colore');
});

test('l\'alone segue la forma (drop-shadow) e non c\'è mai su «spenta a mano» né «senza link»', () => {
  const blocco = F04.slice(F04.indexOf('IL CONNETTORE'));
  assert.match(blocco, /box-shadow:none !important/, 'niente rettangolo luminoso attorno alla presa');
  const glow = [...blocco.matchAll(/([^\n{]*)\{\s*filter:drop-shadow\(0 0 3px var\(--ink\)\);/g)].map((x) => x[1]);
  assert.equal(glow.length, 4, 'verde, rosso, LAG e cavo da fare');
  for (const sel of glow) assert.match(sel, /:not\(\.admin-down\):not\(\.no-link\)/, 'l\'alone degli stati vivi esclude spenta e senza link: ' + sel.trim().slice(-60));
  assert.match(blocco, /\.admin-down, [^{]*\.admin-down:hover \{ filter:none !important; \}/, 'spenta a mano: nessun filtro, nemmeno al passaggio del mouse');
  assert.match(blocco, /:hover:not\(\.admin-down\)/, 'il passaggio del mouse non accende il nero');
});

test('la barra dello STP: una linea da angolo ad angolo della sagoma, sottile, dentro il connettore, sempre dello stesso colore', () => {
  const blocco = F04.slice(F04.indexOf('IL CONNETTORE'));
  const r = /\.stp-blocked::after \{ content:''; position:absolute; inset:0;([^}]*)\}/.exec(blocco);
  assert.ok(r, 'regola della barra STP');
  assert.match(r[1], /mask:var\(--conn-rj-full\)/, 'la barra è tagliata dalla sagoma piena del connettore: non esce');
  assert.match(r[1], /background:var\(--conn-rj-stp\)/);
  assert.doesNotMatch(r[1], /--stp-ink/, 'non il colore variabile di prima');
  // RJ-45: dal vertice (0,5 ; 0,5) a quello (15,5 ; 13) della sagoma piena 16 x 13,5; SFP: (0,5 ; 0,5) → (15,1 ; 10)
  const rj = dec('conn-rj-stp'), sfp = dec('conn-sfp-stp');
  assert.match(rj, /x1='\.5' y1='\.5' x2='15\.5' y2='13'/, 'angolo ad angolo dell\'RJ-45');
  assert.match(sfp, /x1='\.5' y1='\.5' x2='15\.1' y2='10'/, 'angolo ad angolo della gabbia SFP');
  for (const d of [rj, sfp]) {
    assert.match(d, /vector-effect='non-scaling-stroke'/, 'spessore in pixel di schermo: sottile a ogni scala');
    assert.ok(Number(/stroke-width='([\d.]+)'/.exec(d)[1]) <= 0.6, 'sottile (prima 1,4 px)');
  }
  assert.match(blocco, /\.sfp-slot\.sfp-slot\.stp-blocked::after \{[^}]*mask:var\(--conn-sfp-full\)/, 'sullo slot SFP la barra segue la gabbia');
});

test('le scatole non cambiano: il contenitore non altera larghezza e altezza delle porte', () => {
  const blocco = F04.slice(F04.indexOf('IL CONNETTORE'));
  for (const m of blocco.matchAll(/\n\s*(\.rack-port-unit \.port-led[^{]*)\{([^}]*)\}/g)) {
    assert.doesNotMatch(m[2], /(^|[;\s])(width|height)\s*:/, 'una regola del connettore scrive width/height: ' + m[1].trim().slice(0, 70));
  }
});

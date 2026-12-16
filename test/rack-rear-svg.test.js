'use strict';
// ============================================================
// RETRO DEL RACK NEL PDF — lib/rack-rear-svg.js (pura) e il capitolo «Vista rack» di server/pdf-report.js.
//
// Il PDF disegnava solo il frontale. Ora, per ogni rack con qualcosa da mostrare dietro, c'è una seconda pagina: ingressi (anche a modulo), console/USB/ventole,
// le schede di un telaio, le prese e la spina d'ingresso dei PDU e i cavi di alimentazione. Qui si prova la lib senza DOM e la pagina in più nel PDF.
// ============================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../lib/rack-rear-svg.js');
const PWR = require('../lib/power-connector.js');
const CONN = require('../lib/rear-connector.js');
const MODS = require('../lib/rear-modules.js');
const OUT = require('../lib/power-outlet.js');

const leggi = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const types = { switch: { isRack: true, sizeU: 1 }, server: { isRack: true, sizeU: 2 }, pdu: { isRack: true, sizeU: 1 }, patchpanel: { isRack: true, sizeU: 1 } };
const RID = 'r1';
const sulla = (deviceId, portName) => ({ connectionOvr: { deviceId, deviceName: deviceId.toUpperCase(), portName } });
const prese = (n, mappa) => Array.from({ length: n }, (_, i) => mappa[i] || {});

// Il rack di prova: uno switch con alimentatore a MODULO dietro, un server con una ventola DAVANTI e un ingresso davanti, un telaio a 3 slot, due PDU con la spina d'ingresso.
function rack() {
  const nodes = [
    { id: 'sw', type: 'switch', name: 'SW-1', rackId: RID, rackU: 22, sizeU: 1, powerInlets: [{ label: 'PSU 1', type: 'iec-60320-c14', module: true }, { label: 'PSU 2', type: 'iec-60320-c14', module: true }], rearItems: [{ kind: 'console', type: 'rj-45' }] },
    { id: 'core', type: 'switch', name: 'CORE', rackId: RID, rackU: 14, sizeU: 6, ports: 8,
      chassis: { axis: 'h', slots: [{ kind: 'supervisor', label: 'SUP', ports: 2, media: 'sfp' }, { kind: 'card', ports: 4, media: 'rj45' }, { kind: 'blank' }] },
      powerInlets: [{ label: 'PSU 1', type: 'iec-60320-c20', module: true }] },
    { id: 'srv', type: 'server', name: 'SRV-1', rackId: RID, rackU: 10, sizeU: 2,
      powerInlets: [{ label: 'PSU 1', type: 'iec-60320-c14' }, { label: 'FRONT PSU', type: 'nema-5-15p', face: 'front' }],
      rearItems: [{ kind: 'fan', type: 'fan-40', face: 'front' }, { kind: 'other', label: 'VGA' }] },
    { id: 'pa', type: 'pdu', name: 'PDU-A', rackId: RID, rackU: 2, sizeU: 1, pduOutletCount: 8, powerInlets: [{ type: 'iec-60320-c20', maxA: 16 }],
      powerOutlets: prese(8, { 0: sulla('sw', 'PSU 1'), 1: sulla('srv', 'PSU 1') }) },
    { id: 'pb', type: 'pdu', name: 'PDU-B', rackId: RID, rackU: 1, sizeU: 1, pduOutletCount: 8, powerInlets: [{ type: 'iec-60320-c20' }],
      powerOutlets: prese(8, { 0: sulla('sw', 'PSU 2') }) },
  ];
  return { nodes, racks: [{ id: RID, name: 'Rack <A>', sizeU: 24 }] };
}
const build = (state, extra) => R.buildRackRearSvg(Object.assign({ state, rackId: RID, types, lang: 'it', pdfMode: true }, extra || {}));
const count = (s, re) => (String(s).match(re) || []).length;

// ── Classi → attributi ──────────────────────────────────────

test('classi → attributi: nessuna classe `pc-` resta in nessuno dei disegni (il PDF non ha il CSS)', () => {
  const tutti = [];
  PWR.POWER_CONNECTOR_TYPES.forEach((t) => tutti.push(PWR.powerConnectorSvg(t)));
  tutti.push(PWR.powerConnectorSvg(''));
  CONN.REAR_CONNECTOR_TYPES.forEach((t) => tutti.push(CONN.rearConnectorSvg(t)));
  tutti.push(CONN.rearConnectorSvg('inventato'));
  MODS.REAR_MODULE_TYPES.forEach((t) => tutti.push(MODS.rearModuleSvg(t)));
  PWR.POWER_CONNECTOR_TYPES.forEach((t) => tutti.push(MODS.rearModuleSvg('psu-1u', t)));
  OUT.OUTLET_TYPES.forEach((t) => tutti.push(OUT.powerOutletSvg(t)));
  assert.ok(tutti.length > 60, 'la prova scorre davvero i disegni: ' + tutti.length);
  for (const svg of tutti) {
    const inline = R.inlineClasses(svg, 0.4);
    assert.doesNotMatch(inline, /class="pc-/, 'una classe pc- non convertita in ' + svg.slice(0, 60));
    assert.doesNotMatch(inline, /<svg|<\/svg>/, 'senza il suo <svg> esterno');
    assert.doesNotMatch(inline, /class=/, 'nemmeno altre classi');
  }
});

test('classi → attributi: i colori sono quelli di styles/04-floor-rack.css (`.pc-*`)', () => {
  const css = leggi('styles/04-floor-rack.css');
  const regola = (sel) => { const m = new RegExp('\\.' + sel.replace(/[.]/g, '\\.') + '\\s*\\{([^}]*)\\}').exec(css); assert.ok(m, 'manca ' + sel + ' nel CSS'); return m[1]; };
  const val = (body, prop) => { const m = new RegExp('(?:^|[;\\s])' + prop + ':\\s*([^;]+)').exec(body); return m ? m[1].trim() : null; };
  const P = R.CLASS_PAINT;
  for (const [cls, nome] of [['pc-body', 'pc-body'], ['pc-hole', 'pc-hole'], ['pc-fill', 'pc-fill'], ['pc-pin', 'pc-pin'], ['pc-hot', 'pc-hot'], ['pc-neg', 'pc-neg']]) {
    const body = regola(nome);
    assert.equal(P[cls].fill, val(body, 'fill'), cls + ': fill');
    if (P[cls].stroke && P[cls].stroke !== 'none') assert.equal(P[cls].stroke, val(body, 'stroke'), cls + ': stroke');
  }
  assert.equal(P['pc-pos'].stroke, val(regola('pc-pos'), 'stroke'), 'pc-pos: il contorno (il riempimento è una variabile CSS: il rosso del guasto)');
  assert.equal(P['pc-pos'].fill, '#f85149', 'pc-pos: --fault-color');
  assert.match(leggi('styles/01-tokens.css'), /--fault-color:\s*#f85149/i, '…ed è ancora quello');
  assert.equal(P['pc-slot'].stroke, val(regola('pc-slot'), 'stroke'), 'pc-slot');
  const blu = regola('pc-body.pc-ind-blue'), rosso = regola('pc-body.pc-ind-red');
  assert.equal(P['pc-ind-blue'].fill, val(blu, 'fill')); assert.equal(P['pc-ind-blue'].stroke, val(blu, 'stroke'));
  assert.equal(P['pc-ind-red'].fill, val(rosso, 'fill')); assert.equal(P['pc-ind-red'].stroke, val(rosso, 'stroke'));
  assert.match(css, /\.pc-unknown \.pc-body\s*\{\s*stroke-dasharray/, 'la sagoma «non indicato» è tratteggiata');
});

test('le interfacce (`.pc-port`) hanno i colori delle porte del frontale, a schermo e nel PDF; alimentazione e ventole no', () => {
  const css = leggi('styles/04-floor-rack.css');
  for (const [cls, v] of Object.entries(R.PORT_PAINT)) {
    const m = new RegExp('\\.pc-port \\.' + cls + '\\b[^{}]*\\{ fill:(#[0-9a-f]{6}); \\}').exec(css);
    assert.ok(m, 'manca .pc-port .' + cls);
    assert.equal(v.fill, m[1], cls);
  }
  for (const t of ['rj-45', 'sfp', 'qsfp-dd', 'de-9', 'usb-a']) {
    assert.match(CONN.rearConnectorSvg(t), /<g class="pc-port">/, t);
    const pdf = R.inlineClasses(CONN.rearConnectorSvg(t), 1);
    assert.match(pdf, /fill="#8b949e"/, t + ': cornice chiara'); assert.match(pdf, /fill="#2b2b2b"/, t + ': bocca scura');
  }
  // il gruppo resta anche dentro un modulo, e non dipinge il modulo
  const scheda = R.inlineClasses(MODS.rearModuleSvg('line-card'), 1);
  assert.match(scheda, /fill="#2b2b2b"/, 'le gabbie della scheda'); assert.match(scheda, /fill="#1c2128"/, 'il corpo della scheda resta scuro');
  for (const svg of [PWR.powerConnectorSvg('iec-60320-c14'), CONN.rearConnectorSvg('fan-40'), CONN.rearConnectorSvg('other')]) assert.doesNotMatch(svg, /pc-port/);
});

test('classi → attributi: il corpo, i fori, i contatti, le lame e la sagoma «non indicato» tratteggiata', () => {
  const body = R.paintAttrs('pc-body', 0.5);
  assert.match(body, /fill="#1c2128"/); assert.match(body, /stroke="#8b949e"/);
  assert.match(R.paintAttrs('pc-body pc-ind-blue', 0.5), /fill="#1f4f8f".*stroke="#6ea8f0"/, 'il blu della norma vince sul corpo');
  assert.match(R.paintAttrs('pc-body pc-ind-red', 0.5), /fill="#8f1f1f".*stroke="#f07a7a"/);
  assert.equal(R.paintAttrs('pc-hole', 1), ' fill="#0b0e12"');
  assert.equal(R.paintAttrs('pc-pin', 1), ' fill="#d0d7de"');
  assert.equal(R.paintAttrs('pc-fill', 1), ' fill="#1c2128" stroke="none"');
  assert.match(R.paintAttrs('pc-slot', 1), /fill="none".*stroke="#0b0e12".*stroke-linecap="round"/);
  assert.equal(R.paintAttrs('', 1), '', 'senza classi note niente');
  assert.doesNotMatch(R.paintAttrs('pc-body', 0.5), /dasharray/, 'un connettore noto non è tratteggiato');
  const neutra = R.inlineClasses(PWR.powerConnectorSvg(''), 0.5);
  assert.match(neutra, /stroke-dasharray/, 'la sagoma neutra è tratteggiata, come nell\'app');
  assert.doesNotMatch(R.inlineClasses(PWR.powerConnectorSvg('iec-60320-c14'), 0.5), /dasharray/);
  // dentro una cornice nota resta tratteggiato ciò che non si conosce (il gruppo `pc-unknown` di rear-modules)
  const nelModulo = R.inlineClasses(MODS.rearModuleSvg('psu-1u', 'schuko-inventato'), 0.5);
  assert.match(nelModulo, /stroke-dasharray/, 'l\'ingresso non indicato dentro un alimentatore è tratteggiato');
  // lo spessore del contorno segue la scala: ~0,55 px a ogni ingrandimento
  const sw = (k) => Number(/stroke-width="([\d.]+)"/.exec(R.paintAttrs('pc-body', k))[1]) * k;
  assert.ok(Math.abs(sw(0.4) - 0.55) < 0.02 && Math.abs(sw(1.2) - 0.55) < 0.02, 'contorno sottile a ogni scala');
});

// ── Gli elementi di una faccia ─────────────────────────────

test('elementi: un alimentatore a modulo dietro, la ventola e l\'ingresso del fronte NON sono sul retro (e viceversa)', () => {
  const { nodes } = rack();
  const box = { x: 56, y: 100, w: 312, h: 34 };
  const k = PWR.pixelsPerMm(18);
  const srv = nodes.find((n) => n.id === 'srv'), sw = nodes.find((n) => n.id === 'sw');
  const dietro = R.faceElements(srv, 'rear', box, { k, sizeU: 2 }), davanti = R.faceElements(srv, 'front', box, { k, sizeU: 2 });
  assert.equal(dietro.inletCount, 1, 'il retro ha l\'ingresso PSU 1');
  assert.equal(dietro.itemCount, 1, 'e l\'altra porta (VGA)');
  assert.equal(davanti.inletCount, 1, 'il fronte ha l\'ingresso «FRONT PSU»');
  assert.equal(davanti.itemCount, 1, 'e la ventola');
  assert.deepEqual(Object.keys(dietro.anchors), ['0'], 'l\'ancora del cavo ha l\'indice dell\'ingresso nell\'elenco scritto');
  assert.deepEqual(Object.keys(davanti.anchors), ['1'], 'il secondo dell\'elenco, anche se è il primo di questa faccia');
  assert.notEqual(dietro.svg, davanti.svg);
  // un ingresso a modulo: la cornice di 73,5 × 39 mm, e il cavo si attacca all'ingresso DENTRO (non al centro)
  const mod = R.faceElements(sw, 'rear', box, { k, sizeU: 1 });
  assert.equal(mod.inletCount, 2);
  const cornice = MODS.rearModuleMm('psu-1u'), anc = MODS.rearModuleInletAnchor('iec-60320-c14');
  assert.ok(mod.svg.includes('scale(' + (Math.round(k * 10000) / 10000) + ')'), 'a scala vera: pixel per mm = U / 44,45');
  const p = PWR.inletPos({ module: true }, 0);
  assert.ok(Math.abs(mod.anchors[0].x - (box.x + p.x * box.w - cornice.w * k / 2 + anc.x * cornice.w * k)) < 0.01, 'l\'ancora sta nell\'ingresso dentro il modulo');
  assert.ok(mod.anchors[0].x > box.x + p.x * box.w, 'a destra del centro del modulo (l\'ingresso sta a destra)');
  // una posizione scritta si rispetta
  const spostato = R.faceElements({ id: 'x', powerInlets: [{ type: 'iec-60320-c14', x: 0.3, y: 0.5 }] }, 'rear', box, { k });
  assert.ok(Math.abs(spostato.anchors[0].x - (box.x + 0.3 * box.w)) < 0.01 && Math.abs(spostato.anchors[0].y - (box.y + 0.5 * box.h)) < 0.01, 'x,y scritti = dove sta');
  // niente dichiarato = niente disegno
  assert.deepEqual(R.faceElements({ id: 'y' }, 'rear', box, { k }), { svg: '', anchors: {}, inletCount: 0, itemCount: 0 });
});

test('elementi: con gli slot dichiarati le schede non si ripetono come voci del retro, e la fascia in basso è quella dell\'app', () => {
  const core = { id: 'c', chassis: { slots: [{ kind: 'card', ports: 4 }] }, powerInlets: [{ type: 'iec-60320-c20' }], rearItems: [{ kind: 'module', type: 'line-card' }, { kind: 'fan', type: 'fan-80' }] };
  assert.deepEqual(R.rearChassisBand(core, 'rear'), { cardsPct: 62, y: 0.81 });
  assert.equal(R.rearChassisBand(core, 'front'), null, 'sul fronte le schede riempiono tutto se non c\'è niente dichiarato lì');
  assert.deepEqual(R.rearChassisBand({ id: 'd', chassis: { slots: [{ kind: 'card', ports: 4 }] } }, 'rear'), { cardsPct: 100, y: 0.5 });
  assert.equal(R.rearChassisBand({ id: 'e' }, 'rear'), null, 'senza telaio nessuna fascia');
  const box = { x: 0, y: 0, w: 312, h: 100 };
  const r = R.faceElements(core, 'rear', box, { k: 0.4, band: R.rearChassisBand(core, 'rear'), sizeU: 6 });
  assert.equal(r.itemCount, 1, 'la scheda di linea non si ripete (resta la ventola)');
  assert.ok(r.anchors[0].y > 70, 'l\'ingresso parte nella fascia in basso: ' + r.anchors[0].y);
});

// ── Il retro intero ────────────────────────────────────────

test('retro: stessa cornice del frontale, titolo col rack e «retro»/«rear», in lingua', () => {
  const st = rack();
  const it = build(st), en = build(st, { lang: 'en' });
  const geo = R.rackGeometry(24, true);
  assert.equal(geo.U, 18, '1U = 18 px nel PDF');
  assert.ok(it.svg.includes(`viewBox="0 0 ${geo.W} ${geo.H}" width="${geo.W}" height="${geo.H}"`), 'le stesse dimensioni del frontale');
  assert.ok(it.svg.includes('Rack &lt;A&gt; — retro'), 'titolo in italiano, con il nome scappato');
  assert.ok(en.svg.includes('Rack &lt;A&gt; — rear'), 'titolo in inglese');
  assert.ok(it.svg.includes('24U - 5 apparati') && en.svg.includes('24U - 5 devices'));
  // la cornice è quella che usa anche il frontale (una definizione sola): il corpo del retro comincia come il frontale
  const fronte = R.rackFrameSvg({ geo, title: 'Rack <A>', subtitle: '24U - 5 apparati', uNumberFromTop: false });
  const testa = fronte.slice(0, fronte.indexOf('<text x="42" y="24"'));
  assert.ok(it.svg.startsWith(testa), 'stesse defs, sfondo e cornice');
  const righe = (svg) => [...svg.matchAll(/text-anchor="end"[^>]*>(\d+)<\/text>/g)].map((m) => Number(m[1]));
  assert.deepEqual(righe(it.svg), Array.from({ length: 24 }, (_, i) => i + 1), 'le etichette delle U, dalla più bassa: 1…24');
  assert.match(it.svg, /<\/svg>$/);
  assert.doesNotMatch(it.svg, /class="pc-/, 'nessuna classe del CSS nel PDF');
  assert.doesNotMatch(it.svg, /<script|\son[a-z]+=|href=|<foreignObject|<image/i, 'solo forme');
  const invertito = build(Object.assign({}, st, { racks: [{ id: RID, name: 'T', sizeU: 24, uNumberFromTop: true }] }));
  assert.deepEqual(righe(invertito.svg), Array.from({ length: 24 }, (_, i) => 24 - i), 'con uNumberFromTop il numero 1 sta in alto, come sul frontale (la più bassa porta 24)');
});

test('retro: cavi = collegamenti sulle prese, un colore per PDU nell\'ordine in cui compaiono; il tratteggio è dell\'importato', () => {
  const st = rack();
  const r = build(st);
  // retro: sw PSU1→A, sw PSU2→B, srv PSU1→A  (l'ingresso del fronte non è un cavo del retro)
  assert.equal(r.cables, 3, 'un cavo per collegamento sul retro');
  const percorsi = count(r.svg, /<path d="M[^"]* C[^"]*" fill="none" stroke="#(?:f5a623|00d4ff|d946ef)"/g);
  assert.equal(percorsi, r.cables, 'un tracciato colorato per cavo');
  assert.equal(count(r.svg, /<path d="M[^"]*" fill="none" stroke="#f5a623"/g), 2, 'PDU-A: 2 cavi arancioni');
  assert.equal(count(r.svg, /<path d="M[^"]*" fill="none" stroke="#00d4ff"/g), 1, 'PDU-B: 1 cavo ciano');
  assert.equal(count(r.svg, /<path d="M[^"]*" fill="none" stroke="#d946ef"/g), 0, 'il terzo colore solo col terzo PDU');
  assert.ok(r.svg.includes('Cavi di alimentazione:') && r.svg.includes('>PDU-A<') && r.svg.includes('>PDU-B<'), 'la legenda dice chi è chi');
  assert.equal(count(r.svg, /stroke-dasharray="4 2"/g), 0, 'i collegamenti scritti a mano sono pieni');
  // un terzo PDU: magenta
  const st3 = rack();
  st3.nodes.push({ id: 'pc', type: 'pdu', name: 'PDU-C', rackId: RID, rackU: 4, sizeU: 1, pduOutletCount: 4, powerOutlets: prese(4, { 0: sulla('core', 'PSU 1') }) });
  assert.equal(count(build(st3).svg, /<path d="M[^"]*" fill="none" stroke="#d946ef"/g), 1, 'il terzo PDU è magenta');
  // un collegamento IMPORTATO (non manuale) è tratteggiato
  const imp = rack();
  imp.nodes.find((n) => n.id === 'pb').powerOutlets[0] = { connectedDeviceId: 'sw', connectedDeviceName: 'SW-1', connectedPortName: 'PSU 2' };
  assert.equal(count(build(imp).svg, /stroke-dasharray="4 2"/g), 1, 'importato = tratteggiato');
  // senza collegamenti: nessun cavo e nessuna legenda
  const nessuno = rack();
  nessuno.nodes.filter((n) => n.type === 'pdu').forEach((p) => { p.powerOutlets = prese(8, {}); });
  const z = build(nessuno);
  assert.equal(z.cables, 0); assert.doesNotMatch(z.svg, /Cavi di alimentazione/);
});

test('retro: la ventola e l\'ingresso dichiarati sul FRONTE stanno solo sul fronte; il cavo del fronte non è sul retro', () => {
  const st = rack();
  st.nodes.find((n) => n.id === 'pa').powerOutlets[2] = sulla('srv', 'FRONT PSU');
  const retro = build(st);
  assert.equal(retro.cables, 3, 'il cavo dell\'ingresso del fronte non si disegna dietro');
  const fronte = R.createFaceLayer(st, RID, 'front');
  const srv = st.nodes.find((n) => n.id === 'srv'), pa = st.nodes.find((n) => n.id === 'pa');
  const box = { x: 56, y: 150, w: 312, h: 34 };
  const k = PWR.pixelsPerMm(18);
  fronte.addDevice(srv, box, { k, sizeU: 2 });
  fronte.addPdu(pa, { x: 70, y: 400, w: 240, h: 15 }, { U: 18, k, sizeU: 1 });
  const c = fronte.cables({});
  assert.equal(c.count, 1, 'sul fronte un solo cavo: quello dell\'ingresso dichiarato davanti');
  assert.equal(c.feeds.length, 1);
  assert.equal(c.feeds[0].color, R.FEED_COLORS[0]);
  // l'altra faccia non vede i cavi di questa
  const dietro = R.createFaceLayer(st, RID, 'rear');
  dietro.addDevice(srv, box, { k, sizeU: 2 });
  dietro.addPdu(pa, { x: 70, y: 400, w: 240, h: 15 }, { U: 18, k, sizeU: 1 });
  assert.equal(dietro.cables({}).count, 1, 'sul retro, di questi due nodi, solo PSU 1');
});

test('retro: un telaio a 3 slot disegna le sue schede (numero, vani, viti, porte con il bordo argento per le ottiche)', () => {
  const core = rack().nodes.find((n) => n.id === 'core');
  const box = { x: 100, y: 100, w: 240, h: 60 };
  const svg = R.chassisCardsSvg(core, box, {});
  assert.equal(count(svg, /<rect [^>]*rx="1.5" fill="#1c2128"/g), 3, 'una cornice per slot');
  for (const n of ['1', '2', '3']) assert.ok(svg.includes('>' + n + '</text>'), 'numero dello slot ' + n);
  assert.equal(count(svg, /<circle [^>]*r="1.4"/g), 2, 'la lastra cieca ha due viti');
  assert.ok(count(svg, /<line /g) >= 3, 'il supervisor ha la grata d\'aria');
  assert.equal(count(svg, /stroke="#c9d1d9"/g), 2, 'le 2 porte SFP del supervisor hanno il bordo argento');
  assert.equal(count(svg, /fill="#6e7681" stroke="#334155"/g), 4, 'le 4 porte RJ-45 della scheda hanno quello di sempre');
  // una porta nascosta non si disegna
  assert.equal(count(R.chassisCardsSvg(core, box, { hidden: (pid) => pid === 'core-3' }), /fill="#6e7681" stroke="#334155"/g), 3, 'la porta 3 (nascosta) manca');
  assert.equal(R.chassisCardsSvg({ id: 'n' }, box, {}), '', 'senza telaio niente');
  // affiancate ('v'): due coppie per banco
  const v = R.chassisCardsSvg({ id: 'v', chassis: { axis: 'v', slots: [{ kind: 'card', ports: 8, media: 'rj45' }, { kind: 'card', ports: 4, media: 'sfp' }] } }, { x: 0, y: 0, w: 240, h: 90 }, {});
  assert.equal(count(v, /fill="#6e7681" stroke="#334155"/g), 8); assert.equal(count(v, /stroke="#c9d1d9"/g), 4);
  // dentro il retro intero
  const intero = build(rack());
  assert.ok(count(intero.svg, /rx="1.5" fill="#1c2128"/g) >= 3, 'il retro dell\'intero rack ha le schede');
});

test('retro: i PDU sono una barra di prese con la spina d\'ingresso a un capo; le prese sono quelle dichiarate', () => {
  const st = rack();
  const pa = st.nodes.find((n) => n.id === 'pa');
  const k = PWR.pixelsPerMm(18);
  const r = R.pduFaceSvg(pa, { x: 100, y: 200, w: 220, h: 16 }, { U: 18, k, sizeU: 1 });
  assert.equal(r.outlets.length, 8, 'tante prese quante dichiarate');
  assert.ok(r.outlets.every((o, i) => i === 0 || o.x > r.outlets[i - 1].x), 'in fila, da sinistra');
  assert.ok(r.outlets.every((o) => o.y > 200 && o.y < 216), 'dentro la barra');
  assert.ok(r.svg.includes('>8</text>') && r.svg.includes('>1</text>'), 'numerate');
  const cord = R.pduInputDrawing(pa, 1, 18, k);
  assert.ok(cord && cord.mm.w === PWR.powerConnectorMm('iec-60320-c20').w, 'la spina è quella dell\'ingresso dichiarato (C20)');
  assert.ok(cord.h <= 18 * 0.82 + 1e-9, 'ridotta se più alta della barra');
  const centroSpina = 100 + 220 - cord.w / 2;
  assert.ok(r.svg.includes('translate(' + (Math.round((centroSpina - cord.mm.w * k * cord.f / 2) * 100) / 100)), 'a destra della barra');
  // senza ingresso dichiarato niente spina, e la barra occupa tutto
  const senza = R.pduFaceSvg(Object.assign({}, pa, { powerInlets: [] }), { x: 100, y: 200, w: 220, h: 16 }, { U: 18, k, sizeU: 1 });
  assert.equal(R.pduInputDrawing(Object.assign({}, pa, { powerInlets: [] }), 1, 18, k), null);
  assert.ok(senza.outlets[7].x > r.outlets[7].x, 'senza spina le prese si allargano');
  // un PDU a 48 prese sta nella barra (4 file, senza i numeri)
  const grande = R.pduFaceSvg({ id: 'g', type: 'pdu', pduOutletCount: 48 }, { x: 0, y: 0, w: 220, h: 34 }, { U: 18, k, sizeU: 2 });
  assert.equal(grande.outlets.length, 48);
  assert.ok(grande.outlets.every((o) => o.y > 0 && o.y < 34 && o.x > 0 && o.x < 220));
  // il tipo di presa dichiarato si disegna dentro la cella (convertito)
  const tipo = R.pduFaceSvg({ id: 't', type: 'pdu', pduOutletCount: 2, powerOutlets: [{ type: 'iec-60320-c13' }, {}] }, { x: 0, y: 0, w: 120, h: 16 }, { U: 18, k, sizeU: 1 });
  assert.ok(tipo.svg.includes('<g transform=') && !/class="pc-/.test(tipo.svg), 'la forma della presa, senza classi');
  // un UPS senza prese scritte non è una barra (resta il frontale che aveva)
  assert.equal(R.rackHasRear({ nodes: [{ id: 'u', type: 'ups', rackId: RID }], racks: [] }, RID, Object.assign({ ups: { isRack: true } }, types)), false);
});

test('rackHasRear: solo se c\'è qualcosa da mostrare dietro', () => {
  const T = types;
  const nulla = { nodes: [{ id: 'a', type: 'switch', rackId: RID }, { id: 'p', type: 'patchpanel', rackId: RID }], racks: [] };
  assert.equal(R.rackHasRear(nulla, RID, T), false, 'un rack di soli frontali');
  const soloFronte = { nodes: [{ id: 'a', type: 'server', rackId: RID, powerInlets: [{ type: 'iec-60320-c14', face: 'front' }], rearItems: [{ kind: 'fan', type: 'fan-40', face: 'front' }] }], racks: [] };
  assert.equal(R.rackHasRear(soloFronte, RID, T), false, 'elementi solo sul fronte: la pagina del retro non serve');
  assert.equal(R.rackHasRear({ nodes: [{ id: 'a', type: 'server', rackId: RID, powerInlets: [{ type: 'iec-60320-c14' }] }], racks: [] }, RID, T), true, 'un ingresso dietro');
  assert.equal(R.rackHasRear({ nodes: [{ id: 'a', type: 'server', rackId: RID, rearItems: [{ kind: 'usb', type: 'usb-a' }] }], racks: [] }, RID, T), true, 'una porta dietro');
  assert.equal(R.rackHasRear({ nodes: [{ id: 'a', type: 'switch', rackId: RID, chassis: { slots: [{ kind: 'card', ports: 4 }] } }], racks: [] }, RID, T), true, 'un telaio');
  assert.equal(R.rackHasRear({ nodes: [{ id: 'p', type: 'pdu', rackId: RID }], racks: [] }, RID, T), true, 'un PDU');
  assert.equal(R.rackHasRear({ nodes: [{ id: 'a', type: 'server', rackId: 'altro', powerInlets: [{ type: 'iec-60320-c14' }] }], racks: [] }, RID, T), false, 'un altro rack non conta');
  assert.equal(R.rackHasRear({ nodes: [{ id: 'a', type: 'server', rackId: RID, powerInlets: [{ type: 'iec-60320-c14' }] }], racks: [] }, RID, {}), false, 'un apparato che non è da rack non conta');
  assert.equal(R.buildRackRearSvg({ state: { nodes: [], racks: [] }, rackId: 'nessuno', types }), null, 'un rack che non esiste');
});

test('retro: i nomi nell\'SVG sono scappati (un nome non apre un tag)', () => {
  const st = rack();
  st.nodes.find((n) => n.id === 'sw').name = '"><script>alert(1)</script>';
  const r = build(st);
  assert.doesNotMatch(r.svg, /<script/);
  assert.match(r.svg, /&lt;script&gt;|&quot;/);
});

// ── Cablaggio: le lib sono script di netmapper.html, prima di export.js ─────────

test('netmapper.html: le lib del retro si caricano PRIMA di export.js, nell\'ordine delle dipendenze', () => {
  const html = leggi('netmapper.html');
  const pos = (f) => html.indexOf(`<script src="/lib/${f}"></script>`);
  const exp = html.indexOf('<script src="/export.js"></script>');
  const ordine = ['snmp-target.js', 'power-connector.js', 'rear-connector.js', 'rear-modules.js', 'rear-items.js', 'pdu-layout.js', 'power-inlets.js', 'chassis.js', 'power-outlet.js', 'rack-rear-svg.js'];
  let prev = -1;
  for (const f of ordine) {
    assert.ok(pos(f) > prev, f + ' fuori posto o mancante');
    prev = pos(f);
  }
  assert.ok(prev < exp, 'tutte prima di export.js');
  assert.ok(pos('rear-modules.js') > pos('rear-connector.js') && pos('rear-modules.js') > pos('power-connector.js'), 'rear-modules vuole le due sagome');
  assert.ok(pos('power-inlets.js') > pos('pdu-layout.js'), 'power-inlets vuole pdu-layout');
  // export.js legge il retro dalla lib, non ne rifà i conti
  const ex = leggi('export.js');
  assert.match(ex, /RackRearSvg\.buildRackRearSvg\(/);
  assert.match(ex, /front\.rearSvg = rear/, 'la pagina del retro entra nella voce del rack');
  assert.match(ex, /RackRearSvg\.rackFrameSvg\(/, 'la cornice è quella condivisa');
});

// ── Il PDF: una pagina in più per il retro ────────────────────

let deps;
try { deps = require('../server/pdf-report.js')._loadPdfDeps(); } catch { /* pdfkit non installato: salto sotto */ }
const PR = require('../server/pdf-report.js');

async function pdfDi(rackSvgs, lang) {
  const doc = new deps.PDFDocument({ size: [595, 842], margins: { top: 0, bottom: 0, left: 0, right: 0 }, bufferPages: true, autoFirstPage: false });
  doc.font('Helvetica');
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const fine = new Promise((res) => doc.on('end', res));
  PR._addReportPages(doc, { rackSvgs }, 'Proj', '12/12/2026', deps.SVGtoPDF,
    { includeInventory: false, includeAsBuilt: false, includePorts: false, includeVlans: false, includeTopology: false, includeVms: false, includeRacks: true }, lang || 'it');
  const pagine = doc.bufferedPageRange().count;
  doc.end();
  await fine;
  return { pagine, byte: Buffer.concat(chunks).length };
}

test('PDF: il capitolo ha una pagina in PIÙ per il rack con `rearSvg`, e il titolo è tradotto', { skip: !deps }, async () => {
  const st = rack();
  const fronte = build(st).svg.replace(' — retro', '');
  const retro = build(st).svg;
  const senza = await pdfDi([{ rackId: RID, rackName: 'R', svg: fronte }]);
  const con = await pdfDi([{ rackId: RID, rackName: 'R', svg: fronte, rearSvg: retro }]);
  assert.equal(senza.pagine, 1, 'senza retro: la sola pagina del fronte, com\'era');
  assert.equal(con.pagine, 2, 'con il retro: una pagina in più');
  assert.ok(con.byte > senza.byte, 'il PDF è più lungo: ' + con.byte + ' > ' + senza.byte);
  // due rack, uno solo col retro
  const due = await pdfDi([{ rackId: 'a', rackName: 'A', svg: fronte, rearSvg: retro }, { rackId: 'b', rackName: 'B', svg: fronte }]);
  assert.equal(due.pagine, 3);
  // un `rearSvg` che non è una stringa (o è vuota) non fa una pagina e non fa cadere il generatore
  for (const storto of [42, {}, ['x'], null, true, '', '   ']) {
    const r = await pdfDi([{ rackId: RID, rackName: 'R', svg: fronte, rearSvg: storto }]);
    assert.equal(r.pagine, 1, 'rearSvg = ' + JSON.stringify(storto));
  }
  // i titoli, in tutte e due le lingue
  assert.equal(PR._rt('it', 'title.racksRear'), 'Vista rack — retro');
  assert.equal(PR._rt('en', 'title.racksRear'), 'Rack view — rear');
  assert.notEqual(PR._rt('en', 'title.racksRear'), PR._rt('en', 'title.racks'));
});

test('PDF: il retro si disegna davvero (la pagina ha il suo contenuto) e svg-to-pdfkit non protesta di niente', { skip: !deps }, () => {
  const retro = build(rack()).svg;
  const doc = new deps.PDFDocument({ size: [595, 842] });
  const avvisi = [];
  deps.SVGtoPDF(doc, retro, 10, 10, { assumePt: true, warningCallback: (m) => avvisi.push(String(m)), fontCallback: (_f, b) => (b ? 'Helvetica-Bold' : 'Helvetica') });
  doc.end();
  assert.deepEqual(avvisi, [], 'nessuna forma o attributo non supportato');
});

test('rotta: `rearSvg` non è validata a parte — la guardia sta nel generatore, come per `svg`', () => {
  const route = leggi('server/routes/export.js');
  assert.match(route, /'rackSvgs'/, 'rackSvgs è fra le liste controllate (deve essere un array)');
  const gen = leggi('server/pdf-report.js');
  assert.match(gen, /typeof rack\.rearSvg === 'string' && rack\.rearSvg\.trim\(\)/, 'una stringa non vuota, come `svg`');
});

'use strict';
// ============================================================
// RETRO DEL RACK — i disegni dei connettori e la posizione degli ingressi (lib/power-connector.js), quale ingresso riceve quale
// cavo (powerCables in lib/power-inlets.js) e il cablaggio dei gesti nel frontend. Il disegno vero e i gesti si provano nel
// browser (test/e2e/critical-flows.test.js).
// ============================================================
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../lib/power-connector.js');
const P = require('../lib/power-inlets.js');
const I18N = require('../lib/i18n.js')._i18nDict;

const leggi = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const pdu = (id, rackId, outlets) => ({ id, type: 'pdu', name: id.toUpperCase(), rackId, powerOutlets: outlets });
const sul = (deviceId, portName, extra) => ({ connectionOvr: Object.assign({ deviceId, deviceName: deviceId.toUpperCase() }, portName ? { portName } : {}), ...(extra || {}) });

test('disegni: ogni connettore del vocabolario ne ha uno suo; fuori elenco = sagoma neutra; nessuna parte attiva', () => {
  assert.deepEqual([...C.POWER_CONNECTOR_TYPES].sort(), [...P.POWER_INLET_TYPES].sort(), 'un tipo nuovo nel vocabolario vuole il suo disegno');
  const visti = new Set();
  for (const ty of P.POWER_INLET_TYPES) {
    const svg = C.powerConnectorSvg(ty);
    assert.match(svg, /^<svg class="pc-svg pc-[a-z0-9-]+" viewBox="0 0 [\d.]+ [\d.]+"/, ty);
    assert.ok(svg.endsWith('</svg>'), ty);
    assert.doesNotMatch(svg, /<script|\son[a-z]+=|href=|<foreignObject|<image/i, ty + ': un disegno e\' solo forme');
    assert.ok(!visti.has(svg), ty + ' ha lo stesso disegno di un altro');
    visti.add(svg);
    assert.doesNotMatch(svg, /pc-unknown/, ty + ' non e\' la sagoma neutra');
  }
  for (const nome of ['', 'schuko-inventato', undefined, null, '__proto__', 'constructor']) {
    assert.match(C.powerConnectorSvg(nome), /pc-unknown/, String(nome) + ': non si indovina il connettore');
  }
});

test('scala: ogni disegno e\' in MILLIMETRI, con la misura vera, e a pixel segue la scala del rack', () => {
  const mm = (ty) => C.powerConnectorMm(ty);
  for (const ty of C.POWER_CONNECTOR_TYPES.concat([''])) {
    const { w, h } = mm(ty);
    assert.ok(C.powerConnectorSvg(ty).includes('viewBox="0 0 ' + w + ' ' + h + '"'), ty + ': il viewBox e\' la misura reale');
    assert.ok(w >= 8 && w <= 60 && h >= 8 && h <= 60, ty + ': un connettore di rete elettrica sta fra 8 e 60 mm (le IEC 60309 industriali arrivano a ~58): ' + w + ' x ' + h);
  }
  const near = (v, lo, hi, msg) => assert.ok(v >= lo && v <= hi, msg + ': ' + v);
  near(mm('iec-60320-c14').w, 27, 29.5, 'C14 largo'); near(mm('iec-60320-c14').h, 19, 20.5, 'C14 alto');
  near(mm('iec-60320-c20').w, 31.5, 33.5, 'C20 largo'); near(mm('iec-60320-c20').h, 23.5, 25.5, 'C20 alto');
  near(mm('iec-60320-c6').w, 27, 28, 'C6 largo'); near(mm('iec-60320-c6').h, 19.5, 20.5, 'C6 alto');
  near(mm('iec-60320-c8').w, 19, 21, 'C8 largo'); near(mm('iec-60320-c8').h, 10.5, 11.5, 'C8 alto');
  assert.deepEqual(mm('iec-60320-c16'), mm('iec-60320-c14'), 'C16 ha l\'ingombro del C14 (cambia la tacca)');
  assert.deepEqual(mm('iec-60320-c22'), mm('iec-60320-c20'));
  const area = (ty) => mm(ty).w * mm(ty).h;
  assert.ok(area('iec-60320-c20') > area('iec-60320-c14') && area('iec-60320-c14') > area('iec-60320-c8'), 'C20 > C14 > C8');
  assert.deepEqual(mm('schuko-inventato'), mm(''), 'fuori elenco: la misura della sagoma neutra');
  assert.equal(C.RACK_UNIT_MM, 44.45);
  assert.ok(Math.abs(C.pixelsPerMm(29) - 29 / 44.45) < 1e-9, '1U = 29 px: ~0,65 px/mm');
  for (const male of [0, -5, NaN, null, undefined, '29']) assert.equal(C.pixelsPerMm(male), 0, String(male));
  // Un C14 in un 1U (29 px): meno di meta' dell'altezza della U, come nella realta' (20 mm su 44,45).
  assert.ok(mm('iec-60320-c14').h * C.pixelsPerMm(29) < 29 / 2);
  const vista = leggi('src/app-rear-view.js');
  assert.match(vista, /pixelsPerMm\(ruPx\)/, 'il disegno usa la scala del rack');
  assert.match(vista, /--pc-w:/, 'e porta anche la larghezza: niente rapporto d\'aspetto inventato');
});

test('posizione: dentro i limiti, a tre decimali; senza una posizione scritta, da destra a mezz\'altezza', () => {
  assert.deepEqual(C.clampInletPos(0.5, 0.5), { x: 0.5, y: 0.5 });
  assert.deepEqual(C.clampInletPos(-3, 9), { x: C.INLET_X_RANGE[0], y: C.INLET_Y_RANGE[1] }, 'fuori dalla scatola = riportato dentro');
  assert.deepEqual(C.clampInletPos(0.123456, 0.654321), { x: 0.123, y: 0.654 });
  for (const male of [[null, 0.5], [0.5, undefined], ['0.5', 0.5], [NaN, 0.5], [0.5, Infinity]]) assert.equal(C.clampInletPos(...male), null, JSON.stringify(male));
  const d = [0, 1, 2, 3].map((i) => C.defaultInletPos(i));
  assert.ok(d.every((p) => p.y === 0.5), 'a mezz\'altezza');
  assert.ok(d[0].x > d[1].x && d[1].x > d[2].x && d[2].x > d[3].x, 'da destra, uno accanto all\'altro');
  assert.ok(d.every((p) => p.x >= C.INLET_X_RANGE[0] && p.x <= C.INLET_X_RANGE[1]), 'anche il quarto sta dentro');
  assert.deepEqual(C.defaultInletPos(-1), C.defaultInletPos(0), 'un indice strano non rompe');
  assert.deepEqual(C.inletPos({ x: 0.3, y: 0.4 }, 5), { x: 0.3, y: 0.4 }, 'quella scritta vince');
  assert.deepEqual(C.inletPos({ x: 0.3 }, 1), C.defaultInletPos(1), 'una posizione a meta\' non conta');
  assert.deepEqual(C.inletPos(null, 0), C.defaultInletPos(0));
});

test('ingressi: la posizione c\'e\' solo se scritta intera, e si riporta nei limiti', () => {
  const r = P.normalizeInlets({ powerInlets: [
    { label: 'A', x: 0.25, y: 0.5 }, { label: 'B', x: 0.25 }, { label: 'C' }, { label: 'D', x: -4, y: 7 }, { label: 'E', x: 'a', y: 'b' },
  ] });
  assert.deepEqual([r[0].x, r[0].y], [0.25, 0.5]);
  assert.equal('x' in r[1] || 'y' in r[1], false, 'solo x: niente');
  assert.equal('x' in r[2], false, 'mai spostato: il campo non c\'e\'');
  assert.deepEqual([r[3].x, r[3].y], [C.INLET_X_RANGE[0], C.INLET_Y_RANGE[1]]);
  assert.equal('x' in r[4], false);
});

test('cavi del retro: il nome sulla presa sceglie l\'ingresso, le prese senza nome prendono i liberi, e il PDU deve stare nel rack', () => {
  const srv = { id: 'srv1', type: 'server', name: 'SRV-01', rackId: 'r1', powerInlets: [{ label: 'PSU 1' }, { label: 'PSU 2' }, { label: 'PSU 3' }] };
  const state = { nodes: [
    srv,
    pdu('pduA', 'r1', [{}, sul('srv1', 'psu 2'), sul('srv1'), sul('srv1', 'inventato')]),
    pdu('pduB', 'r2', [sul('srv1', 'PSU 1')]),
    { id: 'altro', type: 'server', name: 'ALTRO', rackId: 'r1' },
    { id: 'fuori', type: 'server', name: 'FUORI', rackId: 'r9', powerInlets: [{ label: 'X' }] },
  ] };
  const rows = P.powerCables(state, 'r1');
  const per = (o) => rows.find((r) => r.pduId === o.pdu && r.outlet === o.outlet);
  assert.equal(per({ pdu: 'pduA', outlet: 1 }).inletIndex, 1, '«psu 2» (minuscolo) e\' l\'ingresso PSU 2');
  assert.equal(per({ pdu: 'pduB', outlet: 0 }).inletIndex, 0, 'per nome anche da un altro rack: l\'ingresso PSU 1');
  assert.equal(per({ pdu: 'pduB', outlet: 0 }).sameRack, false, 'ma quel PDU sta in un altro rack: non si disegna');
  assert.equal(per({ pdu: 'pduA', outlet: 2 }).inletIndex, 2, 'senza nome: il primo ingresso rimasto libero');
  assert.equal(per({ pdu: 'pduA', outlet: 3 }).inletIndex, -1, 'un nome che nessun ingresso porta, e gli ingressi sono finiti: niente su cui appoggiarsi');
  assert.equal(rows.every((r) => r.nodeId === 'srv1'), true, 'un apparato senza ingressi dichiarati, o di un altro rack, non ha cavi');
  assert.equal(per({ pdu: 'pduA', outlet: 1 }).manual, true);
  assert.deepEqual(P.powerCables(state, 'r2'), [], 'il rack 2 non ha apparati con ingressi');
  assert.deepEqual(P.powerCables(null, 'r1'), []);
});

test('cavi del retro: due prese senza nome non si contendono lo stesso ingresso, e un collegamento importato non e\' «a mano»', () => {
  const srv = { id: 'srv1', type: 'server', name: 'SRV-01', rackId: 'r1', powerInlets: [{ label: 'A' }, { label: 'B' }] };
  const state = { nodes: [srv, pdu('p1', 'r1', [sul('srv1'), sul('srv1'), { connectedTo: { deviceName: 'srv-01', portName: 'B' } }])] };
  const rows = P.powerCables(state, 'r1');
  assert.equal(rows.length, 3);
  const byOutlet = Object.fromEntries(rows.map((r) => [r.outlet, r]));
  assert.equal(byOutlet[2].inletIndex, 1, 'quella importata dice «B»: vince per nome');
  assert.equal(byOutlet[2].manual, false);
  assert.deepEqual([byOutlet[0].inletIndex, byOutlet[1].inletIndex].sort(), [-1, 0], 'le altre due: l\'unico ingresso rimasto, e poi niente');
});

test('il retro e\' cablato: azione, disegno, gesti, cavo sulla presa, parole', () => {
  const html = leggi('netmapper.html');
  assert.match(html, /data-act="rack-face" data-face="front"/);
  assert.match(html, /data-act="rack-face" data-face="rear"/);
  assert.match(leggi('src/app-search-zoom-rack.js'), /'rack-face':\s*\(el\) => setRackFace\(el\.dataset\.face\)/);
  const pointer = leggi('src/app-pointer.js');
  for (const f of ['rearPointerDown(e)', 'rearPointerMove(e)', 'rearPointerUp(e)']) assert.ok(pointer.includes(f), 'app-pointer.js non chiama ' + f);
  assert.match(pointer, /export function _cancelLink\(\)\{\s*cancelPowerLink\(\)/, 'Esc e ogni annullamento chiudono anche il cavo di alimentazione');
  assert.match(leggi('src/app.js'), /if\(rackFace\(\)==='rear'\)\{\s*drawPowerCables\(/, 'sul retro i cavi sono quelli di alimentazione');
  assert.match(leggi('src/app-render-core.js'), /else if\(_rear\)\{[\s\S]{0,200}rearInletsHtml\(/, 'il disegno del rack ha il ramo del retro');
  const ptr = leggi('src/app-rear-pointer.js');
  assert.ok(ptr.includes('isReadOnly()'), 'un visualizzatore non sposta e non collega');
  assert.match(ptr, /connectPowerInlet\(/, 'il cavo si scrive con la funzione che scrive SULLA PRESA');
  assert.doesNotMatch(ptr, /state\.links/, 'nessun cavo di rete nuovo: il cavo di alimentazione non entra in `links`');
  assert.match(leggi('src/app-properties-node-devices.js'), /export function connectPowerInlet\(/);
  assert.match(leggi('src/app-properties-node-devices.js'), /export function removePowerCable\(/, 'togliere il cavo dal retro scrive sulla presa, come collegarlo');
  assert.match(ptr, /addEventListener\('keydown'[\s\S]{0,400}stopImmediatePropagation\(\)[\s\S]{0,200}\}, true\)/, 'Canc sul cavo si prende in cattura, prima del gestore che toglie i nodi');
  assert.match(leggi('src/app.js'), /if \(store\._rearCable\) \{ store\._rearCable = null;/, 'Esc toglie la scelta del cavo');
  assert.match(leggi('src/app-search-zoom-rack.js'), /store\._rearCable = null;[\s\S]{0,300}store\.selType === 'link'/, 'cambiando faccia cade la scelta di un cavo di rete');
  for (const k of ['rack.face.front', 'rack.face.rear', 'rack.face.frontTip', 'rack.face.rearTip', 'pwi.rear.taken', 'pwi.rear.cableTip', 'pwi.rear.cableRemoved', 'pwi.rear.cableBack', 'pwi.rear.cableImported']) {
    assert.ok(I18N.it[k] && I18N.en[k], k + ' manca in una lingua');
  }
});

test('rimandi: un cavo il cui altro capo e\' in un altro rack si riconosce da entrambi i capi', () => {
  const srv = { id: 'srv1', type: 'server', name: 'SRV-01', rackId: 'r1', powerInlets: [{ label: 'PSU 1' }, { label: 'PSU 2' }] };
  const nb = { id: 'nb-dev-9', type: 'server', name: 'Lab', rackId: 'r1', source: { deviceId: 9 } };
  const stesso = { id: 'srv3', type: 'server', name: 'SRV-03', rackId: 'r2' };
  const state = { nodes: [
    srv, nb, stesso, { id: 'senza', type: 'server', name: 'SENZA' },
    pdu('pduA', 'r2', [sul('srv1', 'PSU 1'), sul('srv1', 'PSU 2'), { connectedTo: { deviceId: 9, deviceName: 'altro-nome', portName: 'A' } }, sul('srv3'), sul('senza'), sul('pduA'), {}, sul('inesistente')]),
  ] };
  const dal_server = P.powerCables(state, 'r1').filter((r) => r.nodeId === 'srv1');
  assert.deepEqual(dal_server.map((r) => [r.inletIndex, r.holderRack, r.sameRack]), [[0, 'r2', false], [1, 'r2', false]], 'il PDU e\' nell\'altro rack: l\'ingresso lo sa');
  const via = P.outletsAway(state, 'r2');
  assert.deepEqual(via.map((r) => [r.outlet, r.nodeId, r.nodeRack, r.portName]), [[0, 'srv1', 'r1', 'PSU 1'], [1, 'srv1', 'r1', 'PSU 2'], [2, 'nb-dev-9', 'r1', 'A']], 'per id, per id NetBox; chi sta nello stesso rack, chi non ha rack, il PDU stesso e chi non esiste: no');
  assert.equal(via[0].nodeName, 'SRV-01');
  assert.deepEqual(P.outletsAway(state, 'r1'), [], 'nel rack 1 non ci sono PDU');
  assert.deepEqual(P.outletsAway(null, 'r2'), []);
  const nome = { nodes: [srv, pdu('pduB', 'r2', [sul('x', 'p', {}), { connectionOvr: { deviceName: 'srv-01' } }])] };
  assert.deepEqual(P.outletsAway(nome, 'r2').map((r) => r.nodeId), ['srv1'], 'per nome, senza badare alle maiuscole');
});

test('la coppia e\' cablata: import, progetti riaperti, planimetria, selettore, interruttore, menu', () => {
  assert.match(leggi('lib/dcim-map.js'), /mk\('nb-rack-' \+ r\.id \+ '-rear', name \+ ' · retro', rackIdMap\[r\.id\]\)/, 'l\'import lega il dietro al suo davanti');
  assert.match(leggi('src/app.js'), /applyLegacyImportedPairs\(s\.racks\);/, 'un progetto importato prima ritrova la sua coppia');
  const rc = leggi('src/app-render-core.js');
  assert.equal((rc.match(/frontOf\(store\.state\.racks, rack\.id\) !== rack\.id\) return;/g) || []).length, 2, 'il dietro non ha un segnaposto: ne\' nel disegno intero, ne\' in quello della planimetria');
  const zoom = leggi('src/app-search-zoom-rack.js');
  assert.match(zoom, /listed\(store\.state\.racks\)\.forEach/, 'il selettore elenca la coppia una volta');
  for (const a of ["'rack-side'", "'rack-add-pair'", "'rack-add-rear'", "'rack-unlink-rear'"]) assert.ok(zoom.includes(a + ':'), a + ' non e\' registrata');
  const html = leggi('netmapper.html');
  for (const k of ['id="rack-side-toggle"', 'data-side="front"', 'data-side="rear"', 'id="btn-rack-add-rear"', 'id="btn-rack-unlink-rear"', 'data-act="rack-add-pair"']) assert.ok(html.includes(k), 'manca ' + k);
  // F | R (i due STRATI) sta nella TESTATA del rack; la faccia (Interfacce | Alimentazione) in una barra nello spazio bianco, subito sotto la testata, IN FLUSSO
  const iHead = html.indexOf('<div class="rack-header rack-header-floating">'), iSide = html.indexOf('id="rack-side-toggle"'), iFace = html.indexOf('id="rack-face-toggle"');
  const iBar = html.indexOf('<div class="rack-face-bar">'), iSvg = html.indexOf('<svg id="rack-cable-overlay">');
  const fineHead = html.indexOf('\n                </div>\n', iHead);   // la testata si chiude al suo rientro (16 spazi)
  assert.ok(iHead > 0 && iSide > iHead && iSide < fineHead, 'F | R sta nella testata');
  assert.ok(iBar > fineHead && iFace > iBar && iFace < iSvg, 'la faccia sta in una barra DOPO la testata e prima del resto del viewport');
  assert.equal(html.slice(iHead, fineHead).includes('id="rack-face-toggle"'), false, 'e non piu\' nella testata');
  const css = leggi('styles/04-floor-rack.css');
  assert.match(css, /\.rack-face-bar \{ position:relative; z-index:19; align-self:flex-start; margin:-9px 0 15px -18px; \}/, 'la barra e\' in flusso (il rack parte sotto), a sinistra');
  assert.equal(css.includes('rack-side-float'), false, 'non resta niente del chip fluttuante');
  for (const k of ['rack.face.front', 'rack.face.rear', 'rack.face.frontTip', 'rack.face.rearTip']) assert.ok(I18N.it[k] && I18N.en[k], k + ' manca in una lingua');
  assert.deepEqual([I18N.it['rack.face.front'], I18N.it['rack.face.rear'], I18N.en['rack.face.front'], I18N.en['rack.face.rear']], ['Interfacce', 'Alimentazione', 'Interfaces', 'Power'], 'i due tasti della faccia si chiamano Interfacce | Alimentazione');
  // DUE ICONE, non due parole: il nome sta nell'etichetta (aria) e nel suggerimento, e una lingua cambiata NON cancella l'icona (niente `data-i18n` sul testo del tasto)
  assert.match(html, /data-face="front"[^>]*data-i18n-aria="rack\.face\.front" aria-label="Interfacce"[^>]*><i class="fas fa-ethernet" aria-hidden="true"><\/i><\/button>/, 'Interfacce = l\'icona della porta di rete');
  assert.match(html, /data-face="rear"[^>]*data-i18n-aria="rack\.face\.rear" aria-label="Alimentazione"[^>]*><i class="fas fa-bolt" aria-hidden="true"><\/i><\/button>/, 'Alimentazione = il fulmine');
  assert.equal(/data-face="(front|rear)"[^>]*data-i18n=/.test(html), false, 'nessun data-i18n sui due tasti: riscriverebbe il testo e porterebbe via l\'icona');
  assert.match(css, /\.rack-face-bar \.rack-face-toggle \{ background:color-mix\(in srgb, var\(--surface-2\) \d+%, transparent\); -webkit-backdrop-filter:blur\(3px\); backdrop-filter:blur\(3px\);/, 'il fondo e\' un VELO (si vede il rack che passa sotto)');
  assert.match(leggi('src/app-pointer.js'), /rearPointerDown\(e\)/);
  for (const k of ['rack.side.tipFront', 'rack.side.tipRear', 'rack.side.renamePrompt', 'rack.newPair', 'rack.newPairTip', 'rack.addRear', 'rack.addRearTip', 'rack.unlinkRear', 'rack.unlinkRearTip', 'msg.rack.confirmDeletePair', 'pwi.rear.away']) {
    assert.ok(I18N.it[k] && I18N.en[k], k + ' manca in una lingua');
  }
});

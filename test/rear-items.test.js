'use strict';
// Gli elementi del retro dichiarati dalla persona (console, USB, ventole): lib/rear-items.js, e come si agganciano al resto
// (schema del progetto, azioni della scheda, parole in due lingue, disegno del retro, trascinamento).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const R = require('../lib/rear-items.js');
const C = require('../lib/rear-connector.js');
const MOD = require('../lib/rear-modules.js');
const PC = require('../lib/power-connector.js');
const P = require('../lib/power-inlets.js');
const { classifyField } = require('../lib/project-schema.js');
const I18N = require('../lib/i18n.js')._i18nDict;

const leggi = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('porta vera: solo sulle porte di rete, chiave ben formata, e una porta sta su un elemento solo', () => {
  const node = { rearItems: [{ kind: 'net', type: 'rj-45', port: '1' }, { kind: 'net', type: 'sfp', port: 'mgmt1' }, { kind: 'net', port: '1' }, { kind: 'usb', port: '2' }, { kind: 'net', port: 'ciao' }, { kind: 'net', port: 0 }, { kind: 'net', port: 3 }] };
  assert.deepEqual(R.normalizeRearItems(node).map((i) => i.port), ['1', 'mgmt1', '1', undefined, undefined, undefined, '3']);
  assert.deepEqual([...R.rearPortOwners(node)], [['1', 0], ['mgmt1', 1], ['3', 6]], 'la porta 1 resta al primo');
  assert.deepEqual(R.rearPortKeys(3, 2), ['1', '2', '3', 'mgmt1', 'mgmt2']);
  assert.deepEqual(R.rearPortKeys(0, 0), []);
  assert.deepEqual(R.rearPortKeys('4', -1), []);
});

test('le voci si puliscono: famiglia ignota scartata, tipo fuori elenco = non indicato, nome corto, tetto', () => {
  assert.deepEqual(R.normalizeRearItems(null), []);
  assert.deepEqual(R.normalizeRearItems({ rearItems: 'x' }), []);
  const r = R.normalizeRearItems({ rearItems: [
    { kind: 'console', type: 'rj-45', label: '  Console  ' },
    { kind: 'fan', type: 'fan-40' },
    { kind: 'sfp', type: 'sfp' },                       // famiglia che qui non esiste (le porte di rete sono un altro passo)
    { kind: 'console', type: 'usb-d' },                  // fuori elenco
    { kind: 'fan', type: 'rj-45' },                      // un tipo di un'altra famiglia non vale
    null, 7, { kind: 'usb', type: 'usb-c', label: 'x'.repeat(60) },
    { kind: 'console', type: 'usb-c' },                  // USB è una famiglia a parte: per la console non è un tipo
  ] });
  assert.deepEqual(r.map((i) => [i.kind, i.type]), [['console', 'rj-45'], ['fan', 'fan-40'], ['console', ''], ['fan', ''], ['usb', 'usb-c'], ['console', '']]);
  assert.equal(r[0].label, 'Console');
  assert.equal(r[4].label.length, 24);
  assert.deepEqual(R.rearItemsSummary(r), { console: 3, usb: 1, net: 0, fan: 2, module: 0, other: 0, total: 6 }, 'console, USB e ventole si contano a parte');
  assert.ok(R.normalizeRearItems({ rearItems: Array.from({ length: 40 }, () => ({ kind: 'fan', type: 'fan-40' })) }).length <= R.MAX_REAR_ITEMS);
});

test('la posizione c\'è solo se è stata scritta, ed è tenuta nei limiti', () => {
  const [a, b, c] = R.normalizeRearItems({ rearItems: [{ kind: 'fan', type: 'fan-40' }, { kind: 'fan', type: 'fan-40', x: 0.5, y: 0.5 }, { kind: 'fan', type: 'fan-40', x: 9, y: -3 }] });
  assert.equal('x' in a, false, 'senza posizione scritta, niente campo');
  assert.deepEqual([b.x, b.y], [0.5, 0.5]);
  assert.ok(c.x <= 0.94 && c.y >= 0.22, 'fuori misura si riporta dentro');
  assert.equal(R.normalizeRearItems({ rearItems: [{ kind: 'fan', type: 'fan-40', x: 'a', y: 0.5 }] })[0].x, undefined, 'un valore che non è un numero non è una posizione');
});

test('ogni voce porta il SUO posto nella lista scritta: una scartata non fa scorrere le altre', () => {
  const raw = { rearItems: [{ kind: 'zz' }, { kind: 'fan', type: 'fan-40' }, null, { kind: 'console', type: 'de-9' }, 5, { kind: 'fan', type: 'fan-60' }] };
  const ix = R.rearItemsIndexed(raw);
  assert.deepEqual(ix.map((r) => [r.index, r.item.kind, r.item.type]), [[1, 'fan', 'fan-40'], [3, 'console', 'de-9'], [5, 'fan', 'fan-60']]);
  assert.deepEqual(R.normalizeRearItems(raw), ix.map((r) => r.item), 'la lista pulita è la stessa, senza gli indici');
  // e chi disegna scrive l'indice della lista SCRITTA nel segnaposto (non la posizione nella lista pulita)
  assert.ok(leggi('src/app-rear-view.js').includes("n.id + ':' + r.index"), 'il retro usa l\'indice scritto');
});

test('il riepilogo conta per famiglia', () => {
  assert.deepEqual(R.rearItemsSummary(R.normalizeRearItems({ rearItems: [{ kind: 'fan', type: 'fan-40' }, { kind: 'console', type: 'de-9' }, { kind: 'fan', type: '' }] })), { console: 1, usb: 0, net: 0, fan: 2, module: 0, other: 0, total: 3 });
  assert.deepEqual(R.rearItemsSummary(null), { console: 0, usb: 0, net: 0, fan: 0, module: 0, other: 0, total: 0 });
});

test('la disposizione di partenza non sovrappone nulla (nemmeno la targhetta del nome): quattro ventole da 40 mm, una console e due alimentatori', () => {
  const items = R.normalizeRearItems({ rearItems: [{ kind: 'console', type: 'rj-45' }, ...Array.from({ length: 4 }, () => ({ kind: 'fan', type: 'fan-40' }))] });
  const ins = P.normalizeInlets({ powerInlets: [{ type: 'iec-60320-c14' }, { type: 'iec-60320-c14' }] });
  const pos = R.rearItemPositions(items, ins, 1);
  assert.equal(pos.length, items.length);
  const W = R.REAR_BOX_W_MM;
  const boxes = items.map((it, i) => { const m = R.rearItemMm(it); return [pos[i].x * W - m.w / 2, pos[i].x * W + m.w / 2]; });
  ins.forEach((inlet, i) => { const c = require('../lib/power-connector.js'), p = c.inletPos(inlet, i), m = c.powerConnectorMm(inlet.type); boxes.push([p.x * W - m.w / 2, p.x * W + m.w / 2]); });
  boxes.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < boxes.length; i++) assert.ok(boxes[i][0] >= boxes[i - 1][1] - 0.01, 'si sovrappongono: ' + JSON.stringify(boxes[i - 1]) + ' e ' + JSON.stringify(boxes[i]));
  for (const p of pos) assert.ok(p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1);
  assert.ok(Math.min(...items.map((it, i) => pos[i].x * W - R.rearItemMm(it).w / 2)) >= 100 - 0.01, 'la zona della targhetta (a sinistra, ~100 mm) resta libera');
  // la ventola da 40 mm in 1U sta quasi tutta l'altezza: l'unico posto è a metà
  for (let i = 1; i < pos.length; i++) assert.equal(pos[i].y, 0.5);
});

test('gli elementi di partenza schivano un ingresso che sta a metà retro', () => {
  const items = R.normalizeRearItems({ rearItems: [{ kind: 'console', type: 'rj-45' }, { kind: 'fan', type: 'fan-40' }, { kind: 'fan', type: 'fan-40' }] });
  const ins = P.normalizeInlets({ powerInlets: [{ type: 'iec-60320-c14', x: 0.3, y: 0.5 }] });   // 144 mm: proprio dove cadrebbe la prima ventola
  const pos = R.rearItemPositions(items, ins, 1), W = R.REAR_BOX_W_MM;
  const inl = [0.3 * W - 14, 0.3 * W + 14];
  items.forEach((it, i) => {
    const w = R.rearItemMm(it).w, a = pos[i].x * W - w / 2, b = pos[i].x * W + w / 2;
    assert.ok(b <= inl[0] + 0.01 || a >= inl[1] - 0.01, 'la voce ' + i + ' (' + a.toFixed(1) + '–' + b.toFixed(1) + ') tocca l\'ingresso ' + inl.join('–'));
  });
});

test('se non c\'è più posto l\'ultimo si sovrappone invece di uscire dal retro', () => {
  const items = R.normalizeRearItems({ rearItems: Array.from({ length: 12 }, () => ({ kind: 'fan', type: 'fan-40' })) });
  const pos = R.rearItemPositions(items, [], 1);
  assert.equal(pos.length, 12);
  for (const p of pos) {
    const c = p.x * R.REAR_BOX_W_MM;
    assert.ok(c - 20 >= -0.01 && c + 20 <= R.REAR_BOX_W_MM + 0.01, 'dentro il retro: ' + c);
  }
});

test('un elemento spostato a mano resta dov\'è e gli altri lo schivano', () => {
  const items = R.normalizeRearItems({ rearItems: [{ kind: 'fan', type: 'fan-40' }, { kind: 'fan', type: 'fan-40', x: 0.07, y: 0.5 }] });
  const pos = R.rearItemPositions(items, [], 1);
  assert.equal(pos[1].x, 0.07, 'quello scritto non si muove');
  const [a, b] = [pos[0].x * R.REAR_BOX_W_MM, pos[1].x * R.REAR_BOX_W_MM];
  assert.ok(Math.abs(a - b) >= 40 - 0.01, 'la prima è fuori dalla seconda: ' + a + ' / ' + b);
});

test('il retro tiene tutto il disegno dentro; più alto del retro = centrato', () => {
  const W = R.REAR_BOX_W_MM, H1 = R.rearBoxHeightMm(1);
  assert.ok(Math.abs(H1 - 39.85) < 0.01, 'una U = 44,45 mm meno i 3 px di bordo');
  const p = R.clampItemPos(0, 0, 16, 13.5, W, H1);
  assert.ok(p.x >= 8 / W - 0.001 && p.y >= 6.75 / H1 - 0.001, 'il centro non esce: ' + JSON.stringify(p));
  const q = R.clampItemPos(1, 1, 16, 13.5, W, H1);
  assert.ok(q.x <= 1 - 8 / W + 0.001 && q.y <= 1 - 6.75 / H1 + 0.001);
  assert.deepEqual(R.clampItemPos(0.2, 0.9, 60, 60, W, H1).y, 0.5, 'una 60 mm in 1U non entra: centrata');
  assert.equal(R.clampItemPos('a', 0.5, 10, 10, W, H1), null);
  assert.ok(R.rearBoxHeightMm(2) > R.rearBoxHeightMm(1) * 2 - 0.01);
});

test('ogni tipo delle famiglie ha un disegno (i vocabolari di rear-connector e di rear-modules)', () => {
  for (const kind of R.REAR_ITEM_KINDS) for (const t of R.REAR_ITEM_TYPES[kind]) assert.ok(C.REAR_CONNECTOR_TYPES.includes(t) || MOD.REAR_MODULE_TYPES.includes(t), kind + ' ' + t);
});

test('il campo è del documento e ha un posto solo: schema, azioni della scheda, retro, trascinamento, parole', () => {
  assert.equal(classifyField('node', 'rearItems'), 'document', 'tipabile dal pannello: sta nell\'export');
  const dev = leggi('src/app-properties-node-devices.js'), view = leggi('src/app-rear-view.js'), ptr = leggi('src/app-rear-pointer.js'), core = leggi('src/app-render-core.js');
  for (const act of ['rear-item-add', 'rear-item-del', 'rear-item-field']) assert.match(dev, new RegExp("'" + act + "':"), act + ' registrata');
  assert.match(core, /rearItemsHtml\(/, 'il retro disegna anche le voci');
  assert.match(view, /export function rearItemsHtml/);
  assert.match(ptr, /\.rear-item/, 'il trascinamento conosce le voci');
  const chiavi = new Set([...dev.matchAll(/t\('(rit\.[a-zA-Z0-9.-]*[a-zA-Z0-9])'/g)].map((m) => m[1]));
  for (const m of view.matchAll(/t\('(rit\.[a-zA-Z0-9.-]*[a-zA-Z0-9])'/g)) chiavi.add(m[1]);
  for (const t of C.REAR_CONSOLE_TYPES) chiavi.add('rit.type.' + t);
  for (const t of C.REAR_USB_TYPES) chiavi.add('rit.type.' + t);
  for (const t of C.REAR_NETWORK_TYPES) chiavi.add('rit.type.' + t);
  for (const t of C.REAR_FAN_TYPES) chiavi.add('rit.type.' + t);
  assert.ok(chiavi.size > 15, 'sono ' + chiavi.size);
  for (const lingua of ['it', 'en']) for (const k of chiavi) assert.ok(I18N[lingua][k], lingua + ' ' + k);
});

// ── I MODULI (lib/rear-modules.js): vassoi ventole dentro le ventole, la famiglia «module», l'alimentatore a modulo come ingresso ──
test('i vassoi ventole sono ventole; schede, schede di linea e lastre sono «moduli»; l\'alimentatore a modulo NON è un elemento ma un ingresso', () => {
  assert.deepEqual(R.REAR_ITEM_KINDS, ['console', 'usb', 'net', 'fan', 'module', 'other']);
  assert.deepEqual(R.REAR_ITEM_TYPES.fan, ['fan-40', 'fan-60', 'fan-80', 'fan-tray-1u', 'fan-tray-2u', 'other']);
  assert.deepEqual(R.REAR_ITEM_TYPES.module, ['line-card', 'supervisor', 'blank-psu', 'blank-card', 'other']);
  const r = R.normalizeRearItems({ rearItems: [
    { kind: 'fan', type: 'fan-tray-2u' }, { kind: 'module', type: 'line-card' },
    { kind: 'module', type: 'psu-1u' },             // l'alimentatore a modulo è un ingresso (`powerInlets[i].module`), non un elemento: tipo ignoto
    { kind: 'module', type: 'fan-40' },             // una ventola non è un modulo
    { kind: 'fan', type: 'line-card' },             // e un modulo non è una ventola
  ] });
  assert.deepEqual(r.map((i) => [i.kind, i.type]), [['fan', 'fan-tray-2u'], ['module', 'line-card'], ['module', ''], ['module', ''], ['fan', '']]);
  assert.deepEqual(R.rearItemsSummary(r), { console: 0, usb: 0, net: 0, fan: 2, module: 3, other: 0, total: 5 });
});

test('un modulo è largo e ha limiti di posizione larghi (l\'intero disegno lo tiene dentro `clampItemPos`); gli altri elementi restano come prima', () => {
  const [m, c] = R.normalizeRearItems({ rearItems: [{ kind: 'module', type: 'blank-psu', x: 0.03, y: 0.04 }, { kind: 'console', type: 'rj-45', x: 0.03, y: 0.04 }] });
  assert.deepEqual([m.x, m.y], [0.03, 0.04], 'un modulo in alto a sinistra resta lì (anche in un apparato alto)');
  assert.deepEqual([c.x, c.y], [0.06, 0.22], 'una console resta nei limiti stretti di sempre');
  const mm = R.rearItemMm({ kind: 'module', type: 'blank-psu' }), H = R.rearBoxHeightMm(1);
  const p = R.clampItemPos(0.03, 0.04, mm.w, mm.h, R.REAR_BOX_W_MM, H);
  assert.ok(p.x >= (mm.w / 2) / R.REAR_BOX_W_MM - 0.001, 'il disegno intero sta dentro a sinistra');
  assert.equal(R.clampLoosePos, undefined, 'i limiti larghi sono di power-connector, non esportati qui');
});

test('misura e disegno di una voce: i moduli e i vassoi da rear-modules, console/USB/ventole singole da rear-connector', () => {
  assert.deepEqual(R.rearItemMm({ kind: 'module', type: 'line-card' }), { w: 379, h: 40.6 });
  assert.deepEqual(R.rearItemMm({ kind: 'fan', type: 'fan-tray-1u' }), MOD.rearModuleMm('fan-tray-1u'));
  assert.deepEqual(R.rearItemMm({ kind: 'fan', type: 'fan-40' }), C.rearConnectorMm('fan-40'));
  assert.deepEqual(R.rearItemMm({ kind: 'module', type: '' }), MOD.rearModuleMm(''), 'un modulo non indicato è la sagoma neutra dei moduli');
  assert.deepEqual(R.rearItemMm({ kind: 'fan', type: '' }), C.rearConnectorMm(''), 'una ventola non indicata, quella delle ventole');
  assert.equal(R.rearItemSvg({ kind: 'module', type: 'supervisor' }), MOD.rearModuleSvg('supervisor'));
  assert.equal(R.rearItemSvg({ kind: 'fan', type: 'fan-tray-2u' }), MOD.rearModuleSvg('fan-tray-2u'));
  assert.equal(R.rearItemSvg({ kind: 'usb', type: 'usb-c' }), C.rearConnectorSvg('usb-c'));
  assert.deepEqual(R.rearInletMm({ type: 'iec-60320-c14' }), PC.powerConnectorMm('iec-60320-c14'));
  assert.deepEqual(R.rearInletMm({ type: 'iec-60320-c14', module: true }), { w: 73.5, h: 39 }, 'con la cornice del modulo l\'ingresso occupa il modulo intero');
});

test('un alimentatore a modulo occupa il suo posto da destra: la disposizione di partenza degli altri elementi non lo copre', () => {
  const ins = P.normalizeInlets({ powerInlets: [{ type: 'iec-60320-c14', module: true }, { type: 'iec-60320-c14', module: true }] });
  assert.equal(ins[0].module, true);
  const items = R.normalizeRearItems({ rearItems: [{ kind: 'fan', type: 'fan-tray-1u' }, { kind: 'fan', type: 'fan-tray-1u' }] });
  const pos = R.rearItemPositions(items, ins, 2), W = R.REAR_BOX_W_MM;
  const box = (it, p) => { const m = R.rearItemMm(it); return [p.x * W - m.w / 2, p.x * W + m.w / 2]; };
  const taken = ins.map((i, k) => { const c = PC.inletPos(i, k), m = R.rearInletMm(i); return [c.x * W - m.w / 2, c.x * W + m.w / 2]; });
  const all = items.map((it, i) => box(it, pos[i])).concat(taken);
  for (let a = 0; a < all.length; a++) for (let b = a + 1; b < all.length; b++) assert.ok(all[a][1] <= all[b][0] + 0.5 || all[b][1] <= all[a][0] + 0.5, 'si sovrappongono: ' + a + ' e ' + b);
  assert.ok(taken[0][1] <= W && taken[1][1] <= taken[0][0] + 0.5, 'due moduli a destra, uno accanto all\'altro, dentro il retro');
});

test('«altra porta»: la descrizione è libera (fino a 60 caratteri), il tipo è sempre «non indicato», e si conta a parte', () => {
  const lunga = 'VGA + HDMI + audio ' + 'x'.repeat(80);
  const r = R.normalizeRearItems({ rearItems: [{ kind: 'other', type: 'rj-45', label: lunga }, { kind: 'other', label: '  HDMI ' }, { kind: 'console', label: 'x'.repeat(40) }] });
  assert.equal(r[0].kind, 'other');
  assert.equal(r[0].type, '', 'un tipo fuori elenco è «non indicato»: la sagoma è quella neutra');
  assert.equal(r[0].label.length, 60, 'la descrizione è più lunga di un nome (24)');
  assert.equal(r[1].label, 'HDMI');
  assert.equal(r[2].label.length, 24, 'le altre famiglie restano a 24');
  assert.equal(R.rearItemsSummary(r).other, 2);
  assert.ok(R.rearItemSvg(r[1]).length > 0, 'ha una sagoma da disegnare');
});

// ── LA PORTA DI RETE DI GESTIONE (MGMT): un segno sulla porta, non un connettore diverso ──
test('«mgmt» c\'è solo sulle porte di rete, e solo se vero', () => {
  const r = R.normalizeRearItems({ rearItems: [
    { kind: 'net', type: 'rj-45', label: 'Gestione', mgmt: true },
    { kind: 'net', type: 'sfp', label: 'Uplink', mgmt: false },
    { kind: 'net', type: 'rj-45', label: 'x', mgmt: 'true' },       // solo il booleano vero
    { kind: 'console', type: 'rj-45', label: 'Console', mgmt: true }, // una console non è una porta di gestione
    { kind: 'usb', type: 'usb-a', label: 'USB', mgmt: true },
  ] });
  assert.deepEqual(r.map((i) => !!i.mgmt), [true, false, false, false, false]);
  assert.equal('mgmt' in r[1], false, 'l\'assenza è una porta normale: il campo non si scrive');
  assert.deepEqual(r.map((i) => i.type), ['rj-45', 'sfp', 'rj-45', 'rj-45', 'usb-a'], 'il tipo resta quello del connettore: la gestione non lo cambia');
});

test('la scheda Retro scrive «mgmt» solo su una porta di rete, il retro lo mostra con il contorno ciano e la parola MGMT', () => {
  const dev = leggi('src/app-properties-node-devices.js'), view = leggi('src/app-rear-view.js'), css = leggi('styles/04-floor-rack.css');
  assert.match(dev, /if\(field === 'mgmt'\)\{\s*if\(item\.kind !== 'net'\) return;/, 'una console o una USB non diventano «di gestione»');
  assert.match(dev, /data-ifield=\\"mgmt\\"|data-ifield="mgmt"/, 'la casella della scheda');
  assert.match(view, /rear-item-mgmt/);
  assert.match(view, /rit\.mgmtTag/);
  assert.match(css, /\.rear-item-mgmt \.pc-body/);
  for (const lingua of ['it', 'en']) for (const k of ['rit.mgmt', 'rit.mgmtTip', 'rit.mgmtTag']) assert.ok(I18N[lingua][k], lingua + ' ' + k);
});

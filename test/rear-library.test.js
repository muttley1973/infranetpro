'use strict';
// La scheda «Retro» della libreria a sinistra: cosa offre (lib/rear-library.js) e come si aggancia al resto (src/app-rear-library.js,
// il rilascio sul rack, la selezione e il Canc, le parole in due lingue, il CSS che mostra una scheda o l'altra).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const L = require('../lib/rear-library.js');
const C = require('../lib/rear-connector.js');
const P = require('../lib/power-inlets.js');
const PC = require('../lib/power-connector.js');
const R = require('../lib/rear-items.js');
const I18N = require('../lib/i18n.js')._i18nDict;

const leggi = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const KINDS = L.REAR_LIBRARY_GROUPS.map((g) => g.kind);

test('i gruppi sono quattro, nell\'ordine: alimentazione, console, USB, ventole', () => {
  assert.deepEqual(KINDS, ['power', 'console', 'usb', 'fan']);
  assert.equal(new Set(L.REAR_LIBRARY_GROUPS.map((g) => g.key)).size, 4, 'ogni gruppo ha la sua chiave (le preferenze di apertura si ricordano per chiave)');
  for (const g of L.REAR_LIBRARY_GROUPS) assert.ok(g.types.length > 0, g.key + ' non è vuoto');
});

test('una tessera è SOLO ciò che sta in un vocabolario chiuso (nomi di NetBox): niente di inventato', () => {
  const byKind = Object.fromEntries(L.REAR_LIBRARY_GROUPS.map((g) => [g.kind, g.types]));
  assert.deepEqual(byKind.power, P.POWER_INLET_TYPES);
  assert.deepEqual(byKind.console, C.REAR_CONSOLE_TYPES);
  assert.deepEqual(byKind.usb, C.REAR_USB_TYPES);
  assert.deepEqual(byKind.fan, C.REAR_FAN_TYPES.filter((ty) => ty !== 'other'), 'le ventole: le tre misure, senza «non indicato»');
  assert.equal(byKind.fan.includes('other'), false);
  // ogni tipo offerto lo accetta anche la scheda «Retro» delle Proprietà (stessa scrittura: se la libreria offrisse un tipo che la scheda rifiuta, nascerebbe «non indicato»)
  for (const k of ['console', 'usb', 'fan']) for (const ty of byKind[k]) assert.ok(R.REAR_ITEM_TYPES[k].includes(ty), k + '/' + ty + ' sta nel vocabolario delle voci');
});

test('ogni tessera ha un disegno vero, una misura in mm e un nome in italiano e in inglese', () => {
  for (const g of L.REAR_LIBRARY_GROUPS) {
    for (const lang of ['it', 'en']) assert.ok(I18N[lang][g.title], g.title + ' in ' + lang);
    for (const ty of g.types) {
      const svg = g.svg(ty), mm = g.mm(ty);
      assert.match(svg, /^<svg\b/, g.kind + '/' + ty + ': un disegno SVG');
      assert.ok(mm.w > 0 && mm.h > 0, g.kind + '/' + ty + ': misura in mm');
      for (const lang of ['it', 'en']) assert.ok(I18N[lang][g.name(ty)], g.name(ty) + ' in ' + lang);
    }
  }
});

test('il gettone di una tessera: `rear:<famiglia>:<tipo>`; si accetta solo se esiste davvero', () => {
  for (const g of L.REAR_LIBRARY_GROUPS) for (const ty of g.types) {
    const tk = L.rearToken(g.kind, ty);
    assert.equal(tk, 'rear:' + g.kind + ':' + ty);
    assert.deepEqual(L.parseRearToken(tk), { kind: g.kind, type: ty }, 'andata e ritorno: ' + tk);
  }
  for (const bad of [
    'rear:console:usb-c',      // un tipo di un'altra famiglia
    'rear:usb:rj-45',
    'rear:fan:other',          // «non indicato» non è una tessera
    'rear:fan:fan-99',         // fuori elenco
    'rear:video:hdmi',         // famiglia che non esiste (non passa da NetBox/CC0)
    'rear:power:',             // tipo vuoto
    'rear::fan-40',
    'rear:Fan:fan-40', 'REAR:fan:fan-40', ' rear:fan:fan-40', 'rear:fan:fan-40 ', 'rear:fan:fan-40:x',
    'server', 'rack', 'rear', '', null, undefined, 0, {}, [],
  ]) assert.equal(L.parseRearToken(bad), null, 'rifiutato: ' + JSON.stringify(bad));
});

test('il disegno nella tessera: stessa scala per larghezza e altezza, mai oltre l\'ingombro, i piccoli si ingrandiscono poco', () => {
  for (const g of L.REAR_LIBRARY_GROUPS) for (const ty of g.types) {
    const mm = g.mm(ty), s = L.rearTileSizePx(mm);
    assert.ok(s.w <= L.TILE_MAX_PX + 0.05 && s.h <= L.TILE_MAX_PX + 0.05, g.kind + '/' + ty + ' entra nella tessera');
    assert.ok(Math.abs(s.w / mm.w - s.h / mm.h) < 0.06, g.kind + '/' + ty + ': proporzioni conservate');
    assert.ok(s.w / mm.w <= 1.2 + 0.01, 'ingrandimento limitato');
  }
  assert.deepEqual(L.rearTileSizePx({ w: 100, h: 50 }), { w: 32, h: 16 }, 'un disegno grande si riduce all\'ingombro');
  assert.deepEqual(L.rearTileSizePx({ w: 10, h: 5 }), { w: 12, h: 6 }, 'uno piccolo si ingrandisce al massimo di 1,2');
});

test('le misure della tessera sono le stesse del retro (stesso disegno, stessa proporzione fra loro)', () => {
  // una ventola da 80 è più grande di una da 40 anche in tessera, finché entra; se i due fossero uguali la libreria mentirebbe
  const f40 = L.rearTileSizePx(C.rearConnectorMm('fan-40')), f80 = L.rearTileSizePx(C.rearConnectorMm('fan-80'));
  assert.ok(f80.w >= f40.w, 'la 80 non è più piccola della 40');
  const c14 = L.rearTileSizePx(PC.powerConnectorMm('iec-60320-c14'));
  assert.ok(c14.w >= f40.w, 'la presa C14 (più larga di una ventola da 40) non è più piccola in tessera');
});

// ------------------------------------------------------------------ come si aggancia al resto (sorgenti)
test('il rilascio: solo sul RETRO, solo dove c\'è un apparato che lo ammette, con la stessa scrittura della scheda «Retro»', () => {
  const src = leggi('src/app-rear-library.js');
  const drop = src.slice(src.indexOf('export function rearLibraryDrop'));
  assert.match(drop, /parseRearToken\(token\)/, 'il gettone si controlla prima di tutto');
  assert.match(drop, /if\(!tk\) return false/, 'un gettone che non è del retro non lo prende');
  assert.match(drop, /isReadOnly\(\)/, 'in sola lettura (visualizzatore) non si scrive');
  assert.ok(drop.indexOf("rackFace() !== 'rear'") > 0 && drop.indexOf("rackFace() !== 'rear'") < drop.indexOf('nodeById('), 'il fronte si rifiuta prima di cercare l\'apparato');
  assert.match(drop, /rit\.lib\.needRear/, 'e se ne dice il motivo');
  assert.match(drop, /addRearElement\(node\.id, tk\.kind, tk\.type,/, 'si scrive con la stessa funzione della scheda Retro (stesso limite, stessa foto per l\'annulla)');
  assert.match(drop, /fx: \(e\.clientX - left\) \/ w, fy: \(e\.clientY - top\) \/ h/, 'la frazione si misura sul riquadro interno');
  assert.match(drop, /store\._rearSel = \{ kind: res\.kind, nodeId: node\.id, index: res\.index \}/, 'appena nato è selezionato');
  assert.match(drop, /res\.reason === 'owner'/, 'un PDU (senza retro dichiarabile) si rifiuta con una frase');
  assert.match(drop, /res\.reason === 'full'/, 'e il tetto di voci anche');
});

test('il rilascio sul rack passa dalla libreria del retro PRIMA di creare un dispositivo, e solo su «rack»', () => {
  const ptr = leggi('src/app-pointer.js');
  const i = ptr.indexOf("startsWith('rear:')");
  assert.ok(i > 0, 'il ramo esiste');
  const riga = ptr.slice(ptr.lastIndexOf('\n', i), ptr.indexOf('\n', i));
  assert.match(riga, /zone==='rack'\) rearLibraryDrop\(e,t\)/, 'sul rack rilascia; altrove (planimetria) non crea niente');
  assert.match(riga, /return;/, 'e non prosegue come se fosse un dispositivo');
  const handle = ptr.slice(ptr.indexOf('function handleDrop'));
  assert.ok(handle.indexOf("startsWith('rear:')") < handle.indexOf('_nextNodeId('), 'prima di qualunque creazione di dispositivo');
});

test('la libreria si costruisce all\'avvio, dopo le tessere dei dispositivi, e le azioni sono per delega (niente onclick)', () => {
  const core = leggi('src/app-core.js');
  assert.ok(core.indexOf('initPaletteUi();') > 0 && core.indexOf('initRearLibrary();') > core.indexOf('initPaletteUi();'), 'dopo initPaletteUi (le tessere dei dispositivi esistono già)');
  const src = leggi('src/app-rear-library.js');
  assert.match(src, /registerClickActions\(\{\s*'lib-tab'/, 'la scheda si cambia con data-act');
  assert.equal(/onclick\s*=/.test(src), false, 'nessun onclick inline');
  assert.match(src, /data-dragstart="equip"/, 'le tessere si trascinano come le altre della libreria');
});

test('la scheda attiva si ricorda e il CSS mostra solo un gruppo di tessere alla volta', () => {
  const src = leggi('src/app-rear-library.js');
  assert.match(src, /localStorage\.setItem\(TAB_KEY, rear \? 'rear' : 'devices'\)/);
  assert.match(src, /classList\.toggle\('lib-tab-rear', rear\)/);
  const css = leggi('styles/03-layout.css');
  assert.match(css, /\.palette-group\.rear-lib, \.rear-lib-hint \{ display:none; \}/, 'di base il retro è nascosto');
  assert.match(css, /body\.lib-tab-rear \.palette-group:not\(\.rear-lib\) \{ display:none; \}/, 'sulla scheda Retro i dispositivi spariscono');
  assert.match(css, /body\.lib-tab-rear \.palette-group\.rear-lib \{ display:block; \}/, '…e compaiono gli elementi del retro');
});

test('selezione e Canc sul retro: un elemento selezionato si toglie con Canc o col cestino della scheda — nessun pallino rosso sul disegno', () => {
  const ptr = leggi('src/app-rear-pointer.js');
  assert.match(ptr, /deleteRearSelection/, 'esiste l\'azione che toglie la selezione');
  assert.match(ptr, /store\._rearSel/, 'la selezione sta nello store (non nel progetto)');
  assert.match(ptr, /e\.key !== 'Delete'/, 'Canc è il gesto');
  assert.match(leggi('src/app.js'), /_rearSel/, 'Esc la azzera');
  assert.match(leggi('src/app-search-zoom-rack.js'), /_rearSel/, 'cambiare faccia la azzera');
  assert.equal(/_rearSel/.test(leggi('lib/project-schema.js')), false, 'la selezione non è dato del progetto');
  assert.match(leggi('src/app-rear-view.js'), /_isRearSel/, 'solo l\'elemento selezionato si accende');
  // NESSUN pulsante sul disegno (né sugli elementi né sul cavo): togliere è Canc, o il cestino della scheda nelle Proprietà
  for (const f of ['src/app-rear-view.js', 'src/app-rear-pointer.js', 'src/app-rear-library.js', 'styles/04-floor-rack.css'])
    assert.equal(/rear-x\b|power-cable-x|_xBadgeHtml|rit\.x\b|cableDelete/.test(leggi(f)), false, f + ': niente pallino rosso');
  for (const lang of ['it', 'en']) { assert.equal('rit.x' in I18N[lang], false); assert.equal('pwi.rear.cableDelete' in I18N[lang], false); }
  const card = leggi('src/app-properties-node-devices.js');
  assert.match(card, /data-act="rear-item-del"[^>]*><i class="fas fa-trash"><\/i>/, 'il cestino della scheda toglie console, USB e ventole');
  assert.match(card, /data-act="power-inlet-del"[^>]*><i class="fas fa-trash"><\/i>/, '…e gli ingressi');
});

test('le parole nuove ci sono in italiano e in inglese e non sono uguali fra le lingue', () => {
  for (const k of ['lib.tab.devices', 'lib.tab.rear', 'rit.lib.hint', 'rit.lib.needRear', 'rit.lib.owner', 'rit.lib.full']) {
    assert.ok(I18N.it[k] && I18N.en[k], k);
    assert.notEqual(I18N.it[k], I18N.en[k], k + ': tradotta, non ricopiata');
  }
  assert.match(I18N.it['rit.lib.owner'], /\{name\}/);
  assert.match(I18N.it['rit.lib.full'], /\{name\}.*\{max\}/);
  assert.match(I18N.en['rit.lib.full'], /\{name\}.*\{max\}/);
});

test('lib/rear-library.js è logica pura: niente DOM, niente archivio del browser', () => {
  const lib = leggi('lib/rear-library.js');
  assert.equal(/document\.|window\.|localStorage/.test(lib.replace(/\/\/.*$/gm, '')), false, 'lib/rear-library.js è logica pura, senza DOM');
});

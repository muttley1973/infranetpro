'use strict';
// ============================================================================
// «Senza link»: il LED è GRIGIO, il segno sta sul CAVO
// ============================================================================
// Fino all'08/12 una porta misurata senza link da ≥3 verifiche era AMBRA con l'alone («un
// sintomo che qualcuno deve andare a guardare»). Sull'interfaccia si leggeva come un
// difetto del disegno: la porta da cui l'uplink se n'era andato restava gialla, e chi la
// guardava vedeva un bug, non un avviso. Scelta della persona (08/12): il LED dice solo lo
// STATO FISICO — verde · rosso · grigio · quasi nero — e che un cavo DOCUMENTATO non porti
// niente lo dice il CAVO, tratteggiato e sbiadito (`.cable-nolink`; i dedotti sono già
// `.cable-ghost`), più la Verifica. La parola resta nel suggerimento e nel pannello porta.
//
// Cosa si difende qui:
//   · il LED «senza link» è IDENTICO a quello di una porta inattiva (stesso grigio, nessun
//     alone) in ENTRAMBE le copie della regola — la gemella di 06-panels.css porta
//     `!important` e vince, quindi se manca lì lo schermo non cambia;
//   · nessuno può far rientrare l'ambra dal token: `--nolink-color` non esiste più;
//   · i due export (dossier SVG, draw.io) dipingono la stessa cosa dello schermo — il nero
//     «spenta a mano» è scritto in TRE posti e deve coincidere (un `.css` non si importa da
//     Node: vale la seconda ricetta della casa, un test che confronta le copie);
//   · il segno sul cavo esiste, vale solo per il DICHIARATO e lascia stare i dedotti.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const leggi = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/** Primo valore del token nel blocco DARK (l'app è dark-only; il blocco chiaro
 *  è vestigiale e vive più in basso nello stesso file). */
function token(css, nome) {
    const m = new RegExp('--' + nome + ':\\s*(#[0-9a-fA-F]{3,8})').exec(css);
    assert.ok(m, `token --${nome} non trovato in 01-tokens.css`);
    return m[1].toLowerCase();
}
function costante(src, nome, file) {
    const m = new RegExp(nome + "\\s*=\\s*'(#[0-9a-fA-F]{3,8})'").exec(src);
    assert.ok(m, `costante ${nome} non trovata in ${file}`);
    return m[1].toLowerCase();
}

test('le tre copie del colore «spenta a mano» dicono lo stesso hex', () => {
    const css = leggi('styles/01-tokens.css');
    const atteso = token(css, 'shut-color');
    assert.equal(costante(leggi('export.js'), 'SHUT_COLOR', 'export.js'), atteso);
    assert.equal(costante(leggi('lib/drawio-export.js'), 'SHUT_COLOR', 'lib/drawio-export.js'), atteso);
});

test('nei due export la porta «senza link» è il grigio dell’inattiva — lo stesso dello schermo', () => {
    const css = leggi('styles/01-tokens.css');
    const grigio = token(css, 'inactive-color');
    assert.equal(costante(leggi('export.js'), 'NOLINK_COLOR', 'export.js'), grigio,
        'export.js (dossier SVG) dipinge le porte senza link di un colore diverso dal rack');
    assert.equal(costante(leggi('lib/drawio-export.js'), 'NOLINK_COLOR', 'lib/drawio-export.js'), grigio,
        'lib/drawio-export.js dipinge le porte senza link di un colore diverso dal rack');
});

// ⚠️ La regola che conta NON è quella di 04-floor-rack.css: il gemello in 06-panels.css
// porta `!important` e vince comunque. Un `box-shadow` scritto solo nel primo file non
// arriva allo schermo, e non lo si scopre guardando il file che si è appena modificato —
// è la stessa forma di difetto delle copie qui sopra, con in più il silenzio.
function decl(css, selettore) {
    const i = css.indexOf(selettore + ' ');
    const j = css.indexOf('{', i);
    assert.ok(i >= 0 && j > i, `regola «${selettore}» non trovata`);
    return css.slice(j, css.indexOf('}', j) + 1);
}
const alone = (regola) => /box-shadow\s*:\s*(?!none)[^;}]+/.test(regola);

test('il LED «senza link» è grigio come una porta inattiva, SENZA alone, in ENTRAMBE le copie', () => {
    for (const rel of ['styles/04-floor-rack.css', 'styles/06-panels.css']) {
        const css = leggi(rel);
        const r = decl(css, '.port-led.no-link');
        assert.match(r, /background\s*:\s*var\(--inactive-color\)/,
            `${rel}: «senza link» non è il grigio dell’inattiva — se qui è diverso, lo schermo mostra un quinto colore`);
        assert.equal(alone(r), false,
            `${rel}: «senza link» ha un alone: gli stati vivi brillano, una porta senza link no`);
        assert.equal(alone(decl(css, '.port-led.admin-down')), false,
            `${rel}: «spenta a mano» ha preso un alone: è una decisione, non chiede niente`);
    }
});

test('controprova: il riconoscitore dell’alone distingue davvero', () => {
    assert.equal(alone('{ background:red; box-shadow:none; }'), false);
    assert.equal(alone('{ background:red; box-shadow:none !important; }'), false);
    assert.equal(alone('{ background:red; }'), false);
    assert.equal(alone('{ box-shadow:0 0 5px var(--active-color); }'), true);
    assert.equal(alone('{ box-shadow:0 0 5px var(--active-color) !important; }'), true);
});

test('nessuna ambra sulla porta senza link: il token è sparito e nessuna regola `.no-link` ne ha una', () => {
    const tokens = leggi('styles/01-tokens.css');
    assert.equal(/--nolink-color\s*:/.test(tokens), false, '--nolink-color è tornato nei token: l’ambra sul LED si leggeva come un guasto');
    for (const rel of ['styles/04-floor-rack.css', 'styles/06-panels.css', 'styles/10-modern.css', 'src/app-properties-port.js']) {
        assert.equal(/var\(--nolink-color\)/.test(leggi(rel)), false, `${rel} legge ancora --nolink-color`);
    }
    for (const sel of ['.port-led.sfp-slot.no-link', '.port-led.mgmt-slot.no-link']) {
        const r = decl(leggi('styles/04-floor-rack.css'), sel);
        assert.equal(/d29922|210,\s*153,\s*34|nolink/i.test(r), false, `${sel}: porta ancora l’ambra`);
        assert.equal(alone(r) && /0 0 4px/.test(r), false, `${sel}: ha ancora l’alone`);
    }
});

test('il riconoscitore morde: un hex diverso nell’export viene visto', () => {
    // Controprova: senza questa, il test sopra potrebbe passare per non sapere
    // più dove guardare (una costante rinominata, una regex che non aggancia).
    const finto = "const SHUT_COLOR = '#0a0d11', NOLINK_COLOR = '#123456';";
    assert.equal(costante(finto, 'NOLINK_COLOR', 'finto'), '#123456');
    assert.throws(() => costante("const ALTRO = '#000000';", 'NOLINK_COLOR', 'finto'),
        /non trovata/, 'una costante sparita deve far fallire, non passare in silenzio');
});

// ── il segno sul CAVO ───────────────────────────────────────────────────────
test('il cavo dichiarato su una porta senza link è tratteggiato e sbiadito (`.cable-nolink`)', () => {
    const css = leggi('styles/05-cables-wifi.css');
    const trat = decl(css, '.cable.cable-nolink,\n        .cable-xrack.cable-nolink');
    assert.match(trat, /stroke-dasharray\s*:\s*\d/, 'il tratteggio manca: il cavo resterebbe pieno');
    const sbiad = decl(css, '.cable.cable-nolink:not(.highlight):not(.sel),\n        .cable-xrack.cable-nolink:not(.highlight):not(.sel)');
    const op = /opacity\s*:\s*([0-9.]+)/.exec(sbiad);
    assert.ok(op && +op[1] < 1 && +op[1] > 0.3, 'sbiadito ma leggibile: lo ha tirato una persona (fantasma = .35)');
    // …e selezionato/evidenziato torna pieno: un cavo scelto non esce più fioco di quelli intorno.
    assert.match(css, /\.cable\.cable-nolink:not\(\.highlight\):not\(\.sel\)/);
});

test('il segno nasce solo sul DICHIARATO e solo da una misura: i dedotti hanno già il fantasma', () => {
    const src = leggi('src/app.js');
    const m = /const _noLinkCls = \(([^;]+)\) \? ' cable-nolink' : '';/.exec(src);
    assert.ok(m, 'il calcolo di `_noLinkCls` non c’è più in src/app.js');
    assert.match(m[1], /^!_proofCls &&/, 'senza «!_proofCls» il segno si sovrapporrebbe a fantasma/derivato/shut/review');
    assert.match(m[1], /^!_proofCls && !l.autoLinked &&/, 'senza «!l.autoLinked» un cavo dedotto prima della prima Verifica (classe vuota per tutti) prenderebbe il segno del dichiarato');
    assert.match(m[1], /portShade\(state\.ports\[l\.src\], DOWN_STREAK_N\) === 'no-link'/);
    assert.match(m[1], /portShade\(state\.ports\[l\.dst\], DOWN_STREAK_N\) === 'no-link'/, 'va guardata anche la porta del secondo estremo');
    assert.match(src, /cable\$\{_amb\}[^`]*\$\{_proofCls\}\$\{_noLinkCls\}/, 'la classe calcolata non finisce nel cavo');
});

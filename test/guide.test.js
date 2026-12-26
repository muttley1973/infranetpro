'use strict';
// ============================================================
// GUIDA — la scheda «Guida» del pannello destro (src/app-guide.js) e il manuale a cui porta (server/routes/manual.js)
// ============================================================
// Il disegno nel browser sta in test/e2e/time-machine-flows.test.js («E2E Guida»). Qui si tengono ferme le cose che una guida puo' perdere in
// silenzio: gli argomenti sono tutti tradotti, i comandi che nominano ESISTONO con quel nome, la regola che sceglie l'argomento dal pannello
// di provenienza, il manuale si sceglie solo da una whitelist. Il legame coi CAPITOLI del manuale (i timbri) e' in test/guide-manual.test.js.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const ROOT = path.join(__dirname, '..');
const leggi = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const { _i18nDict } = require('../lib/i18n.js');
const { GUIDE_TOPICS, GUIDE_MORE, guideTopic, guideKey, guideTopicFor, guideMore } = require('../lib/guide-topics.js');

test('la scheda c e: quinta nella barra, COMPLETA (icona + scritta sempre), col suo pannello; switchRightTab la conosce; main.js carica il modulo', () => {
  const html = leggi('netmapper.html');
  assert.ok(/id="tab-guide"[^>]*data-act="right-tab" data-tab="guide"/.test(html) && /class="right-tab" id="tab-guide"/.test(html), 'una scheda come le altre');
  assert.ok(/id="tab-guide"[\s\S]{0,400}fa-circle-question[\s\S]{0,120}data-i18n="tab\.guide">Guida</.test(html), 'con il punto interrogativo E la scritta «Guida»');
  assert.ok(!html.includes('right-tab-icon') && !leggi('styles/06-panels.css').includes('.right-tab-icon'), 'non e piu a sola icona: la scritta si vede sempre');
  assert.ok(/id="tab-guide"[^>]*data-tip-pos="left"/.test(html), 'e sta sul bordo destro dello schermo: il suggerimento si apre a sinistra (al centro verrebbe tagliato)');
  assert.ok(html.indexOf('id="tab-guide"') > html.indexOf('id="tab-changes"'), 'dopo le altre');
  assert.ok(/id="guide-panel-wrap" role="tabpanel" aria-labelledby="tab-guide"/.test(html), 'e il suo pannello');
  const tabs = leggi('src/app-props-tabs.js');
  assert.ok(tabs.includes("getElementById('tab-guide')") && tabs.includes("tab==='guide'") && tabs.includes("getElementById('guide-panel-wrap')"), 'switchRightTab accende scheda e pannello');
  assert.ok(/typeof CustomEvent === 'function' && typeof document\.dispatchEvent === 'function'\) document\.dispatchEvent\(new CustomEvent\('inp:right-tab'/.test(tabs), 'l avviso a ogni cambio di scheda e guardato: il DOM finto dei test non ha CustomEvent (senza guardia cadevano 30 test)');
  assert.ok(leggi('src/main.js').includes("import './app-guide.js'"), 'main.js carica il modulo');
  const css = leggi('styles/06-panels.css');
  assert.ok(css.includes('#right-tab-bar .right-tab { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0; }'), 'con cinque schede le etichette non vanno a capo ne escono dalla barra');
});

test('i suggerimenti sul bordo destro non si tagliano: la finestra Storia apre a SINISTRA chiudi, cestino ed Esporta CSV (il default si centra sopra e la finestra lo taglia)', () => {
  const a = leggi('src/app-audit.js');
  for (const id of ['data-act="audit-close"', 'id="storia-clear"', 'id="audit-export"']) {
    const i = a.indexOf(id);
    assert.ok(i > 0, id);
    const tag = a.slice(a.lastIndexOf('<button', i), a.indexOf('>', i));
    assert.ok(/data-tip-pos="left"/.test(tag), id + ': suggerimento a sinistra');
  }
  // i testi del cestino sono i NOMI delle schede: brevi, e non c e niente da tagliare
  assert.strictEqual(_i18nDict.it['storia.clear.tipAudit'], 'Azzera ' + _i18nDict.it['storia.tabChanges']);
  assert.strictEqual(_i18nDict.it['storia.clear.tipTimeline'], 'Azzera ' + _i18nDict.it['storia.tabTimeline']);
  assert.strictEqual(_i18nDict.it['storia.clear.tipSnaps'], 'Azzera ' + _i18nDict.it['storia.tabSnapshots']);
  assert.strictEqual(_i18nDict.en['storia.clear.tipAudit'], 'Clear ' + _i18nDict.en['storia.tabChanges']);
  assert.strictEqual(_i18nDict.en['storia.clear.tipTimeline'], 'Clear ' + _i18nDict.en['storia.tabTimeline']);
  assert.strictEqual(_i18nDict.en['storia.clear.tipSnaps'], 'Clear ' + _i18nDict.en['storia.tabSnapshots']);
  const css = leggi('styles/09-user-theme.css');
  assert.ok(/\[data-tip\]\[data-tip-pos="left"\]::after \{[^}]*right: calc\(100% \+ 6px\)/.test(css), 'la variante «sinistra» del suggerimento esiste');
});

// ── gli argomenti ────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
test('nove argomenti, nell ordine (i «Primi passi» per primi); ognuno ha capitoli del manuale, un timbro per capitolo, icona e punti; il modulo li conosce solo per nome (niente prototype)', () => {
  assert.deepStrictEqual(GUIDE_TOPICS.map((x) => x.id), ['start', 'general', 'rack', 'device', 'port', 'cable', 'ai', 'time', 'backup']);
  for (const tp of GUIDE_TOPICS) {
    assert.ok(Array.isArray(tp.chapters) && tp.chapters.length > 0 && tp.chapters.every((c) => /^[a-z0-9-]+$/.test(c)), tp.id + ': capitoli');
    assert.deepStrictEqual(Object.keys(tp.reviewed).sort(), tp.chapters.slice().sort(), tp.id + ': un timbro per ogni capitolo, e nessuno in piu');
    assert.ok(/^fa-[a-z-]+$/.test(tp.icon), tp.id + ': icona');
    assert.ok(Number.isInteger(tp.points) && tp.points >= 3 && tp.points <= 6, tp.id + ': punti');
  }
  assert.strictEqual(guideTopic('rack').id, 'rack');
  for (const x of ['constructor', '__proto__', 'toString', 'nope', '', undefined, null]) assert.strictEqual(guideTopic(x), null, String(x));
  assert.strictEqual(guideKey('rack', 2, 't'), 'guide.rack.2.t');
  // la regola dei timbri sta su UNA riga per argomento: tools/guide-stamp.js la riscrive con una regex
  const src = leggi('lib/guide-topics.js');
  for (const tp of GUIDE_TOPICS) assert.ok(new RegExp("\\{ id: '" + tp.id + "',[^\\n]*\\n\\s*reviewed: \\{[^}\\n]*\\} \\}").test(src), tp.id + ': riga reviewed');
});

test('argomenti tutti tradotti: etichetta, titolo, frase d apertura, e per ogni punto titolo e corpo, in italiano e in inglese; il modulo disegna esattamente quanti ce ne sono', () => {
  for (const lang of ['it', 'en']) {
    const d = _i18nDict[lang];
    for (const tp of GUIDE_TOPICS) {
      for (const k of ['chip', 'title', 'lead']) assert.ok(typeof d['guide.' + tp.id + '.' + k] === 'string' && d['guide.' + tp.id + '.' + k].length >= 3, lang + ' guide.' + tp.id + '.' + k);
      assert.ok(d['guide.' + tp.id + '.chip'].length <= 16, lang + ' ' + tp.id + ': l etichetta sta in un pulsante stretto');
      for (let i = 1; i <= tp.points; i++) for (const part of ['t', 'b']) {
        const v = d[guideKey(tp.id, i, part)];
        assert.ok(typeof v === 'string' && v.length > (part === 't' ? 5 : 40), lang + ' ' + guideKey(tp.id, i, part));
        if (part === 'b') assert.ok(v.length <= 330, lang + ' ' + guideKey(tp.id, i, part) + ': un punto e breve (' + v.length + ' caratteri)');
      }
      assert.strictEqual(d[guideKey(tp.id, tp.points + 1, 't')], undefined, lang + ' ' + tp.id + ': nessun punto in piu nel dizionario (il modulo non lo disegnerebbe)');
    }
    for (const k of ['tab.guide', 'guide.tabTip', 'guide.kicker', 'guide.sub', 'guide.openFull', 'guide.close', 'guide.openChapter', 'guide.topicsAria']) assert.ok(d[k], lang + ' ' + k);
    assert.match(d['guide.sub'], /\{project\}.*\{n\}/, lang + ': il sottotitolo porta progetto e numero di device');
    assert.match(d['guide.openChapter'], /\{title\}/, lang + ': il pulsante del capitolo nomina il capitolo');
    // le chiavi del vecchio testo unico non devono restare: nessuno le legge piu e un test che le vuole ancora direbbe il falso
    for (const k of ['guide.title', 'guide.lead', 'guide.s1.t', 'guide.s6.b']) assert.strictEqual(d[k], undefined, lang + ' ' + k + ' e sparita');
  }
});

test('la regola: dalla scheda di provenienza (e da cosa e selezionato) all argomento — dalla planimetria la guida generale', () => {
  const T = (tab, selType) => guideTopicFor({ tab, selType });
  assert.strictEqual(T(null, null), 'general', 'nessuna scheda scelta ancora (all avvio c e il Rack, ma per default): generale');
  assert.strictEqual(guideTopicFor(), 'general'); assert.strictEqual(guideTopicFor(null), 'general'); assert.strictEqual(guideTopicFor({}), 'general');
  assert.strictEqual(T('rack', null), 'rack');
  assert.strictEqual(T('rack', 'port'), 'rack', 'sul Rack conta il pannello, non la selezione');
  assert.strictEqual(T('ai', null), 'ai');
  assert.strictEqual(T('changes', null), 'time', 'la scheda Cambiamenti e della Time Machine');
  assert.strictEqual(T('props', 'node'), 'device');
  assert.strictEqual(T('props', 'vm'), 'device', 'una VM e una scheda del dispositivo');
  assert.strictEqual(T('props', 'pdu-outlet'), 'device');
  assert.strictEqual(T('props', 'port'), 'port');
  assert.strictEqual(T('props', 'link'), 'cable');
  assert.strictEqual(T('props', null), 'general', 'Proprieta senza selezione (contesto del progetto): generale');
  assert.strictEqual(T('props', 'sconosciuto'), 'general');
  assert.strictEqual(T('guide', 'port'), 'general', 'la guida non e una provenienza');
  assert.strictEqual(T('zzz', 'port'), 'general');
});

test('il modulo: l argomento si sceglie quando la scheda si apre (provenienza + selezione VERA), la riga degli argomenti passa dall uno all altro, niente window.addEventListener', () => {
  const g = leggi('src/app-guide.js');
  assert.ok(/guideTopicFor\(\{ tab: _prev, selType: store\.selId \? store\.selType : null \}\)/.test(g), 'la selezione conta solo se c e un selId (un selType rimasto da prima non e una selezione)');
  assert.ok(/let _prev = null;/.test(g), 'all inizio nessuna scheda scelta: generale, non Rack');
  assert.ok(g.includes("document.addEventListener('inp:right-tab'") && !/window\.addEventListener/.test(g), 'si disegna quando tocca a lei; il DOM finto dei test non ha window.addEventListener');
  assert.ok(/'guide-topic':\s*\(el\) => \{ const id = el && el\.dataset && el\.dataset\.topic; if \(guideTopic\(id\)\)/.test(g), 'un argomento si sceglie solo fra quelli che esistono');
  assert.ok(g.includes('data-act="guide-topic" data-topic="') && g.includes('aria-pressed='), 'i pulsanti degli argomenti dicono quale e acceso');
  assert.ok(/focus\(\)/.test(g), 'dopo il ridisegno la tastiera resta sul pulsante');
});

test('i comandi che la guida nomina esistono davvero con quel nome (una guida che nomina un tasto cambiato mente)', () => {
  const it = _i18nDict.it, en = _i18nDict.en;
  // il testo di un punto, o dell'argomento intero
  const corpo = (lang, id, n) => _i18nDict[lang][guideKey(id, n, 'b')];
  const tutto = (lang, id) => { let s = ''; const tp = guideTopic(id); for (let i = 1; i <= tp.points; i++) s += ' ' + corpo(lang, id, i); return s; };
  // il nome di un pulsante, fra virgolette (« » in italiano, “ ” in inglese): la stringa del dizionario, parola per parola
  const nomina = (id, chiave, n) => {
    const a = String(it[chiave]).trim(), b = String(en[chiave]).trim();
    const dove = (lang) => (n ? corpo(lang, id, n) : tutto(lang, id));
    assert.ok(dove('it').includes('«' + a + '»'), 'it ' + id + ': «' + a + '» (' + chiave + ')');
    assert.ok(dove('en').includes('“' + b + '”'), 'en ' + id + ': “' + b + '” (' + chiave + ')');
  };
  // Primi passi: i comandi che il percorso dalla sede vuota alla mappa nomina, uno per uno (la guida non deve nominare un tasto che non c e)
  nomina('start', 'org.btnLabel', 1); nomina('start', 'common.save', 1);
  nomina('start', 'floor.title', 2); nomina('start', 'ptile.map', 2); nomina('start', 'ptile.mapImage', 2); nomina('start', 'floor.importMap', 2); nomina('start', 'libstrip.rooms', 2);
  nomina('start', 'discover.label', 3); nomina('start', 'disc.scan', 3); nomina('start', 'common.addSelected', 3);
  nomina('start', 'libstrip.active', 4); nomina('start', 'libstrip.net', 4); nomina('start', 'libstrip.endpoint', 4); nomina('start', 'ptile.net', 4); nomina('start', 'ptile.ports', 4); nomina('start', 'sec.portLayout', 4); nomina('start', 'devtype.apply', 4);
  nomina('start', 'floor.netsSection', 5); nomina('start', 'verify.label', 5);
  nomina('start', 'cable.autoCable', 6); nomina('start', 'common.edit', 6); nomina('start', 'impexp.labels', 6);
  assert.ok(/e\.key==='s'/.test(leggi('src/app.js')) && corpo('it', 'start', 2).includes('Ctrl+S') && corpo('en', 'start', 2).includes('Ctrl+S'), 'Salva con Ctrl+S esiste');
  assert.ok(/id="map-upload"/.test(leggi('netmapper.html')), 'il caricamento della mappa esiste');
  // Generale: Scopri / Verifica (le etichette dei due pulsanti della testata), Topologia, Time Machine
  assert.strictEqual(String(it['discover.label']).trim(), 'Scopri'); assert.strictEqual(String(it['verify.label']).trim(), 'Verifica');
  assert.strictEqual(String(en['discover.label']).trim(), 'Discover'); assert.strictEqual(String(en['verify.label']).trim(), 'Verify');
  nomina('general', 'discover.label', 3); nomina('general', 'verify.label', 3); nomina('general', 'f.topology', 4);
  assert.strictEqual(it['tm.title'], 'Time Machine'); assert.strictEqual(en['tm.title'], 'Time Machine');
  nomina('general', 'tm.list', 6); nomina('general', 'tm.now', 6);
  assert.ok(/e\.key==='s'/.test(leggi('src/app.js')), 'Ctrl+S esiste (scorciatoia in app.js)');
  assert.strictEqual(it['storia.title'], 'Storia'); assert.strictEqual(en['storia.title'], 'History');
  assert.ok(corpo('it', 'general', 5).includes('Storia') && corpo('it', 'general', 5).includes('Ctrl+S') && corpo('en', 'general', 5).includes('History') && corpo('en', 'general', 5).includes('Ctrl+Z'));
  assert.ok(/TASTO DESTRO: crea collegamento/.test(leggi('src/app-pointer.js')), 'il cavo nasce col tasto destro');
  assert.ok(corpo('it', 'general', 2).includes('Tasto destro') && corpo('en', 'general', 2).includes('Right-click'));
  // Rack
  nomina('rack', 'rack.new', 1); nomina('rack', 'rack.onFloor', 1); nomina('rack', 'report.spare', 3); nomina('rack', 'report.l3', 3);
  assert.ok(/e === 'r' \|\| e\.key === 'R'/.test(leggi('src/app.js')) || /e\.key === 'r'/.test(leggi('src/app.js')), 'il tasto R apre il Rack');
  // Dispositivo
  nomina('device', 'devtype.apply', 3); nomina('device', 'verify.label', 4);
  for (const k of ['cty.measured', 'cty.declared', 'cty.derived', 'cty.contradicted', 'cty.undeclared', 'cty.unread']) {
    assert.ok(corpo('it', 'device', 2).includes(it[k]), 'it device: segno «' + it[k] + '»');
    assert.ok(corpo('en', 'device', 2).includes(en[k]), 'en device: segno «' + en[k] + '»');
  }
  // Porta
  nomina('port', 'pnl.misc.addToLag', 2); nomina('port', 'portLive.title', 4); nomina('port', 'portLive.refresh', 4);
  // Cavo: il filtro e la vista Topologia
  assert.ok(corpo('it', 'cable', 4).includes(it['f.topology']) && corpo('en', 'cable', 4).includes(en['f.topology']), 'cavo: la vista Topologia');
  // Assistente: il percorso di configurazione e i pulsanti
  assert.ok(tutto('it', 'ai').includes(it['set.menu'] + ' → ' + it['um.tabAi']), 'it: Impostazioni → Assistente AI');
  assert.ok(tutto('en', 'ai').includes(en['set.menu'] + ' → ' + en['um.tabAi']), 'en: Settings → AI assistant');
  nomina('ai', 'ai.cfgPreview', 2); nomina('ai', 'assistant.explain', 4);
  assert.ok(/e\.key === 'a' \|\| e\.key === 'A'/.test(leggi('src/app.js')), 'il tasto A apre l Assistente');
  // Time Machine
  nomina('time', 'tm.nameBtn', 1); nomina('time', 'tm.back', 2); nomina('time', 'tm.only', 3); nomina('time', 'tm.list', 3); nomina('time', 'tm.restoreShort', 4);
  assert.strictEqual(it['tab.changes'], 'Cambiamenti'); assert.strictEqual(en['tab.changes'], 'Changes');
  assert.ok(corpo('it', 'time', 3).includes(it['tab.changes']) && corpo('en', 'time', 3).includes(en['tab.changes']), 'time: la scheda Cambiamenti');
  assert.ok(corpo('it', 'time', 4).includes(it['storia.tabChanges']) && corpo('it', 'time', 4).includes(it['storia.tabTimeline']) && corpo('it', 'time', 4).includes(it['storia.tabSnapshots']), 'it time: le tre liste che il cestino azzera');
  assert.ok(corpo('en', 'time', 4).includes(en['storia.tabChanges']) && corpo('en', 'time', 4).includes(en['storia.tabTimeline']) && corpo('en', 'time', 4).includes(en['storia.tabSnapshots']), 'en time: le tre liste che il cestino azzera');
});

test('«Mostrami»: ogni tasto punta a un comando dichiarato, con un nome che il punto della Guida nomina davvero, in italiano e in inglese', () => {
  const src = leggi('src/app-guide-show.js');
  const targets = {};
  for (const m of src.matchAll(/^ {2}(\w+):\s+\{ nameKey: '([a-zA-Z.]+)'/gm)) targets[m[1]] = m[2];
  assert.ok(Object.keys(targets).length >= 8, 'i comandi sono dichiarati in src/app-guide-show.js');
  let tasti = 0;
  for (const tp of GUIDE_TOPICS) {
    if (!tp.show) continue;
    for (const [n, ids] of Object.entries(tp.show)) {
      assert.ok(Number(n) >= 1 && Number(n) <= tp.points, tp.id + ': il punto ' + n + ' esiste');
      for (const id of ids) {
        tasti++;
        assert.ok(targets[id], tp.id + ' punto ' + n + ': comando «' + id + '» non dichiarato');
        const k = targets[id];
        assert.ok(_i18nDict.it[k] && _i18nDict.en[k], 'nome mancante in una lingua: ' + k);
        assert.ok(String(_i18nDict.it[k]).trim().length > 0);
        // il tasto accende un comando di cui il punto PARLA, con quel nome fra virgolette (« » / “ ”)
        const itB = _i18nDict.it[guideKey(tp.id, Number(n), 'b')], enB = _i18nDict.en[guideKey(tp.id, Number(n), 'b')];
        assert.ok(itB.includes('«' + String(_i18nDict.it[k]).trim() + '»'), 'it ' + tp.id + ' punto ' + n + ': il testo non nomina «' + String(_i18nDict.it[k]).trim() + '»');
        assert.ok(enB.includes('“' + String(_i18nDict.en[k]).trim() + '”'), 'en ' + tp.id + ' punto ' + n + ': il testo non nomina “' + String(_i18nDict.en[k]).trim() + '”');
      }
    }
  }
  assert.ok(tasti >= 8, 'i «Primi passi» hanno i loro tasti (' + tasti + ')');
  for (const lang of ['it', 'en']) {
    const d = _i18nDict[lang];
    for (const k of ['guide.show', 'guide.show.here', 'guide.show.why', 'guide.show.needNode', 'guide.show.hidden']) assert.ok(d[k], lang + ' ' + k);
    assert.match(d['guide.show'], /\{name\}/); assert.match(d['guide.show.here'], /\{name\}/); assert.match(d['guide.show.why'], /\{name\}.*\{why\}/);
  }
  // i punti d aggancio nella pagina esistono (se un id sparisce, il tasto non troverebbe piu' niente)
  const html = leggi('netmapper.html');
  for (const sel of ['id="btn-org"', 'id="btn-discover"', 'id="btn-drift"', 'id="btn-impexp"', 'id="impexp-dropdown"', 'id="lib-strip"', 'data-val="ambienti"', 'data-val="rack_active"', 'data-i18n="impexp.labels"']) assert.ok(html.includes(sel), 'netmapper.html: ' + sel);
  // non esegue niente: il modulo non scrive nel progetto (niente pushHistory, markDirty, salvataggi)
  assert.ok(!/pushHistory|markDirty|takeSnapshot|saveProject|state\.nodes\.push/.test(src.replace(/\/\/.*$/gm, '')), 'solo lettura sul progetto');
});

test('i pulsanti: «Apri il capitolo» e «Tutti i capitoli» si leggono QUI (niente PDF), «Torna alla guida» riporta all argomento, «Chiudi la guida» torna alla scheda di prima', () => {
  const g = leggi('src/app-guide.js');
  const codice = g.replace(/\/\/.*$/gm, '');
  assert.ok(!/window\.open|_manualUrl|#page=|\/manual\/' \+ _lang/.test(codice), 'la Guida non apre piu il PDF: ne un indirizzo del manuale, ne una finestra nuova');
  assert.ok(/fetch\('\/manual\/chapter\/' \+ lang \+ '\/' \+ encodeURIComponent\(id\)/.test(g), 'il capitolo arriva dalla rotta dei capitoli, lingua della pagina, id codificato');
  assert.ok(/'guide-chapter': \(el\) => \{[\s\S]{0,200}_chapterInfo\(id\)\) _openChapter\(id\)/.test(g), 'si apre solo un capitolo che l indice conosce');
  assert.ok(/'guide-full':\s*\(\) => \{ _view = 'list'/.test(g) && /'guide-back':\s*\(\) => \{ _view = 'topic'/.test(g), 'elenco e ritorno all argomento');
  assert.ok(/'guide-close':\s*\(\) => _back\(\)/.test(g));
  assert.ok(/switchRightTab\(tab && !tab\.hidden \? _prev : 'rack'\)/.test(g), 'torna a dove si era; se quella scheda non c e piu (le Cambiamenti), al Rack');
  assert.ok(/_view = 'topic'; _read = null;\s*\n\s*_loadIndex\(\)/.test(g), 'aprire la scheda riparte sempre dall argomento, mai da un capitolo rimasto a meta');
  assert.ok(/fetch\('\/manual\/index\.json'/.test(g) && g.includes('typeof fetch !== \'function\''), 'l indice dei capitoli si chiede UNA volta, e il DOM finto dei test non ha fetch');
  assert.ok(g.includes("(ch ? _chapterBtnHtml(ch) : '')"), 'senza indice niente pulsante del capitolo (la guida funziona lo stesso)');
  // quando l indice ARRIVA la guida e gia in vista: si aggiunge il pulsante, NON si ridisegna il pannello (staccava dal DOM i pulsanti su cui si stava gia agendo)
  const arrivo = g.slice(g.indexOf('.then((j) =>'), g.indexOf('.catch(() =>'));
  assert.ok(arrivo.includes('_addChapterBtn()') && !arrivo.includes('_draw('), 'l arrivo dell indice non ridisegna');
  assert.ok(/acts\.insertAdjacentHTML\('afterbegin', _chapterBtnHtml\(ch\)\)/.test(g) && g.includes("acts.querySelector('[data-act=\"guide-chapter\"]')"), 'aggiunge in testa, una volta sola');
  assert.ok(/if \(_view !== 'topic'\) return;/.test(g), 'l arrivo dell indice non aggiunge il pulsante dentro l elenco o la lettura');
  // il testo del capitolo arriva mentre si legge: si riempie SOLO il riquadro del testo, e solo se si legge ancora quel capitolo
  const arrivato = g.slice(g.indexOf('function _readArrived'), g.indexOf('registerClickActions({'));
  assert.ok(/_view !== 'read' \|\| !_read \|\| _read\.id !== id/.test(arrivato) && arrivato.includes('.guide-doc') && !arrivato.includes('_draw('), 'una risposta in ritardo non scavalca un altro capitolo ne ridisegna il pannello');
  for (const lang of ['it', 'en']) for (const k of ['guide.openFull', 'guide.back', 'guide.chapterKicker', 'guide.tocTitle', 'guide.tocLead', 'guide.noIndex', 'guide.loading', 'guide.readError']) assert.ok(_i18nDict[lang][k], lang + ' ' + k);
});

test('«Dettagli nel manuale»: ogni punto con una voce punta a una sezione che ESISTE nei due manuali, col titolo che la voce dice (se il capitolo cambia, il numero non puo restare muto)', () => {
  const titoli = (lang, id) => [...fs.readFileSync(path.join(ROOT, 'manual-chapters', lang, id + '.html'), 'utf8').matchAll(/<h3>([\s\S]*?)<\/h3>/g)].map((m) => m[1].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim());
  let voci = 0;
  assert.deepStrictEqual(Object.keys(GUIDE_MORE).sort(), GUIDE_TOPICS.map((x) => x.id).sort(), 'una riga per argomento (anche vuota)');
  for (const [id, punti] of Object.entries(GUIDE_MORE)) {
    const tp = guideTopic(id);
    for (const [n, e] of Object.entries(punti)) {
      voci++;
      const q = id + ' punto ' + n;
      assert.ok(Number.isInteger(+n) && +n >= 1 && +n <= tp.points, q + ': il punto esiste');
      const [cap, nIt, inizioIt, nEn, inizioEn] = e;
      assert.ok(tp.chapters.includes(cap), q + ': il capitolo «' + cap + '» e fra quelli dell argomento (' + tp.chapters.join(', ') + '): cosi il timbro del capitolo vale anche per il tasto');
      const it = titoli('it', cap), en = titoli('en', cap);
      assert.ok(it[nIt - 1] && it[nIt - 1].startsWith(inizioIt), q + ' IT: la sezione ' + nIt + ' di «' + cap + '» dovrebbe iniziare con «' + inizioIt + '», e invece e «' + it[nIt - 1] + '» (il capitolo e cambiato: rileggi l argomento e rifai la voce)');
      assert.ok(en[nEn - 1] && en[nEn - 1].startsWith(inizioEn), q + ' EN: la sezione ' + nEn + ' di «' + cap + '» dovrebbe iniziare con «' + inizioEn + '», e invece e «' + en[nEn - 1] + '»');
      assert.deepStrictEqual(guideMore(id, +n, 'it'), { chapter: cap, section: nIt }); assert.deepStrictEqual(guideMore(id, +n, 'en'), { chapter: cap, section: nEn });
    }
  }
  assert.ok(voci >= 25, 'la maggior parte dei punti ha il suo rimando: ' + voci);
  for (const x of ['constructor', '__proto__', 'nope', undefined, null]) assert.strictEqual(guideMore(x, 1, 'it'), null, String(x));
  assert.strictEqual(guideMore('rack', 99, 'it'), null); assert.strictEqual(guideMore('rack', '__proto__', 'it'), null); assert.strictEqual(guideMore('cable', 1, 'it'), null, 'un punto senza voce non ha il tasto');
});

test('«Dettagli nel manuale» e l indice delle sezioni: il tasto risolve la sezione al clic nella lingua di allora, i titoli dell indice entrano come TESTO, e salta alla sezione col fuoco', () => {
  const g = leggi('src/app-guide.js');
  const codice = g.replace(/\/\/.*$/gm, '');
  assert.ok(/data-act="guide-more" data-point="' \+ i \+ '"/.test(g) && !/data-section="' \+ m/.test(g), 'il tasto porta il NUMERO DEL PUNTO, non la sezione (la sezione dipende dalla lingua e si risolve al clic)');
  assert.ok(/'guide-more':\s*\(el\) => \{[\s\S]{0,240}guideMore\(_topic, i, _lang\(\)\)[\s\S]{0,80}_openChapter\(m\.chapter, m\.section\)/.test(g), 'al clic: guideMore(argomento, punto, lingua) e si apre il capitolo a quella sezione');
  assert.ok(g.includes("_moreRow(tp, i)") && /if \(!guideMore\(tp\.id, i, _lang\(\)\)\) return '';/.test(g), 'senza voce niente tasto');
  const prep = g.slice(g.indexOf('function _prepare'), g.indexOf('function _goSection'));
  assert.ok(prep.includes('b.textContent = h.textContent') && !/innerHTML\s*=\s*[^;]*h\.textContent/.test(prep) && !prep.includes('insertAdjacentHTML'), 'i titoli dell elenco sono testo');
  assert.ok(prep.includes("h.id = 'guide-sec-' + (i + 1)") && prep.includes('hs.length > 1'), 'ogni sezione ha il suo id; l elenco solo se sono piu d una');
  assert.ok(/Number\.isInteger\(k\) && k > 0/.test(g) && /scrollIntoView\(\{ block: 'start' \}\)/.test(g) && /h\.focus\(\{ preventScroll: true \}\)/.test(g), 'numero validato, sezione in cima, fuoco li');
  assert.ok(/_docs\[key\] = _prepare\(html\)/.test(g), 'il capitolo si prepara una volta e si tiene preparato');
  assert.ok(/if \(state === 'ok' && _read\.section\) _goSection\(_read\.section\)/.test(g) && /if \(_read\.section\) _goSection\(_read\.section\)/.test(g), 'sia dal capitolo gia scaricato sia da quello che arriva');
  assert.ok(!/eval\(|new Function/.test(codice));
  for (const lang of ['it', 'en']) {
    for (const k of ['guide.more', 'guide.moreAria', 'guide.sections']) assert.ok(_i18nDict[lang][k], lang + ' ' + k);
    assert.match(_i18nDict[lang]['guide.moreAria'], /\{title\}/);
  }
  const css = leggi('styles/06-panels.css');
  assert.ok(css.includes('.guide-secs') && css.includes('.guide-sec-flash') && /prefers-reduced-motion:reduce\) \{ \.guide-sec-flash \{ animation:none; \} \}/.test(css), 'stili, e con «meno movimento» il lampo non si anima');
});

// ── il manuale: una whitelist di due PDF, mai un percorso preso dall URL ─────────────────────────────────────────────────────────────
function prova(root, urlPath) {
  const { createManualRouter } = require('../server/routes/manual.js');
  const express = require('express');
  const app = express(); app.use(createManualRouter({ root }));
  return new Promise((resolve, reject) => {
    const srv = app.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      http.get({ host: '127.0.0.1', port, path: urlPath }, (res) => {
        const chunks = []; res.on('data', (c) => chunks.push(c));
        res.on('end', () => { srv.close(); resolve({ status: res.statusCode, type: res.headers['content-type'], loc: res.headers.location, disp: res.headers['content-disposition'], cache: res.headers['cache-control'], body: Buffer.concat(chunks).toString('latin1') }); });
      }).on('error', (e) => { srv.close(); reject(e); });
    });
  });
}

test('manuale: la lingua sceglie fra DUE file fissi; il PDF c e → si serve inline; non c e (immagine Docker) → si rimanda al repository pubblico', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-man-'));
  fs.writeFileSync(path.join(dir, 'MANUALE_TECNICO_IT.pdf'), '%PDF-1.4 italiano');
  fs.writeFileSync(path.join(dir, 'TECHNICAL_MANUAL_EN.pdf'), '%PDF-1.4 english');
  let r = await prova(dir, '/manual/it');
  assert.strictEqual(r.status, 200); assert.match(r.type, /application\/pdf/); assert.match(r.disp, /inline; filename="MANUALE_TECNICO_IT\.pdf"/); assert.match(r.body, /italiano/);
  r = await prova(dir, '/manual/en');
  assert.match(r.body, /english/, 'in inglese, il manuale inglese');
  const vuota = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-man-vuota-'));
  r = await prova(vuota, '/manual/en');
  assert.strictEqual(r.status, 302);
  assert.strictEqual(r.loc, 'https://github.com/muttley1973/infranetpro/blob/main/TECHNICAL_MANUAL_EN.pdf', 'senza il file locale: la stessa pagina del repository pubblico');
});

test('manuale: l INDICE dei capitoli si serve (JSON, senza cache) se c e, e non e una lingua: senza file e 404', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-man-idx-'));
  let r = await prova(dir, '/manual/index.json');
  assert.strictEqual(r.status, 404, 'senza manual-index.json: 404, non un redirect al repository');
  fs.writeFileSync(path.join(dir, 'manual-index.json'), JSON.stringify({ version: 1, chapters: { rack: { num: 6 } } }));
  r = await prova(dir, '/manual/index.json');
  assert.strictEqual(r.status, 200); assert.match(r.type, /application\/json/); assert.strictEqual(r.cache, 'no-cache');
  assert.strictEqual(JSON.parse(r.body).chapters.rack.num, 6);
  const src = leggi('server/routes/manual.js');
  assert.ok(src.indexOf("'/manual/index.json'") < src.indexOf("'/manual/:lang'"), 'l indice sta PRIMA della rotta delle lingue');
});

test('manuale: il TESTO di un capitolo si serve solo per lingua e capitolo da liste fisse (le due lingue, gli id dell indice), mai da un percorso', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-man-cap-'));
  fs.mkdirSync(path.join(dir, 'manual-chapters', 'it'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'manual-chapters', 'it', 'rack.html'), '<p>il rack</p>');
  fs.writeFileSync(path.join(dir, 'manual-chapters', 'it', 'orfano.html'), '<p>non nell indice</p>');
  fs.writeFileSync(path.join(dir, 'manual-chapters', 'it', 'api.html'), '<p>api</p>');
  fs.writeFileSync(path.join(dir, 'secret.html'), '<p>fuori</p>');
  let r = await prova(dir, '/manual/chapter/it/rack');
  assert.strictEqual(r.status, 404, 'senza manual-index.json nessun capitolo e noto');
  fs.writeFileSync(path.join(dir, 'manual-index.json'), JSON.stringify({ version: 1, chapters: { rack: { num: 6 }, api: { num: 16 }, 'solo-en': { num: 99 } } }));
  r = await prova(dir, '/manual/chapter/it/rack');
  assert.strictEqual(r.status, 200); assert.match(r.type, /text\/html/); assert.strictEqual(r.cache, 'no-cache'); assert.strictEqual(r.body, '<p>il rack</p>');
  for (const p of ['/manual/chapter/it/orfano', '/manual/chapter/en/rack', '/manual/chapter/fr/rack', '/manual/chapter/IT/rack', '/manual/chapter/it/solo-en',
    '/manual/chapter/it/constructor', '/manual/chapter/it/__proto__', '/manual/chapter/it/..%2F..%2Fsecret', '/manual/chapter/it/%2E%2E%2Fsecret', '/manual/chapter/constructor/rack',
    '/manual/chapter/it/rack.html', '/manual/chapter/it/', '/manual/chapter/it', '/manual/chapter/it/rack/x', '/manual/chapter/it/RACK']) {
    r = await prova(dir, p);
    assert.strictEqual(r.status, 404, p + ' → ' + r.status);
  }
  const src = leggi('server/routes/manual.js');
  assert.ok(src.indexOf("'/manual/chapter/:lang/:id'") < src.indexOf("'/manual/:lang'"), 'prima della rotta delle lingue');
  assert.ok(src.includes('Object.prototype.hasOwnProperty.call(chs, id)') && src.includes('/^[a-z0-9-]{1,40}$/.test(id)'), 'l id e valido E conosciuto dall indice (hasOwnProperty)');
});

test('manuale: ogni capitolo dell indice ha il suo testo in italiano e in inglese, e quel testo e ripulito (niente script, niente on…, niente id che si scontrano con la pagina)', () => {
  const idx = JSON.parse(leggi('manual-index.json'));
  const ids = Object.keys(idx.chapters);
  assert.ok(ids.length >= 20, 'capitoli nell indice');
  for (const lang of ['it', 'en']) {
    const dir = path.join(ROOT, 'manual-chapters', lang);
    assert.deepStrictEqual(fs.readdirSync(dir).sort(), ids.map((i) => i + '.html').sort(), lang + ': un file per capitolo, e nessuno in piu (rigenera con _local/tools/manuali/chapters.js)');
    for (const id of ids) {
      const h = fs.readFileSync(path.join(dir, id + '.html'), 'utf8');
      const doveva = lang + '/' + id;
      assert.ok(h.length > 400 && /<h3>|<p class="lead">/.test(h), doveva + ': ha del testo');
      assert.ok(h.startsWith('<!-- stamp:' + idx.chapters[id].stamp + ' -->\n'), doveva + ': il testo e quello del manuale di adesso (timbro ' + idx.chapters[id].stamp + '): dopo index.js si lancia anche chapters.js');
      assert.ok(!/<\/?(script|style|iframe|object|embed|link|meta|form|input|img|video|audio)\b/i.test(h), doveva + ': niente tag attivi');
      assert.ok(!/\son[a-z]+\s*=/i.test(h) && !/javascript:|data:text|expression\(/i.test(h), doveva + ': niente gestori ne indirizzi attivi');
      assert.ok(!/class="chead"|class="cn"|id="cap-/.test(h), doveva + ': l intestazione e dell indice, non del frammento');
      for (const m of h.matchAll(/href="([^"]*)"/g)) assert.match(m[1], /^https:\/\/[A-Za-z0-9./_-]+$/, doveva + ': solo indirizzi https');
      for (const m of h.matchAll(/\sid="([^"]*)"/g)) assert.ok(m[1].startsWith('m-' + id + '-'), doveva + ': gli id interni sono prefissati col capitolo (' + m[1] + ')');
      for (const m of h.matchAll(/url\(([^)]*)\)/g)) assert.ok(m[1].startsWith('#m-' + id + '-'), doveva + ': i riferimenti agli id sono prefissati (' + m[1] + ')');
      for (const m of h.matchAll(/ style="([^"]*)"/g)) assert.ok(!/[<>&\\]|url|expression|import/i.test(m[1]), doveva + ': stile pulito (' + m[1] + ')');
    }
  }
});

test('manuale: ogni altra lingua o percorso e 404 (niente path traversal: il nome del file non viene mai dall URL)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-man2-'));
  fs.writeFileSync(path.join(dir, 'MANUALE_TECNICO_IT.pdf'), 'x');
  for (const p of ['/manual/fr', '/manual/IT', '/manual/..%2Fserver.js', '/manual/MANUALE_TECNICO_IT.pdf', '/manual/constructor', '/manual/__proto__', '/manual/', '/manual/index.json/x', '/manual/Index.json']) {
    const r = await prova(dir, p);
    assert.ok(r.status === 404, p + ' → ' + r.status);
  }
  const src = leggi('server/routes/manual.js');
  assert.ok(src.includes('Object.freeze({ it:') && src.includes('Object.prototype.hasOwnProperty.call(MANUALS, req.params.lang)'), 'whitelist, con hasOwnProperty (constructor e __proto__ non passano)');
  const srv = leggi('server.js');
  assert.ok(srv.indexOf("require('./server/routes/manual')") > srv.indexOf('auth.register(app)'), 'montata DOPO l auth di sessione: il manuale e per chi usa l app');
});

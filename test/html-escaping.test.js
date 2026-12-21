'use strict';
// ============================================================
// ESCAPING HTML — cricchetto + guardia sullo scanner
// ============================================================
// L'interfaccia è costruita a mano con template literal e `innerHTML`: nessun
// framework escapa al posto nostro. L'invariante «ogni valore interpolato in
// HTML passa da un escaper» regge su più di mille chiamate scritte a mano (1064
// in 36 file, misurate il 2026-08-31), e non era imposta da niente. La cifra
// cresce col prodotto: conta l'ordine di grandezza, non il numero esatto.
// Una dimenticata è una XSS — e l'input NON è solo
// la tastiera dell'operatore: sysName, sysDescr, hostname dei lease DHCP,
// titoli HTTP e nomi dei vicini LLDP arrivano dagli APPARATI, cioè da chiunque
// stia sulla rete che si sta documentando.
//
// Lo scanner sta in tools/html-escape-scan.js (eseguibile a mano per l'elenco:
// `node tools/html-escape-scan.js --list`). Qui ci sono TRE guardie.
//
// ── 1) LO SCANNER MORDE ─────────────────────────────────────────────────────
// La più importante, e la meno ovvia. Lo scanner è EURISTICO: se una modifica
// lo rompesse in direzione permissiva, il cricchetto qui sotto continuerebbe a
// passare — verde per sempre, e cieco. Le fixture fissano il comportamento nei
// due sensi: quello che DEVE essere segnalato e quello che NON deve esserlo.
// Un guard senza questo test protegge sé stesso, non il codice.
//
// ── 2) CRICCHETTO PER FILE ──────────────────────────────────────────────────
// Stessa ricetta di MAX_WIN_REFS: il residuo può solo CALARE. È per FILE e non
// globale per due ragioni. La prima è il messaggio d'errore: dice subito DOVE
// è cresciuto. La seconda è che un tetto unico si lascia erodere — export.js
// da solo pesa 149 (coordinate SVG calcolate, rumore inevitabile) e in un
// totale unico coprirebbe l'aggiunta di un `${d.sysName}` crudo altrove.
//
// ── 3) UN SOLO ESCAPER ──────────────────────────────────────────────────────
// La classe di bug ricorrente del progetto: lo stesso concetto definito due
// volte, le due definizioni divergono, vince quella sbagliata. Al momento della
// scrittura ce n'erano tre: `escapeHTML` (completa), una locale in
// app-dhcp-import.js e due identiche in export.js — queste ultime coprivano 4
// caratteri su 5, fuori l'apice singolo. Nessuna apriva un buco vivo (i loro
// valori finiscono in testo o in attributi con doppi apici), ma è esattamente
// la trappola che si arma da sola: basta che il prossimo riusi quel nome
// dentro un attributo con apici singoli.
// ============================================================
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const scan = require('../tools/html-escape-scan');

const ROOT = path.join(__dirname, '..');

// Scansiona un sorgente sintetico, raccogliendone i builder come farebbe il
// corpus vero (per file).
function scanFixture(lines) {
    const src = Array.isArray(lines) ? lines.join('\n') : lines;
    const builders = scan.collectHtmlBuilders([src]);
    return scan.scanSource(src, builders, 'fixture.js');
}
const countUnproven = (lines) => scanFixture(lines).unproven.length;

// ════════════════════════════════════════════════════════════════════════════
// 1) LO SCANNER MORDE — casi che DEVONO essere segnalati
// ════════════════════════════════════════════════════════════════════════════

test('scanner: valore crudo nel testo → segnalato', () => {
    assert.strictEqual(countUnproven('const h = `<div>${d.sysName}</div>`;'), 1);
});

test('scanner: valore crudo in un attributo → segnalato', () => {
    assert.strictEqual(countUnproven('const h = `<td title="${row.descr}">x</td>`;'), 1);
});

test('scanner: valore crudo passato per una variabile locale → segnalato', () => {
    assert.strictEqual(countUnproven([
        'const nome = d.hostname;',
        'const h = `<b>${nome}</b>`;',
    ]), 1);
});

test('scanner: ramo di || non escapato → segnalato (entrambi i rami finiscono a schermo)', () => {
    assert.strictEqual(countUnproven('const h = `<i>${escapeHTML(a) || d.vendor}</i>`;'), 1);
});

test('scanner: ramo di ternario non escapato → segnalato', () => {
    assert.strictEqual(countUnproven("const h = `<i>${vivo ? d.model : ''}</i>`;"), 1);
});

test('scanner: concatenazione con un valore crudo → segnalato', () => {
    assert.strictEqual(countUnproven("const h = `<i>${'MAC ' + d.mac}</i>`;"), 1);
});

test('scanner: funzione che ritorna una stringa GREZZA non passa per builder', () => {
    // È la regressione che conta: una prima versione della regola compositiva
    // guardava "i 4000 caratteri dopo la definizione" invece del corpo vero, e
    // in un file denso di HTML finiva per promuovere a builder qualunque
    // funzione — anche questa, che ritorna testo non escapato.
    assert.strictEqual(countUnproven([
        "function vendorLabel(d){ return d.vendor || '—'; }",
        'const h = `<td>${vendorLabel(d)}</td>`;',
    ]), 1);
});

test('scanner: un regex con apici non lo desincronizza', () => {
    // `/[",;\n]/` contiene un apice doppio: letto come inizio di stringa, il
    // parser si mangiava il resto del file e i template successivi sparivano —
    // 249 interpolazioni invisibili, quasi tutte in export.js e drawio-export.
    assert.strictEqual(countUnproven([
        'const csv = v => /[",;\\n]/.test(v) ? v : v;',
        'const h = `<div>${d.sysName}</div>`;',
    ]), 1);
});

// ── Il punto cieco dei TEMPLATE ANNIDATI (chiuso il 2026-08-31) ─────────────
// `isProvablySafe` assolve un'interpolazione che sia un template intero, con la
// motivazione che quel template «lo scansiona a parte». Per anni quella frase e'
// stata falsa: `readExpr` inghiottiva il template annidato come testo opaco, le
// sue interpolazioni non erano ne' classificate ne' CONTATE, e un valore a un
// livello di profondita' era invisibile. Queste fixture tengono vera la frase.

test('scanner: valore crudo dentro un template ANNIDATO → segnalato', () => {
    assert.strictEqual(countUnproven(
        'const h = `<div>${`<span>${d.userName}</span>`}</div>`;'
    ), 1);
});

test('scanner: valore crudo in un template annidato dentro un TERNARIO → segnalato', () => {
    assert.strictEqual(countUnproven(
        "const h = `<div>${cond ? `<span>${d.userName}</span>` : ''}</div>`;"
    ), 1);
});

test('scanner: due livelli di annidamento → segnalato lo stesso', () => {
    assert.strictEqual(countUnproven(
        'const h = `<div>${`<i>${`<b>${d.x}</b>`}</i>`}</div>`;'
    ), 1);
});

test('scanner: annidato senza tag propri → segnalato (l\'HTML lo mette il padre)', () => {
    // Il figlio non ha un tag suo, ma finisce dentro l'HTML del padre: il flag
    // «sono dentro HTML» si eredita, altrimenti ogni `.map(x => `${x.nome}`)`
    // resterebbe fuori dal conto.
    assert.strictEqual(countUnproven(
        "const h = `<ul>${items.map(i => `${i.nome}`).join('')}</ul>`;"
    ), 1);
});

test('scanner: un template annidato in un contesto NON html resta fuori', () => {
    assert.strictEqual(countUnproven('const q = `SELECT ${`${x}`}`;'), 0);
});

test('scanner: un apostrofo in un commento non fa sparire il template che segue', () => {
    // Il codice e i commenti sono in italiano: dentro un'interpolazione che
    // contiene un blocco (`${items.map(i => { … })}`) un solo `'` apriva una
    // stringa e mangiava il resto dell'espressione — template annidato incluso.
    const conApostrofo = [
        'const h = `<ul>${items.map(i => {',
        "    // un apostrofo solo: l'invariante",
        '    return `<li>${i.nome}</li>`;',
        "}).join('')}</ul>`;",
    ];
    const senzaApostrofo = [
        'const h = `<ul>${items.map(i => {',
        '    // nessun apostrofo qui',
        '    return `<li>${i.nome}</li>`;',
        "}).join('')}</ul>`;",
    ];
    // Stesso codice, stesso esito: il commento non deve contare.
    assert.strictEqual(countUnproven(conApostrofo), countUnproven(senzaApostrofo));
    assert.strictEqual(scanFixture(conApostrofo).interpolations,
        scanFixture(senzaApostrofo).interpolations);
    assert.strictEqual(countUnproven(conApostrofo), 1);
});

// ════════════════════════════════════════════════════════════════════════════
// 1-bis) LO SCANNER NON ABBAIA A VUOTO — casi che NON vanno segnalati
// ════════════════════════════════════════════════════════════════════════════

test('scanner: escapeHTML esplicito → pulito', () => {
    assert.strictEqual(countUnproven('const h = `<div>${escapeHTML(d.sysName)}</div>`;'), 0);
});

test('scanner: alias locale dell\'escaper → pulito', () => {
    assert.strictEqual(countUnproven([
        'const esc = s => escapeHTML(String(s == null ? "" : s));',
        'const h = `<div>${esc(d.sysName)}</div>`;',
    ]), 0);
});

test('scanner: alias importato dell\'escaper → pulito', () => {
    assert.strictEqual(countUnproven([
        "import { escapeHTML as esc } from './app-util.js';",
        'const h = `<div>${esc(d.hostname)}</div>`;',
    ]), 0);
});

test('scanner: stringa i18n → pulito (viene dal dizionario, non dalla rete)', () => {
    assert.strictEqual(countUnproven("const h = `<div>${t('pnl.title')}</div>`;"), 0);
});

// ── I PARAMETRI di t() non vengono dal dizionario ────────────────────────────
// La frase si', i valori no: `lib/i18n.js` li infila al posto di `{nome}` con una regex,
// senza escapare. `t('pnl.misc.openOn', {ip: n.ip})` dentro `data-tip="…"` era una XSS
// memorizzata, e lo scanner la assolveva perche' dava per sicura OGNI chiamata t().
test('scanner: parametro CRUDO di t() dentro un attributo → segnalato (la XSS di data-tip)', () => {
    assert.strictEqual(countUnproven(
        "const h = `<a data-tip=\"${t('pnl.misc.openOn',{label:def.label,ip:autoIp||'?'})}\">x</a>`;"), 1);
});

test('scanner: parametro crudo di t() nel testo → segnalato', () => {
    assert.strictEqual(countUnproven("const h = `<b>${t('pnl.misc.open',{label:def.label})}</b>`;"), 1);
});

test('scanner: parametro in forma shorthand → segnalato (`{ip}` è una lettura di `ip`)', () => {
    assert.strictEqual(countUnproven("const h = `<b>${t('dhcp.seenLease',{ip})}</b>`;"), 1);
});

test('scanner: UN parametro crudo fra tanti puliti basta a segnalare la chiamata', () => {
    assert.strictEqual(countUnproven(
        "const h = `<b>${t('k',{n:3,lbl:escapeHTML(a),ip:n.ip})}</b>`;"), 1);
});

test('scanner: i parametri di _dt(chiave, ripiego, {…}) si guardano, il ripiego no', () => {
    assert.strictEqual(countUnproven("const h = `<b>${_dt('k','Trovati {n}',{n:count})}</b>`;"), 1,
        'il parametro crudo è segnalato');
    assert.strictEqual(countUnproven("const h = `<b>${_dt('k','Scansione…')}</b>`;"), 0,
        'il ripiego è testo scritto a mano: non è un parametro');
});

test('scanner: secondo argomento che non è un letterale di oggetto → segnalato (non si legge)', () => {
    assert.strictEqual(countUnproven("const h = `<b>${t('k', vars)}</b>`;"), 1);
    assert.strictEqual(countUnproven("const h = `<b>${t('k', {...vars})}</b>`;"), 1);
});

test('scanner: parametri provati sicuri → pulito', () => {
    // escaper sul parametro, numero esplicito, .length, letterale, o la frase INTERA escapata
    assert.strictEqual(countUnproven("const h = `<b>${t('k',{ip:escapeHTML(n.ip)})}</b>`;"), 0);
    assert.strictEqual(countUnproven("const h = `<b>${t('k',{n:Number(x)})}</b>`;"), 0);
    assert.strictEqual(countUnproven("const h = `<b>${t('k',{n:items.length,sep:' · '})}</b>`;"), 0);
    assert.strictEqual(countUnproven("const h = `<b>${escapeHTML(t('k',{ip:n.ip}))}</b>`;"), 0);
    assert.strictEqual(countUnproven("const h = `<b>${t('k')}</b>`;"), 0);
});

test('scanner: un template dentro un parametro lo scandisce comunque (nessun livello cieco)', () => {
    assert.strictEqual(countUnproven("const h = `<b>${t('k',{x:`<i>${n.name}</i>`})}</b>`;"), 1);
    assert.strictEqual(countUnproven("const h = `<b>${t('k',{x:`<i>${escapeHTML(n.name)}</i>`})}</b>`;"), 0);
});

test('scanner: numeri e .length → pulito', () => {
    assert.strictEqual(countUnproven('const h = `<span>${n.ports.length}</span>`;'), 0);
});

test('scanner: ternario fra letterali → pulito, e la CONDIZIONE non conta', () => {
    // La condizione non finisce nell'output: chiederle l'escape sarebbe rumore.
    assert.strictEqual(countUnproven("const h = `<i class=\"${d.sysName ? 'on' : 'off'}\"></i>`;"), 0);
});

test('scanner: map+join di template annidati → pulito (i pezzi li scansiona lui)', () => {
    assert.strictEqual(countUnproven(
        "const h = `<ul>${items.map(x => `<li>${escapeHTML(x)}</li>`).join('')}</ul>`;"
    ), 0);
});

test('scanner: builder HTML dello stesso file → pulito (regola compositiva)', () => {
    assert.strictEqual(countUnproven([
        'function rigaHtml(d){ return `<tr><td>${escapeHTML(d.ip)}</td></tr>`; }',
        'const h = `<table>${rigaHtml(d)}</table>`;',
    ]), 0);
});

test('scanner: template ARGOMENTO di un escaper → pulito (lo escapa chi lo contiene)', () => {
    // La discesa nei template annidati non deve entrare qui dentro: quel
    // template esce gia' protetto dalla chiamata che lo avvolge.
    assert.strictEqual(countUnproven(
        'const h = `<div t="${escapeHTML(`VLAN ${v} — ${nome}`)}">x</div>`;'
    ), 0);
});

test('scanner: template ARGOMENTO di un builder → pulito (il rosso scatta nel builder)', () => {
    // Un argomento e' un INGRESSO di una funzione il cui corpo lo scanner
    // gia' controlla: se quel builder interpolasse il parametro crudo, il
    // rilievo comparirebbe a casa sua. E' la stessa regola compositiva dei
    // valori di ritorno, e allinea i template al trattamento che gli argomenti
    // NON template hanno sempre avuto (non contano come interpolazione).
    assert.strictEqual(countUnproven([
        'function intestazione(t){ return `<h3>${escapeHTML(t)}</h3>`; }',
        'const h = `<div>${intestazione(`${node.name} — ${label}`)}</div>`;',
    ]), 0);
});

test('scanner: t() NON escapa i suoi parametri → il valore dentro va segnalato', () => {
    // `t('k', {n: …})` sostituisce {n} nella stringa del dizionario SENZA
    // escaparla: una funzione i18n non e' un escaper, e non deve diventarlo
    // per sbaglio quando si esclude la discesa negli argomenti altrui.
    assert.strictEqual(countUnproven(
        "const h = `<div>${t('k', {n: `<b>${found}</b>`})}</div>`;"
    ), 1);
});

test('scanner: il corpus non è vuoto (il cricchetto non è vacuo)', () => {
    // Se un refactor spostasse i file o rompesse il parser, `unproven` andrebbe
    // a zero e tutti i tetti passerebbero: verde per il motivo sbagliato.
    const { interpolations, unproven, files } = scan.scanCorpus();
    assert.ok(files.length >= 100, `corpus troppo piccolo: ${files.length} file`);
    assert.ok(interpolations > 2000, `interpolazioni HTML = ${interpolations}: lo scanner non sta leggendo il frontend`);
    assert.ok(unproven.length > 0, 'zero residuo: sospetto, lo scanner ha smesso di guardare');
});

// ════════════════════════════════════════════════════════════════════════════
// 2) CRICCHETTO PER FILE
// ════════════════════════════════════════════════════════════════════════════
// Come abbassarli: bonifica un file (avvolgi in escapeHTML, o estrai un
// builder), rilancia `node tools/html-escape-scan.js` e riporta qui il numero
// nuovo. Il test stampa da solo i file scesi. Alzare un tetto è ammesso solo
// con una RAGIONE scritta accanto alla riga — come si fa con MAX_WIN_REFS.
//
// Cosa c'è dentro, in ordine di peso: coordinate SVG calcolate (export.js),
// identificatori generati (`n.id`, `l.id`, `pid`), contatori di ciclo, e
// soprattutto PARAMETRI DI FUNZIONE (`label`, `icon`, `col`) — che uno scanner
// senza analisi interprocedurale non può risolvere nemmeno quando il chiamante
// passa un valore già escapato. Sono «non dimostrati», non «sbagliati».
// ⚠️ RIBASATI IL 2026-08-31, e non per una regressione: lo scanner ha smesso di
// essere CIECO su due punti, e i tetti sono saliti di conseguenza.
//
//   ① I TEMPLATE ANNIDATI non venivano guardati. `isProvablySafe` assolveva
//      un'interpolazione che fosse un template scrivendo «scansionato a parte»,
//      e quella scansione non esisteva: un valore a UN livello di profondita'
//      era invisibile — e nemmeno CONTATO.
//   ② I COMMENTI dentro un'espressione desincronizzavano il parser: un solo
//      apostrofo in un `//` italiano apriva una stringa e faceva sparire il
//      template che seguiva.
//
// Misurato sulle STESSE sorgenti, per isolare il cambio dello scanner dal codice:
// interpolazioni contate **3810 → 4922**, residuo **624 → 788**. Quei 164 non
// sono peggiorati oggi: erano li' e non si vedevano. Sette rilievi risultano
// invece assorbiti, tutti legittimi — con i commenti gestiti, `readRhs` risolve
// l'assegnazione intera e la regola del `.join()` diventa applicabile *perche'*
// adesso i pezzi che unisce vengono davvero scansionati.
//
// Delle 160 voci emerse, UNA sola meritava una correzione invece di un tetto:
// `spec.stackMemberId` nella lista membri dello stack, ora escapato come il nome
// che gli sta accanto (src/app-properties-node.js). Le altre sono numeri, id
// generati, frammenti gia' controllati dove nascono, o il limite dichiarato dello
// scanner sui parametri di funzione.
const CAPS = {
    // +4 (16/11): la diagonale dello spanning-tree su una porta bloccata nel rack del dossier.
    // Sono NUMERI — le coordinate dei due vertici e lo spessore, via `.toFixed()`, dalla geometria
    // pura del LED; nessun testo le attraversa, come le altre coordinate di questo export.
    // −32 (12/12): la cornice del rack (intestazione, guide e numerazione delle U) è passata a lib/rack-rear-svg.js, condivisa col retro; i suoi residui sono lì sotto.
    'export.js': 121,
    // +5 (16/11): la diagonale dello spanning-tree su una porta bloccata (`_stpDiag`). Sono
    // NUMERI — le quattro coordinate dei due vertici e lo spessore passano da `_n()`
    // (arrotondamento a 0.01) e vengono dalla geometria pura della porta; l'id e il parent
    // passano da `_escXml`. Nessun testo di nessuno le attraversa. Stessa natura e stessa
    // ragione dei residui qui sotto: lo scanner non sa che `_n` è il number-prover di questo file.
    'lib/drawio-export.js': 26,
    // La mappa inter-sede del dossier (2.11). I 25 residui sono NUMERI, tutti:
    // le coordinate passano da `_n()` — arrotondamento a 0.01 — e la misura del
    // viewBox da `W`/`H`, che vengono dal layout puro (lib/inter-site-layout.js,
    // sotto test). Nessun testo di nessuno le attraversa. Ciò che è TESTO passa
    // invece da `_esc`, cioè dall'escaper XML condiviso, e lo scanner lo prova.
    // La CARTA geografica (buildInterSiteGeoMapSvg) aggiunge altri 47, della stessa
    // natura e per la stessa ragione: le coordinate dei puntini, delle linee del
    // reticolo e della barra della scala passano tutte da `_n()`, e vengono dal
    // layout puro (lib/inter-site-geo.js, sotto test). I nomi delle sedi e i numeri
    // dei gradi sono TESTO, e passano da `_esc`: lo scanner lo prova, non sta nei 72.
    'lib/inter-site-svg.js': 72,
    // Il retro del rack nel PDF (lib/rack-rear-svg.js), stessa natura e stessa ragione di lib/inter-site-svg.js qui sopra: i 103 residui sono NUMERI (le
    // coordinate, le larghezze e i raggi passano da `_n()`, arrotondamento a 0.01, e vengono dalla geometria pura del rack e dalle tavole in millimetri
    // dei connettori) e COSTANTI (i colori delle tavole `CLASS_PAINT`/`FEED_COLORS`/`OUTLET_COLOR`, la tacca dello stato SNMP che prima di entrare
    // passa da un controllo «colore esadecimale»). Ogni TESTO che viene dal progetto (nome del rack, degli apparati, dei PDU) passa da `_esc`,
    // cioè dall'escaper XML condiviso (lib/xml-escape.js): lo scanner lo prova, non sta nei 103. Un test (rack-rear-svg) prova che un nome ostile non esce.
    'lib/rack-rear-svg.js': 103,
    // Il retro del rack (src/app-rear-view.js). I tre residui sono `${powerConnectorSvg(...)}` (gli ingressi, e il cavo d'ingresso di una PDU) e
    // `${rearConnectorSvg(...)}` (console, USB, ventole): COSTANTI dei loro moduli (tavole congelate), scelte per il tipo del
    // connettore; tutto cio' che viene dal progetto (id, nome, watt, tipo) passa da escapeHTML.
    'src/app-rear-view.js': 3,
    // Il frontale di un telaio modulare (src/app-chassis-view.js). L'unico residuo e' `${units}`: l'HTML delle porte, che questa foglia riceve
    // da CHI CHIAMA (`mkUnit` = `_chassisPortUnit` in app-render-core.js, dove id, numeri e suggerimenti passano da escapeHTML); i banchi che
    // ci avvolge sono costanti. Il resto (indici, tipo di slot, nome) passa da escapeHTML.
    'src/app-chassis-view.js': 1,
    // La libreria del retro (src/app-rear-library.js): l'unico residuo e' `${g.svg(ty)}` — il disegno, una COSTANTE delle tavole congelate
    // di lib/power-connector.js e lib/rear-connector.js; il resto (token, nomi, misure) passa da escapeHTML.
    'src/app-rear-library.js': 1,
    'src/app-audit.js': 3,
    'src/app-auth.js': 6,
    // L'unico residuo e' `${c}` nelle intestazioni dell'anteprima CSV, dove `c`
    // scorre un ARRAY DI LETTERALI scritto due righe sopra ('name','hostname',…).
    // I dati del file caricato — quelli si' non fidati — passano da escapeHTML().
    'src/app-csv-import.js': 1,
    'src/app-discovery.js': 14,
    'src/app-drift-adopt.js': 3,
    'src/app-drift.js': 15,
    'src/app-hypervisor.js': 9,
    'src/app-integrations.js': 17,
    // Sedi e collegamenti (2.11, layer multi-sede). Tutto cio' che arriva
    // dall'utente o dal server passa da escapeHTML(), e le coordinate SVG da
    // Number(): questi sette residui sono composizione, che lo scanner non
    // risolve per costruzione.
    //   · `interSiteEdgePath(e)` costruisce "M x y Q .. L .." da numeri gia'
    //     arrotondati in lib/inter-site-layout.js (sotto test): nessun testo di
    //     nessuno lo attraversa;
    //   · `_siteOptions`/`_projectOptions`/`_deviceOptions` sono .map(_opt) e
    //     concatenazioni, e _opt e' un builder riconosciuto che escapa valore ed
    //     etichetta (le sole altre stringhe sono le `<optgroup label>`, escapate
    //     a mano) — ma una funzione che RITORNA una concatenazione non contiene
    //     un template HTML, quindi non entra nell'elenco dei builder;
    //   · `_renderBody()` e `_deviceStatus()` ritornano il risultato di un'ALTRA
    //     builder (rispettivamente la render della scheda e un helper `hint` che
    //     escapa il testo): non contengono un template HTML in proprio, quindi
    //     restano fuori dall'elenco dei builder pur non emettendo mai testo crudo;
    //   · `drop` e' una variabile che tiene un template gia' scansionato.
    'src/app-inter-site.js': 19,
    'src/app-l3.js': 9,
    // −4 (2026-10-16, da 9): la riga Management e il suo elenco di protocolli hanno smesso di
    // interpolare `p.id`/`p.label` e le frasi di t() crude (v. I18N_CAPS), e la riga ha ripreso
    // `_mgmtProtoOptionsHtml` invece di riscriverla.
    'src/app-management.js': 5,
    'src/app-panel-skin.js': 3,
    'src/app-pdu-connection.js': 2,
    'src/app-popup.js': 19,
    'src/app-ports.js': 2,
    'src/app-properties-floor.js': 13,
    // −3 (2.10.1, da 15): la sezione VLAN del pannello cavo e' stata riscritta e i
    // valori che finiscono dentro style="…" e value="…" — colore del pallino, colore
    // della provenienza, VLAN dichiarata e mostrata, id del link — ora passano
    // dall'escaper invece di essere interpolati crudi. Il colore arriva dal color
    // picker dell'utente: era il piu' esposto dei quattro.
    // −2 (2.11.3, da 57): il cricchetto chiedeva da un po' di stringere questo tetto —
    // la riga «Stato» era passata alla notazione unica e due interpolazioni non provate
    // se n'erano andate con i badge a fondo pieno. Un tetto lasciato largo e' spazio
    // libero per una regressione: si abbassa appena lo strumento lo dice.
    // +1 (2026-10-16, da 55): `_summaryBits.join(' · ')` unisce pezzi che contengono t() con
    // parametri (lunghezze e indici del cavo: numeri). Prima la chiamata t() era assolta per
    // definizione; ora i parametri si provano e questi non sono dimostrabili numerici.
    'src/app-properties-link.js': 31,
    'src/app-properties-node-devices.js': 86,
    // −3 (2.10.1, da 49): la riga del gruppo LAG ha guadagnato il campo VLAN del
    // bundle, e nel farlo i quattro `data-gid` di quella riga sono passati
    // dall'escaper. Non e' cosmesi: per un LAG scoperto via SNMP il gid e'
    // costruito dal nome dell'apparato, cioe' testo che arriva dalla rete e
    // finiva crudo dentro un attributo.
    // +2 (2026-10-16, da 71): `_ppPreview` e il ternario sul conteggio porte di un device a piu'
    // porte portano t() con parametri NUMERICI (da/a della numerazione, `_fpc`); stessa causa di
    // app-properties-link.js. Nessuno di questi valori e' testo che arriva da fuori.
    'src/app-properties-node.js': 62,
    'src/app-properties-port.js': 31,
    // +1 (2026-10-17, da 16): `bits.join(' · ')` in `_preview`, il riassunto a destra di ogni fisarmonica della
    // scheda VM. Unisce pezzi GIA' costruiti ai punti di chiamata: il testo che arriva dall'utente (ruolo, hostname,
    // IP, MAC, responsabile, vCPU/RAM/disco) passa da `_esc`, e il resto sono frasi di t() con parametri numerici
    // o gia' scappati. Lo scanner non segue un array che arriva da un parametro, quindi non puo' dimostrarlo —
    // stessa causa e stessa forma di `_summaryBits.join(' · ')` in app-properties-link.js. Il test e2e «Scheda VM:
    // frecce…» prova il caso peggiore: un ruolo con markup resta testo, nessun elemento, nessun codice eseguito.
    // 1: `phone`, il numero di un fornitore gia' passato da escapeHTML dentro un <a href="tel:…">: il collegamento si compone solo con le cifre (lib/support.js `dialHref`).
    'src/app-support.js': 1,
    'src/app-properties-vm.js': 17,
    'src/app-properties.js': 15,
    // +1: `${powerOutletSvg(type)}`, la forma di una presa del PDU. E' una COSTANTE delle tavole di lib/power-outlet.js: il tipo sceglie il
    // disegno e non entra nella stringa (fuori elenco = niente).
    'src/app-render-core.js': 39,
    'src/app-shared-segment.js': 20,
    'src/app-snmp.js': 2,
    'src/app-spare.js': 8,
    'src/app-topology-crawl.js': 4,
    'src/app-topology-discover.js': 1,
    // +1 (2.10.1): `${CABLE_VLAN_UNKNOWN}` nella pillola «VLAN non rilevata» della
    // legenda. È una COSTANTE esportata da src/app-link-color.js (un hex scritto nel
    // sorgente), non un valore che arriva da fuori — lo scanner non risolve gli import
    // e non può dimostrarlo. Avvolgerla in escapeHTML() fingerebbe un rischio che non
    // c'è; le `${col}` accanto, già sotto il tetto, sono dato UTENTE e quindi più
    // esposte di questa.
    'src/app-topology-overlay.js': 10,
    'src/app-vlan-autopoll.js': 19,
    'src/app-wifi.js': 24,
    // −2 (2.11.3, da 3): il badge di stato-di-prova del cavo è stato RITIRATO, e con
    // lui le sue due interpolazioni non provate — `${badgeInk(m.color)}` e `${m.color}`.
    // ⭐ Vale la pena dire come si chiude una deroga: la nota precedente spiegava
    // perché quelle due fossero sicure pur non essendo dimostrabili (`badgeInk`
    // ritornava uno di due letterali, e lo scanner non fa analisi interprocedurale).
    // Una deroga motivata resta comunque una deroga: il modo migliore di chiuderla
    // non è dimostrarla, è che sparisca il codice che la chiedeva.
    // Tag (21/12): sono PEZZI DI HTML composti qui accanto (menu, righe, pallino, campo, riga delle Impostazioni), che lo
    // scanner non segue fra funzioni e ternari. Ogni valore che ci entra passa da escapeHTML dove il pezzo nasce, e il
    // colore di un tag e' normalizzato a #rrggbb (lib/tags.js).
    'src/app-tags.js': 7,
    'src/app.js': 1,
};

// ── I parametri di t() hanno il LORO cricchetto ─────────────────────────────
// Fino al 2026-10-16 lo scanner assolveva ogni chiamata t()/_dt()/… «perche' il testo viene
// dal dizionario»: vero per la frase, falso per i valori che `lib/i18n.js` ci infila senza
// escape. Una XSS memorizzata (`t('pnl.misc.openOn', {ip: n.ip})` in un attributo) ci e'
// passata sotto. Ora i parametri si provano uno per uno (`i18nParamsSafe`).
//
// Tetto SEPARATO e non sommato a CAPS: il residuo di questa classe e' fatto quasi tutto di
// CONTATORI calcolati dal motore (`{n: tot.orphan}`), che lo scanner non sa dimostrare
// numerici — fonderlo con CAPS avrebbe allargato di 38 i tetti storici, cioe' lasciato spazio
// libero a una regressione di tutt'altra specie. Qui ogni file ha il suo numero ESATTO: un
// parametro nuovo che porta TESTO (un nome, un indirizzo, una descrizione) lo fa salire e
// il test lo dice. Le strade: `escapeHTML(t(…))` sulla frase intera, oppure
// `{ip: escapeHTML(n.ip)}` sul parametro; per un contatore, `Number(x)` lo prova.
const I18N_EXPR = /^(t|tf|_dt|_t|tHtml|tt)\(/;
const I18N_CAPS = {
    'src/app-discovery.js': 1,          // `{total: data.total}`: contatore del server, + un template gia' scandito
    'src/app-drift.js': 4,              // `{n: …}` conteggi della Verifica
    'src/app-l3.js': 7,                 // `{n: tot.orphan}` & co: totali dell'audit L3
    'src/app-port-desc.js': 3,          // `{d: rep.described, p: rep.ports…}`: conteggi del report
    'src/app-ports.js': 2,
    'src/app-properties-floor.js': 6,   // `{n: u.usedCount}` & co + `{vid}` (numero di VLAN)
    'src/app-properties-link.js': 2,
    'src/app-properties-node.js': 3,    // contatori + `{when: lastOkStr}` (toLocaleString di una data)
    'src/app-shared-segment.js': 1,
    'src/app-snmp.js': 2,
    'src/app-spare.js': 5,
    'src/app-topology-crawl.js': 1,
};

test('cricchetto: i parametri di t() — nessun file ne ha di non provati oltre il suo tetto', () => {
    const { unproven } = scan.scanCorpus();
    const byFile = new Map();
    for (const u of unproven) if (I18N_EXPR.test(u.expr)) byFile.set(u.file, (byFile.get(u.file) || 0) + 1);
    const cresciuti = [];
    for (const [file, n] of byFile) {
        const cap = I18N_CAPS[file] || 0;
        if (n > cap) {
            const righe = unproven.filter(u => u.file === file && I18N_EXPR.test(u.expr));
            cresciuti.push(`  ${file}: ${n} > ${cap}  (+${n - cap})\n` +
                righe.map(u => `      riga ${u.line}: \${${u.expr.slice(0, 100)}}`).join('\n'));
        }
    }
    assert.strictEqual(cresciuti.length, 0,
        't() mette i parametri nel testo SENZA escape: un valore non provato sopra il tetto:\n' + cresciuti.join('\n') +
        '\n\n  Escapa la frase intera — escapeHTML(t(…)) — oppure il parametro; un numero: Number(x).\n' +
        '  Se è davvero sicuro, spiega perché e alza il tetto in I18N_CAPS.');
    const scesi = Object.keys(I18N_CAPS)
        .filter(f => (byFile.get(f) || 0) < I18N_CAPS[f])
        .map(f => `${f}: ${byFile.get(f) || 0} < ${I18N_CAPS[f]}`);
    if (scesi.length) console.log(`[ratchet] escaping t(), tetti da abbassare → ${scesi.join(' · ')}`);
});

test('cricchetto: nessun file supera il suo tetto di interpolazioni non provate', () => {
    // Le chiamate t() hanno il loro tetto (sopra): qui restano le interpolazioni di sempre.
    const unproven = scan.scanCorpus().unproven.filter(u => !I18N_EXPR.test(u.expr));
    const byFile = new Map();
    for (const u of unproven) byFile.set(u.file, (byFile.get(u.file) || 0) + 1);

    const cresciuti = [];
    for (const [file, n] of byFile) {
        const cap = CAPS[file] || 0;
        if (n > cap) {
            // Si elencano TUTTE le interpolazioni non provate del file, non «le
            // ultime n-cap»: senza una linea di base non si sa quale sia quella
            // nuova, e indicare righe a caso manderebbe a caccia di fantasmi.
            const righe = unproven.filter(u => u.file === file);
            cresciuti.push(`  ${file}: ${n} > ${cap}  (+${n - cap})\n` +
                `    tutte le non provate del file — la nuova è fra queste:\n` +
                righe.slice(0, 25).map(u => `      riga ${u.line}: \${${u.expr.slice(0, 80)}}`).join('\n') +
                (righe.length > 25 ? `\n      …e altre ${righe.length - 25}` : ''));
        }
    }
    assert.strictEqual(cresciuti.length, 0,
        'interpolazioni in HTML non dimostrate sicure, sopra il tetto:\n' + cresciuti.join('\n') +
        '\n\n  Avvolgi il valore in escapeHTML(), oppure — se è davvero sicuro — spiega perché\n' +
        '  e alza il tetto in test/html-escaping.test.js. Elenco completo:\n' +
        '      node tools/html-escape-scan.js --list');

    // Promemoria non bloccante: quando un file cala, stringi il tetto.
    const scesi = Object.keys(CAPS)
        .filter(f => (byFile.get(f) || 0) < CAPS[f])
        .map(f => `${f}: ${byFile.get(f) || 0} < ${CAPS[f]}`);
    if (scesi.length) console.log(`[ratchet] escaping, tetti da abbassare → ${scesi.join(' · ')}`);
});

// ════════════════════════════════════════════════════════════════════════════
// 3) UN SOLO ESCAPER
// ════════════════════════════════════════════════════════════════════════════

test('escaping: nel frontend esiste UNA sola definizione di escape HTML', () => {
    // Firma di un escaper: un replace su una classe di caratteri che contiene
    // sia & sia < (chi ne cita uno solo sta facendo altro).
    const FIRMA = /replace\(\s*\/\[[^\]]*&[^\]]*<[^\]]*\]/;
    // Variante a catena: .replace(/&/g, …).replace(/</g, …)
    const FIRMA_CATENA = /replace\(\s*\/&\/g[^)]*\)\s*\.\s*replace\(\s*\/<\/g/;

    const trovati = [];
    for (const rel of scan.corpusFiles()) {
        const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
        const code = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
        if (FIRMA.test(code) || FIRMA_CATENA.test(code)) trovati.push(rel);
    }

    // app-util.js = l'escaper HTML condiviso.
    // xml-escape.js = l'escaper XML condiviso: escape COMPLETO sui 5 caratteri,
    //   entità XML (&apos; invece di &#39;). Concetto diverso da quello HTML, e
    //   legittimamente separato — ma UNO SOLO anche lui. Stava dentro
    //   `lib/drawio-export.js` finché il formato XML che uscivamo era uno; col
    //   secondo (l'SVG della mappa inter-sede nel dossier, 2.11) è diventato un
    //   modulo invece di una seconda copia identica. Lo consumano drawio-export
    //   e inter-site-svg.
    assert.deepStrictEqual(trovati.sort(), ['lib/xml-escape.js', 'src/app-util.js'],
        'è comparsa una nuova definizione di escape. Usa escapeHTML di src/app-util.js\n' +
        '  (o importalo con un alias): due definizioni dello stesso concetto divergono,\n' +
        '  e vince sempre quella incompleta.');
});

test('escaping: escapeHTML neutralizza tutti e cinque i caratteri', () => {
    // Si prova l'implementazione VERA, estratta dal file ed eseguita: una copia
    // riscritta qui proverebbe soltanto che so scrivere due volte la stessa
    // regex. app-util.js è ESM e non si può `require` da qui, quindi si isola
    // la funzione e la si compila.
    const src = fs.readFileSync(path.join(ROOT, 'src', 'app-util.js'), 'utf8');
    const from = src.indexOf('export function escapeHTML');
    assert.ok(from >= 0, 'escapeHTML non è più dichiarata in src/app-util.js');
    const body = src.slice(from, src.indexOf('/** ID univoco', from)).replace('export ', '');
    const escapeHTML = new Function(`${body}; return escapeHTML;`)();

    assert.strictEqual(escapeHTML('<img src=x onerror=\'alert(1)\'>'),
        '&lt;img src=x onerror=&#39;alert(1)&#39;&gt;');
    // Uscita ESATTA per ciascuno dei cinque. Non «non contiene il carattere»:
    // per la & sarebbe falso comunque, visto che &amp; una & ce l'ha dentro.
    const ATTESI = { '&': 'x&amp;y', '<': 'x&lt;y', '>': 'x&gt;y', '"': 'x&quot;y', "'": 'x&#39;y' };
    for (const [ch, atteso] of Object.entries(ATTESI)) {
        assert.strictEqual(escapeHTML(`x${ch}y`), atteso, `escapeHTML sbaglia su ${ch}`);
    }
    // Null/undefined non devono diventare la stringa "null"/"undefined".
    assert.strictEqual(escapeHTML(null), '');
    assert.strictEqual(escapeHTML(undefined), '');
});

// ── La regola del `.join(` — stretta alla FORMA (08/09) ─────────────────────
// Era una regola-PAROLA: bastava che l'espressione contenesse `.join(` da qualche
// parte. Misurato (§62) assolveva 123 interpolazioni, di cui 77 solo perché
// fermava la DISCESA dentro i template uniti. Le prove qui sotto girano nei DUE
// versi — cosa deve passare e cosa NON deve — perché una regola che assolve
// troppo e una che assolve troppo poco si scrivono uguale finché non le provi.
test('join: un array GREZZO unito è segnalato (la vecchia regola-parola lo assolveva)', () => {
    assert.strictEqual(countUnproven('const h = `<b>${names.join(", ")}</b>`;'), 1);
});

test('join: `.map(<template>).join()` resta pulito — i pezzi li scandisce lo scanner', () => {
    assert.strictEqual(countUnproven('const h = `<ul>${xs.map(x => `<li>${escapeHTML(x)}</li>`).join("")}</ul>`;'), 0);
});

test('join: `.map(<builder>)` passato per NOME è la stessa cosa scritta senza parentesi', () => {
    assert.strictEqual(countUnproven([
        'const riga = (d) => `<tr><td>${escapeHTML(d.name)}</td></tr>`;',
        'const h = `<table>${rows.map(riga).join("")}</table>`;',
    ]), 0);
});

test('join: `.map(x => x)` NON è costruire — unisce l\'array com\'è', () => {
    assert.strictEqual(countUnproven('const h = `<b>${xs.map(x => x).join(", ")}</b>`;'), 1);
});

test('join: array riempito a pezzi — si giudicano i PEZZI, uno per uno', () => {
    assert.strictEqual(countUnproven([
        'const rows = [];',
        'rows.push(`<li>${escapeHTML(a)}</li>`);',
        'const h = `<ul>${rows.join("")}</ul>`;',
    ]), 0);
});

test('join: un pezzo crudo dentro l\'array si vede DOVE STA — l\'unione non lo nasconde', () => {
    // ⚠️ La prima stesura di questa prova pretendeva DUE segnalazioni: il valore
    // crudo, e l'array reso non provato da lui. Era sbagliata LEI, e la ragione
    // conta: un template è provato PERCHÉ le sue interpolazioni si contano una per
    // una dove stanno. Contarlo due volte manderebbe a cercare la stessa cosa in
    // due posti. Il difetto da escludere è l'opposto — che non si conti da NESSUNA
    // parte, che è com'era prima (§25: «li scansiono a parte», e non lo faceva nessuno).
    const u = scanFixture([
        'const rows = [];',
        'rows.push(`<li>${escapeHTML(a)}</li>`);',
        'rows.push(`<li>${d.hostname}</li>`);',
        'const h = `<ul>${rows.join("")}</ul>`;',
    ]).unproven;
    assert.strictEqual(u.length, 1);
    assert.match(u[0].expr, /d\.hostname/, 'ed è il valore crudo, non l\'array');
});

test('join: un array riempito con un valore CRUDO (non un template) non è provato', () => {
    // Qui non c'è nessuna discesa a salvare il conto: il pezzo è il valore.
    assert.strictEqual(countUnproven([
        'const bits = [];',
        'bits.push(d.hostname);',
        'const h = `<b>${bits.join(" · ")}</b>`;',
    ]), 1);
});

test('join: `[<pezzo>,<pezzo>].filter(Boolean).join()` — la forma di classi e attributi', () => {
    assert.strictEqual(countUnproven([
        'const cls = [a ? "off" : "", b ? "low" : ""].filter(Boolean).join(" ");',
        'const h = `<tr class="${cls}">x</tr>`;',
    ]), 0);
});

test('join: e se un elemento del letterale è crudo, si vede', () => {
    assert.ok(countUnproven([
        'const cls = [a ? "off" : "", d.vendor].filter(Boolean).join(" ");',
        'const h = `<tr class="${cls}">x</tr>`;',
    ]) >= 1);
});

// ── Builder: freccia con corpo-ESPRESSIONE, e IIFE ──────────────────────────
test('builder: una freccia col corpo-espressione ritorna HTML quanto una col blocco', () => {
    // ⚠️ Non si riconosceva: `functionBody` cerca una `{`, e la prima `{` di un
    // template è quella di `${` — quindi credeva di aver trovato un blocco e
    // leggeva spazzatura. Erano i builder locali più comuni di questo repo.
    assert.strictEqual(countUnproven([
        'const opt = (v, sel) => `<option value="${escapeHTML(v)}" ${sel ? "selected" : ""}></option>`;',
        'const h = `<select>${opt(a, true)}</select>`;',
    ]), 0);
});

test('builder: una freccia col corpo-espressione che ritorna testo GREZZO non è un builder', () => {
    assert.strictEqual(countUnproven([
        'const lbl = (d) => d.vendor || "—";',
        'const h = `<td>${lbl(d)}</td>`;',
    ]), 1);
});

test('IIFE: assolta se RITORNA html, come un builder qualsiasi', () => {
    assert.strictEqual(countUnproven('const h = `<div>${(() => { return `<b>${escapeHTML(x)}</b>`; })()}</div>`;'), 0);
});

test('IIFE: che ritorna un valore grezzo NON è assolta', () => {
    assert.strictEqual(countUnproven('const h = `<div>${(() => { return d.hostname; })()}</div>`;'), 1);
});

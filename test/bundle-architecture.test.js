'use strict';
// ============================================================
// GUARD ARCHITETTURALE DEL BUNDLE (regola del ponte ESM)
// ============================================================
// Blocca alla radice la classe di bug del 2026-06-16: un lib puro già caricato
// come <script> in netmapper.html (i18n, spare-ports, audit-log, …) NON deve
// finire dentro dist/app.bundle.js. Se ci finisse, la sua UMD ri-eseguirebbe
// Object.assign(window,…) e — col bundle caricato per ULTIMO — sovrascriverebbe
// il global "vivo" con uno snapshot congelato al build (es. dizionario i18n
// stantio → chiavi letterali nei menu). I moduli src/ devono leggere quei lib
// dal ponte (win.* / forward in _bridge.js), non importarli da ../lib.
//
// Il test ricostruisce un bundle fresco (build ~15ms), ma in una cartella TEMPORANEA e mai in
// dist/: esbuild riscrive il file sul posto (lo svuota, poi lo riempie), e `node --test` lancia gli
// altri file in parallelo — quelli che caricano dist/app.bundle.js (loadApp, smoke) potevano
// leggerlo VUOTO. Misurato il 24/11: 25 build in fila contro un lettore, 3 letture vuote e 4 a
// metà su 816; la CI di quel giorno cadde su «_buildDefaultState is not defined» in un test che
// con questo file non c'entrava niente.
const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist', 'app.bundle.js');
const OUT_DIR = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'infranet-bundle-'));
const BUNDLE = path.join(OUT_DIR, 'app.bundle.js');

const distPrima = fs.existsSync(DIST) ? fs.statSync(DIST).mtimeMs : null;
execFileSync(process.execPath, ['build.js'], { cwd: ROOT, stdio: 'ignore', env: { ...process.env, INFRANET_BUILD_OUTFILE: BUNDLE } });
const bundle = fs.readFileSync(BUNDLE, 'utf8');
const distDopo = fs.existsSync(DIST) ? fs.statSync(DIST).mtimeMs : null;
fs.rmSync(OUT_DIR, { recursive: true, force: true });

// Marker UNIVOCI dell'implementazione di ciascun lib <script> (non delle glue
// che li consumano): se compaiono nel bundle, il lib è stato ri-bundlato.
const FORBIDDEN = [
  { marker: "'common.save'", lib: 'i18n.js (dizionario)' },
  { marker: 'AUDIT_CAP_DEFAULT', lib: 'audit-log.js' },
  { marker: 'MS_PER_DAY', lib: 'discovery-history.js' },
];

test('bundle: i lib <script> non sono ri-bundlati (regola del ponte)', () => {
  for (const { marker, lib } of FORBIDDEN) {
    assert.ok(
      !bundle.includes(marker),
      `${lib} risulta dentro dist/app.bundle.js (marker ${marker}). ` +
      `Un modulo src/ lo importa da ../lib invece di leggerlo dal ponte: ` +
      `vedi la REGOLA in _bridge.js.`
    );
  }
});

test('bundle: contiene davvero i moduli migrati (build non vuota)', () => {
  // Sanity: se il bundle fosse vuoto/rotto, il guard sopra passerebbe a vuoto.
  assert.ok(bundle.includes('expose'), 'il bundle deve contenere il ponte expose()');
  assert.ok(bundle.length > 5000, `bundle troppo piccolo (${bundle.length}B): build rotta?`);
  // E il guard NON ha toccato dist/: gli altri file di test lo leggono in parallelo, e un file riscritto sul posto
  // si vede vuoto o a metà (la corsa di cui sopra). Se build.js ignorasse INFRANET_BUILD_OUTFILE, qui cade.
  assert.equal(distDopo, distPrima, 'dist/app.bundle.js è stato riscritto dal guard: un lettore in parallelo lo vede vuoto o a metà');
});

// ── Nessun sorgente è BINARIO per git ────────────────────────────────
// ⚠️ Successo davvero (2.8.2, lib/audit-log.js): un byte NUL scritto per sbaglio
// dentro una stringa — al posto della sua sequenza di escape — rende il file
// binario agli occhi di git. Il codice gira, i test passano, eslint tace: ma
// `git diff` dice «Binary files differ», `grep` salta il file e una revisione
// non può leggerlo. Si prende solo guardando i byte.
// ── C4 (audit 2026-08-20): il reset di progetto non demuove la Dashboard ─────
// `resetProjectRuntime()` azzera il runtime DI PROGETTO. La topologia ci sta —
// i suoi dati sono di quel progetto. La vista NO: e' una preferenza locale
// (src/app-overview.js `_saveView`) e il <body> resta in `view-overview` anche
// dopo il reset. Quando le due divergevano, `renderOverview` usciva subito a
// ogni passata e la Dashboard restava congelata alla schermata disegnata PRIMA
// che il progetto arrivasse: al caricamento dichiarava «la rete e' ancora vuota»
// su un documento pieno, e al cambio progetto mostrava i numeri del precedente.
// ⚠️ Guardia di SORGENTE, non di comportamento: la funzione non e' raggiungibile
// da Node (ESM di src/, dietro il ponte window) e l'e2e non riproduce l'ordine
// di boot che innesca il difetto — li' il progetto e' gia' caricato quando la
// vista viene ripristinata. Il comportamento e' stato verificato a mano sul
// server di sviluppo, prima e dopo il fix.
test('⚠️ resetProjectRuntime non azzera la vista Dashboard (C4)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'store.js'), 'utf8');
  const at = src.indexOf('export function resetProjectRuntime');
  assert.ok(at >= 0, 'resetProjectRuntime deve stare in src/store.js');
  const body = src.slice(at, src.indexOf('\n}', at));
  const line = body.split('\n').find(l => /store\._viewMode\s*=/.test(l));
  assert.ok(line, 'il reset deve dire qualcosa su _viewMode, anche solo per lasciarlo stare');
  assert.ok(/overview/.test(line),
    'il reset non deve riportare la vista a "map" senza guardare se la Dashboard e\' aperta: '
    + 'il <body> resterebbe in `view-overview` e la Panoramica smetterebbe di ridisegnarsi. '
    + 'Riga trovata: ' + line.trim());
  assert.ok(/multisite/.test(line), 'e nemmeno se è aperto «Multisito», per lo stesso motivo. Riga trovata: ' + line.trim());
});

test('⚠️ nessun sorgente contiene byte di controllo: git li tratterebbe da binari', () => {
  const files = execFileSync('git', ['ls-files', '*.js', '*.json', '*.css', '*.html', '*.md'],
    { cwd: ROOT, encoding: 'utf8' }).split('\n').map(s => s.trim()).filter(Boolean);
  const bad = [];
  for (const rel of files) {
    let buf;
    try { buf = fs.readFileSync(path.join(ROOT, rel)); } catch (_) { continue; }
    const at = buf.indexOf(0);
    if (at >= 0) bad.push(`${rel} (byte NUL a offset ${at})`);
    // ⚠️ E OGNI ALTRO byte di controllo — che il titolo di questa guardia
    // prometteva e il codice non guardava: si controllavano il NUL e il CR
    // solitario, due casi veri ma due soli.
    // Successo il 01/09 in lib/os-icon.js, mentre sistemavo la regex degli OS di
    // rete: uno script ha perso una backslash per strada, e in JS una "b"
    // preceduta da backslash dentro una stringa non e' backslash-b — e' il
    // carattere BACKSPACE, U+0008. Nel sorgente ne sono finiti due, dentro una
    // regex. Invisibili a grep, invisibili a `git diff`, eslint muto, i test
    // verdi: e la regex aveva smesso di cercare un confine di parola per
    // mettersi a cercare un backspace. Me ne sono accorto solo perche' la prova
    // dal vivo diceva netdev per "ExtremeXOS" e null per "EXOS" — in un commento
    // o in una stringa non se ne sarebbe accorto nessuno.
    const cc = _controlloCrudo(buf);
    if (cc >= 0) bad.push(rel + ' (byte di controllo 0x' + buf[cc].toString(16).padStart(2, '0')
      + ' a offset ' + cc + ': git tratta il file da binario)');
    // ⚠️ E il CR SOLITARIO, che non è un caso di scuola: successo il 23/08 in
    // lib/i18n.js, generato da uno script che ricuciva una riga già terminata
    // (`riga + NL`) e poi ri-splittava su '\n' — il '\r\n' diventava '\r\r\n'.
    // UN solo byte, e git ha smesso di considerare il file testo: `git add` non
    // ha più normalizzato i fine-riga e il commit conteneva l'INTERO file
    // riscritto, 10.896 righe di rumore attorno a 6 righe vere. Nessun controllo
    // abituale lo vede — il codice gira, eslint tace, i test passano — e il
    // contatore dei fine-riga nemmeno, perché quel '\n' un '\r' davanti ce l'ha.
    const cr = _crSolitario(buf);
    if (cr >= 0) bad.push(`${rel} (CR senza LF a offset ${cr}: git lo tratta da binario)`);
    // ⚠️ E la DOPPIA CODIFICA: un testo UTF-8 letto come latin-1 e riscritto in
    // UTF-8 lascia `Â` o `Ã` davanti al carattere vero. Nessuno se ne accorge
    // finché sta in un commento — ma in `styles/07-modals.css` era finita dentro
    // un `content:'·'`, e il puntino che separa le due sedi dalla natura del
    // collegamento si leggeva raddoppiato in cima a OGNI riga del pannello. Il
    // codice gira, eslint tace, i test passano: la vede solo l'occhio, e solo
    // se guarda quel pannello.
    // In it/en `Â` e `Ã` non compaiono mai per davvero, quindi qui sono sempre
    // un errore di codifica.
    // ⚠️ `data/` è ESCLUSO da questo controllo, e non per comodità: lì dentro ci
    // sono i registri scaricati (OUI dello IEEE, PEN dello IANA), e la doppia
    // codifica sta nel dato di ORIGINE — un nome spagnolo del registro ha la prima
    // parola giusta e la seconda rotta, il che dimostra che non è il nostro
    // lettore a sbagliare (sbaglierebbe tutte e due). Raddrizzarla vorrebbe dire
    // indovinare come si chiama un'azienda. Si lascia il nome come lo dichiara
    // chi lo ha registrato, e lo si dice qui invece di far arrossire un cancello
    // su una cosa che non possiamo sapere.
    const mj = rel.startsWith('data/') ? -1 : _doppiaCodifica(buf);
    if (mj >= 0) bad.push(`${rel} (doppia codifica UTF-8 a offset ${mj}: una testa latin-1 davanti al carattere vero)`);
  }
  assert.deepEqual(bad, [], 'usa la sequenza di escape, non il carattere:\n' + bad.join('\n'));
});

test('⚠️ la sonda dei byte di controllo regge: il caso VERO viene visto', () => {
  // Il caso non e' inventato: e' quello del 01/09 raccontato nella guardia.
  // ⚠️ I byte si scrivono per NUMERO, non per carattere — se no questo file
  // sarebbe il primo a far arrossire la guardia che sta provando (stessa regola
  // della sonda qui sotto).
  const rotto = Buffer.concat([Buffer.from('const re = /'), Buffer.from([0x08]), Buffer.from('bexos/;')]);
  assert.ok(_controlloCrudo(rotto) >= 0, 'il backspace finito dentro una regex deve essere visto');
  assert.equal(_controlloCrudo(Buffer.from([0x7f])), 0, 'e anche il DEL');
  // E il verso opposto, che conta quanto il primo: il testo normale — coi suoi
  // fine-riga e i suoi tab — non deve arrossire.
  assert.equal(_controlloCrudo(Buffer.from([0x72, 0x0d, 0x0a, 0x09, 0x72, 0x0a])), -1);
  assert.equal(_controlloCrudo(Buffer.from('perché accenti e «virgolette» vere', 'utf8')), -1);
  // Il NUL ha il suo messaggio sopra: qui non deve contarsi due volte.
  assert.equal(_controlloCrudo(Buffer.from([0x00])), -1);
});

test('⚠️ la sonda della doppia codifica regge: il caso VERO viene visto', () => {
  // Senza questa prova la guardia sopra è una promessa. La prima versione era
  // verde su tutto il repo *e* sul difetto che doveva prendere — cercava un byte
  // di continuazione dove c'è un `C2`. Una guardia che non si prova è una
  // guardia che dice sempre di sì.
  // ⚠️ I casi rotti si scrivono con le SEQUENZE DI ESCAPE, non con i caratteri:
  // scritti per esteso, questo file sarebbe il primo a far arrossire la guardia
  // che sta provando — la prova si mangerebbe la cosa provata.
  const rotto = Buffer.from('content:\'\u00c2\u00b7\';', 'utf8');   // com'era in 07-modals.css
  assert.ok(_doppiaCodifica(rotto) >= 0, 'il separatore rotto del CSS deve essere visto');
  assert.ok(_doppiaCodifica(Buffer.from('x \u00e2\u20ac\u201d y', 'utf8')) >= 0,
    'e anche il trattino lungo rotto, che \u00e8 la forma a tre byte');
  // …e NON deve arrossire su un accento vero, che in questo repo è ovunque.
  assert.equal(_doppiaCodifica(Buffer.from("content:'·'; perché, però, città, è", 'utf8')), -1);
  assert.equal(_doppiaCodifica(Buffer.from('un trattino — vero e «virgolette» vere', 'utf8')), -1);
});

/**
 * Primo punto di doppia codifica, oppure -1.
 *
 * ⚠️ La firma NON è «`Â` seguito da un byte di continuazione»: quella è la
 * prima cosa che viene in mente, ed è sbagliata — la guardia scritta così è
 * andata VERDE sul caso vero. Il giro è questo: `·` è `C2 B7`; letto come
 * latin-1 diventa due caratteri (`Â`, `·`); riscritto in UTF-8 diventa
 * `C3 82  C2 B7`. Il terzo byte è quindi la RICODIFICA del secondo byte
 * originale, che stando fra 0x80 e 0xBF finisce sempre in `C2 xx` — mai un byte
 * di continuazione nudo.
 * Si cercano le due teste che in italiano e in inglese non compaiono mai:
 * `C3 82`/`C3 83` seguiti da `C2`/`C3`, e `C3 A2 E2 82`, che è la stessa cosa per i caratteri a
 * tre byte (trattini lunghi, virgolette tipografiche).
 */
function _doppiaCodifica(buf) {
  for (let i = 0; i < buf.length - 3; i++) {
    if (buf[i] === 0xc3 && (buf[i + 1] === 0x82 || buf[i + 1] === 0x83)
        && (buf[i + 2] === 0xc2 || buf[i + 2] === 0xc3)) return i;
    if (buf[i] === 0xc3 && buf[i + 1] === 0xa2 && buf[i + 2] === 0xe2 && buf[i + 3] === 0x82) return i;
  }
  return -1;
}

// Primo CR non seguito da LF, oppure -1. Sui byte: un file misto va guardato per
// com'è scritto sul disco, non per come lo decodifica una stringa.
// Ogni byte di controllo C0 tranne tab/LF/CR, piu' il DEL. Il NUL e' escluso
// QUI perche' ha gia' il suo messaggio sopra, con la sua storia: contarlo due
// volte direbbe due volte la stessa cosa.
function _controlloCrudo(buf) {
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    if (b === 0x00 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
    if (b < 0x20 || b === 0x7f) return i;
  }
  return -1;
}

function _crSolitario(buf) {
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] === 0x0d && buf[i + 1] !== 0x0a) return i;
  }
  return -1;
}

// ── esbuild è una DEPENDENCY, e deve restarlo ────────────────────────────────
// Sembra una devDependency (è un attrezzo di build) e due frasi della documentazione
// lo dicevano. Ma il bundle si costruisce DOPO aver tolto le devDependencies: il
// Dockerfile fa `npm ci --omit=dev` e poi `node build.js`, e `postinstall` lancia
// build.js anche per chi installa solo il runtime. Spostarlo in devDependencies
// romperebbe l'immagine e l'installazione, e nessuno se ne accorgerebbe prima.
// La prova legge i due punti che costruiscono, quindi se un giorno non costruiscono
// più così lo dice (anti-vuoto) invece di passare a vuoto.
test('build: esbuild sta in dependencies perché il bundle si costruisce senza le devDependencies', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const docker = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
  const dockerCostruisce = /npm ci[^\n]*--omit=dev/.test(docker) && /node build\.js/.test(docker);
  const postinstallCostruisce = /build\.js/.test((pkg.scripts && pkg.scripts.postinstall) || '');
  assert.ok(dockerCostruisce || postinstallCostruisce,
    'né il Dockerfile (--omit=dev + node build.js) né postinstall costruiscono più il bundle: ' +
    'la regola «esbuild è una dependency» ha perso il suo motivo, e questa prova va riscritta');
  assert.ok(pkg.dependencies && pkg.dependencies.esbuild,
    'esbuild non è in dependencies, ma il bundle si costruisce senza le devDependencies (Docker --omit=dev, postinstall)');
  assert.equal(pkg.devDependencies && pkg.devDependencies.esbuild, undefined,
    'esbuild è anche in devDependencies: una sola dichiarazione, in dependencies');
});

// ── Una cartella di test sola, e nessun nome ripetuto ────────────────────────
// I test stavano in due alberi (`test/` e `tests/`), e due file si chiamavano
// `classify-golden.test.js`: uno è lo snapshot del classificatore su un corpus,
// l'altro il congelamento di comportamento del consolidamento B3. Chi diceva
// «il classify-golden» parlava di uno dei due. `node --test` trova i `*.test.js`
// ovunque, quindi nessuno dei due alberi si è mai accorto dell'altro.
test('layout: i test vivono in test/, e nessun nome di file di test si ripete', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'tests')), false,
    'esiste una cartella tests/ accanto a test/: la suite sta in test/ (node --test la troverebbe lo stesso, i lettori no)');
  const visti = new Map();
  const doppi = [];
  (function visita(dir) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) visita(p);
      else if (/\.test\.js$/.test(e.name)) {
        if (visti.has(e.name)) doppi.push(`${path.relative(ROOT, visti.get(e.name))} e ${path.relative(ROOT, p)}`);
        else visti.set(e.name, p);
      }
    }
  })(path.join(ROOT, 'test'));
  assert.ok(visti.size > 100, `anti-vuoto: trovati solo ${visti.size} file di test in test/`);
  assert.deepEqual(doppi, [], 'due file di test con lo stesso nome: chi li cita non sa quale intende');
});

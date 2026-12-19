'use strict';
// ============================================================
//  Persistenza progetti — file JSON in /projects
//  Estratto da server.js (comportamento invariato).
// ============================================================
const fs   = require('fs');
const fsp  = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const { PROJECT_STATE_SCHEMA_VERSION } = require('../lib/project-format.js');
const { migrateIpam } = require('../lib/ipam-model.js');
const { cleanUserText } = require('../lib/user-text.js');   // la forma di una stringa che l'utente sceglie: senza controlli, con un tetto
// `LAYOUT_TYPES` (oggi: `room`) è la denylist strutturale GIÀ definita e motivata
// lato server in lib/api-shape.js. Riusarla — invece di riscrivere qui `!== 'room'`
// — è ciò che tiene UNO il significato di «quanti apparati»: il conteggio della
// lista progetti e quello della sotto-header devono dare lo stesso numero, o il
// riquadro della mappa contraddice la barra dentro la stessa sede.
const { LAYOUT_TYPES } = require('../lib/api-shape.js');

// La cartella projects/ sta nella root del progetto (server/ è un livello sotto).
// Override via INFRANET_PROJECTS_DIR: serve a far girare il server su uno store
// isolato (es. E2E headless su dir temporanea) senza toccare i dati reali.
const PROJECTS_DIR = process.env.INFRANET_PROJECTS_DIR || path.join(__dirname, '..', 'projects');

if (!fs.existsSync(PROJECTS_DIR)) fs.mkdirSync(PROJECTS_DIR, { recursive: true });

// ---- Scrittura atomica + durabile -------------------------------------------
// Scrive su un file temporaneo, forza il flush su disco (fsync) e poi rinomina
// sul file finale: il rename e' atomico sullo stesso filesystem. Un crash o un
// calo di tensione a meta' scrittura lascia INTATTO il file originale — mai un
// JSON troncato. Prima del rename conserva l'ultima versione valida come `.bak`
// (best-effort), da cui loadProject sa recuperare.
// ⚠️ «Valida» e' una condizione, non un aggettivo: un file `.json` che non si legge
// piu' NON diventa il `.bak` (v. `_backupVale`), perche' la copia di un file rotto
// non e' una copia — e se lo diventasse, il primo salvataggio dopo il guasto
// butterebbe l'unica copia buona. Provato il 01/10 su `organization.json`.
// Helper puro nel path: accetta un percorso esplicito → testabile su dir temp.
// `mode` opzionale: crea il file temporaneo con quei permessi FIN DALL'INIZIO
// (es. 0o600 per un file con segreti) → nessuna finestra world-readable fra
// scrittura e chmod. Omesso → permessi di default (comportamento invariato).
// ⚠️ Il nome del temporaneo identifica la SCRITTURA, non il processo. Prima era
// `<file>.<pid>.tmp`: dentro un processo tutte le scritture dello stesso file
// condividevano quel nome. Oggi non fa danno — sono sincrone, non si intrecciano —
// ma e' una trappola che scatta il giorno che questa I/O diventa asincrona, e a
// quel punto due salvataggi si sovrascriverebbero il temporaneo A VICENDA, PRIMA
// del rename: il rename resterebbe atomico e il file finale conterrebbe meta' di
// una scrittura e meta' dell'altra, senza che niente segnali un errore.
// ⚠️ Prima il NOME, poi semmai l'asincrono: nell'altro ordine il guasto e' gia'
// passato, e si presenta come un JSON valido col contenuto sbagliato.
// Il contatore basta e non serve altro: il pid separa i processi, il progressivo
// separa le scritture dentro un processo. Niente orologio e niente casualita', che
// renderebbero il nome irriproducibile in una prova.
let _tmpSeq = 0;
function _tmpPath(file) { return `${file}.${process.pid}.${++_tmpSeq}.tmp`; }

// ⚠️ E un nome unico OBBLIGA a ripulire. Col nome fisso un temporaneo rimasto
// indietro veniva riusato dalla scrittura dopo; con un nome nuovo ogni volta,
// ogni fallimento lascerebbe un orfano che nessuno raccoglie piu'. Il `finally`
// lo toglie: se il rename e' avvenuto, il temporaneo non c'e' gia' piu'.
function atomicWriteFile(file, data, mode) {
  const tmp = _tmpPath(file);
  let rinominato = false;
  try {
    const fd = (mode !== undefined) ? fs.openSync(tmp, 'w', mode) : fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, data, 0, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // Si legge il vecchio file PRIMA di metterlo da parte: se non c'e' non c'e' nulla da
    // salvare, e se c'e' ma non si legge e' spazzatura (v. `_backupVale`).
    let prima = null;
    try { prima = fs.readFileSync(file, 'utf8'); } catch (_) { /* assente: niente da salvare */ }
    if (prima !== null && _backupVale(file, prima)) {
      try { fs.copyFileSync(file, `${file}.bak`); } catch (_) { /* best-effort */ }
    }
    fs.renameSync(tmp, file);
    rinominato = true;
  } finally {
    if (!rinominato) { try { fs.unlinkSync(tmp); } catch (_) { /* non c'e': niente da togliere */ } }
  }
}

// ── Permessi dei file che portano credenziali ────────────────────────────────
// I progetti contengono le credenziali SNMP dei dispositivi (community, utente e password v3),
// `users.json` gli hash delle password e `api-tokens.json` quelli dei token: con la maschera
// di default (0644) li leggeva OGNI utente del sistema. L'API li oscura ai viewer, ma il file no.
// (`.session-secret` e le config AI/DCIM erano gia' 0600; questi no.)
// 0600 = solo il proprietario. Chi ha bisogno di un permesso piu' largo — un backup lanciato da
// un altro utente, una cartella condivisa — lo sceglie con INFRANET_FILE_MODE (es. 640): sempre
// lettura+scrittura al proprietario e NIENTE per "altri", o si torna a 600.
// Su Windows/FAT chmod non fa niente: best-effort ovunque.
function _privateMode(raw) {
  const s = String(raw == null ? '' : raw).trim();
  if (!/^[0-7]{3}$/.test(s)) return 0o600;
  const m = parseInt(s, 8);
  return ((m & 0o600) === 0o600 && (m & 0o007) === 0) ? m : 0o600;
}
const PRIVATE_MODE = _privateMode(process.env.INFRANET_FILE_MODE);
// Il modo di una CARTELLA che contiene file privati: dove il file ha «lettura» la cartella ha «accesso» (0600 → 0700, 0640 → 0750). Con la maschera di default
// (0755) i nomi dei file — quali progetti, quante fotografie, quando — restavano visibili a chiunque sulla macchina anche con i file a 0600.
const _dirModeOf = (fileMode) => fileMode | ((fileMode & 0o444) >> 2);
const PRIVATE_DIR_MODE = _dirModeOf(PRIVATE_MODE);

function hardenFile(file, mode) {
  try { fs.chmodSync(file, mode == null ? PRIVATE_MODE : mode); } catch (_) { /* assente / non nostro / FS senza permessi */ }
}
// La copia `.bak` nasce dal file di PRIMA: se quello era 0644, il backup lo e' rimasto anche dopo che
// il principale e' diventato 0600. Si stringe a parte, perche' la scrittura atomica non la tocca.
function hardenBackup(file) { hardenFile(file + '.bak'); }

// Retrofit di una cartella: i file scritti prima di questa regola hanno i permessi vecchi. Solo i
// file dei dati (json, jsonl, gz, bak), ricorsivo; mai le cartelle, mai nulla fuori da `dir`.
function hardenTree(dir, re) {
  const pat = re || /\.(json|jsonl|gz|bak)$/i;
  let n = 0;
  const walk = (d, depth) => {
    if (depth > 6) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      const f = path.join(d, e.name);
      if (e.isSymbolicLink()) continue;                       // un link non si segue: potrebbe uscire dalla cartella
      if (e.isDirectory()) walk(f, depth + 1);
      else if (e.isFile() && pat.test(e.name)) {
        try {
          if ((fs.statSync(f).mode & 0o777) !== PRIVATE_MODE) { fs.chmodSync(f, PRIVATE_MODE); n++; }
        } catch (_) { /* best-effort */ }
      }
    }
  };
  walk(dir, 0);
  return n;
}

// La stessa scrittura, ASINCRONA. Serve al salvataggio dei progetti, che e'
// l'unico posto dove il file e' grande abbastanza da farsi sentire: mentre il
// disco lavora, l'event loop e' fermo e ogni altra richiesta aspetta. Misurato
// prima di toccare niente (500 apparati, 145 KB): una rotta che non c'entra
// niente passa da 2,5 a 12,8 ms di p95 — cinque volte, e il picco a 16,9.
// ⚠️ I PASSI SONO GLI STESSI E NELL'ORDINE STESSO, e non e' una coincidenza da
// tenere a mente: c'e' una guardia che li confronta leggendo le due funzioni
// (test/projects-store-async.test.js). Due copie di una regola vanno bene solo
// finche' qualcosa verifica che siano la stessa regola.
// Lo STESSO vale per la decisione sul .bak: la prende `_backupVale`, una funzione
// pura che le due scritture condividono, cosi' che la regola abbia UN posto solo.
// In entrambe si legge il vecchio file prima di copiarlo; se non c'e' (ENOENT) non
// c'e' niente da salvare, e si accetta il fallimento senza chiedere prima.
async function atomicWriteFileAsync(file, data, mode) {
  const tmp = _tmpPath(file);
  let rinominato = false;
  try {
    const fh = await fsp.open(tmp, 'w', mode);
    try {
      await fh.writeFile(data, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    let prima = null;
    try { prima = await fsp.readFile(file, 'utf8'); } catch (_) { /* non c'era: niente da salvare */ }
    if (prima !== null && _backupVale(file, prima)) {
      try { await fsp.copyFile(file, `${file}.bak`); } catch (_) { /* best-effort */ }
    }
    await fsp.rename(tmp, file);
    rinominato = true;
  } finally {
    if (!rinominato) { try { await fsp.unlink(tmp); } catch (_) { /* non c'e': niente da togliere */ } }
  }
}

// ---- Quale file merita di diventare il .bak ----------------------------------
// Puro: nessun I/O, cosi' lo condividono la scrittura sincrona e quella asincrona.
// Vale per i `.json` — tutti gli stati che si rileggono. Gli altri (gli SVG delle
// skin) non hanno un modo di dirsi «rotti», e si conservano com'erano.
function _backupVale(file, testo) {
  if (!/\.json$/i.test(String(file))) return true;
  try { JSON.parse(testo); return true; } catch (_) { return false; }
}

// ---- Lettura con ripiego sul .bak: la politica UNICA --------------------------
// Prima c'erano tre politiche per lo stesso guasto. Utenti e progetti leggevano dal
// `.bak`; organizzazione, config AI, config DCIM, token API e indice delle skin
// rispondevano «vuoto» o «default» e basta — e il commento di `api-tokens.js` diceva
// che il `.bak` li rendeva «durevoli come progetti e utenti» senza che il lettore
// lo aprisse mai. Qui sta la regola, in un posto solo.
//
// Rende sempre `{ value, source, reason }`:
//   main valido              → { value, source:'main',   reason:null }
//   main PRESENTE e illegibile, .bak buono
//                            → { value, source:'backup', reason:'unreadable' }
//   main ASSENTE, .bak buono, `recoverMissing`
//                            → { value, source:'backup', reason:'missing' }
//   nessuno dei due          → { value:null, source:null, reason }
// Non inventa mai un valore: `null` e' `null`, e decide il chiamante cosa significa
// (utenti: fermare l'avvio; organizzazione: ripartire vuota).
//
// ⚠️ Un file ASSENTE resta assente, a meno che il chiamante dica il contrario.
// Cancellare a mano una config e' una DECISIONE, non un guasto: se il `.bak` la
// facesse rivivere, una chiave API cancellata per ruotarla tornerebbe da sola. Per
// questo `recoverMissing` e' opt-in — lo vogliono utenti e progetti, che non hanno
// una rotta di cancellazione a mano.
//
// opts.shape  'object' | 'array' — un JSON valido ma della forma sbagliata e'
//             illeggibile quanto uno rotto (`null`, `42` o `"x"` non sono un documento).
// opts.parse  testo → valore (default `JSON.parse`); se lancia, il file e' illeggibile.
// opts.quiet  chi segnala gia' per conto suo (la rotta dei progetti) non si ripete.
//
// ⚠️ Il lettore NON ripara: se serve dal `.bak`, il file principale resta com'e'
// fino al prossimo salvataggio, che lo sostituisce. Una lettura che scrive e' una
// lettura che puo' peggiorare le cose.
const _FORME = {
  array: (v) => Array.isArray(v),
  object: (v) => !!v && typeof v === 'object' && !Array.isArray(v),
};
const _avvisati = new Set();
function readJsonWithBak(file, opts) {
  const o = opts || {};
  if (o.shape !== undefined && !_FORME[o.shape]) {
    // Una forma che non conosciamo NON si ignora: sarebbe un controllo che tace.
    throw new Error('readJsonWithBak: shape sconosciuta: ' + String(o.shape));
  }
  const forma = o.shape ? _FORME[o.shape] : null;
  const parse = typeof o.parse === 'function' ? o.parse : JSON.parse;
  const tenta = (f) => {
    try {
      const v = parse(fs.readFileSync(f, 'utf8'));
      return (forma && !forma(v)) ? { ok: false } : { ok: true, value: v };
    } catch (_) { return { ok: false }; }
  };

  let reason;
  if (fs.existsSync(file)) {
    const r = tenta(file);
    if (r.ok) return { value: r.value, source: 'main', reason: null };
    reason = 'unreadable';
  } else {
    reason = 'missing';
    if (!o.recoverMissing) return { value: null, source: null, reason };
  }
  const bak = `${file}.bak`;
  if (fs.existsSync(bak)) {
    const r = tenta(bak);
    if (r.ok) {
      _avvisaRecupero(file, reason, o);
      return { value: r.value, source: 'backup', reason };
    }
  }
  // Il file c'e' ma non si legge e non c'e' una copia valida: chi chiama ripartira' da vuoto e la prima scrittura lo sostituirebbe. Prima si
  // mette da parte (`<file>.corrupt-<impronta>`, una volta per contenuto) e lo si dice: e' l'unica cosa che resta di quei dati.
  if (reason === 'unreadable') _metteDaParte(file);
  return { value: null, source: null, reason };
}

function _metteDaParte(file) {
  try {
    const raw = fs.readFileSync(file);
    const copia = `${file}.corrupt-${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 8)}`;
    if (fs.existsSync(copia)) return;
    fs.copyFileSync(file, copia);
    console.error(`  [STORE] ${path.basename(file)}: illeggibile e senza copia .bak — messo da parte come ${path.basename(copia)}. L'app lo tratta come vuoto.`);
  } catch (e) {
    console.error(`  [STORE] ${path.basename(file)}: illeggibile e senza copia .bak, e non riesco a metterlo da parte (${e.message})`);
  }
}

// Una volta per STATO guasto, non per lettura: i token si leggono a ogni richiesta e
// un avviso a ogni lettura sommergerebbe il log. La chiave include la versione del
// file (mtime+dimensione): se si ripara e si rompe di nuovo, si avvisa di nuovo.
// Mai il contenuto: i file di stato portano segreti. Solo il nome.
function _avvisaRecupero(file, reason, o) {
  if (o.quiet) return;
  const chiave = `${file}|${reason}|${fileEtag(file)}`;
  if (_avvisati.has(chiave)) return;
  _avvisati.add(chiave);
  console.warn(`  [STORE] ${path.basename(file)}: ${reason === 'missing' ? 'assente' : 'illeggibile'}` +
    ` — letto dall'ultima copia valida (.bak)`);
}

// ---- Una coda per progetto -------------------------------------------------
// ⚠️⚠️ Questa coda NON e' un ottimizzazione: e' cio' che rende l'asincrono sicuro.
// Con l'I/O sincrona due salvataggi dello stesso progetto non potevano
// sovrapporsi — il gestore arrivava in fondo senza mai cedere il turno, e il
// controllo di versione (If-Match) valeva ancora nell'istante della scrittura.
// Appena la scrittura diventa asincrona quella garanzia sparisce: due richieste
// passano tutt'e due il controllo sulla versione VECCHIA e la seconda riscrive
// sopra la prima, con 200 a tutt'e due. E' esattamente il difetto grave chiuso
// in 60969f3, che tornerebbe dalla finestra.
// Quindi: un turno per chiave, e chi entra trova il disco come l'ha lasciato
// chi c'era prima. La chiave e' l'id del progetto; '#nuovo' serve alla CREAZIONE,
// dove il numero lo decide una lettura della cartella e due creazioni in volo
// sceglierebbero lo stesso.
const CHIAVE_NUOVO = '#nuovo';
const _codaPerChiave = new Map();
// Rientranza: chi e' GIA' dentro il turno di una chiave non si mette in coda
// dietro se stesso (si bloccherebbe per sempre). Serve un contesto vero, non un
// flag globale: con l'asincrono un'altra richiesta puo' girare mentre questa
// aspetta il disco, e un flag direbbe «sei dentro» anche a lei.
const _turniAperti = new AsyncLocalStorage();

function withProject(chiave, fn) {
  const k = String(chiave);
  const tenute = _turniAperti.getStore();
  if (tenute && tenute.has(k)) return Promise.resolve().then(fn);
  const mie = new Set(tenute || []);
  mie.add(k);
  const precedente = _codaPerChiave.get(k) || Promise.resolve();
  const dentro = () => _turniAperti.run(mie, fn);
  const turno = precedente.then(dentro);
  // ⚠️ In coda si mette la versione con l'esito GIA' RACCOLTO, e li' sta la
  // protezione: un turno fallito non deve lasciare quel progetto non piu'
  // salvabile fino al riavvio — cioe' un guasto passeggero che diventa permanente,
  // e in silenzio. ⭐ Ci avevo messo anche un gestore di rifiuto su `turno`
  // (`.then(dentro, dentro)`) spiegandolo con questa stessa ragione: e' morto, e
  // la controprova l'ha detto restando VERDE. `precedente` e' sempre questa coda,
  // quindi non puo' rifiutare, e quel secondo gestore non girerebbe mai.
  const coda = turno.then(() => {}, () => {});
  _codaPerChiave.set(k, coda);
  // La mappa non deve crescere per sempre: la chiave se ne va quando la coda si
  // svuota, e solo se nessuno si e' accodato nel frattempo.
  coda.then(() => { if (_codaPerChiave.get(k) === coda) _codaPerChiave.delete(k); });
  return turno;
}

// ---- bgImage: estrazione su file (lo stato/JSON resta piccolo) --------------
// La planimetria caricata è un data-URL base64 (spesso >1 MB). Tenerla nel JSON
// gonfia ogni Salva (riscrive tutto) e ogni listProjects (parse di tutto). Qui la
// estraiamo in projects/assets/<id>.<ext> e nel JSON resta solo il riferimento
// (`state.bgImageAsset` + `bgImageHash`); `loadProject` la RIATTACCA come data-URL
// PRIMA di restituirla al client → render/export restano invariati (vedono base64).
// Trasparente per il client; ottimizzazione puramente di storage.
const ASSETS_DIR = path.join(PROJECTS_DIR, 'assets');
const _MIME_EXT = { 'image/png':'png', 'image/jpeg':'jpg', 'image/jpg':'jpg', 'image/gif':'gif', 'image/webp':'webp', 'image/svg+xml':'svg', 'image/bmp':'bmp' };
const _EXT_MIME = { png:'image/png', jpg:'image/jpeg', jpeg:'image/jpeg', gif:'image/gif', webp:'image/webp', svg:'image/svg+xml', bmp:'image/bmp' };

function _parseDataUrl(durl) {
  if (typeof durl !== 'string' || !durl.startsWith('data:')) return null;
  const comma = durl.indexOf(',');
  if (comma < 0) return null;
  const header = durl.slice(5, comma);                 // es. "image/png;base64"
  const data   = durl.slice(comma + 1);
  const isB64  = /;base64/i.test(header);
  const mime   = (header.split(';')[0] || '').toLowerCase() || 'application/octet-stream';
  const buf    = isB64 ? Buffer.from(data, 'base64') : Buffer.from(decodeURIComponent(data), 'utf8');
  return { mime, buf };
}

function _hashBuf(buf) {
  return require('crypto').createHash('sha1').update(buf).digest('hex').slice(0, 12);
}

// Scrittura atomica dell'asset (temp + fsync + rename), SENZA .bak: il JSON tiene
// l'hash; un asset perso/corrotto degrada a "nessuna immagine" (riattacco fallisce
// in modo soft), non corrompe il progetto.
// ⚠️ ASINCRONA come quella del progetto, e per lo stesso motivo misurato: una
// planimetria e' grossa (1,5 MB nel banco) e sincrona fermava l'event loop per
// tutto il tempo — una rotta che non c'entra niente passava a 13,8 ms di p95
// (×4,5), cioe' esattamente il blocco appena tolto al JSON, che tornava intero
// ogni volta che l'utente cambia la piantina.
// La MANCANZA del .bak e' l'unica differenza voluta rispetto alle altre due
// scritture atomiche, e la guardia dei passi la dichiara invece di ignorarla.
async function _writeAssetAtomic(file, buf) {
  const tmp = _tmpPath(file);
  let rinominato = false;
  try {
    const fh = await fsp.open(tmp, 'w');
    try { await fh.writeFile(buf); await fh.sync(); } finally { await fh.close(); }
    await fsp.rename(tmp, file);
    rinominato = true;
  } finally {
    if (!rinominato) { try { await fsp.unlink(tmp); } catch (_) { /* niente da togliere */ } }
  }
}

// «C'e'?» in versione asincrona. Non e' una comodita': dentro `extractBgAsset` la
// domanda sta in mezzo a una catena di await, e un existsSync li' sarebbe l'unico
// passo che ferma tutto per niente.
async function _esiste(p) {
  try { await fsp.access(p); return true; } catch (_) { return false; }
}

// Ritorna una COPIA dello stato pronta per il disco: se bgImage è un data-URL lo
// scrive su asset (saltando la riscrittura se l'hash combacia col precedente) e lo
// sostituisce col riferimento. Non muta `state` (il client tiene il suo data-URL).
// ⚠️ Rende una PROMESSA da quando la scrittura dell'asset e' asincrona: chi la
// chiama deve aspettarla, se no il JSON del progetto punta a un file che non c'e'
// ancora — e chi apre in quel momento vede un progetto senza planimetria.
async function extractBgAsset(id, state, assetsDir, prevMeta) {
  const out = Object.assign({}, state);
  const durl = (state && typeof state.bgImage === 'string') ? state.bgImage : '';
  const prevAsset = prevMeta && prevMeta.bgImageAsset;
  if (durl.startsWith('data:')) {
    const p = _parseDataUrl(durl);
    if (p) {
      const ext   = _MIME_EXT[p.mime] || 'bin';
      const hash  = _hashBuf(p.buf);
      const fname = `${id}.${ext}`;
      const fpath = path.join(assetsDir, fname);
      // ⭐ La scrittura si SALTA quando l'immagine e' la stessa (l'hash decide), ed
      // e' il caso normale: la piantina si mette una volta e poi si salva cento
      // volte. Per questo la misura che conta e' il salvataggio che la CAMBIA —
      // negli altri non c'e' nessuna scrittura d'asset da rendere asincrona.
      let unchanged = !!(prevMeta && prevMeta.bgImageHash === hash && prevMeta.bgImageAsset === fname);
      if (unchanged) unchanged = await _esiste(fpath);
      if (!unchanged) {
        if (!await _esiste(assetsDir)) await fsp.mkdir(assetsDir, { recursive: true });
        if (prevAsset && prevAsset !== fname) { try { await fsp.unlink(path.join(assetsDir, prevAsset)); } catch (_) {} }
        await _writeAssetAtomic(fpath, p.buf);
      }
      out.bgImage = null;
      out.bgImageAsset = fname;
      out.bgImageHash = hash;
      return out;
    }
  }
  // nessuna immagine (o non-dataurl): rimuovi l'asset precedente e i riferimenti
  if (prevAsset) { try { await fsp.unlink(path.join(assetsDir, prevAsset)); } catch (_) {} }
  out.bgImage = (typeof out.bgImage === 'string' && !out.bgImage.startsWith('data:')) ? out.bgImage : null;
  delete out.bgImageAsset;
  delete out.bgImageHash;
  return out;
}

// Riattacca il data-URL leggendo l'asset; ripulisce i campi di storage così il
// round-trip è pulito (il client non vede mai bgImageAsset/bgImageHash).
function reattachBgAsset(proj, assetsDir) {
  const st = proj && proj.state;
  // Schema 2: la subnet esce dalla VLAN e diventa un prefisso. La migrazione gira
  // anche QUI, non solo nel client: la REST API, l'inventario Ansible, il PDF e
  // l'assistente leggono il progetto dal disco senza passare da _migrateState, e
  // un file scritto in formato 1 sarebbe arrivato loro senza nessuna subnet.
  // Solo in memoria: il file cambia quando il client salva. Idempotente.
  if (st) migrateIpam(st);
  if (st && st.bgImageAsset) {
    try {
      const buf  = fs.readFileSync(path.join(assetsDir, st.bgImageAsset));
      const ext  = String(st.bgImageAsset.split('.').pop() || '').toLowerCase();
      const mime = _EXT_MIME[ext] || 'application/octet-stream';
      st.bgImage = `data:${mime};base64,${buf.toString('base64')}`;
    } catch (_) { st.bgImage = st.bgImage || null; }   // asset mancante → soft-fail
    delete st.bgImageAsset;
    delete st.bgImageHash;
  }
  return proj;
}

// Rimuove gli asset di un progetto (usato dalla delete route per non lasciare orfani).
function removeBgAsset(id, assetsDir) {
  const dir = assetsDir || ASSETS_DIR;
  for (const ext of Object.values(_MIME_EXT).concat('bin')) {
    try { fs.unlinkSync(path.join(dir, `${id}.${ext}`)); } catch (_) {}
  }
}

function nextId() {
  const ids = fs.readdirSync(PROJECTS_DIR)
    .filter(f => /^\d+\.json$/.test(f))
    .map(f => parseInt(f, 10));
  return ids.length ? Math.max(...ids) + 1 : 1;
}

// ⚠️ Rende una PROMESSA: chi salva deve aspettarla. Senza l'attesa la risposta
// parte prima che il file esista, e la lettura che segue puo' non trovarlo — un
// 404 su un progetto appena creato, oppure lo stato di prima su uno appena
// salvato. La coda per progetto (withProject) serializza le scritture: due
// salvataggi dello stesso progetto non si sovrappongono mai, e chi entra trova
// il disco come l'ha lasciato chi c'era prima.
function saveProject(id, name, state, createdAt, updatedAt) {
  return withProject(id, () => _salvaOra(id, name, state, createdAt, updatedAt));
}

async function _salvaOra(id, name, state, createdAt, updatedAt) {
  // Il NOME passa dalla forma condivisa (lib/user-text.js) qui e non nelle rotte:
  // è il collo di bottiglia di OGNI scrittura — crea, salva, copia, import DCIM —
  // quindi una via sola invece di quattro guardie da tenere allineate.
  // Misurato prima: un nome da 2 MB finiva su disco per intero (file da 2.048 KB),
  // e `\r\n`/NUL/ESC ci entravano tali e quali — mentre il puntatore backup, due
  // moduli più in là, li rifiuta dal primo giorno.
  name = cleanUserText(name);
  const file = path.join(PROJECTS_DIR, `${id}.json`);
  // Meta precedente (per saltare la riscrittura dell'asset se l'immagine è invariata).
  // Letto dal JSON RAW su disco (ha bgImageHash), non dallo stato riattaccato.
  let prevMeta = null;
  // Il file che non c'e' e il file illeggibile finiscono nello stesso ramo, ed e'
  // giusto: in tutt'e due i casi non c'e' un meta precedente da riusare.
  try { prevMeta = (JSON.parse(await fsp.readFile(file, 'utf8')).state) || null; } catch (_) { /* ignora */ }
  const storeState = await extractBgAsset(id, state, ASSETS_DIR, prevMeta);
  const rawVersion = Number(storeState.schemaVersion);
  storeState.schemaVersion = Number.isInteger(rawVersion) && rawVersion > 0
    ? rawVersion : PROJECT_STATE_SCHEMA_VERSION;
  await atomicWriteFileAsync(file, JSON.stringify(
    { format: 'infranet-project', schemaVersion: storeState.schemaVersion, id, name, created_at: createdAt, updated_at: updatedAt, state: storeState }
  ), PRIVATE_MODE);
  hardenBackup(file);   // il .bak e' la copia del file di prima: anche lui porta le credenziali
  // ⚠️ Chi ha scritto LO SA: la riga d'elenco tenuta da parte per questo progetto
  // non vale piu'. La firma su disco se ne accorgerebbe da sola quasi sempre, ma
  // «quasi» qui ha un caso vero — due scritture nello stesso millesimo e con la
  // stessa dimensione — e capita dove le scritture sono piu' fitte, cioe' in una
  // prova. Non e' una ridondanza: le due vie coprono due popolazioni diverse di
  // scrittori, la firma quelli che non controlliamo e questa riga l'unico che si
  // controlla.
  _cacheRighe.delete(`${id}.json`);
}

// ---- Leggere un progetto, e sapere DA DOVE --------------------------------
// `source`: 'main' quando si è letto il file del progetto, 'backup' quando si è
// dovuto ripiegare sull'ultima copia valida. `reason` dice quale dei due modi di
// non poter leggere: 'missing' (il file non c'è) oppure 'unreadable' (c'è e non
// si apre — un JSON troncato, ma su Windows anche un lock momentaneo di un
// antivirus o di un backup, che è il caso in cui il principale era SANO).
//
// ⚠️ **Perché ripiegare in silenzio non basta.** Il ripiego serve un contenuto
// più VECCHIO senza dirlo, e nello stesso istante `projectEtag` risponde `null`
// — «non lo so», che per disegno lascia passare il salvataggio (v. sotto). Chi
// apre, modifica e salva riscrive quindi il file principale con lo stato
// recuperato: da lì in poi la versione più vecchia È il progetto, e quella che
// c'era non la nomina più nessuno. Le due scelte sono giuste una per una; è il
// loro incrocio che perde lavoro. La cura non è rifiutare il salvataggio —
// punirebbe l'utente per un dubbio nostro — ma DIRLO a chi ha in mano il file,
// prima che ci scriva sopra.
function readProjectFile(id) {
  const file = path.join(PROJECTS_DIR, `${id}.json`);
  // La politica e' quella comune (`readJsonWithBak`): qui cambia solo cosa significa
  // «leggere» — il testo si rimette insieme col suo asset — e che il progetto
  // mancante si cerca ANCHE nel .bak. `quiet`: a segnalare il recupero, con l'id
  // del progetto, ci pensa la rotta (`_tagRecupero`).
  const r = readJsonWithBak(file, {
    parse: (testo) => reattachBgAsset(JSON.parse(testo), ASSETS_DIR),
    recoverMissing: true,
    quiet: true,
  });
  return { project: r.value, source: r.source, reason: r.reason };
}

// Il progetto e basta. La usano tutti i chiamanti che non hanno nessuno a cui
// dirlo (export, REST API v1, assistente, storico): il comportamento è quello di
// sempre, e non devono imparare niente di nuovo per continuare a funzionare.
function loadProject(id) {
  return readProjectFile(id).project;
}

// ---- Da cosa si capisce che un file e' cambiato -----------------------------
// Due fatti, e sempre gli stessi: quando e' stato scritto (al millesimo) e quanto
// e' grande. Li leggono DUE cose che sembrano lontane — il marcatore di versione
// qui sotto e la cache dell'elenco piu' giu' — e devono leggere gli stessi, perche'
// rispondono alla stessa domanda: «questo file e' ancora quello di prima?».
//
// ⭐ Se la coppia basta a RIFIUTARE un salvataggio perche' qualcuno ha riscritto il
// progetto sotto chi sta salvando, basta anche a dire che una riga d'elenco tenuta
// da parte e' ancora buona: il secondo uso e' piu' debole del primo, non piu' forte.
// E se un giorno non bastasse piu', i due sbaglierebbero INSIEME, da un posto solo —
// che e' la ragione per cui la coppia sta qui e non scritta due volte.
//
// `null` = il file non si puo' interrogare. Mai «invariato».
function _versioneFile(p) {
  try { const st = fs.statSync(p); return { mtimeMs: st.mtimeMs, size: st.size }; }
  catch (_) { return null; }
}

function _firmaFile(p) {
  const v = _versioneFile(p);
  return v ? `${v.mtimeMs}-${v.size}` : null;
}

// ---- Marcatore di versione (ETag) -------------------------------------------
// A che serve: al PUT, per accorgersi che il progetto è cambiato SOTTO chi sta
// salvando. Senza, due sessioni che salvano lo stesso progetto ricevono entrambe
// 200 e il lavoro di una delle due sparisce senza che nessuno lo dica — e con
// `data/organization.json`, che è UNO per installazione, bastano due sessioni
// qualsiasi, non due che hanno aperto lo stesso progetto.
//
// Si ricava dal FILE (mtime in millisecondi + dimensione), non dal documento: il
// formato non cambia e i progetti già scritti ne hanno uno da subito, senza
// migrazione.
//
// ⚠️ NON si usa `updated_at`: `timestamp()` (utils.js) tronca ai SECONDI, quindi
// due salvataggi nello stesso secondo darebbero lo stesso marcatore — e due
// salvataggi nello stesso secondo sono ESATTAMENTE il caso da riconoscere. Un
// marcatore che si ripete proprio quando serve non è un marcatore.
//
// `null` quando il file non c'è o non è leggibile: niente marcatore, nessuna
// pretesa. Chi confronta deve trattare `null` come «non posso saperlo» e lasciar
// passare, non come «non combacia» (rifiutare un salvataggio per un file che non
// siamo riusciti a interrogare punirebbe l'utente per un nostro dubbio).
//
// ⚠️ Il marcatore viaggia in un header e il client ne tiene uno in mano fra
// l'apertura e il salvataggio: cambiargli FORMA farebbe fallire il confronto di
// ogni scheda gia' aperta, cioe' un «qualcuno ha modificato il progetto» FALSO al
// primo salvataggio dopo l'aggiornamento. Per questo la forma si scrive UNA volta
// sola, qui: da quando anche l'organizzazione ha il suo marcatore i chiamanti sono
// due, e due copie della stessa forma sarebbero due copie che un giorno divergono.
function fileEtag(p) {
  const v = _versioneFile(p);
  return v ? `W/"${Math.round(v.mtimeMs)}-${v.size}"` : null;
}
function projectEtag(id) {
  return fileEtag(path.join(PROJECTS_DIR, `${id}.json`));
}

// Quanto c'è DENTRO un progetto, per chi lo guarda da fuori (il riquadro-sede
// della mappa inter-sede lo mostra prima di entrarci).
//
// ⚠️ `null`, non `0`, quando lo stato non c'è o non è leggibile. Un progetto
// senza `state` — importato da una versione vecchia, o copiato a mano — non è un
// progetto VUOTO: è un progetto di cui non sappiamo il contenuto. Scrivere `0`
// sarebbe un ripiego che a valle nessuno distingue da una misura, e la mappa
// direbbe «questa sede non ha apparati» di una sede che ne ha trenta.
function _projectCounts(state) {
  if (!state || typeof state !== 'object') return { devices: null, racks: null };
  const nodes = Array.isArray(state.nodes) ? state.nodes : null;
  const racks = Array.isArray(state.racks) ? state.racks : null;
  return {
    devices: nodes ? nodes.filter(n => n && !LAYOUT_TYPES.has(n.type)).length : null,
    racks: racks ? racks.length : null,
  };
}

// ⚠️ **Un progetto illeggibile non deve SPARIRE dalla lista.** Misurato dal
// vivo: con il file principale troncato questo record cadeva, e con esso il
// progetto — la tendina non lo mostrava più, l'avviso di recupero non poteva
// scattare (nessuno chiedeva quell'id), e se era l'unico progetto l'avvio ne
// creava uno NUOVO e vuoto, che è il modo più silenzioso di far sembrare perso
// un lavoro che sta ancora tutto lì, nel `.bak` accanto. La riga si ricostruisce
// quindi dall'ultima copia valida — lo stesso ripiego dell'apertura, non un
// secondo — e solo se manca anche quella il record cade davvero.
// Costa zero sulla via normale: il ripiego vive dentro il `catch`.
function _rigaLista(o) {
  // Il parse dell'intero file avviene comunque (serve a id/name/date): i
  // conteggi costano una scansione dell'array già in memoria, non un I/O.
  const c = _projectCounts(o.state);
  return { id: o.id, name: o.name, created_at: o.created_at, updated_at: o.updated_at,
           devices: c.devices, racks: c.racks };
}

// ---- L'elenco, pagato una volta per SCRITTURA e non una per lettura ---------
// Misurato prima di toccarlo, 40 giri sincroni, su DUE regimi: sullo store reale
// (19 progetti, 0,72 MB) **9,9 ms p50**; su dodici progetti da 1000 nodi (5,79 MB)
// **67,9 p50 e 84,0 p95** — e l'audit del 30/08, su 7,6 MB, misurava 102 e 251.
// ⚠️ Non sono due difetti: sono lo stesso codice a due REGIMI, e quello che conta e'
// il secondo, perche' e' il profilo cliente (dodici sedi da cinquecento apparati).
// Il primo numero, da solo, direbbe che qui non c'e' niente da sistemare.
//
// Perche' fa male: e' tutto sincrono nel processo unico del server, quindi per quella
// durata NON viene servita nessun'altra richiesta, di nessun utente. E il conteggio
// apparati per sede del pannello inter-sede esce da qui — il costo cresce col numero
// di sedi, cioe' proprio con cio' che rende grande un'installazione.
//
// La riga d'elenco di un progetto dipende SOLO dal suo file: quindi si tiene da parte
// e si rifa' quando il file cambia. Il parse si paga una volta per scrittura invece
// che una per lettura.
//
// ⚠️ La mappa si RICOSTRUISCE a ogni giro con i soli file che ci sono davvero, invece
// di cancellare le voci morte: un progetto eliminato esce da solo, e la cache non puo'
// crescere oltre il numero di file. Non c'e' un elenco da tenere aggiornato a mano.
//
// ⚠️ Le righe escono COPIATE. Prima ogni chiamata ne costruiva di nuove e il chiamante
// se le teneva; consegnare quelle della cache vorrebbe dire che un chiamante che ne
// modifica una — oggi nessuno lo fa, ma e' una riga in un'altra rotta — avvelenerebbe
// tutte le letture successive. Il contratto non cambia perche' e' cambiato il modo di
// fare il conto.
let _cacheRighe = new Map();

// La riga di un file, con la firma di cio' da cui e' stata ricavata.
// `daBak`: la riga non viene dal file principale ma dall'ultima copia valida, e allora
// va sorvegliata anche la copia — se no una riga ricavata da un `.bak` poi riscritto
// resterebbe ferma per sempre.
function _voceElenco(file, firma) {
  try {
    return { firma, daBak: false, firmaBak: null, riga: _rigaLista(JSON.parse(fs.readFileSync(file, 'utf8'))) };
  } catch (_) { /* principale illeggibile → l'ultima copia valida */ }
  // ⚠️ La firma del ripiego si prende PRIMA di leggerlo. Presa dopo, se il `.bak`
  // venisse riscritto nel mezzo, terrebbe da parte la firma NUOVA accanto a un
  // contenuto vecchio: uno stantio che non scade piu'.
  const bak = `${file}.bak`;
  const firmaBak = _firmaFile(bak);
  let riga = null;
  try { riga = _rigaLista(JSON.parse(fs.readFileSync(bak, 'utf8'))); }
  catch (_) { _metteDaParte(file); /* nemmeno la copia e' valida: il record cade dall'elenco, ma il file si mette da parte e il log lo dice */ }
  return { firma, daBak: true, firmaBak, riga };
}

function listProjects() {
  const nuova = new Map();
  const righe = [];
  for (const f of fs.readdirSync(PROJECTS_DIR)) {
    if (!/^\d+\.json$/.test(f)) continue;
    const file = path.join(PROJECTS_DIR, f);
    // La firma si legge PRIMA del contenuto, per lo stesso motivo del `.bak`.
    const firma = _firmaFile(file);
    const vecchia = _cacheRighe.get(f);
    // ⚠️ Due `null` combaciano, ed e' voluto: se il file non si riesce a interrogare
    // (su Windows un lock momentaneo di un antivirus e' il caso normale) la riga di
    // prima e' la risposta migliore che abbiamo. L'alternativa sarebbe far SPARIRE il
    // progetto dall'elenco, che questo file ha gia' deciso di non fare mai.
    const buona = !!vecchia && vecchia.firma === firma
      && (!vecchia.daBak || vecchia.firmaBak === _firmaFile(`${file}.bak`));
    const voce = buona ? vecchia : _voceElenco(file, firma);
    nuova.set(f, voce);
    if (voce.riga) righe.push({ ...voce.riga });
  }
  _cacheRighe = nuova;
  return righe
    // Fallback su stringa vuota: un JSON progetto valido ma privo di `updated_at`
    // (importato da una versione vecchia o copiato a mano) faceva throw su
    // `undefined.localeCompare` -> 500 sull'INTERA lista progetti (utente bloccato
    // su ogni progetto). Ora quel record finisce in coda, la lista regge.
    // ⚠️ A PARITÀ di `updated_at` decide l'id, dal più recente. Senza questo
    // spareggio l'ordine dei pari non era definito: `timestamp()` (utils.js)
    // tronca ai SECONDI, quindi due progetti salvati nello stesso secondo
    // confrontano uguale e a decidere restava l'ordine di `readdirSync` — che è
    // lessicografico sui nomi di file, quindi `10.json` prima di `2.json`, e non
    // è nemmeno garantito dal filesystem. Non è un dettaglio da test: all'avvio
    // l'app apre `list[0]`, così *quale progetto si apre* poteva cambiare fra un
    // riavvio e l'altro, e la tendina mostrare due ordini diversi per gli stessi
    // dati. L'id cresce nel tempo: a parità di secondo, l'ultimo creato è l'ultimo
    // toccato — stessa direzione dell'ordinamento, non una regola nuova.
    .sort((a, b) => String(b.updated_at || '').localeCompare(String(a.updated_at || ''))
                 || (Number(b.id) || 0) - (Number(a.id) || 0));
}

// Id progetto SICURO: intero positivo, o null. `loadProject` fa
// path.join(PROJECTS_DIR, `${id}.json`): senza coercizione un projectId preso
// da un body ("../projects/2") usciva dalla cartella (smoke 06/09: la
// /dcim/compare lo passava crudo). Le route con :id usano già `+req.params.id`.
function safeProjectId(raw) {
  const n = Number(raw);
  return (Number.isInteger(n) && n > 0) ? n : null;
}

module.exports = {
  PROJECTS_DIR, ASSETS_DIR, atomicWriteFile, atomicWriteFileAsync, readJsonWithBak, withProject, CHIAVE_NUOVO,
  PRIVATE_MODE, PRIVATE_DIR_MODE, _dirModeOf, _privateMode, hardenFile, hardenBackup, hardenTree,
  _tmpPath, nextId, saveProject, loadProject, readProjectFile, listProjects, safeProjectId,
  HISTORY_DIR: path.join(PROJECTS_DIR, 'history'),   // lo storico, fuori dai <id>.json (server/history-store-fs.js)
  extractBgAsset, reattachBgAsset, removeBgAsset, projectEtag, fileEtag,
};

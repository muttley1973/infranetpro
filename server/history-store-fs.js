'use strict';
// ============================================================
//  HISTORY STORE — backend a FILE (v1), dietro un'interfaccia stabile
// ============================================================
// Lo storico del progetto vive FUORI dal <id>.json (paletto: non appesantire i
// JSON, già al limite). Tutto passa da un'interfaccia `historyStore` così un
// domani un backend SQLite (ADR D7) subentra senza toccare route né UI.
//
// Due livelli di "fotografia":
//   • TIMELINE leggera (Fase 3): una riga ~1 KB per Verifica (append-only JSONL).
//     Linea del tempo (salute/divergenze nel tempo, diff tra due date).
//   • SNAPSHOT completo RIPRISTINABILE (Fase 4): lo stato intero gzip, di rado
//     (Salva/on-demand/pre-rischiose). Restore = torni a una versione.
//
// ── CONTRATTO delle fotografie (cio' che un backend SQLite deve rispettare per subentrare) ───────────────
//   putSnapshot(id, { at, by, label?, reason? }, stato) → record
//   listSnapshots(id, { withCounts? })                  → record[] in ordine cronologico
//   getSnapshot(id, snapId)                             → stato | null        (snapId: solo cifre, altrimenti null)
//   pruneSnapshots(id, { now? })                        → quante ne restano
//   clearSnapshots(id)                                  → quante ne ha eliminate (TUTTE, anche quelle con nome: e' un gesto esplicito dell'amministratore)
// e, per le altre due liste che la finestra Storia mostra: clearTimeline(id) → quante righe, clearAudit(id) → quante voci. Eliminano e basta: la RIGA
// DI TRACCIA («Storia azzerata», chi, quando) la scrive la rotta con saveAudit, mai l'archivio.
// Il record e' PIATTO e fatto di scalari: { id, at, by, label, reason, sizeGz, nodes, links, idTop } = una riga di tabella.
// `nodes` e `links` (i conteggi grezzi di state.nodes e state.links) li calcola `tmStateCounts` (lib/time-machine.js) AL PUT:
// la curva della Time Machine non apre ogni blob. `idTop` sono gli id piu' alti per prefisso, come testo («ap9 pc35 prn9»,
// `nodeIdTopText` in lib/node-ids.js): l'app ne alza il suo contatore, cosi' un id di un apparato che esiste in una fotografia
// non viene ridato a un apparato nuovo (la Time Machine accoppia per id). Le fotografie nate prima ricevono conteggi e `idTop` da
// `listSnapshots(id, { withCounts: true })`, una volta sola (in SQL: un UPDATE sulle righe con nodes o idTop NULL). `at` e' UTC
// senza fuso: si legge con `tmParseAt`.
// La POLITICA di conservazione non e' qui: e' `snapThin` in lib/snapshot-retention.js, uguale per ogni archivio; l'archivio la applica
// (a ogni putSnapshot e su richiesta) e cancella i record scartati. Le route NON toccano file: parlano solo con quest'interfaccia.
//
// Layout su disco (baseDir = projects/history, gitignored con projects/):
//   <baseDir>/<id>/timeline.jsonl                 — righe di timeline
//   <baseDir>/<id>/snapshots.jsonl                — indice meta degli snapshot
//   <baseDir>/<id>/snapshots/<snapId>.json.gz     — stato intero gzip
//   <baseDir>/<id>/presence.json                  — chi c'è / chi non c'è (corrente)
//   <baseDir>/<id>/observations.json              — chi è stato visto dove, e quante volte
//   <baseDir>/<id>/audit.json                     — giornale «chi/quando/cosa» del documento
//   <baseDir>/<id>/health.json                    — salute delle interfacce: ultima lettura e quella di prima
//   <baseDir>/<id>/neighbors.json                 — i vicini LLDP/CDP riferiti da ogni apparato, e da quante letture non si sentono
//   <baseDir>/<id>/automation.json                — il giro automatico sul server: la CONFIG (acceso, ogni quanto, fasce)
//   <baseDir>/<id>/automation-state.json          — ...lo STATO (giro in corso, ultimo, ultimi 50, fallimenti di fila, giri mancati)
//   <baseDir>/<id>/automation-queue.json          — ...la CODA delle proposte da approvare
// Le tre dell'automazione sono file piatti e scalari (lib/automation-state.js): `read/save` × config/stato/coda sono le UNICHE sei funzioni
// da riscrivere il giorno che questo store passa a un database. Il documento `<id>.json` NON lo tocca mai nessuna di queste.
const fs = require('fs');
const { PRIVATE_MODE, PRIVATE_DIR_MODE } = require('./projects-store');
// Quante fotografie senza conteggi completa UNA richiesta (le piu' recenti) e quante per lotto il lavoro in sottofondo.
const SNAP_BACKFILL_SYNC = 30, SNAP_BACKFILL_BATCH = 20;
const RENAME_RETRIES = 6;       // nuovi tentativi del rename atomico su Windows (EPERM/EBUSY/EACCES transitori); attese 20+40+…+120 ms = 420 ms al massimo
const RENAME_WAIT_MS = 20;
const path = require('path');
const zlib = require('zlib');
const { tmStateCounts } = require('../lib/time-machine.js');   // i conteggi (nodi, cavi) di una fotografia: una definizione sola
const { nodeIdTopText } = require('../lib/node-ids.js');       // gli id piu' alti per prefisso di una fotografia (il contatore dell'app non li ridà)
const { SNAPSHOT_CAP, SNAP_KEEP_ALL_MS, SNAP_HOURLY_MS, SNAP_DAILY_MS, SNAP_WEEKLY_MS, SNAP_MIN_GAP_MS, snapThin } = require('../lib/snapshot-retention.js');

function removeProjectHistory(baseDir, projectId) {
  const rawBaseDir = String(baseDir == null ? '' : baseDir).trim();
  if (!rawBaseDir) return false;
  const root = path.resolve(rawBaseDir);
  const id = String(projectId == null ? '' : projectId);
  if (!/^\d+$/.test(id) || root === path.parse(root).root) return false;
  const target = path.resolve(root, id);
  if (target === root || !target.startsWith(root + path.sep)) return false;
  fs.rmSync(target, { recursive: true, force: true });
  return true;
}

// Retention TIMELINE: generosa (righe minuscole). Cap numero + età.
//
// ⚠️ Il tetto deve BASTARE a coprire l'età dichiarata, altrimenti è lui la
// regola vera e l'anno qui sotto è una promessa che non si mantiene. La riga la
// scrive solo la Verifica COMPLETA, e il monitoraggio automatico può girare ogni
// ora: **8.760 righe l'anno**. Con i 2000 di prima la storia si fermava a ~83
// giorni — il conteggio zittiva l'età senza dirlo. Una riga misurata sul disco
// sta in 270 byte: un anno intero occupa ~2,4 MB per progetto.
const TIMELINE_CAP = 10000;                              // > 8.760 = un anno di Verifiche orarie
const TIMELINE_MAX_AGE_MS = 365 * 24 * 3600 * 1000;      // 1 anno

// Retention SNAPSHOT: la politica (finestre, tetto, etichettate esenti) sta in lib/snapshot-retention.js — una decisione sul tempo,
// non un dettaglio del disco: il giorno che lo storico passa a SQLite (ADR D7) il nuovo archivio chiama la stessa `snapThin`.

function createFsHistoryStore(opts = {}) {
  const baseDir = opts.baseDir;
  if (!baseDir) throw new Error('history-store-fs: baseDir richiesto');
  const tlCap    = opts.timelineCap      || TIMELINE_CAP;
  const tlMaxAge = opts.timelineMaxAgeMs || TIMELINE_MAX_AGE_MS;
  const snapCap  = opts.snapshotCap      || SNAPSHOT_CAP;

  const _dir          = (id) => path.join(baseDir, String(id));
  const _timelineFile = (id) => path.join(_dir(id), 'timeline.jsonl');
  const _snapDir      = (id) => path.join(_dir(id), 'snapshots');
  const _snapIndex    = (id) => path.join(_dir(id), 'snapshots.jsonl');
  const _presenceFile = (id) => path.join(_dir(id), 'presence.json');
  const _observationsFile = (id) => path.join(_dir(id), 'observations.json');
  const _auditFile = (id) => path.join(_dir(id), 'audit.json');
  const _healthFile = (id) => path.join(_dir(id), 'health.json');
  const _neighborsFile = (id) => path.join(_dir(id), 'neighbors.json');
  const _automationFiles = { config: 'automation.json', state: 'automation-state.json', queue: 'automation-queue.json' };
  const _automationFile = (id, what) => path.join(_dir(id), _automationFiles[what]);

  // Le cartelle dello storico sono private come i file che contengono (v. PRIVATE_DIR_MODE in projects-store.js).
  const _mkdir = (dir) => fs.mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE });

  // Scrittura atomica: tmp + rename (vale per stringhe e Buffer/gzip).
  function _atomicWrite(file, data) {
    const tmp = file + '.tmp';
    // Gli snapshot sono copie intere del progetto — credenziali SNMP comprese — e la presenza/audit
    // dicono chi e dove: stessi permessi del progetto (0600), non la maschera di default.
    const fd = fs.openSync(tmp, 'w', PRIVATE_MODE);
    try { fs.writeSync(fd, data); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    _renameRetry(tmp, file);
  }
  // ⚠️ Su Windows `rename` SOPRA un file che un altro handle ha aperto (un antivirus, l'indicizzatore, un altro processo che lo sta leggendo in quel
  // momento) fallisce con EPERM/EBUSY/EACCES — per un istante, non per sempre. Senza un nuovo tentativo, un Salva sfortunato perdeva la fotografia
  // (e l'e2e della Time Machine, che semina lo storico mentre il server lo legge, cadeva una volta ogni tanto). Pochi tentativi brevi e SOLO per
  // questi tre codici: ENOENT, ENOSPC… sono errori veri e escono subito.
  function _renameRetry(from, to) {
    const TRANSIENT = new Set(['EPERM', 'EBUSY', 'EACCES']);
    for (let i = 0; ; i++) {
      try { fs.renameSync(from, to); return; }
      catch (e) {
        if (!(e && TRANSIENT.has(e.code)) || i >= RENAME_RETRIES) throw e;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_WAIT_MS * (i + 1));     // attesa breve e crescente, senza occupare la CPU
      }
    }
  }
  // Legge un JSONL tollerando righe corrotte (le salta).
  function _readLines(file) {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch (_) { return []; }
    const out = [];
    for (const line of raw.split('\n')) {
      const s = line.trim();
      if (!s) continue;
      try { out.push(JSON.parse(s)); } catch (_) { /* riga corrotta: salta */ }
    }
    return out;
  }
  const _at = (e) => { const t = Date.parse(e && e.at); return Number.isFinite(t) ? t : 0; };

  // ── TIMELINE ───────────────────────────────────────────────────────
  function _pruneTimeline(entries) {
    let arr = entries;
    if (tlMaxAge > 0) {
      const cutoff = Date.now() - tlMaxAge;
      arr = arr.filter(e => _at(e) === 0 || _at(e) >= cutoff);
    }
    if (arr.length > tlCap) arr = arr.slice(arr.length - tlCap);
    return arr;
  }

  // ── SNAPSHOT — assottigliamento: la regola e' in lib/snapshot-retention.js (snapThin), qui si applica al disco ──
  function _applySnapPrune(projectId, metas, now) {
    const { keep, drop } = snapThin(metas, now, snapCap);
    const kept = metas.filter(m => keep.has(m.id));
    _atomicWrite(_snapIndex(projectId), kept.map(m => JSON.stringify(m)).join('\n') + '\n');
    for (const id of drop) { try { fs.unlinkSync(path.join(_snapDir(projectId), id + '.json.gz')); } catch (_) { /* best-effort */ } }
    return kept;
  }

  // ── Conteggi delle fotografie nate PRIMA (nodes, links, idTop): si completano a lotti ──
  const _haCounts = (m) => Number.isFinite(m.nodes) && Number.isFinite(m.links) && typeof m.idTop === 'string';
  // UN lotto, tutto in un turno: rilegge l'indice FRESCO, completa al piu' `limit` fotografie incomplete (dalla piu' recente), riscrive. Una fotografia nata o
  // tolta fra un lotto e l'altro non si perde, perche' il lotto non tiene in mano un elenco vecchio. Un blob illeggibile entra in `skip` (si riprova alla richiesta dopo).
  // Ritorna true se ha scritto qualcosa.
  function _backfillStep(projectId, limit, skip) {
    const metas = _readLines(_snapIndex(projectId));
    let fatti = 0, changed = false;
    for (let i = metas.length - 1; i >= 0 && fatti < limit; i--) {
      const m = metas[i];
      if (_haCounts(m) || skip.has(m.id)) continue;
      fatti++;
      const st = _readBlob(projectId, m.id);
      if (!st) { skip.add(m.id); continue; }
      const c = tmStateCounts(st); m.nodes = c.nodes; m.links = c.links; m.idTop = nodeIdTopText(st.nodes); changed = true;
    }
    if (changed) _atomicWrite(_snapIndex(projectId), metas.map(m => JSON.stringify(m)).join('\n') + '\n');
    return changed;
  }
  const _backfilling = new Set();
  function _backfillLater(projectId, skip) {
    const key = String(projectId);
    if (_backfilling.has(key)) return;
    _backfilling.add(key);
    const turn = () => {
      let rimasti;
      try {
        _backfillStep(projectId, SNAP_BACKFILL_BATCH, skip);
        rimasti = _readLines(_snapIndex(projectId)).some(m => !_haCounts(m) && !skip.has(m.id));
      } catch (_) { rimasti = false; /* best-effort: il resto si riprova alla richiesta dopo */ }
      if (rimasti) setImmediate(turn); else _backfilling.delete(key);
    };
    setImmediate(turn);
  }

  // Lo stato di una fotografia, o null. :sid arriva grezzo dall'URL. Gli id sono SEMPRE numerici (String(Date.now())
  // eventualmente +1 in caso di collisione), quindi qualunque cosa fuori da [0-9] è ostile: un id con separatori o «..»
  // potrebbe uscire dalla cartella snapshots/ (path traversal; admin-only, ma comunque da chiudere). Fuori formato → niente,
  // come un id inesistente.
  function _readBlob(projectId, id) {
    const sid = String(id);
    if (!/^\d+$/.test(sid)) return null;
    let buf;
    try { buf = fs.readFileSync(path.join(_snapDir(projectId), sid + '.json.gz')); } catch (_) { return null; }
    try { return JSON.parse(zlib.gunzipSync(buf).toString('utf8')); } catch (_) { return null; }
  }

  return {
    // ── TIMELINE (Fase 3) ─────────────────────────────────────────────
    appendTimeline(projectId, entry) {
      _mkdir(_dir(projectId));
      const file = _timelineFile(projectId);
      const entries = _pruneTimeline(_readLines(file).concat([entry]));
      _atomicWrite(file, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
      return entry;
    },
    listTimeline(projectId, q = {}) {
      let entries = _readLines(_timelineFile(projectId));
      if (q.from) entries = entries.filter(e => String(e.at || '') >= String(q.from));
      if (q.to)   entries = entries.filter(e => String(e.at || '') <= String(q.to));
      const lim = q.limit | 0;
      if (lim > 0 && entries.length > lim) entries = entries.slice(entries.length - lim);
      return entries;
    },
    // Azzera la timeline: il file sparisce. Ritorna quante righe c'erano. Idempotente (su una timeline vuota/assente ritorna 0).
    clearTimeline(projectId) {
      const n = _readLines(_timelineFile(projectId)).length;
      fs.rmSync(_timelineFile(projectId), { force: true });
      return n;
    },
    pruneTimeline(projectId) {
      const entries = _pruneTimeline(_readLines(_timelineFile(projectId)));
      _atomicWrite(_timelineFile(projectId), entries.map(e => JSON.stringify(e)).join('\n') + '\n');
      return entries.length;
    },

    // ── SNAPSHOT completi ripristinabili (Fase 4) ─────────────────────
    // Salva lo `stateObj` INTERO gzip + una riga meta nell'indice, poi assottiglia.
    // meta = { at, by, label?, reason? }; ritorna il record salvato (con id, sizeGz).
    putSnapshot(projectId, meta, stateObj) {   // il record porta anche i conteggi (nodes, links): la curva della Time Machine non apre ogni blob
      _mkdir(_snapDir(projectId));
      let id = String(Date.now());
      let blob = path.join(_snapDir(projectId), id + '.json.gz');
      while (fs.existsSync(blob)) { id = String(Number(id) + 1); blob = path.join(_snapDir(projectId), id + '.json.gz'); }
      const gz = zlib.gzipSync(Buffer.from(JSON.stringify(stateObj)));
      _atomicWrite(blob, gz);
      const counts = tmStateCounts(stateObj);
      const rec = { id, at: (meta && meta.at) || '', by: (meta && meta.by) || 'sistema',
                    label: (meta && meta.label) || '', reason: (meta && meta.reason) || '', sizeGz: gz.length,
                    nodes: counts.nodes, links: counts.links, idTop: nodeIdTopText(stateObj && stateObj.nodes) };
      const metas = _readLines(_snapIndex(projectId)).concat([rec]);
      _applySnapPrune(projectId, metas, Date.now());
      return rec;
    },
    // Con `{ withCounts: true }` le fotografie nate PRIMA dei conteggi (nodes, links) o degli id piu' alti (idTop) li ricevono ora,
    // una volta per tutte: si legge il loro blob, si scrive nell'indice. Un blob illeggibile resta senza (e si riprova alla prossima
    // richiesta).
    listSnapshots(projectId, o = {}) {
      // Indice cronologico (ASC). Filtra i record il cui blob è sparito (coerenza).
      let metas = _readLines(_snapIndex(projectId));
      // I conteggi mancanti si completano a LOTTI: la richiesta ne fa subito al piu' SNAP_BACKFILL_SYNC (le piu' recenti, dove guarda la finestra del Time Machine),
      // il resto lo fa un lavoro in sottofondo che cede il turno fra un lotto e l'altro. Prima si decomprimevano IN SINCRONO tutti i blob (fino a 600) dentro una GET.
      if (o && o.withCounts && metas.some(m => !_haCounts(m))) {
        const skip = new Set();
        if (_backfillStep(projectId, SNAP_BACKFILL_SYNC, skip)) metas = _readLines(_snapIndex(projectId));
        if (metas.some(m => !_haCounts(m) && !skip.has(m.id))) _backfillLater(projectId, skip);
      }
      return metas.filter(m => fs.existsSync(path.join(_snapDir(projectId), m.id + '.json.gz')));
    },
    getSnapshot(projectId, id) {
      return _readBlob(projectId, id);
    },
    // Elimina TUTTE le fotografie del progetto: l'indice e ogni blob `<cifre>.json.gz` (anche quelli orfani, senza riga nell'indice). Tocca solo la
    // cartella snapshots/ e l'indice di QUESTO progetto, mai gli altri file dello storico. Ritorna quante righe aveva l'indice.
    clearSnapshots(projectId) {
      const n = _readLines(_snapIndex(projectId)).length;
      let files = [];
      try { files = fs.readdirSync(_snapDir(projectId)); } catch (_) { /* nessuna cartella: niente da eliminare */ }
      for (const f of files) if (/^\d+\.json\.gz$/.test(f)) { try { fs.rmSync(path.join(_snapDir(projectId), f), { force: true }); } catch (_) { /* best-effort */ } }
      fs.rmSync(_snapIndex(projectId), { force: true });
      return n;
    },
    // Prune on-demand (now iniettabile per test deterministici dell'assottigliamento).
    pruneSnapshots(projectId, o = {}) {
      const now = Number.isFinite(o.now) ? o.now : Date.now();
      return _applySnapPrune(projectId, _readLines(_snapIndex(projectId)), now).length;
    },
    // ── PRESENZA (chi c'è / chi non c'è) ────────────────────────────────
    // Sta qui e non nel <id>.json per la stessa ragione della timeline: non è
    // una modifica al documento, è una MISURA. Il documento lo scrive l'utente e
    // aspetta Salva; la presenza la scrive la rete e non può aspettare nessuno,
    // altrimenti un apparato spento torna verde al primo reload.
    // File singolo sovrascritto (non append): esiste UNA presenza corrente.
    savePresence(projectId, presence) {
      _mkdir(_dir(projectId));
      const rec = { at: new Date().toISOString(), nodes: (presence && presence.nodes) || {} };
      _atomicWrite(_presenceFile(projectId), JSON.stringify(rec));
      return rec;
    },
    readPresence(projectId) {
      try { return JSON.parse(fs.readFileSync(_presenceFile(projectId), 'utf8')); }
      catch (_) { return null; }   // assente o illeggibile = nessuna presenza salvata
    },
    // ── OSSERVAZIONI di scoperta (chi è stato visto dove, e quante volte) ──
    // Stessa ragione della presenza: è una misura, non documentazione. Su un
    // progetto con pochi apparati arrivava a pesare il 96% del <id>.json.
    // File singolo sovrascritto: esiste UN elenco corrente, già sfoltito da chi
    // lo passa (aging 90gg + tetto in lib/discovery-history.js).
    saveObservations(projectId, history) {
      _mkdir(_dir(projectId));
      const list = (history && Array.isArray(history.observations)) ? history.observations : [];
      const rec = { at: new Date().toISOString(), observations: list };
      _atomicWrite(_observationsFile(projectId), JSON.stringify(rec));
      return rec;
    },
    readObservations(projectId) {
      try { return JSON.parse(fs.readFileSync(_observationsFile(projectId), 'utf8')); }
      catch (_) { return null; }   // assente o illeggibile = nessuna osservazione salvata
    },
    // ── GIORNALE delle modifiche (chi / quando / cosa) ────────────────────
    // ⚠️ Non è una misura come presenza e osservazioni: è la storia del documento.
    // Sta qui per la ragione della TIMELINE — è un giornale append-only, cresce da
    // solo, e il codice lo trattava già da non-documento (fuori da undo e snapshot).
    // File singolo sovrascritto: la fusione (unione senza duplicati, cap alle più
    // recenti) la fa `foldAudit` in lib/audit-log.js prima di arrivare qui.
    saveAudit(projectId, journal) {
      _mkdir(_dir(projectId));
      const entries = (journal && Array.isArray(journal.entries)) ? journal.entries : [];
      const rec = { at: new Date().toISOString(), entries };
      _atomicWrite(_auditFile(projectId), JSON.stringify(rec));
      return rec;
    },
    readAudit(projectId) {
      try { return JSON.parse(fs.readFileSync(_auditFile(projectId), 'utf8')); }
      catch (_) { return null; }   // assente o illeggibile = nessun giornale salvato
    },
    // Azzera il giornale delle modifiche: il file sparisce. Ritorna quante voci c'erano (0 se assente/illeggibile).
    clearAudit(projectId) {
      const j = this.readAudit(projectId), n = (j && Array.isArray(j.entries)) ? j.entries.length : 0;
      fs.rmSync(_auditFile(projectId), { force: true });
      return n;
    },
    // ── SALUTE delle interfacce (errori, scarti, stato: ultima lettura e quella di prima) ──
    // Una MISURA come presenza e osservazioni, e come loro sta fuori dal documento: cambia a ogni Sync e
    // cresce con gli apparati. File singolo sovrascritto; la fusione (la lettura nuova scorre quella di
    // prima, mai due volte la stessa) la fa `healthFold` in lib/health-store.js prima di arrivare qui. Il
    // file contiene righe piatte e scalari (v. quel file): il giorno che questo store passa a un database,
    // `saveHealth`/`readHealth` sono le UNICHE due funzioni da riscrivere.
    saveHealth(projectId, file) {
      _mkdir(_dir(projectId));
      const rec = { v: (file && file.v) || 1, at: new Date().toISOString(), nodes: (file && file.nodes) || {} };
      _atomicWrite(_healthFile(projectId), JSON.stringify(rec));
      return rec;
    },
    readHealth(projectId) {
      try { return JSON.parse(fs.readFileSync(_healthFile(projectId), 'utf8')); }
      catch (_) { return null; }   // assente o illeggibile = nessuna salute salvata
    },
    // ── VICINI LLDP/CDP (chi e' collegato a chi, e da quante letture sane non si sente piu') ──
    // Una MISURA come la salute e le osservazioni: sta fuori dal documento. File singolo sovrascritto; la fusione (i mancati
    // crescono solo su letture sane, la stessa lettura non conta due volte) la fa `neighborFold` in lib/neighbor-store.js prima
    // di arrivare qui. Il file contiene righe piatte e scalari: `saveNeighbors`/`readNeighbors` sono le UNICHE due funzioni
    // da riscrivere il giorno che questo store passa a un database.
    saveNeighbors(projectId, file) {
      _mkdir(_dir(projectId));
      const rec = { v: (file && file.v) || 1, at: new Date().toISOString(), nodes: (file && file.nodes) || {} };
      _atomicWrite(_neighborsFile(projectId), JSON.stringify(rec));
      return rec;
    },
    readNeighbors(projectId) {
      try { return JSON.parse(fs.readFileSync(_neighborsFile(projectId), 'utf8')); }
      catch (_) { return null; }   // assente o illeggibile = nessun vicino salvato
    },
    // ── GIRO AUTOMATICO sul server: config, stato, coda (lib/automation-state.js) ──
    // Stanno fuori dal documento: il giro li scrive, e il documento (ETag) non si muove. Chi chiama passa SEMPRE da lib/automation-state.js
    // (validazione, tetti, niente segreti): qui si scrive e si legge e basta. Assente o illeggibile = null (il chiamante parte dal vuoto).
    saveAutomation(projectId, what, value) {
      if (!_automationFiles[what]) throw new Error('automation: file sconosciuto: ' + what);
      _mkdir(_dir(projectId));
      _atomicWrite(_automationFile(projectId, what), JSON.stringify(value));
      return value;
    },
    readAutomation(projectId, what) {
      if (!_automationFiles[what]) throw new Error('automation: file sconosciuto: ' + what);
      try { return JSON.parse(fs.readFileSync(_automationFile(projectId, what), 'utf8')); }
      catch (_) { return null; }
    },
    removeProject(projectId) {
      return removeProjectHistory(baseDir, projectId);
    },
  };
}

// TIMELINE_CAP/TIMELINE_MAX_AGE_MS sono esportate perché il loro ACCORDO è un
// invariante sotto test: il tetto sul numero non deve mai anticipare l'età.
module.exports = { createFsHistoryStore, removeProjectHistory, SNAP_BACKFILL_SYNC, TIMELINE_CAP, TIMELINE_MAX_AGE_MS,
  SNAPSHOT_CAP, SNAP_KEEP_ALL_MS, SNAP_HOURLY_MS, SNAP_DAILY_MS, SNAP_WEEKLY_MS, SNAP_MIN_GAP_MS };

'use strict';
// ============================================================
//  Router CRUD progetti (estratto da server.js, logica invariata).
// ============================================================
const express = require('express');
const fs   = require('fs');
const path = require('path');
const auth = require('../../auth');
const { timestamp } = require('../../utils');
const { PROJECTS_DIR, HISTORY_DIR, nextId, saveProject, loadProject, readProjectFile, listProjects, removeBgAsset, projectEtag,
  withProject, CHIAVE_NUOVO } = require('../projects-store');
const { removeProjectHistory, createFsHistoryStore } = require('../history-store-fs');
const { mergePresence, foldPresence, collectPresence, stripPresence } = require('../../lib/presence-store');
const { mergeObservations, foldObservations, stripObservations } = require('../../lib/discovery-history');
const { stripDerivedVlan, redactSecretBag } = require('../../lib/project-format');
const { mergeAudit, foldAudit, stripAudit } = require('../../lib/audit-log');
const { runProjectDeleteHooks } = require('../module-registry');
const { stripRefCreds } = require('../../lib/backup-ref.js');
const { addrFamily } = require('../../lib/cidr.js');
const { repairUnsafeIds } = require('../../lib/id-safety.js');
const { mergeInventory } = require('../technician-inventory');
const { keepSecrets } = require('../secret-keep');

const router = express.Router();
// Presenza salvata: la scrive il router storico dopo ogni Verifica, e la rilegge la
// GET qui sotto. Questo router la tocca in scrittura in un solo caso — il Salva, che
// vi fa confluire la presenza dei progetti vecchi prima di toglierla dal documento.
// Stessa cartella, stessa interfaccia: un domani il backend SQLite subentra a entrambi.
const _history = createFsHistoryStore({ baseDir: HISTORY_DIR });

// ── La presenza non è documentazione ─────────────────────────────────
// `n.proof` è una MISURA (chi c'era, quando, con che prova): il documento lo scrive
// l'utente, la presenza la scrive la rete. Vive nel sidecar `history/<id>/presence.json`,
// dove la Verifica la salva da sé senza aspettare un Salva, e da dove la GET la
// rimette nello stato. Restava però anche DENTRO al `<id>.json`, perché il Salva
// rimandava indietro lo stato intero: due copie della stessa misura, tenute allineate
// da una regola di freschezza che esisteva solo per rimediare al doppione.
//
// Qui si chiude: prima di scrivere, la presenza CONFLUISCE nel sidecar (vince la più
// fresca) ed ESCE dallo stato. Sui progetti scritti prima d'ora è anche la migrazione
// — i loro rossi vengono promossi nel sidecar invece di sparire col primo Salva.
function _presenceOutOfDocument(id, state) {
  try {
    const folded = foldPresence(_history.readPresence(id), collectPresence(state));
    if (Object.keys(folded.nodes).length) _history.savePresence(id, folded);
  } catch (_) { /* best-effort: un sidecar che non si scrive non deve bloccare il Salva */ }
  stripPresence(state);
}

// ── Le osservazioni di scoperta nemmeno ──────────────────────────────
// Stessa natura, stesso trattamento: «questo MAC l'ho visto su questa porta, N
// volte, dal … al …» è ciò che ha visto la rete. Su un progetto con pochi
// apparati arrivava a pesare il 96% del file. Il fold tiene la storia più larga —
// primo avvistamento più antico, ultimo più recente, conteggio maggiore — perché
// è un dato che si ACCUMULA: una scansione sola non ricostruisce tre mesi di
// avvistamenti, ed è su quell'accumulo che `lib/temporal-confidence.js` misura
// quanto è «reale» un endpoint.
function _observationsOutOfDocument(id, state) {
  try {
    const folded = foldObservations(_history.readObservations(id), state && state.discoveryHistory);
    if (folded.observations.length) _history.saveObservations(id, folded);
  } catch (_) { /* best-effort, come sopra */ }
  stripObservations(state);
}

// ── E nemmeno il giornale delle modifiche ────────────────────────────
// ⚠️ Questo NON è una misura: è la storia del documento, «chi ha cambiato cosa».
// Esce per la ragione della timeline — è un giornale append-only che cresce da
// solo, e il codice lo trattava già da non-documento (fuori da undo e snapshot).
// La fusione è un'UNIONE senza duplicati: risalvare lo stesso stato due volte non
// deve raddoppiare il giornale, e nessuna voce deve andare persa.
function _auditOutOfDocument(id, state) {
  try {
    const folded = foldAudit(_history.readAudit(id), state && state.auditLog);
    if (folded.entries.length) _history.saveAudit(id, folded);
  } catch (_) { /* best-effort, come sopra */ }
  stripAudit(state);
}

// SEC-M1 (audit 2026-07-21): il progetto grezzo contiene i segreti SNMP
// (community v1/v2c + passphrase v3) in node.integration. Un lettore NON-admin
// (ruolo viewer) non deve riceverli. loadProject ritorna un parse FRESCO → si può
// azzerare in-place sulla risposta senza toccare il disco né altre richieste. Il
// viewer non salva (PUT/copy sono admin-only) → nessuna perdita nel round-trip.
// ⚠️ QUALI siano i segreti non si decide qui. Era un elenco di tre nomi, gemello di
// quello in `lib/project-format.js`, dentro un contenitore che `lib/project-schema.js`
// dichiarava `secret` per intero: due copie della stessa verita', e nessuna delle due
// derivata. Un quarto campo segreto sarebbe uscito in chiaro verso un lettore non-admin
// lasciando la suite VERDE, perche' anche le prove enumeravano quei tre nomi.
// Adesso i nomi stanno nello scope `integration` della classifica e questo file li
// chiede, con la stessa funzione che usa l'export portatile.
function _redactSnmpSecrets(project) {
  const nodes = project && project.state && project.state.nodes;
  if (!Array.isArray(nodes)) return project;
  for (const n of nodes) {
    if (!n) continue;
    redactSecretBag(n.integration);
    redactSecretBag(n.snmp);
    if (typeof n.mgmtUrl === 'string') n.mgmtUrl = stripRefCreds(n.mgmtUrl);   // «https://utente:password@host»: chi non e' amministratore riceve l'indirizzo senza
    // Le VM usano lo stesso contenitore dei device (`vm.integration`, più il
    // legacy `vm.snmp` dei progetti vecchi): stessi segreti, stessa redazione.
    if (Array.isArray(n.vms)) {
      for (const vm of n.vms) {
        if (!vm) continue;
        redactSecretBag(vm.integration);
        redactSecretBag(vm.snmp);
        if (typeof vm.mgmtUrl === 'string') vm.mgmtUrl = stripRefCreds(vm.mgmtUrl);
      }
    }
  }
  return project;
}

// 🔒 Il puntatore al backup (`node.backup.ref`) non deve MAI arrivare al disco con
// dentro una credenziale: da lì finisce nel DTO REST, nell'inventory Ansible e nel
// dossier PDF. Finora la barriera viveva solo nel client (lib/backup-ref.js sul
// campo che l'utente digita) — ma un PUT costruito a mano, o un progetto importato
// da JSON, la scavalcava. Qui NON si rifiuta il salvataggio: si toglie il segreto e
// si tiene il puntatore. Rifiutare farebbe perdere all'utente tutto il lavoro del
// progetto per un carattere in un campo, che è una punizione sproporzionata; il
// client, dove l'utente sta digitando, resta più severo e glielo dice.
function _sanitizeBackupRefs(state) {
  const nodes = state && state.nodes;
  if (!Array.isArray(nodes)) return 0;
  let stripped = 0;
  for (const n of nodes) {
    const ref = n && n.backup && n.backup.ref;
    if (!ref) continue;
    // Un puntatore che non e' una stringa non e' un puntatore: si svuota, non si lascia sul disco (e `stripRefCreds` non saprebbe leggerlo).
    if (typeof ref !== 'string') { n.backup.ref = ''; stripped++; continue; }
    const clean = stripRefCreds(ref);
    if (clean !== String(ref).trim()) { n.backup.ref = clean; stripped++; }
  }
  return stripped;
}

// 🔒 `node.ip` e `node.ip6` sono INDIRIZZI: da lì passano al pannello Management, all'URL
// «Apri», all'inventario Ansible e al DTO REST. Il client li valida mentre l'utente digita
// (e lo avvisa), ma un PUT costruito a mano, un progetto importato da JSON o un CSV/DCIM
// vecchio li scavalcava, e il progetto è un documento CONDIVISO: chi lo apre dopo (anche in
// sola lettura) esegue ciò che c'è scritto. Stessa filosofia di `_sanitizeBackupRefs`: il
// salvataggio NON si rifiuta — si perderebbe il lavoro dell'intero progetto per un campo —,
// si azzera il valore che non è un indirizzo (come fa il client svuotando il campo) e si
// scrive nel log quanti sono stati, perché il silenzio non sia l'unica traccia.
// La definizione di «indirizzo» è `addrFamily` (lib/cidr.js): non ce n'è una seconda.
function _sanitizeNodeAddrs(state) {
  const nodes = state && state.nodes;
  if (!Array.isArray(nodes)) return 0;
  let cleared = 0;
  for (const n of nodes) {
    if (!n || typeof n !== 'object') continue;
    for (const k of ['ip', 'ip6']) {
      const v = n[k];
      if (v == null || v === '') continue;
      if (typeof v === 'string' && addrFamily(v) != null) continue;
      n[k] = '';
      if (n[k + 'Manual']) n[k + 'Manual'] = false;   // un campo vuoto non e' «scelto a mano»
      cleared++;
    }
  }
  if (cleared) console.warn('[projects] ' + cleared + ' valore/i di ip/ip6 che non erano un indirizzo: azzerati');
  return cleared;
}

// ── Un id è un nome, non un pezzo di HTML ─────────────────────────────────────
// L'interfaccia interpola gli id come valori di attributo; uno stato con un id come
//   "><img src=x onerror=…>
// eseguirebbe codice nel browser di chiunque lo apra, viewer compresi. Il client, aprendo
// un progetto, ripara gli id strani (lib/id-safety.js); questo copre chi scrive senza
// passare dal client — un PUT fatto a mano, un progetto importato da JSON, uno snapshot.
// Stessa scelta di `_sanitizeNodeAddrs`: il salvataggio NON si rifiuta (si perderebbe il
// lavoro dell'intero progetto per un campo), si ripara e si scrive nel log quanti sono.
// ⚠️ La riparazione riscrive anche i riferimenti (rackId, estremi dei cavi…): un id
// rinominato e basta scollegherebbe il progetto. Gli id dei NODI non si toccano qui: il
// client li rinumera al caricamento, e le porte `<nodo>-<n>` li portano dentro il nome.
function _repairUnsafeIds(state) {
  const n = repairUnsafeIds(state);
  if (n) console.warn('[projects] ' + n + ' id che non erano un nome (virgolette, parentesi angolari…): rinominati, riferimenti riscritti');
  return n;
}

// ── Quanto e' stato corretto, detto a chi ha salvato ─────────────────────────
// Azzerare un IP o rinominare un id senza dirlo e' una modifica silenziosa del lavoro di
// qualcuno: il log del server la registra, ma chi ha premuto Salva non lo vede. Il numero viaggia
// in un'INTESTAZIONE (il corpo e' il DTO pubblico, v. ETag), e il client lo dice in un avviso.
function _noteSanitized(res, { ip = 0, id = 0 } = {}) {
  if (ip || id) res.set('X-InfraNet-Sanitized', `ip=${ip | 0};id=${id | 0}`);
}

// ── Chi ha in mano quale versione ────────────────────────────────────────────
// L'ETag viaggia nell'INTESTAZIONE, non nel corpo: il corpo di GET/POST/copia è il
// DTO del progetto, che esce anche dalla REST API v1 e dall'inventario Ansible, e
// un campo di trasporto lì dentro diventerebbe un campo del documento per chiunque
// legga di là. Chi non manda `If-Match` non se ne accorge e continua a funzionare
// come prima (l'import, gli script, i test): la guardia è per chi la chiede.
function _tag(res, id) {
  const t = projectEtag(id);
  if (t) res.set('ETag', t);
  return t;
}

// Lista (solo metadati, senza state)
router.get('/api/projects', (_, res) => {
  res.json(listProjects());
});

// Crea - project.create (di default solo l'amministratore; un tecnico che lo crea ne diventa assegnato)
router.post('/api/projects', auth.requireCap('project.create'), async (req, res) => {
  const name  = (req.body?.name || 'New Project').toString().trim() || 'New Project';
  // Stessa guardia del PUT. `null`/assente restano «nessuno stato» → {} (invariato);
  // una stringa o un array sarebbero finiti su disco come documento.
  if (req.body?.state != null && (typeof req.body.state !== 'object' || Array.isArray(req.body.state))) {
    return res.status(400).json({ error: 'state must be an object', code: 'bad-state' });
  }
  const state = req.body?.state ?? {};
  if (req.session?.user?.role !== 'admin') keepSecrets(null, state);   // chi non e' amministratore non porta credenziali dentro un progetto nuovo
  const fixedIds = _repairUnsafeIds(state);
  _sanitizeBackupRefs(state);
  const clearedIp = _sanitizeNodeAddrs(state);
  const now   = timestamp();
  // Qui si toglie e basta, senza far confluire niente: una presenza che arriva
  // insieme a un progetto NUOVO (import di un export altrui) è la misura di
  // un'altra rete. Adottarla come nostra sarebbe un'invenzione.
  stripPresence(state);
  stripObservations(state);
  stripDerivedVlan(state);
  stripAudit(state);              // il giornale di un altro impianto non è la nostra storia
  // ⚠️ Il numero lo decide una LETTURA della cartella, e il file compare solo dopo
  // la scrittura: con la scrittura asincrona due creazioni in volo leggerebbero la
  // stessa cartella e sceglierebbero lo stesso id — la seconda sovrascriverebbe la
  // prima, con 201 a tutt'e due. Sceglierlo e usarlo devono stare nello stesso turno.
  const id = await withProject(CHIAVE_NUOVO, async () => {
    const nuovo = nextId();
    await saveProject(nuovo, name, state, now, now);
    return nuovo;
  });
  auth.assignProject(req.session?.user, id);
  _tag(res, id);
  _noteSanitized(res, { ip: clearedIp, id: fixedIds });
  res.status(201).json(req.session?.user?.role === 'admin' ? loadProject(id) : _redactSnmpSecrets(loadProject(id)));
});

// ── Da dove arriva ciò che sto per servire ───────────────────────────────────
// Quando il file del progetto non si è potuto leggere, lo store ripiega
// sull'ultima copia valida — che è un contenuto PIÙ VECCHIO. Chi lo riceve deve
// saperlo prima di salvarci sopra, o la versione recuperata diventa il progetto
// e quella che c'era non la nomina più nessuno (v. `readProjectFile`).
//
// Viaggia in un'INTESTAZIONE, non nel corpo, per la stessa ragione dell'ETag: il
// corpo è il DTO letto anche dalla REST API v1 e dall'inventario Ansible, e un
// campo di trasporto lì dentro diventerebbe un campo del documento per chiunque
// legga di là. Chi non guarda l'intestazione continua a funzionare come prima.
function _tagRecupero(res, id, letto) {
  if (!letto || letto.source !== 'backup') return;
  res.set('X-InfraNet-Recovered', letto.reason || 'backup');
  console.warn(`  [PROJECTS] ${id}: servito dall'ultima copia valida (${letto.reason})`);
}

// Leggi
router.get('/api/projects/:id', (req, res) => {
  const id = +req.params.id;
  const letto = readProjectFile(id);
  const p = letto.project;
  if (!p) return res.status(404).json({ error: 'Project not found' });
  _tagRecupero(res, id, letto);
  // La PRESENZA vive fuori dal <id>.json (come lo storico) perché è una misura, non
  // una modifica: la Verifica la salva da sé, senza aspettare che qualcuno prema
  // Salva. Qui torna dentro allo stato, così chi riapre il progetto ritrova gli
  // apparati spenti ancora rossi. Vince la misura più fresca (lib/presence-store).
  try { mergePresence(p.state, _history.readPresence(id)); } catch (_) { /* mai bloccare l'apertura */ }
  try { mergeObservations(p.state, _history.readObservations(id)); } catch (_) { /* idem */ }
  // Il giornale delle modifiche (chi ha fatto cosa) e' parte della Storia: senza «Storia: vedere» non esce dentro il progetto.
  if (req.session?.user?.role === 'admin' || auth.canDo(req.session?.user, 'history.view', id)) {
    try { mergeAudit(p.state, _history.readAudit(id)); } catch (_) { /* idem */ }
  } else if (p.state) delete p.state.auditLog;
  if (req.session?.user?.role !== 'admin') _redactSnmpSecrets(p);   // SEC-M1
  if (req.session?.user?.role === 'technician') {
    // «Assegnato» e «puo' scrivere» sono due cose: un tecnico assegnato scrive se ha l'inventario O il salvataggio per intero (Impostazioni › Permessi).
    const assegnato = auth.editableProjects(req.session.user).includes(id);
    const u = req.session.user;
    res.set('X-InfraNet-Assigned', assegnato ? '1' : '0');
    res.set('X-InfraNet-Inventory-Edit', assegnato && (auth.canDo(u, 'project.inventory', id) || auth.canDo(u, 'project.save', id)) ? '1' : '0');
  }
  _tag(res, id);   // versione di ciò che il client sta per tenere in mano
  return res.json(p);
});

// Il tecnico può salvare esclusivamente l'inventario dei progetti assegnati.
router.patch('/api/projects/:id/inventory', async (req, res, next) => {
  const id = Number(req.params.id);
  const user = req.session?.user;
  try {
    await withProject(id, async () => {
      if (!auth.editableProjects(user).includes(id) || !auth.canDo(user, 'project.inventory', id))
        return res.status(403).json({ code: 'project-readonly', error: 'Modifica non autorizzata per questo progetto' });
      const p = loadProject(id);
      if (!p) return res.status(404).json({ error: 'Project not found' });
      const tag = projectEtag(id);
      if (!tag || req.get('If-Match') !== tag)
        return res.status(409).json({ error: 'Il progetto è cambiato. Riaprilo prima di salvare.' });
      const state = mergeInventory(p.state, req.body);
      _repairUnsafeIds(state);
      _sanitizeBackupRefs(state);
      _sanitizeNodeAddrs(state);
      stripDerivedVlan(state);
      const now = timestamp();
      await saveProject(id, p.name, state, p.created_at, now);
      _auditOutOfDocument(id, { auditLog: [{ user: user.username, action: 'inventory-save', ts: new Date().toISOString(), target: p.name }] });
      _tag(res, id);
      res.json({ id, name: p.name, updated_at: now });
    });
  } catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    next(e);
  }
});

// Aggiorna - project.save (di default solo l'amministratore). Un tecnico di fiducia salva per intero, ma le credenziali restano quelle del documento.
router.put('/api/projects/:id', auth.requireCap('project.save'), async (req, res) => {
  const id = +req.params.id;
  const p  = loadProject(id);
  if (!p) return res.status(404).json({ error: 'Project not found' });

  // ── La versione che il client crede di stare aggiornando ───────────────────
  // Chi manda `If-Match` chiede: «scrivi solo se nel frattempo non ha scritto
  // nessun altro». Se qualcuno ha scritto, qui si RIFIUTA con 409 invece di
  // sovrascrivere e rispondere 200 — che è ciò che faceva sparire il lavoro
  // dell'altra sessione senza che nessuna delle due vedesse un errore.
  // Chi NON manda l'intestazione ha il comportamento di prima, apposta: l'import
  // DCIM, gli script e i test non devono imparare un protocollo per continuare a
  // funzionare, e una guardia che rompe i suoi chiamanti non viene adottata.
  // `attuale === null` = il file non si è potuto interrogare: non è «non
  // combacia», è «non lo so», e su un dubbio nostro non si blocca un salvataggio.
  const atteso  = req.get('If-Match');

  // Il documento è un OGGETTO. Senza questo controllo un `state` null/stringa/
  // numero/array passava fino a saveProject: `Object.assign({}, null)` dà `{}`, il
  // progetto veniva riscritto VUOTO e la risposta era 200 — misurato su null, "x",
  // 42 e [] (smoke 07/09). Stessa forma della rotta sorella PUT /api/organization.
  if (req.body?.state !== undefined
      && (req.body.state === null || typeof req.body.state !== 'object' || Array.isArray(req.body.state))) {
    return res.status(400).json({ error: 'state must be an object', code: 'bad-state' });
  }
  const name  = req.body?.name  ? (req.body.name.toString().trim() || p.name) : p.name;
  const state = req.body?.state !== undefined ? req.body.state : p.state;
  // Un documento vecchio puo' avere il giornale ancora dentro: chi non lo vede non lo rimanda, quindi prima si sposta nel suo file.
  if (req.session?.user?.role !== 'admin') _auditOutOfDocument(id, { auditLog: p.state?.auditLog });
  if (req.session?.user?.role !== 'admin') keepSecrets(p.state, state);   // v. server/secret-keep.js: la pagina del tecnico non vede le credenziali e non le decide
  const fixedIds = _repairUnsafeIds(state);
  _sanitizeBackupRefs(state);
  const clearedIp = _sanitizeNodeAddrs(state);
  const now   = timestamp();
  _presenceOutOfDocument(id, state);
  _observationsOutOfDocument(id, state);
  _auditOutOfDocument(id, state);
  // La propagazione VLAN si ricalcola a ogni render: nel file non ci va. Senza
  // questa riga, aprire un progetto e guardarlo bastava a farlo crescere.
  stripDerivedVlan(state);
  // ⚠️⚠️ Il confronto di versione e la scrittura stanno nello STESSO turno, e non
  // e' pignoleria. Con l'I/O sincrona il gestore arrivava in fondo senza cedere il
  // controllo, quindi fra il «combacia?» e il rename non poteva infilarsi nessuno.
  // Appena la scrittura diventa asincrona quella garanzia sparisce da sola: due
  // richieste passerebbero tutt'e due il controllo sulla versione VECCHIA, e la
  // seconda riscriverebbe sopra la prima con un 200 a tutt'e due — cioe' il lavoro
  // di una sessione sparito senza che nessuna delle due veda un errore. E' il
  // difetto grave chiuso in 60969f3: rientrerebbe dalla finestra dell'asincrono.
  const esito = await withProject(id, async () => {
    const attuale = projectEtag(id);
    if (atteso && attuale && atteso !== attuale) return { stantio: attuale };
    await saveProject(id, name, state, p.created_at, now);
    return { scritto: true };
  });
  if (esito.stantio) {
    res.set('ETag', esito.stantio);
    return res.status(409).json({
      error: 'Project changed by another session',
      code: 'stale-project',
      updated_at: p.updated_at,
      etag: esito.stantio,
    });
  }
  // Solo metadati: NON ricarichiamo il progetto (eviterebbe di ri-encodare l'asset
  // bgImage in base64 ad ogni Salva). Save leggero = obiettivo dell'estrazione asset.
  // L'ETag NUOVO torna subito: senza, il client dovrebbe rileggere il progetto
  // intero per poter salvare una seconda volta, e il secondo Salva prenderebbe un
  // 409 contro sé stesso.
  _tag(res, id);
  _noteSanitized(res, { ip: clearedIp, id: fixedIds });
  res.json({ id, name, updated_at: now });
});

// Elimina - project.delete (di default solo l'amministratore)
// Nello STESSO turno di ogni scrittura del progetto (withProject): senza, un Salva a meta' scrittura (asincrona, poi rename)
// poteva ricreare `<id>.json` dopo l'unlink, e il progetto cancellato tornava come un fantasma.
router.delete('/api/projects/:id', auth.requireCap('project.delete'), async (req, res, next) => {
  const id   = +req.params.id;
  const file = path.join(PROJECTS_DIR, `${id}.json`);
  try {
    await withProject(id, async () => {
      if (!fs.existsSync(file)) return res.status(404).json({ error: 'Project not found' });
      auth.forgetProjectAccess(id);  // un futuro progetto con lo stesso numero parte senza deleghe
      fs.unlinkSync(file);
      try { fs.unlinkSync(file + '.bak'); } catch (_) { /* best-effort */ }
      removeBgAsset(id);                               // rimuovi l'asset bgImage (niente orfani)
      try { removeProjectHistory(HISTORY_DIR, id); }
      catch (e) { console.error(`[projects] impossibile rimuovere lo storico ${id}: ${e.message}`); }
      runProjectDeleteHooks(id);                       // hook moduli: ogni modulo pulisce i propri sidecar
      res.json({ ok: true, deleted_id: id });
    });
  } catch (e) { next(e); }
});

// Copia - project.copy (di default solo l'amministratore; la copia la fa il server, le credenziali non passano dalla pagina)
router.post('/api/projects/:id/copy', auth.requireCap('project.copy'), async (req, res) => {
  const id  = +req.params.id;
  const src = loadProject(id);
  if (!src) return res.status(404).json({ error: 'Project not found' });

  const name  = (req.body?.name || `${src.name} (Copia)`).toString().trim();
  const now   = timestamp();
  // La copia nasce senza presenza: il documento si duplica, la misura no — quei
  // rossi riguardano gli apparati dell'originale, non quelli della copia.
  stripPresence(src.state);
  stripObservations(src.state);
  stripDerivedVlan(src.state);
  stripAudit(src.state);          // la copia è un documento nuovo: la sua storia inizia ora
  // Stessa ragione della creazione: il numero nuovo e la scrittura, un turno solo.
  const newId = await withProject(CHIAVE_NUOVO, async () => {
    const nuovo = nextId();
    await saveProject(nuovo, name, src.state, now, now);
    return nuovo;
  });
  auth.assignProject(req.session?.user, newId);
  _tag(res, newId);
  res.status(201).json(req.session?.user?.role === 'admin' ? loadProject(newId) : _redactSnmpSecrets(loadProject(newId)));
});

module.exports = router;
// Esposto per i test (SEC-M1): redazione dei segreti SNMP per lettori non-admin.
module.exports._redactSnmpSecrets = _redactSnmpSecrets;
module.exports._sanitizeBackupRefs = _sanitizeBackupRefs;
module.exports._sanitizeNodeAddrs = _sanitizeNodeAddrs;
module.exports._repairUnsafeIds = _repairUnsafeIds;

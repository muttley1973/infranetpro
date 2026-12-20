// ============================================================
// CORE FRONTEND                       [modulo ESM, ex lib/app-core.js]
// API client, gestione progetti (CRUD + switch), modali, bootstrap _initApp.
// _modalOk/_modalCancel/API restano module-local. Stato app condiviso
// (currentProjectId, _history, _isDirty, state, ...) su window via win.*.
// ============================================================
import { win, expose, t } from './_bridge.js';
import { store, resetProjectRuntime } from './store.js';   // ritiro ponte fase 3: stato condiviso (ex win.*)
import { _invalidateIdx, logAudit, _clearDirty, markDirty, dirtyEpoch, _migrateState, resetHistory, _buildDefaultState, _buildEmptyState, bindEventsOnce, _loadDefaultLocal, _showToast } from './app.js';   // ritiro ponte: funzioni del nucleo (ex win.*)
import { renderAll } from './app-render-core.js';   // ritiro ponte fase 2: funzioni (ex win.*)
import { renderRackTabs, updateTransforms, _updateFloorToolbarVisibility, initPaletteUi, frameFloorOnOpen } from './app-search-zoom-rack.js';   // ritiro ponte: funzioni rack/zoom/search (ex win.*)
import { initRearLibrary } from './app-rear-library.js';
import { _restoreTopoSession } from './app-topology-discover.js';   // ritiro ponte: funzioni topo/discovery/vlan/snmp (ex win.*)
import { _startAutoMonitor } from './app-drift.js';   // monitoraggio automatico unificato: rearm dello scheduler al load progetto (ciclo benigno: solo a runtime)
import { settleEndpointCablesNow } from './app-autolink.js';   // un apparato a UNA porta ha UN cavo: i progetti che ne hanno due dedotti si sistemano all'apertura
import { canDo } from './app-viewer-lock.js';   // i permessi di chi e' dentro (Impostazioni › Permessi)
import { createSnapshot } from './app-snapshots.js';   // snapshot su Salva manuale (ciclo benigno: solo a runtime)
import { createSaveBrake } from '../lib/snapshot-retention.js';   // il freno delle fotografie, uno per progetto
import { registerClickActions, registerChangeActions } from './app-delegation.js';   // ASSE B: bottoni progetto (data-act) + selettore progetto (data-change)
import { loadDeviceTypes } from './app-device-types.js';   // boot catalogo device-type (import diretto: no win.*)

const API = '/api/projects';

// ⭐ La versione del progetto che questa scheda ha in mano, presa dall'ETag della
// risposta. La ripresentiamo a ogni Salva come `If-Match`: se sul server nel
// frattempo ha scritto qualcun altro, il salvataggio viene RIFIUTATO invece di
// sovrascrivere in silenzio. È metadato di trasporto, non documento: modulo-scoped,
// non nello store (e quindi non su window).
// ⚠️ Va aggiornata dopo OGNI risposta che tocca `<id>.json` — Salva, ma anche la
// RINOMINA, che riscrive il file. Dimenticarla lì produrrebbe un 409 contro sé
// stessi al primo Salva dopo un rinomina: la guardia accuserebbe l'unica sessione
// aperta, che è il modo classico di far disattivare una guardia.
let _projectEtag = null;
let _autosaveStaleDetto = false;   // il conflitto dell'autosave si dice UNA volta, finche' un salvataggio non riesce
// ⚠️ SOLO sulle risposte riuscite. Anche il 409 porta un ETag — quello di chi ha
// scritto per ultimo — e adottarlo qui farebbe passare il salvataggio successivo
// senza chiedere niente a nessuno: la guardia si disinnescherebbe da sé, al primo
// caso che deve fermare. Chi decide di sovrascrivere prende quel valore dal corpo
// della risposta, esplicitamente.
const _captureEtag = (res) => {
    if (!res.ok) return;
    const t = res.headers.get('ETag');
    if (t) _projectEtag = t;
};
const _ifMatch = () => (_projectEtag ? { 'If-Match': _projectEtag } : {});

// ⭐ Il progetto può arrivare dall'ULTIMA COPIA VALIDA, quando il suo file non si
// è potuto leggere: è un contenuto più vecchio, e chi lo ha in mano sta per
// salvarci sopra — da quel momento la copia recuperata È il progetto. Il server
// lo dice in un'intestazione (il corpo è il DTO pubblico, v. la rotta), e qui si
// dice all'utente. Si avvisa, non si blocca: fermare il salvataggio lo
// punirebbe per un guasto che non è suo, e non gli restituirebbe niente.
const _avvisaRecupero = (res) => {
    if (!res.ok) return;
    const motivo = res.headers.get('X-InfraNet-Recovered');
    if (!motivo) return;
    _showToast(t(motivo === 'missing' ? 'msg.ui.projectRecoveredMissing' : 'msg.ui.projectRecoveredUnreadable'),
        'warn');
};

// ⭐ Il server puo' CORREGGERE lo stato che riceve (un IP che non e' un indirizzo, un id che non e'
// un nome): lo fa per non perdere il salvataggio, ma una correzione silenziosa e' una modifica del
// lavoro di qualcuno che non l'ha vista. Il numero viaggia in un'intestazione (il corpo e' il DTO
// pubblico) e qui diventa un avviso. Non blocca niente: il salvataggio e' riuscito.
const _avvisaPulizia = (res) => {
    if (!res.ok) return;
    const h = res.headers.get('X-InfraNet-Sanitized');
    const m = h && /^ip=(\d+);id=(\d+)$/.exec(h);
    if (!m) return;
    const ip = +m[1], id = +m[2];
    if (!ip && !id) return;
    _showToast(t('msg.ui.projectSanitized', { ip, id }), 'warn');
};

// Le due cose da fare su una risposta che porta un progetto: prendere la
// versione, e dire se è stata recuperata.
const _onProjectGet = (res) => { _captureEtag(res); _avvisaRecupero(res); };

// «Il server non risponde» sta negli Avvisi della sotto-header, come ogni messaggio, e se ne va da solo quando il server torna
// (prima era una fascia in basso che restava fino al ricaricamento, che butta le modifiche).
let _ritorno = null, _avvisoServer = null;
function _serverGiu() {
    if (_ritorno) return;
    _avvisoServer = _showToast(t('conn.offline'), 'err');
    _ritorno = setInterval(async () => {
        try { await fetch('/api/auth/me'); } catch (_) { return; }   // qualunque risposta vuol dire che c'e'
        _serverSu();
    }, 5000);
}
function _serverSu() {
    if (_ritorno) { clearInterval(_ritorno); _ritorno = null; }
    const x = _avvisoServer && _avvisoServer.querySelector && _avvisoServer.querySelector('.toast-x');
    if (x) x.click();   // gia' tolto a mano: non c'e' niente da fare
    _avvisoServer = null;
}

// La sessione scaduta (8 ore, o server riavviato) si dice negli Avvisi, con cosa fare: la pagina NON va al login da sola, perche' si
// perderebbero le modifiche. Si toglie quando una richiesta torna a riuscire.
let _avvisoSessione = null;
function _sessioneScaduta() {
    if (!_avvisoSessione) _avvisoSessione = _showToast(t('msg.ui.sessionExpired'), 'err');
}
function _sessioneTornata() {
    const x = _avvisoSessione && _avvisoSessione.querySelector && _avvisoSessione.querySelector('.toast-x');
    if (x) x.click();
    _avvisoSessione = null;
}

async function apiFetch(path, opts={}) {
    // `onResponse` non è un'opzione di fetch: si sfila prima, o finirebbe
    // nell'init della richiesta. Serve a leggere le INTESTAZIONI (l'ETag del
    // progetto) senza sporcare il corpo delle risposte, che è il DTO letto anche
    // dalla REST API v1.
    const { onResponse, ...init } = opts;
    const method=(init.method||'GET').toUpperCase();
    if(store._currentUser?.role==='viewer' && method!=='GET'){
        throw new Error(t('pnl.seg.viewerNotAllowed'));
    }
    try {
        const res = await fetch(path, {
            headers:{'Content-Type':'application/json'},
            ...init
        });
        // Prima del controllo sull'esito: anche un 409 porta l'ETag di chi ha
        // scritto per ultimo, ed è l'informazione che serve a decidere.
        if (typeof onResponse === 'function') onResponse(res);
        if (_ritorno) _serverSu();
        if (res.status === 401 && !String(path).includes('/api/auth/')) _sessioneScaduta();
        else if (res.ok && _avvisoSessione) _sessioneTornata();
        if (!res.ok) {
            const err = await res.json().catch(()=>({error:'Server error'}));
            const e = new Error(err.error || `HTTP ${res.status}`);
            e.status = res.status;      // chi chiama può distinguere i casi (409 = versione superata)
            e.payload = err;
            throw e;
        }
        return res.status === 204 ? null : res.json();
    } catch(e) {
        if (e instanceof TypeError) _serverGiu();
        throw e;
    }
}

async function loadProjectList() {
    const list = await apiFetch(API);
    const sel = document.getElementById('project-select');
    sel.innerHTML = '';
    list.forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        if (p.id === store.currentProjectId) opt.selected = true;
        sel.appendChild(opt);
    });
    // La sotto-header legge il nome del progetto DA QUESTA tendina, e qui la
    // tendina e' appena cambiata. Senza questa riga il breadcrumb restava indietro
    // di un passo: `switchProject` fa loadProject (che ridisegna tutto) e SOLO DOPO
    // ripopola la <select>, quindi all'avvio a freddo la barra leggeva un elenco
    // ancora vuoto e scriveva «Nessun progetto» con un progetto aperto — fino al
    // primo click, che ridisegnando la correggeva da sola. Bare global con guardia:
    // stesso idioma del resto del modulo, nessun import nuovo (niente cicli).
    if (typeof renderSubbar === 'function') renderSubbar();
    return list;
}

async function loadProject(id) {
    let editable = false, assigned = false;
    const proj = await apiFetch(`${API}/${id}`, { onResponse: res => {
        _onProjectGet(res);
        editable = res.headers.get('X-InfraNet-Inventory-Edit') === '1';
        assigned = res.headers.get('X-InfraNet-Assigned') === '1';
    } });
    // Se la pagina mostrava il PASSATO, lo stato sta per essere sostituito: il passato si congeda (blocco, cartello, fantasmi) senza
    // rimettere lo stato vivo, che questo caricamento butta via. Il custode e' l'oggetto in `_timeTravel` (nessun import: niente cicli).
    if (store._timeTravel && typeof store._timeTravel.abandon === 'function') store._timeTravel.abandon();
    store.currentProjectId = proj.id;
    if (store._currentUser?.role === 'technician') {
        store._currentUser.editProjects = editable ? [proj.id] : [];
        store._assigned = assigned;   // assegnato (anche senza poter scrivere): serve a sapere cosa gli consente l'amministratore
    }
    store.state = _migrateState(proj.state);
    resetProjectRuntime();
    if(typeof _restoreTopoSession === 'function') _restoreTopoSession();
    store._prefixOpen.clear(); store._netsBad='';
    _invalidateIdx();
    resetHistory();
    _clearDirty();
    // Un apparato a UNA porta (telecamera, TV, stampante…) ha UN cavo, e lo dice la scheda sopra l'apparato: i progetti che il Sync ha lasciato con due
    // cavi DEDOTTI sulla stessa porta (uno spostamento, o due letture diverse) si sistemano qui, e si dice quanti (lib/endpoint-cable.js).
    const _doppi = settleEndpointCablesNow();
    if (_doppi.length) { markDirty(); _showToast(t('ep.cable.settled', { n: _doppi.length }), 'info'); }
    _startAutoMonitor();   // rearm del monitoraggio automatico sul progetto caricato (stop+start idempotente)
    renderRackTabs(); updateTransforms(); renderAll();
    requestAnimationFrame(frameFloorOnOpen);   // dopo il disegno: un progetto mai inquadrato si apre mostrando tutto
    document.title = `InfraNet Pro — ${proj.name}`;
    document.dispatchEvent(new CustomEvent('inp:project-loaded'));   // la Time Machine rilegge la storia del progetto appena aperto
}

// Applica uno stato RIPRISTINATO (snapshot) al progetto CORRENTE, in memoria —
// stessa meccanica di loadProject/undo, ma senza fetch e conservando ciò che NON
// vive nello snapshot: il bgImage corrente (l'immagine di sfondo ha il suo
// «Rimuovi mappa», come per undo) e l'auditLog append-only (la storia
// «chi/quando/cosa» sopravvive al ripristino). Il chiamante persiste con saveProject.
export function applyRestoredState(snapState){
    const bg    = store.state && store.state.bgImage;
    const audit = store.state && store.state.auditLog;
    store.state = _migrateState(snapState);
    resetProjectRuntime();
    store.state.bgImage  = bg;      // non è nello snapshot: tieni quello corrente
    store.state.auditLog = audit;   // journal append-only: non si ripristina
    if(typeof _restoreTopoSession === 'function') _restoreTopoSession();
    store._prefixOpen.clear(); store._netsBad='';
    _invalidateIdx();
    resetHistory();   // l'undo riparte dallo stato ripristinato
    _startAutoMonitor();
    renderRackTabs(); updateTransforms(); renderAll();
}

export async function switchProject(id) {
    const back = () => { document.getElementById('project-select').value = store.currentProjectId; };
    // Se il progetto non si legge (server spento, sessione scaduta) il selettore non resta su un nome che a schermo non c'e'.
    const open = async () => {
        try { await loadProject(id); await loadProjectList(); }
        catch (e) { back(); showOutcome(t('msg.ui.openFailed', { message: e instanceof TypeError ? t('msg.net.serverDown') : (e.status === 401 ? t('msg.net.sessionDown') : e.message) }), 'err'); }
    };
    if (store._isDirty) showConfirm(t('pnl.seg.unsavedChanges'), open, back);
    else await open();
}

// Un progetto che il tecnico ha appena creato o copiato e' suo (il server lo assegna): la pagina lo sa subito, senza riaprirlo.
function _noteMyProject(id) {
    const u = store._currentUser;
    if (u?.role !== 'technician') return;
    store._assignedAll = [...new Set([...(store._assignedAll || []), id])];
    store._assigned = true;
    u.editProjects = (canDo('project.inventory') || canDo('project.save')) ? [id] : [];
    document.dispatchEvent(new CustomEvent('inp:project-access-changed'));
}

async function newProject() {
    showPrompt(t('pnl.seg.newProjectName'), t('pnl.seg.newProjectDefault'), async name => {
        if (!name || !name.trim()) return;
        const defaultState = _buildEmptyState();
        const proj = await apiFetch(API, {
            method:'POST',
            body: JSON.stringify({name: name.trim(), state: defaultState}),
            onResponse: _captureEtag,
        });
        store.currentProjectId = proj.id;
        _noteMyProject(proj.id);
        store.state = _migrateState(proj.state);
        resetProjectRuntime();
        if(typeof _restoreTopoSession === 'function') _restoreTopoSession();
        store._prefixOpen.clear(); store._netsBad='';
        _invalidateIdx();
        resetHistory();
        _clearDirty();
        await loadProjectList();
        renderRackTabs(); updateTransforms(); renderAll();
        document.title = `InfraNet Pro — ${proj.name}`;
    });
}

async function renameProject() {
    const current = document.getElementById('project-select').selectedOptions[0]?.textContent || '';
    showPrompt(t('pnl.seg.newName'), current, async name => {
        if (!name || !name.trim()) return;
        // ⚠️ Anche la rinomina presenta la versione, e non per simmetria: senza
        // `If-Match` una rinomina RIUSCITA rinfrescherebbe la versione di una
        // sessione rimasta indietro, e il Salva successivo sovrascriverebbe il
        // lavoro altrui senza che nessuno chieda niente — la rinomina farebbe da
        // lavanderia alla guardia. E poiché adesso può fallire, il fallimento si
        // DICE: prima un errore qui non lo vedeva nessuno (la callback rifiutava
        // e basta), e una rinomina che non ha funzionato in silenzio è peggio di
        // una che non c'era.
        try {
            await apiFetch(`${API}/${store.currentProjectId}`, {
                method:'PUT',
                headers: { 'Content-Type':'application/json', ..._ifMatch() },
                body: JSON.stringify({name: name.trim()}),
                onResponse: _captureEtag,   // la rinomina riscrive il file: versione nuova
            });
        } catch (e) {
            showOutcome(t('msg.ui.saveFailed', { message: e.message }), 'err');
            return;
        }
        await loadProjectList();
        document.title = `InfraNet Pro — ${name.trim()}`;
        if(typeof logAudit === 'function') logAudit('project-rename', { target:name.trim(), summary:current?((typeof t==='function')?t('audit.wasNamed',{name:current}):`era «${current}»`):'' });
    });
}

async function duplicateProject() {
    const current = document.getElementById('project-select').selectedOptions[0]?.textContent || '';
    showPrompt(t('pnl.seg.copyName'), current + t('pnl.seg.copySuffix'), async name => {
        if (!name || !name.trim()) return;
        const proj = await apiFetch(`${API}/${store.currentProjectId}/copy`, {
            method:'POST',
            body: JSON.stringify({name: name.trim()}),
            onResponse: _captureEtag,   // da qui in poi la scheda lavora sulla COPIA
        });
        store.currentProjectId = proj.id;
        _noteMyProject(proj.id);
        store.state = _migrateState(proj.state);
        resetProjectRuntime();
        if(typeof _restoreTopoSession === 'function') _restoreTopoSession();
        _invalidateIdx();
        resetHistory();
        _clearDirty();
        await loadProjectList();
        renderRackTabs(); updateTransforms(); renderAll();
        document.title = `InfraNet Pro — ${proj.name}`;
    });
}

async function deleteProject() {
    const list = await apiFetch(API);
    if (list.length <= 1) { showAlert(t('msg.ui.cannotDeleteLastProject')); return; }
    const name = document.getElementById('project-select').selectedOptions[0]?.textContent || '';
    showConfirm(t('pnl.seg.deleteProjectConfirm',{name:name}), async () => {
        await apiFetch(`${API}/${store.currentProjectId}`, {method:'DELETE'});
        const remaining = await apiFetch(API);
        store.currentProjectId = remaining[0].id;
        await loadProject(store.currentProjectId);
        await loadProjectList();
    });
}

// opts.quiet: salvataggio SILENZIOSO (autosave) — nessuna animazione «Salvato»,
// nessun alert in caso di errore (il dirty resta e riproverà al prossimo markDirty).
export async function saveProject(opts = {}) {   // ASSE B: importata da app.js (scorciatoia Ctrl+S), non più su window
    if (!store.currentProjectId) return;
    if (store._snmpSyncing) return;
    // ⚠️ MAI scrivere il PASSATO sul progetto: mentre la pagina mostra una fotografia (Time Machine, src/app-time-travel.js)
    // `store.state` e' lo stato di ALLORA; salvarlo sostituirebbe il progetto vero con una versione vecchia, e l'ETag combacerebbe.
    // La guardia sta qui, in fondo a tutto, e non nei chiamanti: Ctrl+S, l'autosave gia' armato e qualunque funzione di domani
    // passano da questa riga.
    if (store._timeTravel) return;
    const technician = store._currentUser?.role === 'technician';
    // Un tecnico che ha il permesso di salvare per intero salva come l'amministratore (il server rimette a posto le credenziali che lui non vede):
    // senza, salva solo l'inventario.
    const inventoryOnly = technician && !canDo('project.save');
    const pid = store.currentProjectId;
    if (technician && !store._currentUser.editProjects?.includes(store.currentProjectId)) return;
    // ⭐ L'epoca si legge PRIMA di serializzare: da questa riga in poi ciò che
    // l'utente tocca non entra nel corpo che sta per partire, e quindi non è
    // coperto da questo salvataggio. La si ripresenta a `_clearDirty` alla
    // risposta, che spegnerà il segnale «da salvare» solo se non è cambiato
    // niente. Prima il segnale si spegneva sempre, e una modifica fatta durante
    // il salvataggio spariva mentre l'interfaccia diceva «salvato».
    const epoca = dirtyEpoch();
    try {
        const { racks, nodes, links, ports, idSeq, currentRack, lagGroups, lagModes } = store.state;
        const inventory = { racks, nodes, links, ports, idSeq, currentRack, lagGroups, lagModes };
        await apiFetch(`${API}/${pid}${inventoryOnly ? '/inventory' : ''}`, {
            method: inventoryOnly ? 'PATCH' : 'PUT',
            headers: { 'Content-Type':'application/json', ..._ifMatch() },
            body: JSON.stringify(inventoryOnly ? inventory : {state: store.state}),
            onResponse: (res) => { if (store.currentProjectId === pid) { _captureEtag(res); _avvisaPulizia(res); } },
        });
        if (store.currentProjectId !== pid) return;
        _clearDirty(epoca);
        _autosaveStaleDetto = false;
        // Snapshot completo su Salva MANUALE (non autosave, non ripristino), con throttle:
        // così una raffica di salvataggi non riempie lo storico (l'assottigliamento fa il resto).
        if (!inventoryOnly && !opts.quiet && !opts.noSnapshot && canDo('history.write')) _maybeSnapshotOnSave();
        if (opts.quiet) return;   // autosave: persiste e basta, niente feedback visivo
        const icon  = document.getElementById('save-icon');
        const label = document.getElementById('save-label');
        if (icon)  icon.className  = 'fas fa-check';
        if (label) label.textContent = (typeof t==='function') ? t('save.saved') : ' Salvato ';
        setTimeout(() => {
            if (icon)  icon.className  = 'fas fa-floppy-disk';
            if (label) label.textContent = (typeof t==='function') ? t('save.label') : ' Salva ';
        }, 1800);
    } catch(e) {
        // 409: sul server c'è una versione più recente della nostra. Non è un
        // errore di rete né un guasto — è un'altra persona che ha salvato.
        if (store.currentProjectId !== pid) return;
        if (technician && e.payload?.code === 'project-readonly') {
            store._currentUser.editProjects = [];
            document.dispatchEvent(new CustomEvent('inp:project-access-changed'));
            showAlert(t('um.projectReadOnly'));
            return;
        }
        if (!inventoryOnly && e && e.status === 409) { _progettoSuperato(e, opts); return; }
        // Autosave silenzioso: non rubare lo schermo con un alert; _isDirty resta
        // true (non abbiamo raggiunto _clearDirty) → il prossimo edit riprova.
        if (opts.quiet) { console.warn('[autosave] salvataggio fallito:', e && e.message); return; }
        showOutcome(t('msg.ui.saveFailed',{message: e instanceof TypeError ? t('msg.net.serverDown') : (e.status === 401 ? t('msg.net.sessionDown') : (e.status === 413 ? t('msg.ui.tooBig') : e.message))}), 'err');   // server giu': in parole, non «Failed to fetch»
    }
}

/**
 * Il documento sul server è cambiato dopo che l'abbiamo aperto.
 * Qui non si decide al posto di nessuno: sovrascrivere perderebbe il lavoro
 * dell'altra sessione, ricaricare perderebbe quello di questa. In entrambi i casi
 * il bottone resta acceso — non abbiamo salvato — finché l'utente non sceglie.
 */
function _progettoSuperato(err, opts) {
    const quando = (err.payload && err.payload.updated_at) || '';
    if (opts.quiet) {
        // Autosave: il bottone sta già dicendo che c'è da salvare, e un modale
        // comparso da solo mentre si lavora è il modo di far spegnere l'autosave.
        console.warn('[autosave] il progetto è cambiato in un\'altra sessione:', quando);
        if (!_autosaveStaleDetto) { _autosaveStaleDetto = true; _showToast(t('msg.ui.autosaveStale'), 'warn'); }   // resta negli Avvisi
        return;
    }
    showConfirm(t('msg.ui.projectChangedElsewhere', { when: quando }), () => {
        // «Salva lo stesso»: si riparte dalla versione che c'è ADESSO sul server,
        // presa dal corpo del 409. Così la forzatura è una decisione presa su un
        // numero letto un attimo fa, non un salvataggio cieco.
        const attuale = err.payload && err.payload.etag;
        if (attuale) _projectEtag = attuale;
        saveProject(opts);
    });
}

// Throttle degli snapshot su Salva: al massimo uno ogni 10 minuti PER PROGETTO (best-effort). Il numero e il conto stanno in
// lib/snapshot-retention.js (`createSaveBrake`), da cui si ricava anche il tetto delle fotografie.
// ⭐ Un Salva dentro la finestra non resta senza fotografia: ne nasce una ALLA FINE della finestra, se nel frattempo il documento non
// si e' sporcato di nuovo (uno stato non salvato non va fotografato come «salvato»). Prima l'ultimo stato salvato poteva non comparire
// mai nella storia, e la Time Machine avrebbe mostrato un'evoluzione che si ferma un po' prima di quella vera.
const _saveBrake = createSaveBrake();
const _trailingSnaps = new Map();   // progetto → la fotografia prenotata per la fine della sua finestra
function _maybeSnapshotOnSave(){
    const pid = store.currentProjectId;
    const wait = _saveBrake.wait(pid, Date.now());
    if(wait > 0){
        if(_trailingSnaps.has(pid)) return;
        _trailingSnaps.set(pid, setTimeout(() => {
            _trailingSnaps.delete(pid);
            if(store.currentProjectId !== pid || store._isDirty || store._timeTravel) return;   // un altro progetto, o c'e' gia' altro da salvare, o si guarda il passato
            _saveBrake.took(pid, Date.now());
            createSnapshot('', 'save');
        }, wait + 250));
        return;
    }
    _saveBrake.took(pid, Date.now());
    createSnapshot('', 'save');   // fire-and-forget: non blocca il salvataggio
}

async function _initApp() {
    bindEventsOnce();
    initPaletteUi();
    initRearLibrary();   // la scheda «Moduli» della libreria (console, USB, ventole, ingressi da trascinare sul retro)
    _updateFloorToolbarVisibility();
    try {
        let list = await apiFetch(API);
        if (list.length === 0) {
            const proj = await apiFetch(API, {
                method:'POST',
                body: JSON.stringify({name:'Demo', state: _buildDefaultState()})
            });
            list = [proj];
        }
        store.currentProjectId = list[0].id;
        if (typeof win.loadPanelSkinStore === 'function') await win.loadPanelSkinStore();
        await loadDeviceTypes();   // import diretto (no win.*): catalogo device-type
        await loadProject(store.currentProjectId);
        await loadProjectList();
    } catch(e) {
        console.warn('Server non disponibile:', e.message);
        // ⚠️ Lo stato che la pagina ora mostra e' il DEMO, non il progetto: se `currentProjectId` restasse quello vero (messo
        // sopra prima di `loadProject`), il primo salvataggio — senza `If-Match`, perche' non c'e' un ETag — sostituirebbe il
        // progetto reale con il Demo, senza conferma e senza conflitto. Offline = niente progetto, niente salvataggio.
        store.currentProjectId = null;
        _projectEtag = null;
        _loadDefaultLocal();
        renderRackTabs(); updateTransforms(); renderAll();
    }
}

let _modalOk=null, _modalCancel=null;

function _openModal(type, msg, defaultVal) {
    document.getElementById('modal-msg').textContent  = msg;
    const inp    = document.getElementById('modal-input');
    const cancel = document.getElementById('modal-cancel');
    inp.style.display    = type==='prompt'  ? 'block' : 'none';
    cancel.style.display = type!=='alert'   ? 'inline-flex' : 'none';
    if (type==='prompt') { inp.value = defaultVal||''; setTimeout(()=>{ inp.focus(); inp.select(); },60); }   // selezionato: scrivendo si sostituisce, non si accoda
    // Il fuoco entra nella finestra (Invio e Tab non devono agire sulla pagina sotto). Su una conferma va su «Annulla»: Invio non cancella niente da solo.
    else setTimeout(()=>document.getElementById(type==='alert'?'modal-ok':'modal-cancel').focus(),60);
    document.getElementById('modal-overlay').classList.add('open');
}

function modalResolve(ok) {
    const inp = document.getElementById('modal-input');
    document.getElementById('modal-overlay').classList.remove('open');
    const cb = ok ? _modalOk : _modalCancel;
    _modalOk=_modalCancel=null;
    if (cb) cb(ok && inp.style.display!=='none' ? inp.value : ok);
}

// L'ESITO di un'azione (riuscita, errore, «trovato questo») va negli Avvisi della sotto-header, come ogni messaggio. Con una finestra aperta
// sopra pero' l'avviso resterebbe coperto: li' si dice ancora con la finestra di dialogo. Le RIFIUTI con spiegazione restano `showAlert`.
export function showOutcome(msg, type = 'ok') {
    const coperto = Array.from(document.querySelectorAll('.tool-modal-overlay') || [])
        .some(el => (typeof getComputedStyle === 'function' ? getComputedStyle(el).display : el.style.display || 'none') !== 'none');
    if (coperto) showAlert(msg); else _showToast(msg, type);
}
export function showAlert(msg,   cb)              { _modalOk=cb||null; _modalCancel=null; _openModal('alert',   msg); }
export function showConfirm(msg, onOk, onCancel)  { _modalOk=onOk||null; _modalCancel=onCancel||null; _openModal('confirm', msg); }
export function showPrompt(msg,  def, onOk, onC)  { _modalOk=onOk||null; _modalCancel=onC||null;      _openModal('prompt',  msg, def); }

expose({
    apiFetch, loadProjectList, loadProject, _initApp, modalResolve,
    showAlert, showConfirm, showPrompt, showOutcome,
});

// ── ASSE B (ritiro onclick inline): superficie BOTTONI PROGETTO della toolbar ──
// newProject/renameProject/duplicateProject/deleteProject/saveProject non sono più
// su window: i bottoni della toolbar le chiamano via `data-act` (event delegation).
// saveProject è anche importata da app.js per la scorciatoia Ctrl+S.
registerClickActions({
    // Coda ASSE B (netmapper.html static): modale generico prompt/confirm (#modal-box).
    'modal-resolve':     (el) => modalResolve(el.dataset.val === '1'),
    'project-new':       () => newProject(),
    'project-rename':    () => renameProject(),
    'project-duplicate': () => duplicateProject(),
    'project-delete':    () => deleteProject(),
    'project-save':      () => saveProject(),
});

// ASSE B — selettore progetto: onchange inline -> data-change (event delegation).
// switchProject esce da expose(): l'elemento porta data-change, la fn legge el.value.
registerChangeActions({
    'project-select': (el) => switchProject(parseInt(el.value)),
});

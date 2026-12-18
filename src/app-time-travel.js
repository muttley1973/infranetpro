// ============================================================
// TIME TRAVEL — la pagina mostra il PASSATO (una fotografia del progetto), in sola lettura
// ------------------------------------------------------------
// La Time Machine (src/app-time-machine.js) sceglie un punto della storia; qui si fa il viaggio:
//   · lo stato VIVO (con le modifiche non salvate) resta intatto in `_tt.live`; in pagina entra la fotografia (migrata come un
//     progetto appena aperto) e `store._timeTravel` dice a tutti «si sta guardando il passato»;
//   · la pagina diventa di SOLA LETTURA con la stessa regola del visualizzatore (lib/viewer-lock.js + `enterPastLock`), piu' qualche
//     comando in meno (topologia, assistente, punti di ripristino dalla Storia): il passato non si modifica e non si salva;
//   · una STRISCIA sotto la barra Time Machine (nella colonna della mappa) dice DOVE si e' (quando, cosa e' cambiato da allora, «Torna ad adesso»,
//     «Ripristina»): fuori dalla planimetria, dove il filtro VLAN e le altre cose che galleggiano non la coprono; sulla planimetria
//     ciò che e' stato AGGIUNTO dopo compare come un fantasma verde tratteggiato, ciò che e' stato TOLTO dopo ha un anello rosso.
//
// ⚠️ SICUREZZA, in ordine di gravita':
//   1. MAI scrivere il passato sul progetto. `saveProject` ha la sua guardia in fondo (src/app-core.js: `if (store._timeTravel) return`):
//      Ctrl+S, l'autosave gia' armato e qualunque funzione di domani passano da li. L'ETag combacerebbe: senza guardia il server
//      accetterebbe una versione vecchia sopra quella vera.
//   2. Il monitoraggio non gira (`isBlocked` dello scheduler) e un Sync/Verifica in corso impedisce di entrare: misure di ADESSO non
//      devono finire su nodi di ALLORA.
//   3. Annulla/Ripeti/Canc/trascinamenti/libreria: `isReadOnly()` (src/app-viewer-lock.js) li ferma dove partono; `markDirty` tace.
//   4. Caricare un altro progetto congeda il passato (`abandon`, chiamato da `loadProject`); ripristinare una fotografia dal cartello
//      rimette PRIMA lo stato vivo, cosi' il punto di sicurezza fotografa com'e' adesso e non la fotografia che si stava guardando.
//
// Cio' che NON vive nella fotografia si porta dallo stato vivo: lo sfondo della planimetria (`bgImage`, asset a parte) e il giornale
// delle modifiche (`auditLog`, append-only). La vista (pan/zoom, rack corrente) si porta avanti e indietro: guardare il passato
// nello STESSO punto dove si guardava l'adesso e' il modo di vedere cosa e' cambiato.
// ============================================================
import { canDo } from './app-viewer-lock.js';   // i permessi di chi e' dentro (Impostazioni › Permessi)
import { store, resetProjectRuntime } from './store.js';
import { t, getLang } from './_bridge.js';
import { escapeHTML } from './app-util.js';
import { _migrateState, _invalidateIdx, _showToast } from './app.js';
import { renderAll } from './app-render-core.js';
import { renderRackTabs, updateTransforms } from './app-search-zoom-rack.js';
import { enterPastLock, leavePastLock } from './app-viewer-lock.js';
import { isDirty, _scheduleAutosave } from './app-history.js';
import { restoreSnapshot } from './app-snapshots.js';
import { TYPES } from './app-types.js';
import { _restoreTopoSession, _refreshTopoBtnState } from './app-topology-discover.js';
import { _applyViewMode } from './app-popup.js';
import { tmParseAt, tmDiffKeys, tmChangeMarks } from '../lib/time-machine.js';
import { classifyField } from '../lib/project-schema.js';
import { fieldOrigin } from '../lib/field-provenance.js';
import { toggleChangesTab, showChangesTab, resetChanges, isChangesOpen, keepChangesTab, readLearnedPref } from './app-time-changes.js';

let _tt = null;        // il viaggio in corso, o null (e' lo stesso oggetto di store._timeTravel)
let _tok = 0;          // ogni richiesta di viaggio ne invalida la precedente: vince l'ultimo clic
let _banner = null;
const KEY_ONLY = 'inp-tt-only';
function _leggiOnly() { try { return localStorage.getItem(KEY_ONLY) === '1'; } catch (_) { return false; } }
function _scriviOnly(v) { try { localStorage.setItem(KEY_ONLY, v ? '1' : '0'); } catch (_) { /* il browser non ricorda: vale fino alla chiusura della scheda */ } }
/** «Solo i cambiamenti»: accende o spegne l'evidenziazione (cio' che e' cambiato risalta, il resto si attenua) e ridisegna. */
function _toggleOnly() {
    if (!_tt) return;
    _tt.only = !_tt.only;
    _scriviOnly(_tt.only);
    document.body.classList.toggle('tt-only', _tt.only);
    keepChangesTab(() => renderAll());                                     // con la scheda «Cambiamenti» in vista, il ridisegno non ne butta fuori
    _drawBanner();
}

// Il runtime di progetto che `resetProjectRuntime` azzera (selezione, cache della topologia, rapporto di Verifica…): si custodisce e si
// rimette alla fine. Si confronta lo store prima e dopo il reset, cosi' l'elenco non si duplica qui (e un campo nuovo di domani entra da solo).
// `_viewMode` resta fuori: la vista scelta DURANTE il viaggio (Panoramica, per dire) non va cancellata dal ritorno.
const _NON_RIMETTERE = new Set(['_viewMode', '_timeTravel']);
function _custodisciRuntime() {
    const prima = {};
    Object.keys(store).forEach((k) => { prima[k] = store[k]; });
    resetProjectRuntime();
    const salvati = {};
    Object.keys(store).forEach((k) => { if (prima[k] !== store[k] && !_NON_RIMETTERE.has(k)) salvati[k] = prima[k]; });
    return salvati;
}

const _linkKey = (l) => (l && (l.id || [l.src, l.dst].sort().join('|'))) || null;
const _quando = (ms, opt) => { try { return new Date(ms).toLocaleString(getLang(), opt || { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (_) { return String(ms); } };

/** Il viaggio in corso (sola lettura per chi chiede), o null. */
export function currentTimeTravel() { return _tt; }

// ── il cartello ──────────────────────────────────────────────────────────────────────────────────────────────────────────
function _plural(n, k) { return t('tm.' + k + (n === 1 ? '1' : 'N'), { n }); }
// I nomi dei nodi (al massimo tre, poi «…») stanno accanto al numero: i nodi nel rack non si disegnano come fantasmi, e dire QUALI sono
// e' l'unico modo di vederli. I cavi hanno solo un numero (il loro nome e' un identificatore, non una parola).
function _names(list) {
    const nomi = list.map((n) => String((n && (n.name || n.id)) || '')).filter(Boolean);
    return nomi.length ? ' (' + nomi.slice(0, 3).join(', ') + (nomi.length > 3 ? ', …' : '') + ')' : '';
}
function _sinceText(d) {
    const parts = [];
    if (d.nodesAdded) parts.push(_plural(d.nodesAdded, 'nodesAdded') + _names(_tt.nodes.added));
    if (d.nodesRemoved) parts.push(_plural(d.nodesRemoved, 'nodesRemoved') + _names(_tt.nodes.removed));
    if (d.cablesAdded) parts.push(_plural(d.cablesAdded, 'cablesAdded'));
    if (d.cablesRemoved) parts.push(_plural(d.cablesRemoved, 'cablesRemoved'));
    if (d.nodesMod) parts.push(_plural(d.nodesMod, 'nodesMod'));
    if (d.cablesMod) parts.push(_plural(d.cablesMod, 'cablesMod'));
    if (d.other) parts.push(_plural(d.other, 'otherMod'));
    if (d.nodesLearned) parts.push(_plural(d.nodesLearned, 'nodesLearned'));     // sempre detto, mai nascosto in silenzio: sono fuori dall'evidenziazione, non dal conto
    return parts.length ? t('tm.since', { list: parts.join(' · ') }) : t('tm.sinceNone');
}
// Quante voci ha l'elenco dei cambiamenti: tutto cio' che e' stato aggiunto, tolto o modificato (i device solo «completati dal Sync» no: sono fuori).
function _changeCount(d) { return (d.nodesAdded || 0) + (d.nodesRemoved || 0) + (d.nodesMod || 0) + (d.cablesAdded || 0) + (d.cablesRemoved || 0) + (d.cablesMod || 0) + (d.other || 0); }
// La striscia sta in FONDO alla pagina, sotto la barra Time Machine (che e' dopo #workspace): FUORI dalla planimetria. Cosi' non puo'
// finire sotto un'altra cosa che galleggia sulla pianta — il filtro VLAN, in alto a destra, copriva proprio «Torna ad adesso».
function _drawBanner() {
    const bar = document.getElementById('time-machine');
    if (!bar || !_tt) return;
    if (!_banner) {
        _banner = document.createElement('div');
        _banner.id = 'tt-banner';
        _banner.className = 'tt-banner';
        _banner.setAttribute('role', 'status');
        _banner.addEventListener('click', (ev) => {
            const b = ev.target.closest && ev.target.closest('[data-tt]');
            if (!b) return;
            if (b.dataset.tt === 'back') exitTimeTravel();
            else if (b.dataset.tt === 'only') _toggleOnly();
            else if (b.dataset.tt === 'list') toggleChangesTab();          // il tasto si accende da solo: switchRightTab avvisa (inp:right-tab)
            else if (b.dataset.tt === 'restore') _restore();
        });
        bar.after(_banner);
    }
    const d = _tt.diff;
    _banner.innerHTML =
        '<i class="fas fa-lock tt-lock" aria-hidden="true"></i>' +
        // Il titolo; la LEGENDA dei colori sta nella sotto-header, accanto al segno «Passato» (src/app-subbar.js). A destra i pulsanti: Elenco (apre la scheda Cambiamenti), Solo cambiamenti, Ripristina, Torna al live.
        '<div class="tt-text"><div class="tt-head"><span class="tt-title" title="' + escapeHTML(t('tm.pastTitle', { when: _tt.whenMid })) + '">' + escapeHTML(t('tm.pastTitle', { when: _tt.whenMid })) + '</span>' +
        '</div></div>' +
        '<div class="tt-actions">' +
        '<button type="button" class="toolbar-btn' + (isChangesOpen() ? ' on' : '') + '" data-tt="list" id="tt-list" aria-pressed="' + (isChangesOpen() ? 'true' : 'false') + '" aria-label="' + escapeHTML(t('tm.list')) + '" title="' + escapeHTML(_sinceText(d) + '\n' + t('tm.listTip')) + '"><i class="fas fa-list-ul" aria-hidden="true"></i><span class="tt-lbl"> ' + escapeHTML(t('tm.list')) + '</span> <span class="tm-count">' + _changeCount(d) + '</span></button>' +
        '<button type="button" class="toolbar-btn' + (_tt.only ? ' on' : '') + '" data-tt="only" id="tt-only" aria-label="' + escapeHTML(t('tm.only')) + '" aria-pressed="' + (_tt.only ? 'true' : 'false') + '" title="' + escapeHTML(t('tm.onlyTip')) + '"><i class="fas fa-highlighter" aria-hidden="true"></i><span class="tt-lbl"> ' + escapeHTML(t('tm.only')) + '</span></button>' +
        '<button type="button" class="toolbar-btn" data-tt="restore" id="tt-restore" title="' + escapeHTML(t('tm.restore')) + '" aria-label="' + escapeHTML(t('tm.restore')) + '"><i class="fas fa-rotate-left" aria-hidden="true"></i><span class="tt-lbl"> ' + escapeHTML(t('tm.restoreShort')) + '</span></button>' +
        '<button type="button" class="toolbar-btn primary" data-tt="back" id="tt-back"><i class="fas fa-forward-step" aria-hidden="true"></i> ' + escapeHTML(t('tm.back')) + '</button>' + '</div>';
}
function _removeBanner() { if (_banner) { _banner.remove(); _banner = null; } }

// ── i fantasmi sulla planimetria ─────────────────────────────────────────────────────────────────────────────────────────
// Nello strato del canvas (che si sposta e si ingrandisce con la pianta): un riquadro tratteggiato verde dove stava per comparire un
// nodo aggiunto DOPO, un anello rosso attorno a uno che poi e' stato tolto. Solo gli elementi da pavimento con una posizione: i cavi e
// i nodi nel rack si contano nel cartello, non si disegnano.
function _drawGhosts() {
    const canvas = document.getElementById('floor-canvas');
    if (!canvas || !_tt) return;
    let layer = document.getElementById('tt-ghosts');
    if (!layer) { layer = document.createElement('div'); layer.id = 'tt-ghosts'; layer.className = 'tt-ghosts'; layer.setAttribute('aria-hidden', 'true'); canvas.appendChild(layer); }
    const floor = (n) => { const d = TYPES && TYPES[n.type]; return !!(d && d.isFloor && !d.isStructural && Number.isFinite(n.x) && Number.isFinite(n.y)); };
    const box = (n, cls, label) => '<div class="tt-ghost ' + cls + '" style="left:' + (n.x - 4) + 'px;top:' + (n.y - 4) + 'px"><span>' + escapeHTML(label + ' · ' + (n.name || '')) + '</span></div>';
    layer.innerHTML =
        _tt.nodes.added.filter(floor).map((n) => box(n, 'added', t('tm.legendAdded'))).join('') +
        _tt.nodes.removed.filter(floor).map((n) => box(n, 'removed', t('tm.legendRemoved'))).join('');
}
function _removeGhosts() { const l = document.getElementById('tt-ghosts'); if (l) l.remove(); }

// ── entrare / scorrere ───────────────────────────────────────────────────────────────────────────────────────────────────
/** Mostra la fotografia `meta` ({ id, at, by, label, reason }). Ritorna true se la pagina ora mostra quel passato. */
export async function enterTimeTravel(meta) {
    if (!meta || !meta.id) return false;
    const pid = store.currentProjectId;
    if (!pid || !canDo('history.view')) return false;
    if (store._snmpSyncing || store._driftRunning) { _showToast(t('tm.busy'), 'warn'); return false; }
    const mio = ++_tok;
    let grezzo;
    try {
        const r = await fetch('/api/projects/' + pid + '/history/snapshots/' + encodeURIComponent(meta.id));
        const d = r.ok ? await r.json() : null;
        grezzo = d && d.state && typeof d.state === 'object' ? d.state : null;
    } catch (_) { grezzo = null; }
    if (mio !== _tok || store.currentProjectId !== pid) return false;    // un altro clic, o un altro progetto: questo viaggio e' superato
    if (!grezzo) { _showToast(t('tm.loadFail'), 'err'); return false; }
    // Ricontrollo DOPO l'attesa: nel frattempo puo' essere partito un giro di Sync/Verifica.
    if (store._snmpSyncing || store._driftRunning) { _showToast(t('tm.busy'), 'warn'); return false; }

    const vivo = _tt ? _tt.live : store.state;
    const mostrato = store.state;                                          // quello che si vede ora (il vivo, o un passato precedente)
    // La fotografia passa dalla STESSA migrazione del caricamento: un id fuori forma (un import da NetBox salvato prima di riaprire
    // il progetto) viene rinumerato come lo e' stato quello del progetto di adesso, e il confronto (per id) li accoppia. Che un
    // numero non venga ridato a un apparato diverso lo garantisce il contatore `idSeq` (lib/node-ids.js).
    const st = _migrateState(grezzo, { historic: true });   // una fotografia: niente lease vivi sovrascritti, niente avvisi di caricamento
    st.bgImage = vivo.bgImage;                                             // l'asset di sfondo non e' nella fotografia
    st.auditLog = vivo.auditLog;                                           // il giornale e' append-only: si legge intero
    if (mostrato.floorView) st.floorView = mostrato.floorView;             // si guarda nello stesso punto
    if (mostrato.rackView) st.rackView = mostrato.rackView;
    if (mostrato.currentRack && (st.racks || []).some((r) => r && r.id === mostrato.currentRack)) st.currentRack = mostrato.currentRack;

    const prima = !_tt;
    const saved = prima ? _custodisciRuntime() : (resetProjectRuntime(), _tt.saved);
    const nodi = tmDiffKeys(st.nodes, vivo.nodes, (n) => n && n.id);
    const cavi = tmDiffKeys(st.links, vivo.links, _linkKey);
    const ms = tmParseAt(meta.at);
    const marks = tmChangeMarks(st, vivo, classifyField, { origin: fieldOrigin });
    marks.showLearned = readLearnedPref();                                 // «mostra anche i campi completati dal Sync» (si ricorda nel browser)
    _tt = {
        live: vivo, saved,
        snapId: String(meta.id), at: meta.at, by: meta.by || '', reason: meta.reason || '', label: meta.label || '',
        whenText: _quando(ms),
        whenShort: _quando(ms, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }),
        whenMid: _quando(ms, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
        nodes: { added: nodi.added, removed: nodi.removed },                // «added» = ci sono adesso e allora no
        links: { added: cavi.added, removed: cavi.removed },
        diff: { nodesAdded: nodi.added.length, nodesRemoved: nodi.removed.length, cablesAdded: cavi.added.length, cablesRemoved: cavi.removed.length, nodesMod: marks.counts.nodesMod, cablesMod: marks.counts.linksMod, nodesLearned: marks.counts.nodesLearned, other: marks.counts.other },
        marks,                                                             // cosa e' tolto / modificato dopo (per «solo i cambiamenti»)
        only: _leggiOnly(),                                                // l'opzione «solo i cambiamenti» (si ricorda nel browser)
        abandon: () => _abbandona(),
        exit: () => exitTimeTravel(),                                      // anche dal segno nella sotto-header, se il cartello non si vede (Panoramica)
    };
    store._timeTravel = _tt;
    if (prima) enterPastLock();
    store.state = st;
    _restoreTopoSession();                                                 // i vicini salvati NELLA fotografia (`topoCache`): la topologia di allora
    _applyViewMode();
    _invalidateIdx();
    document.body.classList.toggle('tt-only', !!_tt.only);
    renderRackTabs(); updateTransforms(); renderAll();
    _drawBanner(); _drawGhosts();
    showChangesTab(_tt);                                                   // la scheda «Cambiamenti» compare (col numero delle voci); aperta, segue il nuovo punto nel tempo
    document.dispatchEvent(new CustomEvent('inp:timetravel'));
    return true;
}

// ── uscire ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
function _ripulisci() {
    _tok++;
    store._timeTravel = null;
    document.body.classList.remove('tt-only');
    resetChanges();
    leavePastLock();
    _removeBanner();
    _removeGhosts();
}
/** Torna all'adesso: rimette in pagina lo stato vivo (con le sue modifiche non salvate) e il suo runtime. */
export function exitTimeTravel() {
    if (!_tt) return false;
    const tt = _tt, passato = store.state;
    _tt = null;
    const vivo = tt.live;
    if (passato && passato !== vivo) {
        if (passato.floorView) vivo.floorView = passato.floorView;         // la vista scelta nel passato si porta all'adesso
        if (passato.rackView) vivo.rackView = passato.rackView;
        if (passato.currentRack && (vivo.racks || []).some((r) => r && r.id === passato.currentRack)) vivo.currentRack = passato.currentRack;
    }
    _ripulisci();
    store.state = vivo;
    // Prima si azzera il runtime (cio' che si e' acceso NEL passato — la topologia, un filtro VLAN — non resta), poi si rimette quello vivo.
    resetProjectRuntime();
    Object.keys(tt.saved).forEach((k) => { store[k] = tt.saved[k]; });
    // La vista segue la topologia viva: `_viewMode` non e' tra le cose custodite (una Panoramica scelta nel viaggio resta).
    store._viewMode = (store._viewMode === 'overview') ? 'overview' : (store._topoVisible ? 'topology' : 'map');
    _applyViewMode(); _refreshTopoBtnState();
    _invalidateIdx();
    renderRackTabs(); updateTransforms(); renderAll();
    if (isDirty()) _scheduleAutosave();                                    // un salvataggio armato prima del viaggio e' stato fermato: si riarma
    document.dispatchEvent(new CustomEvent('inp:timetravel'));
    return true;
}
// Un altro progetto sta per sostituire lo stato (loadProject): il passato si congeda senza rimettere niente.
function _abbandona() {
    if (!_tt) return;
    _tt = null;
    _ripulisci();
    document.dispatchEvent(new CustomEvent('inp:timetravel'));
}

// Ripristinare dal cartello: lo stato vivo torna in pagina DOPO la conferma e PRIMA del punto di sicurezza (v. restoreSnapshot).
function _restore() {
    const tt = _tt;
    if (!tt) return;
    restoreSnapshot(tt.snapId, { at: tt.whenText }, () => { /* la finestra Storia non e' aperta: niente da rinfrescare */ }, { onConfirmed: () => { exitTimeTravel(); } });
}

// Esc dal cartello o dall'asse: si esce dal passato. Non ruba Esc ai modali e ai gesti della pagina.
document.addEventListener('keydown', (ev) => {
    if (ev.key !== 'Escape' || !_tt) return;
    const el = ev.target;
    if (el && el.closest && (el.closest('#time-machine') || el.closest('#tt-banner') || el.closest('#tm-div'))) { ev.preventDefault(); exitTimeTravel(); }
});

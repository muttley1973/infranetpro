// ============================================================
// ETICHETTE SUI DISPOSITIVI — la posizione scritta nel campo che ogni apparato già ha (`sysLocation`)           [modulo ESM]
// ============================================================
// L'etichetta ha nomi FISSI, quelli che InfraNet già conosce: `s=Server Room; r=Main Rack; u=26 | testo libero`
// (lib/declarations.js: il perché e le misure del lab). InfraNet legge quello che l'apparato dice e lo mostra a pezzi nella scheda; non lo
// scrive mai sull'apparato: prepara il testo (righe CLI, bozza Ansible, CSV) che lancia una persona.
//
// Due momenti. UNA VOLTA «Etichetta gli apparati» (nello spazio che si apre cliccando la riga «Posizione» della Dashboard, senza finestre): come si scrive, cosa scrivo, e i costruttori
// per cui InfraNet non sa la riga. OGNI GIORNO niente finestra: si sposta l'apparato, si scrive il posto nuovo sull'apparato, il Sync lo legge, e la
// riga «Posizione» della Dashboard dice «dice un altro posto» con «Applica» (il progetto prende quello che dice l'apparato) e «Ignora».
//
// Manual-first / no-invenzioni: la stanza si deduce dal rettangolo «Stanza» che contiene il rack e, se non c'è, non si scrive.
import { t, getLang } from './_bridge.js';
import { groupByVendor } from '../lib/node-label.js';   // lo stesso costruttore scritto in modi diversi = un gruppo
import { csvSafe } from '../lib/csv-safe.js';   // una cella che il foglio di calcolo non esegue
import { store } from './store.js';
import { escapeHTML, uid, postJsonWithDeadline } from './app-util.js';
import { registerChangeActions, registerClickActions, registerInputActions, registerToggleActions } from './app-delegation.js';
import { markDirty, pushHistory, _showToast, _invalidateIdx } from './app.js';
import { renderProps } from './app-properties.js';
import { renderAll } from './app-render-core.js';
import { TYPES } from './app-types.js';
import { isAdminAccount, isReadOnly, isTimeTravel } from './app-viewer-lock.js';
import {
    PLACEHOLDER, formatDeclaration, MAX_FAMILIES, sanitizeDeclarations, declaredKeys, declaredRoles, allFamilies, declaredFamilies, familyIssues, sanitizeFamilies, parseDeclaration, noLabelIds, ignoredPlaces,
} from '../lib/declarations.js';
import { placementProposals, placementPatch, DEFAULT_NEW_RACK_U } from '../lib/declaration-proposals.js';
import { writebackPlan, ansiblePlaybook, cliSession, deviceFamily, roomOfRack } from '../lib/declaration-writeback.js';
import { vendorIdentity, hasIdentity, identityText, draftFamily } from '../lib/vendor-line.js';   // «chiedi all'assistente»: cosa esce e che forma ha la bozza
import { alignmentRows } from '../lib/declaration-alignment.js';

const _decl = () => sanitizeDeclarations(store.state && store.state.declarations);

// Scrive in `state.declarations` (un passo di Annulla, nessuno se non cambia niente). `mutate` riceve una copia di quello che c'e' e la restituisce
// cambiata; la pulizia toglie quello che non vale, e se non resta niente sparisce `declarations` dal progetto.
function _commit(mutate) {
    const next = mutate(Object.assign({}, _decl() || {}));
    const out = sanitizeDeclarations(next);
    if (JSON.stringify(out) === JSON.stringify(_decl())) return false;
    pushHistory();
    if (out) store.state.declarations = out; else delete store.state.declarations;
    markDirty();
    return true;
}

// Le famiglie dichiarate (le righe per altri costruttori). Si salva anche una famiglia a meta': la persona la sta scrivendo; il motore usa solo le complete.
const _fams = () => declaredFamilies(store.state.declarations);
function _setFamilies(list) {
    if (!_canFormat()) return false;
    return _commit((d) => { if (list.length) d.families = list; else delete d.families; return d; });
}
// Gli apparati che la persona ha detto che NON portano l'etichetta (un telefono, un access point senza campo posizione).
function _setNoLabel(ids) {
    if (!_canFormat()) return false;
    return _commit((d) => { if (ids.length) d.noLabel = ids; else delete d.noLabel; return d; });
}

// ── Le proposte di collocazione ─────────────────────────────────────────────────────────────────
// Si calcolano dal progetto com'è adesso: una riga adottata esce dalle «da fare» da sola, e due apparati che chiedono la stessa unità
// non si pestano (il secondo, dopo la prima adozione, trova l'unità occupata).
function _proposals() {
    return placementProposals({
        nodes: store.state.nodes || [], racks: store.state.racks || [], declarations: store.state.declarations,
        rackable: (n) => n.rackId != null || !!(TYPES[n.type] && TYPES[n.type].isRack),
        sizeOf: (n) => (n.sizeU !== undefined ? n.sizeU : ((TYPES[n.type] || {}).sizeU || 1)),
        newRackSizeU: DEFAULT_NEW_RACK_U,
    });
}

// Cosa dicono gli apparati del LORO posto, per la riga «Posizione» della Ripristinabilita': `differs` = un posto diverso da quello del progetto,
// `says` = il progetto non ne ha uno e l'apparato si'. `project` e' il posto che dice il progetto (per «A → B»). Chi non dice niente non c'e': il formato
// e' facoltativo. Un disaccordo che la persona ha scelto di ignorare non c'e' finche' l'apparato dice lo stesso.
export function locationReadings() {
    const out = {};
    for (const r of _align().rows) {
        const state = r.kind === 'conflict' ? 'differs' : (r.kind === 'deviceOnly' ? 'says' : '');
        if (state) out[r.nodeId] = { state, place: _place(r.device.rack, r.device.unit), project: r.project ? _place(r.project.rack, r.project.unit) : '' };
    }
    return out;
}

// Quanti apparati hanno un posto nel progetto e non lo dicono: e' il lavoro di «Etichetta gli apparati» (0 = il pulsante sparisce dalla Dashboard).
export function unlabelledCount() { return _align().rows.filter((r) => r.kind === 'projectOnly').length; }

// La Dashboard (src/app-overview.js) le chiede dallo stato condiviso, senza importare questo modulo.
store._locationReadings = locationReadings;
store._locationUnlabelled = unlabelledCount;

// Chi puo' fare cosa. La finestra sta fuori dalle zone che il blocco di sola lettura copre da solo (lib/viewer-lock.js), quindi se lo chiede lei:
// applicare e ignorare cambiano il progetto (non un visualizzatore, non mentre si guarda il passato); le righe per i costruttori e chi non porta
// l'etichetta sono del progetto (amministratore).
const _canAdopt = () => !isReadOnly();
const _canFormat = () => isAdminAccount() && !isTimeTravel();

// ── Come si scrive ──────────────────────────────────────────────────────────────────────────────
// L'esempio e' una riga VERA: il primo apparato che sta in un rack, con il suo rack e la stanza che lo contiene. Senza apparati in un rack, un esempio
// dichiarato tale. La stanza compare solo se il rack sta dentro un rettangolo «Stanza»: lo stesso testo che si scriverebbe davvero.
function _exampleText() {
    const racks = store.state.racks || [], nodes = store.state.nodes || [];
    const n = nodes.find((x) => x && x.rackId != null && Number.isFinite(x.rackU));
    const rack = (n && racks.find((r) => String(r.id) === String(n.rackId))) || racks.find((r) => r && r.name && !r.rearOf);
    const roles = declaredRoles(store.state.declarations);
    const values = { [roles.rack]: rack ? rack.name : 'A', [roles.unit]: n ? String(n.rackU) : '12' };
    const room = rack ? roomOfRack(rack, nodes) : '';
    if (room) values[roles.room] = room;
    return formatDeclaration(values, declaredKeys(store.state.declarations, 'location')).text;
}

// Le righe per altri costruttori: una scheda per famiglia (nome, da cosa si riconosce, le righe con {testo}). Nascono dalla riga dell'apparato che ne
// ha bisogno («Scrivila tu», «Chiedi all'assistente»), quindi il blocco c'e' solo quando ce n'e' almeno una. Restano nel progetto; non sono collaudate.
const _sub = { fams: false, more: false };
function _familiesHtml() {
    const fams = allFamilies(store.state.declarations);
    if (!fams.length) return '';
    const sample = _exampleText() || 'r=A; u=12';
    const cards = fams.map((f) => {
        const issues = familyIssues(f);
        const note = issues.length
            ? `<div class="decl-miss">${escapeHTML(issues.map((i) => t('decl.fam.issue.' + i)).join(' · '))}</div>`
            : `<div class="decl-ex">${escapeHTML(t('decl.example'))} <code>${escapeHTML(f.lines.map((l) => l.split(PLACEHOLDER).join(sample)).join(' ⏎ '))}</code></div>`;
        const id = escapeHTML(f.id);
        return `<div class="decl-fam" data-fam="${id}"><div class="decl-fam-h"><input type="text" class="decl-in" value="${escapeHTML(f.label)}" maxlength="40" data-change="decl-fam" data-fid="${id}" data-fkey="label" aria-label="${escapeHTML(t('decl.fam.name'))}" spellcheck="false"><button type="button" class="toolbar-btn" data-act="decl-fam-del" data-fid="${id}" data-tip="${escapeHTML(t('decl.fam.del'))}" aria-label="${escapeHTML(t('decl.fam.del'))}"><i class="fas fa-trash"></i></button></div><label class="da-ask-l">${escapeHTML(t('da.ask.match'))}<input type="text" class="decl-in" value="${escapeHTML(f.match.join(', '))}" placeholder="${escapeHTML(t('decl.fam.matchPh'))}" data-change="decl-fam" data-fid="${id}" data-fkey="match" spellcheck="false"></label><label class="da-ask-l">${escapeHTML(t('decl.fam.lines'))}<textarea class="decl-ta" rows="3" placeholder="${escapeHTML(t('decl.fam.linesPh'))}" data-change="decl-fam" data-fid="${id}" data-fkey="lines" spellcheck="false">${escapeHTML(f.lines.join('\n'))}</textarea></label>${note}${f.ai ? `<div class="decl-cen">${escapeHTML(t('decl.fam.ai'))}</div>` : ''}</div>`;
    }).join('');
    return `<details class="da-sub" data-toggle="decl-sub" data-sub="fams" ${_sub.fams ? 'open' : ''}><summary>${escapeHTML(t('decl.fam.title', { n: fams.length }))}</summary><div class="decl-cen">${escapeHTML(t('decl.fam.intro'))}</div>${cards}</details>`;
}

// Il valore letto dall'apparato, a pezzi: «Sala LAB · Rack T1 · U 7» + il testo libero sotto. Ritorna `null` se non c'e' una convenzione
// per quel campo o il testo non e' nel formato: la scheda mostra allora il testo com'e' (mai una lettura inventata).
export function declaredValueHtml(field, text) {
    const keys = declaredKeys(store.state && store.state.declarations, field);
    if (!keys.length) return null;
    const p = parseDeclaration(text, keys);
    if (!p.inFormat) return null;
    const roleOf = {}; const roles = declaredRoles(store.state && store.state.declarations);
    for (const r of Object.keys(roles)) roleOf[roles[r]] = r;   // i nomi sono fissi: l'etichetta e' la parola dell'interfaccia (Stanza / Rack / Unita), nella lingua in uso
    const chip = (label, value, unk) => `<span class="decl-chip${unk ? ' unk' : ''}"${unk ? ` data-tip="${escapeHTML(t('decl.chip.unknown'))}" data-tip-wrap` : ''}><b>${escapeHTML(label)}</b> ${escapeHTML(value)}</span>`;
    const chips = p.tags.map((x) => chip(roleOf[x.key] ? t('decl.role.' + roleOf[x.key]) : x.label, x.value, false)).concat(p.unknown.map((x) => chip(x.key, x.value, true))).join('');
    const free = p.free ? `<span class="decl-free">${escapeHTML(p.free)}</span>` : '';
    return `<span class="decl-val">${chips}${free}</span>`;
}

// La riga della scheda dell'apparato (stessa forma delle righe di sola lettura accanto): a pezzi se il progetto dichiara le chiavi e il testo e'
// nel formato, altrimenti il testo com'e' (mai una lettura inventata).
export function declaredRowHtml(icon, label, field, text) {
    const v = declaredValueHtml(field, text);
    const inner = v === null ? escapeHTML(text) : v;
    return `<div style="display:flex;gap:8px;align-items:baseline;line-height:1.45"><i class="fas ${escapeHTML(icon)}" style="width:13px;text-align:center;color:var(--text-muted);flex-shrink:0"></i><span style="color:var(--text-muted);flex-shrink:0">${escapeHTML(label)}</span><span style="margin-left:auto;text-align:right;color:var(--text-main);word-break:break-word">${inner}</span></div>`;
}

// ── La finestra «Etichetta gli apparati» ────────────────────────────────────────────────────────
// Si fa UNA volta (e di nuovo solo per gli apparati nuovi). Tre passi che si chiudono da soli quando sono a posto: ① come si scrive (un esempio vero),
// ② cosa scrivo (quanti sono pronti, e cosa cambierebbe), ③ i costruttori per cui InfraNet non sa la riga — uno per costruttore, non uno per apparato.
// In fondo una barra: quanti apparati dicono gia' dove sono (si aggiorna dopo ogni Sync). InfraNet non scrive: i file li lancia una persona.
function _writeback() {
    return writebackPlan({ nodes: store.state.nodes || [], racks: store.state.racks || [], declarations: store.state.declarations });
}
const _align = () => alignmentRows(_proposals(), _writeback(), ignoredPlaces(store.state.declarations));

const _place = (rack, unit) => (rack ? rack + (unit != null && unit !== '' ? ' · U ' + unit : '') : '—');

// Il motivo per cui una lettura non si applica, nelle parole della riga (occupata da chi, quanto e' alto il rack, cosa manca).
function _whyText(status, row) {
    if (status === 'busy') return t('dp.st.busy', { who: row.blockers.join(', ') });
    if (status === 'outside') return t('dp.st.outside', { n: row.reason });
    if (status === 'partial') return t('dp.st.partial', { what: t('dp.miss.' + row.reason) });
    return t('dp.st.' + status);
}

// Chi dice gia' dove sta (anche se non coincide: e' una cosa della Dashboard, non di questa finestra).
const _SAYS = ['aligned', 'conflict', 'ignored', 'deviceOnly', 'blocked'];

// Gli apparati raggruppati per costruttore (la marca scritta nel progetto; senza marca, un gruppo a parte). La chiave e' la marca in minuscolo.
function _vendorGroups(ids) {
    const nodes = store.state.nodes || [];
    return groupByVendor(ids.map((id) => {
        const n = nodes.find((x) => x && String(x.id) === String(id));
        return { id, brand: (n && (n.brand || n.vendor)) || '', name: (n && n.name) || id };
    }));
}
const _bulkItems = () => _align().rows.filter((r) => (r.kind === 'projectOnly' || r.labelOnly) && r.write).map((r) => r.write);
const _toFixIds = (rep) => rep.rows.filter((r) => r.kind === 'projectOnly' && r.unwritable).map((r) => r.nodeId);
const _excludedIds = () => { const no = new Set(noLabelIds(store.state.declarations)); return (store.state.nodes || []).filter((n) => n && no.has(String(n.id))).map((n) => String(n.id)); };

function _stepHtml(n, done, title, inner) {
    return `<div class="da-step${done ? ' is-done' : ''}"><div class="da-step-h"><span class="da-step-n">${done ? '<i class="fas fa-check" aria-hidden="true"></i>' : escapeHTML(String(n))}</span><b>${escapeHTML(title)}</b></div><div class="da-step-b">${inner}</div></div>`;
}

// Cosa c'e' ORA nel campo posizione dell'apparato, e di che cosa si tratta: InfraNet non sa se «PNET-LAB» e' una stanza, un apparato o una porta (e non lo
// indovina), quindi dice solo cio' che sa — mai letto · vuoto · testo libero (che resta dopo il «|») · nel formato.
function _nowHtml(i) {
    const kind = i.status === 'unread' ? 'unread' : (!i.read.text ? 'empty' : (i.status === 'missing' ? 'free' : ''));
    const tag = kind ? `<em class="da-ptag">${escapeHTML(t('da.prev.' + kind))}</em>` : '';
    return `<span class="da-pnow" title="${escapeHTML(i.read.text)}">${escapeHTML(i.read.text || '—')}${tag}</span>`;
}
// Cosa scriverei: le etichette (stanza, rack, unita') e, dopo il «|», il testo libero — che si SCRIVE qui, per quell'apparato, fino a riempire lo spazio utile
// (255 caratteri del campo meno le etichette; il contatore lo dice). Se non lo tocchi resta quello che l'apparato gia' dice.
function _willHtml(i) {
    return `<span class="da-pwill"><code>${escapeHTML(i.head)}</code><span class="da-psep">|</span><input type="text" class="da-pfree" value="${escapeHTML(i.free)}" maxlength="${escapeHTML(String(i.freeMax))}" placeholder="${escapeHTML(t('da.prev.freePh'))}" data-change="decl-note" data-input="decl-note-live" data-nid="${escapeHTML(i.nodeId)}" aria-label="${escapeHTML(t('da.prev.freeLabel', { name: i.name }))}" spellcheck="false"><small class="da-pcount">${escapeHTML(i.free.length + '/' + i.freeMax)}</small></span>`;
}
// Cosa scriverei, per OGNI apparato pronto (se no come si fa a capire?): «ora dice → scriverò», e le righe CLI di quell'apparato. Ansible e CSV sono invece
// per tutti insieme.
function _previewHtml(items) {
    const rows = items.map((i) => `<div class="da-prow"><span class="dp-dev" title="${escapeHTML(i.name + (i.ip ? ' · ' + i.ip : '') + (i.familyLabel ? ' · ' + i.familyLabel : ''))}">${escapeHTML(i.name)}</span>${_nowHtml(i)}${_willHtml(i)}<span class="da-act"><button type="button" class="toolbar-btn da-btn" data-act="decl-copy" data-nid="${escapeHTML(i.nodeId)}" data-tip="${escapeHTML(t('da.copy.tip'))}"><i class="fas fa-terminal"></i> ${escapeHTML(t('da.copy'))}</button></span></div>`).join('');
    return `<div class="da-prev"><div class="da-prow da-prow-head"><span>${escapeHTML(t('dp.col.device'))}</span><span title="${escapeHTML(t('da.prev.fieldTip'))}">${escapeHTML(t('da.prev.now'))}</span><span title="${escapeHTML(t('da.prev.fieldTip'))}">${escapeHTML(t('da.prev.will'))}</span><span></span></div>${rows}</div>`
        + `<div class="da-bulk"><span>${escapeHTML(t('da.prev.note'))}</span><span class="dw-btns"><button type="button" class="toolbar-btn" data-act="declwb-ansible"><i class="fas fa-file-code"></i> ${escapeHTML(t('dw.ansible'))}</button><button type="button" class="toolbar-btn" data-act="declwb-csv"><i class="fas fa-file-csv"></i> CSV</button></span></div>`;
}

// Un costruttore: i tre modi di uscirne. «Scrivi la riga» e «Chiedi all'assistente» lavorano sul primo apparato del gruppo (la riga si riconosce
// da marca e modello, quindi vale per tutto il gruppo); «Non porta etichetta» li toglie tutti dal lavoro.
// I tre bottoni di un costruttore ancora da sistemare (vuoti per chi non puo' modificare il progetto).
function _groupActsHtml(g) {
    if (!_canFormat()) return '';
    return `<button type="button" class="toolbar-btn da-btn" data-act="decl-fam-for" data-nid="${escapeHTML(g.ids[0])}" data-tip="${escapeHTML(t('da.write.tip'))}">${escapeHTML(t('da.write'))}</button><button type="button" class="toolbar-btn da-btn" data-act="decl-ask" data-nid="${escapeHTML(g.ids[0])}" data-tip="${escapeHTML(t('da.ask.tip'))}">${escapeHTML(t('da.ask'))}</button><button type="button" class="toolbar-btn da-btn" data-act="decl-nolabel" data-grp="${escapeHTML(g.key)}" data-tip="${escapeHTML(t('da.g.noneTip'))}">${escapeHTML(t('da.g.none'))}</button>`;
}
function _groupHtml(g, off) {
    const label = g.label || t('da.noBrand');
    const name = `<span class="da-g-n" title="${escapeHTML(g.names.join(', '))}">${escapeHTML(label + (g.ids.length > 1 ? ' (' + g.ids.length + ')' : ''))}</span>`;
    if (off) return `<div class="da-g da-g-off">${name}<span class="da-g-s">${escapeHTML(t('da.g.none'))}</span>${_canFormat() ? `<button type="button" class="toolbar-btn da-btn" data-act="decl-nolabel-undo" data-grp="${escapeHTML(g.key)}">${escapeHTML(t('da.g.undo'))}</button>` : ''}</div>`;
    return `<div class="da-g">${name}<span class="da-act">${_groupActsHtml(g)}</span></div>`;
}

function _windowHtml(rep) {
    const todo = rep.rows.filter((r) => r.kind === 'projectOnly');
    const roomFix = rep.rows.filter((r) => r.labelOnly);
    const ready = rep.rows.filter((r) => (r.kind === 'projectOnly' || r.labelOnly) && r.write).map((r) => r.write);
    const fixIds = _toFixIds(rep);
    const off = _excludedIds();
    const says = rep.rows.filter((r) => _SAYS.includes(r.kind)).length;
    const total = says + todo.length;
    if (!total && !off.length) return `<div class="drift-empty">${escapeHTML(t('da.empty'))}</div>`;

    const s1 = _stepHtml(1, true, t('da.s1'), `<div class="decl-ex"><code>${escapeHTML(_exampleText())}</code></div><div class="decl-cen">${escapeHTML(t('da.s1.note'))}</div>`);

    const see = ready.length ? `<details class="da-more" data-toggle="decl-sub" data-sub="more" ${_sub.more ? 'open' : ''}><summary>${escapeHTML(t('da.s2.see'))}</summary>${_previewHtml(ready)}</details>` : '';
    const sum = todo.length ? `<div class="decl-cen">${escapeHTML(t('da.s2.sum', { n: todo.length, ready: todo.filter((r) => r.write).length, fix: fixIds.length }))}</div>` : '';
    const sumRoom = roomFix.length ? `<div class="decl-cen">${escapeHTML(t('da.s2.room', { n: roomFix.length }))}</div>` : '';
    const s2 = _stepHtml(2, !todo.length && !roomFix.length, t('da.s2'), todo.length || roomFix.length
        ? `${sum}${sumRoom}${see}`
        : `<div class="decl-cen">${escapeHTML(t('da.s2.none'))}</div>`);

    const fix = _vendorGroups(fixIds), gone = _vendorGroups(off);
    const s3 = fix.length || gone.length || allFamilies(store.state.declarations).length
        ? _stepHtml(3, !fix.length, t('da.s3'), `${fix.length ? `<div class="decl-cen">${escapeHTML(t('da.s3.intro'))}</div>` : ''}<div class="da-groups">${fix.map((g) => _groupHtml(g, false)).join('')}${gone.map((g) => _groupHtml(g, true)).join('')}</div>${_askHtml()}${_familiesHtml()}`)
        : '';

    const pct = total ? Math.round((says / total) * 100) : 0;
    // il conteggio PRIMA della barra, in cima: in fondo, con la scritta all'estremo destro, la barra sembrava una riga persa
    const prog = `<div class="da-prog"><span>${escapeHTML(t('da.prog', { n: says, m: total }))}</span><div class="da-prog-bar" role="progressbar" aria-valuemin="0" aria-valuemax="${escapeHTML(String(total))}" aria-valuenow="${escapeHTML(String(says))}"><i style="width:${pct}%"></i></div></div>`;
    return prog + s1 + s2 + s3;
}

// Il pannello che sta DENTRO il dettaglio della riga «Posizione» della Dashboard (src/app-overview.js lo chiede dallo stato condiviso). Vuoto quando
// non c'e' piu' niente da fare: nessun apparato senza etichetta, nessuno escluso, nessuna richiesta all'assistente in corso. Il pulsante sparisce da solo.
function _panelNeeded() { return unlabelledCount() > 0 || _align().rows.some((r) => r.labelOnly) || _excludedIds().length > 0 || !!_ask; }
export function locationPanelHtml() {
    if (!_panelNeeded()) return '';
    return `<div class="da-panel"><div class="da-panel-t">${escapeHTML(t('da.title'))}</div>${_windowHtml(_align())}</div>`;
}
store._locationPanel = locationPanelHtml;
store._locationPanelNeeded = () => _panelNeeded();

// Il pannello si ridisegna SUBITO, dov'e' (la Dashboard si ridisegna dopo un attimo e butterebbe via il cursore dalla riga che si sta scrivendo);
// se non c'e' piu' niente da fare lascia fare alla Dashboard, che toglie il pannello e il suo pulsante.
function _patchPanel() {
    const box = document.querySelector('.ov-decl');
    const html = locationPanelHtml();
    if (box && html) box.innerHTML = html; else renderAll();
}
// Dopo un cambio al progetto: la Dashboard (la riga e il suo pannello) e la scheda dell'apparato dicono la stessa cosa.
function _refresh() { renderAll(); renderProps(); _patchPanel(); }
const _redraw = _patchPanel;

// ── «Chiedi all'assistente la riga» ─────────────────────────────────────────────────────────────
// Per un costruttore fuori catalogo. Quattro momenti, e fra l'uno e l'altro decide la persona: cosa ESCE (solo l'identita' ripulita, lib/vendor-line.js,
// e si vede prima di inviare) → attesa → la BOZZA, correggibile → «Salva» la fa diventare una riga per quel costruttore, come una scritta a mano.
// Fino ad allora vive solo qui: non e' nel progetto, non entra in «Copia la riga» ne' nelle bozze per tutti. Una richiesta per volta.
let _ask = null;   // { nodeId, pid, phase: 'confirm'|'wait'|'draft'|'message', identity, draft, note, msg }
const _askNode = () => _ask && (store.state.nodes || []).find((n) => String(n.id) === _ask.nodeId);

// La finestra si ridisegna a ogni azione (per esempio «Adotta» su un'altra riga): le correzioni in corso si riprendono dai campi prima.
function _askSync() {
    const l = document.getElementById('decl-ask-label'), m = document.getElementById('decl-ask-match'), r = document.getElementById('decl-ask-lines');
    if (_ask && _ask.phase === 'draft' && _ask.shown && l && m && r) _ask.draft = { label: l.value, match: m.value.split(',').map((x) => x.trim()).filter(Boolean), lines: r.value.split('\n') };
}
function _askHtml() {
    _askSync();
    const node = _askNode();
    if (!_ask || _ask.pid !== store.currentProjectId || !node) { _ask = null; return ''; }
    const name = node.name || node.id;
    const cancel = `<button type="button" class="toolbar-btn da-btn" data-act="decl-ask-cancel">${escapeHTML(t(_ask.phase === 'draft' ? 'da.ask.discard' : 'common.close'))}</button>`;
    if (_ask.phase === 'confirm') {
        return `<div class="da-ask"><div class="da-ask-t">${escapeHTML(t('da.ask.confirm', { name }))}</div><code class="da-ask-out">${escapeHTML(identityText(_ask.identity))}</code><div class="decl-cen">${escapeHTML(t('da.ask.only'))}</div><div class="da-act"><button type="button" class="toolbar-btn primary da-btn" data-act="decl-ask-send">${escapeHTML(t('da.ask.send'))}</button>${cancel}</div></div>`;
    }
    if (_ask.phase === 'wait') return `<div class="da-ask" aria-live="polite"><div class="da-ask-t">${escapeHTML(t('da.ask.wait', { name }))}</div><div class="da-act">${cancel}</div></div>`;
    if (_ask.phase === 'draft') {
        const d = _ask.draft;
        _ask.shown = true;
        return `<div class="da-ask"><div class="da-ask-t">${escapeHTML(t('da.ask.draft', { name }))}</div><div class="decl-cen">${escapeHTML(t('da.ask.warn'))}</div>${_ask.note ? `<div class="decl-cen">${escapeHTML(t('da.ask.note', { note: _ask.note }))}</div>` : ''}<label class="da-ask-l">${escapeHTML(t('decl.fam.name'))}<input type="text" class="decl-in" id="decl-ask-label" maxlength="40" value="${escapeHTML(d.label)}" spellcheck="false"></label><label class="da-ask-l">${escapeHTML(t('da.ask.match'))}<input type="text" class="decl-in" id="decl-ask-match" value="${escapeHTML(d.match.join(', '))}" spellcheck="false"></label><label class="da-ask-l">${escapeHTML(t('decl.fam.lines'))}<textarea class="decl-ta" id="decl-ask-lines" rows="3" spellcheck="false">${escapeHTML(d.lines.join('\n'))}</textarea></label>${_ask.msg ? `<div class="da-ask-t" role="alert">${escapeHTML(_ask.msg)}</div>` : ''}<div class="da-act"><button type="button" class="toolbar-btn primary da-btn" data-act="decl-ask-save">${escapeHTML(t('da.ask.save'))}</button>${cancel}</div></div>`;
    }
    return `<div class="da-ask" role="alert"><div class="da-ask-t">${escapeHTML(_ask.msg)}</div>${_ask.note ? `<div class="decl-cen">${escapeHTML(t('da.ask.note', { note: _ask.note }))}</div>` : ''}<div class="da-act">${cancel}</div></div>`;
}

function _askOpen(nodeId) {
    const node = (store.state.nodes || []).find((n) => String(n.id) === String(nodeId));
    if (!node || !_canFormat()) return;
    const identity = vendorIdentity(node);
    _ask = hasIdentity(identity)
        ? { nodeId: String(nodeId), pid: store.currentProjectId, phase: 'confirm', identity }
        : { nodeId: String(nodeId), pid: store.currentProjectId, phase: 'message', msg: t('da.ask.noId') };
    _redraw();
    const box = document.querySelector('.ov-detail .da-ask'); if (box) box.scrollIntoView({ block: 'nearest' });
}

async function _askSend() {
    if (!_ask || _ask.phase !== 'confirm') return;
    const mine = _ask;
    mine.phase = 'wait';
    _redraw();
    let r;
    try { r = await postJsonWithDeadline('/api/ai/vendor-line', JSON.stringify({ identity: mine.identity, lang: getLang() }), 70000); } catch (_) { r = null; }
    if (_ask !== mine) return;   // annullata, o se n'e' aperta un'altra: la risposta tardiva non conta
    const st = r && r.status;
    mine.note = (r && typeof r.note === 'string') ? r.note : '';
    if (st === 'draft' && Array.isArray(r.lines)) { mine.phase = 'draft'; mine.draft = draftFamily(mine.identity, r.lines); }
    else {
        mine.phase = 'message';
        const off = r && (r.error === 'ai_disabled' || r.error === 'ai_no_endpoint' || r.error === 'ai_feature_off');
        mine.msg = t(st === 'unknown' ? 'da.ask.unknown' : (st === 'unsafe' ? 'da.ask.unsafe' : (st === 'invalid' ? 'da.ask.invalid' : (off ? 'da.ask.off' : 'da.ask.error'))));
    }
    // La risposta puo' arrivare a finestra chiusa: non si riapre da sola, la bozza e' li' quando la persona torna.
    _redraw();
}

function _askSave() {
    if (!_canFormat()) return;
    const node = _askNode();
    if (!_ask || _ask.phase !== 'draft' || _ask.pid !== store.currentProjectId || !node) return;
    const val = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };
    const fam = sanitizeFamilies([{ id: uid('fam').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24), label: val('decl-ask-label'), match: val('decl-ask-match'), lines: val('decl-ask-lines'), ai: true }])[0];
    const issues = familyIssues(fam);
    const list = allFamilies(store.state.declarations);
    if (issues.length) _ask.msg = issues.map((i) => t('decl.fam.issue.' + i)).join(' · ');
    else if (deviceFamily(node, [fam]) !== fam.id) _ask.msg = t('da.ask.noMatch', { name: node.name || node.id });
    else if (list.length >= MAX_FAMILIES) _ask.msg = t('da.ask.full', { n: MAX_FAMILIES });
    else if (_setFamilies(list.concat([fam]))) {
        _ask = null;
        renderAll();
        renderProps();
        _showToast(t('da.ask.saved', { name: fam.label }), 'ok');
    }
    _redraw();   // se non si e' potuto salvare, i campi tornano con quello che c'era scritto e il motivo
}

// «Applica»: il progetto prende il posto che dice l'apparato (l'apparato vince: e' lui che hanno spostato per ultimo). Si ricalcola dal progetto com'e' ORA
// (non da quello che la Dashboard mostrava): se nel frattempo l'unita' si e' occupata non si fa niente e si dice perche'. Un passo di Annulla per riga.
function _adopt(nodeId) {
    if (!_canAdopt()) return;
    const it = _proposals().items.find((x) => x.nodeId === String(nodeId));
    const patch = it && placementPatch(it, DEFAULT_NEW_RACK_U);
    const node = patch && (store.state.nodes || []).find((n) => String(n.id) === String(nodeId));
    if (!node) { if (it) _showToast(_whyText(it.status, it), 'warn'); return; }
    pushHistory();
    let rackId = patch.rackId;
    if (patch.createRack) {
        rackId = uid('rack');
        store.state.racks.push({ id: rackId, name: patch.createRack.name, sizeU: patch.createRack.sizeU });
    }
    node.rackId = rackId;
    node.rackU = patch.rackU;
    _invalidateIdx();
    markDirty();
    _refresh();
    _showToast(t('dp.done', { name: it.name }), 'ok');
}

// «Ignora»: il progetto resta com'e' e il disaccordo non si ripropone finche' l'apparato dice QUELLO stesso posto; se dice altro, torna.
function _ignore(nodeId) {
    if (!_canAdopt()) return;
    const row = _align().rows.find((r) => r.nodeId === String(nodeId) && r.kind === 'conflict');
    if (!row) return;
    if (_commit((d) => { d.ignored = Object.assign({}, d.ignored, { [row.nodeId]: row.placeKey }); return d; })) {
        _refresh();
        _showToast(t('da.ignored', { name: row.name }), 'ok');
    }
}

// Il testo libero di un apparato. Se e' quello che l'apparato gia' dice non c'e' niente da ricordare (e se c'era una scelta, si toglie); altrimenti sta
// nell'apparato del progetto (`locationNote`, anche vuoto: e' una scelta) e da li' esce nelle righe CLI, in Ansible e nel CSV. Un passo di Annulla.
function _setNote(nodeId, value) {
    if (!_canAdopt()) return;
    const node = (store.state.nodes || []).find((n) => n && String(n.id) === String(nodeId));
    const it = _writeback().items.find((x) => x.nodeId === String(nodeId));
    if (!node || !it) return;
    const clean = Array.from(String(value == null ? '' : value), (c) => (c < ' ' ? ' ' : c)).join('').replace(/\s+/g, ' ').trim().slice(0, 255);
    const same = clean === it.readFree, had = typeof node.locationNote === 'string';
    if (same ? !had : node.locationNote === clean) { _patchPanel(); return; }
    pushHistory();
    if (same) delete node.locationNote; else node.locationNote = clean;
    markDirty();
    _patchPanel();
}

// «Non porta etichetta»: l'intero gruppo di quel costruttore esce dal lavoro. Si ricalcola il gruppo ADESSO (la chiave e' la marca).
function _noLabelGroup(key, on) {
    if (!_canFormat()) return;
    const ids = on ? _vendorGroups(_toFixIds(_align())) : _vendorGroups(_excludedIds());
    const g = ids.find((x) => x.key === key);
    if (!g) return;
    const cur = noLabelIds(store.state.declarations);
    const next = on ? cur.concat(g.ids.filter((id) => !cur.includes(id))) : cur.filter((id) => !g.ids.includes(id));
    if (_setNoLabel(next)) _refresh();
}

// «Copia la riga»: la riga di configurazione per QUELL'apparato, gia' nel formato dichiarato, da incollare sulla sua CLI. Ricalcolata adesso.
function _lineFor(nodeId) {
    const it = _writeback().items.find((x) => x.nodeId === String(nodeId));
    return it && it.needsWrite && it.writable ? cliSession(it, _fams()).join('\n') : '';
}
async function _copyLine(nodeId) {
    const line = _lineFor(nodeId);
    if (!line) return;
    const dev = _writeback().items.find((x) => x.nodeId === String(nodeId));
    let ok = false;
    try { if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(line); ok = true; } } catch (_) { /* senza permesso: si ripiega */ }
    if (!ok) {
        const ta = document.createElement('textarea');
        ta.value = line; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        try { ok = document.execCommand('copy'); } catch (_) { ok = false; }
        ta.remove();
    }
    _showToast(ok ? t('da.copied', { name: dev.name, ip: dev.ip }) : t('da.copyFail'), ok ? 'ok' : 'warn');
}

// Nella scheda dell'apparato: se il progetto dice un altro posto, il tasto per copiare la riga. Vuoto se non c'e' niente da riscrivere. Se l'apparato dice
// una STANZA diversa da quella della planimetria lo si segnala soltanto: per cambiarla si sposta il rack in pianta, e questo lo fa una persona.
function _roomNoteHtml(it) {
    return it.roomDiffers ? `<div class="decl-cen">${escapeHTML(t('da.card.room', { plan: it.project.room, dev: it.read.room }))}</div>` : '';
}
export function declaredWriteHtml(nodeId) {
    const it = _writeback().items.find((x) => x.nodeId === String(nodeId));
    if (!it || it.status === 'unread') return '';
    if (!it.needsWrite || !it.writable) return _roomNoteHtml(it);
    return `<div class="decl-card-write"><span>${escapeHTML(t('da.card.project', { place: _place(it.project.rack, it.project.unit) }))}</span><button type="button" class="toolbar-btn da-btn" data-act="decl-copy" data-nid="${escapeHTML(it.nodeId)}" data-tip="${escapeHTML(t('da.copy.tip'))}">${escapeHTML(t('da.copy'))}</button></div>${_roomNoteHtml(it)}`;
}

// Un file che si scarica: il testo e' quello che si vede nella finestra, ricalcolato adesso.
function _download(name, text, mime) {
    const blob = new Blob([text], { type: mime + ';charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name + '-' + new Date().toISOString().slice(0, 10) + (mime === 'text/csv' ? '.csv' : (mime === 'text/yaml' ? '.yml' : '.txt'));
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function _wbCsv(items) {
    const esc = (v) => { const x = csvSafe(v); return /[",;\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x; };
    const rows = [t('dw.csv.cols').split(';')].concat(items.map((i) => [i.name, i.ip, i.familyLabel, t('dw.st.' + i.status), i.project.rack, i.project.unit, i.read.text, i.needsWrite && i.writable ? i.text : '']));
    return '﻿' + rows.map((r) => r.map(esc).join(';')).join('\r\n');
}

// «Scrivila tu»: nasce la scheda del costruttore di QUELL'apparato, gia' con il nome e da cosa si riconosce (il modello: il piu' stretto); manca solo la
// riga. Se ce n'e' gia' una a meta' che lo riconosce si apre quella, invece di farne una seconda.
function _famFor(nodeId) {
    const node = (store.state.nodes || []).find((n) => String(n.id) === String(nodeId));
    if (!node || !_canFormat()) return;
    const list = allFamilies(store.state.declarations);
    let id = deviceFamily(node, list);
    if (!list.some((f) => f.id === id)) {
        if (list.length >= MAX_FAMILIES) { _showToast(t('da.ask.full', { n: MAX_FAMILIES }), 'warn'); return; }
        id = uid('fam').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24);
        const group = _vendorGroups(_toFixIds(_align())).find((g) => g.ids.includes(String(node.id)));
        const identity = group && group.ids.length > 1 && group.label ? { brand: group.label } : vendorIdentity(node);
        _setFamilies(list.concat([Object.assign({ id }, draftFamily(identity, []))]));
    }
    _sub.fams = true;
    _patchPanel();
    const ta = document.querySelector('.ov-detail .decl-fam[data-fam="' + id + '"] textarea');
    if (ta) { ta.scrollIntoView({ block: 'center' }); ta.focus(); }
}

registerToggleActions({
    // Aprire e chiudere i blocchi lo fa anche la finestra da sola (<details open> appena disegnato fa partire lo stesso evento): si ricorda lo stato com'e'.
    'decl-sub': (el) => { const k = el.dataset.sub; if (k in _sub) _sub[k] = !!el.open; },
});
registerInputActions({
    // il contatore sotto le dita: quanto resta dello spazio utile
    'decl-note-live': (el) => { const c = el.parentElement && el.parentElement.querySelector('.da-pcount'); if (c) c.textContent = el.value.length + '/' + el.maxLength; },
});
registerChangeActions({
    'decl-note': (el) => _setNote(el.dataset.nid, el.value),
    'decl-fam': (el) => {
        const k = el.dataset.fkey;
        if (k !== 'label' && k !== 'match' && k !== 'lines') return;
        _setFamilies(allFamilies(store.state.declarations).map((f) => (f.id === el.dataset.fid ? Object.assign({}, f, { [k]: el.value }) : f)));
        _patchPanel();   // la famiglia torna ripulita (graffe tolte, parole in minuscolo, righe vuote via)
    },
});
registerClickActions({
    'decl-fam-for': (el) => _famFor(el.dataset.nid),
    'decl-fam-del': (el) => { if (_setFamilies(allFamilies(store.state.declarations).filter((f) => f.id !== el.dataset.fid))) _patchPanel(); },
    'decl-nolabel': (el) => _noLabelGroup(el.dataset.grp || '', true),
    'decl-nolabel-undo': (el) => _noLabelGroup(el.dataset.grp || '', false),
    // dalla Dashboard: si riparte da come sta il progetto, non da come si era lasciata la finestra
    'decl-adopt': (el) => _adopt(el.dataset.nid),
    'decl-ignore': (el) => _ignore(el.dataset.nid),
    'decl-copy': (el) => _copyLine(el.dataset.nid),
    'decl-ask': (el) => _askOpen(el.dataset.nid),
    'decl-ask-send': () => _askSend(),
    'decl-ask-cancel': () => { _ask = null; _redraw(); },
    'decl-ask-save': () => _askSave(),
    // i file sono per i PRONTI senza etichetta: dove l'apparato dice un posto diverso decide la persona dalla Dashboard, mai in blocco
    'declwb-ansible': () => _download('infranet-posizione-ansible', ansiblePlaybook(_bulkItems(), _fams()), 'text/yaml'),
    'declwb-csv': () => _download('infranet-posizione', _wbCsv(_bulkItems()), 'text/csv'),
});

// ============================================================
// BACKUP DEGLI APPARATI — la sezione nella scheda dell'apparato e la pagina del progetto  [modulo ESM]
// ============================================================
// Il calcolo sta in lib/device-backup.js. InfraNet non tiene la configurazione e non ha le password degli apparati: qui si DICHIARA dove sta il backup,
// quando e' stato fatto, ogni quanto va rifatto e quando qualcuno ha provato a rimetterlo su un apparato. I setter (`setNodeBackup`, `markNodeBackupNow`,
// `setNodeBackupEvery`, `markNodeBackupTested`) stanno in app.js; qui solo cio' che si vede.
// ============================================================
import { t, getLang } from './_bridge.js';
import { store } from './store.js';
import { escapeHTML } from './app-util.js';
import { showAlert } from './app-core.js';
import { canDo, isAdminAccount } from './app-viewer-lock.js';
import { registerClickActions, registerToggleActions } from './app-delegation.js';
import { _propsSectionIsOpen, renderProps } from './app-properties.js';
import { backupState, testState, backupSheet, hostKey, templateFor, DEFAULT_DAYS } from '../lib/device-backup.js';
import { nodeOsCode, osChoices } from '../lib/os-icon.js';

const METHODS = ['ansible', 'rancid', 'oxidized', 'git', 'manual'];
const _methodName = (m) => (m === 'manual' ? t('backup.methodManual') : (METHODS.includes(m) ? { ansible: 'Ansible', rancid: 'RANCID', oxidized: 'Oxidized', git: 'Git' }[m] : '—'));
const _fmt = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString(getLang()); };

// ── Le osservazioni delle fonti (misurato) ─────────────────────────────
const OBS_TTL_MS = 60000;
let _cache = { pid: null, at: 0, obs: {}, providers: {}, prov: [], tests: {}, restore: [], tcfg: null, flying: false };
let _tried = { pid: null, at: 0 };           // l'ultimo tentativo (anche fallito): senza server non si riprova a ogni ridisegno

const _obsFor = (id) => (_cache.pid === store.currentProjectId ? _cache.obs[String(id)] : undefined);
/** La prova di ripristino di un apparato (dichiarata o misurata), per la finestra «Ripristina…»: null se l'apparato non c'e'. */
export function restoreTestOf(nodeId) {
    const n = (store.state.nodes || []).find((x) => String(x.id) === String(nodeId));
    return n ? testState(n, undefined, _testFor(n.id)) : null;
}
const _testFor = (id) => (_cache.pid === store.currentProjectId ? _cache.tests[String(id)] : undefined);

/** Rilegge le osservazioni se sono vecchie (o di un altro progetto); se cambiano, ridisegna il pannello — salvo che si stia scrivendo in un campo. */
export async function refreshObservations(force) {
    const pid = store.currentProjectId;
    if (pid == null || _cache.flying) return;
    if (!force && _tried.pid === pid && Date.now() - _tried.at < OBS_TTL_MS) return;
    _tried = { pid, at: Date.now() };
    _cache.flying = true;
    try {
        const r = await fetch('/api/device-backup/observations?project=' + encodeURIComponent(pid));
        const b = await r.json().catch(() => null);
        if (!r.ok || !b || !b.ok) return;
        const providers = {};
        for (const p of (b.providers || [])) providers[p.id] = typeof p.label === 'string' ? p.label : ((p.label && (p.label[getLang()] || p.label.en || p.label.it)) || p.id);
        const changed = _cache.pid !== pid || JSON.stringify(_cache.obs) !== JSON.stringify(b.observations || {}) || JSON.stringify(_cache.tests) !== JSON.stringify(b.tests || {}) || JSON.stringify(_cache.tcfg) !== JSON.stringify(b.templateCfg || null);
        _cache = { pid, at: Date.now(), obs: b.observations || {}, providers, prov: Array.isArray(b.providers) ? b.providers : [], tests: b.tests || {}, restore: Array.isArray(b.restoreMethods) ? b.restoreMethods : [], tcfg: b.templateCfg || null, flying: false };
        const a = document.activeElement;
        if (changed && !(a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName))) { try { renderProps(); } catch (_) { /* il pannello si ridisegna al prossimo giro */ } }
    } catch (_) { /* senza server (o senza rete) resta il dichiarato */ }
    finally { _cache.flying = false; }
}

/** Da dove viene la data: «dichiarato», «da cartella», o il nome della fonte. */
function _srcLabel(source) {
    if (!source) return '';
    if (source === 'declared') return t('bkd.src.declared');
    if (source === 'folder') return t('bkd.src.folder');
    if (source === 'semaphore') return t('bkd.src.semaphore');
    return t('bkd.src.other', { name: _cache.providers[source] || source });
}
const _srcIcon = (source) => (source === 'declared' ? 'fa-pen' : source === 'folder' ? 'fa-folder-open' : 'fa-rotate');

/** Un lavoro in corso o fallito, o la fonte della data: il segno accanto a «Ultimo backup». */
function _badge(s) {
    if (s.running) return ` <span class="bkd-chip run" style="margin-left:6px"><i class="fas fa-spinner fa-spin"></i> ${escapeHTML(t('bkd.running'))}</span>`;
    if (s.failedAt) return ` <span class="bkd-chip bad" style="margin-left:6px">${escapeHTML(t('bkd.failedAt', { when: _when(s.failedAt) }))}</span>`;
    if (s.measured) return ` <span class="bkd-chip ok" style="margin-left:6px"><i class="fas ${escapeHTML(_srcIcon(s.source))}"></i> ${escapeHTML(_srcLabel(s.source))}</span>`;
    return '';
}
/** «12:06» se e' di oggi, altrimenti la data. */
function _when(ms) { const d = new Date(ms); return isNaN(d) ? '' : (d.toDateString() === new Date().toDateString() ? d.toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString(getLang())); }

/** I modelli di un apparato: quale vale (la sua scelta · la tabella per sistema operativo · il predefinito) e come si chiama. */
const _tpl = (n, kind) => { const c = _cache.tcfg; if (!c) return { id: 0, source: null, name: '' }; const r = templateFor(n, { templateId: c.defaults.backup, restoreTemplateId: c.defaults.restore, byOs: c.byOs }, kind, nodeOsCode(n)); const hit = (c.list || []).find((x) => x.id === r.id); return { id: r.id, source: r.source, name: hit ? hit.name : (r.id ? '#' + r.id : '') }; };
const _tplSrc = { device: 'bkd.tpl.src.device', os: 'bkd.tpl.src.os', default: 'bkd.tpl.src.default' };

const _osName = (n) => { const c = osChoices(n.type, '').find((x) => x[0] === nodeOsCode(n)); return c && c[1] ? c[1] : nodeOsCode(n); };

/** Una riga «Backup: Backup Cisco · dalla tabella» — o, se non vale nessun modello, il PERCHE'. */
function _tplLine(n, kind) {
    const e = _tpl(n, kind);
    if (e.id) return `${e.name} · ${t(_tplSrc[e.source])}`;
    return nodeOsCode(n) ? t('bkd.tpl.noRow', { os: _osName(n) }) : t('bkd.tpl.noDefault');
}

/** Il menu di UN modello dell'apparato: vuoto = quello che vale; il resto = un'eccezione, solo fra i modelli Ansible del progetto. */
function _tplSelectHtml(n, b, kind, id) {
    const key = kind === 'restore' ? 'restoreTemplateId' : 'templateId';
    const own = Number(b[key]) || 0;
    const list = (_cache.tcfg && _cache.tcfg.list) || [];
    const eff = _tpl(Object.assign({}, n, { backup: Object.assign({}, b, { [key]: 0 }) }), kind);   // quello che varrebbe SENZA la scelta fatta qui
    const first = eff.id ? `${eff.name} · ${t(_tplSrc[eff.source])}` : t('bkd.tpl.none');
    const opts = list.map((x) => `<option value="${escapeHTML(x.id)}"${own === x.id ? ' selected' : ''}>${escapeHTML(x.name)}</option>`).join('');
    const gone = own && !list.some((x) => x.id === own) ? `<option value="${escapeHTML(own)}" selected>#${escapeHTML(own)} · ${escapeHTML(t('bkd.tpl.gone'))}</option>` : '';
    return `<label class="bkd-where">${escapeHTML(t(kind === 'restore' ? 'bkd.tpl.restore' : 'bkd.tpl.backup'))}</label><select data-change="backup-template" data-kind="${escapeHTML(kind)}" data-node="${id}" data-no-manual="1"><option value=""${own ? '' : ' selected'}>${escapeHTML(first)}</option>${opts}${gone}</select>`;
}

/** Il blocco «Modelli»: due righe da leggere e, dietro «Cambia…», i due menu dell'eccezione (aperti se c'e' gia' un'eccezione). */
function _tplBlockHtml(n, b, id) {
    const cls = (k) => (_tpl(n, k).id ? 'bkd-val' : 'bkd-val bkd-tpl-none');
    const exception = Number(b.templateId) > 0 || Number(b.restoreTemplateId) > 0;
    return `<div class="prop-group"><label>${escapeHTML(t('bkd.tpl.title'))}</label>`
        + `<div class="${escapeHTML(cls('backup'))}"><b>${escapeHTML(t('bkd.tpl.backup'))}:</b> ${escapeHTML(_tplLine(n, 'backup'))}</div>`
        + `<div class="${escapeHTML(cls('restore'))}"><b>${escapeHTML(t('bkd.tpl.restore'))}:</b> ${escapeHTML(_tplLine(n, 'restore'))}</div>`
        + `<details class="bkd-tpl-more"${exception ? ' open' : ''} data-tip="${escapeHTML(t('bkd.tpl.tip'))}"><summary class="bkd-where" style="cursor:pointer">${escapeHTML(t('bkd.tpl.change'))}</summary>${_tplSelectHtml(n, b, 'backup', id)}${_tplSelectHtml(n, b, 'restore', id)}</details></div>`;
}

/** «Esegui backup ora»: c'e' una fonte che sa lanciarlo per questo apparato, e chi guarda ha la voce? */
function _runSource(n, b) {
    const m = String(b.method || '');
    const p = _cache.prov.find((x) => x && x.configured && x.capabilities && x.capabilities.run && Array.isArray(x.methods) && x.methods.includes(m));
    return p && hostKey(n) && canDo('devicebackup.run') ? p.id : '';
}
/** C'e' un modello di backup che vale per questo apparato? Senza, «Esegui backup ora» resta spento e dice perche'. */
const _hasTpl = (n, kind) => _tpl(n, kind).id > 0;

/** «oggi» · «ieri» · «12 giorni fa» */
function _ago(days) { return days === 0 ? t('bkd.today') : days === 1 ? t('bkd.yesterday') : t('bkd.daysAgo', { n: days }); }

/** Il bollino dello stato: testo e classe. */
function _chip(s, long) {
    if (s.state === 'late') return { cls: 'late', text: long ? t('bkd.lateLong', { n: s.overdue }) : t('bkd.late', { n: s.overdue }) };
    return { cls: s.state === 'fresh' ? 'ok' : s.state === 'never' ? 'none' : 'bad', text: t('bkd.state.' + s.state) };   // «Non riuscito» e «Nessun backup»: rosso
}

// Con un metodo che cerca l'apparato PER NOME (Semaphore, cartella…), un nome con spazi o altri caratteri non ammessi non si trova: si dice subito,
// non quando si prova a lanciare. Vale per il nome nello strumento, poi per l'hostname, poi per il nome dell'apparato (v. hostKey).
function _hostWarn(n, b) {
    if (!b.method || b.method === 'manual' || hostKey(n)) return '';
    const shown = String(b.host || n.hostname || n.name || '').trim();
    return `<div class="bkd-name-warn" role="status"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i> ${escapeHTML(shown ? t('bkd.hostInvalid', { name: shown }) : t('bkd.hostMissing'))}</div>`;
}

// ── La sezione nella scheda ───────────────────────────────────────────
// Le impostazioni (dove vive, metodo, nome, ogni quanto, modelli) si fanno una volta: stanno chiuse sotto una riga di riepilogo.
// Restano aperte finche' l'apparato non e' configurato, e dopo che l'utente le ha aperte (per apparato, fino al ricaricamento).
const _setOpen = new Set();

/** Il giorno in cui un backup fresco diventa «in ritardo» (o in cui doveva essere rifatto). */
const _dayOf = (ms) => (Number.isFinite(ms) ? _fmt(new Date(ms).toISOString()) : '');

/** La carta «Backup»: lo stato per primo, poi l'unico pulsante che fa partire qualcosa, poi la dichiarazione a mano. */
function _stateCardHtml(n, b, s, id, runSrc) {
    const chip = _chip(s, true);
    const l1 = s.days === null ? t(s.state === 'none' ? 'bkd.card.noneHint' : 'bkd.card.neverHint') : `${_ago(s.days)} · ${_dayOf(s.at)}`;
    const l2 = s.state === 'fresh' && s.dueAt ? t('bkd.card.lateOn', { date: _dayOf(s.dueAt) }) : s.state === 'late' && s.dueAt ? t('bkd.card.wasDue', { date: _dayOf(s.dueAt) }) : '';
    const noTpl = !_hasTpl(n, 'backup');
    const run = runSrc ? `<button type="button" class="bkd-primary bkd-run" data-act="backup-run" data-node="${id}" data-source="${escapeHTML(runSrc)}" data-tip="${escapeHTML(noTpl ? t('bkd.tpl.noneTip') : t('bkd.runTip'))}"${s.running || noTpl ? ' disabled' : ''}><i class="fas fa-play" aria-hidden="true"></i> ${escapeHTML(t('bkd.runShort'))}</button>` : '';
    return `<div class="bkd-card bkd-card-state">`
        + `<div class="bkd-card-title ${escapeHTML(s.state === 'none' ? 'none' : chip.cls)}"><span class="bkd-dot" aria-hidden="true"></span>${escapeHTML(chip.text)}</div>`
        + `<div class="bkd-card-line">${escapeHTML(l1)}${_badge(s)}</div>`
        + (l2 ? `<div class="bkd-sub">${escapeHTML(l2)}</div>` : '')
        + run
        + `<button type="button" class="bkd-link" data-act="backup-mark-now" data-node="${id}" data-tip="${escapeHTML(t('backup.markNowTip'))}">${escapeHTML(t('bkd.card.markNow'))}</button></div>`;
}

/** Il titolo della carta «Ripristino»: provato (verde, con la data) o mai provato (ambra, col perche'). */
function _restoreTitleHtml(ts, badge) {
    return ts.tested
        ? `<div class="bkd-card-title ok"><i class="fas fa-circle-check" aria-hidden="true"></i>${escapeHTML(t('bkd.card.testedTitle', { when: _ago(ts.days) }))}${badge}</div><div class="bkd-sub">${escapeHTML(_dayOf(ts.at))}</div>`
        : `<div class="bkd-card-title late"><i class="fas fa-triangle-exclamation" aria-hidden="true"></i>${escapeHTML(t('bkd.card.neverTitle'))}</div><div class="bkd-sub">${escapeHTML(t('bkd.card.neverTested'))}</div>`;
}

/** La carta «Ripristino»: un backup mai provato e' una speranza, e si vede. */
function _restoreCardHtml(ts, canRestore, id) {
    const badge = ts.measured ? ` <span class="bkd-chip ok"><i class="fas fa-check-double" aria-hidden="true"></i> ${escapeHTML(t('bkd.testMeasured'))}</span>` : '';
    return `<div class="bkd-card bkd-card-test">${_restoreTitleHtml(ts, badge)}`
        + (canRestore ? `<button type="button" class="bkd-secondary" data-act="backup-restore-open" data-node="${id}" data-tip="${escapeHTML(t('bkr.openTip'))}"><i class="fas fa-clock-rotate-left" aria-hidden="true"></i> ${escapeHTML(t('bkr.open'))}</button>` : '')
        + `<button type="button" class="bkd-link" data-act="backup-test-now" data-node="${id}" data-tip="${escapeHTML(t('bkd.testNowTip'))}">${escapeHTML(t('bkd.card.markTested'))}</button></div>`;
}

export function backupSectionHtml(n) {
    const b = (n.backup && typeof n.backup === 'object') ? n.backup : {};
    const s = backupState(n, undefined, _obsFor(n.id));
    const ts = testState(n, undefined, _testFor(n.id));
    refreshObservations(false);
    const chip = _chip(s, false);
    const opt = (v, label) => `<option value="${escapeHTML(v)}"${(b.method || '') === v ? ' selected' : ''}>${escapeHTML(label)}</option>`;
    const open = _propsSectionIsOpen('backup');
    const id = escapeHTML(n.id);
    const runSrc = _runSource(n, b);
    const hostPh = hostKey(Object.assign({}, n, { backup: Object.assign({}, b, { host: '' }) }));
    const canRestore = isAdminAccount() && _cache.restore.includes(String(b.method || '')) && !!hostKey(n) && _hasTpl(n, 'restore') && _hasTpl(n, 'backup');
    const showTpl = !!(_cache.tcfg && _cache.tcfg.methods.includes(String(b.method || '')) && isAdminAccount());
    const every = b.everyDays ? escapeHTML(b.everyDays) : '';
    const warn = _hostWarn(n, b);
    if (!b.method || warn) _setOpen.add(String(n.id));       // da configurare, o con un nome da correggere: le impostazioni si vedono
    const setOpen = _setOpen.has(String(n.id));
    const recap = b.method ? [_methodName(b.method), b.method === 'manual' ? '' : (b.host || hostPh), t('bkd.set.days', { n: b.everyDays || DEFAULT_DAYS })].filter(Boolean).join(' · ') : t('bkd.set.todo');
    const settings = `<details class="bkd-set"${setOpen ? ' open' : ''} data-toggle="backup-set" data-node="${id}"><summary class="bkd-set-head"><span class="bkd-set-title">${escapeHTML(t('bkd.set.title'))}</span><span class="bkd-set-recap">${escapeHTML(recap)}</span><i class="fas fa-chevron-down props-collapsible-chevron" aria-hidden="true"></i></summary><div class="bkd-set-body">`
        + `<div class="prop-group"><label>${escapeHTML(t('backup.ref'))}</label><input value="${escapeHTML(b.ref || '')}" placeholder="${escapeHTML(t('backup.refPlaceholder'))}" data-tip="${escapeHTML(t('backup.refTip'))}" data-change="backup-ref" data-node="${id}"></div>`
        + `<div class="prop-group"><label>${escapeHTML(t('backup.method'))}</label><select data-change="backup-method" data-node="${id}" data-no-manual="1">${opt('', t('o.sepNone'))}${METHODS.map((m) => opt(m, _methodName(m))).join('')}</select></div>`
        + `<div class="prop-group"><label>${escapeHTML(b.method === 'ansible' ? t('bkd.host.ansible') : t('bkd.host'))}</label><input value="${escapeHTML(b.host || '')}" maxlength="60" data-tip="${escapeHTML(t('bkd.hostTip'))}" data-change="backup-host" data-node="${id}">${!b.host && hostPh ? `<div class="bkd-sub bkd-host-default">${escapeHTML(t('bkd.hostDefault', { name: hostPh }))}</div>` : ''}${warn}</div>`
        + (showTpl ? _tplBlockHtml(n, b, id) : '')
        + `<div class="prop-group bkd-every"><label>${escapeHTML(t('bkd.everyBefore'))}</label><input type="number" min="1" max="365" step="1" class="bkd-days" value="${every}" placeholder="${escapeHTML(DEFAULT_DAYS)}" data-tip="${escapeHTML(t('bkd.everyTip'))}" data-change="backup-every" data-node="${id}"> <span>${escapeHTML(t('bkd.everyUnit'))}</span></div>`
        + `</div></details>`;
    return `<details class="props-collapsible props-secondary" ${open ? 'open' : ''} data-toggle="props-section" data-section="backup"><summary class="props-collapsible-head"><span><i class="fas fa-database"></i> ${escapeHTML(t('sec.backup'))}</span>`
        + `<span class="props-collapsible-preview"><span class="bkd-chip ${escapeHTML(chip.cls)}">${escapeHTML(chip.text)}</span></span><i class="fas fa-chevron-down props-collapsible-chevron"></i></summary><div class="props-collapsible-body bkd-body">`
        + _stateCardHtml(n, b, s, id, runSrc)
        + (s.state === 'none' ? '' : _restoreCardHtml(ts, canRestore, id))      // senza backup non c'e' niente da provare a rimettere
        + settings
        + `</div></details>`;
}

// ── La pagina del progetto ────────────────────────────────────────────
function _sheetHtml(sheet) {   // `sheet` viene da backupSheet(state, now, osservazioni)
    if (!sheet.total) return `<div class="drift-allok" style="background:none;border-color:var(--hairline);color:var(--text-muted)">${escapeHTML(t('bkd.empty'))}</div>`;
    const c = sheet.counts;
    const sum = ['none', 'failed', 'never', 'late', 'fresh'].filter((k) => c[k]).map((k) => `<span class="bkd-chip ${k === 'late' ? 'late' : k === 'fresh' ? 'ok' : k === 'never' ? 'none' : 'bad'}">${escapeHTML(c[k])} · ${escapeHTML(t('bkd.state.' + k))}</span>`).join(' ');
    const rows = sheet.rows.map((r) => {
        const chip = _chip(r, false);
        const last = r.days === null ? '—' : _ago(r.days);
        const lastSrc = r.running ? `<div class="bkd-where"><i class="fas fa-spinner fa-spin"></i> ${escapeHTML(t('bkd.running'))}</div>` : r.days === null || !r.source ? '' : `<div class="bkd-where"><i class="fas ${escapeHTML(_srcIcon(r.source))}"></i> ${escapeHTML(_srcLabel(r.source))}</div>`;
        const test = r.state === 'none' ? '—' : (r.tested ? _ago(r.testDays) : t('bkd.never'));
        const testSrc = r.state !== 'none' && r.tested && r.testMeasured ? `<div class="bkd-where"><i class="fas fa-check-double"></i> ${escapeHTML(t('bkd.testMeasured'))}</div>` : '';
        return `<tr><td><b>${escapeHTML(r.name)}</b>${r.where ? `<div class="bkd-where">${escapeHTML(r.where)}</div>` : ''}</td><td>${escapeHTML(_methodName(r.method))}</td>`
            + `<td><span class="bkd-chip ${escapeHTML(chip.cls)}">${escapeHTML(chip.text)}</span></td><td>${escapeHTML(last)}${lastSrc}</td><td${r.state !== 'none' && !r.tested ? ' class="bkd-warn"' : ''}>${escapeHTML(test)}${testSrc}</td></tr>`;
    }).join('');
    const th = ['device', 'method', 'state', 'last', 'test'].map((k) => `<th>${escapeHTML(t('bkd.col.' + k))}</th>`).join('');
    return `<div class="bkd-sum">${sum}</div><table class="bkd-table"><thead><tr>${th}</tr></thead><tbody>${rows}</tbody></table>`
        + `<div class="bkd-note">${escapeHTML(sheet.untested ? t('bkd.untested', { n: sheet.untested }) + ' ' : '')}${escapeHTML(t('bkd.note'))}</div>`;
}

function _overlay() {
    let ov = document.getElementById('bkd-overlay');
    if (!ov) {
        ov = document.createElement('div');
        ov.id = 'bkd-overlay';
        ov.className = 'drift-overlay';
        ov.innerHTML = `<div class="drift-modal sup-modal"><div class="drift-head"><span><i class="fas fa-database"></i> ${escapeHTML(t('bkd.title'))}</span><span class="sup-actions no-print">`
            + `<button type="button" class="toolbar-btn" data-act="backup-sheet-print"><i class="fas fa-print"></i> ${escapeHTML(t('support.print'))}</button>`
            + `<button type="button" class="toolbar-btn" data-act="backup-sheet-close" aria-label="${escapeHTML(t('common.close'))}"><i class="fas fa-times"></i></button></span></div>`
            + `<div class="drift-body"><div class="drift-summary">${escapeHTML(t('bkd.sheetHint'))}</div><div id="bkd-body"></div></div></div>`;
        document.body.appendChild(ov);
        ov.addEventListener('mousedown', (e) => { if (e.target === ov) _close(); });
        window.addEventListener('afterprint', () => document.body.classList.remove('bkd-printing'));
    }
    return ov;
}
function _close() { const ov = document.getElementById('bkd-overlay'); if (ov) ov.style.display = 'none'; }

export function openBackupSheet() {
    const ov = _overlay();
    ov.style.display = 'flex';
    const draw = () => { const body = document.getElementById('bkd-body'); if (body && ov.style.display !== 'none') body.innerHTML = _sheetHtml(backupSheet(store.state, undefined, _cache.pid === store.currentProjectId ? _cache.obs : undefined, _cache.pid === store.currentProjectId ? _cache.tests : undefined)); };
    draw();
    refreshObservations(true).then(draw);
}

// ── «Esegui backup ora» ─────────────────────────────────────────────────
let _pollTimer = null;
/** Dopo il lancio: si rilegge ogni 5 secondi finche' non e' piu' «in corso» (al massimo cinque minuti). */
function _poll(nodeId, n) {
    clearTimeout(_pollTimer);
    if (n > 60) return;
    _pollTimer = setTimeout(async () => {
        await refreshObservations(true);
        const o = _obsFor(nodeId) || {};
        if (Object.values(o).some((x) => x && x.status === 'running')) _poll(nodeId, n + 1);
    }, 5000);
}
async function _run(nodeId, source) {
    const pid = store.currentProjectId;
    if (pid == null || !nodeId || !source) return;
    let r, b = null;
    try {
        r = await fetch('/api/projects/' + encodeURIComponent(pid) + '/device-backup/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ node: nodeId, source }) });
        b = await r.json().catch(() => null);
    } catch (_) { r = null; }
    if (!r || !r.ok || !b || !b.ok) {
        const k = b && b.code ? 'bkd.run.err.' + b.code : '';
        const txt = k ? t(k) : '';
        showAlert((txt && txt !== k) ? txt : t('bkd.run.err.generic', { status: r ? r.status : '?' }));
        return;
    }
    await refreshObservations(true);
    _poll(nodeId, 0);
}

registerToggleActions({
    'backup-set': (el) => { if (el.open) _setOpen.add(String(el.dataset.node)); else _setOpen.delete(String(el.dataset.node)); },
});
registerClickActions({
    'backup-run': (el) => { _run(el.dataset.node, el.dataset.source); },
    'backup-sheet-open': () => openBackupSheet(),
    'backup-sheet-close': () => _close(),
    'backup-sheet-print': () => { document.body.classList.add('bkd-printing'); window.print(); },
});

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
import { registerClickActions } from './app-delegation.js';
import { _propsSectionIsOpen } from './app-properties.js';
import { backupState, testState, backupSheet, DEFAULT_DAYS } from '../lib/device-backup.js';

const METHODS = ['ansible', 'rancid', 'oxidized', 'git', 'manual'];
const _methodName = (m) => (m === 'manual' ? t('backup.methodManual') : (METHODS.includes(m) ? { ansible: 'Ansible', rancid: 'RANCID', oxidized: 'Oxidized', git: 'Git' }[m] : '—'));
const _fmt = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString(getLang()); };

/** «oggi» · «ieri» · «12 giorni fa» */
function _ago(days) { return days === 0 ? t('bkd.today') : days === 1 ? t('bkd.yesterday') : t('bkd.daysAgo', { n: days }); }

/** Il bollino dello stato: testo e classe. */
function _chip(s, long) {
    if (s.state === 'late') return { cls: 'late', text: long ? t('bkd.lateLong', { n: s.overdue }) : t('bkd.late', { n: s.overdue }) };
    return { cls: s.state === 'fresh' ? 'ok' : s.state === 'never' ? 'none' : 'bad', text: t('bkd.state.' + s.state) };   // «Non riuscito» e «Nessun backup»: rosso
}

// ── La sezione nella scheda ───────────────────────────────────────────
export function backupSectionHtml(n) {
    const b = (n.backup && typeof n.backup === 'object') ? n.backup : {};
    const s = backupState(n);
    const ts = testState(n);
    const chip = _chip(s, false);
    const opt = (v, label) => `<option value="${escapeHTML(v)}"${(b.method || '') === v ? ' selected' : ''}>${escapeHTML(label)}</option>`;
    const open = _propsSectionIsOpen('backup');
    const id = escapeHTML(n.id);
    const last = s.days === null ? t('backup.never') : `${_fmt(b.at)} · ${_ago(s.days)}`;
    const tested = ts.tested ? `${_fmt(b.testedAt)} · ${_ago(ts.days)}` : t('bkd.never');
    const every = b.everyDays ? escapeHTML(b.everyDays) : '';
    return `<details class="props-collapsible props-secondary" ${open ? 'open' : ''} data-toggle="props-section" data-section="backup"><summary class="props-collapsible-head"><span><i class="fas fa-database"></i> ${escapeHTML(t('sec.backup'))}</span>`
        + `<span class="props-collapsible-preview"><span class="bkd-chip ${escapeHTML(chip.cls)}">${escapeHTML(chip.text)}</span></span><i class="fas fa-chevron-down props-collapsible-chevron"></i></summary><div class="props-collapsible-body">`
        + `<div class="prop-group"><label>${escapeHTML(t('backup.ref'))}</label><input value="${escapeHTML(b.ref || '')}" placeholder="${escapeHTML(t('backup.refPlaceholder'))}" data-tip="${escapeHTML(t('backup.refTip'))}" data-change="backup-ref" data-node="${id}"></div>`
        + `<div class="prop-group"><label>${escapeHTML(t('backup.method'))}</label><select data-change="backup-method" data-node="${id}" data-no-manual="1">${opt('', t('o.sepNone'))}${METHODS.map((m) => opt(m, _methodName(m))).join('')}</select></div>`
        + `<div class="prop-group"><label>${escapeHTML(t('bkd.every'))}</label><div class="bkd-line"><input type="number" min="1" max="365" step="1" class="bkd-days" value="${every}" placeholder="${escapeHTML(DEFAULT_DAYS)}" data-tip="${escapeHTML(t('bkd.everyTip'))}" data-change="backup-every" data-node="${id}"> <span>${escapeHTML(t('bkd.everyUnit'))}</span></div></div>`
        + `<div class="prop-group"><label>${escapeHTML(t('backup.last'))}</label><div class="bkd-line"><span class="bkd-val">${escapeHTML(last)}</span><button type="button" class="toolbar-btn bkd-btn" data-act="backup-mark-now" data-node="${id}" data-tip="${escapeHTML(t('backup.markNowTip'))}"><i class="fas fa-check"></i> ${escapeHTML(t('backup.markNow'))}</button></div></div>`
        + `<div class="prop-group"><label>${escapeHTML(t('bkd.tested'))}</label><div class="bkd-line"><span class="bkd-val${ts.tested ? '' : ' muted'}">${escapeHTML(tested)}</span><button type="button" class="toolbar-btn bkd-btn" data-act="backup-test-now" data-node="${id}" data-tip="${escapeHTML(t('bkd.testNowTip'))}"><i class="fas fa-rotate-left"></i> ${escapeHTML(t('bkd.testNow'))}</button></div></div>`
        + `</div></details>`;
}

// ── La pagina del progetto ────────────────────────────────────────────
function _sheetHtml(sheet) {
    if (!sheet.total) return `<div class="drift-allok" style="background:none;border-color:var(--hairline);color:var(--text-muted)">${escapeHTML(t('bkd.empty'))}</div>`;
    const c = sheet.counts;
    const sum = ['none', 'failed', 'never', 'late', 'fresh'].filter((k) => c[k]).map((k) => `<span class="bkd-chip ${k === 'late' ? 'late' : k === 'fresh' ? 'ok' : k === 'never' ? 'none' : 'bad'}">${escapeHTML(c[k])} · ${escapeHTML(t('bkd.state.' + k))}</span>`).join(' ');
    const rows = sheet.rows.map((r) => {
        const chip = _chip(r, false);
        const last = r.days === null ? '—' : _ago(r.days);
        const test = r.state === 'none' ? '—' : (r.tested ? _ago(r.testDays) : t('bkd.never'));
        return `<tr><td><b>${escapeHTML(r.name)}</b>${r.where ? `<div class="bkd-where">${escapeHTML(r.where)}</div>` : ''}</td><td>${escapeHTML(_methodName(r.method))}</td>`
            + `<td><span class="bkd-chip ${escapeHTML(chip.cls)}">${escapeHTML(chip.text)}</span></td><td>${escapeHTML(last)}</td><td${r.state !== 'none' && !r.tested ? ' class="bkd-warn"' : ''}>${escapeHTML(test)}</td></tr>`;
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
    document.getElementById('bkd-body').innerHTML = _sheetHtml(backupSheet(store.state));
}

registerClickActions({
    'backup-sheet-open': () => openBackupSheet(),
    'backup-sheet-close': () => _close(),
    'backup-sheet-print': () => { document.body.classList.add('bkd-printing'); window.print(); },
});

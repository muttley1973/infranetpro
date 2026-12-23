// ============================================================
// RIPRISTINO DI UN APPARATO — la finestra «Ripristina…» (solo amministratore)  [modulo ESM]
// ============================================================
// Tre passi e un'esecuzione, nell'ordine in cui il SERVER li pretende (server/device-backup-restore.js: qui si mostra, la' si decide):
//   1 · Versione   — i file della cartella dei backup (mai testo libero);
//   2 · Prova a secco — lo strumento esegue il modello in modalita' di controllo: dice se partirebbe, senza scrivere;
//   3 · Conferma   — si sceglie, in un menu con tutti gli apparati del progetto, quello che si ripristina (nessuno e' gia' scelto);
//   poi: backup di sicurezza (se non riesce, non si procede) → ripristino → l'esito. «E' una prova»: se riesce, la prova di ripristino si scrive da sola.
// Il pulsante «Ripristina…» sta nella scheda dell'apparato (src/app-device-backup.js). Io non lancio mai un ripristino vero sulla rete reale: lo premi tu.
// ============================================================
import { t, getLang } from './_bridge.js';
import { store } from './store.js';
import { registerClickActions, registerChangeActions } from './app-delegation.js';
import { refreshObservations, restoreTestOf } from './app-device-backup.js';

const $ = (id) => document.getElementById(id);
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
const _icon = (c) => _el('i', 'fas ' + c);

let _s = null;
let _timer = null;

const _hm = (ms) => { const d = new Date(ms); return isNaN(d) ? '' : d.toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit' }); };
const _kb = (n) => (n < 1024 ? n + ' B' : (n / 1024).toFixed(1) + ' kB');
const _day = (ms) => { const d = Math.floor((Date.now() - ms) / 86400000); return new Date(ms).toLocaleDateString(getLang()) + ' · ' + (d <= 0 ? t('bkd.today') : d === 1 ? t('bkd.yesterday') : t('bkd.daysAgo', { n: d })); };
function _errText(code, status) {
    const k = code ? 'bkr.err.' + code : '';
    const txt = k ? t(k) : '';
    return (txt && txt !== k) ? txt : t('bkr.err.generic', { status: status || '?' });
}
async function _json(method, url, body) {
    const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const b = await r.json().catch(() => null);
    return { status: r.status, ok: r.ok && !!b && b.ok !== false, body: b };
}
const _base = () => '/api/projects/' + encodeURIComponent(store.currentProjectId) + '/device-backup/restore/';
const _node = () => (store.state.nodes || []).find((n) => String(n.id) === String(_s.nodeId));

function _overlay() {
    let ov = $('bkr-overlay');
    if (!ov) {
        ov = _el('div', 'drift-overlay'); ov.id = 'bkr-overlay';
        document.body.appendChild(ov);
        ov.addEventListener('mousedown', (e) => { if (e.target === ov) _close(); });
    }
    return ov;
}
function _close() { clearTimeout(_timer); const ov = $('bkr-overlay'); if (ov) ov.style.display = 'none'; _s = null; }

/** Gli apparati del progetto per il menu di conferma: tutti quelli con un nome, per nome; nessuno scelto. */
function _devices() {
    const racks = new Map(((store.state.racks) || []).map((r) => [r.id, r.name || r.id]));
    return (store.state.nodes || []).filter((n) => n && n.name && !n.isVm).map((n) => ({ id: String(n.id), label: String(n.name) + (n.rackId ? ' · ' + (racks.get(n.rackId) || n.rackId) + (n.rackU ? ' · U' + n.rackU : '') : '') }))
        .sort((a, b) => a.label.localeCompare(b.label));
}

const _canGo = () => !!(_s && _s.file && _s.dry.state === 'ok' && _s.dry.file === _s.file && _s.confirm === String(_s.nodeId) && !(_s.job && _s.job.state === 'running') && !_s.job);

function _draw() {
    const ov = _overlay();
    if (!_s) return;
    ov.style.display = 'flex';
    const n = _node();
    const focusId = document.activeElement && document.activeElement.id;
    const modal = _el('div', 'drift-modal sup-modal'); modal.style.width = 'min(640px,94vw)';
    const head = _el('div', 'drift-head');
    const title = _el('span'); title.append(_icon('fa-clock-rotate-left'), document.createTextNode(' ' + t('bkr.title', { name: n ? n.name : '' })));
    const x = _el('button', 'toolbar-btn'); x.type = 'button'; x.dataset.act = 'bkr-close'; x.setAttribute('aria-label', t('common.close')); x.appendChild(_icon('fa-times'));
    head.append(title, x);
    const body = _el('div', 'drift-body');
    const warn = _el('div', 'drift-summary'); warn.style.color = '#e3b341'; warn.append(_icon('fa-triangle-exclamation'), document.createTextNode(' ' + t('bkr.warn')));
    body.appendChild(warn);
    // mai provato su QUESTO apparato: lo si dice, senza impedire niente (la prova la fa chi lo sa, con «È una prova»)
    const tst = restoreTestOf(_s.nodeId);
    if (tst && !tst.tested) { const nt = _el('div', 'drift-summary bkr-never'); nt.setAttribute('role', 'status'); nt.append(_icon('fa-circle-info'), document.createTextNode(' ' + t('bkr.neverTested'))); body.appendChild(nt); }

    // 1 · versione
    const h1 = _el('h4', '', t('bkr.s1') + ' '); h1.style.cssText = 'margin:10px 0 6px;font-size:var(--fs-sm)'; const n1 = _el('span', 'bkd-where', t('bkr.s1note')); n1.style.fontWeight = '400'; h1.appendChild(n1);
    body.appendChild(h1);
    if (_s.loading) body.appendChild(_el('div', 'bkd-where', t('bkr.loading')));
    else if (_s.error) body.appendChild(_el('div', 'um-msg err', _s.error));
    else if (!_s.versions.length) body.appendChild(_el('div', 'bkd-where', t('bkr.noVersions')));
    else {
        const box = _el('div'); box.style.cssText = 'border:1px solid var(--panel-border);border-radius:6px';
        for (const v of _s.versions) {
            const row = _el('label'); row.style.cssText = 'display:flex;gap:10px;align-items:center;padding:6px 10px;border-bottom:1px solid var(--panel-border);cursor:pointer';
            const r = document.createElement('input'); r.type = 'radio'; r.name = 'bkr-file'; r.value = v.name; r.checked = v.name === _s.file; r.disabled = !!_s.job; r.dataset.change = 'bkr-file';
            const nm = _el('span'); nm.style.flex = '1'; nm.appendChild(_el('b', '', v.name));
            row.append(r, nm, _el('span', 'bkd-where', _day(v.at)), _el('span', 'bkd-where', _kb(v.size)));
            box.appendChild(row);
        }
        body.appendChild(box);
    }

    // 2 · prova a secco
    const h2 = _el('h4', '', t('bkr.s2')); h2.style.cssText = 'margin:12px 0 6px;font-size:var(--fs-sm)'; body.appendChild(h2);
    const dl = _el('div', 'bkd-line'); dl.style.flexWrap = 'wrap';
    const dryBtn = _el('button', 'toolbar-btn'); dryBtn.type = 'button'; dryBtn.dataset.act = 'bkr-dry'; dryBtn.disabled = !_s.file || _s.dry.state === 'running' || !!_s.job;
    dryBtn.append(_icon(_s.dry.state === 'running' ? 'fa-spinner fa-spin' : 'fa-vial'), document.createTextNode(' ' + t('bkr.dryBtn')));
    dl.appendChild(dryBtn);
    if (_s.dry.state === 'ok' && _s.dry.file === _s.file) { const c = _el('span', 'bkd-chip ok'); c.append(_icon('fa-check'), document.createTextNode(' ' + t('bkr.dryOk', { when: _hm(_s.dry.at) }))); dl.appendChild(c); }
    else if (_s.dry.state === 'fail') { dl.appendChild(_el('span', 'bkd-chip bad', _errText(_s.dry.code))); }
    dl.appendChild(_el('span', 'bkd-where', t('bkr.dryNote')));
    body.appendChild(dl);

    // 3 · conferma
    const h3 = _el('h4', '', t('bkr.s3')); h3.style.cssText = 'margin:12px 0 6px;font-size:var(--fs-sm)'; body.appendChild(h3);
    const cf = _el('div', 'um-row'); cf.style.cssText = 'flex-direction:column;align-items:stretch;gap:4px';
    const lab = _el('label', '', t('bkr.confirmLabel')); lab.htmlFor = 'bkr-confirm';
    const sel = document.createElement('select'); sel.id = 'bkr-confirm'; sel.dataset.change = 'bkr-confirm'; sel.style.maxWidth = '380px'; sel.disabled = !!_s.job;
    const ph = document.createElement('option'); ph.value = ''; ph.textContent = t('bkr.confirmPick'); sel.appendChild(ph);
    for (const d of _devices()) { const o = document.createElement('option'); o.value = d.id; o.textContent = d.label; if (d.id === _s.confirm) o.selected = true; sel.appendChild(o); }
    cf.append(lab, sel, _el('small', 'bkd-where', t('bkr.confirmNote')));
    body.appendChild(cf);
    const tl = _el('label'); tl.style.cssText = 'display:flex;gap:8px;align-items:flex-start;margin:8px 0';
    const tc = document.createElement('input'); tc.type = 'checkbox'; tc.id = 'bkr-test'; tc.checked = _s.isTest; tc.disabled = !!_s.job; tc.dataset.change = 'bkr-test';
    const tt = _el('span'); tt.textContent = t('bkr.test');
    tl.append(tc, tt); body.appendChild(tl);

    // esecuzione
    if (_s.job) {
        const j = _s.job;
        const box = _el('div'); box.style.cssText = 'border:1px solid var(--panel-border);border-radius:6px;padding:8px 10px;margin:8px 0';
        const l1 = _el('div', 'bkd-line');
        const sc = _el('span', 'bkd-chip ' + (j.safety === 'success' ? 'ok' : j.safety === 'failed' ? 'bad' : 'run'));
        sc.append(_icon(j.safety === 'success' ? 'fa-check' : j.safety === 'failed' ? 'fa-xmark' : 'fa-spinner fa-spin'), document.createTextNode(' ' + t('bkr.safety')));
        l1.append(sc, _el('span', 'bkd-where', j.safety === 'success' ? t('bkr.safetyDone') : j.safety === 'failed' ? '' : t('bkr.running')));
        box.appendChild(l1);
        if (j.phase === 'restore' || j.step) {
            const l2 = _el('div', 'bkd-line'); l2.style.marginTop = '6px';
            const rc = _el('span', 'bkd-chip ' + (j.step === 'success' ? 'ok' : j.step === 'failed' ? 'bad' : 'run'));
            rc.append(_icon(j.step === 'success' ? 'fa-check' : j.step === 'failed' ? 'fa-xmark' : 'fa-spinner fa-spin'), document.createTextNode(' ' + (j.step === 'success' ? t('bkr.restoreDone') : j.step === 'failed' ? t('bkr.restoreFailed') : t('bkr.restoring'))));
            l2.append(rc, _el('span', 'bkd-where', t('bkr.from', { file: j.file })));
            box.appendChild(l2);
        }
        body.appendChild(box);
        if (j.state === 'success') body.appendChild(_el('div', 'um-msg ok', t('bkr.ok') + (j.isTest ? ' ' + t('bkr.okTest') : '')));
        if (j.state === 'failed') body.appendChild(_el('div', 'um-msg err', _errText(j.code)));
    } else if (_s.startError) body.appendChild(_el('div', 'um-msg err', _s.startError));

    const foot = _el('div', 'bkd-line'); foot.style.cssText = 'justify-content:flex-end;margin-top:8px';
    const running = !!(_s.job && _s.job.state === 'running');
    const cancel = _el('button', 'toolbar-btn'); cancel.type = 'button'; cancel.dataset.act = 'bkr-close'; cancel.textContent = _s.job && !running ? t('bkr.close') : t('bkr.cancel');
    foot.appendChild(cancel);
    if (!_s.job || running) {
        const go = _el('button', 'toolbar-btn'); go.type = 'button'; go.dataset.act = 'bkr-go'; go.disabled = !_canGo();
        go.style.cssText = _canGo() ? 'background:var(--fault-color);color:#fff' : 'opacity:.5';
        go.append(_icon('fa-clock-rotate-left'), document.createTextNode(' ' + t('bkr.go')));
        foot.appendChild(go);
    }
    body.appendChild(foot);
    modal.append(head, body);
    ov.replaceChildren(modal);
    if (focusId) { const f = $(focusId); if (f && f.focus) f.focus(); }
}

async function _loadVersions() {
    _s.loading = true; _s.error = ''; _draw();
    try {
        const r = await _json('GET', _base() + 'versions?node=' + encodeURIComponent(_s.nodeId));
        if (!_s) return;
        if (!r.ok) _s.error = _errText(r.body && r.body.code, r.status);
        else { _s.versions = r.body.versions || []; if (_s.versions.length) _s.file = _s.versions[0].name; }
    } catch (_) { if (_s) _s.error = _errText('', 0); }
    if (_s) { _s.loading = false; _draw(); }
}

/** Segue un lavoro del server finche' non e' finito. `onTick(job)` ridisegna. */
function _follow(jobId, onTick, done) {
    clearTimeout(_timer);
    const step = async () => {
        if (!_s) return;
        try {
            const r = await _json('GET', _base() + 'jobs/' + encodeURIComponent(jobId));
            if (!_s) return;
            if (r.ok && r.body.job) { onTick(r.body.job); if (r.body.job.state !== 'running') { done(r.body.job); return; } }
            else if (r.status === 404) { done({ state: 'failed', code: 'no-job' }); return; }
        } catch (_) { /* si riprova */ }
        _timer = setTimeout(step, 1500);
    };
    _timer = setTimeout(step, 600);
}

async function _dry() {
    if (!_s || !_s.file) return;
    const file = _s.file;
    _s.dry = { state: 'running', file }; _s.startError = ''; _draw();
    try {
        const r = await _json('POST', _base() + 'dry', { node: String(_s.nodeId), file });
        if (!_s) return;
        if (!r.ok) { _s.dry = { state: 'fail', file, code: r.body && r.body.code }; _draw(); return; }
        _follow(r.body.job.id, () => {}, (job) => {
            if (!_s) return;
            _s.dry = job.state === 'success' ? { state: 'ok', file, at: job.endedAt || Date.now() } : { state: 'fail', file, code: job.code || 'dry-failed' };
            _draw();
        });
    } catch (_) { if (_s) { _s.dry = { state: 'fail', file, code: '' }; _draw(); } }
}

async function _go() {
    if (!_canGo()) return;
    _s.startError = '';
    try {
        const r = await _json('POST', _base() + 'start', { node: String(_s.nodeId), file: _s.file, confirm: _s.confirm, isTest: _s.isTest });
        if (!_s) return;
        if (!r.ok) { _s.startError = _errText(r.body && r.body.code, r.status); _draw(); return; }
        _s.job = r.body.job; _draw();
        _follow(r.body.job.id, (job) => { if (_s) { _s.job = job; _draw(); } }, (job) => { if (_s) { _s.job = job; _draw(); } refreshObservations(true); });
    } catch (_) { if (_s) { _s.startError = _errText('', 0); _draw(); } }
}

/** Apre la finestra per un apparato. */
export function openRestore(nodeId) {
    _s = { nodeId: String(nodeId), versions: [], file: '', loading: true, error: '', dry: { state: 'idle' }, confirm: '', isTest: false, job: null, startError: '' };
    _draw();
    _loadVersions();
}

registerClickActions({
    'backup-restore-open': (el) => openRestore(el.dataset.node),
    'bkr-close': () => _close(),
    'bkr-dry': () => { _dry(); },
    'bkr-go': () => { _go(); },
});
registerChangeActions({
    'bkr-file': (el) => { if (_s) { _s.file = el.value; _s.dry = { state: 'idle' }; _draw(); } },
    'bkr-confirm': (el) => { if (_s) { _s.confirm = el.value; _draw(); } },
    'bkr-test': (el) => { if (_s) { _s.isTest = !!el.checked; _draw(); } },
});

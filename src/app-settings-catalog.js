// ============================================================
// IMPOSTAZIONI › CATALOGO HARDWARE — il catalogo CC0 dei modelli (la libreria della comunita' NetBox) e DA DOVE si scarica.
//
// Il catalogo e' dell'INSTALLAZIONE, non del progetto: lo gestisce l'amministratore, qui. Due blocchi:
//  · lo STATO (versione, conteggi) e i tre comandi — controlla, vedi le differenze, aggiorna — che prima stavano nascosti nella finestra
//    NetBox (stesse rotte, `/api/integrations/dcim/catalog…`, stesso avviso di fine lavoro);
//  · la SORGENTE: un repository git (con un ramo facoltativo) oppure una cartella locale, salvata nelle impostazioni
//    (`PUT /api/settings/catalog`) e usata dai prossimi aggiornamenti. Niente nome utente e password dentro l'indirizzo: non si salvano.
// La finestra NetBox e il selettore dei modelli non hanno piu' i comandi: rimandano qui (azione `catalog-manage`, in app-settings.js).
// ============================================================
import { t } from './_bridge.js';
import { registerClickActions, registerChangeActions } from './app-delegation.js';

const API = '/api/integrations/dcim';
const $ = (id) => document.getElementById(id);
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

let _status = null;       // lo stato del catalogo come lo dice il server (manifest), o { available:false }
let _source = null;       // la sorgente salvata: { mode, sourceUrl, ref, localDir, defaultSource }
let _busy = '';           // 'check' | 'update' | 'save' mentre lavora

async function _json(url, opts) {
    const r = await fetch(url, opts);
    let body = null; try { body = await r.json(); } catch (_) { /* senza corpo */ }
    return { ok: r.ok, status: r.status, body };
}
function _msg(id, text, cls) { const m = $(id); if (m) { m.textContent = text || ''; m.className = 'um-msg' + (cls ? ' ' + cls : ''); } }
function _btn(cls, icon, label, act, disabled) {
    const b = _el('button', cls); b.type = 'button'; b.dataset.act = act; if (disabled) b.disabled = true;
    b.appendChild(_el('i', 'fas ' + icon)); b.appendChild(document.createTextNode(' ')); b.appendChild(_el('span', '', label));
    return b;
}
function _field(id, label, value, placeholder, hint) {
    const w = _el('div', 'um-row'); w.style.cssText = 'flex-direction:column;align-items:stretch;gap:4px';
    const l = _el('label', '', label); l.htmlFor = id;
    const i = document.createElement('input'); i.type = 'text'; i.id = id; i.value = value || ''; i.placeholder = placeholder || ''; i.autocomplete = 'off'; i.spellcheck = false;
    i.dataset.change = 'settings-catalog-edit';
    w.appendChild(l); w.appendChild(i);
    if (hint) w.appendChild(_el('small', 'set-hint', hint));
    return w;
}

function _statusCard() {
    const card = _el('div', 'set-card');
    const head = _el('div', 'set-card-head');
    const title = _el('span', 'set-card-title');
    title.appendChild(_el('i', 'fas fa-database')); title.appendChild(document.createTextNode(' ')); title.appendChild(_el('span', '', t('integrations.catalogTitle')));
    head.appendChild(title);
    const c = _status;
    if (!c) { head.appendChild(_el('span', 'set-chip off', t('integrations.catalogLoading'))); card.appendChild(head); return card; }
    if (c.available) {
        const ref = String(c.generatedAt || '').match(/^\d{4}-\d{2}-\d{2}/)?.[0] || t('integrations.catalogLocal');
        head.appendChild(_el('span', 'set-chip ok', t('integrations.catalogVersion', { version: ref })));
        card.appendChild(head);
        card.appendChild(_el('p', 'set-intro', t('integrations.catalogStats', { canonical: c.canonicalModels || 0, runtime: c.catalogModels || 0, vendors: c.catalogVendors || 0, excluded: c.excludedModels || 0 })));
    } else {
        card.appendChild(head);
        card.appendChild(_el('p', 'set-intro', t('integrations.catalogLegacy')));
    }
    const row = _el('div', 'um-row'); row.style.cssText = 'gap:8px;flex-wrap:wrap';
    row.appendChild(_btn('um-btn', _busy === 'check' ? 'fa-spinner fa-spin' : 'fa-rotate', _busy === 'check' ? t('integrations.catalogChecking') : t('integrations.catalogCheck'), 'settings-catalog-check', !!_busy));
    if (c.available) row.appendChild(_btn('um-btn', 'fa-code-compare', t('integrations.catalogDiff'), 'settings-catalog-diff', !!_busy));
    row.appendChild(_btn('um-btn primary', _busy === 'update' ? 'fa-spinner fa-spin' : 'fa-cloud-arrow-down', _busy === 'update' ? t('integrations.catalogUpdating') : t('integrations.catalogUpdate'), 'settings-catalog-update', !!_busy));
    card.appendChild(row);
    const msg = _el('div', 'um-msg'); msg.id = 'set-catalog-msg'; msg.setAttribute('role', 'status'); card.appendChild(msg);
    card.appendChild(_el('p', 'set-hint', t('set.catalog.scope')));
    return card;
}

function _sourceCard() {
    const s = _source || { mode: 'url', sourceUrl: '', ref: '', localDir: '', defaultSource: '' };
    const card = _el('div', 'set-card');
    const head = _el('div', 'set-card-head');
    const title = _el('span', 'set-card-title');
    title.appendChild(_el('i', 'fas fa-link')); title.appendChild(document.createTextNode(' ')); title.appendChild(_el('span', '', t('set.catalog.sourceTitle')));
    head.appendChild(title); card.appendChild(head);
    card.appendChild(_el('p', 'set-intro', t('set.catalog.sourceIntro')));

    const mk = (value, label) => {
        const l = _el('label', 'set-catalog-mode'); l.style.cssText = 'display:flex;align-items:center;gap:8px;cursor:pointer;margin:4px 0';
        const r = document.createElement('input'); r.type = 'radio'; r.name = 'set-catalog-mode'; r.value = value; r.checked = s.mode === value; r.dataset.change = 'settings-catalog-mode';
        l.appendChild(r); l.appendChild(_el('span', '', label)); return l;
    };
    card.appendChild(mk('url', t('set.catalog.modeUrl')));
    const urlBox = _el('div', ''); urlBox.id = 'set-catalog-url-box'; urlBox.style.cssText = 'margin:0 0 8px 26px';
    urlBox.appendChild(_field('set-catalog-url', t('set.catalog.url'), s.sourceUrl, s.defaultSource, t('set.catalog.urlHint')));
    urlBox.appendChild(_field('set-catalog-ref', t('set.catalog.ref'), s.ref, t('set.catalog.refPh'), t('set.catalog.refHint')));
    card.appendChild(urlBox);
    card.appendChild(mk('folder', t('set.catalog.modeFolder')));
    const dirBox = _el('div', ''); dirBox.id = 'set-catalog-dir-box'; dirBox.style.cssText = 'margin:0 0 8px 26px';
    dirBox.appendChild(_field('set-catalog-dir', t('set.catalog.dir'), s.localDir, t('set.catalog.dirPh'), t('set.catalog.dirHint')));
    card.appendChild(dirBox);

    const row = _el('div', 'um-row'); row.style.cssText = 'gap:8px;flex-wrap:wrap;align-items:center';
    const save = _btn('um-btn primary', 'fa-floppy-disk', t('set.catalog.save'), 'settings-catalog-save', !!_busy); save.id = 'set-catalog-save';
    row.appendChild(save);
    row.appendChild(_btn('um-btn', 'fa-rotate-left', t('set.catalog.reset'), 'settings-catalog-reset', !!_busy));
    card.appendChild(row);
    const msg = _el('div', 'um-msg'); msg.id = 'set-catalog-src-msg'; msg.setAttribute('role', 'status'); card.appendChild(msg);
    return card;
}

function _syncMode() {
    const mode = (document.querySelector('input[name="set-catalog-mode"]:checked') || {}).value || 'url';
    for (const [box, on] of [['set-catalog-url-box', mode === 'url'], ['set-catalog-dir-box', mode === 'folder']]) {
        const b = $(box); if (!b) continue;
        b.style.opacity = on ? '' : '.5';
        for (const i of b.querySelectorAll('input')) i.disabled = !on;
    }
}

function render() {
    const box = $('set-catalog-card');
    if (!box) return;
    box.textContent = '';
    box.appendChild(_statusCard());
    box.appendChild(_sourceCard());
    _syncMode();
}

/** Si apre la scheda: stato del catalogo e sorgente salvata, riletti a ogni apertura. */
export async function loadCatalog() {
    _status = null; _source = null; render();
    const [st, se] = await Promise.all([
        _json(API + '/catalog', { headers: { Accept: 'application/json' } }).catch(() => ({ ok: false })),
        _json('/api/settings', { headers: { Accept: 'application/json' } }).catch(() => ({ ok: false })),
    ]);
    _status = st.ok && st.body ? st.body : { available: false };
    _source = se.ok && se.body && se.body.settings && se.body.settings.catalog ? se.body.settings.catalog : null;
    render();
}

async function _action(action) {
    if (_busy) return;
    _busy = action; render();
    let text, cls;
    try {
        const r = await _json(API + '/catalog/' + action, { method: 'POST', headers: { Accept: 'application/json' } });
        if (!r.ok || !r.body || !r.body.ok) throw new Error((r.body && r.body.error) || ('HTTP ' + r.status));
        _status = r.body.status || _status;
        if (action === 'update') { text = t('integrations.catalogUpdated'); cls = 'ok'; window.dispatchEvent(new Event('infranet:catalog-updated')); }
        else { text = r.body.available ? t('integrations.catalogAvailable') : t('integrations.catalogUpToDate'); cls = r.body.available ? '' : 'ok'; }
    } catch (e) { text = String((e && e.message) || e || t('integrations.catalogUpdateFail')); cls = 'err'; }
    _busy = ''; render(); _msg('set-catalog-msg', text, cls);
}

async function _diff() {
    try {
        const r = await _json(API + '/catalog/diff', { headers: { Accept: 'application/json' } });
        const counts = r.body && r.body.diff && r.body.diff.counts;
        if (!counts) return _msg('set-catalog-msg', t('integrations.catalogUpToDate'), 'ok');
        _msg('set-catalog-msg', t('integrations.catalogDiffSummary', { added: counts.added || 0, removed: counts.removed || 0, metadata: counts.metadataChanged || 0, template: counts.templateChanged || 0 }), '');
    } catch (_) { _msg('set-catalog-msg', t('integrations.catalogUpdateFail'), 'err'); }
}

async function _save(reset) {
    if (_busy) return;
    const body = reset ? { reset: true } : {
        mode: (document.querySelector('input[name="set-catalog-mode"]:checked') || {}).value || 'url',
        sourceUrl: ($('set-catalog-url') || {}).value || '',
        ref: ($('set-catalog-ref') || {}).value || '',
        localDir: ($('set-catalog-dir') || {}).value || '',
    };
    _busy = 'save'; const sb = $('set-catalog-save'); if (sb) sb.disabled = true;   // senza ridisegnare: quello che hai scritto resta
    let text, cls;
    try {
        const r = await _json('/api/settings/catalog', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (!r.ok || !r.body || !r.body.ok) {
            const key = r.body && r.body.error ? 'set.catalog.err.' + r.body.error : '';
            const msg = key && t(key) !== key ? t(key) : t('set.catalog.err.generic');
            throw new Error(msg);
        }
        _source = r.body.settings; text = reset ? t('set.catalog.resetDone') : t('set.catalog.saved'); cls = 'ok';
    } catch (e) { text = String((e && e.message) || e); cls = 'err'; }
    _busy = '';
    // un rifiuto non cancella quello che l'utente ha scritto: si ridisegna solo se e' andato a buon fine
    if (cls === 'ok') render(); else { const b = $('set-catalog-save'); if (b) b.disabled = false; }
    _msg('set-catalog-src-msg', text, cls);
}

registerClickActions({
    'settings-catalog-check': () => _action('check'),
    'settings-catalog-update': () => _action('update'),
    'settings-catalog-diff': () => _diff(),
    'settings-catalog-save': () => _save(false),
    'settings-catalog-reset': () => _save(true),
});
registerChangeActions({
    'settings-catalog-mode': () => { _syncMode(); _msg('set-catalog-src-msg', ''); },
    'settings-catalog-edit': () => _msg('set-catalog-src-msg', ''),
});

// ============================================================
// IMPOSTAZIONI › CATALOGHI — i tre cataloghi dell'installazione, una pagina sola:
//  · i MODELLI HARDWARE CC0 (la libreria della comunita' NetBox) e DA DOVE si scaricano;
//  · l'OUI dell'IEEE (dal MAC al produttore) e il PEN dell'IANA (dal numero d'impresa SNMP al produttore): data, voci, «Aggiorna da internet»,
//    «Carica da file», «Torna alla precedente» (server/catalogs.js: controlla il calo, tiene la copia, scrive in modo atomico, ricarica a caldo).
// Il resto del commento riguarda il catalogo hardware:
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
let _data = { oui: null, pen: null };    // lo stato dell'OUI e del PEN come lo dice il server
const _dataBusy = { oui: '', pen: '' };  // 'update' | 'upload' | 'restore' mentre lavora
const _pending = { oui: null, pen: null };   // l'operazione rifiutata per un calo forte: «Sostituisci comunque» la rifa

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
    urlBox.appendChild(_field('set-catalog-url', t('set.catalog.url'), s.sourceUrl || s.defaultSource, s.defaultSource, t('set.catalog.urlHint')));   // il predefinito si VEDE scritto: chi non cambia niente sa da dove scarica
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

// ── OUI e PEN ─────────────────────────────────────────────────────────────────────────────────────────────────────────
function _sectionTitle(text, icon) {
    const h = _el('h4', 'set-cat-section'); h.style.cssText = 'margin:14px 0 6px;font-size:var(--fs-sm);color:var(--text-muted);text-transform:uppercase;letter-spacing:.04em';
    if (icon) { h.appendChild(_el('i', 'fas ' + icon)); h.appendChild(document.createTextNode(' ')); }
    h.appendChild(document.createTextNode(text)); return h;
}
const _num = (n) => Number(n || 0).toLocaleString();

function _dataCard(id) {
    const d = _data[id];
    const card = _el('div', 'set-card'); card.dataset.catalog = id;
    const head = _el('div', 'set-card-head');
    const title = _el('span', 'set-card-title');
    title.appendChild(_el('i', 'fas ' + (id === 'oui' ? 'fa-ethernet' : 'fa-server'))); title.appendChild(document.createTextNode(' ')); title.appendChild(_el('span', '', t('set.cat.' + id + '.title')));
    head.appendChild(title);
    if (d && d.available) head.appendChild(_el('span', 'set-chip ' + (d.usingFactory ? 'off' : 'ok'), d.usingFactory ? t('set.cat.factory') : t('set.cat.version', { version: d.version || '—' })));
    card.appendChild(head);
    let info = t('set.cat.' + id + '.desc');
    if (d && d.available) {
        info += ' ' + t('set.cat.count', { n: _num(d.count) });
        if (id === 'oui' && d.byRegistry) info += ' (' + Object.keys(d.byRegistry).map((k) => k + ' ' + _num(d.byRegistry[k])).join(' · ') + ')';
        info += '.';
    } else if (d) info += ' ' + t('set.cat.missing');
    card.appendChild(_el('p', 'set-intro', info));
    const busy = _dataBusy[id];
    const row = _el('div', 'um-row'); row.style.cssText = 'gap:8px;flex-wrap:wrap';
    const b1 = _btn('um-btn primary', busy === 'update' ? 'fa-spinner fa-spin' : 'fa-cloud-arrow-down', busy === 'update' ? t('set.cat.updating') : t('set.cat.update'), 'settings-cat-update', !!busy || !d); b1.dataset.id = id; row.appendChild(b1);
    const b2 = _btn('um-btn', busy === 'upload' ? 'fa-spinner fa-spin' : 'fa-file-arrow-up', t('set.cat.upload'), 'settings-cat-pick', !!busy || !d); b2.dataset.id = id; row.appendChild(b2);
    const b3 = _btn('um-btn', 'fa-rotate-left', t('set.cat.restore'), 'settings-cat-restore', !!busy || !d || !d.hasPrevious); b3.dataset.id = id;
    if (d && d.hasPrevious) b3.title = t('set.cat.restoreTip', { n: _num(d.previousCount) });
    row.appendChild(b3);
    const file = document.createElement('input'); file.type = 'file'; file.id = 'set-cat-file-' + id; file.hidden = true; file.accept = id === 'oui' ? '.csv,text/csv' : '.txt,text/plain,*/*'; file.multiple = id === 'oui';
    file.dataset.change = 'settings-cat-file'; file.dataset.id = id;
    row.appendChild(file);
    card.appendChild(row);
    const msg = _el('div', 'um-msg'); msg.id = 'set-cat-msg-' + id; msg.setAttribute('role', 'status'); card.appendChild(msg);
    const how = _el('small', 'set-hint', t('set.cat.' + id + '.how')); how.style.display = 'block'; how.style.marginTop = '8px'; card.appendChild(how);
    return card;
}

function _catMsg(id, text, cls, force) {
    const m = $('set-cat-msg-' + id); if (!m) return;
    m.textContent = text || ''; m.className = 'um-msg' + (cls ? ' ' + cls : '');
    if (force) {
        const b = _btn('um-btn', 'fa-triangle-exclamation', t('set.cat.force'), 'settings-cat-force'); b.dataset.id = id; b.style.marginLeft = '8px';
        m.appendChild(b);
    }
}

function _catError(id, body) {
    const code = body && body.error;
    const key = 'set.cat.err.' + code;
    return t(key, body || {}) !== key ? t(key, body || {}) : t('set.cat.err.generic');
}

async function _loadData() {
    const r = await _json('/api/settings/catalogs', { headers: { Accept: 'application/json' } }).catch(() => ({ ok: false }));
    if (r.ok && r.body && r.body.ok) { _data = { oui: r.body.oui, pen: r.body.pen }; }
}

/** Una operazione sul catalogo `id`: `kind` = update | upload | restore. `files` = [{name, text}] per upload. */
async function _dataOp(id, kind, files, force) {
    if (_dataBusy[id]) return;
    _pending[id] = null;
    _dataBusy[id] = kind; render();
    let text, cls, offerForce = false;
    try {
        const url = '/api/settings/catalogs/' + id + '/' + kind;
        const body = kind === 'restore' ? {} : (kind === 'upload' ? { files, force: !!force } : { force: !!force });
        const r = await _json(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        if (!r.ok || !r.body || !r.body.ok) {
            if (r.body && r.body.error === 'shrink') { _pending[id] = { kind, files }; offerForce = true; }
            throw new Error(_catError(id, r.body));
        }
        _data[id] = r.body.status;
        const dl = r.body.delta || { added: 0, removed: 0 };
        text = kind === 'restore' ? t('set.cat.restored', { n: _num(r.body.status.count) }) : t('set.cat.done', { n: _num(r.body.status.count), added: _num(dl.added), removed: _num(dl.removed) });
        cls = 'ok';
    } catch (e) { text = String((e && e.message) || e); cls = 'err'; }
    _dataBusy[id] = ''; render(); _catMsg(id, text, cls, offerForce);
}

async function _readFiles(input) {
    const out = [];
    for (const f of Array.from(input.files || [])) out.push({ name: f.name, text: await f.text() });
    return out;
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
    box.appendChild(_sectionTitle(t('set.cat.hwTitle'), 'fa-microchip'));
    box.appendChild(_statusCard());
    box.appendChild(_sourceCard());
    _syncMode();
    box.appendChild(_sectionTitle(t('set.cat.vendorsTitle'), 'fa-tag'));
    box.appendChild(_dataCard('oui'));
    box.appendChild(_dataCard('pen'));
}

/** Si apre la scheda: stato del catalogo e sorgente salvata, riletti a ogni apertura. */
export async function loadCatalog() {
    _status = null; _source = null; render();
    const dataLoad = _loadData();
    const [st, se] = await Promise.all([
        _json(API + '/catalog', { headers: { Accept: 'application/json' } }).catch(() => ({ ok: false })),
        _json('/api/settings', { headers: { Accept: 'application/json' } }).catch(() => ({ ok: false })),
    ]);
    _status = st.ok && st.body ? st.body : { available: false };
    _source = se.ok && se.body && se.body.settings && se.body.settings.catalog ? se.body.settings.catalog : null;
    await dataLoad;
    render();
}

// «Controlla aggiornamenti» in parole: aggiornato, oppure cosa cambia (quanti e quali modelli), oppure che cambia la revisione ma nessun modello.
function _checkText(body) {
    if (!body.available) return t('set.catalog.chkUpToDate');
    const k = body.counts;
    if (!k) return t('set.catalog.chkNoDetail') + ' ' + t('set.catalog.chkApply');
    const rows = [['added', 'set.catalog.chkAdded'], ['removed', 'set.catalog.chkRemoved'], ['metadataChanged', 'set.catalog.chkMeta'], ['templateChanged', 'set.catalog.chkTpl']];
    const lines = [];
    for (const [key, label] of rows) {
        const n = Number(k[key]) || 0; if (!n) continue;
        const names = (k.sample && k.sample[key]) || [];
        const more = n > names.length ? ' ' + t('set.catalog.chkMore', { n: n - names.length }) : '';
        lines.push('• ' + t(label) + ': ' + n + (names.length ? ' (' + names.join(', ') + more + ')' : ''));
    }
    if (!lines.length) return t('set.catalog.chkNothing');
    return [t('set.catalog.chkNew')].concat(lines, [t('set.catalog.chkApply')]).join('\n');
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
        else {
            // UN solo tasto: controlla e, se c'e' una revisione nuova, dice anche COSA cambierebbe (numeri e primi nomi)
            text = _checkText(r.body);
            cls = r.body.available ? '' : 'ok';
        }
    } catch (e) { text = String((e && e.message) || e || t('integrations.catalogUpdateFail')); cls = 'err'; }
    _busy = ''; render(); _msg('set-catalog-msg', text, cls); { const m = $('set-catalog-msg'); if (m) m.style.whiteSpace = 'pre-line'; }   // il riepilogo va a capo, una riga per categoria
}

// Se l'indirizzo e' quello predefinito si salva VUOTO: l'installazione continua a seguire il predefinito, anche se un giorno cambia.
function _urlToSave() {
    const v = String((($('set-catalog-url') || {}).value) || '').trim();
    return _source && _source.defaultSource && v === _source.defaultSource ? '' : v;
}

async function _save(reset) {
    if (_busy) return;
    const body = reset ? { reset: true } : {
        mode: (document.querySelector('input[name="set-catalog-mode"]:checked') || {}).value || 'url',
        sourceUrl: _urlToSave(),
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
    'settings-catalog-save': () => _save(false),
    'settings-catalog-reset': () => _save(true),
    'settings-cat-update': (el) => _dataOp(el.dataset.id, 'update', null, false),
    'settings-cat-pick': (el) => { const i = $('set-cat-file-' + el.dataset.id); if (i) { i.value = ''; i.click(); } },
    'settings-cat-restore': (el) => _dataOp(el.dataset.id, 'restore', null, false),
    'settings-cat-force': (el) => { const id = el.dataset.id, p = _pending[id]; if (p) _dataOp(id, p.kind, p.files, true); },
});
registerChangeActions({
    'settings-cat-file': async (el) => { const id = el.dataset.id; const files = await _readFiles(el); if (files.length) _dataOp(id, 'upload', files, false); },
    'settings-catalog-mode': () => { _syncMode(); _msg('set-catalog-src-msg', ''); },
    'settings-catalog-edit': () => _msg('set-catalog-src-msg', ''),
});

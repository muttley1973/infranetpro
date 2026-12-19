// ============================================================
// GIRO AUTOMATICO SUL SERVER — la parte che si VEDE (indicatore, proposte, impostazioni)       [livello «Presenza»]
// ============================================================
// Il server fa il giro (server/automation/*): controlla chi risponde e a quale IP, anche a browser chiuso, e prepara PROPOSTE. Qui:
//   · l'INDICATORE nella sotto-header (`autoRunEl`): dice com'e' andato l'ultimo giro e quante proposte aspettano. Un giro che non e' andato
//     bene si vede (V4); non e' un avviso della visita (quelli muoiono con la pagina): sta nel progetto e si ritrova a ogni apertura;
//   · il RIQUADRO nella Panoramica (`automationBlockEl`): le proposte da decidere, e gli ultimi giri;
//   · le IMPOSTAZIONI nel popover Automazioni (`automationMenuHtml`): acceso, ogni quanto, fascia oraria, «Esegui ora».
// Manual-first: il server NON scrive il documento. Approvare una proposta la applica QUI, sul documento vivo, con la sua fotografia di «prima»
// (obbligatoria: se non si riesce a scattare, non si applica niente), un punto di annulla, una riga nella Storia e il Salva di sempre.
// «Pre-autorizzata» (il progetto segue i dispositivi) e' un dato della proposta: la applica questo modulo all'apertura, dicendolo — mai il server.
// Solo per chi ha il permesso (lib/permissions.js, `automation.*`: di default l'amministratore); la guardia vera e' sul server.
import { store } from './store.js';
import { t, getLang } from './_bridge.js';
import { escapeHTML } from './app-util.js';
import { can } from '../lib/permissions.js';
import { chipModel } from '../lib/automation-view.js';
import { checkProposal, applyIpChange } from '../lib/ip-renew.js';
import { INTERVALS } from '../lib/automation-state.js';
import { pushHistory, markDirty, logAudit, _showToast } from './app.js';
import { renderAll } from './app-render-core.js';
import { renderSubbar } from './app-subbar.js';
import { createSnapshot } from './app-snapshots.js';
import { isReadOnly } from './app-viewer-lock.js';
import { registerClickActions, registerChangeActions } from './app-delegation.js';
import { _snmpFreshness } from './app-snmp.js';
import { renderAutomationMenu } from './app-vlan-autopoll.js';

let _data = null;        // l'ultima risposta di GET /api/projects/:id/automation
let _queue = null;       // la coda, riletta quando cambia (`queue.rev`)
let _pid = null;         // il progetto a cui si riferiscono
let _loading = false;
let _busy = false;       // un'approvazione in corso (un gesto alla volta)
let _chip = null;        // l'indicatore: lo stesso elemento a ogni ridisegno (come gli Avvisi)
const _handled = new Set();   // proposte «pre-autorizzate» gia' tentate in questa pagina: una volta sola

const _base = () => `/api/projects/${encodeURIComponent(store.currentProjectId)}/automation`;
// La guardia vera e' sul server; questo serve a NON mostrare (e non chiamare) cio' che darebbe 403.
const _allowed = (cap) => store.currentProjectId != null && !store._timeTravel
    && can(store._currentUser, cap || 'automation.view', { projectId: store.currentProjectId });
const _addrKey = () => (typeof addrKey === 'function' ? addrKey : undefined);   // lib/cidr.js e' uno <script>: global, mai importato

function _when(ms) { return ms ? _snmpFreshness(ms).txt : '—'; }
function _clock(ms, tz) {
    try { return new Intl.DateTimeFormat(getLang() === 'en' ? 'en-GB' : 'it-IT', { timeZone: tz || undefined, weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(ms)); }
    catch (_) { return new Date(ms).toISOString().slice(11, 16); }
}
const _reason = (k) => { const x = t(k); return x === k ? String(k).replace('auto.reason.', '') : x; };

// ── Caricamento ─────────────────────────────────────────────────────────────
async function _get(path) {
    const r = await fetch(_base() + path, { headers: { Accept: 'application/json' } });
    if (!r.ok) { const e = new Error('HTTP ' + r.status); e.status = r.status; throw e; }
    return r.json();
}

export async function loadAutomation() {
    if (_loading) return;
    if (!_allowed('automation.view')) { if (_data) { _data = null; _queue = null; _refreshUi(); } return; }
    const pid = store.currentProjectId;
    if (pid !== _pid) { _pid = pid; _data = null; _queue = null; _handled.clear(); }
    _loading = true;
    try {
        const d = await _get('');
        if (store.currentProjectId !== pid) return;   // nel frattempo si e' cambiato progetto
        _data = d;
        if (!_queue || (d.queue && d.queue.rev !== _queue.rev) || d.queue.open > 0) {
            const q = await _get('/queue');
            if (store.currentProjectId === pid) _queue = q.queue;
        }
    } catch (e) {
        if (e && (e.status === 403 || e.status === 404)) { _data = null; _queue = null; }   // niente permesso / progetto non salvato: non c'e' niente da dire
    } finally { _loading = false; }
    _refreshUi();
    _applyPreauthorized();
}

/** Quello che il controllo unico della barra (src/app-vlan-autopoll.js) deve sapere del giro sul server; null se la persona non lo puo' vedere. */
export function automationSummary() {
    if (!_data || !_data.config || !_allowed('automation.view')) return null;
    const srv = _data.server || {}, q = _data.queue || {};
    const on = !!_data.config.enabled && srv.enabledByEnv !== false;
    const m = chipModel(_data, Date.now());
    return { on, nextAt: on && srv.nextAt ? srv.nextAt : 0, running: !!(srv.running || (_data.state || {}).running), proposals: q.open || 0, attention: m.kind === 'attention' };
}

function _refreshUi() {
    try { document.dispatchEvent(new CustomEvent('inp:automation-changed')); } catch (_) { /* nessun documento */ }   // il controllo unico della barra si ridisegna
    try { renderSubbar(); } catch (_) { /* barra non ancora pronta */ }
    try { if (store._viewMode === 'overview' && typeof renderOverview === 'function') renderOverview(); } catch (_) { /* idem */ }
    try { const d = document.getElementById('automation-dropdown'); if (d && d.style.display === 'block') renderAutomationMenu(); } catch (_) { /* idem */ }
}

// ── L'indicatore nella sotto-header ─────────────────────────────────────────
function _el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

function _chipText(m) {
    const v = m.vars || {};
    if (m.key === 'auto.chip.failed') {
        let s = t(m.key, { outcome: t('auto.outcome.' + v.outcome), reason: _reason(v.reasonKey), when: _when(v.at) });
        if (v.streak > 1) s += ' · ' + t('auto.chip.streak', { n: v.streak });
        return s;
    }
    if (m.key === 'auto.chip.skipped') return t(m.key, { reason: _reason(v.reasonKey), when: _when(v.at) });
    if (m.key === 'auto.chip.ok') return t(m.key, { when: _when(v.at) });
    if (m.key === 'auto.chip.proposals') return t(m.key, { n: v.n });
    return t(m.key, v);
}
const _ICON = { running: 'fa-spinner fa-spin', attention: 'fa-triangle-exclamation', proposals: 'fa-list-check', info: 'fa-circle-info', ok: 'fa-server' };   // ok = la stessa icona del server nel controllo in alto

export function autoRunEl() {
    if (!_chip) {
        _chip = _el('div', 'msb-autorun');
        // Proposte e avvisi si decidono nella Panoramica; per il resto il clic apre lo stesso menu del controllo in alto.
        _chip.addEventListener('click', () => {
            if (/\bis-(proposals|attention)\b/.test(_chip.className)) { if (typeof setOverview === 'function') setOverview(true); return; }
            // Dopo il clic: il gestore «clic fuori» del menu gira su questo stesso evento e lo chiuderebbe subito.
            setTimeout(() => { const ctl = document.getElementById('autopoll-badge'); if (ctl) ctl.click(); }, 0);
        });
    }
    _chip.textContent = '';
    _chip.className = 'msb-autorun';
    const m = _allowed('automation.view') ? chipModel(_data, Date.now()) : { kind: 'none' };
    if (m.kind === 'none') { _chip.removeAttribute('title'); return _chip; }
    _chip.classList.add('is-' + m.kind);
    const ic = _el('i', 'fas ' + (_ICON[m.kind] || 'fa-robot')); ic.setAttribute('aria-hidden', 'true');
    _chip.appendChild(ic);
    _chip.appendChild(_el('span', 'msb-autorun-txt', _chipText(m)));
    const srv = (_data && _data.server) || {};
    const tip = [t('auto.chip.tip')];
    if (m.vars && m.vars.nextAt) tip.push(t('auto.menu.next') + ': ' + _clock(m.vars.nextAt, srv.tz));
    const last = _data && _data.state && _data.state.lastRun;
    if (last && last.detail) tip.push(last.detail);
    _chip.title = tip.join('\n');
    return _chip;
}

// ── Applicare una proposta (sul documento vivo) ─────────────────────────────
async function _resolve(id, status) {
    const r = await fetch(`${_base()}/queue/${encodeURIComponent(id)}/resolve`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status }) });
    return r.ok;
}

const _STALE = { 'node-missing': 'auto.stale.nodeMissing', 'ip-changed': 'auto.stale.ipChanged', 'ip-taken': 'auto.stale.ipTaken', manual: 'auto.stale.manual', bad: 'auto.stale.bad' };

// Applica le proposte indicate. `auto` = pre-autorizzate (il progetto segue i dispositivi): niente decisione sugli IP fissati a mano.
async function _applyItems(items, auto) {
    if (isReadOnly() || _busy || !items.length) return 0;
    _busy = true;
    try {
        const check = (it) => checkProposal(store.state, it, { addrKey: _addrKey(), allowManual: false });
        const first = items.map(it => ({ it, c: check(it) }));
        if (!first.some(x => x.c.ok)) {
            if (!auto) _showToast(t('auto.msg.stale', { reason: t(_STALE[first[0].c.reason] || 'auto.stale.bad') }), 'warn');
            return 0;
        }
        // La fotografia di «prima» e' OBBLIGATORIA: se non si riesce a scattare, non si tocca niente.
        const snap = await createSnapshot('', 'pre-adopt');
        if (!snap) { _showToast(t('auto.msg.noSnapshot'), 'err'); return 0; }
        // Mentre si scattava la fotografia il documento puo' essere cambiato: si ricontrolla PRIMA di scrivere.
        const now = items.map(it => ({ it, c: check(it) })).filter(x => x.c.ok);
        if (!now.length) { _showToast(t('auto.msg.stale', { reason: t('auto.stale.ipChanged') }), 'warn'); return 0; }
        pushHistory();   // un solo punto di annulla per tutto il lotto
        for (const { it, c } of now) {
            applyIpChange(c.node, it.patch.oldIp, it.patch.newIp);
            logAudit(auto ? 'drift-ipchange-auto' : 'drift-ipchange', { target: it.label || c.node.name || c.node.id, summary: `${it.patch.oldIp || '?'} → ${it.patch.newIp}` });
        }
        markDirty(); renderAll();
        for (const { it } of now) { try { await _resolve(it.id, 'approved'); } catch (_) { /* si rilegge: la proposta risultera' superata */ } }
        _showToast(t('auto.msg.applied', { n: now.length }), 'ok');
        return now.length;
    } finally { _busy = false; await loadAutomation(); }
}

function _openItems() { return ((_queue && _queue.items) || []).filter(i => i && i.status === 'new'); }

// «Segui il dispositivo»: le proposte che il server ha marcato pre-autorizzate si applicano all'apertura, UNA volta per pagina.
function _applyPreauthorized() {
    if (!_allowed('automation.approve') || isReadOnly() || !store.state || !store.state.autoIpRenew) return;
    const todo = _openItems().filter(i => i.preauthorized && !_handled.has(i.id));
    if (!todo.length) return;
    for (const i of todo) _handled.add(i.id);
    _applyItems(todo, true);
}

async function approve(id) { const it = _openItems().find(i => i.id === id); if (it) await _applyItems([it], false); }
async function reject(id) {
    if (!_allowed('automation.approve') || isReadOnly()) return;
    try { await _resolve(id, 'rejected'); } catch (_) { /* si rilegge */ }
    await loadAutomation();
}

// ── Il riquadro nella Panoramica ────────────────────────────────────────────
export function automationBlockEl() {
    if (!_allowed('automation.view') || !_data || !_data.config) return null;
    const st = _data.state || {}, open = _openItems();
    const m = chipModel(_data, Date.now());
    // Giro spento e niente da dire (v. lib/automation-view.js): il riquadro non c'e', invece di restare sull'ultimo giro per sempre.
    if (m.kind === 'none' && !open.length) return null;
    const box = _el('section', 'ov-auto');
    const hd = _el('div', 'ov-auto-hd');
    const ic = _el('i', 'fas fa-robot'); ic.setAttribute('aria-hidden', 'true'); hd.appendChild(ic);
    hd.appendChild(_el('b', '', t('auto.block.title')));
    box.appendChild(hd);
    box.appendChild(_el('div', 'ov-auto-level', t('auto.block.level')));
    if (m.kind !== 'none') { const s = _el('div', 'ov-auto-state is-' + m.kind, _chipText(m)); box.appendChild(s); }

    if (open.length) {
        const list = _el('div', 'ov-auto-list');
        for (const it of open) {
            const row = _el('div', 'ov-auto-row');
            const txt = _el('div', 'ov-auto-txt');
            txt.appendChild(_el('b', '', it.label || it.nodeId));
            txt.appendChild(_el('span', 'ov-auto-sum', ' ' + (it.patch ? `${it.patch.oldIp} → ${it.patch.newIp}` : it.summary)));
            if (it.preauthorized) txt.appendChild(_el('span', 'ov-auto-pre', t('auto.block.pre')));
            row.appendChild(txt);
            const ok = _el('button', 'toolbar-btn primary ov-auto-btn', t('auto.block.apply')); ok.type = 'button'; ok.dataset.act = 'automation-approve'; ok.dataset.id = it.id;
            const no = _el('button', 'toolbar-btn ov-auto-btn', t('auto.block.reject')); no.type = 'button'; no.dataset.act = 'automation-reject'; no.dataset.id = it.id;
            if (!_allowed('automation.approve') || isReadOnly()) { ok.disabled = true; no.disabled = true; }
            row.appendChild(ok); row.appendChild(no);
            list.appendChild(row);
        }
        box.appendChild(list);
    } else {
        box.appendChild(_el('div', 'ov-auto-none', t('auto.block.none')));
    }

    const hist = (st.history || []).slice(-5).reverse();
    if (hist.length) {
        box.appendChild(_el('div', 'ov-auto-hh', t('auto.block.history')));
        const ul = _el('ul', 'ov-auto-hist');
        for (const r of hist) {
            const li = _el('li', 'is-' + r.outcome);
            li.textContent = `${_when(r.endedAt)} · ${t('auto.outcome.' + r.outcome)}${r.reason ? ' (' + _reason('auto.reason.' + r.reason) + ')' : ''}${r.counts && r.counts.targets != null ? ' · ' + t('auto.block.ips', { n: r.counts.targets }) : ''}`;
            ul.appendChild(li);
        }
        box.appendChild(ul);
    }
    return box;
}

// ── Le impostazioni nel popover Automazioni ─────────────────────────────────
const _DAYS = { all: [0, 1, 2, 3, 4, 5, 6], weekdays: [1, 2, 3, 4, 5], weekend: [0, 6] };
const _daysKey = (days) => { const s = (days || []).slice().sort().join(','); return s === '1,2,3,4,5' ? 'weekdays' : s === '0,6' ? 'weekend' : 'all'; };

// Cosa dice il popover Automazioni di questa parte (null = niente da mostrare: nessun permesso o dati non ancora arrivati).
export function automationMenuModel() {
    if (!_allowed('automation.configure') || !_data || !_data.config) return null;
    return { enabled: !!_data.config.enabled, running: !!(_data.server && _data.server.running), proposals: _openItems().length };
}

// «Esegui giro»: un verbo, sta con l'altro («Aggiorna ora») nella barra delle azioni in alto del popover.
export function automationRunHtml() {
    const m = automationMenuModel();
    if (!m) return '';
    return `<button class="toolbar-btn autom-act" data-act="autosrv-run" data-tip="${escapeHTML(t('auto.menu.runTip'))}"${m.running ? ' disabled' : ''}><i class="fas fa-play"></i><span>${escapeHTML(m.running ? t('auto.menu.running') : t('auto.menu.runRound'))}</span></button>`;
}

// L'esito del giro sta in CIMA: e' il motivo per cui si apre il menu. Il dettaglio resta nella Panoramica.
export function automationAlertHtml() {
    const m = automationMenuModel();
    if (!m || !m.proposals) return '';
    const txt = m.proposals === 1 ? t('auto.menu.proposals1') : t('auto.menu.proposals', { n: m.proposals });
    return `<button class="autom-alert" data-act="automation-open-proposals"><i class="fas fa-inbox" aria-hidden="true"></i><span class="autom-alert-t">${escapeHTML(txt)}</span><span class="autom-alert-go">${escapeHTML(t('auto.menu.open'))}</span><i class="fas fa-chevron-right" aria-hidden="true"></i></button>`;
}

// ── La scheda «Giro sul server» nel popover Automazioni ─────────────────────
// Stessa struttura della scheda «Monitoraggio»: icona, nome, dove gira, interruttore. Intervallo e fascia oraria
// ci sono sempre nel DOM ma si VEDONO solo a scheda accesa (CSS `.is-on`): il menu spento si legge in un colpo d'occhio.
let _winOpen = false;   // l'editor della fascia oraria e' aperto (solo per questa visita)
export function automationMenuHtml() {
    if (!_allowed('automation.configure') || !_data || !_data.config) return '';
    const c = _data.config, srv = _data.server || {}, w = c.windows && c.windows[0];
    const hours = (m) => (m >= 60 ? (m / 60) + 'h' : m + 'm');
    const next = (srv.nextRuns || []).slice(0, 3).map(ms => _clock(ms, srv.tz)).join(' · ');
    const winTxt = w ? `${t('auto.menu.days.' + _daysKey(w.days))} · ${w.from}–${w.to}` : t('auto.menu.winAlways');
    return `
      <div class="autom-card${c.enabled ? ' is-on' : ''}${_winOpen ? ' is-editing' : ''}" id="autom-server">
        <div class="autom-card-hd">
          <span class="autom-ico"><i class="fas fa-server" aria-hidden="true"></i></span>
          <span class="autom-card-tx" data-tip="${escapeHTML(t('auto.menu.desc'))}"><b>${escapeHTML(t('auto.menu.cardTitle'))}</b><span>${escapeHTML(t('auto.menu.where'))}</span></span>
          <label class="toggle-sw" data-tip="${escapeHTML(t('auto.menu.enableTip'))}">
            <input type="checkbox" ${c.enabled ? 'checked' : ''} data-change="autosrv-toggle" aria-label="${escapeHTML(t('auto.menu.cardTitle'))}"><span class="toggle-track"></span>
          </label>
        </div>
        <div class="autom-more">
          <div class="autom-pills">
            <span class="autom-every">${escapeHTML(t('autom.every'))}</span>
            ${INTERVALS.map(m => `<button class="toolbar-btn autom-pill${c.intervalMin === m ? ' primary' : ''}" data-act="autosrv-interval" data-interval="${escapeHTML(String(m))}">${escapeHTML(hours(m))}</button>`).join('')}
          </div>
          <div class="autom-win">
            <i class="fas fa-clock" aria-hidden="true"></i>
            <span class="autom-win-t">${escapeHTML(winTxt)}</span>
            <button class="autom-link" data-act="autosrv-win-edit">${escapeHTML(_winOpen ? t('auto.menu.winDone') : t('auto.menu.winEdit'))}</button>
          </div>
          <div class="autom-winedit">
            <div class="autom-row">
              <span class="autom-title">${escapeHTML(t('auto.menu.window'))}</span>
              <label class="toggle-sw"><input type="checkbox" ${w ? 'checked' : ''} data-change="autosrv-window" aria-label="${escapeHTML(t('auto.menu.window'))}"><span class="toggle-track"></span></label>
            </div>
            ${w ? `<div class="autom-winfields">
              <select data-change="autosrv-days" class="toolbar-btn" aria-label="${escapeHTML(t('auto.menu.window'))}">
                ${['all', 'weekdays', 'weekend'].map(k => `<option value="${escapeHTML(k)}"${_daysKey(w.days) === k ? ' selected' : ''}>${escapeHTML(t('auto.menu.days.' + k))}</option>`).join('')}
              </select>
              <input type="time" value="${escapeHTML(w.from)}" data-change="autosrv-time" data-field="from">
              <span>–</span>
              <input type="time" value="${escapeHTML(w.to)}" data-change="autosrv-time" data-field="to">
            </div>` : ''}
          </div>
          <div class="autom-desc">${escapeHTML(t('auto.menu.server', { time: _clock(srv.now || Date.now(), srv.tz), tz: srv.tz || '' }))}${next ? '<br>' + escapeHTML(t('auto.menu.next') + ': ' + next) : ''}</div>
        </div>
      </div>`;
}

async function _saveConfig(patch) {
    if (!_allowed('automation.configure') || isReadOnly()) return;
    try {
        const r = await fetch(`${_base()}/config`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
        if (!r.ok) { const j = await r.json().catch(() => ({})); _showToast(t('auto.msg.configBad') + ((j.problems || []).join('; ')), 'err'); }
    } catch (_) { _showToast(t('auto.msg.configBad'), 'err'); }
    await loadAutomation();
}
const _win = () => { const w = _data && _data.config && _data.config.windows && _data.config.windows[0]; return w ? { days: w.days.slice(), from: w.from, to: w.to } : null; };

async function _runNow() {
    if (!_allowed('automation.run') || isReadOnly()) return;
    try {
        const r = await fetch(`${_base()}/run`, { method: 'POST' });
        if (r.status === 409) { _showToast(t('auto.msg.alreadyRunning'), 'warn'); return; }
        if (!r.ok) { _showToast(t('auto.msg.runBad'), 'err'); return; }
    } catch (_) { _showToast(t('auto.msg.runBad'), 'err'); return; }
    _showToast(t('auto.msg.runStarted'), 'ok');
    // un giro dura minuti: lo stato si rilegge finche' non finisce (al massimo 10 minuti)
    for (let i = 0; i < 200; i++) {
        await new Promise(r => setTimeout(r, i < 5 ? 1500 : 3000));
        await loadAutomation();
        if (!(_data && _data.server && _data.server.running)) break;
    }
}

registerClickActions({
    'automation-approve': (el) => approve(el.dataset.id),
    'automation-reject': (el) => reject(el.dataset.id),
    'autosrv-interval': (el) => _saveConfig({ intervalMin: parseInt(el.dataset.interval, 10) }),
    'autosrv-run': () => _runNow(),
    'autosrv-win-edit': () => { _winOpen = !_winOpen; renderAutomationMenu(); },
    // Dal popover alle proposte: il dettaglio (e il «Applica / Rifiuta») sta nella Panoramica.
    'automation-open-proposals': () => {
        const d = document.getElementById('automation-dropdown'); if (d) d.style.display = 'none';
        if (typeof setOverview === 'function') setOverview(true);
    },
});
registerChangeActions({
    'autosrv-toggle': (el) => _saveConfig({ enabled: !!el.checked }),
    'autosrv-window': (el) => { if (el.checked) _winOpen = true; _saveConfig({ windows: el.checked ? [{ days: _DAYS.all, from: '01:00', to: '05:00' }] : [] }); },
    'autosrv-days': (el) => { const w = _win(); if (w) _saveConfig({ windows: [{ ...w, days: _DAYS[el.value] || _DAYS.all }] }); },
    'autosrv-time': (el) => { const w = _win(); if (w && /^\d\d:\d\d$/.test(el.value)) _saveConfig({ windows: [{ ...w, [el.dataset.field]: el.value }] }); },
});

// Si legge all'apertura di un progetto e poi ogni minuto (il server fa i suoi giri anche mentre la scheda e' aperta).
document.addEventListener('inp:project-loaded', () => { loadAutomation(); });
const _timer = setInterval(() => { if (!document.hidden) loadAutomation(); }, 60000);
if (_timer && typeof _timer.unref === 'function') _timer.unref();   // nei test (stub di DOM) non tiene vivo il processo

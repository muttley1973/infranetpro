// ============================================================
// STRUMENTI DI RETE A MANO su un dispositivo: Ping ×10, Traceroute (scheda dei risultati), DNS e «Chi risponde» (righe sotto il campo)
// ------------------------------------------------------------
// Il Ping singolo e il menu del tasto destro stanno in src/app-ping.js. Qui i quattro strumenti nuovi:
//   · «Ping ×10»  e «Traceroute»  → dal menu del tasto destro; il risultato e' una scheda che si chiude (✕ o Esc).
//   · «DNS»       accanto all'Hostname: nome all'indietro e in avanti, contro quello dichiarato.
//   · «Chi risponde» accanto al MAC: pinga, legge l'ARP e confronta il MAC trovato col dichiarato (IP duplicato? apparato sostituito?).
// ⚠️ Sono MISURE di questo momento: non entrano nel progetto (niente markDirty, niente undo) e vivono in memoria della pagina.
// Solo amministratori (le rotte lo sono); un visualizzatore non vede i pulsanti.
// ============================================================
import { t, getLang } from './_bridge.js';
import { store } from './store.js';
import { escapeHTML, postJsonWithDeadline } from './app-util.js';
import { nodeById, _showToast } from './app.js';
import { isReadOnly } from './app-viewer-lock.js';
import { registerClickActions } from './app-delegation.js';
import { selectAndFocusNode } from './app-search-zoom-rack.js';
import { pingNode, pingOutcome } from './app-ping.js';
import { macKey } from '../lib/mac-class.js';
import { addrKey } from '../lib/cidr.js';

const PING10_DEADLINE_MS = 40000;
const TRACE_DEADLINE_MS = 60000;
const DNS_DEADLINE_MS = 12000;
const WHO_DEADLINE_MS = 10000;

const _ipOf = (n) => (n && typeof n.ip === 'string' ? n.ip.trim() : '');

function _num(v){
    if(v == null) return '–';
    const r = v >= 10 ? Math.round(v) : Math.round(v * 10) / 10;
    return r.toLocaleString(getLang());
}

// ── Le righe sotto il campo (DNS, Chi risponde) ─────────────────────────────────────────────────────────
/** `${nodeId}:${tool}` → { busy:true } | { lines:[{text, tone}] }. Solo in memoria. */
const _inline = new Map();

const TOOL_LABEL = { dns: 'nt.dns', who: 'nt.who' };

/** Il pulsante accanto a un campo: grigio e col perche' se manca l'IP. Nessuno per un visualizzatore. */
export function nettoolButtonHtml(n, tool){
    if(!n || isReadOnly() || !TOOL_LABEL[tool]) return '';
    const icon = tool === 'dns' ? 'fa-signature' : 'fa-fingerprint';
    const label = escapeHTML(t(TOOL_LABEL[tool]));
    if(!_ipOf(n)) return `<button type="button" class="ping-btn" disabled data-tip="${escapeHTML(t('ping.noIp'))}"><i class="fas ${icon}"></i> ${label}</button>`;
    return `<button type="button" class="ping-btn" data-act="node-nettool" data-tool="${escapeHTML(tool)}" data-nid="${escapeHTML(n.id)}" data-tip="${escapeHTML(t(TOOL_LABEL[tool] + 'Tip'))}"><i class="fas ${icon}"></i> ${label}</button>`;
}

function _linesHtml(key){
    const s = _inline.get(key);
    if(!s) return '';
    if(s.busy) return `<div class="ping-result busy">${escapeHTML(t('ping.checking'))}</div>`;
    return s.lines.map((l) => `<div class="ping-result${escapeHTML(l.tone ? ' ' + l.tone : '')}">${escapeHTML(l.text)}</div>`).join('');
}

/** Il contenitore delle righe, sotto il campo (vuoto finche' non si e' provato). Si riscrive sul posto. */
export function nettoolResultHtml(n, tool){
    if(!n) return '';
    const key = `${n.id}:${tool}`;
    return `<div class="net-result" data-net-for="${escapeHTML(key)}" aria-live="polite">${_linesHtml(key)}</div>`;
}

function _paintInline(key){
    for(const el of document.querySelectorAll('.net-result[data-net-for]')){
        if(el.dataset.netFor === key) el.innerHTML = _linesHtml(key);
    }
    for(const b of document.querySelectorAll('.ping-btn[data-tool][data-nid]')){
        if(`${b.dataset.nid}:${b.dataset.tool}` === key) b.disabled = !!(_inline.get(key) || {}).busy;
    }
}

const _fmtMac = (m) => macKey(m) || '';

function _dnsLines(n, j){
    const host = String(n.hostname || '').trim();
    const ip = _ipOf(n);
    if(!j || !j.ok) return [{ text: (j && j.error) || t('nt.failed'), tone: 'warn' }];
    if(j.dnsDown && !j.ptr.length && !j.fwd.length) return [{ text: t('nt.dnsDown'), tone: 'warn' }];
    const out = [];
    // Un indirizzo puo' avere decine di nomi (un file hosts, un DNS di prova): se ne mostrano pochi e si dice quanti altri.
    const names = j.ptr.slice(0, 3).join(', ') + (j.ptr.length > 3 ? ` (+${j.ptr.length - 3})` : '');
    if(j.ptrCode === 'ptr-match') out.push({ text: t('nt.ptrMatch', { names }), tone: 'ok' });
    else if(j.ptrCode === 'ptr-differs') out.push({ text: t('nt.ptrDiffers', { names, host }), tone: 'bad' });
    else if(j.ptrCode === 'no-hostname') out.push({ text: t('nt.ptrNoHost', { names }), tone: '' });
    else out.push({ text: t('nt.ptrNone', { ip }), tone: '' });
    if(j.fwdCode === 'fwd-match') out.push({ text: t('nt.fwdMatch', { host, ip }), tone: 'ok' });
    else if(j.fwdCode === 'fwd-differs') out.push({ text: t('nt.fwdDiffers', { host, addrs: j.fwd.slice(0, 4).join(', ') + (j.fwd.length > 4 ? ` (+${j.fwd.length - 4})` : ''), ip }), tone: 'bad' });
    else if(j.fwdCode === 'fwd-none') out.push({ text: t('nt.fwdNone', { host }), tone: 'bad' });
    else out.push({ text: t('nt.fwdNoHost'), tone: '' });
    return out;
}

function _whoLines(n, j){
    const ip = _ipOf(n);
    const r = j && j.ok && j.results ? j.results[ip] : null;
    if(!r) return [{ text: t('nt.failed'), tone: 'warn' }];
    if(!r.alive) return [{ text: t('nt.whoDead', { ip }), tone: 'bad' }];
    const found = _fmtMac(r.mac);
    if(!found) return [{ text: t('nt.whoNoMac', { ip }), tone: 'warn' }];
    const declared = _fmtMac(n.mac);
    if(!declared) return [{ text: t('nt.whoNoDeclared', { mac: found }), tone: '' }];
    return declared === found
        ? [{ text: t('nt.whoSame', { mac: found }), tone: 'ok' }]
        : [{ text: t('nt.whoDiffers', { mac: found, declared }), tone: 'bad' }];
}

async function _runInline(n, tool){
    const key = `${n.id}:${tool}`;
    const ip = _ipOf(n);
    if(!ip || (_inline.get(key) || {}).busy) return;
    _inline.set(key, { busy: true });
    _paintInline(key);
    let lines;
    try{
        if(tool === 'dns'){
            const j = await postJsonWithDeadline('/api/net/dns', JSON.stringify({ ip, hostname: String(n.hostname || '').trim() }), DNS_DEADLINE_MS);
            lines = _dnsLines(n, j);
        } else {
            const j = await postJsonWithDeadline('/api/reachability', JSON.stringify({ ips: [ip], timeout: 2 }), WHO_DEADLINE_MS);
            lines = _whoLines(n, j);
        }
    }catch(_){ lines = [{ text: t('nt.failed'), tone: 'warn' }]; }
    _inline.set(key, { lines });
    _paintInline(key);
}

// ── La scheda dei risultati (Ping ×10, Traceroute) ──────────────────────────────────────────────────────
let _card = null;

function _closeCard(){ if(_card){ _card.remove(); _card = null; } }

function _el(tag, cls, text){
    const e = document.createElement(tag);
    if(cls) e.className = cls;
    if(text != null) e.textContent = text;
    return e;
}

/** Il tile del dispositivo sullo schermo (rack o planimetria), se si vede. */
function _tileOf(nodeId){
    const id = (window.CSS && CSS.escape) ? CSS.escape(String(nodeId)) : String(nodeId).replace(/[^\w-]/g, '');
    for(const el of document.querySelectorAll(`.rack-device[data-id="${id}"], .floor-node[data-id="${id}"]`)){
        const r = el.getBoundingClientRect();
        if(r.width > 0 && r.height > 0) return el;
    }
    return null;
}

/** La scheda sta ACCANTO al tile che si sta provando: a destra se c'e' posto, altrimenti a sinistra; con la cima del tile, dentro lo schermo. */
function _placeCard(card, nodeId){
    const tile = _tileOf(nodeId);
    if(!tile){ card.classList.add('free'); card.style.left = card.style.top = ''; return; }   // tile fuori vista: angolo in basso a destra
    card.classList.remove('free');
    const r = tile.getBoundingClientRect();
    const w = card.offsetWidth, h = card.offsetHeight, gap = 10, pad = 8;
    let left = (window.innerWidth - r.right >= w + gap + pad) ? r.right + gap : r.left - w - gap;
    left = Math.max(pad, Math.min(left, window.innerWidth - w - pad));
    const top = Math.max(pad, Math.min(r.top, window.innerHeight - h - pad));
    card.style.left = `${Math.round(left)}px`;
    card.style.top = `${Math.round(top)}px`;
}

function _openCard(title, nodeId){
    _closeCard();
    const card = _el('div', 'nettool-card');
    card.setAttribute('role', 'dialog');
    const head = _el('div', 'nt-head');
    head.appendChild(_el('span', 'nt-title', title));
    head.appendChild(_el('span', 'nt-badge nt-hopsb'));   // il numero di salti (solo il traceroute), riempito a prova finita
    head.appendChild(_el('span', 'nt-badge'));   // l'esito in due lettere (OK / NO / %), riempito a prova finita
    const x = _el('button', 'nt-x'); x.type = 'button'; x.setAttribute('aria-label', t('common.close')); x.dataset.act = 'nettool-close';
    x.appendChild(_el('i', 'fas fa-xmark'));
    head.appendChild(x);
    card.appendChild(head);
    const body = _el('div', 'nt-body');
    card.appendChild(body);
    document.body.appendChild(card);
    card.dataset.nid = nodeId;
    _placeCard(card, nodeId);
    _card = card;
    return body;
}

/** Il badge dell'esito, nell'intestazione della scheda: OK (verde), NO (rosso) o un avviso (giallo). Vuoto = nessun esito ancora. */
function _setBadge(text, tone){
    const b = _card && _card.querySelector('.nt-badge:not(.nt-hopsb)');
    if(!b) return;
    b.textContent = text || '';
    b.className = 'nt-badge' + (text && tone ? ' ' + tone : '');
}

function _busy(body){ body.textContent = ''; body.appendChild(_el('div', 'ping-result busy', t('ping.checking'))); }
function _line(body, text, tone){ body.appendChild(_el('div', 'ping-result' + (tone ? ' ' + tone : ''), text)); }

function _renderPing10(body, j){
    body.textContent = '';
    if(!j || !j.ok){ _setBadge('!', 'warn'); _line(body, (j && j.error) || t('nt.failed'), 'warn'); return; }
    const s = j.stats;
    _setBadge(s.lossPct === 0 ? 'OK' : (s.lossPct >= 100 ? 'NO' : `${s.lossPct}%`), s.lossPct === 0 ? 'ok' : (s.lossPct >= 100 ? 'bad' : 'warn'));
    // UNA riga: ricevuti/inviati, perdita, tempi e jitter. Se tutti i pacchetti tornati dicono «<1 ms», il numero 1 e' un tetto:
    // si dice «tutti sotto 1 ms» e non si da' un jitter di 0.
    const parts = [t('nt.pingCount', { received: s.received, sent: s.sent, loss: s.lossPct })];
    const came = j.samples.filter((p) => p.ok && p.ms != null);
    if(came.length && came.every((p) => p.less)) parts.push(t('nt.pingAllLess'));
    else {
        if(s.avg != null) parts.push(`${_num(s.min)} / ${_num(s.avg)} / ${_num(s.max)} ms`);
        if(s.jitter != null) parts.push(t('nt.pingJitter', { jitter: _num(s.jitter) }));
    }
    const line = _el('div', 'ping-result', parts.join(' · '));
    line.title = t('nt.pingTimes');
    body.appendChild(line);
    const dots = _el('div', 'nt-dots');
    j.samples.forEach((p, i) => {
        const d = _el('span', 'nt-dot ' + (p.ok ? 'ok' : 'lost'));
        d.title = `#${i + 1} · ` + (p.ok ? (p.ms != null ? `${_num(p.ms)} ms` : t('nt.noTime')) : t('nt.lost'));
        dots.appendChild(d);
    });
    body.appendChild(dots);
}

// Un salto che coincide con un apparato DEL PROGETTO ne porta il nome (e un clic lo seleziona): il percorso misurato accanto a quello documentato.
function _nodeAtIp(ip){
    const key = addrKey(ip);
    if(!key) return null;
    return (store.state.nodes || []).find((x) => x && typeof x.ip === 'string' && x.ip.trim() && addrKey(x.ip.trim()) === key) || null;
}

function _renderTrace(body, j){
    body.textContent = '';
    if(!j || !j.ok){
        _setBadge('!', 'warn');
        _line(body, j && j.code === 'tool-missing' ? t('nt.traceMissing', { tool: j.tool }) : ((j && j.error) || t('nt.failed')), 'warn');
        return;
    }
    const list = _el('div', 'nt-hops');
    for(const h of j.hops){
        const row = _el('div', 'nt-hop' + (h.ip ? '' : ' mute'));
        row.appendChild(_el('span', 'nt-n', String(h.n)));
        const who = _el('span', 'nt-ip');
        if(h.ip){
            const known = _nodeAtIp(h.ip);
            who.appendChild(document.createTextNode(h.ip));
            if(known){
                const b = _el('button', 'nt-known', known.name || known.hostname || known.id);
                b.type = 'button'; b.dataset.act = 'nettool-select'; b.dataset.nid = known.id;
                who.appendChild(b);
            }
        } else who.textContent = t('nt.hopMute');
        row.appendChild(who);
        row.appendChild(_el('span', 'nt-ms', h.ms == null ? '' : (h.less ? '<1 ms' : `${_num(h.ms)} ms`)));
        list.appendChild(row);
    }
    body.appendChild(list);
    const last = [...j.hops].reverse().find((h) => h.ip);
    _setBadge(j.reached ? 'OK' : 'NO', j.reached ? 'ok' : 'bad');
    // I salti stanno in un badge accanto all'indirizzo: se arriva, quanti ne servono; se NON arriva, fin dove si e' arrivati. Il perche' e' nel suggerimento.
    const hopsB = _card && _card.querySelector('.nt-hopsb');
    if(hopsB){
        const n = last ? last.n : 0;
        hopsB.textContent = t('nt.hopsBadge', { n });
        hopsB.title = j.reached ? t('nt.traceReachedTip', { n }) : t('nt.traceNotReached', { hop: n });
    }
}

async function _runCard(n, tool){
    const ip = _ipOf(n);
    if(!ip){ _showToast(t('ping.noIp'), 'warn'); return; }
    const name = n.name || n.hostname || ip;
    const title = `${t(tool === 'ping' ? 'ping.btn' : (tool === 'ping10' ? 'nt.ping10' : 'nt.trace'))} · ${name} (${ip})`;
    const body = _openCard(title, n.id);
    _busy(body);
    const mine = _card;
    try{
        if(tool === 'ping'){
            const got = await pingNode(n.id);
            if(_card === mine){
                body.textContent = '';
                // `null` = niente da pingare (il dispositivo non c'e' piu' o ha perso l'IP): lo si dice, non si resta in attesa.
                if(got === null){ _setBadge('!', 'warn'); _line(body, t('nt.failed'), 'warn'); _placeCard(mine, n.id); return; }
                const o = pingOutcome(n.id);
                // Il verdetto va nel badge; la riga porta il resto (tempo, come, ora): il primo pezzo era la parola «Risponde» / «Non risponde».
                const rest = o.tone === 'ok' || o.tone === 'bad' ? o.text.split(' · ').slice(1).join(' · ') : o.text;
                _setBadge(o.tone === 'ok' ? 'OK' : (o.tone === 'bad' ? 'NO' : '!'), o.tone === 'ok' ? 'ok' : (o.tone === 'bad' ? 'bad' : 'warn'));
                if(rest) _line(body, rest, '');
                _placeCard(mine, n.id);
            }
        } else if(tool === 'ping10'){
            const j = await postJsonWithDeadline('/api/net/ping', JSON.stringify({ ip, count: 10 }), PING10_DEADLINE_MS);
            if(_card === mine){ _renderPing10(body, j); _placeCard(mine, n.id); }
        } else {
            const j = await postJsonWithDeadline('/api/net/trace', JSON.stringify({ ip }), TRACE_DEADLINE_MS);
            if(_card === mine){ _renderTrace(body, j); _placeCard(mine, n.id); }
        }
    }catch(_){
        if(_card === mine){ body.textContent = ''; _setBadge('!', 'warn'); _line(body, t('nt.failed'), 'warn'); _placeCard(mine, n.id); }
    }
}

// Il DOM finto dei test non ha i listener di documento: nel browser ci sono sempre.
if(typeof document !== 'undefined' && typeof document.addEventListener === 'function'){
    document.addEventListener('keydown', (e) => { if(e.key === 'Escape') _closeCard(); }, true);
}

registerClickActions({
    'node-nettool': (el) => {
        const n = nodeById(el.dataset.nid);
        if(!n) return;
        const tool = el.dataset.tool;
        if(tool === 'dns' || tool === 'who') _runInline(n, tool);
        else if(tool === 'ping' || tool === 'ping10' || tool === 'trace') _runCard(n, tool);
    },
    'nettool-close': () => _closeCard(),
    'nettool-select': (el) => { const n = nodeById(el.dataset.nid); if(n) selectAndFocusNode(n); },
});

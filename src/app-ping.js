// ============================================================
// PING A MANO su un dispositivo: «risponde adesso?», col tempo di risposta
// ------------------------------------------------------------
// Due punti d'ingresso, una sola funzione: il pulsante accanto all'IP in «Rete & Accesso» e la voce «Ping» del menu del tasto destro
// sul dispositivo (rack e planimetria). Usa `/api/reachability` (ping con un secondo tentativo, poi le porte 80/443/22/23, poi l'ARP),
// la stessa misura che fa la Verifica: nessuna seconda definizione di «risponde».
//
// ⚠️ È una MISURA, non un dato: non entra nel progetto (niente markDirty, niente undo) e vale per questa pagina. Se il ping non passa e
// risponde una porta, l'etichetta lo dice («via porta 443»): il tempo allora è quello di CONNESSIONE alla porta, non un echo ICMP.
// ============================================================
import { t, getLang } from './_bridge.js';
import { escapeHTML, postJsonWithDeadline } from './app-util.js';
import { nodeById } from './app.js';
import { isReadOnly } from './app-viewer-lock.js';
import { rackFace } from './app-rear-view.js';
import { TYPES } from './app-types.js';
import { registerClickActions } from './app-delegation.js';

const DEADLINE_MS = 8000;

/** nodeId → { at, alive, via, ms, msLess, mac } | { checking:true } | { error:true, at }. Solo in memoria: non e' del progetto. */
const _last = new Map();

// Cosa si puo' sondare: l'IP dichiarato del nodo. Uno stack member lo eredita dal master, e `n.ip` lo porta gia'.
function _ipOf(n){ return n && typeof n.ip === 'string' ? n.ip.trim() : ''; }

function _fmtMs(r){
    if(r.ms == null) return '';
    if(r.msLess) return '<1 ms';
    const v = r.ms >= 10 ? Math.round(r.ms) : Math.round(r.ms * 10) / 10;
    return `${v.toLocaleString(getLang())} ms`;
}

function _viaLabel(via){
    if(via === 'ping') return t('ping.viaPing');
    if(via === 'arp') return t('ping.viaArp');
    const m = /^tcp:(\d+)$/.exec(String(via || ''));
    return m ? t('ping.viaTcp', { port: m[1] }) : '';
}

function _timeLabel(at){
    try { return new Date(at).toLocaleTimeString(getLang(), { hour: '2-digit', minute: '2-digit', second: '2-digit' }); }
    catch(_){ return ''; }
}

/** Il testo e il tono dell'ultimo esito di un nodo: { text, tone } con tone ok | bad | warn | busy | ''. */
export function pingOutcome(nodeId){
    const r = _last.get(nodeId);
    if(!r) return { text: '', tone: '' };
    if(r.checking) return { text: t('ping.checking'), tone: 'busy' };
    if(r.error) return { text: t('ping.error', { time: _timeLabel(r.at) }), tone: 'warn' };
    const when = _timeLabel(r.at);
    if(r.alive){
        const bits = [t('ping.alive'), _fmtMs(r), _viaLabel(r.via), when].filter(Boolean);
        return { text: bits.join(' · '), tone: 'ok' };
    }
    return { text: [t('ping.dead'), when].filter(Boolean).join(' · '), tone: 'bad' };
}

/** Il pulsante accanto all'IP. Senza IP e' grigio e dice perche'; un visualizzatore non lo ha (la rotta e' da amministratore). */
export function pingButtonHtml(n){
    if(!n || isReadOnly()) return '';
    const ip = _ipOf(n);
    const id = escapeHTML(n.id);
    if(!ip) return `<button type="button" class="ping-btn" disabled data-tip="${escapeHTML(t('ping.noIp'))}"><i class="fas fa-satellite-dish"></i> ${escapeHTML(t('ping.btn'))}</button>`;
    return `<button type="button" class="ping-btn" data-act="node-ping" data-nid="${id}" data-tip="${escapeHTML(t('ping.btnTip'))}"><i class="fas fa-satellite-dish"></i> ${escapeHTML(t('ping.btn'))}</button>`;
}

/** La riga col risultato, sotto il campo IP (vuota finche' non si e' pingato). Si riscrive sul posto, senza ridisegnare il pannello. */
export function pingResultHtml(n){
    if(!n) return '';
    const o = pingOutcome(n.id);
    return `<div class="ping-result${escapeHTML(o.tone ? ' ' + o.tone : '')}" data-ping-for="${escapeHTML(n.id)}" aria-live="polite">${escapeHTML(o.text)}</div>`;
}

function _paint(nodeId){
    const o = pingOutcome(nodeId);
    for(const el of document.querySelectorAll('.ping-result[data-ping-for]')){
        if(el.dataset.pingFor !== nodeId) continue;
        el.textContent = o.text;
        el.className = 'ping-result' + (o.tone ? ' ' + o.tone : '');
    }
    for(const b of document.querySelectorAll('.ping-btn[data-nid]')){
        if(b.dataset.nid === nodeId) b.disabled = (o.tone === 'busy');
    }
}

const _inflight = new Map();   // nodeId → la promessa del ping in corso

/** Pinga il dispositivo e tiene l'esito (si legge con `pingOutcome`). Dal menu lo mostra la scheda di src/app-nettools.js; dal pannello, la riga sotto l'IP.
 *  Se un ping dello stesso dispositivo e' GIA' in corso, chi arriva dopo aspetta quello e riceve lo stesso esito (una richiesta sola): prima tornava `null`, e
 *  la scheda del menu, che non guardava il valore, restava su «Ping in corso…» per sempre. `null` ora vuol dire solo «niente da pingare» (nodo o IP assenti). */
export function pingNode(nodeId){
    const n = nodeById(nodeId);
    const ip = _ipOf(n);
    if(!n || !ip) return Promise.resolve(null);
    const running = _inflight.get(nodeId);
    if(running) return running;
    const p = _ping(nodeId, ip).finally(() => { if(_inflight.get(nodeId) === p) _inflight.delete(nodeId); });
    _inflight.set(nodeId, p);
    return p;
}

async function _ping(nodeId, ip){
    _last.set(nodeId, { checking: true });
    _paint(nodeId);
    let res;
    try{
        const j = await postJsonWithDeadline('/api/reachability', JSON.stringify({ ips: [ip], timeout: 2 }), DEADLINE_MS);
        const r = j && j.ok && j.results ? j.results[ip] : null;
        res = r ? { at: Date.now(), alive: !!r.alive, via: r.via || '', ms: r.ms != null ? r.ms : null, msLess: !!r.msLess, mac: r.mac || '' }
                : { at: Date.now(), error: true };
    }catch(_){ res = { at: Date.now(), error: true }; }
    _last.set(nodeId, res);
    _paint(nodeId);
    return res;
}

// ── Il menu del tasto destro sul dispositivo ────────────────────────────────────────────────────────────
let _menu = null;

function _closeMenu(){
    if(_menu){ _menu.remove(); _menu = null; }
}

function _openMenu(n, x, y){
    _closeMenu();
    const ip = _ipOf(n);
    const m = document.createElement('div');
    m.className = 'node-ctx-menu';
    m.setAttribute('role', 'menu');
    const label = ip ? `${t('ping.btn')} · ${ip}` : t('ping.btn');
    const nid = escapeHTML(n.id);
    // Tutti i valori passano da escapeHTML QUI, una volta: i parametri sono testo semplice.
    const noIp = (icon, text) => '<button type="button" role="menuitem" disabled data-tip="' + escapeHTML(t('ping.noIp')) + '"><i class="fas ' + escapeHTML(icon) + '"></i> ' + escapeHTML(text) + ' <small>' + escapeHTML(t('ping.noIpShort')) + '</small></button>';
    const item = (act, extra, icon, text) => '<button type="button" role="menuitem" data-act="' + escapeHTML(act) + '" data-nid="' + nid + '"' + extra + '><i class="fas ' + escapeHTML(icon) + '"></i> ' + escapeHTML(text) + '</button>';
    m.innerHTML = ip
        ? item('node-nettool', ' data-tool="ping"', 'fa-satellite-dish', label)
            + item('node-nettool', ' data-tool="ping10"', 'fa-chart-line', t('nt.ping10'))
            + item('node-nettool', ' data-tool="trace"', 'fa-route', t('nt.trace'))
        : noIp('fa-satellite-dish', label) + noIp('fa-chart-line', t('nt.ping10')) + noIp('fa-route', t('nt.trace'));
    document.body.appendChild(m);
    // Dentro la finestra: si ribalta se non ci sta
    const w = m.offsetWidth, h = m.offsetHeight;
    m.style.left = Math.max(4, Math.min(x, window.innerWidth - w - 4)) + 'px';
    m.style.top = Math.max(4, Math.min(y, window.innerHeight - h - 4)) + 'px';
    _menu = m;
}

// Il DOM finto dei test non ha i listener di documento e finestra: nel browser ci sono sempre.
if(typeof document !== 'undefined' && typeof document.addEventListener === 'function' && typeof window !== 'undefined' && typeof window.addEventListener === 'function'){
    // Il tasto destro SUL CORPO del dispositivo (rack e planimetria). Sulle porte il tasto destro avvia un cavo, sul retro seleziona i cavi di
    // alimentazione, nei campi di testo e' del campo: lì non si intercetta.
    document.addEventListener('contextmenu', (e) => {
        const target = e.target;
        if(!target || !target.closest) return;
        if(target.closest('input,select,textarea,[data-pid],.rear-item,.rear-inlet,.power-cable-hit,.pdu-power-outlet,.node-ctx-menu,.rack-face-bar')) return;
        if(rackFace() === 'rear') return;   // sul retro i gesti sono dei cavi di alimentazione
        const el = target.closest('.shelf-dev[data-nid], .rack-device[data-id], .floor-node[data-id]');
        if(!el || isReadOnly()) return;
        const n = nodeById(el.dataset.nid || el.dataset.id);
        const d = n && TYPES[n.type];
        if(!d || d.isStructural) return;   // stanze, piani: non sono apparati
        e.preventDefault();
        _openMenu(n, e.clientX, e.clientY);
    }, true);

    document.addEventListener('pointerdown', (e) => { if(_menu && !(e.target.closest && e.target.closest('.node-ctx-menu'))) _closeMenu(); }, true);
    document.addEventListener('keydown', (e) => { if(e.key === 'Escape') _closeMenu(); }, true);
    // una voce attivata chiude il menu, DOPO che il gestore del suo clic ha letto i dati della voce
    document.addEventListener('click', (e) => { if(_menu && e.target.closest && e.target.closest('.node-ctx-menu button[data-act]')) setTimeout(_closeMenu, 0); });
    window.addEventListener('blur', _closeMenu);
    window.addEventListener('wheel', _closeMenu, { passive: true });
}

registerClickActions({
    'node-ping': (el) => { pingNode(el.dataset.nid); },
});

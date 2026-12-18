// ============================================================
// GLI AVVISI — un riquadro nella sotto-header, come quello dell'Auto-link
// ============================================================
// I messaggi dell'app si raccolgono qui invece di comparire sopra la mappa: il riquadro mostra l'ultimo e un numero che
// conta quelli arrivati; un clic apre l'elenco verso il basso (anche un doppio clic: il secondo non richiude).
// NON SCADONO (richiesta utente, 31/08): se ne vanno solo con la loro ×, o con «Svuota».
// Quando il riquadro è COPERTO da una finestra, il messaggio compare anche in alto a destra, come prima: altrimenti
// l'esito di un'azione fatta dentro quella finestra non lo vedrebbe nessuno. Chiusa la finestra, resta nell'elenco.
// Sono messaggi di questa visita, non del progetto.

let _box = null;
let _el = null;          // le parti del riquadro che si riscrivono
let _stack = null;       // l'elenco: tenuto a mano, perché a ridisegno in corso il riquadro è staccato dal documento
let _watch = null;       // osservatore acceso solo finché c'è un avviso volante

const _t = (k, v) => ((typeof t === 'function') ? t(k, v) : k);
const _new = (tag, cls) => { const e = document.createElement(tag); if (cls) e.className = cls; return e; };
const _btn = (cls) => { const b = _new('button', cls); b.type = 'button'; return b; };
const _items = () => Array.from(_list().children || []);

function _build() {
    const box = _new('div', 'msb-ntc is-empty');
    const btn = _btn('ntc-btn');
    btn.setAttribute('aria-expanded', 'false');
    const bell = _new('i', 'fas fa-bell'); bell.setAttribute('aria-hidden', 'true');
    const last = _new('span', 'ntc-last'); last.setAttribute('aria-live', 'polite');
    const num = _new('span', 'ntc-num');
    btn.appendChild(bell); btn.appendChild(last); btn.appendChild(num);
    const pop = _new('div', 'ntc-pop'); pop.hidden = true;
    const head = _new('div', 'ntc-head');
    const title = _new('b', 'ntc-title');
    const clear = _btn('ntc-clear');
    head.appendChild(title); head.appendChild(clear);
    const scroll = _new('div', 'ntc-scroll');
    pop.appendChild(head); pop.appendChild(scroll);
    box.appendChild(btn); box.appendChild(pop);
    // il secondo clic di un doppio clic non richiude quello che il primo ha aperto
    btn.addEventListener('click', (e) => { if (!(e && e.detail > 1)) _setOpen(pop.hidden); });
    clear.addEventListener('click', () => { _list().innerHTML = ''; _setOpen(false); _refresh(); });
    _el = { btn, last, num, pop, title, clear, scroll };
    return box;
}

function _list() {
    const found = document.getElementById('toast-stack');
    if (found) return found;
    if (_stack && _stack.parentNode) return _stack;
    if (!_box) _box = _build();
    const s = _stack = _new('div'); s.id = 'toast-stack';
    s.addEventListener('click', (e) => {
        const x = e.target && e.target.closest && e.target.closest('.toast-x');
        if (!x) return;
        const item = x.closest('.toast'); if (item) item.remove();
        if (!_items().length) _setOpen(false);
        _refresh();
    });
    _el.scroll.appendChild(s);
    return s;
}

function _setOpen(open) {
    if (!_el) return;
    _el.pop.hidden = !open;
    _el.btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    const bar = document.getElementById('modern-subbar');
    if (bar && bar.classList) bar.classList.toggle('ntc-open', open);   // l'elenco passa sopra la barra della mappa
    if (open) _refresh();
}

// Il numero, il colore (il peggiore fra quelli in elenco), l'ultimo messaggio e le età.
function _refresh() {
    if (!_box) return;
    const items = _items();
    const newest = items[items.length - 1];
    const msg = newest && newest.children && newest.children[0] ? newest.children[0].textContent : '';
    const has = (type) => items.some((i) => String(i.className).split(' ').includes('toast-' + type));
    const level = has('err') ? 'err' : has('warn') ? 'warn' : 'ok';
    _box.className = 'msb-ntc ntc-' + level + (items.length ? '' : ' is-empty');
    _el.last.textContent = msg;
    _el.num.textContent = String(items.length);
    _el.btn.title = _t('notices.open');
    _el.title.textContent = _t('notices.title') + ' · ' + items.length;
    _el.clear.textContent = _t('notices.clear');
    if (typeof _snmpFreshness !== 'function') return;
    for (const i of items) {
        const when = i.children && i.children[1];
        if (when && i.dataset && i.dataset.at) when.textContent = _snmpFreshness(Number(i.dataset.at)).txt;
    }
}

function _item(msg, type, cls) {
    const item = _new('div', cls + (type ? ' toast-' + type : ''));
    const text = _new('span', 'toast-msg');
    text.textContent = msg;
    item.appendChild(text);
    return item;
}

function _closeBtn() {
    const x = _btn('toast-x');
    const label = (typeof t === 'function') ? t('common.close') : 'Chiudi';
    x.setAttribute('aria-label', label);
    x.setAttribute('data-tip', label);
    x.innerHTML = '<i class="fas fa-times"></i>';
    return x;
}

// Coperto = chi guarda non lo vede: in quel punto dello schermo c'è qualcos'altro (una finestra col suo velo).
function _covered() {
    if (typeof document.elementFromPoint !== 'function' || !_el.btn.getBoundingClientRect) return false;
    const r = _el.btn.getBoundingClientRect();
    if (!r.width) return true;
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !top || !_box.contains(top);
}

function _floatLayer() {
    let layer = document.getElementById('toast-float');
    if (layer) return layer;
    layer = _new('div'); layer.id = 'toast-float';
    layer.setAttribute('role', 'status');
    layer.addEventListener('click', (e) => {
        const x = e.target && e.target.closest && e.target.closest('.toast-x');
        if (x) { const item = x.closest('.toast'); if (item) item.remove(); }
    });
    document.body.appendChild(layer);
    return layer;
}

// La finestra si è chiusa: gli avvisi volanti se ne vanno, il loro testo resta nel riquadro.
function _watchUncover() {
    if (_watch || typeof MutationObserver !== 'function') return;
    let queued = false;
    const check = () => {
        const layer = document.getElementById('toast-float');
        if (layer && layer.children.length && _covered()) return;
        if (layer) layer.remove();
        if (_watch) { _watch.disconnect(); _watch = null; }
    };
    _watch = new MutationObserver(() => {
        if (queued) return;
        queued = true;
        setTimeout(() => { queued = false; check(); }, 350);   // le finestre si chiudono con una dissolvenza
    });
    _watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'style', 'hidden', 'open'] });
}

/** Il riquadro, sempre lo stesso: la sotto-header lo rimette al suo posto a ogni ridisegno. */
export function noticesEl() {
    if (!_box) _box = _build();
    _refresh();
    return _box;
}

/** Un messaggio nuovo. `type`: 'ok' | 'warn' | 'err' | 'info'. Torna la riga dell'elenco. */
export function addNotice(msg, type = '') {
    const list = _list();
    const item = _item(msg, type, 'toast');
    const at = Date.now();
    if (item.dataset) item.dataset.at = String(at);
    item.appendChild(_new('small', 'toast-when'));
    item.appendChild(_closeBtn());
    list.appendChild(item);
    const bar = document.getElementById('modern-subbar');
    if (bar && _box && !_box.parentNode) bar.appendChild(_box);
    _refresh();
    if (_box && _el && _covered()) {
        const fly = _item(msg, type, 'toast');
        fly.appendChild(_closeBtn());
        const layer = _floatLayer();
        layer.appendChild(fly);
        layer.scrollTop = layer.scrollHeight;   // oltre i 60vh si scorre: niente viene buttato via
        _watchUncover();
    }
    return item;
}

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    // fuori dal riquadro (o con Esc) l'elenco si richiude
    document.addEventListener('pointerdown', (e) => { if (_el && !_el.pop.hidden && _box.contains && !_box.contains(e.target)) _setOpen(false); }, true);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && _el && !_el.pop.hidden) _setOpen(false); });
}

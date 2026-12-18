// ============================================================
// IMPOSTAZIONI — le righe COLLASSABILI dei servizi esterni (posta, Telegram, webhook, provider aziendale).
//
// Ogni servizio è una riga: icona colorata (un colore per servizio), titolo grande, una riga di riepilogo («smtp.azienda.it · 2 destinatari»),
// lo stato (Pronto · Spento · Non salvato…) e la freccia. Si apre con un clic o da tastiera; parte chiusa, e quello che si è aperto
// resta aperto finché la pagina è viva (anche se la finestra si chiude e si riapre). L'intestazione esistente (`.set-card-head`) si TRASFORMA:
// il chip di stato è lo stesso elemento, quindi le funzioni che lo aggiornano non cambiano.
// ============================================================
import { registerClickActions } from './app-delegation.js';

const _open = new Set();
const _el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

/** Trasforma una `.set-card` (intestazione + corpo) in una riga collassabile di nome `key` (mail · telegram · webhook · sso). Idempotente. */
export function accEnhance(card, key) {
    if (!card || card.classList.contains('set-acc')) return;
    const head = card.querySelector(':scope > .set-card-head');
    if (!head) return;
    const icon = head.querySelector('.set-card-title i');
    const title = head.querySelector('.set-card-title > span');
    const chip = head.querySelector('.set-chip');
    const btn = _el('button', 'set-acc-hd'); btn.type = 'button'; btn.dataset.act = 'settings-acc-toggle'; btn.dataset.acc = key;
    const ic = _el('span', 'set-acc-ic ' + key); if (icon) ic.appendChild(icon);
    const tt = _el('span', 'set-acc-tt'); const b = _el('b', 'set-acc-title'); if (title) b.appendChild(title);
    const sum = _el('span', 'set-acc-sum'); sum.id = 'set-acc-sum-' + key;
    tt.appendChild(b); tt.appendChild(sum);
    btn.appendChild(ic); btn.appendChild(tt); if (chip) btn.appendChild(chip);
    btn.appendChild(_el('i', 'fas fa-chevron-right set-acc-chev'));
    const body = _el('div', 'set-acc-body');
    while (head.nextSibling) body.appendChild(head.nextSibling);
    card.replaceChild(btn, head);
    card.appendChild(body);
    card.classList.add('set-acc');
    card.dataset.acc = key;
    _set(card, _open.has(key));
}

function _set(card, open) {
    card.classList.toggle('open', open);
    const b = card.querySelector(':scope > .set-acc-hd');
    if (b) b.setAttribute('aria-expanded', open ? 'true' : 'false');
}

/** La riga di riepilogo sotto il titolo (testo semplice). */
export function accSummary(key, text) {
    const e = document.getElementById('set-acc-sum-' + key);
    if (e) { e.textContent = text || ''; e.title = text || ''; }
}

registerClickActions({
    'settings-acc-toggle': (el) => {
        const card = el.closest('.set-acc');
        if (!card) return;
        const open = !card.classList.contains('open');
        if (open) _open.add(card.dataset.acc); else _open.delete(card.dataset.acc);
        _set(card, open);
    },
});

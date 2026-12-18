// ============================================================
// NOTIFICHE — dal browser al server: «una Verifica è finita».
//
// Il browser sa quando una Verifica finisce (la lancia lui, anche quella programmata a scheda aperta); il server sa se quel risultato è una
// novità da raccontare e quando mandarla (lib/notify-rules.js `verifyEvent` + le regole di «Impostazioni → Notifiche»). Qui si manda
// SOLO ciò che serve a capirlo: il nome del progetto, l'esito di prima e quello di adesso (banner + conteggi: numeri, mai nomi di apparati
// né indirizzi) e la lingua dell'interfaccia. Il documento non cambia e un errore di rete si ignora: l'avviso è un di più, mai un blocco.
// ============================================================
import { store } from './store.js';
import { getLang } from './_bridge.js';

function _projectName() {
    const sel = document.getElementById('project-select');
    const o = sel && sel.selectedOptions && sel.selectedOptions[0];
    return (o && String(o.textContent || '').trim()) || '';
}

/** Chiamata da runDriftCheck a Verifica finita. `prev` = `lastVerify` di prima (o null), `next` = quella appena scritta. */
export function notifyVerifyDone(prev, next) {
    if (!next || store._timeTravel) return;                                           // il passato non si racconta
    if (!(store._currentUser && store._currentUser.role === 'admin')) return;        // la rotta è dell'amministratore (è chi lancia la Verifica)
    try {
        fetch('/api/notify/verify', {
            method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ project: _projectName(), prev: prev || null, next, lang: getLang && getLang() === 'en' ? 'en' : 'it' }),
        }).catch(() => { /* niente rete: l'avviso non parte, la Verifica è già salva */ });
    } catch (_) { /* come sopra */ }
}

// ============================================================
// UTIL — helper PURI di stringa/HTML/id     [modulo ESM foglia, ex app.js]
// ============================================================
// Estratti dal god-file app.js (riduzione monolite) per dare loro una casa ESM
// SENZA dipendenze: i moduli src/ li IMPORTANO (niente più lettura dal ponte
// win.escapeHTML / win.uid), mentre restano esposti su window per i consumatori
// CLASSIC (export.js) e gli handler inline dell'HTML.
//
// Modulo FOGLIA puro → non importa nessun altro modulo glue → nessun ciclo:
// è il primo passo-template del ritiro del ponte.
// ============================================================
import { expose } from './_bridge.js';

/** Escape dei 5 caratteri pericolosi prima dell'inserimento in HTML. */
export function escapeHTML(v) {
    return String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** ID univoco con prefisso: timestamp base36 + 3 caratteri casuali. */
// POST di un corpo JSON GIÀ PRONTO (stringa) con scadenza lato CLIENT: ritorna il JSON della
// risposta. Il corpo si legge DENTRO lo stesso tetto, perché anche `r.json()` può non finire
// mai. Alla scadenza lancia un Error con `.deadline = true` e il messaggio lo sceglie il
// chiamante (qui non c'è `t()`): una richiesta che non torna non deve tenere acceso un flag
// del giro per sempre. Prima ogni chiamante faceva `fetch` nudo.
// `strict`: la richiesta e' al NOSTRO server, che per un apparato che non risponde dice comunque 200 con `ok:false`. Qualunque altro
// stato (sessione scaduta, permesso, errore interno) non e' una risposta dell'apparato: si lancia un Error con `.server = true`.
export async function postJsonWithDeadline(url, body, ms, strict) {
    const ctrl = (typeof AbortController === 'function') ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch (_) { /* già chiusa */ } }, ms) : null;
    try {
        const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
                                     signal: ctrl ? ctrl.signal : undefined });
        if (strict && r.ok === false) { const err = new Error('server'); err.server = true; err.status = r.status; throw err; }
        return await r.json();
    } catch (e) {
        if (ctrl && ctrl.signal.aborted) { const err = new Error('deadline', { cause: e }); err.deadline = true; throw err; }
        if (strict && !e.server) e.server = true;   // la richiesta non e' nemmeno arrivata (server spento, rete assente)
        throw e;
    } finally {
        if (timer) clearTimeout(timer);
    }
}

export function uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
}

/** parseInt tollerante con fallback e clamp [min,max]. */
export function normalizeNumber(v, fb, min = -Infinity, max = Infinity) {
    let n = parseInt(v, 10); if (Number.isNaN(n)) n = fb; return Math.max(min, Math.min(max, n));
}

/** VLAN id VALIDO? Intervallo 802.1Q utilizzabile: 1..4094 (0 e 4095 sono
 *  RISERVATI). Interi soltanto. Serve a RIFIUTARE all'ingresso, non a clampare:
 *  clampare «4095» a 4094 (come faceva normalizeNumber) creava in silenzio una
 *  seconda card «VLAN 4094», e «0» una seconda «VLAN 1». */
export function isValidVlanId(v) {
    const n = (typeof v === 'number') ? v : parseInt(String(v ?? '').trim(), 10);
    return Number.isInteger(n) && n >= 1 && n <= 4094;
}

/** Normalizza uno stato porta a uno dei TRE valori ammessi.
 *  ⚠️ `idle` non c'e' piu': una porta o passa pacchetti, o non li passa, o e' guasta.
 *  Il quarto valore raccontava quattro storie diverse (l'etichetta diceva «su ma senza
 *  traffico», l'SNMP ci scriveva dormant/testing che sono l'opposto, la demo ci
 *  scriveva «spenta a mano») e nessuno lo leggeva per decidere qualcosa: era solo una
 *  tinta. Il fatto misurato vive adesso in `pi.operWait`, con la parola dell'apparato.
 *  I progetti salvati prima non hanno bisogno di migrazione: un `'idle'` sul disco
 *  cade nel ramo di sinistra e diventa `'inactive'`, che e' esattamente cio' che
 *  l'apparato stava dicendo. */
export function normalizePortStatus(s) {
    return ['inactive', 'active', 'fault'].includes(s) ? s : 'inactive';
}

/** Lo stato di questa porta è NOTO? (dichiarato dall'utente o misurato via SNMP)
 *  `normalizePortStatus(undefined)` vale 'inactive' — un default deliberato per
 *  DISEGNARE (il grigio neutro), che però non va mai spacciato per un fatto:
 *  una porta mai osservata non è «spenta», è NON DETERMINATA. Chi scrive una
 *  parola o preseleziona un campo dichiarato deve chiedere prima a questa. */
export function hasPortStatus(pi) {
    const p = pi || {};
    return p.statusOvr != null || (p.status != null && p.status !== '');
}

/**
 * La VLAN di questa porta è DETERMINATA? Cioè: qualcuno l'ha dichiarata, oppure
 * misurata, oppure è arrivata propagata da monte.
 *
 * ⚠️ Serve perché `_effPortVlan()` una risposta la dà SEMPRE: senza nessuna fonte
 * scende sulla nativa di sito, che è la risposta giusta per il CAVO — un cavo che
 * commuta sta sempre in una VLAN — ma non è una risposta sulla PORTA. Chi disegna
 * un campo editabile deve distinguere le due cose: un valore scritto dentro un
 * input è un'affermazione, e qui l'affermazione non c'è.
 *
 * ⭐ Sta qui, esportata, perché la usano il pannello Proprietà e la tabella porte
 * del device. Erano due, e dicevano cose diverse: il pannello lasciava il campo
 * vuoto col numero come segnaposto, la tabella ci scriveva `1` — stessa porta,
 * stesso istante, due risposte. Gemella di `hasPortStatus` sopra, stessa forma.
 */
export function hasPortVlan(pi) {
    const p = pi || {};
    return p.vlanOvr != null || p.vlan >= 1 || p.vlanProp != null;
}

/** Normalizza un MAC a formato AA:BB:CC:DD:EE:FF (accetta i formati comuni). */
export function normalizeMacAddress(v) {
    const raw = String(v || '').trim();
    if (!raw) return '';
    // Supporta: aabbccddeeff, aa-bb-cc-dd-ee-ff, aa:bb:cc:dd:ee:ff, aabb.ccdd.eeff
    const hex = raw.replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    if (hex.length === 12) return hex.match(/.{1,2}/g).join(':');
    return raw.toUpperCase();
}

/** Converte colore hex (#rrggbb) + valore alpha (0-1) in rgba(...). */
export function hexToRgba(hex, alpha) {
    if (!hex || !hex.startsWith('#')) return hex || 'transparent';
    const r = parseInt(hex.slice(1, 3), 16) || 0;
    const g = parseInt(hex.slice(3, 5), 16) || 0;
    const b = parseInt(hex.slice(5, 7), 16) || 0;
    return `rgba(${r},${g},${b},${alpha})`;
}

/** Schiarisce/scurisce un hex (#rrggbb) di un fattore moltiplicativo. */
export function _shadeHex(hex, factor) {
    if (!hex || !/^#[0-9a-f]{6}$/i.test(hex)) return '';
    const clamp = v => Math.max(0, Math.min(255, Math.round(v)));
    const r = clamp((parseInt(hex.slice(1, 3), 16) || 0) * factor);
    const g = clamp((parseInt(hex.slice(3, 5), 16) || 0) * factor);
    const b = clamp((parseInt(hex.slice(5, 7), 16) || 0) * factor);
    return `#${[r, g, b].map(v => v.toString(16).padStart(2, '0')).join('')}`;
}

// ⛔ QUI STAVA `badgeInk(hex)` — l'inchiostro leggibile sopra un fondo PIENO, con
//    le sue due funzioni private di luminanza/contrasto WCAG. Ritirato il 04/09
//    insieme al suo unico chiamante, il badge dello stato-di-prova del cavo.
//    ⭐ Era la cura giusta per il problema di allora: quattro dei dodici fondi dei
//    badge non reggevano la soglia AA col `color:#fff` fisso che c'era sopra — il
//    peggiore a 2,03:1 era proprio quello che diceva «non fidarti di questo cavo».
//    ⭐ Ma la cura MIGLIORE è arrivata dopo, ed è strutturale: con la notazione
//    unica un grado definisce UN inchiostro preso dai token, e tinta, bordo e
//    pallino si ricavano da `currentColor` con `color-mix`. Non esiste più un fondo
//    pieno scelto a mano su cui calcolare cosa scriverci sopra — quindi non esiste
//    più la domanda. Tenere l'attrezzo renderebbe facile la mossa abbandonata.
//    Il ragionamento per esteso è nella storia di questo file e in
//    `docs/adr/one-certainty-alphabet.md`.

// ─────────────────────────────────────────────────────────────
// ANCORE VISUALI — quale ELEMENTO rappresenta una porta o un apparato
// ─────────────────────────────────────────────────────────────
// `data-pid` e `data-id` sono DUAL-USE: oltre al LED della porta nel rack e al
// tile sulla planimetria, li portano anche i controlli del pannello Proprietà
// (input/select/button che modificano QUELLA porta). Un
// `document.querySelector('[data-pid=…]')` nudo restituisce il PRIMO del
// documento — e con il pannello Proprietà renderizzato quel primo è un controllo
// del pannello, che quando la scheda attiva è un'altra ha rect 0×0 a (0,0): chi
// disegna un cavo lo tira dall'angolo, chi evidenzia una porta illumina un bottone.
// Chi cerca la POSIZIONE o l'ASPETTO di una porta deve passare da qui.
// Un riquadro non disegnato (apparato sul ripiano, in planimetria) non è un'ancora: la sua porta è quella della scheda nel rack.
export const PORT_ANCHOR_SEL = '.floor-node:not(.shelf-hidden) [data-pid], .rack-device [data-pid]';

function _cssEsc(v) {
    const s = String(v == null ? '' : v);
    return (typeof CSS !== 'undefined' && CSS.escape) ? CSS.escape(s) : s;
}

/** L'ancora visuale di una porta: il LED nel rack o il pin sul tile. Mai un controllo del pannello. */
export function portAnchorEl(pid) {
    if (pid == null || pid === '') return null;
    const e = _cssEsc(pid);
    return document.querySelector(`.floor-node:not(.shelf-hidden) [data-pid="${e}"], .rack-device [data-pid="${e}"]`);
}

/**
 * Ogni oggetto-nodo sulla planimetria: il tile di un apparato (`.floor-node`)
 * oppure un contenitore disegnato (`.floor-struct` — stanza, piano, e qualunque
 * altro nasca domani).
 *
 * ⚠️ Qui c'era l'elenco dei contenitori scritto a mano — `.floor-node,
 * .floor-room` — nato quando la stanza era l'unico contenitore esistente. Ha
 * fatto danno DUE volte:
 *   1ª — il trascinamento delle stanze: chi cercava solo i tile tornava null su
 *        una stanza e saltava il proprio lavoro senza dirlo. Il dato si spostava,
 *        il rettangolo restava fermo, e sembrava che si incollasse alla griglia.
 *   2ª — il giorno in cui è nato il PIANO l'elenco non l'ha seguito. Il piano si
 *        disegnava e si ridimensionava (la maniglia risale al `parentElement`,
 *        non passa di qui) ma non si poteva né spostare né cancellare: senza
 *        selezione `deleteNode()` esce alla prima riga.
 * Un selettore che non trova niente non si lamenta — nessun errore, nessun rosso.
 * Perciò il renderer marchia i contenitori con una classe COMUNE e qui si cerca
 * quella: un tipo nuovo non deve più bussare a questa porta.
 */
export const FLOOR_NODE_SEL = '.floor-node, .floor-struct';

export function floorNodeEl(id) {
    if (id == null || id === '') return null;
    const e = _cssEsc(id);
    return document.querySelector(`.floor-node[data-id="${e}"], .floor-struct[data-id="${e}"]`);
}

/**
 * Solo il rettangolo di un contenitore (stanza/piano), mai il tile di un
 * apparato: lo usa chi cambia l'aspetto di una STRUTTURA dal vivo, dove
 * colpire un device sarebbe un errore silenzioso.
 */
export function floorStructEl(id) {
    if (id == null || id === '') return null;
    return document.querySelector(`.floor-struct[data-id="${_cssEsc(id)}"]`);
}

/** L'apparato dentro il telaio del rack. */
export function rackDeviceEl(id) {
    if (id == null || id === '') return null;
    return document.querySelector(`.rack-device[data-id="${_cssEsc(id)}"]`);
}

/** Un elemento è disegnabile qui e ora? Nascosto o fuori vista = rect 0×0: non ci si ancora nulla. */
export function isDrawable(el) {
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 || r.height > 0;
}

// Ponte legacy: i classic script (export.js usa normalizePortStatus/normalizeNumber)
// e gli onclick="" inline leggono questi helper dallo scope globale. Sparirà a
// ritiro del ponte completato.
expose({ escapeHTML, uid, normalizeNumber, normalizePortStatus, hasPortStatus, normalizeMacAddress, hexToRgba, _shadeHex });

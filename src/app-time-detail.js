// ============================================================
// TIME TRAVEL — raccontare un cambiamento (testo e HTML dei dettagli)
// ------------------------------------------------------------
// `tmChangeMarks` (lib/time-machine.js) dice COSA e' cambiato, campo per campo; qui si dice COME si legge. Lo usano tre punti: l'elenco
// dei cambiamenti (src/app-time-changes.js), la scheda nel pannello proprieta' e il suggerimento sul nodo (`title`). Una voce sola per
// ogni cosa: il nome di un campo, il suo valore, il segno «letto dal Sync».
//
// Nessuna scrittura, nessuno stato: sono funzioni da dati a testo. Cio' che si mostra e' SOLO cio' che il confronto ha tenuto: i campi
// `document` (mai misure, mai credenziali), con i valori che c'erano e che ci sono.
// ============================================================
import { t } from './_bridge.js';
import { escapeHTML } from './app-util.js';
import { tmFieldLabelKey, tmValueText, TM_AREA_LABELS, TM_ROLE_LABELS } from '../lib/time-machine.js';

/** Il nome leggibile di un campo; se non ne ha uno, il nome del campo stesso (mai inventato). */
export function fieldLabel(f) {
    const k = tmFieldLabelKey(f.scope, f.key);
    if (k) return t(k);
    const s = String(f.key || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase();
    return s.charAt(0).toUpperCase() + s.slice(1);
}
/** «Porta 3 · VLAN», «web · vCPU», «Modello»: il campo con il suo contesto (la porta, la VM o la rete wireless a cui appartiene). */
export function fieldTitle(f) {
    const parts = [];
    if (f.port) parts.push(t('tm.chg.port', { p: String(f.port).replace(/^.*-/, '') }));
    if (f.item && f.key !== f.scope) parts.push(f.item);
    parts.push(fieldLabel(f));
    return parts.join(' · ');
}
/** Un valore in poche parole: vuoto = «—», vero/falso a parole. */
export function valueText(v) {
    if (v === true) return t('tm.chg.yes');
    if (v === false) return t('tm.chg.no');
    return tmValueText(v) || '—';
}
/** Il titolo di un parametro di progetto (VLAN 20, Rack A, VLAN di gestione…). */
export function areaTitle(e) {
    if (e.area === 'vlanRole') { const k = TM_ROLE_LABELS[e.id]; return k ? t(k) : String(e.id); }
    const k = TM_AREA_LABELS[e.area];
    return k ? t(k, { id: e.label || e.id }) : String(e.label || e.id);
}

// `go` (facoltativo) rende la riga CLICCABILE: porta al campo nel pannello Proprieta' (src/app-time-changes.js). Il riferimento sta in un elenco (`go.list`),
// la riga porta solo l'indice: nessun id dentro gli attributi HTML.
const _row = (title, before, after, by, goAttr) =>
    '<div class="tt-d-row' + (goAttr ? ' go' : '') + '"' + (goAttr || '') + '><span class="tt-d-k">' + escapeHTML(title) + '</span>' +
    '<span class="tt-d-v"><span class="tt-d-old' + (before === '—' ? ' none' : '') + '">' + escapeHTML(before) + '</span><i class="fas fa-arrow-right tt-d-arr" aria-hidden="true"></i><span class="tt-d-new">' + escapeHTML(after) + '</span></span>' +
    (by === 'read' ? '<span class="tt-d-tag">' + escapeHTML(t('tm.chg.readTag')) + '</span>' : '') + '</div>';

/** Le righe «campo: prima → dopo» di un elenco di differenze (apparato, cavo). Al massimo `max`, poi «… e altri n». */
export function fieldsHtml(fields, max, go) {
    const L = Array.isArray(fields) ? fields : [];
    const lim = max > 0 ? max : L.length;
    const attr = (f) => {
        if (!go) return '';
        go.list.push(Object.assign({}, go.base, { f }));
        return ' data-go="' + go.key + (go.list.length - 1) + '" tabindex="0" title="' + escapeHTML(t('tm.chg.goTip')) + '"';
    };
    let h = L.slice(0, lim).map((f) => _row(fieldTitle(f), valueText(f.before), valueText(f.after), f.by, attr(f))).join('');
    if (L.length > lim) h += '<div class="tt-d-more">' + escapeHTML(t('tm.chg.more', { n: L.length - lim })) + '</div>';
    return h;
}
/** Le righe di un parametro di progetto: i suoi campi se e' un record, altrimenti prima → dopo del valore. */
export function areaHtml(e) {
    if (Array.isArray(e.fields) && e.fields.length) return fieldsHtml(e.fields);
    return _row(areaTitle(e), valueText(e.before), valueText(e.after), null);
}
/** Lo stesso in testo semplice, per il `title` di un nodo: «Modello: — → X1». */
export function fieldsText(fields, max) {
    const L = Array.isArray(fields) ? fields : [];
    const lim = max > 0 ? max : 6;
    const out = L.slice(0, lim).map((f) => fieldTitle(f) + ': ' + valueText(f.before) + ' → ' + valueText(f.after));
    if (L.length > lim) out.push(t('tm.chg.more', { n: L.length - lim }));
    return out.join('\n');
}
/** Il riassunto di una riga d'elenco: i primi nomi di campo, poi «+n». */
export function fieldsSummary(fields) {
    const L = Array.isArray(fields) ? fields : [];
    const names = [];
    L.forEach((f) => { const n = fieldTitle(f); if (names.indexOf(n) < 0) names.push(n); });
    return names.length <= 3 ? names.join(', ') : names.slice(0, 2).join(', ') + ' +' + (names.length - 2);
}

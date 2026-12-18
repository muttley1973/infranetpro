// ============================================================
// LA PILLOLA DELLA VLAN — un segno solo per «questa è una VLAN», in tutta l'app
// ============================================================
// Pallino del colore della VLAN + «VLAN 10», su fondo neutro: la stessa pillola del pannello Reti e VLAN
// (`.net-chip-vlan`). Dove una VLAN e' nominata si disegna questa, non il testo con una pallina a parte; il colore e' quello che la VLAN
// ha nella legenda della topologia (`state.vlanColors`), neutro se non ne ha.
// Quattro misure, scelte dal contesto: `lg` (accanto a un campo da compilare), `md` (come il pannello), `sm` (dentro una scheda o una riga), `xs` (dentro una frase o un tooltip).
// Le pillole che c'erano gia' (pannello VLAN, legenda della topologia, cavo con le VLAN del trunk) tengono la loro misura.
// Fuori dall'HTML (un `<option>`, un tooltip, un toast) una pillola non si puo' disegnare: li' resta il testo «VLAN 10».
// ============================================================
import { store } from './store.js';
import { escapeHTML } from './app-util.js';

const NEUTRAL = '#8b949e';
const _isVlan = (n) => Number.isInteger(n) && n >= 1 && n <= 4094;
const _color = (n) => (store.state.vlanColors && store.state.vlanColors[String(n)]) || NEUTRAL;

/** La pillola come stringa HTML. Un valore che non e' una VLAN (vuoto, «—», un testo) torna com'e', senza pillola.
 *  @param {number|string} vid
 *  @param {{size?: 'xs'|'sm'|'md'|'lg', name?: boolean}} [o]  `name`: accanto alla pillola, in grigio, il nome dichiarato della VLAN */
export function vlanPillHtml(vid, o) {
  const n = Number(vid);
  if (!_isVlan(n)) return escapeHTML(String(vid == null ? '' : vid));
  const opt = o || {};
  const nome = opt.name ? String((store.state.vlanNames || {})[n] || (store.state.vlanNames || {})[String(n)] || '') : '';
  const label = nome ? `<span class="vlan-pill-name">${escapeHTML(nome)}</span>` : '';
  // Ogni valore passa da escapeHTML dove entra nel template: cosi' lo scanner dell'escaping lo dimostra sicuro e le chiamate a questa funzione restano assolte.
  return `<span class="vlan-pill vp-${escapeHTML(String(opt.size || 'sm'))}"><i class="vlan-dot" style="background:${escapeHTML(_color(n))}"></i>VLAN ${escapeHTML(String(n))}</span>` + label;
}

/** Un elenco di VLAN come pillole (le prime `max`, poi «+N»). L'elenco puo' essere gia' di numeri o un testo «1,10-12,20». */
export function vlanPillsHtml(list, o) {
  const opt = o || {};
  const max = opt.max || 6;
  const ids = (Array.isArray(list) ? list : String(list == null ? '' : list).split(/[,\s]+/))
    .flatMap((x) => {
      const s = String(x).trim(); const m = /^(\d+)-(\d+)$/.exec(s);
      if (!m) return s ? [Number(s)] : [];
      const a = Number(m[1]), b = Number(m[2]);
      return b >= a && b - a < 4096 ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [];
    }).filter(_isVlan);
  if (!ids.length) return '';
  const shown = ids.slice(0, max).map((v) => vlanPillHtml(v, { size: opt.size })).join(' ');
  const more = ids.length > max ? `<span class="vlan-pill-more">+${escapeHTML(String(ids.length - max))}</span>` : '';
  return `<span class="vlan-pills">${shown}${more}</span>`;
}

/** La stessa pillola come elemento DOM (per i moduli che costruiscono con createElement). */
export function vlanPillEl(vid, o) {
  const wrap = document.createElement('span');
  wrap.innerHTML = vlanPillHtml(vid, o);   // l'HTML esce da vlanPillHtml, che esegue l'escape di ogni valore
  return wrap.childNodes.length === 1 && wrap.firstChild.nodeType === 1 ? wrap.firstChild : wrap;
}

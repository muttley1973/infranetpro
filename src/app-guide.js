// ============================================================
// GUIDA — la scheda «Guida» del pannello destro: l'argomento giusto, dal pannello da cui arrivi
// ------------------------------------------------------------
// Una scheda in piu' accanto a Rack · Proprieta' · Assistente (una scheda completa: icona e scritta sempre visibili). Non ha un testo solo ma
// un ARGOMENTO per pannello — Generale, Rack, Dispositivo, Porta, Cavo, Assistente, Time Machine (lib/guide-topics.js) — e si apre su quello di dove
// eri: dal Rack la guida del rack, dalle Proprieta' di una porta quella della porta, dalla planimetria (nessun pannello scelto) la generale.
// Una riga di argomenti in cima permette di passare agli altri senza tornare indietro.
//
// In fondo: «Apri il capitolo «…»» (il manuale PDF, alla pagina di quel capitolo: `GET /manual/<lingua>#page=N`, con la pagina presa da
// `manual-index.json`, che la build dei manuali riscrive ogni volta) · «Apri la guida completa» (il manuale dall'inizio) · «Chiudi la guida»
// (si torna alla scheda di prima).
//
// Solo lettura e testo: niente scrive nel progetto. I testi sono nel dizionario (`guide.<argomento>.*`), in italiano e in inglese.
// ⚠️ REGOLA (utente, 02/12/2026): a ogni rigenerazione dei PDF si aggiorna anche questa Guida; la tiene un test (test/guide-manual.test.js,
// i timbri dei capitoli in lib/guide-topics.js). ⚠️ I punti descrivono comandi che ESISTONO oggi: un punto che nomina un tasto cambiato e' una
// guida che mente, e test/guide.test.js tiene allineati i nomi dei comandi con quelli del dizionario.
// ============================================================
import { store } from './store.js';
import { t, getLang } from './_bridge.js';
import { escapeHTML } from './app-util.js';
import { TYPES } from './app-types.js';
import { switchRightTab } from './app-props-tabs.js';
import { registerClickActions } from './app-delegation.js';
import { GUIDE_TOPICS, guideTopic, guideKey, guideTopicFor } from '../lib/guide-topics.js';
import { targetName, targetState, showTarget, clearHalo, setGuideNode } from './app-guide-show.js';   // «Mostrami»: accende il comando di cui parla il punto

let _prev = null;        // l'ultima scheda del pannello destro in cui si era (null: nessuna scelta ancora → guida generale); «Chiudi la guida» ci torna
let _topic = 'general';  // l'argomento in vista
let _index = null;       // manual-index.json (capitoli, titoli, pagine): arriva dopo, la guida funziona anche senza
let _indexAsked = false;

function _projectName() {
  const sel = document.getElementById('project-select');
  const o = sel && sel.selectedOptions && sel.selectedOptions[0];
  return String((o && o.textContent) || '').trim();
}
// Lo stesso conteggio della sotto-header (i device «indirizzabili»): una definizione sola, mai una seconda.
function _devices() {
  const nodes = store.state && Array.isArray(store.state.nodes) ? store.state.nodes : [];
  const stats = (typeof computeSubbarStats === 'function') ? computeSubbarStats(nodes, TYPES) : null;
  return stats && Number.isFinite(stats.addressable) ? stats.addressable : null;
}
const _lang = () => (getLang() === 'en' ? 'en' : 'it');

// Il capitolo del manuale a cui porta l'argomento: il primo dei suoi che l'indice conosce (con titolo e pagina nella lingua della pagina).
function _chapter(tp) {
  const ch = _index && _index.chapters;
  if (!ch) return null;
  for (const id of tp.chapters) {
    const c = Object.prototype.hasOwnProperty.call(ch, id) ? ch[id] : null, l = c && c[_lang()];
    if (l && l.title) return { id, title: String(l.title), page: Number.isFinite(l.page) && l.page > 0 ? l.page : 0 };
  }
  return null;
}
const _manualUrl = (page) => '/manual/' + _lang() + (page ? '#page=' + page : '');
const _chapterBtnHtml = (ch) => '<button type="button" class="toolbar-btn primary" data-act="guide-chapter" data-chapter="' + escapeHTML(ch.id) + '"><i class="fas fa-book-open" aria-hidden="true"></i> ' + escapeHTML(t('guide.openChapter', { title: ch.title })) + '</button>';

// La riga di tasti «Mostrami» sotto un punto (solo gli argomenti che dichiarano `show`): un tasto per comando; spento, col perche', se serve un apparato e non c'e'.
function _showRow(tp, i) {
  const ids = tp.show && tp.show[i];
  if (!ids || !ids.length) return '';
  let btns = '', why = '';
  for (const sid of ids) {
    const st = targetState(sid), nm = targetName(sid);
    btns += '<button type="button" class="guide-show" data-act="guide-show" data-show="' + sid + '"' + (st.ok ? '' : ' disabled aria-disabled="true"') + '><i class="fas fa-eye" aria-hidden="true"></i> ' + escapeHTML(t('guide.show', { name: nm })) + '</button>';
    if (!st.ok) why += '<span class="guide-show-why">' + escapeHTML(t('guide.show.why', { name: nm, why: st.why })) + '</span>';
  }
  return '<div class="guide-show-row">' + btns + why + '<span class="guide-show-why guide-show-msg" role="status" aria-live="polite"></span></div>';
}

function _html() {
  const tp = guideTopic(_topic) || guideTopic('general'), id = tp.id;
  const name = _projectName(), n = _devices();
  const sub = name ? (n != null ? t('guide.sub', { project: name, n }) : name) : '';
  const chips = GUIDE_TOPICS.map((x) => '<button type="button" class="guide-chip' + (x.id === id ? ' on' : '') + '" data-act="guide-topic" data-topic="' + x.id + '" aria-pressed="' + (x.id === id ? 'true' : 'false') + '">' +
    '<i class="fas ' + x.icon + '" aria-hidden="true"></i> ' + escapeHTML(t('guide.' + x.id + '.chip')) + '</button>').join('');
  let steps = '';
  for (let i = 1; i <= tp.points; i++) {
    steps += '<li class="guide-step"><span class="guide-n" aria-hidden="true">' + i + '</span><div><h3>' + escapeHTML(t(guideKey(id, i, 't'))) + '</h3><p>' + escapeHTML(t(guideKey(id, i, 'b'))) + '</p>' + _showRow(tp, i) + '</div></li>';
  }
  const ch = _chapter(tp);
  return '<div class="guide" data-topic="' + id + '">' +
    '<div class="guide-kicker">' + escapeHTML(t('guide.kicker')) + '</div>' +
    '<h2 class="guide-title">' + escapeHTML(t('guide.' + id + '.title')) + '</h2>' +
    (sub ? '<div class="guide-sub">' + escapeHTML(sub) + '</div>' : '') +
    '<div class="guide-chips" role="group" aria-label="' + escapeHTML(t('guide.topicsAria')) + '">' + chips + '</div>' +
    '<p class="guide-lead">' + escapeHTML(t('guide.' + id + '.lead')) + '</p>' +
    '<ol class="guide-steps">' + steps + '</ol>' +
    '<div class="guide-actions">' +
      (ch ? _chapterBtnHtml(ch) : '') +
      '<button type="button" class="toolbar-btn' + (ch ? '' : ' primary') + '" data-act="guide-full"><i class="fas fa-eye" aria-hidden="true"></i> ' + escapeHTML(t('guide.openFull')) + '</button>' +
      '<button type="button" class="toolbar-btn" data-act="guide-close"><i class="fas fa-xmark" aria-hidden="true"></i> ' + escapeHTML(t('guide.close')) + '</button>' +
    '</div></div>';
}
function _draw(focusTopic) {
  const box = document.getElementById('guide-panel-wrap');
  if (!box) return;
  clearHalo();
  box.innerHTML = _html();
  if (focusTopic) {
    box.scrollTop = 0;
    const b = box.querySelector('.guide-chip[data-topic="' + focusTopic + '"]');     // il contenitore .guide porta lo stesso attributo: senza `.guide-chip` il fuoco andava a lui
    if (b && typeof b.focus === 'function') b.focus();                    // il ridisegno non fa perdere il punto dove si era con la tastiera
  }
}
// L'indice del manuale (titoli e pagine dei capitoli) lo riscrive la build dei PDF; si chiede una volta sola e senza fretta: la guida si
// disegna subito, e quando arriva il pulsante del capitolo compare.
function _loadIndex() {
  if (_indexAsked || typeof fetch !== 'function') return;
  _indexAsked = true;
  fetch('/manual/index.json', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((j) => { if (j && j.chapters && typeof j.chapters === 'object') { _index = j; _addChapterBtn(); } })
    .catch(() => { /* niente indice: restano «Apri la guida completa» e il resto */ });
}
// Quando l'indice arriva la guida e' gia' in vista (e magari si sta gia' agendo su un pulsante): NON si ridisegna, si AGGIUNGE soltanto il pulsante
// del capitolo in testa alle azioni. Ridisegnare staccava dal DOM i pulsanti appena trovati (l'e2e lo vide: «Element is not attached to the DOM»).
function _addChapterBtn() {
  const box = document.getElementById('guide-panel-wrap'), acts = box && box.querySelector('.guide-actions');
  if (!acts || acts.querySelector('[data-act="guide-chapter"]')) return;
  const tp = guideTopic(_topic), ch = tp && _chapter(tp);
  if (!ch) return;
  acts.insertAdjacentHTML('afterbegin', _chapterBtnHtml(ch));
  const full = acts.querySelector('[data-act="guide-full"]');
  if (full) full.classList.remove('primary');                              // il primario e' il capitolo, come nel ridisegno completo
}
// Si torna a dove si era; se quella scheda non c'e' piu' (le «Cambiamenti» esistono solo guardando il passato) si torna al Rack.
function _back() {
  const tab = _prev && document.getElementById('tab-' + _prev);
  switchRightTab(tab && !tab.hidden ? _prev : 'rack');
}

// `switchRightTab` (src/app-props-tabs.js) avvisa a ogni cambio di scheda: si ricorda da quale scheda si veniva, e quando tocca alla guida
// si sceglie l'argomento (la scheda di provenienza + cosa e' selezionato) e si disegna (progetto, lingua e numero di device sono quelli di ADESSO).
document.addEventListener('inp:right-tab', (ev) => {
  const tab = ev.detail && ev.detail.tab;
  if (tab === 'guide') {
    setGuideNode(store.selId && store.selType === 'node' ? store.selId : null);   // l'apparato scelto prima di aprire la Guida (v. app-guide-show.js)
    _topic = guideTopicFor({ tab: _prev, selType: store.selId ? store.selType : null });
    _loadIndex();
    _draw();
  } else if (tab) _prev = tab;
});

registerClickActions({
  'guide-full':    () => { window.open(_manualUrl(0), '_blank', 'noopener'); },
  'guide-chapter': () => {
    const tp = guideTopic(_topic), c = tp && _chapter(tp);
    if (c) window.open(_manualUrl(c.page), '_blank', 'noopener');
  },
  'guide-topic':   (el) => { const id = el && el.dataset && el.dataset.topic; if (guideTopic(id)) { _topic = id; _draw(id); } },
  'guide-close':   () => _back(),
  'guide-show':    async (el) => {
    const r = await showTarget(el && el.dataset && el.dataset.show);
    const msg = el && el.closest && el.closest('.guide-show-row') && el.closest('.guide-show-row').querySelector('.guide-show-msg');
    if (msg) msg.textContent = r.ok ? '' : r.why;
  },
});

// ============================================================
// GUIDA — la scheda «Guida» del pannello destro: l'argomento giusto, dal pannello da cui arrivi
// ------------------------------------------------------------
// Una scheda in piu' accanto a Rack · Proprieta' · Assistente (una scheda completa: icona e scritta sempre visibili). Non ha un testo solo ma
// un ARGOMENTO per pannello — Generale, Rack, Dispositivo, Porta, Cavo, Assistente, Time Machine (lib/guide-topics.js) — e si apre su quello di dove
// eri: dal Rack la guida del rack, dalle Proprieta' di una porta quella della porta, dalla planimetria (nessun pannello scelto) la generale.
// Una riga di argomenti in cima permette di passare agli altri senza tornare indietro.
//
// In fondo: «Apri il capitolo «…»» · «Tutti i capitoli» · «Chiudi la guida» (si torna alla scheda di prima). Il manuale si LEGGE QUI, nella scheda,
// senza aprire il PDF: il capitolo arriva da `GET /manual/chapter/<lingua>/<id>` (un frammento HTML che la build dei manuali ripulisce con una
// whitelist: _local/tools/manuali/chapters.js → manual-chapters/), l'elenco da `manual-index.json`. Tre viste: l'argomento, l'elenco dei capitoli,
// il capitolo letto; «Torna alla guida» riporta all'argomento. Sotto ogni punto che ha una sezione del manuale che ne parla (`GUIDE_MORE`, lib/guide-topics.js)
// c'e' «Dettagli nel manuale»: apre il capitolo GIA' scorso a quella sezione. In testa a ogni capitolo, l'elenco delle sue sezioni (i titoli `<h3>`): un clic salta.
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
import { GUIDE_TOPICS, guideTopic, guideKey, guideTopicFor, guideMore } from '../lib/guide-topics.js';
import { targetName, targetState, showTarget, clearHalo, setGuideNode } from './app-guide-show.js';   // «Mostrami»: accende il comando di cui parla il punto

let _prev = null;        // l'ultima scheda del pannello destro in cui si era (null: nessuna scelta ancora → guida generale); «Chiudi la guida» ci torna
let _topic = 'general';  // l'argomento in vista
let _index = null;       // manual-index.json (capitoli, titoli, pagine): arriva dopo, la guida funziona anche senza
let _indexAsked = false;
let _view = 'topic';     // 'topic' (l'argomento) · 'list' (tutti i capitoli) · 'read' (un capitolo letto qui)
let _read = null;        // { id, state: 'loading' | 'ok' | 'error', html }: il capitolo in lettura
const _docs = Object.create(null);   // i capitoli gia' scaricati: '<lingua>/<id>' → frammento HTML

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

// Il capitolo (id) con titolo, riga di presentazione e numero nella lingua della pagina, dall'indice; null se l'indice non lo conosce.
function _chapterInfo(id) {
  const ch = _index && _index.chapters;
  const c = ch && Object.prototype.hasOwnProperty.call(ch, id) ? ch[id] : null, l = c && c[_lang()];
  return l && l.title ? { id, num: c.num, title: String(l.title), desc: String(l.desc || '') } : null;
}
const _navBtns = (list) =>
  '<button type="button" class="toolbar-btn' + (list ? '' : ' primary') + '" data-act="guide-back"><i class="fas fa-arrow-left" aria-hidden="true"></i> ' + escapeHTML(t('guide.back')) + '</button>' +
  '<button type="button" class="toolbar-btn" data-act="guide-full"><i class="fas fa-list" aria-hidden="true"></i> ' + escapeHTML(t('guide.openFull')) + '</button>' +
  '<button type="button" class="toolbar-btn" data-act="guide-close"><i class="fas fa-xmark" aria-hidden="true"></i> ' + escapeHTML(t('guide.close')) + '</button>';

// L'elenco di tutti i capitoli del manuale: ognuno si apre qui.
function _listHtml() {
  const ch = _index && _index.chapters;
  let items = '';
  if (ch) {
    for (const id of Object.keys(ch)) {
      const c = _chapterInfo(id);
      if (c) items += '<li><button type="button" class="guide-toc-item" data-act="guide-chapter" data-chapter="' + escapeHTML(id) + '"><span class="guide-n" aria-hidden="true">' + escapeHTML(String(c.num)) + '</span><span><strong>' + escapeHTML(c.title) + '</strong><span class="guide-toc-desc">' + escapeHTML(c.desc) + '</span></span></button></li>';
    }
  }
  return '<div class="guide" data-view="list">' +
    '<div class="guide-kicker">' + escapeHTML(t('guide.kicker')) + '</div>' +
    '<h2 class="guide-title">' + escapeHTML(t('guide.tocTitle')) + '</h2>' +
    '<p class="guide-lead">' + escapeHTML(t('guide.tocLead')) + '</p>' +
    (items ? '<ol class="guide-toc">' + items + '</ol>' : '<p class="guide-doc-msg" role="status">' + escapeHTML(t('guide.noIndex')) + '</p>') +
    '<div class="guide-actions">' +
      '<button type="button" class="toolbar-btn primary" data-act="guide-back"><i class="fas fa-arrow-left" aria-hidden="true"></i> ' + escapeHTML(t('guide.back')) + '</button>' +
      '<button type="button" class="toolbar-btn" data-act="guide-close"><i class="fas fa-xmark" aria-hidden="true"></i> ' + escapeHTML(t('guide.close')) + '</button>' +
    '</div></div>';
}
// Il frammento del capitolo, preparato per la lettura: ogni sezione (`<h3>`) prende un id `guide-sec-<n>` (n = la sua posizione nel capitolo, da 1: lo stesso numero di
// GUIDE_MORE) e, se sono piu' d'una, in testa va l'elenco delle sezioni. I titoli dell'elenco entrano come TESTO (mai come marcatura).
function _prepare(html) {
  if (typeof document === 'undefined' || !document.createElement) return html;
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const hs = Array.from(tpl.content.querySelectorAll('h3'));
  hs.forEach((h, i) => { h.id = 'guide-sec-' + (i + 1); h.tabIndex = -1; });
  if (hs.length > 1) {
    const nav = document.createElement('nav');
    nav.className = 'guide-secs';
    nav.setAttribute('aria-label', t('guide.sections'));
    const cap = document.createElement('div');
    cap.className = 'guide-secs-title';
    cap.textContent = t('guide.sections');
    nav.appendChild(cap);
    hs.forEach((h, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'guide-sec-link';
      b.setAttribute('data-act', 'guide-section'); b.setAttribute('data-section', String(i + 1));
      b.textContent = h.textContent.replace(/\s+/g, ' ').trim();
      nav.appendChild(b);
    });
    tpl.content.insertBefore(nav, tpl.content.firstChild);
  }
  const box = document.createElement('div');
  box.appendChild(tpl.content);
  return box.innerHTML;
}
// Va alla sezione `n` del capitolo in lettura: la porta in cima al pannello, con un lampo breve (spento con «meno movimento») e la tastiera li'.
function _goSection(n) {
  const k = Number(n), box = document.getElementById('guide-panel-wrap');
  const h = Number.isInteger(k) && k > 0 && box ? box.querySelector('#guide-sec-' + k) : null;
  if (!h) return false;
  h.scrollIntoView({ block: 'start' });
  if (h.focus) h.focus({ preventScroll: true });
  h.classList.remove('guide-sec-flash'); void h.offsetWidth; h.classList.add('guide-sec-flash');
  return true;
}

// Il capitolo letto qui. Il testo e' un frammento gia' ripulito dalla build dei manuali (whitelist di tag e di attributi) e servito da una rotta a lista fissa.
function _docInner() {
  if (!_read || _read.state === 'loading') return '<p class="guide-doc-msg" role="status">' + escapeHTML(t('guide.loading')) + '</p>';
  if (_read.state === 'error') return '<p class="guide-doc-msg" role="alert">' + escapeHTML(t('guide.readError')) + '</p>';
  return _read.html;
}
function _readHtml() {
  const c = _chapterInfo(_read.id) || { id: _read.id, num: '', title: _read.id, desc: '' };
  return '<div class="guide guide-reader" data-view="read" data-chapter="' + escapeHTML(c.id) + '">' +
    '<div class="guide-kicker">' + escapeHTML(t('guide.chapterKicker', { n: c.num })) + '</div>' +
    '<h2 class="guide-title" tabindex="-1">' + escapeHTML(c.title) + '</h2>' +
    (c.desc ? '<div class="guide-sub">' + escapeHTML(c.desc) + '</div>' : '') +
    '<div class="guide-actions guide-actions-top">' + _navBtns(false) + '</div>' +
    '<div class="guide-doc">' + _docInner() + '</div>' +
    '<div class="guide-actions">' + _navBtns(false) + '</div></div>';
}

// «Dettagli nel manuale» sotto un punto: solo dove `GUIDE_MORE` dice quale sezione ne parla (il numero della sezione si risolve al clic, nella lingua di ALLORA).
function _moreRow(tp, i) {
  if (!guideMore(tp.id, i, _lang())) return '';
  return '<div class="guide-more-row"><button type="button" class="guide-more" data-act="guide-more" data-point="' + i + '" aria-label="' + escapeHTML(t('guide.moreAria', { title: t(guideKey(tp.id, i, 't')) })) + '"><i class="fas fa-book-open" aria-hidden="true"></i> ' + escapeHTML(t('guide.more')) + '</button></div>';
}

function _html() {
  if (_view === 'list') return _listHtml();
  if (_view === 'read' && _read) return _readHtml();
  const tp = guideTopic(_topic) || guideTopic('general'), id = tp.id;
  const name = _projectName(), n = _devices();
  const sub = name ? (n != null ? t('guide.sub', { project: name, n }) : name) : '';
  const chips = GUIDE_TOPICS.map((x) => '<button type="button" class="guide-chip' + (x.id === id ? ' on' : '') + '" data-act="guide-topic" data-topic="' + x.id + '" aria-pressed="' + (x.id === id ? 'true' : 'false') + '">' +
    '<i class="fas ' + x.icon + '" aria-hidden="true"></i> ' + escapeHTML(t('guide.' + x.id + '.chip')) + '</button>').join('');
  let steps = '';
  for (let i = 1; i <= tp.points; i++) {
    steps += '<li class="guide-step"><span class="guide-n" aria-hidden="true">' + i + '</span><div><h3>' + escapeHTML(t(guideKey(id, i, 't'))) + '</h3><p>' + escapeHTML(t(guideKey(id, i, 'b'))) + '</p>' + _showRow(tp, i) + _moreRow(tp, i) + '</div></li>';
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
    .catch(() => { /* niente indice: l'elenco dei capitoli dice che non c'e', e il resto della guida funziona */ });
}
// Quando l'indice arriva la guida e' gia' in vista (e magari si sta gia' agendo su un pulsante): NON si ridisegna, si AGGIUNGE soltanto il pulsante
// del capitolo in testa alle azioni. Ridisegnare staccava dal DOM i pulsanti appena trovati (l'e2e lo vide: «Element is not attached to the DOM»).
function _addChapterBtn() {
  const box = document.getElementById('guide-panel-wrap'), acts = box && box.querySelector('.guide-actions');
  if (!acts || acts.querySelector('[data-act="guide-chapter"]') || _view !== 'topic') return;
  if (_view !== 'topic') return;                                           // l'elenco e la lettura non hanno il pulsante del capitolo da aggiungere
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
    _view = 'topic'; _read = null;
    _loadIndex();
    _draw();
  } else if (tab) _prev = tab;
});

// Il capitolo si scarica una volta per lingua e si tiene; mentre arriva si vede «Carico…», se non arriva si dice e si puo' tornare indietro.
function _openChapter(id, section) {
  const lang = _lang(), key = lang + '/' + id;
  _view = 'read';
  _read = { id, section: section || 0, state: Object.prototype.hasOwnProperty.call(_docs, key) ? 'ok' : 'loading', html: _docs[key] || '' };
  _draw();
  const box = document.getElementById('guide-panel-wrap');
  if (box) { box.scrollTop = 0; const h = box.querySelector('.guide-title'); if (h && h.focus) h.focus({ preventScroll: true }); }
  if (_read.state === 'ok') { if (_read.section) _goSection(_read.section); return; }
  if (typeof fetch !== 'function') return;
  fetch('/manual/chapter/' + lang + '/' + encodeURIComponent(id), { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.text() : Promise.reject(new Error('http ' + r.status))))
    .then((html) => { _docs[key] = _prepare(html); _readArrived(id, 'ok', _docs[key]); })
    .catch(() => _readArrived(id, 'error', ''));
}
// Arriva il testo: se si sta ancora leggendo QUEL capitolo si riempie solo il riquadro del testo (il resto del pannello non si tocca).
function _readArrived(id, state, html) {
  if (_view !== 'read' || !_read || _read.id !== id) return;
  _read.state = state; _read.html = html;
  const doc = document.querySelector('#guide-panel-wrap .guide-doc');
  if (doc) doc.innerHTML = _docInner();
  if (state === 'ok' && _read.section) _goSection(_read.section);
}

registerClickActions({
  'guide-full':    () => { _view = 'list'; _read = null; _draw(); const box = document.getElementById('guide-panel-wrap'); if (box) box.scrollTop = 0; },
  'guide-more':    (el) => {
    const i = Number(el && el.dataset && el.dataset.point), m = Number.isInteger(i) ? guideMore(_topic, i, _lang()) : null;
    if (m) _openChapter(m.chapter, m.section);
  },
  'guide-section': (el) => { _goSection(el && el.dataset && el.dataset.section); },
  'guide-back':    () => { _view = 'topic'; _read = null; _draw(); const box = document.getElementById('guide-panel-wrap'); if (box) box.scrollTop = 0; },
  'guide-chapter': (el) => {
    const id = el && el.dataset && el.dataset.chapter;
    if (id && _chapterInfo(id)) _openChapter(id);
  },
  'guide-topic':   (el) => { const id = el && el.dataset && el.dataset.topic; if (guideTopic(id)) { _topic = id; _draw(id); } },
  'guide-close':   () => _back(),
  'guide-show':    async (el) => {
    const r = await showTarget(el && el.dataset && el.dataset.show);
    const msg = el && el.closest && el.closest('.guide-show-row') && el.closest('.guide-show-row').querySelector('.guide-show-msg');
    if (msg) msg.textContent = r.ok ? '' : r.why;
  },
});

// ============================================================
// TIME MACHINE — la barra sotto la mappa: l'evoluzione del progetto nel tempo
// ------------------------------------------------------------
// Sotto la planimetria, con un bordo (e una linguetta che la nasconde o la mostra) come quello del pannello di destra. A sinistra
// l'orologio; poi i NOMI delle corsie in una colonna fissa (fuori dall'asse: sull'asse una linea o una barra passava sopra la
// scritta) e l'asse, in cinque corsie divise da una linea sottile:
//   · NODI .......... una linea a gradino: quanti nodi c'erano (dalle fotografie e dalle Verifiche: stessa definizione, v. lib/time-machine.js);
//   · CAVI .......... idem per i cavi, con la sua scala (una scala sola schiacciava quella che varia di meno);
//   · FOTOGRAFIE .... un punto per ogni fotografia del progetto (quelle vicine si fondono in un numero); un clic mostra il PASSATO;
//   · MODIFICHE ..... il giornale (chi ha aggiunto, tolto, cambiato che cosa), colorato per tipo;
//   · VERIFICHE ..... una barretta per Verifica, ambra se aveva disallineamenti.
// Sotto l'ultima corsia c'e' la riga delle date: nessuna corsia la tocca (lo prova il test e2e «nessun testo ne' segno si sovrappone»).
// A destra «ADESSO» (come il LIVE di Prospix): acceso quando si guarda il presente, un clic ci riporta.
//
// COME SI MUOVE (come la timeline di Prospix): la ROTELLA cambia la finestra — avanti = piu' dettaglio (da un anno fino a 15 minuti),
// indietro = piu' tempo — attorno al punto dove sta il mouse; Maiusc + rotella (o la rotella di lato) fa scorrere il tempo; si
// trascina con il mouse o con il dito; con l'asse a fuoco: frecce, Home, Fine, + e −.
//
// ✅ Solo un AMMINISTRATORE la vede (le rotte dello storico lo sono: le fotografie contengono le credenziali SNMP). Un progetto senza
// storia mostra comunque la barra, con la sua linguetta: la prima fotografia nasce al primo Salva.
// ⚠️ Mostra l'evoluzione; per VEDERE il passato su pianta e rack c'e' `src/app-time-travel.js` (sola lettura, cartello, fantasmi).
// ⚠️ Chiusa all'inizio: la barra prende ~200 px alla pianta, e si apre una volta sola (la scelta si ricorda nel browser).
// ============================================================
import { store } from './store.js';
import { t, getLang } from './_bridge.js';
import { escapeHTML } from './app-util.js';
import { isViewer, isTimeTravel, canDo } from './app-viewer-lock.js';
import { enterTimeTravel, exitTimeTravel } from './app-time-travel.js';
import { createSnapshot, fetchSnapshots, fetchTimeline } from './app-snapshots.js';
import { openAuditLog } from './app-audit.js';
import { showPrompt } from './app-core.js';
import { _showToast } from './app.js';
import { driftActionable } from '../lib/drift-report.js';
import { TM_SCALES, tmParseAt, tmPickScale, tmClampEnd, tmTicks, tmGroupPoints, tmSamples, tmCurve, tmAuditKind, tmBin, tmDelta } from '../lib/time-machine.js';
import { nodeIdMax, mergeNodeIdSeq } from '../lib/node-ids.js';   // gli id delle fotografie alzano il contatore del progetto

const KEY_OPEN = 'inp-tm-open';
const RESERVE = 64;                       // a destra dell'asse: l'etichetta «adesso» e gli ultimi valori
const COMPACT = 960;                      // sotto questa larghezza (px) della colonna della mappa: bottoni a sola icona nella striscia del passato, legenda corta e titolo a icona nell'intestazione
const NARROW = 520;                       // sotto questa larghezza (px) della colonna della mappa l'asse non ha piu' posto: la barra si nasconde
const GAP = 24;                           // sotto questa distanza (px) due fotografie si fondono in un numero
// Le corsie, dall'alto: altezza di ciascuna (px). Una linea sottile (1 px) sta fra una e l'altra; la posizione di ognuna (`Y`) e delle
// linee (`SEPS`) si CALCOLA da qui, cosi' cambiare un'altezza non lascia una corsia sopra la linea dell'altra. Il totale (126 px) lascia
// libera la riga delle date in fondo all'asse (~145 px).
const LANES = [['nodes', 27, 'tm.lane.nodes'], ['cables', 27, 'tm.lane.cables'], ['snap', 32, 'tm.lane.snaps'], ['chg', 18, 'tm.lane.changes'], ['ver', 18, 'tm.lane.verifs']];
const Y = {}, LH = {}, SEPS = [];
(() => { let y = 0; LANES.forEach(([k, h], i) => { Y[k] = y; LH[k] = h; y += h; if (i < LANES.length - 1) { SEPS.push(y); y += 1; } }); })();
const PAD = 3;                            // aria sopra e sotto la linea a gradino dentro la sua corsia
const BAR = 14;                           // altezza massima di una barretta (modifiche, Verifiche)
const RAIL = Y.snap + LH.snap / 2;        // la guida su cui stanno i pallini delle fotografie

let _snaps = [], _verifs = [], _pid = null, _tok = 0;
let _open = false, _scale = TM_SCALES.findIndex((s) => s.k === '6w'), _end = null;
let _groups = [], _drag = null, _dopo = false, _rot = 0, _tRot = 0, _tZoom = 0, _mounted = false, _reload = 0;

try { _open = localStorage.getItem(KEY_OPEN) === '1'; } catch (_) { _open = false; }

const $ = (id) => document.getElementById(id);
const lang = () => { try { return getLang(); } catch (_) { return 'it'; } };
const fmt = (ms, o) => { try { return new Date(ms).toLocaleString(lang(), o || { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch (_) { return String(ms); } };
const plural = (n, k) => t('tm.' + k + (n === 1 ? '1' : 'N'), { n });

const visibile = () => canDo('history.view') && !isViewer() && !!store.currentProjectId && !!store.state;

// ── i dati ───────────────────────────────────────────────────────────────────────────────────────────────────────────────
function _auditItems() {
  const log = store.state && Array.isArray(store.state.auditLog) ? store.state.auditLog : [];
  const out = [];
  for (const e of log) { const k = tmAuditKind(e && e.action), ms = tmParseAt(e && e.ts); if (k && Number.isFinite(ms)) out.push({ t: ms, kind: k }); }
  return out;
}
function _oldest() {
  let m = Infinity;
  _snaps.forEach((s) => { if (s.t < m) m = s.t; });
  _verifs.forEach((v) => { const x = tmParseAt(v && v.at); if (x < m) m = x; });
  _auditItems().forEach((a) => { if (a.t < m) m = a.t; });
  return Number.isFinite(m) ? m : NaN;
}
async function _load() {
  const pid = store.currentProjectId;
  if (!pid || isViewer() || !canDo('history.view')) { _snaps = []; _verifs = []; _pid = null; _sync(); return; }
  const mio = ++_tok;
  const [sn, tl] = await Promise.all([fetchSnapshots(), fetchTimeline(5000)]);
  if (mio !== _tok || pid !== store.currentProjectId) return;
  _snaps = (sn || []).map((m) => Object.assign({}, m, { t: tmParseAt(m.at) })).filter((m) => Number.isFinite(m.t)).sort((a, b) => a.t - b.t);
  _verifs = Array.isArray(tl) ? tl : [];
  // Gli id piu' alti delle fotografie (`idTop`) alzano il contatore del progetto (lib/node-ids.js): un apparato nuovo non riprende
  // l'id di uno che esiste in una fotografia, anche se lo si era cancellato prima della 2.18.0. Solo sullo stato VIVO, mai su un
  // passato che si sta guardando. Non sporca il documento: e' contabilita', viaggia col prossimo salvataggio.
  if (!store._timeTravel && store.state) {
    const ids = [];
    (sn || []).forEach((m) => { if (m && typeof m.idTop === 'string' && m.idTop) ids.push(...m.idTop.split(' ')); });
    if (ids.length) store.state.idSeq = mergeNodeIdSeq(store.state.idSeq, nodeIdMax(ids));
  }
  if (_pid !== pid) { _pid = pid; _scale = tmPickScale(_oldest(), Date.now()); _end = null; }   // un altro progetto: la finestra parte da tutta la sua storia
  _sync();
}
function _reloadSoon() { clearTimeout(_reload); _reload = setTimeout(_load, 350); }

// ── la finestra di tempo ─────────────────────────────────────────────────────────────────────────────────────────────────
function _win() {
  const now = Date.now(), span = TM_SCALES[_scale].ms;
  const t1 = _end == null ? now : tmClampEnd(_end, span, now, _oldest());
  return { now, span, t1, t0: t1 - span };
}
function _setEnd(ms) {
  const now = Date.now();
  const e = tmClampEnd(ms, TM_SCALES[_scale].ms, now, _oldest());
  _end = e >= now - 30000 ? null : e;
  _renderAxis(); _renderHead();
}
function _zoom(dir, anchor) {
  const n = _scale + dir;
  if (n < 0 || n >= TM_SCALES.length) return false;
  const w0 = _win();
  _scale = n;
  const span1 = TM_SCALES[n].ms;
  if (typeof anchor === 'number') _setEnd(w0.t0 + anchor * w0.span + (1 - anchor) * span1);   // quel momento resta fermo sotto il mouse
  else if (_end == null) _renderAxis();                                                         // su «adesso» ci si resta
  else _setEnd(w0.t0 + w0.span / 2 + span1 / 2);                                                // altrimenti si resta attorno al centro
  _renderHead();
  return true;
}

// ── il disegno ───────────────────────────────────────────────────────────────────────────────────────────────────────────
function _kindLabel(m) { return m.label ? '«' + m.label + '»' : t('storia.reason.' + (m.reason || 'save')); }
function _deltaParts(i) {
  const m = _snaps[i], p = i > 0 ? _snaps[i - 1] : null;
  if (!m || !Number.isFinite(m.nodes)) return [];
  if (!p) return [{ txt: t('tm.firstSnap'), cls: '' }];
  const d = tmDelta(p, m);
  if (!d) return [];
  const parts = [];
  if (d.nodes) parts.push({ txt: (d.nodes > 0 ? '+' : '−') + plural(Math.abs(d.nodes), 'nodes'), cls: d.nodes > 0 ? 'pos' : 'neg' });
  if (d.links) parts.push({ txt: (d.links > 0 ? '+' : '−') + plural(Math.abs(d.links), 'cables'), cls: d.links > 0 ? 'pos' : 'neg' });
  return parts.length ? parts : [{ txt: t('tm.sameAsPrev'), cls: '' }];
}
// Una voce della legenda: il quadratino lo disegna il CSS (classe), il testo ha una forma lunga e una corta.
const _legItem = (cls, long, short) => '<span class="' + cls + '"><em class="l">' + escapeHTML(t(long)) + '</em><em class="s">' + escapeHTML(t(short)) + '</em></span>';
function _renderHead() {
  const head = document.querySelector('#time-machine .tm-head');
  if (!head) return;
  const tt = store._timeTravel, past = !!tt;
  const k = TM_SCALES[_scale].k;
  const idx = past ? _snaps.findIndex((s) => String(s.id) === tt.snapId) : _snaps.length - 1;
  let l1, parts = [];
  if (idx >= 0 && _snaps[idx]) {
    const m = _snaps[idx];
    // Nel passato il QUANDO e il CHI stanno gia' sull'orologio a sinistra (ora, data, «fotografia di admin»): qui resta il perche' (Salvataggio,
    // il nome dato…) — cosi' la sintesi sta su una riga anche con la barra stretta.
    l1 = past ? escapeHTMLPlain(_kindLabel(m))
              : t('tm.lastSnap', { when: fmt(m.t) });
    parts = Number.isFinite(m.nodes) ? [{ txt: plural(m.nodes, 'nodes') + ' · ' + plural(m.links, 'cables'), cls: '' }].concat(_deltaParts(idx)) : [];
  } else l1 = t('tm.noSnap');
  // Il numero delle fotografie sta sul tasto della Storia (era accanto al titolo: la colonna a sinistra e' stretta, per dare posto all'asse).
  const histTip = t('tm.historyBtn') + ' · ' + t('tm.lane.snaps') + ': ' + _snaps.length;
  const histBtn = '<button type="button" class="tm-btn" data-tm="hist" title="' + escapeHTML(histTip) + '" aria-label="' + escapeHTML(histTip) + '"><i class="fas fa-list" aria-hidden="true"></i><span class="tm-count" aria-hidden="true">' + _snaps.length + '</span></button>';
  const btn = (act, ico, tip, extra) => '<button type="button" class="tm-btn" data-tm="' + act + '" title="' + escapeHTML(tip) + '" aria-label="' + escapeHTML(tip) + '"' + (extra || '') + '><i class="fas ' + ico + '" aria-hidden="true"></i></button>';
  head.innerHTML =
    // In colonna stretta (data-tm-compact) il testo del titolo e' nascosto dal CSS e resta l'icona: il nome sta nel tooltip.
    '<div class="tm-title" title="' + escapeHTML(t('tm.title')) + '"><i class="fas fa-clock-rotate-left" aria-hidden="true"></i><b>' + escapeHTML(t('tm.title')) + '</b></div>' +
    '<i class="tm-sep" aria-hidden="true"></i>' +
    '<div class="tm-zoom" role="group" aria-label="' + escapeHTML(t('tm.windowOf', { s: t('tm.scale.' + k) })) + '">' +
      btn('out', 'fa-minus', t('tm.zoomOut'), _scale === 0 ? ' disabled' : '') +
      '<span class="tm-scale" id="tm-scale" title="' + escapeHTML(t('tm.windowOf', { s: t('tm.scale.' + k) })) + '">' + escapeHTML(t('tm.scale.' + k)) + '</span>' +
      btn('in', 'fa-plus', t('tm.zoomIn'), _scale === TM_SCALES.length - 1 ? ' disabled' : '') +
    '</div>' +
    '<div class="tm-tools">' + btn('name', 'fa-tag', t('tm.nameBtn'), past ? ' disabled' : '') + histBtn + '</div>' +
    // UNA riga sola, in carattere piu' grande: i pezzi (quando · chi · quanti nodi e cavi · cosa e' cambiato) si separano con un punto; se non
    // c'e' posto la riga si taglia con «…» e il tooltip la dice intera.
    '<div class="tm-sum' + (past ? ' lg' : '') + '" id="tm-sum"><span class="tm-sum1">' + (past ? '<b>' : '') + l1 + (past ? '</b>' : '') + '</span>' +
      parts.map((p) => '<span class="' + p.cls + '">' + escapeHTML(p.txt) + '</span>').join('') + '</div>' +
    // La LEGENDA dei colori del passato (com'era / aggiunto dopo / tolto dopo / modificato dopo): nell'intestazione, solo guardando il passato.
    // Due etichette per voce, lunga e corta: nella colonna stretta (data-tm-compact) il CSS mostra la corta e toglie «com'era» (e' lo stato di partenza),
    // perche' l'intestazione ha gia' titolo, finestra, strumenti e LIVE.
    (past ? '<div class="tm-legend" aria-hidden="true">' +
      _legItem('same', 'tm.legendSame', 'tm.legendSame') + _legItem('added', 'tm.legendAdded', 'tm.legendAddedS') + _legItem('removed', 'tm.legendRemoved', 'tm.legendRemovedS') +
      _legItem('mod', 'tm.legendMod', 'tm.legendModS') + '</div>' : '') +
    '<button type="button" class="tm-now' + (past ? '' : ' on') + '" id="tm-now" data-tm="now" aria-pressed="' + (past ? 'false' : 'true') + '" title="' + escapeHTML(t('tm.nowTip')) + '"><i class="tm-dot" aria-hidden="true"></i><span>' + escapeHTML(t('tm.now')) + '</span></button>';
  const sm = head.querySelector('#tm-sum');
  if (sm) sm.title = Array.from(sm.children).map((c) => c.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' · ');   // la riga intera, per quando e' tagliata
}
// il testo della riga di sintesi passa da innerHTML: si scappa qui (l1 contiene gia' le parti sicure)
function escapeHTMLPlain(s) { return escapeHTML(s); }

function _renderClock() {
  const el = $('tm-clock');
  if (!el) return;
  const tt = store._timeTravel;
  let time, date, note;
  if (tt) {
    const ms = tmParseAt(tt.at);
    time = new Date(ms).toLocaleTimeString(lang(), { hour: '2-digit', minute: '2-digit' });
    date = new Date(ms).toLocaleDateString(lang(), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    note = t('tm.clockPast', { by: tt.by || '—' });
  } else {
    const d = new Date();
    time = d.toLocaleTimeString(lang(), { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    date = d.toLocaleDateString(lang(), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    note = t('tm.clockNow');
  }
  el.className = 'tm-clock' + (tt ? ' past' : '');
  el.innerHTML = '<div class="tm-time"><b>' + escapeHTML(time) + '</b></div><div class="tm-date">' + escapeHTML(date) + '</div><div class="tm-note">' + escapeHTML(note) + '</div>';
}

// I nomi delle corsie: una colonna FISSA a sinistra dell'asse (non scorre con il tempo, e nessuna linea o barra ci passa sotto), con
// le stesse linee sottili dell'asse alla stessa altezza. Si ridisegna solo se cambia la lingua: sull'asse si trascina a 60 fps.
function _renderLanes() {
  const el = $('tm-lanes');
  if (!el || el.dataset.l === lang()) return;
  el.dataset.l = lang();
  // In colonna, nell'ordine dell'asse: corsia, linea di 1 px, corsia… (le quote sono quelle di Y e SEPS per costruzione). La colonna e'
  // larga quanto il nome piu' lungo (styles/14-time-machine.css): un carattere piu' largo non tronca piu' «Verifications».
  el.innerHTML = LANES.map(([, h, key], i) => (i ? '<i class="tm-hsep"></i>' : '') +
    '<span class="tm-lane" style="height:' + h + 'px" title="' + escapeHTML(t(key)) + '">' + escapeHTML(t(key)) + '</span>').join('');
}

function _renderAxis() {
  const axis = $('tm-axis');
  if (!axis || !_open || !visibile()) return;
  const W = axis.clientWidth - RESERVE;
  if (W < 160) { axis.innerHTML = ''; _groups = []; return; }
  const { now, span, t0, t1 } = _win();
  const X = (ms) => (ms - t0) / span * W;
  const px = (v) => v.toFixed(1) + 'px';
  _renderLanes();
  // Per prime nel disegno: le linee sottili fra una corsia e l'altra, cosi' ogni segno ci passa sopra.
  let h = SEPS.map((y) => '<i class="tm-hsep" style="top:' + y + 'px"></i>').join('');

  tmTicks(t0, t1, W, { locale: lang() }).forEach((k) => {
    const x = px(X(k.t));
    h += '<i class="tm-grid' + (k.major ? ' major' : '') + '" style="left:' + x + '"></i><span class="tm-tick' + (k.major ? ' major' : '') + '" style="left:' + x + '">' + escapeHTML(k.label) + '</span>';
  });
  // le due linee a gradino, una per corsia: quanti nodi e quanti cavi c'erano, ognuna con la sua scala
  const hc = LH.nodes - 2 * PAD;
  const c = tmCurve(tmSamples(_snaps, _verifs), t0, t1, W, hc);
  if (c) {
    const linea = (cls, d, k) => '<svg class="tm-curve" style="top:' + (Y[k] + PAD) + 'px" width="' + W + '" height="' + hc + '" viewBox="0 0 ' + W + ' ' + hc + '" aria-hidden="true"><path class="' + cls + '" d="' + d + '"></path></svg>';
    const valore = (cls, v, k, nome) => '<span class="tm-end ' + cls + '" style="left:' + px(W + 8) + ';top:' + (Y[k] + Math.round((LH[k] - 16) / 2)) + 'px" title="' + escapeHTML(plural(v, nome)) + '">' + v + '</span>';
    h += linea('n', c.nodes, 'nodes') + linea('c', c.cables, 'cables') + valore('n', c.lastNodes, 'nodes', 'nodes') + valore('c', c.lastCables, 'cables', 'cables');
  }

  // le fotografie
  h += '<i class="tm-rail" style="top:' + RAIL + 'px"></i>';
  const tt = store._timeTravel;
  _groups = tmGroupPoints(_snaps.map((m) => ({ id: m.id, t: m.t, label: m.label, meta: m })), t0, t1, W, GAP);
  _groups.forEach((g, i) => {
    const m = g.last.meta, sel = !!tt && g.members.some((x) => String(x.id) === tt.snapId);
    const x = px(g.x), top = RAIL + 'px';
    const tip = g.count > 1
      ? t('tm.group', { n: g.count }) + ' · ' + fmt(m.t)
      : fmt(m.t) + ' · ' + _kindLabel(m) + (m.by ? ' · ' + m.by : '') + (Number.isFinite(m.nodes) ? ' · ' + plural(m.nodes, 'nodes') + ' · ' + plural(m.links, 'cables') : '');
    if (g.count > 1) {
      h += '<button type="button" class="tm-grp' + (sel ? ' sel' : '') + (g.named ? ' named' : '') + '" data-g="' + i + '" style="left:' + x + ';top:' + top + '" title="' + escapeHTML(tip) + '" aria-label="' + escapeHTML(tip) + '">' + g.count + '</button>';
    } else {
      h += '<button type="button" class="tm-mk' + (sel ? ' sel' : '') + (m.label ? ' named' : '') + '" data-g="' + i + '" style="left:' + x + ';top:' + top + '" title="' + escapeHTML(tip) + '" aria-label="' + escapeHTML(tip) + '"><i></i></button>';
      if (m.label) {
        // A destra del punto non ci sta (li' finisce l'asse e c'e' «live»)? Allora l'etichetta va a SINISTRA. 150 = il max-width della CSS.
        const prima = g.x + 15 + 150 > W;
        h += '<span class="tm-mk-label' + (prima ? ' before' : '') + '" style="left:' + px(prima ? g.x - 15 : g.x + 15) + ';top:' + (Y.snap + 1) + 'px"><i class="fas fa-tag" aria-hidden="true"></i>' + escapeHTML(m.label) + '</span>';
      }
    }
  });

  // le modifiche del giornale, le Verifiche
  tmBin(_auditItems(), t0, t1, W, 4).forEach((b) => {
    const hh = b.count >= 4 ? BAR : b.count >= 2 ? 10 : 7;
    h += '<i class="tm-chg k-' + b.kind + '" style="left:' + px(b.x) + ';top:' + (Y.chg + LH.chg - 2 - hh) + 'px;height:' + hh + 'px" title="' + escapeHTML(t('tm.entries', { n: b.count })) + '"></i>';
  });
  const vit = _verifs.map((v) => ({ t: tmParseAt(v && v.at), kind: driftActionable(v && v.counts) > 0 ? 'warn' : 'ok' })).filter((v) => Number.isFinite(v.t));
  tmBin(vit, t0, t1, W, 4, (k) => (k === 'warn' ? 2 : 1)).forEach((b) => {
    const hh = b.kind === 'warn' ? (b.count >= 2 ? BAR : 10) : 7;
    h += '<i class="tm-ver ' + b.kind + '" style="left:' + px(b.x) + ';top:' + (Y.ver + LH.ver - 2 - hh) + 'px;height:' + hh + 'px"></i>';
  });

  // «adesso» e, nel passato, il punto in cui si guarda
  if (now >= t0 && now <= t1 + 1) h += '<i class="tm-nowline" style="left:' + px(Math.min(W, X(now))) + '"></i><span class="tm-nowlbl" style="left:' + px(W + 16) + ';top:' + (Y.snap + 1) + 'px">' + escapeHTML(t('tm.nowLabel')) + '</span>';
  if (tt) { const x = X(tmParseAt(tt.at)); if (x >= 0 && x <= W) h += '<i class="tm-playhead" style="left:' + px(x) + '"></i><i class="tm-playdot" style="left:' + px(x) + '"></i>'; }
  axis.innerHTML = h;
  axis.setAttribute('aria-label', t('tm.axisHelp'));
}

// ── mostrare / nascondere ────────────────────────────────────────────────────────────────────────────────────────────────
function _renderGrip() {
  const div = $('tm-div');
  if (!div) return;
  div.className = 'tm-div ' + (_open ? 'open' : 'closed');
  div.setAttribute('role', 'separator'); div.setAttribute('aria-orientation', 'horizontal');
  div.title = _open ? t('tm.gripTip') : '';
  div.innerHTML = '<button type="button" class="tm-toggle" data-tm="toggle" aria-expanded="' + (_open ? 'true' : 'false') + '" aria-label="' + escapeHTML(_open ? t('tm.hide') : t('tm.show')) + '" title="' + escapeHTML(_open ? t('tm.hide') : t('tm.show')) + '">' +
    (_open ? '<i class="fas fa-chevron-down" aria-hidden="true"></i>' : '<i class="fas fa-clock-rotate-left" aria-hidden="true"></i><span>' + escapeHTML(t('tm.title')) + '</span><i class="fas fa-chevron-up" aria-hidden="true"></i>') + '</button>';
}
function _sync() {
  const div = $('tm-div'), root = $('time-machine');
  if (!div || !root) return;
  const show = visibile();
  div.hidden = !show;
  root.hidden = !(show && _open);
  if (!show) return;
  _renderGrip();
  if (_open) { _mount(); _renderHead(); _renderClock(); _renderAxis(); }
}
function _setOpen(v) {
  _open = !!v;
  try { localStorage.setItem(KEY_OPEN, _open ? '1' : '0'); } catch (_) { /* il browser non ricorda: la scelta vale fino alla chiusura della scheda */ }
  _sync();
  window.dispatchEvent(new Event('resize'));   // la pianta cambia altezza: chi ascolta il ridimensionamento si rimisura
}

// ── i gesti ──────────────────────────────────────────────────────────────────────────────────────────────────────────────
function _name() {
  if (isTimeTravel()) return;
  showPrompt(t('tm.namePrompt'), '', async (v) => {
    const name = String(v || '').trim().slice(0, 80);
    if (!name) return;
    const rec = await createSnapshot(name, 'manual');
    _showToast(rec ? t('tm.nameDone', { name }) : t('tm.nameFail'), rec ? 'ok' : 'err');
  });
}
function _now() { exitTimeTravel(); _end = null; _renderHead(); _renderAxis(); _renderClock(); }
async function _pick(i) {
  const g = _groups[i];
  if (!g) return;
  const m = g.last.meta;
  if (store._timeTravel && store._timeTravel.snapId === String(m.id)) return;
  await enterTimeTravel(m);
}
function _onCommand(ev) {
  const b = ev.target.closest && ev.target.closest('[data-tm]');
  if (b) {
    switch (b.dataset.tm) {
      case 'out': _zoom(-1); break;
      case 'in': _zoom(1); break;
      case 'name': _name(); break;
      case 'hist': openAuditLog('snapshots'); break;
      case 'now': _now(); break;
      case 'toggle': _setOpen(!_open); break;
      default: break;
    }
    return;
  }
  const g = ev.target.closest && ev.target.closest('[data-g]');
  if (g && !_dopo) _pick(Number(g.dataset.g));
}
function _onWheel(ev) {
  const axis = ev.currentTarget, W = axis.clientWidth - RESERVE;
  if (W <= 0) return;
  const lato = (ev.shiftKey || Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) && !ev.ctrlKey;
  const d = lato ? (ev.deltaX || ev.deltaY) : ev.deltaY;
  if (!d) return;
  ev.preventDefault();
  if (lato) { const w = _win(); _setEnd(w.t1 + d * w.span / W); return; }   // giu' o a destra = verso adesso, su o a sinistra = nel passato
  // La rotella cambia la FINESTRA: avanti = piu' dettaglio, indietro = piu' tempo, attorno al punto dove sta il mouse. Una tacca del
  // mouse e' un passo; il trackpad manda tanti piccoli passi che si sommano (Ctrl + rotella = il pizzico, fa lo stesso).
  const dir = d < 0 ? 1 : -1, ora = ev.timeStamp;
  _rot = (ora - _tRot > 250 ? 0 : _rot) + d; _tRot = ora;
  if (Math.abs(_rot) < 50 || ora - _tZoom < 110) return;
  _rot = 0; _tZoom = ora;
  const r = axis.getBoundingClientRect();
  _zoom(dir, Math.max(0, Math.min(1, (ev.clientX - r.left) / W)));
}
function _onKey(ev) {
  if (ev.target !== ev.currentTarget) return;
  const w = _win();
  if (ev.key === 'ArrowLeft') _setEnd(w.t1 - w.span / 4);
  else if (ev.key === 'ArrowRight') _setEnd(w.t1 + w.span / 4);
  else if (ev.key === 'Home') _setEnd(_oldest() + w.span * 0.97);
  else if (ev.key === 'End') { _end = null; _renderAxis(); _renderHead(); }
  else if (ev.key === '+' || ev.key === '=') _zoom(1);
  else if (ev.key === '-' || ev.key === '_') _zoom(-1);
  else return;
  ev.preventDefault();
}
function _bindAxis(axis) {
  axis.addEventListener('wheel', _onWheel, { passive: false });
  axis.addEventListener('keydown', _onKey);
  axis.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    _drag = { id: e.pointerId, x0: e.clientX, end0: _win().t1, moved: false };
  });
  axis.addEventListener('pointermove', (e) => {
    if (!_drag || e.pointerId !== _drag.id) return;
    const dx = e.clientX - _drag.x0;
    if (!_drag.moved) {
      if (Math.abs(dx) < 4) return;                       // sotto i 4 px e' un clic
      _drag.moved = true;
      try { axis.setPointerCapture(e.pointerId); } catch (_) { /* gli eventi simulati dalle prove non hanno un puntatore vero */ }
      axis.classList.add('drag');
    }
    const W = axis.clientWidth - RESERVE;
    if (W > 0) _setEnd(_drag.end0 - dx * _win().span / W);    // la linea del tempo segue la mano: a destra = nel passato
  });
  const fine = (e) => {
    if (!_drag || e.pointerId !== _drag.id) return;
    const moved = _drag.moved; _drag = null; axis.classList.remove('drag');
    if (moved) { _dopo = true; setTimeout(() => { _dopo = false; }, 0); }   // il clic che segue un trascinamento non vale
  };
  axis.addEventListener('pointerup', fine);
  axis.addEventListener('pointercancel', fine);
  axis.addEventListener('click', (ev) => { if (_dopo) { ev.stopPropagation(); ev.preventDefault(); } }, true);
  if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if (_open) _renderAxis(); }).observe(axis);
}
function _mount() {
  if (_mounted) return;
  const root = $('time-machine');
  if (!root) return;
  root.innerHTML = '<div class="tm-head"></div><div class="tm-body"><div class="tm-clock" id="tm-clock"></div><div class="tm-lanes" id="tm-lanes" aria-hidden="true"></div><div class="tm-axis" id="tm-axis" tabindex="0" role="group"></div></div>';
  root.addEventListener('click', _onCommand);
  _bindAxis($('tm-axis'));
  _mounted = true;
}
function _bindGrip() {
  const div = $('tm-div');
  if (!div) return;
  div.addEventListener('click', _onCommand);
  div.addEventListener('dblclick', (e) => { if (!(e.target.closest && e.target.closest('[data-tm]'))) _setOpen(!_open); });
  let y0 = null;
  div.addEventListener('pointerdown', (e) => { if (e.target.closest && e.target.closest('[data-tm]')) return; y0 = e.clientY; });
  div.addEventListener('pointermove', (e) => {
    if (y0 == null) return;
    const dy = e.clientY - y0;
    if (_open && dy > 24) { y0 = null; _setOpen(false); }          // trascinato in giu': si nasconde
    else if (!_open && dy < -24) { y0 = null; _setOpen(true); }    // trascinato in su dalla linguetta: si apre
  });
  const stop = () => { y0 = null; };
  div.addEventListener('pointerup', stop); div.addEventListener('pointercancel', stop);
}

// ── gli eventi dell'app ──────────────────────────────────────────────────────────────────────────────────────────────────
document.addEventListener('inp:project-loaded', () => { _load(); });
document.addEventListener('inp:snapshot-created', _reloadSoon);
document.addEventListener('inp:timeline-appended', _reloadSoon);
document.addEventListener('inp:history-cleared', _reloadSoon);       // il cestino della finestra Storia ha azzerato fotografie o Verifiche
document.addEventListener('inp:timetravel', () => { _sync(); _renderHead(); _renderClock(); _renderAxis(); });
// Su `document`, non su `window`: il DOM finto dei test smoke non ha `window.addEventListener` (v. app-pointer.js).
document.addEventListener('visibilitychange', () => { if (_open && !document.hidden) _renderAxis(); });
// L'orologio va avanti da solo (a barra aperta, scheda visibile, guardando il presente); l'asse si rinfresca ogni minuto: «adesso» si sposta.
setInterval(() => { if (_open && !document.hidden && !store._timeTravel) _renderClock(); }, 1000);
setInterval(() => { if (_open && !document.hidden) _renderAxis(); }, 60000);
// La barra e' larga quanto la MAPPA: con il rack e la palette aperti, su uno schermo stretto la colonna non basta (asse sotto i ~160 px).
// Non si lascia una barra vuota: sotto NARROW si nasconde (stesso criterio dei 1100 px di finestra). Non e' una @container query perche'
// `container-type` darebbe alla colonna il contenimento di layout, e un elemento `position:fixed` dentro la mappa cambierebbe riferimento.
function _watchColumn() {
  const col = $('floor-col');
  if (!col || typeof ResizeObserver !== 'function') return;
  const f = () => { if (col.toggleAttribute) { col.toggleAttribute('data-tm-narrow', col.clientWidth < NARROW); col.toggleAttribute('data-tm-compact', col.clientWidth < COMPACT); } };
  new ResizeObserver(f).observe(col); f();
}
const _boot = () => { _bindGrip(); _watchColumn(); _sync(); };
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _boot); else _boot();

// Per le prove e la diagnostica (nessun'altra parte dell'app la usa).
export const timeMachineDebug = { win: _win, groups: () => _groups, setOpen: _setOpen, reload: _load };

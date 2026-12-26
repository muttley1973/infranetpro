// ============================================================
// SUGGERIMENTI (`data-tip`) che NON si tagliano
// ------------------------------------------------------------
// Il suggerimento in CSS e' uno pseudo-elemento DENTRO il controllo: qualunque contenitore che taglia o scorre (la mappa, il pannello di destra, la
// barra delle schede) lo tronca, e un controllo sul bordo lo manda fuori dalla finestra. Correggerlo posto per posto non finisce mai: qui il
// suggerimento e' UN riquadro solo, fisso in cima alla pagina, messo dove ci sta (sopra o sotto, a destra o a sinistra, spostato quanto basta).
// Stesso aspetto, stesso ritardo. Le regole CSS restano (senza script, e nei test che le misurano): mentre il riquadro e' in uso lo pseudo-elemento
// e' nascosto (`[data-tip-js]`, styles/09-user-theme.css). `data-tip-pos` (bottom · left · right) dice il lato preferito; nella testata e' «sotto».
// ============================================================
const DELAY = 300;          // come la transizione del suggerimento in CSS
const TOUCH_MS = 2400;      // col dito il suggerimento svanisce da solo (come `tip-touch-fade`, styles/12-touch.css)
const GAP = 6, EDGE = 4;

let box = null, cur = null, timer = 0, fade = 0;

function _box() {
  if (box && box.isConnected) return box;
  box = document.createElement('div');
  box.id = 'ui-tip';
  box.className = 'ui-tip';
  box.setAttribute('role', 'tooltip');
  box.hidden = true;
  document.body.appendChild(box);
  return box;
}

function hide() {
  clearTimeout(timer); clearTimeout(fade); timer = 0;
  if (cur) cur.removeAttribute('data-tip-js');
  cur = null;
  if (box) { box.hidden = true; box.classList.remove('show'); }
}

// Il posto: il lato chiesto se ci sta, altrimenti l'opposto, altrimenti quello con piu' spazio; l'altro asse si sposta quanto basta per restare dentro.
function _place(el, b) {
  const r = el.getBoundingClientRect(), vw = document.documentElement.clientWidth, vh = document.documentElement.clientHeight;
  const w = b.offsetWidth, h = b.offsetHeight;
  const room = { top: r.top - GAP - EDGE, bottom: vh - r.bottom - GAP - EDGE, left: r.left - GAP - EDGE, right: vw - r.right - GAP - EDGE };
  const need = { top: h, bottom: h, left: w, right: w };
  const opposite = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
  const asked = el.getAttribute('data-tip-pos');
  let side = opposite[asked] ? asked : (el.closest('header') ? 'bottom' : 'top');
  if (room[side] < need[side]) {
    const o = opposite[side];
    if (room[o] >= need[o]) side = o;
    else side = room.bottom >= room.top ? 'bottom' : 'top';
  }
  const clamp = (v, max) => Math.max(EDGE, Math.min(v, max - EDGE));
  let x, y;
  if (side === 'top' || side === 'bottom') {
    x = clamp(r.left + r.width / 2 - w / 2, vw - w);
    y = side === 'top' ? r.top - GAP - h : r.bottom + GAP;
  } else {
    x = side === 'left' ? r.left - GAP - w : r.right + GAP;
    y = clamp(r.top + r.height / 2 - h / 2, vh - h);
  }
  b.style.left = Math.round(x) + 'px';
  b.style.top = Math.round(y) + 'px';
}

function _show(el) {
  const text = el.getAttribute('data-tip');
  if (!text || !el.isConnected) return;
  const ps = getComputedStyle(el, '::after');
  if (ps.display === 'none') return;                                        // spento dal CSS (tasto disabilitato): resta spento
  const b = _box();
  b.textContent = text;
  b.style.whiteSpace = ps.whiteSpace === 'pre-line' ? 'pre-line' : '';
  b.style.maxWidth = /px$/.test(ps.maxWidth) ? ps.maxWidth : '';
  b.style.left = '0px'; b.style.top = '0px';
  b.hidden = false;
  _place(el, b);
  b.classList.add('show');
}

function _arm(el) {
  cur = el;
  const ps = getComputedStyle(el, '::after');
  // si nasconde lo pseudo-elemento solo se E' il suggerimento (certi elementi usano `::after` per altro: la freccia dello zoom, la riga STP)
  if (ps.content && ps.content.indexOf('"' + String(el.getAttribute('data-tip')).slice(0, 8)) === 0) el.setAttribute('data-tip-js', '');
  timer = setTimeout(() => _show(el), DELAY);
}

const _tipOf = (t) => (t && t.closest ? t.closest('[data-tip]') : null);

if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('pointerover', (e) => {
    const el = _tipOf(e.target);
    if (el === cur) return;
    hide();
    if (!el) return;
    _arm(el);
    if (e.pointerType === 'touch') fade = setTimeout(hide, TOUCH_MS);
  });
  document.addEventListener('pointerout', (e) => { if (cur && !(e.relatedTarget && cur.contains(e.relatedTarget)) && e.pointerType !== 'touch') hide(); });
  document.addEventListener('focusin', (e) => {
    const el = _tipOf(e.target);
    if (!el || !e.target.matches || !e.target.matches(':focus-visible')) return;
    hide(); _arm(el);
  });
  document.addEventListener('focusout', (e) => { if (cur && _tipOf(e.target) === cur) hide(); });
  document.addEventListener('pointerdown', (e) => { if (e.pointerType !== 'touch') hide(); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hide(); }, true);
  document.addEventListener('scroll', hide, true);
  document.addEventListener('pointermove', () => { if (cur && !cur.isConnected) hide(); }, { passive: true });   // un ridisegno ha tolto il controllo
  if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('resize', hide);
}

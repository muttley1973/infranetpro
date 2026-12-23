// ============================================================
// GUIDA · «MOSTRAMI» — il tasto sotto un punto della Guida che ACCENDE il comando di cui si parla
// ------------------------------------------------------------
// Un alone azzurro che pulsa attorno al comando (e una nuvoletta «Qui: «Scopri»» che dice quale e', utile quando il tasto e' solo
// un'icona, come nelle finestre strette). Se il comando sta in un pannello chiuso, il pannello si apre prima.
//
// ⚠️ NON ESEGUE NIENTE. Non crea, non sposta, non salva: apre un pannello, sceglie una scheda, al massimo toglie la selezione (per
// mostrare «Contesto progetto»). Resta come tutta la Guida: solo lettura sul progetto.
// L'alone dura qualche secondo e finisce da solo; prima se si preme Esc o si clicca altrove. Con «riduci movimento» non pulsa: resta fermo.
// Ogni comando e' dichiarato qui con il NOME che ha nel dizionario (lo stesso che la Guida nomina): test/guide.test.js controlla che
// esista in italiano e in inglese e che i punti della Guida che ne parlano abbiano il loro tasto.
// ============================================================
import { store } from './store.js';
import { t } from './_bridge.js';
import { switchRightTab } from './app-props-tabs.js';

const q = (sel, root) => (root || document).querySelector(sel);
const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
const visible = (el) => !!el && !!(el.offsetWidth || el.offsetHeight || (el.getClientRects && el.getClientRects().length));
// L'apparato che era selezionato quando si e' aperta la Guida: toccare qualcosa nel pannello destro (anche un argomento della Guida) toglie la
// selezione, ma chi aveva scelto un apparato per poi leggere «Applica modello» lo vuole ritrovare. Lo ricorda src/app-guide.js.
let _node = null;
export const setGuideNode = (id) => { _node = id || null; };
const hasNode = () => !!(_node && store.state && Array.isArray(store.state.nodes) && store.state.nodes.some((n) => String(n.id) === String(_node)));

// Il tasto della libreria a sinistra (strisciolina) di un gruppo, o — se la libreria e' aperta per esteso — l'intestazione del gruppo.
// La strisciolina apre il suo pannello se non lo e' gia' (un clic su un pannello aperto lo chiuderebbe).
async function _libGroup(val) {
  const btn = q('#lib-strip .lib-strip-btn[data-val="' + val + '"]');
  if (visible(btn)) {
    if (btn.getAttribute('aria-expanded') !== 'true') { btn.click(); await frame(); }
    return btn;
  }
  const grp = q('.palette-group[data-palette-group="' + val + '"] .palette-group-title, .palette-group[data-palette-group="' + val + '"]');
  return visible(grp) ? grp : null;
}

/** id → { nameKey (il nome del comando, dal dizionario), needs (serve un apparato selezionato), find() }. */
export const SHOW_TARGETS = {
  org:        { nameKey: 'org.btnLabel',       find: () => q('#btn-org') },
  context:    { nameKey: 'floor.title',        async find() { store.selType = null; store.selId = null; switchRightTab('props'); await frame(); return q('#props-panel-wrap .props-title-upper') || q('#props-panel-wrap'); } },
  rooms:      { nameKey: 'libstrip.rooms',     find: () => _libGroup('ambienti') },
  discover:   { nameKey: 'discover.label',     find: () => q('#btn-discover') },
  active:     { nameKey: 'libstrip.active',    find: () => _libGroup('rack_active') },
  applyModel: { nameKey: 'devtype.apply',      needs: 'node',
    async find() {
      store.selType = 'node'; store.selId = _node;                 // l'apparato di prima: si seleziona soltanto, niente altro
      switchRightTab('props'); await frame();
      const sel = '#props-panel-wrap [data-change="apply-device-type"]';
      // il campo sta in una sezione che puo' essere chiusa (details) e, nel riepilogo a riquadri, dietro il riquadro «Porte»
      const apri = () => { let d = q(sel) && q(sel).closest('details'); while (d) { d.open = true; d = d.parentElement && d.parentElement.closest('details'); } };
      apri(); await frame();
      if (!visible(q(sel))) {
        const want = String(t('ptile.ports')).trim().toLowerCase();
        const tile = [...document.querySelectorAll('#props-panel-wrap button')].find((x) => x.textContent.replace(/\s+/g, ' ').trim().toLowerCase().startsWith(want));
        if (tile) { tile.click(); await frame(); }
        const det = q('#props-panel-wrap details[data-section="layout-ports"]');
        if (det) det.open = true;
        apri(); await frame();
      }
      return q(sel) || q('#props-panel-wrap details[data-section="layout-ports"]');
    } },
  verify:     { nameKey: 'verify.label',       find: () => q('#btn-drift') },
  labels:     { nameKey: 'impexp.labels',
    async find() {
      const dd = q('#impexp-dropdown');
      if (dd && dd.style.display === 'none') { const b = q('#btn-impexp'); if (b) { b.click(); await frame(); } }
      return dd ? [...dd.querySelectorAll('button')].find((b) => b.querySelector('[data-i18n="impexp.labels"]')) || null : null;
    } },
};

/** Il nome del comando, come lo vede chi legge (senza gli spazi che alcune etichette hanno davanti). */
export const targetName = (id) => (SHOW_TARGETS[id] ? String(t(SHOW_TARGETS[id].nameKey)).trim() : '');
/** Il tasto si puo' usare adesso? Se no, perche'. */
export function targetState(id) {
  const g = SHOW_TARGETS[id];
  if (!g) return { ok: false, why: '' };
  if (g.needs === 'node' && !hasNode()) return { ok: false, why: t('guide.show.needNode') };
  return { ok: true, why: '' };
}

// ---- l'alone ----
let _timer = 0, _cleanup = null;
export function clearHalo() {
  if (_timer) { clearTimeout(_timer); _timer = 0; }
  if (_cleanup) { _cleanup(); _cleanup = null; }
}

function _place(tip, el) {
  const r = el.getBoundingClientRect(), vw = window.innerWidth, vh = window.innerHeight;
  const w = tip.offsetWidth, h = tip.offsetHeight;
  const left = Math.max(8, Math.min(r.left, vw - w - 8));
  const below = r.bottom + 12 + h <= vh - 8;
  tip.style.left = left + 'px';
  tip.style.top = (below ? r.bottom + 12 : Math.max(8, r.top - 12 - h)) + 'px';
  tip.classList.toggle('above', !below);
  tip.style.setProperty('--arrow-x', Math.max(10, Math.min(r.left + r.width / 2 - left - 5, w - 20)) + 'px');
}

/** Accende il comando. → { ok:true } oppure { ok:false, why } se in questo momento non si vede. */
export async function showTarget(id) {
  const g = SHOW_TARGETS[id];
  if (!g) return { ok: false, why: '' };
  const st = targetState(id);
  if (!st.ok) return st;
  clearHalo();
  let el = null;
  try {
    el = await g.find();
    // il pannello puo' ridisegnarsi subito dopo (selezione, riquadro aperto): se l'elemento trovato e' sparito dal documento si ricerca, poche volte
    for (let i = 0; i < 4 && (!el || !el.isConnected); i++) { await new Promise((r) => setTimeout(r, 120)); el = await g.find(); }
    await new Promise((r) => setTimeout(r, 140));
    if (el && !el.isConnected) el = await g.find();
  } catch (_) { el = null; }
  if (!visible(el)) return { ok: false, why: t('guide.show.hidden', { name: targetName(id) }) };
  if (el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  el.classList.add('show-halo');
  const tip = document.createElement('div');
  tip.className = 'show-tip'; tip.setAttribute('role', 'status');
  tip.textContent = t('guide.show.here', { name: targetName(id) });
  document.body.appendChild(tip);
  _place(tip, el);
  const stop = () => clearHalo();
  const onKey = (e) => { if (e.key === 'Escape') stop(); };
  // un clic ALTROVE (o sul comando stesso: lo si sta usando) toglie l'alone; il clic che l'ha acceso e' gia' passato
  setTimeout(() => { document.addEventListener('pointerdown', stop, true); }, 0);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', stop);
  _cleanup = () => {
    el.classList.remove('show-halo'); tip.remove();
    document.removeEventListener('pointerdown', stop, true); document.removeEventListener('keydown', onKey, true); window.removeEventListener('resize', stop);
  };
  _timer = setTimeout(stop, 6500);
  return { ok: true, why: '' };
}

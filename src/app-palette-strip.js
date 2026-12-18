// ============================================================
// LA LIBRERIA «A STRISCIA» — più spazio alla mappa
// ============================================================
// Tre misure, sulle due frecce del divisorio: intera (com'è sempre stata), striscia stretta coi nomi dei gruppi, e
// sparita. La «‹» stringe di un passo, la «›» riallarga di un passo. All'avvio, se non si è mai scelto, c'è la striscia.
// Dalla striscia un gruppo apre il suo elenco SOPRA la mappa: sono le stesse tessere della libreria intera, non una
// copia, quindi trascinamento, ricerca, blocco del visualizzatore e lingua valgono senza rifarli.
// La scelta è di chi guarda, non del progetto: sta nel browser.

import { registerClickActions } from './app-delegation.js';
import { setLibraryTab } from './app-rear-library.js';

const MODE_KEY = 'infranet.palette.strip.v1';
// dalla più stretta alla più larga; il secondo valore è quello scritto nel browser
const MODES = [['hidden', '2'], ['strip', '1'], ['full', '0']];
const START = 'strip';
const side = () => document.getElementById('sidebar-left');
const isStrip = () => !!side()?.classList.contains('strip');

function closeStripPanel(){
    const s = side(); if(!s) return;
    s.classList.remove('pop', 'pop-one');
    s.querySelectorAll('.strip-pick').forEach(g => g.classList.remove('strip-pick'));
    s.querySelectorAll('.lib-strip-btn').forEach(b => { b.classList.remove('active'); b.setAttribute('aria-expanded', 'false'); });
}

// Un secondo clic sulla stessa voce richiude.
function openStripPanel(btn){
    const s = side(); if(!s || !btn) return;
    const val = btn.dataset.val;
    const open = btn.classList.contains('active');
    closeStripPanel();
    if(open) return;
    setLibraryTab(val === 'rear' ? 'rear' : 'devices');
    const search = document.getElementById('palette-search');
    // una ricerca rimasta scritta nasconderebbe le tessere del gruppo scelto
    if(val !== 'search' && search && search.value){ search.value = ''; search.dispatchEvent(new Event('input', { bubbles: true })); }
    s.classList.add('pop');
    btn.classList.add('active'); btn.setAttribute('aria-expanded', 'true');
    if(val !== 'search' && val !== 'rear'){
        s.classList.add('pop-one');
        s.querySelector(`.palette-group[data-palette-group="${val}"]`)?.classList.add('strip-pick');
    }
    if(val === 'search') search?.focus();
}

const currentMode = () => (isStrip() ? 'strip' : side()?.classList.contains('off') ? 'hidden' : 'full');

function setMode(mode){
    const s = side(); if(!s) return;
    closeStripPanel();
    s.classList.toggle('strip', mode === 'strip');
    s.classList.toggle('off', mode === 'hidden');
}

/** Un passo più stretta (-1) o più larga (+1); agli estremi resta dov'è. */
export function stepPaletteStrip(step){
    const i = MODES.findIndex(([m]) => m === currentMode());
    const [mode, stored] = MODES[Math.max(0, Math.min(MODES.length - 1, i + (step > 0 ? 1 : -1)))];
    setMode(mode);
    try{ localStorage.setItem(MODE_KEY, stored); }catch(_){ /* archivio pieno o negato: vale per questa visita */ }
}

registerClickActions({ 'lib-strip': (el) => openStripPanel(el) });

if(typeof document !== 'undefined' && typeof document.addEventListener === 'function'){
    // fuori dalla libreria (o con Esc) l'elenco aperto si richiude
    document.addEventListener('pointerdown', (e) => { if(isStrip() && e.target?.closest && !e.target.closest('#sidebar-left')) closeStripPanel(); }, true);
    document.addEventListener('keydown', (e) => { if(e.key === 'Escape' && isStrip()) closeStripPanel(); });
    let saved = null;
    try{ saved = localStorage.getItem(MODE_KEY); }catch(_){ /* senza archivio si parte dalla striscia */ }
    // all'avvio niente animazione: la misura scelta si vede com'è, non si guarda la libreria che si stringe
    const s = side();
    if(s?.style) s.style.transition = 'none';
    setMode(MODES.find(([, v]) => v === saved)?.[0] || START);
    if(s?.style){ void s.offsetWidth; s.style.transition = ''; }
}

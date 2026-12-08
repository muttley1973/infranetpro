// ============================================================
// FRONTALE DI UN TELAIO MODULARE — gli slot dichiarati (`node.chassis`, v. lib/chassis.js) disegnati uno accanto all'altro sul frontale del rack.
//
// Una scheda è una cornice (leve ai lati) con DENTRO le sue porte: le porte sono quelle VERE del frontale, quelle di sempre (stesso LED, stesso
// stato, stesso numero sotto, stesso cavo), non disegni: le crea il renderer del rack con la sua funzione (`mkUnit`) e questa foglia dice solo DOVE vanno.
// Il supervisor ha la grata d'aria, la lastra cieca le due viti. Gli slot dividono il frontale in parti uguali: uno sopra l'altro ('h') o affiancati ('v').
//
// Foglia: niente `app.js` né renderer — la funzione che disegna una porta arriva da chi chiama (come `rearItemsHtml`).
// ============================================================
import { t } from './_bridge.js';
import { escapeHTML } from './app-util.js';
import { slotRanges, portLayout } from '../lib/chassis.js';

/**
 * @param {{axis:string, slots:Array}} ch  il telaio già normalizzato (`normalizeChassis`)
 * @param {(portNumber:number, slotNo:number, portInSlot:number, media:string) => string} mkUnit  l'HTML di UNA porta ('' se è nascosta); `media` = rj45|sfp|qsfp|''
 * @returns {string} l'HTML degli slot
 */
export function chassisHtml(ch, mkUnit){
    const ranges = slotRanges(ch);
    const slots = ch.slots.map((s, i) => {
        const r = ranges[i];
        let inner = '';
        if(s.kind === 'blank') inner = '<span class="chassis-screw"></span><span class="chassis-screw"></span>';
        else {
            if(s.kind === 'supervisor') inner += '<span class="chassis-vents" aria-hidden="true"></span>';
            if(r.count){
                const lay = portLayout(ch.axis, r.count);
                // Affiancati le porte stanno in banchi a due colonne (coppie dispari|pari); uno sopra l'altro in una sola griglia a due righe.
                let p = 0, units = '';
                for(const size of lay.banks){
                    let bank = '';
                    for(let k = 0; k < size; k++){ p++; bank += mkUnit(r.offset + p, i + 1, p, s.media); }
                    units += ch.axis === 'v' ? `<div class="chassis-bank">${bank}</div>` : bank;
                }
                inner += `<div class="chassis-ports${lay.dense ? ' dense' : ''}">${units}</div>`;
            }
        }
        const title = [t('chs.slot', { n: i + 1 }), t('chs.kind.' + s.kind), s.label].filter(Boolean).join(' · ');
        return `<div class="chassis-slot chassis-${escapeHTML(s.kind)}" data-slot="${escapeHTML(String(i + 1))}" title="${escapeHTML(title)}"><span class="chassis-no">${escapeHTML(String(i + 1))}</span>${inner}</div>`;
    }).join('');
    return `<div class="chassis-slots chassis-${escapeHTML(ch.axis)}">${slots}</div>`;
}

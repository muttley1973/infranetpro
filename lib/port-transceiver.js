// ============================================================
// PORT-TRANSCEIVER — cosa c'è DENTRO un alloggiamento (SFP, SFP+, SFP28, QSFP…) o una porta combo. (UMD-lite, browser + Node · puro · vendor-neutral)
//
// Perché esiste: un alloggiamento è un FORO, non un mezzo. Ci va una fibra con il suo modulo ottico, un modulo SFP in rame (RJ-45), un cavo DAC/AOC
// che il modulo ce l'ha già attaccato — oppure niente. Il disegno del frontale mostra il foro (bordo argento) e il cavo dice il suo mezzo, ma nessuno
// diceva COSA c'è nel foro: la Panoramica chiamava «fibra» ogni alloggiamento, e un modulo in rame risultava fibra.
//
// IL DATO: `ports[pid].transceiver` — dichiarato a mano, vocabolario chiuso, mai dedotto:
//   · 'empty'  — nessun modulo: l'alloggiamento è libero (e un cavo lì sopra è una contraddizione)
//   · 'fiber'  — modulo ottico (cavo in fibra)
//   · 'copper' — modulo SFP in rame (cavo RJ-45)
//   · 'dac'    — DAC/AOC: il cavo con i moduli già attaccati
//   · assente  — non indicato (il valore di partenza, e quello di chi non lo sa)
// Gli stessi tre valori del MEZZO del cavo (`link.medium`: copper | fiber | dac): così il confronto è un'uguaglianza, senza tabelle di conversione.
//
// ⚠️ Il cavo NON scrive mai questo campo: lo SUGGERISCE (`Dal cavo: fibra`) e lo CONFRONTA (due dichiarazioni che si contraddicono: avviso).
// Non c'è un catalogo di moduli: modello e seriale sono un altro lavoro (gli «inventory item» di un DCIM), non questo.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TRANSCEIVERS = Object.freeze(['empty', 'fiber', 'copper', 'dac']);
  const CABLE_MEDIA = Object.freeze(['fiber', 'copper', 'dac']);   // i mezzi che un cavo può dichiarare

  /** Il valore dichiarato, ripulito: uno dei quattro, oppure '' (non indicato). Mai un valore inventato. */
  function normalizeTransceiver(v) {
    const s = String(v == null ? '' : v).trim().toLowerCase();
    return TRANSCEIVERS.indexOf(s) >= 0 ? s : '';
  }

  /** Il mezzo che il cavo DICHIARA (`link.medium`): fiber | copper | dac, oppure '' (non dichiarato, o ignoto). */
  function linkMedium(link) {
    const s = String(link && link.medium != null ? link.medium : '').trim().toLowerCase();
    return CABLE_MEDIA.indexOf(s) >= 0 ? s : '';
  }

  /**
   * Il verdetto per UN capo del cavo: il modulo dichiarato contro il cavo che c'è.
   *   · 'module-empty'  — il capo è dichiarato vuoto ma un cavo c'è (qualunque mezzo)
   *   · 'module-medium' — il modulo e il mezzo del cavo sono entrambi dichiarati e non coincidono
   *   · null            — tutto torna, oppure manca una delle due dichiarazioni: non si indovina
   * @param {string} module  il modulo dichiarato su quel capo
   * @param {string} medium  il mezzo dichiarato dal cavo (già `linkMedium`)
   */
  function transceiverVsCable(module, medium) {
    const m = normalizeTransceiver(module);
    if (!m) return null;
    if (m === 'empty') return 'module-empty';
    return CABLE_MEDIA.indexOf(medium) >= 0 && medium !== m ? 'module-medium' : null;
  }

  /**
   * La porta ha un alloggiamento (e quindi può dichiarare un modulo)?
   *   · telaio modulare: lo dice la scheda (`chassisMedia` = la famiglia dello slot che la contiene: 'sfp' | 'qsfp' sì, 'rj45' e '' no);
   *   · apparato fisso (`chassisMedia === null`): le porte SFP/uplink del frontale e le combo (stesso foro, rame o fibra).
   * @param {string|null} chassisMedia  null se l'apparato non ha un telaio dichiarato
   */
  function isCagePort(chassisMedia, isUplink, isShared) {
    if (chassisMedia !== null && chassisMedia !== undefined) return chassisMedia === 'sfp' || chassisMedia === 'qsfp';
    return !!(isUplink || isShared);
  }

  return { TRANSCEIVERS, CABLE_MEDIA, normalizeTransceiver, linkMedium, transceiverVsCable, isCagePort };
});

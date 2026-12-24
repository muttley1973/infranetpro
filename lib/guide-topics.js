// ============================================================
// GUIDA — gli ARGOMENTI della scheda «Guida» e la regola che sceglie quello giusto (UMD-lite, browser + Node · puro)
// ------------------------------------------------------------
// La Guida del pannello destro (src/app-guide.js) NON ha un testo solo: ha un argomento per pannello (Primi passi, Generale, Rack, Dispositivo, Porta,
// Cavo, Assistente, Time Machine) e si apre su quello del pannello da cui si arriva. I testi sono nel dizionario (`guide.<id>.*`, lib/i18n.js).
//
// ⚠️ REGOLA (utente, 02/12/2026): a OGNI rigenerazione dei PDF dei manuali si aggiorna anche la Guida. Non e' una promessa: la tiene un test.
//   · ogni argomento nomina i CAPITOLI del manuale su cui poggia (`chapters`: i nomi fissi `id="cap-…"` dei due sorgenti HTML);
//   · `reviewed` dice con quale TIMBRO di quei capitoli l'argomento e' stato riletto l'ultima volta;
//   · a ogni build dei manuali `manual-index.json` (accanto ai PDF) porta il timbro CORRENTE di ogni capitolo (hash del suo testo IT+EN);
//   · test/guide-manual.test.js va ROSSO se un capitolo e' cambiato e l'argomento no. Si riallinea, DOPO aver riletto l'argomento
//     (i comandi nominati esistono ancora con quel nome? le frasi sono ancora vere?), con `node tools/guide-stamp.js <argomento>`.
//   Un timbro che si cambia senza rileggere e' una firma falsa: il comando esiste per confermare una lettura, non per far tacere il test.
//
// `show` (facoltativo) = per ogni punto, i comandi che il tasto «Mostrami» accende (id in src/app-guide-show.js: un test li controlla).
// `points` = quanti punti numerati ha l'argomento (chiavi `guide.<id>.<n>.t` e `.b`, in italiano e in inglese: lo verifica test/guide.test.js).
// `reviewed` sta su UNA riga per argomento: tools/guide-stamp.js la riscrive con una regex.
// ============================================================
(function (factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;   // niente globali sulla finestra: lo importa il bundle (src/app-guide.js) e lo richiedono i test
})(function () {
  'use strict';

  const GUIDE_TOPICS = [
    { id: 'start',   icon: 'fa-rocket',            points: 6, chapters: ['flusso', 'planimetria', 'cavi'], show: { 1: ['org'], 2: ['context', 'rooms'], 3: ['discover'], 4: ['active', 'applyModel'], 5: ['verify'], 6: ['labels'] },
      reviewed: { 'flusso': '3608fd22a7', 'planimetria': '51c1b84d09', 'cavi': '0bb479807c' } },
    { id: 'general', icon: 'fa-compass',           points: 6, chapters: ['interfaccia', 'flusso'],
      reviewed: { 'interfaccia': 'eea578e036', 'flusso': '3608fd22a7' } },
    { id: 'rack',    icon: 'fa-server',            points: 6, chapters: ['rack'],
      reviewed: { 'rack': '0e7c83c63d' } },
    { id: 'device',  icon: 'fa-microchip',         points: 6, chapters: ['interfaccia', 'dispositivi', 'catalogo'],
      reviewed: { 'interfaccia': 'eea578e036', 'dispositivi': '796f2927a7', 'catalogo': '3390e7b98e' } },
    { id: 'port',    icon: 'fa-ethernet',          points: 6, chapters: ['stato-porte'],
      reviewed: { 'stato-porte': '4975bfeae9' } },
    { id: 'cable',   icon: 'fa-plug',              points: 6, chapters: ['cavi'],
      reviewed: { 'cavi': '0bb479807c' } },
    { id: 'ai',      icon: 'fa-robot',             points: 5, chapters: ['assistente'],
      reviewed: { 'assistente': '77bf143235' } },
    { id: 'time',    icon: 'fa-clock-rotate-left', points: 4, chapters: ['time-machine', 'storia'],
      reviewed: { 'time-machine': '630684e43c', 'storia': '4d7ff481ba' } },
    { id: 'backup',  icon: 'fa-database',          points: 5, chapters: ['api'],
      reviewed: { 'api': '8b36bcdfbb' } },
  ];

  const _byId = {};
  GUIDE_TOPICS.forEach((tp) => { _byId[tp.id] = tp; });
  const guideTopic = (id) => (Object.prototype.hasOwnProperty.call(_byId, id) ? _byId[id] : null);

  // La chiave del dizionario di un punto: guide.<argomento>.<n>.t (titolo) o .b (corpo).
  const guideKey = (id, n, part) => 'guide.' + id + '.' + n + '.' + part;

  // Da dove si arriva → quale argomento. `tab` e' l'ultima scheda del pannello destro in cui l'utente ERA (null se non ne ha ancora
  // cambiata nessuna: all'avvio c'e' il Rack, ma e' li' per default, non per scelta → guida generale); `selType` e' cosa e'
  // selezionato (solo con selezione vera: lo passa il chiamante a null se manca `selId`).
  function guideTopicFor(ctx) {
    const tab = ctx && ctx.tab, sel = ctx && ctx.selType;
    if (tab === 'rack') return 'rack';
    if (tab === 'ai') return 'ai';
    if (tab === 'changes') return 'time';
    if (tab === 'props') {
      if (sel === 'port') return 'port';
      if (sel === 'link') return 'cable';
      if (sel === 'power-cable') return 'rack';   // la scheda del cavo di alimentazione si legge dal retro del rack
      if (sel === 'node' || sel === 'vm' || sel === 'pdu-outlet') return 'device';
    }
    return 'general';
  }

  return { GUIDE_TOPICS, guideTopic, guideKey, guideTopicFor };
});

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
      reviewed: { 'interfaccia': '86e3127f1d', 'flusso': '3608fd22a7' } },
    { id: 'rack',    icon: 'fa-server',            points: 6, chapters: ['rack', 'export'],
      reviewed: { 'rack': '0e7c83c63d', 'export': '262e276dbc' } },
    { id: 'device',  icon: 'fa-microchip',         points: 6, chapters: ['interfaccia', 'dispositivi', 'catalogo'],
      reviewed: { 'interfaccia': '86e3127f1d', 'dispositivi': '796f2927a7', 'catalogo': '3390e7b98e' } },
    { id: 'port',    icon: 'fa-ethernet',          points: 6, chapters: ['stato-porte'],
      reviewed: { 'stato-porte': '4975bfeae9' } },
    { id: 'cable',   icon: 'fa-plug',              points: 6, chapters: ['cavi', 'export'],
      reviewed: { 'cavi': '0bb479807c', 'export': '262e276dbc' } },
    { id: 'ai',      icon: 'fa-robot',             points: 5, chapters: ['assistente'],
      reviewed: { 'assistente': '77bf143235' } },
    { id: 'time',    icon: 'fa-clock-rotate-left', points: 4, chapters: ['time-machine', 'storia'],
      reviewed: { 'time-machine': '630684e43c', 'storia': '4d7ff481ba' } },
    { id: 'backup',  icon: 'fa-database',          points: 5, chapters: ['api'],
      reviewed: { 'api': '8b36bcdfbb' } },
  ];

  // «Dettagli nel manuale»: per un punto di un argomento, la SEZIONE del manuale che ne parla (un titolo `<h3>` di un capitolo dell'argomento).
  // [capitolo, n. in italiano, inizio del titolo in italiano, n. in inglese, inizio del titolo in inglese]: il numero e' la posizione del titolo nel
  // capitolo. Nei due manuali non sempre coincide (in «rack» ripiano e telai stanno in altri posti, in «cavi» l'inglese non ha «Gli apparati che
  // parlano poco»); l'inizio del titolo e' la GUARDIA: test/guide.test.js va rosso se un capitolo cambia e il numero non indica piu' quel titolo.
  // Un punto senza voce non ha il tasto. Le sezioni stanno nei capitoli dell'argomento stesso (cosi' il timbro del capitolo vale anche per il tasto).
  const GUIDE_MORE = {
    start: {
      2: ['planimetria', 1, 'Importare e scal', 1, 'Importing and sc'],
      6: ['cavi', 1, 'La lingua visiva', 1, 'The visual langu'],
    },
    general: {
      1: ['flusso', 1, 'Due modi di part', 1, 'Two ways to star'],
      4: ['interfaccia', 6, 'La pagina per te', 6, 'The phone page'],
      5: ['interfaccia', 5, 'Scorciatoie esse', 5, 'Essential shortc'],
    },
    rack: {
      1: ['rack', 2, 'Creare un rack e', 2, 'Creating a rack'],
      2: ['rack', 3, 'Popolare e confi', 3, 'Populating and c'],
      3: ['rack', 1, 'Le porte sono il', 1, 'Ports are the co'],
      4: ['rack', 4, 'Fronte e retro', 4, 'Front and rear'],
      5: ['rack', 8, 'Telai modulari:', 7, 'Modular chassis:'],
      6: ['rack', 6, 'Il ripiano: ciò', 9, 'The shelf: what'],
    },
    device: {
      1: ['interfaccia', 2, 'Il pannello Prop', 2, 'The Properties p'],
      2: ['interfaccia', 3, 'Come si legge la', 3, 'How certainty re'],
      3: ['catalogo', 1, '1 · Applica mode', 1, '1 · Apply a mode'],
    },
    port: {
      1: ['stato-porte', 4, 'Spenta a mano, o', 4, 'Shut by hand, or'],
      2: ['stato-porte', 5, 'Che cosa conta c', 5, 'What counts as a'],
      4: ['stato-porte', 6, 'Traffico, errori', 6, 'A port\'s traffic'],
    },
    cable: {
      2: ['cavi', 1, 'La lingua visiva', 1, 'The visual langu'],
      3: ['cavi', 2, 'Il pannello del', 2, 'The cable panel:'],
      4: ['cavi', 3, 'Il percorso fisi', 3, 'The physical cab'],
      5: ['cavi', 9, 'Una porta, un ca', 9, 'One port, one ca'],
      6: ['cavi', 8, 'Wireless: la por', 8, 'Wireless: the ra'],
    },
    ai: {
      2: ['assistente', 2, 'Come si configur', 2, 'How to configure'],
      3: ['assistente', 4, 'Citazioni clicca', 4, 'Clickable citati'],
      5: ['assistente', 9, 'La riga per un c', 9, 'The line for a v'],
    },
    time: {
      1: ['time-machine', 2, 'Da dove vengono', 2, 'Where the snapsh'],
      2: ['time-machine', 3, 'Guardare il pass', 3, 'Looking at the p'],
      3: ['time-machine', 4, 'Solo cambiamenti', 4, 'Only changes, an'],
      4: ['time-machine', 6, 'Ripristinare', 6, 'Restoring'],
    },
    backup: {
      1: ['api', 4, 'Backup con Semap', 4, 'Backups with Sem'],
      2: ['api', 4, 'Backup con Semap', 4, 'Backups with Sem'],
      3: ['api', 4, 'Backup con Semap', 4, 'Backups with Sem'],
      4: ['api', 4, 'Backup con Semap', 4, 'Backups with Sem'],
      5: ['api', 4, 'Backup con Semap', 4, 'Backups with Sem'],
    },
  };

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

  // La sezione del manuale per il punto `n` dell'argomento `id`, nella lingua data: { chapter, section } (section = n. del titolo nel capitolo, da 1), o null.
  function guideMore(id, n, lang) {
    if (!Object.prototype.hasOwnProperty.call(GUIDE_MORE, id)) return null;
    const m = GUIDE_MORE[id], e = Object.prototype.hasOwnProperty.call(m, n) ? m[n] : null;
    return e ? { chapter: e[0], section: lang === 'en' ? e[3] : e[1] } : null;
  }

  return { GUIDE_TOPICS, GUIDE_MORE, guideTopic, guideKey, guideTopicFor, guideMore };
});

// ============================================================
// PORT-STATE — quanto e' «spenta» una porta, in una parola sola
// (UMD-lite, browser + Node · puro · lingua-indipendente · vendor-neutral)
// ============================================================
// Il rack ha quattro colori per le porte (verde/rosso/ambra/grigio) e il grigio
// raccontava tre storie diverse: «l'ho misurata giu'», «non l'ho mai misurata» e
// «e' vuota». La piu' importante — qualcuno l'ha chiusa APPOSTA — non si vedeva
// affatto, perche' `ifAdminStatus` non veniva nemmeno letto: c'era solo
// `ifOperStatus`, che risponde a un'altra domanda.
//
// Qui si separano i due fatti, e la differenza conta:
//   · admin down = una DECISIONE, scritta sull'apparato da una persona;
//   · oper down  = un SINTOMO (device spento, NIC morta, SFP sfilato, cavo tolto
//                  — non sappiamo quale).
// Il primo e' piu' forte del secondo, e nel rack diventano una scala MONOCROMA
// (quasi nero → grigio scuro → grigio) invece di nuovi colori: verde, rosso e
// ambra dicono gia' altro, e una quinta tinta li avrebbe fatti litigare.
//
// La regola vive qui e non nei due renderer (frontale generato + skin vettoriale)
// perche' una skin non puo' raccontare una verita' diversa dal disegno accanto:
// e' la classe di bug che ci costa di piu' — lo stesso concetto in due strati che
// col tempo divergono.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Verifiche consecutive con la porta giu' prima di crederci — anti-flap: un blip
  // non e' un fatto. UNICO punto di verita': la stessa soglia la usa la regola del
  // «cavo fantasma» (lib/drift-report.js, via `opts.downStreakN`). Un numero uguale
  // scritto in due posti prima o poi diventa diverso.
  const DOWN_STREAK_N = 3;

  // portShade(pi, n) -> 'shut' | 'no-link' | null
  //
  //   'shut'    — ifAdminStatus = down: spenta a mano. Batte 'no-link' perche' una
  //               porta in `shutdown` e' ovviamente anche senza link: dirlo sarebbe
  //               vero e inutile.
  //   'no-link' — nessun link da >= n verifiche consecutive.
  //   null      — non risulta niente. Che NON vuol dire «accesa»: un agente che non
  //               espone ifAdminStatus non sta dicendo che la porta e' su, non sta
  //               dicendo niente. Per questo `adminDown` si confronta con `=== true`
  //               e non per verita'/falsita' del campo.
  //
  // Entrano SOLO misure: `adminDown` (scritto dal solo poll SNMP) e `downStreak`
  // (accumulato in app-drift per le sole porte con `ifName` su nodi che hanno
  // RISPOSTO — senza quel doppio cancello sarebbe un'opinione). `status` NO: quel
  // campo ha tre scrittori con tre significati (l'utente che tira un cavo, l'import
  // DCIM, il poll), quindi non e' una misura.
  //
  // MANUAL-FIRST: se l'utente ha dichiarato lo stato della porta (`statusOvr`), il
  // LED e' suo e nessuna misura glielo riscrive sotto. Non e' nascondere la
  // contraddizione: e' che il posto dove si discutono dichiarato-contro-misurato e'
  // la Verifica, non un pixel da 7 px.
  function portShade(pi, n) {
    if (!pi || typeof pi !== 'object') return null;
    if (pi.statusOvr != null) return null;
    if (pi.adminDown === true) return 'shut';
    const N = Math.max(1, Number.isFinite(+n) ? +n : DOWN_STREAK_N);
    return ((Number(pi.downStreak) || 0) >= N) ? 'no-link' : null;
  }

  // nextDownStreak(pi) -> il nuovo valore di `downStreak` dopo UNA verifica.
  //
  // Lo streak conta da quante verifiche consecutive la porta non ha link, e serve a
  // due cose: il grigio scuro «no-link» qui sopra e il «cavo fantasma» (un cavo
  // DEDOTTO che ha perso l'evidenza, lib/drift-report.js). Percio' deve contare solo
  // cio' che e' davvero una PROVA sul cavo.
  //
  // ⚠️ Una porta in `shutdown` non lo e'. E' ovviamente anche senza link, ma quel
  // «senza link» e' la conseguenza di una DECISIONE, non un'osservazione sul cavo:
  // finche' la porta e' chiusa non stiamo guardando il cablaggio, stiamo guardando
  // una scelta. Contarlo produceva due danni reali:
  //   · riaprendo la porta il LED diventava SUBITO grigio scuro, con uno streak
  //     maturato per il motivo sbagliato (dovrebbe tornare grigio neutro e
  //     ri-guadagnarsi il «no-link» in N verifiche vere);
  //   · un cavo DEDOTTO su quella porta veniva promosso a «fantasma» — attenuato al
  //     35% e tratteggiato rado, cioe' praticamente sparito dal disegno — solo
  //     perche' qualcuno aveva spento la porta.
  // Si azzera invece di congelarsi, come gia' si fa quando il device tace: se non
  // possiamo osservare, non accumuliamo. E' la stessa scelta d'onesta'.
  //
  // ⚠️ E nemmeno una lettura MANCANTE lo e'. Qui si guardava `pi.status`, che non e'
  // una misura — ha tre scrittori con tre significati (l'utente che tira un cavo,
  // l'import DCIM, il poll) e soprattutto, quando l'`ifOperStatus` non arriva,
  // CONSERVA il valore vecchio: la serie avanzava sulla fede di un'osservazione che
  // questo giro nessuno aveva rifatto. Succede per davvero — walk troncata su tabella
  // lunga, interfaccia sparita dalla tabella, agente che risponde `unknown(4)` cioe'
  // «non lo so» — ed e' la stessa classe della porta chiusa: un non-osservato che
  // diventa prova. Entra invece `operUp`, la MISURA gemella di `adminDown`: true c'e'
  // link, false e' giu', ASSENTE non e' stata letta. Un progetto salvato prima che
  // questa misura esistesse non accumula finche' il primo poll non la scrive — e va
  // bene cosi': e' esattamente cio' che sappiamo di lui.
  function nextDownStreak(pi) {
    if (!pi || typeof pi !== 'object') return 0;
    if (pi.adminDown === true) return 0;     // spenta per decisione: nessuna prova sul cavo
    if (pi.operUp !== false) return 0;       // c'e' link, oppure non l'abbiamo misurata
    return (Number(pi.downStreak) || 0) + 1;
  }

  // forgetPortMeasure(pi) — la SCADENZA delle due misure, gemella di portShade().
  //
  // Le scrive solo un poll RIUSCITO: `adminDown` in app-snmp, `downStreak` in
  // app-drift. Quando lo switch smette di rispondere nessuno le tocca piu', e una
  // porta continuerebbe a dirsi «spenta a mano» sulla fede di una lettura vecchia di
  // settimane — un nero che non scade. Un'affermazione forte non puo' sopravvivere
  // alla prova che la reggeva: se non lo sappiamo piu', si torna al grigio neutro
  // («non risulta»), che e' esattamente cio' che sappiamo.
  //
  // Si dimenticano INSIEME perche' hanno la stessa fonte e la stessa data di
  // scadenza; separarle vorrebbe dire regole che col tempo divergono. Sono CINQUE:
  // `adminDown` (spenta a mano), `operUp` (c'e' link), `downStreak` (da quante
  // verifiche non c'e'), `operWait` (la parola dell'agente quando non e' ne' su ne'
  // giu': dormant, testing) e `stpBlocked` (lo spanning-tree la tiene in blocco: c'e'
  // link ma il traffico non passa). `operWait` e' quella che sostituisce il vecchio
  // stato «idle»: era una TINTA che non scadeva mai, adesso e' una lettura che scade
  // con la prova che la reggeva. `stpBlocked` e' dello stesso genere: un segno sul
  // LED che sopravvivesse a un apparato spento direbbe «bloccata» su una porta di cui
  // non sappiamo piu' niente.
  // Muta il record in loco (e' un campo di stato del progetto, non un valore puro):
  // ritorna true se qualcosa e' stato dimenticato davvero.
  function forgetPortMeasure(pi) {
    if (!pi || typeof pi !== 'object') return false;
    let forgotten = false;
    if (pi.downStreak) { pi.downStreak = 0; forgotten = true; }
    if (Object.prototype.hasOwnProperty.call(pi, 'adminDown')) { delete pi.adminDown; forgotten = true; }
    if (Object.prototype.hasOwnProperty.call(pi, 'operUp')) { delete pi.operUp; forgotten = true; }
    if (Object.prototype.hasOwnProperty.call(pi, 'operWait')) { delete pi.operWait; forgotten = true; }
    if (Object.prototype.hasOwnProperty.call(pi, 'stpBlocked')) { delete pi.stpBlocked; forgotten = true; }
    // le VLAN in cui e' bloccata sono un attributo di `stpBlocked`, non una sesta misura: se ne vanno con lui
    if (Object.prototype.hasOwnProperty.call(pi, 'stpBlockedVlans')) { delete pi.stpBlockedVlans; forgotten = true; }
    return forgotten;
  }

  // ── Spanning-tree: una porta in blocco ──────────────────────────────────────────────────────
  // «E' bloccata?» e' un campo DELLA PORTA (`stpBlocked`), scritto da un poll riuscito e dimenticato da
  // `forgetPortMeasure` come le altre misure. Un Port-channel e' UNA porta per lo spanning-tree (la lettura
  // arriva sull'ifIndex dell'aggregatore) e sul rack il Po logico non ha un LED, i membri si': ci pensa il
  // DRIVER, che scrive lo stato dell'aggregato su ogni membro via `lagIfIndex` (appartenenza misurata).
  // Qui non si ricostruisce niente: una ricerca «per nome del gruppo» fra le porte di TUTTI i nodi faceva
  // contagiare due switch con lo stesso `Port-channel1`, perdeva il segno se il gruppo veniva rinominato a
  // mano e rileggeva tutta la mappa per ogni membro disegnato. La regola vive comunque QUI e non nei
  // renderer, come portShade, per non divergere fra frontale, skin, suggerimento ed export.

  // Lo stato di blocco della porta: 'blocking' | 'broken' | null.
  function stpBlockedState(pi) {
    return (pi && (pi.stpBlocked === 'blocking' || pi.stpBlocked === 'broken')) ? pi.stpBlocked : null;
  }

  // ── Lo STATO della porta e da dove viene ───────────────────────────────────────────────────
  // `status` NON e' una misura: lo scrivono il poll, chi tira un cavo e l'import DCIM (v. sopra).
  // La misura che ne e' la controparte e SCADE e' `operUp`/`adminDown`: la scrive solo un poll
  // riuscito e `forgetPortMeasure` la dimentica quando l'apparato tace. Da lì in poi la domanda
  // «questo stato e' stato LETTO?» ha una risposta sola, e sta qui — la usa anche
  // lib/drift-snapshot.js (`measured`) invece di riscriverla.

  // Questa porta e' stata TOCCATA da un poll che l'apparato ha risposto?
  function portMeasured(pi) {
    return !!pi && typeof pi === 'object' && (pi.operUp != null || pi.adminDown != null);
  }

  // Un cavo e' stato tirato (o inferito) su questa porta: sulla carta e' «attiva». Un seme, non una
  // lettura — e un seme NON scavalca una misura: se lo switch ha detto «giu'», resta giu' e la
  // contraddizione la discute la Verifica, non un LED che torna verde per un cavo disegnato.
  // `onlyIfEmpty`: riempi solo dove non c'e' gia' uno stato. Ritorna true se ha scritto.
  function seedPortActive(pi, onlyIfEmpty) {
    if (!pi || typeof pi !== 'object') return false;
    if (portMeasured(pi)) return false;
    if (onlyIfEmpty && pi.status) return false;
    pi.status = 'active';
    return true;
  }

  // L'ultimo cavo e' sparito: lo stato «attiva» seminato dal cavo se ne va con lui, quello MISURATO no
  // (cancellarlo vorrebbe dire dimenticare una lettura buona per aver tolto un disegno). Ritorna true
  // se ha cancellato.
  function releasePortActive(pi) {
    if (!pi || typeof pi !== 'object' || portMeasured(pi) || !('status' in pi)) return false;
    delete pi.status;
    return true;
  }

  // Da dove viene lo stato che la porta MOSTRA: 'declared' (lo ha scritto una persona: la sua
  // dichiarazione, oppure il cavo/l'import che l'ha seminato), 'measured' (lo ha letto un poll) o
  // null (nessuno stato). `statusOvr` e' la dichiarazione della persona e vince sempre.
  function portStatusSource(pi) {
    if (!pi || typeof pi !== 'object') return null;
    if (pi.statusOvr != null && pi.statusOvr !== '') return 'declared';
    if (!pi.status) return null;
    return portMeasured(pi) ? 'measured' : 'declared';
  }

  // ── Gli slot della PERSONA ────────────────────────────────────────────────
  // Accanto ai campi che scrive la lettura (stato, velocita', duplex, VLAN) la porta ha lo slot di chi dichiara: la persona dal
  // pannello, l'import DCIM. «Ripristina», «adotta la realta'» e l'indicatore della tabella chiedono tutti la stessa cosa — quali
  // sono — e un elenco scritto in tre posti si dimentica al primo campo nuovo (il duplex e' stato il quarto).
  const PORT_OVERRIDE_FIELDS = Object.freeze(['statusOvr', 'speedOvr', 'duplexOvr', 'vlanOvr']);

  /** La porta ha almeno uno slot della persona compilato? (`0` e `''` contano: sono valori, non assenza.) */
  function hasPortOverride(pi) {
    return !!pi && PORT_OVERRIDE_FIELDS.some(function (f) { return pi[f] != null; });
  }

  /** Toglie TUTTI gli slot della persona dalla porta (muta `pi`); la lettura non si tocca. */
  function clearPortOverrides(pi) {
    if (!pi) return;
    PORT_OVERRIDE_FIELDS.forEach(function (f) { delete pi[f]; });
  }

  return { DOWN_STREAK_N, portShade, nextDownStreak, forgetPortMeasure, portMeasured, seedPortActive, releasePortActive, portStatusSource,
    stpBlockedState, PORT_OVERRIDE_FIELDS, hasPortOverride, clearPortOverrides };
});

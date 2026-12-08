// ============================================================
// CABLE VALIDATE — validazioni smart incompatibilità (P1.4)
// ============================================================
// Funzione PURA: dato un link (cavo) + contesto SNMP opzionale, ritorna una
// lista di problemi { level:'error'|'warn', code, variant?, params? }. NESSUNA
// parola: la lib dice QUALE norma non torna e con quali numeri, la frase la
// compone il renderer via i18n (chiavi `cbl.<code>[.<variant>].t/.w`). Il testo
// reso resta EDUCATIVO — spiega il PERCHE' (norma/standard), non solo il blocco —
// ma ora esiste in ogni lingua dell'app, non solo in italiano.
// Nessun accesso a DOM/state: input espliciti → output. UMD-lite (browser+test).
//
// Campi link usati: medium ('copper'|'fiber'|'dac'), cableCategory (Cat5e..Cat8,
// OS2/OM3/OM4/OM5), connector (RJ45/LC/SC/MPO|MTP/SFP..), maxSpeed
// ('100M'..'400G'), poe ('none'|'802.3af'|'802.3at'|'802.3bt'), length|lengthM (m).
// opts: { srcModule, dstModule } il modulo che ciascun capo DICHIARA (`ports[pid].transceiver`, lib/port-transceiver.js) — regola 10d;
// { snmpSpeedMbps, snmpMedium } per il cross-check realtà↔documentazione;
// { fiberEnds: [{ name, mode }] } i pannelli SOLO-FIBRA ai capi del cavo (cassetto ottico, patch panel «fibra»),
// ciascuno col suo modo dichiarato (`sm-os2`, `mm-om4`…, '' se non dichiarato) — regole 14 e 15.
(function (root, factory) {
  const isNode = typeof module !== 'undefined' && !!module.exports;
  // lib/cable-category.js: cosa sia una categoria di cavo, in un posto solo (v. la sua testata). Nel browser e' uno
  // <script> caricato prima di questo.
  const api = factory(isNode ? require('./cable-category.js') : root, isNode ? require('./port-transceiver.js') : root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function (CC, PT) {
  'use strict';

  const FIBER_CONNECTORS = ['LC', 'SC', 'MPO/MTP'];
  // Velocità garantita per categoria rame a 100m (Mbps). 802.3bz (NBASE-T):
  // 2.5G su Cat5e, 5G su Cat6; 10G richiede Cat6A (Cat6 solo ≤55m); Cat8 → 40G a 30m.
  const COPPER_CAT_MAX = { Cat5e: 2500, Cat6: 5000, 'Cat6A': 10000, Cat7: 10000, Cat8: 40000 };
  // Lunghezza massima di CANALE (m) quando la reach della categoria è < 100m:
  // Cat8 (Classe I/II) è specificata solo fino a 30m per 25/40GBASE-T. Le altre
  // categorie reggono 100m alla loro velocità nominale (il caso 10G@Cat6→55m è
  // già coperto dalla regola #3 speed-cat, quindi non serve qui).
  const COPPER_CAT_MAXLEN = { Cat8: 30 };
  // Eccezioni di NORMA: coppie categoria+velocità che lo standard ammette entro una
  // distanza ridotta. 10GBASE-T su Cat6 è ammesso da 802.3an/TSB-155 fino a 55 m
  // (oltre serve Cat6A). Senza questa tabella una posa CONFORME prendeva comunque
  // un warning — e un avviso su ciò che è a norma insegna a ignorare gli avvisi.
  const CAT_SPEED_SHORT_REACH = { 'Cat6:10000': 55 };

  // Portata della FIBRA in metri, per classe ottica e velocità (IEEE 802.3 —
  // 10GBASE-SR/40GBASE-SR4/100GBASE-SR4 su multimodale, LR/LX su monomodale).
  // NON è una tabella per velocità nominale: sulla multimodale la portata crolla
  // al salire del bitrate, quindi «OM3 arriva a 300 m» è vero a 10G e falso a 40G
  // (100 m). Una regola che ignorasse la velocità sarebbe peggio di nessuna regola.
  // OS2 (monomodale): 10 km è la portata dell'ottica LR/LX più comune; oltre serve
  // un'ottica ER/ZR e la si dichiara a mano, quindi qui non si segnala nulla.
  const FIBER_REACH = {
    OM3: { 1000: 1000, 10000: 300, 25000: 70, 40000: 100, 100000: 70 },
    OM4: { 1000: 1100, 10000: 400, 25000: 100, 40000: 150, 100000: 100 },
    OM5: { 1000: 1100, 10000: 400, 25000: 100, 40000: 150, 100000: 150 },
    OS2: { 1000: 10000, 10000: 10000, 25000: 10000, 40000: 10000, 100000: 10000 },
  };
  function _fiberReach(cat, mbps) {
    const row = FIBER_REACH[cat];
    if (!row) return 0;                       // classe non dichiarata: niente da verificare
    return row[mbps] || 0;                    // velocità fuori tabella: si tace, non si inventa
  }
  // La classe ottica più economica che regge quella velocità su quella distanza —
  // il consiglio educativo, come `_minCatFor` per il rame.
  function _minFiberFor(mbps, len) {
    for (const c of ['OM3', 'OM4', 'OM5', 'OS2']) {
      const r = _fiberReach(c, mbps);
      if (r && len <= r) return c;
    }
    return null;
  }
  const SPEED_MBPS = { '100M': 100, '1G': 1000, '2.5G': 2500, '5G': 5000, '10G': 10000, '25G': 25000, '40G': 40000, '100G': 100000, '400G': 400000 };

  function _speedMbps(s) { return SPEED_MBPS[String(s || '').trim()] || 0; }
  // Elenco di VLAN normalizzato: interi 1..4094, senza doppioni, in ordine. Serve
  // a confrontare due liste senza che l'ordine o una ripetizione facciano rumore.
  function _vlanSet(v) {
    const arr = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[^0-9]+/);
    const out = [];
    for (const x of arr) {
      const n = parseInt(x, 10);
      if (Number.isFinite(n) && n >= 1 && n <= 4094 && !out.includes(n)) out.push(n);
    }
    return out.sort((p, q) => p - q);
  }
  function _mbpsLabel(m) {
    if (!m) return '';
    if (m >= 1000) return (m % 1000 === 0 ? (m / 1000) : (m / 1000).toFixed(1).replace(/\.0$/, '')) + 'G';
    return m + 'M';
  }
  // Categoria rame minima che regge la velocità (per il consiglio educativo).
  function _minCatFor(mbps) {
    const order = ['Cat5e', 'Cat6', 'Cat6A', 'Cat7', 'Cat8'];
    for (const c of order) if (COPPER_CAT_MAX[c] >= mbps) return c;
    return null; // oltre il rame
  }

  function validateCable(link, opts) {
    const l = link || {};
    opts = opts || {};
    const out = [];
    const med = l.medium || '';
    // `cableCategory` lo scrive anche l'import da un DCIM, che le chiama a modo suo (`cat6a`, `fiber-sm`): `cat` e'
    // la categoria del pannello se si riconosce (`Cat6A`), altrimenti il testo com'e'; `kind` dice se e' rame o fibra
    // anche quando il grado non c'e' — le regole sul MEZZO chiedono questo, quelle sul grado (portate, velocita') `cat`.
    const rawCat = l.cableCategory || '';
    const cat = CC.canonicalCableCategory(rawCat) || rawCat;
    const kind = CC.cableCategoryKind(rawCat);
    const conn = l.connector || '';
    const poe = l.poe && l.poe !== 'none' ? l.poe : '';
    const len = Number(l.length != null ? l.length : l.lengthM);
    const hasLen = Number.isFinite(len) && len > 0;
    const speed = _speedMbps(l.maxSpeed);

    // 1) Mezzo ↔ categoria incoerenti. Stesso `code` (la classe di errore), due
    //    `variant` (il verso dello sbaglio): i chiamanti che filtrano per code
    //    continuano a funzionare, il renderer sceglie la frase giusta.
    if (med === 'copper' && kind === 'fiber') {
      out.push({ level: 'error', code: 'medium-cat', variant: 'fiberOnCopper', params: { cat } });
    }
    if (med === 'fiber' && kind === 'copper') {
      out.push({ level: 'error', code: 'medium-cat', variant: 'copperOnFiber', params: { cat } });
    }

    // 2) Mezzo ↔ connettore incoerenti
    if (med === 'copper' && FIBER_CONNECTORS.includes(conn)) {
      out.push({ level: 'error', code: 'medium-conn', variant: 'fiberConnOnCopper', params: { conn } });
    }
    if (med === 'fiber' && conn === 'RJ45') {
      out.push({ level: 'error', code: 'medium-conn', variant: 'rj45OnFiber' });
    }

    // 3) Velocità oltre la categoria del rame (es. 10G su Cat5e/Cat6) — SALVO le
    //    eccezioni a corto raggio, quando la lunghezza è dichiarata e ci sta dentro:
    //    10G su Cat6 a 40 m è una posa a norma, non un errore da segnalare.
    const shortReach = CAT_SPEED_SHORT_REACH[cat + ':' + speed];
    const withinShortReach = !!shortReach && hasLen && len <= shortReach;
    if (med === 'copper' && speed && COPPER_CAT_MAX[cat] && speed > COPPER_CAT_MAX[cat] && !withinShortReach) {
      const rec = _minCatFor(speed);
      // Reach REALE della categoria (Cat8 = 30m per 25/40GBASE-T, non 100m): il
      // messaggio prima diceva sempre "a 100m", errato per le categorie a corto raggio.
      const catReach = COPPER_CAT_MAXLEN[cat] || 100;
      const recReach = rec ? (COPPER_CAT_MAXLEN[rec] || 100) : 100;
      // `tail` non e' piu' una frase ma la SCELTA della frase: quale categoria
      // consigliare, o che il rame non ci arriva affatto.
      out.push({
        level: 'warn', code: 'speed-cat',
        params: {
          speed: l.maxSpeed, cat, catMax: _mbpsLabel(COPPER_CAT_MAX[cat]), catReach,
          rec: rec || '', recReach,
          tail: rec ? ((cat === 'Cat6' && speed === 10000) ? 'recCat6' : 'rec') : 'noCopper',
        },
      });
    }

    // 4) Lunghezza rame > 100m (TIA-568)
    if (med === 'copper' && hasLen && len > 100) {
      out.push({ level: 'warn', code: 'copper-length', params: { len } });
    }

    // 4b) Categoria a reach corta oltre la sua lunghezza massima (oggi: Cat8 → 30m).
    //     Solo entro i 100m: oltre, è la regola #4 (canale TIA-568) a parlare.
    if (med === 'copper' && hasLen && COPPER_CAT_MAXLEN[cat] && len > COPPER_CAT_MAXLEN[cat] && len <= 100) {
      out.push({ level: 'warn', code: 'cat-reach', params: { cat, len, max: COPPER_CAT_MAXLEN[cat] } });
    }

    // 4c) FIBRA oltre la portata della sua classe ottica, alla velocità dichiarata.
    //     Regola gemella di `cat-reach` per il rame: finora la tratta in fibra non
    //     veniva validata affatto, e una dorsale OM3 tirata a 400 m a 10G — che non
    //     si accende — passava senza una parola. Serve la velocità: la portata
    //     della multimodale CROLLA al salire del bitrate (OM3: 300 m a 10G, 100 m a
    //     40/100G), quindi «OM3 va bene fino a 300 m» da solo sarebbe falso.
    if (med === 'fiber' && hasLen && speed) {
      const reach = _fiberReach(cat, speed);
      if (reach && len > reach) {
        out.push({ level: 'warn', code: 'fiber-reach',
          params: { cat, len, max: reach, speed: l.maxSpeed, rec: _minFiberFor(speed, len) || '' } });
      }
    }

    // 5) DAC troppo lungo
    if (med === 'dac' && hasLen && len > 10) {
      out.push({ level: 'warn', code: 'dac-length', params: { len } });
    }

    // 6) PoE su fibra (impossibile)
    if (poe && med === 'fiber') {
      out.push({ level: 'error', code: 'poe-fiber' });
    }

    // 7) 802.3bt (PoE++) su Cat5e (marginale)
    if (poe === '802.3bt' && med === 'copper' && cat === 'Cat5e') {
      out.push({ level: 'warn', code: 'poe-cat' });
    }

    // 8) Cross-check realtà↔doc: la porta negozia più del cavo dichiarato
    const snmpMbps = Number(opts.snmpSpeedMbps) || 0;
    if (speed && snmpMbps && snmpMbps > speed) {
      out.push({ level: 'warn', code: 'speed-vs-snmp', params: { real: _mbpsLabel(snmpMbps), doc: l.maxSpeed } });
    }

    // 9) Cross-check mezzo: SNMP vede un mezzo diverso da quello documentato.
    //    I due mezzi viaggiano come CHIAVI (copper/fiber/dac): «Rame»/«Fibra»
    //    sono parole, e le parole stanno nel renderer.
    const snmpMed = opts.snmpMedium || '';
    if (med && snmpMed && med !== snmpMed) {
      out.push({ level: 'warn', code: 'medium-vs-snmp', params: { snmp: snmpMed, doc: med } });
    }

    // 10) Native VLAN mismatch su trunk fra due apparati attivi (switch↔switch):
    //     su un device reale è un errore (loop/leak di traffico untagged).
    const sn = parseInt(opts.srcNative, 10), dn = parseInt(opts.dstNative, 10);
    if (opts.isTrunk && sn >= 1 && dn >= 1 && sn !== dn) {
      out.push({ level: 'error', code: 'native-mismatch', params: { a: sn, b: dn } });
    }

    // 10b) Duplex DICHIARATO discordante ai due capi: uno full e l'altro half. E' il guasto classico del duplex (collisioni tardive,
    //      throughput a pezzi con il link «su»), e si confrontano solo due dichiarazioni: `auto` non e' una contraddizione (due
    //      estremi che negoziano si accordano; il forzato contro l'auto e' una storia che dipende dall'apparato e qui non si indovina).
    const sdup = opts.srcDuplex, ddup = opts.dstDuplex;
    if ((sdup === 'full' && ddup === 'half') || (sdup === 'half' && ddup === 'full')) {
      out.push({ level: 'warn', code: 'duplex-mismatch', params: { a: sdup, b: ddup } });
    }

    // 10c) MTU DICHIARATO diverso ai due capi. Il link sta su e i pacchetti piccoli passano: si perdono quelli grandi,
    //      e il guasto si presenta come «funziona il ping, non funziona la copia». Si confrontano solo due dichiarazioni,
    //      e non c'e' nessuna soglia: quale dei due valori sia quello giusto lo sa chi ha progettato la rete.
    const smtu = Number(opts.srcMtu), dmtu = Number(opts.dstMtu);
    if (smtu > 0 && dmtu > 0 && smtu !== dmtu) {
      out.push({ level: 'warn', code: 'mtu-mismatch', params: { a: smtu, b: dmtu } });
    }

    // 10d) MODULO dichiarato su un capo contro il cavo che c'e': un alloggiamento e' un foro, e cosa ci sta dentro lo dichiara la persona (lib/port-transceiver.js).
    //      Due dichiarazioni che si contraddicono (un modulo in rame su un cavo in fibra, un DAC su una fibra) o un cavo su un alloggiamento dichiarato
    //      vuoto. Se manca una delle due dichiarazioni non si dice niente. Un capo per volta, ma lo stesso reperto non esce due volte.
    const _txMedium = PT.linkMedium(l), _txSeen = new Set();
    for (const mod of [opts.srcModule, opts.dstModule]) {
      const code = PT.transceiverVsCable(mod, _txMedium);
      const key = code && (code + '|' + PT.normalizeTransceiver(mod));
      if (!code || _txSeen.has(key)) continue;
      _txSeen.add(key);
      out.push({ level: 'warn', code, params: { module: PT.normalizeTransceiver(mod), medium: _txMedium } });
    }

    // 11) ALLOWED VLAN asimmetriche sui due capi del trunk. La nativa la copre
    //     la regola sopra; qui si guardano le taggate, che sono l'altra meta' del
    //     trunk e nessuno confrontava. Sul ferro non e' un link-down: il cavo si
    //     alza e passa solo l'intersezione delle due allowed list, mentre le VLAN
    //     presenti da un capo solo le scarta il peer. E' la causa piu' comune del
    //     «funziona per alcune VLAN e non per altre», e la piu' difficile da vedere
    //     proprio perche' il link e' UP e i contatori girano.
    //
    //     ⚠️ `warn` e non `error`: restringere la allowed list di un trunk e' una
    //     pratica legittima, e da fuori non si distingue una restrizione voluta da una
    //     dimenticanza. Si dice COSA e' asimmetrico e si lascia decidere — che e'
    //     poi l'unica cosa onesta da fare con un dato che non porta l'intenzione.
    //
    //     ⚠️ Servono ENTRAMBE le liste piene. Un agente che non pubblica le VLAN
    //     trasportate lascia il suo capo VUOTO, e vuoto vuol dire «non l'ho letto»,
    //     non «non ne porta»: confrontarlo direbbe che l'altro capo ha tutto in piu'.
    //     Sul banco succede per davvero — un vIOS non espone la tabella.
    const sv = _vlanSet(opts.srcVlans), dv = _vlanSet(opts.dstVlans);
    if (opts.isTrunk && sv.length && dv.length) {
      const soloA = sv.filter(v => !dv.includes(v));
      const soloB = dv.filter(v => !sv.includes(v));
      if (soloA.length || soloB.length) {
        out.push({
          level: 'warn', code: 'trunk-vlans-mismatch',
          params: { a: soloA.join(', ') || '—', b: soloB.join(', ') || '—' },
        });
      }
    }

    // 12) I due capi di un cavo ACCESS dicono VLAN diverse con la STESSA autorità.
    //     Gemello della regola 10, che copre la stessa contraddizione sul trunk: là
    //     sono due native, qui sono due VLAN di accesso, e sul ferro il risultato è
    //     lo stesso — i due lati stanno in domini diversi e il traffico non passa.
    //
    //     ⚠️ La DECISIONE non si prende qui. «Che VLAN serve questo cavo» ha una
    //     sola risposta, in lib/link-vlan-color.js, e ricomporla qui sarebbe la
    //     classe di difetto più ricorrente di questo progetto: due strati che
    //     rispondono diverso alla stessa domanda. Il verdetto arriva già fatto
    //     (`opts.vlanConflict.ends`) e qui diventa un REPERTO.
    //
    //     ⚠️ Perché serviva: la contraddizione esisteva già, ma solo come COLORE —
    //     il cavo usciva neutro, come un trunk, e nessun elenco la nominava. Il
    //     caso peggiore era l'unico senza una riga che lo dicesse.
    const _cc = opts.vlanConflict;
    const _ends = (_cc && Array.isArray(_cc.ends)) ? _cc.ends.map(Number).filter(v => Number.isFinite(v)) : [];
    if (_ends.length === 2 && _ends[0] !== _ends[1]) {
      out.push({ level: 'error', code: 'vlan-ends-disagree', params: { a: _ends[0], b: _ends[1] } });
    }

    // 13) L'IP di un capo cade in una VLAN diversa da quella in cui risulta la
    //     porta. Il colore del cavo segue l'INDIRIZZO dell'endpoint (source
    //     'declared-ip'), ma la porta a cui e' cablato risulta in un'altra VLAN:
    //     o l'IP sta nella sottorete sbagliata, o la porta nella VLAN sbagliata.
    //     Come la regola 12, la DECISIONE arriva gia' fatta dalla glue
    //     (`opts.ipVlanMismatch`) — qui e' solo un reperto SOBRIO (warn): non si
    //     distingue una scelta voluta da una svista, e non si rifa' il calcolo
    //     della VLAN (una sola risposta, in lib/link-vlan-color.js).
    const _iv = opts.ipVlanMismatch;
    const _ivIp = _iv ? parseInt(_iv.ip, 10) : NaN;
    const _ivPort = _iv ? parseInt(_iv.port, 10) : NaN;
    if (Number.isFinite(_ivIp) && Number.isFinite(_ivPort) && _ivIp !== _ivPort) {
      out.push({ level: 'warn', code: 'ip-vlan-mismatch', params: { ip: _ivIp, port: _ivPort } });
    }

    // 14) Un cavo NON in fibra a un pannello che accetta solo fibra (cassetto ottico, patch panel «fibra»). Il fatto e'
    //     scritto da una persona: il mezzo rame/DAC, oppure — senza mezzo — una categoria di rame. Non dichiarato non e'
    //     rame: niente da dire. `error`, come «RJ45 su fibra»: non e' un margine, e' un connettore che non c'entra.
    //     ⚠️ Chi dice QUALI nodi sono pannelli solo-fibra e' `fiberOnlyPanel` (lib/fiber-slot.js): arrivano da fuori in
    //     `opts.fiberEnds` ([{ name, mode }], uno per pannello), qui non si ridecide.
    const ends = Array.isArray(opts.fiberEnds) ? opts.fiberEnds.filter((e) => e && typeof e === 'object') : [];
    const copperish = med === 'copper' || med === 'dac' || (!med && kind === 'copper');
    if (copperish) {
      for (const e of ends) out.push({ level: 'error', code: 'fiber-panel-medium', params: { name: String(e.name == null ? '' : e.name), doc: med === 'dac' ? 'dac' : 'copper' } });
    }

    // 15) La CLASSE: monomodale contro multimodale. Si confronta la FAMIGLIA, non il grado: OM3 su un pannello OM4 e' al
    //     piu' una portata minore (la regola della portata la dice), SM contro MM no — luce da 9 µm contro 50 µm. `warn`:
    //     da fuori non si distingue una scelta voluta da una svista. Servono ENTRAMBE dichiarate; sopra un mezzo gia'
    //     sbagliato (rame) non si confronta nulla.
    const cableFam = (!copperish && kind === 'fiber') ? CC.cableCategoryFamily(rawCat) : '';
    if (cableFam) {
      for (const e of ends) {
        const panelFam = _panelFamily(e.mode);
        if (panelFam && panelFam !== cableFam) {
          out.push({ level: 'warn', code: 'fiber-panel-class',
            params: { name: String(e.name == null ? '' : e.name), mode: String(e.mode).split('-').pop().toUpperCase(), cat, panelFam, cableFam } });
        }
      }
    }

    return out;
  }

  // La famiglia ottica che un PANNELLO dichiara con la sua chiave (`sm-os2`, `mm-om4`): l'ultimo pezzo e' la classe, e
  // la famiglia di una classe la dice lib/cable-category.js (la stessa del cavo). '' se non e' una classe nota.
  function _panelFamily(mode) {
    return CC.cableCategoryFamily(String(mode == null ? '' : mode).split('-').pop());
  }

  return { validateCable };
});

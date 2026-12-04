// ============================================================
// DECISIONI DI RICONCILIAZIONE — dall'anteprima import DCIM al pannello
// ============================================================
// Trasforma gli avvisi STRUTTURATI del mapper (report.issues, vedi lib/dcim-map.js)
// in ciò che l'utente deve davvero fare: un elenco di DECISIONI, non di eventi.
//
// La regola che governa tutto: **una riga = una decisione, mai un apparato**. Se
// tredici switch hanno lo stesso problema è UNA scelta applicata a tredici, non
// tredici avvisi identici — che è esattamente ciò che il pannello mostrava prima.
//
// Qui non esiste una sola stringa da leggere a schermo: questa libreria emette
// CODICI (`code`, `option`, `severity`) e i dati per comporre il testo. Le parole
// vivono in lib/i18n.js. È il confine che impedisce il ritorno del bug originale,
// dove il motore scriveva una frase e l'interfaccia la ri-parsava con una regex.
//
// ── INPUT ────────────────────────────────────────────────────────────────────
//   report = { issues:[{code,...}], counts:{devices,cables,vlans,racks,...},
//              issuesTotal?:number }
//   chosen = { 'ports.overTemplate': 'useNetbox', … }   // scelte dell'utente
//
// ── OUTPUT ───────────────────────────────────────────────────────────────────
//   { outcome:  { devices, cables, vlans, racks, costs:[{code,severity,n}] },
//     decisions:[ { code, severity:'choice', count, devices:[{id,name}], models:[],
//                   data:{}, options:[{id,isDefault}], chosen } ],
//     info:     [ { code, severity:'info'|'loss', count, devices:[], sample:[] } ] }
//
// `outcome` è il preventivo: cosa otterrò se premo Importa adesso. Va letto per
// primo — è l'unica cosa che chi importa legge davvero.
// Condiviso browser + test (UMD-lite).
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Catalogo: per ogni codice, che tipo di riga è e — se è una decisione — quali
  // alternative esistono e qual è il default. Il default NON è una preferenza
  // estetica: è il comportamento che l'import ha sempre avuto, così chi preme
  // Importa senza toccare nulla ottiene esattamente ciò che otteneva prima.
  //
  //   severity 'choice' → l'utente sceglie, e la scelta cambia l'esito
  //            'loss'   → non c'è alternativa e QUALCOSA NON ENTRA nel progetto
  //            'info'   → un limite dichiarato, nessuna perdita di documentazione
  const CATALOG = {
    // Nessuna porta va persa in nessuno dei due rami: si sceglie la DISPOSIZIONE del
    // frontale, non il conteggio (vedi il commento nel mapper).
    'ports.overTemplate': {
      severity: 'choice',
      options: ['keepCatalog', 'genericPanel'],
      def: 'keepCatalog',
    },
    // Un apparato NetBox `planned`/`staged`/`failed`/`decommissioning` entra come
    // quello in produzione, e nel documento non si distingue piu'. Il default resta
    // il comportamento storico (entrano tutti) perche' chi documenta un rollout ha
    // TUTTO in `planned` e un import vuoto sarebbe incomprensibile; ma ora la scelta
    // c'e', e i nomi si vedono comunque.
    'device.statusNotActive': {
      severity: 'choice',
      options: ['importAll', 'skipNotActive'],
      def: 'importAll',
    },
    'catalog.unmatched': { severity: 'info' },
    'catalog.ambiguous': { severity: 'choice', options: ['keepAuto'], def: 'keepAuto' },
    'role.unmapped': { severity: 'info' },
    'cable.skipped': { severity: 'loss' },
    // Fuori perimetro per scelta di prodotto (alimentazione, console, circuiti WAN):
    // non è un guasto, ma va DETTO — altrimenti «0 cavi non risolti» si legge come
    // «il cablaggio è tutto qui», mentre più della metà può essere restata fuori.
    'cable.outOfScope': { severity: 'info' },
    // Componenti che InfraNet non modella fuori dai PDU: non c'e' alternativa da
    // offrire, ma qualcosa di dichiarato in NetBox resta fuori → 'loss', in cima.
    'ports.consoleSkipped': { severity: 'loss' },
    'ports.powerSkipped': { severity: 'loss' },
    // Un patch panel o un cassetto ottico con un IP primario in NetBox: nel documento un passivo non ha un IP, quindi
    // l'indirizzo non entra. Qualcosa di dichiarato resta fuori e non c'e' un'alternativa da offrire → 'loss'.
    'ip.passiveIgnored': { severity: 'loss' },
    // Un rack NetBox che numera le unita' da un numero diverso da 1, o dall'alto: gli apparati entrano nella posizione FISICA
    // giusta, ma l'etichetta delle unita' (la numerazione) e' qualcosa che NetBox dichiara e il documento non tiene → 'loss'.
    'rack.numbering': { severity: 'loss' },
    // Con quella numerazione la posizione dichiarata non cade nel rack, o manca l'altezza per contarla dall'alto: l'apparato
    // resta nel rack senza unita' (mai una U inventata) → 'loss'.
    'rack.unitUnplaced': { severity: 'loss' },
    // ⚠️ 'device.tenantSkipped' RIMOSSA (2.8.2): diceva «il tenant non viene
    // mostrato», vero fino alla 2.8.0. Da quando c'e' il riquadro «Dichiarato dal
    // DCIM» il tenant si vede come ruolo, stato e platform — che una riga non ce
    // l'hanno — e questa sezione dichiara LIMITI: tenerla significava stampare un
    // limite inesistente in cima a ogni import.
    'stack.nameConflict': { severity: 'info' },
    'vlan.collapsed': { severity: 'info' },
    // Lo stesso numero di VLAN con nomi diversi: ne entra uno, gli altri restano fuori e non c'e' un'alternativa da offrire.
    'vlan.namesLost': { severity: 'loss' },
    // Le due righe sui prefissi dicono cosa ENTRA, non cosa resta fuori: fino alla
    // 2.8.x le reti senza VLAN sparivano e la seconda rete di una VLAN cancellava
    // la prima. Sono 'info' perche' ora non si perde niente e non c'e' da scegliere.
    'prefix.noVlan': { severity: 'info' },
    'prefix.multiPerVlan': { severity: 'info' },
    // Lo stesso CIDR dichiarato più volte (VRF diverse, o con e senza VLAN):
    // qui lo spazio dei prefissi è piatto e le righe si fondono. 'info' e non
    // 'loss' perché non si perde una rete — si perde la distinzione fra due
    // dichiarazioni che InfraNet non saprebbe comunque tenere separate.
    'prefix.collapsed': { severity: 'info' },
    // Indirizzi dichiarati in NetBox ma agganciati a nessun apparato: non entrano
    // e non c'e' un'alternativa da offrire, ma «Indirizzi IP 0» accanto a
    // «Prefissi 90» si legge come un guasto. 'info' e non 'loss': non si perde
    // niente che InfraNet sappia documentare — un indirizzo senza apparato non ha
    // una casa nel modello. Si dichiara il confine, non una perdita.
    'ip.unassigned': { severity: 'info' },
    // Il campo «indirizzo» della porta ne tiene UNO, IPv4. Un secondo indirizzo
    // sulla stessa interfaccia, un IPv6, o un indirizzo su un'interfaccia che nel
    // documento non ha una porta restano fuori DAVVERO: 'loss', come le altre
    // righe che dichiarano qualcosa di NetBox che il modello non sa tenere.
    'ip.portExtra': { severity: 'loss' },
    // L'indirizzo primario di un apparato che NetBox dichiara e che non e' un
    // indirizzo IP: il valore resta fuori (l'apparato entra). 'loss': qualcosa che
    // NetBox dichiara non arriva nel documento.
    'ip.invalid': { severity: 'loss' },
    // Questa dice cosa ENTRA, non cosa resta fuori: le prenotazioni dell'IPAM
    // diventano occupazione della rete, così «prossimo IP libero» smette di
    // proporre un indirizzo già impegnato. Nessuna scelta da fare → 'info'.
    'ip.reserved': { severity: 'info' },
    // I ruoli IPAM. La SCELTA (quale ruolo è la VLAN di gestione, quale la voce…)
    // non passa da qui: non è un'alternativa fra due comportamenti del motore, è
    // un abbinamento fra due vocabolari, e vive come riga a tendina nell'anteprima
    // — stessa forma dei «tipi da confermare». Qui stanno solo i suoi esiti.
    'vlanRole.applied': { severity: 'info' },
    // Non è una perdita — il documento tiene entrambe — ma è quasi sempre un
    // abbinamento sbagliato, e va guardato prima di premere Importa.
    'vlanRole.conflict': { severity: 'choice' },
    'vlanRole.nativeMany': { severity: 'choice' },
    // Un ruolo che sta solo sulle reti non ha una VLAN a cui appendersi: confine
    // dichiarato, non perdita — nel modello non c'è dove metterlo.
    'vlanRole.prefixOnly': { severity: 'info' },
    // Il wireless che ENTRA: radio, banda, canale, SSID, cifratura. 'info'.
    'wifi.imported': { severity: 'info' },
    // Questa invece è una LETTURA, non un dato: NetBox dice «personal» e non se
    // è WPA2 o WPA3. Si scrive WPA2 e si dichiara — 'choice', perché c'è
    // qualcosa da controllare e semmai correggere.
    'wifi.securityAssumed': { severity: 'choice' },
    'wifi.radiosCapped': { severity: 'loss' },
    // Le WLAN che NetBox dichiara e che non sono in servizio (`reserved`, `disabled`, `deprecated`) non entrano come SSID
    // vivi: una dichiarazione che resta fuori, senza alternativa da offrire → 'loss'.
    'wifi.inactiveSkipped': { severity: 'loss' },
    // I wireless link che ENTRANO come collegamenti radio ('info'), e quelli che restano fuori ('loss': previsti, o con
    // un capo che non e' entrato).
    'wifi.linksImported': { severity: 'info' },
    'wifi.linkSkipped': { severity: 'loss' },
    // Il canale largo: la banda entra, il numero no perché non è confrontabile.
    // 'choice' e non 'loss': c'è qualcosa da fare — scegliere il primario.
    'wifi.wideChannel': { severity: 'choice' },
    // Le macchine virtuali che ENTRANO, con la conversione delle unità detta a
    // voce alta nel testo: 'info'.
    'vm.imported': { severity: 'info' },
    // Le due righe che sono LETTURE e non dati — stessa famiglia di
    // `wifi.securityAssumed`: 'choice' senza alternative da spuntare, cioè
    // «questo l'ho dedotto io, controllalo».
    'vm.viaCluster': { severity: 'choice' },
    'vm.hostRetyped': { severity: 'choice' },
    // VM dichiarate in NetBox che nessun host importato rivendica: restano
    // fuori davvero → 'loss', in cima.
    'vm.noHost': { severity: 'loss' },
    // Il confine, non una perdita: le VM di apparati e cluster che questo
    // import non tocca. Senza questa riga «nessuna VM» si legge come un guasto.
    'vm.outOfScope': { severity: 'info' },
    'vm.addrExtra': { severity: 'loss' },
    // Una VM NetBox `planned`/`staged`/`failed`/`decommissioning` entrava come una in servizio. Ora porta il suo ciclo di vita
    // (`vm.status`) e l'anteprima lo dice; la scelta e' la stessa degli apparati. Il predefinito resta «entrano tutte»: chi
    // documenta un impianto da accendere ha tutto `planned`.
    'vm.statusNotActive': {
      severity: 'choice',
      options: ['importAll', 'skipNotActive'],
      def: 'importAll',
    },
    // Una scheda in modo `tagged-all` porta TUTTE le VLAN senza elencarle: non c'e' niente da scrivere, e quel che manca
    // al trunk dell'uplink dell'host e' una perdita da dire → 'loss'.
    'vm.taggedAll': { severity: 'loss' },
    // Campi che NetBox dichiara sulla VM e sulle sue schede e che InfraNet non tiene (serie, tag, campi personalizzati…):
    // una riga per campo, col numero di valori. Qualcosa di dichiarato resta fuori → 'loss'.
    'vm.fieldsSkipped': { severity: 'loss' },
    // Una velocità di porta che NetBox dichiara e che non è un numero intero di Mbps: non si arrotonda (si inventerebbe una
    // velocità), la porta resta senza velocità dichiarata e la riga lo dice → 'loss'.
    'port.speedUnusable': { severity: 'loss' },
    // Il tipo di PoE che NetBox dichiara su una porta e che InfraNet non puo' tenere: la classe vive sul CAVO, e solo se e' una classe
    // 802.3 (af, at, bt) e i due capi non ne dicono due diverse. Qualcosa di dichiarato resta fuori → 'loss'.
    'port.poeLeftOut': { severity: 'loss' },
    'pdu.outletsCapped': { severity: 'info' },
    'pdu.mgmtCapped': { severity: 'info' },
    'rack.missing': { severity: 'info' },
    // Le stanze nate dalle ubicazioni. 'choice' perche' la geometria e' una
    // NOSTRA scelta — NetBox non ha ne' posizione ne' dimensione — e l'utente
    // puo' rifarla a mano: e' esattamente il tipo di riga che chiede uno sguardo.
    'location.rooms': { severity: 'choice' },
    // Chi non ha un'ubicazione resta fuori dalle stanze: non e' una perdita
    // (l'apparato c'e'), e' un confine da sapere.
    'location.none': { severity: 'info' },
  };

  // Ordine di lettura: prima ciò che si perde, poi ciò che si sceglie, infine ciò
  // che informa e basta. Dentro lo stesso livello vince chi tocca più apparati.
  const SEV_RANK = { loss: 0, choice: 1, info: 2 };

  function _s(x) { return (x == null) ? '' : String(x); }
  function _n(x) { return Number.isFinite(+x) ? +x : 0; }

  // Chiavi che hanno GIÀ una loro strada nella riga e non devono ricadere fra i
  // numeri di contesto. `n` soprattutto: nel pannello `{n}` è il numero di casi
  // RAGGRUPPATI (`row.count`), e il `n` del singolo avviso lo sovrascriverebbe —
  // «1 VLAN portano più di una rete» al posto del conteggio vero.
  const _STRUCTURAL = new Set([
    'code', 'n', 'deviceId', 'deviceName', 'model', 'role', 'kind', 'cableId', 'sample', 'mixed',
  ]);

  function buildDecisions(report, chosen) {
    report = report || {};
    chosen = chosen || {};
    const issues = Array.isArray(report.issues) ? report.issues.filter(Boolean) : [];
    const counts = report.counts || {};

    // Raggruppa per codice conservando i dati che servono a scrivere la riga.
    const byCode = new Map();
    for (const issue of issues) {
      const code = _s(issue.code);
      if (!code) continue;
      let g = byCode.get(code);
      if (!g) {
        g = { code, count: 0, devices: [], models: [], roles: [], kinds: [], cables: [], sample: [], data: {}, _models: new Set(), _roles: new Set(), _kinds: new Set(), _seen: new Set(), _sample: new Set() };
        byCode.set(code, g);
      }
      // Un avviso può valere per SÉ — uno per apparato, e `ports.overTemplate` ne
      // emette tredici, uno a testa — oppure DICHIARARE quanti casi rappresenta in
      // `n`, quando il mapper ne emette uno solo per tutta la lettura (i tre avvisi
      // sull'IPAM: reti senza VLAN, VLAN con più reti, IP non agganciati).
      // ⚠️ Contare le occorrenze in entrambi i casi faceva dire «Un indirizzo IP
      // resta fuori» quando erano 180, e «Una VLAN porta più di una rete» sotto un
      // elenco che ne mostrava tre: il singolare/plurale sceglie su questo numero.
      g.count += (typeof issue.n === 'number' && Number.isFinite(issue.n) && issue.n > 0) ? issue.n : 1;
      if (issue.deviceId != null && !g._seen.has(issue.deviceId)) {
        g._seen.add(issue.deviceId);
        // Il NOME, non l'id NetBox: chi decide deve riconoscere l'apparato. Se il
        // nome manca il mapper ha già scelto un ripiego leggibile.
        g.devices.push({ id: issue.deviceId, name: _s(issue.deviceName) || ('#' + issue.deviceId) });
      }
      if (issue.cableId != null) g.cables.push(issue.cableId);
      // Valori distinti: la riga dice «modelli: A, B», non li ripete N volte.
      const model = _s(issue.model);
      if (model && !g._models.has(model)) { g._models.add(model); g.models.push(model); }
      const role = _s(issue.role);
      if (role && !g._roles.has(role)) { g._roles.add(role); g.roles.push(role); }
      // Numeri di contesto (porte NetBox vs template, tetti PDU…): si tiene il primo
      // caso e si segnala se gli altri differiscono, così la riga non spaccia per
      // uniforme un gruppo che non lo è.
      const kind = _s(issue.kind);
      if (kind && !g._kinds.has(kind)) { g._kinds.add(kind); g.kinds.push(kind); }
      // ESEMPI. Il mapper li raccoglieva già (`prefix.noVlan` ne porta cinque) e la
      // forma della riga li dichiara qui sopra, ma nessuno li trasportava fin qui:
      // erano dato morto. «180 restano fuori» fa alzare un sopracciglio, «180
      // restano fuori, per esempio 10.0.5.7/24» si capisce in tre secondi.
      for (const s of (Array.isArray(issue.sample) ? issue.sample : [])) {
        const v = _s(s);
        if (v && !g._sample.has(v)) { g._sample.add(v); g.sample.push(v); }
      }
      // ⚠️ Qui c'era un ELENCO CHIUSO di chiavi ammesse, e un emettitore più nuovo
      // dell'elenco perdeva le sue: `prefix.multiPerVlan` manda `total`, il titolo lo
      // usa («…{total} in tutto»), e a schermo compariva la GRAFFA GREZZA. Nessun
      // test poteva vederlo — il motore era corretto, il testo era corretto, si
      // perdevano nel mezzo. Ora la regola è rovesciata: passa ogni chiave NUMERICA
      // che non sia già strutturale, così chi aggiunge un contatore non deve sapere
      // dell'esistenza di questa riga. Solo numeri: una stringa in un titolo sarebbe
      // contenuto, e il contenuto ha già le sue vie (`models`, `roles`, `kinds`).
      for (const k of Object.keys(issue)) {
        if (_STRUCTURAL.has(k)) continue;
        const v = issue[k];
        if (typeof v !== 'number' || !Number.isFinite(v)) continue;
        if (g.data[k] === undefined) g.data[k] = _n(v);
        else if (g.data[k] !== _n(v)) g.data.mixed = true;
      }
    }

    const decisions = [];
    const info = [];
    const costs = [];
    for (const g of byCode.values()) {
      const spec = CATALOG[g.code] || { severity: 'info' };
      delete g._models; delete g._roles; delete g._kinds; delete g._seen; delete g._sample;
      const row = {
        code: g.code,
        severity: spec.severity,
        count: g.count,
        devices: g.devices,
        models: g.models,
        roles: g.roles,
        kinds: g.kinds,
        cables: g.cables,
        sample: g.sample,
        data: g.data,
      };
      if (spec.options && spec.options.length > 1) {
        const pick = spec.options.indexOf(_s(chosen[g.code])) >= 0 ? _s(chosen[g.code]) : spec.def;
        row.options = spec.options.map(id => ({ id, isDefault: id === spec.def }));
        row.chosen = pick;
        decisions.push(row);
      } else {
        info.push(row);
      }
      costs.push({ code: g.code, severity: spec.severity, n: g.count, chosen: row.chosen || null });
    }

    const bySeverity = (a, b) => (SEV_RANK[a.severity] - SEV_RANK[b.severity]) || (b.count - a.count) || a.code.localeCompare(b.code);
    decisions.sort(bySeverity);
    info.sort(bySeverity);
    costs.sort(bySeverity);

    return {
      outcome: {
        devices: _n(counts.devices),
        cables: _n(counts.directLinks) + _n(counts.passThroughLinks),
        vlans: _n(counts.vlans),
        racks: _n(counts.racks),
        // Gli stack si contano nel preventivo perché sono l'unica entità che l'import
        // RICOSTRUISCE invece di copiare: 8 apparati sciolti o 4 stack di 2 sono due
        // documenti diversi, e chi importa deve vederlo prima di premere Importa.
        stacks: _n(counts.stacks),
        // Le VM stanno nel preventivo per lo stesso motivo degli stack: sono
        // un'entita' che il documento acquista tutta insieme, e chi importa
        // deve vedere PRIMA se sono zero — e' successo, e sembrava un difetto
        // del pannello invece che un archivio mai interrogato.
        vms: _n(counts.vms),
        costs,
      },
      decisions,
      info,
      // L'elenco può arrivare cappato dalla route: dirlo è meglio che mostrare un
      // conteggio che non torna con quello che si vede.
      truncated: Number.isFinite(+report.issuesTotal) && +report.issuesTotal > issues.length,
    };
  }

  // Le sole scelte che il motore sa applicare. Serve al client per non spedire
  // chiavi inventate e alla route per non fidarsi del payload.
  function sanitizeDecisions(chosen) {
    const out = {};
    for (const code of Object.keys(chosen || {})) {
      const spec = CATALOG[code];
      if (!spec || !spec.options) continue;
      const value = _s(chosen[code]);
      if (spec.options.indexOf(value) >= 0 && value !== spec.def) out[code] = value;
    }
    return out;
  }

  return { buildDecisions, sanitizeDecisions, DECISION_CATALOG: CATALOG };
});

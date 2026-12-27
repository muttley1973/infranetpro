// ============================================================
// CLASSIFICA DEI CAMPI — che cos'è, ciascun campo del progetto
// (UMD-lite, Node + browser · zero-dip · lingua-indipendente · puro)
// ============================================================
// Cambio 3A del piano `_local/notes/PIANO_debito-strutturale-e-typescript.md`.
// **ZERO COMPORTAMENTO**: questo file non tocca niente, dice soltanto la verità
// su ogni campo. Chi la usa per costruire l'export è 3B, in un passo separato e
// rivedibile — perché cambiare cosa esce da un export è una cosa che si guarda
// prima di farla, non dopo.
//
// ── Il problema che questa classifica esiste per chiudere ─────────────────
// Oggi `sanitizePortableState` è una **blocklist**: elenca i campi da togliere.
// Vuol dire che un campo MISURATO nuovo esce nell'export finché qualcuno non si
// ricorda di aggiungerlo alla lista — ed è già successo. In un attrezzo il cui
// unico superpotere è il dato fidato, «esce anche quello che non doveva» non è
// un dettaglio: è la differenza fra un documento e una fotografia della TUA rete
// spedita a qualcun altro.
//
// ── Le cinque classi, e cosa comportano per l'export ──────────────────────
//   `document` — l'ha scritto (o importato) una persona. **ESCE.**
//   `measure`  — l'ha letto un apparato. **NON esce**: chi apre il file altrove
//                non deve ereditare le misure di un impianto che non ha davanti.
//   `derived`  — calcolato da altro. **NON esce**: si ricalcola al primo render,
//                e portarlo dentro vorrebbe dire farlo invecchiare.
//   `private`  — interno e personale (nomi utente). **NON esce**, per riservatezza.
//   `secret`   — credenziale. **Esce SVUOTATO**, non tolto: la forma resta, il
//                valore no, così chi riapre vede che il campo esiste e va rimesso.
//
// ── Un contenitore `secret` non è un contenitore TUTTO segreto ────────────
// `node.integration` porta la credenziale SNMP, ma anche l'host, il driver e le
// misure dell'ultimo poll. Dire «secret» sul contenitore serve a dire «qui dentro
// c'è da svuotare qualcosa»; CHE COSA lo dice lo scope `integration`, in fondo a
// questo file. Prima non lo diceva nessuno: i due consumatori enumeravano tre nomi
// per conto loro, e un quarto campo segreto sarebbe uscito in chiaro lasciando le
// prove verdi, perché anche le prove enumeravano quei tre.
//
// ── LA REGOLA che scioglie i campi a doppia natura ────────────────────────
// Molti campi storici possono venire da una MANO o da una MISURA: `serialNumber`,
// `mac`, `model`, `ip`. Non hanno l'envelope di provenienza (`lib/provenance.ts`
// esiste appunto perché i campi NUOVI non nascano così). Per loro vale:
//
//     **se una persona può scriverlo nella UI, è `document`.**
//
// È la direzione SICURA: sbagliare verso `document` fa uscire un dato in più
// dall'export che l'utente stesso ha generato; sbagliare verso `measure`
// CANCELLA il lavoro di qualcuno. I due errori non si equivalgono, e questa
// classifica non finge che si equivalgano.
// Per lo stesso motivo esistono i campi-ombra dedicati (`modelMatch`,
// `portsMeasured`, `osTypeMeasured`): la misura si tiene ACCANTO al dichiarato,
// mai sopra — ed è quella l'unica che si può classificare `measure` a cuor leggero.
//
// ── Un campo che NON è in questa tabella ──────────────────────────────────
// `classifyField` risponde `null`, e chi consuma **lo tiene**. Non si butta via
// il campo di qualcuno perché io non l'ho previsto. Il buco non resta però in
// silenzio: `test/project-schema.test.js` diventa ROSSO se un campo visto nel
// corpus non è classificato. Il cancello sta in CI, dove costa poco; il default
// a runtime sta dalla parte di chi ha dei dati, dove sbagliare costa caro.
//
// ── Perché questo file è `.js` e non `.ts` ────────────────────────────────
// Era nato `.ts` come `lib/provenance.ts` e `lib/inter-site.ts`. Non regge:
// chi lo consuma è `lib/project-format.js`, che il browser carica con un
// `<script src>` — e un `.ts` al browser può arrivare SOLO dal bundle `src/`.
// L'export portatile si costruisce lato client (unico chiamante: `export.js`),
// quindi con un `.ts` la classifica sarebbe stata `undefined` proprio lì, e
// l'export sarebbe tornato a far uscire tutto **senza dirlo**.
// La regola che se ne ricava: **il linguaggio di un modulo lo decide chi deve
// consumarlo**, non il gusto di chi lo scrive. Un `.ts` va bene per un modulo
// nuovo che serve codice nuovo (che passa dal bundle); non per uno che deve
// stare accanto a uno script classico. I tipi qui vivono come `@typedef` JSDoc
// e `tsc` li controlla lo stesso — questo file è nel `tsconfig`.

/** Cosa è un campo, e quindi cosa gli succede all'export.
 *  @typedef {'document'|'measure'|'derived'|'private'|'secret'} FieldClass */

/** Dove vive il campo. Ogni scope ha il suo vocabolario.
 *  @typedef {'state'|'node'|'spec'|'port'|'link'|'integration'} FieldScope */

(function () {
  'use strict';

  // ── state: il progetto ───────────────────────────────────────────────────
  /** @type {Record<string, FieldClass>} */
  const STATE = {
    // il disegno e le sue impostazioni
    autoPoll: 'document', bgImage: 'document', bgImageAsset: 'document',
    bgImageHash: 'document', bgImageLocked: 'document', bgImageOpacity: 'document',
    bgImageScale: 'document', currentRack: 'document', floorView: 'document',
    gridHidden: 'document', rackView: 'document', uiColors: 'document',
    // il formato delle descrizioni di porta («presa | testo»): lo DICHIARA il progetto, mai l'app
    portDescSeparator: 'document',
    // il modello dichiarato
    ipam: 'document', lagGroups: 'document', lagModes: 'document',
    links: 'document', nodes: 'document', ports: 'document', racks: 'document',
    // i cavi di alimentazione (lib/power-cable.js): tipo, lunghezza, colore, nota e la coppia presa-ingresso che la persona ha registrato
    powerCables: 'document',
    nativeVlan: 'document', guestVlans: 'document', mgmtVlans: 'document',
    voiceVlans: 'document', vlanColors: 'document', vlanNames: 'document',
    schemaVersion: 'document', source: 'document',
    // l'ultimo numero di id dato per prefisso (lib/node-ids.js): viaggia col documento, perche' chi lo perde ridà gli id di
    // apparati cancellati, e la Time Machine accoppierebbe due apparati diversi
    idSeq: 'document',
    // decisioni prese dall'utente: sono atti, e valgono quanto un disegno
    driftIgnores: 'document', rejectedAutoLinks: 'document',
    // le soglie di salute che l'UTENTE ha scritto (sensori): una dichiarazione, mai un default dell'app (lib/health-store.js)
    healthThresholds: 'document',
    // le chiavi che il progetto DICHIARA per posizione e contatto dell'apparato (lib/declarations.js): una convenzione scritta dalla persona
    declarations: 'document',
    // misure: la fotografia di UNA rete in UN momento
    discoveryHistory: 'measure', lastSnmpSyncAt: 'measure',
    lastSnmpSyncResult: 'measure', lastVerify: 'measure',
    lastAutoLinkResult: 'measure',
    // ⚠️ DA CONFERMARE (§ in fondo): oggi ESCE, e contiene i lease letti da un
    // server DHCP — cioè chi c'era su quella rete, con nome e MAC.
    dhcpSources: 'measure',
    // I fornitori del progetto (nome, telefono, orari): li scrive una persona, e ci passa un telefono, non una credenziale.
    suppliers: 'document',
    // calcolato: si rifà al primo render
    topoCache: 'derived',
    // il giornale delle modifiche porta i NOMI UTENTE di chi ha lavorato
    auditLog: 'private',
  };

  // ── node: un apparato ────────────────────────────────────────────────────
  /** @type {Record<string, FieldClass>} */
  const NODE = {
    // identità e disegno — tutto scrivibile a mano
    id: 'document', name: 'document', type: 'document', notes: 'document',
    // il testo libero che la persona vuole sull'apparato, dopo il «|» del campo posizione (lib/declaration-writeback.js): lo scrive una mano
    locationNote: 'document',
    brand: 'document', model: 'document', hostname: 'document',
    // `firmwareVer` era una MISURA (dal censimento del 28/08), ma il pannello ha un campo «Firmware / OS» che
    // una persona scrive e che il Sync riempie quando e' vuoto: e' un campo a doppia natura come marca e
    // modello, e la regola dello schema dice che cio' che una persona puo' scrivere e' documento. Come misura
    // l'export portabile BUTTAVA la versione digitata a mano, tenendo marca/modello/matricola. L'ha trovato il
    // test del registro (test/field-provenance.test.js) — la chiave era anche DOPPIA nella mappa, e vinceva
    // l'ultima. Sbagliare verso documento fa uscire un dato in piu', mai ne cancella uno.
    firmwareVer: 'document',
    serialNumber: 'document', mac: 'document', ip: 'document', ip6: 'document',
    // Le due date di ciclo di vita dell'apparato (garanzia, fine supporto): le scrive una persona, nessuna misura le tocca.
    warrantyUntil: 'document', eolDate: 'document',
    vlan: 'document', voiceVlan: 'document', platform: 'document',
    // I tre campi del pannello «Gestione»: li scrive una persona (il protocollo si
    // scegle da un menu, l'URL e la VLAN si digitano) ⇒ documento, escono nell'export.
    // ⚠️ Mancavano tutti e tre, e il cancello sui progetti VERI era rosso: in CI passa
    // a vuoto perche' `projects/` non e' in git, quindi nessuno lo vedeva.
    // 🔲 `mgmtUrl` merita una decisione a parte: e' un URL scritto a mano, e
    // `https://utente:password@host` e' un formato legittimo ⇒ una credenziale in un
    // campo trattato come documento. Lo schema qui la classifica per quello che il
    // campo E' oggi; rifiutare le credenziali come fa `backup.ref` e' un controllo da
    // aggiungere nel pannello, non una classe diversa. (Lo schema di `mgmtUrl` gia'
    // rifiuta gli schemi pericolosi tipo `javascript:` — vedi app-management.js:88.)
    mgmtProto: 'document', mgmtUrl: 'document', mgmtVlan: 'document',
    status: 'document', spec: 'document', ports: 'document', radios: 'document',
    vms: 'document', frontPanel: 'document', powerOutlets: 'document', powerInlets: 'document', rearItems: 'document', chassis: 'document', powerGroups: 'document',
    // i «manual» sono la memoria del paletto ①: dicono che l'ha deciso una persona
    nameManual: 'document', hostnameManual: 'document', ipManual: 'document',
    typeManual: 'document', portsManual: 'document',
    // il lucchetto dell'IPv6 proprio (app-properties `_lockBtn('ip6',…)`): c'era il suo gemello `ip6Real`
    // nella lettura ma non lui, e lo ha trovato il test del registro (lib/field-provenance.js)
    ip6Manual: 'document',
    // «Connessione» (cablata/wireless/entrambe): tendina del pannello di stampanti e simili. Trovata dal guard
    // sui progetti veri (progetto 24, 16/10): una scelta fatta a mano, quindi documento.
    connection: 'document',
    // `brandManual` (la lettura SNMP non riscrive una marca scelta: app-snmp.js `canFillBrand`) e
    // `statusManual` (il lucchetto accanto allo stato): stessa famiglia, e li ha trovati il guard sui
    // progetti veri quando qualcuno ha scelto marca e stato a mano su uno switch.
    brandManual: 'document', statusManual: 'document',
    // Formato (smartphone/tablet) e proprieta' (aziendale/BYOD) di un telefono o tablet: due select del pannello
    // del dispositivo, le sceglie una persona, quindi documento. Trovati dal guard sui progetti veri (27/11),
    // quando un progetto li ha compilati. Non sono in `spec`: il pannello li scrive sul nodo.
    formFactor: 'document', ownership: 'document',
    // i lucchetti di modello/matricola/firmware (lib/identity-reconcile.js `IDENTITY_LOCKS`): si chiudono quando
    // una persona scrive il campo, e dicono alla Verifica di non contestarlo. Li scrive una persona: documento.
    modelManual: 'document', serialNumberManual: 'document', firmwareVerManual: 'document',
    // Il sistema operativo scelto dal menu (server e TV hanno il loro campo) e il suo lucchetto.
    srvOs: 'document', tvOs: 'document', osManual: 'document',
    // «Chi chiamare»: il fornitore scelto per l'apparato (un id dell'elenco `suppliers`) e il suo numero di contratto. Li scrive una persona.
    supplierId: 'document', contractRef: 'document',
    // posizione e aspetto
    x: 'document', y: 'document', w: 'document', h: 'document',
    color: 'document', opacity: 'document', fontSize: 'document',
    placement: 'document', rackId: 'document', rackU: 'document', sizeU: 'document', shelfId: 'document',
    positionSource: 'document', isStructural: 'document', passThrough: 'document',
    tags: 'document',   // i tag dati a mano (solo id; nomi e colori stanno nel catalogo dell'organizzazione)
    ifaceRoles: 'document',   // cosa la persona ha deciso di un'interfaccia «di servizio»: porta / ignora (per nome)
    // PDU / alta affidabilità / stack — dichiarazioni
    pduEthernetPorts: 'document', pduMgmtMode: 'document',
    pduOutletCount: 'document', pduPowerPorts: 'document',
    haPeer: 'document', haRole: 'document',
    // riferimenti d'origine (lib/source-ref.js): identità verso un DCIM, e
    // `test/source-ref-survival.test.js` pretende che sopravvivano
    srcLoc: 'document', srcDevice: 'document', srcRack: 'document',
    source: 'document', catalogMatch: 'document', portId: 'document',
    // dove vive il backup — mai il backup, e `ref` viene ripulito dalle credenziali
    backup: 'document',
    // ── misure ──
    proof: 'measure',                 // presenza: la fotografia di un istante
    snmpStatus: 'measure', snmpLastOk: 'measure',
    // Il messaggio dell'ultima lettura fallita: lo scrive `applyPollResult` accanto a
    // `snmpStatus` e sparisce al primo successo. Era l'UNICO dei tre senza classe — lo ha
    // trovato il guard sui progetti veri, su un lab con apparati spenti salvato così — e un
    // campo non classificato SI TIENE: usciva nell'export portabile accanto a uno
    // `snmpStatus` che veniva tolto, con un testo che puo' citare indirizzi della tua rete.
    snmpError: 'measure',
    // Sei misure che l'SNMP scrive sul nodo e che NESSUNA classe copriva (16/10, trovate dal guardiano che
    // legge i percorsi di lettura in test/field-provenance.test.js): senza classe uscivano nell'export
    // portabile accanto al documento. `ip6Real` e' l'ombra di `ip6` (l'IPv6 che l'apparato dice davvero,
    // `ip6Manual` lo tiene fermo), `powerLive*` la lettura viva di un UPS/PDU, `portReconcileConflicts` e
    // `stackDetectionHint` cio' che la lettura ha trovato di diverso dal documento.
    ip6Real: 'measure', powerLive: 'measure', powerLiveAt: 'measure', powerUnreadable: 'measure',
    portReconcileConflicts: 'measure', stackDetectionHint: 'measure',
    // DA DOVE viene il valore di marca/modello/matricola/firmware (lib/identity-reconcile.js): lo scrive il Sync
    // quando COPIA la lettura in un campo vuoto, lo cancella chi ci scrive sopra. Il valore resta `document`;
    // la traccia e' una misura perche' rimanda a una lettura (`integration.inventory`) che nell'export
    // portabile non c'e' piu': li' il campo diventa una dichiarazione del progetto, e si legge come tale.
    copiedFromRead: 'measure',
    // gli indirizzi delle porte dell'apparato e, se una lettura ne ha portati di TUTTI diversi, quella (lib/identity-reconcile.js)
    ifMacs: 'measure', otherMacs: 'measure',
    // le VLAN di cui uno switch non ha dato la tabella MAC (sul nodo), e il cavo che finisce in una di quelle
    fdbVlansUnread: 'measure', unreadVlan: 'measure',
    firstSeen: 'measure', lastSeen: 'measure',
    currentIp: 'measure', previousIps: 'measure', ipHistory: 'measure',
    // gli altri indirizzi dell'apparato e il suo motore SNMP: letti dalla scansione, servono a riconoscerlo
    ownIps: 'measure', snmpEngine: 'measure',
    // gli indirizzi che la persona ha detto essere dello stesso apparato («Sono lo stesso apparato»)
    ownIpsDeclared: 'document',
    discoveryConflicts: 'measure', possibleReplacement: 'measure',
    identitySource: 'measure', identityConfidence: 'measure', identityServices: 'measure',
    vendorHint: 'measure',
    netbiosName: 'measure', netbiosGroup: 'measure', smbShares: 'measure',
    // i campi-ombra: la misura ACCANTO al dichiarato, mai sopra (paletto ①)
    modelMatch: 'measure', portsMeasured: 'measure', osTypeMeasured: 'measure',
    portsReal: 'measure',
    serviceInterfaces: 'measure',   // le interfacce che l'apparato elenca ma il lettore non numera come porte (lettura, accanto al documento)
    // dedotto dal modello, non affermato da nessuno
    inferred: 'derived',
    // ── credenziali ──
    integration: 'secret', snmp: 'secret',
  };

  // ── node.spec: i campi d'apparato (vedi [[spec-fields-custom-value]]) ─────
  // Sono TUTTI dichiarazioni: `spec` è dove finisce ciò che scrive una persona
  // nel pannello. Elencati lo stesso, perché la guardia possa contarli.
  /** @type {Record<string, FieldClass>} */
  const SPEC = {
    pduOutletCount: 'document', stackId: 'document', stackMemberId: 'document',
    stackRole: 'document', swMgmt: 'document', swPoeBudgetW: 'document',
    // livello e ruolo dello switch (L2/L3/multilayer; core/distribution/access/ToR…): due tendine
    // del pannello, sorelle di `swMgmt`. Trovati dal guard sui progetti veri, come i `*Manual` sopra.
    swLayer: 'document', swRole: 'document',
    // tipo di WAN (fibra/xDSL/coassiale…) e protocolli di routing di un router: due scelte del pannello,
    // sorelle dei campi switch qui sopra. Trovati dal guard sui progetti veri (progetto 24, 16/10).
    rtWanType: 'document', rtRoutingProtos: 'document',
    voiceVlan: 'document',
    // La coppia / il cluster HA dichiarati dal pannello (src/app-stack-ha.js): il pannello li scrive in `spec`, e la
    // tabella li aveva solo sul nodo. Trovati dal guard sui progetti veri (17/12), al primo progetto con una coppia.
    haPeer: 'document', haRole: 'document', haMode: 'document', haSync: 'document', haGroupId: 'document',
    // Sistema operativo di un PC/server, e i dati di capacita' di un hypervisor: piattaforma, RAM, storage.
    // Sono select e campi numerici del pannello: li sceglie e li digita una persona, quindi documento. Il
    // sistema operativo che LEGGE l'SNMP sta in un campo a parte (`osTypeMeasured`), apposta: la misura si
    // tiene accanto al dichiarato, mai sopra. `mgmtVlan` e' la VLAN di gestione dell'AP/hypervisor — la
    // stessa `mgmtVlan` che sul nodo e' gia' documento. Trovati dal guard sui progetti veri, su una
    // installazione con un hypervisor e dei PC compilati (17/10).
    hvPlatform: 'document', hvRamGb: 'document', hvStorageTb: 'document', mgmtVlan: 'document', osType: 'document',
    // L'utente assegnato a un PC o a un telefono: un campo di testo del pannello, lo scrive una persona.
    // Documento, come `osType` che gli sta accanto — e il comportamento non cambia: un campo senza classe
    // si teneva gia' nell'export (nessun dato di nessuno si butta), ora ha anche il suo nome. Trovato dal
    // guard sui progetti veri (27/11), quando un progetto lo ha riempito.
    assignedUser: 'document',
    // Tipo e protocollo di un dispositivo IoT: due scelte del pannello, le fa una persona. Documento, come
    // `osType`. Trovati dal guard sui progetti veri (27/11), quando un progetto li ha compilati.
    iotType: 'document', iotProto: 'document',
    // Fase e corrente di una PDU: due tendine del pannello. La prima l'ha trovata il guard sui progetti veri (17/12).
    pduPhase: 'document', pduCurrentA: 'document',
  };

  // ── port: una porta ──────────────────────────────────────────────────────
  /** @type {Record<string, FieldClass>} */
  const PORT = {
    // dichiarato a mano nel pannello o nella tabella porte
    desc: 'document', vlan: 'document', vlanOvr: 'document', mode: 'document',
    isTrunk: 'document', trunkVlans: 'document', status: 'document',
    mgmt: 'document', logical: 'document', parentPid: 'document',
    lagGroup: 'document', lagId: 'document', speed: 'document',
    ifName: 'document', mac: 'document', ip: 'document',
    // MTU dichiarato: lo scrive una persona o l'import DCIM (la lettura dal vivo non lo salva)
    mtu: 'document',
    // Il modulo che la persona dichiara dentro un alloggiamento SFP/QSFP o una porta combo (lib/port-transceiver.js): mai letto, mai scritto da un cavo.
    transceiver: 'document',
    // riferimenti d'origine DCIM — devono sopravvivere al salva-e-riapri
    srcIf: 'document', srcFront: 'document', srcRear: 'document',
    // ── misure ──
    alias: 'measure',              // ifAlias: lo scrive l'apparato
    adminDown: 'measure', operUp: 'measure', downStreak: 'measure',
    ownsIp: 'measure', bridges: 'measure', lagIfIndex: 'measure',
    snmpMedium: 'measure', snmpPoe: 'measure',
    // la PAROLA dell'agente quando la porta non e' ne' su ne' giu' (dormant, testing): una misura che
    // scade (lib/port-state.js). Non era classificata e usciva nell'export.
    operWait: 'measure',
    // lo spanning-tree tiene questa porta in blocco ('blocking' | 'broken'): c'e' link, il traffico non
    // passa. Una misura che scade con la prova che la reggeva (lib/port-state.js `forgetPortMeasure`).
    stpBlocked: 'measure',
    // in quali VLAN la porta e' bloccata, dove lo spanning-tree si legge per VLAN (Aruba CX in RPVST): un attributo di
    // `stpBlocked`, scritto e dimenticato con lui
    stpBlockedVlans: 'measure',
    // da dove viene il valore di desc/ip (lib/field-provenance.js): rimanda a una lettura che
    // nell'export portabile non c'e' piu', come su nodo
    copiedFromRead: 'measure',
    // il testo di `desc` che e' copia dell'apparato (lib/port-descriptions.js `copiedDescription`): serve a seguirlo
    // quando cambia; nell'export portabile la lettura non c'e', quindi nemmeno questo
    descCopied: 'measure',
    // il testo di descrizione di cui la PERSONA ha tolto il cavo (src/app-autolink.js `noteRemovedCable`): finche' e' quello,
    // non viene ridisegnato. E' una sua decisione, quindi viaggia col documento
    descDismissed: 'document',
    // Gli slot della PERSONA accanto ai campi misurati (la lettura scrive vlan/speed/status, la persona
    // questi): li scrive il pannello della porta, quindi documento. Mancavano `statusOvr` e `speedOvr`.
    // ⚠️ `duplex` e' `document` pur senza un campo del pannello che lo scriva: lo scrive solo l'ADOZIONE della Verifica, cioe' una
    // lettura che la persona ha ACCETTATO con un clic. Da quel momento e' una sua dichiarazione (come `speed` adottata), e viaggia col
    // file; la lettura non adottata sta in `duplexOvr` / nel poll e non esce. Deciso il 14/12/2026.
    statusOvr: 'document', speedOvr: 'document', duplexOvr: 'document', duplex: 'document',
    // ── derivati: si ricalcolano ──
    // i tre della VLAN sono già tolti oggi da `stripDerivedVlan`: qui la stessa
    // verità, scritta una volta sola invece che in due posti
    vlanProp: 'derived', trunkProp: 'derived', isTrunkProp: 'derived',
    sharedSegmentHint: 'derived', sharedSegmentMacCount: 'derived',
    sharedSegmentNodeId: 'derived', sharedSegmentRole: 'derived',
    sharedSegmentRoleSuggested: 'derived',
    // `overflow` = questa porta è finita oltre le posizioni del frontale, e lo
    // decide un CONTO dell'import (`slot > layout.dataPorts` in dcim-map): non
    // lo scrive nessuno e si ricalcola da sé al prossimo import. Derivato.
    overflow: 'derived',
  };

  // ── link: un cavo o un'associazione wireless ─────────────────────────────
  /** @type {Record<string, FieldClass>} */
  const LINK = {
    id: 'document', src: 'document', dst: 'document', mode: 'document',
    trunkVlans: 'document', wireless: 'document', bss: 'document',
    cableCategory: 'document', isPermanent: 'document',
    // Gli altri campi del pannello cavo, e l'alias storico `category` (che
    // `_normalizeLinkMetadata` piega su `cableCategory` ma lascia sul link): li
    // scrive una persona o un import → `document`. La guardia alias in
    // test/project-schema.test.js li tiene tutti classificati.
    cableType: 'document', category: 'document',
    installedAt: 'document', installedBy: 'document',
    lagMembers: 'document', lagLogicalKey: 'document', lagMemberPair: 'document',
    source: 'document', sourceCableId: 'document',
    // Etichetta, stato e mezzo del cavo: li scrive una persona nel pannello o l'import DCIM.
    label: 'document', cableStatus: 'document', medium: 'document',
    // ⚠️ `autoLinked`/`confidence`/`protocol` restano DOCUMENT di proposito:
    // sono ciò che rende un cavo dedotto DISTINGUIBILE da uno disegnato a mano.
    // Toglierli dall'export non nasconderebbe una misura — trasformerebbe ogni
    // deduzione in una dichiarazione, che è esattamente la bugia che questo
    // progetto combatte (→ proof-state: «un dedotto non è un provato»).
    autoLinked: 'document', confidence: 'document', protocol: 'document',
    resolution: 'document',
    // Colore e lunghezza del cavo: li scrive l'import DCIM leggendo NetBox, ma
    // sono anche due campi che una persona compila a mano nel pannello cavo —
    // e la regola per i campi a doppia origine è che vince `document`. Sbagliare
    // verso `document` lascia un campo in più in un export che l'utente ha fatto
    // lui; sbagliare verso `measure` gli CANCELLA un dato scritto a mano.
    // ⚠️ La lunghezza di un cavo ha DUE nomi, e finora solo uno aveva una classe.
    // `lengthM` è quello dei documenti e delle etichette (`lib/cable-labels.js`,
    // che lo preferisce e ripiega su `length`); `length` è quello che il pannello
    // cavo SCRIVE davvero (`data-lprop="length"`), quindi è quello che sta nei
    // progetti veri — ed è il nome che il guard sui progetti reali ha trovato
    // senza classe. Stesso fatto, stessa classe: la digita una persona.
    color: 'document', lengthM: 'document', length: 'document',
    // L'autenticazione PROPRIA di un collegamento radio (NetBox `auth_type`/`auth_cipher` del wireless link): stesso
    // vocabolario dell'SSID (`WIFI_SECURITY`, `WIFI_CIPHERS`), e li scrive anche una persona dal pannello → documento.
    wifiSecurity: 'document', wifiCipher: 'document',
    // ⚠️ `color` e `colorOvr` sono DUE COSE, non due nomi dello stesso fatto (la
    // lunghezza invece lo e'): `color` e' il colore del cavo come lo dichiara chi lo
    // conosce — l'import dal DCIM lo scrive dal cavo NetBox — e `colorOvr` e' il colore
    // che una persona sceglie per DIPINGERE la linea (`src/app-link-color.js`:
    // «manual-first: vince sempre»). Fino al 15/11 `_normalizeLinkMetadata` li copiava
    // l'uno nell'altro, e il colore di NetBox dipingeva la mappa come una scelta a mano.
    // Lo ha trovato il guard sui progetti veri, su un progetto nato da un import NetBox.
    // Tutti e due DOCUMENTO: il default dei campi senza classe e' `keep`, quindi l'export
    // non cambia — cambia che il guard torna a dire la verita'.
    colorOvr: 'document',
    // `miscabled` lo scrive la Verifica (`reconcileMiscabling`, src/app-autolink.js) quando il
    // vicino OSSERVATO su una porta non e' quello dichiarato dal cavo — `{observed, declared}` — e
    // lo TOGLIE da solo quando i due tornano a combaciare. Non lo digita nessuno ed e' calcolato
    // confrontando una lettura con il documento: derivato. Non esce nell'export (descrive cosa
    // ha visto QUESTO impianto, non il documento), e si ricalcola alla prossima Verifica. Lo ha
    // trovato la prova sui progetti reali, la prima volta che un progetto vero ha avuto un cavo
    // contraddetto (cioe' dopo una Verifica su una rete con un cavo spostato).
    miscabled: 'derived',
    // `portDown` lo accende la Verifica (`src/app-drift.js`) su un cavo DEDOTTO la cui porta d'accesso e' giu' da N Sync di fila (il «cavo fantasma»),
    // e lo toglie da solo appena la porta torna su. Non lo digita nessuno: e' una lettura confrontata col documento, quindi derivato — non esce
    // nell'export e si ricalcola alla prossima Verifica. Lo ha trovato la prova sui progetti reali (08/12), alla prima Verifica con un cavo fantasma.
    portDown: 'derived',
  };

  // ── integration: il sacchetto delle credenziali SNMP ─────────────────────
  // Lo STESSO contenitore, con gli STESSI nomi, vive in tre posti: `node.integration`,
  // `vm.integration` e il legacy `vm.snmp`. Non è una somiglianza da verificare: lo
  // dichiara `src/app-hypervisor.js` in testa a `updateVmIntegration` («STESSO
  // contenitore e STESSI nomi campo dei device»), ed è il motivo per cui qui c'è una
  // tabella sola invece di tre.
  //
  // ── Perché questo scope esiste ─────────────────────────────────────────
  // `node.integration` e `node.snmp` erano classificati `secret` PER INTERO, e i due
  // consumatori di quella classe svuotavano tre nomi scritti a mano, in due copie
  // (`lib/project-format.js` e `server/routes/projects.js`). Ma il contenitore non è
  // tutto un segreto: dentro ci stanno anche la configurazione che digita una persona
  // e le misure che scrive il poll. Dire «tutto segreto» e poi svuotarne tre è la
  // variante peggiore del bug-classe di questo progetto — un lato DERIVA, l'altro
  // ELENCA — e non si guasta rumorosamente: **un quarto campo segreto lascerebbe la
  // suite verde**, perché anche le prove enumeravano gli stessi tre nomi. Qui i nomi
  // si dichiarano una volta; i consumatori (e le prove) li CHIEDONO.
  //
  // ✅ **Di questo scope si consumano TUTTE le classi** (deciso il 14/12/2026): l'export portatile
  // (`sanitizePortableState`) lo applica a `node.integration`, `node.snmp`, `vm.integration` e `vm.snmp`.
  // Le credenziali escono vuote, le LETTURE del poll (inventario con seriali e MAC, sysName / contatto / luogo,
  // risorse dell'host, stampante, STP, cluster, VLAN lette…) non escono, la configurazione che digita una persona
  // resta. Prima restavano tutte nel file: lo schema prometteva «misura: NON esce» e il file portava i seriali e il
  // contatto dell'apparato.
  //
  // ⚠️ Il censimento di questa tabella è una MISURA, presa il 2026-08-31 su 17
  // progetti reali (191 sacchetti) — non una deduzione dal codice che ci scrive. La
  // differenza l'ha pagata subito: `lastError` sta in tre sacchetti veri e NESSUNA
  // riga del prodotto lo scrive o lo legge (lo lasciano i generatori di demo in
  // `_local/`). Dedotto dal codice, sarebbe rimasto senza classe.
  /** @type {Record<string, FieldClass>} */
  const INTEGRATION = {
    // ── i segreti ──
    // Quali siano non è un'opinione: il pannello Integrazione li marca
    // `type="password"` (`src/app-properties-node.js`), e sono esattamente questi
    // tre. `v3user` e `v3context` sono campi di testo normali — identificano, non
    // autenticano — e restano documento.
    community: 'secret', v3authPass: 'secret', v3privPass: 'secret',
    // ── la configurazione: la digita una persona, quindi è documento ──
    driver: 'document', host: 'document', port: 'document', timeout: 'document',
    v3user: 'document', v3authProto: 'document', v3privProto: 'document',
    v3secLevel: 'document', v3context: 'document',
    // gemello di `nameManual`/`ipManual`: dice che l'host l'ha deciso una persona,
    // e il Drift lo legge per non riscriverglielo sotto (src/app-drift.js).
    hostManual: 'document',
    // ── le misure: le scrive il poll SNMP (src/app-snmp.js) ──
    lags: 'measure', vlans: 'measure', vlanNames: 'measure',
    inventory: 'measure', system: 'measure', printer: 'measure',
    hostResources: 'measure', lastPoll: 'measure',
    // spanning-tree dell'albero predefinito (BRIDGE-MIB): radice, costo, porta radice, cambi
    // di topologia, porte bloccate. Lo scrive il poll SNMP; null = «non letto».
    stp: 'measure',
    // la VERSIONE dello spanning-tree (`{ mode, source }`: STP/RSTP/MSTP dallo standard, PVST+/Rapid-PVST+/MST dalla
    // MIB Cisco). La scrive il poll SNMP; null = «non letta». Puo' esserci anche quando `stp` e' null.
    stpMode: 'measure',
    // cluster HA letto dal dispositivo (membri, primario, sincronizzazione): lo scrive il poll di un apparato
    // il cui fornitore ha un lettore. Evidenza da cui proporre la coppia, non la dichiarazione (`spec.ha*`).
    cluster: 'measure',
    // letto da `lib/correlate.js` come uno dei MAC misurati del nodo; nel pannello
    // non c'è un campo che lo scriva.
    mac: 'measure',
    // residuo senza scrittore né lettore nel prodotto (vedi il censimento qui
    // sopra): resta classificato per ciò che PRETENDE di essere, un errore di poll.
    lastError: 'measure',
  };
  /** @type {Record<FieldScope, Record<string, FieldClass>>} */
  const BY_SCOPE = {
    state: STATE, node: NODE, spec: SPEC, port: PORT, link: LINK,
    integration: INTEGRATION,
  };

  /** Cosa succede a ciascuna classe quando si costruisce un export portatile. */
  /** @type {Record<FieldClass, 'keep'|'drop'|'blank'>} */
  const EXPORT_ACTION = {
    document: 'keep', measure: 'drop', derived: 'drop', private: 'drop', secret: 'blank',
  };

  /**
   * La classe di un campo, o `null` se non è classificato.
   * ⚠️ `null` NON vuol dire «misura»: vuol dire «non lo so», e chi consuma deve
   * tenere il campo. La guardia in `test/project-schema.test.js` fa in modo che
   * un `null` non sopravviva a una CI.
   */
  /** @param {FieldScope|string} scope @param {string} key @returns {FieldClass|null} */
  function classifyField(scope, key) {
    const table = BY_SCOPE[scope];
    if (!table) return null;
    const k = String(key == null ? '' : key);
    return Object.prototype.hasOwnProperty.call(table, k) ? table[k] : null;
  }

  /**
   * Che fare di un campo in un export: `keep` · `drop` · `blank`.
   * Un campo non classificato si TIENE (vedi l'intestazione).
   */
  /** @param {FieldScope|string} scope @param {string} key @returns {'keep'|'drop'|'blank'} */
  function exportActionFor(scope, key) {
    const cls = classifyField(scope, key);
    return cls ? EXPORT_ACTION[cls] : 'keep';
  }

  /** Tutti i campi di uno scope che appartengono a una classe. Ordinati. */
  /** @param {FieldScope|string} scope @param {FieldClass} cls @returns {string[]} */
  function fieldsOfClass(scope, cls) {
    const table = BY_SCOPE[scope];
    if (!table) return [];
    return Object.keys(table).filter(k => table[k] === cls).sort();
  }

  /** Gli scope noti, per chi vuole ciclare senza conoscerli a memoria. */
  /** @type {FieldScope[]} */
  const FIELD_SCOPES = ['state', 'node', 'spec', 'port', 'link', 'integration'];
  /** @type {FieldClass[]} */
  const FIELD_CLASSES = ['document', 'measure', 'derived', 'private', 'secret'];

  // ── ⚠️ DA CONFERMARE con l'utente prima del Cambio 3B ────────────────────
  // Questi sono classificati NON-document, quindi il giorno in cui 3B entra in
  // vigore **smetteranno di uscire dall'export**. Sono dedotti dal codice che li
  // scrive, non da una decisione presa: vanno guardati da chi conosce il
  // prodotto prima che il comportamento cambi. Elencati qui perché una cosa da
  // confermare, scritta in un commento, non la conferma nessuno.
  /** @type {{scope: FieldScope, key: string, why: string}[]} */
  const TO_CONFIRM = [
    { scope: 'state', key: 'dhcpSources', why: 'porta i lease letti da un server DHCP: chi c\'era su quella rete, con nome e MAC' },
    { scope: 'state', key: 'lastAutoLinkResult', why: 'esito dell\'ultima passata di auto-collegamento' },
    { scope: 'port', key: 'alias', why: 'ifAlias lo scrive l\'apparato, ma la UI lo mostra accanto a `desc`' },
    { scope: 'port', key: 'bridges', why: 'lo scrivono sia il driver SNMP sia il pannello porta' },
    { scope: 'node', key: 'inferred', why: 'lo scrive il Sync quando materializza un vicino annunciato (src/app-topology-rebuild.js) e la ricostruzione lo rilegge per sapere quali nodi ha creato lei: è una DEDUZIONE dell\'app, non una dichiarazione di chi documenta' },
    // `catalogMatch` NON è qui di proposito: lo scrive l'import DCIM (che è una
    // dichiarazione) ma anche il catalogo lato client, quindi è ambiguo — ed è
    // classificato `document`, cioè come si comporta già oggi. Niente cambia,
    // quindi non c'è niente da confermare: elencarlo avrebbe fatto rumore a vuoto.
  ];

  const api = {
    classifyField, exportActionFor, fieldsOfClass,
    FIELD_SCOPES, FIELD_CLASSES, EXPORT_ACTION, TO_CONFIRM,
    // le tabelle, per la guardia e per la doc
    FIELD_CLASS_BY_SCOPE: BY_SCOPE,
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})();

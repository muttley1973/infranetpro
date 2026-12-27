'use strict';
// ============================================================
// GUARDIA — nessun campo del progetto resta senza classe (lib/project-schema.js).
//
// La classifica serve a costruire l'export per COSTRUZIONE invece che a memoria
// (Cambio 3). Ma una classifica incompleta è peggio di nessuna: dà l'impressione
// di aver deciso, mentre metà dei campi cade nel default. Questo test è ciò che
// impedisce quel silenzio.
//
// ── Il censimento, e il suo limite (detto, non nascosto) ───────────────────
// `projects/` NON è in git: i progetti veri stanno solo sulla macchina di chi
// lavora. Il censimento qui sotto è stato preso il 28/08/2026 da **13 progetti
// reali** (lab multivendor, stress enterprise-500, governance, casa) e vale come
// FOTOGRAFIA: blinda ciò che si sapeva quel giorno, così una classe non può
// sparire in silenzio.
//
// ⚠️ Quello che NON può fare: accorgersi da solo di un campo NUOVO che nessuno
//    di quei 13 progetti conteneva. Per quello c'è il secondo test, che gira sui
//    progetti veri **se ci sono** (in locale sì, in CI no) — e quando ci sono,
//    trova esattamente i campi che il censimento non conosce.
//    Chi aggiunge un campo misurato deve classificarlo. Questa guardia rende
//    quella dimenticanza rumorosa il prima possibile, non silenziosa per sempre.
// ============================================================
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../lib/project-schema.js');

const { classifyField, exportActionFor, fieldsOfClass,
  FIELD_SCOPES, FIELD_CLASSES, EXPORT_ACTION, TO_CONFIRM, FIELD_CLASS_BY_SCOPE } = S;

// Censimento 2026-08-28 · 13 progetti reali. Vedi l'intestazione.
const CENSUS = {
  state: `auditLog autoPoll bgImage bgImageAsset bgImageHash bgImageLocked bgImageOpacity
    bgImageScale currentRack dhcpSources discoveryHistory driftIgnores floorView gridHidden
    guestVlans ipam lagGroups lagModes lastAutoLinkResult lastSnmpSyncAt lastSnmpSyncResult
    lastVerify links mgmtVlans nativeVlan nodes ports rackView racks rejectedAutoLinks
    schemaVersion source topoCache uiColors vlanColors vlanNames voiceVlans`,
  node: `brand catalogMatch color currentIp discoveryConflicts firmwareVer firstSeen fontSize
    frontPanel h haPeer haRole hostname hostnameManual id identityConfidence identitySource
    inferred integration ip ip6 ipHistory ipManual isStructural lastSeen mac model name
    nameManual netbiosGroup netbiosName notes opacity passThrough pduEthernetPorts pduMgmtMode
    pduOutletCount pduPowerPorts placement platform portId ports positionSource
    possibleReplacement powerOutlets previousIps rackId rackU radios serialNumber sizeU
    smbShares snmpLastOk snmpStatus source spec srcLoc status type typeManual vendorHint vlan
    vms voiceVlan w x y`,
  spec: `pduOutletCount stackId stackMemberId stackRole swMgmt swPoeBudgetW voiceVlan`,
  port: `adminDown alias bridges desc downStreak ifName ip isTrunk isTrunkProp lagGroup lagId
    lagIfIndex logical mac mgmt mode operUp ownsIp parentPid sharedSegmentHint
    sharedSegmentMacCount sharedSegmentNodeId sharedSegmentRole sharedSegmentRoleSuggested
    snmpMedium snmpPoe speed srcFront srcIf srcRear status trunkProp trunkVlans vlan vlanOvr
    vlanProp`,
  link: `autoLinked bss cableCategory confidence dst id isPermanent lagLogicalKey lagMemberPair
    lagMembers mode protocol resolution source sourceCableId src trunkVlans wireless`,
  // Censimento 2026-08-31 · 17 progetti reali, 191 sacchetti `node.integration`
  // (nel campione nessun `vm.integration` ne' `vm.snmp`: le VM di questa
  // installazione non hanno un'integrazione propria). Vale come le altre righe —
  // una MISURA, non una deduzione dal codice che ci scrive dentro. La differenza
  // l'ha pagata subito: `lastError` sta in tre sacchetti veri e nel prodotto non lo
  // scrive ne' lo legge nessuno (lo lasciano i generatori di demo in `_local/`).
  // Dedotto dal codice, sarebbe rimasto senza classe.
  integration: `community driver host hostResources inventory lags lastError lastPoll port
    printer system vlanNames vlans`,
};
const keysOf = (scope) => CENSUS[scope].trim().split(/\s+/);

// ── Il cricchetto ──────────────────────────────────────────────────────────
for (const scope of Object.keys(CENSUS)) {
  test(`CRICCHETTO — ogni campo «${scope}» visto nei progetti veri ha una classe`, () => {
    const orfani = keysOf(scope).filter(k => classifyField(scope, k) === null);
    assert.deepStrictEqual(orfani, [],
      `campi «${scope}» senza classe in lib/project-schema.js:\n  ${orfani.join('\n  ')}\n`
      + 'Ognuno va deciso: document (esce) · measure/derived/private (non esce) · secret (esce svuotato).');
  });
}

test('CRICCHETTO — la classifica non elenca campi mai visti in nessun progetto', () => {
  // Non è un errore (esistono campi che compaiono solo dopo uno scan: `proof`,
  // `modelMatch`, `portsMeasured`…), ma vederli elencati tiene onesta la lista.
  // Gli ultimi tre li scrive SOLO un import DCIM, e il censimento è stato fatto
  // su progetti nati prima che l'import esistesse: `color` e `lengthM` arrivano
  // dal cavo NetBox, `overflow` da un apparato le cui interfacce sfondano le
  // posizioni del frontale. Visti su un import da NetBox vero (4.6.7), quindi
  // non sono campi finti — sono campi che il campione non poteva contenere.
  // ⚠️ `length` è un caso a sé, e l'ha trovato l'ALTRO guard — quello sui
  // progetti veri di questa installazione, non il censimento congelato qui
  // sopra. La lunghezza di un cavo ha due nomi: `lengthM` (documenti ed
  // etichette) e `length`, che è quello che il pannello cavo SCRIVE davvero.
  // Nessuno dei tredici progetti del campione aveva una lunghezza compilata,
  // quindi il censimento non poteva vederlo: non è un campo finto, è un campo
  // che il campione non conteneva. Si aggiunge qui invece che al censimento,
  // che è una misura e non si riscrive.
  // La coppia / cluster HA in `spec` (pannello HA): nessun progetto del campione ne aveva una dichiarata.
  // `ifMacs`/`otherMacs` (gli indirizzi delle porte di un apparato) e `fdbVlansUnread`/`unreadVlan` (VLAN di cui uno switch non ha
  // dato la tabella MAC, 17/12): li scrive solo una lettura fatta da quella versione in poi.
  // `tags` (i tag dati a mano dalla scheda) e' nato dopo il censimento. Cosi' `suppliers`, `supplierId`, `contractRef` («Chi chiamare»).
  const attesi = new Set(['suppliers', 'supplierId', 'contractRef', 'tags', 'srvOs', 'tvOs', 'osManual', 'haPeer', 'haRole', 'haMode', 'haSync', 'haGroupId',
    'ifMacs', 'otherMacs', 'fdbVlansUnread', 'unreadVlan',
    'proof', 'modelMatch', 'portsMeasured', 'osTypeMeasured', 'portsReal',
    // Le soglie di salute che l'UTENTE scrive nel progetto (sensori, 25/11): una dichiarazione che compare solo dopo che qualcuno
    // l'ha scritta, quindi nessun progetto del campione puo' averla. `document`, perche' la scrive una persona (lib/health-store.js).
    'healthThresholds',
    // Garanzia e fine supporto di un apparato (pannello Inventario): date che scrive una persona, e che nessun progetto del campione aveva compilate.
    'warrantyUntil', 'eolDate',
    'portsManual', 'backup', 'snmp', 'srcDevice', 'srcRack',
    'color', 'colorOvr', 'lengthM', 'length', 'overflow',
    // Il duplex: lo slot della persona (`duplexOvr`, il pannello porta e l'import DCIM) e il campo base che scrive solo l'adozione
    // della Verifica. Nuovi (21/11): nessun progetto del campione li ha compilati — campi veri, non finti.
    'duplexOvr', 'duplex',
    // Gli altri campi del pannello cavo (`cableType`, `installedAt`, `installedBy`) e l'alias
    // storico `category`: classificati `document` il 16/11 perché la GUARDIA ALIAS ha mostrato
    // che la normalizzazione li lascia sul link. Nessuno dei progetti del campione aveva un cavo
    // con questi campi compilati, quindi il censimento non poteva vederli — campi veri, non finti.
    'cableType', 'category', 'installedAt', 'installedBy',
    // Etichetta, stato e mezzo del cavo: li scrivono il pannello e l'import DCIM, ma nessun progetto del campione li aveva.
    'label', 'cableStatus', 'medium',
    // Il blocco SNMPv3 e il `timeout`: li scrive il pannello Integrazione
    // (`data-ikey`), ma nessuno dei 17 progetti del campione usa la v3. Campi che
    // il campione non poteva contenere, non campi finti. `hostManual` lo scrive il
    // Drift quando l'host lo decide una persona; `integration.mac` lo legge
    // `lib/correlate.js` e nel pannello non c'e' un campo che lo scriva.
    'timeout', 'v3user', 'v3authProto', 'v3authPass', 'v3privProto', 'v3privPass',
    'v3secLevel', 'v3context', 'hostManual', 'mac',
    // I tre del pannello «Gestione» (25/09): stessa storia di `length` qui sopra —
    // li ha trovati l'ALTRO guard, quello sui progetti veri di questa installazione,
    // e il censimento del 28/08 non poteva contenerli perche' nessuno dei tredici
    // progetti del campione aveva compilato un accesso di gestione. Campi veri che
    // il campione non conteneva, non campi finti.
    'mgmtProto', 'mgmtUrl', 'mgmtVlan',
    // L'utente assegnato a un PC o a un telefono (27/11): un campo di testo del pannello che esiste solo dopo che
    // una persona lo compila. Lo ha trovato il guard sui progetti veri di questa installazione; nel campione del
    // censimento nessun nodo lo aveva. `document`, come `osType` che gli sta accanto. Campo vero, non finto.
    'assignedUser',
    // Gli ingressi di alimentazione di un apparato (07/12): una lista che esiste solo dopo che qualcuno la scrive nella scheda
    // «Alimentazione». `document`, come `powerOutlets` che gli sta accanto sulle prese. Campo vero, non finto.
    'powerInlets',
    // Console, USB e ventole del retro di un apparato (08/12, lib/rear-items.js): una lista che esiste solo dopo che qualcuno la
    // scrive nella scheda «Retro». `document`, come `powerInlets` che le sta accanto. Campo vero, non finto.
    'rearItems',
    'identityServices',
    'shelfId',
    // Gli slot di un telaio modulare (lib/chassis.js): schede con porte, supervisor, lastre; lo dichiara la persona. `document`. Campo vero, non finto.
    'chassis',
    // I gruppi di prese di un UPS/PDU (lib/power-groups.js): una lista che esiste solo dopo che qualcuno li crea nel pannello.
    // Lo ha trovato il guard sui progetti veri (07/12): nessun progetto di CI ce l'ha. `document`. Campo vero, non finto.
    'powerGroups',
    // Tipo e protocollo di un dispositivo IoT (27/11): stessa storia, due scelte del pannello che esistono solo dopo
    // che qualcuno le fa. Trovati dal guard sui progetti veri. `document`. Campi veri, non finti.
    'iotType', 'iotProto',
    // Formato e proprieta' di un telefono/tablet (27/11): due select del pannello scritte sul NODE (non in `spec`),
    // che esistono solo dopo che qualcuno le sceglie. Trovati dal guard sui progetti veri. `document`.
    'formFactor', 'ownership',
    // L'MTU dichiarato di una porta (pannello porta e import DCIM): nuovo, nessun progetto del campione lo ha. `document`.
    'mtu',
    // Le interfacce «di servizio» (08/12, drivers/snmp.js): `serviceInterfaces` la scrive una LETTURA solo se l'apparato ne elenca (`measure`);
    // `ifaceRoles` e' la scelta della persona su una di esse (`document`). Campi veri, non finti.
    'serviceInterfaces', 'ifaceRoles',
    // Il modulo che la persona dichiara in un alloggiamento SFP/QSFP o in una porta combo (08/12): esiste solo dopo una scelta. `document`.
    'transceiver',
    // Il separatore delle descrizioni di porta (03/10): lo scrive il report «Descrizioni di porta»
    // SOLO quando la persona sceglie un carattere diverso da `|`, e con `|` il campo SPARISCE dal
    // progetto invece di portarsi dietro un valore uguale al predefinito. Quindi nessun progetto
    // del campione puo' averlo, e non perche' sia un campo finto: e' un campo che esiste solo
    // dopo una scelta. E' una DICHIARAZIONE del progetto, e come tale esce nell'export.
    'portDescSeparator',
    // Le chiavi dichiarate per posizione e contatto (15/12, lib/declarations.js): esistono solo dopo che la persona le scrive nel pannello
    // del progetto, quindi nessun progetto del campione puo' averle. `document`: una convenzione, esce nell'export.
    'declarations',
    // Il messaggio dell'ultima lettura SNMP fallita (15/10): compare solo in un progetto SALVATO
    // mentre un apparato non rispondeva, e il censimento del 28/08 non ne aveva nessuno cosi'.
    // Anche questo l'ha trovato l'ALTRO guard, quello sui progetti veri. Campo vero, non finto.
    'snmpError',
    // Quattro scelte a mano su uno switch (16/10): marca e stato (con il lucchetto), livello e ruolo.
    // Esistono SOLO dopo che una persona li sceglie — senza scelta il campo non c'e` —, quindi il
    // censimento del 28/08 non poteva contenerli, e li ha trovati il guard sui progetti veri.
    // Dichiarazioni, non misure: escono nell'export. Campi veri, non finti.
    'brandManual', 'statusManual', 'swLayer', 'swRole',
    // Da dove viene il valore di marca/modello/matricola/firmware (16/10): lo scrive il Sync quando copia la
    // lettura in un campo vuoto, quindi esiste solo su un progetto sincronizzato con uno switch che pubblica
    // l'ENTITY-MIB — il censimento del 28/08 non poteva contenerlo. Misura, non dichiarazione.
    'copiedFromRead',
    // Misure e lucchetto che il guardiano sui percorsi di lettura (test/field-provenance.test.js) ha trovato
    // scritti dall'SNMP senza classe (16/10). Esistono solo se l'apparato giusto e` stato letto — un UPS per
    // `powerLive*`, un IPv6 diverso dal dichiarato per `ip6Real`, uno stack per `stackDetectionHint` — o se una
    // persona ha chiuso il lucchetto dell'IPv6 (`ip6Manual`): il censimento del 28/08 non poteva contenerli.
    'ip6Real', 'ip6Manual', 'powerLive', 'powerLiveAt', 'powerUnreadable', 'portReconcileConflicts', 'stackDetectionHint',
    'operWait', 'statusOvr', 'speedOvr',
    // Tre scelte da menu fatte a mano (progetto 24, 16/10): il WAN e il routing di un router, la connessione di una
    // stampante. Esistono solo dopo la scelta, quindi il censimento del 28/08 non poteva contenerle.
    'connection', 'rtWanType', 'rtRoutingProtos',
    // I lucchetti di modello/matricola/firmware (16/10): si chiudono quando una persona scrive il campo, quindi
    // non esistono in nessun progetto salvato prima. Dichiarazioni, non misure: escono nell'export.
    'modelManual', 'serialNumberManual', 'firmwareVerManual',
    // Il testo libero scritto a mano per il campo posizione dell'apparato (15/12/2026): esiste solo dopo che una persona lo scrive.
    'locationNote',
    // Fase e corrente di una PDU (17/12): esistono solo dopo che una persona le sceglie nel pannello. Trovata la prima dal guard sui
    // progetti veri. `document`. Campi veri, non finti.
    'pduPhase', 'pduCurrentA',
    // Gli indirizzi di un apparato, il suo motore SNMP e la scelta «Sono lo stesso apparato» (17/12): nascono con la
    // prima scansione importata dopo questa versione, nessun progetto del campione puo' averli.
    'ownIps', 'snmpEngine', 'ownIpsDeclared',
    // Il cavo contraddetto (17/10): lo scrive la Verifica quando il vicino osservato su una porta non e` quello
    // dichiarato dal cavo, e lo toglie quando tornano a combaciare. Esiste solo in un progetto SALVATO dopo una
    // Verifica su una rete con un cavo spostato — il censimento del 28/08 non poteva contenerlo — e l'ha trovato il
    // guard sui progetti veri, su una rete vera. Derivato: si ricalcola, non esce nell'export.
    'miscabled',
    // Il cavo fantasma (08/12): lo accende la Verifica su un cavo DEDOTTO la cui porta d'accesso e' giu' da N Sync, e lo toglie quando la porta
    // torna su. Esiste solo in un progetto SALVATO dopo una Verifica con un cavo fantasma; l'ha trovato il guard sui progetti veri. Derivato.
    'portDown',
    // Capacita' dell'hypervisor, VLAN di gestione e sistema operativo dichiarato (17/10): select e campi del pannello
    // che esistono solo dopo che una persona li compila — il censimento del 28/08 non aveva nessun hypervisor compilato.
    // Dichiarazioni: escono nell'export. Il guard sui progetti veri li ha trovati sul PC di sviluppo.
    'hvPlatform', 'hvRamGb', 'hvStorageTb', 'osType',
    // Lo spanning-tree (10/11): `integration.stp` e `ports[].stpBlocked` li scrive SOLO il poll di uno switch
    // che pubblica una lettura STP valida (BRIDGE-MIB, albero predefinito); il censimento del 28/08 e' di
    // prima. Misure, non dichiarazioni: non escono nell'export.
    'stp', 'stpBlocked',
    // Il cluster HA letto dal dispositivo (15/11): `integration.cluster` lo scrive SOLO il poll di un apparato il
    // cui fornitore ha un lettore (oggi FortiGate); sui progetti di prima non c'e'. Misura: non esce nell'export.
    'cluster',
    // La VERSIONE dello spanning-tree (02/12): `integration.stpMode` la scrive SOLO il poll di uno switch che la pubblica
    // (RSTP-MIB `dot1dStpVersion` accanto a una lettura valida dell'albero, o la MIB Cisco). Misura: non esce nell'export.
    'stpMode',
    // In quali VLAN una porta e' bloccata (02/12): `ports[].stpBlockedVlans` lo scrive SOLO il poll di un Aruba CX in RPVST,
    // accanto a `stpBlocked`. Misura: non esce nell'export.
    'stpBlockedVlans',
    // Il testo di `desc` copiato dall'apparato (26/12): `ports[].descCopied` lo scrive SOLO una lettura SNMP, accanto a
    // `copiedFromRead`. Misura: non esce nell'export.
    'descCopied',
    // Il testo di cui la persona ha tolto il cavo (27/12): `ports[].descDismissed` lo scrive SOLO la cancellazione di una
    // bretella o di una tratta che una descrizione nomina. Documento.
    'descDismissed',
    // L'autenticazione PROPRIA di un collegamento radio (21/11): la scrive l'import da NetBox (`auth_type`/`auth_cipher` del
    // wireless link) o una persona dal pannello del collegamento. Esistono solo dopo, quindi nessun progetto di prima li ha.
    // Dichiarazioni: escono nell'export.
    'wifiSecurity', 'wifiCipher',
    // Il contatore degli id (02/12, lib/node-ids.js): `state.idSeq` lo scrive l'app dalla 2.18.0 al caricamento e a ogni
    // apparato nuovo, quindi esiste solo nei progetti SALVATI dopo. Documento: viaggia col progetto (chi lo perde ridà gli id).
    'idSeq',
    // I cavi di alimentazione (lib/power-cable.js): il record nasce alla prima scrittura di un dato del cavo, quindi nessun progetto di prima lo ha.
    // Documento: l'ha scritto la persona (tipo, lunghezza, colore, nota) e viaggia col progetto.
    'powerCables']);
  for (const scope of Object.keys(CENSUS)) {
    const visti = new Set(keysOf(scope));
    const extra = Object.keys(FIELD_CLASS_BY_SCOPE[scope]).filter(k => !visti.has(k) && !attesi.has(k));
    assert.deepStrictEqual(extra, [],
      `«${scope}» classifica campi che nessun progetto ha e che non sono nell'elenco atteso: ${extra.join(', ')}`);
  }
});

test('il trio dello stato SNMP e\' tutto MISURA e nessuno esce nell\'export (il terzo non aveva classe)', () => {
  // `snmpError` e' il messaggio dell'ultima lettura fallita. Il guard sui progetti veri lo ha trovato
  // solo perche' sul disco di chi lavora c'era un lab con apparati spenti: in CI passa a vuoto, quindi
  // la sua classe si fissa QUI, dove gira sempre. E si prova l'effetto, non solo l'etichetta: un campo
  // non classificato si tiene, e usciva.
  for (const k of ['snmpStatus', 'snmpLastOk', 'snmpError']) {
    assert.strictEqual(classifyField('node', k), 'measure', `node.${k} deve essere una misura`);
  }
  const { sanitizePortableState } = require('../lib/project-format.js');
  const out = sanitizePortableState({
    nodes: [{ id: 'n1', type: 'switch', name: 'SW', snmpStatus: 'err', snmpLastOk: '2026-10-01T00:00:00Z',
      snmpError: 'timeout contacting 10.0.0.2' }],
    links: [], ports: {}, racks: [],
  });
  const n = out.nodes[0];
  for (const k of ['snmpStatus', 'snmpLastOk', 'snmpError']) {
    assert.ok(!(k in n), `${k} non deve uscire nell'export portabile: una misura di un impianto che chi apre il file non ha davanti`);
  }
  assert.strictEqual(n.name, 'SW', 'il resto del nodo resta');
});

test('link.miscabled e\' DERIVATO: lo scrive la Verifica, si ricalcola, e non viaggia nell\'export', () => {
  assert.strictEqual(classifyField('link', 'miscabled'), 'derived');
  const { sanitizePortableState } = require('../lib/project-format.js');
  const state = {
    nodes: [], ports: {},
    links: [{ id: 'l1', src: 'a-1', dst: 'b-1', miscabled: { observed: 'sw9', declared: 'sw2' }, label: 'dorsale' }],
  };
  const out = sanitizePortableState(state);
  assert.strictEqual(out.links[0].miscabled, undefined, 'cio\' che ha visto questo impianto non esce');
  assert.strictEqual(out.links[0].src, 'a-1', 'il cavo resta');
  assert.strictEqual(out.links[0].label, 'dorsale', 'e quello che ha scritto una persona pure');
  assert.deepStrictEqual(state.links[0].miscabled, { observed: 'sw9', declared: 'sw2' }, 'l\'originale non si tocca');
});

test('link.color e link.colorOvr sono entrambi DOCUMENTO: il colore del cavo e il colore scelto per la linea', () => {
  // Lo ha trovato il guard sui progetti VERI (15/11): `projects/29.json`, nato da un import NetBox,
  // aveva un cavo con `colorOvr` e nessuna classe (allora `_normalizeLinkMetadata` copiava l'uno
  // nell'altro). Oggi sono due cose: `color` è il colore del cavo come lo dichiara chi lo conosce
  // (l'import dal DCIM), `colorOvr` il colore che una persona sceglie per dipingere la linea
  // (`src/app-link-color.js`: «manual-first: vince sempre»). Tutte e due le scrive una persona o
  // un'importazione dichiarata: escono nell'export.
  for (const k of ['color', 'colorOvr']) {
    assert.strictEqual(classifyField('link', k), 'document', `link.${k}`);
    assert.strictEqual(exportActionFor('link', k), 'keep', `link.${k} esce nell'export`);
  }
});

test('i due nomi di uno stesso fatto del cavo (alias di link-model) hanno la stessa classe, e nessuno resta senza', () => {
  const { _normalizeLinkMetadata } = require('../lib/link-model.js');
  // La lunghezza ha due nomi per lo stesso fatto. Il colore NO: color e colorOvr non sono più alias.
  const coppie = [['length', 'lengthM', 5]];
  for (const [a, b, esempio] of coppie) {
    for (const dato of [a, b]) {
      const l = { id: 'l1', src: 'a-1', dst: 'b-1', [dato]: esempio };
      _normalizeLinkMetadata(l);
      assert.ok(a in l && b in l, `scrivendo solo «${dato}» la normalizzazione scrive anche l'altro nome`);
      for (const k of Object.keys(l)) {
        assert.notStrictEqual(classifyField('link', k), null,
          `link.${k} esce dalla normalizzazione di un cavo con solo «${dato}» e non ha classe in lib/project-schema.js`);
      }
    }
    assert.strictEqual(classifyField('link', a), classifyField('link', b),
      `«${a}» e «${b}» sono lo stesso fatto: una classe sola`);
  }
});

test('GUARDIA ALIAS — la normalizzazione di un cavo non lascia NESSUN campo link senza classe', () => {
  // Generalizza il bug del 15/11 (colorOvr): se `_normalizeLinkMetadata` (lib/link-model.js)
  // mette un campo sul link — un alias storico o un campo che il pannello scrive — lo schema
  // deve sapere cos'è. Un campo senza classe esce dall'export per il default `keep`, senza che
  // nessuno l'abbia deciso, e il guard sui progetti VERI lo scopre solo se un progetto quel
  // campo ce l'ha davvero. Questa guardia lo scopre a SECCO, con un cavo che porta OGNI nome
  // che la normalizzazione accetta o produce (alias length/lengthM, category→cableCategory,
  // più i campi del pannello cavo). Aggiungere un alias a link-model senza classificarlo qui
  // la fa diventare rossa.
  const { _normalizeLinkMetadata } = require('../lib/link-model.js');
  // Controprova: il riconoscitore vede davvero un campo senza classe (altrimenti è vacua).
  assert.strictEqual(classifyField('link', '__mai_esistito__'), null,
    'classifyfield deve rispondere null su un nome sconosciuto');
  const l = { id: 'l1', src: 'a-1', dst: 'b-1',
    length: 5, lengthM: 5, category: 'Cat6', cableCategory: 'Cat6', cableType: 'cat6a-ftp',
    color: '#112233', colorOvr: '#445566', isPermanent: true,
    installedAt: '2024-01-01', installedBy: 'Mario' };
  _normalizeLinkMetadata(l);
  const orfani = Object.keys(l).filter(k => classifyField('link', k) === null).sort();
  assert.deepStrictEqual(orfani, [],
    'campi che la normalizzazione produce su un link e che lo schema non classifica:\n  ' + orfani.join('\n  '));
});

test('spec: piattaforma, RAM e storage dell\'hypervisor, VLAN di gestione, sistema operativo e utente assegnato sono DOCUMENTO e restano nell\'export', () => {
  for (const k of ['hvPlatform', 'hvRamGb', 'hvStorageTb', 'mgmtVlan', 'osType', 'assignedUser']) {
    assert.strictEqual(classifyField('spec', k), 'document', `spec.${k} lo scrive una persona`);
  }
  const { sanitizePortableState } = require('../lib/project-format.js');
  const out = sanitizePortableState({
    nodes: [{ id: 'hv1', type: 'hypervisor', name: 'ESX1', spec: { hvPlatform: 'vmware', hvRamGb: 256, hvStorageTb: 12, mgmtVlan: 10, osType: 'win11', assignedUser: 'Mario Rossi' } }],
    links: [], ports: {},
  });
  assert.deepStrictEqual(out.nodes[0].spec, { hvPlatform: 'vmware', hvRamGb: 256, hvStorageTb: 12, mgmtVlan: 10, osType: 'win11', assignedUser: 'Mario Rossi' },
    'una dichiarazione esce: sono i dati che l\'utente ha compilato');
});

test('sui progetti VERI, se ci sono, nessun campo sfugge (in CI questo test passa a vuoto)', () => {
  const dir = path.join(__dirname, '..', 'projects');
  if (!fs.existsSync(dir)) return;   // CI: `projects/` non è in git
  const files = fs.readdirSync(dir).filter(f => /^\d+\.json$/.test(f));
  if (!files.length) return;

  const orfani = new Set();
  const nota = (scope, obj) => {
    if (!obj || typeof obj !== 'object') return;
    for (const k of Object.keys(obj)) if (classifyField(scope, k) === null) orfani.add(`${scope}.${k}`);
  };
  for (const f of files) {
    let s;
    try { s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (_) { continue; }
    if (s && s.state && Array.isArray(s.state.nodes)) s = s.state;
    if (!s || !Array.isArray(s.nodes)) continue;
    nota('state', s);
    for (const n of s.nodes) {
      nota('node', n); if (!n) continue;
      nota('spec', n.spec);
      // Il sacchetto credenziali: tre contenitori, una tabella sola. E' qui che si
      // vede per primo un campo segreto NUOVO — prima che qualcuno se ne accorga
      // perche' e' uscito in chiaro da un export.
      nota('integration', n.integration); nota('integration', n.snmp);
      for (const vm of (Array.isArray(n.vms) ? n.vms : [])) {
        if (!vm) continue;
        nota('integration', vm.integration); nota('integration', vm.snmp);
      }
    }
    for (const l of (s.links || [])) nota('link', l);
    const ports = (s.ports && typeof s.ports === 'object' && !Array.isArray(s.ports)) ? Object.values(s.ports) : [];
    for (const p of ports) nota('port', p);
  }
  assert.deepStrictEqual([...orfani].sort(), [],
    'campi presenti in un progetto reale e non classificati:\n  ' + [...orfani].sort().join('\n  '));
});

// ── Coerenza interna della classifica ──────────────────────────────────────
test('ogni classe dichiarata ha un\'azione di export, e sono solo tre', () => {
  assert.deepStrictEqual(Object.keys(EXPORT_ACTION).sort(), FIELD_CLASSES.slice().sort());
  for (const c of FIELD_CLASSES) {
    assert.ok(['keep', 'drop', 'blank'].includes(EXPORT_ACTION[c]), `azione ignota per ${c}`);
  }
  assert.strictEqual(EXPORT_ACTION.document, 'keep');
  assert.strictEqual(EXPORT_ACTION.measure, 'drop');
  assert.strictEqual(EXPORT_ACTION.derived, 'drop');
  assert.strictEqual(EXPORT_ACTION.private, 'drop');
  assert.strictEqual(EXPORT_ACTION.secret, 'blank', 'un segreto si SVUOTA, non si toglie: la forma resta');
});

test('ogni valore nella tabella è una classe conosciuta', () => {
  for (const scope of FIELD_SCOPES) {
    for (const [k, v] of Object.entries(FIELD_CLASS_BY_SCOPE[scope])) {
      assert.ok(FIELD_CLASSES.includes(v), `${scope}.${k} ha la classe ignota «${v}»`);
    }
  }
});

// ── ⚠️ Il default: un campo ignoto si TIENE ────────────────────────────────
test('⚠️ un campo NON classificato si tiene — non si butta via il dato di qualcuno', () => {
  assert.strictEqual(classifyField('node', 'campoDelFuturo'), null);
  assert.strictEqual(exportActionFor('node', 'campoDelFuturo'), 'keep');
  assert.strictEqual(exportActionFor('scopeInesistente', 'x'), 'keep');
  assert.strictEqual(classifyField('scopeInesistente', 'x'), null);
});

test('classifyField non si fa ingannare dalla catena dei prototipi', () => {
  for (const k of ['toString', 'constructor', '__proto__', 'hasOwnProperty']) {
    assert.strictEqual(classifyField('node', k), null, `${k} non è un campo di progetto`);
  }
});

// ── Le decisioni che contano, incise ───────────────────────────────────────
test('⭐ i campi a doppia natura restano DOCUMENT (sbagliare non cancella il lavoro di nessuno)', () => {
  // La regola: se una persona può scriverlo nella UI, è documento. Sbagliare
  // verso `document` fa uscire un dato in più; sbagliare verso `measure` CANCELLA.
  for (const k of ['serialNumber', 'mac', 'model', 'ip', 'hostname', 'platform', 'status']) {
    assert.strictEqual(classifyField('node', k), 'document', `node.${k} deve restare documento`);
  }
});

test('⭐ i campi-OMBRA sono misure: è la misura tenuta ACCANTO al dichiarato', () => {
  for (const k of ['modelMatch', 'portsMeasured', 'osTypeMeasured', 'proof']) {
    assert.strictEqual(classifyField('node', k), 'measure');
    assert.strictEqual(exportActionFor('node', k), 'drop');
  }
});

test('⭐ un cavo DEDOTTO resta riconoscibile come dedotto anche nell\'export', () => {
  // Togliere `autoLinked`/`confidence`/`protocol` non nasconderebbe una misura:
  // trasformerebbe ogni deduzione in una dichiarazione. È la bugia che il
  // proof-state esiste per impedire.
  for (const k of ['autoLinked', 'confidence', 'protocol']) {
    assert.strictEqual(classifyField('link', k), 'document', `link.${k} deve uscire`);
  }
});

test('i riferimenti d\'origine sono documento: c\'è un test che li fa sopravvivere', () => {
  // Gemello di test/source-ref-survival.test.js: se qui diventassero misure,
  // l\'export perderebbe l\'identità verso il DCIM e il giro dopo non si
  // riconoscerebbe più niente.
  for (const k of ['srcIf', 'srcFront', 'srcRear']) assert.strictEqual(classifyField('port', k), 'document');
  for (const k of ['srcLoc', 'srcDevice', 'srcRack']) assert.strictEqual(classifyField('node', k), 'document');
});

test('i tre derivati della VLAN combaciano con DERIVED_VLAN_FIELDS di project-format', () => {
  // Stessa verità in due file = il bug-classe di questo progetto. Finché le due
  // liste esistono entrambe, questa guardia le tiene allineate.
  const { DERIVED_VLAN_FIELDS } = require('../lib/project-format.js');
  for (const k of DERIVED_VLAN_FIELDS) {
    assert.strictEqual(classifyField('port', k), 'derived',
      `port.${k} è tolto da stripDerivedVlan: qui deve risultare derived`);
  }
});

test('il giornale delle modifiche è PRIVATO, non una misura (porta nomi utente)', () => {
  assert.strictEqual(classifyField('state', 'auditLog'), 'private');
  assert.strictEqual(exportActionFor('state', 'auditLog'), 'drop');
});

test('le credenziali si svuotano, non spariscono', () => {
  assert.strictEqual(exportActionFor('node', 'integration'), 'blank');
  assert.strictEqual(exportActionFor('node', 'snmp'), 'blank');
});

test('⭐ un contenitore `secret` non è un contenitore TUTTO segreto', () => {
  // `node.integration` porta la credenziale SNMP, ma anche host/driver/porta e le
  // misure dell'ultimo poll. `secret` sul CONTENITORE vuol dire «qui dentro c'è da
  // svuotare qualcosa»; CHE COSA lo dice lo scope `integration`. Prima non lo diceva
  // nessuno, e i due consumatori enumeravano tre nomi per conto loro — quindi un
  // quarto campo segreto sarebbe uscito in chiaro lasciando questa suite verde.
  assert.deepStrictEqual(fieldsOfClass('integration', 'secret'),
    ['community', 'v3authPass', 'v3privPass'],
    'i segreti del sacchetto sono i tre campi che il pannello marca type="password"');
  for (const k of ['driver', 'host', 'port', 'v3user', 'v3context']) {
    assert.strictEqual(classifyField('integration', k), 'document',
      `integration.${k} lo digita una persona: identifica, non autentica`);
  }
  for (const k of ['lags', 'vlans', 'inventory', 'system', 'lastPoll', 'stp', 'stpMode']) {
    assert.strictEqual(classifyField('integration', k), 'measure',
      `integration.${k} lo scrive il poll SNMP`);
  }
  assert.strictEqual(classifyField('port', 'stpBlocked'), 'measure',
    'port.stpBlocked lo scrive il poll SNMP e scade con la prova che lo regge');
});

test('il PAVIMENTO della redazione non può restare indietro rispetto alla classifica', () => {
  // Gemello esatto della guardia su `DERIVED_VLAN_FIELDS`. `SECRET_FLOOR_FIELDS` sta
  // a mano APPOSTA — copre il caso in cui la classifica non sia caricata nel browser,
  // dove arriva da un `<script>` che netmapper.html mette prima di project-format —
  // quindi le due liste convivono. Questa guardia impedisce che il pavimento diventi
  // una TERZA verità invece di un minimo garantito.
  const { SECRET_FLOOR_FIELDS } = require('../lib/project-format.js');
  const dichiarati = new Set(fieldsOfClass('integration', 'secret'));
  for (const k of SECRET_FLOOR_FIELDS) {
    assert.ok(dichiarati.has(k),
      `${k} è nel pavimento di project-format ma non risulta \`secret\` nello scope `
      + 'integration: o è un segreto e va classificato, o non lo è e non va svuotato');
  }
});

// ── L'elenco delle cose da confermare prima di cambiare comportamento ──────
test('⚠️ TO_CONFIRM elenca solo campi VERI, non-document, e spiega il perché', () => {
  assert.ok(TO_CONFIRM.length > 0, 'se fosse vuoto, vorrebbe dire che è tutto deciso');
  for (const item of TO_CONFIRM) {
    assert.ok(FIELD_SCOPES.includes(item.scope), `scope ignoto: ${item.scope}`);
    const cls = classifyField(item.scope, item.key);
    assert.ok(cls, `${item.scope}.${item.key} non è nemmeno classificato`);
    assert.notStrictEqual(cls, 'document',
      `${item.scope}.${item.key} è document: non cambierebbe niente, non va confermato`);
    assert.ok(item.why && item.why.length > 10, `manca il perché per ${item.scope}.${item.key}`);
  }
});

// ── fieldsOfClass ──────────────────────────────────────────────────────────
test('fieldsOfClass elenca ordinato, e regge uno scope ignoto', () => {
  const m = fieldsOfClass('port', 'derived');
  assert.deepStrictEqual(m, m.slice().sort());
  assert.ok(m.includes('vlanProp') && m.includes('trunkProp'));
  assert.ok(!m.includes('vlan'), 'la VLAN dichiarata non è un derivato');
  assert.deepStrictEqual(fieldsOfClass('inesistente', 'document'), []);
});

test('ogni scope ha almeno un document e almeno un non-document (o è tutto documento, e si dice)', () => {
  for (const scope of FIELD_SCOPES) {
    assert.ok(fieldsOfClass(scope, 'document').length > 0, `${scope} non ha nemmeno un documento?`);
  }
  // `spec` è l'unico scope interamente dichiarato: è dove finisce ciò che scrive
  // una persona nel pannello. Se un giorno smettesse di esserlo, si vede qui.
  const specNonDoc = FIELD_CLASSES.filter(c => c !== 'document')
    .flatMap(c => fieldsOfClass('spec', c));
  assert.deepStrictEqual(specNonDoc, [], 'node.spec è tutto dichiarato, per costruzione');
});

// ── I quattro campi che una PERSONA scrive e che nessuno aveva classificato ─────────────────
// `node.brandManual`, `node.statusManual`, `spec.swLayer`, `spec.swRole`: li ha trovati il guard sui
// progetti veri (16/10), perche' sullo Zyxel di un lab qualcuno aveva scelto marca, stato e ruolo a mano.
// In CI quel guard passa a vuoto (`projects/` non e' in git), quindi la classe si fissa QUI, dove gira sempre.
// Sono DICHIARAZIONI: i due `*Manual` sono la memoria del paletto ① (lo ha deciso una persona, la
// lettura SNMP non lo riscrive: app-snmp.js `canFillBrand`), gli altri due sono caselle a tendina del
// pannello switch, sorelle di `swMgmt` che una classe l'aveva. Non classificati venivano comunque TENUTI
// nell'export (il default): classificarli non cambia cosa esce, toglie il dubbio.
test('brandManual, statusManual, spec.swLayer e spec.swRole sono DOCUMENT (li scrive una persona)', () => {
  assert.strictEqual(classifyField('node', 'brandManual'), 'document');
  assert.strictEqual(classifyField('node', 'statusManual'), 'document');
  assert.strictEqual(classifyField('spec', 'swLayer'), 'document');
  assert.strictEqual(classifyField('spec', 'swRole'), 'document');
});

test('i quattro campi dichiarati escono nell\'export, insieme ai loro fratelli', () => {
  for (const [scope, k] of [['node', 'brandManual'], ['node', 'statusManual'], ['spec', 'swLayer'], ['spec', 'swRole']]) {
    assert.strictEqual(exportActionFor(scope, k), 'keep', `${scope}.${k}: il lavoro di una persona non si butta`);
  }
  const { sanitizePortableState } = require('../lib/project-format.js');
  const out = sanitizePortableState({
    nodes: [{ id: 'sw', type: 'switch', name: 'SW', brand: 'Zyxel', brandManual: true, status: 'active', statusManual: true,
      spec: { swLayer: 'l2', swRole: 'access', swMgmt: 'ssh' } }],
    links: [], ports: {}, racks: [],
  });
  const n = out.nodes[0];
  assert.strictEqual(n.brandManual, true);
  assert.strictEqual(n.statusManual, true);
  assert.deepStrictEqual(n.spec, { swLayer: 'l2', swRole: 'access', swMgmt: 'ssh' }, 'la sorella swMgmt e le due nuove viaggiano insieme');
});

test('i `*Manual` di un nodo sono tutti classificati: nessuno resta fuori da quella famiglia', () => {
  // La famiglia è quella del paletto ①: «l'ha deciso una persona». Se ne nasce una nuova (il prossimo
  // `fooManual`) e nessuno la classifica, il guard sui progetti veri la trova solo dove ci sono progetti.
  // Qui si legge il CODICE: ogni `n.xxxManual =` scritto dall'interfaccia deve avere una classe.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'app.js'), 'utf8');
  const scritti = new Set([...src.matchAll(/\bn\.([a-z]+Manual)\s*=/g)].map(m => m[1]));
  assert.ok(scritti.has('brandManual') && scritti.has('nameManual'), 'letti i flag veri dal codice: ' + [...scritti].join(','));
  const orfani = [...scritti].filter(k => classifyField('node', k) === null);
  assert.deepStrictEqual(orfani, [], 'flag «Manual» scritti da app.js e senza classe: ' + orfani.join(', '));
});

// ── La traccia «copiato dalla lettura» (16/10) ────────────────────────────────
// `node.copiedFromRead` dice che il valore di marca/modello/matricola/firmware e' stato copiato dal Sync. Il
// VALORE resta documento (lo scrive e lo tiene una persona); la TRACCIA e' una misura, perche' rimanda a una
// lettura che nell'export portabile non c'e' piu'.
test('copiedFromRead e\' MISURA: il valore esce nell\'export, la traccia no', () => {
  assert.strictEqual(classifyField('node', 'copiedFromRead'), 'measure');
  assert.strictEqual(exportActionFor('node', 'copiedFromRead'), 'drop');
  const { sanitizePortableState } = require('../lib/project-format.js');
  const out = sanitizePortableState({
    nodes: [{ id: 'sw', type: 'switch', name: 'SW', model: 'GS1900-24', serialNumber: 'S1',
      copiedFromRead: { model: true, serialNumber: true } }],
    links: [], ports: {}, racks: [],
  });
  const n = out.nodes[0];
  assert.strictEqual(n.model, 'GS1900-24', 'il valore e\' il lavoro (anche copiato) e viaggia');
  assert.strictEqual(n.serialNumber, 'S1');
  assert.ok(!('copiedFromRead' in n), 'la traccia rimanda a una lettura che nel documento portabile non c\'e\'');
});

// ── Una chiave doppia in una mappa vince IN SILENZIO l'ultima ────────────────────────────────────────
// `firmwareVer` era classificato `measure` in fondo alla mappa del nodo: una riga aggiunta piu' in alto,
// con `document`, sarebbe stata cancellata senza un errore (16/10). Un oggetto letterale non avvisa: si
// legge il TESTO. Le classi vanno scritte una volta.
test('nessuna mappa di classificazione ha una chiave doppia', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'project-schema.js'), 'utf8');
  const doppie = [];
  for (const nome of ['STATE', 'NODE', 'SPEC', 'PORT', 'LINK']) {
    const inizio = src.indexOf('  const ' + nome + ' = {');
    assert.ok(inizio >= 0, 'mappa ' + nome + ' non trovata');
    const corpo = src.slice(inizio, src.indexOf('\n  };', inizio)).replace(/\/\/.*$/gm, '');
    const viste = new Map();
    for (const m of corpo.matchAll(/(?:^|[,{\s])([A-Za-z0-9_]+)\s*:\s*'([a-z]+)'/g)) {
      if (viste.has(m[1])) doppie.push(`${nome}.${m[1]} (${viste.get(m[1])} poi ${m[2]})`);
      viste.set(m[1], m[2]);
    }
    assert.ok(viste.size > 5, nome + ': letta davvero? ' + viste.size);
  }
  assert.deepEqual(doppie, [], 'chiavi doppie nelle mappe di lib/project-schema.js — vince l\'ultima, in silenzio');
});

test('firmwareVer e\' DOCUMENT: una persona lo scrive nel pannello, e il Sync lo riempie quando e\' vuoto', () => {
  assert.strictEqual(classifyField('node', 'firmwareVer'), 'document');
  assert.strictEqual(exportActionFor('node', 'firmwareVer'), 'keep', 'la versione digitata a mano non si butta nell\'export');
});

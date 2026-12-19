'use strict';
// ============================================================
//  InfraNet Pro — SNMP Driver  (v1 / v2c / v3)
//  Usa la libreria net-snmp (https://github.com/markabrahams/node-net-snmp)
//
//  Esportato: async poll(cfg) → { hostname, interfaces[], lags[] }
//
//  Rilevazione LAG — strategia a tre livelli (il primo che trova dati vince):
//
//  L0 — ifStackTable (IF-MIB RFC 2863)
//       OID 1.3.6.1.2.1.31.1.2.1.3.{H}.{L} → RowStatus (ifStackStatus)
//       H=aggregatore, L=porta fisica membro. Chi sia un aggregatore lo dice
//       `_isAggregator`: ifType=161, oppure 53 (propVirtual) con un nome da
//       bundle — Cisco dichiara i Port-channel così, e chiedere solo il 161
//       lasciava i suoi membri senza appartenenza (misurato sul banco 24/09).
//       Funziona per LAG statico e LACP, tutto in spazio ifIndex.
//       Supportato da: Cisco IOS/NX-OS, Juniper, HP/Aruba, Dell...
//
//  L1 — dot3adAggMemberPorts bitmap (802.3ad MIB)
//       OID 1.2.840.10006.300.43.1.1.1.1.17.{aggIfIndex} → PortList
//       Bitmap delle bridge-port membro; richiede mappa bpToIf.
//       Funziona per LAG statico e LACP.
//
//  L2 — dot3adAggPortAttachedAggID + ActorOperState (802.3ad MIB)
//       OID .11 → lagId per porta (indicizzato per ifIndex)
//       OID .14 → bitmask LACP (bit3=Synchronization)
//       Logica adattiva:
//         anySync=true  (LACP attivo)    → filtra per bit Sync
//         anySync=false (LAG statico)    → usa solo cross-check ifType=161
//       Anti-falso-positivo Zyxel: se >90% delle porte fisiche riporta
//       lo stesso lagId, il firmware pre-assegna tutti → ignorato.
//
//  Nota Zyxel GS1900 (LAG statico) — VERIFICATO DAL VIVO su firmware recente:
//  L0 ifStackTable è ASSENTE (0 righe), ma il MIB 802.3ad È esposto e corretto.
//    L1 dot3adAggMemberPorts bitmap → membri giusti (es. LAG1 = porte 3+6) e
//       VINCE per primo → le porte fisiche vengono marcate membro.
//    L2 AttachedAggID risponde ma con la quirk del pre-assign (ogni porta → il
//       proprio ifIndex) → neutralizzata dall'anti-falso-positivo qui sopra.
//  Su firmware più vecchi il 802.3ad poteva non rispondere: in quel caso lags[]
//  contiene solo l'aggregatore (ifType=161) senza membri.
// ============================================================

const snmp = require('net-snmp');
// Riconoscitore vendor-neutral dei nomi d'interfaccia. Serve a una domanda sola —
// «questo nome è un aggregato?» — che il progetto sa già rispondere in un posto.
const { _ifNameMeta } = require('../lib/netnames.js');
const { v3Params } = require('../lib/snmp-v3.js');

const SNMP_DEBUG = /^(1|true|yes|on)$/i.test(String(process.env.DEBUG_SNMP || process.env.SNMP_DEBUG || ''));
function snmpDebug(...args) { if (SNMP_DEBUG) console.log(...args); }
function snmpWarn(...args) { if (SNMP_DEBUG) console.warn(...args); }

// ---- Parametri di walk SNMP (brand-agnostici) ------------------------------
//
// CONCORRENZA — la causa radice del troncamento delle walk:
//   Interrogare tutti gli OID base in parallelo sulla STESSA sessione/socket
//   UDP sommerge i device con stack SNMP leggero (switch small-business: Zyxel,
//   TP-Link, Netgear, MikroTik...). Sotto carico perdono pacchetti UDP e le
//   GETBULK in volo vanno in timeout → le walk si troncano silenziosamente,
//   restituendo solo una parte delle righe (es. 25 porte invece di 26+).
//   Limitando il numero di walk simultanee il device non viene mai saturato,
//   indipendentemente da brand, velocità o densità di porte. È il comportamento
//   corretto verso un agente SNMP con risorse limitate.
//   Default conservativo = 4: test empirici su Zyxel GS1900 mostrano walk
//   complete e affidabili fino a ~6 simultanee, mentre da 8 in su il device
//   inizia a perdere pacchetti in modo non deterministico. 4 lascia un margine
//   di sicurezza 2x per coprire anche device più deboli (IoT, switch datati).
//   Alzabile via env (SNMP_WALK_CONCURRENCY) su reti con soli device robusti
//   per ridurre il tempo di poll.
const WALK_CONCURRENCY = Math.max(1, Math.min(parseInt(process.env.SNMP_WALK_CONCURRENCY, 10) || 4, 32));
//
// MAX-REPETITIONS — righe per singola GETBULK. Con la concorrenza limitata la
//   correttezza non dipende più da questo valore (anche 10 funziona); resta
//   solo un parametro di performance. Le walk sono single-column, quindi il
//   valore è PDU-safe. Valore standard di settore, override via env.
const WALK_MAX_REPS = Math.max(10, Math.min(parseInt(process.env.SNMP_MAX_REPS, 10) || 25, 256));
// CAP anti-runaway per SINGOLA walk: un agente che non ritorna mai endOfMibView
// (OID crescenti all'infinito) farebbe ciclare la subtree senza errori né
// timeout (ogni GETBULK risponde) → poll appeso. Oltre questa soglia si abortisce.
// Generoso per non troncare FDB/ARP grandi su switch enterprise. Override via env.
const WALK_MAX_VARBINDS = Math.max(2000, parseInt(process.env.SNMP_MAX_VARBINDS, 10) || 50000);
//
// RETRY ADATTIVO per singola walk (netdisco-canonico) — la cura del troncamento FDB:
//   Durante il crawl, pollNeighbors bundla FDB+LLDP+ARP (molti OID base a concorrenza
//   WALK_CONCURRENCY) sullo STESSO agente leggero: sotto quella pressione una GETBULK va
//   in timeout e la subtree si tronca, restituendo una FDB PARZIALE/VUOTA senza errore a
//   valle (il sintomo "a volte 0 badge macsuck"). Come netdisco (bulkwalk-retry che
//   decrementa max-repetitions), si RI-PROVA la stessa base con max-reps DIMEZZATO
//   (GETBULK piu' piccole = meno pressione sull'agente) + un piccolo backoff. I device
//   sani non pagano nulla; quelli lenti degradano in velocita' invece di FALLIRE. Un abort
//   deliberato (loop/runaway) NON si ritenta. Idempotente sul risultato (oid->value).
//   Default 1 (un solo retry a max-reps dimezzato: e' il tentativo che recupera la
//   quasi-totalita' dei troncamenti; il 2o giro a max-reps quartato aggiungeva molto
//   tempo per un guadagno marginale). Nel crawl il retry e' inoltre RISTRETTO al solo
//   gruppo FDB (vedi FDB_RETRY_BASES) — la sola famiglia il cui troncamento rompe la
//   macsuck. Manopola SNMP_WALK_RETRIES (0 = disabilita davvero; Number.isFinite cosi'
//   che "0" non ricada sul default come faceva il vecchio `|| 2`).
const _walkRetriesEnv = parseInt(process.env.SNMP_WALK_RETRIES, 10);
const WALK_RETRIES  = Math.max(0, Math.min(Number.isFinite(_walkRetriesEnv) ? _walkRetriesEnv : 1, 5));
const WALK_MIN_REPS = 5;

// Tetto WALL-CLOCK sull'INTERA walk di un device. Un agente che risponde a
// sysName ma va in timeout su OGNI subtree (visto dal vivo su un firewall che
// espone i soli scalari di sistema: ifDescr/LLDP/FDB/ARP tutti in timeout) brucia
// ~timeout×(numero di subtree) secondi — ~70s a timeout 5s — e, siccome la fase
// topologia del Sync interroga i device in SEQUENZA, blocca l'intero Sync a
// vuoto. Oltre questo budget la walk si ferma e ritorna i dati PARZIALI gia'
// raccolti: la topologia e' un ARRICCHIMENTO (manual-first) — perderla su un
// device lento significa meno link, MAI dati inventati. Il budget deriva dal
// timeout (scala se l'utente lo alza per device lenti-ma-reali) con un pavimento
// minimo; override secco via SNMP_WALK_DEADLINE_MS. Vendor-neutral: e' solo
// tempo, nessun OID/PEN/quirk di vendor hardcoded (paletto vendor-neutral).
const _walkDeadlineEnv = parseInt(process.env.SNMP_WALK_DEADLINE_MS, 10);
function _walkDeadline(timeoutMs, mult, floorMs) {
  if (Number.isFinite(_walkDeadlineEnv) && _walkDeadlineEnv > 0) return Date.now() + _walkDeadlineEnv;
  return Date.now() + Math.max(floorMs, (timeoutMs || 3000) * mult);
}

// ---- Agenti che restano SORDI dopo le letture in parallelo ---------------------------------------------------------------
// Misurato il 09/12/2026 su un firewall Juniper (Junos 12.1X47, vSRX): una tabella che l'agente non ha (802.3ad) non torna «non esiste» ma
// resta MUTA, e finche' l'agente ci sta sopra non risponde a nient'altro — nemmeno a sysName. Con quattro walk insieme e i ritentativi le
// richieste mute si accodano: l'agente restava sordo per decine di secondi e la lettura tornava con 0 interfacce in 25 s, o «host
// irraggiungibile». Una walk alla volta, le stesse tabelle arrivano complete. Non e' una marca: e' un agente che serve una richiesta per volta.
// Non si confonde con le famiglie «mute» di un agente sano (un GS1900 tace sulle MIB che non ha ma intanto risponde al resto), perche' la prova
// e' un'altra: dopo un gruppo andato TUTTO in timeout si chiede sysName da solo. Risponde → sono famiglie mute, si continua come sempre.
// Non risponde → l'agente e' occupato dalle nostre richieste: si aspetta che torni; se torna, da li' la sessione legge una walk alla volta
// (senza ritentare: ogni ritentativo su una tabella muta lo riblocca), con un budget nuovo, e l'indirizzo si ricorda — i giri dopo (lettura,
// vicini, salute) partono gia' in serie. Se non torna e' caduto davvero: resta il parziale. Solo tempo e ordine: nessun OID, PEN o nome decide.
const SEQ_AGENT_TTL_MS = 6 * 60 * 60 * 1000;   // poi si riprova in parallelo: un aggiornamento del firmware puo' averlo curato
const SEQ_WAIT_TRIES = 3;                      // quante volte si richiede sysName aspettando che l'agente torni (ognuna dura al piu' un timeout pieno)
const _seqAgents = new Map();                  // "host:porta" → scadenza (epoch ms)
function _isSeqAgent(key) {
  const until = key ? _seqAgents.get(key) : 0;
  if (!until) return false;
  if (Date.now() >= until) { _seqAgents.delete(key); return false; }
  return true;
}
function _markSeqAgent(session) {
  if (!session) return;
  session.__seqWalk = true;
  if (session.__agentKey) _seqAgents.set(session.__agentKey, Date.now() + SEQ_AGENT_TTL_MS);
}
function _isTimeoutErr(err) {
  return !!err && ((snmp.RequestTimedOutError && err instanceof snmp.RequestTimedOutError) || /timed out/i.test(String(err.message || '')));
}
// L'agente risponde ancora? sysName da solo, un passaggio, senza ritentativi.
async function _agentAlive(session, sysNameBase, label) {
  const f = new Set();
  await _runWalks(session, [sysNameBase], {}, label, 1, { failed: f, retryBases: new Set() });
  return !f.size;
}
// Dopo un gruppo tutto in timeout l'agente e' risultato sordo (`state.deaf`): si aspetta che torni. true = e' tornato (e da ora e' «in serie»).
async function _awaitDeafAgent(session, sysNameBase, label) {
  for (let k = 0; k < SEQ_WAIT_TRIES; k++) {
    if (await _agentAlive(session, sysNameBase, label)) {
      _markSeqAgent(session);
      snmpWarn(`  [${label}] l'agente era sordo dopo le letture in parallelo ed e' tornato: si prosegue una walk alla volta`);
      return true;
    }
  }
  // Non e' tornato: e' caduto davvero. Da qui la sessione non chiede piu' niente (`_runWalks` esce subito): senza, ogni ondata e ogni passaggio
  // successivo ripagava il suo giro di timeout — e la prova «sordo o caduto?» — su un apparato che non c'e' piu'.
  session.__gone = true;
  return false;
}

// Confronto OID per archi NUMERICI: `a` strettamente maggiore di `b`?
function _oidGt(a, b) {
  const A = String(a).split('.'), B = String(b).split('.');
  const n = Math.min(A.length, B.length);
  for (let i = 0; i < n; i++) { const x = +A[i], y = +B[i]; if (x !== y) return x > y; }
  return A.length > B.length;
}

// Esegue una lista di walk su `session` a batch di al massimo `concurrency`
// simultanee, accumulando i varbind validi in `result` (oid → value).
// Ritorna il numero di subtree che hanno terminato con errore.
//
// GUARD anti-loop (robustezza su device reali "scorretti"): la subtree si ferma
// se il feed-callback ritorna truthy (net-snmp: walkCb→doneCb). Si abortisce se
//  (a) l'OID NON cresce strettamente → walk-loop classico (agente ripete un OID);
//  (b) si superano WALK_MAX_VARBINDS → runaway a OID crescenti (es. agente senza
//      endOfMibView). Senza, un singolo device guasto può appendere /api/poll.
async function _runWalks(session, bases, result, label, concurrency = WALK_CONCURRENCY, opts = {}) {
  let errCount = 0;
  // retryBases (Set|null): quali basi possono RITENTARE in timeout. null = TUTTE
  // (compat storica: poll/printer/hostres/walkSession → invariati). Il crawl passa
  // SOLO il gruppo FDB (FDB_RETRY_BASES): e' l'unica famiglia il cui troncamento
  // rompe la macsuck. LLDP/CDP/ARP troncati danno al piu' meno vicini/host, non il
  // bug dei badge → falliscono subito, senza pagare 2-3 timeout ciascuno nel crawl.
  // L'apparato e' caduto a meta' lettura (v. `_awaitDeafAgent`): niente altre richieste, cio' che resta e' «non letto».
  if (session && session.__gone) { if (opts.failed) for (const b of bases) opts.failed.add(b); return bases.length; }
  const retryBases = opts.retryBases || null;
  const deadline = opts.deadline || 0;   // epoch ms assoluto (0 = nessun tetto)
  const failed = opts.failed || null;    // Set facoltativo: ci finiscono le basi interrotte, fallite o saltate
  // Una sessione «in serie» (agente che resta sordo dopo il parallelo: v. `_isSeqAgent`) legge una walk alla volta, chiunque chiami, e non ritenta.
  const seq = !!(session && session.__seqWalk);
  const conc = seq ? 1 : Math.max(1, concurrency);
  // liveness (fn async → bool) + state: se un gruppo in parallelo va TUTTO in timeout, prima di ritentare si chiede se l'agente risponde
  // ancora. Se no, `state.deaf` si accende, il gruppo non ritenta e l'ondata si ferma li' (il resto va in `failed`): decide chi chiama.
  const liveness = (conc > 1 && typeof opts.liveness === 'function') ? opts.liveness : null;
  const state = opts.state || null;
  // Una singola passata di subtree su `base`. Ritorna { err, aborted, count };
  // accumula i varbind validi in `result` (idempotente: oid→value → una ri-prova
  // sovrascrive/completa i parziali della passata precedente senza duplicare).
  const walkPass = (base, maxReps) => new Promise(resolve => {
    let count = 0, last = '', aborted = false;
    session.subtree(base, maxReps,
      vbs => {
        for (const vb of vbs) {
          // GUARD su OGNI varbind (anche di ERRORE: un agente guasto può ripetere
          // un OID con valore noSuchInstance senza farlo avanzare → loop). Il check
          // va PRIMA del filtro isVarbindError, altrimenti il loop sfugge.
          if (last && !_oidGt(vb.oid, last)) { aborted = true; break; }   // (a) OID non crescente
          last = vb.oid;
          if (++count > WALK_MAX_VARBINDS) { aborted = true; break; }       // (b) runaway a OID crescenti
          if (!snmp.isVarbindError(vb)) result[vb.oid] = vbVal(vb);
        }
        return aborted;   // truthy → net-snmp ferma la subtree e chiama doneCb
      },
      err => resolve({ err: err || null, aborted, count })
    );
  });
  // Retry adattivo (vedi commento WALK_RETRIES): SOLO i timeout si ritentano, con
  // max-reps dimezzato + backoff; un abort deliberato (loop/runaway) no.
  const walkOne = async (base, grp) => {
    // Cap retry PER-BASE: fuori dal set retryBases (quando fornito) → 0 = fallisce
    // subito, nessun timeout ripetuto. Dentro il set (o retryBases=null) → WALK_RETRIES.
    const maxRetries = (seq || (retryBases && !retryBases.has(base))) ? 0 : WALK_RETRIES;
    let maxReps = WALK_MAX_REPS;
    for (let attempt = 0; ; attempt++) {
      const { err, aborted, count } = await walkPass(base, maxReps);
      if (attempt === 0 && grp) grp.firstDone(!aborted && _isTimeoutErr(err));
      // Tutto il gruppo e' andato in timeout e l'agente non risponde piu' nemmeno a sysName: ritentare in parallelo lo terrebbe sordo piu' a lungo.
      if (attempt === 0 && grp && !aborted && err && !(await grp.mayRetry())) {
        snmpWarn(`  [${label}] subtree ${base}: ${err.message} (agente sordo: niente ritentativi in parallelo)`);
        errCount++; if (failed) failed.add(base); return;
      }
      if (aborted) { snmpWarn(`  [${label}] subtree ${base}: walk interrotta (loop/runaway, ~${count} varbind)`); errCount++; if (failed) failed.add(base); return; }
      if (!err) return;                                    // completata
      if (attempt >= maxRetries) { snmpWarn(`  [${label}] subtree ${base}: ${err.message} (${attempt + 1} tentativi falliti)`); errCount++; if (failed) failed.add(base); return; }
      // Niente retry se il budget wall-clock e' gia' esaurito: un timeout tardivo
      // non deve pagare un altro timeout pieno (era la causa dell'overshoot ~5s).
      if (deadline && Date.now() >= deadline) { snmpWarn(`  [${label}] subtree ${base}: ${err.message} (deadline: retry saltato)`); errCount++; if (failed) failed.add(base); return; }
      const next = Math.max(WALK_MIN_REPS, maxReps >> 1);
      snmpWarn(`  [${label}] subtree ${base}: ${err.message} → retry ${attempt + 1}/${maxRetries} @ max-reps ${next}`);
      maxReps = next;
      await new Promise(r => setTimeout(r, 120 * (attempt + 1)));
    }
  };
  // Un gruppo di walk in parallelo: quando TUTTI i primi passaggi sono finiti si sa se il gruppo e' andato interamente in timeout, e solo
  // allora (una volta per gruppo) si chiede all'agente se c'e' ancora. Con una base sola, in serie o senza `liveness` non cambia niente.
  const runGroup = (group) => {
    if (!liveness || group.length < 2) return Promise.all(group.map(b => walkOne(b, null)));
    let pending = group.length, timeouts = 0, release, verdict = null;
    const allFirst = new Promise(r => { release = r; });
    const grp = {
      firstDone: (timedOut) => { if (timedOut) timeouts++; if (--pending === 0) release(); },
      mayRetry: async () => {
        await allFirst;
        if (!verdict) verdict = (async () => {
          if (timeouts < group.length) return true;
          if (await liveness()) return true;
          if (state) state.deaf = true;
          return false;
        })();
        return verdict;
      },
    };
    return Promise.all(group.map(b => walkOne(b, grp)));
  };
  // Deadline wall-clock (opzionale): un device che va in timeout su ogni subtree
  // non deve bruciare l'intero budget in sequenza. Il controllo e' TRA i gruppi di
  // subtree (overshoot al piu' di un'ondata gia' in volo); i dati parziali gia'
  // in `result` restano validi. `deadline` (epoch ms) e' definito sopra.
  for (let i = 0; i < bases.length; i += conc) {
    if (deadline && Date.now() >= deadline) {
      const remaining = bases.length - i;
      snmpWarn(`  [${label}] deadline walk superata: ${remaining} subtree saltate (dati parziali conservati)`);
      errCount += remaining;
      if (failed) for (const b of bases.slice(i)) failed.add(b);
      break;
    }
    await runGroup(bases.slice(i, i + conc));
    if (state && state.deaf) {
      // l'agente e' sordo: il resto dell'ondata non si chiede cosi' (chi chiama aspetta che torni e rilegge in serie)
      const rest = bases.slice(i + conc);
      errCount += rest.length;
      if (failed) for (const b of rest) failed.add(b);
      break;
    }
  }
  return errCount;
}

// ---- OID table -------------------------------------------------------------

const OID = {
  sysName:        '1.3.6.1.2.1.1.5',
  sysObjectID:    '1.3.6.1.2.1.1.2',
  // ---- Scalari di sistema universali (SNMPv2-MIB / RFC 1213) -----------------
  // Esposti da QUALSIASI agente SNMP (v1/v2c/v3, ogni vendor). Sola lettura →
  // documentazione "live" che non sovrascrive mai i campi manuali (manual-first).
  sysDescr:       '1.3.6.1.2.1.1.1',  // banner OS/firmware
  sysUpTime:      '1.3.6.1.2.1.1.3',  // TimeTicks (centesimi di secondo)
  sysContact:     '1.3.6.1.2.1.1.4',  // referente amministrativo
  sysLocation:    '1.3.6.1.2.1.1.6',  // posizione fisica dichiarata
  // ---- Indirizzi IP PROPRI del device (IP-MIB ipAddressTable, RFC 4293) --------
  // L'indirizzo è nell'INDICE OID: addrType.addrLen.byte…  (addrType 1=IPv4, 2=IPv6).
  // Serve a leggere l'IPv6 PROPRIO del device (non i vicini). Standard, vendor-neutral.
  ipAddrIfIndex:  '1.3.6.1.2.1.4.34.1.3', // ipAddressIfIndex
  // ---- IPv4 PROPRI per interfaccia (RFC 1213 ipAddrTable) ---------------------
  // Serve a una domanda sola, e la chiude senza dedurre: questa interfaccia
  // COMMUTA o INSTRADA? Un'interfaccia che possiede un indirizzo è di livello 3
  // (`no switchport` + `ip address`) e per definizione NON appartiene a nessuna
  // VLAN — nemmeno alla 1, che è il default dei soli port commutati. Senza questa
  // colonna «non appartiene a nessuna VLAN» e «la VLAN c'è ma non la leggiamo»
  // sono indistinguibili, e sono due cose diverse: la prima è un fatto, la
  // seconda una lacuna. Misurato sul banco: SW-CORE dichiara 10.99.0.2 su ifIndex
  // 1 (Gi0/0, il punto-punto verso il router di bordo) e nient'altro sulle porte.
  // ⚠️ La tabella MODERNA (4.34, sopra) esiste ma su questo IOS risponde solo per
  // IPv6: si leggono entrambe, chi tace non fa danno.
  ipAdEntIfIndex: '1.3.6.1.2.1.4.20.1.2', // ipAdEntIfIndex (IPv4, storica)
  ifDescr:        '1.3.6.1.2.1.2.2.1.2',
  ifType:         '1.3.6.1.2.1.2.2.1.3',
  ifPhysAddress:  '1.3.6.1.2.1.2.2.1.6',  // MAC address — discriminatore fisico/virtuale
  // ifAdminStatus (.7) vs ifOperStatus (.8): due fatti DIVERSI. L'oper dice se c'e'
  // link; l'admin dice se qualcuno l'ha SPENTA a mano (`shutdown`). Il secondo non e'
  // un sintomo ma una DECISIONE scritta sull'apparato — quindi vale quanto una
  // dichiarazione dell'utente, e una porta admin-down sotto un cavo dichiarato sono
  // due dichiarazioni che si contraddicono. Standard IF-MIB, vendor-neutral.
  ifAdminStatus:  '1.3.6.1.2.1.2.2.1.7',
  ifOperStatus:   '1.3.6.1.2.1.2.2.1.8',
  ifSpeed:        '1.3.6.1.2.1.2.2.1.5',
  ifHighSpeed:    '1.3.6.1.2.1.31.1.1.1.15',
  ifAlias:        '1.3.6.1.2.1.31.1.1.1.18',
  ifStackStatus:  '1.3.6.1.2.1.31.1.2.1.3',        // L0: H.L → RowStatus (colonna .3; la .2 è ifStackLowerLayer, not-accessible)
  // Cisco CISCO-VLAN-IFTABLE-RELATIONSHIP-MIB: indice {vlanId}.{n} → valore = ifIndex
  // dell'interfaccia che ROUTA quella VLAN (sottointerfaccia dot1Q o SVI). È l'unica
  // fonte che DICHIARA la VLAN di una `Gi1.99`: il numero nel nome non è una prova, e
  // dedurlo da lì sarebbe la stessa scommessa di «sei byte ⇒ è un MAC».
  // Misurata sul banco (2026-08-20): presente su IOS-XE (CSR1000v), assente sul vIOS L2.
  cviRoutedVlan:  '1.3.6.1.4.1.9.9.128.1.1.1.1.3',
  bridgePortIf:   '1.3.6.1.2.1.17.1.4.1.2',
  dot1qPvid:             '1.3.6.1.2.1.17.7.1.4.5.1.1',
  dot1qVlanEgressPorts:  '1.3.6.1.2.1.17.7.1.4.2.1.4',   // per-VLAN egress portlist bitmap (tagged + untagged)
  dot1qVlanUntaggedPorts:'1.3.6.1.2.1.17.7.1.4.2.1.5',   // per-VLAN untagged portlist bitmap (access)
  dot1qVlanStaticName:   '1.3.6.1.2.1.17.7.1.4.3.1.1',   // Q-BRIDGE static VLAN name — indicizzato solo per VlanIndex
  vmVlan:                '1.3.6.1.4.1.9.9.68.1.2.2.1.2',  // Cisco CISCO-VLAN-MEMBERSHIP-MIB: VLAN access per ifIndex — FALLBACK quando dot1qPvid non espone la VLAN access reale (es. Cisco vIOS: PVID resta 1)
  // vtpVlanName — colonna .4 della vtpVlanTable (CISCO-VTP-MIB), indice {domainIdx}.{vlanId},
  // funziona senza @vlan community. Colonne: .1 index · .2 state · .3 type · .4 name · .5 mtu.
  // Fino al 2026-08-23 puntava alla .2, cioè vtpVlanState (1=operational), e quel «1»
  // letto come nome finiva in integration.vlanNames di OGNI VLAN di OGNI Cisco; a valle la
  // Panoramica lo confrontava col nome vero degli altri switch e dichiarava in conflitto il
  // fabric. Misurato sul banco: la .4 su SW-CORE risponde default/DATA/VOIP/SERVER/MGMT.
  // Stesso errore già visto sul trunk (SNMP-A2: .14/.15 → .13/.14).
  vtpVlanName:          '1.3.6.1.4.1.9.9.46.1.3.1.1.4',
  // vtpVlanState — una riga per ogni VLAN che lo switch HA (indice {domainIdx}.{vlanId}): serve a non scambiare per
  // esistenti le VLAN che un trunk si limita a permettere.
  vtpVlanState:         '1.3.6.1.4.1.9.9.46.1.3.1.1.2',
  vlanTrunkPortDynState:'1.3.6.1.4.1.9.9.46.1.6.1.1.13', // Cisco vlanTrunkPortDynamicState (col .13): stato CONFIGURATO del trunk (1=on, 2=off/access, 3=desirable, 4=auto, 5=onNoNegotiate)
  vlanTrunkPortStatus:  '1.3.6.1.4.1.9.9.46.1.6.1.1.14', // Cisco vlanTrunkPortDynamicStatus (col .14): stato OPERATIVO trunking (1=trunking, 2=notTrunking) — ATTENZIONE: su IOS virtuale può essere 1 anche su porte access
  vlanTrunkPortVlans:   '1.3.6.1.4.1.9.9.46.1.6.1.1.4',  // Cisco: bitmap VLAN 0-1023 abilitate sul trunk per ifIndex — senza @vlan community
  // le VLAN 1024-4095 dello stesso trunk stanno in altre tre colonne (.17-.19), 1024 per colonna
  vlanTrunkPortVlans2k: '1.3.6.1.4.1.9.9.46.1.6.1.1.17',
  vlanTrunkPortVlans3k: '1.3.6.1.4.1.9.9.46.1.6.1.1.18',
  vlanTrunkPortVlans4k: '1.3.6.1.4.1.9.9.46.1.6.1.1.19',
  // vlanTrunkPortNativeVlan (col .5): la NATIVA (untagged) di un trunk Cisco. Su IOS
  // non passa da dot1qPvid e vmVlan copre solo le porte access, quindi senza questa
  // colonna la nativa di OGNI trunk risultava 1 — vero per default, sbagliato ovunque
  // ci sia un `switchport trunk native vlan N`. Misurata: risponde già sul vIOS L2.
  vlanTrunkPortNative:  '1.3.6.1.4.1.9.9.46.1.6.1.1.5',
  // IEEE8023-LAG-MIB (corretto):
  //  dot3adAggPortListPorts     .1.2.840.10006.300.43.1.1.2.1.1
  //  dot3adAggPortAttachedAggID .1.2.840.10006.300.43.1.2.1.1.13
  //  dot3adAggPortActorOperState.1.2.840.10006.300.43.1.2.1.1.21
  aggMemberPorts: '1.2.840.10006.300.43.1.1.2.1.1', // L1: PortList bitmap per aggregatore
  lagAttached:    '1.2.840.10006.300.43.1.2.1.1.13', // L2: AttachedAggID per porta
  lagOperState:   '1.2.840.10006.300.43.1.2.1.1.21', // L2: ActorOperState bitmask (bit3=Sync)
  // ---- Mezzo fisico (MAU-MIB RFC 4836) ----------------------------------------
  mauType:        '1.3.6.1.2.1.26.2.1.1.3',  // ifMauType .{ifIndex} → OID del tipo MAU
  // ---- PoE (POWER-ETHERNET-MIB RFC 3621) --------------------------------------
  pethDetect:     '1.3.6.1.2.1.105.1.1.1.6', // pethPsePortDetectionStatus .{grp}.{port}
  pethClass:      '1.3.6.1.2.1.105.1.1.1.10',// pethPsePortPowerClassifications .{grp}.{port}
  // ---- Inventory hardware (ENTITY-MIB RFC 6933) ----------------------------
  entPhysicalDescr:       '1.3.6.1.2.1.47.1.1.1.1.2',
  entPhysicalClass:       '1.3.6.1.2.1.47.1.1.1.1.5',
  entPhysicalHardwareRev: '1.3.6.1.2.1.47.1.1.1.1.8',
  entPhysicalFirmwareRev: '1.3.6.1.2.1.47.1.1.1.1.9',
  entPhysicalSoftwareRev: '1.3.6.1.2.1.47.1.1.1.1.10',
  entPhysicalSerialNum:   '1.3.6.1.2.1.47.1.1.1.1.11',
  entPhysicalMfgName:     '1.3.6.1.2.1.47.1.1.1.1.12',
  entPhysicalModelName:   '1.3.6.1.2.1.47.1.1.1.1.13',
  entPhysicalAssetID:     '1.3.6.1.2.1.47.1.1.1.1.15',
  // ---- Spanning-tree (BRIDGE-MIB dot1dStp, RFC 4188) ---------------------------
  // IN CODA di proposito: `BASE_OIDS` si legge in ordine e il tetto wall-clock sacrifica
  // la coda, quindi sotto pressione e' la PRIMA cosa che si perde — e perderla vuol dire
  // «non letto», mai un dato inventato. Una sola subtree (scalari + tabella porte).
  // `dot1dBaseBridgeAddress` serve a una domanda sola: il MAC con cui la radice si
  // dichiara e' uno dei MIEI? (vedi extractStp).
  dot1dBaseAddr:          '1.3.6.1.2.1.17.1.1',
  dot1dStp:               '1.3.6.1.2.1.17.2',
};

const BASE_OIDS = Object.values(OID);
// Le quattro colonne delle VLAN permesse su un trunk Cisco, con la prima VLAN di ciascuna.
const TRUNK_VLAN_BLOCKS = [[OID.vlanTrunkPortVlans, 0], [OID.vlanTrunkPortVlans2k, 1024], [OID.vlanTrunkPortVlans3k, 2048], [OID.vlanTrunkPortVlans4k, 3072]];
const CISCO_ALL_VLANS = 500;   // oltre, un elenco di VLAN permesse su un trunk e' «tutte», non una scelta
// ifName (IF-MIB ifXTable, colonna 1): il nome dell'interfaccia dove `ifDescr` e' VUOTO (un FortiGate lo lascia
// a «» e mette «port1»…: senza, le porte uscivano come `if1…if4`, un nome inventato dal driver). ⚠️ NON sta in
// `OID`: tutto cio' che e' in `OID` lo cammina OGNI apparato, e aggiungere una subtree sposta il raggruppamento
// delle richieste sotto il tetto di tempo — misurato il 18/11/2026 su uno Zyxel reale, che per questo smetteva di
// saltare la subtree 802.3ad. Si legge in un passaggio a parte, SOLO se ifDescr manca (`_ifDescrMissing`).
const IFNAME_OID = '1.3.6.1.2.1.31.1.1.1.1';
// VLAN dove la tabella CORRENTE di Q-BRIDGE (`…17.7.1.4.2`) tace: la STATICA dello stesso Q-BRIDGE e, dove manca anche
// quella, la statica di IEEE8021-Q-BRIDGE-MIB (indice {componente, VLAN}: .3 nome · .4 egress · .6 untagged).
// ⚠️ Fuori da `OID` come `ifName`: passaggio a parte, SOLO dove servono (`_vlanMembershipSilent`).
const QSTATIC_EGRESS_OID   = '1.3.6.1.2.1.17.7.1.4.3.1.2';
const QSTATIC_UNTAGGED_OID = '1.3.6.1.2.1.17.7.1.4.3.1.4';
const IEEE_VLAN_STATIC_OID = '1.3.111.2.802.1.1.4.1.4.3.1';
// ENTITY-MIB entAliasMappingIdentifier: quale ifIndex sta su quale porta fisica dell'inventario. Anche questo fuori
// da `OID`: serve solo dove ci sono interfacce «non presenti» (`_needsPortAlias`).
const ENT_ALIAS_OID = '1.3.6.1.2.1.47.1.3.2.1.2';
// Le colonne d'IDENTITÀ hardware (ENTITY-MIB). Derivate dal nome, non elencate: una
// colonna nuova aggiunta alla tabella sopra entra da sola nel passaggio dedicato.
const ENTITY_BASES = Object.keys(OID).filter(k => k.startsWith('entPhysical')).map(k => OID[k]);
// L'APPARTENENZA ai LAG: ifStack (L0) e le tre colonne dell'802.3ad (L1 PortList, L2 AttachedAggID e
// ActorOperState). Un gruppo a parte, letto subito dopo l'identita' (v. `walkSession`): sul banco uno Zyxel
// con un LAG statico (LAG1 = porte 3+6) perdeva i membri perche' il tetto di tempo tagliava il fondo
// dell'elenco comune, dove le famiglie mute (VTP Cisco) avevano gia' consumato 12 s.
const LAG_BASES = [OID.ifStackStatus, OID.aggMemberPorts, OID.lagAttached, OID.lagOperState];

// ---- Printer-MIB (RFC 3805) + stato stampante (HOST-RESOURCES RFC 2790) ------
// Colonne usate da extractPrinter. DELIBERATAMENTE fuori da BASE_OIDS: gli stack
// SNMP leggeri delle stampanti (HP JetDirect) TRONCANO in modo non deterministico
// le colonne dei materiali sotto la walk concorrente multi-OID — verificato sul
// ferro reale (HP OfficeJet 8715): col poll completo i livelli/descrizioni/colore
// sparivano. Vanno lette in ISOLAMENTO (concorrenza 1) e SOLO sulle stampanti
// (cfg.printer), in un secondo passaggio dentro poll() → vedi PRINTER_BASES.
const PRT_OID = {
  prtSupplyColorant: '1.3.6.1.2.1.43.11.1.1.3.1', // prtMarkerSuppliesColorantIndex → colorante
  prtSupplyClass:    '1.3.6.1.2.1.43.11.1.1.4.1', // 3=consumato (toner/ink), 4=ricettacolo (scarico)
  prtSupplyType:     '1.3.6.1.2.1.43.11.1.1.5.1', // 3=toner, 4=wasteToner, 5=ink, 6=inkCartridge…
  prtSupplyDesc:     '1.3.6.1.2.1.43.11.1.1.6.1', // descrizione ("cyan ink HP F6U20A")
  prtSupplyMax:      '1.3.6.1.2.1.43.11.1.1.8.1', // capacità max (>0; -1=ignota, -2=illimitata)
  prtSupplyLevel:    '1.3.6.1.2.1.43.11.1.1.9.1', // livello attuale (-1/-2/-3 = valori speciali)
  prtColorantVal:    '1.3.6.1.2.1.43.12.1.1.4.1', // prtMarkerColorantValue ("cyan ink"…)
  prtLifeCount:      '1.3.6.1.2.1.43.10.2.1.4',   // prtMarkerLifeCount (contapagine totale)
  hrPrinterStatus:   '1.3.6.1.2.1.25.3.5.1.1',    // 1=other 2=unknown 3=idle 4=printing 5=warmup
  hrPrinterErr:      '1.3.6.1.2.1.25.3.5.1.2',    // hrPrinterDetectedErrorState (bitmap errori)
};

// Basi da walkare in ISOLAMENTO per le stampanti: la tabella supplies in UN
// solo walk (column-major, tutte le colonne) + colorante + contapagine + stato.
const PRINTER_BASES = [
  '1.3.6.1.2.1.43.11.1.1',   // prtMarkerSuppliesEntry (copre .3/.5/.6/.8/.9)
  PRT_OID.prtColorantVal,
  PRT_OID.prtLifeCount,
  PRT_OID.hrPrinterStatus,
  PRT_OID.hrPrinterErr,
];

// ---- HOST-RESOURCES-MIB (RFC 2790): CPU / RAM / dischi ----------------------
// Standard e source-agnostico (Linux/Windows/NAS/hypervisor). Fuori da BASE_OIDS:
// letto in un secondo passaggio SOLO sui device "compute" (cfg.hostResources) per
// non appesantire il poll della rete (switch/router non hanno una card CPU/RAM).
const HR_OID = {
  hrProcessorLoad: '1.3.6.1.2.1.25.3.3.1.2',  // load % per processore (0-100)
  hrStorageType:   '1.3.6.1.2.1.25.2.3.1.2',  // OID tipo: …25.2.1.{2=ram,3=virt,4=fixed,9=flash,10=net}
  hrStorageDescr:  '1.3.6.1.2.1.25.2.3.1.3',  // "Physical memory", "/", "/volume1"…
  hrStorageUnits:  '1.3.6.1.2.1.25.2.3.1.4',  // byte per unità di allocazione
  hrStorageSize:   '1.3.6.1.2.1.25.2.3.1.5',  // dimensione (in unità)
  hrStorageUsed:   '1.3.6.1.2.1.25.2.3.1.6',  // usato (in unità)
};
const HOSTRES_BASES = [
  HR_OID.hrProcessorLoad,
  '1.3.6.1.2.1.25.2.3.1',    // hrStorageEntry (copre .2/.3/.4/.5/.6 in un walk)
];

// ---- helpers ---------------------------------------------------------------

function vbVal(vb) { return vb.value; }

function bufToStr(v) {
  if (Buffer.isBuffer(v)) return v.toString('utf8').replace(/\0/g, '').trim();
  return String(v ?? '').trim();
}

function bufToInt(v) {
  if (Buffer.isBuffer(v)) {
    if (v.length === 1) return v[0];
    if (v.length === 2) return (v[0] << 8) | v[1];
    if (v.length === 4) return ((v[0] << 24) | (v[1] << 16) | (v[2] << 8) | v[3]) >>> 0;
    return parseInt(v.toString('utf8')) || 0;
  }
  return parseInt(v) || 0;
}

/**
 * Decodifica una PortList (OctetString bitmap IEEE 802.1D).
 * Byte 0 MSB = bridge port 1. Ritorna array di bridge port number (1-based).
 */
function decodePortList(buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0) return [];
  const ports = [];
  for (let i = 0; i < buf.length; i++) {
    for (let bit = 7; bit >= 0; bit--) {
      if (buf[i] & (1 << bit)) ports.push(i * 8 + (8 - bit));
    }
  }
  return ports;
}

function lastIdx(oid) {
  return parseInt(oid.split('.').at(-1));
}

/**
 * Ritorna true se il buffer è un MAC Ethernet reale (6 byte, almeno un byte ≠ 0).
 * Interfacce virtuali (loopback, tun, docker bridge senza HW) hanno MAC nullo o assente.
 */
function isRealMac(v) {
  if (!Buffer.isBuffer(v) || v.length !== 6) return false;
  return v.some(b => b !== 0);
}

function macToStr(v) {
  if (!Buffer.isBuffer(v) || v.length !== 6) return '';
  return Array.from(v).map(b => b.toString(16).padStart(2,'0')).join(':');
}

// Un MAC scritto per esteso, come lo scriverebbe una persona: «50:25:C2:00:29:00».
// Accettato anche senza gli zeri di riempimento («0:1a:2b:0:10:0» — e' la grafia
// con cui lo stampa net-snmp), e col trattino al posto dei due punti. Torna la
// forma canonica minuscola, oppure '' se non e' un MAC.
function macFromText(v) {
  const s = (typeof v === 'string' ? v : bufToStr(v)).trim();
  if (!/^[0-9a-f]{1,2}([:-][0-9a-f]{1,2}){5}$/i.test(s)) return '';
  return s.split(/[:-]/).map(x => x.toLowerCase().padStart(2, '0')).join(':');
}

// Un identificatore LLDP che il SOTTOTIPO dichiara essere un MAC. Lo standard dice
// sei ottetti grezzi, ma la codifica la sceglie l'AGENTE che interroghiamo, non chi
// annuncia: misurato in laboratorio il 2026-08-20, lo stesso chassis-id dello stesso
// switch Cisco arriva a sei ottetti se lo leggiamo dall'Arista e come testo di 17
// byte se lo leggiamo dal MikroTik (RouterOS CHR). Entrambe le forme sono lo stesso
// indirizzo, e vanno accettate entrambe: la regola «sei byte ⇒ e' un MAC» perdeva la
// seconda per intero, e con lei l'unica identita' del vicino che non cambia mai.
function lldpMac(v) {
  if (Buffer.isBuffer(v) && v.length === 6) return macToStr(v);
  return macFromText(v);
}

function _firstNonEmpty(...values) {
  for (const value of values) {
    const str = bufToStr(value);
    if (str) return str;
  }
  return '';
}

function _entityFieldFromOid(oid, base) {
  return oid.startsWith(base + '.') ? oid.slice(base.length + 1) : '';
}

function extractEntityInventory(vbs) {
  const rows = {};
  const fields = [
    { base: OID.entPhysicalDescr,       field: 'description', conv: bufToStr },
    { base: OID.entPhysicalClass,       field: 'class',       conv: bufToInt },
    { base: OID.entPhysicalHardwareRev, field: 'hardwareRev', conv: bufToStr },
    { base: OID.entPhysicalFirmwareRev, field: 'firmwareRev', conv: bufToStr },
    { base: OID.entPhysicalSoftwareRev, field: 'softwareRev', conv: bufToStr },
    { base: OID.entPhysicalSerialNum,   field: 'serialNumber',conv: bufToStr },
    { base: OID.entPhysicalMfgName,     field: 'brand',       conv: bufToStr },
    { base: OID.entPhysicalModelName,   field: 'model',       conv: bufToStr },
    { base: OID.entPhysicalAssetID,     field: 'assetTag',    conv: bufToStr },
  ];

  for (const [oid, val] of Object.entries(vbs || {})) {
    for (const item of fields) {
      const index = _entityFieldFromOid(oid, item.base);
      if (!index) continue;
      const parsed = item.conv(val);
      if (parsed === '' || parsed === 0) continue;
      (rows[index] ??= { index: parseInt(index.split('.')[0], 10) || 0 })[item.field] = parsed;
      break;
    }
  }

  const entries = Object.entries(rows)
    .map(([index, row]) => ({ ...row, index: row.index || parseInt(index.split('.')[0], 10) || 0 }))
    .filter(row => row.description || row.brand || row.model || row.serialNumber || row.firmwareRev || row.softwareRev || row.hardwareRev || row.assetTag)
    .sort((a, b) => {
      const aScore = _entityPriorityScore(a);
      const bScore = _entityPriorityScore(b);
      if (bScore !== aScore) return bScore - aScore;
      return (a.index || 0) - (b.index || 0);
    });

  const primary = entries[0] || null;
  if (!primary) return null;

  // GUARDIA WALK PARZIALE (fratello di SNMP-M2 sull'ifOperStatus). ENTITY-MIB si
  // percorre in ordine di INDICE, e su parecchi agenti il chassis ha un indice
  // altissimo mentre voci accessorie stanno in fondo alla scala: sul GS1900-24 lo
  // «Stack» e' l'indice 64, il chassis il 67.108.992. Se la walk si tronca — device
  // lento, rete occupata, budget esaurito — restano SOLO gli indici bassi, e il
  // punteggio incorona come apparato quello che e' rimasto.
  //
  // Il danno non e' un modello sbagliato: e' che a valle diventa «apparato
  // sostituito», cioe' un'accusa costruita su una lettura parziale. Qui non sappiamo
  // se manchino delle righe, ma sappiamo riconoscere la firma del caso: nessun
  // CHASSIS (class 3) e nessun MODULO (class 9) fra ciò che è arrivato. In quel caso
  // l'identita' non e' misurata — e «non risulta» e' una risposta, l'accusa no.
  //
  // Le classi 11 (stack) e 5 (slot/contenitore) non sono apparati: descrivono come
  // l'apparato e' organizzato, non che cosa e'. Da sole non fanno un'identita'.
  const CHASSIS = 3, MODULE = 9;
  if (!entries.some(e => e.class === CHASSIS || e.class === MODULE)) return null;

  const firmwareVer = _firstNonEmpty(primary.softwareRev, primary.firmwareRev, primary.hardwareRev);
  const inventory = {
    brand: primary.brand || '',
    model: primary.model || primary.description || '',
    serialNumber: primary.serialNumber || '',
    firmwareVer,
    hardwareRev: primary.hardwareRev || '',
    softwareRev: primary.softwareRev || '',
    assetTag: primary.assetTag || '',
    entityIndex: primary.index || 0,
    entityClass: primary.class || 0,
    source: 'ENTITY-MIB',
    entities: entries.slice(0, 24),
  };

  for (const key of Object.keys(inventory)) {
    if (inventory[key] === '' || inventory[key] === 0 || (Array.isArray(inventory[key]) && inventory[key].length === 0)) delete inventory[key];
  }
  return inventory;
}

/**
 * Formatta un valore TimeTicks (centesimi di secondo) in una stringa di uptime
 * compatta e neutra rispetto alla lingua (d/h/m, convenzione di settore).
 * Es. 12 giorni 4 ore 30 min → "12d 4h 30m".
 */
function _formatUptime(ticks) {
  let s = Math.floor((Number(ticks) || 0) / 100);
  const d = Math.floor(s / 86400); s -= d * 86400;
  const h = Math.floor(s / 3600);  s -= h * 3600;
  const m = Math.floor(s / 60);
  const parts = [];
  if (d) parts.push(`${d}d`);
  if (d || h) parts.push(`${h}h`);
  parts.push(`${m}m`);
  return parts.join(' ');
}

/**
 * Estrae gli scalari di sistema universali (sysDescr/sysContact/sysLocation/
 * sysUpTime) da una mappa di varbind. Pura: nessun side-effect, testabile.
 * Ritorna null se l'agente non espone nessuno di questi (così il chiamante
 * non salva un oggetto vuoto). v2c e v3 espongono gli STESSI OID.
 */
function extractSystem(vbs) {
  let descr = '', contact = '', location = '', upTicks = 0;
  for (const [oid, val] of Object.entries(vbs || {})) {
    if (!descr && oid.startsWith(OID.sysDescr + '.'))          descr    = bufToStr(val);
    else if (!contact && oid.startsWith(OID.sysContact + '.'))  contact  = bufToStr(val);
    else if (!location && oid.startsWith(OID.sysLocation + '.')) location = bufToStr(val);
    else if (!upTicks && oid.startsWith(OID.sysUpTime + '.'))   upTicks  = bufToInt(val);
  }
  const out = {};
  if (descr)    out.sysDescr    = descr;
  if (contact)  out.sysContact  = contact;
  if (location) out.sysLocation = location;
  if (upTicks > 0) {
    out.sysUpTimeTicks = upTicks;
    out.sysUpTimeText  = _formatUptime(upTicks);
  }
  return Object.keys(out).length ? out : null;
}

// ---- Spanning-tree (BRIDGE-MIB dot1dStp, RFC 4188) ------------------------
//
// Cosa si legge e con quale ambito: SEMPRE l'«albero predefinito» di chi risponde. Dove
// lo STP e' per-VLAN (Cisco PVST+) la community normale espone la sola VLAN 1; con
// RSTP vale per tutte; con MSTP e' l'istanza 0. L'ambito si dichiara, la modalita' non
// si indovina — e per lo stesso motivo qui NON si trae nessun verdetto.
//
// Il valore e' una lettura VALIDA o niente. Misurato sul banco (10/11/2026), lo
// standard da' una lettura buona solo su alcuni apparati; gli altri rispondono con
// segnaposto o spazzatura, e un segnaposto letto come dato direbbe cose false:
//   · Zyxel con STP spento: DesignatedRoot come TESTO di 19 caratteri, tutto a zero («0/00:00:…»),
//     costo 0 ma porta radice 28 (il testo da solo non e' un difetto: con lo STP acceso lo stesso
//     switch scrive una radice vera in testo, vedi `_stpBridgeIdBytes`; e' il MAC NULLO a scartarla);
//   · Aruba CX (OVA): radice che non e' nessun MAC dell'apparato pur con costo 0 e
//     porta radice 0;
//   · Cisco vIOS con i trunk senza VLAN 1: albero predefinito VUOTO ma STP acceso;
//   · controller wireless Cisco (vWLC, 15/11/2026): «radice = io» con costo 0 e porta radice 0, e il resto
//     torna (il MAC e' uno dei suoi) — ma MaxAge, HelloTime e ForwardDelay valgono ZERO. Un bridge che
//     esegue lo STP usa timer positivi, quindi la tabella e' un segnaposto.
// Quindi si scarta l'INTERA lettura (null = «non letto») se una sola di queste regole
// non torna. Mai una lettura a meta'.
// Una regola ha un'eccezione dimostrata (MSTP, 12/11/2026): «costo 0 ⇔ porta radice 0» cade per
// i non-radice dentro la regione della radice CIST — vedi il blocco in extractStp, che la ammette
// solo con la conferma della tabella porte.
//
// ⚠️ La priorita' letta contiene l'extended-system-id (802.1t): 32769 = 32768 + VLAN 1.
// Si separa in due campi, altrimenti «priorita' diversa dal default» scatterebbe su ogni Cisco.
// ⚠️ `dot1dBaseBridgeAddress` NON e' l'identita' del ponte: sul vIOS e' lo STESSO su tre
// switch diversi e diverso dal MAC con cui votano. Per questo «sono io la radice?» si
// chiede all'insieme dei MIEI MAC (base + ifPhysAddress di tutte le interfacce).
const _STP_BLOCKED = { 2: 'blocking', 6: 'broken' };

// BridgeId = priorita' (2 ottetti) + MAC (6). La forma della RFC sono 8 ottetti binari; alcuni agenti lo scrivono come
// TESTO, e lo stesso valore si legge allora in grafie diverse. Misurato su apparati veri (02/12/2026): uno Zyxel GS1900
// con lo STP acceso scrive «28672/xx:xx:xx:xx:xx:xx» negli scalari e «28672-XX.XX.XX.XX.XX.XX» nella tabella porte (lo
// STESSO switch, due grafie); nel corpus pubblico di LibreNMS un Ubiquiti EdgeSwitch «32768/18:E8:…» e due FS sedici
// cifre esadecimali («8000001e081042d2»). Si accettano solo queste forme, INTERE: priorita' decimale 0–65535 + sei
// ottetti di due cifre con UN separatore solo (tutti «:» o tutti «.»), oppure esattamente sedici cifre esadecimali.
// Tutto il resto — altre lunghezze, ottetti mancanti, separatori mescolati — non e' un BridgeId.
const _BRIDGE_ID_TEXT = /^(\d{1,5})[/-]([0-9a-f]{2})([:.])([0-9a-f]{2})\3([0-9a-f]{2})\3([0-9a-f]{2})\3([0-9a-f]{2})\3([0-9a-f]{2})$/i;
function _stpBridgeIdBytes(v) {
  if (Buffer.isBuffer(v) && v.length === 8) return v;
  if (!Buffer.isBuffer(v) && typeof v !== 'string') return null;
  const s = (Buffer.isBuffer(v) ? v.toString('latin1') : v).trim();
  const m = _BRIDGE_ID_TEXT.exec(s);
  if (m) {
    const prio = Number(m[1]);
    if (prio > 0xFFFF) return null;
    return Buffer.from([prio >> 8, prio & 0xff, ...[m[2], m[4], m[5], m[6], m[7], m[8]].map(h => parseInt(h, 16))]);
  }
  return /^[0-9a-f]{16}$/i.test(s) ? Buffer.from(s, 'hex') : null;
}
// Due BridgeId sono lo stesso se dicono la stessa priorita' e lo stesso MAC, in qualunque grafia: confrontare i byte
// grezzi direbbe «diversi» alle due grafie dello stesso Zyxel.
function _sameBridgeId(a, b) {
  const x = _stpBridgeIdBytes(a), y = _stpBridgeIdBytes(b);
  return !!(x && y && x.equals(y));
}

// I MIEI MAC: l'indirizzo base piu' quello di ogni interfaccia (il base NON e' l'identita': sul vIOS e' lo stesso su tre
// switch). Una sola definizione per i due lettori (standard e Aruba RPVST).
function _ownBridgeMacs(vbs, ifaces) {
  const own = new Set();
  const base = vbs && vbs[OID.dot1dBaseAddr + '.0'];
  if (isRealMac(base)) own.add(macToStr(base));
  else if (base !== undefined) {
    // Anche l'indirizzo base puo' arrivare come TESTO (lo Zyxel GS1900 del corpus LibreNMS: «bc:cf:4f:3e:48:2f»). Va
    // contato fra i miei: senza, uno switch che E' la radice e la scrive con quel MAC sembrerebbe un non-radice che
    // nomina se stesso come radice altrui — una lettura sbagliata, non una lettura persa.
    const t = macFromText(base);
    if (t && t !== '00:00:00:00:00:00') own.add(t);
  }
  for (const f of Object.values(ifaces || {})) if (isRealMac(f && f.macBuf)) own.add(macToStr(f.macBuf));
  return own;
}

function _stpBridgeId(v) {
  // MAC nullo: non e' un BridgeId (e' il segnaposto di uno STP spento, «0/00:00:00:00:00:00» sullo Zyxel).
  const b = _stpBridgeIdBytes(v);
  if (!b) return null;
  const mac = b.subarray(2);
  if (!mac.some(x => x !== 0)) return null;
  const raw = (b[0] << 8) | b[1];
  return { mac: macToStr(mac), priority: raw & 0xF000, sysId: raw & 0x0FFF };
}

/**
 * Estrae la lettura STP da una mappa di varbind. Pura/testabile.
 * Ritorna `null` se l'apparato non da' una lettura VALIDA («non letto»: puo' non essere
 * un bridge, avere lo STP spento o esporlo in un'altra MIB — non lo sappiamo e non lo diciamo).
 * `ctx` = { bpToIf: bridge-port→ifIndex, ifaces: ifIndex→{name, oper, macBuf}, rootRoleBps? }.
 * `rootRoleBps` = le porte del ponte che la tabella dei RUOLI del fornitore chiama «root» nell'albero che si sta
 * leggendo: e' la conferma per una porta radice che la tabella porte non elenca (Cisco in MST: la community normale
 * porta solo le porte della VLAN 1, e la porta radice puo' non essere fra quelle).
 */
function extractStp(vbs, ctx) {
  const bpToIf = (ctx && ctx.bpToIf) || {};
  const ifaces = (ctx && ctx.ifaces) || {};
  const rootRoleBps = (ctx && ctx.rootRoleBps) || new Set();
  const P = OID.dot1dStp + '.';
  const sc = {};      // scalari: <col>.0
  const port = {};    // dot1dStpPortEntry: 15.1.<col>.<bridge-port>
  let hasPortRows = false;
  for (const [oid, val] of Object.entries(vbs || {})) {
    if (!oid.startsWith(P)) continue;
    const x = oid.slice(P.length).split('.');
    if (x.length === 2 && x[1] === '0') sc[x[0]] = val;
    else if (x.length === 4 && x[0] === '15' && x[1] === '1') { (port[x[3]] ??= {})[x[2]] = val; hasPortRows = true; }
  }

  // I timer IN USO (MaxAge `.8`, HelloTime `.9`, ForwardDelay `.11`) di un bridge che esegue lo STP sono
  // positivi (802.1D: 6–40 s, 1–10 s, 4–30 s). Un valore presente e non positivo = nessuno STP in
  // esecuzione: segnaposto, qualunque cosa dicano gli altri scalari. Un timer NON pubblicato non e'
  // un'obiezione: molti agenti non lo espongono e la lettura si decide sul resto.
  for (const col of ['8', '9', '11']) {
    if (sc[col] !== undefined && !(bufToInt(sc[col]) > 0)) return null;
  }
  // Radice NON PUBBLICATA affatto (ne' radice, ne' costo, ne' porta radice) ma una porta che dichiara un blocco:
  // misurato il 03/12/2026 su un MikroTik RouterOS in RSTP, che di `dot1dStp` da' priorita' e tabella porte soltanto.
  // La porta bloccata si dice, con la radice «non letta»; senza blocchi resta «non letto», perche' da cosi' poco
  // «nessuna» non si puo' affermare. Una radice pubblicata e non credibile e' un'altra cosa: lettura scartata.
  if (['5', '6', '7'].every(col => sc[col] === undefined)) {
    const blocked = hasPortRows ? _stpBlockedPorts(port, bpToIf, ifaces) : null;
    return blocked && blocked.length ? { scope: 'default', rootUnread: true, blocked } : null;
  }
  const root = _stpBridgeId(sc['5']);
  if (!root) return null;
  if (sc['6'] === undefined || sc['7'] === undefined) return null;
  const cost = bufToInt(sc['6']);
  const rootBp = bufToInt(sc['7']);
  const own = _ownBridgeMacs(vbs, ifaces);

  // Radice ⇒ costo 0 E nessuna porta radice. Un costo senza porta (o il contrario) e' un segnaposto…
  // …con UNA eccezione, misurata il 12/11/2026 su un Cisco vIOS in MSTP: dentro la regione della radice
  // CIST il costo ESTERNO verso la radice e' 0 anche per chi NON e' radice, e la porta radice c'e'
  // (RootCost 0, RootPort 1, DesignatedRoot = un altro). Scartarla farebbe sparire ogni switch non
  // radice di una regione MST. Ma «costo 0 + porta radice» e' anche la firma di un segnaposto (Zyxel),
  // quindi la si accetta solo con la CONFERMA di una tabella diversa: la radice non e' un mio MAC
  // (altrimenti «sono la radice» e «ho una porta radice» si contraddicono) e la RIGA della porta radice
  // nella tabella porte nomina la stessa radice dello scalare. (Che la porta radice sia una porta del
  // bridge lo chiede, come per ogni non-radice, il ramo qui sotto.)
  // …e una seconda, misurata il 02/12/2026 su DUE Zyxel GS1900 radice (il 24 porte del banco di casa e il 48 porte
  // del corpus LibreNMS, firmware diversi): costo 0, radice = il MIO indirizzo, e una «porta radice» (28, 52) che sul
  // bridge NON ESISTE — nessuna riga nella tabella porte, nessuna corrispondenza bridge-port → ifIndex (lo stesso 28 lo
  // dichiara anche a STP spento). Un numero che non indica nessuna porta non contraddice «sono la radice»; lo si
  // ignora solo se la tabella porte lo CONFERMA: almeno una porta mi nomina radice E ponte designato, e nessuna
  // nomina un'altra radice. Una porta radice che ESISTE resta una contraddizione: lettura scartata.
  // La porta radice e' un NUMERO DI PORTA (`dot1dStpPort`), che nello standard e' anche l'indice della riga e la
  // chiave di `dot1dBasePort`. Un TP-Link JetStream (walk pubbliche di tre modelli, 03/12/2026) indicizza le due
  // tabelle con 49153 e seguenti e scrive il numero solo nella colonna 1: la porta radice «28» non si trovava e lo
  // switch risultava «non letto». Se come indice non esiste, si cerca la riga che porta quel numero in colonna 1 E
  // nomina la stessa radice dello scalare: una sola, altrimenti non si indovina.
  let rootIdx = rootBp;
  if (rootBp > 0 && !own.has(root.mac) && bpToIf[rootBp] === undefined && port[rootBp] === undefined) {
    const found = Object.keys(port).filter(k => port[k]['1'] !== undefined && bufToInt(port[k]['1']) === rootBp
      && port[k]['6'] !== undefined && _sameBridgeId(port[k]['6'], sc['5']));
    if (found.length === 1) rootIdx = Number(found[0]);
  }
  let costZeroWithRootPort = false;
  if ((cost === 0) !== (rootBp === 0)) {
    if (!(cost === 0 && rootBp > 0)) return null;
    if (own.has(root.mac)) {
      if (bpToIf[rootBp] !== undefined || port[rootBp] !== undefined) return null;
      const rows = Object.values(port);
      const meDesignated = rows.some(r => _sameBridgeId(r['6'], sc['5']) && _sameBridgeId(r['8'], sc['5']));
      const otherRoot = rows.some(r => _stpBridgeId(r['6']) && !_sameBridgeId(r['6'], sc['5']));
      if (!meDesignated || otherRoot) return null;
    } else {
      // La conferma e' la riga della porta radice; se la tabella porte non la elenca, il suo ruolo «root».
      // Una riga che c'e' e nomina un'ALTRA radice resta una contraddizione.
      const row = port[rootIdx];
      if (row ? !_sameBridgeId(row['6'], sc['5']) : !rootRoleBps.has(rootBp)) return null;
      costZeroWithRootPort = true;
    }
  }

  const out = { scope: 'default', rootMac: root.mac, rootPriority: root.priority, rootSysId: root.sysId, rootCost: cost };
  if (cost === 0 && !costZeroWithRootPort) {
    // «Sono io la radice»: il MAC dichiarato deve essere uno dei MIEI.
    if (!own.has(root.mac)) return null;
    out.isRoot = true;
  } else {
    // Non radice: la porta radice deve essere una porta del bridge che conosciamo. Se non ha un nome ma la tabella
    // dei ruoli la conferma radice, la si dice col suo numero di porta del ponte (`rootBridgePort`).
    const ix = bpToIf[rootIdx];
    out.isRoot = false;
    if (ix > 0) {
      out.rootPortIfIndex = ix;
      const nm = ifaces[ix] && ifaces[ix].name;
      if (nm) out.rootPortName = nm;
    } else {
      if (!rootRoleBps.has(rootBp)) return null;
      out.rootBridgePort = rootBp;
    }
  }

  if (sc['4'] !== undefined) out.topologyChanges = bufToInt(sc['4']);

  out.blocked = hasPortRows ? _stpBlockedPorts(port, bpToIf, ifaces) : null;
  return out;
}

// Porte bloccate della tabella porte: solo blocking/broken (listening/learning durano secondi: lampeggerebbero),
// solo se la porta ha link (una porta giu' non e' «bloccata», e' giu').
// `null` = NON SI SA, e «nessuna» e' un'affermazione che si fa solo su una tabella letta per intero.
// La walk puo' fermarsi a meta' (il tetto di tempo sacrifica la coda, e lo STP e' in coda) e il driver
// non riporta quante subtree sono fallite: lo si riconosce dalla FORMA del dato. Quindi null quando
//   · una porta ha righe ma non ha lo STATO (tabella tagliata dentro o prima della colonna 3);
//   · una porta in blocco non si sa nominare (dot1dBasePortIfIndex tagliata) o non se ne conosce il link
//     (ifOperStatus assente o `unknown(4)`: come per SNMP-M2, «non letto» non e' «giu'»).
// (E, dal chiamante, quando la tabella porte non c'e'.) Scartare in silenzio quelle porte direbbe «non e' bloccata»
// su una lettura che dice il contrario.
function _stpBlockedPorts(port, bpToIf, ifaces) {
  const blocked = [];
  for (const [bp, p] of Object.entries(port)) {
    if (p['3'] === undefined) return null;
    const state = _STP_BLOCKED[bufToInt(p['3'])];
    if (!state) continue;
    const ix = bpToIf[bp];
    if (!(ix > 0)) return null;
    const oper = ifaces[ix] && ifaces[ix].oper;
    if (!(oper > 0) || oper === 4) return null;
    if (oper !== 1) continue;   // giu', in prova, dormiente…: c'e' una risposta, ed e' «non ha link»
    blocked.push({ ifIndex: ix, name: ifaces[ix].name || '', state });
  }
  return blocked.sort((a, b) => a.ifIndex - b.ifIndex);
}

// ---- Spanning-tree: QUALE protocollo (la versione) ------------------------------------------------------------
//
// La lettura qui sopra dice CHI comanda l'albero; questa dice quale spanning-tree parla lo switch: STP classico
// (802.1D, 30–50 s per riprendersi), RSTP (802.1w, pochi secondi), MSTP (802.1s, piu' alberi per gruppi di VLAN) o
// una modalita' di fornitore (Cisco PVST+/Rapid-PVST+: un albero PER VLAN). E' la stessa scala di SNMP::Info/Netdisco:
//   1. il LETTORE DEL FORNITORE, dove esiste: dice la modalita' esatta, compreso il «per VLAN» che lo standard non sa
//      dire. Si cammina SOLO se l'enterprise del sysObjectID e' il suo (`STP_MODE_READERS`, costo zero sugli altri),
//      e si scrive SOLO da una cattura vera: oggi Cisco (`stpxSpanningTreeType` = 1 su tre vIOS del banco, 10/11/2026).
//   2. lo STANDARD: `dot1dStpVersion` (RSTP-MIB, RFC 4318, `dot1dStp.16`) — sta GIA' nella subtree camminata, nessuna
//      richiesta in piu'. L'RFC definisce stpCompatible(0) e rstp(2) e lascia aperti i valori futuri; 3 = MSTP e' la
//      codifica IEEE 802.1Q (`ieee8021SpanningTreeVersion` mstp(3)), la stessa che SNMP::Info usa per Extreme. Si
//      crede SOLO accanto a una lettura dell'albero VALIDA: il valore di fabbrica dell'oggetto e' `rstp`, e uno switch
//      con lo STP spento puo' rispondere «RSTP» lo stesso (il segnaposto ha gia' ingannato due volte: Zyxel, vWLC).
// ⚠️ Lo standard dice la FAMIGLIA del protocollo, non se l'apparato fa un albero per VLAN: SNMP::Info documenta un
// Aruba CX che dice «MSTP» (IEEE, valore 3) anche in RPVST. Per questo dallo standard NON si ricava l'ambito della
// lettura (resta «albero predefinito»): lo precisa solo un lettore di fornitore (lib/stp-mode.js).
// Un valore fuori dalla tabella, o che non e' un intero, non e' una versione: `null` («non letta»), mai un default.
const _STP_STD_VERSION = { 0: 'stp', 2: 'rstp', 3: 'mstp' };
// CISCO-STP-EXTENSIONS-MIB `stpxSpanningTreeType` (scalare, `.0`): «the actual mode of spanning tree protocol runs on
// the device». Valori dalla MIB del fornitore (netconfcentral, revisione 2013-03-07).
const CISCO_STPX_TYPE = '1.3.6.1.4.1.9.9.82.1.6.1';
const _CISCO_STP_MODE = { 1: 'pvst', 2: 'mistp', 3: 'mistp-pvst', 4: 'mst', 5: 'rapid-pvst' };

// Un INTEGER SNMP com'e' arrivato: numero intero, o buffer di 1/2/4 ottetti. Il resto (testo, buffer vuoto, null) NON
// e' un numero — `bufToInt` lo farebbe 0, e 0 qui vorrebbe dire «STP classico»: un valore inventato.
function _snmpInt(v) {
  if (typeof v === 'number') return Number.isInteger(v) ? v : null;
  if (Buffer.isBuffer(v) && (v.length === 1 || v.length === 2 || v.length === 4)) return bufToInt(v);
  return null;
}

// ---- Cisco: i ruoli di porta di OGNI albero (Rapid-PVST+ e MST) -------------------------------------------------
//
// Il problema (misurato sul banco il 03/12/2026, tre vIOS): la community normale porta la tabella porte della sola
// VLAN 1. In MST le porte della CIST erano 7 in console e 2 via SNMP (la scheda poteva dire «nessuna bloccata» senza
// aver guardato le altre), e uno switch non radice con la porta radice fuori dalla VLAN 1 non si leggeva affatto; in
// Rapid-PVST+ un blocco in un'altra VLAN non si vedeva. `stpxRSTPPortRoleTable` (CISCO-STP-EXTENSIONS-MIB) ha il
// ruolo di ogni porta in ogni albero, `<albero>.<porta del ponte>`: l'albero e' la VLAN in rapid-pvst e l'istanza in
// MST, e la tabella esiste SOLO in quelle due modalita'. Confrontata con la console nei due casi (MST: root e
// alternate; Rapid-PVST+ VLAN 99: 6 porte su 6). La porta del ponte non ha nome fuori dalla tabella `dot1dBasePort`
// della VLAN 1: un blocco su una porta cosi' si dice col suo numero, che e' quello di `show spanning-tree`.
// Le quattro tabelle delle porte tenute giu' da una protezione (BPDU incoerenti, root guard, loop guard) sono scritte
// dalla MIB del fornitore: sul banco erano vuote.
const CISCO_STP_PORT_ROLE = '1.3.6.1.4.1.9.9.82.1.12.2.1.3';     // stpxRSTPPortRoleValue: .<albero>.<porta del ponte>
const CISCO_STP_INCONSISTENT = '1.3.6.1.4.1.9.9.82.1.3.1.1.3';   // stpxInconsistentState (BITS): .<vlan>.<porta>
const CISCO_STP_MST_INCONSISTENT = '1.3.6.1.4.1.9.9.82.1.3.2.1.3'; // stpxMstInconsistencyState (BITS): .<istanza>.<porta>
const CISCO_STP_ROOT_INCONSISTENT = '1.3.6.1.4.1.9.9.82.1.5.2.1.3'; // stpxRootInconsistencyState (TruthValue)
const CISCO_STP_LOOP_INCONSISTENT = '1.3.6.1.4.1.9.9.82.1.8.2.1.3'; // stpxLoopInconsistencyState (TruthValue)
// Le basi in piu' (dopo la modalita'): se una non arriva intera, «nessuna bloccata» non si puo' dire.
const _CISCO_STP_TREE_BASES = [CISCO_STP_PORT_ROLE, CISCO_STP_INCONSISTENT, CISCO_STP_MST_INCONSISTENT,
  CISCO_STP_ROOT_INCONSISTENT, CISCO_STP_LOOP_INCONSISTENT];
const _CISCO_ROLE_ROOT = 2;
const _CISCO_ROLE_BLOCKED = [4, 5];   // alternate · backUp (1 disabled · 3 designated · 6 boundary · 7 master inoltrano o sono giu')

// Le porte tenute giu' da una protezione: [albero, porta, ragione].
function _ciscoInconsistentPorts(vbs) {
  const out = [];
  const put = (base, reasonOf) => {
    for (const [k, v] of Object.entries(_rowsUnder(vbs, base))) {
      const [tree, bp] = k.split('.').map(Number);
      const reason = reasonOf(v);
      if (reason && bp > 0) out.push([tree, bp, reason]);
    }
  };
  // BITS: typeInconsistent(0) = 0x80, pvidInconsistent(1) = 0x40 del primo ottetto.
  const bits = (v) => {
    const b = Buffer.isBuffer(v) && v.length ? v[0] : 0;
    return (b & 0x40) ? 'pvidInconsistent' : ((b & 0x80) ? 'typeInconsistent' : null);
  };
  put(CISCO_STP_INCONSISTENT, bits);
  put(CISCO_STP_MST_INCONSISTENT, bits);
  put(CISCO_STP_ROOT_INCONSISTENT, (v) => (_snmpInt(v) === 1 ? 'rootGuard' : null));
  put(CISCO_STP_LOOP_INCONSISTENT, (v) => (_snmpInt(v) === 1 ? 'loopInconsistent' : null));
  return out;
}

// L'albero di un Cisco in rapid-pvst o mst: la radice resta quella della tabella standard (VLAN 1 / istanza 0), le
// porte bloccate sono quelle di TUTTI gli alberi. `blockedTrees` dice che la lista li copre tutti.
function _ciscoRoleStp(vbs, ctx, mode) {
  const c = ctx || {};
  const kind = mode === 'mst' ? 'instance' : 'vlan';
  const rootTree = mode === 'mst' ? 0 : 1;
  const roles = Object.entries(_rowsUnder(vbs, CISCO_STP_PORT_ROLE))
    .map(([k, v]) => { const [tree, bp] = k.split('.').map(Number); return { tree, bp, role: _snmpInt(v) }; })
    .filter(r => r.bp > 0 && r.role !== null);
  const rootRoleBps = new Set(roles.filter(r => r.tree === rootTree && r.role === _CISCO_ROLE_ROOT).map(r => r.bp));
  const base = extractStp(vbs, { bpToIf: c.bpToIf, ifaces: c.ifaces, rootRoleBps });
  const failed = c.failed || new Set();

  // Senza i ruoli (tabella assente o arrivata a meta') resta la lettura standard. In Rapid-PVST+ il suo ambito e'
  // dichiarato («VLAN 1»); in MST no: ha visto solo le porte della VLAN 1, quindi «nessuna» non si dice.
  if (!roles.length || _CISCO_STP_TREE_BASES.some(b => failed.has(b))) {
    if (base && mode === 'mst' && Array.isArray(base.blocked) && !base.blocked.length) base.blocked = null;
    return base;
  }

  const bpToIf = c.bpToIf || {};
  const ifaces = c.ifaces || {};
  const found = new Map();   // "albero.porta" → riga
  const add = (tree, bp, state, reason) => {
    const b = { bridgePort: bp, state, [kind]: tree };
    const ix = bpToIf[bp];
    if (ix > 0) { b.ifIndex = ix; b.name = (ifaces[ix] && ifaces[ix].name) || ''; }
    if (reason) b.reason = reason;
    found.set(`${tree}.${bp}`, b);
  };
  for (const r of roles) if (_CISCO_ROLE_BLOCKED.includes(r.role)) add(r.tree, r.bp, 'blocking');
  for (const [tree, bp, reason] of _ciscoInconsistentPorts(vbs)) add(tree, bp, 'broken', reason);
  // La tabella standard vede anche un blocco che ruoli e protezioni non dicono (nel SUO albero).
  for (const b of (base && Array.isArray(base.blocked)) ? base.blocked : []) {
    if ([...found.values()].some(x => x[kind] === rootTree && x.ifIndex === b.ifIndex)) continue;
    found.set(`std.${b.ifIndex}`, { ifIndex: b.ifIndex, name: b.name, state: b.state, [kind]: rootTree });
  }

  // La radice della VLAN 1 / istanza 0 puo' non essere leggibile (nessuna porta in VLAN 1): le porte bloccate si dicono lo stesso.
  const stp = base ? { ...base } : { scope: 'default', rootUnread: true };
  stp.blocked = [...found.values()].sort((a, b) => a[kind] - b[kind] || (a.ifIndex || 0) - (b.ifIndex || 0) || (a.bridgePort || 0) - (b.bridgePort || 0));
  stp.blockedTrees = kind;
  return stp;
}

// Il lettore Cisco: la modalita' e, dove la MIB pubblica i ruoli (rapid-pvst, mst), l'albero completato con quelli.
function _extractCiscoStp(vbs, ctx) {
  const mode = _CISCO_STP_MODE[_snmpInt(vbs && vbs[CISCO_STPX_TYPE + '.0'])];
  if (!mode) return null;
  if (mode !== 'rapid-pvst' && mode !== 'mst') return { mode, source: 'cisco' };
  return { mode, source: 'cisco', override: true, stp: _ciscoRoleStp(vbs, ctx, mode) };
}

// ---- Aruba AOS-CX: MSTP o RPVST, e l'albero PER VLAN ----------------------------------------------------------
//
// Il problema (misurato sul banco il 12/11/2026, Aruba CX OVA 10.14): in RPVST la tabella STANDARD (`dot1dStp`) e' un
// ibrido — gli scalari di una VLAN, la tabella porte con porte di altre VLAN — e una porta che la console chiama
// «Alternate Blocking» vi risulta `forwarding`: la scheda diceva «nessuna porta bloccata» con una porta bloccata.
// Netdisco (SNMP::Info `Layer3/ArubaCX.pm`, scritto su AOS-CX 10.16) documenta la stessa cosa: in RPVST
// `dot1dStpPortState` tiene gli ultimi valori della modalita' MSTP. E la versione IEEE (`ieee8021SpanningTreeVersion`)
// vale 3 in TUTTE E DUE le modalita': non le distingue.
// Come le distingue Netdisco, e qui lo stesso: dal RUOLO di porta della CIST (IEEE8021-MSTP-MIB
// `ieee8021MstpCistPortRole`, root 1 · alternate 2 · designated 3 · backup 4). In MSTP almeno una porta ha un ruolo
// definito; in RPVST l'AOS-CX risponde 6 — fuori dalla MIB — su OGNI porta (anche in MSTP sulle porte giu': per
// questo si chiede almeno una porta su).
// In RPVST l'albero si legge dalla MIB dell'Aruba (`ARUBAWIRED-RPVST-MIB`, HPE 2020): una riga per VLAN (radice MAC e
// priorita', porta radice come ifIndex, costo, cambi di topologia, `RpvstAdminStatus`) e una per VLAN×porta (stato,
// ruolo), indicizzate VLAN poi ifIndex — nessun bridge-port da tradurre.
// ⚠️ Scritto dalla MIB e dalla logica di Netdisco: la cattura vera e' quella del banco (Aruba CX), da fare.
const ARUBA_RPVST = '1.3.6.1.4.1.47196.4.1.1.3.5.1';
const ARUBA_RPVST_VLAN = ARUBA_RPVST + '.2.1';        // arubaWiredRpvstVlanEntry: .<colonna>.<vlan>
const ARUBA_RPVST_PV_STATE = ARUBA_RPVST + '.4.1.7';  // arubaWiredRpvstPortVlanState: .<vlan>.<ifIndex>
const ARUBA_RPVST_PV_ROLE = ARUBA_RPVST + '.4.1.6';   // arubaWiredRpvstPortVlanRole:  .<vlan>.<ifIndex>
const IEEE_CIST_PORT_ROLE = '1.3.111.2.802.1.1.6.1.3.1.14';   // ieee8021MstpCistPortRole: .<componente>.<porta>
// Stati della MIB Aruba che NON inoltrano. 2/6 come nello standard; 7–10 sono blocchi di PROTEZIONE: si portano come
// «broken» (non e' un blocco ordinario, va guardata) e la ragione resta nell'elenco della scheda.
const _ARUBA_PV_BLOCKED = { 2: ['blocking'], 6: ['broken'], 7: ['broken', 'bpduError'], 8: ['broken', 'loopInconsistent'],
  9: ['broken', 'pvidInconsistent'], 10: ['broken', 'rootGuard'] };

// Righe `<prefisso>.<a>.<b>` → { "a.b": valore }; e le righe della tabella VLAN per colonna.
function _rowsUnder(vbs, prefix) {
  const out = {}; const P = prefix + '.';
  for (const [oid, v] of Object.entries(vbs || {})) if (oid.startsWith(P)) out[oid.slice(P.length)] = v;
  return out;
}

function _arubaRpvstTree(vbs, ctx, vlanRows, enabled) {
  const ifaces = ctx.ifaces || {};
  const own = ctx.own || new Set();
  const isUp = ctx.isUp || (() => null);
  const trees = [];
  for (const v of enabled) {
    const r = vlanRows[v];
    const mac = r['13'];
    const prio = _snmpInt(r['10']);
    const rootIx = _snmpInt(r['11']);
    const cost = _snmpInt(r['12']);
    // Una VLAN accesa senza una radice leggibile: la lettura non e' intera, e mezza lettura non si mostra.
    if (!isRealMac(mac) || prio === null || prio < 0 || prio > 0xFFFF || rootIx === null || cost === null) return null;
    // `arubaWiredRpvstVlanRootPriority` e' la priorita' PURA della radice, senza il numero di VLAN (misurato sul banco il
    // 02/12/2026: 32768 per la radice della VLAN 99, che nel suo BridgeId porta 32768+99). Niente sys-id: non lo dice.
    const t = { vlan: v, rootMac: macToStr(mac), rootPriority: prio & 0xF000, rootCost: cost };
    if (own.has(t.rootMac)) {
      if (rootIx !== 0) return null;   // «sono la radice» e «ho una porta radice» si contraddicono (come nello standard)
      t.isRoot = true;
    } else {
      if (!(rootIx > 0) || !ifaces[rootIx]) return null;
      t.isRoot = false;
      t.rootPortIfIndex = rootIx;
      if (ifaces[rootIx].name) t.rootPortName = ifaces[rootIx].name;
    }
    const tc = _snmpInt(r['16']);
    if (tc !== null) t.topologyChanges = tc;
    trees.push(t);
  }
  const out = { scope: 'per-vlan', trees, blocked: null };
  // Porte bloccate, VLAN per VLAN. «Nessuna» si dice solo di tabelle lette per intero; si camminano nell'ordine
  // VLAN → stato → ruolo, cosi' un taglio si vede: un ruolo senza il suo stato = la colonna degli stati si e' fermata;
  // uno stato di una VLAN che la tabella VLAN non ha = la tabella VLAN si e' fermata; una VLAN accesa senza righe = idem.
  const states = _rowsUnder(vbs, ARUBA_RPVST_PV_STATE);
  const roles = _rowsUnder(vbs, ARUBA_RPVST_PV_ROLE);
  for (const k of Object.keys(roles)) if (states[k] === undefined) return out;
  const seenVlans = new Set();
  for (const k of Object.keys(states)) {
    const v = Number(k.split('.')[0]);
    if (!vlanRows[v]) return out;
    seenVlans.add(v);
  }
  if (enabled.some(v => !seenVlans.has(v))) return out;
  const blocked = [];
  for (const [k, raw] of Object.entries(states)) {
    const [v, ix] = k.split('.').map(Number);
    if (!enabled.includes(v)) continue;
    const st = _ARUBA_PV_BLOCKED[_snmpInt(raw)];
    if (!st) continue;
    if (!(ix > 0) || !ifaces[ix]) return out;   // un blocco che non sappiamo nominare: «non lette»
    const up = isUp(ix);
    if (up === null) return out;                // il link non si sa: «non lette», non «nessuna»
    if (!up) continue;                          // giu': non e' «bloccata», e' giu'
    const b = { ifIndex: ix, name: ifaces[ix].name || '', state: st[0], vlan: v };
    if (st[1]) b.reason = st[1];
    blocked.push(b);
  }
  blocked.sort((a, b) => a.vlan - b.vlan || a.ifIndex - b.ifIndex);
  out.blocked = blocked;
  return out;
}

// Il lettore Aruba: la MODALITA' (e, in RPVST, l'albero per VLAN che SOSTITUISCE quello standard, che li' e' vecchio).
// `{ mode, source, override?, stp? }`: `override` = la lettura standard non vale per questo apparato e `stp` la sostituisce
// (anche con null, «non letto»).
function _extractArubaStp(vbs, ctx) {
  const c = ctx || {};
  // Ruoli della CIST, nel componente piu' basso.
  const roleRows = _rowsUnder(vbs, IEEE_CIST_PORT_ROLE);
  let comp = null;
  for (const k of Object.keys(roleRows)) { const n = Number(k.split('.')[0]); if (comp === null || n < comp) comp = n; }
  const roles = {};
  for (const [k, v] of Object.entries(roleRows)) { const [cc, p] = k.split('.').map(Number); if (cc === comp) roles[p] = _snmpInt(v); }
  const roleVals = Object.values(roles);
  // Tabella VLAN dell'RPVST.
  const vlanRows = {};
  for (const [k, v] of Object.entries(_rowsUnder(vbs, ARUBA_RPVST_VLAN))) {
    const [col, vlan] = k.split('.');
    if (vlan !== undefined) (vlanRows[Number(vlan)] ??= {})[col] = v;
  }
  const enabled = Object.keys(vlanRows).map(Number).filter(v => _snmpInt(vlanRows[v]['7']) === 1).sort((a, b) => a - b);

  if (roleVals.some(r => r >= 1 && r <= 4)) return { mode: 'aruba-mstp', source: 'aruba' };
  const anyUp = Object.keys(roles).some(p => c.isUp && c.isUp(Number(p)) === true);
  if (roleVals.length && roleVals.every(r => r === 6) && anyUp && enabled.length) {
    return { mode: 'aruba-rpvst', source: 'aruba', override: true, stp: _arubaRpvstTree(vbs, c, vlanRows, enabled) };
  }
  // Modalita' non riconosciuta, ma VLAN con l'RPVST acceso: la tabella standard puo' essere quella vecchia → non si crede.
  if (enabled.length) return { mode: null, source: 'aruba', override: true, stp: null };
  return null;
}

const STP_MODE_READERS = [
  // La modalita' per prima: se il tempo finisce, quella almeno c'e'.
  { enterprise: '9', bases: [CISCO_STPX_TYPE, ..._CISCO_STP_TREE_BASES], extract: _extractCiscoStp },
  // Ordine voluto (v. `_arubaRpvstTree`): VLAN, stati, ruoli per VLAN, ruoli della CIST.
  { enterprise: '47196', bases: [ARUBA_RPVST_VLAN, ARUBA_RPVST_PV_STATE, ARUBA_RPVST_PV_ROLE, IEEE_CIST_PORT_ROLE], extract: _extractArubaStp },
];
function _stpModeReaderFor(vbs) {
  const e = _enterpriseOf(vbs);
  return e ? (STP_MODE_READERS.find(r => r.enterprise === e) || null) : null;
}
// Le basi del passaggio «STP del fornitore» per questo apparato: quelle del lettore del SUO fornitore, o nessuna. Il gate
// e' l'enterprise del sysObjectID (gia' letto nella walk di base): senza sysObjectID non si chiede niente a nessuno.
function _stpModeBases(vbs) {
  const r = _stpModeReaderFor(vbs);
  return r ? r.bases.slice() : [];
}
// La lettura del fornitore (modalita', ed eventualmente l'albero che sostituisce lo standard), o null.
function extractStpVendor(vbs, ctx) {
  const r = _stpModeReaderFor(vbs);
  return r ? r.extract(vbs, ctx) : null;
}

/**
 * La versione dello spanning-tree: `{ mode, source }` o `null` («non letta»). Pura/testabile.
 * `mode` ∈ stp · rstp · mstp (standard) · pvst · rapid-pvst · mst · mistp · mistp-pvst (Cisco) · aruba-mstp · aruba-rpvst;
 * `source` = standard | cisco | aruba. `stp` = la lettura dell'albero: lo standard si crede solo accanto a una lettura
 * valida. `vendor` = la lettura del fornitore gia' fatta (`extractStpVendor`); se manca la si fa qui.
 */
function extractStpMode(vbs, stp, vendor) {
  const v = vendor !== undefined ? vendor : extractStpVendor(vbs);
  if (v && v.mode) return { mode: v.mode, source: v.source };
  // Il fornitore tace (lettore assente, o la sua walk non e' arrivata): lo standard, con la sua cautela.
  if (!stp || stp.scope !== 'default' || stp.rootUnread) return null;   // senza radice l'albero non e' una lettura valida
  const mode = _STP_STD_VERSION[_snmpInt(vbs && vbs[OID.dot1dStp + '.16.0'])];
  return mode ? { mode, source: 'standard' } : null;
}

// ---- Cluster HA letto dal dispositivo (lettori per fornitore) -------------------------------------
//
// Non esiste un OID STANDARD che dica «questo apparato fa parte di un cluster con QUESTI membri»: il
// VRRP-MIB (RFC 6527) descrive i gruppi di indirizzi virtuali, non le unita'. Ogni fornitore pubblica la
// sua tabella, quindi un lettore per enterprise — e SOLO quello dell'enterprise che il sysObjectID
// dichiara viene camminato: sugli altri apparati il costo e' zero (una famiglia muta costa due timeout,
// vedi i tetti di walkSession). Un lettore si scrive da una cattura VERA, mai dalla documentazione: oggi
// c'e' solo quello del cluster FGCP di Fortinet (provato su due FortiGate-VM 7.0.3, 15/11/2026).
//
// Come per lo STP, la lettura e' VALIDA per intero o `null`: «non letto» non vuol dire «non e' in un
// cluster». Il risultato e' una EVIDENZA da cui proporre la coppia — non la dichiarazione dell'utente.
// ⚠️ Sul cluster di FortiGate si legge dall'indirizzo del cluster: risponde il primario e la sua tabella
// elenca TUTTE le unita' (il secondario, da solo, non risponde sulle interfacce dati).
const FORTINET_HA_BASE = '1.3.6.1.4.1.12356.101.13';       // fgHaInfo
const _FGCP_MODE = { 2: 'active-active', 3: 'active-passive' };   // 1 = standalone: non e' un cluster

// Testo stampabile non vuoto, o '' (mai un valore a meta'). `spaces` = ammessi gli spazi (un nome si', una serie no).
function _stpText(v, max, spaces) {
  if (!Buffer.isBuffer(v) && typeof v !== 'string') return '';
  const s = (Buffer.isBuffer(v) ? v.toString('latin1') : v).trim();
  if (!s || s.length > max) return '';
  return (spaces ? /^[\x20-\x7e]+$/ : /^[\x21-\x7e]+$/).test(s) ? s : '';
}

function _extractFortinetCluster(vbs) {
  const P = FORTINET_HA_BASE + '.';
  const sc = {};      // scalari: 1.<oggetto>.0 (modo `.1`, nome del gruppo `.7`)
  const rows = {};    // fgHaStatsEntry: 2.1.1.<colonna>.<riga>
  for (const [oid, val] of Object.entries(vbs || {})) {
    if (!oid.startsWith(P)) continue;
    const x = oid.slice(P.length).split('.');
    if (x.length === 3 && x[0] === '1' && x[2] === '0') sc[x[1]] = val;
    else if (x.length === 5 && x[0] === '2' && x[1] === '1' && x[2] === '1') (rows[x[4]] ??= {})[x[3]] = val;
  }
  const mode = sc['1'] === undefined ? null : _FGCP_MODE[bufToInt(sc['1'])];
  if (!mode) return null;
  const members = [];
  const primaries = new Set();
  const seen = new Set();
  for (const idx of Object.keys(rows).sort((a, b) => a - b)) {
    const r = rows[idx];
    const serial = _stpText(r['2'], 32, false);
    if (!serial || seen.has(serial)) return null;      // una riga senza serie valida, o ripetuta: la tabella e' guasta
    seen.add(serial);
    const m = { serial };
    const name = _stpText(r['11'], 64, true);
    if (name) m.name = name;
    const sync = r['12'] === undefined ? null : bufToInt(r['12']);
    m.inSync = sync === 1 ? true : sync === 0 ? false : null;
    const prim = _stpText(r['16'], 32, false);
    if (prim) primaries.add(prim);
    members.push(m);
  }
  if (!members.length) return null;
  // Il primario e' quello che TUTTE le righe nominano e che e' fra i membri letti. Righe discordi, o una
  // serie che nessun membro ha: non si sa — mai il primo che capita.
  const only = primaries.size === 1 ? [...primaries][0] : null;
  const primarySerial = only && seen.has(only) ? only : null;
  for (const m of members) m.primary = primarySerial ? m.serial === primarySerial : null;
  const out = { kind: 'fortinet-fgcp', mode };
  const group = _stpText(sc['7'], 64, true);
  if (group) out.group = group;
  if (primarySerial) out.primarySerial = primarySerial;
  out.members = members;
  return out;
}

const CLUSTER_READERS = [
  { enterprise: '12356', base: FORTINET_HA_BASE, extract: _extractFortinetCluster },
];

// L'enterprise (PEN) del sysObjectID letto nella walk di base: `1.3.6.1.4.1.<PEN>.…`.
function _enterpriseOf(vbs) {
  const v = vbs && vbs[`${OID.sysObjectID}.0`];
  return typeof v === 'string' ? _basePen(v) : null;
}
// L'enterprise (PEN) a cui APPARTIENE una base: `1.3.6.1.4.1.<PEN>.…`, o null per le MIB standard
// (mib-2, IEEE, …) — le MIB standard le implementa chiunque e non hanno proprietario.
const _ENTERPRISE_OID_RE = /^1\.3\.6\.1\.4\.1\.(\d+)(?:\.|$)/;
function _basePen(base) {
  const m = _ENTERPRISE_OID_RE.exec(String(base || ''));
  return m ? m[1] : null;
}
// Va letta questa base da un apparato di enterprise `agentPen`? Le MIB di UN fornitore si leggono dove
// l'apparato dice di essere di quel fornitore: la regola e' derivata dall'OID stesso (nessun elenco di
// marche) e vale per qualunque famiglia proprietaria aggiunta domani. Costruita sull'ASSENZA di
// prova contraria: se il sysObjectID non c'e' o non ha la forma enterprise (`agentPen` null), non si
// salta niente — una lettura non si perde per mancanza di evidenza. Stesso criterio dei lettori HA
// (`_clusterReaderFor`), dalla parte opposta: la' si legge SOLO se il PEN combacia, qui si salta SOLO se
// e' un altro. Misurato su uno Zyxel (PEN 890) che non risponde alle MIB Cisco: 30 s → vedi CHANGELOG.
function _baseApplies(base, agentPen) {
  const owner = _basePen(base);
  return !owner || !agentPen || owner === String(agentPen);
}
function _clusterReaderFor(vbs) {
  const e = _enterpriseOf(vbs);
  return e ? (CLUSTER_READERS.find(r => r.enterprise === e) || null) : null;
}
/** Lettura valida del cluster HA, o `null` («non letto»). Pura/testabile. */
function extractCluster(vbs) {
  const r = _clusterReaderFor(vbs);
  return r ? r.extract(vbs) : null;
}

// ---- Printer-MIB ----------------------------------------------------------
const _PRT_STATUS ={ 1: 'other', 2: 'unknown', 3: 'idle', 4: 'printing', 5: 'warmup' };
const _PRT_TYPE   = { 3: 'toner', 4: 'wasteToner', 5: 'ink', 6: 'inkCartridge', 8: 'opc',
                      9: 'developer', 10: 'fuserOil', 21: 'wasteInk' };

// Deriva la chiave colore (cyan/magenta/yellow/black/other) dal nome colorante
// o dalla descrizione. Brand-agnostico; la UI mappa la chiave allo swatch.
function _supplyColorKey(label) {
  const s = String(label || '').toLowerCase();
  if (/black|nero|\bk\b/.test(s))   return 'black';
  if (/cyan|ciano/.test(s))         return 'cyan';
  if (/magenta/.test(s))            return 'magenta';
  if (/yellow|giallo/.test(s))      return 'yellow';
  return 'other';
}

/**
 * Estrae i dati Printer-MIB (materiali di consumo + contapagine + stato) da una
 * mappa di varbind. Pura/testabile. Ritorna null se l'agente non è una stampante
 * (nessun supply, nessun contapagine, nessuno stato) → niente card sui non-printer.
 * % toner = livello / capacità-max (entrambi >0); i valori speciali (-1 ignoto,
 * -2 illimitato, -3 "resta qualcosa") lasciano pct assente.
 */
function extractPrinter(vbs) {
  const sup = {};        // supplyIdx → { desc, type, cls, colorantIdx, max, level }
  const colorants = {};  // colorantIdx → nome
  let pageCount = 0, status = 0, hasError = false;

  for (const [oid, val] of Object.entries(vbs || {})) {
    if (oid.startsWith(PRT_OID.prtSupplyDesc + '.'))          (sup[lastIdx(oid)] ??= {}).desc        = bufToStr(val);
    else if (oid.startsWith(PRT_OID.prtSupplyType + '.'))     (sup[lastIdx(oid)] ??= {}).type        = bufToInt(val);
    else if (oid.startsWith(PRT_OID.prtSupplyClass + '.'))    (sup[lastIdx(oid)] ??= {}).cls         = bufToInt(val);
    else if (oid.startsWith(PRT_OID.prtSupplyColorant + '.')) (sup[lastIdx(oid)] ??= {}).colorantIdx = bufToInt(val);
    else if (oid.startsWith(PRT_OID.prtSupplyMax + '.'))      (sup[lastIdx(oid)] ??= {}).max         = bufToInt(val);
    else if (oid.startsWith(PRT_OID.prtSupplyLevel + '.'))    (sup[lastIdx(oid)] ??= {}).level       = bufToInt(val);
    else if (oid.startsWith(PRT_OID.prtColorantVal + '.'))    colorants[lastIdx(oid)]                = bufToStr(val);
    else if (oid.startsWith(PRT_OID.prtLifeCount + '.'))      { if (!pageCount) pageCount = bufToInt(val); }
    else if (oid.startsWith(PRT_OID.hrPrinterStatus + '.'))   { if (!status) status = bufToInt(val); }
    else if (oid.startsWith(PRT_OID.hrPrinterErr + '.'))      { if (Buffer.isBuffer(val) && val.some(b => b !== 0)) hasError = true; }
  }

  const supplies = Object.entries(sup).map(([idx, r]) => {
    const colorant = (r.colorantIdx && colorants[r.colorantIdx]) || '';
    const label = colorant || r.desc || `Supply ${idx}`;
    const max = Number(r.max), level = Number(r.level);
    const o = { index: parseInt(idx, 10) || 0, name: label, color: _supplyColorKey(label || r.desc) };
    if (r.desc && r.desc !== label) o.desc = r.desc;
    if (max > 0 && level >= 0) o.pct = Math.round((level / max) * 100);
    if (Number.isFinite(level)) o.level = level;
    if (Number.isFinite(max))   o.max = max;
    if (_PRT_TYPE[r.type])      o.type = _PRT_TYPE[r.type];
    if (r.type === 4 || r.cls === 4) o.isWaste = true;
    return o;
  }).sort((a, b) => a.index - b.index);

  const out = {};
  if (supplies.length) out.supplies = supplies;
  if (pageCount > 0)   out.pageCount = pageCount;
  if (status > 0)      out.status = _PRT_STATUS[status] || 'other';
  if (hasError)        out.hasError = true;
  return (supplies.length || pageCount > 0 || status > 0) ? out : null;
}

// ---- HOST-RESOURCES -------------------------------------------------------
const _HR_STORAGE = { 1: 'other', 2: 'ram', 3: 'virtualMemory', 4: 'fixedDisk',
                      5: 'removableDisk', 6: 'floppyDisk', 7: 'compactDisc',
                      8: 'ramDisk', 9: 'flashMemory', 10: 'networkDisk' };
// Pseudo-filesystem da scartare (tmpfs/kernel) — rumore su Linux/NAS.
const _HR_PSEUDO_RE = /^\/(dev|sys|proc|run|tmp)(\/|$)/i;
// ⚠️ C'e' chi chiama i volumi VERI col loro dispositivo (IBM AIX: `/dev/hd4`, `/dev/datalv`) e con la regola sopra non
// ne restava nessuno. Si riconosce da cosa MANCA: fra le righe non c'e' la radice `/`, che chi nomina per punto di
// montaggio elenca sempre. Li' sotto `/dev` si scartano solo i montaggi finti noti. Dove la radice c'e' non cambia
// niente — un NAS ha finti volumi sotto `/dev` (`/dev/virtualization`, 1 TB vuoto: visto dal vivo il 03/12/2026).
const _HR_PSEUDO_DEVICE_NAMES_RE = /^\/(?:dev(?:\/?$|\/(?:shm|fd|pts|hugepages|mqueue)(?:\/|$))|(?:sys|proc|run|tmp)(?:\/|$))/i;
// Le righe di memoria che il sistema si riprende quando serve: cache e buffer. Linux/net-snmp le chiama «Memory
// buffers» e «Cached memory», altri agenti «… (Buffers)» e «… (Cache)». HOST-RESOURCES non ha un tipo per dirlo:
// resta il nome.
const _HR_RECLAIM_RE = /^(memory buffers|cached memory)$|\((buffers|cache)\)$/i;

// `a` è prefisso-di-path di `b` (o viceversa)? Per de-duplicare bind-mount e
// sottovolumi (es. /volume1 ⊃ /volume1/@docker). La root "/" non assorbe nulla.
function _isPathPrefix(a, b) {
  if (!a || !b) return false;
  const [s, l] = a.length <= b.length ? [a, b] : [b, a];
  if (l === s) return true;
  if (s === '/') return false;
  return l.startsWith(s + '/');
}

/**
 * Estrae CPU (media hrProcessorLoad), RAM e dischi (hrStorageTable) da una mappa
 * di varbind. Pura/testabile. Ritorna null se l'agente non espone HOST-RESOURCES.
 * Filtra le pseudo-fs e de-duplica i bind-mount/sottovolumi; % = usato/dimensione.
 */
function extractHostResources(vbs) {
  const cpu = [];
  const st = {};   // storageIdx → { typeCode, descr, units, size, used }
  for (const [oid, val] of Object.entries(vbs || {})) {
    if (oid.startsWith(HR_OID.hrProcessorLoad + '.')) { const n = bufToInt(val); if (n >= 0 && n <= 100) cpu.push(n); }
    else if (oid.startsWith(HR_OID.hrStorageType + '.'))  (st[lastIdx(oid)] ??= {}).typeCode = parseInt(String(bufToStr(val)).split('.').pop(), 10) || 0;
    else if (oid.startsWith(HR_OID.hrStorageDescr + '.')) (st[lastIdx(oid)] ??= {}).descr = bufToStr(val);
    else if (oid.startsWith(HR_OID.hrStorageUnits + '.')) (st[lastIdx(oid)] ??= {}).units = bufToInt(val);
    else if (oid.startsWith(HR_OID.hrStorageSize + '.'))  (st[lastIdx(oid)] ??= {}).size  = bufToInt(val);
    else if (oid.startsWith(HR_OID.hrStorageUsed + '.'))  (st[lastIdx(oid)] ??= {}).used  = bufToInt(val);
  }
  const rows = Object.values(st);

  // RAM (type 2) — prima riga utile. `hrStorageUsed` della memoria fisica conta anche cache e buffer, che il sistema
  // libera quando serve: mostrarli come occupati dava per quasi pieno un NAS al 29% (misurato il 03/12/2026, e 14
  // walk pubbliche con server e NAS Linux). Dove l'agente li pubblica a parte, si tolgono.
  let ram = null;
  const ramRow = rows.find(r => r.typeCode === 2 && r.size > 0 && !_HR_RECLAIM_RE.test(r.descr || ''));
  if (ramRow) {
    const u = ramRow.units || 1;
    let used = ramRow.used * u;
    const reclaim = rows.filter(r => _HR_RECLAIM_RE.test(r.descr || ''))
      .reduce((sum, r) => sum + (r.used > 0 ? r.used * (r.units || 1) : 0), 0);
    if (reclaim <= used) used -= reclaim;   // piu' cache che memoria usata: le righe non parlano di questa, si lascia
    ram = { pct: Math.round((used / (ramRow.size * u)) * 100),
            usedBytes: used, totalBytes: ramRow.size * u };
  }

  // Volumi (fixedDisk/flash/networkDisk), senza pseudo-fs, dedup bind-mount.
  const pseudo = rows.some(r => r.descr === '/') ? _HR_PSEUDO_RE : _HR_PSEUDO_DEVICE_NAMES_RE;
  let vols = rows.filter(r => [4, 9, 10].includes(r.typeCode) && r.size > 0 && !pseudo.test(r.descr || ''));
  vols.sort((a, b) => (a.descr || '').length - (b.descr || '').length); // i genitori prima
  vols = vols.filter((r, i) => !vols.some((o, j) =>
    j < i && o.size === r.size && o.used === r.used && _isPathPrefix(o.descr, r.descr)));
  const volumes = vols.map(r => {
    const u = r.units || 1;
    return { name: r.descr || '?', kind: _HR_STORAGE[r.typeCode] || 'disk',
             pct: Math.round((r.used / r.size) * 100),
             usedBytes: r.used * u, totalBytes: r.size * u };
  }).sort((a, b) => b.totalBytes - a.totalBytes).slice(0, 6);

  const out = {};
  if (cpu.length) { out.cpuLoad = Math.round(cpu.reduce((a, b) => a + b, 0) / cpu.length); out.cpuCores = cpu.length; }
  if (ram) out.ram = ram;
  if (volumes.length) out.volumes = volumes;
  return (out.cpuLoad !== undefined || out.ram || out.volumes) ? out : null;
}

function _entityPriorityScore(row) {
  let score = 0;
  if (row.class === 3) score += 100;      // chassis
  else if (row.class === 9) score += 75;  // module
  else if (row.class === 10) score += 70; // port/module-like on some agents
  else if (row.class === 1) score += 45;  // other
  if (row.brand) score += 12;
  if (row.model) score += 12;
  if (row.serialNumber) score += 10;
  if (row.softwareRev || row.firmwareRev) score += 8;
  if (row.description && !/power supply|fan|sensor|transceiver|sfp|slot|port/i.test(row.description)) score += 4;
  return score;
}

// Questa interfaccia è un AGGREGATORE? La domanda si fa in tre punti — chi legge
// ifStackTable, il cross-check di AttachedAggID e la classificazione finale — e
// fino al 24/09 ognuno rispondeva a modo suo: i primi due chiedevano ifType=161,
// il terzo accettava anche il 53 con un nome da bundle. Due risposte diverse alla
// stessa domanda sullo stesso apparato, e su Cisco vinceva la più stretta:
// `Port-channel1` entrava in `lags[]` e i suoi membri restavano senza `lagId` —
// un LAG senza membri, cioè nessun LAG. Misurato sul banco: i tre vIOS pubblicano
// l'appartenenza in ifStackTable (Po1 ← Gi0/1, Gi0/2) e nient'altro — né 802.3ad,
// né PAgP, né CISCO-LAG-MIB; l'Arista, che dichiara 161, funzionava già.
// RFC 2863: 161 = ieee8023adLag e da solo basta. Il 53 = propVirtual è generico
// (ci finiscono SVI, tunnel, interfacce di servizio), quindi conta solo col NOME —
// che qui non si enumera: lo riconosce `_ifNameMeta` (Po/Port-channel/LAG/Trk/
// ae/bond/Eth-Trunk/BAGG/reth…), l'unico elenco del progetto.
// Virtuale DAL NOME: il nome dell'interfaccia o, dove il nome e' stato preso da ifName perche' l'ifDescr si ripeteva, anche l'ifDescr di prima.
function _virtualByName(f) {
  return VIRTUAL_IF_RE.test(String((f && f.name) || '').toLowerCase()) || VIRTUAL_IF_RE.test(String((f && f.descr) || '').toLowerCase());
}

function _isAggregator(f) {
  const t = (f && f.type) || 0;
  if (t === 161) return true;
  return t === 53 && !!_ifNameMeta((f && f.name) || '').lagToken;
}

function logicalLagIdFromName(name) {
  const m = String(name || '').trim().match(/^(?:port-?channel|po|lag|trk|eth-?trunk|bundle-?ether|bridge-?aggregation|bond|ae|reth|bagg)\s*[-_/]?\s*(\d+)$/i);
  if (!m) return 0;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Nomi di interfacce virtuale/software noti.
 * Usato come fallback quando il MAC non è disponibile o il vendor
 * assegna MAC reali anche alle interfacce bridge (es. Docker su Linux).
 */
// ⚠️ `virtual` non è un token Linux come gli altri: è la parola con cui un
// apparato DICE di sé che quell'interfaccia non è una porta. Mancava, e la lista
// — tutta di scuola container/Linux — la lasciava passare: un controller wireless
// Cisco espone «Virtual Interface» come ifType 117 con lo stesso MAC della porta
// vera, e l'apparato risultava a due porte invece che a una (misurato sul banco).
// Ancorata a `^`: una porta fisica che nomina «virtual» a metà frase resta una porta.
// ⚠️ `sit`, `tun`, `tap`, `gre`, `wg` sono anche l'inizio di parole che si scrivono su una porta: «SITE-LAN», la porta
// LAN accesa di un apparato, spariva perche' comincia per `sit` (confronto su walk pubbliche, 03/12/2026). Linux le
// scrive con un numero o un separatore dopo (`sit0`, `tun0`, `gretap0`, `wg-vpn`), mai con un'altra lettera; fa eccezione
// il `tap` di OpenStack, seguito dall'inizio dell'UUID della porta (`tap5a1b2c3d-4e`).
const VIRTUAL_IF_RE = /^(docker|br-|veth|virbr|virtual|dummy|ip6tnl|ovs|lxc|lxd|flannel|cni|calic|weave|cilium|vlan|macvlan|ipvlan|(?:sit|tun|tunl|tunnel|tap|gre|gretap|wg)(?![a-z])|tap[0-9a-f]{8}-)/;

// Le interfacce che l'inventario hardware mette su una porta: `entAliasMappingIdentifier` lega ogni porta fisica
// (`entPhysicalClass` = port, 10) al suo ifIndex. `null` = non basta per giudicare: nessuna porta, o anche una sola
// porta senza il suo ifIndex.
function _entityPortIfIndexes(vbs) {
  const C = OID.entPhysicalClass + '.', A = ENT_ALIAS_OID + '.';
  const ports = new Set(), mapped = new Set(), seen = new Set();
  for (const [oid, val] of Object.entries(vbs || {})) if (oid.startsWith(C) && bufToInt(val) === 10) ports.add(oid.slice(C.length));
  if (!ports.size) return null;
  for (const [oid, val] of Object.entries(vbs)) {
    if (!oid.startsWith(A)) continue;
    const entity = oid.slice(A.length).split('.')[0];
    const m = /^\.?1\.3\.6\.1\.2\.1\.2\.2\.1\.1\.(\d+)$/.exec(String(val));
    if (m && ports.has(entity)) { mapped.add(Number(m[1])); seen.add(entity); }
  }
  return seen.size === ports.size ? mapped : null;
}

// Serve la tabella degli alias? Solo con almeno un'interfaccia «non presente» E porte nell'inventario.
function _needsPortAlias(vbs) {
  let absent = false, ports = false;
  for (const [oid, val] of Object.entries(vbs || {})) {
    if (!absent && oid.startsWith(OID.ifOperStatus + '.')) absent = bufToInt(val) === 6;
    else if (!ports && oid.startsWith(OID.entPhysicalClass + '.')) ports = bufToInt(val) === 10;
    if (absent && ports) return true;
  }
  return false;
}

// Un bridge che non ha ancora detto chi sta in quale VLAN: niente tabella corrente e niente porte nella statica.
function _vlanMembershipSilent(vbs) {
  let bridge = false;
  for (const [oid, val] of Object.entries(vbs || {})) {
    if (oid.startsWith(OID.dot1qVlanEgressPorts + '.')) return false;
    if (oid.startsWith(QSTATIC_EGRESS_OID + '.') && decodePortList(val).length) return false;
    if (!bridge && oid.startsWith(OID.bridgePortIf + '.')) bridge = true;
  }
  return bridge;
}

// ---- walk ------------------------------------------------------------------

async function walkSession(session, opts = {}) {
  const result = {};
  // Fail-fast: interroga prima il solo sysName come test di raggiungibilità.
  // Se non risponde, il device è giù → esci subito (evita di attendere il
  // timeout di tutte le altre walk, che con la concorrenza limitata si
  // sommerebbero in sequenza allungando enormemente l'attesa su host morti).
  // sysObjectID (a CHI appartiene l'apparato: serve a scegliere le famiglie da leggere, v. `_baseApplies`) si legge subito dopo, in testa
  // alla prima ondata in parallelo.
  // Le basi che NON sono state lette per intero (timeout, walk interrotta, saltate dal tetto di tempo): chi classifica le interfacce deve sapere
  // se la tabella che gli manca e' VUOTA (l'agente non la ha) o TAGLIATA (non si sa). Non e' un varbind: sta sul risultato, non enumerabile.
  const failed = new Set();
  Object.defineProperty(result, '__failedBases', { value: failed, enumerable: false });
  // sysName viaggia DA SOLO: e' il test di raggiungibilita', e non deve dipendere da cio' che gli viaggia accanto. Un host morto costa come prima.
  await _runWalks(session, [OID.sysName], result, 'SNMP', 1);
  const hasSysName = Object.keys(result).some(oid => oid.startsWith(OID.sysName + '.'));
  if (!hasSysName) {
    // SNMPv3: se la scoperta del motore (senza credenziali) ha avuto risposta, l'apparato C'E' e rifiuta le credenziali — la probe lo sa gia'
    // (`needsCredentials`), la lettura no: con la passphrase sbagliata diceva «host irraggiungibile» (smoke 18/12: Net-SNMP, utente o password
    // sbagliati) e chi sbaglia una passphrase vedeva un apparato spento. Ora lo dice.
    if (_v3RemoteEngineDiscovered(session)) {
      throw new Error('SNMPv3: l\'apparato risponde ma rifiuta le credenziali (utente, livello di sicurezza, protocolli o passphrase)');
    }
    // v1/v2c: una community sbagliata e un host spento sono identici dal filo (l'agente tace in tutti e due i casi). Non si finge di saperlo: si
    // dicono tutte e due le possibilita'.
    throw new Error('Host irraggiungibile o SNMP non risponde (sysName non risponde): se l\'apparato e\' acceso, controlla la community o le credenziali');
  }
  // Un'ondata. Se l'agente resta sordo dopo un gruppo tutto in timeout (v. `_isSeqAgent`) si aspetta che torni; se torna, la sessione e' in
  // serie, il budget riparte (quello speso finora era a vuoto) e cio' che l'ondata ha perso si rilegge una walk alla volta.
  const _span = opts.deadline ? Math.max(0, opts.deadline - Date.now()) : 0;
  let deadline = opts.deadline || 0;
  const _third = () => (deadline ? Math.min(deadline, Date.now() + Math.ceil((deadline - Date.now()) / 3)) : 0);
  const _alive = () => _agentAlive(session, OID.sysName, 'SNMP');
  const _wave = async (bases, label, sub, extra) => {
    const st = { deaf: false };
    await _runWalks(session, bases, result, label, WALK_CONCURRENCY, { deadline: sub ? _third() : deadline, failed, liveness: _alive, state: st });
    if (!st.deaf || !(await _awaitDeafAgent(session, OID.sysName, label))) return;
    if (_span) deadline = Date.now() + _span;
    const again = bases.concat(extra || []).filter(b => failed.has(b));
    for (const b of again) failed.delete(b);
    await _runWalks(session, again, result, label, 1, { deadline: sub ? _third() : deadline, failed });
  };
  // L'IDENTITÀ (ENTITY-MIB) si legge PRIMA di tutto il resto, in un passaggio suo.
  // Prima stava in coda alla tabella OID, e la coda è esattamente ciò che il tetto
  // wall-clock sacrifica: misurato su uno switch Zyxel GS1900, dove le famiglie che
  // l'agente non implementa (VTP Cisco, LACP IEEE) non rispondono «non esiste» ma
  // restano MUTE, due timeout ciascuna, e a 25 s le subtree rimaste venivano saltate.
  // Il poll riusciva senza identità — e marca/modello/matricola/firmware svuotati a
  // mano non tornavano più a ogni Sync. La stessa tabella, letta da sola, costa pochi
  // ms. Un sotto-budget (un terzo di quello che resta) impedisce il caso opposto: un
  // agente muto proprio sull'ENTITY-MIB non deve affamare le interfacce.
  await _wave([OID.sysObjectID].concat(ENTITY_BASES), 'SNMP-ENT', true);
  const agentPen = _enterpriseOf(result);
  // L'APPARTENENZA ai LAG (ifStack + 802.3ad) si legge SUBITO DOPO, nello stesso modo e per la stessa
  // ragione: stava nel fondo dell'elenco comune, e il fondo e' cio' che il tetto di tempo sacrifica.
  // Misurato il 18/11/2026 su uno Zyxel GS1900 con un LAG STATICO (LAG1 = porte 3+6): le tre subtree
  // Cisco VTP, che quell'agente non implementa, restano mute (12 s), l'ultimo gruppo — con l'802.3ad —
  // parte a 19 s e il tetto di 25 s lo taglia: 0 varbind su 6 giri, le porte 3 e 6 senza LAG. Letto da
  // solo, risponde in un attimo. Sotto-budget di un terzo di quel che resta, come l'identita': un agente
  // muto sull'802.3ad non deve affamare le interfacce.
  await _wave(LAG_BASES, 'SNMP-LAG', true, ENTITY_BASES);
  // Device raggiungibile: interroga il resto degli OID a concorrenza limitata,
  // così non si sommerge l'agente SNMP (root-cause del troncamento delle walk).
  // Deadline (opzionale): stesso guard-rail della walk vicini per un device che
  // risponde a sysName ma poi va in timeout sulle tabelle — ritorna il parziale.
  // Le famiglie proprietarie di un ALTRO fornitore non si chiedono (v. `_baseApplies`): su un agente che
  // non le implementa e non risponde ne' «non esiste» ne' altro, ognuna costa quattro timeout.
  const rest = BASE_OIDS.filter(b => b !== OID.sysName && b !== OID.sysObjectID && !ENTITY_BASES.includes(b) && !LAG_BASES.includes(b) && _baseApplies(b, agentPen));
  await _wave(rest, 'SNMP', false, LAG_BASES.concat(ENTITY_BASES));
  return result;
}

// ---- data extraction -------------------------------------------------------

// IPv6 PROPRIO del device dalla ipAddressTable (IP-MIB 4.34): l'indirizzo è nell'
// INDICE OID {addrType, addrLen, byte…}. Raccoglie i soli IPv6 (addrType=2, len=16)
// e lascia a pickBestIp6 la scelta (no link-local, stabile > privacy, global > ULA).
// Condiviso da extractData (poll) ed extractNeighbors (crawl). Vendor-neutral.
function _ownIp6FromVbs(vbs) {
  const own = [];
  for (const oid of Object.keys(vbs || {})) {
    if (!oid.startsWith(OID.ipAddrIfIndex + '.')) continue;
    const parts = oid.slice(OID.ipAddrIfIndex.length + 1).split('.');
    if (parts.length < 2) continue;
    if (parseInt(parts[0], 10) !== 2 || parseInt(parts[1], 10) !== 16) continue; // solo IPv6
    const bytes = parts.slice(2, 2 + 16).map(n => parseInt(n, 10));
    if (bytes.length !== 16 || bytes.some(b => !Number.isFinite(b) || b < 0 || b > 255)) continue;
    const ip6 = bytesToIpv6(bytes);
    if (ip6) own.push(ip6);
  }
  return pickBestIp6(own);
}

// IPv4 PROPRI del device dalle due tabelle standard: la storica (ipAdEntTable,
// RFC 1213: INDICE = A.B.C.D) e la moderna (ipAddressTable, IP-MIB: INDICE =
// addrType.addrLen.byte..., IPv4 = 1.4.a.b.c.d). Lista piatta e deduplicata, per
// fondere le NIC dello STESSO apparato in discovery (lib/host-merge.js, chiave
// own-ip): se il device autorevole elenca fra i suoi indirizzi anche quello di
// una NIC rimasta MUTA allo scan, sono lo stesso box. Loopback e 0.0.0.0 esclusi
// (non identificano una NIC). Puro, vendor-neutral.
function _ownIp4FromVbs(vbs) {
  const ips = [], seen = new Set();
  for (const oid of Object.keys(vbs || {})) {
    const a = _ipv4FromAddrOid(oid);
    if (_isUsableOwnIp4(a) && !seen.has(a)) { seen.add(a); ips.push(a); }
  }
  return ips;
}

// L'IPv4 che un OID di tabella-indirizzi INDICIZZA, o '' — da ipAdEntTable
// (RFC 1213: indice = A.B.C.D) o da ipAddressTable (IP-MIB: indice =
// addrType.addrLen.byte, IPv4 = 1.4.a.b.c.d). UNA definizione sola: il poll
// (port.ip) e deviceIps (own-ip) leggevano l'indice in DUE punti e sono
// divergiuti — un backslash perso in una copia rendeva muto port.ip.
function _ipv4FromAddrOid(oid) {
  if (oid.startsWith(OID.ipAdEntIfIndex + '.')) {
    const a = oid.slice(OID.ipAdEntIfIndex.length + 1);
    return /^\d+\.\d+\.\d+\.\d+$/.test(a) ? a : '';
  }
  if (oid.startsWith(OID.ipAddrIfIndex + '.')) {
    const p = oid.slice(OID.ipAddrIfIndex.length + 1).split('.');
    return (p.length === 6 && p[0] === '1' && p[1] === '4') ? p.slice(2).join('.') : '';
  }
  return '';
}

// Un IPv4 e' un'IDENTITA' d'interfaccia utilizzabile? No per loopback, 0.0.0.0,
// link-local (169.254/16) e broadcast (ultimo ottetto 255: net-snmp su Linux li
// ELENCA nella ipAdEntTable — misurato su una Synology — e un broadcast non
// identifica una NIC ne' e' l'indirizzo di servizio di una porta).
function _isUsableOwnIp4(a) {
  return /^\d+\.\d+\.\d+\.\d+$/.test(a) && !a.startsWith('127.') && !a.startsWith('169.254.') && a !== '0.0.0.0' && !a.endsWith('.255');
}

function extractData(vbs, opts) {
  const ifaces = {};
  const bpToIf = {};
  let hostname  = '';

  // tabelle scalari per interfaccia
  const tables = [
    { base: OID.ifDescr,       field: 'name',    conv: bufToStr },
    { base: OID.ifType,        field: 'type',    conv: bufToInt },
    { base: OID.ifPhysAddress, field: 'macBuf',  conv: v => v },   // raw buffer per isRealMac()
    { base: OID.ifAdminStatus, field: 'admin',   conv: bufToInt },
    { base: OID.ifOperStatus,  field: 'oper',    conv: bufToInt },
    { base: OID.ifSpeed,       field: 'speed',
      conv: v => { const s = bufToInt(v); return s >= 0xFFFFFFFF ? 0 : Math.round(s / 1_000_000); } },
    { base: OID.ifHighSpeed,   field: 'hispeed', conv: bufToInt },
    { base: OID.ifAlias,       field: 'alias',   conv: bufToStr },
    { base: IFNAME_OID,        field: 'ifname',  conv: bufToStr },   // solo ripiego di `name`: v. la normalizzazione piu' sotto
  ];

  // Per-port VLAN membership (trunk detection)
  const portEgress   = {};
  const portUntagged = {};
  // Le due fonti di ripiego (statica Q-BRIDGE e IEEE8021-Q-BRIDGE): vlanId → bitmap, usate solo se la corrente tace.
  let sawCurrentEgress = false;
  const qStatic = { egress: {}, untagged: {} };
  const ieee    = { egress: {}, untagged: {}, names: {}, components: new Set() };
  // PVID raw: bridgePort → vlanId — risolto dopo che bpToIf è completo
  const rawPvid = {};
  // vmVlan raw: ifIndex → vlanId (Cisco CISCO-VLAN-MEMBERSHIP-MIB) — fallback VLAN
  // access dove dot1qPvid non espone la VLAN reale (es. vIOS). Indicizzato per ifIndex.
  const rawVmVlan = {};
  const vlanOfRoutedIf = {};   // ifIndex → VLAN DICHIARATA (cviRoutedVlanIfIndex); null = due VLAN in contraddizione
  const parentOfRoutedIf = {}; // ifIndex → porta FISICA dichiarata dalla stessa riga
  const stackLower = {};       // ifIndex → ifIndex su cui poggia (ifStackTable)
  // ifIndex delle interfacce che POSSIEDONO un indirizzo IP proprio. È un
  // INDIZIO di livello 3, non una prova: qualsiasi host ne ha uno. Le SVI e le
  // loopback ci finiscono dentro anch'esse — giusto così, non sono porte fisiche
  // e non diventano porte del documento.
  const ownsIp = new Set();
  const ipByIfIndex = {};  // ifIndex -> indirizzo IPv4 PROPRIO dell'interfaccia (per port.ip)
  // Tutti gli ID VLAN definiti sullo switch (da OID key dot1qVlanEgressPorts.{vlanId})
  // — include anche VLAN senza porte assegnate (bitmap vuota)
  const allVlanIds = new Set();
  const vtpExisting = new Set();   // le VLAN che uno switch Cisco dice di avere (vtpVlanState)
  // Cisco VTP trunk port table (fallback per Q-BRIDGE vuoto senza @vlan community)
  const ciscoDynState    = {}; // ifIdx → number: 1=on, 2=off/access, 3=desirable, 4=auto, 5=onNoNeg
  const ciscoTrunkActive = {}; // ifIdx → boolean: true=trunking (operativo) — su IOS virtuale può essere true anche per porte access!
  const ciscoTrunkNative = {}; // ifIdx → number: VLAN nativa DICHIARATA del trunk (col .5)
  const ciscoTrunkVlans  = {}; // ifIdx → Set<vlanId> (VLAN abilitate sul trunk)

  // MAU type (RFC 4836): ifIndex → last OID suffix (encodes physical medium)
  const mauTypes = {}; // e.g. mauTypes[3] = 14 → dot3MauType100BaseTX
  // PoE (RFC 3621): "grp.portIdx" suffix → { status, class }
  const poeMap   = {};
  // Nomi VLAN grezzi (dot1qVlanStaticName + vtpVlanName) indicizzati per VlanIndex.
  // Tenuti a parte: si emettono SOLO per le VLAN REALI (in vlansOut), MAI le 1023
  // pre-create dal dominio VTP Cisco — stessa ragione per cui non entrano in allVlanIds.
  const vlanNameByVid = {};

  // ---- Singolo passo su tutti i VarBind -------------------------------------
  // Sostituisce 11 iterazioni separate:
  //   hostname (×1) + tabelle scalari (×7) + bridgePortIf (×1)
  //   + dot1qPvid (×1) + VLAN bitmaps egress/untagged (×1)
  // I livelli LAG (L0/L1/L2) rimangono passi separati poiché condizionali
  // e richiedono ifaces già popolato.
  // --------------------------------------------------------------------------
  for (const [oid, val] of Object.entries(vbs)) {
    // sysName — prendiamo il primo match
    if (!hostname && oid.startsWith(OID.sysName + '.')) {
      hostname = bufToStr(val); continue;
    }

    // tabelle scalari per-interfaccia (uscita anticipata al primo match)
    let hit = false;
    for (const t of tables) {
      if (oid.startsWith(t.base + '.')) {
        const idx = lastIdx(oid);
        (ifaces[idx] ??= {})[t.field] = t.conv(val);
        hit = true; break;
      }
    }
    if (hit) continue;

    // bridge port → ifIndex
    if (oid.startsWith(OID.bridgePortIf + '.')) {
      bpToIf[lastIdx(oid)] = bufToInt(val); continue;
    }

    // PVID — raccolto raw, risolto dopo (bpToIf potrebbe non essere ancora completo).
    // ⚠️ Qui c'era un `|| 1`. `bufToInt` rende 0 quando la decodifica non riesce, e quello
    // zero diventava un PVID 1 che a valle nessuno sa piu' distinguere da una lettura
    // riuscita. Ma `dot1qPvid` e' un `VlanIndex` (RFC 4363) e lo 0 non gli e' permesso: uno
    // zero li' e' un errore di DECODIFICA, non una porta sulla VLAN 1 — e la differenza pesa,
    // perche' su un apparato che commuta VLAN il PVID ha TITOLO e quel «1» poteva scavalcare
    // la rete DICHIARATA. Fuori range non si registra niente: l'assenza e' la risposta onesta,
    // e il ripiego vmVlan puo' ancora riempirla. Stesso controllo di `cviRoutedVlan` piu' sotto.
    if (oid.startsWith(OID.dot1qPvid + '.')) {
      const pvid = bufToInt(val);
      if (pvid >= 1 && pvid <= 4094) rawPvid[lastIdx(oid)] = pvid;
      continue;
    }

    // vmVlan (Cisco) — VLAN access indicizzata direttamente per ifIndex; raccolta raw,
    // applicata dopo come FALLBACK dove il PVID standard non da' la VLAN reale.
    if (oid.startsWith(OID.vmVlan + '.')) {
      rawVmVlan[lastIdx(oid)] = bufToInt(val); continue;
    }

    // Interfacce che POSSIEDONO un indirizzo → instradano, non commutano.
    // Due tabelle standard perché i vendor ne popolano una o l'altra: la storica
    // (RFC 1213, indice = i 4 byte IPv4, valore = ifIndex) e la moderna (IP-MIB,
    // indice = tipo.lunghezza.byte…, valore = ifIndex). Qui interessa SOLO il
    // valore — quale interfaccia — non l'indirizzo, che ha già i suoi lettori.
    if (oid.startsWith(OID.ipAdEntIfIndex + '.')) {
      const ifIdx = bufToInt(val);
      if (ifIdx > 0) {
        ownsIp.add(ifIdx);
        // L'indirizzo IPv4 e' l'INDICE dell'OID (RFC 1213): A.B.C.D. Va alla porta
        // (port.ip), agganciata all'interfaccia CORRETTA per ifIndex — chi possiede
        // l'indirizzo lo DICE l'apparato, non un'euristica. Primo per ifIndex;
        // loopback/0.0.0.0 esclusi (non sono l'indirizzo di servizio dell'interfaccia).
        const a = oid.slice(OID.ipAdEntIfIndex.length + 1);
        if (!ipByIfIndex[ifIdx] && _isUsableOwnIp4(a)) ipByIfIndex[ifIdx] = a;
      }
      continue;
    }
    if (oid.startsWith(OID.ipAddrIfIndex + '.')) {
      const ifIdx = bufToInt(val);
      if (ifIdx > 0) {
        ownsIp.add(ifIdx);
        // ipAddressTable (IP-MIB): indice = addrType.addrLen.byte… Per l'IPv4
        // (addrType 1, addrLen 4) l'indirizzo sono i 4 byte finali. L'IPv6 proprio
        // lo estrae `_ownIp6FromVbs`; qui solo il fallback IPv4 per port.ip.
        const idx = oid.slice(OID.ipAddrIfIndex.length + 1).split('.');
        if (!ipByIfIndex[ifIdx] && idx.length === 6 && idx[0] === '1' && idx[1] === '4') {
          const a = idx.slice(2).join('.');
          if (_isUsableOwnIp4(a)) ipByIfIndex[ifIdx] = a;
        }
      }
      continue;   // l'IPv6 proprio lo estrae `_ownIp6FromVbs`, che rilegge i varbind per conto suo
    }

    // cviRoutedVlanIfIndex — INDEX { cviVlanId, cviPhysicalIfIndex }, valore = ifIndex
    // che ROUTA quella VLAN. Si legge nel verso opposto al solito: dall'ifIndex si
    // ricava sia la VLAN (primo componente) sia la porta FISICA su cui vive
    // (secondo componente, InterfaceIndexOrZero: 0 = non dichiarata).
    if (oid.startsWith(OID.cviRoutedVlan + '.')) {
      const idx    = oid.slice(OID.cviRoutedVlan.length + 1).split('.');
      const vlanId = parseInt(idx[0], 10);
      const physIf = parseInt(idx[1], 10) || 0;
      const ifIdx  = bufToInt(val);
      if (vlanId >= 1 && vlanId <= 4094 && ifIdx > 0) {
        // ⚠️ La MIB avverte che più righe possono riferirsi alla stessa interfaccia.
        // Se ne dichiarano VLAN DIVERSE, tenere l'ultima letta farebbe dipendere il
        // documento dall'ordine della walk: due dichiarazioni in contraddizione non
        // fanno una misura, e `null` qui significa «non si sa», non «nessuna».
        if (vlanOfRoutedIf[ifIdx] === undefined) vlanOfRoutedIf[ifIdx] = vlanId;
        else if (vlanOfRoutedIf[ifIdx] !== vlanId) vlanOfRoutedIf[ifIdx] = null;
        if (physIf > 0 && parentOfRoutedIf[ifIdx] === undefined) parentOfRoutedIf[ifIdx] = physIf;
      }
      continue;
    }

    // VLAN egress / untagged bitmaps (trunk detection)
    const isEg = oid.startsWith(OID.dot1qVlanEgressPorts + '.');
    if (isEg || oid.startsWith(OID.dot1qVlanUntaggedPorts + '.')) {
      const vlanId = lastIdx(oid);
      if (vlanId && vlanId <= 4094) {
        // L'ID VLAN è nel suffisso OID: catturato anche se la bitmap è vuota
        // (VLAN definita sullo switch ma non ancora assegnata a nessuna porta)
        if (isEg) { allVlanIds.add(vlanId); sawCurrentEgress = true; }
        const bits = decodePortList(Buffer.isBuffer(val) ? val : Buffer.alloc(0));
        const tgt  = isEg ? portEgress : portUntagged;
        for (const bp of bits) (tgt[bp] ??= new Set()).add(vlanId);
      }
      continue;
    }

    if (oid.startsWith(QSTATIC_EGRESS_OID + '.'))   { qStatic.egress[lastIdx(oid)] = val;   continue; }
    if (oid.startsWith(QSTATIC_UNTAGGED_OID + '.')) { qStatic.untagged[lastIdx(oid)] = val; continue; }
    if (oid.startsWith(IEEE_VLAN_STATIC_OID + '.')) {
      const [col, component, vid] = oid.slice(IEEE_VLAN_STATIC_OID.length + 1).split('.').map(Number);
      const dest = col === 3 ? ieee.names : col === 4 ? ieee.egress : col === 6 ? ieee.untagged : null;
      if (dest && vid >= 1 && vid <= 4094) { dest[vid] = val; ieee.components.add(component); }
      continue;
    }

    // dot1qVlanStaticName — tabella statica Q-BRIDGE, indicizzata solo per VlanIndex.
    // NON aggiungiamo a allVlanIds qui: su Cisco IOS restituisce tutte le 1023 VLAN
    // predefinite del dominio VTP, gonfiando l'elenco con VLAN inutilizzate.
    // Le VLAN reali vengono raccolte dai PVID delle porte e dai trunk VLAN.
    if (oid.startsWith(OID.dot1qVlanStaticName + '.')) {
      // Catturiamo il NOME (non l'ID): filtrato dopo alle sole VLAN reali (vlansOut).
      const vid = lastIdx(oid), nm = bufToStr(val).trim();
      if (vid >= 1 && vid <= 4094 && nm && vlanNameByVid[vid] == null) vlanNameByVid[vid] = nm;
      continue;
    }

    if (oid.startsWith(OID.vtpVlanState + '.')) {
      const vid = lastIdx(oid);
      if (vid >= 1 && vid <= 4094 && (vid < 1002 || vid > 1005)) vtpExisting.add(vid);
      continue;
    }

    // vtpVlanName — Cisco VTP MIB proprietario, indice {domainIdx}.{vlanId}.
    // NON aggiungiamo a allVlanIds qui: il dominio VTP Cisco pre-crea 1023 VLAN
    // di default → si ritroverebbero VLAN 1-1023 nell'elenco anche se inutilizzate.
    // Le VLAN reali vengono raccolte dai PVID delle porte e dai trunk VLAN.
    if (oid.startsWith(OID.vtpVlanName + '.')) {
      const vid = lastIdx(oid), nm = bufToStr(val).trim();
      // Le righe 1002-1005 stanno in OGNI dominio VTP (fddi-default, token-ring-default,
      // fddinet-default, trnet-default): VLAN riservate non-Ethernet, che il walk
      // restituisce sempre. Non sono un nome da attribuire a traffico: si scartano.
      if (vid >= 1002 && vid <= 1005) continue;
      if (vid >= 1 && vid <= 4094 && nm && vlanNameByVid[vid] == null) vlanNameByVid[vid] = nm;
      continue;
    }

    // vlanTrunkPortDynamicState — Cisco: stato configurato del trunk per ifIndex.
    // 1=on (trunk esplicito), 2=off (access esplicito), 3=desirable, 4=auto, 5=onNoNegotiate.
    // Più affidabile di vlanTrunkPortStatus su dispositivi Cisco virtuali (IOSv/VIOS)
    // dove status=1 viene restituito erroneamente anche per porte access.
    if (oid.startsWith(OID.vlanTrunkPortDynState + '.')) {
      ciscoDynState[lastIdx(oid)] = bufToInt(val);
      continue;
    }

    // vlanTrunkPortDynamicStatus — Cisco: stato operativo trunking (1=trunking, 2=notTrunking).
    // ATTENZIONE: su Cisco IOSv/VIOS restituisce 1 anche per porte access → usare come
    // indicatore secondario solo quando vlanTrunkPortDynamicState non è disponibile.
    if (oid.startsWith(OID.vlanTrunkPortStatus + '.')) {
      ciscoTrunkActive[lastIdx(oid)] = bufToInt(val) === 1;
      continue;
    }

    // vlanTrunkPortNativeVlan — la nativa DICHIARATA del trunk, raccolta raw e
    // applicata sotto solo alle porte che il predicato riconosce come trunk (su una
    // porta access questa colonna resta popolata ma non significa niente).
    if (oid.startsWith(OID.vlanTrunkPortNative + '.')) {
      ciscoTrunkNative[lastIdx(oid)] = bufToInt(val);
      continue;
    }

    // vlanTrunkPortVlansEnabled — Cisco: bitmap 128 byte delle VLAN 0-1023 abilitate per ifIndex.
    // MSB del byte 0 = VLAN 0 (mai usata); bit successivo = VLAN 1 ecc.
    // Con decodePortList: decoded è 1-based con offset VLAN0 → vlanId = decoded - 1.
    const _blk = TRUNK_VLAN_BLOCKS.find(([base]) => oid.startsWith(base + '.'));
    if (_blk) {
      const ifIdx = lastIdx(oid);
      const bits  = decodePortList(Buffer.isBuffer(val) ? val : Buffer.alloc(0));
      if (!ciscoTrunkVlans[ifIdx]) ciscoTrunkVlans[ifIdx] = new Set();
      for (const b of bits) {
        const vId = _blk[1] + b - 1; // offset: decoded=1 → la prima VLAN del blocco (0, 1024, 2048, 3072)
        if (vId >= 1 && vId <= 4094) ciscoTrunkVlans[ifIdx].add(vId);
      }
      continue;
    }

    // MAU type — ifMauType OID value returned as an OID string "1.3.6.1.2.1.26.4.X"
    // Last suffix integer of the VALUE encodes the physical medium type (RFC 4836 §4).
    // ifMauTable è indicizzata { ifMauIfIndex, ifMauIndex } → il suffisso dell'OID è
    // "<ifIndex>.<mauIndex>": la chiave giusta è ifIndex (PRIMO dei due), non l'ultimo
    // (= ifMauIndex, quasi sempre 1 → tutte le porte collassavano sull'indice 1).
    if (oid.startsWith(OID.mauType + '.')) {
      const ifIdx   = parseInt(oid.slice(OID.mauType.length + 1).split('.')[0], 10) || 0;
      const valStr  = Buffer.isBuffer(val) ? val.toString('ascii') : String(val ?? '');
      const mauCode = parseInt(valStr.split('.').pop()) || 0;
      // first-wins: su porte con più MAU si tiene il primo (ifMauIndex=1, ordine di walk)
      if (mauCode > 0 && ifIdx > 0 && mauTypes[ifIdx] === undefined) mauTypes[ifIdx] = mauCode;
      continue;
    }

    // PoE — pethPsePortDetectionStatus indexed by grp.portIdx (grp is almost always 1)
    if (oid.startsWith(OID.pethDetect + '.')) {
      const sfx = oid.slice(OID.pethDetect.length + 1);
      (poeMap[sfx] ??= {}).status = bufToInt(val);
      continue;
    }

    // PoE — pethPsePortPowerClassifications indexed by grp.portIdx
    // RFC 3621: enum class0(1)…class4(5) → la CLASSE reale è raw−1.
    if (oid.startsWith(OID.pethClass + '.')) {
      const sfx = oid.slice(OID.pethClass.length + 1);
      const rawClass = bufToInt(val);
      if (rawClass > 0) (poeMap[sfx] ??= {}).class = rawClass - 1;
      continue;
    }
  }

  // ---- Post-processing: risolvi PVID e costruisci ifToBp -------------------
  for (const [bpStr, vlanId] of Object.entries(rawPvid)) {
    const ix = bpToIf[parseInt(bpStr, 10)];
    if (ix !== undefined) (ifaces[ix] ??= {}).vlan = vlanId;
  }
  // Fallback VLAN access via CISCO-VLAN-MEMBERSHIP-MIB (vmVlan, per ifIndex). STANDARD-
  // FIRST: si usa vmVlan SOLO dove il PVID standard (dot1qPvid) e' assente o resta 1
  // (default/native) e vmVlan da' una VLAN reale (>1). Chiude il caso in cui l'immagine
  // (es. Cisco vIOS) non popola il PVID Q-BRIDGE con la VLAN access → prima leggeva 1.
  // Vendor-neutral: sui device non-Cisco vmVlan e' vuoto → nessun effetto. Non tocca i
  // trunk (isTrunk resta dai bitmap egress/VTP; su porta trunk vmVlan e' tipicamente vuoto).
  for (const [ixStr, vlanId] of Object.entries(rawVmVlan)) {
    const p = (ifaces[parseInt(ixStr, 10)] ??= {});
    if (vlanId > 1 && (!p.vlan || p.vlan === 1)) p.vlan = vlanId;
  }

  // ---- VLAN: dove la tabella CORRENTE non ha detto niente --------------------------------------
  // Statica Q-BRIDGE, poi IEEE8021-Q-BRIDGE (confronto su walk pubbliche, 03/12/2026: switch che pubblicano solo
  // l'una o solo l'altra restavano senza VLAN e senza trunk). Sono tabelle di CONFIGURAZIONE: vale solo la VLAN con
  // almeno una porta del bridge — una definita e basta non si elenca (c'e' chi ne pre-crea piu' di mille). Con piu'
  // di un componente IEEE i numeri di porta non si possono attribuire: niente.
  const addStatic = ({ egress, untagged }) => {
    let found = false;
    for (const [vidStr, val] of Object.entries(egress)) {
      const vid = Number(vidStr);
      const members = decodePortList(val).filter(bp => bpToIf[bp] > 0);
      if (!(vid >= 1 && vid <= 4094) || !members.length) continue;
      found = true;
      allVlanIds.add(vid);
      for (const bp of members) (portEgress[bp] ??= new Set()).add(vid);
      for (const bp of decodePortList(untagged[vidStr])) (portUntagged[bp] ??= new Set()).add(vid);
    }
    return found;
  };
  if (!sawCurrentEgress && !addStatic(qStatic) && ieee.components.size === 1 && addStatic(ieee)) {
    for (const [vid, val] of Object.entries(ieee.names)) {
      const nm = bufToStr(val).trim();
      if (nm && vlanNameByVid[vid] == null) vlanNameByVid[vid] = nm;
    }
  }

  // ifIndex → bridge port (reverse, needed for trunk detection)
  const ifToBp = {};
  for (const [bp, ix] of Object.entries(bpToIf)) ifToBp[ix] = parseInt(bp, 10);

  // Il NOME di una porta: `ifDescr`, e `ifName` dove `ifDescr` non dice niente (un FortiGate lo lascia
  // vuoto: il nome vero e' «port1»). Una volta sola e PRIMA di L0, perche' chi viene dopo — il
  // riconoscimento dell'aggregatore, i nomi virtuali, il nome di una porta bloccata dallo STP — guarda
  // `name` e deve vedere lo stesso nome. Dove `ifDescr` c'e' resta lui (i progetti salvati hanno
  // `ifName`=«GigabitEthernet0/1»: cambiare preferenza riscriverebbe ogni nome); se non c'e' nessuno dei
  // due resta il ripiego `if<ifIndex>` piu' sotto.
  for (const f of Object.values(ifaces)) if (!f.name && f.ifname) f.name = f.ifname;
  // …e `ifName` anche dove `ifDescr` c'e' ma e' lo STESSO su piu' interfacce: non e' un nome (un Linux con schede virtio da' «Red Hat, Inc.
  // Device 0001» a tutte), e chi appaia le porte per nome le schiacciava su una sola — l'ultima letta vinceva, MAC e stato compresi. Solo se
  // ifName c'e' per tutte quelle righe e le distingue davvero: se no resta ifDescr com'era (nessun nome inventato).
  {
    const perDescr = new Map();
    for (const f of Object.values(ifaces)) {
      const k = String(f.name || '').trim().toLowerCase();
      if (k) { if (!perDescr.has(k)) perDescr.set(k, []); perDescr.get(k).push(f); }
    }
    for (const group of perDescr.values()) {
      if (group.length < 2) continue;
      const nomi = group.map(f => String(f.ifname || '').trim().toLowerCase());
      // `descr` tiene l'ifDescr di prima: chi riconosce un'interfaccia virtuale DAL NOME (v. `_virtualByName`) deve continuare a vederlo — due
      // «VirtualBox Host-Only Ethernet Adapter» di un PC, ribattezzati «ethernet_32777», rientravano fra le porte.
      if (nomi.every(Boolean) && new Set(nomi).size === nomi.length) for (const f of group) { f.descr = f.name; f.name = f.ifname; }
    }
  }

  // ==========================================================================
  // L0 — ifStackTable (primario)
  // Entrata OID: ifStackStatus.{H}.{L} → RowStatus=1 (active)
  // H con ifType=161 → aggregatore LAG; L → porta fisica membro.
  // ==========================================================================
  let l0Found = false;

  for (const [oid, val] of Object.entries(vbs)) {
    if (!oid.startsWith(OID.ifStackStatus + '.')) continue;
    if (bufToInt(val) !== 1) continue;
    const suffix = oid.slice(OID.ifStackStatus.length + 1);
    const dot    = suffix.indexOf('.');
    if (dot < 0) continue;
    const H = parseInt(suffix.slice(0, dot));
    const L = parseInt(suffix.slice(dot + 1));
    if (!H || !L) continue;
    // La relazione «H poggia su L» serve anche fuori dal LAG: è così che una
    // sottointerfaccia dot1Q dichiara su quale porta FISICA vive. Raccolta prima
    // del filtro sull'aggregatore, che scarterebbe tutto il resto.
    if (stackLower[H] === undefined) stackLower[H] = L;
    if (!_isAggregator(ifaces[H])) continue;
    if (!ifaces[L]) ifaces[L] = {};
    ifaces[L].lagId  = H;
    ifaces[L].lagSrc = 'stack';
    l0Found = true;
  }

  // ==========================================================================
  // L1 — dot3adAggMemberPorts bitmap (secondario, solo se L0 vuoto)
  // ==========================================================================
  let l1Found = false;
  // Indice nome-interfaccia → ifIndex (per i vendor che elencano i membri LAG per nome).
  const ifIndexByName = {};
  for (const [ixStr, f] of Object.entries(ifaces)) if (f.name) ifIndexByName[f.name] = Number(ixStr);

  if (!l0Found) {
    for (const [oid, val] of Object.entries(vbs)) {
      if (!oid.startsWith(OID.aggMemberPorts + '.')) continue;
      const aggIfIndex = lastIdx(oid);
      const buf = Buffer.isBuffer(val) ? val : Buffer.alloc(0);

      // Rilevamento BRAND-AGNOSTICO del formato di dot3adAggPortListPorts.
      // Lo standard prevede una PortList binaria, ma diversi vendor (es. ArubaCX)
      // restituiscono una STRINGA testuale dei nomi porta ("1/1/1,1/1/2,1/1/3",
      // "Gi0/1 Gi0/2", ecc.). Invece di indovinare dai separatori, proviamo a
      // interpretarlo come lista di nomi e lo accettiamo SOLO se i token
      // corrispondono a interfacce reali del device — test indipendente da
      // vendor, separatore e formato del nome. Una PortList binaria contiene
      // byte non-ASCII (o token che non matchano alcun ifName) → cade nel ramo
      // bitmap standard.
      let memberIxs = null;
      if (buf.length > 0 && /^[\x20-\x7e]+$/.test(buf.toString('latin1'))) {
        const tokens = buf.toString('latin1').split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
        const matched = tokens.map(t => ifIndexByName[t]).filter(ix => ix !== undefined);
        // È una lista di nomi se almeno la metà dei token sono interfacce reali.
        if (tokens.length && matched.length >= Math.ceil(tokens.length / 2)) memberIxs = matched;
      }

      if (memberIxs) {
        for (const ix of memberIxs) {
          if (!ifaces[ix]) ifaces[ix] = {};
          ifaces[ix].lagId  = aggIfIndex;
          ifaces[ix].lagSrc = 'memberlist';
          l1Found = true;
        }
        continue;
      }

      // PortList binaria standard (IEEE 802.1D): bit → bridge port → ifIndex.
      const memberPorts = decodePortList(buf);
      if (memberPorts.length === 0) continue;
      for (const bp of memberPorts) {
        const ix = bpToIf[bp];
        if (ix === undefined) continue;
        if (!ifaces[ix]) ifaces[ix] = {};
        ifaces[ix].lagId  = aggIfIndex;
        ifaces[ix].lagSrc = 'bitmap';
        l1Found = true;
      }
    }
  }

  // ==========================================================================
  // L2 — AttachedAggID (.11) + ActorOperState (.14)  (solo se L0+L1 vuoti)
  //
  // Logica adattiva sul bit Synchronization:
  //   anySync=true  → LACP attivo → richiedi Sync=1 per confermare membership
  //   anySync=false → LAG statico → non richiedere Sync
  //
  // Anti-falso-positivo: se >90% delle porte fisiche riporta lo stesso lagId
  // tramite .11, è un bug firmware (vendor pre-assegna l'aggregatore a tutte
  // le porte). In questo caso l'intera rilevazione L2 viene scartata.
  // ==========================================================================

  if (!l0Found && !l1Found) {

    // Leggi .11
    for (const [oid, val] of Object.entries(vbs)) {
      if (!oid.startsWith(OID.lagAttached + '.')) continue;
      const ix    = lastIdx(oid);
      const lagId = bufToInt(val);
      if (lagId > 0) {
        if (!ifaces[ix]) ifaces[ix] = {};
        ifaces[ix].lagId  = lagId;
        ifaces[ix].lagSrc = 'attached';
      }
    }

    // Anti-falso-positivo: conta quante porte fisiche per ogni lagId
    const physIfaces = Object.entries(ifaces)
      .filter(([, f]) => [6, 62, 117].includes(f.type || 6));
    const physCount = physIfaces.length;

    if (physCount > 0) {
      const lagIdCounts = {};
      for (const [, f] of physIfaces) {
        if (f.lagId && f.lagSrc === 'attached') {
          lagIdCounts[f.lagId] = (lagIdCounts[f.lagId] || 0) + 1;
        }
      }
      for (const [lagId, count] of Object.entries(lagIdCounts)) {
        if (count / physCount > 0.9) {
          // Bug firmware: aggregatore pre-assegnato a quasi tutte le porte
          snmpWarn(
            `  [SNMP] LAG falso-positivo: lagId=${lagId} su ${count}/${physCount} porte fisiche` +
            ` (>${Math.round(count/physCount*100)}%) — ignorato. Probabile firmware non standard.`
          );
          for (const [, f] of physIfaces) {
            if (f.lagId === +lagId && f.lagSrc === 'attached') {
              f.lagId  = 0;
              f.lagSrc = undefined;
            }
          }
        }
      }
    }

    // Leggi .14 ActorOperState — solo se rimangono porte con lagSrc='attached'
    const anyAttached = physIfaces.some(([, f]) => f.lagSrc === 'attached');
    if (anyAttached) {
      let anySync = false;
      for (const [oid, val] of Object.entries(vbs)) {
        if (!oid.startsWith(OID.lagOperState + '.')) continue;
        const ix      = lastIdx(oid);
        const rawByte = Buffer.isBuffer(val) ? val[0] : (bufToInt(val) & 0xFF);
        const sync    = !!(rawByte & 0x08);
        if (!ifaces[ix]) ifaces[ix] = {};
        ifaces[ix].lagOperSync = sync;
        if (sync) anySync = true;
      }
      // Propaga il flag globale LACP alle porte attached
      for (const [, f] of physIfaces) {
        if (f.lagSrc === 'attached') f.lacpActive = anySync;
      }
    }
  }

  // ==========================================================================
  // ActorOperState (.21) grezzo per porta → per derivare la MODALITA LACP.
  // ActorState (IEEE 802.3ad) e' un octet BITS: bit0 (0x01)=LACP_Activity
  // (1=attivo, 0=passivo) · bit2 (0x04)=Aggregation (LACP sta gestendo la porta).
  // Passata SEMPRE attiva (indipendente da L0/L1/L2): serve solo a ETICHETTARE la
  // modalita, non a decidere la membership → non tocca la logica sopra.
  // ==========================================================================
  for (const [oid, val] of Object.entries(vbs)) {
    if (!oid.startsWith(OID.lagOperState + '.')) continue;
    const ix = lastIdx(oid);
    const rawByte = Buffer.isBuffer(val) ? val[0] : (bufToInt(val) & 0xFF);
    if (!ifaces[ix]) ifaces[ix] = {};
    ifaces[ix].lacpActorState = rawByte;
  }

  // ==========================================================================
  // Separazione fisici / LAG + validazione lagId finale
  // ==========================================================================

  const lagIfIndexes = new Set();
  for (const [idxStr, f] of Object.entries(ifaces)) {
    if (_isAggregator(f)) lagIfIndexes.add(Number(idxStr));
  }

  // ---- Diagnostica completa interfacce con bridge port o trunk ----------------
  snmpDebug(`  [IFACES] ${hostname||'?'}: totale ifaces=${Object.keys(ifaces).length}, bridge ports trovati=${Object.keys(ifToBp).length}`);
  for (const [idxStr, f] of Object.entries(ifaces)) {
    const idx = Number(idxStr);
    const bp  = ifToBp[idx];
    if (bp === undefined) continue; // mostra solo quelle con bridge port
    const eg = portEgress[bp]   || new Set();
    const un = portUntagged[bp] || new Set();
    const trunk = [...eg].some(v => !un.has(v));
    snmpDebug(`    ifIdx=${idx} name="${f.name||'?'}" type=${f.type||6} bp=${bp} egress=[${[...eg].join(',')}] untagged=[${[...un].join(',')}] isTrunk=${trunk}`);
  }
  // ----------------------------------------------------------------------------

  // MAU-MIB physical medium lookup — codici dot3MauType del registro IANA-MAU-MIB
  // (RFC 4836/errata). Classificati per DESCRIPTION ufficiale del tipo; un codice
  // NON elencato (o PMD "unknown"/backplane) resta null → NESSUN mezzo dichiarato e
  // NESSUN falso avviso "mezzo diverso da SNMP" (② no-invenzioni: mai contraddire la
  // documentazione manuale su una classificazione incerta).
  // Copper — twisted-pair (UTP) + coax:
  //  2=10Base5coax 4=10Base2coax 5=10BaseT 9=10Broad36coax 10/11=10BaseT 14=100BaseT4
  //  15/16=100BaseTX 19/20=100BaseT2 29/30=1000BaseT 42=2BaseTL 43=10PassTS 54=10GBase-T
  const _MAU_COPPER = new Set([2,4,5,9,10,11,14,15,16,19,20,29,30,42,43,54]);
  // DAC / twinax — rame bilanciato "direct attach": 27/28=1000BaseCX 41=10GBase-CX4
  const _MAU_DAC    = new Set([27,28,41]);
  // Fiber — FOIRL/FP/FB/FL, FX, LX/SX, 10G X/LX4/ER/LR/SR/W/EW/LW/SW, BX/LX10/PX (PON), LRM:
  const _MAU_FIBER  = new Set([3,6,7,8,12,13,17,18,23,24,25,26,32,34,35,36,38,39,40,44,45,46,47,48,49,50,51,52,53,55,59,60]);
  // Non classificati (null): 1=AUI · 21/22=1000BaseX-unknownPMD · 31/33/37=10G-unknownPMD · 56/57/58=backplane KX/KR

  // Le interfacce che l'apparato dichiara PORTE DEL BRIDGE (dot1dBasePortIfIndex,
  // la stessa tabella che serve a tradurre i PVID). `null` = l'agente non l'ha
  // pubblicata affatto: silenzio, non un «no» — e va tenuto distinto, perché
  // leggere l'assenza come «non commuta» farebbe instradare ogni porta con un IP.
  const bridgeIfIdx = Object.keys(bpToIf).length
    ? new Set(Object.values(bpToIf).filter(i => i > 0))
    : null;

  const physical = [], lags = [], subIfs = [];
  const _classify = []; // diagnostica: decisione di classificazione per ogni ifIndex
  const lagLogicalByIfIndex = {};
  for (const [idxStr, f] of Object.entries(ifaces)) {
    const idx = Number(idxStr);
    const logical = logicalLagIdFromName(f.name);
    if (logical > 0) lagLogicalByIfIndex[idx] = logical;
  }

  // ---- Posti vuoti -------------------------------------------------------------
  // Certi agenti elencano un'interfaccia per ogni posto che la pila o il telaio POTREBBE avere («non presente»): uno
  // switch da 28 porte ne dichiarava 208 (confronto su walk pubbliche, 03/12/2026). Ma «non presente» e' anche uno
  // slot SFP vuoto, che e' una porta vera. Decide l'inventario dell'apparato (ENTITY-MIB): si toglie solo
  // l'interfaccia non presente che NON sta su nessuna delle sue porte fisiche, e solo se l'inventario le lega tutte
  // al loro ifIndex e copre piu' di meta' delle interfacce presenti. Altrimenti resta tutto.
  let inventoryPorts = _entityPortIfIndexes(vbs);
  if (inventoryPorts) {
    const present = Object.entries(ifaces).filter(([, f]) => [6, 62, 117].includes(f.type || 6) && f.oper !== 6
      && !_virtualByName(f));
    if (present.filter(([i]) => inventoryPorts.has(Number(i))).length * 2 <= present.length) inventoryPorts = null;
  }

  // ---- Interfacce che NON sono porte: le FIGLIE e quelle «di SERVIZIO» ----------------------------------------------------
  // Lo standard (RFC 2863, §3.1.1) vuole una riga di ifTable per OGNI sottolivello — una VLAN, un bridge, un aggregato, un'interfaccia
  // virtuale — e non dice quali righe sono porte: l'ha mostrato un GS1900-24 con OpenWrt (08/12/2026), che accanto alle 26 porte vere
  // elencava `eth0` (la scheda della CPU), `switch` (il bridge) e `switch.1` (la VLAN di gestione, con l'IP): tutte ifType 6, tutte col
  // MAC di base. La CPU era la «porta 1» e ogni porta vera scalava di uno. `ifConnectorPresent` non aiuta (net-snmp lo mette a «vero»
  // per tutte), `ifStackTable` non c'e' su Linux, e il corpus (468 walk) dice che NESSUN segnale strutturale separa una scheda interna
  // da una porta di gestione fuori banda vera: hanno la stessa impronta. Percio' si distingue cio' che e' PROVATO da cio' che e' AMBIGUO:
  //   · FIGLIA provata — `padre.N` con il padre presente fra le interfacce e lo stesso MAC (la VLAN eredita il MAC del padre): non e'
  //     una porta, ma non si butta — porta l'IP e la VLAN di gestione —: esce come interfaccia LOGICA (`subInterfaces`, come una `Gi1.99`).
  //     La VLAN NON si ricava dal numero nel nome: non e' una misura.
  //   · «di SERVIZIO» (ambigua) — non e' porta del bridge (dot1dBasePortIfIndex), ha il MAC di una che lo e', non e' di un LAG: puo' essere la
  //     CPU o una porta di gestione vera. NON si cancella e NON si numera: esce a parte in `serviceInterfaces`, e la persona decide
  //     (porta / ignora). Serve una tabella del bridge con almeno due porte: l'assenza della tabella e' silenzio, non un «no».
  // Nessuna regola per marca, per sistema operativo o per nome (salvo la forma `padre.N`): vale per ogni firmware.
  //   · LETTURA INCOMPLETA — se la tabella del bridge (o una di quelle da cui si classifica) e' stata TAGLIATA e non solo trovata vuota (timeout, tetto
  //     di tempo: su un GS1900 con le famiglie mute il fondo dell'elenco salta), non si decide niente: una tabella a meta' farebbe passare per «di
  //     servizio» porte vere, una mancante farebbe tornare la CPU fra le porte. La lettura esce con `interfacesIncomplete` e chi la applica non la
  //     usa per aggiungere porte ne' per alzare il conteggio (un apparato che le ha gia' le tiene com'erano).
  const childIf = new Map();      // ifIndex → ifIndex del padre
  const serviceIf = new Set();
  let interfacesIncomplete = false;
  {
    const _failedB = vbs && vbs.__failedBases;
    const _bridgeCut = !!(_failedB && _failedB.has(OID.bridgePortIf));
    const _inputCut = !!(_failedB && [OID.ifDescr, OID.ifType, OID.ifPhysAddress, OID.ifStackStatus].some(b => _failedB.has(b)));
    const eth = (f) => [6, 62, 117].includes(f.type || 6);
    const isBridgePort = (i) => !!(bridgeIfIdx && bridgeIfIdx.has(i));
    const idxByName = new Map();
    for (const [k, f] of Object.entries(ifaces)) {
      const nm = String(f.name || '').trim().toLowerCase();
      if (nm && eth(f) && !idxByName.has(nm)) idxByName.set(nm, Number(k));
    }
    for (const [k, f] of Object.entries(ifaces)) {
      const i = Number(k);
      if (!eth(f) || isBridgePort(i)) continue;
      const m = /^(.+)\.(\d{1,4})$/.exec(String(f.name || '').trim());
      const parent = m ? idxByName.get(m[1].toLowerCase()) : undefined;
      if (!parent || parent === i) continue;
      const mp = macToStr(ifaces[parent].macBuf), mc = macToStr(f.macBuf);
      if (mp && mc && mp !== mc) continue;                      // una VLAN eredita il MAC del padre: se e' un altro, non e' una figlia
      childIf.set(i, parent);
    }
    if (bridgeIfIdx && bridgeIfIdx.size >= 2 && !_bridgeCut) {
      // «Ha il MAC di una porta del bridge» dice qualcosa solo dove i MAC sono PER PORTA. Dove due porte del bridge portano lo stesso MAC (il MAC di
      // sistema messo su tutte: un ExtremeXOS, le porte spente di un Aruba CX) condividerlo non distingue niente — e la porta di gestione fuori banda
      // di quell'ExtremeXOS, che ha un cavo vero e che lo switch a monte annuncia in LLDP, finiva fra le «di servizio» (09/12/2026, sul banco).
      // Conta quindi solo il MAC che fra le porte del bridge appartiene a UNA porta sola.
      const perMac = new Map();
      for (const i of bridgeIfIdx) { const mm = macToStr(ifaces[i] && ifaces[i].macBuf); if (mm) perMac.set(mm, (perMac.get(mm) || 0) + 1); }
      const bridgeMacs = new Set([...perMac].filter(([, c]) => c === 1).map(([mm]) => mm));
      for (const [k, f] of Object.entries(ifaces)) {
        const i = Number(k);
        if (!eth(f) || isBridgePort(i) || childIf.has(i)) continue;
        if ((f.lagId || 0) > 0 || _isAggregator(f)) continue;     // i membri di un LAG non stanno nel bridge (ci sta l'aggregato) e ne condividono il MAC
        if (stackLower[i] !== undefined) continue;                // ha livelli SOTTO di se' (ifStack): e' un multiplexer — un aggregato, un bridge —, non una scheda
        const mm = macToStr(f.macBuf);
        if (mm && bridgeMacs.has(mm)) serviceIf.add(i);
      }
    }
    if (_inputCut) interfacesIncomplete = true;
    else if (_bridgeCut) {
      // Il danno c'e' solo dove la forma e' quella ambigua: due righe (non figlie) con lo stesso MAC. Un router senza BRIDGE-MIB non ha niente da perdere.
      const per = new Map();
      for (const [k, f] of Object.entries(ifaces)) { if (!eth(f) || childIf.has(Number(k))) continue; const mm = macToStr(f.macBuf); if (mm) per.set(mm, (per.get(mm) || 0) + 1); }
      interfacesIncomplete = [...per.values()].some(c => c >= 2);
    }
  }
  const serviceIfs = [];

  for (const idx of Object.keys(ifaces).map(Number).sort((a, b) => a - b)) {
    const f     = ifaces[idx];
    const t     = f.type || 6;
    const speed = PORT_LIVE.highSpeedMbps(f.hispeed) || (f.speed || 0);

    let lagId = 0;
    const rawLagId = f.lagId || 0;

    if (rawLagId > 0) {
      switch (f.lagSrc) {
        case 'stack':       // ifStackTable (RFC 2863): config esplicita
        case 'bitmap':      // dot3adAggPortListPorts: bitmap binaria standard
        case 'memberlist':  // dot3adAggPortListPorts: lista testuale nomi porta (es. ArubaCX)
          lagId = rawLagId; // autoritative
          break;
        case 'attached': {
          const aggOk  = lagIfIndexes.size === 0 || lagIfIndexes.has(rawLagId);
          // Se LACP attivo richiedi Sync; se statico non richiederlo
          const syncOk = !f.lacpActive || (f.lagOperSync === true);
          if (aggOk && syncOk) lagId = rawLagId;
          break;
        }
      }
    }
    const lagIfIndex = lagId;
    const lagLogicalId = lagLogicalByIfIndex[lagIfIndex] || logicalLagIdFromName(f.name) || lagId;

    const mac = macToStr(f.macBuf);

    // Trunk / access dal dot1q VLAN membership (solo se bridge port noto)
    let isTrunk    = false;
    let trunkVlans = [];
    const bp = ifToBp[idx];
    if (bp !== undefined) {
      const eg = portEgress[bp]   || new Set();
      const un = portUntagged[bp] || new Set();
      // Trunk se almeno un VLAN è tagged (egress ma non untagged)
      isTrunk = [...eg].some(v => !un.has(v));
      if (isTrunk) trunkVlans = [...eg].sort((a, b) => a - b);
    }

    // SNMP-detected physical medium (MAU-MIB RFC 4836)
    const _mauSuf    = mauTypes[idx] || 0;
    const snmpMedium = _mauSuf
      ? (_MAU_DAC.has(_mauSuf) ? 'dac' : _MAU_COPPER.has(_mauSuf) ? 'copper' : _MAU_FIBER.has(_mauSuf) ? 'fiber' : null)
      : null;

    // SNMP-detected PoE standard (POWER-ETHERNET-MIB RFC 3621)
    // poeMap keyed by "grp.portIdx"; grp=1 in practice.
    // Try exact ifIndex match first, then positional fallback (1-based physical order).
    const _poeOrder = physical.length + 1;
    const _poeEntry = poeMap[`1.${idx}`] || poeMap[`1.${_poeOrder}`] || null;
    let snmpPoe = null;
    if (_poeEntry?.status !== undefined) {
      snmpPoe = _poeEntry.status === 3  // 3 = deliveringPower
        ? ((_poeEntry.class ?? 0) <= 3 ? '802.3af'
          : (_poeEntry.class ?? 0) === 4 ? '802.3at' : '802.3bt')
        : 'none';
    }

    // SNMP-M2 (audit 2026-07-21): un ifOperStatus ASSENTE (walk troncata) NON è "down".
    // Prima `f.oper || 2` lo forzava a 2=down → la porta risultava inattiva → accumulava
    // downStreak → falso rosso via trustAbsent. Emettendo 0 (ignoto), il mapping client
    // (_snmpOperToUiStatus) cade nel ramo "mantieni lo stato precedente" invece di down.
    // adminStatus: stessa guardia dell'oper. 1=up · 2=down (`shutdown`) · 3=testing;
    // 0 = MAI LETTO (agente che non espone la colonna, walk troncata) — che non e'
    // "accesa" ne' "spenta": il consumatore deve poter dire "non risulta".
    // alias (ifAlias): tre stati come adminStatus, non due. '' = letta, e sulla
    // porta non c'è descrizione; undefined = NON letta. `|| ''` li fondeva, e il
    // consumatore non poteva più dire «non l'ho letta» invece di «è vuota».
    const obj = { index: idx, name: f.name || `if${idx}`, alias: f.alias,
                  adminStatus: f.admin || 0,
                  // vlan: NON si inventa. Un apparato che non dichiara la VLAN di una
                  // porta (dot1qPvid muto, vmVlan muta — è il caso del Cisco vIOS,
                  // misurato) lascia il campo ASSENTE. Prima usciva 1, indistinguibile
                  // da un 1 misurato: da lì in poi ogni lettore lo trattava da misura e
                  // una VLAN dichiarata o propagata non riusciva più a prevalere.
                  // Il cliente lo sa già gestire (_snmpVlanToUi, che documenta proprio
                  // questo caso): era il driver a non dargliene l'occasione.
                  // Due MISURE distinte, e ognuna si chiama come cio' che misura.
                  // `ownsIp`: l'interfaccia possiede un indirizzo IP proprio — che
                  // e' normale per qualsiasi host, quindi da solo e' un INDIZIO di
                  // livello 3, non una prova (si chiamava `routed` e prometteva la
                  // conclusione al posto della premessa).
                  // `bridges`: l'apparato dichiara questa interfaccia come porta
                  // del BRIDGE (dot1dBasePortIfIndex). Chi c'e' dentro COMMUTA, ed
                  // e' il veto su «instrada». ⚠️ Tre stati: assente = l'agente non
                  // pubblica la tabella (silenzio, non un «no») — il vIOS del banco
                  // la pubblica per 2 porte su 8, un altro esemplare per nessuna.
                  operStatus: f.oper || 0, speed, vlan: f.vlan, lagId: lagLogicalId, lagIfIndex, mac,
                  isTrunk, trunkVlans, ownsIp: ownsIp.has(idx), ip: ipByIfIndex[idx] || '' };
    if (bridgeIfIdx) obj.bridges = bridgeIfIdx.has(idx);
    if (snmpMedium)    obj.snmpMedium = snmpMedium;
    if (snmpPoe !== null) obj.snmpPoe = snmpPoe;

    if ([6, 62, 117].includes(t)) {
      /*
       * Strategia a cascata MAC → nome per distinguere fisiche da virtuali.
       *
       * 1. MAC reale + nome NON virtuale → fisica          ✅ includi
       * 2. MAC reale + nome virtuale     → bridge con MAC  ❌ escludi
       *    (docker0, br-* su Linux hanno MAC reale ma sono software)
       * 3. Nessun MAC + nome NON virtuale → fisica su vendor
       *    che non espongono ifPhysAddress (fallback)       ✅ includi
       * 4. Nessun MAC + nome virtuale    → sicuramente virtuale ❌ escludi
       */
      const virtName = _virtualByName(f);

      if (inventoryPorts && f.oper === 6 && !inventoryPorts.has(idx)) _classify.push({ idx, name: obj.name, type: t, mac: mac||'-', r: 'SKIP posto vuoto (non presente e fuori dall\'inventario)' });
      else if (childIf.has(idx)) {
        // figlia PROVATA (`padre.N`): interfaccia logica, non porta — ma l'IP e la VLAN di gestione stanno li', quindi non si butta
        subIfs.push({ index: idx, name: obj.name, alias: obj.alias, adminStatus: obj.adminStatus, operStatus: obj.operStatus, mac,
                      parentIndex: childIf.get(idx), vlan: undefined });
        _classify.push({ idx, name: obj.name, type: t, mac: mac||'-', r: `SUB-IF per nome (\`padre.N\`, padre ifIndex ${childIf.get(idx)}, stesso MAC)` });
      }
      else if (virtName) _classify.push({ idx, name: obj.name, type: t, mac: mac||'-', r: 'SKIP nome-virtuale' });
      else if (serviceIf.has(idx)) { serviceIfs.push(obj); _classify.push({ idx, name: obj.name, type: t, mac: mac||'-', r: 'SERVIZIO (non e\' porta del bridge, ha il MAC di una porta del bridge)' }); }
      else { physical.push(obj); _classify.push({ idx, name: obj.name, type: t, mac: mac||'-', r: 'PHYS' }); }
      // caso 2 e 4: nome virtuale → escludi (indipendentemente dal MAC)
    }
    else if (_isAggregator(f)) { lags.push(obj); _classify.push({ idx, name: obj.name, type: t, mac: mac||'-', r: `LAG (ifType=${t})` }); }
    // ifType 135 = l2vlan (RFC 2863): una sottointerfaccia dot1Q, cioè un pezzo di
    // rete che vive SU una porta fisica. Non è cablabile — non diventa una porta —
    // ma non è nemmeno niente: su un router-on-a-stick è lì che stanno l'indirizzo
    // di management e la VLAN. Scartandola in silenzio sparivano entrambi, e con
    // loro l'unico posto in cui quella VLAN era DICHIARATA.
    // La VLAN si prende da cviRoutedVlanIfIndex quando l'apparato la pubblica: se
    // tace resta `undefined`, perché il numero nel nome non è una misura.
    else if (t === 135) {
      // Genitore: ifStackTable PRIMA (RFC 2863, vale su qualunque vendor), la
      // tabella Cisco come ripiego — stessa gerarchia standard-first già usata per
      // vmVlan. Dove entrambe parlano concordano; dove lo stack tace il dato resta
      // comunque dichiarato, e buttarlo sarebbe perderlo avendolo sotto mano.
      const parent = stackLower[idx] || parentOfRoutedIf[idx] || 0;
      const dich   = vlanOfRoutedIf[idx];       // null = dichiarazioni in conflitto
      subIfs.push({ index: idx, name: obj.name, alias: obj.alias,
                    adminStatus: obj.adminStatus, operStatus: obj.operStatus, mac,
                    parentIndex: parent,
                    vlan: dich == null ? undefined : dich });
      _classify.push({ idx, name: obj.name, type: t, mac: mac||'-',
                       r: `SUB-IF dot1Q (vlan=${dich == null ? (dich === null ? 'in conflitto' : 'non dichiarata') : dich}, su ifIndex ${parent || '?'})` });
    }
    else _classify.push({ idx, name: obj.name, type: t, mac: mac||'-', r: `SKIP ifType=${t} (non fisico)` });
  }

  // ---- Modalita LACP per aggregatore, derivata dall'ActorState dei membri -------
  // CONSERVATIVO (paletto anti-invenzione): etichetta SOLO quando LACP e' davvero
  // in gestione (Aggregation bit su almeno un membro) → 'active' se un membro ha il
  // bit Activity, altrimenti 'passive' (uguale per tutti i membri del bundle).
  // Nessuna evidenza LACP → nessuna etichetta: statico (mode on) o MIB dot3ad non
  // esposta restano scelta MANUALE (l'assenza di prova non prova lo statico).
  // I membri portano lagIfIndex = ifIndex dell'aggregatore = lag.index.
  {
    const _lagLacp = {};    // aggregator ifIndex → { lacp:bool, active:bool }
    for (const m of physical) {
      const li = m.lagIfIndex;
      if (!li) continue;
      const st = ifaces[m.index] ? ifaces[m.index].lacpActorState : undefined;
      if (st == null) continue;
      const e = _lagLacp[li] || (_lagLacp[li] = { lacp: false, active: false });
      // SNMP-M1 (audit 2026-07-21, VERIFICATO dal vivo su Zyxel GS1900): etichetta la
      // modalità LACP solo se LACP è davvero OPERATIVO — Aggregation(0x04) set E NON
      // Defaulted(0x40) NÉ Expired(0x80). Una LAG STATICA (mode on) espone Aggregation ma
      // con Defaulted+Expired perché LACP non negozia (il GS1900 ritorna 0xc4 su OGNI
      // porta): senza queste guardie veniva etichettata "passive" a torto. Bit-order
      // confermato LSB (0x01=Activity, 0x04=Aggregation): la decodifica MSB di 0xc4 è
      // incoerente (distributing senza aggregation/sync). La MEMBERSHIP resta invariata
      // (usa AttachedAggID .13, non questo byte).
      if ((st & 0x04) && !(st & 0x40) && !(st & 0x80)) e.lacp = true;
      if (st & 0x01) e.active = true;    // Activity → attivo (solo se LACP operativo, sopra)
    }
    for (const lag of lags) {
      const e = _lagLacp[lag.index];
      if (e && e.lacp) lag.mode = e.active ? 'active' : 'passive';
    }
  }

  // ---- Diagnostica classificazione: quante e quali interfacce incluse/scartate ----
  // Attivabile con DEBUG_SNMP=1. Utile quando il conteggio porte non corrisponde
  // al numero reale (es. una SFP con ifType anomalo o un nome che matcha un
  // pattern virtuale viene scartata).
  const _skipped = _classify.filter(c => c.r.startsWith('SKIP'));
  snmpDebug(`  [CLASSIFY] ${hostname||'?'}: ${_classify.length} ifaces → ${physical.length} fisiche, ${lags.length} LAG, ${_skipped.length} scartate`);
  _classify.forEach(c => snmpDebug(`    ifIdx=${String(c.idx).padStart(3)} type=${String(c.type).padStart(3)} mac=${c.mac.padEnd(17)} "${c.name}" → ${c.r}`));

  // ---- Cisco VTP trunk fallback (per porte senza bridge port o con Q-BRIDGE vuota) ----
  //
  // Logica di decisione a 3 livelli:
  //
  //   Livello A — vlanTrunkPortDynamicState (stato CONFIGURATO, più affidabile):
  //     dynState=1 (on) o 5 (onNoNegotiate) → trunk esplicito → isTrunk=true
  //     dynState=2 (off/access)              → access esplicito → salta
  //
  //   Livello B — DTP dinamico (dynState=3/4): usa status + conta VLAN
  //     status=trunking AND 2 ≤ vlCount ≤ 500 → trunk DTP negoziato
  //     vlCount>500 → bitmap "all VLANs" su porta access → falso positivo → salta
  //
  //   Livello C — dynState assente (OID non supportata, device non-Cisco):
  //     → nessun fallback Cisco (la Q-BRIDGE detection standard è già stata fatta sopra)
  //
  for (const p of [...physical, ...lags]) {
    if (p.isTrunk) continue; // già rilevato da Q-BRIDGE

    const dynState  = ciscoDynState[p.index]    || 0;  // 0 = OID non risponde
    const dynStatus = ciscoTrunkActive[p.index]  || false;
    const vlSet     = ciscoTrunkVlans[p.index];
    const vlCount   = vlSet ? vlSet.size : 0;

    const isCiscoTrunk =
      // A: porta configurata esplicitamente come trunk
      dynState === 1 || dynState === 5 ||
      // B: DTP dinamico che ha negoziato trunk + VLAN set specifico (non bitmap "all")
      ((dynState === 3 || dynState === 4) && dynStatus && vlCount >= 2 && vlCount <= CISCO_ALL_VLANS);

    if (isCiscoTrunk) {
      p.isTrunk    = true;
      // La bitmap dice cio' che PUO' passare: un trunk configurato senza elenco le permette tutte, e registrarle ne metteva
      // 1023 nel progetto. Restano quelle che lo switch ha; se non dice quali ha, un elenco cosi' lungo non si registra.
      const allowed = vlSet ? [...vlSet].filter(v => v >= 1).sort((a, b) => a - b) : [];
      p.trunkVlans = vtpExisting.size ? allowed.filter(v => vtpExisting.has(v))
        : (allowed.length > CISCO_ALL_VLANS ? [] : allowed);
      if (p.trunkVlans.length) p.trunkVlans.forEach(v => allVlanIds.add(v));
      // La nativa di un trunk È il PVID di quella porta. Su IOS non passa da
      // dot1qPvid, quindi finché non la si leggeva restava il default: giusto per
      // caso finché la nativa è 1, sbagliato e indistinguibile appena non lo è.
      // Stesso predicato di trunk usato sopra — non una sua copia.
      const nat = ciscoTrunkNative[p.index];
      if (nat >= 1 && nat <= 4094) { p.vlan = nat; allVlanIds.add(nat); }
    }
  }

  // ---- Propaga trunk info dall'aggregatore alle porte fisiche membro ----------
  // Quando le porte sono in LACP bonding, il bridge mappa solo l'aggregatore
  // (ifType=161) nelle tabelle VLAN — le porte fisiche non hanno bridge port.
  // Soluzione: se una porta fisica ha lagId>0, eredita isTrunk/trunkVlans/vlan
  // dall'aggregatore corrispondente (se non già rilevati direttamente).
  const lagByIdx = {};
  for (const l of lags) lagByIdx[l.index] = l;
  for (const p of physical) {
    // ⚠️ L'aggregatore si trova col suo ifIndex (`lagIfIndex`), NON col suo id
    // LOGICO (`lagId`): `Po1` è l'id logico 1 e vive all'ifIndex 10, e i due numeri
    // non coincidono quasi mai. Cercando per id logico questo blocco non trovava
    // niente e l'intera eredità — trunk, VLAN trasportate, PVID — non è mai scattata.
    // Visibile sull'Arista del banco, dove Ethernet1/2 risultavano access mentre
    // stanno in un Port-Channel trunk con 30 e 99. ⚠️ Qui c'era scritto che sui vIOS
    // il difetto era invisibile «perché l'appartenenza non la pubblicano affatto»:
    // FALSO, misurato il 24/09 — la pubblicano in ifStackTable, era il driver a non
    // riconoscere l'aggregatore (ifType 53). Sono loro il caso peggiore, non l'esente.
    const aggIdx = p.lagIfIndex || 0;
    if (aggIdx > 0 && lagByIdx[aggIdx]) {
      const agg = lagByIdx[aggIdx];
      if (!p.isTrunk && agg.isTrunk) {
        p.isTrunk    = true;
        p.trunkVlans = agg.trunkVlans;
      }
      // Eredita anche il PVID se la porta fisica non ne ha uno proprio. «Non ne ha
      // uno proprio» ora vuol dire due cose: campo ASSENTE (l'apparato tace) oppure
      // 1, che su un membro di LAG è il default. Prima copriva solo il secondo caso
      // perché il primo non esisteva: l'assenza era già stata trasformata in 1.
      if ((p.vlan === undefined || p.vlan === 1) && agg.vlan > 1) p.vlan = agg.vlan;
    }
  }

  // ---- Raccolta PVID delle porte fisiche → allVlanIds -------------------------
  // Fonte primaria per VLAN access: il PVID (dot1qPvid) di ogni porta.
  // Questo evita di dipendere da vtpVlanName / dot1qVlanStaticName che su Cisco
  // restituiscono tutte le 1023 VLAN predefinite del dominio VTP.
  for (const p of physical) {
    if (p.vlan >= 1) allVlanIds.add(p.vlan);
  }
  // ---------------------------------------------------------------------------

  // ---- Diagnostica LAG -------------------------------------------------------
  const lagPorts = physical.filter(p => p.lagId > 0);
  if (lags.length > 0 || lagPorts.length > 0) {
    snmpDebug(`  [LAG] ${hostname||'?'}: aggregatori=${lags.length}, porte-membro=${lagPorts.length}`);
    lags.forEach(l => snmpDebug(`    aggregatore ifIdx=${l.index} name="${l.name}" isTrunk=${l.isTrunk} trunkVlans=${JSON.stringify(l.trunkVlans)}`));
    lagPorts.forEach(p => snmpDebug(`    membro: ifIdx=${p.index} name="${p.name}" lagId=${p.lagId} lagSrc=${ifaces[p.index]?.lagSrc||'?'}`));
  } else {
    snmpDebug(`  [LAG] ${hostname||'?'}: nessun LAG rilevato — L0:${l0Found} L1:${l1Found}`);
    const nStack  = Object.keys(vbs).filter(o => o.startsWith(OID.ifStackStatus  + '.')).length;
    const nAgg    = Object.keys(vbs).filter(o => o.startsWith(OID.aggMemberPorts + '.')).length;
    const nAtt    = Object.keys(vbs).filter(o => o.startsWith(OID.lagAttached    + '.')).length;
    snmpDebug(`    OID presenti: ifStackStatus=${nStack}  aggMemberPorts=${nAgg}  lagAttached=${nAtt}`);
  }
  // Stampa tutte le interfacce fisiche con isTrunk=true per diagnostica trunk
  const trunkPhysical = physical.filter(p => p.isTrunk);
  snmpDebug(`  [TRUNK] ${hostname||'?'}: interfacce trunk in physical=${trunkPhysical.length}`);
  trunkPhysical.forEach(p => snmpDebug(`    trunk: ifIdx=${p.index} name="${p.name}" lagId=${p.lagId} vlans=${JSON.stringify(p.trunkVlans)}`));
  const trunkLags = lags.filter(l => l.isTrunk);
  if(trunkLags.length > 0) trunkLags.forEach(l => snmpDebug(`    trunk-lag: ifIdx=${l.index} name="${l.name}" vlans=${JSON.stringify(l.trunkVlans)}`))
  // ---------------------------------------------------------------------------

  const vlansOut = [...allVlanIds].sort((a, b) => a - b);
  // Nomi VLAN SOLO per le VLAN reali (in vlansOut): mai le 1023 pre-create dal VTP.
  const vlanNames = {};
  for (const vid of vlansOut) { if (vlanNameByVid[vid]) vlanNames[vid] = vlanNameByVid[vid]; }
  const inventory = extractEntityInventory(vbs);
  const system = extractSystem(vbs);
  const printer = extractPrinter(vbs);
  const hostResources = extractHostResources(vbs);
  // Spanning-tree: lettura valida o null («non letto»). Dopo le interfacce perche' chiede
  // i loro nomi, lo stato e i MAC; `ifaces` e' la mappa GREZZA (ifIndex → campi), non `physical`.
  // Prima il lettore del FORNITORE (se l'apparato ne ha uno): dice la modalita' e, dove la tabella standard non vale
  // (Aruba CX in RPVST), porta l'albero che la sostituisce. «Ha link?» per una porta o un aggregato: l'AOS-CX da' il LAG
  // giu' con i membri su (Netdisco, 10.16), quindi un aggregato e' su se lo e' un suo membro misurato.
  const isUp = (ix) => {
    const f = ifaces[ix];
    if (f && f.oper === 1) return true;
    if (physical.some(p => p.lagIfIndex === ix && p.operStatus === 1)) return true;
    if (!f || !(f.oper > 0) || f.oper === 4) return null;
    return false;
  };
  // `opts.failed` = le subtree del passaggio STP non arrivate intere: di una tabella a meta' un lettore non dice «nessuna».
  const stpVendor = extractStpVendor(vbs, { ifaces, isUp, own: _ownBridgeMacs(vbs, ifaces), bpToIf, failed: opts && opts.failed });
  const stp = (stpVendor && stpVendor.override) ? stpVendor.stp : extractStp(vbs, { bpToIf, ifaces });
  // La versione (quale spanning-tree): un campo a se', perche' puo' esserci anche quando l'albero non si legge — il
  // core Cisco con l'albero della VLAN 1 vuoto dice lo stesso «PVST+» dalla MIB del fornitore.
  const stpMode = extractStpMode(vbs, stp, stpVendor);
  const cluster = extractCluster(vbs);
  // La porta bloccata si scrive sulla PORTA, accanto a adminDown/operUp (stessa scadenza:
  // lib/port-state.js `forgetPortMeasure`). Un Port-channel e' UNA porta per lo spanning-tree: la lettura
  // arriva sull'ifIndex dell'AGGREGATORE, che non e' una porta del documento (sta in `lags`) e sul rack non ha
  // un LED — i LED sono dei suoi MEMBRI. L'appartenenza e' MISURATA (`lagIfIndex`: ifStackTable / LACP), quindi
  // lo stato dell'aggregato si scrive su ognuno dei membri senza indovinare niente, e da li' viaggia come
  // qualunque altra misura di porta (scrittura, scadenza, export). Il nome dell'aggregato resta nell'elenco
  // `stp.blocked`, per la card. Lo stato PROPRIO di una porta (non membro) vince su quello ereditato.
  // Per VLAN (Aruba RPVST) una porta puo' essere bloccata in piu' VLAN: lo stato e' il piu' grave (broken > blocking) e
  // le VLAN viaggiano con lui (`stpVlans`), perche' il suggerimento del LED dica DOVE e' bloccata.
  if (stp && Array.isArray(stp.blocked) && stp.blocked.length) {
    const byIx = new Map();
    for (const b of stp.blocked) {
      // Senza ifIndex (porta del ponte senza nome) non c'e' una porta su cui scrivere; un blocco di un'istanza MST
      // diversa dalla 0 non va sul LED, che parla della CIST: resta nell'elenco della scheda.
      if (!(b.ifIndex > 0) || (b.instance !== undefined && b.instance !== 0)) continue;
      const cur = byIx.get(b.ifIndex) || { state: b.state, vlans: [] };
      if (b.state === 'broken') cur.state = 'broken';
      if (b.vlan !== undefined && !cur.vlans.includes(b.vlan)) cur.vlans.push(b.vlan);
      byIx.set(b.ifIndex, cur);
    }
    for (const p of physical) {
      const s = byIx.get(p.index) || byIx.get(p.lagIfIndex);
      if (!s) continue;
      p.stpState = s.state;
      if (s.vlans.length) p.stpVlans = s.vlans.slice().sort((a, b) => a - b);
    }
  }

  const ip6 = _ownIp6FromVbs(vbs);
  // TUTTI gli indirizzi IPv4 dell'apparato (le SVI non sono porte, ma i loro indirizzi dicono chi instrada ogni rete). Se la tabella e'
  // stata tagliata, niente campo: un elenco a meta' non deve sostituire quello di prima.
  const ownIps = (vbs && vbs.__failedBases && vbs.__failedBases.has(OID.ipAdEntIfIndex)) ? undefined : _ownIp4FromVbs(vbs);

  snmpDebug(`  [VLANS] ${hostname||'?'}: ${vlansOut.length} VLAN rilevate (PVID+egress+trunk): [${vlansOut.join(',')}]`);
  return { hostname, interfaces: physical, serviceInterfaces: serviceIfs, ...(interfacesIncomplete ? { interfacesIncomplete: true } : {}), lags, subInterfaces: subIfs, vlans: vlansOut, vlanNames, inventory, system, printer, hostResources, stp, stpMode, cluster, ip6, ...(ownIps && ownIps.length ? { ownIps } : {}) };
}

// ---- Session factory -------------------------------------------------------

/**
 * Crea una sessione SNMP v1/v2c/v3.
 *
 * @param {string} driver   — 'snmp-v1' | 'snmp-v2c' | 'snmp-v3'
 * @param {string} host
 * @param {number} port
 * @param {number} timeout  — già in millisecondi
 * @param {object} cfg      — opzioni driver (community, v3user, v3authProto, …)
 * @param {number} retries  — tentativi dopo il primo (default 1; probe usa 0)
 * @returns {snmp.Session}
 * @throws {Error} per driver non supportato
 */
function _createSnmpSession(driver, host, port, timeout, cfg, retries = 1) {
  const session = _openSnmpSession(driver, host, port, timeout, cfg, retries);
  // A chi parla, e se quell'indirizzo e' gia' noto per restare sordo dopo le letture in parallelo (v. `_isSeqAgent`): allora parte in serie.
  if (session) {
    session.__agentKey = `${host}:${port}`;
    if (_isSeqAgent(session.__agentKey)) session.__seqWalk = true;
  }
  return session;
}
function _openSnmpSession(driver, host, port, timeout, cfg, retries) {
  // 'auto' è un valore SOLO per probe() (prova v1/v2c/v3). Ovunque altro (poll,
  // crawl neighbour) non ha senso una sessione "auto" → fallback a v2c+community.
  if (driver === 'auto') driver = 'snmp-v2c';
  if (driver === 'snmp-v1' || driver === 'snmp-v2c') {
    return snmp.createSession(host, cfg.community || 'public', {
      port, timeout,
      version: driver === 'snmp-v1' ? snmp.Version1 : snmp.Version2c,
      retries,
    });
  }

  if (driver === 'snmp-v3') {
    // I nomi si leggono in lib/snmp-v3.js (unica definizione, la stessa che offrono i
    // pannelli). Un nome che non conosce NON diventa SHA-1/AES-128: si rifiuta dicendolo,
    // perché il ripiego si vedeva solo come un timeout, cioè un apparato che sembra spento.
    const p = v3Params(cfg);
    if (!p.ok) throw new Error(p.error);
    return snmp.createV3Session(host, {
      name:         cfg.v3user || '',
      level:        snmp.SecurityLevel[p.level],
      // Solo ciò che il livello usa: net-snmp non legge i protocolli quando non c'è
      // autenticazione/cifratura.
      authProtocol: p.auth ? snmp.AuthProtocols[p.auth.key] : undefined,
      authKey:      cfg.v3authPass || '',
      privProtocol: p.priv ? snmp.PrivProtocols[p.priv.key] : undefined,
      privKey:      cfg.v3privPass || '',
      // Context name SNMPv3: necessario su alcuni agenti (es. stampanti HP
      // JetDirect → context "jetdirect"). Vuoto = context di default.
    }, { port, timeout, retries, context: cfg.v3context || '' });
  }

  throw new Error(`Driver non supportato: ${driver}`);
}

// ---- public API ------------------------------------------------------------

// ifDescr vuoto o assente per almeno un'interfaccia? Solo allora serve leggere ifName (passaggio a parte).
function _ifDescrMissing(vbs) {
  const T = OID.ifType + '.', D = OID.ifDescr + '.';
  for (const k of Object.keys(vbs || {})) {
    if (!k.startsWith(T)) continue;
    const v = vbs[D + k.slice(T.length)];
    if (v === undefined || (Buffer.isBuffer(v) ? v.length === 0 : String(v) === '')) return true;
  }
  return false;
}

// Lo stesso ifDescr su PIU' interfacce? Allora non e' un nome: un Linux con schede virtio risponde «Red Hat, Inc. Device 0001» per tutte e
// cinque (09/12/2026, sul banco), e il nome che le distingue — eth0…eth4 — sta in ifName. Anche qui si legge ifName, in un passaggio a parte.
function _ifDescrRepeated(vbs) {
  const D = OID.ifDescr + '.', seen = new Set();
  for (const k of Object.keys(vbs || {})) {
    if (!k.startsWith(D)) continue;
    const v = bufToStr(vbs[k]).trim().toLowerCase();
    if (!v) continue;
    if (seen.has(v)) return true;
    seen.add(v);
  }
  return false;
}

async function poll(cfg) {
  const host    = (cfg.host || '').trim();
  const port    = parseInt(cfg.port)    || 161;
  const timeout = (parseInt(cfg.timeout) || 3) * 1000;
  const driver  = (cfg.driver || '').toLowerCase();

  if (!host) throw new Error('Host/IP mancante');

  let session;
  try {
    session = _createSnmpSession(driver, host, port, timeout, cfg);
    // Budget piu' generoso della walk vicini (i dati d'inventario sono il dato
    // PRIMARIO, non solo arricchimento): 5× il timeout, pavimento 25s. Un device
    // sano risponde rapido e non lo tocca mai; solo chi va in timeout su tutto
    // viene cappato. I passaggi isolati sotto ricevono un budget FRESCO ciascuno
    // (le stampanti a concorrenza 1 sono lente per progetto, non vanno affamate).
    const vbs = await walkSession(session, { deadline: _walkDeadline(timeout, 5, 25000) });
    // ifName: un passaggio a parte e SOLO dove ifDescr manca (FortiGate) o non distingue le interfacce (lo stesso testo su piu' righe): costo zero per tutti gli altri.
    if (_ifDescrMissing(vbs) || _ifDescrRepeated(vbs)) await _runWalks(session, [IFNAME_OID], vbs, 'SNMP-IFN', 1, { deadline: _walkDeadline(timeout, 2, 6000) });
    // VLAN: la statica, poi quella IEEE, solo finche' nessuna ha detto chi sta in quale VLAN.
    for (const bases of [[QSTATIC_EGRESS_OID, QSTATIC_UNTAGGED_OID], [IEEE_VLAN_STATIC_OID]]) {
      if (_vlanMembershipSilent(vbs)) await _runWalks(session, bases, vbs, 'SNMP-VLAN', 1, { deadline: _walkDeadline(timeout, 2, 6000) });
    }
    // Posti vuoti: quale interfaccia sta su quale porta dell'inventario, solo se ce ne sono di «non presenti».
    if (_needsPortAlias(vbs)) await _runWalks(session, [ENT_ALIAS_OID], vbs, 'SNMP-ALIAS', 1, { deadline: _walkDeadline(timeout, 2, 6000) });
    // Stampanti: secondo passaggio in ISOLAMENTO (concorrenza 1) per il
    // Printer-MIB. Gli stack SNMP deboli (HP JetDirect) troncano i materiali
    // sotto la walk concorrente multi-OID; letti da soli e in sequenza tornano
    // completi. Gate su cfg.printer (la UI sa che è una stampante) → costo zero
    // sugli altri device. Sovrascrive eventuali dati parziali della walk.
    if (cfg.printer) {
      await _runWalks(session, PRINTER_BASES, vbs, 'SNMP-PRT', 1, { deadline: _walkDeadline(timeout, 5, 25000) });
    }
    // Device "compute" (server/pc/nas/homelab): HOST-RESOURCES (CPU/RAM/dischi)
    // in un passaggio supplementare. Stack robusti → concorrenza di default ok.
    if (cfg.hostResources) {
      await _runWalks(session, HOSTRES_BASES, vbs, 'SNMP-HR', WALK_CONCURRENCY, { deadline: _walkDeadline(timeout, 5, 25000) });
    }
    // Cluster HA: la tabella del fornitore si cammina SOLO se l'enterprise del sysObjectID (gia' letto
    // nella walk di base) ha un lettore — sugli altri apparati non costa nulla. Un secondo passaggio
    // suo, a budget fresco: un agente muto sulla MIB HA non deve affamare il resto.
    const clusterReader = _clusterReaderFor(vbs);
    if (clusterReader) {
      await _runWalks(session, [clusterReader.base], vbs, 'SNMP-HA', 1, { deadline: _walkDeadline(timeout, 5, 25000) });
    }
    // Lo spanning-tree dal lettore del FORNITORE (Cisco: la modalita'; Aruba CX: la modalita' e, in RPVST, l'albero per
    // VLAN): stessa regola del cluster — si cammina solo se l'enterprise del sysObjectID ne ha uno, in un passaggio suo a
    // budget fresco e breve, una subtree alla volta e nell'ordine del lettore (v. `_arubaRpvstTree`). Il caso peggiore,
    // ~10 s + un'ondata, sta nel margine di 30 s che il client aggiunge alla sua attesa (`snmpReadBudgetMs`). Fuori da
    // `OID` di proposito: tutto cio' che sta in `OID` lo cammina ogni apparato, e una subtree in piu' sposta il
    // raggruppamento sotto il tetto di tempo.
    const stpModeBases = _stpModeBases(vbs);
    const stpFailed = new Set();
    if (stpModeBases.length) {
      await _runWalks(session, stpModeBases, vbs, 'SNMP-STPX', 1, { deadline: _walkDeadline(timeout, 3, 10000), failed: stpFailed });
    }
    return extractData(vbs, { failed: stpFailed });
  } finally {
    try { session?.close(); } catch (_) { /* ignore */ }
  }
}

// Gli IPv4 PROPRI del device (own-ip): un walk LEGGERO delle sole due tabelle IP
// (non l'inventario intero di poll). Serve alla fusione stesso-apparato in
// discovery — golden A1: se il device autorevole elenca fra i suoi indirizzi
// anche quello di una NIC rimasta MUTA allo scan, le due righe sono un box solo.
// Timeout stretto; su host non-SNMP torna lista vuota, mai un errore fatale.
async function deviceIps(cfg) {
  const host = (cfg.host || '').trim();
  if (!host) return { reachable: false, ips: [] };
  const port    = parseInt(cfg.port) || 161;
  const timeout = Math.min((parseInt(cfg.timeout) || 2), 5) * 1000;
  const driver  = (cfg.driver || 'snmp-v2c').toLowerCase();
  let session;
  try {
    session = _createSnmpSession(driver === 'auto' ? 'snmp-v2c' : driver, host, port, timeout, cfg);
    const result = {};
    await _runWalks(session, [OID.ipAdEntIfIndex, OID.ipAddrIfIndex], result, 'SNMP-IPS', WALK_CONCURRENCY, { deadline: _walkDeadline(timeout, 3, 8000) });
    const ips = _ownIp4FromVbs(result);
    return { reachable: ips.length > 0, ips };
  } catch (e) {
    return { reachable: false, ips: [], error: e.message };
  } finally {
    try { session?.close(); } catch (_) { /* ignore */ }
  }
}

// ============================================================
//  Neighbor Discovery — LLDP (802.1AB) + CDP (Cisco)
//
//  LLDP OID index format: timeFilter.localPortNum.remoteIndex
//    lldpLocPortDesc .localPortNum          → local port name
//    lldpRemSysName  .0.localPortNum.remIdx → remote hostname
//    lldpRemPortId   .0.localPortNum.remIdx → remote port id
//    lldpRemPortDesc .0.localPortNum.remIdx → remote port description
//
//  CDP OID index format: localIfIndex.remoteIndex
//    cdpCacheDeviceId   .ifIdx.remIdx → remote device name
//    cdpCacheDevicePort .ifIdx.remIdx → remote port name
//    cdpCacheAddressType.ifIdx.remIdx → tipo indirizzo (1=IPv4)
//    cdpCacheAddress    .ifIdx.remIdx → remote IP (su alcuni device 4 byte IPv4 puri)
// ============================================================

const N_OID = {
  sysName:        '1.3.6.1.2.1.1.5',
  sysObjectId:    '1.3.6.1.2.1.1.2',   // chi e' il produttore: decide quali tabelle client chiedere
  ifDescr:        '1.3.6.1.2.1.2.2.1.2',
  ifType:         '1.3.6.1.2.1.2.2.1.3',  // IF-MIB: riconoscere le interfacce wireless (ieee80211=71)
  // lldpLocPortEntry — le porte che l'apparato annuncia DI SÉ, indicizzate per
  // lldpLocPortNum. ⚠️ Quel numero NON è l'ifIndex: sull'Arista del banco
  // `Management1` è il numero 97 e l'ifIndex 999001 (misurato il 2026-08-20).
  //   .4 lldpLocPortDesc — testuale, e sui Cisco è il nome PIENO
  //      («GigabitEthernet0/0»), quello che combacia con ifDescr: resta la prima
  //      scelta. SNMP-M4 (audit 2026-07-21) ci era arrivato per un'altra strada:
  //      il `.3` letto senza sottotipo, col valore macAddress, dava mojibake.
  //   .2/.3 sottotipo + identificatore: dove il sottotipo dice «nome di
  //      interfaccia» questo è il nome DICHIARATO della porta, e copre il caso in
  //      cui il `.4` è vuoto — che è appunto quello dell'Arista.
  lldpLocPortIdSubtype:'1.0.8802.1.1.2.1.3.7.1.2',
  lldpLocPortId:  '1.0.8802.1.1.2.1.3.7.1.3',
  lldpLocPortDesc:'1.0.8802.1.1.2.1.3.7.1.4',
  // LLDP-MIB lldpRemEntry (1.0.8802.1.1.2.1.4.1.1.N) — colonne corrette:
  //   .4 ChassisIdSubtype · .5 ChassisId · .6 PortIdSubtype · .7 PortId ·
  //   .8 PortDesc · .9 SysName
  // ⚠️ I SOTTOTIPI non sono un di piu': dicono COSA sia il valore che sta loro
  // accanto (un MAC, un nome di interfaccia, una stringa locale). Senza, il tipo
  // si indovina dalla lunghezza — e si sbaglia nei due versi: vedi `lldpMac`.
  // Costano due colonne in piu' nella walk, una riga per vicino: poca roba.
  lldpRemChassisIdSubtype:'1.0.8802.1.1.2.1.4.1.1.4',
  lldpRemChassisId:'1.0.8802.1.1.2.1.4.1.1.5', // chassis-id (spesso MAC) → match-by-MAC
  lldpRemPortIdSubtype:'1.0.8802.1.1.2.1.4.1.1.6',
  lldpRemPortId:  '1.0.8802.1.1.2.1.4.1.1.7',
  lldpRemPortDesc:'1.0.8802.1.1.2.1.4.1.1.8',
  lldpRemSysName: '1.0.8802.1.1.2.1.4.1.1.9',
  // .10 SysDesc (il MODELLO, testo libero) · .12 SysCapEnabled (BITS: bridge, router,
  // access point, telefono…). Dicono CHE COSA è il vicino: senza, ogni vicino nasceva
  // «switch» (lib/neighbor-type.js). Si leggono, non si interpretano qui.
  lldpRemSysDesc: '1.0.8802.1.1.2.1.4.1.1.10',
  lldpRemSysCapEnabled:'1.0.8802.1.1.2.1.4.1.1.12',
  cdpDeviceId:    '1.3.6.1.4.1.9.9.23.1.2.1.1.6',
  cdpDevicePort:  '1.3.6.1.4.1.9.9.23.1.2.1.1.7',
  // CISCO-CDP-MIB: .8 cdpCachePlatform (modello) · .9 cdpCacheCapabilities (maschera)
  cdpPlatform:    '1.3.6.1.4.1.9.9.23.1.2.1.1.8',
  cdpCapabilities:'1.3.6.1.4.1.9.9.23.1.2.1.1.9',
  cdpAddressType: '1.3.6.1.4.1.9.9.23.1.2.1.1.3',
  cdpAddress:     '1.3.6.1.4.1.9.9.23.1.2.1.1.4',
  // LLDP management addresses (IEEE 802.1AB) — IP di management dei vicini LLDP
  // Indice: .1.{col}.{timeFilter}.{localPortNum}.{remIdx}.{addrSubtype}.{addrLen}.{addr bytes}
  lldpRemManAddr: '1.0.8802.1.1.2.1.4.2',
  // MAC FDB — cross-switch inference (Layer 3)
  bridgePortIf:   '1.3.6.1.2.1.17.1.4.1.2',   // bridge port → ifIndex
  fdbPort:        '1.3.6.1.2.1.17.4.3.1.2',    // dot1dTpFdbPort:   MAC → bridge port
  fdbStatus:      '1.3.6.1.2.1.17.4.3.1.3',    // dot1dTpFdbStatus: 3=learned
  // Q-BRIDGE-MIB (VLAN-aware FDB): index = dot1qFdbId + MAC(6)
  qfdbPort:       '1.3.6.1.2.1.17.7.1.2.2.1.2', // dot1qTpFdbPort
  qfdbStatus:     '1.3.6.1.2.1.17.7.1.2.2.1.3', // dot1qTpFdbStatus
  // ARP / IP→MAC (RFC1213 IP-MIB, IPv4)
  arpPhys:        '1.3.6.1.2.1.4.22.1.2', // ipNetToMediaPhysAddress
  arpIp:          '1.3.6.1.2.1.4.22.1.3', // ipNetToMediaNetAddress
  arpType:        '1.3.6.1.2.1.4.22.1.4', // ipNetToMediaType (3=dynamic,4=static)
  // IP-MIB ipNetToPhysicalTable (RFC 4293) — successore address-family-aware della
  // ipNetToMediaTable: la stessa walk restituisce sia i vicini ARP (IPv4) sia i
  // vicini ND/NDP (IPv6). Indice OID: ifIndex.addrType.addrLen.<byte indirizzo…>
  // (addrType 1=IPv4, 2=IPv6). Il valore della colonna .4 è il MAC. Vendor-neutral.
  physPhys:       '1.3.6.1.2.1.4.35.1.4', // ipNetToPhysicalPhysAddress (valore = MAC)
  physType:       '1.3.6.1.2.1.4.35.1.6', // ipNetToPhysicalType (2=invalid)
  physState:      '1.3.6.1.2.1.4.35.1.7', // ipNetToPhysicalState (1=reachable…5=invalid,7=incomplete)
};

// Decodifica dei 16 byte dell'indice IPv6 (ipNetToPhysical/ipAddress) + scelta
// dell'IPv6 di gestione proprio del device (lib pura).
const { bytesToIpv6, pickBestIp6 } = require('../lib/ipv6.js');
// Predicato PURO "interfaccia wireless" (ieee80211/nome) — stessa fonte di verità
// del fallback client, per emettere `wifiIfs` nella risposta topologia (vendor-neutral).
const { wirelessIfNames, isWirelessInterface } = require('../lib/wifi-assoc.js');
const { stationOids, stationNeedsBanner, readStations } = require('../lib/wifi-stations.js');   // tabelle client dei produttori: una lettura, righe di dati
// IP che un vicino dichiara di sé: scartati 0.x, loopback, link-local, multicast (stessa regola per LLDP e CDP).
const { usableNeighborIp } = require('../lib/neighbor-type.js');

// Le basi che dicono CHE COSA e' un vicino (modello e capabilities, per lib/neighbor-type.js) sono
// un ARRICCHIMENTO del vicino, non la topologia: stanno FUORI dalla walk principale. Messe dentro,
// finivano prima della FDB nell'ordine delle basi, e la walk procede a ondate di WALK_CONCURRENCY
// sotto un budget di tempo (v. _walkDeadline): su un agente lento ogni ondata che va in timeout
// costa un timeout intero, quattro basi in piu' = un'ondata in piu' PRIMA della FDB, e la FDB
// (che e' in fondo) poteva non partire mai. Si leggono dopo, solo se il vicino c'e', solo se
// resta tempo (v. walkNeighbors).
const EVIDENCE_LLDP = [N_OID.lldpRemSysDesc, N_OID.lldpRemSysCapEnabled];
const EVIDENCE_CDP  = [N_OID.cdpPlatform, N_OID.cdpCapabilities];
const _EVIDENCE = new Set([...EVIDENCE_LLDP, ...EVIDENCE_CDP]);
const NEIGHBOR_OIDS = Object.values(N_OID).filter(b => !_EVIDENCE.has(b));

// Gruppo FDB/bridge: le UNICHE basi il cui troncamento sotto carico crawl rompe la
// macsuck (MAC senza porta → il sintomo "0 badge"). Meritano il retry adattivo:
//  - la tabella FDB dot1d (fdbPort/fdbStatus) e dot1q (qfdbPort/qfdbStatus): MAC→porta;
//  - la mappa bridge-port→ifIndex (bridgePortIf): traduce la porta-bridge nell'interfaccia
//    reale — se si tronca QUESTA, i MAC restano orfani anche con la FDB completa.
// LLDP/CDP (vicini) e ARP, se si troncano, danno al piu' meno link/host off-segment,
// NON il bug dei badge → restano FUORI dal retry (falliscono subito, senza moltiplicare
// i timeout nel crawl). OID standard BRIDGE-MIB / Q-BRIDGE-MIB → vendor-neutral.
const FDB_RETRY_BASES = new Set([
  N_OID.bridgePortIf, N_OID.fdbPort, N_OID.fdbStatus, N_OID.qfdbPort, N_OID.qfdbStatus,
]);

async function walkNeighbors(session, opts = {}) {
  const result = {};
  // Fail-fast sulla raggiungibilità (come walkSession): se sysName non
  // risponde, evita di attendere il timeout di tutte le altre walk.
  await _runWalks(session, [N_OID.sysName], result, 'SNMP-NBR');
  const hasSysName = Object.keys(result).some(oid => oid.startsWith(N_OID.sysName + '.'));
  if (!hasSysName) return result; // device giù → nessun vicino (gestito a monte)
  const rest = NEIGHBOR_OIDS.filter(b => b !== N_OID.sysName);
  // Retry SOLO sul gruppo FDB: LLDP/CDP/ARP nel bundle non ritentano (vedi FDB_RETRY_BASES).
  // Deadline: un device che risponde a sysName ma va in timeout sulle tabelle
  // (visto su un firewall reale) non deve sequenzializzare il Sync su ~70s.
  // Stessa prova di walkSession (v. `_isSeqAgent`): se l'agente resta sordo dopo un gruppo tutto in timeout e poi torna, cio' che e' andato
  // perso si rilegge una walk alla volta con un budget nuovo — se no un apparato vivo usciva dalla topologia senza vicini e senza un motivo.
  const _span = opts.deadline ? Math.max(0, opts.deadline - Date.now()) : 0;
  let deadline = opts.deadline || 0;
  const st = { deaf: false }, failed = new Set();
  await _runWalks(session, rest, result, 'SNMP-NBR', WALK_CONCURRENCY, { retryBases: FDB_RETRY_BASES, deadline, failed,
    liveness: () => _agentAlive(session, N_OID.sysName, 'SNMP-NBR'), state: st });
  if (st.deaf && await _awaitDeafAgent(session, N_OID.sysName, 'SNMP-NBR')) {
    if (_span) deadline = Date.now() + _span;
    await _runWalks(session, rest.filter(b => failed.has(b)), result, 'SNMP-NBR', 1, { deadline });
  }

  // Prove di TIPO del vicino (modello, capabilities): DOPO la topologia, SOLO per i protocolli che
  // hanno davvero dei vicini (un agente senza CDP non paga due timeout per niente) e SOLO se il
  // budget non e' finito. Se mancano, il vicino resta com'era: un default dichiarato come tale.
  const has = (base) => Object.keys(result).some(oid => oid.startsWith(base + '.'));
  const evidence = [
    ...(has(N_OID.lldpRemChassisId) || has(N_OID.lldpRemSysName) ? EVIDENCE_LLDP : []),
    ...(has(N_OID.cdpDeviceId) ? EVIDENCE_CDP : []),
  ];
  if (evidence.length && !(deadline && Date.now() >= deadline)) {
    await _runWalks(session, evidence, result, 'SNMP-NBR', WALK_CONCURRENCY, { retryBases: new Set(), deadline });
  }
  // Client wireless: solo le tabelle del produttore che l'apparato dichiara, nel budget che resta.
  if (!(deadline && Date.now() >= deadline)) {
    const sysObjectId = String(result[`${N_OID.sysObjectId}.0`] || '');
    // Un produttore grande (Cisco) riceve le tabelle dei controller wireless solo se il banner lo dice: una GET sola, e solo per lui.
    if (stationNeedsBanner(sysObjectId)) await _runWalks(session, [OID.sysDescr], result, 'SNMP-NBR', 1, { retryBases: new Set(), deadline });
    const sta = stationOids(sysObjectId, bufToStr(result[`${OID.sysDescr}.0`] || ''));
    if (sta.length) await _runWalks(session, sta, result, 'SNMP-NBR', st.deaf ? 1 : WALK_CONCURRENCY, { retryBases: new Set(), deadline });
  }
  return result;
}

function extractNeighbors(vbs, vlanFdb = null) {
  const neighbors = [];

  // --- sysName ---
  let hostname = '';
  for (const [oid, val] of Object.entries(vbs)) {
    if (oid.startsWith(N_OID.sysName + '.')) { hostname = bufToStr(val); break; }
  }

  // --- ifDescr: ifIndex → interface name (used for CDP local port) ---
  const ifName = {};
  for (const [oid, val] of Object.entries(vbs)) {
    if (!oid.startsWith(N_OID.ifDescr + '.')) continue;
    ifName[lastIdx(oid)] = bufToStr(val);
  }

  // --- ifType: ifIndex → IF-MIB type (per distinguere le interfacce WIRELESS) ---
  const ifType = {};
  for (const [oid, val] of Object.entries(vbs)) {
    if (!oid.startsWith(N_OID.ifType + '.')) continue;
    ifType[lastIdx(oid)] = bufToInt(val);
  }

  // --- LLDP: il nome della porta LOCALE (lldpLocPortNum → nome) ---------------
  // ⚠️ `lldpLocPortNum` NON è l'ifIndex, e non c'è nessuna regola che lo imponga:
  // è uno spazio di numerazione dell'agente. Misurato sull'Arista del banco il
  // 2026-08-20: `Management1` ha numero LLDP 97 e ifIndex 999001. Chi dà per
  // scontata l'uguaglianza cerca l'ifIndex 97, non trova niente, e fabbrica un
  // nome finto («port97») che a valle non combacia con nessuna porta: il
  // candidato viene scartato in silenzio e il cavo non si disegna.
  // Il nome si LEGGE, in ordine di autorevolezza:
  //   ① lldpLocPortDesc — testuale, e sui Cisco è il nome PIENO che combacia con
  //      ifDescr («GigabitEthernet0/0» contro il «Gi0/0» dell'identificatore):
  //      resta la prima scelta, ed è il comportamento storico;
  //   ② lldpLocPortId, ma SOLO se il sottotipo dice che è un nome di interfaccia
  //      (5 = interfaceName, 1 = interfaceAlias) — è il caso dell'Arista, che il
  //      `.4` lo lascia vuoto. Col sottotipo macAddress qui c'è un MAC, e come
  //      nome di porta non serve a niente;
  //   ③ ifName[lpn], la vecchia scommessa, buona quando i due spazi coincidono
  //      davvero — cioè quasi sempre, ma non per definizione.
  const LLDP_PORT_IFALIAS = 1, LLDP_PORT_IFNAME = 5;
  const _locId = {}, _locSub = {}, _locDesc = {};
  for (const [oid, val] of Object.entries(vbs)) {
    if (oid.startsWith(N_OID.lldpLocPortDesc + '.'))          _locDesc[lastIdx(oid)] = bufToStr(val);
    else if (oid.startsWith(N_OID.lldpLocPortId + '.'))       _locId[lastIdx(oid)]   = val;
    else if (oid.startsWith(N_OID.lldpLocPortIdSubtype + '.'))_locSub[lastIdx(oid)]  = bufToInt(val);
  }
  const locPortName = {};
  for (const lpn of new Set([...Object.keys(_locDesc), ...Object.keys(_locId)])) {
    const sub = _locSub[lpn];
    const daId = (sub === LLDP_PORT_IFNAME || sub === LLDP_PORT_IFALIAS) ? bufToStr(_locId[lpn]) : '';
    locPortName[lpn] = _locDesc[lpn] || daId || '';
  }

  // --- LLDP remote entries: collect per (localPortNum, remoteIndex) ---
  const lldpMap = {};

  function lldpEntry(base, setter) {
    for (const [oid, val] of Object.entries(vbs)) {
      if (!oid.startsWith(base + '.')) continue;
      const parts = oid.slice(base.length + 1).split('.');
      // Expect at least 3 parts: timeFilter, localPortNum, remoteIndex
      if (parts.length < 3) continue;
      const localPortNum = parts[parts.length - 2];
      const remoteIndex  = parts[parts.length - 1];
      const key = `${localPortNum}.${remoteIndex}`;
      if (!lldpMap[key]) lldpMap[key] = { localPortNum, remoteIndex };
      setter(lldpMap[key], val);
    }
  }

  // ── Identificatori LLDP: decide il SOTTOTIPO, non la lunghezza ──────────────
  // Ogni identificatore LLDP viaggia in coppia con un sottotipo che dice cosa sia
  // (IEEE 802.1AB). Prima il sottotipo non lo chiedevamo e il tipo lo indovinavamo
  // dalla lunghezza — «sei byte ⇒ e' un MAC» — e si sbagliava nei due versi:
  //   · un MAC scritto per esteso (17 byte) non veniva riconosciuto e si PERDEVA,
  //     e con lui l'unica identita' del vicino che non cambia mai;
  //   · un nome di porta di sei caratteri esatti («Gi1/24», «ether1») diventava il
  //     MAC 47:69:31:2f:32:34 — un indirizzo INVENTATO, che non appartiene a
  //     nessuno e non combacia con niente.
  // Dove l'agente non espone le colonne dei sottotipi resta il comportamento
  // storico, piu' il riconoscimento del MAC scritto per esteso: una stringa fatta
  // di sei gruppi esadecimali separati non puo' essere altro che un indirizzo.
  const LLDP_CHASSIS_MAC = 4;   // lldpChassisIdSubtype: macAddress
  const LLDP_PORT_MAC    = 3;   // lldpPortIdSubtype:    macAddress
  const LLDP_CHASSIS_LOCAL = 7; // lldpChassisIdSubtype: local = un nome scelto da chi amministra l'apparato
  const lldpId = v => (Buffer.isBuffer(v) && v.length === 6) ? macToStr(v) : bufToStr(v);
  lldpEntry(N_OID.lldpRemSysName,          (e, v) => { e.remoteDevice = bufToStr(v); });
  lldpEntry(N_OID.lldpRemChassisIdSubtype, (e, v) => { e._cidSub = bufToInt(v); });
  lldpEntry(N_OID.lldpRemChassisId,        (e, v) => { e._cid    = v; });
  lldpEntry(N_OID.lldpRemPortIdSubtype,    (e, v) => { e._pidSub = bufToInt(v); });
  lldpEntry(N_OID.lldpRemPortId,           (e, v) => { e._pid    = v; });
  lldpEntry(N_OID.lldpRemPortDesc,         (e, v) => { e._pdesc  = bufToStr(v); });
  lldpEntry(N_OID.lldpRemSysDesc,          (e, v) => { e.remotePlatform = bufToStr(v).slice(0, 200); });
  lldpEntry(N_OID.lldpRemSysCapEnabled,    (e, v) => { e.remoteCaps = Buffer.isBuffer(v) ? v.toString('hex') : ''; });

  // L'interpretazione arriva DOPO la raccolta: sottotipo e valore stanno in due
  // colonne diverse, e l'ordine con cui le percorriamo non deve contare.
  for (const e of Object.values(lldpMap)) {
    const pdesc = e._pdesc || '';

    // Chassis-id → MAC solo se il sottotipo dice che e' un MAC. Se dice altro
    // (7 = local, cioe' un nome scelto dall'amministratore) NON si inventa un
    // indirizzo: meglio nessun MAC che uno falso.
    e.remoteMac = (e._cidSub === undefined || e._cidSub === LLDP_CHASSIS_MAC)
      ? lldpMac(e._cid) : '';

    // …ed e' un NOME: l'unico che ha un vicino che non manda il SysName (PROFINET ci mette il nome di stazione; walk
    // pubbliche di un CP e di un UPS Siemens, e di PC). Solo testo leggibile, e solo dove il sottotipo lo dice.
    const localName = e._cidSub === LLDP_CHASSIS_LOCAL ? bufToStr(e._cid) : '';
    const illeggibile = [...localName].some(c => c.codePointAt(0) < 32 || c.codePointAt(0) === 127 || c.codePointAt(0) === 0xFFFD);
    e._chassisName = illeggibile ? '' : localName;

    if (e._pidSub === LLDP_PORT_MAC) {
      // La porta remota e' identificata da un MAC: e' un'identita' ESATTA, non un
      // nome. Va nel suo campo — scriverla in `remotePort` la manderebbe a cercare
      // fra i NOMI di porta, dove per definizione non puo' esserci, e la porta
      // finirebbe dedotta invece che letta. Come nome resta la descrizione.
      e.remotePortMac = lldpMac(e._pid);
      e.remotePort    = pdesc;
    } else if (e._pidSub !== undefined) {
      // Sottotipo noto e diverso da macAddress: e' testo, e testo resta.
      e.remotePort = bufToStr(e._pid) || pdesc;
    } else {
      // Agente senza la colonna del sottotipo: comportamento storico...
      e.remotePort = lldpId(e._pid) || pdesc;
      // ...con l'aggiunta del MAC scritto per esteso, che non e' un nome di porta.
      const m = macFromText(e._pid);
      if (m) { e.remotePortMac = m; e.remotePort = pdesc; }
    }
  }

  // --- LLDP management addresses → IP raggiungibile del vicino ---
  // lldpRemManAddrTable (IEEE 802.1AB): l'IP è codificato nell'indice OID, non nel valore.
  // Formato indice: .1.{col}.{timeFilter}.{localPortNum}.{remIdx}.{addrSubtype}.{addrLen}.{b1}.{b2}.{b3}.{b4}
  // addrSubtype=1 → IPv4 (4 byte); tutti gli altri sottotipi vengono ignorati.
  const LLDP_MAN_PFX = N_OID.lldpRemManAddr + '.1.';
  for (const [oid] of Object.entries(vbs)) {
    if (!oid.startsWith(LLDP_MAN_PFX)) continue;
    const parts = oid.slice(LLDP_MAN_PFX.length).split('.');
    // parts: [col, timeFilter, localPortNum, remIdx, addrSubtype, addrLen, b1, b2, b3, b4]
    if (parts.length < 10) continue;
    const addrSubtype = parseInt(parts[4]);
    const addrLen     = parseInt(parts[5]);
    if (addrSubtype !== 1 || addrLen !== 4) continue;   // solo IPv4
    const b = parts.slice(6, 10).map(Number);
    if (b.some(isNaN) || b[0] === 0 || b[0] === 127) continue;       // skip 0.x e loopback
    if (b[0] === 169 && b[1] === 254) continue;                       // skip link-local
    const ip  = b.join('.');
    const key = `${parts[2]}.${parts[3]}`;                            // localPortNum.remIdx
    if (!lldpMap[key]) lldpMap[key] = { localPortNum: parts[2], remoteIndex: parts[3] };
    if (!lldpMap[key].remoteIP) lldpMap[key].remoteIP = ip;
  }

  for (const entry of Object.values(lldpMap)) {
    // Identità del vicino: preferisci il SysName (hostname); se assente (es. device
    // che annunciano solo il chassis-id, come alcuni Zyxel) usa il MAC del chassis,
    // così resta agganciabile via match-by-MAC nel frontend. Senza ne' l'uno ne' l'altro, il nome «locale» del chassis.
    const dev = entry.remoteDevice || entry.remoteMac || entry._chassisName;
    if (!dev) continue;
    const lpn = parseInt(entry.localPortNum);
    // Il numero 0 non esiste (lldpPortNum va da 1): certi agenti lo scrivono comunque. Se l'apparato annuncia UNA sola porta
    // LLDP il vicino e' arrivato da quella; con piu' porte non si sceglie. «Una sola» si conta sulle porte LOCALI annunciate (le righe
    // della tabella, con o senza nome): contare solo quelle con un nome faceva scegliere l'unica nominata anche con un'altra senza nome.
    const announced = Object.keys(locPortName);
    const onlyLocalPort = lpn === 0 && announced.length === 1 ? locPortName[announced[0]] : '';
    neighbors.push({
      localPort:    locPortName[lpn] || ifName[lpn] || onlyLocalPort || `port${lpn}`,
      remoteDevice: dev,
      remotePort:   entry.remotePort  || '',
      // MAC della PORTA remota, quando il vicino identifica la porta cosi' invece
      // che col nome: e' l'aggancio esatto alla porta giusta, non una deduzione.
      remotePortMac: entry.remotePortMac || '',
      // La DESCRIZIONE della porta remota, quando e' altro dall'identificatore: il port-id puo' essere una stringa «locale» scelta dall'agente
      // (un Junos ci mette l'ifIndex: «509») e il nome dell'interfaccia sta allora qui («ge-0/0/0.0»). Chi cerca la porta la prova per seconda.
      remotePortDesc: (entry._pdesc && entry._pdesc !== entry.remotePort) ? entry._pdesc : '',
      remoteIP:     entry.remoteIP    || '',
      remoteMac:    entry.remoteMac   || '',
      // Prove di TIPO (lib/neighbor-type.js): modello e capabilities, come annunciate.
      remotePlatform: entry.remotePlatform || '',
      remoteCaps:   entry.remoteCaps  || '',
      protocol:     'LLDP',
    });
  }

  // --- CDP remote entries ---
  const cdpMap = {};

  function cdpEntry(base, setter) {
    for (const [oid, val] of Object.entries(vbs)) {
      if (!oid.startsWith(base + '.')) continue;
      const parts = oid.slice(base.length + 1).split('.');
      if (parts.length < 2) continue;
      const localIfIndex = parts[0];
      const remoteIndex  = parts[1];
      const key = `${localIfIndex}.${remoteIndex}`;
      if (!cdpMap[key]) cdpMap[key] = { localIfIndex, remoteIndex };
      setter(cdpMap[key], val);
    }
  }

  cdpEntry(N_OID.cdpDeviceId,   (e, v) => { e.remoteDevice = bufToStr(v); });
  cdpEntry(N_OID.cdpDevicePort, (e, v) => { e.remotePort   = bufToStr(v); });
  cdpEntry(N_OID.cdpAddressType,(e, v) => { e.remoteAddrType = bufToInt(v); });
  cdpEntry(N_OID.cdpPlatform,   (e, v) => { e.remotePlatform = bufToStr(v).slice(0, 200); });
  cdpEntry(N_OID.cdpCapabilities,(e, v) => { e.remoteCaps = Buffer.isBuffer(v) ? v.toString('hex') : ''; });
  cdpEntry(N_OID.cdpAddress,    (e, v) => {
    // cdpCacheAddress:
    //  - molti device: 4 byte IPv4 puri
    //  - alcuni Cisco: 1 byte type + 4 byte IPv4
    const buf = Buffer.isBuffer(v) ? v : Buffer.alloc(0);
    if (buf.length === 4) {
      e.remoteIP = `${buf[0]}.${buf[1]}.${buf[2]}.${buf[3]}`;
    } else if (buf.length >= 5 && buf[0] === 1) {
      e.remoteIP = `${buf[1]}.${buf[2]}.${buf[3]}.${buf[4]}`;
    } else if ((e.remoteAddrType === 1) && buf.length >= 4) {
      e.remoteIP = `${buf[0]}.${buf[1]}.${buf[2]}.${buf[3]}`;
    }
  });

  for (const entry of Object.values(cdpMap)) {
    if (!entry.remoteDevice) continue;
    const ix = parseInt(entry.localIfIndex);
    neighbors.push({
      localPort:    ifName[ix] || `ifIndex:${ix}`,
      remoteDevice: entry.remoteDevice,
      remotePort:   entry.remotePort || '',
      remoteIP:     usableNeighborIp(entry.remoteIP),
      remotePlatform: entry.remotePlatform || '',
      remoteCaps:   entry.remoteCaps || '',
      protocol:     'CDP',
    });
  }

  // ---- MAC FDB table (Layer 3: cross-switch inference) ----------------------
  //
  // Builds: fdbTable = { "aa:bb:cc:dd:ee:ff" → "GigabitEthernet0/1", ... }
  // Only includes dynamically learned MACs (dot1dTpFdbStatus = 3).
  // The frontend can cross-reference these MACs with known interface MACs
  // (from /api/poll ifPhysAddress) to infer physical adjacency.

  // Step 1 – bridge port number → ifIndex
  const bpToIf = {};
  for (const [oid, val] of Object.entries(vbs)) {
    if (!oid.startsWith(N_OID.bridgePortIf + '.')) continue;
    bpToIf[lastIdx(oid)] = bufToInt(val);
  }

  // Step 2a – BRIDGE-MIB status map: mac → status
  const fdbStatusMap = {};
  for (const [oid, val] of Object.entries(vbs)) {
    if (!oid.startsWith(N_OID.fdbStatus + '.')) continue;
    const suffix = oid.slice(N_OID.fdbStatus.length + 1).split('.');
    if (suffix.length !== 6) continue;
    const mac = suffix.map(b => parseInt(b, 10).toString(16).padStart(2, '0')).join(':');
    fdbStatusMap[mac] = bufToInt(val);
  }

  // Step 2b – Q-BRIDGE status map: "fdbId|mac" → status
  const qfdbStatusMap = {};
  for (const [oid, val] of Object.entries(vbs)) {
    if (!oid.startsWith(N_OID.qfdbStatus + '.')) continue;
    const suffix = oid.slice(N_OID.qfdbStatus.length + 1).split('.');
    if (suffix.length < 7) continue; // fdbId + 6 byte MAC
    const fdbId = parseInt(suffix[0], 10);
    if (!Number.isFinite(fdbId)) continue;
    const mac = suffix.slice(-6).map(b => parseInt(b, 10).toString(16).padStart(2, '0')).join(':');
    qfdbStatusMap[`${fdbId}|${mac}`] = bufToInt(val);
  }

  // Alcuni vendor restituiscono nella FDB il bridge-port number (standard),
  // altri direttamente l'ifIndex. Supportiamo entrambe le codifiche.
  const resolveIfIdxFromFdbPort = bpNum => {
    if (!Number.isFinite(bpNum) || bpNum <= 0) return undefined;
    if (bpToIf[bpNum] !== undefined) return bpToIf[bpNum];  // bridge-port → ifIndex
    if (ifName[bpNum] !== undefined) return bpNum;          // già ifIndex
    return undefined;
  };

  // Step 3a – BRIDGE-MIB fdbTable: mac → ifName (only status=3, learned)
  const fdbTable = {};
  for (const [oid, val] of Object.entries(vbs)) {
    if (!oid.startsWith(N_OID.fdbPort + '.')) continue;
    const suffix = oid.slice(N_OID.fdbPort.length + 1).split('.');
    if (suffix.length !== 6) continue;
    const mac = suffix.map(b => parseInt(b, 10).toString(16).padStart(2, '0')).join(':');
    if (fdbStatusMap[mac] !== 3) continue;   // only dynamically learned
    const bpNum = bufToInt(val);
    const ifIdx = resolveIfIdxFromFdbPort(bpNum);
    if (ifIdx !== undefined && ifName[ifIdx]) {
      fdbTable[mac] = ifName[ifIdx];
    }
  }

  // Step 3b – Q-BRIDGE fallback/merge (VLAN-aware, solo se learned).
  // fdbVlan: MAC → VLAN id. La Q-BRIDGE FDB e' indicizzata per fdbId, che con
  // IVL (Independent VLAN Learning, default sugli switch enterprise) coincide con
  // la VLAN; con SVL puo' non coincidere (best-effort, lato client c'e' fallback).
  const fdbVlan = {};
  for (const [oid, val] of Object.entries(vbs)) {
    if (!oid.startsWith(N_OID.qfdbPort + '.')) continue;
    const suffix = oid.slice(N_OID.qfdbPort.length + 1).split('.');
    if (suffix.length < 7) continue; // fdbId + 6 byte MAC
    const fdbId = parseInt(suffix[0], 10);
    if (!Number.isFinite(fdbId)) continue;
    const mac = suffix.slice(-6).map(b => parseInt(b, 10).toString(16).padStart(2, '0')).join(':');
    if (qfdbStatusMap[`${fdbId}|${mac}`] !== 3) continue; // only dynamically learned
    if (fdbVlan[mac] === undefined) fdbVlan[mac] = fdbId;  // VLAN del MAC (best-effort)
    const bpNum = bufToInt(val);
    const ifIdx = resolveIfIdxFromFdbPort(bpNum);
    if (ifIdx !== undefined && ifName[ifIdx]) {
      if (!fdbTable[mac]) fdbTable[mac] = ifName[ifIdx];
    }
  }

  // Step 3c – FDB lette VLAN per VLAN (v. `_collectVlanFdb`). Cio' che era gia' in tabella viene dalla community semplice,
  // cioe' dalla VLAN 1. La VLAN di un MAC si dichiara solo se e' una: il MAC di un trunk sta in piu' VLAN.
  if (vlanFdb && vlanFdb.tables.length) {
    const seenIn = {};
    for (const mac of Object.keys(fdbTable)) seenIn[mac] = new Set([1]);
    for (const [vlan, table] of vlanFdb.tables) {
      const portIf = {}, status = {};
      for (const [oid, val] of Object.entries(table)) {
        if (oid.startsWith(N_OID.bridgePortIf + '.')) portIf[lastIdx(oid)] = bufToInt(val);
        else if (oid.startsWith(N_OID.fdbStatus + '.')) status[oid.slice(N_OID.fdbStatus.length + 1)] = bufToInt(val);
      }
      for (const [oid, val] of Object.entries(table)) {
        if (!oid.startsWith(N_OID.fdbPort + '.')) continue;
        const key = oid.slice(N_OID.fdbPort.length + 1), suffix = key.split('.');
        if (suffix.length !== 6 || status[key] !== 3) continue;
        const bpNum = bufToInt(val);
        const ifIdx = portIf[bpNum] !== undefined ? portIf[bpNum] : resolveIfIdxFromFdbPort(bpNum);
        if (ifIdx === undefined || !ifName[ifIdx]) continue;
        const mac = suffix.map(b => parseInt(b, 10).toString(16).padStart(2, '0')).join(':');
        if (!fdbTable[mac]) fdbTable[mac] = ifName[ifIdx];
        (seenIn[mac] || (seenIn[mac] = new Set())).add(vlan);
      }
    }
    for (const [mac, vlans] of Object.entries(seenIn)) {
      const [vlan] = vlans;
      if (vlans.size === 1 && vlan !== 1) fdbVlan[mac] = vlan;
    }
  }

  // ---- ARP table (Layer 3 fallback: MAC → IP) -------------------------------
  // ipNetToMediaEntry index: { ifIndex, ipAddress }.
  // Usiamo sia l'IP dal valore (arpIp) sia, come fallback, dall'indice OID.
  const arpIpByKey = {};
  const arpMacByKey = {};
  const arpTypeByKey = {};
  const _isIPv4Str = s => /^\d{1,3}(\.\d{1,3}){3}$/.test(String(s || '').trim());

  for (const [oid, val] of Object.entries(vbs)) {
    if (oid.startsWith(N_OID.arpIp + '.')) {
      const parts = oid.slice(N_OID.arpIp.length + 1).split('.');
      if (parts.length < 5) continue; // ifIndex + 4 ottetti IPv4
      const ifIdx = parseInt(parts[0], 10);
      if (!Number.isFinite(ifIdx)) continue;
      const key = parts.join('.');
      // Valore può essere stringa ip oppure OctetString(4)
      let ip;
      if (Buffer.isBuffer(val) && val.length >= 4) ip = `${val[0]}.${val[1]}.${val[2]}.${val[3]}`;
      else ip = String(val || '').trim();
      if (!_isIPv4Str(ip)) ip = parts.slice(-4).join('.');
      if (_isIPv4Str(ip)) arpIpByKey[key] = ip;
      continue;
    }
    if (oid.startsWith(N_OID.arpPhys + '.')) {
      const parts = oid.slice(N_OID.arpPhys.length + 1).split('.');
      if (parts.length < 5) continue; // ifIndex + 4 ottetti IPv4
      const key = parts.join('.');
      const mac = macToStr(Buffer.isBuffer(val) ? val : Buffer.alloc(0));
      if (mac) arpMacByKey[key] = mac;
      continue;
    }
    if (oid.startsWith(N_OID.arpType + '.')) {
      const parts = oid.slice(N_OID.arpType.length + 1).split('.');
      if (parts.length < 5) continue;
      const key = parts.join('.');
      arpTypeByKey[key] = bufToInt(val);
      continue;
    }
  }

  // wifiNbr: MAC di vicini L3 (ARP/ND) appresi su un'interfaccia WIRELESS del device.
  // Segnale di associazione wireless UNIVERSALE — la tabella vicini è implementata
  // ovunque (Windows/Linux/SoftAP inclusi), a differenza della FDB bridge che i PC non
  // espongono. L'ifIndex è il primo elemento dell'indice OID in entrambe le tabelle.
  const wifiNbr = new Set();
  const arpTable = {};
  for (const [key, ip] of Object.entries(arpIpByKey)) {
    const mac = arpMacByKey[key];
    if (!mac) continue;
    const t = arpTypeByKey[key] || 0;
    // Preferisci entry dinamiche, ma accetta statiche se non c'è alternativa.
    if (!(t === 3 || t === 4 || t === 0)) continue;
    if (!arpTable[mac]) arpTable[mac] = ip;
    const nbrIf = ifName[key.split('.')[0]];              // ipNetToMedia index = ifIndex.ip
    if (isWirelessInterface(nbrIf, ifType[key.split('.')[0]])) wifiNbr.add(mac);
  }

  // ---- Neighbor cache unificata (IP-MIB ipNetToPhysicalTable) ----------------
  // ADDITIVA rispetto all'ARP legacy sopra: le righe IPv4 CONFLUISCONO nell'arpTable
  // esistente (superset, solo gap-fill → arpTable resta BYTE-IDENTICA se la tabella
  // fisica è assente); le righe IPv6 (vicini ND) vanno in ndTable { mac -> [ip6…] }.
  const ndTable = {};
  const _physType = {};
  const _physState = {};
  for (const [oid, val] of Object.entries(vbs)) {
    if (oid.startsWith(N_OID.physType + '.'))  _physType[oid.slice(N_OID.physType.length + 1)]   = bufToInt(val);
    else if (oid.startsWith(N_OID.physState + '.')) _physState[oid.slice(N_OID.physState.length + 1)] = bufToInt(val);
  }
  for (const [oid, val] of Object.entries(vbs)) {
    if (!oid.startsWith(N_OID.physPhys + '.')) continue;
    const parts = oid.slice(N_OID.physPhys.length + 1).split('.');
    if (parts.length < 3) continue;                       // ifIndex + addrType + addrLen minimo
    const addrType = parseInt(parts[1], 10);
    const addrLen  = parseInt(parts[2], 10);
    if (!Number.isFinite(addrType) || !Number.isFinite(addrLen)) continue;
    const bytes = parts.slice(3, 3 + addrLen).map(n => parseInt(n, 10));
    if (bytes.length !== addrLen || bytes.some(b => !Number.isFinite(b) || b < 0 || b > 255)) continue;
    const mac = macToStr(Buffer.isBuffer(val) ? val : Buffer.alloc(0));
    if (!mac) continue;                                   // physaddr vuoto = entry incomplete → salta
    const _key = parts.join('.');
    if (_physType[_key] === 2) continue;                  // ipNetToPhysicalType invalid(2) → salta
    // SNMP-M3 (audit 2026-07-21): ipNetToPhysicalState invalid(5) → la mappatura IP→MAC
    // non è (più) valida, non prova un vicino VIVO. La ND alimenta la presenza VERDE
    // cross-subnet: una entry invalid non deve inventare presenza. incomplete(7) è già
    // esclusa dal MAC vuoto sopra; reachable/stale/delay/probe restano (osservazione recente).
    if (_physState[_key] === 5) continue;
    // ipNetToPhysical index = ifIndex.addrType.addrLen.<addr…> → parts[0] = ifIndex.
    // Un vicino (v4 o v6) su interfaccia radio = associazione wireless (come l'ARP legacy).
    if (isWirelessInterface(ifName[parts[0]], ifType[parts[0]])) wifiNbr.add(mac);
    if (addrType === 1 && addrLen === 4) {
      const ip = bytes.join('.');
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && !arpTable[mac]) arpTable[mac] = ip;   // gap-fill IPv4
    } else if (addrType === 2 && addrLen === 16) {
      const ip6 = bytesToIpv6(bytes);
      if (ip6) {
        if (!ndTable[mac]) ndTable[mac] = [];
        if (!ndTable[mac].includes(ip6)) ndTable[mac].push(ip6);
      }
    }
  }

  // ---- wifiIfs: nomi delle interfacce WIRELESS del device (ieee80211 o nome-radio) ----
  // La FDB indicizza per ifName; l'auto-link userà questo set per capire quali MAC
  // sono appresi via RADIO (associazione wireless) invece che su porta ethernet — la
  // chiave dell'apparato tutt'uno (router+AP+switch), la cui FDB contiene già i client
  // wireless. Predicato PURO condiviso col fallback client (lib/wifi-assoc.js).
  const ifTypeByName = {};
  for (const [idx, name] of Object.entries(ifName)) {
    if (name != null && name !== '') ifTypeByName[name] = ifType[idx];
  }
  const wifiIfs = wirelessIfNames(ifTypeByName);

  return { hostname, neighbors, fdbTable, fdbVlan, arpTable, ndTable, wifiIfs, wifiNeighborMacs: Array.from(wifiNbr), wifiStations: readStations(vbs),
    ...(vlanFdb && vlanFdb.unread.length ? { fdbVlansUnread: vlanFdb.unread } : {}) };
}

// ---- La tabella MAC, VLAN per VLAN ------------------------------------------
// Sugli switch Cisco la BRIDGE-MIB e' una per VLAN: la community semplice mostra la sola VLAN 1, le altre si chiedono con
// `community@vlan` (in SNMPv3 col contesto `vlan-N`). Misurato il 17/12/2026 su un Catalyst 9000v: 1 MAC con la community
// semplice, i due PC delle VLAN 10 e 20 solo cosi'. Le immagini IOL e vIOS non rispondono alle community per VLAN.
// L'elenco delle VLAN viene dalla CISCO-VTP-MIB: come ogni MIB di un fornitore si legge solo dove l'apparato dice di essere
// suo (v. `_baseApplies`). Una VLAN senza risposta resta «non letta», che non vuol dire vuota.
const VTP_VLAN_STATE = OID.vtpVlanState;   // .<dominio>.<vlan>, 1 = operational
const VLAN_FDB_BASES = [N_OID.bridgePortIf, N_OID.fdbPort, N_OID.fdbStatus];
const VLAN_FDB_GIVE_UP = 2;          // VLAN mute di fila, senza che nessuna abbia mai risposto: l'agente non sa farlo
const VLAN_FDB_MAX_TIMEOUT = 2000;   // chi non sa farlo costa al piu' 2 VLAN x (2 s + un ritentativo) = 8 s

// Le VLAN da chiedere: operative, senza la 1 (la porta la community semplice) e senza le 1002-1005 (FDDI e Token Ring).
function _vlansToIndex(vbs) {
  const out = new Set();
  for (const [oid, val] of Object.entries(vbs)) {
    if (!oid.startsWith(VTP_VLAN_STATE + '.') || bufToInt(val) !== 1) continue;
    const vlan = lastIdx(oid);
    if (vlan > 1 && vlan <= 4094 && (vlan < 1002 || vlan > 1005)) out.add(vlan);
  }
  return [...out].sort((a, b) => a - b);
}

// La configurazione che interroga UNA VLAN, o `null` se l'utente ha gia' scelto lui community indicizzata o contesto.
function _vlanSessionCfg(driver, cfg, vlan) {
  if (driver === 'snmp-v3') return cfg.v3context ? null : { ...cfg, v3context: `vlan-${vlan}` };
  const community = cfg.community || 'public';
  return community.includes('@') ? null : { ...cfg, community: `${community}@${vlan}` };
}

// Legge le VLAN una alla volta. `openSession(vlan)` apre la sessione indicizzata. Ritorna `{ tables: [[vlan, vbs]], unread }`.
async function _readVlanFdb(vlans, openSession, opts = {}) {
  const tables = [], unread = [];
  let silent = 0;
  for (let i = 0; i < vlans.length; i++) {
    const vlan = vlans[i];
    if ((opts.deadline && Date.now() >= opts.deadline) || (!tables.length && silent >= VLAN_FDB_GIVE_UP)) { unread.push(...vlans.slice(i)); break; }
    let session = null;
    const vbs = {}, failed = new Set();
    try {
      session = openSession(vlan);
      for (const base of VLAN_FDB_BASES) {
        await _runWalks(session, [base], vbs, 'SNMP-VLAN', 1, { failed, retryBases: new Set(), deadline: opts.deadline });
        if (failed.size) break;   // muta sulla prima tabella: le altre non si chiedono
      }
    } catch (_) { failed.add('session'); }
    finally { try { session?.close(); } catch (_) { /* ignore */ } }
    if (failed.size) { unread.push(vlan); silent++; }
    else tables.push([vlan, vbs]);
  }
  return { tables, unread };
}

// `null` = non c'e' niente da chiedere VLAN per VLAN.
async function _collectVlanFdb(session, vbs, { driver, host, port, timeout, cfg }) {
  const under = base => Object.keys(vbs).some(oid => oid.startsWith(base + '.'));
  if (!under(N_OID.sysName) || under(N_OID.qfdbPort)) return null;   // apparato giu', o le VLAN sono gia' arrivate con la Q-BRIDGE
  if (!_baseApplies(VTP_VLAN_STATE, _basePen(String(vbs[`${N_OID.sysObjectId}.0`] || '')))) return null;
  const deadline = _walkDeadline(timeout, 6, 30000);
  const state = {};
  await _runWalks(session, [VTP_VLAN_STATE], state, 'SNMP-VLAN', 1, { retryBases: new Set(), deadline });
  const vlans = _vlansToIndex(state);
  if (!vlans.length || !_vlanSessionCfg(driver, cfg, vlans[0])) return null;
  const each = Math.min(timeout, VLAN_FDB_MAX_TIMEOUT);
  const out = await _readVlanFdb(vlans, vlan => _createSnmpSession(driver, host, port, each, _vlanSessionCfg(driver, cfg, vlan)), { deadline });
  if (out.unread.length) snmpWarn(`  [SNMP-VLAN] ${host}: tabella MAC non letta per ${out.unread.length} VLAN su ${vlans.length} (${out.unread.slice(0, 12).join(', ')}${out.unread.length > 12 ? ', …' : ''})`);
  return out;
}

// ---- public API: neighbour discovery ----------------------------------------

async function pollNeighbors(cfg) {
  const host    = (cfg.host || '').trim();
  const port    = parseInt(cfg.port)    || 161;
  const timeout = (parseInt(cfg.timeout) || 5) * 1000;
  const driver  = (cfg.driver || '').toLowerCase();

  if (!host) throw new Error('Host/IP mancante');

  let session;
  try {
    session = _createSnmpSession(driver, host, port, timeout, cfg);
    // Budget stretto per la walk vicini (topologia = arricchimento): 3× il timeout,
    // pavimento 15s. Cappa il caso "firewall che risponde solo a sysName" a ~15s
    // invece dei ~70s misurati dal vivo (timeout su ogni subtree × #subtree).
    const vbs = await walkNeighbors(session, { deadline: _walkDeadline(timeout, 3, 15000) });
    const vlanFdb = await _collectVlanFdb(session, vbs, { driver, host, port, timeout, cfg });
    return extractNeighbors(vbs, vlanFdb);
  } finally {
    try { session?.close(); } catch (_) { /* ignore */ }
  }
}

// Un agente SNMPv3 REALE fornisce il proprio engineID autorevole durante la USM
// engine-discovery (RFC 3414); un host SENZA SNMP — o morto — non lo fa, e
// net-snmp resta col PROPRIO engine LOCALE. Quindi "engine remoto scoperto" =
// engineID autorevole presente E DIVERSO da quello locale. Vendor-neutral e
// indipendente dalla versione della libreria: nessun PEN/prefisso hardcoded.
// Chiude il FALSO positivo "v3 needs-credentials" sugli host vivi ma non-SNMP
// (VPCS/PC/IoT): un ICMP port-unreachable produce un ResponseInvalidError — NON
// un timeout — che prima veniva scambiato per "agente v3 vivo".
function _v3RemoteEngineDiscovered(session) {
  try {
    const auth = session && session.msgSecurityParameters && session.msgSecurityParameters.msgAuthoritativeEngineID;
    if (!auth || !auth.length) return false;
    const local = session && session.engine && session.engine.engineID;
    const authHex  = Buffer.from(auth).toString('hex');
    const localHex = (local && local.length) ? Buffer.from(local).toString('hex') : '';
    return authHex !== localHex;
  } catch (_) { return false; }
}

// Il motore SNMPv3 dell'agente, come lo dichiara nella scoperta (RFC 3414, senza credenziali):
// engineID, quante volte e' ripartito e da quanti secondi gira. Da qui l'ISTANTE di accensione
// (ora della sonda − engineTime): due indirizzi con lo stesso engineID, lo stesso numero di riavvii
// e lo stesso istante sono un agente solo (host-merge). L'engineID da solo non basta: ci sono
// apparati che escono di fabbrica con lo stesso. Vuoto, troppo corto, tutto zeri, contatori a zero
// o bloccati al massimo => null, nessuna identita' inventata.
function _v3EngineFacts(params, localEngineId, nowMs) {
  try {
    const raw = params && params.msgAuthoritativeEngineID;
    if (!raw || raw.length < 5) return null;
    const hex = Buffer.from(raw).toString('hex');
    if (/^0+$/.test(hex)) return null;
    if (localEngineId && localEngineId.length && hex === Buffer.from(localEngineId).toString('hex')) return null;
    const boots = Number(params.msgAuthoritativeEngineBoots);
    const time = Number(params.msgAuthoritativeEngineTime);
    if (!(boots > 0 && boots < 2147483647 && time > 0)) return null;
    return { engineId: hex, engineBoots: boots, engineBootAt: Math.round(nowMs / 1000) - time };
  } catch (_) { return null; }
}
function _sessionEngineFacts(session) {
  return _v3EngineFacts(session && session.msgSecurityParameters, session && session.engine && session.engine.engineID, Date.now());
}

// Che cosa l'apparato dichiara di SAPER FARE, dalle MIB standard che pubblica: un GETNEXT sui due sottoalberi, e la
// risposta conta solo se resta dentro (altrimenti e' il primo OID di quello che viene dopo).
// Per l'UPS conta la sezione BATTERIA: un router pubblica righe dell'UPS-MIB (linee in ingresso e fasi in uscita)
// senza essere un UPS (misurato dal vivo il 03/12/2026).
const FUNCTION_MIBS = { printer: '1.3.6.1.2.1.43', ups: '1.3.6.1.2.1.33.1.2' };
function _probeFunctions(cfg, driverUsed) {
  const keys = Object.keys(FUNCTION_MIBS);
  const timeout = Math.min((parseInt(cfg.timeout) || 2), 2) * 1000;
  return new Promise(resolve => {
    let session = null, settled = false, guard = null;
    const done = (r) => { if (settled) return; settled = true; clearTimeout(guard); try { session && session.close(); } catch (_) {} resolve(r); };
    guard = setTimeout(() => done(null), timeout + 300);
    try {
      session = _createSnmpSession(driverUsed, (cfg.host || '').trim(), parseInt(cfg.port) || 161, timeout, cfg, 0);
      session.getNext(keys.map(k => FUNCTION_MIBS[k]), (err, vbs) => {
        if (err || !Array.isArray(vbs)) return done(null);
        const out = {};
        keys.forEach((k, i) => { if (vbs[i] && !snmp.isVarbindError(vbs[i]) && String(vbs[i].oid).startsWith(FUNCTION_MIBS[k] + '.')) out[k] = true; });
        done(Object.keys(out).length ? out : null);
      });
    } catch (_) { done(null); }
  });
}

async function probe(cfg) {
  const r = await _probeIdentity(cfg);
  if (r && r.reachable && !r.needsCredentials) {
    const functions = await _probeFunctions(cfg, r.driverUsed);
    if (functions) r.functions = functions;
  }
  return r;
}

// ---- public API: lightweight probe (per discovery subnet) -------------------
// Esegue solo un GET su sysDescr/sysName/sysObjectID — nessuna walk completa.
// Restituisce { reachable, hostname, descr, objectId } in max timeout secondi.
//
// Per v1/v2c: invia entrambe le versioni in parallelo e accetta la prima che
// risponde. Questo gestisce router (es. Cisco IOS/VIOS) configurati con solo
// una versione, senza aumentare il tempo di scansione.

async function _probeIdentity(cfg) {
  const host    = (cfg.host || '').trim();
  const port    = parseInt(cfg.port)    || 161;
  const timeout = Math.min((parseInt(cfg.timeout) || 2), 5) * 1000;
  const driver  = (cfg.driver || 'snmp-v2c').toLowerCase();

  if (!host) return { reachable: false, error: 'Host mancante' };

  const OIDS_PROBE = [
    '1.3.6.1.2.1.1.1.0', // sysDescr
    '1.3.6.1.2.1.1.5.0', // sysName
    '1.3.6.1.2.1.1.2.0', // sysObjectID
    '1.3.6.1.2.1.1.7.0', // sysServices
    // ENTITY-MIB entPhysicalModelName del chassis (indice 1): modello ESATTO standard e
    // vendor-neutral ("DS918+", "GS1900-8", "C9300-24T") dove il device lo implementa.
    // Un solo GET in piu'; se il device non ha ENTITY-MIB torna un varbind-error -> ignorato.
    '1.3.6.1.2.1.47.1.1.1.1.13.1',
    // entPhysicalSerialNum del chassis (indice 1): matricola ESATTA, standard e
    // vendor-neutral. Chiave AUTOREVOLE per fondere le NIC di uno stesso apparato
    // (lib/host-merge.js): due IP che rispondono con lo STESSO serial = un box solo.
    // Un GET in piu'; assente -> varbind-error ignorato, nessuna fusione inventata.
    '1.3.6.1.2.1.47.1.1.1.1.11.1',
    // Instrada o fa da ponte: ipForwarding (IP-MIB, 1 = instrada, 2 = no) e dot1dBaseNumPorts (BRIDGE-MIB). Uno switch
    // ha porte di ponte, un router no: lo dice la classificazione, che prima leggeva il banner.
    '1.3.6.1.2.1.4.1.0',
    '1.3.6.1.2.1.17.1.2.0',
  ];

  // Ogni probe ritorna un handle { promise, close }. close() interrompe SUBITO
  // la sessione (libera il socket UDP) ed è chiamato sui probe PERDENTI appena un
  // altro vince in anticipo: così le sessioni non si accumulano durante lo scan
  // (era la causa dello stallo — con l'early-return le sessioni v1/v3 orfane
  // restavano aperte fino al loro timeout → esaurimento socket). Un GUARD
  // garantisce inoltre che OGNI probe si risolva entro timeout+margine: net-snmp
  // v3 a volte non richiama la callback e senza guard la Promise resterebbe
  // pendente per sempre (hang del batch → server non risponde).
  function _mkProbe(drv, v3detect) {
    let session = null, guard = null, resolveFn = null;
    const handle = { promise: null, close: null, isV3: !!v3detect, settled: false, result: null };
    const done = (r) => {
      if (handle.settled) return; handle.settled = true; handle.result = r;
      if (guard) clearTimeout(guard);
      try { session && session.close(); } catch(_) {}
      if (resolveFn) resolveFn(r);
    };
    handle.promise = new Promise(resolve => {
      resolveFn = resolve;
      const sessCfg = v3detect ? { v3user: '', v3secLevel: 'noAuthNoPriv' } : cfg;
      try { session = _createSnmpSession(v3detect ? 'snmp-v3' : drv, host, port, timeout, sessCfg, 0); }
      catch (e) { return done({ reachable: false, error: e.message }); }
      guard = setTimeout(() => done({ reachable: false, error: 'guard' }), timeout + 600);
      try {
        session.get(OIDS_PROBE, (err, vbs) => {
          if (err) {
            // v3 detect: "agente v3 vivo senza credenziali" SOLO se net-snmp ha
            // scoperto un engineID REMOTO reale (vedi _v3RemoteEngineDiscovered).
            // Un errore != timeout da solo NON basta: un host non-SNMP risponde
            // con ResponseInvalidError (ICMP port-unreachable) senza engine remoto.
            if (v3detect && !(err instanceof snmp.RequestTimedOutError) && _v3RemoteEngineDiscovered(session))
              return done({ reachable: true, driverUsed: 'snmp-v3', needsCredentials: true, engine: _sessionEngineFacts(session) });
            return done({ reachable: false, error: err.message });
          }
          const hasData = Array.isArray(vbs) && vbs.some(vb => !snmp.isVarbindError(vb));
          if (!hasData) {
            // v3 detect: ha risposto ma senza dati leggibili (noAuthNoPriv) → v3 da
            // configurare, ma SOLO se l'engine remoto e' stato davvero scoperto.
            if (v3detect && _v3RemoteEngineDiscovered(session)) return done({ reachable: true, driverUsed: 'snmp-v3', needsCredentials: true, engine: _sessionEngineFacts(session) });
            return done({ reachable: false, error: 'No data' });
          }
          done({
            reachable: true, driverUsed: v3detect ? 'snmp-v3' : drv,
            engine: v3detect ? _sessionEngineFacts(session) : null,
            descr:    bufToStr(vbs[0]?.value || ''),
            hostname: bufToStr(vbs[1]?.value || ''),
            objectId: String(vbs[2]?.value  || ''),
            sysServices: bufToInt(vbs[3]?.value || 0),
            ipForwarding: (vbs[6] && !snmp.isVarbindError(vbs[6])) ? bufToInt(vbs[6].value || 0) : 0,
            bridgePorts: (vbs[7] && !snmp.isVarbindError(vbs[7])) ? bufToInt(vbs[7].value || 0) : 0,
            // ENTITY-MIB model (opzionale): solo se il varbind non e' un errore.
            model: (vbs[4] && !snmp.isVarbindError(vbs[4])) ? bufToStr(vbs[4].value || '') : '',
            // matricola del chassis: chiave same-chassis (host-merge). Vuota se il
            // device non espone ENTITY-MIB -> nessuna fusione, mai una inventata.
            serialNumber: (vbs[5] && !snmp.isVarbindError(vbs[5])) ? bufToStr(vbs[5].value || '') : '',
          });
        });
      } catch (e) { done({ reachable: false, error: e.message }); }
    });
    handle.close = () => done({ reachable: false, error: 'aborted' });
    return handle;
  }

  // v3 esplicito: solo rilevamento engineID, nessuna credenziale.
  if (driver === 'snmp-v3') return _mkProbe(null, true).promise;

  // v1/v2c: i router Cisco IOS/VIOS possono parlare solo una delle due. 'auto'
  // aggiunge il rilevamento v3 (fallback). PERFORMANCE: ritorna appena UNA
  // versione risponde CON DATI (no attesa dei timeout altrui) e CHIUDE subito i
  // perdenti. Se nessuna dà dati si attende tutto e si tiene il migliore (per
  // 'auto': l'eventuale device v3 rilevato senza credenziali = "da configurare").
  const handles = (driver === 'snmp-v1')
    ? [_mkProbe('snmp-v1', false)]
    : [_mkProbe('snmp-v2c', false), _mkProbe('snmp-v1', false)];
  if (driver === 'auto') handles.push(_mkProbe(null, true));

  // RILEVAMENTO MULTI-VERSIONE + performance:
  // - ritorna appena v2c/v1 danno DATI (no attesa dei timeout altrui);
  // - ma concede una piccola GRAZIA al rilevamento v3 (che fa 2 RTT, più lento di
  //   v2c) per dichiararsi → i device dual-config v2c+v3 mostrano ENTRAMBE le
  //   versioni senza pagare il timeout v3 pieno (gli host non-v3 aspettano solo
  //   la grazia, poche centinaia di ms);
  // - se nessuna versione dà dati, attende tutto e tiene il migliore (per 'auto':
  //   l'eventuale device v3 rilevato senza credenziali = "da configurare").
  const GRACE_MS = Math.min(300, Math.floor(timeout / 2));
  const v3h = handles.find(h => h.isV3) || null;
  return new Promise(resolve => {
    let remaining = handles.length, done = false, best = { reachable: false }, dataResult = null, grace = null;
    const seen = [];
    const versionsOf = () => [...new Set(seen.filter(x => x && x.reachable && x.driverUsed).map(x => x.driverUsed))];
    const finish = () => {
      if (done) return; done = true; if (grace) clearTimeout(grace);
      handles.forEach(h => h.close());   // chiude probe ancora aperti (no socket leak)
      const r = dataResult || best;
      const vers = versionsOf();
      // Il motore lo dichiara la sonda v3 anche quando i DATI sono arrivati da v2c: si porta con se'.
      const engine = (seen.find(x => x && x.engine) || {}).engine || null;
      resolve({ ...r, engine, snmpVersions: vers.length ? vers : (r.driverUsed ? [r.driverUsed] : []) });
    };
    handles.forEach(h => h.promise.then(r => {
      seen.push(r);
      if (r && r.reachable && !r.needsCredentials && !dataResult) {
        dataResult = r;                          // dati (v2c/v1) presi...
        grace = setTimeout(finish, GRACE_MS);    // ...ma diamo una grazia al v3
      }
      if (r && r.reachable && !best.reachable) best = r;
      // chiudi se: ho i dati E il v3 si è già pronunciato (o non c'è probe v3); o tutto risolto
      if (dataResult && (!v3h || v3h.settled)) return finish();
      if (--remaining === 0) return finish();
    }).catch(() => { if (--remaining === 0) finish(); }));
  });
}

// ---- Power: UPS (UPS-MIB RFC 1628) / ATS (APC PowerNet) --------------------
// GET sugli OID scalari (non una walk: i power device non hanno interfacce utili)
// e normalizzazione via lib/power-mib.js (pura). kind = 'ups' | 'ats'.
const POWER_MIB = require('../lib/power-mib.js');

async function pollPower(cfg, kind) {
  const host    = (cfg.host || '').trim();
  const port    = parseInt(cfg.port) || 161;
  const timeout = Math.min((parseInt(cfg.timeout) || 3), 8) * 1000;
  const driver  = (cfg.driver || 'snmp-v2c').toLowerCase();
  if (!host) throw new Error('Host/IP mancante');

  const oidMap = POWER_MIB.POWER_OIDS[kind === 'ats' ? 'ats' : 'ups'];
  const keys = Object.keys(oidMap);
  const oids = keys.map(k => oidMap[k]);

  let session;
  try { session = _createSnmpSession(driver, host, port, timeout, cfg, 0); }
  catch (e) { throw new Error(e.message, { cause: e }); }

  const raw = await new Promise((resolve, reject) => {
    session.get(oids, (err, vbs) => {
      try { session.close(); } catch (_) {}
      if (err) return reject(err);
      const out = {};
      vbs.forEach((vb, i) => {
        if (snmp.isVarbindError(vb)) return;   // OID assente su questo device: salta
        const k = keys[i];
        out[k] = (k === 'mfr' || k === 'model') ? bufToStr(vb.value) : bufToInt(vb.value);
      });
      resolve(out);
    });
  });

  const live = (kind === 'ats') ? POWER_MIB.parseAts(raw) : POWER_MIB.parseUps(raw);
  const out = { kind: kind === 'ats' ? 'ats' : 'ups', live };
  // ATS che non parla il profilo APC PowerNet (Eaton, Vertiv, Socomec...): la
  // sessione SNMP c'e' stata, gli OID no. Prima usciva un `live` di soli null,
  // indistinguibile da un apparato che risponde «non lo so» — cioe' un silenzio
  // travestito da lettura. Ora lo stato e' esplicito e l'interfaccia puo' dirlo.
  // Nessun OID di altri vendori aggiunto a indovinare: senza datasheet e senza
  // hardware su cui provarli non sarebbe una misura (paletto ②).
  // Lo stesso per un UPS che non da' nessuno dei valori della RFC 1628: la scheda restava vuota senza dire perche'.
  if (live && live.answered === false) {
    out.unreadable = true;
    out.unreadableReason = out.kind === 'ats' ? 'profile' : 'ups-mib';
  }
  return out;
}

// ---- Porta DAL VIVO: contatori, errori e stato di UNA interfaccia ----------------
// Clic sulla porta di uno switch → il pannello chiede QUI com'e' adesso. Non e' una walk del dispositivo e non
// si salva niente nel progetto: si trova l'ifIndex della porta dal suo NOME (l'ifIndex non e' stabile ai
// riavvii se l'apparato non lo persiste, il nome si), si leggono ~35 colonne di IF-MIB/EtherLike-MIB per quella
// sola interfaccia, si aspetta qualche secondo e si rileggono: dalla differenza esce la velocita' attuale.
// I grezzi si consegnano cosi' come sono (colonna non pubblicata = null): le conclusioni sono di
// lib/port-live.js, che e' pura e ha i suoi test. Standard-first: nessun OID di un fornitore.
const PORT_LIVE = require('../lib/port-live.js');
const _delay = ms => new Promise(r => setTimeout(r, ms));
// Il tetto della lettura per porta (due campioni a distanza di `gapMs` fino a 8 s, piu' la ricerca del nome): oltre, e' un agente che non risponde.
const PORT_POLL_BUDGET_MS = Math.max(15000, parseInt(process.env.SNMP_PORT_POLL_BUDGET_MS, 10) || 45000);

// Camminata di UNA colonna: indice → valore. Si ferma da sola alla fine del sottoalbero — o alle STESSE guardie di `_runWalks`: un agente che
// ripete un OID o non lo fa avanzare (loop), che non finisce mai (runaway: WALK_MAX_VARBINDS) o che supera la scadenza non appende la richiesta
// ne' riempie la memoria. In quei casi RIFIUTA (un elenco tagliato non e' un elenco: abbinare un nome a meta' tabella darebbe una porta sbagliata).
function _subtreeMap(session, base, opts = {}) {
  const deadline = opts.deadline || 0;   // epoch ms assoluto (0 = nessun tetto)
  return new Promise((resolve, reject) => {
    const m = {};
    let last = '', count = 0, stop = '';
    session.subtree(base, 25, vbs => {
      for (const vb of vbs) {
        if (last && !_oidGt(vb.oid, last)) { stop = 'OID non crescente'; break; }
        last = vb.oid;
        if (++count > WALK_MAX_VARBINDS) { stop = 'troppi valori'; break; }
        if (snmp.isVarbindError(vb)) continue;
        m[vb.oid.slice(base.length + 1)] = bufToStr(vb.value);
      }
      if (!stop && deadline && Date.now() > deadline) stop = 'tempo scaduto';
      return !!stop;   // truthy → net-snmp ferma la subtree e chiama doneCb
    }, err => (stop ? reject(new Error('Lettura interrotta: ' + stop)) : err ? reject(err) : resolve(m)));
  });
}

// L'ifIndex della porta dal suo nome: prima ifName, poi ifDescr. Stessa normalizzazione con cui
// `applyPollResult` abbina porta e interfaccia (spazi tagliati, maiuscole indifferenti). Un nome che
// compare due volte e' AMBIGUO e non si indovina quale sia.
async function _findIfIndex(session, ifName, opts = {}) {
  const want = String(ifName || '').trim().toLowerCase();
  if (!want) return { ifIndex: 0, reason: 'no-name' };
  for (const [via, base] of [['ifName', IFNAME_OID], ['ifDescr', OID.ifDescr]]) {
    let names;
    try { names = await _subtreeMap(session, base, opts); }
    catch (e) { if (via === 'ifName' && !/^Lettura interrotta/.test(e && e.message)) continue; throw e; }   // ifName assente su agenti molto vecchi: si prova ifDescr
    // `_subtreeMap` ha gia' tagliato gli spazi (bufToStr): qui basta la minuscola.
    const hits = Object.keys(names).filter(idx => String(names[idx]).toLowerCase() === want);
    if (hits.length === 1) return { ifIndex: parseInt(hits[0], 10), name: names[hits[0]], via };
    if (hits.length > 1) return { ifIndex: 0, reason: 'ambiguous' };
  }
  return { ifIndex: 0, reason: 'not-found' };
}

// UNA lettura di tutte le colonne della porta, a gruppi di pochi OID. Una colonna che l'agente non pubblica
// (noSuchObject/noSuchInstance) vale null; un gruppo intero che non risponde fa fallire la lettura.
async function _readPortSample(session, ifIndex) {
  const keys = ['sysUpTime'].concat(PORT_LIVE.PORT_KEYS);
  const oidOf = k => (k === 'sysUpTime' ? PORT_LIVE.SYS_UPTIME : `${PORT_LIVE.PORT_COLUMNS[k]}.${ifIndex}`);
  const v = {};
  let upCs = null;
  for (let i = 0; i < keys.length; i += PORT_LIVE.GET_CHUNK) {
    const part = keys.slice(i, i + PORT_LIVE.GET_CHUNK);
    const vbs = await new Promise((resolve, reject) => {
      session.get(part.map(oidOf), (err, out) => (err ? reject(err) : resolve(out)));
    });
    part.forEach((k, j) => {
      const vb = vbs[j];
      const val = (!vb || snmp.isVarbindError(vb)) ? null : PORT_LIVE.counterValue(vb.value);
      if (k === 'sysUpTime') upCs = val; else v[k] = val;
    });
  }
  return { upCs, at: Date.now(), v };
}

async function pollPort(cfg, opts = {}) {
  const host    = (cfg.host || '').trim();
  const port    = parseInt(cfg.port) || 161;
  const timeout = Math.min((parseInt(cfg.timeout) || 3), 8) * 1000;
  const driver  = (cfg.driver || 'snmp-v2c').toLowerCase();
  if (!host) throw new Error('Host/IP mancante');
  const gapMs = Math.max(1000, Math.min(parseInt(opts.gapMs) || 3000, 8000));

  let session;
  try { session = _createSnmpSession(driver, host, port, timeout, cfg, 1); }
  catch (e) { throw new Error(e.message, { cause: e }); }
  // Un TETTO complessivo: un agente che tace (o che gira a vuoto) non tiene la richiesta per sempre. Le walk lo leggono come scadenza, e
  // la corsa qui sotto copre il caso in cui non rispondano affatto; la sessione si chiude comunque e le richieste in volo cadono da sole.
  const budget = PORT_POLL_BUDGET_MS;
  const deadline = Date.now() + budget;
  let timer;
  try {
    return await Promise.race([
      (async () => {
        const found = await _findIfIndex(session, opts.ifName, { deadline });
        if (!found.ifIndex) return { found: false, reason: found.reason };
        const s0 = await _readPortSample(session, found.ifIndex);
        await _delay(gapMs);
        const s1 = await _readPortSample(session, found.ifIndex);
        return { found: true, ifIndex: found.ifIndex, ifName: found.name, via: found.via, gapMs, samples: [s0, s1] };
      })(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Lettura della porta: tempo massimo superato')), budget); }),
    ]);
  } finally {
    clearTimeout(timer);
    try { session.close(); } catch (_) { /* gia' chiusa */ }
  }
}

// ---- SALUTE delle interfacce: stato, errori e scarti di TUTTE le interfacce, ogni Sync ------------------------
// A differenza di `pollPort` (UNA porta, due volte, al clic, mai salvata) questa legge una volta le colonne di
// stato/errori/scarti/FCS di ogni interfaccia: da due letture di Sync distanti di ore `lib/health-store.js`
// ricava quanti errori sono arrivati nell'intervallo. E' un PASSO A PARTE, non una colonna in piu' della walk
// principale: l'aggiunta di un subtree a `OID`/`BASE_OIDS` ha gia' fatto regredire il poll (v. sopra), e le famiglie
// nuove stanno in un passo loro come stampante e HOST-RESOURCES. Solo OID standard (IF-MIB, EtherLike-MIB); solo
// `get` e `subtree`, mai `set`. I grezzi si consegnano come sono (colonna non pubblicata = null): le conclusioni
// sono della lib pura, che ha i suoi test.
const HEALTH = require('../lib/health-store.js');
const HEALTH_MAX_ROWS = 4096;

// vbs (oid → valore grezzo) → righe `{ ifName, oper, admin, inErrors, … }`. Pura: niente rete.
// ifType (IF-MIB): serve a UNA cosa nella salute — lasciare fuori il loopback software (24), che non e' una porta di nessun apparato. NON e' una colonna
// della riga (il formato su disco resta com'e'): si legge, si usa per scartare, e non si salva.
const HEALTH_IFTYPE_OID = '1.3.6.1.2.1.2.2.1.3';
const IFTYPE_SOFTWARE_LOOPBACK = 24;
function extractHealthIf(vbs, nameBase) {
  const colOf = {};   // OID base della colonna → chiave
  for (const k of Object.keys(HEALTH.HEALTH_IF_OIDS)) colOf[HEALTH.HEALTH_IF_OIDS[k]] = k;
  const names = {};
  const types = {};
  const cols = {};
  for (const k of Object.keys(HEALTH.HEALTH_IF_OIDS)) cols[k] = {};
  for (const oid of Object.keys(vbs)) {
    const dot = oid.lastIndexOf('.');
    if (dot < 0) continue;
    const base = oid.slice(0, dot), idx = oid.slice(dot + 1);
    if (!/^\d+$/.test(idx)) continue;
    if (base === nameBase) names[idx] = bufToStr(vbs[oid]);
    else if (base === HEALTH_IFTYPE_OID) types[idx] = vbs[oid];
    else if (colOf[base]) cols[colOf[base]][idx] = vbs[oid];
  }
  const int = (v) => (typeof v === 'number' && Number.isInteger(v) ? v : null);
  const rows = [];
  for (const idx of Object.keys(names).sort((a, b) => a - b)) {
    if (rows.length >= HEALTH_MAX_ROWS) break;
    if (!names[idx]) continue;
    if (types[idx] === IFTYPE_SOFTWARE_LOOPBACK) continue;   // il loopback (`lo`) non e' una porta: la salute dice le interfacce dell'apparato, non quella di se stesso
    const c = (k) => (idx in cols[k] ? cols[k][idx] : null);
    rows.push({
      ifName: names[idx],
      oper: int(c('oper')), admin: int(c('admin')),
      inErrors: PORT_LIVE.counterValue(c('inErrors')), outErrors: PORT_LIVE.counterValue(c('outErrors')),
      inDiscards: PORT_LIVE.counterValue(c('inDiscards')), outDiscards: PORT_LIVE.counterValue(c('outDiscards')),
      fcs: PORT_LIVE.counterValue(c('fcs')), disc: PORT_LIVE.counterValue(c('disc')),
    });
  }
  return rows;
}

// ── SENSORI AMBIENTALI (stesso passo della salute: una sessione, un tetto di tempo) ───────────────────────────
// Standard prima: ENTITY-SENSOR-MIB (RFC 3433). Le MIB dei fornitori sono un RIPIEGO e sono DATI (famiglie descritte in
// lib/health-store.js, HEALTH_SENSOR_FAMILIES), non codice: qui non c'e' nessun nome di marca, e aggiungere un fornitore non
// tocca questo file (regola cardine ③ vendor-neutral). Una famiglia si chiede a un apparato con `_baseApplies` — la stessa
// regola della walk principale, derivata dall'OID e non da un elenco di marche: un apparato che dice di essere di un
// altro fornitore non la riceve (un agente che tace su una famiglia sconosciuta costa timeout), e senza prova contraria non
// si salta niente. Solo per i tipi di misura che lo standard non ha dato. Cio' che non si e' potuto verificare su una fonte
// NON si legge: v. HEALTH_SENSOR_NOT_READ. Un sensore assente non lascia NESSUNA riga (e un apparato senza sensori
// dice `rows: []`): mai uno zero.
const _OID_RE = /^[0-9]+(\.[0-9]+)*$/;
// Gli indici (anche a piu' parti) che una colonna `base` ha nei varbind letti.
function _colMap(vbs, base) {
  const m = {};
  const p = base + '.';
  for (const oid of Object.keys(vbs)) {
    if (oid.startsWith(p)) { const idx = oid.slice(p.length); if (_OID_RE.test(idx)) m[idx] = vbs[oid]; }
  }
  return m;
}
const _asInt = (v) => (typeof v === 'number' && Number.isInteger(v) ? v : null);
const _asText = (v) => (v === null || v === undefined ? '' : bufToStr(v));

// Sensori STANDARD (vbs = le cinque colonne; names = indice → testo da entPhysicalName/Descr).
function extractEntitySensors(vbs, names) {
  const C = HEALTH.HEALTH_ENT_SENSOR_COLS;
  const vals = _colMap(vbs, C.value), types = _colMap(vbs, C.type), scales = _colMap(vbs, C.scale), precs = _colMap(vbs, C.precision), stats = _colMap(vbs, C.status);
  const rows = [];
  for (const idx of Object.keys(vals).filter(i => /^\d+$/.test(i)).sort((a, b) => a - b)) {
    const t = HEALTH.healthEntityType(_asInt(types[idx]));
    const status = HEALTH.healthEntityStatus(_asInt(stats[idx]));
    // Il valore conta solo se l'apparato dice che e' operativo: con «unavailable» il numero non vuol dire niente.
    const rawV = _asInt(vals[idx]);
    let value = status === 'ok' ? HEALTH.healthEntityValue(rawV, _asInt(scales[idx]), _asInt(precs[idx])) : null;
    let state = status;
    // RFC 3433: ±1000000000 e' un errore di lettura (underflow/overflow), non una misura: l'apparato dice «ok» ma non ha un valore.
    // Un apparato vero (29 moduli ottici senza luce) risponde cosi': «non disponibile», mai un numero.
    if (status === 'ok' && (rawV === 1000000000 || rawV === -1000000000)) state = 'unavailable';
    else if (status === 'ok' && value === null) state = 'unknown';   // scala o precisione fuori dallo standard: non si indovina
    rows.push({
      sid: 'ent:' + idx, kind: t.kind, label: (names && names[idx]) || ('Sensor ' + idx), value, unit: t.unit, state,
      mib: 'ENTITY-SENSOR-MIB', oid: `${C.value}.${idx}`, limLo: null, limHi: null,
    });
    if (rows.length >= 512) break;
  }
  return rows;
}

// Una TABELLA di una famiglia (i DATI stanno in lib/health-store.js, HEALTH_SENSOR_FAMILIES): una riga per indice. ⚠️ Nessun nome
// di marca qui — regola cardine ③ vendor-neutral: la forma della famiglia (colonne, scala, mappa degli stati, valore minimo)
// e' tutta nella sua descrizione, e aggiungere un fornitore non tocca questo codice.
const _cmpIdx = (a, b) => {
  const A = a.split('.').map(Number), B = b.split('.').map(Number);
  for (let i = 0; i < Math.max(A.length, B.length); i++) { const d = (A[i] ?? -1) - (B[i] ?? -1); if (d) return d; }
  return 0;
};
function extractVendorTable(vbs, fam, tbl) {
  const colMaps = {};
  for (const k of Object.keys(tbl.cols)) colMaps[k] = [].concat(tbl.cols[k]).map(c => ({ c, m: _colMap(vbs, `${tbl.base}.${c}`) }));
  const idxRe = tbl.multiIndex ? /^\d+(\.\d+)*$/ : /^\d+$/;
  const seen = new Set();
  for (const k of Object.keys(colMaps)) for (const { m } of colMaps[k]) for (const i of Object.keys(m)) if (idxRe.test(i)) seen.add(i);
  const div = tbl.div || 1;
  const first = (k, idx) => { for (const { c, m } of (colMaps[k] || [])) if (idx in m) return { c, v: m[idx] }; return null; };
  const num = (k, idx) => { for (const { c, m } of (colMaps[k] || [])) { const v = m[idx]; if (typeof v === 'number' && Number.isFinite(v)) return { c, v }; } return null; };
  const rows = [];
  for (const idx of [...seen].sort(_cmpIdx)) {
    const val = num('value', idx);
    // `valueMin`: la MIB dichiara che sotto questo valore la riga non e' una misura (es. «0 = non disponibile o non applicabile»).
    if (tbl.valueMin !== undefined && !(val && val.v >= tbl.valueMin)) continue;
    const st = first('state', idx);
    if (!val && !st) continue;   // niente valore e niente stato dichiarato: non e' un sensore
    const lim = (k) => { const x = num(k, idx); return x ? x.v / div : null; };
    const lab = first('label', idx);
    rows.push({
      sid: `${fam.id}:${tbl.sid}:${idx}`, kind: tbl.kind, label: (lab && _asText(lab.v)) || `${tbl.label || tbl.sid} ${idx}`,
      value: val ? val.v / div : null, unit: tbl.unit || '', state: st ? HEALTH.healthMapState(tbl.states, _asInt(st.v)) : 'unknown',
      mib: fam.mib, oid: `${tbl.base}.${(val || st).c}.${idx}`, limLo: lim('limLo'), limHi: lim('limHi'),
    });
    if (rows.length >= 512) break;
  }
  return rows;
}

// Gli SCALARI di una famiglia (`oid` + `.0`): l'apparato non dichiara nessuno stato, quindi `unknown` (non lo inventiamo).
// ⚠️ Regola di CLASSE, MISURATA sul lab e valida per ogni scalare di questa forma: uno scalare di temperatura o di tensione
// che vale ZERO non e' una misura — e' cio' che risponde un apparato SENZA quel sensore (una macchina virtuale): 0 V su un
// apparato acceso non esiste, 0,0 °C su un router nemmeno. Una ventola a 0 giri invece e' una scoperta (ventola ferma).
function extractVendorScalars(values, fam) {
  const rows = [];
  for (const s of (fam.scalars || [])) {
    const raw = values[s.oid + '.0'];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) continue;   // non pubblicato: nessuna riga
    if (raw === 0 && (s.kind === 'temperature' || s.kind === 'voltage')) continue;
    rows.push({ sid: `${fam.id}:${s.sid}`, kind: s.kind, label: s.label, value: raw / (s.div || 1), unit: s.unit, state: 'unknown', mib: fam.mib, oid: s.oid + '.0', limLo: null, limHi: null });
  }
  return rows;
}

const _getP = (session, oids) => new Promise((resolve, reject) => session.get(oids, (err, out) => (err ? reject(err) : resolve(out))));
// oid → valore grezzo (null se l'apparato non lo pubblica). Un gruppo che non risponde lascia i suoi null: mancano dei nomi, non si perde la lettura.
async function _getValues(session, oids) {
  const out = {};
  for (let i = 0; i < oids.length; i += PORT_LIVE.GET_CHUNK) {
    const part = oids.slice(i, i + PORT_LIVE.GET_CHUNK);
    let vbs;
    try { vbs = await _getP(session, part); } catch (_) { continue; }
    part.forEach((o, j) => { const vb = vbs && vbs[j]; out[o] = (!vb || snmp.isVarbindError(vb)) ? null : vb.value; });
  }
  return out;
}

// Legge i sensori. `rows: null` = NON letto (errore, nessuna risposta); `rows: []` = l'apparato ha risposto e non ne pubblica.
async function _readSensors(session, timeoutMs) {
  const deadline = _walkDeadline(timeoutMs, 5, 25000);
  const via = [];
  let errs = 0;
  // Di chi e' l'apparato (PEN del sysObjectID): decide se ha senso chiedere una MIB di un fornitore.
  let pen;   // null = non si sa (nessuna prova contraria: `_baseApplies` non salta niente)
  try {
    const v = await _getValues(session, [OID.sysObjectID + '.0']);
    const so = v[OID.sysObjectID + '.0'];
    pen = so ? _basePen(typeof so === 'string' ? so : bufToStr(so)) : null;
  } catch (_) { pen = null; }

  // 1) Standard. Si legge PRIMA la sola colonna del valore: se e' vuota non c'e' nessun sensore e le altre quattro walk
  // sono tempo buttato — misurato sul lab, uno switch che non implementa la MIB (lo Zyxel) ci perdeva ~12 s a lettura.
  const svbs = {};
  const COLS = HEALTH.HEALTH_ENT_SENSOR_COLS;
  errs += await _runWalks(session, [COLS.value], svbs, 'SNMP-SENSORS', 1, { deadline });
  if (Object.keys(_colMap(svbs, COLS.value)).length) {
    errs += await _runWalks(session, [COLS.type, COLS.scale, COLS.precision, COLS.status], svbs, 'SNMP-SENSORS', WALK_CONCURRENCY, { deadline });
  }
  const idxs = Object.keys(_colMap(svbs, HEALTH.HEALTH_ENT_SENSOR_COLS.value)).filter(i => /^\d+$/.test(i)).slice(0, 512);
  const names = {};
  if (idxs.length) {
    const nm = await _getValues(session, idxs.map(i => `${HEALTH.HEALTH_ENT_PHYS_NAME}.${i}`));
    const need = idxs.filter(i => !_asText(nm[`${HEALTH.HEALTH_ENT_PHYS_NAME}.${i}`]));
    const ds = need.length ? await _getValues(session, need.map(i => `${HEALTH.HEALTH_ENT_PHYS_DESCR}.${i}`)) : {};
    for (const i of idxs) names[i] = _asText(nm[`${HEALTH.HEALTH_ENT_PHYS_NAME}.${i}`]) || _asText(ds[`${HEALTH.HEALTH_ENT_PHYS_DESCR}.${i}`]);
  }
  const rows = extractEntitySensors(svbs, names);
  if (rows.length) via.push('entity-sensor');

  // 2) Ripiego dei fornitori, SOLO per i tipi di misura che lo standard non ha dato. Una famiglia si chiede a un apparato solo se
  //    `_baseApplies` lo permette: il PEN del sysObjectID dev'essere quello della famiglia (derivato dal suo OID, nessun elenco
  //    di marche) e senza prova contraria non si salta niente — la STESSA regola della walk principale, una definizione sola.
  const have = new Set(rows.map(r => r.kind));
  for (const fam of HEALTH.HEALTH_SENSOR_FAMILIES) {
    if (!_baseApplies(HEALTH.healthFamilyRoot(fam), pen)) continue;
    const got = [];
    if (fam.tables && fam.tables.length) {
      const vv = {};
      errs += await _runWalks(session, HEALTH.healthFamilyBases(fam), vv, 'SNMP-SENSORS', WALK_CONCURRENCY, { deadline });
      for (const tbl of fam.tables) for (const r of extractVendorTable(vv, fam, tbl)) got.push(r);
    }
    if (fam.scalars && fam.scalars.length) {
      const vals = await _getValues(session, fam.scalars.map(s => s.oid + '.0'));
      for (const r of extractVendorScalars(vals, fam)) got.push(r);
    }
    const fresh = got.filter(r => !have.has(r.kind));
    if (fresh.length) { via.push(fam.id); for (const r of fresh) rows.push(r); }
  }
  // Nessuna riga E qualcosa e' andato storto: non sappiamo se l'apparato abbia sensori → «non letto», non «non ne ha».
  if (!rows.length && errs > 0) return { rows: null, via, pen, partial: true };
  return { rows, via, pen, partial: errs > 0 };
}

// La lettura su una sessione GIA' aperta (cosi' si prova con una sessione finta). `opts.sensors === false` salta i sensori.
async function _readHealth(session, timeoutMs, opts) {
  const vbs = {};
  const bases = [HEALTH.HEALTH_IF_NAME_OID, HEALTH_IFTYPE_OID].concat(Object.keys(HEALTH.HEALTH_IF_OIDS).map(k => HEALTH.HEALTH_IF_OIDS[k]));
  const deadline = _walkDeadline(timeoutMs, 5, 25000);
  let errs = await _runWalks(session, bases, vbs, 'SNMP-HEALTH', WALK_CONCURRENCY, { deadline });
  // ifName manca sugli agenti molto vecchi: si ripiega su ifDescr, come `_findIfIndex`.
  let nameBase = HEALTH.HEALTH_IF_NAME_OID;
  if (!Object.keys(vbs).some(o => o.startsWith(nameBase + '.'))) {
    nameBase = HEALTH.HEALTH_IF_DESCR_OID;
    errs += await _runWalks(session, [nameBase], vbs, 'SNMP-HEALTH', 1, { deadline: _walkDeadline(timeoutMs, 2, 6000) });
  }
  // Il tempo DELL'APPARATO, letto subito dopo i contatori: e' lui a dire se nel frattempo e' ripartito.
  let upCs;   // assegnato in entrambi i rami: letto, o null (non letto — mai zero)
  try {
    const out = await new Promise((resolve, reject) => session.get([HEALTH.HEALTH_SYS_UPTIME], (err, o) => (err ? reject(err) : resolve(o))));
    const vb = out && out[0];
    upCs = (!vb || snmp.isVarbindError(vb)) ? null : PORT_LIVE.counterValue(vb.value);
  } catch (_) { upCs = null; }
  const rows = extractHealthIf(vbs, nameBase);
  const out = { at: Date.now(), upCs, rows, via: nameBase === HEALTH.HEALTH_IF_NAME_OID ? 'ifName' : 'ifDescr', partial: errs > 0 };
  // I sensori sono un passo a parte e non fatale: se fallisce, le interfacce restano e i sensori valgono «non letti» (null).
  if (!opts || opts.sensors !== false) {
    try { out.sensors = await _readSensors(session, timeoutMs); }
    catch (_) { out.sensors = { rows: null, via: [], pen: null, partial: true }; }
  }
  return out;
}

async function pollHealth(cfg) {
  const host    = (cfg.host || '').trim();
  const port    = parseInt(cfg.port) || 161;
  const timeout = Math.min((parseInt(cfg.timeout) || 3), 8) * 1000;
  const driver  = (cfg.driver || 'snmp-v2c').toLowerCase();
  if (!host) throw new Error('Host/IP mancante');
  let session;
  try { session = _createSnmpSession(driver, host, port, timeout, cfg, 1); }
  catch (e) { throw new Error(e.message, { cause: e }); }
  try {
    return await _readHealth(session, timeout);
  } finally {
    try { session.close(); } catch (_) { /* gia' chiusa */ }
  }
}

module.exports = { poll, pollNeighbors, probe, pollPower, pollPort, pollHealth, deviceIps };

// Funzioni pure interne esposte SOLO per i test di regressione (node --test).
// Additivo: non altera il comportamento runtime del driver.
module.exports._internals = {
  extractNeighbors, N_OID,
  bufToStr, bufToInt, decodePortList, isRealMac, macToStr, macFromText, lldpMac,
  logicalLagIdFromName, lastIdx, extractData, extractEntityInventory,
  extractSystem, extractStp, extractStpMode, extractStpVendor, _stpModeBases, CISCO_STPX_TYPE, CISCO_STP_PORT_ROLE, CISCO_STP_INCONSISTENT, CISCO_STP_MST_INCONSISTENT, CISCO_STP_ROOT_INCONSISTENT, CISCO_STP_LOOP_INCONSISTENT, ARUBA_RPVST, IEEE_CIST_PORT_ROLE, extractCluster, _formatUptime, extractPrinter, _supplyColorKey,
  extractHostResources, _isPathPrefix, OID, PRT_OID, HR_OID, _oidGt, _basePen, _baseApplies, _enterpriseOf,
  _v3RemoteEngineDiscovered, _v3EngineFacts, _runWalks, FDB_RETRY_BASES, _walkDeadline,
  _ownIp4FromVbs, _ipv4FromAddrOid, _isUsableOwnIp4, _createSnmpSession,
  walkSession, ENTITY_BASES, LAG_BASES, _ifDescrMissing, _ifDescrRepeated, _vlanMembershipSilent, _needsPortAlias, _entityPortIfIndexes,
  walkNeighbors, NEIGHBOR_OIDS, EVIDENCE_LLDP, EVIDENCE_CDP,
  _vlansToIndex, _vlanSessionCfg, _readVlanFdb, VTP_VLAN_STATE, VLAN_FDB_GIVE_UP,
  PORT_POLL_BUDGET_MS, _findIfIndex, _readPortSample, _subtreeMap, _seqAgents, _isSeqAgent, _markSeqAgent, _agentAlive, SEQ_AGENT_TTL_MS, SEQ_WAIT_TRIES,
  extractHealthIf, _readHealth, _readSensors, extractEntitySensors, extractVendorTable, extractVendorScalars,
};

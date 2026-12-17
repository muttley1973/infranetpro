'use strict';
// ============================================================
//  Router discovery: poll / discover / topology / crawl SSE.
//  Estratto da server.js senza modifiche di logica.
// ============================================================
const express = require('express');
const dns = require('dns').promises;
const os  = require('os');
const auth = require('../../auth');
const { DRIVERS } = require('../drivers');
const { buildNeighborCandidates, buildPortIndex, buildMacIndex, buildPortMacIndex, buildFdbCandidates, buildArpCandidates, buildNdCandidates, locateMacsOnEdge, arpMacByIp } = require('../../lib/correlate');
const { expandSubnet, _execFileAsync, _pingHost, _pingHostRetry, _stealthDelayMs, _normMac, _parseArpTable, _readArpMap, _demoteStaleArpDup, _readLocalInterfaceMap, _readLocalCidrs, _extractTitle, _httpProbe, _tcpProbe, PRESENCE_TCP_PORTS, _deepScanHost, _parseNetbiosOutput, _netbiosProbe, _parseNetViewOutput, _smbSharesProbe, _deepIdentityScanHost, _mdnsSsdpSweep, _shuffled, resetToolWarnings, toolWarnings } = require('../netscan');
const { _cleanHostname, _penFromObjectId, _vendorByObjectId, _decodeSysServices, _classifyDiscoveredDevice, _buildDiscoveryMeta, _decorateDiscoveryRow } = require('../classify');
const { OuiEngine } = require('../../engine');
const { publicMdns } = require('../../lib/discovery-mdns');
const dhcpDrivers = require('../dhcp-drivers');
const { crawlNetwork, probeArpCandidates } = require('../crawl-bfs');
const { targetList, hostOrName, targetError } = require('../scan-target');   // la lettura unica dei bersagli
const { planScanTargets, localNetworksFrom, bodyFlag, scanScope } = require('../scan-plan');
const { createWakeRunner } = require('../wake');   // «Sveglia gli endpoint silenziosi»: un giro alla volta, che si ferma se il client se ne va   // piu' reti per scansione: il piano, l'ambito del crawl, le reti della macchina
const { _parseIpv4Int } = require('../../lib/cidr.js');
const { macKey } = require('../../lib/mac-class.js');   // la chiave di un MAC: una definizione sola, la stessa che il client usa per ritrovarlo
const { REACHABILITY_BATCH, REACHABILITY_MAX_IPS } = require('../../lib/auto-monitor.js');   // ondata e tetto dello sweep: il client ne ricava la scadenza, UNA definizione

// Concorrenza della fase deep/neighbor del crawl (probe+pollNeighbors di device GIA'
// scoperti e autenticati SNMP → non e' una firma di scansione). Default BASSO e Pi-safe:
// il footprint di socket = pool, e i test sul lab mostrano il ginocchio dei rendimenti a
// K~4-6 (oltre il guadagno e' nullo, il pavimento e' il device piu' lento). La scansione
// BASE degli host resta fuori di qui (sequenziale/anti-IDS). Override via CRAWL_POOL (1-32).
const CRAWL_POOL = Math.max(1, Math.min(parseInt(process.env.CRAWL_POOL, 10) || 4, 32));

// Singleton OUI engine used by the route. Lazy-initialized so the import of
// discovery.js does not cost the 57k IEEE entries parse at startup.
//
// `watch: false` + `signatureCheckIntervalMs: -1` disable both fs.watch and
// the per-lookup signature scan, which is critical here because the engine
// is invoked thousands of times during a topology crawl (once per MAC of
// every FDB). Plugins don't change at runtime in production; if you edit
// them, restart the process or call _routeOuiEngine.refresh() manually.
let _routeOuiEngine = null;
function _getRouteOuiEngine() {
  if (!_routeOuiEngine) {
    _routeOuiEngine = new OuiEngine({
      pluginDir: require('path').resolve(__dirname, '..', '..', 'plugins', 'oui'),
      watch: false,
      signatureCheckIntervalMs: -1,
      logger: console,
    });
  }
  return _routeOuiEngine;
}

// Bound predicate for buildFdbCandidates: returns true when the MAC belongs to
// a known virtual NIC (Docker veth, VMware vSwitch, Hyper-V, Xen, KVM/QEMU).
function _isVirtualMac(mac) {
  try { return _getRouteOuiEngine().isVirtual(mac); }
  catch (_) { return false; }
}

// Vendor dal registro aggiornabile. Sincrona (OuiEngine.getVendor lo è) e a prova
// di errore: se il registro non risponde si resta senza vendor, che è la risposta
// onesta — mai un ripiego da tabella locale.
function _ouiVendor(mac) {
  try { return _getRouteOuiEngine().getVendor(mac) || ''; }
  catch (_) { return ''; }
}

// IPv4 dotted → intero unsigned 32-bit (null se non valido). Era una copia della lettura
// dell'indirizzo, con la sua regex: ora e' la definizione unica (lib/cidr.js).
function _ipToInt(ip) { return _parseIpv4Int(ip); }
// Reti IPv4 LOCALI del server (address & netmask di ogni interfaccia non-interna).
// Distinguono un IP sul FILO del server — dove il silenzio ARP dopo il ping È una
// prova di assenza (l'ARP non si firewalla) — da un IP REMOTO dietro un router,
// dove il silenzio può essere solo filtraggio e NON prova nulla. Usa la netmask
// reale (non assume /24) per essere onesto su reti /16, /23, ecc.
function _localIpv4Networks() {
  const nets = [];
  const ifaces = os.networkInterfaces?.() || {};
  for (const entries of Object.values(ifaces)) {
    for (const it of entries || []) {
      if (!it || it.family !== 'IPv4' || it.internal) continue;
      const addr = _ipToInt(it.address), mask = _ipToInt(it.netmask);
      if (addr == null || mask == null) continue;
      nets.push({ net: (addr & mask) >>> 0, mask });
    }
  }
  return nets;
}
function _ipInLocalNets(ip, nets) {
  const v = _ipToInt(ip);
  if (v == null) return false;
  for (const n of nets) { if (((v & n.mask) >>> 0) === n.net) return true; }
  return false;
}

const router = express.Router();

// ---- Poll / integrazione dispositivi ----------------------------------------
// Solo admin (SNMP richiede credenziali di rete)

router.post('/api/poll', auth.requireAdmin, async (req, res) => {
  const cfg0   = req.body ?? {};
  const driver = (cfg0.driver || '').toLowerCase();
  const drv    = DRIVERS[driver];

  if (!drv) {
    return res.json({ ok: false, error: `Driver non supportato: ${driver}` });
  }
  // L'host puo' essere un NOME; se ha la forma di un IPv4 lo e' davvero (e parte canonico).
  const h = hostOrName(cfg0.host);
  if (h.error) return res.json({ ok: false, error: h.error });
  const cfg = { ...cfg0, host: h.host };

  try {
    const data = await drv.poll(cfg);
    res.json({ ok: true, ...data });
  } catch (err) {
    const msg = err?.message || String(err);
    console.error(`  [POLL] ${driver} ${cfg.host}: ${msg}`);
    res.json({ ok: false, error: msg });
  }
});

// ---- Poll power: valori live UPS (UPS-MIB) / ATS (APC PowerNet) -------------
router.post('/api/poll-power', auth.requireAdmin, async (req, res) => {
  const cfg0   = req.body ?? {};
  const kind   = (cfg0.kind === 'ats') ? 'ats' : 'ups';
  const driver = (cfg0.driver || '').toLowerCase();
  const drv    = DRIVERS[driver];
  if (!drv || typeof drv.pollPower !== 'function') {
    return res.json({ ok: false, error: `Driver non supportato: ${driver}` });
  }
  const h = hostOrName(cfg0.host);
  if (h.error) return res.json({ ok: false, error: h.error });
  const cfg = { ...cfg0, host: h.host };
  try {
    const data = await drv.pollPower(cfg, kind);
    res.json({ ok: true, ...data });
  } catch (err) {
    const msg = err?.message || String(err);
    console.error(`  [POLL-POWER] ${driver} ${cfg.host}: ${msg}`);
    res.json({ ok: false, error: msg });
  }
});

// ---- Poll porta: contatori, errori e stato di UNA interfaccia, DAL VIVO ------------
// Come /api/poll-power: letto al momento, mai salvato. La porta si indica per NOME (`ifName`): l'ifIndex
// lo trova il driver ogni volta. Solo admin come ogni rotta SNMP. L'esito «porta non trovata» non e' un
// errore di rete: torna `ok:true, found:false` con la ragione, cosi' l'interfaccia puo' dirla.
const POLL_PORT_ROUTE_MS = 60000;   // sopra il tetto del driver (45 s): lo scatto qui e' la rete sotto, non la regola
router.post('/api/poll-port', auth.requireAdmin, async (req, res) => {
  const cfg0   = req.body ?? {};
  const driver = (cfg0.driver || '').toLowerCase();
  const drv    = DRIVERS[driver];
  if (!drv || typeof drv.pollPort !== 'function') {
    return res.json({ ok: false, error: `Driver non supportato: ${driver}` });
  }
  const h = hostOrName(cfg0.host);
  if (h.error) return res.json({ ok: false, error: h.error });
  const ifName = typeof cfg0.ifName === 'string' ? cfg0.ifName.trim() : '';
  if (!ifName || ifName.length > 128) return res.json({ ok: false, error: 'Nome interfaccia non valido' });
  const cfg = { ...cfg0, host: h.host };
  try {
    // Un tetto anche QUI: il driver ha il suo, ma la rotta non puo' dipendere da un driver che dimentica di averlo.
    let timer;
    const data = await Promise.race([
      drv.pollPort(cfg, { ifName, gapMs: cfg0.gapMs }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Lettura della porta: tempo massimo superato')), POLL_PORT_ROUTE_MS); }),
    ]).finally(() => clearTimeout(timer));
    res.json({ ok: true, ...data });
  } catch (err) {
    const msg = err?.message || String(err);
    console.error(`  [POLL-PORT] ${driver} ${cfg.host}: ${msg}`);
    res.json({ ok: false, error: msg });
  }
});

// ---- Poll salute: stato, errori e scarti di TUTTE le interfacce, una lettura ----------------------------------
// Come /api/poll-port ma per l'intero apparato e senza la seconda lettura: la differenza la fa il Sync dopo,
// contro la lettura dell'ora prima (lib/health-store.js). Il server non salva niente qui: la risposta la
// manda al sidecar il client, con la PUT dello storico. Solo admin come ogni rotta SNMP.
router.post('/api/poll-health', auth.requireAdmin, async (req, res) => {
  const cfg0   = req.body ?? {};
  const driver = (cfg0.driver || '').toLowerCase();
  const drv    = DRIVERS[driver];
  if (!drv || typeof drv.pollHealth !== 'function') {
    return res.json({ ok: false, error: `Driver non supportato: ${driver}` });
  }
  const h = hostOrName(cfg0.host);
  if (h.error) return res.json({ ok: false, error: h.error });
  const cfg = { ...cfg0, host: h.host };
  try {
    const data = await drv.pollHealth(cfg);
    res.json({ ok: true, ...data });
  } catch (err) {
    const msg = err?.message || String(err);
    console.error(`  [POLL-HEALTH] ${driver} ${cfg.host}: ${msg}`);
    res.json({ ok: false, error: msg });
  }
});

// ---- Sveglia degli apparati muti, mentre si leggono le tabelle MAC -------------
// Un ping solo, senza ritentativi ne' TCP: non misura niente, serve a far passare traffico perche' lo
// switch abbia il MAC in tabella quando lo si legge. La presenza la decide /api/reachability.
// Un solo giro alla volta, e si ferma se chi l'ha chiesto se n'e' andato (v. server/wake.js).
const _wake = createWakeRunner((ip) => _pingHostRetry(ip, 800, 1), REACHABILITY_BATCH);
router.post('/api/wake', auth.requireAdmin, async (req, res) => {
  try {
    const { ips = [] } = req.body ?? {};
    const { targets } = targetList(Array.isArray(ips) ? ips : [], { max: REACHABILITY_MAX_IPS });
    const list = [...targets.keys()];
    // Si ascolta la chiusura della RISPOSTA, non quella della richiesta: la seconda scatta appena il corpo e' letto, col client ancora li' (v. /api/discover/topology).
    let gone = false;
    res.on('close', () => { if (!res.writableEnded) gone = true; });
    const r = await _wake(list, () => gone);
    if (gone) return;
    res.json(r.busy ? { ok: true, count: 0, busy: true } : { ok: true, count: r.count });   // la forma di sempre; `busy` solo quando un altro giro girava
  } catch (err) {
    res.json({ ok: false, error: err?.message || String(err) });
  }
});

// ---- Raggiungibilità multi-segnale (audit presenza per "Verifica documentazione")
// Data una lista di IP documentati, dice quali sono RAGGIUNGIBILI sulla rete
// SENZA SNMP: ARP (già nella tabella locale) → ping ICMP → fallback TCP su
// poche porte di management. Serve a stabilire la PRESENZA dei device che non
// parlano SNMP (PC, IoT, UPS, webcam…): presenti se rispondono a uno qualsiasi
// di questi segnali. Leggero e parallelo; nessuna walk.
// Per host → { alive, via, mac, absent }: `absent:true` SOLO per un IP sul
// segmento LOCALE del server che, dopo il ping, non compare in ARP (assenza
// affidabile). È l'unico segnale che autorizza il "rosso" nella presenza onesta;
// un IP remoto muto resta alive:false/absent:false (non-verificabile, grigio).
router.post('/api/reachability', auth.requireAdmin, async (req, res) => {
  try {
    const { ips = [], timeout } = req.body ?? {};
    // I bersagli si leggono con la definizione unica (server/scan-target.js): una sonda per
    // indirizzo CANONICO — ping.exe leggerebbe `10.10.010.5` come 10.10.8.5, un altro host —,
    // e la risposta torna sotto ogni scrittura che il chiamante ha usato, perche' la sua lista
    // parla con le sue stringhe. Cio' che non e' un bersaglio si DICE (`rejected`), non sparisce.
    const { targets, rejected } = targetList(Array.isArray(ips) ? ips : [], { max: REACHABILITY_MAX_IPS });
    const list = [...targets.keys()];
    const scarti = rejected.length
      ? { rejected: rejected.map(r => ({ ip: r.value, reason: r.reason, message: targetError({ ok: false, reason: r.reason, ip: r.value }, r.value) })) }
      : {};
    if (!list.length) return res.json({ ok: true, results: {}, ...scarti });

    const pingMs = Math.max(300, Math.min((parseInt(timeout, 10) || 1) * 1000, 2000));
    const arp = await _readArpMap().catch(() => new Map());   // ip -> mac (comunicazioni recenti)

    const checkOne = async (ip) => {
      try {
        // ⚠️ NIENTE scorciatoia sull'ARP letto PRIMA della sweep. La tabella dei vicini
        // dell'OS non è una misura di adesso: dopo che un host sparisce la sua voce
        // resta a lungo in stato «Stale» (col MAC ancora buono), e _parseNeighbors la
        // tiene apposta — è una presenza L2 REALE ma PASSATA. Prima si usciva subito
        // con alive:'arp' SENZA nemmeno pingare: un device spento restava verde finché
        // qualcun altro non forzava la risoluzione — cioè, in pratica, per sempre.
        // Misurato dal vivo (2026-08-11, due device del lab): staccati e ancora
        // «presenti»; un `ping` a mano faceva cadere la voce Stale e solo allora
        // diventavano rossi. Adesso si PROVA sempre: il ping obbliga l'OS a rivalidare
        // il vicino, e la ri-lettura di fine sweep (sotto) è la stessa evidenza ARP ma
        // FRESCA — l'host che blocca ICMP ma c'è resta verde comunque, perché la sua
        // risoluzione L2 riesce. Costa un ping in più sugli host già in cache; è il
        // prezzo di una risposta che vale adesso.
        // 2) ICMP ping con ritentativo (popola anche l'ARP, riletto a fine sweep per il MAC).
        // Ritenta: un device flaky che perde il 1° ICMP non deve risultare "assente".
        { const _pr = await _pingHostRetry(ip, pingMs, 2); if (_pr.alive) return { ip, alive: true, via: 'ping', ms: _pr.rttMs, msLess: !!_pr.rttLess }; }
        // 3) Fallback TCP: device che bloccano ICMP ma hanno web/mgmt aperto
        for (const def of PRESENCE_TCP_PORTS) {
          const t0 = Date.now();   // senza ICMP il tempo e' quello di CONNESSIONE alla porta: si dice anche nell'etichetta («via tcp:443»)
          if (await _tcpProbe(ip, def, Math.min(pingMs, 800))) return { ip, alive: true, via: 'tcp:' + def.port, ms: Date.now() - t0, msLess: false };
        }
        return { ip, alive: false, via: '' };
      } catch (_) {
        // Una probe che RIGETTA (es. EMFILE/ENOBUFS sotto carico) non deve far cadere
        // l'intero Promise.all e azzerare TUTTO l'audit: quell'host risulta non-alive.
        return { ip, alive: false, via: '' };
      }
    };

    const results = {};
    const CONC = REACHABILITY_BATCH;
    for (let i = 0; i < list.length; i += CONC) {
      const part = await Promise.all(list.slice(i, i + CONC).map(checkOne));
      for (const r of part) results[r.ip] = { alive: r.alive, via: r.via, mac: '', absent: false, ms: r.ms != null ? r.ms : null, msLess: !!r.msLess };
    }
    // Ri-leggo l'ARP DOPO la sweep: ping/TCP hanno popolato la cache, così ho il
    // MAC anche dei device appena raggiunti. Serve all'audit per riconoscere un
    // device che ha cambiato IP (stesso MAC) e per la presenza per-MAC.
    const arp2 = await _readArpMap().catch(() => arp);
    // Reti locali del server: solo sul FILO un ARP-miss dopo il ping è una prova
    // affidabile di assenza (presenza "onesta"); un remoto muto può essere filtrato.
    const localNets = _localIpv4Networks();
    for (const ip of Object.keys(results)) {
      const r = results[ip];
      // Fix ARP-durante-il-ping: l'OS risolve l'ARP dell'host PRIMA dell'ICMP; se
      // l'IP è comparso in ARP durante la sweep È VIVO sul filo, anche con ICMP/TCP
      // falliti (ICMP filtrato, nessuna porta di mgmt). Prima questo segnale veniva
      // buttato (arp2 letto solo per il MAC) → falso "assente" su host locali vivi.
      if (!r.alive && arp2.has(ip)) { r.alive = true; r.via = 'arp'; }
      if (r.alive) {
        r.mac = arp2.get(ip) || arp.get(ip) || '';
      } else {
        // Assenza AFFIDABILE (un host vivo non può sopprimerla) SOLO on-segment: un
        // IP sul nostro filo che non risponde nemmeno all'ARP dopo il ping non c'è
        // davvero. Un IP remoto muto → alive:false ma absent:false (grigio, non rosso).
        r.absent = _ipInLocalNets(ip, localNets) && !arp2.has(ip);
      }
    }
    // Tabella ARP COMPLETA del segmento (tutti gli ip→mac noti all'OS): serve a
    // riconoscere un device che ha CAMBIATO IP (stesso MAC ora a un IP NUOVO,
    // non documentato → non l'avremmo pingato). Cap difensivo.
    const arpTable = {};
    let cap = 0;
    for (const [ip, mac] of arp2) { if (cap++ >= 2048) break; if (mac && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) arpTable[ip] = mac; }
    const aliveCount = Object.values(results).filter(r => r.alive).length;
    console.log(`  [REACH] ${list.length} IP verificati, ${aliveCount} raggiungibili, ${Object.keys(arpTable).length} in ARP`);
    // Il verdetto di un indirizzo si rende sotto OGNI scrittura con cui e' stato chiesto.
    const risposte = {};
    for (const [ip, chiavi] of targets) for (const k of chiavi) if (results[ip]) risposte[k] = results[ip];
    res.json({ ok: true, results: risposte, arpTable, ...scarti });
  } catch (err) {
    res.json({ ok: false, error: err?.message || String(err) });
  }
});

// ---- DHCP: pull LIVE dei lease dall'API del vendor (Fase 2, driver-pack) -----
// Gira lato server (il browser non raggiunge il firewall). Le credenziali sono
// d'uso singolo (non persistite). Stesso schema della Fase 1 → reconcile identico.
router.get('/api/dhcp-drivers', auth.requireAdmin, (req, res) => {
  res.json({ ok: true, drivers: dhcpDrivers.listDrivers() });
});
router.post('/api/dhcp-leases', auth.requireAdmin, async (req, res) => {
  try {
    const { vendor, ...cfg } = req.body ?? {};
    const out = await dhcpDrivers.fetchLeases(String(vendor || ''), cfg);
    console.log(`  [DHCP] ${vendor}@${cfg.host}: ${out.count} lease`);
    res.json({ ok: true, format: 'api:' + out.vendor, leases: out.leases, count: out.count });
  } catch (err) {
    res.json({ ok: false, error: err?.message || String(err) });
  }
});

// ---- Network auto-discovery (subnet scan via SNMP probe) --------------------

// Piu' reti per scansione. Il dialogo «Scopri» scansiona le reti UNA DOPO L'ALTRA (una richiesta a /api/discover per
// ogni rete: la base sweep non si parallelizza mai, anti-IDS) e prima chiede qui il PIANO della lista, senza mandare un
// pacchetto: quali voci, quali sbagliate col loro motivo, quali doppioni, quanti host. Solo admin come ogni rotta di rete.
const MAX_PLAN_TEXT = 2000;
router.post('/api/discover/plan', auth.requireAdmin, (req, res) => {
  try {
    const raw = req.body && req.body.ranges;
    const text = typeof raw === 'string' ? raw : '';
    if (text.length > MAX_PLAN_TEXT) return res.json({ ok: false, error: `Elenco troppo lungo (massimo ${MAX_PLAN_TEXT} caratteri)` });
    res.json({ ok: true, ...planScanTargets(text) });
  } catch (err) {
    res.json({ ok: false, error: err?.message || String(err) });
  }
});

// Le reti a cui il server e' collegato, da proporre come caselle sotto il campo: la netmask e' quella vera (mai assunto /24),
// e ognuna dice se si puo' scansionare (una /16 no: il tetto e' 1024 host) col motivo di expandSubnet.
router.get('/api/discover/networks', auth.requireAdmin, (req, res) => {
  try {
    const networks = localNetworksFrom(os.networkInterfaces?.() || {}).map((n) => {
      const bad = planScanTargets(n.cidr).invalid[0];
      return bad ? { ...n, scannable: false, reason: bad.error } : { ...n, scannable: true };
    });
    res.json({ ok: true, networks });
  } catch (err) {
    res.json({ ok: false, error: err?.message || String(err) });
  }
});

router.post('/api/discover', auth.requireAdmin, async (req, res) => {
  try {
    const {
      subnet, driver, community, port, timeout, concurrency,
      safeMode = true, detectWeb: detectWebRaw = true, detectDns: detectDnsRaw = true, detectSnmp: detectSnmpRaw = true,
      deepScan = false, ignorePing = false, ...v3
    } = req.body ?? {};
    // I flag si leggono TUTTI con la stessa definizione (v. bodyFlag): per truthiness la stringa «false» era vera e la sonda SNMP partiva.
    const detectWeb = bodyFlag(detectWebRaw, true), detectDns = bodyFlag(detectDnsRaw, true), detectSnmp = bodyFlag(detectSnmpRaw, true);
    const drvKey = (driver || 'snmp-v2c').toLowerCase();
    const drv = DRIVERS[drvKey];
    // Driver ignoto (es. typo "snmpv2"): senza guardia `drv` resta undefined e la fase
    // SNMP verrebbe saltata IN SILENZIO restituendo comunque {ok:true} -> l'utente crede
    // che l'SNMP sia stato interrogato. Come /api/crawl e /api/poll: rifiuta esplicito.
    if (!drv) return res.json({ ok: false, error: 'Driver non supportato: ' + drvKey });

    let ips;
    try { ips = expandSubnet(subnet); }
    catch(e) { return res.json({ ok: false, error: e.message }); }
    resetToolWarnings();   // gli strumenti mancanti si contano PER scansione: installare `ping` fa sparire l'avviso al giro dopo

    const safe = String(safeMode) !== 'false';
    const defaultConc = safe ? 32 : 64;
    const maxConc = safe ? 48 : 96;
    const CONC = Math.min(parseInt(concurrency) || defaultConc, maxConc);
    const interBatchDelayMs = safe ? 40 : 0;
    const reqTimeoutMs = Math.max(500, Math.min(parseInt(timeout || 2, 10) * 1000, 4000));
    const pingTimeoutMs = safe ? Math.min(reqTimeoutMs, 700) : Math.min(reqTimeoutMs, 500);
    // Ritentativi ping: DEFAULT 1 (ping singolo, come nmap/fping — 1 giro veloce).
    // Il ping-multiplo spaziato costava ~pingTries×timeout su OGNI ip morto di una /24
    // (≈2× lo sweep → timeout lato client) senza portare valore: su una LAN la presenza
    // autorevole e' l'ARP (vedi passo 2, un host on-segment che perde l'ICMP viene
    // comunque marcato alive dalla sua voce ARP), non il martellamento ICMP. Resta
    // opt-in via `pingRetries` (1-4) per path patologici (es. lab cross-subnet
    // rate-limited dove l'ARP-SNMP non copre).
    const pingTries = Math.max(1, Math.min(parseInt(req.body?.pingRetries, 10) || 1, 4));
    // Modalita' STEALTH (anti-IDS): OPT-IN, default OFF → comportamento veloce invariato.
    // SERIALIZZA la base sweep (concorrenza 1) e distanzia i probe con JITTER, cosi' il
    // packet-rate non fa un picco e non scattano le soglie rate-based dell'IDS (profilo
    // "polite"/T2 di nmap). Vale SOLO per la base sweep di IP SCONOSCIUTI — la fase con
    // firma di scansione; il crawl/deep su device gia' noti resta parallelo (CRAWL_POOL),
    // che non e' una firma. Attivabile con { stealth:true } o { scanDelay:<ms> }.
    const stealth = String(req.body?.stealth) === 'true' || parseInt(req.body?.scanDelay, 10) > 0;
    const scanDelayMs = stealth ? Math.max(50, Math.min(parseInt(req.body?.scanDelay, 10) || 400, 5000)) : 0;
    // Concorrenza del base sweep. Furtiva = 1 (serializzato, uccide la firma di rate).
    // Normale/Sicura usano CONC, che e' GIA' scalato da `safe` (defaultConc 32 vs 64,
    // maxConc 48 vs 96, + interBatchDelayMs 40) -> la "concorrenza ridotta" di Sicura e'
    // gia' onorata a monte; NON ri-dimezzare qui (sarebbe over-throttle).
    const sweepConc = stealth ? 1 : CONC;
    const total = ips.length;
    // Furtiva: ordine di scansione RANDOMIZZATO. L'ordine sequenziale (.1,.2,.3...) e'
    // una firma di sweep quanto il timing fisso -> lo mescoliamo. Le righe restano
    // indicizzate per IP (output ordinato); cambia solo la SEQUENZA dei probe.
    const sweepOrder = stealth ? _shuffled(ips) : ips;
    const rows = ips.map(ip => ({
      ip,
      alive: false,
      pingReachable: false,
      status: 'Inattivo',
      hostname: '',
      descr: '',
      objectId: '',
      snmpReachable: false,
      snmpDriver: '',
      snmpVersions: [],          // TUTTE le versioni SNMP a cui il device risponde
      needsCredentials: false,   // v3 rilevato senza credenziali (da configurare)
      mac: '',
      vendor: '',
      httpTitle: '',
      httpsTitle: '',
      services: [],
      netbiosName: '',
      netbiosGroup: '',
      smbShares: [],
      cast: false,
    }));
    // Indice ip -> riga: lo sweep e la fase mDNS risolvono la riga per IP molte volte;
    // con rows.find() sarebbe O(n^2) su una /24 (fino a ~1M scansioni lineari). O(1).
    const rowByIp = new Map(rows.map(r => [r.ip, r]));

    // 1) Ping sweep (stealth → serializzato + scan-delay con jitter; altrimenti a batch)
    for (let i = 0; i < total; i += sweepConc) {
      const batch = sweepOrder.slice(i, i + sweepConc);
      const results = await Promise.all(batch.map(ip => _pingHostRetry(ip, pingTimeoutMs, pingTries).catch(() => ({ alive: false, ttl: null }))));
      results.forEach((res, idx) => {
        const ip = batch[idx];
        const row = rowByIp.get(ip);
        if (!row) return;
        row.pingReachable = !!res.alive;
        row.alive = !!res.alive;
        row.status = res.alive ? 'On' : 'Inattivo';
        if (res.ttl != null) row.ttl = res.ttl;   // hint OS dal TTL (os-hint) → consumato da classify
      });
      if (i + sweepConc < total) {
        const gap = stealth
          ? _stealthDelayMs(scanDelayMs, 0.3)                                   // anti-IDS: ritardo jitterato
          : (interBatchDelayMs > 0 ? interBatchDelayMs + Math.floor(Math.random() * 60) : 0);
        if (gap > 0) await new Promise(r => setTimeout(r, gap));
      }
    }

    // 2) ARP/MAC+Vendor (passivo)
    let arpMap = new Map();
    try { arpMap = await _readArpMap(); }
    catch (e) { console.warn(`  [DISCOVER] ARP non disponibile: ${e.message}`); }
    const localIfaces = _readLocalInterfaceMap();
    rows.forEach(r => {
      const mac = arpMap.get(r.ip) || localIfaces.get(r.ip) || '';
      if (mac) {
        r.mac = mac;
        // Il vendor esce dal REGISTRO (IEEE 57k + plugin per-vendor, aggiornabile
        // con `npm run update-oui`), non da una tabella scritta a mano nel codice
        // di scansione. Quella tabella non era solo ridondante: era anche
        // SBAGLIATA — 18:60:24 vi risultava «Hewlett Packard» mentre lo IEEE lo
        // assegna a Canon — e siccome `row.vendor` è il primo anello della catena
        // di fusione (engine/fusion-scorer.js), l'errore vinceva su tutto il resto.
        r.vendor = _ouiVendor(mac);
        // ARP autorevole (come nmap sulla LAN): un host on-segment con voce ARP locale
        // HA risposto all'ARP → e' presente sul filo anche se ha perso l'ICMP (ping
        // singolo, o host con ICMP filtrato/flaky). Lo marchiamo alive SENZA fingere un
        // ping: `pingReachable` resta false → niente evidenza ICMP, la presenza pesa
        // come ARP nello scoring. Cross-subnet la cache ARP locale contiene solo il
        // gateway (non i singoli host) → nessun falso positivo off-segment.
        if (!r.alive) { r.alive = true; r.status = 'On'; r.viaArp = true; }
      }
    });

    // 2b) mDNS (DNS-SD) + SSDP (UPnP) — OPT-IN. Sweep multicast del SEGMENTO LOCALE che
    // fa emergere i device a PORTE CHIUSE (telefoni, tablet, elettrodomestici smart, TV,
    // speaker): ignorano ping/SNMP/porte di gestione ma si ANNUNCIANO in multicast. Il
    // SERVIZIO pubblicato È il tipo (vendor-neutral) -> tipo+marca+modello MISURATI in
    // row.mdns, letti dal classificatore. Solo IP nel range scansionato (il multicast è
    // link-local: nessun risultato cross-subnet, onesto per design). Additivo, difensivo.
    const useMdns = bodyFlag(req.body?.mdns, false);
    if (useMdns) {
      try {
        const scannedSet = new Set(ips);
        const mdnsDeadline = stealth ? 4000 : (safe ? 3000 : 2500);
        const mdnsFound = await _mdnsSsdpSweep({ deadlineMs: mdnsDeadline });
        let mdnsN = 0;
        for (const [ip, identity] of mdnsFound) {
          if (!scannedSet.has(ip)) continue;              // solo il range richiesto (link-local)
          const row = rowByIp.get(ip);
          if (!row) continue;
          row.mdns = identity;
          if (identity.host && !row.hostname) row.hostname = _cleanHostname(identity.host);
          if (identity.manufacturer && !row.vendor) row.vendor = identity.manufacturer;
          if (!row.alive) { row.alive = true; row.status = 'On'; row.viaMdns = true; }
          mdnsN++;
        }
        if (mdnsN) console.log(`  [DISCOVER] ${subnet}: mDNS/SSDP ha annunciato ${mdnsN} device`);
      } catch (e) { console.warn(`  [DISCOVER] mDNS/SSDP: ${e.message}`); }
    }

    // 2c) Secondo segnale per chi ha taciuto al ping: TCP. Un percorso che limita il ritmo dell'ICMP
    // (router, firewall, CoPP) lascia passare i primi ping di un giro e scarta gli altri: con decine di
    // sonde insieme restavano fuori host accesi (misurato: di ogni raffica passavano i primi 6).
    // Sul segmento del server non serve: li' decide l'ARP (passo 2), che quel limite non tocca.
    // «Furtiva» e «Solo ping» chiedono meno rumore: per loro nessuna connessione in piu'.
    if (detectSnmp && !stealth) {
      const localNets = arpMap.size ? _localIpv4Networks() : [];   // senza tabella ARP quella prova non c'e'
      const silent = rows.filter(r => !r.alive && !r.mac && !_ipInLocalNets(r.ip, localNets));
      for (let i = 0; i < silent.length; i += sweepConc) {
        await Promise.all(silent.slice(i, i + sweepConc).map(async row => {
          try {
            const open = (await Promise.all(PRESENCE_TCP_PORTS.map(def => _tcpProbe(row.ip, def, pingTimeoutMs)))).filter(Boolean);
            if (open.length) { row.services = open; row.alive = true; row.status = 'On'; }   // `pingReachable` resta false
          } catch (_) {}   // una sonda che rigetta (EMFILE/ENOBUFS) non deve far cadere la scansione
        }));
      }
    }

    // 3) Enrichment solo sui candidati: ping OK o MAC visto in ARP.
    // Questo evita che una /24 resti bloccata per minuti su IP inesistenti.
    // «Ignora ping» (OPT-IN, default off = identico a prima): sonda ANCHE gli IP
    // muti all'ICMP — sulle reti reali firewall/CoPP filtrano o deprioritizzano il
    // ping, ma il device risponde a SNMP dalla mgmt station. Un responder SNMP
    // viene marcato vivo piu' sotto (prova di vita misurata, non inventata). In
    // Furtiva l'enrichment resta serializzato+shuffle → nessuna firma di rate.
    // «Solo ping» e' una garanzia del SERVER, non solo del dialogo: senza SNMP «ignora ping» non ha niente da fare (sonda i muti all'ICMP con SNMP), e
    // lasciarlo valere scansionava l'intero intervallo — fino a 1024 host — con DNS inverso e sonde web.
    const ignorePingOn = detectSnmp && bodyFlag(ignorePing, false);
    const scanRows = ignorePingOn ? rows.slice() : rows.filter(r => r.alive || r.mac);
    // Furtiva: stessa cura del ping sweep anche sull'arricchimento (una GET SNMP UDP 161
    // + probe TCP/DNS per candidato = anch'esso uno sweep). Serializza (conc 1), ordine
    // RANDOMIZZATO e pacing jitterato tra gli host -> niente seconda firma sequenziale.
    const enrichConc = stealth ? 1 : (safe ? 8 : 16);
    const enrichOrder = stealth ? _shuffled(scanRows) : scanRows;
    for (let i = 0; i < enrichOrder.length; i += enrichConc) {
      const batch = enrichOrder.slice(i, i + enrichConc);
      await Promise.all(batch.map(async row => {
        try {
          const jobs = [];
          if (detectDns) {
            jobs.push((async () => {
              let dnsTo;
              try {
                const names = await Promise.race([
                  dns.reverse(row.ip),
                  new Promise((_, rej) => { dnsTo = setTimeout(() => rej(new Error('dns-timeout')), 700); }),
                ]);
                if (Array.isArray(names) && names[0]) { row.hostname = _cleanHostname(names[0]); row.hostnameFrom = 'dns'; }
              } catch (_) {} finally { clearTimeout(dnsTo); }
            })());
          }
          if (detectWeb) {
            // Base = probe web AGGRESSIVO: lo scan normale resta veloce. I web server
            // embedded lenti (UPS/NAS/switch) che qui rispondono oltre soglia vengono
            // ri-provati con piu' pazienza in DEEP-SCAN (opt-in), non nel fast path.
            jobs.push(_httpProbe(row.ip, false, safe ? 650 : 450).then(v => { row.httpTitle = v; }).catch(() => {}));
            jobs.push(_httpProbe(row.ip, true, safe ? 650 : 450).then(v => { row.httpsTitle = v; }).catch(() => {}));
          }
          if (detectSnmp && drv?.probe) {
            jobs.push((async () => {
              try {
                const sn = await drv.probe({
                  ...v3,   // PRIMA: le credenziali v3 arrivano dal corpo, ma chi si sonda lo decide il server (un `host` nel corpo non lo sposta)
                  driver: driver || 'snmp-v2c',
                  host: row.ip,
                  community: community || 'public',
                  port: port || 161,
                  timeout: Math.max(1, Math.min(parseInt(timeout || 2, 10), 2)),
                });
                if (sn?.reachable) {
                  row.snmpReachable = true;
                  // Con «ignora ping» l'host puo' non aver mai risposto all'ICMP:
                  // la risposta SNMP E' la prova di vita (misurata).
                  if (!row.alive) { row.alive = true; row.status = 'On'; }
                  row.descr = sn.descr || row.descr;
                  row.objectId = sn.objectId || row.objectId;
                  row.sysServices = parseInt(sn.sysServices || 0, 10) || 0;
                  row.ipForwarding = sn.ipForwarding || 0;
                  row.bridgePorts = sn.bridgePorts || 0;
                  if (sn.model) row.snmpModel = String(sn.model).trim();   // ENTITY-MIB modello esatto
                  if (sn.functions) row.functions = sn.functions;          // MIB standard di funzione (stampa, UPS)
                  row.snmpDriver = sn.driverUsed || row.snmpDriver;
                  row.snmpVersions = Array.isArray(sn.snmpVersions) ? sn.snmpVersions : (sn.driverUsed ? [sn.driverUsed] : []);
                  row.needsCredentials = !!sn.needsCredentials;
                  // Matricola del chassis: chiave AUTOREVOLE per fondere le NIC di
                  // uno stesso apparato fisico (host-merge). Vuota se non esposta.
                  if (sn.serialNumber) row.serialNumber = String(sn.serialNumber).trim();
                  // Motore SNMPv3 (anche senza credenziali) + nome dichiarato dall'apparato:
                  // host-merge ci riconosce lo stesso agente su piu' indirizzi.
                  if (sn.engine) Object.assign(row, sn.engine);
                  if (sn.hostname) row.sysName = _cleanHostname(sn.hostname) || '';
                  // IP PROPRI del device (own-ip, host-merge): fondono anche una NIC
                  // rimasta MUTA allo scan (golden A1). Walk leggero, solo sui responder
                  // e non in FURTIVA (footprint SNMP minimo). >1 IP = puo' fondere; <=1
                  // non serve. Fallimento -> nessun ownIps, mai un errore fatale.
                  if (!stealth && drv?.deviceIps) {
                    try {
                      const di = await drv.deviceIps({
                        ...v3,   // PRIMA, come sopra: l'indirizzo non e' del corpo
                        driver: sn.driverUsed || driver || 'snmp-v2c',
                        host: row.ip,
                        community: community || 'public',
                        port: port || 161,
                        timeout: Math.max(1, Math.min(parseInt(timeout || 2, 10), 2)),
                      });
                      if (di && Array.isArray(di.ips) && di.ips.length > 1) row.ownIps = di.ips;
                    } catch (_) {}
                  }
                  // Il nome che l'apparato dichiara di se' (sysName) vale come hostname solo se il DNS
                  // non ne ha dato uno; e si ricorda DA DOVE viene, perche' chi classifica non lo
                  // presenti come «risolto dal DNS» quando e' una lettura SNMP.
                  if (!row.hostname && sn.hostname) { row.hostname = _cleanHostname(sn.hostname); if (row.hostname) row.hostnameFrom = 'snmp'; }
                  row.alive = true;
                  row.status = 'On';
                }
              } catch (_) {}
            })());
          }
          await Promise.all(jobs);
          if (row.httpTitle || row.httpsTitle) {
            row.alive = true;
            row.status = 'On';
          }
          if (!row.alive && row.mac) {
            // presenza in ARP locale: forte indizio di host presente di recente
            row.status = 'Inattivo';
          }
        } catch (e) {
          console.warn(`  [DISCOVER] enrichment ${row.ip}: ${e.message}`);
        }
      }));
      if (stealth && i + enrichConc < enrichOrder.length) {
        const gap = _stealthDelayMs(scanDelayMs, 0.3);   // anti-IDS: pacing jitterato tra host
        if (gap > 0) await new Promise(r => setTimeout(r, gap));
      }
    }

    const useDeepScan = bodyFlag(deepScan, false);

    // Nome dell'HOST LOCALE (la macchina che esegue InfraNet): `nbtstat -A` sul PROPRIO
    // IP fallisce ("Host non trovato") -> il nome del computer locale si prende da
    // os.hostname(). Nessun probe di rete: vale in OGNI cadenza e su ogni OS.
    {
      const localName = _cleanHostname(os.hostname() || '');
      if (localName) for (const r of rows) {
        if (r.alive && !r.hostname && localIfaces.has(r.ip)) r.hostname = localName;
      }
    }

    // Risoluzione nomi NetBIOS — in Normale e Sicura (OFF solo su FURTIVA) e senza
    // deep-scan (il deep-scan fa gia' nbtstat). Un PC Windows non parla SNMP ne' quasi
    // mai annuncia il nome via mDNS: `nbtstat -A` (una singola query NBSTAT per host
    // gia'-vivo) e' l'unica fonte affidabile del nome. Aggiunge una firma NetBIOS al
    // footprint -> resta OFF solo sulla FURTIVA (stealth vero, zero firma NetBIOS); su
    // Sicura e' entro l'"anti-IDS leggero", con concorrenza piu' gentile. Solo host VIVI
    // ancora SENZA nome; solo se il server e' Windows (nbtstat esiste li').
    if (!stealth && !useDeepScan && os.platform() === 'win32') {
      const nameTargets = rows.filter(r => r.alive && !r.hostname);
      const NBCONC = safe ? 4 : 12;   // Sicura: piu' gentile · Normale: veloce/parallelo
      for (let i = 0; i < nameTargets.length; i += NBCONC) {
        await Promise.all(nameTargets.slice(i, i + NBCONC).map(async row => {
          try {
            const nb = await _netbiosProbe(row.ip);
            if (nb && nb.name) {
              row.netbiosName = nb.name;
              row.hostname = _cleanHostname(nb.name);
              if (nb.group) row.netbiosGroup = nb.group;
              if (nb.smbServer) row.netbiosServer = true;
              if (Array.isArray(nb.records) &&
                  nb.records.some(rc => rc.suffix === '1B' || (rc.suffix === '1C' && rc.kind === 'group')))
                row.netbiosDomainCtrl = true;
              if (!row.mac && nb.mac) row.mac = nb.mac;
            }
          } catch (_) {}
        }));
      }
    }

    // Con «ignora ping» il deep-scan TCP resta sui SOLI host con un segno di vita
    // (ping/ARP/SNMP appena marcato/web): niente sweep TCP su 250 IP morti.
    const deepRows = ignorePingOn ? scanRows.filter(r => r.alive || r.mac) : scanRows;
    if (useDeepScan && deepRows.length) {
      const deepConc = stealth ? 1 : (safe ? 3 : 6);   // stealth: deep-scan serializzato
      const deepTimeoutMs = safe ? 850 : 650;
      for (let i = 0; i < deepRows.length; i += deepConc) {
        const batch = deepRows.slice(i, i + deepConc);
        await Promise.all(batch.map(async row => {
          try {
            // Ri-prova web PAZIENTE (solo qui, in deep-scan): i web server embedded
            // (UPS Eaton, NAS LaCie, switch GS1200) rispondono lenti e il probe base
            // aggressivo puo' averli mancati. Piu' tempo -> titolo -> vendor+tipo. Solo
            // se il titolo manca ancora; gira in parallelo all'identity scan.
            const patientMs = safe ? 1200 : 900;
            const webJobs = [];
            if (detectWeb && !row.httpTitle) webJobs.push(_httpProbe(row.ip, false, patientMs).then(v => { if (v) row.httpTitle = v; }).catch(() => {}));
            if (detectWeb && !row.httpsTitle) webJobs.push(_httpProbe(row.ip, true, patientMs).then(v => { if (v) row.httpsTitle = v; }).catch(() => {}));
            const [deep] = await Promise.all([_deepIdentityScanHost(row.ip, safe, deepTimeoutMs), ...webJobs]);
            if (row.httpTitle || row.httpsTitle) { row.alive = true; row.status = 'On'; }
            const services = deep.services || [];
            if (services.length) {
              row.services = services;
              row.alive = true;
              row.status = 'On';
            }
            if (deep.netbios) {
              row.netbiosName = deep.netbios.name || row.netbiosName || '';
              row.netbiosGroup = deep.netbios.group || row.netbiosGroup || '';
              // Segnale di RUOLO NetBIOS per la classificazione: <20> (Server service =
              // file/print sharing attivo) e <1B>/<1C> (Domain (Controller)). Prima
              // veniva parsato ma SCARTATO — ora arriva al classificatore per distinguere
              // host Windows (pc/server) dagli apparati di rete. Vendor-neutral.
              if (deep.netbios.smbServer) row.netbiosServer = true;
              if (Array.isArray(deep.netbios.records) &&
                  deep.netbios.records.some(r => r.suffix === '1B' || (r.suffix === '1C' && r.kind === 'group')))
                row.netbiosDomainCtrl = true;
              if (!row.mac && deep.netbios.mac) row.mac = deep.netbios.mac;
              if (!row.hostname && deep.netbios.name) row.hostname = _cleanHostname(deep.netbios.name);
              row.alive = true;
              row.status = 'On';
            }
            if (Array.isArray(deep.smbShares) && deep.smbShares.length) {
              row.smbShares = deep.smbShares;
              row.alive = true;
              row.status = 'On';
            }
            if (deep.cast && deep.cast.cast) {
              // Confermato device Google Cast (protocollo, vendor-neutral): media
              // player / TV. Il nome "friendly" del device diventa hostname se manca.
              row.cast = true;
              if (deep.cast.name && !row.hostname) row.hostname = _cleanHostname(deep.cast.name);
              row.alive = true;
              row.status = 'On';
            }
          } catch (e) {
            console.warn(`  [DISCOVER] deep ${row.ip}: ${e.message}`);
          }
        }));
        if (safe && i + deepConc < deepRows.length) {
          await new Promise(r => setTimeout(r, 80 + Math.floor(Math.random() * 80)));
        }
      }
    }

    // Declassa i duplicati ARP stantii: una riga viva SOLO via ARP-autorevole il cui
    // MAC e' gia' vivo (ping/snmp) o in un lease DHCP a un ALTRO IP e' lo stesso device
    // visto a un IP vecchio (es. cambio IP DHCP) -> torna "Inattivo" (resta visibile,
    // manual-first). Le voci morte senza MAC gia' non arrivano qui (netsh in _readArpMap).
    const _dhcpStrong = new Map();
    for (const l of (Array.isArray(req.body?.dhcpLeases) ? req.body.dhcpLeases : [])) {
      const mac = _normMac(String(l?.mac || '')); const ip = String(l?.ip || '').trim();
      if (mac && /^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && !_dhcpStrong.has(mac)) _dhcpStrong.set(mac, ip);
    }
    const _staleDup = _demoteStaleArpDup(rows, _dhcpStrong);
    if (_staleDup.length) console.log(`  [DISCOVER] ${subnet}: ${_staleDup.length} duplicati ARP stantii -> Inattivo`);

    const results = rows
      .filter(r => r.alive || r.mac || r.hostname || r.httpTitle || r.httpsTitle || r.snmpReachable || r.netbiosName || (r.services && r.services.length) || (r.smbShares && r.smbShares.length) || r.mdns)
      .map(r => {
        const dec = _decorateDiscoveryRow(r);
        // Privacy (misurato != dichiarato): il classificatore ha GIA' consumato l'identita'
        // mDNS/SSDP completa DENTRO la decorazione, e host->hostname (ripulito) +
        // manufacturer->vendor sono gia' nei campi normali. Verso il client teniamo solo la
        // PROVENIENZA (tipo/servizi), non i NOMI dichiarati: un friendlyName UPnP o un TXT
        // possono contenere dati personali ("iPhone di Mario"). Non li esponiamo/salviamo.
        if (dec && dec.mdns) dec.mdns = publicMdns(dec.mdns);
        return dec;
      });

    // 4) DHCP come sorgente Scopri: i lease danno il binding IP<->MAC (+ hostname)
    // anche per host DORMIENTI (mobile/IoT in power-save) che ora non rispondono a
    // ping/ARP. Per ogni lease DENTRO la subnet scansionata e NON gia' trovato,
    // aggiungiamo una riga candidata decorata IDENTICA alle altre (vendor via OUI):
    // osservata, NON viva (manual-first, l'utente decide). Il frontend invia
    // store._dhcpLeases (import gratis incolla/file o pull live pack). Funziona
    // ANCHE a zero SNMP (rete dietro Synology/router). Vendor-neutral.
    const dhcpLeases = Array.isArray(req.body?.dhcpLeases) ? req.body.dhcpLeases : [];
    if (dhcpLeases.length) {
      const ipSet = new Set(ips);
      const haveIp = new Set(results.map(r => r.ip));
      let addedDhcp = 0;
      for (const lease of dhcpLeases) {
        const ip = String(lease?.ip || '').trim();
        const mac = String(lease?.mac || '').trim();
        if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) continue;
        if (!ipSet.has(ip) || haveIp.has(ip) || !mac) continue;
        haveIp.add(ip);
        results.push(_decorateDiscoveryRow(
          { ip, mac, hostname: _cleanHostname(lease.hostname || ''),
            alive: false, pingReachable: false, snmpReachable: false,
            status: 'Inattivo', dhcpLease: true },
          { viaProtocol: 'DHCP', viaFrom: lease.source || lease.subnet || '' }
        ));
        addedDhcp++;
      }
      if (addedDhcp) console.log(`  [DISCOVER] ${subnet}: +${addedDhcp} candidati da lease DHCP`);
    }

    const found = results.filter(r => r.alive).length;
    console.log(`  [DISCOVER] ${subnet}: scansionati ${total}, candidati ${results.length}, attivi ${found}, safe=${safe}, conc=${CONC}`);
    // Gli strumenti di sistema che sono mancati durante la scansione (`ping`, la tabella ARP):
    // senza questo un «0 host» e' indistinguibile da una rete vuota.
    const warnings = toolWarnings();
    if (warnings.length) console.warn(`  [DISCOVER] ${subnet}: strumenti mancanti: ${warnings.map(w => w.tool).join(', ')}`);
    res.json({ ok: true, total, found, seen: results.length, results, safeMode: safe, concurrencyUsed: sweepConc, stealth, scanDelayMs, warnings, detectSnmp, ignorePing: ignorePingOn });
  } catch (err) {
    const msg = err?.message || String(err);
    console.error(`  [DISCOVER] errore non fatale: ${msg}`);
    console.error(err?.stack || err);
    if (!res.headersSent) res.status(500).json({ ok: false, error: msg });
  }
});

// ---- Topology discovery (LLDP / CDP) ----------------------------------------
// Solo admin

router.post('/api/topology', auth.requireAdmin, async (req, res) => {
  const cfg0   = req.body ?? {};
  const driver = (cfg0.driver || '').toLowerCase();
  const drv    = DRIVERS[driver];

  if (!drv) {
    return res.json({ ok: false, error: `Driver non supportato: ${driver}` });
  }
  if (typeof drv.pollNeighbors !== 'function') {
    return res.json({ ok: false, error: `Driver non supporta topology: ${driver}` });
  }
  const h = hostOrName(cfg0.host);
  if (h.error) return res.json({ ok: false, error: h.error });
  const cfg = { ...cfg0, host: h.host };

  try {
    const data = await drv.pollNeighbors(cfg);

    // Correlazione topologica lato server: se il browser ha inviato il contesto
    // progetto (srcNodeId + projectNodes + projectPorts), calcola i candidati
    // LLDP/CDP + FDB + ARP/FDB e li aggiunge al payload come suggestedLinks.
    // Additivo e non-breaking: il browser usa suggestedLinks se presenti,
    // altrimenti continua con il matching client-side.
    if (cfg.srcNodeId &&
        Array.isArray(cfg.projectNodes) && cfg.projectNodes.length &&
        cfg.projectPorts && typeof cfg.projectPorts === 'object') {
      try {
        const portIndex = buildPortIndex(cfg.projectPorts, cfg.projectLagGroups || {});
        const macIndex  = buildMacIndex(cfg.projectNodes, cfg.projectPorts);
        const portMacIndex = buildPortMacIndex(cfg.projectPorts);
        // I vicini che NON diventano un candidato non spariscono più: escono con
        // il loro motivo. Un link che manca senza spiegazione è indistinguibile
        // da un apparato che non ha vicini — ed è così che i difetti si nascondono.
        const unresolved = [];
        const cset = buildNeighborCandidates(
          cfg.srcNodeId,
          data.neighbors || [],
          cfg.projectNodes,
          portIndex,
          macIndex,
          portMacIndex,
          // la tabella MAC dello switch che ha parlato: dice se l'annuncio e' arrivato su un cavo o attraverso un segmento
          { unresolved, fdbTable: data.fdbTable || {}, isVirtualMac: _isVirtualMac }
        );
        const fdbRes = buildFdbCandidates(
          cfg.srcNodeId,
          data.fdbTable || {},
          data.arpTable || {},
          cfg.projectNodes,
          portIndex,
          portMacIndex,
          { isVirtualMac: _isVirtualMac }
        );
        for (const sl of fdbRes.cset.values()) cset.add(sl.src, sl.dst, sl.confidence, sl.protocol);
        data.suggestedLinks = cset.values();
        if (fdbRes.sharedSegments.length) data.suggestedSharedSegments = fdbRes.sharedSegments;
        if (unresolved.length) data.unresolvedNeighbors = unresolved;
        console.log(`  [TOPO] ${cfg.host}: ${(data.neighbors||[]).length} vicini → ${data.suggestedLinks.length} link suggeriti` +
          (unresolved.length ? ` · ${unresolved.length} non agganciati (${[...new Set(unresolved.map(u => u.reason))].join(', ')})` : ''));
      } catch (e) {
        console.warn(`  [TOPO] suggestedLinks error (${cfg.srcNodeId}): ${e.message}`);
      }
    }

    res.json({ ok: true, ...data });
  } catch (err) {
    const msg = err?.message || String(err);
    console.error(`  [TOPO] ${driver} ${cfg.host}: ${msg}`);
    res.json({ ok: false, error: msg });
  }
});

// ---- Topology crawl - BFS via LLDP/CDP (SSE streaming) ---------------------
// Parte da un dispositivo seme e segue i link LLDP/CDP ricorsivamente.
// Usa Server-Sent Events per inviare aggiornamenti in tempo reale al client.
// Solo admin.

router.post('/api/discover/topology', auth.requireAdmin, async (req, res) => {
  const {
    seed, seeds: seedsArr,
    driver = 'snmp-v2c', community = 'public',
    port = 161, timeout = 3, maxDepth: maxDepthRaw = 5, maxDevices: maxDevicesRaw = 100,
    scanCidr, allowPublicNeighbors: allowPublicRaw, ...v3
  } = req.body ?? {};
  const allowPublicNeighbors = bodyFlag(allowPublicRaw, false);
  // «Solo ping»: la topologia vive di SNMP, e la scansione che l'ha escluso non la fa partire — lo dice il server, non solo il dialogo.
  if (!bodyFlag(req.body?.detectSnmp, true)) {
    return res.status(400).json({ ok: false, error: 'Scansione «solo ping»: la topologia usa SNMP e non parte senza' });
  }
  // L'ambito (`scanCidr`) si valida PRIMA di aprire il flusso: un valore che non e' un testo, o senza una sola voce valida, e' un 400 — non un filtro vuoto
  // che scarta in silenzio ogni vicino, ne' un filtro spento da una voce sbagliata.
  const scope = scanScope(scanCidr);
  if (scope.error) return res.status(400).json({ ok: false, error: scope.error, invalid: scope.invalid });

  // Tetti: arrivavano grezzi dal corpo. `maxDepth:99` + `maxDevices:100000` non
  // sono una richiesta legittima, sono una scansione che non finisce (smoke 07/09).
  const _clamp = (v, def, min, max) => {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : def;
  };
  const maxDepth   = _clamp(maxDepthRaw, 5, 1, 16);
  const maxDevices = _clamp(maxDevicesRaw, 100, 1, 5000);

  const drv = DRIVERS[(driver || 'snmp-v2c').toLowerCase()];
  if (!drv) return res.status(400).json({ ok: false, error: 'Driver non supportato' });

  // Accetta seeds[] (multi-source) o seed (singolo) - backward compatible
  // I semi si leggono con la definizione unica: `999.1.1.1` non e' un seme, e un multicast
  // non e' un host a cui spedire la community. Cio' che si scarta si DICE (sotto, come
  // eventi 'warn' del crawl) invece di sparire dalla lista.
  const semi = targetList(Array.isArray(seedsArr) ? seedsArr : [seed]);
  const seeds = [...semi.targets.keys()];
  if (seeds.length === 0) {
    return res.status(400).json({
      ok: false, error: 'Nessun IP seme valido',
      rejected: semi.rejected.map(r => ({ ip: r.value, reason: r.reason })),
    });
  }

  // --- SSE headers ---
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-store');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  let aborted = false;
  // Disconnessione del client → stop. Si ascolta su `res` (ciclo di vita della RISPOSTA
  // SSE), NON su `req`: `req.on('close')` scatta gia' quando il body della richiesta e'
  // stato consumato (client ancora connesso) → falso abort che troncava il crawl al 1o
  // livello. `res.on('close')` scatta solo alla reale chiusura della connessione.
  res.on('close', () => { aborted = true; });

  // Heartbeat ogni 15 s per evitare timeout di proxy intermedi
  const hb = setInterval(() => { if (!aborted) res.write(':hb\n\n'); }, 15000);

  const send = obj => { if (!aborted) res.write(`data: ${JSON.stringify(obj)}\n\n`); };
  for (const r of semi.rejected) {
    send({ type: 'warn', ip: r.value, message: 'Seme scartato — ' + targetError({ ok: false, reason: r.reason, ip: r.value }, r.value) });
  }

  const cfg      = { driver, community, port, timeout, ...v3 };
  // ARP-SNMP: raccogliamo la ipNetToMediaTable di OGNI device SNMP del crawl per
  // proporre gli host visti a L2/L3 ma MUTI a ping/SNMP/LLDP (VPCS, off-segment).
  // Attivo SOLO se il client passa la subnet scansionata (`scanCidr`) → filtro
  // anti-rumore: si propongono solo IP dentro quella subnet (niente dump ARP di
  // un core-router). Vive dentro il crawl → gia' gated dal toggle "Espandi LLDP/CDP".
  // `scanCidr` e' una LISTA quando la scansione ha avuto piu' reti: il filtro vale per TUTTE (una sola lettura della lista). Una voce sbagliata
  // non lo spegne: le buone restano e le cattive si dicono (sotto, come eventi 'warn').
  const scanSet = scope.set;
  for (const bad of scope.invalid) send({ type: 'warn', message: 'Intervallo scartato nell\'ambito della scansione — ' + bad.text + ': ' + bad.error });

  // Fase deep/neighbor: BFS livello-sincrono con pool bounded (server/crawl-bfs.js).
  // La scansione BASE degli host resta altrove (sequenziale/anti-IDS); qui si
  // interrogano SOLO device gia' scoperti e autenticati. Determinismo garantito
  // (barriera + ordine IP): pool=1 e pool=N danno lo STESSO risultato (provato in
  // test/crawl-bfs.test.js). Le fasi ARP-SNMP e macsuck qui sotto lavorano su cio'
  // che crawlNetwork restituisce (results/arpTables/fdbTables/visited).
  try {
    const crawlOut = await crawlNetwork({
      seeds, maxDepth, maxDevices, pool: CRAWL_POOL, collectArp: !!scanSet,
      // ⚠️ `cfg` porta la community/l'handshake v3: va SOLO dove decidiamo noi.
      // I vicini li dichiara l'apparato interrogato, quindi il default è lo spazio
      // interno; l'ambito scansionato (dichiarato da una persona) resta ammesso, e
      // le reti su indirizzi pubblici si aprono con una richiesta esplicita.
      neighborPolicy: { allowPublic: allowPublicNeighbors === true, allow: scanSet },
      probe: ip => drv.probe({ ...cfg, host: ip }),
      pollNeighbors: ip => drv.pollNeighbors({ ...cfg, host: ip }),
      decorate: _decorateDiscoveryRow,
      emit: send,
      isAborted: () => aborted,
    });
    const { results, arpTables, ndTables, fdbTables, visited } = crawlOut;

  // --- ARP-SNMP: proponi gli host off-segment visti nelle ARP raccolte ---------
  // Host presenti nell'ARP di uno switch/router SNMP ma non trovati via SNMP/LLDP:
  // il loro IP+MAC (quindi il vendor OUI) e' noto senza ICMP. Bassa confidenza,
  // osservati, mai pre-selezionati (lo decide il client). Dedup + cap anti-rumore.
  if (scanSet && arpTables.length && !aborted) {
    const knownIps = new Set(visited);
    for (const r of results) { if (r && r.ip) knownIps.add(r.ip); }
    // Subnet ON-SEGMENT del collector: li' la sua ARP LOCALE e' autorevole, quindi
    // NON si resuscitano IP morti dall'ARP (spesso stantia) di un NAS/router on-segment
    // (es. la ipNetToMediaTable di una Synology piena di voci dormienti). L'ARP-SNMP
    // resta per gli host OFF-SEGMENT, il suo scopo.
    // Le reti locali con la loro maschera VERA (os.networkInterfaces().cidr): il
    // confine on/off-segment decide se un host è morto o solo dietro un router,
    // e assumerlo /24 sbagliava su /22 e /25 (audit D2).
    let localPrefixes = null;
    try {
      const cidrs = _readLocalCidrs();
      localPrefixes = cidrs.length ? cidrs : null;
    } catch (_) { localPrefixes = null; }
    const arpMap = new Map();   // ip -> { ip, mac, viaFrom } (dedup cross-device)
    for (const { table, fromIp } of arpTables) {
      for (const c of buildArpCandidates(table, { scanSet, knownIps, fromIp, localPrefixes })) {
        if (!arpMap.has(c.ip)) arpMap.set(c.ip, c);
      }
    }
    const CAP = 256;
    const total = arpMap.size;
    let list = [...arpMap.values()];
    const truncated = list.length > CAP;
    if (truncated) list = list.slice(0, CAP);
    // Un candidato ARP si INTERROGA prima di descriverlo: la regola (e il perché)
    // stanno in probeArpCandidates, qui resta l'impianto idraulico.
    const knownNames = [];
    for (const r of results) { const h = String((r && r.hostname) || '').trim(); if (h) knownNames.push(h); }
    const arpOut = await probeArpCandidates(list, {
      pool: CRAWL_POOL,
      probe: ip => drv.probe({ ...cfg, host: ip }),
      decorate: _decorateDiscoveryRow,
      knownNames,
      emit: send,
      isAborted: () => aborted,
    });
    for (const device of arpOut.rows) results.push(device);
    console.log(`  [CRAWL] ARP-SNMP: ${total} candidati off-segment in ${scanCidr}${truncated ? ` (mostrati i primi ${CAP})` : ''} · ${arpOut.answered} hanno risposto SNMP`);
    if (truncated) send({ type: 'warn', message: `ARP: ${total} host visti, mostrati i primi ${CAP}` });
  }

  // Chi ha risposto da dietro un router non ha il MAC: lo ha l'ARP di quel router.
  // Il browser ha le sue righe (quelle trovate col ping non passano di qui): gli si mandano le coppie.
  if (arpTables.length && !aborted) {
    const macs = arpMacByIp(arpTables);
    for (const r of results) { if (r && !r.mac && macs[r.ip]) { r.mac = macs[r.ip]; r.macFrom = 'arp'; } }
    const inScope = Object.fromEntries(Object.entries(macs).filter(([ip]) => !scanSet || scanSet.has(ip)));
    if (Object.keys(inScope).length) send({ type: 'arpmac', macs: inScope });
  }

  // --- ND-SNMP: arricchisci i device col loro IPv6 (ipNetToPhysicalTable) --------
  // Simmetrico all'ARP-SNMP ma per IPv6. In v1 NON crea righe ip6-only (la tabella
  // Scopri è IPv4-centrica): usa i vicini ND per ATTACCARE l'IPv6 (global/ULA) ai
  // device già scoperti, per MAC. Manual-first: popola l'ip6 PROPOSTO sulla riga,
  // l'utente lo conferma in import. Dedup cross-device per ip6. Non gate su scanSet
  // (IPv4): l'ND è IPv6, basta avere raccolto le tabelle.
  if (ndTables.length && !aborted) {
    const nd6 = {};            // macKey -> primo ip6 global/ULA (mappa per il client, che usa la STESSA chiave)
    const byMac = new Map();   // macKey -> prima riga device con quel MAC
    for (const r of results) { const m = macKey(r && r.mac); if (m && !byMac.has(m)) byMac.set(m, r); }
    const seen6 = new Set();
    for (const { table, fromIp } of ndTables) {
      for (const c of buildNdCandidates(table, { fromIp })) {
        const mh = macKey(c.mac);
        if (!mh) continue;                           // un vicino senza un MAC leggibile non ha una chiave: non entra nella mappa
        if (nd6[mh] || seen6.has(c.ip6)) continue;   // un solo ip6 per MAC (primo global/ULA)
        nd6[mh] = c.ip6;
        seen6.add(c.ip6);
        const row = byMac.get(mh);
        if (row && !row.ip6) row.ip6 = c.ip6;        // arricchimento server-side (payload 'done')
      }
    }
    const n6 = Object.keys(nd6).length;
    // Un solo evento 'nd' (come 'located' del macsuck): il client attacca l'ip6 alle
    // sue righe per MAC. Manual-first: è un IPv6 PROPOSTO, l'utente lo conferma in import.
    if (n6) { send({ type: 'nd', nd6 }); console.log(`  [CRAWL] ND-SNMP: ${n6} IPv6 (ipNetToPhysicalTable)`); }
  }

  // --- macsuck: localizza i MAC scoperti sulla loro porta di accesso -----------
  // Dalla FDB raccolta: per ogni MAC noto (device del crawl + candidati ARP +
  // gli host gia' scoperti dal client via sweep, passati come targetMacs) trova
  // la porta edge (min MAC co-appresi = accesso; uplink/trunk scartati). UN solo
  // evento 'located' → il client applica l'edge a TUTTE le sue righe, comprese
  // quelle dello sweep on-segment. Manual-first: e' un indizio, non un cavo.
  if (fdbTables.length && !aborted) {
    const targets = new Set();
    for (const r of results) {
      const m = String((r && r.mac) || '').trim().toLowerCase();
      if (m) targets.add(m);
    }
    const bodyMacs = Array.isArray(req.body?.targetMacs) ? req.body.targetMacs : [];
    for (const m of bodyMacs) {
      const mm = String(m || '').trim().toLowerCase();
      if (mm) targets.add(mm);
    }
    const edges = locateMacsOnEdge(fdbTables, {
      targets: targets.size ? targets : null,
      isVirtualMac: _isVirtualMac,
    });
    const located = Object.keys(edges).length;
    if (located) send({ type: 'located', edges });
    console.log(`  [CRAWL] macsuck: ${located} MAC localizzati su porta da ${fdbTables.length} switch`);
  }

    send({ type: 'done', total: results.length, results });
  } catch (err) {
    // Qualsiasi eccezione (crawlNetwork, ARP-SNMP, macsuck, decorate) NON deve lasciare
    // aperta la connessione SSE (client appeso) ne' diventare un unhandledRejection:
    // segnala l'errore al client e chiudi SEMPRE nel finally.
    try { send({ type: 'error', message: err?.message || String(err) }); } catch (_) {}
  } finally {
    clearInterval(hb);
    try { res.end(); } catch (_) {}
  }
});

module.exports = router;

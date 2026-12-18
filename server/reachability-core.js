'use strict';
// ============================================================
//  SWEEP DI RAGGIUNGIBILITA' — il lavoro dietro POST /api/reachability, chiamabile anche dal server stesso
// ============================================================
// Era tutto dentro il gestore della rotta (server/routes/discovery.js): per farlo girare dal giro automatico servirebbe una richiesta HTTP
// con una sessione. Ora il lavoro sta qui e la rotta e' un involucro. Cambia SOLO da dove si chiama: la logica e' quella di prima, spostata
// di peso (la rete di sicurezza sono i test della rotta: scan-targets, ping-rtt). Nessuna dipendenza da Express.
const os = require('os');
const { _pingHostRetry, _readArpMap, _tcpProbe, PRESENCE_TCP_PORTS } = require('./netscan');
const { targetList, targetError } = require('./scan-target');   // la lettura unica dei bersagli
const { _parseIpv4Int } = require('../lib/cidr.js');
const { REACHABILITY_BATCH, REACHABILITY_MAX_IPS } = require('../lib/auto-monitor.js');   // ondata e tetto dello sweep: il client ne ricava la scadenza, UNA definizione

// IPv4 dotted → intero unsigned 32-bit (null se non valido): la definizione unica e' lib/cidr.js.
function _ipToInt(ip) { return _parseIpv4Int(ip); }
// Reti IPv4 LOCALI del server (address & netmask di ogni interfaccia non-interna).
// Distinguono un IP sul FILO del server — dove il silenzio ARP dopo il ping È una
// prova di assenza (l'ARP non si firewalla) — da un IP REMOTO dietro un router,
// dove il silenzio può essere solo filtraggio e NON prova nulla. Usa la netmask
// reale (non assume /24) per essere onesto su reti /16, /23, ecc.
function localIpv4Networks() {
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
function ipInLocalNets(ip, nets) {
  const v = _ipToInt(ip);
  if (v == null) return false;
  for (const n of nets) { if (((v & n.mask) >>> 0) === n.net) return true; }
  return false;
}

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
// `opts.timeout` in secondi (come nel corpo della richiesta); `opts._arpReader/_ping/_tcp/_localNets` solo per le prove.
// Ritorna il corpo della risposta: { ok:true, results, arpTable?, rejected? } oppure { ok:false, error }. Non lancia mai.
async function reachabilitySweep(ips, opts = {}) {
  const timeout = opts.timeout;
  const readArp = opts._arpReader || _readArpMap;
  const ping = opts._ping || _pingHostRetry, tcp = opts._tcp || _tcpProbe;   // iniettabili SOLO per le prove (la rete vera non si controlla)
  try {
    // I bersagli si leggono con la definizione unica (server/scan-target.js): una sonda per
    // indirizzo CANONICO — ping.exe leggerebbe `10.10.010.5` come 10.10.8.5, un altro host —,
    // e la risposta torna sotto ogni scrittura che il chiamante ha usato, perche' la sua lista
    // parla con le sue stringhe. Cio' che non e' un bersaglio si DICE (`rejected`), non sparisce.
    const { targets, rejected } = targetList(Array.isArray(ips) ? ips : [], { max: REACHABILITY_MAX_IPS });
    const list = [...targets.keys()];
    const scarti = rejected.length
      ? { rejected: rejected.map(r => ({ ip: r.value, reason: r.reason, message: targetError({ ok: false, reason: r.reason, ip: r.value }, r.value) })) }
      : {};
    if (!list.length) return { ok: true, results: {}, ...scarti };

    const pingMs = Math.max(300, Math.min((parseInt(timeout, 10) || 1) * 1000, 2000));
    const arp = await readArp().catch(() => new Map());   // ip -> mac (comunicazioni recenti)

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
        { const _pr = await ping(ip, pingMs, 2); if (_pr.alive) return { ip, alive: true, via: 'ping', ms: _pr.rttMs, msLess: !!_pr.rttLess }; }
        // 3) Fallback TCP: device che bloccano ICMP ma hanno web/mgmt aperto
        for (const def of PRESENCE_TCP_PORTS) {
          const t0 = Date.now();   // senza ICMP il tempo e' quello di CONNESSIONE alla porta: si dice anche nell'etichetta («via tcp:443»)
          if (await tcp(ip, def, Math.min(pingMs, 800))) return { ip, alive: true, via: 'tcp:' + def.port, ms: Date.now() - t0, msLess: false };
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
    const arp2 = await readArp().catch(() => arp);
    // Reti locali del server: solo sul FILO un ARP-miss dopo il ping è una prova
    // affidabile di assenza (presenza "onesta"); un remoto muto può essere filtrato.
    const localNets = opts._localNets || localIpv4Networks();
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
        r.absent = ipInLocalNets(ip, localNets) && !arp2.has(ip);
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
    return { ok: true, results: risposte, arpTable, ...scarti };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

module.exports = { reachabilitySweep, localIpv4Networks, ipInLocalNets };

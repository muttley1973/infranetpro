'use strict';
// ============================================================
// CRAWL BFS — orchestrazione della scoperta topologica LLDP/CDP, ESTRATTA dalla
// route SSE (server/routes/discovery.js) per essere TESTABILE (probe/pollNeighbors
// iniettati → zero rete nei test) e per poter parallelizzare la fase deep/neighbor.
//
// PERCHE' livello-sincrono (level-synchronized BFS):
//   La scansione BASE degli host resta fuori di qui (sequenziale/anti-IDS). Qui si
//   interrogano SOLO device gia' scoperti e autenticati (SNMP) → parallelizzarli non
//   e' una firma di scansione. Il polling di rete e' I/O-bound (attesa timeout SNMP),
//   quindi un piccolo pool sovrappone le attese senza caricare la CPU — adatto anche
//   a un Raspberry (footprint socket = `pool`). Best-practice: netdisco usa un worker
//   pool per macsuck/arpnip; noi lo teniamo BASSO (default 4) perche' i test sul lab
//   mostrano il ginocchio dei rendimenti a K≈4-6 e il pavimento = device piu' lento.
//
// DETERMINISMO (identita' output pool=1 vs pool=N):
//   La parallelizzazione riguarda SOLO il lavoro I/O (probe + pollNeighbors), eseguito
//   entro una BARRIERA per livello. Tutto lo stato ordine-dipendente (dedup per sysName
//   `seenName`, primo-scopritore `discoveredBy`, ordine di `results`) e' aggiornato DOPO
//   la barriera iterando la frontiera **ordinata per IP** → il risultato non dipende da
//   quale worker finisce prima. Cosi' pool=1 e pool=N danno output IDENTICO (testato).
//   (Nel vecchio BFS sequenziale il vincitore di un dedup dipendeva dall'ordine dei
//   vicini; ora e' l'IP piu' basso: comportamento *deterministico*, entrambi validi.)
// ============================================================

// La definizione di «ottetto» non si riscrive qui: arriva da lib/cidr.js, che e' puro e
// senza dipendenze (stessa convenzione di lib/ipam-audit.js).
const { _parseIpv4Int } = require('../lib/cidr.js');
const { scanTarget } = require('./scan-target');   // la lettura che poi va sul filo: stessa per controllo e per invio

// ⭐ Un ottetto e' SOLO cifre decimali. Qui c'era una copia con `parseInt`, che si ferma
// al primo carattere non cifra: '12abc.1.1.1' valeva 12.1.1.1 e si ordinava IN MEZZO
// agli indirizzi veri. Non e' una vetrina: il remoteIP di un vicino LLDP/CDP lo scrive
// l'agente dall'altra parte (SECURITY.md: la rete documentata e' input NON fidato), e
// l'ordine della frontiera decide il dedup e il `discoveredBy`. Sentinella -1 come prima.
function _ipNum(ip) {
  const n = _parseIpv4Int(ip);
  return n == null ? -1 : n;
}
// Ordina per valore numerico dell'IP (stabile, deterministico); IP non-IPv4 in coda.
// ⚠️ «In coda» questo commento lo diceva da sempre e il codice NON lo faceva: `na - nb`
// con na = -1 mandava in TESTA cio' che non si legge, cioe' esattamente dove si pesca il
// vincitore del dedup («l'IP piu' basso»). Stringere il parser DA SOLO avrebbe peggiorato
// il caso, perche' in testa ci sarebbe finito anche '12abc.1.1.1': le due meta' non si
// possono separare, ed e' la ragione per cui stanno nello stesso commit.
function cmpIp(a, b) {
  const na = _ipNum(a), nb = _ipNum(b);
  if (na !== nb) {
    if (na < 0 || nb < 0) return na < 0 ? 1 : -1;
    return na - nb;
  }
  return String(a).localeCompare(String(b));
}

// Esegue `fn` su `items` con al massimo `k` in volo. Preserva l'ordine di output.
async function runPool(items, k, fn) {
  const out = new Array(items.length);
  let i = 0;
  const conc = Math.max(1, Math.min(k | 0 || 1, items.length || 1));
  async function worker() { while (i < items.length) { const idx = i++; out[idx] = await fn(items[idx], idx); } }
  await Promise.all(Array.from({ length: conc }, worker));
  return out;
}

// Si accoda un vicino solo se è instradabile E INTERNO.
//
// ⚠️ I vicini NON sono un dato nostro: li DICHIARA via LLDP/CDP l'apparato che
// stiamo interrogando. Il crawl manda a ogni nuovo bersaglio la STESSA `cfg` —
// cioè la community SNMPv2c o l'handshake v3 dell'admin. Seguendo un IP qualsiasi,
// un solo switch compromesso (o un apparato rogue attaccato alla rete, che chiunque
// può mettere) faceva spedire quelle credenziali a un indirizzo scelto da lui:
// esfiltrazione pilotata da dati non fidati (smoke 07/09).
// Il default è quindi lo spazio privato. Chi documenta una rete su indirizzi
// PUBBLICI non resta fuori: lo dichiara (`allowPublic`), e allora sa che cosa sta
// autorizzando; e un ambito dichiarato a mano (`allow`, la subnet scansionata)
// vale comunque, perché lì la scelta l'ha fatta una persona, non un apparato.
function _skipNeighborIp(nip, opts) {
  // ⚠️ La lettura e' quella UNICA (server/scan-target.js), la stessa che poi decide cosa
  // si manda sul filo. Qui c'era una copia con `Number()` sui pezzi: `Number('0x0a')` vale 10,
  // quindi `0x0a.0.0.1` passava per interno. Un indirizzo che non si legge non si segue, e
  // MULTICAST, BROADCAST e «questa rete» non si seguono MAI — neppure con `allowPublic` o
  // dentro un ambito dichiarato: non sono indirizzi pubblici, sono gruppi, e la community
  // spedita a un gruppo arriva a tutto il segmento.
  const t = scanTarget(nip);
  if (!t.ok) return true;
  if (t.scope === 'loopback' || t.scope === 'linkLocal') return true;
  const o = opts || {};
  if (o.allowPublic) return false;
  if (o.allow && typeof o.allow.has === 'function' && o.allow.has(t.ip)) return false;
  // Interno = RFC1918 + CGNAT (RFC 6598, che alcune reti d'operatore usano davvero dentro).
  return !(t.scope === 'private' || t.scope === 'cgnat');
}

// crawlNetwork — BFS livello-sincrono. Dipendenze iniettate (nessuna rete qui dentro):
//   probe(ip)         -> { reachable, hostname, descr, objectId, sysServices, error? }
//   pollNeighbors(ip) -> { neighbors:[{remoteIP,protocol,localPort,remoteDevice}], arpTable, fdbTable }
//   decorate(row,via) -> device (mapping riga di scoperta; iniettato per non legare la lib alla route)
//   emit(evt)         -> void (eventi SSE; opzionale)
//   isAborted()       -> bool (interruzione client; opzionale)
// Ritorna { results, arpTables, fdbTables, visited }.
async function crawlNetwork(opts) {
  const {
    seeds = [], maxDepth = 5, maxDevices = 100, pool = 4, collectArp = false,
    probe, pollNeighbors, decorate,
    // Politica dei vicini (vedi _skipNeighborIp): { allowPublic?, allow?:Set }.
    // Assente = solo spazio interno, che è il default sicuro.
    neighborPolicy = null,
    emit: rawEmit = () => {}, isAborted = () => false,
  } = opts || {};
  if (typeof probe !== 'function' || typeof pollNeighbors !== 'function' || typeof decorate !== 'function') {
    throw new Error('crawlNetwork: probe, pollNeighbors e decorate sono obbligatori');
  }
  // emit e' "opzionale" e best-effort: un handler che lancia (es. SSE res.write DOPO
  // che il client ha chiuso) NON deve rigettare il worker -> abortire tutto il crawl e
  // perdere i risultati parziali. Lo isoliamo qui una volta sola.
  const emit = (e) => { try { rawEmit(e); } catch (_) { /* best-effort */ } };

  const visited = new Set();
  const seenName = new Set();
  const discoveredBy = new Map();
  const results = [];
  const arpTables = [];
  const ndTables = [];
  const fdbTables = [];

  emit({ type: 'start', seeds });

  // Frontiera iniziale: i semi a profondita' 0 (dedup per IP, ordine deterministico).
  const seedSeen = new Set();
  let frontier = [];
  for (const ip of seeds) { const s = String(ip || '').trim(); if (s && !seedSeen.has(s)) { seedSeen.add(s); frontier.push({ ip: s, depth: 0 }); } }

  while (frontier.length && results.length < maxDevices && !isAborted()) {
    // Livello corrente: scarta i gia' visitati, DEDUP per IP (due genitori dello
    // STESSO livello possono accodare lo stesso vicino prima che venga marcato
    // visitato -> senza dedup verrebbe sondato due volte e, se sysName vuoto,
    // finirebbe due volte in results), ordina per IP (determinismo), e MARCA
    // visitato PRIMA di processare (evita ri-accodamenti cross-livello).
    const seenIp = new Set();
    const level = frontier.filter(f => {
      if (visited.has(f.ip) || seenIp.has(f.ip)) return false;
      seenIp.add(f.ip); return true;
    }).sort((a, b) => cmpIp(a.ip, b.ip));
    for (const f of level) visited.add(f.ip);
    frontier = [];
    if (!level.length) break;

    // --- Lavoro I/O in PARALLELO (pool bounded), entro barriera di livello ---
    const processed = await runPool(level, pool, async (f) => {
      if (isAborted()) return { f, aborted: true };
      if (f.depth > maxDepth) return { f, skip: 'maxDepth' };
      emit({ type: 'probing', ip: f.ip, depth: f.depth, found: results.length });
      let pr;
      try { pr = await probe(f.ip); } catch (e) { pr = { reachable: false, error: e && e.message }; }
      // Un agente che parla SOLO SNMPv3 (con `driver:'auto'` la sonda torna reachable + needsCredentials) NON ha risposto alla nostra chiave:
      // non e' un apparato misurato, e' un vicino annunciato che aspetta le credenziali v3 (smoke 2.20.0, RETE-1).
      if (!pr || !pr.reachable || pr.needsCredentials) return { f, miss: (pr && pr.error) || (pr && pr.needsCredentials ? 'snmpv3-needs-credentials' : 'no response'), needsCredentials: !!(pr && pr.needsCredentials) };
      let nb;
      try { nb = await pollNeighbors(f.ip); } catch (e) { nb = { error: (e && e.message) || 'poll error' }; }
      return { f, probe: pr, nb };
    });

    // --- Elaborazione DETERMINISTICA post-barriera, in ordine di livello (IP crescente) ---
    for (const p of processed) {
      if (!p || p.aborted || isAborted()) continue;
      if (results.length >= maxDevices) break;
      const f = p.f;
      if (p.skip) { emit({ type: 'skip', ip: f.ip, reason: p.skip }); continue; }
      if (p.miss) {
        // ⚠️ Un vicino che LLDP/CDP ha DICHIARATO e che non risponde alla nostra
        // chiave non è un non-evento: è l'apparato più certamente gestito che
        // esista — l'ha annunciato uno switch, vedendolo su una sua porta — e
        // fino a ieri usciva di qui senza lasciare traccia. Chi guardava la
        // tabella non leggeva un verdetto sbagliato: non leggeva NIENTE, che è
        // peggio, perché un'assenza si scambia per «non c'è».
        // L'evento porta CHI l'ha annunciato, da che porta e con che nome: senza
        // quelli il client può solo dire «un IP», e un IP non è una notizia.
        const missMeta = discoveredBy.get(f.ip) || {};
        emit({
          type: 'miss', ip: f.ip, error: p.miss,
          protocol: missMeta.protocol || '', from: missMeta.from || '',
          port: missMeta.port || '', name: missMeta.name || '',
          ...(p.needsCredentials ? { needsCredentials: true } : {}),
        });
        continue;
      }

      const pr = p.probe;
      const sysN = (pr.hostname || '').trim();
      if (sysN && seenName.has(sysN)) { emit({ type: 'dup', ip: f.ip, name: sysN }); continue; }
      if (sysN) seenName.add(sysN);

      const meta = discoveredBy.get(f.ip) || {};
      const via = { viaProtocol: meta.protocol || '', viaFrom: meta.from || '', viaPort: meta.port || '' };
      const device = decorate({
        ip: f.ip, hostname: pr.hostname, descr: pr.descr, objectId: pr.objectId, depth: f.depth,
        sysServices: parseInt(pr.sysServices || 0, 10) || 0, ipForwarding: pr.ipForwarding || 0, bridgePorts: pr.bridgePorts || 0, functions: pr.functions,
        snmpReachable: true, alive: true, status: 'On', ...via,
      }, via);
      results.push(device);
      emit({ type: 'found', device, total: results.length });

      // Vicini → prossima frontiera. Ordine deterministico (per IP), dedup locale.
      const nb = p.nb;
      if (nb && !nb.error) {
        if (collectArp && nb.arpTable && typeof nb.arpTable === 'object') arpTables.push({ table: nb.arpTable, fromIp: f.ip });
        if (collectArp && nb.ndTable && typeof nb.ndTable === 'object') ndTables.push({ table: nb.ndTable, fromIp: f.ip });
        if (nb.fdbTable && typeof nb.fdbTable === 'object' && Object.keys(nb.fdbTable).length) {
          fdbTables.push({ switchIp: f.ip, switchName: sysN, fdbTable: nb.fdbTable });
        }
        const seenLocal = new Set();
        const neigh = (nb.neighbors || []).slice().sort((a, b) => cmpIp(a && a.remoteIP, b && b.remoteIP));
        for (const n of neigh) {
          // Si accoda, si interroga e si ricorda la forma CANONICA: `010.0.0.2` e `10.0.0.2` sono
          // UN apparato, e quel che parte sul filo e' quel che si e' controllato.
          const grezzo = (n.remoteIP || '').trim();
          const lettura = scanTarget(grezzo);
          const nip = lettura.ok ? lettura.ip : grezzo;
          if (!nip || seenLocal.has(nip) || visited.has(nip)) continue;
          seenLocal.add(nip);
          if (_skipNeighborIp(nip, neighborPolicy)) continue;
          frontier.push({ ip: nip, depth: f.depth + 1 });
          if (!discoveredBy.has(nip)) {
            discoveredBy.set(nip, { protocol: n.protocol || '', from: f.ip, port: n.localPort || '', name: n.remoteDevice || '' });
          }
          emit({ type: 'queued', from: f.ip, neighbor: nip, port: n.localPort, name: n.remoteDevice, protocol: n.protocol });
        }
      } else if (nb && nb.error) {
        emit({ type: 'warn', ip: f.ip, message: nb.error });
      }
    }
  }

  return { results, arpTables, ndTables, fdbTables, visited };
}

// ── probeArpCandidates(list, opts) → { rows, answered, dup } ─────────────────
//  I candidati ARP sono host che l'ARP di un apparato SNMP dichiara ESISTENTI ma
//  che nessun protocollo di vicinato ha annunciato. Prima di descriverli si
//  INTERROGANO, con le stesse credenziali del crawl: fino al 23/08 uscivano tutti
//  «osservati, bassa confidenza» anche quando rispondevano SNMP, e bastava una
//  sweep sulla stessa subnet per ritrovarli tutti gestiti. Succede ogni volta che
//  un apparato non parla il protocollo di vicinato del collector (al banco:
//  l'Arista fa solo LLDP, il Cisco solo CDP → tre apparati d'infrastruttura
//  descritti come PC).
//  Chi non risponde resta esattamente quello che era: un host VISTO, non confermato.
//  Dipendenze iniettate come in crawlNetwork (probe/decorate/emit) — qui non si sa
//  nulla di SNMP né di HTTP.
async function probeArpCandidates(list, opts) {
  const o = opts || {};
  const probe = o.probe, decorate = o.decorate;
  if (typeof probe !== 'function' || typeof decorate !== 'function') {
    throw new Error('probeArpCandidates: probe e decorate sono obbligatori');
  }
  const emit = typeof o.emit === 'function' ? o.emit : () => {};
  const isAborted = typeof o.isAborted === 'function' ? o.isAborted : () => false;
  // I nomi gia' visti dal crawl: un candidato che risponde col nome di un apparato
  // gia' trovato e' un SUO secondo indirizzo, non un device in piu' (stessa regola
  // di dedup del BFS — un apparato L3 risponde su tutte le sue SVI).
  const seenNames = new Set(o.knownNames || []);
  const items = Array.isArray(list) ? list : [];

  const probes = await runPool(items, o.pool, async (c) => {
    if (isAborted()) return null;
    try { return await probe(c.ip); }
    catch (e) { return { reachable: false, error: e && e.message }; }
  });

  const rows = [];
  let answered = 0, dup = 0;
  for (let i = 0; i < items.length; i++) {
    if (isAborted()) break;
    const c = items[i];
    const pr = probes[i];
    const via = { viaProtocol: 'ARP', viaFrom: c.viaFrom };
    if (pr && pr.reachable) {
      const sysN = String(pr.hostname || '').trim();
      if (sysN && seenNames.has(sysN)) { dup++; emit({ type: 'dup', ip: c.ip, name: sysN }); continue; }
      if (sysN) seenNames.add(sysN);
      answered++;
      const device = decorate({
        ip: c.ip, mac: c.mac, hostname: pr.hostname, descr: pr.descr, objectId: pr.objectId,
        sysServices: parseInt(pr.sysServices || 0, 10) || 0, ipForwarding: pr.ipForwarding || 0, bridgePorts: pr.bridgePorts || 0, functions: pr.functions,
        snmpReachable: true, alive: true, status: 'On', ...via,
      }, via);
      rows.push(device);
      emit({ type: 'found', device, arp: true });
      continue;
    }
    const device = decorate({ ip: c.ip, mac: c.mac, snmpReachable: false, alive: false, ...via }, via);
    rows.push(device);
    emit({ type: 'arp', device, from: c.viaFrom });
  }
  return { rows, answered, dup };
}

module.exports = { crawlNetwork, probeArpCandidates, cmpIp, runPool, _ipNum, _skipNeighborIp };

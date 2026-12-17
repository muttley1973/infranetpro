// Primitive PURE del motore di correlazione topologia.
// Condivise browser + test/server (UMD-lite).
// Dipende da lib/netnames.js per la normalizzazione nomi interfaccia e MAC.
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = factory(require('./netnames'), require('./ipv6'), require('./port-id.js'), require('./cidr.js'));
  } else {
    Object.assign(root, factory(root, root, root, root)); // browser: già su window
  }
})(typeof self !== 'undefined' ? self : this, function (nn, v6, pidApi, cidr) {
  'use strict';
  pidApi = pidApi || (typeof globalThis !== 'undefined' ? globalThis : null);

  const _normIfName    = nn._normIfName;
  const _ifNameMeta    = nn._ifNameMeta;
  const _normMacKey    = nn._normMacKey;
  const _canonLagToken = nn._canonLagToken;

  // Forma canonica di un IPv6 (RFC 5952), null se non e' un IPv6. Delega a lib/ipv6.js:
  // l'identita' di un indirizzo v6 ha UNA definizione. Il confronto per stringa RAW
  // faceva mancare l'aggancio quando la grafia del documento ("2001:DB8::1") differiva
  // da quella della misura ND/SNMP (canonica) — un router v6 restava scollegato.
  const _canon6 = (a) => {
    const f = v6 && v6.canonicalizeIpv6;
    return (typeof f === 'function' ? f(String(a == null ? '' : a).trim()) : null) || null;
  };

  // ============================================================
  // Strutture di supporto (già presenti)
  // ============================================================

  // Firma canonica ordine-indipendente di una coppia (porta|nodo|ref).
  function pairSig(a, b) {
    return [String(a || ''), String(b || '')].sort().join('||');
  }

  // Protocolli "dichiarati" (lo switch annuncia il vicino) vs "inferiti"
  // (l'app deduce il vicino da FDB/ARP). Una label fusa tipo 'LLDP+MAC'
  // appartiene alla famiglia trusted del suo protocollo base.
  function _isTrustedProto(p) {
    return /^(LLDP|CDP)/i.test(String(p || ''));
  }
  function _trustedBase(p) {
    const m = String(p || '').toUpperCase().match(/^(LLDP|CDP)/);
    return m ? m[1] : '';
  }

  // Accumulatore candidati-link deduplicati: a parità di coppia tiene la
  // confidenza più alta e TRACCIA tutte le sorgenti di evidenza.
  //
  // GAP 1 — fusione multi-sorgente: se la stessa coppia porta-porta arriva
  // sia da un protocollo di vicinato (LLDP/CDP) sia da un'evidenza
  // indipendente FDB/ARP (MAC, ARP-MAC), le due sorgenti si corroborano:
  // confidence +0.02 (cap 0.99) e protocol 'LLDP+MAC' / 'CDP+MAC'.
  // Il boost viene applicato in values() (idempotente: aggiungere la stessa
  // evidenza N volte non cumula).
  /** @typedef {ReturnType<typeof createCandidateSet>} CandidateSet */
  function createCandidateSet() {
    const candidates = {};
    return {
      add(src, dst, confidence, protocol) {
        if (!src || !dst || src === dst) return;
        const key = pairSig(src, dst);
        const proto = protocol || 'AUTO';
        const ex = candidates[key];
        if (!ex) {
          candidates[key] = { src, dst, confidence, protocol: proto, sources: new Set([proto]) };
          return;
        }
        ex.sources.add(proto);
        if (confidence > ex.confidence) {
          ex.src = src; ex.dst = dst;
          ex.confidence = confidence;
          ex.protocol = proto;
        }
      },
      values() {
        return Object.values(candidates).map(c => {
          const srcs = Array.from(c.sources);
          const trusted = srcs.find(_isTrustedProto);
          const hasInferred = srcs.some(p => !_isTrustedProto(p));
          if (trusted && hasInferred) {
            return {
              src: c.src, dst: c.dst,
              confidence: Math.min(0.99, c.confidence + 0.02),
              protocol: `${_trustedBase(trusted)}+MAC`,
              sources: srcs,
              corroborated: true,
            };
          }
          return { src: c.src, dst: c.dst, confidence: c.confidence, protocol: c.protocol, sources: srcs };
        });
      },
      size()   { return Object.keys(candidates).length; },
    };
  }

  // ============================================================
  // matchNodeByIdent — lookup nodo per hostname/IP (pure)
  // ============================================================

  /**
   * Trova un nodo del progetto che corrisponde a hostname e/o IP.
   * Priorità: exact hostname > exact name > short-name (no dominio) > IP.
   *
   * @param {string} hostname
   * @param {string} ip
   * @param {Array}  nodes   - array dei nodi del progetto (state.nodes)
   * @returns {Object|null}
   */
  function matchNodeByIdent(hostname, ip, nodes) {
    if (!hostname && !ip) return null;
    const h   = String(hostname || '').toLowerCase().trim();
    const sH  = h.split('.')[0];
    const ip4 = String(ip || '').trim();
    const ipC6 = _canon6(ip4);           // non-null solo se `ip` e' un IPv6 (mgmt v6 del vicino)
    let byShortName = null, shortAmbiguous = false, byIp = null;
    for (const x of (nodes || [])) {
      const nh = String(x.hostname || '').toLowerCase();
      const nn_ = String(x.name || '').toLowerCase();
      if (h && nh === h) return x;                                    // P1
      if (h && nn_ === h) return x;                                   // P2
      if (sH && (nh.split('.')[0] === sH || nn_.split('.')[0] === sH)) {
        if (!byShortName) byShortName = x;                            // P3
        else if (x !== byShortName) shortAmbiguous = true;            // ≥2 nodi stesso short-name
      }
      if (ip4 && !byIp &&
          (x.ip === ip4 || (x.integration?.host || '') === ip4 ||
           (ipC6 && x.ip6 && _canon6(x.ip6) === ipC6)))               // P4: anche l'IPv6 di gestione, per identita'
        byIp = x;
    }
    // Short-name ambiguo (es. vicino "gw" con gw.siteA E gw.siteB documentati):
    // meglio NESSUN aggancio che il primo dell'array a confidenza LLDP 0.97 —
    // coerente con findPortByIfName, che sui tie restituisce null.
    return (shortAmbiguous ? null : byShortName) || byIp || null;
  }

  // ============================================================
  // buildPortIndex — indice porte da state.ports (pure)
  // ============================================================

  /**
   * Costruisce un indice porte interrogabile da state.ports.
   *
   * @param {Object} ports      - state.ports  { [portId]: { ifName, alias, lagId, lagGroup, ... } }
   * @param {Object} lagGroups  - state.lagGroups (opzionale) { [groupId]: label }
   * @returns {{ ports: Object, lagGroups: Object }}
   *   ports: { [nodeId]: Array<{ portId, ifName, alias, lagId, lagGroup }> }
   */
  function buildPortIndex(ports, lagGroups, knownNodeIds) {
    const idx = {};
    // PERF: Set costruito UNA volta (non per porta) → nodeIdOfPort ha lookup O(1).
    const idSet = knownNodeIds instanceof Set ? knownNodeIds
      : (Array.isArray(knownNodeIds) ? new Set(knownNodeIds) : null);
    for (const [pid, pi] of Object.entries(ports || {})) {
      const nodeId = pidApi && typeof pidApi.nodeIdOfPort === 'function'
        ? pidApi.nodeIdOfPort(pid, idSet)
        : (() => { const cut = pid.lastIndexOf('-'); return cut > 0 ? pid.slice(0, cut) : null; })();
      if (!nodeId) continue;
      (idx[nodeId] = idx[nodeId] || []).push({
        portId:   pid,
        ifName:   String(pi.ifName   || ''),
        alias:    String(pi.alias    || ''),
        lagId:    parseInt(pi.lagId  || 0, 10),
        lagGroup: String(pi.lagGroup || ''),
      });
    }
    return { ports: idx, lagGroups: lagGroups || {} };
  }

  // ============================================================
  // buildMacIndex — indice MAC→nodeId (pure)
  // ============================================================

  /**
   * Costruisce una mappa MAC normalizzato → nodeId
   * da: MAC dei nodi del progetto + MAC delle porte SNMP.
   *
   * @param {Array}  nodes  - state.nodes
   * @param {Object} ports  - state.ports
   * @returns {Object} { [normMac]: nodeId }
   */
  function buildMacIndex(nodes, ports) {
    const idx = {};
    const knownNodeIds = new Set((nodes || []).map(n => n && n.id).filter(Boolean));
    for (const n of (nodes || [])) {
      const mac = _normMacKey(n.mac);
      if (mac) idx[mac] = n.id;
    }
    for (const [pid, pi] of Object.entries(ports || {})) {
      const mac = _normMacKey(pi.mac);
      if (!mac || idx[mac]) continue;
      const nodeId = pidApi && typeof pidApi.nodeIdOfPort === 'function'
        ? pidApi.nodeIdOfPort(pid, knownNodeIds)
        : (() => { const cut = pid.lastIndexOf('-'); return cut > 0 ? pid.slice(0, cut) : ''; })();
      if (nodeId && nodeId !== pid) idx[mac] = nodeId;
    }
    return idx;
  }

  /**
   * Tutti i MAC noti di un nodo: il MAC chassis (node.mac / macAddress /
   * integration.mac) PIU' i MAC delle sue interfacce (ports[`${id}-N`].mac,
   * tipicamente popolati dal polling SNMP via ifPhysAddress). Serve a decidere
   * identita'/conflitti senza dipendere dal solo `node.mac` (spesso vuoto sui
   * device pollati). `normalize` iniettato per restare agnostici dal formato.
   *
   * @param {Object} node
   * @param {Object} ports     - state.ports
   * @param {Function} [normalize] - normalizzatore MAC (default: lowercase trim)
   * @returns {string[]} MAC normalizzati, non vuoti, deduplicati
   */
  function collectNodeMacs(node, ports, normalize) {
    const norm = typeof normalize === 'function' ? normalize : (x => String(x || '').trim().toLowerCase());
    if (!node) return [];
    const out = new Set();
    for (const v of [node.mac, node.macAddress, node.integration && node.integration.mac]) {
      const m = norm(v || ''); if (m) out.add(m);
    }
    const id = String(node.id || '');
    if (id && ports) {
      const pfx = id + '-';
      for (const pid of Object.keys(ports)) {
        if (pid.indexOf(pfx) !== 0) continue;
        const m = norm((ports[pid] && ports[pid].mac) || ''); if (m) out.add(m);
      }
    }
    return [...out];
  }

  /**
   * Costruisce una mappa MAC normalizzato -> { nodeId, portId }
   * usando i MAC delle porte note nel progetto.
   *
   * @param {Object} ports - state.ports
   * @returns {Object} { [normMac]: { nodeId, portId } }
   */
  function buildPortMacIndex(ports, knownNodeIds) {
    const idx = {};
    const idSet = knownNodeIds instanceof Set ? knownNodeIds
      : (Array.isArray(knownNodeIds) ? new Set(knownNodeIds) : null);
    for (const [pid, pi] of Object.entries(ports || {})) {
      const mac = _normMacKey(pi.mac);
      if (!mac || mac === '00:00:00:00:00:00' || idx[mac]) continue;
      const nodeId = pidApi && typeof pidApi.nodeIdOfPort === 'function'
        ? pidApi.nodeIdOfPort(pid, idSet)
        : (() => { const cut = pid.lastIndexOf('-'); return cut > 0 ? pid.slice(0, cut) : ''; })();
      if (!nodeId || nodeId === pid) continue;
      idx[mac] = { nodeId, portId: pid };
    }
    return idx;
  }

  function buildIpIndex(nodes) {
    const idx = {};
    for (const n of (nodes || [])) {
      const ip1 = String(n.ip || '').trim();
      const ip2 = String(n.integration?.host || '').trim();
      const ip6 = String(n.ip6 || '').trim();
      if (ip1 && !idx[ip1]) idx[ip1] = n;
      if (ip2 && !idx[ip2]) idx[ip2] = n;
      if (ip6) {
        // Indicizza SIA la grafia documentata SIA la forma canonica: la misura ND arriva
        // canonica, il documento può essere espanso/maiuscolo — così l'aggancio v6 non
        // dipende da come è stato scritto l'indirizzo (identità, non stringa).
        if (!idx[ip6]) idx[ip6] = n;
        const c6 = _canon6(ip6);
        if (c6 && !idx[c6]) idx[c6] = n;
      }
    }
    return idx;
  }

  function isLeafEndpointNode(node) {
    if (!node) return false;
    if (node.isLeafEndpoint === true) return true;
    const ports = Number(node.ports || 0);
    if (ports !== 1) return false;
    if (node.isActive === true) return false;
    if (node.isPassive === true && node.type !== 'ups' && node.type !== 'pdu' && node.type !== 'ats') return false;
    return true;
  }

  // Tipi che INOLTRANO traffico per altri device → candidabili come target di un
  // uplink (la uplink-resolution). Vendor-neutral: conta il TIPO, non il numero di
  // porte. Un NAS/server/PC/stampante — anche multi-porta (NIC teaming) — è un HOST
  // terminale, NON un apparato di rete: non deve creare falsa ambiguità né essere
  // scambiato per il device diretto di un uplink. `isLeafEndpointNode` (proxy sul
  // conteggio porte) sbagliava proprio qui: un NAS a 2 porte risultava "non-foglia".
  const FORWARDING_INFRA_TYPES = new Set([
    'switch', 'l3switch', 'coreswitch', 'router', 'firewall', 'gateway',
    'sdwan', 'vpncon', 'wlanctrl', 'ap', 'accesspoint', 'bridge', 'mediaconv', 'hypervisor',
  ]);
  function isForwardingInfraNode(node) {
    return !!node && FORWARDING_INFRA_TYPES.has(String((node && node.type) || '').toLowerCase());
  }

  // ============================================================
  // findPortByIfName — risoluzione porta per nome interfaccia (pure)
  // ============================================================

  /**
   * Trova l'ID porta di un nodo del progetto che corrisponde a ifName.
   * Algoritmo multi-livello: raw > compact > normalized > numOnly.
   * Versione pura di _findPortByIfName in app.js.
   *
   * @param {string} nodeId
   * @param {string} ifName    - nome interfaccia del vicino (es. "Gi0/1", "lag1")
   * @param {Object} portIndex - risultato di buildPortIndex()
   * @returns {string|null}    portId oppure null
   */
  function findPortByIfName(nodeId, ifName, portIndex, opts) {
    if (!ifName || !nodeId) return null;
    const q = _ifNameMeta(ifName);
    if (q.isMac) return null;
    // strongOnly: niente ripiego «solo il numero» (livello 3). Serve a chi cerca con un testo LIBERO — la descrizione di una porta —, dove un
    // numero qualunque nella frase non e' il numero della porta.
    const strongOnly = !!(opts && opts.strongOnly);

    const entries = (portIndex.ports || portIndex)[nodeId] || [];
    const cand = [];

    for (const e of entries) {
      const mi = _ifNameMeta(e.ifName);
      const ma = _ifNameMeta(e.alias);
      let score = 0;
      // Livello 1 — exact / compact
      if (mi.raw    && mi.raw    === q.raw)    score = Math.max(score, 120);
      if (ma.raw    && ma.raw    === q.raw)    score = Math.max(score, 110);
      if (mi.compact && mi.compact === q.compact) score = Math.max(score, 108);
      if (ma.compact && ma.compact === q.compact) score = Math.max(score, 98);
      // Livello 2 — normalized vendor-neutral
      if (q.norm && mi.norm === q.norm) score = Math.max(score, q.lagToken ? 96 : 88);
      if (q.norm && ma.norm === q.norm) score = Math.max(score, q.lagToken ? 92 : 78);
      // Livello 3 — numeric-only (fallback debole). SALTATO per le query LAG:
      // un'interfaccia AGGREGATA (LAG1/Po1/ae1/Eth-Trunk1…) NON deve mai matchare
      // una porta FISICA solo perché condividono il numero (es. "LAG1" → porta
      // fisica 1, bug uplink reale). Un aggregato risolve solo a una porta che È
      // essa stessa quel LAG (Liv. 1/2) o via lagId/lagGroup (fallback sotto).
      // Vendor-neutral: q.lagToken è il token canonico di _ifNameMeta.
      if (q.numOnly && !q.lagToken && !strongOnly) {
        if (mi.numOnly === q.numOnly) score = Math.max(score, 40);
        if (ma.numOnly === q.numOnly) score = Math.max(score, 30);
      }
      if (score > 0) cand.push({ portId: e.portId, score });
    }

    // Fallback LAG: vicino annuncia aggregatore (po1/lag1/ae1…) ma nel progetto
    // esistono solo le porte membro → trova la prima porta col lagId corrispondente.
    if (!cand.length && q.lagToken) {
      const lgs = portIndex.lagGroups || {};
      const lagMatches = [];
      for (const e of entries) {
        const autoToken  = e.lagId > 0 ? _canonLagToken(e.lagId) : '';
        const labelToken = (e.lagGroup && lgs[e.lagGroup]) ? _normIfName(lgs[e.lagGroup]) : '';
        if ((autoToken && autoToken === q.lagToken) ||
            (labelToken && labelToken === q.lagToken)) {
          const portNum = parseInt(e.portId.split('-').slice(1).join('-'), 10) || 9999;
          lagMatches.push({ portId: e.portId, portNum });
        }
      }
      lagMatches.sort((a, b) => a.portNum - b.portNum);
      if (lagMatches.length) return lagMatches[0].portId;
    }

    if (!cand.length) return null;
    cand.sort((a, b) => b.score - a.score);
    const best = cand[0];
    const ties = cand.filter(c => c.score === best.score);
    if (best.score <= 40 && ties.length !== 1) return null; // fallback debole non univoco
    if (best.score > 40 && ties.length > 1)   return null; // match forte ambiguo
    return best.portId;
  }

  // ============================================================
  // Un vicino LLDP/CDP «visto» attraverso un segmento — non su un cavo (pure)
  // ============================================================
  // LLDP è un protocollo di link locale: un ponte conforme NON ne inoltra i pacchetti, quindi chi lo
  // sente sa che il vicino sta all'altro capo del cavo. Ma uno switch economico non gestito (o un hub)
  // quei pacchetti li INOLTRA: lo switch a monte sente allora l'annuncio di un PC che sta due salti
  // più in là, e lo scrive come «vicino sulla porta 9». Il motore lo disegnava come cavo diretto, con
  // la fiducia piena che spetta a un protocollo che dichiara il vicino (0.97, «LLDP+MAC» 0.99).
  // Le due prove che il vicino NON è alla fine del cavo, entrambe lette sulla tabella MAC della
  // stessa porta (niente di dedotto, niente vendor):
  //   · 'shared-segment' — la porta impara più di 4 MAC fisici: stessa soglia con cui il motore già
  //     rifiuta di cablare un endpoint su quella porta (buildFdbCandidates), e per la stessa ragione;
  //   · 'bridge-behind'  — sulla porta si impara il MAC di un apparato di rete DOCUMENTATO diverso dal
  //     vicino: quello è l'altro capo del cavo (un cavo ha due capi), il vicino sta dietro di lui.
  // Un apparato di rete (switch, router, AP…) annunciato su una porta affollata è invece il normale
  // uplink: i MAC che ha dietro non lo smentiscono, e non si tocca.

  /**
   * Cosa dice la tabella MAC di uno switch su ciascuna delle sue porte.
   * @param {string} srcNodeId
   * @param {Object} fdbTable   - { mac -> ifName }
   * @param {Array}  nodes
   * @param {Object} portIndex  - buildPortIndex(...)
   * @param {{isVirtualMac?: function}} [opts]  i MAC virtuali (VM, Docker) non contano come apparati fisici
   * @returns {{physical: Object<string,number>, infra: Object<string,Set<string>>}}  per ID PORTA
   */
  function buildSegmentEvidence(srcNodeId, fdbTable, nodes, portIndex, opts) {
    const isVirtualMac = (opts && typeof opts.isVirtualMac === 'function') ? opts.isVirtualMac : null;
    /** @type {Object<string,number>} */
    const physical = {};
    /** @type {Object<string,Set<string>>} */
    const infra = {};
    const byMac = {};
    for (const n of (nodes || [])) {
      const m = _normMacKey(n && n.mac);
      if (m && !byMac[m]) byMac[m] = n;
    }
    for (const [macRaw, ifName] of Object.entries(fdbTable || {})) {
      const lp = findPortByIfName(srcNodeId, ifName, portIndex);
      if (!lp) continue;
      let virt = false;
      if (isVirtualMac) { try { virt = !!isVirtualMac(macRaw); } catch (_) { virt = false; } }
      if (!virt) physical[lp] = (physical[lp] || 0) + 1;
      const n = byMac[_normMacKey(macRaw)];
      if (n && n.id !== srcNodeId && isForwardingInfraNode(n)) (infra[lp] = infra[lp] || new Set()).add(n.id);
    }
    return { physical, infra };
  }

  /**
   * Il vicino `remNode` annunciato sulla porta locale `lp` e' dietro un segmento?
   * @returns {''|'shared-segment'|'bridge-behind'}  '' = nessuna prova contraria: e' il cavo
   */
  function neighborBehindSegment(remNode, lp, evidence) {
    if (!remNode || !lp || !evidence) return '';
    if (isForwardingInfraNode(remNode)) return '';
    if ((evidence.physical[lp] || 0) > 4) return 'shared-segment';
    const behind = evidence.infra[lp];
    if (behind) for (const id of behind) if (id !== remNode.id) return 'bridge-behind';
    return '';
  }

  // ============================================================
  // buildNeighborCandidates — correlazione LLDP/CDP (pure)
  // ============================================================

  /**
   * Dato il payload neighbors di /api/topology per un nodo sorgente,
   * produce candidati-link porta-porta da vicini LLDP/CDP.
   * Pura: niente DOM, niente state globale. Testabile in Node.
   *
   * @param {string} srcNodeId   - ID del nodo sorgente nel progetto
   * @param {Array}  neighbors   - data.neighbors da /api/topology
   *   Ogni vicino: { remoteDevice, remoteIP, remoteMac, localPort, remotePort,
   *                  remotePortMac, protocol }
   * @param {Array}  nodes       - state.nodes del progetto
   * @param {Object} portIndex   - risultato di buildPortIndex(state.ports, state.lagGroups)
   * @param {Object} [macIndex]  - risultato di buildMacIndex(nodes, ports) — per fallback MAC
   * @param {Object} [portMacIndex] - buildPortMacIndex(ports): MAC → { nodeId, portId }.
   *   Serve quando il vicino identifica la porta remota col suo MAC invece che col
   *   nome (LLDP portIdSubtype = macAddress): li' la porta e' LETTA, non dedotta.
   * @param {Object} [opts]
   * @param {Array}  [opts.unresolved] - array che raccoglie i vicini che NON hanno
   *   prodotto un candidato, con il MOTIVO. Un vicino scartato in silenzio è la
   *   peggiore delle uscite: il protocollo ci ha detto che due apparati sono
   *   attaccati, e noi non disegniamo niente senza spiegare perché. I motivi non
   *   sono intercambiabili — chiedono azioni opposte:
   *     · `no-identity`          il vicino non annuncia nulla che si possa cercare
   *       (né nome, né IP, né MAC): è una LACUNA nostra o un annuncio muto, e si
   *       chiude scrivendo codice, non scansionando;
   *     · `device-unknown`       l'identità si legge benissimo, ma nel documento
   *       quell'apparato non c'è: si chiude scansionandolo o aggiungendolo;
   *     · `local-port-unresolved` l'apparato remoto è noto, ma il nome della porta
   *       LOCALE non combacia con nessuna porta del nodo sorgente. È il sintomo di
   *       una porta che non sappiamo nominare (vedi lldpLocPortNum ≠ ifIndex).
   *     · `behind-segment`        il vicino è noto e la porta pure, ma la tabella MAC di
   *       quella porta dice che l'annuncio ci è arrivato ATTRAVERSO un segmento (uno
   *       switch non gestito inoltra l'LLDP): non è l'altro capo del cavo. Porta con
   *       `localPortId`, `remoteNodeId` e `segment` ('shared-segment'|'bridge-behind').
   *       Serve `opts.fdbTable`; senza, il motore si comporta come prima.
   * @param {Object} [opts.fdbTable]   - { mac -> ifName } dello switch sorgente
   * @param {function} [opts.isVirtualMac] - i MAC virtuali non fanno segmento
   * @returns {CandidateSet}
   */
  function buildNeighborCandidates(srcNodeId, neighbors, nodes, portIndex, macIndex, portMacIndex, opts) {
    const cset = createCandidateSet();
    const mac  = macIndex || {};
    const pmac = portMacIndex || {};
    const unresolved = (opts && Array.isArray(opts.unresolved)) ? opts.unresolved : null;
    const segEvidence = (opts && opts.fdbTable && typeof opts.fdbTable === 'object')
      ? buildSegmentEvidence(srcNodeId, opts.fdbTable, nodes, portIndex, opts) : null;
    // Si riporta ciò che il vicino ha DETTO, non una nostra parafrasi: chi legge
    // deve poter risalire all'annuncio.
    const _txt = x => String(x == null ? '' : x).trim();
    const _skip = (nb, reason, remNodeId, extra) => {
      if (!unresolved) return;
      unresolved.push({
        ...(extra || {}),
        reason,
        // Quando l'apparato remoto è stato riconosciuto, il suo id viaggia col
        // motivo: due apparati che si annunciano SONO adiacenti anche se la porta
        // non si risolve, e con i due id quell'adiacenza si può disegnare.
        remoteNodeId:  _txt(remNodeId),
        protocol:      _txt(nb.protocol) || 'LLDP',
        srcNodeId:     _txt(srcNodeId),
        localPort:     _txt(nb.localPort),
        remoteDevice:  _txt(nb.remoteDevice),
        remoteIP:      _txt(nb.remoteIP),
        remoteMac:     _txt(nb.remoteMac),
        remotePortMac: _txt(nb.remotePortMac),
      });
    };
    const CONF_LLDP = 0.97;
    const CONF_CDP  = 0.90;
    const CONF_INFERRED_PORT = 0.82;     // porta remota DEDOTTA → sopra soglia auto (0.80), sotto trusted (0.90)
    const usedRemotePorts = new Set();   // evita collisioni sulla porta remota (multi-link/LAG)
    // Lo STESSO apparato annunciato piu' volte sulla STESSA porta locale, senza un nome di porta che si risolva, e' UN'adiacenza sola (un router
    // di casa annuncia due chassis — il suo e quello della rete ospiti — dalla stessa porta): la porta dedotta la prima volta vale anche dopo.
    // Senza, ogni annuncio si prendeva la «prima porta libera» successiva, e la porta locale usciva con due cavi verso lo stesso apparato.
    const inferredAdj = Object.create(null);   // "portaLocale\u0000nodoRemoto" → porta remota dedotta

    for (const nb of (neighbors || [])) {
      // 1. Trova nodo remoto per hostname/IP
      let remNode = matchNodeByIdent(nb.remoteDevice, nb.remoteIP, nodes);

      // 2. Fallback MAC: alcuni device (es. Zyxel) annunciano solo chassis-id MAC
      if (!remNode) {
        const cands = [nb.remoteMac, nb.remoteDevice].map(_normMacKey).filter(Boolean);
        for (const m of cands) {
          const nid = mac[m];
          if (nid) { remNode = nodes.find(n => n.id === nid) || null; }
          if (!remNode) remNode = nodes.find(n => _normMacKey(n.mac) === m) || null;
          if (remNode) break;
        }
      }
      // 2-bis. Anche il MAC della PORTA remota identifica l'apparato: quella porta
      //        e' sua. Vale per i vicini che annunciano la porta col MAC e il
      //        chassis con un nome che nel documento non c'e'.
      if (!remNode) {
        const pm = _normMacKey(nb.remotePortMac);
        const hit = pm ? pmac[pm] : null;
        if (hit) remNode = nodes.find(n => n.id === hit.nodeId) || null;
        // …e vale anche quando quel MAC e' il MAC dell'APPARATO nel documento (un router di casa annuncia due chassis — il suo e quello di una
        // rete ospiti — con lo STESSO MAC di porta: il secondo usciva come «apparato sconosciuto», cioe' un invito a cercare chi c'e' gia').
        if (!remNode && pm && mac[pm]) remNode = nodes.find(n => n.id === mac[pm]) || null;
      }
      if (!remNode) {
        // Due esiti diversi, e chiedono cose opposte: se il vicino non ha detto
        // NIENTE di cercabile è un buco nostro; se l'ha detto ed è il documento a
        // non conoscerlo, si scansiona. Confonderli nasconde entrambi.
        const haIdentita = !!(_txt(nb.remoteDevice) || _txt(nb.remoteIP) ||
                              _txt(nb.remoteMac) || _txt(nb.remotePortMac));
        _skip(nb, haIdentita ? 'device-unknown' : 'no-identity');
        continue;
      }

      // 3. Risolvi porta locale
      const lp = findPortByIfName(srcNodeId, nb.localPort, portIndex);

      // 3-bis. L'annuncio e' arrivato attraverso un segmento (switch non gestito che inoltra l'LLDP)?
      //        Allora il vicino non e' all'altro capo del cavo: niente cavo, e si dice perche'.
      //        ⚠️ Si ESCE prima di prenotare la porta remota (`usedRemotePorts`): un vicino scartato
      //        non deve portarsi via la porta di uno che resta.
      const behind = neighborBehindSegment(remNode, lp, segEvidence);
      if (behind) { _skip(nb, 'behind-segment', remNode.id, { localPortId: lp, segment: behind }); continue; }

      // 4. Risolvi porta remota. Il chassis-id LLDP è spesso un MAC → la porta
      //    remota non è desumibile (findPortByIfName torna null). Ma il LINK è
      //    autorevole: i due apparati SONO adiacenti. Quindi si aggancia a una
      //    porta sensata del nodo remoto — la prima non ancora usata in questo set
      //    (gestisce multi-link/LAG). Prima era limitato ai nodi a PORTA SINGOLA:
      //    un router/switch documentato con più porte non veniva MAI cablato
      //    (candidato con dst null → scartato). Vendor-neutral.
      let rp = findPortByIfName(remNode.id, nb.remotePort, portIndex);
      // Il port-id LLDP puo' essere un identificatore «locale» scelto dall'agente, che non e' un nome di porta (un Junos ci mette l'ifIndex:
      // «509»): il nome sta allora nella DESCRIZIONE della porta («ge-0/0/0.0»). Si prova solo dove l'id non ha dato una porta, e solo con un
      // abbinamento forte: la descrizione puo' essere testo libero, e un numero in una frase non e' il numero della porta.
      if (!rp && nb.remotePortDesc) rp = findPortByIfName(remNode.id, nb.remotePortDesc, portIndex, { strongOnly: true });
      let portInferred = false;   // porta remota DEDOTTA (non risolta dal protocollo)?
      // Il vicino puo' identificare la porta remota col suo MAC invece che col nome
      // (LLDP portIdSubtype = macAddress: e' cosi' che si presenta un MikroTik).
      // Quel MAC e' un'identita' esatta: se lo troviamo su una porta di QUESTO nodo
      // la porta e' letta dal protocollo, non indovinata — e resta autorevole.
      if (!rp) {
        const pm = _normMacKey(nb.remotePortMac);
        const hit = pm ? pmac[pm] : null;
        if (hit && hit.nodeId === remNode.id) rp = hit.portId;
      }
      const adjKey = (lp || '') + '\u0000' + remNode.id;
      if (!rp && lp && inferredAdj[adjKey]) {
        rp = inferredAdj[adjKey];
        portInferred = (Number(remNode.ports !== undefined ? remNode.ports : 0) || 0) !== 1;
      }
      if (!rp) {
        const remPorts = Number(remNode.ports !== undefined ? remNode.ports : 0) || 0;
        if (remPorts >= 1) {
          for (let i = 1; i <= remPorts; i++) {
            const cand = `${remNode.id}-${i}`;
            if (!usedRemotePorts.has(cand)) { rp = cand; break; }
          }
        } else {
          rp = `${remNode.id}-1`;   // n. porte sconosciuto → default alla prima
        }
        // Un device a porta SINGOLA non è ambiguo (una sola porta possibile) →
        // resta autorevole. Su un device MULTI-porta (o a conteggio ignoto) la
        // porta scelta è una NOSTRA inferenza, non un dato del protocollo.
        portInferred = (remPorts !== 1);
        if (rp && lp) inferredAdj[adjKey] = rp;
      }
      if (rp) usedRemotePorts.add(rp);

      // LLDP/CDP con porta remota ESATTA (o device a porta singola) = vicino
      // dichiarato → autorevole ('discovered'). Con porta remota DEDOTTA il link
      // è un'inferenza e va proposto "da confermare": protocollo NON-trusted +
      // confidenza sotto 0.90, così linkState() lo classifica 'ambiguous' e non
      // lo etichetta LLDP (non lo è: il protocollo NON ci ha dato la porta).
      let conf, proto;
      if (portInferred) {
        conf  = CONF_INFERRED_PORT;
        proto = 'INFERRED';
      } else {
        conf  = nb.protocol === 'LLDP' ? CONF_LLDP
              : nb.protocol === 'CDP'  ? CONF_CDP
              : 0.70;
        proto = nb.protocol || 'LLDP';
      }
      // ⚠️ `cset.add` scarta in silenzio ciò che ha una punta mancante. Qui la punta
      // che può mancare è la LOCALE: il nodo remoto a questo punto è noto e `rp` c'è
      // sempre (al peggio dedotta). Un `lp` nullo vuol dire che il nome di porta
      // arrivato dal protocollo non combacia con nessuna porta del nodo sorgente —
      // e senza questa riga il cavo spariva senza che nessuno se ne accorgesse.
      if (!lp) { _skip(nb, 'local-port-unresolved', remNode.id); continue; }
      cset.add(lp, rp, conf, proto);
    }

    return cset;
  }

  /**
   * Costruisce candidati topologici da FDB + ARP del nodo sorgente.
   * Replica in forma pura la parte stabile della correlazione lato client:
   * - FDB MAC->porta verso un'altra porta nota del progetto
   * - fallback ARP+FDB verso endpoint a porta singola
   * - hint shared-segment per porte con molti MAC appresi
   *
   * @param {string} srcNodeId
   * @param {Object} fdbTable       - { mac -> ifName }
   * @param {Object} arpTable       - { mac -> ip }
   * @param {Array}  nodes
   * @param {Object} portIndex
   * @param {Object} portMacIndex   - buildPortMacIndex(projectPorts)
   * @returns {{ cset: Object, sharedSegments: Array }}
   */
  function buildFdbCandidates(srcNodeId, fdbTable, arpTable, nodes, portIndex, portMacIndex, opts) {
    const cset = createCandidateSet();
    const ipIndex = buildIpIndex(nodes);
    const sharedSegments = [];
    const sharedSeen = new Set();
    const counts = {};
    const virtualCounts = {};

    // Optional MAC virtuality predicate: callers (the server route) can pass an
    // OuiEngine-backed `isVirtualMac(mac)` to filter out Docker veth, VMware /
    // Hyper-V / Xen / KVM virtual NICs that would otherwise create phantom
    // suggested links or spuriously inflate shared-segment counters.
    const isVirtualMac = (opts && typeof opts.isVirtualMac === 'function')
      ? opts.isVirtualMac : null;

    for (const [macRaw, ifName] of Object.entries(fdbTable || {})) {
      const key = String(ifName || '');
      if (!key) continue;
      counts[key] = (counts[key] || 0) + 1;
      if (isVirtualMac) {
        let virtualHit;
        try { virtualHit = !!isVirtualMac(macRaw); } catch (_) { virtualHit = false; }
        if (virtualHit) virtualCounts[key] = (virtualCounts[key] || 0) + 1;
      }
    }

    // Indice MAC → nodo DOCUMENTATO (per riconoscere un apparato infra su una porta)
    // e, per ogni interfaccia, l'insieme degli apparati INFRA documentati il cui MAC
    // è appreso lì. Serve alla "uplink resolution" più sotto.
    const nodesByMac = {};
    for (const n of (nodes || [])) {
      const m = _normMacKey(n && n.mac);
      if (m && !nodesByMac[m]) nodesByMac[m] = n;
    }
    const infraByIf = {};
    for (const [macRaw2, ifName2] of Object.entries(fdbTable || {})) {
      const n = nodesByMac[_normMacKey(macRaw2)];
      if (n && n.id !== srcNodeId && isForwardingInfraNode(n)) {
        const k = String(ifName2 || '');
        (infraByIf[k] = infraByIf[k] || new Set()).add(n.id);
      }
    }
    const uplinkSeen = new Set();

    for (const [macRaw, ifName] of Object.entries(fdbTable || {})) {
      const mac = _normMacKey(macRaw);
      if (!mac) continue;
      const lp = findPortByIfName(srcNodeId, ifName, portIndex);
      if (!lp) continue;

      const learnedOnPort = counts[String(ifName || '')] || 0;
      // physicalLearned subtracts virtual MACs so a 50-Docker-MAC port stops
      // tripping the shared-segment heuristic when only 2 real MACs are there.
      const virtualOnPort = virtualCounts[String(ifName || '')] || 0;
      const physicalLearned = Math.max(0, learnedOnPort - virtualOnPort);
      const effectiveCount = isVirtualMac ? physicalLearned : learnedOnPort;
      if (effectiveCount > 4) {
        const key = `${lp}||${String(ifName || '')}`;
        if (!sharedSeen.has(key)) {
          sharedSeen.add(key);
          sharedSegments.push({
            portId: lp,
            ifName: String(ifName || ''),
            macCount: learnedOnPort,
            physicalMacCount: effectiveCount,
            virtualMacCount: virtualOnPort,
            reason: 'shared-segment',
          });
        }
      }

      // Skip suggested-link generation for virtual MACs: they shouldn't drive
      // any port-to-port link inference. Shared-segment evidence above is
      // preserved so the UI can still surface the count if useful.
      let macIsVirtual;
      if (isVirtualMac) {
        try { macIsVirtual = !!isVirtualMac(macRaw); } catch (_) { macIsVirtual = false; }
        if (macIsVirtual) continue;
      }

      // "UPLINK RESOLUTION" (niente LLDP): se il MAC appreso qui appartiene a un
      // APPARATO INFRA DOCUMENTATO (router/switch/AP/fw) ed è l'UNICO infra su
      // questa porta, allora QUELLO è il device direttamente collegato (il target
      // dell'uplink); gli altri MAC sono transito OLTRE di lui. Vale ANCHE su porte
      // affollate (>4 MAC), dove l'euristica shared-segment altrimenti si arrende:
      // un router documentato, trovato in scansione, con tanti MAC che gli passano
      // dietro, veniva lasciato scollegato. Dedotto dalla sola FDB + device noto.
      // Porta remota non desumibile dalla FDB → default alla prima (correggibile).
      const infraNode = nodesByMac[mac];
      if (infraNode && infraNode.id !== srcNodeId && isForwardingInfraNode(infraNode)) {
        const set = infraByIf[String(ifName || '')];
        if (set && set.size === 1) {                 // uno solo → non ambiguo
          if (!uplinkSeen.has(lp)) {
            uplinkSeen.add(lp);
            cset.add(lp, `${infraNode.id}-1`, 0.82, 'MAC-UPLINK');
          }
          continue;
        }
      }

      // Un MAC che NON è di un apparato di rete, appreso su una porta dove si impara anche il MAC di un
      // apparato di rete DOCUMENTATO: quello è l'altro capo del cavo (un cavo ha due capi) e l'endpoint
      // sta DIETRO di lui — anche con 2-3 MAC soltanto, dove la soglia sotto non scatta. È la stessa prova
      // con cui un vicino LLDP viene dichiarato «dietro un segmento» (neighborBehindSegment).
      const infraHere = infraByIf[String(ifName || '')];
      if (infraHere && infraHere.size && !(infraNode && isForwardingInfraNode(infraNode))) continue;

      // GAP 3 — porta shared-segment (>4 MAC fisici): dietro c'è quasi
      // certamente uno switch non gestito / AP / hub. OGNI inferenza
      // punto-punto da quella porta è un falso positivo strutturale (il
      // device non è collegato direttamente, è DIETRO il segmento).
      // Niente candidati: resta solo l'evidenza sharedSegments sopra,
      // che alimenta il workflow "Segmento L2 condiviso" dedicato.
      if (effectiveCount > 4) continue;

      // GAP 3 — soglie graduate per MAC appresi sulla porta:
      //   1 MAC   → 0.85 porta dedicata, collegamento diretto quasi certo
      //   2 MAC   → 0.80 daisy-chain tipico (telefono VoIP + PC)
      //   3-4 MAC → 0.68 sospetto mini-switch: sotto soglia auto-create (0.80)
      const confByCount = effectiveCount <= 1 ? 0.85
                        : effectiveCount === 2 ? 0.80
                        : 0.68;

      const ip = String((arpTable || {})[macRaw] || (arpTable || {})[mac] || '').trim();

      const portHit = portMacIndex?.[mac];
      if (portHit && portHit.nodeId !== srcNodeId && portHit.portId) {
        let conf = confByCount;
        let proto = 'MAC';
        // GAP 2 — cross-check bidirezionale: la stessa adiacenza è confermata
        // da TRE sorgenti indipendenti che convergono sullo stesso nodo:
        //   FDB (mac appreso sulla porta locale)
        //   ifPhysAddress remota (il mac È di una porta nota del progetto)
        //   ARP (il mac risolve a un IP che appartiene allo stesso nodo)
        if (ip) {
          const ipNode = ipIndex[ip] || null;
          if (ipNode && ipNode.id === portHit.nodeId) {
            conf = Math.min(0.93, conf + 0.05);
            proto = 'MAC+ARP';
          }
        }
        cset.add(lp, portHit.portId, conf, proto);
        continue;
      }

      if (!ip) continue;
      const remNode = ipIndex[ip] || null;
      if (!remNode || remNode.id === srcNodeId) continue;
      if (!isLeafEndpointNode(remNode)) continue;

      cset.add(lp, `${remNode.id}-1`, Math.max(0.5, confByCount - 0.01), 'ARP-MAC');
    }

    return { cset, sharedSegments };
  }

  // Un MAC unicast reale (non broadcast, non tutto-zero, non multicast): scarta
  // le entry ARP che non rappresentano un host (es. ff:ff:.. broadcast, gruppi).
  function _isRealUnicastMac(macKey) {
    if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(macKey)) return false;
    if (macKey === 'ff:ff:ff:ff:ff:ff' || macKey === '00:00:00:00:00:00') return false;
    return (parseInt(macKey.slice(0, 2), 16) & 0x01) === 0;   // bit multicast spento
  }

  // Candidati "solo ARP" da una ipNetToMediaTable SNMP (arpTable: { mac -> ip }).
  // Un host presente nell'ARP di uno switch/router SNMP ma che NON risponde a
  // ping/SNMP/LLDP (VPCS, host off-segment, IoT muto) va comunque proposto nello
  // Scopri: IP+MAC (e quindi il vendor via OUI) sono noti SENZA dipendere
  // dall'ICMP. PURA e vendor-neutral. Filtri anti-rumore: IP dentro la subnet
  // scansionata (scanSet), MAC unicast reale, non gia' noto (knownIps = trovati
  // via SNMP o gia' in coda). Il chiamante accumula in una Map per il dedup
  // cross-device. Ritorna [{ ip, mac, viaFrom }] (mac normalizzato aa:bb:..).
  function buildArpCandidates(arpTable, opts) {
    const o = opts || {};
    const scanSet  = o.scanSet  || null;   // Set<ip> ammessi (subnet scansionata)
    const knownIps = o.knownIps || null;   // Set<ip> gia' trovati/in coda
    // Reti del COLLECTOR (on-segment). `localPrefixes` = i CIDR veri delle sue
    // interfacce (`os.networkInterfaces()` la maschera ce l'ha: non c'è motivo di
    // indovinarla). `localSubnets` resta accettato per compatibilità ed è la
    // vecchia assunzione /24 — su una /22 o due /25 sbagliava il confine, e qui
    // il confine DECIDE se un host è morto o solo off-segment (audit D2).
    const localPrefixes = Array.isArray(o.localPrefixes) ? o.localPrefixes : null;
    const localSubnets = o.localSubnets || null; // Set<"a.b.c"> — legacy
    const fromIp   = o.fromIp   || '';
    const out = [];
    if (!arpTable || typeof arpTable !== 'object') return out;
    for (const macRaw of Object.keys(arpTable)) {
      const ip = String(arpTable[macRaw] || '').trim();
      if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) continue;
      if (scanSet  && !scanSet.has(ip)) continue;    // solo subnet scansionata
      if (knownIps && knownIps.has(ip)) continue;    // gia' noto (SNMP/visitato)
      // ON-SEGMENT: se l'IP e' in una subnet del COLLECTOR, la sua ARP LOCALE (netsh)
      // e' autorevole -> un IP on-segment non trovato dallo sweep locale e' MORTO, non
      // va resuscitato dall'ARP (spesso stantia) di un altro device (es. la ipNetToMedia
      // di un NAS/router pieno di voci dormienti). L'ARP-SNMP serve per gli host
      // OFF-SEGMENT (dietro un confine L3 che il collector non ARPa direttamente).
      if (localPrefixes) {
        // `segmentKey` con dei prefissi ritorna la loro chiave (contiene '/') solo
        // se uno CONTIENE l'indirizzo: è la stessa domanda, con la maschera vera.
        if (String(cidr.segmentKey(ip, localPrefixes)).indexOf('/') >= 0) continue;
      } else if (localSubnets) {
        const seg = cidr.segmentKey(ip);          // assunzione /24, dichiarata in lib/cidr
        if (seg && localSubnets.has(seg)) continue;
      }
      const mac = _normMacKey(macRaw);
      if (!_isRealUnicastMac(mac)) continue;
      out.push({ ip, mac, viaFrom: fromIp });
    }
    return out;
  }

  // I MAC che VRRP, HSRP e GLBP si inventano per l'indirizzo virtuale: non sono la scheda di nessun apparato.
  const _ROUTER_VIRTUAL_MAC = /^(00:00:5e:00:0[12]:|00:00:0c:07:ac:|00:00:0c:9f:f|00:07:b4:00:)/;

  // Il MAC di chi sta dietro un router, dall'ARP SNMP: `{ ip: mac }`, solo dove le tabelle ne danno UNO per quell'indirizzo
  // e quel MAC non vale per altri indirizzi (allora e' di chi inoltra). Chi non ha risposto col proprio MAC lo prende da qui.
  function arpMacByIp(arpTables) {
    const byIp = new Map(), ipsOf = new Map();
    const add = (map, key, value) => { if (!map.has(key)) map.set(key, new Set()); map.get(key).add(value); };
    for (const entry of Array.isArray(arpTables) ? arpTables : []) {
      for (const [macRaw, ipRaw] of Object.entries((entry && entry.table) || {})) {
        const mac = _normMacKey(macRaw), ip = String(ipRaw || '').trim();
        if (!ip || !_isRealUnicastMac(mac) || _ROUTER_VIRTUAL_MAC.test(mac)) continue;
        add(byIp, ip, mac);
        add(ipsOf, mac, ip);
      }
    }
    const out = {};
    for (const [ip, macs] of byIp) {
      const [mac] = macs;
      if (macs.size === 1 && ipsOf.get(mac).size === 1) out[ip] = mac;
    }
    return out;
  }

  // Candidati "solo ND" da una ipNetToPhysicalTable IPv6 (ndTable: { mac -> [ip6…] }).
  // Gemello IPv6 di buildArpCandidates: un host nella neighbor cache IPv6 di uno
  // switch/router SNMP, non trovato via ping/SNMP/LLDP, va comunque proposto —
  // ip6 + MAC (→ vendor OUI) sono noti senza ICMP. Solo indirizzi-host ROUTABILI
  // (global/ULA): link-local/multicast/loopback/unspecified non sono un "IP" utile.
  // PURA e vendor-neutral. `v6` = helper lib/ipv6.js (Node: modulo require; browser:
  // window, letto a call-time — questa funzione è comunque server/test-only).
  // Ritorna [{ ip6, mac, viaFrom }] (mac normalizzato aa:bb:..).
  function buildNdCandidates(ndTable, opts) {
    const o = opts || {};
    const knownMacs = o.knownMacs || null;   // Set<normMac> già scoperti (evita doppioni)
    const knownIp6  = o.knownIp6  || null;   // Set<ip6> già noti
    const fromIp    = o.fromIp    || '';
    const out = [];
    if (!ndTable || typeof ndTable !== 'object') return out;
    const classify = (v6 && typeof v6.ipv6Class === 'function') ? v6.ipv6Class : null;
    for (const macRaw of Object.keys(ndTable)) {
      const mac = _normMacKey(macRaw);
      if (!_isRealUnicastMac(mac)) continue;
      if (knownMacs && knownMacs.has(mac)) continue;         // già scoperto altrove
      const addrs = Array.isArray(ndTable[macRaw]) ? ndTable[macRaw] : [];
      for (const ip6raw of addrs) {
        const ip6 = String(ip6raw || '').trim();
        if (!ip6) continue;
        const cls = classify ? classify(ip6) : 'global';
        if (cls !== 'global' && cls !== 'ula') continue;     // solo indirizzi-host routabili
        if (knownIp6 && knownIp6.has(ip6)) continue;
        out.push({ ip6, mac, viaFrom: fromIp });
      }
    }
    return out;
  }

  // ============================================================
  // locateMacsOnEdge — macsuck: MAC scoperto -> porta di ACCESSO (pure)
  // ============================================================
  //
  // Data la FDB (MAC->ifName) di OGNI switch/router SNMP raccolto nel crawl,
  // localizza ogni MAC target sulla sua porta di ACCESSO (edge). Principio
  // canonico (netdisco "macsuck"): la porta edge e' quella dove il MAC e'
  // appreso INSIEME AL MINOR numero di altri MAC. Una porta di accesso vede
  // 1-2 MAC (il device, al piu' un telefono VoIP a valle); un uplink/trunk ne
  // vede decine (tutti i MAC dietro) → e' il PERCORSO verso il MAC, non il suo
  // bordo. Quindi tra tutti gli avvistamenti di un MAC si sceglie quello col
  // conteggio piu' basso, e si scartano del tutto gli avvistamenti su porte
  // troppo popolate (> edgeMax): li' il device NON e' collegato direttamente.
  //
  // PURA, vendor-neutral (FDB = BRIDGE-MIB dot1dTpFdb / Q-BRIDGE dot1qTpFdb,
  // standard). Niente IO/SNMP/DOM: il chiamante passa gli FDB gia' raccolti.
  //
  // @param {Array}  fdbBySwitch  [{ switchIp, switchName, fdbTable:{mac->ifName} }]
  // @param {Object} [opts]
  //   opts.targets      Set<normMac> — se presente, localizza SOLO questi MAC
  //   opts.edgeMax      number (default 4) — max MAC co-appresi per considerare
  //                     la porta un "bordo" (oltre = uplink/segmento condiviso)
  //   opts.isVirtualMac fn(mac)->bool — esclude NIC virtuali (Docker/VMware...)
  // @returns {Object} { [normMac]: { switchIp, switchName, ifName, macCount, ambiguous } }
  function locateMacsOnEdge(fdbBySwitch, opts) {
    const o = opts || {};
    const edgeMax = Number.isFinite(o.edgeMax) ? o.edgeMax : 4;
    const targets = (o.targets instanceof Set) ? o.targets : null;
    const isVirtualMac = (typeof o.isVirtualMac === 'function') ? o.isVirtualMac : null;

    // 1) Conteggio MAC per (switch|porta). I MAC virtuali NON gonfiano il
    //    conteggio (una porta con 30 veth Docker + 1 host reale resta "edge").
    const portCount = {};   // "switchIp|ifName" -> count fisici
    const seen = [];        // [{ switchIp, switchName, ifName, mac, macRaw, virt }]
    for (const sw of (fdbBySwitch || [])) {
      const table = sw && sw.fdbTable;
      if (!table || typeof table !== 'object') continue;
      const swIp = String(sw.switchIp || '');
      const swName = String(sw.switchName || '');
      for (const macRaw of Object.keys(table)) {
        const ifName = String(table[macRaw] || '');
        if (!ifName) continue;
        const mac = _normMacKey(macRaw);
        if (!mac) continue;
        let virt = false;
        if (isVirtualMac) { try { virt = !!isVirtualMac(macRaw); } catch (_) { virt = false; } }
        if (!virt) {
          const pkey = swIp + '|' + ifName;
          portCount[pkey] = (portCount[pkey] || 0) + 1;
        }
        seen.push({ switchIp: swIp, switchName: swName, ifName, mac, virt });
      }
    }

    // Una porta LAG/aggregata affollata e' un UPLINK, non un punto di attacco:
    // il MAC visto solo li' e' semplicemente "a monte". Riconoscimento nomi
    // vendor-neutral via _ifNameMeta (+ fallback regex per LAG1/Po1/ae0/Trk1...).
    const _isLagName = (ifName) => {
      const meta = _ifNameMeta(ifName);
      if (meta && meta.lagToken) return true;
      return /^(lag|po|port-?channel|ae|trk|bond|team)\s*\d/i.test(String(ifName || ''));
    };

    // 2) Raggruppa gli avvistamenti per MAC (solo target, solo non-virtuali).
    const byMac = {};
    for (const e of seen) {
      if (e.virt) continue;
      if (targets && !targets.has(e.mac)) continue;
      const count = portCount[e.switchIp + '|' + e.ifName] || 1;
      (byMac[e.mac] = byMac[e.mac] || []).push({
        switchIp: e.switchIp, switchName: e.switchName, ifName: e.ifName, count,
        isLag: _isLagName(e.ifName),
      });
    }

    // 3) Per ogni MAC scegli il punto di attacco piu' plausibile:
    //    - EDGE  : una porta con <= edgeMax MAC (collegamento diretto o quasi;
    //              una LAG con pochi MAC vale come edge, es. server dual-homed).
    //    - SHARED: se non c'e' un edge, la porta NON-LAG col minor numero di MAC
    //              (segmento condiviso: dietro un AP / switch non gestito su quella
    //              porta — il device pende da li', non e' cablato diretto).
    //    Una LAG affollata = uplink: se il MAC si vede SOLO li', non lo localizzo.
    const pick = (list) => {
      const s = list.slice().sort((a, b) => a.count - b.count);
      const best = s[0];
      const tied = s.some(x => x.count === best.count &&
        (x.switchIp !== best.switchIp || x.ifName !== best.ifName));
      return { best, tied };
    };
    const out = {};
    for (const mac of Object.keys(byMac)) {
      const sightings = byMac[mac];
      const edgeCands = sightings.filter(s => s.count <= edgeMax);
      let chosen = null, shared = false;
      if (edgeCands.length) {
        chosen = pick(edgeCands);
      } else {
        const sharedCands = sightings.filter(s => !s.isLag);
        if (sharedCands.length) { chosen = pick(sharedCands); shared = true; }
      }
      if (!chosen) continue;   // visto solo su un uplink LAG affollato → non localizzato
      const b = chosen.best;
      out[mac] = {
        switchIp: b.switchIp, switchName: b.switchName, ifName: b.ifName,
        macCount: b.count, edge: !shared, shared, ambiguous: chosen.tied,
      };
    }
    return out;
  }

  // ============================================================
  // suppressInferredDuplicates — un'adiacenza = un solo cavo (pure)
  // ============================================================
  /**
   * Fix "doppio cavo + porta fantasma": quando il vicino annuncia il port-id
   * come MAC, la vista di A produce (A-p1 ↔ B-guess) INFERRED 0.82 e la vista
   * di B (stesso Sync o successivo) produce (B-p3 ↔ A-p1) LLDP 0.97. Il dedup
   * per coppia porta-porta non li vede — stessa ADIACENZA, pair diversi →
   * due cavi su A-p1, uno verso una porta inventata.
   *
   * Regola fisica: una porta porta UN cavo. Un link AUTO non-trusted (porta
   * remota dedotta: INFERRED/MAC/…) è un duplicato se una delle sue porte ha
   * GIÀ un link trusted (manuale, o auto LLDP/CDP) verso lo STESSO nodo remoto.
   * I link manuali non vengono mai toccati (manual-first).
   *
   * @param {Array} links - state.links
   * @param {function(string):string} portNodeId - portId → nodeId
   * @returns {{links: Array, removed: Array}}
   */
  /**
   * Un cavo AUTO dichiarato da un vicino (LLDP/CDP, o dedotto dal suo annuncio: INFERRED) vale finche' il vicino lo dichiara. Una porta fisica
   * ha UN cavo: se in QUESTO giro la stessa porta ha ricevuto un cavo dichiarato verso un ALTRO apparato, e quello vecchio non e' stato riletto
   * da nessuno dei due capi, il vecchio e' smentito e si toglie. Prima restava per sempre — il «cavo auto vecchio»: sul banco, la porta 1/1/7
   * dello switch con due cavi, uno verso ciascun firewall della coppia (09/12/2026).
   * NON tocca: i cavi scritti a mano (niente `autoLinked`), quelli riletti nel giro (`fresh`), i cavi dedotti dalla tabella MAC (li governa
   * lib/endpoint-cable.js), i collegamenti wireless. Due vicini annunciati sulla stessa porta nello stesso giro (un telefono col PC dietro, uno
   * switch non gestito) sono entrambi freschi: nessuno dei due smentisce l'altro.
   * @param {object[]} links
   * @param {Set<object>} fresh   i cavi scritti o riletti dal Sync che sta girando
   * @param {(pid:string) => string} portNodeId
   * @returns {{links: object[], removed: object[]}}
   */
  function supersededNeighborLinks(links, fresh, portNodeId) {
    const list = Array.isArray(links) ? links : [];
    const isFresh = (l) => !!(fresh && fresh.has(l));
    const declared = (l) => !!(l && l.autoLinked && !l.wireless && (_isTrustedProto(l.protocol) || String(l.protocol || '') === 'INFERRED'));
    const freshAt = Object.create(null);   // porta → nodi all'altro capo dei cavi dichiarati FRESCHI
    for (const l of list) {
      if (!isFresh(l) || !declared(l)) continue;
      const sn = portNodeId(l.src), dn = portNodeId(l.dst);
      if (!sn || !dn) continue;
      (freshAt[l.src] = freshAt[l.src] || new Set()).add(dn);
      (freshAt[l.dst] = freshAt[l.dst] || new Set()).add(sn);
    }
    const kept = [], removed = [];
    for (const l of list) {
      if (isFresh(l) || !declared(l)) { kept.push(l); continue; }
      const sn = portNodeId(l.src), dn = portNodeId(l.dst);
      const contro = (pid, altroNodo) => { const s = freshAt[pid]; if (!s || !altroNodo) return false; for (const x of s) if (x !== altroNodo) return true; return false; };
      if (contro(l.src, dn) || contro(l.dst, sn)) removed.push(l); else kept.push(l);
    }
    return { links: kept, removed };
  }

  function suppressInferredDuplicates(links, portNodeId) {
    // "trusted" = manuale, oppure protocollo di vicinato dichiarato. `_isTrustedProto`
    // e' l'UNICA definizione (regge le label fuse 'LLDP+MAC'/'CDP+MAC'): riscriverla qui
    // come { LLDP, CDP } la faceva divergere — un link corroborato 'LLDP+MAC' non copriva
    // la sua porta e il doppione INFERRED sopravviveva proprio nel caso confermato.
    const isTrusted = (l) => !l.autoLinked || _isTrustedProto(l.protocol);
    const cover = Object.create(null);   // "pid\u0000nodoRemoto" → true
    for (const l of (links || [])) {
      if (!isTrusted(l)) continue;
      const sn = portNodeId(l.src), dn = portNodeId(l.dst);
      if (!sn || !dn) continue;
      cover[l.src + '\u0000' + dn] = true;
      cover[l.dst + '\u0000' + sn] = true;
    }
    const kept = [], removed = [];
    for (const l of (links || [])) {
      if (isTrusted(l)) { kept.push(l); continue; }
      const sn = portNodeId(l.src), dn = portNodeId(l.dst);
      const dup = !!(sn && dn && (cover[l.src + '\u0000' + dn] || cover[l.dst + '\u0000' + sn]));
      if (dup) removed.push(l); else kept.push(l);
    }
    return { links: kept, removed };
  }

  return {
    pairSig,
    createCandidateSet,
    suppressInferredDuplicates,
    supersededNeighborLinks,
    matchNodeByIdent,
    buildPortIndex,
    buildMacIndex,
    collectNodeMacs,
    buildPortMacIndex,
    findPortByIfName,
    buildNeighborCandidates,
    buildSegmentEvidence,
    neighborBehindSegment,
    isForwardingInfraNode,
    buildFdbCandidates,
    buildArpCandidates,
    arpMacByIp,
    buildNdCandidates,
    locateMacsOnEdge,
  };
});

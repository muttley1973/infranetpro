// ============================================================
// GLI INGRESSI DELLA VERIFICA — dallo stato del progetto ai due «fotogrammi» di `buildDriftReport` (UMD-lite · puro · vendor-neutral)
// ============================================================
// `buildDriftReport` (lib/drift-report.js) confronta due fotogrammi: il DOCUMENTATO (`buildDocSnapshot`) e il MISURATO (`buildSnmpSnapshot`,
// lib/drift-snapshot.js). Costruirli richiedeva codice di pagina (src/app-drift.js) che leggeva lo stato globale e le cache della Sync
// (`store._topoFdbCache`, `_topoArpCache`, …). Qui la costruzione e' pura: riceve lo stato, le cache e gli helper da fuori.
//   · browser: src/app-drift.js passa lo stato globale, le sue cache e le sue etichette (nomi tradotti);
//   · server:  il giro automatico passa il progetto che sta guardando, lo sweep che ha appena fatto e etichette semplici.
// Le funzioni di costruzione (`buildDocSnapshot`, …) arrivano in `deps`: nel browser sono global di <script>, e importarle qui le
// ri-bundlerebbe sopra la copia viva (regola del ponte, test/bundle-architecture.test.js); in Node le da' `require`.
// Nessuna regola nuova: e' lo stesso codice di prima, spostato. Cio' che il browser FA dopo (streak, proof-state, VM, scrittura nel
// documento) NON sta qui: il server non scrive il documento.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, { driftInput: api });
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Il fotogramma del DOCUMENTATO. `deps`: { buildDocSnapshot, prefixesOf, isPassiveNoIpType }.
  // `h`: { portLabel, nodeLabel, cableLabel, normMac }.
  function docInput(state, deps, h) {
    return deps.buildDocSnapshot({
      nodes: state.nodes, links: state.links, ports: state.ports,
      // Le reti DICHIARATE: da qui escono i gateway, cioe' gli indirizzi che il documento conosce senza averne il MAC.
      prefixes: deps.prefixesOf(state),
      portLabel: h.portLabel, nodeLabel: h.nodeLabel, cableLabel: h.cableLabel, normMac: h.normMac,
      // Passivo SENZA IP proprio (presa a muro / patch panel / passacavi / quadro): il MAC stampato su di loro e' del device a VALLE → fuori
      // dall'audit di presenza. I passivi CON IP (PDU/ATS/media-converter) restano verificabili. La regola sta nel catalogo dei tipi.
      isPassiveNoIp: n => deps.isPassiveNoIpType(n.type),
    });
  }

  // Cache per-apparato { dev: { mac: ip } } → un solo { mac: ip } (vince il PRIMO: first-wins).
  function flattenFirstWins(cachePerDevice) {
    const out = {};
    for (const dev of Object.values(cachePerDevice || {})) {
      if (!dev) continue;
      for (const [m, ip] of Object.entries(dev)) { if (!out[m]) out[m] = ip; }
    }
    return out;
  }

  // Il fotogramma del MISURATO. `src`: { fdb, vlanCache, arpCache, ndCache, leases, reachable, arpTable } (tutto opzionale: mancante = vuoto,
  // che NON e' «tutto a posto» ma «niente misurato»). `deps`: { buildSnmpSnapshot, prefixesOf }.
  // `h`: { nodeLabel, normMac, isVirtualMac, isRandomizedMac, isLeaseStale, countMacsPerPort, fdbSeenLabel, leaseSeenLabel }.
  function snmpInput(state, docSnap, src, deps, h) {
    src = src || {};
    return deps.buildSnmpSnapshot({
      nodes: state.nodes, docPorts: docSnap.ports, ports: state.ports,
      // Reti DICHIARATE: danno la maschera VERA al confine di segmento, da cui dipende «assenza provata» (rosso) vs «non verificabile» (grigio).
      prefixes: deps.prefixesOf(state),
      nodeLabel: h.nodeLabel,
      fdb: (src.fdb && typeof src.fdb === 'object') ? src.fdb : {},
      vlanCache: (src.vlanCache && typeof src.vlanCache === 'object') ? src.vlanCache : {},
      reachable: src.reachable, arpTable: src.arpTable,
      // ARP e ND dei router/switch L3 letti dalla Sync: fonte di presenza VIVA cross-subnet (MAC→IP, first-wins).
      snmpArp: flattenFirstWins(src.arpCache), snmpNd: flattenFirstWins(src.ndCache),
      // Lease DHCP: fonte MAC→IP cross-VLAN. Un lease RILASCIATO annota la voce unverified (opt-in), mai rosso.
      leases: Array.isArray(src.leases) ? src.leases : [],
      leaseReleasedHint: !!state.leaseReleasedHint,
      knownSigs: docSnap.deviceSigs,
      rejectedAutoLinks: state.rejectedAutoLinks || [],
      normMac: h.normMac, isVirtualMac: h.isVirtualMac, isRandomizedMac: h.isRandomizedMac, isLeaseStale: h.isLeaseStale,
      countMacsPerPort: h.countMacsPerPort, fdbSeenLabel: h.fdbSeenLabel, leaseSeenLabel: h.leaseSeenLabel,
    });
  }

  // Le opzioni di `buildDriftReport`. Il tetto «>= 5 MAC su una porta = uplink AP/hub/guest» e' una scelta del prodotto, non dell'utente.
  function reportOptions(state, downStreakN) {
    state = state || {};
    return {
      downStreakN,
      guestVlans: state.guestVlans || [],   // VLAN marcate guest sulla barra VLAN
      mgmtVlans: state.mgmtVlans || [],     // VLAN di management: non-doc li' = infra + segnale sicurezza
      endpointPortThreshold: 5,
    };
  }

  return { docInput, snmpInput, flattenFirstWins, reportOptions };
});

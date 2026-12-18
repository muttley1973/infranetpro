// ============================================================
// L'INDICE DEL PROGETTO — nodo per id, porta→nodo, cavi per porta (UMD-lite, browser + Node · puro · vendor-neutral)
// ============================================================
// Era dentro src/app-index.js e leggeva lo stato GLOBALE della pagina (`state`): il server non poteva usarlo, e due progetti nello stesso
// processo sarebbero stati impossibili. L'ALGORITMO (indice pigro, ricostruito dopo `invalidate()`; il memo porta→nodo che azzera ~9 ms per
// render a 500 apparati — cura render, fase ③) e' lo stesso di prima, spostato qui di peso: cambia solo da DOVE legge lo stato.
//   · browser: src/app-index.js lo istanzia con lo stato globale (`() => state`) e riesporta le stesse funzioni di sempre;
//   · server:  `makeCtx(stato)` lo istanzia sul progetto che sta guardando.
// `getLinkPortIds` (lib/link-model.js) si passa da fuori: nel browser e' un global (<script>), e importarlo qui lo ri-bundlerebbe sopra
// la copia viva (regola del ponte, test/bundle-architecture.test.js). Se non si passa, in Node si legge da lib/link-model.js.
(function (root, factory) {
  const api = factory(typeof module !== 'undefined' && module.exports ? require('./port-id.js') : root, root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, { createProjectIndex: api.createProjectIndex, makeCtx: api.makeCtx });
})(typeof self !== 'undefined' ? self : this, function (portId, root) {
  'use strict';

  const nodeIdOfPort = portId.nodeIdOfPort;

  // `require` indiretto di proposito: un `require('./link-model.js')` scritto per esteso verrebbe incluso nel bundle del browser
  // (dove link-model e' gia' uno <script> e non va duplicato). Cosi' lo cerca solo Node, a runtime.
  function _defaultLinkPortIds() {
    if (typeof root._getLinkPortIds === 'function') return root._getLinkPortIds;
    const req = (typeof require === 'function') ? require : null;
    if (req) { try { return req('./link-model.js')._getLinkPortIds; } catch (_) { /* nessun modello dei link */ } }
    throw new Error('project-ctx: serve getLinkPortIds (lib/link-model.js)');
  }

  function createProjectIndex(getState, getLinkPortIds) {
    const linkPortIds = getLinkPortIds || _defaultLinkPortIds();
    let dirty = true;
    let nodeByIdMap = Object.create(null);     // nodeId → node
    let linksByPortMap = Object.create(null);  // portId → Link[]
    // pid → nodeId GIA' RISOLTO. Il profiler (cura render, 500 nodi) ha contato ~9 ms/render dentro getPortNodeId: i pid coi suffissi
    // multi-trattino (-mgmt1, -logical-…) bucano il fast-path a OGNI chiamata e ricadono nella scansione longest-prefix, e le chiamate
    // sono decine di migliaia per render. Il memo vive e muore con l'indice: si svuota in rebuild, cioe' con la STESSA invalidazione.
    let pidNodeMemo = Object.create(null);

    function invalidate() { dirty = true; }

    function rebuild() {
      const state = getState();
      nodeByIdMap = Object.create(null);
      linksByPortMap = Object.create(null);
      pidNodeMemo = Object.create(null);
      for (const n of state.nodes) nodeByIdMap[n.id] = n;
      for (const l of state.links) {
        for (const pid of linkPortIds(l)) (linksByPortMap[pid] ??= []).push(l);
      }
      dirty = false;
    }

    // Cerca un nodo per ID in O(1). Sostituisce: state.nodes.find(x => x.id === id)
    function nodeById(id) {
      if (dirty) rebuild();
      return nodeByIdMap[id] ?? null;
    }

    // I link che toccano la porta in O(1). Sostituisce: state.links.filter(l => l.src===pid || l.dst===pid)
    function linksForPort(pid) {
      if (dirty) rebuild();
      return linksByPortMap[pid] ?? [];
    }

    // Porta -> nodo (id porta = "<nodeId>-<porta>"). Fast-path O(1) tramite l'indice (le sue chiavi SONO i node id): lo split ingenuo
    // sull'ultimo '-' e' il prefisso-nodo piu' lungo possibile, quindi se e' un node id noto e' gia' corretto. Solo i suffissi
    // multi-trattino (es. …-logical-<id>) delegano alla scansione di nodeIdOfPort.
    function getPortNodeId(pid, knownNodeIds) {
      if (knownNodeIds) return nodeIdOfPort(pid, knownNodeIds);
      if (dirty) rebuild();
      const p = String(pid || '');
      const memo = pidNodeMemo[p];
      if (memo !== undefined) return memo;                  // O(1) anche per i multi-trattino
      const cut = p.lastIndexOf('-');
      const naive = cut > 0 ? p.slice(0, cut) : p;
      let out;
      if (naive && (naive in nodeByIdMap)) out = naive;     // copre id canonici + gran parte dei dashed
      else if (!naive) out = p;
      else out = nodeIdOfPort(p, nodeByIdMap);              // suffisso multi-trattino → longest-prefix, UNA volta
      pidNodeMemo[p] = out;
      return out;
    }
    const isPortOnNode = (pid, nodeId) => getPortNodeId(pid) === nodeId;
    const getNodeByPortId = (pid) => nodeById(getPortNodeId(pid));

    return { invalidate, rebuild, nodeById, linksForPort, getPortNodeId, isPortOnNode, getNodeByPortId };
  }

  // Per il server: l'indice di UN progetto (lo stato che gli si da').
  function makeCtx(state, getLinkPortIds) {
    return Object.assign({ state }, createProjectIndex(() => state, getLinkPortIds));
  }

  return { createProjectIndex, makeCtx };
});

// ============================================================
// LOOKUP INDEXES + PORT/NODE GETTERS  [modulo ESM, estratto da app.js]
// Split app.js #4. Indici O(1) nodeId->node / portId->Link[] (fuori da state per
// non inquinare gli snapshot undo/redo), ricostruiti lazy dopo _invalidateIdx().
// L'ALGORITMO sta in lib/project-ctx.js (lo usa anche il server, sul progetto che guarda);
// qui lo si attacca allo stato GLOBALE della pagina e si riesportano le stesse funzioni di sempre.
// app.js re-exporta i 6 getter/lookup ESM (nodeById ha 25 consumatori); _rebuildIdx
// resta module-local, solo esposto su window.
// ============================================================
import { expose } from "./_bridge.js";
import { createProjectIndex } from '../lib/project-ctx.js';
// Bare globals (no-undef OFF): state - _getLinkPortIds (lib/link-model.js, <script>: si legge dal global, non si importa).

const _ix = createProjectIndex(() => state, (l) => _getLinkPortIds(l));

export const _invalidateIdx = _ix.invalidate;

/**
 * Cerca un nodo per ID in O(1).
 * Sostituisce: state.nodes.find(x => x.id === id)
 */
export const nodeById = _ix.nodeById;

/**
 * Restituisce i link che toccano la porta `pid` in O(1).
 * Sostituisce: state.links.filter(l => l.src===pid || l.dst===pid)
 */
export const _linksForPort = _ix.linksForPort;

// ── Getter porta -> nodo (id porta = "<nodeId>-<porta>") ──
// PERF: chiamato in loop caldi per-porta (applyPollResult, _driftUpdateStreaks, auto-link, render): la regola (fast-path O(1)
// con memo) e' in lib/project-ctx.js.
export const getPortNodeId = _ix.getPortNodeId;
export const isPortOnNode = _ix.isPortOnNode;
export const getNodeByPortId = _ix.getNodeByPortId;

// Superficie window invariata: i 7 erano nell expose() di app.js.
expose({ _invalidateIdx, _rebuildIdx: _ix.rebuild, nodeById, _linksForPort, getPortNodeId, isPortOnNode, getNodeByPortId });

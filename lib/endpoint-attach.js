// ============================================================
// ENDPOINT SU FDB — cosa fare di un endpoint foglia dopo che il risolutore ha guardato le FDB
// ============================================================
// Estratto da src/app-autolink.js (livello 4 di `_autoDiscoverLinks`), senza cambiarne la
// logica: il ciclo mescolava la DECISIONE (manuale? porta giusta? cavo da potare?) con gli
// EFFETTI (contare i motivi, proporre il candidato, riassegnare `store.state.links`). Qui resta
// solo la decisione, pura; gli effetti restano nel glue, che li applica nello stesso punto.
//
// Il livello 4 prende ogni endpoint foglia (PC, stampante, UPS…) con un MAC noto. Dato il cavo
// che oggi tocca la porta dell'endpoint (`ex`, il primo della lista, o niente) e il risolutore
// `resolve` (`_resolveEndpointSwitchPort`, che legge le FDB e lo stato del progetto):
//   · cavo MANUALE → 'keep-manual'. Il risolutore NON viene interpellato: un cavo scritto da
//     una persona non si discute con la FDB.
//   · porta giusta → 'propose': cavo `MAC`, con la confidenza che il risolutore ha graduato.
//   · porta sbagliata → 'reject' col MOTIVO; e `prune` è true se il motivo dice «questo
//     endpoint non sta su QUESTA porta» (porta uplink, porta di transito) e il cavo che c'è è
//     un auto-link nato da un MAC (MAC, ARP-MAC, MAC+ARP). Un cavo LLDP, o MAC-WALLPORT (passa
//     per una presa a muro), non è una lettura di FDB e la FDB non lo contraddice. Gli altri
//     motivi (MAC assente, porta sconosciuta, ambiguità) non potano: manca l'evidenza, non è
//     che la porta sia sbagliata.
//
// ⚠️ `resolve` è una funzione, non un valore, di proposito: va chiamata SOLO se il cavo non è
// manuale, e va chiamata DOPO che il giro precedente ha potato — il risolutore rilegge i cavi
// del progetto (`_isTransitPort`), quindi la potatura di un endpoint cambia ciò che vede il
// successivo, e l'ordine dei nodi fa parte del risultato (test/autolink-endpoint-attach.test.js,
// caso ⑫). Chi chiama deve applicare la potatura PRIMA di passare al nodo dopo.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * @param {{autoLinked?: boolean, protocol?: string}|undefined} ex
   *        Il cavo che tocca la porta dell'endpoint (il primo della lista), o undefined.
   * @param {() => {ok: boolean, swPid?: string, confidence?: number, reason?: string}} resolve
   *        Il risolutore: chiamato al più una volta, e mai se `ex` è un cavo manuale.
   * @returns {{action: 'keep-manual'}
   *         | {action: 'propose', swPid: string, confidence: number, protocol: 'MAC'}
   *         | {action: 'reject', reason: (string|undefined), prune: boolean}}
   */
  function endpointAttachDecision(ex, resolve) {
    // Un cavo scritto da una persona non si discute con la FDB. Vale lo stesso per «FDB-SEGMENT»: lo crea il flusso «Segmento L2 condiviso» DOPO che la persona
    // ha detto dietro quale apparato sta l'endpoint, e la sola MAC sulla porta a monte non e' piu' informata di lei (era il secondo cavo delle telecamere).
    if (ex && (!ex.autoLinked || ex.protocol === 'FDB-SEGMENT')) return { action: 'keep-manual' };
    const res = resolve();
    if (res.ok) return { action: 'propose', swPid: res.swPid, confidence: res.confidence, protocol: 'MAC' };
    const prune = !!((res.reason === 'port-uplink' || res.reason === 'port-trunk') && ex?.autoLinked && (ex.protocol === 'MAC' || ex.protocol === 'ARP-MAC' || ex.protocol === 'MAC+ARP'));
    return { action: 'reject', reason: res.reason, prune };
  }

  /**
   * Gli indirizzi degli endpoint che aspettano ancora il loro cavo: foglia, MAC noto, IPv4, senza alcun collegamento.
   * Chi ha gia un cavo o un collegamento radio, o dichiara una radio, e fuori: il suo posto si sa o non e un cavo.
   * Uno switch elenca un MAC solo se l'apparato ha parlato da poco (alcuni se ne scordano in mezzo minuto):
   * un apparato muto va chiamato MENTRE si leggono le tabelle, o il suo cavo non nasce mai.
   * @param {Array} nodes
   * @param {Array} links
   * @param {(n: object) => boolean} isLeaf  La stessa definizione del livello 4.
   * @returns {string[]} IPv4 senza doppioni
   */
  function quietEndpointIps(nodes, links, isLeaf) {
    const cabled = new Set();
    for (const l of links || []) { cabled.add(l.src); cabled.add(l.dst); }
    const linked = (id) => [...cabled].some(p => String(p).startsWith(`${id}-`));
    const ips = new Set();
    for (const n of nodes || []) {
      if (!n || !n.mac || !isLeaf(n) || (n.radios && n.radios.length) || linked(n.id)) continue;
      const ip = String((n.integration && n.integration.host) || n.ip || '').trim();
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) ips.add(ip);
    }
    return [...ips];
  }

  /**
   * Walks the cabling from a port through passive elements only. Endpoints are where it stops.
   * @param {string} startPid
   * @param {{linksOf: (pid: string) => object[], adjacent: (link: object, pid: string) => string[],
   *          nodeOf: (pid: string) => object, isOutlet: (n: object) => boolean,
   *          isPassThrough: (n: object) => boolean, isLeaf: (n: object) => boolean}} g
   * @returns {{outlets: string[], ends: string[], blocked: boolean}} the outlet ports met; the ports of the
   *   devices that are neither passive nor endpoints reached (switches…); `blocked` when something on the
   *   way makes the run unreadable: such a device, a trunk cable, a media converter, a dangling cable.
   */
  function walkRun(startPid, g) {
    const visited = new Set([startPid]);
    const queue = [startPid];
    const outlets = [];
    const ends = [];
    let blocked = false;
    while (queue.length) {
      const curr = queue.shift();
      for (const l of g.linksOf(curr)) {
        if (l.mode === 'trunk') blocked = true;
        for (const other of g.adjacent(l, curr)) {
          if (!other || visited.has(other)) continue;
          visited.add(other);
          const n = g.nodeOf(other);
          if (!n) { blocked = true; continue; }
          if (g.isLeaf(n)) continue;
          if (!g.isPassThrough(n)) { blocked = true; ends.push(other); continue; }
          if (g.isOutlet(n)) outlets.push(other);
          queue.push(other);
        }
      }
    }
    return { outlets, ends, blocked };
  }

  /**
   * The ONE wall outlet behind a switch port, reached through passive elements only, or ''.
   * A port whose only way out is patch panel(s) down to an outlet is not a transit link: what it
   * learns is plugged into that outlet.
   */
  function outletBehind(startPid, g) {
    const run = walkRun(startPid, g);
    return !run.blocked && run.outlets.length === 1 ? run.outlets[0] : '';
  }

  /**
   * Which outlet a switch port serves, from what its DESCRIPTION declares and what the drawing says.
   * The description wins when the drawing is silent or agrees. When they disagree nobody is believed:
   * `conflict`, and nothing is moved.
   * @param {string} swPid
   * @param {string} drawn      the outlet drawn behind the port ('' = none)
   * @param {string} described  the outlet the port description names ('' = none)
   * @param {string[]} feeding  the device ports the drawing already runs to `described`
   * @returns {{outlet: string, conflict: null | {described: string, drawn: string, feeding: string[]}}}
   */
  function outletVerdict(swPid, drawn, described, feeding) {
    if (!described) return { outlet: drawn || '', conflict: null };
    const otherOutlet = !!drawn && drawn !== described;
    const otherPort = (feeding || []).length > 0 && !feeding.includes(swPid);
    if (otherOutlet || otherPort) return { outlet: '', conflict: { described, drawn: drawn || '', feeding: feeding || [] } };
    return { outlet: described, conflict: null };
  }

  /**
   * An endpoint drawn on outlet `current` is now learned on `swPid`: has it moved?
   * @param {{current: string, fed: string[], swPid: string, verdict: {outlet: string, conflict: object|null}}} m
   *   `fed` = the device ports known to serve `current` (drawing or description).
   * @returns {null | {kind: 'conflict'} | {kind: 'moved', to: string}}  `to` is '' when the new port serves no
   *   known outlet. That is only said when `current` is known to hang from another port: an outlet whose run
   *   was never documented proves nothing.
   */
  function outletFinding(m) {
    if (m.verdict.conflict) return { kind: 'conflict' };
    if (!m.current) return null;
    if (m.verdict.outlet) return m.verdict.outlet === m.current ? null : { kind: 'moved', to: m.verdict.outlet };
    return (m.fed || []).length && !m.fed.includes(m.swPid) ? { kind: 'moved', to: '' } : null;
  }

  return { endpointAttachDecision, quietEndpointIps, walkRun, outletBehind, outletVerdict, outletFinding };
});

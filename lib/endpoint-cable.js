// ============================================================
// ENDPOINT-CABLE — un apparato a UNA porta (telecamera, TV, stampante, PC, AP…) ha UN cavo. (UMD-lite, browser + Node · puro · vendor-neutral)
//
// Il difetto che nasce qui: la scheda che compare sopra un apparato (e il suo pannello) mostrava «Collegato a» DUE porte dello switch. Non era la
// scheda a sbagliare — i cavi nel progetto erano davvero due. Li scrive il Sync, che deduce il cavo di un endpoint dalle tabelle MAC degli switch, e
// due strade lo lasciavano doppio:
//   · lo SPOSTAMENTO: l'apparato passa dalla porta 14 alla 15, il Sync scrive il cavo nuovo e quello vecchio (dedotto, ormai falso) resta;
//   · due letture DIVERSE dello stesso apparato: «e' dietro lo switch non gestito» (FDB-SEGMENT, scelta dalla persona nel flusso «Segmento L2
//     condiviso») e «la sua MAC si vede sulla porta a monte» (MAC). Vere tutte e due, ma la seconda e' piu' grossolana: un cavo solo.
// La dedup esistente guardava la COPPIA di porte: due coppie diverse con lo stesso endpoint sono due cavi per lei.
//
// LA REGOLA — per ogni endpoint a una porta:
//   · un cavo MANUALE (o di un protocollo che dichiara il vicino: LLDP/CDP…) non si discute: i cavi DEDOTTI dalla MAC sulla stessa porta spariscono;
//   · fra i soli cavi dedotti ne resta UNO: prima quello piu' specifico (FDB-SEGMENT: la persona ha detto dov'e'), poi quello appena riletto dal
//     Sync (`fresh`), poi quello piu' sicuro (`confidence`), poi il piu' recente (l'ultimo nella lista);
//   · gli apparati che fanno da passante (un telefono con il PC dietro) hanno due cavi per costruzione: non sono «a una porta», e li' non si tocca niente.
// Un cavo che non e' dedotto dalla MAC (un uplink LLDP, un collegamento wireless) non viene mai potato qui.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** I protocolli con cui il Sync (o il flusso «Segmento L2 condiviso») DEDUCE il cavo di un endpoint. */
  const INFERRED_ENDPOINT_PROTOCOLS = Object.freeze(['MAC', 'ARP-MAC', 'MAC+ARP', 'MAC-WALLPORT', 'FDB-SEGMENT']);
  const _RANK = { 'FDB-SEGMENT': 2 };   // più specifico: la persona ha detto dietro quale apparato sta l'endpoint

  /** Questo cavo e' una deduzione dalla MAC su un endpoint? (Un cavo scritto a mano non lo e' mai.) */
  function isInferredEndpointLink(l) {
    return !!(l && l.autoLinked && INFERRED_ENDPOINT_PROTOCOLS.indexOf(String(l.protocol || '')) >= 0);
  }
  const _rank = (l) => _RANK[String(l && l.protocol || '')] || 1;

  /**
   * Un NUOVO cavo dedotto (protocollo `proto`) puo' nascere su una porta endpoint dove ci sono gia' i cavi `existing` (diversi da lui)?
   * No se la porta ha gia' un cavo che non e' una deduzione (manuale, LLDP/CDP…) o una deduzione piu' specifica; altrimenti si'
   * (la regola di sotto sistema poi le deduzioni di pari grado: resta una).
   * @returns {'add'|'skip'}
   */
  function candidateOnEndpoint(proto, existing) {
    const mine = _rank({ protocol: proto });
    for (const l of existing || []) {
      if (!isInferredEndpointLink(l)) return 'skip';
      if (_rank(l) > mine) return 'skip';
    }
    return 'add';
  }

  /**
   * Toglie i cavi in piu' sulle porte endpoint. Non modifica `links`.
   * @param {object[]} links
   * @param {(link:object) => string} endpointPidOf  la porta dell'endpoint a UNA porta (non passante) su cui sta il cavo, o '' se non e' un cavo di un endpoint
   * @param {{fresh?: Set<object>}} [opts]  i cavi scritti o riletti dal Sync che sta girando: a parita' di grado battono quelli non toccati
   * @returns {{links: object[], removed: object[]}} la lista ripulita (stesso ordine) e i cavi tolti
   */
  function settleEndpointCables(links, endpointPidOf, opts) {
    const list = Array.isArray(links) ? links : [];
    const fresh = (opts && opts.fresh) || new Set();
    const byPid = new Map();
    list.forEach((l, i) => {
      const pid = l ? endpointPidOf(l) : '';
      if (!pid) return;
      if (!byPid.has(pid)) byPid.set(pid, []);
      byPid.get(pid).push({ l, i });
    });
    const drop = new Set();
    for (const group of byPid.values()) {
      if (group.length < 2) continue;
      const inferred = group.filter((g) => isInferredEndpointLink(g.l));
      if (!inferred.length) continue;
      if (inferred.length < group.length) { inferred.forEach((g) => drop.add(g.l)); continue; }   // c'e' un cavo non dedotto: le deduzioni cedono
      const best = inferred.slice().sort((a, b) =>
        (_rank(b.l) - _rank(a.l))
        || ((fresh.has(b.l) ? 1 : 0) - (fresh.has(a.l) ? 1 : 0))
        || ((Number(b.l.confidence) || 0) - (Number(a.l.confidence) || 0))
        || (b.i - a.i))[0];
      inferred.forEach((g) => { if (g !== best) drop.add(g.l); });
    }
    return { links: list.filter((l) => !drop.has(l)), removed: list.filter((l) => drop.has(l)) };
  }

  return { INFERRED_ENDPOINT_PROTOCOLS, isInferredEndpointLink, candidateOnEndpoint, settleEndpointCables };
});

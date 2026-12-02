// ============================================================
// STP-MODE — quale spanning-tree parla uno switch, e QUALE albero si sta leggendo
// (UMD-lite, browser + Node · puro · lingua-indipendente · vendor-neutral nella forma)
// ============================================================
// Il driver (`drivers/snmp.js`, `extractStpMode`) consegna `integration.stpMode = { mode, source }`:
//   · source `standard` — `dot1dStpVersion` della RSTP-MIB (RFC 4318): stp · rstp · mstp;
//   · source `cisco`    — `stpxSpanningTreeType` della MIB Cisco: pvst · rapid-pvst · mst · mistp · mistp-pvst.
// Qui sta la regola che le superfici (scheda dello switch, suggerimento del LED) leggono: il nome da mostrare, la
// frase che lo spiega e — la parte che conta — l'AMBITO della lettura dell'albero.
//
// L'ambito si PRECISA solo dove e' dimostrato:
//   · Cisco PVST+ / Rapid-PVST+: la community normale legge la VLAN 1 (nota Cisco 40367; misurato sul banco: in PVST+
//     sys-id 1 nella priorita' della radice il 10/11, in rapid-pvst il 12/11/2026 la porta bloccata di un anello che
//     viveva SOLO nella VLAN 1);
//   · Cisco MST: la lettura e' l'istanza 0, la CIST (misurato sul banco il 12/11: sys-id 0);
//   · Aruba CX in MSTP: la CIST (banco, 12/11); in RPVST «per VLAN»: si legge ogni VLAN dalla MIB dell'Aruba.
// Dallo standard NO: dice la famiglia del protocollo, non se l'apparato fa un albero per VLAN — SNMP::Info documenta
// un Aruba CX che risponde «MSTP» anche in RPVST. Li' l'ambito resta «albero predefinito», come prima.
// Un `stpMode` assente o con una modalita' fuori tabella e' «non letta»: nessun default.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // I nomi sono quelli dei protocolli (uguali in ogni lingua); la frase che li spiega e' una chiave i18n.
  // `scope`: null = «albero predefinito» (non si sa di piu'); 'vlan1' / 'cist' = precisato (vedi sopra).
  const STP_MODES = Object.freeze({
    'stp':        Object.freeze({ label: 'STP (802.1D)',        tip: 'intg.stpVerTipStp',       scope: null }),
    'rstp':       Object.freeze({ label: 'RSTP (802.1w)',       tip: 'intg.stpVerTipRstp',      scope: null }),
    'mstp':       Object.freeze({ label: 'MSTP (802.1s)',       tip: 'intg.stpVerTipMstp',      scope: null }),
    'pvst':       Object.freeze({ label: 'PVST+ (Cisco)',       tip: 'intg.stpVerTipPvst',      scope: 'vlan1' }),
    'rapid-pvst': Object.freeze({ label: 'Rapid-PVST+ (Cisco)', tip: 'intg.stpVerTipRapidPvst', scope: 'vlan1' }),
    'mst':        Object.freeze({ label: 'MST (Cisco)',         tip: 'intg.stpVerTipMst',       scope: 'cist' }),
    'mistp':      Object.freeze({ label: 'MISTP (Cisco)',       tip: 'intg.stpVerTipMistp',     scope: null }),
    'mistp-pvst': Object.freeze({ label: 'MISTP-PVST+ (Cisco)', tip: 'intg.stpVerTipMistp',     scope: null }),
    // Aruba CX (AOS-CX): la modalita' si riconosce dai ruoli di porta della CIST (v. drivers/snmp.js `_extractArubaStp`).
    // In MSTP la tabella standard e' la CIST (misurato sul banco il 12/11/2026, coincide con la console); in RPVST
    // l'albero si legge VLAN per VLAN dalla MIB dell'Aruba.
    'aruba-mstp':  Object.freeze({ label: 'MSTP (Aruba)',  tip: 'intg.stpVerTipArubaMstp',  scope: 'cist' }),
    'aruba-rpvst': Object.freeze({ label: 'RPVST (Aruba)', tip: 'intg.stpVerTipArubaRpvst', scope: 'perVlan' }),
  });

  // Da dove viene la lettura: una frase per fonte (la stessa che il driver scrive in `source`).
  const STP_MODE_SOURCES = Object.freeze({
    standard: 'intg.stpVerSrcStandard',
    cisco:    'intg.stpVerSrcCisco',
    aruba:    'intg.stpVerSrcAruba',
  });

  // L'ambito: etichetta (titolo della scheda, suggerimento del LED) e frase che lo spiega.
  const STP_SCOPES = Object.freeze({
    default: Object.freeze({ label: 'intg.stpScope',      tip: 'intg.stpScopeTip' }),
    vlan1:   Object.freeze({ label: 'intg.stpScopeVlan1', tip: 'intg.stpScopeTipVlan1' }),
    cist:    Object.freeze({ label: 'intg.stpScopeCist',  tip: 'intg.stpScopeTipCist' }),
    perVlan: Object.freeze({ label: 'intg.stpScopePerVlan', tip: 'intg.stpScopeTipPerVlan' }),
  });

  // Perche' una porta non inoltra, quando non e' un blocco ordinario (Aruba RPVST: protezioni dello spanning-tree).
  const STP_BLOCK_REASONS = Object.freeze({
    bpduError: 'intg.stpWhyBpduError',
    loopInconsistent: 'intg.stpWhyLoopInconsistent',
    pvidInconsistent: 'intg.stpWhyPvidInconsistent',
    rootGuard: 'intg.stpWhyRootGuard',
  });

  /** La versione letta, descritta: `{ mode, label, tip, src }` (chiavi i18n in tip/src), o null = «non letta». */
  function stpModeInfo(stpMode) {
    if (!stpMode || typeof stpMode !== 'object') return null;
    const m = Object.prototype.hasOwnProperty.call(STP_MODES, stpMode.mode) ? STP_MODES[stpMode.mode] : null;
    const src = Object.prototype.hasOwnProperty.call(STP_MODE_SOURCES, stpMode.source) ? STP_MODE_SOURCES[stpMode.source] : null;
    if (!m || !src) return null;
    return { mode: stpMode.mode, label: m.label, tip: m.tip, src };
  }

  /** L'ambito della lettura dell'albero: `{ key, label, tip }` (chiavi i18n). Senza versione nota: l'albero predefinito. */
  function stpScope(stpMode) {
    const info = stpModeInfo(stpMode);
    const key = (info && STP_MODES[info.mode].scope) || 'default';
    return { key, label: STP_SCOPES[key].label, tip: STP_SCOPES[key].tip };
  }

  /** La chiave i18n della ragione di un blocco di protezione, o null (blocco ordinario o ragione sconosciuta). */
  function stpBlockReasonKey(reason) {
    return Object.prototype.hasOwnProperty.call(STP_BLOCK_REASONS, reason) ? STP_BLOCK_REASONS[reason] : null;
  }

  return { STP_MODES, STP_MODE_SOURCES, STP_SCOPES, STP_BLOCK_REASONS, stpModeInfo, stpScope, stpBlockReasonKey };
});

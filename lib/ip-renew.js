// ============================================================
// IL CAMBIO DI IP di un apparato che la rete ha ritrovato altrove (UMD-lite, browser + Node · puro · vendor-neutral)
// ============================================================
// «Questo MAC, documentato a 10.0.0.50, adesso risponde a 10.0.0.77»: tre strade lo applicano al documento e prima avevano ciascuna la sua copia
// del blocco che scrive —
//   · il bottone «Applica» di una riga della Verifica (src/app-drift.js, `driftApplyIpChange`),
//   · il rinnovo automatico «segui il dispositivo» (`_driftAutoRenewIps`),
//   · l'approvazione di una proposta del giro automatico sul server (src/app-automation.js).
// La regola sta qui, una volta. Il manual-first resta intero: un IP fissato a mano (`ipManual`) non si cambia senza una decisione esplicita
// (`allowManual`), l'host SNMP (`integration.host`) segue SOLO se era l'IP vecchio o vuoto e non e' stato fissato a mano (`hostManual`), e una
// proposta si applica solo se la sua PRECONDIZIONE e' ancora vera (l'apparato c'e', ha ancora l'IP vecchio, il nuovo non e' di un altro).
// Gli indirizzi si confrontano per IDENTITA' (`addrKey`, lib/cidr.js), mai per stringa: `addrKey` si passa da fuori perche' nel browser
// cidr.js e' uno <script> e importarlo qui lo ri-bundlerebbe (regola del ponte, test/bundle-architecture.test.js).
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, { ipRenew: api });
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
  const _isIpv4 = (s) => { const m = IPV4.exec(String(s == null ? '' : s).trim()); return !!m && m.slice(1).every(o => Number(o) <= 255); };
  const _same = (key, a, b) => key(String(a == null ? '' : a)) === key(String(b == null ? '' : b));

  // Scrive il cambio sul nodo. Ritorna true se ha scritto.
  function applyIpChange(node, oldIp, newIp) {
    if (!node || !newIp) return false;
    node.ip = newIp;
    node.ipManual = false;                       // ora deriva dalla rete (verificata)
    if (!node.integration) node.integration = {};
    const ih = String(node.integration.host || '').trim();
    if (!node.integration.hostManual && (!ih || ih === String(oldIp || '').trim())) node.integration.host = newIp;
    return true;
  }

  // La proposta {patch:{oldIp,newIp}, precondition:{nodeId,ip}} si puo' applicare ADESSO al documento `state`?
  // → { ok:true, node } oppure { ok:false, reason: 'bad' | 'node-missing' | 'ip-changed' | 'ip-taken' | 'manual' }.
  function checkProposal(state, item, opts) {
    opts = opts || {};
    const key = opts.addrKey || ((x) => String(x).trim());
    const patch = item && item.patch, pre = item && item.precondition;
    if (!patch || !pre || !pre.nodeId || !_isIpv4(patch.newIp) || !pre.ip) return { ok: false, reason: 'bad' };
    const nodes = (state && Array.isArray(state.nodes)) ? state.nodes : [];
    const node = nodes.find(n => n && n.id === pre.nodeId);
    if (!node) return { ok: false, reason: 'node-missing' };
    if (!_same(key, node.ip, pre.ip)) return { ok: false, reason: 'ip-changed' };
    if (nodes.some(n => n && n.id !== node.id && n.ip && _same(key, n.ip, patch.newIp))) return { ok: false, reason: 'ip-taken' };
    if (node.ipManual && !opts.allowManual) return { ok: false, reason: 'manual' };
    return { ok: true, node };
  }

  return { applyIpChange, checkProposal };
});

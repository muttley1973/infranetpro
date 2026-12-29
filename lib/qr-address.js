// ============================================================
// QR-ADDRESS — l'«indirizzo per i QR» di un'installazione (UMD-lite, browser + Node · puro)
// ------------------------------------------------------------
// È l'indirizzo che il telefono apre inquadrando un QR: `http://nome:porta`, `http://192.168.1.50:8421` o `https://…`. Ogni installazione
// scrive il suo (Impostazioni › Telefono); niente è fisso nel codice. InfraNet non crea nomi DNS: dice solo quando quello scritto, con ogni
// probabilità, dal telefono non funzionerà o non durerà.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const _IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

  /**
   * @param {unknown} v
   * @returns {{ ok: boolean, value: string, warnings: string[] }} `value` = l'indirizzo senza barra finale. Vuoto è valido (nessun QR).
   * Avvisi: `loopback` (il telefono chiamerebbe sé stesso) · `local` (un nome `.local`, che molti Android non risolvono) · `ip` (deve restare fisso).
   */
  function checkQrAddress(v) {
    const raw = typeof v === 'string' ? v.trim() : '';
    if (!raw) return { ok: true, value: '', warnings: [] };
    const bad = { ok: false, value: raw, warnings: [] };
    if (raw.length > 200 || /[\s\\"'<>]/.test(raw) || !/^https?:\/\//i.test(raw)) return bad;
    let u;
    try { u = new URL(raw); } catch (_) { return bad; }
    if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== '')) return bad;
    const host = u.hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
    if (!host) return bad;
    const warnings = [];
    const v4 = _IPV4.exec(host);
    if (host === 'localhost' || host === '::1' || host === '0.0.0.0' || host === '::' || (v4 && v4[1] === '127')) warnings.push('loopback');
    else if (/\.local\.?$/.test(host)) warnings.push('local');
    else if (v4 || host.includes(':')) warnings.push('ip');
    return { ok: true, value: u.protocol + '//' + u.host, warnings };
  }

  return { checkQrAddress };
});

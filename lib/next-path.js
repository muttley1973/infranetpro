// ============================================================
// NEXT-PATH — dove tornare dopo l'accesso (UMD-lite, browser + Node · puro).
// Lo usano il server (auth.js, server/oidc.js) e la pagina di accesso (login.html): la regola è una sola.
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Solo le PAGINE di questa installazione, per elenco: l'applicazione, la pagina per telefono (`/m`), il collegamento di un QR (`/q/…`) e il manuale.
  // Un «next» che porta altrove farebbe della pagina di accesso un rimbalzo verso siti altrui, e uno che porta a un file o a
  // un indirizzo che non esiste lascerebbe chi entra davanti a un errore. Una pagina nuova si aggiunge qui.
  const PAGE = /^\/($|\?|m($|\?)|q\/|manual\/)/;
  // Niente spazi, barre rovesciate o virgolette: il browser li rilegge in modi che cambiano destinazione.
  const SAFE = /^\/[A-Za-z0-9._~/?&=%+-]*$/;

  /** La pagina a cui tornare, o `/` se la richiesta non è una pagina di InfraNet. @param {unknown} v @returns {string} */
  function safeNextPath(v) {
    if (typeof v !== 'string' || v.length > 512 || !PAGE.test(v) || !SAFE.test(v)) return '/';
    return v;
  }

  return { safeNextPath };
});

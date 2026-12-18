// ============================================================
// PERMESSI — il registro delle capacità per ruolo (UMD-lite, browser + Node · puro · vendor-neutral)
// ============================================================
// Una CAPACITÀ è un'azione con un nome («automation.approve»). Il registro dice, per ogni ruolo, se la può fare.
// Oggi ci sono solo le quattro dell'automazione sul server:
//   · automation.view       vedere lo stato del giro automatico, l'ultimo esito, la coda delle proposte
//   · automation.configure  accendere/spegnere, frequenza, fasce orarie, reti da scansionare
//   · automation.run        «Esegui ora»
//   · automation.approve    approvare o rifiutare una proposta (SCRIVE nel documento, quindi la più delicata)
// Valori iniziali: SOLO l'amministratore. Aprirne una a un altro ruolo è una riga qui, con il suo test.
//
// ⚠️ DEFAULT-DENY, come `lib/viewer-lock.js` (che elenca le azioni CONSENTITE, mai i divieti): una capacità che il
// registro non conosce, un ruolo che non conosce, un ruolo che il registro dimentica per quella voce, nessun utente → NO.
// Una voce nuova nasce chiusa; sbagliare in questo verso costa un bottone spento di troppo, nell'altro un account che
// scrive dove non doveva.
//
// Il TECNICO è l'unico ruolo con un perimetro (`editProjects`: i progetti che gli sono assegnati, auth.js). Anche se il
// registro gli concedesse una capacità, vale SOLO sul progetto assegnato, e senza progetto nel contesto non si può
// sapere: NO.
//
// I ruoli sono quelli di auth.js (`userRoles`): un test li tiene uguali. La guardia vera è sul SERVER (`requireCap` in
// auth.js); nel client `can()` serve solo a nascondere i controlli.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, { permCan: api.can });
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const ROLES = Object.freeze(['admin', 'technician', 'viewer']);

  const _row = (admin, technician, viewer) => Object.freeze({ admin, technician, viewer });
  const CAPABILITIES = Object.freeze({
    'automation.view':      _row(true, false, false),
    'automation.configure': _row(true, false, false),
    'automation.run':       _row(true, false, false),
    'automation.approve':   _row(true, false, false),
  });

  const _has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const _known = (cap, registry) => typeof cap === 'string' && _has(registry || CAPABILITIES, cap);

  // `registry` è iniettabile SOLO per provare le regole (un registro più aperto di quello vero).
  function can(user, cap, ctx, registry) {
    const reg = registry || CAPABILITIES;
    if (!user || typeof user !== 'object') return false;
    if (!_known(cap, reg)) return false;
    const role = user.role;
    if (typeof role !== 'string' || !ROLES.includes(role)) return false;
    const row = reg[cap];
    if (!_has(row, role) || row[role] !== true) return false;
    if (role === 'technician') {
      const pid = Number(ctx && ctx.projectId);
      if (!Number.isInteger(pid) || pid <= 0) return false;
      return Array.isArray(user.editProjects) && user.editProjects.some(p => Number(p) === pid);
    }
    return true;
  }

  return { ROLES, CAPABILITIES, can, isKnownCapability: (cap) => _known(cap) };
});

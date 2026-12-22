// ============================================================
// PERMESSI — il registro delle capacità per ruolo (UMD-lite, browser + Node · puro · vendor-neutral)
// ============================================================
// Una CAPACITÀ è un'azione con un nome («automation.approve»). Il registro dice, per ogni ruolo, se la può fare.
// Oggi ci sono quelle dell'automazione sul server e quelle di base del progetto (in fondo a questo commento):
//   · automation.view       vedere lo stato del giro automatico, l'ultimo esito, la coda delle proposte
//   · automation.configure  accendere/spegnere, frequenza, fasce orarie, reti da scansionare
//   · automation.run        «Esegui ora»
//   · automation.approve    approvare o rifiutare una proposta (SCRIVE nel documento, quindi la più delicata)
//   PROGETTO   project.create · project.copy · project.delete · project.save (salvare per intero, anche rinominare) · project.inventory
//   STORIA     history.view · history.write (punti di ripristino e registrazioni) · history.delete
//   RETE       network.poll (Scopri, Verifica, letture SNMP) · network.tools (ping, traceroute, DNS) · network.netbox (importare da NetBox)
//   USCITA     export.pdf (PDF e etichette)
//   SEDI       organization.edit
// Valori iniziali: SOLO l'amministratore, tranne l'inventario che il tecnico ha sempre avuto. Aprirne una a un altro ruolo è una riga qui, con il suo test.
//
// Il TECNICO DI FIDUCIA: l'amministratore può accendere al tecnico quasi tutte le voci (tabella in Impostazioni › Permessi). Le credenziali
// restano protette comunque: al tecnico la pagina non le mostra, e il salvataggio per intero le rimette al loro posto (server/secret-keep.js).
// Il VISUALIZZATORE non scrive mai (la pagina intera è in sola lettura): le voci nuove sono BLOCCATE spente per lui (`LOCKED`).
// Le voci GLOBALI non hanno un progetto nell'indirizzo (creare, rete, uscita, sedi): al tecnico valgono se ha almeno un progetto assegnato.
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
    'project.create':       _row(true, false, false),
    'project.copy':         _row(true, false, false),
    'project.delete':       _row(true, false, false),
    'project.save':         _row(true, false, false),
    'project.inventory':    _row(true, true, false),
    'history.view':         _row(true, false, false),
    'history.write':        _row(true, false, false),
    'history.delete':       _row(true, false, false),
    'network.poll':         _row(true, false, false),
    'network.tools':        _row(true, false, false),
    'network.netbox':       _row(true, false, false),
    'export.pdf':           _row(true, false, false),
    'organization.edit':    _row(true, false, false),
    'devicebackup.run':     _row(true, false, false),
  });
  // Le caselle che restano spente qualunque cosa dica il registro o un file scritto a mano: il visualizzatore non scrive, non scopre, non esporta.
  const _NEW = Object.keys(CAPABILITIES).filter((k) => !k.startsWith('automation.'));
  const LOCKED = Object.freeze(Object.fromEntries(_NEW.map((k) => [k, Object.freeze({ viewer: true })])));
  const isLocked = (cap, role) => Object.prototype.hasOwnProperty.call(LOCKED, cap) && LOCKED[cap][role] === true;
  // Voci senza progetto nell'indirizzo: per il tecnico basta avere un progetto assegnato.
  const GLOBAL = Object.freeze(['project.create', 'network.poll', 'network.tools', 'network.netbox', 'export.pdf', 'organization.edit']);

  // Solo la PAGINA: /api/auth/me dice quali valori valgono davvero (le scelte dell'amministratore) e la pagina li ricorda qui.
  // I cancelli del server passano sempre il registro esplicito.
  let _effective = null;
  function setEffective(reg) { _effective = (reg && typeof reg === 'object') ? reg : null; }

  const _has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);
  const _known = (cap, registry) => typeof cap === 'string' && _has(registry || CAPABILITIES, cap);

  // `registry` è iniettabile SOLO per provare le regole (un registro più aperto di quello vero).
  function can(user, cap, ctx, registry) {
    const reg = registry || _effective || CAPABILITIES;
    if (!user || typeof user !== 'object') return false;
    if (!_known(cap, reg)) return false;
    const role = user.role;
    if (typeof role !== 'string' || !ROLES.includes(role)) return false;
    if (isLocked(cap, role)) return false;
    const row = reg[cap];
    if (!_has(row, role) || row[role] !== true) return false;
    if (role === 'technician') {
      if (GLOBAL.includes(cap)) return Array.isArray(user.editProjects) && user.editProjects.length > 0;
      const pid = Number(ctx && ctx.projectId);
      if (!Number.isInteger(pid) || pid <= 0) return false;
      return Array.isArray(user.editProjects) && user.editProjects.some(p => Number(p) === pid);
    }
    return true;
  }

  return { ROLES, CAPABILITIES, LOCKED, GLOBAL, isLocked, setEffective, can, isKnownCapability: (cap) => _known(cap) };
});

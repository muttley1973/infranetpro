'use strict';
// ============================================================
// PERMESSI — le scelte dell'amministratore sopra i valori iniziali del registro (lib/permissions.js). Puro, solo Node.
// ============================================================
// Il registro dice i valori INIZIALI; la tabella delle Impostazioni › Permessi ne cambia alcuni. Si salvano solo le DIFFERENZE dal registro
// (`{ 'automation.run': { technician: true } }`): se un domani un valore iniziale cambia, chi non l'ha toccato lo segue.
//
// Regole che non si piegano:
//   • la colonna dell'AMMINISTRATORE non si cambia mai (un amministratore non può chiudersi fuori da sé);
//   • una capacità o un ruolo che il registro non conosce è ignorato (default-deny: le scelte non possono INVENTARE voci);
//   • solo valori booleani;
//   • le caselle BLOCCATE del registro (`LOCKED`: il visualizzatore non scrive) restano spente: una scelta su di loro si ignora, anche se il file è scritto a mano;
//   • restano valide tutte le altre regole di `can()`: il tecnico vale comunque solo sui progetti assegnati.
const { isLocked } = require('./permissions.js');
const ROLES_EDITABLE = Object.freeze(['technician', 'viewer']);
const _has = (o, k) => !!o && Object.prototype.hasOwnProperty.call(o, k);

/** Dalle scelte grezze (file, form) a quelle valide e minime: solo caps e ruoli noti, solo booleani, solo ciò che DIFFERISCE dal registro. */
function normalize(raw, base) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const cap of Object.keys(base)) {
    if (!_has(raw, cap) || !raw[cap] || typeof raw[cap] !== 'object') continue;
    for (const role of ROLES_EDITABLE) {
      if (!_has(raw[cap], role) || typeof raw[cap][role] !== 'boolean') continue;
      if (isLocked(cap, role)) continue;
      if (raw[cap][role] === (base[cap][role] === true)) continue;
      (out[cap] || (out[cap] = {}))[role] = raw[cap][role];
    }
  }
  return out;
}

/** Il registro EFFETTIVO: una copia congelata di `base` con le scelte sopra. Da passare come 4° argomento di `permissions.can`. */
function effective(base, overrides) {
  const ov = normalize(overrides, base);
  const reg = {};
  for (const cap of Object.keys(base)) {
    const row = Object.assign({}, base[cap]);
    for (const role of ROLES_EDITABLE) if (_has(ov[cap], role)) row[role] = ov[cap][role];
    for (const role of ROLES_EDITABLE) if (isLocked(cap, role)) row[role] = false;
    reg[cap] = Object.freeze(row);
  }
  return Object.freeze(reg);
}

/** Cosa cambia passando da `prev` a `next` (entrambi già normalizzati): righe «cap:ruolo:on|off» per il registro. */
function diff(prev, next, base) {
  const out = [];
  const e0 = effective(base, prev), e1 = effective(base, next);
  for (const cap of Object.keys(base)) for (const role of ROLES_EDITABLE) if (e0[cap][role] !== e1[cap][role]) out.push(cap + ':' + role + ':' + (e1[cap][role] ? 'on' : 'off'));
  return out;
}

module.exports = { normalize, effective, diff, ROLES_EDITABLE };

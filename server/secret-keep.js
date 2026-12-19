'use strict';
// ============================================================
//  server/secret-keep.js — le credenziali non passano dalla mano di chi non è amministratore
// ============================================================
// Un tecnico di fiducia può avere il permesso di SALVARE il progetto per intero (Impostazioni › Permessi). Ma la sua pagina non vede le
// credenziali SNMP (`redactSecretBag`, SEC-M1): se il salvataggio le prendesse dalla pagina, le cancellerebbe tutte. Qui si fa il contrario:
// quello che arriva dal tecnico NON decide mai una credenziale — per ogni apparato (e VM) che esiste già, i campi segreti tornano quelli
// del documento salvato; per uno nuovo restano vuoti. Cambiare una credenziale è dell'amministratore, sempre, qualunque permesso abbia il tecnico.
// Si lavora sul documento in arrivo (lo modifica). Le forme sono quelle di `redactSecretBag`: `node.integration`, `node.snmp`, e le stesse sulle VM.
const { secretFields } = require('../lib/project-format');
const { stripRefCreds } = require('../lib/backup-ref');
const { snmpTargetHost } = require('../lib/snmp-target');

const BAGS = ['integration', 'snmp'];
const _rec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function _byId(list) {
  const m = new Map();
  if (Array.isArray(list)) for (const x of list) if (_rec(x) && x.id != null) m.set(String(x.id), x);
  return m;
}

// A CHI andrebbe la credenziale: l'indirizzo SNMP dell'apparato (`integration.host`, poi `ip`) e quello del vecchio sacchetto `snmp`.
// Se il tecnico cambia l'indirizzo, la credenziale salvata NON lo segue: la Verifica dell'amministratore la spedirebbe a chi ha scelto lui l'indirizzo.
const _target = (item) => [snmpTargetHost(item), String(item && _rec(item.snmp) ? item.snmp.host || '' : '').trim()].join('|').toLowerCase();

function _keepBags(storedItem, incoming, fields) {
  _keepBagsInner(storedItem, incoming, fields);
  // Indirizzo cambiato rispetto al documento salvato → nessuna credenziale ereditata: restano vuote, le rimette l'amministratore.
  if (storedItem && _target(storedItem) !== _target(incoming)) {
    for (const bag of BAGS) if (_rec(incoming[bag])) for (const f of fields) if (Object.prototype.hasOwnProperty.call(incoming[bag], f)) incoming[bag][f] = '';
  }
}

function _keepBagsInner(storedItem, incoming, fields) {
  for (const bag of BAGS) {
    const had = storedItem && _rec(storedItem[bag]) ? storedItem[bag] : null;
    if (!_rec(incoming[bag])) {
      if (had) incoming[bag] = structuredClone(had);   // chi non vede la configurazione non può nemmeno toglierla
      continue;
    }
    for (const f of fields) {
      if (had && Object.prototype.hasOwnProperty.call(had, f)) incoming[bag][f] = had[f];
      else if (Object.prototype.hasOwnProperty.call(incoming[bag], f)) incoming[bag][f] = '';
    }
  }
}

// L'indirizzo di gestione con credenziali dentro («https://utente:password@host») arriva al tecnico SENZA: se lo rimanda com'e', torna quello
// salvato; se l'ha cambiato, vale il suo (e le credenziali di prima non le conosce, quindi non le porta).
function _keepUrl(stored, incoming) {
  const had = stored && typeof stored.mgmtUrl === 'string' ? stored.mgmtUrl : null;
  if (had && incoming.mgmtUrl === stripRefCreds(had)) incoming.mgmtUrl = had;
}

/** `stored` = lo stato salvato (o null per un progetto nuovo), `incoming` = quello che il non-amministratore manda. Ritorna `incoming`. */
function keepSecrets(stored, incoming) {
  if (!_rec(incoming) || !Array.isArray(incoming.nodes)) return incoming;
  const fields = secretFields();
  const old = _byId(stored && stored.nodes);
  for (const n of incoming.nodes) {
    if (!_rec(n)) continue;
    const prev = n.id != null ? old.get(String(n.id)) : null;
    _keepBags(prev, n, fields);
    _keepUrl(prev, n);
    if (Array.isArray(n.vms)) {
      const oldVms = _byId(prev && prev.vms);
      for (const vm of n.vms) if (_rec(vm)) { const was = vm.id != null ? oldVms.get(String(vm.id)) : null; _keepBags(was, vm, fields); _keepUrl(was, vm); }
    }
  }
  return incoming;
}

module.exports = { keepSecrets };

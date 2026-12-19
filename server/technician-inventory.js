'use strict';
const { isDeepStrictEqual } = require('node:util');
const { isSafeId } = require('../lib/id-safety');
const { mergeNodeIdSeq, nodeIdMax } = require('../lib/node-ids');
const { fieldsOfClass } = require('../lib/project-schema');
const { redactSecretBag } = require('../lib/project-format');
const { stripRefCreds } = require('../lib/backup-ref');
const reserved = new Set(['__proto__', 'prototype', 'constructor']);

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const denied = message => { throw Object.assign(new Error(message), { status: 403 }); };
const invalid = () => { throw Object.assign(new Error('Inventario non valido'), { status: 400 }); };
const validKey = key => isSafeId(key) && !reserved.has(key) && !Object.hasOwn(Object.prototype, key);

function checkDataKeys(value, depth = 0) {
  if (!value || typeof value !== 'object') return;
  if (depth > 40) invalid();
  for (const [k, child] of Object.entries(value)) {
    if (reserved.has(k)) invalid();
    checkDataKeys(child, depth + 1);
  }
}

function checkRows(rows) {
  if (!Array.isArray(rows)) invalid();
  const seen = new Set();
  for (const row of rows) {
    if (!record(row) || !validKey(row.id) || seen.has(row.id)) invalid();
    seen.add(row.id);
  }
}

// Credentials stay on the server. Compare against exactly the view the technician
// received, then reattach the original configuration by stable node / VM id.
function keepIntegration(row, old) {
  // l'indirizzo con credenziali arriva al tecnico senza: se torna uguale, resta quello salvato
  if (typeof old?.mgmtUrl === 'string' && row.mgmtUrl === stripRefCreds(old.mgmtUrl)) row.mgmtUrl = old.mgmtUrl;
  for (const key of ['integration', 'snmp']) {
    const stored = old?.[key];
    const visible = stored && structuredClone(stored);
    redactSecretBag(visible);
    if (visible && key === 'integration' && !Array.isArray(row.nics)) {
      for (const field of ['port', 'timeout', 'retries', 'interval']) {
        const value = visible[field];
        if (typeof value === 'string' && /^\s*-?\d{1,15}(\.\d{1,6})?\s*$/.test(value)) visible[field] = Number(value);
        else if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) delete visible[field];
      }
    }
    if (!isDeepStrictEqual(row[key], visible)) denied('La configurazione SNMP richiede un amministratore');
    if (stored) {
      if (row.ip !== old.ip || row.hostname !== old.hostname)
        denied('Per cambiare la destinazione di un apparato gestito serve un amministratore');
      row[key] = stored;
    }
  }
}

// Un apparato (o una VM) e' GESTITO se porta una configurazione di gestione: toglierlo dall'inventario butterebbe la sua community SNMP, che
// solo un amministratore sa rimettere. Quindi non si toglie, come non si cambia (v. keepIntegration).
const managed = (o) => !!(o && (o.integration || o.snmp));

function keepManagedRows(oldNodes, nodes) {
  const kept = new Map(nodes.map(n => [n.id, n]));
  for (const [id, old] of oldNodes) {
    const now = kept.get(id);
    if (!now) {
      if (managed(old) || (old.vms || []).some(managed)) denied('Togliere un apparato gestito richiede un amministratore');
      continue;
    }
    const present = new Set((now.vms || []).map(vm => vm.id));
    if ((old.vms || []).some(vm => managed(vm) && !present.has(vm.id))) denied('Togliere una VM gestita richiede un amministratore');
  }
}

function mergeInventory(state, data) {
  if (!record(state)) state = {};
  if (!record(data) || Object.keys(data).some(k => !['nodes','racks','links','ports','idSeq','currentRack','lagGroups','lagModes'].includes(k))) invalid();
  checkDataKeys(data);
  for (const key of ['nodes', 'racks', 'links']) checkRows(data[key]);
  if (data.links.some(l => !validKey(l.src) || !validKey(l.dst))) invalid();
  if (data.currentRack !== undefined && !data.racks.some(r => r.id === data.currentRack)) invalid();
  if (!record(data.ports) || Object.entries(data.ports).some(([id, port]) => !validKey(id) || !record(port))) invalid();
  const oldNodes = new Map((state.nodes || []).map(n => [n.id, n]));
  const measured = fieldsOfClass('node', 'measure');
  keepManagedRows(oldNodes, data.nodes);
  // Le misure di una PORTA sono del lettore, come quelle di un apparato: tornano quelle del server, mai quelle del corpo.
  const portMeasured = fieldsOfClass('port', 'measure');
  for (const [pid, port] of Object.entries(data.ports)) {
    const old = record(state.ports) && record(state.ports[pid]) ? state.ports[pid] : null;
    for (const k of portMeasured) {
      if (old && Object.hasOwn(old, k)) port[k] = old[k]; else delete port[k];
    }
  }
  for (const node of data.nodes) {
    const old = oldNodes.get(node.id);
    if (typeof node.type !== 'string' || !validKey(node.type)) invalid();
    keepIntegration(node, old);
    // The properties UI reads spec through a proxy ahead of the raw node.
    if (node.spec && (!record(node.spec) || ['integration','snmp','ip','hostname','id','type'].some(k => Object.hasOwn(node.spec, k)))) invalid();
    for (const k of measured) {
      if (old && Object.hasOwn(old, k)) node[k] = old[k]; else delete node[k];
    }
    if (node.vms !== undefined) {
      checkRows(node.vms);
      const previous = new Map((old?.vms || []).map(vm => [vm.id, vm]));
      for (const vm of node.vms) {
        const prior = previous.get(vm.id);
        keepIntegration(vm, prior);
        if ((prior?.integration || prior?.snmp) && !isDeepStrictEqual(vm.nics, prior.nics))
          denied('Le interfacce di una VM gestita richiedono un amministratore');
      }
    }
  }
  for (const key of ['lagGroups','lagModes']) if (data[key] !== undefined && !record(data[key])) invalid();
  return { ...state, ...data, idSeq: mergeNodeIdSeq(state.idSeq, mergeNodeIdSeq(data.idSeq, nodeIdMax(data.nodes))) };
}
module.exports = { mergeInventory };

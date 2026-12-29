'use strict';
// ============================================================
//  QR-STORE — i codici dei QR stampati (un file per progetto, FUORI dal documento)
// ============================================================
// Un adesivo resta attaccato per anni: il suo codice non può stare nel documento, che si ripristina (Time Machine, «Salva lo stesso»)
// e si duplica. Sta in `<progetti>/<id>.qr.json`: entra nel backup dell'installazione con il progetto, se ne va con il progetto, la
// copia non lo porta. Il codice è casuale: nel QR non ci sono né il numero del progetto (si riusa) né i nomi.
//
//  · rack  → { <rackId>: <codice> }                        stesso rack, stesso codice (ristampare non cambia l'adesivo);
//  · cavo  → { <codice>: { linkId, a, b } }                il codice vale per il cavo E i suoi due capi alla stampa: capi nuovi,
//                                                          codice nuovo (il vecchio adesivo non deve poter dire «ancora giusta»).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { PROJECTS_DIR, atomicWriteFile, readJsonWithBak, listProjects } = require('./projects-store');

// Senza i segni che si confondono a occhio (0/O, 1/I): il codice si legge anche stampato accanto al QR.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const LENGTH = 8;
const CODE = new RegExp('^[' + ALPHABET + ']{' + LENGTH + '}$');

const fileOf = (projectId) => path.join(PROJECTS_DIR, `${Number(projectId)}.qr.json`);

function _read(projectId) {
  const raw = readJsonWithBak(fileOf(projectId), { shape: 'object' }).value || {};
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  return { version: 1, racks: Object.assign(Object.create(null), obj(raw.racks)), cables: Object.assign(Object.create(null), obj(raw.cables)) };
}
function _write(projectId, data) {
  atomicWriteFile(fileOf(projectId), JSON.stringify(data, null, 2));
}
const _newCode = () => Array.from(crypto.randomBytes(LENGTH), (b) => ALPHABET[b & 31]).join('');
// I codici già dati, di tutti i progetti: si leggono una volta per giro, non a ogni codice nuovo.
function _taken() {
  const out = new Set();
  for (const p of listProjects()) {
    if (!fs.existsSync(fileOf(p.id))) continue;
    const data = _read(p.id);
    for (const c of Object.values(data.racks)) out.add(c);
    for (const c of Object.keys(data.cables)) out.add(c);
  }
  return out;
}
function _freshCode(taken) {
  for (;;) { const c = _newCode(); if (!taken.has(c)) { taken.add(c); return c; } }
}

/** Il codice del rack: quello di sempre, o uno nuovo. */
function rackCode(projectId, rackId) {
  const data = _read(projectId);
  if (CODE.test(String(data.racks[rackId] || ''))) return data.racks[rackId];
  const code = _freshCode(_taken());
  data.racks[rackId] = code;
  _write(projectId, data);
  return code;
}

const _ends = (a, b) => (a < b ? `${a}\n${b}` : `${b}\n${a}`);

/**
 * I codici di più cavi in un colpo (una sola scrittura). `cables` = [{ linkId, a, b }].
 * Stessi capi (in qualunque ordine) → stesso codice. Torna i codici nello stesso ordine.
 */
function cableCodes(projectId, cables) {
  const data = _read(projectId);
  const byEnds = new Map(Object.entries(data.cables).map(([code, c]) => [_ends(c.a, c.b), code]));
  let changed = false, taken = null;
  const out = cables.map(({ linkId, a, b }) => {
    const key = _ends(a, b);
    let code = byEnds.get(key);
    if (!code) {
      code = _freshCode(taken || (taken = _taken()));
      data.cables[code] = { linkId: String(linkId || ''), a, b };
      byEnds.set(key, code);
      changed = true;
    }
    return code;
  });
  if (changed) _write(projectId, data);
  return out;
}

/** A che cosa porta un codice: { projectId, kind: 'rack', rackId } · { projectId, kind: 'cable', linkId, a, b } · null. */
function resolve(code) {
  if (typeof code !== 'string' || !CODE.test(code)) return null;
  for (const p of listProjects()) {
    if (!fs.existsSync(fileOf(p.id))) continue;
    const data = _read(p.id);
    const rackId = Object.keys(data.racks).find((id) => data.racks[id] === code);
    if (rackId) return { projectId: p.id, kind: 'rack', rackId };
    const c = data.cables[code];
    if (c && c.a && c.b) return { projectId: p.id, kind: 'cable', linkId: c.linkId, a: c.a, b: c.b };
  }
  return null;
}

/** Il progetto è stato eliminato: i suoi adesivi non devono poter aprire il progetto che ne riuserà il numero. */
function dropProject(projectId) {
  for (const f of [fileOf(projectId), `${fileOf(projectId)}.bak`]) {
    try { fs.unlinkSync(f); } catch (e) { if (!e || e.code !== 'ENOENT') throw e; }
  }
}

module.exports = { rackCode, cableCodes, resolve, dropProject, fileOf, CODE };

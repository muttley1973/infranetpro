'use strict';
// ============================================================
//  server/qr-cables.js — il QR sulle etichette dei cavi (rete e alimentazione): l'indirizzo da stampare, riga per riga
// ============================================================
// I due capi di un cavo si leggono dal progetto SALVATO, non da ciò che manda il browser: il codice vale per quei capi, e il telefono
// leggerà quello stesso salvataggio. Il browser dice solo quali capi sta stampando: se non sono quelli salvati, l'etichetta direbbe una
// cosa e il QR un'altra, e si chiede di salvare prima.
const store = require('./qr-store');
const settings = require('./settings-store');
const { loadProject } = require('./projects-store');
const { cableList, powerEnds } = require('../lib/power-cable');

/**
 * @param {any[]} rows righe delle etichette (lib/cable-labels.js): `id` = id del cavo
 * @param {{ projectId?: number, ends?: [string, string, string][] }} req `ends` = [id cavo, capo, capo] come li vede il browser
 * @returns {{ rows: any[] } | { error: 'no-address' | 'project' | 'unsaved' }}
 */
function cableQrRows(rows, req) {
  const address = settings.getQrAddress();
  if (!address) return { error: 'no-address' };
  const p = req && Number.isInteger(req.projectId) && req.projectId > 0 ? loadProject(req.projectId) : null;
  if (!p) return { error: 'project' };
  const links = new Map(((p.state && p.state.links) || []).filter((l) => l && l.id).map((l) => [String(l.id), l]));
  const seen = new Map((Array.isArray(req.ends) ? req.ends : []).filter(Array.isArray).map((e) => [String(e[0]), e]));
  const cables = [];
  for (const row of rows) {
    const id = String((row && row.id) || '');
    const link = links.get(id), end = seen.get(id);
    if (!link || !link.src || !link.dst || !end || end[1] !== link.src || end[2] !== link.dst) return { error: 'unsaved' };
    cables.push({ linkId: id, a: String(link.src), b: String(link.dst) });
  }
  const codes = store.cableCodes(p.id, cables);
  return { rows: rows.map((row, i) => Object.assign({}, row, { qr: `${address}/q/${codes[i]}` })) };
}

/**
 * Lo stesso per i cavi di ALIMENTAZIONE. `req.power` = [id cavo, apparato che alimenta, presa n, apparato alimentato, ingresso n] come li
 * vede il browser; si confrontano per posto, non per id. Un cavo che nel salvataggio non è infilato in nessuna presa esce senza QR.
 * @returns {{ rows: any[] } | { error: 'no-address' | 'project' | 'unsaved' }}
 */
function powerQrRows(rows, req) {
  const address = settings.getQrAddress();
  if (!address) return { error: 'no-address' };
  const p = req && Number.isInteger(req.projectId) && req.projectId > 0 ? loadProject(req.projectId) : null;
  if (!p) return { error: 'project' };
  const cables = cableList(p.state || {});
  const seen = new Map((Array.isArray(req.power) ? req.power : []).filter(Array.isArray).map((e) => [String(e[0]), e]));
  const found = [];
  for (const row of rows) {
    const id = String((row && row.id) || '');
    const e = seen.get(id);
    if (!e) return { error: 'unsaved' };
    const cable = cables.find((c) => c.live && String(c.holderId) === String(e[1]) && c.outletIndex + 1 === e[2]
      && String(c.nodeId) === String(e[3]) && c.inletIndex + 1 === e[4]);
    if (!cable && !cables.some((c) => !c.live && c.id === id)) return { error: 'unsaved' };
    found.push(cable ? powerEnds(cable) : null);
  }
  const codes = store.powerCodes(p.id, found.filter(Boolean));
  let n = 0;
  return { rows: rows.map((row, i) => (found[i] ? Object.assign({}, row, { qr: `${address}/q/${codes[n++]}` }) : row)) };
}

module.exports = { cableQrRows, powerQrRows };

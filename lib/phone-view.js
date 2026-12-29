'use strict';
// ============================================================
// PHONE-VIEW — quello che il telefono riceve di un progetto (Node · puro · vendor-neutral)
// ============================================================
// Si compone SUL SERVER, per elenco: entra solo il campo nominato qui. Credenziali SNMP, indirizzi di gestione, note e tutto il
// resto del documento non escono nemmeno per l'amministratore. Le regole sono quelle di InfraNet, non copie: il percorso di un
// cavo (lib/cable-history.js), come si sa (lib/linkstate.js + lib/certainty.js), la porta libera (lib/spare-ports.js).
const { TYPES } = require('./type-catalog.js');
const { cablePath } = require('./cable-history.js');
const { linkState } = require('./linkstate.js');
const { certaintyOf } = require('./certainty.js');
const { portActiveFromRead } = require('./spare-ports.js');
const { panelNumberOffset } = require('./frontpanel.js');
const { nodeLabelParts } = require('./node-label.js');
const { radioLabelForPid, parseRadioPid } = require('./radio.js');
const { cableList, powerEnds, sameOutlet, sameInlet, samePowerEnds, describePowerEnds } = require('./power-cable.js');
const { buildPowerCableReport } = require('./power-cable-report.js');

const _s = (v) => (v == null ? '' : String(v)).trim();
const _vlan = (v) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 4094 ? n : null; };
const _type = (n) => (n && Object.prototype.hasOwnProperty.call(TYPES, n.type) ? TYPES[n.type] : {});
const _portCount = (n) => { const c = Number(n.ports !== undefined ? n.ports : _type(n).ports); return Number.isInteger(c) && c > 0 ? Math.min(c, 1024) : 0; };

/** La sala in cui sta un apparato (per un apparato a rack, quella del rack). */
function _roomOf(node, rooms, racksById) {
  let x = node.x, y = node.y;
  const rack = node.rackId ? racksById.get(node.rackId) : null;
  if ((x == null || y == null) && rack) { x = rack.x; y = rack.y; }
  if (x == null || y == null) return '';
  const room = rooms.find((r) => x >= r.x && x <= r.x + (r.w || 200) && y >= r.y && y <= r.y + (r.h || 200));
  return room ? _s(room.name) : '';
}

/** I tratti di cavo: un collegamento con `segments` (disegnato attraverso pannelli e prese) vale i suoi tratti. */
function _hops(links) {
  const out = [];
  for (const l of links) {
    if (!l) continue;
    const grade = certaintyOf('linkstate', linkState(l).certaintyKey).grade || '';
    const segs = Array.isArray(l.segments) ? l.segments.filter((s) => s && s.from && s.to) : [];
    for (const s of (segs.length ? segs : [{ from: l.src, to: l.dst }])) {
      const src = _s(s.from), dst = _s(s.to);
      if (src && dst) out.push({ src, dst, grade, wireless: !!l.wireless });
    }
  }
  return out;
}

/** @param {any} state lo stato di un progetto (`<id>.json` → `state`) */
/**
 * Che cosa dice il documento dei due capi di un adesivo di alimentazione. Solo ciò che è dichiarato: se la presa o l'ingresso ora sono
 * collegati altrove si dice dove, e le altre alimentazioni dello stesso apparato si elencano; non si dice mai che si può staccare.
 */
function powerAnswer(state, ends) {
  const st = state || {};
  const rows = new Map(buildPowerCableReport(st).rows.map((r) => [r.id, r]));
  const live = cableList(st).filter((c) => c.live);
  const find = (test) => live.find((c) => test(powerEnds(c)));
  const cable = find((e) => samePowerEnds(ends, e));
  const view = (c) => (c ? rows.get(c.id) || null : null);
  return {
    same: !!cable,
    printed: describePowerEnds(st, ends),
    cable: view(cable),
    atOutlet: cable ? null : view(find((e) => sameOutlet(ends.a, e.a))),
    atInlet: cable ? null : view(find((e) => sameInlet(ends.b, e.b))),
    others: live.filter((c) => String(c.nodeId) === ends.b.nodeId && c !== cable).map(view),
  };
}

function buildPhoneView(state) {
  const st = (state && typeof state === 'object') ? state : {};
  const all = (Array.isArray(st.nodes) ? st.nodes : []).filter((n) => n && n.id);
  const rooms = all.filter((n) => n.type === 'room');
  const devices = all.filter((n) => n.type !== 'room' && !_type(n).isStructural);
  const byId = new Map(devices.map((n) => [n.id, n]));
  const racks = (Array.isArray(st.racks) ? st.racks : []).filter((r) => r && r.id);
  const racksById = new Map(racks.map((r) => [r.id, r]));
  const rawPorts = (st.ports && typeof st.ports === 'object') ? st.ports : {};
  const hops = _hops(Array.isArray(st.links) ? st.links : []);

  // porta → apparato: l'id dell'apparato può contenere trattini, vince il prefisso più lungo che esiste
  const nodeOf = (pid) => {
    for (let cut = pid.lastIndexOf('-'); cut > 0; cut = pid.lastIndexOf('-', cut - 1)) {
      const n = byId.get(pid.slice(0, cut));
      if (n) return n;
    }
    return null;
  };
  // numerazione continua dei patch panel, come sull'etichetta
  const panels = {};
  for (const n of devices) {
    if (!_type(n).patchLike) continue;
    const fp = n.frontPanel || {};
    (panels[n.type] = panels[n.type] || {})[n.id] = { ports: _portCount(n), continueFrom: fp.ppContinueFrom || '', startNum: fp.ppStartNum };
  }
  const tagOf = (n, pid) => {
    const suffix = pid.slice(n.id.length + 1);
    if (parseRadioPid(pid)) return radioLabelForPid(n, pid) || suffix;
    const num = Number(suffix);
    if (_type(n).patchLike && Number.isInteger(num) && String(num) === suffix) return String(num + panelNumberOffset(n.id, panels[n.type]));
    return suffix;
  };

  const cabled = new Set();
  for (const h of hops) { cabled.add(h.src); cabled.add(h.dst); }

  const lagName = (gid) => { const g = gid && st.lagGroups ? st.lagGroups[gid] : null; return _s(g && typeof g === 'object' ? g.name : g); };
  const portOf = (n, pid) => {
    const p = rawPorts[pid] || {};
    const read = n.snmpStatus === 'ok';
    const out = { nid: n.id, tag: tagOf(n, pid) };
    if (_s(p.ifName)) out.ifn = _s(p.ifName);
    if (!cabled.has(pid)) {
      out.free = true;
      if (portActiveFromRead(read, p)) out.suspect = true;
    }
    if (_type(n).isActive) {
      const own = _vlan(p.vlanOvr);
      const seen = _vlan(p.vlan);
      if (own) { out.vlan = own; out.vg = 'declared'; }
      else if (seen) { out.vlan = seen; if (read) out.vg = 'measured'; }
      if (p.mode === 'trunk' || p.isTrunk) out.trunk = true;
    }
    const lag = lagName(p.lagGroup);
    if (lag) out.lag = lag;
    return out;
  };

  const nodes = {};
  const ports = {};
  for (const n of devices) {
    const def = _type(n);
    const own = [];
    for (let i = 1; i <= _portCount(n); i++) {
      const pid = `${n.id}-${i}`;
      if (rawPorts[pid] && rawPorts[pid].hidden) continue;
      ports[pid] = portOf(n, pid);
      own.push(pid);
    }
    const outlet = n.type === 'wallport';
    nodes[n.id] = {
      name: (outlet && _s(n.portId)) || nodeLabelParts(n, { typeName: def.name }).primary || n.id,
      type: _s(n.type), typeName: def.name || _s(n.type), icon: def.icon || 'fa-cube',
      active: !!def.isActive, outlet,
      rack: racksById.has(n.rackId) && def.isRack ? n.rackId : '', u: Number(n.rackU) || 0,
      room: _roomOf(n, rooms, racksById),
      ip: _s(n.ip), mac: _s(n.mac), host: _s(n.hostname),
      read: n.snmpStatus === 'ok',
      ports: own,
    };
  }
  // porte usate da un cavo ma fuori dalla numerazione (gestione, radio)
  for (const pid of cabled) {
    if (ports[pid]) continue;
    const n = nodeOf(pid);
    if (!n) continue;
    ports[pid] = portOf(n, pid);
    nodes[n.id].ports.push(pid);
  }

  // Un percorso per cavo intero, da un capo all'altro attraverso prese e pannelli; il grado è di ogni tratto.
  const known = hops.filter((h) => ports[h.src] && ports[h.dst]);
  const passes = (pid) => { const n = nodeOf(pid); return !!(n && _type(n).passThrough); };
  const pair = (a, b) => (a < b ? `${a}\n${b}` : `${b}\n${a}`);
  const hopByPair = new Map(known.map((h) => [pair(h.src, h.dst), h]));
  const seen = new Set();
  const cables = [];
  for (const h of known) {
    if (seen.has(h)) continue;
    const path = cablePath(known, h, passes);
    const run = [];
    for (let i = 0; i + 1 < path.length; i++) {
      const step = hopByPair.get(pair(path[i], path[i + 1]));
      if (step) seen.add(step);
      run.push(step ? { grade: step.grade, wireless: step.wireless } : { grade: '', wireless: false });
    }
    cables.push({ path, steps: run });
  }

  return {
    racks: racks.map((r) => ({ id: r.id, name: _s(r.name) || r.id })),
    nodes,
    ports,
    cables,
  };
}

module.exports = { buildPhoneView, powerAnswer, hopsOf: _hops };

'use strict';
// ============================================================
//  lib/api-shape.js — trasformazioni PURE state→DTO per la REST API v1.
//
//  Zero DOM, zero stato: solo funzioni pure (ADR D4) testabili con node --test.
//  Gira SOLO lato server (CommonJS). La forma pubblica usa una ALLOWLIST esplicita
//  dei campi: NON deve MAI esporre segreti (es. integration.community/credenziali).
//
//  La VLAN di un device è DERIVATA da IP↔subnet (state.ipam.vlans) riusando
//  lib/cidr.js — coerente con l'IPAM-lite per-VLAN già presente nell'app.
// ============================================================
const { _parseCidrInfo, _ipInCidr } = require('./cidr.js');
const { ipamByVidView } = require('./ipam-model.js');
const { vendorToNetworkOs } = require('./ansible-netos.js');
const { stripRefCreds } = require('./backup-ref.js');
const { hasSnmpTarget } = require('./snmp-target.js');
const { buildPowerCableReport } = require('./power-cable-report.js');
const { nodeIdOfPort, portSuffix } = require('./port-id.js');
const { _getLinkDrawEndpoints } = require('./link-model.js');
const { cableProof } = require('./proof.js');
const { radioLabelForPid } = require('./radio.js');
const { normalizeTransceiver } = require('./port-transceiver.js');

// Tipi puramente strutturali/di layout (TYPES[x].isStructural in src/app-types.js):
// non sono device di rete → esclusi dall'inventario. Oggi "room" (stanza) e
// "storey" (piano), i due contenitori disegnati: PIANO ⊃ STANZA ⊃ apparati.
// Tenuto come piccola denylist locale: i tipi strutturali sono rari e stabili,
// e la lib resta pura (TYPES è un modulo frontend, non importabile lato server).
// ⚠️ Questa lista e il catalogo del frontend sono la STESSA cosa scritta due
// volte, di proposito e con la ragione qui sopra — ma non a caso: le tiene
// insieme `test/layout-types-parity.test.js`, che va rosso se divergono.
const LAYOUT_TYPES = new Set(['room', 'storey']);

// Tipi passivi STRUTTURALI di pavimento (isFloor && isPassive && !hasIP nel catalogo
// src/app-types.js): la "presa a muro" (wallport) e il "quadro elettrico" (panelboard).
// Sono infrastruttura di cablaggio/elettrica dell'edificio, NON asset IT con identita'
// (niente IP/MAC/brand/modello): vanno ESCLUSI dal Registro asset (ISO 27001 A.5.9 =
// inventario di ASSET). NB: i patch panel / passacavi / pannelli ciechi sono elementi
// RACK (compaiono nell'elevation, hanno collocazione) e NON sono qui: restano nel
// registro. Denylist locale come LAYOUT_TYPES (TYPES e' un modulo frontend, non
// importabile lato server); un nuovo tipo floor-passivo-senza-IP va aggiunto qui.
const STRUCTURAL_CABLING_TYPES = new Set(['wallport', 'panelboard']);

// True se il tipo (o il DTO device) e' cablaggio strutturale da NON documentare come asset.
function isStructuralCabling(typeOrDev) {
  const type = typeof typeOrDev === 'string' ? typeOrDev : (typeOrDev && typeOrDev.type);
  return STRUCTURAL_CABLING_TYPES.has(type);
}

// IP canonico di un nodo: campo esplicito, poi host dell'integrazione SNMP.
function _ipOf(node) {
  if (!node) return '';
  return (node.ip || (node.integration && node.integration.host) || '').toString().trim();
}

// Rimuove eventuali credenziali (`user:pass@` / `user@`) dall'AUTORITÀ di un URL.
// L'URL di gestione è "solo IP" per design (src/app-management.js), ma è input
// libero: difesa contro un leak accidentale di credenziali nella superficie pubblica.
//
// ⚠️ Vale per le TRE forme in cui il campo arriva davvero, perché `lib/mgmt-url.js`
// dichiara legittimo anche il valore SENZA schema:
//     `https://user:pw@host`   ·   `//user:pw@host`   ·   `user:pw@host`
// Prima si vedeva solo la prima: `admin:pw@10.0.0.1` usciva INTATTO nel DTO REST,
// nell'inventory Ansible e nel contesto spedito all'LLM (smoke 07/09). Il puntatore
// backup, poche righe sotto, aveva già la regola giusta — era la stessa regola
// applicata a metà. Ora ce l'hanno tutt'e due.
//
// La userinfo è TUTTO ciò che precede l'ULTIMA `@` dell'autorità (una `@` non è
// valida in un host): così cade anche `https://u@evil.com@10.0.0.1`, che prima
// lasciava `evil.com@…` e si leggeva come se l'host fosse quello.
// Si tocca SOLO l'autorità: una `@` dentro path o query resta dov'è.
function _stripUrlCreds(u) {
  const s = String(u == null ? '' : u).trim();
  if (!s) return '';
  const m = /^([a-z][a-z0-9+.-]*:\/\/|\/\/)?([^/?#]*)([\s\S]*)$/i.exec(s);
  if (!m) return s;
  const pre = m[1] || '', auth = m[2] || '', rest = m[3] || '';
  const at = auth.lastIndexOf('@');
  if (at < 0) return s;
  // Una userinfo non contiene spazi: se ce ne sono non è un URL con credenziali ma
  // testo libero → non si tocca. Meglio un valore intatto che uno mutilato.
  if (/\s/.test(auth.slice(0, at))) return s;
  return pre + auth.slice(at + 1) + rest;
}

// DTO del PUNTATORE backup (node.backup): { ref, method, at } — MAI il config, MAI `by`
// (metadato d'audit interno). `ref` cred-strippato per difesa in profondità (come mgmtUrl).
function _backupDto(backup) {
  const b = (backup && typeof backup === 'object') ? backup : null;
  if (!b) return null;
  // `stripRefCreds` e non `_stripUrlCreds`: il puntatore backup accetta anche la
  // forma scp senza schema (`user:pass@host:/path`), che l'altra non vede. Una
  // regola sola, quella del validatore, per DTO REST e pagina DR del PDF.
  const ref = stripRefCreds(b.ref) || null;
  const method = (b.method == null ? '' : String(b.method)).trim() || null;
  const at = (b.at == null ? '' : String(b.at)).trim() || null;
  return (ref || method || at) ? { ref, method, at } : null;
}

// Slug sicuro per nomi di gruppo Ansible / segmenti: minuscolo, non-alnum → "_".
function _slug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'x';
}

// Indice VLAN precompilato: [{vlan:Number, info:cidrInfo, prefix:Number}] da
// state.ipam.prefixes. TUTTI i prefissi, non uno per VLAN: un indirizzo puo'
// cadere in una /25 dentro una /24 e la risposta giusta e' la piu' specifica.
function _vlanIndex(state) {
  const idx = [];
  const list = (state && state.ipam && Array.isArray(state.ipam.prefixes)) ? state.ipam.prefixes : [];
  for (const p of list) {
    if (!p || p.vlan == null) continue;          // `+null === 0`: niente «VLAN 0»
    const info = p.cidr ? _parseCidrInfo(p.cidr) : null;
    if (info) idx.push({ vlan: Number(p.vlan), info, prefix: info.prefix });
  }
  return idx;
}

function _vlanForIp(ip, vlanIdx) {
  if (!ip) return null;
  let best = null, bestLen = -1;
  for (const e of vlanIdx) {
    if (!_ipInCidr(ip, e.info) || e.prefix <= bestLen) continue;
    best = e.vlan; bestLen = e.prefix;
  }
  return best;
}

// «Gestito via SNMP» = driver snmp* **e** un indirizzo a cui rivolgersi. È la
// stessa condizione con cui il resto del prodotto decide chi interrogare e sta in
// un posto solo (lib/snmp-target.js `hasSnmpTarget`): guardare il solo driver
// contava anche chi non ha ancora un indirizzo, e quel device finiva nel conteggio
// pubblico E nel gruppo Ansible `snmp_managed`, cioè fra i bersagli di un
// playbook. Tre switch, uno solo interrogabile: l'app ne diceva 1 e l'API 3
// (audit 2026-08-20, C3). `ip` è l'indirizzo che questo modulo ha già risolto per
// il device (`_ipOf`): vale se `integration.host` non c'è.
function _hasSnmpAccess(node, ip) {
  return hasSnmpTarget(node, ip == null ? '' : String(ip));
}

// DTO device — ALLOWLIST. Solo i campi qui elencati finiscono nella risposta.
// `snmp` è un BOOLEANO (il device ha un accesso SNMP utilizzabile), MAI la community.
function nodeToDevice(node, ctx) {
  ctx = ctx || {};
  const rackById = ctx.rackById || {};
  const vlanIdx = ctx.vlanIdx || [];
  const ip = _ipOf(node);
  const rack = (node.rackId && rackById[node.rackId]) ? rackById[node.rackId] : null;
  const _s = v => { const t = (v == null ? '' : String(v)).trim(); return t || null; };
  return {
    id: node.id,
    name: (node.name || '').toString() || node.id,
    type: node.type || null,
    brand: node.brand || null,
    model: node.model || null,
    ip: ip || null,
    ip6: _s(node.ip6),                                        // IPv6 documentato (campo a sé; NON instrada Ansible)
    mac: (node.mac || '').toString().toUpperCase() || null,   // identità (MAC)
    hostname: _s(node.hostname),                              // sysName / nome di rete documentato
    serial: _s(node.serialNumber),                            // inventario (ENTITY-MIB)
    firmware: _s(node.firmwareVer),                           // firmware / versione (testo libero)
    os: _s(['srvOs', 'osType', 'tvOs', 'hvPlatform'].map((k) => (node.spec && node.spec[k]) || node[k]).find(Boolean)),   // sistema operativo scelto dal menu
    vlan: _vlanForIp(ip, vlanIdx),
    rack: rack
      ? { id: rack.id, name: rack.name || null, u: (node.rackU != null ? node.rackU : null), sizeU: (node.sizeU != null ? node.sizeU : null) }
      : null,
    snmp: _hasSnmpAccess(node, ip),                           // booleano, NON la community
    wireless: Array.isArray(node.radios) && node.radios.length > 0,
    // Gestione: protocollo + URL (solo IP, MAI credenziali — vedi src/app-management.js).
    mgmtProtocol: _s(node.mgmtProto),
    mgmtUrl: _stripUrlCreds(node.mgmtUrl) || null,
    // ansible_network_os derivato dal vendor NOTO (null se ignoto) — brand/model
    // dichiarati + sysDescr misurato. Serve al modulo Ansible giusto (es. backup).
    // La `platform` di provenienza (import DCIM) è una DICHIARAZIONE del NOS e batte
    // l'ipotesi da marca: un Nexus dichiarato non deve ricevere comandi IOS.
    networkOs: vendorToNetworkOs({
      brand: node.brand, model: node.model,
      sysDescr: node.integration && node.integration.system && node.integration.system.sysDescr,
      platform: node.source && (node.source.platformName || node.source.platformSlug),
    }),
    // Puntatore al backup di config (DOVE vive, non il config): { ref, method, at }.
    backup: _backupDto(node.backup),
  };
}

function _devices(state) {
  const nodes = Array.isArray(state.nodes) ? state.nodes : [];
  const rackById = {};
  for (const r of (Array.isArray(state.racks) ? state.racks : [])) rackById[r.id] = r;
  const vlanIdx = _vlanIndex(state);
  const ctx = { rackById, vlanIdx };
  return nodes
    .filter(n => n && n.type && !LAYOUT_TYPES.has(n.type))
    .map(n => nodeToDevice(n, ctx));
}

// Reti dichiarate — ALLOWLIST, come ogni DTO qui. `id`/`vrfId`/`tenantId` sono
// riferimenti OPACHI del DCIM: si conservano perche' servono a chi riconcilia, non
// si interpretano.
function _prefixes(state) {
  const list = (state.ipam && Array.isArray(state.ipam.prefixes)) ? state.ipam.prefixes : [];
  const out = [];
  for (const p of list) {
    if (!p || !p.cidr) continue;
    const rete = {
      cidr: String(p.cidr),
      vlan: p.vlan != null ? Number(p.vlan) : null,
      name: p.name || null,
      gateway: p.gateway || null,
      dns: p.dns || null,
      status: p.status || null,
      description: p.description || null,
      source: p.source || null,
    };
    if (p.scope) rete.scope = String(p.scope);   // ambito dichiarato dal DCIM: compare solo dove c'è
    out.push(rete);
  }
  return out;
}

function _vlans(state) {
  const out = [];
  // Vista per-VLAN derivata dai prefissi. `subnet`/`gateway`/`dns` restano campi
  // singoli per non cambiare la forma del DTO pubblico: una VLAN dual-stack qui
  // mostra il suo prefisso IPv4. L'elenco completo e' in `prefixes`.
  const ipam = ipamByVidView(state);
  const names = state.vlanNames || {};
  const ids = new Set([...Object.keys(ipam), ...Object.keys(names)]);
  for (const vid of [...ids].sort((a, b) => Number(a) - Number(b))) {
    const e = ipam[vid] || {};
    const vlan = { id: Number(vid), name: names[vid] || null, subnet: e.subnet || null, gateway: e.gateway || null, dns: e.dns || null };
    if (e.group) vlan.group = String(e.group);   // gruppo dichiarato dal DCIM: compare solo dove c'è
    out.push(vlan);
  }
  return out;
}

function _racks(state) {
  return (Array.isArray(state.racks) ? state.racks : [])
    // `rearOf`: il rack dietro di un armadio con due strati dichiara il suo davanti (null = un rack da solo, o il davanti)
    .map(r => ({ id: r.id, name: r.name || null, sizeU: (r.sizeU != null ? r.sizeU : null), rearOf: r.rearOf || null }));
}

// Inventario pubblico completo di un progetto (forma stabile, versionata v1).
function projectToInventory(project) {
  const p = project || {};
  const state = p.state || {};
  const devices = _devices(state);
  return {
    id: p.id,
    name: p.name || null,
    updated_at: p.updated_at || null,
    counts: {
      devices: devices.length,
      withIp: devices.filter(d => d.ip).length,
      snmp: devices.filter(d => d.snmp).length,
    },
    vlans: _vlans(state),
    // Le reti dichiarate, per intero. `vlans[].subnet` resta il prefisso PRINCIPALE
    // per non cambiare la forma di un campo pubblico, ma da solo mente due volte:
    // di una VLAN dual-stack mostra meta', e le reti senza VLAN — la maggioranza in
    // un NetBox vero — non le nomina affatto. Qui ci sono tutte, con la loro VLAN
    // (`vlan: null` = nessuna) e la provenienza.
    prefixes: _prefixes(state),
    racks: _racks(state),
    devices,
  };
}

// Solo l'elenco device (per consumer che non vogliono VLAN/rack di contorno).
function projectToDevices(project) {
  return _devices((project && project.state) || {});
}

// ── Cavi e collegamenti radio — ALLOWLIST ───────────────────────────────────
// Un capo: l'apparato (id e nome) e la porta (il suo numero nel documento e, se
// c'è, il nome: quello scritto a mano, l'alias o l'ifName letti; per una radio
// il suo nome). Un capo che non è di un apparato noto resta com'è scritto, senza
// inventargliene uno.
function _linkEnd(pid, byId, ids, ports) {
  const raw = String(pid || '');
  const nodeId = ids.has(raw) ? raw : nodeIdOfPort(raw, ids);
  const node = ids.has(nodeId) ? byId.get(nodeId) : null;
  if (!node) return { device: null, deviceName: null, port: raw || null, portName: null, transceiver: null };
  const p = (ports && ports[raw]) || {};
  const portName = String(radioLabelForPid(node, raw) || p.desc || p.alias || p.ifName || '').trim();
  return {
    device: node.id,
    deviceName: (node.name || '').toString() || node.id,
    port: (raw === nodeId ? '' : portSuffix(raw, ids)) || null,
    portName: portName || null,
    // Il modulo che la persona dichiara nell'alloggiamento (fiber | copper | dac | empty), se lo ha dichiarato: mai dedotto dal cavo.
    transceiver: normalizeTransceiver(p.transceiver) || null,
  };
}

// Lo STATO DI PROVA è quello del pannello cavo, con la stessa condizione: prima di
// una Verifica (nessun apparato ha una prova) non si dice niente — `null`, non
// «dichiarato», e tanto meno «fantasma».
//
// ⚠️ Restano fuori di proposito le note libere (ci si scrivono credenziali) e il
// nome di chi ha posato il cavo (è una persona).
function projectToLinks(project) {
  const state = (project && project.state) || {};
  const nodes = (Array.isArray(state.nodes) ? state.nodes : []).filter(n => n && n.id != null);
  const byId = new Map(nodes.map(n => [String(n.id), n]));
  const ids = new Set(byId.keys());
  const verified = nodes.some(n => n.proof);
  const _s = v => { const t = (v == null ? '' : String(v)).trim(); return t || null; };
  const _n = v => { const x = (v == null || v === '') ? NaN : Number(v); return Number.isFinite(x) ? x : null; };
  const out = [];
  for (const l of (Array.isArray(state.links) ? state.links : [])) {
    if (!l) continue;
    const { src, dst } = _getLinkDrawEndpoints(l);
    if (!src || !dst) continue;
    const a = _linkEnd(src, byId, ids, state.ports);
    const b = _linkEnd(dst, byId, ids, state.ports);
    const srcNode = a.device != null ? byId.get(String(a.device)) : null;
    const dstNode = b.device != null ? byId.get(String(b.device)) : null;
    out.push({
      id: _s(l.id),
      kind: l.wireless ? 'wireless' : 'cable',
      a,
      b,
      origin: l.autoLinked ? 'deduced' : 'declared',
      protocol: l.autoLinked ? _s(l.protocol) : null,
      proof: verified ? cableProof(l, srcNode && srcNode.proof, dstNode && dstNode.proof) : null,
      label: _s(l.label),
      status: _s(l.cableStatus),
      medium: _s(l.medium),
      connector: _s(l.connector),
      category: _s(l.cableCategory || l.category),
      cableType: _s(l.cableType),
      lengthM: _n(l.lengthM != null ? l.lengthM : l.length),
      color: _s(l.color),
      maxSpeed: _s(l.maxSpeed),
      poe: _s(l.poe),
      permanent: l.isPermanent == null ? null : !!l.isPermanent,
      installedAt: _s(l.installedAt),
      mode: _s(l.mode),
      trunkVlans: Array.isArray(l.trunkVlans) && l.trunkVlans.length ? l.trunkVlans.map(Number).filter(Number.isFinite) : null,
      lag: _s(l.lagLogicalKey),
    });
  }
  return out;
}

// ── Ansible dynamic inventory (formato `--list`) ────────────────────────────
// _meta.hostvars + gruppi per tipo/VLAN/rack/brand. Solo device con IP (Ansible
// ha bisogno di ansible_host). Hostname = name (deduplicato), univoco per inventory.
function _ansibleHostname(dev, used) {
  let base = String(dev.name || dev.id || '').trim().replace(/\s+/g, '_');
  if (!base) base = String(dev.id || 'host');
  let name = base;
  let i = 2;
  while (used.has(name)) name = base + '_' + (i++);   // disambigua collisioni
  used.add(name);
  return name;
}

function toAnsibleInventory(project) {
  const inv = projectToInventory(project);
  const meta = { hostvars: {} };
  const groups = {};                                  // nome gruppo → Set host
  const used = new Set();
  const addGroup = (g, host) => { (groups[g] || (groups[g] = new Set())).add(host); };
  // Indice VLAN → contesto di rete (subnet/gateway/dns/nome): arricchisce ogni host
  // con la sua rete L3, derivata dall'IPAM-lite per-VLAN. Manual-first: lo dichiari tu.
  const vlanById = {};
  for (const v of inv.vlans) vlanById[v.id] = v;

  for (const dev of inv.devices) {
    if (!dev.ip) continue;                            // niente IP → non instradabile da Ansible
    const host = _ansibleHostname(dev, used);
    const net = (dev.vlan != null && vlanById[dev.vlan]) ? vlanById[dev.vlan] : null;
    meta.hostvars[host] = {
      ansible_host: dev.ip,
      infranet_id: dev.id,
      infranet_type: dev.type,
      hostname: dev.hostname,
      mac: dev.mac,
      brand: dev.brand,
      model: dev.model,
      serial: dev.serial,
      firmware: dev.firmware,
      // contesto di rete (dalla VLAN del device)
      vlan: dev.vlan,
      vlan_name: net ? net.name : null,
      subnet: net ? net.subnet : null,
      gateway: net ? net.gateway : null,
      dns: net ? net.dns : null,
      // collocazione fisica
      rack: dev.rack ? dev.rack.name : null,
      rack_id: dev.rack ? dev.rack.id : null,
      rack_unit: dev.rack ? dev.rack.u : null,
      // gestione / capacità
      snmp: dev.snmp,
      wireless: dev.wireless,
      mgmt_protocol: dev.mgmtProtocol,
      mgmt_url: dev.mgmtUrl,
      // backup config: puntatore (DOVE), non il config. Var consumate dal playbook.
      config_backup_ref: (dev.backup && dev.backup.ref) || null,
      config_backup_method: (dev.backup && dev.backup.method) || null,
      config_backup_at: (dev.backup && dev.backup.at) || null,
    };
    // ansible_network_os: emesso SOLO se noto (un valore null romperebbe la connessione).
    if (dev.networkOs) meta.hostvars[host].ansible_network_os = dev.networkOs;
    if (dev.type) addGroup('type_' + _slug(dev.type), host);
    if (dev.vlan != null) addGroup('vlan_' + dev.vlan, host);
    if (dev.rack) addGroup('rack_' + _slug(dev.rack.id), host);
    if (dev.brand) addGroup('brand_' + _slug(dev.brand), host);
    if (dev.wireless) addGroup('wireless', host);     // target rapido degli AP/radio
    if (dev.snmp) addGroup('snmp_managed', host);      // target dei device gestiti via SNMP
    // Target diretto per la lente «Ripristinabilità» / «chi non ha backup».
    if (!(dev.backup && dev.backup.ref)) addGroup('backup_missing', host);
  }

  const out = { _meta: meta };
  const children = [];
  for (const g of Object.keys(groups).sort()) {
    out[g] = { hosts: [...groups[g]].sort() };
    children.push(g);
  }
  out.all = { children: children.concat('ungrouped') };
  return out;
}

// Fallback MAC per il REGISTRO ASSET (documentazione). I device gestiti via SNMP
// (switch/router/WLC) NON hanno un MAC di device — i loro MAC vivono sulle PORTE
// (dallo SNMP); solo gli endpoint (da ARP) hanno un MAC di nodo. Senza fallback la
// colonna MAC del registro esce vuota per tutta l'infrastruttura, pur essendoci il
// dato. Qui, per ogni device SENZA `mac`, si pesca il MAC della porta col suffisso
// numerico piu' basso (≈ MAC base/chassis), deterministico. È MISURATO (dalle porte)
// e vive SOLO qui: il DTO condiviso (REST API v1 / Ansible) resta col solo MAC di
// device, semanticamente preciso. Muta e ritorna `devices`.
function applyPortMacFallback(devices, ports) {
  const P = (ports && typeof ports === 'object') ? ports : {};
  const list = Array.isArray(devices) ? devices : [];
  for (const d of list) {
    if (!d || d.mac || !d.id) continue;
    const prefix = String(d.id) + '-';
    let best = null, bestN = Infinity;
    for (const pid in P) {
      if (pid.slice(0, prefix.length) !== prefix) continue;      // porta di QUESTO device
      const m = P[pid] && P[pid].mac;
      if (!m) continue;
      const suf = parseInt(pid.slice(prefix.length), 10);         // radio/pid non-numerici → NaN → scartati
      const n = Number.isFinite(suf) ? suf : Infinity;
      if (n < bestN) { bestN = n; best = String(m).toUpperCase(); }
    }
    if (best) d.mac = best;
  }
  return list;
}

// Note per-device per il REGISTRO ASSET (documentazione). La nota e' prosa scritta
// a mano dall'operatore («spegnere di notte», «alimentato dal quadro B»): appartiene
// alla RIGA del suo apparato, non a un capitolo separato dove andrebbe riletta
// incrociando i nomi. Vive SOLO qui, come il fallback MAC: il DTO condiviso
// (REST API v1 / Ansible) non porta testo libero — e' un contratto
// macchina-a-macchina. Muta e ritorna `devices`.
function applyDeviceNotes(devices, nodes) {
  const list = Array.isArray(devices) ? devices : [];
  const byId = new Map();
  for (const n of (Array.isArray(nodes) ? nodes : [])) {
    if (!n || n.id == null) continue;
    const t = (n.notes == null ? '' : String(n.notes)).trim();
    if (t) byId.set(String(n.id), t);
  }
  for (const d of list) {
    if (!d || d.id == null) continue;
    const t = byId.get(String(d.id));
    if (t) d.notes = t;
  }
  return list;
}

// Il TENANT (responsabile importato da NetBox) vive in `node.source.tenant` e NON e'
// nel DTO nodeToDevice: quello e' contratto della REST API v1 costruito da una
// ALLOWLIST, e aggiungerci un campo cambia cosa esce dall'installazione — che in questo
// progetto e' una DECISIONE, non un fix (STATO_PIANO gruppo B: «cambiare cosa esce da un
// export»). Quindi il tenant viaggia come il fallback MAC e le note: un arricchimento
// applicato DOPO il DTO e vivo solo nel Registro asset PDF. Il dato e' quello che il
// pannello Proprieta' mostra gia' in sola lettura (lib/dcim-source-view.js).
function applyDeviceTenant(devices, nodes) {
  const list = Array.isArray(devices) ? devices : [];
  const byId = new Map();
  for (const n of (Array.isArray(nodes) ? nodes : [])) {
    if (!n || n.id == null) continue;
    const t = (n.source && n.source.tenant != null ? String(n.source.tenant) : '').trim();
    if (t) byId.set(String(n.id), t);
  }
  for (const d of list) {
    if (!d || d.id == null) continue;
    const t = byId.get(String(d.id));
    if (t) d.tenant = t;
  }
  return list;
}

// I cavi di alimentazione: da una presa di un PDU/UPS all'ingresso di un apparato (lib/power-cable.js). Sola lettura, solo dati dichiarati.
// ⚠️ Restano fuori la NOTA libera (ci si scrivono credenziali, come per i cavi di rete): nel dossier e nel CSV c'e', qui no.
function projectToPowerCables(project) {
  const state = (project && project.state) || {};
  return buildPowerCableReport(state).rows.map((r) => ({
    id: r.id,
    status: r.status,
    outlet: { device: { id: r.holderId, name: r.holderName }, label: r.outletLabel || null, number: r.outletNo, type: r.outletType || null },
    inlet: { device: { id: r.deviceId, name: r.deviceName }, label: r.inletLabel || null, number: r.inletNo, type: r.inletType || null },
    cable: { type: r.cableType || null, lengthM: r.lengthM, color: r.color || null },
    rack: r.rack || null,
    recorded: r.recorded,
  }));
}

module.exports = {
  projectToInventory,
  projectToDevices,
  projectToLinks,
  projectToPowerCables,
  applyDeviceTenant,
  toAnsibleInventory,
  nodeToDevice,
  applyPortMacFallback,
  applyDeviceNotes,
  isStructuralCabling,
  // esportati per i test puri
  _vlanIndex, _vlanForIp, _slug, _ipOf, LAYOUT_TYPES, STRUCTURAL_CABLING_TYPES,
};

'use strict';
// ============================================================
// EXPORT — rete di sicurezza per export.js (mossa #2 review).
// export.js è uno script "classic" (IIFE) di ~1300 righe pieno di logica di
// costruzione SVG/PDF: è la superficie dove sono nate le regressioni storiche
// (VLAN troncate nel sommario, device passivi in rack, label cavo). Finora era
// FUORI dai test. Qui la copriamo esercitando i builder PURI esposti via
// `window._exportInternals` (stesso pattern di `_internals` in drivers/snmp.js)
// dentro il DOM-stub: stato realistico → asserzioni sulla forma del report e
// degli SVG, senza un browser o un PDF reale.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');

let APP;
test('export: gli script caricano e _exportInternals è esposto', () => {
  APP = loadApp(ROOT);
  const ok = run(APP.ctx, `(() => typeof _exportInternals === 'object'
    && typeof _exportInternals._buildPdfReportData === 'function'
    && typeof _exportInternals._buildFloorSVG === 'function'
    && typeof _exportInternals._buildRackSVG === 'function')()`);
  assert.equal(ok, true, 'export.js deve esporre i builder interni per i test');
});

test('export: _ensureSvgXmlns → SVG-immagine valido (fix placeholder skin draw.io)', () => {
  // Un SVG usato come IMMAGINE (data URI) e' un documento standalone: senza xmlns
  // NON carica → draw.io mostra un placeholder. Regressione dell'export skin.
  const noNs = run(APP.ctx, `_exportInternals._ensureSvgXmlns('<svg viewBox="0 0 100 20"><rect/></svg>')`);
  assert.ok(/<svg[^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/.test(noNs), 'xmlns iniettato');
  // idempotente: se gia' presente non lo duplica
  const withNs = run(APP.ctx, `_exportInternals._ensureSvgXmlns('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"></svg>')`);
  assert.equal((withNs.match(/xmlns="http/g) || []).length, 1, 'xmlns non duplicato');
  // xlink dichiarato se usato
  const xlink = run(APP.ctx, `_exportInternals._ensureSvgXmlns('<svg viewBox="0 0 1 1"><use xlink:href="#a"/></svg>')`);
  assert.ok(/xmlns:xlink="http:\/\/www\.w3\.org\/1999\/xlink"/.test(xlink), 'xmlns:xlink iniettato');
  // data URI = image/svg+xml url-encoded (vettoriale, non base64)
  const uri = run(APP.ctx, `_exportInternals._svgDataUri('<svg xmlns="http://www.w3.org/2000/svg"></svg>')`);
  assert.ok(uri.indexOf('data:image/svg+xml,') === 0, 'data URI SVG url-encoded');
});

// Costruttore di uno stato realistico condiviso dai test: un rack con device
// attivi + passivi (incluso il cablemanager, storicamente problematico), un run
// strutturato switch→patch→presa→PC, un ramo VoIP, un trunk, VLAN con nomi e
// IPAM. Tutto via le API reali dell'app per restare coerente con l'engine.
const SETUP = `
  state = _buildDefaultState();
  if (typeof _migrateState === 'function') _migrateState(state);
  state.nodes.length = 0; state.links.length = 0; state.ports = {};
  const rid = state.currentRack;
  state.vlanColors = { 1:'#888', 10:'#39d353', 20:'#f5a623', 30:'#a371f7' };
  state.vlanNames  = { 10:'Management', 20:'Voce', 30:'Guest WiFi' };
  state.ipam = state.ipam || {}; state.ipam.vlans = state.ipam.vlans || {};
  state.ipam.vlans['10'] = { subnet:'10.0.10.0/24', gateway:'10.0.10.1', dns:'10.0.10.53' };
  state.nodes.push(
    { id:'sw', type:'switch', name:'CORE-SW', rackId:rid, rackU:1, sizeU:1, ports:24 },
    { id:'pp', type:'patchpanel', name:'PP-01', rackId:rid, rackU:3, sizeU:2, ports:24 },
    { id:'cm', type:'cablemanager', name:'CM-01', rackId:rid, rackU:5, sizeU:1 },
    { id:'ups', type:'ups', name:'UPS-01', rackId:rid, rackU:6, sizeU:2 },
    { id:'wp', type:'wallport', name:'WP-12', x:100, y:100, ports:1 },
    { id:'pc', type:'pc', name:'PC-AcCt', x:200, y:200, ports:1 },
    { id:'tel', type:'voip', name:'TEL-01', x:300, y:100, ports:1, spec:{ voiceVlan:20 } },
    { id:'pcv', type:'pc', name:'PC-Voip', x:300, y:200, ports:1 },
    { id:'ap', type:'ap', name:'AP-Lobby', x:400, y:100, ports:1,
      radios:[{ band:'5', ssids:[{ id:'g', ssid:'Guest', vlan:30 }] }] });
  if (typeof _invalidateIdx === 'function') _invalidateIdx();
  const mk = (s,d) => { const r = _createLinkRecord(s,d); state.links.push(r); return r; };
  mk('sw-1','pp-1'); mk('pp-1','wp-1'); mk('wp-1','pc-1');   // run dati access VLAN10
  const voipUp = mk('sw-2','tel-1'); mk('tel-1','pcv-1');    // ramo VoIP (uplink trunk voce+dati)
  mk('sw-3','ap-1');                                         // uplink AP
  if (typeof _invalidateIdx === 'function') _invalidateIdx();
  state.ports['sw-1'] = { vlanOvr:10, speed:1000, status:'active', ifName:'Gi0/1' };
  propagateVlans();
  // Trunk esplicito sull'uplink VoIP (voce 20 + dati 10): popola l.mode/l.trunkVlans,
  // i campi che il sommario VLAN del PDF legge per la sezione trunk.
  setLinkMode && setLinkMode(voipUp.id, 'trunk');
  setLinkTrunkVlans && setLinkTrunkVlans(voipUp.id, '10,20');
  propagateVlans();
`;

test('export: _buildPdfReportData — forma completa del report senza crash', () => {
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      const d = _exportInternals._buildPdfReportData();
      return JSON.stringify({ ok:true,
        keys: Object.keys(d).sort(),
        cables: d.cables.length,
        vlanIds: d.vlans.map(v => v.id),
        rackSvgCount: d.rackSvgs.length,
        // VLAN 10: deve avere il nome (non troncato) e l'IPAM
        v10: (() => { const v = d.vlans.find(x => x.id === 10);
          return v && { name:v.name, subnet:v.subnet, gateway:v.gateway,
                        access:v.accessGroups.length, trunks:v.trunkLinks.length }; })(),
        // un cavo deve riportare i due capi con nome+porta
        sampleCable: d.cables[0] && { hasFrom: /P\\d/.test(d.cables[0].from), hasTo: /P\\d/.test(d.cables[0].to) },
        // as-built: almeno un percorso dall'endpoint
        asBuiltPaths: d.asBuilt.length,
        // assegnazione porte: lo switch deve comparire con le sue porte
        swPorts: (() => { const e = d.portAssignment.find(p => p.device === 'CORE-SW');
          return e ? e.ports.length : 0; })(),
      });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, '_buildPdfReportData lancia: ' + r.err);
  // `overview` entra col resto: in ambiente di test il glue della Panoramica non
  // c'e' (e' un modulo del bundle), quindi il campo esiste ma vale null — ed e'
  // esattamente il comportamento voluto, mai un dossier a meta'.
  // `pdus` porta i soli campi PDU in whitelist: le righe del capitolo Alimentazione
  // le compone il server (lib/pdu-report.js), perché servono gli helper di
  // lib/pdu-layout.js che nel browser vivono solo dentro il bundle ESM.
  assert.deepEqual(r.keys, ['asBuilt','cables','handoff','netsNoVlan','overview','pdus','portAssignment','powerState','rackSvgs','recovery','spare','topoSvg','vlans','vms'],
    'il report deve avere tutte le sezioni attese');
  assert.equal(r.cables, 6, 'una riga inventario per ogni link (6)');
  assert.ok(r.vlanIds.includes(10) && r.vlanIds.includes(20) && r.vlanIds.includes(30),
    'il sommario VLAN copre tutte le VLAN definite');
  assert.ok(r.v10, 'la VLAN 10 deve essere nel sommario');
  assert.equal(r.v10.name, 'Management', 'il nome VLAN NON è troncato (regressione storica)');
  assert.equal(r.v10.subnet, '10.0.10.0/24', 'l’IPAM (subnet) finisce nel sommario VLAN');
  assert.equal(r.v10.gateway, '10.0.10.1', 'l’IPAM (gateway) finisce nel sommario VLAN');
  assert.ok(r.v10.access >= 1, 'la VLAN 10 ha almeno un gruppo access (run dati)');
  assert.ok(r.sampleCable.hasFrom && r.sampleCable.hasTo, 'ogni cavo riporta i capi con porta');
  assert.ok(r.asBuiltPaths >= 1, 'almeno un percorso as-built dall’endpoint');
  assert.equal(r.swPorts, 24, 'l’assegnazione porte elenca le 24 porte dello switch');
});

test('export: la distinta cavi del dossier porta il colore DEL CAVO, non l\'override della linea', () => {
  // Stessa regola della mappa: `colorOvr` è il colore scelto per dipingere la linea, non il colore
  // del cavo fisico, quindi non deve comparire nella colonna «colore» della distinta.
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      for (const l of state.links) { l.colorOvr = '#ff0000'; delete l.color; }
      const soloOvr = _exportInternals._buildPdfReportData().cables.map(c => c.color);
      for (const l of state.links) { l.color = '#0066cc'; delete l.colorOvr; }
      const conDato = _exportInternals._buildPdfReportData().cables.map(c => c.color);
      return JSON.stringify({ ok:true, soloOvr, conDato });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, 'il builder lancia: ' + r.err);
  assert.ok(r.soloOvr.length > 0 && r.soloOvr.every(c => c === ''),
    'un colore di linea (colorOvr) non riempie la colonna colore della distinta');
  assert.ok(r.conDato.length > 0 && r.conDato.every(c => c === '#0066cc'),
    'il colore del cavo (color) resta nella distinta');
});

test('export: una porta bloccata da STP porta la diagonale nel rack del dossier', () => {
  // Lo stesso segno del rack dal vivo: una diagonale (#11161c) sul LED della porta che lo
  // spanning-tree tiene in blocco. Prima non c'era — gli export disegnavano le tinte ma non il blocco.
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      const _sw = state.nodes.find(n => n.id === 'sw');
      const _rackId = _sw.rackId;
      const svgOf = () => (_exportInternals._buildRackSVG(_rackId, { pdfMode:true }) || {}).svg || '';
      const before = svgOf();
      state.ports[_sw.id + '-1'] = Object.assign(state.ports[_sw.id + '-1'] || {}, { stpBlocked: 'blocking' });
      const after = svgOf();
      return JSON.stringify({ ok:true, beforeHas: before.includes('#11161c'), afterHas: after.includes('#11161c') });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, 'il builder lancia: ' + r.err);
  assert.ok(!r.beforeHas, 'senza blocchi non c\'è nessuna diagonale nel rack');
  assert.ok(r.afterHas, 'con una porta bloccata la diagonale compare nel rack del dossier');
});

test('export: dal POLL — i membri di un Port-channel bloccato hanno la diagonale nel PDF e nell\'helper del draw.io', () => {
  // Il percorso intero: extractData → applyPollResult → export. Il test sopra scrive il campo a mano; qui il
  // campo lo scrive il poll, sui membri (l'aggregatore non e' una porta del documento). Fixture SINTETICA.
  const { extractData } = require('../drivers/snmp.js')._internals;
  const { ciscoPoll } = require('./fixtures/stp-poll.js');
  const poll = (po1State) => JSON.stringify(JSON.parse(JSON.stringify(extractData(ciscoPoll({ po1State })))));
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      // uno switch SENZA cavi tirati a mano: su una porta posizionale cablata a mano e senza ifName la regola
      // manual-first salta ogni misura (stato, VLAN, e quindi anche lo STP) — e' una regola esistente, non di questo test
      const rackId = state.nodes.find(n => n.id === 'sw').rackId;
      state.nodes.push({ id:'sx', type:'switch', name:'SX', rackId, rackU:10, sizeU:1, ports:24 });
      if (typeof _invalidateIdx === 'function') _invalidateIdx();
      const diagonali = () => ((_exportInternals._buildRackSVG(rackId, { pdfMode:true }) || {}).svg || '').split('stroke="#11161c"').length - 1;
      // l'helper che export.js passa al builder draw.io: intercetto la chiamata (exportDrawio scaricherebbe un file)
      const helperDrawio = () => {
        const cap = {}; const real = buildDrawioXml;
        buildDrawioXml = (m) => { cap.m = m; return '<mxfile/>'; };
        try { exportDrawio(); } catch(e) { cap.err = String(e); } finally { buildDrawioXml = real; }
        const f = cap.m && cap.m.helpers && cap.m.helpers.stpBlocked;
        return f ? [1,2,3,4,5].map(i => !!f('sx-' + i)) : cap.err || 'helper assente';
      };
      applyPollResult('sx', ${poll(2)}, { noHistory:true });
      const bloccato = { pdf: diagonali(), drawio: helperDrawio() };
      applyPollResult('sx', ${poll(5)}, { noHistory:true });
      const inoltra = { pdf: diagonali(), drawio: helperDrawio() };
      return JSON.stringify({ ok:true, bloccato, inoltra });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, 'il builder lancia: ' + r.err);
  assert.equal(r.bloccato.pdf, 2, 'una diagonale per ciascuno dei DUE membri del Po1 bloccato (Gi0/1, Gi0/2), nessuna per le altre');
  assert.deepEqual(r.bloccato.drawio, [true, true, false, false, false], 'l\'helper del draw.io dice bloccate le stesse due porte');
  assert.equal(r.inoltra.pdf, 0, 'un poll in cui il Po1 inoltra toglie le diagonali');
  assert.deepEqual(r.inoltra.drawio, [false, false, false, false, false]);
});

test('export: «apparato sostituito» nel dossier solo da una misura RICONFERMATA', () => {
  // Il capitolo Ripristino scriveva «sostituito» confrontando il seriale dichiarato
  // con quello misurato, senza guardare l'ETÀ della misura. Se la walk ENTITY-MIB si
  // tronca, l'inventory resta «ultimo noto» (stale) — e un documento consegnato al
  // cliente non deve accusare nessuno sulla base di una lettura vecchia.
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      const sw = state.nodes.find(n => n.id === 'sw');
      sw.serialNumber = 'DICHIARATO-1';
      const _mismatchOf = () => {
        const d = _exportInternals._buildPdfReportData();
        return d.recovery.devices.find(x => x.name === 'CORE-SW').identityMismatch;
      };
      sw.integration = { inventory: { serialNumber: 'MISURATO-2', stale: true } };
      const stantia = _mismatchOf();
      sw.integration = { inventory: { serialNumber: 'MISURATO-2' } };
      const fresca = _mismatchOf();
      return JSON.stringify({ ok:true, stantia, fresca });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, 'il builder lancia: ' + r.err);
  assert.equal(r.stantia, false, 'misura non riconfermata → il dossier non accusa');
  assert.equal(r.fresca, true, 'misura riconfermata e divergente → «apparato sostituito»');
});

test('export: trunk nel sommario VLAN (VLAN voce 20 sul trunk switch↔telefono)', () => {
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      const d = _exportInternals._buildPdfReportData();
      const v20 = d.vlans.find(x => x.id === 20);
      return JSON.stringify({ ok:true, trunks: v20 ? v20.trunkLinks.length : -1,
        carries20: !!(v20 && v20.trunkLinks.some(t => String(t.vlans).includes('20'))) });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, 'lancia: ' + r.err);
  assert.ok(r.trunks >= 1, 'la VLAN voce (20) deve comparire su almeno un trunk');
  assert.ok(r.carries20, 'il trunk del sommario trasporta la VLAN voce (20)');
});

test('export: senza Verifica la planimetria NON dichiara «presenti» i device (schema ②)', () => {
  // Un documento di consegna esportato SENZA Verifica mostrava tutti i device a
  // colore pieno = «presenti», senza averli mai controllati. Ora, senza _driftReport,
  // i floor non SNMP-ok sono «non verificati» (grigio #6e7681); DOPO una Verifica il
  // default torna «present» (il grigio arriva solo dai bucket assente/unverified).
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      const cnt = s => (s.match(/#6e7681/g) || []).length;
      _driftReport = null;                                   // nessuna Verifica
      const noVerify = cnt(_exportInternals._buildFloorSVG({ pdfMode:false }));
      _driftReport = { macOrphan: [], unverified: [] };      // Verifica: nessun assente/unverified
      const verified = cnt(_exportInternals._buildFloorSVG({ pdfMode:false }));
      _driftReport = null;
      return JSON.stringify({ ok:true, noVerify, verified });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, 'lancia: ' + r.err);
  assert.ok(r.noVerify > 0, 'senza Verifica almeno un floor è «non verificato» (grigio)');
  assert.ok(r.noVerify > r.verified, 'senza Verifica ci sono più «non verificati» che dopo una Verifica pulita');
});

test('export: _buildFloorSVG — SVG valido con i device del floor', () => {
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      const svg = _exportInternals._buildFloorSVG({ pdfMode:true });
      return JSON.stringify({ ok:true, len:svg.length,
        isSvg: svg.startsWith('<svg') && svg.includes('</svg>'),
        hasViewBox: /viewBox="[\\d\\s.-]+"/.test(svg),
        hasPc: svg.includes('PC-AcCt') || svg.includes('PC-'),
        // pdfMode NON deve includere il @import CDN di Font Awesome
        noCdnImport: !svg.includes('cdnjs') });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, '_buildFloorSVG lancia: ' + r.err);
  assert.ok(r.isSvg, 'il floor SVG è un documento <svg> ben formato');
  assert.ok(r.hasViewBox, 'il floor SVG ha un viewBox');
  assert.ok(r.len > 200, 'il floor SVG non è vuoto');
  assert.ok(r.noCdnImport, 'in pdfMode niente @import CDN (rompe il parser CSS di svg-to-pdfkit)');
});

test('export: _buildFloorSVG — colore per PRESENZA come a schermo (FE-M1)', () => {
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      nodeById('tel').snmpStatus = 'ok';   // in macOrphan MA vivo → present (guardia)
      window._driftReport = { macOrphan:[{nodeId:'pc'},{nodeId:'tel'}], unverified:[{nodeId:'ap'}],
                              undocumented:[], stateDrift:[], ghostCable:[] };
      const svg = _exportInternals._buildFloorSVG({ pdfMode:true });
      const info = (x,y) => { const i = svg.indexOf('translate('+x+','+y+')'); if(i<0) return null;
        const seg = svg.slice(i, i+400);
        return { op:(seg.match(/opacity="([\\d.]+)"/)||[])[1], stroke:(seg.match(/stroke="(#[0-9a-fA-F]+)"/)||[])[1] }; };
      return JSON.stringify({ ok:true,
        pc: info(200,200),   // assente (macOrphan) → rosso
        ap: info(400,100),   // non verificabile (unverified) → grigio + attenuato
        tel: info(300,100),  // snmpStatus ok anche se in macOrphan → present
      });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, 'FE-M1 lancia: ' + r.err);
  assert.equal(r.pc.stroke, '#f85149', 'device ASSENTE (macOrphan) → bordo rosso, come "assente" a schermo');
  assert.equal(r.pc.op, '1', 'assente resta pieno (anello rosso di allerta)');
  assert.equal(r.ap.stroke, '#6e7681', 'device NON verificabile (unverified) → bordo grigio (segnale)');
  assert.equal(r.ap.op, '0.7', 'non verificabile: attenuazione LIEVE (0.7), non un lavaggio — resta leggibile');
  assert.equal(r.tel.op, '1', 'snmpStatus ok → present (guardia): pieno');
  assert.notEqual(r.tel.stroke, '#f85149', 'un device risincronizzato NON è rosso anche se era in macOrphan');
});

test('export: _buildRackSVG — rack con device attivi E passivi (cablemanager incluso)', () => {
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      // _buildRackSVG ritorna { rackId, rackName, svg }
      const r = _exportInternals._buildRackSVG(state.currentRack, { pdfMode:true });
      const svg = r && r.svg;
      const all = _exportInternals._buildRackSvgs();
      return JSON.stringify({ ok:true,
        isSvg: !!svg && svg.startsWith('<svg') && svg.includes('</svg>'),
        hasSwitch: !!svg && svg.includes('CORE-SW'),
        hasPassive: !!svg && (svg.includes('CM-01') || svg.includes('PP-01')),  // passivi renderizzati
        allShape: all.length > 0 && typeof all[0].svg === 'string',
        allCount: all.length });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, '_buildRackSVG lancia: ' + r.err);
  assert.ok(r.isSvg, 'il rack SVG è un documento <svg> ben formato');
  assert.ok(r.hasSwitch, 'lo switch attivo è disegnato nel rack');
  assert.ok(r.hasPassive, 'i device passivi (patch/cablemanager) sono disegnati (regressione storica)');
  assert.ok(r.allCount >= 1, '_buildRackSvgs produce un SVG per rack');
  assert.ok(r.allShape, '_buildRackSvgs ritorna oggetti { rackId, rackName, svg }');
});

test('export: _cableLabelRows + _nodeRoomName — etichette cavo coerenti', () => {
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      const rows = _exportInternals._cableLabelRows();
      return JSON.stringify({ ok:true, rows: rows.length, hasLabel: rows.length > 0 && !!rows[0].label });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, '_cableLabelRows lancia: ' + r.err);
  assert.equal(r.rows, 6, 'una riga etichetta per cavo');
  assert.ok(r.hasLabel, 'ogni riga etichetta ha una label');
});

// ── Porte spente a mano / senza link nel dossier (lib/port-state.js) ────────
// Il PDF che porti in sala macchine non può stampare verde una porta che lo
// switch dà in `shutdown`: la carta non ha un tooltip da interrogare, quindi è
// proprio lì che una bugia dura di più. Stessa scala monocroma del rack a schermo,
// stessa regola (portShade), nessun colore riscritto qui dentro.
test('export: nel rack SVG la porta spenta a mano è quasi nera, quella senza link grigia come ogni porta vuota (mai ambra)', () => {
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      state.ports['sw-1'] = Object.assign(state.ports['sw-1']||{}, { status:'active', adminDown:true });   // shutdown misurato
      state.ports['sw-2'] = Object.assign(state.ports['sw-2']||{}, { status:'inactive', downStreak:4 });   // senza link da 4 verifiche
      state.ports['sw-3'] = Object.assign(state.ports['sw-3']||{}, { status:'inactive', downStreak:1 });   // blip sotto soglia
      state.ports['sw-4'] = Object.assign(state.ports['sw-4']||{}, { status:'active' });                   // di controllo
      state.ports['sw-5'] = Object.assign(state.ports['sw-5']||{}, { adminDown:true, statusOvr:'active' });// dichiarata dall'utente
      const svg = _exportInternals._buildRackSVG(state.currentRack, { pdfMode:true }).svg;
      return JSON.stringify({ ok:true,
        hasShut:   svg.includes('#0a0d11'),
        ambra:     svg.includes('#d29922'),
        shutCount:   (svg.match(/#0a0d11/g)||[]).length,
        grigi:       (svg.match(/#6e7681/g)||[]).length });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, '_buildRackSVG lancia: ' + r.err);
  assert.ok(r.hasShut, 'la porta in shutdown esce col quasi-nero, non col verde del documento');
  // «Senza link» NON ha più un colore suo: sul LED sembrava un guasto del disegno. Il segno sta sul cavo; qui la porta è grigia come ogni porta vuota.
  assert.equal(r.ambra, false, 'nessuna ambra: la porta senza link da >=3 verifiche esce grigia');
  assert.ok(r.grigi >= 2, 'la porta sw-2 (downStreak 4) e il blip sw-3 sono entrambi grigi');
  // Il quasi-nero resta uno solo: la dichiarata dall'utente (manual-first) non deve tingersi.
  assert.equal(r.shutCount, 1, 'solo la porta misurata shut — la dichiarata dall\'utente resta sua');
});

test('export: senza porte misurate il rack SVG non contiene il quasi-nero né un\'ambra', () => {
  // Controprova: i colori non compaiono "da soli" (es. da un bordo o da un default).
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      const svg = _exportInternals._buildRackSVG(state.currentRack, { pdfMode:true }).svg;
      return JSON.stringify({ ok:true, shut: svg.includes('#0a0d11'), nolink: svg.includes('#d29922') });
    } catch(e){ return JSON.stringify({ ok:false, err:String(e&&e.stack||e) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, '_buildRackSVG lancia: ' + r.err);
  assert.equal(r.shut, false);
  assert.equal(r.nolink, false);
});

// ── Il RETRO del rack nel PDF ────────────────────────────────────────────────────────────────────
// `_buildRackSvgs` ora dà { rackId, rackName, svg, rearSvg }: `rearSvg` c'è SOLO se il rack ha qualcosa da mostrare dietro (un ingresso dichiarato sul
// retro, un telaio, un PDU o un cavo di alimentazione). Il disegno lo fa lib/rack-rear-svg.js; qui si prova che export.js lo chiama con lo stato vero.
test('export: _buildRackSvgs porta `rearSvg` solo per il rack che ha qualcosa dietro; il fronte mostra le prese del PDU', () => {
  const out = run(APP.ctx, `(() => {
    try {
      ${SETUP}
      const solo = _exportInternals._buildRackSvgs()[0];
      const ob = (d, p) => ({ connectionOvr: { deviceId: d, deviceName: d.toUpperCase(), portName: p } });
      state.nodes.push(
        { id:'srv', type:'server', name:'SRV-1', rackId:rid, rackU:9, sizeU:2, powerInlets:[{ label:'A', type:'iec-60320-c14' }, { label:'F', type:'nema-5-15p', face:'front' }], rearItems:[{ kind:'fan', type:'fan-40', face:'front' }] },
        { id:'pdu', type:'pdu', name:'PDU-A', rackId:rid, rackU:12, sizeU:1, pduOutletCount:8, powerInlets:[{ type:'iec-60320-c20' }], powerOutlets:[ob('srv','A'), ob('srv','F')] });
      if (typeof _invalidateIdx === 'function') _invalidateIdx();
      const e = _exportInternals._buildRackSvgs()[0];
      const paths = s => (s.match(/<path d="M[^"]* C[^"]*" fill="none" stroke="#f5a623"/g) || []).length;
      return JSON.stringify({ ok:true,
        soloKeys: Object.keys(solo).sort(), soloHasRear: 'rearSvg' in solo,
        keys: Object.keys(e).sort(), titolo: /retro<\\/text>/.test(e.rearSvg),
        cavoRetro: paths(e.rearSvg), cavoFronte: paths(e.svg),
        classi: /class="pc-/.test(e.svg + e.rearSvg),
        stessaMisura: e.svg.match(/viewBox="([^"]+)"/)[1] === e.rearSvg.match(/viewBox="([^"]+)"/)[1],
        fronteConPrese: (e.svg.match(/>8<\\/text>/g) || []).length,
        lang: _exportInternals._pdfLang(),
      });
    } catch(err){ return JSON.stringify({ ok:false, err:String(err&&err.stack||err) }); }
  })()`);
  const r = JSON.parse(out);
  assert.ok(r.ok, 'lancia: ' + r.err);
  assert.deepEqual(r.soloKeys, ['rackId', 'rackName', 'svg'], 'un rack di soli frontali (switch, patch, ups): nessun `rearSvg`, la forma di sempre');
  assert.equal(r.soloHasRear, false);
  assert.deepEqual(r.keys, ['rackId', 'rackName', 'rearSvg', 'svg']);
  assert.ok(r.titolo, 'il titolo del retro dice «retro»');
  assert.equal(r.cavoRetro, 1, 'dietro il cavo dell\'ingresso A');
  assert.equal(r.cavoFronte, 1, 'davanti il cavo dell\'ingresso dichiarato sul fronte');
  assert.equal(r.classi, false, 'nessuna classe del CSS nell\'SVG: il PDF non le applica');
  assert.ok(r.stessaMisura, 'fronte e retro hanno le stesse dimensioni');
  assert.ok(r.fronteConPrese >= 1, 'il fronte mostra le prese del PDU, come lo schermo');
  assert.equal(r.lang, 'it');
});

'use strict';
// ============================================================
// Formato 1 → 2 nell'app viva: la subnet esce dalla VLAN, ma a schermo non
// cambia niente.
// ============================================================
// Il modello puro ha i suoi test (test/ipam-model.test.js). Qui si verifica il
// GIUNTO: _migrateState al caricamento, e la scrittura dal pannello VLAN. È il
// punto dove un refactor del genere fa il danno vero — i dati si spostano e i
// lettori guardano ancora la casa vecchia, così la subnet sparisce dal pannello
// senza che nessun test puro se ne accorga.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { loadApp, run } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');
let APP;
test('load app (ipam-prefix)', () => { APP = loadApp(ROOT); assert.ok(APP.ctx); });

// Progetto in formato 2.8.x: la subnet è un campo della VLAN.
const LEGACY = `{
  schemaVersion: 1,
  nodes: [{ id:'sw1', type:'switch', name:'SW1', ip:'192.168.20.10' }],
  racks: [], links: [], ports: {},
  vlanColors: { 20:'#00d4ff' }, vlanNames: { 20:'Uffici' },
  ipam: { vlans: { 20: { subnet:'192.168.20.0/24', gateway:'192.168.20.1', dns:'1.1.1.1', gatewayNodeId:'sw1' } } }
}`;

test('_migrateState: la subnet diventa un prefisso e il riepilogo non cambia', () => {
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState(${LEGACY});
    return JSON.stringify({
      version: state.schemaVersion,
      prefixes: state.ipam.prefixes,
      leftOnVlan: state.ipam.vlans['20'],
      view: _vlanIpam(20),
      usageCidr: !!_ipamUsageForVlan(20).cidr,
    });
  })()`);
  const r = JSON.parse(out);

  // Dall'1 si sale alla versione CORRENTE (oggi 3: dal 2 al 3 la forma e' cresciuta senza un passo di migrazione), non a un numero fisso.
  assert.strictEqual(r.version, require('../lib/project-format.js').PROJECT_STATE_SCHEMA_VERSION, 'lo schema sale alla versione corrente');
  assert.deepStrictEqual(r.prefixes, [
    { cidr: '192.168.20.0/24', vlan: 20, gateway: '192.168.20.1', dns: '1.1.1.1' },
  ]);
  // il binding SVI è per-VLAN: resta dov'era, non è un attributo del prefisso
  assert.deepStrictEqual(r.leftOnVlan, { gatewayNodeId: 'sw1' });
  // la VISTA ricompone quello che il pannello si aspetta di leggere
  assert.strictEqual(r.view.subnet, '192.168.20.0/24');
  assert.strictEqual(r.view.gateway, '192.168.20.1');
  assert.strictEqual(r.view.gatewayNodeId, 'sw1');
  assert.strictEqual(r.usageCidr, true, 'l\'occupazione trova ancora il CIDR');
});

test('_migrateState: rieseguirlo su uno stato già migrato non duplica nulla', () => {
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState(${LEGACY});
    const first = JSON.stringify(state.ipam);
    state = _migrateState(state);
    return JSON.stringify({ same: JSON.stringify(state.ipam) === first, n: state.ipam.prefixes.length });
  })()`);
  const r = JSON.parse(out);
  assert.strictEqual(r.n, 1);
  assert.strictEqual(r.same, true);
});

test('updateVlanIpam: scrive nel prefisso, non nella VLAN', () => {
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
                            vlanColors:{ 30:'#39d353' }, vlanNames:{}, ipam:{ vlans:{}, prefixes:[] } });
    updateVlanIpam(30, 'gateway', '10.0.30.1');      // gateway PRIMA della subnet
    const orphan = JSON.stringify(state.ipam);
    updateVlanIpam(30, 'subnet', '10.0.30.0/24');    // arriva la subnet
    const afterSubnet = JSON.parse(JSON.stringify(state.ipam));
    updateVlanIpam(30, 'subnet', '10.0.31.0/24');    // rinomina il CIDR
    const renamed = JSON.parse(JSON.stringify(state.ipam));
    updateVlanIpam(30, 'subnet', '');                // svuota
    return JSON.stringify({ orphan, afterSubnet, renamed, cleared: state.ipam.prefixes });
  })()`);
  const r = JSON.parse(out);

  // senza subnet non c'è un prefisso a cui appartenere: il gateway resta sulla VLAN
  assert.deepStrictEqual(JSON.parse(r.orphan), { vlans: { 30: { gateway: '10.0.30.1' } }, prefixes: [] });
  // appena la subnet arriva, il gateway orfano ci entra dentro e la VLAN si svuota
  assert.deepStrictEqual(r.afterSubnet.prefixes,
    [{ cidr: '10.0.30.0/24', vlan: 30, source: 'manual', gateway: '10.0.30.1' }]);
  assert.strictEqual(r.afterSubnet.vlans['30'], undefined);
  // rinominare il CIDR non butta via il gateway
  assert.strictEqual(r.renamed.prefixes.length, 1);
  assert.strictEqual(r.renamed.prefixes[0].cidr, '10.0.31.0/24');
  assert.strictEqual(r.renamed.prefixes[0].gateway, '10.0.30.1');
  // svuotare la subnet toglie il prefisso
  assert.deepStrictEqual(r.cleared, []);
});

test('cancellare una VLAN lascia le sue reti, senza VLAN (e le altre non si toccano)', () => {
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{ 20:'#00d4ff' }, vlanNames:{},
      ipam:{ vlans:{}, prefixes:[
        { cidr:'192.168.20.0/24', vlan:20 },
        { cidr:'10.0.0.0/30', vlan:null, name:'punto-punto R1-R2' },
      ] } });
    deleteVlanColor(20);
    return JSON.stringify(state.ipam.prefixes);
  })()`);
  // la rete e' un oggetto a parte: perde solo il suo campo VLAN
  assert.deepStrictEqual(JSON.parse(out), [{ cidr: '192.168.20.0/24', vlan: null }, { cidr: '10.0.0.0/30', vlan: null, name: 'punto-punto R1-R2' }]);
});

// ── L'interfaccia: dichiarare le reti ───────────────────────────────────────
// Il criterio del piano, alla lettera: si dichiara una /64 accanto a una /24 e
// una /30 senza VLAN.
test('il pannello: una /64 accanto a una /24, e una /30 senza VLAN', () => {
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[
      { id:'sw1', type:'switch', name:'SW1', ip:'192.168.20.10' },
    ], racks:[], links:[], ports:{}, vlanColors:{ 20:'#00d4ff' }, vlanNames:{ 20:'Uffici' },
      ipam:{ vlans:{}, prefixes:[] } });
    _prefixOpen.clear(); _netsBad = '';

    // Una rete nasce senza VLAN; l'appartenenza si scrive dalla tendina del
    // dettaglio, che è l'unico posto dove quel campo si tocca.
    addDeclaredNetworks('192.168.20.0/24, 2001:db8:0:14::/64, 10.0.0.0/30');
    updatePrefixField(prefixKey('192.168.20.0/24'), 'vlan', '20');
    updatePrefixField(prefixKey('2001:db8:0:14::/64'), 'vlan', '20');   // dual-stack: prima se ne perdeva una
    updatePrefixField(prefixKey('10.0.0.0/30'), 'name', 'punto-punto R1-R2');

    selType = null; selId = null; renderProps();
    const html = document.getElementById('props-panel').innerHTML;
    // Il pannello ha due superfici sulle stesse reti: la card VLAN (appartenenza)
    // e la sezione «Reti» (tutte). Ognuna va letta sulla SUA parte, o l'altra
    // renderebbe vera un'asserzione per il motivo sbagliato.
    const nets = section(html, 'floor-nets');
    const netRows = nets.split('class="net-pline').filter(c => !c.includes('vlan-prow')).join('');
    return JSON.stringify({
      prefixes: state.ipam.prefixes,
      hasNetsSection: !!nets,
      // «Reti e VLAN» e' UNA sezione: non ce n'e' una seconda per le VLAN.
      noVlanSection: !html.includes('data-section="floor-vlan"'),
      // Le reti le mostra tutte e tre, VLAN o no.
      netsHasAll: ['192.168.20.0/24','2001:db8:0:14::/64','10.0.0.0/30'].every(c => nets.includes(c)),
      // La VLAN 20 ha due reti di fila: UN blocco, la pillola sta sulla prima. La /30 non ne ha: «senza».
      // (le righe delle VLAN senza rete — qui la VLAN 1 di default — stanno a parte, in fondo)
      vlanPills: (netRows.match(/class="net-chip-vlan"/g) || []).length,
      contRows: (netRows.match(/class="net-prow [^"]*\\bcont\\b/g) || []).length,
      noVlanRows: (netRows.match(/net-prow-novlan/g) || []).length,
    });
  })()`);
  const r = JSON.parse(out);

  assert.strictEqual(r.prefixes.length, 3);
  assert.deepStrictEqual(r.prefixes.map(p => p.cidr),
    ['192.168.20.0/24', '2001:db8:0:14::/64', '10.0.0.0/30']);
  assert.deepStrictEqual(r.prefixes.map(p => p.vlan), [20, 20, null]);
  assert.strictEqual(r.prefixes[2].name, 'punto-punto R1-R2');

  assert.strictEqual(r.hasNetsSection, true, 'la sezione «Reti» c\'è');
  assert.strictEqual(r.noVlanSection, true, 'Reti e VLAN sono un elenco solo');
  assert.strictEqual(r.vlanPills, 1, 'il dual-stack sta in un blocco: la pillola della VLAN 20 compare una volta');
  assert.strictEqual(r.contRows, 1, 'la seconda rete della VLAN continua il blocco');
  assert.strictEqual(r.noVlanRows, 1, 'la /30 non appartiene a nessuna VLAN');
  assert.strictEqual(r.netsHasAll, true, 'l\'elenco le mostra tutte');
});

// ── La sezione «Reti»: tutte le reti, la VLAN e` un'etichetta ────────────────

test('«Reti»: una riga per rete, ordinate per indirizzo, VLAN come badge', () => {
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{ 20:'#00d4ff' }, vlanNames:{ 20:'Uffici' },
      ipam:{ vlans:{}, prefixes:[
        { cidr:'192.168.20.0/24', vlan:20 },
        { cidr:'2001:db8:0:14::/64', vlan:20 },
        { cidr:'10.0.0.0/30', vlan:null, source:'dcim' },
      ] } });
    _prefixOpen.clear(); _netsBad = '';
    selType = null; selId = null; renderProps();
    const html = document.getElementById('props-panel').innerHTML;
    const nets = section(html, 'floor-nets');
    // L'ordine a schermo, letto dalle righe del piano — che sono l'UNICO elenco:
    // i chip che ripetevano gli stessi prefissi sopra non ci sono piu'.
    const order = [...nets.matchAll(/class="net-prow-cidr">([^<]+)</g)].map(m => m[1]);
    // le righe delle VLAN senza rete (qui la VLAN 1 di default) stanno in fondo e non sono reti
    const netRows = nets.split('class="net-pline').filter(c => !c.includes('vlan-prow')).join('class="net-pline');
    return JSON.stringify({
      order,
      rows: (netRows.match(/class="net-prow[ "]/g) || []).length,
      clickable: (netRows.match(/class="net-prow[^"]*" data-act="prefix-expand"/g) || []).length,
      noChips: !nets.includes('net-chip-cidr'),
      vlanBadges: (netRows.match(/net-chip-vlan/g) || []).length,
      dcimBadge: nets.includes('drift-net-tag is-decl'),
      // nessuna riga selezionata → nessun dettaglio aperto
      detailHidden: !nets.includes('net-detail'),
      // «Aggiungi rete» sta DOPO il piano
      addAfterPlan: nets.indexOf('net-addrow') > nets.lastIndexOf('class="net-prow'),
      // L'elenco ha le colonne nominate, e sta PRIMA della prima riga.
      head: nets.indexOf('net-phead') >= 0 && nets.indexOf('net-phead') < nets.indexOf('class="net-prow'),
      // La barra d'occupazione: una per riga, ma su IPv6 e' la traccia VUOTA —
      // 2^64 indirizzi non sono una barra di riempimento, e disegnarne una a zero
      // sarebbe la stessa cifra inventata di «0 / 0 · null%».
      bars: (netRows.match(/class="net-prow-bar[ "]/g) || []).length,
      emptyBars: (netRows.match(/net-prow-bar empty/g) || []).length,
      // Il colore della VLAN e' una pallina, non il colore del testo.
      vlanDots: (netRows.match(/vlan-dot/g) || []).length,
      vlanTextColored: /net-chip-vlan" style="color:/.test(nets),
    });
  })()`);
  const r = JSON.parse(out);
  // Per INDIRIZZO, non per VLAN ne` per ordine di dichiarazione: prima le v4 in
  // ordine numerico, poi le v6.
  assert.deepStrictEqual(r.order, ['10.0.0.0/30', '192.168.20.0/24', '2001:db8:0:14::/64']);
  assert.strictEqual(r.rows, 3, 'una riga per rete, comprese quelle con VLAN');
  assert.strictEqual(r.clickable, 3, 'ogni riga apre il dettaglio della sua rete');
  assert.strictEqual(r.noChips, true, 'niente doppio elenco: i chip sono spariti');
  assert.strictEqual(r.vlanBadges, 1, 'la VLAN e` un badge sulla prima rete del blocco (le due reti della 20 sono di fila); la rete senza non ne ha');
  assert.strictEqual(r.dcimBadge, true, 'la provenienza dell\'import si vede sulla riga');
  assert.strictEqual(r.detailHidden, true);
  assert.strictEqual(r.addAfterPlan, true, '«Aggiungi rete» sta sotto il piano');
  assert.strictEqual(r.head, true, 'le colonne sono nominate, in cima all\'elenco');
  assert.strictEqual(r.bars, 3, 'una cella d\'occupazione per riga');
  assert.strictEqual(r.emptyBars, 1, 'su IPv6 la traccia e\' vuota: la capacita\' non si conta');
  assert.strictEqual(r.vlanDots, 1, 'il colore della VLAN e\' una pallina');
  assert.strictEqual(r.vlanTextColored, false, 'e non il colore del testo: in rosso sembrerebbe un errore');
});

test('«Reti»: il conflitto si vede nell\'elenco, e le famiglie diverse non lo sono', () => {
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{ 20:'#00d4ff', 30:'#39d353' }, vlanNames:{},
      ipam:{ vlans:{}, prefixes:[
        { cidr:'10.50.0.0/24', vlan:20 },
        { cidr:'10.50.0.128/25', vlan:30 },      // dentro la precedente: conflitto
        { cidr:'2001:db8::/64', vlan:20 },       // dual-stack sulla 20: NON e' un conflitto
      ] } });
    _prefixOpen.clear(); _netsBad = '';
    selType = null; selId = null; renderProps();
    const html = document.getElementById('props-panel').innerHTML;
    const nets = section(html, 'floor-nets');
    return JSON.stringify({
      clashRows: (nets.match(/net-prow clash/g) || []).length,
      notes: (nets.match(/net-clashnote/g) || []).length,
      preview: /props-collapsible-preview warn">([^<]*)</.exec(nets)?.[1] || '',
    });
  })()`);
  const r = JSON.parse(out);
  assert.strictEqual(r.clashRows, 2, 'le due che si pestano i piedi, non la terza');
  assert.strictEqual(r.notes, 1, 'una nota sola, sotto la seconda delle due');
  assert.match(r.preview, /3 reti · 3 VLAN/);
  assert.match(r.preview, /1 in conflitto/);
});

test('«Reti»: la riga aperta mostra il dettaglio sotto di se`, e la × cancella davvero', () => {
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{ 20:'#00d4ff' }, vlanNames:{},
      ipam:{ vlans:{}, prefixes:[{ cidr:'192.168.20.0/24', vlan:20, gateway:'192.168.20.1', dns:'1.1.1.1' }] } });
    _prefixOpen.clear(); _netsBad = '';
    selType = null; selId = null;
    togglePrefixOpen(prefixKey('192.168.20.0/24'));
    let html = document.getElementById('props-panel').innerHTML;
    let nets = section(html, 'floor-nets');
    const open = {
      detail: nets.includes('net-detail'),
      // il dettaglio si apre SOTTO la sua riga, non in fondo alla lista
      underItsRow: nets.indexOf('net-detail') > nets.indexOf('class="net-prow'),
      rowSelected: /class="net-prow[^"]*\bsel\b/.test(nets),
      vlanSelect: nets.includes('data-field="vlan"'),
      gwChip: nets.includes('192.168.20.1'),
      dnsField: nets.includes('data-field="dns"'),
      // La chiusura si VEDE: un chevron nell'intestazione del dettaglio, non solo
      // il ri-clic sulla riga. E non è una ×, che qui cancellerebbe la rete.
      // (niente backtick in questo blocco: è dentro un template literal)
      closeBtn: /class="net-detail-x"[^>]*data-act="prefix-expand"/.test(nets),
      closeIsNotAnX: !/class="net-detail-x"[^>]*><i class="fas fa-times/.test(nets),
    };
    // Il chevron chiude e basta: la rete resta.
    togglePrefixOpen(prefixKey('192.168.20.0/24'));
    const afterClose = document.getElementById('props-panel').innerHTML;
    const closed = {
      noDetail: !section(afterClose, 'floor-nets').includes('net-detail'),
      stillThere: state.ipam.prefixes.length,
    };
    removeDeclaredPrefix(prefixKey('192.168.20.0/24'));
    return JSON.stringify({ open, closed, left: state.ipam.prefixes.length });
  })()`);
  const r = JSON.parse(out);
  assert.strictEqual(r.open.detail, true, 'il dettaglio si apre sotto il campo');
  assert.strictEqual(r.open.vlanSelect, true, 'la VLAN si cambia da qui');
  assert.strictEqual(r.open.gwChip, true, 'il gateway e` a chip');
  assert.strictEqual(r.open.dnsField, true, 'il DNS resta un campo');
  assert.strictEqual(r.open.closeBtn, true, 'il dettaglio ha un modo VISIBILE di chiudersi');
  assert.strictEqual(r.open.closeIsNotAnX, true, 'e non e` una ×, che qui cancella la rete');
  assert.strictEqual(r.closed.noDetail, true, 'chiuso, il dettaglio sparisce');
  assert.strictEqual(r.closed.stillThere, 1, 'chiudere non cancella');
  assert.strictEqual(r.left, 0, 'la × di «Reti» cancella la rete dal documento');
});

test('«Reti»: la lista a virgole entra tutta, e cio` che non si parsa resta nel campo', () => {
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{}, vlanNames:{}, ipam:{ vlans:{}, prefixes:[] } });
    _prefixOpen.clear(); _netsBad = '';
    selType = null; selId = null;
    addDeclaredNetworks('192.168.20.7/24, 2001:db8::/32, non-una-rete');
    const html = document.getElementById('props-panel').innerHTML;
    const nets = section(html, 'floor-nets');
    return JSON.stringify({
      cidrs: state.ipam.prefixes.map(p => p.cidr),
      vlans: state.ipam.prefixes.map(p => p.vlan),
      bad: _netsBad,
      fieldKeepsBad: nets.includes('non-una-rete'),
      fieldIsRed: nets.includes('net-addrow bad'),
    });
  })()`);
  const r = JSON.parse(out);
  // Host azzerato: chi scrive .7/24 intende la /24.
  assert.deepStrictEqual(r.cidrs, ['192.168.20.0/24', '2001:db8::/32']);
  assert.deepStrictEqual(r.vlans, [null, null], 'da «Reti» si dichiara senza VLAN');
  assert.strictEqual(r.bad, 'non-una-rete');
  assert.strictEqual(r.fieldKeepsBad, true, 'quello che non si parsa RESTA nel campo');
  assert.strictEqual(r.fieldIsRed, true);
});

test('«Reti»: il selettore VLAN produce null, mai «VLAN 0»', () => {
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{ 20:'#00d4ff' }, vlanNames:{},
      ipam:{ vlans:{}, prefixes:[{ cidr:'192.168.20.0/24', vlan:20 }] } });
    _prefixOpen.clear(); _netsBad = '';
    selType = null; selId = null;
    const k = prefixKey('192.168.20.0/24');
    updatePrefixField(k, 'vlan', '');          // «—» dalla tendina
    const detached = state.ipam.prefixes[0].vlan;
    updatePrefixField(k, 'vlan', '30');        // una VLAN che non e' in palette
    const reattached = state.ipam.prefixes[0].vlan;
    return JSON.stringify({ detached, reattached, typeOf: typeof reattached, inPalette: !!state.vlanColors[30] });
  })()`);
  const r = JSON.parse(out);
  assert.strictEqual(r.detached, null, '«—» stacca: null, non 0');
  assert.strictEqual(r.reattached, 30);
  assert.strictEqual(r.typeOf, 'number', 'un numero, come lo scrive l\'import DCIM');
  assert.strictEqual(r.inPalette, true, 'una VLAN scelta e non in palette entra nella palette');
});

// Il cassetto IPAM della card VLAN non c'e' piu': al suo posto un campo di sola
// APPARTENENZA. I fatti che i test qui sotto verificavano restano veri — cambia
// dove si leggono.

test('dual-stack: le due reti della VLAN stanno nello stesso blocco, senza linea in mezzo e senza scritte', () => {
  const out = run(APP.ctx, `(() => {
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{ 20:'#00d4ff' }, vlanNames:{},
      ipam:{ vlans:{}, prefixes:[
        { cidr:'192.168.20.0/24', vlan:20, gateway:'192.168.20.1' },
        { cidr:'2001:db8:0:14::/64', vlan:20, source:'dcim', description:'Uffici v6' },
      ] } });
    _prefixOpen.clear(); _netsBad = '';
    selType = null; selId = null; renderProps();
    const nets = section(document.getElementById('props-panel').innerHTML, 'floor-nets');
    return JSON.stringify({
      v4: nets.includes('192.168.20.0/24'),
      v6: nets.includes('2001:db8:0:14::/64'),
      // la prima riga del blocco non ha linea sotto; la seconda continua e non ripete la pillola
      joined: /net-pline joined"/.test(nets),
      cont: /class="net-prow [^"]*\\bcont\\b/.test(nets),
      pills: (nets.split('class="net-pline').filter(c => !c.includes('vlan-prow')).join('').match(/class="net-chip-vlan"/g) || []).length,
      noSecondSubnetLabel: !/second|seconda/i.test(nets),
      dcimBadge: nets.includes('drift-net-tag is-decl'),
      // com'e' fatta la rete si dice nel suo dettaglio, non nell'elenco
      noGwField: !nets.includes('data-field="gateway"'),
      noDesc: !nets.includes('Uffici v6'),
      noDrawer: !nets.includes('vlan-ipam-toggle'),
    });
  })()`);
  const r = JSON.parse(out);
  assert.strictEqual(r.v4, true);
  assert.strictEqual(r.v6, true, 'il dual-stack si vede: due righe');
  assert.strictEqual(r.joined, true, 'tra le due reti della stessa VLAN non c\'e\' linea');
  assert.strictEqual(r.cont, true, 'la seconda continua il blocco');
  assert.strictEqual(r.pills, 1, 'e non ripete la pillola della VLAN');
  assert.strictEqual(r.noSecondSubnetLabel, true, 'senza la scritta «seconda subnet»');
  assert.strictEqual(r.dcimBadge, true, 'la provenienza DCIM si distingue');
  assert.strictEqual(r.noGwField, true, 'nell\'elenco si legge QUALI reti, non come sono fatte');
  assert.strictEqual(r.noDesc, true);
  assert.strictEqual(r.noDrawer, true);
});

test('la scheda di una rete ha sotto la scheda della sua VLAN: vale per tutte le sue reti', () => {
  const out = run(APP.ctx, `(() => {
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{ 20:'#00d4ff' }, vlanNames:{ 20:'Uffici' },
      ipam:{ vlans:{}, prefixes:[
        { cidr:'192.168.20.0/24', vlan:20 }, { cidr:'2001:db8:0:14::/64', vlan:20 }, { cidr:'10.0.0.0/30', vlan:null },
      ] } });
    _prefixOpen.clear(); _netsBad = '';
    selType = null; selId = null;
    togglePrefixOpen(prefixKey('192.168.20.0/24'));
    const nets = section(document.getElementById('props-panel').innerHTML, 'floor-nets');
    const block = nets.slice(nets.indexOf('vlan-block'));
    // una rete senza VLAN: la sua scheda non ha il blocco VLAN
    _prefixOpen.clear(); togglePrefixOpen(prefixKey('10.0.0.0/30'));
    const bare = section(document.getElementById('props-panel').innerHTML, 'floor-nets');
    return JSON.stringify({
      netFirst: nets.indexOf('net-detail') > 0 && nets.indexOf('net-detail') < nets.indexOf('vlan-block'),
      blocks: (nets.match(/class="vlan-detail vlan-block"/g) || []).length,
      says: /VLAN <b>20<\\/b> · vale per le sue 2 reti/.test(nets),
      fields: ['data-change="vlan-name"', 'data-change="vlan-color"', 'data-act="vlan-guest-toggle"', 'data-act="vlan-mgmt-toggle"',
               'data-act="vlan-native-toggle"', 'data-act="vlan-voice-toggle"', 'data-act="vlan-delete"'].every(f => block.includes(f)),
      // il campo VLAN e' UNO, sulla rete: la scheda della VLAN non ne ha un secondo
      noCidrInBlock: !block.includes('data-field="cidr"') && !block.includes('data-field="vlan"'),
      bareHasNoBlock: !bare.includes('vlan-block'),
    });
  })()`);
  const r = JSON.parse(out);
  assert.strictEqual(r.netFirst, true, 'prima la rete, sotto la sua VLAN');
  assert.strictEqual(r.blocks, 1, 'una scheda VLAN sola');
  assert.strictEqual(r.says, true, 'dice per quante reti vale');
  assert.strictEqual(r.fields, true, 'nome, colore, tipi, assegnazione ai telefoni e cestino: nessun campo di prima si perde');
  assert.strictEqual(r.noCidrInBlock, true, 'l\'appartenenza resta un campo solo, sulla rete');
  assert.strictEqual(r.bareHasNoBlock, true, 'una rete senza VLAN non ha la scheda VLAN');
});

test('la card VLAN: il chip apre «Reti» sulla rete giusta, senza toccare niente', () => {
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{ 20:'#00d4ff' }, vlanNames:{},
      ipam:{ vlans:{}, prefixes:[
        { cidr:'192.168.20.0/24', vlan:20 }, { cidr:'10.0.0.0/30', vlan:null },
      ] } });
    _prefixOpen.clear(); _netsBad = '';
    setPropsSectionState('floor-nets', false);
    selType = null; selId = null; renderProps();
    const before = JSON.stringify(state.ipam.prefixes);
    // la funzione dietro l'azione delegata 'net-goto' del chip
    openNetInNets(prefixKey('192.168.20.0/24'));
    const html = document.getElementById('props-panel').innerHTML;
    const nets = section(html, 'floor-nets');
    return JSON.stringify({
      sectionOpened: _propsSectionIsOpen('floor-nets'),
      openKeys: [..._prefixOpen],
      detailOf: (/net-detail-hd[\\s\\S]*?<b>([^<]+)</.exec(nets) || [])[1],
      unchanged: JSON.stringify(state.ipam.prefixes) === before,
    });
  })()`);
  const r = JSON.parse(out);
  assert.strictEqual(r.sectionOpened, true, '«Reti» si apre se era chiusa');
  assert.deepStrictEqual(r.openKeys, ['192.168.20.0/24'], 'si apre il dettaglio di QUELLA rete');
  assert.strictEqual(r.detailOf, '192.168.20.0/24');
  assert.strictEqual(r.unchanged, true, 'navigare non scrive: il documento non si muove');
});

test('gateway: l\'INDIRIZZO dice chi risponde, la card VLAN dice quale APPARATO instrada', () => {
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[
      { id:'rt1', type:'router', name:'RT1', ip:'192.168.20.1' },
    ], racks:[], links:[], ports:{}, vlanColors:{ 20:'#00d4ff', 30:'#39d353' }, vlanNames:{},
      ipam:{ vlans:{}, prefixes:[
        { cidr:'192.168.20.0/24', vlan:20, gateway:'192.168.20.1' },   // un device ce l'ha
        { cidr:'10.0.30.0/24', vlan:30, gateway:'10.0.30.254' },        // nessuno ce l'ha
      ] } });
    _prefixOpen.clear(); _netsBad = '';
    togglePrefixOpen(prefixKey('192.168.20.0/24'));
    togglePrefixOpen(prefixKey('10.0.30.0/24'));
    selType = null; selId = null; renderProps();
    const html = document.getElementById('props-panel').innerHTML;
    const nets = section(html, 'floor-nets');
    // la scheda della VLAN e' la parte che segue il suo marcatore (tutto cio' che sta dopo la prima rete aperta)
    const vlanPart = nets.slice(nets.indexOf('vlan-block'));
    return JSON.stringify({
      // «chi risponde a questo indirizzo» sta accanto all'INDIRIZZO, cioè in «Reti»
      answersInDetail: nets.includes('RT1'),
      noneInDetail: nets.includes('Nessun apparato documentato ha questo IP'),
      // e il rimedio — le due sole cose che possono essere successe — sta nel tooltip
      noneSaysWhatToDo: nets.includes('o manca dal progetto, o l') && nets.includes('data-tip='),
      // e NON nella card VLAN, dove l'indirizzo non si vede né si corregge
      noOrphanInVlanCard: !vlanPart.includes('non corrisponde a nessun device'),
      // la card VLAN parla dell'APPARATO, con un nome che non dice «gateway»
      routedByLabel: vlanPart.includes('Instradata da'),
      // e quando lo deduce, nomina l'indirizzo da cui l'ha dedotto
      saysFromWhichIp: vlanPart.includes('dedotto dall') && vlanPart.includes('192.168.20.1'),
    });
  })()`);
  const r = JSON.parse(out);
  assert.strictEqual(r.answersInDetail, true, 'il dettaglio dice quale apparato risponde all\'indirizzo');
  assert.strictEqual(r.noneInDetail, true, 'e lo dice anche quando non risponde nessuno');
  assert.strictEqual(r.noneSaysWhatToDo, true, 'e il rimedio resta raggiungibile: nel tooltip');
  assert.strictEqual(r.noOrphanInVlanCard, true, 'l\'avviso non sta piu` dove l\'IP non si vede');
  assert.strictEqual(r.routedByLabel, true, '«Instradata da»: e` l\'apparato, non l\'indirizzo');
  assert.strictEqual(r.saysFromWhichIp, true, 'e dice da quale indirizzo l\'ha dedotto');
});

test('una VLAN senza rete: un gateway orfano non sparisce dalla vista', () => {
  // Vecchio progetto con il gateway scritto e la subnet no: la migrazione lo
  // lascia sul record VLAN, e la card lo dice invece di ignorarlo.
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:1, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{ 40:'#f1e05a' }, vlanNames:{},
      ipam:{ vlans:{ 40:{ gateway:'10.0.40.1' } } } });
    _prefixOpen.clear(); _netsBad = '';
    selType = null; selId = null; renderProps();
    const html = document.getElementById('props-panel').innerHTML;
    const nets = section(html, 'floor-nets');   // la VLAN senza rete e' una riga in fondo, che dice l'indirizzo rimasto
    return nets.includes('10.0.40.1') ? 'visibile' : 'sparito';
  })()`);
  assert.strictEqual(out, 'visibile');
});

test('la scheda VLAN: il legame con l\'SVI resta qui — e` un device, non un attributo della rete', () => {
  const out = run(APP.ctx, `(() => {
    // Una SEZIONE del pannello, dal suo marcatore al successivo: cosi il test
    // guarda dentro la fisarmonica giusta invece che 'prima/dopo' un offset.
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[{ id:'rt1', type:'router', name:'RT1', ip:'192.168.20.1' }],
      racks:[], links:[], ports:{}, vlanColors:{ 20:'#00d4ff' }, vlanNames:{},
      ipam:{ vlans:{ 20:{ gatewayNodeId:'rt1' } }, prefixes:[{ cidr:'192.168.20.0/24', vlan:20, gateway:'192.168.20.1' }] } });
    _prefixOpen.clear(); _netsBad = '';
    selType = null; selId = null;
    togglePrefixOpen(prefixKey('192.168.20.0/24'));   // la scheda della VLAN sta sotto quella della rete
    const html = document.getElementById('props-panel').innerHTML;
    const vlanPart = section(html, 'floor-nets');
    return JSON.stringify({
      bindingInCard: vlanPart.includes('data-change="l3-gw-select"'),
      keptOnVlan: state.ipam.vlans['20'].gatewayNodeId,
    });
  })()`);
  const r = JSON.parse(out);
  assert.strictEqual(r.bindingInCard, true, 'il selettore del device gateway sta nella scheda VLAN');
  assert.strictEqual(r.keptOnVlan, 'rt1', 'e il legame resta sul record della VLAN');
});

test('⚠️ la scelta del device gateway NON accetta un valore digitato a mano', () => {
  // L'harness `_enableManualValueInProps` aggiunge «Personalizzato…» a ogni select del
  // pannello che non dichiari `data-no-manual`. Qui è un difetto, non una comodità: la
  // select è un RIFERIMENTO a un device del progetto, e la voce scriveva il suo
  // segnaposto come `gatewayNodeId` — un legame che non punta a niente, con il
  // suggerimento «il device gateway scelto non esiste più». Trovato provando l'app vera.
  const out = run(APP.ctx, `(() => {
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[{ id:'rt1', type:'router', name:'RT1', ip:'192.168.20.1' }],
      racks:[], links:[], ports:{}, vlanColors:{ 20:'#00d4ff' }, vlanNames:{},
      ipam:{ vlans:{ 20:{} }, prefixes:[{ cidr:'192.168.20.0/24', vlan:20, gateway:'192.168.20.1' }] } });
    _prefixOpen.clear(); _netsBad = '';
    selType = null; selId = null;
    togglePrefixOpen(prefixKey('192.168.20.0/24'));
    return section(document.getElementById('props-panel').innerHTML, 'floor-nets');
  })()`);
  const sel = (out.match(/<select[^>]*data-change="l3-gw-select"[^>]*>/) || [''])[0];
  assert.ok(sel, 'la select del device gateway c’è');
  assert.ok(/data-no-manual="1"/.test(sel), 'e rifiuta l’harness del valore libero');
});


// ── Reti e VLAN in un elenco solo ───────────────────────────────────────────

test('una VLAN senza rete sta in fondo all\'elenco, si apre da sola, e il cestino toglie la VLAN', () => {
  const out = run(APP.ctx, `(() => {
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{ 20:'#00d4ff', 55:'#f1e05a' }, vlanNames:{ 55:'Ospiti' },
      ipam:{ vlans:{}, prefixes:[{ cidr:'192.168.20.0/24', vlan:20 }] } });
    _prefixOpen.clear(); _netsBad = '';
    selType = null; selId = null; renderProps();
    const rows = () => { const n = section(document.getElementById('props-panel').innerHTML, 'floor-nets'); return n; };
    const first = rows();
    const lastNetRow = first.lastIndexOf('data-act="prefix-expand"');
    const l2Row = first.indexOf('data-act="vlan-expand" data-vid="55"');
    // la VLAN 55 non ha reti: si apre da sola con openVlanInFloor, e la scheda e' li'
    openVlanInFloor(55);
    const opened = rows();
    deleteVlanColor(55);
    return JSON.stringify({
      l2AfterNets: l2Row > lastNetRow && lastNetRow > 0,
      l2Says: first.includes('nessuna rete'),
      blockClosed: !first.includes('vlan-block'),
      blockOpen: opened.includes('class="vlan-detail vlan-block" data-vid="55"') && opened.includes('vale per le sue 0 reti'),
      gone: !('55' in state.vlanColors) && state.ipam.prefixes.length === 1 && state.ipam.prefixes[0].vlan === 20,
    });
  })()`);
  const r = JSON.parse(out);
  assert.strictEqual(r.l2AfterNets, true, 'le VLAN senza rete (solo L2) stanno in fondo, dopo le reti');
  assert.strictEqual(r.l2Says, true, 'e lo dicono: «nessuna rete»');
  assert.strictEqual(r.blockClosed, true, 'la scheda parte chiusa');
  assert.strictEqual(r.blockOpen, true, 'dalla dashboard una VLAN senza rete si apre da sola');
  assert.strictEqual(r.gone, true, 'eliminarla toglie solo lei');
});

test('openVlanInFloor: una VLAN che ha reti si apre sulla PRIMA rete, con sotto la sua scheda', () => {
  const out = run(APP.ctx, `(() => {
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{ 20:'#00d4ff', 30:'#39d353' }, vlanNames:{},
      ipam:{ vlans:{}, prefixes:[{ cidr:'192.168.20.0/24', vlan:20 }, { cidr:'10.0.30.0/24', vlan:30 }] } });
    _prefixOpen.clear(); _netsBad = ''; setPropsSectionState('floor-nets', false);
    selType = null; selId = null;
    const before = JSON.stringify(state.ipam.prefixes);
    openVlanInFloor(30);
    const nets = section(document.getElementById('props-panel').innerHTML, 'floor-nets');
    return JSON.stringify({
      sectionOpened: _propsSectionIsOpen('floor-nets'),
      openKeys: [..._prefixOpen],
      blockOf30: nets.includes('class="vlan-detail vlan-block" data-vid="30"'),
      noBlockOf20: !nets.includes('class="vlan-detail vlan-block" data-vid="20"'),
      unchanged: JSON.stringify(state.ipam.prefixes) === before,
    });
  })()`);
  const r = JSON.parse(out);
  assert.strictEqual(r.sectionOpened, true);
  assert.deepStrictEqual(r.openKeys, ['10.0.30.0/24']);
  assert.strictEqual(r.blockOf30, true);
  assert.strictEqual(r.noBlockOf20, true);
  assert.strictEqual(r.unchanged, true, 'navigare non scrive');
});

test('«Cancella tutte le VLAN» lascia TUTTE le reti, senza VLAN', () => {
  const out = run(APP.ctx, `(() => {
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{ 20:'#00d4ff' }, vlanNames:{},
      ipam:{ vlans:{}, prefixes:[{ cidr:'192.168.20.0/24', vlan:20 }, { cidr:'10.0.0.0/30', vlan:null }] } });
    // la conferma e' il modale dell'app: si preme «OK»
    clearAllVlans(); modalResolve(true);
    return JSON.stringify({ prefixes: state.ipam.prefixes, vlans: Object.keys(state.vlanColors) });
  })()`);
  const r = JSON.parse(out);
  assert.deepStrictEqual(r.prefixes.map(p => [p.cidr, p.vlan]), [['192.168.20.0/24', null], ['10.0.0.0/30', null]], 'le reti restano, senza VLAN');
});

test('l\'ordine per indirizzo non si rompe mai: si uniscono solo le reti della stessa VLAN gia\' consecutive', () => {
  const out = run(APP.ctx, `(() => {
    const section = (h, name) => {
      const i = h.indexOf('data-section="' + name + '"');
      if (i < 0) return '';
      const j = h.indexOf('data-section="', i + 1);
      return j < 0 ? h.slice(i) : h.slice(i, j);
    };
    state = _migrateState({ schemaVersion:2, nodes:[], racks:[], links:[], ports:{},
      vlanColors:{ 20:'#00d4ff', 30:'#39d353' }, vlanNames:{},
      ipam:{ vlans:{}, prefixes:[
        { cidr:'192.168.50.0/24', vlan:20 },     // lontana dalle altre due della 20: resta una riga sua, con la sua pillola
        { cidr:'10.10.20.0/24', vlan:20 },
        { cidr:'10.10.21.0/24', vlan:20 },       // di fila con la precedente: stesso blocco
        { cidr:'10.10.30.0/24', vlan:30 },
      ] } });
    _prefixOpen.clear(); _netsBad = '';
    selType = null; selId = null; renderProps();
    const nets = section(document.getElementById('props-panel').innerHTML, 'floor-nets');
    const netRows = nets.split('class="net-pline').filter(c => !c.includes('vlan-prow')).join('');
    return JSON.stringify({
      order: [...nets.matchAll(/class="net-prow-cidr">([^<]+)</g)].map(m => m[1]),
      pills: [...netRows.matchAll(/class="net-chip-vlan"[^>]*><i[^>]*><\\/i>(VLAN \\d+)/g)].map(m => m[1]),
      cont: (netRows.match(/class="net-prow [^"]*\\bcont\\b/g) || []).length,
    });
  })()`);
  const r = JSON.parse(out);
  assert.deepStrictEqual(r.order, ['10.10.20.0/24', '10.10.21.0/24', '10.10.30.0/24', '192.168.50.0/24'], 'sempre per indirizzo');
  assert.deepStrictEqual(r.pills, ['VLAN 20', 'VLAN 30', 'VLAN 20'], 'la prima della 20 e la lontana hanno ognuna la pillola; la 21 continua il blocco');
  assert.strictEqual(r.cont, 1, 'una sola riga continua un blocco');
});

// ============================================================
// DECLARATION-WRITEBACK — dal progetto al testo da scrivere sull'apparato (posizione), e il confronto con ciò che l'apparato dice
// (UMD-lite, browser + Node · puro · senza DOM · senza rete)
// ============================================================
// Fase 3 del piano «dichiarazioni sui dispositivi» (15/12/2026): se in InfraNet sposti un apparato da «Rack A, U 12» a «Rack B, U 5», l'apparato
// continua a dire «Rack A» finché qualcuno non lo riscrive. Qui si calcola, per ogni apparato, ciò che DOVREBBE dire (dal progetto), lo si
// confronta con ciò che DICE (l'ultima lettura di `sysLocation`) e si prepara il testo e le righe per scriverlo.
//
// ⚠️ InfraNet NON scrive sugli apparati, e questo modulo non ha rete: produce TESTO (una bozza Ansible, righe CLI, un CSV) che lancia una
// persona dopo averlo letto. Per questo:
//   · si tocca solo ciò che il progetto SA: rack e unità (le chiavi dichiarate come tali). Le altre chiavi già scritte sull'apparato (la sala, un
//     ticket) e il testo libero dopo il `|` si CONSERVANO; un testo non nel formato diventa il testo libero. Niente si butta;
//   · l'esito si decide sui VALORI (il rack per chiave, l'unità come numero), mai sul testo grezzo: una virgoletta o uno spazio in più non è una
//     differenza;
//   · si scrive solo dove la famiglia è una delle cinque PROVATE sul banco (Cisco IOS, Arista EOS, Junos, Aruba CX, MikroTik): per le altre
//     la riga dice «non so scrivere per questo» invece di inventare un comando;
//   · il testo che finisce in una riga di configurazione passa per un filtro che toglie virgolette, apici, barre rovesciate, `$`, parentesi
//     graffe e simili: un nome di rack scritto male non deve poter chiudere una stringa e aggiungere un comando;
//   · il testo è in ASCII (l'Arista perde gli accenti) e non supera i 255 caratteri di `sysLocation`; se serve, si accorcia il testo libero.
//
// Le righe per ogni famiglia sono quelle provate A MANO sul banco il 15/12/2026; NON sono ancora state collaudate con un playbook vero
// (la bozza lo dice in testa). Il contatto e le descrizioni di porta non sono qui: il progetto non ha un valore da scriverci.
// ============================================================
(function (root, factory) {
  const api = factory(
    typeof require === 'function' ? require('./declarations.js') : root,
    typeof require === 'function' ? require('./declaration-proposals.js') : root,
    typeof require === 'function' ? require('./rack-pair.js') : root,
    typeof require === 'function' ? require('./ansible-netos.js') : root,
  );
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this, function (D, P, RP, NOS) {
  'use strict';

  const _s = (v) => (v == null ? '' : String(v));

  // ── Il CATALOGO degli adattatori: la conoscenza dei costruttori sta nei DATI, non nel codice ──────────────────────────────────────────
  // Una voce per famiglia: come la si riconosce (`os` = l'`ansible_network_os` dell'inventario, o `match` sul testo), la riga che scrive la posizione,
  // il modulo Ansible con cui si manda e come si salva, e QUANTO e' stata provata. Il motore sotto non conosce nessun costruttore: legge questa
  // tabella. Una famiglia non in tabella non si scrive (niente si inventa); aggiungerne una e' aggiungere una voce, con `tested` che dice la verita'.
  //   tested.hand    = la riga e' stata scritta a mano sul banco e riletta dopo il riavvio (15/12/2026)
  //   tested.ansible = e' stata mandata con un playbook vero: NESSUNA lo e' ancora
  const ADAPTERS = Object.freeze({
    ios:      { label: 'Cisco IOS / IOS-XE', os: 'cisco.ios.ios', line: (t) => 'snmp-server location ' + t,
                module: { fq: 'cisco.ios.ios_config', arg: 'lines', save: 'save_when: modified' }, tested: { hand: true, ansible: false },
                session: { enter: ['configure terminal'], leave: ['end', 'write memory'] } },
    eos:      { label: 'Arista EOS', os: 'arista.eos.eos', line: (t) => 'snmp-server location ' + t,
                module: { fq: 'arista.eos.eos_config', arg: 'lines', save: 'save_when: modified' }, tested: { hand: true, ansible: false },
                session: { enter: ['configure terminal'], leave: ['end', 'write memory'] } },
    junos:    { label: 'Juniper Junos', os: 'junipernetworks.junos.junos', line: (t) => 'set snmp location "' + t + '"',
                module: { fq: 'junipernetworks.junos.junos_config', arg: 'lines', save: '' }, tested: { hand: true, ansible: false },
                session: { enter: ['configure'], leave: ['commit and-quit'] } },
    // senza virgolette: l'Aruba CX le terrebbe come parte del testo (misurato). Solo CX: gli Aruba piu' vecchi hanno un'altra riga.
    aoscx:    { label: 'Aruba AOS-CX', match: /aruba|aos-?cx/, matchAlso: /\bcx\b|aos-?cx/, line: (t) => 'snmp-server system-location ' + t,
                module: { fq: 'arubanetworks.aoscx.aoscx_config', arg: 'lines', save: 'save_when: modified' }, tested: { hand: true, ansible: false },
                session: { enter: ['configure terminal'], leave: ['end', 'write memory'] } },
    routeros: { label: 'MikroTik RouterOS', os: 'community.routeros.routeros', line: (t) => '/snmp set location="' + t + '"',
                module: { fq: 'community.routeros.command', arg: 'commands', save: '' }, tested: { hand: true, ansible: false } },
  });
  /** Le famiglie che il catalogo sa scrivere. */
  const FAMILIES = Object.freeze(Object.keys(ADAPTERS));
  const _BY_OS = {};
  for (const k of FAMILIES) if (ADAPTERS[k].os) _BY_OS[ADAPTERS[k].os] = k;

  /**
   * La famiglia dell'apparato, da ciò che il progetto dichiara e da ciò che l'apparato ha detto (la stessa fonte dell'inventario Ansible).
   * `null` se il catalogo non la conosce.
   */
  function deviceFamily(node, userFamilies) {
    const n = node || {};
    const sys = (n.integration && n.integration.system) || {};
    const model = { brand: n.brand, model: n.model, sysDescr: sys.sysDescr, platform: n.source && (n.source.platformName || n.source.platformSlug) };
    const os = NOS.vendorToNetworkOs(model);
    if (os && _BY_OS[os]) return _BY_OS[os];
    const hay = [model.brand, model.model, model.sysDescr, model.platform].map(_s).join(' ').toLowerCase();
    for (const k of FAMILIES) { const m = ADAPTERS[k]; if (m.match && m.match.test(hay) && (!m.matchAlso || m.matchAlso.test(hay))) return k; }
    // Il catalogo (provato) vince sempre; solo dopo le famiglie DICHIARATE dalla persona, nell'ordine in cui le ha scritte.
    for (const f of (Array.isArray(userFamilies) ? userFamilies : [])) if (f.match.some((w) => hay.includes(w))) return f.id;
    return null;
  }

  /**
   * L'adattatore di una famiglia: dal catalogo, o costruito da una famiglia DICHIARATA. Quella dichiarata si manda con il modulo neutro
   * `ansible.netcommon.cli_config` (sceglie il comando dal sistema operativo dell'inventario), non e' mai segnata come provata, e le sue righe
   * sono della persona: il `{testo}` si riempie, il resto non si tocca. Null se non la conosce nessuno dei due.
   */
  function adapterOf(family, userFamilies) {
    if (ADAPTERS[family]) return ADAPTERS[family];
    const f = (Array.isArray(userFamilies) ? userFamilies : []).find((x) => x.id === family);
    if (!f) return null;
    return { label: f.label, user: true, lines: (t) => f.lines.map((l) => l.split(D.PLACEHOLDER).join(t)),
      module: { fq: 'ansible.netcommon.cli_config', arg: 'config', block: true, save: '' }, tested: { hand: false, ansible: false } };
  }

  /** Toglie quello che in una riga di configurazione o in una stringa YAML potrebbe chiudere il testo o aggiungere un comando. */
  function cliSafe(text) {
    return _s(text).replace(/["'`\\$<>{}%^&*!~]+/g, '-').replace(/-{2,}/g, '-').replace(/\s+/g, ' ').trim();
  }

  /**
   * La stanza di un rack: il rettangolo «Stanza» disegnato in planimetria che CONTIENE il rack (l'icona del rack e' centrata su `x,y`). InfraNet non ha
   * un campo «stanza» su rack o apparati: la stanza e' un contenitore disegnato, e la si deduce come la presa del patch panel. Se il rack sta in piu'
   * rettangoli si prende il piu' piccolo (il piu' vicino); a pari area con nomi diversi, o in nessuno, o senza nome: niente (non si inventa).
   * @param {{ x?: number, y?: number }} rack
   * @param {any[]} nodes  il progetto: contano solo quelli di tipo `room`
   * @returns {string}
   */
  function roomOfRack(rack, nodes) {
    if (!rack || !Number.isFinite(rack.x) || !Number.isFinite(rack.y)) return '';
    let best = null, tie = false;
    for (const r of (Array.isArray(nodes) ? nodes : [])) {
      if (!r || r.type !== 'room' || !_s(r.name).trim()) continue;
      if (![r.x, r.y, r.w, r.h].every(Number.isFinite) || r.w <= 0 || r.h <= 0) continue;
      if (rack.x < r.x || rack.x > r.x + r.w || rack.y < r.y || rack.y > r.y + r.h) continue;
      const area = r.w * r.h, name = _s(r.name).trim();
      if (!best || area < best.area) { best = { area, name }; tie = false; }
      else if (area === best.area && P.rackKey(name) !== P.rackKey(best.name)) tie = true;
    }
    return best && !tie ? best.name : '';
  }

  const _unitOf = (v) => (/^\d{1,3}$/.test(_s(v).trim()) ? parseInt(_s(v).trim(), 10) : null);

  /**
   * Per ogni apparato con un indirizzo e un posto nel rack: cosa dice il progetto, cosa dice l'apparato, l'esito, e il testo da scrivere.
   * @param {{ nodes: any[], racks: any[], declarations: any, max?: number }} input
   * @returns {{ ready: boolean, why: string, items: any[], counts: Record<string,number>, noRack: number }}
   */
  function writebackPlan(input) {
    /** @type {any} */
    const o = input || {};
    const nodes = Array.isArray(o.nodes) ? o.nodes : [];
    const racks = (Array.isArray(o.racks) ? o.racks : []).filter((r) => r && r.id != null);
    const keys = D.declaredKeys(o.declarations, 'location');
    const roles = D.declaredRoles(o.declarations);
    const out = { ready: false, why: '', items: [], counts: {}, noRack: 0, excluded: 0 };
    const noLabel = new Set(D.noLabelIds(o.declarations));
    const fams = D.declaredFamilies(o.declarations);
    out.ready = true;
    const max = Number.isFinite(o.max) && o.max > 0 ? Math.floor(o.max) : D.DECLARATION_FIELDS.location.max;
    const byId = new Map(racks.map((r) => [_s(r.id), r]));

    for (const n of nodes) {
      if (!n || !_s(n.ip).trim()) continue;                                  // senza indirizzo non c'e' un apparato da raggiungere
      if (noLabel.has(_s(n.id))) { out.excluded++; continue; }                // la persona ha detto che non porta l'etichetta
      const rack0 = n.rackId != null ? byId.get(_s(n.rackId)) : null;
      if (!rack0 || !Number.isFinite(n.rackU)) { out.noRack++; continue; }   // il progetto non sa dove sta: non c'e' niente da scrivere
      const front = byId.get(_s(RP.frontOf(racks, rack0.id))) || rack0;       // l'armadio e' quello davanti, anche se l'apparato e' montato dietro
      const projectRack = _s(front.name).trim(), projectUnit = n.rackU;
      const projectRoom = roomOfRack(front, nodes);                           // dal rettangolo «Stanza» che contiene il rack; '' se non ce n'e' uno solo
      const sys = n.integration && n.integration.system;
      const hasRead = !!(sys && typeof sys === 'object');
      const text = hasRead ? _s(sys.sysLocation).trim() : '';
      const parsed = D.parseDeclaration(text, keys);
      const readRack = parsed.inFormat ? _s((parsed.tags.find((t) => t.key === roles.rack) || {}).value).trim() : '';
      const readUnit = parsed.inFormat ? _unitOf((parsed.tags.find((t) => t.key === roles.unit) || {}).value) : null;
      const readRoom = parsed.inFormat ? _s((parsed.tags.find((t) => t.key === roles.room) || {}).value).trim() : '';

      // Il testo nuovo: le chiavi gia' scritte si conservano (anche la sala), rack e unita' vengono dal progetto, e il testo libero resta.
      const values = {};
      for (const t of parsed.tags) values[t.key] = cliSafe(t.value);
      if (projectRoom) values[roles.room] = cliSafe(projectRoom);   // senza una stanza nel progetto si tiene quella gia' scritta (e se non c'e', nessuna)
      values[roles.rack] = cliSafe(projectRack);
      values[roles.unit] = String(projectUnit);
      // Il testo libero: quello che la persona ha scritto per QUESTO apparato (`locationNote`, anche vuoto: e' una scelta), altrimenti quello che l'apparato
      // gia' dice. Prende tutto lo spazio che resta (`freeMax`) dopo le etichette: oltre si taglia da destra.
      const readFree = parsed.inFormat ? _s(parsed.free) : _s(parsed.text);
      const hasNote = typeof n.locationNote === 'string';
      const free = cliSafe(hasNote ? n.locationNote : readFree);
      const f = D.formatDeclaration(values, keys, { free, max, ascii: true });
      const head = D.formatDeclaration(values, keys, { free: '', max, ascii: true }).text;
      const freeMax = Math.max(0, max - head.length - ' | '.length);

      // L'esito: l'apparato e' a posto se dice GIA' quello che scriveremmo (rack per chiave, unita' come numero). Si confronta con il testo
      // che finirebbe sull'apparato, non con il nome grezzo del progetto: un rack con un accento o un apice non deve risultare «diverso» per sempre.
      const w = D.parseDeclaration(f.text, keys);
      const wRack = _s((w.tags.find((t) => t.key === roles.rack) || {}).value).trim(), wUnit = _unitOf((w.tags.find((t) => t.key === roles.unit) || {}).value);
      let status;
      if (!hasRead) status = 'unread';
      else if (!text) status = 'empty';
      else if (!readRack && readUnit == null) status = 'missing';
      else if (P.rackKey(readRack) === P.rackKey(wRack || projectRack) && readUnit === (wUnit != null ? wUnit : projectUnit)) status = 'ok';
      else status = 'differs';
      // Rack e unita' giusti ma la stanza no: il progetto la SA (e' il rettangolo che contiene il rack) e l'apparato non la dice, o ne dice un'altra.
      // La stanza non si «adotta» (la si cambia spostando il rack in pianta), quindi l'unica strada e' completare l'etichetta: stato a parte.
      if (status === 'ok' && projectRoom && (!readRoom || P.rackKey(readRoom) !== P.rackKey(projectRoom))) status = 'room';
      // ...e se la persona ha scritto un testo libero diverso da quello che l'apparato dice, la riga va riscritta con quello (stato 'note')
      const _norm = (x) => D.foldAscii(x).replace(/\s+/g, ' ').trim();
      if (status === 'ok' && hasNote && _norm(parsed.free) !== _norm(w.free)) status = 'note';
      const family = deviceFamily(n, fams);
      const item = {
        nodeId: _s(n.id), name: _s(n.name || n.id), ip: _s(n.ip).trim(), family, status,
        project: { rack: projectRack, unit: projectUnit, room: projectRoom },
        read: { text, rack: readRack, unit: readUnit, room: readRoom },
        // Se l'apparato dice una stanza DIVERSA lo si segnala anche nella scheda (la riga si completa, ma la stanza del progetto non si cambia da qui).
        roomDiffers: !!(projectRoom && readRoom && P.rackKey(readRoom) !== P.rackKey(projectRoom)),
        head, free: _s(w.free), freeMax, readFree: readFree.trim(),
        text: f.text, length: f.length, truncated: f.truncated, dropped: f.dropped,
        unknownKeys: parsed.unknown.map((u) => u.key),
        familyLabel: family ? adapterOf(family, fams).label : '', userFamily: !!(family && !ADAPTERS[family]), aiFamily: !!(family && !ADAPTERS[family] && (fams.find((x) => x.id === family) || {}).ai),
        needsWrite: status !== 'ok', writable: !!family, reason: family ? '' : 'nofamily',
      };
      out.items.push(item);
    }
    for (const it of out.items) out.counts[it.status] = (out.counts[it.status] || 0) + 1;
    return out;
  }

  /** Le righe di configurazione che scrivono `text` come posizione: dal catalogo o dalle famiglie dichiarate. Null se nessuno conosce la famiglia. */
  function locationCommands(family, text, userFamilies) {
    const ad = adapterOf(family, userFamilies);
    if (!ad) return null;
    const t = cliSafe(text);
    return ad.lines ? ad.lines(t) : [ad.line(t)];
  }

  /**
   * Le righe COMPLETE per un apparato, da incollare nella sua CLI: entrare in configurazione, la riga con la posizione, uscire e salvare. Per le famiglie del
   * catalogo i comandi di entrata e di salvataggio sono quelli abituali (la riga con la posizione e' quella provata sul banco); una famiglia TUA porta le
   * sue righe com'e': sono gia' complete. Vuoto se nessuno conosce la famiglia.
   * @returns {string[]}
   */
  function cliSession(item, userFamilies) {
    const it = item || {};
    const cmds = locationCommands(it.family, it.text, userFamilies);
    if (!cmds) return [];
    const ad = adapterOf(it.family, userFamilies), ses = (ad && ad.session) || { enter: [], leave: [] };
    return [].concat(ses.enter, cmds, ses.leave);
  }

  const _TO_WRITE = (items) => (items || []).filter((i) => i && i.needsWrite && i.writable);

  /** Le righe CLI per chi non usa Ansible: un blocco per apparato, con il commento che dice cosa cambia. */
  function cliText(items, userFamilies) {
    const rows = _TO_WRITE(items);
    const lines = ['# InfraNet — righe di configurazione: BOZZA da rivedere. InfraNet non scrive sugli apparati.',
      '# Ogni blocco e\' completo: apparato, indirizzo per collegarsi (ssh://, che InfraNet apre dalla scheda dell\'apparato), modo configurazione, la riga, salvataggio.',
      '# Entrare in configurazione e salvare sono i comandi abituali della famiglia: la riga con la posizione e\' quella provata sul banco, gli altri controllali sulla versione che hai.', ''];
    for (const it of rows) {
      lines.push('# ' + it.name + ' (' + it.ip + ') — ' + (it.familyLabel || it.family) + (it.aiFamily ? ' (riga proposta dall\'assistente, non collaudata)' : (it.userFamily ? ' (riga tua, non collaudata)' : '')) + ' — ora dice: ' + (it.read.text || '(niente)'));
      lines.push('# collegati: ssh://' + it.ip);
      for (const c of cliSession(it, userFamilies)) lines.push(c);
      lines.push('');
    }
    return lines.join('\n').replace(/\n+$/, '\n');
  }

  /**
   * Una bozza di playbook Ansible. I testi stanno in una mappa `infranet_location` per `infranet_id` (la variabile che l'inventario
   * dinamico di InfraNet gia' mette su ogni host) e la famiglia in `infranet_family`: cosi' il playbook non dipende dal nome dell'host.
   * Ogni stringa e' scritta come JSON (che e' YAML valido), mai incollata a mano.
   */
  function ansiblePlaybook(items, userFamilies) {
    const rows = _TO_WRITE(items);
    const q = (v) => JSON.stringify(_s(v));
    const L = [];
    L.push('---');
    L.push('# InfraNet — posizione degli apparati (BOZZA da rivedere prima di lanciarla).');
    L.push('# · InfraNet non scrive sugli apparati: questo file lo lanci tu, con le TUE credenziali e il TUO inventario.');
    L.push('# · Usa l\'inventario dinamico di InfraNet (ogni host ha `infranet_id`); la connessione (network_cli, httpapi, utente, chiave) la metti nel tuo inventario.');
    L.push('# · Le righe sono quelle provate a mano sul banco; NON sono ancora state collaudate con un playbook. Provalo prima con --check --diff su un apparato.');
    if (rows.some((i) => i.userFamily)) L.push('# · Le famiglie «tue» usano ansible.netcommon.cli_config (servono network_cli e `ansible_network_os` nell\'inventario). Le righe le hai scritte tu, provale con --check --diff.');
    L.push('# · Si scrive solo dove il progetto e\' cambiato rispetto a quello che l\'apparato diceva all\'ultima lettura.');
    L.push('- name: InfraNet — posizione sugli apparati');
    L.push('  hosts: all');
    L.push('  gather_facts: false');
    L.push('  vars:');
    L.push('    infranet_location:');
    for (const it of rows) L.push('      ' + q(it.nodeId) + ': ' + q(it.text) + '   # ' + cliSafe(it.name));
    L.push('    infranet_family:');
    for (const it of rows) L.push('      ' + q(it.nodeId) + ': ' + q(it.family));
    L.push('  tasks:');
    const fams = [];
    for (const i of rows) if (!fams.includes(i.family)) fams.push(i.family);
    fams.sort((a, b) => (FAMILIES.indexOf(a) < 0 ? 99 : FAMILIES.indexOf(a)) - (FAMILIES.indexOf(b) < 0 ? 99 : FAMILIES.indexOf(b)));
    for (const f of fams) {
      const ad = adapterOf(f, userFamilies);
      const m = ad.module;
      const when = 'infranet_id is defined and infranet_id in infranet_location and infranet_family[infranet_id] == ' + q(f);
      L.push('    - name: ' + q('Posizione (' + (ad.user ? 'famiglia tua: ' : '') + ad.label + ')'));
      L.push('      ' + m.fq + ':');
      const cmds = locationCommands(f, '@@T@@', userFamilies).map((c) => c.split('@@T@@').join('{{ infranet_location[infranet_id] }}'));
      if (m.block) { L.push('        ' + m.arg + ': |'); for (const c of cmds) L.push('          ' + c); }
      else { L.push('        ' + m.arg + ':'); for (const c of cmds) L.push('          - ' + q(c)); }
      if (m.save) L.push('        ' + m.save);
      L.push('      when: ' + when);
    }
    return L.join('\n') + '\n';
  }

  return { roomOfRack, ADAPTERS, FAMILIES, adapterOf, deviceFamily, cliSafe, writebackPlan, locationCommands, cliSession, cliText, ansiblePlaybook };
});

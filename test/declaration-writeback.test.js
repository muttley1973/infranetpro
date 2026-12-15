'use strict';
// Dal progetto al testo da scrivere sull'apparato (lib/declaration-writeback.js): confronto sui VALORI, niente si butta, niente si inventa,
// e il testo che finisce in una riga di configurazione non puo' chiudere una stringa.
const test = require('node:test');
const assert = require('node:assert/strict');
const W = require('../lib/declaration-writeback.js');

const DECL = {};   // i nomi sono fissi: stanza, rack, unita
const RACKS = [{ id: 'r1', name: 'Rack B', sizeU: 42 }, { id: 'rr', name: 'Rack B retro', sizeU: 42, rearOf: 'r1' }];
const node = (id, loc, extra) => Object.assign({ id, name: id.toUpperCase(), type: 'switch', ip: '10.0.0.1', brand: 'Cisco', rackId: 'r1', rackU: 5,
  integration: loc === undefined ? undefined : { system: { sysLocation: loc } } }, extra || {});
const plan = (nodes, over) => W.writebackPlan(Object.assign({ nodes, racks: RACKS, declarations: DECL }, over || {}));
const one = (loc, extra, over) => plan([node('sw', loc, extra)], over).items[0];

test('i nomi sono fissi: si prepara sempre, senza dichiarare niente', () => {
  const p = plan([node('a', 'x')], { declarations: null });
  assert.deepEqual([p.ready, p.why, p.items.length], [true, '', 1]);
});

test('«Non porta etichetta»: l\'apparato esce dal lavoro e si conta a parte', () => {
  const p = plan([node('a', 'x'), node('b', 'x')], { declarations: { noLabel: ['b'] } });
  assert.deepEqual(p.items.map((i) => i.nodeId), ['a']);
  assert.equal(p.excluded, 1);
});

test('stanza: il rettangolo «Stanza» che CONTIENE il rack; il piu\' piccolo se sono due; niente se nessuno o se non si sa', () => {
  const room = (name, x, y, w, h) => ({ id: name, type: 'room', name, x, y, w, h });
  const rack = { x: 100, y: 100 };
  assert.equal(W.roomOfRack(rack, [room('CED', 40, 40, 360, 440)]), 'CED');
  assert.equal(W.roomOfRack(rack, [room('Piano', 0, 0, 900, 900), room('CED', 40, 40, 360, 440)]), 'CED', 'il piu\' vicino');
  assert.equal(W.roomOfRack(rack, [room('Fuori', 500, 500, 100, 100)]), '', 'in nessuna: non si inventa');
  assert.equal(W.roomOfRack({ x: 100 }, [room('CED', 0, 0, 999, 999)]), '', 'un rack senza posizione in pianta non e\' in nessuna stanza');
  assert.equal(W.roomOfRack(rack, [room('A', 0, 0, 300, 300), room('B', 50, 50, 300, 300)]), '', 'stessa area, nomi diversi: ambigua');
  assert.equal(W.roomOfRack(rack, [Object.assign(room('', 0, 0, 300, 300))]), '', 'senza nome non e\' una stanza');
  assert.equal(W.roomOfRack(rack, [{ type: 'switch', name: 'X', x: 0, y: 0, w: 999, h: 999 }]), '', 'solo i nodi di tipo stanza');
});

test('la stanza si scrive quando il progetto la sa, si conserva quella gia\' scritta quando no, e se manca o e\' diversa la riga va completata', () => {
  const racks = [{ id: 'r1', name: 'Rack B', sizeU: 42, x: 100, y: 100 }];
  const room = { id: 'room1', type: 'room', name: 'Server Room', x: 40, y: 40, w: 360, h: 440 };
  const run = (loc, rooms) => W.writebackPlan({ nodes: [node('sw', loc)].concat(rooms), racks, declarations: null }).items[0];
  const a = run('r=Rack A; u=12', [room]);
  assert.equal(a.text, 's=Server Room; r=Rack B; u=5');
  assert.equal(a.project.room, 'Server Room');
  const b = run('s=CED; r=Rack A; u=12', []);
  assert.equal(b.text, 's=CED; r=Rack B; u=5', 'senza una stanza nel progetto resta quella che l\'apparato diceva');
  const missing = run('r=Rack B; u=5', [room]);
  assert.deepEqual([missing.status, missing.needsWrite, missing.roomDiffers], ['room', true, false], 'rack e unita\' giusti ma la stanza manca: c\'e\' una riga da scrivere, non un disaccordo');
  assert.equal(missing.text, 's=Server Room; r=Rack B; u=5');
  const other = run('s=CED; r=Rack B; u=5', [room]);
  assert.deepEqual([other.status, other.needsWrite, other.roomDiffers, other.read.room], ['room', true, true, 'CED'], 'una stanza diversa: la riga la corregge (la stanza del progetto non si cambia da qui: si sposta il rack)');
  const full = run('s=SERVER ROOM; r=Rack B; u=5', [room]);
  assert.deepEqual([full.status, full.needsWrite], ['ok', false], 'stessa stanza scritta in modo diverso (maiuscole): a posto');
  const noRoom = run('r=Rack B; u=5', []);
  assert.deepEqual([noRoom.status, noRoom.needsWrite], ['ok', false], 'senza una stanza nel progetto non c\'e\' niente da completare');
});

test('differs: l\'apparato dice un altro posto — si scrive quello del progetto e si conserva il resto', () => {
  const it = one('s=CED; r=Rack A; u=12 | Sede Milano');
  assert.equal(it.status, 'differs'); assert.equal(it.needsWrite, true);
  assert.equal(it.text, 's=CED; r=Rack B; u=5 | Sede Milano', 'la sala e il testo libero restano; rack e unita\' dal progetto');
  assert.deepEqual(it.project, { rack: 'Rack B', unit: 5, room: '' });
  assert.deepEqual(it.read, { text: 's=CED; r=Rack A; u=12 | Sede Milano', rack: 'Rack A', unit: 12, room: 'CED' });
});

test('ok: gia\' allineato — il confronto e\' sui valori, non sul testo (maiuscole, spazi, virgolette, ordine delle chiavi)', () => {
  for (const same of ['r=Rack B; u=5', 'u=5; r=Rack B', 'R =  rack   b ; U = 05', '"r=Rack B; u=5"', 's=CED; r=Rack B; u=5 | altro']) {
    const it = one(same);
    assert.deepEqual([same, it.status, it.needsWrite], [same, 'ok', false]);
  }
});

test('missing / empty / unread: tre modi di non dire niente di utile', () => {
  assert.equal(one('PNET-LAB').status, 'missing');
  assert.equal(one('PNET-LAB').text, 'r=Rack B; u=5 | PNET-LAB', 'il testo non nel formato diventa il testo libero: niente si butta');
  assert.equal(one('s=CED').status, 'missing', 'nel formato ma senza rack ne\' unita\'');
  assert.equal(one('s=CED').text, 's=CED; r=Rack B; u=5');
  assert.equal(one('').status, 'empty');
  assert.equal(one(undefined).status, 'unread', 'mai letto: non si sa che cosa dice');
  assert.equal(one(undefined).needsWrite, true);
});

test('differs anche per la sola unita\' o il solo rack', () => {
  assert.equal(one('r=Rack B; u=6').status, 'differs');
  assert.equal(one('r=Rack C; u=5').status, 'differs');
  assert.equal(one('r=Rack B').status, 'differs', 'manca l\'unita\'');
});

test('un apparato nel rack «dietro» dice il nome dell\'armadio, cioe\' del rack davanti', () => {
  const it = one('', { rackId: 'rr', rackU: 9 });
  assert.equal(it.project.rack, 'Rack B');
  assert.equal(it.text, 'r=Rack B; u=9');
});

test('senza indirizzo o senza posto nel rack non c\'e\' niente da scrivere (e i senza posto si contano)', () => {
  const r = plan([node('a', 'x', { ip: '' }), node('b', 'x', { rackId: undefined, rackU: undefined }), node('c', 'x', { rackId: 'zz' }), node('d', 'x')]);
  assert.deepEqual(r.items.map((i) => i.nodeId), ['d']);
  assert.equal(r.noRack, 2);
});

test('il testo e\' ASCII e non supera il limite: si accorcia il testo libero, i tag restano', () => {
  const it = one('r=Rack A; u=1 | ' + 'è'.repeat(400));
  assert.ok(it.length <= 255); assert.equal(it.truncated, true);
  assert.ok(/^r=Rack B; u=5 \| e+$/.test(it.text), it.text);
  assert.deepEqual(it.dropped, []);
  const short = one('r=Rack A; u=1 | x', {}, { max: 20 });
  assert.ok(short.length <= 20);
  assert.ok(short.text.startsWith('r=Rack B; u=5'));
});

test('cliSafe: virgolette, apici, barre, $, graffe, backtick non passano', () => {
  assert.equal(W.cliSafe('A"; reboot; "B'), 'A-; reboot; -B');
  assert.equal(W.cliSafe('`rm` $(x) {{ y }} \\n'), '-rm- -(x) - y - -n');
  assert.ok(!/["'`\\$<>{}]/.test(W.cliSafe('x"\'`\\$<>{}y')));
});

test('un nome di rack ostile non puo\' chiudere la stringa ne\' mettere un secondo comando nelle righe prodotte', () => {
  const evil = plan([node('sw', '', { }), ], { racks: [{ id: 'r1', name: 'A"\n; reboot "', sizeU: 42 }] }).items[0];
  for (const fam of W.FAMILIES) {
    const cmds = W.locationCommands(fam, evil.text);
    assert.equal(cmds.length, 1);
    assert.ok(!/\n|\r/.test(cmds[0]), fam);
    assert.ok(!/(^|[^=])"[^"]*"[^"]*"/.test(cmds[0].replace(/^[^"]*"/, '"')) || fam === 'junos' || fam === 'routeros', fam + ': ' + cmds[0]);
  }
  assert.ok(!/\n/.test(evil.text));
});

test('un rack con apice o accento converge: dopo la scrittura il confronto da\' «ok», non «diverso» per sempre', () => {
  const racks = [{ id: 'r1', name: 'Sala è "A"', sizeU: 42 }];
  const first = plan([node('sw', 'PNET')], { racks }).items[0];
  const again = plan([node('sw', first.text)], { racks }).items[0];
  assert.equal(again.status, 'ok', first.text);
});

test('la famiglia: le cinque provate, e Aruba solo se e\' CX', () => {
  const fam = (n) => W.deviceFamily(n);
  assert.equal(fam({ brand: 'Cisco', model: 'Catalyst 9300' }), 'ios');
  assert.equal(fam({ brand: 'Arista' }), 'eos');
  assert.equal(fam({ brand: 'Juniper', model: 'vSRX' }), 'junos');
  assert.equal(fam({ brand: 'MikroTik' }), 'routeros');
  assert.equal(fam({ brand: 'Aruba', model: '8325 CX' }), 'aoscx');
  assert.equal(fam({ brand: 'Aruba', integration: { system: { sysDescr: 'ArubaOS-CX 10.10' } } }), 'aoscx');
  assert.equal(fam({ brand: 'Aruba', model: '2530' }), null, 'ArubaOS-Switch ha un\'altra riga: non si inventa');
  for (const other of [{ brand: 'Zyxel' }, { brand: 'Cisco Meraki' }, { brand: 'Cisco', model: 'Nexus 9000' }, {}]) assert.equal(fam(other), other.model === 'Nexus 9000' ? null : null, JSON.stringify(other));
});

test('una famiglia non provata: la riga c\'e\' ma dice «nofamily» e non entra nelle bozze', () => {
  const it = one('PNET', { brand: 'Zyxel' });
  assert.deepEqual([it.family, it.writable, it.reason], [null, false, 'nofamily']);
  assert.equal(W.locationCommands(null, 'x'), null);
  const r = plan([node('a', 'PNET'), node('b', 'PNET', { brand: 'Zyxel' })]);
  assert.ok(!/ b |"b"/i.test(W.ansiblePlaybook(r.items).split('infranet_location:')[1].split('infranet_family:')[0]), 'B non e\' nel playbook');
  assert.ok(!/# B /.test(W.cliText(r.items)));
});

test('le righe di configurazione per famiglia', () => {
  assert.deepEqual(W.locationCommands('ios', 'r=A; u=1'), ['snmp-server location r=A; u=1']);
  assert.deepEqual(W.locationCommands('eos', 'r=A; u=1'), ['snmp-server location r=A; u=1']);
  assert.deepEqual(W.locationCommands('aoscx', 'r=A; u=1'), ['snmp-server system-location r=A; u=1']);
  assert.deepEqual(W.locationCommands('junos', 'r=A; u=1'), ['set snmp location "r=A; u=1"']);
  assert.deepEqual(W.locationCommands('routeros', 'r=A; u=1'), ['/snmp set location="r=A; u=1"']);
});

test('il testo delle righe CLI: solo cio\' che va riscritto, con cosa dice ora', () => {
  const r = plan([node('ok1', 'r=Rack B; u=5'), node('sw1', 'r=Rack A; u=1'), node('sw2', undefined, { brand: 'Juniper', ip: '10.0.0.2' })]);
  const txt = W.cliText(r.items);
  assert.ok(!/OK1/.test(txt), 'quello gia\' allineato non c\'e\'');
  // ogni blocco e' completo: apparato, indirizzo, come collegarsi, modo configurazione, la riga, salvataggio
  assert.match(txt, /# SW1 \(10\.0\.0\.1\) — Cisco IOS \/ IOS-XE — ora dice: r=Rack A; u=1\n# collegati: ssh:\/\/10\.0\.0\.1\nconfigure terminal\nsnmp-server location r=Rack B; u=5\nend\nwrite memory\n/);
  assert.match(txt, /# SW2 \(10\.0\.0\.2\) — Juniper Junos — ora dice: \(niente\)\n# collegati: ssh:\/\/10\.0\.0\.2\nconfigure\nset snmp location "r=Rack B; u=5"\ncommit and-quit\n/);
  const arista = W.cliText(plan([node('a1', 'x', { brand: 'Arista', ip: '10.0.0.3' })]).items);
  assert.match(arista, /# collegati: ssh:\/\/10\.0\.0\.3\nconfigure terminal\nsnmp-server location .*\nend\nwrite memory\n/);
  const mt = W.cliText(plan([node('m1', 'x', { brand: 'MikroTik', ip: '10.0.0.4' })]).items);
  assert.match(mt, /# collegati: ssh:\/\/10\.0\.0\.4\n\/snmp set location="r=Rack B; u=5 \| x"\n/, 'MikroTik: il comando e\' gia\' completo, niente modo configurazione');
  assert.match(txt, /BOZZA/);
});

test('la bozza Ansible: mappe per infranet_id, un task per famiglia, stringhe in JSON, mai a mano', () => {
  const r = plan([node('sw1', 'r=Rack A; u=1'), node('sw2', '', { brand: 'Arista', ip: '10.0.0.2' }), node('sw3', '', { brand: 'MikroTik', ip: '10.0.0.3' }), node('sw4', '', { brand: 'Juniper', ip: '10.0.0.4' }), node('sw5', '', { brand: 'Aruba', model: 'CX 6300', ip: '10.0.0.5' })]);
  const y = W.ansiblePlaybook(r.items);
  assert.match(y, /^---\n# InfraNet/);
  assert.match(y, /BOZZA/); assert.match(y, /--check --diff/);
  assert.match(y, /"sw1": "r=Rack B; u=5"/);
  assert.match(y, /cisco\.ios\.ios_config:/); assert.match(y, /arista\.eos\.eos_config:/); assert.match(y, /junipernetworks\.junos\.junos_config:/);
  assert.match(y, /arubanetworks\.aoscx\.aoscx_config:/); assert.match(y, /community\.routeros\.routeros|community\.routeros\.command:/);
  assert.match(y, /"snmp-server location \{\{ infranet_location\[infranet_id\] \}\}"/);
  assert.match(y, /save_when: modified/);
  assert.match(y, /when: infranet_id is defined and infranet_id in infranet_location and infranet_family\[infranet_id\] == "ios"/);
  assert.equal((y.match(/save_when/g) || []).length, 3, 'si salva dove ha senso (ios, eos, aoscx); junos fa commit, routeros persiste');
  // YAML sensato: nessuna riga con tab, indentazione a due spazi
  assert.ok(!/\t/.test(y));
});

test('una bozza senza righe da scrivere e\' vuota ma valida', () => {
  const y = W.ansiblePlaybook([]);
  assert.match(y, /infranet_location:\n {4}infranet_family:\n {2}tasks:\n$/);
  assert.equal(W.cliText([]).includes('snmp'), false);
});

test('il catalogo degli adattatori: i costruttori stanno nei dati, e nessuno dice di essere collaudato con Ansible', () => {
  assert.deepEqual(W.FAMILIES, ['ios', 'eos', 'junos', 'aoscx', 'routeros']);
  for (const f of W.FAMILIES) {
    const a = W.ADAPTERS[f];
    assert.equal(typeof a.line, 'function', f); assert.ok(a.label && a.module.fq && a.module.arg, f);
    assert.equal(a.tested.hand, true, f + ': provata a mano sul banco');
    assert.equal(a.tested.ansible, false, f + ': NESSUNA e\' stata ancora mandata con un playbook vero — chi la collauda cambia questo valore, non una frase');
    assert.equal(W.locationCommands(f, 'x').length, 1, f);
  }
  assert.equal(W.locationCommands('forti', 'x'), null, 'una famiglia fuori catalogo non si scrive');
});

// ── Le famiglie dichiarate dalla persona: dopo il catalogo, con il modulo neutro, e mai segnate come provate ──────────────────────────────
const FORTI = { id: 'uf', label: 'Fortinet FortiGate', match: ['fortigate', 'fortinet'], lines: ['config system snmp sysinfo', 'set location "{testo}"', 'end'] };
const declF = (fams) => Object.assign({}, DECL, { families: fams || [FORTI] });

test('famiglia dichiarata: un costruttore fuori catalogo diventa scrivibile, con la riga della persona', () => {
  const it = plan([node('sw', 'PNET', { brand: 'Fortinet', model: 'FortiGate 60F' })], { declarations: declF() }).items[0];
  assert.deepEqual([it.family, it.familyLabel, it.userFamily, it.writable, it.reason], ['uf', 'Fortinet FortiGate', true, true, '']);
  assert.deepEqual(W.locationCommands('uf', it.text, [FORTI]), ['config system snmp sysinfo', 'set location "r=Rack B; u=5 | PNET"', 'end']);
  assert.equal(W.locationCommands('uf', 'x'), null, 'senza le famiglie nessuno conosce «uf»');
});

test('famiglia dichiarata: il catalogo provato vince sempre, anche se la persona dichiara la stessa marca', () => {
  const dup = { id: 'uc', label: 'Mia Cisco', match: ['cisco'], lines: ['mia riga {testo}'] };
  const it = plan([node('sw', 'PNET')], { declarations: declF([dup]) }).items[0];
  assert.deepEqual([it.family, it.userFamily], ['ios', false]);
});

test('famiglia dichiarata: a meta\' (senza parole o senza {testo}) non scrive niente', () => {
  const half = { id: 'uh', label: 'x', match: ['fortigate'], lines: ['set location fisso'] };
  const it = plan([node('sw', 'PNET', { brand: 'Fortinet' })], { declarations: declF([half]) }).items[0];
  assert.deepEqual([it.family, it.writable, it.reason], [null, false, 'nofamily']);
});

test('famiglia dichiarata: due costruttori, vale la prima che riconosce', () => {
  const a = { id: 'ua', label: 'A', match: ['acme'], lines: ['a {testo}'] }, b = { id: 'ub', label: 'B', match: ['acme', 'beta'], lines: ['b {testo}'] };
  assert.equal(plan([node('sw', 'x', { brand: 'ACME beta' })], { declarations: declF([a, b]) }).items[0].family, 'ua');
  assert.equal(plan([node('sw', 'x', { brand: 'Beta' })], { declarations: declF([a, b]) }).items[0].family, 'ub');
});

test('famiglia dichiarata: il testo che entra nella riga passa dal filtro, le righe della persona no', () => {
  const racks = [{ id: 'r1', name: 'A"; reboot; "B', sizeU: 42 }];
  const it = plan([node('sw', '', { brand: 'Fortinet' })], { racks, declarations: declF() }).items[0];
  const cmds = W.locationCommands('uf', it.text, [FORTI]);
  assert.equal(cmds[0], 'config system snmp sysinfo', 'le righe della persona restano com\'erano');
  assert.equal((cmds[1].match(/"/g) || []).length, 2, 'solo le due virgolette della riga della persona: il nome del rack non ne porta');
  assert.ok(!/reboot;/.test(cmds[1]));
});

test('famiglia dichiarata: nel playbook usa cli_config con un blocco, e dice che e\' roba tua', () => {
  const r = plan([node('sw1', 'PNET', { brand: 'Fortinet', ip: '10.0.0.7' }), node('sw2', 'PNET')], { declarations: declF() });
  const y = W.ansiblePlaybook(r.items, [FORTI]);
  assert.match(y, /"sw1": "r=Rack B; u=5 \| PNET"/);
  assert.match(y, /ansible\.netcommon\.cli_config:\n {8}config: \|\n {10}config system snmp sysinfo\n {10}set location "\{\{ infranet_location\[infranet_id\] \}\}"\n {10}end\n/);
  assert.match(y, /Posizione \(famiglia tua: Fortinet FortiGate\)/);
  assert.match(y, /famiglie «tue» usano ansible\.netcommon\.cli_config/);
  assert.match(y, /infranet_family\[infranet_id\] == "uf"/);
  assert.match(y, /cisco\.ios\.ios_config:/, 'il catalogo resta com\'era, nello stesso file');
  assert.ok(y.indexOf('cisco.ios.ios_config:') < y.indexOf('ansible.netcommon.cli_config:'), 'prima il catalogo, poi le famiglie tue');
  assert.ok(!/\t/.test(y));
});

test('famiglia dichiarata: nelle righe CLI e\' segnata «tua, non collaudata»', () => {
  const r = plan([node('sw1', 'PNET', { brand: 'Fortinet', ip: '10.0.0.7' })], { declarations: declF() });
  const txt = W.cliText(r.items, [FORTI]);
  assert.match(txt, /# SW1 \(10\.0\.0\.7\) — Fortinet FortiGate \(riga tua, non collaudata\) — ora dice: PNET\n# collegati: ssh:\/\/10\.0\.0\.7\nconfig system snmp sysinfo\nset location "r=Rack B; u=5 \| PNET"\nend\n/);
});

test('famiglia dichiarata: l\'adattatore dichiarato non dice mai di essere provato', () => {
  const ad = W.adapterOf('uf', [FORTI]);
  assert.deepEqual([ad.user, ad.tested.hand, ad.tested.ansible, ad.module.fq], [true, false, false, 'ansible.netcommon.cli_config']);
  assert.equal(W.adapterOf('ios').user, undefined);
  assert.equal(W.adapterOf('zz'), null);
});

test('cliSession: le righe complete per UN apparato (modo configurazione, riga, salvataggio); la famiglia tua le porta com\'e\'; sconosciuta = niente', () => {
  const r = plan([node('sw1', 'PNET', { brand: 'Cisco' }), node('j1', 'PNET', { brand: 'Juniper', ip: '10.0.0.2' }), node('m1', 'PNET', { brand: 'MikroTik', ip: '10.0.0.3' }), node('z1', 'PNET', { brand: 'Zyxel', ip: '10.0.0.4' })]);
  const by = (id) => r.items.find((i) => i.nodeId === id);
  assert.deepEqual(W.cliSession(by('sw1')), ['configure terminal', 'snmp-server location r=Rack B; u=5 | PNET', 'end', 'write memory']);
  assert.deepEqual(W.cliSession(by('j1')), ['configure', 'set snmp location "r=Rack B; u=5 | PNET"', 'commit and-quit']);
  assert.deepEqual(W.cliSession(by('m1')), ['/snmp set location="r=Rack B; u=5 | PNET"'], 'MikroTik: il comando e\' gia\' completo');
  assert.deepEqual(W.cliSession(by('z1')), [], 'nessuno conosce Zyxel: niente da incollare');
});

test('testo libero per apparato: quello scritto vince, prende lo spazio che resta, e se e\' diverso dall\'apparato la riga va riscritta', () => {
  const run = (loc, note) => W.writebackPlan({ nodes: [node('sw', loc, note === undefined ? {} : { locationNote: note })], racks: RACKS, declarations: null }).items[0];
  const base = run('r=Rack B; u=5 | Sede');
  assert.deepEqual([base.status, base.free, base.readFree, base.head], ['ok', 'Sede', 'Sede', 'r=Rack B; u=5'], 'senza scelta resta quello che l\'apparato dice');
  assert.equal(base.freeMax, 255 - 'r=Rack B; u=5'.length - 3, 'tutto lo spazio che avanza dopo le etichette');
  const set = run('r=Rack B; u=5 | Sede', 'Sede Milano, sala A');
  assert.deepEqual([set.status, set.needsWrite, set.text], ['note', true, 'r=Rack B; u=5 | Sede Milano, sala A']);
  const same = run('r=Rack B; u=5 | Sede', 'SEDE');
  assert.equal(same.status, 'note', 'le maiuscole contano: e\' un altro testo');
  const equal = run('r=Rack B; u=5 | Sede', ' Sede ');
  assert.deepEqual([equal.status, equal.needsWrite], ['ok', false], 'spazi in piu\' non sono una differenza');
  const empty = run('r=Rack B; u=5 | Sede', '');
  assert.deepEqual([empty.status, empty.text], ['note', 'r=Rack B; u=5'], 'vuoto e\' una scelta: il testo libero si toglie');
  const full = run('r=Rack B; u=5', 'x'.repeat(400));
  assert.equal(full.text.length, 255, 'oltre lo spazio utile si taglia da destra');
  const nonFormat = run('PNET-LAB', undefined);
  assert.deepEqual([nonFormat.status, nonFormat.free, nonFormat.text], ['missing', 'PNET-LAB', 'r=Rack B; u=5 | PNET-LAB'], 'un testo fuori formato diventa il testo libero');
});

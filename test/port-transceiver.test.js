'use strict';
// Il modulo dichiarato in un alloggiamento (lib/port-transceiver.js): il vocabolario chiuso, il confronto col cavo, quando una porta ha un alloggiamento,
// la regola del validatore dei cavi, e i punti dove il campo e' cablato nel resto del prodotto (pannello, tooltip, API, assistente, Time Machine).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const PT = require('../lib/port-transceiver.js');
const { validateCable } = require('../lib/cable-validate.js');
const Chassis = require('../lib/chassis.js');
const { projectToLinks } = require('../lib/api-shape.js');
const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

test('il vocabolario e\' chiuso: quattro valori, maiuscole e spazi non contano, il resto e\' «non indicato» (mai un valore inventato)', () => {
  assert.deepEqual([...PT.TRANSCEIVERS], ['empty', 'fiber', 'copper', 'dac']);
  for (const v of PT.TRANSCEIVERS) assert.equal(PT.normalizeTransceiver(v), v);
  assert.equal(PT.normalizeTransceiver('  FIBER '), 'fiber');
  for (const bad of ['', null, undefined, 'fibra', 'sfp', 'optical', 0, {}, ' ']) assert.equal(PT.normalizeTransceiver(bad), '', JSON.stringify(bad));
  // gli stessi tre del mezzo del cavo, cosi' il confronto e' un'uguaglianza
  assert.deepEqual([...PT.CABLE_MEDIA], PT.TRANSCEIVERS.filter((v) => v !== 'empty'));
  assert.equal(PT.linkMedium({ medium: 'Fiber' }), 'fiber');
  assert.equal(PT.linkMedium({ medium: 'wireless' }), '', 'un mezzo ignoto non e\' un mezzo');
  assert.equal(PT.linkMedium(null), '');
});

test('il modulo contro il cavo: due dichiarazioni che si contraddicono, o un cavo su un alloggiamento vuoto; se ne manca una non si indovina', () => {
  const T = PT.transceiverVsCable;
  for (const m of ['fiber', 'copper', 'dac']) assert.equal(T(m, m), null, 'd\'accordo: ' + m);
  assert.equal(T('copper', 'fiber'), 'module-medium');
  assert.equal(T('fiber', 'copper'), 'module-medium');
  assert.equal(T('dac', 'fiber'), 'module-medium', 'un DAC e\' gia\' il suo cavo');
  assert.equal(T('fiber', 'dac'), 'module-medium');
  for (const medium of ['', 'fiber', 'copper', 'dac']) assert.equal(T('empty', medium), 'module-empty', 'vuoto con un cavo (' + (medium || 'mezzo non dichiarato') + ')');
  assert.equal(T('', 'fiber'), null, 'modulo non dichiarato: niente da dire');
  assert.equal(T('fiber', ''), null, 'cavo senza mezzo: niente da dire');
  assert.equal(T('boh', 'fiber'), null, 'un valore fuori vocabolario vale «non indicato»');
});

test('una porta ha un alloggiamento: la scheda di un telaio lo dice con la sua famiglia, un apparato fisso con le porte SFP/uplink e le combo', () => {
  // telaio: SFP e QSFP si', RJ-45 e «non indicata» no — qualunque cosa dica il frontale di un apparato fisso
  assert.equal(PT.isCagePort('sfp', false, false), true);
  assert.equal(PT.isCagePort('qsfp', false, false), true);
  assert.equal(PT.isCagePort('rj45', true, true), false);
  assert.equal(PT.isCagePort('', true, true), false);
  // apparato fisso: uplink o combo
  assert.equal(PT.isCagePort(null, true, false), true);
  assert.equal(PT.isCagePort(null, false, true), true);
  assert.equal(PT.isCagePort(null, false, false), false);
  assert.equal(PT.isCagePort(undefined, true, false), true);
  // la famiglia di una porta di un telaio, dalla sua scheda
  const ch = Chassis.normalizeChassis({ chassis: { axis: 'h', slots: [{ kind: 'card', ports: 4, media: 'rj45' }, { kind: 'card', ports: 2, media: 'sfp' }, { kind: 'blank' }, { kind: 'supervisor', ports: 2, media: 'qsfp' }] } });
  assert.deepEqual([1, 4, 5, 6, 7, 8].map((n) => Chassis.portMedia(ch, n)), ['rj45', 'rj45', 'sfp', 'sfp', 'qsfp', 'qsfp']);
  assert.equal(Chassis.portMedia(ch, 9), '', 'una porta che non esiste non ha famiglia');
  assert.equal(Chassis.portMedia(ch, 0), '');
});

test('il validatore dei cavi: un reperto per modulo che non torna, mai due uguali, niente se manca una dichiarazione', () => {
  const codes = (link, opts) => validateCable(link, opts).filter((i) => /^module-/.test(i.code));
  // un modulo in rame ai due capi di una fibra: UN avviso, non due
  const a = codes({ medium: 'fiber' }, { srcModule: 'copper', dstModule: 'copper' });
  assert.deepEqual(a.map((i) => [i.level, i.code, i.params]), [['warn', 'module-medium', { module: 'copper', medium: 'fiber' }]]);
  // due moduli diversi che non tornano: due avvisi, ciascuno col suo modulo
  const b = codes({ medium: 'fiber' }, { srcModule: 'copper', dstModule: 'dac' });
  assert.deepEqual(b.map((i) => i.params.module).sort(), ['copper', 'dac']);
  // tutto d'accordo, o una dichiarazione mancante: silenzio
  assert.deepEqual(codes({ medium: 'fiber' }, { srcModule: 'fiber', dstModule: 'fiber' }), []);
  assert.deepEqual(codes({ medium: 'fiber' }, {}), []);
  assert.deepEqual(codes({}, { srcModule: 'copper' }), [], 'cavo senza mezzo');
  assert.deepEqual(codes({ medium: 'copper' }, { srcModule: 'copper', dstModule: null }), []);
  // vuoto con un cavo: un avviso, anche senza mezzo
  assert.deepEqual(codes({}, { dstModule: 'empty' }).map((i) => i.code), ['module-empty']);
  assert.deepEqual(codes({ medium: 'fiber' }, { srcModule: 'empty', dstModule: 'empty' }).map((i) => i.code), ['module-empty'], 'uguali: uno solo');
  // gli avvisi sono avvisi: il cavo non diventa un errore per colpa di un campo dichiarato
  assert.ok(validateCable({ medium: 'fiber' }, { srcModule: 'copper' }).every((i) => i.level !== 'error'));
  // le regole di sempre non cambiano: un cavo senza i campi nuovi dice quello che diceva
  assert.deepEqual(validateCable({ medium: 'copper', connector: 'LC' }, {}).map((i) => i.code), ['medium-conn']);
});

test('l\'API dice il modulo dichiarato di ogni capo del cavo, e solo quello: il valore e\' ripulito, mai dedotto dal cavo', () => {
  const st = (ports) => ({ state: { nodes: [{ id: 'a', name: 'A', ports: 28 }, { id: 'b', name: 'B', ports: 28 }], ports, links: [{ id: 'l', src: 'a-25', dst: 'b-25', medium: 'fiber' }] } });
  const [l] = projectToLinks(st({ 'a-25': { transceiver: 'copper' }, 'b-25': { transceiver: 'sfp-inventato' } }));
  assert.equal(l.a.transceiver, 'copper');
  assert.equal(l.b.transceiver, null, 'un valore fuori vocabolario non esce');
  const [m] = projectToLinks(st({}));
  assert.equal(m.a.transceiver, null, 'non dichiarato: null, anche se il cavo e\' in fibra');
  assert.equal(m.b.transceiver, null);
});

test('la lib e\' vendor-neutral e pura: nessun costruttore, nessun DOM', () => {
  const src = read('lib', 'port-transceiver.js').split('\n').map((l) => l.replace(/\/\/.*$/, '')).join('\n');
  assert.equal(/\b(cisco|juniper|arista|huawei|nexus|catalyst|aruba|dell|hpe|extreme|nokia|fortinet|mikrotik|finisar|fs\.com)\b/i.test(src), false);
  assert.equal(/document\.|localStorage/.test(src), false, 'logica pura: niente DOM');
});

test('il campo e\' cablato: schema, pannello porta, tooltip, pannello cavo, parole, Time Machine, assistente', () => {
  const schema = read('lib', 'project-schema.js');
  assert.match(schema, /transceiver: 'document'/, 'e\' un dato dichiarato: esce nell\'export portabile');
  const panel = read('src', 'app-properties-port.js');
  assert.match(panel, /_portIsCage\(portNode, portNum, portNode && portNode\.ports\)/, 'il pannello chiede alla regola sola se c\'e\' un alloggiamento');
  assert.match(panel, /data-change="port-transceiver"/);
  assert.match(panel, /'port-transceiver': \(el\) => \{ setPortField\(el\.dataset\.pid, 'transceiver', el\.value\); renderProps\(\); \}/, 'dopo la scelta il pannello si rifa (il suggerimento cambia)');
  assert.match(panel, /<\/div>\$\{_txGroup\}\s*\n\s*<div class="prop-group"><label>\$\{t\('port\.speed'\)\}/, 'il campo sta fra Stato e Velocita\' (e, vuoto, non cambia di un byte il pannello di una porta senza alloggiamento)');
  assert.match(panel, /if\(_floorLeaf\) return '';/, 'un endpoint non ha moduli');
  assert.match(panel, /\$\{t\('port\.passiveStatusHint'\)\}<\/div>\s*\n\s*<\/div>\$\{_txGroup\}/, 'il media converter (passivo, con un alloggiamento) ha il campo dopo lo Stato');
  assert.match(panel, /if\(!declared && !_portIsCage/, 'un valore gia\' scritto resta visibile anche se la porta non e\' piu\' un alloggiamento');
  const ports = read('src', 'app-ports.js');
  assert.match(ports, /if\(field === 'transceiver'\) val = normalizeTransceiver\(val\);/, 'a scrivere si rifiuta cio\' che non e\' del vocabolario');
  assert.match(ports, /if\(tx\) parts\.push\(t\('port\.tx\.tip\.' \+ tx\)\)/, 'il modulo esce anche sul LED');
  const link = read('src', 'app-properties-link.js');
  assert.match(link, /srcModule: _vsp\.transceiver \|\| null,\s*\n\s*dstModule: _vdp\.transceiver \|\| null/, 'il pannello cavo consegna i due moduli al validatore');
  assert.match(read('src', 'app-issue-text.js'), /i\.code === 'module-medium'/, 'le parole del reperto: modulo e mezzo come chiavi');
  assert.match(read('lib', 'time-machine.js'), /transceiver: 'tm\.f\.transceiver'/);
  assert.match(read('server', 'ai', 'context.js'), /module: tx \|\| undefined/);
  assert.match(read('netmapper.html'), /<script src="\/lib\/port-transceiver\.js"><\/script>\s*\n<script src="\/lib\/cable-validate\.js">/, 'la lib si carica PRIMA del validatore');
  const types = read('src', 'app-types.js');
  assert.match(types, /isCagePort\(ch \? portMedia\(ch, n\) : null, _frontPanelIsUplink\(node, n, portCount\), _frontPanelSharedSlots\(node, portCount\)\.includes\(n\)\)/);
  assert.match(types, /T\.isPassive && T\.passThrough !== 'device'\)\) return false;/, 'un apparato passivo non ha moduli, salvo il media converter');
});

test('le parole ci sono in italiano e in inglese, per ogni voce e ogni reperto', () => {
  const src = read('lib', 'i18n.js');
  const keys = ['port.transceiver', 'port.tx.hintFromCable', 'port.tx.hintEmptyFree', 'port.tx.hintEmptyCabled', 'port.tx.hintMismatch', 'cbl.module-medium.t', 'cbl.module-medium.w', 'cbl.module-empty.t', 'cbl.module-empty.w', 'tm.f.transceiver',
    'port.tx.o.none', ...PT.TRANSCEIVERS.flatMap((v) => ['port.tx.o.' + v, 'port.tx.word.' + v, 'port.tx.tip.' + v]), ...PT.CABLE_MEDIA.map((m) => 'port.tx.med.' + m)];
  for (const k of keys) assert.equal(src.split("'" + k + "':").length - 1, 2, 'la chiave «' + k + '» deve esistere in italiano e in inglese');
});

test('l\'assistente legge il modulo dichiarato di una porta, e una porta con solo quello (un alloggiamento vuoto) non sparisce dal contesto', () => {
  const { buildAiContext } = require('../server/ai/context.js');
  const project = { name: 'p', state: { racks: [], links: [], nodes: [{ id: 'sw1', type: 'switch', name: 'SW', ports: 4 }],
    ports: { 'sw1-1': { transceiver: 'copper' }, 'sw1-2': { transceiver: 'empty' }, 'sw1-3': { transceiver: 'inventato' }, 'sw1-4': {} } } };
  const dev = buildAiContext(project, null).devices.find((d) => d.id === 'sw1');
  const byPort = Object.fromEntries(dev.ports.list.map((p) => [String(p.port), p]));
  assert.equal(byPort['1'].module, 'copper');
  assert.equal(byPort['2'].module, 'empty', 'dichiarato vuoto: la porta e\' un fatto, esce');
  assert.equal(byPort['3'], undefined, 'un valore fuori vocabolario non e\' un fatto: la porta non esce per colpa sua');
  assert.equal(byPort['4'], undefined);
});

test('la libreria del retro nasce ferma per un visualizzatore anche quando viene ricostruita (cambio di lingua)', () => {
  assert.match(read('src', 'app-rear-library.js'), /lockNewLibraryItems\(\); {3}\/\/ ricostruita/, 'a fine costruzione le tessere nuove si bloccano');
  const lock = read('src', 'app-viewer-lock.js');
  assert.match(lock, /export function lockNewLibraryItems\(\)/);
  assert.match(lock, /if \(isViewer\(\)\) \{\s*\n\s*els\.forEach\(/, 'un visualizzatore: tessere ferme e spente');
  assert.match(lock, /if \(_passatoOn\) \{[\s\S]*?_prima\.set\(el, \{ drag: el\.getAttribute\('draggable'\) \}\);/, 'nel passato: si ricorda com\'erano, per riaccenderle uscendo');
});

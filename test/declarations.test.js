'use strict';
// Le «dichiarazioni sul dispositivo» (lib/declarations.js): un testo `chiave=valore; … | testo libero` dentro posizione e contatto.
// I casi vengono dalla prova sul lab del 15/12/2026 (Cisco, Arista, Aruba, Junos, MikroTik).
const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../lib/declarations.js');

const KEYS = D.sanitizeKeys(['sala', 'rack', 'u']);

test('sanitizeKeys: minuscole, formato valido, niente doppioni, al piu\' 12', () => {
  assert.deepEqual(D.sanitizeKeys(['Sala', 'sala', ' Rack ', '1x', 'a b', '', null, { key: 'u', label: 'Unita' }]).map((k) => k.key), ['sala', 'rack', 'u']);
  assert.equal(D.sanitizeKeys({ x: 1 }).length, 0, 'un valore che non e\' un elenco = niente');
  const many = Array.from({ length: 30 }, (_, i) => 'k' + i);
  assert.equal(D.sanitizeKeys(many).length, D.MAX_KEYS);
  assert.equal(D.sanitizeKeys(['sala'])[0].label, 'Sala', 'l\'etichetta di default e\' la chiave con la maiuscola');
  assert.equal(D.sanitizeKeys([{ key: 'u', label: 'x'.repeat(40) }])[0].label.length, 24);
});

test('sanitizeDeclarations: si dichiarano solo famiglie, chi non porta etichetta e i disaccordi ignorati; vuoto = null', () => {
  assert.equal(D.sanitizeDeclarations(null), null);
  assert.equal(D.sanitizeDeclarations({ altro: { keys: ['x'] } }), null);
  assert.equal(D.sanitizeDeclarations({ location: { keys: ['sala'] }, contact: ['resp'] }), null, 'le chiavi non si dichiarano piu\': una versione di prova le salvava, e cadono');
  assert.deepEqual(D.sanitizeDeclarations({ noLabel: ['a', ' a ', '', 'b'], ignored: { x: 'rack#4', '': 'z', y: '' } }),
    { noLabel: ['a', 'b'], ignored: { x: 'rack#4' } });
  assert.deepEqual(D.noLabelIds({ noLabel: ['a'] }), ['a']);
  assert.deepEqual(D.ignoredPlaces({ ignored: { x: 'r#1' } }), { x: 'r#1' });
  assert.deepEqual(D.noLabelIds(null), []);
});

test('i nomi dell\'etichetta sono FISSI: stanza, rack, unita (e il contatto non ha formato)', () => {
  assert.deepEqual(D.declaredKeys(null, 'location').map((k) => k.key), ['s', 'r', 'u']);
  assert.deepEqual(D.declaredKeys({ location: { keys: ['sala'] } }, 'location').map((k) => k.key), ['s', 'r', 'u'], 'quello che il progetto aveva salvato non conta');
  assert.deepEqual(D.declaredKeys(null, 'contact'), []);
  assert.deepEqual(D.declaredRoles(null), { room: 's', rack: 'r', unit: 'u' });
  const f = D.formatDeclaration({ s: 'Server Room', r: 'Main Rack', u: '26' }, D.declaredKeys(null, 'location'));
  assert.equal(f.text, 's=Server Room; r=Main Rack; u=26');
  const p = D.parseDeclaration(f.text, D.declaredKeys(null, 'location'));
  assert.equal(p.inFormat, true);
  assert.deepEqual(p.tags.map((t) => [t.key, t.value]), [['s', 'Server Room'], ['r', 'Main Rack'], ['u', '26']]);
});

test('parseDeclaration: legge i tag e il testo libero', () => {
  const p = D.parseDeclaration('sala=LAB; rack=T1; u=7 | PROVA 15/12', KEYS);
  assert.equal(p.inFormat, true);
  assert.deepEqual(p.tags.map((t) => [t.key, t.value]), [['sala', 'LAB'], ['rack', 'T1'], ['u', '7']]);
  assert.equal(p.free, 'PROVA 15/12');
  assert.deepEqual(p.unknown, []);
  assert.deepEqual(p.problems, []);
});

test('parseDeclaration: senza chiavi dichiarate NIENTE si interpreta (no-invenzioni)', () => {
  const p = D.parseDeclaration('sala=LAB; rack=T1', []);
  assert.equal(p.inFormat, false);
  assert.deepEqual(p.tags, []);
  assert.equal(p.text, 'sala=LAB; rack=T1', 'il testo resta com\'e\'');
});

test('parseDeclaration: l\'Aruba tiene le virgolette dentro il valore — si tolgono', () => {
  assert.equal(D.parseDeclaration('"sala=LAB; rack=T1"', KEYS).inFormat, true);
  assert.equal(D.parseDeclaration('"PNET-LAB"', KEYS).text, 'PNET-LAB');
  assert.equal(D.unquote(' "x" '), 'x');
  assert.equal(D.unquote('"a" e "b"'), 'a" e "b', 'solo le virgolette che avvolgono TUTTO il testo');
});

test('parseDeclaration: chiavi non dichiarate, doppie e vuote si segnalano, non si buttano', () => {
  const p = D.parseDeclaration('sala=LAB; piano=2; sala=B; rack=; boh', KEYS);
  assert.deepEqual(p.tags.map((t) => t.key), ['sala']);
  assert.deepEqual(p.unknown, [{ key: 'piano', value: '2' }]);
  assert.deepEqual(p.problems, ['dup:sala', 'empty:rack', 'nokey:boh']);
});

test('parseDeclaration: chiavi in maiuscolo e spazi attorno a = e ;', () => {
  const p = D.parseDeclaration('SALA = LAB ;  Rack=T1', KEYS);
  assert.deepEqual(p.tags.map((t) => [t.key, t.value]), [['sala', 'LAB'], ['rack', 'T1']]);
});

test('parseDeclaration: un testo libero qualunque non e\' «formato rotto»', () => {
  const p = D.parseDeclaration('PNET-LAB Milano', KEYS);
  assert.equal(p.inFormat, false);
  assert.equal(p.free, 'PNET-LAB Milano');
  assert.deepEqual(p.problems, []);
  assert.equal(D.parseDeclaration('', KEYS).inFormat, false);
  assert.equal(D.parseDeclaration(null, KEYS).raw, '');
});

test('parseDeclaration: le uguaglianze nel testo libero non sono tag', () => {
  const p = D.parseDeclaration('sala=LAB | nota: a=b; c=d', KEYS);
  assert.deepEqual(p.tags.map((t) => t.key), ['sala']);
  assert.equal(p.free, 'nota: a=b; c=d');
});

test('formatDeclaration: i tag nell\'ordine dell\'elenco, poi il testo libero', () => {
  const r = D.formatDeclaration({ u: '7', sala: 'LAB', rack: 'T1' }, KEYS, { free: 'PROVA' });
  assert.equal(r.text, 'sala=LAB; rack=T1; u=7 | PROVA');
  assert.equal(r.truncated, false);
  assert.equal(r.length, r.text.length);
  assert.equal(D.formatDeclaration({ sala: 'LAB' }, KEYS).text, 'sala=LAB', 'senza testo libero niente barra');
  assert.equal(D.formatDeclaration({}, KEYS, { free: 'solo testo' }).text, 'solo testo');
  assert.equal(D.formatDeclaration({}, KEYS).text, '');
});

test('formatDeclaration: va in ASCII (l\'Arista perde accenti e punto mediano) e si puo\' spegnere', () => {
  assert.equal(D.formatDeclaration({ sala: 'Contabilità · Milano' }, KEYS).text, 'sala=Contabilita - Milano');
  assert.equal(D.formatDeclaration({ sala: 'Contabilità' }, KEYS, { ascii: false }).text, 'sala=Contabilità');
  assert.equal(D.foldAscii('perché “sì” – ok'), 'perche "si" - ok');
});

test('formatDeclaration: nei valori ; | = e le quadre non passano (LibreNMS legge [lat,long])', () => {
  const r = D.formatDeclaration({ sala: 'a;b|c=d[1,2]' }, KEYS, { free: 'x|y' });
  assert.ok(!/\[|\]/.test(r.text));
  const back = D.parseDeclaration(r.text, KEYS);
  assert.equal(back.tags.length, 1, 'quello che scrivo, lo rileggo uguale');
  assert.equal(back.free, 'x-y');
});

test('formatDeclaration: oltre il limite si accorcia il testo libero PRIMA, poi i tag interi dall\'ultimo', () => {
  const free = D.formatDeclaration({ sala: 'LAB', rack: 'T1' }, KEYS, { free: 'x'.repeat(100), max: 40 });
  assert.equal(free.truncated, true);
  assert.ok(free.text.length <= 40);
  assert.ok(free.text.startsWith('sala=LAB; rack=T1 | x'), 'i tag restano interi');
  const tags = D.formatDeclaration({ sala: 'LAB', rack: 'T1', u: '7' }, KEYS, { max: 15 });
  assert.equal(tags.text, 'sala=LAB');
  assert.deepEqual(tags.dropped, ['rack', 'u']);
  assert.equal(D.formatDeclaration({ sala: 'LAB' }, KEYS, { max: 64 }).max, 64);
});

test('formatDeclaration: il limite di default e\' 255 (RFC 3418), quello di porta 64 lo passa il chiamante', () => {
  assert.equal(D.DECLARATION_FIELDS.location.max, 255);
  assert.equal(D.formatDeclaration({ sala: 'x'.repeat(300) }, KEYS).length, 255);
});

test('declarationCensus: quanti apparati scrivono nel formato', () => {
  const decl = null;  const c = D.declarationCensus([
    { sysLocation: 's=LAB; r=T1', sysContact: 'resp=x' },
    { sysLocation: 's=LAB; piano=2' },
    { sysLocation: 'PNET-LAB' },
    { sysLocation: '' }, null,
  ], decl);
  assert.equal(c.readers, 5);
  assert.deepEqual(c.fields.location, { present: 3, inFormat: 2, unknownKeys: 1 });
  assert.deepEqual(c.fields.contact, { present: 1, inFormat: 0, unknownKeys: 0 }, 'contatto: nessuna chiave dichiarata, quindi nessuno e\' «nel formato»');
});

test('famiglie dichiarate: ripulite, le graffe non passano, e una a meta\' resta ma non vale', () => {
  const f = D.sanitizeFamilies([{ id: 'u1', label: '  Forti  ', match: 'FortiGate, fortios ; fortigate', lines: 'config system snmp sysinfo\nset location "{testo}"\nend {{x}} `y`\n\n' }]);
  assert.deepEqual(f, [{ id: 'u1', label: 'Forti', match: ['fortigate', 'fortios'], lines: ['config system snmp sysinfo', 'set location "{testo}"', 'end x y'] }]);
  assert.deepEqual(D.familyIssues(f[0]), []);
  const half = D.sanitizeFamilies([{ id: 'a' }])[0];
  assert.deepEqual([half.label, half.match, half.lines], ['Costruttore', [], []]);
  assert.deepEqual(D.familyIssues(half), ['match', 'testo']);
  assert.deepEqual(D.familyIssues({ match: ['x'], lines: ['set location x'] }), ['testo'], 'senza {testo} la riga non scrive la posizione');
  assert.deepEqual(D.declaredFamilies({ families: [half, f[0]].map((x) => ({ ...x })) }).map((x) => x.id), ['u1'], 'il motore usa solo le complete');
  assert.deepEqual(D.allFamilies({ families: [{ id: 'a' }] }).map((x) => x.id), ['a'], 'il pannello le vede tutte');
});

test('famiglie dichiarate: id valido e unico, al piu\' 8, parole e righe con un tetto', () => {
  assert.deepEqual(D.sanitizeFamilies([{ id: '' }, { id: '!!!' }, null, 'x', { id: 'ok' }, { id: 'ok' }]).map((x) => x.id), ['ok']);
  assert.equal(D.sanitizeFamilies(Array.from({ length: 20 }, (_, i) => ({ id: 'f' + i }))).length, D.MAX_FAMILIES);
  const big = D.sanitizeFamilies([{ id: 'a', match: Array.from({ length: 20 }, (_, i) => 'w' + i), lines: Array.from({ length: 30 }, (_, i) => 'l' + i + ' {testo}') }])[0];
  assert.equal(big.match.length, D.MAX_MATCH); assert.equal(big.lines.length, D.MAX_LINES);
  assert.equal(D.sanitizeFamilies([{ id: 'a', lines: 'x'.repeat(500) }])[0].lines[0].length, 200);
});

test('famiglie dichiarate: stanno in `declarations` anche da sole, e non toccano i nomi fissi', () => {
  assert.equal(D.sanitizeDeclarations({ families: [] }), null);
  const d = D.sanitizeDeclarations({ families: [{ id: 'a', match: 'x', lines: 'y {testo}' }] });
  assert.deepEqual(Object.keys(d), ['families']);
  assert.deepEqual(D.declaredKeys(d, 'location').map((k) => k.key), ['s', 'r', 'u']);
});

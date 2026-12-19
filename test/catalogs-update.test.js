'use strict';
// AGGIORNARE I CATALOGHI OUI E PEN DALL'APP (server/catalogs.js): da file (le rotte di rete non si provano qui: niente rete nei test),
// con le difese che la riga di comando non aveva.
//  ① il file aggiornato sta nella cartella dei dati e quello di fabbrica non si tocca; ② una sostituzione che fa calare le voci oltre il
//  10% non avviene da sola, e con «sostituisci comunque» si; ③ un file che non e' il registro (PEN sotto 10.000) non entra mai;
//  ④ si tiene la copia del precedente e «torna alla precedente» funziona (e si puo' tornare avanti); ⑤ la scrittura e' atomica (niente
//  file a meta'); ⑥ un OUI da UN solo CSV sostituisce quel registro e lascia gli altri; ⑦ un file sbagliato si rifiuta senza toccare niente;
//  ⑧ lo stato dice cosa e' in uso; ⑨ il PEN curato a mano continua a vincere (il file e' solo la riserva).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-cat-'));
process.env.INFRANET_CATALOGS_DIR = TMP;
const catalogs = require('../server/catalogs.js');
const paths = require('../server/catalog-paths.js');

const FACTORY_OUI = fs.readFileSync(paths.factoryFile('oui-db.json'), 'utf8');
const FACTORY_PEN = fs.readFileSync(paths.factoryFile('pen-db.json'), 'utf8');

// un CSV dell'IEEE: Registry,Assignment,Organization Name,Organization Address
const csv = (reg, n, vendor, base) => ['Registry,Assignment,Organization Name,Organization Address']
  .concat(Array.from({ length: n }, (_, i) => `${reg},${(base + i).toString(16).toUpperCase().padStart(reg === 'MA-L' ? 6 : 7, '0')},"${vendor} ${i}, Inc.",Via Roma 1`)).join('\n');
// il file di testo dell'IANA: «numero» sul bordo, l'organizzazione indentata sotto
const iana = (n, first = 1) => Array.from({ length: n }, (_, i) => `${first + i}\n  Organizzazione ${first + i}\n    Contatto\n      mail@esempio.it\n`).join('\n');

test('di partenza: si usa il file di fabbrica, senza copia del precedente', () => {
  for (const id of ['oui', 'pen']) {
    const s = catalogs.status(id);
    assert.equal(s.available, true, id);
    assert.equal(s.usingFactory, true, id + ' usa quello di fabbrica');
    assert.equal(s.hasPrevious, false);
    assert.ok(s.count > 10000, id + ' ha voci: ' + s.count);
  }
});

test('PEN da file: sostituisce, tiene il precedente, il file di fabbrica non si tocca', () => {
  const r = catalogs.updateFromFiles('pen', [{ name: 'enterprise-numbers', text: iana(70000) }], {});
  assert.equal(r.status.usingFactory, false);
  assert.equal(r.status.count, 70000);
  assert.equal(r.status.hasPrevious, true, 'la copia del precedente c\'e\'');
  assert.ok(r.status.previousCount > 10000);
  assert.equal(fs.readFileSync(paths.factoryFile('pen-db.json'), 'utf8'), FACTORY_PEN, 'quello di fabbrica e\' intatto');
  assert.ok(fs.existsSync(path.join(TMP, 'pen-db.json')), 'quello aggiornato sta nella cartella dei dati');
  assert.equal(JSON.parse(fs.readFileSync(path.join(TMP, 'pen-db.json'), 'utf8')).source, 'file:enterprise-numbers');
  assert.deepEqual(fs.readdirSync(TMP).filter((f) => /\.tmp-/.test(f)), [], 'nessun file a meta\' rimasto');
});

test('un calo oltre il 10% non sostituisce da solo; con «comunque» si', () => {
  const before = catalogs.status('pen').count;
  assert.throws(() => catalogs.updateFromFiles('pen', [{ name: 'x', text: iana(40000) }], {}), (e) => e.code === 'shrink' && e.extra.current === before && e.extra.next === 40000 && e.extra.percent === 43);
  assert.equal(catalogs.status('pen').count, before, 'niente e\' cambiato');
  const forced = catalogs.updateFromFiles('pen', [{ name: 'x', text: iana(40000) }], { force: true });
  assert.equal(forced.status.count, 40000);
});

test('un file che non e\' il registro (PEN sotto 10.000) non entra nemmeno forzando', () => {
  const before = catalogs.status('pen').count;
  assert.throws(() => catalogs.updateFromFiles('pen', [{ name: 'x', text: iana(500) }], { force: true }), (e) => e.code === 'tooFew');
  assert.throws(() => catalogs.updateFromFiles('pen', [{ name: 'x', text: 'questo non e\' il registro' }], { force: true }), (e) => e.code === 'tooFew' || e.code === 'badFile');
  assert.equal(catalogs.status('pen').count, before);
});

test('torna alla precedente, e si puo\' tornare avanti', () => {
  const now = catalogs.status('pen').count;           // 40000
  const prev = catalogs.status('pen').previousCount;  // 70000
  const back = catalogs.restorePrevious('pen');
  assert.equal(back.status.count, prev);
  assert.equal(back.status.previousCount, now, 'il file sostituito diventa la copia');
  assert.equal(catalogs.restorePrevious('pen').status.count, now, 'e si torna avanti');
});

test('OUI da UN solo CSV: sostituisce quel registro e lascia gli altri', () => {
  const before = catalogs.status('oui');
  const regs = before.byRegistry;
  assert.ok(regs['MA-L'] > 1000 && (regs['MA-M'] || 0) > 0, 'il file di fabbrica ha piu\' registri');
  const r = catalogs.updateFromFiles('oui', [{ name: 'mam.csv', text: csv('MA-M', 900, 'Nuovo', 0x100000) }], { force: true });
  assert.equal(r.status.byRegistry['MA-M'], 900, 'il registro caricato e\' quello nuovo');
  assert.equal(r.status.byRegistry['MA-L'], regs['MA-L'], 'gli altri restano com\'erano');
  const doc = JSON.parse(fs.readFileSync(path.join(TMP, 'oui-db.json'), 'utf8'));
  assert.equal(Object.keys(doc.entries).length, r.status.count);
  assert.ok(doc.sources.some((s) => s.registry === 'MA-L') && doc.sources.some((s) => s.url === 'file:mam.csv'), 'le fonti dicono da dove viene ogni registro');
  assert.equal(fs.readFileSync(paths.factoryFile('oui-db.json'), 'utf8'), FACTORY_OUI, 'quello di fabbrica e\' intatto');
});

test('un file sbagliato si rifiuta e non tocca niente', () => {
  const before = JSON.stringify(catalogs.status('oui'));
  for (const text of ['non,un,csv\n1,2,3', 'Registry,Assignment,Organization Name\nXX,001122,Foo', '']) {
    assert.throws(() => catalogs.updateFromFiles('oui', [{ name: 'a.csv', text: text || ' ' }], { force: true }), (e) => ['badFile', 'noFile'].includes(e.code));
  }
  assert.throws(() => catalogs.updateFromFiles('oui', [], {}), (e) => e.code === 'noFile');
  assert.throws(() => catalogs.updateFromFiles('sconosciuto', [{ name: 'a', text: 'x' }], {}), (e) => e.code === 'unknown');
  assert.equal(JSON.stringify(catalogs.status('oui')), before);
});

test('un calo forte dell\'OUI non sostituisce da solo (un CSV completo ma molto piu\' piccolo del registro)', () => {
  const cur = catalogs.status('oui').byRegistry['MA-L'];
  assert.throws(() => catalogs.updateFromFiles('oui', [{ name: 'oui.csv', text: csv('MA-L', Math.max(1100, Math.round(cur * 0.5)), 'Pochi', 0x200000) }], {}), (e) => e.code === 'shrink');
});

test('la lettura segue il file aggiornato, e quello di fabbrica quando non c\'e\'', () => {
  assert.equal(paths.resolveRead('pen-db.json'), path.join(TMP, 'pen-db.json'));
  assert.equal(paths.resolveRead('non-c-e.json'), paths.factoryFile('non-c-e.json'));
});

test('ricarica a caldo: il PEN si rilegge senza riavviare, e quello curato a mano vince sempre', () => {
  const classify = require('../server/classify.js');
  catalogs.updateFromFiles('pen', [{ name: 'x', text: iana(30000, 100000) + '\n9\n  Cisco Systems, Inc.\n    c\n      m\n' }], { force: true });
  // 100001 e' nel file nuovo ma non in quello di fabbrica
  assert.equal(classify._penFromObjectId('1.3.6.1.4.1.100001.1.1'), 100001);
  assert.equal(typeof classify._reloadCatalogs, 'function');
  assert.equal(classify._vendorByObjectId('1.3.6.1.4.1.9.1.1'), 'Cisco', 'il nome curato a mano vince sul registro');
  assert.equal(classify._vendorByObjectId('1.3.6.1.4.1.100005.1.1'), 'Organizzazione 100005', 'un numero solo del file nuovo si risolve: la cache si e\' rinfrescata');
});

test('da internet (senza rete: il download e\' finto) e una sola operazione alla volta', async () => {
  const pen = require('../scripts/update-pen-db.js');
  const vero = pen.download;
  let chiamate = 0;
  pen.download = async () => { chiamate++; await new Promise((r) => setTimeout(r, 60)); return iana(72000, 500000); };
  try {
    const prima = catalogs.updateFromNetwork('pen', { force: true });
    await assert.rejects(() => catalogs.updateFromNetwork('pen', {}), (e) => e.code === 'busy', 'mentre una gira, la seconda aspetta');
    const r = await prima;
    assert.equal(r.status.count, 72000);
    assert.equal(chiamate, 1);
    // un errore di rete non tocca niente e libera il lucchetto
    pen.download = async () => { throw new Error('rete assente'); };
    const count = catalogs.status('pen').count;
    await assert.rejects(() => catalogs.updateFromNetwork('pen', {}), (e) => e.code === 'network' && /rete assente/.test(e.extra.message));
    assert.equal(catalogs.status('pen').count, count);
    pen.download = async () => iana(72000, 500000);
    assert.equal((await catalogs.updateFromNetwork('pen', {})).status.count, 72000, 'e il lucchetto si e\' liberato');
  } finally { pen.download = vero; }
});

// ── Il catalogo hardware scrive nella cartella dati, ma il confronto parte da quello di fabbrica ──────────────────────
test('catalogo hardware: con --prev-dir il primo aggiornamento in cartella dati confronta con la fabbrica, senza un diff inventato', () => {
  const { spawnSync } = require('child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-hwcat-'));
  const source = path.join(root, 'src'), factory = path.join(root, 'factory'), userData = path.join(root, 'user');
  fs.mkdirSync(source, { recursive: true }); fs.mkdirSync(factory, { recursive: true }); fs.mkdirSync(userData, { recursive: true });
  const yaml = (slug, brand, model, n) => ['slug: ' + slug, 'manufacturer: ' + brand, 'model: ' + model, 'u_height: 1', 'interfaces:']
    .concat(Array.from({ length: n }, (_, i) => ['  - name: p' + (i + 1), '    type: 1000base-t']).flat()).join('\n');
  try {
    fs.writeFileSync(path.join(source, 'a.yaml'), yaml('cisco-c9300', 'Cisco', 'Catalyst 9300-24P', 24), 'utf8');
    fs.writeFileSync(path.join(source, 'b.yaml'), yaml('acme-x100', 'Acme', 'X-100', 24), 'utf8');
    const none = path.join(root, 'assente.json');
    const run = (dir, extra) => spawnSync(process.execPath, [path.resolve(__dirname, '..', 'scripts', 'update-device-types.js'), '--quiet', '--input=' + source,
      '--canonical=' + path.join(dir, 'device-types-canonical.json'), '--catalog=' + path.join(dir, 'device-types.json'),
      '--manifest=' + path.join(dir, 'device-types-manifest.json'), '--diff=' + path.join(dir, 'device-types-diff.json'),
      '--aliases=' + none, '--overrides=' + none, '--exclusions=' + none].concat(extra || []), { encoding: 'utf8', windowsHide: true });
    assert.equal(run(factory).status, 0, 'il file di fabbrica');
    // stessa sorgente, cartella dati VUOTA, stato precedente = fabbrica: nessuna novita'
    const r = run(userData, ['--prev-dir=' + factory]);
    assert.equal(r.status, 0, r.stderr);
    const withPrev = JSON.parse(fs.readFileSync(path.join(userData, 'device-types-diff.json'), 'utf8'));
    assert.equal(withPrev.counts.added, 0, 'con la fabbrica come stato precedente non c\'e\' nulla di nuovo');
    assert.ok(fs.existsSync(path.join(userData, 'device-types.json')), 'il catalogo e\' stato scritto nella cartella dati');
    // la fabbrica non si tocca
    const before = fs.readFileSync(path.join(factory, 'device-types.json'), 'utf8');
    assert.equal(run(userData, ['--prev-dir=' + factory]).status, 0);
    assert.equal(fs.readFileSync(path.join(factory, 'device-types.json'), 'utf8'), before);
    // senza --prev-dir il confronto parte dal vuoto: tutto sembra nuovo (e' il difetto che si evita)
    const empty = path.join(root, 'empty'); fs.mkdirSync(empty);
    assert.equal(run(empty).status, 0);
    assert.ok(JSON.parse(fs.readFileSync(path.join(empty, 'device-types-diff.json'), 'utf8')).counts.added >= 2);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('catalogo hardware: «controlla» con --report scrive le differenze che l\'aggiornamento porterebbe, senza aggiornare', () => {
  const { spawnSync } = require('child_process');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-hwcheck-'));
  const source = path.join(root, 'src'); fs.mkdirSync(source, { recursive: true });
  try {
    fs.writeFileSync(path.join(source, 'a.yaml'), ['slug: acme-x100', 'manufacturer: Acme', 'model: X-100', 'u_height: 1', 'interfaces:'].concat(Array.from({ length: 24 }, (_, i) => ['  - name: p' + (i + 1), '    type: 1000base-t']).flat()).join('\n'), 'utf8');
    const none = path.join(root, 'assente.json'), report = path.join(root, 'report.json');
    const r = spawnSync(process.execPath, [path.resolve(__dirname, '..', 'scripts', 'update-device-types.js'), '--quiet', '--check', '--input=' + source, '--report=' + report,
      '--canonical=' + path.join(root, 'c.json'), '--catalog=' + path.join(root, 'k.json'), '--manifest=' + path.join(root, 'm.json'), '--diff=' + path.join(root, 'd.json'),
      '--aliases=' + none, '--overrides=' + none, '--exclusions=' + none], { encoding: 'utf8', windowsHide: true });
    assert.equal(r.status, 2, 'c\'e\' una revisione nuova (exit 2)');
    assert.ok(JSON.parse(fs.readFileSync(report, 'utf8')).counts.added >= 1, 'il rapporto dice cosa arriverebbe');
    assert.ok(!fs.existsSync(path.join(root, 'k.json')), 'controllare non scrive il catalogo');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

'use strict';
// DA DOVE SI SCARICA IL CATALOGO HARDWARE (Impostazioni › Catalogo hardware): l'installazione sceglie un repository (con un ramo
// facoltativo) o una cartella locale; si salva, vale per tutti i progetti e per i prossimi aggiornamenti.
//  ① di partenza c'e' il predefinito (il catalogo CC0 della comunita' NetBox); ② un indirizzo vale solo se https e SENZA nome utente e
//  password dentro (verrebbero salvati in chiaro); ③ un ramo non puo' cominciare con «-» ne' avere caratteri strani;
//  ④ la cartella dev'essere un percorso assoluto che esiste; ⑤ un campo non valido rifiuta TUTTO senza scrivere niente;
//  ⑥ «ripristina» torna al predefinito; ⑦ il registro dice QUALI campi sono cambiati, mai i valori; ⑧ l'aggiornatore riceve
//  proprio quello che e' salvato (cartella oppure indirizzo + ramo).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-catsrc-'));
process.env.INFRANET_SETTINGS_FILE = path.join(TMP, 'settings.json');
const store = require('../server/settings-store.js');

test('di partenza: il predefinito, modalita\' indirizzo, niente ramo e niente cartella', () => {
  const c = store.getCatalogSource();
  assert.deepEqual([c.mode, c.sourceUrl, c.ref, c.localDir], ['url', '', '', '']);
  assert.equal(c.defaultSource, 'https://github.com/netbox-community/devicetype-library.git');
  assert.equal(store.getSettings().catalog.defaultSource, c.defaultSource, 'la scheda lo riceve con le impostazioni');
});

test('un indirizzo https con un ramo si salva e resta', () => {
  const out = store.setCatalogSource({ sourceUrl: 'https://git.azienda.it/it/devicetype-library.git', ref: 'release-2026.12' }, 'admin');
  assert.ok(out.settings, JSON.stringify(out));
  const c = store.getCatalogSource();
  assert.equal(c.sourceUrl, 'https://git.azienda.it/it/devicetype-library.git');
  assert.equal(c.ref, 'release-2026.12');
  assert.equal(JSON.parse(fs.readFileSync(process.env.INFRANET_SETTINGS_FILE, 'utf8')).catalog.sourceUrl, c.sourceUrl, 'sta nel file delle impostazioni');
});

test('un indirizzo non valido rifiuta TUTTO e non scrive niente', () => {
  const prima = JSON.stringify(store.getCatalogSource());
  for (const bad of ['http://git.azienda.it/x.git', 'https://utente:segreto@git.azienda.it/x.git', 'https://utente@git.azienda.it/x.git', 'ftp://x/y', 'git@github.com:x/y.git', 'https://a b.it/x', 'non un indirizzo', 'https://' + 'a'.repeat(400) + '.it/x']) {
    const out = store.setCatalogSource({ sourceUrl: bad, ref: 'altro' }, 'admin');
    assert.equal(out.error, 'sourceUrl', bad);
  }
  assert.equal(JSON.stringify(store.getCatalogSource()), prima, 'niente e\' cambiato, nemmeno il ramo mandato insieme');
});

test('il ramo: solo caratteri ordinari, e mai uno che parta con «-» (sarebbe un\'opzione di git)', () => {
  for (const bad of ['--upload-pack=x', '-b', 'a b', 'a;b', 'a$(x)', 'x'.repeat(101), '../x\n']) assert.equal(store.setCatalogSource({ ref: bad }, 'admin').error, 'ref', JSON.stringify(bad));
  for (const ok of ['main', 'v1.2.3', 'release/2026.12', 'abc123']) assert.ok(store.setCatalogSource({ ref: ok }, 'admin').settings, ok);
});

test('la cartella: percorso assoluto che esiste ed e\' una cartella', () => {
  const dir = path.join(TMP, 'modelli'); fs.mkdirSync(dir);
  const file = path.join(TMP, 'file.txt'); fs.writeFileSync(file, 'x');
  assert.equal(store.setCatalogSource({ mode: 'folder', localDir: 'relativo/modelli' }, 'admin').error, 'localDir');
  assert.equal(store.setCatalogSource({ mode: 'folder', localDir: path.join(TMP, 'non-esiste') }, 'admin').error, 'localDirMissing');
  assert.equal(store.setCatalogSource({ mode: 'folder', localDir: file }, 'admin').error, 'localDirMissing', 'un file non e\' una cartella');
  assert.equal(store.setCatalogSource({ mode: 'folder', localDir: '' }, 'admin').error, 'localDir', 'in modalita\' cartella serve la cartella');
  const out = store.setCatalogSource({ mode: 'folder', localDir: dir }, 'admin');
  assert.ok(out.settings);
  assert.deepEqual([store.getCatalogSource().mode, store.getCatalogSource().localDir], ['folder', dir]);
  // tornando a «indirizzo» la cartella resta ricordata ma non si usa
  store.setCatalogSource({ mode: 'url' }, 'admin');
  assert.equal(store.getCatalogSource().localDir, dir);
});

test('ripristina: torna al predefinito', () => {
  store.setCatalogSource({ sourceUrl: 'https://git.azienda.it/x.git', ref: 'main' }, 'admin');
  assert.ok(store.setCatalogSource({ reset: true }, 'admin').settings);
  const c = store.getCatalogSource();
  assert.deepEqual([c.mode, c.sourceUrl, c.ref, c.localDir], ['url', '', '', '']);
});

test('il registro dice quali campi sono cambiati, mai i valori', () => {
  store.setCatalogSource({ reset: true }, 'admin');
  store.setCatalogSource({ sourceUrl: 'https://segreto-interno.azienda.it/x.git' }, 'giulia');
  const log = store.getLog().filter((e) => /^catalog\.source\./.test(e.what));
  assert.ok(log.length >= 1);
  assert.equal(log[0].what, 'catalog.source.save');
  assert.deepEqual(log[0].fields, ['sourceUrl']);
  assert.equal(log[0].by, 'giulia');
  assert.ok(!JSON.stringify(log).includes('segreto-interno'), 'nessun valore nel registro');
});

test('l\'aggiornatore riceve cio\' che e\' salvato: indirizzo + ramo, oppure la cartella', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'integrations.js'), 'utf8');
  const fn = src.slice(src.indexOf('function _runCatalogUpdater'), src.indexOf("router.post('/api/integrations/dcim/catalog/check'"));
  assert.match(fn, /getCatalogSource\(\)/, 'legge la sorgente salvata');
  assert.match(fn, /'--input=' \+ src\.localDir/, 'cartella → --input');
  assert.match(fn, /'--source=' \+ src\.sourceUrl/, 'indirizzo → --source');
  assert.match(fn, /'--ref=' \+ src\.ref/, 'ramo → --ref');
  assert.match(src, /router\.use\('\/api\/settings', auth\.requireAdmin\)|requireAdmin/, 'le rotte delle impostazioni sono dell\'amministratore');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'server', 'routes', 'settings.js'), 'utf8'), /router\.use\('\/api\/settings', auth\.requireAdmin\)/, 'e il salvataggio e\' sotto lo stesso cancello');
});

// ── Backup degli apparati: la cartella dei file (stesso archivio, stessa scrittura atomica) ──────────────────────────────────────────
test('la cartella dei backup degli apparati: percorso assoluto che esiste; si salva, resta, e un altro salvataggio non la perde', () => {
  assert.equal(store.getDeviceBackupFolder(), '');
  const dir = path.join(TMP, 'backup-rete'); fs.mkdirSync(dir);
  assert.equal(store.setDeviceBackupFolder({ path: 'relativa/x' }, 'admin').error, 'path');
  assert.equal(store.setDeviceBackupFolder({ path: path.join(TMP, 'non-esiste') }, 'admin').error, 'pathMissing');
  assert.equal(store.setDeviceBackupFolder({ path: path.join(TMP, 'file.txt') }, 'admin').error, 'pathMissing', 'un file non e\' una cartella');
  assert.equal(store.getDeviceBackupFolder(), '', 'un rifiuto non scrive niente');
  const ok = store.setDeviceBackupFolder({ path: dir }, 'admin');
  assert.deepEqual([ok.changed, store.getDeviceBackupFolder()], [true, dir]);
  assert.equal(store.getSettings().deviceBackup.folder.path, dir, 'la scheda la riceve con le impostazioni');
  store.setCatalogSource({ ref: 'main' }, 'admin');          // un altro salvataggio riscrive tutto il file
  assert.equal(store.getDeviceBackupFolder(), dir, 'non si perde');
  assert.equal(store.setDeviceBackupFolder({ path: dir }, 'admin').changed, false, 'lo stesso valore non cambia nulla');
});

test('la cartella dei backup: il registro dice QUALE campo, mai il percorso; "" la toglie', () => {
  const dir = path.join(TMP, 'backup-rete');
  store.setDeviceBackupFolder({ path: '' }, 'admin');
  assert.equal(store.getDeviceBackupFolder(), '');
  const log = JSON.stringify(store.getLog());
  assert.ok(log.includes('deviceBackup.folder.save') && log.includes('deviceBackup.folder.clear'));
  assert.ok(!log.includes('backup-rete') && !log.includes(dir), 'mai il percorso nel registro');
});

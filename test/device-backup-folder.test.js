'use strict';
// La fonte «Cartella»: guarda i file dove un programma salva i backup. Solo nome, data e dimensione; mai il contenuto; sola lettura.
//  ① come si riconosce il file di un apparato (e quali NO: un nome piu' lungo non e' un altro apparato);
//  ② pieno = riuscito, vuoto = non riuscito, l'ultimo per data vince, una data nel futuro non vale;
//  ③ una sottocartella col nome dell'apparato vale; un collegamento simbolico no;
//  ④ percorsi sbagliati: un codice, mai il percorso; ⑤ «Prova» conta file e apparati riconosciuti;
//  ⑥ la fonte rispetta il contratto del registro, e la lettura non apre i file.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const F = require('../server/device-backup-folder');
const P = require('../server/device-backup-providers');

const NOW = Date.parse('2026-12-22T10:00:00Z');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-dbf-'));
const put = (dir, name, content, at) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); if (at) fs.utimesSync(f, new Date(at), new Date(at)); return f; };
const day = (n) => NOW - n * 86400000;

test('un file e\' di un apparato: nome intero, o nome + data (qualunque estensione)', () => {
  const ok = [['sw-core.cfg', 'sw-core'], ['SW-Core.CFG', 'sw-core'], ['sw-core', 'sw-core'], ['sw-core_2026-12-21_0300.cfg', 'sw-core'], ['sw-core.2026-12-21.txt', 'sw-core'], ['sw-core-20261221.cfg', 'sw-core'], ['sw.lab.cfg', 'sw.lab'], ['sw.lab', 'sw.lab']];
  for (const [file, key] of ok) assert.ok(F.fileMatches(file, key), file + ' → ' + key);
  const no = [['sw-core-lab_2026-12-21.cfg', 'sw-core'], ['sw-core2.cfg', 'sw-core'], ['sw-core_backup.cfg', 'sw-core'], ['sw-core_2026-13-01.cfg', 'sw-core'], ['sw-core_2026-12-32.cfg', 'sw-core'], ['xsw-core.cfg', 'sw-core'], ['', 'sw-core'], ['sw-core.cfg', '']];
  for (const [file, key] of no) assert.ok(!F.fileMatches(file, key), file + ' non e\' di ' + key);
});

test('l\'ultimo file per data di modifica e\' l\'osservazione; pieno = riuscito', () => {
  const d = tmp();
  put(d, 'sw-a_2026-12-10.cfg', 'vecchio', day(12));
  put(d, 'sw-a_2026-12-21.cfg', 'nuovo di zecca', day(1));
  put(d, 'sw-b.cfg', 'x', day(3));
  put(d, 'altro.txt', 'x', day(0));
  const out = F.observe({ config: { path: d }, now: NOW }, [{ key: 'sw-a' }, { key: 'SW-B' }, { key: 'sw-zzz' }]);
  assert.equal(out.length, 2, 'un apparato senza file non ha osservazione');
  const a = out.find((o) => o.key === 'sw-a'), b = out.find((o) => o.key === 'SW-B');
  assert.equal(a.status, 'success'); assert.equal(a.size, 14); assert.ok(Math.abs(a.at - day(1)) < 2000);
  assert.equal(b.status, 'success', 'maiuscole e minuscole non contano');
});

test('un file vuoto e\' un backup non riuscito', () => {
  const d = tmp();
  put(d, 'sw-a_2026-12-21.cfg', '', day(1));
  const [o] = F.observe({ config: { path: d }, now: NOW }, [{ key: 'sw-a' }]);
  assert.deepEqual([o.status, o.size], ['failed', 0]);
});

test('una data nel futuro non vale: un orologio sbagliato non rende «aggiornato» un backup vecchio', () => {
  const d = tmp();
  put(d, 'sw-a_2026-01-01.cfg', 'x', NOW + 5 * 86400000);
  assert.deepEqual(F.observe({ config: { path: d }, now: NOW }, [{ key: 'sw-a' }]), []);
  put(d, 'sw-a_2026-12-01.cfg', 'x', day(20));
  const [o] = F.observe({ config: { path: d }, now: NOW }, [{ key: 'sw-a' }]);
  assert.ok(Math.abs(o.at - day(20)) < 2000, 'vale il file buono, non quello del futuro');
});

test('una sottocartella che si chiama come l\'apparato vale, qualunque sia il nome del file', () => {
  const d = tmp();
  put(d, 'sw-a/config', 'x', day(2));
  put(d, 'sw-a/config.old', 'xx', day(9));
  put(d, 'sw-b/dentro/piu/giu.cfg', 'x', day(1));
  const out = F.observe({ config: { path: d }, now: NOW }, [{ key: 'sw-a' }, { key: 'sw-b' }]);
  assert.deepEqual(out.map((o) => o.key), ['sw-a'], 'un solo livello');
  assert.ok(Math.abs(out[0].at - day(2)) < 2000);
});

test('un collegamento simbolico non si segue (ne\' file ne\' cartelle)', (t) => {
  const d = tmp(), fuori = tmp();
  put(fuori, 'segreto.cfg', 'x', day(1));
  put(fuori, 'sw-c/config', 'x', day(1));
  try { fs.symlinkSync(path.join(fuori, 'segreto.cfg'), path.join(d, 'sw-a.cfg')); fs.symlinkSync(path.join(fuori, 'sw-c'), path.join(d, 'sw-c'), 'dir'); }
  catch (_) { return t.skip('collegamenti simbolici non permessi qui'); }
  assert.deepEqual(F.observe({ config: { path: d }, now: NOW }, [{ key: 'sw-a' }, { key: 'sw-c' }]), []);
  assert.equal(F.scan(d, ['sw-a']).files, 0, 'non conta nemmeno come file della cartella');
});

test('percorsi sbagliati: un codice, mai il percorso', () => {
  const d = tmp(), f = put(d, 'file.txt', 'x');
  const code = (p) => { try { F.scan(p, ['a']); return 'nessun errore'; } catch (e) { return e.code; } };
  assert.equal(code('relativo/cartella'), 'path');
  assert.equal(code(''), 'path');
  assert.equal(code('/tmp/\0x'), 'path');
  assert.equal(code(path.join(d, 'non-esiste')), 'missing');
  assert.equal(code(f), 'not-a-folder');
  const r = F.probe(path.join(d, 'non-esiste'), [], NOW);
  assert.deepEqual(r, { ok: false, code: 'missing' });
  assert.ok(!JSON.stringify(r).includes(d));
});

test('«Prova»: quanti file, quanti apparati riconosciuti, il piu\' recente', () => {
  const d = tmp();
  put(d, 'sw-a_2026-12-21.cfg', 'x', day(1));
  put(d, 'sw-b.cfg', 'x', day(5));
  put(d, 'note.txt', 'x');
  fs.mkdirSync(path.join(d, 'sw-c')); put(d, 'sw-c/c', 'x', day(2));
  const r = F.probe(d, [{ key: 'sw-a' }, { key: 'sw-b' }, { key: 'sw-c' }, { key: 'sw-d' }], NOW);
  assert.equal(r.ok, true); assert.equal(r.files, 3, 'i file direttamente nella cartella'); assert.equal(r.devices, 4); assert.equal(r.recognized, 3);
  assert.ok(Math.abs(r.newestAt - day(1)) < 2000);
});

test('il contenuto dei file non si apre mai', () => {
  const d = tmp();
  put(d, 'sw-a.cfg', 'enable secret 5 $1$abc', day(1));
  const orig = { read: fs.readFileSync, open: fs.openSync, rs: fs.createReadStream, rf: fs.promises && fs.promises.readFile };
  const touched = [];
  fs.readFileSync = function (p, ...r) { if (String(p).includes('sw-a.cfg')) touched.push('readFileSync'); return orig.read.call(this, p, ...r); };
  fs.openSync = function (p, ...r) { if (String(p).includes('sw-a.cfg')) touched.push('openSync'); return orig.open.call(this, p, ...r); };
  fs.createReadStream = function (p, ...r) { if (String(p).includes('sw-a.cfg')) touched.push('createReadStream'); return orig.rs.call(this, p, ...r); };
  try { F.observe({ config: { path: d }, now: NOW }, [{ key: 'sw-a' }]); F.probe(d, [{ key: 'sw-a' }], NOW); }
  finally { fs.readFileSync = orig.read; fs.openSync = orig.open; fs.createReadStream = orig.rs; }
  assert.deepEqual(touched, []);
});

test('la fonte rispetta il contratto del registro', () => {
  P._reset();
  assert.equal(P.register(F.provider), true);
  const d = P.describe().find((x) => x.id === 'folder');
  assert.deepEqual([d.tier, d.capabilities], ['free', { observe: true, list: true }]);
  assert.deepEqual(d.methods, ['ansible', 'rancid', 'oxidized', 'git', 'manual']);
  assert.ok(!('config' in d) && !JSON.stringify(d).includes('function'));
  P._reset();
});

test('l\'elenco delle versioni: i file dell\'apparato dal piu\' recente; mai il contenuto, mai un nome fuori dal charset', () => {
  const d = tmp();
  put(d, 'sw-a_2026-12-10.cfg', 'vecchio', day(12));
  put(d, 'sw-a_2026-12-21.cfg', 'nuovo di zecca', day(1));
  put(d, 'sw-a_2026-12-15 copia.cfg', 'nome con spazio', day(7));      // fuori dal charset: non si elenca
  put(d, 'sw-a-lab_2026-12-21.cfg', 'di un altro', day(1));
  put(d, 'sw-b.cfg', 'x', day(3));
  put(d, 'sw-a_2027-01-01.cfg', 'dal futuro', day(-30));                // un numero nudo (-30) era un istante del 1969: su Linux si elencava
  put(d, 'sw-a/config', 'in sottocartella', day(2));                    // solo direttamente nella cartella
  const list = F.list({ config: { path: d }, now: NOW }, { key: 'SW-A' });
  assert.deepEqual(list.map((v) => v.name), ['sw-a_2026-12-21.cfg', 'sw-a_2026-12-10.cfg']);
  assert.deepEqual(list.map((v) => v.size), [14, 7]);
  assert.deepEqual(F.list({ config: { path: d }, now: NOW }, { key: '' }), []);
  assert.throws(() => F.list({ config: { path: path.join(d, 'non-esiste') }, now: NOW }, { key: 'sw-a' }), (e) => e.code === 'missing');
});

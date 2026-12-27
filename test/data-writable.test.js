'use strict';
// «Il server può scrivere nei suoi dati?» (server/data-writable.js). Il caso vero (27/12/2026): un volume Docker nato con il
// contenitore che girava come root, poi aggiornato all'immagine che gira come `node`: l'app partiva e niente si salvava.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { unwritableDirs, writableWarning, DOCKER_FIX } = require('../server/data-writable');
const { loadApp } = require('../tools/smoke-dom-stub.js');

const ROOT = path.join(__dirname, '..');
const leggi = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// Un disco finto: `esistono` sono le cartelle che ci sono, `chiuse` quelle senza permesso di scrittura. Non ha metodi che scrivono:
// un controllo che provasse a creare un file o una cartella fallirebbe qui.
function disco(esistono, chiuse) {
  const r = (p) => path.resolve(p);
  const si = new Set(esistono.map(r)), no = new Set((chiuse || []).map(r));
  const err = (code) => Object.assign(new Error(code), { code });
  return {
    statSync: (p) => { if (!si.has(r(p))) throw err('ENOENT'); return {}; },
    accessSync: (p) => { if (no.has(r(p))) throw err('EACCES'); },
  };
}

test('volume di root: ogni cartella dei dati risulta non scrivibile, anche quella che non c e ancora (si guarda dove andrebbe creata)', () => {
  const d = disco(['/data', '/data/projects'], ['/data', '/data/projects']);
  assert.deepStrictEqual(unwritableDirs(['/data/projects', '/data', '/data/catalogs'], d), ['/data/projects', '/data', '/data/catalogs'].map((p) => path.resolve(p)));
});

test('volume a posto: niente, e una cartella da creare sotto una scrivibile non e un problema', () => {
  const d = disco(['/data', '/data/projects'], []);
  assert.deepStrictEqual(unwritableDirs(['/data/projects', '/data', '/data/catalogs', '/data/catalogs', null, ''], d), []);
});

test('solo una chiusa: si nomina solo quella, una volta sola', () => {
  const d = disco(['/data', '/data/projects'], ['/data/projects']);
  assert.deepStrictEqual(unwritableDirs(['/data', '/data/projects', '/data/projects'], d), [path.resolve('/data/projects')]);
});

test('su disco vero, una cartella temporanea si scrive e il controllo non ci lascia niente dentro', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-dw-'));
  assert.deepStrictEqual(unwritableDirs([dir, path.join(dir, 'non-c-e')]), []);
  assert.deepStrictEqual(fs.readdirSync(dir), [], 'nessun file di prova, nessuna cartella creata');
});

test('la riga del log: vuota se tutto si scrive; se no dice DOVE, cosa non si salva e il comando per Docker', () => {
  assert.strictEqual(writableWarning([]), '');
  const w = writableWarning(['/data', '/data/projects']);
  assert.match(w, /\/data, \/data\/projects/);
  assert.match(w, /non si salvano/);
  assert.ok(w.includes(DOCKER_FIX) && /chown -R node:node \/data/.test(DOCKER_FIX));
  assert.ok(leggi('server.js').includes('dw.writableWarning(dw.unwritableDirs(dw.dataDirs(auth.USERS_FILE)))'), 'l avvio lo dice');
});

test('/api/auth/me porta l elenco SOLO all amministratore, e solo se serve', () => {
  const a = leggi('auth.js');
  assert.ok(a.includes("const unwritable = user.role === 'admin' ? dw.unwritableDirs(dw.dataDirs(USERS_FILE)) : [];"));
  assert.ok(a.includes('...(unwritable.length ? { unwritable } : {})'));
});

test('la striscia in pagina: parte spenta, fuori da #export-area, frasi tradotte, il comando e lo stesso del log', () => {
  const html = leggi('netmapper.html');
  const m = /<div id="storage-notice"([^>]*)>([\s\S]*?)<\/div>\s*\n/.exec(html);
  assert.ok(m, 'manca <div id="storage-notice">');
  assert.ok(!/\bshow\b/.test(m[1]) && /role="alert"/.test(m[1]));
  assert.ok(html.indexOf('<div id="storage-notice"') < html.indexOf('<div id="export-area"'));
  assert.ok(m[2].includes(DOCKER_FIX), 'lo stesso comando');
  const { _i18nDict } = require('../lib/i18n.js');
  for (const k of ['sys.storageReadOnly', 'sys.storageFix']) {
    assert.ok(_i18nDict.it[k] && _i18nDict.en[k] && _i18nDict.it[k] !== _i18nDict.en[k], k);
  }
});

let APP;
test('carico l app (avviso dati non scrivibili)', () => { APP = loadApp(ROOT); assert.ok(APP.ctx); });

test('initAuth: la striscia si accende solo con un elenco non vuoto, e le cartelle entrano come TESTO', async () => {
  const ctx = APP.ctx;
  const giro = async (extra) => {
    ctx.fetch = () => Promise.resolve({ ok: true, json: () => Promise.resolve(Object.assign({ ok: true, user: { id: 1, username: 'a', role: 'admin' } }, extra)) });
    const set = new Set();
    const el = ctx.document.getElementById('storage-notice');
    el.classList = { add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c), toggle: (c, on) => { if (on) set.add(c); else set.delete(c); return !!on; } };
    await ctx.initAuth();
    return { accesa: set.has('show'), dove: ctx.document.getElementById('storage-notice-dirs').textContent };
  };
  const cattivo = '/data/<img src=x onerror=1>';
  let r = await giro({ unwritable: ['/data', cattivo] });
  assert.strictEqual(r.accesa, true);
  assert.strictEqual(r.dove, '/data · ' + cattivo, 'testo, non marcatura');
  for (const v of [undefined, [], null, 'x', true]) {
    r = await giro(v === undefined ? {} : { unwritable: v });
    assert.strictEqual(r.accesa, false, JSON.stringify(v));
  }
});

'use strict';
// ============================================================
// Il diff del catalogo dice la stessa cosa del catalogo: `dropped` = i modelli che la proiezione NON tiene
// ============================================================
// `--from-canonical` ricostruisce il catalogo in uso dal file canonico quando cambia la PROIEZIONE (il filtro per ruolo), e lasciava il diff com'era («la sorgente
// non e' cambiata»). Ma `dropped` e' la proiezione, non la sorgente: dopo un cambio di filtro il diff continuava a elencare come scartati 38 modelli (ripetitori e simili)
// che il catalogo in uso TIENE, e il manifesto ne contava 7.141 contro i 7.179 del diff — due numeri per la stessa cosa, serviti entrambi all'interfaccia. Ora
// `--from-canonical` riscrive anche `dropped` (e SOLO quello); questo file guarda il catalogo COMMITTATO e il percorso.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'data', f), 'utf8'));

test('il catalogo COMMITTATO e il suo diff dicono lo stesso: nessun modello e\' insieme tenuto e «scartato», e i conti tornano', () => {
  const diff = read('device-types-diff.json'), man = read('device-types-manifest.json'), cat = read('device-types.json');
  const tenuti = new Set(cat.map((m) => String(m.sourceSlug || '').toLowerCase()).filter(Boolean));
  const insieme = diff.dropped.filter((d) => tenuti.has(String(d.slug).toLowerCase())).map((d) => d.slug);
  assert.deepEqual(insieme, [], 'modelli elencati come scartati ma presenti nel catalogo in uso');
  assert.equal(diff.dropped.length, man.excludedModels, 'il diff e il manifesto contano gli scartati allo stesso modo');
  assert.equal(cat.length + diff.dropped.length, man.canonicalModels, 'tenuti + scartati = tutti i modelli del canonico');
});

// ── Il percorso: un canonico piccolo, scritto in una cartella temporanea ─────────────────────────────────────────────
function canonicoDi(modelli) {
  return { schemaVersion: 1, models: modelli.map((m) => ({
    sourceSlug: m.slug, model: m.model, manufacturer: { name: m.brand },
    raw: { slug: m.slug, manufacturer: m.brand, model: m.model, u_height: m.u, interfaces: m.ifs || [] },
  })) };
}
const sw = (slug, n) => ({ slug, brand: 'Acme', model: slug.toUpperCase(), u: 1, ifs: Array.from({ length: n }, (_, i) => ({ name: 'Gi1/0/' + (i + 1), type: '1000base-t' })) });

test('--from-canonical riscrive `dropped` col suo oggetto (slug, model, role, reason) e lascia il resto del diff com\'era', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-dt-diff-'));
  const w = (n, v) => { const f = path.join(dir, n); fs.writeFileSync(f, JSON.stringify(v)); return f; };
  const canonical = w('canonical.json', canonicoDi([sw('acme-sw-24', 24), sw('acme-sw-48', 48), sw('acme-vecchio', 8)]));
  const catalog = w('catalog.json', []);
  const manifest = w('manifest.json', { schemaVersion: 1, canonicalModels: 3, catalogModels: 0, excludedModels: 0, sourceRef: 'abc' });
  const sorgente = { added: ['x'], removed: [], metadataChanged: ['m1'], templateChanged: [], excludedRuntime: [], counts: { added: 1 } };
  const diff = w('diff.json', Object.assign({ schemaVersion: 1, generatedAt: '2026-01-01T00:00:00.000Z', sourceRef: 'abc', sourceSha256: 'dead' }, sorgente,
    { dropped: [{ slug: 'vecchio-elenco', model: 'ZZ', role: 'other', reason: 'role-filter' }] }));
  const exclusions = w('exclusions.json', ['acme-vecchio']);
  const overrides = w('overrides.json', {});
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'update-device-types.js'), '--from-canonical', '--quiet',
    '--canonical=' + canonical, '--catalog=' + catalog, '--manifest=' + manifest, '--diff=' + diff, '--exclusions=' + exclusions, '--overrides=' + overrides], { cwd: ROOT });
  const dopo = JSON.parse(fs.readFileSync(diff, 'utf8'));
  const cat = JSON.parse(fs.readFileSync(catalog, 'utf8')), man = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  assert.deepEqual(dopo.dropped.map((d) => d.slug), ['acme-vecchio'], 'dropped e\' quello che la proiezione scarta ORA (non l\'elenco di prima)');
  assert.deepEqual(Object.keys(dopo.dropped[0]).sort(), ['model', 'reason', 'role', 'slug']);
  assert.equal(dopo.dropped[0].reason, 'manual-exclusion');
  for (const k of Object.keys(sorgente)) assert.deepEqual(dopo[k], sorgente[k], 'la parte di sorgente del diff non si tocca: ' + k);
  assert.equal(dopo.sourceRef, 'abc'); assert.equal(dopo.generatedAt, '2026-01-01T00:00:00.000Z'); assert.equal(dopo.sourceSha256, 'dead');
  assert.equal(cat.length + dopo.dropped.length, 3);
  assert.equal(man.excludedModels, dopo.dropped.length, 'manifesto e diff contano allo stesso modo');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('senza un diff sul disco, --from-canonical non ne inventa uno', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-dt-nodiff-'));
  const w = (n, v) => { const f = path.join(dir, n); fs.writeFileSync(f, JSON.stringify(v)); return f; };
  const canonical = w('canonical.json', canonicoDi([sw('acme-sw-24', 24)]));
  const diff = path.join(dir, 'diff.json');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'update-device-types.js'), '--from-canonical', '--quiet', '--canonical=' + canonical,
    '--catalog=' + w('catalog.json', []), '--manifest=' + w('manifest.json', { canonicalModels: 1 }), '--diff=' + diff,
    '--exclusions=' + w('e.json', []), '--overrides=' + w('o.json', {})], { cwd: ROOT });
  assert.equal(fs.existsSync(diff), false);
  fs.rmSync(dir, { recursive: true, force: true });
});

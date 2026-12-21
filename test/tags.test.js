'use strict';
// I tag: un catalogo dell'organizzazione (nome e colore) e, sull'apparato, i soli id. Manuali: il programma non ne inventa.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const T = require('../lib/tags.js');

test('normalizeTags: nomi ripuliti e unici (senza badare alle maiuscole), colore valido, voci inutili fuori', () => {
  const out = T.normalizeTags([
    { id: 'a', name: '  video   sorveglianza ', color: '#B47CFF' },
    { id: 'b', name: 'Video Sorveglianza' },          // doppione
    { id: 'c', name: '' },                            // senza nome
    { id: 'a', name: 'critico', color: 'rosso' },     // id gia' usato, colore non valido
    null, 'x',
  ]);
  assert.deepEqual(out.map((t) => t.name), ['video sorveglianza', 'critico']);
  assert.equal(out[0].color, '#b47cff');
  assert.notEqual(out[1].id, 'a', 'due tag non possono avere lo stesso id');
  assert.match(out[1].color, /^#[0-9a-f]{6}$/);
});

test('normalizeTags: tetti su quanti e quanto lunghi', () => {
  const many = Array.from({ length: T.MAX_TAGS + 20 }, (_, i) => ({ id: 't' + i, name: 'n' + i }));
  assert.equal(T.normalizeTags(many).length, T.MAX_TAGS);
  assert.equal(T.normalizeTags([{ id: 'a', name: 'x'.repeat(200) }])[0].name.length, T.MAX_NAME);
});

test('tagsOfNode / countByTag: un id che il catalogo non ha piu\' non conta', () => {
  const cat = [{ id: 'v', name: 'video', color: '#111111' }, { id: 'k', name: 'critico', color: '#222222' }];
  const nodes = [{ tags: ['k', 'v', 'sparito'] }, { tags: ['v'] }, {}];
  assert.deepEqual(T.tagsOfNode(nodes[0], cat).map((t) => t.id), ['v', 'k'], 'nell\'ordine del catalogo');
  assert.deepEqual([...T.countByTag(nodes, cat)], [['v', 2], ['k', 1]]);
});

test('nodeMatches: per tag o per tipo; senza filtro passa tutto', () => {
  const n = { type: 'webcam', tags: ['v'] };
  assert.equal(T.nodeMatches(n, null), true);
  assert.equal(T.nodeMatches(n, { kind: 'tag', value: 'v' }), true);
  assert.equal(T.nodeMatches(n, { kind: 'tag', value: 'k' }), false);
  assert.equal(T.nodeMatches(n, { kind: 'type', value: 'webcam' }), true);
  assert.equal(T.nodeMatches(n, { kind: 'type', value: 'pc' }), false);
  assert.equal(T.nodeMatches({ type: 'pc' }, { kind: 'tag', value: 'v' }), false);
});

test('archivio dei tag: scrive normalizzato e rilegge; un file che non c\'e\' e\' un catalogo vuoto', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tags-')), 'tags.json');
  process.env.INFRANET_TAGS_FILE = file;
  delete require.cache[require.resolve('../server/tags-store.js')];
  const store = require('../server/tags-store.js');
  assert.deepEqual(store.readTags(), []);
  const out = store.writeTags([{ id: 'v', name: ' video ', color: '#111111' }, { name: '' }]);
  assert.deepEqual(out, [{ id: 'v', name: 'video', color: '#111111' }]);
  assert.deepEqual(store.readTags(), out);
  assert.ok(store.tagsEtag());
});

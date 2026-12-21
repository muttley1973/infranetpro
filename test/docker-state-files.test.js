'use strict';
// Docker: ogni file di stato vive nel volume /data (altrimenti si perde a ogni aggiornamento del contenitore) e l'immagine contiene
// quello che il tasto «Cataloghi» esegue a runtime. Collaudo 2.20.0: sedi/logo stavano in /app/data, e scripts/ era escluso dall'immagine.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('Dockerfile: sedi, linee WAN e logo (organization.json) stanno nel volume', () => {
  assert.match(read('Dockerfile'), /INFRANET_ORG_FILE=\/data\/organization\.json/);
  assert.match(read('.dockerignore'), /^data\/organization\.json/m, 'e non entra mai cotto nell\'immagine');
});

test('Dockerfile: il catalogo dei tag (tags.json) sta nel volume', () => {
  assert.match(read('Dockerfile'), /INFRANET_TAGS_FILE=\/data\/tags\.json/);
  assert.match(read('.dockerignore'), /^data\/tags\.json/m, 'e non entra mai cotto nell\'immagine');
});

test('immagine Docker: gli script che il tasto «Cataloghi» esegue ci sono, e git per il catalogo hardware', () => {
  const ign = read('.dockerignore').split(/\r?\n/).map((l) => l.trim());
  assert.ok(!ign.includes('scripts'), 'scripts/ (update-oui-db, update-pen-db, update-device-types) serve a runtime');
  assert.ok(!ign.includes('tools'), 'tools/import-device-types.js e\' richiesto da update-device-types.js');
  assert.ok(ign.includes('!tools/import-device-types.js'));
  assert.match(read('Dockerfile'), /apt-get install[^\n]*\bgit\b/);
});

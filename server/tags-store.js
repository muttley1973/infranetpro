'use strict';
// ============================================================
//  server/tags-store.js — il catalogo dei tag, uno per installazione (come l'organizzazione).
//
//  In un file suo (`data/tags.json`) e non dentro organization.json: quel documento si sostituisce intero a ogni
//  salvataggio del pannello «Sedi», che dei tag non sa niente e li cancellerebbe. Normalizzato in lettura e in
//  scrittura (lib/tags.js); scrittura atomica con `.bak`. Percorso iniettabile (INFRANET_TAGS_FILE) per i test.
// ============================================================
const fs = require('fs');
const path = require('path');
const { atomicWriteFile, fileEtag, readJsonWithBak } = require('./projects-store');
const { normalizeTags } = require('../lib/tags.js');

const TAGS_FILE = process.env.INFRANET_TAGS_FILE || path.join(__dirname, '..', 'data', 'tags.json');

function readTags() {
  const r = readJsonWithBak(TAGS_FILE, { shape: 'object' });
  return normalizeTags(r.value && r.value.tags);
}

function writeTags(raw) {
  const tags = normalizeTags(raw);
  const dir = path.dirname(TAGS_FILE);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  atomicWriteFile(TAGS_FILE, JSON.stringify({ tags }, null, 2));
  return tags;
}

/** Marcatore di versione del file (`null` = non c'e' ancora). */
function tagsEtag() { return fileEtag(TAGS_FILE); }

module.exports = { readTags, writeTags, tagsEtag, TAGS_FILE };

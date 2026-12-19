'use strict';

// DOVE STANNO I CATALOGHI. Tre cataloghi (modelli hardware CC0, OUI dell'IEEE, PEN dell'IANA) hanno un file DI FABBRICA nel
// repository (`data/…`, tracciato) e, quando l'amministratore li aggiorna dall'app, un file AGGIORNATO in una cartella scrivibile:
//   INFRANET_CATALOGS_DIR, oppure `data/catalogs/` (non tracciata). In Docker l'immagine la mette nel volume (`/data/catalogs`), cosi'
//   un aggiornamento sopravvive a un nuovo contenitore. Chi legge prende il file aggiornato SE c'e', altrimenti quello di fabbrica:
//   il file di fabbrica non si tocca mai, e resta la riserva.
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const FACTORY_DIR = path.join(ROOT, 'data');

function userDir() {
  const env = process.env.INFRANET_CATALOGS_DIR;
  return env ? path.resolve(env) : path.join(FACTORY_DIR, 'catalogs');
}
const userFile = (name) => path.join(userDir(), name);
const factoryFile = (name) => path.join(FACTORY_DIR, name);

/** Il file da LEGGERE: quello aggiornato se esiste, altrimenti quello di fabbrica. */
function resolveRead(name) {
  const u = userFile(name);
  try { if (fs.statSync(u).isFile()) return u; } catch (_) { /* non c'e': si usa quello di fabbrica */ }
  return factoryFile(name);
}

/** Scrive un file in modo ATOMICO: prima accanto, poi lo si rinomina sul posto (o c'e' il vecchio intero o c'e' il nuovo intero). */
function writeAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + process.pid + '-' + Date.now();
  fs.writeFileSync(tmp, data, 'utf8');
  try { fs.renameSync(tmp, file); } catch (e) {
    try { fs.rmSync(file, { force: true }); fs.renameSync(tmp, file); } catch (e2) { try { fs.rmSync(tmp, { force: true }); } catch (_) { /* best effort */ } throw e2; }
  }
}

module.exports = { ROOT, FACTORY_DIR, userDir, userFile, factoryFile, resolveRead, writeAtomic };

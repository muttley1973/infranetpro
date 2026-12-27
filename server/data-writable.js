'use strict';
// ============================================================
// DATA-WRITABLE — il server può scrivere nelle cartelle dei suoi dati?
// ============================================================
// Il caso vero (27/12/2026): un volume Docker creato quando il contenitore girava come `root`, poi aggiornato all'immagine che
// gira come `node` (dalla 2.11.10). Docker imposta i permessi solo quando il volume NASCE: i file restano di `root`, l'app parte
// e si usa, ma niente si salva — e lo si scopriva solo al primo errore («EACCES, mkdir /data/catalogs»). Qui lo si controlla e
// lo si DICE: all'avvio nel log, e nella pagina dell'amministratore.
//
// Solo un controllo dei permessi (`access`): non crea cartelle e non scrive file di prova. Una cartella che non c'è ancora si
// giudica dalla prima che c'è sopra, perché è lì che andrebbe creata.
const fs = require('fs');
const path = require('path');

function _nearestExisting(dir, fsImpl) {
  let d = path.resolve(dir);
  for (;;) {
    try { fsImpl.statSync(d); return d; } catch (e) {
      const up = path.dirname(d);
      if (!e || e.code !== 'ENOENT' || up === d) return d;
      d = up;
    }
  }
}

/** Le cartelle, fra quelle date, in cui il processo NON può scrivere (senza doppioni, nell'ordine dato). */
function unwritableDirs(dirs, fsImpl = fs) {
  const out = [];
  const seen = new Set();
  for (const dir of dirs) {
    if (!dir) continue;
    const full = path.resolve(dir);
    if (seen.has(full)) continue;
    seen.add(full);
    try { fsImpl.accessSync(_nearestExisting(full, fsImpl), fs.constants.W_OK | fs.constants.X_OK); } catch (_) { out.push(full); }
  }
  return out;
}

/** Le cartelle dei dati di questa installazione: progetti, utenti e impostazioni (accanto al file utenti), cataloghi aggiornati. */
function dataDirs(usersFile) {
  return [require('./projects-store').PROJECTS_DIR, usersFile ? path.dirname(usersFile) : null, require('./catalog-paths').userDir()];
}

// Il comando che rimette a posto il volume del contenitore (nome del servizio di docker-compose.yml).
const DOCKER_FIX = 'docker exec -u root infranetpro chown -R node:node /data';

/** La riga per il log d'avvio, o '' quando tutto si scrive. */
function writableWarning(dirs) {
  if (!dirs.length) return '';
  return [
    '  [DATI] ATTENZIONE: il server NON puo scrivere in: ' + dirs.join(', '),
    '         Progetti, impostazioni e aggiornamenti dei cataloghi non si salvano.',
    '         In Docker (volume creato da una versione vecchia): ' + DOCKER_FIX,
    '         Altrove: dai il permesso di scrittura all\'utente che avvia InfraNet.',
  ].join('\n');
}

module.exports = { unwritableDirs, dataDirs, writableWarning, DOCKER_FIX };

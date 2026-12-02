'use strict';
// ============================================================
//  MANUALE — la «guida completa» a cui porta la scheda Guida
// ============================================================
// GET /manual/it  → MANUALE_TECNICO_IT.pdf        GET /manual/en → TECHNICAL_MANUAL_EN.pdf
//
// ⚠️ Una WHITELIST di due nomi, mai un percorso preso dall'URL: la lingua sceglie fra due file fissi, qualunque altra cosa e' 404 (niente path
// traversal possibile, nemmeno in teoria). La rotta sta DOPO l'auth di sessione (come `/`): il manuale e' per chi usa l'app.
// ⚠️ I PDF stanno nella radice del repository e NON nell'immagine Docker (.dockerignore: `*.pdf`, non servono al server). Dove il file non
// c'e' si rimanda alla stessa pagina del repository pubblico invece di rispondere 404: la guida completa si apre ovunque si installi l'app.
const express = require('express');
const fs = require('fs');
const path = require('path');

const MANUALS = Object.freeze({ it: 'MANUALE_TECNICO_IT.pdf', en: 'TECHNICAL_MANUAL_EN.pdf' });
const MANUAL_REPO = 'https://github.com/muttley1973/infranetpro/blob/main/';
const INDEX_FILE = 'manual-index.json';

function createManualRouter(opts) {
  const root = (opts && opts.root) || path.join(__dirname, '..', '..');
  const router = express.Router();
  // L'INDICE dei capitoli (id, titolo, pagina, timbro) che la build dei manuali riscrive accanto ai PDF: lo legge la scheda Guida per aprire il
  // manuale alla pagina giusta. Prima di `/manual/:lang` (altrimenti «index.json» sarebbe una lingua sconosciuta → 404). Un file fisso, mai un percorso dall'URL.
  router.get('/manual/index.json', (req, res) => {
    const f = path.join(root, INDEX_FILE);
    if (!fs.existsSync(f)) return res.status(404).end();
    return res.type('application/json').set('Cache-Control', 'no-cache').sendFile(f);
  });
  router.get('/manual/:lang', (req, res) => {
    const file = Object.prototype.hasOwnProperty.call(MANUALS, req.params.lang) ? MANUALS[req.params.lang] : null;
    if (!file) return res.status(404).end();
    const local = path.join(root, file);
    if (fs.existsSync(local)) {
      return res.type('application/pdf').sendFile(local, { headers: { 'Content-Disposition': 'inline; filename="' + file + '"' } });
    }
    return res.redirect(302, MANUAL_REPO + file);
  });
  return router;
}

module.exports = createManualRouter();
module.exports.createManualRouter = createManualRouter;
module.exports.MANUALS = MANUALS;
module.exports.MANUAL_REPO = MANUAL_REPO;
module.exports.INDEX_FILE = INDEX_FILE;

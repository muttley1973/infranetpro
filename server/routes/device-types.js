'use strict';
// ============================================================
//  Router catalogo device-type — template NATIVI (ports + frontPanel) generati
//  da dati device-type pubblici (CC0) via tools/import-device-types.js
//  (--catalog). Serve SOLO questo file (mai la dir data/, che contiene segreti).
//  GET pubblica in sola lettura: e' un catalogo, non dati utente.
// ============================================================
const express = require('express');
const fs = require('fs');

const router = express.Router();
// Override via INFRANET_DEVICE_TYPES (isolamento test); default invariato.
// Il file AGGIORNATO dall'amministratore (cartella dati) se c'e', altrimenti quello di fabbrica (server/catalog-paths.js).
const catalogPaths = require('../catalog-paths');
const _catalogFile = () => process.env.INFRANET_DEVICE_TYPES || catalogPaths.resolveRead('device-types.json');

// Cache in-memory della stringa JSON grezza. Il catalogo e' ~1.4 MB: leggerlo e
// parsarlo a OGNI richiesta bloccava l'event-loop (stallo per gli altri client:
// SSE discovery, poll...). Qui lo si legge/valida UNA volta e si riserve la
// stringa cachata; si rilegge solo se il file cambia (mtime+size come chiave).
// Si serve la stringa grezza (send) invece di res.json(parsed) per saltare anche
// la ri-serializzazione. Su file assente/illeggibile/non-array -> '[]'.
let _cacheStr = null;
let _cacheKey = '';
function _catalogJson() {
  try {
    const CATALOG = _catalogFile();
    const st = fs.statSync(CATALOG);
    const key = `${CATALOG}|${st.mtimeMs}:${st.size}`;
    if (_cacheStr !== null && key === _cacheKey) return _cacheStr;
    const raw = fs.readFileSync(CATALOG, 'utf8');
    _cacheStr = Array.isArray(JSON.parse(raw)) ? raw : '[]';   // valida: dev'essere un array
    _cacheKey = key;
    return _cacheStr;
  } catch (_) {
    return _cacheStr !== null ? _cacheStr : '[]';               // assente/illeggibile -> ultima valida o []
  }
}

router.get('/api/device-types', (_, res) => res.type('application/json').send(_catalogJson()));

module.exports = router;

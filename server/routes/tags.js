'use strict';
// ============================================================
//  Router dei tag — GET il catalogo (chi e' entrato) · PUT lo sostituisce (admin, come l'organizzazione).
//  Il server ri-normalizza e risponde con cio' che ha SCRITTO. `If-Match` = «solo se nel frattempo non ha scritto nessuno».
// ============================================================
const express = require('express');
const auth = require('../../auth');
const store = require('../tags-store');

const router = express.Router();

function _etag(res) { const t = store.tagsEtag(); if (t) res.set('ETag', t); }

router.get('/api/tags', (_, res) => {
  const tags = store.readTags();
  _etag(res);
  res.json({ tags });
});

router.put('/api/tags', auth.requireCap('organization.edit'), (req, res) => {
  const list = req.body && req.body.tags;
  if (!Array.isArray(list)) return res.status(400).json({ error: 'body must be { tags: [] }', code: 'bad-body' });
  const expected = req.get('If-Match'), current = store.tagsEtag();
  if (expected && current && expected !== current) {
    res.set('ETag', current);
    return res.status(409).json({ error: 'Tags changed by another session', code: 'stale-tags' });
  }
  let tags;
  try { tags = store.writeTags(list); } catch (e) { return res.status(500).json({ error: String((e && e.message) || e), code: 'write-failed' }); }
  _etag(res);
  res.json({ tags });
});

module.exports = router;

'use strict';
// ============================================================
//  server/routes/phone.js — la pagina per telefono: SOLA LETTURA
// ============================================================
// Montata DOPO l'accesso: la legge chi può aprire un progetto (come GET /api/projects), ma riceve solo ciò che la pagina
// mostra (lib/phone-view.js, per elenco): nessuna credenziale, nemmeno per l'amministratore. Qui non si scrive niente.
const path = require('path');
const express = require('express');
const { listProjects, loadProject } = require('../projects-store');
const { buildPhoneView } = require('../../lib/phone-view');

const ROOT = path.join(__dirname, '..', '..');
const router = express.Router();

router.get('/m', (_, res) => res.sendFile(path.join(ROOT, 'phone.html')));
router.get('/phone.js', (_, res) => res.sendFile(path.join(ROOT, 'phone.js')));

router.get('/api/phone/projects', (_, res) => {
  res.json(listProjects().map((p) => ({ id: p.id, name: p.name, updated_at: p.updated_at })));
});

router.get('/api/phone/projects/:id', (req, res) => {
  const id = Number(req.params.id);
  const p = Number.isInteger(id) && id > 0 ? loadProject(id) : null;
  if (!p) return res.status(404).json({ error: 'Project not found' });
  res.json({ id: p.id, name: p.name, updated_at: p.updated_at, ...buildPhoneView(p.state) });
});

module.exports = router;

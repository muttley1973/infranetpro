'use strict';
// ============================================================
//  server/routes/qr.js — i QR: l'indirizzo, la prova, il collegamento `/q/<codice>`, l'etichetta del rack
// ============================================================
// Montata DOPO l'accesso: chi inquadra un QR senza essere entrato finisce alla pagina di accesso e poi torna qui (lib/next-path.js).
// `/q/<codice>` non dice niente di suo: rimanda alla pagina per telefono, che chiede i dati già ridotti (lib/phone-view.js).
//
//    • GET  /q/:code                    → la pagina per telefono su quel codice
//    • GET  /api/phone/q/:code          → a che cosa porta (progetto, rack, porta o alimentazione; per un cavo, se i due capi sono ancora collegati)
//    • GET  /api/qr/address             → l'indirizzo per i QR (chiunque sia entrato: la finestra delle etichette deve saperlo)
//    • PUT  /api/settings/qr            → lo si scrive (amministratore)
//    • GET  /api/settings/qr/test.svg   → il QR di prova, sull'indirizzo salvato (amministratore)
//    • POST /api/qr/rack-labels         → il PDF con le etichette dei rack (permesso «Esporta PDF»: qui nasce il codice)
const express = require('express');
const auth = require('../../auth');
const store = require('../qr-store');
const settings = require('../settings-store');
const { loadProject } = require('../projects-store');
const { hopsOf, powerAnswer } = require('../../lib/phone-view');
const draw = require('../qr-draw');
const { addRackLabelPages } = require('../label-sheet');
const { _loadPdfDeps } = require('../pdf-report');

const router = express.Router();
const TEST_CODE = 'test';   // in minuscolo: non può essere un codice vero (server/qr-store.js, ALPHABET)

router.get('/q/:code', (req, res) => {
  res.redirect(302, '/m?q=' + encodeURIComponent(String(req.params.code).slice(0, 32)));
});

router.get('/api/phone/q/:code', (req, res) => {
  const code = String(req.params.code);
  if (code === TEST_CODE) return res.json({ kind: 'test' });
  const hit = store.resolve(code.toUpperCase());
  const p = hit ? loadProject(hit.projectId) : null;
  if (!p) return res.status(404).json({ error: 'unknown code' });
  const state = p.state || {};
  if (hit.kind === 'rack') {
    const exists = Array.isArray(state.racks) && state.racks.some((r) => r.id === hit.rackId);
    return res.json({ kind: 'rack', projectId: p.id, rackId: hit.rackId, gone: !exists });
  }
  if (hit.kind === 'power') return res.json(Object.assign({ kind: 'power', projectId: p.id }, powerAnswer(state, hit.ends)));
  // Un cavo: l'etichetta è ancora giusta se i due capi stampati sono ancora uniti da un tratto, in un verso o nell'altro. Non si guarda
  // l'id del cavo: cancellato e ridisegnato uguale, l'adesivo dice il vero.
  const same = hopsOf(Array.isArray(state.links) ? state.links : [])
    .some((h) => (h.src === hit.a && h.dst === hit.b) || (h.src === hit.b && h.dst === hit.a));
  res.json({ kind: 'cable', projectId: p.id, a: hit.a, b: hit.b, same });
});

// `localOnly` = il server ascolta solo su questo computer (stessa lettura di HOST di server.js): nessun telefono può arrivarci. In un
// container HOST è 0.0.0.0 e a chiudere è la porta pubblicata, che da qui non si vede.
const LOOPBACK_HOST = /^(127\.|localhost$|::1$)/;
router.get('/api/qr/address', (req, res) => {
  res.json({ address: settings.getQrAddress(), localOnly: LOOPBACK_HOST.test(process.env.HOST || '127.0.0.1') });
});

router.put('/api/settings/qr', auth.requireAdmin, express.json({ limit: '2kb' }), (req, res) => {
  const who = (req.session && req.session.user && (req.session.user.username || req.session.user.id)) || '?';
  const out = settings.setQrAddress(req.body && req.body.address, who);
  if (out.error) return res.status(400).json({ ok: false, error: out.error });
  res.json({ ok: true, address: out.address, warnings: out.warnings });
});

router.get('/api/settings/qr/test.svg', auth.requireAdmin, (req, res) => {
  const address = settings.getQrAddress();
  if (!address) return res.status(404).end();
  res.type('image/svg+xml').set('Cache-Control', 'no-store').send(draw.svg(`${address}/q/${TEST_CODE}`));
});

router.post('/api/qr/rack-labels', auth.requireCap('export.pdf'), express.json({ limit: '50kb' }), (req, res) => {
  const body = req.body || {};
  const address = settings.getQrAddress();
  if (!address) return res.status(409).json({ error: 'no-address' });
  const p = Number.isInteger(body.projectId) && body.projectId > 0 ? loadProject(body.projectId) : null;
  if (!p) return res.status(404).json({ error: 'project' });
  const wanted = new Set(Array.isArray(body.racks) ? body.racks.map(String) : []);
  const racks = ((p.state && p.state.racks) || []).filter((r) => r && r.id && wanted.has(String(r.id)));
  if (!wanted.size) return res.status(400).json({ error: 'no-racks' });
  // Un rack appena aggiunto e non salvato qui non c'è: meglio dirlo che stampare un'etichetta in meno.
  if (racks.length !== wanted.size) return res.status(409).json({ error: 'unsaved' });
  let PDFDocument;
  try { ({ PDFDocument } = _loadPdfDeps()); } catch (e) { return res.status(500).json({ error: e.message }); }
  const labels = racks.map((r) => ({ name: String(r.name || r.id), url: `${address}/q/${store.rackCode(p.id, r.id)}` }));
  const doc = new PDFDocument({ autoFirstPage: false, info: { Title: 'InfraNet Pro — QR rack' } });
  res.type('application/pdf').set('Content-Disposition', 'attachment; filename="qr-rack.pdf"');
  doc.pipe(res);
  addRackLabelPages(doc, labels, { hint: body.lang === 'en' ? 'Scan to see the ports' : 'Inquadra per vedere le porte' });
  doc.end();
});

module.exports = router;

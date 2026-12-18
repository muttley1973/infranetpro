'use strict';
// ============================================================
//  Router STORICO progetto (timeline leggera — Fase 3)
// ============================================================
// Storico FUORI dal <id>.json, dietro l'interfaccia historyStore (SQLite-ready).
// Tutte le route sono admin-only, come il PUT progetto (server/routes/projects.js):
// lo storico è dato sensibile e l'autosave/Verifica che lo alimenta gira da admin.
//
// Fase 3: solo la timeline (una riga per Verifica). Le route snapshot (Fase 4)
// si aggiungeranno qui sulla stessa interfaccia.
const express = require('express');
const auth = require('../../auth');
const { timestamp } = require('../../utils');
const { HISTORY_DIR, loadProject } = require('../projects-store');
const { createFsHistoryStore } = require('../history-store-fs');
const { sanitizePresence } = require('../../lib/presence-store');
const { foldObservations } = require('../../lib/discovery-history');
const { foldAudit, sanitizeRunEntries, buildAuditEntry } = require('../../lib/audit-log');
const { healthSanitizePut, healthFold } = require('../../lib/health-store');
const { neighborSanitizePut, neighborFold } = require('../../lib/neighbor-store');
const { _sanitizeBackupRefs, _sanitizeNodeAddrs, _repairUnsafeIds, _redactSnmpSecrets } = require('./projects');
const { keepSecrets } = require('../secret-keep');   // stesse ripuliture del PUT progetto

const router = express.Router();
const store  = createFsHistoryStore({ baseDir: HISTORY_DIR });

// Motivi ammessi per uno snapshot (whitelist = niente stringhe arbitrarie in meta).
// `dcim-import` lo scrive solo il server (server/routes/integrations.js), alla creazione di un progetto importato.
const SNAP_REASONS = new Set(['manual', 'on-demand', 'save', 'pre-restore', 'pre-import', 'pre-adopt', 'pre-delete', 'daily', 'dcim-import']);
const _reason = (r) => SNAP_REASONS.has(r) ? r : 'manual';
const _label  = (l) => String(l || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 80);

// Chiavi di conteggio AMMESSE nella riga di timeline: i bucket del Drift Report
// (lib/drift-report.js) + gli endpoint non documentati. Whitelist = anti-bloat e
// anti-injection (il client non può gonfiare la riga con campi arbitrari).
// ⚠️ Questa lista e' un elenco a mano che deve combaciare con i counts di
// lib/drift-report.js, e non combaciava: 'shutCable' usciva dal report e la
// timeline lo buttava via in silenzio dal 2.8.x. Una riga di storia con un
// bucket in meno non e' incompleta in modo visibile — e' incompleta e basta.
// La prova in test/verify-trend.test.js la deriva dal report vero, cosi' un
// bucket nuovo che non arriva qui fa rosso invece di sparire.
const COUNT_KEYS = [
  'consistent', 'portUnverified', 'stateDrift', 'macOrphan', 'undocumented', 'undocumentedEndpoint',
  'ghostCable', 'shutCable', 'ipChanged', 'unverified', 'identityDrift', 'identityFirmware', 'ifHealth', 'sensorHealth', 'sensorWarn', 'neighborLost', 'outletMoved',
];

function _projectExists(id) { return !!loadProject(id); }
function _user(req) {
  const u = req.session && req.session.user;
  return (u && (u.username || u.name)) || 'sistema';
}
// Solo numeri finiti, solo chiavi whitelisted (niente stringhe/oggetti = niente bloat né payload ostili).
function _sanitizeCounts(c) {
  const out = {};
  if (c && typeof c === 'object') for (const k of COUNT_KEYS) {
    const v = Number(c[k]);
    if (Number.isFinite(v)) out[k] = v;
  }
  return out;
}
function _sanitizeTotals(t) {
  const out = {};
  if (t && typeof t === 'object') for (const k of ['nodes', 'cables']) {
    const v = Number(t[k]);
    if (Number.isFinite(v)) out[k] = v;
  }
  return out;
}

// Append una riga di timeline (una Verifica, auto o manuale).
router.post('/api/projects/:id/history/timeline', auth.requireCap('history.write'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  const b = req.body || {};
  const entry = {
    at:     timestamp(),                                 // server-stamped: ora autorevole
    by:     _user(req),                                  // server-stamped: utente di sessione
    verify: (b.verify === 'auto') ? 'auto' : 'manual',   // origine della Verifica
    counts: _sanitizeCounts(b.counts),                   // divergenze (solo numeri whitelisted)
    totals: _sanitizeTotals(b.totals),                   // dimensione rete (nodi/cavi)
  };
  store.appendTimeline(id, entry);
  res.json({ ok: true, at: entry.at });
});

// ── PRESENZA corrente (chi c'è / chi non c'è) ────────────────────────
// La Verifica la manda qui appena l'ha misurata, senza aspettare un Salva: NON è
// una modifica al documento, è una misura, e il monitoraggio automatico ne produce
// una ogni ora. Prima finiva solo in memoria e moriva al reload — un apparato
// spento tornava verde perché il file su disco raccontava l'ultimo salvataggio.
// Il merge alla riapertura sta in lib/presence-store.js (vince la misura più fresca).
router.put('/api/projects/:id/history/presence', auth.requireCap('history.write'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  const clean = sanitizePresence(req.body);
  const rec = store.savePresence(id, clean);
  res.json({ ok: true, at: rec.at, nodes: Object.keys(clean.nodes).length });
});

// ── GIORNALE delle modifiche: le voci dei GIRI, subito ───────────────
// Il Sync del monitoraggio automatico scrive la sua riga («18/18 apparati SNMP letti…») e
// la manda qui senza aspettare un Salva: con l'autosave spento (il default) quella riga
// viveva solo in memoria e moriva al ricaricamento, e la scheda Modifiche si fermava
// all'ultimo salvataggio mentre la timeline delle Verifiche andava avanti.
// ⚠️ Accetta SOLO le azioni che registrano un giro (`RUN_ACTIONS`): le voci che
// descrivono una modifica al documento restano legate al Salva — una riga «IP rinnovato» su
// disco con l'IP nuovo mai salvato racconterebbe una cosa che il documento non dice.
// Si FONDE con quanto c'è su disco (unione senza duplicati): la stessa voce che più tardi
// arriva col PUT del progetto non raddoppia.
router.put('/api/projects/:id/history/audit', auth.requireCap('history.write'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  const accepted = sanitizeRunEntries(req.body && req.body.entries);
  if (!accepted.length) return res.json({ ok: true, accepted: 0 });
  const folded = foldAudit(store.readAudit(id), accepted);
  const rec = store.saveAudit(id, folded);
  res.json({ ok: true, at: rec.at, accepted: accepted.length, entries: folded.entries.length });
});

// ── OSSERVAZIONI di scoperta ─────────────────────────────────────────
// Stessa storia della presenza: la scansione le manda appena finita, senza
// aspettare un Salva. Prima vivevano solo in memoria fino al salvataggio, e con
// l'autosave OFF di default una scoperta non salvata spariva al reload — proprio
// il dato su cui `lib/temporal-confidence.js` costruisce il «visto N volte».
// ⚠️ Si FONDE con quanto già su disco (vince la storia più larga, il conteggio si
// prende col massimo): un client con una lista parziale non deve poter azzerare
// l'accumulo di mesi.
router.put('/api/projects/:id/history/observations', auth.requireCap('history.write'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  const folded = foldObservations(store.readObservations(id), req.body);
  const rec = store.saveObservations(id, folded);
  res.json({ ok: true, at: rec.at, observations: folded.observations.length });
});

// ── SALUTE delle interfacce ──────────────────────────────────────────
// Come presenza e osservazioni: una MISURA, fuori dal documento e senza aspettare un Salva. Il Sync la
// manda qui appena l'ha letta. ⚠️ Il corpo NON si fida: `healthSanitizePut` tiene solo numeri interi e
// nomi puliti (tetti su apparati e righe), e `healthFold` fa scorrere «ora» in «prima» una volta sola per
// lettura (la stessa lettura rimandata, o una piu' vecchia, non cambia niente: altrimenti la differenza
// fra le due sparirebbe al secondo invio). Si FONDE con quanto c'e' su disco, mai lo sostituisce.
router.put('/api/projects/:id/history/health', auth.requireCap('history.write'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  const put = healthSanitizePut(req.body);
  const accepted = Object.keys(put.nodes).length;
  if (!accepted) return res.json({ ok: true, accepted: 0 });
  const folded = healthFold(store.readHealth(id), put);
  const rec = store.saveHealth(id, folded);
  res.json({ ok: true, at: rec.at, accepted, nodes: Object.keys(folded.nodes).length });
});

// Il file com'e' (righe in tuple): chi lo legge lo apre con `healthDecodeFile`. Letto a richiesta e non
// con la GET del progetto: non entra nello stato del client, quindi non pesa su salvataggi, snapshot e Annulla.
router.get('/api/projects/:id/history/health', auth.requireCap('history.view'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  res.json({ health: store.readHealth(id) || { v: 1, nodes: {} } });
});

// ── VICINI LLDP/CDP ───────────────────────────────────────────────────
// Come la salute: una MISURA, fuori dal documento. Ogni voce della PUT dice «questo apparato, a questo istante, con una lettura
// SANA, ha riferito questi vicini»: i mancati crescono solo cosi', e solo per gli apparati nominati (una lettura che non e'
// riuscita non arriva qui e non e' un silenzio). ⚠️ Il corpo NON si fida: `neighborSanitizePut` tiene solo identita' pulite
// (tetti su apparati e righe) e `neighborFold` non conta due volte la stessa lettura. Si FONDE con il disco, mai lo sostituisce.
router.put('/api/projects/:id/history/neighbors', auth.requireCap('history.write'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  const put = neighborSanitizePut(req.body);
  const accepted = Object.keys(put.nodes).length;
  if (!accepted) return res.json({ ok: true, accepted: 0 });
  const folded = neighborFold(store.readNeighbors(id), put);
  const rec = store.saveNeighbors(id, folded);
  res.json({ ok: true, at: rec.at, accepted, nodes: Object.keys(folded.nodes).length });
});

// Il file com'e' (tuple): chi lo legge lo apre con `neighborDecodeFile`. A richiesta e non con la GET del progetto, cosi' non
// entra nello stato del client e non pesa su salvataggi, snapshot e Annulla.
router.get('/api/projects/:id/history/neighbors', auth.requireCap('history.view'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  res.json({ neighbors: store.readNeighbors(id) || { v: 1, nodes: {} } });
});

// Lista la timeline (?limit=&from=&to=). Ordine cronologico.
router.get('/api/projects/:id/history/timeline', auth.requireCap('history.view'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  const limit = Math.min(5000, Math.max(0, parseInt(req.query.limit, 10) || 0));
  const entries = store.listTimeline(id, { from: req.query.from, to: req.query.to, limit });
  res.json({ entries });
});

// ── SNAPSHOT completi ripristinabili (Fase 4) ────────────────────────
// Crea uno snapshot INTERO (gzip lato store). Il client invia lo `state` corrente
// (bgImage/auditLog esclusi, come pushHistory) → cattura anche le modifiche non
// salvate. Come il PUT del progetto, qui si ripulisce SOLO il puntatore al backup
// (_sanitizeBackupRefs): le credenziali SNMP restano dentro lo snapshot, che è un
// file del server servito solo a un admin. Qui c'era scritto «redazione credenziali»,
// e non è mai stato vero: chi lo leggeva si fidava di una barriera che non c'è.
router.post('/api/projects/:id/history/snapshots', auth.requireCap('history.write'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  const b = req.body || {};
  const state = (b.state && typeof b.state === 'object') ? b.state : null;
  if (!state) return res.status(400).json({ error: 'state richiesto' });
  // Un tecnico con il permesso di scrivere nella Storia manda lo stato che VEDE, senza credenziali: la fotografia le riprende dal documento
  // (altrimenti ripristinarla da amministratore le cancellerebbe). Solo l'amministratore le legge indietro (v. la GET qui sotto).
  if (req.session?.user?.role !== 'admin') { const cur = loadProject(id); keepSecrets(cur && cur.state, state); }
  _sanitizeBackupRefs(state);
  _sanitizeNodeAddrs(state);   // uno snapshot si ripristina nel client: l'indirizzo non puo' essere markup
  _repairUnsafeIds(state);     // ...e un id non puo' essere markup: finisce in un attributo (lib/id-safety.js)
  const rec = store.putSnapshot(id, { at: timestamp(), by: _user(req), label: _label(b.label), reason: _reason(b.reason) }, state);
  res.status(201).json({ ok: true, snapshot: rec });
});

// Elenco meta degli snapshot (ordine cronologico). Niente stato = leggero.
router.get('/api/projects/:id/history/snapshots', auth.requireCap('history.view'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  res.json({ snapshots: store.listSnapshots(id, { withCounts: true }) });   // con i conteggi (nodi, cavi): le fotografie vecchie li ricevono ora, una volta
});

// Uno snapshot COMPLETO (stato decompresso), per il ripristino lato client.
router.get('/api/projects/:id/history/snapshots/:sid', auth.requireCap('history.view'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  const state = store.getSnapshot(id, req.params.sid);
  if (!state) return res.status(404).json({ error: 'Snapshot not found' });
  // La fotografia e' un documento intero, credenziali comprese: a chi non e' amministratore arriva come arriva il progetto (SEC-M1).
  if (req.session?.user?.role !== 'admin') _redactSnmpSecrets({ state });
  res.json({ state });
});

// ── AZZERARE una lista della finestra Storia (il CESTINO) ─────────────────────────────────────────────
// Le tre liste — Modifiche (il giornale), Verifiche (la timeline), Ripristino (le fotografie) — si azzerano ciascuna con la sua DELETE. Solo
// amministratori, come tutto lo storico. Eliminano e basta: niente 'annulla'. Il confronto con una scelta sbagliata e' la CONFERMA che la UI
// chiede prima, con i numeri.
// ⚠️ Un giornale che si puo' svuotare senza lasciare traccia e' un buco: ogni azzeramento scrive UNA riga nel giornale, timbrata dal SERVER
// (utente di sessione, ora autorevole), 'Storia azzerata'. Per le Modifiche la riga resta da sola; per le altre due si aggiunge in coda.
// Il testo lo manda il client nella sua lingua (con il numero che l'utente ha visto nella conferma) e qui si ripulisce e si taglia: e' solo
// descrizione, l'autore e l'ora non si fidano del client.
function _clearTrace(req, id, what, n) {
  const raw = req.body && req.body.summary;
  const summary = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim().slice(0, 200) || ('history cleared: ' + what + ' (' + n + ')');
  const entry = buildAuditEntry({ user: _user(req), action: 'history-clear', summary });
  store.saveAudit(id, foldAudit(store.readAudit(id), [entry]));
  return entry;
}
router.delete('/api/projects/:id/history/audit', auth.requireCap('history.delete'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  const cleared = store.clearAudit(id);
  res.json({ ok: true, cleared, entry: _clearTrace(req, id, 'audit', cleared) });
});
router.delete('/api/projects/:id/history/timeline', auth.requireCap('history.delete'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  const cleared = store.clearTimeline(id);
  res.json({ ok: true, cleared, entry: _clearTrace(req, id, 'timeline', cleared) });
});
router.delete('/api/projects/:id/history/snapshots', auth.requireCap('history.delete'), (req, res) => {
  const id = +req.params.id;
  if (!_projectExists(id)) return res.status(404).json({ error: 'Project not found' });
  const cleared = store.clearSnapshots(id);
  res.json({ ok: true, cleared, entry: _clearTrace(req, id, 'snapshots', cleared) });
});

module.exports = router;

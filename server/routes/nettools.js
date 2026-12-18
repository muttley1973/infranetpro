'use strict';
// ============================================================
// Strumenti di rete a mano su UN dispositivo (menu del tasto destro e Proprieta')
//   POST /api/net/ping   → N ping uno dopo l'altro: perdita, minimo/medio/massimo, jitter
//   POST /api/net/trace  → traceroute: il percorso salto per salto
//   POST /api/net/dns    → nome all'indietro (PTR) e in avanti, confrontati con quello dichiarato
// ------------------------------------------------------------
// ⚠️ Solo amministratori, SOLO su richiesta e UN bersaglio per volta: niente giro automatico, niente lista. Il traceroute manda piu'
// pacchetti a raffica e il ping ×10 ne manda dieci: sono strumenti da mano, non da monitoraggio (che e' una scelta scartata). Il bersaglio
// passa dalla definizione unica (server/scan-target.js): un indirizzo che non e' un host non parte.
// Sono MISURE di questo momento: la risposta non scrive niente.
// ============================================================
const express = require('express');
const dns = require('dns').promises;
const os = require('os');
const auth = require('../../auth');
const { scanTarget, targetError } = require('../scan-target');
const { _pingHost, _execFileAsync } = require('../netscan');
const { pingStats, parseTraceroute, traceReached, dnsVerdict } = require('../../lib/net-tools');

const router = express.Router();

const MAX_COUNT = 20;
const DEFAULT_COUNT = 10;
const PING_TIMEOUT_MS = 1000;
const PING_GAP_MS = 200;
const TRACE_MAX_HOPS = 20;
const TRACE_TOTAL_MS = 50000;
const DNS_TIMEOUT_MS = 4000;

const _sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function _target(raw, res) {
  const t = scanTarget(raw);
  if (!t.ok) { res.json({ ok: false, error: targetError(t, String(raw || '')), code: 'bad-target' }); return null; }
  return t.ip;
}

router.post('/api/net/ping', auth.requireCap('network.tools'), async (req, res) => {
  try {
    const ip = _target(req.body && req.body.ip, res); if (!ip) return;
    const count = Math.max(1, Math.min(parseInt(req.body && req.body.count, 10) || DEFAULT_COUNT, MAX_COUNT));
    const samples = [];   // { ok, ms }: ok = e' tornato; ms = il tempo, null se l'OS non lo ha detto (non si inventa)
    for (let i = 0; i < count; i++) {
      if (i > 0) await _sleep(PING_GAP_MS);
      const r = await _pingHost(ip, PING_TIMEOUT_MS).catch(() => null);
      samples.push({ ok: !!(r && r.alive), ms: r && r.alive && r.rttMs != null ? r.rttMs : null, less: !!(r && r.alive && r.rttLess) });
    }
    // Le statistiche di tempo si fanno sui soli pacchetti col tempo; perdita e conteggi su TUTTI quelli tornati.
    const stats = pingStats(samples.map((s) => (s.ok && s.ms != null ? s.ms : null)));
    const arrived = samples.filter((s) => s.ok).length;
    stats.sent = samples.length;
    stats.received = arrived;
    stats.lossPct = Math.round(((samples.length - arrived) / samples.length) * 100);
    res.json({ ok: true, ip, stats, samples });
  } catch (err) {
    res.json({ ok: false, error: err && err.message ? err.message : String(err) });
  }
});

router.post('/api/net/trace', auth.requireCap('network.tools'), async (req, res) => {
  try {
    const ip = _target(req.body && req.body.ip, res); if (!ip) return;
    const win = os.platform() === 'win32';
    const cmd = win ? 'tracert' : 'traceroute';
    const args = win
      ? ['-d', '-h', String(TRACE_MAX_HOPS), '-w', '1000', ip]
      : ['-n', '-m', String(TRACE_MAX_HOPS), '-q', '1', '-w', '1', ip];
    const r = await _execFileAsync(cmd, args, TRACE_TOTAL_MS);
    const enoent = r.error && (r.error.code === 'ENOENT' || /not found|non .* riconosciut/i.test(String(r.error.message || '')));
    if (enoent) return res.json({ ok: false, code: 'tool-missing', tool: cmd });
    const { hops } = parseTraceroute(r.stdout);
    if (!hops.length) return res.json({ ok: false, code: 'no-output', tool: cmd, error: String(r.stderr || '').slice(0, 200) });
    res.json({ ok: true, ip, hops, reached: traceReached(hops, ip), truncated: !!(r.error && r.error.killed) });
  } catch (err) {
    res.json({ ok: false, error: err && err.message ? err.message : String(err) });
  }
});

const _withTimeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), ms))]);

router.post('/api/net/dns', auth.requireCap('network.tools'), async (req, res) => {
  try {
    const ip = _target(req.body && req.body.ip, res); if (!ip) return;
    const hostname = String((req.body && req.body.hostname) || '').trim();
    if (hostname && !/^[A-Za-z0-9._-]{1,253}$/.test(hostname)) return res.json({ ok: false, code: 'bad-hostname', error: 'Hostname non valido' });
    let ptr = [], ptrErr = '';
    try { ptr = (await _withTimeout(dns.reverse(ip), DNS_TIMEOUT_MS)).map((n) => String(n).replace(/\.$/, '')); }
    catch (e) { ptrErr = e && e.code ? String(e.code) : String(e && e.message || e); }
    let fwd = [], fwdErr = '';
    if (hostname) {
      try { fwd = (await _withTimeout(dns.lookup(hostname, { all: true }), DNS_TIMEOUT_MS)).map((a) => a.address); }
      catch (e) { fwdErr = e && e.code ? String(e.code) : String(e && e.message || e); }
    }
    const verdict = dnsVerdict({ ip, hostname, ptr, fwd });
    // «nessun nome» e' una risposta DEL DNS (ENOTFOUND / ENODATA); un errore di rete o un timeout NON lo e': il server non ha potuto chiedere.
    const unreachable = (c) => c === 'ECONNREFUSED' || c === 'ETIMEOUT' || c === 'ESERVFAIL' || c === 'timeout' || c === 'EAI_AGAIN';
    res.json({ ok: true, ip, hostname, ptr, fwd, ...verdict, dnsDown: unreachable(ptrErr) || unreachable(fwdErr) });
  } catch (err) {
    res.json({ ok: false, error: err && err.message ? err.message : String(err) });
  }
});

module.exports = router;

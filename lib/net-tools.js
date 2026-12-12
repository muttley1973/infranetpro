// ============================================================
// STRUMENTI DI RETE A MANO — le parti pure (UMD-lite, Node)
// ------------------------------------------------------------
// Dietro le voci «Ping ×10», «Traceroute», «Nome (DNS)» del dispositivo: qui solo i conti e la lettura dell'output dei programmi di
// sistema, senza rete e senza processi, cosi' si provano a tavolino (test/net-tools.test.js). La rete la tocca server/routes/nettools.js.
//
// ⚠️ Sono MISURE di questo momento: non entrano nel progetto. E niente invenzioni: un tempo che l'OS non ha detto e' `null`, mai 0.
// ============================================================
(function (root, factory) {
  const api = factory(root);
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : this, function (root) {
  'use strict';

  const _cidr = (typeof require === 'function') ? require('./cidr.js') : (root || {});

  const _round = (v, d = 2) => { const k = Math.pow(10, d); return Math.round(v * k) / k; };

  /**
   * I numeri di una serie di ping. `samples` = un tempo in ms per ogni pacchetto che e' tornato, `null` per ogni pacchetto perso.
   * Il jitter e' la variazione media fra due risposte CONSECUTIVE (quanto ballano i tempi), non la deviazione dalla media: dice meglio
   * quanto un collegamento e' instabile per voce, video e sessioni interattive.
   * @returns {{sent:number, received:number, lossPct:number, min:number|null, avg:number|null, max:number|null, jitter:number|null}}
   */
  function pingStats(samples) {
    const list = Array.isArray(samples) ? samples : [];
    const sent = list.length;
    const got = list.filter((v) => typeof v === 'number' && Number.isFinite(v));
    const received = got.length;
    const out = { sent, received, lossPct: sent ? Math.round(((sent - received) / sent) * 100) : 0, min: null, avg: null, max: null, jitter: null };
    if (!received) return out;
    out.min = _round(Math.min.apply(null, got));
    out.max = _round(Math.max.apply(null, got));
    out.avg = _round(got.reduce((a, b) => a + b, 0) / received);
    // consecutivi nell'ordine di invio: un pacchetto perso in mezzo NON si scavalca (i due vicini non sono «consecutivi»)
    let diffs = 0, n = 0;
    for (let i = 1; i < list.length; i++) {
      if (typeof list[i] === 'number' && typeof list[i - 1] === 'number') { diffs += Math.abs(list[i] - list[i - 1]); n++; }
    }
    out.jitter = n ? _round(diffs / n) : null;
    return out;
  }

  const _IPV4 = /\b(\d{1,3}(?:\.\d{1,3}){3})\b/;
  const _IPV6 = /(?:^|\s)((?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4})(?=\s|$)/i;
  const _MS = /(<)?\s*(\d+(?:[.,]\d+)?)\s*ms/gi;

  /**
   * Un salto per riga dall'output di `tracert` (Windows) o `traceroute` (Linux/macOS), in qualunque lingua: si legge la forma
   * «numero … indirizzo … tempi», non le parole. Un salto che non risponde ha `ip:null` e `ms:null`.
   * @returns {{hops: Array<{n:number, ip:string|null, ms:number|null, less:boolean, lost:number}>}}
   */
  function parseTraceroute(stdout) {
    const hops = [];
    for (const raw of String(stdout == null ? '' : stdout).split(/\r?\n/)) {
      const m = /^\s*(\d{1,3})\s+(.*\S)\s*$/.exec(raw);
      if (!m) continue;
      const n = parseInt(m[1], 10);
      const rest = m[2];
      // l'intestazione di Windows e' «Tracing route to … over a maximum of 30 hops»: non comincia con un numero, quindi non arriva qui.
      const times = [];
      let less = false;
      let t;
      _MS.lastIndex = 0;
      while ((t = _MS.exec(rest))) { times.push(parseFloat(t[2].replace(',', '.'))); if (t[1]) less = true; }
      const stars = (rest.match(/\*/g) || []).length;
      const ip4 = _IPV4.exec(rest);
      const ip6 = ip4 ? null : _IPV6.exec(rest);
      const ip = ip4 ? ip4[1] : (ip6 ? ip6[1] : null);
      if (!ip && !times.length && !stars) continue;   // una riga con un numero che non e' un salto
      hops.push({
        n, ip,
        ms: times.length ? _round(times.reduce((a, b) => a + b, 0) / times.length) : null,
        less: less && times.length > 0 && times.every((v) => v <= 1),
        lost: stars,
      });
    }
    return { hops };
  }

  /** Il traceroute e' arrivato? Si': l'ultimo salto ha l'indirizzo cercato (confronto per CHIAVE, non per stringa). */
  function traceReached(hops, ip) {
    if (!Array.isArray(hops) || !hops.length || typeof _cidr.addrKey !== 'function') return false;
    const last = hops[hops.length - 1];
    return !!(last && last.ip && _cidr.addrKey(last.ip) === _cidr.addrKey(ip));
  }

  const _short = (name) => String(name || '').trim().replace(/\.$/, '').toLowerCase().split('.')[0];

  /**
   * Il DNS contro quello che hai dichiarato. `ptr` = nomi che l'indirizzo ha all'indietro; `fwd` = indirizzi che il nome ha in avanti.
   * Il confronto fra nomi e' sul NOME BREVE (sw1 = sw1.lab.local): il dominio e' di chi amministra il DNS, non una differenza.
   * @returns {{ptrCode:string, fwdCode:string}} ptrCode: ptr-none | ptr-match | ptr-differs | no-hostname ; fwdCode: fwd-none | fwd-match | fwd-differs | no-hostname
   */
  function dnsVerdict({ ip, hostname, ptr, fwd }) {
    const names = Array.isArray(ptr) ? ptr : [];
    const addrs = Array.isArray(fwd) ? fwd : [];
    const host = String(hostname || '').trim();
    let ptrCode, fwdCode;
    if (!host) { ptrCode = names.length ? 'no-hostname' : 'ptr-none'; fwdCode = 'no-hostname'; }
    else {
      ptrCode = !names.length ? 'ptr-none' : (names.some((n) => _short(n) === _short(host)) ? 'ptr-match' : 'ptr-differs');
      const key = typeof _cidr.addrKey === 'function' ? _cidr.addrKey(ip) : String(ip);
      fwdCode = !addrs.length ? 'fwd-none'
        : (addrs.some((a) => (typeof _cidr.addrKey === 'function' ? _cidr.addrKey(a) : String(a)) === key) ? 'fwd-match' : 'fwd-differs');
    }
    return { ptrCode, fwdCode };
  }

  return { pingStats, parseTraceroute, traceReached, dnsVerdict };
});

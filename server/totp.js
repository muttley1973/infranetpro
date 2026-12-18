'use strict';
// ============================================================
//  server/totp.js — il codice a tempo (TOTP, RFC 6238) per il secondo fattore. Nessuna dipendenza: HMAC-SHA1 di Node.
//
//  Quello che qui c'è e quello che non c'è:
//    • base32 (RFC 4648) per il segreto, come lo vogliono le app (Google/Microsoft Authenticator, Aegis, 1Password…);
//    • codici a 6 cifre, passo 30 s, SHA-1: è ciò che le app danno per scontato;
//    • la verifica accetta il passo attuale e uno prima e uno dopo (orologi che non vanno a puntino), e RIFIUTA un passo già usato:
//      un codice sbirciato non si riusa (`lastStep` lo tiene chi chiama);
//    • i codici di RECUPERO: 10 monouso, 12 caratteri, mostrati una volta sola; si conservano solo come impronta SHA-256.
//  Il confronto dei codici è a tempo costante. Nessun segreto esce mai da qui in un messaggio d'errore.
// ============================================================
const crypto = require('crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_S = 30;
const DIGITS = 6;

function base32Encode(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

/** Base32 → Buffer; spazi, trattini e «=» si ignorano, le minuscole valgono. Un carattere fuori alfabeto: null. */
function base32Decode(text) {
  const s = String(text == null ? '' : text).toUpperCase().replace(/[\s\-=]/g, '');
  if (!s) return null;
  let bits = 0, value = 0;
  const out = [];
  for (const ch of s) {
    const i = B32.indexOf(ch);
    if (i < 0) return null;
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

/** Un segreto nuovo: 20 byte casuali (160 bit, quanto chiede la RFC), in base32. */
function generateSecret() { return base32Encode(crypto.randomBytes(20)); }

function hotp(key, counter, digits) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(buf).digest();
  const off = h[h.length - 1] & 15;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % (10 ** (digits || DIGITS))).padStart(digits || DIGITS, '0');
}

const stepOf = (nowMs) => Math.floor(nowMs / 1000 / STEP_S);

/** Il codice di un istante (per i test e per «ecco cosa dovresti vedere»). */
function totpAt(secretB32, nowMs, digits) {
  const key = base32Decode(secretB32);
  if (!key) throw new Error('segreto non valido');
  return hotp(key, stepOf(nowMs), digits);
}

function _eq(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/**
 * Il codice è giusto? Accetta il passo di `nowMs` ±`window` (di solito 1); rifiuta i passi ≤ `lastStep` (già usati).
 * @returns {{ok:boolean, step?:number}} `step` = il passo che ha combaciato, da salvare come nuovo `lastStep`.
 */
function verifyTotp(secretB32, code, nowMs, opts) {
  const o = opts || {};
  const key = base32Decode(secretB32);
  const c = String(code == null ? '' : code).replace(/\s+/g, '');
  if (!key || !/^\d{6}$/.test(c)) return { ok: false };
  const window = Number.isInteger(o.window) ? o.window : 1;
  const last = Number.isInteger(o.lastStep) ? o.lastStep : -1;
  const now = stepOf(nowMs);
  let found = null;
  // si prova TUTTA la finestra (niente uscita anticipata: il tempo non dice quale passo ha combaciato)
  for (let d = -window; d <= window; d++) {
    const step = now + d;
    if (step < 0) continue;
    if (_eq(hotp(key, step), c) && found === null && step > last) found = step;
  }
  return found === null ? { ok: false } : { ok: true, step: found };
}

/** L'indirizzo che le app leggono (col QR o a mano): otpauth://totp/Emittente:account?secret=…&issuer=… */
function otpauthUri({ issuer, account, secret }) {
  const iss = String(issuer || 'InfraNet Pro');
  return 'otpauth://totp/' + encodeURIComponent(iss) + ':' + encodeURIComponent(String(account || '')) +
    '?secret=' + encodeURIComponent(secret) + '&issuer=' + encodeURIComponent(iss) + '&algorithm=SHA1&digits=' + DIGITS + '&period=' + STEP_S;
}

/** Il segreto a gruppi di 4, come si legge e si ricopia meglio. */
const groupSecret = (s) => String(s).replace(/(.{4})/g, '$1 ').trim();

// ── Codici di recupero ───────────────────────────────────────────────────────
const RECOVERY_COUNT = 10;

/** Dieci codici «XXXX-XXXX-XXXX» (60 bit l'uno). */
function generateRecoveryCodes(n) {
  const out = [];
  for (let i = 0; i < (n || RECOVERY_COUNT); i++) {
    const raw = base32Encode(crypto.randomBytes(8)).slice(0, 12);
    out.push(raw.slice(0, 4) + '-' + raw.slice(4, 8) + '-' + raw.slice(8, 12));
  }
  return out;
}

const normalizeRecovery = (s) => String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, '');
const hashRecovery = (s) => crypto.createHash('sha256').update('infranet-recovery:' + normalizeRecovery(s)).digest('hex');
const looksLikeRecovery = (s) => /^[A-Z2-7]{12}$/.test(normalizeRecovery(s));

/** Cerca il codice fra le impronte salvate. Ritorna l'indice, o -1. */
function findRecovery(hashes, code) {
  if (!looksLikeRecovery(code) || !Array.isArray(hashes)) return -1;
  const h = hashRecovery(code);
  let idx = -1;
  hashes.forEach((x, i) => { if (typeof x === 'string' && _eq(x, h) && idx < 0) idx = i; });
  return idx;
}

module.exports = {
  STEP_S, DIGITS, RECOVERY_COUNT,
  base32Encode, base32Decode, generateSecret, hotp, totpAt, verifyTotp, otpauthUri, groupSecret,
  generateRecoveryCodes, normalizeRecovery, hashRecovery, looksLikeRecovery, findRecovery,
};

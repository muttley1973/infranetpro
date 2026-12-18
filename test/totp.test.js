'use strict';
// Il codice a tempo (RFC 6238) e i codici di recupero. I vettori sono quelli della RFC: se non tornano, nessuna app di autenticazione
// leggerebbe il nostro segreto.
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../server/totp.js');

const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';   // «12345678901234567890» in base32
// RFC 6238 Appendix B (SHA-1), ridotti a 6 cifre (le ultime 6 del codice a 8)
const VETTORI = [[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']];

test('i vettori della RFC 6238 tornano', () => {
  for (const [t, code] of VETTORI) assert.equal(T.totpAt(RFC_SECRET, t * 1000), code, 't=' + t);
});

test('base32: andata e ritorno, minuscole, spazi e trattini ignorati, caratteri strani rifiutati', () => {
  const buf = Buffer.from('12345678901234567890');
  assert.equal(T.base32Encode(buf), RFC_SECRET);
  assert.deepEqual(T.base32Decode(RFC_SECRET), buf);
  assert.deepEqual(T.base32Decode('gezd gnbv-gy3t qojq gezd gnbv gy3t qojq'), buf);
  assert.equal(T.base32Decode('GEZD1'), null, '1 non è nell\'alfabeto');
  assert.equal(T.base32Decode(''), null);
  for (let n = 1; n < 30; n++) { const b = Buffer.from(Array.from({ length: n }, (_, i) => (i * 37 + n) & 255)); assert.deepEqual(T.base32Decode(T.base32Encode(b)), b, 'lunghezza ' + n); }
});

test('un segreto nuovo: 160 bit, base32, mai lo stesso', () => {
  const a = T.generateSecret(), b = T.generateSecret();
  assert.match(a, /^[A-Z2-7]{32}$/);
  assert.notEqual(a, b);
  assert.equal(T.base32Decode(a).length, 20);
});

test('verifica: il passo attuale e quello prima e dopo; non due prima', () => {
  const now = 1111111109 * 1000;                          // passo 37037036
  const step = Math.floor(now / 30000);
  assert.deepEqual(T.verifyTotp(RFC_SECRET, '081804', now), { ok: true, step });
  assert.deepEqual(T.verifyTotp(RFC_SECRET, T.totpAt(RFC_SECRET, now - 30000), now), { ok: true, step: step - 1 }, 'orologio indietro di un passo');
  assert.deepEqual(T.verifyTotp(RFC_SECRET, T.totpAt(RFC_SECRET, now + 30000), now), { ok: true, step: step + 1 }, 'orologio avanti di un passo');
  assert.equal(T.verifyTotp(RFC_SECRET, T.totpAt(RFC_SECRET, now - 90000), now).ok, false, 'tre passi fa: no');
  assert.equal(T.verifyTotp(RFC_SECRET, '000000', now).ok, false);
});

test('⭐ un codice già usato non si riusa (lastStep), neanche uno più vecchio', () => {
  const now = 1111111109 * 1000, step = Math.floor(now / 30000);
  assert.equal(T.verifyTotp(RFC_SECRET, '081804', now, { lastStep: step }).ok, false, 'stesso passo: già usato');
  assert.equal(T.verifyTotp(RFC_SECRET, '081804', now, { lastStep: step + 1 }).ok, false);
  assert.equal(T.verifyTotp(RFC_SECRET, '081804', now, { lastStep: step - 1 }).ok, true, 'un passo più vecchio dell\'ultimo usato va bene');
});

test('verifica: forma del codice (6 cifre), spazi tollerati, segreto illeggibile non esplode', () => {
  const now = 1111111109 * 1000;
  assert.equal(T.verifyTotp(RFC_SECRET, '081 804', now).ok, true);
  for (const bad of ['08180', '0818044', 'abcdef', '', null, undefined, 81804, '081-804']) assert.equal(T.verifyTotp(RFC_SECRET, bad, now).ok, false, String(bad));
  assert.equal(T.verifyTotp('####', '081804', now).ok, false);
  assert.equal(T.verifyTotp(null, '081804', now).ok, false);
});

test('l\'indirizzo per le app: emittente, account, segreto, parametri', () => {
  const u = T.otpauthUri({ issuer: 'InfraNet Pro', account: 'mario rossi@lab', secret: RFC_SECRET });
  assert.equal(u, 'otpauth://totp/InfraNet%20Pro:mario%20rossi%40lab?secret=' + RFC_SECRET + '&issuer=InfraNet%20Pro&algorithm=SHA1&digits=6&period=30');
  assert.equal(T.groupSecret(RFC_SECRET), 'GEZD GNBV GY3T QOJQ GEZD GNBV GY3T QOJQ');
});

test('codici di recupero: dieci, formato leggibile, tutti diversi, e si cercano per impronta', () => {
  const codes = T.generateRecoveryCodes();
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const c of codes) assert.match(c, /^[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);
  const hashes = codes.map(T.hashRecovery);
  assert.ok(!hashes.some((h, i) => h.includes(codes[i].replace(/-/g, ''))), 'l\'impronta non contiene il codice');
  assert.equal(T.findRecovery(hashes, codes[3]), 3);
  assert.equal(T.findRecovery(hashes, codes[3].toLowerCase().replace(/-/g, ' ')), 3, 'minuscole e spazi tollerati');
  assert.equal(T.findRecovery(hashes, 'AAAA-AAAA-AAAA'), -1);
  assert.equal(T.findRecovery(hashes, '123456'), -1, 'un codice a 6 cifre non è un codice di recupero');
  assert.equal(T.findRecovery(null, codes[0]), -1);
});

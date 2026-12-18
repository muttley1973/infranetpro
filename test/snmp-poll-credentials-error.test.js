'use strict';
// ============================================================
// La lettura distingue «l'apparato c'e' e rifiuta le credenziali» da «l'apparato e' spento»
// ============================================================
// Smoke del 18/12/2026 (Net-SNMP con un utente SNMPv3): con la passphrase o l'utente sbagliati la sonda dice
// `needsCredentials:true` (il motore ha risposto alla scoperta), ma la LETTURA diceva «Host irraggiungibile o SNMP non
// risponde»: chi sbagliava una password vedeva un apparato spento. Per v1/v2c la differenza non si vede dal filo (tace
// in tutti e due i casi), quindi il messaggio dice le due possibilita' invece di fingere di saperlo.
const test = require('node:test');
const assert = require('node:assert/strict');
const { _internals } = require('../drivers/snmp.js');
const { walkSession } = _internals;

const mute = (extra) => Object.assign({ subtree(_b, _m, _f, done) { setImmediate(() => done(null)); } }, extra || {});

test('v3: il motore remoto ha risposto ma il sysName no -> «rifiuta le credenziali», non «irraggiungibile»', async () => {
  const sess = mute({
    msgSecurityParameters: { msgAuthoritativeEngineID: Buffer.from('80001f888084b779651565256b00000000', 'hex') },
    engine: { engineID: Buffer.from('aabbccddeeff', 'hex') },
  });
  await assert.rejects(() => walkSession(sess, {}), (e) => /credenziali/.test(e.message) && !/irraggiungibile/.test(e.message));
});

test('v2c muto: il messaggio dice entrambe le possibilita\' (spento O community sbagliata)', async () => {
  await assert.rejects(() => walkSession(mute(), {}), (e) => /irraggiungibile/.test(e.message) && /community/.test(e.message));
});

test('v3 senza risposta alla scoperta (motore remoto uguale al locale): resta «irraggiungibile»', async () => {
  const same = Buffer.from('aabbccddeeff', 'hex');
  const sess = mute({ msgSecurityParameters: { msgAuthoritativeEngineID: same }, engine: { engineID: same } });
  await assert.rejects(() => walkSession(sess, {}), (e) => /irraggiungibile/.test(e.message));
});

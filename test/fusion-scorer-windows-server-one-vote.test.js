'use strict';
// ============================================================
// Windows Server: l'OS vota UNA volta, come Linux
// ============================================================
// `os-fingerprint` e il ramo `os-windows-server` guardano la STESSA evidenza, il sistema
// operativo. Per Linux/BSD/VMware il doppio voto era gia' stato tolto (`_osAlreadyVoted`: un
// «Linux Synology» usciva `server` perche' l'OS contava due volte contro la funzione dichiarata);
// il ramo di Windows Server non aveva la stessa guardia, e un fingerprint «Windows Server» che
// vota `server` si sommava a `os-windows-server` (55 + 55). Il tipo scelto di solito non cambia,
// ma il punteggio si': falsa il confronto con ogni altro tipo (un NAS, una stampante) e la fiducia.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { FusionScorer } = require('../engine/fusion-scorer');

const winSrv = (voteDeviceType) => ({
  osFingerprint: { deviceType: voteDeviceType, confidence: 55, vendor: 'Microsoft', family: 'Windows Server',
    os: { family: 'windows', name: 'Windows Server 2019' } },
  sysObjectInfo: null, ouiInfo: null,
});

test('un fingerprint che vota `server` per Windows Server non si somma a `os-windows-server`', () => {
  const r = new FusionScorer().classify({ ip: '10.0.0.5', hostname: 'srv-ad01' }, winSrv('server'));
  assert.equal(r.deviceType, 'server');
  assert.equal(r.scores.server, 55, `il voto dell'OS e' uno solo: ${JSON.stringify(r.scores)}`);
});

test('senza voto del fingerprint il ramo `os-windows-server` vota ancora (non e\' stato spento)', () => {
  const r = new FusionScorer().classify({ ip: '10.0.0.5', hostname: 'srv-ad01' }, winSrv(undefined));
  assert.equal(r.scores.server, 55);
  assert.ok(r.reasons.includes('os-windows-server'));
});

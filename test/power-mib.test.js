'use strict';
// Test del parsing valori live UPS/ATS (lib/power-mib.js).
const test = require('node:test');
const assert = require('node:assert');
const { POWER_OIDS, parseUps, parseAts, upsRuntimeCritical } = require('../lib/power-mib.js');

test('OID catalog: UPS scalari standard + ATS APC presenti', () => {
  assert.equal(POWER_OIDS.ups.batteryPct, '1.3.6.1.2.1.33.1.2.4.0');
  assert.equal(POWER_OIDS.ups.outputSource, '1.3.6.1.2.1.33.1.4.1.0');
  assert.equal(POWER_OIDS.ats.selectedSource, '1.3.6.1.4.1.318.1.1.8.5.1.2.0');
});

test('parseUps: su batteria, % e autonomia, codici→label', () => {
  const u = parseUps({ batteryPct: 87, runtimeMin: 42, outputSource: 5, batteryStatus: 2,
                       loadPct: 35, inputV: 0, outputV: 230, batteryV: 547, batteryTempC: 28 });
  assert.equal(u.batteryPct, 87);
  assert.equal(u.runtimeMin, 42);
  assert.equal(u.outputSource, 'battery');
  assert.equal(u.onBattery, true);
  assert.equal(u.batteryStatus, 'normal');
  assert.equal(u.loadPct, 35);
  assert.equal(u.outputV, 230);
  assert.equal(u.batteryV, 54.7);   // 0.1V DC → V
});

test('parseUps: alimentazione da rete → onBattery false', () => {
  const u = parseUps({ outputSource: 3 });
  assert.equal(u.outputSource, 'normal');
  assert.equal(u.onBattery, false);
});

test('parseUps: batteria bassa', () => {
  assert.equal(parseUps({ batteryStatus: 3 }).batteryStatus, 'low');
  assert.equal(parseUps({ batteryStatus: 4 }).batteryStatus, 'depleted');
});

test('parseUps: valori mancanti → null, nessun crash', () => {
  const u = parseUps({});
  assert.equal(u.batteryPct, null);
  assert.equal(u.outputSource, null);
  assert.equal(u.onBattery, false);
  assert.deepEqual(parseUps(), parseUps({}));
});

test('parseAts: sorgente e ridondanza', () => {
  const a = parseAts({ selectedSource: 1, redundancyState: 2, overCurrent: 1 });
  assert.equal(a.selectedSource, 'A');
  assert.equal(a.redundant, true);
  assert.equal(a.overCurrent, false);
  const b = parseAts({ selectedSource: 2, redundancyState: 1 });
  assert.equal(b.selectedSource, 'B');
  assert.equal(b.redundant, false);
  assert.equal(a.answered, true, 'ha risposto: almeno un OID del profilo');
});

test('parseAts: un ATS che NON parla il profilo APC non e\' un silenzio, e\' uno stato', () => {
  // Per gli ATS non esiste l'equivalente della RFC 1628 che il ramo UPS usa per
  // tutti: il profilo e' APC PowerNet, l'unico documentato pubblicamente. Un
  // Eaton/Vertiv/Socomec non risponde a quegli OID — e prima usciva un oggetto di
  // soli `null`, indistinguibile da un apparato che dice «non lo so» su tutto.
  const muto = parseAts({});
  assert.equal(muto.selectedSource, null);
  assert.equal(muto.redundant, null);
  assert.equal(muto.overCurrent, null);
  assert.equal(muto.answered, false, 'il silenzio si dichiara, non si maschera da lettura');
  assert.equal(muto.profile, 'apc-powernet', 'e si dice ANCHE con quale profilo si e\' provato');
  // Basta un solo OID per dire «ha risposto» (un ATS puo' non esporli tutti).
  assert.equal(parseAts({ overCurrent: 1 }).answered, true);
  assert.equal(parseAts(null).answered, false);
});

test('upsRuntimeCritical: autonomia sotto soglia', () => {
  assert.equal(upsRuntimeCritical({ runtimeMin: 6 }), true);    // < 10 default
  assert.equal(upsRuntimeCritical({ runtimeMin: 25 }), false);
  assert.equal(upsRuntimeCritical({ runtimeMin: 4 }, 5), true);
  assert.equal(upsRuntimeCritical({}), false);
  assert.equal(upsRuntimeCritical(null), false);
});

test('parseUps: `answered` = almeno un valore che la scheda mostra, altrimenti lo si dice', () => {
  assert.equal(parseUps({}).answered, false);
  assert.equal(parseUps({ mfr: 'X', model: 'Y', batteryV: 270 }).answered, false, 'niente che si veda');
  assert.equal(parseUps({ batteryStatus: 1 }).answered, false, 'unknown non e\' una lettura');
  for (const raw of [{ batteryPct: 0 }, { runtimeMin: 12 }, { outputSource: 3 }, { loadPct: 0 }, { inputV: 230 }, { outputV: 230 }, { batteryTempC: 25 }, { batteryStatus: 2 }]) {
    assert.equal(parseUps(raw).answered, true, JSON.stringify(raw));
  }
});

// `pollPower` contro un apparato finto: risponde coi soli OID dati.
async function leggiAlimentazione(valori, kind) {
  const netSnmp = require('net-snmp');
  const vero = netSnmp.createSession;
  netSnmp.createSession = () => ({
    get: (oids, cb) => setImmediate(() => cb(null, oids.map((o) => (o in valori
      ? { oid: o, type: netSnmp.ObjectType.Integer, value: valori[o] }
      : { oid: o, type: netSnmp.ObjectType.NoSuchObject, value: null })))),
    on() {}, close() {},
  });
  try { return await require('../drivers/snmp.js').pollPower({ driver: 'snmp-v2c', host: '192.0.2.1', community: 'x' }, kind); }
  finally { netSnmp.createSession = vero; }
}

test('pollPower: un UPS che non da\' i valori della RFC 1628 e\' «non leggibile», non una lettura vuota', async () => {
  const muto = await leggiAlimentazione({}, 'ups');
  assert.equal(muto.unreadable, true);
  assert.equal(muto.unreadableReason, 'ups-mib');
  const ok = await leggiAlimentazione({ [POWER_OIDS.ups.batteryPct]: 80 }, 'ups');
  assert.equal(ok.unreadable, undefined);
  assert.equal(ok.live.batteryPct, 80);
  const ats = await leggiAlimentazione({}, 'ats');
  assert.equal(ats.unreadableReason, 'profile', 'l\'ATS resta com\'era');
});

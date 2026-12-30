'use strict';

const vendorPrefix = '1.3.6.1.4.1.11863';

function match(oid) {
  return oid === vendorPrefix || oid.startsWith(`${vendorPrefix}.`);
}

function functionIn(value) {
  const text = String(value || '').toLowerCase();
  if (/access point|\bap\b|\beap(?![a-z])/.test(text)) return 'ap';
  if (/router|gateway|\ber\d{3,}|archer/.test(text)) return 'router';
  if (/switch/.test(text)) return 'switch';
  return '';
}

function enrich(oid, context = {}) {
  // The function decides, not the product line: "Omada" covers switches, gateways and access points alike.
  // The description is the device's own word, so it is read before the hostname.
  const named = functionIn(context.descr) || functionIn(context.hostname);
  const deviceType = named || 'switch';
  return {
    vendor: 'TP-Link',
    deviceType,
    family: 'TP-Link Network Device',
    confidence: 82,
    tags: ['network', 'snmp', deviceType],
    // `guessed`: nothing names a function, "switch" is only the catalog fallback and yields to a declared one.
    infranet: { deviceType, rackEligible: deviceType !== 'ap', floorEligible: deviceType === 'ap', sourcePriority: 'sysObjectID', ...(named ? {} : { guessed: true }) },
  };
}

module.exports = { vendorPrefix, match, enrich };

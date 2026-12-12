'use strict';
// ============================================================
// Giro bug del 12/12/2026 — cinque difetti trovati leggendo il codice e RIPRODOTTI prima di correggerli
// ============================================================
// Ognuno di questi test fallisce sul codice di prima e passa dopo. Chi li legge trova, per ognuno, il
// perche' (nel commento) e l'input che lo scatenava.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-giro-'));
process.env.INFRANET_DCIM_CONFIG_FILE = path.join(TMP, 'dcim-config.json');
process.env.INFRANET_USERS_FILE = path.join(TMP, 'users.json');
process.env.INFRANET_SESSION_SECRET_FILE = path.join(TMP, '.session-secret');
process.env.SESSION_SECRET = 'test';
delete process.env.INFRANET_DCIM_URL;
delete process.env.INFRANET_DCIM_TOKEN;
after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {} });

// ── 1. Un valore che non c'e' non e' «0%»: nessun allarme critico inventato ───────────────────────
test('health-alerts: inchiostro e UPS con valore null non diventano un allarme critico a 0', () => {
  const { computeHealthAlerts } = require('../lib/health-alerts.js');
  assert.equal(computeHealthAlerts({ health: { printer: { supplies: [{ type: 'ink', pct: null, color: 'black' }] } } }), undefined);
  assert.equal(computeHealthAlerts({ health: { power: { runtimeMin: null, batteryPct: null } } }), undefined);
  assert.equal(computeHealthAlerts({ health: { power: { runtimeMin: '', batteryPct: '  ' } } }), undefined);
  // e un VERO zero resta un allarme: la misura c'e' ed e' brutta
  const vero = computeHealthAlerts({ health: { power: { runtimeMin: 0 } } });
  assert.equal(vero[0].severity, 'crit');
});

// ── 2. Il token DCIM non cambia destinazione da solo ─────────────────────────────────────────────────
test('dcim-config: cambiare l\'URL senza dare un token nuovo butta il vecchio; lo stesso URL lo tiene', () => {
  const cfg = require('../server/dcim-config');
  cfg.setConfig({ url: 'https://netbox.local/', token: 'SEGRETO' });
  assert.equal(cfg.getConfigWithToken().token, 'SEGRETO');
  cfg.setConfig({ url: 'https://netbox.local' });                       // stessa istanza, solo scritta diversa
  assert.equal(cfg.getConfigWithToken().token, 'SEGRETO', 'stessa origine: il token resta');
  cfg.setConfig({ verifyTls: false });                                  // altro campo
  assert.equal(cfg.getConfigWithToken().token, 'SEGRETO');
  cfg.setConfig({ url: 'http://altro-host:8080' });                     // altra istanza, nessun token nuovo
  assert.equal(cfg.getConfigWithToken().token, '', 'altra origine senza token nuovo: il vecchio non parte verso il nuovo host');
  assert.equal(cfg.getConfig().tokenSet, false);
  cfg.setConfig({ url: 'http://terzo:9', token: 'NUOVO' });             // con un token nuovo si imposta
  assert.equal(cfg.getConfigWithToken().token, 'NUOVO');
});

// ── 3. Lo username si confronta tagliato ─────────────────────────────────────────────────────────────
test('createUser: « mario » non crea un secondo account accanto a «mario»', () => {
  const auth = require('../auth');
  const log = console.log; console.log = () => {};
  try {
    auth.saveUsers([{ id: 1, username: 'mario', passwordHash: 'x', role: 'viewer' }]);
    const call = (body) => {
      const out = {};
      auth._createUser({ body, session: { user: { id: 9, role: 'admin' } } },
        { status(c) { out.status = c; return this; }, json(j) { out.json = j; return this; } });
      return out;
    };
    assert.equal(call({ username: ' mario ', password: 'una-password-lunga-123', role: 'admin' }).status, 409);
    assert.equal(call({ username: 'MARIO', password: 'una-password-lunga-123', role: 'admin' }).status, 409);
    assert.equal(call({ username: '   ', password: 'una-password-lunga-123', role: 'admin' }).status, 400);
    assert.equal(call({ username: 42, password: 'una-password-lunga-123', role: 'admin' }).status, 400);
    assert.equal(auth.loadUsers().length, 1);
  } finally { console.log = log; }
});

// ── 4. Cisco IOS XR non e' IOS ───────────────────────────────────────────────────────────────────────
test('ansible-netos: IOS XR ha il suo modulo; ASR 1000, NCS 520 e Catalyst restano IOS', () => {
  const { vendorToNetworkOs: v } = require('../lib/ansible-netos.js');
  assert.equal(v({ brand: 'Cisco', model: 'ASR 9010' }), 'cisco.iosxr.iosxr');
  assert.equal(v({ platform: 'cisco-iosxr' }), 'cisco.iosxr.iosxr');
  assert.equal(v({ brand: 'Cisco', model: 'NCS 5500' }), 'cisco.iosxr.iosxr');
  assert.equal(v({ brand: 'Cisco', model: 'NCS 540' }), 'cisco.iosxr.iosxr');
  assert.equal(v({ brand: 'Cisco', model: 'ASR 1001' }), 'cisco.ios.ios');
  assert.equal(v({ brand: 'Cisco', model: 'NCS 520' }), 'cisco.ios.ios');
  assert.equal(v({ brand: 'Cisco', model: 'Catalyst 9300' }), 'cisco.ios.ios');
  assert.equal(v({ brand: 'Cisco', model: 'Nexus 9000' }), 'cisco.nxos.nxos');
});

// ── 5. «ip/netmask» e' un prefisso, non un /24 inventato ─────────────────────────────────────────────
test('subnetInputToCidr: la netmask dichiara il prefisso; una maschera storta e\' un refuso', () => {
  const { subnetInputToCidr: f } = require('../lib/cidr.js');
  assert.equal(f('10.0.0.0/255.255.0.0'), '10.0.0.0/16');
  assert.equal(f('10.1.2.3/255.255.255.0'), '10.1.2.0/24');
  assert.equal(f('10.0.0.0/255.255.255.255'), '10.0.0.0/32');
  assert.equal(f('10.0.0.0/255.0.255.0'), '', 'bit non contigui: nessun prefisso a caso');
  // quello che gia' valeva resta uguale
  assert.equal(f('10.0.0.5'), '10.0.0.0/24');
  assert.equal(f('10.0.0.0/16'), '10.0.0.0/16');
  assert.equal(f('10.0.0.0/33'), '');
});

// ── 6. Cambiare compagno HA libera il vecchio ────────────────────────────────────────────────────────
test('HA: A passa dal compagno C al compagno B, e C non resta agganciato ad A', () => {
  const { propagateHaSymmetry, validateHaSymmetry } = require('../lib/ha-pair.js');
  const A = { id: 'A', spec: { haPeer: 'B', haRole: 'active' } };
  const B = { id: 'B', spec: {} };
  const C = { id: 'C', spec: { haPeer: 'A', haRole: 'standby' } };   // il compagno di prima
  const nodes = [A, B, C];
  const changed = propagateHaSymmetry(nodes, A);
  assert.equal(B.spec.haPeer, 'A');
  assert.equal(B.spec.haRole, 'standby');
  assert.equal(C.spec.haPeer, undefined, 'C non punta piu\' ad A');
  assert.equal(C.spec.haRole, undefined);
  assert.ok(changed.includes(C) && changed.includes(B));
  const v = validateHaSymmetry(nodes);
  assert.equal((v.errors || v.issues || []).length, 0, 'nessuna asimmetria rimasta: ' + JSON.stringify(v));
});

// ── 7. Import CSV: la virgola tra virgolette non divide il campo ─────────────────────────────────────
test('import CSV: "Sala, 2" e\' un nome solo e le colonne dopo non scivolano', () => {
  // `src/app-csv-import.js` importa mezzo bundle del browser: la funzione si estrae dal sorgente e si prova da sola.
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-csv-import.js'), 'utf8');
  const m = src.match(/function _splitCsvLine\(line\)\{[\s\S]*?\n\}\n/);
  assert.ok(m, '_splitCsvLine non c\'e\' piu\' dove la cerco: aggiorna la prova, non toglierla');
  const split = new Function(m[0] + '; return _splitCsvLine;')();
  assert.deepEqual(split('name,hostname,ip,type'), ['name', 'hostname', 'ip', 'type']);
  assert.deepEqual(split('"Sala, 2",,,router'), ['Sala, 2', '', '', 'router']);
  assert.deepEqual(split('a , b ,c'), ['a', 'b', 'c']);
  assert.deepEqual(split('"dice ""ciao""",x'), ['dice "ciao"', 'x']);
  assert.deepEqual(split('plain,"",x'), ['plain', '', 'x']);
  assert.deepEqual(split(''), ['']);
});

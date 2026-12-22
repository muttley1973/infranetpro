'use strict';
// Le scadenze: la regola (giorni e soglie), l'archivio (un avviso per soglia) e la lettura del certificato.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inp-dl-'));
process.env.INFRANET_DEADLINES_FILE = path.join(dir, 'deadlines.json');
process.env.INFRANET_BACKUP_RUNS_FILE = path.join(dir, 'backup-runs.json');
process.env.INFRANET_PROJECTS_DIR = dir + path.sep + 'projects';
fs.mkdirSync(process.env.INFRANET_PROJECTS_DIR);
const D = require('../lib/deadlines.js');
const store = require('../server/deadlines-store.js');
const rules = require('../lib/notify-rules.js');

test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

const NOW = new Date(2026, 11, 19, 12, 0, 0).getTime();
// Un certificato PUBBLICO autofirmato, generato per questa prova: la sua chiave privata non esiste più.
const CERT = `-----BEGIN CERTIFICATE-----
MIIDJzCCAg+gAwIBAgIUWNKjyulrU2oBrW1eNcYZqOIV0ZgwDQYJKoZIhvcNAQEL
BQAwIzEhMB8GA1UEAwwYaW50cmFuZXQuZXNlbXBpby5pbnZhbGlkMB4XDTI2MTIx
OTE1MDc0NVoXDTM2MTIxNjE1MDc0NVowIzEhMB8GA1UEAwwYaW50cmFuZXQuZXNl
bXBpby5pbnZhbGlkMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAxB45
L7bi1NBR6VNrdVX79uBFI7FwumFyOTK11t0Qi+xVpzAsbxcp3iJBkXaoBm2z7hEA
1EplJZ+mD4ypJP4b36Xx6yq51/I8880g2aNn1935KA2HAuH59XG+miJIbnJ9EBH3
zr3fMq5qO2CfIDXW1lwWrRcClshrAx7SvyhHTudflJvxF2X1bng4DlGZ+BpB08+a
SOFcfm2Tt4OzmaR3a0gTu/78oCb6UgS9VNCu9bGt5wnLcIWHyhUrYAe87+KPSwwV
2geDRPTbglfMbjeOumDoY3MNwK5dcML87fEskGrrbwushV3aRCjz9ER78pbsu3dP
BPaXzUN44p3It1UChwIDAQABo1MwUTAdBgNVHQ4EFgQU6rulgTc3SxUmIfS9Dj9H
pJWackwwHwYDVR0jBBgwFoAU6rulgTc3SxUmIfS9Dj9HpJWackwwDwYDVR0TAQH/
BAUwAwEB/zANBgkqhkiG9w0BAQsFAAOCAQEAUmeMZirTcIC5taU0JWy02UBzPeEg
dV6BEazBt9DBkd8UoESCbUmEdvma+k719W20i8JLzwncqIGZOdwpHIuJ4qcATrtP
76dPFuQ9O9DpjQUTZoGNhXxiHOGmFnGZlqymnwImKSihgYHFYSBKtoMWCBTe2wOv
uX+l94Qo2GSK+JhefNEoFsnT1VyaEYZmaLDI9jFymW6mcC4Xc9gYJRBgeAPQnmba
6ylbKHo1mZ+WCq+PkEdcAmN+gcG+WNY/5OgAI0DdprVha7PN+QavQcYZCRm2fYy8
XMMtad5yXiXYb8RiA1gzBwaZG7+uRABquts9MP8GqAQkwtagFd+o/qXfwg==
-----END CERTIFICATE-----`;

test('giorni, stato e soglie', () => {
  assert.strictEqual(D.daysLeft('2026-12-19', NOW), 0);
  assert.strictEqual(D.deadlineStatus('2026-12-19', NOW), 'expired');
  assert.strictEqual(D.deadlineStatus('2026-12-26', NOW), 'week');
  assert.strictEqual(D.deadlineStatus('2027-01-18', NOW), 'month');
  assert.strictEqual(D.deadlineStatus('2027-01-19', NOW), 'ok');
  assert.strictEqual(D.isoDay('2026-02-30'), '');
  assert.strictEqual(D.normalizeDeadline({ name: ' ', expires: '2027-01-01' }), null);
});

test('preavvisi a mano: si AGGIUNGONO a 30 e 7; cambiarli fa ripartire gli avvisi', () => {
  assert.deepStrictEqual(D.normalizeNotice('7, 60 90; 30, 0, 9999'), [90, 60]);
  assert.deepStrictEqual(D.normalizeNotice(''), []);
  assert.deepStrictEqual(D.allNotice([90]), [90, 30, 7]);
  assert.strictEqual(D.deadlineStatus('2027-03-01', NOW, [90]), 'month');
  assert.strictEqual(D.deadlineStatus('2027-03-01', NOW), 'ok');
  const a = store.save({ name: 'Garanzia', expires: '2027-03-01', notice: '90' });
  assert.deepStrictEqual(store.takeDue(NOW), { expired: 0, soon: 1, eol: 0, eolSoon: 0, warranty: 0, warrantySoon: 0 });
  assert.deepStrictEqual(store.takeDue(NOW), { expired: 0, soon: 0, eol: 0, eolSoon: 0, warranty: 0, warrantySoon: 0 });
  store.save({ id: a.id, name: 'Garanzia', expires: '2027-03-01', notice: '120, 90' });
  assert.deepStrictEqual(store.takeDue(NOW), { expired: 0, soon: 1, eol: 0, eolSoon: 0, warranty: 0, warrantySoon: 0 }, 'preavvisi cambiati: si riparte');
  store.remove(a.id);
});

test('dagli apparati: garanzia ed EOL di ogni progetto, sola lettura, un avviso per soglia', () => {
  fs.writeFileSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'), JSON.stringify({ id: 1, name: 'Lab', state: { nodes: [
    { id: 'sw1', name: 'Core', eolDate: '2026-12-01', warrantyUntil: '2027-01-02' }, { id: 'sw2', name: 'Access' } ] } }));
  assert.deepStrictEqual(store.fromDevices().map((x) => x.type), ['eol', 'devwarranty']);
  const due = store.takeDue(NOW);
  assert.deepStrictEqual([due.eol, due.warrantySoon, due.expired, due.soon], [1, 1, 0, 0]);
  assert.strictEqual(store.takeDue(NOW).eol, 0, 'non si ripete');
  assert.strictEqual(rules.deadlineEvent(due, 'it').title, 'Scadenze: 1 apparato a fine vita, 1 garanzia in scadenza');
  fs.rmSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'));
});

test('archivio: salva, aggiorna, toglie; un avviso per soglia e si riparte se cambia la data', () => {
  const a = store.save({ name: 'Licenza firewall', type: 'license', expires: '2027-01-10' });
  assert.ok(a.id);
  assert.deepStrictEqual(store.takeDue(NOW), { expired: 0, soon: 1, eol: 0, eolSoon: 0, warranty: 0, warrantySoon: 0 });
  assert.deepStrictEqual(store.takeDue(NOW), { expired: 0, soon: 0, eol: 0, eolSoon: 0, warranty: 0, warrantySoon: 0 }, 'la stessa soglia non avvisa due volte');
  assert.ok(!('notified' in store.list()[0]), 'il segno interno non esce');
  assert.deepStrictEqual(store.takeDue(new Date(2027, 0, 5).getTime()), { expired: 0, soon: 1, eol: 0, eolSoon: 0, warranty: 0, warrantySoon: 0 }, 'a 7 giorni di nuovo');
  assert.deepStrictEqual(store.takeDue(new Date(2027, 0, 11).getTime()), { expired: 1, soon: 0, eol: 0, eolSoon: 0, warranty: 0, warrantySoon: 0 });
  store.save({ id: a.id, name: 'Licenza firewall', type: 'license', expires: '2028-01-10' });
  assert.deepStrictEqual(store.takeDue(NOW), { expired: 0, soon: 0, eol: 0, eolSoon: 0, warranty: 0, warrantySoon: 0 });
  assert.strictEqual(store.save({ id: 'dl-non-esiste', name: 'x', expires: '2027-01-01' }).error, 'missing');
  assert.strictEqual(store.save({ name: 'x' }).error, 'invalid');
  assert.deepStrictEqual(store.remove(a.id).items, []);
});

test('certificato: nome e scadenza; una chiave privata si rifiuta', () => {
  const c = store.readCertificate(Buffer.from(CERT));
  assert.strictEqual(c.name, 'intranet.esempio.invalid');
  assert.match(c.expires, /^\d{4}-\d{2}-\d{2}$/);
  assert.strictEqual(store.readCertificate(Buffer.from(CERT + '\n-----BEGIN PRIVATE KEY-----')).error, 'private-key');
  assert.strictEqual(store.readCertificate(Buffer.from('ciao')).error, 'not-a-certificate');
});

test('avviso: solo numeri, mai nomi', () => {
  assert.strictEqual(rules.deadlineEvent({ expired: 0, soon: 0, eol: 0, eolSoon: 0, warranty: 0, warrantySoon: 0 }, 'it'), null);
  const e = rules.deadlineEvent({ expired: 1, soon: 2, at: NOW }, 'it');
  assert.strictEqual(e.type, 'deadlines.due');
  assert.strictEqual(e.title, 'Scadenze: 1 scaduta, 2 in scadenza');
  assert.ok(rules.EVENT_TYPES.includes(e.type));
});

test('backup in ritardo: un avviso per ritardo, di nuovo solo se il backup si rifa e scade ancora; nessuno per chi non ha un backup', () => {
  const day = 86400000;
  const proj = (nodes) => fs.writeFileSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'), JSON.stringify({ id: 1, name: 'Lab', state: { nodes } }));
  proj([
    { id: 'sw1', type: 'switch', name: 'Core', backup: { method: 'manual', at: new Date(NOW - 45 * day).toISOString() } },
    { id: 'sw2', type: 'switch', name: 'Access', backup: { method: 'manual', at: new Date(NOW - 5 * day).toISOString() } },
    { id: 'sw3', type: 'switch', name: 'Nuovo' },
    { id: 'sw4', type: 'switch', name: 'Senza data', backup: { method: 'manual' } },
  ]);
  const due = store.takeDue(NOW);
  assert.strictEqual(due.backupLate, 1, 'solo Core: gli altri sono aggiornati, senza backup o senza data');
  assert.strictEqual(store.takeDue(NOW).backupLate, undefined, 'non si ripete finche\' e\' lo stesso ritardo');
  assert.strictEqual(store.takeDue(NOW + 3 * day).backupLate, undefined, 'nemmeno il giorno dopo');
  assert.strictEqual(rules.deadlineEvent(due, 'it').title, 'Backup: 1 backup in ritardo');
  assert.strictEqual(rules.deadlineEvent(due, 'en').title, 'Backups: 1 device backup(s) late');
  assert.match(rules.deadlineEvent(due, 'it').detail, /Backup degli apparati/);
  // si rifa il backup e poi scade di nuovo: un nuovo avviso
  proj([{ id: 'sw1', type: 'switch', name: 'Core', backup: { method: 'manual', at: new Date(NOW - 20 * day).toISOString() } }]);
  assert.strictEqual(store.takeDue(NOW).backupLate, undefined, 'aggiornato: niente');
  assert.strictEqual(store.takeDue(NOW + 40 * day).backupLate, 1, 'passati altri 30 giorni: di nuovo in ritardo');
  fs.rmSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'));
});

test('l\'avviso misto resta «Scadenze» e dice anche i backup', () => {
  const e = rules.deadlineEvent({ expired: 1, soon: 0, backupLate: 2, at: NOW }, 'it');
  assert.strictEqual(e.title, 'Scadenze: 1 scaduta, 2 backup in ritardo');
  assert.match(e.detail, /Scadenze/);
  assert.strictEqual(rules.deadlineEvent({ expired: 0, soon: 0 }, 'it'), null);
});

test('backup NON riuscito (misurato da uno strumento): un avviso per fallimento; di nuovo solo se fallisce ancora', () => {
  const OBS = require('../server/device-backup-store');
  const day = 86400000;
  const proj = (nodes) => fs.writeFileSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'), JSON.stringify({ id: 1, name: 'Lab', state: { nodes } }));
  proj([{ id: 'sw1', type: 'switch', name: 'Core', backup: { method: 'ansible', at: new Date(NOW - 3 * day).toISOString() } }]);
  assert.strictEqual(store.takeDue(NOW).backupFailed, undefined, 'nessuna osservazione: nessun fallimento');
  OBS.record([{ projectId: 1, nodeId: 'sw1', source: 'semaphore', status: 'failed', at: new Date(NOW - 60000).toISOString() }], NOW);
  const due = store.takeDue(NOW);
  assert.strictEqual(due.backupFailed, 1);
  assert.strictEqual(due.backupLate, undefined, 'tre giorni fa e\' ancora in regola: non e\' in ritardo');
  assert.strictEqual(rules.deadlineEvent(due, 'it').title, 'Backup: 1 backup non riuscito');
  assert.strictEqual(rules.deadlineEvent(due, 'it').severity, 'err');
  assert.strictEqual(rules.deadlineEvent(due, 'en').title, 'Backups: 1 device backup(s) failed');
  assert.strictEqual(store.takeDue(NOW + 60000).backupFailed, undefined, 'lo stesso fallimento non avvisa due volte');
  OBS.record([{ projectId: 1, nodeId: 'sw1', source: 'semaphore', status: 'success', at: new Date(NOW + 120000).toISOString() }], NOW + 120000);
  assert.strictEqual(store.takeDue(NOW + 180000).backupFailed, undefined, 'dopo un buono non e\' piu\' fallito');
  OBS.record([{ projectId: 1, nodeId: 'sw1', source: 'semaphore', status: 'failed', at: new Date(NOW + 240000).toISOString() }], NOW + 240000);
  assert.strictEqual(store.takeDue(NOW + 300000).backupFailed, 1, 'un altro fallimento avvisa di nuovo');
  fs.rmSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'));
});

test('un backup misurato RECENTE toglie il ritardo dichiarato', () => {
  const OBS = require('../server/device-backup-store');
  const day = 86400000;
  fs.writeFileSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'), JSON.stringify({ id: 1, name: 'Lab', state: { nodes: [{ id: 'sw9', type: 'switch', name: 'Old', backup: { method: 'ansible', at: new Date(NOW - 90 * day).toISOString() } }] } }));
  OBS.record([{ projectId: 1, nodeId: 'sw9', source: 'semaphore', status: 'success', at: new Date(NOW - day).toISOString() }], NOW);
  assert.strictEqual(store.takeDue(NOW).backupLate, undefined, 'lo strumento dice che e\' di ieri: non e\' in ritardo');
  fs.rmSync(path.join(process.env.INFRANET_PROJECTS_DIR, '1.json'));
});

'use strict';
// QUANDO si manda la posta: frequenza, tetto del giorno, orari silenziosi, coda che non perde niente in silenzio, e l'evento della Verifica.
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../lib/notify-rules.js');

const at = (h, m, day) => new Date(2026, 11, day || 18, h, m).getTime();
const ev = (extra) => Object.assign({ type: 'verify.changes', at: at(9, 0), project: 'Lab', severity: 'warn', title: 'T', detail: 'D' }, extra);
const ON = { events: { 'verify.changes': true } };

test('regole: solo campi noti, valori in scala, nessun tipo di evento inventato', () => {
  const r = R.normalizeRules({ events: { 'verify.changes': true, 'inventato': true }, mode: 'sempre', dailyAt: '25:99', maxPerDay: 9999, quiet: { enabled: 1, from: 'x', to: '06:30' } });
  assert.deepEqual(Object.keys(r.events), ['verify.changes', 'automation.proposals', 'automation.failed', 'deadlines.due']);
  assert.equal(r.mode, 'immediate');
  assert.equal(r.dailyAt, '08:00');
  assert.equal(r.maxPerDay, 10);
  assert.deepEqual(r.quiet, { enabled: false, from: '22:00', to: '06:30' }, 'enabled solo se è proprio true');
  assert.equal(R.normalizeRules(null).events['verify.changes'], true, 'di default la Verifica avvisa');
  assert.equal(R.normalizeRules({ events: { 'verify.changes': 'si' } }).events['verify.changes'], false, 'solo un true vero accende');
});

test('orari silenziosi: a cavallo della mezzanotte e nello stesso giorno; da == a non silenzia tutto', () => {
  const q = { enabled: true, from: '22:00', to: '07:00' };
  assert.equal(R.inQuiet(q, at(23, 30)), true);
  assert.equal(R.inQuiet(q, at(3, 0)), true);
  assert.equal(R.inQuiet(q, at(7, 0)), false, 'alle 07:00 si riparte');
  assert.equal(R.inQuiet(q, at(12, 0)), false);
  const giorno = { enabled: true, from: '13:00', to: '14:00' };
  assert.equal(R.inQuiet(giorno, at(13, 30)), true);
  assert.equal(R.inQuiet(giorno, at(14, 30)), false);
  assert.equal(R.inQuiet({ enabled: true, from: '08:00', to: '08:00' }, at(8, 0)), false);
  assert.equal(R.inQuiet({ enabled: false, from: '00:00', to: '23:59' }, at(12, 0)), false);
});

test('coda: ripulisce l\'evento, rifiuta i tipi sconosciuti, ha un tetto e conta cosa cade', () => {
  assert.equal(R.enqueue([], { type: 'altro' }, 1).queue.length, 0);
  const { queue } = R.enqueue([], { type: 'verify.changes', title: 'a\r\nBcc: x', project: 'P\nQ', severity: 'boh' }, 5);
  assert.equal(queue[0].title, 'a Bcc: x');
  assert.equal(queue[0].project, 'P Q');
  assert.equal(queue[0].severity, 'warn');
  assert.equal(queue[0].at, 5);
  let q = [], dropped = 0;
  for (let i = 0; i < R.QUEUE_MAX + 7; i++) { const r = R.enqueue(q, ev({ at: i }), 0); q = r.queue; dropped += r.dropped; }
  assert.equal(q.length, R.QUEUE_MAX);
  assert.equal(dropped, 7);
  assert.equal(q[0].at, 7, 'cadono i più vecchi');
});

test('consegna: canale spento, coda vuota, evento di un tipo spento — con il motivo', () => {
  const p = (x) => R.planDelivery(Object.assign({ rules: ON, queue: [ev()], sentAt: [], now: at(10, 0), channelEnabled: true }, x));
  assert.deepEqual([p().send, p().reason], [true, null]);
  assert.equal(p({ channelEnabled: false }).reason, 'disabled');
  assert.equal(p({ queue: [] }).reason, 'empty');
  assert.equal(p({ rules: { events: { 'verify.changes': false } } }).reason, 'empty', 'un tipo spento non si manda (e non fa rumore)');
});

test('consegna: orari silenziosi tengono gli eventi in coda e lo dicono', () => {
  const r = R.planDelivery({ rules: { events: ON.events, quiet: { enabled: true, from: '22:00', to: '07:00' } }, queue: [ev()], sentAt: [], now: at(23, 0), channelEnabled: true });
  assert.deepEqual([r.send, r.reason, r.events.length], [false, 'quiet', 1]);
});

test('consegna: il tetto del giorno vale sulle ultime 24 ore, non sul giorno di calendario', () => {
  const rules = { events: ON.events, maxPerDay: 2 };
  const now = at(10, 0);
  const due = [now - 3600e3, now - 2 * 3600e3];
  assert.equal(R.planDelivery({ rules, queue: [ev()], sentAt: due, now, channelEnabled: true }).reason, 'cap');
  assert.equal(R.planDelivery({ rules, queue: [ev()], sentAt: [now - 25 * 3600e3, now - 3600e3], now, channelEnabled: true }).send, true, 'uno è vecchio di 25 ore: non conta');
});

test('consegna: ogni ora = al più uno ogni 60 minuti', () => {
  const rules = { events: ON.events, mode: 'hourly' };
  const now = at(10, 0);
  assert.equal(R.planDelivery({ rules, queue: [ev()], sentAt: [now - 30 * 60e3], now, channelEnabled: true }).reason, 'not-due');
  assert.equal(R.planDelivery({ rules, queue: [ev()], sentAt: [now - 61 * 60e3], now, channelEnabled: true }).send, true);
  assert.equal(R.planDelivery({ rules, queue: [ev()], sentAt: [], now, channelEnabled: true }).send, true, 'il primo parte subito');
});

test('consegna: una volta al giorno, dopo l\'ora scelta, e una volta sola', () => {
  const rules = { events: ON.events, mode: 'daily', dailyAt: '08:00' };
  const p = (h, m, sentAt) => R.planDelivery({ rules, queue: [ev()], sentAt: sentAt || [], now: at(h, m), channelEnabled: true });
  assert.equal(p(7, 59).reason, 'not-due');
  assert.equal(p(8, 0).send, true);
  assert.equal(p(15, 0).send, true, 'se alle 8 non c\'era niente, parte appena c\'è');
  assert.equal(p(15, 0, [at(8, 5)]).reason, 'not-due', 'oggi è già partito');
  assert.equal(p(8, 1, [at(8, 0, 17)]).send, true, 'ieri sì, oggi no');
});

test('messaggio: uno solo per tutti gli eventi, in ordine, con il tetto sugli elencati e il conto dei mancanti', () => {
  const events = Array.from({ length: 25 }, (_, i) => ev({ at: at(9, i), title: 'evento ' + i }));
  const d = R.buildDigest(events, 'it', 3);
  assert.equal(d.subject, 'InfraNet Pro — 25 novità');
  assert.ok(d.text.includes('evento 24') && !d.text.includes('evento 4\n'), 'si elencano i 20 più recenti');
  assert.match(d.text, /… e 8 più vecchi non elencati\./, '5 oltre il tetto + 3 caduti dalla coda');
  assert.equal(R.buildDigest([ev()], 'en').subject, 'InfraNet Pro — 1 update');
  assert.match(R.buildDigest([ev({ severity: 'ok' })], 'en').text, /\[all clear\]/);
});

test('Verifica → evento: nasce, cresce, rientra; una Verifica cieca o uguale non fa rumore', () => {
  const lv = (banner, counts) => ({ at: 1000, banner, counts: counts || {} });
  const bad = lv('discrepancies', { undocumented: 2, stateDrift: 1, ipChanged: 1 });
  const e = R.verifyEvent(lv('aligned'), bad, 'Lab', 'it');
  assert.equal(e.type, 'verify.changes');
  assert.equal(e.severity, 'warn');
  assert.match(e.title, /4 differenze/);
  assert.match(e.detail, /2 nuovi · 1 cambi di stato · 1 IP cambiati/);
  assert.equal(e.project, 'Lab');
  assert.equal(R.verifyEvent(null, bad, 'Lab').severity, 'warn', 'la prima Verifica con differenze avvisa');
  assert.equal(R.verifyEvent(bad, bad, 'Lab'), null, 'uguale a prima: niente');
  assert.equal(R.verifyEvent(bad, lv('discrepancies', { undocumented: 5 }), 'Lab').severity, 'warn', 'cresce: avvisa');
  assert.equal(R.verifyEvent(lv('discrepancies', { undocumented: 5 }), lv('discrepancies', { undocumented: 2 }), 'Lab'), null, 'cala ma c\'è ancora: niente');
  const back = R.verifyEvent(bad, lv('aligned'), 'Lab', 'en');
  assert.equal(back.severity, 'ok');
  assert.match(back.title, /aligned with the document again/);
  assert.equal(R.verifyEvent(bad, lv('blind'), 'Lab'), null, 'cieca: né buona né cattiva notizia');
  assert.equal(R.verifyEvent(lv('aligned'), lv('aligned'), 'Lab'), null);
  assert.equal(R.verifyEvent(null, null, 'x'), null);
});

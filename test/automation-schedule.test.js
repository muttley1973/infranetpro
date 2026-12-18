'use strict';
// ============================================================
// Giro automatico: le FASCE ORARIE (lib/automation-schedule.js, puro)
// ============================================================
// Le fasce valgono nell'ora del SERVER (il fuso IANA del server, non quello del browser); gli intervalli fra un giro e l'altro sono in
// millisecondi ASSOLUTI, quindi l'ora legale non li tocca. L'ora legale tocca solo il controllo «adesso sono in fascia?» (piano 18/12, §12.5):
//   · un'ora che NON esiste (02:30 in primavera) vale come l'inizio della prima ora valida;
//   · un'ora che si RIPETE (autunno) non fa partire due giri: lo decide l'intervallo dall'ultimo giro, non l'orologio del muro.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../lib/automation-schedule');

const utc = (s) => Date.parse(s + 'Z');   // '2026-12-14T03:00:00' → ms UTC
const MIN = 60e3;
const feriali = [{ days: [1, 2, 3, 4, 5], from: '01:00', to: '05:00' }];

test('senza fasce il giro e\' sempre permesso', () => {
  assert.equal(S.inWindow([], utc('2026-12-14T12:00:00'), 'UTC'), true);
  assert.equal(S.inWindow(undefined, utc('2026-12-14T12:00:00'), 'UTC'), true);
});

test('una fascia: giorno giusto e ore giuste; l\'inizio e\' incluso, la fine no', () => {
  // 2026-12-14 e' un lunedi'
  assert.equal(S.inWindow(feriali, utc('2026-12-14T03:00:00'), 'UTC'), true);
  assert.equal(S.inWindow(feriali, utc('2026-12-14T01:00:00'), 'UTC'), true, 'inizio incluso');
  assert.equal(S.inWindow(feriali, utc('2026-12-14T04:59:00'), 'UTC'), true);
  assert.equal(S.inWindow(feriali, utc('2026-12-14T05:00:00'), 'UTC'), false, 'fine esclusa');
  assert.equal(S.inWindow(feriali, utc('2026-12-14T00:59:00'), 'UTC'), false);
  assert.equal(S.inWindow(feriali, utc('2026-12-19T03:00:00'), 'UTC'), false, 'sabato');
  assert.equal(S.inWindow(feriali, utc('2026-12-20T03:00:00'), 'UTC'), false, 'domenica');
});

test('una fascia che attraversa la mezzanotte appartiene al giorno in cui INIZIA', () => {
  const notte = [{ days: [5], from: '22:00', to: '06:00' }];   // venerdi' sera
  assert.equal(S.inWindow(notte, utc('2026-12-18T23:00:00'), 'UTC'), true, 'ven 23:00');
  assert.equal(S.inWindow(notte, utc('2026-12-19T03:00:00'), 'UTC'), true, 'sab 03:00 e\' ancora la notte di venerdi\'');
  assert.equal(S.inWindow(notte, utc('2026-12-19T06:00:00'), 'UTC'), false);
  assert.equal(S.inWindow(notte, utc('2026-12-19T23:00:00'), 'UTC'), false, 'sab 23:00: il sabato non e\' nei giorni');
  assert.equal(S.inWindow(notte, utc('2026-12-18T03:00:00'), 'UTC'), false, 'ven 03:00 e\' la notte di giovedi\'');
});

test('l\'ora e\' quella del FUSO del server, non quella UTC', () => {
  const w = [{ days: [0, 1, 2, 3, 4, 5, 6], from: '01:00', to: '05:00' }];
  assert.equal(S.inWindow(w, utc('2026-12-18T00:30:00'), 'Europe/Rome'), true, 'inverno: 00:30 UTC = 01:30 a Roma');
  assert.equal(S.inWindow(w, utc('2026-12-18T00:30:00'), 'UTC'), false);
  assert.equal(S.inWindow(w, utc('2026-07-01T00:30:00'), 'Europe/Rome'), true, 'estate: 00:30 UTC = 02:30 a Roma');
  assert.equal(S.inWindow(w, utc('2026-07-01T03:30:00'), 'Europe/Rome'), false, 'estate: 03:30 UTC = 05:30 a Roma');
});

test('un fuso che non esiste ricade su UTC (e lo dice `safeTz`), senza eccezioni', () => {
  assert.equal(S.safeTz('Mondo/Inesistente'), 'UTC');
  assert.equal(S.safeTz(''), 'UTC');
  assert.equal(S.safeTz('Europe/Rome'), 'Europe/Rome');
  assert.equal(S.inWindow(feriali, utc('2026-12-14T03:00:00'), 'Mondo/Inesistente'), true);
});

test('ora legale in PRIMAVERA: l\'ora che non esiste vale come l\'inizio della prima ora valida', () => {
  // Roma, 29/03/2026: alle 02:00 le lancette saltano alle 03:00. Fascia domenica 02:30-04:00.
  const w = [{ days: [0], from: '02:30', to: '04:00' }];
  assert.equal(S.inWindow(w, utc('2026-03-29T00:59:00'), 'Europe/Rome'), false, '01:59 locale');
  assert.equal(S.inWindow(w, utc('2026-03-29T01:00:00'), 'Europe/Rome'), true, '03:00 locale (la prima ora valida dopo il salto)');
  assert.equal(S.nextAllowedMs(w, utc('2026-03-28T22:00:00'), 'Europe/Rome'), utc('2026-03-29T01:00:00'));
});

test('ora legale in AUTUNNO: un\'ora che si ripete NON fa due giri (decide l\'intervallo, non l\'orologio)', () => {
  // Roma, 25/10/2026: alle 03:00 le lancette tornano alle 02:00, quindi 02:30-03:00 locale capita DUE volte.
  const w = [{ days: [0], from: '02:30', to: '03:00' }];
  const primo = utc('2026-10-25T00:30:00'), secondo = utc('2026-10-25T01:30:00');
  assert.equal(S.inWindow(w, primo, 'Europe/Rome'), true);
  assert.equal(S.inWindow(w, secondo, 'Europe/Rome'), true, 'la seconda 02:30 e\' di nuovo in fascia');
  const cfg = { intervalMin: 60, windows: w };
  const next = S.nextRunTimes(cfg, { lastRunAt: primo, now: primo + 1 * MIN, tz: 'Europe/Rome', count: 3 });
  assert.ok(next[0] - primo >= 60 * MIN, 'il prossimo giro e\' ALMENO un intervallo dopo l\'ultimo, anche se l\'orologio e\' tornato indietro');
  for (let i = 1; i < next.length; i++) assert.ok(next[i] - next[i - 1] >= 60 * MIN, 'fra due giri previsti passa sempre un intervallo');
});

test('nextAllowedMs: il primo minuto in fascia dopo un istante; niente fascia raggiungibile = null', () => {
  assert.equal(S.nextAllowedMs(feriali, utc('2026-12-14T03:00:00'), 'UTC'), utc('2026-12-14T03:00:00'), 'gia\' in fascia: subito');
  assert.equal(S.nextAllowedMs(feriali, utc('2026-12-14T05:00:00'), 'UTC'), utc('2026-12-15T01:00:00'), 'dopo la fine: domani all\'inizio');
  assert.equal(S.nextAllowedMs(feriali, utc('2026-12-18T05:00:00'), 'UTC'), utc('2026-12-21T01:00:00'), 'venerdi\' dopo la fine: lunedi\'');
  assert.equal(S.nextAllowedMs([], utc('2026-12-14T12:07:00'), 'UTC'), utc('2026-12-14T12:07:00'));
});

test('nextRunTimes: ogni intervallo dall\'ultimo giro, spostato all\'inizio della fascia se cade fuori; mai due giri piu\' vicini dell\'intervallo', () => {
  const cfg = { intervalMin: 360, windows: feriali };
  const r = S.nextRunTimes(cfg, { lastRunAt: utc('2026-12-14T02:00:00'), now: utc('2026-12-14T02:10:00'), tz: 'UTC', count: 3 });
  assert.deepEqual(r, [utc('2026-12-15T01:00:00'), utc('2026-12-16T01:00:00'), utc('2026-12-17T01:00:00')]);
  const libero = S.nextRunTimes({ intervalMin: 60, windows: [] }, { lastRunAt: utc('2026-12-14T10:00:00'), now: utc('2026-12-14T10:30:00'), tz: 'UTC', count: 3 });
  assert.deepEqual(libero, [utc('2026-12-14T11:00:00'), utc('2026-12-14T12:00:00'), utc('2026-12-14T13:00:00')]);
  const mai = S.nextRunTimes({ intervalMin: 60, windows: [] }, { lastRunAt: null, now: utc('2026-12-14T10:30:00'), tz: 'UTC', count: 2 });
  assert.deepEqual(mai, [utc('2026-12-14T11:30:00'), utc('2026-12-14T12:30:00')], 'senza giri precedenti: un intervallo da adesso');
  const scaduto = S.nextRunTimes({ intervalMin: 60, windows: [] }, { lastRunAt: utc('2026-12-14T06:00:00'), now: utc('2026-12-14T10:30:00'), tz: 'UTC', count: 1 });
  assert.deepEqual(scaduto, [utc('2026-12-14T10:30:00')], 'un giro gia\' dovuto parte adesso, non nel passato');
});

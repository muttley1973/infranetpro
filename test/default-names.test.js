'use strict';
// I nomi che l'app dà da sola a un apparato appena trascinato: CODICE-NN (SW-01, RTR-01, PDU-02), come le prese (WA-01).
// Prima erano «Switch 1», «Stanza 1»: con lo spazio e le minuscole, cioè proprio quello che la regola dei nomi della Guida vieta.
const test = require('node:test');
const assert = require('node:assert/strict');
const { nextDefaultName, DEFAULT_NAME_PREFIX } = require('../lib/default-names.js');
const { TYPES } = require('../lib/type-catalog.js');

const RULE = /^[A-Z0-9]+(-[A-Z0-9]+)*$/;   // maiuscole, niente spazi

test('il primo apparato di un tipo è CODICE-01', () => {
  assert.equal(nextDefaultName('switch', [], 'Switch'), 'SW-01');
  assert.equal(nextDefaultName('router', [], 'Router'), 'RTR-01');
  assert.equal(nextDefaultName('room', [], 'Stanza'), 'STANZA-01');
});

test('il numero segue il PIÙ ALTO già usato, non il conteggio', () => {
  assert.equal(nextDefaultName('switch', ['SW-01', 'SW-02'], 'Switch'), 'SW-03');
  assert.equal(nextDefaultName('switch', ['SW-05'], 'Switch'), 'SW-06', 'cancellato SW-01..04: non si riparte dal conteggio');
  assert.equal(nextDefaultName('switch', ['SW-99'], 'Switch'), 'SW-100', 'oltre 99 il numero cresce, non si tronca');
});

test('un tipo non prende i numeri di un altro, e i nomi vecchi («Switch 99») non contano', () => {
  assert.equal(nextDefaultName('switch', ['RTR-07', 'FW-03'], 'Switch'), 'SW-01');
  assert.equal(nextDefaultName('switch', ['Switch 99', 'Switch 100'], 'Switch'), 'SW-01');
});

test('maiuscole e minuscole non fanno doppioni: «sw-01» occupa SW-01', () => {
  assert.equal(nextDefaultName('switch', ['sw-01'], 'Switch'), 'SW-02');
});

test('mai un nome già in uso, anche se il numero più alto lascia buchi', () => {
  const names = ['SW-02', 'SW-03', 'SW-04'];
  const n = nextDefaultName('switch', names, 'Switch');
  assert.ok(!names.includes(n));
});

test('OGNI tipo del catalogo ha un codice, e il nome che ne esce rispetta la regola', () => {
  const senza = Object.keys(TYPES).filter((k) => !DEFAULT_NAME_PREFIX[k]);
  assert.deepEqual(senza, [], 'tipi senza codice: ' + senza.join(', '));
  for (const k of Object.keys(TYPES)) {
    const n = nextDefaultName(k, [], TYPES[k].name);
    assert.match(n, RULE, k + ' → «' + n + '»');
  }
});

test('due tipi diversi non condividono il codice (SW-01 non può essere uno switch e altro)', () => {
  const visti = {};
  for (const [tipo, codice] of Object.entries(DEFAULT_NAME_PREFIX)) {
    assert.ok(!visti[codice], 'codice «' + codice + '» usato da ' + visti[codice] + ' e da ' + tipo);
    visti[codice] = tipo;
  }
});

test('un tipo sconosciuto (un modulo futuro) ricade sul vecchio «Base N», senza rompersi', () => {
  assert.equal(nextDefaultName('mistero', [], 'Mistero'), 'Mistero 1');
  assert.equal(nextDefaultName('mistero', ['Mistero 4'], 'Mistero'), 'Mistero 5');
});

test('i nomi che l\'app dava da sola per le prese restano uguali (WA-01)', () => {
  assert.equal(nextDefaultName('wallport', ['WA-01', 'WA-02'], 'Presa a muro'), 'WA-03');
});

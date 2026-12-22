'use strict';
// Le fonti del backup degli apparati: un contratto, e chi non lo rispetta non entra.
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../server/device-backup-providers');

beforeEach(() => P._reset());
const good = (o) => Object.assign({ id: 'semaphore', label: 'Ansible (Semaphore)', tier: 'free', methods: ['ansible'], capabilities: { observe: true }, observe: async () => [] }, o || {});

test('una fonte valida si registra, si trova, si descrive senza funzioni né segreti', () => {
  assert.equal(P.register(good({ capabilities: { observe: true, run: true }, run: async () => ({}), test: async () => ({ ok: true }) })), true);
  assert.equal(P.get('semaphore').id, 'semaphore');
  assert.equal(P.get('altra'), null);
  const d = P.describe();
  assert.deepEqual(d, [{ id: 'semaphore', label: 'Ansible (Semaphore)', tier: 'free', methods: ['ansible'], capabilities: { observe: true, run: true } }]);
  assert.equal(Object.values(d[0]).some((v) => typeof v === 'function'), false);
});

test('chi non rispetta il contratto non entra, e dice perché', () => {
  const bad = [
    [null, /oggetto/], ['x', /oggetto/],
    [good({ id: 'Semaphore' }), /id/], [good({ id: '' }), /id/], [good({ id: '1abc' }), /id/], [good({ id: 'a'.repeat(40) }), /id/],
    [good({ tier: 'gold' }), /tier/], [good({ tier: undefined }), /tier/],
    [good({ label: '' }), /label/], [good({ label: 5 }), /label/],
    [good({ methods: [] }), /methods/], [good({ methods: 'ansible' }), /methods/], [good({ methods: ['An sible'] }), /methods/],
    [good({ capabilities: {} }), /almeno una/], [good({ capabilities: { fly: true }, observe: undefined }), /sconosciuta/],
    [good({ capabilities: { observe: true, run: true } }), /run ma non ha la funzione/],
    [good({ run: async () => ({}) }), /run ma non lo dichiara/],
    [good({ test: 'si' }), /test/],
  ];
  for (const [p, re] of bad) assert.throws(() => P.register(p), re, JSON.stringify(p && p.id) + ' ' + re);
  assert.deepEqual(P.all(), [], 'nessuna è entrata');
});

test('un id non si registra due volte (un modulo non può prendere il posto di una fonte del nucleo)', () => {
  P.register(good());
  assert.throws(() => P.register(good({ label: 'Altra' })), /gia' registrato/);
  assert.equal(P.get('semaphore').label, 'Ansible (Semaphore)');
});

test('la fonte registrata è congelata: nessuno la cambia da fuori', () => {
  P.register(good());
  const p = P.get('semaphore');
  assert.throws(() => { 'use strict'; p.tier = 'module'; }, TypeError);
  assert.throws(() => { 'use strict'; p.capabilities.run = true; }, TypeError);
});

test('le configurazioni le dà un lettore solo; senza lettore non c\'è niente', () => {
  assert.equal(P.configOf('semaphore'), null);
  P.setConfigReader((id) => (id === 'semaphore' ? { url: 'http://x' } : null));
  assert.deepEqual(P.configOf('semaphore'), { url: 'http://x' });
  assert.equal(P.configOf('altra'), null);
  P.setConfigReader('non una funzione');
  assert.equal(P.configOf('semaphore'), null);
});

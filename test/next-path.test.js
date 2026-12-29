'use strict';
// Dove si torna dopo l'accesso: solo una pagina di questa installazione (lib/next-path.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { safeNextPath } = require('../lib/next-path.js');

test('next: le pagine di InfraNet passano, con i loro parametri', () => {
  for (const ok of ['/', '/?da=qr', '/m', '/m?x=1', '/q/7km2x9pa', '/q/cavo?x=1&y=2', '/manual/it', '/q/A%20B']) assert.equal(safeNextPath(ok), ok, ok);
});

test('next: niente che porti altrove, né la pagina di accesso o le API', () => {
  const bad = ['https://example.com', '//example.com', '/\\example.com', '/\t/example.com', 'q/abc', '', '/a b', '/a"><script>', "/a'", '/a;b',
    '/login', '/login?next=/x', '/login.html', '/api/projects', '/netmapper.html', '/mx', '/phone.js', '/favicon.ico', '/q/' + 'a'.repeat(600), null, undefined, 7, ['/q/a']];
  for (const v of bad) assert.equal(safeNextPath(v), '/', JSON.stringify(v));
});

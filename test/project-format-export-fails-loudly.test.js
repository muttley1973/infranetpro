'use strict';
// ============================================================
// L'export portatile non produce un backup VUOTO senza dirlo
// ============================================================
// `_clone` copiava lo stato con JSON.parse(JSON.stringify(...)) e, se la copia falliva (un
// BigInt, un riferimento circolare), restituiva `{}` zitto zitto: `createPortableProjectExport`
// dava `{"state":{}}` e `exportJSON` scaricava un file chiamato «backup» che non conteneva
// niente. Un backup sbagliato e' peggio di nessun backup: chi lo scarica crede di averlo.
// Ora la copia che non riesce SOLLEVA un errore, e `exportJSON` lo dice con un avviso.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPortableProjectExport, sanitizePortableState } = require('../lib/project-format.js');

test('uno stato con un BigInt non diventa un export vuoto: solleva un errore con un codice stabile', () => {
  const stato = { nodes: [{ id: 'a', big: 10n }], links: [], racks: [] };
  assert.throws(() => createPortableProjectExport(stato, {}), (e) => e.code === 'STATE_NOT_SERIALIZABLE');
});

test('lo stesso per un riferimento circolare', () => {
  const stato = { nodes: [], links: [], racks: [] };
  stato.self = stato;
  assert.throws(() => sanitizePortableState(stato), (e) => e.code === 'STATE_NOT_SERIALIZABLE');
});

test('uno stato normale esce come prima, e un valore non-oggetto resta `{}` (non e\' un errore di copia)', () => {
  const ok = createPortableProjectExport({ nodes: [{ id: 'a' }], links: [], racks: [] }, {});
  assert.equal(ok.state.nodes.length, 1);
  assert.deepEqual(sanitizePortableState(null), {});
});

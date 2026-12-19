'use strict';
// Un indirizzo di gestione scritto con utente e password («https://admin:segreto@10.0.0.1») non esce verso chi non e' amministratore,
// ne' nell'export; e un tecnico che salva non lo perde. Collaudo 2.20.0 (noto da prima: D-13).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');

process.env.INFRANET_PROJECTS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'infranet-mgmturl-'));
const { _redactSnmpSecrets } = require('../server/routes/projects');
const { keepSecrets } = require('../server/secret-keep');
const { sanitizePortableState } = require('../lib/project-format');

const URL = 'https://admin:segreto@10.0.0.1:8443/ui';
const stato = () => ({ nodes: [{ id: 'n1', mgmtUrl: URL, vms: [{ id: 'v1', mgmtUrl: URL }] }, { id: 'n2', mgmtUrl: 'https://10.0.0.2/' }] });

test('la vista di chi non e\' amministratore non porta utente e password nell\'indirizzo', () => {
  const p = _redactSnmpSecrets({ state: stato() });
  assert.equal(p.state.nodes[0].mgmtUrl, 'https://10.0.0.1:8443/ui');
  assert.equal(p.state.nodes[0].vms[0].mgmtUrl, 'https://10.0.0.1:8443/ui');
  assert.equal(p.state.nodes[1].mgmtUrl, 'https://10.0.0.2/', 'un indirizzo senza credenziali resta');
});

test('il tecnico che salva quello che ha ricevuto non le perde; se cambia indirizzo, vale il suo', () => {
  const vista = _redactSnmpSecrets({ state: stato() }).state;
  const salvato = keepSecrets(stato(), vista);
  assert.equal(salvato.nodes[0].mgmtUrl, URL);
  assert.equal(salvato.nodes[0].vms[0].mgmtUrl, URL);
  const altro = stato(); altro.nodes[0].mgmtUrl = 'https://10.0.0.9/';
  assert.equal(keepSecrets(stato(), altro).nodes[0].mgmtUrl, 'https://10.0.0.9/');
});

test('l\'export portatile non le porta', () => {
  const out = sanitizePortableState(stato());
  assert.ok(!JSON.stringify(out).includes('segreto'), 'nessuna password nel file esportato');
  assert.equal(out.nodes[0].mgmtUrl, 'https://10.0.0.1:8443/ui');
});

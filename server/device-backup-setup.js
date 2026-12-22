'use strict';
// ============================================================
//  server/device-backup-setup.js — il nucleo registra le fonti GRATUITE dei backup degli apparati e dice dove sta la configurazione di ciascuna.
//  Le fonti a pagamento le registra un modulo (`ctx.registerProvider('device-backup', …)` in server.js). Qui si chiama una volta sola, all'avvio.
// ============================================================
const providers = require('./device-backup-providers');
const folder = require('./device-backup-folder');
const settings = require('./settings-store');

let _done = false;

function init() {
  if (_done) return;
  _done = true;
  providers.register(folder.provider);
  providers.setConfigReader((id) => {
    if (id === 'folder') { const p = settings.getDeviceBackupFolder(); return p ? { path: p } : null; }
    return null;
  });
}

/** Solo per i test. */
function _reset() { _done = false; }

module.exports = { init, _reset };

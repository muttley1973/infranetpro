'use strict';
// ============================================================
//  Lavoro MANUALE in corso sul server — cosi' il giro automatico non gli si sovrappone
// ============================================================
// Il giro automatico non fa mai due sweep insieme, e non si mette sopra a una lettura o a una scoperta che una PERSONA (o il monitoraggio del
// browser) ha avviato: per un sistema di rilevamento intrusioni due raffiche dallo stesso indirizzo sono la firma di una scansione (anti-IDS).
// Questo contatore conta le richieste «di rete» ancora aperte; il giro automatico NON passa da HTTP, quindi non conta se stesso.
let _open = 0;

function track(req, res, next) {
  _open++;
  let done = false;
  const end = () => { if (!done) { done = true; _open--; } };
  res.on('finish', end);
  res.on('close', end);
  next();
}

// Le rotte che parlano con la rete degli apparati (tutte solo admin). Elenco ESPLICITO: una rotta nuova che scansiona va aggiunta qui.
const NETWORK_PATHS = ['/api/poll', '/api/poll-power', '/api/poll-port', '/api/poll-health', '/api/wake', '/api/reachability',
  '/api/discover', '/api/topology', '/api/discover/topology', '/api/dhcp-leases'];

module.exports = { track, count: () => _open, NETWORK_PATHS };

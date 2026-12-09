'use strict';
// ============================================================================
// Un agente che resta SORDO dopo le letture in parallelo si legge in serie (e la lettura arriva completa)
// ============================================================================
// Il caso (09/12/2026, firewall Juniper vSRX, Junos 12.1X47, sul banco): una tabella che l'agente non ha (802.3ad) non risponde «non esiste»,
// resta MUTA, e finche' l'agente ci sta sopra non risponde a nient'altro, nemmeno a sysName. Con quattro walk insieme e i ritentativi le richieste
// mute si accodavano: la lettura tornava con 0 interfacce in 25 s (o «host irraggiungibile»), mentre una walk alla volta dava le 4 porte giuste.
//   · dopo un gruppo in parallelo andato TUTTO in timeout si chiede sysName da solo: se risponde sono famiglie mute di un agente sano (un GS1900
//     tace sulle MIB che non ha ma intanto risponde al resto) e non cambia niente;
//   · se non risponde si aspetta che torni: se torna, la sessione legge una walk alla volta, senza ritentare, con un budget nuovo, e l'indirizzo
//     si ricorda — le sessioni dopo partono gia' in serie;
//   · se non torna (caduto davvero) resta il parziale, e l'indirizzo NON viene ricordato;
//   · sysName viaggia da solo: il test di raggiungibilita' non dipende da cio' che gli viaggia accanto.
// L'agente finto qui sotto serve UNA richiesta per volta, come quello vero: una base muta lo tiene occupato per un po', e cio' che arriva
// intanto si perde.
const test = require('node:test');
const assert = require('node:assert/strict');
const I = require('../drivers/snmp.js')._internals;
const { OID, walkSession, walkNeighbors, N_OID, LAG_BASES, _seqAgents, _isSeqAgent, _runWalks } = I;

const B = (s) => Buffer.from(s, 'utf8');
const timedOut = () => { const e = new Error('Request timed out'); e.name = 'RequestTimedOutError'; return e; };

/**
 * Un agente a coda singola. `mute`: basi a cui non risponde mai E che lo tengono occupato: dopo una richiesta muta perde le `sordoPer` richieste
 * successive (qualunque siano). A CONTEGGIO e non a tempo, cosi' la prova non dipende dal carico della macchina. `sordoPer: 0` = un agente sano
 * che tace solo sulle sue famiglie mute. `timeoutMs` = quanto aspetta il client. `tabelle`: base → righe [{idx, value}].
 * @returns {{subtree: function, log: string[], maxInVolo: number}}
 */
function agenteACodaSingola({ mute = [], sordoPer = 6, timeoutMs = 5, tabelle = {}, morto = () => false } = {}) {
  let sordo = 0, inFlight = 0;
  const s = {
    log: [], maxInVolo: 0,
    subtree(base, maxReps, feedCb, doneCb) {
      s.log.push(base);
      inFlight++; s.maxInVolo = Math.max(s.maxInVolo, inFlight);
      const fine = (err, rows) => { inFlight--; if (!err && rows) feedCb(rows); doneCb(err || null); };
      if (mute.includes(base)) { sordo = sordoPer; return void setTimeout(() => fine(timedOut()), timeoutMs); }   // muta: e lo tiene occupato
      if (morto() || sordo > 0) { sordo--; return void setTimeout(() => fine(timedOut()), timeoutMs); }            // occupato (o caduto): la richiesta si perde
      const rows = (tabelle[base] || []).map(r => ({ oid: `${base}.${r.idx}`, value: r.value }));
      setImmediate(() => fine(null, rows));
    },
  };
  return s;
}
const TABELLE = {
  [OID.sysName]: [{ idx: 0, value: B('FW-1') }],
  [OID.sysObjectID]: [{ idx: 0, value: '1.3.6.1.4.1.2636.1.1.1.2.96' }],
  [OID.ifDescr]: [1, 2, 3, 4].map(i => ({ idx: i, value: B(`ge-0/0/${i - 1}`) })),
  [OID.ifType]: [1, 2, 3, 4].map(i => ({ idx: i, value: 6 })),
};
const MUTE_LAG = LAG_BASES.slice(1);   // le tabelle 802.3ad (la prima di LAG_BASES e' ifStack, che l'agente ha)
const nIf = (vbs) => Object.keys(vbs).filter(k => k.startsWith(OID.ifDescr + '.')).length;
const conChiave = (s, k) => { s.__agentKey = k; if (_isSeqAgent(k)) s.__seqWalk = true; return s; };

test('agente a coda singola con una famiglia muta: la lettura passa in serie e arriva COMPLETA (prima: 0 interfacce)', async () => {
  _seqAgents.clear();
  const s = conChiave(agenteACodaSingola({ mute: MUTE_LAG, tabelle: TABELLE }), 'fw-sordo:161');
  const vbs = await walkSession(s, { deadline: Date.now() + 20000 });
  assert.equal(nIf(vbs), 4, 'le quattro interfacce ci sono');
  assert.equal(s.__seqWalk, true, 'la sessione e\' passata in serie');
  assert.ok(_isSeqAgent('fw-sordo:161'), 'l\'indirizzo e\' ricordato');
  assert.ok(!vbs.__failedBases.has(OID.ifDescr) && !vbs.__failedBases.has(OID.ifType), 'le tabelle delle interfacce non sono segnate come tagliate');
  assert.ok(MUTE_LAG.some(b => vbs.__failedBases.has(b)), 'la famiglia davvero muta resta segnata');
});

test('la sessione DOPO, sullo stesso indirizzo, parte gia\' in serie: mai due walk insieme', async () => {
  // (la memoria e' quella lasciata dal test sopra)
  const s = conChiave(agenteACodaSingola({ mute: MUTE_LAG, tabelle: TABELLE }), 'fw-sordo:161');
  assert.equal(s.__seqWalk, true);
  const vbs = await walkSession(s, { deadline: Date.now() + 20000 });
  assert.equal(s.maxInVolo, 1, 'una richiesta per volta dall\'inizio');
  assert.equal(nIf(vbs), 4);
});

test('in serie non si ritenta: una base muta costa UN passaggio (ogni ritentativo riblocca l\'agente)', async () => {
  const s = agenteACodaSingola({ mute: MUTE_LAG, tabelle: TABELLE });
  s.__seqWalk = true;
  await _runWalks(s, [MUTE_LAG[0]], {}, 'T', 4, {});
  assert.equal(s.log.filter(b => b === MUTE_LAG[0]).length, 1);
});

test('agente SANO con famiglie mute (risponde al resto mentre tace): resta in parallelo e NON viene ricordato', async () => {
  _seqAgents.clear();
  // muto sulle 802.3ad ma mai «occupato»
  const s = conChiave(agenteACodaSingola({ mute: LAG_BASES, sordoPer: 0, tabelle: TABELLE }), 'sw-sano:161');
  const vbs = await walkSession(s, { deadline: Date.now() + 20000 });
  assert.equal(nIf(vbs), 4);
  assert.ok(!s.__seqWalk, 'nessun passaggio in serie');
  assert.ok(!_isSeqAgent('sw-sano:161'));
  assert.ok(s.maxInVolo > 1, 'le walk viaggiano ancora insieme');
  assert.ok(s.log.filter(b => b === LAG_BASES[0]).length >= 2, 'l\'agente risponde ancora: i ritentativi restano quelli di sempre');
});

test('apparato CADUTO a meta\' lettura: non torna, resta il parziale e l\'indirizzo non viene ricordato', async () => {
  _seqAgents.clear();
  let viste = 0;
  // risponde a sysName e alla prima ondata, poi sparisce
  const s = conChiave(agenteACodaSingola({ tabelle: TABELLE, morto: () => viste > 6 }), 'caduto:161');
  const vera = s.subtree; s.subtree = (...a) => { viste++; return vera(...a); };
  const vbs = await walkSession(s, { deadline: Date.now() + 20000 });
  assert.ok(!_isSeqAgent('caduto:161'), 'un apparato caduto non e\' un agente «in serie»');
  assert.ok(!s.__seqWalk);
  assert.ok(vbs.__failedBases.size > 0, 'cio\' che non e\' stato letto e\' segnato');
  assert.ok(vbs.__failedBases.has(OID.ifDescr), 'comprese le tabelle delle ondate mai partite');
  // Dopo la prova «sordo o caduto?» non parte piu' niente: le ondate dopo non ripagano il loro giro di timeout su un apparato che non c'e' piu'.
  // Le 6 richieste a buon fine, il gruppo in cui cade coi suoi ritentativi (non e' ancora «tutto in timeout»: una aveva risposto), il gruppo
  // dopo (tutto in timeout), una richiesta del nome e le 3 attese: una ventina. Senza lo stop, le due ondate dopo ne aggiungevano altrettante.
  assert.equal(s.__gone, true);
  assert.ok(s.log.length <= 20, `richieste in tutto: ${s.log.length} (attese al piu' 20)`);
  const prima = s.log.length;
  await _runWalks(s, [OID.ifDescr, OID.ifType], {}, 'T', 4, {});
  assert.equal(s.log.length, prima, 'e nemmeno i passaggi successivi della stessa sessione');
});

test('sysName viaggia da solo: e\' la prima richiesta e nient\'altro parte finche\' non ha risposto', async () => {
  _seqAgents.clear();
  const s = agenteACodaSingola({ tabelle: TABELLE });
  let soloAllInizio = true;
  const vera = s.subtree;
  s.subtree = (base, ...a) => { if (s.log.length === 0 && base !== OID.sysName) soloAllInizio = false; const r = vera(base, ...a); if (s.log.length === 1 && s.maxInVolo > 1) soloAllInizio = false; return r; };
  await walkSession(s, { deadline: Date.now() + 20000 });
  assert.equal(s.log[0], OID.sysName);
  assert.notEqual(s.log[1], OID.sysName);
  assert.ok(soloAllInizio);
  assert.equal(s.log.filter(b => b === OID.sysObjectID).length, 1, 'sysObjectID si legge una volta, nell\'ondata dopo');
});

test('un host che non risponde a sysName resta «irraggiungibile», senza altre richieste', async () => {
  const s = agenteACodaSingola({ tabelle: TABELLE, morto: () => true });
  await assert.rejects(() => walkSession(s, { deadline: Date.now() + 20000 }), /irraggiungibile/);
  assert.ok(s.log.every(b => b === OID.sysName), 'dopo sysName non si chiede altro');
});

test('walkNeighbors: stesso agente a coda singola — i vicini si rileggono in serie invece di sparire', async () => {
  _seqAgents.clear();
  const muteN = [N_OID.cdpDeviceId].filter(Boolean);
  const tab = {
    [N_OID.sysName]: [{ idx: 0, value: B('FW-1') }],
    [N_OID.ifDescr]: [{ idx: 1, value: B('ge-0/0/0') }],
    [N_OID.ifType]: [{ idx: 1, value: 6 }],
  };
  // muto (e bloccato) su tutta la LLDP: le prime basi dell'ondata dopo ifDescr/ifType
  const lldp = I.NEIGHBOR_OIDS.filter(b => b.startsWith('1.0.8802.'));
  const s = conChiave(agenteACodaSingola({ mute: lldp.concat(muteN), tabelle: tab }), 'fw-vicini:161');
  const vbs = await walkNeighbors(s, { deadline: Date.now() + 20000 });
  assert.ok(Object.keys(vbs).some(k => k.startsWith(N_OID.ifDescr + '.')), 'ifDescr c\'e\' (serve a dare un nome alla porta locale)');
  assert.ok(Object.keys(vbs).some(k => k.startsWith(N_OID.sysName + '.')));
});

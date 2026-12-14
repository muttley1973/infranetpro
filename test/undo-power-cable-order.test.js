'use strict';
// ============================================================
// L'ordine della foto per annulla nei due gesti del cavo di alimentazione dal retro del rack
// ============================================================
// La convenzione e' pushHistory() PRIMA di modificare (src/app-history.js). removePowerCable chiamava _ensurePduOutletEntry — che puo'
// CREARE `powerOutlets` sul PDU — prima di fotografare: annullare lasciava il PDU con le prese materializzate. connectPowerInlet
// fotografava e poi scopriva che la presa non si poteva scrivere: un passo vuoto nella storia. I due gesti sono esportati ma non
// raggiungibili da un controllo con data-act (partono dal puntatore sul disegno), quindi qui si legge l'ORDINE nel sorgente; il
// comportamento delle altre sette azioni e' provato dal gesto vero in test/e2e/undo-structure.test.js.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'app-properties-node-devices.js'), 'utf8');
const body = (name) => {
  const a = src.indexOf('export function ' + name + '(');
  assert.ok(a >= 0, name + ' c\'e\' ancora');
  const b = src.indexOf('\n}\n', a);
  return src.slice(a, b);
};

test('removePowerCable: la foto per annulla viene PRIMA di ogni scrittura sul PDU', () => {
  const f = body('removePowerCable');
  const foto = f.indexOf('pushHistory()');
  assert.ok(foto > 0, 'fotografa');
  assert.ok(f.indexOf('_ensurePduOutletEntry(') > foto, '_ensurePduOutletEntry puo\' creare powerOutlets: dopo la foto');
  assert.ok(f.indexOf('delete outlet.connectionOvr') > foto);
});

test('connectPowerInlet: se la presa non si puo\' scrivere si esce PRIMA di fotografare (nessun passo vuoto)', () => {
  const f = body('connectPowerInlet');
  const guardia = f.indexOf('_canEnsurePduOutlet(holder, outletIndex)');
  const foto = f.indexOf('pushHistory()');
  assert.ok(guardia > 0, 'controlla la presa prima');
  assert.ok(foto > guardia, 'e solo poi fotografa');
});

test('una sola definizione della guardia della presa: la usano _ensurePduOutletEntry e chi fotografa prima', () => {
  const g = src.indexOf('function _canEnsurePduOutlet(');
  assert.ok(g > 0);
  const e = src.slice(src.indexOf('function _ensurePduOutletEntry('), src.indexOf('function _pduConnectionRerender'));
  assert.match(e, /_canEnsurePduOutlet\(n, index\)/);
});

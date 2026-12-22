'use strict';
// ============================================================
//  server/notify-scheduler.js — il metronomo delle notifiche: ogni minuto chiede alla coda se è ora di mandare (server/notify-queue.js).
//  Parte con il server (server.js, a porta aperta) e non lo tiene vivo (`unref`). Un errore qui non ferma niente: finisce nella console,
//  senza dati (il codice, mai un segreto). Un giro non riparte se il precedente non è finito.
// ============================================================
const queue = require('./notify-queue');
const deadlines = require('./deadlines-store');
const rules = require('../lib/notify-rules');
const deviceBackupSync = require('./device-backup-sync');

/** Le scadenze che hanno raggiunto una soglia diventano UN evento in coda. */
function checkDeadlines(now) {
  const due = deadlines.takeDue(now);
  const lang = /^en/i.test(process.env.LANG || process.env.LANGUAGE || '') ? 'en' : 'it';
  const e = rules.deadlineEvent(Object.assign({ at: now }, due), lang);
  if (e) queue.enqueueEvent(e, now);
  return due;
}

const EVERY_MS = 60 * 1000;
let _timer = null;

async function _run() {
  try { checkDeadlines(Date.now()); } catch (e) { console.warn('  [scadenze] controllo non riuscito:', e && e.code ? e.code : 'errore'); }
  try { await deviceBackupSync.syncIfDue(Date.now()); } catch (e) { console.warn('  [backup apparati] lettura non riuscita:', e && e.code ? e.code : 'errore'); }
  try { await queue.tick(); } catch (e) { console.warn('  [notifiche] giro non riuscito:', e && e.code ? e.code : 'errore'); }
}

function start(everyMs) {
  if (_timer) return;
  _timer = setInterval(_run, everyMs || EVERY_MS);
  if (_timer.unref) _timer.unref();
}

function stop() { if (_timer) { clearInterval(_timer); _timer = null; } }

module.exports = { start, stop, checkDeadlines, EVERY_MS };

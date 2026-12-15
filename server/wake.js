'use strict';
// ============================================================
// «Sveglia gli endpoint silenziosi»: il giro di ping che fa entrare nella tabella dello switch il MAC di chi non parla
// ============================================================
// Il client lo chiama ogni ~2 s durante un Sync (v. `_wakeQuietEndpoints`, src/app-snmp.js). Due difetti stavano QUI, sul server:
//   · se il client smetteva di aspettare (scadenza a 30 s, Sync finito) il server andava avanti fino all'ultimo gruppo di ping;
//   · un nuovo giro partiva mentre il precedente girava ancora: i giri si SOMMAVANO — piu' ping insieme sulla stessa rete, la firma che il
//     Sync discreto vuole evitare.
// Ora un solo giro alla volta (chi arriva mentre un altro gira riceve `busy` e non manda niente) e il giro si ferma fra un gruppo e il successivo
// quando chi l'ha chiesto se n'e' andato. La sonda arriva da fuori, cosi' la prova non tocca la rete.
/** @param {(ip:string)=>Promise<unknown>} ping  @param {number} batch quanti indirizzi per gruppo */
function createWakeRunner(ping, batch) {
  let busy = false;
  /** @param {string[]} ips @param {() => boolean} [gone] vero quando chi ha chiesto il giro non c'e' piu' */
  return async function wake(ips, gone) {
    if (busy) return { busy: true, count: 0, stopped: false };
    busy = true;
    let count = 0, stopped = false;
    try {
      for (let i = 0; i < ips.length; i += batch) {
        if (gone && gone()) { stopped = true; break; }
        const group = ips.slice(i, i + batch);
        await Promise.all(group.map((ip) => Promise.resolve().then(() => ping(ip)).catch(() => null)));
        count += group.length;
      }
      return { busy: false, count, stopped };
    } finally { busy = false; }
  };
}
module.exports = { createWakeRunner };

'use strict';
// ============================================================
// WIFI-STATIONS — chi è associato a quale radio, dalle tabelle client.
//
// SNMP non ha una tabella client standard: ogni produttore pubblica la propria nel suo MIB. Qui c'è UNA
// lettura sola, e per ogni produttore una riga di DATI che dice dove stanno le colonne. Un produttore
// nuovo = una riga, niente codice. Le tabelle si interrogano solo se l'apparato dichiara quel produttore
// (sysObjectID): una tabella che non ha, certi agenti non la rifiutano, tacciono.
// ============================================================

// `mac`: numero di colonna, oppure 'index-first' / 'index-last' (i 6 numeri in testa o in coda all'indice).
// `scan`: la colonna da percorrere quando il MAC sta nell'indice.
// `ap` (controller): colonna del MAC radio dell'AP nella riga del client, e la tabella degli AP indicizzata
// da quel MAC (nome e MAC ethernet). `apIp`: colonna con l'IP dell'AP, quando la riga del client dice quello:
// l'AP e' allora la riga della tabella AP con lo stesso IP.
const STATION_TABLES = [
  { id: 'airespace', enterprises: [9, 14179], entry: '1.3.6.1.4.1.14179.2.1.4.1', mac: 1, apMac: 4,
    ap: { entry: '1.3.6.1.4.1.14179.2.2.1.1', name: 3, ethMac: 33 } },
  { id: 'aruba-instant', enterprises: [14823], entry: '1.3.6.1.4.1.14823.2.3.3.1.2.4.1', mac: 1, apIp: 4,
    ap: { entry: '1.3.6.1.4.1.14823.2.3.3.1.2.1.1', name: 2, ethMac: 1, ip: 3 } },
  { id: 'mikrotik', enterprises: [14988], entry: '1.3.6.1.4.1.14988.1.1.1.2.1', mac: 'index-first', scan: 3 },
  { id: 'airos', enterprises: [41112, 10002], entry: '1.3.6.1.4.1.41112.1.4.7.1', mac: 'index-last', scan: 17 },
];

function tablesFor(sysObjectId) {
  const m = /^\.?1\.3\.6\.1\.4\.1\.(\d+)(\.|$)/.exec(String(sysObjectId || ''));
  return m ? STATION_TABLES.filter(t => t.enterprises.includes(Number(m[1]))) : [];
}

// Le colonne da chiedere all'apparato: niente di più.
function stationOids(sysObjectId) {
  const out = [];
  for (const t of tablesFor(sysObjectId)) {
    out.push(`${t.entry}.${typeof t.mac === 'number' ? t.mac : t.scan}`);
    if (t.apMac) out.push(`${t.entry}.${t.apMac}`);
    if (t.apIp) out.push(`${t.entry}.${t.apIp}`, `${t.ap.entry}.${t.ap.ip}`);
    if (t.ap) out.push(`${t.ap.entry}.${t.ap.name}`, `${t.ap.entry}.${t.ap.ethMac}`);
  }
  return out;
}

const hex = bytes => Array.from(bytes, b => Number(b).toString(16).padStart(2, '0')).join(':');
const macOf = v => (v && typeof v !== 'string' && v.length === 6 ? hex(v) : '');
// un client è un indirizzo unicast non nullo
const unicast = m => !!m && m !== '00:00:00:00:00:00' && !(parseInt(m.slice(0, 2), 16) & 1);

function column(vbs, base) {
  const out = new Map();
  for (const [oid, val] of Object.entries(vbs)) {
    if (oid.startsWith(base + '.')) out.set(oid.slice(base.length + 1), val);
  }
  return out;
}

/**
 * @param {Object<string, *>} vbs  oid → valore (Buffer per le stringhe)
 * @returns {{mac: string, apIp?: string, apMac?: string, apEthMac?: string, apName?: string}[]}
 */
function readStations(vbs) {
  const out = new Map();
  for (const t of STATION_TABLES) {
    const col = typeof t.mac === 'number' ? t.mac : t.scan;
    const rows = column(vbs, `${t.entry}.${col}`);
    if (!rows.size) continue;
    const apMacs = t.apMac ? column(vbs, `${t.entry}.${t.apMac}`) : null;
    const apNames = t.ap ? column(vbs, `${t.ap.entry}.${t.ap.name}`) : null;
    const apEth = t.ap ? column(vbs, `${t.ap.entry}.${t.ap.ethMac}`) : null;
    const apIps = t.apIp ? column(vbs, `${t.entry}.${t.apIp}`) : null;
    const apByIp = new Map(t.apIp ? [...column(vbs, `${t.ap.entry}.${t.ap.ip}`)].map(([k, v]) => [String(v), k]) : []);
    const nameAt = key => (apNames && apNames.get(key) != null ? String(apNames.get(key)).replace(/\0+$/, '').trim() : '');
    for (const [idx, val] of rows) {
      let mac;
      if (typeof t.mac === 'number') mac = macOf(val);
      else {
        const p = idx.split('.');
        mac = p.length < 6 ? '' : hex(t.mac === 'index-first' ? p.slice(0, 6) : p.slice(-6));
      }
      if (!unicast(mac) || out.has(mac)) continue;
      const st = { mac };
      const apMac = apMacs ? macOf(apMacs.get(idx)) : '';
      if (apMac) {
        st.apMac = apMac;
        const key = apMac.split(':').map(h => parseInt(h, 16)).join('.');
        const eth = apEth ? macOf(apEth.get(key)) : '';
        const name = nameAt(key);
        if (eth) st.apEthMac = eth;
        if (name) st.apName = name;
      }
      const ip = apIps && apIps.get(idx) != null ? String(apIps.get(idx)) : '';
      if (ip && ip !== '0.0.0.0') {
        st.apIp = ip;
        const key = apByIp.get(ip);
        const eth = key != null && apEth ? macOf(apEth.get(key)) : '';
        if (eth) st.apEthMac = eth;
        if (key != null && nameAt(key)) st.apName = nameAt(key);
      }
      out.set(mac, st);
    }
  }
  return [...out.values()];
}

module.exports = { STATION_TABLES, stationOids, readStations };

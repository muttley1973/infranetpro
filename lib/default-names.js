// NOMI DI DEFAULT — come si chiama un apparato appena trascinato dalla libreria.
//
// Prima l'app scriveva «Switch 1», «Stanza 1»: lettere minuscole e uno spazio. La regola dei nomi che la Guida
// consiglia (maiuscole, niente spazi, numeri a due cifre: SW-CED-01) era contraddetta dall'app stessa, e ogni
// nome andava rifatto a mano. Ora il nome nasce già nella forma giusta: CODICE-NN (SW-01, RTR-01, PDU-02),
// come facevano già le prese a muro (WA-01). La sede e il locale (SW-CED-01) li aggiunge chi conosce il posto.
//
// Il numero è il PIÙ ALTO già usato per quel codice + 1, non il conteggio: cancellando SW-01 il successivo
// non ripropone un nome già in uso. I nomi vecchi («Switch 99») non contano: non sono nella forma CODICE-NN.
// Un tipo senza codice (un modulo futuro) ricade sul vecchio «Base N»: meglio un nome brutto che nessun nome.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Un codice per tipo, tutti diversi (lo tiene un test): MAIUSCOLO, senza spazi.
  const DEFAULT_NAME_PREFIX = {
    // planimetria
    wallport: 'WA', printer: 'PRN', ap: 'AP', webcam: 'CAM', voip: 'TEL', pc: 'PC', mobile: 'MOB', iot: 'IOT',
    tv: 'TV', customfloor: 'EP', homelab: 'LAB', nasdesktop: 'NASD', projector: 'PRJ', badgereader: 'BR',
    doorctrl: 'DOOR', panelboard: 'QEL', storey: 'PIANO', room: 'STANZA',
    // passivi del rack
    patchpanel: 'PP', fiberdrawer: 'FD', blankpanel: 'BP', cablemanager: 'CM', custompassive: 'PAS', shelf: 'SHF',
    // apparati del rack
    switch: 'SW', router: 'RTR', firewall: 'FW', server: 'SRV', hypervisor: 'HV', nas: 'NAS', kvm: 'KVM',
    pbx: 'PBX', consolesvr: 'CON', wlanctrl: 'WLC', nvr: 'NVR', sdwan: 'SDW', vpncon: 'VPN', customrack: 'DEV',
    ups: 'UPS', pdu: 'PDU', ats: 'ATS', mediaconv: 'MC',
  };

  const _esc = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /**
   * Il prossimo nome libero per un tipo.
   * @param {string} type    id del tipo (switch, router, room…)
   * @param {string[]} names i nomi già presenti nel progetto
   * @param {string} [fallbackBase] il nome del tipo nel catalogo: serve solo se il tipo non ha un codice
   * @returns {string} «SW-01», oppure «Base N» per un tipo senza codice
   */
  function nextDefaultName(type, names, fallbackBase) {
    const list = Array.isArray(names) ? names.map((n) => String(n == null ? '' : n)) : [];
    const code = Object.prototype.hasOwnProperty.call(DEFAULT_NAME_PREFIX, type) ? DEFAULT_NAME_PREFIX[type] : '';
    if (!code) {
      const base = String(fallbackBase || type || 'Elemento') + ' ';
      const max = list.reduce((m, n) => (n.startsWith(base) && /^\d+$/.test(n.slice(base.length)) ? Math.max(m, Number(n.slice(base.length))) : m), 0);
      return base + (max + 1);
    }
    const re = new RegExp('^' + _esc(code) + '-(\\d+)$', 'i');
    let max = 0;
    for (const n of list) { const m = re.exec(n); if (m) max = Math.max(max, Number(m[1])); }
    const taken = new Set(list.map((n) => n.toUpperCase()));
    let k = max + 1, name;
    do { name = code + '-' + String(k).padStart(2, '0'); k++; } while (taken.has(name));
    return name;
  }

  return { DEFAULT_NAME_PREFIX, nextDefaultName };
});

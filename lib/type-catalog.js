// ============================================================
// CATALOGO DEI TIPI DI DISPOSITIVO — i DATI (UMD-lite, browser + Node · puro · vendor-neutral)
// ============================================================
// Il catalogo `TYPES` stava dentro src/app-types.js, che importa app.js (pieno di DOM): il server non poteva leggerlo, e per questo
// esistono specchi scritti a mano (server/ai/context.js, lib/dcim-map.js) che devono restare d'accordo a forza di test. Qui il DATO
// sta in un posto solo: il browser lo importa da qui (src/app-types.js lo riesporta, quindi i moduli che importano `TYPES` da la' non
// cambiano) e il server lo legge per il giro automatico. Sono SOLO dati: le funzioni che usano `t()` (nome tradotto, etichetta breve)
// e il pannello frontale restano in src/app-types.js. Un test (test/type-catalog.test.js) fissa che qui non ci siano funzioni.
// Catalogo immutabile dei tipi di dispositivo. Costante: definita una volta,
// mai riassegnata → esportata come `const` (RITIRO PONTE fase 1, 2026-06-21).
// Resta pubblicata su window.TYPES (expose, in fondo) per i classic script.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const TYPES = {
      // ── Floor passivi (senza IP) ──────────────────────────────────────────────
      wallport:    { isFloor:true, isPassive:true,  passThrough:'port', name:'Presa a muro',       icon:'fa-ethernet',    ports:1 },
      // ── Floor con interfaccia IP (hasIP:true → appaiono nella discovery) ─────
      printer:     { isFloor:true, isPassive:false, hasIP:true, name:'Stampante di rete',  icon:'fa-print',      ports:1 },
      ap:          { isFloor:true, isPassive:false, hasIP:true, wifiServe:true, name:'Access Point',        icon:'fa-wifi',       ports:1 },
      webcam:      { isFloor:true, isPassive:false, hasIP:true, name:'Webcam/CCTV',         icon:'fa-video',      ports:1 },
      voip:        { isFloor:true, isPassive:false, hasIP:true, passThrough:'port', name:'Telefono VoIP',       icon:'fa-phone',      ports:1 },
      pc:          { isFloor:true, isPassive:false, hasIP:true, name:'PC / Workstation',    icon:'fa-desktop',    ports:1 },
      mobile:      { isFloor:true, isPassive:false, hasIP:true, name:'Smartphone / Tablet', icon:'fa-mobile-screen-button', ports:1, brand:'Apple' },
      iot:         { isFloor:true, isPassive:false, hasIP:true, name:'Dispositivo IoT',     icon:'fa-microchip',  ports:1 },
      tv:          { isFloor:true, isPassive:false, hasIP:true, name:'Smart TV / Media Player', icon:'fa-tv',     ports:1 },
      customfloor: { isFloor:true, isPassive:false, hasIP:true, name:'Endpoint personalizzato', icon:'fa-cube',   ports:1 },
      homelab:     { isFloor:true, isPassive:false, hasIP:true, hostsVms:true, name:'Homelab', icon:'fa-cubes', ports:1 },
      nasdesktop:  { isFloor:true, isPassive:false, hasIP:true, hostsVms:true, name:'NAS (desktop)', icon:'fa-hard-drive', ports:1, brand:'Synology' },
      projector:   { isFloor:true, isPassive:false, hasIP:true, name:'Proiettore',          icon:'fa-chalkboard', ports:1 },
      badgereader: { isFloor:true, isPassive:false, hasIP:true, name:'Lettore badge',       icon:'fa-id-card',    ports:1 },
      doorctrl:    { isFloor:true, isPassive:false, hasIP:true, name:'Door Controller',     icon:'fa-door-open',  ports:1 },
      // ── Floor passivi strutturali (catena elettrica) ─────────────────────────
      panelboard:  { isFloor:true, isPassive:true,  name:'Quadro elettrico',    icon:'fa-bolt',       ports:0 },
      // ── Rack passivi senza IP ─────────────────────────────────────────────────
      patchpanel:  { isRack:true,  isPassive:true,  passThrough:'port', name:'Patch Panel',        icon:'fa-grip',          sizeU:2, ports:24, brand:'CommScope', patchLike:true },
      // Cassetto ottico: pannello di terminazione in FIBRA, estraibile, da 19" a 1U. Ogni porta e' un
      // adattatore (un LC duplex porta due fibre), quindi 24 porte = 48 fibre. Passivo e senza marca di default.
      fiberdrawer: { isRack:true,  isPassive:true,  passThrough:'port', name:'Cassetto ottico',    icon:'fa-inbox',         sizeU:1, ports:24, brand:'', patchLike:true },
      blankpanel:  { isRack:true,  isPassive:true,  name:'Pannello vuoto',     icon:'fa-table-cells-large', sizeU:1, ports:0,  brand:''          },
      cablemanager:{ isRack:true,  isPassive:true,  name:'Passacavo',          icon:'fa-grip-lines',    sizeU:1, ports:0,  brand:''          },
      // Ripiano: passivo; sopra ci stanno apparati che restano nodi della planimetria (lib/shelf.js).
      // Elemento passivo generico: tutto cio' che sta in un rack senza corrente ne' indirizzo e non ha un tipo suo (una griglia di ventilazione, uno splitter,
      // un organizzatore, un pannello su misura). Nome, altezza in U e categoria li dichiara chi lo mette; porte 0 (si possono aggiungere dal pannello).
      custompassive:{ isRack:true, isPassive:true,  name:'Elemento passivo generico', icon:'fa-box',      sizeU:1, ports:0,  brand:''          },
      shelf:       { isRack:true,  isPassive:true,  name:'Ripiano',            icon:'fa-minus',         sizeU:1, ports:0,  brand:''          },
      // ── Rack attivi ───────────────────────────────────────────────────────────
      // ⚠️ Su questi l'indirizzo IP e' IMPLICITO e il flag `hasIP` NON c'e': marca
      // solo i tipi NON attivi che possono comunque avere un IP (UPS/PDU/ATS/media
      // converter + endpoint di pavimento). Chi deve sapere "puo' avere un IP?"
      // scrive quindi `def.isActive || def.hasIP` — il solo `hasIP` esclude tutta
      // l'infrastruttura (bug trovato il 2026-07-23 in lib/subbar-stats.js).
      //
      // ⚠️ `hostsVms` NON vuol dire «questo è un hypervisor»: vuol dire «questo SA
      // ospitare macchine virtuali». È una cosa che un apparato FA, non una cosa
      // che È — uno storage Synology/QNAP le ospita con un pacchetto (Virtual
      // Machine Manager, Virtualization Station) e resta uno storage; un server con
      // Proxmox resta un server. Per questo il flag sta anche su server/nas/
      // nasdesktop, e il TIPO di un apparato non va MAI riscritto per fare posto
      // alle sue VM (l'import lo faceva: vedi lib/dcim-map.js).
      // ⚠️ Chi deve sapere «questo nodo ospita VM davvero?» guarda il DATO
      // (`node.vms`), non questo flag: il flag dice solo a chi il pannello lo offre.
      switch:      { isRack:true,  isActive:true,   mgmtEligible:true, stackEligible:true, name:'Switch',             icon:'fa-network-wired',   sizeU:1, ports:24, brand:'Cisco'     },
      router:      { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, wifiServe:true, name:'Router',             icon:'fa-route',           sizeU:1, ports:8,  brand:'Juniper'   },
      firewall:    { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, wifiServe:true, name:'Firewall',           icon:'fa-shield-halved',   sizeU:1, ports:4,  brand:'Fortinet'  },
      server:      { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, hostsVms:true, name:'Server',             icon:'fa-server',          sizeU:2, ports:4,  brand:'Dell EMC'  },
      hypervisor:  { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, hostsVms:true, name:'Hypervisor', icon:'fa-layer-group', sizeU:2, ports:4, brand:'VMware' },
      nas:         { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, hostsVms:true, name:'Storage (SAN / RAID)', icon:'fa-database',       sizeU:2, ports:4,  brand:'Synology'  },
      kvm:         { isRack:true,  isActive:true,   mgmtEligible:true, name:'KVM Switch',         icon:'fa-keyboard',        sizeU:1, ports:8,  brand:'ATEN'      },
      pbx:         { isRack:true,  isActive:true,   mgmtEligible:true, name:'Centralino VoIP',    icon:'fa-phone-volume',    sizeU:1, ports:4,  brand:'Sangoma'   },
      consolesvr:  { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, name:'Console Server',     icon:'fa-terminal',        sizeU:1, ports:8,  brand:'Opengear'  },
      wlanctrl:    { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true,                 name:'WLAN Controller',    icon:'fa-tower-broadcast', sizeU:1, ports:4,  brand:'Cisco'     },
      nvr:         { isRack:true,  isActive:true,   mgmtEligible:true, name:'NVR / Videosorveglianza', icon:'fa-record-vinyl', sizeU:2, ports:16, brand:'Hikvision' },
      sdwan:       { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, wifiServe:true, name:'SD-WAN Edge',        icon:'fa-cloud-bolt',      sizeU:1, ports:8,  brand:'Meraki'    },
      vpncon:      { isRack:true,  isActive:true,   mgmtEligible:true, haEligible:true, name:'VPN Concentrator',   icon:'fa-user-shield',     sizeU:1, ports:4,  brand:'Cisco'     },
      customrack:  { isRack:true,  isActive:true,   mgmtEligible:true, name:'Dispositivo rack generico', icon:'fa-cube',     sizeU:1, ports:1, brand:''     },
      // ── Rack passivi MA con possibile interfaccia IP ──────────────────────────
      ups:         { isRack:true,  isPassive:true,  hasIP:true, name:'UPS',            icon:'fa-car-battery', sizeU:2, ports:1, brand:'APC'  },
      pdu:         { isRack:true,  isPassive:true,  hasIP:true, mgmtEligible:true, name:'PDU',            icon:'fa-plug',        sizeU:1, ports:1, brand:'APC'  },
      ats:         { isRack:true,  isPassive:true,  hasIP:true, name:'ATS — Transfer Switch', icon:'fa-shuffle', sizeU:1, ports:1, brand:'APC' },
      mediaconv:   { isRack:true,  isPassive:true,  hasIP:true, passThrough:'device', name:'Media Converter', icon:'fa-right-left', sizeU:1, ports:2, brand:'Moxa' },
      // ── Strutturale ───────────────────────────────────────────────────────────
      // Due contenitori disegnati, uno dentro l'altro: PIANO ⊃ STANZA ⊃ apparati.
      //
      // ⚠️ **L'id è `storey`, non `floor`, e non è pedanteria.** In questo catalogo
      // `isFloor` vuol già dire «sta sulla planimetria invece che in un rack»
      // (`placement:'floor'`), e un tipo che si chiamasse `floor` avrebbe reso
      // `TYPES.floor.isFloor` una frase che non si può leggere. È la famiglia di
      // difetti di «uplink», che qui è già costata una giornata: una parola per due
      // concetti non la vede nessun cancello.
      // ⚠️ E resta separato dal MULTIPIANO disegnato il 28/08, che è un'altra cosa:
      // là un piano è una TELA con la sua piantina (`state.floors[]`), qui è un
      // rettangolo sul foglio. Coesistono, ma la parola sarà la stessa: quando il
      // multipiano arriverà, quello si chiamerà «piantina» o «livello».
      //
      // Le proprietà sono ESATTAMENTE quelle della stanza — stesso comportamento di
      // trascinamento, ridimensionamento, blocco, colore, opacità — perché è la
      // stessa cosa a una scala più grande, e due definizioni divergerebbero.
      storey:      { isFloor:true, isPassive:false, name:'Piano', icon:'fa-layer-group',   isStructural:true, defaultColor:'#111a22' },
      room:        { isFloor:true, isPassive:false, name:'Stanza', icon:'fa-vector-square', isStructural:true, defaultColor:'#16212b' }
  };

  // Un passivo SENZA IP proprio (presa a muro, patch panel, passacavi, quadro): il MAC stampato su di lui e' del dispositivo a VALLE,
  // quindi resta fuori dall'audit di presenza. I passivi CON IP (PDU, ATS, media converter) restano verificabili.
  function isPassiveNoIpType(type) {
    const def = TYPES[type];
    return !!(def && def.isPassive && !def.hasIP);
  }

  return { TYPES, isPassiveNoIpType };
});

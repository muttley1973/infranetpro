// ============================================================
// OS ICON — risolutore PURO stringa/famiglia/TTL/guest-VM → icona (UMD-lite)
// ============================================================
// Gemella di lib/os-hint.js. Data una descrizione OS (da SNMP sysDescr, dal
// guest-OS di una VM, dal fingerprint, o dalla famiglia TTL) restituisce QUALE
// glifo mostrare e in che COLORE — col gate di confidenza:
//   - sorgente autorevole (sysDescr / manuale / fingerprint) → confident:true,
//     il colore ufficiale del brand è disponibile per i punti d'accento;
//   - solo indizio TTL (peso basso) → confident:false, il chiamante lo rende in
//     grigio (mai un logo di distro da un TTL: il TTL non distingue Ubuntu da Debian).
//   - nessun segnale → null → NESSUNA icona (niente default inventato, schema ①).
// I glifi vivono in lib/os-icon-sprite.js (<symbol id="os-<key>">); qui si emette
// solo <use href="#os-<key>">. Vendor-neutral: matching per parole-chiave su testo
// MISURATO, nessun quirk di prodotto. Condiviso browser + Node (test).
// ============================================================
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') Object.assign(window, api);
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Colori UFFICIALI dei brand (per i punti d'accento). vmware alleggerito per la
  // leggibilità su fondo scuro; hypervisor/netdev sono concetti generici → tinta neutra-tech.
  const OS_ICON_COLORS = {
    windows: '#00A4EF', linux: '#FCC624', macos: '#A2AAAD', ubuntu: '#E95420',
    debian: '#A81D33', rhel: '#EE0000', fedora: '#51A2DA', suse: '#73BA25',
    bsd: '#AB2B28', android: '#3DDC84', raspberrypi: '#C51A4A',
    vmware: '#7F9BA6', proxmox: '#E57000', nutanix: '#024DA1', unraid: '#F15A2C',
    qemu: '#FF6600', azure: '#0078D4', hypervisor: '#4EB1A6', container: '#2496ED', netdev: '#00D4FF',
    cisco: '#049FD9', fortinet: '#EE3124', mikrotik: '#A2AAAD', juniper: '#84B135', homeassistant: '#18BCF2', extreme: '#8E74E8', yealink: '#0BB28A',
    zyxel: '#A2AAAD', arista: '#A2AAAD', vyos: '#FF9B13', watchguard: '#E2231A', dahua: '#E60012', eaton: '#1074C5',
    ubiquiti: '#0559C9', meraki: '#88898D', aruba: '#FF8300', hpe: '#01A982', hp: '#0096D6', huawei: '#FF0000', dell: '#007DB8', netgear: '#A2AAAD',
    tplink: '#4ACBD6', dlink: '#A2AAAD', linksys: '#A2AAAD', asus: '#A2AAAD', draytek: '#A2AAAD', fritz: '#E2001A', nokia: '#005AFF',
    ericsson: '#0082F0', pfsense: '#A2AAAD', opnsense: '#E44A20', panos: '#F04E23', checkpoint: '#231F20', sophos: '#A2AAAD', sonicwall: '#FF791A',
    synology: '#B5B5B6', qnap: '#A2AAAD', netapp: '#0067C5', apc: '#CC1E4C', schneider: '#3DCD58', siemens: '#009999', lenovo: '#E2231A',
    supermicro: '#A2AAAD', axis: '#A2AAAD', hikvision: '#A2AAAD', grandstream: '#A2AAAD', zebra: '#A2AAAD', kyocera: '#DF0522', epson: '#A2AAAD',
    shelly: '#4495D1', tasmota: '#1FA3EC', espressif: '#E7352C', sonos: '#A2AAAD', roku: '#662D91', hue: '#0065D3',
    mint: '#87CF3E', arch: '#1793D1', alpine: '#0D597F', kali: '#367BF0', centos: '#932279', rocky: '#10B981', alma: '#0F4266', manjaro: '#35BF5C',
    artix: '#10A0CC', asahi: '#A61200', cachyos: '#00AA88', deepin: '#007CFF', devuan: '#004489', elementary: '#64BAFF', endeavouros: '#7F7FFF',
    garuda: '#8839EF', gentoo: '#54487A', kdeneon: '#34D59A', kubuntu: '#0079C1', lubuntu: '#0068C8', mxlinux: '#A2AAAD', nixos: '#5277C3',
    nobara: '#A2AAAD', openmediavault: '#5DACDF', openwrt: '#00B5E2', parrot: '#15E0ED', popos: '#48B9C7', qubes: '#3874D8', slackware: '#A2AAAD',
    solus: '#5294E2', tails: '#56347C', talos: '#FF7300', truenas: '#0095D5', ubuntumate: '#84A454', void: '#478061', xubuntu: '#0044AA',
    zorin: '#15A6F0',
  };

  // Matcher ORDINATO: le voci con collisioni note vanno PRIMA.
  //  - gli OS di rete (JunOS/RouterOS/…) prima dell'"ios" Apple e del generico;
  //  - gli hypervisor di prodotto prima di Windows (un ESXi non è un PC Windows);
  //  - le distro specifiche prima del generico "linux".
  const MATCHERS = [
    { re: /junos|routeros|\bvyos\b|edgeos|fortios|pan-?os|arubaos|extremexos|\bexos\b|screenos|nx-?os|ios[ _-]?xe|ios[ _-]?xr|cisco ios|\beos\b/, key: 'netdev', family: 'netdev' },
    { re: /esxi|vmware|vsphere/, key: 'vmware', family: 'hypervisor' },
    { re: /proxmox|\bpve\b/, key: 'proxmox', family: 'hypervisor' },
    { re: /xenserver|\bxen\b|\bkvm\b|\bqemu\b|hyper-?v/, key: 'hypervisor', family: 'hypervisor' },
    { re: /docker|containerd|podman|\blxc\b|\bcontainer\b/, key: 'container', family: 'container' },
    { re: /windows|win32|win64|winnt|\bwin ?(?:srv|server|10|11|7|8)\b|microsoft/, key: 'windows', family: 'windows' },
    { re: /ubuntu/, key: 'ubuntu', family: 'unix' },
    { re: /raspbian|raspberry ?pi ?os|raspberrypi/, key: 'raspberrypi', family: 'unix' },
    { re: /debian/, key: 'debian', family: 'unix' },
    { re: /red ?hat|rhel|centos|rocky ?linux|alma ?linux|oracle linux|amazon linux|scientific linux/, key: 'rhel', family: 'unix' },
    { re: /fedora/, key: 'fedora', family: 'unix' },
    { re: /suse|sles|sled/, key: 'suse', family: 'unix' },
    { re: /freebsd|openbsd|netbsd|dragonfly|\bbsd\b|pfsense|opnsense|truenas|freenas/, key: 'bsd', family: 'unix' },
    { re: /mac ?os|macos|os ?x\b|osx|darwin|macbook|imac|mac ?mini|macintosh/, key: 'macos', family: 'unix' },
    { re: /iphone|ipad|ipados|watchos|tvos/, key: 'macos', family: 'unix' },
    { re: /android/, key: 'android', family: 'unix' },
    { re: /linux|\bunix\b|\bgnu\b|solaris|sunos|\baix\b|hp-?ux/, key: 'linux', family: 'unix' },
  ];

  const TTL_KEY = { unix: 'linux', windows: 'windows', netdev: 'netdev' };

  // guest-OS delle VM (lib/app-properties-vm.js _VM_GUEST_OS). 'appliance'/'altro'
  // = nessun OS certo → null (non si inventa un logo).
  const VM_GUEST_KEY = {
    'win-srv': 'windows', 'win': 'windows',
    'ubuntu': 'ubuntu', 'debian': 'debian', 'rhel': 'rhel', 'fedora': 'fedora', 'suse': 'suse',
    'linux': 'linux', 'bsd': 'bsd', 'macos': 'macos', 'container': 'container',
  };

  // Codici OS dei nodi (le select osType/srvOs/tvOs in app-properties-node-devices.js).
  // 'tizen'/'webos' (Linux embedded senza glifo dedicato) e 'altro'/'' → null: nessun
  // logo inventato per un OS che non sappiamo rappresentare.
  const NODE_OS_KEY = {
    win11: 'windows', win10: 'windows', 'win-srv': 'windows',
    ubuntu: 'ubuntu', debian: 'debian', rhel: 'rhel', fedora: 'fedora', suse: 'suse',
    linux: 'linux', bsd: 'bsd', macos: 'macos',
    ios: 'macos', ipados: 'macos',
    android: 'android', 'android-tv': 'android', 'google-tv': 'android',
    proxmox: 'proxmox', esxi: 'vmware', hyperv: 'windows',
    windows: 'windows', routeros: 'mikrotik', 'ios-xe': 'cisco', junos: 'juniper', fortios: 'fortinet', homeassistant: 'homeassistant', extreme: 'extreme', yealink: 'yealink',
    zyxel: 'zyxel', arista: 'arista', vyos: 'vyos', watchguard: 'watchguard', dahua: 'dahua', eaton: 'eaton',
    ubiquiti: 'ubiquiti', meraki: 'meraki', aruba: 'aruba', hpe: 'hpe', hp: 'hp', huawei: 'huawei', dell: 'dell', netgear: 'netgear', tplink: 'tplink',
    dlink: 'dlink', linksys: 'linksys', asus: 'asus', draytek: 'draytek', fritz: 'fritz', nokia: 'nokia', ericsson: 'ericsson', pfsense: 'pfsense',
    opnsense: 'opnsense', panos: 'panos', checkpoint: 'checkpoint', sophos: 'sophos', sonicwall: 'sonicwall', synology: 'synology', qnap: 'qnap',
    netapp: 'netapp', apc: 'apc', schneider: 'schneider', siemens: 'siemens', lenovo: 'lenovo', supermicro: 'supermicro', axis: 'axis',
    hikvision: 'hikvision', grandstream: 'grandstream', zebra: 'zebra', kyocera: 'kyocera', epson: 'epson', shelly: 'shelly', tasmota: 'tasmota',
    espressif: 'espressif', sonos: 'sonos', roku: 'roku', hue: 'hue',
    mint: 'mint', arch: 'arch', alpine: 'alpine', kali: 'kali', centos: 'centos', rocky: 'rocky', alma: 'alma', manjaro: 'manjaro', raspberrypi: 'raspberrypi',
    artix: 'artix', asahi: 'asahi', cachyos: 'cachyos', deepin: 'deepin', devuan: 'devuan', elementary: 'elementary', endeavouros: 'endeavouros',
    garuda: 'garuda', gentoo: 'gentoo', kdeneon: 'kdeneon', kubuntu: 'kubuntu', lubuntu: 'lubuntu', mxlinux: 'mxlinux', nixos: 'nixos', nobara: 'nobara',
    openmediavault: 'openmediavault', openwrt: 'openwrt', parrot: 'parrot', popos: 'popos', qubes: 'qubes', slackware: 'slackware', solus: 'solus',
    tails: 'tails', talos: 'talos', truenas: 'truenas', ubuntumate: 'ubuntumate', void: 'void', xubuntu: 'xubuntu', zorin: 'zorin',
  };

  const OS_NET_KEYS = [
    'extreme', 'yealink',
    'zyxel', 'arista', 'vyos', 'watchguard', 'dahua', 'eaton',
    'ubiquiti', 'meraki', 'aruba', 'hpe', 'hp', 'huawei', 'dell', 'netgear', 'tplink', 'dlink', 'linksys', 'asus', 'draytek', 'fritz', 'nokia',
    'ericsson', 'pfsense', 'opnsense', 'panos', 'checkpoint', 'sophos', 'sonicwall', 'synology', 'qnap', 'netapp', 'apc', 'schneider', 'siemens',
    'lenovo', 'supermicro', 'axis', 'hikvision', 'grandstream', 'zebra', 'kyocera', 'epson', 'shelly', 'tasmota', 'espressif', 'sonos', 'roku', 'hue'];

  // Famiglie prodotte dal fingerprint (plugins/os-fingerprint.js os.family).
  const FAMILY_KEY = { windows: 'windows', linux: 'linux', bsd: 'bsd', vmware: 'vmware', macos: 'macos', apple: 'macos', ios: 'macos', ipados: 'macos', android: 'android' };

  // Piattaforma di un hypervisor/homelab (campo hvPlatform, app-hypervisor.js) →
  // logo dedicato: Azure Local (Stack HCI) usa il logo Azure a colori (CC0 da
  // VectorLogoZone); Hyper-V usa il logo Windows (tecnologia Microsoft); kvm usa il
  // logo QEMU dello stack QEMU/KVM. XCP-ng non ha logo CC0 → null: niente logo
  // inventato. TrueNAS Scale = Debian-based. (Il vSphere Client verde/giallo NON
  // esiste in nessuna raccolta CC0 → VMware resta il logo monocromatico.)
  const HV_PLATFORM_KEY = { esxi: 'vmware', proxmox: 'proxmox', docker: 'container', truenas: 'linux', nutanix: 'nutanix', unraid: 'unraid', kvm: 'qemu', hyperv: 'windows', azurelocal: 'azure' };

  function _mk(key, family) {
    if (!key) return null;
    return { key, color: OS_ICON_COLORS[key] || null, family: family || null };
  }

  // Stringa OS (autorevole) → { key, color, family } | null.
  function osIconFromString(str) {
    const s = String(str == null ? '' : str).toLowerCase();
    if (!s.trim()) return null;
    for (const m of MATCHERS) if (m.re.test(s)) return _mk(m.key, m.family);
    return null;
  }

  // Famiglia TTL ('unix'|'windows'|'netdev') → glifo di famiglia (peso basso).
  function osIconFromTtlFamily(fam) {
    const k = TTL_KEY[String(fam == null ? '' : fam).toLowerCase()];
    return k ? _mk(k, String(fam).toLowerCase()) : null;
  }

  // guest-OS di una VM → { key, color, family } | null.
  function osIconFromVmGuest(guest) {
    const k = VM_GUEST_KEY[String(guest == null ? '' : guest).toLowerCase()];
    return k ? _mk(k, k === 'windows' ? 'windows' : k === 'container' ? 'container' : 'unix') : null;
  }

  // Codice OS di un nodo (osType / srvOs / tvOs) → { key, color, family } | null.
  function osIconFromNodeOs(code) {
    const k = NODE_OS_KEY[String(code == null ? '' : code).toLowerCase()];
    return k ? _mk(k, k === 'windows' ? 'windows' : k === 'netdev' || k === 'cisco' || k === 'mikrotik' || k === 'fortinet' || k === 'juniper' || OS_NET_KEYS.indexOf(k) >= 0 ? 'netdev' : (k === 'vmware' || k === 'hypervisor' || k === 'proxmox') ? 'hypervisor' : 'unix') : null;
  }

  // Piattaforma di un hypervisor/homelab → { key, color, family } | null.
  function osIconFromHvPlatform(code) {
    const k = HV_PLATFORM_KEY[String(code == null ? '' : code).toLowerCase()];
    if (!k) return null;
    const fam = k === 'windows' ? 'windows' : k === 'container' ? 'container' : (['vmware', 'proxmox', 'qemu', 'nutanix', 'azure'].indexOf(k) >= 0) ? 'hypervisor' : 'unix';
    return _mk(k, fam);
  }

  // Famiglia del fingerprint → { key, color, family } | null.
  function osIconFromFamily(fam) {
    const k = FAMILY_KEY[String(fam == null ? '' : fam).toLowerCase()];
    return k ? _mk(k, k === 'windows' ? 'windows' : k === 'vmware' ? 'hypervisor' : 'unix') : null;
  }

  // Risolutore unico con PRECEDENZA. input:
  //   string  → trattata come stringa OS autorevole
  //   object  → { vmGuest?, os?, family?, ttlFamily? } (autorevoli prima, TTL ultimo)
  // Ritorna { key, color, family, confident } | null.
  function resolveOsIcon(input) {
    if (input == null) return null;
    if (typeof input === 'string') {
      const d = osIconFromString(input);
      return d ? Object.assign(d, { confident: true }) : null;
    }
    let d = null;
    if (input.vmGuest) d = osIconFromVmGuest(input.vmGuest);
    if (!d && input.nodeOs) d = osIconFromNodeOs(input.nodeOs);
    if (!d && input.hvPlatform) d = osIconFromHvPlatform(input.hvPlatform);
    if (!d && input.os) d = osIconFromString(input.os);
    if (!d && input.family) d = osIconFromFamily(input.family);
    if (d) return Object.assign(d, { confident: true });
    if (input.ttlFamily) {
      const t = osIconFromTtlFamily(input.ttlFamily);
      if (t) return Object.assign(t, { confident: false });
    }
    return null;
  }

  // Descrittore → markup <svg><use>. Regole colore/confidenza:
  //   confident:false          → grigio (classe os-muted), MAI colore del brand;
  //   confident:true + accent  → colore ufficiale inline (badge / intestazione);
  //   confident:true, no accent → neutro: eredita currentColor dal contesto (liste).
  // descriptor null → '' (nessuna icona). opts: { accent?, size?, cls? }.
  function osIconHtml(descriptor, opts) {
    if (!descriptor || !descriptor.key) return '';
    const o = opts || {};
    const muted = descriptor.confident === false;
    let cls = 'os-ico';
    if (muted) cls += ' os-muted';
    if (o.cls) cls += ' ' + o.cls;
    let style = '';
    if (o.accent === true && !muted && descriptor.color) style += 'color:' + descriptor.color + ';';
    if (o.size) style += 'width:' + o.size + 'px;height:' + o.size + 'px;';
    const styleAttr = style ? ' style="' + style + '"' : '';
    return '<svg class="' + cls + '"' + styleAttr + ' aria-hidden="true"><use href="#os-' + descriptor.key + '"></use></svg>';
  }

  // Comodità: input → markup direttamente.
  function osIconHtmlFor(input, opts) {
    return osIconHtml(resolveOsIcon(input), opts);
  }

  // ── «Sistema operativo» del dispositivo: il menu, il campo che lo tiene, la migrazione dal vecchio testo libero ──
  // I nomi di prodotto sono uguali in ogni lingua; «non dichiarato» e «altro» li traduce la pagina (label '').
  const OS_LABELS = {
    android: 'Android', 'android-tv': 'Android TV', 'google-tv': 'Google TV', ios: 'iOS', ipados: 'iPadOS',
    windows: 'Windows', win11: 'Windows 11', win10: 'Windows 10', 'win-srv': 'Windows Server', macos: 'macOS',
    linux: 'Linux', ubuntu: 'Ubuntu', debian: 'Debian', fedora: 'Fedora', rhel: 'Red Hat (RHEL)', suse: 'openSUSE / SLES',
    mint: 'Linux Mint', centos: 'CentOS', rocky: 'Rocky Linux', alma: 'AlmaLinux', arch: 'Arch Linux', manjaro: 'Manjaro', alpine: 'Alpine', kali: 'Kali Linux',
    raspberrypi: 'Raspberry Pi OS', homeassistant: 'Home Assistant', extreme: 'Extreme Networks', yealink: 'Yealink',
    zyxel: 'Zyxel', arista: 'Arista', vyos: 'VyOS', watchguard: 'WatchGuard', dahua: 'Dahua', eaton: 'Eaton',
    ubiquiti: 'Ubiquiti (UniFi / EdgeOS)', meraki: 'Cisco Meraki', aruba: 'Aruba', hpe: 'HPE', hp: 'HP', huawei: 'Huawei (VRP)', dell: 'Dell',
    netgear: 'NETGEAR', tplink: 'TP-Link', dlink: 'D-Link', linksys: 'Linksys', asus: 'ASUS', draytek: 'DrayTek', fritz: 'FRITZ!OS (AVM)',
    nokia: 'Nokia', ericsson: 'Ericsson', pfsense: 'pfSense', opnsense: 'OPNsense', panos: 'PAN-OS (Palo Alto)', checkpoint: 'Check Point',
    sophos: 'Sophos', sonicwall: 'SonicWall', synology: 'Synology DSM', qnap: 'QNAP QTS', netapp: 'NetApp ONTAP', apc: 'APC',
    schneider: 'Schneider Electric', siemens: 'Siemens', lenovo: 'Lenovo', supermicro: 'Supermicro', axis: 'Axis', hikvision: 'Hikvision',
    grandstream: 'Grandstream', zebra: 'Zebra', kyocera: 'Kyocera', epson: 'Epson', shelly: 'Shelly', tasmota: 'Tasmota', espressif: 'Espressif',
    sonos: 'Sonos', roku: 'Roku', hue: 'Philips Hue',
    artix: 'Artix Linux', asahi: 'Asahi Linux', cachyos: 'CachyOS', deepin: 'deepin', devuan: 'Devuan', elementary: 'elementary OS',
    endeavouros: 'EndeavourOS', garuda: 'Garuda Linux', gentoo: 'Gentoo', kdeneon: 'KDE neon', kubuntu: 'Kubuntu', lubuntu: 'Lubuntu',
    mxlinux: 'MX Linux', nixos: 'NixOS', nobara: 'Nobara', openmediavault: 'openmediavault', openwrt: 'OpenWrt', parrot: 'Parrot Security',
    popos: 'Pop!_OS', qubes: 'Qubes OS', slackware: 'Slackware', solus: 'Solus', tails: 'Tails', talos: 'Talos', truenas: 'TrueNAS SCALE',
    ubuntumate: 'Ubuntu MATE', void: 'Void Linux', xubuntu: 'Xubuntu', zorin: 'Zorin OS',
    bsd: 'FreeBSD', routeros: 'RouterOS (MikroTik)', 'ios-xe': 'Cisco IOS / IOS-XE', junos: 'Junos', fortios: 'FortiOS',
    proxmox: 'Proxmox VE', esxi: 'VMware ESXi', hyperv: 'Hyper-V', tizen: 'Tizen (Samsung)', webos: 'webOS (LG)',
  };
  const OS_BASE = ['android', 'ios', 'ipados', 'windows', 'win-srv', 'macos', 'bsd'];
  // I sistemi e i marchi degli apparati di rete, raccolti in un gruppo loro.
  const OS_NET = ['routeros', 'ios-xe', 'junos', 'fortios', 'extreme', 'yealink', 'zyxel', 'arista', 'vyos', 'watchguard', 'dahua', 'eaton',
    'ubiquiti', 'meraki', 'aruba', 'hpe', 'hp', 'huawei', 'dell', 'netgear', 'tplink', 'dlink', 'linksys', 'asus', 'draytek', 'fritz', 'nokia',
    'ericsson', 'pfsense', 'opnsense', 'panos', 'checkpoint', 'sophos', 'sonicwall', 'synology', 'qnap', 'netapp', 'apc', 'schneider', 'siemens',
    'lenovo', 'supermicro', 'axis', 'hikvision', 'grandstream', 'zebra', 'kyocera', 'epson', 'shelly', 'tasmota', 'espressif', 'sonos', 'roku', 'hue'];
  // Le distribuzioni, per ogni apparato, raccolte sotto «Linux» nel menu ('linux' = quale non e' detto).
  const OS_LINUX = ['linux', 'ubuntu', 'debian', 'raspberrypi', 'mint', 'fedora', 'rhel', 'centos', 'rocky', 'alma', 'suse', 'arch', 'manjaro', 'alpine', 'kali', 'homeassistant',
    'artix', 'asahi', 'cachyos', 'deepin', 'devuan', 'elementary', 'endeavouros', 'garuda', 'gentoo', 'kdeneon', 'kubuntu', 'lubuntu', 'mxlinux',
    'nixos', 'nobara', 'openmediavault', 'openwrt', 'parrot', 'popos', 'qubes', 'slackware', 'solus', 'tails', 'talos', 'truenas', 'ubuntumate', 'void',
    'xubuntu', 'zorin'];
  // I dettagli che un tipo offriva gia' nel suo menu: restano scelte di quel tipo.
  const OS_EXTRA = {
    pc: ['win11', 'win10'],
    server: ['proxmox', 'esxi', 'hyperv'],
    tv: ['android-tv', 'google-tv', 'tizen', 'webos'],
  };

  // Un solo menu, lo stesso dato di prima: server e TV avevano il loro campo (srvOs, tvOs) e lo tengono.
  const nodeOsField = (type) => (type === 'server' ? 'srvOs' : type === 'tv' ? 'tvOs' : 'osType');
  const OS_NODE_FIELDS = ['osType', 'srvOs', 'tvOs'];
  // I campi di un tipo stanno in `node.spec` dopo la compattazione (src/app-types.js): si guarda in tutti e due i posti.
  const _field = (n, k) => (n && ((n.spec && n.spec[k]) || n[k])) || '';
  const nodeOsCode = (n) => _field(n, 'srvOs') || _field(n, 'osType') || _field(n, 'tvOs');

  /** Le voci del menu: [codice, nome, gruppo]. '' e 'altro' hanno nome '' (lo mette la pagina). Il valore gia' scritto c'e' sempre. */
  function osChoices(type, current) {
    const codes = OS_BASE.concat(OS_EXTRA[type] || []);
    if (current && current !== 'altro' && codes.indexOf(current) < 0 && OS_LINUX.indexOf(current) < 0 && OS_NET.indexOf(current) < 0) codes.push(current);
    const row = (c, group) => [c, OS_LABELS[c] || c, group];
    const byName = (a, b) => OS_LABELS[a].localeCompare(OS_LABELS[b], 'en', { sensitivity: 'base' });
    return [['', '', '']].concat(codes.map((c) => row(c, '')), [...OS_NET].sort(byName).map((c) => row(c, 'net')), [...OS_LINUX].sort((a, b) => (a === 'linux' ? -1 : b === 'linux' ? 1 : byName(a, b))).map((c) => row(c, 'linux')), [['altro', '', '']]);
  }

  // Parole chiave → codice. L'ordine conta: «Cisco IOS» prima di «ios», «Windows Server» prima di «Windows».
  /** @type {Array<[RegExp, string]>} */
  const TEXT_MATCHERS = [
    [/ios[ _-]?x[er]|cisco ios/, 'ios-xe'], [/junos/, 'junos'], [/routeros|mikrotik/, 'routeros'], [/forti(os|gate)/, 'fortios'],
    [/ubiquiti|unifi|edgeos/, 'ubiquiti'], [/meraki/, 'meraki'], [/aruba/, 'aruba'], [/\bhpe\b/, 'hpe'], [/\bhp\b|hewlett/, 'hp'],
    [/huawei|\bvrp\b/, 'huawei'], [/\bdell\b/, 'dell'], [/netgear/, 'netgear'], [/tp-?link/, 'tplink'], [/d-link|dlink/, 'dlink'],
    [/linksys/, 'linksys'], [/asus/, 'asus'], [/draytek/, 'draytek'], [/fritz/, 'fritz'], [/nokia/, 'nokia'], [/ericsson/, 'ericsson'],
    [/pfsense/, 'pfsense'], [/opnsense/, 'opnsense'], [/pan-?os|palo ?alto/, 'panos'], [/check ?point/, 'checkpoint'], [/sophos/, 'sophos'],
    [/sonic(wall|os)/, 'sonicwall'], [/synology|\bdsm\b/, 'synology'], [/qnap|\bqts\b/, 'qnap'], [/netapp|ontap/, 'netapp'], [/\bapc\b/, 'apc'],
    [/schneider/, 'schneider'], [/siemens/, 'siemens'], [/lenovo/, 'lenovo'], [/supermicro/, 'supermicro'], [/\baxis\b/, 'axis'],
    [/hikvision/, 'hikvision'], [/grandstream/, 'grandstream'], [/\bzebra\b/, 'zebra'], [/kyocera/, 'kyocera'], [/epson/, 'epson'],
    [/\bshelly\b/, 'shelly'], [/tasmota/, 'tasmota'], [/espressif/, 'espressif'], [/sonos/, 'sonos'], [/\broku\b/, 'roku'], [/philips ?hue/, 'hue'],
    [/zyxel|zynos/, 'zyxel'], [/arista/, 'arista'], [/vyos/, 'vyos'], [/watchguard/, 'watchguard'], [/dahua/, 'dahua'], [/\beaton\b/, 'eaton'],
    [/extreme ?(networks|xos)|\bexos\b/, 'extreme'], [/yealink/, 'yealink'],
    [/truenas[ -]?scale/, 'truenas'], [/freebsd|truenas|freenas/, 'bsd'], [/proxmox/, 'proxmox'], [/esxi|vmware/, 'esxi'], [/hyper-?v/, 'hyperv'],
    [/ipados/, 'ipados'], [/\bios\b/, 'ios'],
    [/windows ?server|win[ _-]?srv/, 'win-srv'], [/win(dows)? ?11\b/, 'win11'], [/win(dows)? ?10\b/, 'win10'], [/windows/, 'windows'],
    [/android ?tv/, 'android-tv'], [/android|lineage ?os/, 'android'], [/mac ?os|\bos ?x\b/, 'macos'],
    // le derivate prima della distribuzione da cui vengono (Kubuntu prima di Ubuntu, «TrueNAS SCALE» e' Linux, «TrueNAS» resta FreeBSD)
    [/artix/, 'artix'], [/asahi/, 'asahi'], [/cachy ?os/, 'cachyos'], [/deepin/, 'deepin'], [/devuan/, 'devuan'], [/elementary ?os/, 'elementary'],
    [/endeavour ?os/, 'endeavouros'], [/garuda/, 'garuda'], [/gentoo/, 'gentoo'], [/kde ?neon/, 'kdeneon'], [/kubuntu/, 'kubuntu'],
    [/lubuntu/, 'lubuntu'], [/mx ?linux/, 'mxlinux'], [/nixos/, 'nixos'], [/nobara/, 'nobara'], [/openmediavault/, 'openmediavault'],
    [/openwrt/, 'openwrt'], [/parrot ?(os|security|linux)/, 'parrot'], [/pop!?[ _]?os/, 'popos'], [/qubes/, 'qubes'], [/slackware/, 'slackware'],
    [/\bsolus\b/, 'solus'], [/\btails\b/, 'tails'], [/\btalos\b/, 'talos'], [/ubuntu[ -]?mate/, 'ubuntumate'], [/void ?linux/, 'void'],
    [/xubuntu/, 'xubuntu'], [/zorin/, 'zorin'],
    [/home ?assistant|\bhaos\b/, 'homeassistant'], [/linux ?mint/, 'mint'], [/raspbian|raspberry ?pi ?os/, 'raspberrypi'], [/ubuntu/, 'ubuntu'], [/debian/, 'debian'],
    [/rocky ?linux/, 'rocky'], [/alma ?linux/, 'alma'], [/centos/, 'centos'], [/red ?hat|\brhel\b/, 'rhel'],
    [/arch ?linux/, 'arch'], [/manjaro/, 'manjaro'], [/alpine/, 'alpine'], [/\bkali\b/, 'kali'],
    [/fedora/, 'fedora'], [/opensuse|\bsles\b|suse/, 'suse'], [/linux/, 'linux'],
  ];
  // Un «IOS» nudo su un apparato di rete e' quello di Cisco, non quello di Apple.
  const _NETWORK_TYPE = /^(switch|router|firewall|ap$|wlc|sdwan|vpn|modem)/;

  /** Il sistema operativo nominato in un testo libero; '' se non ne nomina uno. */
  function osFromText(text, type) {
    const s = String(text == null ? '' : text).toLowerCase();
    if (!s.trim()) return '';
    for (const m of TEXT_MATCHERS) {
      if (!m[0].test(s)) continue;
      return m[1] === 'ios' && _NETWORK_TYPE.test(String(type || '')) ? 'ios-xe' : m[1];
    }
    return '';
  }

  /** Una volta sola (schema < 4): dal vecchio «Firmware / OS» al menu. Il testo resta; il lucchetto vale per tutti e due. */
  function migrateNodeOs(nodes) {
    for (const n of (Array.isArray(nodes) ? nodes : [])) {
      if (!n || _field(n, 'hvPlatform') || nodeOsCode(n)) continue;
      const code = osFromText(n.firmwareVer, n.type);
      if (!code) continue;
      n[nodeOsField(n.type)] = code;
      if (n.firmwareVerManual) n.osManual = true;
    }
  }

  return {
    OS_ICON_COLORS, OS_NODE_FIELDS, nodeOsField, nodeOsCode, osChoices, osFromText, migrateNodeOs,
    osIconFromString, osIconFromTtlFamily, osIconFromVmGuest, osIconFromNodeOs, osIconFromHvPlatform, osIconFromFamily,
    resolveOsIcon, osIconHtml, osIconHtmlFor,
  };
});

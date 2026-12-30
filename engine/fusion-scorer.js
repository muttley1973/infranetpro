'use strict';

/**
 * Fusion Scoring Engine.
 *
 * Combines signals from sysObjectID, OS fingerprint, OUI lookup, sysDescr text,
 * vendor PEN, sysServices, TCP ports, hostname patterns, NetBIOS/SMB and
 * vendor regexes into a single device-type decision with confidence.
 *
 * Extracted from `server/classify.js` so the heuristic is testable as a unit,
 * exposes a stable `confidence` score and a list of `alternatives`, and can be
 * tuned via constructor options without editing the call sites.
 *
 *   const scorer = new FusionScorer();
 *   const result = scorer.classify(row, {
 *     sysObjectInfo, osFingerprint, ouiInfo, vendorByObjectId, normMac, decodeSysServices
 *   });
 *   // → { deviceType, confidence, alternatives, scores, evidences, reasons }
 *
 * The engine is stateless across `classify()` calls; storage (SQLite seam) is
 * accepted for forward-compat with future learned weights / per-tenant rule
 * overrides, but is intentionally not used today.
 */

const { oidTypeVotes } = require('../lib/device-signatures');

// Tie-break order when two device types have identical raw scores: the one
// listed first wins. This is the single authoritative type priority.
// Inserimenti 2026-07-22 (solo ai TIE, mai a punteggi diversi): vpncon dopo
// firewall (appliance sicurezza specifica > router) · kvm/consolesvr dopo switch
// (appliance rack specifiche > compute generico) · pbx dopo server (Windows
// Server con 3CX resta server: il PBX e' software) ma prima di voip (tie UCM) ·
// projector prima di printer (tie sul token vendor "epson") · nvr prima di
// webcam (aggregatore > endpoint) · ats prima di ups · doorctrl prima di iot.
const DEFAULT_PRIORITY = [
  'firewall', 'vpncon', 'sdwan', 'router', 'switch', 'kvm', 'consolesvr',
  'nas', 'hypervisor', 'server', 'pbx', 'projector', 'printer', 'nvr', 'webcam',
  'wlanctrl', 'ap', 'ats', 'ups', 'pdu', 'voip', 'tv', 'doorctrl', 'iot', 'mobile', 'pc',
];

// Minimum raw score required to commit to the best device-type guess.
// Below this we fall back to httpTitle → iot or hasSnmpSignal → switch / pc.
const DEFAULT_DECISION_THRESHOLD = 30;

// ---------- Pre-compiled regex tables ---------------------------------------
// Kept as module-level constants so each `classify()` call doesn't recompile.

// Canonical, SHARED regex tables (lib/device-patterns.js) — single source consumed
// here (weighted) and by the client fallback (first-match) so the two can't drift
// (B3). Extraction is behavior-preserving; test/classify-behaviour-freeze.test.js proves it.
const {
  SWITCH_WORDS_RE, NOT_A_NET_SWITCH_RE, ROUTER_WORDS_RE, NET_VENDOR_GW_RE, PRINTER_RE, WEBCAM_RE, NAS_RE,
  STORAGE_ARRAY_RE, FIREWALL_RE, AP_RE, WLANCTRL_RE, PDU_RE, UPS_RE, VOIP_RE, IOT_EMBED_RE,
  ATS_RE, NVR_RE, VPNCON_RE, PBX_RE, CONSOLESVR_RE, PROJECTOR_RE, KVM_RE, DOORCTRL_RE,
  ROUTER_VENDOR_RE, SWITCH_VENDOR_RE, SRX_FIREWALL_RE, CARRIER_ROUTER_RE,
  HYPERVISOR_RE, SERVER_VIRT_RE, SERVER_LINUX_RE, BMC_RE, APPLIANCE_RE, SMART_HOME_RE,
  TV_SIGNAL_RE, MEDIA_PLAYER_RE, PC_OS_RE, PC_HOSTNAME_RE, PC_VENDOR_RE,
  VENDOR_TYPE_NOUN_RE,
} = require('../lib/device-patterns');

// ---------- Helpers ----------------------------------------------------------

function _safeIntMax(value, min, max, fallback) {
  const n = parseInt(value ?? 0, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function _defaultNormMac(mac) {
  // Minimal MAC normalization used only if the caller doesn't pass `normMac`.
  // UPPERCASE to match server/netscan.js `_normMac` (the production normMac):
  // the MAC-prefix rules below compare against uppercase literals (e.g.
  // '58:FD:B1'), so a lowercase default silently killed those signals.
  return String(mac || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase().replace(/(.{2})(?=.)/g, '$1:').slice(0, 17);
}

function _defaultDecodeSysServices(value) {
  const n = parseInt(value || 0, 10) || 0;
  return {
    raw: n,
    l1: !!(n & 1),
    l2: !!(n & 2),
    l3: !!(n & 4),
    l4: !!(n & 8),
    l5: !!(n & 16),
    l6: !!(n & 32),
    l7: !!(n & 64),
  };
}

// ---------- FusionScorer -----------------------------------------------------

class FusionScorer {
  /**
   * @param {Object} options
   * @param {Console=} options.logger
   * @param {Object=}  options.storage   Future SQLite seam (unused today).
   * @param {string[]=} options.priority Override tie-break priority list.
   * @param {number=}  options.decisionThreshold Minimum raw score to commit.
   */
  constructor(options = {}) {
    this.logger = options.logger || console;
    this.storage = options.storage || null;
    this.priority = Array.isArray(options.priority) && options.priority.length
      ? options.priority.slice()
      : DEFAULT_PRIORITY.slice();
    this.decisionThreshold = Number.isFinite(options.decisionThreshold)
      ? options.decisionThreshold
      : DEFAULT_DECISION_THRESHOLD;
  }

  close() { /* nothing to release today, kept for API symmetry */ }

  /**
   * Classify a discovery row.
   * @param {Object} row             Raw discovery row
   * @param {Object} ctx             Pre-resolved engines
   * @param {Object=} ctx.sysObjectInfo  Result of SysObjectEngine.resolve
   * @param {Object=} ctx.osFingerprint  Result of SysObjectEngine.fingerprint
   * @param {Object=} ctx.ouiInfo        Result of OuiEngine.lookup
   * @param {Function=} ctx.vendorByObjectId  (oid)=>vendor (fallback to PEN)
   * @param {Function=} ctx.normMac           (mac)=>normalized
   * @param {Function=} ctx.decodeSysServices (value)=>{raw,l1..l7}
   * @returns {{deviceType:string,confidence:number,alternatives:Array,scores:Object,evidences:Array,reasons:string[]}}
   */
  classify(row, ctx = {}) {
    const sysObjectInfo = ctx.sysObjectInfo || null;
    const osFingerprint = ctx.osFingerprint || null;
    const osInfo        = sysObjectInfo?.os || osFingerprint?.os || null;
    const ouiInfo       = ctx.ouiInfo || null;
    const vendorByObjectId = typeof ctx.vendorByObjectId === 'function' ? ctx.vendorByObjectId : () => '';
    const normMac       = typeof ctx.normMac === 'function' ? ctx.normMac : _defaultNormMac;
    const decodeSysServices = typeof ctx.decodeSysServices === 'function' ? ctx.decodeSysServices : _defaultDecodeSysServices;

    // ---------- Signal collection ----------
    const descr = String(row?.descr || '').toLowerCase();
    const objectId = String(row?.objectId || '').trim();
    const vendor = String(
      row?.vendor || sysObjectInfo?.vendor || osFingerprint?.vendor || ouiInfo?.vendor || vendorByObjectId(objectId) || ''
    ).toLowerCase();
    // Vendor RIPULITO dai sostantivi-tipo generici prima di entrare nel testo di
    // classificazione: "gateway"/"switch"/"router"/"firewall" dentro un NOME AZIENDA
    // non devono decidere il tipo (guardrail vendor≠tipo). I brand reali restano.
    //
    // ⭐ ...E IL NOME DEL PRODUTTORE CHE SAPPIAMO SOLO DAL MAC NON ENTRA AFFATTO.
    // Il guardrail sopra toglieva i sostantivi generici ma lasciava i BRAND, e i
    // brand sono proprio cio' che `SWITCH_VENDOR_RE`/`ROUTER_VENDOR_RE` cercano
    // (`aruba`, `procurve`, `catalyst`, `mikrotik`...). Cosi' UNA SOLA evidenza —
    // il MAC — votava DUE volte: una come `oui-plugin-type`, col tetto <=45 che il
    // commento qui sotto dichiara apposta («non puo' MAI battere un segnale
    // misurato >=78»), e una seconda, SENZA tetto, passando per il testo.
    // MISURATO il 25/09 su un apparato muto a SNMP: switch 123 (45+78) contro
    // firewall 90, cioe' il MAC batteva la pagina web dell'apparato che diceva
    // «pfSense - Login». Il tetto c'era; la seconda porta lo aggirava.
    // ⭐ Il principio: **il nome del produttore e' IDENTITA', non funzione** — e
    // un'identita' vota UNA volta sola, con il suo tetto. Quando invece il vendor
    // arriva da una MISURA (sysObjectID, OS-fingerprint, voto OID vendor-level) il
    // testo lo tiene com'era (e il nome nel sysDescr continua a votare da solo).
    // ⚠️ Quando il MAC e' l'UNICO segnale il tipo esce lo stesso, dal voto
    // `oui-plugin-type` e a confidenza onesta: qui non si perde una risposta, si
    // toglie a quella risposta un potere che non le spetta.
    // ⚠️ La domanda giusta e' «questa stringa VIENE dal MAC?», non «esiste da
    // qualche parte un vendor misurato?»: su un apparato che risponde a SNMP con un
    // OID vendor-level il vendor puo' restare quello dell'OUI, e la seconda porta
    // si riapriva (misurato mentre scrivevo questa guardia). Se invece il nome del
    // produttore sta nel TESTO misurato — sysDescr, banner, mDNS — li' non e' il
    // MAC a parlare ed e' quel testo, non questa riga, a farlo votare.
    const _ouiVendor = String(ouiInfo?.vendor || '').trim().toLowerCase();
    const vendorSoloDalMac = !!_ouiVendor && vendor === _ouiVendor;
    const vendorForType = vendorSoloDalMac ? '' : vendor.replace(VENDOR_TYPE_NOUN_RE, ' ');
    const banner = `${row?.httpTitle || ''} ${row?.httpsTitle || ''}`.toLowerCase();
    const host = String(row?.hostname || '').toLowerCase();
    const netbiosName = String(row?.netbiosName || row?.netbios?.name || '').toLowerCase();
    const netbiosGroup = String(row?.netbiosGroup || row?.netbios?.group || '').toLowerCase();
    const shareText = (row?.smbShares || []).map(s => `${s.name || s} ${s.type || ''} ${s.comment || ''}`).join(' ').toLowerCase();
    const ip = String(row?.ip || '').trim();
    const svc = decodeSysServices(row?.sysServices);
    const text = `${descr} ${vendorForType} ${banner} ${host} ${netbiosName} ${netbiosGroup} ${shareText}`.toLowerCase();
    const servicePorts = new Set((row?.services || []).map(s => parseInt(s.port, 10)).filter(Number.isFinite));
    const serviceText = (row?.services || []).map(s => `${s.service || ''} ${s.banner || ''}`).join(' ').toLowerCase();
    // mDNS/SSDP: modello, produttore e servizi ANNUNCIATI in multicast entrano nel testo
    // di classificazione (marca/modello -> brand+tipo, es. "Chromecast"/"Daikin"/"LG").
    // Additivo: row.mdns esiste solo se la sweep multicast ha trovato qualcosa.
    const mdnsText = row?.mdns
      ? `${row.mdns.model || ''} ${row.mdns.manufacturer || ''} ${row.mdns.host || ''} ${(row.mdns.services || []).join(' ')}`.toLowerCase()
      : '';
    const fullText = `${text} ${serviceText} ${mdnsText}`.toLowerCase();
    const macPrefix = normMac(row?.mac).substring(0, 8);
    // .1 e .254 = le due convenzioni di default-gateway di gran lunga più comuni.
    // Un device di rete su questi IP riceve un voto router IN PIÙ (segnale additivo:
    // non causa mai un tipo sbagliato, migliora solo il recall sui gateway .254).
    const isLikelyGatewayIp = /^\d{1,3}\.\d{1,3}\.\d{1,3}\.(?:1|254)$/.test(ip);
    // Guard falsi positivi: "KVM switch" / "transfer switch" (ATS) contengono la
    // parola "switch" ma NON sono switch di rete → il voto switch viene soppresso
    // (i tipi veri votano con regex-kvm / regex-ats piu' sotto).
    const notNetSwitch = NOT_A_NET_SWITCH_RE.test(fullText);
    const switchWords = SWITCH_WORDS_RE.test(fullText) && !notNetSwitch;
    const routerWords = ROUTER_WORDS_RE.test(fullText);
    const networkVendorGateway = isLikelyGatewayIp && NET_VENDOR_GW_RE.test(text);
    const hasSnmpSignal = !!(row?.snmpReachable || String(row?.descr || '').trim() || String(row?.objectId || '').trim());

    // ---------- Scoring ----------
    const score = {};
    const evidences = [];
    const reasons = new Set();

    const bump = (type, points, reasonId, evidence) => {
      // 'unknown' is the SysObjectEngine "matched-but-untyped" placeholder, not a
      // real app type: never let it score (it would win with high confidence and
      // leak a non-type — no-invention rule).
      if (!type || type === 'unknown' || !points) return;
      score[type] = (score[type] || 0) + points;
      if (reasonId) reasons.add(reasonId);
      if (evidence) evidences.push({ ...evidence, type, points });
    };

    // Il ponte, MISURATO (BRIDGE-MIB): uno switch ha le sue porte di ponte, un router nessuna. `ipForwarding` 1 = instrada,
    // 2 = no, 0 = non letto. Con questa misura non dicono piu' «router» l'indirizzo .1, la parola «ios» e l'ipotesi di un
    // catalogo che non conosce il modello: sono indizi, questa e' una lettura.
    const bridgePorts = parseInt(row?.bridgePorts, 10) || 0;
    const forwarding = parseInt(row?.ipForwarding, 10) || 0;
    const bridging = (bridgePorts >= 5 && forwarding === 2) || (bridgePorts >= 8 && forwarding === 1);

    // sysObjectID + OS fingerprint + OUI plugin → strong upstream signals
    if (sysObjectInfo?.deviceType && !(bridging && sysObjectInfo.infranet?.guessed && sysObjectInfo.deviceType === 'router')) {
      const conf = _safeIntMax(sysObjectInfo.confidence, 75, 98, 85);
      bump(sysObjectInfo.deviceType, conf, 'sysobject-plugin',
        { source: 'sysobject', label: [sysObjectInfo.vendor, sysObjectInfo.family].filter(Boolean).join(' / ') });
    }
    if (osFingerprint?.deviceType) {
      const conf = _safeIntMax(osFingerprint.confidence, 35, 82, 55);
      bump(osFingerprint.deviceType, conf, 'os-fingerprint',
        { source: 'os-fingerprint', label: [osFingerprint.vendor, osFingerprint.family].filter(Boolean).join(' / ') });
    }
    if (ouiInfo?.deviceType) {
      const ouiPriority = parseInt(ouiInfo?.source?.priority ?? 0, 10) || 0;
      const baseConfidence = parseInt(ouiInfo?.confidence || 0, 10) || 60;
      // The OUI deviceType is a VENDOR-IDENTITY inference (derived from the MAC
      // vendor) — the WEAKEST signal tier: a *candidate*, never a decision. It is
      // weighted like the other identity signals (vendor-pc ~30, mac-oui ~45), so it
      // can NEVER outrank a MEASURED behavioural / model / banner / SNMP signal
      // (>=78). This is the vendor-neutral core rule, applied uniformly to EVERY OUI
      // plugin (mono- and multi-product vendors alike): e.g. Zyxel makes routers AND
      // switches — a web banner reading "Intelligent Switch" (78) must beat the OUI's
      // vendor-default (was 80, now <=45). When the OUI type is the ONLY signal it
      // still classifies (>= decisionThreshold), just at honest low confidence (F4).
      const points = ouiPriority >= 90
        ? Math.max(30, Math.min(45, baseConfidence))
        : Math.max(15, Math.min(35, baseConfidence));
      bump(ouiInfo.deviceType, points, 'oui-plugin-type',
        { source: 'oui', label: [ouiInfo.vendor, ouiInfo.family].filter(Boolean).join(' / '), priority: ouiPriority });
    }
    // Stessa guardia del ramo Unix qui sotto: se il fingerprint ha GIA' votato `server` per questo OS, il
    // ramo non vota un'altra volta la stessa evidenza (55 + 55 = 110 falsava il confronto con gli altri tipi).
    if (osInfo?.family === 'windows' && /server/.test(String(osInfo.name || '').toLowerCase())
        && osFingerprint?.deviceType !== 'server') {
      bump('server', 55, 'os-windows-server', { source: 'os', label: 'Windows Server' });
    }
    // Un solo voto per una sola evidenza. `os-fingerprint` sopra e questo ramo
    // guardano LA STESSA COSA — il sistema operativo — e sommandosi facevano 115:
    // un «Linux Synology» usciva `server` (70+45) contro i 90 di NAS_RE, cioe' la
    // funzione DICHIARATA perdeva contro l'OS contato due volte. Un NAS gira Linux
    // per costruzione, come un firewall e un access point: l'OS dice con cosa e'
    // fatto, non che cosa fa. Se il fingerprint ha gia' votato quel tipo, qui non
    // si aggiunge nulla; il ramo resta per il caso in cui non abbia votato affatto.
    const _osAlreadyVoted = !!osFingerprint?.deviceType;
    if ((osInfo?.family === 'linux' || osInfo?.family === 'bsd' || osInfo?.family === 'vmware')
        && !/android/.test(fullText) && !_osAlreadyVoted) {
      bump('server', 45, 'os-unix-server', { source: 'os', label: osInfo?.name || osInfo?.family });
    }

    // Quello che l'apparato SA FARE, dalle MIB standard che pubblica (Printer-MIB RFC 3805, UPS-MIB RFC 1628): e'
    // una misura di funzione, non una parola in una descrizione. Su un agente di un sistema generico (net-snmp,
    // Windows) l'UPS-MIB puo' voler dire «tiene d'occhio un UPS», non «sono un UPS»: li' vale solo da indizio.
    const generalPurpose = /^1\.3\.6\.1\.4\.1\.(8072|311)\./.test(objectId);
    if (row?.functions?.printer) bump('printer', generalPurpose ? 30 : 95, 'mib-printer', { source: 'mib', label: 'Printer-MIB' });
    if (row?.functions?.ups)     bump('ups', generalPurpose ? 30 : 90, 'mib-ups', { source: 'mib', label: 'UPS-MIB' });

    // OID prefix votes — dalla tabella CANONICA condivisa (lib/device-signatures).
    // Stessi prefissi/punti di prima + i mancanti (Lexmark 641, VoIP Grandstream/
    // Yealink): un solo posto per server e client -> niente piu' drift.
    for (const v of oidTypeVotes(objectId)) bump(v.type, v.points, 'oid-' + v.type);

    // Vendor / model regex votes from descr/banner/host
    if (PRINTER_RE.test(fullText))   bump('printer', 90, 'regex-printer');
    // Hostname di fabbrica "HP" + suffisso MAC: e' la convenzione delle schede
    // JetDirect, quindi un'INFERENZA DA IDENTITA' (chi l'ha fatto), non una misura
    // di cosa fa. Sta un gradino sopra l'OUI nudo (il device annuncia lui la
    // stringa) e sotto qualunque segnale comportamentale (>=78): a 65 scavalcava
    // la misura sysServices, che e' la stessa inversione di `cisco-ios-text`.
    if (/^hp[0-9a-f]{6}$/i.test(String(row?.hostname || '').trim()) && /hewlett packard/.test(vendor))
                                     bump('printer', 50, 'hostname-hp-printer');
    // NVR prima di webcam (pattern wlanctrl/ap): l'aggregatore che si dichiara
    // "NVR/DVR" sopprime il gemello endpoint — WEBCAM_RE contiene gia' \bnvr\b.
    if (NVR_RE.test(fullText))       bump('nvr', 90, 'regex-nvr');
    else if (WEBCAM_RE.test(fullText)) bump('webcam', 90, 'regex-webcam');
    if (NAS_RE.test(fullText))       bump('nas', 90, 'regex-nas');
    else if (STORAGE_ARRAY_RE.test(descr.trim())) bump('nas', 90, 'regex-storage-array');
    if (FIREWALL_RE.test(fullText))  bump('firewall', 90, 'regex-firewall');
    if (WLANCTRL_RE.test(fullText))  bump('wlanctrl', 90, 'regex-wlanctrl');
    else if (AP_RE.test(fullText))   bump('ap', 80, 'regex-ap');
    if (PDU_RE.test(fullText))       bump('pdu', 85, 'regex-pdu');
    if (UPS_RE.test(fullText))       bump('ups', 85, 'regex-ups');
    // PBX prima di voip (stesso pattern): il centralino non e' un telefono. Un
    // UCM con SNMP prende comunque voip 90 dal voto OID vendor-level 25858 → il
    // tie 90/90 lo risolve la priority (pbx prima di voip).
    if (PBX_RE.test(fullText))       bump('pbx', 90, 'regex-pbx');
    else if (VOIP_RE.test(fullText)) bump('voip', 80, 'regex-voip');
    if (IOT_EMBED_RE.test(fullText) && !/\bups\b|\bpdu\b|power/.test(fullText)) bump('iot', 80, 'regex-iot-embedded');
    // Nuovi apparati distinti (funzione dichiarata nel testo misurato; i pesi
    // 85-90 battono l'identita' OUI (<=45) e il voto OID vendor-level (60-85) ma
    // restano sotto/pari al plugin sysObjectID. ats 88 > ups 85 (voto OID 318.)
    // cosi' un APC ATS che si dichiara vince senza dipendere dal tie-break.
    if (ATS_RE.test(fullText))        bump('ats', 88, 'regex-ats');
    if (KVM_RE.test(fullText))        bump('kvm', 85, 'regex-kvm');
    if (VPNCON_RE.test(fullText))     bump('vpncon', 88, 'regex-vpncon');
    if (CONSOLESVR_RE.test(fullText)) bump('consolesvr', 88, 'regex-consolesvr');
    if (PROJECTOR_RE.test(fullText))  bump('projector', 90, 'regex-projector');
    if (DOORCTRL_RE.test(fullText))   bump('doorctrl', 85, 'regex-doorctrl');

    if (routerWords && !switchWords)            bump('router', 80, 'word-router');
    if (networkVendorGateway && !switchWords && !bridging) bump('router', 75, 'gateway-ip-vendor');
    if (ROUTER_VENDOR_RE.test(fullText))         bump('router', 82, 'regex-router-vendor');
    if (switchWords || (SWITCH_VENDOR_RE.test(fullText) && !notNetSwitch)) bump('switch', 78, 'regex-switch-vendor');
    if (SRX_FIREWALL_RE.test(fullText))          bump('firewall', 86, 'regex-srx-firewall');
    if (CARRIER_ROUTER_RE.test(fullText))        bump('router', 82, 'regex-carrier-router');
    if (macPrefix === '08:00:09' && !/officejet|laserjet|printer|desktop|win|workstation|laptop|notebook/.test(fullText))
                                                  bump('switch', 45, 'mac-oui-hp-net');
    // `ios` nel testo = una PAROLA in una descrizione, non una misura: dice quale
    // sistema operativo gira, non che funzione svolge l'apparato (IOS gira su
    // switch, router, AP e controller wireless allo stesso modo). Valeva 55 e
    // quindi BATTEVA il segnale MISURATO `sysservices-l3`/`-l2` (45, RFC 1213,
    // dichiarato dall'apparato stesso): un Catalyst con "IOS XE" nel sysDescr e
    // sysServices che misura solo L2 usciva ROUTER. Ora sta sotto la misura — con
    // una misura concorde la somma classifica lo stesso, senza misura il testo
    // classifica ancora ma a confidenza onesta. Vale per ogni OS-nel-testo.
    if (/\bios\b/.test(fullText) && !/switch|catalyst/.test(fullText) && !bridging) bump('router', 40, 'cisco-ios-text');
    if (HYPERVISOR_RE.test(fullText))           bump('hypervisor', 90, 'regex-hypervisor');
    if (SERVER_VIRT_RE.test(fullText))          bump('server', 90, 'regex-server-virt');
    if (BMC_RE.test(fullText))                  bump('server', 90, 'regex-bmc');
    // ⚠️ STESSA EVIDENZA DI `os-unix-server` (~30 righe sopra), quindi STESSA GUARDIA:
    // una distribuzione nominata nel testo E il fingerprint dell'OS guardano il
    // sistema operativo, e sommandosi facevano 125 — cosi' sul sysDescr vero di un
    // pfSense («pfSense … FreeBSD 12.2-STABLE») la parola FreeBSD (70+55) batteva la
    // parola pfSense (90, `regex-firewall`) e l'apparato usciva `server`. La guardia
    // sopra era stata messa su un ramo solo: qui mancava. L'OS dice CON COSA E' FATTO
    // un apparato, non CHE COSA FA — vale per un NAS, un firewall e un access point,
    // che girano tutti su un unix. Senza fingerprint il testo classifica ancora.
    if (SERVER_LINUX_RE.test(fullText) && !_osAlreadyVoted) bump('server', 55, 'regex-linux-distro');

    // Smart home / appliance / TV (brand-agnostic)
    const isTv = TV_SIGNAL_RE.test(fullText) && !svc.l2 && !svc.l3 && !switchWords && !routerWords;
    const isMediaPlayer = MEDIA_PLAYER_RE.test(fullText) && !isTv && !svc.l2 && !svc.l3 && !switchWords && !routerWords;
    const isAppliance = APPLIANCE_RE.test(fullText);
    if (isAppliance) bump('iot', 88, 'regex-appliance');
    if (SMART_HOME_RE.test(fullText) && !isTv) bump('iot', 80, 'regex-smarthome');
    if (isTv) bump('tv', 80, 'regex-tv');
    if (isMediaPlayer) bump('tv', 55, 'regex-media-player');
    if (/chromecast|google ?cast/.test(fullText) && !svc.l2 && !svc.l3 && !switchWords && !routerWords) bump('tv', 75, 'regex-chromecast');
    // `bravia` e' la LINEA TV; `sony` da solo era la marca, e Sony fa anche
    // telecamere professionali, proiettori e sensori — un suo apparato qualsiasi
    // usciva `tv` a 58, sopra la misura sysServices. Il guard `!camera|projector`
    // che tamponava la cosa e' la prova che il token era troppo largo: adesso non
    // serve piu' per il ramo marca, resta per il resto della riga. `bravia` e'
    // gia' in TV_SIGNAL_RE (80): questo ramo copre le forme che quella non prende.
    if (/\bbravia\b/.test(fullText) && !svc.l2 && !svc.l3 && !switchWords && !routerWords && !/camera|cctv|nvr|dvr|projector/.test(fullText)) bump('tv', 58, 'regex-bravia');
    // webOS nel testo = stringa di PRODOTTO (segnale forte, 82). L'OUI da solo è il
    // segnale più DEBOLE e resta sotto il tetto OUI≤45 dichiarato sopra: lo stesso
    // MAC sta su monitor, soundbar e moduli di terzi, non solo su un televisore.
    // Un unico bump (i punti si SOMMANO: due regole gonfierebbero il voto).
    const _lgWebosText = /lg ?webos|lgwebostv/.test(fullText);
    if ((macPrefix === '58:FD:B1' || _lgWebosText) && !svc.l2 && !svc.l3 && !switchWords && !routerWords)
      bump('tv', _lgWebosText ? 82 : 45, _lgWebosText ? 'regex-lg-webos' : 'mac-oui-lg-tv');
    if (/lg|lge|lg electronics|lg innotek/.test(vendor) && isAppliance) bump('iot', 88, 'regex-lg-appliance');
    if (!svc.l2 && !svc.l3 && !switchWords && !routerWords &&
        /\bandroid\b/.test(fullText) && !isTv && !isAppliance && !SMART_HOME_RE.test(fullText)) bump('mobile', 25, 'regex-android-generic');

    // Service-port heuristics
    if (servicePorts.has(554)) {
      bump('webcam', /rtsp|onvif|camera|reolink|hikvision|dahua|vivotek|axis/.test(fullText) ? 65 : 55, 'tcp-rtsp');
    }
    if (servicePorts.has(502) || servicePorts.has(1883)) bump('iot', 35, 'tcp-iot-mqtt-modbus');
    if ((servicePorts.has(9100) || servicePorts.has(631)) && !(switchWords || routerWords || networkVendorGateway)) {
      bump('printer', 35, 'tcp-printer');
    }
    if ((servicePorts.has(445) || servicePorts.has(3389)) && PC_OS_RE.test(fullText)) {
      bump('server', 45, 'tcp-smb-rdp-server');
    } else if ((servicePorts.has(445) || servicePorts.has(3389)) && !score.nas) {
      // !score.nas: SMB aperto e' ESATTAMENTE il comportamento di un NAS — su un
      // device gia' riconosciuto nas (brand single-purpose/OID/\bnas\b) non e' un
      // voto pc ma una conferma. Stessa guardia del ramo netbios-smb-server;
      // senza, il profilo "host SMB" sommava piu' del brand (LaCie D2 dal vivo:
      // pc 143 vs nas 90 → pc). Vendor-neutral: vale per tutti i brand NAS_RE.
      bump('pc', 35, 'tcp-smb-rdp-pc');
    }

    // Google Cast device (Chromecast, Nvidia Shield, Android TV, Nest, cast-enabled
    // TV/speaker): row.cast is set by the eureka_info PROTOCOL probe; the cast control
    // ports (8008/8009) are the fallback when the probe is blocked. Measured +
    // vendor-neutral → a media endpoint (tv). The ports alone score decisively (70) so
    // Cast wins over a vendor/OS guess (NVIDIA→pc, Google→mobile) even without the
    // probe. One consistent policy: every Cast signal (probe, ports, or the text rule
    // above) → tv.
    if (row?.cast) bump('tv', 85, 'cast-device');
    else if (servicePorts.has(8008) || servicePorts.has(8009)) bump('tv', 70, 'cast-ports');

    // mDNS (DNS-SD) / SSDP (UPnP): il device si ANNUNCIA in multicast e il SERVIZIO
    // pubblicato È il tipo (vendor-neutral: _ipp->printer, _googlecast->tv,
    // MediaRenderer->tv, InternetGatewayDevice->router). Segnale MISURATO, ma solo sul
    // segmento locale (multicast link-local). row.mdns = identità risolta da
    // lib/discovery-mdns col peso già scelto (strong 82 / moderate 70 / weak 55) — così
    // un sysObjectID/banner più forte lo scavalca (identità del servizio, non certezza).
    if (row?.mdns?.type && row.mdns.points) bump(row.mdns.type, row.mdns.points, 'mdns-' + (row.mdns.source || 'ssdp'));

    // NetBIOS / SMB = host WINDOWS → un COMPUTER (pc/server), MAI un apparato di rete.
    // <1B>/<1C> Domain Controller → server; <20> Server-service o share SMB → lean
    // server (salvo NAS/stampante che gia' vincono col loro segnale); altrimenti
    // workstation → pc. Segnale del deep-scan (nbtstat/SMB), vendor-neutral.
    const netbiosHost = !!(netbiosName || netbiosGroup || row?.netbiosServer || row?.netbiosDomainCtrl);
    if (netbiosHost) {
      if (row?.netbiosDomainCtrl) bump('server', 60, 'netbios-domain-controller');
      else if ((row?.netbiosServer || (row?.smbShares || []).length) && !score.nas && !score.printer) bump('server', 45, 'netbios-smb-server');
      // !score.nas: ogni NAS annuncia un nome NetBIOS — su un device gia'
      // riconosciuto nas il nome non e' evidenza di workstation (vedi sopra).
      else if (!score.nas) bump('pc', 40, 'netbios-workstation');
    }

    // Host Windows di FILE-SHARING (SMB 445 + condivisioni enumerate / RDP / WSD) e
    // SENZA porte di STAMPA (9100/515/631) = un COMPUTER, non una stampante — anche se
    // l'OUI del vendor (es. Canon) suggerirebbe printer. NetBIOS è morto sul Windows
    // moderno (nbtstat non risponde): l'SMB è il segnale comportamentale reale, e batte
    // l'inferenza-vendor. Un NAS ha già un segnale nas più forte → non lo tocchiamo.
    const _hasPrintPorts = servicePorts.has(9100) || servicePorts.has(515) || servicePorts.has(631);
    const _smbShareN = (row?.smbShares || []).length;
    if (servicePorts.has(445) && (_smbShareN > 0 || servicePorts.has(3389) || servicePorts.has(5357)) && !_hasPrintPorts && !score.nas) {
      bump('pc', 85, 'smb-fileshare-host');
    }

    // sysServices L2/L3 hints
    // Pure L3 (no L2) = router; L2+L3 = a MULTILAYER SWITCH → handled by the l2-l3
    // rule below (switch-leaning), NOT router. Without the `!svc.l2` guard an Arista/
    // Catalyst L3 switch (sysServices L2+L3) was wrongly typed router. Vendor-neutral.
    if (svc.l3 && !svc.l2 && !svc.l7 && !switchWords) bump('router', 45, 'sysservices-l3');
    if (svc.l2 && !svc.l3 && !svc.l7)             bump('switch', 45, 'sysservices-l2');
    if (svc.l2 && svc.l3)                         { bump('switch', 35, 'sysservices-l2-l3'); bump('router', 25, 'sysservices-l2-l3'); }
    if (svc.l4 && svc.l7 && !svc.l2 && !svc.l3 && !/printer|officejet|laserjet|camera|nas|ups|pdu|ap|iot|keil/.test(fullText)) {
      bump('server', 30, 'sysservices-l4-l7');
    }

    // Fa da ponte su molte porte: e' uno switch, salvo che sia gia' detto firewall, access point o controller.
    if (bridging && !score.firewall && !score.ap && !score.wlanctrl) {
      bump('switch', forwarding === 2 ? 60 : 45, forwarding === 2 ? 'bridge-no-routing' : 'bridge-and-routing');
    }

    // PC fallback chain when no SNMP and no network-device evidence
    if (!hasSnmpSignal && !switchWords && !routerWords) {
      if (PC_HOSTNAME_RE.test(String(row?.hostname || '').trim())) bump('pc', 55, 'hostname-pc');
      if (PC_VENDOR_RE.test(vendor) && !/officejet|laserjet|printer|aruba/.test(fullText)) bump('pc', 30, 'vendor-pc');
      if (!score.tv && !score.webcam && !score.nas && !score.printer && !score.iot && !score.mobile && (row?.alive || row?.mac)) {
        bump('pc', 15, 'pc-baseline');
      }
    }
    if ((row?.httpTitle || row?.httpsTitle) && !score.router && !score.switch && !score.server && !score.nas && !score.printer && !score.webcam && !score.tv) {
      bump('iot', 20, 'http-baseline-iot');
    }

    // A catalog fallback (`guessed`: nothing named a function) is not a measure. If it is the only thing backing
    // its type and another type has a declared function (>=78), the fallback is withdrawn.
    const guess = sysObjectInfo?.infranet?.guessed ? sysObjectInfo.deviceType : '';
    const guessPoints = evidences.find(e => e.source === 'sysobject')?.points;
    if (guess && score[guess] === guessPoints && Object.entries(score).some(([t, p]) => t !== guess && p >= 78)) {
      delete score[guess];
    }

    // ---------- Aggregation ----------
    const sortedEntries = Object.entries(score).sort((a, b) =>
      (b[1] - a[1]) || (this.priority.indexOf(a[0]) - this.priority.indexOf(b[0]))
    );
    const bestEntry = sortedEntries[0];
    const bestType = bestEntry ? bestEntry[0] : null;
    const bestPoints = bestEntry ? bestEntry[1] : 0;
    const runnerUp = sortedEntries[1] || [null, 0];
    const gap = bestPoints - runnerUp[1];

    let deviceType;
    let confidence;
    if (bestType && bestPoints >= this.decisionThreshold) {
      deviceType = bestType;
      // Heuristic confidence:
      //   base = clamp(bestPoints, 0, 95)
      //   + bonus when there is a comfortable gap from the runner-up
      //   - small penalty when only a single low-strength signal exists
      const sources = new Set(evidences.filter(e => e.type === bestType).map(e => e.source || 'rule'));
      const base = Math.min(95, bestPoints);
      const gapBonus = Math.min(15, Math.round(gap / 5));
      const multiSourceBonus = Math.min(8, (sources.size - 1) * 4);
      // Sconto-per-contraddizione (Fingerbank): quando un tipo concorrente ha punteggio
      // VICINO al vincitore, i segnali si contraddicono → confidenza piu' bassa (onesta,
      // manual-first: l'utente rivede). Fino a -25 quando il runner-up eguaglia il best;
      // ~0 quando e' lontano. NON cambia il TIPO scelto (solo la confidenza).
      const contradiction = runnerUp[1] > 0 ? Math.round((runnerUp[1] / bestPoints) * 25) : 0;
      confidence = Math.max(10, Math.min(99, base + gapBonus + multiSourceBonus - contradiction));
    } else if (row?.httpTitle || row?.httpsTitle) {
      deviceType = 'iot';
      confidence = 20;
    } else if (hasSnmpSignal) {
      // Fallback MISURATO invece di indovinare 'switch': un responder SNMP che espone
      // L4+L7 e' un host, non uno switch. Dai layer OSI dichiarati (sysServices),
      // vendor-neutral. Coarse ma onesto (manual-first): l'utente conferma/corregge.
      if (svc.l4 && svc.l7 && !svc.l2 && !svc.l3) { deviceType = 'server'; confidence = 25; }
      else if (svc.l2 && !svc.l3)                 { deviceType = 'switch'; confidence = 25; }
      else if (svc.l3)                            { deviceType = 'router'; confidence = 25; }
      // NESSUN layer dichiarato e nessuna regola che risponde: qui non si sa, e
      // fino a ieri si diceva 'switch' (il ramo era commentato «storico»). Era la
      // risposta di default del prodotto per tutto cio' che non conosce — una
      // affermazione senza uno straccio di prova, sul campo che RINOMINA la cosa
      // sullo schermo. Ora esce il tipo GENERICO: resta un apparato gestito e
      // piazzabile in rack, ma non gli si attribuisce una funzione che nessuno ha
      // misurato. La confidenza era gia' 25, cioe' «non so»: adesso lo dice anche
      // il tipo. (Un responder SNMP che pubblica i layer finisce nei rami sopra.)
      else                                        { deviceType = 'customrack'; confidence = 25; }
    } else {
      deviceType = 'pc';
      confidence = 15;
    }

    // Onesta della confidenza: senza un segnale MISURATO/comportamentale (SNMP,
    // sysObjectID, banner web, porte, NetBIOS, share SMB, Cast) il tipo poggia solo
    // su un'inferenza da vendor/OS (OUI, fingerprint) — un candidato, non una prova.
    // Cappiamo la confidenza cosi' un tipo indovinato-dal-MAC non viene spacciato per
    // certo (manual-first: l'utente conferma). Vendor-neutral, coerente col peso
    // ridotto dell'OUI: identità != prova del tipo.
    const hasMeasuredSignal = !!(
      hasSnmpSignal ||                       // snmpReachable / sysDescr / sysObjectID
      row?.httpTitle || row?.httpsTitle ||   // web banner
      servicePorts.size || netbiosHost ||    // open ports / NetBIOS
      (row?.smbShares || []).length || row?.cast ||
      (row?.mdns && (row.mdns.type || (row.mdns.services || []).length || row.mdns.model)) // mDNS/SSDP announce
    );
    if (!hasMeasuredSignal) confidence = Math.min(confidence, 60);

    // Promozione server→hypervisor: l'hypervisor è una SPECIALIZZAZIONE del server,
    // quindi un host che vince come `server` ma porta evidenza hypervisor (sysDescr
    // ESXi/Proxmox/Hyper-V/XCP-ng/Nutanix, o un sysObjectID che i plugin classificano
    // come hypervisor) È un hypervisor. Il segnale OS generico (linux/vmware→server)
    // altrimenti maschererebbe l'host.
    // Il PEN di VMware, che stava scritto qui dentro, è stato tolto: era l'unico
    // vendore con un OID cablato nello scorer generico — mentre Proxmox, XCP-ng e
    // Nutanix passavano dai plugin come tutti. Ora passa dai plugin anche lui
    // (plugins/vmware.js dichiara già `deviceType: 'hypervisor'` su quel prefisso),
    // e la regola vale allo stesso modo per chiunque.
    if (deviceType === 'server' &&
        (HYPERVISOR_RE.test(fullText) || sysObjectInfo?.deviceType === 'hypervisor')) {
      deviceType = 'hypervisor';
    }

    // Capability, non tipo: uno switch MULTILAYER (sysServices dichiara L2+L3,
    // misurato RFC 1213) resta 'switch' (regola G5 — mai bump a router); la
    // capacita' di routing e' esposta come flag additivo per il badge L3.
    const capabilities = {};
    if (deviceType === 'switch' && svc.l2 && svc.l3) {
      capabilities.l3 = true;
      reasons.add('capability-l3');
    }

    const alternatives = sortedEntries
      .filter(([t]) => t !== deviceType)
      .slice(0, 4)
      .map(([type, points]) => ({ type, score: points }));

    return {
      deviceType,
      confidence,
      alternatives,
      scores: { ...score },
      evidences,
      reasons: Array.from(reasons),
      // Additivo: presente solo quando c'e' almeno una capability (i consumatori
      // esistenti che destrutturano i campi storici restano identici).
      ...(Object.keys(capabilities).length ? { capabilities } : {}),
    };
  }
}

module.exports = {
  FusionScorer,
  DEFAULT_PRIORITY,
  DEFAULT_DECISION_THRESHOLD,
};

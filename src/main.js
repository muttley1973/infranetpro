// ============================================================
// ENTRY del bundle frontend (esbuild → dist/app.bundle.js).
//
// Importa i moduli glue GIÀ convertiti a ESM. Ogni modulo si auto-pubblica su
// window (expose()) per coesistere con i file ancora-classic e con gli handler
// inline dell'HTML. Caricato come ULTIMO <script> in netmapper.html, dopo i
// classic script legacy: così i globali legacy esistono già quando il bundle
// gira, e le funzioni qui esportate sovrascrivono/forniscono quelle rimosse
// dalla lista classic.
//
// Man mano che la migrazione avanza, le righe `import` qui crescono e i
// corrispondenti <script src="/lib/app-*.js"> spariscono da netmapper.html.
// ============================================================
import './app-types.js';   // FOUNDATION: definisce TYPES (export const + expose) — per PRIMO
import './store.js';   // FOUNDATION: store dello stato condiviso (proxy window) — early
import './app-delegation.js';   // ASSE B: harness event delegation (data-act) — infra
import './app-tooltip.js';   // i suggerimenti (data-tip) in un riquadro unico che non si taglia
import './app-modal-a11y.js';   // M9: a11y tool-modal (focus-trap + Esc) — infra, prima del nucleo
import './app-pw-reveal.js';   // occhio "mostra password" sui campi mascherati — infra, dopo la delegation
import './app-util.js';    // FOGLIA: helper puri (escapeHTML/uid) — importati da app.js
import './app-os-icons.js';   // inietta lo sprite icone-OS (<symbol>) nel DOM — prima dei render
import './app.js';         // NUCLEO: stato (store.state) + core bootstrap — subito dopo i TYPES
import './app-auth.js';
import './app-search-zoom-rack.js';
import './app-shared-segment.js';
import './app-autolink.js';
import './app-snmp.js';
import './app-vlan-autopoll.js';
import './app-nettools.js';   // Ping ×10, Traceroute, DNS e «Chi risponde» a mano su un dispositivo
import './app-ping.js';   // «Ping» a mano su un dispositivo (pulsante accanto all'IP + voce del tasto destro)
import './app-pointer.js';
import './app-touch.js';   // pinch a due dita (mappa e rack): ascolta in cattura, prima di app-pointer
import './app-render-core.js';
import './app-popup.js';
import './app-floor-tip.js';   // scheda al passaggio del puntatore su un apparato della planimetria (sola lettura)
import './app-core.js';
import './app-cabling-editor.js';
import './app-audit.js';
import './app-time-travel.js';   // la pagina mostra il PASSATO (una fotografia) in sola lettura
import './app-time-machine.js';   // la barra Time Machine: l'evoluzione del progetto nel tempo
import './app-guide.js';   // la scheda «Guida» del pannello destro: orientamento rapido in sei passi
import './app-spare.js';
import './app-port-desc.js';
import './app-support.js';
import './app-device-backup.js';   // «Chi chiamare»: fornitori, riquadro dell'apparato, pagina da stampare
import './app-device-restore.js';  // «Ripristina…»: la finestra a tre passi (solo amministratore)
import './app-management.js';
import './app-stack-ha.js';
import './app-panel-skin.js';
import './app-l3.js';
import './app-drift-adopt.js';
import './app-drift.js';
import './app-automation.js';   // giro automatico sul server: indicatore, proposte, impostazioni
import './app-ports.js';
import './app-wifi.js';
import './app-hypervisor.js';
import './app-properties-floor.js';
import './app-properties-port.js';
import './app-properties-link.js';
import './app-properties.js';
import './app-properties-node-devices.js';
import './app-properties-node.js';
import './app-topology-crawl.js';
import './app-discovery-classify.js';
import './app-topology-discover.js';
import './app-discovery.js';
import './app-topology-overlay.js';
import './app-csv-import.js';
import './app-dhcp-import.js';
import './app-integrations.js';   // Sincronizzazione DCIM/IPAM (NetBox): config + prova connessione — voce nel menu Import/Export
import './app-tolerances.js';   // Tolleranze di salute: la tabella di tutti gli apparati (finestra)
import './app-inter-site.js';   // Sedi e collegamenti (layer multi-sede): mappa + scrittura a mano — bottone nell'header
import './app-ai.js';
import './app-subbar.js';
import './app-overview.js';   // vista di sintesi (Completo · Vero · Margine) — dopo il nucleo
import './app-header-fit.js';   // header sempre su una riga: recupera spazio (etichette→icona, poi ricerca) quando compaiono i badge

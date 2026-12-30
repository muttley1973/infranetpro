<div align="center">

<img src="GitHub%20Images/hero.png" alt="InfraNet Pro — document your network, then let SNMP prove the drawing is still true" width="100%">

<p>
  <a href="https://github.com/muttley1973/infranetpro/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/muttley1973/infranetpro/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/muttley1973/infranetpro/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/muttley1973/infranetpro?label=release&color=00b3d6"></a>
  <a href="LICENSE"><img alt="License: AGPL-3.0" src="https://img.shields.io/badge/license-AGPL--3.0-1f6feb"></a>
  <a href="https://nodejs.org/"><img alt="Node.js 22 or newer" src="https://img.shields.io/badge/Node.js-%E2%89%A5%2022-3fb950?logo=nodedotjs&logoColor=white"></a>
  <a href="#docker"><img alt="Docker ready" src="https://img.shields.io/badge/Docker-ready-2496ED?logo=docker&logoColor=white"></a>
</p>
<p>
  <a href="#testing"><img alt="7,314 tests, 0 failing" src="https://img.shields.io/badge/tests-7%2C314%20%C2%B7%200%20failing-3fb950"></a>
  <a href="#testing"><img alt="195 real-browser end-to-end flows" src="https://img.shields.io/badge/e2e-195%20real--browser%20flows-3fb950"></a>
  <a href="#snmp-integration"><img alt="SNMP v1, v2c and v3" src="https://img.shields.io/badge/SNMP-v1%20%C2%B7%20v2c%20%C2%B7%20v3-00b3d6"></a>
  <a href="#discovery--classification-engines"><img alt="About 59,000 IEEE OUI entries" src="https://img.shields.io/badge/IEEE%20OUI-~59k-8957e5"></a>
  <img alt="No database" src="https://img.shields.io/badge/database-none-8b949e">
</p>

<p>
  <a href="#quick-start"><b>Quick start</b></a> &nbsp;·&nbsp;
  <a href="#features"><b>Features</b></a> &nbsp;·&nbsp;
  <a href="#screenshots"><b>Screenshots</b></a> &nbsp;·&nbsp;
  <a href="#architecture"><b>Architecture</b></a> &nbsp;·&nbsp;
  <a href="#rest-api-v1"><b>REST API</b></a> &nbsp;·&nbsp;
  <a href="#roadmap"><b>Roadmap</b></a> &nbsp;·&nbsp;
  <a href="CHANGELOG.md"><b>Changelog</b></a>
</p>

<table>
<tr>
<td align="center" width="50%">
<a href="MANUALE_TECNICO_IT.pdf"><img src="GitHub%20Images/flag-it.svg" width="26" alt=""><br><b>Manuale tecnico — Italiano</b></a><br>
<sub>103 pagine illustrate · interfaccia, onboarding e manuale completi in italiano, con selettore IT/EN nell'app.</sub>
</td>
<td align="center" width="50%">
<a href="TECHNICAL_MANUAL_EN.pdf"><img src="GitHub%20Images/flag-gb.svg" width="26" alt=""><br><b>Technical manual — English</b></a><br>
<sub>102 illustrated pages · fully bilingual UI, onboarding and manual, with an in-app IT/EN switcher.</sub>
</td>
</tr>
</table>

<a href="https://ko-fi.com/infranetpro"><img height="34" alt="Support InfraNet Pro on Ko-fi" src="https://ko-fi.com/img/githubbutton_sm.svg"></a><br>
<sub><b>InfraNet Pro is free and open source.</b> If it helps your work, a coffee funds the next feature. ☕</sub>

</div>

---

<p align="center">
  <img src="GitHub%20Images/demo.gif" alt="InfraNet Pro — a quick tour: topology, live racks, VLAN isolation, SNMP discovery and the AI assistant" width="900"><br>
  <em>A quick tour — auto-discovered topology, live 19″ racks, one-click VLAN isolation, SNMP discovery and the grounded AI assistant. <a href="#screenshots">More screenshots ↓</a></em>
</p>

---

## The difference, in four lines

- A **DCIM stores what you declare** and never checks it. A **monitor draws what it measures** and never holds a declaration.
- **InfraNet Pro keeps both — and the product is the disagreement.** One button compares the document against the live network in **nine categories**, including the two most tools never separate: *documented but absent* (we looked, it is gone) and *not verifiable* (the sweep never reached that subnet).
- A device that should answer SNMP but stays quiet is counted as **silent to this key**, not as one without SNMP — most often it is the wrong community.
- When it could not look at enough of the network to judge, **it says so instead of handing you a number**.

That is the whole idea: a document you can hand to a client, that tells you what it could not check.

<p align="center">
  <img src="GitHub%20Images/verify.png" width="640" alt="The Dashboard's Conformance column after a check: every SNMP device answering, one address that changed on the same MAC, two devices on the network that the document does not know, and the seven declared LAN networks each with its own verdict, one of them marked not reached by the check with its 13 unverified devices nested underneath"><br>
  <em><b>The check, on a demo network.</b> A subnet marked <i>not reached by the check</i> carries its unverified devices — they are not reported as absent, because nothing proved an absence. A MAC that moved address is a <i>changed IP</i>, not a new device.</em>
</p>

---

## What it is

InfraNet Pro is a **self-hosted web application** for documenting a network and then proving the document still matches it. You draw the racks and the floor plan; one button polls the real devices over SNMP and reports, row by row, where the drawing and the network disagree — and where it could not check. No external database, no cloud dependency, minimal tooling (a lightweight esbuild bundle that `npm start` builds).

- **🗺️ The drawing checks itself** — port state, an IP change on the same MAC, a swapped serial, a device that vanished, a cable that never existed.
- **✋ Manual-first, always** — what you declare is law. Discovery *proposes* and never overwrites: edited fields carry a padlock, and a measurement that disagrees is raised as a warning.
- **🚫 It never bluffs** — every figure declares where it came from (declared, measured with its age, or derived). A number nobody measured shows as a dash, not a zero, and each card names what it is *not* looking at.
- **📦 Zero infrastructure** — one Node process and one JSON file per project. No database, no cloud, no agent on your devices, no telemetry. Binds to `127.0.0.1` by default; runs in Docker with one command.
- **🔌 Standard MIBs, any vendor** — IF-MIB, Q-BRIDGE, LLDP/CDP, ENTITY-MIB, IEEE 802.3ad, UPS-MIB, Printer-MIB, HOST-RESOURCES. Vendor intelligence lives in hot-reloadable local plugins, never in the scan path.
- **📤 Built to hand over** — a vector PDF dossier with an audit-ready asset register, editable draw.io racks, printable cable labels, a read-only REST API and a ready-made Ansible inventory.
- **🧭 Engines stay inside the app** — discovery and classification are internal; an external engine could only be a secondary evidence source, never a runtime dependency. Integrations with vendor or platform APIs can be built on request — see [Feedback & requests](#feedback--requests).

---

## Quick start

```bash
git clone https://github.com/muttley1973/infranetpro.git
cd infranetpro
npm install
npm start
```

Open **http://localhost:8421**. An **admin** account is created on first start with a random password, printed once in the console — change it right away from the user menu (**Change password**); until you do, the page shows a reminder.

- 🐳 **Container:** `docker compose up -d --build` — host networking by default, so discovery is complete. See [Docker](#docker).
- 🖥️ **Windows:** double-click `avvia.bat`. Details in [Installation](#installation) and [Configuration](#configuration).
- **Your first five minutes:** *New project* → **Add device** → give it an IP → **Properties → Integration** → community → **Poll**. Then **Discover subnet** on your LAN, and press **Verify** to see your document compared against the live network, row by row.

📰 **What's new (v2.21.0)**

<p align="center">
  <img src="GitHub%20Images/whats-new.png" width="880" alt="InfraNet Pro 2.21.0: scan the label and see where the cable goes. QR labels for racks, network cables and power cables; a read-only page for your phone; device backups that say which are late and run through Semaphore. Also: your own tags, an operating system on every device, a printable Who to call sheet, the manual read in the Guide. Coming soon: Oxidized.">
</p>

Every release, in detail: [CHANGELOG.md](CHANGELOG.md).

---

## Screenshots

<p align="center">
  <b>Full feature manual (PDF)</b> —
  <a href="MANUALE_TECNICO_IT.pdf"><img src="GitHub%20Images/flag-it.svg" width="20" alt=""> Italiano</a> ·
  <a href="TECHNICAL_MANUAL_EN.pdf"><img src="GitHub%20Images/flag-gb.svg" width="20" alt=""> English</a><br>
  <sub>Dark cover, white printable interior, 23 illustrated chapters — 103 pages in Italian, 102 in English.</sub>
</p>

<p align="center">
  <img src="GitHub%20Images/Time%20Machine.png" alt="InfraNet Pro — the Time Machine: under the floor plan a bar draws six months of the project, devices and cables over time, every snapshot with two named moments, the changes and the Verify runs; on the right the Guide, open on its Time Machine topic" width="900"><br>
  <em>The Time Machine: under the map, six months of the project — devices and cables, every snapshot (two of them named), the changes and the Verify runs. The Guide on the right opens on the topic of the panel you come from.</em>
</p>

<p align="center">
  <img src="GitHub%20Images/Time%20Machine%20passato.png" alt="InfraNet Pro — looking at the past: the production floor as it was three weeks earlier, read-only, with what changed since highlighted — changed in amber, removed in red, added since as green ghosts — and the Changes tab listing it, one row opened on the old and the new address" width="900"><br>
  <em>Click a snapshot and the plan, the rack and the properties show the project as it was, read-only. <b>Only changes</b> highlights what is different now — changed in amber, removed in red, added since as green ghosts — and the Changes tab tells it field by field, before → after.</em>
</p>

<p align="center">
  <img src="GitHub%20Images/Multisito.jpg" alt="InfraNet Pro — Organization: the map in place of the floor plan, the connection-type tile above it and, under it, a drawer of tables for sites, links, WAN lines and coherence, with the card of the chosen link" width="900"><br>
  <em>Organization is a view of the workspace: the map takes the place of the floor plan, a tile filters the link types and the WAN access types, and a drawer underneath holds the sites, the links, the WAN lines and the counters of what does not add up — a table on the right, the card of the chosen row on the left. Double-click a site to walk down into its project.</em>
</p>

<p align="center">
  <img src="GitHub%20Images/Multisito%20mappa.jpg" alt="InfraNet Pro — the Organization map: four sites on an OpenStreetMap background, with the links between them and the tile that filters link types" width="900"><br>
  <em>Sites on a real map — each site where it really is, a circle with its state sign, the links drawn from site to site: the colour says up or down, the stroke says MPLS, IPsec or WireGuard, and the tile switches a type off. Your own server fetches and caches the OpenStreetMap tiles.</em>
</p>

<p align="center">
  <img src="GitHub%20Images/Multisito%20mappa%20dettaglio.jpg" alt="InfraNet Pro — the Organization map zoomed in on Milan and Turin, with the roads and towns between them" width="900"><br>
  <em>Zoom in and the streets are there — click a circle to pick the site (double-click it to open the project), a line to edit the link.</em>
</p>

<p align="center">
  <img src="GitHub%20Images/Multisito%20posizione.png" alt="A site's position: latitude and longitude typed by hand, found from the address, or read from the DCIM" width="760"><br>
  <em>A site's position is yours to choose: typed, found from its address with <b>Find</b> (the address goes to Nominatim only when you press it), or read from the DCIM.</em>
</p>

<p align="center">
  <img src="GitHub%20Images/Topologia.png" alt="InfraNet Pro — topology view" width="900"><br>
  <em>Topology — auto-discovered L1/L2 neighbours (LLDP / CDP / FDB) drawn over the floor plan</em>
</p>

<p align="center">
  <img src="GitHub%20Images/pannello%20Panoramica.png" alt="InfraNet Pro — the Dashboard: three columns of verdicts with the provenance of every figure" width="900"><br>
  <em>Dashboard — three standing questions in three columns, every number carrying its <b>provenance</b>.</em>
</p>

<p align="center">
  <img src="GitHub%20Images/Rack%20front%20and%20rear.png" alt="InfraNet Pro — the same rack seen from the front and from the rear: port LEDs and network cables on the front; hot-swap power supplies, fan trays, chassis cards drawn from the same slots, the input cord of each PDU and the power cables to its outlets on the rear" width="900"><br>
  <em>The same rack, front and rear. The front carries the port LEDs and the network cables; the rear draws what you declared — power supplies, fans, console and USB ports, the chassis cards (from the same slots) and the input cord of each PDU — with the power cables to the PDU outlets, one colour per PDU. Each element has a <b>Face</b> (rear by default) for chassis that serve a fan or a power supply from the front.</em>
</p>

| Rack view | Rack detail |
|:---:|:---:|
| ![Rack view](GitHub%20Images/Rack.png) | ![Rack detail](GitHub%20Images/Dettaglio%20Rack.png) |
| 19″ rack with live, colour-coded port LEDs and an SNMP status stripe | Front-panel detail: port numbering, MGMT / SFP blocks |

| VLAN filter | Physical cable path |
|:---:|:---:|
| ![VLAN filter](GitHub%20Images/Filtra%20Vlan.png) | ![Physical path](GitHub%20Images/Connessione%20fisica.png) |
| Isolate a VLAN across the whole map in one click | Double-click a cable to trace switch → patch panel → wall socket → endpoint |

| Discovery (SNMP) | Login |
|:---:|:---:|
| ![Discovery](GitHub%20Images/Scopri.png) | ![Login](GitHub%20Images/Login.png) |
| Scan a subnet with SNMP v1 / v2c / v3 and import reachable devices | Session auth, IT / EN switcher, bound to `127.0.0.1` by default |

| AI assistant — setup | AI assistant — chat |
|:---:|:---:|
| ![AI assistant configuration](GitHub%20Images/configurazione%20AI.png) | ![AI assistant chat](GitHub%20Images/chat%20ai.png) |
| Any OpenAI-compatible endpoint (local Ollama or a cloud model); you pick which context scopes it may read | Grounded on your own network — advisory and manual-first |

---

## Features

**🗺️ Diagramming**
- 19″ rack view with colour-coded port LEDs; drag-and-drop units from 1U to 8U.
- **Apply model** — pick a real model and its port count and front panel are set natively; the list follows the device's type (a switch is offered switches, a firewall firewalls, a UPS UPS), and *Show all models* lists everything. The catalogue ships ~5,600 models across 295 vendors, generated from public-domain device data.
- Front panels with a dedicated MGMT block and a separate SFP block; per-device port layout.
- **A rack with a front and a rear.** A cabinet can have two layers (front and rear), and a switch at the top-left of the rack flips between *Interfaces* and *Rear*. The rear draws what each device declares at its real size — power inlets (C14, C20, NEMA, DC terminals…), console and USB ports, fans — and a **Modules** tab in the library offers those elements plus hot-swap power supplies, fan trays, line cards, supervisors and blank plates, only what the device can really carry. The device card *Rear* says who powers each inlet.
- **A shelf in the rack.** A passive element drawn as a plain line, with the units it takes left empty above it: put on it whatever lives in the cabinet but is drawn on the floor plan (a NAS, a mini PC, a modem). They stay the same devices — addresses, ports and cables are untouched; the rack shows a tile per device, and on the floor plan a frame holds the rack and its devices, follows it when it moves and folds into it. Add them from the shelf's panel or by dragging.
- **Modular chassis with slots.** A network device from 2U up (or any with slots) can declare its slots; every port belongs to a slot, and applying a model never rewrites the ports of a device that already has a chassis.
- **What is inside an SFP / QSFP cage.** Declare *fibre, copper, DAC or empty* for each cage; the cable you draw only suggests it. The Overview counts free SFP slots, not "fibre ports".
- **See everything on the floor plan** — one button next to the zoom frames the whole plan; a NetBox import lays floors and rooms out to fit the screen.
- **Properties as tiles.** A device, a cable, a port, a room or the project opens as a summary with one tile per area; a tile opens its area at full height, with a back button, instead of a stack of accordions.
- Floor plan with storeys and rooms; cables as bezier curves; labels say what a thing is without ever rewriting the name you declared.
- Multi-port floor devices; wall sockets and VoIP phones as pass-through.
- **Phone page and QR labels** — on a phone InfraNet shows a read-only page (search, racks and ports, the whole cable path, free ports). Print a QR label for each rack, or a QR on the network and power cable labels: scanning it opens that rack or that cable after sign-in, and a cable label says whether the document still joins its two ends.
- **Device backups** — each device says where its configuration backup is, with which tool, when it was made, how often it should be and when someone last tried to restore it; a printable page lists the network devices with the most exposed first, and a late backup raises one notice. InfraNet keeps the pointer, never the configuration. With **Semaphore** it also runs the backup (and, if the administrator turns it on, a restore with dry run and safety backup) and sees the files appear in a folder it reads — only name, date and size. Short guide: [docs/semaphore-backup.md](docs/semaphore-backup.md) (Italian: [docs/semaphore-backup.it.md](docs/semaphore-backup.it.md)); example playbooks with their proof status: [integrations/ansible/semaphore](integrations/ansible/semaphore/README.md).
- **Backup and restore from the app** — *Settings → Backup*: download the installation as one file (Full, LAN only, WAN only, or part by part), password-protected when it holds credentials; restore reads the file first, sets the current state aside, and writes only what you ticked.
- **Tags and one map filter** — give devices your own tags (what they are for, how much they matter), managed in *Settings → Tags*, one list for the installation. The filter bar switches between **VLAN, tag and device type**: the chosen devices stay lit on the floor plan and in the rack, everything else fades, and the header says which filter is on. Tags are written by you only.
- **Who to call** — a supplier list per project (name, phone, hours); each device names its supplier, contract and expiry. A tile at the bottom of the device panel, and a printable one-page sheet from the user menu: who looks after what, the internet lines with their circuit, and what has nobody to call.
- **Fiber drawer** — a passive 1U drawer whose vertical slots show the openings of the connector you declare (LC duplex or quad, SC, SC duplex, ST, FC, MTP/MPO). A window composes it slot by slot, with blank plates: drag a module, or tap it and sweep over the slots with a finger. Ports follow the modules, and before you apply it says which cables sit on ports that move. A cable that is not fibre — or is the other family, single-mode against multimode — on a fibre-only panel is flagged in the cable's panel.
- Catalogue of NVR, SD-WAN edge, VPN concentrator, door controller and panelboard; stacking (StackWise, VSF, Virtual Chassis, IRF) and HA pairs; UPS and PDU outlet groups. Outlets are dragged: move one with its cable, drop a new one from the library (17 connector types), remove it with Del.
- **Network presence**, a round that runs by itself on the server (the free *Presence* level): with the page closed, the server checks that every documented IP still answers and prepares **proposals** for devices whose address changed — nothing reaches the document until someone approves. Interval of 1, 6, 12 or 24 hours and a time window on the server's clock, **Check now**, one check at a time and never over manual work; a sub-header indicator, a proposals box in the Overview and **Apply** with a mandatory "before" snapshot and an undo point. Off by default, per project.
- **A Settings window** (user menu, administrators only): **notifications** by mail (SMTP), **Telegram** or a **generic webhook** (JSON, Slack/Mattermost, Discord, Teams), with a **Test** button per channel and rules for when to notify (right away, hourly, daily; a daily maximum; quiet hours). When a Verify finds something new, one message goes out with everything waiting; nothing is lost if it is outside the hours. Passwords, tokens and webhook addresses stay on the server and never come back to the browser or into a log. A **Catalogues** tab shows the CC0 hardware catalogue's version and lets you check (one button, which also says what would change) and update it, and choose **where it is downloaded from** (a repository, with an optional branch, or a folder on the computer — saved with the installation); the same page updates the **OUI** (MAC → vendor) and **PEN** (SNMP enterprise number → vendor) lists from the internet or from files, with a refusal when a new list shrinks too much and a "back to the previous one". The AI assistant's configuration lives here too. **How people sign in** — a six-digit code from an authenticator app as a second factor, and sign-in through the company's OpenID Connect provider with a group-to-role mapping — and a **permissions table** (which role may do which protected action) sit in **Users and access**.
- **Power cables are objects.** Click the cable from a PDU or UPS outlet to a device's inlet and its card opens: type (C13–C14…), length, colour and note, written by you and never guessed, and **Restore** to put the recorded connection back. The connection stays written on the outlet; the cable record only adds data and stable ids. The cables are a chapter of the PDF dossier, a CSV, part of the JSON export and the REST API, and **labels** (one per cable, two lines, CSV or PDF on Avery / Dymo / a generic grid, with a copies field).
- A declared life-cycle status (planned, in service, out of service…) that changes how silence is read: a planned device that stays quiet is expected, not a fault.
- **VMs under their host** — hypervisor, home lab, storage array or NAS: a VM list plus a VM card (identity, network, resources, handover), several vNICs, optional SNMP polling kept apart from what you declared. The Verify run records beside the state you declared whether the network sees the VM (an answer is proof, silence is not), and a yellow icon says when the two disagree; an optional switch lets the run set the state, never over one you set by hand. A VM can declare its life cycle (planned, staged, failed, decommissioning), and the Verify run does not accuse one of vanishing from the network. Drag a discovered tile onto its host to absorb it; a machine is documented once.
- **Operating system and firmware are two fields.** Pick the system from a list and its logo, in colour, shows next to the device name; the firmware or version stays free text. Logos appear only for what you declared (or, in headers, what an authoritative reading says): nothing when the OS is unknown.
- **A card when you rest the pointer on a floor-plan device** — the logo of the OS you declared before the name; then type, brand and model, the assigned user, address, MAC, VLAN and **where the cable ends**: the device or switch port it reaches through wall sockets and patch panels, not the socket in the middle. A state line appears only when something measured it, with the word and the reason; a missing fact is simply not shown. Read-only: it changes neither the selection nor the project.
- **Time Machine — how the project changed over time, and how it was** — a bar under the map (closed at first, open it from its tab; the rack keeps its full height): the number of nodes and cables over time, a point for every snapshot of the project, the change journal and the Verify runs. The **mouse wheel zooms the time window** around the pointer, from a year down to 15 minutes; Shift + wheel or dragging scrolls it. Click a snapshot and the page shows the project **as it was, read-only** — plan, rack and properties — with a strip under the bar and a *Changes* tab in the right panel that says what changed since, field by field (*before → after*; a click takes you to the field), with what a Sync merely filled in kept apart; *Back to now* gives the live state back, unsaved work included, and *Restore this version…* first saves the project as it is now. Snapshots are thinned, never thrown away: all of the last 48 hours, then hourly for a week, daily for three months, weekly for a year, monthly after. Administrators only.
- Sub-header with breadcrumb, active filter and project stats (and a *Read-only* mark for a viewer account); multiple projects; a focused dark UI.

**🏢 Organization (multi-site)**
- The floor above a project: an organisation — with its **logo, which the dossier cover shows together with the company name and the project's site — only for projects linked to a site** — and its sites (each a *reference* to its project), the WAN uplinks each one buys and the links between sites.
- A link answers two questions on two fields — **transport** (internet, MPLS, VPLS, VXLAN…) and **tunnel** (IPsec, GRE, WireGuard…) — and says which WAN lines carry it.
- The map takes the place of the floor plan, with a drawer of tables under it (sites, links, WAN lines, coherence) and a tile that filters the link types; a coherence audit that keeps incoherences and gaps apart and names every check it could not run.
- **A geographic view of the same map, on real streets:** give each site a position (typed, proposed from its address, or read from the DCIM — always chosen by you) and the sites appear as circles on an OpenStreetMap map, with their links, as a page of the dossier too. The tiles are fetched and cached by your own server, so the browser still talks to nobody; the one thing sent out is the address you press **Find** on.
- Fills itself from NetBox circuits and VPN services; prints a WAN chapter in the dossier with a recovery card per line and per link.

**📊 Dashboard**
- Three standing questions in three columns — **LAN** (is the document complete?), **Conformance** (does it still match reality?), **Expansion** (how much can I grow?).
- Every cell carries a number, a plain-word verdict and the **provenance** of the figure: declared, measured with a date, derived, or *not declared* as a dash.
- A health dot and verdict per column, a since-last-read delta, and a stale green that degrades after seven days without contact.
- Every row opens in place and leads to where the thing is edited: a cable traces its physical path, a VLAN opens its panel.
- A bar with the **Summary** and one entry per card — LAN, Conformance, Expansion, **Recoverability (DR)**, **Security & Services**, **Health** — each opening full screen. A footnote under each names what it is *not* looking at.
- **Device labels**: the place written on the device itself (`s=Server Room; r=Main Rack; u=26 | free text`, in the field every device already has), read back and compared with the project. Open the **Location** row: once, three steps (how it is written, what would be written for each device with its CLI lines, the vendors InfraNet has no line for — one entry per vendor, with the assistant able to propose it); every day, a device that says another place gets **Apply** / **Ignore**. InfraNet never writes to a device: it prepares the text (CLI, Ansible draft, CSV).
- Reports: free ports, port descriptions (grouped by device), L3 map, change history — with CSV.

**📡 Live SNMP**
- v1 / v2c / v3 discovery of interfaces, VLANs, LAG, LLDP/CDP neighbours and ENTITY-MIB inventory; wireless associations from the bridge FDB and the L3 neighbour table.
- Read-only live cards (system, spanning-tree, Printer-MIB, HOST-RESOURCES, UPS/ATS) that never overwrite what you typed. The spanning-tree card shows the version the switch speaks (STP, RSTP, MSTP, or Cisco PVST+, Rapid-PVST+ and MST), the root, the root port and the blocked ports of the default tree — named *VLAN 1* or *instance 0 (CIST)* where the Cisco mode proves it — and a blocked port — or every member of a blocked Port-channel — gets a thin diagonal line on its LED — a reading, never a verdict.
- Topology walk, off-segment discovery through the SNMP ARP table, port mapping by ifName, deep scan with confidence scoring, mDNS/SSDP/ONVIF listen; one device per chassis — the rows of one box (several NICs, one gateway per VLAN) are folded together on authoritative keys only (its own IP table, serial number, the SNMPv3 engine read without credentials, mDNS UUID), never on a name or a MAC; the imported device remembers its addresses, and you can join rows by hand when nothing can decide. An address silent to ping is also tried on TCP, so a path that rate-limits ICMP does not hide hosts.
- A port shut on purpose is told apart from one simply without link, in the rack, the PDF and draw.io. A port without link for three verifies is **grey**, like an empty one; the warning sits on its **cable** (dashed and faded), and a port whose cable was removed goes back to neutral at the next Verify.
- **What is a port is decided by what the device proves, for any vendor or firmware.** A switch running Linux can answer with its own CPU NIC, its bridge and its management VLAN as "interfaces", next to the real ports: children such as `lan1.10` become logical sub-interfaces, and the ambiguous ones are listed under **Service interfaces** in the node panel, where you choose *Service / It is a port / Ignore* per name — nothing shifts the port numbers. A read that comes back incomplete (the bridge table cut by a timeout) decides nothing and never adds ports. *Interface health* counts the ports only.
- **The cable chain in one line on the switch port.** Write `p=PP-A-2; w=WA-02 | office 3` (patch panel port, wall socket; an optional `s=Office 2` names the room of the socket, checked against the floor plan) in the port description: when a device is seen there the Sync draws, as inferred, the patch cord, the in-wall run and the device, through the panel; Verify says which segment the drawing contradicts, or which name the project does not have. Cables you drew are never touched.
- **A neighbour heard through an unmanaged switch is not a cable.** An unmanaged switch forwards LLDP, so the switch above "hears" a PC two hops away; the proof it is not a direct cable is on the same port's MAC table (many MACs, or the MAC of a documented device), and such a neighbour is reported as *behind a shared segment* instead of being drawn.
- **Reality Check / Drift Report** — ten categories: consistent ports, state discrepancies, hardware identity changed, IP change on the same MAC, documented-but-absent, not verifiable, on-network-but-undocumented, ghost cables, cables on a shut port, connectors and cable chain.
- **Honest presence** — red only from a signal a live host cannot suppress; a merely silent device, or one on a subnet the sweep never reached, is *not verified*, never wrongly absent.
- One click per row: update the document, ignore until the condition changes, investigate; **Adopt** undocumented devices.
- DHCP lease import for MAC ↔ IP across all VLANs (an identity map, not a liveness probe); BYOD collapse with the reason on each row; a management-VLAN role.
- IPv6 treated like IPv4, with the same padlock and Neighbour Discovery presence.

**🔄 DCIM / IPAM sync (NetBox)**
- Console ports land on the rear of the device, and a panel whose ports are all fibre comes in as a fibre drawer with its connector; power inlets and power cables come in too.
- Read-only import into a new project: sites, racks (front and rear), devices, interfaces, patch-panel cabling, PDU outlets, VMs, IPAM prefixes (with their scope) and VLANs (with their group), circuits and VPN services, and the wireless side — radios, SSIDs with their VLAN, security and cipher, each radio's width, power and role, and the wireless links between radios with their distance and status. A VM comes in with its notes (description and comments), its life cycle, its tagged VLANs on the host's trunk, both IPv4 and IPv6, and — read-only — its disks, cluster and each card's MTU, VRF, parent and bridge; what InfraNet has no place for (serial, tags, custom fields…) is counted in the preview.
- A cable keeps what NetBox says about it: its category (Cat 3 to Cat 8, OS1/OS2, OM1 to OM5), the medium its type declares, its length in any of NetBox's six units, its label, its status, and its description and comments. A port keeps the speed NetBox declares (kbps converted to Mbps, never rounded into a number nobody wrote), which the Verify run compares with the one it measures; its duplex too, and a cable warns when its two ends declare full against half. Its MTU is kept as well, and a cable warns when the two ends declare different values. A cable takes its PoE class from the end that supplies power.
- Every import is a list of decisions — what does not come across is declared, not dropped (a WLAN not in service, a VLAN number that two sites name differently, a planned wireless link, the IP NetBox holds for a passive panel, a cable type InfraNet has no medium for); a re-import compares without writing. One site is one project: importing the same sites again warns you first, and each imported project starts with a named snapshot of what arrived.
- Write-back to NetBox is a paid module (dry-run diff, never deletes).

**🔗 LAG detection**
- Four-level cascade: `ifStackTable`, IEEE 802.3ad, LACP actor state, and parallel LLDP adjacencies **where one end reports the aggregate** — parallel cables alone are never called a LAG.
- Coherence checks: uniform member speed and VLAN, LACP mode across both ends, no single-member bundle, no members straddling two devices unless they are one logical switch.

**🏷️ VLAN & IPAM**
- Access and trunk detection, Q-BRIDGE bitmaps with a VTP fallback, auto-derived trunks, a site default native VLAN, one-click isolation across the whole map.
- A cable's colour comes from one decision: one VLAN, a trunk, a routed link (no VLAN) or two ends that disagree (neutral, flagged).
- Per-VLAN IPAM occupancy, prefix-first IPAM, duplicate and overlapping address audit (IPv4 and IPv6, compared by identity), L3-lite gateway map.

**📶 Wireless**
- Up to 8 radios per device, each with its own SSID, band, channel, security, cipher and VLAN; a radio only connects to a radio; the SSID VLANs make the wired uplink a trunk.
- The cipher is NetBox's own vocabulary (Auto, AES, TKIP) and TKIP is flagged: a warning with WPA2, an error with WPA3, which requires AES. WEP is a security choice only to document a network that exists, and it is an error.
- Wi-Fi clients are read from the access point or the controller, through the published tables of the vendors (Cisco wireless controllers, Aruba Instant, MikroTik, Ubiquiti airOS); a table is asked only of a device that declares that vendor.
- A radio also declares its channel width, transmit power and RF role (access point or station); a radio link carries its distance, status, description and its own security. What the DCIM says of a WLAN (owner, group, scope, description) is shown read-only under the SSID.

**🧵 Cabling**
- **Route an existing cable through passives** — switch → patch panel → socket → device, panel to panel between two cabinets, a switch behind a wall socket, two sockets bridged in the cabinet; a run to a socket is a permanent link, a jumper between panels of one cabinet a patch cord.
- **A history per cable** — besides the log by date, the History groups every line about one connection (drawn, routed, hop removed, changed with before and after, deleted).
- Segment editor on the TIA-568 hierarchy, copper and fibre reach validation, end-to-end physical path trace, progressive patch-panel numbering.
- The passive layer stays true by derivation: the run inside the wall never changes, so the wall socket is derived from the switch port.
- Printable label sheets (Avery, Dymo) and CSV.
- **One port, one cable.** A device with a single port has one cable: after a move the old deduced cable goes, and a camera behind an unmanaged switch gets one cable; a cable you drew or an LLDP/CDP one is never overruled, and a phone with a PC behind it keeps its two.

**🕓 History & automation**
- One **Automatic monitoring** scheduler (Light / Full), opt-in autosave, a verification timeline with a trend, and restorable snapshots kept outside the project file.

**🤖 AI assistant**
- Bring-your-own-key, OpenAI-compatible, local by default. The context is built from the same allowlist as the REST API, so credentials physically cannot leave; a "Show what leaves" button previews it. Links carry their proof state; the organization’s sites and WAN links are sent only if you switch that scope on (off by default, and never street addresses, circuit ids, public IPs or keys).
- *InfraNet computes, the AI narrates*: gaps, free IPs and drift are pre-computed facts; answers carry clickable citations and a check flags any IP or MAC not in your data.
- Advisory, never auto-applied: Ansible drafts, an onboarding copilot, deterministic health alerts.

**📤 Exports & hand-over**
- A vector **PDF dossier**: the cover page and change history are always in; the sections you tick come on top. Includes an audit-ready asset register, a Recoverability section and a WAN chapter.
- Rack SVG, a native editable **draw.io** diagram (one layer per VLAN) and cable-label sheets.
- A read-only REST API and a ready-made Ansible inventory.

**🔒 Security & 🌍 Bilingual**
- Session auth with admin, technician and viewer roles — a viewer's page is read-only too, not only the server —, a rate-limited login, a loopback bind and secrets structurally excluded from every data surface. See [Security](#authentication--roles).
- Complete Italian and English interface, onboarding and a ~103-page manual, guarded by an `it ↔ en` key-parity test.

---

## Architecture

A single Node/Express backend serves a static frontend and persists each project as a JSON file — no database, no cloud.

```text
infranetpro/
├── server.js · auth.js · utils.js   # Express bootstrap, session auth (bcrypt), shared helpers
├── server/                          # Backend modules: projects store, netscan, classify, PDF/label render, AI, routes
├── drivers/snmp.js                  # SNMP v1/v2c/v3 driver (poll / probe / neighbours)
├── engine/                          # Plugin engines: sysobject-engine, oui-engine, fusion-scorer
├── plugins/ · plugins/oui/          # Seed vendor catalogs (sysObjectID + OUI/MAC), zero-database
├── data/                            # oui-db.json (IEEE snapshot) · pen-db.json · device-type catalogue (factory copies) · catalogs/ (lists updated from the app) · ai-config.json (git-ignored)
├── lib/                             # Pure shared logic (browser + tests)
├── src/                             # Frontend ESM bundled by esbuild → dist/app.bundle.js
├── styles/                          # Modular CSS (partials + design tokens)
├── netmapper.html · login.html · export.js
├── test/ · tools/                   # Regression suite + syntax check
└── projects/ · users.json · .session-secret   # Runtime data (git-ignored)
```

- **Minimal-tooling frontend** — the only build step is a lightweight esbuild bundle of the `src/` modules; the pure `lib/*.js` and `export.js` stay classic static assets by design.
- **File-based storage** — each project is a plain JSON file (easy to back up and version-control); the floor-plan image is a sidecar asset, so saves stay fast on large maps.
- **Internal plugin model** — discovery intelligence grows through local SNMP/sysObjectID/OUI plugins and self-contained drivers.
- **Tested core** — a dependency-free regression suite; CI also runs a syntax check, an ESLint gate, a `tsc` JSDoc type check and a real-browser end-to-end suite.

The module-by-module layout, the data flow and the conventions are in [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Requirements

- [Node.js](https://nodejs.org/) ≥ 22 and npm ≥ 10.
- Network access: UDP 161 to the managed devices.
- No external database. [Docker](#docker) is optional — bare-metal Node works exactly the same.

---

## Installation

```bash
git clone https://github.com/muttley1973/infranetpro.git
cd infranetpro
npm install        # also builds the frontend bundle (postinstall)
npm start          # or: node server.js
```

Open **http://localhost:8421**. On first start an **admin** account is created with a random password, printed once in the console; the server does not force a change, but the page shows a reminder until you make it, from the user menu (**Change password**). On Windows, double-click `avvia.bat`.

> **Prefer `git clone` over "Download ZIP".** The frontend bundle is a build artifact and is git-ignored; `npm install` rebuilds it, so a clone always runs the current code. A ZIP has no `.git`, cannot tell you its version and does not update. To confirm you are current: `src/app.js` exists and there is **no** root `app.js`.

---

## Docker

No Node install required: the image builds the frontend internally and keeps all data in a named volume, so it survives re-creation and upgrades.

```bash
cp .env.example .env          # then set SESSION_SECRET=<random>  (openssl rand -base64 48)
docker compose up -d --build
```

Open `http://<host-ip>:8421`. The generated **admin** password is in the container log: `docker compose logs infranetpro`.

- **Default — host networking** (`network_mode: host`): the container sees your real network, so discovery is complete (ARP → MAC → vendor, SNMP, LLDP/CDP). It needs a **Linux** host and publishes the login-protected UI on the host's interfaces — keep it on a trusted network, use a VPN or a TLS reverse proxy for outside access, never expose it to the internet. `HOST=<ip>` binds it to one address.
- **Isolated variant** — `docker compose -f docker-compose.bridge.yml up -d --build`, for Docker Desktop or a sandbox behind a proxy: SNMP discovery works, but ARP-based MAC/vendor detection does not. It binds host-loopback by default; `BIND_ADDR=0.0.0.0` reaches it from the LAN.
- **Plain `docker run`** — `docker build -t infranetpro .`, then run with `--network host --cap-add NET_RAW -e SESSION_SECRET=… -v infranet_data:/data`.
- The container runs as the non-root `node` user, and every secret lives on the volume, never in an image layer.
- **Vendor lists and hardware models updated from the app** (Settings › Catalogues) are written to `/data/catalogs`, on the volume, so they survive a new container; the copies inside the image are the fallback and are never modified.
- **Upgrading:** `git pull`, then `docker compose up -d --build`; the volume is kept. Back it up first (see [Backup and upgrade](#backup-and-upgrade)). **If your container was created before 2.20.0, copy the organization out before you upgrade** — it used to live inside the container, not on the volume: `docker cp infranetpro:/app/data/organization.json .`, then, after the upgrade, `docker cp organization.json infranetpro:/data/organization.json`.
- **If the data cannot be written after an upgrade** (a volume created before 2.11.10, when the container ran as `root`): Docker sets the owner only when a volume is created, so the files stay owned by `root` and nothing is saved. The app says so (a red strip for the administrator, and a line in the log). Fix, on the host: `docker exec -u root infranetpro chown -R node:node /data` — it changes only who owns the files. No restart needed.
- **Time zone:** the container runs in UTC unless you set `TZ` (for example `TZ=Europe/Rome`); quiet hours and the time of the automatic round follow it.

| Volume path | Holds |
|---|---|
| `/data/projects` | saved projects + image assets |
| `/data/skins` | uploaded panel skins |
| `/data/users.json` | user accounts (bcrypt hashes) |
| `/data/api-tokens.json` | REST API tokens (SHA-256 hashes) |
| `/data/ai-config.json` | AI assistant configuration, including the BYO key |
| `/data/dcim-config.json` | DCIM/IPAM instance and token |
| `/data/settings.json` | notification channels (mail password, Telegram token, webhook address) and rules |
| `/data/settings-log.json`, `/data/settings-notify.json`, `/data/settings-deadlines.json` | the settings log, the queue of notices waiting to go out, the expiry dates |
| `/data/organization.json` | the organization: sites, WAN lines, inter-site links and the company logo |
| `/data/tags.json` | the list of tags |
| `/data/catalogs` | vendor lists and hardware models updated from the app |
| `/data/.session-secret` | session signing secret, when `SESSION_SECRET` is not supplied |

---

## Backup and upgrade

**From the app:** *Settings → Backup* downloads one file with what you choose (the table below is what goes in) and restores it, on this or on another installation — see below. **By hand:** everything InfraNet Pro keeps is plain files. Copy them **while the server is stopped** (or at least not saving), and keep the copy somewhere safe: it holds credentials.

| Native install (next to `server.js`) | Docker (on the volume) |
|---|---|
| `projects/` (projects, images, history) | `/data/projects` |
| `skins/` | `/data/skins` |
| `users.json`, `api-tokens.json`, `.session-secret` | `/data/users.json`, `/data/api-tokens.json`, `/data/.session-secret` |
| `data/organization.json` (sites, WAN lines, links, logo) | `/data/organization.json` |
| `data/tags.json` (the list of tags) | `/data/tags.json` |
| `data/settings.json`, `data/settings-log.json`, `data/notify-state.json`, `data/deadlines.json` | `/data/settings.json`, `settings-log.json`, `settings-notify.json`, `settings-deadlines.json` |
| `data/ai-config.json`, `data/dcim-config.json` | `/data/ai-config.json`, `/data/dcim-config.json` |
| `data/catalogs/` (lists updated from the app) | `/data/catalogs` |

The names `notify-state.json` and `deadlines.json` become `settings-notify.json` and `settings-deadlines.json` in Docker: rename them when you move from one to the other.

**Upgrade (native):** stop the server, `git pull`, `npm install`, start it. **Upgrade (Docker):** see [Docker](#docker). Neither step touches your data. **From 2.21**, a project moves to a new format when you open and save it, and an older version warns when it opens it: take a backup first, or try the new version on a copy.

**Restore by hand:** stop the server, put the files back where they were, start it. The saved projects open as they were.

**Backup from the app** (administrator): five parts — *Projects* (with photos, history and the tag list), *Organization*, *Settings* (notifications, expiry dates, permissions, SSO, AI, NetBox), *Access* (users and API tokens), *Library* (skins, updated catalogues) — and three ready choices: **Full**, **LAN only** (the projects), **WAN only** (the organization). The file is compressed and, with a password of 8 or more characters, encrypted with AES-256-GCM; **there is no way to recover a lost password**. *Without credentials* needs no password: Settings and Access stay out and the SNMP credentials of the projects are blanked. `.session-secret` is never included (it only signs cookies; the second-factor secrets are in the users file). To restore, choose the file and press *Read the file*: you see what it holds and what it would replace, and nothing is written. *Restore* then sets the current state aside in `data/backups` (`/data/backups` in Docker; `INFRANET_BACKUP_DIR` moves it), keeps the last 5, writes only the parts and projects you ticked, never deletes what the file lacks, and refuses a file made by a newer version. After restoring Access, sign in again if the page asks. `INFRANET_BACKUP_MAX_MB` (default 512) is the largest file the restore accepts.

---

## Configuration

Everything is an **environment variable** — no config file.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `8421` | TCP port |
| `HOST` | `127.0.0.1` | Interface to bind; keep loopback unless behind a proxy or VPN (`0.0.0.0` in a container). A non-loopback value prints a startup warning, which `INFRANET_TRUST_PROXY=1` silences |
| `SESSION_SECRET` | *(auto)* | Session signing secret |
| `INFRANET_PROJECTS_DIR` | `./projects` | Projects and image assets |
| `INFRANET_SKINS_DIR` | `./skins` | Uploaded panel skins |
| `INFRANET_CATALOGS_DIR` | `./data/catalogs` | Where the catalogues updated from **Settings › Catalogues** are written (OUI, PEN, hardware models). The factory files in `data/` are never touched and remain the fallback; the Docker image sets it to `/data/catalogs`, inside the volume |
| `INFRANET_USERS_FILE` | `./users.json` | User accounts |
| `INFRANET_API_TOKENS_FILE` | `./api-tokens.json` | REST API tokens |
| `INFRANET_AI_CONFIG_FILE` | `./data/ai-config.json` | AI configuration (holds the BYO key) |
| `INFRANET_DCIM_CONFIG_FILE` | `./data/dcim-config.json` | DCIM/IPAM configuration (holds the token) |
| `INFRANET_ORG_FILE` | `./data/organization.json` | The organization: sites, WAN lines, inter-site links and the company logo; the Docker image sets it to `/data/organization.json` |
| `INFRANET_SETTINGS_FILE` | `./data/settings.json` | Settings: notification channels and rules (holds the mail password, the Telegram token, the webhook address); its log and queue sit beside it |
| `INFRANET_DEADLINES_FILE` / `INFRANET_NOTIFY_STATE_FILE` / `INFRANET_SETTINGS_LOG_FILE` | beside the settings file | The expiry dates, the queue of notices and the settings log; by default they sit next to `INFRANET_SETTINGS_FILE` (`…-deadlines.json`, `…-notify.json`, `…-log.json`) |
| `INFRANET_SESSION_SECRET_FILE` | `./.session-secret` | Where the auto-generated secret is kept; point it at a persistent path when the code directory is read-only |
| `INFRANET_AI_KEY` / `INFRANET_AI_ENDPOINT` | *(unset)* | AI key from the environment (off disk); the endpoint, when set, wins over the saved one so the key cannot be redirected |
| `INFRANET_DCIM_URL` / `INFRANET_DCIM_TOKEN` | *(unset)* | DCIM instance and token from the environment |
| `INFRANET_TILES_URL` | OpenStreetMap tiles | The background of the Geographic map: a tile URL template (`{z}/{x}/{y}`) of any service that serves PNG tiles; `off` switches the background off. The server fetches and caches the tiles (two at a time, seven days, 300 MB) — the browser never talks to the provider. Also `INFRANET_TILES_ATTRIBUTION` (text to show for a non-OSM service) and `INFRANET_TILES_DIR` (cache folder, default `./data/tile-cache`) |
| `INFRANET_GEOCODER_URL` | OpenStreetMap Nominatim | Where **Find from the address** (a site's position) looks an address up. Any Nominatim-compatible service; `off` disables it and nothing is ever sent. The server asks, never the browser; one request a second, answers kept for a day |
| `INFRANET_TRUST_PROXY` | *(off)* | Set `1` behind a TLS reverse proxy: secure cookie, trusts `X-Forwarded-*` and counts logins per real client instead of per proxy |
| `INFRANET_LOGIN_IP_MAX` | `100` | Failed logins one address may make in 15 minutes |
| `INFRANET_LOGIN_CONCURRENCY` / `INFRANET_LOGIN_QUEUE` | `2` / `8` | Password checks at once / waiting; beyond that login answers `503` with `Retry-After` |
| `INFRANET_FILE_MODE` | `600` | Permissions of the files that hold credentials; anything that grants access to others is ignored |

The four `*_FILE` paths let a deployment keep every secret on one persistent volume; the Docker image sets them to `/data/…`.

**Address for QR codes.** It is not an environment variable: an administrator writes it once in *Settings › Phone*, as the phone would type it — `http://infranet.home.lan:8421` (a name your router or DNS resolves), `http://192.168.1.50:8421` (keep that IP fixed in the router) or `https://rete.example.com` behind a reverse proxy. `localhost` does not work from a phone, and InfraNet does not create DNS names. Test the QR shown there before printing; if the address changes, print the labels again. Without Docker the server listens on `127.0.0.1` only: start it with `HOST=0.0.0.0` for phones to reach it, on the internal network only.

> ⚠️ InfraNet Pro is designed for **internal, trusted networks**. Do not expose it to the internet without a reverse proxy and TLS (and `INFRANET_TRUST_PROXY=1`).

---

## Usage

1. **Create a project** — *New Project*; each one keeps its own devices, cables, VLANs and layout.
2. **Add devices** — *Add Device* on the rack or the floor; set hostname, IP, icon and port count.
3. **Poll via SNMP** — select a device → *Poll* → driver and credentials → *Poll*. It fills in hostname, interfaces (speed, state, duplex), LAG, VLANs and LLDP/CDP neighbours.
4. **Auto-discover** — *Discover Subnet* on one or more CIDR blocks (a list, or ticked from the networks the server is connected to and the subnets you declared; scanned one after the other, each with its own community if you give one — the one used by the devices you already documented there is offered for you to confirm), then *Walk Topology* from a seed device to pull LLDP neighbours and draw the cables.
5. **Manage cables and VLANs** — click a cable for its mode, native and allowed VLANs; click a port LED for the interface detail and its VLAN.
6. **Verify** — compare the document with the live network and work through the rows.

---

## SNMP Integration

| Driver ID | Protocol | Notes |
|---|---|---|
| `snmp-v1` | SNMPv1 | Legacy; community string |
| `snmp-v2c` | SNMPv2c | Recommended for most switches |
| `snmp-v3` | SNMPv3 | authPriv / authNoPriv / noAuthNoPriv |
| `auto` | v1 + v2c + v3 | **Discovery only**: probes every version in parallel and keeps what answers |

- **Universal discovery.** The *Scopri* dialog scans with `auto`. A v2c host is imported with data; a **v3-only** host is detected without credentials and flagged **"v3 da configurare"** — fill the credentials in **Properties → Integration** and *Sync*. The Integration panel works for any device with an IP, not only rack devices.
- **SNMPv3 fields:** username; auth `MD5`, `SHA` (SHA-1), `SHA224`–`SHA512`; privacy `DES`, `AES` (128), `AES256` (Blumenthal) or `AES256R` (Reeder — the agent's variant must match, a wrong one shows up as a timeout); passphrases ≥ 8 characters; an optional **context name** (HP JetDirect needs `jetdirect`). A protocol name the driver does not know is refused with an error, never replaced by another.
- **MIBs used (standard, vendor-neutral):** IF-MIB (`ifTable`, `ifXTable`, `ifStackTable`) · EtherLike-MIB (`dot3Stats`, for the port's live reading) · IEEE 802.3ad · BRIDGE-MIB (including the spanning-tree default tree), RSTP-MIB (the spanning-tree version) and Q-BRIDGE-MIB · LLDP-MIB and CISCO-CDP-MIB · Cisco VTP and CISCO-STP-EXTENSIONS-MIB (the Cisco spanning-tree mode, only on Cisco devices) · SNMPv2-MIB · ENTITY-MIB · Printer-MIB and `hrPrinterStatus` · HOST-RESOURCES-MIB · ENTITY-SENSOR-MIB (temperature, fans, power supplies, voltages).
- **Live cards** (system, spanning-tree, Printer-MIB, HOST-RESOURCES) are read-only, appear only when the device exposes them and never overwrite manual fields. Printer-MIB is read in an isolated single-concurrency pass, because weak agent stacks truncate it otherwise.
- **Live port reading.** Click a switch port and the *Live reading* fold in its properties asks the device over SNMP how the port is right now: bytes and packets with the current rate (two readings three seconds apart), errors and discards with the detail only where it is not zero, how long the port has been in its state, speed, duplex and MTU. Nothing is stored in the project — counters change every second — a row turns amber only if an error counter *rose* between the two readings, and a column the device does not publish is "not read", never zero. Administrators only; standard IF-MIB and EtherLike-MIB only.

- **Device health, read at every Sync.** After the main read, a separate pass asks each switch, router, firewall or SD-WAN device for the state and the error, discard and FCS counters of all its interfaces, and for its environmental sensors (temperature, fans, power supplies, voltages — ENTITY-SENSOR-MIB first; a vendor's own MIB only as a fallback, and only for a device of that vendor). Two readings give a difference — *N errors between reading A and reading B*, never a rate — and a restart or cleared counters give no difference instead of an invented one. A counter or a sensor the device does not publish is *not read* / *not published*, never zero and never "all fine". The severity of a sensor is the device's own; only where it is silent does a threshold you wrote apply, marked as yours. LLDP/CDP neighbours that stop being reported (three healthy reads in a row) appear only in the verification, as information: silence is not a removed cable. A critical sensor enters the verification's to-do count and the banner stops reading "aligned"; everything else is informational. All of it is a measurement, so it lives outside the project, in the history sidecars `health.json` and `neighbors.json` — never in a save, a snapshot, an export or an undo step.
- **Tolerances.** The project panel holds the three starting numbers (temperature warning, temperature critical, interface errors from), and a single device can be the exception, field by field. Set them where the warning is — the small button on a temperature or interface row opens a panel under it with the reading on a scale and the effect written before you apply — or review every device in the table window: one row per device with its reading next to the numbers, two groups (*With their own threshold* and *As the project*), search, filters, and *Set for all* on each group. A value equal to the project's is not an exception, each change is one Undo step, and the exceptions are the only health data saved in the project.

---

## Discovery & classification engines

- **sysObjectID engine** (`engine/sysobject-engine.js`) — resolves an OID against local plugins under `plugins/`, longest prefix wins, hot reload, a failing plugin never crashes it. The seed catalogue covers common SMB and home-lab vendors; add a vendor with one file exporting `vendorPrefix`, `match(oid, ctx)` and `enrich(oid, ctx)`.
- **OUI engine** (`engine/oui-engine.js`) — MAC → vendor over a prefix trie, with the IEEE snapshot (~59k entries) committed so it works right after `git clone` — refreshed from **Settings › Catalogues** (from the internet or from files) or with `npm run update-oui`, plus vendor-specific seed plugins and virtual-NIC filtering.
- **Fusion scoring engine** (`engine/fusion-scorer.js`) — fuses every signal (sysObjectID, OS fingerprint, OUI, `sysServices`, TCP ports, banners) into one classification with a confidence, ranked alternatives and an evidence trail. **Vendor identity ≠ device type**: a vendor is identity only and a measured signal always outranks an inference. It is the single authoritative classifier, frozen by a 55-device golden test.

Plugin contract and a worked example: [ARCHITECTURE.md](ARCHITECTURE.md).

---

## Authentication & Roles

- **admin** — full control: projects, polling, users. **viewer** — read-only, with SNMP secrets redacted.
- **Technician** can read projects and edit rack, device, port and cable inventory in projects selected by an administrator. Open **Users and access → Manage access**, select **Technician**, tick the editable projects and save. Removing a check revokes write access on the server for open sessions too. Project creation, deletion, user management and SNMP configuration require an administrator.
- **What a viewer sees.** The server refuses every write, and the page agrees with it: the properties panel and the automation menu open read-only (text stays selectable, so an IP or a MAC can be copied), the library and the commands that write — Undo, the projects, the rack menu, the imports, Discover — are switched off, Delete does nothing, and a drag that starts on a device scrolls the view instead of moving it. A small *Read-only* mark next to the breadcrumb says so in every view. Selecting, opening a device, panning, zooming and opening the rack keep working. The server stays the authority; the lock in the page keeps a viewer from editing, by mistake, a document that cannot be saved.
- Users live in `users.json` (bcrypt, cost 12); login is rate-limited per address and account. Admins manage users in **Users and access** (user menu).
- **Second factor (TOTP).** An account can require a six-digit code from any authenticator app after the password (user menu → **My account**, every role): ten single-use recovery codes are shown once, a code is never accepted twice, five wrong codes end the attempt, and an administrator can remove the factor from an account whose phone is lost (Users and access). The secret and the recovery codes (stored only as hashes) never leave the server.
- **Provider sign-in (OpenID Connect).** An administrator turns on any of Microsoft, Google, AWS Cognito, Okta, Keycloak, Authentik or a generic OpenID provider in **Users and access** (user menu) — client, secret, a group-to-role mapping and the allowed e-mail domains per provider; the login page then shows a button for each and starts an Authorization Code flow with PKCE. InfraNet verifies the ID token itself (RS256/ES256 signature from the provider's keys, issuer, audience, expiry, nonce); no matching group and no fallback role means no access. Accounts are matched by provider and subject, never by name, and have no usable password. Local sign-in always stays.
- **Permissions.** **Users and access → Permissions** is a table of the protected actions of the permissions registry and a switch per role (the administrator column is fixed; a technician's switch still applies only to the assigned projects). Only the differences from the starting values are stored, and anything not on is forbidden.

**Security hardening.** Designed for a trusted LAN behind login, bound to `127.0.0.1` by default; the code has been through an application-security audit with no critical findings, and the follow-up measures are enforced by tests.

- **Secrets never leave on the data surfaces** — the AI context, the REST DTOs and the exports use an explicit allowlist; a build-failing test guards the AI context.
- **Credential files are owner-only (`0600`) and written atomically**; a damaged state file is read from its `.bak` and never copied over the good one.
- **Sessions** — `httpOnly` + `sameSite=strict`, a new id on sign-in, revoked on a password or role change; constant-work login (no user enumeration); `Cache-Control: no-store` on every `/api/*` response.
- **Baseline headers** (`Content-Security-Policy` without `eval`, `nosniff`, `X-Frame-Options: DENY`, `no-referrer`); errors return JSON, never a stack trace.
- **No command injection** (`execFile` with an argument array); scan targets are read once, sent as checked and never multicast or broadcast; the discovery crawl stays in internal address space.
- **Uploaded skins and management URLs are sanitised** — scripts, handlers and external references are stripped; `javascript:`, `data:` and `file:` never become a link.
- **The PDF export cannot be made to read the disk or hang**; a project `state` is checked before it replaces one.
- **The container is non-root** and keeps secrets out of image layers.

Details: [SECURITY.md](SECURITY.md) and [ARCHITECTURE.md](ARCHITECTURE.md) §8. 🔐 Found a vulnerability? Report it **privately** to the maintainer, not in a public issue.

---

## Project Data Model

- Each project is a plain JSON file, `projects/<id>.json`: `format`, `schemaVersion`, `id`, `name` and a `state` with `nodes`, `links` (cables, with cabling metadata, LAG grouping and pass-through `segments`), `ports`, `racks`, `lagGroups`, `vlans` and IPAM state. The floor-plan image is a sidecar asset; the state is migrated idempotently.
- History and restorable snapshots live in `projects/history/<id>/` and go away with the project.
- **Export → JSON** writes a portable envelope without SNMP credentials or credentials in backup pointers; import also accepts legacy bare state JSON.
- The secret-free device projection shared by the REST API and the exports is `nodeToDevice` in `lib/api-shape.js`; field-by-field detail is in [ARCHITECTURE.md](ARCHITECTURE.md).

---

## API Reference

Project writes require an administrator except for `PATCH /api/projects/:id/inventory`, which accepts an assigned technician's inventory and requires the current project ETag in `If-Match`. The `/api/v1/openapi.json` spec holds the machine-readable schemas for the external API.

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` / `POST` | `/api/projects` | any / admin | List projects / create one |
| `GET` / `PUT` / `DELETE` | `/api/projects/:id` | any / admin | Read / update / delete — send `If-Match` with the ETag you read and a superseded save is refused with **409** instead of overwriting in silence |
| `POST` | `/api/projects/:id/copy` | admin | Duplicate a project |
| `GET` / `PUT` | `/api/organization` | any / admin | The organisation (sites, WAN uplinks, links) with its coherence audit / replace it |
| `POST` | `/api/poll` | admin | Poll one device via SNMP — `{ driver, host, community, port, timeout }` |
| `POST` | `/api/poll-port` | admin | Read one interface live (counters, errors, state; two readings a few seconds apart, never stored) — `{ driver, host, community, port, timeout, ifName, gapMs }` |
| `POST` | `/api/poll-health` | admin | Read the state, error counters and environmental sensors of one device — the Sync's health pass; the server stores nothing, the client sends the reading to the sidecar — `{ driver, host, community, port, timeout }` |
| `GET` / `PUT` | `/api/projects/:id/history/health` · `/history/neighbors` | admin | The device-health and silent-neighbour sidecars of a project: flat scalar rows, never part of the project JSON |
| `POST` | `/api/discover` | admin | Scan one subnet or range — `subnet`, `driver`, `community`, `concurrency`, `timeout`, `safeMode`, `deepScan` (the dialog sends one request per network, one after the other) |
| `POST` | `/api/discover/plan` | admin | The plan of a list of ranges before any packet goes out — `{ ranges }` → entries to scan, wrong entries with their reason, duplicates/contained, overlaps, total and the limits |
| `GET` | `/api/discover/networks` | admin | The IPv4 networks the server is connected to (true netmask), each with whether one scan can cover it |
| `POST` | `/api/topology` | admin | LLDP/CDP neighbours of one device |
| `POST` | `/api/discover/topology` | admin | Topology crawl from one or more seeds, streamed as `text/event-stream` |
| `POST` / `GET` | `/api/auth/login` · `/logout` · `/me` | — / any | Log in (rate-limited) / out / session info |
| `GET` `POST` `PUT` `DELETE` | `/api/auth/users[/:id]` | admin | Manage users |
| `GET` `POST` `DELETE` | `/api/auth/tokens[/:id]` | admin | List, mint (shown once) or revoke API tokens |

---

## REST API (v1)

A versioned, **read-only** API for Ansible, dashboards and wikis to read the documented network as a source of truth. `/api/v1/*` authenticates with a **bearer token** (minted by an admin in **Users and access → API tokens**, shown once) and returns sanitized data only — never SNMP communities or other secrets.

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/v1/openapi.json` | — | OpenAPI 3.0 description |
| `GET` | `/api/v1/projects` | token | List projects |
| `GET` | `/api/v1/projects/:id` | token | Full inventory: VLANs, racks, devices |
| `GET` | `/api/v1/projects/:id/devices` | token | Device list only |
| `GET` | `/api/v1/projects/:id/links` | token | Cables and radio links, with both ends and their proof state |
| `GET` | `/api/v1/projects/:id/power-cables` | token | Power cables: both ends, type, length, colour and state (no free-text note) |
| `GET` | `/api/v1/projects/:id/ansible-inventory` | token | Ansible dynamic inventory (`--list` format) |

```bash
curl -H "Authorization: Bearer inp_…" http://<host>:8421/api/v1/projects/1
```

- Each link carries both ends (`device`, `port`, `portName`), `origin` (`declared` or `deduced`), the cable's declared data and `proof` — the state of the last Verify, `null` if the project was never verified. Free-text notes are not exposed.
- Each device exposes `id, name, type, brand, model, ip, mac, vlan` (derived from IP ↔ subnet), `rack`, `snmp` (a boolean — the community is never exposed) and `wireless`.
- **Ansible dynamic inventory** — `integrations/ansible/infranet_inventory.py` (Python standard library only): every device with an IP becomes a host, grouped by `type_*`, `vlan_*`, `rack_*`, `brand_*` and `backup_missing`, with `ansible_network_os` (omitted, never guessed, for unknown vendors) and a config-backup pointer (*where* the backup lives, never the config or a credential). Set `INFRANET_URL`, `INFRANET_TOKEN`, `INFRANET_PROJECT`, then `ansible-inventory -i infranet_inventory.py --graph`. Walkthrough: [integrations/ansible/README.md](integrations/ansible/README.md).

---

## Known Limitations

- **Cisco IOS Q-BRIDGE** returns empty VLAN names and bitmaps without a per-VLAN community (`public@100`) — the VTP MIB fallback is used automatically.
- **Cisco trunk VLANs** read from VTP cover VLANs 0–1023 only; VLANs 1024–4094 on such a trunk are not read.
- **SNMPv3 EngineID** is auto-discovered; entering one by hand is not supported yet — use v2c if v3 discovery fails.
- **Touch** — the map and the rack work with a finger, verified on Chrome with emulated touch only, not on a real tablet; drawing a cable and dragging from the library still need a mouse.
- **Writes to devices — none, by design.** SNMP, LLDP and CDP are only read; configuration changes stay in your own tooling.
- **Concurrent users** — no push: a superseded save is refused and says who wrote and when, but you learn of the other session at save time.
- **Storage** is file-based JSON served by one process, not built for multi-server deployments.
- **Physical path** — segment editing supports linear chains through pass-through ports; media converters are not yet offered as routing hops.

---

## Roadmap

Everything that has shipped is in [CHANGELOG.md](CHANGELOG.md). Next:

- [ ] **Per-field provenance in the schema** — every field carrying an explicit origin (declared / measured / derived). Half of it exists: the envelope and the classification of every project field; what is missing is the consumption.
- [ ] **DCIM write-back** — gated: maker-checker, dry-run, re-read after the write, a closed list of writable fields.
- [ ] **Spanning-tree verdicts** — the reading and the blocked-port mark are in; what is missing is the judgement (do switches cabled together name the same root, is it the one you declared, does a root outside the document command the tree). Per-VLAN trees, port roles and MSTP regions need vendor MIBs and a real capture of each device.
- [ ] Real PoE wattage per switch, and the vendor sensor tables not yet verified from a source (Juniper FRU, MikroTik gauges, HP/Aruba, Cisco thresholds) — the standard ENTITY-SENSOR-MIB is read.
- [ ] SQLite-backed storage for discovery and IP history, the FDB cache and the audit log.
- [ ] Internal discovery and classification hardening (richer local plugins, more real-device tests).
- [ ] Topology multi-source fusion (LLDP + FDB agreement boost; stricter unmanaged-switch detection).

**Out of scope** (parked): WebSocket multi-user push, an SNMP trap receiver, a per-VLAN community wizard, BGP4 / POWER-ETHERNET / Print MIBs, conduit and cable-tray modelling, fibre loss-budget maths.

---

## Testing

A **zero-dependency** regression suite on Node's built-in test runner — no framework, no `node_modules` for tests.

```bash
npm test              # the regression suite (node --test)
npm run check         # syntax-check every JS source
npm run typecheck     # JSDoc + checkJs type-check of the pure libs (tsc --noEmit)
npm run build         # bundle the ESM frontend modules (esbuild → dist/)
RUN_E2E=1 npm run e2e # headless end-to-end in a real Chrome — off by default
```

- The **end-to-end suite** (`test/e2e/`, Playwright on the system Chrome with `INFRANET_DEV_NO_AUTH`) drives the critical flows in a real browser on an isolated server and a temporary store.
- Coverage focuses on the pure logic that has historically broken: SNMP parsing, discovery and classification, the three engines, cable validation, IPAM and LAG audits — plus an app-wide smoke test that loads every script into a DOM stub and asserts rendering never throws.

Current local quality baseline:
- `npm run check` parses every JS source of the product — **1061** of them.
- `npm test` runs the full regression suite (currently **7,314 tests, 0 failing**) plus a real‑browser E2E suite (`RUN_E2E=1`, **195 flows**).
- `npm run release -- check` is the gate before a tag: the version in its four places, a CHANGELOG section that lists something, and the test count measured against what the suite really prints.

**CI** ([GitHub Actions](.github/workflows/ci.yml)) runs `npm run check`, `npm run lint`, `npm run typecheck`, `npm test` and the browser end-to-end suite (`npm run e2e`) on every push and pull request to `main`, on Node 22 and 24.

---

## Feedback & requests

- 🐞 **Bugs** → an [issue](https://github.com/muttley1973/infranetpro/issues/new/choose) with the **Bug report** template (steps, version, OS, logs).
- 💡 **Feature requests** → an [issue](https://github.com/muttley1973/infranetpro/issues/new/choose) with the **Feature request** template.
- 💬 **Questions and ideas** → a [Discussion](https://github.com/muttley1973/infranetpro/discussions).
- 💼 **Commercial licence, private enquiries** → [LICENSING.md](LICENSING.md).

## Contributing

Contributions are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

1. **Fork** and create a feature branch (`git checkout -b feature/my-feature`).
2. Respect the **minimal-build philosophy**: the only frontend build step is the esbuild bundle of `src/` (`npm run build`, run by `npm install` and `npm start`); the pure `lib/*.js`, `export.js` and `styles/` stay plain static assets.
3. Put decision logic in a pure module under `lib/` and unit-test it; keep the glue thin.
4. New device drivers go in `drivers/<protocol>.js`, export `poll(cfg)`, `probe(cfg)` and optionally `pollNeighbors(cfg)`, and are registered in `server/drivers.js`:

   ```javascript
   // drivers/myprotocol.js
   'use strict';
   async function poll(cfg)  { /* → { hostname, interfaces, lags, vlans } */ }
   async function probe(cfg) { /* → { reachable, hostname?, descr? } — used by /api/discover */ }
   module.exports = { poll, probe };
   ```

   ```javascript
   // server/drivers.js
   const DRIVERS = Object.assign(Object.create(null), {
     'myprotocol': loadDriver('myprotocol'),   // ← add here
   });
   ```
5. Test against real hardware or a GNS3/EVE-NG lab, then open a **Pull Request** saying what changed and why.

---

## Support

InfraNet Pro is free and open source (AGPLv3). If it saves you time, a coffee on Ko-fi funds the work that keeps new features coming. ☕

[![Support me on Ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/infranetpro)

> Need it adapted to your company's devices or APIs, or embedded in a closed-source product? Custom integration and commercial licensing are available — see [LICENSING.md](LICENSING.md).

---

## License

**GNU Affero General Public License v3.0 or later (AGPL-3.0-or-later)** — Copyright © 2026 [muttley1973](https://github.com/muttley1973). Full text in [LICENSE](LICENSE).

- Free software: use, study, share and modify it under the AGPLv3. If you run a modified version to provide a service over a network, you must make your modified source available to its users.
- A **commercial licence** is available for organisations that prefer not to be bound by the AGPL copyleft (for example, embedding it in a closed-source product), and **custom integration** to specific device APIs is offered. See [LICENSING.md](LICENSING.md).
- Distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; see the GNU AGPL for details.

---

<div align="center">

<img src="GitHub%20Images/logo-mark.png" width="52" alt=""><br>
<b>InfraNet Pro</b><br>
<sub>Built with ❤️ for network engineers who prefer developing with a coding agent.</sub><br>
<sub>If it earns a place in your workflow, a ⭐ helps other engineers find it.</sub>

<p>
  <a href="#quick-start">Quick start</a> ·
  <a href="CHANGELOG.md">Changelog</a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="https://github.com/muttley1973/infranetpro/issues/new/choose">Report a bug</a> ·
  <a href="https://github.com/muttley1973/infranetpro/discussions">Discussions</a> ·
  <a href="LICENSING.md">Commercial licence</a>
</p>

<p>
  <a href="MANUALE_TECNICO_IT.pdf"><img src="GitHub%20Images/flag-it.svg" width="18" alt=""> Manuale tecnico</a>
  &nbsp;·&nbsp;
  <a href="TECHNICAL_MANUAL_EN.pdf"><img src="GitHub%20Images/flag-gb.svg" width="18" alt=""> Technical manual</a>
</p>

<a href="https://ko-fi.com/infranetpro"><img height="32" alt="Support InfraNet Pro on Ko-fi" src="https://ko-fi.com/img/githubbutton_sm.svg"></a>

</div>

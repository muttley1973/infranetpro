# Changelog

## [Unreleased]

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **The assistant's conversation looks like Claude Code's web app.** Your question sits in a quiet box on the right, the answer is free text with no bubble, the next-step hint is a discreet card, the example questions are subtle pills, and the box you type in is one rounded frame with the send button inside it. Same icons as before.
- **A round that runs by itself on the server (the free "Presence" level).** With the page closed, the server checks that every documented IP still answers and prepares **proposals** — a device whose address changed is proposed, never changed: nothing reaches the document until someone approves. Rounds follow a schedule (every 1, 6, 12 or 24 hours, one time window, the server's clock with the daylight-saving change handled), one round at a time in the whole process, never over manual work; a round cut short by a shutdown is recorded as interrupted. In the page: a **sub-header indicator** says how the last round went and how many proposals wait (amber, with the reason, for a failed, interrupted, partial or skipped round); the **Overview** has a box with the proposals to decide and the last five rounds; **Apply** takes the mandatory "before" snapshot first, then changes the open document with an undo point and a History line, and does not save by itself; proposals already authorised ("follow the device") are applied once when the page opens. The **Automations** popover has on/off, the interval, the window, **Run now** and the server's time with a preview of the next rounds. Every route is behind the permissions registry (administrator only until the Permissions table says otherwise), nothing is written into the project document, and the History gets a line only for rounds that went wrong. The "IP changed" rule is now one (`lib/ip-renew.js`) for the Verify button, the automatic renew and the server's proposals.
- **My account.** A new entry in the user menu, for every role, opens a window with the two things that belong to one person: the **password** and the **two-factor code** of the own account (turn on, turn off, recovery codes). Until now the two-factor card lived in Settings, which only administrators see, so a technician or a viewer could not use it; Settings → Sign-in keeps the administrator's list of the other accounts, with the button that removes the factor from someone whose phone is lost. The two "Change password" entries of the menu became this one. The Permissions tab in Users and access now uses the whole width of the window.
- **Sign in with Microsoft, Google and AWS — and with Okta, Keycloak, Authentik or any OpenID provider.** **Settings → Sign-in** now lists the providers one per row (accounts: Microsoft, Google, AWS Cognito; OpenID: generic, Authentik, Keycloak, Okta), each with its own client, secret and rules, under one public address for InfraNet; the login page shows one button per provider that is on. Microsoft takes the directory (tenant) ID, Google needs nothing more than the client, AWS takes region and user pool. (Apple was built and left out: it needs a public, verified domain, which a private network does not have.) Google needs a public host name with a valid certificate as the return address. Who gets in and with which role is set per provider: group names per role, **allowed e-mail domains**, and an optional fallback role; an e-mail counts as a domain only if the provider says it is verified, and with no matching rule nobody gets in. An account is the provider plus its subject, so the same person on two providers is two accounts. The brand font and three logos (Okta, Keycloak, Authentik) are now shipped with the app. The header's assistant button moved into the Assistant panel as a gear beside the title; the Settings entries show a gear.
- **The outside services in Settings are collapsible rows.** Mail, Telegram, the webhook and the company provider each have a row with a coloured icon, a larger title, one line of summary under it («smtp.example.com · 2 recipients»), the state (Ready · Off · Not saved) and an arrow. Rows start closed; what you open stays open while the page lives. The rules card and the two-factor card stay as they were.
- **A permissions table under Users and access.** **Users and access → Permissions** lists every protected action of the permissions registry (today the four of the automatic run: view, configure, "Run now", approve proposals) with a switch per role. The administrator column is fixed — an administrator cannot lock themself out — and a switch for a technician still only applies to the projects assigned to them. Only the differences from the starting values are saved, so a value that changes in a future release still reaches whoever did not touch it; **Restore starting values** clears the choices. The server gate follows the table at once (no restart), anything unknown stays forbidden, and every change is in the Settings log. Fixed on the way: the permission gate ignored a technician's assigned projects (it never read them from the account), so no technician could ever pass it.
- **Sign in with the company provider (OpenID Connect).** In **Settings → Sign-in**, an administrator sets the provider's address, the Client ID and secret, and InfraNet's own public address (the page shows the return address to register with the provider). **Test** reads the provider's discovery document and signing keys without saving. A **Sign in with your company account** button then appears on the login page. The provider checks the person; InfraNet checks the answer — the token's signature (RS256/ES256, keys from the provider), issuer, audience, expiry and a one-time nonce, with PKCE on the way — and gives the role the groups map to (for each role, the group names, one per line; the highest role wins; **no matching group and no fallback role means no access**). The account is recognised by the provider and its subject, never by name: a person from the provider cannot take over a local account with the same name, and has no password at all. If the provider changes a person's role, their old sessions end. Local sign-in with user name and password always stays. The client secret stays on the server and never comes back; saves, tests, new accounts and denied sign-ins are in the Settings log without values.
- **A second sign-in factor: a six-digit code from an authenticator app (TOTP).** In **Settings → Sign-in**, an account turns it on with its password: the page shows the secret (and the `otpauth://` address), a code from the app confirms it, and ten single-use **recovery codes** are shown once. From then on the login page asks for the code after the password — a recovery code works too, once. After five wrong codes the attempt is dropped and the password has to be typed again; a used code is never accepted twice, and changing the password cancels any sign-in in progress. The secret and the recovery codes stay on the server (the codes only as hashes) and never come back in any answer; an administrator can remove the factor from another account whose phone is lost. Turning it on, off, resetting and using a recovery code are written in the Settings log. Local sign-in with the password alone still works for accounts without the factor.
- **Two more notification channels: Telegram and a generic webhook.** In **Settings → Notifications**, next to mail: **Telegram** (the bot token and the chat) and **Webhook** (an address and a format: generic JSON, Slack / Mattermost, Discord or Microsoft Teams). Each has its own state, **Save** and **Test** — the test sends one message with the values in the form and saves nothing, and a failure says why in words (token not accepted, chat not found, the webhook answered 500…). The bot token and the webhook address are secrets, like the mail password: they stay in a file on the server, never come back to the browser (it shows «already set» and, for a webhook, only the server's name), and never enter the log or an error message; the webhook is never followed through a redirect, and an `http` address is accepted only on this computer. The notice goes out on **every** channel that is on, and leaves the queue when **at least one** took it; a channel that fails while another succeeds is still written in the log, with its name.
- **Notices by mail: when a Verify finds something new.** In **Settings → Notifications**, the new «When to notify» card sets the rules: whether Verify notices are on, the frequency (right away, at most one an hour, or one a day after a time you choose), the most messages in 24 hours, and quiet hours (also across midnight). When a Verify run — yours or the scheduled one — finds new differences between the document and the network, finds more than last time, or finds the network aligned again, the server queues a notice; a minute-by-minute scheduler on the server sends **one** message with everything waiting, using the mail channel. A notice is never lost: outside the hours or over the maximum it waits; if mail fails it is retried after 5 minutes and the log says so once (not every minute), with the reason in words. The message carries counts and the project name, never device names, addresses or secrets. A «blind» Verify (nothing verifiable) and an unchanged one send nothing.
- **A Settings window, and the first notification channel: mail.** The user menu has **Settings** (administrators only), with five tabs: *Notifications*, *Sign-in (SSO)*, *AI assistant*, *Permissions* and *Test and log*. *Notifications* configures an SMTP server (server, port, STARTTLS / TLS / none, user, password, sender, recipients, certificate check), shows the channel's state (off · to complete · ready · not saved) and has **Test**, which sends one message with the values in the form — saved or not — and saves nothing; when it fails it says why in words (server unreachable, certificate, wrong user or password…). The password lives only in a file on the server (`data/settings.json`, owner-only): it never comes back to the browser, which shows «already set» with **Replace** and **Remove**; without encryption it is never sent to another computer. *Test and log* lists who changed what and the result of each test — never the value of a password. *Sign-in (SSO)* and *Permissions* say honestly that they are not available yet. Telegram and webhook come next.
- **A power cable is an object.** Click the cable from a PDU or UPS outlet to a device's inlet (rear view of the rack) and its card opens in the right-hand panel: the two ends, and the cable's own data — type (e.g. C13–C14), length, colour, note — written by you, never guessed. **Restore** puts the cable back on its outlet if it was unplugged or moved. The connection stays written on the outlet, as before: the card reads it from there, so there is no second copy that can disagree, and old projects open with every connected outlet already showing its cable. The record is kept in the project (`powerCables`) with stable ids on outlets and inlets, so renumbering or re-importing the PDU does not lose it.
- **The power cables are in the reports.** The PDF dossier has a **Power: cables** chapter (one line per cable: from, outlet, to, inlet, type, length, colour, note, state; it says so when the project has none); a new **Power cables (CSV)** entry in the Export menu; the JSON export carries the cable records; and the REST API has `GET /api/v1/projects/{id}/power-cables` (without the free-text note, which may hold credentials). The total length adds up only the lengths you wrote.
- **Labels for the power cables.** One label per cable, on two lines — `PDU-A · outlet 3` and `→ SRV-01 · inlet 1`, the same text the cable's card shows. **Print label** on the card makes the label of that cable; **Export → Power cable labels…** makes all of them. Formats: CSV for mail-merge (Avery Design&Print, Dymo Connect, Word), or PDF on Avery L7651 / 22806, Dymo 99010 / 11353 or a generic grid, with a **copies** field. Type, length, colour and note go on the label only if you ticked them *and* wrote them on the cable. A preview shows the label before it is downloaded; nothing is written into the project.
- **The element library starts as a narrow strip.** The strip keeps the group names and a group opens its own list over
  the map. Two arrows on its edge widen it to the full library, narrow it, or hide it altogether. The choice is
  remembered in the browser.
- **Notices are collected under the header.** A box next to the Auto-link one shows the latest message and a count, red
  for an error; a click opens the list downwards. Notices never expire and appear only there: no message floats at the top right any more, not even over a window. The path on the left keeps its room: the two boxes shorten first.
- **One look across the app:** tabs
  are underlined everywhere, each certainty grade has its own shape besides its colour, empty History lists say what
  will appear there, and the Dashboard section «Conformance» is now «Verify», with one word for work to do.
- **A device with several addresses stays one device.** A core switch with a gateway per VLAN answered a scan as four devices when the SNMP community was wrong or missing. **Discover** now also reads what the SNMPv3 discovery says without credentials (engine ID, number of restarts, start time) and folds the rows that are the same running agent; rows with an empty or different value, or with different names, stay apart. The device remembers its addresses, so a later scan of one network only finds it as *already there* and does not move its main address. For the cases no reading can decide, tick the rows and press **They are the same device**; the **+N** badge splits them again.
- **A network port on the back can be one of the device's real ports.** On a rear *Network* element, **Which port it is** picks a data or MGMT port the device already has (shown with its interface name, as imported from NetBox or read by SNMP, and where it is cabled). The element then lights with the port's state, carries its number, says where it goes on hover, and a click opens the port. It is not a second port: cables, Sync and exports are those of the port, the front panel is unchanged, and an element left unlinked is a drawing as before.
- **PDU and UPS outlets are dragged.** In the rack, drag an outlet to move it: its cable, type and group go with it (names written by hand stay, automatic `P3` names follow the position). The *Modules* library has an **Outlets** group under *Power*: drop a tile on a PDU or a UPS and the outlet slips in where the blue mark says. **Del** removes the chosen outlet, unless it feeds a device. Six more outlet types, with NetBox names: Eaton C39, HDOT Cx and NEMA L5-20R, L5-30R, L6-20R, L6-30R.
- **Label the devices: the place written on the device itself, and read back.** The *location* field every device already has (`sysLocation`) can carry the place as a short label with fixed names, the ones InfraNet already has: `s=Server Room; r=Main Rack; u=26 | free text` (short on purpose: the field holds 255 characters and what is left over is yours; ASCII, because Arista drops accents). The room is not a field of a rack or a device: it is the *Room* rectangle on the floor plan that contains the rack, and when there is none — or two of the same size — nothing is written. The device card reads the label in pieces (Room · Rack · Unit) and keeps the free text. **InfraNet never writes to a device:** it prepares the text — CLI lines, an Ansible draft, a CSV — that a person runs. The lines were written by hand on a bench of five families (Cisco IOS, Arista EOS, Junos, Aruba CX, MikroTik) and read back after a reboot; **none has been run with a playbook yet**, and the draft says so. What ends up in a configuration line loses quotes, apostrophes, backslashes, `$` and braces, so a rack name cannot close a string and add a command.
- **«Label the devices», once, in the space of the Location row.** Click **Dashboard → Recoverability → Location**: three steps that close by themselves when done — how it is written (a real example from your project), what I write (how many devices are ready, what each says now and what would be written, and the three files for the ready ones — the CLI file is complete per device: name, the address to connect to (`ssh://…`), configuration mode, the line, and the save step), and the vendors InfraNet has no line for, **one entry per vendor, not one per device**: write the line yourself, ask the assistant, or «Carries no label» (the devices leave the list; **Undo** brings them back). A device that already says the right rack and unit but not the room — or another one — is offered the same line, to add it. A bar shows how many devices already say where they are and goes up after each Sync; when none is left, the button disappears. No window.
- **Every day: a device that says another place.** Move a switch, write the new place on the device, run a Sync: the *Location* row says «1 to recheck» and lists `SW-CORE · Rack B · U 5 → Rack A · U 12` with **Apply** (the project takes what the device says: the device wins) and **Ignore** (the project stays as it is; it comes back only if the device says a different place). No window and no pop-up. A device that contradicts the project no longer counts as recoverable, like a serial number that differs. A different *room* is only noted on the device card: changing it means moving the rack on the plan.
- **Ask the assistant for the line of a vendor InfraNet cannot write.** In *Label the devices*, each vendor InfraNet has no line for has **Ask the assistant** (administrator only, with the assistant configured). It shows exactly what goes out before sending it — brand, model, platform and system description, with the device's name, addresses, MAC, serial number, location and contact removed, and nothing else of the project: it is a separate request, not the chat — and the server applies the same filter again. What comes back is a **draft** you can correct: if the model says it does not know, answers something else, or includes a command that does more than write the location, there is no draft. The draft lives only in the window: it becomes a line for that vendor when you save it, applies to that **model** until you shorten the word, and always says it was proposed by the assistant and is not tested. The *devices* scope and the *Ansible drafts* capability of the assistant switch it off (`POST /api/ai/vendor-line`, `lib/vendor-line.js`, `server/ai/vendor-line.js`).
- **The rack zoom answers at once and holds what you look at, like the floor plan.** The wheel zooms around the pointer and the buttons around the centre of the window (before, the rack zoomed around its top and drifted away); the 0.1 s animation on the rack is gone. The tooltips of the zoom controls, which sit on the right, were cut off by the window edge and looked like a dark box: they are now aligned to the button and stay inside.
- **A visible «fit» button on the rack zoom controls.** Next to the + there is now the same «expand» button as on the floor plan: it fits the whole rack to the width of the window. Until now this was only reachable by clicking the percentage, and nothing said it could be clicked.
- **The front-panel ports take the biggest size that fits their device.** The size of a port is no longer one value per class (5 px in a 1U, 7 px from 2U up): it is computed from the ports per row and the room the SFP and MGMT blocks take, with CSS container queries (`.fit-ports`, numbers from `lib/front-port-fit.js`), so it follows the real width of the panel. On your racks 359 of 419 devices got bigger ports and none overflows; every device has the **same** size (8 px) as long as it fits, so a device with few ports is never smaller than one with many; only the dense ones scale down, and only as much as they must (a 1U of 48 ports 7 px, with SFP blocks 6 px). A **2U with 64 ports** — which used to run out of its device by 23 px — now fits (5 px). The SFP rows keep to the same horizontals as the copper rows (checked to 1 px on 297 layouts), and the port number is the same 3 px in every device (a bigger number where the ports are few made the port itself look smaller; 3 px is what a 1U leaves). A 2U of 96 ports does not fit at any size (two rows only): that is a known limit, noted in the e2e test.
- **The front-panel ports are the connector, not a square.** A RJ-45 port is drawn as the RJ-45 socket (the same drawing as the rear library), an optical slot as the SFP cage, and a MGMT slot as an RJ-45 in cyan, all in the **same box as before** — square ports stay square and the SFP/MGMT slots keep their size, so the rack density does not change (measured on seven real racks, 1,162 ports: identical boxes). **Frame and contacts are a light grey (`#8b949e`) and the inside of the mouth is the dark grey of the rack itself (`#2b2b2b`, the lower end of `--rack-metal`), not black; the inside lights with the state colour** (green, red, LAG, cyan for MGMT), and the fibre connectors — LC, SC, MPO — follow the same pair: a light body with dark mouths. The glow follows the shape of the socket instead of a rectangle, and a port shut by hand (black) or with no link never glows, not even under the pointer. The spanning-tree mark is a thin bar of one colour that stays inside the connector. The state colour of a port is now `--ink`, declared in every rule that gave a port a colour.
- **The rear library has a Network group** (RJ-45, SFP, QSFP, QSFP-DD, OSFP), draggable onto the rear of a device or added from the device's **Inlets & connections** card (it was called *Rear*, but it covers the front as well: power, console, USB, network ports, fans, modules), with the same drawing the front panel uses. A network port can be flagged **MGMT** (a plain Ethernet port used only for out-of-band management, like NetBox's «management only»): its outline turns cyan and the name says MGMT.
- **A Technician role.** Between the administrator and the viewer: a technician edits the **inventory** — racks, devices, ports and cables — of the projects an administrator has assigned, and nothing else. The grant is made in *Users and access → Manage access* (pick the role, tick the editable projects) and revoking it takes effect on the server immediately, for sessions already open. A technician saves through `PATCH /api/projects/:id/inventory`, which needs the project's current ETag in `If-Match` and accepts only the inventory keys; on a project that is not assigned the page is read-only, exactly as for a viewer. Management stays with the administrator: the SNMP configuration is never sent to a technician (secrets are blank, as for a viewer) and a save that changes it, adds it to a new device, removes a managed device or VM, or moves the address of a managed device is refused with 403. The measured fields of a port stay the server's. Commands that call administrator routes — projects, Discover, Verify, DHCP, NetBox, topology, users, tokens, the assistant, JSON import — are not offered, and the page no longer asks the history routes for what a technician cannot read.
- **A Dashboard with one entry per card, each full screen.** The bar now lists **Summary** and every card — LAN, Conformance, Expansion, Recoverability, Security & Services, Health — and choosing one opens it on the whole screen. The gear that chose which cards the Summary showed (saved per user) is gone: every card is one click away, and the Summary is the three columns side by side as before. The choice of card is a preference of this machine, not of the project.
- **One line in the switch port description declares the cable chain.** `p=PP-A-2; w=WA-02 | free text`: `p=` is the patch panel port the patch cord goes to, `w=` the wall outlet (the same fixed short keys as `s=; r=; u=` on the device; any order, a space works like the `;`, and what follows `|` is yours). The Sync draws what is missing as inferred — patch cord to the panel port, wall run, device on the outlet — and takes it away when the line changes. Verify checks the line against the drawing, with no device needed: a wall run or a patch cord drawn another way, or a name the project does not have, is one row on the port, and nothing you drew is touched.
- **The outlet in the port description is used.** When a switch port description follows `outlet | free text` (`WA-02 | office 3`, or a patch panel port such as `PP1-14 |`) and names exactly one outlet of the project, the Sync puts the device learned on that port on that outlet, even where the patch panel run was never drawn (the missing cable is added as inferred — to the panel port when the wall run is drawn, so the patch panel is not skipped, to the outlet when there is no panel — and goes away when the description changes or someone draws it). When description and drawing name different outlets, nothing is moved and Verify says so.
- **«Connectors and cable chain» in Verify, and in the History.** A hand-drawn cable is never moved by the Sync: Verify lists the device («seen behind WA-02, the drawing says WA-01») with **Apply** (the cable moves and stays yours; two devices that swapped outlets are swapped together) and **Ignore**; the row goes away by itself when the device is plugged back. The History records what was moved, what was seen out of place and what came back, once each. A monitoring round that moves a cable off an outlet now leaves an undo point. A device that should be on an outlet another device holds gets no cable and nothing is moved — before, not a word either; now a row says which outlet, who holds it and whether that cable was drawn by hand.

### Changed

- **No more notice floating at the top right.** The summary of Topology (and every other message of the app) used to also appear at the top right whenever the app judged the Notices box covered. Messages now live only in the Notices box under the header; a window reports the result of its own actions with its own status line.
- **The Docker image keeps the settings in its volume.** `INFRANET_SETTINGS_FILE=/data/settings.json` (the log and the notice queue sit beside it), and the settings files are in `.dockerignore` and `.gitignore`, so a mail password, a bot token or a webhook address is never baked into an image or committed.
- **The AI assistant's configuration moved from «Users and access» to «Settings».** Same fields, same routes (`/api/ai/config`); the **Configure the assistant** button opens it there.
- **InfraNet Pro now needs Node.js 22 or newer.** Node 18 and 20 are out of support, so `engines`, the lockfile root, the README badge and the CI (which now tests 22 and 24) say 22. The Docker image already ran Node 24. **If you run the app on Node 18 or 20, move to 22 or 24 before updating.** The local control round checks Node 22 instead of 18.
- **A device tile on a shelf has one outline.** Selected, absent, in SNMP fault or in conflict, the tile now shows a single 1 px line plus the soft inner glow; the extra inner ring that sat beside the border read as a double outline.
- **In the topology view the yellow «!» (inferred cables inside a rack) sits on the top-left corner.** On the right it covered the device total. The floating notice no longer shows a scroll bar of its own.
- **Every button has the Wi-Fi button's light-blue background.** The fill of the buttons that are not solid (toolbar, full-row buttons, small toggles) is the accent at 7% with a 20% border — the same tint the Wi-Fi toggle always had — in four colour tokens (`--btn-bg`, `--btn-border` and their hover pair); solid primary buttons, «Save» when dirty and the red text of dangerous ones stay as they were.
- **A VLAN is one pill everywhere.** Wherever a VLAN is named — port and cable cards, hover popups, trunk lists, the L3 map, the right-hand tiles, Verify rows, Wi-Fi, the adopt table, the Overview lists and the VLAN filter — it is the coloured pill of the VLAN panel (dot in the VLAN's colour + «VLAN 10»), in three sizes chosen by context; the pills that already existed keep their size. Addresses and icons in those lists sit in fixed columns, left-aligned, with more room between columns.
- **An outlet dropped on a slot takes that slot.** Dragging an outlet type from the library, or an outlet of the PDU, onto the neutral square of an outlet no longer draws the blue line: the square lights up, a library type replaces that outlet's type and a dragged outlet swaps places with it. The blue line, and a new outlet, only appear when the drop is in the space between the squares.
- **Overview tiles lead to their tab.** In the summary each tile is a button that opens the tab of its column (LAN, Verify, Growth), with the row's list already open; the summary itself opens nothing in place.
- **Discover follows the links between switches from the start.** *Follow the links between switches* is ticked when the dialog opens.
- **A new project is empty.** It starts with one rack and nothing else; the sample stays only in the *Demo* project of a first start. A scan of a real network no longer gets mixed with sample devices (the real core used to be merged into the sample *SW-Core*).
- **One shape for the full-row buttons.** *Add to LAG*, *Import SNMP*, *Add VM*, *Confirm / Delete* and the other buttons that fill a row of the side panel (and the one in the port popup) now look like the panel's tiles: same corners, text in the middle, cyan icon, filled when it is the main action, red when it removes.
- **A scan of several networks says which one on the button.** While Discover runs, the spinning button reads «Network 3 of 6»; the line above keeps the address of the network being scanned.
- **Deleting looks the same everywhere: a red bin.** In the properties panel it is also easy to hit: the button in the panel header is 40 × 32 px and the icon is as big as a panel name. Every command that deletes something shows a red bin, including the ones that used a cross (a network, a VLAN, a network’s gateway, a cable hop, a LAG group, a DHCP lease, a site’s position, the catalogue model) and the delete-project button in the header. Crosses now mean only close or clear. In the project panel, «Delete all» sits on the title row of *Networks* and *VLANs*, and VLANs are rows that open like the networks: closed, a row says number, name, network and the icons of the kinds that are on (endpoint, management, native, voice). The tiles of the panel carry the same information (every network with its VLAN and use, every VLAN with its network and kinds, every virtual machine with its state, up to eight); the number of networks and of VLANs sits on the title of its tile, and the Notes row shows the note itself on one line, not its length, and rows in tiles and read-out cards are separated by a thin grey line.
- **What sits on a rack’s shelf is shown inside the rack, not beside it.** On the floor plan the rack keeps a green «+N» under its total (a click opens the rack), the dashed frame and the loose tiles are gone, and the cables of those devices end on the rack. In the rack view each device is a card like its floor-plan tile (icon, name, address, ports, alarm border), and cables attach to its ports. The Topology view does the same: lines to other devices start from the rack, and links with the devices of the same rack are read inside it — before, folding the shelf left lines pointing at nothing. Taken off the shelf, a device comes back to the floor plan, in the first free spot beside the rack, with its cables. A floor device is put on the shelf by dropping it on the shelf in the rack view or on the list in the shelf’s panel, no longer on the rack’s icon.
- **One size scale for the whole app, taken from the property tiles.** Text, fields and buttons are 14 px, notes and help 13 px, pills 12 px, and names of panels and windows 17 px; icons follow the text, and fields and buttons in the properties panel share one height (32 px). There were about sixty different text sizes; the whole scale was then raised by one point on request. Drawings (rack, floor plan, map) and the big figures of the Dashboard keep their sizes.
- **A device's properties are a summary of tiles, not a stack of accordions.** The panel shows one tile per area, the same areas in the same order for every kind of device (*Record, Specifications, Virtual machines, Network, Ports, Power, Management, Notes and look*; only the ones that device has), each with a few of its values. A tile opens its area at full height with a back button, so the panel no longer grows to several screens. When an area has more than one group (Management, Ports, Notes and look…), the groups are rows that open on a click and say on the row what is inside. Name, size, position and colour sit in two compact rows above; the empty rear groups (console, USB, network, fans, modules) are folded into one «Add on the back…» button. The detected identity is a row of small pills under the name (SNMP, LAG, trunk, services, confidence, MAC vendor), and inside an area a large back button sits in the header next to the device icon and stays at the top while the area scrolls. Dropping a floor device on the shelf list in the panel now updates that list at once (before, it needed re-selecting the shelf). The project panel (nothing selected) works the same way, with *Networks, VLANs, Health thresholds* and *Floor plan and look*; the VLAN list now scrolls with the panel instead of in a box of its own, and going from the Dashboard to a network or a VLAN opens its area. Every other properties panel works the same way: cable and wireless association (*Connection, VLAN, Physical path, Physical specs*), port (*Port, VLAN, Live reading*), virtual machine (one tile per section), PDU outlet, and rooms and floors (*Look, Size and lock, Notes*, the name stays on top). Warnings and the «Edit» bar of a discovered cable stay in view.
- **The SFP slots on the front panel are in proportion with the RJ-45 ports next to them.** They had a fixed box (6 × 4 px on a dense 48-port switch, next to 7 × 7 px ports) and looked small. They now follow the port size with the real measures of the two drawings (SFP cage 15.6 × 10.5 mm, RJ-45 16 × 13.5 mm): 6.8 × 5.4 px there, 7.8 × 6.2 px next to 8 px ports. The MGMT port, an RJ-45 that sat in an 8 × 5 or 6 × 4 px box, is now the same size as the other RJ-45 ports.
- **The interfaces in the rear drawings look like the front-panel ports.** Network (RJ-45, SFP, QSFP, QSFP-DD, OSFP), console and USB — in the *Modules* library, on the rear of the rack, inside a line card or a supervisor, and in the PDF — have a light grey frame, a dark grey mouth and grey contacts. Power inlets, fans and the module bodies are unchanged.
- **The project format is version 3, and an app warns when it opens a newer one.** The shape had grown (rear, chassis, shelf, PDU outlets, the id counter) while the number stayed 2; all of it is additive, so there is no migration step: a version-2 file opens as before and is stamped 3 at its first save, and an app that only knows 2 still opens a 3 (it keeps the higher number). From now on, a project saved by a version higher than the app's own shows a warning when it is opened — a field the app does not know is neither drawn nor guarded, and a Save may not carry it. Scripts that read `schemaVersion` of a project or of a portable export and expect 2 must accept 3.
- **A catalogue model of another kind is refused.** «Apply model» used to accept a model typed by hand even when the list had hidden it; it now says the model does not fit a device of that kind, and applies nothing. Show-all still lists the whole catalogue.
- The *Read-only* lock and the Time Machine gate on the account's role, not on the word «viewer»: anything but an administrator is kept away from the history routes.

### Fixed

- **A network row is one line.** «N unverified» sits in the row, next to «N devices», as a button that opens the list below; the columns of every row line up.
- **The lists behind the Overview tiles are aligned.** Name, pill and value stay in the same columns on every row, with more room between them.
- **«Assigned user» is as wide as «Name / ID».** On a PC and on a phone or tablet the field took a third of the row in the property tiles; it now takes the whole row, like the name above it.
- **A factory VLAN name is not a conflict.** *VLAN0010*, *Vlan10* or *default* on VLAN 1 mean the device has no name for it, and no longer contradict a declared *DATA*.
- **A switch is no longer typed as a router because of its banner.** Discover now reads two standard values, IP forwarding and the number of bridge ports: a device that bridges many ports is a switch, whatever its `sysDescr` or its address (.1) suggest. The Cisco catalogue's answer for a model it does not know («router») counts as a guess and gives way to that reading.
- **A host behind a router gets its MAC.** Discover read the routers' ARP tables only to add addresses it had not found: a host that answered ping from another subnet stayed without a MAC, and could not be cabled. With *Follow the links between switches*, a row without a MAC now takes it from the ARP table, when the tables give exactly one for that address and it is not shared by several addresses or a VRRP/HSRP virtual one.
- **Every section of «Export PDF» starts ticked**; with all of them off, the file was the cover alone.
- **A replaced device is noticed without a serial number.** When not one port address is the same as before, Verify
  says «Device replaced», with the old and new addresses and names.
- **A LAG with a member down says so**, in the Dashboard row, on the switch card and on the port's Verify row, which
  now names the interface instead of «P3». A member whose link is down stays in the group.
- **A new device with several addresses gets its management one**: the declared management VLAN, then an address off a
  declared point-to-point link, then the network where most other devices answer.
- **A cable is not turned into a ghost for a VLAN whose MAC table was not read**; its card says it was not re-checked.
- **Cisco trunk VLANs above 1023 are read.**
- **Long VLAN lists are written as ranges.** The Verify row for a trunk whose VLANs changed, and the port and cable panels, listed every number one by one; they now read «1,10-12,20».
- **«LAN networks» counts every address of a device.** A core switch with an address in several networks covered only the one of its main address, and the others read «no reachable SNMP switch».
- **A Cisco trunk that allows every VLAN no longer adds 1,023 VLANs to the project.** The allowed list says what may cross a trunk, not which VLANs exist: a trunk configured without a list put all of them in the project, and the full PDF did not finish. A trunk now keeps only the VLANs the switch has (`vtpVlanState`); when the switch does not publish that list, an allowed list over 500 VLANs is not recorded. Projects that already hold the extra VLANs are not cleaned automatically.
- **Cisco switches: the MAC table of every VLAN, not only VLAN 1.** A plain SNMP community answers for VLAN 1 only, so hosts in any other VLAN were invisible. The Sync and the crawl now ask VLAN by VLAN (`community@vlan`, or the `vlan-N` context with SNMPv3, which the switch must allow for the group). Only devices that publish the Cisco VLAN list are asked. VLANs that do not answer are returned as *not read* (`fdbVlansUnread`): the device card says which ones («VLAN 20-22,30: the switch did not answer…»), because «not read» is not «empty», and the text names no manufacturer. A switch that answers none costs a few seconds more. Tried on a Catalyst 9000v (IOS XE 17.15); the Cisco IOL and vIOS lab images do not answer per VLAN.
- **Discover no longer proposes a documented device's second address as a new device, nor renames it to an IP.** Addresses the Sync had read on the device's ports are now part of how it is recognised, so a scan that could not read SNMP does not offer a duplicate. A read without a hostname no longer replaces a real name with the address, and the main address stays when it still answers among the rows folded into the same device.
- **One group per vendor in *Label the devices*, however the name is written.** *Zyxel* and *ZyXEL, Inc.* were two rows to write twice. Company suffixes, punctuation and case no longer split a vendor, a registry placeholder (*Private*) counts as no brand, and a line written for a group of several devices matches the brand, not the model of the first one. The count and its bar moved to the top of the panel, where the bar no longer looks like a stray line.
- **Discover no longer drops live hosts when the path limits pings.** A router or firewall that rate-limits ICMP let the first pings of a sweep through and dropped the rest, so hosts behind it were reported as absent. Addresses silent to ping are now also tried on TCP 80, 443, 22 and 23 (not on the server's own segment, and not in Stealth or Ping only). The scan takes longer on large empty ranges, and the dialog waits 150 s (240 s with deep scan) before giving up. A host behind such a limit with none of those ports open can still be missed.
- **A PC that moves to another wall outlet is noticed.** With the cabling documented as switch → patch panel → wall outlet → PC, every switch port cabled to a panel or an outlet was treated as a transit link, so the Sync never looked at what that port learns: an inferred cable stayed on the old outlet. A port that runs through passive elements to an outlet is no longer transit (trunk, LAG, uplink, several MACs and an active device behind the outlet still are). An inferred cable now moves to the outlet behind the new port — never straight onto the switch port — and a hand-drawn cable is not touched. An outlet that already has a device is left alone unless the tables show that device elsewhere, and two documented devices seen behind one outlet are not drawn (except the phone that carries a PC).
- **A Sync no longer adds a direct cable beside a run you drew.** With switch port → patch panel → wall outlet → AP documented by hand, the AP's LLDP or CDP announcement created a second, direct cable switch port ↔ AP, contradicting the drawn one. When a switch port already reaches that device through passive elements only (patch panel, wall outlet, fibre drawer), no direct cable is added — switch-to-switch runs included — and a direct cable an earlier Sync had inferred between the two is removed. A cable drawn by hand is never touched. An access point or a phone announced on a port that serves a wall outlet goes in the outlet, also when nothing was connected to it yet or only the port description names it; a switch or a router announced there keeps its direct cable.
- **Opening Multi-site while a project was still loading no longer gets undone.** If the project arrived after you had opened the view (slow link, large project), the app went back to thinking it was on the floor plan while Multi-site stayed on screen, and the breadcrumb button offered to go up instead of back down.
- **What an imported DCIM declares now shows on every kind of device.** The *Declared by the DCIM* block (tenant, state, role, platform) appeared only on the types that share the common inventory fields; a PC, access point, camera, printer, phone, IoT device, TV or patch panel imported from NetBox showed none of it.
- **The catalogue diff lists what the catalogue really drops.** `--from-canonical` rebuilt the in-use catalogue when the role filter changed but left `dropped` in the diff as it was, so the diff and the Catalogue window listed 38 models (repeaters and the like) as dropped that the catalogue keeps, and counted 7,179 against the manifest's 7,141. The updater now rewrites `dropped` too (and only that: reference, hash, date and the source differences stay), in the same shape as the full update; the committed diff is regenerated from the canonical file.
- **Opening the History window no longer freezes the server.** The first opening decompressed, in one synchronous request, the snapshot of every older entry that had no counts yet (up to 600) and rewrote the index from a GET. A request now completes at most 30 (the newest, where the Time Machine looks) and the rest is completed in the background in batches of 20, each re-reading the index before it writes so a snapshot taken meanwhile is not lost.
- **The history folders are private like the files in them.** The history of a project (snapshots — whole copies of the project, SNMP credentials included —, presence, audit, health, neighbours) was written 0600, but the folders were created with the default mask (0755): anyone on the machine could list which projects have a history, how many snapshots and when. The folders are now 0700 (0750 with a 0640 `INFRANET_FILE_MODE`).
- **A project with many racks can be exported to PDF.** The JSON body of every request is limited to 20 MB, and the PDF export carries the SVG of every rack, front and rear: about 90 full racks went over and the dossier failed with a 413. The export route now accepts up to 64 MB (`INFRANET_EXPORT_MAX_MB`, 8–256) and reads the body only after the administrator check, so an anonymous request cannot make the server read tens of megabytes; every other route keeps the 20 MB limit.
- **A rack with a broken `viewBox` no longer loses the whole PDF dossier.** The size of each rack page came from the `viewBox` of its SVG as written: `0 0 Infinity Infinity`, a negative or an enormous number gave pdfkit sizes it could not draw, it threw outside the guarded block and the export failed with a 500 and no file. A viewBox now counts only with finite positive numbers (capped), otherwise the default size is used, and a page that cannot be drawn is skipped and logged while the others stay.
- **Geographic map: the «background not available» note shows, a hiccup no longer switches the background off, and a retry leaves no leftovers.** With the background off (`INFRANET_TILES_URL=off`) the note was written and cleared at once, so it never appeared; a momentary error reading the background status was cached until the page was reloaded; and every new attempt to load Leaflet added another stylesheet and script even after a failure. The note stays, only a real answer is cached, and a failed attempt is removed before the next.
- **The Ping card no longer stays on «Pinging…».** Opening the card from the right-click menu while a ping of the same device was already running (the button next to the IP) left it on «Pinging…» with a «!» badge for good. A second ping of the same device now waits for the one in progress and shows its outcome: one request only.
- **Switches and routers no longer pay for the wireless-controller tables.** The Cisco wireless client tables (Airespace MIB) were asked of every device whose sysObjectID is Cisco, so a switch or a router whose agent stays silent on that MIB paid 2–4 sub-tree timeouts on every Sync. They are now asked of a Cisco device only when its banner says it is a wireless controller («Cisco Controller», Catalyst 9800 «C98xx», «Wireless LAN Controller», «WLC»), after one extra read of the banner, and of the Airespace family (enterprise 14179) as before. A controller with an unusual banner will not report its clients until the banner is added to the list in `lib/wifi-stations.js`.
- **A neighbour reported on local port 0 lands on the right port.** Some agents write local port 0, which does not exist; the reader falls back to «the only port» only when the device announces exactly one local LLDP port. It counted the ports that have a name, so with two announced ports and one without a name the neighbour was put on the named one. It now counts the announced local ports.
- **«Wake the quiet endpoints» runs one round at a time and stops when the page leaves.** During a Sync the page pings every endpoint without a cable every ~2 s for up to 3 minutes; the server kept going to the last batch after the page had stopped waiting, and a new round started while the previous one was still running, so rounds added up. A round now starts only if none is running (otherwise the answer is `busy` and nothing is sent), stops between batches when the page has gone, and is not started at all when the scan mode chosen in Discover is the stealth one.
- **«Ping only» is guaranteed by the server, and the topology scope no longer vanishes.** Discover: a scan with SNMP off (`detectSnmp:false`) now ignores «Ignore ping» on the server too — the dialog already did, but the route scanned the whole range, up to 1,024 hosts, with reverse DNS and web probes — and the topology crawl refuses with a 400 when it is asked after such a scan. The flags of the body are read as flags (the string `false` was truthy and started the SNMP probe). The scanned scope sent to the crawl (`scanCidr`) is validated before the stream opens: a value that is not text, or a list with no valid range, is a 400 instead of an empty scope that silently dropped every neighbour, and one wrong entry among good ones no longer switches the whole filter off (it is reported as a warning).
- **A power inlet that is not an object no longer locks the ones after it.** A `powerInlets` list like `[null, {…}]` (left by a hand-written file or another program) was numbered without the `null` by whoever reads it and with it by whoever writes, so the only real inlet could be neither edited nor deleted. The entries that are not objects are removed when the project is opened.
- **Renumbering a device's id keeps the references to it.** When a project is opened and a device id that does not follow the scheme is renumbered (an imported `core1` becomes `sw1`), the cable ends, the port keys and the LAGs followed, but three references to another device did not: the devices on a shelf left it, the power cables written on a PDU's outlets lost their device, and an HA pair pointed at a device that no longer existed. They are remapped now.
- **The portable export no longer carries what the poll read.** The management container of a device and of a VM (`integration`, and the legacy `snmp`) is now classified like the rest of the project: the configuration a person typed (driver, host, port, SNMPv3 user and protocols) stays, the three secrets come out empty, and the readings — hardware inventory with serial numbers and MACs, sysName / contact / location, host resources, printer supplies, spanning tree and its version, HA cluster, read VLANs and LAGs — are left out, as the schema always said. A shared file used to carry the serial numbers and the contact of every device. The port `duplex` stays in the export on purpose: only an accepted reading writes it, which makes it a declaration.
- **The live port reading has the guards of the walks, and a time limit.** Finding a port's index by its name walked `ifName` / `ifDescr` with no guard: an agent that repeats an OID or never ends kept the request open and filled memory, and a silent agent held it for as long as the requests' own timeouts allowed. The read stops on a non-increasing OID, on too many values or past its deadline (and does not fall back to `ifDescr` when it was cut short), the whole read has a budget of 45 s, and the route has a 60 s backstop.
- **The assistant gets short, credential-free cable text.** The label and the medium of a cable went to the AI provider as written, up to 1,200 cables: one label of 500,000 characters made a 1 MB context, and a free-text label is where someone pastes a password. The label is cut at 64 characters, the medium at 32, a length must be a number, and a label that reads like a pasted credential (`password:`, `community …`, `token=`, `admin / …`) is left out.
- **Named snapshots have a ceiling of their own.** Every import and every point written by hand kept its name forever and counted against the 600 of the Time Machine, so at 600 named ones every automatic snapshot was dropped the moment it was taken. Named snapshots now stop at what is left of the ceiling after the worst case of the automatic ones (68), the oldest going first; the automatic ones always have their room.
- **«Back to now» in the Time Machine no longer leaves the snapshot's DHCP leases behind.** Looking at a past snapshot ran it through the same load migration as a project, which replaced the live lease cache (read by Verify, IPAM, the VLAN auto-poll and Discover) with the snapshot's, and could pop the «LAG removed» notice for a link you had already seen. A snapshot is now migrated as historic: same id renumbering, no effect on the page.
- **Undo for the new rear and power actions.** Removing an inlet or a rear item, removing a power group, resizing a group, giving a type or a group to a range of outlets or to one outlet, and opening or closing the shelf now leave an undo point (they only marked the project as modified, so after loading Ctrl+Z did nothing and the removed element, with its position and cable, was lost; with older history it also undid changes that had never been recorded). The point is taken before the first write: taking a power cable off the rear no longer leaves the PDU with its outlets materialised after an undo, and connecting an inlet to an outlet that cannot be written no longer adds an empty step.
- **`node.snmp` is blanked for a non-administrator**, like `node.integration` already was: the legacy container of old projects could carry a community string to a viewer.
- A password or role change made while a login was in flight could still start a session with the old epoch; the epoch is now read before the password check and compared after it.
- A project is deleted inside the same write lock as its saves, so a save in flight can no longer bring a deleted project back; and a backup pointer that is not a string is blanked instead of failing the save with a 500.
- Changing a user's role invalidates the sessions after the new role is on disk, not before: a failed write no longer logs the user out for nothing.

## [2.19.0] — 2026-12-11

The rack gets a rear and a shelf, readings and cables are checked against a live network, and a device that rarely talks finally gets its cable.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **A manual Ping on every device.** A "Ping" button next to the IP in Network & Access, and a "Ping" entry in the right-click menu on a device in the rack and on the floor plan. It says right now whether the device answers and in how many milliseconds ("<1 ms" when the system only gives a ceiling), and how: by ping, or — when ping is blocked — by the port that answered or by ARP alone. It is a measurement of that moment: it is not saved in the project. Admin accounts only.
- **Network tools by hand on a device.** From the right-click menu: **Ping ×10** (loss, minimum / average / maximum, jitter) and **Traceroute** (hop by hop, naming the hops that are devices of the project, one click selects them). In Network & Access: **DNS** next to the Hostname (the name of the address and the address of the hostname, against what you declared) and **Who answers** next to the MAC (pings, reads the ARP and compares the MAC that answers with the declared one: duplicate IP, replaced device). They are measurements of that moment, on request, one target at a time, admin accounts only, and nothing is saved in the project.
- **A VM can be put back on the floor plan.** A button on each VM row of its host turns the VM back into a loose PC tile next to the host (name, hostname, address and MAC of its first network card, notes), with undo: the opposite of dropping a tile onto a host. It does not delete the VM by accident — the bin stays the only way to delete it. When the VM had more network cards or declared resources, the message says they have no place in the tile.
- **A shelf lists its devices with two buttons.** «Take off the shelf» (an arrow, the device stays on the floor plan) and the bin, which deletes the device like the Delete key. The cross that looked like a delete is gone.
- **Power card of a device: one question per control.** the card opens straight on «Powered by» (the heading above it that said the same is gone), which lists what is connected now; the control under it is now «Add a connection» (placeholder «Pick an outlet…»), no longer an «Outlet» field that looked like the same thing. The sentence that repeated the single connection («One connection: PDU, outlet») is gone; «Power not documented» is gone too when nothing is connected or declared (the line above already says it); the judgments that add something (same PDU, different PDUs, a missing inlet) stay. The DNS check no longer paints «no name for this address» as a warning: with no reverse record the line is plain grey, and red is kept for names that do not match.
- **An «Other ports» card on the rear of a device.** For what no family covers (VGA, HDMI, audio, serial…): a generic port described in words (up to 60 characters), drawn on the rear with the neutral shape and named by its description. NetBox has no such ports, so they are declared by hand.
- **Front or rear, per element.** Each inlet, console, USB, fan, module or other port of a device has a **Face** choice, Rear by default: some chassis serve their power supplies and fans from the front (the Catalyst 9400 does), others from the back. An element declared on the front is drawn on the front, in a band under the cards of a modular chassis, and moves, selects and deletes like on the rear; the library tiles can now be dropped on either face and are born on the one you are looking at. The power cable of an inlet is run (right-click to a PDU outlet) and drawn on the face where the inlet is, front or rear.
- **The rear of a modular chassis reuses its slots.** Seen from behind, the cards (line cards, supervisor, blank plates) are the slots declared on the front, with the same graphics — ports, silver cage for SFP and QSFP, supervisor grille — view-only and without cables; inlets, fans and other ports sit in a band below. A card is no longer declared twice: the `line card` / `supervisor` / `blank card` modules of the Rear card are not drawn when the device has slots.
- **The input cord of a PDU.** A PDU has one face, the outlets, so it has no Rear card; it has an **Input** card instead, where you declare the plug (the vocabulary gains NEMA L6-20P and L6-30P and IEC 60309 blue and red, with their NetBox names) and the maximum current in amps. The rack draws the plug at one end of the strip, to scale. Nothing is drawn until you declare it. A power-supply module on a device still takes only plugs that fit inside it.
- **The PDF export draws the rear of each rack too.** After the front page of a rack, a «Rack view — rear» page shows what the Power button shows on screen: the inlets (power-supply modules included) and the console, USB, fan, module and other-port elements at their real scale, the cards of a modular chassis from its slots, the outlet strip and input cord of each PDU, and the power cables from every inlet to its outlet (one colour per PDU, a legend under the rack). The page appears only for a rack that has something to show at the back. The front page now also shows the elements declared on the front, the outlets of the PDUs and the cables of the inlets served from the front. Built from the same libraries as the screen (`lib/rack-rear-svg.js`): a declared element appears once, in the face it is declared on.
- **Hostname on every addressable device.** Access points, cameras, printers, VoIP phones, badge readers, PCs, phones and tablets, NAS, IoT, projectors, door controllers, TVs, custom endpoints and homelab hosts now have the Hostname field (with its DNS check) in Network & Access, like the rack devices. Passive elements still have none.
- **Scan "ping only".** A box in the Discover dialog skips the SNMP phase, the noisiest one for an IDS. It excludes the two options that depend on SNMP (probing hosts that ignore ping, following the links between switches), and the "nobody answered SNMP" warning stays quiet when SNMP was not asked.
- **A generic passive element for the rack.** For what sits in a cabinet without power or an address and has no type of its own: name, height in U, category, brand and model, no IP or MAC. Rack · Passive in the library.

- **A shelf for the rack.** A passive **Shelf** element: put on it whatever lives in the cabinet but is drawn on the floor plan. It is drawn as a plain line: the units it takes stay empty above it. The devices stay the same devices — addresses, ports and cables are untouched. The shelf shows a tile for each in the rack; on the floor plan a frame holds the rack and its devices, grows with where you place them, moves with the rack and folds into it. Add a device from the shelf panel by dragging its floor tile onto the shelf (in the rack or in its panel) or onto the rack icon, or by dragging an element from the library onto the shelf. Tiles carry the floor-plan icon colour; one click selects the device, a double click opens its properties. Tiles pile up: when a row is full they continue in the units above, so a tall shelf can hold many small devices, and a "+N" badge counts those that no longer fit.
- NetBox import: device power ports become the device's power inlets, and power cables from a PDU or UPS outlet to a device connect them on the rear of the rack.
- **Wireless clients from the access point or controller.** SNMP has no standard client table, so one reader now takes the published tables of the vendors (Cisco wireless controllers, Aruba Instant, MikroTik, Ubiquiti airOS; one line of data per vendor) and draws the radio link, on the access point the controller names. A table is asked only of a device that declares that vendor.
- **Outlet types on PDUs and UPS units.** Each outlet can be given its type (IEC C13, C19, combined C13/C19, Schuko, Italian, French, Swiss, British, NEMA), one at a time or «from outlet N to M», in the Power section of the properties; the rack draws its shape. A type imported from NetBox is drawn too. An outlet with no type stays as before: nothing is guessed.
- **A catalogue model can be taken off.** A × next to «From the catalogue: …» removes the link to the model, and brand and model if they are still the ones it wrote. Ports, front panel, height and outlets stay.
- **Double-click on an element of the rear** (inlet, power supply, console, USB, fan, module) opens the device's «Rear» card on its row.
- **A «Power» card for every device that is not a PDU or UPS** (rack and floor): declare its inlets (name, connector, maximum watts, and whether the inlet goes through an external power supply — a wall adapter or an external redundant unit), connect it to a PDU or UPS outlet from the card, and read who powers it — the connection is written on the outlet, so the PDU panel shows the same thing. A sentence says whether every connection sits on the same PDU; PoE from a cable is read too. Nothing is assumed: an undeclared device stays «not documented».
- **A rack can have two layers: front and rear.** Devices mounted at the back of a cabinet (a shallow switch, a firewall, a rear PDU) live in a second rack that is paired with the first: «New front + rear rack» creates both, «Add the rear» pairs an existing one, and a Front side | Rear side switch in the rack header moves between the two layers. The pair is one cabinet in the rack selector and on the floor plan (one marker), the two layers share their height and U numbering, and each layer shows its own devices in full — front panel and rear panel. A power cable whose other end is in the other layer (the usual case: a rear PDU feeding front servers) shows as an arrow at the edge of the rack, whose tooltip names the other end; a click jumps there. An import from NetBox pairs the two racks of a two-faced rack on its own, and projects imported before this find their pairs again; the REST inventory carries `rearOf`.
- **The rack has a rear.** An Interfaces | Power switch at the top-left of the rack shows each device's declared power inlets as connector drawings (C14, C20, C6, C8, NEMA plugs, DC terminals…) at their real size — drawn in millimetres at the rack's own scale, so a C14 takes less than half a 1U. Drag an inlet inside its device to put it where it really is; right-click from an inlet to a PDU outlet to run the cable, click a cable to select it and press Delete to remove it, as on the front. The cable is written on the outlet (an outlet already in use is not taken over, and moving a cable frees the previous outlet), so the Power card and the PDU panel show the same thing. One colour per PDU tells an A feed from a B feed.
- **The rear shows console ports, USB and fans too.** The device card «Power» becomes «Rear»: besides the inlets you can declare console and USB ports (RJ-45, DE-9, USB A / B / mini-B / micro-B / C, …) and fans (40, 60 or 80 mm). They show in the rack's Rear view as drawings at their real size, start side by side without overlapping the inlets, can be dragged inside the device (the whole drawing stays inside) and removed from the card. Nothing is assumed: the rear shows only what you declare.
- **A «Modules» tab in the left library.** Next to «Devices» (which stays as it is) the library gets a second tab with the elements a back can carry — power inlets, console ports, USB ports and fans — each drawn at its own proportion. Drag one onto a device in the rack's Rear view and it is created, already declared, where you drop it (inside the device; on the Front view or on a PDU it is refused with a reason). It is selected as soon as it is born: drag to move it, Delete (or the bin in the device's «Rear» card) to remove it, Esc to deselect, Ctrl+Z to undo. There are no buttons drawn on the rack itself. Only what NetBox's closed vocabularies name is offered; the card's USB ports are now their own block, next to console and fans.
- **The rear takes modules.** The «Modules» tab of the library and the device's «Rear» card now also offer hot-swap power supplies, fan trays (1U and 2U), line cards, supervisors and blank plates — only what is mounted and seen from outside the device, never internal parts like PCIe cards, each drawn at its real size (a CRPS power supply is 73.5 × 39 mm, a line card 379 × 40.6 mm). A power-supply module is the same inlet with the module frame around it, so the cable still attaches to the inlet and nothing about the power chain changes; any inlet can be given the frame with a tick on its row. Modules are declared like the other rear elements: dropped from the library or added from the card, dragged inside the device (the whole drawing stays inside), removed with Delete.
- **Modular switches get slots.** Network devices from 2U up (and any device that already has slots) have a «Chassis slots» card: you declare what is in each slot — a card with ports (free name, how many, RJ-45 / SFP / QSFP), a supervisor, or nothing (a blank plate) — and the front draws the cards with their REAL ports, numbered one after the other, so cables, status, Sync and exports see an ordinary device with N ports. Slots stack top to bottom or sit side by side; ports are laid out as odd over even (stacked) or in odd|even pairs, split into balanced banks when a tall card is full (side by side); SFP and QSFP ports get the silver cage of every uplink, and a supervisor keeps its ports next to the handle, never on its grille. Changing a card's port count or removing a slot would shift the ports after it: if any of them has a cable or data it is refused and the port is named. «Apply model» on a chassis keeps its declared ports. There is no card catalogue: nothing is assumed.
- **What is inside a slot: «Module inserted».** Every port that has a slot — SFP / SFP+ / QSFP uplinks, the SFP and QSFP cards of a modular switch, combo ports, a media converter's SFP — gets a field saying what is in it: nothing, fibre, copper (an RJ-45 SFP module) or a DAC / AOC. A slot is a hole, not a medium, so you declare it; the cable only suggests it («From the cable: fibre») and warns when the two disagree (a copper module on a fibre cable, a cable on a slot declared empty), and never writes it. The module also shows on the port's tooltip, in the REST API (`transceiver` on each end of a cable) and in the assistant's context, and comes back in a portable export. Plain RJ-45 ports, passive devices (patch panels, UPS, PDU…) and endpoints never get it.
- **A NetBox import lays floors and rooms out to fit the screen** instead of in one long row, so the framed view comes out about twice as large.
- **See everything on the floor plan:** a button next to the zoom (or the percentage itself) frames the whole plan, and a project nobody has framed yet (a NetBox import, for one) opens that way when something would be off screen.
- **Apply model says which one.** Under the field the panel now reads «From the catalogue: …», and adds «changed since» if the port count or the front panel changed afterwards.
- **REST API: cables.** `GET /api/v1/projects/:id/links` lists cables and radio links with both ends, the declared data and the proof state of the last Verify. Free-text notes are not exposed.
- **The assistant knows whether a cable is proven**, and — only if you switch it on, off by default — the sites, WAN lines and links between sites (never addresses, circuit ids, public IPs or keys).
- **More of what NetBox declares comes in:** a port’s MTU (editable, and a cable warns when its two ends differ), the VLAN group and a network’s scope.
- **A NetBox import keeps the project as it arrived** in a named Time Machine snapshot, and warns first if you already have a project from those sites.
- **The import preview says which VLANs lose a name:** when sites or groups name the same VLAN number differently, it lists each number with the name that comes in and the ones that do not.
- **Every VLAN a NetBox import declares has its card** and colour, even when no port uses it yet, so its name and group can be seen; the starter VLANs of a new project are no longer mixed into an import that declares its own.

- **A NetBox import brings console ports in.** Outside PDUs they were counted and left out; now they land on the rear of the device, with their name and connector (USB ones as USB), where the Rear view draws them. Left out and still reported: those of an ATS, patch panel or fibre drawer, and any past the sixteenth rear element. NetBox declares no position, so none is invented.

- **A NetBox import recognises fibre panels.** Every panel came in as a copper patch panel, with no connector. When all its front ports have a fibre connector it is now a fibre drawer, with the connector written (SC, ST, FC; LC as one connector per port). MPO (NetBox does not say 12 or 24 fibres) and mixed panels become a drawer with the connector left for you to choose; a panel with any copper port stays a patch panel.

- **Clickable badges in «Detected identity».** The box now shows what the device has — SNMP (green, red or grey by its last reading), the number of LAG groups, the number of trunk ports — and a click goes there: the integration section, the LAG section, or the first trunk port. It also lists the network services the last scan found on the device (for example «http 80»); devices already in a project get them at their next scan.

### Fixed

- **A bug sweep across the app, each fix with a test that failed before it.**
  - **Saving.** When a project could not be loaded, the offline fallback showed the demo but stayed tied to the real project, so the first save would have replaced it. Offline now saves nothing. Restoring a snapshot no longer starts if the safety point before it could not be written. An export whose state cannot be copied stops with a message instead of downloading an empty backup.
  - **Scanning and SNMP.** A `host` field in the discovery request no longer redirects the probe. "ip/netmask" in the Discover field now gives the prefix the mask declares, not a `/24`. A missing value is no longer read as "0%", which raised false critical alerts for ink and UPS.
  - **Classification and data.** A Windows Server fingerprint no longer votes twice. Cisco IOS XR (ASR 9000, NCS 540/5500) gets its own Ansible module. A UPS imported from NetBox no longer counts its interfaces twice. Changing the HA partner of a device frees the old partner. A shelf outlet range with one empty end is that single outlet.
  - **Accounts and integrations.** A role must be `admin` or `viewer` when a user is edited, and a username is compared trimmed. Changing the DCIM address without a new token no longer sends the old token to the new host. A quoted comma in a CSV import no longer shifts the columns.
  - **Interface.** An interrupted column or radio-badge drag no longer keeps following the pointer or saves the position, and the Verify button flash is no longer cleared by an older timer.

- **A quiet device now gets its cable.** A switch lists a MAC address only for as long as it remembers it, and the Verify read the tables before it pinged anything, so a device that rarely talks (a UPS card, an IoT module) could stay uncabled forever. While the devices are being read, the ones still without a cable are now pinged alongside — wireless ones excluded — so their address is in the table when it is read. Nothing waits for it, so a scan takes no longer (measured on one network: 110 s without, 101 s with).
- **A neighbour announced on local port 0.** Some agents give no local port number in their LLDP table; when the device announces a single LLDP port, the neighbour is now read on that port.
- **A device with one port showed «Linked to» two switch ports** (a Shield, cameras…). The cables really were two: the Sync deduces an endpoint's cable from the switches' MAC tables, and after a move the old, now false, cable stayed next to the new one — and a camera behind an unmanaged switch (a «shared segment» you had declared) also got a coarser cable to the upstream port. A one-port device now has one cable: a cable you drew (or an LLDP/CDP one) is never overruled, among deduced ones the most specific wins, then the one just re-read. Projects that already have the duplicates are fixed when opened, with a notice saying how many were removed. A phone with a PC behind it keeps its two.
- **A PC behind an unmanaged switch was cabled to the managed switch above it.** An unmanaged switch forwards LLDP frames (a standards-conformant bridge does not), so the switch upstream «hears» a PC two hops away on its uplink port and the Sync drew it as a direct cable — with the full trust of a protocol that declares the neighbour (LLDP+MAC, 99%). The proof it is not a cable is on the same port's MAC table: more than four physical MACs, or the MAC of a documented network device (the other end of that cable — a cable has two ends). Such a neighbour no longer becomes a cable and is reported as «behind a shared segment»; a network device announced on a crowded port (a real uplink) is untouched. The same test now guards the MAC-based paths. On the next Sync the wrong cable written by an earlier run is removed — only a deduced one: a cable you drew or confirmed, or one you chose in «Shared L2 segment», is never touched — together with that PC port's older deduced cable to a port that is now down (where it used to be). The unmanaged switch's own port cannot be read, so the cable to it stays yours to draw.
- **A switch running a general-purpose OS no longer fills its port list with the system's own interfaces.** After a firmware change a GS1900-24 running OpenWrt answered with 29 «ports» instead of 26: next to `lan1`…`lan26` the agent listed `eth0` (the CPU's NIC), `switch` (the bridge) and `switch.1` (the management VLAN), all ethernet type, with the base MAC. The CPU became port 1 and every real port shifted by one, so cables drawn by position landed on the neighbouring port. RFC 2863 gives every layer a row in the interface table and does not say which rows are ports, so the reader now splits them by what it can prove — for every vendor and firmware, not for one agent. **Provable:** `lan1.10` is a child of `lan1` (same MAC, name `parent.N`, parent present) → a logical sub-interface, never a port, and the VLAN is never taken from the number in its name. **Ambiguous:** an interface that is not a bridge port yet carries a bridge port's MAC (the bridge table has at least two ports; not a LAG member or aggregate; nothing below it in `ifStack`) is the system talking — *or* an out-of-band management port. It is no longer numbered or counted: it is shown in the node's panel under «Service interfaces» with the choice **Service / It is a port / Ignore** for each one, kept in the project and applied on the next read («It is a port» appends it after the real ports, so no other port moves). The price, measured on 468 captured walks (13 changed, 0 reordered): real management ports of Eltex, Huawei, Comware, Zyxel and BDCOM, one 10G Cisco uplink and an aggregate named `link-aggregation N` also land in that list until you promote them. A switch already in a project keeps the positions it had (the Sync matches by name first); nothing rewrites it.
- **A device whose SNMP agent goes deaf under parallel requests is now read in full.** A Juniper firewall on the bench answered with no interfaces after 25 seconds, or as «unreachable», while a plain read of the same table returned it in a third of a second: a table the agent does not have (802.3ad) is not answered with «no such object» — it stays mute, and while the agent is busy on it nothing else is answered, not even its own name. With four tables asked together, plus the retries, the mute requests piled up and the agent stayed deaf for tens of seconds. After a group of requests that **all** time out the reader now asks for the name alone: if it answers, those were just tables the device does not have (nothing changes — that is a healthy GS1900); if it does not, the reader waits for the agent to come back, then reads one table at a time, without retrying, with a fresh time budget, and remembers the address so that the next readings (interfaces, neighbours, health) start that way. The reachability test asks for the name on its own. Measured on the bench: 0 interfaces → 4 of 4. No vendor rule: only time and order.
- **Devices that give every port the same description get their real port names.** A Linux server with five virtio NICs answered «Red Hat, Inc. Device 0001» for all five; the names that tell them apart (`eth0`…`eth4`) are in `ifName`. The five ports were named alike and, since a re-read matches ports by name, all five collapsed onto the first port — which ended up with the MAC, the state and the address of the last NIC read, while the others stayed frozen. The reader now takes `ifName` where one description repeats and `ifName` tells the rows apart, and applying a reading never matches by a name that is not unique. On 465 public recordings 8 devices change (Allied Telesis, Dell PowerConnect, Ericsson, Huawei SmartAX, Radlan, a QuantaStor): each had every port called «Ethernet Interface» or the like. A project saved that way corrects itself at the next Sync.
- **A real out-of-band management port is a port again.** The rule that keeps a switch's internal interfaces out of its port list (above) also hid the management port of devices where every port carries the same system MAC — an ExtremeXOS on the bench, whose management port has a real cable that the switch upstream announces over LLDP. Carrying the MAC of a bridge port means something only where MACs are per port, so the rule now counts only a MAC that belongs to a single bridge port. On 465 public recordings the devices with «service interfaces» go from 11 to 2 (the management ports of Comware, Huawei, Eltex and Zyxel come back); a GS1900 running OpenWrt is unchanged.
- **After an HA failover the second cable on the same switch port stays away.** An earlier fix stopped the Sync from writing the other unit's hostname onto the node kept on the cluster address; a project that already carried it kept re-creating the cable at every Sync, even after it was deleted by hand, because a neighbour announcing «FGT-A» still found the node of FGT-B. When the cluster address is answered by the other unit, a hostname that is the other unit's is now corrected to the name the cluster itself gives to the documented unit (or cleared, never invented), and the other unit's MAC addresses are removed from the node's ports. And a cable declared by a neighbour in an earlier Sync is removed when, in this one, the same port gets a neighbour-declared cable to a **different** device and nobody re-read the old one — a port has one cable. Hand-drawn cables are never touched, and silence is not a contradiction.
- **An LLDP neighbour's port is read from its description when its id is not a name.** A Junos device announces its port id as a number («509») and the interface name in the port description («ge-0/0/0.0»): the cable landed on the first free port and was marked as inferred. The description is now tried when the id finds no port — strong matches only, because a number inside free text is not a port number.
- **A router that announces two chassis is no longer an «unknown device».** When the port MAC a neighbour announces is the MAC of a documented device, it is that device.
- **Scrolling the panel with the pointer over a focused number field no longer changes it.** In Chrome and Edge a mouse wheel (or trackpad scroll) over a number field that has the focus changes its value, and the change is committed when the field loses focus — for instance with a click on *Verify*. A switch's «number of ports» went from 26 to 30 (four notches) and locked itself as hand-written, with nothing in the activity log. The field now lets go of the focus before the browser applies the wheel: the panel scrolls, the value stays; the keyboard arrows, which are a choice, still work. Applies to every number field in the app.
- **A read that came back incomplete no longer puts a switch's CPU back among its ports.** Which rows of the interface table are ports is decided from the bridge table. When that table is *cut* (a timeout, or the 25-second budget skipping the tail of the list — already measured on the same GS1900) and not simply empty, the reader no longer guesses: it classifies nothing, reports the read as incomplete, and the application neither adds ports nor raises the count on a device that already has them. Before, `eth0` and `switch` came back as ports 27–28, the count rose to 28 and stayed there after the next complete read, with a phantom port. A first read (no ports yet) is applied as it comes.
- **«Interface health» counts the ports, like the rest of the application.** After a Verify the fold said «first reading of 30 interfaces» for a 26-port switch: it listed every row the device answers — the CPU's NIC, the bridge, the management VLAN and the loopback — and the «Ignore» you had chosen did not count. The reading now leaves out the software loopback (by interface type, never by name), the interfaces you keep as «service» or «ignore», and the logical sub-interfaces; a port you promoted stays. Readings already stored keep their old rows until the next Sync.

- **A port with no link is grey, and the cable carries the warning.** The amber LED for «no link for 3 verifies» read as a defect of the drawing (a port whose cable had been moved stayed yellow). The LED now says only the physical state — green, red, grey, near-black — and a documented cable on a port that is measured without link is drawn dashed and faded (a deduced one was already a «ghost»); the word stays in the port's tooltip and panel, and the Verify still lists it. Same grey in the SVG dossier and the draw.io export.
- **A port with no cable stayed amber («no link for 3 verifies»).** The amber reading lives on the port and is saved with the project; when the cable on it was removed (moved, or a wrong one cleaned up) nothing reset it, so an empty port kept asking to be looked at — which reads as an interface bug. Without a cable the reading is now cleared at the next Verify and the port goes back to neutral.
- **A viewer could still pick up the library's Rear tiles.** The «Modules» tab is rebuilt at every language change, and the rebuilt tiles skipped the read-only lock; they now come out locked, as the device tiles always did.
- **The Overview no longer calls an SFP slot a fibre port.** The row «Free fibre ports» is now «Free SFP slots»: a slot takes fibre, a copper SFP module or a DAC cable, so counting it as fibre was a claim nobody had declared.
- **Applying a catalogue model can be undone** with Ctrl+Z (also «Adopt» and «apply the new entry»).
- The «Show all models» checkbox no longer stretches across the panel.
- NetBox import: racks with no location are drawn below the rooms instead of on top of them, and items no longer stick out of their room’s left edge.
- In Topology the VLAN filter no longer collapses into one tall column when the map is narrow: the three filters move to a second line instead.
- **Time Machine:** the one-snapshot-every-ten-minutes brake now counts per project, so a Save on another project no longer loses its snapshot; the label of a snapshot just taken no longer covers «live».

### Changed

- **The explanatory notes inside the panels are gone.** The info boxes that only explained (power groups, rear items, chassis slots, PDU and UPS outlets, VM SNMP and NICs, Wi-Fi association, the library hint) no longer take room in the Properties panel and the libraries. What was worth knowing now lives in the in-app Guide, in Italian and English.
- **PDU outlets at 1U are nearly square** instead of squashed: narrower cells, one more pixel of height.

- **The rack's two switches changed place and name.** F | R (the two layers of a front + rear cabinet) now sits in the rack header, where the Front panel | Rear panel buttons were, and still shows only when the open rack is one of the two layers (so an empty layer can still be reached to add devices to it). The old Front panel | Rear panel buttons are now **Interfaces | Power** — two icons (a network port and a bolt; the name is in the tooltip) with a translucent background, so the rack shows through when you move it under them — and sit in the rack's white space, top-left under the header, with the rack starting below them. The library tab for rear elements is now called «Modules».
- **Manufacturer tables** refreshed from IANA and IEEE: 67,923 enterprise numbers and 59,210 MAC prefixes.

## [2.18.1] — 2026-12-03

What switches, servers and power devices say is read better, and Discover recognises far more of them.

### Fixed

- **Spanning-tree.** Cisco in MST and Rapid-PVST+ shows blocked ports from every instance or VLAN, a MikroTik that publishes no root shows them too, and a TP-Link JetStream that is not the root is read.
- **Ports and VLANs.** Slots a switch lists but does not have are not counted (an empty SFP cage stays; a node already imported keeps its count until you lower it), a port called `SITE-LAN` is kept, VLANs are read from the static tables too, and an impossible speed is not shown.
- **Servers and power.** Memory no longer counts cache and buffers, AIX volumes are listed, and a UPS without the standard UPS-MIB says so instead of showing an empty card.
- **An LLDP neighbour named only by its chassis ID** is no longer lost.

### Changed

- **Discover recognises many more devices** — printers, UPSs, servers and their management cards, NAS, switches: on 334 public recordings 285 right, up from 198.

## [2.18.0] — 2026-12-02

How the network was, a Guide for the panel you are in, and which spanning-tree a switch speaks.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **Time Machine.** A bar under the map draws devices and cables over time, the snapshots and the Verify runs; a click on a snapshot shows the plan, the rack and the properties as they were, read-only, with what changed since highlighted and listed field by field, and *Restore this version…*. Administrators only.
- **A Guide tab** that opens on the topic of the panel you come from and on the manual's page for it; a test keeps it in step with the manuals.
- **The spanning-tree version** — STP, RSTP, MSTP, PVST+, Rapid-PVST+, MST — from the vendor's MIB first, then the standard. An Aruba CX in RPVST is read VLAN by VLAN, and a bridge id written as text (Zyxel, FS, Ubiquiti) is read.
- **A card on a floor-plan device** (OS logo, user, where the cable ends) and a History trash that records who cleared what.

### Changed

- **Old snapshots are thinned, no longer deleted after 30 days.**
- **A deleted device's id is never given again**, so the Time Machine shows it removed, not changed.

### Fixed

- **A viewer account is read-only everywhere**, a Save no longer loses its snapshot when Windows holds the file for an instant, and History times are no longer early.

## [2.17.0] — 2026-11-26

How your devices are doing, read at every Sync, and Discover that takes several networks at once.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **Device health, read at every Sync and kept outside the project.** Each switch, router, firewall and SD-WAN device is asked for the state and error counters of its interfaces, its environmental sensors and the neighbours it stopped reporting, shown in two folds of the device and as informational rows of the verification (a critical sensor also enters the to-do count). What a device does not publish is "not read", never zero, and its own severity comes first. Tolerances are a project default plus a per-device exception, set where the warning is or in one table.
- **Discover takes several networks.** The range field is a list, with the networks the server is connected to and the subnets you declared as tick-boxes; they are scanned one after the other, never at once, after a plan checks the list (a typo stops the scan and names the entry). Each network can have its own community, and the one the devices you documented there use is offered for you to confirm, never used by itself.

### Changed

- **On a rack device, Interface health and Environmental sensors come before Stacking,** and the community field of Discover is no longer pre-filled from the first SNMP device.

## [2.16.0] — 2026-11-24

Click a switch port and read its traffic, errors and state live, in one panel order that every properties panel now shares.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **Click a switch port and read its traffic, errors and state live.** A new fold in the port's properties, *Live reading*, asks the device over SNMP when it is open (or with *Refresh*): bytes and packets in and out with the current rate (two readings three seconds apart), errors and discards with the detail (CRC, alignment, late collisions…) only where it is not zero, how long the port has been in its state, and the speed, duplex and MTU. A row turns amber only if an error counter rose between the two readings; a column the device does not publish is "not read", never zero. Nothing is saved in the project — counters change every second — and it needs an administrator, like every SNMP call. Standard IF-MIB and EtherLike-MIB only; measured on a real switch and on nine lab devices.

### Changed

- **A port's properties follow one order, and the VLAN section is a fold.** From the top: *Add to LAG*, the description block (description, interface address, status, speed, duplex), *VLAN* — now a fold like the cable's, with a one-line summary when closed — and last the live reading.
- **The expand-all / collapse-all / reset chevrons are now in every properties panel that has folds.** The port, the power-outlet and the radio panels did not have them. A test now requires them wherever a panel draws a fold.

## [2.15.0] — 2026-11-22

Multi-site becomes a view of the workspace — the map takes the place of the floor plan — and the search finds the jack, the interface and the serial number.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **Multi-site is now a view of the workspace, not a dialog: the map takes the place of the floor plan.** The button became a switch. On, the geographic map fills the centre and a drawer under it holds four tabs — Sites, Links, WAN lines, Coherence — as tables, with the card of the chosen row on the left and the list on the right. Picking a row lights it on the map and picking a circle or a line picks the row; the drawer drags to any height or folds down to its bar; double-clicking a site opens its floor plan; a site without a position is listed under the map with a button to give it one. The Overview and Multi-site yield to each other, and switching it off with unsaved edits asks first.
- **The tile that filters VLANs on the floor plan now filters connection types on the map.** One pill per link type that exists — MPLS, dedicated fibre, IPsec, WireGuard, SD-WAN, "not declared" — with its count, switched off with a click; a second row lists the WAN access types written on the sites and lights the sites that have one. On the map the colour says the state (green up, red down with a "DOWN" tag, grey not declared) and the stroke says the type, so a colour never means two things.
- **The search finds the jack, the interface, the serial number and the VLAN by name.** A port's description (`PP1-14 | 203`), its interface name (`Gi1/0/5`), the alias the device reported, its IP and its VLAN's name (type `Guests`), and a device's serial number — declared or read over SNMP — and IPv6 are searched too. Results list devices first, then ports, then cables, so a switch's ports cannot push a device out of the capped list.
- **A reminder while the first-start password is still the one the server generated.** An amber strip under the header, with a *Change password* button and a close button that hides it until the next load. A reminder, not a block: it goes away when the password changes, and an installation whose `users.json` predates the mark shows nothing, because saying so would be a guess.

### Changed

- **The breadcrumb's "↥ organisation" button lands on the site you came from, and goes back down.** It used to land on the first row of the list, and with Multi-site already on a second click did nothing. The header's Multi-site button is filled cyan while the view is on, like Verify.
- **A site's position no longer says "Offered by Find and chosen by you".** The origin is still kept in the document (`geo.source`); the other lines stay.
- **The README pictures and both manuals show the new Multi-site view** (73 pages IT / 75 EN).

### Fixed

- **"Change password" in the menu worked for no one as it should.** It called the administrators' route for editing a user: a viewer got a refusal, and an administrator saw "Password updated" and was signed out on the next click. It now uses the route made for changing your own password, which asks for the current one and keeps your session; the dialog no longer states a minimum length that was not the server's.
- **The same IP in two different VRFs is no longer reported as a duplicate.** Two firewalls of two customers on the same `172.16.0.1` are two routing tables. The pair is excused only when both VRFs are declared and different, and the L3 report says what it excused; the NetBox import now keeps the VRF's name next to its number.

## [2.14.0] — 2026-11-22

What NetBox declares now comes in as fields — virtual machines, Wi-Fi, port speed, duplex and PoE — and the fiber drawer reaches the PDF and draw.io.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **The virtual machines NetBox declares are now fields, and the import says what it leaves out.** A VM has a life cycle — planned, staged, failed, decommissioning — apart from the power switch, editable in its panel, and a VM that is not in service is no longer called "gone" by Verify; the import offers the devices' choice (all of them, the default, or only those in service). Notes (description and comments together), tagged VLANs — which make the host's uplink a trunk — IPv6 and disks come in; what the DCIM declares and you do not fill in is read-only under "Declared by the DCIM", and what InfraNet has no place for is counted, one row per field.
- **The Wi-Fi fields NetBox declares come in.** A radio's channel width, transmit power and RF role; an SSID's cipher (Auto, AES or TKIP) and what its WLAN declares; NetBox's wireless links as radio links (a planned one is left out). TKIP is flagged — a warning with WPA2, an error with WPA3 — and so is WEP, now one of the security choices instead of an SSID with none.
- **The speed, duplex and PoE NetBox declares on an interface come in.** The speed becomes the port's declared one, so Verify can say "NetBox declares 1 G, the port is at 100 M"; a speed that is not a whole number of Mbps stays undeclared instead of being rounded. The duplex goes in the port's declared slot, with a Duplex list in the port panel, and the cable warns when its two ends declare full against half. The PoE class goes on the cable, from the supplying end and only for IEEE 802.3 types, so the PoE-over-Cat 5e and PoE-over-fibre rules can fire on an imported cable. A cable's description and comments come in too.
- **The cable Category list offers Cat 3, Cat 5, Cat 7A, OS1, OM1 and OM2.** They carry no speed or reach rule: without a figure from the standard the checks stay silent.
- **The version sits in the logo, under the name, and clicking it opens the changelog on GitHub.** It stays inside the logo's own rectangle, so the header does not change size. The server tells it (from `package.json`), so it is not one more place to touch at a release; a server older than the page, which does not send it, leaves the label hidden. Under 1738 px, where the logo shrinks to its icon, the version sits beside the icon and is the first thing to give way when the header runs out of room — before any button label.
- **The search finds a MAC in any spelling:** `aa-bb-cc-dd-ee-ff`, `aabb.ccdd.eeff` (the Cisco form) or a prefix like `aa:bb:cc` find `AA:BB:CC:DD:EE:FF`. It compared the text you typed with the MAC as written, not one MAC with another.
- **Eight icon-only controls of the header now have a name a screen reader can say** — the project buttons, Undo, Redo, the search field and its clear button; before, only a tooltip (which is CSS) described them.
- **The server says at startup when it listens beyond this computer.** `HOST=0.0.0.0` exposed the logins, the projects and the network scan without a line in the log; one `[SICUREZZA]` line now names the way out — a container publishing the port only on the host's loopback, or a TLS reverse proxy with `INFRANET_TRUST_PROXY=1`, which silences it. Loopback stays quiet.

### Changed

- **The PDF dossier and the draw.io export draw the fiber drawer as slots,** with the openings of the connector you declared, and in draw.io each slot is a native cell a cable can attach to. A drawer too big for its U keeps the squares, as on screen.

### Fixed

- **A cable or a passive panel imported from NetBox lines up with the cable panel.** The category is one the panel knows (`OS2`, `OM4`, `Cat6A`), the medium, label and status come in, every NetBox length unit is converted (a 50 cm patch cord was a 50 m one), and a patch panel no longer receives an IP.
- **A device imported from NetBox lands in the right rack unit when the rack does not number from U1 at the bottom** — on a real NetBox, 7 devices out of 9 were off. Where the unit cannot be said, the device stays in the rack without one and the report names it.
- **A WLAN that is not in service no longer comes in as a live SSID, an SSID or virtual NIC with no VLAN no longer gets an invented VLAN 0,** and multi-line comments no longer come in with their words glued together.
- **A login no longer freezes the server for twice as long as it should:** the longest wait while a password is checked is about 100 ms, not 205.
- **"Sync now" no longer starts a second read while a Verify run is in its reachability sweep.** The sweep has no SNMP read in progress, so the button saw nothing busy and read the same devices in parallel; it now says a read is already running. The Verify run itself is not blocked.
- **The auto-link round and a VM's SNMP read now have a deadline:** they used a bare `fetch`, so a device that never answered left them waiting for ever.

## [2.13.0] — 2026-11-20

A fiber drawer you can compose slot by slot, sites on a real map, spanning-tree read and shown, and a cluster read from the device.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **A fiber drawer among the passive rack devices.** "Fiber drawer (1U)" sits next to the patch panel in the left menu and is passive like it: hostname only, numbering that continues in series, and the DCIM roles `fiber-drawer` and `odf` import it. Its front is rows of vertical slots — 24 to a row, one row per U — showing the openings of the connector you declare: LC duplex, LC quad, SC, SC duplex, ST, FC, or an upright MTP/MPO with its MT ferrule. A port is a duplex or a single connector, as you choose; with nothing declared the slots stay plain.
- **Compose a fiber drawer slot by slot.** "Compose slots…" gives each slot its own module, or a blank plate: drag a module onto a slot, or tap it and sweep over the slots to paint a stretch — with a finger or the keyboard too. Nothing changes until Apply, which is one undo step. Ports follow the modules and renumber, and cables stay on the port *number*, so before applying the window says how many cables sit on ports that move. The drawer's properties sit on an alignment grid — summary, module chips, one full-width button — and its library icon is grey like the other passive devices. The cable's panel now flags a cable that is not fibre — or is the other family, single-mode against multimode — on a fibre-only panel (the drawer, or a patch panel declared fibre); it only says so when both sides are declared.
- **Sites on a real map.** A site can carry a position — typed, proposed from its address with **Find**, or read from the DCIM, always chosen by you — and the Sites map has a Geographic view on OpenStreetMap, as a page of the dossier too. Your own server fetches and caches the tiles; the only thing sent out is the address you press Find on (`INFRANET_TILES_URL`, `INFRANET_GEOCODER_URL`).
- **Spanning-tree, read and shown — and nothing more.** A switch's card shows the root, its priority and cost, the root port and the blocked ports of the default tree, and a blocked port carries a diagonal on its LED — on the members of a blocked Port-channel too, and in the PDF dossier and the draw.io export. A table that is cut short, or has zero timers, reads "not read", never "none blocked". It is a reading, not a verdict.
- **A FortiGate cluster read from the device, kept as evidence.** The poll reads the cluster's own table (group, mode, members, who is primary). After a failover, Verify explains it from the declared HA pair instead of calling it a replaced device, the other unit's readings are no longer credited to the node, and a declared pair that shares its address is not a "duplicate address".

### Changed

- **"Apply model" proposes the models of the device's type.** It suggested all 5,616 catalogue models to every device — a firewall or a PDU to a switch. Each model now carries a type (switch, router, firewall, power, NAS, console server, wireless, or none of those: servers, storage, controllers), and a switch is offered the switches, a firewall the firewalls, a UPS the UPS. The library never says what a model is, so the type comes from rules applied at every catalogue update — structure (outlets, serial ports, radios) and, for a network device, only what the name says without doubt; a model the rules cannot tell is offered to every network type, and "Show all models" lists everything. One model can be corrected by hand with a `role` in `data/device-types-overrides.json`.
- **The Docker image runs Node.js 24, the CI also tests 22 and 24, and the README and `package.json` say Node.js 18 or newer** — what the build and the CI ask for, not 16.
- **The hardware catalogue is rebuilt on a newer snapshot of the NetBox device library** (5,616 models in use, 5,502 before), now with the access points, wireless bridges and repeaters that have a single port, which the filter used to drop.

### Fixed

- **A project that was never verified no longer reads "matches reality" in green** — on the Dashboard and in the dossier; it says "never run".
- **A LAG on a slow switch is no longer lost to the time budget.** Link-aggregation membership is read right after the hardware identity, in a pass of its own, so a switch that stays mute on some families cannot starve it.
- **A device is no longer asked for another vendor's MIBs.** A family under one vendor's enterprise number is read only when `sysObjectID` says the device is that vendor's: a Zyxel GS1900 poll went from 30 s to 7.6 s with the same values.
- **A port with an empty `ifDescr` is named by its `ifName`** (a FortiGate's `port1…`, not `if1…`), only where `ifDescr` says nothing, so saved projects are not renamed.
- **The cable schedule and labels show the cable's own colour, and the colour NetBox records no longer paints the line** as if you had chosen it; the schema now declares every field of a cable.
- **Dates and numbers in the switch card follow the interface language,** and the Overview no longer calls spanning-tree "not modelled".

## [2.12.0] — 2026-10-29

The Verify run looks at virtual machines, a VM's state is the colour of its icon, and Undo and Redo keep what you did.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **The Verify run looks at virtual machines.** It asks each VM's IPv4 addresses and, with the signals it already collects for devices (the sweep's ARP, the routers' ARP and ND, the switches' MAC tables), writes what the network says next to the state you declared: "seen on the network", "no answer" (which does not prove it is off) or "no longer on the local network" (the address does not even answer ARP). When the network contradicts you the VM gets a yellow mark in its sheet and in the host's list; VMs stay out of the red categories, a stopped VM is not an anomaly.
- **"Follow VM state" in the Automations menu, off by default.** The Verify run sets *running* on a VM that answers and *stopped* on one that has left the local network, only where the state is empty or the run wrote it; a state you set by hand is never touched, and the batch is one Undo step.

### Changed

- **A VM's state is the colour of the icon next to its name, and a small on/off switch changes it.** Green is running, red stopped, yellow attention (the network contradicts you) and grey not specified, with the switch half-way until you move it.

### Fixed

- **Opening a project no longer drops its LAG markers.** The load-time check that strips the marker from a cable to a passive element read the project that was open before, so every end looked inactive and the markers of every project were dropped; it now reads the project being opened.
- **The "Routed by" list on a VLAN no longer offers "Custom…".** It wrote a placeholder as the gateway device, and the card then said the device no longer exists.
- **Panning, zooming or switching rack tab no longer breaks Undo and Redo, and Redo no longer overwrites a change made after an undo.** The view is not part of what Ctrl+Z restores, and a field edited or an automatic update that landed in between is kept.
- **Nothing is recorded when nothing happened.** The monitor's silent rounds and a drag that ends where it started, outside the plan or with a refused VM import no longer leave an Undo step, and Undo and Redo do less work.
- **A refused cable no longer deletes the automatic cables on its ports, and an accepted one can be undone.**
- **Ctrl+Z works after Enter in the rack height and date fields, and undoing a JSON import brings back the background and the history from before it.**
- **"Is this machine already a VM?" is one question, asked with the whole row.** The Verify adoption, the LLDP/CDP neighbour, the drop onto a host and the crawl each looked at part of it: a VM known by its address or name came back as a second tile, and a host behind a virtual gateway was taken for the gateway. A name alone no longer discards a physical machine, and importing rows that are all VMs no longer lights Undo or Save.
- **"Is this device polled over SNMP?" is one question.** About a dozen places decided it and two disagreed: a driver written in capitals (`SNMP-V2C`) counted as no SNMP in the sidebar, the Sync, the Verify and the Security view while the API listed it as managed, and an address of only spaces made the API fall back to the device's IP.
- **The AI assistant no longer calls a documented MAC "invented"** when it is written the Cisco way or without separators.
- **A host found over TCP is no longer recorded as found by ping.** The sweep reports `tcp:<port>`, which matched no method.
- **The tooltips on the title row of the Properties panel are no longer cut in half.** They opened above their element, past the top edge of the panel; they now open below.
- **The VM card is tidier.** A new VM opens with all its sections, the back button no longer sticks out of a narrow panel, the closed-section summaries read right, and the "silent to this key" badge says "SNMP: no response" to a screen reader.
- **The expand-all and collapse-all arrows of every properties panel are real buttons with an accessible name.**

### Security

- **The four vulnerabilities `npm audit` reported in the production dependencies are gone.** Denials of service in the request-body parser, the query-string parser and, through the rate limiter, the IP address library. The lockfile — what `npm ci` and the Docker image install — resolves the patched releases and catches up with the versions the tests ran on (net-snmp 3.26 → 3.29). Run `npm ci` and restart the server.
- **The backup the user store leaves beside `users.json` is no longer one `git add -A` away from being published.** It holds the administrators' earlier password hashes; `.gitignore` covered `users.json` but not its neighbours, and now covers them.

## [2.11.19] — 2026-10-23

The dossier lives inside Export PDF, the catalogue update works again, and the manuals describe the interface as it is.

### Changed

- **The handover dossier is part of Export PDF, not a menu entry of its own.** The Export menu loses "Handoff dossier"; the Export PDF dialog opens with a locked, always-on row for it — the cover page and the change history — and every section below it starts unticked, so the PDF carries exactly what you tick on top of that frame. "Deselect all" can now really empty the list. The downloaded file is always named `<project>-dossier.pdf`.
- **The README is shorter and its screenshots show the current interface.** The release notes live in this file.

### Fixed

- **The hardware catalogue update no longer stops when the source library grows.** The check refused any update in which the number of excluded models moved by more than 500; when the NetBox library added about six thousand camera models, the update — and "Check for updates" with it — failed for good while the catalogue in use was almost unchanged. It now counts the models it already knew that change fate and ignores new ones. The limit is 500 and `--max-runtime-change=N` raises it by hand (`--max-exclusion-delta` is gone). The catalogue in use moves from 5,296 to 5,502 models.
- **The manuals describe the toolbar and the status bar as they are.** Both still drew a toolbar without Multi-site, import/export and History, and said the centre of the status bar suggests the next step; it has not since August. Both PDFs are rebuilt.

## [2.11.18] — 2026-10-17

A machine you documented stays documented, Ctrl+Z does what it says, and the VM card closes like the host panel.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **The VM card has the host panel's arrows and summaries.** Expand all and collapse all sit in the header; a closed section says on the right what it holds — role and OS; vCPU, RAM and disk; hostname; address and MAC; the SNMP outcome; owner and criticality, or "empty" in grey when nothing is declared — and the card remembers which sections you closed instead of reopening them at the next field you write. On a narrow panel the header's buttons wrap under the title instead of running off the edge.

### Fixed

- **Ctrl+Z undoes one operation at a time, and Ctrl+Y gets you back.** On a freshly loaded project the first operation could not be undone, the first Ctrl+Z skipped one, and redo never reached the last state — undo then redo lost the last operation for good. Ctrl+Shift+Z never worked on a real keyboard, and Ctrl+Z was blocked inside text fields, where it now undoes the typing. Moving a tile, a rack icon or a room is one undoable step. Edits made in the panel fields are not recorded yet.
- **A machine already documented as a VM is no longer "New".** Discover, the topology crawl and the Verify adoption looked only at devices and their ports, so a VM came back as a new tile next to itself and the IPAM audit reported one IP on two devices. Discover now says "Already present", with the VM and its host in the tooltip; the crawl and the Verify adoption have no such column, so they skip those rows and say how many in the result line ("N already documented as a VM"). Dropping a tile whose MAC (or IP, with no contradicting MAC) is already a VM of any host is refused, with a notice that names the other one; a different MAC on the same IP is another machine and stays a real conflict.

### Changed

- **The "silent to this key" badge on a Discover row reads "SNMP"**, with the muted speaker and the same tooltip. The filter above the table keeps its name.

## [2.11.17] — 2026-10-16

A neighbour is created as what it says it is, a hostile id can no longer run code, and the discovery tells you when it could not look.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **A neighbour seen over LLDP or CDP is created as what it announces.** The poll now reads the platform and the capabilities each neighbour advertises; an access point or a phone lands on the floor plan, a server or a router in the rack, and only a neighbour that says nothing stays a switch (still a guess you confirm). The same device seen over LLDP on one side and CDP on the other is one node, not two with the same IP, and the Sync summary no longer lists as "not in the document" the neighbours it has just created.
- **The discovery says when it could not look.** Without `ping` on the server every host looked dead and "0 found" read as an empty network; the scan now returns the missing tool (`ping`, ARP table) and the page writes it in red. The ARP table is also read without `arp` (from `/proc/net/arp`, then `ip neigh`).
- **You are told what the server corrected.** An IP that was not an address or an id that was not a name, repaired on save, is reported in a notice instead of being found out at the next reload.

### Fixed

- **A device with SNMP shows its name, not its model.** Twelve "Catalyst 2960" in a column did not say which was which; the name the administrator gave it (sysName or DNS) wins when it is readable, the model stays first where the hostname is a generic default. `dc-01`, `db-01` or `ad-02` are names, not hexadecimal blobs: only an identifier-sized run of hex digits (a UUID, a MAC) is dropped for the IP.
- **An old Catalyst is a switch.** The description of a Catalyst 2950 says "C2950 Software", with L2+L3 services, and it was classified as a router; the 29xx/35xx/38xx/45xx/9200-9600 model codes and the 2950 object id are now recognised (not the 36xx/37xx routers, not the 9800 controller).
- **Exports carry the project name.** Titles and file names said "InfraNet Pro" and "infranet" whatever project was open.
- **No "aggregate removed" notice for an aggregate that was not there.** An empty member list on a passive port counted as one removed, so the notice came back at every open.
- **A name read over SNMP is no longer labelled "resolved by DNS".**

### Security

- **An identifier or a number can no longer run code.** `rack.id`, `link.id`, `integration.port`/`timeout`, a port count, a cable length and a VLAN override were written into the pages without escaping: a project from a file, an editor or the API could run script in the browser of whoever opened it, viewers and the admin included. Ids are names now (letters, digits and `_ . : @ + # -`): the client repairs a loaded project and its references, the server repairs what it is sent, and the numbers of the model come back numbers on load. A real-browser fuzz puts a payload in every numeric field and every id, and checks both the load and the output.
- **A burst of logins can no longer add up CPU.** A password check is ~340 ms of CPU in a single process; a hundred at once stalled everything for half a minute, and the per-IP limit does not see them. At most two run at once and eight wait (`INFRANET_LOGIN_CONCURRENCY`, `INFRANET_LOGIN_QUEUE`); beyond that login answers 503 with `Retry-After` at once.
- **The AI assistant checks what it is given.** The endpoint must be an http(s) address with no user or password in it (the key has its own field); the path is appended before the query (Azure OpenAI); the key is a valid header and an error from the provider that echoes it is redacted before it is shown; only the admin sees the endpoint; a chat forwards at most 40 turns and 60,000 characters, and the facts sent from the browser have a cap.
- **Files with credentials are readable by their owner only.** Projects (they hold the devices' SNMP credentials), their backups and history, `users.json` and `api-tokens.json` were `0644`. They are `0600` now, existing files are tightened at startup, and `INFRANET_FILE_MODE` widens it to the group for a backup job (never to others).

### Changed

- **The README no longer promises a forced password change on first login.** The server prints the random `admin` password once and never asked for a change; the text now says where to change it (user menu, **Change password**).
- **Behind a reverse proxy, set `INFRANET_TRUST_PROXY=1`:** without it every user arrives from the proxy's address and the per-IP login limit counts everyone together. The README now says so, and documents `INFRANET_LOGIN_IP_MAX`.

## [2.11.16] — 2026-10-16

A value says where it comes from, and a model you typed is no longer called a swapped device.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **A value says where it comes from, and what you type is locked.** What the Sync or a scan copies in — brand, model, serial number, firmware, MAC, a port's description and address — now reads "Measured", and your own write turns it back to "Declared". Typing a model, serial number or firmware closes its padlock, so the Verify stops calling it a replaced device on every scan (a locked serial no longer flags a real swap: open the padlock to bring the check back).

### Fixed

- **What the switch says is no longer lost or overruled.** A slow agent no longer costs the poll its hardware identity (the ENTITY-MIB is read first). "Free but active" uses the read link state, a port nobody read is no longer "consistent" and has its own tab in "Ports to check", and a cable drawn on a port read as down no longer lights it green.
- **The Dashboard and the bar count devices.** "Answering over SNMP" no longer lists the devices without SNMP and says in small grey how many are not observed; "Devices" counts devices (33, not 36 with two jacks and a patch panel); the bar's figures are 20% larger.
- **The portable export lists the right fields:** the firmware you typed now leaves with the project; seven measures and the copy marks no longer do.

### Security

- **A hostile value can no longer reach a page through the IP field or a translated text, and a login no longer stalls the server.** The IP field holds only an address and an address has its own attempt limit. Restart the server once.

## [2.11.15] — 2026-10-15

The map and the rack can be used with a finger on a tablet, and the History says what the Sync really read.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **The map and the rack can be used with a finger on a tablet.** Two fingers zoom and pan (the point under them stays put); a device, a room or a rack icon is grabbed by pressing it for a moment, so zooming never moves anything and a finger that slides first just scrolls the view. A tap selects, the panel dividers can be dragged, and a tap on the empty map deselects only when it really is a tap. Sizes grow for a finger only on touch screens; a mouse sees no difference. Tested on Chrome with emulated touch, not yet on a real tablet or an iPad.

### Fixed

- **The History says what a Sync read, and keeps the lines of the automatic rounds.** A line read "18/18 devices · all reachable" in a project of 47: the 18 were the only devices with SNMP, and the Sync polls no others. It now reads "18/18 SNMP devices read · no read errors · 25 without SNMP, not read". The lines of the automatic monitoring reached the disk only when the project was saved, and nobody saves the hourly round, so the Changes tab stopped at the last save while the Checks tab went on: a run's line is now written at once. Lines already written keep their text. Restart the server once: it gains a history route.
- **An SNMP error message no longer leaves in an exported project.** The text of the last failed read was the one SNMP-status field without a class, so it travelled in the portable file while its sibling status was stripped, and it can name addresses of your network. It is a measure now, like the status.

### Changed

- **`proxy-addr` 2.0.7 → 2.0.8**, an Express dependency (Dependabot).

## [2.11.14] — 2026-10-06

A device that never answers no longer freezes the monitoring, and the port descriptions get a report.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **A "Port descriptions" report** counts the ports whose description follows the "jack | text" format and says whether the jack exists in the project. It opens from the *Cables* row of the Dashboard and exports a CSV; a project that documents no jacks is told so instead of every jack being called unknown.

### Fixed

- **A device that never answers no longer freezes the monitoring.** A device read, and the Check's reachability sweep, had no deadline on the browser side: one request that never came back kept the Check marked as running, so the Check — and with it the full monitoring — never started again, without a word. Each now gives up after a deadline above the server's own worst case, the device is marked in error, the round goes on, and nothing is declared absent for lack of a look. On a real lab with one silent device the round finishes, 17 of 18 read.

- **The scheduled monitoring keeps running in the background, and a running round is visible.** A round skipped a hidden tab, and one that could not start was lost: the "Auto" badge counted down to "Auto 0s" for a whole interval (an hour with the full check). Now it runs in a hidden tab too (the tab still has to stay open), a blocked round stays due and runs as soon as the field is free, the badge shows a spinner while it runs, and Check, "Refresh now" and the right-click on *Topology* say that a read is in progress instead of returning silently. The *Topology* button also no longer goes back to normal in the middle of a refresh.

### Changed

- **The text a device reports for a port now becomes its Description by itself,** on every read. A Description you typed is never overwritten, and a read that brings no text never erases one.

## [2.11.13] — 2026-10-02

A damaged file is read from its backup, an address is sent as it was checked, and an SNMPv3 name is never guessed.

### Fixed

- **A damaged state file is read from its backup, and never copied over it.** A corrupted `organization.json` came back empty without anyone trying the `.bak`, and the first save copied the broken file over the only good copy. Four more stores had the habit — the AI and DCIM configurations, the API tokens, the skin index — and users and projects already read their backup: now all seven share one reader. A file that is absent stays absent, and a `.json` that no longer parses is never promoted to `.bak`.

- **An address is checked and sent as the same string.** `ping.exe` reads `010.8.8.8` as 8.8.8.8, while the project reads it as 10.8.8.8, so a documented `10.10.010.5` was pinged as another host and the Verification spoke about that one. Every door that turns an address into traffic now reads it with one definition and sends the canonical form. Multicast, broadcast and `0.0.0.0/8` are never targets, and a documented IP that is not valid is *not verified* instead of "no answer".

- **An SNMPv3 device set up with AES-256 or SHA-2 can be queried, and an unknown protocol name is an error.** The driver turned a name it did not know into SHA-1 or AES-128 in silence, and all you saw was a timeout. One list now feeds the driver and both property panels: the SHA-2 family and both AES-256 variants are selectable, and an unknown name is refused with an error that names the field. Saved projects are unaffected.

### Security

- **The Content-Security-Policy no longer allows `eval`.** `'unsafe-eval'` was there for libraries that compile at runtime; the frontend has none, and the only code that needed it was dead. The policy the server sends is now tested on every kind of response.

### Changed

- **Two more pieces of the link-inference engine are pure, tested modules** — the Direct Connection Theorem and the leaf-endpoint decision. Behaviour is unchanged, checked against the old code on 20,000 and 30,000 random inputs; the test suite now lives in one folder with unique names.

## [2.11.12] — 2026-10-01

An address is compared by what it is, not by how it is written — and a register that asks for an owner now has one.

### Fixed

- **A NAT64 local-use address is no longer called public.** An address from `64:ff9b:1::/48` (RFC 8215) came out as a global address, so one sitting among a device's public IPs was described as reachable from the internet while it is not routable at all. IANA's registry marks that whole block as not globally reachable, and that is how it is declared now. The IPv4 embedded in such an address is deliberately **not** decoded: RFC 8215 leaves the prefix length to the operator, so `127.0.0.1` is written one way under a /48 and another under a /96 — there is no single address inside to read. The well-known prefix `64:ff9b::/96` is a different case and stays global, which is what the registry says of it.

- **An octet is decimal digits, in every reader.** The IPv4 parser existed in five places and three of them accepted forms no resolver does: `0x7f.0.0.1` was read as 127.0.0.1, `1e2.0.0.1` as 100.0.0.1, `12abc.1.1.1` as 12.1.1.1, an empty octet as zero. Two of the three decide something: which of two ARP rows sharing a MAC stays active and which is marked Inactive, and the order of the discovery frontier — which settles deduplication and who is recorded as having discovered a device, from a neighbour address written by whatever is on the other end of the cable. All of them now use one definition, and an address that cannot be read sorts last instead of first.

- **A link-local IPv6 address is recognised across the whole `fe80::/10`**, not only in its first /64, and there is now a test that would have caught the difference.

- **The check on an AI answer compares addresses, not text.** Three things followed from one validator being stricter than the rest of the project: an address of yours written with leading zeros (`192.168.001.005` — the same address as `192.168.1.5`) was neither cited nor flagged; an **invented** address written the same way passed the no-invention check with nothing said about it; and a device whose address is the beginning of another's (`10.0.0.1` inside `10.0.0.100`) raised the wrong chip, so the jump landed on the wrong node.

- **The manual explains an empty VLAN column.** After a Sync the VLAN can be empty on ports that plainly have one: not a failed reading, but a reading that says the device never declared it — some switches leave the standard PVID at 1 whatever the port really carries. The chapter also says why a `1` from a device that knows no other VLAN is not a measurement, and what to do instead.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **The asset register carries the tenant.** ISO 27001 A.5.9 asks an asset register for identity, owner and location; the owner imported from NetBox was visible only in the Properties panel. It now has a column in the PDF, which appears only when at least one device has one — on an installation that never imported from NetBox it would be a column of dashes. The column is headed *Tenant* in both languages, not *Owner*: in a register that word means the A.5.9 owner, which is a different field.

- **A security policy** (`SECURITY.md`): how to report a vulnerability privately, which versions get fixes, and the two premises that decide whether a finding is a vulnerability or a deployment choice.

### Security

- `ip-address` 10.4.0 → 10.7.2, closing three advisories. The two that describe a class this project also has — an address classifier disagreeing with the network — were read as classes and fixed here too, above.

## [2.11.11] — 2026-09-29

One piece of evidence, one vote: the scan stops counting the same clue twice, and says when it had nothing to go on.

### Fixed

- **The same clue no longer casts two ballots.** Two signals were capped on one door and walked in through another. The vendor derived from the MAC is capped at 45 points, well below any measured signal — but the same name also went into the text the vendor→type rules read, where no cap applies: 123 points for an OUI whose owner makes switches, 207 for one whose owner makes routers. And two rules read the same operating system out of the same text, summing to 125. Measured on rows a real scan produces with no SNMP answer: a printer whose page reads *HP LaserJet Pro M404* came out `router`, and on a BSD firewall the word *FreeBSD* outvoted the word *pfSense*. A vendor name is identity, not function; an operating system says what a device is made of, not what it does. Each votes once now — and with the MAC as the only signal the class is still assigned, at honest confidence.

- **An OID that names an SNMP agent no longer names a device.** `1.3.6.1.4.1.12325.` claimed *firewall, 95*; FreeBSD's own `snmpd.config` sets it as the identifier of the SNMP implementation, so every FreeBSD-family host sends it and pfSense reports the same value as plain FreeBSD. A device that says nothing else about itself now comes out unnamed at low confidence instead of `firewall` at 99. Manufacturer identifiers, such as Fortinet's and Palo Alto's, are unaffected.

- **A scan row speaks only for itself.** The Discover dialog identified each row by its position and looked that up in the results of the moment, so when the list changed between two renders a choice made on one row landed on another device — on a second scan, and on *split* of a folded row, which happens inside a single scan with one click. Each row now carries its own key.

- **A type you picked by hand is not a suspect.** Any different type of the same family raised *possible replacement* on every scan, so whoever mapped their network most carefully got the most noise. A hand-picked type is a decision about the device, not a measurement of it; vendor and hostname differences still raise the flag.

- **The three fields the Management panel writes are declared** in the project schema, so the gate that catches a new field before it leaves with an export is green again instead of red out of habit.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **A scan that gets no SNMP answer at all now says so.** The summary hid every counter worth zero, including the SNMP one — which is what the rest of the scan depends on: types, ports, topology. It is always visible now, and when hosts are alive and not one answered, the scan offers the two possibilities without picking between them: the community is not the right one, or SNMP is not enabled on these devices. No individual host is marked — calling one silent without the authority to say so would be noise on the only signal that matters.

## [2.11.10] — 2026-09-24

The measurement that was missing exactly where the previous release had stopped guessing — and the two lists that now say how they know.

### Fixed

- **A Cisco `Port-channel` brings its members with it.** 2.11.9 stopped inferring a LAG from two parallel cables and asked for a measurement instead — and on Cisco that measurement never arrived. *Is this interface an aggregator?* was asked in three places in the SNMP driver and answered differently: two demanded `ifType=161` (ieee8023adLag), the third also accepted `53` (propVirtual) when the name was a bundle. IOS declares `Port-channel` as 53, so the strictest answer won: the aggregator was listed and its members kept no membership — a LAG with no members, which downstream is no LAG at all, so the aggregation vanished from the document. One predicate now answers for all three, and membership is read from `ifStackTable`, which those switches publish and which was there all along; 802.3ad, CISCO-PAGP-MIB and CISCO-LAG-MIB answer nothing on those images. `53` on its own is not enough — a Cisco SVI is `53` too — so the name decides it, through the project's single vendor-neutral recogniser. Members inherit the trunk and its carried VLANs from the bundle again, which on Cisco is where the configuration lives.

- **The Dashboard's LAG list knows who its ends are.** They were read out of the group key — a plate, not a fact — which worked only for the two key shapes the app writes itself: a group created by hand rendered with an **empty name**, six rows out of sixteen on the test bench. The ends now come from the member ports, the one place they are a fact, and a group left with no ports is labelled as such instead of having an end guessed for it, because it is not a LAG but a leftover.

- **A LAG group nobody joins is no longer created.** The inferred group exists to carry a measured bundle onto a peer whose SNMP says nothing about aggregation. It was registered before checking that a port would actually adopt it, so once both ends reported their own measured group the LAG list kept an empty shell — remade at every AutoLink run, and therefore impossible to delete by hand. It is created only where a port will adopt it, and a shell left behind by an earlier run is removed.

- **The cable list and its own row counted two different populations.** The row counted every cable and the detail listed only the inferred ones, so a project with 40 cables opened a drill-down of 15.

### Changed

- **Both Dashboard lists split by how we know.** LAG groups into measured · declared · derived — the third bucket did not exist, and a group made by hand was counted among the inferred ones. Cables into those three plus the two only a Verify can produce: **contradicted**, where the network denies the cable, and **not read** — an inference whose evidence evaporated. The words are the ones the certainty pills use everywhere else, taken from the single notation rather than written again, so a tab and a pill can never disagree; the tabs follow the notation's own reading order, and the two verdict tabs are absent, not empty, until a Verify has run.

- **Three sentences that were not true.** The README promised that a Cisco `Port-channel` was *fully supported* while its members were being dropped; a second line still described the pre-2.11.9 rule, where duplicate links between two devices became a LAG on their own; and a test comment blamed the vIOS images for not publishing membership at all. They do publish it — measured on the bench, read-only.

## [2.11.9] — 2026-09-24

Two things the app used to state without measuring them, and a gate for the numbers a release forgets.

### Fixed

- **Two parallel cables are no longer called a LAG.** Two LLDP/CDP adjacencies between the same pair of devices were enough to write an inferred aggregation — a group on the ports, `isTrunk` forced true, carried VLANs filled in — three document fields born from a coincidence. LLDP says nothing about aggregation, and two parallel cables are equally the picture of spanning-tree redundancy. A LAG is now declared only where one end reports it (`ifStackTable`, IEEE 802.3ad, AttachedAggID) or a person did; elsewhere the cables stay two, and a group an earlier run left behind is removed.

- **A port description deleted on the switch now disappears from InfraNet too.** The SNMP reader closed every interface with `alias: f.alias || ''`, so *not read* and *read empty* became one empty string, and the client kept the previous text whenever it saw it. Two fallbacks in a row made the description immortal — in the port panel, the PDF report and the LLDP neighbour matching. The three cases are now kept apart, and a description the latest poll did not confirm is dropped, by the rule that already applies to a port's measured VLAN.

### Changed

- **A release gate instead of a list to remember** (`npm run release -- check`): the version in its four places, a CHANGELOG section that actually lists something, and the declared test count measured against what the suite prints — the one number no test can check without counting itself.

- **Dependabot gets one narrow rule**: scheduled version-update pull requests stay off, and Express majors are filtered — Express 5 is a decision with its own testing pass, not a dependency bump. Security updates keep arriving.

## [2.11.8] — 2026-09-16

A strategy for the one layer nothing can measure, and a spring clean of the code.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **The passive layer gets a method, written down.** A patch panel answers no query: which wall socket a cable comes from is the one thing SNMP will never see. But the run inside the wall does not change, so the socket can be **derived** from the switch port, and the devices that never move — printers, access points, phones — anchor the rack patching even where cords were attached with no rule at all. The convention that makes it work costs one command per port: put the **panel port** in the switch port description, not who is plugged in. Who is plugged in the app measures on its own; the socket nobody can. The manual carries the full strategy (chapter *Cables, connections and wireless*), and the README a summary. ⚠️ InfraNet reads that description and offers it when you type your own, but does not yet compare it with the document — this is a working convention, not an automatic check.

### Changed

- **Dead weight out of the code.** Seventeen dead imports left in `server.js` by the split into routes, a front-panel layout table nobody reads that still travelled in the browser bundle, unused locals and parameters, and unnecessary escapes in regular expressions: 83 lint warnings down to 5, and the five that stay are deliberate. No behaviour changes.

### Fixed

- **Errors keep their cause.** Three places rethrew a library failure as a fresh message, dropping the original: they now pass `{ cause }`, so what really failed travels with the message.
- **A test case that was not what it looked like.** `test/backup-ref.test.js` used `'C:\backup\admin@corp\sw1.cfg'`, which in JavaScript is not a Windows path — `\b` is a control character — so the case never tested what its author meant. It does now.

## [2.11.7] — 2026-09-15

A security patch, and a README that stopped promising more than the code does.

### Fixed

- **SNMP credentials had two ways out.** The *JSON backup* download fell back to the raw project when the redaction script had not loaded — community strings and SNMPv3 passphrases included, in the very file people attach and share. It now refuses, and says why. The VM panel showed the community in a plain text field, where a screenshot attached to an issue would publish it; it is masked now, like the device panel's. Every other way out — REST API, Ansible inventory, AI context, PDF dossier, portable export, viewer role, server logs — was checked and already guarded. The new test asks the schema which fields are secret, so a future one is covered on its own.
- **Seven sentences the code had already proved wrong.** The architecture notes still listed as open a ping bug fixed in July. The top of the README claimed the product knows when a community is wrong, which SNMPv2c makes impossible: what it flags is a device that should answer and stays quiet. *Known limitations* described a VLAN limit that does not exist and hid the one that does — a Cisco trunk read from the VTP MIB stops at VLAN 1023 — pointed at a database backend that was never built, and offered LLDP as the cure for a write that never happens.

### Changed

- **External discovery and monitoring engines are a possible secondary evidence source**, not a closed door: optional, not a priority, never a runtime dependency. Integrations with vendor or platform APIs can be built on request.
- `js-yaml` 4.3.1 → 4.3.2 — development only, pulled in by ESLint.

## [2.11.6] — 2026-09-12

The release that taught the tool to say what it cannot see. The assistant declares the part of
the graph it was never given, a device that stays quiet to the community in use stops being filed
as one without SNMP, and the checks you run finally add up to a reading: is this network getting
better known, or are we only looking at it?

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **A trend on the verification timeline.** The *Checks* tab opened on a list of snapshots; it now opens on their reading — where you are, as the last check split into consistent, mismatched and not-verifiable devices, and where you are going, as the shape of the series. It **refuses a verdict** when the share it could not look at has grown, never compares a manual check against an automatic poll, breaks the series if the estate changes size, and below three samples says so: the confirmed share matures with use.
- **«Silent to this key».** With SNMPv2c a wrong community raises no error — the agent drops the request and the probe times out — so silence and *no SNMP* are indistinguishable from outside, and a whole estate gets filed as unmanaged after knocking with the wrong key. Discover says it now and counts them, but only where something authoritative expected an answer: a neighbour that declared the device over LLDP/CDP, or the project documenting it with an SNMP driver. Such a neighbour, when it stayed quiet, used not to appear at all.

### Changed

- **The assistant's context tells the truth about itself.** Cutting a list is honest; cutting a relation is not — one missing link makes two connected halves look separate, and from the inside you cannot tell. Topology, ports, PDU outlets, VMs and SSIDs now carry how much was shown and how much there was, and the prompt forbids answering past that line. Passive cabling comes out summarised by type while its names stay in the topology, where a path reads hop by hop: 56% off the context, at the cost of one question in twenty.

### Fixed

- **One number, one definition.** Free ports had two answers in the same context — a collector stopped counting at its cap, so a fully cabled switch reported 88 free in one block and 0 in another, and the prompt sent the assistant to the broken one. The verification tab counted divergences with a sum of its own, and the timeline silently dropped a bucket the report had been emitting all along.
- **The anti-invention check was accusing correct answers.** Addresses from the *not verifiable* category reached the model but not the digest that validates what it cites, so the assistant correctly reported an address the app had handed it and collected a *reference not found* warning beside a right answer.
- **A measured number that was never about the product.** `npm run check` counted the files on the disk it ran on — 548 on a developer machine, 520 in a clean clone — so the README quoted whichever of the two had been measured last. A source of the product is now what git tracks: 519 everywhere, with a gate that fails if the count ever reaches for an untracked file again. The Verify's categories were also declared as 6 in one place and 7 in another: there are 9.

## [2.11.5] — 2026-09-07

A maintenance release. Saving stopped holding the server still, three surfaces no probe had
ever touched were driven against deliberately hostile input, and one number on the Overview
stopped answering a question nobody had asked.

### Changed

- **Saving no longer holds the server still.** The write left the single thread, behind one queue per project — while a document went to disk, every other request waited for it. The version check moved inside that queue together with the write, and so did the choice of a new project's number: otherwise two saves, or two imports in flight, would both pass and one of them would disappear.
- **Text a person types has a shape and a ceiling** — project names, token labels, skin names, site fields: control characters removed and a 200-character cap, applied where each is written instead of in four separate places. Names arriving from a DCIM go through the same rule.

### Fixed

- **The Overview counted who had not failed, not who answered.** A device configured for SNMP but never queried read as one that answers, so a project nobody had polled reported *all reachable* in green. The three states are told apart now, and the row's label says what its number says.
- **A misbehaving DCIM can no longer hang an import** — a page whose *next* pointed at itself made the client fetch forever, and a two-megabyte device name travelled through untouched.
- **A report whose list is not a list** answers *400* naming the field, instead of failing halfway through a PDF.
- **Cables outlived the ports they were on.** Reducing a device's port count left links attached to ports that no longer exist; they are found and named, with SFP numbering respected so a real uplink is never cut.
- **Two sessions can no longer overwrite each other's organisation** — the same version check the projects have, with limits on sites and links; a panel skin has a size limit; an API token can be given an expiry; and Windows name discovery ignores answers that did not come from the host it asked.
- **The REST API v1 answers the right question** for a path it does not serve — *404* for a read, *405* with `Allow` for a write — and a project id that is not a number is refused before it becomes a file name.
- **The floor-plan grid no longer flashes** when a project that has it switched off is opened, and label export speaks both languages.

## [2.11.4] — 2026-09-07

A security release. Two smoke passes went over the product — the code, the app driven
live, then the surfaces the first pass had not touched. Everything short enough to fix
safely was fixed, each finding reproduced first and each covered by a test. Nothing here
changes what the app documents; what changes is what it refuses to do.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **Anyone can change their own password** — `POST /api/auth/password`, viewers included, who had no way to. It asks for the current one, keeps the session that made the change and expires the account's others.
- **Every secret can live on the data volume** — `INFRANET_API_TOKENS_FILE`, `INFRANET_AI_CONFIG_FILE`, `INFRANET_DCIM_CONFIG_FILE`, `INFRANET_SESSION_SECRET_FILE` — and `INFRANET_AI_ENDPOINT` pins the AI endpoint, so a key set by the operator cannot be redirected from the interface.

### Changed

- **The Docker image runs as a non-root user** and keeps the secrets out of its layers, on the `/data` volume.
- **Signing in is stricter**: the session id is regenerated on login, a new password needs eight characters, and throttling counts per address *and* account — behind one proxy, ten failures used to lock out everyone.
- **The topology crawl stays in internal address space** unless you declare otherwise, with depth and device count capped; a VLAN id outside 1–4094 is refused instead of quietly clamped; and every `/api/*` answer carries `Cache-Control: no-store`.

### Fixed

- **A management URL could carry credentials out of the app.** With a `javascript:` scheme it ran in the app's own origin when opened; written without a scheme (`admin:pw@10.0.0.1`) it travelled with its password into the REST DTOs, the Ansible inventory and the context sent to the AI provider.
- **Revoking a session survives the next login** — a demoted administrator who left a tab open used to get their rights back simply by signing in elsewhere.
- **The export stopped being a way in.** It could read files off the server through an image reference, hang forever on a malformed PNG, and freeze the single thread the server has for nineteen seconds on one long cell.
- **Work no longer disappears quietly**: a malformed save rewrote a project as empty and answered *200 OK*; undo and redo did not light «Save»; deleting a rack left its HA partner pointing at something gone; closing the tab said nothing; and an import from discovery went unrecorded in the document's journal.
- **Values are checked before they are used** — a subnet prefix outside its range, a `projectId` that is not a positive integer, a non-string username (a 500, now a 400), a snapshot id before it becomes a path, and the saved DCIM token, which now travels only to the instance it was saved for.
- **Three strings that had never reached either language** now follow the chosen one, and `<html lang>` follows it too.

## [2.11.3] — 2026-09-04

One question — *how much do I trust this?* — used to be answered in seven vocabularies.
It is one alphabet now, on the five screens where the question is actually asked. No engine
was merged and no number moved: what changed is the word you read.

### Changed

- **Six signs, learnt once, read everywhere.** *Measured*, *Declared*, *Derived*, *Contradicted*, *Not declared*, *No reading* — on a cable, a panel field, a discovered host, a floor-plan tile and the Dashboard. The two absences are drawn identically on purpose: the word says who has to move next, you or a probe.
- **A cable's «Status» row went from five badges to two plus a detail.** Three of the five answered that one question in three incompatible notations, one of them a percentage that contradicted the other two. What a link *is* (access, trunk, LAG member) and how far it is trusted are separate questions now, with the protocol and score in a quiet chip behind the grade.
- **The property panel says who wrote each inventory value** — a mark per field and one legend at the top, instead of a paragraph explaining it field by field.
- **Discovery grades a device by its signals, never by its score.** The score is an additive vote that reaches «high» with no SNMP and no LLDP at all, so a well-summed pile of weak clues used to read as a measurement. *Measured* now means something authoritative spoke, and a barely-recognised device is no longer painted red.
- **The floor plan and the racks say in words what they used to say only in colour.** A red halo, a greyed-out tile and a grey ring were the last place in the app with no words at all.
- **The Dashboard speaks the alphabet it gave its words to.** It is where the six words came from, and the last screen still spelling them its own way — a row could show the new pill beside the old tag, *Measured* against *measured*. Every badge there is one pill now, and the renderer asks the engine which tags are certainties instead of holding a list of its own. `declaredNet` had been carried out of the alphabet by a fork made for Italian gender agreement.
- **A grade's colour, and a tag's, exist in exactly one place.** Tint, border and dot derive from one ink, retiring three hand-written colour tables, a fifth amber, two off-token literals and a colour token repeated on every tag.

### Fixed

- **The guard that derives the Dashboard vocabulary read only one of its two birth sites** — `prov:` on rows, `tag:` on list items — which is how a word could sit outside the alphabet with every gate green. It reads both now, and the words of the second site that answer a *different* question (no gateway, unverifiable, stale…) are declared as non-certainties instead of left unmapped.

### Removed

- **The cable's proof-state badge**, the sixth vocabulary for the same question, with its colour table, its CSS class, its seven translation keys and `badgeInk()` — a helper that existed only to pick legible text for those solid backgrounds. The `cableProof` engine is untouched: what changed is the alphabet its result is read in.
- **The discovery row's «switch · port» badge**, which named the access port a device was found on. The row was crowded and this was the least load-bearing thing on it; the FDB correlation behind it still runs.

## [2.11.2] — 2026-09-01

Post-release polish: the Overview reads the same in every section, wireless discovery
explains itself, and a transitive dependency advisory is cleared.

### Changed

- **All six Overview sections give their verdict the same way, and «I don't know» is now grey everywhere.** There used to be two verdicts — a sentence in the Summary columns, a hand-built number in the other three lenses. They are one component now: the number where the answer is a number, the sentence otherwise. A section with nothing to judge shows grey and says what is missing, instead of a green that was never earned or a red that promised a diagnosis nobody made — a never-synced project no longer reads as a fault.
- **Wireless discovery says why it found nothing, instead of three silent zeros.** A Sync that made no wireless associations used to report `0 / 0 / 0` and no reason, so an access point that answers no SNMP looked broken. Each of the five gates that can skip a device is now named — no clients read, no declared SSID, client not yet in the document, not an endpoint, rejected pair, manual link — and a wired-only network stays silent, as it should.

### Fixed

- **An OpenWrt access point was not recognised as wireless.** On Linux a radio in AP mode reports itself as Ethernet, so recognition falls back to the interface name — and the current OpenWrt name `phy0-ap0` (and the `wlx` name of a USB adapter) did not match. Both match now, with the reverse pinned too: no wired interface may be read as a radio.

### Security

- **`qs` pinned to 6.16.0**, clearing two advisories carried transitively under Express. Neither was reachable here — the `arrayLimit` bypass needs `comma: true`, which the app never sets, and bodies are parsed only by `express.json()` — but the fix is a one-line `overrides` that leaves Express and body-parser untouched.

## [2.11.1] — 2026-09-01

Faster where you feel it, and a few things the app used to state without having measured them.

### Changed

- **The project list is paid once per save instead of once per read.** Every call re-read and re-parsed every project file on disk, synchronously, so nobody else was served meanwhile. It now costs about 1 ms instead of 68 on a large installation, and a save makes the list re-read only the project that was saved.
- **A full canvas render reuses the DOM instead of recreating it.** 55 ms at 500 devices and 92 at 1000, where it was 119 and 203; the floor-only render no longer grows with the project at all, and dragging a device no longer produces a single long frame.
- **Selecting a device no longer rebuilds the whole canvas.** A click cost 122 ms at 500 devices and 205 at 1000; it now costs the same at either size and repaints only what depends on the selection.
- **Two hot lookups are no longer paid on every render.** Resolving a port to its device is remembered, and the rack-unit height no longer forces a whole-document style recalculation on each redraw.
- **Save is loud when there *is* something to save.** With the document clean it used to be the strongest button on the toolbar, and unsaved work showed as a faint amber outline. The emphasis is the other way round now, and the button no longer changes width between the two states.
- **Notifications stay until you dismiss them.** They used to share one box and fade on a timer, so a second message overwrote a first nobody had read yet. Each is its own card now, stacked in a column you empty yourself.
- **The status badges no longer shove the toolbar.** The four of them sit in one bay after the search field: with all four lit, the action buttons move by zero pixels instead of 267.
- **The toolbar reads as groups instead of one long row.** Thirteen dividers became the five that mark what the bar actually does, Delete is no longer painted red at rest, and History gets its word back.
- **Cable badges are readable.** Four of the twelve wrote white text on a background that could not carry it — the worst, at 2.03:1, was the one warning you *not* to trust that cable. The ink is now derived from each background instead of fixed.
- **A media converter on the floor plan is labelled «Converter».** In Italian its old label was also the word for *medium* recognition confidence and *medium* VM criticality: one word for a device type and for two unrelated scales.

### Fixed

- **A port's VLAN that could not be read was written down as VLAN 1.** Zero is not a value a PVID can take — the standard uses it to mean *no VLAN* — so a zero there was a decoding failure, and writing 1 over it made a failure look like a measurement. On a device that switches VLANs that invented 1 could outrank a network documented by hand. It stays absent now.
- **A save in flight can no longer be overwritten by another one.** The temporary file used during a save was named after the process rather than after the write, so every save of the same project inside one server shared a single filename.
- **An import can now say which networks a link makes reachable — where NetBox actually says so.** Two coherence checks needed that answer and had never once run. A tunnel and a circuit carry nothing about the networks they serve, so the field stays empty there deliberately rather than being guessed; the one chain that does exist — an L2 service on a VLAN, and the prefixes declared on it — is read.
- **Extreme switches were showing the generic icon.** A word boundary does not fall inside `ExtremeXOS`, so the pattern that recognises network operating systems never matched it.

## [2.11.0] — 2026-08-31

A project documents one building; this release documents how the buildings talk to each other — the sites, the WAN lines each one buys, the tunnels between them, as a map and as a form in the same place, with the declared model checking itself and a WAN chapter in the handover dossier.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **Sites and links: the multi-site layer, as a map and as a form.** A panel beside the project picker holds the organisation — its sites, their WAN lines, the tunnels between them. Clicking a site walks down into that site's own project, and the sub-header path leads back up. Writing it by hand is the primary path, not a fallback; reading is open to everyone and writing is admin-only, because documenting is not administering.
- **Each site's box says how much is inside it** — devices and racks, counted server-side inside the parse the project list already does. `null`, never `0`, when a project has no readable state: a project whose contents we do not know is not an empty one.
- **The device holding each end of a link, picked from the site's project or typed.** WAN-edge kinds are suggested first and nothing is filtered out — somebody terminates a tunnel on a NAS. What you pick shows as linked and says when it stops resolving; what you type stays a declaration.
- **A site can take its networks from its project**, in one button. It takes the *declared* rows, never the /24s inferred from device addresses, and it only ever adds.
- **The declared model checks itself.** `lib/inter-site-audit.js` reports a tunnel carrying a network no site claims, the same subnet at two sites, an end pointing at a site that does not exist, a spoke touching no hub, a link declaring a WAN line that belongs to neither of its sites, a link that never says which line carries it, an implausible MTU or bandwidth, and an address declared *public* that is not one — RFC1918, a carrier's `100.64`, a loopback, classified off the IANA special-purpose registry rather than a vendor list. Inconsistencies and gaps stay in separate lists, because a missing line and a false one are not the same thing, and every check that could not run leaves its name and its reason instead of passing for a clean bill of health.
- **The map is drawn by a pure, deterministic module.** Same input, same coordinates, every time — which is what lets the browser, the PDF and the coming draw.io export draw the same map. It zooms and pans with the floor plan's own controls; parallel links fan apart instead of overlapping; a link pointing at a site that does not exist is reported as undrawable with the missing name.
- **The organisation is stored, and the server decides what is well-formed.** `data/organization.json` holds one organisation per installation — not a copy inside each project. `GET` returns it with its audit; `PUT` is admin-only, re-normalises the body and answers with what was actually written plus a count of what was refused.
- **The WAN lines of a site can be read from NetBox.** Circuits become uplinks or inter-site links depending on where their two ends land; a line whose far end is a carrier's provider network stays an uplink and the cloud is said rather than modelled. The bandwidth comes from `port_speed` on the site-side termination, in kbps converted to Mbps. The cable leaving the termination identifies the WAN port — device and interface — so the line can be recognised.
- **What links two sites is read too.** NetBox keeps L2 services and tunnels in `vpn/`, which nothing was opening: VPLS, IPsec, GRE and the rest now arrive alongside the circuits. Their kind is *translated* from NetBox's own closed vocabularies rather than guessed from free text, and anything with no counterpart enters as `other` carrying NetBox's label.
- **After an import, InfraNet offers to register the site on the map** — it offers, because joining the organisation is a company-level declaration. A project already registered says so; a namesake with no project is linked rather than duplicated; a project born from more than one NetBox site is refused with the reason.
- **The dossier gains the WAN chapter.** The map redrawn for print — vector, with its own colours, so it does not come out black or in the generator's theme — and one recovery card per line and per link: who sells it, the circuit id you dictate on the phone, the port bandwidth, the SLA reference, the WAN interface with when it was read, the public addresses as a list, the device holding each end, and the networks the link makes reachable, which on an IPsec **are** the encryption domain. The header counts the chapter's own holes instead of hiding them.
- **A floor plan gains a second level of containment: the storey.** Drawn like a room, not modelled as a device, so a two-storey building stops being two projects or one flat drawing.
- **A value can carry how we know it.** `lib/provenance.js`: `declared` (a person wrote it, and it never ages), `measured` (read from a device at a stated instant) or `derived`. A bare value is deliberately not promoted to `declared`, and a measurement with an unreadable timestamp stays `undated` rather than being stamped with now.
- **Every field of a project has a written class** — `document`, `measure`, `derived`, `private` or `secret` — and therefore a decided fate in an export. A field a person can type in the UI stays a `document`: erring that way adds one field to an export the user made themselves, erring the other way deletes somebody's work.

### Fixed

- **An edit made while a save was in flight disappeared, and the interface said «saved».** The unsaved dot now stays on: that edit could not have been inside a request that had already left. With autosave on, the last edit of the day could stay in memory and never reach the disk.
- **Two sessions saving the same project both got 200 OK, and one afternoon vanished.** The project now carries a version: a save that would overwrite somebody else's work is refused with who wrote and when, and offers to overwrite. Whoever sends no version keeps the old behaviour, so imports, scripts and tests need not learn a protocol.
- **A project served from its backup arrived without saying so.** When a project file cannot be read the store falls back to the last valid copy — older content — and in the same instant the version marker answers «I cannot tell», which lets the save through: the older version then became the project. The browser now warns when the project opens, before it can be saved over, and says which of the two failures happened. A project whose file broke also stays *in the list*, rebuilt from that same copy, instead of disappearing while its content sits intact beside it.
- **Credentials were blanked from a hand-written list, in two copies** — so a fourth secret field would have gone out in the clear with the suite still green. The container is now classified field by field, and both consumers ask that classification for the list instead of keeping one each.
- **A project export carried measurements by construction of a blocklist** that had to be remembered; it now follows the field classification.
- **Running the headless test suite could overwrite your organisation.** The end-to-end harness redirected every store to a temporary directory except that one.
- **Deleting one of two identical networks deleted both.**
- **Every port MAC was lost when importing from NetBox 4.2 or newer**, which moved MAC addresses into objects of their own; and a trunk's native VLAN now survives the import.
- **The import knew which port the WAN line lands on and threw the answer away** — the first question of a line that is down.
- **Two sites sharing one id both went in, and one of them vanished from the map.**
- **On a hub-and-spoke map the sites sat on top of each other** and the links disappeared underneath.
- **A bandwidth no line can have reached the recovery card**: `0`, `-100` and anything else that is not a measurement.
- **Which project opens at start-up was a coin toss** — `updated_at` is truncated to the second, and two projects saved in the same second left the order to the filesystem.
- **The floor plan grid ended and you could walk off it**; a storey could be drawn but not moved or deleted; and the properties panel called a storey a room.
- **«Sites and links» jumped back to the top of the list on every change**, so editing the eighth site meant scrolling back to it each time.
- **«Save» has its word back at 1920**, where most screens are: it had been collapsed to its icon by a measurement taken on the other side of that width.
- **The sub-header said «No project» while a project was open**, and a toolbar button's height depended on whether its label happened to be visible.
- **The import result printed a raw `{n}` at the reader**, and had no singular: «1 linee», «1 servizi» and four more like them.

### Changed

- **A link between two sites answers two questions, not one.** «MPLS» and «IPsec» sat in one dropdown, and they are not alternatives — an IPsec runs *over* an MPLS every day. The model now carries what it runs on (`transport`) and what runs on top (`tunnel`), the technologies went from five to twelve, and the words are the ones a carrier's contract uses rather than ours: *technology* and *topology*, *overlay* and *underlay* explained where they are used.
- **A WAN line's bandwidth field is the port's, not the contract's** — in the panel, in the dossier and in the import, which reads `port_speed` from the site-side termination and never the circuit's `commit_rate`. They are different numbers: on the reference archive one line sells 100 Mbps over a 1000 Mbps port. The field arrives empty more often as a result, and the panel counts and names the lines it left empty.
- **A WAN line carries public addresses, plural**, because one was false as soon as there is a routed block, an IPv6 alongside it, or an HA pair; both ends of a link name their device and their site rather than «first» and «second»; and a link says who sells it and under which circuit id whatever its kind.
- **The coherence panel states the fact and stops adding what follows from it**, says each thing once instead of repeating its heading on every row, and «I could not check» stopped meaning «there was nothing to check».
- **The recovery card became a checklist rather than an inventory**: an IPsec link carries the two proposals you actually retype and a pointer to where the key lives — never the key.
- **The Provider field suggests the providers already in the document** and still takes anything typed, matched on identity rather than on spelling.
- **The map's chips say who sells a link**, a site's colour says whether a finding names it, and clicking a link's badge opens the row that describes it.
- **The «add» buttons moved into the tab bar**, one per tab, so adding the twelfth site no longer means scrolling past eleven; Save sits next to the project bar; and the multi-site button says «Multisito» instead of being an icon with a tooltip.
- **The NetBox import stops flattening the location hierarchy into a name**, and the box reporting a WAN read went from 389 pixels of prose to three lines and two drawers.
- **The overview stopped declaring it was not looking at the WAN**, which had stopped being true.
- **Two fields left the multi-site model** rather than staying as free text nobody filled, and the panel's lists are comma-separated like the rest of the app.

### Removed

- **The «next step» nudge is gone from the sub-header.** It sat in the middle of the bar on every screen, permanently, telling you what to do next.

## [2.10.2] — 2026-08-27

### Fixed

- **The port table stopped writing «1» into the VLAN field of a port nobody had declared.** `_effPortVlan()` always answers — with no source it falls to the site native, which is the right answer for the *cable* and not for the *port* — and writing it inside an editable input turned it into a statement. The properties panel already knew this and left the field empty with the number as a placeholder, so the two disagreed about the same port at the same instant. The test is now `hasPortVlan()` in `app-util.js`, twin of the `hasPortStatus()` that was already there for the identical problem on port state, and both renderers ask it.
- **The L3 report stopped calling «declared» the VLANs a project is merely born with.** A new project seeds `vlanColors` with 10/20/30/40/99 as a palette, and every one of them earned a row reading «declared VLAN, no network» — declared by nobody. A colour is not an act; a name is, and so is having chosen who routes it. ⚠️ The palette itself stays whole, so a prefix citing VLAN 40 keeps its colour: what narrows is who earns a row of their own. It is the same warning `ipam-audit` already carried — it compares against what was declared and never against `vlanColors` — which had not reached here.
- **A model recognised in a scan could take the wrong vendor's model when its designation collapsed to a short number.** Stripping the leading vendor code off a model core left short shared numbers that met across vendors — a TP-Link «TL-SG1008D» resolved to «D-Link DES-1008D», a D-Link «DES-1024D» to «Fortinet FortiSwitch 1024D», both reducing to «1008d»/«1024d». A false exact on the SOHO long tail is the very kind of invention the recogniser must not make. A core now carries an EXACT only when it stays specific — it keeps a separator («2960-24TC-L») or has at least two letters («SRX300», «GS308E»); a core collapsed to a short number is left to the family step, which needs two or more variants and can never assert a single wrong model. Vendor-neutral, a rule on the shape of the core and never on the brand, and it subsumes the earlier bare-number guard. Found by a broad SOHO sweep across vendors.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **A cable whose device carries an IP in a different VLAN than its port now says so.** The colour follows the endpoint's declared-IP VLAN while the port shows its own; instead of the two disagreeing in silence, a sober warning (`ip-vlan-mismatch`) names both numbers. The verdict is decided once in `link-vlan-color` and only reported by the cable validator, like `vlan-ends-disagree`.
- **A trackpad pinch now zooms the floor and the rack in Safari.** Chrome and Firefox deliver the pinch as a `ctrl`+wheel event the zoom already caught; Safari sends its own `gesture*` stream with a cumulative scale, and nothing was listening. The scale ratio now drives the same `zoomFloor`/`zoomRack`, with the point under the fingers held fixed.
- **Clicking a cable in the dashboard now lights up its path on the floor.** The «Cables» list opened one endpoint of the row; a cable row now carries its link id and, on click, leaves the Panoramica and traces the whole physical route (through patch panels) across the floor and the rack, with the «Physical path» panel open — reusing the same highlight the topology view and the port popup already use.
- **The dashboard’s subnet, gateway, VLAN and LLDP/CDP neighbour rows are clickable too.** A subnet or gateway opens its network detail in «Networks»; a VLAN opens its card in «VLAN»; an LLDP/CDP neighbour that matches a documented cable lights up that cable’s path. Each one leaves the Panoramica for the place where the item is edited or shown — the same move the cable rows already make.
- **A device that answers on more than one NIC is imported as one box, not one per address.** A multi-homed server or NAS shows up in a scan as several rows — one per responding IP, each with its own MAC — and each used to become its own node. A pre-pass (`lib/host-merge.js`) now folds those rows into one, on *authoritative* keys only: the device's own IP table, its serial number, its SNMP engine-id, its mDNS UUID — never a shared name, a MAC or a model id, which identical or neighbouring boxes also carry. The fold is shown (a «+N NIC» badge that names the key) and reversible (a «split» control), and a hard veto keeps two boxes apart the instant their serials disagree.
- **Each interface now shows the IP it owns.** The port panel always had a per-interface address field — a router has one address per interface — but nothing filled it. A Sync now takes the address the device publishes for each interface (from its own IP table, matched to the interface by index) and writes it on the matching port, fill-if-empty so a hand-typed address is never overwritten. It is also how a folded second NIC resurfaces: the box declares the interface, and its port carries the IP on the next Sync.
- **A model string measured in a scan can now be matched to the catalogue, with a confidence it never overstates.** The device-type resolver (`lib/device-catalog.js`) only matched exact keys and only ran in the DCIM import; it gains a fuzzy `model-core` stage and a separate `confidence` field. An order code or an ENTITY-MIB `entPhysicalModelName` resolves `exact`; a bare family root like `2960` resolves `family` — several variants, carrying no entry, so ports and rack height can never be auto-filled from a guess. A part-number index (the order code many devices report verbatim — `WS-C2960-24TC-L`, `J9776A`, `ISR4331/K9`) is tried first; a bare number is barred from `exact` (no «Nexus 9000» → «ION 9000»), and version strings, unmatched part numbers, OS banners and a virtual verdict all decline. Opt-in (`{fuzzy:true}`), so the DCIM import stays exact-only and byte-identical. A golden trap-table is the oracle.
- **A scan now recognises the device model and proposes it, without ever applying it on its own.** Each discovered row is resolved against the catalogue — from its `entPhysicalModelName`, else its `sysDescr`, else its mDNS model (the resolver self-filters banners, so feeding `sysDescr` is safe: a Zyxel reports «GS1900-24» there, not in ENTITY-MIB, measured on a real /24) — and a chip in the results names the match, `exact` or `family`. On import the recognised model rides onto the node as a *measured proposal* (`modelMatch`), never as the editable `model` field and never touching the ports; the properties panel shows an «Adopt» banner, and only an explicit click applies the full template — the same manual choice, one step shorter. Vendor-neutral, no per-brand rule.

### Changed

- **The neutral cable colour is kept a step lighter than the inactive-port grey** (`#6b7d99` → `#a6aab1`), so a neutral cable (multi-VLAN trunk or routed) crossing a port at rest stays visible instead of blending with `--inactive-color`. One definition — floor, rack, topology, PDF and draw.io all follow.
- **The port panel’s VLAN section reads at one size.** Its explanatory sub-texts — the trunk summary, the VLAN-name tag, the range hint, the «N VLANs configured» line — now use the hint size like every other hint (secondary weight is carried by colour, not a smaller body), and the carried-VLAN field matches the native-VLAN field instead of a smaller monospace box.
- **The cable diagnostics now read in one voice, and the trunk carried-VLAN warning is legible again.** When one trunk end carried no extra VLAN the warning printed a bare «—» as the subject of the sentence («— only on one side»); each side is now named after a label, so the placeholder reads as «none». The Italian dropped the untranslated «Allowed VLAN» / «allowed-list» for the app’s own «VLAN trasportate» (carried VLANs), and the three VLAN-mismatch titles — access, native and carried — now share the «not aligned» register their own fix line already used («Align…»). Two smaller alignments came with it: «Max speed» to match the field label, and «permanent link» for the TIA-568 term.

## [2.10.1] — 2026-08-23

### Fixed

- **A VLAN nobody declared is left absent, not written down as 1**, and the measurement no longer outlives the reading that produced it. On the bench a Cisco vIOS publishes neither table that carries an access port's VLAN, and all nine of its ports came out on VLAN 1.
- **A port bundled into an aggregate inherits what the aggregate declares.** The lookup used the logical id where the index was the interface index — `Po1` is id 1 at index 10 — so the block had never once run.
- **An interface that calls itself virtual is not a port you can cable.** A Cisco wireless controller publishes «Virtual Interface» beside its real port, and was documented with two.
- **A management interface written out in full is the one announced in short.** «Management Port» in the interface table is «mgmt» over LLDP, and the cable was lost without a word.
- **The native VLAN of a Cisco trunk is read instead of assumed.** It lives in a third column nothing was asking for, so every trunk read VLAN 1 — right by coincidence until someone sets `switchport trunk native vlan 99`.
- **A cable's colour asked the wrong question, in eight places, of the wrong device.** It painted the *native* VLAN, which on a trunk is one among several; an access cable now takes the one VLAN that applies and a trunk takes none, the authority is whoever *switches* the VLAN rather than whoever is typed «active», and one module decides for the rack, the topology, the floor plan, the PDF and both exports — which had already drifted into painting the same cable two colours.
- **A cable whose two ends name different VLANs no longer picks one and asserts it.** It went out as «VLAN 20, set by hand», the same hex as a cable whose ends agree, in the one state where the drawing was certain and the network was broken.
- **A switch declared in a stack could make the whole properties panel disappear.** The guard accepted two shapes and the panel read only one, so on a node the guard had just approved the read threw and took everything with it.
- **A device panel stopped filling itself in, and a camera stopped specifying itself.** Ninety-eight editable fields opened pre-filled with values nobody had declared and nothing had measured; clearing one wrote the default straight back, so «I don't know» was not expressible.
- **A device missing from the network had its red ring painted over by the device below it**, leaving a single horizontal line that reads as a rendering artefact.
- **A port declared faulty was exported grey, in all three exports.** Two functions shared the name `normalizeStatus` on `window`; the port one is `normalizePortStatus` now. ⚠️ On screen the red was correct — it was wrong only in the file you take into the machine room.
- **A cable whose two ends contradict each other is a finding, not just a grey line.** Neutral is also what a trunk and a routed link look like, so the one case where the network is genuinely broken was the only one without a name.
- **A VLAN the document carries and the plan never names is said out loud.** ⚠️ Not compared against `vlanColors`, which fills itself with every VLAN ever *seen* — the check would have been green on every project ever.
- **A hierarchy you wrote by hand can say it is one.** A `/16` with its `/24`s inside it was accused of overlapping its own subnets on every opening of the report, and the accusation was impossible to close.
- **A cable that does not exist no longer reports itself as carrying VLAN 1.** ⚠️ That literal 1 was also a second definition of the site native, which on a site declaring 99 still said 1.
- **Every VLAN on every Cisco switch was named «1».** The VTP fallback read column `.2` of `vtpVlanTable` — the state — instead of `.4`, the name, and the overview called the result a fabric in disagreement: five VLANs «in conflict» on the bench, four born from one digit of an OID.
- **The routed entry in the VLAN legend is a badge like the others, and it filters.** It read «instradato» at four times the width of a VLAN badge, and it was inert.
- **The strongest proof state of a cable is called «Strong», not «Fresh».** The badge names how strong the adjacency is, not how recent it is.
- **A MAC the network places at a documented device's address is no longer accused of being undocumented.** Infrastructure exposes no device MAC over SNMP, so the accusation was true in form, wrong in substance, and impossible to close.
- **A host the crawl only saw in an ARP table is asked who it is before being described.** Three pieces of bench infrastructure were each typed as a PC, one UDP round-trip away with credentials the crawl already had.
- **A disagreement about a VLAN name says who disagrees, and stops inventing ones that are not there.** It printed «DATA ↔ DATA» in the very case the check exists for; and names now compare through a case-folding key, since `default` and `Default` are one name written by two vendors.

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **A port can be declared L3, so a hand-drawn project stops claiming a router-to-router cable switches.** «Routed» was measurable and not sayable, and that cable fell to the floor and was painted VLAN 1 — not a missing answer but a wrong one. It is the third value of port mode rather than a switch beside it, and it can name which declared network it routes, which gives the device's SVI section the port column it was missing.
- **A routed link is told apart from one whose VLAN we simply cannot read**, and «routes» is measured as «is not a port of the bridge» rather than «owns an address», which any host does. ⚠️ Asymmetric on purpose: being in `dot1dBasePortIfIndex` is a veto, being absent proves nothing — a vIOS publishes it for two ports out of eight.
- **A cable that switches always has a VLAN, so it always has a colour** — every bridge port has a PVID, and where nobody configured one it is 1. The neutral is now a colour of its own and means exactly two things: a multi-VLAN trunk, or a routed link.
- **The cable panel says what the cable is and why** — «VLAN 99», «trunk — 4 VLANs, none prevails», «routed link» — with the source in plain words, and a trunk's carried VLANs as coloured pills.
- **A trunk whose declared VLANs no longer match the measured ones says so**, and the two ends are compared on what they carry rather than on the native alone — the most common cause of «it works for some VLANs and not others».
- **A router-on-a-stick stops being invisible.** A dot1Q sub-interface was discarded as «not physical», taking the VLAN and the address with it — on the bench the management address of a CSR1000v sits there, so the interface InfraNet was talking through did not exist in the document.
- **An address that lives outside every declared network is something the app says out loud**, judged per address family so a plan with no IPv6 accuses nobody.
- **«I could not check» stopped looking exactly like «there is nothing wrong».** Two fallbacks returned the shape of a clean network, and an audit that says nothing is believed.
- **A bundle is checked for how many members it has and where they live.** A group with one member aggregates nothing, and members on two devices only bundle if those devices are one logical switch.
- **A LAG's VLAN can be declared once, on the bundle**, instead of on every member with a coherence warning for the one you forgot.
- **The handover dossier prints what a trunk carries** instead of its native VLAN, which is the least informative of them.
- **The declared operating status carries the padlock the other hand-set fields already had.** It was set invisibly and could not be cleared.
- **The rack's zoom percentage became the way back.** Past a certain zoom the chassis falls outside its window and the only way back was the minus button, 10% at a time.

### Changed

- **Everything about a cable's VLAN lives in one collapsible section**, with the port mode moved up among the badges that answer «what is this cable». A trunk used to state its VLANs four times over; the pills carry it alone now.
- **A port has three states, and «idle» is no longer one of them** — one word had been doing four different jobs, and nothing read it to decide anything. The device's own word survives as `operWait`, printed untranslated.
- **A port with no link for three verifies is amber, not dark grey.** A `shutdown` is a decision and stays quiet; no link is an ambiguous symptom somebody has to go and look at. ⚠️ A deeper `#d29922` than the generic warning amber, written in three places since the exports cannot read a CSS token, with a test comparing them.
- **The status badges are bigger and stay on one line**, verified across all 1,680 combinations the row can produce.
- **Every info box in the properties panel states its rule in one line, at one size**, with the rest in its tooltip. They had carried five hand-written sizes, four of them off the type scale, and one box was written in Italian inside the renderer. A character budget guards them now.
- **The LAG section speaks the panel's language, and the proof badge's shape left the code that builds it.**

## [2.10.0] — 2026-08-20

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **NetBox locations become rooms on the floor plan**, with their racks and devices inside them. ⚠️ NetBox has no geometry — that the room exists is measured, where it sits and how big it is is our choice — and what has no location stays **outside** the rooms rather than in one nobody declared.
- **Hosting virtual machines is a capability, not a type.** Storage, NAS and servers carry the same VM section a hypervisor has, and the import stops rewriting a device's type to make room for them.
- **A declared life-cycle status** — planned through out of service. It changes how silence is read: a planned device that stays quiet is expected, and one declared out of service that *answers* is flagged.
- **Imported objects keep their DCIM identity** — ports, patch-panel slots and racks carry the id of the object they came from, so renaming a rack upstream is a rename and not a delete followed by an arrival. ⚠️ The reference never lives inside the InfraNet id, because ids get renumbered.
- **Two devices that announce each other are drawn as adjacent even when the port is unknown**, with `?` where the port would be rather than one picked at random. And a neighbour that produces no cable now says why — the silence used to look exactly like a device with no neighbours at all.

### Fixed

- **An LLDP neighbour is read from the subtype it declares, not from the length of its value.** «Six bytes means a MAC» lost the addresses written out in full and invented others out of port names — and the encoding is the *answering* agent's choice, not the advertiser's.
- **The local port of a neighbour is read, not assumed to be an ifIndex.** On the bench Arista, `Management1` is LLDP port 97 and interface 999001, so the cable was dropped without a word.
- **A port a neighbour identifies by MAC resolves to that port** instead of falling back to the first free one and being marked inferred.
- **A room follows the cursor while you drag it, and the grid you see is the grid you land on.** The live update was skipped in silence for rooms; and the grid was drawn at 40px while things snapped at 20.
- **The assistant no longer says every switch is full.** It counted port *records*, which only exist once a port is documented — 291 free ports per the Overview, 0 per the assistant, on all fourteen bench switches.
- **A PDU stops having two outlet counts.** «Apply model» wrote one level above `node.spec`, so the rack grid and the Overview disagreed by design.
- **The public API counts a device as SNMP-managed only if it can be polled.** Picking a driver was enough, so a device with no address landed in the `snmp_managed` Ansible group with nowhere to connect.
- **The Dashboard stops declaring a full network empty.** Loading a project reset the view flag while the page stayed put, so the Overview bailed out of every render and kept the empty screen drawn before the project arrived.

## [2.9.2] — 2026-08-18
**Power gets documented the way it actually fails: by group, not by socket.**

### Added

- **The server's round can send notices.** In **Settings → Notifications → When to notify** two new switches, on by default: *Automatic round: when it prepares new proposals to approve* and *when it fails, only half completes or does not start*. The notice carries numbers, the project name and a plain reason («the network did not answer in time»), never an address or a device name; it goes through the same rules as the Verify notices (frequency, daily maximum, quiet hours, channels, one message for everything). A failure that lasts gives **one** notice, not one per round: the next one comes after a round has gone well in between.
- **Outlet groups on UPSs and strips.** A group answers the question a UPS is bought for — what stays on when the power goes, and what can be shed to last longer. Two axes, measured across APC, Eaton, Vertiv, CyberPower, Ubiquiti and others: whether the group can be switched on its own, and whether the battery holds it. The rack repeats each group as a colour band above its outlets, over the fill that shows state; the handover dossier prints them. **Declared, not measured**: RFC 1628 has no outlet groups, every brand keeps them in a private MIB.
- **A UPS from the catalogue arrives with its outlets.** The slim catalogue kept only network ports, so 53 UPS models carried none. They now come across with name and socket type, and the group is read from the name where the maker wrote it — 56% of UPS outlets, measured. What the name does not say stays blank: position is not evidence. Applying a model never costs you work: what you wrote on an outlet survives, and groups you declared are not renamed.
- **`--from-canonical` rebuilds the slim catalogue without the network**, reprojecting it from the canonical file on disk and leaving the manifest and diff untouched — the source did not change, only the projection.
- **The rack tells a port shut on purpose from one merely idle.** InfraNet read only whether a port has link, never whether someone turned it off. The two off-states now share a monochrome scale — near-black for shut by hand, dark grey for no link across three verifies — and the PDF and draw.io export print the same colours. A cable you drew over a shut port gets a "Port shut" badge: your word and the switch contradict each other. A status you declared keeps your colour, and the reading expires when the switch stops confirming it.
- **The Dashboard says out loud that it never looks at port access control.** 802.1X, MAB and port-security were missing from the list of dimensions the summary does not judge, with a "Security" lens right above it — and there silence reads as absolution. Declaring it beats reading half of it: "authorized" alone cannot tell an authenticated supplicant from a port forced open.
- **Wi-Fi from a DCIM arrives as Wi-Fi.** An 802.11 interface is an antenna, not a port: radios now come in as radios with band, standard and their BSSs, up to the eight the model allows, and the ninth is declared rather than dropped. The channel enters only when comparable — a wide channel names a block, not the primary 20 MHz one — and WPA2 goes in as the common case with a row saying so.
- **Virtual machines land on the host that runs them.** A cluster with exactly one imported member is unambiguous, so the VM goes there and the reading is declared as a reading; a cluster with two or more says nothing, so the VM stays out with the reason. Adapters bring MAC, VLAN and addresses, and megabytes become gigabytes out loud rather than inside a division.
- **IPAM roles can fill the four VLAN declarations that read them** — management, voice, guest, native — matched once per role, not once per VLAN. "Access - Wireless" is not the guest network: a rule reading the word "wireless" would have declared the whole corporate network a guest network.
- **Compare with the DCIM, without writing anything.** Rows show the document value and the DCIM value side by side. A device you added by hand is never reported as "gone from the DCIM" — that would accuse you of your own work — only declared fields are compared, and "different" is not "wrong": with no per-field timestamp nobody can say who changed it.

### Changed

- **One site, one project.** Step one is the site list, and an imported project records the slice of the DCIM it was born from — measured from the devices that really came in. The comparison re-reads exactly that slice: against a single-site project, comparing everything reported 181 new devices, all true and all useless. The instance address is deliberately not written into the document, which gets exported and passed around.
- **The import preview says each thing once.** Four ways of stating the same numbers, and two attention signals whose counts disagreed — the banner counted devices, the row counts decisions. Now the estimate is the only statement of numbers, losses join it as chips that jump to the row explaining them, and rows whose default is already right collapse to one line.
- **The manuals no longer cut a box in half at a page change.** 9 split blocks in Italian and 8 in English, measured on the rendered PDFs, now zero — at the cost of one page.

### Fixed

- **A UPS's outlets stopped being thrown away on import.** Nothing in the model was missing: six copies of `type === 'pdu'` across import, panels, rack and PDF kept them out. They now ask one predicate. A UPS you documented by hand keeps its front panel until it really has outlets. **The ATS stays out on purpose**: its two inputs are the point, and outlets without them would imply the redundancy had been captured.
- **Nine kinds of device could not come in from a DCIM, and one came in wrong.** Cameras, phones, PCs, displays, projectors, door controllers, sensors, tablets and KVMs had no entry, so eight different terminals produced eight copies of one generic — the *rack* generic, even with no rack, and the name-guessing rule filed a "KVM Switch" under switches.
- **Renaming a radio changes the labels that name it.** The name lived on the device and nothing that composes a label ever read it: six independent derivations each sliced the internal port id, so a radio printed "Pradio2" whatever you called it. One function answers now — including the names the DCIM import had already brought in and never shown.
- **A shut port, and a reading that never arrived, stop counting as evidence about the cable.** Both fed the down-streak that promotes an inferred cable to ghost and darkens a port. A decision is not an observation, and an unanswered poll is not a measurement: link state is now measured into its own field with three states — link, no link, **not measured** — and `unknown(4)`, which the RFC defines as "the agent cannot determine", no longer comes out amber.
- **"Replaced device" is no longer claimed from a reading that never happened.** A walk cut short left only the low ENTITY-MIB indices and the survivor was crowned, overwriting a good measurement and then being compared as if fresh. A measured identity now has three states — reconfirmed, **last known** (kept and dated), never measured — and whoever accuses asks the same rule and stays quiet unless it was reconfirmed.
- **A container prefix no longer counts as overlapping the networks inside it.** An IPAM plan is hierarchical on purpose: on a seven-network plan of the usual shape, eight conflicts, none real. Same for one space declared twice in two VRFs. Both are recognised and counted separately rather than silently dropped.
- **An address the import had worked out now reaches the port it belongs to.** The address is the socket's, not the device's. A router that used to arrive with one address now arrives with five, and what cannot fit — a second address, an IPv6, an interface with no port — is counted and declared.
- **"Next free IP" stops offering an address the plan has already booked.** IPAM reservations sit on no device but are not free either: they now come in, land on the network rather than on a device, and keep their own share of the occupancy bar.
- **A count taken across the whole archive no longer reads as a count of what you are importing.** Importing a site with six unattached addresses announced a hundred and eighty-six. Narrowing it properly costs one call per network; until that is worth paying, the sentence says what it actually counted.
- **Three fixes to one row of the import panel.** A raw `{total}` placeholder printed as-is, because a closed allow-list of context keys had never heard of it; an example dumped eighteen networks instead of three; and a row speaking for a whole reading counted itself as a single case — "One IP address stays out" over a hundred and eighty of them.
- **A tooltip showed a raw translation key.** "Trunk symmetry" was declared by the engine with no wording in either language, and the it/en parity gate could not see it: the key was absent from both, so the symmetry was perfect while the hole was too. A structural test now checks that every declared dimension carries its label and tooltip in both languages.

## [2.9.1] — 2026-08-14
**Three answers that could be wrong are now right.** A patch release: no new capability, only correctness in places where the app was stating something it did not know.

### Fixed
- **A declared network is recognised as declared, whatever its shape.** The Verify and the Overview each read a CIDR with a reader of their own, both IPv4-only: an IPv6 network you had declared never earned its badge, and "declared if it sits in a subnet of /24 or wider" was a threshold from when every row was a /24 — a /22 or a /25 was judged against 24 instead of its own size. One reader answers now (`lib/cidr.js`), a row is declared when a declared network contains it and is no narrower, and the list counts the networks with no VLAN too.
- **A sighting with no date no longer counts as one from this morning.** Confidence fades with age, but only when the record carried a date; without one it never aged and scored like something seen yesterday. An unknown age now weighs as much as a month of silence and is shown as "Undated" rather than hidden — it is not called stale, and no age is invented: not knowing is the finding.
- **The AI chat being admin-only is recorded as a decision**, not a default waiting to be relaxed: opening it to viewers would take a rate limit and a spending budget first, not the removal of the gate.

## [2.9.0] — 2026-08-14
**A network is a thing of its own, and every address is checked — not just the first IPv4.** The subnet stops being a field of the VLAN: a network is first-class, its VLAN optional, the shape every real IPAM uses. Project format goes to schema 2, migrated in place on open.

### Added
- **A "Networks" panel** — every declared network in one list, sorted by address, overlaps spelled out. Add several at once; edit an address in place, delete one row, or clear the plan (both "clear all" actions ask first).
- **A VLAN can carry more than one network** (dual-stack, or a second range on the same SVI), and **a network can have no VLAN at all** — on a real NetBox, most of the plan.
- **IPv6 can be declared**, not just measured: a bare address normalises to its /64, and a /64 shows the addresses actually seen instead of a meaningless percentage.
- **`prefixes` in the REST inventory**, with VLAN (`null` when none), name, gateway, DNS and provenance.

### Changed
- **"Networks" comes before "VLAN"**: the addressing plan is the document, a VLAN is a label a network may carry. The VLAN card shows its networks and takes you to them; it no longer writes them.
- **The two gateways are named**: "Gateway (IP)" is the address, on the network; "Routed by" is the device, on the VLAN.
- **The L3 map is one row per network, not per VLAN**, and wider so device names are not cut.
- Addresses, CIDRs and MACs use the interface font with tabular figures; code and logs stay monospace.

### Fixed
- **Presence no longer depends on how a MAC is written**: a dash-separated or Cisco dotted address stopped matching and the device went grey forever. The five MAC normalisers became one, so a dotted MAC is also recognised as virtual or randomised.
- **A declared network's real mask decides, instead of an assumed /24.** That assumption was written in five places and decided three verdicts: a device nobody probed reported **absent**, a router invented inside a /22, dead hosts resurrected as discovery candidates.
- **No IPv6 gateway was ever checked**, and an IPv6 network read as empty: the L3 report and the overlap audit now walk every declared network, both families, comparing addresses by identity rather than by spelling.
- **An address written on a port counts everywhere** — occupancy, "next free" and the L3 map had all ignored it.
- **The assistant is told the whole documentation, not a third of it**: 23 of 30 documented parameters never reached the model, which answers only from what it is given. Secrets are unaffected — every block is an explicit allowlist.
- **Topology and cabling**: a cable inferred twice is removed even when the real one is corroborated; the crawl no longer overwrites a pinned name; a trunk set by hand stays a trunk.
- **The DCIM import stops throwing prefixes away** — 51 of 90 on a real NetBox were VLAN-less — and declares what stays out.
- **Smaller correctness fixes**: a link-local is not a duplicate (RFC 4007); an empty VLAN key no longer becomes "VLAN 0"; SNMP no longer stamps "VLAN 1" on a port it never measured.

### Security
- **The AI chat is admin-only**: it spends the admin's key and sends the project's topology to an external provider.
- **A colour from an imported project can no longer run as code**: a `vlanColors` value that is not a plain `#rrggbb` is snapped to neutral grey on load.

## [2.8.2] — 2026-08-12
### Added
- **An address on the port**: a router answers on one address per interface, and each one can now be documented where it lives.
- **Draggable columns in the Discover table**, with the Name column no longer repeating the IP that already has its own.

### Changed
- **Retention ceilings raised** where they were cutting history short (change journal, discovery sightings, verification timeline).
- **The change journal moves out of the project file**, joining presence and sightings in `history/<id>/`.
- The PDU loses its "Orientation" field, and its outlet chips are easier to read.

### Fixed
- **A device that will not answer SNMP no longer looks like a device that is gone**: an authentication failure is not an absence.
- The import preview stops announcing a limit that does not exist.

## [2.8.1] — 2026-08-12
### Added
- **Declared by the DCIM** — a read-only block in Properties showing what NetBox says, kept apart from what you declared.

### Changed
- **Presence lives in exactly one place**, and discovery sightings move out of the project file too: up to 96% smaller on a small project.
- **Fields nobody reads are gone** from the project file.
- **Portable exports carry the document only** — no presence, no sightings, no derived VLANs.

### Fixed
- **Looking at a project no longer changes it.**
- The browser tab has an icon.

## [2.8.0] — 2026-08-11
**Sync with NetBox, and a hardware catalogue that speaks its language.** Import is free; write-back is a paid module.

### Added
- **DCIM/IPAM import from NetBox** (free): base URL + API token stored server-side, progressive preview, selection by site/role/tag, explicit reconciliation. Devices, interfaces, cables, VLANs, prefixes, IP addresses and racks come across.
- **Imported racks are placed on the floor plan**; a cabinet with devices on both faces becomes two InfraNet racks (front / rear).
- **Patch-panel cabling**: front/rear-port terminations become a native pass-through chain, so a run through a panel stays one run.
- **A virtual chassis is imported as a stack**, a declared platform picks the Ansible network OS, and a device description is kept as a note.
- **PDU model**: up to 48 passive outlets inside the rack frame, an editable outlet list with what each one feeds, NetBox outlet status mapped to active/inactive/faulty, and management/console/auxiliary ports told apart.
- **Power chapter in the PDF report and the handover dossier** — one PDU per block, one row per outlet.
- **Vendor-neutral hardware catalogue** from the CC0 source, projected into a neutral port-slot model (management, copper, SFP/SFP+, QSFP…).
- **Portable, versioned project JSON**: projects carry a schema version; exports declare their format.
- **Write-back to NetBox** as a **paid module**: dry-run diff, create-or-PATCH by natural key.

### Changed
- **The import's reconciliation step is a list of decisions, not a list of warnings**: each row says what will happen, what it costs and how to change it. The separate manual-reconciliation panel is gone, absorbed into the same list; changing a decision no longer re-reads the whole DCIM.
- **The import declares what it leaves behind** instead of dropping it quietly, and "not in service" is a decision you make rather than a filter applied for you.
- **Device notes travel with their device** in the handover dossier, instead of a separate chapter to cross-reference.
- **High-density SFP rendering** for devices with large optic blocks.

### Fixed
- **A prefix with no VLAN is no longer documented as "VLAN 0"** — the first-class network of 2.9.0 starts here.
- **A device you switch off turns red, and stays red after a reload**: a measurement is not an edit, and it is kept beside the history rather than inside the document. A stale SNMP success no longer hides a proven absence, and an SNMP failure is drawn as a fault, not as a disappearance.
- **Verify, SNMP poll and topology stay responsive on large networks**: the port→node resolver went from scanning every node per port to constant time (4.4 s to milliseconds on 500 devices).
- **Port identifiers containing hyphens are resolved safely** across correlation, topology, drift and SNMP.
- **Manual brand edits stay manual-first**; discovery and SNMP no longer replace a brand you typed.
- **A PDU outlet set to "inactive" by hand stays inactive**, and a PDU in Ethernet management mode always shows its cable-able port.
- **The default "trunk + access" topology view shows all rack cables**, with the same emphasis as the exclusive states.
- Deleting a project also removes its timeline and snapshots; the import preview no longer multiplies the VLANs it reports.

## [2.7.3] — 2026-08-09
### Changed
- **A hand-typed device name is manual-first**: Discovery no longer renames what you named.
- **A retype is proposed, not applied**, on a device that is already documented.
- **A hand-set port count is manual-first**: SNMP proposes a different count instead of raising it silently.

### Fixed
- Drift's IP-change no longer overwrites a hand-pinned SNMP host.
- **Rack devices show honest presence**: absence is drawn where it was measured.

## [2.7.1] — 2026-08-06
### Changed
- **One "Automatic monitoring" replaces two schedulers** — a single timer with two depths, instead of an SNMP poll and a Verify going their own way.

## [2.7.0] — 2026-08-06
**The project can look after itself, and you can go back.**

### Added
- **Autosave** (opt-in, off by default): after a real change the project saves itself.
- **Scheduled Verify** (off by default): a silent documentation check on a timer.
- **A verification timeline**: each Verify appends a dated row, so drift has a history instead of only a last-known state.
- **Restorable snapshots and a unified History panel**: full-state snapshots you can go back to.

### Fixed
- The header stays on one row when the runtime badges appear.
- The "restore point created" feedback is visible from inside the History panel.

## [2.6.2] — 2026-08-05
### Added
- **The Security lens flags a wireless client whose IP VLAN is not its SSID's VLAN.**

### Fixed
- The VLAN filter matches the cable's real carried VLANs, and follows a wireless device to the VLAN of its SSID.

## [2.6.1] — 2026-08-05
### Changed
- The header buttons are evenly spaced and the search bar takes the free space; Verify sits centred between its dividers.

### Fixed
- On short screens the Dashboard columns scroll their own tiles, and an open drill-down list stays readable.

## [2.6.0] — 2026-08-05
**A cable says how well it is known.**

### Added
- **Proof-state for cables** from a pure engine: fresh or weak for an inference, ghost for one no longer corroborated, declared for one you drew by hand — a silent manual cable is *declared*, never a ghost.
- **A Truth Score on the Dashboard**: how many cables are ghost, inferred, declared.
- **A proof-state badge** beside the LLDP/CDP/MAC provenance, in the cable properties and the list.
- **Per-port miscabling detection**: the neighbour a port announces is compared with the cable you declared, and a mismatch is shown rather than silently trusted.

### Changed
- Inferred cables render dashed, ghosts attenuated.
- The drift "ghost cable" counts only inferred cables: a manual cable on a long-down port is a device down, not a phantom cable.

## [2.5.2] — 2026-08-04
### Added
- **Discover associates the scanned subnet with a VLAN**, so the same subnet is not typed twice.
- **A reveal toggle on every masked password field** — SNMP communities, the AI key, DCIM tokens.

### Changed
- The VLAN filter badge moves into the sub-header; cable tooltips join each device with its port on one line.

## [2.5.1](https://github.com/muttley1973/infranetpro/releases/tag/v2.5.1) — 2026-08-02
### Fixed
- Cable rendering ignores property-panel controls that reuse a port ID, so traces no longer start from the wrong place.
- Custom manual property values survive a re-render.

## [2.5.0](https://github.com/muttley1973/infranetpro/releases/tag/v2.5.0) — 2026-08-02
**The Overview becomes the Dashboard, and the report menu is absorbed into it.**

### Added
- The **Live reading** and **Management VLAN** tiles open a list, like every other tile.
- A **wireless VLAN coherence** verdict in the Security lens.

### Changed
- **The "Reports" menu is absorbed into the Dashboard**: free ports and the L3 map are drill-downs of the tiles that already state their numbers.
- **Free ports headlines real switch capacity** — the port where a new device actually goes — with the rest counted apart.
- The **Gateway** tile opens the full subnet→gateway map; the **Default community** tile names which known default a device answers to.
- The toolbar spells out its actions, and the freshness chip shows the age of the last SNMP read, colour-coded.

## [2.4.0](https://github.com/muttley1973/infranetpro/releases/tag/v2.4.0) — 2026-07-31
### Added
- Two legend pills **cycle through three states** (wired/wireless, trunk/access) instead of two.
- **Cables the active filter picked are drawn thicker**, whichever way it is filtering.
- **Every fan-out line can be clicked**, not only those of the open rack.
- **A passive hop can be declared occupied**: on a patch panel or outlet, *active* means a cable is in it.

### Changed
- **The README is a landing page**; language flags are SVG files, because no Windows font renders the flag emoji.
- **The release badge reads GitHub** instead of a hand-typed number.
- **Wall outlets are born `WA-01`**, matching the ones already on the wall.

### Fixed
- The breadcrumb says which view you are in; ENDPOINT hides VoIP phones too.
- A trunk no longer borrows the look of the cable you are tracing: thickness says *trunk*, glow says *you are following this one*.
- The toolbar stops wrapping at full screen.

## [2.3.1](https://github.com/muttley1973/infranetpro/releases/tag/v2.3.1) — 2026-07-31
**One classifier, and no word outranking a measurement.**

### Added
- A shared **classifier corpus** (53 rows) and two goldens, run through *both* engines: the browser and the server can no longer disagree in silence.
- **Emulation platforms are a class** (GNS3, containerlab, EVE-NG…), not the bench they were first written on.
- The browser reads the **sysObjectID** for types it had no regex for.
- The Overview opens **rack space and free fibre** as lists, and free ports gain a "by speed" tab.

### Fixed
- **A word no longer outranks a measurement**: a description saying `ios` scored higher than a device that answered.
- **Brands stop deciding types**: `apc`, `raritan`, `sony`, `cyberpower`, `liebert`/`vertiv` all make more than one kind of thing.
- **"switch" is no longer the answer for the unrecognised**, and a vSRX is no longer a router because `srx` appears inside its name.
- A Synology is recognised by its product line; on managed gear the MAC comes from the interfaces, where it lives.
- A patch panel with nothing filled in no longer declares a specification.

### Changed
- Inference rules built on an identity string (HP factory hostname, Juniper names, phone-vendor list) lose weight to rules built on measurement.
- **"Detected identity" moves to the top of every property panel**; IP and MAC share one row.

### Repository
- ⚠️ **The commit history was rewritten and force-pushed** (English messages, no bot trailers).

## [2.3.0](https://github.com/muttley1973/infranetpro/releases/tag/v2.3.0) — 2026-07-30
**A sixth lens — Health — and a long pass on numbers that were stating more than they knew.**

### Added
- **Health lens**: what problems are there right now, composed from telemetry already collected.
- **Warranty and end-of-life dates** per device, feeding a Lifecycle row in Recoverability.
- The dossier opens with the **Overview page** and closes with **"What I'm not looking at"**, naming the dimensions it does *not* judge.
- **Fibre runs are validated** against their optical class: reach depends on the optic, not on the metre.

### Fixed
- **A zero that was never measured is no longer printed as a fact.** Across the Overview, the PDF and the dossier: "0 free addresses" with no valid subnet, "0 VLANs named" on a project with no VLANs, "0 fibre free" where no fibre was declared, "0 suspect ports · all coherent" on a project never verified, a rack that never declared its height getting 42U written into the document, a counter never supplied printing a dash instead of a zero. Where an engine fails, the answer is "not assessed", not a green tick.
- **A negative PoE headroom is a debt, not a margin.**
- **A measurement no longer overwrites what you set by hand**: a VM's power state, a LAG created by hand, a LAG renamed.
- **Ages are visible**: the SNMP indicator and per-device lamps turn amber past six hours, and a summary row that forgets its provenance no longer claims a human wrote it.
- The validators speak English too, and layout no longer scrolls sideways or overlaps at narrow widths.

### Changed
- A MAC's vendor comes from the **refreshable registry**, not a hand-written table; VMware's OID is no longer hardcoded.
- **"Add to map" no longer arrives with every candidate pre-ticked.**
- When SNMP finds more interfaces than the declared port count, the drawing shows them as proposed.

### Security
- **The backup pointer no longer reaches the PDF with credentials inside it**, and the same check now runs on the server, on save and on import — it lived only in the browser.
- **The SNMP community is masked** like the v3 passphrases already were, on devices and on virtual machines.

## [2.2.0](https://github.com/muttley1973/infranetpro/releases/tag/v2.2.0) — 2026-07-29
**Two new questions: can you bring it back up, and how exposed is management?**

### Added
- A **Recoverability (DR) lens** — if it falls tonight, can you restore it? — and a matching **DR section in the PDF**, one row per managed device.
- A **Security & Services lens**: encrypted SNMP versus clear text, default communities, management exposure.
- **VLAN names read over SNMP**, reconciled against what you declared.
- **IPAM conflicts, Gateway and Redundancy rows** in Conformance: the same IP on two devices, a declared subnet with no gateway, how many devices declare an HA twin.
- **Wireless association discovery** over SNMP, with an opt-in "AP mode" for devices that broadcast without being access points.
- **Hardware identity drift** as a seventh Verify category: a changed serial or model means the box was replaced.
- **A configuration-backup pointer** per device — where the backup lives, never the config itself.
- **Temporal confidence**: the discovery sightings already collected become a score.
- **Operating-system logos** in the device and VM panels.

### Changed
- **The declared addressing plan is law**: free addresses are measured against the network you declared.
- **One primary action, "Verify"**: the separate Sync button retired, the Verify overlay replaced by a result that stays in the Overview.
- **Conformance stops being green when the data is old** — past seven days a verdict is suspended, not assumed.
- A backup counts as fresh within 30 days, matching the device panel.

### Fixed
- Two documented devices sharing a MAC (VRRP/HSRP) no longer collide in the drift keys.
- The "Copy" button for an API token works over plain HTTP, where the clipboard API is not available.

## [2.1.0](https://github.com/muttley1973/infranetpro/releases/tag/v2.1.0) — 2026-07-24
**The Overview: is the document complete, does it still match reality, and what is coming next.**

### Added
- **The Overview view** — three columns and a health-dot verdict per column, red reserved for a project never synced.
- **Device labels say what a thing is**, not just where it answers.
- **IPv6 as a first-class address**, read from the device and from neighbour discovery.
- **An OS hint from the ping TTL** already captured by the sweep — low weight, never decisive.
- **vNIC ports and a dedicated VM card**: a VM can declare several virtual cards and be polled over SNMP like a device.
- **Honest presence on the floor**: red when confirmed absent, grey when not verifiable.
- **Eight new classifiable types** (ATS, NVR, PBX, VPN concentrator, console server, projector…).

### Fixed
- **A blind Check no longer reports "documentation aligned"**: observing nothing is not a clean bill of health.
- **Looking is not editing** — switching view no longer marks the project unsaved.
- **An absent field no longer states an invented default** (18 identity selects, cable types, and more).
- **"Configured for SNMP" is not "responding"**, and measurements are stamped with the time they were taken.
- **PoE classes were read off-by-one**, inflating every budget.
- **The AI context stopped scanning the whole project for every port**: 4.5 s to 5 ms on a large network.

### Security
- SNMP secrets are **redacted for read-only viewers**; the development auth-bypass fails closed.

## [2.0.5](https://github.com/muttley1973/infranetpro/releases/tag/v2.0.5) — 2026-07-14
### Added
- **"Apply model"**: search a real switch or router model and apply it — port count, layout and optics — in one click, from a **catalogue of ~4,100 models across 52 vendors** built from public-domain data.
- **draw.io rack export**: a native, editable diagram, one page per rack, one edge per cable, one layer per VLAN.

### Fixed
- **Fibre ports no longer render as phantom copper** (~553 of 4,070 catalogue models were affected).
- **The two floor-plan renderers share one builder** — they had drifted, so a partial redraw disagreed with a full one.
- Defaults that asserted things nobody set are gone (NAS RAID level, diskless-server storage…).
- **Discovery robustness**: an oversized HTTP body no longer hangs the sweep; an aggregate interface name no longer resolves to a same-numbered physical port.

### Security
- **The panel-skin importer's stored XSS is closed.** Secrets are owner-only and written atomically; the login timing leak is equalised.

## [2.0.4](https://github.com/muttley1973/infranetpro/releases/tag/v2.0.4) — 2026-07-10
### Added
- **Direct NBSTAT over UDP** names Windows hosts in about 40 ms, instead of shelling out per host.
- **Stealth mode shuffles both sweep phases**: a sequential sweep is itself a signature.

### Changed
- The Verify report stops repeating itself, and the PDF asset register lists IT assets rather than structural cabling.

## [2.0.2](https://github.com/muttley1973/infranetpro/releases/tag/v2.0.2) – [2.0.3](https://github.com/muttley1973/infranetpro/releases/tag/v2.0.3) — 2026-07-08
### Added
- **Closed-port devices identify themselves**: an opt-in multicast pass (mDNS, SSDP, ONVIF).
- **Off-segment discovery via SNMP ARP**, and **DHCP leases as a discovery source** with macsuck locating each MAC on its switch.
- A **"Project networks"** section in the Verify report, derived from the documented devices.
- The full **IANA PEN registry** (~66k organisations), so a new vendor resolves without a code change.
- A **bilingual PDF report** and an **audit-ready asset register**.

### Changed
- **One classifier, for real**: the duplicate legacy implementation was removed.
- **The MAC vendor stops deciding the device type** — the OUI drops to the identity tier.
- SNMP interfaces are matched to ports **by `ifName`, not by position**, so a hand-cabled port keeps its cable.
- A WLAN controller no longer counts as a Wi-Fi radio device: it has no radios.

### Fixed
- **Sync no longer stalls on a slow SNMP device**: a deadline returns partial data instead of hanging.
- **The presence audit no longer greys an unobserved subnet** in a multi-fabric project.
- **Performance**: the topology overlay batches its work — 724 ms to 7 ms on a large map.

### Security
- The AI key file is written owner-only, and a dead route that leaked an absolute path is gone.

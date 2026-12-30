# InfraNet Pro — Architecture

> The mental model, not a line-by-line reference. Read this first; then the code
> reads itself. For the full feature manual, see the PDF in this repo
> (`MANUALE_TECNICO_IT.pdf` / `TECHNICAL_MANUAL_EN.pdf`).

InfraNet Pro is a **self-hosted L1/L2 network documentation tool** — racks,
cabling, ports, VLANs, MAC/FDB, LLDP/CDP topology, SNMP discovery — with a
visual, commercial-grade UI. Vanilla JS frontend, Node/Express backend, JSON
file storage. **Minimal tooling** (a lightweight esbuild bundle for the frontend,
introduced by the in-progress ESM migration — see §10), **no framework.**

---

## 1. Non-negotiable principles

These are deliberate. Don't "fix" them without understanding why:

1. **Minimal build.** Pure `lib/*.js` stay plain UMD-lite (no transpile, Node
   tests import them as-is). The glue layer is being migrated to ES modules bundled
   by **esbuild** (`npm run build` → `dist/app.bundle.js`) to kill the implicit
   global coupling + `typeof` guards. **The JS strangler is complete:** all
   `lib/app-*.js` glue **and** the nucleus (`src/app.js`) are now ESM in the bundle.
   The only remaining classic `<script>`s are the pure `lib/*.js` and `export.js`
   (by design — golden lib-script rule). See §10.
2. **Zero esoteric dependencies.** Backend uses only Express, bcryptjs,
   express-session/rate-limit, net-snmp, pdfkit. Tests use **`node --test`
   only** — zero test dependencies. This is a point of pride and a selling point.
3. **`lib/` pure + glue.** Reusable logic lives in pure, testable modules in
   `lib/`. The glue (now ESM modules in `src/app-*.js`, bundled by esbuild) wires
   that logic to the DOM. (See §3.)
4. **Manual-first** ([ADR](docs/adr/manual-first.md)). User-entered data always
   wins; SNMP/discovery never silently overwrites a manual value.
5. **Localhost-bound.** The server binds `127.0.0.1` by default. It is a LAN tool that
   runs *inside* the network it documents, not a public service. `HOST` can change that
   (a container needs `0.0.0.0`), and a non-loopback value prints one `[SICUREZZA]` line at
   startup (`server/bind-warning.js`; `addrScope` decides what loopback is, not a string
   compare); `INFRANET_TRUST_PROXY=1` declares the TLS proxy and silences it.

> **Why these exist — decision records.** The *why* behind the rules that make the
> tool trustworthy lives in **[`docs/adr/`](docs/adr/)**: the data-integrity
> principles [manual-first](docs/adr/manual-first.md),
> [no-invention](docs/adr/no-invention.md) ("InfraNet computes, the AI narrates"),
> [vendor-neutral](docs/adr/vendor-neutral.md) ("build for every vendor, the lab
> only validates") and [measured-not-declared](docs/adr/measured-not-declared.md),
> plus architectural decisions such as [pure `lib/` modules](docs/adr/pure-lib-modules.md)
> (ADR D4). Code comments cite these by tag (`paletto #2`, `ADR D4`, …); every tag
> resolves from [`docs/adr/README.md`](docs/adr/README.md).

---

## 2. File map

```text
server.js              Express bootstrap: static files, auth, routers, listen (127.0.0.1)
auth.js                Sessions, bcrypt login, roles (admin/technician/viewer), user CRUD (a per-user Dashboard preference still exists on the server; the page no longer uses it)
server/                Backend (CommonJS): projects-store, netscan, classify,
                       pdf-report, label-sheet, routes/{projects,discovery,export,ai,skins,device-types,organization}
server/scan-target.js  The ONE reading of an address that is about to become traffic — scan targets,
                       crawl seeds and neighbours, poll hosts, reachability lists. `_parseIpv4Int`
                       decides, and what goes on the wire is the CANONICAL form: the same string is
                       checked and sent (`ping.exe` reads `010.8.8.8` as octal, i.e. 8.8.8.8, while the
                       project deliberately reads it as 10.8.8.8). Multicast, broadcast and 0.0.0.0/8
                       are never a host: a community sent to a group reaches the whole segment.
server/scan-plan.js    The plan of a scan over SEVERAL networks (the «Scopri» dialog): for a list of ranges it
                       calls `expandSubnet` once per entry — the ONE definition of a valid range — and says
                       which entries are scanned, which are wrong (with `expandSubnet`'s own message), which
                       are duplicates or sit inside another (a larger entry absorbs the smaller whatever the
                       order), the overlaps that stay and the total of distinct addresses, with the ceilings
                       (4,096 addresses, 32 entries) travelling in the answer so the page never keeps a copy.
                       Also `expandScanTargets` (the union, for the crawl's neighbour filter) and
                       `localNetworksFrom` (the machine's networks from `os.networkInterfaces()`: true netmask,
                       no loopback, IPv6, 169.254 or /32; one network on two cards is one row). Routes:
                       `POST /api/discover/plan` and `GET /api/discover/networks`, admin only. The page scans
                       the networks ONE AFTER THE OTHER, one `/api/discover` request each — the base sweep is
                       the phase with a scan's signature and is never parallelised.
lib/scan-ranges.js     How the list of ranges is cut into entries (comma, semicolon, space, new line; a space
                       around the hyphen of a range does not split it) and how a tick-box adds or removes an
                       entry from the text. Pure, shared by the page and the server so that the two never
                       disagree on what an entry is; it judges nothing — what an entry is worth is
                       `expandSubnet`'s call.
lib/scan-community-hints.js
                       The community PER NETWORK in the «Scopri» dialog. `communityHints(nodes, ranges)`: for
                       each network, how many documented devices have a community there, how many distinct
                       ones, and THE community only when it is one and one only (several different ones are
                       never picked from — they are not even returned). A device counts where the poller
                       reaches it (`snmpTargetHost`, the one definition) and only v1/v2c have a community.
                       `communityFor` (its own if written, else the common field) and `groupRangesByCommunity`
                       (the topology walk starts once per community, with the seeds of its networks). The
                       value never goes through the markup: the page puts it in a masked field on a click and
                       clears it when the dialog closes; a value left for a network no longer in the list
                       is not used.
server/bind-warning.js The startup warning when `HOST` is not loopback: `isLoopbackHost` asks `addrScope`
                       (127.0.0.0/8, ::1, ::ffff:127.x, `localhost`), never a string compare; silent with
                       `INFRANET_TRUST_PROXY=1`. It warns, it does not forbid (a container needs 0.0.0.0).
server/organization-store.js  data/organization.json — ONE organisation per installation,
                       never inside a project (a copy in each would be the same fact twice).
                       Atomic write + .bak; a corrupt file is read from the .bak, and only if that
                       is unreadable too does it restart from empty — never invented.
server/routes/organization.js  GET (open) returns the organisation with its coherence audit in
                       one call; PUT (admin) re-normalises the body and reports what was written
                       and what was refused. The reasoning is in §4 (data flow) and §8.
server/tags-store.js, server/routes/tags.js  data/tags.json (env INFRANET_TAGS_FILE, `/data/tags.json` in Docker) — ONE tag list per installation,
                       in a file of its own because the «Sites» panel replaces organization.json whole. GET (any signed-in user), PUT behind
                       `organization.edit` with If-Match / 409; normalised by lib/tags.js on read and write, atomic with .bak.
server/device-backup-store.js, server/device-backup-providers.js, server/device-backup-sync.js, server/device-backup-folder.js, server/device-backup-semaphore.js, server/device-backup-restore.js, server/device-backup-setup.js, server/routes/device-backup.js  The tools that report on device backups. The store keeps the LAST observation per tool and device in a file beside the projects (`data/device-backup-runs.json`, `…-backup-runs.json` next to the settings in Docker; not part of the installation backup, it rebuilds itself): reading a tool never touches a project. The registry is one contract (`id`, `tier` free|module, `methods`, `capabilities` observe|run|list|restore, each declared one with its function); the core registers the free ones and a module adds its own with `ctx.registerProvider('device-backup', …)` — the core knows none by name. The sync (server, every `INFRANET_BACKUP_SYNC_MIN` minutes on the notification clock, and on request) asks each configured tool for its devices, one at a time, with a timeout; an error is only a code, never the message. `deadlines-store.js` raises one notice per late backup and one per failure. `device-backup-folder.js` is the free **Folder** source (name, date and size of files, never content, no symlinks; `keysOf` reads each file once, a name matches alone or followed by a date, so a longer name is not another device; empty = failed; a future date is ignored), flagged `allDevices` (it receives every network device and every device with a backup, whatever the method, and forgets those it no longer sees); `device-backup-semaphore.js` is the free **Ansible (Semaphore)** source (`observe` + `run`; which template applies to a device is `templateFor(node, cfg, kind, osCode)` in `lib/device-backup.js` — the device's own `node.backup.templateId`/`restoreTemplateId`, then `cfg.byOs[osCode]`, then — only when the device has NO operating system — the default (`cfg.templateId`/`restoreTemplateId`, the “not given” row); an operating system given without a row has no template; `templates(cfg)` lists the project's Ansible templates, cached 60 s, and a template that is gone is refused with `template-gone`): bearer token in the header only, http/https, no redirect, 10 s, 1 MB, errors are codes; it reads task *statuses* of one template (never the output), attributes the newest task per limit — `params.limit` (a list, Semaphore 2.18.29 as measured) or the old `limit` text — to each device (a task without a limit is attributed to nobody), maps an unknown status to *running* (never *success*) and runs the template with the limit = the device's name in the tool and nothing else, sent as `params.limit` and, for old versions, `limit` (a restore dry run as `params.dry_run`); **the answer is checked** and the job is stopped (`…/tasks/:id/stop`) if the limit or the dry run was not applied (`POST /api/projects/:id/device-backup/run`, capability `devicebackup.run`, one per minute per device, `sync.watch` follows the job every 5 s for 5 minutes). A *running* or *unknown* observation keeps the last real outcome of the same source (`last`), so starting a backup does not erase yesterday's. `device-backup-restore.js` is the **restore** with its brakes, all enforced server-side (administrator only, routes `…/device-backup/restore/{versions,dry,start,jobs/:id}`): the version must be one the lister (the Folder source, capability `list`) returns; a dry run (`restore` with `dryRun`) that passed on the same device and file in the last 15 minutes, consumed by one restore; the confirmation is the device id chosen in the menu; a safety backup (`run`) that must succeed AND leave a new file in the folder, otherwise the restore does not start; then the restore, followed by `status`; jobs live in memory; a successful restore flagged as a test writes a *measured* test in the observations file (`tests`, `recordTest`, shown by `testState(node, now, measured)`, not a backup). Semaphore gets `restore` (`restoreTemplateId`, passes `backup_file` in `environment` and `dry_run`) and `status` (a task by id: state and time only). `device-backup-setup.js` registers them at start and tells the registry where each source's configuration lives (`settings-store` `deviceBackup.folder.path`, saved by `PUT /api/settings/device-backup/folder`, read-only test by `POST …/folder/test`; the Semaphore address, project, template and the **token** — a secret that never leaves the server — are `deviceBackup.semaphore`, saved by `PUT …/semaphore`, tried without saving by `POST …/semaphore/test`, and the saved token is never sent to a different address).
server/backup-format.js, server/backup.js, server/routes/backup.js  Backup and restore, administrator only (`/api/backup`: GET what is there now, POST `download` / `preview` / `restore`). The file: `INFRABK1` + header (JSON, in clear: format, app version, counts per part — never a name) + body = gzip of the archive, AES-256-GCM with a scrypt key when there is a password, the header bound as AAD; SHA-256 of the body when there is none. `backup.js` resolves the five parts (projects+tags, organization, settings, access, library) from the SAME paths and env variables the stores use, skips `.bak`/`.tmp`/`.pre-*` copies, never follows a symlink, and never includes `.session-secret`. «Without credentials» refuses the settings and access parts and blanks the project secrets with `_redactSnmpSecrets`. A restore checks EVERY entry name (no `..`, no absolute path, no unknown root) before writing, sets the current state aside (`before-restore-*`, last 5, in `INFRANET_BACKUP_DIR` or next to the settings file), overwrites and never deletes, refuses a newer app version, and restores the tag list only with all the projects. The raw body is read after `requireAdmin` (limit `INFRANET_BACKUP_MAX_MB`, 512).
server/routes/projects.js  Project CRUD, and the two halves of an honest save: a file-derived
                       ETag (never `updated_at`) refuses a superseded PUT with 409, and a DIRTY
                       EPOCH (src/app-core.js) keeps the unsaved signal lit for an edit made mid-save.
                       No If-Match = old behaviour, on purpose (imports/scripts/benches). See §4.
server/routes/device-types.js  GET /api/device-types -> data/device-types.json: native templates
                       (ports + frontPanel) from CC0 data via tools/import-device-types.js. "Apply
                       model" feeds the DEFAULT rack renderer — no new drawing. See tools/README.md.
server/catalogs.js, server/catalog-paths.js  Updating the OUI (IEEE) and PEN (IANA) lists from the app: from the network (all four registries or nothing) or from uploaded files (a single IEEE CSV replaces only its registry), refused when the new list shrinks by more than 10% (unless forced) or is below a plausible minimum, a `.prev` copy before every replacement, atomic write, hot reload of the readers, one operation at a time. Updated files go to the data folder (`INFRANET_CATALOGS_DIR`, default `data/catalogs/`, Docker `/data/catalogs`); readers take that file if it exists, else the factory one in `data/`, which is never written. The hardware catalogue (`device-types*.json`) follows the same rule.
server/settings-store.js  The «Settings» parameters (data/settings.json, 0600): mail, Telegram, webhook, the notification RULES and where the hardware catalogue is downloaded from (`catalog`: a repository + optional branch, or a local folder; https only, no credentials inside — a rejected value saves nothing). Secrets
                       (mail password, bot token, webhook URL) are write-only: the public shape carries "set yes/no" (and a webhook's host),
                       a save that omits a secret leaves it, '' removes it. Every save and test goes to data/settings-log.json (who,
                       when, which FIELDS — never a value). A value that is not valid keeps the previous one.
server/mailer.js       A minimal SMTP client (TLS / STARTTLS / none; AUTH PLAIN/LOGIN) and the message builder; errors are short CODES,
                       the password never reaches a message; without encryption the password goes only to this computer.
server/notifiers.js    Telegram (Bot API) and the generic webhook over https/http; no redirect followed; codes, never the token or the URL.
server/totp.js         RFC 6238 codes (HMAC-SHA1, 30 s, ±1 step, replay-proof by step), Base32, the otpauth address, recovery codes (stored as sha256).
server/mfa.js          The second sign-in factor: a signed 5-minute ticket after the password (bound to user + epoch, 5 tries), /api/auth/login/mfa and /api/auth/mfa/*; the secret never leaves the server.
server/automation/       The round that runs by itself on the server (the free "Presence" level): index.js is the runner (start/stop, one round at a time in the whole process, the schedule), round.js is the round itself (reads the project from disk, sweeps the DOCUMENTED IPs, compares, writes proposals), activity.js counts manual network work so a round never lands on top of it, audit.js writes a History line only for rounds that went wrong, notice.js turns the same rounds (and new proposals) into notices in the queue — once per failure streak, with numbers, the project name and a known reason code, never addresses or device names. Nothing is written into the project document.
server/routes/automation.js  Config, state and queue of the round, per project, outside the document (history/<id>/automation*.json); every route behind `requireCap`.
server/reachability-core.js  The reachability sweep (ping → ARP → TCP) as a function, so the round and POST /api/reachability share it.
lib/automation-schedule.js, lib/automation-state.js, lib/automation-view.js  Pure: the time window and next runs (server clock, DST), the model of config/state/queue with their limits, and what the sub-header indicator says.
lib/ip-renew.js, lib/drift-input.js, lib/project-ctx.js, lib/type-catalog.js  Pure pieces moved out of the page so the server can use them: the one "IP changed" rule (Verify, automatic renew, proposals), the two frames Verify compares, the project index, the device-type catalogue.
src/app-automation.js   What is seen: the indicator, the proposals box in the Overview, Apply (mandatory "before" snapshot, undo point, History line, no save of its own) and the Automations popover settings.
server/oidc-providers.js  The catalogue of sign-in providers (Microsoft, Google, AWS, generic OpenID, Authentik, Keycloak, Okta): what each one needs and its issuer.
server/oidc.js        Sign-in with the providers: discovery + JWKS (cached), Authorization Code with PKCE, id_token check (RS256/ES256 only), group→role mapping, account by (issuer, sub). State lives on the server, one use, 10 minutes; the answer to the callback is a self-refreshing page, not a 302 (a cross-site redirect would not carry the Strict session cookie).
server/secret-keep.js  Credentials never pass through a non-administrator: when a technician saves the whole project (the `project.save` permission), the SNMP secrets of every device and VM already in the document are put back, new ones stay empty.
lib/permissions-overrides.js  The administrator's choices over the permissions registry: only the differences are kept, the admin column never changes, unknown entries are dropped; `effective()` is what the server gate (auth.requireCap) reads.
server/notify-queue.js The notice QUEUE and its round (data/notify-state.json): plans delivery with lib/notify-rules.js, builds ONE message,
                       sends on every enabled channel, removes the notices when at least one took them; failures are logged per channel.
server/notify-scheduler.js  The once-a-minute tick (unref'd; started at listen).
server/routes/settings.js, notify.js  /api/settings/* (admin only) and POST /api/notify/verify (the browser says a Verify finished).
server/ai-config.js    AI assistant config: enabled/endpoint/model/key + scope/features
                       (data/ai-config.json git-ignored; key server-side only, env INFRANET_AI_KEY)
server/ai/             AI assistant: context.js (sanitized facts, scope-aware, secret-filtered —
                       see §8b), prompt.js (grounding it/en + §4c help catalog), provider.js
                       Cable facts come from lib/api-shape projectToLinks, the SAME reading the
                       REST API serves: a topology edge carries proof (only when not "declared"),
                       media/length/label. The "wan" scope (default OFF) adds the organization's
                       sites, lines and links by allowlist; the file is read only when it is on.
                       (OpenAI-compatible, node:https, zero-dep); routes/ai.js wires them.
server/module-registry.js  Generic paid-module seam: loadModules mounts modules/<name>/server if
                       present (modules/ gitignored, private repo, in-process); getNav feeds
                       GET /api/modules; onProjectDelete cleans a module's sidecars. Core-agnostic.
drivers/snmp.js        SNMP v1/v2c/v3 driver
engine/                sysObjectID + OUI classification engines (plugin loaders)
plugins/               Seed vendor catalogs (zero database)

lib/                   Shared browser + test modules (the heart of the app)
  i18n.js              t(key,vars), it/en dictionaries, glossary  (pure)
  provenance.js     The envelope: how a value is known. `declared` (a person wrote it, and
                    it never ages — a decision does not expire), `measured{at}` (read from a
                    device at a stated instant), `derived{from}`. A bare value is NOT promoted
                    to `declared` for convenience, and a measurement whose timestamp cannot be
                    read stays undated instead of being stamped with the current time. The age
                    scale is a REQUIRED argument, never a silent default: `proof.js` (6h/7d/30d)
                    and `temporal-confidence.js` (30d/60d) answer different questions and
                    legitimately keep different half-lives. Composes with source-ref.js
                    (epistemics vs identity), so there is no fourth `imported` origin.
  certainty.js      ONE ALPHABET for "how much do I trust this", over engines that stay
                    separate. Six signs — measured / declared / derived / contradicted /
                    undeclared / unread — and a pure map from each engine's REAL keys onto
                    them (proof.js, linkstate.js, temporal-confidence.js, the Overview's
                    `prov`, presence.js). ⛔ It does NOT merge the engines: provenance.js is
                    right that they keep legitimately different half-lives, and each one
                    still computes exactly what it computed. What is unified is the WORD.
                    ⚠️ And no colour is decided here — the grade is semantic, the ink comes
                    from the stylesheet's tokens (`.cty-<grade>`); a guard greps this file
                    for a hex literal. Keys that are NOT a certainty are declared as such
                    (`NOT_A_CERTAINTY`) rather than left unmapped, because silence would not
                    distinguish "different axis" from "forgotten": `lag` says what a link
                    IS, and Discovery's high/mid/low say how STRONG a guess is. The
                    reasoning is in §4 (one question, one alphabet).
  inter-site.js     The multi-site layer (the «Organization» view), ABOVE the per-site projects: an organisation (with its logo, shown on the dossier cover together with the company name and the name of the project's site) with
                    its sites (each a projectRef — a reference, never a copy), WAN uplinks and
                    inter-site links over TWO closed vocabularies, because one field held two
                    questions and an IPsec inside an MPLS had to drop one of them: `transport`
                    (internet/mpls/vpls/vpws/vxlan/evpn/directLink/other) says what it travels
                    ON, `tunnel` (none/ipsec/gre/wireguard/openvpn/l2tp/sdwan/other) says what
                    runs on TOP; each carries `other` + a free label as a DECLARED escape hatch,
                    never an open string. An out-of-vocabulary value on either axis becomes null
                    and does NOT drop the row (the old `kind` DISCRIMINATED the union, so refusing
                    was right there; these two are optional like `role` or `state`, and losing a
                    whole link over one crooked word would be a cure worse than the disease); a
                    document still written with `kind` migrates onto the axis it belonged to, and
                    only when NEITHER axis is already set, so a migrated file is never touched
                    twice. `reach` — which subnets a link makes reachable at each end — is
                    one concept for every nature (on an ipsec it IS the encryption domain), so no
                    vendor-specific word and no viewpoint-dependent local/remote; and so is
                    `underlayUplinkIds`, WHICH WAN LINES CARRY IT — the recovery question, not an
                    sdwan one, which is where it used to live.
                    vendor's word and no viewpoint-dependent local/remote. Both ends carry the
                    device that holds them (a ref into the site's project, OR a hand-typed name
                    — mutually exclusive), because on an MPLS the end is the CE; and so do
                    `provider`/`circuitId`, for the same reason — every kind is bought from
                    someone under a code, and that code is what you dictate when it is down;
                    and so does `name`, because "what is this link called" is one question too
                    — «GRE-LAB» is the name, «GRE» is the nature, and the map draws the second.
                    `publicIps` is
                    a LIST: a business line comes with a routed block, IPv6 rides the same line
                    and an HA pair exposes several. An unknown transport or tunnel drops to null
                    and is SAID, never corrected into a neighbouring value.
  inter-site-audit.js  Coherence of the declared multi-site model — no network, no discovery.
                    INCOHERENCES (something is wrong) and GAPS (nothing is broken, but you
                    cannot answer) in separate lists, plus `notChecked`: every check that
                    could not run leaves its name and its reason, the same discipline as
                    ipam-audit.js — an empty list must mean "I looked", never also "I didn't".
                    Which check is of which kind is said by `INTER_SITE_AUDIT_PROBLEMS` /
                    `INTER_SITE_AUDIT_GAPS`, which are code and not prose: a sentence here
                    that counted them would go stale the next time one is added, and this one
                    did — it said five and five while they had become nine and eight.
                    Among the incoherences: an address declared PUBLIC that is not one
                    (RFC1918, CGNAT, loopback…), classified by `addrScope` (cidr.js) off the
                    IANA registry. Documentation ranges are deliberately exempt — they are
                    what the field's own hint suggests writing.
  inter-site-layout.js  Where each site goes on the map, as coordinates: no SVG, no DOM, no
                    strings — which is what lets the browser and the PDF export (and the coming
                    draw.io one) draw the SAME map. Deterministic and physics-free (a graph that re-settles
                    on every open cannot be compared with yesterday's or printed twice alike);
                    the shape follows the DECLARED role, and zero hubs or two fall back to a
                    ring rather than picking one for you. Labels are deliberately NOT measured
                    (a pure module cannot know a font) — the renderer measures the drawn SVG
                    with getBBox() and hands back BOTH rulers: the real box sizes and the gap
                    the longest edge label needs. The ring radius clears three things, not one:
                    two neighbours on the ring, the HUB IN THE MIDDLE (a third box nobody was
                    comparing — with real box sizes the hub and its spokes overlapped by 122px
                    and the link vanished under them), and the label that has to fit between
                    them. Separation uses the axis test (ONE axis apart is enough), never the
                    sum of the two boxes' radii along the line — that shortcut leaves a
                    wide-flat and a tall-narrow box overlapping at 45°.
  inter-site-report.js  The WAN chapter of the dossier, as DATA: one row per WAN line and per
                    link, with what it takes to rebuild them after an incident. Codes only, no
                    words (the glue translates — same split as pdu-report.js). What is missing
                    stays `null` and is COUNTED in the totals: a line with no circuit id is the
                    finding, not a hole in the layout. A ref that does not resolve says which
                    of five things happened (linked / typed / missing / unreadable / none), and
                    "not found" is never said without having looked. Carries the organisation
                    it was built from, so the map comes from the SAME coordinates as the panel.
  inter-site-geo-map.js  What goes on the Geographic MAP (the Leaflet view): a circle per site with a point, a line per
                    link between two placed sites, what is left out and why (a site without a point, a link that
                    touches one, two sites on the same point), the framing. Two or more links between the same
                    sites fan out as sampled quadratic curves, on a CANONICAL side of the pair so the fan does not
                    depend on which end a link calls "A". No DOM, no Leaflet, degrees only.
  inter-site-geo.js  The same sites WHERE THEY ARE, as coordinates (Web Mercator, north up): no SVG, no DOM,
                    no strings. A site is a DOT at its true position and its name a label that steps aside:
                    beside the dot first, then at growing distances with a leader line, never over another
                    label, another dot or — when there is room — a link. Greedy and deterministic. The scale
                    bar is measured at the latitude of the centre and says a ROUND number of metres; the test
                    checks it against the great-circle distance between two cities, not against a number.
                    A site without a point is not placed "somewhere": it is listed in undrawable.sites, and
                    so are the links that touch it. The arcs are inter-site-layout.js's (INTER_SITE_LAYOUT_ARCS),
                    one piece of arithmetic. Known limit: the antimeridian is not wrapped. `view` is the
                    degrees-to-pixels transform, kept so a future coastline or tile layer uses THAT one.
  geocode.js        The pure half of "Find": the query cleaned, the answer believed only as far as it deserves
                    (coordinates through the same parseCoordinate as the model; out-of-globe, wrong shapes and
                    error objects fall). It proposes candidates and knows no site and writes nothing.
  dcim-geo.js       The pure half of "Read from the DCIM": a NetBox site's latitude and longitude judged
                    into four answers — a point, no position declared, a position that cannot be used
                    (half a pair, off the globe), and a site that is gone. Coordinates go through the
                    model's own parseCoordinate; only the site ids asked for are believed (NetBox ignores
                    filters it does not know — measured on vpn/ — so the belt re-checks row by row); the
                    order is the scope's, not the server's. It proposes and writes nothing.
  inter-site-svg.js  That map as printable SVG: white ground DECLARED as a rectangle, every
                    colour an attribute — the panel's SVG wears CSS classes and follows the
                    THEME, so through svg-to-pdfkit it would print as black shapes, or as a
                    dark theme's light text on white paper. Vector, never a raster. Words
                    arrive already written and the text is measured OUTSIDE (the PDF measures
                    with its own engine, which is inter-site-layout.js's ④ ruler). No glyph
                    outside CP1252: the hub is marked with a WORD, because a standard PDF font
                    draws a glyph it lacks wrong instead of substituting it.
  xml-escape.js     The one XML escaper (5 chars, XML entities). Separate from escapeHTML —
                    different context — but ONE, shared by drawio-export.js and
                    inter-site-svg.js: the second XML format we emit would otherwise have been
                    an identical copy of the first. Pinned by test/html-escaping.test.js.
  floor-fit.js      «See everything» on the floor plan: the view that frames a set of boxes, and when an
                    opening may apply it (only a factory view with something cut off). Pure; the page measures
                    the boxes (app-search-zoom-rack.js) and opening never marks the project dirty.
  notify-rules.js   WHEN notices go out (pure): frequency, daily maximum, quiet hours (across midnight), the queue cap, the digest, and
                    `verifyEvent` (new / more / cleared differences from two `lastVerify`; a blind or unchanged one says nothing).
  notify-format.js  The BODY of a request per channel: Telegram text (4096 cap), generic JSON, Slack, Discord, Teams (pure).
  power-inlets.js   The Power card of a device that has no outlets of its own: its DECLARED inlets (`node.powerInlets`:
                    name, connector from NetBox's own vocabulary, watts) and WHO powers it. The connection is written on the
                    OUTLET (`pduOutletConnection`, `connectionOvr`) and read from the other side here — never stored twice.
                    The one judgement (all connections on the same PDU) is derived; no thresholds, no UPS chain yet.
                    `powerCables()` decides which inlet each outlet connection reaches (the name written on the outlet
                    wins, then the free inlets in order) so the rack REAR can draw it. Inlets keep a stable `id` (`pi_…`),
                    outlets get `po_…` — assigned at the first write, never on load.
  power-cable.js    The power cable as an OBJECT (`state.powerCables`, class `document` in project-schema): one record per cable
                    with stable ends (`a`: outlet id, `b`: inlet id, both with a label to fall back on), `type`, `lengthM`,
                    `color` (closed vocabulary), `note` — declared by the person, never inferred. The CONNECTION is not stored
                    here: `cableList()` reads it from the outlet (live rows of `powerCables()`) and joins the records; a record
                    whose outlet says something else is `moved` / `unplugged` / `gone`, and `restorePatch()` returns the
                    `connectionOvr` to write back ON THE OUTLET (one undo step). A cable nobody recorded still has a card
                    (id `pc:<holder>:<outlet>`); writing a field adopts it. Pure.
  power-cable-report.js  One row per cable for every sheet — the PDF chapter, the CSV, the REST API and the labels read the
                    SAME `buildPowerCableReport()` (totals add only declared lengths); `labelLines()` composes the two label
                    lines («PDU-A · outlet 3» / «→ SRV-01 · inlet 1») from words the caller passes. Pure.
  power-connector.js  The drawing and the place of a power inlet seen from the back: one SVG per connector type, drawn in
                    MILLIMETRES (a C14 is 28 × 20 mm…) so that at the rack's own scale (1U = 44.45 mm) it comes out at its
                    real size, and the position as a fraction of the device's back (clamped; from the right by default).
                    Pure; our own drawings, not a third-party set.
  rear-connector.js  The drawings of everything else on a device's back: console ports (RJ-45, DE-9, mini-DIN, USB A / B /
                    mini-B / micro-B / C), network ports (RJ-45, SFP, QSFP, QSFP-DD, OSFP) and fans (40 / 60 / 80 mm), in
                    MILLIMETRES like the power inlets and with the same CSS classes (`pc-*`). Type names are NetBox's;
                    an unknown type is the dashed neutral shape. Pure; our own drawings.
  rear-items.js     The console / USB / fan items a person DECLARES on the back (`node.rearItems`: `{kind, type, label,
                    x?, y?}`, closed vocabularies, nothing assumed). The starting layout is computed in millimetres — left to
                    right, each at its real width, skipping the power inlets and the items already moved by hand — and
                    `clampItemPos` keeps the WHOLE drawing inside the back. `rearItemsIndexed` keeps each item's place in
                    the written list, so a skipped entry never shifts the one being dragged or deleted.
  rear-library.js   What the library's «Modules» tab offers and how a dropped tile is recognised: four groups (power inlets, console,
                    USB, fans), each type straight from the closed vocabularies (no «other» tile), the token `rear:<kind>:<type>`
                    (`parseRearToken` accepts it only if the kind and the type really exist) and the tile's drawing size. Pure.
  rear-modules.js   The drawings of the MODULES that plug into a device's back: a PSU module (an inlet with the module frame around
                    it — it carries its own inlet, the same drawing as `power-connector.js`, so the cable still attaches to the
                    inlet), fan trays, line cards / supervisor, blank plates — ONLY what is mounted and seen from outside the device
                    (PCIe cards, disks, RAM are inside: not here). In millimetres (CRPS PSU 73.5 × 39; line card / supervisor
                    379 × 40.6, Cisco Catalyst 9400); a cage or port inside a card is a drawing only. Pure.
                    Wired as data in two places: a fan tray is a `fan` item and everything else a `module` item of `node.rearItems`;
                    a PSU module is NOT an item but an inlet with `powerInlets[i].module` (declared, only `true` counts), drawn with
                    the frame and with a `.rear-anchor` where the inlet sits inside it, which is where the cable attaches.
  chassis.js        A MODULAR device declared slot by slot (`node.chassis = {axis: 'h'|'v', slots: [{kind: card|supervisor|blank, label,
                    ports 0..96, media}]}`, closed vocabularies, no card catalogue, no vendor named). The ports are numbered one
                    after the other across the slots and `node.ports` is their SUM (written by whoever edits the slots), so every other
                    place sees an ordinary device. `affectedRange` says WHICH ports shift or vanish when a card's port count changes or a slot
                    goes, `portsInUse` which of them have a cable or data: the editor refuses instead of moving a cable to another port.
                    `portLayout` decides how ports sit INSIDE a card: odd over even in one grid (stacked), odd|even pairs in balanced banks
                    (side by side). `chassisSectionVisible`: network devices from 2U up, or always when slots already exist. Pure.
  port-transceiver.js  What is INSIDE a slot (an SFP / QSFP cage or a combo port): `ports[pid].transceiver`, DECLARED by hand, a closed
                    vocabulary — `empty` · `fiber` · `copper` · `dac`, the last three being exactly the cable's `link.medium`, so comparing
                    them is an equality. `transceiverVsCable` gives the verdict for one end of a cable (`module-empty`, `module-medium`, or
                    nothing when either side is undeclared: never guessed); `isCagePort` says whether a port has a slot at all (a modular
                    switch's card by its family, a fixed device by its SFP/uplink and combo ports). The cable never writes the field: it
                    suggests it and checks it (`cable-validate.js` rule 10d). No module catalogue — model and serial are another job. Pure.
  project-schema.js  What every field of state/node/spec/port/link IS — document / measure /
                    derived / private / secret — and therefore what happens to it in a portable
                    export. A field a person can type in the UI stays a `document`: erring
                    towards document adds one field to an export the user made themselves,
                    erring towards measure DELETES somebody's work.
  cidr.js           IPv4+IPv6 prefix arithmetic; `addrFamily`/`addrKey` = the identity of
                    a single ADDRESS (both families canonical), `addrScope` = WHERE it can
                    live — `global`, or which special-purpose range says it cannot (RFC 6890,
                    a registry rather than a vendor list). For IPv6 it TRANSLATES `ipv6Class`
                    (ipv6.js) instead of re-deciding what `fe80::/10` is; the vocabulary
                    `ADDR_SCOPES` is derived from the tables, because the panel asks `t()`
                    for each scope by name. `segmentKey` = the segment
                    an address belongs to — the DECLARED prefix containing it (most
                    specific first), and only where nothing is declared the /24 (v4) /
                    /64 (v6) convention, stated here instead of assumed per file. One
                    definition each, used by l3-gateway/ipam-audit and by drift-snapshot,
                    project-networks, correlate, topology-plan, dhcp-lease: the same rule
                    written in two layers diverges, and it is always the incomplete one
                    that wins. A segment key is only comparable against one built from
                    the SAME prefix list — producer and consumer must be handed it  (pure)
  netnames.js linkstate.js correlate.js cabling.js
  tags.js           The tag list and the node filter: colours, limits, normalisation, which tags a node carries, counts per tag and
                    `nodeMatches` (tag or type). A node holds tag IDS in `tags`; only a person writes them  (pure)
  device-backup.js  (Observations: `normalizeObservation`, `hostKey` — the name in the tool, only `A-Za-z0-9._-` because it goes into `--limit` — and `backupState(node, now, obs)` merging declared and measured, with `source`, `measured`, `failedAt`, `running`.) The state of a device's configuration backup from what is declared on `node.backup` (`ref`, `method`, `at`, `everyDays` 1–365 default 30, `testedAt`): `backupState` (none · never · fresh · late, days late), `testState`, `backupSheet` (network types + any device with a backup, most exposed first) (pure; server/deadlines-store.js uses it for the late-backup notice)
  support.js        Who to call: `state.suppliers` (id, name, phone, hours; at most 100) and the node fields `supplierId` / `contractRef`; `supportApplies(type)` (no passive objects), `normalizeSuppliers`, `dialHref`, `supportSheet(state, uplinks, now)` — suppliers with their devices, expiry from the existing `warrantyUntil` (soon = 60 days), lines, devices with nobody to call (pure)
  cable-history.js  The two ends of a connection through passives (`cablePath`, `cableEndsKey`) and the journal grouped by them:
                    routing changes the segments, not the ends. Imported by src/ only, not a page <script>  (pure)
  app-version.js    The version under the logo and where its click goes: `versionLabel` ("v2.18.1" or '' —
                    never "vundefined") and the changelog URL. The server says the version
                    (`/api/auth/me`, from package.json): not a fifth place to touch at a release  (pure)
  viewer-lock.js    What a VIEWER account may do, as one rule: `PANEL_READONLY_ACTS` (the few panel buttons that only
                    navigate), `VIEWER_OFF_ACTS` (every command of the page shell that writes), `viewerBlocksEvent`
                    (what the event delegation asks before a handler runs) and `fieldLockKind` (text → read-only, so it
                    can still be copied; the rest → disabled). Inside the panel it lists what is ALLOWED, outside it
                    what WRITES  (pure)
  floor-tip.js      The card on a floor-plan device: `farEnds` (where a cable really ends, beyond wall sockets and
                    patch panels) and `floorTipModel` (the rows, and the state line only when something measured it)  (pure)
  time-machine.js   The Time Machine bar, without the page: `tmParseAt` (the server's stamps are UTC with no zone — the ONE
                    reader), the scales (a year … 15 minutes), the axis ticks, how close points merge into a number, the step
                    curves of nodes and cables, the category of a journal entry, `tmDiffKeys` (added / removed / kept by id),
                    `tmStateCounts` (the node and cable counts of a snapshot), `tmChangeMarks` (what changed since, field by field: removed /
                    modified / **learned**, by the fields a PERSON writes — the `document` class of `lib/project-schema.js` — never
                    measures; plus the project settings that are not on a node), `tmMarkClass`, and how a change is TOLD:
                    `tmFieldLabelKey`, `tmValueText`  (pure)
  snapshot-retention.js  Which snapshots are kept: 48 h all · a week hourly · 90 days daily · a year weekly · then monthly,
                    named ones exempt, cap 600 (`snapThin`, `snapWorstCase`). A decision about time, not about the disk: any
                    history store — the file one today, SQLite tomorrow — calls it and deletes what it drops  (pure)
  node-ids.js       A device id number is never given twice: `nextNodeIdFor` (above every id in use AND the project's
                    counter `state.idSeq`, which never goes down), `mergeNodeIdSeq`, `nodeIdMax`, `nodeIdTopText` (the
                    highest id per prefix as one scalar, kept in the snapshot index)  (pure)
  topo-lines.js frontpanel.js stack.js ha-pair.js
  fiber-slot.js     The fiber drawer, planned one slot at a time: the openings of each connector
                    (LC duplex/quad, SC, SC duplex, ST, FC, MTP/MPO), `fiberNodeLayout` — a uniform
                    drawer or a COMPOSED one (`spec.fdSlots`: one key per slot, `blank` = blank
                    plate) through the SAME layout — the rows (24 slots per U, ONE rule for both),
                    the counts, the words, which port numbers move when a module changes, and
                    `fiberFront`: where each slot, cell and opening goes inside a box, for the PDF and
                    the draw.io export, which paint it.
                    Lays out only; which connector is mounted is always a declared field  (pure)
  cable-category.js The fifteen categories of the cable panel (Cat3…Cat8, OS1/OS2, OM1…OM5) and what a value
                    written by an import (`cat6a`, `fiber-sm`) is: which category, copper or fibre, which
                    family. The validator, the category list and the NetBox import all ask it  (pure)
  device-model-kind.js  The TYPE of a catalogue model, and which models "Apply model" offers a device.
                    The CC0 library gives a model, never a type: `roleOf` (tools/import-device-types.js)
                    reads structure (outlets, serial ports, radios, port density) and `networkKind`
                    adds, for a network device, only what the NAME says without doubt (switch, router,
                    firewall, other = server/storage/controller). A rule table applied by the generator
                    at EVERY catalogue update (`role` in each model), never a fixed list of models: what
                    the rules cannot tell stays `network` and is offered to every network type, and one
                    model can be corrected by hand (`role` in data/device-types-overrides.json)  (pure)
  topology-plan.js  buildTopologyPlan / inferUnmanagedNodes / classifyIntermediary:
                    assemble tiered links from a Sync poll + infer a hidden multi-port
                    intermediary behind a 2–4-MAC access port and suggest its role
                    (subnet → gateway · virtual OUI → hypervisor · randomised MAC → AP ·
                    else switch) — the Sync flags the port as a shared L2 segment with
                    that suggestion; the user materialises it from the Shared L2 panel  (pure)
  power-mib.js wifi-spec.js cable-labels.js drift-report.js
  port-live.js      the LIVE reading of ONE port, asked when the port is clicked: which IF-MIB and
                    EtherLike-MIB columns to read (a table of standard OIDs, none from a vendor) and
                    how two readings a few seconds apart become what the panel shows. The rate comes
                    from the device's own `sysUpTime`, never the browser's clock; the utilisation is
                    only given on a port that is up; «rose» means an error counter went UP between
                    the two readings (no threshold, and ordinary collisions never count); a column the
                    device does not publish is `null` = «not read», never zero; counters reset in the
                    middle (`ifCounterDiscontinuityTime`) or a 64-bit one that drops give no rate;
                    Counter64 arrives as a Buffer of variable length. NOT stored in the project: the
                    counters change every second, so a saved figure would look current without being
                    (`pollPort` in drivers/snmp.js, `POST /api/poll-port`, admin only, like every SNMP
                    route; src/app-port-live.js draws the fold in the port's properties)  (pure)
  health-store.js   the health of the devices — interfaces and environmental sensors — as FLAT SCALAR
                    ROWS (one interface = one row; `HEALTH_IF_COLUMNS` is the only list of columns and
                    will be the SQL table's), the merge of a new reading into the saved one, and what
                    two readings become: «N errors between reading A and reading B», never a rate and
                    never a threshold; a restart (`sysUpTime` down), the device's own discontinuity
                    mark or a counter that went down give NO difference. A column the device does not
                    publish is `null` = «not read», never zero. Sensors: ENTITY-SENSOR-MIB scaled by
                    the sensor's own scale and precision (±1000000000 is RFC 3433's underflow or
                    overflow = «unavailable», not a number); a vendor MIB only as DATA
                    (`HEALTH_SENSOR_FAMILIES`, read by one generic reader and gated by the same
                    `_baseApplies` as the main walk — no vendor name in the driver, and a test reads
                    the driver to enforce it); the severity is the device's own, and a threshold of
                    the user's only where the device is silent (`user_default`). The user's thresholds
                    — project defaults plus per-device exceptions, inherited field by field — are
                    sanitised and applied here (`healthSanitizeThresholds`, `healthThresholdsFor`,
                    `healthThresholdsApply`: the one definition behind both the preview and the write;
                    `healthScaleModel`: the scale the panel draws)  (pure)
  neighbor-store.js the LLDP/CDP neighbours each device reports, kept with when they were last heard
                    and for how many healthy reads in a row they were missing: «silent» after three; a
                    failed read never counts, a neighbour heard on another port has only moved, and a
                    device that reports none any more is ONE fact, not one row each  (pure)
  field-provenance.js  where a value came from: the `copiedFromRead` mark, `fieldSource`
                    (what a panel asks to draw "Measured" or "Declared") and the registry
                    of every field that a reading and a person can both write, each with
                    the mechanism that keeps the two apart  (pure)
  neighbor-type.js  what an LLDP/CDP neighbour IS, from what it announces: the capabilities
                    (LLDP BITS / CDP mask) and the platform string decide ap · voip · router ·
                    switch · server · pc …, and `via` says whether the choice was read
                    (`platform`, `caps`) or guessed (`default` = the historic switch). Also
                    the usable-IP rule for an announced address and the summary subtraction
                    of neighbours the Sync has just created  (pure)
  id-safety.js      an id is a name, not a piece of HTML: `isSafeId`, `findUnsafeIds`, and
                    `repairUnsafeIds` — rename the bad ids AND rewrite every reference to
                    them (values and keys equal to the old id; node ids are left to
                    `_normalizeProjectNodeIds`). The client repairs on load, the project
                    routes on save  (pure)
  host-name.js      `isJunkHostName`: a hostname that is a machine blob (UUID, MAC, serial)
                    versus a name a person chose (`dc-01`); the cut is the length of the hex
                    run, not its alphabet  (pure)
  vm-nics.js        a VM's network cards, read tolerantly (`vm.nics[]`, or the old flat fields
                    as one implicit card), and "is this machine already a VM?":
                    `buildVmIdentityIndex` / `findVmForRow` — ONE function that takes the whole
                    row (`probeOfRow`: MAC; hostname, NetBIOS name, name; ip, ip6, last seen IP,
                    `integration.host`) and answers with the MAC of any vNIC, then the name, then
                    the IP of any vNIC (`addrKey`, never the raw string; a `/24` is not part of
                    the address). Name and IP count only when the MAC does not contradict them (a
                    different MAC on the same IP is another machine, for the IPAM audit to flag),
                    and a name is also contradicted by an address that is not the VM's: a
                    physical "dc01" next to the VM "dc01" is not discarded. A name that nothing
                    confirms and nothing contradicts is `weak`, and Discover says so in the
                    tooltip. A next-hop MAC is not an identity — a gateway VM (the address a
                    prefix declares as its gateway) counts like a physical gateway. Discover, the
                    topology crawl, the Verify adoption, the LLDP/CDP neighbour and the drop onto
                    a host all ask it, so they cannot disagree  (pure)
  vm-presence.js    "does the network see this VM?" — what the Verify run writes in `vm.proof`,
                    next to the state a person declared and never over it. The same proof
                    vocabulary as the nodes (`proof.js`: proven / unverified / absent), from the
                    signals the run already collects: the sweep on the vNIC IPv4s, the sweep's
                    live ARP, and the MAC tables / router ARP-ND as memories. Answering is proof,
                    silence is not (a guest firewall, a suspended or booting VM all stay silent);
                    the only absence that counts is every address proved absent on the local
                    wire, and then a table memory does not bring the VM back (the measurement
                    beats the memory). `applyPresence` is the only writer: with "Follow VM state"
                    on it also sets `vm.state`, but only where it is empty or the Verify run wrote
                    it (`vm.stateAuto`) — a hand-set state is never touched, and `beforeStateWrite`
                    fires once, before anything is written, for the undo snapshot. `methodOfVia`
                    is the one "how was it seen" mapping, shared with the nodes  (pure)
  undo-history.js   the model of undo/redo — `record` / `undo` / `redo` / `canUndo` / `canRedo`
                    over a list of snapshots and an index — plus `shortcutAction` and
                    `isTextEditingTarget` (see "Undo: the snapshot is taken before the change")  (pure)
  concurrency-gate.js  `createGate({max, queue, waitMs})`: N in flight, M waiting, the rest
                    refused at once — what keeps a burst of password checks from adding up
                    CPU in a single process  (Node)
  verify-trend.js   trendVerifiche → reads the per-Verify timeline rows and answers
                    whether this environment is getting better KNOWN or standing
                    still (design principle 3). Three separate ratios, because the
                    buckets live in three worlds — consistent/stateDrift are per
                    PORT, macOrphan/unverified/ipChanged/identityDrift per DEVICE,
                    ghost/shut per CABLE — so a single «% confirmed» would divide
                    ports by devices. `unverified` sits INSIDE the presence
                    denominator, so narrowing the scan cannot raise the score; the
                    blindness share comes out beside it and blocks the verdict when
                    it grows. Only rows from the same instrument compare, a jump in
                    network size BREAKS the series, and a blind check leaves the
                    trend for the coverage curve. Reasons come out as CODES, never
                    prose — a sentence from a pure engine lands verbatim in the
                    other language. The queue reuses driftActionable, one definition  (pure)
  snmp-silence.js   snmpSilence → «silent to THIS key» is not «no SNMP». With
                    SNMPv2c a wrong community raises no error: the agent drops the
                    request and the probe times out, indistinguishable from a device
                    with no agent. States the FACT, and only where something
                    AUTHORITATIVE licensed the expectation — a neighbour that
                    declared it over LLDP/CDP, or the project documenting it with an
                    SNMP driver AND the host being alive. Outside those two, nothing:
                    a badge on every quiet host is noise. No vendor list anywhere  (pure)
  snmp-v3.js        The ONE list of what the driver speaks over SNMPv3 — levels, auth and
                    privacy protocols (project value, net-snmp constant, label), the
                    defaults the form already shows selected, and v3Params(cfg). The driver
                    builds its session from it and both panels (device, VM) render their
                    selects from it. An unknown name is an ERROR naming the field, never a
                    stand-in: the old `map[name] ?? SHA` showed up only as a timeout. Only
                    what the security level uses is checked. AES-256 has two key
                    derivations (`AES256` = Blumenthal, `AES256R` = Reeder): with a short
                    auth hash they differ, with SHA-2 they coincide  (pure)
  auto-monitor.js   The monitoring's rules, no DOM: the config of «Automatic monitoring» (one scheduler,
                    two depths — Light = SNMP data only, Full = a silent Verify — with the legacy
                    auto-poll / auto-verify fields migrated on read, never written), the SCHEDULER
                    itself (`createMonitorScheduler`, clock and timers INJECTED so it is tested with a
                    fake clock), and the client-side DEADLINES of a round: `snmpReadBudgetMs` (one SNMP
                    read) and `reachabilityBudgetMs` (the Verify's sweep). The server reads the sweep's
                    batch size and address cap from here too (`REACHABILITY_BATCH`,
                    `REACHABILITY_MAX_IPS`), because the budget depends on them — see §9, a round never
                    waits without a deadline  (pure)
  direct-connection.js  directConnectionPairs → which switches are linked DIRECTLY, from their
                    MAC tables (Direct Connection Theorem, Lowekamp et al. 2001: two ports are
                    linked when the MAC sets behind them are complementary, the two switches'
                    own MACs aside). Layer 5 of `_autoDiscoverLinks`, moved out of the glue
                    unchanged and pinned first. It reads the session FDB cache of every switch
                    ever polled, not only this round's, and the order of its pairs follows that
                    cache's keys — which matters at equal confidence  (pure)
  endpoint-attach.js  endpointAttachDecision → what to do with a leaf endpoint (PC, printer, UPS…)
                    once its MAC has been looked up in the FDBs: keep a MANUAL cable (the
                    resolver is not even asked), propose a `MAC` cable on the right port, or
                    reject with the reason — and flag the cable for pruning when the reason is
                    «uplink port» or «transit port» and the existing auto-cable was born from a
                    MAC (MAC, ARP-MAC, MAC+ARP; never LLDP or MAC-WALLPORT). Layer 4 of
                    `_autoDiscoverLinks`, decision only: the effects (counting the reasons,
                    proposing, reassigning `state.links`) stay in the glue. The resolver is
                    passed as a function on purpose — see §9, pruning order. A `FDB-SEGMENT` cable (born from the person's «shared L2
                    segment» choice) counts as the person's own: the FDB does not overrule it  (pure)
                    (also) `quietEndpointIps` — the addresses worth pinging WHILE the switches are read: leaf endpoints with a MAC and an
                    address and no link on any of their ports (a radio link counts; a declared radio takes them out)
                    (also) `walkRun` / `outletVerdict` / `outletFinding`: which outlet a port serves (its description,
                    `presa | testo` or `p=panel; w=outlet | text` of lib/port-descriptions.js, checked against the drawing: disagreement = `conflict`, nothing
                    moves) and whether an endpoint is somewhere else than drawn (Verify bucket `outletMoved`, applied by
                    `_applyOutletMove`; History actions `outlet-move` / `outlet-seen` / `outlet-back`, the last two saved at once
                    because they are readings). A `PORT-DESC` cable is a piece drawn from a description only — the walk ignores it: the patch
                    cord switch port ↔ panel port (the end of the drawn wall run, else the one `p=` names), the wall run when `p=`
                    names a port that has none, or port → outlet when there is no panel (`_addDescribedRun`, only when an
                    endpoint is seen on the port; `_dropStaleDescribedRuns` removes it when no description names it any more).
                    A keyed line the hand-drawn cabling contradicts (`_chainClash`), or that names something the project does not
                    have, is a row of kind `chain` in the same bucket (`_chainRows`: needs no device), and nothing is drawn
                    An endpoint announced over LLDP/CDP goes to the outlet like a MAC-learned one, and is not held back by
                    other devices learned on the port; a run already ending on the neighbour suppresses the direct cable
                    (`_joinedByPassiveRun`, switch-to-switch included)
                    (also) `outletBehind` — the one wall outlet behind a switch port, through patch panels only. Such a port is
                    NOT transit (a trunk cable along the run, an active device on it, a media converter, no outlet or two
                    outlets still are), and a MAC-born cable learned there goes to the outlet (`MAC-WALLPORT`), not to the
                    switch port. An outlet takes one device: an inferred cable gives way only when the tables show its
                    device on another port; a hand-drawn cable never does, and neither is drawn when the port learns two
                    documented devices, except the phone that carries the other (reason `outlet-occupied`)
  endpoint-cable.js  A device with ONE port (camera, TV, printer, PC, AP…) has ONE cable. The Sync deduces an endpoint's cable from
                    the switches' MAC tables, and the pair-based dedup left two on the same port after a MOVE (the old, now false, cable
                    stayed) or with two readings of the same device («behind the unmanaged switch» — `FDB-SEGMENT` — and «its MAC is seen
                    upstream» — `MAC`). `candidateOnEndpoint` says whether a new deduced cable may be born next to what the port already
                    has; `settleEndpointCables` leaves one: a manual or neighbour-declaring (LLDP/CDP) cable is never discussed (the
                    MAC-deduced ones yield), among deduced ones the most specific wins (`FDB-SEGMENT`), then the one the running Sync just
                    re-read, then the most confident, then the latest. Pass-through devices (a phone with a PC behind) have two cables by
                    construction and are not «one-port». Glue in `app-autolink.js` (`settleEndpointCablesNow`), also run when a project is
                    opened, with a toast saying how many were removed  (pure)
  correlate.js     (also) **A neighbour heard THROUGH a segment is not a cable.** LLDP is link-local, but an unmanaged switch forwards its
                    frames, so the switch upstream «hears» a PC two hops away on its uplink port and `buildNeighborCandidates` drew it as a
                    cable at full LLDP trust. `buildSegmentEvidence(srcNodeId, fdbTable, nodes, portIndex)` reads, per port, how many
                    PHYSICAL MACs it learns (virtual ones don't count) and which documented network devices; `neighborBehindSegment`
                    says `'shared-segment'` (more than 4 MACs — the threshold `buildFdbCandidates` already uses) or `'bridge-behind'` (the
                    MAC of a documented network device other than the neighbour is learned there — a cable has two ends) for a neighbour
                    that is NOT itself a forwarding device; a switch/router/AP announced on a crowded port is a real uplink and is left
                    alone. The neighbour comes out as an `unresolvedNeighbors` entry with reason `behind-segment`, `localPortId`,
                    `remoteNodeId` and `segment` — never as a candidate, and never as an adjacency. The same `bridge-behind` test guards
                    the FDB paths (`buildFdbCandidates`, the client mirror and `_resolveEndpointSwitchPort`). In `app-autolink.js` the
                    verdict also REMOVES what an earlier run wrote: the deduced cable on that port to that device, plus its other deduced
                    cable to a port now DOWN (its position before it moved); a cable without `autoLinked` and `FDB-SEGMENT` are the
                    person's and are never touched. Pure; the client reads the lib through bare globals (the bridge ratchet does not grow)
  correlate.js     (also) **The remote port has a second chance, and a port MAC can be a device.** An LLDP port id of subtype «local» is
                    whatever the agent chose — a Junos sends its ifIndex («509») — and the interface name is then in the port
                    description: the driver carries `remotePortDesc` and `buildNeighborCandidates` tries it when the id resolves to no
                    port, through `findPortByIfName(…, { strongOnly: true })` (no «number only» fallback: a number in free text is not
                    a port number). And when the announced **port** MAC is the MAC of a documented node the neighbour is that node,
                    not `device-unknown` (a home router announcing a second chassis for its guest network). `supersededNeighborLinks`
                    (a neighbour-declared cable contradicted by a fresher one on the same port) is described with the HA second cable.
  declarations.js   The «device label»: the place written in the field every device already has (`sysLocation`), `s=Server Room; r=Main Rack; u=26 | free text`.
                    The three names are FIXED (`FIXED_LOCATION_KEYS`: s = room, r = rack, u = unit) — nobody chooses them, so nothing in the project says what a key means. Pure:
                    `parseDeclaration` (any order, any case, spaces around `=` irrelevant, free text after the `|`, unknown keys reported, never dropped), `formatDeclaration` (ASCII,
                    255 characters, the free text is cut first, then whole tags from the last), `sanitizeDeclarations` (what the project declares: `families` — the lines for other
                    vendors —, `noLabel` — devices that carry no label —, `ignored` — a disagreement the person chose not to follow, keyed by the place the device said).
  declaration-proposals.js  What a device says → where the project would put it (rack by KEY, unit free, outside, busy…): one decision per row, never in bulk.
  declaration-writeback.js  From the project to the text to write, and the comparison with what the device says. `writebackPlan` gives per device the head (`s=…; r=…; u=…`), the free
                    text (`locationNote` if a person wrote one, else what the device already says) and how much room is left (`freeMax`); status `ok` · `differs` · `room` / `note` (rack and
                    unit right, room or free text to complete) · `missing` · `empty` · `unread`. `roomOfRack`: the room is the Room rectangle on the floor plan that contains the rack,
                    the smallest if two, nothing if none or ambiguous. The adapter catalogue (ios, eos, junos, aoscx, routeros) holds the line, the enter/leave commands and how
                    much it was tested (`tested: {hand: true, ansible: false}`); `cliSession` gives one device's complete lines, `ansiblePlaybook` a draft for all. A vendor-neutral
                    rule: an unknown family is never invented — a person writes the line, or the assistant proposes it and the person saves it, marked not tested.
  declaration-alignment.js  One row per device: aligned · conflict · deviceOnly · projectOnly · blocked · ignored (+ `labelOnly` when only the room or the free text is to be completed).
  vendor-line.js    What may leave for «ask the assistant» (brand, model, platform, system description, stripped of name, addresses, MAC, serial, location, contact) and the shape of a draft.
  port-descriptions.js  portDescriptionCensus → how many ports carry a description in the
                    «jack | text» format, where the text comes from (typed by a person: `desc`,
                    always wins; or read from the device: `alias`, i.e. ifAlias), and — when the
                    caller passes the jacks the PROJECT documents — whether the jack named in the
                    text EXISTS: `known` / `unknown` / `ambiguous`. The keyed form `p=…; w=…` (`matchJacks`: `p=` finds only panel
                    ports, `w=` only wall outlets) is read as well; an optional `s=` names the room of the outlet, compared with the
                    Room it is drawn in (`roomAtPoint`, lib/declaration-writeback.js) and used to tell two outlets of one name apart. By KEY (`jackKey`: lower
                    case, every run of spaces, dots, underscores and dashes becomes ONE dash;
                    separators are kept, so «PP11-4» is not «PP1-14»). A project with no jacks
                    documented gives NO verdict (`jackEvaluable: false`), not «unknown» for all.
                    An alias EQUAL to the interface name is the name itself, not a description
                    (VyOS fills ifAlias that way) — the same rule `portTip` uses, and the two must
                    stay equal. It does NOT say a port «declares the right jack»: that needs the
                    chain port → patch cord → panel → wall run → jack. Measured live on seven
                    devices: `|` survives all of them; the length does not (Cisco and Arista cut
                    ifAlias at 64, Aruba CX refuses the command, EXOS, VyOS and MikroTik return it
                    whole), and Aruba CX returns real UTF-8. Feeds the «Port descriptions» report
                    (src/app-port-desc.js: table + CSV, opened from the button at the foot of the
                    «Cables» row of the Dashboard, resizable columns, a row opens to show the whole
                    text). A report and NOT a Dashboard tile on purpose: the Dashboard has a fixed
                    layout of six tiles per column pinned by the E2E suite, and the convention is
                    optional — «0 of 330» is not a gap. The separator is a project DECLARATION
                    (`state.portDescSeparator`, absent = `|`). `adoptedDescription` decides what the AUTOMATIC adoption writes into the port `desc` on every SNMP read
                    (`_applySnmpBasePortFields` in src/app-snmp.js): an empty `desc` takes the read text; a `desc`
                    equal to the PREVIOUS alias is a copy of the device and follows it; anything else is a
                    person's and is never touched; an alias equal to the interface name is not a description;
                    an absent alias never erases. A `desc` equal to the alias reports its origin as measured  (pure)
  ansible-netos.js  vendorToNetworkOs → ansible_network_os from the documented
                    vendor + measured sysDescr (conservative; null on unknown)  (pure)
  backup-ref.js     validateBackupRef → the config-backup POINTER (never the
                    config); rejects embedded credentials + control chars  (pure)
  project-networks.js  deriveProjectNetworks (/24s from devices+leases →
                    covered/blocked/open) + annotateNetworksVerification (join with
                    the Verifica outcome: presence badge per subnet + non-verifiable
                    devices nested under their /24, absorbing the old bucket)  (pure)
  overview.js       buildOverview → the read-only Overview view's facts in three
                    columns (Document · Conformance · Expansion). Each row = number +
                    provenance (declared/measured/derived/none) + optional drill-down
                    items (with peer/tag/group/of for the glue to render as name/word/
                    tabs). Pure COMPOSITION of spare-ports/project-networks/hw-
                    capabilities/TYPES — no new measurement; every word lives in the
                    glue (src/app-overview.js), never in the lib. Each section also
                    carries a health rollup (ok/warn/bad + issue count) that drives
                    the at-a-glance verdict; the since-last-read delta is glue-side
                    (localStorage, per project — viewing never dirties state)  (pure)
  os-icon.js        resolveOsIcon → OS string / family / TTL / VM-guest / node-OS /
                    hypervisor-platform → which logo + brand colour, with a CONFIDENCE
                    gate: a specific logo only from an authoritative source (sysDescr /
                    manual / guest-OS / platform), a grey family glyph from a TTL hint,
                    nothing when unknown. Emits <use href="#os-…">. It is also the ONE map behind the
                    device «Operating system» list: the codes, which node field holds them (`srvOs` on a server,
                    `tvOs` on a TV, `osType` otherwise; in `spec` or flat), the keyword reading used once to fill the
                    list from the old «Firmware / OS» text (schema < 4). Logos show in panel headers, the floor card and VM rows, never as the floor icon  (pure)
  os-icon-sprite.js Inline <symbol> sprite: marks from Simple Icons (CC0), dashboard-icons (Apache-2.0), VectorLogoZone and
                    Wikimedia Commons (public-domain files; two of them PNG, written inside the sprite),
                    cleaned to drawing elements only with ids made unique (test/os-icon.test.js holds that);
                    Apple, MikroTik and the generic glyphs stay single-colour (currentColor) to follow the theme.
                    Injected once by src/app-os-icons.js  (data)
  ai-grounding.js   extractEntities + checkGrounding (citations + anti-invention)  (pure)
  ai-draft.js       splitDraftBlocks (segments AI reply → text + Ansible draft cards)  (pure)
  onboarding.js     nextStep(summary) → deterministic «next step» chip (onboarding §4d)  (pure)
  health-alerts.js  computeHealthAlerts → deterministic problem alerts from SNMP telemetry (RAM/disk/ink/UPS)  (pure)
  ui-catalog.js     extractCatalog/catalogLines: derive UI help (buttons+tooltips) from HTML+i18n  (pure)
  ipam.js           computeIpamUsage incl. nextFree (next free host = «suggested IP»).
                    Three populations, not two: documented devices, active DHCP leases,
                    and the plan's RESERVATIONS — declared, on no device, and not free.
                    A reservation that already carries a device counts once, as the device  (pure)
  ipam-model.js     prefixes are first-class, the VLAN is an optional reference; migration
                    from the 2.8.x shape where the subnet was a field of the VLAN.
                    `prefix.reserved[]` holds the booked addresses: they belong to the
                    NETWORK, not to a device — a booked address has no device by definition  (pure)
  lag-audit.js      checkLagMembers → how each member is built (speed/VLAN uniformity);
                    checkLagPlacement → where they live and how many (single-member
                    bundle, members across devices that are not one logical switch —
                    the «one chassis?» answer is injected, since lib/stack.js owns it);
                    checkLagPair → LACP mode across the two ends  (pure)
  ipam-audit.js     buildIpamAudit → duplicate addresses (v4+v6, canonical; an address that a
                    declared HA pair or cluster shares — both units say so — is listed apart as
                    the group's service address, never as a conflict; nor is one that two
                    DECLARED, different VRFs hold — read from ipam.addresses[] by value, and
                    listed apart too; if either VRF is missing it stays a duplicate) + overlapping
                    prefixes + addresses outside the declared plan + VLANs the document
                    carries and the plan never names (IPAM hygiene, doc↔doc). The VLAN check
                    compares against what was DECLARED — a name or a network — and never
                    against `vlanColors`, which fills itself in with every VLAN ever seen and
                    would make the check pass on every project; the site native is never
                    accused, being the floor. `isContainerPrefix` = the one answer to «is this
                    prefix a container», declared by hand or said by the DCIM, so a hierarchy
                    written by hand can stop being reported as an overlap;
                    ⭐ `notChecked[]` names every check that could not run, because an
                    empty list used to mean both «nothing found» and «never looked», and
                    an audit that says nothing is believed;
                    compareCidr = the one address-space ordering, shared with the panel  (pure)
  l3-gateway.js     buildL3Report → one row PER DECLARED PREFIX (not per VLAN): who routes
                    each network, both families. `byVlan` is the derived per-VLAN view for
                    the SVI binding, which is the only genuinely per-VLAN fact.
                    ⚠️ A VLAN with no network keeps a row of its own only when somebody
                    performed an ACT on it — gave it a name, or chose who routes it. A
                    colour is not an act: `vlans` arrives from `vlanColors`, which fills
                    itself in and which a brand-new project already carries five entries
                    of, so listing those printed «declared VLAN, no network» about VLANs
                    nobody had declared. Same warning ipam-audit already carried; the
                    palette itself stays whole, so a prefix citing VLAN 40 keeps its
                    colour — what narrows is who earns a row  (pure)
  lag-audit.js      checkLagMembers → LAG member consistency (speed/VLAN mismatch);
                    checkLagPair → LACP cross-end mode coherence (both-passive /
                    lacp-vs-static)  (pure)
  lag-reconcile.js  isLagEligibleType (active-only, no passive/pass-through) +
                    stripLagOnPassive + reconcileLagMemberConflicts (one member per
                    active port, manual-first) — LAG data hygiene on load + auto-link  (pure)
  dcim-site-proposal.js  after an import: is this project a SITE of the organisation?
                    Pure decision only (propose / link / conflict / multi / already),
                    so the wizard can offer it and the answer stays testable without a
                    server. It OFFERS: joining the organisation is a declaration, and an
                    import that registered itself would decide on the user's behalf. A
                    project born from more than one NetBox site is refused with the
                    reason — one site is one project.
  dcim-wan.js       NetBox CIRCUITS → the organisation's WAN lines. Pure: turns circuits
                    into CANDIDATES (it writes nothing and does not know the organisation).
                    One end at a site → uplink; two sites → inter-site link; a carrier
                    PROVIDER NETWORK stays an uplink and the cloud is SAID, because several
                    sites on one MPLS cloud are not pairs of connected sites and inferring
                    the adjacencies would invent N·(N−1)/2 links. The link `kind` is never
                    guessed from the circuit type (free text of that instance): it enters as
                    `other` carrying those words. Only ACTIVE circuits become candidates — an
                    uplink has no state field, so a `planned` one would be indistinguishable
                    from a line in service. The bandwidth that enters is the PORT one —
                    `port_speed` on the SITE-side termination, kbps → Mbps — because the
                    field is presented as «Port bandwidth»; the circuit’s `commit_rate` is
                    NEVER a fallback, since on the real archive `FW-VR-100M` sells 100 Mbps
                    over a 1000 Mbps port and the two are different numbers. Reads both
                    termination shapes (≤4.1 `site`/`provider_network`, 4.2+ `termination_type`)
                    and re-checks the scope row by row, because NetBox ignores an unknown
                    query filter and answers with the whole archive.
  dcim-vpn.js       NetBox's `vpn/` app (L2VPN + tunnels) → INTER-SITE LINKS. Pure, and the
                    twin of dcim-wan.js: circuits say what a site buys, these say what
                    binds it to the others. Here the kind IS translated — `l2vpn.type` and
                    `tunnel.encapsulation` are CLOSED NetBox vocabularies (vpls→vpls,
                    ipsec-*→ipsec), unlike a circuit type, which is free text of the
                    instance; anything with no counterpart enters as `other` with NetBox's
                    label. ⚠️ `outside_ip` and `peerIp` CROSS: the peer of A is B's outside
                    address. Roles hub/spoke give the topology, two peers give nothing
                    ("mesh" is a claim about the whole set). Multipoint is refused with the
                    reason rather than split into pairs. Where an end lives is injected
                    (`siteOf`), so the module stays pure. ⚠️ NetBox accepts `?site_id=` here
                    and IGNORES it (measured on 4.6.7): the belt is the only real scoping.
  subbar-stats.js   computeSubbarStats → sub-header numbers: doc completeness
                    (withIp/addressable), device count (`addressable`: rooms, wall
                    jacks and patch panels are out, and a device with several NICs
                    counts once — nodes, never MACs), SNMP health (ok/err/warn/none)
                    — same field defs as api-shape/app-drift  (pure)
  snmp-target.js    "Is this device polled over SNMP?", for the whole project:
                    `isSnmpDriver` / `hasSnmpDriver` (the driver alone: how a device is
                    configured), `hasSnmpTarget` (driver AND an address: who gets polled,
                    and the denominator of "N of N answer") and `snmpTargetHost` (the
                    address the poller calls: `integration.host`, else the node's IP). The
                    driver is read ignoring case and spaces, as the server does. Nobody
                    else asks `startsWith('snmp')` — `test/snmp-target-unica-definizione`
                    fails if they do  (pure)
  mac-class.js      What a MAC IS, for the whole project: `macKey` (canonical, to compare)
                    and `macFormat` (uppercase, to display); anything that is not a MAC
                    returns '' — a non-MAC used as a key is a string comparison in
                    disguise. Accepts colons, dashes, Cisco dots, bare 12 hex. Also
                    isVirtualMac/isRandomizedMac (BYOD, one merged OUI list);
                    sharedMacsInBatch (a MAC on ≥2 IPs = shared next-hop) + gatewayMacSet
                    (documented L3 gateways) → discovery skips by-MAC merge on those, no
                    gateway collapse. netnames/topology-plan/dhcp-lease/ai-grounding
                    delegate here; the Verify indexes with the injected normaliser, never
                    a bare toLowerCase — that holds only while every source spells a MAC
                    the same way  (pure)
  device-signatures.js  canonical sysObjectID→type table (OID_TYPE_VOTES; oidTypeVotes/
                    oidType/oidIsType) — single source read by the fusion scorer AND
                    the client _guessType (no OID drift)  (pure)
  discovery-mdns.js canonical mDNS(DNS-SD)+SSDP(UPnP) helpers: query build, wire-format
                    parse (DNS compression, SSDP headers, UPnP XML), service→type map
                    (vendor-neutral) + aggregateSweep. Drives server _mdnsSsdpSweep  (pure)
  radio.js          radio interfaces: pid/anchor/linkKind/seeds       (pure)
  power-groups.js   outlet GROUPS of a UPS/strip: two declared axes (switching:
                    switched|always · backup: battery|surge) + the group read from the
                    outlet NAME («Group 2 - Output 1», «Segment1_3», «Primary Group»,
                    «Non Programmable», «Surge Only») — one parser shared by the catalog
                    generator and the panel. DECLARED, never measured: RFC 1628 has no
                    outlet groups, each vendor keeps them in a private MIB  (pure)
  wifi-assoc.js     isWirelessInterface (ifType ieee80211 / name) + isUnicastMac (drops
                    broadcast/multicast/null ARP noise) + classifyFdbAssociations (FDB →
                    wireless vs wired) + collectWirelessClients (unifies FDB-L2 and ARP/ND-L3
                    neighbour signals, FDB wins) + resolveClientAssoc (BSS by VLAN) — drives
                    the auto-link's Layer 4c wireless associations (all-in-one, L3 APs/routers
                    and PC/SoftAP hotspots; L3 path gated on broadcasting an SSID)  (pure)
  vlan-trunk.js     carriedVlans + effLinkVlans (trunk derivato)       (pure)  …
                       (PURE only — the ex-`lib/app-*.js` GLUE now lives in src/)
src/app.js             Core bootstrap/nucleus: state init, init(), bindEvents, expose()
                       (ESM; imported 2nd in src/main.js after app-types). Cohesive helper
                       clusters extracted → app-ipam/app-cables/app-history/app-index/app-props-tabs.js
netmapper.html         The app shell + the <script> load order (authoritative)
styles/                Modular CSS (11 ordered partials + design tokens) — ex style.css; see styles/README.md
build.js               esbuild build of the frontend ESM bundle (dist/app.bundle.js)
src/                   GLUE migrated to ESM (bundled): _bridge, main, app-types (TYPES,
                       imported first), + all ex-`lib/app-*.js`
src/app-inter-site.js  "Sites and links": the multi-site layer with a face. Map (SVG from
                       lib/inter-site-layout.js) and hand entry in ONE panel — not two features:
                       a map nobody can populate stays empty forever, and a form with no map
                       never shows what it is for. Does NOT recompute the audit (it travels in
                       the route's answer) and ADOPTS the server's reply after saving, so a
                       subnet coming back canonical or a link being refused is visible.
                       Per site it can also READ THE WAN LINES from the DCIM (lib/dcim-wan.js
                       via POST /api/integrations/dcim/wan): additive like the networks button,
                       scoped by the project's own `state.source.dcim.sites` rather than by
                       whoever is looking, and everything it could not place is listed in the
                       panel instead of dropped.
src/app-inter-site.js, the Map tab has two modes — schematic (SVG) and geographic (a Leaflet map, loaded on demand
                       from vendor/leaflet, tiles from /api/tiles); and
                       the Sites tab has the position fields: two coordinates, "Find" (candidates, chosen by
                       you) and "Remove". What is being typed lives apart from the document until it is two
                       valid coordinates; a half-typed point is not a point.
src/app-fiberdrawer-composer.js  The fiber drawer's composer window: a palette of modules, drag and
                       paint built on pointer events (the HTML5 drag does not work with a finger), a
                       draft until Apply (one undo step), and the count of cables that sit on ports
                       that move. The logic is in lib/fiber-slot.js; this file is gestures and markup.
lib/rack-pair.js       A cabinet with TWO LAYERS: the devices mounted at the front and those mounted at the back are two
                       real racks, tied by ONE field on the rear rack (`rearOf` = the front rack's id; the other side is
                       derived). A tie that does not hold (front gone, a chain, two rears for one front) just means two
                       racks again. Pairs a NetBox import wrote before the tie existed (`nb-rack-N` / `nb-rack-N-rear`).
lib/net-tools.js       The pure parts of the by-hand network tools (no network, no process): `pingStats` (loss, min / avg / max, and the jitter between
                       CONSECUTIVE replies — a lost packet in the middle is not jumped over), `parseTraceroute` (one hop per line from
                       `tracert` or `traceroute` in any language: it reads the shape «number … address … times», not the words),
                       `traceReached` (the last hop is the target, compared by KEY) and `dnsVerdict` (the name of an address against the
                       declared hostname by SHORT name, and the hostname's addresses against the IP by key). A time the system did not
                       give is `null`, never 0.
server/routes/nettools.js  `/api/net/ping` (up to 20 sequential pings), `/api/net/trace` (spawns `tracert` / `traceroute`, 50 s cap, says
                       `tool-missing` when the program is not there) and `/api/net/dns` (PTR and forward lookup, 4 s each, hostname validated).
                       Admin only, ONE target at a time, targets through `scan-target.js`; they write nothing.
src/app-ping.js        The single Ping: the button next to the IP, its result line, and the right-click menu on a device body (rack and floor
                       plan; not on ports, not on the rear, not in text fields). The last outcome is kept in memory by node id — a
                       measurement of that moment, never saved in the project.
src/app-nettools.js    The other tools: the result CARD (Ping, Ping ×10, Traceroute — one card for all, placed beside the tested tile and
                       re-placed when the content changes size) and the lines under the Hostname (DNS) and MAC (Who answers) fields.
src/app-props-tiles.js The properties panel as a summary of TILES: after a panel is rendered its sections are MOVED (not re-rendered) into
                       one area per tile (`applyPropsTiles` for devices, `applyFloorTiles` for rooms and floors, `applyPanelTiles` for
                       the others); a tile opens its area with a back button, groups inside an area are rows that open. The open area is
                       view state (`store._propsTiles`), never saved; `showPropsSection` / `revealInTiles` open the area that holds a target.
src/app-pdu-outlets.js  The outlets of a PDU or UPS dragged in the rack: move one (pointer), drop a library tile (`rear:outlet:<type>`,
                       HTML5 drag), Del on the chosen one (refused while it feeds a device). The list rules are pure, in lib/power-outlet.js
                       (`moveOutlet` moves the OBJECT, so cable, type and group follow; only automatic `P<n>` names are renumbered).
                       A click that does not move still opens the outlet's card — on release, so the rack is not hidden under the drag.
lib/shelf.js           The rack SHELF: which floor-plan devices sit on it. A shelf is a passive rack element (`type: 'shelf'`, any height up to
                       the rack's) and holds REFERENCES, not copies: the device stays the floor node with its own addresses, ports and
                       cables, and says where it sits with ONE field, `node.shelfId`. A `shelfId` that leads to no shelf (deleted) reads as
                       «on no shelf». `canSitOnShelf` is «anything that is not rack-mounted and not a structure (room, storey, shelf)»;
                       `rackGuests` follows the rear layer of a cabinet to its front, `guestSpot` is where a device is put when it is
                       added (right of the rack, three to a row) — `freeGuestSpot` takes the first spot no tile holds, so that it comes back there (pure).
src/app-shelf.js       The shelf in the page: the panel section (a row per device: type, address, brand, MAC, the cable), the «on
                       shelf X» line in a guest's panel, the green «+N» under the rack icon's total on the floor plan (`buildShelfCounts`,
                       rebuilt after the icons at every floor render; a click opens that rack) and the face in the rack (`shelfFaceHtml`:
                       the units it takes stay empty above the line, one card per device). The card itself is drawn by app-render-core
                       (`_shelfCardHtml`), which draws the floor tiles, so icon, label, ports, presence and alarm states are the same.
                       What sits on the shelf of a placed rack is NOT drawn beside it, in either view (`isShelfHidden`, class `.shelf-hidden`):
                       its cables end on the rack (`app.js` treats its ports as in-rack, `isInRackPort`), and port anchors resolve to the
                       card (`PORT_ANCHOR_SEL`). In Topology it counts as a device of that rack (`model.insideRack` in `lib/topo-lines.js`). Moving the rack moves
                       its guests by the same delta (`moveShelfGuests`). A floor tile dropped on the shelf (rack view or the panel
                       section) goes through `dropOnShelf` — the target lights up while dragging, like the VM drop zone — and the tile's
                       origin is restored first, so Undo puts it back where it was. A card is not clickable by `data-act`: `app-pointer`
                       reads one click (select) and two (open the properties) itself, because a pointerdown on a rack device is
                       default-prevented.
src/app-rear-view.js   The rack REAR (the «Interfaces | Power» switch's state — `_rackFace`, never saved — as opposed to the F | R switch of the two layers of a cabinet), each device's declared power inlets, console / USB
                       and fans drawn as connector shapes at their own place and real size, and the power cables from an
                       inlet to a PDU outlet. A cable is not new data: it is the connection written ON THE
                       OUTLET, read from the other side. A leaf (store + pure libs), so the renderer imports it.
src/app-settings.js   The Settings window: tabs (Notifications, Expiry dates, Catalogues, Tags, AI assistant, Test and log), the mail card, the rules card and the Telegram / webhook cards (drawn from one definition),
                    the log. src/app-settings-catalog.js: the Catalogues tab — the hardware card (status, check — which also reports the differences — and update: the routes of /api/integrations/dcim/catalog — and the source form) and the OUI and PEN cards (update from the internet, load from file, back to the previous one: /api/settings/catalogs…); the NetBox window and the model picker only link to it (`catalog-manage`). src/app-notify.js: the browser tells the server a Verify finished (counts only).
src/app-tags.js       Tags in the page: the copy of /api/tags, the map filter (`store._nodeFilter`, one filter at a time with the VLAN one),
                    the two menus of the filter bar, the field and the header pills of the device card, the Settings pane.
src/app-settings-backup.js  The Backup tab of Settings: the download card (ready choices, parts, projects, password or «without credentials») and the restore card (read → parts and projects → confirm). Passwords are read at the click and emptied; the file field is one hidden node reused across redraws.
src/app-settings-semaphore.js  The *Ansible (Semaphore)* card of Settings → Backup: address, token (*already set · Replace · Remove*), project and template choices filled by Test, Save. One element reused at every redraw.
src/app-settings-device-backup.js  The *Device backups* card of Settings → Backup: the folder path, Save, Test (reads without saving), Refresh now. One element reused at every redraw, so what is typed is not lost.
src/app-device-restore.js  The *Restore…* window: version list, dry run, device menu for the confirmation, the *test* tick, the progress (safety backup → restore) polled from the server.
src/app-device-backup.js  The Configuration backup section of the device card (state chip, pointer, method, *Name in the tool*, every N days, Done now, Tested now; the measured date with its source badge; the observations are read from `/api/device-backup/observations` and cached 60 s; *Run backup now* when a configured source can run this device's method and the user has `devicebackup.run`, then it polls every 5 s while the job is running) and the printable Device backups page (`backup-sheet-open`, `#bkd-overlay`). The setters are in app.js (`setNodeBackup`, `setNodeBackupEvery`, `markNodeBackupNow`, `markNodeBackupTested`), each one undoable.
src/app-support.js    Who to call in the page: the last tile of the device panel (supplier, contract, expiry, add / edit / delete a supplier, undoable) and the printable one-page sheet (`support-sheet-open`, `#support-overlay`; the internet lines come from `orgUplinksOfProject`).
src/app-power-cable.js  The power cable's CARD in the right-hand panel (selection `power-cable`, opened by a click on the rear cable): ends,
                    type / length / colour / note, **Restore**, the CSV export (`powerCablesCsv`). Writes go through one history step.
src/app-power-cable-labels.js  The label dialog (from the card: one cable; from Export: all): format, copies, extra fields, preview. Rows come
                    from lib/cable-labels.js (`buildPowerCableLabelRows`, `powerCableLabelCsv`); the PDF is drawn by the same
                    server/label-sheet.js as the network labels (`POST /api/export-labels-pdf`).
src/app-rear-pointer.js  The rear's gestures: left button drags an inlet, a console / USB port or a fan inside its device (the place is saved as
                       a fraction of the back), right button from an inlet to a PDU outlet — or from the outlet to an inlet, the same write — runs the cable
                       (written on the outlet by `connectPowerInlet`; a taken outlet is not stolen; Esc cancels); a click on the
                       middle of a cable selects it, Delete removes it (`removePowerCable`; no button is drawn on the rack; one that
                       comes from the DCIM is not removed from here).
src/app-chassis-view.js  The front of a modular device: the declared slots drawn as cards (handles, a supervisor's grille, a blank plate's two
                       screws) with their REAL ports inside. A leaf: the port unit comes from the caller (`_chassisPortUnit` in the
                       renderer, the same LED / state / `data-pid` as every other port, so cables attach as ever); this file only says where
                       the units go (`portLayout`). SFP / QSFP get the existing `uplink` silver cage.
src/app-properties-node-chassis.js  The «Chassis slots» card: add / edit / remove slots, the stacked | side-by-side axis. Every write goes through
                       one commit that sets `node.ports` to the sum; a change that would shift cabled or written ports is refused with a toast
                       naming the first one (`affectedRange` + `portsInUse`). The first slot of a device whose ports already have cables is
                       refused too. Viewer mode blocks its actions with the rest of the panel.
src/app-rear-library.js  The library's «Devices | Modules» tabs and the Modules tiles (built once at start, after the device tiles). A tile
                       dragged onto a device in the Rear view creates the declared element where it is dropped — through the SAME
                       `addRearElement` as the card (one history photo, same cap) — and leaves it selected (`store._rearSel`, never
                       saved); on the Front view, on a PDU or in read-only mode nothing is written (a toast says why). The tab is
                       remembered in `localStorage` and shown by `body.lib-tab-rear`.
src/app-org-context.js "Where am I": answers whether the OPEN project is a site declared by the
                       organisation (site.projectRef — read, never guessed by name), so the
                       sub-header can offer the step back up. Imports NOTHING on purpose: the
                       sub-header reads it on every render and the panel invalidates it after
                       saving, and importing either would close an ESM cycle — which in a bundle
                       surfaces as an `undefined` at runtime, not as a build error. Tells "not
                       loaded yet" apart from "not a site": announcing the second while the first
                       is true would flash a false statement on every cold start.
src/app-viewer-lock.js `isViewer()` and the page lock for a viewer account: the properties panel and the automation popover
                       read-only, the shell's writing commands switched off, the library not draggable, and a MutationObserver
                       that applies it again after every redraw. The rule itself is lib/viewer-lock.js.
src/app-guide.js       The "Guide" tab of the right panel: one topic per panel (`lib/guide-topics.js`), opened on the one of where you come from; "Open the chapter" and "All chapters" read the manual **inside the tab** (no PDF), "Back to the guide" and "Close the guide".
server/routes/manual.js `GET /manual/chapter/<lang>/<id>`: the text of one chapter (`manual-chapters/<lang>/<id>.html`), lang and id from fixed lists; `GET /manual/it|en`: one of two fixed PDFs chosen by a whitelist, or a redirect to the public repository where the file is not shipped (the Guide no longer links it).
src/app-floor-tip.js   The card on a floor-plan device: reads the project, draws `#floor-tip`, places it. Read-only — it never
                       touches the selection or the document.
src/app-declarations.js  The work on the Dashboard → Recoverability → Location row, with no window: the three-step «Label the devices» panel (hooked into the row's detail through
                       `store._locationPanel` / `_locationPanelNeeded`, never by importing — an import made the e2e depend on import order), Apply / Ignore on a device that says
                       another place (`store._locationReadings`), the free-text field per device, the per-device «CLI lines», the vendor groups and «Ask the assistant». The panel
                       redraws itself at once (`_patchPanel`); the rest of the Dashboard redraws after a moment.
src/app-time-machine.js  The Time Machine bar (`#tm-div` + `#time-machine`): loads the snapshots and the Verify rows, draws the five lanes,
                       the wheel / drag / keyboard that move and zoom the window, the tab that hides it. Listens to `inp:project-loaded`,
                       `inp:snapshot-created`, `inp:timeline-appended`, `inp:timetravel`.
src/app-time-travel.js The page shows the PAST: swaps `store.state` with a snapshot (the live state stays in `_tt.live`), the strip under the bar, the
                       ghosts on the plan, `exitTimeTravel`. `store._timeTravel` says it to everybody.
src/app-time-changes.js The "Changes" TAB of the right panel (`#tab-changes` / `#changes-panel-wrap` / `#tt-changes`, only while looking at the past): the list of what
                       changed, the click on a field that goes to it in the Properties panel, and the "changed after this point" card.
                       Read-only: it shows what `tt.marks` already holds.
src/app-time-detail.js  How a change reads: the name of a field, `before → after`, the "read by Sync" tag, as HTML and as plain text (the node's `title`).
src/_bridge.js         Migration bridge: win.* read, expose() publish (sparirà a fine migrazione)
src/store.js           Shared mutable view-state behind a proxy (state/selId/… ex-win.*)
src/app-tooltip.js     The tooltips (`data-tip`) drawn ONCE, as one fixed box on top of the page (`#ui-tip`): a CSS pseudo-element inside the control was
                       cut by any container that clips or scrolls (the map, the right panel) and ran off the window at its edges. It keeps the CSS look and delay,
                       honours `data-tip-pos`, flips and shifts to stay inside; the CSS rules remain as the fallback (hidden with `[data-tip-js]`).
server/data-writable.js  Can the server write its data folders? (`access` only, nothing is created) — a start-up warning and `unwritable` in `/api/auth/me` for the administrator (the red strip `#storage-notice`): a Docker volume created by a root-running image stays owned by root
server/routes/phone.js · phone.html · phone.js · lib/phone-view.js  The read-only phone page (`/m`): the server composes, field by field, only what the page shows (no credentials, not even for an administrator); `netmapper.html` sends a narrow touch screen there unless the full version was chosen
server/routes/qr.js · server/qr-store.js · server/qr-cables.js · server/qr-draw.js · lib/qr-address.js  The QR labels: `/q/<code>` (behind sign-in) redirects to the phone page, which asks what the code means. Codes are random and live in
                       `<projects>/<id>.qr.json`, OUTSIDE the document (a restore or a copy must not change what a printed sticker says): one per rack; one per cable AND its two ends at print
                       time. The address is a setting written by the administrator; cable ends are read from the SAVED project (`unsaved` if the page shows others). Power cables are bound to outlet and inlet, by stable id when there is one and by position otherwise (`lib/power-cable.js` `powerEnds`), and answered by `lib/phone-view.js` `powerAnswer`. UI: `src/app-qr-labels.js`, `src/app-settings-phone.js`
src/app-delegation.js  Delegated click/change/input listeners: data-act/change/input="key" → imported fn. Also one capture `wheel` listener: a wheel
                       over a FOCUSED number field blurs it first, so the browser cannot change its value (a «number of ports» went 26 → 30 and
                       locked itself when the field lost focus on a click elsewhere); the keyboard arrows stay.
test/                  node --test: pure-lib tests + smoke-app (vm + DOM stub)
```

---

## 2.1 Rack front-panel rendering

The native rack renderer is the final visual projection of a device's neutral
`frontPanel` state. The renderer keeps the main data rows, SFP/QSFP groups and
dedicated management slots separate, while interface identity and numbering
remain in the same model used by NetBox import and **Apply model**.

For high-density combinations, `_renderAllNow` adds the visual-only `dense-xxl`
class when an SFP block is present and either the main row has at least 20 slots,
the SFP groups contain at least 8 slots, or the combined row and SFP count reaches
28. The CSS then reduces inter-block gaps, cell dimensions and border overhead and
disables the historical fixed translations. It does not reorder ports, change
`frontPanel`, alter `state.ports` or change the vendor-neutral classification.

The regression scenario in `test/render-density.test.js` protects a 54-port device
with 12 SFP slots and one MGMT slot, asserting that all 54 data interfaces and the
dedicated management interface remain rendered.

### The fiber drawer: slots, not LEDs

A fiber drawer is drawn as rows of vertical slots (24 to a row, one row per U) with the openings of the
mounted connector, from `lib/fiber-slot.js`; past that, or with the sequential or alternating layout chosen
by hand, it falls back to the usual port squares and the properties say so. The tile is deliberately not to
scale (about 1.25x wide and 1.4x tall, so the openings can be read); the proportions INSIDE the tile are the
true ones.

There are two shapes of one model. A **uniform** drawer has one declared connector
(`spec.ppFiberConnector`) and `n.ports` ports, as it always had. A **composed** one adds
`spec.fdSlots`, an array with one key per slot (a connector, or `blank` for a plate); every slot is then
planned on its own (`fiberModulePlan`) and the box is as tall as the tallest module present. Both go through
`fiberNodeLayout` and `fiberLayoutRows`, so there is one rule for the rows. Three decisions that are not
visible from the code:

- **Ports are DERIVED from the modules** in a composed drawer: the composer writes `n.ports` as the sum of
  the modules' cells (a blank has none) and sets `portsManual`, and the Properties field is read-only.
  Everything else in the app keeps reading `n.ports`.
- **Numbering follows the modules, cables follow the numbers.** Changing a module with more or fewer ports
  renumbers the ones after it (the manufacturers number by fibre, module by module). A port's identity is
  slot + cell + module, `fiberLayoutChanges` says which numbers move, and the composer counts the cables on
  them BEFORE applying — a warning, not a block.
- **The composer works on a draft** and writes once, after `pushHistory()`: one undo step. When every slot
  ends up the same the drawer is written back as a uniform one (`fiberComposeResult`).

The Properties section sits on a 12-column grid (`.fd-panel` in `styles/06-panels.css`) with a fixed rhythm:
24 px between blocks, 8 px between a label and its field, 40 px fields, 32 px module chips. Each `.fd-row`
splits in halves and stacks below a minimum width per column (`--fd-min`; 200 px for the row that carries the
three-figure summary), through `repeat(auto-fit, minmax(max(min, 50% - gutter - 1px), 1fr))` — the 1 px keeps
a rounding from dropping the second column, and never lets a third one appear. The chips reuse the composer's
family colours (`fdc-k-*`), so a colour is defined once. The rows are written where they are used, not by a
generic builder: the html-escaping scan can prove each piece only that way.

The drawer belongs to the passive-panel family with the patch panel (`patchLike` in `TYPES`, `isPatchLike()`):
hostname only, numbering in series between panels of the same kind, jacks in port descriptions.
It is also where the cable and the panel finally speak: `fiberOnlyPanel(node)` (`lib/fiber-slot.js`) is the one
definition of a fibre-only node — the drawer, and a patch panel declared "fibre", never "mixed" or undeclared —
and the cable panel hands those ends to `validateCable` (`opts.fiberEnds`). Rule 14 flags copper or DAC on such a
panel (`error`, from the declared medium, or from a copper category when no medium is declared); rule 15 flags
single-mode against multimode (`warn`: from outside a deliberate choice and a slip look the same). It compares
the *family*, not the grade — OM3 on an OM4 panel is only a shorter reach — and only when both sides are
declared. The connector is deliberately not compared: a cable has one connector field for two ends, and an
LC–SC cord is an ordinary product.
The category field has the same one-definition rule, because two writers fill it: the cable panel's list (fifteen
values, every grade NetBox's cable types have) and the DCIM import, which NetBox names its own way (`cat6a`,
`mmf-om4`, `smf-os2`, `smf`). Until 2.13.0 the import wrote `cat6` and `fiber-sm` while the validator looked for
`Cat6` and `OS2`, so the cable rules never fired on imported cables and the list showed "Not specified" over a value
that was there. `lib/cable-category.js` now answers the three questions — which of the fifteen, copper or fibre,
which family — for the validator, the list and the import alike. The import (`_cableFields` in `lib/dcim-map.js`)
writes a category only when it IS one of the fifteen; where NetBox says less (`smf` without a grade) or more
(`dac-passive`, the coaxial types) the category stays empty, a grade is not invented, and NetBox's own word goes to
"Cable type". The medium is a separate fact: `_cableMedium` writes what the type declares (copper, DAC, fibre) and
nothing for coaxial, power and USB. The speed and reach tables of the validator have no row for the six grades
added later (Cat3, Cat5, Cat7A, OS1, OM1, OM2): a rule without a figure from the standard stays silent. Lengths
come in through `_lengthM`, which knows NetBox's six units; an unknown unit writes nothing. The cable's description and comments
both go into `link.notes`, the panel's "Description" (the field the radio link already used), joined with " — " through
`_comment`, which turns a line break into one space because NetBox's `comments` is multi-line Markdown and `_str` drops
control characters without leaving a gap. A port's speed (`speed`, kbps in NetBox) becomes Mbps in `speedOvr`, the person's
slot, exactly as the declared VLAN goes to `vlanOvr`: `speed` is the SNMP reading's slot and the import never seeds it, so
the declared and the measured values meet in the drift report instead of overwriting each other (`buildDocSnapshot` reads
`speedOvr ?? speed` for the document, `buildSnmpSnapshot` only `speed`) and the LAG members' check compares the declared ones.
`_portSpeedMbps` accepts only a whole number of Mbps above zero: 1544 kbps is not rounded to 2, the port stays without a
declared speed and `port.speedUnusable` (a "loss" row) counts them.
The duplex (`half`, `full`, `auto`; any other word is dropped) goes the same way into `duplexOvr`: the document side of the
Verify comparison reads `duplexOvr ?? duplex` (`buildDocSnapshot`), the measured side only `duplex` — which no poll writes yet,
only the Verify run's "adopt reality" — and the cable panel hands each end's duplex to `validateCable`, whose `duplex-mismatch`
rule warns on full against half only (`auto` is no contradiction: what a forced end does against a negotiating one depends on the
device, and that is not guessed here). The interface MTU (a positive integer, else nothing — `_mtuOf`) goes into `port.mtu`, a
declared field the port panel edits; `validateCable` gets both ends and `mtu-mismatch` warns when both declare and they differ,
with no threshold. A VLAN's group is kept by name in `ipam.vlans[vid].group` (two groups sharing a VID are both named, since
InfraNet's VLAN list is keyed by ID) and a prefix's `scope` (before NetBox 4.2, its `site`) in `prefix.scope`; the REST API
adds `group` / `scope` only where present. A cable's PoE class (`link.poe`: `802.3af`, `802.3at`, `802.3bt`) is read from the
interfaces at the cable's two ends (`ifaceById`, keyed by NetBox interface id, so a front port with the same numeric id is never
taken for one), only from an end whose `poe_mode` is `pse` and only if its `poe_type` is one of the four IEEE types
(`_POE_CLASS`; the passive 24/48 V types have no class); two ends naming two classes write none. The class matters because
`validateCable` already had `poe-cat` (802.3bt over Cat 5e) and `poe-fiber`, which could not fire on an imported cable that never
had one. A port's declared PoE is deliberately not a per-port field: what a port *can* supply is not what it *draws*, and the PoE
budget counts measured classes (`snmpPoe`). What NetBox declares and no cable carries (passive types, a port without an imported
cable, discordant ends) is counted in one `port.poeLeftOut` row. The person's slots of a port (`statusOvr`, `speedOvr`,
`duplexOvr`, `vlanOvr`) are ONE list in `lib/port-state.js` (`PORT_OVERRIDE_FIELDS`, `hasPortOverride`, `clearPortOverrides`),
shared by "restore", "adopt reality" and the ports table's indicator. Values already saved by
the old import are not rewritten: the readers recognise them (`fiber-sm` still carries the family), and the list
shows a value it does not offer instead of hiding it. A patch panel or a drawer that NetBox gives an IP does not get it (`ip.passiveIgnored`,
a "loss" row in the import report): `_PATCH_LIKE_TYPES` in the mapper is the twin of `patchLike` in the type catalogue,
and a test keeps them aligned.
A device's rack position is the same kind of trap: NetBox numbers a rack's units from `starting_unit` (never below 1)
and, with `desc_units`, from the top, while InfraNet's `rackU` is always the lowest occupied unit counted from the bottom
starting at 1. `_physicalU` in `lib/dcim-map.js` converts (`p - S + 1` from the bottom, `N - (p - S) - h + 1` from the
top, N the rack height, h the device's) and answers `null` where it cannot say — from the top without the device
height, or a position outside the rack — so no unit is invented: the device stays in the rack without a `rackU` and the
report names it (`rack.unitUnplaced`). A second "loss" row (`rack.numbering`) says how many racks number their units
differently, because the unit labels InfraNet draws do not match NetBox's. The standard numbering (from 1, from the
bottom) passes through untouched and without a ceiling check, as it always did. A test redraws the rack the way NetBox
does, row by row from the top, as an oracle independent of the formula.
The Wi-Fi fields NetBox declares and the model lacked were measured on a real NetBox (4.6.7) and then given a place, each by
what it is. **Physical radio** (`RADIO_PHYS_FIELDS` in `lib/radio.js`, so the associated client inherits them): `width`
(MHz — `rf_channel_width` wins, else the last segment of the channel choice, `5g-42-5210-80`; known even when a wide block
gives no primary channel), `txPower` (dBm, zero is a value, negative is not) and `rfRole` (`WIFI_RF_ROLES`, NetBox's
`ap` / `station`). **Security**: `wep` joins `WIFI_SECURITY` — it was read as "nothing", which no check could judge — with
an error rule, the same refusal as Open and WPA2 on 6 GHz, and never a cipher. **What belongs to the import, not to the
person**: an SSID's description, group, scope and tenant live in `bss.source`, read through `ssidSourceRows` in
`lib/dcim-source-view.js` (the SSID twin of a device's `node.source`) and shown read-only; making them editable would
let the next import and the person overwrite each other. **Radio link**: the distance is `lengthM` in metres through the
same `_lengthM` the cables use (the panel reads `length`, then `lengthM`, as the cable panel does), the status is
`cableStatus`, the description is `notes`, and the link's own authentication is `wifiSecurity` / `wifiCipher` (the SSID's
vocabulary; the `bss` is the network the link uses, a different fact); the PSK never enters the document. A WPA-personal
link is read as WPA2 like an SSID and counted in the same `wifi.securityAssumed` row. Rules for these fields exist only
where a figure from the standard can be cited: none for width and power (the power allowed depends on the country).
The wireless side of the NetBox import follows the same two-level model as the app (`radios[i]` = the physical
radio, `radios[i].ssids[]` = the BSS) and the same rule — what the model cannot hold is a declared gap, never a
silent loss. Three decisions that are not visible from the code. **A WLAN comes in only when it is `active`** (or
has no status, an older NetBox): a `reserved`, `disabled` or `deprecated` one is left out and named in the report
(`wifi.inactiveSkipped`), because the document would otherwise say it transmits and the wireless audit would judge
it — a reserved open network would read as an "open network in use". **The cipher is a field of the BSS** (`cipher`:
`auto`, `aes`, `tkip`, `WIFI_CIPHERS` in `lib/wifi-spec.js`, the vocabulary of NetBox's `auth_cipher`); it is not
written on an open network, and TKIP is a rule, not a label: `tkip-weak` (warn) with WPA2, `tkip-wpa3` (error) with
WPA3. **A NetBox wireless link becomes the radio↔radio link between the two radios** (`radioByIface` maps an
interface id to the radio's socket, `radioPid` of `lib/radio.js`, so the pid is never written by hand); `bss` is set
only when the link's SSID is one the serving radio — the one with the `ap` RF role, exactly one — transmits, and a
`planned` link, or one with an end that did not come in (a radio past the cap of 8, an interface not imported), is
left out and counted (`wifi.linkSkipped`): an association spreads a VLAN, so a planned one would be an invented
reality. The server reads `wireless-links/` next to `wireless-lans/`, each in its own `try`: a NetBox without the
wireless module imports its radios all the same. What NetBox still has and the model does not, on purpose or for lack of a
reason to model it: WLAN groups as an entity of their own (the group's name is kept as provenance), the custom channel
frequency (`rf_channel_frequency`, which the band and channel already say), the wireless types that are not Wi-Fi radios
(Bluetooth, Zigbee, cellular), and the WPA2/WPA3 generation, which NetBox does not tell apart.
The virtual machines NetBox declares were measured the same way and given a place by what each thing is. **Notes**:
the description and the comments are two hand-written texts and both enter, joined by " — " as for devices (the comments
used to vanish as soon as a description existed). **Life cycle**: NetBox folds two things into one status — whether the
machine is on (`active`, `offline`) and whether it is in service. Those two words stay in `vm.state` (the power switch) and
are not written twice; the other four — `planned`, `staged`, `failed`, `decommissioning`, the ones that say "not there
yet / not any more / not working" — go to `vm.status` (`VM_LIFECYCLES` and `vmLifecycle` in `lib/device-status.js`, the
devices' vocabulary, editable in the panel), and NetBox's own word stays verbatim in `vm.source.status`. The choice is the
devices' one (`vm.statusNotActive`: import all by default, since someone documenting a rollout has everything `planned`;
"only the VMs in service" leaves them out, and `vmsSkipped` keeps the "no host" and "outside the census" counts honest).
A VM that declares it is not in service is not contradicted by the network's silence (`vmStateConflict`, the `expected` of
`presenceView`, `followedState`: no "stopped" is written over a declaration that already explains the silence); the other contradiction — it answers while declared stopped — is untouched.
**Cards**: in mode `tagged` the tagged VLANs enter `nics[].vlan` as the tolerant list ("10,20,30", the native one first),
the field `carriedVlans` already reads for the host's uplink trunk, which is the field's consumer; `tagged-all` has no list
to write and the report says so (`vm.taggedAll`), because the trunk lacks something. A VID is accepted only as an integer
from 1 to 4094 (`+null` is 0). Enabled (only when false), MTU, VRF, description, parent and bridge are read-only
provenance in `nic.source` (`nicSourceRows`): no engine reads them. The VM's tenant, cluster and virtual disks (one by one,
in GB; the sum stays `diskGb`) are in `vm.source` (`vmSourceRows`). The server reads `virtual-disks/` in its own `try`, with
the same second belt as the VMs (an unknown filter answers with the whole database). `primary_ip6` is read like
`primary_ip4`. What InfraNet does not keep is counted, one row per field (`vm.fieldsSkipped`, kinds `vmf.*`): serial, tags,
custom fields, start on boot, local context, owner, config template, VM type, and on the cards extra MAC addresses,
Q-in-Q, VLAN translation and L2VPN.
The PDF and the draw.io export are twins of this drawing, and for a while ignored it: a drawer got the square
LEDs of any panel. They no longer do their own sums. `fiberFrontGeometry` (`lib/fiber-slot.js`) turns the same
rows into numbers — where every slot, cell, opening and port number goes inside a box — with the constants of the
live rack (a slot at most 8 wide, 2 between slots, 1 between cells), and the twins only paint:
`drawFiberSlots` in `export.js`, `_fiberSlots` in `lib/drawio-export.js`, which receives it as an injected
helper (`fiberFront`) because that lib knows neither rows nor connectors. The slot keeps the proportions of the
drawing and shrinks only when the box is too small; the port number under it appears only where it costs less
than a fifth of the slot's size — so not in the PDF's 1U row, yes at 2U and in draw.io. Where the live rack
falls back to squares (more slots than the U allow, two LED floors chosen by hand) so do the twins. In draw.io a
slot is a native cell carrying the port's id, so a cable still hooks onto it, and the openings are ellipses laid
on top that cables cannot use. A port hidden in the project is dropped the way the live rack drops it.
Every opening is a number from `lib/fiber-slot.js` passed through `Number()` (or `toFixed()` in the twins), so
no text from a project can reach the markup. Tests: `fiber-compose.test.js` (the pure part),
`fiber-front-geometry.test.js` (the geometry the twins paint), `export-fiberdrawer.test.js` and
`drawio-export.test.js` (the two twins), `fiberdrawer-compose-front.test.js` and
`fiberdrawer-compose-props.test.js` (the rack and the panel in the stub DOM) and
`test/e2e/fiberdrawer-composer.test.js` (the gestures: mouse, keyboard, finger).

## 3. The key pattern: pure lib + glue

Every non-trivial piece of logic is a **pure UMD-lite module** in `lib/`: it works
in Node (for tests) and in the browser (exposed as a global via `Object.assign`).

```js
// lib/example.js — PURE: no DOM, no globals, just data in → data out
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api; // Node
  if (typeof window !== 'undefined') Object.assign(window, api);             // browser
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  function buildSomething(model) { /* pure */ return result; }
  return { buildSomething };
});
```

The **glue** (`src/app-*.js`, ESM) calls `buildSomething(...)` and turns the result into
HTML/DOM. **Logic is unit-tested in `lib/`; presentation is not.** When adding a
feature: put the *decision* logic in a pure lib with tests, keep the glue thin.

A **display** decision can be a pure lib too, and `lib/node-label.js` is the case worth
copying: it answers "how does this device read" — a readable part plus an address —
without ever touching `node.name`, which is a *declared* field. It exists because the
Discover import stores the IP as the name when no hostname is found, so the honest fix
was to derive the label from what is already measured (classified type + OUI vendor),
never to write a guess into the document. The point of putting it in `lib/` is that a
single implementation then serves **every** surface — floor plan, drift report, audit
log, L3 map, cable labels, dossier — through one glue function (`getNodeDisplayName`),
instead of each surface reinventing the fallback. Server-side consumers (`server/pdf-report.js`)
require it directly; `src/` modules import it as ESM (like `lib/ipv6.js`), which keeps
it off the Axis-A `win.*` ratchet entirely.

Recent example: `lib/drawio-export.js` (`buildDrawioXml`) builds the draw.io / mxGraph
rack export as pure data-in → data-out (native `mxCell`s, calibrated against
diagrams.net); its glue `exportDrawio()` and the menu wiring live in the classic
`export.js`, which is outside **both** bridge ratchets (§10) — so the new menu item is
wired with `addEventListener`, never an inline `onclick` (which would push the Axis-B
`MAX_INLINE_HANDLERS` ratchet), and reads the pure lib as a bare global (no `win.*`,
which would push the Axis-A `MAX_WIN_REFS` ratchet). The same lib also emits the
intra-rack cabling as native edges on one activatable draw.io layer **per VLAN** (named
with the VLAN name), routed in per-cable lanes + stagger so nothing overlaps — and it
stays pure: the VLAN number/name and the per-cable colour arrive as **injected helpers**
from the glue (`linkVlan`/`vlanName`/`linkColor`, mirroring the live view's resolution),
never read from globals. On the same layer it also emits a **cable table** (one row per
cable); each row carries a native draw.io **custom action link** (`data:action/json`)
that, in View/lightbox mode, persistently highlights the matching edge (a *Set Style* on
`strokeWidth`, radio-style, with the header as reset) and scrolls to it — the readable
way to isolate one cable without tracing lines. The page format is chosen **per rack**
from the content bounds: A4 portrait, auto-switching to A3 when a tall rack or long table
overflows A4.

The glue is now **ESM** (`src/`, bundled by esbuild) with explicit `import`/`export`
where ritirato, plus the transitional `window` bridge (`src/_bridge.js`) for what's
not yet retired. Only the remaining classic `<script>`s — the pure `lib/*.js` and
`export.js` — still share one global lexical scope. Beware of name collisions — see
Gotchas.

---

## 4. Data flow

A project is a single `state` object (see `_buildDefaultState()` in `src/app.js`):

```text
state = { schemaVersion, racks[], currentRack, nodes[], links[], ports{}, vlanColors{},
          vlanNames{}, ipam{prefixes[], vlans{}, addresses[]}, lagGroups{}, lagModes{},
          guestVlans[], … }
```

- **node**: `{ id, type, name, rackU, sizeU, ports, rackId, ip, ip6, ip6Manual, … }` — `ip6` is a **distinct** IPv6 field with the same manual-first padlock as `ip` (`ip6Manual`): the Sync auto-populates it from the device's own SNMP address (`ipAddressTable`), or Neighbour Discovery proposes it; never merged into `ip`, the IPv4 IPAM, or the Ansible host
- **link**: `{ id, src:'nodeId-portN', dst:'nodeId-portN', … }`
- **port**: `state.ports['nodeId-N'] = { status, speed, vlan, ip, … }` — `ip` is the address **of that interface**, not of the device: a router answers on one address per port, and while the model held a single address per device the second interface could only be recorded as a second device. `node.ip` stays the management address. Declared manual-first: stored as typed, with the panel flagging anything that is not an IPv4 rather than refusing it. Not offered on passive ports (patch panels, wall outlets), where copper passes through and no interface terminates

Mutation → render → persist:
`updateN(...)/setLinkProp(...)` mutate `state` → call `renderAll()` (or a scoped
`renderScope('props'|'cables'|'floor'|...)`) → `markDirty()` → `saveProject()`
serializes `state` to JSON via `PUT /api/<projectId>`.

Load path: `loadProject(id)` fetches the stored `state` and runs it through
`_migrateState()` (`src/app.js`) before it becomes the live model. `schemaVersion` is
written in the envelope and in the state (**3** since 2.19.x: the rear, chassis, shelf, PDU-outlet and `idSeq` fields grew without a migration step, so a version-2 file opens as before and is stamped 3 on its first save); a version the app does not know — higher than its own — is preserved rather
than silently downgraded, and the page says so with a warning when such a project is opened (a field this version does not know is neither drawn nor guarded, and a Save may not carry it). Migration is idempotent and mostly additive (defaults for new fields, legacy VLAN/radio/link
repairs), with one structural step: `_normalizeProjectNodeIds` **canonicalizes
device IDs** that don't already match the `<type-prefix><n>` scheme (an imported
`core1` switch becomes `sw1`) and remaps every ID-embedding reference — link
`src`/`dst`, `ports` keys, and LAG identifiers. **Invariant:** a reference that
embeds a device ID must be remapped on *both* sides or it dangles — in particular
the port-side `ports[].lagGroup` and the `state.lagGroups` map keys go through one
shared `remapLagId` helper so they stay aligned across formats (`snmp-lag-…`,
`lldp-lag-a||b`, `lag-<id>-poN`). App-created projects already use canonical IDs,
so this is a no-op for them; it only reshapes imported/generated projects. The
renumbering is deterministic (same document → same ids), which is why a snapshot
opened in the Time Machine goes through the same migration and stays paired with
the live project.

**A device id number is never given twice** (`lib/node-ids.js`). `state.idSeq` keeps,
per prefix, the last number given (`{ prn: 9, pc: 35 }`, class `document`): `_nextNodeId`
gives a number above it and above every id in use, the load renumbering starts from it,
Undo never lowers it (`_restoreSnapshot` keeps the higher of before and after), and
the Time Machine raises it with the highest ids of the snapshots (`idTop` in the
snapshot index, filled in once for the older ones). Before 2.18.0 the next id was
"highest in use + 1": deleting the last printer (`prn8`) gave `prn8` to the next one,
and the Time Machine — which pairs then and now by id — showed the removed printer as
*changed*.

The server saves the main project with a temporary file, `fsync`, rename and `.bak`
fallback. ⚠️ **The temporary is named after the write, not after the process** — a name per
process meant every save of the same project inside one server shared one filename, and the
day any of that I/O became asynchronous two saves would have overwritten each other's
temporary before the rename, which being atomic would then have delivered a *valid* file
holding half of each. A unique name creates an obligation the fixed one did not have, so a
failed write removes its own temporary rather than leaving an orphan nobody collects.
And the fallback is **declared**: `readProjectFile(id)` says whether the
content came from the project file or from the last valid copy, and in the second case
whether the file was missing or unreadable. A GET reports it in a response header (never
in the body, which is the DTO the REST API v1 also serves) and the browser warns before
the older content can be saved back over the newer one; `loadProject(id)` stays the
plain one-value call for everything that has nobody to tell. The "one snapshot on Save every ten minutes" brake is per project (`createSaveBrake`, lib/snapshot-retention.js — the same
`SNAP_MIN_GAP_MS` the cap is computed from). The DCIM import route also puts one NAMED snapshot (never thinned) of the new
project, and its preview lists the projects already born from any of the same sites. The page lists the VLANs that have a colour, so the import
gives one to every VLAN the DCIM declares (`vlanPaletteColor`, lib/link-vlan-color.js — the palette the page uses too). The floor-plan image is a sidecar under `projects/assets/`; timeline and
snapshot history are separate files under `projects/history/<id>/`, written atomically
with `fsync` and pruned when a project is deleted. So is the **change journal** (`audit.json`; a line about a cable carries
`cable: "pidA|pidB"`, the two ends of the whole connection, which is what the History groups by),
which normally reaches the disk when the project is *saved*; the lines that record a **run**
rather than a change to the document (`RUN_ACTIONS` in `lib/audit-log.js`, today the Sync) are
sent at once to `PUT /api/projects/:id/history/audit`, like presence and observations — the
monitoring round is never saved by anyone, and with autosave off (the default) its lines died
with the page. The route accepts only those actions and merges with what is on disk
(`foldAudit`, a union without duplicates), so the same line arriving later with a save is not
doubled; a line that describes a change (a cable, a renewed IP) stays tied to the save. The browser JSON export is a portable
envelope, not a raw server backup: it redacts SNMP credentials and sanitizes backup
references before download, and the importer unwraps both this format and legacy state
files.

⚠️ **The project list is paid once per write, not once per read.** `listProjects()` used to
re-read and re-parse every project file on every call, synchronously, in the single server
process — and the per-site device counts on the multi-site map come out of that same call, so
the cost grew with the number of sites. Each row depends only on its own file, so rows are
kept and rebuilt when that file changes. ⭐ **Whether it changed is decided by the very two
facts `projectEtag` already trusts** to refuse a save when somebody has overwritten a project
underneath one in flight — last-written time to the millisecond, and size — read from one
place, so the weaker use can never disagree with the stronger one. `saveProject` drops its own
row directly, which covers the one case no signature can see (two writes in the same
millisecond at the same size), and the map is rebuilt each pass from the files that are
actually there rather than pruned, so a deleted project falls out by itself and the cache
cannot grow. Rows are handed out copied: a change of speed must not quietly change the
contract callers already had.

`renderAll()` (rAF-coalesced) rebuilds the rack chassis, floor, cables overlay and
the right panel. `renderProps()` dispatches by selection (`selType`/`selId`) to
`_renderNodeProps` / `_renderLinkProps` / `_renderPortProps` / `_renderFloorProps`.
At the tail of each rebuild it also refreshes the sub-header (`src/app-subbar.js`
`renderSubbar` → `#modern-subbar`: breadcrumb · active VLAN-filter chip · project
stats) — a bare-global typeof-guarded call, so no new `win.*` reference.

Floor nodes also carry a **presence overlay** derived from the last Drift report,
built on an **honest presence** model — *"no answer" is not "dead"*, so **red**
requires a signal a live host cannot suppress:
- **green** (no overlay) — any positive signal: SNMP answered, MAC in a switch FDB,
  an active DHCP lease, an ARP reply during the sweep, or the **router's neighbour
  tables** — the IPv4 ARP table (`ipNetToMediaTable`/`ipNetToPhysicalTable`, `snmpArp`)
  or the IPv6 Neighbor Discovery cache (`ipNetToPhysicalTable` IPv6 rows, `snmpNd`) —
  proving a device alive on a VLAN *behind* a router (green **across subnets**, no ping
  from the server needed; ND catches IPv6-only or ARP-aged hosts the ARP path misses).
  A positive signal always wins over any absence hint.
- **red** (`.node-absent`, bucket `macOrphan`) — only from `trustAbsentNodeIds`: a
  **local ARP-miss** (the `/api/reachability` sweep returns `absent:true` only for an
  IP on the server's own segment, by real netmask, that never appears in ARP after the
  ping) or a **switch access port down for ≥ N syncs** (the switch is authoritative on
  its own port's link; the down-streak is the anti-flap). Of these two, only the
  **local ARP-miss** needs the sweep, so it fires solely on **Verifica**; the
  **switch-port-down** signal needs no sweep, so a plain **Sync** *can* turn a node red
  once its down-streak matures (`portDownStreak` accumulates sync after sync). What a
  plain Sync never does is red a node that is merely **silent** — that stays grey.
- **grey** (`.node-unverified`, bucket `unverified`) — everything else: FDB ageing,
  host-filtered ICMP, a mute SNMP agent, a remote/unreached subnet. Honest "don't know".

**Virtual machines are not floor nodes and never reach those buckets.** A stopped VM is
not an anomaly, so `lib/vm-presence.js` reuses the *signals* of the same run (the sweep on
the vNIC IPv4s, its live ARP, the FDB and the routers' ARP/ND as memories) and not its
verdicts: it writes `vm.proof` with the nodes' proof vocabulary, next to the declared
`vm.state`. Answering is proof; silence is only "no answer"; the one absence that counts
is every address proved absent on the local wire, and then a table memory does not bring
the VM back. A contradiction with the declared state turns the VM's icon yellow
(`vmStateConflict`). Only "Follow VM state" (per project, off by default) lets the run
write `vm.state` — and only where it is empty or the run wrote it (`vm.stateAuto`).
`vm.proof` and `stateAuto` stay out of the portable export, like `node.proof`.

### Port state: shut by hand vs simply without link

`ifOperStatus` says whether a port has link; `ifAdminStatus` (IF-MIB `.7`, read since
2.9.2) says whether a person turned it off. The two are different facts — the first is
a symptom (device off, dead NIC, SFP pulled), the second a decision written on the
device — and the rack draws them apart *because* they are apart. A port in `shutdown`
keeps the near-black `--shut-color`: a decision asks nothing of anybody, and whoever
made it knows. No link across `DOWN_STREAK_N` verifies was amber (`--nolink-color`) until
08/12 and is now **plain grey, like any empty port** — the LED says only the physical state
(green · red · grey · near-black); an amber one read as a defect of the drawing, and a
port whose cable had gone stayed yellow for good. The warning moved to where the
documentation is at stake, the **cable**: a declared cable whose port is measured without
link is dashed and faded (`.cable-nolink`, set in `_renderCablesNow` only when the cable
carries no proof class of its own), and a deduced one is already `.cable-ghost`. The word
stays in the port's tooltip and panel chip. Everything unknown stays plain grey too — a
port nobody has measured is not a symptom. Neither of the two glows.

⚠️ (History.) The amber was deliberately **not** `#f5a623`, the interface's generic warning amber
(AI chips, verification rows, overridden fields). The port state that used to own the
other port amber — `idle` — is gone. It said
four different things depending on the layer reading it, nothing consulted it to decide
anything, and the same SNMP reading that produced it also started the down-streak that
turned it into the `no-link` amber three verifies later. A port switches, does not switch, or is
faulty; the two readings that had no colour (`testing`, `dormant`) survive as `operWait`,
a measurement printed in the port panel in the device's own words. The near-black of
`shutdown` is written **three times** — the CSS token plus the two exports, which build
files outside the browser where a token does not exist — which is this project's most
expensive shape of defect, here landing on a PDF handed to a customer with a port one
colour on screen and another on paper. Unifying is impossible (a `.css` cannot be
imported from Node), so the second house recipe applies:
`test/porta-senza-link-colore.test.js` compares the copies, checks that the exports paint
«no link» with the same grey as an inactive port, and that no amber token comes back.

The rule is `portShade()` in **`lib/port-state.js`**, read by both renderers (the
generated front panel and the vector skin), by the port Properties, by the PDF dossier
and by the draw.io export — one definition, because a drawing that colours the same
concept with rules of its own is this project's most expensive class of bug. Three
invariants live there: the field **absent means "not known"**, never "port is up"
(hence `=== true`); a status **declared by hand wins the drawing** (a measurement that
contradicts it surfaces in the Verify, not by overwriting the pixel); and the reading is
**forgotten** by `forgetPortMeasure()` as soon as the switch stops confirming it, so a
strong assertion cannot outlive its evidence. `portMeasured()` (`operUp != null ||
adminDown != null`) is the one definition of "a port that was read", shared with
`lib/drift-snapshot.js`; `status` is NOT a measure — the poll, a drawn cable, the cabling
editor and a DCIM import all write it — so a cable seeds "active" without overriding a
measured port, and removing the last cable never deletes a measured status. "Free but
active" (`portActiveFromRead` in `lib/spare-ports.js`, one function for the rack overlay and
the Dashboard) asks `operUp === true`, never `status`.

On the cable side a **declared** cable over a shut port becomes `declared-shut`
(bucket `diverged`, badge "Port shut", Drift category `shutCable`) — never `ghost`,
which means "inferred, and its evidence evaporated".

An **inferred** cable over a shut port is not a ghost either, and this is the subtle
part: the down-streak that feeds both the `no-link` shade and `ghostCable` counts
consecutive verifies without link — but a port in `shutdown` has no link *by decision*,
which is not an observation about the cable. `nextDownStreak()` therefore returns 0
while `adminDown === true` (the same choice already made for a mute device: if we
cannot observe, we do not accumulate), `applyPollResult` clears the streak on the
true→false transition so a reopened port must re-earn its `no-link` over N real
verifies, and `buildDriftReport` skips a cable whose end is shut regardless of a
streak stored by an older save. Without this, shutting a port for a few verifies
turned every inferred cable on it into a ghost — 35% opacity and a sparse dash, which
on screen reads as gone — and reopening the port jumped straight back to the no-link
shade, on a streak matured for the wrong reason.

The streak counts a **measurement**, not `port.status`. That field has three writers
with three meanings — the user drawing a cable, the DCIM import, the poll — and when
`ifOperStatus` does not arrive it keeps the *previous* value, so the series advanced on
an observation nobody had repeated. `operUp` is therefore written beside `adminDown` by
the poll alone, with the same three states (`true` link, `false` down, **absent** not
measured) and the same expiry — `forgetPortMeasure()` drops them together. Absent
covers both ways a reading fails to exist: the agent answers `unknown(4)`, which RFC
2863 defines as "cannot determine" and which used to come out amber, and the interface
simply not appearing in the walk, after which `applyPollResult` forgets the measurements
of every mapped port that walk did not cover. A project saved before 2.9.2 carries no
`operUp` and accumulates nothing until the first poll writes it, which is exactly what
is known about it.

### A port read live: counters, errors and state — never stored

Clicking a switch port opens, in its properties, a fold that asks the device *now*. The decision worth
remembering is that **none of it is stored.** Counters are cumulative since the device started and change every
second, so a figure saved with a Sync would look current without being; some twenty-five numbers per port would
also fatten the project JSON, need a class for the portable export and an expiry. Read on demand they tell the
truth of this moment and leave nothing behind — the same choice `/api/poll-power` makes for a UPS.

The path: `src/app-port-live.js` draws the fold and, when it is open, posts the node's credentials and the
port's `ifName` to `POST /api/poll-port` (admin only, like every SNMP route) → `pollPort` in `drivers/snmp.js`
finds the ifIndex **from the name** (ifName, then ifDescr; two interfaces with the same name are ambiguous and
are not guessed), reads about thirty-seven standard columns in groups of ten, waits about three seconds and reads
again → `lib/port-live.js` turns the two readings into what the panel shows (the lib entry in §2 lists its
rules). The rules the panel keeps on top of that:

- **a column the device does not publish is «not read», never zero** — and bytes with zero packets (measured on
  an ESXi vmnic) is also «not read», not a zero that lies;
- **amber means an error counter rose between the two readings**, nothing else: no threshold, and ordinary
  collisions never count;
- **it is not a monitor**: a redraw within 15 s of a reading does not repeat it; only opening the fold or
  *Refresh* does;
- **a reading belongs to a node, an address and an interface name — not to a port id.** `sw-1` exists in every
  project: the first version remembered by port id and showed one project's numbers on another's switch; the
  e2e flow caught it;
- a port never matched to an interface (no `ifName`) says to run a Sync instead of guessing, and a read-only
  account is told it needs an administrator instead of firing a request that would be refused.

What the MIBs give, measured read-only on 24/11/2026 on a real Zyxel GS1900-24 and nine lab devices (the lab is
virtual, so PoE and optical sensors are **not** proven on hardware): the IF-MIB core answers on 10 of 10;
EtherLike-MIB (`dot3Stats`: CRC, collisions, duplex) on 8 — not MikroTik, not pfSense; LLDP statistics on 6;
pause frames on 5; RMON `etherStats` on 4; PoE (RFC 3621: state, class, counters — the RFC has no per-port power)
on 2; MAU-MIB on 1; entity sensors (optical DOM) on none. The fold reads the first two families; the others are
known and unread.

**Order of the port panel, and the chevrons.** Top to bottom: *Add to LAG*, the description block (description,
interface address, status, speed, duplex), *VLAN* — a fold like the cable's, with a one-line preview when
closed — and the live reading last. Every properties panel that draws folds carries the expand-all / collapse-all
/ reset buttons in its header, all from `_propsToggleButtonsHtml` (a passive stage, which has no fold, has none);
`test/props-header-toggles.test.js` requires it.

### Device health: read at every Sync, kept outside the project, and the device speaks first

The Sync reads three more things from a network device and shows them without ever claiming more than the
device said: the state and the error, discard and FCS counters of every interface, the environmental sensors
(temperature, fans, power supplies, voltages), and the LLDP/CDP neighbours it reports.

The path: after the main read of every Sync, `pollHealthForNodes` in `src/app-health.js` asks each node that
answered and is a network type with an SNMP target (`_eligible`) → `POST /api/poll-health` (admin only, like
every SNMP route; the server keeps nothing) → `pollHealth` in `drivers/snmp.js` reads the interfaces, then the
sensors — first only the value column of ENTITY-SENSOR-MIB and the other four columns only if it has rows (on a
real Zyxel that took the pass from 16.7 s to 2.5 s) — → the client merges the reading into the saved one
(`healthFold` in `lib/health-store.js`) and sends the result with `PUT /api/projects/:id/history/health`. The
health counts the **ports**, like the rest of the application: the reader (`extractHealthIf`) drops the software
loopback by `ifType` 24 — read as one extra column that is never stored, so the on-disk format is unchanged — and
`pollHealthForNodes` drops, before the merge, the names the project keeps out of the port list: the node's
`serviceInterfaces` (kept or ignored) and its logical ports (`_nonPortNames`). A promoted port stays. The
neighbours come from the topology step the full Sync already runs: `src/app-neighbors.js` takes what
`store._topoNeighborsCache` holds (no extra read) and `neighborFold` keeps it in `neighbors.json`.

**Why none of it is in the project.** It is a measurement: it changes at every Sync and grows with the devices
(about 100 bytes per interface; a hundred 48-port switches would add about 460 KB, when the largest real project
measured at the time was 224 KB), and every save, snapshot and load would carry it. So it lives in the history sidecars
`history/<id>/health.json` and `neighbors.json`, behind the `historyStore` interface (`saveHealth` / `readHealth`
and `saveNeighbors` / `readNeighbors` are the only functions a database replaces; the rows are flat and scalar,
one interface per row). It is read lazily (`ensureHealthLoaded`) and never reaches `state`: no PUT of the
project, no snapshot, no export, no undo step. The one health fact saved with the project is the user's own
declaration, `state.healthThresholds` (class `document` in `lib/project-schema.js`).

**What the readings never do.**

- **Not read is not zero.** A column or a sensor the device does not publish is `null` / «not published», and the
  card says so; «all fine» is said only where the device itself says «ok». A scalar that answers 0 with no state
  (a MikroTik CHR answered 0 on a temperature it does not have) is not a measurement, and a sensor value of
  ±1000000000 is the standard's way of saying «no reading» (a recording of a real switch answers it on 29
  optical modules without light): both become «unavailable».
- **A difference is an interval between two readings**, «N errors between A and B» — not a rate, and with no
  threshold of the app's own: by default every rise shows. A restart, a counters-restart the device reports, or
  cleared counters give no difference instead of an invented one.
- **The device speaks first.** A sensor's severity is its own state or declared limits; only where it is silent
  does a threshold the user wrote apply, and it carries `severitySource: user_default` — the row's hover says
  who decided it. Vendor MIBs are only a fallback for the kinds the standard did not give, written as data
  (`HEALTH_SENSOR_FAMILIES`) and asked only of a device whose `sysObjectID` belongs to that vendor. What could
  not be verified from a source is not read: the Juniper FRU table, the MikroTik gauge table and power states,
  HP/Aruba, Cisco's threshold table.
- **Silence is not contradiction.** A neighbour is silent after three healthy reads without it; it never says a
  cable was removed. It shows only in the Verification (`neighborLost`), with the protocol, the OID and the
  date in its hover — there is no fold for it on the device.

**In the Verification** (`lib/drift-report.js`): `ifHealth`, `sensorWarn` and `neighborLost` are informational
(there is no document to correct and no threshold to cross); `sensorHealth` — a critical sensor — enters the
actionable queue and the banner stops reading «aligned». The overview keeps «sensors» as a read-and-shown-elsewhere
blind spot: it does not judge them.

**Tolerances.** `state.healthThresholds` is
`{ temperature: {warn, crit}, ifErrors: {min}, nodes: { <nodeId>: { temperature, ifErrors } } }`: the project's
defaults and, per device, an exception. Rules that live in `lib/health-store.js`, once:

- a device inherits **field by field** (`healthThresholdsFor`): its own warning with the project's critical is
  fine, and an empty field means «as the project»;
- **a value equal to the project's is not an exception** — the device keeps following the project if it changes
  (`healthThresholdsApply` drops it);
- `healthThresholdsApply(raw, scope, nodeId, fields, known)` is the **only definition of a change**: the panel's
  preview («SW-CORE changes: was in warning, becomes fine») and the write call the same function, so they cannot
  diverge; a project value of «errors from» is valid from 2, a device's from 1 («every rise»);
- the file is capped (5000 devices), a key such as `__proto__` is skipped, and the exceptions of a device that no
  longer exists are dropped at the next write.

Where they are set: the compact section of the project panel and the panel «Tolerance» that opens under a
warning row (`src/app-health.js`: `applyHealthTolerances`, `clearHealthTolerances`, `setHealthThreshold` — each
change is ONE undo step and writing the same value does not dirty the project), and the table window
(`src/app-tolerances.js`, shell `#tol-overlay`): one row per device with its reading, in two groups — *With their
own threshold* and *As the project* — with no checkbox and no status label: an own number has a blue border and its
own ↺ inside the field, and *Set for all (N)…* / *All back to the project* sit in the group header and act on the
rows the filters show. A row is patched **in place** and, when a change moves the device to the other group, the
same element is moved (a moved element loses the focus, so `_patchAll` gives it back to the field that had it).

Two traps this cost: the e2e flows share the client's health memory of the open project, so each flow that reads
health uses devices and addresses of its own (two readings with the same counters on the same device say «no
rise»); and a new section of an existing panel takes the class of its **sisters** (`props-primary` in the project
panel), not the one of a device card.

### Spanning-tree: a reading that is valid as a whole, or does not exist

`extractStp()` in `drivers/snmp.js` reads the BRIDGE-MIB `dot1dStp` subtree (RFC 4188) in
the same poll that reads everything else, as the **last** entry of the OID table: the
wall-clock cap sacrifices the tail first, and losing this one only means "not read". What it
reads is always the **default tree** — on Cisco PVST+ that is VLAN 1, with RSTP it is every
VLAN, with MSTP instance 0 — and the result says so (`scope: 'default'`) without naming a
VLAN or a mode, because nobody should guess them. The mode is a separate reading, and the scope
is narrowed only where that reading proves it (see *which spanning-tree* below). That is also why
two Cisco switches that each call themselves root on it are **not** in conflict: their
trunks may not carry VLAN 1 at all, so there is no tree for them to disagree about.

The result is a reading that holds as a whole or `null` ("not read" — the device may not be a
bridge, may have spanning-tree off, or may publish it somewhere else; none of that is known and
none of it is said). It was measured, not assumed: on the lab (10 November 2026) the standard
subtree gave a valid reading on 3 bridges out of 7. The others answered with a placeholder or
with nothing — a Zyxel with spanning-tree off returns the bridge id as a 19-character *text*
(`0/00:00:…`) and a root port that contradicts a zero cost; an Aruba CX OVA names a root that is
none of its own MAC addresses; a Cisco core whose trunks carry no VLAN 1 returns an empty
default tree while spanning-tree runs on the other VLANs. A placeholder read as data says false
things, so one rule failing discards the whole reading: the bridge id is 8 octets — or one of the text
forms real devices write, described below — with a non-null MAC; a zero cost and a zero root port come together or not at all (one exception, measured
and described below); and when the device
says it is the root, that MAC must be one of **its own** (the base address plus every
`ifPhysAddress`) — not the base address alone, which on the Cisco vIOS images is the same on three
different switches and is not the MAC they vote with. The timers in use (`MaxAge`, `HelloTime`,
`ForwardDelay`) must be positive when the device publishes them: on 15 November 2026 a Cisco virtual
wireless controller, which runs no spanning-tree, answered with itself as root, a zero cost, a zero root
port and a MAC that really is one of its own — everything the rules above can check — and the three timers
at zero, so it was the timers that gave it away. A timer that is not published is no objection. The priority comes with the 802.1t extended
system id folded in (32769 = 32768 + VLAN 1), so it is stored as two fields, `rootPriority` and
`rootSysId`; otherwise "priority different from the default" would fire on every Cisco.

Two things are written. `integration.stp` (a measure; the reading plus `at`, replaced by every
successful poll, left alone by a failed one and shown with its date) and `ports[pid].stpBlocked`
(`blocking` or `broken`, only for ports that have link — a port that is down is down, not
blocked). The second is the **fifth** measure `forgetPortMeasure()` drops with the others when the
switch stops confirming it, and every poll without a valid reading clears it: a mark on a port must
not outlive the evidence for it. A blocked Port-channel is not a port of the document (it lives in
`lags` and has no LED), so the card names it, and the driver writes its state on every **member** —
the membership is measured (`lagIfIndex`, from `ifStackTable` or LACP), not guessed — which are the
ports the rack draws. The state then travels as the member's own measure: it is written, expires and
exports like any other, and nothing matches ports by aggregate *name* across nodes (two switches that
each have a `Port-channel1` would contaminate each other, and a group renamed by hand would lose the
mark). "Blocked ports" is `null` — *not read*, never "none" — when the table cannot be trusted whole:
a port that has rows but no state (the walk was cut short; spanning-tree is last in the OID list, so
it is the first thing a time budget drops), a blocked port the bridge cannot name, or a blocked port
whose `ifOperStatus` was not read or reads `unknown(4)` (as for SNMP-M2, *not read* is not *down*).
"None" is said only of a table read in full.

It is **shown, not judged**. The switch's Properties get a card (the version — see below —, root or
"this device", priority, cost, root port, topology changes, blocked ports; "not read" for a declared
switch the poll could not read), the port panel gets a neutral chip, and the LED gets a thin diagonal line from corner to
corner — in CSS on the generated front panel and as a `<line>` on a vector skin, one drawing in two
renderers. It is deliberately not amber: on the ports amber already means "go and look", and a
blocked port is redundancy doing its job. The mark does not grow on hover the way the other LEDs
do: it has to stay still while someone reads the tooltip. Nothing reaches Verify or the Overview,
and `stp` stays in the Overview's list of things it does not look at — marked *elsewhere* (read and
shown in the card and on the rack), not "not modelled" — because judging needs what
the standard subtree cannot give — per-VLAN trees, port roles, MSTP regions — and a real capture of
each device.

The first real loop was built on the lab on 12 November 2026: two parallel cables between two
Cisco switches, both ports in VLAN 1, no portfast. The switch with the higher bridge id read
exactly what the CLI said — the other one as root at cost 4, one root port, one port blocking, the
topology-change counter up by one — and the poll created the two cables (`LLDP+MAC`) and reported
"one pair with two parallel cables, no LAG measured" instead of inventing an aggregate. Which of
the two cables is blocked is now readable from the port. A port that is down in the default tree
still reads `forwarding` on the vIOS, which is one more reason the reader only trusts a blocked
state on a port that has link.

The same pair of switches was then put in two other modes. In `rapid-pvst` the port the CLI calls
`Altn BLK` (discarding) is read as `blocking`, so the mark stays; the standard subtree carries no
RSTP version, so PVST+ and rapid-pvst cannot be told apart from it — the CLI was needed to know which
one was running (the Cisco reader described below now tells them apart). In MSTP the reader gets the default tree as instance 0 (system id 0) with the long
path-cost method (20000 where PVST+ said 4), and a bridge that is **not** the root but sits in the
root's region reads a cost of 0 *and* a root port, because its cost to the CIST root is external to
the region. The rule above would have thrown that reading away and silently emptied every non-root
switch of an MST region, so it has one exception: a zero cost with a root port is accepted only when
the root is none of the device's own MAC addresses **and** the port table agrees — the row of the root
port names the same root as the scalar. A Zyxel placeholder still fails on its bridge id, and a root
that is the device's own MAC together with a root port still contradicts itself. Only instance 0 is
read: a ring that lives in another MST instance is not seen, and "no blocked ports" is true of the
default tree only, exactly as with per-VLAN PVST+.

A different brand was put on the same ring the same day: an Aruba CX. With its spanning-tree off the
standard subtree answered with a placeholder — the "port enabled" column read disabled on every port
and the root was a priority-8 bridge id that is none of its own MAC addresses — and the reader
returned `null`, correctly. With it on (MSTP) the table agreed with the CLI line by line (root,
priority, root port, blocked port), and a second cable towards a Cisco gave the rack its first blocked
mark on another brand. Two limits came out of it, and they are written down rather than hidden:

- **Per-VLAN spanning-tree on the Aruba (RPVST) gives a mixture.** The scalars describe the VLAN that
  carries the ring, but the port table lists ports that are not in that VLAN, reports as `forwarding`
  a port the CLI calls Alternate Blocking, and the topology-change counter is not that VLAN's — so the
  reader says "no blocked ports" where there is one. A coherence rule that would tell the two apart was
  considered and dropped: the Aruba prints the root as the designated bridge even on its own designated
  ports, so the rule would have thrown away valid MSTP readings. The answer for per-VLAN
  implementations is a per-vendor reader: the Aruba one is described below (*Aruba CX: MSTP or RPVST*), tried
  on the lab on 2 December 2026.
- **Two parallel cables between an Aruba and a Cisco in `rapid-pvst` kept the Cisco port in an RSTP
  dispute.** The Cisco logged `Dispute!`, a proposal and an agreement every few seconds, and the
  topology-change counters rose about every 30 seconds. It stopped with one cable and did not stop when
  both sides ran the same family (MSTP or RPVST on the Aruba against `rapid-pvst`). A dispute means a
  designated port heard an inferior BPDU that also claims to be designated; what exactly the Aruba
  sends from its alternate port was not captured, so no cause is claimed. The card's topology-change
  counter is the signal that shows it — a value that keeps climbing on a switch whose ports have not
  moved.

#### Which spanning-tree: the version, and what it says about the scope

The reading above says *who* runs the tree; `extractStpMode()` says *which* spanning-tree the switch
speaks — classic STP (802.1D, 30–50 s to recover), RSTP (802.1w, seconds), MSTP (802.1s, several trees
for groups of VLANs) or a vendor mode (Cisco PVST+ and Rapid-PVST+, one tree per VLAN). It is written
apart, as `integration.stpMode = { mode, source }` (a measure, same life as `integration.stp`: replaced
by every successful poll, `null` included, left alone by a failed one), because it can exist when the
tree cannot be read: the Cisco core whose default tree is empty still says "PVST+".

It is a ladder, the same idea as SNMP::Info (the library behind Netdisco):

1. **The vendor's reader, where one exists.** It names the exact mode, the per-VLAN part included,
   which the standard cannot say. Like the HA cluster readers it is walked only when the enterprise of
   the `sysObjectID` is its own (`STP_MODE_READERS`, one scalar, its own short pass outside the `OID`
   table: everything in that table is walked by every agent), and it is written only from a real
   capture. Today there is one: Cisco `stpxSpanningTreeType` (CISCO-STP-EXTENSIONS-MIB,
   `1.3.6.1.4.1.9.9.82.1.6.1`), measured as 1 (`pvstPlus`) on three vIOS of the lab on 10 November
   2026, and as 4 (`mst`) and 5 (`rapidPvstPlus`) on 3 December; `mistp` and `mistpPvstPlus` come from
   the vendor's MIB and have not been seen on a device.
2. **The standard.** `dot1dStpVersion` (RSTP-MIB, RFC 4318, `dot1dStp.16`) is already inside the subtree
   the poll walks, so it costs no request. The RFC defines `stpCompatible(0)` and `rstp(2)` and leaves room
   for later versions; 3 is MSTP in the IEEE 802.1Q coding (`ieee8021SpanningTreeVersion mstp(3)`), the
   one SNMP::Info uses for Extreme — and the EXOS of the lab answered 3. It is trusted **only next to a
   valid tree reading**: the object's default value is `rstp`, so a switch with spanning-tree off can
   still say "RSTP" (placeholders have fooled the reader twice already: the Zyxel, the vWLC). A value
   outside the table, or one that is not an integer, is "not read", never a default — `bufToInt` would
   have turned an empty buffer into 0, which here means classic STP.

The vendor wins when it answers; when its walk did not arrive, the standard is used with its own
caution. What the version says about the **scope** of the tree reading lives in one pure file,
`lib/stp-mode.js`, which the switch card and the LED tooltip both read, so they cannot tell two
stories: Cisco PVST+ and Rapid-PVST+ narrow it to **VLAN 1** (the plain community reads VLAN 1 — Cisco
note 40367 — and on the lab PVST+ showed system id 1 in the root's priority, and rapid-pvst read the blocked
port of a ring that lived in VLAN 1 only), Cisco MST to
**instance 0 (CIST)** (system id 0 on the lab). The standard never narrows it: it names the protocol
family, not whether the device runs one tree per VLAN — SNMP::Info documents an Aruba CX that answers
"MSTP" (IEEE, value 3) even in RPVST — so with a standard reading the card still says *default tree*.

**Cisco, Rapid-PVST+ and MST: the blocked ports of every tree.** The plain community gives the port table
of VLAN 1 only. Measured on 3 December 2026 on three vIOS with a two-cable ring: in MST the console listed
7 ports in instance 0 and SNMP gave 2, so the card could say "none" without having looked at the others; a
switch that was not the root, with its root port outside VLAN 1, was not read at all; in Rapid-PVST+ a
block in another VLAN did not show. `stpxRSTPPortRoleTable` (`1.3.6.1.4.1.9.9.82.1.12.2.1.3`) holds the
role of every port in every tree, indexed by tree (the VLAN in Rapid-PVST+, the instance in MST) and
bridge port; the MIB instantiates it in those two modes only. It matched the console in both (MST: root
and alternate; Rapid-PVST+ VLAN 99: six ports of six). So there:

- blocked = the roles `alternate` and `backUp` of every tree, plus the ports a protection holds down
  (`stpxInconsistentState`, `stpxMstInconsistencyState`, root and loop inconsistency — written from the
  vendor's MIB: on the lab those tables were empty), plus anything blocked in the standard table;
  `stp.blockedTrees` (`vlan` | `instance`) says the list covers every tree;
- the root stays the VLAN 1 / instance 0 one. A `root` role confirms a root port the port table does not
  list; where the root cannot be read at all, the card says so (`rootUnread`) and still lists the blocks;
- a bridge port outside VLAN 1 has no `dot1dBasePortIfIndex`, so it has no name: it is shown by its
  spanning-tree number (the one after the dot in `Prio.Nbr`), never guessed to be an `ifIndex`, and no
  port on the rack is marked. A port blocked in an MST instance other than 0 is listed, not marked;
- if one of those subtrees did not arrive whole (`_runWalks` records the failed bases), the standard
  reading is all there is: in Rapid-PVST+ its scope says VLAN 1, in MST "none" is not said.

**No root published, a block declared.** A MikroTik CHR with RouterOS 7.8, measured the same day in a ring
with the two Cisco and the Extreme, publishes of `dot1dStp` the protocol version, the bridge priority and
the port table only: no root, root cost or root port (MikroTik's changelog adds them in 7.23). With RSTP
holding a port blocked it reported that state, and the card said "not read". Now, where the three root
scalars are **absent** and a port with link is blocking or broken, the reading is `{ rootUnread: true,
blocked }`: the card says the root is not read, lists the port and the rack marks it. With no blocked port
it stays "not read" — "none" cannot be claimed from so little — and a root that is published and not
credible (spanning-tree off, placeholders) still discards the reading. Such a reading does not vouch for
`dot1dStpVersion` either.

**The root port is a port number.** In the standard `dot1dStpRootPort` is also the index of the port row.
Public walks of three TP-Link JetStream models index the port tables from 49153 up and keep the number in
`dot1dStpPort` only, so "root port 28" was not found and the switch read as nothing. When the number is not
an index, the row whose `dot1dStpPort` says it **and** names the same root is taken; two candidates, or
none, and the reading stays "not read". Run on 168 walks of the same public corpus on 3 December 2026
(downloaded for the check, none in this repository), the change moved those three and no other.

It was then run on 31 real captures from the public LibreNMS test corpus (`tests/snmpsim`, GPL-3.0; downloaded
for the check only, nothing of them is in this repository), on 2 December 2026, when the lab was off. Six real Cisco
devices (Catalyst 2960X and 9400, a CT5760 controller, an IE3200, a Nexus 3064 and a stack captured with its VLAN
contexts) answer `stpxSpanningTreeType` = 5
(Rapid-PVST+), none of them publishes `dot1dStpVersion`, and in five of the six the root read on the plain
community carries system id 1 — VLAN 1, as the scope rule says. Cisco Small Business switches share Cisco's
enterprise number but not its spanning-tree MIB: the Cisco pass finds nothing and the standard answers (RSTP, MSTP),
which is why the vendor-first ladder falls back instead of stopping. A LANCOM access point answers version 0 with
the timers at zero: the tree is a placeholder, so the version is not read either. Aruba CX, Huawei VRP, TP-Link,
QTech and Edgecore publish no version ("not read"); the Aruba CX captures with spanning-tree off still fail on
their root, as on the lab.

**The bridge id as text.** Three brands write it as text — Zyxel GS1900 (`16384/BC:CF:…`, and `16384-BC.CF.…` in
the port table: one switch, two spellings), Ubiquiti EdgeSwitch (`32768/18:E8:…`), FS (sixteen hex digits) — and
they all used to be "not read". The reader now accepts exactly those forms, whole (a decimal priority up to 65535 and
six two-digit octets with one separator throughout, or sixteen hex digits), and compares two bridge ids by **value**,
not by bytes, so the port-table check of the MSTP exception holds across the two Zyxel spellings. It was measured on
a real switch the same evening: the GS1900-24 of the bench at home, with RSTP switched on by the user (firmware
V2.90). It is **not** the root: the ISP's router is, at priority 28672, on port 23 — nobody chose it. The switch
says its root cost is 0 although it is not the root (the real cost is 20000, one gigabit hop); with the root port's
row naming the same root, that is the MSTP exception's shape and the reading is kept as read, cost 0 included. The
version is published nowhere on it (no `dot1dStpVersion`, a 38-row private MIB, no IEEE MIB), so it stays "not read" —
and switching the same switch to MSTP changed nothing in what it publishes: the standard table read the same tree
(the CIST, rooted at the ISP router) and only the topology-change counter and its timer moved, so on this device RSTP
and MSTP cannot be told apart over SNMP at all.
On the corpus the two FS captures are now read. A base address written as text counts among the device's own MAC
addresses: without it, a root that spells its base address as text would pass the MSTP exception as a non-root
bridge naming itself as root.

**A root that declares a root port which does not exist.** The user then lowered the priority of the same GS1900 to
24576, and it became the root: the root is its own base address, the cost is 0 — and the root port reads **28**, a
port the bridge does not have (no row in the port table, no bridge-port → ifIndex entry; it says 28 with
spanning-tree off as well). The 48-port GS1900 of the corpus says 52 the same way, and the Ubiquiti EdgeSwitch says
2006143660. "I am the root" and "I have a root port" contradict each other only when that port exists, so the rule
now reads: cost 0, the root is one of my MAC addresses, the declared root port is on no table of the bridge, **and**
the port table confirms it — at least one port names me as both root and designated bridge, and none names another
root — then the device is the root and the number is ignored (it is never shown). A root port that exists still
discards the reading. On the corpus this reads the GS1900-48 and the EdgeSwitch as roots; no other reading changes.

**Aruba CX: MSTP or RPVST, and in RPVST a tree per VLAN.** The one place where the reader used to say something
false was an Aruba CX in RPVST: there the standard table is a mixture, and a port the console calls Alternate
Blocking reads `forwarding` (lab, 12 November 2026). Netdisco's Aruba CX class (SNMP::Info `Layer3/ArubaCX.pm`,
written against AOS-CX 10.16) documents the same thing independently — `dot1dStpPortState` keeps MSTP's last
values while the switch runs RPVST — and that `ieee8021SpanningTreeVersion` says MSTP in both modes. So the second
vendor reader (enterprise 47196) walks, in this order, the RPVST VLAN table and the per-VLAN-per-port state and role
columns of `ARUBAWIRED-RPVST-MIB` (`1.3.6.1.4.1.47196.4.1.1.3.5.1`, HPE 2020) and the CIST port role of
`IEEE8021-MSTP-MIB`, and tells the modes apart the way Netdisco does: a defined CIST role (root, alternate,
designated, backup) is **MSTP**, and the standard table — the CIST, which matched the console on the lab — is read
as before; role 6, outside the MIB, on every port with at least one port up, plus a VLAN with RPVST enabled, is
**RPVST**, and then the standard reading is replaced by a reading **per VLAN** (`scope: 'per-vlan'`): for each VLAN
with RPVST on, its root (MAC, priority, cost, root port as an ifIndex, topology changes), and the ports that do not
forward with their VLAN — blocking, or one of the guard states (BPDU guard, loop guard, native VLAN mismatch, root
guard) carried as `broken` with the reason. RPVST on some VLAN with a mode that cannot be told is "not read": the
standard table may be the stale one. A cut is visible from the order of the walk (a role without its state, a state
of a VLAN the VLAN table lacks, an enabled VLAN without rows ⇒ "blocked ports: not read"). A port blocked in several
VLANs carries the worst state and all its VLANs (`ports[pid].stpBlockedVlans`, a measure that goes with
`stpBlocked`), so the LED hint says "STP blocking · VLAN 99". AOS-CX reports a LAG as down while its members are up
(Netdisco), so an aggregate counts as up when a measured member is.

Written from the MIB and Netdisco's logic, then **tried on the lab's Aruba CX** (OVA, AOS-CX 10.14, 2 December 2026)
in four states, captured read-only: spanning-tree off → "not read"; RPVST without the loop → VLAN 99, root SW-CORE
behind 1/1/1 (cost 20003), nothing blocked; RPVST with the loop → 1/1/9 blocked on VLAN 99 while `dot1dStpPortState`
said `forwarding`; MSTP → this switch the root, every CIST role designated, two topology changes, matching the
console in the same minute. 10.14 behaved as Netdisco describes 10.16: role 6 on every port in RPVST,
`ieee8021SpanningTreeVersion` = 3 in both modes, and each mode leaves the other's table stale — in MSTP the RPVST
table still showed VLAN 99 enabled with SW-CORE as its root. Two things the capture corrected or added:

- **The root priority of the RPVST VLAN table is the bare priority** (32768 on VLAN 99, not 32867): the per-VLAN rows
  carry no system-id, unlike the standard bridge id.
- **The stale standard table is not always plausible.** On 12 November its scalars described VLAN 99 and the reading
  said "no blocked ports"; on 2 December, with RPVST turned on in a switch booted with spanning-tree off, they still
  held the boot values (`0008/00:00:e0:14:8e:e0`, cost 0, no root port), which the standard reading rejects — without
  the Aruba reader the card would have said "not read". No cause is claimed for the difference; either way the
  standard table does not describe RPVST, which is why it is replaced, not repaired.

The four captures are `.snmprec` snapshots in the local corpus (`test/fixtures/snmprec/aruba-cx-10.14-*`, out of git
like the rest of the corpus, see COMPATIBILITY.md), replayed with their `.expect.json`; the `cattura vera` tests of
`test/stp-mode.test.js` read them where they exist and declare themselves skipped elsewhere. The synthetic fixture
(`test/fixtures/stp-poll.js`) stays for what the lab did not produce: cut walks, guards, a blocked LAG, two VLANs.

Not read, on purpose, until a real capture exists: the HP/Aruba-OS switch (`hpicfBridgeRstpForceVersion`),
Huawei (`hwMstpForceVersion`), Juniper (`jnxMIMst…`) and Netgear (`agentStpForceVersion`) readers, the MST region
name and revision, port roles outside Aruba RPVST, and the
path-cost method (Cisco `stpxSpanningTreePathCostOperMode`; the standard `dot1dStpPathCostDefault` may
say the configured method while MST runs the long one).

### A site's position, and the geographic view

A site carries `geo: {lat, lng, source}` or `null` — two numbers or nothing, never "lat, 0". `parseCoordinate`
(lib/inter-site.js) is the ONE rule for a coordinate: point or comma, six decimals, ±90 and ±180, and an empty
field is not zero. `source` is how the point arrived (`manual`, `geocoded`, `map`, `dcim`); nobody writes it by itself.
The DCIM is the fourth way, and the same rule: `POST /api/integrations/dcim/sites-geo` (admin) reads
the NetBox sites the site's project records in `state.source.dcim.sites` and returns candidates — it
writes nothing; the panel lists them beside "Find"'s, and the point is yours to choose.

**"Find" proposes, you choose.** The browser never talks to a third party (`connect-src 'self'`, pinned by a
test): it POSTs the address to `/api/geocode`, admin only, and the server asks the geocoder (server/geocoder.js).
The geocoder is a polite guest: one request a second, answers kept for a day (capped), a User-Agent that names
only the product, redirects not followed, a deadline and a size cap, and every failure has a name
(`unreachable`, `upstream`, `upstream-busy`, `bad-response`, `too-fast`, `disabled`, `bad-query`); a failure is not
cached. The service is configurable (`INFRANET_GEOCODER_URL`) and can be switched off, in which case nothing is
ever sent. The address goes in the body, not the URL, so it does not reach an access log in front of the app.

**The view.** On screen it is a real map: Leaflet (vendored in `vendor/leaflet`, loaded only when the view opens) over
OpenStreetMap tiles, with `buildGeoMapModel` (lib/inter-site-geo-map.js) deciding what is drawn. In the dossier there
is no background to fetch: `buildInterSiteGeoLayout` (lib/inter-site-geo.js) places the sites in Web Mercator, with a
grid of round degrees and a scale bar checked against the great-circle distance between two cities, and
`buildInterSiteGeoMapSvg` draws it as vector on a declared white ground. The WAN chapter prints that page only when a
site has a point.

**The tiles are the server's, not the browser's.** `connect-src 'self'` and `img-src 'self'` stay as they are (pinned
by a test): the panel asks `/api/tiles/{z}/{x}/{y}.png` and `server/tiles.js` asks the provider. It is a polite guest —
at most two requests at once, one request for the same tile asked twice, a User-Agent that names only the product,
seven days on disk (300 MB cap, oldest out), a failure not repeated for a minute, an old tile served if the provider is
down — and it believes nothing it does not check: z/x/y are integers in range (so no path or address can be
injected), a response must be a 200 with a PNG signature, redirects are not followed, the body has a cap.
`INFRANET_TILES_URL` chooses the provider (or `off`); its attribution is shown by the map.

### A cluster read from the device, as evidence

High availability is declared by hand (`spec.haPeer`, `haRole`, `haGroupId`: `lib/ha-pair.js`), and the
declaration stays the law. What the poll can add is the device's own account of its cluster, kept next
to the declaration and never over it. There is no standard OID for "these are the members of my
cluster" — the VRRP-MIB describes groups of virtual addresses, not units — so each vendor publishes its
own table and the reader is per vendor, written only from a real capture. Today there is one, for the
FortiGate cluster (FGCP), measured on two FortiGate-VM 7.0.3 on 15 November 2026: read through the
cluster address, whose answer lists every unit.

The reader is chosen by the enterprise number in `sysObjectID`, which the base walk has already read,
and only then is the vendor table walked in a pass of its own: every other device pays nothing, which
matters because a family an agent does not implement is not "not found" but silent, two timeouts each.
Like the spanning-tree reading it holds as a whole or is `null` ("not read" — not "not in a cluster"):
an unknown mode, a standalone unit, a row without a valid serial number or a repeated one discards
everything, and the primary is named only when every row names the same serial and that serial is one
of the members read — never the first that happens to come. The result is `integration.cluster`
(`kind`, `mode`, `group`, `primarySerial`, and per member the serial, the name, `primary` and `inSync`
with `null` meaning unknown), a measurement with its date that the next successful poll replaces or
removes. It is the evidence from which a failover is told from a replaced unit, and from which a pair
can be *proposed* — which is not done yet.

The first use is the hardware-identity check of Verify. After a failover the cluster address answers
with the other unit's serial number, which used to read "device replaced" (actionable: RMA, theft, a
documentation error) and offered to rewrite the declared serial with the other unit's. Now, when the
cluster the device itself listed names **both** serials — the declared one and the one that answers —
the row is a *failover*: informative, grouped apart from the firmware-only rows, counted neither as
actionable nor as firmware, without an "adopt" action (adopting would put the wrong serial in the
document) and with the two names of the units if the cluster gave them. It holds only when the serial is
the **only** identity difference (a different model on top is a different story) and only with that proof:
no cluster reading, or a serial the cluster does not name, stays "device replaced" exactly as before. It
was seen on the lab on 15 November 2026, on the real cluster that had swapped its primary by itself.

The same row can also be explained by the **document**, for any brand and with no reader at all: when
you declared the pair (both sides name each other) or put the units in one cluster group, and you wrote
the serial number of the partner too, a serial that answers and is the partner's is the partner
answering. The snapshot carries each node's declared partners with their serials (`haPartners`; a pair
declared from one side only is not a declared pair, and a partner with no serial proves nothing), and the
report applies the same single-difference rule. When the device did list its cluster, that reading wins —
it is the device's word, not our deduction — and the row says which of the two proved it
(`failover.source`: `cluster` or `declared`). The rule lives once, in `lib/ha-pair.js`
(`explainSerialMismatch`), because three places ask the same question.

The third is the **second cable**. After a failover the cluster address answers with the other unit, so
everything read through it — the LLDP neighbours, the name, the IPv6 address — belongs to the other unit,
not to the node the document keeps on that address. On the lab (15 November 2026) that drew a second cable
on the same port, and from two causes at once: the other unit's LLDP table was credited to the node, **and**
the Sync wrote the other unit's hostname onto it, so two nodes carried the hostname "FGT-A" and a neighbour
announcing itself as "FGT-A" was attached to the wrong one (the right unit's own cable then read as
miscabled). The poll now asks `answeredByHaPartner` (`lib/ha-failover.js`) on the reading that has just
arrived: when the serial that answers is a member's of the same cluster — read from the device or declared —
the node's hostname and IPv6 are left alone, and the auto-link does not use that node's neighbours, FDB or
ARP for it. It needs the same proof as the failover row, the measurement must be confirmed by the last poll,
and a serial you locked is never contested. A replaced device (a serial no partner has) still keeps its own
readings, which is what you may decide to adopt. The inventory and the cluster stay written, since they are
the proof. Not done: the ports' state and VLANs read from the other unit still land on this node's ports —
the configuration is synchronised across the cluster, the operational state is not.

**What was already written is corrected too (9 December 2026).** Stopping the write was not enough: the lab
project still carried the hostname «FGT-A» on the node of FGT-B (and A's MAC addresses on B's ports), so the
switch's announcement of «FGT-A» kept matching B's node and the second cable came back at every Sync, even
after it was deleted by hand. `partnerResidue(node, explained, readHostname, readInterfaces)`
(`lib/ha-failover.js`, pure) says what to correct once `answeredByHaPartner` is proven: a hostname that is
not hand-written and equals the answering unit's name becomes the name the **cluster reading** gives to the
documented unit (the member with its serial) — or empty when the cluster does not say, never an invented
one — and `dropMacs` lists the MAC keys of the interfaces just read, which `applyPollResult` removes from
every port of the node. The stale cable itself is removed by a general rule, not an HA one:
`supersededNeighborLinks(links, fresh, portNodeId)` (`lib/correlate.js`, pure) drops an **auto** cable
declared by a neighbour (LLDP/CDP, or `INFERRED` from an announcement) when, in this Sync, one of its ports
received a neighbour-declared cable to a **different node** and the old one was not re-read by either end.
A port has one cable. It never touches hand-drawn cables, wireless links or MAC-deduced endpoint cables
(`lib/endpoint-cable.js` governs those), two fresh neighbours on one port do not contradict each other, and
a cable that is merely not re-read stays — silence is not a contradiction. `_autoDiscoverLinks` calls it right
after the candidates are applied, with the set of cables it wrote or re-read.

### A VLAN that was never declared

The SNMP reader used to close every interface with `vlan: f.vlan || 1`. A device that
publishes nothing about a port's VLAN — a Cisco vIOS answers neither `dot1qPvid` nor
`vmVlan`, measured — still produced a 1, and in the document that 1 was
indistinguishable from a measured one. Everything downstream treated it as a
measurement: `_getLinkVlan` returns the VLAN of an *active* port before it ever
consults the propagated one, so a VLAN declared by hand or propagated from upstream
could not prevail. It was not overruled, it was stepped over.

The field is now left **absent**, and the readers needed no change: they already fall
through to the propagated VLAN when it is missing. The client converter
`_snmpVlanToUi` had in fact documented this exact case for a long time and never got
the chance to apply it, because the driver handed it a 1 instead of nothing — two
layers holding opposite definitions of one value, with the lower one winning. When
reading these paths, the question to ask of any default is *who else believes this is
a measurement*.

Not inventing new ones turned out to be only half of it. `ports[pid].vlan` **is** the
measurement — the hand-written value lives in `vlanOvr` — but `_snmpVlanToUi` kept the
previous value whenever a poll had nothing to say about a port, which made every
invented 1 immortal: no later reading could remove it. It is forgotten now, on the same
ground `forgetPortMeasure` already forgets `adminDown`/`operUp` for ports a walk did not
cover. The two cases stay apart on purpose: here the walk *did* cover the port and the
device said nothing about its VLAN, which is stronger evidence than silence about the
port itself, so only this one drops the value.

The port description (`ifAlias` → `ports[pid].alias`) had the same two-layer shape, and
the same outcome. The reader wrote `alias: f.alias || ''`, folding *not read* and *read
empty* into one empty string, and `_snmpAliasToUi` answered that empty string with the
previous value — so a description removed on the switch never left the document, the
port panel, the PDF report or `lib/correlate.js`, which also resolves LLDP neighbours by
description. The reader now keeps three states on the wire (text · `''` read and empty ·
absent, not read), and the client drops the field in both of the last two cases: a
description the latest walk did not confirm is not a measurement any more. The price is
known and accepted — a walk truncated on that column costs the neighbour matching one
cycle — because matching on a stale description is the worse error. The hand-written
text lives in `desc`, a document field, and is never touched by a poll.

The third member of the family was not a fallback value but a **coincidence read as a
fact**: two or more LLDP/CDP adjacencies between the same pair of devices created an
inferred link aggregation, writing a `lldp-lag-…` group onto the four ports, forcing
`isTrunk` and filling the carried VLANs from the device's VLAN inventory. LLDP says
nothing about aggregation, and those same two parallel cables are equally the picture of
**spanning-tree redundancy** — one port forwarding, the other blocked with its link
still up, which is why the link state alone never separated the two cases. (Where a bridge
publishes a valid spanning-tree reading the blocked port is now visible — see above — but
only on the default tree, and that is not evidence about aggregation.) Aggregation, unlike
the guess, is measurable and already read (`ifStackTable`, IEEE 802.3ad member ports,
AttachedAggID → `ports[pid].lagId`), so the inference now fires only where one end
reports the aggregate, or a person declared it; that corroborated case still carries the
group across a peer whose SNMP is silent about LAGs, which is the reason the level
exists. A `lldp-lag-…` group is never evidence of itself — it is what this inference
writes — and one left behind by an earlier run is removed. What survives of the
observation is said, not written: the AutoLink diagnosis counts the parallel pairs it
refused to call a LAG.

⚠️ **The sequel is the part worth keeping: removing an invention does not install the
measure that replaces it.** On the bench the aggregation then disappeared completely,
because that measure never arrived from the Cisco switches. *Is this interface an
aggregator?* was asked in three places in `drivers/snmp.js` and answered differently: the
`ifStackTable` reader and the AttachedAggID cross-check demanded `ifType=161`, while the
final classification also accepted `53` (propVirtual) when the name was a bundle. IOS
declares `Port-channel` as 53, so the strictest answer won — the aggregator was listed in
`lags[]` and its members kept no `lagId`, a LAG with no members, which downstream is no LAG
at all. One predicate now answers for all three, and the name test is not a fourth copy of
the list: `lib/netnames.js` owns it. `53` on its own cannot be enough, because on that same
switch the SVIs are `53` too. Measured read-only over SNMP on the vIOS L2 bench:
`ifStackTable` is the only source those images offer — 802.3ad, CISCO-PAGP-MIB,
CISCO-LAG-MIB and the LLDP-EXT-DOT3 aggregation tables all answer zero rows. While the
inference was inventing, that hole was covered and nobody could see it.

The same repair made a second, smaller defect visible. The corroborated group was
registered before checking that any port would adopt it, so once both ends measured their
own bundle the LAG list kept a shell with no members — remade at every run, and therefore
impossible to delete by hand. It is now registered only where an endpoint is free to adopt
it, and an old shell is removed; only `lldp-lag-…` groups are touched, so nothing measured
or declared by hand can be lost that way.

### An id is a plate, not a fact

The Dashboard's LAG row read the ends of a group out of its KEY (`snmp-lag-<node>-<n>`,
`lldp-lag-<a>||<b>`), walking back from the last dash until a prefix matched a node id. It
worked for the two keys the app writes itself and for nothing else: a group a person
creates carries whatever id the app gave it, no node inside, so the end never resolved and
the row rendered with an EMPTY name. Six rows out of sixteen on the bench project, and the
list looked merely untidy rather than broken.

⭐ The ends are `ports[pid].lagGroup` — the one place they are a fact — so the glue now
passes `lagMembers` (group → the nodes owning a port in it) and the lib reads them from
there. A group with no member ports has no ends **because it is not a LAG**: it is a
leftover, and it says so (`noMembers`) instead of being given an end by inference. The
same move removed a third bucket that was hiding: a group made by hand is neither measured
nor derived but DECLARED, and it used to be counted among the derived ones.

### One notation, used as a filing system

Both detail lists divide into tabs, and the words are not new ones: `certaintyOf` maps the
`proof` and `linkstate` vocabularies onto the grades of `lib/certainty.js`, and the tab
label asks the notation for the word, so a tab and a pill can never disagree. For a cable
the proof state decides when a Verify has run — it is the more informed answer, and it is
where *contradicted* and the ghost live — and provenance decides otherwise; the tabs are
ordered by the notation's own reading order, from the most load-bearing sign to the least.
⚠️ Two consequences worth stating. The two verdict tabs are ABSENT without a Verify rather
than empty, because nobody can call a cable a ghost before looking at it. And the per-item
pill is gone from those lists: the tab already says that word, and saying it twice in one
row is the defect the single notation came to close — on the very surface that gave the
notation its vocabulary.

The cable list also stopped being a different population from its own row: it listed only
the inferred cables while the row counted all of them, so the row said 40 and the detail
opened on 15.

### What a cable is — and the eight places that used to answer

`_getLinkVlan` answers *what is the native VLAN of this link*, and that is correct; it is
also what `_getLinkTrunk` uses as the trunk native. The colour was asking it the wrong
question. On an access cable the native is the whole truth, but on a trunk it is one VLAN
among several and legitimately 1, so painting it says «VLAN 1» about a cable carrying four.

`lib/link-vlan-color.js` answers a different question — *what is this cable* — with four
outcomes, each saying one thing only:

| outcome | when | shown as |
|---|---|---|
| `vlan` | exactly one VLAN applies | that VLAN’s colour |
| `trunk` | it carries more than one | neutral + the carried VLANs as pills |
| `routed` | the port is declared L3, or measured as not being a port of the bridge: it routes | neutral, and the panel says why |
| `conflict` | both ends name a VLAN, with equal authority, and the two differ | neutral; the panel names both numbers, lists it among the cable’s problems at error level (`vlan-ends-disagree`, the access twin of `native-mismatch`), and the topology legend explains this second neutral |

⭐ The fourth does not describe the cable, it describes **us**: the document contradicts
itself, so there is no answer until somebody decides. The ladder used to take the first
end that spoke and paint its VLAN with `known: true` — a cable with 20 on one side and 30
on the other read «VLAN 20, set by hand», identical hex for hex to the case where the two
ends agree. On the wire an access link like that carries nothing: it was the only state in
which the drawing was *certain* and the network was broken. Falling through to the next
rung would have been worse still — the bottom rung is the site native, so a real
contradiction would have come out as a plausible number.

⚠️ Only between ends that hold the **same** authority, and only on access links. A PC does
not contradict a switch (it has no say — `lib/vlan-authority.js` already filters it out);
a declared value against a measured one is not a conflict but manual-first, and the place
to discuss those two is Verifica; and on a trunk `vlanOvr` is the *native*, whose
disagreement already has a name of its own (`native-mismatch`).

⭐ **A cable that switches always has a VLAN, so it always has a colour.** «VLAN not
declared» is not a state that exists in switching: every port of a bridge has a PVID, and
where nobody configured one that PVID is 1. Two claims, kept apart because they rest on
different things: the default PVID of 1 and the 1..4094 range are **standard** (`dot1qPvid`
carries `DEFVAL { 1 }` in RFC 4363, and the range is in the YANG IEEE publishes for
802.1Q-2022), while *VLAN 1 cannot be deleted* is a **multi-vendor fact** — EXOS ships a
«Default» VLAN with VID 1, Junos puts everything in access on the default, Aruba uses 1
untagged — and not a clause of 802.1Q. Measured on the bench, the Arista reports PVID 1 on
every untouched port and VLAN 1’s membership list contains exactly those: a list of members,
not a complement. So the last rung of the access ladder
is the **site native VLAN** (`state.nativeVlan`, 1 by default, declarable for a site whose
native sits elsewhere). It is deliberately last: one rung higher it would cover a real
answer with a plausible number. The provenance travels with the outcome and the panel
always prints it — the number alone would let a default pass for a reading.

⚠️ `routed` stays outside that floor, and it is the only case where a VLAN genuinely does
not exist: VLAN 1 is the floor of the *switching domain*, not of the universe. Three proofs
on three vendors, measured on the bench, and they are kept together because they close the
argument from both sides. Where nothing switches there is no floor: make a Cisco port routed
and the switch allocates it an internal VLAN from the extended range (1006–4094) rather than
putting it in 1, and the MikroTik edge router — no bridge ports, no VLAN table — has no VLAN 1
at all. Where something does switch the floor is really there, which is the Arista membership
list above. One of the three on its own reads as one vendor's behaviour; the set does not.

⭐ **On a trunk no VLAN wins.** Every rule for electing one was tried and each asserted
something untrue; the case that settles it is an interface doing management *and* VLAN 30 —
it has no answer, not a hard one. So a multi-VLAN trunk takes no colour, and the VLANs it
carries are shown together at equal weight. A trunk carrying exactly one VLAN keeps its
colour: there nothing is chosen, it is observed.

**Where that answer lives on screen.** All of it — the outcome, the port mode, the native
VLAN, the carried ones and the colour override — sits in one collapsible section of the
cable panel, the same `details.props-collapsible` every other section of the properties
panel uses, with the model's own verdict previewed in the head while it is closed. What
the section says once it does not say again: on a trunk the carried VLANs *are* the pills,
not a sentence repeating them, and the provenance line appears everywhere except a
multi-VLAN trunk — which asserts no VLAN at all, so it has no default that could pass for
a reading. The port **mode** is not in there at all: TRUNK/ACCESS is a property of the
link, so it stands with the badges that answer *what is this cable* — first among them,
before the state, the discovery protocol and the proof state.

⚠️ The VLAN field in that section is **editable, and writes an override onto the active
port**. It therefore carries only the *declaration*, empty when there is none, and shows
what applies as a placeholder. Pre-filling it with a fallback is the driver's «VLAN 1»
defect one layer up and in a worse place: there, one keystroke turns a stopgap into the
user's own assertion. A placeholder asserts nothing; a value does.

**A bundle's VLAN is declared once, and written to every member.** On real hardware a
Port-channel is configured once and the members inherit; members that disagree do not
aggregate at all, which is what `checkLagMembers` already warned about. The LAG row
therefore carries its own VLAN field, and `setLagVlan()` writes `vlanOvr` onto every port
of the group — an empty value clears them rather than writing 1, since «nothing declared»
and «declared VLAN 1» are different states. Writing it onto the members, rather than
holding it on the group, keeps two properties: no other layer has to learn what a LAG is,
and the coherence warning stays **reachable** if somebody later changes one port by hand.

⛔ The shortcut refused here is worth recording, because it looks elegant: letting an
undeclared member inherit from a sibling inside `propagateVlans()`. It would write a
number onto a port nobody declared — the defect this release exists to close — and it
would silence the one warning that catches a genuinely broken bundle. A test pins both
halves, including the fact that propagation does *not* inherit.

⚠️ **One VLAN means one in total, native included.** The count used to filter VLAN 1 out, so
a trunk with native 1 plus one tagged VLAN passed for «carrying a single VLAN» and took that
colour — while two VLANs cross that copper, since the native's untagged traffic goes over it
as well. Measured across the real projects: three cables, two of them access-point uplinks
carrying management untagged in VLAN 1 and the SSID tagged in 99. The filter was the common
practice («don't use VLAN 1») mistaken for a description of the wire. A known limit stays: a
VLAN 1 *pruned* from the trunk does not really cross and we count it anyway — but that error
leads to neutral, which asserts nothing, rather than to painting the wrong VLAN.

On an access cable one VLAN does apply, so the ladder looks for *which*: a hand-set value,
a measured one, the propagated one, a dot1Q sub-interface standing on the cabled port, then
the declared network of an end that has **exactly one cable** — its address can only be
talking about that cable. A multi-homed device’s address says nothing about *this* one.

⚠️ **Who may name the VLAN is not «an active device» but «one that switches VLANs»**
(`lib/vlan-authority.js`). *Active* is a property of the type — our own classification — and
says nothing about whether the device assigns VLANs. The discriminant is already in the
measurement and needs no vendor list: a device whose entire VLAN world is `[1]` has named
only the VLAN that exists when nothing is configured, so its `vlan=1` means *my port is
untagged*, not *this cable is in VLAN 1* — and it cannot be authoritative about a VLAN it
does not know. Measured on the bench: a wireless controller and an EXOS switch, both
answering on 10.10.99.x and therefore living in VLAN 99, published `vlan=1` with a VLAN
world of `[1]` and overruled the declared network. A device that does know other VLANs and
still says 1 is *choosing*, and keeps its authority.

⭐ **Where a VLAN stops is decided the way the hardware decides it**: a frame keeps its
identity until a VLAN-aware port reclassifies it. So «does this device classify VLANs?»
(`isVlanAware`, one definition read by the cable colour, the propagation and the port
panel) is not «is the type active»: an **unmanaged switch** is a plain 802.1D bridge —
forwards on MAC, no VLAN table, adds and strips no tags — and its whole inside is one
broadcast domain, so the VLAN arriving at its edge applies to every one of its sockets.
Before this, the VLAN reached its uplink port and died there. It is **declared** (`swMgmt`
in the Switch panel, a field that already existed and nothing read) and never inferred: a
managed switch nobody has polled looks identical, and guessing would push a VLAN through a
device that in fact keeps VLANs apart. Only `unmanaged` is transparent — a smart-managed
switch has VLANs and classifies like a managed one.

That untagged 1 is not thrown away, it is demoted: it sits **below** the declared sources,
as `untagged`, so a flat network — where 1 really is the only VLAN there is — still reads
VLAN 1, while a declared network wins wherever the two disagree. The same rule governs
propagation, or the discarded claim would cross the cable as `vlanProp` and win one rung
lower: a **passive** port still inherits an untagged VLAN (it has none of its own), an
**active** one inherits only a value that carries authority.

⚠️ **The VLAN legend's routed badge is a filter, and it shares `store._filterVlan`.**
It shows only when some cable actually falls there, reads «L3» (the same in both languages —
the full word opens its tooltip), and a click on it shows only routed cables, exactly as a
click on a VLAN badge shows only that VLAN's. It is a *value* of the VLAN filter rather than
a switch of its own because the two are mutually exclusive: asking for VLAN 30 and for the
cables that are in no VLAN at all is not a question. ⚠️ That makes `_filterVlan` a variable
that holds a number **or** the string `FILTER_ROUTED` (`src/app-popup.js`) — the comparisons
`_effPortVlan(pid) === store._filterVlan` therefore stay false, which is the right answer (no
port has "routed" as its VLAN), not a coincidence to lean on. Which cables are routed is not
recomputed for the filter: it comes from the same verdict that colours them. The other neutral
entry, a cable whose two ends disagree, stays read-only — a finding to close, not a view to
inhabit.

⚠️ **`routed` is consulted last, never first.** Owning an IP address is normal for any
host; it is the switch side that decides whether a cable is in a VLAN. Measured on the
bench: with the check placed first, a VyOS router and a wireless controller sitting on
access ports in VLAN 99 both came out as routed links. It only distinguishes *why* no VLAN
applies — a routed port is a fact with nothing missing, while a switched one always has a
VLAN — and the evidence is the standard address-to-interface table, of which only the IPv6
rows were previously kept.

⚠️ **«Routes» is measured as «is not a port of the bridge»**, which is what the word means;
owning an address is only an indication, since every host has one. The evidence is
`dot1dBasePortIfIndex` (BRIDGE-MIB), already walked to translate PVIDs. It is used
asymmetrically on purpose: being **in** the table is a veto — that port switches — while
being absent from it proves nothing, because a vIOS publishes the table for two ports out
of eight and another unit of the same image for none. So the two measurements keep their
own names, `ownsIp` and `bridges` (absent, not false, when the agent is silent), and
`isRoutedPort` composes them in one place.

⚠️ **But a port can also be DECLARED routed, and that comes before both measurements.**
Port mode (`state.ports[pid].mode`) has a third value beside `access` and `trunk`:
`routed`. It reaches the engine as `declaredRouted` on the paint end and is consulted at
rung 0 of `linkPaintVlan` — above `vlanOvr` too, because the two sentences are not about
the same thing: `vlanOvr` states the PVID of one port, `routed` states that this *cable*
carries no VLAN, and on a single wire the sentence about the wire decides the wire. On the
same port they cannot collide, since `setPortMode('routed')` deletes `vlanOvr` and
`trunkVlans` — a document must not hold two incompatible statements and let the reader
choose. It also beats the `bridges` veto: manual-first is not suspended when it is
convenient, so the declaration stands and the port panel says the two disagree. Without
this a project drawn by hand could never produce a routed cable at all: the wire between
two routers fell to the site-native floor and was painted VLAN 1, asserting that it
switches. ⚠️ It is not consulted on trunks — a trunk switches by definition — and the UI
does not offer L3 there. ⚠️ It is a third value of one field rather than a separate
switch, because two independent controls answering «what kind of port is this?» can
contradict each other and one field cannot.

The optional companion is `state.ports[pid].routedNet`: the `cidr` of one of the declared
networks (`ipam.prefixes[]`). It stores only the key — `prefixesOf` stays the authority on
prefixes — and it feeds the port column of the device's «Gateway L3 / SVI» section, which
previously said *which* network a device routes but never from where. ⚠️ Optional on
purpose: requiring it would block the half-drawn case, and the cable's colour depends on
the mode alone. ⚠️ The picker lists **every** declared network, `prefixesWithoutVlan` first
and the rest labelled with their VLAN. Restricting it to VLAN-less networks was the first
cut and it was wrong twice over: a real project declares five networks that all have a
VLAN, so the field came up empty and the mode looked broken; and the *measured* path calls
a port routed even when its address sits in a network that has a VLAN, so the declared path
would have refused to name what the measured one happily concludes. ⚠️ The `<select>`
carries `data-no-manual="1"`: `_enableManualValueInProps` appends a «Custom…» option to
every select in the panel, and this field is a **reference** — a typed CIDR would point at
nothing and would be a second place for a network to live. ⚠️ Never inferred, neither from the port's own
declared address (`ports[pid].ip` — an indication any NIC satisfies, the very reason the
measured field was renamed from `routed` to `ownsIp`) nor from the VLAN card's «routed by»,
which proves the device sits *inside* that VLAN, the opposite of what it looks like.

The glue `src/app-link-color.js` is the only translator from that outcome to a colour.
Before, eight sites computed it — `app.js` ×3, `topo-lines.js` ×2, `export.js` ×2, the
properties colour picker — and they had already diverged: the topology used the pair’s most
frequent VLAN while the rack used the native, so one cable could be two colours.
`test/link-color-unica-definizione.test.js` refuses a ninth: no file outside the owner may
index `vlanColors[…]` with a cable’s VLAN. Its three indexes (sub-interfaces by parent port,
cables per node, VLAN of a node’s IP) are rebuilt by `propagateVlans()` rather than by an
invalidation contract of their own — one lifecycle instead of two that drift.

Three sources fill part of the gap the invention used to paper over, all declared by
the device and none inferred: the **native VLAN of a Cisco trunk**
(`vlanTrunkPortNativeVlan`, zero meaning "no native frames" and treated as silence);
the **VLAN of a dot1Q sub-interface** (`cviRoutedVlanIfIndex`, whose index carries the
VLAN *and* the physical port, so it declares the parent too — the standard
`ifStackTable` still decides and the Cisco row only fills its gaps); and what an
**aggregate** declares to its member ports, which is looked up by the aggregate's
interface index rather than its logical id. That last lookup had used the logical id
since it was written, so the inheritance had never once run — invisible on images
that do not publish membership at all, which is most of them.

A sub-interface enters the document as a **logical port**: the same shape the NetBox
import already gives its logical interfaces, not a second model. It is not cablable,
takes no positional slot and stays out of cable resolution, but it carries the VLAN
and the address — on a router-on-a-stick that address is the one InfraNet is talking
through, and it used to be discarded along with the interface. Its identity is the
interface *name*, never the ifIndex: without `snmp-server ifindex persist` the indexes
are reshuffled on reboot and the port would split in two at the next verification.

### Measured hardware identity, and its age

`node.integration.inventory` is what ENTITY-MIB said about a device: make, model,
serial, firmware. It is a **measurement**, so it has an age — which nothing tracked
until 2.9.2. The field had two states ("there" / "not there") and was rewritten on
every poll with whatever arrived, `null` included, which cut both ways: a read that
carried no identity **erased** a good measurement taken months earlier, and whatever
survived was compared against the declared fields as if freshly read, producing
"device replaced" from a partial walk.

ENTITY-MIB is walked by index, and on many agents the chassis sits at a very high one
(on a GS1900-24, index 67,108,992, while a "Stack" entry sits at 64). A truncated walk
therefore leaves the accessory rows and the scorer crowns the survivor — so
`drivers/snmp.js` refuses to build an identity when nothing in the walk is a CHASSIS
(class 3) or a MODULE (class 9): classes 11 (stack) and 5 (slot) describe how a device
is organised, not what it is.

**The order of the SNMP walk is a decision, because the time budget cuts from the end.** `walkSession`
reads `sysName`, then the ENTITY-MIB (identity), then link-aggregation membership (`ifStackTable` and the
802.3ad tables, `LAG_BASES`), then everything else — the two early passes each get a third of the
remaining budget, so a family that stays mute cannot starve the ports. A device that does not implement a
family does not say "no such object": it stays silent, and each silent family costs several timeouts (a
Zyxel GS1900 spent ~22 s of a 30 s poll on the Cisco-only ones). What the 25 s cap then drops is whatever is last.
This was measured to be fragile, not assumed: on that switch, **adding one column to the common list**
moved the grouping of the concurrent requests and changed *what* was skipped (the 802.3ad tables, absent
in 6 reads of 6, were present in 6 of 6). So a read that not every device needs does not go in the
common list: it gets a pass of its own, gated on the evidence that it is needed — as for printers,
host resources, the HA readers and `ifName` (read only when an `ifDescr` is empty).

The other half of that cost is simply not paid. `sysObjectID` travels in the first wave with `sysName`, and
a base that lives under one vendor's enterprise number (`1.3.6.1.4.1.<PEN>.…`) is read only when the device's
enterprise is that one (`_baseApplies`). The rule is derived from the OID itself — no list of brands — so it
covers any proprietary family added later; standard MIBs have no owner and are always read. It rests on the
*absence of evidence against*: a missing `sysObjectID`, or one that is not enterprise-shaped, skips nothing.
This is the same gate Checkmk applies (`detect` on `sysObjectID`/`sysDescr` before any walk) and Observium
(a MIB list per OS); no tool surveyed caches silent OIDs. The same Zyxel went from 30.0 s to 7.6 s, with the
same number of values in every family. The neighbour crawl (CDP) is not filtered: other vendors do
implement the CDP MIB.

**`lib/identity-reconcile.js`** holds the rule, in three states: *reconfirmed* (this
poll measured it: `measuredAt`, no flag), *last known* (the poll succeeded but brought
no identity — the previous measurement is kept, marked `stale`, with its original
date), *never measured* (`null`). An inventory object carrying none of the four
identity fields is not a measurement at all, so it cannot displace one. Nothing is
touched on a **failed** poll: nothing was measured and nothing was contradicted.

The consequence is the point: whoever **accuses** asks `isConfirmedMeasure()` —
`lib/drift-snapshot.js` (`measuredIds` → the `identityDrift` bucket), `lib/overview.js`
(`_identity.mismatch`, the recovery lens) and `export.js` (`identityMismatch` in the
handover dossier), three engines that each carried their own copy of the comparison.
Whoever **informs** reads it regardless — the model to buy again, the firmware to
reflash, the Properties placeholders — with the panel saying "last known, not
reconfirmed" and the date, since a months-old model otherwise reads as freshly
measured.

**The lock.** Whoever accuses also asks `isIdentityLocked()`. Writing the model, the serial
number or the firmware by hand closes `modelManual` / `serialNumberManual` /
`firmwareVerManual` (`updateN`; emptying the field opens it again), and the three
comparisons above skip a locked field: a model typed with the commercial name used to be
reported as a replaced device on every scan. The Sync does not fill a locked field and
"Adopt" does not overwrite one. The padlock says who decides; the dot says where the value
comes from — two axes, and a field can hold both (locked, and confirmed by the device).
The price is stated: a locked serial no longer flags a real swap. Values typed before the
lock existed carry none, and are not guessed.

**Provenance (`lib/field-provenance.js`).** A reading that writes — or finds already
written — a field a person can also write marks it in `copiedFromRead`, and every write
by a person clears the mark (`updateN`, `updateP`, `setPortField`). The panels do not infer
from equality: they ask `fieldSource(rec, field, read)`, which says measured if the
current reading equals the value, or if the value is marked and the device is silent;
declared if it is not marked, or if the reading now says something else (the brand
excepted, since the OUI and the ENTITY-MIB spell a vendor differently). A registry
(`FIELD_PROVENANCE`) lists each such field with the mechanism that keeps the hands apart —
mark, lock, override slot, shadow, measure, id prefix, or a slot only the reading writes —
and guardians derived from the source (`test/field-provenance.test.js`) turn red when a
reading starts writing a field the registry does not know, or when a node is created from a
reading without marking it. The mark is a measure in the portable export
(`lib/project-schema.js`), so it does not travel; the lock flags are declarations, so they do.

Rack devices keep their SNMP LED instead of an overlay. The buckets cover documented
devices with an IP but no MAC too (`doc.ipOnly`), checked per-node rather than per-MAC.
The signals are assembled in `lib/drift-snapshot.js` (`buildSnmpSnapshot`: `presentNodeIds`,
`trustAbsentNodeIds`, `macAtIp`, `snmpArp`, `snmpNd`) and decided in `lib/drift-report.js`;
a stale DHCP lease is deliberately never a red signal (imported old files would mass-flag),
and `snmpNd` is presence-only (never IP-change, to avoid a cross-family false positive). An
**opt-in** setting (off by default, in the DHCP lease import panel) additionally annotates
a grey device whose DHCP lease is **released** (the device sent DHCPRELEASE) as "likely disconnected"
(`releasedMacs`) — a weak hint that stays grey, never red, and only from `released` state
(never from lease expiry).

**A MAC at an address the document knows is not an undocumented device** (2026-08-23).
The "undocumented" bucket matches observed MACs against documented ones, and infrastructure
has no documented MAC to match: a switch or a router exposes no device MAC over SNMP, so the
node is carried by its address alone and its signature can never meet a row of any forwarding
table. On the bench SW-CORE's switched interface was accused at every Verify — true in form,
wrong in substance, and impossible to close. `buildDocSnapshot` therefore also returns
**`knownIps`**: every address the document knows *and has no MAC for* — the management address
of a MAC-less node, plus the **declared gateways** of the plan, which are the other interfaces
of those same devices (curing only the first left the siblings accused). If ARP places an
observed MAC at one of them, it is that device's MAC and the finding is dropped; a multihomed
device needs only one of its live addresses to match. An address the document *does* have a MAC
for stays out: there a different MAC is a changed identity, and deserves a signal of its own.

### One question, one alphabet: how certainty is said

Looking at any row a person asks one question — *how much do I trust this?* — and until
2.11.3 the app answered it in **seven vocabularies**: `proof`, `linkstate`,
`temporal-confidence`, the Overview's `prov`, Discovery's `conf`, `status`, and the
presence classes. They were never synonyms, which is why the worst case was measurable: a
cable's Status row could mount **five** badges, three of them answering that one question
in three incompatible notations — a link-state word, a proof word, and a percentage that
contradicted both.

**`lib/certainty.js` unifies the ALPHABET, not the model.** The engines are not merged and
none of them changed: `provenance.js` is right that they keep legitimately different
half-lives — a declaration does not age, a measurement does, and at a rate that depends on
what was measured. What is shared is the sign a reader sees: six of them, ordered from the
most load-bearing to the least — `measured`, `declared`, `derived`, `contradicted`,
`undeclared`, `unread`. Four are not new: they are the provenance dots the Overview already
had and which never left that screen.

Three properties of that alphabet carry weight:

- **The two absences are separate signs, drawn identically.** `undeclared` is the absence of
  a *declaration*, `unread` the absence of a *reading*: symmetric to the two positive
  origins, and they ask different people to move — one asks you to write something, the
  other asks a probe to go and look. Collapsing them (as `prov:'none'` did) told the reader
  a value was missing without saying who had to act, and on the Overview's `verify` row the
  label *not declared* was plainly false, since no declaration was missing there. But the
  empty ring is the same for both: the word carries the meaning and the colour only confirms
  it — the rule `11-overview.css` had already written for itself.
- **A key that is not a certainty is DECLARED as such** (`NOT_A_CERTAINTY`), because silence
  would not distinguish "this is a different axis" from "somebody forgot to map it".
  `linkstate`'s `lag` says what a link *is* — the same axis as TRUNK/ACCESS — not how much
  it is trusted; Discovery's high/mid/low say how *strong* a guess is, and that score is an
  additive vote over heterogeneous signals that reaches «high» with no SNMP and no LLDP at
  all (NetBIOS 14 + SMB 20 + services 18 + hostname 12 + MAC 12 + ping 10 = 86), so grading
  it `measured` would pass a well-summed pile of clues off as a reading. The difference is
  qualitative, not quantitative — which `lib/linkstate.js` had already written about itself.
- **The grade carries no colour.** `.cty-<grade>` defines one ink and tint, border and dot
  are derived from it with `color-mix`, so a grade's colour exists in exactly one place. The
  Overview's non-certainty tags follow the same rule and share the same pill: one geometry,
  written once, so the panel cannot end up drawing one question in two shapes again.

`test/certainty.test.js` **derives** each engine's key set from that engine's own source
instead of listing it: the map necessarily enumerates, so the proof must not — a state added
to `proof.js` or `linkstate.js` and not mapped here turns the guard red rather than slipping
through as an unlabelled badge.

A derivation, though, is only as complete as the birth sites it reads, and `prov` has **two**:
the Overview writes a row's provenance as `prov:` and a list item's as `tag:` — same question,
same map, two fields. Reading only the first left `declaredNet` outside the alphabet — it is
`declared` spelled feminine, because the Italian label agrees with «subnet» — so the engine did
not recognise the word and the Overview kept drawing it with the retired badge, with every gate
green. The derivation reads both now, and the words of the second site that answer a *different*
question (no gateway, no reading, not answering, unverifiable, stale, dated, identity mismatch)
are declared in `NOT_A_CERTAINTY.prov` rather than left unmapped — which is what lets the
renderer ask the engine where the boundary is instead of keeping a list of its own.

---

## 5. Recipe: add a new device type

1. `src/app-types.js` — add an entry to `TYPES` (`name`, `icon`, `isRack`/`isFloor`,
   `ports`, flags).
2. `src/app-properties.js` (or the relevant `src/app-properties-*.js`) — add the
   device-specific `<details>` block inside the props renderer (the per-type `if` chain).
3. `netmapper.html` — add the palette `<div class="equip-item" data-type="...">`.
4. i18n — add the label keys (`dev.<type>`, plus any `f.*` field keys) to both
   `it` and `en` in `lib/i18n.js`; tag palette/header with `t(...)`/`data-i18n`.
5. Run `npm run check` + `npm run lint` + `npm test`; verify in the browser.

---

## 6. Rendering & overlays

Report overlays (Drift, Free ports, L3 map) follow one pattern: a `*EnsureOverlay()`
creates the modal **once**, a render function fills it on each open. Because the
shell is created once, **the title is given an `id` and refreshed on every render**
so language changes apply when reopened.

A11y for this dynamic `.drift-overlay` family is provided by the same outside
observer that covers the static tool modals (`src/app-modal-a11y.js`): overlays
appended to `document.body` are auto-registered, get `role="dialog"` /
`aria-modal` / `aria-labelledby` stamped once, and receive the shared focus-trap,
focus-restore and Escape handling (Esc closes the topmost dialog via its real X —
never acting on what's behind it; the base alert/confirm cancels on Esc). New
overlays only need the conventions: `.drift-overlay > .drift-modal > .drift-head`
with an X button and a `*-title` id.

**Golden rule for i18n / dynamic text:** elements that JS rewrites via
`innerHTML` / `textContent` / `.title` **ignore `data-i18n`** — translate them with
`t()` at the JS source, or the translation gets overwritten. See the PDF manual (i18n chapter).

### The card on a floor-plan device

Resting the pointer on a device of the floor plan opens `#floor-tip` (styles in `styles/08-topology.css`, `.ftip-*`, the family of
`#topo-tip`). The *model* is pure — `lib/floor-tip.js`: `farEnds` follows a cable through wall sockets and patch panels to the
device or switch port it really reaches (the socket in the middle is not where it ends), `floorTipModel` lists the rows. The glue —
`src/app-floor-tip.js` — reads the project, draws and places the card, and touches nothing: not the selection, not the document.

Rules worth keeping: a state is said **only when it was measured** (a Verification proof or an SNMP poll), as a word with its reason
and never the colour alone; a missing fact is not drawn; on a device with several ports the pointer on a port leaves that port's own
native hint and the card withdraws; the tile's own `title` is taken off while the card is its, and put back. The assigned user and the
OS logo (`osType`, `srvOs`, `tvOs`, `hvPlatform`) live in **`node.spec`**, not on the node: read them through `_nodeSpecView(n)`. The
first version read them from the node, its own tests passed with fixtures written the same way, and on a real project it showed
neither — a function that reads the user's data has to be tried at least once on a REAL project, not only on fixtures its author
wrote. Tests: `test/floor-tip.test.js` and `test/e2e/floor-tip-hover.test.js` (a real pointer).

---

## 7. Testing

- **Pure-lib tests** (`test/*.test.js`, `node --test`): the safety net for all
  logic. Fast, zero-dep. **7,314 tests** at the time of writing. Includes the AI assistant's **anti-leak guard**
  (`test/ai-context.test.js`): asserts no SNMP community / credential / secret-named
  field can ever reach the AI context (data-security paletto, build-failing). Also
  covers the previously-untested **auth surface** end-to-end (`test/auth-api.test.js`
  mounts `auth.register` on a throwaway Express app — real login/logout, RBAC,
  self-guards, last-admin protection, session-invalidation, login rate-limiter; plus
  `test/auth-store.test.js` for the user store and the corrupt-file guard) and the
  **panel-skin sanitizer** against a battery of `on*`/`<script>` bypass payloads
  (`test/panel-skin.test.js`).
- **Guards that sit on a boundary** (added after 2.11.12):
  `test/json-state-recovery.test.js` (one policy for every JSON state file: read from the
  `.bak`, never promote a broken file to it), `test/security-headers.test.js` (the policy
  the server actually sends — no `'unsafe-eval'` — plus the closures §8 claims) and
  `test/scan-targets.test.js` (an address that becomes traffic is read once and sent
  canonical; `child_process.execFile` is replaced by a spy *before* the modules load, so
  nothing leaves the machine). Two rules they taught. A probe written inside
  `page.evaluate()` cannot prove that a CSP blocks `eval`: DevTools suspends the block for
  the whole call, so the attempt runs in a `setTimeout` after it returns, is driven with
  real key and click events, and the probe is shown to see a red (the same page with
  `'unsafe-eval'` put back by hand must say *allowed*). And `npm run check` counts the files
  **git tracks**, so a new `.js` changes the number the README cites only once it is staged:
  run the suite after `git add`, not before.
- **Repository-shape guards** (added after 2.11.12, in `test/bridge-ratchet.test.js` and
  `test/bundle-architecture.test.js`): the two bridge ceilings are quoted **by name, never by value**
  in the notes of that test, ARCHITECTURE, README and CONTRIBUTING — the guard reads the real values
  from the two constants and refuses them anywhere else, because a ceiling that drops leaves every
  sentence carrying its number false and nothing notices; `esbuild` stays in `dependencies`, since the
  Docker image and `postinstall` build the bundle after the dev dependencies are gone; and the suite
  lives in `test/` only, with no file name repeated (two files were once both called
  `classify-golden.test.js`, and `node --test` finds `*.test.js` anywhere, so neither tree noticed).
- **Pinning a layer before it moves** (added after 2.11.12, `test/autolink-dct.test.js` for layer 5 and
  `test/autolink-endpoint-attach.test.js` for layer 4): `_autoDiscoverLinks` cannot be called in
  pieces, so the pin runs the whole function with a fake `fetch` that serves the topology and reads
  back the links it creates; only then does a layer leave for `lib/`. Each move was also checked
  against the old code taken from git (`git archive HEAD`, built on its own) on random inputs —
  20,000 for layer 5, 30,000 whole-function runs for layer 4 — and that comparison was shown to see deliberately broken variants, because an
  equivalence check that cannot fail proves nothing. ⚠️ **Random inputs are blind to what they
  do not generate**: for layer 4 the variant «prune at the end of the loop» showed 0 differences on
  600 scenarios until the generator was given one aimed at node order, and that case is what the
  pin ⑫ guards. A control that finds nothing says nothing about the interplay it never reaches.
- **A local SNMPv3 agent in the test** (added after 2.11.12, `test/snmp-v3-params.test.js`): net-snmp can be
  the *agent* too, so the session the driver builds from nothing but the project's text is run against one on
  127.0.0.1 — constants that exist do not prove a device would answer. The test also compares the project's
  protocol list with what net-snmp exposes (an upgrade that adds one turns it red) and renders both panels.
  ⚠️ Pick the combination where the difference shows: with SHA-256 or longer the two AES-256 variants coincide,
  so a test using only SHA-2 stays green with the wrong mapping; MD5, SHA-1 or SHA-224 tell them apart.
- **Golden-master render** (`test/golden-render.test.js`): snapshots the rendered
  `innerHTML` of every device's Properties panel + the 4 scopes + the generated
  rack render vs `test/golden/render-golden.json`, to catch unintended UI changes.
  **Active by default** as a gate (UI considered stable after the June 2026
  redesign): skip with `SKIP_GOLDEN=1`, refresh the baseline after a deliberate UI
  change with `UPDATE_GOLDEN=1 node --test test/golden-render.test.js`.
- **Invariant guards** — the tests that protect a *rule* rather than a behaviour.
  Each one is measured, monotonic (its ceiling may only fall) and, where it can
  be, **derived from the source rather than restating it**: a guard that lists
  what it checks goes green and blind the day the list grows.
  - **HTML escaping** (`tools/html-escape-scan.js` + `test/html-escaping.test.js`).
    The app builds its UI with template literals and `innerHTML`, so nothing
    escapes for us; the scanner tries to *prove* every `${…}` in an HTML template
    safe and ratchets the residue per file. Its own fixtures pin the behaviour in
    both directions, which matters because a scanner that breaks permissively
    stays green forever. Two blind spots were closed on 2026-08-31: it did not
    descend into **nested templates** (a value one level deep was invisible and
    uncounted) and it did not skip **comments** inside an expression (one
    apostrophe in an Italian `//` opened a string and swallowed the rest).
    Interpolations actually examined went 3810 → 4922 on the same sources.
  - **Type scale** (`test/type-scale-ratchet.test.js`): a hard zero on
    declarations that rewrite a token's own value by hand, plus a ratchet on the
    remaining off-scale sizes. The forbidden literals are read out of
    `styles/01-tokens.css`, never listed.
  - **Badge contrast** (`test/badge-ink.test.js`): every solid badge colour, read
    from the colour tables in the source, must reach WCAG AA with the ink
    `badgeInk()` picks for it.
  - **Bridge ratchets** (`test/bridge-ratchet.test.js`): `MAX_WIN_REFS` and
    `MAX_INLINE_HANDLERS`, see §10.
- **Smoke E2E** (`test/smoke-app.test.js` + `tools/smoke-dom-stub.js`): loads the
  whole app into `node:vm` with a stubbed DOM and exercises `renderAll`/`renderProps`
  to catch crashes (missing globals, wrong script order). It does **not** verify
  visual fidelity.
- **Headless E2E** (`test/e2e/critical-flows.test.js` + `test/e2e/helpers/server.js`):
  drives the app in a **real Chrome** (Playwright on the system browser via
  `channel:'chrome'` — no Chromium download) bypassing login with
  `INFRANET_DEV_NO_AUTH=1`. It spawns an isolated server (`INFRANET_PROJECTS_DIR`/
  `INFRANET_SKINS_DIR` → temp dir, so it never touches real data) and exercises the
  critical flows on the real DOM/JS: bundle load with zero JS errors, cable routing
  (`getCablePath` direction-true + TIA-568 pass-through verdicts), VLAN propagation
  AP→client over wireless, BSS re-association, and a real pointer click → selection →
  Properties panel. Removes the "not reproducible in browser" blind spot the DOM
  stub can't cover. **Off by default** (needs Chrome + a server spawn): run with
  `RUN_E2E=1 npm run e2e`. `npm test` reports it as skipped.
- **Touch E2E** (`test/e2e/touch.test.js`, same helpers, run by the same `npm run e2e`): a Chrome
  context with `hasTouch` (real `(pointer: coarse)` and `(hover: none)`) and **synthetic fingers**
  through CDP `Input.dispatchTouchEvent` — pan, tap vs. jitter, pinch (zoom, fixed focal point, limits),
  resuming a pinch, rack, dividers, `pointercancel`, and the mouse left unchanged. To lift ONE finger
  send `touchEnd` with that point; a `touchMove` with a single point does not lift anything.
  It lives in its own file so the flow count quoted in the README stays that of `critical-flows`.
- **Viewer E2E** (`test/e2e/viewer-panel.test.js`, same helpers). The e2e server has the login off, so the viewer role is made to
  arrive by answering `/api/auth/me`. Two flows: the properties panel in every kind of selection (nothing writable, only the
  navigation buttons alive, the lock back after a redraw, the guard alone with a locked field and a locked Delete forced open), and
  the floor plan and the rack, where **every gesture runs twice on the same bench** — as an administrator the state MUST change
  (otherwise the gesture was wrong and the test proves nothing) and as a viewer it must not. It measures the project's STATE, not
  the "modified" signal, which is silent for a viewer. A unit test (`test/viewer-lock.test.js`) pins the rule and requires every
  `data-act` of `netmapper.html` to be classified as writing or not.
- Time Machine, History and Guide (`test/e2e/time-machine-flows.test.js`, eleven flows): the bar (closed at first, opens, the **wheel** changes the window from a year to
  15 minutes, Shift + wheel and dragging scroll it, the choice is remembered); the **past** (a click on a snapshot shows it, no gesture
  changes it, and the project on the server is NOT touched — not by Ctrl+S, not by the button, not by an **autosave that was already
  armed** and fires while the past is on screen, which is the only road the inner guard of `saveProject` closes; going back to now gives
  the live state back with its unsaved edits); restoring from the banner (the safety point photographs the live state, not the past);
  switching project while in the past; the topology of the cables seen in the past (and its network refresh not starting); the lanes
  measured (no text or mark touches another, in two widths and two languages; the bar aligned to the map, the rack untouched, the bar
  hidden when the map is too narrow); **the detail of the changes** (the comparison field by field; the **Changes tab** of the right panel with its count; "Show on the map" that keeps
  you in the tab; a click on a field that opens the Properties panel with that field in view and a flash — a device, a port, a cable; the card in the
  properties panel; the hint on the device; "completed by Sync" apart; no credential anywhere; the strip and the header measured at two widths:
  nothing touches a button, the legend sits in the Time Machine header and is never cut, icons only when the map column is narrow);
  **the History trash** (the three lists emptied with a confirmation that says the numbers, Cancel leaves everything, one trace line stamped by
  the server, the bar re-reads, no trash in the past, none for a viewer, and the DELETE refused to non-admins); **the Guide tab** (a complete tab, label always
  visible even with five tabs; it opens on the topic of the panel you come from — general at start, Rack, Device, Port or Cable by what is selected in Properties, Assistant —
  the row of topics changes it with the focus kept, the chapter button opens the manual at its page in the page language, "Close the guide" goes back to the tab you came from); no bar for a viewer. The history is seeded on disk with
  the dates wanted (the server helper returns `projectsDir`; `avvia({ fotografie })` takes a snapshot of its own). Each guard was proved by removing it: ten mutants, all killed — among them Undo and Redo alone, which only a check after EACH key can see (pressed as a pair they undo each other and the final state looks untouched). The detail of the changes has thirteen more, all killed: a reading fill taken for a change, a credential in the detail, the lock flags counted, the list covering LIVE, no card, no hint, the first Esc leaving the past, the list surviving the exit, the strip never compact.
- Which files `npm run e2e` runs: `critical-flows`, `touch`, `xss-fuzz` and `time-machine`. The others (`device-type-list`, `discover-ranges`,
  `fiberdrawer-composer`, `floor-tip-hover`, `viewer-panel`) are run by name: `RUN_E2E=1 node --test test/e2e/<file>.test.js`.
- `test/smoke-ui.test.js` still asserts UX markers in the rendered HTML inside the
  DOM stub. For *manual* visual inspection in dev, `INFRANET_DEV_NO_AUTH=1` (see
  auth.js) lets the preview tooling reach the UI without a login — off by default,
  localhost-only, never for production.

Commands: `npm run check` (syntax), `npm run lint` (ESLint gate), `npm test` (all
tests), `npm run typecheck` (tsc JSDoc), `RUN_E2E=1 npm run e2e` (headless browser
E2E), `npm start` (server on `http://localhost:8421`). CI runs all of them.

---

## 8. Security model (summary)

bcrypt-hashed passwords (cost 12), server-side sessions (httpOnly, sameSite=strict;
`secure` behind a TLS proxy via `INFRANET_TRUST_PROXY=1`), a rate-limited login,
admin/technician/viewer roles, and **scan/poll routes gated to admin**. Sign-in has two optional layers on top of the password: a **TOTP second factor** (`server/totp.js`, `server/mfa.js` — a signed five-minute ticket instead of a session until the code is right, replay-proof by time step, recovery codes kept as hashes) and **OpenID Connect** (`server/oidc.js` — the ID token is verified here, RS256/ES256 only, `none` and HMAC refused; the flow state lives on the server for one use; an account is `(issuer, sub)`, never a name, and a role the provider changes ends the old sessions). Protected actions are gated by `requireCap` over the permissions registry (`lib/permissions.js`) with the administrator's table on top (`lib/permissions-overrides.js`): default-deny, the admin column fixed, a technician only on assigned projects. A viewer's page is read-only as well, not only the server (see *The viewer role* in §9); a technician writes the inventory of the projects assigned to them and nothing else (see *The technician role* in §9). `execFile` is always
called with an argument array (no shell → no injection). The session secret and the
first-run admin password are generated with a **CSPRNG** (`crypto.randomBytes` /
`crypto.randomInt`), never `Math.random`. Every `projectId` reaching the filesystem
is coerced to a positive integer (no path traversal). The user store is written
**atomically** (temp + fsync + rename, with a `.bak`, via `atomicWriteFile`); a
present-but-corrupt `users.json` recovers from the `.bak` and, failing that, **halts
startup** instead of regenerating a default admin over existing accounts. The same
atomic write (owner-only `0o600` where a secret is involved) protects
`api-tokens.json`, `data/ai-config.json` and the shared skin SVGs. **One policy for
every JSON state file**, in one place (`readJsonWithBak` in `server/projects-store.js`):
a file that is *present but unreadable* is read from its `.bak`; one that is *absent*
stays absent (deleting a config by hand is a decision, and a revived API key would be a
surprise); and a `.json` that no longer parses is **never copied over the `.bak`** — a copy
of a broken file is not a copy. Before this, the organisation, the AI and DCIM configs, the
API tokens and the skin index answered "empty" or "defaults" and the next save destroyed
the only good copy. **Uploaded skin
SVGs are sanitized** (regex on the server, a real DOM parse on the client for both
preview and rack) so an event handler / `<script>` in a shared skin-pack cannot run
in another user's Properties panel. **Every value interpolated into HTML goes
through an escaper** — an invariant, not a habit, because the UI is built with
template literals and `innerHTML` and the input is not only the operator's
keyboard: `sysName`, `sysDescr`, DHCP lease hostnames, HTTP titles and LLDP
neighbour names arrive from the devices, i.e. from anyone on the network being
documented. It rests on more than a thousand hand-written escaper calls, so it is
held up by a static guard rather than by discipline (`tools/html-escape-scan.js`,
§7), which proves what it can and ratchets the rest per file. **Login runs a constant bcrypt compare** (dummy
hash for unknown usernames) to deny user-enumeration by timing, and a **global
Express error handler** returns JSON — never an HTML stack trace — for
malformed/oversized bodies or thrown route errors. The data
surfaces — AI context, REST DTOs, exports — are **allowlist-only**: secrets are
structurally excluded and a build-failing guard test enforces it. (The PDF
report's per-device asset register is built from the same `nodeToDevice` DTO
(minus structural cabling — wall ports and electrical panels are not IT assets —
via `isStructuralCabling`), so no SNMP community or credential can reach the
exported document; report chrome is
localized it/en server-side while device data is emitted verbatim.) Binds to
`127.0.0.1`. Every response carries **baseline security headers** — a `Content-Security-Policy`
(self-hosted assets: `default-src 'self'`, `object-src 'none'`, `base-uri 'self'`,
`frame-ancestors 'none'`; inline kept, since the UI needs it — but **never `'unsafe-eval'`**:
no frontend code compiles strings, and `test/security-headers.test.js` (the policy actually sent) and
the `no-eval`/`no-new-func` rules in `eslint.config.js` (browser sources) keep it that way),
`nosniff`, `X-Frame-Options: DENY`,
`Referrer-Policy: no-referrer`. `GET /api/projects/:id` **redacts SNMP secrets** (community + v3
passphrases) for a non-admin reader (viewers can't save → loss-free; a technician can, and the merge in `server/technician-inventory.js` gives the original secrets back), and the
`INFRANET_DEV_NO_AUTH` bypass is **fail-closed** (honoured only on a loopback bind, non-production).
`users.json`,
`.session-secret`, `api-tokens.json`, `data/ai-config.json`, `projects/` are
git-ignored. A 2026-06 AppSec audit found **no critical issues**; a
2026-07 follow-up (again no critical) closed the remaining highs (panel-skin XSS, auth
test coverage, project-list robustness); a third **2026-07-21 six-domain audit** (zero
critical, avg 7.8/10) closed 8 highs (all ② no-invention) + 15 mediums, the SNMP layer
live-verified on real hardware. Two **2026-09 smoke passes** — the code and the live app,
then the surfaces the first pass had not touched — moved six trust boundaries, all shipped
in 2.11.4: a **management URL** is scheme-checked when the link is built *and* when it is
opened, and stripped of credentials in every form it can be written in (including without a
scheme) before it reaches a DTO, the Ansible inventory or the AI context; **session
revocation survives a new login** (a per-user epoch) and signing in regenerates the session
id; login throttling is keyed by address *and* account, so one shared proxy address cannot
lock out everyone; every `/api/*` answer is `Cache-Control: no-store`; a **saved integration
secret travels only to the origin it was saved for**, and an AI key from the environment can
be pinned to an endpoint the interface cannot change; the **LLDP/CDP crawl stays in internal
address space** unless a person declares otherwise, because a neighbour address is declared
by the device being questioned and not by us; and the **PDF export** accepts only validated
inline images, bounds its text fitting (it was quadratic) and always answers, whatever
stalls. A written document is checked before it replaces one — a project `state` must be an
object, a snapshot id must be numeric. The **container runs non-root** with every secret on
the data volume rather than in an image layer. The whole surface — including the auth flow — is covered
by regression tests (`test/ai-context.test.js`,
`test/ai-route-security.test.js`, `test/auth-api.test.js`, `test/panel-skin.test.js`, `test/security-hardening.test.js`). Do **not** expose the instance to the public
internet — it is a network scanner with command execution; the right access model
is VPN/LAN.

**2.11.17 — identifiers, numbers, bursts, files.** Four more boundaries, each with its guard.
*An id is a name* (`lib/id-safety.js`): the UI interpolates ids as attribute values, so a
project from a file or the API with `"><img onerror=…>` in a rack or cable id ran script in
whoever opened it. Ids are letters, digits and `_ . : @ + # -`; `_migrateState` repairs a
loaded project (and every reference to the renamed id), the project and snapshot routes repair
what they receive (the save is never refused — one field is not worth the project — and the
count travels back in `X-InfraNet-Sanitized`, which the client turns into a notice), and the
numbers of the model (`ports`, `rackU`, `x`, `integration.port`…) come back numbers or vanish.
The output escapes anyway: `test/e2e/xss-fuzz.test.js` puts a payload in every numeric leaf and
every id, loads it, then writes it *straight into the live state* (past the loader) and opens
every panel — both phases must run nothing. *A burst of logins* (`lib/concurrency-gate.js`): a
password check is ~340 ms of CPU in a one-thread process and the per-IP limit counts an
address's budget, not how many arrive together, so at most `INFRANET_LOGIN_CONCURRENCY` (2) run
and `INFRANET_LOGIN_QUEUE` (8) wait; the rest get a 503 with `Retry-After` at once. *The AI
assistant*: the endpoint is an http(s) URL with no credentials in it, the path is appended
before the query, the key is a header-safe string and is redacted from any provider error
before it is quoted, only an admin sees the endpoint, and the conversation and the browser's
live facts have caps. *Files that hold credentials* — projects (the devices' SNMP credentials),
their `.bak` and history, `users.json`, `api-tokens.json` — are `0600` (`INFRANET_FILE_MODE`
widens it to the group, never to others), the `.bak` is tightened separately because it is a
copy of the file *before*, and existing files are tightened at startup.

---

## 9. Gotchas / conventions

- **Script order matters** (`netmapper.html`): a global used before it is defined
  breaks silently. `lib/i18n.js` loads first so `t()` is available everywhere.
- **Shadowing:** some functions use a local `const t` (e.g. `rep.totals`). The
  global i18n `t()` is shadowed there — rename the local (e.g. `tot`) before using
  `t()`.
- **An interface name is matched through `lib/netnames.js`, never compared raw.**
  `_ifNameMeta` normalises on three levels — exact, compact, vendor-neutral — so
  `Gi1/1` and `GigabitEthernet1/1` are one interface, and a numeric fallback catches
  the agents that announce a bare `1` for a port whose description is `EXOS-VM Port 1`.
  Two shapes are worth knowing: the generic noun trailing a name (*Port*, *Interface*)
  is decoration and is ignored **only** when testing the management family, so
  `Management Port` is `mgmt` while `Port 1` stays the physical port 1; and an
  interface whose name *begins* with `virtual` is not a port you can cable, which is
  how a wireless controller publishing `Virtual Interface` beside its real port —
  same ifType, same MAC — stopped being counted as a two-port device. Getting that
  count wrong is not cosmetic: a neighbour announced on a multi-port device has its
  far end deduced rather than known, and the link is downgraded to an inference.
  The short Linux tunnel names (`sit`, `tun`, `tap`, `gre`, `wg`) are virtual only when
  **no letter follows**: they are also how words begin, and a connected port called
  `SITE-LAN` used to vanish.
- **What a device can do beats what it is called.** `probe` sends one extra GETNEXT for the
  Printer-MIB and the UPS-MIB **battery** group, and the answer travels on the discovery row
  (`functions`). The battery group, not the whole UPS-MIB: a router publishes input and output
  line counts without being a UPS. On a general-purpose agent (net-snmp, Windows) the same
  table is only a hint — it may be a server watching a UPS. The other rules are data and text,
  never a model: single-purpose makers by enterprise number, the Windows edition arc
  (`…311.1.1.3.1.{1,2,3}`), server management cards, and `Linux` alone on net-snmp no longer
  meaning a workstation. Measured on public recordings with a stated type, half of them kept
  out of sight while writing the rules: both halves improved and none got worse.
- **`hrStorageUsed` of physical memory includes cache and buffers.** Where an agent lists
  them as rows of their own they are subtracted. Everything under `/dev` is pseudo where a
  root `/` is listed; an agent with no `/` names real volumes by device path (AIX), and
  there only the known pseudo mounts are dropped.
- **"Not present" is two different things.** An empty SFP cage is a real port; a slot of a
  stack member that does not exist is not, and some agents list hundreds of the second
  (208 interfaces for 28 ports, in a public walk). The device's own inventory decides:
  `entAliasMappingIdentifier` (ENTITY-MIB) says which ifIndex sits on which physical
  port, and an interface is dropped only if it is not present **and** on none of them.
  The mapping is believed only when every port entity has an ifIndex and it covers more
  than half of the present interfaces; otherwise everything stays. The alias table is
  walked in a pass of its own, only where an interface is not present.
- **Not every row of the interface table is a port.** RFC 2863 gives every layer — VLAN, bridge, aggregate,
  the CPU's NIC — a row, and says nothing about which rows are ports; `ifConnectorPresent` is the RFC's own
  physical test but net-snmp hard-codes it to 1, and the mainstream tools decide by name lists per vendor.
  A GS1900-24 on OpenWrt answered 29 «ports» for 26: `eth0` (CPU), `switch` (bridge), `switch.1` (management
  VLAN), all ethernet type, all with the base MAC; the CPU became port 1 and every port shifted by one.
  `extractData` in `drivers/snmp.js` sorts the rows by what it can **prove**, with no vendor or agent gate:
  - **Children** (`childIf`): the name is `parent.N`, the parent is among the ethernet-type rows and the MAC is
    the same → `subInterfaces`, logical, never a port. The VLAN is **not** taken from the number in the name.
  - **Service interfaces** (`serviceIf`, ambiguous): not a bridge port (`dot1dBasePortIfIndex`), types 6/62/117,
    the MAC of a bridge port, a bridge table of at least two ports, not a LAG member or aggregator, nothing
    below it in `ifStack` → `serviceInterfaces`, not numbered, not counted. Silence is not a «no»: no bridge
    table, nothing leaves the list.
  - **The price is stated, not hidden.** Over 468 captured walks 13 change and none is reordered; out-of-band
    management ports (Eltex, Huawei, Comware, Zyxel, BDCOM), a 10G Cisco uplink and a `link-aggregation N`
    aggregate also match, because the same-MAC signature cannot tell them from the CPU. So the person decides
    per name: `node.ifaceRoles` (`'port'` | `'ignore'`, keys lowercase, document class) is read by
    `applyPollResult` in `src/app-snmp.js` — a promoted row is appended **after** the real ports (no other port
    moves), the rest is stored in `node.serviceInterfaces` (measure class) and listed in the node panel by
    `src/app-properties-service-if.js` (`setIfaceRole`, delegated `iface-role` action). A reordering that put
    bridge ports first was measured to move four walks and was dropped.
  - **An incomplete read decides nothing.** `walkSession` records the bases it could not read in full (error,
    aborted walk, skipped by the time budget) in a non-enumerable `__failedBases`; an *empty* table is not in it.
    If the bridge table is among them, `extractData` skips the service-interface rule (a half table would hide
    real ports) and returns `interfacesIncomplete: true` — also when the type, MAC, descr or ifStack tables were
    cut; for the bridge only where the ambiguous shape exists (two non-child rows with one MAC). `applyPollResult`
    then, on a node that already has named ports, adds no new port, does not call `reconcilePortCount` and leaves
    `serviceInterfaces` as it was. The corpus (no marker) is unchanged: 455 identical, 13 as before.
  - **The MAC must be per port for sharing it to mean anything (9 December 2026).** An ExtremeXOS on the lab puts
    the system MAC on every port; its out-of-band management port — a real cable, announced over LLDP by the
    switch upstream as `mgmt` — matched the signature and was hidden. `serviceIf` now counts only a MAC that
    belongs to exactly **one** bridge port. Measured on 465 public recordings against the rule as first shipped:
    9 change, none reordered, and the devices with service interfaces go from 11 to 2 — the management ports of
    Comware, Huawei, Eltex and Zyxel are ports again; what remains is a BDCOM out-of-band port and a Cisco 10G
    port that shares its MAC with its 1G twin. A GS1900 on OpenWrt (one MAC per port) is unchanged.
  - **A name that repeats is not a name.** A Linux host with five virtio NICs answers the same `ifDescr` for
    all five («Red Hat, Inc. Device 0001»); `ifName` holds `eth0`…`eth4`. `poll` reads `ifName` in its
    separate pass also when `_ifDescrRepeated` (not only when `ifDescr` is missing), and `extractData` takes
    `ifName` for a group of rows sharing one `ifDescr` only if every row of the group has one and they are all
    different — otherwise `ifDescr` stays (no invented name; a Cisco keeps «GigabitEthernet0/1»). Independently,
    `applyPollResult` never matches by a name that is on more than one interface of the reading or more than one
    port of the document (`_ifNameAmbiguous`): there the position decides. Before, all five interfaces matched
    the first port and the last one read won — MAC, state and address. 8 of 465 recordings have this shape
    (Allied Telesis, Dell PowerConnect, Ericsson, Huawei SmartAX, Radlan…).
  - Already-imported nodes keep their positions: the Sync matches by interface name first, by position only
    after; nothing repairs an existing project.
- **VLAN membership has a fallback chain.** `dot1qVlanCurrentTable` first; where it is
  silent, `dot1qVlanStaticTable`, then the static table of IEEE8021-Q-BRIDGE-MIB
  (`1.3.111.2.802.1.1.4`, some switches publish nothing else). The static tables are
  configuration, so there only a VLAN with a bridge port counts, and more than one IEEE
  component is left alone (its port numbers cannot be attributed). Same gating: extra
  passes only on a bridge that has not said who is in which VLAN.
- **An address that goes to the OS goes canonical.** `ping.exe` reads an octet with a
  leading zero as **octal** — `010.8.8.8` is 8.8.8.8 (measured) — while Node's resolver
  rejects it and the project reads it as 10.8.8.8 on purpose. `nbtstat` and `net view` get
  the same care, though how they read it was not measured. A new probe takes its address
  from `scanTarget` (`server/scan-target.js`) and sends `.ip`, never the raw string; it also
  refuses what is never a host (multicast, broadcast, `0.0.0.0/8`).
- **In `_autoDiscoverLinks` the ORDER of the layers is part of the answer.** The candidate set keeps
  the *first* candidate at equal confidence, so a cable that layer 3 proposes at 0.85 stays `MAC`
  even when the Direct Connection Theorem proposes the same pair at 0.85 afterwards — move that
  layer earlier and the label changes without an error. Its other implicit input is the FDB cache of
  every switch polled in the session, not only this round's. `test/autolink-dct.test.js` pins both;
  the function is being taken apart one layer at a time, pin first and move second.
- **In layer 4 the pruning of one endpoint changes what the NEXT one sees.** The resolver
  (`_resolveEndpointSwitchPort`) re-reads `state.links` — `_isTransitPort` looks at the cables on a
  port, and a cable in `trunk` mode makes it transit — and the loop reassigns `state.links` when it
  prunes. So with two endpoints learned on the same port and an auto-cable of the first in `trunk`
  mode, the node order decides: first-then-second prunes the first and then connects the second;
  second-then-first leaves both unconnected. That is how it behaves today and
  `test/autolink-endpoint-attach.test.js` (case ⑫) pins it. A «decide everything, then apply» loop
  would give the same answer in both orders — a behaviour change with no error. It is also why
  `endpointAttachDecision` takes the resolver as a function: the caller prunes before the next node
  and the resolver is never asked about a manual cable. ⚠️ The same pin shows that an endpoint that
  moved keeps its old auto-cable next to the new one (case ⑮): layer 4 has no «the port it was on
  before» reason. Left as it is, on purpose, until someone decides it should change.
- **An SNMPv3 name is read through `lib/snmp-v3.js`, and an unknown one is refused.** The driver and both
  property panels used to keep their own lists (six and three entries in the driver, two and two in the
  selects), and the driver turned a name it did not know into SHA-1 / AES-128 / authPriv — visible only as a
  timeout, a device that looks switched off. A new protocol is one entry in that list, and the test compares
  the list with what net-snmp exposes. `AES256` stays Blumenthal because saved projects contain it; `AES192`
  is absent because the library does not implement it. The `public` community default is a different
  question and was left alone on purpose: the forms show it, and the Overview already flags it.
- **A monitoring round never waits without a deadline, and never looks at the tab.** A round holds
  `_snmpSyncing` (Save is off and any other read refuses to start while it is on) and, at the full depth,
  `_driftRunning` (the Check and the next scheduled round wait for it). So an `await` in a round whose
  request never comes back does not slow the monitoring down — it ends it, without a word. Every request of a round goes through
  `postJsonWithDeadline` (`src/app-util.js`): the SNMP reads through `postSnmpRead`, whose
  `snmpReadBudgetMs` sits above the driver's own cap for that device (per pass `max(25 s, 5 × timeout)`
  plus a wave of overshoot, one pass more for a printer and one for HOST-RESOURCES), and the reachability
  sweep through `reachabilityBudgetMs`, which scales with the waves of 24 addresses and stays above what the
  server can take (about 13 s of ARP plus 6.4 s a wave, worked out from the cap on each step). On expiry a read
  fails with a readable reason — the node is `err`, the round goes on — and the sweep returns `null`, so the
  Check goes on without the presence and declares nobody absent. Measured on the lab: the slowest device
  takes 25-60 s, against 70 s for one pass and 110 s for two. A new request inside a round copies this or
  does not enter it; a request a person starts from a button that holds no flag is not covered, on purpose.
  The scheduler, for its part, **does not look at the tab**: in the background the timers are slowed but the
  fetches are not, and a monitor that stops when you switch window monitors nothing. A round that cannot
  start because another holds the field stays *due* and runs when it is free — one catch-up, however many
  expiries were missed. The badge reads `store._autoMonitorNextAt` and `store._autoMonitorRunning`, both
  written by the scheduler's `onChange`.
- **`_refreshTopoBtnState` does not own the Topology button while a refresh is running.** It runs from a
  60 s timer (`src/app.js`) and on every render, and a right-click refresh takes about two minutes on the lab;
  without a guard the button went back to normal with the read still in progress. `_topoForcedRunning`
  (a counter, because two refreshes can overlap) makes it leave the button alone, and whoever put it in
  «Topology…» puts it back — on success and on error.
- **Windows:** Git shows LF→CRLF warnings; harmless. The login page blocks the
  preview tooling unless you authenticate.
- **Don't add a new *runtime* dependency** without a strong reason (the frontend build is
  esbuild-only — and esbuild itself is a `dependency` on purpose: `npm install` and the Docker
  image build the bundle after the dev dependencies are gone; `test/bundle-architecture.test.js`
  guards it).
- **Shared state lives behind `src/store.js`** (getter/setter proxy su `window`):
  i moduli ESM leggono/scrivono `store.state`, `store.selId`, `store._viewMode`, …
  (23+ simboli pure-data, ADR D18), mentre `window.X` resta vivo per i classic
  (`export.js`/inline). `TYPES` è ora `export const` in `app-types.js` (importato dai
  consumatori; resta su `window.TYPES` via `expose()` per i classic). Le funzioni del
  nucleo (`renderAll`, `renderProps`, `showAlert`, …) sono `export` e importate. Ciò
  che resta sul ponte (`win.*` — erano ~1800 letture; quante restano lo dice `MAX_WIN_REFS`) sono funzioni non ancora ritirate
  (`selected`/`checked`/`_build*`).
- **Commit only when asked.** Keep secrets and user data out of the repo.
- **SNMP walk — an agent that goes deaf under parallel requests is read one table at a time (2026-12-09).**
  A Juniper vSRX (Junos 12.1X47) on the lab returned 0 interfaces in 25 s, or «unreachable», while a single
  walk of `ifDescr` took 0.3 s. A table it does not implement (802.3ad) is not answered with *noSuchObject*:
  it stays mute, and the agent — which serves one request at a time — answers nothing else while it is busy
  on it, `sysName` included. Four walks at once plus the retries queued a dozen mute requests and kept it
  deaf for tens of seconds. This is **not** the «mute family» of a healthy agent (a GS1900 is silent on the
  MIBs it lacks but keeps answering the rest), and one test tells them apart: when a parallel group times out
  **entirely**, `_runWalks` (option `liveness` + `state`) asks for `sysName` alone before retrying. It
  answers → mute families, retries as always. It does not → `state.deaf`, no parallel retries, the wave
  stops; the caller (`walkSession`, `walkNeighbors`) waits for the agent to come back
  (`_awaitDeafAgent`, `SEQ_WAIT_TRIES` name requests) and, if it does, marks the session serial
  (`session.__seqWalk`: concurrency 1, no walk-level retries — each retry on a mute table blocks it again),
  restarts the time budget and re-reads what the wave lost. The address is remembered for six hours
  (`_seqAgents`, checked by `_createSnmpSession`), so the next poll, neighbour walk and health read start
  serial. If it never comes back the device really went down: the partial read stands, nothing is
  remembered, and the session asks nothing more (`session.__gone`: every later pass returns at once instead of
  paying its own round of timeouts). `sysName` now travels alone as the reachability test, with `sysObjectID` at the head of the
  first parallel wave. No OID, PEN or vendor name decides — only time and order. The client's wait
  (`snmpReadBudgetMs`, `lib/auto-monitor.js`) gains the wait-and-restart allowance (6× the timeout plus one
  pass). Measured: 0 → 4 interfaces, 33 s the first time and 18 s afterwards. Known limit: on such an agent a
  mute LLDP-MIB still eats the neighbour walk's 15 s budget before ARP is reached.
- **SNMP walk — adaptive retry kills FDB truncation under crawl load (2026-07-04).** The crawl's
  `pollNeighbors` walks the forwarding table (FDB) alongside LLDP/CDP and ARP — many single-column
  GETBULK walks on the same agent (limited to `WALK_CONCURRENCY`, default 4). A small-business switch
  under that pressure drops UDP; a GETBULK times out and net-snmp's `subtree` returns a **partial**
  FDB with no downstream error → macsuck placed some/all MACs on no port ("sometimes 0 badges"). Fix
  in `_runWalks` (`drivers/snmp.js`): a **timed-out** walk is retried on the same base with
  `max-repetitions` **halved** (25 → 12 → 6, floor `WALK_MIN_REPS`) + backoff — the netdisco bulkwalk-retry
  strategy. Idempotent (`oid→value`, a retry overwrites partials); healthy devices never retry; a
  deliberate loop/runaway abort is not retried. `SNMP_WALK_RETRIES` (default **1** — the first
  halved-reps retry recovers nearly all truncations; a second quartered pass cost real crawl time
  for a marginal gain; `0` truly disables). **Crawl scope (2026-07-07):** in `pollNeighbors` the retry
  is restricted to the **FDB group** (`FDB_RETRY_BASES` — dot1d/dot1q FDB + the bridge-port→ifIndex
  map), the only family whose truncation breaks macsuck; LLDP/CDP/ARP that time out fail immediately
  instead of paying repeated timeouts (they only cost fewer neighbours/hosts, not a badge bug). Other
  callers (`poll`/printer/host-resources/`walkSession`) pass no scope → every base still retries.
  Pure-ish + unit-tested with a mock session.
- **LLDP identifiers are read from their declared subtype, not their length (2026-08-20).**
  Every LLDP identifier travels with a subtype naming what it is. `drivers/snmp.js` used to
  infer that from the value's size — six bytes meant a MAC — which failed both ways on the
  bench: a MAC rendered as seventeen bytes of text by one agent was dropped whole, and a port
  named `Gi1/24` became an address belonging to nobody. The subtype columns
  (`lldpRemChassisIdSubtype`, `lldpRemPortIdSubtype`, `lldpLocPortIdSubtype`) are now part of
  the walk; `lldpMac()` accepts both encodings; a chassis id declared *local* yields no MAC
  rather than an invented one — it is a **name**, and the neighbour's name when it sends no
  system name (without it that neighbour was silently dropped). **The encoding is the answering agent's choice, not the
  advertiser's** — the same chassis id arrives in two shapes depending on which device you ask —
  so the rule is driven by the subtype and never by vendor. Agents that publish no subtype keep
  the historical behaviour.
- **The local port of a neighbour is resolved, not assumed (2026-08-20).** `lldpLocPortNum` is
  the agent's own numbering space and need not be the ifIndex space (measured: Arista
  `Management1` = LLDP port 97 / ifIndex 999001; ExtremeXOS ports 1-3 / ifIndex 1001-1003, with
  no port description at all). The name comes from `lldpLocPortDesc` first — on Cisco the full
  `GigabitEthernet0/0`, the form that matches the interface table — then from the advertised
  identifier when its subtype names an interface, and only then from the old ifIndex guess.
- **A neighbour that produces no link is reported, not dropped (2026-08-20).** `buildNeighborCandidates`
  takes an optional collector and records why: `device-unknown` (identity read, absent from the
  document → scan it), `no-identity` (nothing lookup-able was announced → our gap), or
  `local-port-unresolved` (the protocol named a port that matches none). Counts surface in the
  AutoLink diagnostics line. Where **both** devices are known and only the port is missing, the
  pair becomes an **adjacency**: `buildTopoLines` draws it with `?` in place of the port name
  (`m.adjacencies`, fed from `store._topoAdjacencies` — a measurement, replaced by each Sync and
  kept out of the saved document). A real cable between the two still marks the pair confirmed:
  the precise supersedes the approximate, and that rule stays in the passes that already own it.
- **Vendor recognition — full IANA PEN + IEEE OUI registries (2026-07-04).** Two bundled,
  refreshable datasets back vendor resolution, so a new device is recognized without a code
  change (the fix to a recurring "vendor X is missing" class of reports):
  - **MAC → vendor**: `data/oui-db.json` (~59k IEEE prefixes, MA-L/M/S + IAB), refreshed from the app
    (Settings › Catalogues, `server/catalogs.js`: network or uploaded files, with a refusal when the list shrinks) or by
    `npm run update-oui` (`scripts/update-oui-db.js`, which now aborts unless all four registries download, or `--allow-partial`). Consumed by the priority-0 catch-all OUI
    plugin; per-vendor plugins (Cisco/Apple/…) override it to add `deviceType`.
  - **SNMP sysObjectID → vendor**: `data/pen-db.json` (~66k IANA Private Enterprise Numbers),
    refreshed from the app the same way, or by `npm run update-pen` (`scripts/update-pen-db.js`, which parses IANA's flat
    `enterprise-numbers` file). `_vendorByObjectId` maps the enterprise number (7th arc of
    `1.3.6.1.4.1.<PEN>`) against it. The curated `PEN_VENDOR` (~50 entries) wins for clean short
    names; the registry is the fallback (lazy-loaded, degrades to the curated table if the file
    is missing). **Lab caveat**: virtual images (vEOS/vIOS) carry a hypervisor MAC with no IEEE
    OUI, so their vendor comes from SNMP (PEN) — proven live: a lab Arista (`sysObjectID
    …30065.1.2759`) resolves to **Arista** where the MAC path can't see it.
- **Discovery engine — killing phantom ARP-observed rows (2026-07-04).** Live debugging
  of a real `/24` traced a swarm of low-confidence "observed" phantom IPs to TWO
  distinct ARP paths; both are now authoritative-source-aware:
  - **ARP-SNMP is off-segment only.** The crawl harvests each SNMP device's
    `ipNetToMediaTable` (`buildArpCandidates`, the `arpnip` step) to find hosts the
    collector can't ICMP directly. But on the home LAN it was surfacing **on-segment**
    dead IPs out of a neighbour's *stale* ARP cache — root cause: an on-segment Synology
    (`.120`, SNMP public) whose ARP table was full of sleeping/departed entries. Fix:
    `buildArpCandidates` takes `localSubnets` (the collector's own `/24`s from
    `_readLocalInterfaceMap`) and **skips any candidate in a local subnet** — for
    on-segment IPs the local sweep/ARP is authoritative, so a dead one isn't resurrected
    from a remote device's stale table. Off-segment (the feature's real purpose) is
    unaffected. Verified in-browser: full `/24` scan 7 phantoms → 0.
    ⭐ **And since 2026-08-23 the surviving candidates are asked who they are**
    (`probeArpCandidates`, `server/crawl-bfs.js`, probe/decorate injected like the BFS).
    They used to be described without being questioned — passively observed, low confidence,
    typed by the classifier's floor as a PC — while answering SNMP with the crawl's own
    community one UDP round-trip away; a sweep of the same subnet found every one of them
    managed. It happens whenever a device does not speak the collector's neighbour protocol:
    on the bench the Arista speaks only LLDP and the Cisco switches only CDP, and three pieces
    of infrastructure came out as PCs (crawl 8 devices, sweep 11). One that answers with the
    name of a device already found is a second address of it, not a new device; one that stays
    silent is left exactly as it was.
  - **Local ARP read is state-aware on Windows.** `_readArpMap` now uses `netsh
    interface ipv4 show neighbors` (has the neighbour state) instead of `arp -a`, keeping
    only rows whose physical-address column is a real MAC. "Unreachable"/"Incomplete"
    entries carry the localized *state* there (no MAC) → excluded by matching the MAC
    token, **not** the state string (robust across Windows locales; avoids the
    `task_977d2930` trap). `_parseNeighbors` is pure + tested (IT/EN/any-locale).
  - **Stale-duplicate demote — `_demoteStaleArpDup`, two passes.** *Pass 1:* an ARP-only
    row whose MAC is live/DHCP at **another** IP is a stale cache entry of the same device
    → *Inactive*. *Pass 2 (double-phantom, 2026-07-04):* the **same** MAC on two-or-more
    ARP-only rows with **no** strong anchor anywhere (no ping/SNMP/DHCP) is one device
    caught mid DHCP-renewal in a stale cache (common with randomized/BYOD + mobile MACs) —
    keep one representative (highest IP, deterministic via `_ipToNum`), demote the rest to
    *Inactive*. Manual-first: demoted rows stay visible + re-selectable. Prompted by an
    Advanced IP Scanner side-by-side that showed the same MAC at two IPs (a phone at `.180`
    **and** `.240`; a randomized MAC at `.122` **and** `.234`). Pure + unit-tested.
  - **Web fingerprint — fast base, patient deep-scan (2026-07-04).** The HTTP/HTTPS title
    probe (feeds vendor + type from a banner like `GS1200-8` / `Keil-EWEB` / `lighttpd`)
    stays **aggressive (450/650 ms) in the base scan** so a `/24` stays fast. Embedded web
    UIs on UPSs / NAS / cheap switches answer slower and were missed; when **deep-scan** is
    on, discovery re-probes them **patiently (900/1200 ms), in parallel** with the
    NetBIOS/SMB/TCP identity scan, but only the rows still missing a title. The everyday
    fast path is unchanged. `server/routes/discovery.js`.
  - **Crawl heartbeat (UX).** The LLDP/CDP expansion is long (SNMP poll per switch +
    macsuck at the end); the Scansiona button shows "Espansione…" + spinner and the
    progress line updates per probed device (+ located count) so it doesn't look frozen.
  - **Crawl orchestration — level-synchronised parallel BFS (2026-07-07).** The
    neighbour-expansion BFS was extracted from the SSE route into `server/crawl-bfs.js`
    (`crawlNetwork`, probe/pollNeighbors **injected** → unit-tested with zero network).
    It processes each BFS depth-level with a **bounded worker pool**, then a barrier
    updates order-dependent state (`seenName` dedup, `discoveredBy`, `results`) iterating
    the frontier **sorted by IP** → deterministic: `pool=1` and `pool=N` give identical
    output (unit test with skewed latencies + live lab: same device set at pool 1 vs 4).
    Only the *deep* phase parallelises (authenticated SNMP polling of discovered devices —
    not a scan signature); the base host sweep stays sequential/paced (**anti-IDS**).
    Pool = `CRAWL_POOL` (default **4**, clamp 1-32): low on purpose — socket footprint =
    pool (Raspberry-friendly) and the lab returns-knee is ~4-6 (floor = slowest device).
- **Discovery engine — DHCP-as-source + macsuck device location (2026-07-04).**
  Two "see it without a ping" additions, from live testing (Synology DHCP + a Zyxel GS1900):
  - **DHCP leases as a discovery source.** The sweep route (`/api/discover`) accepts
    `dhcpLeases` in the body (the frontend sends `store._dhcpLeases`). After the sweep it
    appends a candidate row for every leased IP **inside the scanned subnet** that wasn't
    already found — decorated by the same `_decorateDiscoveryRow` pipeline (OUI vendor,
    hostname), `alive:false` (observed, **not** pre-selected — manual-first). The scorer
    (`_buildDiscoveryMeta`) gains a `dhcp` evidence (weight 14, an authoritative IP-MAC
    binding across all VLANs) that **replaces** the generic `mac` evidence for a lease row
    (no double-count, honest source label). Works with **zero SNMP**. Frontend marks the row
    `_via:'dhcp'` (source badge + "observed" state).
  - **macsuck — `locateMacsOnEdge(fdbBySwitch, opts)` in `lib/correlate.js`.** The crawl
    (`/api/discover/topology`) already got each switch's FDB from `pollNeighbors` (`fdbTable`)
    and threw it away; it now collects it and, at end-of-crawl, locates every target MAC
    (crawl results + `targetMacs` the frontend passes from the sweep) on its access port,
    emitting a single `type:'located'` SSE event `{ edges:{ [macLower]: {switchIp, switchName,
    ifName, macCount, edge, shared, ambiguous} } }`. The frontend `_discApplyEdges` matches by
    lowercased MAC and renders `_discEdgeBadge`. Placement rule (netdisco-canonical): the
    **edge** = the port with the fewest co-learned MACs (`<= edgeMax`, default 4 → direct
    link); if none, the least-busy **non-LAG** port → **shared** ("behind *port*", an AP /
    unmanaged switch); a MAC seen only on a busy **LAG uplink** is left unplaced. Virtual NICs
    excluded. **Pure, vendor-neutral** (BRIDGE-MIB `dot1dTpFdb` / Q-BRIDGE `dot1qTpFdb`).
    ⚠️ **Needs a switch that exposes the FDB over SNMP** (real Cisco/Aruba/HPE/Zyxel/Arista):
    the lab's Cisco vIOS returns an empty bridge FDB (same limit family as `vmVlan`/`dot1qPvid`
    — proven by escalating probes incl. ping-then-read and `community@vlan`), so macsuck is
    unit-tested + validated on real hardware (Zyxel GS1900), not on vIOS. Manual-first: the
    location is a badge hint, not an auto-created cable (auto-cable-on-import is a deliberate
    follow-up).
- **Discovery engine — scan speed, confidence pre-select, de-dup, BYOD vendor (2026-07-04).**
  From live testing on a real `/24`:
  - **Single-ping sweep + ARP-authoritative liveness.** The spaced double-ping retry (below)
    doubled the time spent on every dead IP; on a full `/24` of empty addresses that pushed the
    scan past the client timeout (~3× slower on dead IPs, measured). The sweep now sends **one**
    ICMP probe by default (`pingRetries` still opt-in, 1–4). Reliability moves to **ARP**, the
    authoritative liveness on a LAN (as nmap does): after the sweep, an on-segment host with a
    **local ARP entry** is marked `alive` even if its ICMP reply was lost (`pingReachable` stays
    false → it weighs as ARP in scoring, not a fake ping), so ICMP-filtered hosts appear too.
    Cross-subnet is safe — the local ARP cache holds only the gateway for off-segment IPs, so no
    false positives. `server/routes/discovery.js`.
  - **Stealth (anti-IDS) pacing — opt-in (2026-07-07).** The base sweep pings *unknown* IPs, the
    one phase with a scan signature that can trip a rate-based IDS/IPS on the network being
    documented. `POST /api/discover` with `stealth: true` (or `scanDelay: <ms>`) **serialises** the
    sweep (concurrency 1) and spaces probes by a **jittered** delay (default 400 ms ±30% — a fixed
    interval is itself a detectable cadence) — nmap's polite/T2 profile. Enrichment/deep are also
    serialised. It covers **only** the base sweep; the deep/LLDP-CDP polling of already-known
    authenticated devices stays parallel (`CRAWL_POOL`) as it isn't a scan signature. Default is
    unchanged (fast/parallel). No hosts lost (same alive set on vs off, validated live). Pure
    `_stealthDelayMs` (jitter, injectable rand) in `server/netscan.js` + unit tests.
    **Refined 2026-07-09:** Stealth also **randomizes the target order** — a sequential
    `.1→.254` sweep is a scan signature just like a fixed interval — on *both* the ping sweep
    **and** the SNMP/enrichment phase (each an independent shuffle; the enrichment phase also
    inherits the jittered pacing). Pure `_shuffled` (Fisher-Yates, injectable rand) + unit tests;
    verified end-to-end against the real `/api/discover` route (ping+SNMP sequential on
    Normal/Safe vs shuffled on Stealth; concurrency 64/32/1 and 16/8/1).
  - **Windows PC names via NetBIOS (2026-07-09).** A Windows host speaks no SNMP and rarely
    advertises its name over mDNS, so it came out nameless. The base flow now resolves it with a
    single **NBSTAT** (NetBIOS node-status) query sent **directly over UDP 137** per *alive,
    still-nameless* host (~40 ms, cross-platform; the `nbtstat` CLI probes every local NIC and
    waits out the dead ones — 10–30 s+ on multi-NIC hosts — kept only as a Windows fallback) — on
    the **Normal and Safe** cadences (a single NBSTAT on a known-alive host is within Safe's light anti-IDS; gentler
    concurrency on Safe), **off on Stealth** (no NetBIOS footprint). The box running InfraNet
    appears in its own scan but `nbtstat` can't query its own IP, so the **local host is named from
    `os.hostname()`** in every cadence (no network probe). Windows-only (nbtstat); a NetBT-disabled
    host with SMB open still relies on the **SMB** identity signal. `server/routes/discovery.js`.
  - **Pre-selection gated on confidence (15%).** A ping-only phantom (the exit-code artifact
    below) scores ~10% (only the `reachability` evidence); anything real starts at ~20% (a bare
    ARP MAC is ≈22%, SNMP ≥57%) — the bands don't overlap, verified with the real scorer on the
    lab. Discovery now pre-checks a row only if `alive && confidence ≥ 15`; the phantoms stay
    visible (greyed `.disc-lowconf`, hand-selectable) but out of the default import
    (`DISC_PRESELECT_MIN_CONF`, `src/app-discovery.js`).
  - **De-dup across sweep and crawl.** The crawl/ARP-SNMP de-dup set (`knownIps`) now starts from
    every swept IP (`store._discResults`), not just the seeds, so a host already found by the sweep
    isn't proposed twice when it also appears in a switch's SNMP ARP table. MACs are normalized to
    one canonical **uppercase** form for all sources (`_discEnsureMeta`), so the same device can't
    slip a MAC-based de-dup (the sweep emitted uppercase, the ARP path lowercase).
  - **Vendor identity ≠ device type + one classifier.** The fusion scorer never keyword-matches the
    vendor *company name* for the generic type nouns `gateway|switch|router|firewall` (those are
    stripped before the vendor enters the type text) — so a "Gateway Inc." PC isn't a router; type
    comes from behaviour/structure (sysObjectID map, `sysServices` bits, `sysDescr` product tokens,
    TCP probes, SMB/NetBIOS role) and the vendor's real *brand* tokens still vote. NetBIOS is off by
    default on modern Windows (nbtstat is silent) → the live "it's a Windows host" signal is **SMB**:
    port 445 + enumerated shares (or RDP/WSD) and **no** print ports (9100/515/631) → `pc`, beating a
    printer-vendor NIC. The Discover UI now treats this server engine as the single source of truth
    (`serverAuthoritative` in `src/app-discovery.js`); the thin client `_guessType` only fills gaps.
    `engine/fusion-scorer.js` is the single authoritative classifier (`server/classify.js` wraps it);
    the in-line "legacy twin" was removed once the fusion path was proven, with the 55-device
    `test/classify-behaviour-freeze.test.js` as the behaviour freeze.
  - **Signal tiering — a measured signal always beats a vendor-identity inference (2026-07-07).** A
    per-vendor MAC-OUI plugin proposes a device-type *candidate* (Zyxel→router, D-Link→router, …); that
    guess used to be scored high enough (≤80) to beat a real banner/model/port signal, so a Zyxel box
    whose web page reads *"Intelligent Switch"* was typed `router`. The OUI device-type is now weighted
    like the other identity hints (~45), so **any** measured signal outranks it — one rule for every OUI
    plugin, **no `plugins/oui/*` vendor file edited** (that would be the per-vendor hack the vendor-neutral
    rule forbids). Behavioural detection is by **protocol, not brand**: Google Cast (`_castProbe` →
    `/setup/eureka_info` + ports 8008/8009 in `DEEP_TCP_PORTS`) → `tv` for any make, like RTSP→camera; and
    the **OS** fingerprint decides `mobile` (Android/iOS) vs `pc` (`plugins/os-fingerprint.js` emits the
    type, not the brand). A device known *only* by a vendor/OS inference (a MAC with no measured signal)
    has its confidence capped — honest, manual-first. `engine/fusion-scorer.js`, `server/classify.js`,
    `plugins/os-fingerprint.js`, `server/netscan.js`, `server/routes/discovery.js`; validated by two live
    LAN scans (Zyxel switch, Shield/Chromecast→tv, Huawei tablet→mobile; every correct device unchanged).
  - **Merge-guards on the render path (audit F4/F5).** The guard that stops a next-hop/gateway MAC
    from collapsing remote hosts onto the gateway node ran only on import; it now also runs on the
    preview/table index (`_discAttachMergeGuards`), so a remote host no longer inherits the gateway's
    type and the New/Update badges match what import does. A blocked (next-hop) MAC is treated as
    absent throughout `_discFindExistingDevice`, so it can't raise a false IP-vs-MAC conflict.
    `src/app-discovery-classify.js`.
  - **BYOD vendor from the device's own name.** A randomized/private Wi-Fi MAC has no OUI, so the
    vendor was blank. The vendor resolution now falls back to a **hostname/mDNS brand** the device
    announces (`iPhone-…`→Apple, `Galaxy…`→Samsung, …; `_vendorFromHostname`, conservative list, no
    false positives), and where nothing is derivable the table shows an honest **"Private · random
    MAC"** label instead of an empty cell (`_discVendorLabel` + `isRandomizedMac`). The IEEE
    "Private" OUI value is left untouched. Vendor-neutral. `server/classify.js`, `src/app-discovery.js`.
  - **Table + hidden-panel UX/perf.** The Scopri table uses a fixed column layout (`.disc-scan-table`,
    `table-layout:fixed`) and the "SNMPv3 to configure" badge is shortened to "v3" next to the SNMP
    source. And `renderProps()` is skipped in `_renderAllNow` when the panel is hidden and nothing is
    selected (the floor branch scans every VLAN's IPAM), with the IPAM lookups memoized per render
    frame — a speed-up on large projects (audit F6). `src/app-render-core.js`, `src/app.js`,
    `src/app-properties-floor.js`.
- **Discovery engine — hardened by live multivendor PnetLab validation (2026-07).**
  - **Access VLAN — `vmVlan` fallback + a manual-first guard (addressed).** The access VLAN
    is now read from CISCO-VLAN-MEMBERSHIP-MIB (`vmVlan`, `9.9.68.1.2.2.1.2`, per ifIndex)
    when Q-BRIDGE `dot1qPvid` doesn't carry it — standard-first (used only where PVID is
    missing/1 and `vmVlan` > 1), vendor-neutral (empty subtree on non-Cisco → no effect).
    ⚠️ The standard read itself records **nothing** when the decoded value falls outside
    1..4094: `dot1qPvid` is a `VlanIndex`, so a zero there is a decoding error and not a port
    in VLAN 1, and it used to be written down as 1 — a failure wearing the shape of a
    measurement, which on a device that switches VLANs carries enough authority to outrank a
    hand-documented network. An unreadable PVID is now an absence, which is also why `vmVlan`
    fills it: because there is nothing there, not because it beat a 1.
    And an SNMP read of VLAN 1 (default/native, or simply not exposed on an image) never
    overwrites a hand-documented non-default VLAN (`_snmpVlanToUi` guard). `drivers/snmp.js`,
    `src/app-snmp.js`. *(Lab image `vios_l2` exposes **neither** `dot1qPvid`-real **nor**
    `vmVlan`, so on that lab the manual-first guard is what protects the documented VLAN; a
    real Cisco IOS/NX-OS reads it correctly via `vmVlan`. Trunk VLANs come through fine via
    CISCO-VTP-MIB `9.9.46`.)*
  - **The ping-sweep retries, now SPACED** (default 2, `pingRetries` 1–4; ~200 ms between
    attempts) so a host that drops the first ICMP (a VPCS, a slow stack, ARP-warmup behind a
    gateway) isn't missed. Live measurement showed the loss is **bursty/correlated**: two
    back-to-back pings fail *together* ~27% of the time on a rate-limited path, so an unspaced
    retry is nearly useless — a small gap drops the retry outside the loss window. Cost falls
    only on hosts that already missed the first try. Applies to the reachability audit too.
    `_pingHostRetry`, `server/netscan.js`.
  - **No false SNMPv3 on non-SNMP hosts (addressed).** The v3 credential-less detection used
    to treat *any* non-timeout error as "live v3 agent needing credentials"; an ICMP
    port-unreachable from an alive host with no SNMP (VPCS/PC/IoT) raises a
    `ResponseInvalidError`, so those hosts intermittently surfaced as SNMPv3 "to configure".
    It now requires a genuine USM **remote engineID** — the authoritative engineID present
    *and* different from net-snmp's own local engine — a signal only a real agent produces.
    Vendor- and library-version-neutral (no PEN/prefix hardcoded). Validated live: VPCS/PC/SRV
    → 0 false v3, Cisco/VyOS still detected. `_v3RemoteEngineDiscovered`, `drivers/snmp.js`.
  - **Off-segment, ping-only hosts surfaced via SNMP ARP (addressed).** On a path that
    rate-limits ICMP, a full `/24` sweep saturates it and even the gateway is intermittently
    lost (measured: a VPCS surfaced in 2 of 5 sweeps), and a device that speaks **neither SNMP
    nor LLDP/CDP** and is **off-segment** (no local ARP MAC) has ICMP as its only signal — so
    retry-spacing alone can't guarantee it appears. The **LLDP/CDP crawl** now also reads the
    **SNMP ARP table** (`ipNetToMediaTable`, already returned by `pollNeighbors` — previously
    discarded) of every crawled switch/router and proposes the hosts it sees at L2/L3: the
    off-segment host's IP+MAC (hence OUI vendor) is known **with no ICMP**. Gated on the
    existing *"Expand via LLDP/CDP"* toggle (no new switch); noise-bounded to the **scanned
    subnet** (`scanCidr` → the client passes it, the route filters ARP IPs to it); MAC unicast
    only, deduped, capped at 256 with a logged/emitted note (no silent truncation). Presented
    as **observed, low-confidence, NOT pre-selected** (`snmpReachable:false, alive:false`),
    with an "ARP (via <switch>)" badge; **refined by the already-imported DHCP leases**
    (`store._dhcpLeases`): a MAC/IP match attaches the real hostname and lifts confidence
    (seen in ARP *and* DHCP = a real host, not a stale ARP row). `buildArpCandidates`
    (`lib/correlate.js`), `server/routes/discovery.js`, `_discArpRow` (`src/app-discovery.js`).
    Validated live: the lab VPCS (`10.10.10.100`, missed 2–3/5 by the sweep) is proposed from
    SW-CORE's ARP without any ping.
  - **The ping sweep no longer trusts the `ping` exit code on Windows (addressed).** There,
    `ping` exits `0` even when a router answers *"destination host unreachable"* or *"TTL
    expired in transit"* in place of the target, so empty IPs **behind an L3 gateway** were
    counted as live (the gateway rate-limits the ICMP errors → a handful of scattered phantoms,
    not the whole subnet). On Windows only a genuine echo reply counts now: its text always
    carries `TTL=`, in every display language, and the intermediate ICMP errors never do — so
    the exit code is ignored. On Linux/macOS the exit code is reliable and stays, with the reply
    marker as a fallback. `_pingResultIsAlive`, `server/netscan.js`; the Italian and English
    unreachable replies, the TTL-expired one and an empty output are pinned in
    `test/ping-retry.test.js`.
- **Discovery engine — SNMP port mapping is now ifName-anchored (2026-07).** A live
  **multivendor** PnetLab run (Cisco vIOS ×3, MikroTik RouterOS, VyOS and Ubuntu/net-snmp
  + VPCS; two LACP bundles, four VLANs, L3-lite) confirmed recognition / HOST-RESOURCES /
  LAG-trunk-VLAN reads, and surfaced a merge bug: `applyPollResult` mapped SNMP interfaces
  to ports **positionally** (`${nodeId}-${idx+1}`), so on a **hand-documented** switch whose
  port order didn't match the device's ifIndex order, a trunk/Port-channel member's data was
  written onto a port where an endpoint was cabled → the endpoint got pulled into the LAG.
  Now interfaces are matched **by ifName** (stable re-syncs with `snmp-server ifindex persist`),
  a hand-cabled port without an ifName is **preserved** (never clobbered), and a genuine
  endpoint-vs-trunk conflict is **surfaced** (`portReconcileConflicts` → amber panel warning),
  not silenced. The LLDP-LAG naming was also fixed to pick the aggregator that actually
  connects the peer (by `lagId`/trunk VLANs). `src/app-snmp.js`, `src/app-autolink.js`,
  `src/app-properties-node.js`. Follow-ups from a live re-test: the reconcile warning now
  fires **only** on a genuine access-vs-trunk mismatch (not on hand-documented trunk members);
  the ghost-cable *"port down for N syncs"* check **ignores hand-cabled ports without an
  ifName** (their status is stale/mis-mappable, `src/app-drift.js`); and when a single manual
  cable to a confirmed LLDP/CDP neighbor sits on a port without an ifName, the **real interface
  name is backfilled** onto that documented port (in SNMP form) and freed from the positional
  one it had landed on, so future syncs match it by ifName (`src/app-autolink.js`). A related
  guard: an **FDB uplink-resolution cable** (`MAC-UPLINK`) — where a documented switch's MAC is
  learned on a *local* LAG port but the *remote* end (often an SNMP-blind switch) and its port
  are only guessed (`<node>-1`) — is **never promoted to a LAG member**. Even though the local
  port is a LAG member and both ends are switches (which would otherwise stamp `lagLogicalKey`),
  the link stays a single *"Inferred · to verify"* cable so `linkState()` doesn't mislabel it
  "LAG"; the guard runs at both the candidate-build and the dedup (`_refreshLagMeta`) passes, the
  latter also self-healing any link previously mislabelled (`src/app-autolink.js`). Manual-first
  and vendor-neutral throughout. The Scopri **crawl** also no longer blanks the vendor of an
  LLDP/CDP-discovered neighbor: the backend resolves it from `sysObjectID` (e.g. Cisco from
  PEN 9), but a stale `vendor:''` default in the merge was overwriting it *after* the spread,
  so crawled devices showed Vendor "—" while a directly-scanned device kept it. The merge now
  preserves the resolved vendor (`_discCrawlRow`, `src/app-discovery.js`). The two discovery
  items this section used to leave open — the ping-sweep **exit-code false positive** and the
  **off-segment ping-only** miss under sweep load — are both addressed (above).

### A quiet device is called while the tables are read, not after

A switch lists a MAC only while it remembers it, and some remember very little: a GS1900 running OpenWrt shows a device that talks
rarely (a UPS card) for a few tens of seconds after traffic, and then not at all. The Verify used to read the MAC tables first and
ping afterwards, so the one device the cable logic needed was the one that was gone — and a single ping does not make it appear
(measured: one ping, never; ten pings, from about 11 s to 37 s later). `pollAllSNMP` now starts `_wakeQuietEndpoints` beside the
reading (not in a `dataOnly` round): every 2 s, for at most 3 minutes, it posts the addresses of `quietEndpointIps` to
`POST /api/wake` (`server/routes/discovery.js`: one ping per address, no retry, no TCP, same target reading and cap as
`/api/reachability`, which still decides presence). Nothing awaits it, so a scan takes no longer (measured on one network: 110 s
without, 101 s with); the loop is stopped in the `finally` of the reading. A cable, once drawn, stays when the device falls silent —
only an uplink or trunk verdict prunes an endpoint cable.

### One device, several addresses

A scan is one row per address; `lib/host-merge.js` folds the rows that are one box. Edges, in order: own IP table, chassis
serial, **SNMPv3 engine**, mDNS UUID. The engine rule needs the same engine ID **and** the same boot count **and** the same boot
instant (±10 s): `drivers/snmp.js` reads the three from the unauthenticated v3 discovery (`_v3EngineFacts`; short, all-zero or
latched values give nothing), because some devices ship with identical IDs. Two different declared `sysName`s under one ID
disable the rule for that ID. Across scans the node keeps `ownIps` and `snmpEngine` (measures) and `ownIpsDeclared` (the
manual «They are the same device», document data that a reading never removes). Addresses the Sync read on the node's ports (`ports[pid].ip`) identify it too. An address still answering among the rows of the same box is never a move, and `_discImportedName` never turns a real name into an address for want of a hostname. `_discFindExistingDevice` matches on them after
MAC, hostname and address, refuses an address two nodes claim, and `_discTouchNodeIdentity` does not treat another address of
the same box as a move. Rows the person has just split (`_apart`) are not rejoined this way.

### Silent to ping is not absent

A path that rate-limits ICMP lets the first pings of a burst through and drops the rest. `/api/discover` therefore tries the
addresses that stayed silent on `PRESENCE_TCP_PORTS` (`server/netscan.js`, the list `/api/reachability` uses), except on the
server's own segment (ARP decides there), in Stealth and with SNMP off. A host found this way keeps `pingReachable:false`.

### The NetBox import: console ports, fibre panels, and what a scan saw

Console ports of a device outside PDUs become `node.rearItems` (`_mapRearConsole`: `usb-*` is the USB family, anything outside the
rear vocabulary is «other», no position — NetBox has none; ATS, patch panels and fibre drawers, and a seventeenth element, are
reported as `ports.consoleSkipped`). A device whose front ports ALL have a fibre connector (`lc`, `sc`, `st`, `fc`, `mpo`, with or without
`-pc/-upc/-apc`) becomes a `fiberdrawer` — unless a person chose its type — and carries `spec.ppFiberConnector` only when one connector
is named (LC as `lc-duplex` with one connector per port; MPO and mixed panels are left for the person: NetBox does not say 12 or 24
fibres). Alongside, a scan now stores the services it found on a node (`node.identityServices`, classified as a measurement), and the
«Detected identity» box in the panel shows them next to badges for what the device has — SNMP, LAG, trunk — each a button that opens the
integration section, the LAG section or the first trunk port.

### The by-hand network tools: measurements of a moment, one target, admin only

`/api/reachability` now returns `ms` for each address, read from the reply line of `ping` (the line with the TTL: the summary lines are
another thing) in any language, and `msLess` when the system only says «<1 ms», which is a ceiling. By TCP the time is the connection time
and the label says so («via port 443»); by ARP alone there is none. A server older than the page does not send the field, so the page shows
no time. The tools are one target at a time and on request, with short deadlines, because a traceroute sends probes in bursts and a ping ×10
sends ten: they are hand tools, not monitoring (a decided no). The right-click menu is a capture-phase `contextmenu` listener that
leaves ports, the rear view and text fields alone; and every global listener of these modules sits behind a guard, because the test DOM has
no `addEventListener` on the document or the window.

### Undo: the snapshot is taken before the change

Every operation calls `pushHistory()` first — "remember how it is now" — and then changes the
project, so the history holds the states *before* the operations and the current state is in no
list until it is needed. `lib/undo-history.js` is the model. `record` drops the redo tail and
never records the same state twice (two calls in a row, or one right after an undo, are one
point). `undo` keeps the current state after the points when it differs from the last point, so
redo has somewhere to go — and a change nobody recorded (a panel field, a Sync run) can be undone
and redone too (see the last bullet below for what that means for a panel field); "differs" is decided by comparing, not by a flag. The flag in `app-history.js`
(`_pending`, lit by `pushHistory` and `markDirty`, cleared by undo, redo and `resetHistory`) lights the buttons and decides only whether the comparison needs a
fresh snapshot: with nothing pending the current state *is* the last point, and nothing is serialised. `redo` does the same comparison: a change made after an undo is kept as
a point right after the one it came from, so redo moves on and Ctrl+Z after it comes back to the change. The history is replaced, never edited in place, and keeps 60 points
(a snapshot is the whole project: hundreds of KB at 500 devices).

What is not obvious from the code:

- A caller that snapshots *after* changing breaks the order: the snapshot is the new state and
  undo removes nothing. Dragging used to; it takes the photo when the drag arms (`app-pointer.js`,
  `takeSnapshot`) and records it at the end, and only if the project changed — which also makes
  moving a rack icon and resizing a room undoable, and means a drag that ends where it started, is
  dropped outside the floor plan (the tile goes home) or is refused leaves no point, no lit Undo
  button and nothing to save. A tile dropped on the "import VM" zone is put back at its start
  *before* it is absorbed, and the absorption records the photo taken at the start (`absorbNodeAsVm`
  takes it as its third argument), so undoing it returns the tile there and the drag plus the
  absorption are one step.
- The photo (`photo()` in `lib/undo-history.js`) leaves out five top-level keys: `bgImage`,
  `auditLog` and the view — `floorView`, `rackView`, `currentRack`. Where you are looking is not an
  operation: with the view inside, a pan or a rack-tab change after a Ctrl+Z was "an unrecorded
  change", the next Ctrl+Z undid only the view and threw the redo away. `rebuild()` re-attaches the
  five from the *current* state when it restores a photo (the shown rack must exist in the restored
  project, otherwise the first one opens). The one operation that replaces the whole project, JSON
  import, calls `pushHistory({ withOutside: true })`: its point carries the background, journal and
  view as they were, and undo/redo restore those instead of re-attaching the imported file's.
- The automatic monitor's rounds (`dataOnly`, scheduled Verify with `silent`) do not call
  `pushHistory()`: nobody asked for them, and a point per round would make the first Ctrl+Z undo an
  invisible update. A manual cable validates (wall-port, full-port and radio rules) as if the
  automatic cables on its two ports were gone, because it replaces them, but removes them only once
  the cable is accepted and *after* `pushHistory()` — a refusal touches nothing and Ctrl+Z gives them back.
- The shortcut letter is compared lower case — with Shift or Caps Lock the browser reports
  `"Z"`, and Ctrl+Shift+Z never worked on a real keyboard. Inside a text field, text area or
  contenteditable (not read-only, not disabled) the key is the browser's: it undoes the typing,
  and the app must not intercept it. On a checkbox, a button or a select it is the app's. With
  Alt held it is not ours (AltGr is Ctrl+Alt on many keyboards).
- ⛔ A test of undo does a real operation and presses the real key, with the letter a keyboard
  sends (`Control+Shift+Z`, upper case). The suite once checked only that `undo` lit "Save", then
  a fake two-state history; both passed while the first operation after loading could not be
  undone and redo lost the last one.
- Not recorded, by decision: the panel fields (`updateN`, `updateFloorId`, `updateVm`, `updateP`…, and
  `setPortTrunkVlans` and the like) call `markDirty()` and never `pushHistory()`, so an edit made in a
  panel field is not a step of its own — but it is not lost to undo either, because undo goes back to the
  last *recorded* point, not by one edit. In practice, measured in the real app:
  · after an operation and a panel edit, ONE Ctrl+Z undoes both, and Ctrl+Y brings both back (the edit
    is part of the state that redo restores);
  · an edit made on a project just loaded, with no operation before it, cannot be undone at all — the
    Undo button stays off and Ctrl+Z does nothing;
  · an edit made after an undo is undone by itself by the next Ctrl+Z (undo keeps the current state
    after the points and goes back to the one before), and redo then keeps it instead of overwriting it.
  Giving each panel edit its own step would mean recording from `markDirty()`: a bigger change, not done.

### The viewer role: read-only in the page, not only at the server

A `viewer` account reads. The server already refused every write and switched "Save" off, but the page used to let a viewer edit the
document **in memory**: type in the panel, drag a device, drop one from the library, delete it with Delete — with no question —, undo,
draw a cable with the right button. Nothing reached the server, the document said "modified", and the change vanished on reload.
The Multi-site view was locked and said so; the rest was not. The rule lives in one pure file, `lib/viewer-lock.js`, and has three
layers, because the mouse and the keyboard do not go through the event delegation:

- **The visible lock** (`src/app-viewer-lock.js`, installed by `_applyRoleUI`): inside `#props-panel` and `#automation-dropdown` a text
  field becomes `readOnly` (still selectable and copyable), every other control `disabled`, an action carried by a non-control gets
  `.viewer-locked`, and a *Read-only* line sits on top of the panel; the shell's writing commands (`VIEWER_OFF_ACTS`) and the library
  items get `.viewer-off` (dimmed, `aria-disabled`, `draggable=false`). A `MutationObserver` applies it again after every redraw in the
  same microtask — before the browser paints, so a free field is never seen. A *Read-only* mark sits next to the breadcrumb
  (`src/app-subbar.js`) in every view, with the panel open or not.
- **The guard in the delegation** (`_dispatch` in `src/app-delegation.js`): with `body.viewer-mode`, a click on a writing command stops
  everywhere, and inside the two locked regions anything that is not an allowed click stops before its handler runs. It is the net
  under the first layer: a redrawn fragment, a button added tomorrow.
- **A guard where each gesture starts**, for what does not pass through the delegation: `onDragStart` and `handleDrop` (library), the
  right button on a port and `_tryFinishLink` (cables), the room's resize handle, `deleteNode` / `deleteLink` (Delete), `undo` / `redo`,
  Ctrl+S, and `handlePointerMove`: a drag that starts on a device or on a rack icon is turned into a pan of the view — the same
  conversion a finger gets before the long press — while a plain click (select, open the rack) is unchanged.

Two rules to keep. **Inside the panel the list says what is ALLOWED** (`PANEL_READONLY_ACTS`, thirteen buttons that only navigate or
redraw the panel): a new control is born locked until somebody reads its handler and decides it does not write — a wrong choice costs
one button switched off too many, the other way costs a viewer who "writes" again. **Outside it the list says what WRITES**
(there are hundreds of actions, nearly all navigation), and `test/viewer-lock.test.js` requires every `data-act` of the HTML shell to
be in one list or the other, so a new button cannot arrive unclassified.

`markDirty()` is **silent for a viewer**: a viewer cannot save, so "modified" means nothing to them — panning the map used to light it,
and an autosave on a project that had it on would have failed. The consequence is for the tests: they measure the project's STATE
(`JSON.stringify(state)` without `floorView` / `rackView`), because the signal proves nothing for a viewer. Not verified: a real
tablet (the long-press guard is in the code, the finger is emulated in Chrome).

### The technician role: the inventory of the assigned projects, and nothing else

A `technician` account (`users.json`: `role`, plus `editProjects`, the ids an administrator ticked in *Users and access → Manage access*) is the one non-administrator that **saves**. That breaks the premise under SEC-M1 — a non-admin reader gets the project with the SNMP secrets blank *because they cannot save it back* — so the save is not a `PUT` of the document but `PATCH /api/projects/:id/inventory`, merged by `mergeInventory` (`server/technician-inventory.js`):

- **Who:** `auth.editableProjects(user)` re-reads `users.json` on every request, so un-ticking a project is effective at once for an open session; deleting a project drops its id from every account (`forgetProjectAccess`, so a future project reusing the number starts with no grants). `GET` answers `X-InfraNet-Inventory-Edit: 1|0` and the page locks itself as a viewer when it is 0.
- **What:** only `nodes, racks, links, ports, idSeq, currentRack, lagGroups, lagModes`; any other key is a 400. The rest of the document (history, presence, audit, autoPoll, backgrounds…) is the server's and is kept as is. The counter `idSeq` can only go up; the MEASURED fields of a node (`fieldsOfClass('node','measure')`) come back from the server, never from the body.
- **How the secrets stay safe:** a managed node or VM cannot be left out of the list; for every node and every VM, `integration` and `snmp` of the body must be *exactly* the blanked view the technician was given (compared with `isDeepStrictEqual`), and then the stored object is put back; the address and hostname of a managed device cannot move; the NICs of a managed VM cannot change; a device cannot be born managed; `spec` cannot carry a management field. Reserved names (`__proto__`, `constructor`, `prototype`) are refused at any depth, and depth is capped.
- **Concurrency:** `If-Match` with the current ETag is **required** (409 otherwise), inside the project's write lock, with the same sanitizers as the administrator's `PUT`. The audit line is `inventory-save`.
- **The page:** `isViewer()` is true for a technician on a project that is not assigned (the whole viewer lock applies); on an assigned one `body.technician-mode` hides what the server would refuse (`TECHNICIAN_OFF_ACTS` in `lib/viewer-lock.js`, the guard in `_dispatch`, the `.tech-off` mark) and `isAdminAccount()` keeps the Time Machine, the health and neighbour readings and the live port card from calling administrator routes. Automatic monitoring does not start.

A managed device or VM (one that carries `integration` or `snmp`) cannot be taken off the inventory either — removing it would throw away a community string only an administrator can put back — and the MEASURED fields of a port (`fieldsOfClass('port','measure')`) come back from the server like a node's. Known and accepted: a technician can delete a device that is not managed, and can write the derived data of a cable. `test/technician-inventory.test.js` (the merge, with hostile bodies), `test/technician-users.test.js` (grants, role changes, the per-user Dashboard), `test/technician-lock.test.js` and `test/e2e/technician-project.test.js` (a real session: grant, edit, 409, revoke) hold it.

### The Time Machine: a bar, and the past in read-only

**The bar** is two elements in `#floor-col`, the centre column, UNDER the map — `#tm-div` (the edge with the tab that hides or shows it) and
`#time-machine`. It is as wide as the MAP, not as the page: the rack on the right (and the palette on the left) keep their full height,
which is what a bar under the whole page took away. Exports are built from the project data, not from the DOM, so the bar never enters
them. It is hidden in the Overview and Multi-site views, under 1100×680 px, for a viewer, and when the map column is narrower than 520 px
(`_watchColumn` sets `data-tm-narrow`: rack and palette open on a small screen leave the axis no room, and an empty bar is worse than
none); it is **closed the first time** (it takes ~200 px from the map; the choice is kept in `localStorage`). The bar sits above
`#cable-overlay` (z-index 65 > 60), which draws cables over the whole export area. The left column (clock) is 132 px; the button that
returns to the present is called **LIVE**.
Five lanes, split by thin horizontal lines: nodes and cables over time (a step line each, **each on its own scale** — one shared scale
flattened whichever varies less), one point per snapshot, the change journal (by category: add / remove / change / restore), the Verify
runs. The lane NAMES are a column to the left of the axis, not text on it: on the axis a line or a bar passed over the label. The column
is as wide as its longest name (at least 112 px): at a fixed 112 px, a wider font — DejaVu Sans, Linux's `system-ui` — cut "Verifications"
short, which only the Linux CI saw (`E2E_FONT=Verdana` reproduces it on Windows). The
lane heights are one table in `src/app-time-machine.js` (`LANES`); positions and dividers are computed from it, and nothing may reach the
row of dates under the last lane (an e2e test measures texts and marks in two widths, two languages and several scales). The data is not new: the snapshots and the Verify rows come from the history store, the journal from
`state.auditLog`. The wheel changes the window around the pointer (a year … 15 minutes), as in Prospix's timeline.

**`nodes` and `cables` are raw counts** of `state.nodes` and `state.links` — the same the Verify writes in `totals` — so the bar says
"nodes", never "devices": the sub-bar's "devices" is another definition (rooms and pure passives out). **A stamp `at` is UTC with no zone**
(`utils.timestamp()`); `Date.parse` reads that form as LOCAL time and shifts a point by 1–2 hours, so every reader goes through `tmParseAt`.
The History window did not, and showed its times early; it does now.

**The past.** A click on a snapshot calls `enterTimeTravel`: the live state — unsaved edits included — stays in `_tt.live`, the snapshot
(migrated like a project just opened, with the background image and the journal carried from the live state, and the view — pan, zoom,
current rack — carried so you look at the same place) takes its place in the page, the runtime that `resetProjectRuntime` clears is put
aside (found by comparing the store before and after, so a new field is covered without touching a list) and `store._timeTravel` tells
everybody. The page is read-only by the viewer's rule (`isReadOnly()` = viewer OR past; `enterPastLock` is the reversible lock; `body.time-travel`
is what the delegation guard reads) plus three commands (`PAST_OFF_ACTS`: the assistant, whose drafts apply to the document, and the snapshot buttons of the History
window, whose "current" state is the past). **The topology is NOT blocked**: opened with the normal click it reads only the documented
cabling and the neighbours saved IN the project (`topoCache`) — those of then — and draws them on the plan and the rack; only its
REFRESH (right click, `discoverTopology(true)`) asks the network of NOW, and that one does not start. Entering the past calls
`_restoreTopoSession` (the cache becomes the snapshot's), leaving it resets the runtime FIRST and then puts the live one back, so what
was switched on in the past (the topology, a VLAN filter) does not stay. A **strip** under the bar (`#tt-banner`, the element after
`#time-machine`: the title on the left; on the right the buttons "List" (opens the Changes tab, with the number of items), "Only changes", "Restore…" and, last and in the corner, "Back to live" — they wrap below the title when it would not have ~280 px, and become icons when the map column is under 960 px, `data-tm-compact`) says where you are.
The **legend** of the colours (as it was / added / removed / changed since) is not in the strip: it sits in the **header of the Time Machine window**, right after the summary ("… +1 device"), left-aligned, only while looking at the past. Each entry has a long and a short label; in a narrow column the short ones show and "as it was" goes (the header already holds the title, the window, the tools and LIVE), and the summary hides itself instead of being left as an "S…".
It opens and closes WITH the bar (closed, the "Past" sign in the sub-bar still takes you back). It is OUTSIDE the plan on purpose: it first
lived inside `#floorplan`, and the VLAN filter (top right of the plan, as wide as its pills, above it in the stack) covered it — and
"Back to now" with it. An e2e test loads the filter with pills and checks that the strip is below the bar, outside the plan, aligned to it,
and that both buttons are the topmost element at their centre.

**"Only changes".** A button in the strip (the choice is remembered in `localStorage`) highlights what changed between THEN and NOW and dims the
rest, on the plan, in the rack and on the cables: removed since = red, changed since = amber, added since = the green ghosts of the plan
(they do not exist in the snapshot). `tmChangeMarks(snapshot, live, classifyField)` pairs then and now BY ID — so an id number is never
given twice (`state.idSeq`, `lib/node-ids.js`) — and is computed once when entering the past; the three
renderers only ask `tmMarkClass(store._timeTravel.marks, kind, id)` while `store._timeTravel.only` is on. "Changed" means a field of the
`document` class (what a person writes) of the node, of its ports or of the cable — not the measures a Sync rewrites, not the position on
the plan, not the `…Manual` locks (accounting, not configuration); an unclassified field counts as nothing ("I do not know" is not a change).

**What changed, told field by field.** The same comparison keeps `detail` (`{ scope, key, before, after, how, by }`): `how` is filled / cleared /
changed, `by` is `'read'` ONLY when the record says a reading wrote the current value (`fieldOrigin` in `lib/field-provenance.js`: the
`copiedFromRead` mark, a field that only a reading writes, a LAG group named `snmp-lag-` / `lldp-lag-`) — never "a person wrote it"; when the
record does not say, it is `null`. A field that a reading only **filled** (`filled` + `read`) is something the app LEARNED, not something the
network did: a node whose only differences are of this kind is `learned`, not `mod`. It is outside the highlight (dimmed) until you tick
"Also show nodes completed by Sync" in the list (remembered, `inp-tt-learned`; the legend then gets its own entry), but the strip always says
how many there are — nothing is hidden in silence. A reading that CHANGES a value (an upgraded firmware, another port VLAN) stays a change.
Inside a node nothing is compared "whole", because it would carry measures and secrets in: `spec` sub-field by sub-field (class `spec`); `vms`
by id without what the network writes (`proof`, `stateAuto`, `snmpSeen`, `snmpError`) and without the credentials (`integration`, `snmp`) — VMs
have no class of their own yet, so that list is the same caution as the export's, and a test requires that whatever `lib/project-format.js`
strips from a VM is also in it; `radios` by radio and by SSID. Outside the nodes, `other` holds the settings a network engineer calls
"the configuration": VLAN names and roles (management, voice, guest, native), subnets and prefixes, racks (not their position), LAG groups and
modes, health thresholds — the view (zoom, pan, current rack, background) never counts. They have no place on the map: they are in the list only.
Three places tell it: the **Changes tab** (the fourth tab of the right panel, `#tab-changes`, hidden outside the past; `switchRightTab` announces every change of
tab with `inp:right-tab` and `src/app-time-changes.js` draws the list when it is its turn; it shows devices, cables and settings, a row opens on its
fields, the crosshair selects the item on the map WITHOUT leaving the tab, and a click on a FIELD goes to it: it selects the device, the port or the cable,
opens the Properties tab and brings the field into view with a flash — each family of fields has its own attribute in the panel: `data-nfield` /
`data-field`, `data-pfield`, `data-lprop`, `data-vm-field`, and the device name is the exception, `data-change="floor-id"`; a person's forced twin
`…Ovr` is tried too); the **card** at the top of the Properties panel (`renderProps` fires `inp:props-rendered` only while looking at the past; a
device shows its ports' fields too, a port its own, a cable its own; its rows are clickable as well); and the `title` of the device on the plan and
in the rack. ⚠️ A redraw with something selected switches to Properties by itself (`_activatePropsTab`), so the checkbox and "Only changes" go through
`keepChangesTab`. The flash starts 150 ms after the jump, once the panel has finished redrawing. The comparison is indexed by device (`_portIndex`): it
was O(devices × ports) and took 2.2 s on 500 devices and 12,000 ports; now 64 ms.

**Guards, in order of gravity.** (1) **Never write the past to the project**: `saveProject` returns if `store._timeTravel` — below every
caller; Ctrl+S and the button are stopped earlier, but an autosave **already armed** fires while the past is on screen, and the ETag would
match: the server would accept an old version over the true one. Leaving the past re-arms it if the live state is dirty. (2) The monitor
scheduler is blocked (`isBlocked`) and a Sync/Verify in progress refuses the trip: measurements of NOW must not land on nodes of THEN.
(3) Undo / Redo / Delete / drags / the library: `isReadOnly()` stops them where they start, and `markDirty` is silent. (4) Loading another
project dismisses the past (`loadProject` calls `_timeTravel.abandon()`); restoring from the strip puts the live state back AFTER the
confirmation and BEFORE the safety point (`restoreSnapshot(..., { onConfirmed })`), so the safety point photographs now. What is NOT drawn:
cables of then or since (counted in the strip), nodes inside a rack (named in the strip).

**Ready for SQLite.** The routes never touch a file: they talk to the `historyStore` interface, whose snapshot contract is written at the
top of `server/history-store-fs.js`. A snapshot record is **flat and made of scalars** — `{ id, at, by, label, reason, sizeGz, nodes, links,
idTop }` — i.e. one table row. `nodes`/`links` are computed at `putSnapshot` by `tmStateCounts`, `idTop` (the highest id per prefix as text,
`"ap9 pc35 prn9"`) by `nodeIdTopText`; the snapshots made before them get them from `listSnapshots(id, { withCounts: true })`, once (in SQL:
an UPDATE of the rows where `nodes` or `idTop` is NULL). The retention is NOT in the file store:
it is `snapThin` in `lib/snapshot-retention.js`, and a test requires the file store to have no copy of it, so a SQLite store calls the same
function and deletes what it drops. A thinned history instead of a deleted one is what makes the bar show an evolution at all: until
now a snapshot older than 30 days was dropped; the cap (600) is recomputed from the windows by a test, because a count that quietly
becomes the real rule is the lesson of the Verify timeline.

**The History trash.** The History window (Changes · Verify · Restore) has a trash button at the right of its tab row: it empties the list in view. The
three lists live in three places, so there are three admin-only routes — `DELETE /api/projects/:id/history/audit` (the change journal, `audit.json`),
`…/timeline` (the Verify rows, `timeline.jsonl`) and `…/snapshots` (the index and every `<digits>.json.gz`, the named ones too) — each backed by
`clearAudit`, `clearTimeline`, `clearSnapshots` on the store, which the contract at the top of `server/history-store-fs.js` lists (a SQLite store has to
have them). They delete and return how many there were; nothing else of that project, and nothing of another one, is touched. ⚠️ A journal that can be
emptied without leaving anything is a hole: every clearing writes ONE line `history-clear` ("History cleared") into the journal, stamped by the SERVER (the
session user and the authoritative time — the client only sends the description, cut to 200 characters). For the Changes list that line is all that
remains; for the other two it is appended. The button is hidden for a viewer and in the past (`isReadOnly()`; `storia-clear` is also in
`PAST_OFF_ACTS`), switched off while the list has not arrived or is empty, and the confirmation says the numbers in a form that works for one and for many
("entries: 3", "total: 4, named: 1", "rows: 500+" when the list shows only the last 500) and that it cannot be undone. After it the Time Machine re-reads
(`inp:history-cleared`).

### Device labels: the place written on the device

A device's `sysLocation` can carry the place as `s=Server Room; r=Main Rack; u=26 | free text`. **InfraNet never writes to a device**: it reads, compares, and prepares text a person runs
(a device's CLI lines, an Ansible draft, a CSV). The names are fixed and short on purpose (the field holds 255 characters and what is left is the person's); the order does not matter when reading,
and the writer always uses `s; r; u`. The room is **deduced**, not typed: the Room rectangle that contains the rack icon (its centre), the smallest if two nest, nothing if none or tied. Where
the device says a room different from the plan's, the label is only completed (status `room`): the room of the project is not changed from there, you move the rack.

*Where it lives.* Not in a window: in the detail of the **Location** row (Dashboard → Recoverability). The row counts a device as located only if it has a rack **and the device does not
contradict it** (`locReadings`, like a serial that differs). Once: the three-step panel (how it is written · what I write, per device with a free-text field and its CLI lines, and Ansible / CSV for
all · the vendors InfraNet has no line for, grouped by vendor). Every day: `Apply` (the project takes the place the device says — the device wins) or `Ignore` (stored as `ignored[id]` = the place the
device said; it comes back only if the device says another). `noLabel` removes a vendor's devices from the work, and Undo brings them back.

*The free text* is `node.locationNote` (classified `document`): written for that device, up to `freeMax` characters; equal to what the device already says means no note at all; an empty note is a choice
(the free text is removed).

*Vendor lines.* The catalogue (`ADAPTERS`) holds only the five families tried by hand on a bench and read back after a reboot; a family a person declares gets `ansible.netcommon.cli_config` and is never marked
tested. `POST /api/ai/vendor-line` (admin only) sends only the cleaned identity and returns a draft that must parse (a `{testo}` placeholder, nothing that does more than set the location) — it is not valid until
the person saves it, and it carries `ai: true`. Every text that reaches a configuration line goes through `cliSafe` (quotes, apostrophes, backslashes, `$` and braces out).

### The Guide tab

A fifth tab of the right panel, `#tab-guide`, a complete tab like the others (the "?" icon and the word "Guide", always visible; when the Time Machine adds its "Changes" tab the five share the bar by content width instead of equal widths, so none is cut — `#right-tab-bar:has(#tab-changes:not([hidden]))` in `06-panels.css`), with the panel
`#guide-panel-wrap` drawn by `src/app-guide.js` each time it comes into view. It is **not one text but one topic per panel** — Quick start, General, Rack, Device, Port, Cable,
Assistant, Time Machine, plus one task topic, Backup (reached from the row of topics, not from a panel) — the list in `lib/guide-topics.js` — and it opens on the topic of **where you come from**: `guideTopicFor({ tab, selType })` takes the
last right-panel tab the user was in (`switchRightTab` announces every change with `inp:right-tab`; `null` until one is chosen, because at start the Rack tab is
there by default, not by choice → General) and, for Properties, what is really selected (`selType` only when `selId` is set): node, VM or PDU outlet → Device,
port → Port, cable → Cable, nothing → General; Rack → Rack, Assistant → Assistant, Changes → Time Machine. The Backup topic is never chosen by `guideTopicFor`: it is opened with its button (its manual chapter is the API one). A row of topic buttons (`data-act="guide-topic"`,
`aria-pressed` on the one in view) moves to the others; after the redraw the keyboard focus stays on the clicked button (⚠️ the selector is
`.guide-chip[data-topic]`: the container carries the same attribute and caught the focus once). The page shows a kicker, the topic title, the project and how
many devices, the topic's lead, its numbered points (3 to 6; keys `guide.<topic>.<n>.t` and `.b`, both languages) and the buttons *Open the chapter “…”*,
*All chapters* and *Close the guide* ("Close" goes back to the tab you came from, to Rack if that one is no longer there).

**The manual is read in the Guide, not as a PDF.** The tab has three views: the topic, the list of all chapters (`data-act="guide-full"`, built from `manual-index.json`) and one chapter being read (`guide-chapter`; *Back to the guide* returns to the topic, and opening the tab always starts from the topic). The chapter text is fetched from `GET /manual/chapter/<lang>/<id>` — a fragment of HTML that the manuals' build writes to `manual-chapters/<lang>/<id>.html` (`_local/tools/manuali/chapters.js`, run after `index.js`, from the same sources as the PDFs). ⚠️ The fragment goes into `innerHTML`, so the gate is in the generator: a whitelist of tags, classes and attributes (anything else **fails** the build instead of being cleaned silently), no script/`on…`/`javascript:`, `href` only `https`, text colours translated to the app's tokens (the sources use colours chosen for white paper) and the ids inside the figures prefixed with the chapter (ids are global in the page). The first line of each file carries the chapter's stamp; `test/guide.test.js` fails if a file is missing, has an unsafe construct, or is older than `manual-index.json`. The route takes lang and id from fixed lists (the two languages; the ids of the index) and never builds a path from the URL.

**Points that lead to a section.** `GUIDE_MORE` in `lib/guide-topics.js` maps a point of a topic to the section of the manual that talks about it: `[chapter, n in Italian, start of the Italian title, n in English, start of the English title]`, where *n* is the position of the `<h3>` in the chapter (the two manuals do not always order or count sections alike — in *rack* the shelf and the chassis sit elsewhere, in *cavi* English lacks one — hence one number per language). A point without an entry has no button; a section must be in a chapter of the topic itself, so the chapter's stamp covers the button too. The title prefix is the **guard**: `test/guide.test.js` fails if a chapter changes and the number no longer points to that title (rewrite the entry after re-reading the topic). In the tab, the button carries the **point number**, not the section: the section is resolved at click time in the language of that moment. When a chapter arrives `_prepare` gives each `<h3>` the id `guide-sec-<n>` and puts the list of sections on top (titles inserted as text); `_goSection` scrolls to it, moves the focus there and flashes it (no animation with reduced motion).

**The Guide follows the manual** (rule of the user, 02/12/2026: whenever the PDFs are regenerated the Guide is updated too). Every topic lists the manual
chapters it rests on (`chapters`: the fixed names `id="cap-…"` of the two HTML sources) and `reviewed`, the stamp of each chapter's text when the topic was
last re-read. The manuals' build (`_local/tools/manuali/index.js`, run after the last render) rewrites `manual-index.json` next to the PDFs: for each chapter its
fixed id, number, title and one-line description in both languages, the **real page** (found in the PDF by the unique description, as `toc.js` does) and the
**stamp** (a hash of the Italian and English text, without the chapter number). Three consumers: the server serves it at `GET /manual/index.json` (before
`/manual/:lang`; a fixed file, 404 if absent) and the tab fetches it once to put the chapter's name on its button (without the
index the button is simply not there); `test/guide-manual.test.js` goes **red when a chapter changed and its topic did not**, naming both; and
`node tools/guide-stamp.js --list` / `<topic>` shows what to re-read and confirms a re-read. ⚠️ Changing a stamp without re-reading the topic is a false
signature: the command exists to confirm a reading, not to silence the test.

The texts are `guide.*` in the dictionary, and `test/guide.test.js` pins that every topic is translated, that the commands the points name exist with that name
in the dictionary (a guide that names a changed button is a guide that lies) and the rule that picks the topic. The route of the manual
(`server/routes/manual.js`) chooses between `MANUALE_TECNICO_IT.pdf` and `TECHNICAL_MANUAL_EN.pdf` — never a path from the URL — and where the PDF is not
shipped (the Docker image ignores `*.pdf`) it redirects to the same file in the public repository instead of answering 404. The chapter texts are plain files and travel in the Docker image.

### Touch input (tablet)

The canvases are driven by **Pointer Events**, so one finger already behaves like the mouse
(`src/app-pointer.js`): tap selects, drag moves or pans, a manual timestamp makes a double tap.
What a mouse cannot do lives in `src/app-touch.js`: the **two-finger pinch** (zoom + pan, floor
and rack). It listens in the *capture* phase on `document` (before every element and before the app's own handlers on `window`) and stops every event of a second finger,
so the rest of the app keeps thinking in terms of one pointer. Rules worth knowing:

- With a finger a device (and a room, and a rack icon on the map) is **grabbed by a long press**
  (`_TOUCH_HOLD_MS`, 300 ms; the pressed element gets `.touch-lifted`), not on first contact. A finger that
  moves *before* that wants to scroll, so the gesture becomes a pan of its canvas (`_dragBecomesPan`) and
  nothing moves. This is what makes the pinch safe: two fingers never land together, the first one is
  usually on a device (in the rack they cover most of the view), and an immediate grab turned a few pixels of
  drift into a device moved to another U. The mouse and the pen still grab immediately; the resize handle too.
- `touch-action: none` on `#floorplan`, `#rack-viewport` and the two dividers (`styles/12-touch.css`).
  Without it the browser takes the drag for page scroll and fires `pointercancel` at the first
  move, so nothing on the map would ever move.
- A second finger **turns the first finger's gesture into a pinch** (its pan or not-yet-grabbed device is
  released, so no device moves). If the first finger is already moving a grabbed device, the second one is
  ignored. A lone finger left after a pinch does nothing; putting the other back resumes the pinch.
- The pinch is computed from the **start of the gesture**, never step by step: the canvas point under
  the centre of the two fingers at the start stays under it (`pinchBegin`/`pinchApply`, in
  `src/app-search-zoom-rack.js`; floor and rack differ only in the origin of that formula), and the zoom
  clamp cannot make it drift.
- With a finger, "tap on empty map = deselect" is decided on **release**, not on touch-down: the first
  finger of a pinch always lands on the empty map, and deselecting there would drop the selection and
  the VLAN filter of someone who is only zooming. The drag threshold is 10 px instead of 5.
- `pointercancel` is handled (closes the gesture as a release at the last known point).
- Sizes that only make sense for a finger are behind `(pointer: coarse)`; the desktop does not change by a pixel.
- Two details only a finger needs, both behind `(pointer: coarse)` / `(hover: none)`: the Multi-site drawer's handle is drawn as a 9 px
  strip but answers on a 28 px zone above its centre mark (`styles/13-multisite.css`; only around the centre, so the map's attribution
  link stays tappable); and a `data-tip` hint, which on a finger stays after the tap because `:hover` sticks, fades by itself after
  about two seconds (`tip-touch-fade`, `styles/12-touch.css`) instead of covering the breadcrumb that says where you are. A keyboard
  user keeps the hint for as long as the focus is there.
- On iPad the same pinch also arrives as Safari `gesture*` events; the old handler yields while the
  Pointer-Events pinch is active (`setTouchPinchActive`) to avoid zooming twice. **Not verified on a
  real iPad** — the tests emulate touch in Chrome (`test/e2e/touch.test.js`).

---

### A full-row button has one shape

A button that fills a row of the side panel (or of the port popup) carries `row-btn` (`styles/06-panels.css`), alone or next to
`toolbar-btn` / `panel-skin-btn`; two side by side sit in `row-pair`. The width is never written inline:
`test/row-button.test.js` fails if it is.

## 10. Frontend evolution (ESM strangler **complete**, merged to `main`)

- **ESM migration (esbuild).** The glue (`app.js` + ~37 `lib/app-*.js`) was
  decomposed into explicit ES modules bundled by esbuild, one file at a time,
  behind a `window` bridge (`src/_bridge.js`) so the app stayed green at each step.
  Pure `lib/*.js` stay UMD-lite (imported as CJS by esbuild; Node tests unchanged).
  **Status: JS strangler complete,
  merged to `main` (`8b77e63`)** — all `lib/app-*.js` glue **and** the nucleus (`src/app.js`)
  are ESM in the bundle. The only remaining classic `<script>`s are the pure `lib/*.js` and
  `export.js` (by design).
- **`app.js` decomposition (2026-08-04).** The 2685-line nucleus was split into 5 cohesive
  ESM modules — `app-ipam.js` (IPAM occupancy), `app-cables.js` (cable labels/setters),
  `app-history.js` (undo/redo + dirty + audit), `app-index.js` (O(1) lookups + port/node
  getters), `app-props-tabs.js` (right-panel tabs + manual-value select). Each is a **verbatim
  move** (golden byte-identical). `app.js` keeps the bootstrap + the final
  `expose()` and **re-exports every moved symbol**, so the 41 consumer modules were untouched;
  both ratchets are unchanged. State init and the entry render/event wiring stay in `app.js`.
- **Retiring the `window` bridge — RESUMED (2026-08-01): finishing it, one panel at a time.**
  > **Decision (2026-08-01): the bridge-retirement effort is active again.** After being parked as a
  > spare-time task on 2026-07-14, Axis B is now being driven down deliberately — one properties-panel
  > surface per commit, each with full gates + a live check + a golden strip-compare (which proves the
  > only diff is the handler-attribute swap). The two ratchets stay monotonic regression guards (counts
  > may only *hold or shrink*); lowering them toward the structural floor is once again an active goal.
  > Axis A is already at its floor; Axis B is the active front.

  `src/_bridge.js` still lets not-yet-retired
  code reach globals (`win.*` read, `expose()` publish). Removing it has **two independent axes**,
  each tracked so it can only move forward:
  - **Axis A — `win.*` → real `import`.** A monotonic ratchet (`test/bridge-ratchet.test.js`,
    `MAX_WIN_REFS`, may only decrease) has driven `win.*` references down to the ceiling that
    constant holds — the number lives **only** there, because a copy of it here would go stale
    the first time the ratchet moves and nothing would notice. Every
    retirable function is imported, and mutable view-state (`state`, `selId`, `_history`, …) lives
    behind a proxy in `src/store.js`. The residue is the pure `lib/*.js` `<script>` globals and their
    `typeof` guards. ⚠️ It was long held that importing one of those would re-bundle the UMD and
    clobber the live `<script>` copy — which holds only for a lib that carries **state**. A stateless
    one can be imported by `src/` while its `<script>` tag stays for the classic scripts and the e2e
    page probes: both copies come from the same source and hold nothing, so in a built tree they
    cannot say different things. `lib/vlan-trunk.js` is the worked example (2026-08-23), and the
    reason to do it was not the count. Reaching an engine through a global obliges every caller to
    carry a fallback for «what if it is not there», and such a fallback answers instead of admitting
    ignorance: one of them stated that a cable which did not exist carried VLAN 1. An imported module
    is either present or the bundle does not start, so the case disappears together with the answer
    it was inventing.
  - **Axis B — inline handlers (`onclick`/`onchange`/`oninput`/…) → event delegation.** Inline handlers
    are *why* the bridge still exists (they resolve names in page lexical scope). **A monotonic ratchet
    (`MAX_INLINE_HANDLERS` in `test/bridge-ratchet.test.js`, may only decrease) now caps their count
    across `src/*.js` templates + `netmapper.html` static (the number lives only in that constant) — so Axis B is measured and
    converges like Axis A; the target is the structural floor. Every property-panel and overlay
    surface in `src/*.js` is delegated, and so is `netmapper.html`'s static shell (buttons, tabs,
    dialogs — each action registered in its owning module). At that floor the remaining handlers are all
    non-migratable with the current harness. The residue is: the PDF/label export dialogs and the
    export-menu items (JSON/PDF/labels — they call `export.js`, a classic non-ESM `<script>`;
    delegating them would need a `win.*` read and breach the Axis-A floor, so they stay by design),
    plus the canvas interactions (wheel / drop / dragover / contextmenu / scroll / mouse-enter-leave +
    `app-render-core`'s pointer-down) that still await new harness event types.** `src/app-delegation.js`
    installs **one delegated listener per event type** on the document — `data-act` for `click`,
    `data-change` for `change` (selects, checkboxes, file inputs, committed numbers), `data-input` for
    live `input` (typing), `data-focus` for `focus` (attached as `focusin`, which bubbles — plain
    `focus` does not), `data-blur` for `blur` (attached as `focusout`, which bubbles — used to commit a
    field on focus loss), `data-dragstart` for `dragstart`, `data-toggle` for a `<details>` accordion's
    `toggle` (which does **not** bubble, so it is delegated in the **capture** phase), and `data-keydown`
    for `keydown` (the handler receives the event) — so an element
    carries `data-<type>="key"` (arguments read off the element via
    `el.value`/`el.checked`/`data-*`), and the module that **owns** the function registers
    `{ key: (el) => fn(el.value) }` at load: the handler is an **imported** function, off `window`. For a
    menu, the owner registers the toggle and each item is registered by the module that owns that item
    (importing the owner's `close` helper). Migrated so far: undo/redo, the rack/zoom/palette toolbar,
    the account + Report header menus, the project toolbar (`New/Rename/Duplicate/Delete/Save`), the AI
    assistant buttons, the non-click controls of the rack size (`change`), the palette search
    (`input`) and the CSV/DHCP import dialogs (file pickers, live-lease vendor selector, paste-area
    previews), the project + rack selectors plus the Discover/Topology "select all" and the
    deep-TCP-scan preference checkboxes (`change`), the map-image + JSON-import file pickers
    (`change`), and the global search box (`input` + `focus` + `keydown`). Of the static HTML the
    change/input/focus/keydown surfaces are done — only the export panel's remain (`export.js` classic)
    — but **~54 handlers are still inline** there (report/discovery/import/PDF-export click actions
    and status chips, plus the canvas interactions — wheel / drop / dragover / contextmenu / scroll /
    mouse-enter-leave — that still need new harness event types).
    The migration then moves into the **handlers inside dynamically-rendered templates** (rows/cards built by `innerHTML`
    at runtime) — these migrate identically, because a document-level delegated listener also catches
    events from elements created *after* load. Dynamic clusters done so far: the Discover table rows
    (`disc-row`/`disc-type`), the search-results dropdown (`search-pick`), the Drift panel's seven
    one-click actions (`drift-*`, with row keys/CIDRs in `data-key`/`data-cidr`), the three report
    overlays — Audit log, Spare ports and L3 (`audit-*`/`spare-*`/`l3-*`, VLAN id in `data-vid`), the
    Adopt modal (`adopt-close`/`adopt-apply`/`adopt-selall`; its entry points stay exposed),
    the Drift "Explain with AI" button (`drift-explain`) — which made `aiExplainDrift` the AI module's
    first ESM `export` (it was a bridge-only module until then) — and the whole **"Users & access" /
    "Change password" modal** (static tabs/close/create + dynamically-rendered user & token rows via
    `um-*`/`tk-*`/`chpwd-*`, ids in `data-id`), which retired twelve functions from the bridge and
    made `openUserManager`/`umSwitchTab` proper ESM exports imported by `app-ai.js` — fixing a latent
    bug where the admin "AI settings" entry never opened the modal because `openUserManager` was read
    as an (unexposed, undefined) `window` global — and three topology/management surfaces: the
    **management-protocols editor modal** (`mgmt-proto-*`; only the modal migrates — its static
    buttons plus the dynamically-rendered proto rows via `data-input`/`data-act` — while the gear that
    opens it stays inline because it lives in the golden properties panel), the **topology-crawl
    modal** (`topo-crawl-*`, the backdrop keeps its "don't close mid-crawl" wrapper behind the
    `ev.target === el` guard), and the **topology hover-tooltip** (`#topo-tip`, rendered by
    `_showTopoTip` in `app-popup.js`: `topo-create-link`/`topo-nav-rack` with the pair-key/rack-id in
    `data-*`). Then the **golden properties panels** themselves began migrating, one panel per commit:
    the shared **section accordions** (every `<details>` → `data-toggle="props-section"`, delegated in
    the capture phase — the harness gained the `toggle` type for this); the **cable panel**
    (`app-properties-link.js` — its twelve `setLinkProp` fields collapse to one `link-prop` action, the
    field in `data-lprop` and the trim/number coercion in `data-coerce`, and the harness gained `blur`
    via `focusout` for the trunk-VLAN commit); the **floor / project-context panel**
    (`app-properties-floor.js` — `updateVlanIpam`'s three fields collapse to `vlan-ipam-field`,
    `updateUiColor` to `ui-color`, the two `scaleBgImage` steps to `bg-scale-step`); and the **port
    panel + port popup** (`app-properties-port.js` + `app-popup.js` — the port-domain functions export
    from `app-ports.js`/`app-vlan-autopoll.js`, and the actions **shared across both surfaces**
    (`port-field` with the `vlanOvr` numeric coercion, `port-speed`, …) register **once** in the leaf
    module both import, so they are never double-registered, while the actions carrying a surface-specific
    tail — `renderProps()` in the panel, `closePop()` in the popup — stay local). The three header buttons
    (expand-all / collapse-all / reset-sections) are shared actions registered once in `app-properties.js`
    and reused by every panel. Every properties panel + overlay in `src/*.js` is now delegated, and so
    is `netmapper.html`'s static shell (buttons, tabs, dialogs); the residue is the `export.js`-backed
    export dialogs (classic `<script>`, inline by design) and the canvas interactions awaiting new
    harness event types. `_bridge.js` / `expose()` are deleted only when Axis B is finished. *(Side note: the AI help
    catalog in `lib/ui-catalog.js`, which reads the real button labels/tooltips, derives a button's action
    from `data-act` as well as `onclick`, so delegated buttons stay in the assistant's catalog.)*

    **Coercion — `data-ncoerce`.** A `change` handler receives a string, and the attribute says
    what to make of it: absent = string, `num`, `bool`, `int`/`int-empty` (clamped by
    `data-nmin`/`data-nmax`), `intdef`/`floatdef` (falling back to `data-ndef`), and the three
    **optional** ones — `intopt`, `floatopt`, `stropt`. Those three are how
    [paletto #2](docs/adr/no-invention.md) reaches the *input* surface: an empty or unparseable
    field yields `undefined` and `updateN` **deletes** the key rather than writing the default
    back, so "not declared" is expressible and the suggested value can sit in the `placeholder`
    without asserting anything. An editable field that arrives pre-filled is a statement, and the
    handover dossier — which omits whatever `spec` does not carry — would contradict it. What
    keeps a default is what is not a claim about the customer's equipment: drawing geometry,
    structural counts that generate real objects, and the parameters the tool itself connects
    with. `test/campi-non-inventati.test.js` scans the panel sources and refuses the next one.
- **ESLint gate (`eslint.config.js`, v9).** `no-undef` is enforced as a safety net where
  the module system is explicit (Node/CommonJS + UMD `lib/`) and is **off on `src/`** until
  the `window` bridge is retired (then it re-enables). Cosmetic rules are warnings, so the
  gate is green; it runs in CI via `npm run lint`.
- **Modular CSS + tokens.** The old `style.css` monolith was split into 11 ordered
  partials in `styles/` and no longer exists (loaded via `<link>` in cascade order, served
  by `/styles/:file`; the split itself is documented in `styles/README.md`). Design tokens (colors/surfaces/shadows; **radius**, **font
  families** and now the **type scale** applied; **spacing/z-index/transition**
  documented) live in `styles/01-tokens.css`. See **`styles/README.md`**.
  Two families only — `--font-ui` and `--font-mono` — and no new `font-family`
  outside them. An **address is interface text, not code**: IP, CIDR, MAC and
  gateway use `--font-ui` with `tabular-nums`, declared once in `02-base.css`
  with the class list; monospace is reserved for `<code>`/`<kbd>`, logs, API
  tokens, raw `sysDescr`, config textareas and the rack silkscreen.
- **Headless E2E.** `test/e2e/` drives the app in a real Chrome (Playwright on the
  system browser via `INFRANET_DEV_NO_AUTH`, isolated temp store) — see §7.
- **Floor/rack navigation parity.** Both canvases pan via a `transform: translate`
  (floor: `floorView`, rack: `rackView.x/y` on `#rack-chassis-wrap`) + wheel-zoom;
  the rack's zoom percentage is also its **fit-to-width** button (`rack-fit` →
  `rackFitZoom`/`fitRack`), and turns amber while the chassis is wider than its
  viewport — the sides, and with them a device's state ring, fall outside
  `overflow:hidden` and there was no one-gesture way back. ⚠️ The break-even is
  measured with `offsetWidth`: `#rack-chassis-wrap` has a `transition` on its
  transform, so mid-animation `getBoundingClientRect()` reports a value between two
  zooms — and one already multiplied by the scale. ⚠️ Rack devices are all
  `position:relative` with no `z-index`, so paint order is DOM order: a device
  carrying a **state ring** (absent / declared-off / status-conflict) is lifted above
  its neighbours, or the one below repaints over the ring's bottom edge and the alert
  degrades into a single line;
  the rack has **no scrollbars** (`overflow:hidden`). Drag on empty area pans, drag
  on a device moves it, Space+drag pans anywhere. Rack px→U conversion reads the
  `--ru-h` token (`rackUPx()`), never a hardcoded unit height.

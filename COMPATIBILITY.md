# Hardware compatibility — SNMP

How InfraNet Pro stays compatible with as much real-world hardware as possible,
and how we prove it **without owning every device**.

## Principles

1. **Lean on standard MIBs.** IF-MIB, BRIDGE/Q-BRIDGE, LLDP, ENTITY-MIB, Printer-MIB,
   HOST-RESOURCES, UPS-MIB cover the vast majority of managed devices across vendors.
   Vendor-specific MIBs are an opt-in extension, never a requirement.
2. **The RFC gives the OID, the device gives the truth.** Real agents deviate from
   the spec. Every parser is **defensive**: it guards values (signed sentinels
   `-1/-2/-3`, OID-typed values, sparse non-`1..N` indices), tolerates missing
   columns/empty tables, and **degrades gracefully** — returns `null`/partial,
   never crashes.
3. **Parse by capability presence, not by assumption.** A card appears because the
   device *exposed* the data, not because of its type label.
4. **Per-class read strategy when stacks are weak.** Fragile agents (HP JetDirect)
   truncate columns under concurrent multi-OID walks → those MIBs are read in an
   isolated, low-concurrency pass gated on device type.

## How we test compatibility (three layers)

| Layer | What it proves | Where |
|---|---|---|
| **Real hardware** | the data is parsed correctly on a physical device | manual, captured to a fixture |
| **`.snmprec` replay** | parsers stay correct on real device *snapshots* | `test/snmprec-replay.test.js` + `test/fixtures/snmprec/` *(local)* |
| **Fault injection** *(planned)* | the driver *survives* misbehaving agents (truncation/sleep/noise) | `tools/snmp-sim/` chaos mode *(local)* |

The **replay harness** loads each `.snmprec` snapshot (yours or from the public BSD
corpus) via `tools/snmprec.js` into the same varbind map net-snmp produces, runs the
pure parsers, and asserts the result against a sidecar `*.expect.json` — so every
captured device becomes a repeatable compatibility check.

> **The harness is kept local, not committed** (`tools/snmprec.js`, the replay test
> and the `test/fixtures/snmprec/` captures are git-ignored): real-device snapshots
> can contain personal data (location, contact, serials). This page documents the
> approach; set the harness up locally as below. Run it: `node --test
> test/snmprec-replay.test.js`.

## MIB coverage matrix

Legend: ✅ verified on real hardware · 🧪 covered by a replay fixture ·
🌐 coverable via the public corpus · 📐 implemented to RFC, device-verification pending.

| MIB / data | Purpose | Status | Notes |
|---|---|---|---|
| `SNMPv2-MIB` sys* | hostname, descr, location, contact, uptime | ✅🧪 | HP, Synology, Net-SNMP |
| `IF-MIB` / `ifXTable` | interfaces (name, MAC, speed, status) | ✅ | many switches (real) |
| `BRIDGE` / `Q-BRIDGE` | bridge ports, VLAN egress/untagged | ✅ | Cisco, Zyxel, Aruba (real) |
| `IEEE 802.3ad` LAG | aggregators / member ports | ✅ | 3-level detection (real); LACP mode labelled only when operational (not a static LAG) |
| `LLDP-MIB` / `CISCO-CDP` | neighbour topology | ✅ | real + sim; local port name from `lldpLocPortDesc` (col `.4`) |
| `MAU-MIB` (RFC 4836) | physical medium (copper/fibre/DAC) | 📐 | IANA `dot3MauType` registry; unknown code → `null` (no invented medium); no lab device exposed it yet |
| `ENTITY-MIB` | hardware inventory (vendor/model/serial/fw) | ✅ | real |
| `Printer-MIB` (RFC 3805) | toner/ink %, page count, status | ✅🧪 | HP OfficeJet (real); isolated read |
| `HOST-RESOURCES` (RFC 2790) | CPU / RAM / disk | ✅🧪 | Synology (real); pseudo-fs filtered |
| `UPS-MIB` (RFC 1628) | UPS live (runtime/battery/load) | ✅ | sim-validated; real APC pending |
| APC PowerNet (ATS) | transfer-switch source/redundancy | 📐 | OIDs wired; **real ATS pending** |
| `POWER-ETHERNET` PoE detect | PoE port detection/class | ✅ | real |

## Verified real devices

- **HP OfficeJet Pro 8715** — Printer-MIB (CMYK ink, 2939 pages, status). Captured →
  `test/fixtures/snmprec/hp-officejet-8715.snmprec`.
- **Synology DSM (NAS)** — HOST-RESOURCES (4 cores, RAM 99%, /volume1, /); ND (IPv6) + ARP
  neighbour tables. Captured → `test/fixtures/snmprec/synology-dsm.snmprec`.
- **Zyxel GS1900-24** (2026-07-21, live) — IF-MIB, Q-BRIDGE, LLDP (clean local port
  `GigabitEthernet23` via `.4`), IEEE 802.3ad LAG (static LAG1 = Gi3+Gi6, correctly *not*
  labelled "passive" — see quirks below).
- **MikroTik RouterOS CHR** (2026-07-21, live) — IF-MIB, LLDP (local port `ether2` → SW-CORE).
- **Zyxel GS1900-24 running OpenWrt 24.10** (2026-12-08, live) — net-snmp on Linux. IF-MIB lists 30 rows for 26 ports: `lo`, the CPU's
  `eth0`, the bridge `switch` and the management VLAN `switch.1` next to `lan1…lan26`, all ethernet and all with the base MAC (see the quirk below).
- **Juniper vSRX (firefly-perimeter), Junos 12.1X47** (2026-12-09, live) — IF-MIB (4 `ge-0/0/x` ports), read one table at a time (see the quirk
  below); its LLDP port id is a number, the interface name is in the port description.
- **ExtremeXOS 33.1 (EXOS-VM)** (2026-12-09, live) — two ports and the out-of-band `Management Port`, all carrying the system MAC; the
  management port is a port (cabled, and announced by the switch upstream as `mgmt`).
- **Ubuntu / net-snmp with virtio NICs** (2026-12-09, live) — five interfaces with one `ifDescr`; names from `ifName` (`eth0`…`eth4`).
- **Net-SNMP / Linux** — system group (public BSD snapshot).
- Simulated profiles (Cisco/Juniper/Fortinet/Aruba/APC) via `tools/snmp-sim/network-sim.js`.

## Known device quirks (hard-won)

- **HP JetDirect truncates** the Printer-MIB supplies columns under the concurrent
  multi-OID walk → read in a concurrency-1 isolated pass (`cfg.printer`). The fix is
  *isolation*, not a "direct GET".
- **Printers/IoT sleep** → the first poll may time out then respond slowly; a single
  timeout must not be read as "no SNMP".
- **Signed sentinels** in Printer-MIB levels: `-1` unknown, `-2` unlimited, `-3` some
  remaining → no percentage.
- **Sparse indices**: `hrProcessorLoad` indices are not `1..N` (Synology: 196608+).
- **Storage noise**: `hrStorageTable` on Linux/NAS is full of pseudo-fs (tmpfs) and
  bind-mounts/subvolumes → filtered + de-duplicated.
- **SNMPv3 without credentials**: a v3 agent answers a report on the engineID/USM
  handshake even with an empty user → used to *detect* v3 in discovery.
- **A Linux switch lists its own interfaces next to the ports.** The standard (RFC 2863) gives every layer a row of `ifTable` and does not say which
  rows are ports; `ifConnectorPresent` is hard-coded to *true* by net-snmp and `ifStackTable` is absent. Measured on a GS1900-24 running OpenWrt: the CPU's
  `eth0`, the bridge `switch` and the management VLAN `switch.1`, all ethernet with the base MAC, made the CPU «port 1» and shifted every real port by one.
  No signal separates a CPU NIC from a real out-of-band management port (Eltex `oob`, Huawei `MEth0/0/1`, Comware, Zyxel `enet0` have the same fingerprint:
  468 captured walks, 13 change, none reordered), so the reader splits **proven** from **ambiguous**: `parent.N` with the parent present and the same MAC is a
  logical sub-interface; a non-bridge-port that carries a bridge port's MAC is a *service interface*, kept out of the numbering and listed for the person to
  decide (service / port / ignore). A bridge table that comes back *cut* (timeout, time budget) decides nothing: the read is flagged incomplete.
  The MAC must be **per port** for this to mean anything: where two bridge ports share one MAC (an ExtremeXOS puts the system MAC on all of them) the
  rule does not apply, and the management port stays a port — on 465 public recordings that leaves 2 devices with service interfaces instead of 11.
- **An agent that serves one request at a time goes deaf on a table it does not have.** Junos 12.1X47 does not answer *noSuchObject* for 802.3ad: the
  request stays mute and nothing else is answered meanwhile, `sysName` included. Four parallel walks plus retries kept it deaf for tens of seconds
  (0 interfaces in 25 s, or «unreachable»). The reader tells this from a healthy agent's mute families by asking for the name alone after a group
  that timed out entirely, then waits for the agent and reads one table at a time, without retries; the address is remembered for six hours.
  Known limit: with a mute LLDP-MIB the neighbour walk's 15 s end before its ARP table is reached.
- **The same `ifDescr` on every port.** Linux with virtio NICs («Red Hat, Inc. Device 0001»), Allied Telesis websmart, Dell PowerConnect 28xx,
  Radlan («Ethernet Interface»), Huawei SmartAX, Ericsson («LAN»): the name that tells the ports apart is in `ifName`, read in a separate pass only
  when a description repeats. Matching ports by a repeated name collapsed them onto the first one.
- **LLDP port id that is not a name.** Junos sends its ifIndex as a «local» port id (`509`); the interface name (`ge-0/0/0.0`) is in the port
  description, tried second and by strong match only.
- **Consumer/ISP all-in-one boxes cannot report wireless associations**, and locked-down
  SNMP is only half the reason. Even where the agent answers, these boxes keep the Wi-Fi
  and the LAN sockets in one bridge (`br0`), so a client that associated over the air and
  one plugged into a socket are learned on the *same* interface — nothing tells them
  apart. Association discovery needs a MAC learned on an interface that reports itself as
  wireless (`ifType=71`, or a wireless name), and on these boxes that interface does not
  exist as a separate object. Measured on an ISP-supplied rebranded Zyxel: it answers a
  ping and says nothing over SNMP. It works on kit that exposes the radio as an interface
  of its own — enterprise AP/WLC, MikroTik, UniFi, OpenWrt — and on a Windows or Linux
  SoftAP, which is also the cheapest way to exercise the feature without buying anything.
  On an all-in-one, drawing the waves by hand is the correct path, not a workaround.
- **Static LAG reports a bogus ActorState**: the Zyxel GS1900 returns
  `dot3adAggPortActorOperState = 0xc4` (Aggregation **+ Defaulted + Expired**) on *every*
  port, even for a non-LACP static LAG. We label the LACP mode (active/passive) only when
  LACP is genuinely operational — Aggregation set **and** not Defaulted/Expired — so a
  static LAG stays unlabelled instead of a false "passive". (The byte also confirmed the
  bit-order is LSB per IEEE 802.1AX: the MSB decode of `0xc4` is incoherent.)

- **A switch can list a quiet device only for a moment.** Measured on the GS1900-24 running OpenWrt 24.10 (2026-12-11): the bridge remembers
  300 s (`ageing_time` 30000 centiseconds), yet over SNMP a device that rarely talks (a UPS card) appears **after** traffic and disappears about
  30 s after it stops — one ping from another host never made it appear, ten pings did (visible from ~11 s to ~37 s later), and a ping sent by
  the switch itself kept it listed for over 7 minutes. `bridge fdb show` on the switch lists two kinds of entry, one marked `master` (the
  software bridge) and one `self` (the chip). So the MAC table of such a switch is a reading taken at a moment, not a record: the Verify now calls
  the devices that still have no cable **while** it reads the tables (`POST /api/wake`), and a cable, once drawn, stays when the device goes quiet.
  The same switch's interface counters count only what its CPU sees, not the traffic the chip forwards.

- **The output of `ping` and `tracert` / `traceroute` is read by shape, not by words.** The by-hand tools read the response time from the reply
  line of `ping` (the one with the TTL) — `time=0.35 ms` (Linux, macOS), `time<1ms` and `time=2ms` (Windows), `durata=2ms` (Windows in Italian);
  `<1ms` is a ceiling and shown as such. The traceroute is read as «number … address … times» per hop: `tracert` (Windows) prints three probes per
  hop, `traceroute -q 1` (Linux, macOS) one, and a hop that does not answer is `* * *` / «Request timed out» / «Richiesta scaduta» in any case.
  Measured on Windows 10 (Italian, code page 850) and on the corpus of captured outputs in `test/net-tools.test.js`; a computer without
  `traceroute` (a minimal container) is reported as «tool missing», not as an unreachable target. When ICMP is filtered, «Ping» falls back to the
  ports 80, 443, 22, 23 and then to the ARP table, and says which one answered: the time then is the connection time, or there is none.

## Growing the corpus

**Capture your own device** (any host you can reach):

```bash
# 1) dump the device to an snmpwalk file
snmpwalk -v2c -c public -ObentU <host> 1.3.6.1 > mydevice.snmpwalk
# 2) convert to .snmprec (snmpsim) and drop it under test/fixtures/snmprec/
#    (snmpsim-manage-records, or a thin OID|TYPE|VALUE writer)
```

Then add an optional `mydevice.expect.json` with the fields to assert
(`{ "equals": { "printer.pageCount": 1234 }, "contains": { "system.sysDescr": "…" } }`)
and `node --test test/snmprec-replay.test.js`.

**Public corpus (breadth).** The [snmpsim](https://github.com/etingof/snmpsim) /
[snmpsim-data](https://pypi.org/project/snmpsim-data-lextudio) project ships hundreds
of real-device `.snmprec` snapshots under **BSD-2-Clause**. To widen coverage, drop a
curated subset under `test/fixtures/snmprec/` and record the attribution in
`test/fixtures/snmprec/NOTICE.md` (BSD requires preserving the copyright notice).
Prefer a small, representative selection (one per vendor/MIB) over bulk-vendoring.

> The `.snmprec` format is `OID|TYPE[:variation]|VALUE` (pipe-delimited). The loader
> `tools/snmprec.js` resolves snmpsim variations (`67:numeric`, `4:writecache`, `4x`
> hex, `6` OID) to the static value shape net-snmp would return.

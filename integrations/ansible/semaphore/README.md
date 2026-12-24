# Example playbooks for device backup and restore with Semaphore

These playbooks are what the **Ansible (Semaphore)** backup method of InfraNet Pro launches. They are examples: copy the ones you need into the repository
your Semaphore project uses, adapt them, and read [the step-by-step guide](../../../docs/semaphore-backup.md) to wire everything up.

Each *backup* playbook only **reads** from the device (`show running-config` or the vendor's equivalent), refuses to save an empty or truncated
configuration, writes `<device name>_<date>_<time>.cfg` into `/backup` (the folder InfraNet watches) and keeps the last N files of that device.
Each *restore* playbook receives the device as `limit` and the chosen file as `backup_file`, refuses a file that is not that device's own, and applies it.
InfraNet runs a dry run (`--check`) first and takes a safety backup before the real restore.

| Vendor / OS | Backup playbook | Restore playbook | Backup proven | Restore proven |
|---|---|---|---|---|
| Cisco IOS XE | `backup-ios-xe.yml` | `restore-ios-xe.yml` | yes | **yes**, with a real change (a changed value came back) |
| ArubaOS-CX | `backup-aoscx.yml` | `restore-aoscx.yml` | yes | partly: dry run and real run succeeded with *no change*; a later run timed out on `show running-config` |
| Arista EOS | `backup-arista.yml` | `restore-arista.yml` | yes (needs `become: enable`, see the inventory) | no: `eos_config` hung on EOS 4.33 |
| Juniper Junos | `backup-junos.yml` | `restore-junos-netconf.yml` | yes | no: needs `ncclient` in the Semaphore virtualenv and `set system services netconf ssh` |
| MikroTik RouterOS | `backup-routeros.yml` | — (not written) | yes | — |
| VyOS | `backup-vyos.yml` | `restore-vyos.yml` | not tried | not tried |
| Extreme EXOS | `backup-extreme.yml` | `restore-extreme.yml` | not tried | not tried |

"Proven" means it ran against a lab device and the result was checked. A restore marked "no" or "not tried" is written but unproven: test it on a
spare or lab device before you trust it. A restore **merges** the saved lines into the running configuration; it brings a changed value back but does
not delete a line added after the backup. For a full disaster restore use the vendor's replace mechanism (for example `configure replace` on Cisco).

## Files

- `inventory.example.ini` — one group per vendor, with the connection variables each one needs. Credentials stay in Semaphore keys, never in the inventory.
- `requirements.yml` — the collection the AOS-CX playbooks need on top of what Semaphore ships with.

## Things worth knowing

- Turn on **Prompts: Limit** in every template, or Semaphore ignores the device InfraNet asks for and would run the whole inventory.
- Playbooks hide configuration text and errors with `no_log: true`, because a configuration can hold secrets. To debug, remove it for a single run on a lab
  device and put it back.
- Old images are the usual reason a job fails in seconds: the SSH client of Semaphore refuses algorithms from around 2010. Use a newer image, or enable
  modern key exchange and host-key algorithms on the device.
- The playbooks use `/backup` as the folder. If yours is elsewhere, change `backup_dir` in the backup and the restore playbook alike.

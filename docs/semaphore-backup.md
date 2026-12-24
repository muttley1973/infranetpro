# Device backups with Semaphore: a short guide

InfraNet Pro does not keep device configurations. It looks at where a tool saves them and shows the state. This guide sets up the whole round with
[Semaphore](https://semaphoreui.com) (the web front end of Ansible): Semaphore logs into the devices and saves the configurations to a folder, and
InfraNet reads only the **name, date and size** of the files (never the content) and tells you which devices are covered, late or never done.
Tested with Semaphore 2.18. An Italian version is in [semaphore-backup.it.md](semaphore-backup.it.md); the same steps are in the Guide tab of the app
(topic *Backup*) and in the manuals.

## What you need

- A running Semaphore with a project, and a repository (or folder) holding the playbooks. Examples: [integrations/ansible/semaphore](../integrations/ansible/semaphore/README.md).
- A folder where Semaphore can write and InfraNet can read. In Docker, mount it into InfraNet **read-only** (`:ro`).
- An InfraNet administrator account.

## The six steps

**1. The folder.** In *Settings → Backup → Device backups* type the folder path, press **Save** and **Test**. The test says how many files and how many
devices it recognises. A file belongs to a device when its name starts with the device's "name in Semaphore" followed by a date, for example
`sw-core_2026-12-24_1352.cfg`.

**2. In Semaphore, for each device.** Create a *key* (type "login with password": the device's user and password), an *inventory* with the device and
that key, and two *task templates*, **Backup** and **Restore**, each with its playbook. In both templates turn on **Prompts: Limit**.

**3. The token.** In your Semaphore user, *API tokens*, create a token. In *Settings → Backup → Ansible (Semaphore)* type the address and the token,
press **Test**, choose the project and **Save**. The token stays on the server: it never goes back to the browser and is never part of projects or exports.

**4. Which template for which device.** The *By operating system* table gives each operating system its backup and restore template. The first row covers
devices with no operating system given. An operating system that is given but has no row has no template on purpose: another vendor's template could end
"succeeded" having done nothing, which is a fake backup. For one device, **Change…** in *Properties → Management → Backup* picks its own two templates.

**5. The device.** In *Properties → Management → Configuration backup* choose the method **Ansible** and type in **Name in Semaphore** the device's name in
the inventory: letters, digits, dot and hyphen only, capitals count. **Save the project** (the server reads the saved one) and press **Run backup**. The
state goes to "running" and then to **Updated**, and the file appears in the folder.

**6. Restore.** It is **off by default**. The administrator turns it on with **Allow restore from InfraNet** in *Settings → Backup → Ansible (Semaphore)*.
**Restore…** in the device card then asks for the version (one of the files in the folder), a successful **dry run** (valid for one restore, 15 minutes),
the device name as confirmation, and takes a **safety backup** that must succeed before anything is written. If you tick "This is a test" and it succeeds,
InfraNet records "Last restore test" by itself, as a measured fact. Try it on a lab device first, then turn the box off again.

## When something goes wrong

The state **Failed** says the job failed, not why. The text is in Semaphore; InfraNet never reads it because it may hold secrets, and the example
playbooks hide it with `no_log`. Causes met while testing:

| Symptom | Cause | What to do |
|---|---|---|
| Fails, the job text says no host matched | "Name in Semaphore" is not a host of the inventory (capitals count) | type the name exactly as in the inventory |
| Runs the old name | the project was not saved | save, then run again |
| Fails in about 7 seconds, device reachable | SSH too old: Semaphore's client refuses 2010 algorithms | newer image or firmware, or modern algorithms on the device |
| Arista: fails on `show running-config` | the user lands in user mode | `ansible_become=yes` and `ansible_become_method=enable` in the inventory |
| `command timeout` after 30 s | slow device or loaded virtual machine | environment variable `ANSIBLE_PERSISTENT_COMMAND_TIMEOUT` (for example 120) in the template's environment |
| "Restore" does not appear | restore is off, or the device has no restore template | turn the box on; choose a restore template |

## What is proven

Backup: Cisco IOS XE, ArubaOS-CX, Arista EOS, Juniper Junos, MikroTik RouterOS. Restore with a real change: Cisco IOS XE only. The other restore
playbooks are written but unproven; see the table in the [playbooks README](../integrations/ansible/semaphore/README.md).

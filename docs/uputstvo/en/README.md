# Server Manager — user manual

This manual is for the users of the application: superadmins and operators. It describes what each
page does and how the usual tasks are done. Installation is described in `README.md` in the
project root. The Serbian version of this manual is in `docs/uputstvo/`.

## Contents

1. [First steps](01-first-steps.md) — login, tenants, Dashboard, statuses, language
2. [Servers](02-servers.md) — adding, monitoring, terminal, processes, thresholds, web interface, SSH keys
3. [Network devices](03-network-devices.md) — SNMP, per-port warnings, device web interface
4. [UPS](04-ups.md) — NUT and ViewPower, statuses, urgent notifications
5. [Scripts and execution](05-scripts-and-execution.md) — script library, running, cancelling
6. [Patching](06-patching.md) — check, apply, restart, approval, policies
7. [Scheduling](07-scheduling.md) — script and patching schedules, calendar, policy rules
8. [Automation](08-automation.md) — rules that run scripts on events
9. [Alerts, emails and logs](09-alerts-and-logs.md) — recipients, switches, summary email, logs
10. [Sites and racks](10-sites-and-racks.md) — sites, rooms, racks, patching (cabling)
11. [Administration](11-administration.md) — tenants, operators, SMTP, backup and restore, device models (superadmin)
12. [NAS](12-nas.md) — TrueNAS Core (API key) and Synology (SNMP), pools and volumes, disks, urgent notifications

## Who sees what

- A **superadmin** sees all tenants and has access to the admin part (tenants, operators, SMTP,
  backup, device models).
- An **operator** sees only the tenants the superadmin assigned to them and does only what they have
  permission for in that tenant. Buttons for actions without permission are not shown.

A tenant is assigned to an operator in Admin → Operators. An assigned tenant can always be viewed,
and the other permissions are turned on as needed:

| Permission | What it allows |
|---|---|
| Running scripts | Running scripts on servers |
| Managing scripts | Adding and editing scripts, scheduling scripts |
| Managing servers | Adding, editing and deleting servers, patching and its scheduling, server web interface |
| SSH keys | The tenant's SSH keys |
| Managing network devices | Network devices and their web interface |
| Managing UPS devices | UPS devices |
| Managing NAS devices | NAS devices |

## Help in the application

Pages with rules that are not obvious have a collapsible block “ⓘ How does … work?”. The text in it
and this manual describe the same behaviour.

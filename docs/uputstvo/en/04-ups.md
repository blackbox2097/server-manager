# 4. UPS

The **UPS** page shows the state of UPS devices: whether they run on mains or on battery, the battery
state and the load. Adding and editing require the “Managing UPS devices” permission.

## Data sources

Server Manager reads data from software that already monitors the UPS, or from the network card of
the UPS itself:

| Source | When it is used |
|---|---|
| **NUT server** (Synology, QNAP, Linux) | The UPS is connected by USB to a NAS or a Linux computer with NUT (port 3493) |
| **ViewPower** (Windows) | The UPS is connected to a Windows computer with the Voltronic ViewPower software (port 15178) |
| **SNMP** | The UPS has a network card with the standard UPS-MIB (RFC 1628), or it is connected by a USB/serial cable to a MikroTik router (port 161) |

For MikroTik: the router must have a UPS (`/system ups`) and SNMP turned on (`/snmp set
enabled=yes`, with the community allowed from the Server Manager address). The application
recognizes MikroTik by itself.

On the NAS, turn on the network UPS server (on Synology: “Enable network UPS server”) and allow the
Server Manager address.

## Adding a UPS

UPS → **Add UPS**.

- **Name**, Location, Description.
- **Data source:** NUT server, ViewPower or SNMP, then the address and port of the computer with
  the source (for SNMP: the address of the card or router).
- **NUT:** **UPS name on the server** (most often `ups`), optionally a user and password.
- **ViewPower:** **Device portName** — the **Find** button finds it by itself; it can also be
  entered manually (e.g. `USB160CD9D7`).
- **SNMP:** version (v2c or v3) and community, or the v3 user and passwords — the same fields as for
  network devices. The **Test connection** button also shows the recognized profile (RFC 1628 or
  MikroTik).
- **Refresh interval** — 15 s by default.
- **History retention:** detailed data for 72 hours, then five-minute averages for 90 days.

## List

Columns: Name, Source, Status, Load, Battery, Battery voltage, Runtime (an estimate of running on
battery at the current load), Input / Output (voltage), Temperature, Model. The **Replace battery**
label appears when the UPS reports it.

Clicking a UPS opens all data the source provides. The “Refresh now” button reads the state right
away.

## Statuses

| Status | Meaning |
|---|---|
| **Online** | The UPS runs on mains |
| **On battery** | The power went out, the UPS runs on battery |
| **Battery low** | The UPS is on battery and the battery is almost empty (for ViewPower and MikroTik: 20 % or less) |
| **Warning** | The battery needs replacing, the UPS is overloaded or in bypass mode |
| **Offline** | The source (NAS, Windows computer, SNMP card or router) does not respond |

## Notifications

UPS notifications are urgent and **do not wait for the summary email**:
- switching to battery and a low battery send an email right away
- the power coming back (from battery to mains) sends an email right away
- a **short power outage** that happened between two checks: ViewPower records it in its log, so
  Server Manager sends one email afterwards (“short power outage at HH:MM, lasted ~N s”)

The email subject says what it is about, e.g. “[Server Manager] [Tenant] Summary: 1 on battery”.

Other changes (warning, offline, recovery) go in the tenant's summary email. Which notifications are
sent is set per tenant on the **Alerts** page.

The daily automatic battery test (ViewPower) is not reported as an outage; the UPS stays Online
during it.

**Limitations for MikroTik (SNMP):**
- RouterOS does not report through SNMP whether the UPS is on battery, so the application infers it
  from the input voltage: below 100 V means “on battery”. If the UPS switches to battery by itself
  because of a low but non-zero voltage (e.g. 160–170 V), this will not be seen.
- RouterOS has no event log, so a **short outage** shorter than the refresh interval is not reported.

## Common situations

**The UPS is Offline.** The computer with the source does not respond, not necessarily the UPS. Check
whether the NAS or Windows computer is running, whether the NUT/ViewPower service is running and
whether the firewall lets the port through (3493 / 15178). For SNMP: whether SNMP is on on the card
or router, whether the community is correct and allowed from the Server Manager address, and whether
the firewall lets UDP 161 through.

**The Runtime or Temperature column is empty.** Not all UPS devices provide all data; the application
shows what the source sends.
